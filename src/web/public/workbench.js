import { attachNumericParamGuard, initAllNumericParamGuards } from './input-guards.js';
import { setupDialog, openModalDialog } from './dialog-utils.js';
import { createTacticalRenderer, renderTankPreviewIcon } from './tactical-renderer.js';
import { initTabs } from './tabs-utils.js';
import { initThemeToggle } from './theme-utils.js';
import { STARTER_TEMPLATES, BUILTIN_BOTS, buildAiPromptText } from '/shared/builtin-bots.js';
import { buildBattleReport, formatReportForAi } from '/shared/battle-report.js';
import { UTILS_SPEC, STATE_SCHEMA, RULES_DOC } from '/shared/bot-api-spec.js';
import {
  TANK_CHASSIS_STYLES,
  TANK_TREAD_STYLES,
  CURATED_TANK_LIVERIES,
  normalizeChassisStyle,
  normalizeTreadStyle,
  formatBotShortId,
  computeTankContentSignature,
} from '/shared/factions.js';
import {
  loadGarage,
  saveGarage,
  getActiveSlot,
  createSlot,
  cloneSlot,
  deleteSlot,
  updateSlot,
  setActiveSlot,
  reconcileGarageWithRoom,
  hydrateGarageFromAccount,
  openInspectedBotInGarage,
  serializeSlotToJsFile,
  parseJsFileToSlotPatch,
  findDuplicateNameConflict,
  hasUnsyncedLocalChanges,
} from './garage-store.js';

const STORAGE_KEYS = {
  walletId: 'tca_wallet_id_v1',
  walletName: 'tca_wallet_name_v1',
  accountId: 'tca_account_id_v1',
  accountToken: 'tca_account_token_v1',
  accountName: 'tca_account_name_v1',
  nameOnly: 'tank_cricket_name_only',
  sparringScale: 'tca_sparring_scale_v1',
  sparringMapStyle: 'tca_sparring_map_style_v1',
  sparringMapTheme: 'tca_sparring_map_theme_v1',
  sparringMaximized: 'tca_sparring_maximized_v1',
};

const VALID_SPARRING_SCALES = new Set(['compact', 'standard', 'spacious', 'colossal']);
const VALID_SPARRING_MAP_STYLES = new Set([
  'classic',
  'crossfire',
  'fortress',
  'pillars',
  'corridors',
  'open_brawl',
  'random',
]);
const LEGACY_MAP_THEME_MIGRATION = Object.freeze({
  slate: 'ivory',
  blueprint: 'drafting',
  forest: 'olive',
  monochrome: 'obsidian',
});
const VALID_SPARRING_MAP_THEMES = new Set([
  'auto',
  'ivory',
  'sandstone',
  'olive',
  'drafting',
  'concrete',
  'obsidian',
]);

const WEAPON_LABELS = {
  NORMAL: '主炮',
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
  Object.assign(
    { auto: '自动分配' },
    ...TANK_CHASSIS_STYLES.map((item) => ({ [item.id]: item.name }))
  )
);
const CONCRETE_CHASSIS_STYLES = Object.freeze(TANK_CHASSIS_STYLES.map((item) => item.id));

const TREAD_STYLE_LABELS = Object.freeze(
  Object.assign(
    { auto: '自动分配' },
    ...TANK_TREAD_STYLES.map((item) => ({ [item.id]: item.name }))
  )
);
const CONCRETE_TREAD_STYLES = Object.freeze(TANK_TREAD_STYLES.map((item) => item.id));

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const DEFAULT_BARREL_DISPLAY_COLOR = '#3c4240';
const RANDOM_LIVERY_PALETTES = CURATED_TANK_LIVERIES;

function normalizeOptionalHexColor(value) {
  if (typeof value !== 'string') return '';
  const clean = value.trim().toLowerCase();
  return HEX_COLOR_RE.test(clean) ? clean : '';
}

const PHASE_LABELS = {
  LOBBY: '大厅待机',
  BETTING: '竞猜倒计时',
  COMBAT: '激战中',
  ROUND_OVER: '回合结算',
  SERIES_OVER: '系列赛结束',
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

const WATCHDOG_TIMEOUT_MS = 80;
const BENCHMARK_TIMEOUT_MS = 60_000;
const BENCHMARK_SEEDS_COUNT = 8;
const TARGET_TPS = 60;
const FIXED_DT_MS = 1000 / TARGET_TPS;
const TELEMETRY_INTERVAL_MS = 250;

// DOM references (every ID verified against index.html)
const botForm = document.getElementById('bot-form');
const garageCountBadge = document.getElementById('garage-count-badge');
const garageNewBtn = document.getElementById('garage-new-btn');
const garageCloneBtn = document.getElementById('garage-clone-btn');
const importBotJsFileInput = document.getElementById('import-bot-js-file');
const exportBotJsBtn = document.getElementById('export-bot-js-btn');
const garageDeployAllBtn = document.getElementById('garage-deploy-all-btn');
const garageSlotsList = document.getElementById('garage-slots-list');

const botNameInput = document.getElementById('bot-name');
const botNameConflictHint = document.getElementById('bot-name-conflict-hint');
const botAuthorInput = document.getElementById('bot-author');
const botChassisStyleSelect = document.getElementById('bot-chassis-style');
const botTreadStyleSelect = document.getElementById('bot-tread-style');
const randomStyleBtn = document.getElementById('random-style-btn');
const botTeamSelect = document.getElementById('bot-team-select');
const botIntroInput = document.getElementById('bot-intro-taunt');
const botKillInput = document.getElementById('bot-kill-taunt');
const botColorInput = document.getElementById('bot-color');
const botAccentInput = document.getElementById('bot-accent');
const botBarrelColorInput = document.getElementById('bot-barrel-color');
const botBulletColorInput = document.getElementById('bot-bullet-color');
const botTreadColorInput = document.getElementById('bot-tread-color');
const botCodeInput = document.getElementById('bot-code');
const codeLineGutter = document.getElementById('code-line-gutter');
const editorCursorPos = document.getElementById('editor-cursor-pos');
const tankPreviewBadge = document.getElementById('tank-preview-badge');
const starterTemplatesWrap = document.getElementById('starter-templates');
const submitBotBtn = document.getElementById('submit-bot-btn');
const deployAsNewBtn = document.getElementById('deploy-as-new-btn');
const toggleSlotEnabledBtn = document.getElementById('toggle-slot-enabled-btn');
const runSparringBtn = document.getElementById('run-sparring-btn');
const deleteSlotBtn = document.getElementById('delete-slot-btn');
const uploadStatusEl = document.getElementById('upload-status');
const themeToggleBtn = document.getElementById('theme-toggle-btn');

const sparringStageContainer = document.getElementById('sparring-stage-container');
const sparringCanvas = document.getElementById('sparring-canvas');
const sparringStatusBadge = document.getElementById('sparring-status-badge');
const sparringErrorBanner = document.getElementById('sparring-error-banner');
const tickMsMeter = document.getElementById('tick-ms-meter');
const openBattleReportBtn = document.getElementById('open-battle-report-btn');
const expandSparringBtn = document.getElementById('expand-sparring-btn');
const sparringTelemetry = document.getElementById('sparring-telemetry');
const brainToggle = document.getElementById('sparring-brain-toggle');
const sparringNameOnlyToggle = document.getElementById('sparring-name-only-toggle');
const rerollMazeBtn = document.getElementById('reroll-maze-btn');
const toggleSparringBtn = document.getElementById('toggle-sparring-btn');
const restartSparringBtn = document.getElementById('restart-sparring-btn');
const opponentRadios = document.querySelectorAll('input[name="sparring-opponents"]');
const scaleRadios = document.querySelectorAll('input[name="sparring-scale"]');
const sparringMapStyleSelect = document.getElementById('sparring-map-style');
const sparringMapThemeSelect = document.getElementById('sparring-map-theme');

const workbenchTabsEl = document.getElementById('workbench-tabs');
const promptDialog = document.getElementById('prompt-dialog');
const apiDialog = document.getElementById('api-dialog');
const apiDialogBody = document.getElementById('api-dialog-body');
const battleReportDialog = document.getElementById('battle-report-dialog');
const battleReportOutcomeBadge = document.getElementById('battle-report-outcome-badge');
const battleReportHeadline = document.getElementById('battle-report-headline');
const battleReportMetrics = document.getElementById('battle-report-metrics');
const battleReportDeathCause = document.getElementById('battle-report-death-cause');
const battleReportInsights = document.getElementById('battle-report-insights');
const battleReportPerbot = document.getElementById('battle-report-perbot');
const runBenchmarkBtn = document.getElementById('run-benchmark-btn');
const benchmarkProgress = document.getElementById('benchmark-progress');
const benchmarkProgressText = document.getElementById('benchmark-progress-text');
const benchmarkSummaryPanel = document.getElementById('benchmark-summary-panel');
const copyReportForAiBtn = document.getElementById('copy-report-for-ai-btn');
const copyReportFeedback = document.getElementById('copy-report-feedback');
const openAccountBtn = document.getElementById('open-account-btn');
const accountHeaderName = document.getElementById('account-header-name');
const accountSyncBadge = document.getElementById('account-sync-badge');
const accountDialog = document.getElementById('account-dialog');
const accountDialogStatus = document.getElementById('account-dialog-status');
const accountListGrid = document.getElementById('account-list-grid');
const refreshAccountsBtn = document.getElementById('refresh-accounts-btn');
const accountLoginForm = document.getElementById('account-login-form');
const accountUsernameInput = document.getElementById('account-username-input');
const accountPinInput = document.getElementById('account-pin-input');
const accountActiveControls = document.getElementById('account-active-controls');
const accountNewPinInput = document.getElementById('account-new-pin-input');
const accountSavePinBtn = document.getElementById('account-save-pin-btn');
const accountRestoreNowBtn = document.getElementById('account-restore-now-btn');
const accountSyncNowBtn = document.getElementById('account-sync-now-btn');
const accountLogoutBtn = document.getElementById('account-logout-btn');

const openPromptBtn = document.getElementById('open-prompt-btn');
const openApiBtn = document.getElementById('open-api-btn');
const aiPromptPreview = document.getElementById('ai-prompt-preview');
const copyAiPromptBtn = document.getElementById('copy-ai-prompt-btn');
const copyPromptFeedback = document.getElementById('copy-prompt-feedback');

const lanPhaseBadge = document.getElementById('lan-phase-badge');
const lanModeInfo = document.getElementById('lan-mode-info');
const walletNameInput = document.getElementById('wallet-name');
const registerWalletBtn = document.getElementById('register-wallet-btn');
const walletBalanceEl = document.getElementById('wallet-balance');
const wagerBotSelect = document.getElementById('wager-bot-select');
const wagerAmountInput = document.getElementById('wager-amount-input');
const quickBetBtns = document.querySelectorAll('[data-quick-bet]');
const placeWagerBtn = document.getElementById('place-wager-btn');
const wagerStatusEl = document.getElementById('wager-status');
const tankLeaderboardEl = document.getElementById('tank-leaderboard');
const bettorLeaderboardEl = document.getElementById('bettor-leaderboard');

// Renderer & controllers
const renderer = createTacticalRenderer(sparringCanvas, {
  showFpsHud: false,
  padding: 6,
});
initTabs(workbenchTabsEl);
initThemeToggle(themeToggleBtn);

// Multi-tank garage & persistent host account state
let garageState = null;
let roomMetaBySlotId = Object.create(null);
let lastRoomBots = [];
let lastGarageStripSignature = '';
let isBulkDeploying = false;

let activeAccount = null; // { accountId, username, hasPin, sessionToken }
let hostAccountsCatalog = [];
let accountSyncTimer = null;
let accountSyncInFlight = false;
let accountSyncPending = false;
let accountSyncPromise = null;
let sessionExpiredUsername = '';

// Editor runtime state
let cachedLineCount = 0;
let tabBypassOnce = false;

// Sparring worker & visibility runtime state
let sparringWorker = null;
let sparringSeed = Math.floor(Math.random() * 1_000_000) + 1;
let sparringSeq = 0;
let manualPaused = false;
let isDocumentHidden = typeof document !== 'undefined' ? Boolean(document.hidden) : false;
let isStageContentSkipped = false;
let sparringFinished = false;
let sparringHaltedByWatchdog = false;
let awaitingWorkerReply = false;
let hasRuntimeWarning = false;
let sparringAutoFilledBuiltin = false;
let activeSparringMode = 'vs_builtin';
let watchdogTimerId = null;
let rafId = null;
let appearanceRestartTimer = null;

let lastFrameTime = 0;
let tickAccumulatorMs = 0;
let smoothedTickMs = 0;
let peakTickMs = 0;
let lastTelemetryUpdateMs = 0;
let lastFrameMsg = null;

let ws = null;
let wsReconnectTimer = null;

// Battle report, synced room rules & dedicated benchmark worker state
let lastRoomSettings = null;
let lastBoutContext = null;
let lastBenchmarkSummary = null;
let currentReport = null;
let benchmarkWorker = null;
let benchmarkSeq = 0;
let benchmarkTimeoutId = null;

/**
 * Generates or retrieves a persistent browser-local identifier.
 *
 * @param {string} key
 * @param {string} prefix
 * @returns {string}
 */
function getOrCreateStorageId(key, prefix) {
  let existing = localStorage.getItem(key);
  if (!existing) {
    existing = typeof crypto?.randomUUID === 'function'
      ? `${prefix}-${crypto.randomUUID().slice(0, 8)}`
      : `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(key, existing);
  }
  return existing;
}

/**
 * Copies text reliably on both localhost and plain-HTTP LAN origins where
 * `navigator.clipboard` may be unavailable in non-secure contexts.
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
      // Fall through to execCommand fallback for restricted LAN HTTP contexts.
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
 * Updates a status banner element cleanly with dirty-checking.
 *
 * @param {HTMLElement} el
 * @param {string} message
 * @param {'neutral' | 'success' | 'warning' | 'danger'} [tone='neutral']
 */
function setBanner(el, message, tone = 'neutral') {
  if (!el) return;
  if (el.textContent !== message) {
    el.textContent = message;
  }
  if (tone === 'neutral') {
    el.removeAttribute('data-tone');
  } else if (el.getAttribute('data-tone') !== tone) {
    el.setAttribute('data-tone', tone);
  }
}

function setDirtyText(el, text) {
  if (el && el.textContent !== text) {
    el.textContent = text;
  }
}

function getLiveRoomBotNames() {
  return Array.isArray(lastRoomBots)
    ? lastRoomBots.map((b) => (typeof b?.name === 'string' ? b.name : '')).filter(Boolean)
    : [];
}

/**
 * Resolves display status metadata for a garage slot using local dirty-tracking,
 * duplicate-name detection, and live LAN telemetry.
 *
 * @param {object} slot
 * @returns {{
 *   key: 'duplicate' | 'deployed' | 'dirty' | 'pending' | 'benched' | 'draft',
 *   label: string,
 *   shortId: string,
 *   isDeployed: boolean,
 *   isEnabled: boolean,
 *   isDirty: boolean,
 *   conflict: object
 * }}
 */
function getSlotStatusInfo(slot) {
  const isDeployed = Boolean(slot?.remoteBotId);
  const shortId = isDeployed ? formatBotShortId(slot.remoteBotId) : '';
  const liveMeta = slot ? roomMetaBySlotId[slot.slotId] || null : null;
  const isEnabled = liveMeta ? liveMeta.enabled !== false : slot?.enabled !== false;
  const isPending = Boolean(isDeployed && liveMeta?.hasPendingCode);
  const isDirty = Boolean(isDeployed && hasUnsyncedLocalChanges(slot));
  const conflict = slot
    ? findDuplicateNameConflict(garageState, slot.slotId, slot.name, lastRoomBots)
    : { conflict: false };

  if (conflict.conflict) {
    return {
      key: 'duplicate',
      label: '⚠ 重名',
      shortId,
      isDeployed,
      isEnabled,
      isDirty,
      conflict,
    };
  }
  if (!isDeployed) {
    return {
      key: 'draft',
      label: '○ 未上场',
      shortId: '',
      isDeployed: false,
      isEnabled: true,
      isDirty: false,
      conflict,
    };
  }
  if (isPending) {
    return {
      key: 'pending',
      label: '⏳ 待热更',
      shortId,
      isDeployed: true,
      isEnabled,
      isDirty,
      conflict,
    };
  }
  if (isDirty) {
    return {
      key: 'dirty',
      label: '▲ 待更新',
      shortId,
      isDeployed: true,
      isEnabled,
      isDirty: true,
      conflict,
    };
  }
  if (!isEnabled) {
    return {
      key: 'benched',
      label: '⏸ 休战',
      shortId,
      isDeployed: true,
      isEnabled: false,
      isDirty: false,
      conflict,
    };
  }
  return {
    key: 'deployed',
    label: '● 已上场',
    shortId,
    isDeployed: true,
    isEnabled: true,
    isDirty: false,
    conflict,
  };
}

/**
 * Updates `#garage-count-badge` and renders the swipeable `#garage-slots-list`
 * with dirty-signature checking to preserve horizontal scroll and focus during live WS updates.
 *
 * @param {boolean} [force=false]
 */
function renderGarageStrip(force = false) {
  if (!garageState || !Array.isArray(garageState.slots)) return;

  const slots = garageState.slots;
  let deployedCount = 0;
  let activeDeployedCount = 0;
  const sigParts = [garageState.activeSlotId];

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const st = getSlotStatusInfo(slot);
    if (st.isDeployed) {
      deployedCount += 1;
      if (st.isEnabled) {
        activeDeployedCount += 1;
      }
    }
    const displayName = (slot.name || '').trim() || '未命名坦克';
    const styleKey = normalizeChassisStyle(slot.chassisStyle);
    const treadKey = normalizeTreadStyle(slot.treadStyle);
    sigParts.push(
      `${slot.slotId}|${displayName}|${slot.color}|${slot.accentColor}|${styleKey}|${treadKey}|${slot.barrelColor || ''}|${slot.bulletColor || ''}|${slot.treadColor || ''}|${st.key}|${st.shortId}|${st.isDeployed ? 1 : 0}|${st.isEnabled ? 1 : 0}|${st.isDirty ? 1 : 0}`
    );
  }

  const dirtyCount = slots.filter((s) => getSlotStatusInfo(s).isDirty).length;
  const benchedCount = deployedCount - activeDeployedCount;
  const statusNotes = [];
  if (dirtyCount > 0) statusNotes.push(`${dirtyCount} 待更新`);
  if (benchedCount > 0) statusNotes.push(`${benchedCount} 休战`);
  const badgeText =
    statusNotes.length > 0
      ? `${slots.length} 辆 · ${activeDeployedCount} 辆已上场 (${statusNotes.join(' · ')})`
      : `${slots.length} 辆 · ${deployedCount} 辆已上场`;
  setDirtyText(garageCountBadge, badgeText);

  const nextSignature = sigParts.join('\n');
  if (!force && nextSignature === lastGarageStripSignature) {
    return;
  }
  lastGarageStripSignature = nextSignature;

  const frag = document.createDocumentFragment();
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const isActive = slot.slotId === garageState.activeSlotId;
    const st = getSlotStatusInfo(slot);
    const displayName = (slot.name || '').trim() || '未命名坦克';

    const card = document.createElement('div');
    card.className = 'garage-slot-card';
    card.dataset.slotId = slot.slotId;
    card.dataset.active = isActive ? 'true' : 'false';
    card.dataset.state = st.key;
    card.style.setProperty('--slot-color', slot.color || '#2f6f4e');
    card.style.setProperty('--slot-accent', slot.accentColor || '#8fbc94');

    const styleKey = normalizeChassisStyle(slot.chassisStyle);
    const treadKey = normalizeTreadStyle(slot.treadStyle);
    const styleSuffix = styleKey !== 'auto' ? ` · ${CHASSIS_STYLE_LABELS[styleKey]}` : '';

    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'garage-slot-select';
    selectBtn.dataset.action = 'select';
    selectBtn.dataset.slotId = slot.slotId;
    selectBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    selectBtn.title = `点击编辑「${displayName}」（${st.label} · 型号：${CHASSIS_STYLE_LABELS[styleKey]} · 印迹：${TREAD_STYLE_LABELS[treadKey]}）`;

    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.className = 'garage-slot-thumb';
    thumbCanvas.width = 96;
    thumbCanvas.height = 68;
    thumbCanvas.setAttribute('aria-hidden', 'true');
    const thumbCtx = thumbCanvas.getContext('2d');
    if (thumbCtx) {
      const displayColors = deriveDisplayColors(slot);
      renderTankPreviewIcon(thumbCtx, 96, 68, {
        id: slot.slotId,
        chassisStyle: styleKey,
        color: displayColors.color,
        accentColor: displayColors.accentColor,
        barrelColor: displayColors.barrelColor,
        hullAngle: -0.26,
        turretAngle: -0.02,
      });
    }

    const info = document.createElement('span');
    info.className = 'garage-slot-info';

    const nameEl = document.createElement('span');
    nameEl.className = 'garage-slot-name';
    nameEl.textContent = displayName;

    const statusEl = document.createElement('span');
    statusEl.className = 'garage-slot-status';
    statusEl.dataset.status = st.key;
    const idSuffix = st.shortId ? ` ${st.shortId}` : '';
    statusEl.textContent = `${st.label}${idSuffix}${styleSuffix}`;

    info.append(nameEl, statusEl);
    selectBtn.append(thumbCanvas, info);
    card.appendChild(selectBtn);

    const actionsCol = document.createElement('div');
    actionsCol.className = 'garage-slot-card-actions';

    if (st.key === 'dirty') {
      const quickUpdateBtn = document.createElement('button');
      quickUpdateBtn.type = 'button';
      quickUpdateBtn.className = 'garage-slot-toggle';
      quickUpdateBtn.dataset.action = 'deploy';
      quickUpdateBtn.dataset.slotId = slot.slotId;
      quickUpdateBtn.textContent = '↻';
      quickUpdateBtn.title = `覆盖更新线上坦克「${displayName}」(${st.shortId})`;
      quickUpdateBtn.setAttribute('aria-label', `更新线上坦克 ${displayName}`);
      actionsCol.appendChild(quickUpdateBtn);
    } else if (st.isDeployed) {
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'garage-slot-toggle';
      toggleBtn.dataset.action = 'toggle';
      toggleBtn.dataset.slotId = slot.slotId;
      toggleBtn.textContent = st.isEnabled ? '⏸' : '▶';
      toggleBtn.title = st.isEnabled ? `暂停「${displayName}」出战` : `让「${displayName}」重新上场`;
      toggleBtn.setAttribute(
        'aria-label',
        st.isEnabled ? `暂停 ${displayName} 出战` : `让 ${displayName} 重新上场`
      );
      actionsCol.appendChild(toggleBtn);
    } else {
      const quickDeployBtn = document.createElement('button');
      quickDeployBtn.type = 'button';
      quickDeployBtn.className = 'garage-slot-toggle';
      quickDeployBtn.dataset.action = 'deploy';
      quickDeployBtn.dataset.slotId = slot.slotId;
      quickDeployBtn.textContent = '↑';
      quickDeployBtn.title = `首次部署「${displayName}」上场`;
      quickDeployBtn.setAttribute('aria-label', `部署 ${displayName} 上场`);
      actionsCol.appendChild(quickDeployBtn);
    }
    card.appendChild(actionsCol);

    frag.appendChild(card);
  }

  garageSlotsList.replaceChildren(frag);
}

/**
 * Smoothly scrolls the active garage slot card into view inside the horizontal strip.
 */
function scrollActiveSlotIntoView() {
  if (!garageState) return;
  const cards = garageSlotsList.querySelectorAll('.garage-slot-card');
  for (const card of cards) {
    if (card.dataset.slotId === garageState.activeSlotId) {
      card.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      break;
    }
  }
}

/**
 * Updates `.ide-footer` action labels and visibility for the active slot's deployment status.
 */
function updateFooterControls() {
  if (!garageState) return;
  const active = getActiveSlot(garageState);
  if (!active) return;

  const st = getSlotStatusInfo(active);
  const hasConflict = Boolean(st.conflict?.conflict);

  if (botNameInput) {
    botNameInput.dataset.conflict = hasConflict ? 'true' : 'false';
  }
  if (botNameConflictHint) {
    botNameConflictHint.hidden = !hasConflict;
    if (hasConflict) {
      const scopeLabel = st.conflict.scope === 'garage' ? '与车库另一辆重名' : '与赛场坦克重名';
      setDirtyText(botNameConflictHint, `⚠ 禁止同名（${scopeLabel}）`);
    }
  }

  submitBotBtn.disabled = hasConflict;
  if (hasConflict) {
    setDirtyText(submitBotBtn, '名称重复（请先改名）');
  } else if (st.isDeployed && st.isDirty) {
    setDirtyText(submitBotBtn, `覆盖更新线上坦克 (${st.shortId})`);
  } else if (st.isDeployed) {
    setDirtyText(submitBotBtn, `热更新线上坦克 (${st.shortId})`);
  } else {
    setDirtyText(submitBotBtn, '首次部署上场');
  }
  submitBotBtn.title = st.isDeployed
    ? `直接覆盖更新赛场上已绑定的原车「${active.name}」(${st.shortId})，不会新建同名坦克`
    : `将当前车库槽位「${active.name}」作为一台新坦克部署到局域网赛场`;

  toggleSlotEnabledBtn.hidden = !st.isDeployed;
  if (st.isDeployed) {
    setDirtyText(toggleSlotEnabledBtn, st.isEnabled ? '休战' : '重新上场');
    toggleSlotEnabledBtn.dataset.enabled = st.isEnabled ? 'true' : 'false';
    toggleSlotEnabledBtn.title = st.isEnabled
      ? '将该坦克设为休战（暂不参与下局匹配）'
      : '将该坦克重新设为出战';
  }

  deleteSlotBtn.title = st.isDeployed
    ? '同步从局域网赛场与本地车库移除当前坦克槽位'
    : '从本地车库移除当前坦克槽位';
}

/**
 * Synchronizes line numbers in `#code-line-gutter` and scroll offset with `#bot-code`.
 */
function syncCodeGutter() {
  const val = botCodeInput.value;
  let lineCount = 1;
  for (let i = 0; i < val.length; i++) {
    if (val.charCodeAt(i) === 10) {
      lineCount += 1;
    }
  }
  if (lineCount !== cachedLineCount) {
    cachedLineCount = lineCount;
    const numbers = new Array(lineCount);
    for (let i = 0; i < lineCount; i++) {
      numbers[i] = String(i + 1);
    }
    codeLineGutter.textContent = numbers.join('\n');
  }
  if (codeLineGutter.scrollTop !== botCodeInput.scrollTop) {
    codeLineGutter.scrollTop = botCodeInput.scrollTop;
  }
}

/**
 * Updates `#editor-cursor-pos` (`行 X · 列 Y`) using current caret offset.
 */
function updateEditorCursorPos() {
  const val = botCodeInput.value;
  const rawPos = typeof botCodeInput.selectionStart === 'number' ? botCodeInput.selectionStart : 0;
  const pos = Math.max(0, Math.min(val.length, rawPos));
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < pos; i++) {
    if (val.charCodeAt(i) === 10) {
      line += 1;
      lastNl = i;
    }
  }
  const col = pos - lastNl;
  setDirtyText(editorCursorPos, `行 ${line} · 列 ${col}`);
}

