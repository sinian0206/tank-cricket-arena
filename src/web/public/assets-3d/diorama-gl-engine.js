/**
 * @fileoverview Zero-dependency WebGL2 NPR 3-to-2 Cel-Shaded Miniature Diorama Rendering Engine
 * with 3 Graphics Quality Tiers (high/balanced/fast), zero-GC pre-allocated draw pools,
 * real-time directional shadow mapping, 3-band stepped toon shading, inverted-hull crisp ink
 * contours, procedural cel-shaded top-deck baking, destructible cover walls, living animated
 * diorama props, 5-state 3D weather system, 10 collectible power-up crates, and an automatic
 * 2.5D projected Canvas2D fallback when WebGL2 is unavailable.
 *
 * Pure ES module with zero external URLs and zero Node-only imports.
 */

import {
  mat4Create,
  mat4Identity,
  mat4Multiply,
  mat4Ortho,
  mat4LookAt,
  mat4Translation,
  mat4RotationY,
  mat4TRS,
  mat3NormalFromMat4,
  projectWorldToScreen,
} from './diorama-math.js';
import * as DioramaMeshes from './diorama-meshes.js';

const {
  TANK_STYLE_IDS,
  buildTankStyleMeshes,
  buildDioramaPlinth,
  buildDioramaArchitectureMesh,
  buildPowerupCrateMeshes,
  buildFxPrimitives,
} = DioramaMeshes;

const TWO_PI = Math.PI * 2;
const MAX_TANKS = 24;
const MAX_CRATES = 24;
const MAX_BULLETS = 160;
const MAX_SMOKE_DRAWS = 128;
const MAX_DESTRUCTIBLE_DRAWS = 64;
const MAX_ANIM_DRAWS = 96;
const MAX_RUBBLE_DRAWS = 120;
const MAX_WEATHER_PARTICLES = 140;
const MAX_RAIN_SPLASHES = 48;

/**
 * Three curated graphics quality tiers balancing visual luxury and locked 60 FPS performance.
 */
export const QUALITY_PRESETS = Object.freeze({
  high: Object.freeze({
    id: 'high',
    dprCap: 1.75,
    shadowSize: 1536,
    shadowPcf: 1,
    weatherCap: 140,
    outlines: true,
  }),
  balanced: Object.freeze({
    id: 'balanced',
    dprCap: 1.35,
    shadowSize: 1024,
    shadowPcf: 1,
    weatherCap: 90,
    outlines: true,
  }),
  fast: Object.freeze({
    id: 'fast',
    dprCap: 1.0,
    shadowSize: 512,
    shadowPcf: 0,
    weatherCap: 45,
    outlines: true,
  }),
});

/**
 * Resolves a graphics quality preset safely by tier key (`high | balanced | fast`).
 *
 * @param {string | undefined} tier
 * @returns {typeof QUALITY_PRESETS.high}
 */
export function resolveQualityPreset(tier) {
  const key = typeof tier === 'string' ? tier.trim().toLowerCase() : 'high';
  return QUALITY_PRESETS[key] || QUALITY_PRESETS.high;
}

/**
 * Resolves a hex color string `#rgb` or `#rrggbb` into normalized `[r, g, b]` floats in `[0, 1]`.
 * Writes into optional `out` array/Float32Array for zero-GC hot loops.
 *
 * @param {string | ArrayLike<number>} color
 * @param {ArrayLike<number>} [fallback=[0.5, 0.7, 0.9]]
 * @param {Float32Array | number[]} [out]
 * @returns {Float32Array | number[]}
 */
export function parseHexRgb(color, fallback = [0.5, 0.7, 0.9], out = [0, 0, 0]) {
  if (Array.isArray(color) || ArrayBuffer.isView(color)) {
    if (color.length >= 3) {
      out[0] = Number(color[0]) || 0;
      out[1] = Number(color[1]) || 0;
      out[2] = Number(color[2]) || 0;
      return out;
    }
  }
  const raw = typeof color === 'string' ? color.trim() : '';
  const m6 = /^#([0-9a-fA-F]{6})$/.exec(raw);
  if (m6) {
    const h = m6[1];
    out[0] = parseInt(h.slice(0, 2), 16) / 255;
    out[1] = parseInt(h.slice(2, 4), 16) / 255;
    out[2] = parseInt(h.slice(4, 6), 16) / 255;
    return out;
  }
  const m3 = /^#([0-9a-fA-F]{3})$/.exec(raw);
  if (m3) {
    const h = m3[1];
    out[0] = parseInt(h[0] + h[0], 16) / 255;
    out[1] = parseInt(h[1] + h[1], 16) / 255;
    out[2] = parseInt(h[2] + h[2], 16) / 255;
    return out;
  }
  out[0] = fallback[0];
  out[1] = fallback[1];
  out[2] = fallback[2];
  return out;
}

/**
 * Six curated collectible-miniature 3-to-2 cel-shaded diorama theme palettes.
 */
export const DIORAMA_THEME_PALETTES = Object.freeze({
  sandstone: Object.freeze({
    id: 'sandstone',
    plinthStyle: 'walnut',
    backdropDark: ['#36302a', '#1d1a18'],
    backdropLight: ['#f8f3ea', '#e5dac7'],
    inkHex: '#241a14',
    inkColor: [0.141, 0.102, 0.078],
    shadowTint: [0.64, 0.67, 0.81],
    skyTint: [0.96, 0.92, 0.85],
    rimColor: [1.0, 0.94, 0.80],
    sunDir: [0.54, 0.88, 0.42],
    plinth: { lip: '#d8c7ab', soil: '#9e7453', base: '#5a3d2b', trim: '#d6a449', plaque: '#e2b659' },
    deck: {
      base: '#e8dec9', tileAlt: '#dfd2b8', grout: '#bcae94', plaza: '#f0e7d5', plazaBorder: '#c2a67d',
      road: '#c9beaa', roadDash: '#f8f4e8', waterDeep: '#2e9ca8', waterShallow: '#58cdd3', waterFoam: '#e4fbfc',
      sandBase: '#efe6d2', sandRake: '#d1c2a5', dockPad: '#d5cab6', hazardA: '#e4a438', hazardB: '#38302a',
      helipadBg: '#cabfa9', helipadRing: '#f4efe2', railTie: '#7d5a42', railSteel: '#7a8490', courtyardTile: '#eadec6',
    },
    arch: {
      wall: '#efe5d3', wallSecondary: '#e2d2b5', wallCap: '#c9b492',
      roofA: '#d46b48', roofB: '#e09a4c', roofC: '#588c7e', roofD: '#c45b43',
      accent: ['#d46b48', '#e09a4c', '#588c7e', '#b9694f'],
    },
  }),
  forest: Object.freeze({
    id: 'forest',
    plinthStyle: 'moss',
    backdropDark: ['#24332d', '#141c19'],
    backdropLight: ['#eef5eb', '#d4e2cf'],
    inkHex: '#18241d',
    inkColor: [0.094, 0.141, 0.114],
    shadowTint: [0.58, 0.70, 0.78],
    skyTint: [0.89, 0.96, 0.91],
    rimColor: [0.95, 1.0, 0.85],
    sunDir: [0.52, 0.90, 0.40],
    plinth: { lip: '#658b50', soil: '#7a5841', base: '#3a3029', trim: '#8ca974', plaque: '#d2b26d' },
    deck: {
      base: '#c9dbb1', tileAlt: '#bed2a4', grout: '#9cb383', plaza: '#e2decb', plazaBorder: '#b2aa92',
      road: '#c5bca9', roadDash: '#f5f2e8', waterDeep: '#2e8fa4', waterShallow: '#5cc5cf', waterFoam: '#e5fafb',
      sandBase: '#eae2ce', sandRake: '#c7bca3', dockPad: '#c7cbbd', hazardA: '#e0a93a', hazardB: '#2d352e',
      helipadBg: '#bfc6b4', helipadRing: '#f4f7ef', railTie: '#6c503c', railSteel: '#74828b', courtyardTile: '#dcd9c4',
    },
    arch: {
      wall: '#efeae0', wallSecondary: '#ded7c8', wallCap: '#a9b2a1',
      roofA: '#c95c48', roofB: '#4c7391', roofC: '#5d8a5e', roofD: '#d48d48',
      accent: ['#c95c48', '#4c7391', '#5d8a5e', '#d48d48'],
    },
  }),
  concrete: Object.freeze({
    id: 'concrete',
    plinthStyle: 'concrete',
    backdropDark: ['#2a313b', '#171c23'],
    backdropLight: ['#eef2f6', '#d5dde6'],
    inkHex: '#1b222c',
    inkColor: [0.106, 0.133, 0.173],
    shadowTint: [0.60, 0.66, 0.79],
    skyTint: [0.90, 0.94, 0.98],
    rimColor: [0.92, 0.97, 1.0],
    sunDir: [0.56, 0.86, 0.44],
    plinth: { lip: '#b9c2cc', soil: '#78828e', base: '#3b4450', trim: '#e2a93b', plaque: '#d6dde5' },
    deck: {
      base: '#d2d8df', tileAlt: '#c7ced7', grout: '#9fa8b4', plaza: '#dfe4ea', plazaBorder: '#97a2b0',
      road: '#a7b0bc', roadDash: '#f4f7fa', waterDeep: '#257ca3', waterShallow: '#4db3d6', waterFoam: '#e4f7fc',
      sandBase: '#e3ddd0', sandRake: '#c4bdb0', dockPad: '#c6cdd6', hazardA: '#f0b429', hazardB: '#2a3038',
      helipadBg: '#b7c0cb', helipadRing: '#f8fafc', railTie: '#596370', railSteel: '#8694a4', courtyardTile: '#d7dde4',
    },
    arch: {
      wall: '#dde3ea', wallSecondary: '#c7d0db', wallCap: '#95a1b0',
      roofA: '#3b78b8', roofB: '#d9534f', roofC: '#e3a83b', roofD: '#2f958d',
      accent: ['#3b78b8', '#d9534f', '#e3a83b', '#2f958d'],
    },
  }),
  blueprint: Object.freeze({
    id: 'blueprint',
    plinthStyle: 'brass',
    backdropDark: ['#1f304a', '#101a2c'],
    backdropLight: ['#ebf3fc', '#d1e1f5'],
    inkHex: '#132440',
    inkColor: [0.075, 0.141, 0.251],
    shadowTint: [0.56, 0.67, 0.86],
    skyTint: [0.92, 0.96, 1.0],
    rimColor: [0.85, 0.95, 1.0],
    sunDir: [0.50, 0.90, 0.45],
    plinth: { lip: '#d9e6f4', soil: '#3c6397', base: '#1e3557', trim: '#d6a84c', plaque: '#e2bc69' },
    deck: {
      base: '#dce8f5', tileAlt: '#d0e0f1', grout: '#8bb0d9', plaza: '#edf4fc', plazaBorder: '#5f8ec4',
      road: '#c2d7ee', roadDash: '#ffffff', waterDeep: '#2e6fb8', waterShallow: '#68a9e8', waterFoam: '#eef7ff',
      sandBase: '#e4eef8', sandRake: '#a5c2e2', dockPad: '#cfe0f2', hazardA: '#d9a441', hazardB: '#1f3b63',
      helipadBg: '#c5daf0', helipadRing: '#ffffff', railTie: '#4f76a8', railSteel: '#7fa8d8', courtyardTile: '#e5effa',
    },
    arch: {
      wall: '#f5f8fc', wallSecondary: '#e4edf7', wallCap: '#9ab7da',
      roofA: '#3d6fb0', roofB: '#5d91cc', roofC: '#d6a84c', roofD: '#486085',
      accent: ['#3d6fb0', '#5d91cc', '#d6a84c', '#486085'],
    },
  }),
  slate: Object.freeze({
    id: 'slate',
    plinthStyle: 'slate',
    backdropDark: ['#242c3c', '#121722'],
    backdropLight: ['#e4e9f1', '#cad3e0'],
    inkHex: '#121824',
    inkColor: [0.071, 0.094, 0.141],
    shadowTint: [0.54, 0.61, 0.77],
    skyTint: [0.84, 0.90, 0.98],
    rimColor: [0.75, 0.92, 1.0],
    sunDir: [0.55, 0.86, 0.45],
    plinth: { lip: '#7f8fa6', soil: '#4a586e', base: '#252f3f', trim: '#52b8e8', plaque: '#9fb1c9' },
    deck: {
      base: '#68768b', tileAlt: '#5f6d82', grout: '#445063', plaza: '#7c8ba1', plazaBorder: '#4c5b70',
      road: '#546175', roadDash: '#d7e6f5', waterDeep: '#1d6c8c', waterShallow: '#38a6c9', waterFoam: '#cbf2fc',
      sandBase: '#8591a3', sandRake: '#677487', dockPad: '#606f84', hazardA: '#f2a93b', hazardB: '#222a38',
      helipadBg: '#57657a', helipadRing: '#7dd3fc', railTie: '#3d4859', railSteel: '#9fb2c7', courtyardTile: '#728096',
    },
    arch: {
      wall: '#9aa8bc', wallSecondary: '#8190a6', wallCap: '#59677c',
      roofA: '#4c6d94', roofB: '#d9843b', roofC: '#428794', roofD: '#6c7c94',
      accent: ['#4c6d94', '#d9843b', '#428794', '#6c7c94'],
    },
  }),
  monochrome: Object.freeze({
    id: 'monochrome',
    plinthStyle: 'paper',
    backdropDark: ['#2f2e2c', '#1a1918'],
    backdropLight: ['#f6f4ef', '#e3dfd6'],
    inkHex: '#18181b',
    inkColor: [0.094, 0.094, 0.106],
    shadowTint: [0.68, 0.69, 0.74],
    skyTint: [0.97, 0.96, 0.94],
    rimColor: [1.0, 1.0, 1.0],
    sunDir: [0.54, 0.88, 0.44],
    plinth: { lip: '#e2ddd2', soil: '#9b968c', base: '#3b3936', trim: '#c9493b', plaque: '#ece8df' },
    deck: {
      base: '#efece4', tileAlt: '#e5e0d6', grout: '#bfb9ad', plaza: '#f7f5f0', plazaBorder: '#aba59a',
      road: '#d5d0c6', roadDash: '#ffffff', waterDeep: '#7c8994', waterShallow: '#a7b4bf', waterFoam: '#f5f7f9',
      sandBase: '#f2efe8', sandRake: '#cec8bc', dockPad: '#e2ddd4', hazardA: '#c9493b', hazardB: '#262524',
      helipadBg: '#dbd6cc', helipadRing: '#18181b', railTie: '#8c877f', railSteel: '#52504c', courtyardTile: '#ece8df',
    },
    arch: {
      wall: '#f5f3ed', wallSecondary: '#e5e1d8', wallCap: '#c4bfb4',
      roofA: '#8b8780', roofB: '#c9493b', roofC: '#6c6a66', roofD: '#a8a39a',
      accent: ['#8b8780', '#c9493b', '#6c6a66', '#a8a39a'],
    },
  }),
});

/**
 * Resolves a diorama theme palette safely by key.
 *
 * @param {string | undefined} themeKey
 * @returns {typeof DIORAMA_THEME_PALETTES.sandstone}
 */
export function resolveDioramaThemePalette(themeKey) {
  const key = typeof themeKey === 'string' ? themeKey.trim().toLowerCase() : 'sandstone';
  return DIORAMA_THEME_PALETTES[key] || DIORAMA_THEME_PALETTES.sandstone;
}

const CRATE_COLORS = Object.freeze({
  SHIELD: { primary: [0.22, 0.74, 0.97], accent: [0.73, 0.90, 0.99], hex: '#38bdf8' },
  SCATTER: { primary: [0.98, 0.57, 0.24], accent: [0.99, 0.84, 0.67], hex: '#fb923c' },
  LASER: { primary: [0.91, 0.47, 0.98], accent: [0.96, 0.82, 0.99], hex: '#e879f9' },
  OVERDRIVE: { primary: [0.98, 0.75, 0.14], accent: [0.99, 0.94, 0.54], hex: '#fbbf24' },
  HOMING: { primary: [0.64, 0.90, 0.21], accent: [0.93, 0.99, 0.80], hex: '#a3e635' },
  EMP: { primary: [0.13, 0.83, 0.93], accent: [0.81, 0.98, 0.99], hex: '#22d3ee' },
  AMMO_BOX: { primary: [0.48, 0.58, 0.30], accent: [0.97, 0.79, 0.25], hex: '#eab308' },
  CLOAK: { primary: [0.48, 0.43, 0.96], accent: [0.40, 0.94, 0.98], hex: '#818cf8' },
  SHOCKWAVE: { primary: [0.22, 0.58, 0.98], accent: [0.80, 0.96, 1.0], hex: '#38bdf8' },
  BREACHER: { primary: [0.96, 0.36, 0.18], accent: [0.99, 0.80, 0.32], hex: '#f97316' },
});

const DESTRUCTIBLE_MATERIAL_COLORS = Object.freeze({
  wood: { hex: '#a47148', damagedHex: '#734b2c' },
  masonry: { hex: '#b6afa5', damagedHex: '#807970' },
  sandbag: { hex: '#c8b68e', damagedHex: '#948361' },
  crate: { hex: '#c28b52', damagedHex: '#8a5d32' },
});

const WEATHER_LIGHTING = Object.freeze({
  clear: {
    shadowMix: [0.64, 0.67, 0.81], shadowBlend: 0,
    rimMix: [1.0, 0.96, 0.86], rimBlend: 0,
    lightScale: 1.0,
    tintCssDark: null,
    tintCssLight: null,
  },
  rain: {
    shadowMix: [0.46, 0.55, 0.74], shadowBlend: 0.42,
    rimMix: [0.66, 0.86, 1.0], rimBlend: 0.45,
    lightScale: 0.90,
    tintCssDark: 'rgba(15, 29, 52, 0.26)',
    tintCssLight: 'rgba(92, 126, 166, 0.14)',
  },
  snow: {
    shadowMix: [0.64, 0.73, 0.90], shadowBlend: 0.42,
    rimMix: [0.92, 0.97, 1.0], rimBlend: 0.5,
    lightScale: 1.04,
    tintCssDark: 'rgba(186, 214, 245, 0.10)',
    tintCssLight: 'rgba(220, 236, 252, 0.22)',
  },
  sandstorm: {
    shadowMix: [0.74, 0.62, 0.52], shadowBlend: 0.42,
    rimMix: [1.0, 0.84, 0.54], rimBlend: 0.52,
    lightScale: 0.96,
    tintCssDark: 'rgba(168, 112, 46, 0.18)',
    tintCssLight: 'rgba(214, 158, 86, 0.18)',
  },
  ion_mist: {
    shadowMix: [0.52, 0.60, 0.84], shadowBlend: 0.36,
    rimMix: [0.55, 0.96, 0.95], rimBlend: 0.62,
    lightScale: 0.95,
    tintCssDark: 'rgba(38, 84, 112, 0.20)',
    tintCssLight: 'rgba(104, 186, 198, 0.14)',
  },
});

const FACTION_HEX = Object.freeze({
  red: '#ef4444',
  blue: '#3b82f6',
  gold: '#f59e0b',
  green: '#10b981',
  purple: '#a855f7',
  orange: '#f97316',
});

const FACTION_FALLBACK = ['#ef4444', '#3b82f6', '#f59e0b', '#10b981', '#a855f7', '#f97316'];

function resolveFactionHex(teamId) {
  if (typeof teamId !== 'string') return null;
  const k = teamId.trim().toLowerCase();
  if (!k) return null;
  if (FACTION_HEX[k]) return FACTION_HEX[k];
  let hash = 0;
  for (let i = 0; i < k.length; i += 1) {
    hash = ((hash << 5) - hash + k.charCodeAt(i)) | 0;
  }
  return FACTION_FALLBACK[Math.abs(hash) % FACTION_FALLBACK.length];
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeVec3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function createCanvasElement(width, height) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(w, h);
  }
  return null;
}

function resolveTankStyleId(tank, index) {
  const req = typeof tank?.chassisStyle === 'string' ? tank.chassisStyle.trim().toLowerCase() : '';
  if (req && TANK_STYLE_IDS.includes(req)) {
    return req;
  }
  const key = String(tank?.id || tank?.name || index);
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  return TANK_STYLE_IDS[Math.abs(hash + index) % TANK_STYLE_IDS.length];
}

/**
 * Draws the clean collectible-showcase studio radial gradient backdrop onto a 2D canvas,
 * subtly tinted by active weather mood and brief lightning flash.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width
 * @param {number} height
 * @param {string | undefined} mapTheme
 * @param {'dark' | 'light'} uiTheme
 * @param {string} [weatherType='clear']
 * @param {number} [lightningFlash=0]
 */
