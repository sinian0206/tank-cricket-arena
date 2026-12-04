/**
 * @fileoverview Pure isomorphic multi-tank garage state store, v1 migration,
 * LAN room reconciliation, and `.js` file import/export helpers.
 *
 * Compatible with both browser ESM and Node.js ESM with zero external or `node:*` dependencies.
 */

import {
  VALID_CHASSIS_STYLES,
  VALID_TREAD_STYLES,
  LEGACY_CHASSIS_ALIASES,
  normalizeChassisStyle,
  normalizeTreadStyle,
  normalizeOptionalHexColor,
  normalizeFactionId,
  normalizeTankNameKey,
  computeTankContentSignature,
} from '../../shared/factions.js';

export const GARAGE_STORAGE_KEY = 'tca_garage_v2';

const LEGACY_DRAFT_KEY = 'tca_workbench_draft_v1';
const LEGACY_BOT_ID_KEY = 'tca_bot_id_v1';
const LEGACY_EDIT_TOKEN_KEY = 'tca_bot_edit_token_v1';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const TCA_META_LINE_RE = /^[ \t]*\/\/[ \t]*@tca-meta[ \t]+(\{[^\n]*\})[ \t]*(?:\n|$)/;

const MAX_NAME_LEN = 24;
const MAX_AUTHOR_LEN = 24;
const MAX_TAUNT_LEN = 14;

const DEFAULT_TANK_NAME = '闪电几何号';
const DEFAULT_AUTHOR = '工坊车手';
const DEFAULT_INTRO_TAUNT = '几何学从不撒谎！';
const DEFAULT_KILL_TAUNT = '计算完毕，下一位！';

const FALLBACK_STARTER_CODE = `function onTick(state, memory, utils) {
  const { me, enemies, bullets, map } = state;
  const threat = utils.predictIncomingBullet(me, bullets, map, 25);
  if (threat) {
    return utils.moveTowardAngle(me, utils.bestEvadeAngle(me, bullets, map));
  }
  const foe = utils.nearest(me, enemies);
  if (!foe) {
    return { throttle: 0, turn: 0.4, shoot: false };
  }
  const wp = utils.findMazeNextStep(me, foe, map);
  return utils.driveTowardPoint(me, wp, {
    shoot: utils.hasLineOfSight(me, foe, map) &&
      Math.abs(utils.angleDiff(me.angle, Math.atan2(foe.y - me.y, foe.x - me.x))) < 0.15,
  });
}`;

/**
 * 10 curated Bauhaus & military enamel chassis `{ color, accentColor }` hex pairs:
 * vermilion, prussian blue, field olive, desert ochre, slate iron, terracotta,
 * teal armor, plum steel, khaki drab, carmine lacquer.
 */
export const GARAGE_PALETTE = Object.freeze([
  Object.freeze({ color: '#c93424', accentColor: '#f2d3a8' }), // Vermilion
  Object.freeze({ color: '#265c8a', accentColor: '#d7e3ee' }), // Prussian Blue
  Object.freeze({ color: '#3b6b50', accentColor: '#d6dfc8' }), // Field Olive
  Object.freeze({ color: '#c48324', accentColor: '#f5e4bc' }), // Desert Ochre
  Object.freeze({ color: '#4c5763', accentColor: '#e0d8c8' }), // Slate Iron
  Object.freeze({ color: '#8f4632', accentColor: '#ecd5c3' }), // Terracotta
  Object.freeze({ color: '#2c7075', accentColor: '#d1e5e3' }), // Teal Armor
  Object.freeze({ color: '#6b4c7a', accentColor: '#e4d8eb' }), // Plum Steel
  Object.freeze({ color: '#6b7042', accentColor: '#e2e0c5' }), // Khaki Drab
  Object.freeze({ color: '#a83c54', accentColor: '#f2d5dc' }), // Carmine Lacquer
]);

let fallbackIdCounter = 0;

/**
 * Generates a browser- and Node-safe unique slot identifier.
 *
 * @param {Set<string>} [existingIds]
 * @return {string}
 */
function generateSlotId(existingIds = null) {
  for (let attempt = 0; attempt < 8; attempt++) {
    fallbackIdCounter += 1;
    let candidate;
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      candidate = `slot-${globalThis.crypto.randomUUID().slice(0, 8)}`;
    } else {
      const rand = Math.random().toString(36).slice(2, 6);
      candidate = `slot-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}-${rand}`;
    }
    if (!existingIds || !existingIds.has(candidate)) {
      return candidate;
    }
  }
  fallbackIdCounter += 1;
  return `slot-${Date.now().toString(36)}-${fallbackIdCounter}`;
}

/**
 * Safely reads a string key from a Web Storage-compatible object.
 *
 * @param {Storage | null | undefined} storage
 * @param {string} key
 * @return {string | null}
 */
