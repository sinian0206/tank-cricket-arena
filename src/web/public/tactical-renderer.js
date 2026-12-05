/**
 * @fileoverview Refactored high-FPS 2D top-down architectural tabletop Canvas renderer.
 *
 * Visual Direction: Bauhaus Editorial Tabletop × Tactile Precision Instrument — warm baked
 * archival paper / mineral surfaces, extruded architectural walls with soft directional
 * sunlight cast shadows, 9 real-world + classic tank models with independently rotating
 * turrets, 100% borderless projectiles with zero light pollution, tactile enamel supply
 * crates, 4-bounce optical laser rangefinders, and zero-GC FX pools.
 *
 * Pure exports (`interpolateSnapshots`, `formatTankDisplayLabel`, `TANK_CHASSIS_STYLE_IDS`,
 * `TANK_TREAD_STYLE_IDS`, `CRATE_KIND_IDS`, `renderTankPreviewIcon`) work in Node.js tests
 * with zero DOM dependencies.
 */

import {
  TANK_CHASSIS_STYLE_IDS,
  resolveRenderChassisId,
  drawTankHull2D,
  drawTankTurret2D,
  renderTankPreviewIcon,
} from './tank-models-2d.js';

export { TANK_CHASSIS_STYLE_IDS, renderTankPreviewIcon };

const TWO_PI = Math.PI * 2;
const DEFAULT_TICK_MS = 1000 / 60;

const MAX_TREADS = 420;
const MAX_PARTICLES = 320;
const MAX_SHOCKWAVES = 44;
const MAX_SHOCKWAVE_DOMES = 16;
const MAX_FLASHES = 44;
const TRAIL_CAPACITY = 12;
const MAX_SPRITE_CACHE = 96;
const MAX_TEXT_CACHE = 256;

const LASER_PREVIEW_MAX_BOUNCES = 3;
const LASER_PREVIEW_MAX_RANGE = Number.POSITIVE_INFINITY;

const DASH_EMPTY = Object.freeze([]);
const DASH_SD = Object.freeze([7, 5]);
const DASH_SIGHT = Object.freeze([5, 5]);
const DASH_WARN_LOOSE = Object.freeze([8, 6]);
const DASH_WARN_TIGHT = Object.freeze([4, 3]);
const DASH_CLOAK = Object.freeze([4, 3]);
const DASH_OD = Object.freeze([7, 4]);
const DASH_AMMO = Object.freeze([5, 4]);
const DASH_HOMING = Object.freeze([3.5, 3]);
const DASH_EMP = Object.freeze([9, 5]);
const DASH_BRAIN = Object.freeze([4, 4]);

/**
 * All 7 supported 2D top-down tread trail styles.
 */
export const TANK_TREAD_STYLE_IDS = Object.freeze([
  'classic',
  'neon',
  'spark',
  'frost',
  'flame',
  'pixel',
  'stealth',
]);

/**
 * All 10 supported tactical power-up crate kinds.
 */
export const CRATE_KIND_IDS = Object.freeze([
  'SHIELD',
  'SCATTER',
  'LASER',
  'OVERDRIVE',
  'HOMING',
  'EMP',
  'AMMO_BOX',
  'CLOAK',
  'SHOCKWAVE',
  'BREACHER',
]);

/**
 * Tactile enamel tabletop palette for the 10 tactical supply tokens (zero neon glare).
 */
const CRATE_STYLES = Object.freeze({
  SHIELD: Object.freeze({ tile: '#eef4f8', border: '#235789', ink: '#1d4d7a', accent: '#6290ba' }),
  SCATTER: Object.freeze({ tile: '#fbf2ea', border: '#c85a17', ink: '#b54d0f', accent: '#e08b53' }),
  LASER: Object.freeze({ tile: '#fbedea', border: '#c93424', ink: '#b52819', accent: '#e06758' }),
  OVERDRIVE: Object.freeze({ tile: '#fbf5e6', border: '#b87314', ink: '#9e600c', accent: '#d99e3e' }),
  HOMING: Object.freeze({ tile: '#eef5ee', border: '#2f6f4e', ink: '#245c3f', accent: '#5a9976' }),
  EMP: Object.freeze({ tile: '#ecf5f5', border: '#1f6e75', ink: '#185960', accent: '#4f9aa1' }),
  AMMO_BOX: Object.freeze({ tile: '#f6f3e4', border: '#7a6820', ink: '#5e4f16', accent: '#b89f3b' }),
  CLOAK: Object.freeze({ tile: '#f2eef7', border: '#6b4984', ink: '#573a6e', accent: '#997ab0' }),
  SHOCKWAVE: Object.freeze({ tile: '#eef3f8', border: '#355c7d', ink: '#284763', accent: '#6b8fae' }),
  BREACHER: Object.freeze({ tile: '#faeee8', border: '#b53a1e', ink: '#962b13', accent: '#d9694c' }),
});

const DEFAULT_CRATE_STYLE = Object.freeze({
  tile: '#f5f2ea',
  border: '#3b4046',
  ink: '#24282c',
  accent: '#7a8086',
});

const TEAM_HALO_COLORS = Object.freeze({
  red: '#c93424',
  blue: '#235789',
  gold: '#b87314',
  green: '#2f6f4e',
  purple: '#6b4984',
  orange: '#c85a17',
});

const TEAM_HALO_FALLBACKS = Object.freeze([
  '#c93424',
  '#235789',
  '#b87314',
  '#2f6f4e',
  '#6b4984',
  '#c85a17',
]);

function resolveFactionHaloColor(teamId) {
  if (typeof teamId !== 'string') return null;
  const key = teamId.trim().toLowerCase();
  if (!key) return null;
  if (TEAM_HALO_COLORS[key]) return TEAM_HALO_COLORS[key];
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  return TEAM_HALO_FALLBACKS[Math.abs(hash) % TEAM_HALO_FALLBACKS.length];
}

const LEGACY_THEME_MAP = Object.freeze({
  slate: 'ivory',
  blueprint: 'drafting',
  forest: 'olive',
  monochrome: 'obsidian',
});

/**
 * 6 curated architectural tabletop palettes (warm editorial printmaking & war-room boards).
 * Every palette maintains crisp figure-ground contrast and zero neon light pollution.
 */
const MAP_RENDER_PALETTES = Object.freeze({
  ivory: Object.freeze({
    isDark: false,
    outerBg: '#e4dfd4',
    plinthBorder: '#bfb7a8',
    floorTop: '#f5f1e7',
    floorMid: '#f0ebe0',
    floorBot: '#eae4d7',
    tileTint: 'rgba(42, 38, 32, 0.022)',
    grainDark: 'rgba(54, 48, 40, 0.045)',
    grainLight: 'rgba(255, 253, 248, 0.24)',
    gridStroke: 'rgba(42, 46, 50, 0.085)',
    crossStroke: 'rgba(42, 46, 50, 0.22)',
    coordInk: 'rgba(62, 58, 52, 0.42)',
    accentGuide: 'rgba(201, 52, 36, 0.17)',
    wallShadowSoft: 'rgba(34, 30, 24, 0.14)',
    wallShadowTight: 'rgba(26, 23, 18, 0.24)',
    innerWallBody: '#272b30',
    innerWallTop: '#3e444c',
    innerWallBevel: 'rgba(255, 252, 245, 0.22)',
    outerWallBody: '#1e2226',
    outerWallTop: '#343a42',
    outerWallBevel: 'rgba(255, 252, 245, 0.24)',
    vignetteEdge: 'rgba(48, 42, 34, 0.09)',
    labelBg: 'rgba(24, 26, 29, 0.88)',
    labelBorder: 'rgba(255, 252, 245, 0.18)',
    labelInk: '#f7f4ed',
    treadBase: '#5b564d',
  }),
  sandstone: Object.freeze({
    isDark: false,
    outerBg: '#d8cbb4',
    plinthBorder: '#b2a286',
    floorTop: '#ece1cc',
    floorMid: '#e5d8bf',
    floorBot: '#ddd0b4',
    tileTint: 'rgba(72, 52, 30, 0.028)',
    grainDark: 'rgba(84, 62, 36, 0.052)',
    grainLight: 'rgba(255, 250, 238, 0.22)',
    gridStroke: 'rgba(78, 60, 40, 0.10)',
    crossStroke: 'rgba(78, 60, 40, 0.24)',
    coordInk: 'rgba(84, 64, 44, 0.46)',
    accentGuide: 'rgba(184, 92, 36, 0.20)',
    wallShadowSoft: 'rgba(54, 40, 24, 0.16)',
    wallShadowTight: 'rgba(42, 30, 18, 0.26)',
    innerWallBody: '#4d3e31',
    innerWallTop: '#6b5847',
    innerWallBevel: 'rgba(255, 246, 228, 0.24)',
    outerWallBody: '#3d3126',
    outerWallTop: '#5b4a3b',
    outerWallBevel: 'rgba(255, 246, 228, 0.28)',
    vignetteEdge: 'rgba(66, 48, 28, 0.12)',
    labelBg: 'rgba(42, 34, 26, 0.88)',
    labelBorder: 'rgba(255, 244, 222, 0.20)',
    labelInk: '#faf3e6',
    treadBase: '#78654e',
  }),
  olive: Object.freeze({
    isDark: false,
    outerBg: '#cbd3c4',
    plinthBorder: '#9fa996',
    floorTop: '#e2e8db',
    floorMid: '#dae1d3',
    floorBot: '#d1d9c9',
    tileTint: 'rgba(34, 48, 36, 0.025)',
    grainDark: 'rgba(38, 52, 40, 0.048)',
    grainLight: 'rgba(248, 252, 245, 0.20)',
    gridStroke: 'rgba(42, 58, 46, 0.10)',
    crossStroke: 'rgba(42, 58, 46, 0.25)',
    coordInk: 'rgba(48, 64, 52, 0.48)',
    accentGuide: 'rgba(168, 114, 28, 0.22)',
    wallShadowSoft: 'rgba(24, 34, 26, 0.15)',
    wallShadowTight: 'rgba(18, 26, 20, 0.25)',
    innerWallBody: '#2d3a31',
    innerWallTop: '#46574c',
    innerWallBevel: 'rgba(242, 248, 238, 0.22)',
    outerWallBody: '#222d26',
    outerWallTop: '#38473d',
    outerWallBevel: 'rgba(242, 248, 238, 0.24)',
    vignetteEdge: 'rgba(28, 40, 30, 0.11)',
    labelBg: 'rgba(26, 36, 29, 0.88)',
    labelBorder: 'rgba(232, 242, 226, 0.20)',
    labelInk: '#f1f5ed',
    treadBase: '#576455',
  }),
  concrete: Object.freeze({
    isDark: false,
    outerBg: '#c5cacd',
    plinthBorder: '#9aa1a7',
    floorTop: '#dcdfe1',
    floorMid: '#d4d8db',
    floorBot: '#cbd0d4',
    tileTint: 'rgba(30, 34, 38, 0.024)',
    grainDark: 'rgba(36, 40, 44, 0.05)',
    grainLight: 'rgba(255, 255, 255, 0.20)',
    gridStroke: 'rgba(40, 46, 52, 0.10)',
    crossStroke: 'rgba(40, 46, 52, 0.24)',
    coordInk: 'rgba(54, 60, 66, 0.48)',
    accentGuide: 'rgba(184, 115, 20, 0.22)',
    wallShadowSoft: 'rgba(20, 24, 28, 0.16)',
    wallShadowTight: 'rgba(14, 18, 22, 0.27)',
    innerWallBody: '#2d3238',
    innerWallTop: '#474f58',
    innerWallBevel: 'rgba(255, 255, 255, 0.24)',
    outerWallBody: '#21252a',
    outerWallTop: '#3a414a',
    outerWallBevel: 'rgba(255, 255, 255, 0.26)',
    vignetteEdge: 'rgba(26, 30, 34, 0.12)',
    labelBg: 'rgba(24, 28, 32, 0.88)',
    labelBorder: 'rgba(242, 245, 248, 0.20)',
    labelInk: '#f4f6f8',
    treadBase: '#5c636b',
  }),
  drafting: Object.freeze({
    isDark: true,
    outerBg: '#132434',
    plinthBorder: '#2a4660',
    floorTop: '#1d344a',
    floorMid: '#182c40',
    floorBot: '#142536',
    tileTint: 'rgba(240, 236, 224, 0.022)',
    grainDark: 'rgba(8, 16, 26, 0.12)',
    grainLight: 'rgba(235, 230, 218, 0.04)',
    gridStroke: 'rgba(230, 224, 210, 0.12)',
    crossStroke: 'rgba(240, 234, 220, 0.28)',
    coordInk: 'rgba(226, 220, 206, 0.45)',
    accentGuide: 'rgba(232, 186, 98, 0.24)',
    wallShadowSoft: 'rgba(6, 12, 20, 0.34)',
    wallShadowTight: 'rgba(4, 9, 16, 0.50)',
    innerWallBody: '#cfc9bc',
    innerWallTop: '#eae4d8',
    innerWallBevel: 'rgba(255, 253, 248, 0.48)',
    outerWallBody: '#dbd5c8',
    outerWallTop: '#f5f0e4',
    outerWallBevel: 'rgba(255, 255, 255, 0.56)',
    vignetteEdge: 'rgba(6, 12, 20, 0.26)',
    labelBg: 'rgba(242, 238, 228, 0.92)',
    labelBorder: 'rgba(26, 46, 66, 0.35)',
    labelInk: '#162433',
    treadBase: '#8fa4b8',
  }),
  obsidian: Object.freeze({
    isDark: true,
    outerBg: '#111214',
    plinthBorder: '#2c2f34',
    floorTop: '#1d1f22',
    floorMid: '#191b1e',
    floorBot: '#151719',
    tileTint: 'rgba(244, 238, 226, 0.02)',
    grainDark: 'rgba(0, 0, 0, 0.16)',
    grainLight: 'rgba(240, 234, 220, 0.035)',
    gridStroke: 'rgba(224, 218, 206, 0.08)',
    crossStroke: 'rgba(224, 218, 206, 0.22)',
    coordInk: 'rgba(216, 210, 198, 0.38)',
    accentGuide: 'rgba(212, 155, 56, 0.20)',
    wallShadowSoft: 'rgba(0, 0, 0, 0.38)',
    wallShadowTight: 'rgba(0, 0, 0, 0.56)',
    innerWallBody: '#9c9689',
    innerWallTop: '#c4bdb0',
    innerWallBevel: 'rgba(255, 250, 240, 0.38)',
    outerWallBody: '#b6afa2',
    outerWallTop: '#dcd5c8',
    outerWallBevel: 'rgba(255, 252, 244, 0.46)',
    vignetteEdge: 'rgba(0, 0, 0, 0.30)',
    labelBg: 'rgba(240, 236, 228, 0.92)',
    labelBorder: 'rgba(28, 30, 34, 0.32)',
    labelInk: '#181a1d',
    treadBase: '#7c7870',
  }),
});