/**
 * Applies keyboard-safe 2-space indent or Shift+Tab outdent on `#bot-code`
 * while preserving scroll offsets.
 *
 * @param {boolean} isOutdent
 */
function applyCodeIndentation(isOutdent) {
  const value = botCodeInput.value;
  const start = botCodeInput.selectionStart ?? 0;
  const end = botCodeInput.selectionEnd ?? start;
  const prevScrollTop = botCodeInput.scrollTop;
  const prevScrollLeft = botCodeInput.scrollLeft;

  if (start === end && !isOutdent) {
    botCodeInput.value = `${value.slice(0, start)}  ${value.slice(end)}`;
    botCodeInput.setSelectionRange(start + 2, start + 2);
  } else {
    const effectiveEnd = end > start && value.charCodeAt(end - 1) === 10 ? end - 1 : end;
    const lineStart = value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const nextNl = value.indexOf('\n', effectiveEnd);
    const lineEnd = nextNl === -1 ? value.length : nextNl;
    const block = value.slice(lineStart, lineEnd);
    const lines = block.split('\n');

    let newStart = start;
    let newEnd = end;

    if (!isOutdent) {
      const indented = lines.map((line) => `  ${line}`).join('\n');
      botCodeInput.value = `${value.slice(0, lineStart)}${indented}${value.slice(lineEnd)}`;
      newStart = start + 2;
      newEnd = end + 2 * lines.length;
    } else {
      let firstRemoved = 0;
      let totalRemoved = 0;
      const outdentedLines = lines.map((line, idx) => {
        let removed = 0;
        if (line.startsWith('  ')) {
          removed = 2;
        } else if (line.startsWith('\t') || line.startsWith(' ')) {
          removed = 1;
        }
        if (idx === 0) {
          firstRemoved = removed;
        }
        totalRemoved += removed;
        return line.slice(removed);
      });
      botCodeInput.value = `${value.slice(0, lineStart)}${outdentedLines.join('\n')}${value.slice(lineEnd)}`;
      newStart = Math.max(lineStart, start - Math.min(firstRemoved, start - lineStart));
      newEnd = Math.max(newStart, end - totalRemoved);
    }

    botCodeInput.setSelectionRange(newStart, newEnd);
  }

  botCodeInput.scrollTop = prevScrollTop;
  botCodeInput.scrollLeft = prevScrollLeft;
  syncCodeGutter();
  updateEditorCursorPos();
  syncDraftPreviewAndSave();
}

/**
 * Derives valid `#rrggbb` display values for all 5 color pickers, substituting clean defaults
 * whenever optional colors (`barrelColor`, `bulletColor`, `treadColor`) are stored as `''` (auto).
 *
 * @param {{ color?: string, accentColor?: string, barrelColor?: string, bulletColor?: string, treadColor?: string }} source
 * @returns {{ color: string, accentColor: string, barrelColor: string, bulletColor: string, treadColor: string }}
 */
function deriveDisplayColors(source = {}) {
  const color = normalizeOptionalHexColor(source.color) || '#2f6f4e';
  const accentColor = normalizeOptionalHexColor(source.accentColor) || '#8fbc94';
  const barrelColor = normalizeOptionalHexColor(source.barrelColor) || DEFAULT_BARREL_DISPLAY_COLOR;
  const bulletColor = normalizeOptionalHexColor(source.bulletColor) || '#c93424';
  const treadColor = normalizeOptionalHexColor(source.treadColor) || accentColor || color;
  return { color, accentColor, barrelColor, bulletColor, treadColor };
}

/**
 * Reads all 2D tank visual customization fields from the current form controls.
 * Preserves `''` (auto) for optional color pickers until the user explicitly chooses a color.
 *
 * @returns {{
 *   color: string,
 *   accentColor: string,
 *   chassisStyle: string,
 *   treadStyle: string,
 *   barrelColor: string,
 *   bulletColor: string,
 *   treadColor: string
 * }}
 */
function getActiveAppearanceFields() {
  const color = normalizeOptionalHexColor(botColorInput?.value) || '#22c55e';
  const accentColor = normalizeOptionalHexColor(botAccentInput?.value) || '#bef264';
  const chassisStyle = normalizeChassisStyle(botChassisStyleSelect?.value);
  const treadStyle = normalizeTreadStyle(botTreadStyleSelect?.value);
  const barrelColor = botBarrelColorInput?.dataset.custom === 'true'
    ? normalizeOptionalHexColor(botBarrelColorInput.value)
    : '';
  const bulletColor = botBulletColorInput?.dataset.custom === 'true'
    ? normalizeOptionalHexColor(botBulletColorInput.value)
    : '';
  const treadColor = botTreadColorInput?.dataset.custom === 'true'
    ? normalizeOptionalHexColor(botTreadColorInput.value)
    : '';
  return {
    color,
    accentColor,
    chassisStyle,
    treadStyle,
    barrelColor,
    bulletColor,
    treadColor,
  };
}

/**
 * Syncs live header preview badge and swatch tooltip metadata without mutating storage.
 */
function syncPreviewBadges() {
  const name = botNameInput.value.trim() || '我的小蛐蛐';
  const fields = getActiveAppearanceFields();
  const display = deriveDisplayColors(fields);

  // Keep auto optional pickers visually synced with body/accent when not explicitly overridden.
  if (botBarrelColorInput && botBarrelColorInput.dataset.custom !== 'true' && botBarrelColorInput.value !== display.barrelColor) {
    botBarrelColorInput.value = display.barrelColor;
  }
  if (botBulletColorInput && botBulletColorInput.dataset.custom !== 'true' && botBulletColorInput.value !== display.bulletColor) {
    botBulletColorInput.value = display.bulletColor;
  }
  if (botTreadColorInput && botTreadColorInput.dataset.custom !== 'true' && botTreadColorInput.value !== display.treadColor) {
    botTreadColorInput.value = display.treadColor;
  }

  setDirtyText(tankPreviewBadge, name);
  tankPreviewBadge.style.setProperty('--badge-bg', display.color);

  const chipSpecs = [
    { input: botColorInput, label: '车身颜色', hex: display.color, isAuto: false },
    { input: botAccentInput, label: '装甲高光', hex: display.accentColor, isAuto: false },
    { input: botBarrelColorInput, label: '炮管颜色', hex: display.barrelColor, isAuto: !fields.barrelColor },
    { input: botBulletColorInput, label: '炮弹颜色', hex: display.bulletColor, isAuto: !fields.bulletColor },
    { input: botTreadColorInput, label: '拖尾颜色', hex: display.treadColor, isAuto: !fields.treadColor },
  ];
  for (let i = 0; i < chipSpecs.length; i++) {
    const spec = chipSpecs[i];
    const chip = spec.input?.closest?.('.color-swatch-chip');
    if (chip) {
      const nextTitle = `${spec.label} (${spec.hex}${spec.isAuto ? ' · 自动' : ''})`;
      if (chip.title !== nextTitle) {
        chip.title = nextTitle;
      }
      chip.dataset.auto = spec.isAuto ? 'true' : 'false';
    }
  }
}

/**
 * Persists current form editor edits into the active garage slot and updates the garage strip.
 */
function syncDraftPreviewAndSave() {
  syncPreviewBadges();
  if (!garageState) return;
  const active = getActiveSlot(garageState);
  if (!active) return;

  const appearance = getActiveAppearanceFields();
  garageState = updateSlot(garageState, active.slotId, {
    name: botNameInput.value,
    author: botAuthorInput.value,
    team: botTeamSelect ? botTeamSelect.value || '' : active.team || '',
    chassisStyle: appearance.chassisStyle,
    treadStyle: appearance.treadStyle,
    color: appearance.color,
    accentColor: appearance.accentColor,
    barrelColor: appearance.barrelColor,
    bulletColor: appearance.bulletColor,
    treadColor: appearance.treadColor,
    introTaunt: botIntroInput.value,
    killTaunt: botKillInput.value,
    code: botCodeInput.value,
  });
  saveGarage(localStorage, garageState);
  renderGarageStrip(false);
  updateFooterControls();
  scheduleHostGarageSync(false);
}

/**
 * Hydrates all editor inputs and footer controls from the currently active garage slot.
 */
function hydrateEditorFromActiveSlot() {
  if (!garageState) return;
  const slot = getActiveSlot(garageState);
  if (!slot) return;

  const storedBarrel = normalizeOptionalHexColor(slot.barrelColor);
  const storedBullet = normalizeOptionalHexColor(slot.bulletColor);
  const storedTread = normalizeOptionalHexColor(slot.treadColor);
  const display = deriveDisplayColors(slot);

  botNameInput.value = slot.name || '';
  botAuthorInput.value = slot.author || '';
  if (botChassisStyleSelect) {
    botChassisStyleSelect.value = normalizeChassisStyle(slot.chassisStyle);
  }
  if (botTreadStyleSelect) {
    botTreadStyleSelect.value = normalizeTreadStyle(slot.treadStyle);
  }
  if (botTeamSelect) {
    botTeamSelect.value = typeof slot.team === 'string' ? slot.team : '';
  }
  botIntroInput.value = slot.introTaunt || '';
  botKillInput.value = slot.killTaunt || '';
  botColorInput.value = display.color;
  botAccentInput.value = display.accentColor;
  if (botBarrelColorInput) {
    botBarrelColorInput.dataset.custom = storedBarrel ? 'true' : 'false';
    botBarrelColorInput.value = display.barrelColor;
  }
  if (botBulletColorInput) {
    botBulletColorInput.dataset.custom = storedBullet ? 'true' : 'false';
    botBulletColorInput.value = display.bulletColor;
  }
  if (botTreadColorInput) {
    botTreadColorInput.dataset.custom = storedTread ? 'true' : 'false';
    botTreadColorInput.value = display.treadColor;
  }
  botCodeInput.value = slot.code || '';
  botCodeInput.scrollTop = 0;

  syncCodeGutter();
  updateEditorCursorPos();
  syncPreviewBadges();
  updateFooterControls();
  renderGarageStrip(false);
  syncLeaderboardEditingHighlight();
}

