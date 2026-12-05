import crypto from 'node:crypto';
import { BUILTIN_BOTS } from '../shared/builtin-bots.js';
import {
  FACTIONS,
  getFactionMeta,
  normalizeChassisStyle,
  normalizeTreadStyle,
  normalizeOptionalHexColor,
  normalizeFactionId,
  VALID_FACTION_IDS,
  normalizeTankNameKey,
  formatBotShortId,
  computeTankContentSignature,
} from '../shared/factions.js';
import {
  resolveMapStyle,
  VALID_MAP_STYLES,
  VALID_MAP_THEMES,
} from '../shared/maze.js';
import { DEFAULT_SIM_CONFIG, createBoutSimulation } from '../shared/simulation.js';

const VALID_MODES = new Set([
  'free_for_all',
  'duel_bracket',
  'king_of_hill',
  'round_robin',
  'elimination_royale',
  'bounty_blitz',
  'team_clash',
]);
const VALID_MAZE_SCALES = new Set(['compact', 'standard', 'spacious', 'colossal']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const MUTATORS = Object.freeze([
  Object.freeze({
    id: 'laser_frenzy',
    icon: '⚡',
    name: '激光狂潮',
    desc: '激光道具刷新率大幅提升',
    crateWeights: Object.freeze({ LASER: 4 }),
  }),
  Object.freeze({
    id: 'turbo_arena',
    icon: '🚀',
    name: '极速狂飙',
    desc: '全员移速+30%、弹速+25%',
    tankSpeedMult: 1.3,
    bulletSpeedMult: 1.25,
  }),
  Object.freeze({
    id: 'bullet_hell',
    icon: '💥',
    name: '弹幕地狱',
    desc: '弹匣上限+3、最大折射+3',
    ammoBonus: 3,
    bounceBonus: 3,
  }),
  Object.freeze({
    id: 'loot_rain',
    icon: '🎁',
    name: '满地神装',
    desc: '道具高频刷新、全场最多 6 箱',
    powerupIntervalTicks: 95,
    maxPowerupsOnField: 6,
  }),
  Object.freeze({
    id: 'iron_wall',
    icon: '🛡️',
    name: '铁甲护体',
    desc: '全员开局自带能量护盾',
    startWithShield: true,
  }),
]);

const MUTATORS_BY_ID = new Map(MUTATORS.map((m) => [m.id, m]));

function toPublicMutator(mutator) {
  if (!mutator) return null;
  return {
    id: mutator.id,
    name: mutator.name,
    icon: mutator.icon,
    desc: mutator.desc,
  };
}

function toBotChip(bot) {
  if (!bot) return null;
  return {
    id: bot.id,
    name: bot.name,
    color: bot.color,
    chassisStyle: bot.chassisStyle || 'auto',
    treadStyle: bot.treadStyle || 'auto',
    barrelColor: bot.barrelColor || '',
    bulletColor: bot.bulletColor || '',
    treadColor: bot.treadColor || '',
    team: bot.team || null,
  };
}

function toMatchSlot(bot) {
  return {
    id: bot.id,
    name: bot.name,
    color: bot.color,
    accentColor: bot.accentColor,
    chassisStyle: bot.chassisStyle || 'auto',
    treadStyle: bot.treadStyle || 'auto',
    barrelColor: bot.barrelColor || '',
    bulletColor: bot.bulletColor || '',
    treadColor: bot.treadColor || '',
  };
}

function formatDeathCauseLabel(deathCause) {
  if (!deathCause || typeof deathCause !== 'object') {
    return '末位出局';
  }
  if (deathCause.selfKill) {
    return '反弹自尽';
  }
  if (deathCause.cause === 'sudden_death') {
    return '毒圈淘汰';
  }
  if (deathCause.killerName) {
    return `被 ${deathCause.killerName} 击毁`;
  }
  return String(deathCause.cause || '战损淘汰');
}

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.round(num)));
}

function normalizeColor(value, fallback) {
  if (typeof value === 'string' && HEX_COLOR_RE.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  return fallback;
}

function emptyStats() {
  return {
    score: 0,
    wins: 0,
    kills: 0,
    deaths: 0,
    selfKills: 0,
    nearMisses: 0,
    shotsFired: 0,
    shotsHit: 0,
    matchesPlayed: 0,
  };
}

function stripMapFromSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    return snapshot;
  }
  const { map: _ignoredMap, ...rest } = snapshot;
  return rest;
}

function summarizeReplay(pkg) {
  return {
    version: pkg.version,
    id: pkg.id,
    createdAt: pkg.createdAt,
    mode: pkg.mode,
    roundIndex: pkg.roundIndex,
    matchLabel: pkg.matchLabel,
    frameCount: Array.isArray(pkg.frames) ? pkg.frames.length : 0,
    durationTicks: pkg.result?.durationTicks ?? 0,
    winnerId: pkg.result?.winnerId ?? null,
    winnerName: pkg.result?.winnerName ?? null,
    isDraw: Boolean(pkg.result?.isDraw),
    combatants: pkg.combatants,
  };
}

/**
 * Builds a single-elimination 1v1 tournament bracket with deterministic BYE
 * auto-advancement when the participant count is not a power of two.
 *
 * Placing one bot into every Round-0 `botA` slot before populating `botB`
 * guarantees no BYE-vs-BYE dead slots and ensures Round 1+ matches are full.
 *
 * @param {Array<object>} botEntries Enabled tournament participants.
 * @return {{ rounds: Array<Array<object>>, currentMatchId: string | null }} Bracket state.
 */
function buildSingleEliminationBracket(botEntries) {
  const count = botEntries.length;
  let bracketSize = 2;
  while (bracketSize < count) {
    bracketSize *= 2;
  }

  const totalRounds = Math.log2(bracketSize);
  const firstRoundMatchCount = bracketSize / 2;

  const rounds = [];
  const round0 = [];
  for (let m = 0; m < firstRoundMatchCount; m++) {
    round0.push({
      matchId: `r0-m${m}`,
      roundIdx: 0,
      matchIdx: m,
      botA: toMatchSlot(botEntries[m]),
      botB: null,
      winnerId: null,
      winnerName: null,
      tieBreak: false,
      tieBreakReason: null,
      durationTicks: 0,
      winWeapon: null,
      status: 'pending',
    });
  }

  const secondSlots = botEntries.slice(firstRoundMatchCount);
  for (let i = 0; i < secondSlots.length; i++) {
    round0[i].botB = toMatchSlot(secondSlots[i]);
  }
  rounds.push(round0);

  for (let r = 1; r < totalRounds; r++) {
    const matchCount = bracketSize / Math.pow(2, r + 1);
    const roundMatches = [];
    for (let m = 0; m < matchCount; m++) {
      roundMatches.push({
        matchId: `r${r}-m${m}`,
        roundIdx: r,
        matchIdx: m,
        botA: null,
        botB: null,
        winnerId: null,
        winnerName: null,
        tieBreak: false,
        tieBreakReason: null,
        durationTicks: 0,
        winWeapon: null,
        status: 'pending',
      });
    }
    rounds.push(roundMatches);
  }

  // Auto-advance Round-0 BYE slots into Round 1.
  for (let m = 0; m < round0.length; m++) {
    const match = round0[m];
    if (match.botA && !match.botB) {
      match.winnerId = match.botA.id;
      match.winnerName = match.botA.name;
      match.status = 'bye';
      if (rounds.length > 1) {
        const nextMatch = rounds[1][Math.floor(m / 2)];
        if (m % 2 === 0) {
          nextMatch.botA = match.botA;
        } else {
          nextMatch.botB = match.botA;
        }
      }
    }
  }

  return {
    rounds,
    currentMatchId: null,
  };
}

/**
 * Generates a balanced 1v1 round-robin schedule using the circle (Berger) rotation
 * method so every pair faces each other at most once and consecutive repeats are minimized.
 *
 * @param {Array<object>} botEntries Enabled tournament participants.
 * @param {number} maxMatches Upper bound on scheduled pairings.
 * @return {{ matches: Array<object>, currentMatchId: string | null, standings: Array<object> }}
 */
function buildRoundRobinState(botEntries, maxMatches) {
  const ring = botEntries.slice();
  if (ring.length % 2 === 1) {
    ring.push(null);
  }
  const m = ring.length;
  const half = m / 2;
  const allPairs = [];

  for (let round = 0; round < m - 1; round++) {
    for (let i = 0; i < half; i++) {
      const a = ring[i];
      const b = ring[m - 1 - i];
      if (a && b) {
        allPairs.push([a, b]);
      }
    }
    // Keep ring[0] fixed and rotate the remaining participants clockwise by 1.
    const last = ring[m - 1];
    for (let i = m - 1; i > 1; i--) {
      ring[i] = ring[i - 1];
    }
    ring[1] = last;
  }

  const limit = Math.max(1, maxMatches);
  const scheduled = allPairs.slice(0, limit);
  const matches = scheduled.map(([botA, botB], idx) => ({
    matchId: `rr-m${idx + 1}`,
    botA: toMatchSlot(botA),
    botB: toMatchSlot(botB),
    winnerId: null,
    winnerName: null,
    isDraw: false,
    status: 'pending',
  }));

  const standings = botEntries.map((bot) => ({
    id: bot.id,
    name: bot.name,
    color: bot.color,
    played: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    kills: 0,
    points: 0,
  }));

  return {
    matches,
    currentMatchId: null,
    standings,
  };
}

/**
 * Ranks bot entries deterministically for balanced multi-faction drafting.
 *
 * @param {Array<object>} botEntries
 * @return {Array<object>}
 */