function resolveMapPalette(mapTheme) {
  const raw = typeof mapTheme === 'string' ? mapTheme.trim().toLowerCase() : 'ivory';
  const key = LEGACY_THEME_MAP[raw] || raw;
  return MAP_RENDER_PALETTES[key] || MAP_RENDER_PALETTES.ivory;
}

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function normalizeHexColor(raw) {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) return clean.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(clean)) {
    const r = clean[1];
    const g = clean[2];
    const b = clean[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return '';
}

function normalizeAngle(angle) {
  if (!Number.isFinite(angle)) return 0;
  let wrapped = (((angle + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI - Math.PI;
  if (wrapped <= -Math.PI) wrapped += TWO_PI;
  return wrapped;
}

function shortestAngleDiff(fromAngle, toAngle) {
  return normalizeAngle(toAngle - fromAngle);
}

/**
 * Interpolates tank position, hull heading (`angle`), and independent turret angle (`turretAngle`).
 */
function lerpTankPose(prevTank, currTank, t) {
  const currHull = Number(currTank.angle) || 0;
  const currTurret = Number.isFinite(currTank.turretAngle) ? currTank.turretAngle : currHull;
  if (!prevTank || currTank.alive === false || prevTank.alive === false) {
    return {
      x: Number(currTank.x) || 0,
      y: Number(currTank.y) || 0,
      angle: currHull,
      turretAngle: currTurret,
    };
  }
  const px = Number(prevTank.x) || 0;
  const py = Number(prevTank.y) || 0;
  const cx = Number(currTank.x) || 0;
  const cy = Number(currTank.y) || 0;
  const pa = Number(prevTank.angle) || 0;
  const pta = Number.isFinite(prevTank.turretAngle) ? prevTank.turretAngle : pa;
  return {
    x: px + (cx - px) * t,
    y: py + (cy - py) * t,
    angle: normalizeAngle(pa + shortestAngleDiff(pa, currHull) * t),
    turretAngle: normalizeAngle(pta + shortestAngleDiff(pta, currTurret) * t),
  };
}

function canInterpolateBullet(prevBullet, currBullet) {
  if (!prevBullet) return false;
  return (currBullet.bounces ?? 0) === (prevBullet.bounces ?? 0);
}

/**
 * Pure snapshot interpolator blending tank positions, hull angles, independent turret angles,
 * and continuous-flight bullets. Safe to import and run directly in Node.js tests.
 *
 * @param {object | null | undefined} prevSnap
 * @param {object | null | undefined} currSnap
 * @param {number} alpha
 * @returns {object | null}
 */
export function interpolateSnapshots(prevSnap, currSnap, alpha) {
  if (!currSnap) return prevSnap || null;
  if (!prevSnap) return currSnap;

  const t = clamp(Number.isFinite(alpha) ? alpha : 1, 0, 1);
  if (t >= 1 || prevSnap === currSnap) {
    return currSnap;
  }

  const prevTanksById = new Map();
  if (Array.isArray(prevSnap.tanks)) {
    for (let i = 0; i < prevSnap.tanks.length; i += 1) {
      const tank = prevSnap.tanks[i];
      if (tank && tank.id !== undefined) prevTanksById.set(tank.id, tank);
    }
  }

  const prevBulletsById = new Map();
  if (Array.isArray(prevSnap.bullets)) {
    for (let i = 0; i < prevSnap.bullets.length; i += 1) {
      const bullet = prevSnap.bullets[i];
      if (bullet && bullet.id !== undefined) prevBulletsById.set(bullet.id, bullet);
    }
  }

  const tanks = Array.isArray(currSnap.tanks)
    ? currSnap.tanks.map((currTank) => {
        if (!currTank) return currTank;
        const prevTank = prevTanksById.get(currTank.id);
        const pose = lerpTankPose(prevTank, currTank, t);
        return {
          ...currTank,
          x: pose.x,
          y: pose.y,
          angle: pose.angle,
          turretAngle: pose.turretAngle,
        };
      })
    : currSnap.tanks;

  const bullets = Array.isArray(currSnap.bullets)
    ? currSnap.bullets.map((currBullet) => {
        if (!currBullet) return currBullet;
        const prevBullet = prevBulletsById.get(currBullet.id);
        if (!canInterpolateBullet(prevBullet, currBullet)) return currBullet;
        const px = Number(prevBullet.x) || 0;
        const py = Number(prevBullet.y) || 0;
        const cx = Number(currBullet.x) || 0;
        const cy = Number(currBullet.y) || 0;
        return {
          ...currBullet,
          x: px + (cx - px) * t,
          y: py + (cy - py) * t,
        };
      })
    : currSnap.bullets;

  let suddenDeathRect = currSnap.suddenDeathRect;
  if (prevSnap.suddenDeathRect && currSnap.suddenDeathRect && currSnap.suddenDeathRect.active) {
    const pSd = prevSnap.suddenDeathRect;
    const cSd = currSnap.suddenDeathRect;
    if (Number.isFinite(pSd.x) && Number.isFinite(cSd.x)) {
      suddenDeathRect = {
        ...cSd,
        x: pSd.x + (cSd.x - pSd.x) * t,
        y: pSd.y + (cSd.y - pSd.y) * t,
        width: pSd.width + (cSd.width - pSd.width) * t,
        height: pSd.height + (cSd.height - pSd.height) * t,
      };
    }
  }

  return {
    ...currSnap,
    suddenDeathRect,
    tanks,
    bullets,
  };
}

/**
 * Formats a tank's canvas nameplate label with optional name-only decluttering.
 *
 * @param {object | null | undefined} tank
 * @param {{ nameOnly?: boolean }} [options={}]
 * @returns {string}
 */
export function formatTankDisplayLabel(tank, options = {}) {
  const baseName = tank?.name || tank?.id || '';
  if (Boolean(options?.nameOnly)) {
    return String(baseName).trim();
  }
  const activeWeapon = tank?.specialWeapon || tank?.weapon;
  const weaponTag = activeWeapon && activeWeapon !== 'NORMAL' ? ` [${activeWeapon}]` : '';
  const itemTag = tank?.tacticalItem ? ` [+${tank.tacticalItem}]` : '';
  const heatTag = tank?.overheated ? ' 🔥过热' : '';
  return `${baseName}${weaponTag}${itemTag}${heatTag}`;
}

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

function detectEffectiveTheme() {
  if (typeof document !== 'undefined') {
    const explicit = document.documentElement?.dataset?.theme;
    if (explicit === 'dark' || explicit === 'light') return explicit;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

function createOffscreenSurface(width, height) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(w, h);
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  return null;
}

function traceRoundedRect(targetCtx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  targetCtx.beginPath();
  targetCtx.moveTo(x + rr, y);
  targetCtx.lineTo(x + w - rr, y);
  targetCtx.quadraticCurveTo(x + w, y, x + w, y + rr);
  targetCtx.lineTo(x + w, y + h - rr);
  targetCtx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  targetCtx.lineTo(x + rr, y + h);
  targetCtx.quadraticCurveTo(x, y + h, x, y + h - rr);
  targetCtx.lineTo(x, y + rr);
  targetCtx.quadraticCurveTo(x, y, x + rr, y);
  targetCtx.closePath();
}

function safeSetLineDash(targetCtx, dash) {
  if (typeof targetCtx.setLineDash === 'function') {
    targetCtx.setLineDash(dash);
  }
}

function colorWithAlpha(color, alpha) {
  const a = clamp(alpha, 0, 1);
  if (typeof color === 'string') {
    const trimmed = color.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
      const r = parseInt(trimmed.slice(1, 3), 16);
      const g = parseInt(trimmed.slice(3, 5), 16);
      const b = parseInt(trimmed.slice(5, 7), 16);
      return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
    }
    if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
      const r = parseInt(trimmed[1] + trimmed[1], 16);
      const g = parseInt(trimmed[2] + trimmed[2], 16);
      const b = parseInt(trimmed[3] + trimmed[3], 16);
      return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
    }
  }
  return `rgba(42, 46, 52, ${a.toFixed(3)})`;
}

function traceLaserPreviewPoints(ox, oy, dirX, dirY, walls, maxBounces, maxDist, outPoints) {
  if (!Array.isArray(walls) || walls.length === 0) return 0;
  let cx = ox;
  let cy = oy;
  let dx = dirX;
  let dy = dirY;
  let remaining = Number.isFinite(maxDist) ? maxDist : 1e7;

  outPoints[0].x = cx;
  outPoints[0].y = cy;
  let count = 1;

  for (let bounce = 0; bounce <= maxBounces && remaining > 1e-3 && count < outPoints.length; bounce += 1) {
    let bestT = remaining;
    let hitX = 0;
    let hitY = 0;
    let hitNx = 0;
    let hitNy = 0;
    let found = false;

    for (let wi = 0; wi < walls.length; wi += 1) {
      const w = walls[wi];
      if (!w) continue;
      const sx = w.x2 - w.x1;
      const sy = w.y2 - w.y1;
      const denom = dx * sy - dy * sx;
      if (Math.abs(denom) < 1e-9) continue;
      const rx = w.x1 - cx;
      const ry = w.y1 - cy;
      const t = (rx * sy - ry * sx) / denom;
      if (t <= 1e-4 || t > bestT) continue;
      const u = (rx * dy - ry * dx) / denom;
      if (u < -1e-5 || u > 1 + 1e-5) continue;

      const len = Math.hypot(sx, sy);
      if (len < 1e-9) continue;
      let nx = -sy / len;
      let ny = sx / len;
      if (dx * nx + dy * ny > 0) {
        nx = -nx;
        ny = -ny;
      }
      bestT = t;
      hitX = cx + dx * t;
      hitY = cy + dy * t;
      hitNx = nx;
      hitNy = ny;
      found = true;
    }

    if (!found) {
      outPoints[count].x = cx + dx * remaining;
      outPoints[count].y = cy + dy * remaining;
      count += 1;
      break;
    }

    outPoints[count].x = hitX;
    outPoints[count].y = hitY;
    count += 1;

    remaining -= bestT;
    if (bounce >= maxBounces) break;

    const dot = dx * hitNx + dy * hitNy;
    dx -= 2 * dot * hitNx;
    dy -= 2 * dot * hitNy;
    const norm = Math.hypot(dx, dy) || 1;
    dx /= norm;
    dy /= norm;
    cx = hitX + hitNx * 0.25;
    cy = hitY + hitNy * 0.25;
  }

  return count;
}

/**
 * Draws a crisp, tactile tabletop military supply crate token (matte enamel tile + bold ink icon).
 */
function drawCrateVectorBody(targetCtx, kind) {
  const st = CRATE_STYLES[kind] || DEFAULT_CRATE_STYLE;

  targetCtx.save();
  targetCtx.lineCap = 'round';
  targetCtx.lineJoin = 'round';

  // Soft directional tabletop cast shadow
  targetCtx.fillStyle = 'rgba(20, 18, 15, 0.22)';
  traceRoundedRect(targetCtx, -10.5, -9.5, 23, 23, 4.5);
  targetCtx.fill();

  // Matte enamel square token base
  targetCtx.fillStyle = st.tile;
  targetCtx.strokeStyle = st.border;
  targetCtx.lineWidth = 1.65;
  traceRoundedRect(targetCtx, -11.5, -11.5, 23, 23, 4.5);
  targetCtx.fill();
  targetCtx.stroke();

  // Subtle architectural corner registration ticks
  targetCtx.strokeStyle = st.accent;
  targetCtx.lineWidth = 1.0;
  targetCtx.beginPath();
  targetCtx.moveTo(-8.5, -8.5);
  targetCtx.lineTo(-6.2, -8.5);
  targetCtx.moveTo(-8.5, -8.5);
  targetCtx.lineTo(-8.5, -6.2);
  targetCtx.moveTo(8.5, 8.5);
  targetCtx.lineTo(6.2, 8.5);
  targetCtx.moveTo(8.5, 8.5);
  targetCtx.lineTo(8.5, 6.2);
  targetCtx.stroke();

  // Bold iconic military emblem in high-contrast ink
  targetCtx.fillStyle = st.ink;
  targetCtx.strokeStyle = st.ink;

  if (kind === 'SHIELD') {
    targetCtx.lineWidth = 1.5;
    targetCtx.beginPath();
    targetCtx.moveTo(0, -6.8);
    targetCtx.lineTo(5.6, -4.4);
    targetCtx.lineTo(5.0, 1.4);
    targetCtx.quadraticCurveTo(3.2, 5.2, 0, 7.0);
    targetCtx.quadraticCurveTo(-3.2, 5.2, -5.0, 1.4);
    targetCtx.lineTo(-5.6, -4.4);
    targetCtx.closePath();
    targetCtx.fill();
    targetCtx.fillStyle = st.tile;
    targetCtx.fillRect(-1.0, -3.4, 2.0, 6.4);
    targetCtx.fillRect(-3.2, -1.2, 6.4, 2.0);
  } else if (kind === 'SCATTER') {
    targetCtx.lineWidth = 1.5;
    const angles = [-0.46, 0, 0.46];
    for (let i = 0; i < 3; i += 1) {
      const a = angles[i];
      const tx = Math.cos(a) * 5.8;
      const ty = Math.sin(a) * 5.8;
      targetCtx.beginPath();
      targetCtx.moveTo(-5.5, 0);
      targetCtx.lineTo(tx, ty);
      targetCtx.stroke();
      targetCtx.beginPath();
      targetCtx.arc(tx, ty, 1.65, 0, TWO_PI);
      targetCtx.fill();
    }
  } else if (kind === 'LASER') {
    targetCtx.lineWidth = 1.75;
    targetCtx.beginPath();
    targetCtx.moveTo(-6.4, 4.6);
    targetCtx.lineTo(-1.2, -5.0);
    targetCtx.lineTo(2.4, 4.4);
    targetCtx.lineTo(6.6, -4.4);
    targetCtx.stroke();
    targetCtx.beginPath();
    targetCtx.arc(-1.2, -5.0, 1.55, 0, TWO_PI);
    targetCtx.arc(2.4, 4.4, 1.55, 0, TWO_PI);
    targetCtx.fill();
  } else if (kind === 'OVERDRIVE') {
    targetCtx.lineWidth = 1.85;
    targetCtx.beginPath();
    targetCtx.moveTo(-5.4, -4.4);
    targetCtx.lineTo(-0.4, 0);
    targetCtx.lineTo(-5.4, 4.4);
    targetCtx.moveTo(0.4, -4.4);
    targetCtx.lineTo(5.4, 0);
    targetCtx.lineTo(0.4, 4.4);
    targetCtx.stroke();
  } else if (kind === 'HOMING') {
    targetCtx.lineWidth = 1.3;
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 5.4, 0, TWO_PI);
    targetCtx.stroke();
    targetCtx.beginPath();
    targetCtx.moveTo(0, -7.2);
    targetCtx.lineTo(0, -3.2);
    targetCtx.moveTo(0, 3.2);
    targetCtx.lineTo(0, 7.2);
    targetCtx.moveTo(-7.2, 0);
    targetCtx.lineTo(-3.2, 0);
    targetCtx.moveTo(3.2, 0);
    targetCtx.lineTo(7.2, 0);
    targetCtx.stroke();
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 1.8, 0, TWO_PI);
    targetCtx.fill();
  } else if (kind === 'EMP') {
    targetCtx.beginPath();
    targetCtx.moveTo(1.4, -6.8);
    targetCtx.lineTo(-4.4, 0.8);
    targetCtx.lineTo(-0.2, 0.8);
    targetCtx.lineTo(-1.6, 6.8);
    targetCtx.lineTo(4.4, -0.8);
    targetCtx.lineTo(0.2, -0.8);
    targetCtx.closePath();
    targetCtx.fill();
  } else if (kind === 'AMMO_BOX') {
    // 3 standing brass artillery cartridges
    for (let i = -1; i <= 1; i += 1) {
      const sx = i * 4.1;
      targetCtx.beginPath();
      targetCtx.moveTo(sx, -6.4);
      targetCtx.lineTo(sx + 1.4, -3.4);
      targetCtx.lineTo(sx + 1.4, 5.8);
      targetCtx.lineTo(sx - 1.4, 5.8);
      targetCtx.lineTo(sx - 1.4, -3.4);
      targetCtx.closePath();
      targetCtx.fill();
    }
  } else if (kind === 'CLOAK') {
    targetCtx.lineWidth = 1.5;
    targetCtx.beginPath();
    targetCtx.moveTo(-6.8, 0);
    targetCtx.quadraticCurveTo(0, -5.6, 6.8, 0);
    targetCtx.quadraticCurveTo(0, 5.6, -6.8, 0);
    targetCtx.stroke();
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 2.2, 0, TWO_PI);
    targetCtx.fill();
    targetCtx.beginPath();
    targetCtx.moveTo(-5.0, 5.0);
    targetCtx.lineTo(5.0, -5.0);
    targetCtx.stroke();
  } else if (kind === 'SHOCKWAVE') {
    targetCtx.lineWidth = 1.45;
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 2.0, 0, TWO_PI);
    targetCtx.fill();
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 4.6, -0.7, 0.7);
    targetCtx.stroke();
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 4.6, Math.PI - 0.7, Math.PI + 0.7);
    targetCtx.stroke();
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 7.0, -0.55, 0.55);
    targetCtx.stroke();
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 7.0, Math.PI - 0.55, Math.PI + 0.55);
    targetCtx.stroke();
  } else if (kind === 'BREACHER') {
    // High-explosive artillery warhead silhouette
    targetCtx.beginPath();
    targetCtx.moveTo(6.8, 0);
    targetCtx.lineTo(1.8, -3.6);
    targetCtx.lineTo(-5.6, -3.6);
    targetCtx.lineTo(-6.8, -5.2);
    targetCtx.lineTo(-6.8, 5.2);
    targetCtx.lineTo(-5.6, 3.6);
    targetCtx.lineTo(1.8, 3.6);
    targetCtx.closePath();
    targetCtx.fill();
  }

  targetCtx.restore();
}