function syncLeaderboardEditingHighlight() {
  if (!tankLeaderboardEl || !garageState) return;
  const active = getActiveSlot(garageState);
  const activeRemoteId = active?.remoteBotId || null;
  const rows = tankLeaderboardEl.querySelectorAll('.remote-bot-row[data-bot-id]');
  for (const row of rows) {
    const botId = row.dataset.botId;
    const isEditing = Boolean(activeRemoteId && botId === activeRemoteId);
    row.dataset.editing = isEditing ? 'true' : 'false';
    const btn = row.querySelector('button.edit-remote-bot-btn');
    if (btn) {
      const isMine = Boolean(
        garageState.slots.some((s) => s.remoteBotId === botId) ||
          lastRoomBots.some((b) => b.id === botId && activeAccount?.accountId && b.accountId === activeAccount.accountId)
      );
      btn.textContent = isEditing ? '已载入' : isMine ? '编辑/更新' : '克隆代码';
    }
  }
}

/**
 * Immediately reflects appearance edits on the live 2D canvas and syncs the sparring worker
 * smoothly (debounced during continuous color-picker drags, immediate on select/commit/random).
 *
 * @param {boolean} [immediateRestart=false]
 */
function applyLiveAppearanceToPreview(immediateRestart = false) {
  const appearance = getActiveAppearanceFields();
  const snap = lastFrameMsg?.snapshot;
  if (snap && Array.isArray(snap.tanks)) {
    const activeSlotId = garageState?.activeSlotId || '';
    const targetTank = snap.tanks.find(
      (t) => t.id === 'draft-player' || (activeSparringMode === 'garage_brawl' && t.id === activeSlotId)
    );
    if (targetTank) {
      targetTank.color = appearance.color;
      targetTank.accent = appearance.accentColor;
      targetTank.accentColor = appearance.accentColor;
      targetTank.barrelColor = appearance.barrelColor;
      targetTank.bulletColor = appearance.bulletColor;
      targetTank.treadColor = appearance.treadColor;
      if (appearance.chassisStyle !== 'auto') {
        targetTank.chassisStyle = appearance.chassisStyle;
      }
      if (appearance.treadStyle !== 'auto') {
        targetTank.treadStyle = appearance.treadStyle;
      }
      renderer.pushSnapshot(snap, {
        immediate: true,
        suppressEvents: true,
        debugDraws: lastFrameMsg.debugDraws,
      });
      renderer.renderFrame(performance.now(), getSparringViewOpts());
    }
  }

  if (appearanceRestartTimer !== null) {
    clearTimeout(appearanceRestartTimer);
    appearanceRestartTimer = null;
  }

  if (immediateRestart) {
    restartSparring(false);
    return;
  }

  appearanceRestartTimer = setTimeout(() => {
    appearanceRestartTimer = null;
    restartSparring(false);
  }, 160);
}

/**
 * Picks a fresh, distinct 2D chassis style, tread trail style, and coordinated 5-color livery.
 */
function randomizeTankAppearance() {
  const pickDistinct = (list, currentVal) => {
    if (list.length <= 1) return list[0];
    const pool = list.filter((item) => item !== currentVal);
    return pool[Math.floor(Math.random() * pool.length)];
  };

  const nextChassis = pickDistinct(CONCRETE_CHASSIS_STYLES, normalizeChassisStyle(botChassisStyleSelect?.value));
  const nextTread = pickDistinct(CONCRETE_TREAD_STYLES, normalizeTreadStyle(botTreadStyleSelect?.value));
  const currentColor = normalizeOptionalHexColor(botColorInput?.value);
  const palettePool = RANDOM_LIVERY_PALETTES.filter((p) => p.color !== currentColor);
  const livery = (palettePool.length > 0 ? palettePool : RANDOM_LIVERY_PALETTES)[
    Math.floor(Math.random() * (palettePool.length > 0 ? palettePool.length : RANDOM_LIVERY_PALETTES.length))
  ];

  if (botChassisStyleSelect) botChassisStyleSelect.value = nextChassis;
  if (botTreadStyleSelect) botTreadStyleSelect.value = nextTread;
  if (botColorInput) botColorInput.value = livery.color;
  if (botAccentInput) botAccentInput.value = livery.accentColor;
  if (botBarrelColorInput) {
    botBarrelColorInput.dataset.custom = 'true';
    botBarrelColorInput.value = livery.barrelColor;
  }
  if (botBulletColorInput) {
    botBulletColorInput.dataset.custom = 'true';
    botBulletColorInput.value = livery.bulletColor;
  }
  if (botTreadColorInput) {
    botTreadColorInput.dataset.custom = 'true';
    botTreadColorInput.value = livery.treadColor;
  }

  syncDraftPreviewAndSave();
  applyLiveAppearanceToPreview(true);
  setBanner(
    uploadStatusEl,
    `已随机切换 2D 涂装：${CHASSIS_STYLE_LABELS[nextChassis]} · ${TREAD_STYLE_LABELS[nextTread]}。`,
    'neutral'
  );
}

/**
 * Persists or clears the active host account session credentials in `localStorage`.
 */
function persistAccountSession(account) {
  activeAccount = account || null;
  try {
    if (activeAccount?.accountId) {
      localStorage.setItem(STORAGE_KEYS.accountId, activeAccount.accountId);
      localStorage.setItem(STORAGE_KEYS.accountName, activeAccount.username || '');
      if (activeAccount.sessionToken) {
        localStorage.setItem(STORAGE_KEYS.accountToken, activeAccount.sessionToken);
      }
    } else {
      localStorage.removeItem(STORAGE_KEYS.accountId);
      localStorage.removeItem(STORAGE_KEYS.accountToken);
      localStorage.removeItem(STORAGE_KEYS.accountName);
    }
  } catch {
    // Ignore storage access errors.
  }
  renderAccountHeader();
}

/**
 * Updates the top studio header account pill and sync status badge.
 *
 * @param {'local' | 'syncing' | 'synced' | 'offline'} [syncState]
 */
function renderAccountHeader(syncState) {
  if (!openAccountBtn) return;
  const signedIn = Boolean(activeAccount?.accountId);
  openAccountBtn.dataset.signedIn = signedIn ? 'true' : 'false';
  openAccountBtn.dataset.attention = !signedIn && hostAccountsCatalog.length > 0 ? 'true' : 'false';

  if (signedIn) {
    setDirtyText(accountHeaderName, `账户: ${activeAccount.username}`);
    const mode = syncState || 'synced';
    if (mode === 'syncing') {
      setDirtyText(accountSyncBadge, '同步中');
      accountSyncBadge.className = 'badge badge-warning';
    } else if (mode === 'offline') {
      setDirtyText(accountSyncBadge, '待同步');
      accountSyncBadge.className = 'badge badge-muted';
    } else {
      setDirtyText(accountSyncBadge, '主机已存');
      accountSyncBadge.className = 'badge badge-success';
    }
  } else if (sessionExpiredUsername) {
    setDirtyText(accountHeaderName, `重新登录: ${sessionExpiredUsername}`);
    setDirtyText(accountSyncBadge, '需口令');
    accountSyncBadge.className = 'badge badge-warning';
  } else {
    setDirtyText(
      accountHeaderName,
      hostAccountsCatalog.length > 0
        ? `登录主机账户 (${hostAccountsCatalog.length})`
        : '主机账户: 登录'
    );
    setDirtyText(accountSyncBadge, hostAccountsCatalog.length > 0 ? '点此登录' : '本地');
    accountSyncBadge.className = hostAccountsCatalog.length > 0 ? 'badge badge-accent' : 'badge badge-muted';
  }

  if (accountActiveControls) {
    accountActiveControls.hidden = !signedIn;
  }
}

/**
 * Renders all accounts persisted on the host machine inside `#account-list-grid`.
 */
function renderAccountListGrid() {
  if (!accountListGrid) return;
  const frag = document.createDocumentFragment();
  if (!Array.isArray(hostAccountsCatalog) || hostAccountsCatalog.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted-text';
    empty.textContent = '主机尚无已保存账户。请在下方输入昵称创建，车库将永久保存在主机磁盘。';
    frag.appendChild(empty);
  } else {
    for (const acc of hostAccountsCatalog) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'account-card-btn';
      btn.dataset.accountId = acc.accountId;
      btn.dataset.username = acc.username;
      btn.dataset.hasPin = acc.hasPin ? 'true' : 'false';
      const isCurrent = activeAccount?.accountId === acc.accountId;
      btn.dataset.active = isCurrent ? 'true' : 'false';

      const head = document.createElement('div');
      head.className = 'account-card-head';
      const nameEl = document.createElement('span');
      nameEl.className = 'account-card-name';
      nameEl.textContent = acc.username;

      const lockBadge = document.createElement('span');
      lockBadge.className = isCurrent ? 'badge badge-success' : acc.hasPin ? 'badge badge-warning' : 'badge badge-muted';
      lockBadge.textContent = isCurrent ? '当前账户' : acc.hasPin ? '口令保护' : '免密切换';
      head.append(nameEl, lockBadge);

      const meta = document.createElement('span');
      meta.className = 'account-card-meta mono-num';
      const count = Number(acc.tankCount ?? acc.slotCount ?? 0);
      const deployedCount = Number(acc.deployedCount ?? 0);
      meta.textContent = `${count} 辆坦克已存档 · ${deployedCount} 辆已上场`;

      btn.append(head, meta);
      if (Array.isArray(acc.tanksPreview) && acc.tanksPreview.length > 0) {
        const preview = document.createElement('span');
        preview.className = 'account-card-preview';
        const names = acc.tanksPreview.map((t) => t?.name).filter(Boolean);
        preview.textContent = names.join(' · ');
        preview.title = names.join('、');
        btn.appendChild(preview);
      }
      frag.appendChild(btn);
    }
  }
  accountListGrid.replaceChildren(frag);
}

/**
 * Schedules or immediately persists the local multi-tank garage to the host disk via `/api/accounts/garage`.
 *
 * @param {boolean} [immediate=false]
 */
function scheduleHostGarageSync(immediate = false) {
  if (!activeAccount?.accountId || !garageState) return;
  if (accountSyncTimer !== null) {
    clearTimeout(accountSyncTimer);
    accountSyncTimer = null;
  }
  if (immediate) {
    void pushGarageToHost();
    return;
  }
  renderAccountHeader('syncing');
  accountSyncTimer = setTimeout(() => {
    accountSyncTimer = null;
    void pushGarageToHost();
  }, 380);
}

/**
 * Serialized, non-dropping garage sync to `/api/accounts/garage`.
 * Any edits arriving while a request is in flight set `accountSyncPending = true`
 * and flush immediately once the active request settles, preventing lost tanks or bindings.
 */
async function pushGarageToHost() {
  if (!activeAccount?.accountId || !garageState) return;
  if (accountSyncInFlight) {
    accountSyncPending = true;
    return accountSyncPromise;
  }

  accountSyncInFlight = true;
  accountSyncPending = false;
  const syncingAccountId = activeAccount.accountId;
  const payloadSnapshot = {
    accountId: syncingAccountId,
    sessionToken: activeAccount.sessionToken,
    activeSlotId: garageState.activeSlotId,
    slots: garageState.slots.map((s) => ({ ...s })),
  };
  renderAccountHeader('syncing');

  accountSyncPromise = (async () => {
    try {
      const res = await fetch('/api/accounts/garage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadSnapshot),
      });
      const data = await res.json().catch(() => ({}));
      if (activeAccount?.accountId !== syncingAccountId) {
        return;
      }
      if (res.ok && data.ok) {
        if (data.sessionToken) {
          activeAccount.sessionToken = data.sessionToken;
          persistAccountSession(activeAccount);
        }
        if (Array.isArray(data.accounts)) {
          hostAccountsCatalog = data.accounts;
          renderAccountListGrid();
        }
        renderAccountHeader('synced');
      } else if (res.status === 401) {
        sessionExpiredUsername = activeAccount.username || '';
        persistAccountSession(null);
        renderAccountHeader('offline');
        setBanner(
          uploadStatusEl,
          `账户「${sessionExpiredUsername || '当前账户'}」登录会话已失效，请点击顶部账户按钮输入口令重新登录，以恢复主机同步。`,
          'warning'
        );
      } else {
        renderAccountHeader('offline');
      }
    } catch {
      renderAccountHeader('offline');
    } finally {
      accountSyncInFlight = false;
      accountSyncPromise = null;
      if (accountSyncPending && activeAccount?.accountId === syncingAccountId) {
        accountSyncPending = false;
        void pushGarageToHost();
      }
    }
  })();

  return accountSyncPromise;
}

/**
 * Explicitly pulls and restores the logged-in account's authoritative garage from the host disk.
 */