function rankBotsForDraft(botEntries) {
  return botEntries.slice().sort((a, b) => {
    const scoreA = a.stats?.score ?? 0;
    const scoreB = b.stats?.score ?? 0;
    if (scoreB !== scoreA) return scoreB - scoreA;
    const winsA = a.stats?.wins ?? 0;
    const winsB = b.stats?.wins ?? 0;
    if (winsB !== winsA) return winsB - winsA;
    const killsA = a.stats?.kills ?? 0;
    const killsB = b.stats?.kills ?? 0;
    if (killsB !== killsA) return killsB - killsA;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Snake-drafts bots across `factionIds` (e.g. 2 to 6 factions).
 *
 * @param {Array<object>} botEntries
 * @param {Array<string>} factionIds
 * @return {Map<string, Array<object>>}
 */
function snakeDraftAcrossFactions(botEntries, factionIds) {
  const buckets = new Map(factionIds.map((fid) => [fid, []]));
  const ranked = rankBotsForDraft(botEntries);
  const k = factionIds.length;
  for (let i = 0; i < ranked.length; i += 1) {
    const round = Math.floor(i / k);
    const offset = i % k;
    const idx = round % 2 === 0 ? offset : k - 1 - offset;
    buckets.get(factionIds[idx]).push(ranked[i]);
  }
  return buckets;
}

/**
 * Syncs backward-compatible red/blue summary fields onto a multi-faction `teamState` object.
 *
 * @param {object} ts
 * @return {object}
 */
function syncTeamStateLegacyFields(ts) {
  const red = ts.factions.find((f) => f.id === 'red');
  const blue = ts.factions.find((f) => f.id === 'blue');
  ts.redScore = red ? red.score : 0;
  ts.blueScore = blue ? blue.score : 0;
  ts.redBots = red ? red.bots : [];
  ts.blueBots = blue ? blue.bots : [];
  return ts;
}

/**
 * Builds a multi-faction `teamState` respecting explicit `bot.team` assignments while
 * auto-balancing unassigned bots across active factions.
 *
 * @param {Array<object>} roster Enabled participants bounded by maxBotsPerBout.
 * @param {Map<string, number> | null} [existingScoresById=null]
 * @param {Array<string>} [existingRoundWinners=[]]
 * @return {{ ok: true, teamState: object } | { ok: false, error: string }}
 */
function buildMultiFactionTeamState(roster, existingScoresById = null, existingRoundWinners = []) {
  if (!Array.isArray(roster) || roster.length < 2) {
    return { ok: false, error: '至少需要 2 台已启用的坦克才能开启阵营团战' };
  }

  const assigned = [];
  const unassigned = [];
  const manualSet = new Set();

  for (const bot of roster) {
    const fid = normalizeFactionId(bot.team);
    if (fid) {
      assigned.push({ bot, team: fid });
      manualSet.add(fid);
    } else {
      unassigned.push(bot);
    }
  }

  let activeFactionIds = FACTIONS.map((f) => f.id).filter((id) => manualSet.has(id));
  if (activeFactionIds.length === 0) {
    activeFactionIds = ['red', 'blue'];
  } else if (activeFactionIds.length === 1) {
    if (unassigned.length === 0) {
      return {
        ok: false,
        error: '所有出战坦克都在同一阵营，请至少将坦克分配到 2 个不同阵营再开赛',
      };
    }
    const opposite = activeFactionIds[0] === 'red' ? 'blue' : 'red';
    activeFactionIds = FACTIONS.map((f) => f.id).filter(
      (id) => id === activeFactionIds[0] || id === opposite
    );
  }

  const buckets = new Map(activeFactionIds.map((fid) => [fid, []]));
  for (const item of assigned) {
    buckets.get(item.team).push(item.bot);
  }

  if (unassigned.length > 0) {
    if (assigned.length === 0) {
      const drafted = snakeDraftAcrossFactions(unassigned, activeFactionIds);
      for (const fid of activeFactionIds) {
        buckets.set(fid, drafted.get(fid) || []);
      }
    } else {
      const rankedUnassigned = rankBotsForDraft(unassigned);
      for (const bot of rankedUnassigned) {
        let targetFid = activeFactionIds[0];
        let minLen = buckets.get(targetFid).length;
        for (let i = 1; i < activeFactionIds.length; i += 1) {
          const fid = activeFactionIds[i];
          const len = buckets.get(fid).length;
          if (len < minLen) {
            minLen = len;
            targetFid = fid;
          }
        }
        buckets.get(targetFid).push(bot);
      }
    }
  }

  const nonEmptyFactions = activeFactionIds
    .filter((fid) => (buckets.get(fid)?.length || 0) > 0)
    .map((fid) => {
      const meta = getFactionMeta(fid);
      return {
        id: fid,
        name: meta.name,
        shortName: meta.shortName,
        color: meta.color,
        halo: meta.halo,
        score: existingScoresById?.get(fid) ?? 0,
        bots: buckets.get(fid).map((b) => ({
          ...toBotChip(b),
          team: fid,
        })),
      };
    });

  if (nonEmptyFactions.length < 2) {
    return {
      ok: false,
      error: '有效参战阵营不足 2 个，请至少分配 2 个不同阵营后再开赛',
    };
  }

  const teamState = syncTeamStateLegacyFields({
    factions: nonEmptyFactions,
    redScore: 0,
    blueScore: 0,
    redBots: [],
    blueBots: [],
    winnerTeam: null,
    roundWinners: Array.isArray(existingRoundWinners) ? existingRoundWinners.slice() : [],
  });
  return { ok: true, teamState };
}

function findNextPendingBracketMatch(bracket) {
  if (!bracket || !Array.isArray(bracket.rounds)) {
    return null;
  }
  for (const roundMatches of bracket.rounds) {
    for (const match of roundMatches) {
      if (match.status === 'pending' && match.botA && match.botB) {
        return match;
      }
    }
  }
  return null;
}

function countPlayableBracketMatches(bracket) {
  if (!bracket || !Array.isArray(bracket.rounds)) {
    return 0;
  }
  let total = 0;
  for (const roundMatches of bracket.rounds) {
    for (const match of roundMatches) {
      if (match.status !== 'bye') {
        total += 1;
      }
    }
  }
  return total;
}

/**
 * Creates the authoritative Tank Cricket Arena room state machine managing
 * tournament modes, hot-swap bot code, `蛐蛐币` parimutuel wagers, drift-compensated
 * 60Hz combat broadcast (with 30Hz compact replay recording) and 0.25x bullet-time slow-mo,
 * and replay persistence.
 *
 * @param {{
 *   sandbox: object,
 *   getLanInfo?: () => object,
 *   broadcast?: (payload: object) => void,
 *   roundOverMs?: number,
 *   bettingSeconds?: number,
 *   maxBotsPerBout?: number,
 *   tickBudgetMs?: number,
 *   randomMutators?: boolean,
 *   bulletTimeDurationMs?: number,
 * }} options Room dependencies and timing overrides.
 * @return {object} Room controller API.
 */
export function createArenaRoom(options) {
  const sandbox = options.sandbox;
  const store = options.store || null;
  const getLanInfo = options.getLanInfo || (() => ({ primaryUrl: 'http://127.0.0.1:3000', arenaUrl: 'http://127.0.0.1:3000/arena', allUrls: ['http://127.0.0.1:3000'], port: 3000 }));
  const broadcast = options.broadcast || (() => {});

  const roundOverMs = Math.max(20, Number(options.roundOverMs ?? 4500));
  const bulletTimeDurationMs = Math.max(0, Number(options.bulletTimeDurationMs ?? 1200));
  const warmupSeconds =
    options.warmupSeconds !== undefined ? Math.max(0, Number(options.warmupSeconds)) : undefined;
  const suddenDeathSeconds =
    options.suddenDeathSeconds !== undefined ? Math.max(0, Number(options.suddenDeathSeconds)) : undefined;

  const BASE_STEP_MS = 1000 / 60;
  const MAX_CATCHUP_STEPS = 3;

  let phase = 'LOBBY';
  let runToken = 0;
  let bettingTimer = null;
  let bettingCountdownInterval = null;
  let combatTimer = null;
  let roundOverTimer = null;
  let bettingEndsAt = 0;
  let roundOverEndsAt = 0;
  let nextTickAtMs = 0;

  let activeSim = null;
  let activeMap = null;
  let activeSnapshot = null;
  let lastActionsByBotId = {};
  let lastDebugDrawsByBotId = {};
  let bulletTimeUntilMs = 0;
  let bulletTimeCooldownUntilMs = 0;
  let currentReplayDraft = null;
  let lastResult = null;
  let lastWagerSettlement = null;

  const rawInitialStyle =
    typeof options.mapStyle === 'string' ? options.mapStyle.trim().toLowerCase() : '';
  const initialMapStyle = VALID_MAP_STYLES.has(rawInitialStyle)
    ? rawInitialStyle === 'random'
      ? 'random'
      : resolveMapStyle(rawInitialStyle)
    : 'classic';

  const settings = {
    mode: VALID_MODES.has(options.mode) ? options.mode : 'free_for_all',
    mazeScale: VALID_MAZE_SCALES.has(options.mazeScale) ? options.mazeScale : 'standard',
    mapStyle: initialMapStyle,
    mapTheme: VALID_MAP_THEMES.has(options.mapTheme) ? options.mapTheme : 'auto',
    roundSeconds: clampInt(options.roundSeconds ?? DEFAULT_SIM_CONFIG.roundSeconds ?? 75, 1, 300, 75),
    totalRounds: clampInt(options.totalRounds ?? 5, 1, 25, 5),
    bettingSeconds: clampInt(options.bettingSeconds ?? 0, 0, 60, 0),
    maxBotsPerBout: clampInt(options.maxBotsPerBout ?? 10, 2, 24, 10),
    maxAmmo: clampInt(options.maxAmmo ?? DEFAULT_SIM_CONFIG.maxAmmo ?? 5, 1, 12, 5),
    maxBounces: clampInt(options.maxBounces ?? DEFAULT_SIM_CONFIG.maxBounces ?? 6, 0, 12, 6),
    tankSpeed: clampInt(options.tankSpeed ?? DEFAULT_SIM_CONFIG.tankSpeed ?? 135, 40, 300, 135),
    tickBudgetMs: clampInt(options.tickBudgetMs ?? 10, 2, 25, 10),
    randomMutators: Boolean(options.randomMutators ?? false),
  };

  if (sandbox && typeof sandbox.setTickBudgetMs === 'function') {
    sandbox.setTickBudgetMs(settings.tickBudgetMs);
  }

  const bots = new Map();

  function persistBotsSnapshot() {
    if (store && typeof store.saveDeployedBots === 'function') {
      store.saveDeployedBots(bots.values());
    }
  }

  function persistSettingsSnapshot() {
    if (store && typeof store.saveSettings === 'function') {
      store.saveSettings(settings);
    }
  }

  // Hydrate persisted room settings if available and not explicitly overridden by options.
  const storedSettings = store && typeof store.getInitialSettings === 'function' ? store.getInitialSettings() : null;
  if (storedSettings) {
    if (options.mode === undefined && VALID_MODES.has(storedSettings.mode)) {
      settings.mode = storedSettings.mode;
    }
    if (options.mazeScale === undefined && VALID_MAZE_SCALES.has(storedSettings.mazeScale)) {
      settings.mazeScale = storedSettings.mazeScale;
    }
    if (options.mapStyle === undefined && VALID_MAP_STYLES.has(storedSettings.mapStyle)) {
      settings.mapStyle =
        storedSettings.mapStyle === 'random' ? 'random' : resolveMapStyle(storedSettings.mapStyle);
    }
    if (options.mapTheme === undefined && VALID_MAP_THEMES.has(storedSettings.mapTheme)) {
      settings.mapTheme = storedSettings.mapTheme;
    }
    if (options.roundSeconds === undefined && Number.isFinite(Number(storedSettings.roundSeconds))) {
      settings.roundSeconds = clampInt(storedSettings.roundSeconds, 15, 300, settings.roundSeconds);
    }
    if (options.totalRounds === undefined && Number.isFinite(Number(storedSettings.totalRounds))) {
      settings.totalRounds = clampInt(storedSettings.totalRounds, 1, 25, settings.totalRounds);
    }
    if (options.bettingSeconds === undefined && Number.isFinite(Number(storedSettings.bettingSeconds))) {
      settings.bettingSeconds = clampInt(storedSettings.bettingSeconds, 0, 60, settings.bettingSeconds);
    }
    if (options.maxBotsPerBout === undefined && Number.isFinite(Number(storedSettings.maxBotsPerBout))) {
      settings.maxBotsPerBout = clampInt(storedSettings.maxBotsPerBout, 2, 24, settings.maxBotsPerBout);
    }
    if (options.maxAmmo === undefined && Number.isFinite(Number(storedSettings.maxAmmo))) {
      settings.maxAmmo = clampInt(storedSettings.maxAmmo, 1, 12, settings.maxAmmo);
    }
    if (options.maxBounces === undefined && Number.isFinite(Number(storedSettings.maxBounces))) {
      settings.maxBounces = clampInt(storedSettings.maxBounces, 0, 12, settings.maxBounces);
    }
    if (options.tankSpeed === undefined && Number.isFinite(Number(storedSettings.tankSpeed))) {
      settings.tankSpeed = clampInt(storedSettings.tankSpeed, 40, 300, settings.tankSpeed);
    }
    if (options.tickBudgetMs === undefined && Number.isFinite(Number(storedSettings.tickBudgetMs))) {
      settings.tickBudgetMs = clampInt(storedSettings.tickBudgetMs, 2, 25, settings.tickBudgetMs);
      if (sandbox && typeof sandbox.setTickBudgetMs === 'function') {
        sandbox.setTickBudgetMs(settings.tickBudgetMs);
      }
    }
    if (options.randomMutators === undefined && typeof storedSettings.randomMutators === 'boolean') {
      settings.randomMutators = storedSettings.randomMutators;
    }
  }

  // Hydrate persisted player bots from host disk so server restarts & LAN IP changes preserve all tanks.
  const initialPersistedBots =
    store && typeof store.getInitialDeployedBots === 'function' ? store.getInitialDeployedBots() : [];
  for (const savedBot of initialPersistedBots) {
    if (!savedBot || !savedBot.id || bots.has(savedBot.id)) continue;
    bots.set(savedBot.id, {
      id: savedBot.id,
      slotId: savedBot.slotId || null,
      accountId: savedBot.accountId || null,
      ownerUsername: savedBot.ownerUsername || null,
      name: savedBot.name,
      author: savedBot.author || '匿名车手',
      color: normalizeColor(savedBot.color, '#c93424'),
      accentColor: normalizeColor(savedBot.accentColor, '#f2d3a8'),
      chassisStyle: normalizeChassisStyle(savedBot.chassisStyle),
      treadStyle: normalizeTreadStyle(savedBot.treadStyle),
      barrelColor: normalizeOptionalHexColor(savedBot.barrelColor),
      bulletColor: normalizeOptionalHexColor(savedBot.bulletColor),
      treadColor: normalizeOptionalHexColor(savedBot.treadColor),
      introTaunt: String(savedBot.introTaunt || '').slice(0, 14),
      killTaunt: String(savedBot.killTaunt || '').slice(0, 14),
      code: savedBot.code,
      pendingCode: null,
      pendingMeta: null,
      hasPendingCode: false,
      isBuiltin: false,
      enabled: savedBot.enabled !== false,
      team: normalizeFactionId(savedBot.team),
      editToken: savedBot.editToken || crypto.randomBytes(16).toString('hex'),
      strikes: 0,
      overheated: false,
      avgTickMs: 0,
      stats: emptyStats(),
    });
  }

  // Built-in teaching-assistant bots are removed from the default LAN arena room
  // (opt-in only via `seedBuiltins: true` for legacy test fixtures).
  if (options.seedBuiltins === true) {
    for (const builtin of BUILTIN_BOTS) {
      bots.set(builtin.id, {
        id: builtin.id,
        name: builtin.name,
        author: builtin.author || '官方陪练',
        color: normalizeColor(builtin.color, '#38bdf8'),
        accentColor: normalizeColor(builtin.accentColor, '#e0f2fe'),
        chassisStyle: normalizeChassisStyle(builtin.chassisStyle),
        treadStyle: normalizeTreadStyle(builtin.treadStyle),
        barrelColor: normalizeOptionalHexColor(builtin.barrelColor),
        bulletColor: normalizeOptionalHexColor(builtin.bulletColor),
        treadColor: normalizeOptionalHexColor(builtin.treadColor),
        introTaunt: String(builtin.introTaunt || '').slice(0, 14),
        killTaunt: String(builtin.killTaunt || '').slice(0, 14),
        description: builtin.description || '',
        code: builtin.code,
        pendingCode: null,
        pendingMeta: null,
        hasPendingCode: false,
        isBuiltin: true,
        enabled: true,
        team: null,
        editToken: null,
        strikes: 0,
        overheated: false,
        avgTickMs: 0,
        stats: emptyStats(),
      });
    }
  }

  const wallets = new Map();
  let activeWagers = [];
  const replays = [];
  let replaySeq = 0;

  function createBaseSeries(overrides = {}) {
    return {
      mode: settings.mode,
      isQuickBout: false,
      currentRound: 0,
      totalRounds: settings.totalRounds,
      matchLabel: '备战大厅 · 等待开赛',
      activeCombatantIds: [],
      championId: null,
      championName: null,
      activeMutator: null,
      roundHistory: [],
      bracket: null,
      kingState: null,
      robinState: null,
      royaleState: null,
      bountyState: null,
      teamState: null,
      ...overrides,
    };
  }

  let series = createBaseSeries();

  function toPublicBot(bot) {
    return {
      id: bot.id,
      slotId: bot.slotId || null,
      accountId: bot.accountId || null,
      ownerUsername: bot.ownerUsername || null,
      name: bot.name,
      author: bot.author,
      color: bot.color,
      accentColor: bot.accentColor,
      chassisStyle: bot.chassisStyle || 'auto',
      treadStyle: bot.treadStyle || 'auto',
      barrelColor: bot.barrelColor || '',
      bulletColor: bot.bulletColor || '',
      treadColor: bot.treadColor || '',
      introTaunt: bot.introTaunt,
      killTaunt: bot.killTaunt,
      isBuiltin: bot.isBuiltin,
      enabled: bot.enabled,
      team: bot.team || null,
      hasPendingCode: bot.hasPendingCode,
      strikes: bot.strikes,
      overheated: bot.overheated,
      avgTickMs: Number((bot.avgTickMs || 0).toFixed(2)),
      // Expose both top-level convenience metrics and nested stats object.
      score: bot.stats.score,
      wins: bot.stats.wins,
      kills: bot.stats.kills,
      deaths: bot.stats.deaths,
      selfKills: bot.stats.selfKills,
      nearMisses: bot.stats.nearMisses,
      matchesPlayed: bot.stats.matchesPlayed,
      stats: { ...bot.stats },
    };
  }

  function toPublicWallet(wallet) {
    return {
      id: wallet.id,
      walletId: wallet.walletId,
      name: wallet.name,
      nickname: wallet.nickname,
      balance: wallet.balance,
      totalWagered: wallet.totalWagered,
      totalWon: wallet.totalWon,
      bailouts: wallet.bailouts,
      bailedOut: wallet.bailedOut,
    };
  }

  function getLeaderboard() {
    return Array.from(bots.values())
      .map(toPublicBot)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.wins !== a.wins) return b.wins - a.wins;
        if (b.kills !== a.kills) return b.kills - a.kills;
        return a.name.localeCompare(b.name);
      });
  }

  function getWalletsLeaderboard() {
    return Array.from(wallets.values())
      .map(toPublicWallet)
      .sort((a, b) => {
        if (b.balance !== a.balance) return b.balance - a.balance;
        if (b.totalWon !== a.totalWon) return b.totalWon - a.totalWon;
        return a.name.localeCompare(b.name);
      });
  }

  function getPublicWagersSummary() {
    let totalPool = 0;
    const byBotId = {};
    for (const wager of activeWagers) {
      totalPool += wager.amount;
      byBotId[wager.botId] = (byBotId[wager.botId] || 0) + wager.amount;
    }
    return {
      totalPool,
      byBotId,
      entriesCount: activeWagers.length,
    };
  }

  function buildLobbyTeamPreview() {
    const enabled = Array.from(bots.values()).filter((b) => b.enabled);
    const roster = enabled.slice(0, settings.maxBotsPerBout);
    const manualByFaction = new Map();
    const unassigned = [];

    for (const bot of roster) {
      const fid = normalizeFactionId(bot.team);
      if (fid) {
        if (!manualByFaction.has(fid)) {
          manualByFaction.set(fid, []);
        }
        manualByFaction.get(fid).push(toBotChip(bot));
      } else {
        unassigned.push(toBotChip(bot));
      }
    }

    const activeIds = FACTIONS.map((f) => f.id).filter(
      (id) => manualByFaction.has(id) || id === 'red' || id === 'blue'
    );
    const factions = activeIds.map((fid) => {
      const meta = getFactionMeta(fid);
      return {
        id: fid,
        name: meta.name,
        shortName: meta.shortName,
        color: meta.color,
        halo: meta.halo,
        score: 0,
        bots: manualByFaction.get(fid) || [],
      };
    });

    const draftCheck = roster.length >= 2 ? buildMultiFactionTeamState(roster) : null;
    return {
      factions,
      unassignedBots: unassigned,
      ready: Boolean(draftCheck?.ok),
      error: draftCheck && !draftCheck.ok ? draftCheck.error : null,
      resolvedFactions: draftCheck?.ok ? draftCheck.teamState.factions : [],
    };
  }

  function getRoomState() {
    const now = Date.now();
    const publicBots = Array.from(bots.values()).map(toPublicBot);
    return {
      phase,
      bettingEndsAt: phase === 'BETTING' ? bettingEndsAt : 0,
      bettingRemainingMs: phase === 'BETTING' ? Math.max(0, bettingEndsAt - now) : 0,
      roundOverEndsAt: phase === 'ROUND_OVER' ? roundOverEndsAt : 0,
      roundOverRemainingMs: phase === 'ROUND_OVER' ? Math.max(0, roundOverEndsAt - now) : 0,
      roundOverMs,
      settings: { ...settings },
      lan: getLanInfo(),
      bots: publicBots,
      leaderboard: getLeaderboard(),
      series: structuredClone(series),
      teamPreview: buildLobbyTeamPreview(),
      wagers: getPublicWagersSummary(),
      walletsLeaderboard: getWalletsLeaderboard(),
      lastResult,
      lastWagerSettlement,
      latestReplayId: replays[0]?.id || null,
      activeSnapshot:
        phase === 'COMBAT' && activeSnapshot
          ? (activeSnapshot.map || !activeMap ? activeSnapshot : { ...activeSnapshot, map: activeMap })
          : null,
    };
  }

  function broadcastRoomState() {
    broadcast({
      type: 'room_state',
      room: getRoomState(),
    });
  }

  function clearAllTimers() {
    if (bettingTimer) {
      clearTimeout(bettingTimer);
      bettingTimer = null;
    }
    if (bettingCountdownInterval) {
      clearInterval(bettingCountdownInterval);
      bettingCountdownInterval = null;
    }
    if (combatTimer) {
      clearTimeout(combatTimer);
      combatTimer = null;
    }
    if (roundOverTimer) {
      clearTimeout(roundOverTimer);
      roundOverTimer = null;
    }
  }

  function refundAllOpenWagers() {
    if (activeWagers.length === 0) {
      return [];
    }
    const refunded = [];
    for (const wager of activeWagers) {
      const wallet = wallets.get(wager.walletId);
      if (wallet) {
        wallet.balance += wager.amount;
        refunded.push({ walletId: wallet.walletId, amount: wager.amount });
      }
    }
    activeWagers = [];
    return refunded;
  }

  function refundIneligibleWagers(allowedBotIds) {
    const allowedSet = new Set(allowedBotIds);
    const remaining = [];
    for (const wager of activeWagers) {
      if (allowedSet.has(wager.botId)) {
        remaining.push(wager);
      } else {
        const wallet = wallets.get(wager.walletId);
        if (wallet) {
          wallet.balance += wager.amount;
        }
      }
    }
    activeWagers = remaining;
  }

  function settleWagers(result) {
    if (activeWagers.length === 0) {
      return {
        totalPool: 0,
        winnerId: result.winnerId || null,
        isDraw: Boolean(result.isDraw),
        payouts: [],
        bailouts: [],
      };
    }

    const totalPool = activeWagers.reduce((sum, w) => sum + w.amount, 0);
    const payouts = [];
    const bailouts = [];

    if (result.isDraw || !result.winnerId) {
      for (const wager of activeWagers) {
        const wallet = wallets.get(wager.walletId);
        if (wallet) {
          wallet.balance += wager.amount;
          payouts.push({
            walletId: wallet.walletId,
            name: wallet.name,
            botId: wager.botId,
            staked: wager.amount,
            payout: wager.amount,
            refunded: true,
          });
        }
      }
    } else {
      const winnerId = result.winnerId;
      const winningWagers = activeWagers.filter((w) => w.botId === winnerId);
      const winningStakeTotal = winningWagers.reduce((sum, w) => sum + w.amount, 0);
      const uniqueWinningWallets = new Set(winningWagers.map((w) => w.walletId));

      if (winningWagers.length > 0 && winningStakeTotal > 0) {
        if (uniqueWinningWallets.size === 1) {
          const soleWalletId = Array.from(uniqueWinningWallets)[0];
          const wallet = wallets.get(soleWalletId);
          // Sole winning bettor receives at least 2x their stake even with zero opposing pool.
          const totalPayout = Math.max(winningStakeTotal * 2, totalPool);
          if (wallet) {
            wallet.balance += totalPayout;
            wallet.totalWon += totalPayout;
            payouts.push({
              walletId: wallet.walletId,
              name: wallet.name,
              botId: winnerId,
              staked: winningStakeTotal,
              payout: totalPayout,
              refunded: false,
            });
          }
        } else {
          // Multi-bettor parimutuel pot split proportionally by stake.
          const shares = winningWagers.map((w) => ({
            wager: w,
            payout: Math.floor((totalPool * w.amount) / winningStakeTotal),
          }));
          let distributed = shares.reduce((sum, s) => sum + s.payout, 0);
          let idx = 0;
          while (distributed < totalPool && shares.length > 0) {
            shares[idx % shares.length].payout += 1;
            distributed += 1;
            idx += 1;
          }

          const byWallet = new Map();
          for (const share of shares) {
            const wId = share.wager.walletId;
            const prev = byWallet.get(wId) || { staked: 0, payout: 0 };
            prev.staked += share.wager.amount;
            prev.payout += share.payout;
            byWallet.set(wId, prev);
          }

          for (const [wId, totals] of byWallet.entries()) {
            const wallet = wallets.get(wId);
            if (wallet) {
              wallet.balance += totals.payout;
              wallet.totalWon += totals.payout;
              payouts.push({
                walletId: wallet.walletId,
                name: wallet.name,
                botId: winnerId,
                staked: totals.staked,
                payout: totals.payout,
                refunded: false,
              });
            }
          }
        }
      }
    }

    activeWagers = [];

    // Automatic 200-coin bailout refill (`低保续杯`) after settlement when balance < 200.
    for (const wallet of wallets.values()) {
      if (wallet.balance < 200) {
        const topUp = 200 - wallet.balance;
        wallet.balance = 200;
        wallet.bailouts += 1;
        wallet.bailedOut = true;
        bailouts.push({
          walletId: wallet.walletId,
          name: wallet.name,
          refill: topUp,
          balance: wallet.balance,
        });
      }
    }

    return {
      totalPool,
      winnerId: result.winnerId || null,
      isDraw: Boolean(result.isDraw),
      payouts,
      bailouts,
    };
  }

  function applyPendingHotSwaps() {
    let anyCommitted = false;
    for (const bot of bots.values()) {
      if (bot.hasPendingCode && typeof bot.pendingCode === 'string') {
        anyCommitted = true;
        bot.code = bot.pendingCode;
        if (bot.pendingMeta) {
          bot.name = bot.pendingMeta.name;
          bot.author = bot.pendingMeta.author;
          bot.color = bot.pendingMeta.color;
          bot.accentColor = bot.pendingMeta.accentColor;
          if (bot.pendingMeta.chassisStyle !== undefined) {
            bot.chassisStyle = bot.pendingMeta.chassisStyle;
          }
          if (bot.pendingMeta.treadStyle !== undefined) {
            bot.treadStyle = bot.pendingMeta.treadStyle;
          }
          if (bot.pendingMeta.barrelColor !== undefined) {
            bot.barrelColor = bot.pendingMeta.barrelColor;
          }
          if (bot.pendingMeta.bulletColor !== undefined) {
            bot.bulletColor = bot.pendingMeta.bulletColor;
          }
          if (bot.pendingMeta.treadColor !== undefined) {
            bot.treadColor = bot.pendingMeta.treadColor;
          }
          bot.introTaunt = bot.pendingMeta.introTaunt;
          bot.killTaunt = bot.pendingMeta.killTaunt;
        }
        bot.pendingCode = null;
        bot.pendingMeta = null;
        bot.hasPendingCode = false;
      }
    }
    if (anyCommitted) {
      persistBotsSnapshot();
    }
  }

  function getEnabledBots() {
    return Array.from(bots.values()).filter((b) => b.enabled !== false);
  }

  function resolveSeriesChampionFromLeaderboard() {
    const top = getLeaderboard().filter((b) => b.enabled !== false);
    if (top.length > 0) {
      return { id: top[0].id, name: top[0].name };
    }
    const anyTop = getLeaderboard()[0];
    return anyTop ? { id: anyTop.id, name: anyTop.name } : { id: null, name: null };
  }

  function syncKingQueueBots(ks) {
    if (!ks) return;
    ks.queueBots = ks.queueBotIds
      .map((id) => toBotChip(bots.get(id)))
      .filter(Boolean);
  }

  function rollMutatorForBout(prevMutatorId = null) {
    const enabled = settings.randomMutators || series.mode === 'bounty_blitz';
    if (!enabled) {
      return null;
    }
    const pool =
      prevMutatorId && MUTATORS.length > 1
        ? MUTATORS.filter((m) => m.id !== prevMutatorId)
        : MUTATORS;
    const picked = pool[crypto.randomInt(0, pool.length)];
    return toPublicMutator(picked);
  }

  function applyMutatorToSimConfig(simConfig, activeMutator) {
    if (!activeMutator) return;
    const def = MUTATORS_BY_ID.get(activeMutator.id);
    if (!def) return;
    if (def.crateWeights) {
      simConfig.crateWeights = {
        ...(simConfig.crateWeights || {}),
        ...def.crateWeights,
      };
    }
    if (def.tankSpeedMult) {
      simConfig.tankSpeed = Math.round(simConfig.tankSpeed * def.tankSpeedMult);
      simConfig.reverseSpeed = Math.round(simConfig.reverseSpeed * def.tankSpeedMult);
    }
    if (def.bulletSpeedMult) {
      simConfig.bulletSpeed = Math.round(simConfig.bulletSpeed * def.bulletSpeedMult);
    }
    if (def.ammoBonus) {
      simConfig.maxAmmo = Math.min(15, simConfig.maxAmmo + def.ammoBonus);
    }
    if (def.bounceBonus) {
      simConfig.maxBounces = Math.min(20, simConfig.maxBounces + def.bounceBonus);
    }
    if (def.powerupIntervalTicks) {
      simConfig.powerupIntervalTicks = Math.min(
        simConfig.powerupIntervalTicks,
        def.powerupIntervalTicks
      );
    }
    if (def.maxPowerupsOnField) {
      simConfig.maxPowerupsOnField = Math.max(
        simConfig.maxPowerupsOnField,
        def.maxPowerupsOnField
      );
    }
    if (def.startWithShield) {
      simConfig.startWithShield = true;
    }
  }

  function resolveBountyLeader(candidateBots) {
    const pool = candidateBots && candidateBots.length > 0 ? candidateBots : getEnabledBots();
    if (pool.length === 0) return null;
    const sorted = pool.slice().sort((a, b) => {
      if (b.stats.score !== a.stats.score) return b.stats.score - a.stats.score;
      if (b.stats.wins !== a.stats.wins) return b.stats.wins - a.stats.wins;
      if (b.stats.kills !== a.stats.kills) return b.stats.kills - a.stats.kills;
      return a.name.localeCompare(b.name);
    });
    return sorted[0];
  }

  function prepareNextMatchup() {
    const enabled = getEnabledBots();
    if (enabled.length < 2) {
      return false;
    }

    const prevMutatorId = series.activeMutator?.id || null;

    if (series.mode === 'duel_bracket' && !series.isQuickBout) {
      const nextMatch = findNextPendingBracketMatch(series.bracket);
      if (!nextMatch) {
        return false;
      }
      nextMatch.status = 'active';
      series.bracket.currentMatchId = nextMatch.matchId;
      series.activeCombatantIds = [nextMatch.botA.id, nextMatch.botB.id];
      series.matchLabel = `淘汰赛 第 ${nextMatch.roundIdx + 1} 轮 · ${nextMatch.botA.name} vs ${nextMatch.botB.name}`;
      series.activeMutator = rollMutatorForBout(prevMutatorId);
      return true;
    }

    if (series.mode === 'king_of_hill' && !series.isQuickBout) {
      const ks = series.kingState;
      const king = bots.get(ks.kingBotId);
      const challenger = bots.get(ks.challengerBotId);
      if (!king || !king.enabled || !challenger || !challenger.enabled) {
        // Re-pick valid king & challenger if roster changed mid-series.
        const activeKing = king && king.enabled ? king : enabled[0];
        const nextChallenger = enabled.find((b) => b.id !== activeKing.id);
        if (!activeKing || !nextChallenger) {
          return false;
        }
        ks.kingBotId = activeKing.id;
        ks.kingName = activeKing.name;
        ks.kingColor = activeKing.color;
        ks.challengerBotId = nextChallenger.id;
        ks.challengerName = nextChallenger.name;
        ks.challengerColor = nextChallenger.color;
      }
      ks.bountyPoints = ks.streak;
      syncKingQueueBots(ks);
      series.activeCombatantIds = [ks.kingBotId, ks.challengerBotId];
      series.matchLabel = `擂台第 ${series.currentRound}/${series.totalRounds} 场 · 擂主 ${ks.kingName} vs ${ks.challengerName}`;
      series.activeMutator = rollMutatorForBout(prevMutatorId);
      return true;
    }

    if (series.mode === 'round_robin' && !series.isQuickBout) {
      const rs = series.robinState;
      if (!rs || !Array.isArray(rs.matches)) {
        return false;
      }
      let nextMatch = null;
      for (const m of rs.matches) {
        if (m.status !== 'pending') continue;
        const botA = bots.get(m.botA?.id);
        const botB = bots.get(m.botB?.id);
        if (!botA || !botA.enabled || !botB || !botB.enabled) {
          m.status = 'skipped';
          continue;
        }
        nextMatch = m;
        break;
      }
      if (!nextMatch) {
        rs.currentMatchId = null;
        return false;
      }
      nextMatch.status = 'active';
      rs.currentMatchId = nextMatch.matchId;
      series.activeCombatantIds = [nextMatch.botA.id, nextMatch.botB.id];
      series.matchLabel = `循环联赛 第 ${series.currentRound}/${series.totalRounds} 场 · ${nextMatch.botA.name} vs ${nextMatch.botB.name}`;
      series.activeMutator = rollMutatorForBout(prevMutatorId);
      return true;
    }

    if (series.mode === 'elimination_royale' && !series.isQuickBout) {
      const royale = series.royaleState;
      if (!royale) return false;
      const enabledIds = new Set(enabled.map((b) => b.id));
      royale.aliveBotIds = royale.aliveBotIds.filter((id) => enabledIds.has(id));
      royale.aliveBots = royale.aliveBotIds.map((id) => toBotChip(bots.get(id))).filter(Boolean);
      if (royale.aliveBotIds.length < 2) {
        return false;
      }
      series.activeCombatantIds = royale.aliveBotIds.slice(0, settings.maxBotsPerBout);
      series.matchLabel = `末位淘汰 第 ${series.currentRound} 局 · 存活 ${royale.aliveBotIds.length} 台`;
      series.activeMutator = rollMutatorForBout(prevMutatorId);
      return true;
    }

    if (series.mode === 'bounty_blitz' && !series.isQuickBout) {
      const roster = enabled.slice(0, settings.maxBotsPerBout);
      series.activeCombatantIds = roster.map((b) => b.id);
      const bs = series.bountyState;
      const leaderAliveInRoster = bs && roster.some((b) => b.id === bs.leaderBotId);
      if (!leaderAliveInRoster) {
        const leader = resolveBountyLeader(roster);
        if (leader) {
          series.bountyState = {
            leaderBotId: leader.id,
            leaderName: leader.name,
            leaderColor: leader.color,
            bountyBonus: bs?.bountyBonus ?? 2,
          };
        }
      }
      const targetName = series.bountyState?.leaderName || '';
      series.matchLabel = targetName
        ? `道具狂欢 第 ${series.currentRound}/${series.totalRounds} 局 · 赏金目标 ${targetName}`
        : `道具狂欢 第 ${series.currentRound}/${series.totalRounds} 局`;
      series.activeMutator = rollMutatorForBout(prevMutatorId);
      return true;
    }

    if (series.mode === 'team_clash' && !series.isQuickBout) {
      const ts = series.teamState;
      if (!ts) return false;
      const enabledIds = new Set(enabled.map((b) => b.id));
      const existingScores = new Map(
        Array.isArray(ts.factions) ? ts.factions.map((f) => [f.id, f.score ?? 0]) : []
      );
      const existingRoundWinners = Array.isArray(ts.roundWinners) ? ts.roundWinners : [];

      if (Array.isArray(ts.factions) && ts.factions.length >= 2) {
        // Refresh member metadata & drop disabled/removed bots while preserving faction assignments
        for (const f of ts.factions) {
          f.bots = f.bots
            .filter((b) => enabledIds.has(b.id))
            .map((b) => {
              const live = bots.get(b.id);
              return live ? { ...toBotChip(live), team: f.id } : null;
            })
            .filter(Boolean);
        }
        ts.factions = ts.factions.filter((f) => f.bots.length > 0);
        syncTeamStateLegacyFields(ts);
      }

      if (!Array.isArray(ts.factions) || ts.factions.length < 2) {
        const roster = enabled.slice(0, settings.maxBotsPerBout);
        const rebuilt = buildMultiFactionTeamState(roster, existingScores, existingRoundWinners);
        if (!rebuilt.ok) {
          return false;
        }
        series.teamState = rebuilt.teamState;
      }

      const activeTs = series.teamState;
      series.activeCombatantIds = activeTs.factions.flatMap((f) => f.bots.map((b) => b.id));
      if (
        activeTs.factions.length === 2 &&
        activeTs.factions[0].id === 'red' &&
        activeTs.factions[1].id === 'blue'
      ) {
        series.matchLabel = `阵营团战 第 ${series.currentRound}/${series.totalRounds} 局 · 红 ${activeTs.redScore}:${activeTs.blueScore} 蓝`;
      } else {
        const scoreSummary = activeTs.factions
          .map((f) => `${f.shortName}${f.score}`)
          .join(' : ');
        series.matchLabel = `多阵营团战 (${activeTs.factions.length}阵营) 第 ${series.currentRound}/${series.totalRounds} 局 · ${scoreSummary}`;
      }
      series.activeMutator = rollMutatorForBout(prevMutatorId);
      return true;
    }

    // free_for_all (or quick_bout)
    const roster = enabled.slice(0, settings.maxBotsPerBout);
    series.activeCombatantIds = roster.map((b) => b.id);
    series.matchLabel = series.isQuickBout
      ? '单局快斗 · 自由混战'
      : `第 ${series.currentRound}/${series.totalRounds} 局 · 自由混战`;
    series.activeMutator = rollMutatorForBout(prevMutatorId);
    return true;
  }

  function enterBettingOrCombat(token) {
    if (token !== runToken) {
      return;
    }
    clearAllTimers();
    refundIneligibleWagers(series.activeCombatantIds);

    const bettingMs = settings.bettingSeconds * 1000;
    if (bettingMs <= 0) {
      startCombatBout(token);
      return;
    }

    phase = 'BETTING';
    bettingEndsAt = Date.now() + bettingMs;
    broadcastRoomState();

    bettingCountdownInterval = setInterval(() => {
      if (token !== runToken || phase !== 'BETTING') {
        clearInterval(bettingCountdownInterval);
        bettingCountdownInterval = null;
        return;
      }
      broadcastRoomState();
    }, 1000);
    if (typeof bettingCountdownInterval.unref === 'function') {
      bettingCountdownInterval.unref();
    }

    bettingTimer = setTimeout(() => {
      if (token === runToken && phase === 'BETTING') {
        startCombatBout(token);
      }
    }, bettingMs);
  }

  async function startCombatBout(token) {
    if (token !== runToken) {
      return;
    }
    clearAllTimers();
    applyPendingHotSwaps();

    const combatants = series.activeCombatantIds
      .map((id) => bots.get(id))
      .filter((b) => b && b.enabled);

    if (combatants.length < 2) {
      refundAllOpenWagers();
      phase = 'LOBBY';
      series.matchLabel = '参战坦克不足 2 台，已返回大厅';
      broadcastRoomState();
      return;
    }

    // Transition phase immediately before async worker registration so late wagers
    // arriving right after `skip_betting` or `start_series` cannot slip into COMBAT.
    phase = 'COMBAT';

    // Register every combatant cleanly into the isolated sandbox for this bout.
    for (const bot of combatants) {
      bot.strikes = 0;
      bot.overheated = false;
      bot.avgTickMs = 0;
      await sandbox.registerBot(bot.id, bot.code);
      if (token !== runToken) {
        return;
      }
    }

    // Reconcile mutator activation in case settings changed during BETTING.
    if (settings.randomMutators || series.mode === 'bounty_blitz') {
      if (!series.activeMutator) {
        series.activeMutator = rollMutatorForBout();
      }
    } else {
      series.activeMutator = null;
    }

    const simConfig = {
      ...DEFAULT_SIM_CONFIG,
      mazeScale: settings.mazeScale,
      mapStyle: settings.mapStyle,
      mapTheme: settings.mapTheme,
      roundSeconds: settings.roundSeconds,
      maxAmmo: settings.maxAmmo,
      maxBounces: settings.maxBounces,
      tankSpeed: settings.tankSpeed,
      ...(warmupSeconds !== undefined ? { warmupSeconds } : {}),
      ...(suddenDeathSeconds !== undefined ? { suddenDeathSeconds } : {}),
    };

    if (series.mode === 'elimination_royale' && !series.isQuickBout && simConfig.suddenDeathSeconds > 0) {
      const baseSd = simConfig.suddenDeathSeconds;
      const floorSd = Math.min(6, baseSd);
      simConfig.suddenDeathSeconds = Math.max(floorSd, baseSd - (series.currentRound - 1) * 1.5);
    }

    if (series.mode === 'bounty_blitz' && !series.isQuickBout) {
      simConfig.powerupIntervalTicks = Math.min(simConfig.powerupIntervalTicks, 95);
      simConfig.maxPowerupsOnField = Math.max(simConfig.maxPowerupsOnField, 6);
      simConfig.maxBounces = Math.max(8, settings.maxBounces);
    }

    if (series.mode === 'team_clash' && !series.isQuickBout && series.teamState) {
      const teamByBotId = {};
      const factions = Array.isArray(series.teamState.factions) ? series.teamState.factions : [];
      if (factions.length > 0) {
        for (const f of factions) {
          for (const b of f.bots) {
            teamByBotId[b.id] = f.id;
          }
        }
      } else {
        for (const b of series.teamState.redBots || []) {
          teamByBotId[b.id] = 'red';
        }
        for (const b of series.teamState.blueBots || []) {
          teamByBotId[b.id] = 'blue';
        }
      }
      simConfig.teamByBotId = teamByBotId;
    }

    applyMutatorToSimConfig(simConfig, series.activeMutator);

    const seed = crypto.randomInt(1, 0x7fffffff);
    const combatantMeta = combatants.map((b) => ({
      id: b.id,
      name: b.name,
      author: b.author,
      color: b.color,
      accentColor: b.accentColor,
      chassisStyle: b.chassisStyle || 'auto',
      treadStyle: b.treadStyle || 'auto',
      barrelColor: b.barrelColor || '',
      bulletColor: b.bulletColor || '',
      treadColor: b.treadColor || '',
      introTaunt: b.introTaunt,
      killTaunt: b.killTaunt,
      isBuiltin: b.isBuiltin,
    }));

    activeSim = createBoutSimulation(simConfig, combatantMeta, seed);
    if (sandbox && typeof sandbox.setBoutMap === 'function') {
      const publicMap = activeSim.getPublicStateForBot(combatantMeta[0].id, { includeMap: true }).map;
      await sandbox.setBoutMap(publicMap);
      if (token !== runToken || phase !== 'COMBAT') {
        return;
      }
    }

    lastActionsByBotId = {};
    lastDebugDrawsByBotId = {};
    bulletTimeUntilMs = 0;
    bulletTimeCooldownUntilMs = 0;

    const initialSnapshot = activeSim.getSnapshot({ includeMap: true });
    activeMap = typeof activeSim.getMap === 'function' ? activeSim.getMap() : initialSnapshot.map;
    activeSnapshot = initialSnapshot;
    currentReplayDraft = {
      map: structuredClone(activeMap),
      combatants: combatantMeta,
      frames: [stripMapFromSnapshot(initialSnapshot)],
    };

    broadcastRoomState();
    broadcast({
      type: 'combat_frame',
      frame: initialSnapshot,
      matchLabel: series.matchLabel,
      mode: series.mode,
      roundIndex: series.currentRound,
    });

    nextTickAtMs = performance.now() + BASE_STEP_MS;
    scheduleNextCombatTick(token);
  }

  function scheduleNextCombatTick(token) {
    if (token !== runToken || phase !== 'COMBAT' || !activeSim) {
      return;
    }
    const delayMs = Math.max(0, Math.round(nextTickAtMs - performance.now()));
    combatTimer = setTimeout(() => {
      runCombatTick(token);
    }, delayMs);
  }

  async function executeSingleCombatTick(token, sim, combatantIds) {
    let stepActions = {};

    if (sim.shouldRequestBotDecisions()) {
      const batchEntries = [];
      for (const botId of combatantIds) {
        const bot = bots.get(botId);
        const publicState = sim.getPublicStateForBot(botId, { includeMap: false });
        if (!publicState?.me?.alive || (bot && bot.overheated)) {
          continue;
        }
        batchEntries.push({ botId, state: publicState });
      }

      let decisions = [];
      if (batchEntries.length > 0) {
        decisions =
          typeof sandbox.runBatchTicks === 'function'
            ? await sandbox.runBatchTicks(batchEntries)
            : await Promise.all(
                batchEntries.map(async ({ botId, state }) => ({
                  botId,
                  ...(await sandbox.runTick(botId, state)),
                }))
              );
      }

      if (token !== runToken || phase !== 'COMBAT' || activeSim !== sim) {
        return null;
      }

      const nextActions = {};
      for (const res of decisions) {
        if (!res || !res.botId) {
          continue;
        }
        const botId = res.botId;
        const bot = bots.get(botId);
        if (bot) {
          bot.strikes = res.strikes ?? bot.strikes;
          bot.overheated = Boolean(res.overheated);
          if (Number.isFinite(res.durationMs)) {
            bot.avgTickMs =
              bot.avgTickMs > 0 ? bot.avgTickMs * 0.8 + res.durationMs * 0.2 : res.durationMs;
          }
        }
        if (res.overheated) {
          sim.markBotOverheated(botId);
        }
        const action = res.action || {
          throttle: res.throttle ?? 0,
          turn: res.turn ?? 0,
          turretTurn: res.turretTurn ?? null,
          aimAngle: res.aimAngle ?? null,
          shoot: Boolean(res.shoot),
          useItem: Boolean(res.useItem),
          taunt: res.taunt ?? '',
          debugDraw: res.debugDraw ?? [],
        };
        nextActions[botId] = action;
        lastDebugDrawsByBotId[botId] = action.debugDraw || [];
      }
      lastActionsByBotId = nextActions;
      stepActions = nextActions;
    }

    const stepResult = sim.step(stepActions);
    const snapshot = sim.getSnapshot({ includeMap: stepResult.tick === 0 });

    // Attach latest debugDraw onto snapshot tanks so broadcast/replay overlays work seamlessly.
    if (Array.isArray(snapshot.tanks)) {
      for (const tank of snapshot.tanks) {
        if (!tank.debugDraw && lastDebugDrawsByBotId[tank.id]) {
          tank.debugDraw = lastDebugDrawsByBotId[tank.id];
        }
      }
    }
    activeSnapshot = snapshot;

    const nowMs = performance.now();
    if (stepResult.bulletTimeActive && bulletTimeDurationMs > 0 && nowMs >= bulletTimeCooldownUntilMs) {
      bulletTimeUntilMs = nowMs + bulletTimeDurationMs;
      bulletTimeCooldownUntilMs = nowMs + bulletTimeDurationMs + 2500;
    }

    const shouldRecordReplay =
      snapshot.tick % 2 === 0 ||
      (Array.isArray(stepResult.events) && stepResult.events.length > 0) ||
      Boolean(stepResult.bulletTimeActive) ||
      Boolean(stepResult.finished);

    if (shouldRecordReplay && currentReplayDraft) {
      currentReplayDraft.frames.push(stripMapFromSnapshot(snapshot));
    }

    // Broadcast every tick at 60Hz; ticks >= 1 omit `map` to keep LAN WS payloads tiny.
    broadcast({
      type: 'combat_frame',
      frame: snapshot,
      matchLabel: series.matchLabel,
      mode: series.mode,
      roundIndex: series.currentRound,
    });

    return stepResult;
  }

  async function runCombatTick(token) {
    if (token !== runToken || phase !== 'COMBAT' || !activeSim) {
      return;
    }

    const sim = activeSim;
    const combatantIds = [...series.activeCombatantIds];

    for (let stepCount = 0; stepCount < MAX_CATCHUP_STEPS; stepCount++) {
      const stepResult = await executeSingleCombatTick(token, sim, combatantIds);
      if (!stepResult || token !== runToken || phase !== 'COMBAT' || activeSim !== sim) {
        return;
      }

      const stepIntervalMs =
        performance.now() < bulletTimeUntilMs ? BASE_STEP_MS / 0.25 : BASE_STEP_MS;
      nextTickAtMs += stepIntervalMs;

      if (sim.isFinished() || stepResult.finished) {
        finishCombatBout(token, sim.getResult());
        return;
      }

      if (performance.now() < nextTickAtMs) {
        break;
      }
    }

    const afterNow = performance.now();
    const currentStepMs = afterNow < bulletTimeUntilMs ? BASE_STEP_MS / 0.25 : BASE_STEP_MS;
    if (afterNow - nextTickAtMs > currentStepMs * MAX_CATCHUP_STEPS) {
      nextTickAtMs = afterNow;
    }

    scheduleNextCombatTick(token);
  }

  function advanceTournamentStateAfterBout(result) {
    if (series.isQuickBout || series.mode === 'free_for_all') {
      return { isSeriesFinished: series.currentRound >= series.totalRounds };
    }

    if (series.mode === 'duel_bracket') {
      const bracket = series.bracket;
      let currentMatch = null;
      for (const roundMatches of bracket.rounds) {
        const found = roundMatches.find((m) => m.matchId === bracket.currentMatchId);
        if (found) {
          currentMatch = found;
          break;
        }
      }

      if (currentMatch) {
        let winnerSlot = null;
        if (result.winnerId === currentMatch.botA?.id) {
          winnerSlot = currentMatch.botA;
          currentMatch.tieBreak = false;
          currentMatch.tieBreakReason = null;
        } else if (result.winnerId === currentMatch.botB?.id) {
          winnerSlot = currentMatch.botB;
          currentMatch.tieBreak = false;
          currentMatch.tieBreakReason = null;
        } else {
          // Deterministic tie-breaker so bracket progression never stalls on a 1v1 draw.
          const idA = currentMatch.botA?.id;
          const idB = currentMatch.botB?.id;
          const scoreA = (idA && result.scoresDelta?.[idA]) || 0;
          const scoreB = (idB && result.scoresDelta?.[idB]) || 0;
          const hitsA =
            (idA && (result.statsByBot?.[idA]?.hitsLanded ?? result.statsByBot?.[idA]?.shotsHit)) || 0;
          const hitsB =
            (idB && (result.statsByBot?.[idB]?.hitsLanded ?? result.statsByBot?.[idB]?.shotsHit)) || 0;
          const survivalA = (idA && result.statsByBot?.[idA]?.survivalTicks) || 0;
          const survivalB = (idB && result.statsByBot?.[idB]?.survivalTicks) || 0;

          if (scoreA !== scoreB) {
            winnerSlot = scoreB > scoreA ? currentMatch.botB : currentMatch.botA;
            currentMatch.tieBreakReason = '平局按本局得分判胜';
          } else if (hitsA !== hitsB) {
            winnerSlot = hitsB > hitsA ? currentMatch.botB : currentMatch.botA;
            currentMatch.tieBreakReason = '平局按命中次数判胜';
          } else if (survivalA !== survivalB) {
            winnerSlot = survivalB > survivalA ? currentMatch.botB : currentMatch.botA;
            currentMatch.tieBreakReason = '平局按存活时长判胜';
          } else {
            winnerSlot = currentMatch.botA;
            currentMatch.tieBreakReason = '平局按种子顺位判胜';
          }
          currentMatch.tieBreak = true;
        }

        const loserId =
          winnerSlot?.id === currentMatch.botA?.id ? currentMatch.botB?.id : currentMatch.botA?.id;
        let winWeapon = null;
        if (Array.isArray(result.killFeed) && result.killFeed.length > 0) {
          const reversed = result.killFeed.slice().reverse();
          const decisiveKill =
            reversed.find((k) => k.killerId === winnerSlot?.id && !k.selfKill) ||
            reversed.find((k) => k.victimId === loserId) ||
            reversed[0];
          if (decisiveKill) {
            winWeapon = decisiveKill.weapon || decisiveKill.cause || null;
          }
        }

        currentMatch.winnerId = winnerSlot?.id || null;
        currentMatch.winnerName = winnerSlot?.name || null;
        currentMatch.durationTicks = Number(result.durationTicks ?? 0);
        currentMatch.winWeapon = winWeapon;
        currentMatch.status = 'done';

        const nextRoundIdx = currentMatch.roundIdx + 1;
        if (nextRoundIdx < bracket.rounds.length && winnerSlot) {
          const nextMatch = bracket.rounds[nextRoundIdx][Math.floor(currentMatch.matchIdx / 2)];
          if (currentMatch.matchIdx % 2 === 0) {
            nextMatch.botA = winnerSlot;
          } else {
            nextMatch.botB = winnerSlot;
          }
        }

        const nextPending = findNextPendingBracketMatch(bracket);
        if (!nextPending) {
          series.championId = winnerSlot?.id || null;
          series.championName = winnerSlot?.name || null;
          bracket.currentMatchId = null;
          return { isSeriesFinished: true };
        }
      }
      return { isSeriesFinished: false };
    }

    if (series.mode === 'king_of_hill') {
      const ks = series.kingState;
      const kingId = ks.kingBotId;
      const prevKingName = ks.kingName;
      const challengerId = ks.challengerBotId;
      const prevChallengerName = ks.challengerName;
      const challengerBot = bots.get(challengerId);
      const currentBounty = ks.bountyPoints ?? ks.streak ?? 0;

      let dethroned = false;
      let bountyAwarded = 0;
      let boutWinnerName = prevKingName;

      if (result.winnerId === challengerId && challengerBot) {
        dethroned = true;
        bountyAwarded = currentBounty;
        if (bountyAwarded > 0) {
          challengerBot.stats.score += bountyAwarded;
        }
        boutWinnerName = challengerBot.name;
        ks.queueBotIds.push(kingId);
        ks.kingBotId = challengerId;
        ks.kingName = challengerBot.name;
        ks.kingColor = challengerBot.color;
        ks.streak = 1;
      } else {
        if (result.winnerId === kingId) {
          ks.streak += 1;
          boutWinnerName = prevKingName;
        } else {
          boutWinnerName = '平局（守擂）';
        }
        ks.queueBotIds.push(challengerId);
      }

      ks.bountyPoints = ks.streak;

      if (ks.streak > ks.maxStreak) {
        ks.maxStreak = ks.streak;
        ks.maxStreakName = ks.kingName;
      }

      ks.history.push({
        round: series.currentRound,
        kingName: prevKingName,
        challengerName: prevChallengerName,
        winnerName: boutWinnerName,
        dethroned,
        bountyAwarded,
      });

      if (series.currentRound >= series.totalRounds) {
        const enabledIds = new Set(getEnabledBots().map((b) => b.id));
        ks.queueBotIds = ks.queueBotIds.filter((id) => enabledIds.has(id) && id !== ks.kingBotId);
        syncKingQueueBots(ks);
        series.championId = ks.kingBotId;
        series.championName = ks.kingName;
        return { isSeriesFinished: true };
      }

      // Queue next challenger different from reigning king.
      const enabledIds = new Set(getEnabledBots().map((b) => b.id));
      ks.queueBotIds = ks.queueBotIds.filter((id) => enabledIds.has(id) && id !== ks.kingBotId);
      let nextChallengerId = ks.queueBotIds.shift();
      if (!nextChallengerId) {
        const fallback = getEnabledBots().find((b) => b.id !== ks.kingBotId);
        nextChallengerId = fallback?.id || null;
      }
      const nextChallenger = nextChallengerId ? bots.get(nextChallengerId) : null;
      ks.challengerBotId = nextChallenger?.id || null;
      ks.challengerName = nextChallenger?.name || '';
      ks.challengerColor = nextChallenger?.color || '#38bdf8';
      syncKingQueueBots(ks);
      return { isSeriesFinished: !ks.challengerBotId };
    }

    if (series.mode === 'round_robin') {
      const rs = series.robinState;
      const currentMatch = rs.matches.find((m) => m.matchId === rs.currentMatchId);
      if (currentMatch) {
        const isDraw = Boolean(result.isDraw || !result.winnerId);
        currentMatch.status = 'done';
        currentMatch.isDraw = isDraw;
        currentMatch.winnerId = isDraw ? null : result.winnerId;
        currentMatch.winnerName = isDraw ? null : result.winnerName;

        const rowA = rs.standings.find((s) => s.id === currentMatch.botA.id);
        const rowB = rs.standings.find((s) => s.id === currentMatch.botB.id);
        const killsA = result.statsByBot?.[currentMatch.botA.id]?.kills ?? 0;
        const killsB = result.statsByBot?.[currentMatch.botB.id]?.kills ?? 0;

        if (rowA) {
          rowA.played += 1;
          rowA.kills += killsA;
        }
        if (rowB) {
          rowB.played += 1;
          rowB.kills += killsB;
        }

        if (isDraw) {
          if (rowA) {
            rowA.draws += 1;
            rowA.points += 1;
          }
          if (rowB) {
            rowB.draws += 1;
            rowB.points += 1;
          }
        } else if (currentMatch.winnerId === currentMatch.botA.id) {
          if (rowA) {
            rowA.wins += 1;
            rowA.points += 3;
          }
          if (rowB) {
            rowB.losses += 1;
          }
        } else if (currentMatch.winnerId === currentMatch.botB.id) {
          if (rowB) {
            rowB.wins += 1;
            rowB.points += 3;
          }
          if (rowA) {
            rowA.losses += 1;
          }
        }

        rs.standings.sort((a, b) => {
          if (b.points !== a.points) return b.points - a.points;
          if (b.wins !== a.wins) return b.wins - a.wins;
          if (b.kills !== a.kills) return b.kills - a.kills;
          return a.name.localeCompare(b.name);
        });
      }

      const hasMorePlayable = rs.matches.some((m) => {
        if (m.status !== 'pending') return false;
        const botA = bots.get(m.botA?.id);
        const botB = bots.get(m.botB?.id);
        return Boolean(botA && botA.enabled && botB && botB.enabled);
      });

      if (!hasMorePlayable) {
        rs.currentMatchId = null;
        const leader = rs.standings[0];
        series.championId = leader?.id || null;
        series.championName = leader?.name || null;
        return { isSeriesFinished: true };
      }
      return { isSeriesFinished: false };
    }

    if (series.mode === 'elimination_royale') {
      const royale = series.royaleState;
      const activeAlive = series.activeCombatantIds.filter((id) =>
        royale.aliveBotIds.includes(id)
      );
      const soleWinnerId = !result.isDraw && result.winnerId ? result.winnerId : null;
      const candidates =
        soleWinnerId && activeAlive.length > 1
          ? activeAlive.filter((id) => id !== soleWinnerId)
          : activeAlive.slice();

      if (candidates.length > 0) {
        const deathOrderByBotId = new Map();
        if (Array.isArray(result.killFeed)) {
          result.killFeed.forEach((entry, idx) => {
            if (entry.victimId && !deathOrderByBotId.has(entry.victimId)) {
              deathOrderByBotId.set(entry.victimId, idx);
            }
          });
        }
        const indexById = new Map(candidates.map((id, idx) => [id, idx]));

        // Sort worst-placed participant to index 0.
        candidates.sort((idA, idB) => {
          const stA = result.statsByBot?.[idA] || {};
          const stB = result.statsByBot?.[idB] || {};
          const aliveA = stA.alive ? 1 : 0;
          const aliveB = stB.alive ? 1 : 0;
          if (aliveA !== aliveB) return aliveA - aliveB;
          const survA = stA.survivalTicks ?? 0;
          const survB = stB.survivalTicks ?? 0;
          if (survA !== survB) return survA - survB;
          const placeA = stA.placement ?? 0;
          const placeB = stB.placement ?? 0;
          if (placeA !== placeB) return placeB - placeA;
          const scoreA = result.scoresDelta?.[idA] ?? 0;
          const scoreB = result.scoresDelta?.[idB] ?? 0;
          if (scoreA !== scoreB) return scoreA - scoreB;
          const killsA = stA.kills ?? 0;
          const killsB = stB.kills ?? 0;
          if (killsA !== killsB) return killsA - killsB;
          const selfA = stA.selfKills ?? 0;
          const selfB = stB.selfKills ?? 0;
          if (selfA !== selfB) return selfB - selfA;
          const deathIdxA = deathOrderByBotId.has(idA) ? deathOrderByBotId.get(idA) : Infinity;
          const deathIdxB = deathOrderByBotId.has(idB) ? deathOrderByBotId.get(idB) : Infinity;
          if (deathIdxA !== deathIdxB) return deathIdxA - deathIdxB;
          return (indexById.get(idB) ?? 0) - (indexById.get(idA) ?? 0);
        });

        const eliminatedId = candidates[0];
        const elimBot = bots.get(eliminatedId);
        const elimStats = result.statsByBot?.[eliminatedId];
        royale.aliveBotIds = royale.aliveBotIds.filter((id) => id !== eliminatedId);
        royale.eliminatedBots.push({
          id: eliminatedId,
          name: elimBot?.name || elimStats?.name || eliminatedId,
          color: elimBot?.color || elimStats?.color || '#94a3b8',
          eliminatedRound: series.currentRound,
          deathCause: formatDeathCauseLabel(elimStats?.deathCause),
        });
      }

      const enabledIds = new Set(getEnabledBots().map((b) => b.id));
      royale.aliveBotIds = royale.aliveBotIds.filter((id) => enabledIds.has(id));
      royale.aliveBots = royale.aliveBotIds.map((id) => toBotChip(bots.get(id))).filter(Boolean);

      if (royale.aliveBotIds.length <= 1) {
        const survivorId = royale.aliveBotIds[0] || soleWinnerId || null;
        const survivor = survivorId ? bots.get(survivorId) : null;
        series.championId = survivor?.id || null;
        series.championName = survivor?.name || null;
        return { isSeriesFinished: true };
      }
      return { isSeriesFinished: false };
    }

    if (series.mode === 'bounty_blitz') {
      const bs = series.bountyState;
      const targetLeaderId = bs?.leaderBotId || null;
      const bonus = bs?.bountyBonus ?? 2;

      if (targetLeaderId && Array.isArray(result.killFeed)) {
        const bountyKill = result.killFeed.find(
          (entry) =>
            entry.victimId === targetLeaderId &&
            entry.killerId &&
            !entry.selfKill &&
            entry.killerId !== targetLeaderId
        );
        if (bountyKill) {
          const slayer = bots.get(bountyKill.killerId);
          if (slayer) {
            slayer.stats.score += bonus;
          }
        }
      }

      const nextLeader = resolveBountyLeader(getEnabledBots());
      if (nextLeader) {
        series.bountyState = {
          leaderBotId: nextLeader.id,
          leaderName: nextLeader.name,
          leaderColor: nextLeader.color,
          bountyBonus: bonus,
        };
      }
      return { isSeriesFinished: series.currentRound >= series.totalRounds };
    }

    if (series.mode === 'team_clash') {
      const ts = series.teamState;
      const factions = Array.isArray(ts.factions) ? ts.factions : [];
      const factionById = new Map(factions.map((f) => [f.id, f]));

      let boutWinnerTeam =
        typeof result.winnerTeam === 'string' && factionById.has(result.winnerTeam)
          ? result.winnerTeam
          : null;

      if (!boutWinnerTeam && factions.length > 0) {
        const survivingFactions = factions.filter((f) =>
          f.bots.some((b) => result.statsByBot?.[b.id]?.alive)
        );
        if (survivingFactions.length === 1) {
          boutWinnerTeam = survivingFactions[0].id;
        }
      }

      const winningFaction = boutWinnerTeam ? factionById.get(boutWinnerTeam) : null;
      if (winningFaction) {
        winningFaction.score += 1;
        ts.roundWinners.push(winningFaction.id);
        syncTeamStateLegacyFields(ts);

        const activeSet = new Set(series.activeCombatantIds);
        for (const member of winningFaction.bots) {
          if (!activeSet.has(member.id)) continue;
          const bot = bots.get(member.id);
          if (!bot) continue;
          const alreadySoleWinner = !result.isDraw && result.winnerId === bot.id;
          if (!alreadySoleWinner) {
            bot.stats.wins += 1;
            const survived = Boolean(result.statsByBot?.[bot.id]?.alive);
            if (!survived) {
              bot.stats.score += 1;
            }
          }
        }
      } else {
        ts.roundWinners.push('draw');
      }

      const isSeriesFinished = series.currentRound >= series.totalRounds;
      if (isSeriesFinished) {
        const rankedFactions = factions.slice().sort((a, b) => b.score - a.score);
        if (
          rankedFactions.length >= 2 &&
          rankedFactions[0].score > rankedFactions[1].score
        ) {
          const champFaction = rankedFactions[0];
          ts.winnerTeam = champFaction.id;
          series.championId = `team-${champFaction.id}`;
          series.championName = `${champFaction.name}联盟`;
        } else {
          ts.winnerTeam = 'draw';
          series.championId = 'team-draw';
          series.championName = factions.length <= 2 ? '红蓝平手' : '多阵营平手';
        }
      }

      return {
        isSeriesFinished,
        winnerTeam: boutWinnerTeam,
        winnerName: winningFaction ? `${winningFaction.name}联盟` : null,
        isDraw: !boutWinnerTeam,
      };
    }

    return { isSeriesFinished: true };
  }

  function finishCombatBout(token, result) {
    if (token !== runToken) {
      return;
    }
    clearAllTimers();
    activeSim = null;
    activeMap = null;

    // Accumulate bot stats and leaderboard points.
    for (const botId of series.activeCombatantIds) {
      const bot = bots.get(botId);
      if (!bot) continue;
      const delta = result.scoresDelta?.[botId] ?? 0;
      const boutStats = result.statsByBot?.[botId] || {};
      bot.stats.score += delta;
      bot.stats.matchesPlayed += 1;
      bot.stats.kills += boutStats.kills ?? 0;
      bot.stats.deaths += boutStats.deaths ?? 0;
      bot.stats.selfKills += boutStats.selfKills ?? 0;
      bot.stats.nearMisses += boutStats.nearMisses ?? 0;
      bot.stats.shotsFired += boutStats.shotsFired ?? 0;
      bot.stats.shotsHit += boutStats.hitsLanded ?? boutStats.shotsHit ?? 0;
      if (!result.isDraw && result.winnerId === botId) {
        bot.stats.wins += 1;
      }
    }

    const wagerSettlement = settleWagers(result);
    lastResult = result;
    lastWagerSettlement = wagerSettlement;

    // Persist replay package (latest 10 bouts).
    const replayId = `replay-${Date.now()}-${++replaySeq}`;
    if (currentReplayDraft) {
      const replayPkg = {
        version: 1,
        id: replayId,
        createdAt: new Date().toISOString(),
        mode: series.mode,
        roundIndex: series.currentRound,
        matchLabel: series.matchLabel,
        activeMutator: series.activeMutator ? { ...series.activeMutator } : null,
        map: currentReplayDraft.map,
        combatants: currentReplayDraft.combatants,
        frames: currentReplayDraft.frames,
        result,
      };
      replays.unshift(replayPkg);
      if (replays.length > 10) {
        replays.length = 10;
      }
      currentReplayDraft = null;
    }

    const outcome = advanceTournamentStateAfterBout(result);
    const isSeriesFinished = Boolean(outcome.isSeriesFinished);

    series.roundHistory.push({
      round: series.currentRound,
      matchLabel: series.matchLabel,
      winnerId: outcome.winnerId !== undefined ? outcome.winnerId : (result.winnerId || null),
      winnerName:
        outcome.winnerName !== undefined ? outcome.winnerName : (result.winnerName || null),
      winnerTeam:
        outcome.winnerTeam !== undefined ? outcome.winnerTeam : (result.winnerTeam || null),
      isDraw: outcome.isDraw !== undefined ? outcome.isDraw : Boolean(result.isDraw),
      mutatorName: series.activeMutator?.name || null,
    });

    phase = 'ROUND_OVER';
    roundOverEndsAt = Date.now() + roundOverMs;

    broadcast({
      type: 'round_over',
      result,
      series: structuredClone(series),
      wagerSettlement,
      replayId,
      roundOverMs,
    });
    broadcastRoomState();

    roundOverTimer = setTimeout(() => {
      if (token !== runToken) {
        return;
      }
      if (isSeriesFinished) {
        if (!series.championId) {
          const champ = resolveSeriesChampionFromLeaderboard();
          series.championId = champ.id;
          series.championName = champ.name;
        }
        phase = 'SERIES_OVER';
        broadcast({
          type: 'series_over',
          series: structuredClone(series),
          leaderboard: getLeaderboard(),
          walletsLeaderboard: getWalletsLeaderboard(),
        });
        broadcastRoomState();
        return;
      }

      series.currentRound += 1;
      if (!prepareNextMatchup()) {
        const champ = resolveSeriesChampionFromLeaderboard();
        series.championId = series.championId || champ.id;
        series.championName = series.championName || champ.name;
        phase = 'SERIES_OVER';
        broadcast({
          type: 'series_over',
          series: structuredClone(series),
          leaderboard: getLeaderboard(),
          walletsLeaderboard: getWalletsLeaderboard(),
        });
        broadcastRoomState();
        return;
      }

      enterBettingOrCombat(token);
    }, roundOverMs);
  }

  function toggleBot(payload = {}) {
    const id = payload.id || payload.botId;
    const bot = bots.get(id);
    if (!bot) {
      return { status: 404, body: { ok: false, error: '未找到指定坦克' } };
    }
    const callerAccount =
      store && payload.accountId
        ? store.resolveAccountAuth(payload.accountId, payload.sessionToken)
        : null;
    const ownerAccountMatches = Boolean(
      callerAccount?.verified && bot.accountId && callerAccount.accountId === bot.accountId
    );
    if (
      !bot.isBuiltin &&
      !ownerAccountMatches &&
      payload.editToken !== undefined &&
      payload.editToken !== bot.editToken
    ) {
      return {
        status: 403,
        body: { ok: false, error: 'editToken 不匹配，无权切换该坦克出战状态' },
      };
    }
    bot.enabled = typeof payload.enabled === 'boolean' ? payload.enabled : !bot.enabled;
    persistBotsSnapshot();
    broadcastRoomState();
    return { status: 200, body: { ok: true, bot: toPublicBot(bot), room: getRoomState() } };
  }

  return {
    getRoomState,

    getReplayList() {
      return replays.map(summarizeReplay);
    },

    getLatestReplay() {
      return replays[0] || null;
    },

    getReplayById(id) {
      return replays.find((r) => r.id === id) || null;
    },

    async upsertBot(payload = {}) {
      const requestedId = payload.id || payload.botId;
      const requestedSlotId =
        typeof payload.slotId === 'string' && payload.slotId.trim()
          ? payload.slotId.trim().slice(0, 64)
          : null;
      const code = typeof payload.code === 'string' ? payload.code : '';
      const rawName = typeof payload.name === 'string' ? payload.name.trim() : '';

      if (!rawName) {
        return { status: 400, body: { ok: false, error: '坦克名称不能为空' } };
      }
      const cleanMeta = {
        name: rawName.slice(0, 24),
        author: (typeof payload.author === 'string' ? payload.author.trim() : '') || '匿名车手',
        color: normalizeColor(payload.color, '#22c55e'),
        accentColor: normalizeColor(payload.accentColor, '#bef264'),
        chassisStyle:
          payload.chassisStyle !== undefined
            ? normalizeChassisStyle(payload.chassisStyle)
            : undefined,
        treadStyle:
          payload.treadStyle !== undefined
            ? normalizeTreadStyle(payload.treadStyle)
            : undefined,
        barrelColor:
          payload.barrelColor !== undefined
            ? normalizeOptionalHexColor(payload.barrelColor)
            : undefined,
        bulletColor:
          payload.bulletColor !== undefined
            ? normalizeOptionalHexColor(payload.bulletColor)
            : undefined,
        treadColor:
          payload.treadColor !== undefined
            ? normalizeOptionalHexColor(payload.treadColor)
            : undefined,
        introTaunt: (typeof payload.introTaunt === 'string' ? payload.introTaunt.trim() : '').slice(0, 14),
        killTaunt: (typeof payload.killTaunt === 'string' ? payload.killTaunt.trim() : '').slice(0, 14),
      };
      cleanMeta.author = cleanMeta.author.slice(0, 24);

      const validation = await sandbox.validateBotSource(code);
      if (!validation.ok) {
        return {
          status: 400,
          body: { ok: false, error: validation.error || '脚本校验失败' },
        };
      }

      const requestedTeam =
        payload.team !== undefined ? normalizeFactionId(payload.team) : undefined;
      if (
        payload.team !== undefined &&
        payload.team !== null &&
        String(payload.team).trim() !== '' &&
        String(payload.team).trim().toLowerCase() !== 'auto' &&
        String(payload.team).trim().toLowerCase() !== 'none' &&
        !requestedTeam
      ) {
        return { status: 400, body: { ok: false, error: `不支持的阵营标识: ${payload.team}` } };
      }

      const callerAccount =
        store && payload.accountId
          ? store.resolveAccountAuth(payload.accountId, payload.sessionToken)
          : null;
      const verifiedAccountId = callerAccount?.verified ? callerAccount.accountId : null;
      const verifiedOwnerName = callerAccount?.verified ? callerAccount.username : null;

      // Resolve target existing bot either by explicit botId or by owning account's slotId
      // so a client with a lost/stale remoteBotId updates its original tank instead of spawning a twin.
      let existing = null;
      if (requestedId) {
        existing = bots.get(requestedId);
        if (!existing) {
          return {
            status: 404,
            body: { ok: false, error: '未找到指定坦克，请重置本地令牌后重新创建' },
          };
        }
        if (existing.isBuiltin) {
          return {
            status: 403,
            body: { ok: false, error: '内置陪练坦克不可覆盖修改' },
          };
        }
        const tokenMatches = Boolean(payload.editToken && payload.editToken === existing.editToken);
        const ownerAccountMatches = Boolean(
          verifiedAccountId && existing.accountId && verifiedAccountId === existing.accountId
        );
        if (!tokenMatches && !ownerAccountMatches) {
          return {
            status: 403,
            body: { ok: false, error: 'editToken 不匹配，无权覆盖该坦克脚本' },
          };
        }
      } else if (requestedSlotId && verifiedAccountId) {
        for (const candidate of bots.values()) {
          if (
            !candidate.isBuiltin &&
            candidate.accountId === verifiedAccountId &&
            candidate.slotId === requestedSlotId
          ) {
            existing = candidate;
            break;
          }
        }
      }

      // Strictly forbid duplicate tank names across the arena (case-insensitive, trimmed).
      const targetNameKey = normalizeTankNameKey(cleanMeta.name);
      let nameConflict = null;
      for (const candidate of bots.values()) {
        if (existing && candidate.id === existing.id) continue;
        if (normalizeTankNameKey(candidate.name) === targetNameKey) {
          nameConflict = candidate;
          break;
        }
      }
      if (nameConflict) {
        const ownConflict = Boolean(
          verifiedAccountId && nameConflict.accountId && nameConflict.accountId === verifiedAccountId
        );
        const shortTag = formatBotShortId(nameConflict.id);
        const conflictMsg = ownConflict
          ? `赛场中已存在你的同名坦克「${nameConflict.name}」(${shortTag})，禁止同名；请直接选中该槽位更新原车，或先改一个新名字再上场。`
          : `赛场中已存在同名坦克「${nameConflict.name}」（作者：${nameConflict.ownerUsername || nameConflict.author}），禁止同名，请更换名称后再上场。`;
        return {
          status: 409,
          body: {
            ok: false,
            duplicateName: true,
            conflictBotId: nameConflict.id,
            conflictOwnAccount: ownConflict,
            error: conflictMsg,
          },
        };
      }

      if (existing) {
        if (verifiedAccountId && !existing.accountId) {
          existing.accountId = verifiedAccountId;
          existing.ownerUsername = verifiedOwnerName;
        }
        if (requestedSlotId) {
          existing.slotId = requestedSlotId;
        }
        if (requestedTeam !== undefined) {
          existing.team = requestedTeam;
        }

        const effectiveTeam = existing.team ?? null;
        const deployedSignature = computeTankContentSignature({
          ...cleanMeta,
          chassisStyle: cleanMeta.chassisStyle ?? existing.chassisStyle,
          treadStyle: cleanMeta.treadStyle ?? existing.treadStyle,
          barrelColor: cleanMeta.barrelColor ?? existing.barrelColor,
          bulletColor: cleanMeta.bulletColor ?? existing.bulletColor,
          treadColor: cleanMeta.treadColor ?? existing.treadColor,
          team: effectiveTeam,
          code,
        });

        if (phase === 'COMBAT') {
          existing.pendingCode = code;
          existing.pendingMeta = cleanMeta;
          existing.hasPendingCode = true;
          if (verifiedAccountId && store && typeof store.syncDeployedBotToAccount === 'function') {
            store.syncDeployedBotToAccount(verifiedAccountId, existing);
          }
          broadcastRoomState();
          return {
            status: 200,
            body: {
              ok: true,
              id: existing.id,
              botId: existing.id,
              slotId: existing.slotId || null,
              editToken: existing.editToken,
              deployedSignature,
              updatedExisting: true,
              bot: toPublicBot(existing),
              hasPendingCode: true,
              queuedForNextBout: true,
            },
          };
        }

        existing.code = code;
        existing.name = cleanMeta.name;
        existing.author = cleanMeta.author;
        existing.color = cleanMeta.color;
        existing.accentColor = cleanMeta.accentColor;
        if (cleanMeta.chassisStyle !== undefined) {
          existing.chassisStyle = cleanMeta.chassisStyle;
        }
        if (cleanMeta.treadStyle !== undefined) {
          existing.treadStyle = cleanMeta.treadStyle;
        }
        if (cleanMeta.barrelColor !== undefined) {
          existing.barrelColor = cleanMeta.barrelColor;
        }
        if (cleanMeta.bulletColor !== undefined) {
          existing.bulletColor = cleanMeta.bulletColor;
        }
        if (cleanMeta.treadColor !== undefined) {
          existing.treadColor = cleanMeta.treadColor;
        }
        existing.introTaunt = cleanMeta.introTaunt;
        existing.killTaunt = cleanMeta.killTaunt;
        existing.pendingCode = null;
        existing.pendingMeta = null;
        existing.hasPendingCode = false;
        if (verifiedAccountId && store && typeof store.syncDeployedBotToAccount === 'function') {
          store.syncDeployedBotToAccount(verifiedAccountId, existing);
        }
        persistBotsSnapshot();
        broadcastRoomState();

        return {
          status: 200,
          body: {
            ok: true,
            id: existing.id,
            botId: existing.id,
            slotId: existing.slotId || null,
            editToken: existing.editToken,
            deployedSignature,
            updatedExisting: true,
            bot: toPublicBot(existing),
            hasPendingCode: false,
            queuedForNextBout: false,
          },
        };
      }

      const id = `bot-${crypto.randomUUID().slice(0, 8)}`;
      const editToken = crypto.randomBytes(16).toString('hex');
      const entry = {
        id,
        slotId: requestedSlotId,
        accountId: verifiedAccountId,
        ownerUsername: verifiedOwnerName,
        ...cleanMeta,
        chassisStyle: cleanMeta.chassisStyle || 'auto',
        treadStyle: cleanMeta.treadStyle || 'auto',
        barrelColor: cleanMeta.barrelColor || '',
        bulletColor: cleanMeta.bulletColor || '',
        treadColor: cleanMeta.treadColor || '',
        code,
        pendingCode: null,
        pendingMeta: null,
        hasPendingCode: false,
        isBuiltin: false,
        enabled: typeof payload.enabled === 'boolean' ? payload.enabled : true,
        team: requestedTeam ?? null,
        editToken,
        strikes: 0,
        overheated: false,
        avgTickMs: 0,
        stats: emptyStats(),
      };
      bots.set(id, entry);
      if (verifiedAccountId && store && typeof store.syncDeployedBotToAccount === 'function') {
        store.syncDeployedBotToAccount(verifiedAccountId, entry);
      }
      persistBotsSnapshot();
      broadcastRoomState();
      const deployedSignature = computeTankContentSignature(entry);

      return {
        status: 200,
        body: {
          ok: true,
          id,
          botId: id,
          slotId: entry.slotId || null,
          editToken,
          deployedSignature,
          updatedExisting: false,
          bot: toPublicBot(entry),
          hasPendingCode: false,
          queuedForNextBout: phase === 'COMBAT',
        },
      };
    },

    inspectBot(payload = {}) {
      const id = typeof (payload.id || payload.botId) === 'string' ? (payload.id || payload.botId).trim() : '';
      const existing = bots.get(id);
      if (!existing) {
        return { status: 404, body: { ok: false, error: '未找到指定主机坦克' } };
      }
      const callerAccount =
        store && payload.accountId
          ? store.resolveAccountAuth(payload.accountId, payload.sessionToken)
          : null;
      const verifiedAccountId = callerAccount?.verified ? callerAccount.accountId : null;
      const tokenMatches = Boolean(payload.editToken && payload.editToken === existing.editToken);
      const ownerAccountMatches = Boolean(
        verifiedAccountId && existing.accountId && verifiedAccountId === existing.accountId
      );
      const ownerPinProtected = Boolean(
        existing.accountId && store && store.isAccountPinProtected(existing.accountId)
      );

      if (existing.isBuiltin) {
        return {
          status: 200,
          body: {
            ok: true,
            editable: false,
            cloneable: true,
            bot: toPublicBot(existing),
            code: existing.code,
          },
        };
      }

      if (tokenMatches || ownerAccountMatches || !ownerPinProtected) {
        const effectiveCode = existing.hasPendingCode && existing.pendingCode ? existing.pendingCode : existing.code;
        const effectiveMeta = existing.hasPendingCode && existing.pendingMeta ? existing.pendingMeta : existing;
        const deployedSignature = computeTankContentSignature({
          ...existing,
          ...effectiveMeta,
          code: effectiveCode,
        });
        return {
          status: 200,
          body: {
            ok: true,
            editable: true,
            cloneable: true,
            bot: toPublicBot(existing),
            code: effectiveCode,
            editToken: existing.editToken,
            deployedSignature,
          },
        };
      }

      return {
        status: 200,
        body: {
          ok: true,
          editable: false,
          cloneable: false,
          requiresOwnerLogin: true,
          ownerUsername: existing.ownerUsername || existing.author,
          bot: toPublicBot(existing),
          error: `该坦克由受口令保护的账户「${existing.ownerUsername || existing.author}」管理，请切换至该账户后编辑代码`,
        },
      };
    },

    async deleteBot(payload = {}) {
      const id = payload.id || payload.botId;
      const existing = bots.get(id);
      if (!existing) {
        return { status: 404, body: { ok: false, error: '未找到指定坦克' } };
      }
      const callerAccount =
        store && payload.accountId
          ? store.resolveAccountAuth(payload.accountId, payload.sessionToken)
          : null;
      const ownerAccountMatches = Boolean(
        callerAccount?.verified && existing.accountId && callerAccount.accountId === existing.accountId
      );
      if (
        !existing.isBuiltin &&
        !ownerAccountMatches &&
        payload.editToken !== undefined &&
        payload.editToken !== existing.editToken
      ) {
        return {
          status: 403,
          body: { ok: false, error: 'editToken 不匹配，无权移除该坦克' },
        };
      }
      bots.delete(id);
      if (store && typeof store.detachDeployedBotFromAccounts === 'function') {
        store.detachDeployedBotFromAccounts(id);
      }
      persistBotsSnapshot();
      refundIneligibleWagers(Array.from(bots.keys()));
      await sandbox.removeBot(id);
      broadcastRoomState();
      return { status: 200, body: { ok: true, id, room: getRoomState() } };
    },

    assignBotTeam(payload = {}) {
      if (payload.clearAll === true) {
        for (const bot of bots.values()) {
          bot.team = null;
        }
        broadcastRoomState();
        return { status: 200, body: { ok: true, room: getRoomState() } };
      }

      if (payload.autoBalance === true) {
        const factionCount = clampInt(payload.factionCount ?? 2, 2, FACTIONS.length, 2);
        const enabledList = getEnabledBots();
        const pool = enabledList.length >= 2 ? enabledList : Array.from(bots.values());
        if (pool.length < 2) {
          return { status: 400, body: { ok: false, error: '至少需要 2 台坦克才能自动分配阵营' } };
        }
        const effectiveCount = Math.min(factionCount, pool.length);
        const targetIds = FACTIONS.slice(0, effectiveCount).map((f) => f.id);
        const drafted = snakeDraftAcrossFactions(pool, targetIds);
        for (const [fid, members] of drafted.entries()) {
          for (const member of members) {
            const live = bots.get(member.id);
            if (live) live.team = fid;
          }
        }
        broadcastRoomState();
        return { status: 200, body: { ok: true, factionCount: effectiveCount, room: getRoomState() } };
      }

      if (payload.assignments && typeof payload.assignments === 'object' && !Array.isArray(payload.assignments)) {
        const updates = [];
        for (const [botId, rawTeam] of Object.entries(payload.assignments)) {
          const bot = bots.get(botId);
          if (!bot) {
            return { status: 404, body: { ok: false, error: `未找到指定坦克: ${botId}` } };
          }
          const isExplicitClear =
            rawTeam === null ||
            rawTeam === undefined ||
            String(rawTeam).trim() === '' ||
            String(rawTeam).trim().toLowerCase() === 'auto' ||
            String(rawTeam).trim().toLowerCase() === 'none';
          const normalized = normalizeFactionId(rawTeam);
          if (!isExplicitClear && !normalized) {
            return { status: 400, body: { ok: false, error: `不支持的阵营标识: ${rawTeam}` } };
          }
          updates.push({ bot, team: isExplicitClear ? null : normalized });
        }
        for (const item of updates) {
          item.bot.team = item.team;
        }
        broadcastRoomState();
        return { status: 200, body: { ok: true, room: getRoomState() } };
      }

      const id = payload.id || payload.botId;
      const bot = bots.get(id);
      if (!bot) {
        return { status: 404, body: { ok: false, error: '未找到指定坦克' } };
      }
      const rawTeam = payload.team;
      const isExplicitClear =
        rawTeam === null ||
        rawTeam === undefined ||
        String(rawTeam).trim() === '' ||
        String(rawTeam).trim().toLowerCase() === 'auto' ||
        String(rawTeam).trim().toLowerCase() === 'none';
      const normalized = normalizeFactionId(rawTeam);
      if (!isExplicitClear && !normalized) {
        return { status: 400, body: { ok: false, error: `不支持的阵营标识: ${rawTeam}` } };
      }
      bot.team = isExplicitClear ? null : normalized;
      persistBotsSnapshot();
      broadcastRoomState();
      return { status: 200, body: { ok: true, bot: toPublicBot(bot), room: getRoomState() } };
    },

    toggleBot,

    toggleBuiltin: toggleBot,

    updateSettings(payload = {}) {
      if (payload.mode !== undefined) {
        if (!VALID_MODES.has(payload.mode)) {
          return { status: 400, body: { ok: false, error: `不支持的赛制模式: ${payload.mode}` } };
        }
        settings.mode = payload.mode;
      }
      if (payload.mazeScale !== undefined) {
        if (!VALID_MAZE_SCALES.has(payload.mazeScale)) {
          return { status: 400, body: { ok: false, error: `不支持的迷宫规模: ${payload.mazeScale}` } };
        }
        settings.mazeScale = payload.mazeScale;
      }
      if (payload.mapStyle !== undefined) {
        const cleanStyle =
          typeof payload.mapStyle === 'string' ? payload.mapStyle.trim().toLowerCase() : '';
        if (!VALID_MAP_STYLES.has(cleanStyle)) {
          return { status: 400, body: { ok: false, error: `不支持的地图样式: ${payload.mapStyle}` } };
        }
        settings.mapStyle = cleanStyle === 'random' ? 'random' : resolveMapStyle(cleanStyle);
      }
      if (payload.mapTheme !== undefined) {
        if (!VALID_MAP_THEMES.has(payload.mapTheme)) {
          return { status: 400, body: { ok: false, error: `不支持的地图配色: ${payload.mapTheme}` } };
        }
        settings.mapTheme = payload.mapTheme;
      }
      if (payload.roundSeconds !== undefined) {
        settings.roundSeconds = clampInt(payload.roundSeconds, 15, 300, settings.roundSeconds);
      }
      if (payload.totalRounds !== undefined) {
        settings.totalRounds = clampInt(payload.totalRounds, 1, 25, settings.totalRounds);
      }
      if (payload.bettingSeconds !== undefined) {
        settings.bettingSeconds = clampInt(payload.bettingSeconds, 0, 60, settings.bettingSeconds);
      }
      if (payload.maxBotsPerBout !== undefined) {
        settings.maxBotsPerBout = clampInt(payload.maxBotsPerBout, 2, 24, settings.maxBotsPerBout);
      }
      if (payload.maxAmmo !== undefined) {
        settings.maxAmmo = clampInt(payload.maxAmmo, 1, 12, settings.maxAmmo);
      }
      if (payload.maxBounces !== undefined) {
        settings.maxBounces = clampInt(payload.maxBounces, 0, 12, settings.maxBounces);
      }
      if (payload.tankSpeed !== undefined) {
        settings.tankSpeed = clampInt(payload.tankSpeed, 40, 300, settings.tankSpeed);
      }
      if (payload.tickBudgetMs !== undefined) {
        settings.tickBudgetMs = clampInt(payload.tickBudgetMs, 2, 25, settings.tickBudgetMs);
        if (sandbox && typeof sandbox.setTickBudgetMs === 'function') {
          sandbox.setTickBudgetMs(settings.tickBudgetMs);
        }
      }
      if (payload.randomMutators !== undefined) {
        settings.randomMutators = Boolean(payload.randomMutators);
      }

      if (phase === 'LOBBY') {
        series.mode = settings.mode;
        series.totalRounds = settings.totalRounds;
      }
      persistSettingsSnapshot();
      broadcastRoomState();
      return { status: 200, body: { ok: true, settings: { ...settings } } };
    },

    registerWallet(payload = {}) {
      const walletId =
        (typeof payload.walletId === 'string' && payload.walletId.trim()) ||
        `wallet-${crypto.randomUUID().slice(0, 8)}`;
      const requestedName =
        (typeof payload.name === 'string' && payload.name.trim()) ||
        (typeof payload.nickname === 'string' && payload.nickname.trim()) ||
        '';

      let wallet = wallets.get(walletId);
      if (!wallet) {
        const displayName = (requestedName || '局域网观众').slice(0, 20);
        wallet = {
          id: walletId,
          walletId,
          name: displayName,
          nickname: displayName,
          balance: 1000,
          totalWagered: 0,
          totalWon: 0,
          bailouts: 0,
          bailedOut: false,
        };
        wallets.set(walletId, wallet);
      } else if (requestedName) {
        const clean = requestedName.slice(0, 20);
        wallet.name = clean;
        wallet.nickname = clean;
      }

      broadcastRoomState();
      return { status: 200, body: { ok: true, wallet: toPublicWallet(wallet) } };
    },

    placeWager(payload = {}) {
      if (phase !== 'LOBBY' && phase !== 'BETTING') {
        return {
          status: 400,
          body: { ok: false, error: '当前处于激战或结算阶段，仅可在大厅/竞猜期押注' },
        };
      }
      const walletId = typeof payload.walletId === 'string' ? payload.walletId.trim() : '';
      const wallet = wallets.get(walletId);
      if (!wallet) {
        return {
          status: 404,
          body: { ok: false, error: '请先注册操盘手钱包后再下注' },
        };
      }

      const botId = typeof payload.botId === 'string' ? payload.botId.trim() : '';
      const bot = bots.get(botId);
      if (!bot || !bot.enabled) {
        return {
          status: 400,
          body: { ok: false, error: '所选押注坦克不存在或未启用' },
        };
      }

      if (phase === 'BETTING' && series.activeCombatantIds.length > 0 && !series.activeCombatantIds.includes(botId)) {
        return {
          status: 400,
          body: { ok: false, error: '本场对阵不包含该坦克，请选择本场出战坦克押注' },
        };
      }

      const amount = Number(payload.amount);
      if (!Number.isInteger(amount) || amount < 1) {
        return {
          status: 400,
          body: { ok: false, error: '押注金额必须为正整数' },
        };
      }
      if (amount > wallet.balance) {
        return {
          status: 400,
          body: { ok: false, error: `余额不足（当前 ${wallet.balance} 蛐蛐币）` },
        };
      }

      wallet.balance -= amount;
      wallet.totalWagered += amount;
      wallet.bailedOut = false;

      const wager = {
        id: `wager-${crypto.randomUUID().slice(0, 8)}`,
        walletId,
        botId,
        amount,
        createdAt: Date.now(),
      };
      activeWagers.push(wager);
      broadcastRoomState();

      return {
        status: 200,
        body: {
          ok: true,
          wager,
          wallet: toPublicWallet(wallet),
          wagers: getPublicWagersSummary(),
        },
      };
    },

    control(payload = {}) {
      const action = payload.action;

      if (action === 'reset_scores') {
        for (const bot of bots.values()) {
          bot.stats = emptyStats();
          bot.strikes = 0;
          bot.overheated = false;
          bot.avgTickMs = 0;
        }
        broadcastRoomState();
        return { status: 200, body: { ok: true, action } };
      }

      if (action === 'stop_series') {
        runToken += 1;
        clearAllTimers();
        activeSim = null;
        activeMap = null;
        activeSnapshot = null;
        currentReplayDraft = null;
        refundAllOpenWagers();
        phase = 'LOBBY';
        series = createBaseSeries({
          matchLabel: '比赛已停止 · 返回备战大厅',
        });
        broadcastRoomState();
        return { status: 200, body: { ok: true, action } };
      }

      if (action === 'skip_betting') {
        if (phase !== 'BETTING') {
          return { status: 400, body: { ok: false, error: '当前不在竞猜倒计时阶段' } };
        }
        startCombatBout(runToken);
        return { status: 200, body: { ok: true, action } };
      }

      if (action === 'start_series' || action === 'quick_bout') {
        const enabled = getEnabledBots();
        if (enabled.length < 2) {
          return {
            status: 400,
            body: { ok: false, error: '至少需要 2 台已启用的坦克才能开赛' },
          };
        }

        const isQuickBout = action === 'quick_bout';
        const mode = isQuickBout ? 'free_for_all' : settings.mode;

        let preBuiltTeamClash = null;
        if (mode === 'team_clash') {
          const roster = enabled.slice(0, settings.maxBotsPerBout);
          preBuiltTeamClash = buildMultiFactionTeamState(roster);
          if (!preBuiltTeamClash.ok) {
            return { status: 400, body: { ok: false, error: preBuiltTeamClash.error } };
          }
        }

        runToken += 1;
        const myToken = runToken;
        if (phase === 'BETTING' || phase === 'COMBAT') {
          refundAllOpenWagers();
        }
        clearAllTimers();
        activeSim = null;
        activeMap = null;
        activeSnapshot = null;
        currentReplayDraft = null;
        lastResult = null;
        lastWagerSettlement = null;

        if (mode === 'duel_bracket') {
          const bracket = buildSingleEliminationBracket(enabled);
          const playableTotal = countPlayableBracketMatches(bracket);
          series = createBaseSeries({
            mode,
            isQuickBout: false,
            currentRound: 1,
            totalRounds: playableTotal,
            matchLabel: '1v1 淘汰赛即将开始',
            bracket,
          });
        } else if (mode === 'king_of_hill') {
          const king = enabled[0];
          const challenger = enabled[1];
          const queueBotIds = enabled.slice(2).map((b) => b.id);
          series = createBaseSeries({
            mode,
            isQuickBout: false,
            currentRound: 1,
            totalRounds: settings.totalRounds,
            matchLabel: '擂台守擂悬赏赛即将开始',
            kingState: {
              kingBotId: king.id,
              kingName: king.name,
              kingColor: king.color,
              challengerBotId: challenger.id,
              challengerName: challenger.name,
              challengerColor: challenger.color,
              streak: 0,
              bountyPoints: 0,
              maxStreak: 0,
              maxStreakName: king.name,
              queueBotIds,
              queueBots: queueBotIds.map((id) => toBotChip(bots.get(id))).filter(Boolean),
              history: [],
            },
          });
        } else if (mode === 'round_robin') {
          const maxMatches = Math.max(settings.totalRounds * 2, 15);
          const robinState = buildRoundRobinState(enabled, maxMatches);
          series = createBaseSeries({
            mode,
            isQuickBout: false,
            currentRound: 1,
            totalRounds: robinState.matches.length,
            matchLabel: '循环积分联赛即将开始',
            robinState,
          });
        } else if (mode === 'elimination_royale') {
          const aliveBotIds = enabled.map((b) => b.id);
          series = createBaseSeries({
            mode,
            isQuickBout: false,
            currentRound: 1,
            totalRounds: Math.max(1, aliveBotIds.length - 1),
            matchLabel: '末位淘汰吃鸡赛即将开始',
            royaleState: {
              aliveBotIds,
              aliveBots: enabled.map(toBotChip),
              eliminatedBots: [],
            },
          });
        } else if (mode === 'bounty_blitz') {
          const roster = enabled.slice(0, settings.maxBotsPerBout);
          const initialLeader = resolveBountyLeader(roster) || roster[0];
          series = createBaseSeries({
            mode,
            isQuickBout: false,
            currentRound: 1,
            totalRounds: settings.totalRounds,
            matchLabel: '道具狂欢乱斗即将开始',
            bountyState: {
              leaderBotId: initialLeader.id,
              leaderName: initialLeader.name,
              leaderColor: initialLeader.color,
              bountyBonus: 2,
            },
          });
        } else if (mode === 'team_clash') {
          const built = preBuiltTeamClash || buildMultiFactionTeamState(enabled.slice(0, settings.maxBotsPerBout));
          series = createBaseSeries({
            mode,
            isQuickBout: false,
            currentRound: 1,
            totalRounds: settings.totalRounds,
            matchLabel:
              built.teamState.factions.length > 2
                ? `多阵营团战 (${built.teamState.factions.length}阵营) 即将开始`
                : '阵营团战即将开始',
            teamState: built.teamState,
          });
        } else {
          series = createBaseSeries({
            mode: 'free_for_all',
            isQuickBout,
            currentRound: 1,
            totalRounds: isQuickBout ? 1 : settings.totalRounds,
            matchLabel: isQuickBout ? '单局快斗即将开始' : '自由混战即将开始',
          });
        }

        if (!prepareNextMatchup()) {
          return { status: 400, body: { ok: false, error: '无法匹配出有效对局' } };
        }
        enterBettingOrCombat(myToken);
        return { status: 200, body: { ok: true, action, phase, series: structuredClone(series) } };
      }

      return { status: 400, body: { ok: false, error: `未知控制指令: ${action}` } };
    },

    dispose() {
      runToken += 1;
      clearAllTimers();
      activeSim = null;
      activeMap = null;
    },
  };
}
