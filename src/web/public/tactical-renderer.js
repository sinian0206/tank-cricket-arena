/**
 * @fileoverview Shared high-FPS tactical Canvas 2D renderer, snapshot interpolator,
 * pre-baked offscreen maze & glow sprite caches, and zero-GC FX pools.
 *
 * Pure `interpolateSnapshots` has zero DOM/Canvas dependencies so it can be unit-tested
 * directly in Node.js.
 */

const TWO_PI = Math.PI * 2;
const DEFAULT_TICK_MS = 1000 / 60;

const MAX_TREADS = 360;
const MAX_PARTICLES = 300;
const MAX_SHOCKWAVES = 48;
const MAX_FLASHES = 48;
const TRAIL_CAPACITY = 14;
const MAX_SPRITE_CACHE = 64;
const MAX_TEXT_CACHE = 256;

const CRATE_STYLES = Object.freeze({
  SHIELD: { color: '#38bdf8', highlight: '#bae6fd', core: '#082f49' },
  SCATTER: { color: '#fb923c', highlight: '#fed7aa', core: '#431407' },
  LASER: { color: '#e879f9', highlight: '#f5d0fe', core: '#4a044e' },
  MINE: { color: '#f43f5e', highlight: '#fbbf24', core: '#4c0519' },
  OVERDRIVE: { color: '#fbbf24', highlight: '#fef08a', core: '#451a03' },
  HOMING: { color: '#a3e635', highlight: '#ecfccb', core: '#1a2e05' },
  EMP: { color: '#22d3ee', highlight: '#cffafe', core: '#083344' },
});

const DEFAULT_CRATE_STYLE = Object.freeze({
  color: '#4ade80',
  highlight: '#dcfce7',
  core: '#052e16',
});

const TEAM_HALO_COLORS = Object.freeze({
  red: '#ef4444',
  blue: '#3b82f6',
  gold: '#f59e0b',
  green: '#10b981',
  purple: '#a855f7',
  orange: '#f97316',
});