async function restoreGarageFromHostNow() {
  if (!activeAccount?.accountId) return false;
  try {
    const qs = new URLSearchParams({ accountId: activeAccount.accountId });
    if (activeAccount.sessionToken) qs.set('sessionToken', activeAccount.sessionToken);
    const res = await fetch(`/api/accounts/garage?${qs.toString()}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.account) {
      setBanner(accountDialogStatus, data.error || `从主机拉取失败 (${res.status})`, 'danger');
      return false;
    }
    if (Array.isArray(data.accounts)) {
      hostAccountsCatalog = data.accounts;
    }
    if (data.sessionToken) {
      activeAccount.sessionToken = data.sessionToken;
      persistAccountSession(activeAccount);
    }
    garageState = hydrateGarageFromAccount(data.account, STARTER_TEMPLATES, garageState);
    saveGarage(localStorage, garageState);
    stopBenchmarkWorker();
    resetBattleReportState();
    hydrateEditorFromActiveSlot();
    restartSparring(false);
    renderAccountListGrid();
    await fetchRoomSnapshot();
    const tankNames = (garageState?.slots || []).map((s) => s.name).filter(Boolean);
    const msg = `已从主机重新拉取恢复账户「${data.account.username}」的 ${tankNames.length} 辆坦克：${tankNames.join('、')}`;
    setBanner(accountDialogStatus, msg, 'success');
    setBanner(uploadStatusEl, msg, 'success');
    return true;
  } catch (err) {
    setBanner(accountDialogStatus, `拉取主机存档异常：${err?.message || err}`, 'danger');
    return false;
  }
}

async function refreshHostAccountsList() {
  try {
    const res = await fetch('/api/accounts');
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data.accounts)) {
      hostAccountsCatalog = data.accounts;
      renderAccountHeader();
      renderAccountListGrid();
      return data.accounts;
    }
  } catch {
    // Ignore transient network errors.
  }
  return hostAccountsCatalog;
}

/**
 * Signs into or creates a host account and restores/merges its persistent garage.
 *
 * @param {{ username: string, pin?: string, silent?: boolean }} params
 * @returns {Promise<boolean>}
 */
async function signInHostAccount({ username, pin = '', silent = false }) {
  const cleanName = String(username || '').trim();
  if (!cleanName) {
    if (!silent) setBanner(accountDialogStatus, '请输入有效的账户昵称。', 'warning');
    return false;
  }

  try {
    const res = await fetch('/api/accounts/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: cleanName,
        ...(pin ? { pin } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.account) {
      if (!silent) {
        setBanner(accountDialogStatus, data.error || `登录失败 (${res.status})`, 'danger');
      }
      return false;
    }

    if (Array.isArray(data.accounts)) {
      hostAccountsCatalog = data.accounts;
    }

    if (accountSyncTimer !== null) {
      clearTimeout(accountSyncTimer);
      accountSyncTimer = null;
    }
    accountSyncPending = false;
    sessionExpiredUsername = '';

    persistAccountSession({
      accountId: data.account.accountId,
      username: data.account.username,
      hasPin: Boolean(data.account.hasPin),
      sessionToken: data.sessionToken,
    });

    const hostHasSlots = Array.isArray(data.account.slots) && data.account.slots.length > 0;
    if (hostHasSlots) {
      garageState = hydrateGarageFromAccount(data.account, STARTER_TEMPLATES, garageState);
      saveGarage(localStorage, garageState);
      stopBenchmarkWorker();
      resetBattleReportState();
      hydrateEditorFromActiveSlot();
      restartSparring(false);
    } else if (garageState?.slots?.length > 0) {
      // Brand new account: seed host disk immediately with the player's current garage.
      garageState = updateSlot(garageState, garageState.activeSlotId, {
        author: data.account.username,
      });
      saveGarage(localStorage, garageState);
      hydrateEditorFromActiveSlot();
      await pushGarageToHost();
    }

    if (botAuthorInput && (!botAuthorInput.value.trim() || botAuthorInput.value.trim() === '工坊车手')) {
      botAuthorInput.value = data.account.username;
    }
    if (walletNameInput && !walletNameInput.value.trim()) {
      walletNameInput.value = data.account.username;
    }

    renderAccountListGrid();
    renderAccountHeader('synced');
    await fetchRoomSnapshot();
    const restoredNames = (garageState?.slots || []).map((s) => s.name).filter(Boolean);
    const namesPreview = restoredNames.length > 0 ? `（${restoredNames.join('、')}）` : '';
    const notice = data.created
      ? `已创建主机账户「${data.account.username}」，当前 ${restoredNames.length} 辆坦克${namesPreview}已永久存入主机磁盘。`
      : `已登录「${data.account.username}」，直接载入该账户的 ${restoredNames.length} 辆坦克${namesPreview}！`;
    setBanner(uploadStatusEl, notice, 'success');
    if (!silent) {
      setBanner(accountDialogStatus, notice, 'success');
    }
    return true;
  } catch (err) {
    if (!silent) {
      setBanner(accountDialogStatus, `连接主机账户服务失败：${err?.message || err}`, 'danger');
    }
    return false;
  }
}

/**
 * Click any deployed tank in the host roster (or via `?editBot=<id>`) to inspect & load its code into the IDE.
 *
 * @param {string} botId
 */
async function inspectAndLoadRemoteBot(botId) {
  if (!botId) return;
  syncDraftPreviewAndSave();

  const matchedSlot = garageState?.slots?.find((s) => s.remoteBotId === botId) || null;
  try {
    const res = await fetch('/api/bots/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        botId,
        ...(activeAccount?.accountId ? { accountId: activeAccount.accountId } : {}),
        ...(activeAccount?.sessionToken ? { sessionToken: activeAccount.sessionToken } : {}),
        ...(matchedSlot?.editToken ? { editToken: matchedSlot.editToken } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.bot) {
      setBanner(uploadStatusEl, `载入主机坦克失败：${data.error || `HTTP ${res.status}`}`, 'danger');
      return;
    }

    if (data.requiresOwnerLogin) {
      setBanner(
        uploadStatusEl,
        data.error || `该坦克受账户口令保护，请登录「${data.ownerUsername || '所有者'}」后再编辑代码。`,
        'warning'
      );
      if (accountUsernameInput && data.ownerUsername) {
        accountUsernameInput.value = data.ownerUsername;
      }
      if (accountDialog && !accountDialog.open) {
        renderAccountListGrid();
        setBanner(accountDialogStatus, data.error || '请输入账户口令登录以编辑该坦克代码。', 'warning');
        openModalDialog(accountDialog);
        accountPinInput?.focus();
      }
      return;
    }

    const { state: nextState, slot } = openInspectedBotInGarage(
      garageState,
      data,
      STARTER_TEMPLATES,
      getLiveRoomBotNames()
    );
    garageState = nextState;
    saveGarage(localStorage, garageState);
    stopBenchmarkWorker();
    resetBattleReportState();
    hydrateEditorFromActiveSlot();
    scrollActiveSlotIntoView();
    restartSparring(false);
    scheduleHostGarageSync(true);

    if (data.editable) {
      const shortTag = formatBotShortId(data.bot.id);
      setBanner(
        uploadStatusEl,
        `已载入主机原车「${slot.name}」(${shortTag}) 的代码与涂装！修改后点击「覆盖更新线上坦克」即可直接更新原车。`,
        'success'
      );
    } else {
      setBanner(
        uploadStatusEl,
        `已只读检视并克隆「${data.bot.name}」至本地独立副本「${slot.name}」（自动去重防同名），可自由改写并部署上场。`,
        'warning'
      );
    }
  } catch (err) {
    setBanner(uploadStatusEl, `读取主机坦克代码异常：${err?.message || err}`, 'danger');
  }
}

/**
 * Boots the host account session on page load, automatically restoring saved tanks even when
 * the host's LAN IP changed (resulting in an empty browser `localStorage`).
 */
async function bootAccountAndInspectUrl() {
  const accounts = await refreshHostAccountsList();
  let savedId = '';
  let savedToken = '';
  let savedName = '';
  try {
    savedId = localStorage.getItem(STORAGE_KEYS.accountId) || '';
    savedToken = localStorage.getItem(STORAGE_KEYS.accountToken) || '';
    savedName = localStorage.getItem(STORAGE_KEYS.accountName) || '';
  } catch {
    // Ignore storage read errors.
  }

  if (savedId) {
    try {
      const qs = new URLSearchParams({ accountId: savedId });
      if (savedToken) qs.set('sessionToken', savedToken);
      const res = await fetch(`/api/accounts/garage?${qs.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok && data.account) {
        sessionExpiredUsername = '';
        if (Array.isArray(data.accounts)) {
          hostAccountsCatalog = data.accounts;
        }
        persistAccountSession({
          accountId: data.account.accountId,
          username: data.account.username,
          hasPin: Boolean(data.account.hasPin),
          sessionToken: data.sessionToken || savedToken,
        });
        const hostSlots = data.account.slots;
        if (Array.isArray(hostSlots) && hostSlots.length > 0) {
          garageState = hydrateGarageFromAccount(data.account, STARTER_TEMPLATES, garageState);
          saveGarage(localStorage, garageState);
          hydrateEditorFromActiveSlot();
          restartSparring(false);
        }
        renderAccountListGrid();
      } else if (savedName && accounts.some((a) => a.accountId === savedId && !a.hasPin)) {
        await signInHostAccount({ username: savedName, silent: true });
      } else if (res.status === 401 && savedName) {
        sessionExpiredUsername = savedName;
        renderAccountHeader();
        setBanner(
          uploadStatusEl,
          `主机账户「${savedName}」需要重新验证口令。点击顶部「重新登录: ${savedName}」输入口令即可直接看到该账户的全部坦克并恢复同步。`,
          'warning'
        );
      }
    } catch {
      renderAccountHeader('offline');
    }
  } else if (Array.isArray(accounts) && accounts.length > 0) {
    // Fresh browser origin (common after LAN IP change!): auto-restore when a single keyless account exists.
    const keylessAccounts = accounts.filter((a) => !a.hasPin);
    if (accounts.length === 1 && keylessAccounts.length === 1) {
      await signInHostAccount({ username: keylessAccounts[0].username, silent: true });
    } else {
      renderAccountHeader();
      setBanner(
        uploadStatusEl,
        `检测到主机已存档 ${accounts.length} 个账户（换 IP 不丢数据）。点击顶部「恢复主机账户」即可一键找回你的坦克！`,
        'warning'
      );
    }
  }

  // Handle direct deep-link `/?editBot=<botId>` clicked from `/arena`
  try {
    const params = new URLSearchParams(window.location.search);
    const editBotId = params.get('editBot');
    if (editBotId) {
      await inspectAndLoadRemoteBot(editBotId);
      params.delete('editBot');
      const cleanUrl = params.toString()
        ? `${window.location.pathname}?${params.toString()}`
        : window.location.pathname;
      window.history?.replaceState?.(null, '', cleanUrl);
    }
  } catch {
    // Ignore history API restrictions.
  }
}

/**
 * Loads or migrates the multi-tank garage from `localStorage` and hydrates the editor.
 */
function bootGarage() {
  garageState = loadGarage(localStorage, STARTER_TEMPLATES);
  saveGarage(localStorage, garageState);
  hydrateEditorFromActiveSlot();
}

/**
 * Hydrates the 4 starter template buttons from `/shared/builtin-bots.js`.
 */
function initStarterTemplateButtons() {
  const buttons = starterTemplatesWrap.querySelectorAll('button[data-template-index]');
  buttons.forEach((btn) => {
    const idx = Number(btn.getAttribute('data-template-index'));
    const tpl = STARTER_TEMPLATES[idx];
    if (!tpl) {
      btn.hidden = true;
      return;
    }
    btn.textContent = tpl.label;
    btn.title = tpl.summary || tpl.label;
    btn.addEventListener('click', () => {
      stopBenchmarkWorker();
      resetBattleReportState();
      botCodeInput.value = tpl.code;
      botCodeInput.scrollTop = 0;
      botCodeInput.setSelectionRange?.(0, 0);
      syncCodeGutter();
      updateEditorCursorPos();
      syncDraftPreviewAndSave();
      setBanner(uploadStatusEl, `已将模板「${tpl.label}」载入当前槽位，并重启本地陪练。`, 'neutral');
      restartSparring(false);
    });
  });
}

/**
 * Reads selected sparring opponent radio value (`'1' | '2' | '3' | 'garage'`).
 *
 * @returns {string}
 */
function getSelectedOpponentValue() {
  for (const radio of opponentRadios) {
    if (radio.checked) {
      return radio.value;
    }
  }
  return '2';
}

/**
 * Reads selected maze scale preset (`compact` | `standard` | `spacious` | `colossal`)
 * for local sparring.
 *
 * @returns {'compact' | 'standard' | 'spacious' | 'colossal'}
 */
function getSelectedSparringScale() {
  for (const radio of scaleRadios) {
    if (radio.checked && VALID_SPARRING_SCALES.has(radio.value)) {
      return radio.value;
    }
  }
  return 'standard';
}

function getSelectedSparringMapStyle() {
  const val = sparringMapStyleSelect?.value || 'classic';
  return VALID_SPARRING_MAP_STYLES.has(val) ? val : 'classic';
}

function getSelectedSparringMapTheme() {
  const val = sparringMapThemeSelect?.value || 'auto';
  return VALID_SPARRING_MAP_THEMES.has(val) ? val : 'auto';
}

/**
 * Returns current view options passed to `tactical-renderer.js`.
 *
 * @returns {{ brainOverlay: boolean, nameOnly: boolean }}
 */
function getSparringViewOpts() {
  return {
    brainOverlay: Boolean(brainToggle?.checked),
    nameOnly: Boolean(sparringNameOnlyToggle?.checked),
  };
}

/**
 * Toggles maximized sparring layout (hiding `#lan-hub-card` and widening the battlefield).
 *
 * @param {boolean} maximized
 * @param {boolean} [persist=true]
 */
function setSparringMaximized(maximized, persist = true) {
  const isMax = Boolean(maximized);
  document.body.classList.toggle('sparring-maximized', isMax);
  if (expandSparringBtn) {
    expandSparringBtn.setAttribute('aria-expanded', String(isMax));
    setDirtyText(expandSparringBtn, isMax ? '还原布局' : '放大战场');
  }
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEYS.sparringMaximized, isMax ? '1' : '0');
    } catch {
      // Ignore quota/storage errors in restricted contexts.
    }
  }
}

/**
 * Restores persisted sparring preferences (`nameOnly`, `sparringScale`, `sparringMapStyle`, `sparringMapTheme`, `sparringMaximized`).
 */
function restoreSparringPreferences() {
  let savedNameOnly = null;
  let savedScale = null;
  let savedMapStyle = null;
  let savedMapTheme = null;
  let savedMaximized = null;
  try {
    savedNameOnly = localStorage.getItem(STORAGE_KEYS.nameOnly);
    savedScale = localStorage.getItem(STORAGE_KEYS.sparringScale);
    savedMapStyle = localStorage.getItem(STORAGE_KEYS.sparringMapStyle);
    savedMapTheme = localStorage.getItem(STORAGE_KEYS.sparringMapTheme);
    savedMaximized = localStorage.getItem(STORAGE_KEYS.sparringMaximized);
  } catch {
    // Ignore storage access errors.
  }

  if (sparringNameOnlyToggle) {
    sparringNameOnlyToggle.checked = savedNameOnly === '1';
  }

  if (savedScale && VALID_SPARRING_SCALES.has(savedScale)) {
    for (const radio of scaleRadios) {
      radio.checked = radio.value === savedScale;
    }
  }

  if (sparringMapStyleSelect && savedMapStyle && VALID_SPARRING_MAP_STYLES.has(savedMapStyle)) {
    sparringMapStyleSelect.value = savedMapStyle;
  }

  if (sparringMapThemeSelect && savedMapTheme) {
    const migratedTheme = LEGACY_MAP_THEME_MIGRATION[savedMapTheme] || savedMapTheme;
    if (VALID_SPARRING_MAP_THEMES.has(migratedTheme)) {
      sparringMapThemeSelect.value = migratedTheme;
    }
  }

  setSparringMaximized(savedMaximized === '1', false);
}

function clearWatchdog() {
  if (watchdogTimerId !== null) {
    clearTimeout(watchdogTimerId);
    watchdogTimerId = null;
  }
}

function setSparringStatus(label, toneClass) {
  setDirtyText(sparringStatusBadge, label);
  const nextClass = `badge ${toneClass}`;
  if (sparringStatusBadge.className !== nextClass) {
    sparringStatusBadge.className = nextClass;
  }
}

function showSparringError(message) {
  if (!message) {
    sparringErrorBanner.hidden = true;
    setDirtyText(sparringErrorBanner, '');
    return;
  }
  sparringErrorBanner.hidden = false;
  setDirtyText(sparringErrorBanner, message);
}

function isAutoPaused() {
  return isDocumentHidden || isStageContentSkipped;
}

function stopRafLoop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  lastFrameTime = 0;
  tickAccumulatorMs = 0;
}

/**
 * Coordinates manual pause, document visibility, and `content-visibility` skipped state
 * so background tabs or off-screen sparring stages consume zero CPU/GPU cycles.
 */
function syncSparringLoopState() {
  if (sparringHaltedByWatchdog || sparringFinished || !sparringWorker) {
    stopRafLoop();
    return;
  }

  if (manualPaused) {
    stopRafLoop();
    setDirtyText(toggleSparringBtn, '继续');
    setSparringStatus('已暂停', 'badge-muted');
    return;
  }

  if (isAutoPaused()) {
    stopRafLoop();
    setDirtyText(toggleSparringBtn, '暂停');
    setSparringStatus('后台休眠', 'badge-muted');
    return;
  }

  setDirtyText(toggleSparringBtn, '暂停');
  if (!hasRuntimeWarning) {
    setSparringStatus('沙盒运行中', 'badge-success');
  }
  if (rafId === null) {
    lastFrameTime = 0;
    tickAccumulatorMs = 0;
    rafId = requestAnimationFrame(animationLoop);
  }
}

function updateMeterDirty() {
  const metrics = renderer.getMetrics?.();
  const fpsVal = Math.round(metrics?.fps || 0);
  const nextText = `${fpsVal} FPS · ${smoothedTickMs.toFixed(2)} ms/tick (峰值 ${peakTickMs.toFixed(2)} ms)`;
  setDirtyText(tickMsMeter, nextText);
}

function updateSparringTelemetry(frameMsg) {
  const snap = frameMsg?.snapshot;
  if (!snap) return;
  const tanks = snap.tanks || [];
  const activeSlotId = garageState?.activeSlotId || '';
  let aliveCount = 0;
  let myTank = null;
  const oppNames = [];
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i];
    if (t.alive !== false) aliveCount += 1;
    if (t.id === 'draft-player' || (activeSparringMode === 'garage_brawl' && t.id === activeSlotId)) {
      myTank = t;
    } else {
      oppNames.push(t.name);
    }
  }
  const sec = Math.max(0, Number(snap.timeRemaining ?? 0)).toFixed(1);
  const myAmmo = myTank ? `${myTank.ammo ?? '-'}/${myTank.maxAmmo ?? 5}` : '-';

  if (activeSparringMode === 'garage_brawl') {
    const autoFillSuffix = sparringAutoFilledBuiltin
      ? ' · 车库仅1辆，已自动补位1台内置助教'
      : '';
    const nextText = `车库内战 · 剩余 ${sec}s · 存活 ${aliveCount}/${tanks.length} · 弹药 ${myAmmo}${autoFillSuffix}`;
    setDirtyText(sparringTelemetry, nextText);
  } else {
    const nextText = `剩余 ${sec}s · 存活 ${aliveCount}/${tanks.length} · 弹药 ${myAmmo} · 陪练 ${oppNames.join('·') || `${BUILTIN_BOTS.length}内置池`}`;
    setDirtyText(sparringTelemetry, nextText);
  }
}

/**
 * Terminates any active dedicated benchmark worker and clears its overall timeout guard.
 */
function stopBenchmarkWorker() {
  if (benchmarkTimeoutId !== null) {
    clearTimeout(benchmarkTimeoutId);
    benchmarkTimeoutId = null;
  }
  if (benchmarkWorker) {
    benchmarkWorker.terminate();
    benchmarkWorker = null;
  }
  if (runBenchmarkBtn) {
    runBenchmarkBtn.disabled = false;
    setDirtyText(runBenchmarkBtn, '基准测试 8 局');
  }
}

/**
 * Resets cached single-bout/benchmark battle report state when switching bots or starting fresh runs.
 */
function resetBattleReportState() {
  lastBoutContext = null;
  lastBenchmarkSummary = null;
  currentReport = null;
  if (openBattleReportBtn) {
    openBattleReportBtn.hidden = true;
  }
  if (benchmarkSummaryPanel) {
    benchmarkSummaryPanel.hidden = true;
    benchmarkSummaryPanel.replaceChildren();
  }
  if (benchmarkProgress) {
    benchmarkProgress.value = 0;
  }
  setDirtyText(benchmarkProgressText, '尚未运行（8 局对抗内置助教）');
}

function createReportMetricChip(label, valueText) {
  const chip = document.createElement('div');
  chip.className = 'report-metric-chip';

  const labelEl = document.createElement('span');
  labelEl.className = 'report-metric-label';
  labelEl.textContent = label;

  const valEl = document.createElement('span');
  valEl.className = 'report-metric-value mono-num';
  valEl.textContent = valueText;

  chip.append(labelEl, valEl);
  return chip;
}

function formatDeathCauseBanner(deathCause) {
  if (!deathCause) {
    return { text: '✓ 本局状态：幸存至结束（未阵亡）', tone: 'success' };
  }
  const causeLabelMap = {
    bullet: '炮弹命中',
    laser: '蓄力激光',
    breacher: '破甲高爆',
    shockwave: '斥力反杀',
    sudden_death: '绝杀电网',
  };
  const causeLabel = causeLabelMap[deathCause.cause] || String(deathCause.cause || '未知');
  const killerLabel = deathCause.selfKill
    ? '自己（误伤/自尽）'
    : deathCause.killerName || deathCause.killerId || '环境';
  const rawWeapon = String(deathCause.weapon || 'NORMAL');
  const weaponLabel = WEAPON_LABELS[rawWeapon] || rawWeapon;
  const bounces = Number(deathCause.bounces ?? 0);
  const tick = Number(deathCause.tick ?? 0);
  return {
    text: `✕ 阵亡原因：${causeLabel} · 来源 ${killerLabel} · 武器 ${weaponLabel} · 反弹 ${bounces} 跳 · 第 ${tick} 帧`,
    tone: 'danger',
  };
}

/**
 * Populates `#battle-report-dialog` using safe DOM APIs from a `buildBattleReport()` payload.
 *
 * @param {ReturnType<typeof buildBattleReport> | null} report
 */