export function drawStudioBackdrop(
  ctx,
  width,
  height,
  mapTheme,
  uiTheme,
  weatherType = 'clear',
  lightningFlash = 0
) {
  if (!ctx || width <= 0 || height <= 0) return;
  const pal = resolveDioramaThemePalette(mapTheme);
  const stops = uiTheme === 'light' ? pal.backdropLight : pal.backdropDark;
  const cx = width * 0.5;
  const cy = height * 0.44;
  const maxR = Math.hypot(width * 0.62, height * 0.62);
  const grad = ctx.createRadialGradient(cx, cy, maxR * 0.08, cx, cy, maxR);
  grad.addColorStop(0, stops[0]);
  grad.addColorStop(1, stops[1]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  const wMood = WEATHER_LIGHTING[weatherType] || WEATHER_LIGHTING.clear;
  const tintCss = uiTheme === 'light' ? wMood.tintCssLight : wMood.tintCssDark;
  if (tintCss) {
    ctx.fillStyle = tintCss;
    ctx.fillRect(0, 0, width, height);
  }

  if (lightningFlash > 0.01) {
    ctx.fillStyle = `rgba(218, 240, 255, ${(clamp(lightningFlash, 0, 1) * 0.34).toFixed(3)})`;
    ctx.fillRect(0, 0, width, height);
  }
}

/**
 * Bakes a high-resolution procedural cel-shaded top-deck texture canvas for the current diorama map.
 *
 * @param {object} map
 * @param {typeof DIORAMA_THEME_PALETTES.sandstone} palette
 * @returns {HTMLCanvasElement | OffscreenCanvas | null}
 */
export function bakeDioramaDeckCanvas(map, palette) {
  const mapW = Math.max(120, Number(map?.width) || 720);
  const mapH = Math.max(120, Number(map?.height) || 560);
  const scale = clamp(Math.floor(1536 / Math.max(mapW, mapH)), 1, 2);
  const texW = Math.round(mapW * scale);
  const texH = Math.round(mapH * scale);
  const surf = createCanvasElement(texW, texH);
  if (!surf) return null;
  const ctx = surf.getContext('2d');
  if (!ctx) return null;

  const d = palette.deck;
  const cellSize = Math.max(24, Number(map?.cellSize) || 80);
  const cols = Math.max(1, Math.round(mapW / cellSize));
  const rows = Math.max(1, Math.round(mapH / cellSize));

  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  // 1. Clean base matte paving surface
  ctx.fillStyle = d.base;
  ctx.fillRect(0, 0, mapW, mapH);

  // Alternating paving tiles
  ctx.fillStyle = d.tileAlt;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if ((r + c) % 2 === 1) {
        ctx.fillRect(c * cellSize, r * cellSize, cellSize, cellSize);
      }
    }
  }

  // Subtle paving grout seams
  ctx.strokeStyle = d.grout;
  ctx.globalAlpha = 0.28;
  ctx.lineWidth = 0.9;
  const half = cellSize * 0.5;
  ctx.beginPath();
  for (let x = half; x < mapW; x += cellSize) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, mapH);
  }
  for (let y = half; y < mapH; y += cellSize) {
    ctx.moveTo(0, y);
    ctx.lineTo(mapW, y);
  }
  ctx.stroke();

  ctx.globalAlpha = 0.52;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  for (let x = cellSize; x < mapW; x += cellSize) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, mapH);
  }
  for (let y = cellSize; y < mapH; y += cellSize) {
    ctx.moveTo(0, y);
    ctx.lineTo(mapW, y);
  }
  ctx.stroke();
  ctx.globalAlpha = 1;

  // 2. Specialized floor zones
  const zones = Array.isArray(map?.diorama?.floorZones) ? map.diorama.floorZones : [];
  for (let i = 0; i < zones.length; i += 1) {
    const z = zones[i];
    if (!z) continue;
    const zx = (Number(z.c) || 0) * cellSize;
    const zy = (Number(z.r) || 0) * cellSize;
    const zw = Math.max(1, Number(z.w) || 1) * cellSize;
    const zh = Math.max(1, Number(z.h) || 1) * cellSize;
    const kind = String(z.kind || 'plaza');

    ctx.save();
    if (kind === 'plaza' || kind === 'courtyard_tile') {
      const pad = 4;
      ctx.fillStyle = kind === 'plaza' ? d.plaza : d.courtyardTile;
      ctx.fillRect(zx + pad, zy + pad, zw - pad * 2, zh - pad * 2);
      ctx.strokeStyle = d.plazaBorder;
      ctx.lineWidth = 2.6;
      ctx.strokeRect(zx + pad + 2, zy + pad + 2, zw - pad * 2 - 4, zh - pad * 2 - 4);
      ctx.lineWidth = 1;
      ctx.strokeRect(zx + pad + 8, zy + pad + 8, zw - pad * 2 - 16, zh - pad * 2 - 16);

      const cx = zx + zw * 0.5;
      const cy = zy + zh * 0.5;
      const dr = Math.min(zw, zh) * 0.28;
      ctx.beginPath();
      ctx.moveTo(cx, cy - dr);
      ctx.lineTo(cx + dr, cy);
      ctx.lineTo(cx, cy + dr);
      ctx.lineTo(cx - dr, cy);
      ctx.closePath();
      ctx.fillStyle = d.tileAlt;
      ctx.fill();
      ctx.strokeStyle = d.plazaBorder;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    } else if (kind === 'water_basin') {
      const pad = 6;
      ctx.fillStyle = d.plazaBorder;
      ctx.fillRect(zx + pad - 3, zy + pad - 3, zw - pad * 2 + 6, zh - pad * 2 + 6);
      ctx.strokeStyle = palette.inkHex;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1.4;
      ctx.strokeRect(zx + pad - 3, zy + pad - 3, zw - pad * 2 + 6, zh - pad * 2 + 6);
      ctx.globalAlpha = 1;

      const wx = zx + pad + 3;
      const wy = zy + pad + 3;
      const ww = Math.max(8, zw - pad * 2 - 6);
      const wh = Math.max(8, zh - pad * 2 - 6);
      ctx.fillStyle = d.waterShallow;
      ctx.fillRect(wx, wy, ww, wh);
      ctx.fillStyle = d.waterDeep;
      ctx.fillRect(wx + 6, wy + 6, Math.max(4, ww - 10), Math.max(4, wh - 10));

      ctx.strokeStyle = d.waterFoam;
      ctx.lineWidth = 2.0;
      ctx.strokeRect(wx + 2.5, wy + 2.5, ww - 5, wh - 5);

      const cx = wx + ww * 0.5;
      const cy = wy + wh * 0.5;
      const rr = Math.min(ww, wh) * 0.26;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0.2, Math.PI * 1.15);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, rr * 0.55, Math.PI * 1.2, Math.PI * 2.0);
      ctx.stroke();

      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(wx + ww * 0.16, wy + wh * 0.26);
      ctx.lineTo(wx + ww * 0.30, wy + wh * 0.14);
      ctx.moveTo(wx + ww * 0.22, wy + wh * 0.34);
      ctx.lineTo(wx + ww * 0.32, wy + wh * 0.24);
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else if (kind === 'helipad') {
      const pad = 5;
      ctx.fillStyle = d.helipadBg;
      ctx.fillRect(zx + pad, zy + pad, zw - pad * 2, zh - pad * 2);
      ctx.strokeStyle = d.plazaBorder;
      ctx.lineWidth = 2;
      ctx.strokeRect(zx + pad, zy + pad, zw - pad * 2, zh - pad * 2);

      const cx = zx + zw * 0.5;
      const cy = zy + zh * 0.5;
      const r = Math.min(zw, zh) * 0.36;
      ctx.strokeStyle = d.hazardA;
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TWO_PI);
      ctx.stroke();

      ctx.strokeStyle = d.helipadRing;
      ctx.lineWidth = 2.0;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.arc(cx, cy, r - 6, 0, TWO_PI);
      ctx.stroke();
      ctx.setLineDash([]);

      const hw = r * 0.36;
      const hh = r * 0.44;
      ctx.strokeStyle = d.helipadRing;
      ctx.lineWidth = 5.2;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(cx - hw, cy - hh);
      ctx.lineTo(cx - hw, cy + hh);
      ctx.moveTo(cx + hw, cy - hh);
      ctx.lineTo(cx + hw, cy + hh);
      ctx.moveTo(cx - hw, cy);
      ctx.lineTo(cx + hw, cy);
      ctx.stroke();
    } else if (kind === 'raked_sand') {
      const pad = 4;
      ctx.fillStyle = d.sandBase;
      ctx.fillRect(zx + pad, zy + pad, zw - pad * 2, zh - pad * 2);
      ctx.strokeStyle = d.plazaBorder;
      ctx.lineWidth = 2.2;
      ctx.strokeRect(zx + pad, zy + pad, zw - pad * 2, zh - pad * 2);

      ctx.save();
      ctx.beginPath();
      ctx.rect(zx + pad + 3, zy + pad + 3, zw - pad * 2 - 6, zh - pad * 2 - 6);
      ctx.clip();
      ctx.strokeStyle = d.sandRake;
      ctx.lineWidth = 1.6;
      for (let y = zy + 10; y < zy + zh - 6; y += 9) {
        ctx.beginPath();
        for (let x = zx + 6; x <= zx + zw - 6; x += 12) {
          const wave = Math.sin((x - zx) * 0.045) * 2.2;
          if (x === zx + 6) ctx.moveTo(x, y + wave);
          else ctx.lineTo(x, y + wave);
        }
        ctx.stroke();
      }
      const cx = zx + zw * 0.5;
      const cy = zy + zh * 0.5;
      for (let rad = 14; rad <= Math.min(zw, zh) * 0.44; rad += 9) {
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, TWO_PI);
        ctx.stroke();
      }
      ctx.restore();
    } else if (kind === 'road') {
      ctx.fillStyle = d.road;
      ctx.fillRect(zx, zy, zw, zh);
      ctx.strokeStyle = d.roadDash;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([12, 10]);
      ctx.beginPath();
      if (zw >= zh) {
        ctx.moveTo(zx + 6, zy + zh * 0.5);
        ctx.lineTo(zx + zw - 6, zy + zh * 0.5);
      } else {
        ctx.moveTo(zx + zw * 0.5, zy + 6);
        ctx.lineTo(zx + zw * 0.5, zy + zh - 6);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (kind === 'dock_pad') {
      ctx.fillStyle = d.dockPad;
      ctx.fillRect(zx + 2, zy + 2, zw - 4, zh - 4);
      const stripH = 8;
      ctx.save();
      ctx.beginPath();
      ctx.rect(zx + 4, zy + 4, zw - 8, stripH);
      ctx.rect(zx + 4, zy + zh - 4 - stripH, zw - 8, stripH);
      ctx.clip();
      ctx.fillStyle = d.hazardA;
      ctx.fillRect(zx, zy, zw, zh);
      ctx.strokeStyle = d.hazardB;
      ctx.lineWidth = 5;
      ctx.beginPath();
      for (let s = -zh; s < zw + zh; s += 16) {
        ctx.moveTo(zx + s, zy);
        ctx.lineTo(zx + s + zh, zy + zh);
      }
      ctx.stroke();
      ctx.restore();
    } else if (kind === 'rail_track') {
      ctx.fillStyle = d.dockPad;
      ctx.fillRect(zx, zy, zw, zh);
      const horizontal = zw >= zh;
      ctx.strokeStyle = d.railTie;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      if (horizontal) {
        const cy = zy + zh * 0.5;
        for (let x = zx + 6; x < zx + zw; x += 12) {
          ctx.moveTo(x, cy - 13);
          ctx.lineTo(x, cy + 13);
        }
        ctx.stroke();
        ctx.strokeStyle = d.railSteel;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(zx, cy - 9);
        ctx.lineTo(zx + zw, cy - 9);
        ctx.moveTo(zx, cy + 9);
        ctx.lineTo(zx + zw, cy + 9);
        ctx.stroke();
      } else {
        const cx = zx + zw * 0.5;
        for (let y = zy + 6; y < zy + zh; y += 12) {
          ctx.moveTo(cx - 13, y);
          ctx.lineTo(cx + 13, y);
        }
        ctx.stroke();
        ctx.strokeStyle = d.railSteel;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(cx - 9, zy);
        ctx.lineTo(cx - 9, zy + zh);
        ctx.moveTo(cx + 9, zy);
        ctx.lineTo(cx + 9, zy + zh);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 3. Subtle contact AO under permanent blocks & non-destructible walls
  const blocks = Array.isArray(map?.diorama?.blocks) ? map.diorama.blocks : [];
  if (blocks.length > 0) {
    ctx.save();
    ctx.fillStyle = palette.inkHex;
    ctx.globalAlpha = 0.14;
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i];
      if (!b) continue;
      const bx = (Number(b.c) || 0) * cellSize;
      const by = (Number(b.r) || 0) * cellSize;
      const bw = Math.max(1, Number(b.w) || 1) * cellSize;
      const bh = Math.max(1, Number(b.h) || 1) * cellSize;
      ctx.fillRect(bx - 4, by - 4, bw + 8, bh + 8);
    }
    ctx.restore();
  }

  const walls = Array.isArray(map?.walls) ? map.walls : [];
  if (walls.length > 0) {
    ctx.save();
    ctx.strokeStyle = palette.inkHex;
    ctx.globalAlpha = 0.16;
    ctx.lineCap = 'round';
    ctx.lineWidth = 11;
    ctx.beginPath();
    for (let i = 0; i < walls.length; i += 1) {
      const w = walls[i];
      if (!w || w.destructible) continue;
      ctx.moveTo(w.x1, w.y1);
      ctx.lineTo(w.x2, w.y2);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 4. Outer deck ink border
  ctx.strokeStyle = palette.inkHex;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, mapW - 3, mapH - 3);

  ctx.restore();
  return surf;
}

// ============================================================================
// GLSL 300 ES Shaders — 4-Pass 3-to-2 Cel-Shaded Miniature Pipeline
// ============================================================================

const SHADOW_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosition;
uniform mat4 uLightViewProj;
uniform mat4 uModel;
void main() {
  gl_Position = uLightViewProj * uModel * vec4(aPosition, 1.0);
}
`;

const SHADOW_FS = `#version 300 es
precision highp float;
void main() {
}
`;

const CEL_MAIN_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 3) in vec4 aColor;
layout(location = 4) in vec2 aUv;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform mat3 uNormalMat;
uniform mat4 uLightViewProj;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec4 vColor;
out vec2 vUv;
out vec4 vLightSpacePos;

void main() {
  vec4 worldPos = uModel * vec4(aPosition, 1.0);
  vWorldPos = worldPos.xyz;
  vWorldNormal = normalize(uNormalMat * aNormal);
  vColor = aColor;
  vUv = aUv;
  vLightSpacePos = uLightViewProj * vec4(worldPos.xyz + vWorldNormal * 1.15, 1.0);
  gl_Position = uViewProj * worldPos;
}
`;

const CEL_MAIN_FS = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec4 vColor;
in vec2 vUv;
in vec4 vLightSpacePos;

uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uShadowTint;
uniform vec3 uSkyTint;
uniform vec3 uRimColor;
uniform vec3 uPrimaryColor;
uniform vec3 uSecondaryColor;
uniform vec3 uEmissiveColor;
uniform float uLightScale;
uniform float uFlashAmount;
uniform float uEmpTint;
uniform float uOverheatTint;
uniform float uAlpha;
uniform float uUseGroundAo;
uniform float uReceiveShadow;
uniform float uHasShadowMap;
uniform float uShadowPcf;
uniform sampler2D uShadowMap;
uniform float uShadowTexel;

out vec4 fragColor;

float sampleCelShadow(vec4 lightSpacePos, float ndl) {
  if (uHasShadowMap < 0.5 || uReceiveShadow < 0.5) return 1.0;
  vec3 proj = lightSpacePos.xyz / max(lightSpacePos.w, 1e-5);
  proj = proj * 0.5 + 0.5;
  if (proj.x <= 0.002 || proj.x >= 0.998 || proj.y <= 0.002 || proj.y >= 0.998 || proj.z > 1.0) {
    return 1.0;
  }
  float bias = max(0.0016 * (1.0 - ndl), 0.00065);
  if (uShadowPcf < 0.5) {
    float d = texture(uShadowMap, proj.xy).r;
    return (proj.z - bias <= d) ? 1.0 : 0.0;
  }
  float lit = 0.0;
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) {
      float pcfDepth = texture(uShadowMap, proj.xy + vec2(float(x), float(y)) * uShadowTexel).r;
      lit += (proj.z - bias <= pcfDepth) ? 1.0 : 0.0;
    }
  }
  lit /= 9.0;
  return smoothstep(0.32, 0.68, lit);
}

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCameraPos - vWorldPos);
  vec3 H = normalize(L + V);

  float mask = vColor.a;

  if (mask >= 3.5) {
    vec3 glow = (dot(uEmissiveColor, uEmissiveColor) > 0.01) ? (vColor.rgb * uEmissiveColor) : (vColor.rgb * 1.15);
    glow = mix(glow, vec3(1.0, 0.98, 0.90), uFlashAmount * 0.55);
    fragColor = vec4(clamp(glow, 0.0, 1.35) * uAlpha, uAlpha);
    return;
  }

  vec3 albedo = vColor.rgb;
  float specStrength = 0.14;
  float specPower = 26.0;
  if (mask >= 0.5 && mask < 1.5) {
    albedo = uPrimaryColor * vColor.rgb;
    specStrength = 0.22;
    specPower = 24.0;
  } else if (mask >= 1.5 && mask < 2.5) {
    albedo = uSecondaryColor * vColor.rgb;
    specStrength = 0.24;
    specPower = 28.0;
  } else if (mask >= 2.5 && mask < 3.5) {
    albedo = vColor.rgb;
    specStrength = 0.52;
    specPower = 36.0;
  }

  float ndl = dot(N, L);
  float shadow = sampleCelShadow(vLightSpacePos, max(ndl, 0.0));
  float effectiveLit = (ndl > 0.0) ? (ndl * shadow) : ndl;

  float bandMid = smoothstep(0.05, 0.095, effectiveLit);
  float bandLit = smoothstep(0.46, 0.505, effectiveLit);

  float skyBounce = mix(0.86, 1.04, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 colShadow = albedo * uShadowTint * skyBounce;
  vec3 colMid = albedo * 0.96;
  vec3 colLit = albedo * 1.12 + vec3(0.035, 0.030, 0.018);

  vec3 color = mix(colShadow, colMid, bandMid);
  color = mix(color, colLit, bandLit);
  color *= uLightScale;

  if (uUseGroundAo > 0.5 && vWorldPos.y > -2.0) {
    float groundAo = mix(0.84, 1.0, smoothstep(0.0, 7.0, vWorldPos.y));
    color *= groundAo;
  }

  float specRaw = pow(max(dot(N, H), 0.0), specPower);
  float celSpec = smoothstep(0.68, 0.74, specRaw) * shadow * bandMid;
  color += vec3(1.0, 0.99, 0.95) * celSpec * specStrength;

  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  float celRim = smoothstep(0.54, 0.62, fresnel) * smoothstep(-0.15, 0.35, ndl) * shadow;
  color += uRimColor * celRim * 0.25;

  if (uOverheatTint > 0.01) {
    color = mix(color, vec3(1.0, 0.42, 0.14), uOverheatTint * 0.42);
  }
  if (uEmpTint > 0.01) {
    color = mix(color, vec3(0.24, 0.92, 1.0), uEmpTint * 0.52);
  }
  if (uFlashAmount > 0.01) {
    color = mix(color, vec3(1.0, 0.97, 0.86), clamp(uFlashAmount, 0.0, 0.85));
  }

  color = clamp(color, 0.0, 1.28);
  fragColor = vec4(color * uAlpha, uAlpha);
}
`;

const DECK_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 4) in vec2 aUv;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform mat4 uLightViewProj;

out vec3 vWorldPos;
out vec2 vUv;
out vec4 vLightSpacePos;

void main() {
  vec4 worldPos = uModel * vec4(aPosition, 1.0);
  vWorldPos = worldPos.xyz;
  vUv = aUv;
  vLightSpacePos = uLightViewProj * vec4(worldPos.xyz + vec3(0.0, 0.9, 0.0), 1.0);
  gl_Position = uViewProj * worldPos;
}
`;

const DECK_FS = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec2 vUv;
in vec4 vLightSpacePos;

uniform sampler2D uDeckTex;
uniform sampler2D uShadowMap;
uniform float uHasShadowMap;
uniform float uShadowPcf;
uniform float uShadowTexel;
uniform vec3 uShadowTint;
uniform float uLightScale;
uniform float uTimeSec;
uniform float uSuddenDeathActive;
uniform vec4 uSafeRect;

out vec4 fragColor;

float sampleDeckShadow(vec4 lightSpacePos) {
  if (uHasShadowMap < 0.5) return 1.0;
  vec3 proj = lightSpacePos.xyz / max(lightSpacePos.w, 1e-5);
  proj = proj * 0.5 + 0.5;
  if (proj.x <= 0.002 || proj.x >= 0.998 || proj.y <= 0.002 || proj.y >= 0.998 || proj.z > 1.0) {
    return 1.0;
  }
  float bias = 0.00085;
  if (uShadowPcf < 0.5) {
    float d = texture(uShadowMap, proj.xy).r;
    return (proj.z - bias <= d) ? 1.0 : 0.0;
  }
  float lit = 0.0;
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) {
      float pcfDepth = texture(uShadowMap, proj.xy + vec2(float(x), float(y)) * uShadowTexel).r;
      lit += (proj.z - bias <= pcfDepth) ? 1.0 : 0.0;
    }
  }
  lit /= 9.0;
  return smoothstep(0.30, 0.70, lit);
}

void main() {
  vec3 texCol = texture(uDeckTex, vUv).rgb;
  float shadow = sampleDeckShadow(vLightSpacePos);

  vec2 centered = (vUv - 0.5) * 2.0;
  float spot = mix(1.04, 0.94, clamp(dot(centered, centered) * 0.52, 0.0, 1.0));
  vec3 litCol = texCol * spot * uLightScale;
  vec3 shdCol = texCol * uShadowTint * 0.94 * uLightScale;
  vec3 color = mix(shdCol, litCol, shadow);

  if (uSuddenDeathActive > 0.5) {
    float outside = step(vWorldPos.x, uSafeRect.x) + step(uSafeRect.z, vWorldPos.x)
                  + step(vWorldPos.z, uSafeRect.y) + step(uSafeRect.w, vWorldPos.z);
    if (outside > 0.5) {
      float stripe = step(0.5, fract((vWorldPos.x + vWorldPos.z) * 0.045 - uTimeSec * 0.8));
      vec3 warnCol = mix(vec3(0.86, 0.14, 0.22), vec3(0.98, 0.45, 0.20), stripe);
      float pulse = 0.34 + 0.12 * sin(uTimeSec * 7.0);
      color = mix(color, warnCol, pulse + stripe * 0.14);
    } else {
      float dEdge = min(
        min(vWorldPos.x - uSafeRect.x, uSafeRect.z - vWorldPos.x),
        min(vWorldPos.z - uSafeRect.y, uSafeRect.w - vWorldPos.z)
      );
      float borderGlow = 1.0 - smoothstep(0.0, 5.5, dEdge);
      color = mix(color, vec3(1.0, 0.36, 0.42), borderGlow * 0.55);
    }
  }

  fragColor = vec4(color, 1.0);
}
`;

const OUTLINE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosition;
layout(location = 2) in vec3 aSmoothNormal;

uniform mat4 uViewProj;
uniform mat4 uProj;
uniform mat4 uModel;
uniform mat3 uNormalMat;
uniform vec2 uViewport;
uniform float uOutlinePx;

void main() {
  vec4 worldPos = uModel * vec4(aPosition, 1.0);
  vec4 baseClip = uViewProj * worldPos;
  vec3 worldNorm = normalize(uNormalMat * aSmoothNormal);

  float worldPerPx = (2.0 * max(baseClip.w, 80.0)) / max(uProj[1][1] * uViewport.y, 1.0);
  float extrudeDist = clamp(uOutlinePx * worldPerPx, 0.35, 3.6);

  vec4 extrudedWorld = vec4(worldPos.xyz + worldNorm * extrudeDist, 1.0);
  vec4 clipPos = uViewProj * extrudedWorld;
  clipPos.z += 0.00025 * clipPos.w;
  gl_Position = clipPos;
}
`;

const OUTLINE_FS = `#version 300 es
precision highp float;
uniform vec3 uInkColor;
uniform float uAlpha;
out vec4 fragColor;
void main() {
  fragColor = vec4(uInkColor * uAlpha, uAlpha);
}
`;

const FX_UNLIT_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 3) in vec4 aColor;
layout(location = 4) in vec2 aUv;

uniform mat4 uViewProj;
uniform mat4 uModel;
uniform mat3 uNormalMat;