const TEAM_HALO_FALLBACKS = Object.freeze([
  '#ef4444',
  '#3b82f6',
  '#f59e0b',
  '#10b981',
  '#a855f7',
  '#f97316',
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

const MAP_RENDER_PALETTES = Object.freeze({
  slate: Object.freeze({
    outerBg: '#090d16',
    floorTop: '#121927',
    floorMid: '#0e1420',
    floorBot: '#090e18',
    floorTileTint: 'rgba(148, 197, 255, 0.02)',
    microGridStroke: 'rgba(148, 163, 184, 0.042)',
    gridStroke: 'rgba(148, 163, 184, 0.11)',
    cornerCrossStroke: 'rgba(186, 230, 253, 0.25)',
    centerTickStroke: 'rgba(148, 163, 184, 0.09)',
    accentGuide: 'rgba(125, 211, 252, 0.16)',
    innerBase: '#1a2538',
    innerMid: '#465a75',
    innerCore: '#8fa5c2',
    innerSpecular: 'rgba(186, 230, 253, 0.30)',
    outerBase: '#24344d',
    outerMid: '#5f7696',
    outerCore: '#d4e0ee',
    outerSpecular: 'rgba(203, 213, 225, 0.38)',
    rivetCollarInner: '#293952',
    rivetCollarOuter: '#3a4f6d',
    rivetCoreInner: 'rgba(186, 230, 253, 0.42)',
    rivetCoreOuter: 'rgba(226, 232, 240, 0.62)',
    vignetteCenter: 'rgba(148, 197, 255, 0.015)',
    vignetteEdge: 'rgba(4, 7, 15, 0.28)',
  }),
  sandstone: Object.freeze({
    outerBg: '#1c1712',
    floorTop: '#2e261d',
    floorMid: '#262018',
    floorBot: '#1e1913',
    floorTileTint: 'rgba(245, 218, 172, 0.028)',
    microGridStroke: 'rgba(217, 188, 145, 0.045)',
    gridStroke: 'rgba(217, 188, 145, 0.12)',
    cornerCrossStroke: 'rgba(245, 214, 165, 0.28)',
    centerTickStroke: 'rgba(217, 188, 145, 0.10)',
    accentGuide: 'rgba(245, 198, 122, 0.18)',
    innerBase: '#3d3022',
    innerMid: '#7d664c',
    innerCore: '#cbb597',
    innerSpecular: 'rgba(254, 240, 215, 0.32)',
    outerBase: '#4a3b2a',
    outerMid: '#947a5b',
    outerCore: '#e7d7bf',
    outerSpecular: 'rgba(255, 247, 230, 0.40)',
    rivetCollarInner: '#544330',
    rivetCollarOuter: '#6b563e',
    rivetCoreInner: 'rgba(250, 224, 180, 0.46)',
    rivetCoreOuter: 'rgba(255, 243, 219, 0.65)',
    vignetteCenter: 'rgba(245, 214, 165, 0.02)',
    vignetteEdge: 'rgba(16, 12, 8, 0.32)',
  }),
  blueprint: Object.freeze({
    outerBg: '#091529',
    floorTop: '#12294a',
    floorMid: '#0e2240',
    floorBot: '#0a1932',
    floorTileTint: 'rgba(186, 230, 253, 0.025)',
    microGridStroke: 'rgba(147, 197, 253, 0.075)',
    gridStroke: 'rgba(186, 230, 253, 0.19)',
    cornerCrossStroke: 'rgba(224, 242, 254, 0.42)',
    centerTickStroke: 'rgba(186, 230, 253, 0.16)',
    accentGuide: 'rgba(224, 242, 254, 0.26)',
    innerBase: '#1b3b68',
    innerMid: '#5a8cc4',
    innerCore: '#d7ecff',
    innerSpecular: 'rgba(255, 255, 255, 0.46)',
    outerBase: '#234a80',
    outerMid: '#77a8db',
    outerCore: '#f0f8ff',
    outerSpecular: 'rgba(255, 255, 255, 0.56)',
    rivetCollarInner: '#2e5c99',
    rivetCollarOuter: '#4277ba',
    rivetCoreInner: 'rgba(224, 242, 254, 0.56)',
    rivetCoreOuter: 'rgba(255, 255, 255, 0.78)',
    vignetteCenter: 'rgba(186, 230, 253, 0.025)',
    vignetteEdge: 'rgba(4, 10, 24, 0.28)',
  }),
  concrete: Object.freeze({
    outerBg: '#1c2026',
    floorTop: '#30363f',
    floorMid: '#282d35',
    floorBot: '#21262d',
    floorTileTint: 'rgba(255, 255, 255, 0.024)',
    microGridStroke: 'rgba(203, 213, 225, 0.048)',
    gridStroke: 'rgba(203, 213, 225, 0.13)',
    cornerCrossStroke: 'rgba(226, 232, 240, 0.28)',
    centerTickStroke: 'rgba(203, 213, 225, 0.11)',
    accentGuide: 'rgba(226, 232, 240, 0.18)',
    innerBase: '#181c22',
    innerMid: '#57606e',
    innerCore: '#c8d0dc',
    innerSpecular: 'rgba(241, 245, 249, 0.36)',
    outerBase: '#15191f',
    outerMid: '#6f798a',
    outerCore: '#e5e9f0',
    outerSpecular: 'rgba(255, 255, 255, 0.44)',
    rivetCollarInner: '#363e4a',
    rivetCollarOuter: '#495363',
    rivetCoreInner: 'rgba(226, 232, 240, 0.48)',
    rivetCoreOuter: 'rgba(248, 250, 252, 0.68)',
    vignetteCenter: 'rgba(255, 255, 255, 0.018)',
    vignetteEdge: 'rgba(12, 14, 18, 0.28)',
  }),
  forest: Object.freeze({
    outerBg: '#0c1511',
    floorTop: '#162720',
    floorMid: '#12201a',
    floorBot: '#0d1813',
    floorTileTint: 'rgba(167, 243, 208, 0.022)',
    microGridStroke: 'rgba(134, 200, 170, 0.045)',
    gridStroke: 'rgba(134, 200, 170, 0.115)',
    cornerCrossStroke: 'rgba(167, 243, 208, 0.26)',
    centerTickStroke: 'rgba(134, 200, 170, 0.10)',
    accentGuide: 'rgba(167, 243, 208, 0.17)',
    innerBase: '#1f362c',
    innerMid: '#4c7060',
    innerCore: '#9fc2b2',
    innerSpecular: 'rgba(209, 250, 229, 0.30)',
    outerBase: '#274237',
    outerMid: '#628a79',
    outerCore: '#d1eadf',
    outerSpecular: 'rgba(209, 250, 229, 0.38)',
    rivetCollarInner: '#2f4c3f',
    rivetCollarOuter: '#3f6353',
    rivetCoreInner: 'rgba(167, 243, 208, 0.42)',
    rivetCoreOuter: 'rgba(209, 250, 229, 0.62)',
    vignetteCenter: 'rgba(167, 243, 208, 0.016)',
    vignetteEdge: 'rgba(5, 11, 8, 0.30)',
  }),
  monochrome: Object.freeze({
    outerBg: '#0d0e11',
    floorTop: '#17191e',
    floorMid: '#121418',
    floorBot: '#0d0f12',
    floorTileTint: 'rgba(255, 255, 255, 0.018)',
    microGridStroke: 'rgba(255, 255, 255, 0.036)',
    gridStroke: 'rgba(255, 255, 255, 0.095)',
    cornerCrossStroke: 'rgba(255, 255, 255, 0.24)',
    centerTickStroke: 'rgba(255, 255, 255, 0.08)',
    accentGuide: 'rgba(255, 255, 255, 0.16)',
    innerBase: '#262930',
    innerMid: '#626773',
    innerCore: '#d4d8e0',
    innerSpecular: 'rgba(255, 255, 255, 0.34)',
    outerBase: '#30343d',
    outerMid: '#818794',
    outerCore: '#f3f4f6',
    outerSpecular: 'rgba(255, 255, 255, 0.46)',
    rivetCollarInner: '#3a3e47',
    rivetCollarOuter: '#525763',
    rivetCoreInner: 'rgba(229, 231, 235, 0.45)',
    rivetCoreOuter: 'rgba(255, 255, 255, 0.70)',
    vignetteCenter: 'rgba(255, 255, 255, 0.012)',
    vignetteEdge: 'rgba(0, 0, 0, 0.32)',
  }),
});

function resolveMapPalette(mapTheme) {
  const key = typeof mapTheme === 'string' ? mapTheme.trim().toLowerCase() : 'slate';
  return MAP_RENDER_PALETTES[key] || MAP_RENDER_PALETTES.slate;
}

/**
 * Clamps a numeric value into [min, max].
 *
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Normalizes an angle into (-PI, PI].
 *
 * @param {number} angle
 * @returns {number}
 */
function normalizeAngle(angle) {
  if (!Number.isFinite(angle)) return 0;
  let wrapped = (((angle + Math.PI) % TWO_PI) + TWO_PI) % TWO_PI - Math.PI;
  if (wrapped <= -Math.PI) {
    wrapped += TWO_PI;
  }
  return wrapped;
}

/**
 * Computes signed shortest-arc angular difference from `fromAngle` to `toAngle`.
 *
 * @param {number} fromAngle
 * @param {number} toAngle
 * @returns {number}
 */
function shortestAngleDiff(fromAngle, toAngle) {
  return normalizeAngle((Number(toAngle) || 0) - (Number(fromAngle) || 0));
}

/**
 * Interpolates a single tank pose cleanly along shortest rotation arc.
 *
 * @param {object} prevTank
 * @param {object} currTank
 * @param {number} t Clamped alpha in [0, 1].
 * @returns {{ x: number, y: number, angle: number }}
 */
function lerpTankPose(prevTank, currTank, t) {
  if (!prevTank || currTank.alive === false || prevTank.alive === false) {
    return {
      x: Number(currTank.x) || 0,
      y: Number(currTank.y) || 0,
      angle: Number(currTank.angle) || 0,
    };
  }
  const px = Number(prevTank.x) || 0;
  const py = Number(prevTank.y) || 0;
  const cx = Number(currTank.x) || 0;
  const cy = Number(currTank.y) || 0;
  const pa = Number(prevTank.angle) || 0;
  const ca = Number(currTank.angle) || 0;
  return {
    x: px + (cx - px) * t,
    y: py + (cy - py) * t,
    angle: normalizeAngle(pa + shortestAngleDiff(pa, ca) * t),
  };
}

/**
 * Checks whether a bullet should be interpolated or snapped to `currBullet`.
 * Only interpolates when bounce count is unchanged so bullets never cut through walls.
 *
 * @param {object | undefined} prevBullet
 * @param {object} currBullet
 * @returns {boolean}
 */
function canInterpolateBullet(prevBullet, currBullet) {
  if (!prevBullet) return false;
  return (currBullet.bounces ?? 0) === (prevBullet.bounces ?? 0);
}

/**
 * Pure snapshot interpolator blending tank positions/orientations and continuous-flight bullets.
 * Safe to import and run directly in Node.js tests without DOM globals.
 *
 * @param {object | null | undefined} prevSnap Previous tick snapshot.
 * @param {object | null | undefined} currSnap Current tick snapshot.
 * @param {number} alpha Blend factor (clamped to `[0, 1]`).
 * @returns {object | null} Interpolated snapshot.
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
      if (tank && tank.id !== undefined) {
        prevTanksById.set(tank.id, tank);
      }
    }
  }

  const prevBulletsById = new Map();
  if (Array.isArray(prevSnap.bullets)) {
    for (let i = 0; i < prevSnap.bullets.length; i += 1) {
      const bullet = prevSnap.bullets[i];
      if (bullet && bullet.id !== undefined) {
        prevBulletsById.set(bullet.id, bullet);
      }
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
        };
      })
    : currSnap.tanks;

  const bullets = Array.isArray(currSnap.bullets)
    ? currSnap.bullets.map((currBullet) => {
        if (!currBullet) return currBullet;
        const prevBullet = prevBulletsById.get(currBullet.id);
        if (!canInterpolateBullet(prevBullet, currBullet)) {
          return currBullet;
        }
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
 * Pure helper with zero DOM/Canvas dependencies so it can be unit-tested in Node.js.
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
  const heatTag = tank?.overheated ? ' 🔥过热' : '';
  return `${baseName}${weaponTag}${heatTag}`;
}

/**
 * Normalizes SuddenDeath rectangle from `{ active, x, y, width, height }`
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
 * Resolves effective color theme ('dark' | 'light') without forced style recalculation.
 *
 * @returns {'dark' | 'light'}
 */
function detectEffectiveTheme() {
  if (typeof document !== 'undefined') {
    const explicit = document.documentElement?.dataset?.theme;
    if (explicit === 'dark' || explicit === 'light') {
      return explicit;
    }
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

/**
 * Allocates an offscreen canvas safely in browser or Worker environments.
 *
 * @param {number} width
 * @param {number} height
 * @returns {HTMLCanvasElement | OffscreenCanvas | null}
 */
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

/**
 * Parses a hex color or falls back cleanly when generating radial glow gradients.
 *
 * @param {string} color
 * @param {number} alpha
 * @returns {string}
 */
function colorWithAlpha(color, alpha) {
  const raw = typeof color === 'string' ? color.trim() : '';
  const hexMatch = /^#([0-9a-fA-F]{6})$/.exec(raw);
  if (hexMatch) {
    const hex = hexMatch[1];
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  const shortHex = /^#([0-9a-fA-F]{3})$/.exec(raw);
  if (shortHex) {
    const h = shortHex[1];
    const r = parseInt(h[0] + h[0], 16);
    const g = parseInt(h[1] + h[1], 16);
    const b = parseInt(h[2] + h[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return `rgba(56, 189, 248, ${alpha})`;
}

/**
 * Traces a multi-bounce specular laser preview polyline against wall segments without allocations.
 * Writes up to `maxBounces + 2` vertices into `outPoints` and returns the vertex count.
 *
 * @param {number} ox Starting X (muzzle).
 * @param {number} oy Starting Y (muzzle).
 * @param {number} dirX Unit direction X.
 * @param {number} dirY Unit direction Y.
 * @param {Array<object> | null | undefined} walls Maze wall segments.
 * @param {number} maxBounces Maximum wall reflections (e.g. 4).
 * @param {number} maxDist Maximum total beam length.
 * @param {Array<{ x: number, y: number }>} outPoints Pre-allocated point buffer.
 * @returns {number} Number of valid points populated in `outPoints`.
 */
function traceLaserPreviewPoints(ox, oy, dirX, dirY, walls, maxBounces, maxDist, outPoints) {
  let count = 0;
  if (!Array.isArray(outPoints) || outPoints.length < 2) return 0;

  let cx = ox;
  let cy = oy;
  let dx = dirX;
  let dy = dirY;
  let remaining = Math.max(10, Number(maxDist) || 1600);
  const maxSegs = Math.min(Math.max(1, maxBounces + 1), outPoints.length - 1);

  outPoints[count].x = cx;
  outPoints[count].y = cy;
  count += 1;

  const hasWalls = Array.isArray(walls) && walls.length > 0;

  for (let seg = 0; seg < maxSegs && remaining > 1; seg += 1) {
    let bestT = remaining;
    let bestX = cx + dx * remaining;
    let bestY = cy + dy * remaining;
    let bestNx = 0;
    let bestNy = 0;
    let hitWall = false;
    let hasOrtho = false;
    let orthoNx = 0;
    let orthoNy = 0;

    if (hasWalls) {
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        const sx = w.x2 - w.x1;
        const sy = w.y2 - w.y1;
        const denom = dx * sy - dy * sx;
        if (Math.abs(denom) < 1e-8) continue;
        const rx = w.x1 - cx;
        const ry = w.y1 - cy;
        const t = (rx * sy - ry * sx) / denom;
        if (t <= 1e-3 || t > bestT + 1e-2) continue;
        const u = (rx * dy - ry * dx) / denom;
        if (u < -1e-4 || u > 1 + 1e-4) continue;
        const len = Math.hypot(sx, sy);
        if (len < 1e-8) continue;
        let nx = -sy / len;
        let ny = sx / len;
        if (dx * nx + dy * ny > 0) {
          nx = -nx;
          ny = -ny;
        }
        if (t < bestT - 1e-2) {
          bestT = t;
          bestX = cx + dx * t;
          bestY = cy + dy * t;
          bestNx = nx;
          bestNy = ny;
          hitWall = true;
          hasOrtho = false;
        } else if (hitWall && Math.abs(t - bestT) <= 1e-2 && Math.abs(nx * bestNx + ny * bestNy) < 0.25) {
          hasOrtho = true;
          orthoNx = nx;
          orthoNy = ny;
        }
      }
    }

    outPoints[count].x = bestX;
    outPoints[count].y = bestY;
    count += 1;

    if (!hitWall || seg >= maxBounces) {
      break;
    }

    remaining -= bestT;
    if (remaining <= 1) {
      break;
    }

    if (hasOrtho) {
      dx = -dx;
      dy = -dy;
      cx = bestX + (bestNx + orthoNx) * 0.05;
      cy = bestY + (bestNy + orthoNy) * 0.05;
    } else {
      const dot = dx * bestNx + dy * bestNy;
      const rdx = dx - 2 * dot * bestNx;
      const rdy = dy - 2 * dot * bestNy;
      const rLen = Math.hypot(rdx, rdy) || 1;
      dx = rdx / rLen;
      dy = rdy / rLen;
      cx = bestX + bestNx * 0.05;
      cy = bestY + bestNy * 0.05;
    }
  }

  return count;
}

/**
 * Traces a centered octagonal chamfered path onto `targetCtx`.
 *
 * @param {CanvasRenderingContext2D} targetCtx
 * @param {number} radius Half-extent from center to flat side.
 * @param {number} chamfer Corner bevel cut length.
 */
function traceOctagonPath(targetCtx, radius, chamfer) {
  const r = radius;
  const c = radius - chamfer;
  targetCtx.beginPath();
  targetCtx.moveTo(-c, -r);
  targetCtx.lineTo(c, -r);
  targetCtx.lineTo(r, -c);
  targetCtx.lineTo(r, c);
  targetCtx.lineTo(c, r);
  targetCtx.lineTo(-c, r);
  targetCtx.lineTo(-r, c);
  targetCtx.lineTo(-r, -c);
  targetCtx.closePath();
}

/**
 * Draws a centered 4-point radiant diamond star onto `targetCtx`.
 *
 * @param {CanvasRenderingContext2D} targetCtx
 * @param {number} cx
 * @param {number} cy
 * @param {number} outerR
 * @param {number} [innerRatio=0.28]
 */
function traceDiamondStarPath(targetCtx, cx, cy, outerR, innerRatio = 0.28) {
  const ir = outerR * innerRatio;
  targetCtx.beginPath();
  targetCtx.moveTo(cx, cy - outerR);
  targetCtx.lineTo(cx + ir, cy - ir);
  targetCtx.lineTo(cx + outerR, cy);
  targetCtx.lineTo(cx + ir, cy + ir);
  targetCtx.lineTo(cx, cy + outerR);
  targetCtx.lineTo(cx - ir, cy + ir);
  targetCtx.lineTo(cx - outerR, cy);
  targetCtx.lineTo(cx - ir, cy - ir);
  targetCtx.closePath();
}

/**
 * Draws an octagonal chamfered holographic supply crate and bespoke vector emblem
 * in centered logical coordinates `[-14, 14] x [-14, 14]`. Zero text/font calls.
 *
 * @param {CanvasRenderingContext2D} targetCtx
 * @param {string} kind Power-up crate kind.
 */
function drawCrateVectorBody(targetCtx, kind) {
  const style = CRATE_STYLES[kind] || DEFAULT_CRATE_STYLE;
  const primary = style.color;
  const highlight = style.highlight;

  targetCtx.save();
  targetCtx.lineCap = 'round';
  targetCtx.lineJoin = 'round';

  // Holographic octagonal chamfered housing
  const bodyGrad = targetCtx.createLinearGradient(-12, -12, 12, 12);
  bodyGrad.addColorStop(0, style.core);
  bodyGrad.addColorStop(0.55, '#0b1326');
  bodyGrad.addColorStop(1, '#040814');

  traceOctagonPath(targetCtx, 12.2, 4.2);
  targetCtx.fillStyle = bodyGrad;
  targetCtx.fill();

  // Soft interior holographic sheen
  const innerGlow = targetCtx.createRadialGradient(0, -1.5, 1, 0, 0, 12);
  innerGlow.addColorStop(0, colorWithAlpha(primary, 0.28));
  innerGlow.addColorStop(0.75, colorWithAlpha(primary, 0.08));
  innerGlow.addColorStop(1, colorWithAlpha(primary, 0));
  targetCtx.fillStyle = innerGlow;
  targetCtx.fill();

  // Outer neon border + inner technical bevel frame
  targetCtx.strokeStyle = primary;
  targetCtx.lineWidth = 1.85;
  targetCtx.stroke();

  traceOctagonPath(targetCtx, 10.1, 3.4);
  targetCtx.strokeStyle = colorWithAlpha(primary, 0.42);
  targetCtx.lineWidth = 0.85;
  targetCtx.stroke();

  // Top edge specular highlight facet
  targetCtx.strokeStyle = 'rgba(255, 255, 255, 0.58)';
  targetCtx.lineWidth = 0.9;
  targetCtx.beginPath();
  targetCtx.moveTo(-7.2, -11.4);
  targetCtx.lineTo(7.2, -11.4);
  targetCtx.stroke();

  // Subtle corner rivet dots on the 4 chamfered edges
  targetCtx.fillStyle = colorWithAlpha(highlight, 0.72);
  const notch = 8.4;
  for (let sy = -1; sy <= 1; sy += 2) {
    for (let sx = -1; sx <= 1; sx += 2) {
      targetCtx.beginPath();
      targetCtx.arc(sx * notch, sy * notch, 0.85, 0, TWO_PI);
      targetCtx.fill();
    }
  }

  // Bespoke Canvas 2D vector emblem for each of the 7 crate kinds
  if (kind === 'SHIELD') {
    // Faceted hexagonal shield crest + inner glowing cross
    targetCtx.beginPath();
    targetCtx.moveTo(0, -7.8);
    targetCtx.lineTo(6.3, -4.6);
    targetCtx.lineTo(5.8, 1.8);
    targetCtx.lineTo(0, 7.9);
    targetCtx.lineTo(-5.8, 1.8);
    targetCtx.lineTo(-6.3, -4.6);
    targetCtx.closePath();
    targetCtx.fillStyle = colorWithAlpha(primary, 0.26);
    targetCtx.fill();
    targetCtx.strokeStyle = primary;
    targetCtx.lineWidth = 1.65;
    targetCtx.stroke();

    // Upper facet highlight
    targetCtx.beginPath();
    targetCtx.moveTo(-4.6, -3.7);
    targetCtx.lineTo(0, -6.0);
    targetCtx.lineTo(4.6, -3.7);
    targetCtx.strokeStyle = colorWithAlpha(highlight, 0.75);
    targetCtx.lineWidth = 0.9;
    targetCtx.stroke();

    // Glowing inner cross (bloom + white-hot core)
    targetCtx.beginPath();
    targetCtx.moveTo(0, -3.8);
    targetCtx.lineTo(0, 4.1);
    targetCtx.moveTo(-3.5, -0.3);
    targetCtx.lineTo(3.5, -0.3);
    targetCtx.strokeStyle = colorWithAlpha(primary, 0.55);
    targetCtx.lineWidth = 3.2;
    targetCtx.stroke();
    targetCtx.strokeStyle = '#ffffff';
    targetCtx.lineWidth = 1.45;
    targetCtx.stroke();
  } else if (kind === 'SCATTER') {
    // 3-way starburst spread arrows / triple-shell fan
    const rays = [
      { tx: -6.3, ty: -3.4, ax: -0.78, ay: -0.62 },
      { tx: 0, ty: -7.1, ax: 0, ay: -1 },
      { tx: 6.3, ty: -3.4, ax: 0.78, ay: -0.62 },
    ];
    const ox = 0;
    const oy = 6.2;

    // Outer bloom shafts
    targetCtx.strokeStyle = colorWithAlpha(primary, 0.42);
    targetCtx.lineWidth = 3.4;
    targetCtx.beginPath();
    for (let i = 0; i < rays.length; i += 1) {
      targetCtx.moveTo(ox, oy);
      targetCtx.lineTo(rays[i].tx, rays[i].ty);
    }
    targetCtx.stroke();

    // Bright shafts
    targetCtx.strokeStyle = primary;
    targetCtx.lineWidth = 1.6;
    targetCtx.stroke();

    // Pointed triple-shell arrowheads
    for (let i = 0; i < rays.length; i += 1) {
      const r = rays[i];
      const px = -r.ay;
      const py = r.ax;
      targetCtx.beginPath();
      targetCtx.moveTo(r.tx + r.ax * 1.4, r.ty + r.ay * 1.4);
      targetCtx.lineTo(r.tx - r.ax * 2.8 + px * 2.1, r.ty - r.ay * 2.8 + py * 2.1);
      targetCtx.lineTo(r.tx - r.ax * 2.8 - px * 2.1, r.ty - r.ay * 2.8 - py * 2.1);
      targetCtx.closePath();
      targetCtx.fillStyle = i === 1 ? '#ffffff' : highlight;
      targetCtx.fill();
      targetCtx.strokeStyle = primary;
      targetCtx.lineWidth = 0.8;
      targetCtx.stroke();
    }

    // Muzzle starburst core
    traceDiamondStarPath(targetCtx, ox, oy, 3.0, 0.36);
    targetCtx.fillStyle = '#ffffff';
    targetCtx.fill();
  } else if (kind === 'LASER') {
    // Glowing zigzag 4-segment refracting prism beam + bright reflection nodes
    const pts = [
      { x: -7.4, y: 5.2 },
      { x: -3.3, y: -5.4 },
      { x: 0.7, y: 4.8 },
      { x: 4.6, y: -5.2 },
      { x: 7.5, y: 1.6 },
    ];
    targetCtx.beginPath();
    targetCtx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i += 1) {
      targetCtx.lineTo(pts[i].x, pts[i].y);
    }
    targetCtx.strokeStyle = colorWithAlpha(primary, 0.42);
    targetCtx.lineWidth = 4.4;
    targetCtx.stroke();

    targetCtx.strokeStyle = primary;
    targetCtx.lineWidth = 2.0;
    targetCtx.stroke();

    targetCtx.strokeStyle = '#ffffff';
    targetCtx.lineWidth = 0.95;
    targetCtx.stroke();

    // Bright reflection prism nodes at interior bounce corners
    for (let i = 1; i < pts.length - 1; i += 1) {
      traceDiamondStarPath(targetCtx, pts[i].x, pts[i].y, 2.8, 0.35);
      targetCtx.fillStyle = '#ffffff';
      targetCtx.fill();
      targetCtx.strokeStyle = primary;
      targetCtx.lineWidth = 0.7;
      targetCtx.stroke();
    }
  } else if (kind === 'MINE') {
    // 8-spike silhouette landmine + glowing crimson center LED
    for (let i = 0; i < 8; i += 1) {
      const a = (i * Math.PI) / 4;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const px = -sa;
      const py = ca;
      targetCtx.beginPath();
      targetCtx.moveTo(ca * 4.2 + px * 1.15, sa * 4.2 + py * 1.15);
      targetCtx.lineTo(ca * 8.1, sa * 8.1);
      targetCtx.lineTo(ca * 4.2 - px * 1.15, sa * 4.2 - py * 1.15);
      targetCtx.closePath();
      targetCtx.fillStyle = i % 2 === 0 ? primary : highlight;
      targetCtx.fill();
    }

    // Armored mine casing
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 5.1, 0, TWO_PI);
    targetCtx.fillStyle = '#1f0812';
    targetCtx.fill();
    targetCtx.strokeStyle = primary;
    targetCtx.lineWidth = 1.55;
    targetCtx.stroke();

    // Amber inner collar
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 3.3, 0, TWO_PI);
    targetCtx.strokeStyle = colorWithAlpha(highlight, 0.82);
    targetCtx.lineWidth = 0.85;
    targetCtx.stroke();

    // Glowing crimson center LED
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 2.2, 0, TWO_PI);
    targetCtx.fillStyle = '#f43f5e';
    targetCtx.fill();
    targetCtx.beginPath();
    targetCtx.arc(-0.4, -0.4, 0.95, 0, TWO_PI);
    targetCtx.fillStyle = '#ffe4e6';
    targetCtx.fill();
  } else if (kind === 'OVERDRIVE') {
    // Twin forward turbo chevrons (>>) + speed gleam
    targetCtx.strokeStyle = colorWithAlpha(highlight, 0.65);
    targetCtx.lineWidth = 1.05;
    targetCtx.beginPath();
    targetCtx.moveTo(-8.4, -2.6);
    targetCtx.lineTo(-5.2, -2.6);
    targetCtx.moveTo(-8.4, 2.6);
    targetCtx.lineTo(-5.2, 2.6);
    targetCtx.stroke();

    // Twin chevrons path
    targetCtx.beginPath();
    targetCtx.moveTo(-6.2, -5.5);
    targetCtx.lineTo(-0.8, 0);
    targetCtx.lineTo(-6.2, 5.5);
    targetCtx.moveTo(-0.2, -6.1);
    targetCtx.lineTo(5.9, 0);
    targetCtx.lineTo(-0.2, 6.1);

    targetCtx.strokeStyle = colorWithAlpha(primary, 0.42);
    targetCtx.lineWidth = 4.4;
    targetCtx.stroke();

    targetCtx.strokeStyle = primary;
    targetCtx.lineWidth = 2.25;
    targetCtx.stroke();

    targetCtx.strokeStyle = '#fef9c3';
    targetCtx.lineWidth = 0.95;
    targetCtx.stroke();

    // Forward apex speed gleam
    traceDiamondStarPath(targetCtx, 6.8, 0, 2.5, 0.34);
    targetCtx.fillStyle = '#ffffff';
    targetCtx.fill();
  } else if (kind === 'HOMING') {
    // Precision crosshair target reticle + diagonal missile silhouette
    targetCtx.strokeStyle = colorWithAlpha(primary, 0.72);
    targetCtx.lineWidth = 1.15;
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 6.9, 0, TWO_PI);
    targetCtx.stroke();

    // 4 cardinal crosshair ticks
    targetCtx.strokeStyle = primary;
    targetCtx.lineWidth = 1.3;
    targetCtx.beginPath();
    targetCtx.moveTo(0, -8.5);
    targetCtx.lineTo(0, -5.2);
    targetCtx.moveTo(0, 5.2);
    targetCtx.lineTo(0, 8.5);
    targetCtx.moveTo(-8.5, 0);
    targetCtx.lineTo(-5.2, 0);
    targetCtx.moveTo(5.2, 0);
    targetCtx.lineTo(8.5, 0);
    targetCtx.stroke();

    // Diagonal missile silhouette (-45 deg pointing top-right)
    targetCtx.save();
    targetCtx.rotate(-Math.PI / 4);
    // Exhaust flare
    targetCtx.beginPath();
    targetCtx.moveTo(-4.0, -1.5);
    targetCtx.lineTo(-7.6, 0);
    targetCtx.lineTo(-4.0, 1.5);
    targetCtx.closePath();
    targetCtx.fillStyle = colorWithAlpha(primary, 0.85);
    targetCtx.fill();

    // Missile fuselage & swept fins
    targetCtx.beginPath();
    targetCtx.moveTo(6.4, 0);
    targetCtx.lineTo(2.0, -2.1);
    targetCtx.lineTo(-3.2, -1.7);
    targetCtx.lineTo(-5.2, -3.5);
    targetCtx.lineTo(-4.0, 0);
    targetCtx.lineTo(-5.2, 3.5);
    targetCtx.lineTo(-3.2, 1.7);
    targetCtx.lineTo(2.0, 2.1);
    targetCtx.closePath();
    targetCtx.fillStyle = highlight;
    targetCtx.fill();
    targetCtx.strokeStyle = '#1a2e05';
    targetCtx.lineWidth = 0.85;
    targetCtx.stroke();

    // Seeker tip
    targetCtx.beginPath();
    targetCtx.moveTo(6.2, 0);
    targetCtx.lineTo(2.4, -1.1);
    targetCtx.lineTo(2.4, 1.1);
    targetCtx.closePath();
    targetCtx.fillStyle = '#ffffff';
    targetCtx.fill();
    targetCtx.restore();
  } else if (kind === 'EMP') {
    // Concentric electromagnetic wave arcs + crisp lightning bolt
    targetCtx.strokeStyle = colorWithAlpha(primary, 0.85);
    targetCtx.lineWidth = 1.3;
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 5.3, -0.62, 0.62);
    targetCtx.stroke();
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 5.3, Math.PI - 0.62, Math.PI + 0.62);
    targetCtx.stroke();

    targetCtx.strokeStyle = colorWithAlpha(primary, 0.56);
    targetCtx.lineWidth = 1.1;
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 8.0, -0.74, 0.74);
    targetCtx.stroke();
    targetCtx.beginPath();
    targetCtx.arc(0, 0, 8.0, Math.PI - 0.74, Math.PI + 0.74);
    targetCtx.stroke();

    // Crisp central lightning bolt
    targetCtx.beginPath();
    targetCtx.moveTo(1.5, -7.5);
    targetCtx.lineTo(-3.5, 0.5);
    targetCtx.lineTo(0.2, 0.5);
    targetCtx.lineTo(-1.7, 7.5);
    targetCtx.lineTo(3.6, -0.7);
    targetCtx.lineTo(-0.1, -0.7);
    targetCtx.closePath();

    targetCtx.strokeStyle = colorWithAlpha(primary, 0.5);
    targetCtx.lineWidth = 3.0;
    targetCtx.stroke();
    targetCtx.fillStyle = '#ffffff';
    targetCtx.fill();
    targetCtx.strokeStyle = primary;
    targetCtx.lineWidth = 1.0;
    targetCtx.stroke();
  } else {
    // Fallback vector star emblem (zero text)
    traceDiamondStarPath(targetCtx, 0, 0, 7.0, 0.36);
    targetCtx.fillStyle = highlight;
    targetCtx.fill();
    targetCtx.strokeStyle = primary;
    targetCtx.lineWidth = 1.2;
    targetCtx.stroke();
  }

  targetCtx.restore();
}