function renderBattleReportDialog(report) {
  if (!report) return;

  const outcomeConfig = {
    win: { label: '✓ 胜出', className: 'badge badge-success' },
    loss: { label: '✕ 落败', className: 'badge badge-danger' },
    draw: { label: '≈ 平局', className: 'badge badge-warning' },
  };
  const oc = outcomeConfig[report.outcome] || outcomeConfig.draw;
  setDirtyText(battleReportOutcomeBadge, oc.label);
  if (battleReportOutcomeBadge.className !== oc.className) {
    battleReportOutcomeBadge.className = oc.className;
  }
  setDirtyText(battleReportHeadline, report.headline || '战报分析就绪');

  const m = report.metrics || {};
  const metricFrag = document.createDocumentFragment();
  metricFrag.append(
    createReportMetricChip('最终名次', `第 ${m.placement ?? '-'} 名`),
    createReportMetricChip('击杀 / 阵亡 / 自杀', `${m.kills ?? 0} / ${m.deaths ?? 0} / ${m.selfKills ?? 0}`),
    createReportMetricChip('命中率', `${(Number(m.accuracy ?? 0) * 100).toFixed(1)}%`),
    createReportMetricChip('存活时长', `${Number(m.survivalSec ?? 0).toFixed(2)} s`),
    createReportMetricChip('卡墙时长', `${Number(m.wallStuckSec ?? 0).toFixed(2)} s`),
    createReportMetricChip('移动总距离', `${Number(m.distanceTraveled ?? 0).toFixed(1)} px`),
    createReportMetricChip('空耗子弹', `${m.shotsExpired ?? 0} 发`),
    createReportMetricChip(
      '决策耗时 (均/峰)',
      `${Number(m.avgDecisionMs ?? 0).toFixed(3)} / ${Number(m.maxDecisionMs ?? 0).toFixed(3)} ms`
    ),
    createReportMetricChip('超预算 / 运行异常', `${m.overBudgetCount ?? 0} / ${m.errors ?? 0}`)
  );
  battleReportMetrics.replaceChildren(metricFrag);

  const deathBanner = formatDeathCauseBanner(report.deathCause);
  setBanner(battleReportDeathCause, deathBanner.text, deathBanner.tone);

  const severityMeta = {
    critical: { label: '⛔ 严重', badgeClass: 'badge badge-danger' },
    warn: { label: '⚠ 警告', badgeClass: 'badge badge-warning' },
    info: { label: 'ℹ 提示', badgeClass: 'badge badge-accent' },
  };
  const insightsFrag = document.createDocumentFragment();
  const insights = Array.isArray(report.insights) ? report.insights : [];
  if (insights.length === 0) {
    const cleanCard = document.createElement('div');
    cleanCard.className = 'report-insight-item';
    cleanCard.dataset.severity = 'info';
    const msgEl = document.createElement('p');
    msgEl.className = 'report-insight-msg';
    msgEl.textContent = '✓ 未检测到明显短板，当前策略表现稳健！';
    const tipEl = document.createElement('p');
    tipEl.className = 'report-insight-suggestion';
    tipEl.textContent = '可进一步运行下方 8 局基准测试，验证对全部内置助教的稳定胜率。';
    cleanCard.append(msgEl, tipEl);
    insightsFrag.appendChild(cleanCard);
  } else {
    for (const item of insights) {
      const card = document.createElement('div');
      card.className = 'report-insight-item';
      card.dataset.severity = item.severity || 'info';

      const head = document.createElement('div');
      head.className = 'report-insight-head';

      const sev = severityMeta[item.severity] || severityMeta.info;
      const sevBadge = document.createElement('span');
      sevBadge.className = sev.badgeClass;
      sevBadge.textContent = sev.label;

      const codeBadge = document.createElement('code');
      codeBadge.className = 'mono-num';
      codeBadge.textContent = item.code || '';

      head.append(sevBadge, codeBadge);

      const msgEl = document.createElement('p');
      msgEl.className = 'report-insight-msg';
      msgEl.textContent = item.message || '';

      const sugEl = document.createElement('p');
      sugEl.className = 'report-insight-suggestion';
      sugEl.textContent = `建议：${item.suggestion || ''}`;

      card.append(head, msgEl, sugEl);
      insightsFrag.appendChild(card);
    }
  }
  battleReportInsights.replaceChildren(insightsFrag);

  const perbotFrag = document.createDocumentFragment();
  const perBot = Array.isArray(report.perBot) ? report.perBot : [];
  if (perBot.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'muted-text';
    emptyEl.textContent = '暂无全场对局对比数据';
    perbotFrag.appendChild(emptyEl);
  } else {
    for (const bot of perBot) {
      const row = document.createElement('div');
      row.className = 'report-perbot-row';
      row.dataset.focus = bot.id === report.focusBotId ? 'true' : 'false';

      const left = document.createElement('span');
      left.textContent = `#${bot.placement} ${bot.name}${bot.id === report.focusBotId ? ' (当前)' : ''}`;

      const right = document.createElement('span');
      right.className = 'mono-num muted-text';
      right.textContent = `${bot.kills} 杀 · ${bot.deaths} 死 · 命中 ${(Number(bot.accuracy ?? 0) * 100).toFixed(1)}%`;

      row.append(left, right);
      perbotFrag.appendChild(row);
    }
  }
  battleReportPerbot.replaceChildren(perbotFrag);

  if (report.benchmark) {
    const b = report.benchmark;
    const benchFrag = document.createDocumentFragment();
    benchFrag.append(
      createReportMetricChip('综合评分', `${Number(b.score ?? 0).toFixed(1)} / 100`),
      createReportMetricChip(
        '胜率 (胜/平/局)',
        `${(Number(b.winRate ?? 0) * 100).toFixed(1)}% (${b.wins}/${b.draws}/${b.rounds})`
      ),
      createReportMetricChip('平均名次', `第 ${Number(b.avgPlacement ?? 0).toFixed(2)} 名`),
      createReportMetricChip('累计击杀/阵亡/自杀', `${b.kills ?? 0} / ${b.deaths ?? 0} / ${b.selfKills ?? 0}`),
      createReportMetricChip('总命中率', `${(Number(b.accuracy ?? 0) * 100).toFixed(1)}%`),
      createReportMetricChip('平均存活', `${Number(b.avgSurvivalSec ?? 0).toFixed(2)} s`),
      createReportMetricChip(
        '决策耗时 (均/峰)',
        `${Number(b.avgDecisionMs ?? 0).toFixed(3)} / ${Number(b.maxDecisionMs ?? 0).toFixed(3)} ms`
      ),
      createReportMetricChip('基准报错数', `${b.errors ?? 0}`)
    );
    benchmarkSummaryPanel.replaceChildren(benchFrag);
    benchmarkSummaryPanel.hidden = false;
  } else {
    benchmarkSummaryPanel.hidden = true;
    benchmarkSummaryPanel.replaceChildren();
  }
}

/**
 * Hydrates `#api-dialog-body` dynamically from `/shared/bot-api-spec.js` using safe DOM APIs.
 */
function renderApiDialogBody() {
  if (!apiDialogBody) return;

  const frag = document.createDocumentFragment();

  // 1. Entrypoint signature & debugDraw
  const entrySec = document.createElement('section');
  entrySec.className = 'api-spec-section';
  const entryTitle = document.createElement('h3');
  entryTitle.className = 'api-spec-heading';
  entryTitle.textContent = '1. 主入口函数签名与返回值 (onTick) & 透视图元 (debugDraw)';
  const entryPre = document.createElement('pre');
  const entryCode = document.createElement('code');
  entryCode.textContent = [
    'function onTick(state, memory, utils) {',
    '  return {',
    '    throttle: 1,     // [-1, 1] 车体前进/倒车油门',
    '    turn: 0,         // [-1, 1] 车体转向角速度',
    '    turretTurn: 0,   // 可选 [-1, 1] 独立炮塔旋转（陀螺稳定；省略则兼容旧脚本跟随车体）',
    '    aimAngle: 0,     // 可选 世界坐标目标炮口角（弧度，优先级高于 turretTurn）',
    '    shoot: false,    // true 沿炮塔朝向发射（受 maxAmmo 与冷却约束）',
    "    taunt: '',       // 可选，最长 14 字符垃圾话气泡（120 tick 冷却）",
    '    debugDraw: [     // 可选，最多 6 个脑回路透视图元',
    "      { type: 'line', x1: state.me.x, y1: state.me.y, x2: 100, y2: 100, color: '#235789' },",
    "      { type: 'circle', x: 100, y: 100, r: 8, color: '#c93424' }",
    '    ]',
    '  };',
    '}',
  ].join('\n');
  entryPre.appendChild(entryCode);
  entrySec.append(entryTitle, entryPre);
  frag.appendChild(entrySec);

  // 2. STATE_SCHEMA
  const stateSec = document.createElement('section');
  stateSec.className = 'api-spec-section';
  const stateTitle = document.createElement('h3');
  stateTitle.className = 'api-spec-heading';
  stateTitle.textContent = `2. 决策输入 state 结构（共 ${STATE_SCHEMA.length} 项）`;
  const stateList = document.createElement('div');
  stateList.className = 'api-spec-list';
  for (const field of STATE_SCHEMA) {
    const item = document.createElement('div');
    item.className = 'api-spec-item';

    const head = document.createElement('div');
    head.className = 'api-spec-item-head';
    const pathEl = document.createElement('code');
    pathEl.className = 'api-spec-sig';
    pathEl.textContent = field.path || '';
    const typeEl = document.createElement('span');
    typeEl.className = 'muted-text mono-num';
    typeEl.textContent = field.type || '';
    head.append(pathEl, typeEl);

    if (field.since === 2 || field.since === '2' || field.since === 'v2') {
      const v2Tag = document.createElement('span');
      v2Tag.className = 'badge badge-accent';
      v2Tag.textContent = 'v2 新增';
      head.appendChild(v2Tag);
    }

    const descEl = document.createElement('p');
    descEl.className = 'api-spec-desc';
    descEl.textContent = field.desc || '';

    item.append(head, descEl);
    stateList.appendChild(item);
  }
  stateSec.append(stateTitle, stateList);
  frag.appendChild(stateSec);

  // 3. UTILS_SPEC
  const utilsSec = document.createElement('section');
  utilsSec.className = 'api-spec-section';
  const utilsTitle = document.createElement('h3');
  utilsTitle.className = 'api-spec-heading';
  utilsTitle.textContent = `3. 内置几何与战术工具 utils（共 ${UTILS_SPEC.length} 个方法/常量）`;
  const utilsList = document.createElement('div');
  utilsList.className = 'api-spec-list';
  for (const util of UTILS_SPEC) {
    const item = document.createElement('div');
    item.className = 'api-spec-item';

    const head = document.createElement('div');
    head.className = 'api-spec-item-head';
    const sigStr = String(util.signature || '');
    const sigPrefix = sigStr.includes(util.name) ? sigStr : `utils.${util.name}${sigStr}`;
    const sigEl = document.createElement('code');
    sigEl.className = 'api-spec-sig';
    sigEl.textContent = util.returns ? `${sigPrefix} → ${util.returns}` : sigPrefix;
    head.appendChild(sigEl);

    if (util.since === 2 || util.since === '2' || util.since === 'v2') {
      const v2Tag = document.createElement('span');
      v2Tag.className = 'badge badge-accent';
      v2Tag.textContent = 'v2 新增';
      head.appendChild(v2Tag);
    }

    const descEl = document.createElement('p');
    descEl.className = 'api-spec-desc';
    descEl.textContent = util.desc || '';

    item.append(head, descEl);
    utilsList.appendChild(item);
  }
  utilsSec.append(utilsTitle, utilsList);
  frag.appendChild(utilsSec);

  // 4. RULES_DOC
  const rulesEntries = Object.entries(RULES_DOC || {});
  const rulesSec = document.createElement('section');
  rulesSec.className = 'api-spec-section';
  const rulesTitle = document.createElement('h3');
  rulesTitle.className = 'api-spec-heading';
  rulesTitle.textContent = `4. 冻结对战规则常量 state.rules（共 ${rulesEntries.length} 项）`;
  const rulesList = document.createElement('div');
  rulesList.className = 'api-spec-list';
  for (const [key, meta] of rulesEntries) {
    const item = document.createElement('div');
    item.className = 'api-spec-item';

    const head = document.createElement('div');
    head.className = 'api-spec-item-head';
    const keyEl = document.createElement('code');
    keyEl.className = 'api-spec-sig';
    keyEl.textContent = `state.rules.${key}`;
    head.appendChild(keyEl);

    const unitText = meta?.unit && meta.unit !== '–' && meta.unit !== '-' ? meta.unit : '';
    if (unitText) {
      const unitBadge = document.createElement('span');
      unitBadge.className = 'badge';
      unitBadge.textContent = unitText;
      head.appendChild(unitBadge);
    }

    const descEl = document.createElement('p');
    descEl.className = 'api-spec-desc';
    descEl.textContent = meta?.desc || '';

    item.append(head, descEl);
    rulesList.appendChild(item);
  }
  rulesSec.append(rulesTitle, rulesList);
  frag.appendChild(rulesSec);

  apiDialogBody.replaceChildren(frag);
}

/**
 * Spawns a separate dedicated Web Worker for 8-seed deterministic benchmarking
 * without interrupting the live sparring loop, guarded by a 60s overall timeout.
 */
function startBenchmarkRun() {
  syncDraftPreviewAndSave();
  stopBenchmarkWorker();

  benchmarkSeq += 1;
  const activeSeq = benchmarkSeq;
  const focusBotId =
    activeSparringMode === 'garage_brawl'
      ? (garageState?.activeSlotId || 'draft-player')
      : 'draft-player';
  const draftName = (botNameInput.value || '').trim() || '我的小蛐蛐';

  runBenchmarkBtn.disabled = true;
  setDirtyText(runBenchmarkBtn, '基准测试运行中...');
  benchmarkProgress.removeAttribute('value');
  setDirtyText(benchmarkProgressText, `正在启动 ${BENCHMARK_SEEDS_COUNT} 局基准测试...`);

  const worker = new Worker('/local-sandbox-worker.js', { type: 'module' });
  benchmarkWorker = worker;

  benchmarkTimeoutId = setTimeout(() => {
    if (benchmarkWorker !== worker) return;
    stopBenchmarkWorker();
    benchmarkProgress.value = 0;
    setDirtyText(benchmarkProgressText, '基准测试超时（>60s），已强制终止测试工作线程。');
  }, BENCHMARK_TIMEOUT_MS);

  worker.onmessage = (event) => {
    if (benchmarkWorker !== worker) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || (msg.seq !== undefined && msg.seq !== activeSeq)) {
      return;
    }

    if (msg.type === 'benchmark_progress') {
      const total = Math.max(1, Number(msg.total) || BENCHMARK_SEEDS_COUNT);
      const done = Math.max(0, Math.min(total, Number(msg.done) || 0));
      benchmarkProgress.value = Math.round((done / total) * 100);
      setDirtyText(benchmarkProgressText, `已完成 ${done} / ${total} 局`);
      return;
    }

    if (msg.type === 'benchmark_done') {
      stopBenchmarkWorker();
      benchmarkProgress.value = 100;
      const summary = msg.summary || null;
      lastBenchmarkSummary = summary;

      const reportInput = lastBoutContext?.result
        ? lastBoutContext
        : {
            result: {
              winnerId: summary && summary.wins > 0 ? focusBotId : 'builtin-geometry',
              isDraw: false,
              statsByBot: {
                [focusBotId]: {
                  botId: focusBotId,
                  name: draftName,
                  alive: (summary?.wins ?? 0) > 0,
                  kills: summary?.kills ?? 0,
                  deaths: summary?.deaths ?? 0,
                  selfKills: summary?.selfKills ?? 0,
                  shotsFired: summary?.shotsFired ?? 0,
                  shotsHit: summary?.shotsHit ?? 0,
                  hitsLanded: summary?.shotsHit ?? 0,
                  survivalTicks: Math.round((summary?.avgSurvivalSec ?? 0) * TARGET_TPS),
                  wallStuckTicks: 0,
                  distanceTraveled: 0,
                  shotsExpired: 0,
                  placement: Math.max(1, Math.round(summary?.avgPlacement ?? 1)),
                  deathCause: msg.rounds?.[0]?.deathCause || null,
                },
              },
            },
            botTelemetry: {
              [focusBotId]: {
                decisions: 1,
                totalDecisionMs: summary?.avgDecisionMs ?? 0,
                maxDecisionMs: summary?.maxDecisionMs ?? 0,
                overBudgetCount: 0,
                errors: summary?.errors ?? 0,
              },
            },
            rules: lastRoomSettings || undefined,
            focusBotId,
          };

      currentReport = buildBattleReport({
        ...reportInput,
        benchmark: summary,
      });
      renderBattleReportDialog(currentReport);
      openBattleReportBtn.hidden = false;
      setDirtyText(
        benchmarkProgressText,
        `基准测试完成（${summary?.rounds ?? BENCHMARK_SEEDS_COUNT} 局）· 胜率 ${((Number(summary?.winRate ?? 0)) * 100).toFixed(1)}% · 评分 ${Number(summary?.score ?? 0).toFixed(1)}/100`
      );
      return;
    }

    if (msg.type === 'benchmark_error') {
      stopBenchmarkWorker();
      benchmarkProgress.value = 0;
      setDirtyText(benchmarkProgressText, `基准测试失败：${msg.error || '脚本编译或执行错误'}`);
    }
  };

  worker.onerror = (err) => {
    if (benchmarkWorker !== worker) return;
    stopBenchmarkWorker();
    benchmarkProgress.value = 0;
    setDirtyText(benchmarkProgressText, `基准测试工作线程异常：${err?.message || '请检查脚本语法'}`);
  };

  const benchAppearance = getActiveAppearanceFields();
  worker.postMessage({
    type: 'benchmark',
    seq: activeSeq,
    draftBot: {
      id: focusBotId,
      name: draftName,
      author: (botAuthorInput.value || '').trim() || '工坊车手',
      color: benchAppearance.color,
      accentColor: benchAppearance.accentColor,
      chassisStyle: benchAppearance.chassisStyle,
      treadStyle: benchAppearance.treadStyle,
      barrelColor: benchAppearance.barrelColor,
      bulletColor: benchAppearance.bulletColor,
      treadColor: benchAppearance.treadColor,
      code: botCodeInput.value || '',
    },
    seeds: BENCHMARK_SEEDS_COUNT,
    mazeScale: getSelectedSparringScale(),
    opponents: 'builtin',
  });
}

/**
 * Terminates any active sparring worker and boots a clean instance with current draft or garage lineup.
 *
 * @param {boolean} [newMaze=false]
 */
