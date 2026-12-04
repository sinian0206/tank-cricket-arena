/**
 * @fileoverview Shared multi-faction metadata, real-world + classic 2D tank chassis & tread
 * style catalogs, and visual normalization helpers used by the server room scheduler,
 * host account store, simulation engine, Canvas 2D renderer, and browser UIs.
 * Zero `node:*` imports so this module is 100% isomorphic between Node.js and browsers.
 */

const OPTIONAL_HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const FACTIONS = Object.freeze([
  Object.freeze({
    id: 'red',
    name: '红队',
    shortName: '红',
    color: '#c93424',
    halo: '#d9381e',
    softBg: 'rgba(201, 52, 36, 0.14)',
  }),
  Object.freeze({
    id: 'blue',
    name: '蓝队',
    shortName: '蓝',
    color: '#235789',
    halo: '#2c6aa0',
    softBg: 'rgba(35, 87, 137, 0.14)',
  }),
  Object.freeze({
    id: 'gold',
    name: '金队',
    shortName: '金',
    color: '#b87314',
    halo: '#cf871e',
    softBg: 'rgba(184, 115, 20, 0.14)',
  }),
  Object.freeze({
    id: 'green',
    name: '绿队',
    shortName: '绿',
    color: '#2f6f4e',
    halo: '#3d8b63',
    softBg: 'rgba(47, 111, 78, 0.14)',
  }),
  Object.freeze({
    id: 'purple',
    name: '紫队',
    shortName: '紫',
    color: '#6b4984',
    halo: '#835aa1',
    softBg: 'rgba(107, 73, 132, 0.14)',
  }),
  Object.freeze({
    id: 'orange',
    name: '橙队',
    shortName: '橙',
    color: '#c85a17',
    halo: '#df6c24',
    softBg: 'rgba(200, 90, 23, 0.14)',
  }),
]);

export const FACTIONS_BY_ID = new Map(FACTIONS.map((f) => [f.id, f]));
export const VALID_FACTION_IDS = new Set(FACTIONS.map((f) => f.id));

/**
 * Normalizes a faction identifier to a known faction ID or `null` (auto-assign).
 *
 * @param {unknown} rawValue
 * @returns {string | null}
 */
export function normalizeFactionId(rawValue) {
  if (rawValue === null || rawValue === undefined) {
    return null;
  }
  const normalized = String(rawValue).trim().toLowerCase();
  if (!normalized || normalized === 'auto' || normalized === 'none') {
    return null;
  }
  return VALID_FACTION_IDS.has(normalized) ? normalized : null;
}

/**
 * Returns display metadata for a faction ID, with a deterministic fallback for custom IDs.
 *
 * @param {unknown} teamId
 * @returns {{ id: string, name: string, shortName: string, color: string, halo: string, softBg: string } | null}
 */
export function getFactionMeta(teamId) {
  if (typeof teamId !== 'string') return null;
  const key = teamId.trim().toLowerCase();
  if (!key) return null;
  const known = FACTIONS_BY_ID.get(key);
  if (known) return known;

  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  const fallback = FACTIONS[Math.abs(hash) % FACTIONS.length];
  return {
    id: key,
    name: `${key.toUpperCase()}队`,
    shortName: key.slice(0, 2).toUpperCase(),
    color: fallback.color,
    halo: fallback.halo,
    softBg: fallback.softBg,
  };
}

/**
 * 9 crisp 2D top-down tank chassis silhouettes (1 restored original Classic + 8 real-world
 * iconic armored vehicles), each engineered with an independently rotating turret layer.
 */
