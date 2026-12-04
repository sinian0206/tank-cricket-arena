/**
 * Browser Web Worker executing offline local sparring bouts against built-in Crickets.
 * Uses the exact same isomorphic shared simulation and geometry modules as the LAN server.
 */

import { createRng } from '../../shared/prng.js';
import { createArenaUtils } from '../../shared/geometry-utils.js';
import { BUILTIN_BOTS } from '../../shared/builtin-bots.js';
import { runBotBenchmark } from '../../shared/bot-benchmark.js';
import {
  buildPublicRules,
  createBoutSimulation,
  DEFAULT_SIM_CONFIG,
  sanitizeTankAction,
} from '../../shared/simulation.js';

const LOCAL_TICK_BUDGET_MS = 10;

let sim = null;
let bots = [];
let cachedBotMap = null;
let cachedRules = null;
let lastDebugDraws = {};

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * Recursively freezes a plain JSON-like structure so draft bots cannot mutate
 * the shared cached maze object across ticks inside the worker.
 *
 * @template T
 * @param {T} value
 * @returns {T}
 */
function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      deepFreeze(value[i]);
    }
  } else {
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
}

/**
 * Compiles a participant's `onTick(state, memory, utils)` source into a callable runner
 * while shadowing network/worker globals to keep local sparring deterministic and isolated.
 *
 * @param {string} code
 * @returns {(state: object, memory: object, utils: object) => object}
 */
function compileBotRunner(code) {
  if (typeof code !== 'string' || !code.trim()) {
    throw new Error('坦克脚本不能为空');
  }
  const compiled = new Function(
    'state',
    'memory',
    'utils',
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'importScripts',
    'postMessage',
    `"use strict";\n${code}\nif (typeof onTick !== 'function') {\n  throw new Error('脚本中必须定义 function onTick(state, memory, utils)');\n}\nreturn onTick(state, memory, utils);`
  );
  return (state, memory, utils) => compiled(state, memory, utils);
}

/**
 * Selects up to `count` distinct built-in sparring opponents, rotated deterministically by seed.
 *
 * @param {number} count
 * @param {number} seed
 * @returns {Array<object>}
 */
function pickBuiltInOpponents(count, seed) {
  const clamped = Math.max(1, Math.min(BUILTIN_BOTS.length, Number(count) || 2));
  const offset = Math.abs(Math.trunc(seed || 1)) % BUILTIN_BOTS.length;
  const picked = [];
  for (let i = 0; i < clamped; i++) {
    picked.push(BUILTIN_BOTS[(offset + i) % BUILTIN_BOTS.length]);
  }
  return picked;
}

const MAX_GARAGE_BRAWL_BOTS = 12;

/**
 * Generates a unique combatant ID inside the current local sparring bout.
 *
 * @param {unknown} rawId
 * @param {string} fallbackPrefix
 * @param {number} index
 * @param {Set<string>} usedIds
 * @returns {string}
 */