function restartSparring(newMaze = false) {
  if (appearanceRestartTimer !== null) {
    clearTimeout(appearanceRestartTimer);
    appearanceRestartTimer = null;
  }
  syncDraftPreviewAndSave();

  clearWatchdog();
  stopRafLoop();
  awaitingWorkerReply = false;
  sparringHaltedByWatchdog = false;
  sparringFinished = false;
  manualPaused = false;
  hasRuntimeWarning = false;
  sparringAutoFilledBuiltin = false;
  smoothedTickMs = 0;
  peakTickMs = 0;
  lastFrameMsg = null;
  lastBoutContext = null;
  if (!benchmarkWorker && !lastBenchmarkSummary) {
    currentReport = null;
    if (openBattleReportBtn) {
      openBattleReportBtn.hidden = true;
    }
  }

  if (newMaze) {
    sparringSeed = Math.floor(Math.random() * 1_000_000) + 1;
  }

  if (sparringWorker) {
    sparringWorker.terminate();
    sparringWorker = null;
  }

  renderer.resetFx?.();
  showSparringError('');
  setDirtyText(toggleSparringBtn, '暂停');
  setSparringStatus(isAutoPaused() ? '后台休眠' : '沙盒运行中', isAutoPaused() ? 'badge-muted' : 'badge-success');

  sparringWorker = new Worker('/local-sandbox-worker.js', { type: 'module' });
  const activeWorker = sparringWorker;

  activeWorker.onmessage = (event) => {
    if (activeWorker !== sparringWorker) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'compile_error') {
      clearWatchdog();
      stopRafLoop();
      awaitingWorkerReply = false;
      sparringFinished = true;
      setDirtyText(toggleSparringBtn, '重开');
      setSparringStatus('编译失败', 'badge-danger');
      showSparringError(`脚本编译错误：${msg.error}`);
      return;
    }

    if (msg.type === 'ready') {
      lastFrameMsg = msg;
      sparringAutoFilledBuiltin = Boolean(msg.autoFilledBuiltin);
      if (msg.snapshot?.map) {
        renderer.setMap(msg.snapshot.map);
      }
      renderer.pushSnapshot(msg.snapshot, { immediate: true, debugDraws: msg.debugDraws });
      renderer.renderFrame(performance.now(), getSparringViewOpts());
      updateSparringTelemetry(msg);
      updateMeterDirty();
      syncSparringLoopState();
      return;
    }

    if (msg.type === 'frame') {
      clearWatchdog();
      awaitingWorkerReply = false;
      lastFrameMsg = msg;
      renderer.pushSnapshot(msg.snapshot, {
        intervalMs: (msg.stepsExecuted || 1) * FIXED_DT_MS,
        debugDraws: msg.debugDraws,
      });

      if (typeof msg.elapsedMs === 'number') {
        smoothedTickMs = smoothedTickMs === 0 ? msg.elapsedMs : smoothedTickMs * 0.8 + msg.elapsedMs * 0.2;
        if (msg.elapsedMs > peakTickMs) {
          peakTickMs = msg.elapsedMs;
        }
      }

      if (msg.draftError) {
        hasRuntimeWarning = true;
        setSparringStatus('运行时异常', 'badge-warning');
        showSparringError(`onTick 运行时报错（已自动兜底）：${msg.draftError}`);
      }

      if (msg.finished) {
        sparringFinished = true;
        stopRafLoop();
        setDirtyText(toggleSparringBtn, '重开');
        const winnerText = msg.result?.isDraw
          ? '本局平局收场！点击「重开」继续测试。'
          : `本局结束：${msg.result?.winnerName || '未知'} 获胜！`;
        setSparringStatus('本局已结束', 'badge-accent');
        setDirtyText(sparringTelemetry, winnerText);
        updateMeterDirty();
        renderer.renderFrame(performance.now(), getSparringViewOpts());

        if (msg.result) {
          const focusBotId =
            activeSparringMode === 'garage_brawl'
              ? (garageState?.activeSlotId || 'draft-player')
              : 'draft-player';
          lastBoutContext = {
            result: msg.result,
            botTelemetry: msg.botTelemetry || {},
            rules: msg.rules || lastRoomSettings || undefined,
            focusBotId,
          };
          currentReport = buildBattleReport({
            ...lastBoutContext,
            benchmark: lastBenchmarkSummary,
          });
          renderBattleReportDialog(currentReport);
          openBattleReportBtn.hidden = false;
        }
      }
      return;
    }

    if (msg.type === 'step_error') {
      clearWatchdog();
      stopRafLoop();
      awaitingWorkerReply = false;
      sparringFinished = true;
      setSparringStatus('沙盒异常', 'badge-danger');
      showSparringError(msg.error || '未知沙盒错误');
    }
  };

  activeWorker.onerror = (err) => {
    if (activeWorker !== sparringWorker) return;
    clearWatchdog();
    stopRafLoop();
    awaitingWorkerReply = false;
    sparringFinished = true;
    setSparringStatus('Worker 异常', 'badge-danger');
    showSparringError(`本地沙盒加载或执行异常：${err?.message || '请检查语法'}`);
  };

  sparringSeq += 1;
  const selectedOpp = getSelectedOpponentValue();
  const mazeScale = getSelectedSparringScale();
  const mapStyle = getSelectedSparringMapStyle();
  const mapTheme = getSelectedSparringMapTheme();
  const activeAppearance = getActiveAppearanceFields();

  if (selectedOpp === 'garage' && garageState?.slots?.length > 0) {
    activeSparringMode = 'garage_brawl';
    activeWorker.postMessage({
      type: 'init',
      seq: sparringSeq,
      seed: sparringSeed,
      sparringMode: 'garage_brawl',
      garageBots: garageState.slots.map((s) => ({
        id: s.slotId,
        name: s.name,
        author: s.author,
        color: s.color,
        accentColor: s.accentColor,
        chassisStyle: normalizeChassisStyle(s.chassisStyle),
        treadStyle: normalizeTreadStyle(s.treadStyle),
        barrelColor: normalizeOptionalHexColor(s.barrelColor),
        bulletColor: normalizeOptionalHexColor(s.bulletColor),
        treadColor: normalizeOptionalHexColor(s.treadColor),
        introTaunt: s.introTaunt,
        killTaunt: s.killTaunt,
        code: s.code,
        isActiveDraft: s.slotId === garageState.activeSlotId,
      })),
      config: {
        mazeScale,
        mapStyle,
        mapTheme,
      },
    });
  } else {
    activeSparringMode = 'vs_builtin';
    activeWorker.postMessage({
      type: 'init',
      seq: sparringSeq,
      seed: sparringSeed,
      sparringMode: 'vs_builtin',
      opponentCount: Number(selectedOpp) || 2,
      config: {
        mazeScale,
        mapStyle,
        mapTheme,
      },
      draftBot: {
        name: botNameInput.value,
        author: botAuthorInput.value,
        color: activeAppearance.color,
        accentColor: activeAppearance.accentColor,
        chassisStyle: activeAppearance.chassisStyle,
        treadStyle: activeAppearance.treadStyle,
        barrelColor: activeAppearance.barrelColor,
        bulletColor: activeAppearance.bulletColor,
        treadColor: activeAppearance.treadColor,
        introTaunt: botIntroInput.value,
        killTaunt: botKillInput.value,
        code: botCodeInput.value,
      },
    });
  }
}

/**
 * Dispatches 1..3 simulation steps to the Web Worker guarded by an 80ms watchdog timer.
 *
 * @param {number} [steps=1]
 */
function dispatchWorkerStep(steps = 1) {
  if (
    !sparringWorker ||
    manualPaused ||
    isAutoPaused() ||
    awaitingWorkerReply ||
    sparringHaltedByWatchdog ||
    sparringFinished
  ) {
    return;
  }

  awaitingWorkerReply = true;
  sparringSeq += 1;
  const dispatchedSeq = sparringSeq;
  const activeWorker = sparringWorker;

  clearWatchdog();
  watchdogTimerId = setTimeout(() => {
    if (activeWorker !== sparringWorker || !awaitingWorkerReply) {
      return;
    }
    // Kill runaway worker immediately so infinite loops never stall the browser tab.
    activeWorker.terminate();
    if (activeWorker === sparringWorker) {
      sparringWorker = null;
    }
    awaitingWorkerReply = false;
    sparringHaltedByWatchdog = true;
    stopRafLoop();
    setDirtyText(toggleSparringBtn, '重开');
    setSparringStatus(`看门狗熔断 (>${WATCHDOG_TIMEOUT_MS}ms)`, 'badge-danger');
    showSparringError(
      `检测到本地沙盒单帧耗时超过 ${WATCHDOG_TIMEOUT_MS}ms（疑似死循环或死递归），已强制终止 Worker。请修正代码后点击「应用并重跑陪练」。`
    );
  }, WATCHDOG_TIMEOUT_MS);

  activeWorker.postMessage({ type: 'step', seq: dispatchedSeq, steps });
}

function animationLoop(now) {
  rafId = null;
  if (manualPaused || isAutoPaused() || sparringHaltedByWatchdog || sparringFinished || !sparringWorker) {
    return;
  }

  if (!lastFrameTime) {
    lastFrameTime = now;
  }
  const delta = Math.min(100, Math.max(0, now - lastFrameTime));
  lastFrameTime = now;

  if (!awaitingWorkerReply) {
    tickAccumulatorMs += delta;
    if (tickAccumulatorMs >= FIXED_DT_MS) {
      const steps = Math.min(3, Math.floor(tickAccumulatorMs / FIXED_DT_MS));
      tickAccumulatorMs -= steps * FIXED_DT_MS;
      if (tickAccumulatorMs > FIXED_DT_MS * 2) {
        tickAccumulatorMs = 0;
      }
      dispatchWorkerStep(steps);
    }
  }

  renderer.renderFrame(now, getSparringViewOpts());

  if (now - lastTelemetryUpdateMs >= TELEMETRY_INTERVAL_MS) {
    lastTelemetryUpdateMs = now;
    updateMeterDirty();
    if (lastFrameMsg && !sparringFinished) {
      updateSparringTelemetry(lastFrameMsg);
    }
  }

  rafId = requestAnimationFrame(animationLoop);
}

/**
 * Uploads or hot-updates a single garage slot to `/api/bots` using its independent credentials.
 *
 * @param {string} slotId
 * @param {{ refreshRoom?: boolean }} [options]
 * @returns {Promise<{ ok: boolean, name: string, status?: number, error?: string, queued?: boolean, data?: object }>}
 */
async function uploadSlotToServer(slotId, { refreshRoom = true, syncHost = true } = {}) {
  const slot = garageState?.slots?.find((s) => s.slotId === slotId);
  if (!slot) {
    return { ok: false, name: '未知槽位', error: '未找到目标车库槽位' };
  }

  const displayName = (slot.name || '').trim() || '我的小蛐蛐';
  const dupConflict = findDuplicateNameConflict(garageState, slot.slotId, displayName, lastRoomBots);
  if (dupConflict.conflict) {
    const scopeNote =
      dupConflict.scope === 'garage'
        ? `车库中已存在同名坦克「${dupConflict.conflictName}」`
        : `赛场中已存在同名坦克「${dupConflict.conflictName}」${dupConflict.conflictOwner ? `（作者：${dupConflict.conflictOwner}）` : ''}`;
    return {
      ok: false,
      name: displayName,
      status: 409,
      error: `${scopeNote}，禁止同名，请修改坦克名称后再上场。`,
    };
  }

  const preferredTeam =
    slot.slotId === garageState?.activeSlotId && botTeamSelect
      ? (botTeamSelect.value || null)
      : (slot.team || null);
  const payload = {
    slotId: slot.slotId,
    ...(slot.remoteBotId ? { botId: slot.remoteBotId } : {}),
    ...(slot.remoteBotId && slot.editToken ? { editToken: slot.editToken } : {}),
    ...(activeAccount?.accountId ? { accountId: activeAccount.accountId } : {}),
    ...(activeAccount?.sessionToken ? { sessionToken: activeAccount.sessionToken } : {}),
    ...(preferredTeam !== undefined ? { team: preferredTeam } : {}),
    name: displayName,
    author: (slot.author || '').trim() || activeAccount?.username || '工坊车手',
    color: slot.color || '#2f6f4e',
    accentColor: slot.accentColor || '#8fbc94',
    chassisStyle: normalizeChassisStyle(slot.chassisStyle),
    treadStyle: normalizeTreadStyle(slot.treadStyle),
    barrelColor: normalizeOptionalHexColor(slot.barrelColor),
    bulletColor: normalizeOptionalHexColor(slot.bulletColor),
    treadColor: normalizeOptionalHexColor(slot.treadColor),
    introTaunt: (slot.introTaunt || '').trim(),
    killTaunt: (slot.killTaunt || '').trim(),
    code: slot.code || '',
    enabled: slot.enabled !== false,
  };

  try {
    const res = await fetch('/api/bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        name: displayName,
        status: res.status,
        error: data.error || '请检查脚本语法或修改令牌',
      };
    }

    const assignedId = data.bot?.id || data.botId || data.id || slot.remoteBotId || null;
    const assignedToken = data.editToken || slot.editToken || null;
    const liveEnabled = data.bot?.enabled !== undefined ? Boolean(data.bot.enabled) : slot.enabled !== false;
    const assignedSignature =
      typeof data.deployedSignature === 'string' && data.deployedSignature
        ? data.deployedSignature
        : computeTankContentSignature({ ...payload, team: preferredTeam });

    garageState = updateSlot(garageState, slot.slotId, {
      remoteBotId: assignedId,
      editToken: assignedToken,
      deployedSignature: assignedSignature,
      enabled: liveEnabled,
    });
    saveGarage(localStorage, garageState);

    if (data.bot && assignedId) {
      roomMetaBySlotId[slot.slotId] = {
        id: assignedId,
        enabled: liveEnabled,
        score: Number(data.bot.score ?? 0),
        wins: Number(data.bot.wins ?? 0),
        kills: Number(data.bot.kills ?? 0),
        hasPendingCode: Boolean(data.hasPendingCode || data.bot.hasPendingCode || data.queuedForNextBout),
        overheated: Boolean(data.bot.overheated),
        avgTickMs: Number(data.bot.avgTickMs ?? 0),
      };
    }

    renderGarageStrip(false);
    updateFooterControls();
    if (syncHost) {
      scheduleHostGarageSync(true);
    }

    if (refreshRoom) {
      await fetchRoomSnapshot();
    }

    return {
      ok: true,
      name: displayName,
      botId: assignedId,
      updatedExisting: Boolean(data.updatedExisting),
      queued: Boolean(data.queuedForNextBout || data.hasPendingCode || data.bot?.hasPendingCode),
      data,
    };
  } catch (err) {
    return {
      ok: false,
      name: displayName,
      error: `网络请求失败：${err?.message || err}`,
    };
  }
}

/**
 * Submits or hot-updates ONLY the currently active garage slot to the LAN arena.
 */
async function submitActiveSlotToArena() {
  syncDraftPreviewAndSave();
  const active = getActiveSlot(garageState);
  if (!active) return;

  const wasDeployed = Boolean(active.remoteBotId);
  setBanner(
    uploadStatusEl,
    wasDeployed ? `正在校验并热更新「${active.name}」到局域网赛场...` : `正在校验并部署「${active.name}」到局域网赛场...`,
    'neutral'
  );

  const outcome = await uploadSlotToServer(active.slotId, { refreshRoom: true });
  if (!outcome.ok) {
    const statusSuffix = outcome.status ? ` (${outcome.status})` : '';
    setBanner(uploadStatusEl, `部署失败${statusSuffix}：${outcome.error}`, 'danger');
    if (outcome.status === 404 || outcome.status === 403 || outcome.status === 409) {
      fetchRoomSnapshot();
    }
    return;
  }

  const shortTag = outcome.botId ? ` (${formatBotShortId(outcome.botId)})` : '';
  if (outcome.queued) {
    setBanner(uploadStatusEl, `当前局激战中！「${outcome.name}」${shortTag} 的新代码已进入热更新队列，将在下一回合覆盖生效。`, 'warning');
  } else {
    setBanner(
      uploadStatusEl,
      wasDeployed || outcome.updatedExisting
        ? `覆盖更新成功！线上原车「${outcome.name}」${shortTag} 已刷新为最新版本（未新增同名车）。`
        : `首次部署成功！新坦克「${outcome.name}」${shortTag} 已上场就绪。`,
      'success'
    );
  }
}

/**
 * Clones the current editor state into a brand-new garage slot with a guaranteed unique name
 * and deploys it independently without ever overwriting the original slot or its remote LAN bot.
 */
async function deployEditorAsNewTank() {
  syncDraftPreviewAndSave();
  const active = getActiveSlot(garageState);
  if (!active) return;

  const { state: nextState, slot: clonedSlot } = cloneSlot(
    garageState,
    active.slotId,
    getLiveRoomBotNames()
  );
  garageState = nextState;
  saveGarage(localStorage, garageState);
  hydrateEditorFromActiveSlot();
  scrollActiveSlotIntoView();

  setBanner(uploadStatusEl, `已克隆为不重名新槽位「${clonedSlot.name}」，正在部署到局域网赛场...`, 'neutral');
  const outcome = await uploadSlotToServer(clonedSlot.slotId, { refreshRoom: true });
  if (!outcome.ok) {
    const statusSuffix = outcome.status ? ` (${outcome.status})` : '';
    setBanner(
      uploadStatusEl,
      `已创建本地槽位「${clonedSlot.name}」，但上场失败${statusSuffix}：${outcome.error}`,
      'danger'
    );
    return;
  }

  if (outcome.queued) {
    setBanner(uploadStatusEl, `已克隆为独立新车「${outcome.name}」并入列，将在下一回合自动上场。`, 'warning');
  } else {
    setBanner(uploadStatusEl, `已克隆为独立新车「${outcome.name}」并部署到局域网赛场！原车保持独立不变。`, 'success');
  }
}

/**
 * Deploys or hot-updates every slot in the local garage sequentially with independent IDs/tokens,
 * then flushes the updated garage once to the host disk cleanly.
 */