export const TANK_CHASSIS_STYLES = Object.freeze([
  Object.freeze({
    id: 'classic',
    name: '经典款',
    desc: '初代复古坦克：双履带、圆角高光车体、圆形穹顶炮塔与套环主炮',
  }),
  Object.freeze({
    id: 'abrams',
    name: 'M1A2 艾布拉姆斯',
    desc: '宽体斜角复合装甲车体、棱角长楔形炮塔与 120mm 抽烟筒滑膛炮',
  }),
  Object.freeze({
    id: 'leopard',
    name: '豹 2A7',
    desc: '德系箭簇形锐利附加楔形炮塔装甲、双散热格栅与超长 L/55 滑膛炮',
  }),
  Object.freeze({
    id: 't90m',
    name: 'T-90M 突破',
    desc: '低矮紧凑车体、菱形“化石”爆反焊接炮塔与车尾双副油桶',
  }),
  Object.freeze({
    id: 'ztz99a',
    name: 'ZTZ-99A 主战',
    desc: '中系箭形复合楔形炮塔、激光压制观瞄桅杆与 125mm 滑膛主炮',
  }),
  Object.freeze({
    id: 'tiger',
    name: '虎式 I 重坦',
    desc: '二战德系经典方正重甲车体、马蹄形厚重炮塔与 88mm 炮口制退器',
  }),
  Object.freeze({
    id: 'merkava',
    name: '梅卡瓦 Mk.4',
    desc: '前置引擎散热百叶格栅、后置流线飞碟形低矮炮塔与尾篮护甲',
  }),
  Object.freeze({
    id: 'challenger',
    name: '挑战者 2',
    desc: '英系厚重乔巴姆阶梯式复合炮塔、加厚装甲侧裙与长身管线膛炮',
  }),
  Object.freeze({
    id: 'leclerc',
    name: '勒克莱尔',
    desc: '法系模块化多面体炮塔、紧凑轻量化车体与自动装弹机尾舱',
  }),
]);

/**
 * Legacy sci-fi chassis ID aliases mapped cleanly onto the real-world catalog so previously
 * saved `.js` files or persisted slots continue to load without breaking.
 */
export const LEGACY_CHASSIS_ALIASES = Object.freeze({
  vanguard: 'abrams',
  colossus: 'tiger',
  viper: 'leclerc',
  mortar: 'challenger',
  prism: 'ztz99a',
  diesel: 't90m',
  shogun: 'leopard',
  aegis: 'merkava',
});

export const TANK_CHASSIS_STYLES_BY_ID = new Map(TANK_CHASSIS_STYLES.map((s) => [s.id, s]));
export const VALID_CHASSIS_STYLES = new Set([
  ...TANK_CHASSIS_STYLES.map((s) => s.id),
  'auto',
]);

/**
 * Normalizes a requested chassis style to one of the 9 concrete IDs or `'auto'`.
 * Transparently migrates legacy sci-fi style IDs to their real-world counterparts.
 *
 * @param {unknown} rawValue
 * @returns {string}
 */
export function normalizeChassisStyle(rawValue) {
  if (typeof rawValue !== 'string') {
    return 'auto';
  }
  const clean = rawValue.trim().toLowerCase();
  if (!clean || clean === 'auto') {
    return 'auto';
  }
  const mapped = LEGACY_CHASSIS_ALIASES[clean] || clean;
  return TANK_CHASSIS_STYLES_BY_ID.has(mapped) ? mapped : 'auto';
}

/**
 * Returns display metadata for a concrete tank chassis style ID.
 *
 * @param {unknown} styleId
 * @returns {{ id: string, name: string, desc: string } | null}
 */
export function getChassisStyleMeta(styleId) {
  if (typeof styleId !== 'string') return null;
  const clean = styleId.trim().toLowerCase();
  const mapped = LEGACY_CHASSIS_ALIASES[clean] || clean;
  return TANK_CHASSIS_STYLES_BY_ID.get(mapped) || null;
}

/**
 * Resolves a concrete tank chassis style ID from the 9-style catalog.
 * When `requested` is `'auto'` or missing/invalid, deterministically picks a style
 * using `(seedOrId, slotIndex)` with a coprime stride so consecutive slots 0..8 in
 * a bout receive all 9 distinct visual silhouettes without collisions.
 *
 * @param {unknown} requested Requested chassis style ID or `'auto'`.
 * @param {number | string} [seedOrId=0] Deterministic bout seed or bot identifier.
 * @param {number} [slotIndex=0] Zero-based combatant slot index within the bout.
 * @returns {string} Concrete chassis style ID.
 */
export function resolveChassisStyle(requested, seedOrId = 0, slotIndex = 0) {
  if (typeof requested === 'string') {
    const clean = requested.trim().toLowerCase();
    const mapped = LEGACY_CHASSIS_ALIASES[clean] || clean;
    if (mapped && mapped !== 'auto' && TANK_CHASSIS_STYLES_BY_ID.has(mapped)) {
      return mapped;
    }
  }

  const key = String(seedOrId ?? '0');
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const base = (hash >>> 0) % TANK_CHASSIS_STYLES.length;
  const slot = Number.isFinite(Number(slotIndex)) ? Math.trunc(Number(slotIndex)) : 0;
  // Stride 2 is coprime to 9 so slotIndex 0..8 cycles through all 9 unique styles.
  const idx =
    (((base + slot * 2) % TANK_CHASSIS_STYLES.length) + TANK_CHASSIS_STYLES.length) %
    TANK_CHASSIS_STYLES.length;
  return TANK_CHASSIS_STYLES[idx].id;
}