out vec3 vWorldPos;
out vec3 vWorldNormal;
out vec4 vColor;
out vec2 vUv;

void main() {
  vec4 worldPos = uModel * vec4(aPosition, 1.0);
  vWorldPos = worldPos.xyz;
  vWorldNormal = normalize(uNormalMat * aNormal);
  vColor = aColor;
  vUv = aUv;
  gl_Position = uViewProj * worldPos;
}
`;

const FX_UNLIT_FS = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vWorldNormal;
in vec4 vColor;
in vec2 vUv;

uniform vec3 uCameraPos;
uniform vec3 uColor;
uniform vec3 uRimColor;
uniform float uAlpha;
uniform float uMode; // 0=solid unlit, 1=fresnel dome, 2=sudden-death fence, 3=tabletop shadow, 4=vertex ribbon, 5=holographic cloak
uniform float uTimeSec;
uniform vec2 uShadowHalfExtents;

out vec4 fragColor;

void main() {
  if (uMode > 4.5) {
    // Mode 5: Sleek translucent cel-shaded holographic optical cloak silhouette
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(uCameraPos - vWorldPos);
    float fresnel = pow(1.0 - abs(dot(N, V)), 1.85);
    float scan = 0.5 + 0.5 * sin(vWorldPos.y * 1.45 - uTimeSec * 12.0);
    float shimmer = smoothstep(0.65, 0.95, sin(vWorldPos.x * 0.25 + vWorldPos.z * 0.25 - uTimeSec * 8.0));
    vec3 col = mix(uColor, uRimColor, clamp(fresnel * 0.82 + scan * 0.22 + shimmer * 0.25, 0.0, 1.0));
    float a = clamp((0.22 + fresnel * 0.54 + scan * 0.08 + shimmer * 0.08) * uAlpha, 0.0, 0.78);
    fragColor = vec4(col * a, a);
    return;
  }

  if (uMode > 3.5) {
    float a = clamp(vColor.a * uAlpha, 0.0, 1.0);
    fragColor = vec4(vColor.rgb * a, a);
    return;
  }

  if (uMode > 2.5) {
    vec2 p = abs(vWorldPos.xz) - uShadowHalfExtents;
    float d = length(max(p, 0.0)) + min(max(p.x, p.y), 0.0);
    float core = 1.0 - smoothstep(-10.0, 56.0, d);
    float inner = 1.0 - smoothstep(-28.0, 18.0, d);
    float a = clamp((core * 0.65 + inner * 0.35) * uAlpha, 0.0, 0.85);
    fragColor = vec4(uColor * a, a);
    return;
  }

  if (uMode > 1.5) {
    float vGrad = 1.0 - smoothstep(0.05, 1.0, vUv.y);
    float scan = 0.5 + 0.5 * sin(vUv.y * 28.0 - uTimeSec * 9.0);
    float stripe = step(0.55, fract(vUv.x * 14.0 + vUv.y * 1.4 - uTimeSec * 0.85));
    float topRail = smoothstep(0.88, 0.98, vUv.y);
    float botRail = 1.0 - smoothstep(0.0, 0.14, vUv.y);
    vec3 col = mix(uColor, uRimColor, stripe * 0.45 + topRail * 0.6 + botRail * 0.7);
    float a = clamp((0.18 + vGrad * 0.30 + scan * 0.09 + stripe * 0.14 + topRail * 0.55 + botRail * 0.65) * uAlpha, 0.0, 0.92);
    fragColor = vec4(col * a, a);
    return;
  }

  if (uMode > 0.5) {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(uCameraPos - vWorldPos);
    float fresnel = pow(1.0 - abs(dot(N, V)), 2.1);
    float scanBand = smoothstep(0.75, 1.0, sin(vWorldPos.y * 0.45 - uTimeSec * 5.2));
    vec3 col = mix(uColor, uRimColor, fresnel * 0.75 + scanBand * 0.35);
    float a = clamp((0.14 + fresnel * 0.68 + scanBand * 0.16) * uAlpha, 0.0, 0.9);
    fragColor = vec4(col * a, a);
    return;
  }

  float a = clamp(uAlpha, 0.0, 1.0);
  fragColor = vec4(uColor * a, a);
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Diorama WebGL2 shader compile failed: ${info}`);
  }
  return shader;
}

function linkProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!vs || !fs || !prog) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    if (prog) gl.deleteProgram(prog);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`Diorama WebGL2 program link failed: ${info}`);
  }
  return prog;
}