async function deployAllGarageSlots() {
  if (isBulkDeploying || !garageState?.slots?.length) return;
  syncDraftPreviewAndSave();
  isBulkDeploying = true;
  garageDeployAllBtn.disabled = true;

  const slotIds = garageState.slots.map((s) => s.slotId);
  const total = slotIds.length;
  let okCount = 0;
  let queuedCount = 0;
  const failedDetails = [];

  setBanner(uploadStatusEl, `正在批量部署/更新车库中 ${total} 辆坦克到局域网赛场...`, 'neutral');

  try {
    for (let i = 0; i < slotIds.length; i++) {
      const outcome = await uploadSlotToServer(slotIds[i], { refreshRoom: false, syncHost: false });
      if (outcome.ok) {
        okCount += 1;
        if (outcome.queued) {
          queuedCount += 1;
        }
      } else {
        failedDetails.push(`${outcome.name}（${outcome.error || '失败'}）`);
      }
    }

    await pushGarageToHost();
    await fetchRoomSnapshot();

    if (failedDetails.length === 0) {
      const queueNote = queuedCount > 0 ? `（其中 ${queuedCount} 辆已入列热更新）` : '';
      setBanner(
        uploadStatusEl,
        `已同步 ${okCount}/${total} 辆坦克到局域网赛场${queueNote}。`,
        queuedCount > 0 ? 'warning' : 'success'
      );
    } else {
      const previewFailed = failedDetails.slice(0, 2).join('；');
      const moreNote = failedDetails.length > 2 ? ` 等 ${failedDetails.length} 辆` : '';
      setBanner(
        uploadStatusEl,
        `已同步 ${okCount}/${total} 辆坦克到局域网赛场；失败：${previewFailed}${moreNote}。`,
        okCount > 0 ? 'warning' : 'danger'
      );
    }
  } finally {
    isBulkDeploying = false;
    garageDeployAllBtn.disabled = false;
  }
}

/**
 * Toggles a deployed garage slot between active (`出战`) and benched (`休战`) on the LAN server.
 *
 * @param {string} slotId
 */