/**
 * 7 refined 2D tread trail styles shared across the garage, arena server,
 * simulation snapshots, and Canvas 2D renderer.
 */
export const TANK_TREAD_STYLES = Object.freeze([
  Object.freeze({
    id: 'classic',
    name: '经典履带',
    desc: '哑光机械双排履带压痕',
  }),
  Object.freeze({
    id: 'neon',
    name: '战术航线',
    desc: '利落克制的双轨彩色印刷标线',
  }),
  Object.freeze({
    id: 'spark',
    name: '金属火花',
    desc: '转向摩擦迸发的微粒火星点缀',
  }),
  Object.freeze({
    id: 'frost',
    name: '白霜印记',
    desc: '素雅冷白细碎结晶履迹',
  }),
  Object.freeze({
    id: 'flame',
    name: '焦灼履印',
    desc: '深赭焦痕与微弱火星轨迹',
  }),
  Object.freeze({
    id: 'pixel',
    name: '制图刻度',
    desc: '精密几何短段方格航迹',
  }),
  Object.freeze({
    id: 'stealth',
    name: '轻烟残迹',
    desc: '淡雅半透明尘雾残影轨迹',
  }),
]);

export const TANK_TREAD_STYLES_BY_ID = new Map(TANK_TREAD_STYLES.map((s) => [s.id, s]));
export const VALID_TREAD_STYLES = new Set([
  ...TANK_TREAD_STYLES.map((s) => s.id),
  'auto',
]);

/**
 * Normalizes a requested tread trail style to one of the 7 concrete IDs or `'auto'`.
 *
 * @param {unknown} rawValue
 * @returns {string}
 */
export function normalizeTreadStyle(rawValue) {
  if (typeof rawValue !== 'string') {
    return 'auto';
  }
  const clean = rawValue.trim().toLowerCase();
  if (!clean || clean === 'auto') {
    return 'auto';
  }
  return TANK_TREAD_STYLES_BY_ID.has(clean) ? clean : 'auto';
}

/**
 * Returns display metadata for a concrete tank tread trail style ID.
 *
 * @param {unknown} styleId
 * @returns {{ id: string, name: string, desc: string } | null}
 */
export function getTreadStyleMeta(styleId) {
  if (typeof styleId !== 'string') return null;
  return TANK_TREAD_STYLES_BY_ID.get(styleId.trim().toLowerCase()) || null;
}

/**
 * Resolves a concrete tank tread trail style ID from the 7-style catalog.
 * When `requested` is `'auto'` or missing/invalid, deterministically picks a style
 * using `(seedOrId, slotIndex)` with a coprime stride so consecutive slots 0..6 in
 * a bout receive all 7 distinct tread trails without collisions.
 *
 * @param {unknown} requested Requested tread style ID or `'auto'`.
 * @param {number | string} [seedOrId=0] Deterministic bout seed or bot identifier.
 * @param {number} [slotIndex=0] Zero-based combatant slot index within the bout.
 * @returns {string} Concrete tread style ID.
 */
export function resolveTreadStyle(requested, seedOrId = 0, slotIndex = 0) {
  if (typeof requested === 'string') {
    const clean = requested.trim().toLowerCase();
    if (clean && clean !== 'auto' && TANK_TREAD_STYLES_BY_ID.has(clean)) {
      return clean;
    }
  }

  const key = `${String(seedOrId ?? '0')}:tread`;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const base = (hash >>> 0) % TANK_TREAD_STYLES.length;
  const slot = Number.isFinite(Number(slotIndex)) ? Math.trunc(Number(slotIndex)) : 0;
  // Stride 2 is coprime to 7 so slotIndex 0..6 cycles through all 7 unique tread styles.
  const idx =
    (((base + slot * 2) % TANK_TREAD_STYLES.length) + TANK_TREAD_STYLES.length) %
    TANK_TREAD_STYLES.length;
  return TANK_TREAD_STYLES[idx].id;
}

/**
 * Curated museum-grade Bauhaus & military enamel tank liveries (zero garish neon).
 */