/**
 * Draws a single restrained pooled tread imprint on the tabletop surface.
 */
function drawTreadMark2D(c, tr) {
  const ratio = tr.maxAlpha > 0 ? clamp(tr.alpha / tr.maxAlpha, 0, 1) : 0;
  if (ratio <= 0.01) return;

  c.save();
  c.translate(tr.x, tr.y);
  c.rotate(tr.angle);

  const style = tr.style || 'classic';
  if (style === 'neon') {
    // Restrained architectural dual tactical track lines (no blinding glow)
    c.globalAlpha = tr.alpha * 0.72;
    c.fillStyle = tr.color;
    c.fillRect(-3.8, -10.8, 7.6, 1.8);
    c.fillRect(-3.8, 9.0, 7.6, 1.8);
  } else if (style === 'spark') {
    c.globalAlpha = tr.alpha * 0.45;
    c.fillStyle = '#474b50';
    c.fillRect(-3.2, -10.8, 6.4, 2.2);
    c.fillRect(-3.2, 8.6, 6.4, 2.2);
    c.globalAlpha = tr.alpha * 0.9;
    c.fillStyle = tr.color;
    c.fillRect(-1.2, -10.4, 2.2, 1.3);
    c.fillRect(0.6, 9.1, 2.2, 1.3);
  } else if (style === 'frost') {
    c.globalAlpha = tr.alpha * 0.65;
    c.fillStyle = tr.color;
    c.fillRect(-3.4, -10.6, 6.8, 2.4);
    c.fillRect(-3.4, 8.2, 6.8, 2.4);
  } else if (style === 'flame') {
    c.globalAlpha = tr.alpha * 0.52;
    c.fillStyle = '#5c3c28';
    c.fillRect(-3.6, -11.0, 7.2, 3.0);
    c.fillRect(-3.6, 8.0, 7.2, 3.0);
    c.globalAlpha = tr.alpha * 0.65;
    c.fillStyle = tr.color;
    c.fillRect(-2.0, -10.2, 4.0, 1.4);
    c.fillRect(-2.0, 8.8, 4.0, 1.4);
  } else if (style === 'pixel') {
    c.globalAlpha = tr.alpha * 0.7;
    c.fillStyle = tr.color;
    c.fillRect(-3.2, -10.6, 2.4, 2.2);
    c.fillRect(0.8, -10.6, 2.4, 2.2);
    c.fillRect(-3.2, 8.4, 2.4, 2.2);
    c.fillRect(0.8, 8.4, 2.4, 2.2);
  } else if (style === 'stealth') {
    c.globalAlpha = tr.alpha * 0.34;
    c.fillStyle = tr.color;
    c.beginPath();
    c.arc(0, -9.6, 2.0, 0, TWO_PI);
    c.arc(0, 9.6, 2.0, 0, TWO_PI);
    c.fill();
  } else {
    // Classic muted matte mechanical tread cleat imprints
    c.globalAlpha = tr.alpha * 0.56;
    c.fillStyle = tr.color;
    c.fillRect(-3.4, -10.8, 2.2, 3.0);
    c.fillRect(0.8, -10.8, 2.2, 3.0);
    c.fillRect(-3.4, 7.8, 2.2, 3.0);
    c.fillRect(0.8, 7.8, 2.2, 3.0);
  }

  c.restore();
}

/**
 * Creates a shared high-FPS Canvas 2D architectural tabletop renderer for both `/arena` and `/`.
 *
 * @param {HTMLCanvasElement} canvasEl Target canvas element.
 * @param {{ showFpsHud?: boolean, maxDpr?: number }} [options={}]
 */