async function toggleSlotEnabledOnServer(slotId) {
  const slot = garageState?.slots?.find((s) => s.slotId === slotId);
  if (!slot || !slot.remoteBotId) {
    setBanner(uploadStatusEl, '该槽位尚未部署到局域网赛场，请先部署后再切换出战状态。', 'warning');
    return;
  }

  const st = getSlotStatusInfo(slot);
  const nextEnabled = !st.isEnabled;
  const displayName = (slot.name || '').trim() || '未命名坦克';

  try {
    const res = await fetch('/api/bots/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        botId: slot.remoteBotId,
        enabled: nextEnabled,
        ...(slot.editToken ? { editToken: slot.editToken } : {}),
        ...(activeAccount?.accountId ? { accountId: activeAccount.accountId } : {}),
        ...(activeAccount?.sessionToken ? { sessionToken: activeAccount.sessionToken } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBanner(uploadStatusEl, `切换出战状态失败 (${res.status})：${data.error || '无权操作或房间未找到该坦克'}`, 'danger');
      if (res.status === 404) {
        await fetchRoomSnapshot();
      }
      return;
    }

    garageState = updateSlot(garageState, slot.slotId, { enabled: nextEnabled });
    saveGarage(localStorage, garageState);
    scheduleHostGarageSync(true);

    if (data.room) {
      renderRoomState(data.room);
    } else {
      await fetchRoomSnapshot();
    }

    setBanner(
      uploadStatusEl,
      nextEnabled
        ? `坦克「${displayName}」已重新上场，将参与下一回合对决！`
        : `坦克「${displayName}」已设为休战，暂不参与后续对决。`,
      'success'
    );
  } catch (err) {
    setBanner(uploadStatusEl, `切换出战状态请求异常：${err?.message || err}`, 'danger');
  }
}

/**
 * Deletes the active garage slot locally and, if deployed on LAN, removes it via `/api/bots/delete`.
 */
async function deleteActiveGarageSlot() {
  const active = getActiveSlot(garageState);
  if (!active) return;

  const displayName = (active.name || '').trim() || '未命名坦克';
  const wasDeployed = Boolean(active.remoteBotId);
  let offlineNote = '';

  if (wasDeployed) {
    try {
      const res = await fetch('/api/bots/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          botId: active.remoteBotId,
          ...(active.editToken ? { editToken: active.editToken } : {}),
          ...(activeAccount?.accountId ? { accountId: activeAccount.accountId } : {}),
          ...(activeAccount?.sessionToken ? { sessionToken: activeAccount.sessionToken } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && res.status !== 404) {
        setBanner(uploadStatusEl, `从局域网移除失败 (${res.status})：${data.error || '修改令牌不匹配'}`, 'danger');
        return;
      }
      if (data.room) {
        renderRoomState(data.room);
      }
    } catch (err) {
      offlineNote = `（本地已移除，局域网同步异常：${err?.message || err}）`;
    }
  }

  const { state: nextState } = deleteSlot(garageState, active.slotId, STARTER_TEMPLATES);
  garageState = nextState;
  saveGarage(localStorage, garageState);
  delete roomMetaBySlotId[active.slotId];
  scheduleHostGarageSync(true);

  stopBenchmarkWorker();
  resetBattleReportState();
  hydrateEditorFromActiveSlot();
  restartSparring(false);

  if (wasDeployed && !offlineNote) {
    fetchRoomSnapshot();
  }

  const remoteSuffix = wasDeployed && !offlineNote ? '（已同步退出局域网赛场）' : '';
  setBanner(uploadStatusEl, `已移除槽位「${displayName}」${remoteSuffix}${offlineNote}。`, 'neutral');
}

/**
 * Imports one or more `.js` files as independent new slots in the garage.
 *
 * @param {FileList | Array<File>} fileList
 */
async function handleImportJsFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  syncDraftPreviewAndSave();

  let importedCount = 0;
  let lastImportedSlot = null;
  const skippedErrors = [];

  for (const file of files) {
    try {
      const rawText = await file.text();
      const patch = parseJsFileToSlotPatch(file.name, rawText);
      const created = createSlot(garageState, patch, STARTER_TEMPLATES, getLiveRoomBotNames());
      garageState = created.state;
      lastImportedSlot = created.slot;
      importedCount += 1;
    } catch (err) {
      skippedErrors.push(err?.message || `${file.name} 无法解析`);
    }
  }

  importBotJsFileInput.value = '';

  if (importedCount > 0) {
    stopBenchmarkWorker();
    resetBattleReportState();
    saveGarage(localStorage, garageState);
    hydrateEditorFromActiveSlot();
    scrollActiveSlotIntoView();
    restartSparring(false);
    scheduleHostGarageSync(true);

    if (skippedErrors.length === 0) {
      setBanner(
        uploadStatusEl,
        `已成功导入 ${importedCount} 个 .js 坦克脚本，当前已切换至「${lastImportedSlot.name}」。`,
        'success'
      );
    } else {
      setBanner(
        uploadStatusEl,
        `已导入 ${importedCount} 个脚本，跳过 ${skippedErrors.length} 个无效文件（${skippedErrors.slice(0, 2).join('；')}）。`,
        'warning'
      );
    }
  } else if (skippedErrors.length > 0) {
    setBanner(uploadStatusEl, `未能导入任何脚本：${skippedErrors.slice(0, 2).join('；')}`, 'danger');
  }
}

/**
 * Exports the active garage slot as a self-contained `.js` file with `// @tca-meta` header.
 */
function handleExportActiveSlotJs() {
  syncDraftPreviewAndSave();
  const active = getActiveSlot(garageState);
  if (!active) return;

  const jsContent = serializeSlotToJsFile(active);
  const rawName = (active.name || 'tank-bot').trim();
  const safeStem = rawName.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '-') || 'tank-bot';
  const filename = `${safeStem}.js`;

  const blob = new Blob([jsContent], { type: 'text/javascript;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  setBanner(uploadStatusEl, `已导出「${filename}」（含涂装与垃圾话元数据，支持一键导入复原）。`, 'success');
}

/**
 * Ensures the browser has a registered LAN wallet for `蛐蛐币` wagering.
 */
async function registerWallet(explicitName) {
  const walletId = getOrCreateStorageId(STORAGE_KEYS.walletId, 'wallet');
  const savedName = localStorage.getItem(STORAGE_KEYS.walletName) || '';
  const name = (explicitName !== undefined ? explicitName : (walletNameInput.value || savedName)).trim() || '工坊车手';
  walletNameInput.value = name;
  localStorage.setItem(STORAGE_KEYS.walletName, name);

  try {
    const res = await fetch('/api/wallet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ walletId, name }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.wallet) {
      renderWalletBalance(data.wallet);
    }
  } catch {
    // Ignore transient offline error while waiting for server.
  }
}

function renderWalletBalance(wallet) {
  if (!wallet) return;
  const coins = Number(wallet.balance ?? 0);
  const bailoutTag = wallet.bailedOut ? '（已领低保续杯）' : '';
  setDirtyText(walletBalanceEl, `${coins} 蛐蛐币${bailoutTag}`);
  walletBalanceEl.dataset.balance = String(coins);
}

/**
 * Renders room phase, standings, bettor leaderboard, wager dropdown, and reconciles garage slots
 * against the live LAN room roster.
 *
 * @param {object} room
 */
function renderRoomState(room) {
  if (!room || typeof room !== 'object') return;

  const phase = room.phase || 'LOBBY';
  setDirtyText(lanPhaseBadge, PHASE_LABELS[phase] || phase);
  const nextBadgeClass = phase === 'COMBAT'
    ? 'badge badge-danger'
    : phase === 'BETTING'
      ? 'badge badge-warning'
      : 'badge badge-accent';
  if (lanPhaseBadge.className !== nextBadgeClass) {
    lanPhaseBadge.className = nextBadgeClass;
  }

  const mode = room.settings?.mode || room.series?.mode || 'free_for_all';
  const roundIdx = room.series?.currentRound ?? room.roundIndex ?? 0;
  const totalRounds = room.settings?.totalRounds ?? room.series?.totalRounds ?? 5;
  setDirtyText(lanModeInfo, `赛制: ${MODE_LABELS[mode] || mode} · 第 ${roundIdx}/${totalRounds} 局`);

  if (room.settings && typeof room.settings === 'object') {
    const s = room.settings;
    const synced = {};
    if (Number.isFinite(Number(s.maxAmmo))) synced.maxAmmo = Number(s.maxAmmo);
    if (Number.isFinite(Number(s.maxBounces))) synced.maxBounces = Number(s.maxBounces);
    if (Number.isFinite(Number(s.tankSpeed))) synced.tankSpeed = Number(s.tankSpeed);
    if (typeof s.mazeScale === 'string' && s.mazeScale) synced.mazeScale = s.mazeScale;
    if (Number.isFinite(Number(s.roundSeconds))) synced.roundSeconds = Number(s.roundSeconds);
    if (Object.keys(synced).length > 0) {
      lastRoomSettings = synced;
    }
  }

  const myWalletId = localStorage.getItem(STORAGE_KEYS.walletId);
  const wallets = room.walletsLeaderboard || room.wallets || [];
  const myWallet = wallets.find((w) => w.id === myWalletId || w.walletId === myWalletId);
  if (myWallet) {
    renderWalletBalance(myWallet);
  }

  const botsList = Array.isArray(room.bots)
    ? room.bots
    : Array.isArray(room.combatants)
      ? room.combatants
      : null;

  // Reconcile local multi-tank garage against live LAN room roster
  if (botsList) {
    lastRoomBots = botsList;
  }
  if (garageState && botsList) {
    const reconciled = reconcileGarageWithRoom(garageState, botsList, {
      accountId: activeAccount?.accountId || null,
    });
    roomMetaBySlotId = reconciled.metaBySlotId || Object.create(null);
    if (reconciled.changed) {
      garageState = reconciled.state;
      saveGarage(localStorage, garageState);
      if (activeAccount?.accountId) {
        scheduleHostGarageSync(false);
      }
    }
    renderGarageStrip(false);
    updateFooterControls();
    const activeSlot = getActiveSlot(garageState);
    if (activeSlot && botTeamSelect) {
      const remoteBot = activeSlot.remoteBotId
        ? botsList.find((b) => b.id === activeSlot.remoteBotId)
        : null;
      if (remoteBot && document.activeElement !== botTeamSelect) {
        botTeamSelect.value = typeof remoteBot.team === 'string' ? remoteBot.team : '';
      }
    }
  }

  // Update wager dropdown options while preserving current selection.
  // In BETTING phase, restrict eligible options to active combatants in the current bout.
  const prevSelection = wagerBotSelect.value;
  const safeBotsList = botsList || [];
  const activeBots = safeBotsList.filter((b) => b.enabled !== false);
  const activeIds = Array.isArray(room.series?.activeCombatantIds) ? room.series.activeCombatantIds : [];
  const wagerCandidates =
    phase === 'BETTING' && activeIds.length > 0
      ? activeBots.filter((b) => activeIds.includes(b.id))
      : activeBots;

  const selectFrag = document.createDocumentFragment();
  if (wagerCandidates.length === 0) {
    const emptyOpt = document.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent = '暂无可押注坦克';
    selectFrag.appendChild(emptyOpt);
  } else {
    for (const bot of wagerCandidates) {
      const opt = document.createElement('option');
      opt.value = bot.id;
      opt.textContent = `${bot.name} (${bot.score ?? 0}分)`;
      selectFrag.appendChild(opt);
    }
  }
  wagerBotSelect.replaceChildren(selectFrag);
  if (prevSelection && wagerCandidates.some((b) => b.id === prevSelection)) {
    wagerBotSelect.value = prevSelection;
  }

  // Tank leaderboard & clickable host tank roster (click any tank to inspect/edit code!)
  const sortedTanks = [...safeBotsList].sort(
    (a, b) =>
      Number(b.enabled !== false) - Number(a.enabled !== false) ||
      (b.score ?? 0) - (a.score ?? 0) ||
      (b.kills ?? 0) - (a.kills ?? 0)
  );

  const tankFrag = document.createDocumentFragment();
  if (sortedTanks.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'muted-text';
    emptyEl.textContent = '主机赛场暂无坦克，部署你的第一辆坦克吧！';
    tankFrag.appendChild(emptyEl);
  } else {
    const activeSlot = getActiveSlot(garageState);
    const activeRemoteId = activeSlot?.remoteBotId || null;
    sortedTanks.slice(0, 14).forEach((bot, idx) => {
      const isEditingThis = Boolean(activeRemoteId && activeRemoteId === bot.id);
      const isMine = Boolean(
        (activeAccount?.accountId && bot.accountId === activeAccount.accountId) ||
          garageState?.slots?.some((s) => s.remoteBotId === bot.id)
      );
      const shortTag = formatBotShortId(bot.id);

      const row = document.createElement('div');
      row.className = 'leaderboard-row remote-bot-row';
      row.dataset.botId = bot.id;
      row.dataset.editing = isEditingThis ? 'true' : 'false';
      row.title = isMine
        ? `点击切换到车库原车「${bot.name}」(${shortTag}) 直接编辑并覆盖更新`
        : `点击检视并克隆「${bot.name}」(${shortTag}) 到本地车库`;

      const left = document.createElement('div');
      left.className = 'leaderboard-meta';
      const rank = document.createElement('span');
      rank.className = 'mono-num muted-text';
      rank.textContent = `#${idx + 1}`;
      const badge = document.createElement('span');
      badge.className = 'tank-badge';
      badge.style.setProperty('--badge-bg', bot.color || '#2f6f4e');
      badge.textContent = bot.name;
      const idEl = document.createElement('span');
      idEl.className = 'bot-short-id mono-num';
      idEl.textContent = shortTag;
      left.append(rank, badge, idEl);

      if (isEditingThis) {
        const editingTag = document.createElement('span');
        editingTag.className = 'badge badge-accent';
        editingTag.textContent = '编辑中';
        left.appendChild(editingTag);
      } else if (isMine) {
        const mineTag = document.createElement('span');
        mineTag.className = 'badge badge-success';
        mineTag.textContent = '我的';
        left.appendChild(mineTag);
      }

      const styleKey = normalizeChassisStyle(bot.chassisStyle);
      if (styleKey && styleKey !== 'auto' && CHASSIS_STYLE_LABELS[styleKey]) {
        const chassisTag = document.createElement('span');
        chassisTag.className = 'badge badge-chassis';
        chassisTag.textContent = CHASSIS_STYLE_LABELS[styleKey];
        left.appendChild(chassisTag);
      }
      if (bot.enabled === false) {
        const benchTag = document.createElement('span');
        benchTag.className = 'badge badge-muted';
        benchTag.textContent = '休战';
        left.appendChild(benchTag);
      }
      if (bot.hasPendingCode) {
        const pendingTag = document.createElement('span');
        pendingTag.className = 'badge badge-warning';
        pendingTag.textContent = '待热更新';
        left.appendChild(pendingTag);
      }
      if (bot.overheated) {
        const hotTag = document.createElement('span');
        hotTag.className = 'badge badge-danger';
        hotTag.textContent = '过热';
        left.appendChild(hotTag);
      }

      const right = document.createElement('div');
      right.className = 'remote-bot-row-actions';
      const scoreText = document.createElement('span');
      scoreText.className = 'mono-num muted-text';
      scoreText.textContent = `${bot.score ?? 0}分 · ${bot.kills ?? 0}杀`;

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-secondary btn-sm edit-remote-bot-btn';
      editBtn.dataset.botId = bot.id;
      editBtn.textContent = isEditingThis ? '已载入' : isMine ? '编辑/更新' : '克隆代码';

      right.append(scoreText, editBtn);
      row.append(left, right);
      tankFrag.appendChild(row);
    });
  }
  tankLeaderboardEl.replaceChildren(tankFrag);

  // Bettor leaderboard
  const bettorFrag = document.createDocumentFragment();
  if (wallets.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'muted-text';
    emptyEl.textContent = '暂无押注记录';
    bettorFrag.appendChild(emptyEl);
  } else {
    wallets.slice(0, 8).forEach((w, idx) => {
      const row = document.createElement('div');
      row.className = 'leaderboard-row';
      const left = document.createElement('span');
      left.textContent = `#${idx + 1} ${w.name || w.id}`;
      const right = document.createElement('span');
      right.className = 'coin-amount mono-num';
      right.textContent = `${w.balance ?? 0} 币`;
      row.append(left, right);
      bettorFrag.appendChild(row);
    });
  }
  bettorLeaderboardEl.replaceChildren(bettorFrag);
}

async function fetchRoomSnapshot() {
  try {
    const res = await fetch('/api/room');
    if (res.ok) {
      const data = await res.json();
      renderRoomState(data.room || data);
    }
  } catch {
    // Ignore transient polling failure; WebSocket will sync on reconnect.
  }
}

function connectArenaWebSocket() {
  if (wsReconnectTimer !== null) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${location.host}/ws`;
  ws = new WebSocket(url);

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'room_state') {
        renderRoomState(msg.payload || msg.room || msg);
      } else if (msg.type === 'round_over') {
        const myWalletId = localStorage.getItem(STORAGE_KEYS.walletId);
        const settlement = msg.wagerSettlement;
        if (settlement && myWalletId) {
          const myPayout = (settlement.payouts || []).find((p) => p.walletId === myWalletId);
          const myBailout = (settlement.bailouts || []).find((b) => b.walletId === myWalletId);
          if (myPayout) {
            const label = myPayout.refunded
              ? `本局平局，退回押注 ${myPayout.payout} 蛐蛐币。`
              : `本局竞猜命中！获得赔付 ${myPayout.payout} 蛐蛐币。`;
            setBanner(wagerStatusEl, label, 'success');
          } else if (myBailout) {
            setBanner(wagerStatusEl, `余额不足 200 币，触发低保续杯 +${myBailout.refill} 蛐蛐币！`, 'warning');
          }
        }
        fetchRoomSnapshot();
      } else if (msg.type === 'series_over') {
        fetchRoomSnapshot();
      }
    } catch {
      // Ignore malformed WS packets.
    }
  };

  ws.onclose = () => {
    setDirtyText(lanPhaseBadge, '重连中...');
    lanPhaseBadge.className = 'badge badge-muted';
    wsReconnectTimer = setTimeout(connectArenaWebSocket, 2000);
  };
}

// Wire controls and init
const wagerAmountGuard = attachNumericParamGuard(wagerAmountInput, {
  min: 1,
  max: 999999,
  label: '下注金额',
});
initAllNumericParamGuards(document);

setupDialog(accountDialog);
setupDialog(promptDialog);
setupDialog(apiDialog);
setupDialog(battleReportDialog);
aiPromptPreview.textContent = buildAiPromptText();
renderApiDialogBody();

openAccountBtn?.addEventListener('click', () => {
  if (activeAccount?.username && accountUsernameInput) {
    accountUsernameInput.value = activeAccount.username;
  } else if (sessionExpiredUsername && accountUsernameInput) {
    accountUsernameInput.value = sessionExpiredUsername;
  }
  if (accountPinInput) accountPinInput.value = '';
  if (accountNewPinInput) accountNewPinInput.value = '';
  renderAccountListGrid();
  openModalDialog(accountDialog);
  void refreshHostAccountsList();
});

refreshAccountsBtn?.addEventListener('click', () => {
  void refreshHostAccountsList();
});

accountListGrid?.addEventListener('click', async (event) => {
  const card = event.target.closest('button.account-card-btn[data-username]');
  if (!card) return;
  const username = card.dataset.username || '';
  const hasPin = card.dataset.hasPin === 'true';
  if (accountUsernameInput) accountUsernameInput.value = username;
  if (hasPin) {
    setBanner(accountDialogStatus, `账户「${username}」已设口令，请在下方输入口令后点击登录。`, 'warning');
    accountPinInput?.focus();
    return;
  }
  const ok = await signInHostAccount({ username, pin: '' });
  if (ok && accountDialog?.open) {
    accountDialog.close();
  }
});

accountLoginForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const username = accountUsernameInput?.value || '';
  const pin = accountPinInput?.value || '';
  const ok = await signInHostAccount({ username, pin });
  if (ok) {
    if (accountPinInput) accountPinInput.value = '';
    if (accountDialog?.open) accountDialog.close();
  }
});

accountSavePinBtn?.addEventListener('click', async () => {
  if (!activeAccount?.accountId) return;
  const pin = accountNewPinInput?.value || '';
  try {
    const res = await fetch('/api/accounts/pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: activeAccount.accountId,
        sessionToken: activeAccount.sessionToken,
        pin,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      setBanner(accountDialogStatus, data.error || '更新口令失败', 'danger');
      return;
    }
    activeAccount.hasPin = Boolean(data.hasPin);
    persistAccountSession(activeAccount);
    if (Array.isArray(data.accounts)) {
      hostAccountsCatalog = data.accounts;
      renderAccountListGrid();
    }
    if (accountNewPinInput) accountNewPinInput.value = '';
    setBanner(
      accountDialogStatus,
      data.hasPin ? '账户口令已更新并加密保存在主机磁盘。' : '已清除账户口令，以后可免密一键切换。',
      'success'
    );
  } catch (err) {
    setBanner(accountDialogStatus, `更新口令异常：${err?.message || err}`, 'danger');
  }
});

accountRestoreNowBtn?.addEventListener('click', async () => {
  await restoreGarageFromHostNow();
});

accountSyncNowBtn?.addEventListener('click', async () => {
  syncDraftPreviewAndSave();
  await pushGarageToHost();
  setBanner(accountDialogStatus, `已将全部 ${garageState?.slots?.length || 0} 辆坦克立即保存到主机磁盘！`, 'success');
});

accountLogoutBtn?.addEventListener('click', () => {
  const prevName = activeAccount?.username || '';
  persistAccountSession(null);
  renderAccountListGrid();
  setBanner(
    accountDialogStatus,
    `已退出账户「${prevName}」（主机上的存档完好保留，随时可点击上方列表重新登入）。`,
    'neutral'
  );
});

tankLeaderboardEl?.addEventListener('click', (event) => {
  const btn = event.target.closest('button.edit-remote-bot-btn[data-bot-id]');
  const row = event.target.closest('.remote-bot-row[data-bot-id]');
  const botId = btn?.dataset.botId || row?.dataset.botId;
  if (!botId) return;
  void inspectAndLoadRemoteBot(botId);
});

openPromptBtn.addEventListener('click', () => {
  aiPromptPreview.textContent = buildAiPromptText({ rules: lastRoomSettings || undefined });
  copyPromptFeedback.textContent = '';
  openModalDialog(promptDialog);
});

openApiBtn.addEventListener('click', () => {
  renderApiDialogBody();
  openModalDialog(apiDialog);
});

openBattleReportBtn.addEventListener('click', () => {
  copyReportFeedback.textContent = '';
  if (currentReport) {
    renderBattleReportDialog(currentReport);
  }
  openModalDialog(battleReportDialog);
});

copyReportForAiBtn.addEventListener('click', async () => {
  if (!currentReport) {
    copyReportFeedback.textContent = '暂无可复制的战报，请先完成一局陪练或基准测试。';
    return;
  }
  const markdown = formatReportForAi(currentReport, {
    code: botCodeInput.value || '',
    promptVersion: 2,
  });
  const copied = await copyTextOfflineSafe(markdown);
  copyReportFeedback.textContent = copied ? '已复制战报与 AI 优化提示词！' : '复制受限，请手动整理下方信息。';
});

runBenchmarkBtn.addEventListener('click', () => {
  startBenchmarkRun();
});

copyAiPromptBtn.addEventListener('click', async () => {
  const copied = await copyTextOfflineSafe(aiPromptPreview.textContent || '');
  copyPromptFeedback.textContent = copied ? '已复制到剪贴板！' : '复制受限，请手动全选上方文本复制。';
});

// Multi-Tank Garage Hangar controls
garageSlotsList.addEventListener('click', (event) => {
  const actionBtn = event.target.closest('button[data-action][data-slot-id]');
  if (!actionBtn || !garageState) return;

  const slotId = actionBtn.dataset.slotId;
  const action = actionBtn.dataset.action;

  if (action === 'select') {
    if (slotId === garageState.activeSlotId) return;
    stopBenchmarkWorker();
    resetBattleReportState();
    syncDraftPreviewAndSave();
    garageState = setActiveSlot(garageState, slotId);
    saveGarage(localStorage, garageState);
    hydrateEditorFromActiveSlot();
    restartSparring(false);

    const active = getActiveSlot(garageState);
    const st = getSlotStatusInfo(active);
    setBanner(
      uploadStatusEl,
      st.isDeployed
        ? `已切换至「${active.name}」(${st.shortId} · ${st.label})，修改后点击底部「覆盖更新线上坦克」即可更新原车。`
        : `已切换至「${active.name}」（未上场草稿，点击底部「首次部署上场」即可参战）。`,
      'neutral'
    );
  } else if (action === 'toggle') {
    toggleSlotEnabledOnServer(slotId);
  } else if (action === 'deploy') {
    if (slotId !== garageState.activeSlotId) {
      syncDraftPreviewAndSave();
      garageState = setActiveSlot(garageState, slotId);
      saveGarage(localStorage, garageState);
      hydrateEditorFromActiveSlot();
    }
    void submitActiveSlotToArena();
  }
});

garageNewBtn.addEventListener('click', () => {
  stopBenchmarkWorker();
  resetBattleReportState();
  syncDraftPreviewAndSave();
  const { state: nextState, slot } = createSlot(
    garageState,
    { author: botAuthorInput.value.trim() || activeAccount?.username || '工坊车手' },
    STARTER_TEMPLATES,
    getLiveRoomBotNames()
  );
  garageState = nextState;
  saveGarage(localStorage, garageState);
  hydrateEditorFromActiveSlot();
  scrollActiveSlotIntoView();
  restartSparring(false);
  scheduleHostGarageSync(true);
  setBanner(uploadStatusEl, `已在车库新建独立槽位「${slot.name}」，可自由编写并部署参战。`, 'neutral');
});

garageCloneBtn.addEventListener('click', () => {
  stopBenchmarkWorker();
  resetBattleReportState();
  syncDraftPreviewAndSave();
  const active = getActiveSlot(garageState);
  if (!active) return;

  const { state: nextState, slot } = cloneSlot(
    garageState,
    active.slotId,
    getLiveRoomBotNames()
  );
  garageState = nextState;
  saveGarage(localStorage, garageState);
  hydrateEditorFromActiveSlot();
  scrollActiveSlotIntoView();
  restartSparring(false);
  scheduleHostGarageSync(true);
  setBanner(uploadStatusEl, `已克隆为新槽位「${slot.name}」（独立副本，未绑定原线上坦克）。`, 'neutral');
});

importBotJsFileInput.addEventListener('change', (event) => {
  handleImportJsFiles(event.target.files);
});

exportBotJsBtn.addEventListener('click', () => {
  handleExportActiveSlotJs();
});

garageDeployAllBtn.addEventListener('click', () => {
  deployAllGarageSlots();
});

// Editor input bindings
[botNameInput, botAuthorInput, botIntroInput, botKillInput].forEach((el) =>
  el?.addEventListener('input', syncDraftPreviewAndSave)
);

// 2D Tank Visual Customizer bindings (instant save + smooth live 2D sparring preview sync)
[botColorInput, botAccentInput].forEach((el) => {
  el?.addEventListener('input', () => {
    syncDraftPreviewAndSave();
    applyLiveAppearanceToPreview(false);
  });
  el?.addEventListener('change', () => {
    syncDraftPreviewAndSave();
    applyLiveAppearanceToPreview(true);
  });
});

[botBarrelColorInput, botBulletColorInput, botTreadColorInput].forEach((el) => {
  el?.addEventListener('input', () => {
    el.dataset.custom = 'true';
    syncDraftPreviewAndSave();
    applyLiveAppearanceToPreview(false);
  });
  el?.addEventListener('change', () => {
    el.dataset.custom = 'true';
    syncDraftPreviewAndSave();
    applyLiveAppearanceToPreview(true);
  });
});

[botChassisStyleSelect, botTreadStyleSelect].forEach((el) => {
  el?.addEventListener('change', () => {
    syncDraftPreviewAndSave();
    applyLiveAppearanceToPreview(true);
  });
});

randomStyleBtn?.addEventListener('click', () => {
  randomizeTankAppearance();
});

botCodeInput.addEventListener('input', () => {
  lastBenchmarkSummary = null;
  syncCodeGutter();
  updateEditorCursorPos();
  syncDraftPreviewAndSave();
});

botCodeInput.addEventListener('scroll', () => {
  codeLineGutter.scrollTop = botCodeInput.scrollTop;
});

['click', 'keyup', 'select', 'focus'].forEach((evtName) => {
  botCodeInput.addEventListener(evtName, updateEditorCursorPos);
});

botCodeInput.addEventListener('blur', () => {
  tabBypassOnce = false;
});

botCodeInput.addEventListener('keydown', (e) => {
  if (e.isComposing) return;

  if (e.key === 'Escape') {
    tabBypassOnce = true;
    return;
  }

  if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (tabBypassOnce) {
      tabBypassOnce = false;
      return;
    }
    e.preventDefault();
    applyCodeIndentation(e.shiftKey);
    return;
  }

  if (e.key !== 'Shift') {
    tabBypassOnce = false;
  }

  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    restartSparring(false);
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    submitActiveSlotToArena();
  }
});

// IDE footer controls
botForm.addEventListener('submit', (e) => {
  e.preventDefault();
  submitActiveSlotToArena();
});

deployAsNewBtn.addEventListener('click', () => {
  deployEditorAsNewTank();
});

toggleSlotEnabledBtn.addEventListener('click', () => {
  const active = getActiveSlot(garageState);
  if (active) {
    toggleSlotEnabledOnServer(active.slotId);
  }
});

runSparringBtn.addEventListener('click', () => {
  restartSparring(false);
});

deleteSlotBtn.addEventListener('click', () => {
  deleteActiveGarageSlot();
});

// Sparring controls
opponentRadios.forEach((radio) => {
  radio.addEventListener('change', () => restartSparring(false));
});

scaleRadios.forEach((radio) => {
  radio.addEventListener('change', () => {
    try {
      localStorage.setItem(STORAGE_KEYS.sparringScale, getSelectedSparringScale());
    } catch {
      // Ignore quota/storage errors in restricted contexts.
    }
    restartSparring(false);
  });
});

sparringMapStyleSelect?.addEventListener('change', () => {
  try {
    localStorage.setItem(STORAGE_KEYS.sparringMapStyle, getSelectedSparringMapStyle());
  } catch {
    // Ignore quota/storage errors in restricted contexts.
  }
  restartSparring(false);
});

sparringMapThemeSelect?.addEventListener('change', () => {
  try {
    localStorage.setItem(STORAGE_KEYS.sparringMapTheme, getSelectedSparringMapTheme());
  } catch {
    // Ignore quota/storage errors in restricted contexts.
  }
  restartSparring(false);
});

botTeamSelect?.addEventListener('change', async () => {
  syncDraftPreviewAndSave();
  const active = getActiveSlot(garageState);
  if (!active || !active.remoteBotId) return;
  try {
    const res = await fetch('/api/bots/team', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        botId: active.remoteBotId,
        team: botTeamSelect.value || null,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBanner(uploadStatusEl, `阵营指派失败：${data.error || '未知错误'}`, 'danger');
      return;
    }
    setBanner(
      uploadStatusEl,
      botTeamSelect.value
        ? `已将「${active.name}」指派至所选阵营。`
        : `已将「${active.name}」恢复为自动分队。`,
      'success'
    );
    await fetchRoomSnapshot();
  } catch (err) {
    setBanner(uploadStatusEl, `阵营指派请求失败：${err?.message || err}`, 'danger');
  }
});

rerollMazeBtn.addEventListener('click', () => restartSparring(true));
restartSparringBtn.addEventListener('click', () => restartSparring(false));

toggleSparringBtn.addEventListener('click', () => {
  if (sparringHaltedByWatchdog || sparringFinished) {
    restartSparring(false);
    return;
  }
  manualPaused = !manualPaused;
  syncSparringLoopState();
});

expandSparringBtn?.addEventListener('click', () => {
  const nextMaximized = !document.body.classList.contains('sparring-maximized');
  setSparringMaximized(nextMaximized);
  syncSparringLoopState();
  if (manualPaused || sparringFinished) {
    requestAnimationFrame(() => {
      renderer.renderFrame(performance.now(), getSparringViewOpts());
    });
  }
});

brainToggle.addEventListener('change', () => {
  renderer.renderFrame(performance.now(), getSparringViewOpts());
});

sparringNameOnlyToggle?.addEventListener('change', () => {
  try {
    localStorage.setItem(STORAGE_KEYS.nameOnly, sparringNameOnlyToggle.checked ? '1' : '0');
  } catch {
    // Ignore quota/storage errors in restricted contexts.
  }
  renderer.renderFrame(performance.now(), getSparringViewOpts());
});

window.addEventListener('storage', (event) => {
  if (event.key === STORAGE_KEYS.nameOnly && sparringNameOnlyToggle) {
    sparringNameOnlyToggle.checked = event.newValue === '1';
    renderer.renderFrame(performance.now(), getSparringViewOpts());
  }
});

document.documentElement.addEventListener('tca-theme-change', () => {
  renderer.renderFrame(performance.now(), getSparringViewOpts());
});

document.addEventListener('visibilitychange', () => {
  isDocumentHidden = Boolean(document.hidden);
  syncSparringLoopState();
});

sparringStageContainer.addEventListener('contentvisibilityautostatechange', (event) => {
  isStageContentSkipped = Boolean(event?.skipped);
  syncSparringLoopState();
});

// LAN Wallet & Wager controls
registerWalletBtn.addEventListener('click', () => {
  registerWallet(walletNameInput.value);
});

quickBetBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.getAttribute('data-quick-bet');
    if (mode === 'all') {
      const bal = Number(walletBalanceEl.dataset.balance || 0);
      wagerAmountInput.value = String(Math.max(1, bal));
    } else {
      wagerAmountInput.value = String(Number(mode) || 100);
    }
    wagerAmountGuard?.validate();
  });
});

placeWagerBtn.addEventListener('click', async () => {
  if (wagerAmountGuard && !wagerAmountGuard.validate()) {
    setBanner(wagerStatusEl, '请输入有效的整数下注金额。', 'danger');
    return;
  }
  const botId = wagerBotSelect.value;
  if (!botId) {
    setBanner(wagerStatusEl, '请先选择要押注的坦克。', 'warning');
    return;
  }
  const walletId = getOrCreateStorageId(STORAGE_KEYS.walletId, 'wallet');
  const amount = Number(wagerAmountInput.value.trim());

  try {
    const res = await fetch('/api/wager', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ walletId, botId, amount }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBanner(wagerStatusEl, `下注失败：${data.error || '当前阶段不可下注或余额不足'}`, 'danger');
      return;
    }
    if (data.wallet) {
      renderWalletBalance(data.wallet);
    }
    setBanner(wagerStatusEl, `成功押注 ${amount} 蛐蛐币！`, 'success');
    await fetchRoomSnapshot();
  } catch (err) {
    setBanner(wagerStatusEl, `押注请求异常：${err?.message || err}`, 'danger');
  }
});

// Boot sequence: hydrate account BEFORE room reconciliation so host slots & remote bindings never race.
initStarterTemplateButtons();
bootGarage();
renderAccountHeader();
restoreSparringPreferences();
restartSparring(true);
registerWallet();
void bootAccountAndInspectUrl().finally(() => {
  void fetchRoomSnapshot();
  connectArenaWebSocket();
});