function buildUnitQuadXZ() {
  return {
    positions: new Float32Array([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    smoothNormals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    colors: new Float32Array([1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint16Array([0, 2, 1, 0, 3, 2]),
  };
}

function buildUnitVerticalQuad() {
  return {
    positions: new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    smoothNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    colors: new Float32Array([1, 1, 1, 4, 1, 1, 1, 4, 1, 1, 1, 4, 1, 1, 1, 4]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  };
}

function buildUnitRingXZ(innerR = 0.84, outerR = 1.0, segments = 30) {
  const positions = [];
  const normals = [];
  const smoothNormals = [];
  const colors = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const a = t * TWO_PI;
    const c = Math.cos(a);
    const s = Math.sin(a);
    positions.push(c * innerR, 0, s * innerR, c * outerR, 0, s * outerR);
    normals.push(0, 1, 0, 0, 1, 0);
    smoothNormals.push(0, 1, 0, 0, 1, 0);
    colors.push(1, 1, 1, 4, 1, 1, 1, 4);
    uvs.push(t, 0, t, 1);
    if (i < segments) {
      const b = i * 2;
      indices.push(b, b + 1, b + 3, b, b + 3, b + 2);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    smoothNormals: new Float32Array(smoothNormals),
    colors: new Float32Array(colors),
    uvs: new Float32Array(uvs),
    indices: new Uint16Array(indices),
  };
}

function buildUnitBeamCylinderX(segments = 10) {
  const positions = [];
  const normals = [];
  const smoothNormals = [];
  const colors = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const a = t * TWO_PI;
    const cy = Math.cos(a);
    const cz = Math.sin(a);
    positions.push(0, cy, cz, 1, cy, cz);
    normals.push(0, cy, cz, 0, cy, cz);
    smoothNormals.push(0, cy, cz, 0, cy, cz);
    colors.push(1, 1, 1, 4, 1, 1, 1, 4);
    uvs.push(0, t, 1, t);
    if (i < segments) {
      const b = i * 2;
      indices.push(b, b + 1, b + 3, b, b + 3, b + 2);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    smoothNormals: new Float32Array(smoothNormals),
    colors: new Float32Array(colors),
    uvs: new Float32Array(uvs),
    indices: new Uint16Array(indices),
  };
}

function buildUnitFlameConeNegX(segments = 8) {
  const positions = [];
  const normals = [];
  const smoothNormals = [];
  const colors = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i < segments; i += 1) {
    const a0 = (i / segments) * TWO_PI;
    const a1 = ((i + 1) / segments) * TWO_PI;
    const y0 = Math.cos(a0), z0 = Math.sin(a0);
    const y1 = Math.cos(a1), z1 = Math.sin(a1);
    const base = i * 3;
    positions.push(0, y0, z0, 0, y1, z1, -1, 0, 0);
    normals.push(0, y0, z0, 0, y1, z1, -1, 0, 0);
    smoothNormals.push(0, y0, z0, 0, y1, z1, -1, 0, 0);
    colors.push(1, 1, 1, 4, 1, 1, 1, 4, 1, 1, 1, 4);
    uvs.push(0, 0, 0, 1, 1, 0.5);
    indices.push(base, base + 1, base + 2);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    smoothNormals: new Float32Array(smoothNormals),
    colors: new Float32Array(colors),
    uvs: new Float32Array(uvs),
    indices: new Uint16Array(indices),
  };
}

/**
 * Fallback canonical unit destructible wall box (`X in [-0.5, 0.5], Y in [0, 1], Z in [-4.5, 4.5]`)
 * used seamlessly if `buildDestructibleWallMeshes` omits a material key.
 */
function buildFallbackWallBox() {
  const s = 0.5;
  const h = 1.0;
  const hz = 4.4;
  const faces = [
    { n: [0, 1, 0], v: [[-s, h, -hz], [-s, h, hz], [s, h, hz], [s, h, -hz]] },
    { n: [0, 0, 1], v: [[-s, 0, hz], [s, 0, hz], [s, h, hz], [-s, h, hz]] },
    { n: [0, 0, -1], v: [[s, 0, -hz], [-s, 0, -hz], [-s, h, -hz], [s, h, -hz]] },
    { n: [1, 0, 0], v: [[s, 0, hz], [s, 0, -hz], [s, h, -hz], [s, h, hz]] },
    { n: [-1, 0, 0], v: [[-s, 0, -hz], [-s, 0, hz], [-s, h, hz], [-s, h, -hz]] },
  ];
  const positions = [];
  const normals = [];
  const smoothNormals = [];
  const colors = [];
  const uvs = [];
  const indices = [];
  for (let f = 0; f < faces.length; f += 1) {
    const base = f * 4;
    const face = faces[f];
    for (let k = 0; k < 4; k += 1) {
      const p = face.v[k];
      positions.push(p[0], p[1], p[2]);
      normals.push(face.n[0], face.n[1], face.n[2]);
      const sl = Math.hypot(p[0], p[1] - 0.5, p[2] / hz) || 1;
      smoothNormals.push(p[0] / sl, (p[1] - 0.5) / sl, (p[2] / hz) / sl);
      colors.push(1, 1, 1, 1);
      uvs.push(k === 1 || k === 2 ? 1 : 0, k >= 2 ? 1 : 0);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    smoothNormals: new Float32Array(smoothNormals),
    colors: new Float32Array(colors),
    uvs: new Float32Array(uvs),
    indices: new Uint16Array(indices),
  };
}

/**
 * Fallback jagged vertical lightning bolt mesh (`Y in [0..180]`) if `fxPrimitives.lightningBolt` is absent.
 */
function buildFallbackLightningBolt() {
  const segs = 9;
  const pts = [];
  for (let i = 0; i <= segs; i += 1) {
    const t = i / segs;
    const jag = i === 0 || i === segs ? 0 : Math.sin(i * 4.7) * 9.5;
    const jagZ = i === 0 || i === segs ? 0 : Math.cos(i * 3.3) * 6.5;
    pts.push([jag, t * 180, jagZ]);
  }
  const positions = [];
  const normals = [];
  const smoothNormals = [];
  const colors = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i < segs; i += 1) {
    const a = pts[i];
    const b = pts[i + 1];
    const w = 3.2 - (i / segs) * 1.1;
    const base = i * 8;
    // Crossed billboard ribbons so bolt reads bold from any 360-deg orbit yaw!
    positions.push(
      a[0] - w, a[1], a[2], a[0] + w, a[1], a[2], b[0] + w, b[1], b[2], b[0] - w, b[1], b[2],
      a[0], a[1], a[2] - w, a[0], a[1], a[2] + w, b[0], b[1], b[2] + w, b[0], b[1], b[2] - w
    );
    for (let k = 0; k < 8; k += 1) {
      normals.push(0, 1, 0);
      smoothNormals.push(0, 1, 0);
      colors.push(1, 1, 1, 4);
      uvs.push(0, 0);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    indices.push(base + 4, base + 5, base + 6, base + 4, base + 6, base + 7);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    smoothNormals: new Float32Array(smoothNormals),
    colors: new Float32Array(colors),
    uvs: new Float32Array(uvs),
    indices: new Uint16Array(indices),
  };
}

/**
 * Creates the 3-to-2 Cel-Shaded Miniature Diorama Engine (WebGL2 primary + Canvas2D 2.5D fallback).
 *
 * @param {object} [options={}]
 * @param {string} [options.quality='high']
 * @param {boolean} [options.forceFallback=false]
 */
export function createDioramaGlEngine(options = {}) {
  let qualityPreset = resolveQualityPreset(options.quality);

  const glCanvas = createCanvasElement(640, 480);
  let gl = null;
  if (glCanvas && typeof glCanvas.getContext === 'function' && options.forceFallback !== true) {
    try {
      gl = glCanvas.getContext('webgl2', {
        antialias: true,
        alpha: true,
        depth: true,
        stencil: false,
        premultipliedAlpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      gl = null;
    }
  }

  let renderMode = gl ? 'webgl2' : 'canvas2d-fallback';
  let logicalCacheW = 640;
  let logicalCacheH = 480;
  let requestedDpr = 1;
  let pixelW = 640;
  let pixelH = 480;
  let cachedDpr = 1;

  // Map & deck cache
  let activeMap = null;
  let activeThemeKey = 'sandstone';
  let activePalette = DIORAMA_THEME_PALETTES.sandstone;
  let bakedDeckCanvas = null;
  let mapSignature = '';
  let cachedDestructibleWalls = [];
  let cachedAnimatedProps = { radars: [], turbines: [], swayFoliage: [], fountains: [] };
  let cachedWaterBasins = [];

  // Reusable scratch matrices & typed vectors (zero per-frame GC!)
  const mModel = mat4Create();
  const mTempA = mat4Create();
  const mTempB = mat4Create();
  const mLightView = mat4Create();
  const mLightProj = mat4Create();
  const mLightViewProj = mat4Create();
  const mNormal3 = new Float32Array(9);
  const identMat4 = mat4Identity(mat4Create());
  const identNorm3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const white3 = new Float32Array([1, 1, 1]);
  const zero3 = new Float32Array([0, 0, 0]);
  const tmpRgb = new Float32Array(3);
  const tmpRgb2 = new Float32Array(3);
  const tmpShadowTint = new Float32Array(3);
  const tmpSkyTint = new Float32Array(3);
  const tmpRimColor = new Float32Array(3);
  const tmpLightEye = new Float32Array(3);
  const tmpLightTarget = new Float32Array([0, 14, 0]);
  const tmpUp = new Float32Array([0, 1, 0]);
  const destroyedWallSet = new Set();
  const damagedWallMap = new Map();

  // Pre-allocated zero-GC per-frame draw pools
  const tankDrawPool = Array.from({ length: MAX_TANKS }, () => ({
    tank: null,
    styleId: 'vanguard',
    gpuPack: null,
    wx: 0,
    wz: 0,
    hoverBob: 0,
    simAngle: 0,
    turretAngle: 0,
    alive: true,
    hullMat: mat4Create(),
    turretMat: mat4Create(),
    barrelMat: mat4Create(),
    hasBarrel: false,
    primaryRgb: new Float32Array(3),
    secondaryRgb: new Float32Array(3),
    flash: 0,
    empTint: 0,
    overheatTint: 0,
    isOverdrive: false,
    hasShield: false,
    isCloaked: false,
    isAmmoBoost: false,
    isStunned: false,
    teamHex: null,
  }));

  const crateDrawPool = Array.from({ length: MAX_CRATES }, () => ({
    kind: 'SHIELD',
    gpu: null,
    wx: 0,
    wz: 0,
    bob: 12,
    mat: mat4Create(),
    cInfo: CRATE_COLORS.SHIELD,
  }));

  const bulletDrawPool = Array.from({ length: MAX_BULLETS }, () => ({
    b: null,
    wx: 0,
    wz: 0,
    bKind: 'NORMAL',
    isHoming: false,
    isBreacher: false,
    rad: 3.5,
    heading: 0,
    rgb: new Float32Array(3),
    mat: mat4Create(),
  }));

  const smokeDrawPool = Array.from({ length: MAX_SMOKE_DRAWS }, () => ({
    mat: mat4Create(),
    rgb: new Float32Array(3),
    outlined: true,
    rad: 6,
    flash: 0,
    emissive: false,
  }));

  const wallDrawPool = Array.from({ length: MAX_DESTRUCTIBLE_DRAWS }, () => ({
    gpu: null,
    mat: mat4Create(),
    primaryRgb: new Float32Array(3),
    damaged: false,
  }));

  const animDrawPool = Array.from({ length: MAX_ANIM_DRAWS }, () => ({
    gpu: null,
    mat: mat4Create(),
    color: new Float32Array([1, 1, 1]),
  }));

  const rubbleDrawPool = Array.from({ length: MAX_RUBBLE_DRAWS }, () => ({
    mat: mat4Create(),
    rgb: new Float32Array(3),
  }));

  // Zero-GC 3D Weather Particle Pool & Rain Deck Splash Pool
  const weatherParticles = Array.from({ length: MAX_WEATHER_PARTICLES }, (_, i) => ({
    x: (((i * 73) % 100) / 100 - 0.5) * 900,
    y: ((i * 37) % 210) + 10,
    z: (((i * 41) % 100) / 100 - 0.5) * 700,
    speed: 0.75 + ((i * 19) % 100) / 160,
    phase: (i * 1.37) % TWO_PI,
    scale: 0.8 + ((i * 29) % 100) / 220,
  }));
  let activeWeatherType = 'clear';
  let lastWeatherStepTime = 0;

  const rainSplashes = Array.from({ length: MAX_RAIN_SPLASHES }, () => ({
    x: 0,
    z: 0,
    r: 2,
    maxR: 11,
    alpha: 0,
  }));
  let rainSplashCount = 0;

  // Dynamic vertex batch for 3D ribbons, treads, and electric arcs (pos3 + color4 = 7 floats/vert)
  const MAX_DYN_VERTS = 14000;
  const dynVertData = new Float32Array(MAX_DYN_VERTS * 7);
  let dynVertCount = 0;

  // WebGL2 GPU resources
  let shadowProg = null;
  let celProg = null;
  let deckProg = null;
  let outlineProg = null;
  let fxProg = null;
  let loc = null;

  let shadowFbo = null;
  let shadowTex = null;
  let activeShadowSize = qualityPreset.shadowSize;
  let hasShadowMap = false;

  let deckTex = null;
  let deckGpu = null;
  let plinthGpu = null;
  let archGpu = null;

  const tankGpuByStyle = new Map();
  const crateGpuByKind = new Map();
  const destructibleWallGpu = new Map(); // material -> { intact, damaged }
  let animPropGpu = { radarDish: null, windTurbine: null, pineCanopy: null, bushCluster: null, rubbleChunk: null };
  let fxGpu = null;

  let dynVao = null;
  let dynVbo = null;
  const allocatedGpus = new Set();

  function destroyGpuMesh(gpu) {
    if (!gl || !gpu) return;
    allocatedGpus.delete(gpu);
    if (gpu.vao) gl.deleteVertexArray(gpu.vao);
    if (gpu.buffers) {
      for (let i = 0; i < gpu.buffers.length; i += 1) {
        gl.deleteBuffer(gpu.buffers[i]);
      }
    }
  }

  function uploadMesh(meshData) {
    if (!gl || !meshData || !meshData.positions || !meshData.indices || meshData.indices.length === 0) {
      return null;
    }
    const vertCount = Math.floor(meshData.positions.length / 3);
    if (vertCount <= 0) return null;

    const positions = meshData.positions instanceof Float32Array
      ? meshData.positions
      : new Float32Array(meshData.positions);
    const normals = meshData.normals instanceof Float32Array
      ? meshData.normals
      : new Float32Array(vertCount * 3);
    const smoothNormals = meshData.smoothNormals instanceof Float32Array
      ? meshData.smoothNormals
      : normals;

    let colors;
    if (meshData.colors instanceof Float32Array && meshData.colors.length === vertCount * 4) {
      colors = meshData.colors;
    } else {
      colors = new Float32Array(vertCount * 4);
      for (let i = 0; i < vertCount; i += 1) {
        colors[i * 4] = 1;
        colors[i * 4 + 1] = 1;
        colors[i * 4 + 2] = 1;
        colors[i * 4 + 3] = 0;
      }
    }

    const uvs = meshData.uvs instanceof Float32Array && meshData.uvs.length === vertCount * 2
      ? meshData.uvs
      : new Float32Array(vertCount * 2);

    const isUint32 = meshData.indices instanceof Uint32Array;
    const indices = isUint32 || meshData.indices instanceof Uint16Array
      ? meshData.indices
      : vertCount > 65535
        ? new Uint32Array(meshData.indices)
        : new Uint16Array(meshData.indices);
    const indexType = indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buffers = [];

    const bindAttr = (attrLoc, data, size) => {
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(attrLoc);
      gl.vertexAttribPointer(attrLoc, size, gl.FLOAT, false, 0, 0);
      buffers.push(buf);
    };

    bindAttr(0, positions, 3);
    bindAttr(1, normals, 3);
    bindAttr(2, smoothNormals, 3);
    bindAttr(3, colors, 4);
    bindAttr(4, uvs, 2);

    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    buffers.push(ibo);

    gl.bindVertexArray(null);

    const gpu = {
      vao,
      buffers,
      indexCount: indices.length,
      indexType,
      bounds: meshData.bounds || null,
    };
    allocatedGpus.add(gpu);
    return gpu;
  }

  function configureShadowMap(size) {
    if (!gl || !shadowTex || !shadowFbo) return;
    const clampedSize = Math.max(256, Math.min(2048, Math.round(size)));
    activeShadowSize = clampedSize;
    gl.bindTexture(gl.TEXTURE_2D, shadowTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.DEPTH_COMPONENT24,
      clampedSize,
      clampedSize,
      0,
      gl.DEPTH_COMPONENT,
      gl.UNSIGNED_INT,
      null
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadowTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    hasShadowMap = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  function initWebGlPipeline() {
    if (!gl) return false;
    try {
      shadowProg = linkProgram(gl, SHADOW_VS, SHADOW_FS);
      celProg = linkProgram(gl, CEL_MAIN_VS, CEL_MAIN_FS);
      deckProg = linkProgram(gl, DECK_VS, DECK_FS);
      outlineProg = linkProgram(gl, OUTLINE_VS, OUTLINE_FS);
      fxProg = linkProgram(gl, FX_UNLIT_VS, FX_UNLIT_FS);

      if (!shadowProg || !celProg || !deckProg || !outlineProg || !fxProg) {
        return false;
      }

      const U = (prog, name) => gl.getUniformLocation(prog, name);
      loc = {
        shadow: {
          uLightViewProj: U(shadowProg, 'uLightViewProj'),
          uModel: U(shadowProg, 'uModel'),
        },
        cel: {
          uViewProj: U(celProg, 'uViewProj'),
          uModel: U(celProg, 'uModel'),
          uNormalMat: U(celProg, 'uNormalMat'),
          uLightViewProj: U(celProg, 'uLightViewProj'),
          uCameraPos: U(celProg, 'uCameraPos'),
          uSunDir: U(celProg, 'uSunDir'),
          uShadowTint: U(celProg, 'uShadowTint'),
          uSkyTint: U(celProg, 'uSkyTint'),
          uRimColor: U(celProg, 'uRimColor'),
          uPrimaryColor: U(celProg, 'uPrimaryColor'),
          uSecondaryColor: U(celProg, 'uSecondaryColor'),
          uEmissiveColor: U(celProg, 'uEmissiveColor'),
          uLightScale: U(celProg, 'uLightScale'),
          uFlashAmount: U(celProg, 'uFlashAmount'),
          uEmpTint: U(celProg, 'uEmpTint'),
          uOverheatTint: U(celProg, 'uOverheatTint'),
          uAlpha: U(celProg, 'uAlpha'),
          uUseGroundAo: U(celProg, 'uUseGroundAo'),
          uReceiveShadow: U(celProg, 'uReceiveShadow'),
          uHasShadowMap: U(celProg, 'uHasShadowMap'),
          uShadowPcf: U(celProg, 'uShadowPcf'),
          uShadowMap: U(celProg, 'uShadowMap'),
          uShadowTexel: U(celProg, 'uShadowTexel'),
        },
        deck: {
          uViewProj: U(deckProg, 'uViewProj'),
          uModel: U(deckProg, 'uModel'),
          uLightViewProj: U(deckProg, 'uLightViewProj'),
          uDeckTex: U(deckProg, 'uDeckTex'),
          uShadowMap: U(deckProg, 'uShadowMap'),
          uHasShadowMap: U(deckProg, 'uHasShadowMap'),
          uShadowPcf: U(deckProg, 'uShadowPcf'),
          uShadowTexel: U(deckProg, 'uShadowTexel'),
          uShadowTint: U(deckProg, 'uShadowTint'),
          uLightScale: U(deckProg, 'uLightScale'),
          uTimeSec: U(deckProg, 'uTimeSec'),
          uSuddenDeathActive: U(deckProg, 'uSuddenDeathActive'),
          uSafeRect: U(deckProg, 'uSafeRect'),
        },
        outline: {
          uViewProj: U(outlineProg, 'uViewProj'),
          uProj: U(outlineProg, 'uProj'),
          uModel: U(outlineProg, 'uModel'),
          uNormalMat: U(outlineProg, 'uNormalMat'),
          uViewport: U(outlineProg, 'uViewport'),
          uOutlinePx: U(outlineProg, 'uOutlinePx'),
          uInkColor: U(outlineProg, 'uInkColor'),
          uAlpha: U(outlineProg, 'uAlpha'),
        },
        fx: {
          uViewProj: U(fxProg, 'uViewProj'),
          uModel: U(fxProg, 'uModel'),
          uNormalMat: U(fxProg, 'uNormalMat'),
          uCameraPos: U(fxProg, 'uCameraPos'),
          uColor: U(fxProg, 'uColor'),
          uRimColor: U(fxProg, 'uRimColor'),
          uAlpha: U(fxProg, 'uAlpha'),
          uMode: U(fxProg, 'uMode'),
          uTimeSec: U(fxProg, 'uTimeSec'),
          uShadowHalfExtents: U(fxProg, 'uShadowHalfExtents'),
        },
      };

      // Shadow Map FBO (sized dynamically per quality tier: 1536 / 1024 / 512)
      shadowTex = gl.createTexture();
      shadowFbo = gl.createFramebuffer();
      configureShadowMap(qualityPreset.shadowSize);

      // Deck Texture handle
      deckTex = gl.createTexture();

      // Dynamic batch VAO/VBO
      dynVao = gl.createVertexArray();
      gl.bindVertexArray(dynVao);
      dynVbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, dynVbo);
      gl.bufferData(gl.ARRAY_BUFFER, dynVertData.byteLength, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 7 * 4, 0);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 7 * 4, 3 * 4);
      gl.disableVertexAttribArray(1);
      gl.vertexAttrib3f(1, 0, 1, 0);
      gl.disableVertexAttribArray(2);
      gl.vertexAttrib3f(2, 0, 1, 0);
      gl.disableVertexAttribArray(4);
      gl.vertexAttrib2f(4, 0, 0);
      gl.bindVertexArray(null);

      // Upload all 8 collectible 3D tank models
      for (let i = 0; i < TANK_STYLE_IDS.length; i += 1) {
        const styleId = TANK_STYLE_IDS[i];
        const built = buildTankStyleMeshes(styleId);
        if (built) {
          tankGpuByStyle.set(styleId, {
            hull: uploadMesh(built.hull),
            turret: uploadMesh(built.turret),
            barrel: built.barrelRecoilMesh ? uploadMesh(built.barrelRecoilMesh) : null,
            turretPivot: Array.isArray(built.turretPivot) ? built.turretPivot : [0, 9.5, 0],
            muzzleLocal: Array.isArray(built.muzzleLocal) ? built.muzzleLocal : [22, 13, 0],
            hullRadius: Number(built.hullRadius) || 14,
          });
        }
      }

      // Upload all 10 3D power-up crate models
      const crateMeshes = buildPowerupCrateMeshes();
      if (crateMeshes && typeof crateMeshes === 'object') {
        for (const [kind, mesh] of Object.entries(crateMeshes)) {
          if (!CRATE_COLORS[kind]) continue;
          const gpu = uploadMesh(mesh);
          if (gpu) crateGpuByKind.set(kind, gpu);
        }
      }

      // Upload destructible cover barricade meshes (Wave 2)
      const fallbackWallGpu = uploadMesh(buildFallbackWallBox());
      const builtWalls =
        typeof DioramaMeshes.buildDestructibleWallMeshes === 'function'
          ? DioramaMeshes.buildDestructibleWallMeshes()
          : null;
      for (const matKey of ['wood', 'masonry', 'sandbag', 'crate']) {
        const entry = builtWalls?.[matKey];
        if (entry && entry.intact) {
          const intactGpu = uploadMesh(entry.intact);
          const damagedGpu = entry.damaged ? uploadMesh(entry.damaged) : intactGpu;
          destructibleWallGpu.set(matKey, { intact: intactGpu, damaged: damagedGpu });
        } else if (entry && entry.positions) {
          const singleGpu = uploadMesh(entry);
          destructibleWallGpu.set(matKey, { intact: singleGpu, damaged: singleGpu });
        } else {
          destructibleWallGpu.set(matKey, { intact: fallbackWallGpu, damaged: fallbackWallGpu });
        }
      }

      // Upload animated living-environment sub-prop meshes (Wave 2)
      const builtAnim =
        typeof DioramaMeshes.buildAnimatedPropMeshes === 'function'
          ? DioramaMeshes.buildAnimatedPropMeshes()
          : null;
      const prims = buildFxPrimitives() || {};
      animPropGpu = {
        radarDish: builtAnim?.radarDish ? uploadMesh(builtAnim.radarDish) : null,
        windTurbine: builtAnim?.windTurbine ? uploadMesh(builtAnim.windTurbine) : null,
        pineCanopy: builtAnim?.pineCanopy ? uploadMesh(builtAnim.pineCanopy) : null,
        bushCluster: builtAnim?.bushCluster ? uploadMesh(builtAnim.bushCluster) : null,
        rubbleChunk: uploadMesh(
          builtAnim?.rubbleChunk || builtWalls?.rubbleChunk || prims.box || prims.lowPolySphere
        ),
      };

      // Upload FX + Weather primitive meshes
      fxGpu = {
        sphere: uploadMesh(prims.sphere || prims.icosphere),
        lowPolySphere: uploadMesh(prims.lowPolySphere || prims.sphere),
        missile: uploadMesh(prims.missile),
        breacherShell: uploadMesh(prims.breacherShell || prims.missile || prims.sphere),
        shieldDome: uploadMesh(prims.shieldDome || prims.hexDome || prims.sphere),
        shockwaveDome: uploadMesh(prims.shockwaveDome || prims.shieldDome || prims.sphere),
        diamond: uploadMesh(prims.diamond || prims.diamondPrism || prims.sphere),
        ring: uploadMesh(prims.ring || prims.torus || buildUnitRingXZ(0.8, 1.0, 28)),
        disc: uploadMesh(prims.disc || prims.groundDisc || buildUnitQuadXZ()),
        box: uploadMesh(prims.box || prims.lowPolySphere),
        rainDrop: uploadMesh(prims.rainDrop || prims.beamCylinder || buildUnitBeamCylinderX(6)),
        snowflake: uploadMesh(prims.snowflake || prims.diamond),
        gustRibbon: uploadMesh(prims.gustRibbon || prims.beamCylinder || buildUnitBeamCylinderX(6)),
        lightningBolt: uploadMesh(prims.lightningBolt || buildFallbackLightningBolt()),
        beamCylX: uploadMesh(prims.beamCylinder || buildUnitBeamCylinderX(10)),
        flameConeNegX: uploadMesh(buildUnitFlameConeNegX(8)),
        quadXZ: uploadMesh(buildUnitQuadXZ()),
        vertQuad: uploadMesh(buildUnitVerticalQuad()),
        thinRing: uploadMesh(buildUnitRingXZ(0.84, 1.0, 30)),
      };

      return true;
    } catch {
      return false;
    }
  }

  if (gl && !initWebGlPipeline()) {
    gl = null;
    renderMode = 'canvas2d-fallback';
  }

  function applySurfaceResolution() {
    cachedDpr = clamp(Math.min(requestedDpr, qualityPreset.dprCap), 1, 2.5);
    const w = Math.max(1, Math.round(logicalCacheW * cachedDpr));
    const h = Math.max(1, Math.round(logicalCacheH * cachedDpr));
    if (w !== pixelW || h !== pixelH) {
      pixelW = w;
      pixelH = h;
      if (glCanvas) {
        glCanvas.width = w;
        glCanvas.height = h;
      }
    }
  }

  function setQuality(tier) {
    const next = resolveQualityPreset(tier);
    if (next.id === qualityPreset.id) return qualityPreset.id;
    qualityPreset = next;
    applySurfaceResolution();
    if (gl && activeShadowSize !== next.shadowSize) {
      configureShadowMap(next.shadowSize);
    }
    return qualityPreset.id;
  }

  function getQuality() {
    return qualityPreset.id;
  }

  function rebuildMapAssets(map) {
    if (!map) {
      activeMap = null;
      bakedDeckCanvas = null;
      mapSignature = '';
      cachedDestructibleWalls = [];
      cachedAnimatedProps = { radars: [], turbines: [], swayFoliage: [], fountains: [] };
      cachedWaterBasins = [];
      if (deckGpu) { destroyGpuMesh(deckGpu); deckGpu = null; }
      if (plinthGpu) { destroyGpuMesh(plinthGpu); plinthGpu = null; }
      if (archGpu) { destroyGpuMesh(archGpu); archGpu = null; }
      return;
    }

    const mapW = Math.max(120, Number(map.width) || 720);
    const mapH = Math.max(120, Number(map.height) || 560);
    const halfW = mapW * 0.5;
    const halfH = mapH * 0.5;
    const cellSize = Math.max(24, Number(map.cellSize) || 80);
    const wallCount = Array.isArray(map.walls) ? map.walls.length : 0;
    const blockCount = Array.isArray(map.diorama?.blocks) ? map.diorama.blocks.length : 0;
    const themeKey = typeof map.theme === 'string' && map.theme
      ? map.theme
      : typeof map.diorama?.theme === 'string'
        ? map.diorama.theme
        : 'sandstone';
    const styleKey = typeof map.style === 'string' && map.style ? map.style : 'crossfire';
    const sig = `${mapW}x${mapH}|${wallCount}|${blockCount}|${themeKey}|${styleKey}|${map.seed ?? ''}`;

    if (activeMap === map && sig === mapSignature) {
      return;
    }

    activeMap = map;
    mapSignature = sig;
    activeThemeKey = themeKey;
    activePalette = resolveDioramaThemePalette(themeKey);

    // Cache destructible walls once per map (never rebuild static VBO when shattered!)
    cachedDestructibleWalls = [];
    const walls = Array.isArray(map.walls) ? map.walls : [];
    const wallH = Number(map.diorama?.wallHeight) || 24;
    for (let i = 0; i < walls.length; i += 1) {
      const w = walls[i];
      if (!w || !w.destructible) continue;
      const dx = w.x2 - w.x1;
      const dy = w.y2 - w.y1;
      const len = Math.hypot(dx, dy);
      if (len < 2) continue;
      cachedDestructibleWalls.push({
        id: w.id || `dw_${i}`,
        x1: w.x1,
        y1: w.y1,
        x2: w.x2,
        y2: w.y2,
        cx: (w.x1 + w.x2) * 0.5 - halfW,
        cz: (w.y1 + w.y2) * 0.5 - halfH,
        len,
        height: wallH,
        angle: Math.atan2(dy, dx),
        material: String(w.material || 'masonry'),
        maxHp: Math.max(1, Number(w.maxHp ?? w.hp) || 3),
      });
    }

    // Cache water basins for ambient ripples
    cachedWaterBasins = [];
    const zones = Array.isArray(map.diorama?.floorZones) ? map.diorama.floorZones : [];
    for (let i = 0; i < zones.length; i += 1) {
      const z = zones[i];
      if (z && z.kind === 'water_basin') {
        const zw = Math.max(1, Number(z.w) || 1) * cellSize;
        const zh = Math.max(1, Number(z.h) || 1) * cellSize;
        cachedWaterBasins.push({
          x: (Number(z.c) || 0) * cellSize + zw * 0.5 - halfW,
          z: (Number(z.r) || 0) * cellSize + zh * 0.5 - halfH,
          radius: Math.min(zw, zh) * 0.34,
        });
      }
    }

    // Extract animated environmental props once per map
    if (typeof DioramaMeshes.extractAnimatedProps === 'function') {
      const extracted = DioramaMeshes.extractAnimatedProps(map);
      cachedAnimatedProps = {
        radars: Array.isArray(extracted?.radars) ? extracted.radars : [],
        turbines: Array.isArray(extracted?.turbines) ? extracted.turbines : [],
        swayFoliage: Array.isArray(extracted?.swayFoliage) ? extracted.swayFoliage : [],
        fountains: Array.isArray(extracted?.fountains) ? extracted.fountains : [],
      };
    } else {
      cachedAnimatedProps = { radars: [], turbines: [], swayFoliage: [], fountains: [] };
    }

    bakedDeckCanvas = bakeDioramaDeckCanvas(map, activePalette);

    if (!gl) return;

    if (deckGpu) { destroyGpuMesh(deckGpu); deckGpu = null; }
    if (plinthGpu) { destroyGpuMesh(plinthGpu); plinthGpu = null; }
    if (archGpu) { destroyGpuMesh(archGpu); archGpu = null; }

    if (bakedDeckCanvas && deckTex) {
      gl.bindTexture(gl.TEXTURE_2D, deckTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bakedDeckCanvas);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.generateMipmap(gl.TEXTURE_2D);
      const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
      if (aniso) {
        const maxA = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 4;
        gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, maxA));
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
    }

    const plinthStyleName = map.diorama?.plinthStyle || activePalette.plinthStyle || 'walnut';
    const plinthBuilt = buildDioramaPlinth(mapW, mapH, plinthStyleName);
    if (plinthBuilt) {
      deckGpu = uploadMesh(plinthBuilt.deckMesh);
      plinthGpu = uploadMesh(plinthBuilt.plinthMesh);
    }

    const archBuilt = buildDioramaArchitectureMesh(map);
    if (archBuilt) {
      archGpu = uploadMesh(archBuilt.mesh || archBuilt);
    }
  }

  function resize(logicalW, logicalH, dpr = 1) {
    logicalCacheW = Math.max(1, Number(logicalW) || 640);
    logicalCacheH = Math.max(1, Number(logicalH) || 480);
    requestedDpr = clamp(Number(dpr) || 1, 1, 2.5);
    applySurfaceResolution();
  }

  // ---- Weather Particle Simulation (zero-GC) ----
  function stepWeatherParticles(weather, timeSec, halfW, halfH) {
    const wType = typeof weather?.type === 'string' ? weather.type : 'clear';
    const dt = lastWeatherStepTime > 0 ? clamp(timeSec - lastWeatherStepTime, 0.001, 0.05) : 1 / 60;
    lastWeatherStepTime = timeSec;
    activeWeatherType = wType;

    // Decay deck rain splashes
    let rsIdx = 0;
    while (rsIdx < rainSplashCount) {
      const sp = rainSplashes[rsIdx];
      sp.r += (sp.maxR - sp.r) * Math.min(1, dt * 11);
      sp.alpha -= dt * 2.8;
      if (sp.alpha <= 0.02) {
        rainSplashCount -= 1;
        const swap = rainSplashes[rainSplashCount];
        rainSplashes[rainSplashCount] = sp;
        rainSplashes[rsIdx] = swap;
      } else {
        rsIdx += 1;
      }
    }

    if (wType === 'clear') return;

    const cap = Math.min(MAX_WEATHER_PARTICLES, qualityPreset.weatherCap);
    const spanX = halfW + 70;
    const spanZ = halfH + 70;
    const windX = Number(weather?.windX) || (wType === 'sandstorm' ? 1.0 : 0.2);
    const windZ = Number(weather?.windY) || (wType === 'sandstorm' ? 0.35 : 0.12);
    const gustMult = weather?.gustActive ? 1.85 : 1.0;

    for (let i = 0; i < cap; i += 1) {
      const p = weatherParticles[i];
      if (wType === 'rain') {
        p.y -= 390 * p.speed * dt;
        p.x += (windX * 52 + 24) * dt;
        p.z += (windZ * 52 + 12) * dt;
        if (p.y <= 0.5) {
          if (Math.abs(p.x) < halfW && Math.abs(p.z) < halfH && rainSplashCount < MAX_RAIN_SPLASHES) {
            const sp = rainSplashes[rainSplashCount++];
            sp.x = p.x;
            sp.z = p.z;
            sp.r = 2.4;
            sp.maxR = 11.5 + (i % 6);
            sp.alpha = 0.88;
          }
          p.y = 200 + (i % 45);
          p.x = (((i * 73 + Math.floor(timeSec * 19)) % 200) / 200 - 0.5) * spanX * 2;
          p.z = (((i * 41 + Math.floor(timeSec * 13)) % 200) / 200 - 0.5) * spanZ * 2;
        }
      } else if (wType === 'snow') {
        p.y -= 42 * p.speed * dt;
        p.x += (Math.sin(timeSec * 1.8 + p.phase) * 20 + windX * 16) * dt;
        p.z += (Math.cos(timeSec * 1.5 + p.phase) * 18 + windZ * 16) * dt;
        if (p.y <= 1.0) {
          p.y = 195 + (i % 35);
          p.x = (((i * 67 + Math.floor(timeSec * 7)) % 200) / 200 - 0.5) * spanX * 2;
          p.z = (((i * 53 + Math.floor(timeSec * 11)) % 200) / 200 - 0.5) * spanZ * 2;
        }
      } else if (wType === 'sandstorm') {
        p.x += windX * 260 * p.speed * gustMult * dt;
        p.z += windZ * 260 * p.speed * gustMult * dt;
        p.y = 10 + ((p.y + Math.sin(timeSec * 3.5 + p.phase) * 14 * dt) % 92);
        if (p.y < 8) p.y = 14;
        if (p.x > spanX) p.x -= spanX * 2;
        else if (p.x < -spanX) p.x += spanX * 2;
        if (p.z > spanZ) p.z -= spanZ * 2;
        else if (p.z < -spanZ) p.z += spanZ * 2;
      } else if (wType === 'ion_mist') {
        p.y += 26 * p.speed * dt;
        p.x += Math.sin(timeSec * 1.4 + p.phase) * 14 * dt;
        p.z += Math.cos(timeSec * 1.2 + p.phase) * 14 * dt;
        if (p.y > 145) {
          p.y = 4 + (i % 16);
          p.x = (((i * 89 + Math.floor(timeSec * 5)) % 200) / 200 - 0.5) * halfW * 1.95;
          p.z = (((i * 31 + Math.floor(timeSec * 7)) % 200) / 200 - 0.5) * halfH * 1.95;
        }
      }
    }
  }

  // ---- Dynamic Ribbon / Quad Batching Helpers ----
  function pushDynRibbonSegment(ax, ay, az, bx, by, bz, halfWidth, r, g, b, a0, a1) {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) return;
    const px = (-dz / len) * halfWidth;
    const pz = (dx / len) * halfWidth;
    if (dynVertCount + 6 > MAX_DYN_VERTS) return;
    let o = dynVertCount * 7;
    // Tri 1
    dynVertData[o++] = ax - px; dynVertData[o++] = ay; dynVertData[o++] = az - pz;
    dynVertData[o++] = r; dynVertData[o++] = g; dynVertData[o++] = b; dynVertData[o++] = a0;
    dynVertData[o++] = ax + px; dynVertData[o++] = ay; dynVertData[o++] = az + pz;
    dynVertData[o++] = r; dynVertData[o++] = g; dynVertData[o++] = b; dynVertData[o++] = a0;
    dynVertData[o++] = bx + px; dynVertData[o++] = by; dynVertData[o++] = bz + pz;
    dynVertData[o++] = r; dynVertData[o++] = g; dynVertData[o++] = b; dynVertData[o++] = a1;
    // Tri 2
    dynVertData[o++] = ax - px; dynVertData[o++] = ay; dynVertData[o++] = az - pz;
    dynVertData[o++] = r; dynVertData[o++] = g; dynVertData[o++] = b; dynVertData[o++] = a0;
    dynVertData[o++] = bx + px; dynVertData[o++] = by; dynVertData[o++] = bz + pz;
    dynVertData[o++] = r; dynVertData[o++] = g; dynVertData[o++] = b; dynVertData[o++] = a1;
    dynVertData[o++] = bx - px; dynVertData[o++] = by; dynVertData[o++] = bz - pz;
    dynVertData[o++] = r; dynVertData[o++] = g; dynVertData[o++] = b; dynVertData[o++] = a1;
    dynVertCount += 6;
  }

  function pushDynTreadPair(wx, wz, simAngle, r, g, b, alpha) {
    const c = Math.cos(simAngle);
    const s = Math.sin(simAngle);
    const px = -s;
    const pz = c;
    for (let k = -1; k <= 1; k += 2) {
      const ox = wx + px * (k * 8.5);
      const oz = wz + pz * (k * 8.5);
      pushDynRibbonSegment(
        ox - c * 3.2, 0.32, oz - s * 3.2,
        ox + c * 3.2, 0.32, oz + s * 3.2,
        1.7,
        r, g, b, alpha, alpha
      );
    }
  }

  function flushDynBatch(viewProj) {
    if (!gl || dynVertCount <= 0) return;
    gl.useProgram(fxProg);
    gl.uniformMatrix4fv(loc.fx.uViewProj, false, viewProj);
    gl.uniformMatrix4fv(loc.fx.uModel, false, identMat4);
    gl.uniformMatrix3fv(loc.fx.uNormalMat, false, identNorm3);
    gl.uniform1f(loc.fx.uMode, 4.0);
    gl.uniform1f(loc.fx.uAlpha, 1.0);

    gl.bindVertexArray(dynVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, dynVertData.subarray(0, dynVertCount * 7));
    gl.drawArrays(gl.TRIANGLES, 0, dynVertCount);
    gl.bindVertexArray(null);
    dynVertCount = 0;
  }

  function setBeamModelMatrix(ax, ay, az, bx, by, bz, radius) {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return false;
    const yaw = -Math.atan2(dz, dx);
    const pitch = Math.atan2(dy, Math.hypot(dx, dz));
    mat4TRS(ax, ay, az, 0, yaw, pitch, len, radius, radius, mModel);
    return true;
  }

  function drawGpuMesh(gpu) {
    if (!gpu) return;
    gl.bindVertexArray(gpu.vao);
    gl.drawElements(gl.TRIANGLES, gpu.indexCount, gpu.indexType, 0);
  }

  // ---- Main WebGL2 4-Pass Frame Renderer (Zero-GC Hot Path) ----
  function renderWebGl2(targetCtx, frameState) {
    const {
      map,
      logicalW,
      logicalH,
      uiTheme,
      timeSec,
      cameraMatrices,
      tanks,
      bullets,
      bulletTrails,
      powerups,
      laserWarnings,
      laserBeams,
      laserSightlines,
      empPulses,
      suddenDeath,
      weather,
      destroyedWallIds,
      damagedWalls,
      treads,
      treadCount,
      particles,
      particleCount,
      shockwaves,
      shockwaveCount,
      shockwaveDomes,
      shockwaveDomeCount,
      flashes,
      flashCount,
      smokePuffs,
      smokePuffCount,
      rubbleChunks,
      rubbleCount,
      scorchMarks,
      scorchCount,
      waterSplashes,
      waterSplashCount,
      lightningBolts,
      lightningBoltCount,
      lightningFlash,
    } = frameState;

    const mapW = Math.max(120, Number(map.width) || 720);
    const mapH = Math.max(120, Number(map.height) || 560);
    const halfW = mapW * 0.5;
    const halfH = mapH * 0.5;

    const pal = activePalette;
    const sunDir = normalizeVec3(pal.sunDir);
    const { viewProj, proj, eye } = cameraMatrices;

    // Step 3D weather particles & mood lighting
    stepWeatherParticles(weather, timeSec, halfW, halfH);
    const wType = typeof weather?.type === 'string' ? weather.type : 'clear';
    const wMood = WEATHER_LIGHTING[wType] || WEATHER_LIGHTING.clear;
    const flashBoost = clamp(Number(lightningFlash) || 0, 0, 1) * 0.32;
    const lightScale = wMood.lightScale + flashBoost;

    for (let c = 0; c < 3; c += 1) {
      tmpShadowTint[c] = pal.shadowTint[c] + (wMood.shadowMix[c] - pal.shadowTint[c]) * wMood.shadowBlend;
      tmpRimColor[c] = pal.rimColor[c] + (wMood.rimMix[c] - pal.rimColor[c]) * wMood.rimBlend;
      tmpSkyTint[c] = pal.skyTint[c];
    }

    // Directional orthographic light matrix
    const bound = Math.hypot(halfW + 40, halfH + 40) * 1.06;
    const lightDist = bound * 1.45;
    tmpLightEye[0] = sunDir[0] * lightDist;
    tmpLightEye[1] = sunDir[1] * lightDist + 16;
    tmpLightEye[2] = sunDir[2] * lightDist;
    mat4LookAt(tmpLightEye, tmpLightTarget, tmpUp, mLightView);
    mat4Ortho(-bound, bound, -bound, bound, 40, lightDist * 2.5 + 180, mLightProj);
    mat4Multiply(mLightProj, mLightView, mLightViewProj);

    // -------------------------------------------------------------------------
    // Fill zero-GC draw pools once per frame (reused across Pass 1, 2, 3, 4)
    // -------------------------------------------------------------------------
    let tankDrawCount = 0;
    if (Array.isArray(tanks)) {
      for (let i = 0; i < tanks.length && tankDrawCount < MAX_TANKS; i += 1) {
        const t = tanks[i];
        if (!t) continue;
        const styleId = resolveTankStyleId(t, i);
        const gpuPack = tankGpuByStyle.get(styleId) || tankGpuByStyle.values().next().value;
        if (!gpuPack) continue;

        const slot = tankDrawPool[tankDrawCount++];
        const alive = t.alive !== false;
        const isStunned = alive && Number(t.stunTicks || 0) > 0;
        const jitterX = isStunned ? Math.sin(timeSec * 85 + i * 3.1) * 0.9 : 0;
        const jitterZ = isStunned ? Math.cos(timeSec * 93 + i * 2.7) * 0.9 : 0;
        const wx = (Number(t.x) || 0) - halfW + jitterX;
        const wz = (Number(t.y) || 0) - halfH + jitterZ;
        const simAngle = Number(t.angle) || 0;
        const turretAngle = Number.isFinite(t.turretAngle) ? Number(t.turretAngle) : simAngle;
        const recoilAmt = clamp(Number(t.recoil) || 0, 0, 1);
        const pitchTilt = alive ? clamp(Number(t.pitchTilt) || 0, -0.14, 0.14) : 0.16;
        const rollTilt = alive ? clamp(Number(t.rollTilt) || 0, -0.14, 0.14) : -0.11;
        const hoverBob = alive
          ? (styleId === 'prism' ? Math.sin(timeSec * 4.5 + i * 1.3) * 1.05 : Number(t.bobY) || 0)
          : 0.25;

        mat4TRS(wx, hoverBob, wz, rollTilt, -simAngle, pitchTilt, 1, 1, 1, slot.hullMat);
        const [pivX, pivY, pivZ] = gpuPack.turretPivot;
        mat4Translation(pivX, pivY, pivZ, mTempA);
        mat4Multiply(slot.hullMat, mTempA, mTempB);
        mat4RotationY(-(turretAngle - simAngle), mTempA);
        mat4Multiply(mTempB, mTempA, slot.turretMat);

        slot.hasBarrel = Boolean(gpuPack.barrel);
        if (slot.hasBarrel) {
          mat4Translation(-recoilAmt * 4.2, 0, 0, mTempA);
          mat4Multiply(slot.turretMat, mTempA, slot.barrelMat);
        }

        if (alive) {
          parseHexRgb(t.color, [0.22, 0.78, 0.45], slot.primaryRgb);
          parseHexRgb(t.accentColor, [0.92, 0.96, 0.65], slot.secondaryRgb);
        } else {
          slot.primaryRgb[0] = 0.24; slot.primaryRgb[1] = 0.27; slot.primaryRgb[2] = 0.32;
          slot.secondaryRgb[0] = 0.16; slot.secondaryRgb[1] = 0.18; slot.secondaryRgb[2] = 0.22;
        }

        const isEmp = alive && Number(t.empTicks || t.empStunTicks || 0) > 0;
        slot.tank = t;
        slot.styleId = styleId;
        slot.gpuPack = gpuPack;
        slot.wx = wx;
        slot.wz = wz;
        slot.hoverBob = hoverBob;
        slot.simAngle = simAngle;
        slot.turretAngle = turretAngle;
        slot.alive = alive;
        slot.flash = alive ? recoilAmt * 0.35 : 0;
        slot.empTint = (isEmp || isStunned) ? 0.55 + 0.35 * Math.sin(timeSec * 38 + i) : 0;
        slot.overheatTint = alive && t.overheated ? 0.55 + 0.35 * Math.sin(timeSec * 14 + i) : 0;
        slot.isOverdrive = alive && Number(t.overdriveTicks || 0) > 0;
        slot.hasShield = alive && Boolean(t.shield || t.hasShield);
        slot.isCloaked = alive && Number(t.cloakTicks || 0) > 0;
        slot.isAmmoBoost = alive && Number(t.ammoBoostTicks || 0) > 0;
        slot.isStunned = isStunned;
        slot.teamHex = alive ? resolveFactionHex(t.team) : null;
      }
    }

    // Power-up crates pool
    let crateDrawCount = 0;
    if (Array.isArray(powerups)) {
      for (let i = 0; i < powerups.length && crateDrawCount < MAX_CRATES; i += 1) {
        const p = powerups[i];
        if (!p) continue;
        const kind = String(p.kind || p.type || 'SHIELD');
        const cInfo = CRATE_COLORS[kind];
        if (!cInfo) continue;
        const gpu = crateGpuByKind.get(kind) || crateGpuByKind.values().next().value;
        if (!gpu) continue;
        const slot = crateDrawPool[crateDrawCount++];
        const wx = (Number(p.x) || 0) - halfW;
        const wz = (Number(p.y) || 0) - halfH;
        const bob = 12.5 + Math.sin(timeSec * 3.4 + wx * 0.03 + wz * 0.02) * 3.0;
        const spin = timeSec * 1.45 + i * 0.9;
        mat4TRS(wx, bob, wz, 0.16 * Math.sin(timeSec * 2.1 + i), spin, 0, 1.08, 1.08, 1.08, slot.mat);
        slot.kind = kind;
        slot.gpu = gpu;
        slot.wx = wx;
        slot.wz = wz;
        slot.bob = bob;
        slot.cInfo = cInfo;
      }
    }

    // Bullets / Missiles / Breacher shells pool
    let bulletDrawCount = 0;
    if (Array.isArray(bullets)) {
      for (let i = 0; i < bullets.length && bulletDrawCount < MAX_BULLETS; i += 1) {
        const b = bullets[i];
        if (!b) continue;
        const slot = bulletDrawPool[bulletDrawCount++];
        const wx = (Number(b.x) || 0) - halfW;
        const wz = (Number(b.y) || 0) - halfH;
        const bKind = String(b.kind || b.type || 'NORMAL');
        const isHoming = bKind === 'HOMING';
        const isBreacher = bKind === 'BREACHER';
        const rad = Math.max(2.6, Number(b.radius) || (isBreacher ? 5.2 : 3.8));
        const heading =
          Number.isFinite(b.vx) && Number.isFinite(b.vy) && (Math.abs(b.vx) > 1e-4 || Math.abs(b.vy) > 1e-4)
            ? Math.atan2(b.vy, b.vx)
            : Number(b.angle) || 0;
        if (bKind === 'LASER') {
          slot.rgb[0] = 0.91; slot.rgb[1] = 0.47; slot.rgb[2] = 0.98;
        } else if (isHoming) {
          slot.rgb[0] = 0.64; slot.rgb[1] = 0.90; slot.rgb[2] = 0.21;
        } else if (isBreacher) {
          slot.rgb[0] = 0.98; slot.rgb[1] = 0.36; slot.rgb[2] = 0.16;
        } else if (bKind === 'SCATTER') {
          slot.rgb[0] = 0.98; slot.rgb[1] = 0.57; slot.rgb[2] = 0.24;
        } else {
          parseHexRgb(b.color, [1.0, 0.92, 0.35], slot.rgb);
        }

        if (isBreacher) {
          mat4TRS(wx, 14.2, wz, timeSec * 7 + i, -heading, 0, 1.18, 1.18, 1.18, slot.mat);
        } else if (isHoming) {
          mat4TRS(wx, 14.0, wz, 0, -heading, 0, 1.25, 1.25, 1.25, slot.mat);
        } else {
          mat4TRS(wx, 13.5, wz, 0, -heading, 0, rad * 1.15, rad * 1.05, rad * 1.05, slot.mat);
        }
        slot.b = b;
        slot.wx = wx;
        slot.wz = wz;
        slot.bKind = bKind;
        slot.isHoming = isHoming;
        slot.isBreacher = isBreacher;
        slot.rad = rad;
        slot.heading = heading;
      }
    }

    // Destructible cover walls pool
    destroyedWallSet.clear();
    if (Array.isArray(destroyedWallIds)) {
      for (let i = 0; i < destroyedWallIds.length; i += 1) {
        destroyedWallSet.add(destroyedWallIds[i]);
      }
    }
    damagedWallMap.clear();
    if (Array.isArray(damagedWalls)) {
      for (let i = 0; i < damagedWalls.length; i += 1) {
        const dw = damagedWalls[i];
        if (dw && dw.id) damagedWallMap.set(dw.id, dw);
      }
    }

    let wallDrawCount = 0;
    for (let i = 0; i < cachedDestructibleWalls.length && wallDrawCount < MAX_DESTRUCTIBLE_DRAWS; i += 1) {
      const w = cachedDestructibleWalls[i];
      if (destroyedWallSet.has(w.id)) continue;
      const dmg = damagedWallMap.get(w.id);
      const hp = dmg ? Number(dmg.hp) : w.maxHp;
      if (hp <= 0) continue;
      const isDamaged = hp < w.maxHp;
      const pack = destructibleWallGpu.get(w.material) || destructibleWallGpu.get('masonry');
      const gpu = isDamaged ? pack?.damaged || pack?.intact : pack?.intact;
      if (!gpu) continue;

      const slot = wallDrawPool[wallDrawCount++];
      const wallThick = w.material === 'sandbag' ? 11.4 : w.material === 'crate' ? 11.0 : 9.8;
      mat4TRS(w.cx, 0, w.cz, 0, -w.angle, 0, w.len, w.height, wallThick, slot.mat);
      const matCols = DESTRUCTIBLE_MATERIAL_COLORS[w.material] || DESTRUCTIBLE_MATERIAL_COLORS.masonry;
      parseHexRgb(isDamaged ? matCols.damagedHex : matCols.hex, [0.72, 0.68, 0.62], slot.primaryRgb);
      slot.gpu = gpu;
      slot.damaged = isDamaged;
    }

    // Living Diorama Animated Sub-Props pool (radars, turbines, wind-swaying foliage)
    let animDrawCount = 0;
    const windX = Number(weather?.windX) || 0.25;
    const windZ = Number(weather?.windY) || 0.12;
    const windAmp = wType === 'sandstorm' ? (weather?.gustActive ? 0.18 : 0.11) : wType === 'rain' ? 0.08 : 0.045;

    if (animPropGpu.radarDish) {
      const list = cachedAnimatedProps.radars;
      for (let i = 0; i < list.length && animDrawCount < MAX_ANIM_DRAWS; i += 1) {
        const p = list[i];
        const s = Number(p.scale) || 1;
        const slot = animDrawPool[animDrawCount++];
        mat4TRS(p.x, p.y, p.z, 0, timeSec * 1.15 + (Number(p.phase) || i * 1.4), 0, s, s, s, slot.mat);
        slot.color[0] = 1; slot.color[1] = 1; slot.color[2] = 1;
        slot.gpu = animPropGpu.radarDish;
      }
    }
    if (animPropGpu.windTurbine) {
      const list = cachedAnimatedProps.turbines;
      const windMult = wType === 'sandstorm' ? (weather?.gustActive ? 3.2 : 2.0) : wType === 'rain' ? 1.45 : 1.0;
      for (let i = 0; i < list.length && animDrawCount < MAX_ANIM_DRAWS; i += 1) {
        const p = list[i];
        const s = Number(p.scale) || 1;
        const spd = (Number(p.speed) || 2.2) * windMult;
        const ph = Number(p.phase) || i * 1.1;
        const slot = animDrawPool[animDrawCount++];
        mat4TRS(p.x, p.y, p.z, 0, p.yaw || 0, timeSec * spd + ph, s, s, s, slot.mat);
        slot.color[0] = 1; slot.color[1] = 1; slot.color[2] = 1;
        slot.gpu = animPropGpu.windTurbine;
      }
    }
    if (animPropGpu.pineCanopy || animPropGpu.bushCluster) {
      const list = cachedAnimatedProps.swayFoliage;
      for (let i = 0; i < list.length && animDrawCount < MAX_ANIM_DRAWS; i += 1) {
        const p = list[i];
        const gpu = p.kind === 'bush' ? animPropGpu.bushCluster : animPropGpu.pineCanopy;
        if (!gpu) continue;
        const s = Number(p.scale) || 1;
        const ph = Number(p.phase) || i * 1.3;
        const gustWave = Math.sin(timeSec * (wType === 'sandstorm' ? 4.8 : 2.1) + ph);
        const tiltZ = clamp(-(windX * 0.6 + gustWave) * windAmp, -0.22, 0.22);
        const tiltX = clamp((windZ * 0.6 + Math.cos(timeSec * 1.7 + ph) * 0.6) * windAmp, -0.22, 0.22);
        const slot = animDrawPool[animDrawCount++];
        mat4TRS(p.x, p.y, p.z, tiltX, p.yaw || 0, tiltZ, s, s, s, slot.mat);
        if (Array.isArray(p.color) && p.color.length >= 3) {
          slot.color[0] = p.color[0]; slot.color[1] = p.color[1]; slot.color[2] = p.color[2];
        } else {
          slot.color[0] = 0.34; slot.color[1] = 0.62; slot.color[2] = 0.38;
        }
        slot.gpu = gpu;
      }
    }

    // Tumbling 3D Rubble Chunks pool
    let rubbleDrawCount = 0;
    if (rubbleChunks && rubbleCount > 0 && animPropGpu.rubbleChunk) {
      for (let i = 0; i < rubbleCount && rubbleDrawCount < MAX_RUBBLE_DRAWS; i += 1) {
        const rb = rubbleChunks[i];
        const frac = clamp(rb.life / Math.max(0.01, rb.maxLife), 0, 1);
        const s = rb.size * (0.4 + 0.6 * Math.min(1, frac * 2.5));
        if (s < 0.4) continue;
        const slot = rubbleDrawPool[rubbleDrawCount++];
        mat4TRS(rb.x - halfW, rb.y, rb.z - halfH, rb.rx, rb.ry, rb.rz, s, s * 0.85, s * 1.1, slot.mat);
        parseHexRgb(rb.color, [0.68, 0.62, 0.56], slot.rgb);
      }
    }

    // Cel smoke puffs pool
    let smokeDrawCount = 0;
    const smokeMesh = fxGpu.lowPolySphere || fxGpu.sphere;
    if (smokePuffs && smokePuffCount > 0 && smokeMesh) {
      for (let i = 0; i < smokePuffCount && smokeDrawCount < MAX_SMOKE_DRAWS; i += 1) {
        const sp = smokePuffs[i];
        const frac = clamp(sp.life / Math.max(0.01, sp.maxLife), 0, 1);
        const rad = sp.radius * (0.45 + 0.85 * Math.sin(frac * Math.PI * 0.82));
        if (rad < 0.8) continue;
        const slot = smokeDrawPool[smokeDrawCount++];
        mat4TRS(sp.x - halfW, sp.y, sp.z - halfH, 0, sp.spin, 0, rad, rad, rad, slot.mat);
        parseHexRgb(sp.color, [0.95, 0.62, 0.25], slot.rgb);
        slot.outlined = Boolean(sp.outlined);
        slot.rad = rad;
        slot.flash = sp.flash * frac;
        slot.emissive = Boolean(sp.emissive);
      }
    }

    // =========================================================================
    // PASS 1: Real-Time Directional Shadow Map (1536 / 1024 / 512 per quality)
    // =========================================================================
    if (hasShadowMap && shadowFbo) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo);
      gl.viewport(0, 0, activeShadowSize, activeShadowSize);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.depthFunc(gl.LESS);
      gl.disable(gl.BLEND);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1.8, 3.2);
      gl.clear(gl.DEPTH_BUFFER_BIT);

      gl.useProgram(shadowProg);
      gl.uniformMatrix4fv(loc.shadow.uLightViewProj, false, mLightViewProj);

      if (archGpu) {
        gl.uniformMatrix4fv(loc.shadow.uModel, false, identMat4);
        drawGpuMesh(archGpu);
      }

      for (let i = 0; i < wallDrawCount; i += 1) {
        gl.uniformMatrix4fv(loc.shadow.uModel, false, wallDrawPool[i].mat);
        drawGpuMesh(wallDrawPool[i].gpu);
      }

      for (let i = 0; i < animDrawCount; i += 1) {
        gl.uniformMatrix4fv(loc.shadow.uModel, false, animDrawPool[i].mat);
        drawGpuMesh(animDrawPool[i].gpu);
      }

      for (let i = 0; i < tankDrawCount; i += 1) {
        const td = tankDrawPool[i];
        if (td.isCloaked) continue;
        gl.uniformMatrix4fv(loc.shadow.uModel, false, td.hullMat);
        drawGpuMesh(td.gpuPack.hull);
        if (td.gpuPack.turret) {
          gl.uniformMatrix4fv(loc.shadow.uModel, false, td.turretMat);
          drawGpuMesh(td.gpuPack.turret);
        }
        if (td.hasBarrel) {
          gl.uniformMatrix4fv(loc.shadow.uModel, false, td.barrelMat);
          drawGpuMesh(td.gpuPack.barrel);
        }
      }

      for (let i = 0; i < crateDrawCount; i += 1) {
        gl.uniformMatrix4fv(loc.shadow.uModel, false, crateDrawPool[i].mat);
        drawGpuMesh(crateDrawPool[i].gpu);
      }

      for (let i = 0; i < bulletDrawCount; i += 1) {
        const bd = bulletDrawPool[i];
        gl.uniformMatrix4fv(loc.shadow.uModel, false, bd.mat);
        const m = bd.isBreacher ? fxGpu.breacherShell : bd.isHoming && fxGpu.missile ? fxGpu.missile : fxGpu.sphere;
        drawGpuMesh(m);
      }

      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // =========================================================================
    // PASS 2: 3-to-2 Cel-Shaded Main Pass (Opaque Geometry + Deck)
    // =========================================================================
    gl.viewport(0, 0, pixelW, pixelH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);

    // 2a. Floating contact shadow beneath plinth
    if (fxGpu.quadXZ) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.disable(gl.CULL_FACE);

      gl.useProgram(fxProg);
      mat4TRS(6, -68, 8, 0, 0, 0, mapW + 170, 1, mapH + 170, mModel);
      gl.uniformMatrix4fv(loc.fx.uViewProj, false, viewProj);
      gl.uniformMatrix4fv(loc.fx.uModel, false, mModel);
      gl.uniformMatrix3fv(loc.fx.uNormalMat, false, identNorm3);
      gl.uniform3fv(loc.fx.uCameraPos, eye);
      gl.uniform3fv(loc.fx.uColor, pal.inkColor);
      gl.uniform3fv(loc.fx.uRimColor, pal.inkColor);
      gl.uniform1f(loc.fx.uAlpha, uiTheme === 'light' ? 0.26 : 0.52);
      gl.uniform1f(loc.fx.uMode, 3.0);
      gl.uniform1f(loc.fx.uTimeSec, timeSec);
      gl.uniform2f(loc.fx.uShadowHalfExtents, halfW + 24, halfH + 24);
      drawGpuMesh(fxGpu.quadXZ);

      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    if (hasShadowMap && shadowTex) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, shadowTex);
    }

    // 2b. Procedural Cel-Shaded Top Deck
    if (deckGpu && deckTex) {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.useProgram(deckProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, deckTex);
      gl.uniform1i(loc.deck.uDeckTex, 0);
      gl.uniform1i(loc.deck.uShadowMap, 1);
      gl.uniform1f(loc.deck.uHasShadowMap, hasShadowMap ? 1.0 : 0.0);
      gl.uniform1f(loc.deck.uShadowPcf, qualityPreset.shadowPcf);
      gl.uniform1f(loc.deck.uShadowTexel, 1.0 / activeShadowSize);
      gl.uniformMatrix4fv(loc.deck.uViewProj, false, viewProj);
      gl.uniformMatrix4fv(loc.deck.uModel, false, identMat4);
      gl.uniformMatrix4fv(loc.deck.uLightViewProj, false, mLightViewProj);
      gl.uniform3fv(loc.deck.uShadowTint, tmpShadowTint);
      gl.uniform1f(loc.deck.uLightScale, lightScale);
      gl.uniform1f(loc.deck.uTimeSec, timeSec);

      const sdActive = Boolean(suddenDeath && suddenDeath.isShrinking);
      gl.uniform1f(loc.deck.uSuddenDeathActive, sdActive ? 1.0 : 0.0);
      if (sdActive) {
        gl.uniform4f(
          loc.deck.uSafeRect,
          suddenDeath.minX - halfW,
          suddenDeath.minY - halfH,
          suddenDeath.maxX - halfW,
          suddenDeath.maxY - halfH
        );
      } else {
        gl.uniform4f(loc.deck.uSafeRect, -halfW, -halfH, halfW, halfH);
      }
      drawGpuMesh(deckGpu);
    }

    // 2c. Main Opaque Cel-Shaded Pass
    gl.useProgram(celProg);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.uniformMatrix4fv(loc.cel.uViewProj, false, viewProj);
    gl.uniformMatrix4fv(loc.cel.uLightViewProj, false, mLightViewProj);
    gl.uniform3fv(loc.cel.uCameraPos, eye);
    gl.uniform3fv(loc.cel.uSunDir, sunDir);
    gl.uniform3fv(loc.cel.uShadowTint, tmpShadowTint);
    gl.uniform3fv(loc.cel.uSkyTint, tmpSkyTint);
    gl.uniform3fv(loc.cel.uRimColor, tmpRimColor);
    gl.uniform1f(loc.cel.uLightScale, lightScale);
    gl.uniform1i(loc.cel.uShadowMap, 1);
    gl.uniform1f(loc.cel.uHasShadowMap, hasShadowMap ? 1.0 : 0.0);
    gl.uniform1f(loc.cel.uShadowPcf, qualityPreset.shadowPcf);
    gl.uniform1f(loc.cel.uShadowTexel, 1.0 / activeShadowSize);

    const drawCelObject = (
      gpu,
      modelMat,
      primaryRgb,
      secondaryRgb,
      emissiveRgb,
      flash = 0,
      empTint = 0,
      overheatTint = 0,
      alpha = 1,
      useGroundAo = 1,
      receiveShadow = 1
    ) => {
      if (!gpu) return;
      gl.uniformMatrix4fv(loc.cel.uModel, false, modelMat);
      mat3NormalFromMat4(modelMat, mNormal3);
      gl.uniformMatrix3fv(loc.cel.uNormalMat, false, mNormal3);
      gl.uniform3fv(loc.cel.uPrimaryColor, primaryRgb);
      gl.uniform3fv(loc.cel.uSecondaryColor, secondaryRgb);
      gl.uniform3fv(loc.cel.uEmissiveColor, emissiveRgb);
      gl.uniform1f(loc.cel.uFlashAmount, flash);
      gl.uniform1f(loc.cel.uEmpTint, empTint);
      gl.uniform1f(loc.cel.uOverheatTint, overheatTint);
      gl.uniform1f(loc.cel.uAlpha, alpha);
      gl.uniform1f(loc.cel.uUseGroundAo, useGroundAo);
      gl.uniform1f(loc.cel.uReceiveShadow, receiveShadow);
      drawGpuMesh(gpu);
    };

    if (plinthGpu) drawCelObject(plinthGpu, identMat4, white3, white3, zero3, 0, 0, 0, 1, 0, 0);
    if (archGpu) drawCelObject(archGpu, identMat4, white3, white3, zero3, 0, 0, 0, 1, 1, 1);

    // Destructible cover barricades (individually drawn — zero static VBO rebuilds!)
    for (let i = 0; i < wallDrawCount; i += 1) {
      const wd = wallDrawPool[i];
      drawCelObject(wd.gpu, wd.mat, wd.primaryRgb, white3, zero3, 0, 0, 0, 1, 1, 1);
    }

    // Living diorama animated props (radars, turbines, swaying trees/bushes tinted by theme foliage)
    for (let i = 0; i < animDrawCount; i += 1) {
      const ad = animDrawPool[i];
      drawCelObject(ad.gpu, ad.mat, ad.color, white3, zero3, 0, 0, 0, 1, 0, 1);
    }

    // Opaque non-cloaked 3D tanks
    for (let i = 0; i < tankDrawCount; i += 1) {
      const td = tankDrawPool[i];
      if (td.isCloaked) continue;
      drawCelObject(
        td.gpuPack.hull, td.hullMat, td.primaryRgb, td.secondaryRgb, zero3,
        td.flash, td.empTint, td.overheatTint, 1, 1, 1
      );
      if (td.gpuPack.turret) {
        drawCelObject(
          td.gpuPack.turret, td.turretMat, td.primaryRgb, td.secondaryRgb, zero3,
          td.flash, td.empTint, td.overheatTint, 1, 0, 1
        );
      }
      if (td.hasBarrel) {
        drawCelObject(
          td.gpuPack.barrel, td.barrelMat, td.primaryRgb, td.secondaryRgb, zero3,
          td.flash, td.empTint, td.overheatTint, 1, 0, 1
        );
      }
    }

    // Floating 3D Power-Up Crates (all 10 types)
    for (let i = 0; i < crateDrawCount; i += 1) {
      const cd = crateDrawPool[i];
      drawCelObject(
        cd.gpu, cd.mat, cd.cInfo.primary, cd.cInfo.accent, zero3,
        0.06 + 0.06 * Math.sin(timeSec * 6 + i), 0, 0, 1, 0, 0
      );
    }

    // 3D Bullets, Homing Missiles & Breacher Shells
    tmpRgb2[0] = 0.95; tmpRgb2[1] = 1.0; tmpRgb2[2] = 0.78;
    for (let i = 0; i < bulletDrawCount; i += 1) {
      const bd = bulletDrawPool[i];
      const mesh = bd.isBreacher ? fxGpu.breacherShell : bd.isHoming && fxGpu.missile ? fxGpu.missile : fxGpu.sphere;
      drawCelObject(mesh, bd.mat, bd.rgb, tmpRgb2, zero3, bd.isBreacher ? 0.35 : 0.22, 0, 0, 1, 0, 0);
    }

    // Tumbling 3D Cel-Shaded Rubble Chunks
    for (let i = 0; i < rubbleDrawCount; i += 1) {
      const rb = rubbleDrawPool[i];
      drawCelObject(animPropGpu.rubbleChunk, rb.mat, rb.rgb, rb.rgb, zero3, 0, 0, 0, 1, 1, 0);
    }

    // Anime Cel Smoke Puffs
    for (let i = 0; i < smokeDrawCount; i += 1) {
      const sp = smokeDrawPool[i];
      drawCelObject(smokeMesh, sp.mat, sp.rgb, sp.rgb, sp.emissive ? sp.rgb : zero3, sp.flash, 0, 0, 1, 0, 0);
    }

    // =========================================================================
    // PASS 3: Crisp Ink Contours (Inverted-Hull Backface Extrusion)
    // =========================================================================
    if (qualityPreset.outlines) {
      gl.useProgram(outlineProg);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.FRONT);
      gl.disable(gl.BLEND);
      gl.depthMask(true);

      gl.uniformMatrix4fv(loc.outline.uViewProj, false, viewProj);
      gl.uniformMatrix4fv(loc.outline.uProj, false, proj);
      gl.uniform2f(loc.outline.uViewport, pixelW, pixelH);
      gl.uniform3fv(loc.outline.uInkColor, pal.inkColor);
      gl.uniform1f(loc.outline.uAlpha, 1.0);

      const drawOutline = (gpu, modelMat, logicalPx) => {
        if (!gpu) return;
        gl.uniformMatrix4fv(loc.outline.uModel, false, modelMat);
        mat3NormalFromMat4(modelMat, mNormal3);
        gl.uniformMatrix3fv(loc.outline.uNormalMat, false, mNormal3);
        gl.uniform1f(loc.outline.uOutlinePx, logicalPx * cachedDpr);
        drawGpuMesh(gpu);
      };

      if (plinthGpu) drawOutline(plinthGpu, identMat4, 2.0);
      if (archGpu) drawOutline(archGpu, identMat4, 1.75);

      for (let i = 0; i < wallDrawCount; i += 1) {
        drawOutline(wallDrawPool[i].gpu, wallDrawPool[i].mat, 1.75);
      }
      for (let i = 0; i < animDrawCount; i += 1) {
        drawOutline(animDrawPool[i].gpu, animDrawPool[i].mat, 1.55);
      }

      for (let i = 0; i < tankDrawCount; i += 1) {
        const td = tankDrawPool[i];
        if (td.isCloaked) continue;
        const px = td.alive ? 1.95 : 1.5;
        drawOutline(td.gpuPack.hull, td.hullMat, px);
        if (td.gpuPack.turret) drawOutline(td.gpuPack.turret, td.turretMat, px * 0.92);
        if (td.hasBarrel) drawOutline(td.gpuPack.barrel, td.barrelMat, px * 0.8);
      }

      for (let i = 0; i < crateDrawCount; i += 1) {
        drawOutline(crateDrawPool[i].gpu, crateDrawPool[i].mat, 1.7);
      }
      for (let i = 0; i < bulletDrawCount; i += 1) {
        const bd = bulletDrawPool[i];
        const m = bd.isBreacher ? fxGpu.breacherShell : bd.isHoming && fxGpu.missile ? fxGpu.missile : fxGpu.sphere;
        drawOutline(m, bd.mat, bd.isBreacher ? 1.85 : 1.55);
      }
      for (let i = 0; i < rubbleDrawCount; i += 1) {
        drawOutline(animPropGpu.rubbleChunk, rubbleDrawPool[i].mat, 1.45);
      }
      for (let i = 0; i < smokeDrawCount; i += 1) {
        if (smokeDrawPool[i].outlined) {
          drawOutline(smokeMesh, smokeDrawPool[i].mat, 1.6);
        }
      }
    }

    // =========================================================================
    // PASS 4: 3D Stylized Combat FX, Cloaked Holograms & 5-State Weather
    // =========================================================================
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);

    gl.useProgram(fxProg);
    gl.uniformMatrix4fv(loc.fx.uViewProj, false, viewProj);
    gl.uniform3fv(loc.fx.uCameraPos, eye);
    gl.uniform1f(loc.fx.uTimeSec, timeSec);

    const drawFxSolid = (gpu, modelMat, rgb, alpha, mode = 0.0, rimRgb = rgb) => {
      if (!gpu || alpha <= 0.01) return;
      gl.uniformMatrix4fv(loc.fx.uModel, false, modelMat);
      mat3NormalFromMat4(modelMat, mNormal3);
      gl.uniformMatrix3fv(loc.fx.uNormalMat, false, mNormal3);
      gl.uniform3fv(loc.fx.uColor, rgb);
      gl.uniform3fv(loc.fx.uRimColor, rimRgb);
      gl.uniform1f(loc.fx.uAlpha, alpha);
      gl.uniform1f(loc.fx.uMode, mode);
      drawGpuMesh(gpu);
    };

    // 4a. Scorch & rubble decals on deck
    if (scorchMarks && scorchCount > 0 && fxGpu.disc) {
      for (let i = 0; i < scorchCount; i += 1) {
        const sc = scorchMarks[i];
        mat4TRS(sc.x - halfW, 0.28, sc.y - halfH, 0, sc.angle, 0, sc.radius, 1, sc.radius, mModel);
        drawFxSolid(fxGpu.disc, mModel, pal.inkColor, sc.alpha * 0.42, 0.0);
      }
    }

    // 4a.2 Ambient water basin ripples + tank water splashes + rain deck splashes
    if (fxGpu.thinRing) {
      tmpRgb[0] = 0.86; tmpRgb[1] = 0.98; tmpRgb[2] = 1.0;
      const basins = cachedAnimatedProps.fountains.length > 0 ? cachedAnimatedProps.fountains : cachedWaterBasins;
      for (let i = 0; i < basins.length; i += 1) {
        const fb = basins[i];
        const cycle = (timeSec * 0.55 + i * 0.37) % 1;
        const r = Math.max(6, (fb.radius || 26) * (0.25 + cycle * 0.72));
        const a = Math.sin(cycle * Math.PI) * 0.45;
        mat4TRS(fb.x, 0.48, fb.z, 0, timeSec * 0.4, 0, r, 1, r, mModel);
        drawFxSolid(fxGpu.thinRing, mModel, tmpRgb, a, 0.0);
      }

      if (waterSplashes && waterSplashCount > 0) {
        for (let i = 0; i < waterSplashCount; i += 1) {
          const ws = waterSplashes[i];
          mat4TRS(ws.x - halfW, 0.58, ws.y - halfH, 0, 0, 0, ws.r, 1, ws.r, mModel);
          drawFxSolid(fxGpu.thinRing, mModel, tmpRgb, clamp(ws.alpha, 0, 0.85), 0.0);
        }
      }

      if (rainSplashCount > 0) {
        if (uiTheme === 'light') {
          tmpRgb[0] = 0.28; tmpRgb[1] = 0.64; tmpRgb[2] = 0.96;
        } else {
          tmpRgb[0] = 0.84; tmpRgb[1] = 0.96; tmpRgb[2] = 1.0;
        }
        for (let i = 0; i < rainSplashCount; i += 1) {
          const rs = rainSplashes[i];
          mat4TRS(rs.x, 0.48, rs.z, 0, 0, 0, rs.r, 1, rs.r, mModel);
          drawFxSolid(fxGpu.thinRing, mModel, tmpRgb, clamp(rs.alpha, 0, 0.88), 0.0);
        }
      }
    }

    // 4b. Dynamic Ribbon Batch (treads, bullet trails, EMP arcs, stun electric arcs)
    dynVertCount = 0;

    if (treads && treadCount > 0) {
      for (let i = 0; i < treadCount; i += 1) {
        const tr = treads[i];
        pushDynTreadPair(
          tr.x - halfW, tr.y - halfH, tr.angle,
          pal.inkColor[0], pal.inkColor[1], pal.inkColor[2],
          clamp(tr.alpha * 0.55, 0, 0.35)
        );
      }
    }

    if (bulletTrails && bulletDrawCount > 0) {
      for (let i = 0; i < bulletDrawCount; i += 1) {
        const bd = bulletDrawPool[i];
        const ring = bulletTrails.get(bd.b.id);
        if (!ring || ring.len < 2) continue;
        const cap = ring.xs.length;
        const startIdx = (ring.head - ring.len + cap) % cap;
        const yElev = bd.isBreacher ? 14.2 : bd.isHoming ? 14.0 : 13.5;
        const baseW = bd.isBreacher ? 4.8 : bd.isHoming ? 3.8 : Math.max(2.0, bd.rad * 0.72);
        for (let ti = 1; ti < ring.len; ti += 1) {
          const i0 = (startIdx + ti - 1) % cap;
          const i1 = (startIdx + ti) % cap;
          const t0 = (ti - 1) / ring.len;
          const t1 = ti / ring.len;
          pushDynRibbonSegment(
            ring.xs[i0] - halfW, yElev, ring.ys[i0] - halfH,
            ring.xs[i1] - halfW, yElev, ring.ys[i1] - halfH,
            baseW * t1,
            bd.rgb[0], bd.rgb[1], bd.rgb[2],
            t0 * 0.55, t1 * 0.78
          );
        }
      }
    }

    if (Array.isArray(empPulses)) {
      const jitterBucket = Math.floor(timeSec * 22);
      for (let i = 0; i < empPulses.length; i += 1) {
        const ep = empPulses[i];
        if (!ep || !Number.isFinite(ep.x) || !Number.isFinite(ep.y)) continue;
        const maxTtl = Math.max(1, Number(ep.maxTtlTicks) || 22);
        const ttl = clamp(Number(ep.ttlTicks ?? 0), 0, maxTtl);
        const progress = Math.max(0.08, 1 - ttl / maxTtl);
        const fade = clamp(1 - progress * 0.82, 0.12, 1);
        const r = Math.max(16, Number(ep.radius) || 165) * progress;
        const cx = ep.x - halfW;
        const cz = ep.y - halfH;

        for (let a = 0; a < 8; a += 1) {
          const baseAng = (a * TWO_PI) / 8 + progress * 1.6;
          let px = cx + Math.cos(baseAng) * r;
          let py = 10;
          let pz = cz + Math.sin(baseAng) * r;
          for (let s = 1; s <= 5; s += 1) {
            const ang = baseAng + (s / 5) * 0.48;
            const jag = s === 5 ? 0 : Math.sin((a * 11 + s * 7 + jitterBucket * 5) * 1.9) * 8.5 * fade;
            const nx = cx + Math.cos(ang) * (r + jag);
            const ny = 10 + Math.cos((a * 5 + s * 9 + jitterBucket) * 1.7) * 5.5 * fade;
            const nz = cz + Math.sin(ang) * (r + jag);
            pushDynRibbonSegment(px, py, pz, nx, ny, nz, 1.8 * fade, 0.75, 0.98, 1.0, fade * 0.9, fade * 0.9);
            px = nx; py = ny; pz = nz;
          }
        }
      }
    }

    // Crackling electric static arcs around EMP-disabled & lightning-stunned tanks
    for (let i = 0; i < tankDrawCount; i += 1) {
      const td = tankDrawPool[i];
      if (td.empTint <= 0.05 && !td.isStunned) continue;
      const jb = Math.floor(timeSec * 26) + i * 7;
      const arcR = td.isStunned ? 0.98 : 0.35;
      const arcG = td.isStunned ? 0.94 : 0.96;
      const arcB = td.isStunned ? 0.32 : 1.0;
      const count = td.isStunned ? 6 : 4;
      for (let k = 0; k < count; k += 1) {
        const a0 = (k * TWO_PI) / count + timeSec * 5.2 + i;
        const a1 = a0 + 0.95;
        const r0 = 15 + Math.sin(jb + k * 3) * 3.5;
        const r1 = 16 + Math.cos(jb * 1.3 + k) * 3.5;
        pushDynRibbonSegment(
          td.wx + Math.cos(a0) * r0, 10 + (k % 2) * 6, td.wz + Math.sin(a0) * r0,
          td.wx + Math.cos(a1) * r1, 15 + ((k + 1) % 2) * 5, td.wz + Math.sin(a1) * r1,
          td.isStunned ? 1.8 : 1.4, arcR, arcG, arcB, 0.92, 0.92
        );
      }
    }

    flushDynBatch(viewProj);

    // 4c. Holographic Cloaked Tanks (Mode 5 — translucent shimmering stealth silhouette!)
    tmpRgb[0] = 0.38; tmpRgb[1] = 0.44; tmpRgb[2] = 0.96;
    tmpRgb2[0] = 0.45; tmpRgb2[1] = 0.96; tmpRgb2[2] = 1.0;
    for (let i = 0; i < tankDrawCount; i += 1) {
      const td = tankDrawPool[i];
      if (!td.isCloaked) continue;
      drawFxSolid(td.gpuPack.hull, td.hullMat, tmpRgb, 0.68, 5.0, tmpRgb2);
      if (td.gpuPack.turret) drawFxSolid(td.gpuPack.turret, td.turretMat, tmpRgb, 0.68, 5.0, tmpRgb2);
      if (td.hasBarrel) drawFxSolid(td.gpuPack.barrel, td.barrelMat, tmpRgb, 0.68, 5.0, tmpRgb2);
    }

    // 4d. Tank Rings (Faction Halo, Ammo Boost Gold Ring, Overdrive Aura + Thrusters, Shield Dome)
    for (let i = 0; i < tankDrawCount; i += 1) {
      const td = tankDrawPool[i];
      if (!td.alive) continue;

      if (td.teamHex && fxGpu.thinRing) {
        parseHexRgb(td.teamHex, [0.22, 0.74, 0.97], tmpRgb);
        mat4TRS(td.wx, 0.55, td.wz, 0, timeSec * 0.6, 0, 19.5, 1, 19.5, mModel);
        drawFxSolid(fxGpu.thinRing, mModel, tmpRgb, td.isCloaked ? 0.32 : 0.86, 0.0);
      }

      if (td.isAmmoBoost && fxGpu.thinRing) {
        tmpRgb[0] = 0.98; tmpRgb[1] = 0.82; tmpRgb[2] = 0.22;
        const p = 1 + 0.06 * Math.sin(timeSec * 10 + i);
        mat4TRS(td.wx, 0.64, td.wz, 0, timeSec * 2.8, 0, 20.8 * p, 1, 20.8 * p, mModel);
        drawFxSolid(fxGpu.thinRing, mModel, tmpRgb, 0.72, 0.0);
      }

      if (td.isOverdrive) {
        const odPulse = 1 + 0.09 * Math.sin(timeSec * 14 + i);
        if (fxGpu.thinRing) {
          tmpRgb[0] = 1.0; tmpRgb[1] = 0.78; tmpRgb[2] = 0.16;
          mat4TRS(td.wx, 0.72, td.wz, 0, -timeSec * 3.8, 0, 22.5 * odPulse, 1, 22.5 * odPulse, mModel);
          drawFxSolid(fxGpu.thinRing, mModel, tmpRgb, 0.9, 0.0);
        }
        if (fxGpu.flameConeNegX) {
          const ca = Math.cos(td.simAngle);
          const sa = Math.sin(td.simAngle);
          const px = -sa;
          const pz = ca;
          tmpRgb[0] = 1.0; tmpRgb[1] = 0.56; tmpRgb[2] = 0.14;
          tmpRgb2[0] = 1.0; tmpRgb2[1] = 0.97; tmpRgb2[2] = 0.72;
          for (let k = -1; k <= 1; k += 2) {
            const len = 11 + 5.5 * Math.sin(timeSec * 34 + k * 2.1 + i);
            const fxX = td.wx - ca * 13.5 + px * (k * 5.5);
            const fxZ = td.wz - sa * 13.5 + pz * (k * 5.5);
            mat4TRS(fxX, 8.5 + td.hoverBob, fxZ, 0, -td.simAngle, 0, len, 3.0, 3.0, mModel);
            drawFxSolid(fxGpu.flameConeNegX, mModel, tmpRgb, 0.88, 0.0);
            mat4TRS(fxX, 8.5 + td.hoverBob, fxZ, 0, -td.simAngle, 0, len * 0.62, 1.7, 1.7, mModel);
            drawFxSolid(fxGpu.flameConeNegX, mModel, tmpRgb2, 0.96, 0.0);
          }
        }
      }

      if (td.hasShield && fxGpu.shieldDome) {
        const sPulse = 1 + 0.03 * Math.sin(timeSec * 6.5 + i);
        tmpRgb[0] = 0.18; tmpRgb[1] = 0.74; tmpRgb[2] = 0.98;
        tmpRgb2[0] = 0.85; tmpRgb2[1] = 0.98; tmpRgb2[2] = 1.0;
        mat4TRS(td.wx, 0.6 + td.hoverBob, td.wz, 0, timeSec * 0.75 + i, 0, 22.5 * sPulse, 23.0 * sPulse, 22.5 * sPulse, mModel);
        drawFxSolid(fxGpu.shieldDome, mModel, tmpRgb, td.isCloaked ? 0.36 : 0.88, 1.0, tmpRgb2);
      }
    }

    // 4e. Crate Glowing Ground Rings
    for (let i = 0; i < crateDrawCount; i += 1) {
      const cd = crateDrawPool[i];
      if (!fxGpu.thinRing) continue;
      const pulse = 1 + 0.1 * Math.sin(timeSec * 4.5 + i);
      mat4TRS(cd.wx, 0.55, cd.wz, 0, timeSec * 1.4, 0, 14.5 * pulse, 1, 14.5 * pulse, mModel);
      drawFxSolid(fxGpu.thinRing, mModel, cd.cInfo.primary, 0.78, 0.0);
    }

    // 4f. SHOCKWAVE Expanding Cobalt Repulsion Domes
    if (shockwaveDomes && shockwaveDomeCount > 0 && fxGpu.shockwaveDome) {
      tmpRgb[0] = 0.18; tmpRgb[1] = 0.58; tmpRgb[2] = 1.0;
      tmpRgb2[0] = 0.86; tmpRgb2[1] = 0.98; tmpRgb2[2] = 1.0;
      for (let i = 0; i < shockwaveDomeCount; i += 1) {
        const sd = shockwaveDomes[i];
        const frac = clamp(1 - sd.life / Math.max(0.01, sd.maxLife), 0, 1);
        const r = sd.maxR * (0.15 + 0.85 * Math.pow(frac, 0.65));
        const a = clamp(1 - frac * 0.95, 0, 1);
        mat4TRS(sd.x - halfW, 0.5, sd.y - halfH, 0, timeSec * 2.4, 0, r, r * 0.52, r, mModel);
        drawFxSolid(fxGpu.shockwaveDome, mModel, tmpRgb, a * 0.92, 1.0, tmpRgb2);
      }
    }

    // 4g. EMP Expanding 3D Shockwave Rings
    if (Array.isArray(empPulses) && fxGpu.thinRing) {
      tmpRgb[0] = 0.16; tmpRgb[1] = 0.85; tmpRgb[2] = 0.96;
      tmpRgb2[0] = 0.78; tmpRgb2[1] = 0.98; tmpRgb2[2] = 1.0;
      for (let i = 0; i < empPulses.length; i += 1) {
        const ep = empPulses[i];
        if (!ep || !Number.isFinite(ep.x) || !Number.isFinite(ep.y)) continue;
        const maxTtl = Math.max(1, Number(ep.maxTtlTicks) || 22);
        const ttl = clamp(Number(ep.ttlTicks ?? 0), 0, maxTtl);
        const progress = Math.max(0.06, 1 - ttl / maxTtl);
        const fade = clamp(1 - progress * 0.84, 0.1, 1);
        const r = Math.max(16, Number(ep.radius) || 165) * progress;
        const cx = ep.x - halfW;
        const cz = ep.y - halfH;

        mat4TRS(cx, 8.5, cz, 0, timeSec * 2.5, 0, r, 1, r, mModel);
        drawFxSolid(fxGpu.thinRing, mModel, tmpRgb, fade * 0.86, 0.0);
        mat4TRS(cx, 2.0, cz, 0, -timeSec * 2.0, 0, r * 0.78, 1, r * 0.78, mModel);
        drawFxSolid(fxGpu.thinRing, mModel, tmpRgb2, fade * 0.65, 0.0);
      }
    }

    // 4h. Armed LASER Subtle Sightline + 3-Bounce Lock-On Warnings + Blazing Laser Beams
    if (Array.isArray(laserSightlines) && fxGpu.beamCylX) {
      tmpRgb[0] = 0.94; tmpRgb[1] = 0.62; tmpRgb[2] = 1.0;
      tmpRgb2[0] = 0.98; tmpRgb2[1] = 0.85; tmpRgb2[2] = 1.0;
      for (let i = 0; i < laserSightlines.length; i += 1) {
        const pts = laserSightlines[i];
        if (!pts || pts.length < 2) continue;
        for (let pi = 0; pi < pts.length - 1; pi += 1) {
          if (setBeamModelMatrix(pts[pi].x - halfW, 14.5, pts[pi].y - halfH, pts[pi + 1].x - halfW, 14.5, pts[pi + 1].y - halfH, 0.95)) {
            drawFxSolid(fxGpu.beamCylX, mModel, tmpRgb, 0.42, 0.0);
          }
        }
        if (fxGpu.diamond) {
          for (let pi = 1; pi < pts.length - 1; pi += 1) {
            mat4TRS(pts[pi].x - halfW, 14.5, pts[pi].y - halfH, 0, timeSec * 4.0 + pi, 0, 3.6, 4.8, 3.6, mModel);
            drawFxSolid(fxGpu.diamond, mModel, tmpRgb2, 0.78, 0.0);
          }
        }
      }
    }

    if (Array.isArray(laserWarnings) && fxGpu.beamCylX) {
      for (let i = 0; i < laserWarnings.length; i += 1) {
        const warn = laserWarnings[i];
        if (!warn || !Array.isArray(warn.points) || warn.points.length < 2) continue;
        const total = Math.max(1, Number(warn.totalChargeTicks) || 15);
        const rem = Math.max(0, Number(warn.ticksRemaining ?? total));
        const progress = clamp(1 - rem / total, 0, 1);
        const pulse = 0.5 + 0.5 * Math.sin(timeSec * (26 + progress * 44));
        const pts = warn.points;

        for (let pi = 0; pi < pts.length - 1; pi += 1) {
          const ax = pts[pi].x - halfW;
          const az = pts[pi].y - halfH;
          const bx = pts[pi + 1].x - halfW;
          const bz = pts[pi + 1].y - halfH;
          tmpRgb[0] = 0.96; tmpRgb[1] = 0.22; tmpRgb[2] = 0.36;
          if (setBeamModelMatrix(ax, 15.0, az, bx, 15.0, bz, 2.2 + 3.2 * progress)) {
            drawFxSolid(fxGpu.beamCylX, mModel, tmpRgb, 0.24 + 0.24 * progress + 0.1 * pulse, 0.0);
          }
          tmpRgb[0] = 1.0; tmpRgb[1] = 0.38; tmpRgb[2] = 0.52;
          if (setBeamModelMatrix(ax, 15.0, az, bx, 15.0, bz, 1.0 + 1.3 * progress)) {
            drawFxSolid(fxGpu.beamCylX, mModel, tmpRgb, 0.72 + 0.25 * pulse, 0.0);
          }
          if (progress > 0.6) {
            const hot = clamp((progress - 0.6) / 0.4, 0, 1);
            tmpRgb[0] = 1.0; tmpRgb[1] = 0.96; tmpRgb[2] = 0.97;
            if (setBeamModelMatrix(ax, 15.0, az, bx, 15.0, bz, 0.6 + 0.8 * hot)) {
              drawFxSolid(fxGpu.beamCylX, mModel, tmpRgb, 0.92 * hot, 0.0);
            }
          }
        }
        if (fxGpu.thinRing) {
          tmpRgb[0] = 1.0; tmpRgb[1] = 0.35; tmpRgb[2] = 0.48;
          const ringR = Math.max(4.0, 18.0 - 13.5 * progress);
          mat4TRS(pts[0].x - halfW, 15.0, pts[0].y - halfH, 0, timeSec * 8, 0, ringR, 1, ringR, mModel);
          drawFxSolid(fxGpu.thinRing, mModel, tmpRgb, 0.88, 0.0);
        }
        if (fxGpu.diamond) {
          for (let pi = 1; pi < pts.length; pi += 1) {
            const isEnd = pi === pts.length - 1;
            const s = (isEnd ? 5.2 : 4.2) + 3.4 * progress;
            tmpRgb[0] = 1.0; tmpRgb[1] = isEnd ? 0.92 : 0.32; tmpRgb[2] = isEnd ? 0.94 : 0.46;
            mat4TRS(pts[pi].x - halfW, 15.0, pts[pi].y - halfH, 0, timeSec * 6.5 + pi * 1.1, 0, s, s * 1.4, s, mModel);
            drawFxSolid(fxGpu.diamond, mModel, tmpRgb, 0.95, 0.0);
          }
        }
      }
    }

    if (Array.isArray(laserBeams) && fxGpu.beamCylX) {
      for (let i = 0; i < laserBeams.length; i += 1) {
        const beam = laserBeams[i];
        if (!beam || !Array.isArray(beam.points) || beam.points.length < 2) continue;
        const maxTtl = Math.max(1, Number(beam.maxTtlTicks) || 28);
        const ttl = Math.max(0, Number(beam.ttlTicks ?? maxTtl));
        const fade = clamp(ttl / maxTtl, 0, 1);
        if (fade <= 0.01) continue;

        parseHexRgb(beam.color, [0.91, 0.47, 0.98], tmpRgb);
        const pts = beam.points;
        for (let pi = 0; pi < pts.length - 1; pi += 1) {
          const ax = pts[pi].x - halfW;
          const az = pts[pi].y - halfH;
          const bx = pts[pi + 1].x - halfW;
          const bz = pts[pi + 1].y - halfH;

          if (setBeamModelMatrix(ax, 15.0, az, bx, 15.0, bz, 6.2 * fade + 1.2)) {
            drawFxSolid(fxGpu.beamCylX, mModel, tmpRgb, 0.36 * fade, 0.0);
          }
          if (setBeamModelMatrix(ax, 15.0, az, bx, 15.0, bz, 3.0 * fade + 0.7)) {
            drawFxSolid(fxGpu.beamCylX, mModel, tmpRgb, 0.92 * fade, 0.0);
          }
          if (setBeamModelMatrix(ax, 15.0, az, bx, 15.0, bz, 1.35 * fade + 0.35)) {
            drawFxSolid(fxGpu.beamCylX, mModel, white3, clamp(Math.pow(fade, 0.6), 0, 1), 0.0);
          }
        }
        if (fxGpu.diamond) {
          for (let pi = 0; pi < pts.length; pi += 1) {
            const isEnd = pi === pts.length - 1;
            const s = (isEnd ? 9.5 : pi === 0 ? 6.0 : 7.5) * (0.4 + 0.7 * fade);
            mat4TRS(pts[pi].x - halfW, 15.0, pts[pi].y - halfH, 0, timeSec * 10 + pi, 0, s, s * 1.45, s, mModel);
            drawFxSolid(fxGpu.diamond, mModel, tmpRgb, 0.72 * fade, 0.0);
            mat4TRS(pts[pi].x - halfW, 15.0, pts[pi].y - halfH, 0, -timeSec * 12 + pi, 0, s * 0.56, s * 0.9, s * 0.56, mModel);
            drawFxSolid(fxGpu.diamond, mModel, white3, fade, 0.0);
          }
        }
      }
    }

    // 4i. Shockwaves, Flashes, Sparks
    if (shockwaves && shockwaveCount > 0 && fxGpu.thinRing) {
      for (let i = 0; i < shockwaveCount; i += 1) {
        const sw = shockwaves[i];
        if (sw.alpha <= 0.02) continue;
        parseHexRgb(sw.color, [0.98, 0.57, 0.24], tmpRgb);
        mat4TRS(sw.x - halfW, 1.1, sw.y - halfH, 0, 0, 0, sw.r, 1, sw.r, mModel);
        drawFxSolid(fxGpu.thinRing, mModel, tmpRgb, clamp(sw.alpha, 0, 1), 0.0);
      }
    }

    if (flashes && flashCount > 0 && fxGpu.sphere) {
      for (let i = 0; i < flashCount; i += 1) {
        const fl = flashes[i];
        const a = clamp(fl.life / Math.max(0.01, fl.maxLife), 0, 1);
        if (a <= 0.02) continue;
        parseHexRgb(fl.color, [1.0, 0.92, 0.45], tmpRgb);
        const r = fl.r * (0.45 + 0.75 * (1 - a));
        mat4TRS(fl.x - halfW, 13.5, fl.y - halfH, 0, 0, 0, r, r, r, mModel);
        drawFxSolid(fxGpu.sphere, mModel, tmpRgb, a * 0.62, 0.0);
        mat4TRS(fl.x - halfW, 13.5, fl.y - halfH, 0, 0, 0, r * 0.52, r * 0.52, r * 0.52, mModel);
        drawFxSolid(fxGpu.sphere, mModel, white3, a * 0.92, 0.0);
      }
    }

    if (particles && particleCount > 0 && fxGpu.diamond) {
      for (let i = 0; i < particleCount; i += 1) {
        const p = particles[i];
        const a = clamp(p.life / Math.max(0.01, p.maxLife), 0, 1);
        if (a <= 0.03) continue;
        parseHexRgb(p.color, [1.0, 0.85, 0.35], tmpRgb);
        const s = Math.max(1.2, p.size * (0.6 + 0.5 * a));
        mat4TRS(p.x - halfW, Math.max(2, p.z ?? 12), p.y - halfH, a * 3, p.vx * 0.04, 0, s, s * 1.25, s, mModel);
        drawFxSolid(fxGpu.diamond, mModel, tmpRgb, a * 0.95, 0.0);
      }
    }

    // 4j. Rain Lightning Telegraphed Warnings & Blazing 3D Lightning Bolts
    const lWarns = Array.isArray(weather?.lightningWarnings) ? weather.lightningWarnings : [];
    if (lWarns.length > 0 && fxGpu.thinRing) {
      for (let i = 0; i < lWarns.length; i += 1) {
        const lw = lWarns[i];
        if (!lw || !Number.isFinite(lw.x) || !Number.isFinite(lw.y)) continue;
        const total = Math.max(1, Number(lw.totalTicks) || 24);
        const rem = Math.max(0, Number(lw.ticksRemaining ?? total));
        const prog = clamp(1 - rem / total, 0, 1);
        const pulse = 0.5 + 0.5 * Math.sin(timeSec * (24 + prog * 36));
        const wx = lw.x - halfW;
        const wz = lw.y - halfH;
        const r = Math.max(14, Number(lw.radius) || 36);

        // Outer electric yellow-cyan danger ring
        tmpRgb[0] = 0.99; tmpRgb[1] = 0.92; tmpRgb[2] = 0.28;
        mat4TRS(wx, 0.85, wz, 0, timeSec * 4.5, 0, r, 1, r, mModel);
        drawFxSolid(fxGpu.thinRing, mModel, tmpRgb, 0.72 + 0.25 * pulse, 0.0);

        // Converging cyan inner lock ring
        tmpRgb[0] = 0.35; tmpRgb[1] = 0.95; tmpRgb[2] = 1.0;
        const innerR = Math.max(3.5, r * (1 - prog * 0.85));
        mat4TRS(wx, 1.0, wz, 0, -timeSec * 6.0, 0, innerR, 1, innerR, mModel);
        drawFxSolid(fxGpu.thinRing, mModel, tmpRgb, 0.85, 0.0);

        // Vertical lock-on ionization pillar in final half of countdown
        if (prog > 0.35 && fxGpu.beamCylX) {
          const colA = (prog - 0.35) / 0.65;
          if (setBeamModelMatrix(wx, 1.0, wz, wx, 175.0, wz, 1.6 + 2.4 * colA)) {
            drawFxSolid(fxGpu.beamCylX, mModel, tmpRgb, colA * 0.42, 0.0);
          }
        }
      }
    }

    if (lightningBolts && lightningBoltCount > 0 && fxGpu.lightningBolt) {
      for (let i = 0; i < lightningBoltCount; i += 1) {
        const lb = lightningBolts[i];
        const fade = clamp(lb.life / Math.max(0.01, lb.maxLife), 0, 1);
        if (fade <= 0.02) continue;
        const wx = lb.x - halfW;
        const wz = lb.y - halfH;
        // Electric cyan-yellow outer glow bolt
        tmpRgb[0] = 0.48; tmpRgb[1] = 0.92; tmpRgb[2] = 1.0;
        mat4TRS(wx, 0, wz, 0, lb.yaw, 0, 1.24, 1.0, 1.24, mModel);
        drawFxSolid(fxGpu.lightningBolt, mModel, tmpRgb, fade * 0.72, 0.0);
        // Blinding white-hot core bolt
        mat4TRS(wx, 0, wz, 0, lb.yaw, 0, 1.0, 1.0, 1.0, mModel);
        drawFxSolid(fxGpu.lightningBolt, mModel, white3, fade, 0.0);
      }
    }

    // 4k. 5-State 3D Weather Particles (high-contrast cel visibility on both light & dark themes)
    if (wType !== 'clear') {
      const cap = Math.min(MAX_WEATHER_PARTICLES, qualityPreset.weatherCap);
      const isLightUi = uiTheme === 'light';
      if (wType === 'rain' && fxGpu.rainDrop) {
        if (isLightUi) {
          tmpRgb[0] = 0.24; tmpRgb[1] = 0.56; tmpRgb[2] = 0.94;
        } else {
          tmpRgb[0] = 0.66; tmpRgb[1] = 0.88; tmpRgb[2] = 1.0;
        }
        const rainAlpha = isLightUi ? 0.82 : 0.78;
        const tiltZ = -0.15 - clamp(windX * 0.08, -0.18, 0.18);
        const tiltX = clamp(windZ * 0.08, -0.18, 0.18);
        for (let i = 0; i < cap; i += 1) {
          const p = weatherParticles[i];
          mat4TRS(p.x, p.y, p.z, tiltX, 0, tiltZ, 14.5, 38.0 * p.scale, 14.5, mModel);
          drawFxSolid(fxGpu.rainDrop, mModel, tmpRgb, rainAlpha, 0.0);
        }
      } else if (wType === 'snow' && fxGpu.snowflake) {
        tmpRgb[0] = 0.97; tmpRgb[1] = 0.99; tmpRgb[2] = 1.0;
        tmpRgb2[0] = 0.38; tmpRgb2[1] = 0.58; tmpRgb2[2] = 0.86;
        for (let i = 0; i < cap; i += 1) {
          const p = weatherParticles[i];
          const s = 5.2 * p.scale;
          const rx = timeSec * 1.4 + p.phase;
          const ry = timeSec * 1.8 + p.phase;
          if (isLightUi) {
            // Subtle cool alpine-blue cel outline rim so snowflakes pop cleanly against light backdrops
            mat4TRS(p.x, p.y - 0.8, p.z, rx, ry, 0, s * 1.28, s * 2.1, s * 1.28, mModel);
            drawFxSolid(fxGpu.snowflake, mModel, tmpRgb2, 0.76, 0.0);
          }
          mat4TRS(p.x, p.y, p.z, rx, ry, 0, s, s * 1.8, s, mModel);
          drawFxSolid(fxGpu.snowflake, mModel, tmpRgb, 0.96, 0.0);
        }
      } else if (wType === 'sandstorm' && fxGpu.gustRibbon) {
        const gust = Boolean(weather?.gustActive);
        if (isLightUi) {
          tmpRgb[0] = 0.82; tmpRgb[1] = 0.50; tmpRgb[2] = 0.18;
          tmpRgb2[0] = 0.74; tmpRgb2[1] = 0.44; tmpRgb2[2] = 0.16;
        } else {
          tmpRgb[0] = 0.96; tmpRgb[1] = 0.74; tmpRgb[2] = 0.36;
          tmpRgb2[0] = 0.98; tmpRgb2[1] = 0.82; tmpRgb2[2] = 0.48;
        }
        const heading = -Math.atan2(windZ, windX);
        const ribbonCap = Math.min(cap, gust ? cap : Math.floor(cap * 0.75));
        const ribbonAlpha = isLightUi ? (gust ? 0.68 : 0.46) : (gust ? 0.64 : 0.42);
        const sy = gust ? 23.0 : 19.0;
        for (let i = 0; i < ribbonCap; i += 1) {
          const p = weatherParticles[i];
          const sx = (gust ? 132 : 96) * p.scale;
          mat4TRS(p.x, p.y, p.z, 0, heading, 0, sx, sy, 18.0, mModel);
          drawFxSolid(fxGpu.gustRibbon, mModel, tmpRgb, ribbonAlpha, 0.0);
          if ((i & 1) === 0 && fxGpu.diamond) {
            const ds = (gust ? 4.4 : 3.4) * p.scale;
            mat4TRS(p.x + 12, p.y + 4, p.z - 8, p.phase, timeSec * 4 + p.phase, 0, ds, ds, ds, mModel);
            drawFxSolid(fxGpu.diamond, mModel, tmpRgb2, Math.min(0.85, ribbonAlpha + 0.18), 0.0);
          }
        }
      } else if (wType === 'ion_mist' && fxGpu.diamond) {
        for (let i = 0; i < cap; i += 1) {
          const p = weatherParticles[i];
          const pulse = 0.55 + 0.45 * Math.sin(timeSec * 3.4 + p.phase);
          if (i % 2 === 0) {
            if (isLightUi) {
              tmpRgb[0] = 0.08; tmpRgb[1] = 0.70; tmpRgb[2] = 0.84;
            } else {
              tmpRgb[0] = 0.24; tmpRgb[1] = 0.92; tmpRgb[2] = 0.94;
            }
          } else if (isLightUi) {
            tmpRgb[0] = 0.52; tmpRgb[1] = 0.32; tmpRgb[2] = 0.92;
          } else {
            tmpRgb[0] = 0.68; tmpRgb[1] = 0.54; tmpRgb[2] = 0.98;
          }
          const s = 4.2 * p.scale * (0.75 + 0.35 * pulse);
          mat4TRS(p.x, p.y, p.z, 0, timeSec * 2.2 + p.phase, 0, s, s * 1.45, s, mModel);
          drawFxSolid(fxGpu.diamond, mModel, tmpRgb, (isLightUi ? 0.80 : 0.74) * pulse, 0.0);
        }
      }
    }

    // 4l. 3D Sudden Death Shrink Energy Barrier Fence Planes
    if (suddenDeath && suddenDeath.isShrinking && fxGpu.vertQuad) {
      const minX = suddenDeath.minX - halfW;
      const maxX = suddenDeath.maxX - halfW;
      const minZ = suddenDeath.minY - halfH;
      const maxZ = suddenDeath.maxY - halfH;
      const spanX = Math.max(4, maxX - minX);
      const spanZ = Math.max(4, maxZ - minZ);
      const fenceH = 34;
      const fencePulse = 0.82 + 0.18 * Math.sin(timeSec * 8);
      tmpRgb[0] = 0.95; tmpRgb[1] = 0.22; tmpRgb[2] = 0.32;
      tmpRgb2[0] = 1.0; tmpRgb2[1] = 0.72; tmpRgb2[2] = 0.26;

      mat4TRS((minX + maxX) * 0.5, 0.5, minZ, 0, 0, 0, spanX, fenceH, 1, mModel);
      drawFxSolid(fxGpu.vertQuad, mModel, tmpRgb, fencePulse, 2.0, tmpRgb2);

      mat4TRS((minX + maxX) * 0.5, 0.5, maxZ, 0, 0, 0, spanX, fenceH, 1, mModel);
      drawFxSolid(fxGpu.vertQuad, mModel, tmpRgb, fencePulse, 2.0, tmpRgb2);

      mat4TRS(minX, 0.5, (minZ + maxZ) * 0.5, 0, Math.PI * 0.5, 0, spanZ, fenceH, 1, mModel);
      drawFxSolid(fxGpu.vertQuad, mModel, tmpRgb, fencePulse, 2.0, tmpRgb2);

      mat4TRS(maxX, 0.5, (minZ + maxZ) * 0.5, 0, Math.PI * 0.5, 0, spanZ, fenceH, 1, mModel);
      drawFxSolid(fxGpu.vertQuad, mModel, tmpRgb, fencePulse, 2.0, tmpRgb2);
    }

    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);

    if (targetCtx && glCanvas) {
      targetCtx.drawImage(glCanvas, 0, 0, logicalW, logicalH);
    }
  }

  // ===========================================================================
  // Graceful 2.5D Projected Canvas2D Fallback (Wave 1 + Wave 2 complete!)
  // ===========================================================================
  function renderCanvas2DFallback(ctx, frameState) {
    const {
      map,
      logicalW,
      logicalH,
      timeSec,
      cameraMatrices,
      tanks,
      bullets,
      powerups,
      laserWarnings,
      laserBeams,
      empPulses,
      suddenDeath,
      weather,
      destroyedWallIds,
      damagedWalls,
      shockwaves,
      shockwaveCount,
      shockwaveDomes,
      shockwaveDomeCount,
      smokePuffs,
      smokePuffCount,
      rubbleChunks,
      rubbleCount,
      lightningBolts,
      lightningBoltCount,
    } = frameState;

    const mapW = Math.max(120, Number(map.width) || 720);
    const mapH = Math.max(120, Number(map.height) || 560);
    const halfW = mapW * 0.5;
    const halfH = mapH * 0.5;
    const cellSize = Math.max(24, Number(map.cellSize) || 80);
    const { viewProj } = cameraMatrices;
    const pal = activePalette;

    stepWeatherParticles(weather, timeSec, halfW, halfH);

    const projPt = (wx, wy, wz) => projectWorldToScreen(viewProj, wx, wy, wz, logicalW, logicalH);

    const drawPoly = (pts, fillStyle, strokeStyle, lineWidth = 1.6) => {
      if (!pts || pts.length < 3) return;
      for (let i = 0; i < pts.length; i += 1) {
        if (!pts[i] || !pts[i].visible) return;
      }
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      if (fillStyle) {
        ctx.fillStyle = fillStyle;
        ctx.fill();
      }
      if (strokeStyle && lineWidth > 0) {
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = lineWidth;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
    };

    const drawExtrudedBox = (x0, z0, x1, z1, yBot, yTop, topCol, sideColA, sideColB) => {
      const b0 = projPt(x0, yBot, z0);
      const b1 = projPt(x1, yBot, z0);
      const b2 = projPt(x1, yBot, z1);
      const b3 = projPt(x0, yBot, z1);
      const t0 = projPt(x0, yTop, z0);
      const t1 = projPt(x1, yTop, z0);
      const t2 = projPt(x1, yTop, z1);
      const t3 = projPt(x0, yTop, z1);

      const faces = [
        { pts: [b0, b1, t1, t0], col: sideColA },
        { pts: [b1, b2, t2, t1], col: sideColB },
        { pts: [b2, b3, t3, t2], col: sideColA },
        { pts: [b3, b0, t0, t3], col: sideColB },
      ];
      faces.sort((a, b) => {
        const da = (a.pts[0].depth + a.pts[1].depth + a.pts[2].depth + a.pts[3].depth) * 0.25;
        const db = (b.pts[0].depth + b.pts[1].depth + b.pts[2].depth + b.pts[3].depth) * 0.25;
        return db - da;
      });
      for (let i = 0; i < faces.length; i += 1) {
        const f = faces[i];
        const ax = f.pts[1].x - f.pts[0].x;
        const ay = f.pts[1].y - f.pts[0].y;
        const bx = f.pts[2].x - f.pts[0].x;
        const by = f.pts[2].y - f.pts[0].y;
        if (ax * by - ay * bx <= 0) drawPoly(f.pts, f.col, pal.inkHex, 1.5);
      }
      drawPoly([t0, t1, t2, t3], topCol, pal.inkHex, 1.6);
    };

    destroyedWallSet.clear();
    if (Array.isArray(destroyedWallIds)) {
      for (let i = 0; i < destroyedWallIds.length; i += 1) destroyedWallSet.add(destroyedWallIds[i]);
    }
    damagedWallMap.clear();
    if (Array.isArray(damagedWalls)) {
      for (let i = 0; i < damagedWalls.length; i += 1) {
        const dw = damagedWalls[i];
        if (dw && dw.id) damagedWallMap.set(dw.id, dw);
      }
    }

    ctx.save();

    // 1. Plinth & Deck
    const lip = 22;
    drawPoly(
      [
        projPt(-halfW - lip - 10, -66, -halfH - lip - 10),
        projPt(halfW + lip + 16, -66, -halfH - lip - 10),
        projPt(halfW + lip + 16, -66, halfH + lip + 16),
        projPt(-halfW - lip - 10, -66, halfH + lip + 16),
      ],
      'rgba(10, 14, 22, 0.26)',
      null,
      0
    );
    drawExtrudedBox(-halfW - lip, -halfH - lip, halfW + lip, halfH + lip, -54, -2, pal.plinth.lip, pal.plinth.base, pal.plinth.soil);

    drawPoly(
      [projPt(-halfW, 0, -halfH), projPt(halfW, 0, -halfH), projPt(halfW, 0, halfH), projPt(-halfW, 0, halfH)],
      pal.deck.base,
      pal.inkHex,
      1.8
    );

    ctx.strokeStyle = pal.deck.grout;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    for (let x = -halfW + cellSize; x < halfW; x += cellSize) {
      const a = projPt(x, 0.2, -halfH);
      const b = projPt(x, 0.2, halfH);
      if (a.visible && b.visible) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
    }
    for (let z = -halfH + cellSize; z < halfH; z += cellSize) {
      const a = projPt(-halfW, 0.2, z);
      const b = projPt(halfW, 0.2, z);
      if (a.visible && b.visible) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    // 2. Depth-sorted blocks, static walls, destructible walls, crates, tanks, bullets, rubble
    const drawItems = [];

    const blocks = Array.isArray(map.diorama?.blocks) ? map.diorama.blocks : [];
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i];
      if (!b) continue;
      const x0 = (Number(b.c) || 0) * cellSize - halfW + 2;
      const z0 = (Number(b.r) || 0) * cellSize - halfH + 2;
      const x1 = x0 + Math.max(1, Number(b.w) || 1) * cellSize - 4;
      const z1 = z0 + Math.max(1, Number(b.h) || 1) * cellSize - 4;
      const elev = Math.max(20, Number(b.elevation) || 40);
      const center = projPt((x0 + x1) * 0.5, elev * 0.5, (z0 + z1) * 0.5);
      const roofCol = pal.arch.accent[(Number(b.accent) || i) % pal.arch.accent.length] || pal.arch.roofA;
      drawItems.push({
        depth: center.depth,
        draw: () => drawExtrudedBox(x0, z0, x1, z1, 0, elev, roofCol, pal.arch.wall, pal.arch.wallSecondary),
      });
    }

    const walls = Array.isArray(map.walls) ? map.walls : [];
    const wallH = Number(map.diorama?.wallHeight) || 24;
    for (let i = 0; i < walls.length; i += 1) {
      const w = walls[i];
      if (!w || w.boundary) continue;
      if (w.destructible && destroyedWallSet.has(w.id)) continue;
      const ax = w.x1 - halfW;
      const az = w.y1 - halfH;
      const bx = w.x2 - halfW;
      const bz = w.y2 - halfH;
      const c = projPt((ax + bx) * 0.5, wallH * 0.5, (az + bz) * 0.5);
      const matMeta = w.destructible ? (DESTRUCTIBLE_MATERIAL_COLORS[w.material] || DESTRUCTIBLE_MATERIAL_COLORS.masonry) : null;
      const isDmg = w.destructible && damagedWallMap.has(w.id);
      const col = matMeta ? (isDmg ? matMeta.damagedHex : matMeta.hex) : pal.arch.wallSecondary;
      drawItems.push({
        depth: c.depth,
        draw: () => {
          drawPoly([projPt(ax, 0, az), projPt(bx, 0, bz), projPt(bx, wallH, bz), projPt(ax, wallH, az)], col, pal.inkHex, 1.5);
        },
      });
    }

    if (Array.isArray(powerups)) {
      for (let i = 0; i < powerups.length; i += 1) {
        const p = powerups[i];
        if (!p) continue;
        const kind = String(p.kind || p.type || 'SHIELD');
        const cInfo = CRATE_COLORS[kind];
        if (!cInfo) continue;
        const wx = p.x - halfW;
        const wz = p.y - halfH;
        const bob = 12 + Math.sin(timeSec * 3.4 + i) * 3;
        const c = projPt(wx, bob, wz);
        drawItems.push({
          depth: c.depth,
          draw: () => drawExtrudedBox(wx - 8, wz - 8, wx + 8, wz + 8, bob - 7, bob + 7, cInfo.hex, cInfo.hex, '#ffffff'),
        });
      }
    }

    if (Array.isArray(tanks)) {
      for (let i = 0; i < tanks.length; i += 1) {
        const t = tanks[i];
        if (!t) continue;
        const wx = t.x - halfW;
        const wz = t.y - halfH;
        const c = projPt(wx, 10, wz);
        const cloaked = t.alive !== false && Number(t.cloakTicks || 0) > 0;
        const stunned = t.alive !== false && Number(t.stunTicks || 0) > 0;
        const col = t.alive === false ? '#475569' : cloaked ? '#818cf8' : t.color || '#22c55e';
        const acc = t.alive === false ? '#334155' : cloaked ? '#67e8f9' : t.accentColor || '#bef264';
        const ang = Number(t.angle) || 0;
        drawItems.push({
          depth: c.depth,
          draw: () => {
            ctx.save();
            if (cloaked) ctx.globalAlpha = 0.36;
            drawExtrudedBox(wx - 11, wz - 9, wx + 11, wz + 9, 0, 11, col, col, acc);
            drawExtrudedBox(wx - 6, wz - 6, wx + 6, wz + 6, 11, 17, acc, col, acc);
            const b0 = projPt(wx, 14, wz);
            const b1 = projPt(wx + Math.cos(ang) * 20, 14, wz + Math.sin(ang) * 20);
            if (b0.visible && b1.visible) {
              ctx.strokeStyle = pal.inkHex;
              ctx.lineWidth = 5;
              ctx.lineCap = 'round';
              ctx.beginPath();
              ctx.moveTo(b0.x, b0.y);
              ctx.lineTo(b1.x, b1.y);
              ctx.stroke();
              ctx.strokeStyle = acc;
              ctx.lineWidth = 2.6;
              ctx.stroke();
            }
            if (stunned && c.visible) {
              ctx.strokeStyle = '#fde047';
              ctx.lineWidth = 2;
              ctx.beginPath();
              ctx.arc(c.x, c.y, 16, 0, TWO_PI);
              ctx.stroke();
            }
            ctx.restore();
          },
        });
      }
    }

    if (Array.isArray(bullets)) {
      for (let i = 0; i < bullets.length; i += 1) {
        const b = bullets[i];
        if (!b) continue;
        const c = projPt(b.x - halfW, 13.5, b.y - halfH);
        const isBreacher = (b.kind || b.type) === 'BREACHER';
        drawItems.push({
          depth: c.depth,
          draw: () => {
            if (!c.visible) return;
            ctx.beginPath();
            ctx.arc(c.x, c.y, isBreacher ? 6.5 : 4.5, 0, TWO_PI);
            ctx.fillStyle = isBreacher ? '#f97316' : b.color || '#fde047';
            ctx.fill();
            ctx.strokeStyle = pal.inkHex;
            ctx.lineWidth = 1.6;
            ctx.stroke();
          },
        });
      }
    }

    if (rubbleChunks && rubbleCount > 0) {
      for (let i = 0; i < rubbleCount; i += 1) {
        const rb = rubbleChunks[i];
        const c = projPt(rb.x - halfW, rb.y, rb.z - halfH);
        drawItems.push({
          depth: c.depth,
          draw: () => {
            if (!c.visible) return;
            ctx.fillStyle = rb.color || '#948361';
            ctx.strokeStyle = pal.inkHex;
            ctx.lineWidth = 1.2;
            ctx.fillRect(c.x - rb.size * 0.5, c.y - rb.size * 0.5, rb.size, rb.size);
            ctx.strokeRect(c.x - rb.size * 0.5, c.y - rb.size * 0.5, rb.size, rb.size);
          },
        });
      }
    }

    drawItems.sort((a, b) => b.depth - a.depth);
    for (let i = 0; i < drawItems.length; i += 1) drawItems[i].draw();

    // 3. Laser warnings/beams, EMP, shockwave domes, lightning warnings/bolts, weather particles
    if (Array.isArray(laserWarnings)) {
      for (let i = 0; i < laserWarnings.length; i += 1) {
        const w = laserWarnings[i];
        if (!w || !Array.isArray(w.points) || w.points.length < 2) continue;
        ctx.strokeStyle = 'rgba(244, 63, 94, 0.85)';
        ctx.lineWidth = 2.6;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        for (let pi = 0; pi < w.points.length; pi += 1) {
          const sp = projPt(w.points[pi].x - halfW, 15, w.points[pi].y - halfH);
          if (pi === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    if (Array.isArray(laserBeams)) {
      for (let i = 0; i < laserBeams.length; i += 1) {
        const lb = laserBeams[i];
        if (!lb || !Array.isArray(lb.points) || lb.points.length < 2) continue;
        ctx.strokeStyle = lb.color || '#e879f9';
        ctx.lineWidth = 5;
        ctx.beginPath();
        for (let pi = 0; pi < lb.points.length; pi += 1) {
          const sp = projPt(lb.points[pi].x - halfW, 15, lb.points[pi].y - halfH);
          if (pi === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        }
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    if (Array.isArray(empPulses)) {
      for (let i = 0; i < empPulses.length; i += 1) {
        const ep = empPulses[i];
        if (!ep) continue;
        const c = projPt(ep.x - halfW, 8, ep.y - halfH);
        const edge = projPt(ep.x - halfW + (ep.radius || 120) * 0.5, 8, ep.y - halfH);
        const sr = Math.max(8, Math.hypot(edge.x - c.x, edge.y - c.y));
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.82)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(c.x, c.y, sr, 0, TWO_PI);
        ctx.stroke();
      }
    }

    if (shockwaveDomes && shockwaveDomeCount > 0) {
      for (let i = 0; i < shockwaveDomeCount; i += 1) {
        const sd = shockwaveDomes[i];
        const frac = clamp(1 - sd.life / Math.max(0.01, sd.maxLife), 0, 1);
        const c = projPt(sd.x - halfW, 6, sd.y - halfH);
        if (!c.visible) continue;
        ctx.strokeStyle = `rgba(56, 189, 248, ${(1 - frac).toFixed(2)})`;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.arc(c.x, c.y, Math.max(8, sd.maxR * frac * 0.7), 0, TWO_PI);
        ctx.stroke();
      }
    }

    const lWarns = Array.isArray(weather?.lightningWarnings) ? weather.lightningWarnings : [];
    for (let i = 0; i < lWarns.length; i += 1) {
      const lw = lWarns[i];
      if (!lw) continue;
      const c = projPt(lw.x - halfW, 2, lw.y - halfH);
      if (!c.visible) continue;
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(c.x, c.y, Math.max(10, (lw.radius || 36) * 0.7), 0, TWO_PI);
      ctx.stroke();
    }

    if (lightningBolts && lightningBoltCount > 0) {
      for (let i = 0; i < lightningBoltCount; i += 1) {
        const lb = lightningBolts[i];
        const a = clamp(lb.life / Math.max(0.01, lb.maxLife), 0, 1);
        const bot = projPt(lb.x - halfW, 2, lb.y - halfH);
        const top = projPt(lb.x - halfW, 180, lb.y - halfH);
        if (bot.visible || top.visible) {
          ctx.strokeStyle = `rgba(125, 211, 252, ${a.toFixed(2)})`;
          ctx.lineWidth = 7;
          ctx.beginPath();
          ctx.moveTo(top.x, top.y);
          ctx.lineTo((top.x + bot.x) * 0.5 + 8, (top.y + bot.y) * 0.5);
          ctx.lineTo(bot.x, bot.y);
          ctx.stroke();
          ctx.strokeStyle = `rgba(255, 255, 255, ${a.toFixed(2)})`;
          ctx.lineWidth = 2.6;
          ctx.stroke();
        }
      }
    }

    if (activeWeatherType !== 'clear') {
      const cap = Math.min(48, qualityPreset.weatherCap);
      const isLightUi = frameState.uiTheme === 'light';
      for (let i = 0; i < cap; i += 1) {
        const p = weatherParticles[i];
        const sp = projPt(p.x, p.y, p.z);
        if (!sp.visible) continue;
        if (activeWeatherType === 'rain') {
          ctx.strokeStyle = isLightUi ? 'rgba(42, 118, 224, 0.78)' : 'rgba(166, 222, 255, 0.76)';
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.moveTo(sp.x, sp.y);
          ctx.lineTo(sp.x + 4, sp.y + 18);
          ctx.stroke();
        } else if (activeWeatherType === 'snow') {
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 3.2, 0, TWO_PI);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
          ctx.fill();
          if (isLightUi) {
            ctx.strokeStyle = 'rgba(84, 134, 206, 0.72)';
            ctx.lineWidth = 1.1;
            ctx.stroke();
          }
        } else if (activeWeatherType === 'sandstorm') {
          ctx.strokeStyle = isLightUi ? 'rgba(202, 122, 42, 0.62)' : 'rgba(244, 186, 94, 0.58)';
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.moveTo(sp.x - 22, sp.y);
          ctx.lineTo(sp.x + 22, sp.y + 4);
          ctx.stroke();
        } else if (activeWeatherType === 'ion_mist') {
          ctx.fillStyle = i % 2 === 0
            ? (isLightUi ? 'rgba(16, 168, 204, 0.78)' : 'rgba(56, 232, 238, 0.72)')
            : (isLightUi ? 'rgba(124, 78, 228, 0.76)' : 'rgba(167, 139, 250, 0.72)');
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 3.8, 0, TWO_PI);
          ctx.fill();
        }
      }
    }

    if (suddenDeath && suddenDeath.isShrinking) {
      drawPoly(
        [
          projPt(suddenDeath.minX - halfW, 2, suddenDeath.minY - halfH),
          projPt(suddenDeath.maxX - halfW, 2, suddenDeath.minY - halfH),
          projPt(suddenDeath.maxX - halfW, 2, suddenDeath.maxY - halfH),
          projPt(suddenDeath.minX - halfW, 2, suddenDeath.maxY - halfH),
        ],
        null,
        '#fb7185',
        2.8
      );
    }

    if (shockwaves && shockwaveCount > 0) {
      for (let i = 0; i < shockwaveCount; i += 1) {
        const sw = shockwaves[i];
        const c = projPt(sw.x - halfW, 4, sw.y - halfH);
        ctx.strokeStyle = sw.color;
        ctx.globalAlpha = clamp(sw.alpha, 0, 1);
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(c.x, c.y, Math.max(4, sw.r * 0.65), 0, TWO_PI);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    if (smokePuffs && smokePuffCount > 0) {
      for (let i = 0; i < smokePuffCount; i += 1) {
        const sp = smokePuffs[i];
        const c = projPt(sp.x - halfW, sp.y, sp.z - halfH);
        const frac = clamp(sp.life / Math.max(0.01, sp.maxLife), 0, 1);
        if (!c.visible || frac <= 0.02) continue;
        ctx.beginPath();
        ctx.arc(c.x, c.y, Math.max(3, sp.radius * frac), 0, TWO_PI);
        ctx.fillStyle = sp.color;
        ctx.fill();
        ctx.strokeStyle = pal.inkHex;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  function render(targetCtx, frameState) {
    if (!frameState || !frameState.map) return;
    rebuildMapAssets(frameState.map);
    if (gl && renderMode === 'webgl2') {
      renderWebGl2(targetCtx, frameState);
    } else if (targetCtx) {
      renderCanvas2DFallback(targetCtx, frameState);
    }
  }

  function dispose() {
    if (gl) {
      for (const gpu of Array.from(allocatedGpus)) {
        destroyGpuMesh(gpu);
      }
      tankGpuByStyle.clear();
      crateGpuByKind.clear();
      destructibleWallGpu.clear();
      if (dynVao) gl.deleteVertexArray(dynVao);
      if (dynVbo) gl.deleteBuffer(dynVbo);
      if (shadowFbo) gl.deleteFramebuffer(shadowFbo);
      if (shadowTex) gl.deleteTexture(shadowTex);
      if (deckTex) gl.deleteTexture(deckTex);
      if (shadowProg) gl.deleteProgram(shadowProg);
      if (celProg) gl.deleteProgram(celProg);
      if (deckProg) gl.deleteProgram(deckProg);
      if (outlineProg) gl.deleteProgram(outlineProg);
      if (fxProg) gl.deleteProgram(fxProg);
    }
    gl = null;
    bakedDeckCanvas = null;
    activeMap = null;
    deckGpu = null;
    plinthGpu = null;
    archGpu = null;
    fxGpu = null;
    cachedDestructibleWalls = [];
    cachedAnimatedProps = { radars: [], turbines: [], swayFoliage: [], fountains: [] };
    cachedWaterBasins = [];
  }

  return {
    getRenderMode: () => renderMode,
    setQuality,
    getQuality,
    getQualityPreset: () => qualityPreset,
    setMap: rebuildMapAssets,
    resize,
    render,
    dispose,
  };
}
