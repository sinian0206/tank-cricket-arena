/**
 * @fileoverview Broadcast Arena (/arena) controller: full-refresh-rate interpolated Canvas
 * rendering via tactical-renderer, zero-thrash dirty-checked HUD overlays, 3-tab tactical
 * dock, WebSocket & REST room synchronization, procedural WebAudio triggers, tournament
 * visualizations, wager pool controls, host settings, and offline replay center.
 */

import { attachNumericParamGuard, initAllNumericParamGuards } from './input-guards.js';
import { setupDialog, openModalDialog } from './dialog-utils.js';
import { createAudioSynth } from './audio-synth.js';
import { createTacticalRenderer } from './tactical-renderer.js';
import { initTabs } from './tabs-utils.js';
import { initThemeToggle } from './theme-utils.js';
import {
  FACTIONS,
  getFactionMeta,
  TANK_CHASSIS_STYLES,
  TANK_TREAD_STYLES,
  normalizeChassisStyle,
  normalizeTreadStyle,
} from '/shared/factions.js';
import {
  VIDEO_QUALITY_PRESETS,
  exportReplayToHdVideo,
  triggerBlobDownload,
  formatBytes,
} from './video-exporter.js';

const STORAGE_KEYS = {
  walletId: 'tca_wallet_id_v1',
  walletName: 'tca_wallet_name_v1',
  soundMuted: 'tank_cricket_sound_muted',
  brainOverlay: 'tank_cricket_brain_overlay',
  nameOnly: 'tank_cricket_name_only',
  dockCollapsed: 'tank_cricket_dock_collapsed',
};

const PHASE_LABELS = {
  LOBBY: '备战大厅',
  BETTING: '押注倒计时',
  COMBAT: '激战中',
  ROUND_OVER: '本局结算',
  SERIES_OVER: '系列赛收官',
};

const MODE_LABELS = {
  free_for_all: '自由混战',
  duel_bracket: '1v1 淘汰赛',
  king_of_hill: '擂台守擂赛',
  round_robin: '循环积分联赛',
  elimination_royale: '末位淘汰吃鸡赛',
  bounty_blitz: '道具狂欢乱斗',
  team_clash: '多阵营团战',
};

const MODE_DESCRIPTIONS = {
  free_for_all: '所有启用的坦克同场混战，按击杀与存活累计积分。',
  duel_bracket: '单败淘汰 1v1 对决树，轮空自动晋级，一路过关斩将角逐总冠军。',
  king_of_hill: '1v1 守擂车轮战，连胜越长悬赏越高，终结擂主可独享高额连胜赏金。',
  round_robin: '全员两两捉对循环积分（胜 3 分 / 平 1 分 / 负 0 分），凭稳定战绩争冠。',
  elimination_royale: '全员同场吃鸡，每局淘汰表现最末位坦克，高压电网逐局提速直至决出唯一幸存者。',
  bounty_blitz: '高能高频道具刷屏 + 每局自动随机趣味词条，击杀当前赏金榜首可额外获得 +2 赏金分！',
  team_clash: '支持红蓝双队及最多 6 阵营自由指派协同作战（友军免伤），也可一键均衡分队，率先夺得更高阵营胜场的队伍获胜。',
};

const WEAPON_LABELS = {
  SHIELD: '护盾',
  SCATTER: '散弹',
  LASER: '三跳蓄力激光',
  HOMING: '追踪导弹',
  OVERDRIVE: '涡轮过载',
  EMP: '电磁冲击',
  AMMO_BOX: '弹药箱',
  CLOAK: '光学迷彩',
  SHOCKWAVE: '斥力脉冲',
  BREACHER: '破甲高爆弹',
};

const CHASSIS_STYLE_LABELS = Object.freeze(
  Object.assign({}, ...TANK_CHASSIS_STYLES.map((item) => ({ [item.id]: item.name })))
);

const TREAD_STYLE_LABELS = Object.freeze(
  Object.assign({}, ...TANK_TREAD_STYLES.map((item) => ({ [item.id]: item.name })))
);

const LEGACY_MAP_THEME_MIGRATION = Object.freeze({
  slate: 'ivory',
  blueprint: 'drafting',
  forest: 'olive',
  monochrome: 'obsidian',
});

function normalizeMapThemeSelection(raw) {
  if (!raw || raw === 'auto') return 'auto';
  const key = String(raw).trim().toLowerCase();
  return LEGACY_MAP_THEME_MIGRATION[key] || key;
}

const AWARD_META = {
  geometry_prof: { title: '几何学教授', icon: '📐', fallbackDesc: '折射弹道击杀最多' },
  boomerang_master: { title: '回旋镖大师', icon: '🪃', fallbackDesc: '反弹自杀次数夺魁' },
  evasion_god: { title: '凌波微步', icon: '💨', fallbackDesc: '贴脸擦弹躲避最多' },
  stormtrooper: { title: '人体描边大师', icon: '🎯', fallbackDesc: '空枪率与打墙次数最高' },
};

const MAX_KILL_LOG_ITEMS = 30;
const TOAST_TTL_MS = 4500;
const HUD_STRIP_MIN_INTERVAL_MS = 100;
const TELEMETRY_INTERVAL_MS = 250;

/**
 * Copies text safely on both HTTPS and plain-HTTP LAN origins.
 *
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyTextOfflineSafe(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for non-secure HTTP LAN contexts
    }
  }
  const helper = document.createElement('textarea');
  helper.value = text;
  helper.setAttribute('readonly', '');
  helper.style.position = 'fixed';
  helper.style.opacity = '0';
  document.body.appendChild(helper);
  helper.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  helper.remove();
  return ok;
}

/**
 * Normalizes SuddenDeath rectangle from either `{ active, x, y, width, height }`
 * or `{ minX, minY, maxX, maxY }` into `{ isShrinking, minX, minY, maxX, maxY }`.
 *
 * @param {object | null | undefined} sd
 * @param {object | null | undefined} map
 * @returns {{ isShrinking: boolean, minX: number, minY: number, maxX: number, maxY: number } | null}
 */
function normalizeSuddenDeathRect(sd, map) {
  if (!sd || !map) return null;
  const mapW = Number(map.width) || 720;
  const mapH = Number(map.height) || 560;
  const minX = Number.isFinite(sd.minX) ? sd.minX : Number(sd.x ?? 0);
  const minY = Number.isFinite(sd.minY) ? sd.minY : Number(sd.y ?? 0);
  const maxX = Number.isFinite(sd.maxX) ? sd.maxX : minX + Number(sd.width ?? mapW);
  const maxY = Number.isFinite(sd.maxY) ? sd.maxY : minY + Number(sd.height ?? mapH);
  const isShrinking = Boolean(sd.active) || minX > 1 || minY > 1 || maxX < mapW - 1 || maxY < mapH - 1;
  return { isShrinking, minX, minY, maxX, maxY };
}

/**
 * Escapes text for safe insertion into HTML text nodes or attributes.
 *
 * @param {unknown} value
 * @returns {string}
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Formats seconds into mm:ss display.
 *
 * @param {number} totalSeconds
 * @returns {string}
 */
function formatClock(totalSeconds) {
  const clamped = Math.max(0, Math.ceil(Number(totalSeconds) || 0));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Reads an integer input element safely if valid.
 *
 * @param {HTMLInputElement} inputEl
 * @returns {number | null}
 */
function readIntInput(inputEl) {
  if (!inputEl) return null;
  const raw = String(inputEl.value ?? '').trim();
  if (!/^-?\d+$/.test(raw)) return null;
  const num = Number(raw);
  return Number.isSafeInteger(num) ? num : null;
}

function setTextIfChanged(el, nextText) {
  if (el && el.textContent !== nextText) {
    el.textContent = nextText;
  }
}

function setHiddenIfChanged(el, nextHidden) {
  const hiddenBool = Boolean(nextHidden);
  if (el && el.hidden !== hiddenBool) {
    el.hidden = hiddenBool;
  }
}

function setDisabledIfChanged(el, nextDisabled) {
  const disabledBool = Boolean(nextDisabled);
  if (el && el.disabled !== disabledBool) {
    el.disabled = disabledBool;
  }
}

function setDatasetIfChanged(el, key, nextValue) {
  if (el && el.dataset && el.dataset[key] !== nextValue) {
    el.dataset[key] = nextValue;
  }
}

/**
 * Queries and caches all arena DOM elements.
 *
 * @returns {Record<string, HTMLElement | null>}
 */
function queryElements() {
  return {
    copyLanUrlBtn: document.getElementById('copy-lan-url-btn'),
    lanUrlText: document.getElementById('lan-url-text'),
    copyLanFeedback: document.getElementById('copy-lan-feedback'),
    modePill: document.getElementById('mode-pill'),
    phaseBadge: document.getElementById('phase-badge'),
    roundBadge: document.getElementById('round-badge'),
    countdownTimer: document.getElementById('countdown-timer'),
    fpsTelemetryPill: document.getElementById('fps-telemetry-pill'),
    brainOverlayToggle: document.getElementById('brain-overlay-toggle'),
    nameOnlyToggle: document.getElementById('name-only-toggle'),
    soundToggle: document.getElementById('sound-toggle'),
    toggleDockBtn: document.getElementById('toggle-dock-btn'),
    restoreDockBtn: document.getElementById('restore-dock-btn'),
    fullscreenStageBtn: document.getElementById('fullscreen-stage-btn'),
    openReplayBtn: document.getElementById('open-replay-btn'),
    openSettingsBtn: document.getElementById('open-settings-btn'),
    themeToggleBtn: document.getElementById('theme-toggle-btn'),

    btnStartSeries: document.getElementById('btn-start-series'),
    btnQuickBout: document.getElementById('btn-quick-bout'),
    btnSkipBetting: document.getElementById('btn-skip-betting'),
    btnStopSeries: document.getElementById('btn-stop-series'),
    btnResetScores: document.getElementById('btn-reset-scores'),

    quickModeSelect: document.getElementById('quick-mode-select'),
    quickMapStyleSelect: document.getElementById('quick-map-style-select'),
    quickMapThemeSelect: document.getElementById('quick-map-theme-select'),

    arenaViewportCol: document.getElementById('arena-viewport-col'),
    arenaStageFrame: document.getElementById('arena-stage-frame'),
    canvas: document.getElementById('arena-canvas'),
    combatantHudStrip: document.getElementById('combatant-hud-strip'),
    matchBanner: document.getElementById('match-banner'),
    mutatorBanner: document.getElementById('mutator-banner'),
    wsStatusPill: document.getElementById('ws-status-pill'),
    replayModePill: document.getElementById('replay-mode-pill'),
    openAwardsBtn: document.getElementById('open-awards-btn'),
    bulletTimeBanner: document.getElementById('bullet-time-banner'),
    suddenDeathBanner: document.getElementById('sudden-death-banner'),
    killFeedToasts: document.getElementById('kill-feed-toasts'),
    actionFeedback: document.getElementById('action-feedback'),

    replayPlayerBar: document.getElementById('replay-player-bar'),
    replayPlayPauseBtn: document.getElementById('replay-play-pause-btn'),
    replayScrubber: document.getElementById('replay-scrubber'),
    replayTimeText: document.getElementById('replay-time-text'),
    replayBarExportVideoBtn: document.getElementById('replay-bar-export-video-btn'),
    replayBarExportBtn: document.getElementById('replay-bar-export-btn'),
    replayExitBtn: document.getElementById('replay-exit-btn'),

    aftermathPanel: document.getElementById('aftermath-panel'),
    aftermathHeading: document.getElementById('aftermath-heading'),
    aftermathWinnerLine: document.getElementById('aftermath-winner-line'),
    aftermathAwardsGrid: document.getElementById('aftermath-awards-grid'),
    aftermathPayoutsWrap: document.getElementById('aftermath-payouts-wrap'),
    aftermathExportVideoBtn: document.getElementById('aftermath-export-video-btn'),
    aftermathModalBtn: document.getElementById('aftermath-modal-btn'),
    aftermathDismissBtn: document.getElementById('aftermath-dismiss-btn'),

    arenaDock: document.getElementById('arena-dock'),
    arenaTabs: document.getElementById('arena-tabs'),
    killUnreadBadge: document.getElementById('kill-unread-badge'),
    killFeedList: document.getElementById('kill-feed-list'),

    duelBracketCard: document.getElementById('duel-bracket-card'),
    bracketStatusBadge: document.getElementById('bracket-status-badge'),
    duelBracketTree: document.getElementById('duel-bracket-tree'),
    kingHillCard: document.getElementById('king-hill-card'),
    kingHillBody: document.getElementById('king-hill-body'),
    roundRobinCard: document.getElementById('round-robin-card'),
    robinProgressBadge: document.getElementById('robin-progress-badge'),
    roundRobinBody: document.getElementById('round-robin-body'),
    royaleCard: document.getElementById('royale-card'),
    royaleAliveBadge: document.getElementById('royale-alive-badge'),
    royaleBody: document.getElementById('royale-body'),
    teamClashCard: document.getElementById('team-clash-card'),
    teamClashScoreBadge: document.getElementById('team-clash-score-badge'),
    teamClashBody: document.getElementById('team-clash-body'),
    bountyBlitzCard: document.getElementById('bounty-blitz-card'),
    bountyBlitzBadge: document.getElementById('bounty-blitz-badge'),
    bountyBlitzBody: document.getElementById('bounty-blitz-body'),

    combatantCountBadge: document.getElementById('combatant-count-badge'),
    standingsList: document.getElementById('standings-list'),

    totalPotBadge: document.getElementById('total-pot-badge'),
    walletNameLabel: document.getElementById('wallet-name-label'),
    walletBalanceLabel: document.getElementById('wallet-balance-label'),
    wagerTargetSelect: document.getElementById('wager-target-select'),
    wagerAllinBtn: document.getElementById('wager-allin-btn'),
    wagerAmountInput: document.getElementById('wager-amount-input'),
    placeWagerBtn: document.getElementById('place-wager-btn'),
    wagerFeedback: document.getElementById('wager-feedback'),
    wagerPoolList: document.getElementById('wager-pool-list'),
    walletsLeaderboard: document.getElementById('wallets-leaderboard'),

    settingsDialog: document.getElementById('settings-dialog'),
    settingsForm: document.getElementById('settings-form'),
    cfgModeSelect: document.getElementById('cfg-mode-select'),
    modeRuleHint: document.getElementById('mode-rule-hint'),
    cfgRandomMutators: document.getElementById('cfg-random-mutators'),
    cfgMapStyleSelect: document.getElementById('cfg-map-style-select'),
    cfgMapThemeSelect: document.getElementById('cfg-map-theme-select'),
    settingsErrorBanner: document.getElementById('settings-error-banner'),

    replayDialog: document.getElementById('replay-dialog'),
    exportVideoBtn: document.getElementById('export-video-btn'),
    exportVideoQuality: document.getElementById('export-video-quality'),
    exportVideoAudio: document.getElementById('export-video-audio'),
    exportReplayBtn: document.getElementById('export-replay-btn'),
    importReplayFile: document.getElementById('import-replay-file'),
    refreshReplaysBtn: document.getElementById('refresh-replays-btn'),
    replayDialogStatus: document.getElementById('replay-dialog-status'),
    replayHistoryList: document.getElementById('replay-history-list'),

    videoExportDialog: document.getElementById('video-export-dialog'),
    videoExportMeta: document.getElementById('video-export-meta'),
    videoExportPreview: document.getElementById('video-export-preview'),
    videoExportProgress: document.getElementById('video-export-progress'),
    videoExportStatus: document.getElementById('video-export-status'),
    videoExportFeedback: document.getElementById('video-export-feedback'),
    cancelVideoExportBtn: document.getElementById('cancel-video-export-btn'),
    closeVideoExportBtn: document.getElementById('close-video-export-btn'),

    awardsDialog: document.getElementById('awards-dialog'),
    awardsDialogBody: document.getElementById('awards-dialog-body'),
  };
}

/**
 * Classifies a kill/self-kill event into Chinese broadcast copy and visual kind.
 *
 * @param {object} ev
 * @param {object | null} snapshot
 * @param {object | null} room
 * @returns {{ kind: string, label: string, html: string }}
 */
function formatKillEvent(ev, snapshot, room) {
  const tankLookup = new Map();
  for (const bot of room?.bots || []) tankLookup.set(bot.id, bot);
  for (const tank of snapshot?.tanks || []) tankLookup.set(tank.id, tank);

  const killerInfo = ev.killerId ? tankLookup.get(ev.killerId) : null;
  const victimInfo = ev.victimId ? tankLookup.get(ev.victimId) : null;

  const killerName = ev.killerName || ev.attackerName || killerInfo?.name || '未知坦克';
  const victimName = ev.victimName || ev.targetName || victimInfo?.name || '目标';
  const killerColor = ev.killerColor || killerInfo?.color || '#38bdf8';
  const victimColor = ev.victimColor || victimInfo?.color || '#f87171';
  const bounces = Number(ev.bounces ?? ev.bounceCount ?? 0);
  const cause = String(ev.cause || ev.weapon || ev.type || '').toLowerCase();

  const isSelfKill =
    ev.type === 'self_kill' ||
    ev.isSelfKill === true ||
    (ev.killerId && ev.victimId && ev.killerId === ev.victimId);

  let kind = 'kill';
  let badgeText = '击毁';
  if (isSelfKill) {
    kind = 'self_kill';
    badgeText = '回旋镖自杀';
  } else if (cause.includes('sudden') || cause.includes('electric')) {
    kind = 'sudden_death';
    badgeText = '电网淘汰';
  } else if (cause.includes('breacher')) {
    kind = 'breacher';
    badgeText = '破甲高爆';
  } else if (cause.includes('shockwave')) {
    kind = 'shockwave';
    badgeText = '斥力反杀';
  } else if (cause.includes('laser')) {
    kind = 'ricochet';
    badgeText = bounces > 0 ? `${bounces}跳激光穿透` : '三跳激光穿透';
  } else if (cause.includes('homing')) {
    kind = 'ricochet';
    badgeText = '追踪导弹锁定';
  } else if (bounces > 0 || cause.includes('ricochet')) {
    kind = 'ricochet';
    badgeText = bounces > 1 ? `${bounces}次折射盲狙` : '折射盲狙';
  } else if (cause.includes('scatter')) {
    kind = 'kill';
    badgeText = '散弹轰杀';
  }

  const text = isSelfKill
    ? `[${badgeText}] ${victimName} 被自己的炮弹带走`
    : cause.includes('sudden')
      ? `[${badgeText}] ${victimName} 触碰绝杀高压电网`
      : `[${badgeText}] ${killerName} 击毁 ${victimName}`;

  const html = isSelfKill
    ? `<span class="badge badge-danger">${escapeHtml(badgeText)}</span> <span class="tank-badge" style="--badge-bg: ${escapeHtml(victimColor)}">${escapeHtml(victimName)}</span> 误伤自身`
    : cause.includes('sudden')
      ? `<span class="badge badge-danger">${escapeHtml(badgeText)}</span> <span class="tank-badge" style="--badge-bg: ${escapeHtml(victimColor)}">${escapeHtml(victimName)}</span>`
      : `<span class="badge badge-accent">${escapeHtml(badgeText)}</span> <span class="tank-badge" style="--badge-bg: ${escapeHtml(killerColor)}">${escapeHtml(killerName)}</span> ➔ <span class="tank-badge" style="--badge-bg: ${escapeHtml(victimColor)}">${escapeHtml(victimName)}</span>`;

  return { kind, label: text, html };
}

/**
 * Triggers procedural WebAudio effects for discrete snapshot events.
 *
 * @param {Array<object>} events
 * @param {object} synth
 */
function playEventSounds(events, synth) {
  if (!Array.isArray(events) || events.length === 0) return;

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    const type = String(ev?.type || '');
    if (type === 'shoot') {
      synth.playShoot(ev.weapon || 'NORMAL');
    } else if (type === 'laser_charge') {
      synth.playLaserCharge?.();
    } else if (type === 'wall_bounce' || type === 'bounce') {
      synth.playBounce(ev.bounces ?? ev.bounceCount ?? 1);
    } else if (type === 'shield_break') {
      synth.playShieldBreak();
    } else if (type === 'emp_pulse') {
      synth.playEmpPulse?.();
    } else if (type === 'ammo_refill') {
      synth.playAmmoPickup?.();
    } else if (type === 'cloak_engage') {
      synth.playCloak?.();
    } else if (type === 'shockwave_pulse') {
      synth.playShockwave?.();
    } else if (type === 'breacher_blast') {
      synth.playBreacherBlast?.();
    } else if (type === 'powerup_pickup' || type === 'pickup') {
      const pickupKind = String(ev.kind || ev.powerupKind || '').toUpperCase();
      if (pickupKind === 'OVERDRIVE') {
        synth.playOverdrive?.();
      } else if (pickupKind !== 'AMMO_BOX' && pickupKind !== 'CLOAK') {
        synth.playPickup();
      }
    } else if (type === 'sudden_death_zap' || type === 'sudden_death') {
      synth.playSuddenDeathZap();
    } else if (type === 'kill' || type === 'self_kill') {
      synth.playExplosion();
    }
  }
}