function resolveUniqueCombatantId(rawId, fallbackPrefix, index, usedIds) {
  const base =
    typeof rawId === 'string' && rawId.trim() ? rawId.trim() : `${fallbackPrefix}-${index}`;
  if (!usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }
  let suffix = 2;
  while (usedIds.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${base}-${suffix}`;
  usedIds.add(unique);
  return unique;
}

/**
 * Initializes a new local sparring bout simulation inside the worker and emits the map once on `ready`.
 * Supports both `'vs_builtin'` (draft vs built-in AI) and `'garage_brawl'` (multi-tank garage brawl).
 *
 * @param {{
 *   seq?: number,
 *   sparringMode?: 'vs_builtin' | 'garage_brawl',
 *   garageBots?: Array<object>,
 *   draftBot?: object,
 *   opponentCount?: number,
 *   seed?: number,
 *   config?: object
 * }} payload
 */
function handleInit(payload) {
  const seq = payload?.seq ?? 0;
  const seed = Number.isFinite(Number(payload?.seed)) ? Number(payload.seed) : Date.now();
  const sparringMode = payload?.sparringMode === 'garage_brawl' ? 'garage_brawl' : 'vs_builtin';
  const useGarageBrawl =
    sparringMode === 'garage_brawl' &&
    Array.isArray(payload?.garageBots) &&
    payload.garageBots.length > 0;

  let combatants = [];
  let autoFilledBuiltin = false;

  if (useGarageBrawl) {
    const selectedGarageBots = payload.garageBots.slice(0, MAX_GARAGE_BRAWL_BOTS);
    const usedIds = new Set();

    for (let idx = 0; idx < selectedGarageBots.length; idx++) {
      const bot = selectedGarageBots[idx] || {};
      const displayName =
        typeof bot.name === 'string' && bot.name.trim() ? bot.name.trim() : '坦克';
      let runner;
      try {
        runner = compileBotRunner(bot.code || '');
      } catch (err) {
        sim = null;
        bots = [];
        cachedBotMap = null;
        cachedRules = null;
        self.postMessage({
          type: 'compile_error',
          seq,
          error: `[${displayName}] ${err?.message || String(err)}`,
        });
        return;
      }

      combatants.push({
        id: resolveUniqueCombatantId(bot.id, 'garage', idx, usedIds),
        name: displayName,
        author: (typeof bot.author === 'string' && bot.author.trim()) || '本地车库',
        color: bot.color || '#22c55e',
        accentColor: bot.accentColor || '#bef264',
        chassisStyle: bot.chassisStyle || 'auto',
        treadStyle: bot.treadStyle || 'auto',
        barrelColor: bot.barrelColor || '',
        bulletColor: bot.bulletColor || '',
        treadColor: bot.treadColor || '',
        introTaunt: bot.introTaunt || '',
        killTaunt: bot.killTaunt || '',
        isDraft: Boolean(bot.isActiveDraft),
        isUserBot: true,
        reportNamePrefix: true,
        runner,
      });
    }

    if (selectedGarageBots.length < 2) {
      const filler = pickBuiltInOpponents(1, seed)[0];
      if (filler) {
        combatants.push({
          id: resolveUniqueCombatantId(filler.id, 'builtin', 0, usedIds),
          name: filler.name,
          author: filler.author,
          color: filler.color,
          accentColor: filler.accentColor,
          chassisStyle: filler.chassisStyle || 'auto',
          treadStyle: filler.treadStyle || 'auto',
          barrelColor: filler.barrelColor || '',
          bulletColor: filler.bulletColor || '',
          treadColor: filler.treadColor || '',
          introTaunt: filler.introTaunt,
          killTaunt: filler.killTaunt,
          isDraft: false,
          isUserBot: false,
          reportNamePrefix: false,
          runner: compileBotRunner(filler.code),
        });
        autoFilledBuiltin = true;
      }
    }
  } else {
    const draft = payload?.draftBot || {};

    let draftRunner;
    try {
      draftRunner = compileBotRunner(draft.code || '');
    } catch (err) {
      sim = null;
      bots = [];
      cachedBotMap = null;
      cachedRules = null;
      self.postMessage({
        type: 'compile_error',
        seq,
        error: err?.message || String(err),
      });
      return;
    }

    const opponents = pickBuiltInOpponents(payload?.opponentCount ?? 2, seed);
    combatants = [
      {
        id: 'draft-player',
        name: (draft.name || '我的小蛐蛐').trim() || '我的小蛐蛐',
        author: (draft.author || '本地调试').trim() || '本地调试',
        color: draft.color || '#22c55e',
        accentColor: draft.accentColor || '#bef264',
        chassisStyle: draft.chassisStyle || 'auto',
        treadStyle: draft.treadStyle || 'auto',
        barrelColor: draft.barrelColor || '',
        bulletColor: draft.bulletColor || '',
        treadColor: draft.treadColor || '',
        introTaunt: draft.introTaunt || '',
        killTaunt: draft.killTaunt || '',
        isDraft: true,
        isUserBot: true,
        reportNamePrefix: false,
        runner: draftRunner,
      },
      ...opponents.map((bot, idx) => ({
        id: bot.id || `builtin-${idx}`,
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
        isDraft: false,
        isUserBot: false,
        reportNamePrefix: false,
        runner: compileBotRunner(bot.code),
      })),
    ];
  }

  const simConfig = {
    ...DEFAULT_SIM_CONFIG,
    ...(payload?.config || {}),
  };

  sim = createBoutSimulation(
    simConfig,
    combatants.map(({ runner, isDraft, isUserBot, reportNamePrefix, ...meta }) => meta),
    seed
  );

  bots = combatants.map((bot, idx) => {
    const rng = createRng((seed ^ ((idx + 1) * 0x9e3779b9)) >>> 0);
    return {
      id: bot.id,
      name: bot.name,
      isDraft: bot.isDraft,
      isUserBot: bot.isUserBot,
      reportNamePrefix: bot.reportNamePrefix,
      runner: bot.runner,
      memory: Object.create(null),
      utils: createArenaUtils(() => rng.nextFloat()),
      telemetry: {
        decisions: 0,
        totalDecisionMs: 0,
        maxDecisionMs: 0,
        overBudgetCount: 0,
        errors: 0,
        firstError: null,
      },
    };
  });

  // Cache one immutable public map view (including openNeighbors) so per-tick decision
  // calls never clone wall arrays while bots still read `state.map`.
  const initialPublicState = bots.length > 0
    ? sim.getPublicStateForBot(bots[0].id, { includeMap: true })
    : null;
  cachedBotMap = initialPublicState?.map ? deepFreeze(structuredClone(initialPublicState.map)) : null;
  cachedRules = initialPublicState?.rules || buildPublicRules(simConfig);

  lastDebugDraws = {};

  self.postMessage({
    type: 'ready',
    seq,
    sparringMode: useGarageBrawl ? 'garage_brawl' : 'vs_builtin',
    autoFilledBuiltin,
    snapshot: sim.getSnapshot({ includeMap: true }),
    debugDraws: lastDebugDraws,
  });
}

/**
 * Advances the local sparring simulation by 1..3 ticks without cloning or re-sending `map`.
 *
 * @param {{ seq?: number, steps?: number }} payload
 */
function handleStep(payload) {
  const seq = payload?.seq ?? 0;
  if (!sim) {
    self.postMessage({
      type: 'step_error',
      seq,
      error: '沙盒尚未初始化',
    });
    return;
  }

  const steps = Math.max(1, Math.min(3, Math.floor(Number(payload?.steps) || 1)));
  const startedAt = nowMs();
  let draftError = null;
  let lastStepOut = null;
  let ticksExecuted = 0;
  const collectedEvents = [];

  while (ticksExecuted < steps && !sim.isFinished()) {
    const actionsByBotId = {};

    if (sim.shouldRequestBotDecisions()) {
      for (const bot of bots) {
        const publicState = sim.getPublicStateForBot(bot.id, { includeMap: false });
        if (!publicState?.me?.alive) {
          continue;
        }
        if (!publicState.map && cachedBotMap) {
          publicState.map = cachedBotMap;
        }
        let rawAction = null;
        const decisionStartMs = nowMs();
        if (typeof bot.utils.__beginTick === 'function') {
          bot.utils.__beginTick(LOCAL_TICK_BUDGET_MS);
        }
        try {
          rawAction = bot.runner(publicState, bot.memory, bot.utils);
        } catch (err) {
          bot.telemetry.errors += 1;
          const errMsg = err?.message || String(err);
          if (bot.telemetry.firstError === null) {
            bot.telemetry.firstError = errMsg;
          }
          if (bot.isUserBot || bot.isDraft) {
            const formatted = bot.reportNamePrefix ? `[${bot.name}] ${errMsg}` : errMsg;
            if (!draftError || bot.isDraft) {
              draftError = formatted;
            }
          }
          rawAction = { throttle: 0, turn: 0, shoot: false };
        }
        const decisionMs = Math.max(0, nowMs() - decisionStartMs);
        bot.telemetry.decisions += 1;
        bot.telemetry.totalDecisionMs += decisionMs;
        if (decisionMs > bot.telemetry.maxDecisionMs) {
          bot.telemetry.maxDecisionMs = decisionMs;
        }
        if (decisionMs > LOCAL_TICK_BUDGET_MS) {
          bot.telemetry.overBudgetCount += 1;
        }
        const cleanAction = sanitizeTankAction(rawAction);
        actionsByBotId[bot.id] = cleanAction;
        lastDebugDraws[bot.id] = cleanAction.debugDraw || [];
      }
    }

    lastStepOut = sim.step(actionsByBotId);
    if (lastStepOut?.events?.length) {
      for (let i = 0; i < lastStepOut.events.length; i++) {
        collectedEvents.push(lastStepOut.events[i]);
      }
    }
    ticksExecuted += 1;
  }

  const batchElapsedMs = nowMs() - startedAt;
  const elapsedMs = ticksExecuted > 0 ? batchElapsedMs / ticksExecuted : batchElapsedMs;
  const snapshot = sim.getSnapshot({ includeMap: false });
  if (collectedEvents.length > 0) {
    snapshot.events = collectedEvents;
  }
  const finished = sim.isFinished();
  const result = finished ? sim.getResult() : null;
  let botTelemetry = null;
  let rules = null;
  if (finished) {
    botTelemetry = {};
    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i];
      botTelemetry[bot.id] = { ...bot.telemetry };
    }
    rules =
      cachedRules ||
      (bots[0] ? sim.getPublicStateForBot(bots[0].id, { includeMap: false })?.rules : null) ||
      buildPublicRules(DEFAULT_SIM_CONFIG);
  }

  self.postMessage({
    type: 'frame',
    seq,
    elapsedMs,
    batchElapsedMs,
    stepsExecuted: ticksExecuted,
    snapshot,
    stepOut: lastStepOut,
    finished,
    result,
    ...(finished ? { botTelemetry, rules } : {}),
    draftError,
    debugDraws: lastDebugDraws,
  });
}

/**
 * Validates that untrusted bot source compiles cleanly and defines `onTick` before benchmarking.
 *
 * @param {string} code
 */
function assertBotDefinesOnTick(code) {
  if (typeof code !== 'string' || !code.trim()) {
    throw new Error('坦克脚本不能为空');
  }
  const probe = new Function(
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'importScripts',
    'postMessage',
    `"use strict";\n${code}\nif (typeof onTick !== 'function') {\n  throw new Error('脚本中必须定义 function onTick(state, memory, utils)');\n}`
  );
  probe();
}

/**
 * Executes a standalone multi-seed benchmark without disturbing any active sparring bout.
 *
 * @param {{
 *   seq?: number,
 *   draftBot?: object,
 *   seeds?: number | Array<number | string>,
 *   mazeScale?: 'compact' | 'standard' | 'spacious' | 'colossal',
 *   opponents?: 'builtin' | Array<object>,
 *   config?: object
 * }} payload
 */
function handleBenchmark(payload) {
  const seq = payload?.seq ?? 0;
  const draft = payload?.draftBot || {};
  const seeds = payload?.seeds ?? 8;
  const mazeScale = payload?.mazeScale || 'standard';
  const rawOpponents = payload?.opponents;
  const opponents =
    Array.isArray(rawOpponents) && rawOpponents.length > 0 ? rawOpponents : BUILTIN_BOTS;

  try {
    const candidateCode = typeof draft.code === 'string' ? draft.code : '';
    compileBotRunner(candidateCode);
    assertBotDefinesOnTick(candidateCode);

    const candidate = {
      id: typeof draft.id === 'string' && draft.id.trim() ? draft.id.trim() : 'draft-player',
      name: (draft.name || '我的小蛐蛐').trim() || '我的小蛐蛐',
      color: draft.color || '#22c55e',
      accentColor: draft.accentColor || '#bef264',
      chassisStyle: draft.chassisStyle || 'auto',
      treadStyle: draft.treadStyle || 'auto',
      barrelColor: draft.barrelColor || '',
      bulletColor: draft.bulletColor || '',
      treadColor: draft.treadColor || '',
      introTaunt: draft.introTaunt || '',
      killTaunt: draft.killTaunt || '',
      code: candidateCode,
    };

    const { summary, rounds } = runBotBenchmark({
      candidate,
      opponents,
      compile: (code) => compileBotRunner(code),
      seeds,
      mazeScale,
      config: payload?.config && typeof payload.config === 'object' ? payload.config : {},
      tickBudgetMs: LOCAL_TICK_BUDGET_MS,
      onProgress({ done, total }) {
        self.postMessage({
          type: 'benchmark_progress',
          seq,
          done,
          total,
        });
      },
    });

    self.postMessage({
      type: 'benchmark_done',
      seq,
      summary,
      rounds,
    });
  } catch (err) {
    self.postMessage({
      type: 'benchmark_error',
      seq,
      error: err?.message || String(err),
    });
  }
}

if (typeof self !== 'undefined') {
  self.onmessage = (event) => {
    const msg = event?.data;
    if (!msg || typeof msg !== 'object') {
      return;
    }
    if (msg.type === 'init') {
      handleInit(msg);
    } else if (msg.type === 'step') {
      handleStep(msg);
    } else if (msg.type === 'benchmark') {
      handleBenchmark(msg);
    }
  };
}