function safeGetItem(storage, key) {
  if (!storage || typeof storage.getItem !== 'function') {
    return null;
  }
  try {
    const value = storage.getItem(key);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Validates and normalizes a 6-digit hex color string.
 *
 * @param {unknown} value
 * @param {string} fallback
 * @return {string}
 */
function normalizeHexColor(value, fallback) {
  if (typeof value === 'string' && HEX_COLOR_RE.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  return fallback;
}

/**
 * Normalizes a remote identifier or token to a non-empty string or `null`.
 *
 * @param {unknown} value
 * @return {string | null}
 */
function normalizeOptionalToken(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
}

/**
 * Extracts a safe starter script from `starterTemplates[0]` or falls back to an inline default.
 *
 * @param {Array<{ code?: string }>} starterTemplates
 * @return {string}
 */
function getDefaultStarterCode(starterTemplates) {
  if (Array.isArray(starterTemplates) && starterTemplates.length > 0) {
    const firstCode = starterTemplates[0]?.code;
    if (typeof firstCode === 'string' && firstCode.trim()) {
      return firstCode;
    }
  }
  return FALLBACK_STARTER_CODE;
}

/**
 * Picks the next unused palette color pair (or least-used once all 10 are occupied).
 *
 * @param {Array<{ color?: string }>} slots
 * @return {{ color: string, accentColor: string }}
 */
function pickNextPalettePair(slots) {
  const counts = new Array(GARAGE_PALETTE.length).fill(0);
  if (Array.isArray(slots)) {
    for (const slot of slots) {
      const color = typeof slot?.color === 'string' ? slot.color.trim().toLowerCase() : '';
      const idx = GARAGE_PALETTE.findIndex((pair) => pair.color === color);
      if (idx !== -1) {
        counts[idx] += 1;
      }
    }
  }
  let bestIdx = 0;
  for (let i = 1; i < counts.length; i++) {
    if (counts[i] < counts[bestIdx]) {
      bestIdx = i;
    }
  }
  return GARAGE_PALETTE[bestIdx];
}

/**
 * Builds a guaranteed unique tank name across existing garage slots and optional extra arena names.
 *
 * @param {string} preferredName
 * @param {Array<{ name?: string }>} [existingSlots=[]]
 * @param {Array<string>} [extraNames=[]]
 * @return {string}
 */
export function buildUniqueTankName(preferredName, existingSlots = [], extraNames = []) {
  const used = new Set();
  for (const s of existingSlots || []) {
    const key = normalizeTankNameKey(s?.name);
    if (key) used.add(key);
  }
  for (const n of extraNames || []) {
    const key = normalizeTankNameKey(n);
    if (key) used.add(key);
  }

  const raw = typeof preferredName === 'string' ? preferredName.trim() : '';
  const baseCandidate = (raw || '战车').slice(0, MAX_NAME_LEN).trim() || '战车';
  if (!used.has(normalizeTankNameKey(baseCandidate))) {
    return baseCandidate;
  }

  const stripped = baseCandidate.replace(/\s+#\d+$/, '').trim() || '战车';
  for (let n = 2; n < 1000; n++) {
    const suffix = ` #${n}`;
    const candidate = `${stripped.slice(0, Math.max(1, MAX_NAME_LEN - suffix.length)).trimEnd()}${suffix}`;
    if (!used.has(normalizeTankNameKey(candidate))) {
      return candidate;
    }
  }
  return `${stripped.slice(0, MAX_NAME_LEN - 4)} #999`;
}

/**
 * Checks whether `candidateName` collides (case-insensitive, trimmed) with another slot
 * in the local garage or with another deployed tank on the host arena.
 *
 * @param {{ slots?: Array<object> } | null} state
 * @param {string} slotId
 * @param {string} candidateName
 * @param {Array<object>} [roomBots=[]]
 * @return {{
 *   conflict: boolean,
 *   scope?: 'garage' | 'arena',
 *   conflictSlotId?: string,
 *   conflictBotId?: string,
 *   conflictName?: string,
 *   conflictOwner?: string
 * }}
 */
export function findDuplicateNameConflict(state, slotId, candidateName, roomBots = []) {
  const targetKey = normalizeTankNameKey(candidateName);
  if (!targetKey) {
    return { conflict: false };
  }
  const slots = Array.isArray(state?.slots) ? state.slots : [];
  const currentSlot = slots.find((s) => s.slotId === slotId) || null;

  for (const s of slots) {
    if (s.slotId === slotId) continue;
    if (normalizeTankNameKey(s.name) === targetKey) {
      return {
        conflict: true,
        scope: 'garage',
        conflictSlotId: s.slotId,
        conflictName: s.name,
      };
    }
  }

  if (Array.isArray(roomBots)) {
    for (const bot of roomBots) {
      if (!bot || !bot.id) continue;
      if (currentSlot?.remoteBotId && bot.id === currentSlot.remoteBotId) continue;
      if (normalizeTankNameKey(bot.name) === targetKey) {
        return {
          conflict: true,
          scope: 'arena',
          conflictBotId: bot.id,
          conflictName: bot.name,
          conflictOwner: bot.ownerUsername || bot.author || '',
        };
      }
    }
  }

  return { conflict: false };
}

/**
 * Returns true when a deployed garage slot has local edits (code, name, livery, or team)
 * that have not yet been pushed to the live host arena bot.
 *
 * @param {object | null | undefined} slot
 * @return {boolean}
 */
export function hasUnsyncedLocalChanges(slot) {
  if (!slot || !slot.remoteBotId || !slot.deployedSignature) {
    return false;
  }
  return computeTankContentSignature(slot) !== slot.deployedSignature;
}

/**
 * Builds an unused default slot name (`战车 #N`).
 *
 * @param {Array<{ name?: string }>} existingSlots
 * @param {Array<string>} [extraNames=[]]
 * @return {string}
 */
function buildDefaultNewSlotName(existingSlots, extraNames = []) {
  const used = new Set();
  for (const s of existingSlots || []) {
    const key = normalizeTankNameKey(s?.name);
    if (key) used.add(key);
  }
  for (const n of extraNames || []) {
    const key = normalizeTankNameKey(n);
    if (key) used.add(key);
  }
  let idx = (existingSlots?.length || 0) + 1;
  while (used.has(normalizeTankNameKey(`战车 #${idx}`))) {
    idx += 1;
  }
  return `战车 #${idx}`.slice(0, MAX_NAME_LEN);
}

/**
 * Builds a clean, collision-free clone name capped at 24 characters:
 * `${base} 副本` first, then `${base} #2`, `${base} #3`, ...
 *
 * @param {string} sourceName
 * @param {Array<{ name?: string }>} existingSlots
 * @param {Array<string>} [extraNames=[]]
 * @return {string}
 */
function buildCloneName(sourceName, existingSlots, extraNames = []) {
  const used = new Set();
  for (const s of existingSlots || []) {
    const key = normalizeTankNameKey(s?.name);
    if (key) used.add(key);
  }
  for (const n of extraNames || []) {
    const key = normalizeTankNameKey(n);
    if (key) used.add(key);
  }
  const raw = typeof sourceName === 'string' ? sourceName.trim() : '';
  const stripped = raw.replace(/(?:\s+副本(?:\s*#\d+)?|\s+#\d+)$/, '').trim();
  const base = stripped || '坦克';

  const copySuffix = ' 副本';
  const firstCandidate = `${base.slice(0, Math.max(1, MAX_NAME_LEN - copySuffix.length)).trimEnd()}${copySuffix}`;
  if (!used.has(normalizeTankNameKey(firstCandidate))) {
    return firstCandidate;
  }

  for (let n = 2; n < 1000; n++) {
    const numSuffix = ` #${n}`;
    const candidate = `${base.slice(0, Math.max(1, MAX_NAME_LEN - numSuffix.length)).trimEnd()}${numSuffix}`;
    if (!used.has(normalizeTankNameKey(candidate))) {
      return candidate;
    }
  }
  return `${base.slice(0, MAX_NAME_LEN - 4)} #999`;
}

/**
 * Normalizes a persisted or raw slot entry into the canonical `GarageSlot` shape.
 *
 * @param {unknown} raw
 * @param {number} index
 * @param {Set<string>} usedIds
 * @param {Array<{ code?: string }>} starterTemplates
 * @return {object}
 */
function normalizeSlot(raw, index, usedIds, starterTemplates) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const palette = GARAGE_PALETTE[index % GARAGE_PALETTE.length];

  let slotId = normalizeOptionalToken(obj.slotId);
  if (!slotId || usedIds.has(slotId)) {
    slotId = generateSlotId(usedIds);
  }
  usedIds.add(slotId);

  const rawName = typeof obj.name === 'string' ? obj.name.trim() : '';
  const name = (rawName || (index === 0 ? DEFAULT_TANK_NAME : `战车 #${index + 1}`)).slice(
    0,
    MAX_NAME_LEN
  );

  const author =
    typeof obj.author === 'string'
      ? obj.author.slice(0, MAX_AUTHOR_LEN)
      : DEFAULT_AUTHOR;

  const color = normalizeHexColor(obj.color, palette.color);
  const accentColor = normalizeHexColor(obj.accentColor, palette.accentColor);
  const chassisStyle = normalizeChassisStyle(obj.chassisStyle);
  const treadStyle = normalizeTreadStyle(obj.treadStyle);
  const barrelColor = normalizeOptionalHexColor(obj.barrelColor);
  const bulletColor = normalizeOptionalHexColor(obj.bulletColor);
  const treadColor = normalizeOptionalHexColor(obj.treadColor);
  const team = normalizeFactionId(obj.team);

  const introTaunt =
    typeof obj.introTaunt === 'string' ? obj.introTaunt.slice(0, MAX_TAUNT_LEN) : '';
  const killTaunt =
    typeof obj.killTaunt === 'string' ? obj.killTaunt.slice(0, MAX_TAUNT_LEN) : '';

  const code =
    typeof obj.code === 'string' && obj.code.trim()
      ? obj.code
      : getDefaultStarterCode(starterTemplates);

  const remoteBotId = normalizeOptionalToken(obj.remoteBotId);
  const editToken = remoteBotId ? normalizeOptionalToken(obj.editToken) : null;
  const deployedSignature = remoteBotId ? normalizeOptionalToken(obj.deployedSignature) : null;
  const enabled = obj.enabled !== false;
  const sparringIncluded = obj.sparringIncluded !== false;
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
      ? obj.updatedAt
      : Date.now();

  return {
    slotId,
    name,
    author,
    color,
    accentColor,
    chassisStyle,
    treadStyle,
    barrelColor,
    bulletColor,
    treadColor,
    team,
    introTaunt,
    killTaunt,
    code,
    remoteBotId,
    editToken,
    deployedSignature,
    enabled,
    sparringIncluded,
    updatedAt,
  };
}

/**
 * Seeds a fresh initial slot from `starterTemplates[0]` or a safe fallback.
 *
 * @param {Array<{ name?: string, label?: string, code?: string }>} starterTemplates
 * @return {object}
 */
function createSeedSlot(starterTemplates) {
  const firstTpl = Array.isArray(starterTemplates) ? starterTemplates[0] : null;
  const palette = GARAGE_PALETTE[0];
  const tplName =
    typeof firstTpl?.name === 'string' && firstTpl.name.trim()
      ? firstTpl.name.trim().slice(0, MAX_NAME_LEN)
      : DEFAULT_TANK_NAME;

  return {
    slotId: generateSlotId(),
    name: tplName,
    author: DEFAULT_AUTHOR,
    color: palette.color,
    accentColor: palette.accentColor,
    chassisStyle: 'auto',
    treadStyle: 'auto',
    barrelColor: '',
    bulletColor: '',
    treadColor: '',
    team: null,
    introTaunt: DEFAULT_INTRO_TAUNT,
    killTaunt: DEFAULT_KILL_TAUNT,
    code: getDefaultStarterCode(starterTemplates),
    remoteBotId: null,
    editToken: null,
    deployedSignature: null,
    enabled: true,
    sparringIncluded: true,
    updatedAt: Date.now(),
  };
}

/**
 * Loads the multi-tank garage from `GARAGE_STORAGE_KEY`, migrating legacy v1 workbench storage
 * (`tca_workbench_draft_v1`, `tca_bot_id_v1`, `tca_bot_edit_token_v1`) when v2 is absent,
 * or seeding a fresh starter slot otherwise.
 *
 * @param {Storage | null | undefined} storage
 * @param {Array<{ name?: string, label?: string, code?: string }>} [starterTemplates=[]]
 * @return {{ version: 2, activeSlotId: string, slots: Array<object> }}
 */
export function loadGarage(storage, starterTemplates = []) {
  const rawV2 = safeGetItem(storage, GARAGE_STORAGE_KEY);
  if (rawV2) {
    try {
      const parsed = JSON.parse(rawV2);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.slots) && parsed.slots.length > 0) {
        const usedIds = new Set();
        const slots = parsed.slots.map((slot, idx) =>
          normalizeSlot(slot, idx, usedIds, starterTemplates)
        );
        const requestedActive = typeof parsed.activeSlotId === 'string' ? parsed.activeSlotId : '';
        const activeSlotId = slots.some((s) => s.slotId === requestedActive)
          ? requestedActive
          : slots[0].slotId;
        return {
          version: 2,
          activeSlotId,
          slots,
        };
      }
    } catch {
      // Fall through to legacy migration or starter seed on malformed JSON.
    }
  }

  // Migrate legacy v1 single-bot workbench state if present.
  const legacyDraftRaw = safeGetItem(storage, LEGACY_DRAFT_KEY);
  const legacyBotId = normalizeOptionalToken(safeGetItem(storage, LEGACY_BOT_ID_KEY));
  const legacyEditToken = normalizeOptionalToken(safeGetItem(storage, LEGACY_EDIT_TOKEN_KEY));

  let legacyDraft = null;
  if (legacyDraftRaw) {
    try {
      const parsedDraft = JSON.parse(legacyDraftRaw);
      if (parsedDraft && typeof parsedDraft === 'object' && !Array.isArray(parsedDraft)) {
        legacyDraft = parsedDraft;
      }
    } catch {
      legacyDraft = null;
    }
  }

  if (legacyDraft || legacyBotId) {
    const usedIds = new Set();
    const migratedSlot = normalizeSlot(
      {
        name: legacyDraft?.name,
        author: legacyDraft?.author,
        color: legacyDraft?.color,
        accentColor: legacyDraft?.accentColor,
        introTaunt:
          typeof legacyDraft?.introTaunt === 'string'
            ? legacyDraft.introTaunt
            : DEFAULT_INTRO_TAUNT,
        killTaunt:
          typeof legacyDraft?.killTaunt === 'string'
            ? legacyDraft.killTaunt
            : DEFAULT_KILL_TAUNT,
        code: legacyDraft?.code,
        remoteBotId: legacyBotId,
        editToken: legacyBotId ? legacyEditToken : null,
        enabled: true,
        sparringIncluded: true,
        updatedAt: Date.now(),
      },
      0,
      usedIds,
      starterTemplates
    );
    return {
      version: 2,
      activeSlotId: migratedSlot.slotId,
      slots: [migratedSlot],
    };
  }

  const seeded = createSeedSlot(starterTemplates);
  return {
    version: 2,
    activeSlotId: seeded.slotId,
    slots: [seeded],
  };
}

/**
 * Safely serializes and saves garage state to Web Storage under `GARAGE_STORAGE_KEY`.
 *
 * @param {Storage | null | undefined} storage
 * @param {{ version?: number, activeSlotId: string, slots: Array<object> }} state
 * @return {boolean} True when persisted successfully, false otherwise.
 */
export function saveGarage(storage, state) {
  if (!storage || typeof storage.setItem !== 'function' || !state || !Array.isArray(state.slots)) {
    return false;
  }
  try {
    const payload = {
      version: 2,
      activeSlotId: state.activeSlotId,
      slots: state.slots,
    };
    storage.setItem(GARAGE_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the currently active garage slot, falling back to `slots[0]` when `activeSlotId` is stale.
 *
 * @param {{ activeSlotId?: string, slots?: Array<object> } | null | undefined} state
 * @return {object | null}
 */
export function getActiveSlot(state) {
  if (!state || !Array.isArray(state.slots) || state.slots.length === 0) {
    return null;
  }
  const found = state.slots.find((slot) => slot.slotId === state.activeSlotId);
  return found || state.slots[0];
}

/**
 * Immutably creates a brand-new independent garage slot, selects the next unused palette pair,
 * and switches `activeSlotId` to the created slot.
 *
 * @param {{ version?: number, activeSlotId?: string, slots?: Array<object> }} state
 * @param {object} [partial={}]
 * @param {Array<{ code?: string }>} [starterTemplates=[]]
 * @return {{ state: { version: 2, activeSlotId: string, slots: Array<object> }, slot: object }}
 */
export function createSlot(state, partial = {}, starterTemplates = [], extraNames = []) {
  const existingSlots = Array.isArray(state?.slots) ? state.slots : [];
  const usedIds = new Set(existingSlots.map((s) => s.slotId));
  const palette = pickNextPalettePair(existingSlots);
  const activeSlot = getActiveSlot(state);
  const input = partial && typeof partial === 'object' ? partial : {};

  const name =
    typeof input.name === 'string' && input.name.trim()
      ? buildUniqueTankName(input.name, existingSlots, extraNames)
      : buildDefaultNewSlotName(existingSlots, extraNames);

  const author =
    typeof input.author === 'string'
      ? input.author.slice(0, MAX_AUTHOR_LEN)
      : typeof activeSlot?.author === 'string' && activeSlot.author.trim()
        ? activeSlot.author.slice(0, MAX_AUTHOR_LEN)
        : DEFAULT_AUTHOR;

  const color = normalizeHexColor(input.color, palette.color);
  const accentColor = normalizeHexColor(input.accentColor, palette.accentColor);
  const chassisStyle = normalizeChassisStyle(input.chassisStyle);
  const treadStyle = normalizeTreadStyle(input.treadStyle);
  const barrelColor = normalizeOptionalHexColor(input.barrelColor);
  const bulletColor = normalizeOptionalHexColor(input.bulletColor);
  const treadColor = normalizeOptionalHexColor(input.treadColor);
  const team = normalizeFactionId(input.team);
  const introTaunt =
    typeof input.introTaunt === 'string' ? input.introTaunt.slice(0, MAX_TAUNT_LEN) : '';
  const killTaunt =
    typeof input.killTaunt === 'string' ? input.killTaunt.slice(0, MAX_TAUNT_LEN) : '';
  const code =
    typeof input.code === 'string' && input.code.trim()
      ? input.code
      : getDefaultStarterCode(starterTemplates);

  const slot = {
    slotId: generateSlotId(usedIds),
    name,
    author,
    color,
    accentColor,
    chassisStyle,
    treadStyle,
    barrelColor,
    bulletColor,
    treadColor,
    team,
    introTaunt,
    killTaunt,
    code,
    remoteBotId: null,
    editToken: null,
    deployedSignature: null,
    enabled: true,
    sparringIncluded: true,
    updatedAt: Date.now(),
  };

  return {
    state: {
      version: 2,
      activeSlotId: slot.slotId,
      slots: [...existingSlots, slot],
    },
    slot,
  };
}

/**
 * Immutably deep-clones a target slot's metadata and code into an independent local slot
 * with cleared remote credentials and a clean `${base} 副本` / `#2` / `#3` name (<= 24 chars).
 *
 * @param {{ version?: number, activeSlotId?: string, slots?: Array<object> }} state
 * @param {string} slotId
 * @param {Array<string>} [extraNames=[]]
 * @return {{ state: { version: 2, activeSlotId: string, slots: Array<object> }, slot: object }}
 */
export function cloneSlot(state, slotId, extraNames = []) {
  const existingSlots = Array.isArray(state?.slots) ? state.slots : [];
  const source =
    existingSlots.find((s) => s.slotId === slotId) || getActiveSlot(state);

  if (!source) {
    return createSlot(state, {}, [], extraNames);
  }

  const usedIds = new Set(existingSlots.map((s) => s.slotId));
  const cloneName = buildCloneName(source.name, existingSlots, extraNames);

  const slot = {
    slotId: generateSlotId(usedIds),
    name: cloneName,
    author: typeof source.author === 'string' ? source.author.slice(0, MAX_AUTHOR_LEN) : DEFAULT_AUTHOR,
    color: normalizeHexColor(source.color, GARAGE_PALETTE[0].color),
    accentColor: normalizeHexColor(source.accentColor, GARAGE_PALETTE[0].accentColor),
    chassisStyle: normalizeChassisStyle(source.chassisStyle),
    treadStyle: normalizeTreadStyle(source.treadStyle),
    barrelColor: normalizeOptionalHexColor(source.barrelColor),
    bulletColor: normalizeOptionalHexColor(source.bulletColor),
    treadColor: normalizeOptionalHexColor(source.treadColor),
    team: normalizeFactionId(source.team),
    introTaunt: typeof source.introTaunt === 'string' ? source.introTaunt.slice(0, MAX_TAUNT_LEN) : '',
    killTaunt: typeof source.killTaunt === 'string' ? source.killTaunt.slice(0, MAX_TAUNT_LEN) : '',
    code: typeof source.code === 'string' ? source.code : FALLBACK_STARTER_CODE,
    remoteBotId: null,
    editToken: null,
    deployedSignature: null,
    enabled: true,
    sparringIncluded: true,
    updatedAt: Date.now(),
  };

  return {
    state: {
      version: 2,
      activeSlotId: slot.slotId,
      slots: [...existingSlots, slot],
    },
    slot,
  };
}

/**
 * Immutably removes a slot by `slotId`, seeding 1 fresh default slot whenever the last slot
 * is deleted so `slots.length >= 1` always holds.
 *
 * @param {{ version?: number, activeSlotId?: string, slots?: Array<object> }} state
 * @param {string} slotId
 * @param {Array<{ name?: string, label?: string, code?: string }>} [starterTemplates=[]]
 * @return {{ state: { version: 2, activeSlotId: string, slots: Array<object> }, removedSlot: object | null }}
 */
export function deleteSlot(state, slotId, starterTemplates = []) {
  const existingSlots = Array.isArray(state?.slots) ? state.slots : [];
  const removeIdx = existingSlots.findIndex((s) => s.slotId === slotId);
  if (removeIdx === -1) {
    return {
      state: {
        version: 2,
        activeSlotId: state?.activeSlotId || existingSlots[0]?.slotId || '',
        slots: existingSlots,
      },
      removedSlot: null,
    };
  }

  const removedSlot = existingSlots[removeIdx];
  const remaining = [
    ...existingSlots.slice(0, removeIdx),
    ...existingSlots.slice(removeIdx + 1),
  ];

  if (remaining.length === 0) {
    const seeded = createSeedSlot(starterTemplates);
    return {
      state: {
        version: 2,
        activeSlotId: seeded.slotId,
        slots: [seeded],
      },
      removedSlot,
    };
  }

  let nextActiveSlotId = state?.activeSlotId;
  if (nextActiveSlotId === slotId || !remaining.some((s) => s.slotId === nextActiveSlotId)) {
    const fallbackIdx = Math.min(removeIdx, remaining.length - 1);
    nextActiveSlotId = remaining[fallbackIdx].slotId;
  }

  return {
    state: {
      version: 2,
      activeSlotId: nextActiveSlotId,
      slots: remaining,
    },
    removedSlot,
  };
}

/**
 * Immutably updates fields on the specified slot and refreshes `updatedAt`.
 *
 * @param {{ version?: number, activeSlotId?: string, slots?: Array<object> }} state
 * @param {string} slotId
 * @param {object} patch
 * @return {{ version: 2, activeSlotId: string, slots: Array<object> }}
 */
export function updateSlot(state, slotId, patch) {
  if (!state || !Array.isArray(state.slots) || !patch || typeof patch !== 'object') {
    return state;
  }

  const targetIdx = state.slots.findIndex((slot) => slot.slotId === slotId);
  if (targetIdx === -1) {
    return state;
  }

  const prev = state.slots[targetIdx];
  const nextSlot = {
    ...prev,
    updatedAt: Date.now(),
  };

  if (patch.name !== undefined) {
    nextSlot.name = String(patch.name).slice(0, MAX_NAME_LEN);
  }
  if (patch.author !== undefined) {
    nextSlot.author = String(patch.author).slice(0, MAX_AUTHOR_LEN);
  }
  if (patch.color !== undefined) {
    nextSlot.color = normalizeHexColor(patch.color, prev.color);
  }
  if (patch.accentColor !== undefined) {
    nextSlot.accentColor = normalizeHexColor(patch.accentColor, prev.accentColor);
  }
  if (patch.chassisStyle !== undefined) {
    nextSlot.chassisStyle = normalizeChassisStyle(patch.chassisStyle);
  }
  if (patch.treadStyle !== undefined) {
    nextSlot.treadStyle = normalizeTreadStyle(patch.treadStyle);
  }
  if (patch.barrelColor !== undefined) {
    nextSlot.barrelColor = normalizeOptionalHexColor(patch.barrelColor);
  }
  if (patch.bulletColor !== undefined) {
    nextSlot.bulletColor = normalizeOptionalHexColor(patch.bulletColor);
  }
  if (patch.treadColor !== undefined) {
    nextSlot.treadColor = normalizeOptionalHexColor(patch.treadColor);
  }
  if (patch.team !== undefined) {
    nextSlot.team = normalizeFactionId(patch.team);
  }
  if (patch.introTaunt !== undefined) {
    nextSlot.introTaunt = String(patch.introTaunt).slice(0, MAX_TAUNT_LEN);
  }
  if (patch.killTaunt !== undefined) {
    nextSlot.killTaunt = String(patch.killTaunt).slice(0, MAX_TAUNT_LEN);
  }
  if (patch.code !== undefined) {
    nextSlot.code = String(patch.code);
  }
  if (patch.remoteBotId !== undefined) {
    nextSlot.remoteBotId = normalizeOptionalToken(patch.remoteBotId);
    if (!nextSlot.remoteBotId) {
      nextSlot.editToken = null;
      nextSlot.deployedSignature = null;
    }
  }
  if (patch.editToken !== undefined) {
    nextSlot.editToken = nextSlot.remoteBotId ? normalizeOptionalToken(patch.editToken) : null;
  }
  if (patch.deployedSignature !== undefined) {
    nextSlot.deployedSignature = nextSlot.remoteBotId
      ? normalizeOptionalToken(patch.deployedSignature)
      : null;
  }
  if (patch.enabled !== undefined) {
    nextSlot.enabled = Boolean(patch.enabled);
  }
  if (patch.sparringIncluded !== undefined) {
    nextSlot.sparringIncluded = Boolean(patch.sparringIncluded);
  }

  const nextSlots = state.slots.slice();
  nextSlots[targetIdx] = nextSlot;

  return {
    version: 2,
    activeSlotId: state.activeSlotId,
    slots: nextSlots,
  };
}

/**
 * Immutably switches `activeSlotId` to `slotId` when it exists in `state.slots`.
 *
 * @param {{ version?: number, activeSlotId?: string, slots?: Array<object> }} state
 * @param {string} slotId
 * @return {{ version: 2, activeSlotId: string, slots: Array<object> }}
 */
export function setActiveSlot(state, slotId) {
  if (!state || !Array.isArray(state.slots)) {
    return state;
  }
  if (!state.slots.some((slot) => slot.slotId === slotId)) {
    return state;
  }
  if (state.activeSlotId === slotId) {
    return state;
  }
  return {
    version: 2,
    activeSlotId: slotId,
    slots: state.slots,
  };
}

/**
 * Reconciles local garage slots against the live LAN room roster.
 * Syncs `enabled` state and captures live telemetry for deployed bots, and clears stale
 * `remoteBotId` / `editToken` bindings when a bot was removed by the host or after server restart.
 *
 * @param {{ version?: number, activeSlotId: string, slots: Array<object> }} state
 * @param {Array<object>} [roomBots=[]]
 * @return {{
 *   state: { version: 2, activeSlotId: string, slots: Array<object> },
 *   changed: boolean,
 *   metaBySlotId: Record<string, object | null>
 * }}
 */
export function reconcileGarageWithRoom(state, roomBots = [], options = {}) {
  const slots = Array.isArray(state?.slots) ? state.slots : [];
  const activeAccountId =
    typeof options?.accountId === 'string' && options.accountId.trim()
      ? options.accountId.trim()
      : null;
  const roomMap = new Map();
  const ownedBySlotId = new Map();
  if (Array.isArray(roomBots)) {
    for (const bot of roomBots) {
      if (bot && typeof bot.id === 'string' && bot.id) {
        roomMap.set(bot.id, bot);
        if (activeAccountId && bot.accountId === activeAccountId && bot.slotId) {
          ownedBySlotId.set(bot.slotId, bot);
        }
      }
    }
  }

  const alreadyBoundIds = new Set(
    slots.map((s) => s.remoteBotId).filter((id) => Boolean(id && roomMap.has(id)))
  );

  let changed = false;
  const metaBySlotId = {};
  const nextSlots = new Array(slots.length);

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (!slot.remoteBotId) {
      // Auto-rebind if the active account already has a live arena bot linked to this exact slotId.
      const reboundBot = ownedBySlotId.get(slot.slotId);
      if (reboundBot && !alreadyBoundIds.has(reboundBot.id)) {
        alreadyBoundIds.add(reboundBot.id);
        const liveEnabled = reboundBot.enabled !== false;
        changed = true;
        metaBySlotId[slot.slotId] = {
          id: reboundBot.id,
          enabled: liveEnabled,
          score: Number(reboundBot.score ?? reboundBot.stats?.score ?? 0),
          wins: Number(reboundBot.wins ?? reboundBot.stats?.wins ?? 0),
          kills: Number(reboundBot.kills ?? reboundBot.stats?.kills ?? 0),
          hasPendingCode: Boolean(reboundBot.hasPendingCode),
          overheated: Boolean(reboundBot.overheated),
          avgTickMs: Number(reboundBot.avgTickMs ?? 0),
        };
        nextSlots[i] = {
          ...slot,
          remoteBotId: reboundBot.id,
          enabled: liveEnabled,
          updatedAt: Date.now(),
        };
        continue;
      }
      metaBySlotId[slot.slotId] = null;
      nextSlots[i] = slot;
      continue;
    }

    const liveBot = roomMap.get(slot.remoteBotId);
    if (liveBot) {
      const liveEnabled = liveBot.enabled !== false;
      metaBySlotId[slot.slotId] = {
        id: liveBot.id,
        enabled: liveEnabled,
        score: Number(liveBot.score ?? liveBot.stats?.score ?? 0),
        wins: Number(liveBot.wins ?? liveBot.stats?.wins ?? 0),
        kills: Number(liveBot.kills ?? liveBot.stats?.kills ?? 0),
        hasPendingCode: Boolean(liveBot.hasPendingCode),
        overheated: Boolean(liveBot.overheated),
        avgTickMs: Number(liveBot.avgTickMs ?? 0),
      };

      if (slot.enabled !== liveEnabled) {
        changed = true;
        nextSlots[i] = {
          ...slot,
          enabled: liveEnabled,
          updatedAt: Date.now(),
        };
      } else {
        nextSlots[i] = slot;
      }
    } else {
      // Bot no longer exists on the LAN host (deleted or host restarted): detach cleanly.
      changed = true;
      metaBySlotId[slot.slotId] = null;
      nextSlots[i] = {
        ...slot,
        remoteBotId: null,
        editToken: null,
        deployedSignature: null,
        updatedAt: Date.now(),
      };
    }
  }

  if (!changed) {
    return {
      state,
      changed: false,
      metaBySlotId,
    };
  }

  return {
    state: {
      version: 2,
      activeSlotId: state.activeSlotId,
      slots: nextSlots,
    },
    changed: true,
    metaBySlotId,
  };
}

/**
 * Serializes a garage slot into a self-contained `.js` file with a leading `// @tca-meta` header.
 *
 * @param {object} slot
 * @return {string}
 */
export function serializeSlotToJsFile(slot) {
  const meta = {
    name: typeof slot?.name === 'string' ? slot.name.trim().slice(0, MAX_NAME_LEN) : '',
    author: typeof slot?.author === 'string' ? slot.author.trim().slice(0, MAX_AUTHOR_LEN) : '',
    color: normalizeHexColor(slot?.color, GARAGE_PALETTE[0].color),
    accentColor: normalizeHexColor(slot?.accentColor, GARAGE_PALETTE[0].accentColor),
    chassisStyle: normalizeChassisStyle(slot?.chassisStyle),
    treadStyle: normalizeTreadStyle(slot?.treadStyle),
    barrelColor: normalizeOptionalHexColor(slot?.barrelColor),
    bulletColor: normalizeOptionalHexColor(slot?.bulletColor),
    treadColor: normalizeOptionalHexColor(slot?.treadColor),
    introTaunt: typeof slot?.introTaunt === 'string' ? slot.introTaunt.trim().slice(0, MAX_TAUNT_LEN) : '',
    killTaunt: typeof slot?.killTaunt === 'string' ? slot.killTaunt.trim().slice(0, MAX_TAUNT_LEN) : '',
  };
  return `// @tca-meta ${JSON.stringify(meta)}\n${String(slot?.code || '').trimEnd()}\n`;
}

/**
 * Sanitizes a `.js` filename into a readable tank name stem.
 *
 * @param {unknown} filename
 * @return {string}
 */
function sanitizeFilenameStem(filename) {
  if (typeof filename !== 'string') {
    return '导入坦克';
  }
  const base = filename.replace(/^.*[\\/]/, '').replace(/\.m?js$/i, '');
  const cleaned = base
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LEN);
  return cleaned || '导入坦克';
}

/**
 * Parses an imported `.js` bot file into a validated slot patch, extracting optional
 * leading `// @tca-meta {...}` JSON metadata and stripping that header line from `code`.
 *
 * @param {string} filename
 * @param {string} rawText
 * @return {{
 *   name: string,
 *   author?: string,
 *   color?: string,
 *   accentColor?: string,
 *   introTaunt?: string,
 *   killTaunt?: string,
 *   code: string
 * }}
 */
export function parseJsFileToSlotPatch(filename, rawText) {
  const safeFileLabel = typeof filename === 'string' && filename.trim() ? filename.trim() : '未命名.js';
  if (typeof rawText !== 'string') {
    throw new Error(`导入失败：文件「${safeFileLabel}」内容为空或无法读取`);
  }

  const normalizedText = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let body = normalizedText;
  const patch = {};

  const metaMatch = normalizedText.match(TCA_META_LINE_RE);
  if (metaMatch) {
    try {
      const parsed = JSON.parse(metaMatch[1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = normalizedText.slice(metaMatch[0].length);

        if (typeof parsed.name === 'string' && parsed.name.trim()) {
          patch.name = parsed.name.trim().slice(0, MAX_NAME_LEN);
        }
        if (typeof parsed.author === 'string') {
          patch.author = parsed.author.trim().slice(0, MAX_AUTHOR_LEN);
        }
        if (typeof parsed.color === 'string' && HEX_COLOR_RE.test(parsed.color.trim())) {
          patch.color = parsed.color.trim().toLowerCase();
        }
        if (typeof parsed.accentColor === 'string' && HEX_COLOR_RE.test(parsed.accentColor.trim())) {
          patch.accentColor = parsed.accentColor.trim().toLowerCase();
        }
        if (typeof parsed.chassisStyle === 'string') {
          const cleanChassis = parsed.chassisStyle.trim().toLowerCase();
          const mappedChassis = LEGACY_CHASSIS_ALIASES[cleanChassis] || cleanChassis;
          if (mappedChassis && VALID_CHASSIS_STYLES.has(mappedChassis)) {
            patch.chassisStyle = mappedChassis;
          }
        }
        if (typeof parsed.treadStyle === 'string') {
          const cleanTread = parsed.treadStyle.trim().toLowerCase();
          if (cleanTread && VALID_TREAD_STYLES.has(cleanTread)) {
            patch.treadStyle = cleanTread;
          }
        }
        if (typeof parsed.barrelColor === 'string') {
          const trimmedBarrel = parsed.barrelColor.trim();
          if (trimmedBarrel === '' || trimmedBarrel.toLowerCase() === 'auto') {
            patch.barrelColor = '';
          } else if (HEX_COLOR_RE.test(trimmedBarrel)) {
            patch.barrelColor = trimmedBarrel.toLowerCase();
          }
        }
        if (typeof parsed.bulletColor === 'string') {
          const trimmedBullet = parsed.bulletColor.trim();
          if (trimmedBullet === '' || trimmedBullet.toLowerCase() === 'auto') {
            patch.bulletColor = '';
          } else if (HEX_COLOR_RE.test(trimmedBullet)) {
            patch.bulletColor = trimmedBullet.toLowerCase();
          }
        }
        if (typeof parsed.treadColor === 'string') {
          const trimmedTreadColor = parsed.treadColor.trim();
          if (trimmedTreadColor === '' || trimmedTreadColor.toLowerCase() === 'auto') {
            patch.treadColor = '';
          } else if (HEX_COLOR_RE.test(trimmedTreadColor)) {
            patch.treadColor = trimmedTreadColor.toLowerCase();
          }
        }
        if (typeof parsed.introTaunt === 'string') {
          patch.introTaunt = parsed.introTaunt.trim().slice(0, MAX_TAUNT_LEN);
        }
        if (typeof parsed.killTaunt === 'string') {
          patch.killTaunt = parsed.killTaunt.trim().slice(0, MAX_TAUNT_LEN);
        }
      }
    } catch {
      // Malformed @tca-meta header is ignored so valid JS code still imports cleanly.
    }
  }

  const code = body.trimEnd();
  if (!code.trim()) {
    throw new Error(`导入失败：文件「${safeFileLabel}」的脚本代码为空`);
  }

  return {
    ...patch,
    name: patch.name || sanitizeFilenameStem(filename),
    code,
  };
}

/**
 * Hydrates a normalized multi-tank garage from a host account's persisted slots.
 * If the host account has no slots yet, keeps `fallbackState` (or seeds a starter slot).
 *
 * @param {{ activeSlotId?: string | null, slots?: Array<object>, username?: string } | null} remoteAccount
 * @param {Array<{ name?: string, label?: string, code?: string }>} [starterTemplates=[]]
 * @param {{ version?: number, activeSlotId?: string, slots?: Array<object> } | null} [fallbackState=null]
 * @return {{ version: 2, activeSlotId: string, slots: Array<object> }}
 */
export function hydrateGarageFromAccount(remoteAccount, starterTemplates = [], fallbackState = null) {
  const remoteSlots = Array.isArray(remoteAccount?.slots) ? remoteAccount.slots : [];
  if (remoteSlots.length > 0) {
    const usedIds = new Set();
    const rawNormalized = remoteSlots.map((slot, idx) =>
      normalizeSlot(slot, idx, usedIds, starterTemplates)
    );
    // Guarantee strict name uniqueness within the restored garage (deployed bots keep their canonical names first).
    const usedNameKeys = new Set();
    const slots = rawNormalized.map((slot) => {
      const key = normalizeTankNameKey(slot.name);
      if (slot.remoteBotId && key && !usedNameKeys.has(key)) {
        usedNameKeys.add(key);
        return slot;
      }
      return slot;
    });
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (slot.remoteBotId) continue;
      const key = normalizeTankNameKey(slot.name);
      if (usedNameKeys.has(key)) {
        const uniqueName = buildUniqueTankName(slot.name, slots.slice(0, i), Array.from(usedNameKeys));
        slots[i] = { ...slot, name: uniqueName };
        usedNameKeys.add(normalizeTankNameKey(uniqueName));
      } else if (key) {
        usedNameKeys.add(key);
      }
    }

    const requestedActive =
      typeof remoteAccount?.activeSlotId === 'string' ? remoteAccount.activeSlotId : '';
    const activeSlotId = slots.some((s) => s.slotId === requestedActive)
      ? requestedActive
      : slots[0].slotId;
    return {
      version: 2,
      activeSlotId,
      slots,
    };
  }
  if (fallbackState && Array.isArray(fallbackState.slots) && fallbackState.slots.length > 0) {
    return fallbackState;
  }
  const seeded = createSeedSlot(starterTemplates);
  if (typeof remoteAccount?.username === 'string' && remoteAccount.username.trim()) {
    seeded.author = remoteAccount.username.trim().slice(0, MAX_AUTHOR_LEN);
  }
  return {
    version: 2,
    activeSlotId: seeded.slotId,
    slots: [seeded],
  };
}

/**
 * Opens or updates a slot in the garage from an inspected host arena bot so clicking
 * any tank on the host lets the user immediately inspect and edit its script & livery.
 *
 * Reuses an existing slot by `remoteBotId`, `slotId`, or (when editable) unbound same-name slot
 * so clicking "改代码" never creates duplicate same-name slots.
 *
 * @param {{ version?: number, activeSlotId?: string, slots?: Array<object> }} state
 * @param {{ bot: object, code: string, editToken?: string | null, editable?: boolean, deployedSignature?: string | null }} inspected
 * @param {Array<{ code?: string }>} [starterTemplates=[]]
 * @param {Array<string>} [extraNames=[]]
 * @return {{ state: { version: 2, activeSlotId: string, slots: Array<object> }, slot: object, linkedExisting: boolean }}
 */
export function openInspectedBotInGarage(state, inspected, starterTemplates = [], extraNames = []) {
  const bot = inspected?.bot;
  const code = typeof inspected?.code === 'string' ? inspected.code : '';
  if (!bot || !bot.id) {
    return { state, slot: getActiveSlot(state), linkedExisting: false };
  }

  const existingSlots = Array.isArray(state?.slots) ? state.slots : [];
  let linked = existingSlots.find((s) => s.remoteBotId === bot.id) || null;
  if (!linked && inspected.editable && bot.slotId) {
    linked = existingSlots.find((s) => s.slotId === bot.slotId && (!s.remoteBotId || s.remoteBotId === bot.id)) || null;
  }
  if (!linked && inspected.editable) {
    const botNameKey = normalizeTankNameKey(bot.name);
    linked =
      existingSlots.find((s) => !s.remoteBotId && normalizeTankNameKey(s.name) === botNameKey) || null;
  }

  const patch = {
    name: bot.name,
    author: bot.author,
    color: bot.color,
    accentColor: bot.accentColor,
    chassisStyle: bot.chassisStyle,
    treadStyle: bot.treadStyle,
    barrelColor: bot.barrelColor || '',
    bulletColor: bot.bulletColor || '',
    treadColor: bot.treadColor || '',
    team: bot.team ?? null,
    introTaunt: bot.introTaunt || '',
    killTaunt: bot.killTaunt || '',
    code,
    enabled: bot.enabled !== false,
  };
  const signature =
    typeof inspected.deployedSignature === 'string' && inspected.deployedSignature.trim()
      ? inspected.deployedSignature.trim()
      : computeTankContentSignature(patch);

  if (linked) {
    const updatedState = updateSlot(
      setActiveSlot(state, linked.slotId),
      linked.slotId,
      {
        ...patch,
        ...(inspected.editable
          ? {
              remoteBotId: bot.id,
              ...(inspected.editToken ? { editToken: inspected.editToken } : {}),
              deployedSignature: signature,
            }
          : {}),
      }
    );
    return {
      state: updatedState,
      slot: getActiveSlot(updatedState),
      linkedExisting: true,
    };
  }

  const created = createSlot(
    state,
    {
      ...patch,
      name: inspected.editable
        ? buildUniqueTankName(bot.name, existingSlots, [])
        : buildCloneName(bot.name, existingSlots, extraNames),
    },
    starterTemplates,
    inspected.editable ? [] : extraNames
  );
  if (inspected.editable && inspected.editToken) {
    const boundState = updateSlot(created.state, created.slot.slotId, {
      remoteBotId: bot.id,
      editToken: inspected.editToken,
      deployedSignature: signature,
      enabled: bot.enabled !== false,
    });
    return {
      state: boundState,
      slot: getActiveSlot(boundState),
      linkedExisting: false,
    };
  }
  return {
    state: created.state,
    slot: created.slot,
    linkedExisting: false,
  };
}