export const CURATED_TANK_LIVERIES = Object.freeze([
  Object.freeze({ color: '#c93424', accentColor: '#f2d3a8', barrelColor: '#3a3d40', bulletColor: '#d9381e', treadColor: '#7a6c5d' }),
  Object.freeze({ color: '#265c8a', accentColor: '#d7e3ee', barrelColor: '#2d3740', bulletColor: '#1f649e', treadColor: '#667582' }),
  Object.freeze({ color: '#3b6b50', accentColor: '#d6dfc8', barrelColor: '#2c3630', bulletColor: '#2c7a52', treadColor: '#637065' }),
  Object.freeze({ color: '#c48324', accentColor: '#f5e4bc', barrelColor: '#3d372e', bulletColor: '#d48216', treadColor: '#827158' }),
  Object.freeze({ color: '#4c5763', accentColor: '#e0d8c8', barrelColor: '#282c30', bulletColor: '#c94a2e', treadColor: '#6b6a65' }),
  Object.freeze({ color: '#8f4632', accentColor: '#ecd5c3', barrelColor: '#382f2b', bulletColor: '#c44626', treadColor: '#7a6458' }),
  Object.freeze({ color: '#2c7075', accentColor: '#d1e5e3', barrelColor: '#263638', bulletColor: '#1d7d85', treadColor: '#5b7273' }),
  Object.freeze({ color: '#6b4c7a', accentColor: '#e4d8eb', barrelColor: '#332c38', bulletColor: '#7d4c96', treadColor: '#6e6373' }),
  Object.freeze({ color: '#6b7042', accentColor: '#e2e0c5', barrelColor: '#333628', bulletColor: '#b37a1e', treadColor: '#6d6d56' }),
  Object.freeze({ color: '#a83c54', accentColor: '#f2d5dc', barrelColor: '#382a2e', bulletColor: '#c73454', treadColor: '#786268' }),
]);

/**
 * Sanitizes an optional custom `#rrggbb` hex color override.
 * Returns lowercase `#rrggbb` when valid, or `''` for empty, `'auto'`, or invalid inputs.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeOptionalHexColor(raw) {
  if (typeof raw !== 'string') {
    return '';
  }
  const clean = raw.trim();
  if (!clean || clean.toLowerCase() === 'auto') {
    return '';
  }
  return OPTIONAL_HEX_COLOR_RE.test(clean) ? clean.toLowerCase() : '';
}

/**
 * Normalizes a tank name for case-insensitive, whitespace-collapsed uniqueness comparison.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeTankNameKey(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Formats a concise human-readable 4-char tag (e.g. `#a5e9`) for matching garage slots
 * with their corresponding live host arena bots.
 *
 * @param {unknown} botId
 * @returns {string}
 */
export function formatBotShortId(botId) {
  if (typeof botId !== 'string') return '';
  const clean = botId.trim();
  if (!clean) return '';
  const core = clean.replace(/^bot-/i, '');
  return `#${core.slice(0, 4)}`;
}

/**
 * Computes a deterministic, zero-dependency 16-hex-char content fingerprint for a tank's
 * deployable payload (metadata, livery, team, taunts, and script code).
 * Works identically in Node.js and plain-HTTP LAN browsers so the UI can accurately detect
 * unsynced local edits (`有改动·待更新`).
 *
 * @param {object | null | undefined} tank
 * @returns {string}
 */
export function computeTankContentSignature(tank) {
  if (!tank || typeof tank !== 'object') return '';
  const canonical = JSON.stringify([
    typeof tank.name === 'string' ? tank.name.trim().slice(0, 24) : '',
    typeof tank.author === 'string' ? tank.author.trim().slice(0, 24) : '',
    typeof tank.color === 'string' ? tank.color.trim().toLowerCase() : '',
    typeof tank.accentColor === 'string' ? tank.accentColor.trim().toLowerCase() : '',
    normalizeChassisStyle(tank.chassisStyle),
    normalizeTreadStyle(tank.treadStyle),
    normalizeOptionalHexColor(tank.barrelColor),
    normalizeOptionalHexColor(tank.bulletColor),
    normalizeOptionalHexColor(tank.treadColor),
    normalizeFactionId(tank.team) || '',
    typeof tank.introTaunt === 'string' ? tank.introTaunt.trim().slice(0, 14) : '',
    typeof tank.killTaunt === 'string' ? tank.killTaunt.trim().slice(0, 14) : '',
    typeof tank.code === 'string' ? tank.code.replace(/\r\n?/g, '\n') : '',
  ]);

  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i += 1) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}