/**
 * Bootstraps the Broadcast Arena controller once the DOM is ready.
 */
function initArenaPage() {
  const els = queryElements();
  if (!els.canvas) return;

  const scoreboardCapsule = els.countdownTimer?.closest('.broadcast-scoreboard-capsule') || null;

  initThemeToggle(els.themeToggleBtn);
  const tabsCtrl = initTabs(els.arenaTabs);

  const synth = createAudioSynth({
    initialMuted: localStorage.getItem(STORAGE_KEYS.soundMuted) === '1',
  });
  synth.bindUnlockGesture(window);

  if (els.soundToggle) {
    els.soundToggle.checked = !synth.isMuted();
  }

  const brainStored = localStorage.getItem(STORAGE_KEYS.brainOverlay);
  const viewOpts = {
    brainOverlay: brainStored === null ? false : brainStored === '1',
    nameOnly: localStorage.getItem(STORAGE_KEYS.nameOnly) === '1',
  };
  if (els.brainOverlayToggle) {
    els.brainOverlayToggle.checked = viewOpts.brainOverlay;
  }

  let dockCollapsed = localStorage.getItem(STORAGE_KEYS.dockCollapsed) === '1';

  /**
   * Toggles Name-Only clean presentation mode across DOM overlays and Canvas labels.
   *
   * @param {boolean} enabled
   * @param {{ persist?: boolean }} [opts={}]
   */
  function setNameOnlyMode(enabled, { persist = true } = {}) {
    const next = Boolean(enabled);
    viewOpts.nameOnly = next;
    if (els.nameOnlyToggle) {
      els.nameOnlyToggle.checked = next;
    }
    setDatasetIfChanged(els.arenaViewportCol, 'nameOnly', next ? 'true' : 'false');
    setDatasetIfChanged(els.arenaStageFrame, 'nameOnly', next ? 'true' : 'false');
    if (persist) {
      localStorage.setItem(STORAGE_KEYS.nameOnly, next ? '1' : '0');
    }
  }

  /**
   * Collapses or expands the right tactical dock for theater-width viewing.
   *
   * @param {boolean} collapsed
   * @param {{ persist?: boolean }} [opts={}]
   */
  function setDockCollapsed(collapsed, { persist = true } = {}) {
    dockCollapsed = Boolean(collapsed);
    document.body.classList.toggle('dock-collapsed', dockCollapsed);
    if (els.toggleDockBtn) {
      els.toggleDockBtn.setAttribute('aria-expanded', String(!dockCollapsed));
      setTextIfChanged(els.toggleDockBtn, dockCollapsed ? '[Z] 展开侧栏' : '[Z] 宽屏剧场');
    }
    if (els.restoreDockBtn) {
      setHiddenIfChanged(els.restoreDockBtn, !dockCollapsed);
    }
    if (persist) {
      localStorage.setItem(STORAGE_KEYS.dockCollapsed, dockCollapsed ? '1' : '0');
    }
  }

  function syncFullscreenButton() {
    const isFs = Boolean(document.fullscreenElement && document.fullscreenElement === els.arenaStageFrame);
    if (els.fullscreenStageBtn) {
      setTextIfChanged(els.fullscreenStageBtn, isFs ? '[F] 退出全屏' : '[F] 全屏战场');
      els.fullscreenStageBtn.setAttribute('aria-pressed', String(isFs));
    }
  }

  /**
   * Enters or exits native browser fullscreen on `#arena-stage-frame`.
   */
  async function toggleStageFullscreen() {
    if (!els.arenaStageFrame) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen?.();
      } else {
        await els.arenaStageFrame.requestFullscreen?.();
      }
    } catch {
      // Browser may reject fullscreen if invoked without a trusted user gesture
    }
  }

  setNameOnlyMode(viewOpts.nameOnly, { persist: false });
  setDockCollapsed(dockCollapsed, { persist: false });
  syncFullscreenButton();

  // Initialize shared dialogs and numeric input guards
  setupDialog(els.settingsDialog);
  setupDialog(els.replayDialog);
  setupDialog(els.videoExportDialog);
  setupDialog(els.awardsDialog);
  initAllNumericParamGuards(document);
  if (els.wagerAmountInput) {
    attachNumericParamGuard(els.wagerAmountInput, { min: 1, max: 100000, label: '下注金额' });
  }

  const state = {
    room: null,
    liveSnapshot: null,
    liveMap: null,
    cachedMap: null,
    lastAppliedMapRef: null,
    lastProcessedTick: -1,
    lastBulletTimeActive: false,
    walletId: localStorage.getItem(STORAGE_KEYS.walletId) || '',
    walletName: localStorage.getItem(STORAGE_KEYS.walletName) || '大屏操盘手',
    lastBalance: null,
    aftermathDismissedKey: '',
    lastResult: null,
    lastPayouts: [],
    replaysCatalog: [],
    activeReplay: null,
    replayFrameIdx: 0,
    replayPlaying: false,
    replaySpeed: 1,
    replayLastTickMs: 0,
    replayAccumMs: 0,
    lastCountdownSecPlayed: -1,
    toasts: [],
    nextToastExpiryAt: Infinity,
    killHistory: [],
    unreadKills: 0,
    ws: null,
    lastHudStripMs: 0,
    lastHudStripSig: '',
    lastTelemetryMs: 0,
    tickTimestamps: [],
    lastLiveTickAt: 0,
  };

  function handleRendererEvents(events, snap) {
    playEventSounds(events, synth);
    if (!state.activeReplay && Array.isArray(events)) {
      for (let i = 0; i < events.length; i += 1) {
        const ev = events[i];
        if (ev && (ev.type === 'kill' || ev.type === 'self_kill' || ev.type === 'sudden_death_zap')) {
          addKillToastAndLog(ev, snap);
        }
      }
    }
  }

  const renderer = createTacticalRenderer(els.canvas, {
    showFpsHud: false,
    padding: 6,
    onEvents: handleRendererEvents,
  });

  function applyCachedMap(map) {
    if (!map) return;
    state.cachedMap = map;
    if (state.lastAppliedMapRef !== map) {
      state.lastAppliedMapRef = map;
      renderer.setMap(map);
    }
  }

  function showBanner(el, message, tone = 'info') {
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.hidden = false;
    el.dataset.tone = tone;
    el.textContent = message;
  }

  function updateKillUnreadBadge() {
    if (!els.killUnreadBadge) return;
    if (state.unreadKills <= 0) {
      setHiddenIfChanged(els.killUnreadBadge, true);
      setTextIfChanged(els.killUnreadBadge, '0');
    } else {
      setTextIfChanged(els.killUnreadBadge, state.unreadKills > 99 ? '99+' : String(state.unreadKills));
      setHiddenIfChanged(els.killUnreadBadge, false);
    }
  }

  els.arenaTabs?.addEventListener('tabchange', (event) => {
    if (event.detail?.tabId === 'tab-killfeed') {
      state.unreadKills = 0;
      updateKillUnreadBadge();
    }
  });

  function addKillToastAndLog(ev, snap = state.liveSnapshot) {
    const formatted = formatKillEvent(ev, snap, state.room);
    state.toasts.unshift({
      id: `${Date.now()}-${Math.random()}`,
      kind: formatted.kind,
      text: formatted.label,
      expiresAt: performance.now() + TOAST_TTL_MS,
    });
    if (state.toasts.length > 2) state.toasts.length = 2;

    state.killHistory.unshift({
      kind: formatted.kind,
      html: formatted.html,
      tick: ev.tick ?? snap?.tick ?? 0,
    });
    if (state.killHistory.length > MAX_KILL_LOG_ITEMS) {
      state.killHistory.length = MAX_KILL_LOG_ITEMS;
    }

    if (tabsCtrl.getSelectedTab()?.id !== 'tab-killfeed') {
      state.unreadKills += 1;
      updateKillUnreadBadge();
    }

    renderKillHistory();
    renderToasts();
  }

  function renderToasts(now = performance.now()) {
    if (!els.killFeedToasts) return;
    state.toasts = state.toasts.filter((t) => t.expiresAt > now);
    state.nextToastExpiryAt =
      state.toasts.length > 0
        ? state.toasts.reduce((min, t) => Math.min(min, t.expiresAt), Infinity)
        : Infinity;

    els.killFeedToasts.innerHTML = state.toasts
      .map((t) => `<div class="kill-toast hud-enter" data-kind="${escapeHtml(t.kind)}">${escapeHtml(t.text)}</div>`)
      .join('');
  }

  function renderKillHistory() {
    if (!els.killFeedList) return;
    if (state.killHistory.length === 0) {
      els.killFeedList.innerHTML = '<li class="muted-text">尚无战报事件，开战后将实时滚动播报。</li>';
      return;
    }
    els.killFeedList.innerHTML = state.killHistory
      .map((item) => {
        const sec = ((Number(item.tick) || 0) / 60).toFixed(1);
        return `<li class="kill-feed-item"><div>${item.html}</div><span class="mono-num muted-text">${sec}s</span></li>`;
      })
      .join('');
  }

  function updateCombatantHudStrip(room, activeSnap, now = performance.now(), force = false) {
    if (!els.combatantHudStrip) return;
    if (!force && now - state.lastHudStripMs < HUD_STRIP_MIN_INTERVAL_MS) {
      return;
    }
    state.lastHudStripMs = now;

    const snapTanks = Array.isArray(activeSnap?.tanks) ? activeSnap.tanks : null;
    let items = [];
    if (snapTanks && snapTanks.length > 0) {
      items = snapTanks.map((t) => ({
        id: t.id,
        name: t.name || t.id,
        color: t.color || '#22c55e',
        accent: t.accent || t.accentColor || '',
        bulletColor: t.bulletColor || '',
        alive: t.alive !== false,
        shield: Boolean(t.shield || t.hasShield),
        weapon: t.specialWeapon || t.weapon || 'NORMAL',
        overdrive: Number(t.overdriveTicks ?? 0) > 0,
        cloak: Number(t.cloakTicks ?? 0) > 0,
        ammoBoost: Number(t.ammoBoostTicks ?? 0) > 0,
        ammoCapBoost: Number(t.ammoCapBoostTicks ?? 0) > 0,
        tacticalItem: t.tacticalItem || null,
        team: t.team || null,
        overheated: Boolean(t.overheated),
        kills: Number(t.kills ?? 0),
      }));
    } else if (room && Array.isArray(room.bots)) {
      const enabledBots = room.bots.filter((b) => b.enabled !== false);
      const activeIds = room.series?.activeCombatantIds;
      const maxBots = Number(room.settings?.maxBotsPerBout ?? 10);
      const roster =
        Array.isArray(activeIds) && activeIds.length > 0
          ? enabledBots.filter((b) => activeIds.includes(b.id))
          : enabledBots.slice(0, maxBots);
      items = roster.map((b) => ({
        id: b.id,
        name: b.name,
        color: b.color || '#22c55e',
        accent: b.accentColor || b.accent || '',
        bulletColor: b.bulletColor || '',
        alive: true,
        shield: false,
        weapon: 'NORMAL',
        overdrive: false,
        cloak: false,
        ammoBoost: false,
        ammoCapBoost: false,
        tacticalItem: null,
        team: null,
        overheated: Boolean(b.overheated),
        kills: Number(b.kills ?? 0),
      }));
    }

    const sig = items
      .map(
        (t) =>
          `${t.id}:${t.color}:${t.accent}:${t.bulletColor}:${t.alive ? 1 : 0}:${t.shield ? 1 : 0}:${t.weapon}:${t.overdrive ? 1 : 0}:${t.cloak ? 1 : 0}:${t.ammoBoost ? 1 : 0}:${t.ammoCapBoost ? 1 : 0}:${t.tacticalItem || ''}:${t.team || ''}:${t.overheated ? 1 : 0}:${t.kills}`
      )
      .join('|');
    if (sig === state.lastHudStripSig) {
      return;
    }
    state.lastHudStripSig = sig;

    if (items.length === 0) {
      els.combatantHudStrip.innerHTML = '';
      return;
    }

    els.combatantHudStrip.innerHTML = items
      .map((t) => {
        const statusText = t.alive ? '存活' : 'KO';
        const fMeta = t.team ? getFactionMeta(t.team) : null;
        const teamPrefix = fMeta ? `[${fMeta.shortName}] ` : '';
        const chipAccent = t.accent || t.color || '#38bdf8';
        const accentDot = t.bulletColor && t.bulletColor !== t.color
          ? `<span class="hud-chip-dot" style="--dot-swatch: ${escapeHtml(t.bulletColor)}" aria-hidden="true"></span>`
          : '';
        const shieldBadge = t.shield ? '<span class="badge badge-accent">护盾</span>' : '';
        const overdriveBadge = t.overdrive ? '<span class="badge badge-warning">⚡过载</span>' : '';
        const cloakBadge = t.cloak ? '<span class="badge badge-cloak">隐身</span>' : '';
        const ammoBadge = t.ammoBoost
          ? '<span class="badge badge-ammo">速装+2</span>'
          : t.ammoCapBoost
            ? '<span class="badge badge-ammo">弹仓+2</span>'
            : '';
        const itemLabel = t.tacticalItem ? WEAPON_LABELS[t.tacticalItem] || t.tacticalItem : '';
        const itemBadge = itemLabel ? `<span class="badge badge-accent">持:${escapeHtml(itemLabel)}</span>` : '';
        const weaponName = t.weapon && t.weapon !== 'NORMAL' ? WEAPON_LABELS[t.weapon] || t.weapon : '';
        const weaponTone = t.weapon === 'BREACHER' ? 'badge-breacher' : 'badge-warning';
        const weaponBadge = weaponName ? `<span class="badge ${weaponTone}">${escapeHtml(weaponName)}</span>` : '';
        const heatBadge = t.overheated ? '<span class="badge badge-danger">过热</span>' : '';
        return `
          <div class="hud-tank-chip" data-alive="${t.alive ? 'true' : 'false'}" style="--chip-accent: ${escapeHtml(chipAccent)}">
            <span class="tank-badge" style="--badge-bg: ${escapeHtml(t.color)}">${teamPrefix}${escapeHtml(t.name)}</span>
            ${accentDot}
            ${shieldBadge}
            ${overdriveBadge}
            ${cloakBadge}
            ${ammoBadge}
            ${itemBadge}
            ${weaponBadge}
            ${heatBadge}
            <span class="hud-chip-meta">${statusText} · ${t.kills}杀</span>
          </div>
        `;
      })
      .join('');
  }

  function recordTickArrival(tick, now) {
    if (tick === undefined || tick === null) return;
    state.lastLiveTickAt = now;
    state.tickTimestamps.push(now);
    const cutoff = now - 1000;
    while (state.tickTimestamps.length > 0 && state.tickTimestamps[0] < cutoff) {
      state.tickTimestamps.shift();
    }
  }

  function updateFpsTelemetry(now, force = false) {
    if (!els.fpsTelemetryPill) return;
    if (!force && now - state.lastTelemetryMs < TELEMETRY_INTERVAL_MS) {
      return;
    }
    state.lastTelemetryMs = now;

    const metrics = renderer.getMetrics();
    const renderFps = Math.round(metrics.fps || 0);

    const cutoff = now - 1000;
    while (state.tickTimestamps.length > 0 && state.tickTimestamps[0] < cutoff) {
      state.tickTimestamps.shift();
    }

    let tpsVal = 60;
    if (state.activeReplay) {
      tpsVal = Math.round(30 * state.replaySpeed);
    } else if (state.room?.phase === 'COMBAT' && now - state.lastLiveTickAt < 1500 && state.tickTimestamps.length > 1) {
      tpsVal = state.tickTimestamps.length;
    }

    setTextIfChanged(els.fpsTelemetryPill, `${renderFps} FPS · ${tpsVal} TPS`);
  }

  async function apiPost(url, payload) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `请求失败 (${res.status})`);
    }
    return data;
  }

  async function fetchRoomState() {
    try {
      const res = await fetch('/api/room');
      if (res.ok) {
        const data = await res.json();
        const room = data?.room || data;
        if (room) applyRoomState(room);
      }
    } catch {
      // WebSocket reconnect will sync state
    }
  }

  async function ensureWallet() {
    try {
      const data = await apiPost('/api/wallet', {
        walletId: state.walletId || undefined,
        name: state.walletName,
      });
      const wallet = data.wallet || data;
      if (wallet?.walletId || wallet?.id) {
        state.walletId = wallet.walletId || wallet.id;
        state.walletName = wallet.name || state.walletName;
        localStorage.setItem(STORAGE_KEYS.walletId, state.walletId);
        localStorage.setItem(STORAGE_KEYS.walletName, state.walletName);
      }
      updateWalletUi(wallet);
    } catch {
      // Wallet sync will retry on next action
    }
  }

  function updateWalletUi(wallet) {
    if (!wallet) return;
    setTextIfChanged(els.walletNameLabel, wallet.name || state.walletName);
    if (els.walletBalanceLabel && Number.isFinite(Number(wallet.balance))) {
      const bal = Number(wallet.balance);
      if (state.lastBalance !== null && bal > state.lastBalance && (wallet.bailoutGranted || wallet.bailedOut)) {
        showBanner(els.wagerFeedback, '余额不足已自动触发低保续杯 +200 蛐蛐币！', 'warning');
      }
      state.lastBalance = bal;
      setTextIfChanged(els.walletBalanceLabel, `${bal} 币`);
    }
  }

  function syncCombatHudDirty(room, activeSnap, now = performance.now(), forceHudStrip = false) {
    const phase = room?.phase || 'LOBBY';
    const mapForBounds = activeSnap?.map || state.cachedMap || room?.activeSnapshot?.map;

    let timeRemaining = 0;
    if (phase === 'BETTING' && room?.bettingEndsAt) {
      timeRemaining = Math.max(0, (room.bettingEndsAt - Date.now()) / 1000);
    } else if (phase === 'ROUND_OVER' && room?.roundOverEndsAt) {
      timeRemaining = Math.max(0, (room.roundOverEndsAt - Date.now()) / 1000);
    } else if (Number.isFinite(room?.countdownSeconds)) {
      timeRemaining = room.countdownSeconds;
    }

    let suddenDeathActive = false;
    if (activeSnap) {
      if ((phase === 'COMBAT' || state.activeReplay) && Number.isFinite(activeSnap.timeRemaining)) {
        timeRemaining = activeSnap.timeRemaining;
      }
      const sdNorm = normalizeSuddenDeathRect(activeSnap.suddenDeathRect, mapForBounds);
      if (sdNorm && sdNorm.isShrinking) {
        suddenDeathActive = true;
      }
    }

    setTextIfChanged(els.countdownTimer, formatClock(timeRemaining));
    setDatasetIfChanged(els.countdownTimer, 'phase', phase);
    setDatasetIfChanged(els.countdownTimer, 'suddenDeath', suddenDeathActive ? 'true' : 'false');
    setDatasetIfChanged(scoreboardCapsule, 'phase', phase);
    setDatasetIfChanged(scoreboardCapsule, 'suddenDeath', suddenDeathActive ? 'true' : 'false');

    setDatasetIfChanged(els.arenaStageFrame, 'suddenDeath', suddenDeathActive ? 'true' : 'false');
    setDatasetIfChanged(els.arenaStageFrame, 'bulletTime', activeSnap?.bulletTimeActive ? 'true' : 'false');
    setHiddenIfChanged(els.suddenDeathBanner, !suddenDeathActive);
    setHiddenIfChanged(els.bulletTimeBanner, !activeSnap?.bulletTimeActive);

    updateCombatantHudStrip(room, activeSnap, now, forceHudStrip);
  }

  function syncHeaderAndStageMeta(room, activeSnap) {
    if (!room) return;
    const lanUrl = room.lan?.primaryUrl || room.lanInfo?.primaryUrl || room.primaryUrl || window.location.origin;
    setTextIfChanged(els.lanUrlText, lanUrl);

    const phase = room.phase || 'LOBBY';
    setTextIfChanged(els.phaseBadge, state.activeReplay ? '回放播放中' : (PHASE_LABELS[phase] || phase));

    const roundIdx = Number(room.series?.currentRound ?? room.roundIndex ?? 0);
    const totalRounds = Number(room.series?.totalRounds ?? room.settings?.totalRounds ?? 5);
    setTextIfChanged(els.roundBadge, `第 ${roundIdx} / ${totalRounds} 局`);

    const mode = room.series?.mode || room.settings?.mode || room.mode || 'free_for_all';
    setTextIfChanged(els.modePill, MODE_LABELS[mode] || mode);

    if (els.matchBanner) {
      let bannerText;
      if (state.activeReplay) {
        bannerText = `正在回放：${state.activeReplay.matchLabel || state.activeReplay.id || '历史战役'}`;
      } else {
        const activeCount =
          room.series?.activeCombatantIds?.length ||
          room.bots?.filter((b) => b.enabled !== false).length ||
          0;
        bannerText =
          room.series?.matchLabel ||
          room.matchLabel ||
          `${MODE_LABELS[mode] || mode} · ${activeCount} 台参战`;
      }
      setTextIfChanged(els.matchBanner, bannerText);
    }

    if (els.mutatorBanner) {
      const m = state.activeReplay ? (state.activeReplay.activeMutator || null) : (room.series?.activeMutator || null);
      if (m && m.name) {
        const iconPrefix = m.icon ? `${m.icon} ` : '';
        const descSuffix = m.desc ? ` · ${m.desc}` : '';
        setTextIfChanged(els.mutatorBanner, `${iconPrefix}本局词条：${m.name}${descSuffix}`);
        setHiddenIfChanged(els.mutatorBanner, false);
      } else {
        setHiddenIfChanged(els.mutatorBanner, true);
        setTextIfChanged(els.mutatorBanner, '');
      }
    }

    setDisabledIfChanged(els.btnSkipBetting, phase !== 'BETTING');
    syncCombatHudDirty(room, activeSnap, performance.now(), true);
  }

  function renderTournamentPanels(room) {
    const series = room?.series || {};
    const mode = series.mode || room?.settings?.mode || room?.mode || 'free_for_all';
    const botsById = new Map((room?.bots || []).map((b) => [b.id, b]));

    const resolveBotSlot = (slot) => {
      if (!slot) return null;
      if (typeof slot === 'string') {
        const found = botsById.get(slot);
        return { id: slot, name: found?.name || slot, color: found?.color || '#64748b' };
      }
      const found = slot.id ? botsById.get(slot.id) : null;
      return {
        id: slot.id || '',
        name: slot.name || found?.name || slot.id || '未知坦克',
        color: slot.color || found?.color || '#64748b',
      };
    };

    // 1. 1v1 Duel Bracket tree
    if (els.duelBracketCard && els.duelBracketTree) {
      const bracket = series.bracket || room?.bracket;
      const showBracket = mode === 'duel_bracket' && bracket && Array.isArray(bracket.rounds);
      setHiddenIfChanged(els.duelBracketCard, !showBracket);
      if (showBracket) {
        setTextIfChanged(
          els.bracketStatusBadge,
          series.championName ? `冠军：${series.championName}` : '单败淘汰进行中'
        );
        els.duelBracketTree.innerHTML = bracket.rounds
          .map((roundMatches, rIdx) => {
            const title = rIdx === bracket.rounds.length - 1 ? '总决赛' : `第 ${rIdx + 1} 轮`;
            const matchesHtml = roundMatches
              .map((m) => {
                const isActive = m.matchId && m.matchId === bracket.currentMatchId;
                const aName = m.botA?.name || m.botAName || (m.botA ? String(m.botA) : '轮空 BYE');
                const bName = m.botB?.name || m.botBName || (m.botB ? String(m.botB) : '轮空 BYE');
                const aId = m.botA?.id || m.botAId || m.botA;
                const bId = m.botB?.id || m.botBId || m.botB;
                const aWin = m.winnerId && m.winnerId === aId;
                const bWin = m.winnerId && m.winnerId === bId;
                const metaPills = [];
                if (m.status === 'bye') {
                  metaPills.push('<span class="badge badge-muted">轮空晋级</span>');
                }
                if (m.winWeapon) {
                  const weaponText =
                    WEAPON_LABELS[m.winWeapon] || (m.winWeapon === 'NORMAL' ? '主炮绝杀' : m.winWeapon);
                  metaPills.push(`<span class="badge badge-accent">${escapeHtml(weaponText)}</span>`);
                }
                if (m.tieBreakReason) {
                  metaPills.push(`<span class="badge badge-warning">${escapeHtml(m.tieBreakReason)}</span>`);
                }
                if (Number(m.durationTicks) > 0) {
                  const sec = (Number(m.durationTicks) / 60).toFixed(1);
                  metaPills.push(`<span class="badge badge-muted mono-num">${sec}s</span>`);
                }
                const metaHtml = metaPills.length > 0 ? `<div class="bracket-match-meta">${metaPills.join('')}</div>` : '';
                return `
                  <div class="bracket-match ${isActive ? 'is-active' : ''}">
                    <div class="bracket-slot ${aWin ? 'is-winner' : ''}">
                      <span>${escapeHtml(aName)}</span>
                      <span>${aWin ? '👑 胜' : ''}</span>
                    </div>
                    <div class="bracket-slot ${bWin ? 'is-winner' : ''}">
                      <span>${escapeHtml(bName)}</span>
                      <span>${bWin ? '👑 胜' : ''}</span>
                    </div>
                    ${metaHtml}
                  </div>
                `;
              })
              .join('');
            return `<div class="bracket-round"><h3 class="bracket-round-title">${title}</h3>${matchesHtml}</div>`;
          })
          .join('');
      }
    }

    // 2. King of the Hill panel (with bountyPoints badge, colored queueBots chips & recent history)
    if (els.kingHillCard && els.kingHillBody) {
      const king = series.kingState || room?.kingState;
      const showKing = mode === 'king_of_hill' && king;
      setHiddenIfChanged(els.kingHillCard, !showKing);
      if (showKing) {
        const bountyPoints = Number(king.bountyPoints ?? king.streak ?? 0);
        const queueEntries =
          Array.isArray(king.queueBots) && king.queueBots.length > 0
            ? king.queueBots
            : (king.queueBotIds || []).map((id) => resolveBotSlot(id));
        const queueHtml = queueEntries
          .filter(Boolean)
          .map((bot, idx) => {
            const name = bot.name || bot.id || '挑战者';
            const color = bot.color || botsById.get(bot.id)?.color || '#64748b';
            return `<span class="tank-badge" style="--badge-bg: ${escapeHtml(color)}">#${idx + 1} ${escapeHtml(name)}</span>`;
          })
          .join('');

        const historyItems = Array.isArray(king.history) ? king.history.slice(-5).reverse() : [];
        const historyHtml =
          historyItems.length > 0
            ? `
              <div>
                <div class="muted-text" style="margin-bottom: 0.3rem;">近期攻擂战报</div>
                <div class="king-history-list">
                  ${historyItems
                    .map((h) => {
                      const tagHtml = h.dethroned
                        ? `<span class="badge badge-danger">篡位 +${Number(h.bountyAwarded ?? 0)} 分</span>`
                        : '<span class="badge badge-success">守擂成功</span>';
                      return `
                        <div class="king-history-item">
                          <span><strong class="mono-num">R${Number(h.round ?? 0)}</strong> ${escapeHtml(h.kingName || '擂主')} vs ${escapeHtml(h.challengerName || '挑战者')} ➔ <strong>${escapeHtml(h.winnerName || '平局')}</strong></span>
                          ${tagHtml}
                        </div>
                      `;
                    })
                    .join('')}
                </div>
              </div>
            `
            : '';

        els.kingHillBody.innerHTML = `
          <div class="king-crown-card">
            <div>
              <div class="muted-text">当前擂主</div>
              <strong>👑 ${escapeHtml(king.kingName || '待产生')}</strong>
              ${king.challengerName ? `<div class="muted-text" style="margin-top: 0.2rem;">VS 挑战者：<strong>${escapeHtml(king.challengerName)}</strong></div>` : ''}
            </div>
            <div class="king-badges-stack mono-num">
              <span class="badge badge-warning">当前连胜 ${Number(king.streak || 0)} 场</span>
              <span class="badge ${bountyPoints > 0 ? 'badge-danger' : 'badge-muted'}">🎯 悬赏 +${bountyPoints} 分</span>
            </div>
          </div>
          <div class="muted-text">最高连胜纪录：<strong>${escapeHtml(king.maxStreakName || '暂无')}</strong> (${Number(king.maxStreak || 0)} 连胜)</div>
          <div>
            <div class="muted-text" style="margin-bottom: 0.35rem;">候战挑战者队列</div>
            <div class="challenger-queue">${queueHtml || '<span class="muted-text">队列为空</span>'}</div>
          </div>
          ${historyHtml}
        `;
      }
    }

    // 3. Round Robin League panel
    if (els.roundRobinCard && els.roundRobinBody) {
      const robin = series.robinState || room?.robinState;
      const showRobin = mode === 'round_robin' && robin;
      setHiddenIfChanged(els.roundRobinCard, !showRobin);
      if (showRobin) {
        const matches = Array.isArray(robin.matches) ? robin.matches : [];
        const doneCount = matches.filter((m) => m.status === 'done' || m.winnerId || m.isDraw).length;
        setTextIfChanged(els.robinProgressBadge, `${doneCount} / ${matches.length} 场`);

        const activeMatch =
          matches.find((m) => m.matchId && m.matchId === robin.currentMatchId) ||
          matches.find((m) => m.status === 'active' || m.status === 'pending') ||
          null;

        let activeMatchHtml = '';
        if (activeMatch) {
          const botA = resolveBotSlot(activeMatch.botA);
          const botB = resolveBotSlot(activeMatch.botB);
          const matchTag = activeMatch.matchId === robin.currentMatchId ? '当前对阵' : '下场对阵';
          activeMatchHtml = `
            <div class="robin-match-pill">
              <span class="badge badge-accent">${matchTag}</span>
              <div class="robin-match-versus">
                <span class="tank-badge" style="--badge-bg: ${escapeHtml(botA?.color || '#38bdf8')}">${escapeHtml(botA?.name || '待定')}</span>
                <span class="muted-text">VS</span>
                <span class="tank-badge" style="--badge-bg: ${escapeHtml(botB?.color || '#f43f5e')}">${escapeHtml(botB?.name || '待定')}</span>
              </div>
            </div>
          `;
        } else if (matches.length > 0) {
          activeMatchHtml = '<div class="robin-match-pill"><span class="badge badge-success">循环赛全部场次已完赛</span></div>';
        }

        const standings = Array.isArray(robin.standings) ? robin.standings : [];
        const rowsHtml = standings
          .map((s, idx) => {
            const color = s.color || botsById.get(s.id)?.color || '#38bdf8';
            const wdl = `${Number(s.wins ?? 0)}-${Number(s.draws ?? 0)}-${Number(s.losses ?? 0)}`;
            return `
              <div class="robin-row">
                <div class="robin-row-name">
                  <span class="mono-num muted-text">#${idx + 1}</span>
                  <span class="tank-badge" style="--badge-bg: ${escapeHtml(color)}">${escapeHtml(s.name || s.id)}</span>
                </div>
                <span class="mono-num muted-text" title="胜-平-负">${wdl}</span>
                <span class="mono-num muted-text">${Number(s.kills ?? 0)}杀</span>
                <span class="mono-num robin-cell-pts">${Number(s.points ?? 0)}分</span>
              </div>
            `;
          })
          .join('');

        els.roundRobinBody.innerHTML = `
          ${activeMatchHtml}
          <div class="robin-table">
            <div class="robin-row is-header">
              <span>名次 / 坦克</span>
              <span>胜-平-负</span>
              <span>击杀</span>
              <span>积分</span>
            </div>
            ${rowsHtml || '<div class="muted-text">开赛后将生成循环赛积分榜</div>'}
          </div>
        `;
      }
    }

    // 4. Elimination Royale panel
    if (els.royaleCard && els.royaleBody) {
      const royale = series.royaleState || room?.royaleState;
      const showRoyale = mode === 'elimination_royale' && royale;
      setHiddenIfChanged(els.royaleCard, !showRoyale);
      if (showRoyale) {
        const aliveIds = Array.isArray(royale.aliveBotIds) ? royale.aliveBotIds : [];
        const eliminated = Array.isArray(royale.eliminatedBots) ? royale.eliminatedBots : [];
        setTextIfChanged(els.royaleAliveBadge, `存活 ${aliveIds.length} 台`);

        const aliveHtml = aliveIds
          .map((id) => {
            const bot = resolveBotSlot(id);
            const crown = aliveIds.length === 1 && series.championId === id ? '👑 ' : '';
            return `<span class="tank-badge" style="--badge-bg: ${escapeHtml(bot?.color || '#22c55e')}">${crown}${escapeHtml(bot?.name || id)}</span>`;
          })
          .join('');

        const tombstonesHtml = eliminated
          .slice()
          .reverse()
          .map((e) => {
            const roundLabel = `第 ${Number(e.eliminatedRound ?? 0)} 局淘汰`;
            const causeLabel = e.deathCause ? `<span class="badge badge-muted">${escapeHtml(e.deathCause)}</span>` : '';
            return `
              <div class="royale-tombstone">
                <span class="royale-tombstone-name">
                  <span aria-hidden="true">☠</span>
                  <span>${escapeHtml(e.name || e.id)}</span>
                </span>
                <span class="mono-num">${roundLabel} ${causeLabel}</span>
              </div>
            `;
          })
          .join('');

        els.royaleBody.innerHTML = `
          <div class="royale-group">
            <div class="royale-group-title">仍在安全区（存活 ${aliveIds.length} 台）</div>
            <div class="royale-alive-list">${aliveHtml || '<span class="muted-text">暂无存活坦克</span>'}</div>
          </div>
          <div class="royale-group">
            <div class="royale-group-title">淘汰墓碑区（已出局 ${eliminated.length} 台）</div>
            <div class="royale-tombstone-list">${tombstonesHtml || '<span class="muted-text">尚未产生淘汰者，首局末尾将淘汰最末位。</span>'}</div>
          </div>
        `;
      }
    }

    // 5. Multi-Faction Team Clash panel (interactive even in LOBBY)
    if (els.teamClashCard && els.teamClashBody) {
      const activeTeam = series.teamState || room?.teamState || null;
      const preview = room?.teamPreview || null;
      const showTeam = mode === 'team_clash';
      setHiddenIfChanged(els.teamClashCard, !showTeam);
      if (showTeam) {
        const isLiveSeries = Boolean(activeTeam && room?.phase !== 'LOBBY');
        const factions = isLiveSeries && Array.isArray(activeTeam.factions) && activeTeam.factions.length > 0
          ? activeTeam.factions
          : Array.isArray(preview?.factions) && preview.factions.length > 0
            ? preview.factions
            : [
                { id: 'red', name: '红队', shortName: '红', color: '#dc2626', score: 0, bots: [] },
                { id: 'blue', name: '蓝队', shortName: '蓝', color: '#2563eb', score: 0, bots: [] },
              ];

        const renderTeamChips = (list, fallbackColor) =>
          (list || [])
            .map((b) => {
              const resolved = resolveBotSlot(b);
              return `<span class="tank-badge" style="--badge-bg: ${escapeHtml(resolved?.color || fallbackColor)}">${escapeHtml(resolved?.name || '坦克')}</span>`;
            })
            .join('') || '<span class="muted-text">空缺</span>';

        const toolbarHtml = !isLiveSeries
          ? `
            <div class="faction-toolbar">
              <span class="muted-text">一键分队</span>
              <div class="faction-toolbar-actions">
                <button type="button" class="btn btn-secondary btn-sm faction-action-btn" data-faction-action="balance" data-count="2">红蓝 2 队</button>
                <button type="button" class="btn btn-secondary btn-sm faction-action-btn" data-faction-action="balance" data-count="3">3 阵营</button>
                <button type="button" class="btn btn-secondary btn-sm faction-action-btn" data-faction-action="balance" data-count="4">4 阵营</button>
                <button type="button" class="btn btn-secondary btn-sm faction-action-btn" data-faction-action="clear">清空</button>
              </div>
            </div>
          `
          : '';

        const warningHtml = !isLiveSeries && preview?.error
          ? `<div class="status-banner" data-tone="warning">${escapeHtml(preview.error)}</div>`
          : '';

        if (isLiveSeries && factions.length === 2 && factions[0].id === 'red' && factions[1].id === 'blue') {
          const redScore = Number(factions[0].score ?? activeTeam.redScore ?? 0);
          const blueScore = Number(factions[1].score ?? activeTeam.blueScore ?? 0);
          const totalScore = redScore + blueScore;
          const redPct = totalScore > 0 ? Math.round((redScore / totalScore) * 100) : 50;
          const bluePct = 100 - redPct;
          setTextIfChanged(els.teamClashScoreBadge, `红队 ${redScore} : ${blueScore} 蓝队`);

          const roundWinners = Array.isArray(activeTeam.roundWinners) ? activeTeam.roundWinners : [];
          const roundDotsHtml =
            roundWinners.length > 0
              ? `<div class="team-round-dots"><span class="muted-text">各局归属：</span>${roundWinners
                  .map((w, idx) => {
                    const fm = w === 'draw' ? null : getFactionMeta(w);
                    const dotColor = fm ? fm.color : '#94a3b8';
                    const title = fm ? `第 ${idx + 1} 局：${fm.name}` : `第 ${idx + 1} 局：平局`;
                    return `<span class="faction-dot" style="--faction-color: ${escapeHtml(dotColor)}" title="${escapeHtml(title)}"></span>`;
                  })
                  .join('')}</div>`
              : '';

          const redCrown = activeTeam.winnerTeam === 'red' ? '👑 ' : '';
          const blueCrown = activeTeam.winnerTeam === 'blue' ? ' 👑' : '';

          els.teamClashBody.innerHTML = `
            <div class="team-scoreboard">
              <div class="team-scoreboard-digits">
                <div class="team-score-side team-score-red">
                  <span>${redCrown}红队</span>
                  <span class="team-score-num mono-num">${redScore}</span>
                </div>
                <span class="team-score-vs">VS</span>
                <div class="team-score-side team-score-blue">
                  <span class="team-score-num mono-num">${blueScore}</span>
                  <span>蓝队${blueCrown}</span>
                </div>
              </div>
              <div class="team-split-bar" aria-label="红蓝阵营比分进度条">
                <div class="team-split-red" style="width: ${redPct}%"></div>
                <div class="team-split-blue" style="width: ${bluePct}%"></div>
              </div>
            </div>
            <div class="team-rosters">
              <div class="team-roster-col" data-team="red">
                <div class="royale-group-title">红队阵容 (${factions[0].bots.length})</div>
                <div class="team-roster-chips">${renderTeamChips(factions[0].bots, '#ef4444')}</div>
              </div>
              <div class="team-roster-col" data-team="blue">
                <div class="royale-group-title">蓝队阵容 (${factions[1].bots.length})</div>
                <div class="team-roster-chips">${renderTeamChips(factions[1].bots, '#3b82f6')}</div>
              </div>
            </div>
            ${roundDotsHtml}
          `;
        } else {
          const activeCount = factions.filter((f) => (f.bots?.length || 0) > 0).length;
          if (isLiveSeries) {
            setTextIfChanged(
              els.teamClashScoreBadge,
              factions.map((f) => `${f.shortName}${Number(f.score ?? 0)}`).join(' : ')
            );
          } else {
            setTextIfChanged(
              els.teamClashScoreBadge,
              activeCount >= 2 ? `${activeCount} 阵营已编组` : '在下方天梯指派阵营'
            );
          }

          const cardsHtml = factions
            .map((f) => {
              const crown = isLiveSeries && activeTeam?.winnerTeam === f.id ? '👑 ' : '';
              const scoreHtml = isLiveSeries
                ? `<span class="faction-score-num mono-num">${Number(f.score ?? 0)} 分</span>`
                : `<span class="muted-text mono-num">${(f.bots || []).length} 台</span>`;
              return `
                <div class="faction-card" style="--faction-color: ${escapeHtml(f.color || '#3b82f6')}">
                  <div class="faction-card-head">
                    <span class="faction-card-title">
                      <span class="faction-dot" style="--faction-color: ${escapeHtml(f.color || '#3b82f6')}"></span>
                      <span>${crown}${escapeHtml(f.name)}</span>
                    </span>
                    ${scoreHtml}
                  </div>
                  <div class="team-roster-chips">${renderTeamChips(f.bots, f.color || '#3b82f6')}</div>
                </div>
              `;
            })
            .join('');

          const unassignedBots = !isLiveSeries && Array.isArray(preview?.unassignedBots) ? preview.unassignedBots : [];
          const unassignedHtml =
            unassignedBots.length > 0
              ? `
                <div class="faction-unassigned-strip">
                  <div class="royale-group-title">自动补位坦克 (${unassignedBots.length}) · 开赛自动均衡分队</div>
                  <div class="team-roster-chips">${renderTeamChips(unassignedBots, '#64748b')}</div>
                </div>
              `
              : '';

          const roundWinners = isLiveSeries && Array.isArray(activeTeam?.roundWinners) ? activeTeam.roundWinners : [];
          const roundDotsHtml =
            roundWinners.length > 0
              ? `<div class="team-round-dots"><span class="muted-text">各局归属：</span>${roundWinners
                  .map((w, idx) => {
                    const fm = w === 'draw' ? null : getFactionMeta(w);
                    const dotColor = fm ? fm.color : '#94a3b8';
                    const title = fm ? `第 ${idx + 1} 局：${fm.name}` : `第 ${idx + 1} 局：平局`;
                    return `<span class="faction-dot" style="--faction-color: ${escapeHtml(dotColor)}" title="${escapeHtml(title)}"></span>`;
                  })
                  .join('')}</div>`
              : '';

          els.teamClashBody.innerHTML = `
            ${toolbarHtml}
            ${warningHtml}
            <div class="faction-grid">${cardsHtml}</div>
            ${unassignedHtml}
            ${roundDotsHtml}
          `;
        }
      }
    }

    // 6. Bounty Blitz panel
    if (els.bountyBlitzCard && els.bountyBlitzBody) {
      const bounty = series.bountyState || room?.bountyState;
      const showBounty = mode === 'bounty_blitz' && Boolean(bounty || series.activeMutator);
      setHiddenIfChanged(els.bountyBlitzCard, !showBounty);
      if (showBounty) {
        const bonus = Number(bounty?.bountyBonus ?? 2);
        const leaderName = bounty?.leaderName || '';
        const leaderColor = bounty?.leaderColor || (bounty?.leaderBotId ? botsById.get(bounty.leaderBotId)?.color : null) || '#f59e0b';
        setTextIfChanged(els.bountyBlitzBadge, `赏金 +${bonus} 分`);

        const mutator = series.activeMutator;
        const mutatorHtml = mutator && mutator.name
          ? `<div class="bounty-mutator-box">${escapeHtml(mutator.icon || '🎲')} <strong>${escapeHtml(mutator.name)}</strong>${mutator.desc ? ` · <span class="muted-text">${escapeHtml(mutator.desc)}</span>` : ''}</div>`
          : '<div class="bounty-mutator-box muted-text">每局开赛自动抽取随机趣味词条，道具刷新率大幅提升。</div>';

        els.bountyBlitzBody.innerHTML = `
          <div class="bounty-leader-card">
            <div>
              <div class="muted-text">当前赏金榜首（头号通缉）</div>
              ${
                leaderName
                  ? `<span class="tank-badge" style="--badge-bg: ${escapeHtml(leaderColor)}; margin-top: 0.25rem;">👑 ${escapeHtml(leaderName)}</span>`
                  : '<strong style="display: inline-block; margin-top: 0.2rem;">首局激战产生中...</strong>'
              }
            </div>
            <span class="badge badge-warning mono-num">击杀 +${bonus} 悬赏</span>
          </div>
          ${mutatorHtml}
        `;
      }
    }
  }

  function renderStandings(room) {
    if (!els.standingsList) return;
    const bots = Array.isArray(room?.bots) ? room.bots : [];
    const sorted = [...bots].sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || (b.wins ?? 0) - (a.wins ?? 0));

    const enabledCount = sorted.filter((b) => b.enabled !== false).length;
    const maxBots = Number(room?.settings?.maxBotsPerBout ?? 10);
    setTextIfChanged(els.combatantCountBadge, `${enabledCount} 台出战 / 上限 ${maxBots}`);

    if (sorted.length === 0) {
      els.standingsList.innerHTML = `
        <div class="empty-roster-card">
          <strong>备战大厅暂无参战坦克</strong>
          <p>局域网赛场已清空系统助教。请前往「编程工作台」部署你的坦克，或把上方参战地址分享给队友加入对决。</p>
          <a href="/" class="btn btn-primary btn-sm">前往工作台部署坦克</a>
        </div>
      `;
      return;
    }

    const budgetMs = Number(room?.settings?.tickBudgetMs ?? 10);
    const liveTankStyles = new Map(
      (state.liveSnapshot?.tanks || []).map((t) => [
        t.id,
        {
          chassisStyle: t.chassisStyle,
          treadStyle: t.treadStyle,
          treadColor: t.treadColor,
        },
      ])
    );

    els.standingsList.innerHTML = sorted
      .map((bot, idx) => {
        const enabled = bot.enabled !== false;
        const badges = [];
        const liveStyle = liveTankStyles.get(bot.id);
        const rawChassis = typeof bot.chassisStyle === 'string' && bot.chassisStyle !== 'auto'
          ? normalizeChassisStyle(bot.chassisStyle)
          : typeof liveStyle?.chassisStyle === 'string' && liveStyle.chassisStyle !== 'auto'
            ? normalizeChassisStyle(liveStyle.chassisStyle)
            : '';
        const chassisLabel = rawChassis && rawChassis !== 'auto' ? CHASSIS_STYLE_LABELS[rawChassis] || '' : '';
        if (chassisLabel) {
          badges.push(`<span class="badge badge-chassis" title="2D 真实坦克型号">${escapeHtml(chassisLabel)}</span>`);
        }
        const rawTread = typeof bot.treadStyle === 'string' && bot.treadStyle !== 'auto'
          ? normalizeTreadStyle(bot.treadStyle)
          : typeof liveStyle?.treadStyle === 'string' && liveStyle.treadStyle !== 'auto'
            ? normalizeTreadStyle(liveStyle.treadStyle)
            : '';
        const treadLabel = rawTread && rawTread !== 'auto' ? TREAD_STYLE_LABELS[rawTread] || '' : '';
        if (treadLabel) {
          const treadAccent = bot.treadColor || liveStyle?.treadColor || bot.accentColor || bot.color || '';
          const treadStyleAttr = treadAccent ? ` style="--tread-accent: ${escapeHtml(treadAccent)}"` : '';
          badges.push(`<span class="badge badge-tread" title="履带拖尾样式"${treadStyleAttr}>${escapeHtml(treadLabel)}</span>`);
        }
        if (!enabled) badges.push('<span class="badge badge-muted">休战</span>');
        if (bot.overheated) badges.push('<span class="badge badge-danger">过热</span>');
        if (bot.hasPendingCode || bot.queuedForNextBout) badges.push('<span class="badge badge-warning">热更</span>');

        const avgTickNum = Number(bot.avgTickMs);
        const hasTickMetric = Number.isFinite(avgTickNum);
        const cpuTone = !hasTickMetric
          ? 'badge-muted'
          : avgTickNum >= budgetMs * 0.85
            ? 'badge-danger'
            : avgTickNum >= budgetMs * 0.55
              ? 'badge-warning'
              : 'badge-accent';
        const cpuText = hasTickMetric ? `${avgTickNum.toFixed(2)} ms` : '-- ms';
        const cpuBadge = `<span class="badge ${cpuTone} mono-num" title="沙盒单帧平均耗时">${cpuText}</span>`;

        const currentTeam = typeof bot.team === 'string' && bot.team ? bot.team : '';
        const fMeta = currentTeam ? getFactionMeta(currentTeam) : null;
        const factionStyle = fMeta ? `style="--faction-color: ${escapeHtml(fMeta.color)}"` : '';
        const factionOptionsHtml = [
          `<option value=""${currentTeam === '' ? ' selected' : ''}>自动分队</option>`,
          ...FACTIONS.map(
            (f) => `<option value="${escapeHtml(f.id)}"${currentTeam === f.id ? ' selected' : ''}>${escapeHtml(f.name)}</option>`
          ),
        ].join('');
        const factionSelectHtml = `<select class="bot-faction-select" data-bot-id="${escapeHtml(bot.id)}" aria-label="为 ${escapeHtml(bot.name)} 指定阵营" ${factionStyle}>${factionOptionsHtml}</select>`;

        const editCodeHtml = `<a href="/?editBot=${encodeURIComponent(bot.id)}" class="btn btn-secondary btn-sm" title="在工坊中打开并修改该坦克代码">改代码</a>`;
        const toggleHtml = `<label class="check-option standings-toggle"><input type="checkbox" class="bot-toggle-input" data-bot-id="${escapeHtml(bot.id)}" ${enabled ? 'checked' : ''}><span>出战</span></label>`;
        const deleteHtml = `<button type="button" class="btn btn-danger btn-sm delete-bot-btn" data-bot-id="${escapeHtml(bot.id)}">移除</button>`;
        const controlHtml = `${editCodeHtml}${factionSelectHtml}${toggleHtml}${deleteHtml}`;
        const rowAccent = escapeHtml(fMeta?.color || bot.color || '#235789');

        return `
          <div class="standings-row" data-enabled="${enabled ? 'true' : 'false'}" style="--row-accent: ${rowAccent}">
            <div class="standings-row-main">
              <div class="leaderboard-meta">
                <span class="mono-num muted-text">#${idx + 1}</span>
                <span class="tank-badge" style="--badge-bg: ${escapeHtml(bot.color || '#38bdf8')}">${escapeHtml(bot.name)}</span>
                ${badges.join('')}
              </div>
              <div class="standings-actions">
                <strong class="mono-num">${Number(bot.score ?? 0)} 分</strong>
                ${controlHtml}
              </div>
            </div>
            <div class="standings-row-stats">
              <span>作者: ${escapeHtml(bot.author || '匿名')}</span>
              <span class="mono-num">胜 ${Number(bot.wins ?? 0)} · 杀 ${Number(bot.kills ?? 0)} · 自杀 ${Number(bot.selfKills ?? 0)}</span>
              ${cpuBadge}
            </div>
          </div>
        `;
      })
      .join('');
  }

  function updatePoolSelectionUi(selectedBotId) {
    if (!els.wagerPoolList) return;
    const rows = els.wagerPoolList.querySelectorAll('.pool-row[data-bot-id]');
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const match = row.dataset.botId === selectedBotId;
      row.classList.toggle('is-selected', match);
      row.setAttribute('aria-pressed', match ? 'true' : 'false');
    }
  }

  function renderWagersAndWallets(room) {
    const enabledBots = (room?.bots || []).filter((b) => b.enabled !== false);
    const activeIds = room?.series?.activeCombatantIds;
    const bots =
      room?.phase === 'BETTING' && Array.isArray(activeIds) && activeIds.length > 0
        ? enabledBots.filter((b) => activeIds.includes(b.id))
        : enabledBots;

    if (els.wagerTargetSelect) {
      const prevVal = els.wagerTargetSelect.value;
      els.wagerTargetSelect.innerHTML = bots.length
        ? bots.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)} (${escapeHtml(b.author || 'AI')})</option>`).join('')
        : '<option value="">暂无可押注坦克</option>';
      if (prevVal && bots.some((b) => b.id === prevVal)) {
        els.wagerTargetSelect.value = prevVal;
      }
    }

    const selectedTargetId = els.wagerTargetSelect?.value || '';
    const wagers = room?.wagers || {};
    const poolsByBot = wagers.byBotId || wagers.poolsByBot || wagers.byBot || {};
    const totalPot = Number(
      wagers.totalPool ?? wagers.totalPot ?? Object.values(poolsByBot).reduce((acc, v) => acc + Number(v || 0), 0)
    );
    setTextIfChanged(els.totalPotBadge, `奖池 ${totalPot} 币`);

    if (els.wagerPoolList) {
      if (bots.length === 0) {
        els.wagerPoolList.innerHTML = '<div class="muted-text">等待参战坦克就位</div>';
      } else {
        els.wagerPoolList.innerHTML = bots
          .map((bot) => {
            const staked = Number(poolsByBot[bot.id] ?? 0);
            const pct = totalPot > 0 ? Math.round((staked / totalPot) * 100) : 0;
            const odds = staked > 0 && totalPot > 0 ? (totalPot / staked).toFixed(2) : '2.00';
            const isSelected = bot.id === selectedTargetId;
            const rowAccent = escapeHtml(bot.color || '#38bdf8');
            return `
              <button
                type="button"
                class="pool-row${isSelected ? ' is-selected' : ''}"
                data-bot-id="${escapeHtml(bot.id)}"
                style="--row-accent: ${rowAccent}"
                aria-pressed="${isSelected ? 'true' : 'false'}"
              >
                <div class="pool-row-top">
                  <span class="tank-badge" style="--badge-bg: ${rowAccent}">${escapeHtml(bot.name)}</span>
                  <span class="mono-num">${staked} 币 (${pct}% · ~${odds}x)</span>
                </div>
                <div class="pool-bar-track"><div class="pool-bar-fill" style="width: ${pct}%"></div></div>
              </button>
            `;
          })
          .join('');
      }
    }

    const wallets = Array.isArray(room?.walletsLeaderboard) ? room.walletsLeaderboard : [];
    if (els.walletsLeaderboard) {
      if (wallets.length === 0) {
        els.walletsLeaderboard.innerHTML = '<div class="muted-text">尚无操盘手入场</div>';
      } else {
        els.walletsLeaderboard.innerHTML = wallets
          .slice(0, 8)
          .map((w, idx) => {
            const isMe = state.walletId && (w.walletId === state.walletId || w.id === state.walletId);
            if (isMe) updateWalletUi(w);
            return `
              <div class="leaderboard-row">
                <span>#${idx + 1} <strong>${escapeHtml(w.name || '观众')}</strong>${isMe ? ' (我)' : ''}</span>
                <span class="coin-amount mono-num">${Number(w.balance ?? 0)} 币</span>
              </div>
            `;
          })
          .join('');
      }
    }
  }

  function renderAftermathAndAwards(result, payouts = []) {
    if (!result) return;
    state.lastResult = result;
    state.lastPayouts = Array.isArray(payouts) ? payouts : [];

    setHiddenIfChanged(els.openAwardsBtn, false);

    const winFactionMeta = result.winnerTeam ? getFactionMeta(result.winnerTeam) : null;
    const winnerText = result.isDraw
      ? '惊天平局！炮弹余威将所有残存坦克同时送走'
      : winFactionMeta
        ? `${winFactionMeta.name}阵营获胜！${result.winnerName ? `（MVP：${result.winnerName}）` : ''}`
        : `胜者：${result.winnerName || result.winnerId || '未知勇士'}`;

    setTextIfChanged(els.aftermathWinnerLine, winnerText);

    const rawAwards = result.awards;
    const awardsMap = {};
    if (Array.isArray(rawAwards)) {
      for (const item of rawAwards) {
        if (item && item.key) awardsMap[item.key] = item;
      }
    } else if (rawAwards && typeof rawAwards === 'object') {
      Object.assign(awardsMap, rawAwards);
    }
    const botsById = new Map((state.room?.bots || []).map((b) => [b.id, b]));
    const awardEntries = Object.entries(AWARD_META).map(([key, meta]) => {
      const award = awardsMap[key];
      const botMeta = award?.botId ? botsById.get(award.botId) : null;
      const winner = award?.botName || award?.name || '本局空缺';
      const detail = award?.detail || award?.reason || (award?.value !== undefined ? `指标值: ${award.value}` : meta.fallbackDesc);
      const color = award?.color || botMeta?.color || '#475569';
      return `
        <div class="award-tile">
          <div class="award-tile-top">
            <span class="award-title-text">${meta.icon} ${meta.title}</span>
            <span class="tank-badge" style="--badge-bg: ${escapeHtml(color)}">${escapeHtml(winner)}</span>
          </div>
          <span class="award-detail-text">${escapeHtml(detail)}</span>
        </div>
      `;
    });

    const awardsHtml = awardEntries.join('');
    if (els.aftermathAwardsGrid) {
      els.aftermathAwardsGrid.innerHTML = awardsHtml;
    }

    const payoutsHtml =
      state.lastPayouts.length > 0
        ? state.lastPayouts
            .map((p) => `<span class="badge badge-success">${escapeHtml(p.name || p.walletName || '操盘手')} +${Number(p.payout ?? p.amount ?? 0)} 币</span>`)
            .join('')
        : '<span class="muted-text">本局无竞猜派彩记录</span>';

    if (els.aftermathPayoutsWrap) {
      els.aftermathPayoutsWrap.innerHTML = payoutsHtml;
    }

    if (els.awardsDialogBody) {
      els.awardsDialogBody.innerHTML = `
        <div class="status-banner" data-tone="success">${escapeHtml(winnerText)}</div>
        <div class="awards-grid">${awardsHtml}</div>
        <div class="subpanel-block">
          <h3 class="subpanel-title">蛐蛐币竞猜派彩</h3>
          <div class="payouts-strip">${payoutsHtml}</div>
        </div>
      `;
    }

    const key = `${result.seed || ''}-${result.durationTicks || 0}-${result.winnerId || 'draw'}`;
    if (els.aftermathPanel && state.aftermathDismissedKey !== key) {
      setHiddenIfChanged(els.aftermathPanel, false);
    }
  }

  function updateModeRuleHint(mode) {
    const desc = MODE_DESCRIPTIONS[mode] || MODE_DESCRIPTIONS.free_for_all;
    setTextIfChanged(els.modeRuleHint, desc);
  }

  function applySettingsToForm(settings) {
    if (!settings || !els.settingsForm) return;
    const mode = MODE_LABELS[settings.mode] ? settings.mode : 'free_for_all';
    if (els.cfgModeSelect) {
      els.cfgModeSelect.value = mode;
    }
    updateModeRuleHint(mode);

    if (els.cfgRandomMutators) {
      els.cfgRandomMutators.checked = Boolean(settings.randomMutators);
    }

    if (els.cfgMapStyleSelect && settings.mapStyle) {
      els.cfgMapStyleSelect.value = settings.mapStyle;
    }
    if (els.cfgMapThemeSelect && settings.mapTheme) {
      els.cfgMapThemeSelect.value = normalizeMapThemeSelection(settings.mapTheme);
    }

    const scaleRadio = els.settingsForm.querySelector(`input[name="mazeScale"][value="${settings.mazeScale || 'standard'}"]`);
    if (scaleRadio) scaleRadio.checked = true;

    const numericFields = [
      'roundSeconds',
      'totalRounds',
      'bettingSeconds',
      'maxBotsPerBout',
      'maxAmmo',
      'maxBounces',
      'tankSpeed',
      'tickBudgetMs',
    ];
    for (const field of numericFields) {
      const input = els.settingsForm.querySelector(`input[name="${field}"]`);
      if (input && settings[field] !== undefined) {
        input.value = String(settings[field]);
        input.setCustomValidity?.('');
        input.removeAttribute?.('aria-invalid');
      }
    }
  }

  function getCurrentDisplaySnapshot() {
    if (state.activeReplay && Array.isArray(state.activeReplay.frames) && state.activeReplay.frames.length > 0) {
      const idx = Math.max(0, Math.min(state.activeReplay.frames.length - 1, state.replayFrameIdx));
      const frame = state.activeReplay.frames[idx];
      if (frame && !frame.map && state.activeReplay.map) {
        return { ...frame, map: state.activeReplay.map };
      }
      return frame;
    }
    return state.liveSnapshot;
  }

  function applyRoomState(room) {
    if (!room) return;
    const prevPhase = state.room?.phase;
    state.room = room;

    if (room.activeSnapshot?.map) {
      state.liveMap = room.activeSnapshot.map;
      if (!state.activeReplay) {
        applyCachedMap(state.liveMap);
      }
    }

    if (prevPhase !== 'COMBAT' && room.phase === 'COMBAT') {
      state.lastProcessedTick = -1;
      state.lastBulletTimeActive = false;
      state.lastCountdownSecPlayed = -1;
      state.tickTimestamps.length = 0;
      state.liveSnapshot = room.activeSnapshot || null;
      setHiddenIfChanged(els.aftermathPanel, true);
      if (!state.activeReplay) {
        renderer.resetFx();
        if (room.activeSnapshot) {
          if (room.activeSnapshot.map) {
            state.liveMap = room.activeSnapshot.map;
            applyCachedMap(state.liveMap);
          }
          renderer.pushSnapshot(room.activeSnapshot, { immediate: true, suppressEvents: true });
        }
      }
    } else if (room.phase === 'COMBAT' && room.activeSnapshot && !state.liveSnapshot) {
      state.liveSnapshot = room.activeSnapshot;
      if (!state.activeReplay) {
        if (room.activeSnapshot.map) {
          state.liveMap = room.activeSnapshot.map;
          applyCachedMap(state.liveMap);
        }
        renderer.pushSnapshot(room.activeSnapshot, { immediate: true, suppressEvents: true });
      }
    }

    if (room.phase === 'LOBBY' || room.phase === 'BETTING') {
      state.liveSnapshot = null;
      setHiddenIfChanged(els.aftermathPanel, true);
    }

    if ((room.phase === 'ROUND_OVER' || room.phase === 'SERIES_OVER') && room.lastResult) {
      renderAftermathAndAwards(room.lastResult, room.lastWagerSettlement?.payouts || []);
      if (room.phase === 'SERIES_OVER' && room.series?.championName) {
        setTextIfChanged(els.aftermathHeading, `系列赛收官 · 总冠军：${room.series.championName}`);
      } else {
        setTextIfChanged(els.aftermathHeading, '本局赛后封神榜');
      }
    }

    const activeSnap = getCurrentDisplaySnapshot();
    if (room.settings) {
      if (els.quickModeSelect && room.settings.mode && els.quickModeSelect.value !== room.settings.mode) {
        els.quickModeSelect.value = room.settings.mode;
      }
      if (els.quickMapStyleSelect && room.settings.mapStyle && els.quickMapStyleSelect.value !== room.settings.mapStyle) {
        els.quickMapStyleSelect.value = room.settings.mapStyle;
      }
      if (els.quickMapThemeSelect && room.settings.mapTheme) {
        const normalizedTheme = normalizeMapThemeSelection(room.settings.mapTheme);
        if (els.quickMapThemeSelect.value !== normalizedTheme) {
          els.quickMapThemeSelect.value = normalizedTheme;
        }
      }
    }
    syncHeaderAndStageMeta(room, activeSnap);
    renderTournamentPanels(room);
    renderStandings(room);
    renderWagersAndWallets(room);
  }

  function loadReplayPackage(pkg) {
    if (!pkg || !Array.isArray(pkg.frames) || pkg.frames.length === 0) {
      throw new Error('回放包格式无效或缺少帧数据 (frames)');
    }
    renderer.resetFx();
    state.activeReplay = pkg;
    state.replayFrameIdx = 0;
    state.replayPlaying = true;
    state.replayAccumMs = 0;
    state.replayLastTickMs = performance.now();

    const replayMap = pkg.map || pkg.frames[0]?.map || state.cachedMap;
    if (replayMap) {
      applyCachedMap(replayMap);
    }

    setHiddenIfChanged(els.replayPlayerBar, false);
    setHiddenIfChanged(els.replayModePill, false);
    setTextIfChanged(els.replayPlayPauseBtn, '暂停');
    if (els.replayScrubber) {
      els.replayScrubber.max = String(pkg.frames.length - 1);
      els.replayScrubber.value = '0';
    }
    updateReplayTimeText();

    const firstSnap = getCurrentDisplaySnapshot();
    if (firstSnap) {
      renderer.pushSnapshot(firstSnap, { immediate: true, suppressEvents: true });
    }
    syncHeaderAndStageMeta(state.room, firstSnap);
  }

  function exitReplayMode() {
    state.activeReplay = null;
    state.replayPlaying = false;
    renderer.resetFx();

    const restoreMap = state.liveMap || state.room?.activeSnapshot?.map || state.liveSnapshot?.map;
    if (restoreMap) {
      applyCachedMap(restoreMap);
    }
    if (state.liveSnapshot) {
      renderer.pushSnapshot(state.liveSnapshot, { immediate: true, suppressEvents: true });
    }

    setHiddenIfChanged(els.replayPlayerBar, true);
    setHiddenIfChanged(els.replayModePill, true);
    syncHeaderAndStageMeta(state.room, state.liveSnapshot);
  }

  function updateReplayTimeText() {
    if (!els.replayTimeText || !state.activeReplay) return;
    const frames = state.activeReplay.frames || [];
    const curFrame = frames[state.replayFrameIdx] || frames[0];
    const lastFrame = frames[frames.length - 1] || curFrame;
    const curSec = (curFrame?.tick ?? state.replayFrameIdx * 2) / 60;
    const totalSec = (lastFrame?.tick ?? frames.length * 2) / 60;
    setTextIfChanged(els.replayTimeText, `${formatClock(curSec)} / ${formatClock(totalSec)}`);
  }

  function downloadReplayJson(pkg) {
    if (!pkg) return;
    const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tank-cricket-replay-${pkg.id || Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function refreshReplayHistory() {
    if (!els.replayHistoryList) return;
    try {
      const res = await fetch('/api/replays');
      const data = await res.json();
      const list = Array.isArray(data) ? data : (data.replays || []);
      state.replaysCatalog = list;
      if (list.length === 0) {
        els.replayHistoryList.innerHTML = '<p class="muted-text">暂无可回放记录，打完一局后将自动归档最近 10 场战役。</p>';
        return;
      }
      els.replayHistoryList.innerHTML = list
        .map((item) => {
          const title = item.matchLabel || `${MODE_LABELS[item.mode] || item.mode || '战役'} 第 ${item.roundIndex ?? 1} 局`;
          const winner = item.result?.isDraw ? '平局' : (item.result?.winnerName || item.winnerName || '未知');
          return `
            <div class="replay-item">
              <div class="replay-item-info">
                <strong>${escapeHtml(title)}</strong>
                <span class="muted-text">胜者: ${escapeHtml(winner)} · ${escapeHtml(item.createdAt ? new Date(item.createdAt).toLocaleTimeString('zh-CN') : '')}</span>
              </div>
              <div class="replay-item-actions">
                <button type="button" class="btn btn-primary btn-sm load-replay-btn" data-replay-id="${escapeHtml(item.id)}">加载播放</button>
                <button type="button" class="btn btn-secondary btn-sm export-video-replay-btn" data-replay-id="${escapeHtml(item.id)}">导出高清视频</button>
                <button type="button" class="btn btn-secondary btn-sm export-id-replay-btn" data-replay-id="${escapeHtml(item.id)}">导出 (.json)</button>
              </div>
            </div>
          `;
        })
        .join('');
    } catch (err) {
      showBanner(els.replayDialogStatus, `加载回放列表失败：${err.message}`, 'danger');
    }
  }

  function connectWebSocket() {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    state.ws = ws;

    ws.addEventListener('open', () => {
      if (els.wsStatusPill) {
        setTextIfChanged(els.wsStatusPill, '直播已连线');
        els.wsStatusPill.className = 'badge badge-success';
      }
    });

    ws.addEventListener('close', () => {
      if (els.wsStatusPill) {
        setTextIfChanged(els.wsStatusPill, '连接断开，重连中...');
        els.wsStatusPill.className = 'badge badge-danger';
      }
      setTimeout(connectWebSocket, 1500);
    });

    ws.addEventListener('message', (msgEvent) => {
      let msg;
      try {
        msg = JSON.parse(msgEvent.data);
      } catch {
        return;
      }

      if (msg.type === 'room_state') {
        applyRoomState(msg.room || msg.payload || msg);
      } else if (msg.type === 'combat_frame') {
        const snap = msg.snapshot || msg.frame || msg.payload || msg;
        const incomingMap = msg.map || snap?.map || state.room?.activeSnapshot?.map;
        if (incomingMap) {
          state.liveMap = incomingMap;
          if (!state.activeReplay) {
            applyCachedMap(incomingMap);
          }
        }
        state.liveSnapshot = snap;

        if (!state.activeReplay && snap) {
          const now = performance.now();
          if (snap.tick !== undefined && snap.tick !== state.lastProcessedTick) {
            state.lastProcessedTick = snap.tick;
            recordTickArrival(snap.tick, now);
            if (snap.bulletTimeActive && !state.lastBulletTimeActive) {
              synth.playBulletTime();
            }
            state.lastBulletTimeActive = Boolean(snap.bulletTimeActive);
          }
          renderer.pushSnapshot(snap);
          syncCombatHudDirty(state.room, snap, now, false);
        }
      } else if (msg.type === 'round_over') {
        synth.playRoundVictory();
        if (msg.room) applyRoomState(msg.room);
        const result = msg.result || msg.payload?.result;
        const payouts = msg.wagerSettlement?.payouts || msg.payouts || msg.payload?.payouts || [];
        renderAftermathAndAwards(result, payouts);
        void fetchRoomState();
      } else if (msg.type === 'series_over') {
        synth.playRoundVictory();
        if (state.room) {
          applyRoomState({
            ...state.room,
            phase: 'SERIES_OVER',
            series: msg.series || state.room.series,
            bots: msg.leaderboard || state.room.bots,
            walletsLeaderboard: msg.walletsLeaderboard || state.room.walletsLeaderboard,
          });
        }
        void fetchRoomState();
      }
    });
  }

  // Bind Top Header & Host Controls
  els.copyLanUrlBtn?.addEventListener('click', async () => {
    const urlText = els.lanUrlText?.textContent?.trim() || window.location.origin;
    const copied = await copyTextOfflineSafe(urlText);
    setTextIfChanged(els.copyLanFeedback, copied ? '已复制!' : urlText);
    setTimeout(() => {
      setTextIfChanged(els.copyLanFeedback, '复制链接');
    }, 1800);
  });

  els.brainOverlayToggle?.addEventListener('change', () => {
    viewOpts.brainOverlay = Boolean(els.brainOverlayToggle.checked);
    localStorage.setItem(STORAGE_KEYS.brainOverlay, viewOpts.brainOverlay ? '1' : '0');
  });

  els.nameOnlyToggle?.addEventListener('change', () => {
    setNameOnlyMode(Boolean(els.nameOnlyToggle.checked));
  });

  els.toggleDockBtn?.addEventListener('click', () => {
    setDockCollapsed(!dockCollapsed);
  });

  els.restoreDockBtn?.addEventListener('click', () => {
    setDockCollapsed(false);
  });

  els.fullscreenStageBtn?.addEventListener('click', () => {
    void toggleStageFullscreen();
  });

  document.addEventListener('fullscreenchange', syncFullscreenButton);

  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEYS.nameOnly) {
      setNameOnlyMode(e.newValue === '1', { persist: false });
    }
  });

  els.soundToggle?.addEventListener('change', () => {
    const enabled = Boolean(els.soundToggle.checked);
    synth.setMuted(!enabled);
    localStorage.setItem(STORAGE_KEYS.soundMuted, enabled ? '0' : '1');
  });

  // Keyboard shortcuts: [Tab] Brain Overlay, [N] Name-Only, [Z] Theater Dock Toggle, [F] Fullscreen
  window.addEventListener('keydown', (e) => {
    if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    const anyDialogOpen = Boolean(
      els.settingsDialog?.open ||
      els.replayDialog?.open ||
      els.videoExportDialog?.open ||
      els.awardsDialog?.open
    );
    if (anyDialogOpen) return;

    const active = document.activeElement;
    if (e.key === 'Tab' && !e.shiftKey) {
      if (active === document.body || active === els.canvas) {
        e.preventDefault();
        viewOpts.brainOverlay = !viewOpts.brainOverlay;
        if (els.brainOverlayToggle) els.brainOverlayToggle.checked = viewOpts.brainOverlay;
        localStorage.setItem(STORAGE_KEYS.brainOverlay, viewOpts.brainOverlay ? '1' : '0');
      }
      return;
    }

    const tagName = active?.tagName;
    if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT' || active?.isContentEditable) {
      return;
    }

    const lowerKey = typeof e.key === 'string' ? e.key.toLowerCase() : '';
    if (lowerKey === 'n') {
      e.preventDefault();
      setNameOnlyMode(!viewOpts.nameOnly);
    } else if (lowerKey === 'z') {
      e.preventDefault();
      setDockCollapsed(!dockCollapsed);
    } else if (lowerKey === 'f') {
      e.preventDefault();
      void toggleStageFullscreen();
    }
  });

  async function sendHostControl(action) {
    try {
      await synth.resume();
      showBanner(els.actionFeedback, '');
      const data = await apiPost('/api/control', { action });
      if (data.room) applyRoomState(data.room);
      else await fetchRoomState();
    } catch (err) {
      showBanner(els.actionFeedback, err.message, 'danger');
    }
  }

  els.btnStartSeries?.addEventListener('click', () => sendHostControl('start_series'));
  els.btnQuickBout?.addEventListener('click', () => sendHostControl('quick_bout'));
  els.btnSkipBetting?.addEventListener('click', () => sendHostControl('skip_betting'));
  els.btnStopSeries?.addEventListener('click', () => sendHostControl('stop_series'));
  els.btnResetScores?.addEventListener('click', () => sendHostControl('reset_scores'));

  // Standings delegation (all-bot roster toggle, per-bot faction assignment & bot delete)
  els.standingsList?.addEventListener('change', async (e) => {
    const factionSelect = e.target.closest('.bot-faction-select');
    if (factionSelect) {
      try {
        const data = await apiPost('/api/bots/team', {
          botId: factionSelect.dataset.botId,
          team: factionSelect.value || null,
        });
        if (data.room) applyRoomState(data.room);
        else await fetchRoomState();
      } catch (err) {
        showBanner(els.actionFeedback, err.message, 'danger');
        await fetchRoomState();
      }
      return;
    }

    const toggle = e.target.closest('.bot-toggle-input, .builtin-toggle-input');
    if (!toggle) return;
    try {
      const data = await apiPost('/api/bots/toggle', {
        botId: toggle.dataset.botId,
        enabled: toggle.checked,
      });
      if (data.room) applyRoomState(data.room);
      else await fetchRoomState();
    } catch (err) {
      toggle.checked = !toggle.checked;
      showBanner(els.actionFeedback, err.message, 'danger');
    }
  });

  // Team Clash card quick auto-balance / clear controls
  els.teamClashBody?.addEventListener('click', async (e) => {
    const btn = e.target.closest('.faction-action-btn');
    if (!btn) return;
    const action = btn.dataset.factionAction;
    try {
      showBanner(els.actionFeedback, '');
      const payload =
        action === 'clear'
          ? { clearAll: true }
          : { autoBalance: true, factionCount: Number(btn.dataset.count) || 2 };
      const data = await apiPost('/api/bots/team', payload);
      if (data.room) applyRoomState(data.room);
      else await fetchRoomState();
    } catch (err) {
      showBanner(els.actionFeedback, err.message, 'danger');
    }
  });

  // Bottom Stage Quick Mode / Map Style / Map Theme selectors
  async function quickUpdateRoomSetting(patch, feedbackText) {
    try {
      showBanner(els.actionFeedback, '');
      const data = await apiPost('/api/settings', patch);
      if (data.room) applyRoomState(data.room);
      else await fetchRoomState();
      if (feedbackText) showBanner(els.actionFeedback, feedbackText, 'success');
    } catch (err) {
      showBanner(els.actionFeedback, err.message, 'danger');
      await fetchRoomState();
    }
  }

  els.quickModeSelect?.addEventListener('change', () => {
    const nextMode = els.quickModeSelect.value;
    void quickUpdateRoomSetting({ mode: nextMode }, `已切换赛制为「${MODE_LABELS[nextMode] || nextMode}」`);
  });

  els.quickMapStyleSelect?.addEventListener('change', () => {
    void quickUpdateRoomSetting({ mapStyle: els.quickMapStyleSelect.value }, '地图地形样式已更新，下局生效。');
  });

  els.quickMapThemeSelect?.addEventListener('change', () => {
    void quickUpdateRoomSetting({ mapTheme: els.quickMapThemeSelect.value }, '地图视觉配色已更新，下局生效。');
  });

  els.standingsList?.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('.delete-bot-btn');
    if (!delBtn) return;
    try {
      const data = await apiPost('/api/bots/delete', { botId: delBtn.dataset.botId });
      if (data.room) applyRoomState(data.room);
      else await fetchRoomState();
    } catch (err) {
      showBanner(els.actionFeedback, err.message, 'danger');
    }
  });

  // Wager actions & clickable contender pool rows
  els.wagerTargetSelect?.addEventListener('change', () => {
    updatePoolSelectionUi(els.wagerTargetSelect.value);
  });

  els.wagerPoolList?.addEventListener('click', (e) => {
    const row = e.target.closest('.pool-row[data-bot-id]');
    if (!row || !els.wagerTargetSelect) return;
    const botId = row.dataset.botId;
    if (botId) {
      els.wagerTargetSelect.value = botId;
      updatePoolSelectionUi(botId);
    }
  });

  document.querySelectorAll('.wager-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (els.wagerAmountInput) {
        els.wagerAmountInput.value = btn.dataset.amount || '100';
        els.wagerAmountInput.setCustomValidity?.('');
        els.wagerAmountInput.removeAttribute?.('aria-invalid');
      }
    });
  });

  els.wagerAllinBtn?.addEventListener('click', () => {
    if (els.wagerAmountInput) {
      const bal = Math.max(1, Math.floor(Number(state.lastBalance ?? 100)));
      els.wagerAmountInput.value = String(bal);
      els.wagerAmountInput.setCustomValidity?.('');
      els.wagerAmountInput.removeAttribute?.('aria-invalid');
    }
  });

  els.placeWagerBtn?.addEventListener('click', async () => {
    const targetBotId = els.wagerTargetSelect?.value;
    const amount = readIntInput(els.wagerAmountInput);
    if (!targetBotId) {
      showBanner(els.wagerFeedback, '请先选择押注目标坦克', 'warning');
      return;
    }
    if (!amount || amount < 1) {
      els.wagerAmountInput?.focus();
      showBanner(els.wagerFeedback, '请输入有效整数下注金额', 'danger');
      return;
    }
    try {
      if (!state.walletId) await ensureWallet();
      const data = await apiPost('/api/wager', {
        walletId: state.walletId,
        botId: targetBotId,
        targetBotId,
        amount,
      });
      if (data.wallet) updateWalletUi(data.wallet);
      if (data.room) applyRoomState(data.room);
      else await fetchRoomState();
      showBanner(els.wagerFeedback, `已成功押注 ${amount} 币！`, 'success');
    } catch (err) {
      showBanner(els.wagerFeedback, err.message, 'danger');
    }
  });

  // Settings modal
  els.cfgModeSelect?.addEventListener('change', () => {
    updateModeRuleHint(els.cfgModeSelect.value);
  });

  els.openSettingsBtn?.addEventListener('click', () => {
    showBanner(els.settingsErrorBanner, '');
    applySettingsToForm(state.room?.settings);
    openModalDialog(els.settingsDialog);
  });

  els.settingsForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const formData = new FormData(els.settingsForm);
    const payload = {
      mode: els.cfgModeSelect?.value || String(formData.get('mode') || 'free_for_all'),
      randomMutators: Boolean(els.cfgRandomMutators?.checked),
      mapStyle: els.cfgMapStyleSelect?.value || String(formData.get('mapStyle') || 'classic'),
      mapTheme: els.cfgMapThemeSelect?.value || String(formData.get('mapTheme') || 'auto'),
      mazeScale: String(formData.get('mazeScale') || 'standard'),
    };
    const numericInputs = els.settingsForm.querySelectorAll('input.param-numeric-input');
    for (const input of numericInputs) {
      input.dispatchEvent(new Event('blur'));
      if (input.getAttribute('aria-invalid') === 'true') {
        showBanner(els.settingsErrorBanner, input.validationMessage || '存在超出范围的参数，请修正后再保存', 'danger');
        input.focus();
        return;
      }
      payload[input.name] = Number(input.value);
    }
    try {
      const data = await apiPost('/api/settings', payload);
      if (data.room) applyRoomState(data.room);
      else await fetchRoomState();
      els.settingsDialog.close();
      showBanner(els.actionFeedback, '房间赛制与物理参数已保存，下一局即生效。', 'success');
    } catch (err) {
      showBanner(els.settingsErrorBanner, err.message, 'danger');
    }
  });

  // Awards panel & modal
  els.aftermathDismissBtn?.addEventListener('click', () => {
    if (els.aftermathPanel && state.lastResult) {
      state.aftermathDismissedKey = `${state.lastResult.seed || ''}-${state.lastResult.durationTicks || 0}-${state.lastResult.winnerId || 'draw'}`;
      setHiddenIfChanged(els.aftermathPanel, true);
    }
  });
  els.aftermathModalBtn?.addEventListener('click', () => openModalDialog(els.awardsDialog));
  els.openAwardsBtn?.addEventListener('click', () => openModalDialog(els.awardsDialog));

  // Replay Center modal & player controls
  els.openReplayBtn?.addEventListener('click', () => {
    showBanner(els.replayDialogStatus, '');
    openModalDialog(els.replayDialog);
    void refreshReplayHistory();
  });

  els.refreshReplaysBtn?.addEventListener('click', () => void refreshReplayHistory());

  els.replayHistoryList?.addEventListener('click', async (e) => {
    const loadBtn = e.target.closest('.load-replay-btn');
    const exportVideoBtn = e.target.closest('.export-video-replay-btn');
    const exportBtn = e.target.closest('.export-id-replay-btn');
    const replayId = loadBtn?.dataset.replayId || exportVideoBtn?.dataset.replayId || exportBtn?.dataset.replayId;
    if (!replayId) return;

    try {
      const res = await fetch(`/api/replays/${encodeURIComponent(replayId)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const pkg = await res.json();
      if (loadBtn) {
        loadReplayPackage(pkg);
        els.replayDialog.close();
      } else if (exportVideoBtn) {
        els.replayDialog.close();
        void startHdVideoExport(pkg);
      } else if (exportBtn) {
        downloadReplayJson(pkg);
      }
    } catch (err) {
      showBanner(els.replayDialogStatus, `获取回放失败：${err.message}`, 'danger');
    }
  });

  let activeVideoAbortController = null;

  els.cancelVideoExportBtn?.addEventListener('click', () => {
    activeVideoAbortController?.abort();
  });

  els.videoExportDialog?.addEventListener('close', () => {
    if (activeVideoAbortController) {
      activeVideoAbortController.abort();
      activeVideoAbortController = null;
    }
  });

  async function resolveReplayPackageForExport(explicitPkg = null) {
    if (explicitPkg && Array.isArray(explicitPkg.frames) && explicitPkg.frames.length > 0) {
      return explicitPkg;
    }
    if (state.activeReplay && Array.isArray(state.activeReplay.frames) && state.activeReplay.frames.length > 0) {
      return state.activeReplay;
    }
    const res = await fetch('/api/replays/latest');
    if (!res.ok) {
      throw new Error('当前暂无可导出的已完成战役回放，请先完成一局比赛或导入回放文件');
    }
    const pkg = await res.json();
    if (!pkg || !Array.isArray(pkg.frames) || pkg.frames.length === 0) {
      throw new Error('最新回放缺少有效帧数据');
    }
    return pkg;
  }

  async function startHdVideoExport(explicitPkg = null) {
    if (activeVideoAbortController) {
      showBanner(els.actionFeedback, '已有高清视频正在导出中，请等待完成或先取消。', 'warning');
      return;
    }

    let pkg;
    try {
      pkg = await resolveReplayPackageForExport(explicitPkg);
    } catch (err) {
      if (els.replayDialog?.open) {
        showBanner(els.replayDialogStatus, err.message, 'warning');
      } else {
        showBanner(els.actionFeedback, err.message, 'warning');
      }
      return;
    }

    const qualityId = els.exportVideoQuality?.value === '1440p' ? '1440p' : '1080p';
    const includeAudio = els.exportVideoAudio ? Boolean(els.exportVideoAudio.checked) : true;
    const preset = VIDEO_QUALITY_PRESETS[qualityId] || VIDEO_QUALITY_PRESETS['1080p'];

    if (els.videoExportProgress) {
      els.videoExportProgress.value = 0;
    }
    setTextIfChanged(els.videoExportMeta, `${preset.width}×${preset.height} · ${preset.fps}fps`);
    setTextIfChanged(els.videoExportStatus, '正在准备高清画布与编码器...');
    showBanner(els.videoExportFeedback, '');
    setHiddenIfChanged(els.cancelVideoExportBtn, false);
    setHiddenIfChanged(els.closeVideoExportBtn, true);

    if (els.replayDialog?.open) {
      els.replayDialog.close();
    }
    openModalDialog(els.videoExportDialog);

    const controller = new AbortController();
    activeVideoAbortController = controller;

    try {
      const exported = await exportReplayToHdVideo(pkg, {
        quality: qualityId,
        includeAudio,
        brainOverlay: viewOpts.brainOverlay,
        nameOnly: viewOpts.nameOnly,
        previewCanvas: els.videoExportPreview,
        signal: controller.signal,
        onProgress(info) {
          if (els.videoExportProgress) {
            els.videoExportProgress.value = Math.max(0, Math.min(100, info.percent || 0));
          }
          if (info.codecLabel) {
            setTextIfChanged(els.videoExportMeta, `${preset.width}×${preset.height} · ${preset.fps}fps · ${info.codecLabel}`);
          }
          setTextIfChanged(
            els.videoExportStatus,
            `${info.phaseLabel} ${info.percent}% (${formatClock(info.currentSec)} / ${formatClock(info.totalSec)})`
          );
        },
      });

      triggerBlobDownload(exported.blob, exported.filename);
      setTextIfChanged(
        els.videoExportStatus,
        `导出完成 · ${exported.width}×${exported.height} ${exported.fps}fps · ${formatBytes(exported.sizeBytes)}`
      );
      showBanner(
        els.videoExportFeedback,
        `已自动下载高清录像：${exported.filename}（${exported.codecLabel}，${formatBytes(exported.sizeBytes)}）`,
        'success'
      );
    } catch (err) {
      if (err?.name === 'AbortError') {
        setTextIfChanged(els.videoExportStatus, '已取消导出');
        showBanner(els.videoExportFeedback, '已取消本次高清视频导出。', 'warning');
      } else {
        setTextIfChanged(els.videoExportStatus, '导出失败');
        showBanner(els.videoExportFeedback, `高清视频导出失败：${err?.message || err}`, 'danger');
      }
    } finally {
      activeVideoAbortController = null;
      setHiddenIfChanged(els.cancelVideoExportBtn, true);
      setHiddenIfChanged(els.closeVideoExportBtn, false);
    }
  }

  async function exportCurrentOrLatestReplay() {
    if (state.activeReplay) {
      downloadReplayJson(state.activeReplay);
      return;
    }
    try {
      const res = await fetch('/api/replays/latest');
      if (!res.ok) throw new Error('当前暂无可导出的已完成战役回放');
      const pkg = await res.json();
      downloadReplayJson(pkg);
    } catch (err) {
      showBanner(els.replayDialogStatus, err.message, 'warning');
    }
  }

  els.exportReplayBtn?.addEventListener('click', () => void exportCurrentOrLatestReplay());
  els.replayBarExportBtn?.addEventListener('click', () => void exportCurrentOrLatestReplay());
  els.exportVideoBtn?.addEventListener('click', () => void startHdVideoExport());
  els.replayBarExportVideoBtn?.addEventListener('click', () => void startHdVideoExport());
  els.aftermathExportVideoBtn?.addEventListener('click', () => void startHdVideoExport());

  els.importReplayFile?.addEventListener('change', async () => {
    const file = els.importReplayFile.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const pkg = JSON.parse(text);
      loadReplayPackage(pkg);
      els.replayDialog.close();
    } catch (err) {
      showBanner(els.replayDialogStatus, `导入回放失败：${err.message}`, 'danger');
    } finally {
      els.importReplayFile.value = '';
    }
  });

  els.replayPlayPauseBtn?.addEventListener('click', () => {
    if (!state.activeReplay) return;
    if (!state.replayPlaying && state.replayFrameIdx >= state.activeReplay.frames.length - 1) {
      state.replayFrameIdx = 0;
      renderer.resetFx();
      if (els.replayScrubber) els.replayScrubber.value = '0';
      updateReplayTimeText();
      const firstSnap = getCurrentDisplaySnapshot();
      if (firstSnap) {
        renderer.pushSnapshot(firstSnap, { immediate: true, suppressEvents: true });
      }
    }
    state.replayPlaying = !state.replayPlaying;
    state.replayLastTickMs = performance.now();
    setTextIfChanged(els.replayPlayPauseBtn, state.replayPlaying ? '暂停' : '继续播放');
  });

  els.replayScrubber?.addEventListener('input', () => {
    if (!state.activeReplay) return;
    state.replayFrameIdx = Math.max(0, Math.min(state.activeReplay.frames.length - 1, Number(els.replayScrubber.value) || 0));
    renderer.resetFx();
    const snap = getCurrentDisplaySnapshot();
    if (snap) {
      renderer.pushSnapshot(snap, { immediate: true, suppressEvents: true });
    }
    updateReplayTimeText();
    syncCombatHudDirty(state.room, snap, performance.now(), true);
  });

  document.querySelectorAll('input[name="replaySpeed"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (radio.checked) {
        state.replaySpeed = Number(radio.value) || 1;
      }
    });
  });

  els.replayExitBtn?.addEventListener('click', exitReplayMode);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      state.replayLastTickMs = performance.now();
    }
  });

  // Full monitor refresh rate render loop (interpolated 60-144 FPS)
  function animationFrame(now) {
    if (state.activeReplay && state.replayPlaying && state.activeReplay.frames.length > 0) {
      const frames = state.activeReplay.frames;
      state.replayAccumMs += Math.min(120, Math.max(0, now - state.replayLastTickMs));
      state.replayLastTickMs = now;

      while (state.replayFrameIdx < frames.length - 1) {
        const curFrame = frames[state.replayFrameIdx];
        const nextFrame = frames[state.replayFrameIdx + 1];
        const tickGap =
          curFrame?.tick !== undefined && nextFrame?.tick !== undefined
            ? Math.max(1, nextFrame.tick - curFrame.tick)
            : 2;
        const frameIntervalMs = (tickGap * (1000 / 60)) / state.replaySpeed;
        if (state.replayAccumMs < frameIntervalMs) break;

        state.replayAccumMs -= frameIntervalMs;
        state.replayFrameIdx += 1;

        const snap = getCurrentDisplaySnapshot();
        if (snap) {
          renderer.pushSnapshot(snap, { intervalMs: frameIntervalMs });
          if (snap.bulletTimeActive && !state.lastBulletTimeActive) {
            synth.playBulletTime();
          }
          state.lastBulletTimeActive = Boolean(snap.bulletTimeActive);
          syncCombatHudDirty(state.room, snap, now, false);
        }
        if (els.replayScrubber) {
          els.replayScrubber.value = String(state.replayFrameIdx);
        }
        updateReplayTimeText();
      }

      if (state.replayFrameIdx >= frames.length - 1) {
        state.replayPlaying = false;
        setTextIfChanged(els.replayPlayPauseBtn, '重播');
      }
    } else {
      state.replayLastTickMs = now;
    }

    if (state.room && (state.room.phase === 'BETTING' || state.room.phase === 'ROUND_OVER') && els.countdownTimer) {
      const targetEndsAt = state.room.phase === 'BETTING' ? state.room.bettingEndsAt : state.room.roundOverEndsAt;
      if (targetEndsAt) {
        const remSec = Math.max(0, (targetEndsAt - Date.now()) / 1000);
        setTextIfChanged(els.countdownTimer, formatClock(remSec));
        const ceilSec = Math.ceil(remSec);
        if (state.room.phase === 'BETTING' && ceilSec >= 1 && ceilSec <= 3 && ceilSec !== state.lastCountdownSecPlayed) {
          state.lastCountdownSecPlayed = ceilSec;
          synth.playCountdownTick(ceilSec === 1);
        }
      }
    }

    if (state.toasts.length > 0 && now >= state.nextToastExpiryAt) {
      renderToasts(now);
    }

    renderer.renderFrame(now, {
      brainOverlay: viewOpts.brainOverlay,
      nameOnly: viewOpts.nameOnly,
    });
    updateFpsTelemetry(now);

    requestAnimationFrame(animationFrame);
  }

  // Initial hydrate
  void ensureWallet();
  void fetchRoomState();

  connectWebSocket();
  requestAnimationFrame(animationFrame);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initArenaPage);
  } else {
    initArenaPage();
  }
}
