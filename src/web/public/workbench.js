import { attachNumericParamGuard, initAllNumericParamGuards } from './input-guards.js';
import { setupDialog, openModalDialog } from './dialog-utils.js';
import { createTacticalRenderer } from './tactical-renderer.js';
import { initTabs } from './tabs-utils.js';
import { initThemeToggle } from './theme-utils.js';
import { STARTER_TEMPLATES, BUILTIN_BOTS, buildAiPromptText } from '/shared/builtin-bots.js';
import { buildBattleReport, formatReportForAi } from '/shared/battle-report.js';
import { UTILS_SPEC, STATE_SCHEMA, RULES_DOC } from '/shared/bot-api-spec.js';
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
  serializeSlotToJsFile,
  parseJsFileToSlotPatch,
} from './garage-store.js';

const STORAGE_KEYS = {
  walletId: 'tca_wallet_id_v1',
  walletName: 'tca_wallet_name_v1',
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
const VALID_SPARRING_MAP_THEMES = new Set([
  'auto',
  'slate',
  'sandstone',
  'blueprint',
  'concrete',
  'forest',
  'monochrome',
]);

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
const botAuthorInput = document.getElementById('bot-author');
const botTeamSelect = document.getElementById('bot-team-select');
const botIntroInput = document.getElementById('bot-intro-taunt');
const botKillInput = document.getElementById('bot-kill-taunt');
const botColorInput = document.getElementById('bot-color');
const botColorHex = document.getElementById('bot-color-hex');
const botAccentInput = document.getElementById('bot-accent-color');
const botAccentHex = document.getElementById('bot-accent-hex');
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

// Multi-tank garage state
let garageState = null;
let roomMetaBySlotId = Object.create(null);
let lastGarageStripSignature = '';
let isBulkDeploying = false;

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

/**
 * Resolves display status metadata for a garage slot using both local state and live LAN telemetry.
 *
 * @param {object} slot
 * @returns {{ key: 'deployed' | 'pending' | 'benched' | 'draft', label: string, isDeployed: boolean, isEnabled: boolean }}
 */
function getSlotStatusInfo(slot) {
  const isDeployed = Boolean(slot?.remoteBotId);
  const liveMeta = slot ? roomMetaBySlotId[slot.slotId] || null : null;
  const isEnabled = liveMeta ? liveMeta.enabled !== false : slot?.enabled !== false;
  const isPending = Boolean(isDeployed && liveMeta?.hasPendingCode);

  if (!isDeployed) {
    return { key: 'draft', label: '○ 草稿', isDeployed: false, isEnabled: true };
  }
  if (isPending) {
    return { key: 'pending', label: '⏳ 热更', isDeployed: true, isEnabled };
  }
  if (!isEnabled) {
    return { key: 'benched', label: '⏸ 休战', isDeployed: true, isEnabled: false };
  }
  return { key: 'deployed', label: '● 上场', isDeployed: true, isEnabled: true };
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
    sigParts.push(
      `${slot.slotId}|${displayName}|${slot.color}|${slot.accentColor}|${st.key}|${st.isDeployed ? 1 : 0}|${st.isEnabled ? 1 : 0}`
    );
  }

  const benchedCount = deployedCount - activeDeployedCount;
  const badgeText = benchedCount > 0
    ? `${slots.length} 辆 · ${activeDeployedCount} 辆已上场 (${benchedCount} 休战)`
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
    card.style.setProperty('--slot-color', slot.color || '#22c55e');
    card.style.setProperty('--slot-accent', slot.accentColor || '#bef264');

    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'garage-slot-select';
    selectBtn.dataset.action = 'select';
    selectBtn.dataset.slotId = slot.slotId;
    selectBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    selectBtn.title = `${displayName}（${st.label}）`;

    const dot = document.createElement('span');
    dot.className = 'garage-slot-dot';
    dot.setAttribute('aria-hidden', 'true');

    const info = document.createElement('span');
    info.className = 'garage-slot-info';

    const nameEl = document.createElement('span');
    nameEl.className = 'garage-slot-name';
    nameEl.textContent = displayName;

    const statusEl = document.createElement('span');
    statusEl.className = 'garage-slot-status';
    statusEl.dataset.status = st.key;
    statusEl.textContent = st.label;

    info.append(nameEl, statusEl);
    selectBtn.append(dot, info);
    card.appendChild(selectBtn);

    if (st.isDeployed) {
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
      card.appendChild(toggleBtn);
    }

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
  setDirtyText(submitBotBtn, st.isDeployed ? '热更新到局域网赛场' : '部署到局域网赛场');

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
 * Syncs live header preview badge and hex labels without mutating storage.
 */
function syncPreviewBadges() {
  const name = botNameInput.value.trim() || '我的小蛐蛐';
  const color = botColorInput.value || '#22c55e';
  const accentColor = botAccentInput.value || '#bef264';

  setDirtyText(tankPreviewBadge, name);
  tankPreviewBadge.style.setProperty('--badge-bg', color);
  setDirtyText(botColorHex, color);
  setDirtyText(botAccentHex, accentColor);
}

/**
 * Persists current form editor edits into the active garage slot and updates the garage strip.
 */
function syncDraftPreviewAndSave() {
  syncPreviewBadges();
  if (!garageState) return;
  const active = getActiveSlot(garageState);
  if (!active) return;

  garageState = updateSlot(garageState, active.slotId, {
    name: botNameInput.value,
    author: botAuthorInput.value,
    introTaunt: botIntroInput.value,
    killTaunt: botKillInput.value,
    color: botColorInput.value || '#22c55e',
    accentColor: botAccentInput.value || '#bef264',
    code: botCodeInput.value,
  });
  saveGarage(localStorage, garageState);
  renderGarageStrip(false);
}

/**
 * Hydrates all editor inputs and footer controls from the currently active garage slot.
 */
function hydrateEditorFromActiveSlot() {
  if (!garageState) return;
  const slot = getActiveSlot(garageState);
  if (!slot) return;

  botNameInput.value = slot.name || '';
  botAuthorInput.value = slot.author || '';
  botIntroInput.value = slot.introTaunt || '';
  botKillInput.value = slot.killTaunt || '';
  botColorInput.value = slot.color || '#22c55e';
  botAccentInput.value = slot.accentColor || '#bef264';
  botCodeInput.value = slot.code || '';
  botCodeInput.scrollTop = 0;

  syncCodeGutter();
  updateEditorCursorPos();
  syncPreviewBadges();
  updateFooterControls();
  renderGarageStrip(false);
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
 * Restores persisted sparring preferences (`nameOnly`, `sparringScale`, `sparringMaximized`).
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

  if (sparringMapThemeSelect && savedMapTheme && VALID_SPARRING_MAP_THEMES.has(savedMapTheme)) {
    sparringMapThemeSelect.value = savedMapTheme;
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
    mine: '触发地雷',
    sudden_death: '绝杀电网',
  };
  const causeLabel = causeLabelMap[deathCause.cause] || String(deathCause.cause || '未知');
  const killerLabel = deathCause.selfKill
    ? '自己（误伤/自尽）'
    : deathCause.killerName || deathCause.killerId || '环境';
  const weaponLabel = deathCause.weapon || 'NORMAL';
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
    '    throttle: 1,     // [-1, 1] 前进或倒车油门',
    '    turn: 0,         // [-1, 1] 车体/炮管转向速度',
    '    shoot: false,    // true 尝试发射（受 maxAmmo 与冷却约束）',
    "    taunt: '',       // 可选，最长 14 字符垃圾话气泡（120 tick 冷却）",
    '    debugDraw: [     // 可选，最多 6 个脑回路透视图元',
    "      { type: 'line', x1: state.me.x, y1: state.me.y, x2: 100, y2: 100, color: '#38bdf8' },",
    "      { type: 'circle', x: 100, y: 100, r: 8, color: '#facc15' }",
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

  worker.postMessage({
    type: 'benchmark',
    seq: activeSeq,
    draftBot: {
      id: focusBotId,
      name: draftName,
      author: (botAuthorInput.value || '').trim() || '工坊车手',
      color: botColorInput.value || '#22c55e',
      accentColor: botAccentInput.value || '#bef264',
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
        color: botColorInput.value,
        accentColor: botAccentInput.value,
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
async function uploadSlotToServer(slotId, { refreshRoom = true } = {}) {
  const slot = garageState?.slots?.find((s) => s.slotId === slotId);
  if (!slot) {
    return { ok: false, name: '未知槽位', error: '未找到目标车库槽位' };
  }

  const displayName = (slot.name || '').trim() || '我的小蛐蛐';
  const preferredTeam =
    slot.slotId === garageState?.activeSlotId && botTeamSelect
      ? (botTeamSelect.value || null)
      : undefined;
  const payload = {
    ...(slot.remoteBotId ? { botId: slot.remoteBotId } : {}),
    ...(slot.remoteBotId && slot.editToken ? { editToken: slot.editToken } : {}),
    ...(preferredTeam !== undefined ? { team: preferredTeam } : {}),
    name: displayName,
    author: (slot.author || '').trim() || '工坊车手',
    color: slot.color || '#22c55e',
    accentColor: slot.accentColor || '#bef264',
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

    garageState = updateSlot(garageState, slot.slotId, {
      remoteBotId: assignedId,
      editToken: assignedToken,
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

    if (refreshRoom) {
      await fetchRoomSnapshot();
    }

    return {
      ok: true,
      name: displayName,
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
    if (outcome.status === 404 || outcome.status === 403) {
      fetchRoomSnapshot();
    }
    return;
  }

  if (outcome.queued) {
    setBanner(uploadStatusEl, `当前局激战中！「${outcome.name}」代码已进入热更新队列，将在下一回合生效。`, 'warning');
  } else {
    setBanner(
      uploadStatusEl,
      wasDeployed
        ? `热更新成功！坦克「${outcome.name}」已刷新至局域网赛场。`
        : `部署成功！坦克「${outcome.name}」已上场就绪，可前往观战或继续部署更多坦克。`,
      'success'
    );
  }
}

/**
 * Clones the current editor state into a brand-new garage slot and deploys it independently
 * without ever overwriting the original slot or its remote LAN bot.
 */
async function deployEditorAsNewTank() {
  syncDraftPreviewAndSave();
  const active = getActiveSlot(garageState);
  if (!active) return;

  const { state: nextState, slot: clonedSlot } = cloneSlot(garageState, active.slotId);
  garageState = nextState;
  saveGarage(localStorage, garageState);
  hydrateEditorFromActiveSlot();
  scrollActiveSlotIntoView();

  setBanner(uploadStatusEl, `已另存为新槽位「${clonedSlot.name}」，正在部署到局域网赛场...`, 'neutral');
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
    setBanner(uploadStatusEl, `已另存为新坦克「${outcome.name}」并入列，将在下一回合自动上场。`, 'warning');
  } else {
    setBanner(uploadStatusEl, `已另存为新坦克「${outcome.name}」并部署到局域网赛场！原槽位保持独立不变。`, 'success');
  }
}

/**
 * Deploys or hot-updates every slot in the local garage sequentially with independent IDs/tokens.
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

  setBanner(uploadStatusEl, `正在批量同步车库中 ${total} 辆坦克到局域网赛场...`, 'neutral');

  try {
    for (let i = 0; i < slotIds.length; i++) {
      const outcome = await uploadSlotToServer(slotIds[i], { refreshRoom: false });
      if (outcome.ok) {
        okCount += 1;
        if (outcome.queued) {
          queuedCount += 1;
        }
      } else {
        failedDetails.push(`${outcome.name}（${outcome.error || '失败'}）`);
      }
    }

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
      const created = createSlot(garageState, patch, STARTER_TEMPLATES);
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
  if (garageState && botsList) {
    const reconciled = reconcileGarageWithRoom(garageState, botsList);
    roomMetaBySlotId = reconciled.metaBySlotId || Object.create(null);
    if (reconciled.changed) {
      garageState = reconciled.state;
      saveGarage(localStorage, garageState);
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

  // Tank leaderboard
  const sortedTanks = Array.isArray(room.leaderboard) && room.leaderboard.length > 0
    ? room.leaderboard.filter((b) => b.enabled !== false)
    : [...activeBots].sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || (b.kills ?? 0) - (a.kills ?? 0));

  const tankFrag = document.createDocumentFragment();
  if (sortedTanks.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'muted-text';
    emptyEl.textContent = '暂无参战坦克';
    tankFrag.appendChild(emptyEl);
  } else {
    sortedTanks.slice(0, 8).forEach((bot, idx) => {
      const row = document.createElement('div');
      row.className = 'leaderboard-row';

      const left = document.createElement('div');
      left.className = 'leaderboard-meta';
      const rank = document.createElement('span');
      rank.className = 'mono-num muted-text';
      rank.textContent = `#${idx + 1}`;
      const badge = document.createElement('span');
      badge.className = 'tank-badge';
      badge.style.setProperty('--badge-bg', bot.color || '#38bdf8');
      badge.textContent = bot.name;
      left.append(rank, badge);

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

      const right = document.createElement('span');
      right.className = 'mono-num';
      right.textContent = `${bot.score ?? 0}分 · ${bot.kills ?? 0}杀`;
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

setupDialog(promptDialog);
setupDialog(apiDialog);
setupDialog(battleReportDialog);
aiPromptPreview.textContent = buildAiPromptText();
renderApiDialogBody();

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
        ? `已切换至「${active.name}」（${st.label}，修改后可直接热更新到局域网赛场）。`
        : `已切换至「${active.name}」（本地草稿，点击「部署到局域网赛场」即可参战）。`,
      'neutral'
    );
  } else if (action === 'toggle') {
    toggleSlotEnabledOnServer(slotId);
  }
});

garageNewBtn.addEventListener('click', () => {
  stopBenchmarkWorker();
  resetBattleReportState();
  syncDraftPreviewAndSave();
  const { state: nextState, slot } = createSlot(
    garageState,
    { author: botAuthorInput.value.trim() || '工坊车手' },
    STARTER_TEMPLATES
  );
  garageState = nextState;
  saveGarage(localStorage, garageState);
  hydrateEditorFromActiveSlot();
  scrollActiveSlotIntoView();
  restartSparring(false);
  setBanner(uploadStatusEl, `已在车库新建独立槽位「${slot.name}」，可自由编写并部署参战。`, 'neutral');
});

garageCloneBtn.addEventListener('click', () => {
  stopBenchmarkWorker();
  resetBattleReportState();
  syncDraftPreviewAndSave();
  const active = getActiveSlot(garageState);
  if (!active) return;

  const { state: nextState, slot } = cloneSlot(garageState, active.slotId);
  garageState = nextState;
  saveGarage(localStorage, garageState);
  hydrateEditorFromActiveSlot();
  scrollActiveSlotIntoView();
  restartSparring(false);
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
[botNameInput, botAuthorInput, botIntroInput, botKillInput, botColorInput, botAccentInput].forEach(
  (el) => el.addEventListener('input', syncDraftPreviewAndSave)
);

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

// Boot sequence
initStarterTemplateButtons();
bootGarage();
restoreSparringPreferences();
restartSparring(true);
registerWallet();
fetchRoomSnapshot();
connectArenaWebSocket();