export function createTacticalRenderer(canvasEl, options = {}) {
  const ctx = canvasEl ? canvasEl.getContext('2d', { alpha: false }) : null;
  const maxDpr = Math.max(1, Number(options.maxDpr) || 2);
  const showFpsHudDefault = Boolean(options.showFpsHud);
  const onEvents = typeof options.onEvents === 'function' ? options.onEvents : null;
  const fixedViewport =
    options.fixedViewport &&
    Number(options.fixedViewport.width) > 0 &&
    Number(options.fixedViewport.height) > 0
      ? {
          width: Math.round(Number(options.fixedViewport.width)),
          height: Math.round(Number(options.fixedViewport.height)),
          dpr: clamp(Number(options.fixedViewport.dpr) || 1, 1, maxDpr),
        }
      : null;

  const rawPad = options.padding;
  const padInsets =
    rawPad && typeof rawPad === 'object'
      ? {
          top: Math.max(0, Number(rawPad.top) || 0),
          right: Math.max(0, Number(rawPad.right) || 0),
          bottom: Math.max(0, Number(rawPad.bottom) || 0),
          left: Math.max(0, Number(rawPad.left) || 0),
        }
      : {
          top: Math.max(4, Number.isFinite(Number(rawPad)) ? Number(rawPad) : 14),
          right: Math.max(4, Number.isFinite(Number(rawPad)) ? Number(rawPad) : 14),
          bottom: Math.max(4, Number.isFinite(Number(rawPad)) ? Number(rawPad) : 14),
          left: Math.max(4, Number.isFinite(Number(rawPad)) ? Number(rawPad) : 14),
        };

  let logicalW = fixedViewport ? fixedViewport.width : Math.max(320, Number(canvasEl?.width) || 960);
  let logicalH = fixedViewport ? fixedViewport.height : Math.max(200, Number(canvasEl?.height) || 600);
  let cachedDpr = fixedViewport ? fixedViewport.dpr : 1;

  function syncCanvasResolution() {
    if (!canvasEl) return;
    if (fixedViewport) {
      logicalW = fixedViewport.width;
      logicalH = fixedViewport.height;
      cachedDpr = fixedViewport.dpr;
      const backingW = Math.max(1, Math.round(logicalW * cachedDpr));
      const backingH = Math.max(1, Math.round(logicalH * cachedDpr));
      if (canvasEl.width !== backingW || canvasEl.height !== backingH) {
        canvasEl.width = backingW;
        canvasEl.height = backingH;
      }
      return;
    }
    const dpr = clamp(
      typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
        ? window.devicePixelRatio
        : 1,
      1,
      maxDpr
    );
    let nextW = logicalW;
    let nextH = logicalH;
    if (typeof canvasEl.getBoundingClientRect === 'function') {
      const rect = canvasEl.getBoundingClientRect();
      if (rect && rect.width >= 80 && rect.height >= 80) {
        nextW = Math.round(rect.width);
        nextH = Math.round(rect.height);
      }
    }
    const backingW = Math.max(1, Math.round(nextW * dpr));
    const backingH = Math.max(1, Math.round(nextH * dpr));
    logicalW = nextW;
    logicalH = nextH;
    cachedDpr = dpr;
    if (canvasEl.width !== backingW || canvasEl.height !== backingH) {
      canvasEl.width = backingW;
      canvasEl.height = backingH;
    }
  }

  let resizeObserver = null;
  const onWindowResize = () => syncCanvasResolution();
  if (canvasEl) {
    syncCanvasResolution();
    if (!fixedViewport) {
      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => syncCanvasResolution());
        resizeObserver.observe(canvasEl);
      } else if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('resize', onWindowResize, { passive: true });
      }
    }
  }

  // Snapshot interpolation state
  let currentMap = null;
  let prevSnap = null;
  let currSnap = null;
  let currDebugDraws = null;
  let lastPushTimeMs = 0;
  let expectedStepMs = DEFAULT_TICK_MS;
  let lastFrameTimeMs = 0;
  let lastAlpha = 1;

  // Camera zoom & subtle micro-shake
  let camZoom = 1;
  let camFocusX = 360;
  let camFocusY = 280;
  let camInitialized = false;
  let shakeAmp = 0;

  // FPS telemetry
  let fps = 0;
  let renderMs = 0;

  // Offscreen static tabletop maze cache
  let mazeCacheCanvas = null;
  let mazeCacheMapRef = null;
  let mazeCacheWallCount = -1;
  let mazeCacheWidth = 0;
  let mazeCacheHeight = 0;
  let mazeCacheTheme = '';
  let mazeCacheMapTheme = '';
  let mazeCacheMapStyle = '';
  let mazeCacheScale = 0;

  // Reusable lookup maps & sprite caches
  const prevTanksById = new Map();
  const prevBulletsById = new Map();
  const tankColorById = new Map();
  const tankBulletColorById = new Map();
  const recoilByTankId = new Map();
  const lastTankPos = new Map();
  const activeBulletIds = new Set();
  const bulletTrails = new Map();
  const trailFreePool = [];
  const crateSpriteCache = new Map();
  const textWidthCache = new Map();
  const grainPatternCache = new Map();
  const chargingOwnerIds = new Set();
  const laserWarningByOwnerId = new Map();

  // Pre-allocated zero-GC scratch arrays
  const laserPreviewPts = Array.from({ length: LASER_PREVIEW_MAX_BOUNCES + 2 }, () => ({ x: 0, y: 0 }));

  const treads = Array.from({ length: MAX_TREADS }, () => ({
    x: 0,
    y: 0,
    angle: 0,
    style: 'classic',
    color: '#5b564d',
    alpha: 0,
    maxAlpha: 0.34,
    decay: 0.04,
  }));
  let treadCount = 0;
  let treadOverwriteCursor = 0;

  const particles = Array.from({ length: MAX_PARTICLES }, () => ({
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    size: 2,
    color: '#c93424',
    life: 0,
    maxLife: 1,
    isSmoke: false,
  }));
  let particleCount = 0;

  const shockwaves = Array.from({ length: MAX_SHOCKWAVES }, () => ({
    x: 0,
    y: 0,
    r: 0,
    maxR: 32,
    color: '#c93424',
    alpha: 0,
  }));
  let shockwaveCount = 0;

  const shockwaveDomes = Array.from({ length: MAX_SHOCKWAVE_DOMES }, () => ({
    x: 0,
    y: 0,
    r: 8,
    maxR: 155,
    color: '#235789',
    highlight: '#e8eff5',
    life: 0,
    maxLife: 0.42,
    kind: 'shockwave',
  }));
  let shockwaveDomeCount = 0;

  const flashes = Array.from({ length: MAX_FLASHES }, () => ({
    x: 0,
    y: 0,
    r: 12,
    color: '#f2c14e',
    life: 0,
    maxLife: 0.14,
  }));
  let flashCount = 0;

  function getCrateSprite(kind) {
    const cacheKey = CRATE_STYLES[kind] ? kind : 'DEFAULT';
    const cached = crateSpriteCache.get(cacheKey);
    if (cached) return cached;

    const surface = createOffscreenSurface(64, 64);
    if (!surface) return null;
    const sctx = surface.getContext('2d');
    if (!sctx) return null;

    sctx.save();
    sctx.translate(32, 32);
    sctx.scale(2, 2);
    drawCrateVectorBody(sctx, cacheKey);
    sctx.restore();

    if (crateSpriteCache.size >= MAX_SPRITE_CACHE) crateSpriteCache.clear();
    crateSpriteCache.set(cacheKey, surface);
    return surface;
  }

  function getGrainTile(palKey, pal) {
    const cached = grainPatternCache.get(palKey);
    if (cached) return cached;
    const tile = createOffscreenSurface(64, 64);
    if (!tile) return null;
    const tctx = tile.getContext('2d');
    if (!tctx) return null;

    // Deterministic tactile archival paper / mineral stipple (baked once per palette)
    let s = 1337;
    const nextR = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 240; i += 1) {
      const gx = Math.floor(nextR() * 64);
      const gy = Math.floor(nextR() * 64);
      tctx.fillStyle = i % 2 === 0 ? pal.grainDark : pal.grainLight;
      tctx.fillRect(gx, gy, 1, 1);
    }
    grainPatternCache.set(palKey, tile);
    return tile;
  }

  function addShake(amount) {
    shakeAmp = Math.min(8, Math.max(shakeAmp, amount));
  }

  function getCachedTextWidth(font, text) {
    const key = `${font}|${text}`;
    const hit = textWidthCache.get(key);
    if (hit !== undefined) return hit;
    if (!ctx) return text.length * 7;
    ctx.font = font;
    const w = ctx.measureText(text).width;
    if (textWidthCache.size >= MAX_TEXT_CACHE) textWidthCache.clear();
    textWidthCache.set(key, w);
    return w;
  }

  function spawnTread(x, y, angle, style, color, isCloaked) {
    let slot;
    if (treadCount < MAX_TREADS) {
      slot = treads[treadCount];
      treadCount += 1;
    } else {
      slot = treads[treadOverwriteCursor];
      treadOverwriteCursor = (treadOverwriteCursor + 1) % MAX_TREADS;
    }
    const resolvedStyle = typeof style === 'string' && style ? style : 'classic';
    const cloakMul = isCloaked ? 0.35 : 1;
    const maxAlpha =
      (resolvedStyle === 'stealth' ? 0.24 : resolvedStyle === 'classic' ? 0.30 : 0.40) * cloakMul;
    const decay =
      resolvedStyle === 'flame'
        ? 0.08
        : resolvedStyle === 'spark'
          ? 0.10
          : resolvedStyle === 'stealth'
            ? 0.09
            : 0.045;

    slot.x = x;
    slot.y = y;
    slot.angle = angle;
    slot.style = resolvedStyle;
    slot.color = color || '#5b564d';
    slot.alpha = maxAlpha;
    slot.maxAlpha = maxAlpha;
    slot.decay = decay;
  }

  function spawnParticles(x, y, count, color, maxSpeed, lifeSeconds, minSize = 1.6, sizeSpan = 2.6, isSmoke = false) {
    for (let i = 0; i < count; i += 1) {
      if (particleCount >= MAX_PARTICLES) return;
      const p = particles[particleCount];
      particleCount += 1;
      const ang = Math.random() * TWO_PI;
      const spd = (0.28 + Math.random() * 0.72) * maxSpeed;
      p.x = x;
      p.y = y;
      p.vx = Math.cos(ang) * spd;
      p.vy = Math.sin(ang) * spd;
      p.size = minSize + Math.random() * sizeSpan;
      p.color = color;
      p.life = lifeSeconds;
      p.maxLife = lifeSeconds;
      p.isSmoke = isSmoke;
    }
  }

  function spawnShockwave(x, y, r, maxR, color, alpha = 0.85) {
    if (shockwaveCount >= MAX_SHOCKWAVES) return;
    const sw = shockwaves[shockwaveCount];
    shockwaveCount += 1;
    sw.x = x;
    sw.y = y;
    sw.r = r;
    sw.maxR = maxR;
    sw.color = color;
    sw.alpha = alpha;
  }

  function spawnShockwaveDome(x, y, maxR, color, highlight, maxLife = 0.42, kind = 'shockwave') {
    if (shockwaveDomeCount >= MAX_SHOCKWAVE_DOMES) return;
    const dm = shockwaveDomes[shockwaveDomeCount];
    shockwaveDomeCount += 1;
    dm.x = x;
    dm.y = y;
    dm.r = 10;
    dm.maxR = maxR;
    dm.color = color;
    dm.highlight = highlight;
    dm.life = maxLife;
    dm.maxLife = maxLife;
    dm.kind = kind;
  }

  function spawnFlash(x, y, r, color, maxLife = 0.11) {
    if (flashCount >= MAX_FLASHES) return;
    const fl = flashes[flashCount];
    flashCount += 1;
    fl.x = x;
    fl.y = y;
    fl.r = r;
    fl.color = color;
    fl.life = maxLife;
    fl.maxLife = maxLife;
  }

  function releaseBulletTrail(key) {
    const ring = bulletTrails.get(key);
    if (ring) {
      ring.head = 0;
      ring.len = 0;
      trailFreePool.push(ring);
    }
    bulletTrails.delete(key);
  }

  function appendBulletTrailPoint(id, x, y) {
    let ring = bulletTrails.get(id);
    if (!ring) {
      ring = trailFreePool.pop() || {
        xs: new Float32Array(TRAIL_CAPACITY),
        ys: new Float32Array(TRAIL_CAPACITY),
        head: 0,
        len: 0,
      };
      ring.head = 0;
      ring.len = 0;
      bulletTrails.set(id, ring);
    }
    if (ring.len > 0) {
      const prevIdx = (ring.head - 1 + TRAIL_CAPACITY) % TRAIL_CAPACITY;
      const dx = x - ring.xs[prevIdx];
      const dy = y - ring.ys[prevIdx];
      if (dx * dx + dy * dy < 0.25) return;
    }
    ring.xs[ring.head] = x;
    ring.ys[ring.head] = y;
    ring.head = (ring.head + 1) % TRAIL_CAPACITY;
    if (ring.len < TRAIL_CAPACITY) ring.len += 1;
  }

  /**
   * Builds and caches the static Bauhaus tabletop maze surface (paper grain, cartographic ticks,
   * architectural extruded walls with crisp sunlit bevels and directional soft drop shadows).
   */
  function ensureMazeCache(map) {
    if (!map) return null;
    const mapW = Number(map.width) || 720;
    const mapH = Number(map.height) || 560;
    const wallCount = Array.isArray(map.walls) ? map.walls.length : 0;
    const theme = detectEffectiveTheme();
    const mapTheme = typeof map.theme === 'string' && map.theme ? map.theme : 'ivory';
    const mapStyle = typeof map.style === 'string' && map.style ? map.style : 'classic';
    const desiredScale = clamp(
      Math.ceil(Math.max(2, (logicalW * cachedDpr) / Math.max(1, mapW), (logicalH * cachedDpr) / Math.max(1, mapH))),
      2,
      4
    );

    if (
      mazeCacheCanvas &&
      mazeCacheMapRef === map &&
      mazeCacheWallCount === wallCount &&
      mazeCacheWidth === mapW &&
      mazeCacheHeight === mapH &&
      mazeCacheTheme === theme &&
      mazeCacheMapTheme === mapTheme &&
      mazeCacheMapStyle === mapStyle &&
      mazeCacheScale === desiredScale
    ) {
      return mazeCacheCanvas;
    }

    const cacheScale = desiredScale;
    const surfW = Math.max(1, Math.round(mapW * cacheScale));
    const surfH = Math.max(1, Math.round(mapH * cacheScale));
    if (!mazeCacheCanvas || mazeCacheCanvas.width !== surfW || mazeCacheCanvas.height !== surfH) {
      mazeCacheCanvas = createOffscreenSurface(surfW, surfH);
    }
    if (!mazeCacheCanvas) return null;

    const mctx = mazeCacheCanvas.getContext('2d');
    if (!mctx) return null;

    const palKey = LEGACY_THEME_MAP[mapTheme] || mapTheme;
    const pal = resolveMapPalette(mapTheme);

    mctx.save();
    mctx.setTransform(cacheScale, 0, 0, cacheScale, 0, 0);

    // 1. Warm editorial paper / mineral base gradient
    const floorGrad = mctx.createLinearGradient(0, 0, mapW, mapH);
    floorGrad.addColorStop(0, pal.floorTop);
    floorGrad.addColorStop(0.55, pal.floorMid);
    floorGrad.addColorStop(1, pal.floorBot);
    mctx.fillStyle = floorGrad;
    mctx.fillRect(0, 0, mapW, mapH);

    // 2. Subtle alternating drafting-board cell wash
    const cellSize = Number(map.cellSize) || 80;
    mctx.fillStyle = pal.tileTint;
    for (let r = 0; r * cellSize < mapH; r += 1) {
      for (let c = 0; c * cellSize < mapW; c += 1) {
        if ((r + c) % 2 === 1) {
          mctx.fillRect(c * cellSize, r * cellSize, cellSize, cellSize);
        }
      }
    }

    // 3. Baked archival micro-paper grain texture (zero runtime cost)
    const grainTile = getGrainTile(palKey, pal);
    if (grainTile && typeof mctx.createPattern === 'function') {
      const pattern = mctx.createPattern(grainTile, 'repeat');
      if (pattern) {
        mctx.fillStyle = pattern;
        mctx.fillRect(0, 0, mapW, mapH);
      }
    }

    // 4. Hairline architectural grid + clean intersection '+' registration marks
    mctx.strokeStyle = pal.gridStroke;
    mctx.lineWidth = 0.85;
    mctx.beginPath();
    for (let x = cellSize; x < mapW; x += cellSize) {
      mctx.moveTo(x, 0);
      mctx.lineTo(x, mapH);
    }
    for (let y = cellSize; y < mapH; y += cellSize) {
      mctx.moveTo(0, y);
      mctx.lineTo(mapW, y);
    }
    mctx.stroke();

    mctx.strokeStyle = pal.crossStroke;
    mctx.lineWidth = 0.9;
    mctx.beginPath();
    for (let y = cellSize; y < mapH; y += cellSize) {
      for (let x = cellSize; x < mapW; x += cellSize) {
        mctx.moveTo(x - 3, y);
        mctx.lineTo(x + 3, y);
        mctx.moveTo(x, y - 3);
        mctx.lineTo(x, y + 3);
      }
    }
    mctx.stroke();

    // 5. Restrained cartographic sector markings per map topology
    const cx = mapW * 0.5;
    const cy = mapH * 0.5;
    mctx.save();
    mctx.strokeStyle = pal.accentGuide;
    mctx.lineWidth = 1.05;
    if (mapStyle === 'crossfire') {
      const boxW = mapW * 0.42;
      const boxH = mapH * 0.42;
      safeSetLineDash(mctx, [5, 6]);
      mctx.strokeRect(cx - boxW * 0.5, cy - boxH * 0.5, boxW, boxH);
      safeSetLineDash(mctx, DASH_EMPTY);
      mctx.beginPath();
      mctx.arc(cx, cy, Math.min(boxW, boxH) * 0.24, 0, TWO_PI);
      mctx.stroke();
    } else if (mapStyle === 'fortress') {
      safeSetLineDash(mctx, [4, 7]);
      mctx.beginPath();
      mctx.moveTo(cx, cellSize * 0.4);
      mctx.lineTo(cx, mapH - cellSize * 0.4);
      mctx.moveTo(cellSize * 0.4, cy);
      mctx.lineTo(mapW - cellSize * 0.4, cy);
      mctx.stroke();
      safeSetLineDash(mctx, DASH_EMPTY);
    } else if (mapStyle === 'corridors') {
      safeSetLineDash(mctx, [8, 12]);
      mctx.beginPath();
      for (let y = cellSize * 0.5; y < mapH; y += cellSize) {
        mctx.moveTo(cellSize * 0.3, y);
        mctx.lineTo(mapW - cellSize * 0.3, y);
      }
      mctx.stroke();
      safeSetLineDash(mctx, DASH_EMPTY);
    } else if (mapStyle === 'open_brawl') {
      mctx.beginPath();
      mctx.arc(cx, cy, Math.min(mapW, mapH) * 0.27, 0, TWO_PI);
      mctx.stroke();
    }
    mctx.restore();

    // 6. Subtle editorial perimeter coordinate labels (A, B, C... / 1, 2, 3...)
    mctx.save();
    mctx.fillStyle = pal.coordInk;
    mctx.font = '600 8.5px "Cascadia Code", Consolas, monospace';
    mctx.textAlign = 'center';
    mctx.textBaseline = 'top';
    const cols = Math.round(mapW / cellSize);
    const rows = Math.round(mapH / cellSize);
    for (let c = 0; c < cols; c += 1) {
      const ch = String.fromCharCode(65 + (c % 26));
      mctx.fillText(ch, (c + 0.5) * cellSize, 6);
    }
    mctx.textAlign = 'left';
    mctx.textBaseline = 'middle';
    for (let r = 0; r < rows; r += 1) {
      mctx.fillText(String(r + 1), 7, (r + 0.5) * cellSize);
    }
    mctx.restore();

    // 7. Gentle peripheral tone vignette (zero heavy black framing)
    const maxR = Math.hypot(cx, cy);
    const vignette = mctx.createRadialGradient(cx, cy, maxR * 0.5, cx, cy, maxR);
    vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vignette.addColorStop(1, pal.vignetteEdge);
    mctx.fillStyle = vignette;
    mctx.fillRect(0, 0, mapW, mapH);

    // 8. Architectural Extruded Walls: soft sunlit cast shadow -> tight contact shadow ->
    // crisp squared architectural wall volume -> top sunlit bevel edge (no noisy corner dots!)
    const walls = Array.isArray(map.walls) ? map.walls : [];
    if (walls.length > 0) {
      mctx.lineCap = 'square';
      mctx.lineJoin = 'miter';

      // Pass 1: Soft directional sunlight cast shadow (light from top-left)
      mctx.strokeStyle = pal.wallShadowSoft;
      mctx.lineWidth = 7.4;
      mctx.beginPath();
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        if (w.boundary) continue;
        mctx.moveTo(w.x1 + 3.8, w.y1 + 5.0);
        mctx.lineTo(w.x2 + 3.8, w.y2 + 5.0);
      }
      mctx.stroke();

      // Pass 2: Tight grounded contact shadow beneath internal wall bases
      mctx.strokeStyle = pal.wallShadowTight;
      mctx.lineWidth = 6.2;
      mctx.beginPath();
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        if (w.boundary) continue;
        mctx.moveTo(w.x1 + 1.4, w.y1 + 2.0);
        mctx.lineTo(w.x2 + 1.4, w.y2 + 2.0);
      }
      mctx.stroke();

      // Pass 3: Solid extruded architectural internal walls
      mctx.strokeStyle = pal.innerWallBody;
      mctx.lineWidth = 6.2;
      mctx.beginPath();
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        if (w.boundary) continue;
        mctx.moveTo(w.x1, w.y1);
        mctx.lineTo(w.x2, w.y2);
      }
      mctx.stroke();

      // Pass 4: Slightly inset upper wall cap face for physical extrusion thickness
      mctx.strokeStyle = pal.innerWallTop;
      mctx.lineWidth = 3.2;
      mctx.beginPath();
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        if (w.boundary) continue;
        mctx.moveTo(w.x1 - 0.35, w.y1 - 0.55);
        mctx.lineTo(w.x2 - 0.35, w.y2 - 0.55);
      }
      mctx.stroke();

      // Pass 5: Crisp sunlit hairline bevel along upper-left edge
      mctx.strokeStyle = pal.innerWallBevel;
      mctx.lineWidth = 0.85;
      mctx.beginPath();
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        if (w.boundary) continue;
        mctx.moveTo(w.x1 - 1.2, w.y1 - 1.4);
        mctx.lineTo(w.x2 - 1.2, w.y2 - 1.4);
      }
      mctx.stroke();

      // Outer perimeter architectural frame walls
      mctx.strokeStyle = pal.outerWallBody;
      mctx.lineWidth = 7.6;
      mctx.beginPath();
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        if (!w.boundary) continue;
        mctx.moveTo(w.x1, w.y1);
        mctx.lineTo(w.x2, w.y2);
      }
      mctx.stroke();

      mctx.strokeStyle = pal.outerWallTop;
      mctx.lineWidth = 3.4;
      mctx.stroke();
    }

    mctx.restore();

    mazeCacheMapRef = map;
    mazeCacheWallCount = wallCount;
    mazeCacheWidth = mapW;
    mazeCacheHeight = mapH;
    mazeCacheTheme = theme;
    mazeCacheMapTheme = mapTheme;
    mazeCacheMapStyle = mapStyle;
    mazeCacheScale = cacheScale;
    return mazeCacheCanvas;
  }

  function processSnapshotEventsInternal(events, snap) {
    if (!Array.isArray(events) || events.length === 0) return;

    tankColorById.clear();
    if (Array.isArray(snap?.tanks)) {
      for (let i = 0; i < snap.tanks.length; i += 1) {
        const t = snap.tanks[i];
        if (t) tankColorById.set(t.id, t.color || '#c93424');
      }
    }

    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (!ev) continue;
      const type = String(ev.type || '');
      if (type === 'shoot') {
        if (ev.botId) recoilByTankId.set(ev.botId, 1.0);
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          const isLaser = ev.weapon === 'LASER';
          const isBreacher = ev.weapon === 'BREACHER';
          const puffColor = isLaser ? '#c93424' : isBreacher ? '#c85a17' : '#d98a2b';
          spawnParticles(ev.x, ev.y, isBreacher ? 6 : 4, puffColor, 76, 0.20, 1.4, 1.8);
          spawnParticles(ev.x, ev.y, 3, 'rgba(130, 126, 118, 0.55)', 42, 0.34, 2.2, 2.4, true);
          spawnFlash(ev.x, ev.y, isLaser ? 13 : isBreacher ? 14 : 9, '#f5c25b', 0.09);
        }
      } else if (type === 'laser_beam') {
        addShake(3.2);
        const pts = Array.isArray(ev.points) ? ev.points : [];
        const beamColor = ev.color || tankColorById.get(ev.botId) || '#c93424';
        for (let pi = 1; pi < pts.length; pi += 1) {
          const p = pts[pi];
          if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
          spawnParticles(p.x, p.y, pi === pts.length - 1 ? 8 : 5, beamColor, 110, 0.28, 1.4, 1.8);
          spawnFlash(p.x, p.y, 11, '#f5c25b', 0.10);
        }
      } else if (type === 'bounce') {
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          spawnParticles(ev.x, ev.y, 4, '#d49b38', 75, 0.18, 1.2, 1.4);
        }
      } else if (type === 'kill' || type === 'self_kill' || type === 'sudden_death') {
        addShake(5.5);
        const vx = Number.isFinite(ev.x) ? ev.x : ev.victimX;
        const vy = Number.isFinite(ev.y) ? ev.y : ev.victimY;
        if (Number.isFinite(vx) && Number.isFinite(vy)) {
          const baseColor = tankColorById.get(ev.victimId) || '#c93424';
          spawnParticles(vx, vy, 14, baseColor, 175, 0.55, 2.0, 3.0);
          spawnParticles(vx, vy, 10, '#d98a2b', 145, 0.42, 1.6, 2.6);
          spawnParticles(vx, vy, 9, '#5c5953', 85, 0.72, 3.2, 4.4, true);
          spawnShockwave(vx, vy, 8, 48, baseColor, 0.85);
          spawnFlash(vx, vy, 22, '#f5c25b', 0.14);
        }
      } else if (type === 'shield_break') {
        addShake(2.6);
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          spawnParticles(ev.x, ev.y, 10, '#235789', 130, 0.34, 1.6, 2.0);
          spawnShockwave(ev.x, ev.y, 10, 34, '#235789', 0.85);
        }
      } else if (type === 'emp_pulse') {
        addShake(3.0);
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          const empR = Number(ev.radius) || 165;
          spawnShockwave(ev.x, ev.y, 12, empR, '#1f6e75', 0.85);
          spawnParticles(ev.x, ev.y, 12, '#1f6e75', 145, 0.38, 1.5, 2.0);
        }
      } else if (type === 'ammo_refill') {
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          spawnShockwave(ev.x, ev.y, 8, 32, '#b87314', 0.82);
          spawnParticles(ev.x, ev.y, 8, '#c48324', 100, 0.32, 1.5, 1.8);
        }
      } else if (type === 'cloak_engage') {
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          spawnShockwave(ev.x, ev.y, 10, 34, '#6b4984', 0.75);
        }
      } else if (type === 'shockwave_pulse') {
        addShake(3.2);
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          const swR = Number(ev.radius) || 155;
          spawnShockwaveDome(ev.x, ev.y, swR, '#235789', '#d7e3ee', 0.40, 'shockwave');
          spawnParticles(ev.x, ev.y, 12, '#235789', 155, 0.34, 1.5, 2.0);
        }
      } else if (type === 'breacher_blast') {
        addShake(4.8);
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          const blastR = Number(ev.blastRadius) || 46;
          spawnShockwaveDome(ev.x, ev.y, blastR, '#c85a17', '#f5c25b', 0.36, 'breacher');
          spawnParticles(ev.x, ev.y, 14, '#c85a17', 165, 0.44, 1.8, 3.0);
          spawnParticles(ev.x, ev.y, 8, '#5a5650', 90, 0.58, 3.0, 4.0, true);
          spawnFlash(ev.x, ev.y, 24, '#f5c25b', 0.14);
        }
      } else if (type === 'powerup_collected' || type === 'powerup') {
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          const st = CRATE_STYLES[ev.kind] || DEFAULT_CRATE_STYLE;
          spawnParticles(ev.x, ev.y, 8, st.border, 95, 0.32, 1.5, 1.8);
          spawnShockwave(ev.x, ev.y, 8, 28, st.border, 0.8);
        }
      }
    }
  }

  function stepFxPools(snap, dtSec) {
    const dt = clamp(dtSec, 0.001, 0.05);
    const activePal = resolveMapPalette(currentMap?.theme || snap?.map?.theme);

    for (const [id, val] of recoilByTankId.entries()) {
      const next = Math.max(0, val - dt * 7.2);
      if (next <= 0.001) recoilByTankId.delete(id);
      else recoilByTankId.set(id, next);
    }

    if (Array.isArray(snap?.tanks)) {
      for (let i = 0; i < snap.tanks.length; i += 1) {
        const tank = snap.tanks[i];
        if (!tank || tank.alive === false) continue;
        const prev = lastTankPos.get(tank.id);
        const treadStyle = typeof tank.treadStyle === 'string' && tank.treadStyle ? tank.treadStyle : 'classic';
        const customTreadColor = normalizeHexColor(tank.treadColor);
        const resolvedTreadColor =
          customTreadColor ||
          (treadStyle === 'classic'
            ? activePal.treadBase
            : normalizeHexColor(tank.color) || activePal.treadBase);
        const isCloaked = Number(tank.cloakTicks) > 0;
        const minDistSq = treadStyle === 'neon' ? 28 : 44;

        if (!prev) {
          lastTankPos.set(tank.id, { x: tank.x, y: tank.y });
        } else {
          const dx = tank.x - prev.x;
          const dy = tank.y - prev.y;
          if (dx * dx + dy * dy > minDistSq) {
            spawnTread(tank.x, tank.y, tank.angle || 0, treadStyle, resolvedTreadColor, isCloaked);
            prev.x = tank.x;
            prev.y = tank.y;
          }
        }
      }
    }

    let tIdx = 0;
    while (tIdx < treadCount) {
      const tr = treads[tIdx];
      tr.alpha -= dt * (tr.decay || 0.045);
      if (tr.alpha <= 0.01) {
        treadCount -= 1;
        const swap = treads[treadCount];
        treads[treadCount] = tr;
        treads[tIdx] = swap;
      } else {
        tIdx += 1;
      }
    }

    const drag = Math.pow(0.06, dt);
    let pIdx = 0;
    while (pIdx < particleCount) {
      const p = particles[pIdx];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= drag;
      p.vy *= drag;
      if (p.isSmoke) p.size += dt * 4.5;
      p.life -= dt;
      if (p.life <= 0) {
        particleCount -= 1;
        const swap = particles[particleCount];
        particles[particleCount] = p;
        particles[pIdx] = swap;
      } else {
        pIdx += 1;
      }
    }

    let swIdx = 0;
    while (swIdx < shockwaveCount) {
      const sw = shockwaves[swIdx];
      sw.r += (sw.maxR - sw.r) * Math.min(1, dt * 11);
      sw.alpha -= dt * 2.5;
      if (sw.alpha <= 0.02) {
        shockwaveCount -= 1;
        const swap = shockwaves[shockwaveCount];
        shockwaves[shockwaveCount] = sw;
        shockwaves[swIdx] = swap;
      } else {
        swIdx += 1;
      }
    }

    let dmIdx = 0;
    while (dmIdx < shockwaveDomeCount) {
      const dm = shockwaveDomes[dmIdx];
      dm.life -= dt;
      const prog = clamp(1 - dm.life / Math.max(0.01, dm.maxLife), 0, 1);
      dm.r = 10 + (dm.maxR - 10) * (1 - Math.pow(1 - prog, 3));
      if (dm.life <= 0) {
        shockwaveDomeCount -= 1;
        const swap = shockwaveDomes[shockwaveDomeCount];
        shockwaveDomes[shockwaveDomeCount] = dm;
        shockwaveDomes[dmIdx] = swap;
      } else {
        dmIdx += 1;
      }
    }

    let flIdx = 0;
    while (flIdx < flashCount) {
      const fl = flashes[flIdx];
      fl.life -= dt;
      if (fl.life <= 0) {
        flashCount -= 1;
        const swap = flashes[flashCount];
        flashes[flashCount] = fl;
        flashes[flIdx] = swap;
      } else {
        flIdx += 1;
      }
    }

    if (shakeAmp > 0.05) {
      shakeAmp *= Math.pow(0.0015, dt);
    } else {
      shakeAmp = 0;
    }
  }

  function drawTauntBubble(x, y, text, mapWidth, pal) {
    if (!text) return;
    const font = '600 10.5px "Microsoft YaHei UI", system-ui, sans-serif';
    const textW = getCachedTextWidth(font, text);
    const padX = 8;
    const bw = textW + padX * 2;
    const bh = 19;
    const bx = clamp(x - bw * 0.5, 6, Math.max(6, mapWidth - bw - 6));
    const by = Math.max(6, y - 46);

    ctx.save();
    ctx.fillStyle = pal.isDark ? 'rgba(244, 240, 232, 0.94)' : 'rgba(255, 253, 249, 0.96)';
    ctx.strokeStyle = pal.isDark ? 'rgba(28, 30, 34, 0.55)' : 'rgba(30, 33, 36, 0.72)';
    ctx.lineWidth = 1.15;
    traceRoundedRect(ctx, bx, by, bw, bh, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#181a1d';
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + bw * 0.5, by + bh * 0.5 + 0.5);
    ctx.restore();
  }

  function setMap(map) {
    if (!map) return;
    const changed = map !== currentMap;
    currentMap = map;
    if (changed) {
      camInitialized = false;
      ensureMazeCache(map);
    }
  }

  function resetFx() {
    treadCount = 0;
    treadOverwriteCursor = 0;
    particleCount = 0;
    shockwaveCount = 0;
    shockwaveDomeCount = 0;
    flashCount = 0;
    shakeAmp = 0;
    recoilByTankId.clear();
    lastTankPos.clear();
    for (const ring of bulletTrails.values()) {
      ring.head = 0;
      ring.len = 0;
      trailFreePool.push(ring);
    }
    bulletTrails.clear();
    prevSnap = null;
    currSnap = null;
    currDebugDraws = null;
    camZoom = 1;
    camInitialized = false;
  }

  function pushSnapshot(snap, opts = {}) {
    if (!snap) return;
    const now = Number.isFinite(opts.now)
      ? opts.now
      : typeof performance !== 'undefined'
        ? performance.now()
        : Date.now();

    if (snap.map && snap.map !== currentMap) {
      currentMap = snap.map;
      ensureMazeCache(currentMap);
    }

    if (opts.immediate || !currSnap) {
      prevSnap = snap;
      currSnap = snap;
      expectedStepMs = Number.isFinite(opts.intervalMs) && opts.intervalMs > 0 ? opts.intervalMs : DEFAULT_TICK_MS;
    } else {
      if (Number.isFinite(opts.intervalMs) && opts.intervalMs > 0) {
        expectedStepMs = opts.intervalMs;
      } else {
        const deltaMs = now - lastPushTimeMs;
        if (Number.isFinite(deltaMs) && deltaMs >= 4 && deltaMs <= 160) {
          expectedStepMs = expectedStepMs * 0.7 + deltaMs * 0.3;
        } else if (snap.bulletTimeActive) {
          expectedStepMs = DEFAULT_TICK_MS * 4;
        } else {
          expectedStepMs = DEFAULT_TICK_MS;
        }
      }
      prevSnap = currSnap;
      currSnap = snap;
    }

    currDebugDraws = opts.debugDraws !== undefined ? opts.debugDraws : null;
    lastPushTimeMs = now;

    if (Array.isArray(snap.bullets)) {
      activeBulletIds.clear();
      for (let i = 0; i < snap.bullets.length; i += 1) {
        const b = snap.bullets[i];
        if (!b || b.id === undefined) continue;
        activeBulletIds.add(b.id);
        appendBulletTrailPoint(b.id, b.x, b.y);
      }
      for (const existingId of bulletTrails.keys()) {
        if (!activeBulletIds.has(existingId)) {
          releaseBulletTrail(existingId);
        }
      }
    }

    if (!opts.suppressEvents && Array.isArray(snap.events) && snap.events.length > 0) {
      processSnapshotEventsInternal(snap.events, snap);
      if (onEvents) {
        onEvents(snap.events, snap);
      }
    }
  }

  function renderFrame(now, viewOpts = {}) {
    if (!ctx || !canvasEl) return;
    const renderStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const frameNow = Number.isFinite(now) ? now : renderStart;

    let dtSec = 1 / 60;
    if (lastFrameTimeMs > 0) {
      const deltaMs = frameNow - lastFrameTimeMs;
      if (deltaMs > 0.5 && deltaMs < 250) {
        dtSec = deltaMs / 1000;
        const instFps = 1000 / deltaMs;
        fps = fps === 0 ? instFps : fps * 0.9 + instFps * 0.1;
      }
    }
    lastFrameTimeMs = frameNow;

    const snap = currSnap;
    const map = currentMap || snap?.map || null;
    const nameOnly = Boolean(viewOpts.nameOnly);
    const theme = detectEffectiveTheme();
    const activePalette = resolveMapPalette(map?.theme);

    ctx.save();
    ctx.setTransform(cachedDpr, 0, 0, cachedDpr, 0, 0);
    const deskBg =
      theme === 'dark'
        ? activePalette.isDark
          ? activePalette.outerBg
          : '#161513'
        : activePalette.outerBg;
    ctx.fillStyle = deskBg;
    ctx.fillRect(0, 0, logicalW, logicalH);

    if (!snap || !map) {
      ctx.fillStyle = theme === 'dark' || activePalette.isDark ? '#c9c4b8' : '#57554f';
      ctx.font = '600 15px "Microsoft YaHei UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('等待开局信号或选择历史回放...', logicalW * 0.5, logicalH * 0.5);
      ctx.restore();
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : frameNow) - renderStart;
      renderMs = renderMs === 0 ? elapsed : renderMs * 0.85 + elapsed * 0.15;
      return;
    }

    const mapW = Number(map.width) || 720;
    const mapH = Number(map.height) || 560;

    const denom = expectedStepMs > 1 ? expectedStepMs : DEFAULT_TICK_MS;
    const alpha = prevSnap && prevSnap !== snap ? clamp((frameNow - lastPushTimeMs) / denom, 0, 1) : 1;
    lastAlpha = alpha;

    prevTanksById.clear();
    if (prevSnap && Array.isArray(prevSnap.tanks)) {
      for (let i = 0; i < prevSnap.tanks.length; i += 1) {
        const pt = prevSnap.tanks[i];
        if (pt) prevTanksById.set(pt.id, pt);
      }
    }
    prevBulletsById.clear();
    if (prevSnap && Array.isArray(prevSnap.bullets)) {
      for (let i = 0; i < prevSnap.bullets.length; i += 1) {
        const pb = prevSnap.bullets[i];
        if (pb) prevBulletsById.set(pb.id, pb);
      }
    }

    chargingOwnerIds.clear();
    laserWarningByOwnerId.clear();
    if (Array.isArray(snap.laserWarnings)) {
      for (let i = 0; i < snap.laserWarnings.length; i += 1) {
        const w = snap.laserWarnings[i];
        if (w && w.ownerId) {
          chargingOwnerIds.add(w.ownerId);
          laserWarningByOwnerId.set(w.ownerId, w);
        }
      }
    }

    // Smooth camera focus for 0.25x Bullet-Time
    const focusTarget = snap.bulletTimeActive && snap.bulletTimeFocus ? snap.bulletTimeFocus : null;
    const targetZoom = focusTarget ? 1.15 : 1;
    const targetFocusX = focusTarget ? Number(focusTarget.x ?? mapW * 0.5) : mapW * 0.5;
    const targetFocusY = focusTarget ? Number(focusTarget.y ?? mapH * 0.5) : mapH * 0.5;

    if (!camInitialized) {
      camZoom = targetZoom;
      camFocusX = targetFocusX;
      camFocusY = targetFocusY;
      camInitialized = true;
    } else {
      const lerpRate = 1 - Math.exp(-dtSec * 8.5);
      camZoom += (targetZoom - camZoom) * lerpRate;
      camFocusX += (targetFocusX - camFocusX) * lerpRate;
      camFocusY += (targetFocusY - camFocusY) * lerpRate;
    }

    stepFxPools(snap, dtSec);

    // Viewport fit transform honoring inset padding (so video HUD bands never overlap the map)
    const availW = Math.max(80, logicalW - padInsets.left - padInsets.right);
    const availH = Math.max(80, logicalH - padInsets.top - padInsets.bottom);
    const baseScale = Math.min(availW / mapW, availH / mapH);
    const scale = baseScale * camZoom;
    const centerX = padInsets.left + availW * 0.5;
    const centerY = padInsets.top + availH * 0.5;
    const shakeX = shakeAmp > 0 ? (Math.random() - 0.5) * shakeAmp * 2 : 0;
    const shakeY = shakeAmp > 0 ? (Math.random() - 0.5) * shakeAmp * 2 : 0;

    ctx.save();
    ctx.translate(centerX + shakeX, centerY + shakeY);
    ctx.scale(scale, scale);
    ctx.translate(-camFocusX, -camFocusY);

    // Subtle tabletop board drop shadow under the arena plinth
    ctx.fillStyle =
      theme === 'dark' || activePalette.isDark
        ? 'rgba(0, 0, 0, 0.48)'
        : 'rgba(34, 30, 24, 0.14)';
    ctx.fillRect(6, 8, mapW, mapH);

    // 1. Pre-rendered architectural tabletop maze cache
    const cache = ensureMazeCache(map);
    if (cache) {
      ctx.drawImage(cache, 0, 0, mapW, mapH);
    } else {
      ctx.fillStyle = activePalette.floorMid;
      ctx.fillRect(0, 0, mapW, mapH);
    }

    // Crisp outer board registration hairline
    ctx.strokeStyle =
      theme === 'dark' && !activePalette.isDark
        ? 'rgba(240, 234, 222, 0.22)'
        : activePalette.plinthBorder;
    ctx.lineWidth = 1.25;
    ctx.strokeRect(-4.5, -4.5, mapW + 9, mapH + 9);

    // 2. Sudden Death tactical boundary wash (restrained war-room red-ink border, no neon glare)
    const sd = normalizeSuddenDeathRect(snap.suddenDeathRect, map);
    if (sd && sd.isShrinking) {
      const prevSd = prevSnap ? normalizeSuddenDeathRect(prevSnap.suddenDeathRect, map) : null;
      const minX = prevSd && alpha < 1 ? prevSd.minX + (sd.minX - prevSd.minX) * alpha : sd.minX;
      const minY = prevSd && alpha < 1 ? prevSd.minY + (sd.minY - prevSd.minY) * alpha : sd.minY;
      const maxX = prevSd && alpha < 1 ? prevSd.maxX + (sd.maxX - prevSd.maxX) * alpha : sd.maxX;
      const maxY = prevSd && alpha < 1 ? prevSd.maxY + (sd.maxY - prevSd.maxY) * alpha : sd.maxY;

      ctx.save();
      ctx.fillStyle = activePalette.isDark
        ? 'rgba(201, 52, 36, 0.22)'
        : 'rgba(201, 52, 36, 0.14)';
      ctx.fillRect(0, 0, mapW, Math.max(0, minY));
      ctx.fillRect(0, maxY, mapW, Math.max(0, mapH - maxY));
      ctx.fillRect(0, minY, Math.max(0, minX), Math.max(0, maxY - minY));
      ctx.fillRect(maxX, minY, Math.max(0, mapW - maxX), Math.max(0, maxY - minY));

      ctx.strokeStyle = '#c93424';
      ctx.lineWidth = 2.0;
      safeSetLineDash(ctx, DASH_SD);
      ctx.lineDashOffset = -((frameNow * 0.03) % 12);
      ctx.strokeRect(minX, minY, Math.max(0, maxX - minX), Math.max(0, maxY - minY));
      safeSetLineDash(ctx, DASH_EMPTY);
      ctx.restore();
    }

    // 3. Muted pooled tread imprints
    for (let i = 0; i < treadCount; i += 1) {
      drawTreadMark2D(ctx, treads[i]);
    }

    // 4. Tactile enamel supply crates (subtle gentle float, zero neon glare)
    if (Array.isArray(snap.powerups) && snap.powerups.length > 0) {
      for (let i = 0; i < snap.powerups.length; i += 1) {
        const p = snap.powerups[i];
        if (!p) continue;
        const pKind = String(p.kind || p.type || 'SHIELD').toUpperCase();
        const bob = Math.sin(frameNow * 0.004 + i * 1.4) * 1.2;
        const crateSprite = getCrateSprite(pKind);
        if (crateSprite) {
          ctx.drawImage(crateSprite, p.x - 16, p.y - 16 + bob, 32, 32);
        } else {
          ctx.save();
          ctx.translate(p.x, p.y + bob);
          drawCrateVectorBody(ctx, pKind);
          ctx.restore();
        }
      }
    }

    // 5. Optional BrainOverlay (AI debugDraw rays & waypoints)
    const showBrain = Boolean(viewOpts.brainOverlay);
    const debugMap = viewOpts.debugDraws || currDebugDraws;
    if (showBrain && Array.isArray(snap.tanks)) {
      for (let i = 0; i < snap.tanks.length; i += 1) {
        const tank = snap.tanks[i];
        if (!tank || tank.alive === false) continue;
        const draws =
          Array.isArray(tank.debugDraw) && tank.debugDraw.length > 0
            ? tank.debugDraw
            : debugMap?.[tank.id];
        if (!Array.isArray(draws) || draws.length === 0) continue;

        for (let di = 0; di < draws.length; di += 1) {
          const item = draws[di];
          if (!item) continue;
          const drawColor = item.color || tank.color || '#235789';
          ctx.save();
          ctx.strokeStyle = drawColor;
          ctx.fillStyle = drawColor;
          ctx.globalAlpha = 0.78;
          if (
            item.type === 'line' &&
            Number.isFinite(item.x1) &&
            Number.isFinite(item.y1) &&
            Number.isFinite(item.x2) &&
            Number.isFinite(item.y2)
          ) {
            ctx.lineWidth = 1.4;
            safeSetLineDash(ctx, DASH_BRAIN);
            ctx.beginPath();
            ctx.moveTo(item.x1, item.y1);
            ctx.lineTo(item.x2, item.y2);
            ctx.stroke();
            safeSetLineDash(ctx, DASH_EMPTY);
            ctx.beginPath();
            ctx.arc(item.x2, item.y2, 2.4, 0, TWO_PI);
            ctx.fill();
          } else if (
            item.type === 'circle' &&
            Number.isFinite(item.x) &&
            Number.isFinite(item.y) &&
            Number.isFinite(item.r ?? item.radius)
          ) {
            ctx.lineWidth = 1.35;
            ctx.beginPath();
            ctx.arc(item.x, item.y, Math.max(2, item.r ?? item.radius), 0, TWO_PI);
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    }

    // 6. 100% BORDERLESS PROJECTILES (zero dark outline strokes, zero light pollution!)
    tankColorById.clear();
    tankBulletColorById.clear();
    if (Array.isArray(snap.tanks)) {
      for (let i = 0; i < snap.tanks.length; i += 1) {
        const t = snap.tanks[i];
        if (!t) continue;
        tankColorById.set(t.id, normalizeHexColor(t.color) || t.color || '#c93424');
        const customBullet = normalizeHexColor(t.bulletColor);
        if (customBullet) tankBulletColorById.set(t.id, customBullet);
      }
    }

    if (Array.isArray(snap.bullets)) {
      for (let i = 0; i < snap.bullets.length; i += 1) {
        const b = snap.bullets[i];
        if (!b) continue;
        const prevB = prevBulletsById.get(b.id);
        const interp = canInterpolateBullet(prevB, b) && alpha < 1;
        const bx = interp ? prevB.x + (b.x - prevB.x) * alpha : b.x;
        const by = interp ? prevB.y + (b.y - prevB.y) * alpha : b.y;
        const bKind = b.kind || b.type || 'NORMAL';
        const isHoming = bKind === 'HOMING';
        const isBreacher = bKind === 'BREACHER';

        const ownerBulletColor =
          normalizeHexColor(b.bulletColor) ||
          tankBulletColorById.get(b.ownerId) ||
          tankColorById.get(b.ownerId) ||
          normalizeHexColor(b.color) ||
          '#c93424';

        const bColor = bKind === 'LASER' ? '#c93424' : ownerBulletColor;
        const trailColor = isBreacher ? '#c85a17' : bColor;
        const rad = Number(b.radius) || (isBreacher ? 5.5 : isHoming ? 4.5 : 3.5);

        // Clean tapered wake ribbon (no muddy stroke, no garish glow)
        const trail = bulletTrails.get(b.id);
        if (trail && trail.len > 1) {
          ctx.save();
          ctx.lineCap = 'round';
          const startIdx = (trail.head - trail.len + TRAIL_CAPACITY) % TRAIL_CAPACITY;
          const widthMul = isBreacher ? 1.55 : isHoming ? 1.25 : 1.15;
          const baseAlpha = isBreacher ? 0.42 : isHoming ? 0.36 : 0.32;

          ctx.strokeStyle = trailColor;
          for (let ti = 1; ti < trail.len; ti += 1) {
            const prevIdx = (startIdx + ti - 1) % TRAIL_CAPACITY;
            const curIdx = (startIdx + ti) % TRAIL_CAPACITY;
            const ratio = ti / trail.len;
            ctx.globalAlpha = ratio * baseAlpha;
            ctx.lineWidth = rad * widthMul * ratio;
            ctx.beginPath();
            ctx.moveTo(trail.xs[prevIdx], trail.ys[prevIdx]);
            ctx.lineTo(trail.xs[curIdx], trail.ys[curIdx]);
            ctx.stroke();
          }
          ctx.restore();
        }

        const heading =
          Number.isFinite(b.vx) && Number.isFinite(b.vy) && (Math.abs(b.vx) > 1e-4 || Math.abs(b.vy) > 1e-4)
            ? Math.atan2(b.vy, b.vx)
            : Number(b.angle) || 0;

        if (isBreacher) {
          // Pure borderless incendiary artillery shell (NO stroke outline!)
          ctx.save();
          ctx.translate(bx, by);
          ctx.rotate(heading);

          // Soft warm plume tail
          ctx.fillStyle = 'rgba(224, 134, 42, 0.55)';
          ctx.beginPath();
          ctx.moveTo(-4.0, -2.8);
          ctx.lineTo(-10.5, 0);
          ctx.lineTo(-4.0, 2.8);
          ctx.closePath();
          ctx.fill();

          // Sleek borderless heavy shell body
          ctx.fillStyle = '#c85a17';
          ctx.beginPath();
          ctx.moveTo(7.4, 0);
          ctx.lineTo(3.2, -3.5);
          ctx.lineTo(-4.4, -3.3);
          ctx.lineTo(-5.8, -4.8);
          ctx.lineTo(-4.6, 0);
          ctx.lineTo(-5.8, 4.8);
          ctx.lineTo(-4.4, 3.3);
          ctx.lineTo(3.2, 3.5);
          ctx.closePath();
          ctx.fill();

          // Owner identification stripe + warm bright tip (borderless)
          ctx.fillStyle = ownerBulletColor;
          ctx.fillRect(-1.8, -3.2, 2.6, 6.4);
          ctx.fillStyle = '#fff5d6';
          ctx.beginPath();
          ctx.arc(3.0, 0, 2.0, 0, TWO_PI);
          ctx.fill();
          ctx.restore();
        } else if (isHoming) {
          // Understated thin lock reticle + pure borderless finned rocket dart (NO stroke on missile!)
          ctx.save();
          ctx.translate(bx, by);
          ctx.rotate(frameNow * 0.003);
          ctx.strokeStyle = colorWithAlpha(bColor, 0.45);
          ctx.lineWidth = 1.0;
          safeSetLineDash(ctx, DASH_HOMING);
          ctx.beginPath();
          ctx.arc(0, 0, rad + 4.0, 0, TWO_PI);
          ctx.stroke();
          safeSetLineDash(ctx, DASH_EMPTY);
          ctx.restore();

          ctx.save();
          ctx.translate(bx, by);
          ctx.rotate(heading);

          // Exhaust plume
          ctx.fillStyle = colorWithAlpha('#d98a2b', 0.6);
          ctx.beginPath();
          ctx.moveTo(-4.0, -1.6);
          ctx.lineTo(-8.8, 0);
          ctx.lineTo(-4.0, 1.6);
          ctx.closePath();
          ctx.fill();

          // Pure borderless missile dart
          ctx.fillStyle = bColor;
          ctx.beginPath();
          ctx.moveTo(7.0, 0);
          ctx.lineTo(2.0, -2.4);
          ctx.lineTo(-3.4, -2.0);
          ctx.lineTo(-5.4, -3.9);
          ctx.lineTo(-4.0, 0);
          ctx.lineTo(-5.4, 3.9);
          ctx.lineTo(-3.4, 2.0);
          ctx.lineTo(2.0, 2.4);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = '#fffaf0';
          ctx.beginPath();
          ctx.moveTo(6.6, 0);
          ctx.lineTo(2.6, -1.1);
          ctx.lineTo(2.6, 1.1);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        } else {
          // Normal / Scatter shell: 100% BORDERLESS pure crisp solid orb (NO ctx.stroke()!)
          // Grounded tiny drop shadow on light boards for physical depth
          if (!activePalette.isDark) {
            ctx.fillStyle = 'rgba(24, 22, 18, 0.16)';
            ctx.beginPath();
            ctx.arc(bx + 1.0, by + 1.4, rad + 0.15, 0, TWO_PI);
            ctx.fill();
          }

          // Pure vivid solid borderless shell body
          ctx.fillStyle = bColor;
          ctx.beginPath();
          ctx.arc(bx, by, rad + 0.35, 0, TWO_PI);
          ctx.fill();

          // Subtle top-left enamel specular highlight dot (borderless)
          ctx.fillStyle = 'rgba(255, 253, 248, 0.78)';
          ctx.beginPath();
          ctx.arc(bx - rad * 0.28, by - rad * 0.28, Math.max(1.1, rad * 0.34), 0, TWO_PI);
          ctx.fill();
        }
      }
    }

    // 7. Tanks: 9 real-world + classic silhouettes, split into HULL (hullAngle) + INDEPENDENT TURRET (turretAngle)
    if (Array.isArray(snap.tanks)) {
      for (let i = 0; i < snap.tanks.length; i += 1) {
        const tank = snap.tanks[i];
        if (!tank) continue;
        const hullColor = normalizeHexColor(tank.color) || tank.color || '#c93424';
        const accentColor =
          normalizeHexColor(tank.accentColor) ||
          normalizeHexColor(tank.accent) ||
          '#f2d3a8';
        const barrelColor =
          normalizeHexColor(tank.barrelColor) ||
          '#3a3d40';
        const chassisStyle = resolveRenderChassisId(tank.chassisStyle);
        const radius = Number(tank.radius) || 13;

        if (tank.alive === false) {
          // Wrecked matte burnt hull marker
          ctx.save();
          ctx.translate(tank.x, tank.y);
          ctx.rotate(tank.angle || 0);
          ctx.globalAlpha = 0.36;
          ctx.fillStyle = '#484a4d';
          traceRoundedRect(ctx, -12, -9.5, 24, 19, 3);
          ctx.fill();
          ctx.strokeStyle = '#c93424';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(-5.5, -5.5);
          ctx.lineTo(5.5, 5.5);
          ctx.moveTo(5.5, -5.5);
          ctx.lineTo(-5.5, 5.5);
          ctx.stroke();
          ctx.restore();
          continue;
        }

        const prevTank = prevTanksById.get(tank.id);
        const pose = lerpTankPose(prevTank, tank, alpha);
        const tx = pose.x;
        const ty = pose.y;
        const hullAngle = pose.angle;
        const turretAngle = pose.turretAngle;

        const activeWeapon = tank.specialWeapon || tank.weapon;
        const isOverdrive = Number(tank.overdriveTicks) > 0;
        const isCloaked = Number(tank.cloakTicks) > 0;
        const isAmmoBoost = Number(tank.ammoBoostTicks) > 0 || Number(tank.ammoCapBoostTicks) > 0;
        const tacticalItem = tank.tacticalItem || null;
        const isChargingLaser = chargingOwnerIds.has(tank.id);

        // 4-bounce optical rangefinder sightline preview along INDEPENDENT turretAngle!
        if (activeWeapon === 'LASER' && !isChargingLaser) {
          const dx = Math.cos(turretAngle);
          const dy = Math.sin(turretAngle);
          const muzzleX = tx + dx * (radius + 2);
          const muzzleY = ty + dy * (radius + 2);
          const ptCount = traceLaserPreviewPoints(
            muzzleX,
            muzzleY,
            dx,
            dy,
            map.walls,
            LASER_PREVIEW_MAX_BOUNCES,
            LASER_PREVIEW_MAX_RANGE,
            laserPreviewPts
          );
          if (ptCount >= 2) {
            ctx.save();
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            safeSetLineDash(ctx, DASH_SIGHT);
            ctx.lineDashOffset = -((frameNow * 0.03) % 10);

            ctx.beginPath();
            ctx.moveTo(laserPreviewPts[0].x, laserPreviewPts[0].y);
            for (let pi = 1; pi < ptCount; pi += 1) {
              ctx.lineTo(laserPreviewPts[pi].x, laserPreviewPts[pi].y);
            }
            ctx.strokeStyle = 'rgba(201, 52, 36, 0.58)';
            ctx.lineWidth = 1.3;
            ctx.stroke();
            safeSetLineDash(ctx, DASH_EMPTY);

            // Crisp tiny reflection bounce crosshairs
            ctx.strokeStyle = '#c93424';
            ctx.lineWidth = 1.05;
            for (let pi = 1; pi < ptCount - 1; pi += 1) {
              const bp = laserPreviewPts[pi];
              ctx.beginPath();
              ctx.moveTo(bp.x - 3.2, bp.y);
              ctx.lineTo(bp.x + 3.2, bp.y);
              ctx.moveTo(bp.x, bp.y - 3.2);
              ctx.lineTo(bp.x, bp.y + 3.2);
              ctx.stroke();
            }
            ctx.restore();
          }
        }

        // Restrained tactical status rings under chassis (zero neon light pollution)
        const teamColor = resolveFactionHaloColor(tank.team);
        if (teamColor) {
          ctx.save();
          if (isCloaked) ctx.globalAlpha = 0.42;
          ctx.strokeStyle = colorWithAlpha(teamColor, 0.85);
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.arc(tx, ty, radius + 4.4, 0, TWO_PI);
          ctx.stroke();
          ctx.restore();
        }

        if (isAmmoBoost) {
          ctx.save();
          ctx.translate(tx, ty);
          ctx.rotate(-frameNow * 0.003);
          ctx.strokeStyle = 'rgba(184, 115, 20, 0.72)';
          ctx.lineWidth = 1.5;
          safeSetLineDash(ctx, DASH_AMMO);
          ctx.beginPath();
          ctx.arc(0, 0, radius + 6.4, 0, TWO_PI);
          ctx.stroke();
          safeSetLineDash(ctx, DASH_EMPTY);
          ctx.restore();
        }

        if (isOverdrive) {
          ctx.save();
          ctx.translate(tx, ty);
          ctx.rotate(frameNow * 0.0045);
          ctx.strokeStyle = 'rgba(200, 90, 23, 0.78)';
          ctx.lineWidth = 1.6;
          safeSetLineDash(ctx, DASH_OD);
          ctx.beginPath();
          ctx.arc(0, 0, radius + 8.0, 0, TWO_PI);
          ctx.stroke();
          safeSetLineDash(ctx, DASH_EMPTY);
          ctx.restore();
        }

        if (tacticalItem === 'EMP' || tacticalItem === 'SHOCKWAVE') {
          ctx.save();
          ctx.translate(tx, ty);
          ctx.rotate(frameNow * 0.0028);
          ctx.strokeStyle =
            tacticalItem === 'EMP' ? 'rgba(31, 110, 117, 0.85)' : 'rgba(53, 92, 125, 0.85)';
          ctx.lineWidth = 1.65;
          safeSetLineDash(ctx, DASH_EMP);
          ctx.beginPath();
          ctx.arc(0, 0, radius + 9.4, 0, TWO_PI);
          ctx.stroke();
          safeSetLineDash(ctx, DASH_EMPTY);
          ctx.restore();
        }

        if (tank.shield || tank.hasShield) {
          ctx.save();
          ctx.strokeStyle = colorWithAlpha('#235789', isCloaked ? 0.45 : 0.82);
          ctx.fillStyle = colorWithAlpha('#235789', 0.09);
          ctx.lineWidth = 1.65;
          ctx.beginPath();
          ctx.arc(tx, ty, radius + 5.6, 0, TWO_PI);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }

        // === TANK LAYER A: HULL rotated by hullAngle ===
        const recoilAmt = (recoilByTankId.get(tank.id) || 0) * 4.2;
        ctx.save();
        ctx.translate(tx, ty);
        if (isCloaked) ctx.globalAlpha = 0.34;

        ctx.save();
        ctx.rotate(hullAngle);
        if (isOverdrive) {
          // Restrained twin warm exhaust plumes
          for (let side = -1; side <= 1; side += 2) {
            const flameLen = 7.5 + 3.5 * Math.sin(frameNow * 0.045 + side * 1.2 + tx * 0.08);
            const fy = side * 4.8;
            ctx.fillStyle = 'rgba(200, 90, 23, 0.80)';
            ctx.beginPath();
            ctx.moveTo(-12.8, fy - 2.3);
            ctx.lineTo(-12.8 - flameLen, fy);
            ctx.lineTo(-12.8, fy + 2.3);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = '#f5c25b';
            ctx.beginPath();
            ctx.moveTo(-12.8, fy - 1.2);
            ctx.lineTo(-12.8 - flameLen * 0.58, fy);
            ctx.lineTo(-12.8, fy + 1.2);
            ctx.closePath();
            ctx.fill();
          }
        }
        drawTankHull2D(ctx, chassisStyle, hullColor, accentColor, Boolean(tank.overheated));
        ctx.restore();

        // === TANK LAYER B: INDEPENDENT TURRET rotated by turretAngle ===
        ctx.save();
        ctx.rotate(turretAngle);
        drawTankTurret2D(ctx, chassisStyle, hullColor, accentColor, barrelColor, recoilAmt);
        ctx.restore();

        // CLOAK dashed stealth outline so spectators can track camouflaged tanks
        if (isCloaked) {
          ctx.globalAlpha = 0.82;
          ctx.strokeStyle = '#6b4984';
          ctx.lineWidth = 1.25;
          safeSetLineDash(ctx, DASH_CLOAK);
          ctx.lineDashOffset = -((frameNow * 0.02) % 14);
          ctx.beginPath();
          ctx.arc(0, 0, radius + 3.6, 0, TWO_PI);
          ctx.stroke();
          safeSetLineDash(ctx, DASH_EMPTY);
        }

        ctx.restore();

        // Ammo gauge pips below tank (suppressed in nameOnly mode)
        if (!nameOnly) {
          const maxAmmo = Math.max(1, Number(tank.maxAmmo) || 5);
          const curAmmo = Math.max(0, Math.min(maxAmmo, Number(tank.ammo ?? maxAmmo)));
          const pipSpan = Math.min(34, maxAmmo * 6);
          const startX = tx - pipSpan * 0.5 + 2;
          const pipY = ty + radius + 7.5;
          const activePip = isAmmoBoost ? '#b87314' : hullColor;
          const emptyPip = activePalette.isDark
            ? 'rgba(230, 224, 210, 0.22)'
            : 'rgba(30, 34, 38, 0.18)';
          for (let pi = 0; pi < maxAmmo; pi += 1) {
            const px = startX + pi * (pipSpan / maxAmmo);
            ctx.fillStyle = pi < curAmmo ? activePip : emptyPip;
            ctx.beginPath();
            ctx.arc(px, pipY, 2.05, 0, TWO_PI);
            ctx.fill();
          }
        }

        // Editorial crisp nameplate pill (auto high-contrast for light & dark boards)
        const label = formatTankDisplayLabel(tank, { nameOnly });
        const labelFont = '600 10.5px "Microsoft YaHei UI", system-ui, sans-serif';
        const textW = getCachedTextWidth(labelFont, label);

        ctx.save();
        if (isCloaked) ctx.globalAlpha = 0.65;
        ctx.font = labelFont;
        ctx.strokeStyle = isCloaked
          ? '#6b4984'
          : isAmmoBoost
            ? '#b87314'
            : activePalette.labelBorder;
        ctx.lineWidth = isCloaked || isAmmoBoost ? 1.2 : 0.85;

        let pillTopY = Math.max(8, ty - radius - 14) - 8;
        if (nameOnly) {
          const dotR = 2.6;
          const padX = 6;
          const dotGap = 4.2;
          const pillW = padX + dotR * 2 + dotGap + textW + padX;
          const pillX = tx - pillW * 0.5;
          const ly = Math.max(10, ty - radius - 11);
          pillTopY = ly - 7.5;

          ctx.fillStyle = activePalette.labelBg;
          traceRoundedRect(ctx, pillX, pillTopY, pillW, 15, 7.5);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = hullColor;
          ctx.beginPath();
          ctx.arc(pillX + padX + dotR, ly, dotR, 0, TWO_PI);
          ctx.fill();

          ctx.fillStyle = activePalette.labelInk;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, pillX + padX + dotR * 2 + dotGap, ly + 0.5);
        } else {
          const labelW = textW + 12;
          const ly = Math.max(10, ty - radius - 14);
          pillTopY = ly - 8;
          ctx.fillStyle = activePalette.labelBg;
          traceRoundedRect(ctx, tx - labelW * 0.5, pillTopY, labelW, 15.5, 4);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = activePalette.labelInk;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, tx, ly);
        }

        // Laser charge-up micro progress bar
        const activeWarn = laserWarningByOwnerId.get(tank.id);
        if (activeWarn && !nameOnly) {
          const totalTicks = Math.max(1, Number(activeWarn.totalChargeTicks) || 15);
          const remTicks = Math.max(0, Number(activeWarn.ticksRemaining ?? totalTicks));
          const prog = clamp(1 - remTicks / totalTicks, 0, 1);
          const barW = Math.max(44, textW + 8);
          const barH = 3.8;
          const barX = tx - barW * 0.5;
          const barY = Math.max(3, pillTopY - barH - 2.5);

          ctx.fillStyle = activePalette.labelBg;
          traceRoundedRect(ctx, barX, barY, barW, barH, 1.5);
          ctx.fill();
          ctx.fillStyle = '#d9381e';
          traceRoundedRect(ctx, barX, barY, Math.max(2, barW * prog), barH, 1.5);
          ctx.fill();
        }
        ctx.restore();

        // Speech taunt bubble (suppressed in nameOnly mode)
        const tauntMsg = tank.tauntText || tank.taunt;
        if (!nameOnly && tauntMsg) {
          drawTauntBubble(tx, ty, tauntMsg, mapW, activePalette);
        }
      }
    }

    // 8. Tactile shockwave domes & breacher blast waves
    for (let i = 0; i < shockwaveDomeCount; i += 1) {
      const dm = shockwaveDomes[i];
      const prog = clamp(1 - dm.life / Math.max(0.01, dm.maxLife), 0, 1);
      const fade = clamp(1 - prog * 0.88, 0.06, 1);
      const r = Math.max(4, dm.r);

      ctx.save();
      ctx.fillStyle = colorWithAlpha(dm.color, (dm.kind === 'breacher' ? 0.22 : 0.10) * fade);
      ctx.beginPath();
      ctx.arc(dm.x, dm.y, r, 0, TWO_PI);
      ctx.fill();

      ctx.strokeStyle = colorWithAlpha(dm.color, 0.78 * fade);
      ctx.lineWidth = Math.max(1.2, 3.0 * fade);
      ctx.beginPath();
      ctx.arc(dm.x, dm.y, r, 0, TWO_PI);
      ctx.stroke();
      ctx.restore();
    }

    // 8.2 EMP pulses (restrained crisp tactical rings)
    if (Array.isArray(snap.empPulses) && snap.empPulses.length > 0) {
      for (let i = 0; i < snap.empPulses.length; i += 1) {
        const pulse = snap.empPulses[i];
        if (!pulse || !Number.isFinite(pulse.x) || !Number.isFinite(pulse.y)) continue;
        const maxTtl = Math.max(1, Number(pulse.maxTtlTicks) || 22);
        const ttl = clamp(Number(pulse.ttlTicks ?? 0), 0, maxTtl);
        const rawProgress = clamp(1 - ttl / maxTtl, 0, 1);
        const progress = Math.max(0.06, rawProgress);
        const fade = clamp(1 - rawProgress * 0.85, 0.1, 1);
        const r = Math.max(16, Number(pulse.radius) || 165) * progress;

        ctx.save();
        ctx.fillStyle = colorWithAlpha('#1f6e75', 0.08 * fade);
        ctx.beginPath();
        ctx.arc(pulse.x, pulse.y, r, 0, TWO_PI);
        ctx.fill();

        ctx.strokeStyle = colorWithAlpha('#1f6e75', 0.80 * fade);
        ctx.lineWidth = Math.max(1.1, 2.4 * fade);
        ctx.stroke();

        ctx.strokeStyle = colorWithAlpha('#1f6e75', 0.48 * fade);
        ctx.lineWidth = 1.1;
        safeSetLineDash(ctx, DASH_EMP);
        ctx.beginPath();
        ctx.arc(pulse.x, pulse.y, r * 0.76, 0, TWO_PI);
        ctx.stroke();
        safeSetLineDash(ctx, DASH_EMPTY);
        ctx.restore();
      }
    }

    // 8.4 Optical Laser Charge-Up Telegraphs (clean vermilion targeting line, zero neon bloom)
    if (Array.isArray(snap.laserWarnings) && snap.laserWarnings.length > 0) {
      for (let i = 0; i < snap.laserWarnings.length; i += 1) {
        const warn = snap.laserWarnings[i];
        if (!warn || !Array.isArray(warn.points) || warn.points.length < 2) continue;
        const pts = warn.points;
        const total = Math.max(1, Number(warn.totalChargeTicks) || 15);
        const rem = Math.max(0, Number(warn.ticksRemaining ?? total));
        const progress = clamp(1 - rem / total, 0, 1);

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let pi = 1; pi < pts.length; pi += 1) {
          ctx.lineTo(pts[pi].x, pts[pi].y);
        }

        if (progress < 0.45) {
          safeSetLineDash(ctx, DASH_WARN_LOOSE);
          ctx.lineDashOffset = -((frameNow * 0.06) % 14);
        } else if (progress < 0.75) {
          safeSetLineDash(ctx, DASH_WARN_TIGHT);
          ctx.lineDashOffset = -((frameNow * 0.1) % 7);
        } else {
          safeSetLineDash(ctx, DASH_EMPTY);
        }

        ctx.strokeStyle = colorWithAlpha('#d9381e', 0.24 + 0.25 * progress);
        ctx.lineWidth = 3.8 + progress * 2.2;
        ctx.stroke();

        ctx.strokeStyle = colorWithAlpha('#d9381e', 0.85 + 0.15 * progress);
        ctx.lineWidth = 1.4 + progress * 1.0;
        ctx.stroke();
        safeSetLineDash(ctx, DASH_EMPTY);

        // Bounce node target rings
        ctx.strokeStyle = '#d9381e';
        ctx.lineWidth = 1.15;
        for (let pi = 1; pi < pts.length - 1; pi += 1) {
          ctx.beginPath();
          ctx.arc(pts[pi].x, pts[pi].y, 3.2 + progress * 1.4, 0, TWO_PI);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 8.6 Discharged 4-Bounce Optical Laser Beams (crisp surgical beam, zero garish floodlight)
    if (Array.isArray(snap.laserBeams) && snap.laserBeams.length > 0) {
      for (let i = 0; i < snap.laserBeams.length; i += 1) {
        const beam = snap.laserBeams[i];
        if (!beam || !Array.isArray(beam.points) || beam.points.length < 2) continue;
        const pts = beam.points;
        const maxTtl = Math.max(1, Number(beam.maxTtlTicks) || 28);
        const ttl = clamp(Number(beam.ttlTicks ?? 0), 0, maxTtl);
        const fade = clamp(ttl / maxTtl, 0, 1);
        const beamColor = beam.color || tankColorById.get(beam.ownerId) || '#d9381e';

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let pi = 1; pi < pts.length; pi += 1) {
          ctx.lineTo(pts[pi].x, pts[pi].y);
        }

        ctx.globalAlpha = clamp(0.26 * fade, 0, 1);
        ctx.strokeStyle = beamColor;
        ctx.lineWidth = Math.max(2.0, 9.5 * fade);
        ctx.stroke();

        ctx.globalAlpha = clamp(0.92 * fade, 0, 1);
        ctx.strokeStyle = beamColor;
        ctx.lineWidth = Math.max(1.0, 3.8 * fade);
        ctx.stroke();

        ctx.globalAlpha = clamp(fade, 0, 1);
        ctx.strokeStyle = '#fffdf8';
        ctx.lineWidth = Math.max(0.6, 1.5 * fade);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 9. Restrained matte flashes, expanding shock rings, smoke & debris particles
    for (let i = 0; i < flashCount; i += 1) {
      const fl = flashes[i];
      const a = clamp(fl.life / fl.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = a * 0.72;
      ctx.fillStyle = fl.color;
      ctx.beginPath();
      ctx.arc(fl.x, fl.y, fl.r * (0.5 + 0.5 * a), 0, TWO_PI);
      ctx.fill();
      ctx.restore();
    }

    for (let i = 0; i < shockwaveCount; i += 1) {
      const sw = shockwaves[i];
      ctx.save();
      ctx.globalAlpha = Math.max(0, sw.alpha * 0.85);
      ctx.strokeStyle = sw.color;
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.r, 0, TWO_PI);
      ctx.stroke();
      ctx.restore();
    }

    for (let i = 0; i < particleCount; i += 1) {
      const p = particles[i];
      const a = clamp(p.life / p.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = p.isSmoke ? a * 0.42 : a * 0.9;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, TWO_PI);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();

    // Subtle matte Bullet-Time frame indicator
    if (snap.bulletTimeActive) {
      ctx.save();
      ctx.strokeStyle = 'rgba(201, 52, 36, 0.65)';
      ctx.lineWidth = 3;
      ctx.strokeRect(2, 2, logicalW - 4, logicalH - 4);
      ctx.restore();
    }

    const showHud = viewOpts.showFpsHud !== undefined ? Boolean(viewOpts.showFpsHud) : showFpsHudDefault;
    const elapsed = (typeof performance !== 'undefined' ? performance.now() : frameNow) - renderStart;
    renderMs = renderMs === 0 ? elapsed : renderMs * 0.85 + elapsed * 0.15;

    if (showHud && !nameOnly) {
      const hudText = `${Math.round(fps || 60)} FPS · ${renderMs.toFixed(1)} ms`;
      const hudFont = '600 10.5px "Cascadia Code", Consolas, monospace';
      const hudW = getCachedTextWidth(hudFont, hudText) + 14;
      const hx = logicalW - hudW - 10;
      const hy = 10;
      ctx.save();
      ctx.fillStyle = activePalette.labelBg;
      ctx.strokeStyle = activePalette.labelBorder;
      ctx.lineWidth = 1;
      traceRoundedRect(ctx, hx, hy, hudW, 20, 4);
      ctx.fill();
      ctx.stroke();

      ctx.font = hudFont;
      ctx.fillStyle = activePalette.labelInk;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(hudText, hx + hudW * 0.5, hy + 10.5);
      ctx.restore();
    }

    ctx.restore();
  }

  function getMetrics() {
    return {
      fps: Number(fps.toFixed(1)),
      renderMs: Number(renderMs.toFixed(2)),
      interpolatedAlpha: Number(lastAlpha.toFixed(3)),
    };
  }

  function dispose() {
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', onWindowResize);
    }
    resetFx();
    crateSpriteCache.clear();
    grainPatternCache.clear();
    textWidthCache.clear();
    prevTanksById.clear();
    prevBulletsById.clear();
    tankColorById.clear();
    tankBulletColorById.clear();
    chargingOwnerIds.clear();
    laserWarningByOwnerId.clear();
    mazeCacheCanvas = null;
    mazeCacheMapRef = null;
  }

  return {
    setMap,
    pushSnapshot,
    resetFx,
    renderFrame,
    getMetrics,
    dispose,
  };
}