/**
 * Creates a high-FPS Canvas 2D tactical arena renderer with snapshot interpolation,
 * offscreen maze caching, pre-baked glow sprites, and zero-GC FX pools.
 *
 * @param {HTMLCanvasElement} canvasEl
 * @param {{ showFpsHud?: boolean, maxDpr?: number, padding?: number, onEvents?: ((events: Array<object>, snap: object) => void) | null }} [options={}]
 * @returns {{
 *   setMap: (map: object | null) => void,
 *   pushSnapshot: (snap: object | null, opts?: { immediate?: boolean, intervalMs?: number, suppressEvents?: boolean, debugDraws?: Record<string, Array<object>>, now?: number }) => void,
 *   resetFx: () => void,
 *   renderFrame: (now?: number, viewOpts?: { brainOverlay?: boolean, nameOnly?: boolean, debugDraws?: Record<string, Array<object>>, showFpsHud?: boolean }) => void,
 *   getMetrics: () => { fps: number, renderMs: number, interpolatedAlpha: number },
 *   dispose: () => void
 * }}
 */
export function createTacticalRenderer(canvasEl, options = {}) {
  const showFpsHudDefault = options.showFpsHud !== undefined ? Boolean(options.showFpsHud) : true;
  const maxDpr = Number.isFinite(options.maxDpr) ? Math.max(1, options.maxDpr) : 2;
  const padding = Number.isFinite(options.padding) ? Math.max(2, options.padding) : 8;
  const onEvents = typeof options.onEvents === 'function' ? options.onEvents : null;
  const fixedViewport =
    options.fixedViewport &&
    Number(options.fixedViewport.width) > 0 &&
    Number(options.fixedViewport.height) > 0
      ? {
          width: Math.round(Number(options.fixedViewport.width)),
          height: Math.round(Number(options.fixedViewport.height)),
          dpr: Number.isFinite(Number(options.fixedViewport.dpr))
            ? Math.max(1, Number(options.fixedViewport.dpr))
            : 1,
        }
      : null;

  const ctx = canvasEl?.getContext?.('2d', { alpha: false }) || null;

  // Cached logical/DPR viewport dimensions (updated via ResizeObserver / window resize, zero per-frame layout reads)
  let logicalW = fixedViewport
    ? fixedViewport.width
    : Math.max(1, Number(canvasEl?.clientWidth) || Number(canvasEl?.width) || 960);
  let logicalH = fixedViewport
    ? fixedViewport.height
    : Math.max(1, Number(canvasEl?.clientHeight) || Number(canvasEl?.height) || 600);
  let cachedDpr = fixedViewport
    ? fixedViewport.dpr
    : typeof window !== 'undefined'
      ? Math.min(maxDpr, window.devicePixelRatio || 1)
      : 1;

  function syncCanvasResolution() {
    if (!canvasEl) return;
    cachedDpr = fixedViewport
      ? fixedViewport.dpr
      : typeof window !== 'undefined'
        ? Math.min(maxDpr, window.devicePixelRatio || 1)
        : 1;
    const targetW = Math.max(1, Math.round(logicalW * cachedDpr));
    const targetH = Math.max(1, Math.round(logicalH * cachedDpr));
    if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
      canvasEl.width = targetW;
      canvasEl.height = targetH;
    }
  }

  if (!fixedViewport && canvasEl && typeof canvasEl.getBoundingClientRect === 'function') {
    const initialRect = canvasEl.getBoundingClientRect();
    if (initialRect.width > 0 && initialRect.height > 0) {
      logicalW = initialRect.width;
      logicalH = initialRect.height;
    }
  }
  syncCanvasResolution();

  let resizeObserver = null;
  if (!fixedViewport && canvasEl && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      for (let i = 0; i < entries.length; i += 1) {
        const rect = entries[i].contentRect;
        if (rect && rect.width > 0 && rect.height > 0) {
          logicalW = rect.width;
          logicalH = rect.height;
          syncCanvasResolution();
        }
      }
    });
    resizeObserver.observe(canvasEl);
  }

  const onWindowResize = () => {
    if (fixedViewport) return;
    if (canvasEl && typeof canvasEl.getBoundingClientRect === 'function') {
      const rect = canvasEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        logicalW = rect.width;
        logicalH = rect.height;
      }
    }
    syncCanvasResolution();
  };
  if (!fixedViewport && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onWindowResize, { passive: true });
  }

  // Snapshot & interpolation state
  let cachedMap = null;
  let prevSnap = null;
  let currSnap = null;
  let externalDebugDraws = null;
  let lastPushTimeMs = 0;
  let expectedStepMs = DEFAULT_TICK_MS;
  let lastEventTick = -1;
  let lastAlpha = 1;

  // Smooth camera state for 0.25x Bullet-Time zoom & micro screen-shake
  let cameraZoom = 1;
  let cameraFocusX = 360;
  let cameraFocusY = 280;
  let shakeIntensity = 0;
  let shakePhase = 0;

  // Pre-allocated point buffer for 4-bounce live laser sightline preview (up to 6 points)
  const laserPreviewPts = Array.from({ length: 6 }, () => ({ x: 0, y: 0 }));

  // Metrics
  let lastRenderNow = 0;
  let lastFxStepNow = 0;
  let fps = 0;
  let renderMs = 0;

  // Offscreen static maze cache (rebuilt once per map / style / theme)
  let mazeCacheCanvas = null;
  let mazeCacheMapRef = null;
  let mazeCacheWallCount = -1;
  let mazeCacheWidth = 0;
  let mazeCacheHeight = 0;
  let mazeCacheTheme = '';
  let mazeCacheMapTheme = '';
  let mazeCacheMapStyle = '';
  let mazeCacheScale = 0;

  // Reusable lookup maps & text/sprite caches
  const prevTanksById = new Map();
  const prevBulletsById = new Map();
  const tankColorById = new Map();
  const recoilByTankId = new Map();
  const lastTankPos = new Map();
  const activeBulletIds = new Set();
  const bulletTrails = new Map();
  const trailFreePool = [];
  const glowSpriteCache = new Map();
  const crateSpriteCache = new Map();
  const textWidthCache = new Map();

  // Pre-allocated zero-GC FX pools
  const treads = Array.from({ length: MAX_TREADS }, () => ({
    x: 0,
    y: 0,
    angle: 0,
    color: '#64748b',
    alpha: 0,
  }));
  let treadCount = 0;
  let treadOverwriteCursor = 0;

  const particles = Array.from({ length: MAX_PARTICLES }, () => ({
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    size: 2,
    color: '#fde047',
    life: 0,
    maxLife: 1,
  }));
  let particleCount = 0;

  const shockwaves = Array.from({ length: MAX_SHOCKWAVES }, () => ({
    x: 0,
    y: 0,
    r: 8,
    maxR: 50,
    color: '#38bdf8',
    alpha: 0,
  }));
  let shockwaveCount = 0;

  const flashes = Array.from({ length: MAX_FLASHES }, () => ({
    x: 0,
    y: 0,
    r: 16,
    color: '#fde047',
    life: 0,
    maxLife: 0.14,
  }));
  let flashCount = 0;

  /**
   * Returns a cached radial glow sprite canvas for a given key/color, pre-baking on first use.
   * Replaces expensive runtime Gaussian shadow blur with pre-baked gradient blits.
   */
  function getGlowSprite(key, color, size, innerStopAlpha = 0.85, ringOnly = false) {
    const cached = glowSpriteCache.get(key);
    if (cached) return cached;

    if (glowSpriteCache.size >= MAX_SPRITE_CACHE) {
      const oldestKey = glowSpriteCache.keys().next().value;
      if (oldestKey !== undefined) glowSpriteCache.delete(oldestKey);
    }

    const surf = createOffscreenSurface(size, size);
    if (!surf) return null;
    const sctx = surf.getContext('2d');
    if (!sctx) return null;

    const half = size * 0.5;
    if (ringOnly) {
      const grad = sctx.createRadialGradient(half, half, half * 0.45, half, half, half);
      grad.addColorStop(0, colorWithAlpha(color, 0));
      grad.addColorStop(0.62, colorWithAlpha(color, 0.12));
      grad.addColorStop(0.76, colorWithAlpha(color, 0.72));
      grad.addColorStop(0.88, colorWithAlpha(color, 0.28));
      grad.addColorStop(1, colorWithAlpha(color, 0));
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, size, size);
    } else {
      const grad = sctx.createRadialGradient(half, half, 0.5, half, half, half);
      grad.addColorStop(0, colorWithAlpha(color, innerStopAlpha));
      grad.addColorStop(0.4, colorWithAlpha(color, innerStopAlpha * 0.45));
      grad.addColorStop(1, colorWithAlpha(color, 0));
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, size, size);
    }

    glowSpriteCache.set(key, surf);
    return surf;
  }

  /**
   * Returns a cached high-DPI `56x56` offscreen vector power-up crate sprite (drawn at `28x28`
   * logical px). Pre-baked once per crate kind with zero text/font rendering.
   *
   * @param {string} kind
   * @returns {HTMLCanvasElement | OffscreenCanvas | null}
   */
  function getCrateSprite(kind) {
    const cacheKey = String(kind || 'DEFAULT');
    const cached = crateSpriteCache.get(cacheKey);
    if (cached) return cached;

    const surf = createOffscreenSurface(56, 56);
    if (!surf) return null;
    const sctx = surf.getContext('2d');
    if (!sctx) return null;

    sctx.save();
    sctx.setTransform(2, 0, 0, 2, 28, 28);
    drawCrateVectorBody(sctx, cacheKey);
    sctx.restore();

    crateSpriteCache.set(cacheKey, surf);
    return surf;
  }

  /**
   * Triggers damped camera micro screen-shake (e.g. on laser firing or EMP blast).
   *
   * @param {number} amount Shake amplitude in logical pixels.
   */
  function addShake(amount) {
    if (!Number.isFinite(amount) || amount <= 0) return;
    shakeIntensity = Math.min(14, Math.max(shakeIntensity, amount));
  }

  /**
   * Draws a radiant 4-point diamond star flare with pre-baked radial halo.
   *
   * @param {number} x
   * @param {number} y
   * @param {number} radius
   * @param {string} color
   * @param {number} alpha
   */
  function drawDiamondStarFlare(x, y, radius, color, alpha) {
    if (alpha <= 0.02 || radius <= 0.5) return;
    const flareGlow = getGlowSprite(`flare:${color}`, color, 40, 0.9, false);
    if (flareGlow) {
      const gr = radius * 1.9;
      ctx.save();
      ctx.globalAlpha = clamp(alpha * 0.82, 0, 1);
      ctx.drawImage(flareGlow, x - gr, y - gr, gr * 2, gr * 2);
      ctx.restore();
    }
    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    traceDiamondStarPath(ctx, x, y, radius, 0.27);
    ctx.fillStyle = color;
    ctx.fill();
    traceDiamondStarPath(ctx, x, y, radius * 0.58, 0.3);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
  }

  /**
   * Measures text width with bounded Map memoization to avoid per-frame `measureText`.
   */
  function getCachedTextWidth(font, text) {
    const cacheKey = `${font}|${text}`;
    const hit = textWidthCache.get(cacheKey);
    if (hit !== undefined) return hit;

    if (textWidthCache.size >= MAX_TEXT_CACHE) {
      textWidthCache.clear();
    }
    ctx.font = font;
    const width = ctx.measureText(text).width;
    textWidthCache.set(cacheKey, width);
    return width;
  }

  function spawnTread(x, y, angle, color) {
    let slot;
    if (treadCount < MAX_TREADS) {
      slot = treads[treadCount];
      treadCount += 1;
    } else {
      slot = treads[treadOverwriteCursor];
      treadOverwriteCursor = (treadOverwriteCursor + 1) % MAX_TREADS;
    }
    slot.x = x;
    slot.y = y;
    slot.angle = angle;
    slot.color = color;
    slot.alpha = 0.34;
  }

  function spawnParticles(x, y, count, color, maxSpeed, lifeSeconds) {
    for (let i = 0; i < count; i += 1) {
      if (particleCount >= MAX_PARTICLES) {
        // Evict one slot cheaply by overwriting oldest cursor index 0 via swap-and-pop replacement
        const slot = particles[i % MAX_PARTICLES];
        const ang = Math.random() * TWO_PI;
        const spd = (0.28 + Math.random() * 0.72) * maxSpeed;
        slot.x = x;
        slot.y = y;
        slot.vx = Math.cos(ang) * spd;
        slot.vy = Math.sin(ang) * spd;
        slot.size = 1.8 + Math.random() * 3.0;
        slot.color = color;
        slot.life = lifeSeconds * (0.7 + Math.random() * 0.5);
        slot.maxLife = lifeSeconds;
        continue;
      }
      const slot = particles[particleCount];
      particleCount += 1;
      const ang = Math.random() * TWO_PI;
      const spd = (0.28 + Math.random() * 0.72) * maxSpeed;
      slot.x = x;
      slot.y = y;
      slot.vx = Math.cos(ang) * spd;
      slot.vy = Math.sin(ang) * spd;
      slot.size = 1.8 + Math.random() * 3.0;
      slot.color = color;
      slot.life = lifeSeconds * (0.7 + Math.random() * 0.5);
      slot.maxLife = lifeSeconds;
    }
  }

  function spawnShockwave(x, y, r, maxR, color, alpha = 0.95) {
    const slot =
      shockwaveCount < MAX_SHOCKWAVES
        ? shockwaves[shockwaveCount++]
        : shockwaves[0];
    slot.x = x;
    slot.y = y;
    slot.r = r;
    slot.maxR = maxR;
    slot.color = color;
    slot.alpha = alpha;
  }

  function spawnFlash(x, y, r, color, maxLife = 0.14) {
    const slot =
      flashCount < MAX_FLASHES
        ? flashes[flashCount++]
        : flashes[0];
    slot.x = x;
    slot.y = y;
    slot.r = r;
    slot.color = color;
    slot.life = maxLife;
    slot.maxLife = maxLife;
  }

  function releaseBulletTrail(key) {
    const ring = bulletTrails.get(key);
    if (!ring) return;
    ring.head = 0;
    ring.len = 0;
    trailFreePool.push(ring);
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
      const lastIdx = (ring.head - 1 + TRAIL_CAPACITY) % TRAIL_CAPACITY;
      const dx = x - ring.xs[lastIdx];
      const dy = y - ring.ys[lastIdx];
      if (dx * dx + dy * dy <= 6.25) {
        return;
      }
    }
    ring.xs[ring.head] = x;
    ring.ys[ring.head] = y;
    ring.head = (ring.head + 1) % TRAIL_CAPACITY;
    if (ring.len < TRAIL_CAPACITY) {
      ring.len += 1;
    }
  }

  /**
   * Builds or returns the pre-rendered static maze offscreen canvas for `map` and `theme`.
   */
  function ensureMazeCache(map) {
    if (!map) return null;
    const mapW = Number(map.width) || 720;
    const mapH = Number(map.height) || 560;
    const wallCount = Array.isArray(map.walls) ? map.walls.length : 0;
    const theme = detectEffectiveTheme();
    const mapTheme = typeof map.theme === 'string' && map.theme ? map.theme : 'slate';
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

    const pal = resolveMapPalette(mapTheme);
    const floorTop = pal.floorTop;
    const floorMid = pal.floorMid;
    const floorBot = pal.floorBot;
    const floorTileTint = pal.floorTileTint;
    const microGridStroke = pal.microGridStroke;
    const gridStroke = pal.gridStroke;
    const cornerCrossStroke = pal.cornerCrossStroke;
    const centerTickStroke = pal.centerTickStroke;

    const innerBase = pal.innerBase;
    const innerMid = pal.innerMid;
    const innerCore = pal.innerCore;
    const innerSpecular = pal.innerSpecular;

    const outerBase = pal.outerBase;
    const outerMid = pal.outerMid;
    const outerCore = pal.outerCore;
    const outerSpecular = pal.outerSpecular;

    const rivetCollarInner = pal.rivetCollarInner;
    const rivetCollarOuter = pal.rivetCollarOuter;
    const rivetCoreInner = pal.rivetCoreInner;
    const rivetCoreOuter = pal.rivetCoreOuter;

    mctx.save();
    mctx.setTransform(cacheScale, 0, 0, cacheScale, 0, 0);

    // Architectural deep obsidian floor linear gradient (baked once per map/theme)
    const floorGrad = mctx.createLinearGradient(0, 0, mapW, mapH);
    floorGrad.addColorStop(0, floorTop);
    floorGrad.addColorStop(0.52, floorMid);
    floorGrad.addColorStop(1, floorBot);
    mctx.fillStyle = floorGrad;
    mctx.fillRect(0, 0, mapW, mapH);

    // Subtle alternating machined panel tint
    const cellSize = Number(map.cellSize) || 80;
    mctx.fillStyle = floorTileTint;
    for (let r = 0; r * cellSize < mapH; r += 1) {
      for (let c = 0; c * cellSize < mapW; c += 1) {
        if ((r + c) % 2 === 1) {
          mctx.fillRect(c * cellSize, r * cellSize, cellSize, cellSize);
        }
      }
    }

    // Subtle micro sub-gridlines (half-cell pitch)
    const halfCell = cellSize * 0.5;
    if (halfCell >= 20) {
      mctx.strokeStyle = microGridStroke;
      mctx.lineWidth = 0.75;
      mctx.beginPath();
      for (let x = halfCell; x < mapW; x += cellSize) {
        mctx.moveTo(x, 0);
        mctx.lineTo(x, mapH);
      }
      for (let y = halfCell; y < mapH; y += cellSize) {
        mctx.moveTo(0, y);
        mctx.lineTo(mapW, y);
      }
      mctx.stroke();
    }

    // Primary precision telemetry grid lines
    mctx.strokeStyle = gridStroke;
    mctx.lineWidth = 1;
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

    // Crisp tiny '+' tactical crosshair ticks at cell corners
    mctx.strokeStyle = cornerCrossStroke;
    mctx.lineWidth = 1;
    mctx.beginPath();
    for (let y = cellSize; y < mapH; y += cellSize) {
      for (let x = cellSize; x < mapW; x += cellSize) {
        mctx.moveTo(x - 3.5, y);
        mctx.lineTo(x + 3.5, y);
        mctx.moveTo(x, y - 3.5);
        mctx.lineTo(x, y + 3.5);
      }
    }
    mctx.stroke();

    // Faint cell-center calibration marks
    mctx.strokeStyle = centerTickStroke;
    mctx.lineWidth = 0.9;
    mctx.beginPath();
    for (let cy = halfCell; cy < mapH; cy += cellSize) {
      for (let cx = halfCell; cx < mapW; cx += cellSize) {
        mctx.moveTo(cx - 2, cy);
        mctx.lineTo(cx + 2, cy);
        mctx.moveTo(cx, cy - 2);
        mctx.lineTo(cx, cy + 2);
      }
    }
    mctx.stroke();

    // Subtle architectural floor markings per map topology (baked once, zero frame cost)
    const cx = mapW * 0.5;
    const cy = mapH * 0.5;
    mctx.save();
    mctx.strokeStyle = pal.accentGuide;
    mctx.lineWidth = 1.1;
    if (mapStyle === 'crossfire') {
      const boxW = mapW * 0.38;
      const boxH = mapH * 0.38;
      mctx.setLineDash([6, 6]);
      mctx.strokeRect(cx - boxW * 0.5, cy - boxH * 0.5, boxW, boxH);
      mctx.setLineDash([]);
      mctx.beginPath();
      mctx.arc(cx, cy, Math.min(boxW, boxH) * 0.24, 0, TWO_PI);
      mctx.stroke();
    } else if (mapStyle === 'fortress') {
      mctx.setLineDash([5, 7]);
      mctx.beginPath();
      mctx.moveTo(cx, cellSize * 0.5);
      mctx.lineTo(cx, mapH - cellSize * 0.5);
      mctx.moveTo(cellSize * 0.5, cy);
      mctx.lineTo(mapW - cellSize * 0.5, cy);
      mctx.stroke();
      mctx.setLineDash([]);
    } else if (mapStyle === 'corridors') {
      mctx.setLineDash([10, 14]);
      mctx.beginPath();
      for (let y = halfCell; y < mapH; y += cellSize) {
        mctx.moveTo(cellSize * 0.35, y);
        mctx.lineTo(mapW - cellSize * 0.35, y);
      }
      mctx.stroke();
      mctx.setLineDash([]);
    } else if (mapStyle === 'open_brawl') {
      mctx.beginPath();
      mctx.arc(cx, cy, Math.min(mapW, mapH) * 0.28, 0, TWO_PI);
      mctx.stroke();
    }
    mctx.restore();

    // Baked studio edge depth vignette (zero runtime cost)
    const maxR = Math.hypot(cx, cy);
    const vignette = mctx.createRadialGradient(cx, cy, maxR * 0.38, cx, cy, maxR);
    vignette.addColorStop(0, pal.vignetteCenter);
    vignette.addColorStop(0.7, 'rgba(0, 0, 0, 0)');
    vignette.addColorStop(1, pal.vignetteEdge);
    mctx.fillStyle = vignette;
    mctx.fillRect(0, 0, mapW, mapH);

    // Walls: dual-pass contact shadow -> machined beveled metallic-slate armor -> 1px cyan specular highlight -> corner rivets
    const walls = Array.isArray(map.walls) ? map.walls : [];
    if (walls.length > 0) {
      mctx.lineCap = 'round';
      mctx.lineJoin = 'round';

      // Pass 1: Wide soft ambient cast shadow beneath walls
      mctx.strokeStyle = 'rgba(1, 4, 12, 0.28)';
      mctx.lineWidth = 9.2;
      mctx.beginPath();
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        mctx.moveTo(w.x1 + 2.8, w.y1 + 4.0);
        mctx.lineTo(w.x2 + 2.8, w.y2 + 4.0);
      }
      mctx.stroke();

      // Pass 2: Tight ambient-occlusion contact shadow
      mctx.strokeStyle = 'rgba(1, 4, 12, 0.58)';
      mctx.lineWidth = 6.6;
      mctx.beginPath();
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        mctx.moveTo(w.x1 + 1.2, w.y1 + 1.8);
        mctx.lineTo(w.x2 + 1.2, w.y2 + 1.8);
      }
      mctx.stroke();

      // Inner machined metallic-slate beveled walls
      mctx.strokeStyle = innerBase;
      mctx.lineWidth = 5.8;
      mctx.beginPath();
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        if (w.boundary) continue;
        mctx.moveTo(w.x1, w.y1);
        mctx.lineTo(w.x2, w.y2);
      }
      mctx.stroke();

      mctx.strokeStyle = innerMid;
      mctx.lineWidth = 3.5;
      mctx.stroke();

      mctx.strokeStyle = innerCore;
      mctx.lineWidth = 1.4;
      mctx.stroke();

      // Razor-crisp 1px top cyan-tinted specular highlight on inner walls
      mctx.strokeStyle = innerSpecular;
      mctx.lineWidth = 1;
      mctx.beginPath();
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        if (w.boundary) continue;
        mctx.moveTo(w.x1 - 0.45, w.y1 - 0.75);
        mctx.lineTo(w.x2 - 0.45, w.y2 - 0.75);
      }
      mctx.stroke();

      // Beveled outer armor perimeter walls
      mctx.strokeStyle = outerBase;
      mctx.lineWidth = 7.4;
      mctx.beginPath();
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        if (!w.boundary) continue;
        mctx.moveTo(w.x1, w.y1);
        mctx.lineTo(w.x2, w.y2);
      }
      mctx.stroke();

      mctx.strokeStyle = outerMid;
      mctx.lineWidth = 4.4;
      mctx.stroke();

      mctx.strokeStyle = outerCore;
      mctx.lineWidth = 1.7;
      mctx.stroke();

      // Razor-crisp 1px top cyan-tinted specular highlight on outer perimeter walls
      mctx.strokeStyle = outerSpecular;
      mctx.lineWidth = 1;
      mctx.beginPath();
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        if (!w.boundary) continue;
        mctx.moveTo(w.x1 - 0.5, w.y1 - 0.8);
        mctx.lineTo(w.x2 - 0.5, w.y2 - 0.8);
      }
      mctx.stroke();

      // Precision corner cap rivets at deduplicated wall vertices
      const vertices = new Map();
      const recordVertex = (x, y, isBoundary) => {
        const key = `${Math.round(x * 2)},${Math.round(y * 2)}`;
        const existing = vertices.get(key);
        if (existing) {
          if (isBoundary) existing.boundary = true;
        } else {
          vertices.set(key, { x, y, boundary: Boolean(isBoundary) });
        }
      };
      for (let i = 0; i < walls.length; i += 1) {
        const w = walls[i];
        recordVertex(w.x1, w.y1, w.boundary);
        recordVertex(w.x2, w.y2, w.boundary);
      }

      for (const v of vertices.values()) {
        const capR = v.boundary ? 3.1 : 2.4;
        const pinR = v.boundary ? 1.1 : 0.85;

        mctx.fillStyle = v.boundary ? rivetCollarOuter : rivetCollarInner;
        mctx.strokeStyle = 'rgba(2, 6, 16, 0.72)';
        mctx.lineWidth = 0.8;
        mctx.beginPath();
        mctx.arc(v.x, v.y, capR, 0, TWO_PI);
        mctx.fill();
        mctx.stroke();

        mctx.fillStyle = v.boundary ? rivetCoreOuter : rivetCoreInner;
        mctx.beginPath();
        mctx.arc(v.x - 0.25, v.y - 0.3, pinR, 0, TWO_PI);
        mctx.fill();
      }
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
        if (t) tankColorById.set(t.id, t.color || '#fb7185');
      }
    }

    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (!ev) continue;
      const type = String(ev.type || '');
      if (type === 'shoot') {
        if (ev.botId) {
          recoilByTankId.set(ev.botId, 1.0);
        }
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          const color =
            ev.weapon === 'LASER'
              ? '#e879f9'
              : ev.weapon === 'HOMING'
                ? '#a3e635'
                : ev.weapon === 'SCATTER'
                  ? '#fb923c'
                  : ev.color || '#fde047';
          spawnParticles(ev.x, ev.y, ev.weapon === 'LASER' ? 8 : 5, color, ev.weapon === 'LASER' ? 130 : 92, 0.24);
          spawnFlash(ev.x, ev.y, ev.weapon === 'LASER' ? 18 : 13, color, 0.13);
        }
      } else if (type === 'laser_beam') {
        addShake(4.2);
        const pts = Array.isArray(ev.points) ? ev.points : [];
        const beamColor = ev.color || tankColorById.get(ev.botId) || '#e879f9';
        if (pts.length > 0 && Number.isFinite(pts[0]?.x) && Number.isFinite(pts[0]?.y)) {
          spawnFlash(pts[0].x, pts[0].y, 20, '#e879f9', 0.15);
          spawnParticles(pts[0].x, pts[0].y, 6, '#f5d0fe', 130, 0.22);
        }
        for (let pi = 1; pi < pts.length; pi += 1) {
          const pt = pts[pi];
          if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
          const isEnd = pi === pts.length - 1;
          spawnParticles(pt.x, pt.y, isEnd ? 12 : 8, isEnd ? '#ffffff' : beamColor, isEnd ? 185 : 145, 0.3);
          spawnParticles(pt.x, pt.y, 4, '#e879f9', 115, 0.24);
          spawnFlash(pt.x, pt.y, isEnd ? 22 : 16, '#e879f9', 0.16);
        }
      } else if (type === 'emp_pulse') {
        addShake(2.6);
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          const empR = Math.min(220, Math.max(40, Number(ev.radius) || 165));
          spawnParticles(ev.x, ev.y, 26, '#22d3ee', 250, 0.52);
          spawnParticles(ev.x, ev.y, 12, '#cffafe', 180, 0.36);
          spawnShockwave(ev.x, ev.y, 14, empR, '#22d3ee', 0.92);
          spawnFlash(ev.x, ev.y, 34, '#22d3ee', 0.22);
        }
      } else if (type === 'wall_bounce' || type === 'bounce') {
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          spawnParticles(ev.x, ev.y, 6, ev.color || '#38bdf8', 115, 0.25);
          spawnFlash(ev.x, ev.y, 11, '#38bdf8', 0.1);
        }
      } else if (type === 'shield_break') {
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          spawnParticles(ev.x, ev.y, 18, '#38bdf8', 180, 0.45);
          spawnShockwave(ev.x, ev.y, 8, 48, '#38bdf8', 0.92);
          spawnFlash(ev.x, ev.y, 24, '#38bdf8', 0.16);
        }
      } else if (type === 'mine_detonate' || type === 'mine_explode') {
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          spawnParticles(ev.x, ev.y, 28, '#fb923c', 230, 0.65);
          spawnShockwave(ev.x, ev.y, 10, 74, '#fb923c', 1);
          spawnFlash(ev.x, ev.y, 34, '#fb923c', 0.2);
        }
      } else if (type === 'powerup_pickup' || type === 'pickup') {
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          const pColor = CRATE_STYLES[ev.kind]?.color || '#4ade80';
          spawnParticles(ev.x, ev.y, 12, pColor, 130, 0.36);
          spawnFlash(ev.x, ev.y, 18, pColor, 0.15);
        }
      } else if (type === 'sudden_death_zap' || type === 'sudden_death') {
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          spawnParticles(ev.x, ev.y, 14, '#f87171', 165, 0.4);
          spawnShockwave(ev.x, ev.y, 6, 36, '#ef4444', 0.88);
        }
      } else if (type === 'kill' || type === 'self_kill') {
        const victimColor = tankColorById.get(ev.victimId) || '#fb7185';
        if (Number.isFinite(ev.x) && Number.isFinite(ev.y)) {
          spawnParticles(ev.x, ev.y, 30, victimColor, 240, 0.7);
          spawnParticles(ev.x, ev.y, 14, '#fde047', 160, 0.48);
          spawnShockwave(ev.x, ev.y, 10, 64, '#f97316', 1);
          spawnFlash(ev.x, ev.y, 38, '#fde047', 0.22);
        }
      }
    }
  }

  function stepFxPools(snap, dtSec) {
    if (snap && Array.isArray(snap.tanks)) {
      for (let i = 0; i < snap.tanks.length; i += 1) {
        const tank = snap.tanks[i];
        if (!tank || tank.alive === false) continue;

        const recoil = recoilByTankId.get(tank.id);
        if (recoil > 0) {
          const nextRecoil = recoil - dtSec * 7.5;
          if (nextRecoil <= 0.001) {
            recoilByTankId.delete(tank.id);
          } else {
            recoilByTankId.set(tank.id, nextRecoil);
          }
        }

        let prevPos = lastTankPos.get(tank.id);
        if (!prevPos) {
          prevPos = { x: tank.x, y: tank.y };
          lastTankPos.set(tank.id, prevPos);
        } else {
          const dx = tank.x - prevPos.x;
          const dy = tank.y - prevPos.y;
          if (dx * dx + dy * dy > 16) {
            spawnTread(tank.x, tank.y, tank.angle || 0, tank.color || '#64748b');
            prevPos.x = tank.x;
            prevPos.y = tank.y;
          }
        }

        if (tank.overheated && Math.random() < 0.35) {
          spawnParticles(tank.x, tank.y, 1, '#334155', 30, 0.7);
        }
        if (Number(tank.overdriveTicks) > 0 && Math.random() < 0.3) {
          const ang = Number(tank.angle) || 0;
          spawnParticles(
            tank.x - Math.cos(ang) * 14,
            tank.y - Math.sin(ang) * 14,
            1,
            '#fbbf24',
            55,
            0.26
          );
        }
      }
    }

    // Decay micro camera screen-shake
    if (shakeIntensity > 0.04) {
      shakePhase += dtSec * 68;
      shakeIntensity *= Math.pow(0.06, dtSec);
      if (shakeIntensity < 0.05) {
        shakeIntensity = 0;
      }
    } else {
      shakeIntensity = 0;
    }

    // Advance treads with swap-and-pop
    let tIdx = 0;
    while (tIdx < treadCount) {
      const tr = treads[tIdx];
      tr.alpha -= dtSec * 0.055;
      if (tr.alpha <= 0.01) {
        treadCount -= 1;
        const swap = treads[treadCount];
        treads[treadCount] = tr;
        treads[tIdx] = swap;
      } else {
        tIdx += 1;
      }
    }

    // Advance particles with swap-and-pop
    let pIdx = 0;
    while (pIdx < particleCount) {
      const p = particles[pIdx];
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      const drag = Math.pow(0.94, dtSec * 60);
      p.vx *= drag;
      p.vy *= drag;
      p.life -= dtSec;
      if (p.life <= 0) {
        particleCount -= 1;
        const swap = particles[particleCount];
        particles[particleCount] = p;
        particles[pIdx] = swap;
      } else {
        pIdx += 1;
      }
    }

    // Advance shockwaves with swap-and-pop
    let sIdx = 0;
    while (sIdx < shockwaveCount) {
      const sw = shockwaves[sIdx];
      sw.r += (sw.maxR - sw.r) * Math.min(1, dtSec * 9.5);
      sw.alpha -= dtSec * 2.15;
      if (sw.alpha <= 0.02) {
        shockwaveCount -= 1;
        const swap = shockwaves[shockwaveCount];
        shockwaves[shockwaveCount] = sw;
        shockwaves[sIdx] = swap;
      } else {
        sIdx += 1;
      }
    }

    // Advance flashes with swap-and-pop
    let fIdx = 0;
    while (fIdx < flashCount) {
      const fl = flashes[fIdx];
      fl.life -= dtSec;
      if (fl.life <= 0) {
        flashCount -= 1;
        const swap = flashes[flashCount];
        flashes[flashCount] = fl;
        flashes[fIdx] = swap;
      } else {
        fIdx += 1;
      }
    }
  }

  function drawTauntBubble(x, y, text, mapWidth) {
    if (!text) return;
    const font = 'bold 12px "Microsoft YaHei UI", system-ui, sans-serif';
    const textW = getCachedTextWidth(font, text);
    const padX = 8;
    const w = Math.min(180, Math.max(40, textW + padX * 2));
    const h = 22;
    const clampedX = Math.max(w * 0.5 + 4, Math.min(mapWidth - w * 0.5 - 4, x));
    const bx = clampedX - w * 0.5;
    const by = Math.max(6, y - 46);

    ctx.save();
    ctx.font = font;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(bx, by, w, h, 8);
    ctx.fill();
    ctx.stroke();

    const tailX = Math.max(bx + 10, Math.min(bx + w - 10, x));
    ctx.beginPath();
    ctx.moveTo(tailX - 5, by + h - 0.5);
    ctx.lineTo(tailX, by + h + 6);
    ctx.lineTo(tailX + 5, by + h - 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, clampedX, by + h * 0.5 + 0.5, w - 8);
    ctx.restore();
  }

  function setMap(map) {
    if (!map) {
      cachedMap = null;
      mazeCacheMapRef = null;
      return;
    }
    cachedMap = map;
    if (ctx) {
      ensureMazeCache(map);
    }
  }

  function resetFx() {
    treadCount = 0;
    treadOverwriteCursor = 0;
    particleCount = 0;
    shockwaveCount = 0;
    flashCount = 0;
    recoilByTankId.clear();
    lastTankPos.clear();
    for (const ring of bulletTrails.values()) {
      ring.head = 0;
      ring.len = 0;
      trailFreePool.push(ring);
    }
    bulletTrails.clear();
    cameraZoom = 1;
    shakeIntensity = 0;
    shakePhase = 0;
    if (cachedMap) {
      cameraFocusX = (Number(cachedMap.width) || 720) * 0.5;
      cameraFocusY = (Number(cachedMap.height) || 560) * 0.5;
    }
  }

  function pushSnapshot(snap, opts = {}) {
    if (!snap) return;
    const now = Number.isFinite(opts.now)
      ? opts.now
      : typeof performance !== 'undefined'
        ? performance.now()
        : Date.now();

    if (snap.map) {
      setMap(snap.map);
    }
    if (opts.debugDraws) {
      externalDebugDraws = opts.debugDraws;
    }

    const snapTick = Number(snap.tick);
    const currTick = Number(currSnap?.tick);
    const isRoundRestart =
      currSnap &&
      Number.isFinite(snapTick) &&
      Number.isFinite(currTick) &&
      snapTick < currTick;

    if (opts.immediate || !currSnap || isRoundRestart) {
      if (isRoundRestart) {
        resetFx();
        lastEventTick = -1;
      }
      prevSnap = snap;
      currSnap = snap;
      lastPushTimeMs = now;
      expectedStepMs = opts.intervalMs > 0 ? opts.intervalMs : DEFAULT_TICK_MS;
    } else if (!Number.isFinite(snapTick) || snapTick !== currTick) {
      const tickDelta = Number.isFinite(snapTick) && Number.isFinite(currTick)
        ? Math.max(1, snapTick - currTick)
        : 1;
      const rawInterval = now - lastPushTimeMs;
      prevSnap = currSnap;
      currSnap = snap;
      lastPushTimeMs = now;

      if (opts.intervalMs > 0) {
        expectedStepMs = opts.intervalMs;
      } else if (snap.bulletTimeActive) {
        expectedStepMs = Math.max(DEFAULT_TICK_MS, tickDelta * DEFAULT_TICK_MS * 4);
      } else if (rawInterval > 4 && rawInterval < 250) {
        expectedStepMs = expectedStepMs * 0.6 + rawInterval * 0.4;
      } else {
        expectedStepMs = tickDelta * DEFAULT_TICK_MS;
      }
    } else {
      currSnap = snap;
    }

    // Record bullet trails on authoritative simulation pushes
    if (Array.isArray(snap.bullets)) {
      activeBulletIds.clear();
      for (let i = 0; i < snap.bullets.length; i += 1) {
        const b = snap.bullets[i];
        if (!b) continue;
        activeBulletIds.add(b.id);
        appendBulletTrailPoint(b.id, b.x, b.y);
      }
      for (const existingId of bulletTrails.keys()) {
        if (!activeBulletIds.has(existingId)) {
          releaseBulletTrail(existingId);
        }
      }
    }

    // Trigger canvas FX & caller onEvents once per distinct tick
    if (!opts.suppressEvents && Array.isArray(snap.events) && snap.events.length > 0) {
      const shouldEmit = !Number.isFinite(snapTick) || snapTick !== lastEventTick;
      if (shouldEmit) {
        if (Number.isFinite(snapTick)) {
          lastEventTick = snapTick;
        }
        processSnapshotEventsInternal(snap.events, snap);
        if (onEvents) {
          onEvents(snap.events, snap);
        }
      }
    } else if (Number.isFinite(snapTick) && snapTick !== lastEventTick) {
      lastEventTick = snapTick;
    }
  }

  /**
   * Renders one interpolated frame at display refresh rate.
   *
   * @param {number} [now]
   * @param {{ brainOverlay?: boolean, nameOnly?: boolean, debugDraws?: Record<string, Array<object>>, showFpsHud?: boolean }} [viewOpts={}]
   */
  function renderFrame(now, viewOpts = {}) {
    if (!ctx) return;

    const nameOnly = Boolean(viewOpts.nameOnly);

    const frameNow = Number.isFinite(now)
      ? now
      : typeof performance !== 'undefined'
        ? performance.now()
        : Date.now();
    const renderStart = typeof performance !== 'undefined' ? performance.now() : frameNow;

    if (lastRenderNow > 0) {
      const frameDelta = frameNow - lastRenderNow;
      if (frameDelta > 0.2 && frameDelta < 500) {
        const instFps = 1000 / frameDelta;
        fps = fps === 0 ? instFps : fps * 0.9 + instFps * 0.1;
      }
    }
    lastRenderNow = frameNow;

    const fxDtSec = lastFxStepNow > 0
      ? clamp((frameNow - lastFxStepNow) / 1000, 0.001, 0.05)
      : 1 / 60;
    lastFxStepNow = frameNow;

    const snap = currSnap;
    const map = cachedMap || snap?.map || null;

    if (snap) {
      stepFxPools(snap, fxDtSec);
    }

    const activePalette = resolveMapPalette(map?.theme);
    const outerBg = activePalette.outerBg;

    ctx.save();
    ctx.setTransform(cachedDpr, 0, 0, cachedDpr, 0, 0);
    ctx.fillStyle = outerBg;
    ctx.fillRect(0, 0, logicalW, logicalH);

    if (!snap || !map) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = 'bold 16px "Microsoft YaHei UI", system-ui, sans-serif';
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

    // Interpolation factor alpha in [0, 1]
    const denom = expectedStepMs > 1 ? expectedStepMs : DEFAULT_TICK_MS;
    const alpha = prevSnap && prevSnap !== snap
      ? clamp((frameNow - lastPushTimeMs) / denom, 0, 1)
      : 1;
    lastAlpha = alpha;

    // Populate lookup maps without allocating per-frame snapshot copies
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

    // Camera zoom & focus for 0.25x Bullet-Time
    const targetZoom = snap.bulletTimeActive ? 1.16 : 1.0;
    const focus = snap.bulletTimeFocus;
    const targetFocusX = snap.bulletTimeActive && focus ? focus.x : mapW * 0.5;
    const targetFocusY = snap.bulletTimeActive && focus ? focus.y : mapH * 0.5;
    const camLerp = 1 - Math.pow(0.86, fxDtSec * 60);
    cameraZoom += (targetZoom - cameraZoom) * camLerp;
    cameraFocusX += (targetFocusX - cameraFocusX) * camLerp;
    cameraFocusY += (targetFocusY - cameraFocusY) * camLerp;

    const baseScale = Math.min(
      Math.max(0.1, (logicalW - padding * 2) / mapW),
      Math.max(0.1, (logicalH - padding * 2) / mapH)
    );
    const scale = baseScale * cameraZoom;

    const shakeX = shakeIntensity > 0 ? Math.sin(shakePhase * 1.7) * shakeIntensity : 0;
    const shakeY = shakeIntensity > 0 ? Math.cos(shakePhase * 2.3) * shakeIntensity : 0;

    ctx.save();
    ctx.translate(logicalW * 0.5 + shakeX, logicalH * 0.5 + shakeY);
    ctx.scale(scale, scale);
    ctx.translate(-cameraFocusX, -cameraFocusY);

    // 1. Blit pre-rendered static maze (blueprint grid + shadow + beveled walls)
    const mazeSurface = ensureMazeCache(map);
    if (mazeSurface) {
      ctx.drawImage(mazeSurface, 0, 0, mapW, mapH);
    } else {
      ctx.fillStyle = '#0b1220';
      ctx.fillRect(0, 0, mapW, mapH);
    }

    // 2. Sudden Death shrinking electric zone
    const sdNorm = normalizeSuddenDeathRect(snap.suddenDeathRect, map);
    if (sdNorm && sdNorm.isShrinking) {
      let { minX, minY, maxX, maxY } = sdNorm;
      if (prevSnap && prevSnap !== snap && prevSnap.suddenDeathRect && alpha < 1) {
        const prevSd = normalizeSuddenDeathRect(prevSnap.suddenDeathRect, map);
        if (prevSd) {
          minX = prevSd.minX + (minX - prevSd.minX) * alpha;
          minY = prevSd.minY + (minY - prevSd.minY) * alpha;
          maxX = prevSd.maxX + (maxX - prevSd.maxX) * alpha;
          maxY = prevSd.maxY + (maxY - prevSd.maxY) * alpha;
        }
      }
      ctx.save();
      ctx.fillStyle = 'rgba(220, 38, 38, 0.22)';
      ctx.fillRect(0, 0, mapW, Math.max(0, minY));
      ctx.fillRect(0, maxY, mapW, Math.max(0, mapH - maxY));
      ctx.fillRect(0, minY, Math.max(0, minX), Math.max(0, maxY - minY));
      ctx.fillRect(maxX, minY, Math.max(0, mapW - maxX), Math.max(0, maxY - minY));

      const pulse = 0.65 + 0.35 * Math.sin(frameNow * 0.012);
      ctx.strokeStyle = `rgba(248, 113, 113, ${pulse.toFixed(2)})`;
      ctx.lineWidth = 2.6;
      ctx.setLineDash([8, 5]);
      ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
      ctx.restore();
    }

    // 3. Fading tank tread marks (zero-GC pool)
    for (let i = 0; i < treadCount; i += 1) {
      const tr = treads[i];
      ctx.save();
      ctx.translate(tr.x, tr.y);
      ctx.rotate(tr.angle);
      ctx.globalAlpha = tr.alpha;
      ctx.fillStyle = tr.color;
      ctx.fillRect(-3, -10, 6, 3);
      ctx.fillRect(-3, 7, 6, 3);
      ctx.restore();
    }

    // 4. Power-up crates with pre-baked high-DPI vector sprites, radial halos & rotating reticle brackets
    if (Array.isArray(snap.powerups)) {
      for (let i = 0; i < snap.powerups.length; i += 1) {
        const p = snap.powerups[i];
        if (!p) continue;
        const pKind = p.kind || p.type || 'DEFAULT';
        const style = CRATE_STYLES[pKind] || DEFAULT_CRATE_STYLE;
        const pulse = 1 + 0.065 * Math.sin(frameNow * 0.0055 + p.x * 0.05 + p.y * 0.03);

        // Pulsing radial halo
        const glow = getGlowSprite(`crate:${pKind}`, style.color, 48, 0.72, false);
        if (glow) {
          const gs = 23 * pulse;
          ctx.drawImage(glow, p.x - gs, p.y - gs, gs * 2, gs * 2);
        }

        // Rotating 4-corner tactical reticle brackets around the crate
        const bracketRot = frameNow * 0.0014 + (p.x + p.y) * 0.01;
        const br = 14.8 * pulse;
        const arm = 4.4;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(bracketRot);
        ctx.strokeStyle = colorWithAlpha(style.color, 0.78);
        ctx.lineWidth = 1.35;
        ctx.lineCap = 'round';
        ctx.beginPath();
        // Top-left
        ctx.moveTo(-br, -br + arm);
        ctx.lineTo(-br, -br);
        ctx.lineTo(-br + arm, -br);
        // Top-right
        ctx.moveTo(br - arm, -br);
        ctx.lineTo(br, -br);
        ctx.lineTo(br, -br + arm);
        // Bottom-right
        ctx.moveTo(br, br - arm);
        ctx.lineTo(br, br);
        ctx.lineTo(br - arm, br);
        // Bottom-left
        ctx.moveTo(-br + arm, br);
        ctx.lineTo(-br, br);
        ctx.lineTo(-br, br - arm);
        ctx.stroke();
        ctx.restore();

        // Pre-baked 56x56 offscreen holographic vector crate drawn at 28x28 logical px (zero text)
        const sprite = getCrateSprite(pKind);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.scale(pulse, pulse);
        if (sprite) {
          ctx.drawImage(sprite, -14, -14, 28, 28);
        } else {
          drawCrateVectorBody(ctx, pKind);
        }
        ctx.restore();
      }
    }

    // 5. Pulsing proximity mines
    if (Array.isArray(snap.mines)) {
      for (let i = 0; i < snap.mines.length; i += 1) {
        const mine = snap.mines[i];
        if (!mine) continue;
        const armed = Boolean(mine.armed);
        const pulse = 0.55 + 0.45 * Math.sin(frameNow * (armed ? 0.014 : 0.005));

        const mineGlow = getGlowSprite(
          armed ? 'mine:armed' : 'mine:arming',
          armed ? '#ef4444' : '#facc15',
          34,
          0.6,
          false
        );
        if (mineGlow) {
          ctx.drawImage(mineGlow, mine.x - 16, mine.y - 16, 32, 32);
        }

        ctx.save();
        ctx.translate(mine.x, mine.y);
        ctx.strokeStyle = armed ? `rgba(248, 113, 113, ${pulse.toFixed(2)})` : 'rgba(250, 204, 21, 0.55)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(0, 0, armed ? 22 : 14, 0, TWO_PI);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = armed ? '#ef4444' : '#facc15';
        ctx.beginPath();
        ctx.arc(0, 0, 5.8, 0, TWO_PI);
        ctx.fill();
        ctx.restore();
      }
    }

    // 6. AI Brain Overlay (debugDraw primitives)
    const showBrain = Boolean(viewOpts.brainOverlay);
    const debugMap = viewOpts.debugDraws || externalDebugDraws;
    if (showBrain && Array.isArray(snap.tanks)) {
      for (let i = 0; i < snap.tanks.length; i += 1) {
        const tank = snap.tanks[i];
        if (!tank || tank.alive === false) continue;
        const primitives =
          Array.isArray(tank.debugDraw) && tank.debugDraw.length > 0
            ? tank.debugDraw
            : debugMap?.[tank.id];
        if (!Array.isArray(primitives) || primitives.length === 0) continue;

        for (let j = 0; j < primitives.length; j += 1) {
          const item = primitives[j];
          if (!item) continue;
          const drawColor = item.color || tank.accentColor || '#38bdf8';
          ctx.save();
          ctx.strokeStyle = drawColor;
          ctx.fillStyle = drawColor;
          ctx.globalAlpha = 0.85;
          if (
            item.type === 'line' &&
            Number.isFinite(item.x1) &&
            Number.isFinite(item.y1) &&
            Number.isFinite(item.x2) &&
            Number.isFinite(item.y2)
          ) {
            ctx.lineWidth = 1.6;
            ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.moveTo(item.x1, item.y1);
            ctx.lineTo(item.x2, item.y2);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.arc(item.x2, item.y2, 2.8, 0, TWO_PI);
            ctx.fill();
          } else if (
            item.type === 'circle' &&
            Number.isFinite(item.x) &&
            Number.isFinite(item.y) &&
            Number.isFinite(item.r ?? item.radius)
          ) {
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(item.x, item.y, Math.max(2, item.r ?? item.radius), 0, TWO_PI);
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    }

    // 7. Ricochet bullets, trails, and pre-baked glow sprites
    tankColorById.clear();
    if (Array.isArray(snap.tanks)) {
      for (let i = 0; i < snap.tanks.length; i += 1) {
        const t = snap.tanks[i];
        if (t) tankColorById.set(t.id, t.color || '#f8fafc');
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
        const bKind = b.kind || b.type;
        const isHoming = bKind === 'HOMING';
        const bColor =
          bKind === 'LASER'
            ? '#e879f9'
            : isHoming
              ? '#a3e635'
              : bKind === 'SCATTER'
                ? '#fb923c'
                : b.color || tankColorById.get(b.ownerId) || '#38bdf8';
        const rad = Number(b.radius) || 3.5;

        // Ring-buffered trail
        const trail = bulletTrails.get(b.id);
        if (trail && trail.len > 1) {
          ctx.save();
          ctx.lineCap = 'round';
          ctx.strokeStyle = bColor;
          const startIdx = (trail.head - trail.len + TRAIL_CAPACITY) % TRAIL_CAPACITY;
          for (let ti = 1; ti < trail.len; ti += 1) {
            const prevIdx = (startIdx + ti - 1) % TRAIL_CAPACITY;
            const curIdx = (startIdx + ti) % TRAIL_CAPACITY;
            const ratio = ti / trail.len;
            ctx.globalAlpha = ratio * (isHoming ? 0.8 : 0.62);
            ctx.lineWidth = rad * (isHoming ? 1.65 : 1.4) * ratio;
            ctx.beginPath();
            ctx.moveTo(trail.xs[prevIdx], trail.ys[prevIdx]);
            ctx.lineTo(trail.xs[curIdx], trail.ys[curIdx]);
            ctx.stroke();
          }
          ctx.restore();
        }

        const bGlow = getGlowSprite(`bullet:${bColor}`, bColor, isHoming ? 36 : 32, 0.9, false);
        if (bGlow) {
          const gr = rad * (isHoming ? 3.8 : 3.4);
          ctx.drawImage(bGlow, bx - gr, by - gr, gr * 2, gr * 2);
        }

        if (isHoming) {
          const heading =
            Number.isFinite(b.vx) && Number.isFinite(b.vy) && (Math.abs(b.vx) > 1e-4 || Math.abs(b.vy) > 1e-4)
              ? Math.atan2(b.vy, b.vx)
              : Number(b.angle) || 0;

          // Miniature pulsing lock-on ring
          const lockPulse = 1 + 0.16 * Math.sin(frameNow * 0.02 + bx * 0.05);
          const lockR = (rad + 4.8) * lockPulse;
          ctx.save();
          ctx.translate(bx, by);
          ctx.rotate(frameNow * 0.004);
          ctx.strokeStyle = 'rgba(163, 230, 53, 0.78)';
          ctx.lineWidth = 1.15;
          ctx.setLineDash([3.5, 3]);
          ctx.beginPath();
          ctx.arc(0, 0, lockR, 0, TWO_PI);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();

          // Directional pointed lime-green missile silhouette + exhaust flame
          const tailLen = 5.5 + 2.5 * Math.sin(frameNow * 0.06 + by);
          ctx.save();
          ctx.translate(bx, by);
          ctx.rotate(heading);

          ctx.fillStyle = 'rgba(217, 249, 157, 0.92)';
          ctx.beginPath();
          ctx.moveTo(-4.4, -1.9);
          ctx.lineTo(-4.4 - tailLen, 0);
          ctx.lineTo(-4.4, 1.9);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = '#a3e635';
          ctx.strokeStyle = '#1a2e05';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(7.4, 0);
          ctx.lineTo(2.4, -2.5);
          ctx.lineTo(-3.4, -2.2);
          ctx.lineTo(-5.8, -4.3);
          ctx.lineTo(-4.3, 0);
          ctx.lineTo(-5.8, 4.3);
          ctx.lineTo(-3.4, 2.2);
          ctx.lineTo(2.4, 2.5);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.moveTo(7.0, 0);
          ctx.lineTo(2.8, -1.2);
          ctx.lineTo(2.8, 1.2);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        } else {
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = bColor;
          ctx.lineWidth = 1.9;
          ctx.beginPath();
          ctx.arc(bx, by, rad, 0, TWO_PI);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    // 8. Tanks (beveled chassis, treads, recoiling barrel, laser sightline, shield sprite, ammo pips, nameplates, taunts)
    if (Array.isArray(snap.tanks)) {
      const shieldSprite = getGlowSprite('shield:ring', '#38bdf8', 56, 0.85, true);

      for (let i = 0; i < snap.tanks.length; i += 1) {
        const tank = snap.tanks[i];
        if (!tank) continue;
        const hullColor = tank.color || '#22c55e';
        const accentColor = tank.accentColor || '#bef264';
        const radius = Number(tank.radius) || 13;

        if (tank.alive === false) {
          ctx.save();
          ctx.translate(tank.x, tank.y);
          ctx.rotate(tank.angle || 0);
          ctx.globalAlpha = 0.42;
          ctx.fillStyle = '#334155';
          ctx.strokeStyle = '#1e293b';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.roundRect(-12, -10, 24, 20, 4);
          ctx.fill();
          ctx.stroke();
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(-6, -6);
          ctx.lineTo(6, 6);
          ctx.moveTo(6, -6);
          ctx.lineTo(-6, 6);
          ctx.stroke();
          ctx.restore();
          continue;
        }

        const prevTank = prevTanksById.get(tank.id);
        let tx = tank.x;
        let ty = tank.y;
        let ta = tank.angle || 0;
        if (prevTank && prevTank.alive !== false && alpha < 1) {
          tx = prevTank.x + (tank.x - prevTank.x) * alpha;
          ty = prevTank.y + (tank.y - prevTank.y) * alpha;
          ta = normalizeAngle((prevTank.angle || 0) + shortestAngleDiff(prevTank.angle || 0, ta) * alpha);
        }

        const activeWeapon = tank.specialWeapon || tank.weapon;
        const isOverdrive = Number(tank.overdriveTicks) > 0;

        // 4-bounce live specular laser targeting sightline preview when armed with LASER
        if (activeWeapon === 'LASER') {
          const dx = Math.cos(ta);
          const dy = Math.sin(ta);
          const muzzleX = tx + dx * (radius + 2);
          const muzzleY = ty + dy * (radius + 2);
          const sightMaxDist = Math.max(1600, (mapW + mapH) * 1.45);
          const ptCount = traceLaserPreviewPoints(
            muzzleX,
            muzzleY,
            dx,
            dy,
            map.walls,
            4,
            sightMaxDist,
            laserPreviewPts
          );
          if (ptCount >= 2) {
            ctx.save();
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.setLineDash([7, 5]);
            ctx.lineDashOffset = -((frameNow * 0.045) % 12);

            ctx.beginPath();
            ctx.moveTo(laserPreviewPts[0].x, laserPreviewPts[0].y);
            for (let pi = 1; pi < ptCount; pi += 1) {
              ctx.lineTo(laserPreviewPts[pi].x, laserPreviewPts[pi].y);
            }

            // Soft magenta/violet outer sight glow
            ctx.strokeStyle = 'rgba(232, 121, 249, 0.28)';
            ctx.lineWidth = 4.2;
            ctx.stroke();

            // Crisp glowing dashed targeting beam
            ctx.strokeStyle = 'rgba(240, 171, 252, 0.88)';
            ctx.lineWidth = 1.5;
            ctx.stroke();

            ctx.setLineDash([]);
            // Tiny diamond glow nodes at each bounce corner
            for (let pi = 1; pi < ptCount - 1; pi += 1) {
              const bp = laserPreviewPts[pi];
              traceDiamondStarPath(ctx, bp.x, bp.y, 4.6, 0.42);
              ctx.fillStyle = 'rgba(232, 121, 249, 0.45)';
              ctx.fill();
              traceDiamondStarPath(ctx, bp.x, bp.y, 2.4, 0.45);
              ctx.fillStyle = '#fae8ff';
              ctx.fill();
              ctx.strokeStyle = '#e879f9';
              ctx.lineWidth = 0.8;
              ctx.stroke();
            }

            // Subtle endpoint lock pip
            const endPt = laserPreviewPts[ptCount - 1];
            ctx.fillStyle = 'rgba(240, 171, 252, 0.78)';
            ctx.beginPath();
            ctx.arc(endPt.x, endPt.y, 2.0, 0, TWO_PI);
            ctx.fill();
            ctx.restore();
          }
        }

        // Multi-faction tactical ring halo under chassis (supports all 6+ factions)
        const teamColor = resolveFactionHaloColor(tank.team);
        if (teamColor) {
          const teamSprite = getGlowSprite(`team:${tank.team}`, teamColor, 56, 0.72, true);
          if (teamSprite) {
            const tr = radius + 11;
            ctx.save();
            ctx.globalAlpha = 0.74;
            ctx.drawImage(teamSprite, tx - tr, ty - tr, tr * 2, tr * 2);
            ctx.restore();
          }
          ctx.save();
          ctx.strokeStyle = colorWithAlpha(teamColor, 0.88);
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(tx, ty, radius + 4.4, 0, TWO_PI);
          ctx.stroke();
          ctx.fillStyle = teamColor;
          for (let ti = 0; ti < 4; ti += 1) {
            const pipAng = (ti * Math.PI) / 2 + Math.PI / 4;
            ctx.beginPath();
            ctx.arc(
              tx + Math.cos(pipAng) * (radius + 4.4),
              ty + Math.sin(pipAng) * (radius + 4.4),
              1.6,
              0,
              TWO_PI
            );
            ctx.fill();
          }
          ctx.restore();
        }

        // OVERDRIVE pulsing golden aura ring around tank
        if (isOverdrive) {
          const odPulse = 0.65 + 0.35 * Math.sin(frameNow * 0.018 + tx * 0.03);
          const odSprite = getGlowSprite('overdrive:ring', '#fbbf24', 60, 0.85, true);
          if (odSprite) {
            const or = radius + 14 + odPulse * 1.5;
            ctx.save();
            ctx.globalAlpha = 0.62 + 0.28 * odPulse;
            ctx.drawImage(odSprite, tx - or, ty - or, or * 2, or * 2);
            ctx.restore();
          }
          ctx.save();
          ctx.translate(tx, ty);
          ctx.rotate(frameNow * 0.006);
          ctx.strokeStyle = colorWithAlpha('#fbbf24', 0.75 + 0.2 * odPulse);
          ctx.lineWidth = 1.9;
          ctx.setLineDash([8, 4.5]);
          ctx.beginPath();
          ctx.arc(0, 0, radius + 8.6 + odPulse * 1.3, 0, TWO_PI);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }

        // Pre-baked energy shield ring
        if (tank.shield || tank.hasShield) {
          const ringAlpha = 0.7 + 0.25 * Math.sin(frameNow * 0.01);
          if (shieldSprite) {
            const sr = radius + 11;
            ctx.save();
            ctx.globalAlpha = ringAlpha;
            ctx.drawImage(shieldSprite, tx - sr, ty - sr, sr * 2, sr * 2);
            ctx.restore();
          }
          ctx.save();
          ctx.strokeStyle = `rgba(125, 211, 252, ${ringAlpha.toFixed(2)})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(tx, ty, radius + 6.4, 0, TWO_PI);
          ctx.stroke();
          ctx.restore();
        }

        // Sleek beveled hull + dual treads + recoiling cannon barrel (+ twin OVERDRIVE afterburners)
        const recoilAmt = (recoilByTankId.get(tank.id) || 0) * 4.5;
        ctx.save();
        ctx.translate(tx, ty);
        ctx.rotate(ta);

        if (isOverdrive) {
          const flameA = 10 + 5.5 * Math.sin(frameNow * 0.045 + tx * 0.1);
          const flameB = 10 + 5.5 * Math.cos(frameNow * 0.052 + ty * 0.1);
          const thrusters = [
            { y: -5.4, len: flameA },
            { y: 5.4, len: flameB },
          ];
          for (let ti = 0; ti < thrusters.length; ti += 1) {
            const th = thrusters[ti];
            // Outer orange-amber afterburner plume
            ctx.fillStyle = 'rgba(251, 146, 60, 0.86)';
            ctx.beginPath();
            ctx.moveTo(-11.8, th.y - 3.1);
            ctx.lineTo(-11.8 - th.len, th.y);
            ctx.lineTo(-11.8, th.y + 3.1);
            ctx.closePath();
            ctx.fill();

            // Mid gold plume
            ctx.fillStyle = '#fbbf24';
            ctx.beginPath();
            ctx.moveTo(-11.8, th.y - 2.0);
            ctx.lineTo(-11.8 - th.len * 0.72, th.y);
            ctx.lineTo(-11.8, th.y + 2.0);
            ctx.closePath();
            ctx.fill();

            // White-hot thruster core
            ctx.fillStyle = '#fef9c3';
            ctx.beginPath();
            ctx.moveTo(-11.8, th.y - 1.0);
            ctx.lineTo(-11.8 - th.len * 0.42, th.y);
            ctx.lineTo(-11.8, th.y + 1.0);
            ctx.closePath();
            ctx.fill();
          }
        }

        // Dual armored treads
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(-13.5, -12.5, 27, 5);
        ctx.fillRect(-13.5, 7.5, 27, 5);
        ctx.fillStyle = 'rgba(148, 163, 184, 0.24)';
        for (let rx = -10; rx <= 10; rx += 5) {
          ctx.fillRect(rx, -12, 1.5, 4);
          ctx.fillRect(rx, 8, 1.5, 4);
        }

        // Chassis body + top bevel highlight
        ctx.fillStyle = hullColor;
        ctx.strokeStyle = tank.overheated ? '#f59e0b' : '#0f172a';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(-12, -9, 24, 18, 4.5);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.beginPath();
        ctx.roundRect(-9.5, -7, 19, 4.5, 2);
        ctx.fill();

        // Recoiling cannon barrel + muzzle tip + turret dome
        const barrelX = 2 - recoilAmt;
        ctx.fillStyle = accentColor;
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.roundRect(barrelX, -2.6, 15.5, 5.2, 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#0f172a';
        ctx.fillRect(barrelX + 12.8, -3.1, 3, 6.2);

        ctx.fillStyle = accentColor;
        ctx.beginPath();
        ctx.arc(0, 0, 6.2, 0, TWO_PI);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        // Ammo arc pips below tank (suppressed in nameOnly mode)
        if (!nameOnly) {
          const maxAmmo = Math.max(1, Number(tank.maxAmmo) || 5);
          const curAmmo = Math.max(0, Math.min(maxAmmo, Number(tank.ammo ?? maxAmmo)));
          const pipSpan = Math.min(34, maxAmmo * 6);
          const startX = tx - pipSpan * 0.5 + 2;
          const pipY = ty + radius + 7;
          for (let pi = 0; pi < maxAmmo; pi += 1) {
            ctx.fillStyle = pi < curAmmo ? accentColor : 'rgba(148, 163, 184, 0.28)';
            ctx.beginPath();
            ctx.arc(startX + pi * (pipSpan / maxAmmo), pipY, 2.2, 0, TWO_PI);
            ctx.fill();
          }
        }

        // Nameplate pill with memoized width
        const label = formatTankDisplayLabel(tank, { nameOnly });
        const labelFont = 'bold 11px "Microsoft YaHei UI", system-ui, sans-serif';
        const textW = getCachedTextWidth(labelFont, label);

        ctx.save();
        ctx.font = labelFont;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.lineWidth = 1;
        if (nameOnly) {
          const dotR = 2.8;
          const padX = 6;
          const dotGap = 4.4;
          const pillW = padX + dotR * 2 + dotGap + textW + padX;
          const pillX = tx - pillW * 0.5;
          const ly = Math.max(10, ty - radius - 11);

          ctx.fillStyle = 'rgba(8, 13, 24, 0.78)';
          ctx.beginPath();
          ctx.roundRect(pillX, ly - 8, pillW, 16, 8);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = hullColor;
          ctx.beginPath();
          ctx.arc(pillX + padX + dotR, ly, dotR, 0, TWO_PI);
          ctx.fill();

          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, pillX + padX + dotR * 2 + dotGap, ly + 0.5);
        } else {
          const labelW = textW + 12;
          const ly = Math.max(10, ty - radius - 14);
          ctx.fillStyle = 'rgba(8, 13, 24, 0.84)';
          ctx.beginPath();
          ctx.roundRect(tx - labelW * 0.5, ly - 9, labelW, 16, 5);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, tx, ly - 0.5);
        }
        ctx.restore();

        // Comic speech bubble taunt (suppressed in nameOnly mode)
        const tauntMsg = tank.tauntText || tank.taunt;
        if (!nameOnly && tauntMsg) {
          drawTauntBubble(tx, ty, tauntMsg, mapW);
        }
      }
    }

    // 8.5 Fired 4-Bounce Refracting Laser Beams (snap.laserBeams) & EMP Shockwaves (snap.empPulses)
    if (Array.isArray(snap.empPulses) && snap.empPulses.length > 0) {
      for (let i = 0; i < snap.empPulses.length; i += 1) {
        const pulse = snap.empPulses[i];
        if (!pulse || !Number.isFinite(pulse.x) || !Number.isFinite(pulse.y)) continue;
        const maxTtl = Math.max(1, Number(pulse.maxTtlTicks) || 22);
        const ttl = clamp(Number(pulse.ttlTicks ?? 0), 0, maxTtl);
        const rawProgress = clamp(1 - ttl / maxTtl, 0, 1);
        const progress = Math.max(0.06, rawProgress);
        const fade = clamp(1 - rawProgress * 0.85, 0.1, 1);
        const maxRadius = Math.max(16, Number(pulse.radius) || 165);
        const r = maxRadius * progress;
        const innerR = r * 0.74;

        ctx.save();

        // Translucent ice-blue electromagnetic wave wash
        if (r > 4) {
          const waveGrad = ctx.createRadialGradient(pulse.x, pulse.y, innerR * 0.45, pulse.x, pulse.y, r);
          waveGrad.addColorStop(0, 'rgba(34, 211, 238, 0)');
          waveGrad.addColorStop(0.7, colorWithAlpha('#22d3ee', 0.14 * fade));
          waveGrad.addColorStop(0.95, colorWithAlpha('#cffafe', 0.22 * fade));
          waveGrad.addColorStop(1, 'rgba(34, 211, 238, 0)');
          ctx.fillStyle = waveGrad;
          ctx.beginPath();
          ctx.arc(pulse.x, pulse.y, r, 0, TWO_PI);
          ctx.fill();
        }

        // Outer concentric ring (bloom + bright ice-blue core)
        ctx.strokeStyle = colorWithAlpha('#22d3ee', 0.36 * fade);
        ctx.lineWidth = Math.max(1.5, 6.5 * fade);
        ctx.beginPath();
        ctx.arc(pulse.x, pulse.y, r, 0, TWO_PI);
        ctx.stroke();

        ctx.strokeStyle = colorWithAlpha('#cffafe', 0.92 * fade);
        ctx.lineWidth = Math.max(1.0, 2.2 * fade);
        ctx.stroke();

        // Inner concentric trailing shockwave ring
        ctx.strokeStyle = colorWithAlpha('#38bdf8', 0.72 * fade);
        ctx.lineWidth = Math.max(0.9, 1.7 * fade);
        ctx.setLineDash([10, 6]);
        ctx.beginPath();
        ctx.arc(pulse.x, pulse.y, innerR, 0, TWO_PI);
        ctx.stroke();
        ctx.setLineDash([]);

        // Subtle jagged arc lightning strokes around the expanding wave front
        const arcCount = 6;
        const jitterBucket = Math.floor(frameNow / 45);
        const amp = Math.min(9, 3.2 + 5.0 * fade);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let aIdx = 0; aIdx < arcCount; aIdx += 1) {
          const baseAng = (aIdx * TWO_PI) / arcCount + progress * 1.4 + (jitterBucket % 3) * 0.08;
          const arcSpan = 0.44;
          const steps = 5;
          ctx.beginPath();
          for (let s = 0; s <= steps; s += 1) {
            const frac = s / steps;
            const ang = baseAng + frac * arcSpan;
            const jag =
              s === 0 || s === steps
                ? 0
                : Math.sin((aIdx * 13 + s * 7 + jitterBucket * 5) * 1.9) * amp;
            const px = pulse.x + Math.cos(ang) * (r + jag);
            const py = pulse.y + Math.sin(ang) * (r + jag);
            if (s === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.strokeStyle = colorWithAlpha('#22d3ee', 0.38 * fade);
          ctx.lineWidth = 3.4;
          ctx.stroke();
          ctx.strokeStyle = colorWithAlpha('#ecfeff', 0.88 * fade);
          ctx.lineWidth = 1.25;
          ctx.stroke();
        }

        // Radial crackle tendrils bridging inner & outer rings
        for (let tIdx = 0; tIdx < 4; tIdx += 1) {
          const ang = (tIdx * Math.PI) / 2 + progress * 2.2;
          const midR = (innerR + r) * 0.5;
          const perpAng = ang + Math.PI * 0.5;
          const bend = Math.sin(tIdx * 3.1 + jitterBucket * 2.3) * Math.min(7, (r - innerR) * 0.32);
          ctx.beginPath();
          ctx.moveTo(pulse.x + Math.cos(ang) * innerR, pulse.y + Math.sin(ang) * innerR);
          ctx.lineTo(
            pulse.x + Math.cos(ang) * midR + Math.cos(perpAng) * bend,
            pulse.y + Math.sin(ang) * midR + Math.sin(perpAng) * bend
          );
          ctx.lineTo(pulse.x + Math.cos(ang) * r, pulse.y + Math.sin(ang) * r);
          ctx.strokeStyle = colorWithAlpha('#cffafe', 0.72 * fade);
          ctx.lineWidth = 1.15;
          ctx.stroke();
        }

        ctx.restore();
      }
    }

    if (Array.isArray(snap.laserBeams) && snap.laserBeams.length > 0) {
      for (let i = 0; i < snap.laserBeams.length; i += 1) {
        const beam = snap.laserBeams[i];
        if (!beam || !Array.isArray(beam.points) || beam.points.length < 2) continue;
        const maxTtl = Math.max(1, Number(beam.maxTtlTicks) || 28);
        const ttl = Math.max(0, Number(beam.ttlTicks ?? maxTtl));
        const fade = clamp(ttl / maxTtl, 0, 1);
        if (fade <= 0.01) continue;

        const beamColor = beam.color || '#e879f9';
        const pts = beam.points;

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let pi = 1; pi < pts.length; pi += 1) {
          ctx.lineTo(pts[pi].x, pts[pi].y);
        }

        // Pass 1: Wide outer neon bloom
        ctx.strokeStyle = colorWithAlpha(beamColor, 0.34 * fade);
        ctx.lineWidth = Math.max(1.2, 11 * fade);
        ctx.stroke();

        // Pass 2: Mid luminous plasma beam
        ctx.globalAlpha = clamp(0.96 * fade, 0, 1);
        ctx.strokeStyle = beamColor;
        ctx.lineWidth = Math.max(0.8, 4.8 * fade);
        ctx.stroke();

        // Pass 3: White-hot laser core
        ctx.globalAlpha = clamp(Math.pow(fade, 0.65), 0, 1);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(0.5, 2.0 * fade);
        ctx.stroke();
        ctx.restore();

        // Pass 4: Muzzle flare, radiant diamond star flares at reflection vertices & impact flare at end point
        drawDiamondStarFlare(pts[0].x, pts[0].y, 5.5 + 4.5 * fade, beamColor, fade * 0.9);
        for (let pi = 1; pi < pts.length - 1; pi += 1) {
          const vp = pts[pi];
          drawDiamondStarFlare(vp.x, vp.y, 7.5 + 6.0 * fade, beamColor, fade);
        }
        const endPt = pts[pts.length - 1];
        drawDiamondStarFlare(endPt.x, endPt.y, 9.5 + 7.5 * fade, beamColor, fade);

        // Subtle impact shock ring at beam terminus
        ctx.save();
        ctx.globalAlpha = clamp(0.75 * fade, 0, 1);
        ctx.strokeStyle = beamColor;
        ctx.lineWidth = Math.max(1, 2.2 * fade);
        ctx.beginPath();
        ctx.arc(endPt.x, endPt.y, 4 + (1 - fade) * 14, 0, TWO_PI);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 9. Impact flashes, shockwaves & shrapnel particles
    for (let i = 0; i < flashCount; i += 1) {
      const fl = flashes[i];
      const sprite = getGlowSprite(`flash:${fl.color}`, fl.color, 48, 0.95, false);
      if (sprite) {
        const a = clamp(fl.life / fl.maxLife, 0, 1);
        ctx.save();
        ctx.globalAlpha = a;
        ctx.drawImage(sprite, fl.x - fl.r, fl.y - fl.r, fl.r * 2, fl.r * 2);
        ctx.restore();
      }
    }

    for (let i = 0; i < shockwaveCount; i += 1) {
      const sw = shockwaves[i];
      ctx.save();
      ctx.globalAlpha = Math.max(0, sw.alpha);
      ctx.strokeStyle = sw.color;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.r, 0, TWO_PI);
      ctx.stroke();
      ctx.restore();
    }

    for (let i = 0; i < particleCount; i += 1) {
      const p = particles[i];
      ctx.save();
      ctx.globalAlpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, TWO_PI);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();

    // Subtle Bullet-Time vignette overlay
    if (snap.bulletTimeActive) {
      ctx.save();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
      ctx.lineWidth = 4;
      ctx.strokeRect(2, 2, logicalW - 4, logicalH - 4);
      ctx.restore();
    }

    // Corner FPS / renderMs HUD pill
    const showHud = viewOpts.showFpsHud !== undefined ? Boolean(viewOpts.showFpsHud) : showFpsHudDefault;
    const elapsed = (typeof performance !== 'undefined' ? performance.now() : frameNow) - renderStart;
    renderMs = renderMs === 0 ? elapsed : renderMs * 0.85 + elapsed * 0.15;

    if (showHud && !nameOnly) {
      const hudText = `${Math.round(fps || 60)} FPS · ${renderMs.toFixed(1)} ms`;
      const hudFont = '600 11px "Cascadia Code", Consolas, monospace';
      const hudW = getCachedTextWidth(hudFont, hudText) + 16;
      const hx = logicalW - hudW - 10;
      const hy = 10;
      ctx.save();
      ctx.fillStyle = 'rgba(6, 9, 17, 0.82)';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.36)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(hx, hy, hudW, 22, 999);
      ctx.fill();
      ctx.stroke();

      ctx.font = hudFont;
      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(hudText, hx + hudW * 0.5, hy + 11.5);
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
    glowSpriteCache.clear();
    crateSpriteCache.clear();
    textWidthCache.clear();
    prevTanksById.clear();
    prevBulletsById.clear();
    tankColorById.clear();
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
