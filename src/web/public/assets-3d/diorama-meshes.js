/**
 * @fileoverview Pure-JS zero-dependency procedural 3D mesh generator for
 * Tank Cricket Arena's collectible 3-to-2 cel-shaded miniature diorama.
 *
 * Zero DOM or Node.js imports — fully testable in Node ESM and directly uploadable
 * to WebGL2 buffers (`Float32Array` attributes + `Uint32Array` indices).
 *
 * ## Vertex Attribute Layout
 * Every built mesh object exposes:
 * - `positions`:     `Float32Array` (3 floats/vert: x, y, z)
 * - `normals`:       `Float32Array` (3 floats/vert: crisp unit face normals for stepped cel shading)
 * - `smoothNormals`: `Float32Array` (3 floats/vert: angle-weighted position-welded unit normals for seamless inverted-hull ink outlines)
 * - `colors`:        `Float32Array` (4 floats/vert: r, g, b in 0..1, materialMask)
 * - `uvs`:           `Float32Array` (2 floats/vert: u, v)
 * - `indices`:       `Uint32Array`  (CCW outward-facing triangle indices)
 * - `vertexCount`:   `number`
 * - `indexCount`:    `number`
 * - `bounds`:        `{ min: [x, y, z], max: [x, y, z] }`
 *
 * ## Material Mask Encoding (`colors[i * 4 + 3]`)
 * - `0.0` (`STATIC`):    Static baked vertex color (architecture, plinth, foliage, decals)
 * - `1.0` (`PRIMARY`):   Primary tank paint / entity theme tint (modulated by `uPrimaryColor * vColor.rgb`)
 * - `2.0` (`SECONDARY`): Secondary accent / trim paint (modulated by `uSecondaryColor * vColor.rgb`)
 * - `3.0` (`METALLIC`):  Metallic / specular dark steel or optical glass (receives cel specular band)
 * - `4.0` (`EMISSIVE`):  Unlit emissive glow (vents, windows, headlights, crystals, lasers, lanterns)
 */

import { mat4Create, mat4Multiply, mat4RotationX, mat4RotationY, mat4RotationZ, mat4TRS } from './diorama-math.js';

const TWO_PI = Math.PI * 2;

/**
 * Material channel encoding stored in vertex attribute `colors.a` (4th float).
 */
export const MATERIAL_MASK = Object.freeze({
  STATIC: 0.0,
  PRIMARY: 1.0,
  SECONDARY: 2.0,
  METALLIC: 3.0,
  EMISSIVE: 4.0,
});

/**
 * All 8 collectible 3D tank chassis style IDs.
 */
export const TANK_STYLE_IDS = Object.freeze([
  'vanguard',
  'colossus',
  'viper',
  'mortar',
  'prism',
  'diesel',
  'shogun',
  'aegis',
]);

/**
 * All 10 collectible 3D power-up crate IDs (MINE permanently removed).
 */
export const POWERUP_CRATE_IDS = Object.freeze([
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
 * All 4 destructible tactical cover wall material types.
 */
export const DESTRUCTIBLE_WALL_MATERIALS = Object.freeze([
  'wood',
  'masonry',
  'sandbag',
  'crate',
]);

// ============================================================================
// Color & Determinism Helpers
// ============================================================================

/**
 * Converts a hex string (`#rrggbb` / `#rgb`) or RGB array into `[r, g, b]` in `0..1`.
 *
 * @param {string | ArrayLike<number> | undefined} input
 * @param {[number, number, number]} [fallback=[0.85, 0.85, 0.85]]
 * @returns {[number, number, number]}
 */
export function parseColorRGB(input, fallback = [0.85, 0.85, 0.85]) {
  if (Array.isArray(input) || ArrayBuffer.isView(input)) {
    if (input.length >= 3) {
      const maxVal = Math.max(input[0], input[1], input[2]);
      const scale = maxVal > 1.001 ? 1 / 255 : 1;
      return [
        Math.max(0, Math.min(1, Number(input[0]) * scale || 0)),
        Math.max(0, Math.min(1, Number(input[1]) * scale || 0)),
        Math.max(0, Math.min(1, Number(input[2]) * scale || 0)),
      ];
    }
  }
  if (typeof input === 'string') {
    const s = input.trim();
    if (s.startsWith('#')) {
      const hex = s.slice(1);
      if (hex.length === 3) {
        const r = parseInt(hex[0] + hex[0], 16) / 255;
        const g = parseInt(hex[1] + hex[1], 16) / 255;
        const b = parseInt(hex[2] + hex[2], 16) / 255;
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
          return [r, g, b];
        }
      } else if (hex.length >= 6) {
        const r = parseInt(hex.slice(0, 2), 16) / 255;
        const g = parseInt(hex.slice(2, 4), 16) / 255;
        const b = parseInt(hex.slice(4, 6), 16) / 255;
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
          return [r, g, b];
        }
      }
    }
  }
  return [fallback[0], fallback[1], fallback[2]];
}

function shadeRGB(rgb, factor) {
  return [
    Math.max(0, Math.min(1, rgb[0] * factor)),
    Math.max(0, Math.min(1, rgb[1] * factor)),
    Math.max(0, Math.min(1, rgb[2] * factor)),
  ];
}

function mixRGB(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function hash2D(a, b) {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

// ============================================================================
// Curated Cel-Shaded Plinth & Architecture Palettes
// ============================================================================

const PLINTH_PALETTES = Object.freeze({
  walnut: Object.freeze({
    rim: '#e5d4b7',
    stratum: '#9c7858',
    groove: '#3b291e',
    pedestal: '#61412d',
    foot: '#452c1e',
    metal: '#c7a45c',
    brass: '#e6be6c',
    plaqueFrame: '#2d1e15',
  }),
  moss: Object.freeze({
    rim: '#d4dec9',
    stratum: '#6e8c5b',
    groove: '#2a3726',
    pedestal: '#4a3d31',
    foot: '#342a21',
    metal: '#8ea393',
    brass: '#d8b464',
    plaqueFrame: '#232b22',
  }),
  concrete: Object.freeze({
    rim: '#cfd7e0',
    stratum: '#8c97a6',
    groove: '#2f3845',
    pedestal: '#4f5a69',
    foot: '#38414d',
    metal: '#94a3b8',
    brass: '#e5b85c',
    plaqueFrame: '#1f2630',
  }),
  brass: Object.freeze({
    rim: '#dce6f2',
    stratum: '#43699e',
    groove: '#182b47',
    pedestal: '#223b61',
    foot: '#172945',
    metal: '#d6b468',
    brass: '#f2cf7e',
    plaqueFrame: '#122036',
  }),
  slate: Object.freeze({
    rim: '#aeb9c9',
    stratum: '#5b687d',
    groove: '#1d2432',
    pedestal: '#2f394c',
    foot: '#202836',
    metal: '#8d9cb3',
    brass: '#e0a94c',
    plaqueFrame: '#141924',
  }),
  paper: Object.freeze({
    rim: '#f1f1ed',
    stratum: '#c8cacf',
    groove: '#444852',
    pedestal: '#e2e3de',
    foot: '#b8bac2',
    metal: '#6a707d',
    brass: '#9da3b0',
    plaqueFrame: '#2c3038',
  }),
});

const ARCHITECTURE_PALETTES = Object.freeze({
  sandstone: Object.freeze({
    wall: '#ebe0cc',
    wallTrim: '#d1be9f',
    coping: '#f5ede0',
    perimeter: '#d9c5a5',
    roofPrimary: '#c96b48',
    roofSecondary: '#548272',
    roofFlat: '#c9ba9e',
    accents: ['#d97452', '#528776', '#d6a247', '#6c8499'],
    windowGlow: '#fde68a',
    windowFrame: '#4a3a2f',
    metal: '#64707d',
    wood: '#8c6244',
    soil: '#6e523a',
    foliageDark: '#3f7c4b',
    foliageLight: '#67ab64',
    lampGlow: '#fef08a',
    beaconGlow: '#fb923c',
  }),
  forest: Object.freeze({
    wall: '#f0ebe0',
    wallTrim: '#c5ccb8',
    coping: '#e3e8d8',
    perimeter: '#bcc4b0',
    roofPrimary: '#3f6e62',
    roofSecondary: '#c25f44',
    roofFlat: '#a8b59e',
    accents: ['#3f7a68', '#c86446', '#d4a348', '#527894'],
    windowGlow: '#fef08a',
    windowFrame: '#384239',
    metal: '#5c6b66',
    wood: '#7d563c',
    soil: '#5c4632',
    foliageDark: '#2c7548',
    foliageLight: '#4fa35f',
    lampGlow: '#fef08a',
    beaconGlow: '#38bdf8',
  }),
  concrete: Object.freeze({
    wall: '#dce2e8',
    wallTrim: '#adb8c4',
    coping: '#edf1f5',
    perimeter: '#b8c2ce',
    roofPrimary: '#4d6073',
    roofSecondary: '#c95649',
    roofFlat: '#b4bec9',
    accents: ['#d9534f', '#2b7bbb', '#e69d35', '#2f9e7e'],
    windowGlow: '#bae6fd',
    windowFrame: '#334155',
    metal: '#5c6b7a',
    wood: '#9c7248',
    soil: '#635345',
    foliageDark: '#3b7c54',
    foliageLight: '#5ca36d',
    lampGlow: '#fef08a',
    beaconGlow: '#f97316',
  }),
  blueprint: Object.freeze({
    wall: '#eef4fb',
    wallTrim: '#b9cde6',
    coping: '#ffffff',
    perimeter: '#cddcf0',
    roofPrimary: '#3b6cb7',
    roofSecondary: '#2563eb',
    roofFlat: '#d5e3f5',
    accents: ['#2563eb', '#0284c7', '#38bdf8', '#4f46e5'],
    windowGlow: '#7dd3fc',
    windowFrame: '#1e3a5f',
    metal: '#7c93b0',
    wood: '#94a8c4',
    soil: '#3c5a82',
    foliageDark: '#2e6da8',
    foliageLight: '#5fa4db',
    lampGlow: '#bae6fd',
    beaconGlow: '#38bdf8',
  }),
  slate: Object.freeze({
    wall: '#a4b1c2',
    wallTrim: '#6f7e94',
    coping: '#c5d0de',
    perimeter: '#7b8aa0',
    roofPrimary: '#3e4c61',
    roofSecondary: '#4d5f78',
    roofFlat: '#5a687d',
    accents: ['#f59e0b', '#06b6d4', '#e11d48', '#6366f1'],
    windowGlow: '#fbbf24',
    windowFrame: '#1e2636',
    metal: '#4c596e',
    wood: '#735a47',
    soil: '#424a59',
    foliageDark: '#2c6b63',
    foliageLight: '#449989',
    lampGlow: '#fde047',
    beaconGlow: '#22d3ee',
  }),
  monochrome: Object.freeze({
    wall: '#f5f5f2',
    wallTrim: '#d0d3da',
    coping: '#ffffff',
    perimeter: '#dadce2',
    roofPrimary: '#5a606e',
    roofSecondary: '#7a8191',
    roofFlat: '#d8dae0',
    accents: ['#64748b', '#94a3b8', '#475569', '#aeb6c4'],
    windowGlow: '#ffffff',
    windowFrame: '#2d313a',
    metal: '#6b7280',
    wood: '#9ca3af',
    soil: '#6b707a',
    foliageDark: '#727885',
    foliageLight: '#a6acb8',
    lampGlow: '#ffffff',
    beaconGlow: '#e2e8f0',
  }),
});

function resolvePlinthPalette(input) {
  if (typeof input === 'string') {
    const key = input.trim().toLowerCase();
    return PLINTH_PALETTES[key] || PLINTH_PALETTES.walnut;
  }
  if (input && typeof input === 'object') {
    const styleKey =
      typeof input.plinthStyle === 'string'
        ? input.plinthStyle.trim().toLowerCase()
        : typeof input.style === 'string'
          ? input.style.trim().toLowerCase()
          : 'walnut';
    const base = PLINTH_PALETTES[styleKey] || PLINTH_PALETTES.walnut;
    return {
      rim: input.rim ?? input.plinthRim ?? base.rim,
      stratum: input.stratum ?? input.plinthUpper ?? base.stratum,
      groove: input.groove ?? input.plinthGroove ?? base.groove,
      pedestal: input.pedestal ?? input.plinthLower ?? base.pedestal,
      foot: input.foot ?? input.plinthFoot ?? base.foot,
      metal: input.metal ?? input.plinthMetal ?? base.metal,
      brass: input.brass ?? input.plaque ?? base.brass,
      plaqueFrame: input.plaqueFrame ?? base.plaqueFrame,
    };
  }
  return PLINTH_PALETTES.walnut;
}

function resolveArchPalette(themeName, overrides) {
  const key = typeof themeName === 'string' ? themeName.trim().toLowerCase() : 'sandstone';
  const base = ARCHITECTURE_PALETTES[key] || ARCHITECTURE_PALETTES.sandstone;
  if (!overrides || typeof overrides !== 'object') {
    return base;
  }
  return {
    ...base,
    wall: overrides.wall ?? overrides.buildingWall ?? base.wall,
    wallTrim: overrides.wallTrim ?? overrides.buildingTrim ?? base.wallTrim,
    coping: overrides.coping ?? overrides.wallCoping ?? base.coping,
    perimeter: overrides.perimeter ?? overrides.perimeterWall ?? base.perimeter,
    roofPrimary: overrides.roofPrimary ?? overrides.roof ?? base.roofPrimary,
    roofSecondary: overrides.roofSecondary ?? base.roofSecondary,
    roofFlat: overrides.roofFlat ?? base.roofFlat,
    accents: Array.isArray(overrides.accents) && overrides.accents.length > 0 ? overrides.accents : base.accents,
    windowGlow: overrides.windowGlow ?? base.windowGlow,
    windowFrame: overrides.windowFrame ?? base.windowFrame,
    metal: overrides.metal ?? base.metal,
    wood: overrides.wood ?? base.wood,
    soil: overrides.soil ?? base.soil,
    foliageDark: overrides.foliageDark ?? base.foliageDark,
    foliageLight: overrides.foliageLight ?? base.foliageLight,
    lampGlow: overrides.lampGlow ?? base.lampGlow,
    beaconGlow: overrides.beaconGlow ?? base.beaconGlow,
  };
}

// ============================================================================
// Procedural Flat-Faceted MeshBuilder with Welded Angle-Weighted Smooth Normals
// ============================================================================

/**
 * Procedural 3D mesh builder generating flat-faceted cel-shaded geometry with
 * automatic angle-weighted welded smooth normals for seamless inverted-hull outlines.
 */
export class MeshBuilder {
  constructor() {
    this._pos = [];
    this._norm = [];
    this._col = [];
    this._uv = [];
    this._idx = [];
    this._matStack = [];
    this._curMat = null;
    this._flipWinding = false;
  }

  /**
   * Pushes a 4x4 column-major transform matrix onto the builder's transform stack.
   *
   * @param {Float32Array} mat
   * @returns {this}
   */
  pushMatrix(mat) {
    const combined = this._curMat ? mat4Multiply(this._curMat, mat) : mat;
    this._matStack.push(combined);
    this._curMat = combined;
    this._flipWinding = this._computeDet3(combined) < 0;
    return this;
  }

  /**
   * Pushes a TRS transform `(tx, ty, tz, rx, ry, rz, sx, sy, sz)` onto the stack.
   *
   * @returns {this}
   */
  pushTransform(tx, ty, tz, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    return this.pushMatrix(mat4TRS(tx, ty, tz, rx, ry, rz, sx, sy, sz));
  }

  /**
   * Pops the most recent transform matrix.
   *
   * @returns {this}
   */
  popMatrix() {
    this._matStack.pop();
    this._curMat = this._matStack.length > 0 ? this._matStack[this._matStack.length - 1] : null;
    this._flipWinding = this._curMat ? this._computeDet3(this._curMat) < 0 : false;
    return this;
  }

  /**
   * Executes `fn(this)` under a temporary TRS transform.
   *
   * @param {number} tx
   * @param {number} ty
   * @param {number} tz
   * @param {number} rx
   * @param {number} ry
   * @param {number} rz
   * @param {number} sx
   * @param {number} sy
   * @param {number} sz
   * @param {(b: MeshBuilder) => void} fn
   * @returns {this}
   */
  withTransform(tx, ty, tz, rx, ry, rz, sx, sy, sz, fn) {
    this.pushTransform(tx, ty, tz, rx, ry, rz, sx, sy, sz);
    try {
      fn(this);
    } finally {
      this.popMatrix();
    }
    return this;
  }

  _computeDet3(m) {
    return (
      m[0] * (m[5] * m[10] - m[6] * m[9]) -
      m[4] * (m[1] * m[10] - m[2] * m[9]) +
      m[8] * (m[1] * m[6] - m[2] * m[5])
    );
  }

  _xformPoint(p) {
    const m = this._curMat;
    if (!m) return p;
    const x = p[0], y = p[1], z = p[2];
    return [
      m[0] * x + m[4] * y + m[8] * z + m[12],
      m[1] * x + m[5] * y + m[9] * z + m[13],
      m[2] * x + m[6] * y + m[10] * z + m[14],
    ];
  }

  /**
   * Appends a single flat-shaded CCW triangle. Degenerate triangles are skipped.
   */
  addTri(p0, p1, p2, color = [0.85, 0.85, 0.85], mask = MATERIAL_MASK.STATIC, uv0 = [0, 0], uv1 = [1, 0], uv2 = [1, 1]) {
    let a = this._xformPoint(p0);
    let b = this._xformPoint(p1);
    let c = this._xformPoint(p2);
    let ta = uv0;
    let tb = uv1;
    let tc = uv2;

    if (this._flipWinding) {
      const tmpP = b; b = c; c = tmpP;
      const tmpU = tb; tb = tc; tc = tmpU;
    }

    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) return this;
    nx /= len;
    ny /= len;
    nz /= len;

    const rgb = parseColorRGB(color);
    const base = this._pos.length / 3;

    this._pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this._norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    this._col.push(
      rgb[0], rgb[1], rgb[2], mask,
      rgb[0], rgb[1], rgb[2], mask,
      rgb[0], rgb[1], rgb[2], mask
    );
    this._uv.push(ta[0], ta[1], tb[0], tb[1], tc[0], tc[1]);
    this._idx.push(base, base + 1, base + 2);
    return this;
  }

  /**
   * Appends a flat-shaded CCW quad `(p0, p1, p2, p3)`.
   */
  addQuad(p0, p1, p2, p3, color = [0.85, 0.85, 0.85], mask = MATERIAL_MASK.STATIC, uv0 = [0, 0], uv1 = [0, 1], uv2 = [1, 1], uv3 = [1, 0]) {
    this.addTri(p0, p1, p2, color, mask, uv0, uv1, uv2);
    this.addTri(p0, p2, p3, color, mask, uv0, uv2, uv3);
    return this;
  }

  /**
   * Appends a convex-shell triangle automatically oriented outward from `refCenter`.
   */
  _addOutwardTri(p0, p1, p2, refCenter, color, mask, uv0 = [0, 0], uv1 = [1, 0], uv2 = [1, 1]) {
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const mx = (p0[0] + p1[0] + p2[0]) / 3 - refCenter[0];
    const my = (p0[1] + p1[1] + p2[1]) / 3 - refCenter[1];
    const mz = (p0[2] + p1[2] + p2[2]) / 3 - refCenter[2];
    if (nx * mx + ny * my + nz * mz < 0) {
      this.addTri(p0, p2, p1, color, mask, uv0, uv2, uv1);
    } else {
      this.addTri(p0, p1, p2, color, mask, uv0, uv1, uv2);
    }
    return this;
  }

  /**
   * Appends a convex-shell quad automatically oriented outward from `refCenter`.
   */
  _addOutwardQuad(p0, p1, p2, p3, refCenter, color, mask) {
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const mx = (p0[0] + p1[0] + p2[0] + p3[0]) * 0.25 - refCenter[0];
    const my = (p0[1] + p1[1] + p2[1] + p3[1]) * 0.25 - refCenter[1];
    const mz = (p0[2] + p1[2] + p2[2] + p3[2]) * 0.25 - refCenter[2];
    if (nx * mx + ny * my + nz * mz < 0) {
      this.addQuad(p0, p3, p2, p1, color, mask);
    } else {
      this.addQuad(p0, p1, p2, p3, color, mask);
    }
    return this;
  }

  /**
   * Appends a closed axis-aligned box centered at `(cx, cy, cz)` with extents `(sx, sy, sz)`.
   */
  addBox(cx, cy, cz, sx, sy, sz, color = [0.85, 0.85, 0.85], mask = MATERIAL_MASK.STATIC) {
    const x0 = cx - sx * 0.5, x1 = cx + sx * 0.5;
    const y0 = cy - sy * 0.5, y1 = cy + sy * 0.5;
    const z0 = cz - sz * 0.5, z1 = cz + sz * 0.5;

    // +Y Top
    this.addQuad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], color, mask);
    // -Y Bottom
    this.addQuad([x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], color, mask);
    // +Z Front
    this.addQuad([x0, y1, z1], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], color, mask);
    // -Z Back
    this.addQuad([x1, y1, z0], [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], color, mask);
    // +X Right
    this.addQuad([x1, y1, z1], [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], color, mask);
    // -X Left
    this.addQuad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], color, mask);
    return this;
  }

  /**
   * Appends a true 26-face chamfered box (6 main faces, 12 beveled edges, 8 corner facets)
   * centered at `(cx, cy, cz)`. Produces crisp collectible scale-model edge catchlights.
   */
  addBeveledBox(cx, cy, cz, sx, sy, sz, bevel = 1.0, color = [0.85, 0.85, 0.85], mask = MATERIAL_MASK.STATIC) {
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const hz = sz * 0.5;
    const b = Math.min(Math.max(0, bevel), hx * 0.42, hy * 0.42, hz * 0.42);
    if (b < 1e-4) {
      return this.addBox(cx, cy, cz, sx, sy, sz, color, mask);
    }

    const ix = hx - b;
    const iy = hy - b;
    const iz = hz - b;
    const ctr = [cx, cy, cz];

    const px = (sxSign, sySign, szSign) => [cx + sxSign * hx, cy + sySign * iy, cz + szSign * iz];
    const py = (sxSign, sySign, szSign) => [cx + sxSign * ix, cy + sySign * hy, cz + szSign * iz];
    const pz = (sxSign, sySign, szSign) => [cx + sxSign * ix, cy + sySign * iy, cz + szSign * hz];

    // 6 main faces
    this._addOutwardQuad(py(-1, 1, -1), py(-1, 1, 1), py(1, 1, 1), py(1, 1, -1), ctr, color, mask);
    this._addOutwardQuad(py(-1, -1, 1), py(-1, -1, -1), py(1, -1, -1), py(1, -1, 1), ctr, color, mask);
    this._addOutwardQuad(px(1, 1, 1), px(1, -1, 1), px(1, -1, -1), px(1, 1, -1), ctr, color, mask);
    this._addOutwardQuad(px(-1, 1, -1), px(-1, -1, -1), px(-1, -1, 1), px(-1, 1, 1), ctr, color, mask);
    this._addOutwardQuad(pz(-1, 1, 1), pz(-1, -1, 1), pz(1, -1, 1), pz(1, 1, 1), ctr, color, mask);
    this._addOutwardQuad(pz(1, 1, -1), pz(1, -1, -1), pz(-1, -1, -1), pz(-1, 1, -1), ctr, color, mask);

    // 12 edge chamfers (4 X-Y, 4 Y-Z, 4 X-Z)
    for (const sxSign of [-1, 1]) {
      for (const sySign of [-1, 1]) {
        this._addOutwardQuad(
          px(sxSign, sySign, -1),
          px(sxSign, sySign, 1),
          py(sxSign, sySign, 1),
          py(sxSign, sySign, -1),
          ctr, color, mask
        );
      }
    }
    for (const sySign of [-1, 1]) {
      for (const szSign of [-1, 1]) {
        this._addOutwardQuad(
          py(-1, sySign, szSign),
          py(1, sySign, szSign),
          pz(1, sySign, szSign),
          pz(-1, sySign, szSign),
          ctr, color, mask
        );
      }
    }
    for (const sxSign of [-1, 1]) {
      for (const szSign of [-1, 1]) {
        this._addOutwardQuad(
          px(sxSign, -1, szSign),
          px(sxSign, 1, szSign),
          pz(sxSign, 1, szSign),
          pz(sxSign, -1, szSign),
          ctr, color, mask
        );
      }
    }

    // 8 corner triangular facets
    for (const sxSign of [-1, 1]) {
      for (const sySign of [-1, 1]) {
        for (const szSign of [-1, 1]) {
          this._addOutwardTri(
            px(sxSign, sySign, szSign),
            py(sxSign, sySign, szSign),
            pz(sxSign, sySign, szSign),
            ctr, color, mask
          );
        }
      }
    }
    return this;
  }

  /**
   * Appends a sloped/tapered rectangular frustum centered at `(cx, cy, cz)`.
   * Ideal for sloped tank glacis plates, angled turrets, bunkers, and plinth tiers.
   */
  addTaperedBox(
    cx,
    cy,
    cz,
    sxBot,
    szBot,
    sxTop,
    szTop,
    sy,
    color = [0.85, 0.85, 0.85],
    mask = MATERIAL_MASK.STATIC,
    topOffsetX = 0,
    topOffsetZ = 0
  ) {
    const y0 = cy - sy * 0.5;
    const y1 = cy + sy * 0.5;
    const bx0 = cx - sxBot * 0.5, bx1 = cx + sxBot * 0.5;
    const bz0 = cz - szBot * 0.5, bz1 = cz + szBot * 0.5;
    const tx0 = cx + topOffsetX - sxTop * 0.5, tx1 = cx + topOffsetX + sxTop * 0.5;
    const tz0 = cz + topOffsetZ - szTop * 0.5, tz1 = cz + topOffsetZ + szTop * 0.5;

    const ctr = [cx + topOffsetX * 0.5, cy, cz + topOffsetZ * 0.5];
    const b00 = [bx0, y0, bz0], b10 = [bx1, y0, bz0], b11 = [bx1, y0, bz1], b01 = [bx0, y0, bz1];
    const t00 = [tx0, y1, tz0], t10 = [tx1, y1, tz0], t11 = [tx1, y1, tz1], t01 = [tx0, y1, tz1];

    this._addOutwardQuad(t00, t01, t11, t10, ctr, color, mask); // Top
    this._addOutwardQuad(b01, b00, b10, b11, ctr, color, mask); // Bottom
    this._addOutwardQuad(t01, b01, b11, t11, ctr, color, mask); // +Z
    this._addOutwardQuad(t10, b10, b00, t00, ctr, color, mask); // -Z
    this._addOutwardQuad(t11, b11, b10, t10, ctr, color, mask); // +X
    this._addOutwardQuad(t00, b00, b01, t01, ctr, color, mask); // -X
    return this;
  }

  /**
   * Appends a closed cylinder/frustum centered at `(cx, cy, cz)` along `'y'`, `'x'`, or `'z'`.
   */
  addCylinder(
    cx,
    cy,
    cz,
    rBottom,
    rTop,
    height,
    segments = 12,
    color = [0.85, 0.85, 0.85],
    mask = MATERIAL_MASK.STATIC,
    axis = 'y',
    rotOffset = 0
  ) {
    const segs = Math.max(3, Math.floor(segments));
    const halfH = height * 0.5;
    const rB = Math.max(0, rBottom);
    const rT = Math.max(0, rTop);

    let rotMat = null;
    if (axis === 'x') {
      rotMat = mat4RotationZ(-Math.PI * 0.5); // +Y -> +X
    } else if (axis === 'z') {
      rotMat = mat4RotationX(Math.PI * 0.5); // +Y -> +Z
    }

    const baseMat = mat4TRS(cx, cy, cz);
    this.pushMatrix(rotMat ? mat4Multiply(baseMat, rotMat) : baseMat);

    const botRing = [];
    const topRing = [];
    for (let i = 0; i < segs; i += 1) {
      const a = rotOffset + (i / segs) * TWO_PI;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      botRing.push([rB * ca, -halfH, -rB * sa]);
      topRing.push([rT * ca, halfH, -rT * sa]);
    }

    const botCenter = [0, -halfH, 0];
    const topCenter = [0, halfH, 0];

    for (let i = 0; i < segs; i += 1) {
      const next = (i + 1) % segs;
      const b0 = botRing[i], b1 = botRing[next];
      const t0 = topRing[i], t1 = topRing[next];

      if (rB > 1e-6 && rT > 1e-6) {
        this.addQuad(b0, b1, t1, t0, color, mask);
      } else if (rB > 1e-6) {
        this.addTri(b0, b1, topCenter, color, mask);
      } else if (rT > 1e-6) {
        this.addTri(botCenter, t1, t0, color, mask);
      }

      if (rT > 1e-6) {
        this.addTri(topCenter, t0, t1, color, mask);
      }
      if (rB > 1e-6) {
        this.addTri(botCenter, b1, b0, color, mask);
      }
    }

    this.popMatrix();
    return this;
  }

  /**
   * Appends a closed cone centered at `(cx, cy, cz)` with apex toward `+axis`.
   */
  addCone(
    cx,
    cy,
    cz,
    radius,
    height,
    segments = 10,
    color = [0.85, 0.85, 0.85],
    mask = MATERIAL_MASK.STATIC,
    axis = 'y',
    rotOffset = 0
  ) {
    return this.addCylinder(cx, cy, cz, radius, 0, height, segments, color, mask, axis, rotOffset);
  }

  /**
   * Appends a closed regular N-sided prism centered at `(cx, cy, cz)` along `+Y`.
   */
  addPrism(
    cx,
    cy,
    cz,
    radius,
    height,
    sides = 6,
    color = [0.85, 0.85, 0.85],
    mask = MATERIAL_MASK.STATIC,
    rotOffset = 0,
    topRadius = radius
  ) {
    return this.addCylinder(cx, cy, cz, radius, topRadius, height, sides, color, mask, 'y', rotOffset);
  }

  /**
   * Appends a pitched gable roof sitting with base at `cy - heightY * 0.5` and ridge at `cy + heightY * 0.5`.
   */
  addGableRoof(
    cx,
    cy,
    cz,
    widthX,
    heightY,
    depthZ,
    color = [0.8, 0.42, 0.3],
    mask = MATERIAL_MASK.STATIC,
    ridgeAxis = 'x',
    overhang = 2.0
  ) {
    const hw = widthX * 0.5 + overhang;
    const hd = depthZ * 0.5 + overhang;
    const y0 = cy - heightY * 0.5;
    const y1 = cy + heightY * 0.5;
    const ctr = [cx, cy - heightY * 0.1, cz];

    if (ridgeAxis === 'z') {
      const r0 = [cx, y1, cz - hd];
      const r1 = [cx, y1, cz + hd];
      const e00 = [cx - hw, y0, cz - hd];
      const e10 = [cx + hw, y0, cz - hd];
      const e11 = [cx + hw, y0, cz + hd];
      const e01 = [cx - hw, y0, cz + hd];

      this._addOutwardQuad(e00, e01, r1, r0, ctr, color, mask); // -X slope
      this._addOutwardQuad(r0, r1, e11, e10, ctr, color, mask); // +X slope
      this._addOutwardTri(e10, e00, r0, ctr, color, mask);      // -Z gable
      this._addOutwardTri(e01, e11, r1, ctr, color, mask);      // +Z gable
      this._addOutwardQuad(e01, e00, e10, e11, ctr, color, mask); // Bottom
    } else {
      const r0 = [cx - hw, y1, cz];
      const r1 = [cx + hw, y1, cz];
      const e00 = [cx - hw, y0, cz - hd];
      const e10 = [cx + hw, y0, cz - hd];
      const e11 = [cx + hw, y0, cz + hd];
      const e01 = [cx - hw, y0, cz + hd];

      this._addOutwardQuad(e00, r0, r1, e10, ctr, color, mask); // -Z slope
      this._addOutwardQuad(r0, e01, e11, r1, ctr, color, mask); // +Z slope
      this._addOutwardTri(e00, e01, r0, ctr, color, mask);      // -X gable
      this._addOutwardTri(e11, e10, r1, ctr, color, mask);      // +X gable
      this._addOutwardQuad(e01, e00, e10, e11, ctr, color, mask); // Bottom
    }
    return this;
  }

  /**
   * Appends a 4-sloped hipped/pyramidal roof centered at `(cx, cy, cz)`.
   */
  addHipRoof(
    cx,
    cy,
    cz,
    widthX,
    heightY,
    depthZ,
    color = [0.35, 0.5, 0.45],
    mask = MATERIAL_MASK.STATIC,
    ridgeShrink = 0.42,
    overhang = 2.0
  ) {
    const bw = widthX + overhang * 2;
    const bd = depthZ + overhang * 2;
    const tw = bw >= bd ? Math.max(2, bw * ridgeShrink) : Math.max(2, bw * 0.14);
    const td = bd > bw ? Math.max(2, bd * ridgeShrink) : Math.max(2, bd * 0.14);
    return this.addTaperedBox(cx, cy, cz, bw, bd, tw, td, heightY, color, mask);
  }

  /**
   * Appends a closed faceted UV sphere/ellipsoid centered at `(cx, cy, cz)`.
   */
  addSphere(
    cx,
    cy,
    cz,
    rx,
    ry = rx,
    rz = rx,
    latSegs = 8,
    lonSegs = 12,
    color = [0.9, 0.9, 0.9],
    mask = MATERIAL_MASK.STATIC
  ) {
    const lats = Math.max(3, Math.floor(latSegs));
    const lons = Math.max(4, Math.floor(lonSegs));
    const grid = [];

    for (let i = 0; i <= lats; i += 1) {
      const phi = (i / lats) * Math.PI;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      const row = [];
      for (let j = 0; j < lons; j += 1) {
        const theta = (j / lons) * TWO_PI;
        row.push([
          cx + rx * sinP * Math.cos(theta),
          cy + ry * cosP,
          cz - rz * sinP * Math.sin(theta),
        ]);
      }
      grid.push(row);
    }

    for (let i = 0; i < lats; i += 1) {
      for (let j = 0; j < lons; j += 1) {
        const nj = (j + 1) % lons;
        const p00 = grid[i][j];
        const p01 = grid[i][nj];
        const p10 = grid[i + 1][j];
        const p11 = grid[i + 1][nj];

        if (i === 0) {
          this.addTri(p00, p10, p11, color, mask);
        } else if (i === lats - 1) {
          this.addTri(p00, p10, p01, color, mask);
        } else {
          this.addQuad(p00, p10, p11, p01, color, mask);
        }
      }
    }
    return this;
  }

  /**
   * Appends a closed torus ring centered at `(cx, cy, cz)` lying perpendicular to `axis`.
   */
  addTorusOrRing(
    cx,
    cy,
    cz,
    majorR,
    minorR,
    majorSegs = 18,
    minorSegs = 8,
    color = [0.9, 0.9, 0.9],
    mask = MATERIAL_MASK.STATIC,
    axis = 'y'
  ) {
    const uSegs = Math.max(6, Math.floor(majorSegs));
    const vSegs = Math.max(4, Math.floor(minorSegs));

    let rotMat = null;
    if (axis === 'x') {
      rotMat = mat4RotationZ(-Math.PI * 0.5);
    } else if (axis === 'z') {
      rotMat = mat4RotationX(Math.PI * 0.5);
    }
    const baseMat = mat4TRS(cx, cy, cz);
    this.pushMatrix(rotMat ? mat4Multiply(baseMat, rotMat) : baseMat);

    const rings = [];
    for (let i = 0; i < uSegs; i += 1) {
      const u = (i / uSegs) * TWO_PI;
      const cu = Math.cos(u);
      const su = Math.sin(u);
      const ring = [];
      for (let j = 0; j < vSegs; j += 1) {
        const v = (j / vSegs) * TWO_PI;
        const rad = majorR + minorR * Math.cos(v);
        ring.push([rad * cu, minorR * Math.sin(v), -rad * su]);
      }
      rings.push(ring);
    }

    for (let i = 0; i < uSegs; i += 1) {
      const ni = (i + 1) % uSegs;
      for (let j = 0; j < vSegs; j += 1) {
        const nj = (j + 1) % vSegs;
        this.addQuad(rings[i][j], rings[ni][j], rings[ni][nj], rings[i][nj], color, mask);
      }
    }

    this.popMatrix();
    return this;
  }

  /**
   * Appends a closed faceted hexagonal dome sitting on base `cy` rising to `cy + height`.
   */
  addHexDome(
    cx,
    cy,
    cz,
    radius,
    height = radius,
    rings = 3,
    color = [0.7, 0.9, 1.0],
    mask = MATERIAL_MASK.PRIMARY,
    sides = 6
  ) {
    const segs = Math.max(6, Math.floor(sides));
    const numRings = Math.max(2, Math.floor(rings));
    const levels = [];

    for (let r = 0; r < numRings; r += 1) {
      const elev = (r / numRings) * (Math.PI * 0.46);
      const rad = radius * Math.cos(elev);
      const y = cy + height * Math.sin(elev);
      const row = [];
      for (let s = 0; s < segs; s += 1) {
        const a = (s / segs) * TWO_PI;
        row.push([cx + rad * Math.cos(a), y, cz - rad * Math.sin(a)]);
      }
      levels.push(row);
    }

    const apex = [cx, cy + height, cz];
    const baseCenter = [cx, cy, cz];

    for (let r = 0; r < numRings - 1; r += 1) {
      for (let s = 0; s < segs; s += 1) {
        const ns = (s + 1) % segs;
        this.addQuad(levels[r][s], levels[r][ns], levels[r + 1][ns], levels[r + 1][s], color, mask);
      }
    }

    const topRow = levels[numRings - 1];
    for (let s = 0; s < segs; s += 1) {
      const ns = (s + 1) % segs;
      this.addTri(topRow[s], topRow[ns], apex, color, mask);
      // Close base cap for watertight solidity
      this.addTri(baseCenter, levels[0][ns], levels[0][s], color, mask);
    }
    return this;
  }

  /**
   * Finalizes buffers, computes angle-weighted position-welded `smoothNormals`
   * (so inverted-hull outline extrusion never splits sharp box/cylinder seams),
   * and returns the WebGL2-ready mesh object.
   */
  build() {
    const vertexCount = this._pos.length / 3;
    const indexCount = this._idx.length;

    const positions = new Float32Array(this._pos);
    const normals = new Float32Array(this._norm);
    const colors = new Float32Array(this._col);
    const uvs = new Float32Array(this._uv);
    const indices = new Uint32Array(this._idx);
    const smoothNormals = new Float32Array(positions.length);

    // 1. Compute bounding box & group vertices by quantized millimeter coordinate.
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    const keyByVertex = new Array(vertexCount);
    const smoothAccum = new Map();

    for (let i = 0; i < vertexCount; i += 1) {
      const x = positions[i * 3];
      const y = positions[i * 3 + 1];
      const z = positions[i * 3 + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;

      const qx = Math.round(x * 1000);
      const qy = Math.round(y * 1000);
      const qz = Math.round(z * 1000);
      const key = `${qx},${qy},${qz}`;
      keyByVertex[i] = key;
      if (!smoothAccum.has(key)) {
        smoothAccum.set(key, [0, 0, 0]);
      }
    }

    // 2. Accumulate interior-angle-weighted face normals per welded vertex position.
    for (let t = 0; t < indexCount; t += 3) {
      const i0 = indices[t];
      const i1 = indices[t + 1];
      const i2 = indices[t + 2];

      const p0x = positions[i0 * 3], p0y = positions[i0 * 3 + 1], p0z = positions[i0 * 3 + 2];
      const p1x = positions[i1 * 3], p1y = positions[i1 * 3 + 1], p1z = positions[i1 * 3 + 2];
      const p2x = positions[i2 * 3], p2y = positions[i2 * 3 + 1], p2z = positions[i2 * 3 + 2];

      const nx = normals[i0 * 3];
      const ny = normals[i0 * 3 + 1];
      const nz = normals[i0 * 3 + 2];

      const triVerts = [
        [i0, p1x - p0x, p1y - p0y, p1z - p0z, p2x - p0x, p2y - p0y, p2z - p0z],
        [i1, p2x - p1x, p2y - p1y, p2z - p1z, p0x - p1x, p0y - p1y, p0z - p1z],
        [i2, p0x - p2x, p0y - p2y, p0z - p2z, p1x - p2x, p1y - p2y, p1z - p2z],
      ];

      for (let k = 0; k < 3; k += 1) {
        const [vi, ax, ay, az, bx, by, bz] = triVerts[k];
        const la = Math.hypot(ax, ay, az);
        const lb = Math.hypot(bx, by, bz);
        let angle = 1.0;
        if (la > 1e-8 && lb > 1e-8) {
          const cosA = Math.max(-1, Math.min(1, (ax * bx + ay * by + az * bz) / (la * lb)));
          angle = Math.acos(cosA);
        }
        const acc = smoothAccum.get(keyByVertex[vi]);
        acc[0] += nx * angle;
        acc[1] += ny * angle;
        acc[2] += nz * angle;
      }
    }

    // 3. Normalize welded smooth normals (falling back to face normal if opposing faces cancel).
    for (let i = 0; i < vertexCount; i += 1) {
      const acc = smoothAccum.get(keyByVertex[i]);
      const len = Math.hypot(acc[0], acc[1], acc[2]);
      if (len > 1e-6) {
        smoothNormals[i * 3] = acc[0] / len;
        smoothNormals[i * 3 + 1] = acc[1] / len;
        smoothNormals[i * 3 + 2] = acc[2] / len;
      } else {
        smoothNormals[i * 3] = normals[i * 3];
        smoothNormals[i * 3 + 1] = normals[i * 3 + 1];
        smoothNormals[i * 3 + 2] = normals[i * 3 + 2];
      }
    }

    if (vertexCount === 0) {
      minX = minY = minZ = 0;
      maxX = maxY = maxZ = 0;
    }

    return {
      positions,
      normals,
      smoothNormals,
      colors,
      uvs,
      indices,
      vertexCount,
      indexCount,
      bounds: {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      },
    };
  }
}

// ============================================================================
// 8 Collectible 3D Tank Models
// ============================================================================

const C_PRI = [1.0, 1.0, 1.0];
const C_PRI_DARK = [0.85, 0.85, 0.88];
const C_PRI_MID = [0.93, 0.93, 0.95];
const C_SEC = [1.0, 1.0, 1.0];
const C_SEC_DARK = [0.86, 0.86, 0.88];
const C_TRACK = [0.18, 0.20, 0.24];
const C_TRACK_RIB = [0.26, 0.29, 0.34];
const C_STEEL = [0.34, 0.38, 0.45];
const C_STEEL_DARK = [0.22, 0.25, 0.31];
const C_STEEL_BRIGHT = [0.56, 0.62, 0.70];
const C_GLOW_WARM = [1.0, 0.94, 0.68];
const C_GLOW_CYAN = [0.42, 0.90, 1.0];
const C_GLOW_GOLD = [1.0, 0.86, 0.28];

/**
 * Adds a chunky stylized armored track pod along X at `zPos` sitting flush on `Y = 0`.
 */
function addTrackPod(b, zPos, length, width, height, wheelCount = 4, skirtColor = C_PRI_DARK, skirtMask = MATERIAL_MASK.PRIMARY) {
  const trackH = height * 0.78;
  // Main lower rubber/steel track body sitting on Y = 0
  b.addBeveledBox(0, trackH * 0.5, zPos, length, trackH, width * 0.88, Math.min(1.4, trackH * 0.28), C_TRACK, MATERIAL_MASK.STATIC);

  // Road wheel hubs recessed along outer track face
  const sideSign = zPos >= 0 ? 1 : -1;
  const wheelSpan = length * 0.66;
  const wheelR = Math.min(trackH * 0.34, (wheelSpan / Math.max(2, wheelCount)) * 0.44);
  for (let i = 0; i < wheelCount; i += 1) {
    const t = wheelCount > 1 ? i / (wheelCount - 1) - 0.5 : 0;
    const wx = t * wheelSpan;
    b.addCylinder(wx, wheelR + 0.5, zPos + sideSign * (width * 0.36), wheelR, wheelR, 1.4, 8, C_STEEL_BRIGHT, MATERIAL_MASK.METALLIC, 'z');
  }

  // Top fender / armored side skirt overhanging track
  const skirtH = height * 0.40;
  b.addBeveledBox(0, height - skirtH * 0.5, zPos, length + 1.4, skirtH, width * 1.06, 0.8, skirtColor, skirtMask);
}

function buildVanguardTank() {
  const hull = new MeshBuilder();
  const turret = new MeshBuilder();
  const barrel = new MeshBuilder();

  // Tracks & reactive side skirts
  addTrackPod(hull, -9.2, 26.5, 5.2, 7.0, 4, C_PRI_DARK, MATERIAL_MASK.PRIMARY);
  addTrackPod(hull, 9.2, 26.5, 5.2, 7.0, 4, C_PRI_DARK, MATERIAL_MASK.PRIMARY);

  // Reactive side armor plates along skirts
  for (const s of [-1, 1]) {
    for (let i = -1; i <= 1; i += 1) {
      hull.addBeveledBox(i * 6.8, 5.4, s * 12.1, 5.6, 3.0, 1.1, 0.3, C_SEC, MATERIAL_MASK.SECONDARY);
    }
  }

  // Sloped modern MBT main body
  hull.addTaperedBox(-0.5, 5.8, 0, 26.0, 14.2, 21.0, 13.0, 6.4, C_PRI, MATERIAL_MASK.PRIMARY, -1.2, 0);
  // Crisp front sloped glacis wedge
  hull.withTransform(12.2, 4.8, 0, 0, 0, -0.34, 1, 1, 1, (b) => {
    b.addBeveledBox(0, 0, 0, 6.2, 2.8, 12.6, 0.5, C_PRI_MID, MATERIAL_MASK.PRIMARY);
  });
  // Rear engine deck louvers & twin exhausts
  hull.addBeveledBox(-9.2, 8.9, 0, 6.2, 1.4, 10.4, 0.3, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  hull.addCylinder(-13.6, 6.2, -3.5, 1.1, 1.1, 2.2, 8, C_STEEL, MATERIAL_MASK.METALLIC, 'x');
  hull.addCylinder(-13.6, 6.2, 3.5, 1.1, 1.1, 2.2, 8, C_STEEL, MATERIAL_MASK.METALLIC, 'x');
  // Front headlights
  hull.addBeveledBox(13.1, 6.9, -7.2, 1.2, 1.4, 2.0, 0.2, C_GLOW_WARM, MATERIAL_MASK.EMISSIVE);
  hull.addBeveledBox(13.1, 6.9, 7.2, 1.2, 1.4, 2.0, 0.2, C_GLOW_WARM, MATERIAL_MASK.EMISSIVE);
  // Turret ring base collar
  hull.addCylinder(-0.5, 9.2, 0, 6.8, 6.4, 1.4, 12, C_STEEL_DARK, MATERIAL_MASK.METALLIC);

  // Turret (turret-pivot space, base socketed at y = -0.5)
  turret.addTaperedBox(0, 3.1, 0, 15.6, 13.6, 12.0, 10.4, 6.8, C_PRI, MATERIAL_MASK.PRIMARY, -1.0, 0);
  // Angular sloped front MBT cheek armor
  turret.withTransform(6.2, 3.0, -4.4, 0, 0.32, 0, 1, 1, 1, (b) => {
    b.addBeveledBox(0, 0, 0, 4.4, 4.8, 3.4, 0.4, C_SEC, MATERIAL_MASK.SECONDARY);
  });
  turret.withTransform(6.2, 3.0, 4.4, 0, -0.32, 0, 1, 1, 1, (b) => {
    b.addBeveledBox(0, 0, 0, 4.4, 4.8, 3.4, 0.4, C_SEC, MATERIAL_MASK.SECONDARY);
  });
  // Rear bustle stowage rack
  turret.addBeveledBox(-9.0, 3.8, 0, 4.2, 3.8, 9.6, 0.4, C_STEEL, MATERIAL_MASK.METALLIC);
  // Commander cupola + optic prism + whip antenna
  turret.addCylinder(-2.2, 7.3, -2.6, 2.5, 2.2, 2.0, 10, C_PRI_DARK, MATERIAL_MASK.PRIMARY);
  turret.addBeveledBox(2.4, 7.2, 2.5, 2.4, 1.6, 2.4, 0.25, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  turret.addBox(3.7, 7.3, 2.5, 0.4, 0.9, 1.6, C_GLOW_CYAN, MATERIAL_MASK.EMISSIVE);
  turret.addCylinder(-6.5, 11.0, -4.2, 0.35, 0.16, 10.2, 6, C_STEEL_BRIGHT, MATERIAL_MASK.METALLIC);
  // Gun mantlet housing
  turret.addBeveledBox(7.2, 3.4, 0, 4.2, 4.0, 5.2, 0.5, C_SEC_DARK, MATERIAL_MASK.SECONDARY);

  // Recoil barrel assembly
  const barrelY = 3.5;
  barrel.addCylinder(14.5, barrelY, 0, 1.45, 1.25, 15.5, 10, C_STEEL, MATERIAL_MASK.METALLIC, 'x');
  // Bore evacuator / fume extractor collar
  barrel.addCylinder(14.0, barrelY, 0, 2.1, 2.1, 4.2, 10, C_SEC, MATERIAL_MASK.SECONDARY, 'x');
  // Muzzle flange
  barrel.addCylinder(22.4, barrelY, 0, 1.65, 1.5, 1.8, 10, C_STEEL_DARK, MATERIAL_MASK.METALLIC, 'x');

  const turretPivot = [-0.5, 9.3, 0];
  const muzzleTurretLocal = [23.3, barrelY, 0];
  return {
    styleId: 'vanguard',
    hull: hull.build(),
    turret: turret.build(),
    barrelRecoilMesh: barrel.build(),
    turretPivot,
    muzzleTurretLocal,
    muzzleLocal: [turretPivot[0] + muzzleTurretLocal[0], turretPivot[1] + muzzleTurretLocal[1], turretPivot[2]],
    hullRadius: 13.5,
  };
}

function buildColossusTank() {
  const hull = new MeshBuilder();
  const turret = new MeshBuilder();
  const barrel = new MeshBuilder();

  // Heavy extra-wide twin armored track pods
  addTrackPod(hull, -10.5, 28.0, 6.2, 8.2, 5, C_SEC, MATERIAL_MASK.SECONDARY);
  addTrackPod(hull, 10.5, 28.0, 6.2, 8.2, 5, C_SEC, MATERIAL_MASK.SECONDARY);

  // Broad heavy fortress hull + sloped thick glacis
  hull.addBeveledBox(-0.5, 6.2, 0, 25.5, 8.4, 16.0, 1.2, C_PRI, MATERIAL_MASK.PRIMARY);
  hull.addTaperedBox(11.6, 5.5, 0, 6.0, 14.6, 3.0, 13.2, 6.0, C_PRI_MID, MATERIAL_MASK.PRIMARY, -1.5, 0);
  // Heavy tow bar + twin armored headlight pods
  hull.addBeveledBox(14.2, 3.4, 0, 1.6, 2.2, 12.0, 0.3, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  hull.addBeveledBox(12.8, 8.0, -5.8, 2.2, 1.8, 2.4, 0.3, C_STEEL, MATERIAL_MASK.METALLIC);
  hull.addBox(14.0, 8.0, -5.8, 0.4, 1.1, 1.6, C_GLOW_WARM, MATERIAL_MASK.EMISSIVE);
  hull.addBeveledBox(12.8, 8.0, 5.8, 2.2, 1.8, 2.4, 0.3, C_STEEL, MATERIAL_MASK.METALLIC);
  hull.addBox(14.0, 8.0, 5.8, 0.4, 1.1, 1.6, C_GLOW_WARM, MATERIAL_MASK.EMISSIVE);
  // Rear radiator vents
  hull.addBeveledBox(-11.0, 9.6, 0, 5.4, 2.2, 12.6, 0.4, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  // Heavy turret ring
  hull.addCylinder(-0.5, 10.5, 0, 8.0, 7.6, 1.4, 12, C_STEEL_DARK, MATERIAL_MASK.METALLIC);

  // Wide octagonal armored turret + rear ammo bustle
  turret.addPrism(0, 3.6, 0, 9.4, 7.4, 8, C_PRI, MATERIAL_MASK.PRIMARY, Math.PI / 8, 8.2);
  // Armored brow collar & rear ammo bustle
  turret.addPrism(0, 7.4, 0, 7.6, 1.4, 8, C_SEC, MATERIAL_MASK.SECONDARY, Math.PI / 8, 6.8);
  turret.addBeveledBox(-8.6, 4.0, 0, 5.6, 5.6, 11.8, 0.6, C_PRI_DARK, MATERIAL_MASK.PRIMARY);
  turret.addBeveledBox(-11.3, 4.0, 0, 1.0, 3.6, 9.2, 0.2, C_SEC, MATERIAL_MASK.SECONDARY);
  // Dual top hatches
  turret.addCylinder(-1.0, 8.4, -3.0, 2.2, 2.0, 1.2, 8, C_STEEL, MATERIAL_MASK.METALLIC);
  turret.addCylinder(-1.0, 8.4, 3.0, 2.2, 2.0, 1.2, 8, C_STEEL, MATERIAL_MASK.METALLIC);
  // Heavy mantlet
  turret.addBeveledBox(8.2, 3.8, 0, 4.6, 5.2, 7.0, 0.6, C_SEC_DARK, MATERIAL_MASK.SECONDARY);

  // Heavy twin-flange muzzle-brake cannon
  const barrelY = 4.0;
  barrel.addCylinder(12.2, barrelY, 0, 2.2, 2.0, 5.8, 10, C_STEEL_DARK, MATERIAL_MASK.METALLIC, 'x');
  barrel.addCylinder(17.4, barrelY, 0, 1.75, 1.65, 9.2, 10, C_STEEL, MATERIAL_MASK.METALLIC, 'x');
  // Twin-flange muzzle brake
  barrel.addBeveledBox(21.4, barrelY, 0, 1.4, 4.4, 4.6, 0.25, C_SEC, MATERIAL_MASK.SECONDARY);
  barrel.addBeveledBox(23.2, barrelY, 0, 1.4, 4.6, 4.8, 0.25, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  barrel.addCylinder(22.3, barrelY, 0, 1.5, 1.5, 2.4, 8, C_STEEL, MATERIAL_MASK.METALLIC, 'x');

  const turretPivot = [-0.5, 10.6, 0];
  const muzzleTurretLocal = [24.0, barrelY, 0];
  return {
    styleId: 'colossus',
    hull: hull.build(),
    turret: turret.build(),
    barrelRecoilMesh: barrel.build(),
    turretPivot,
    muzzleTurretLocal,
    muzzleLocal: [turretPivot[0] + muzzleTurretLocal[0], turretPivot[1] + muzzleTurretLocal[1], turretPivot[2]],
    hullRadius: 14.0,
  };
}

function buildViperTank() {
  const hull = new MeshBuilder();
  const turret = new MeshBuilder();
  const barrel = new MeshBuilder();

  // Sleek low flared outrigger track pods
  addTrackPod(hull, -9.0, 24.5, 4.6, 5.4, 4, C_SEC, MATERIAL_MASK.SECONDARY);
  addTrackPod(hull, 9.0, 24.5, 4.6, 5.4, 4, C_SEC, MATERIAL_MASK.SECONDARY);

  // Low-slung wedge speedster hull tapering sharply to an aggressive front nose
  hull.addTaperedBox(-1.0, 4.4, 0, 27.0, 13.5, 22.0, 11.4, 5.6, C_PRI, MATERIAL_MASK.PRIMARY, -1.6, 0);
  // Pointed aerodynamic front splitter nose
  hull.addTaperedBox(12.2, 3.3, 0, 7.6, 11.8, 3.0, 6.2, 3.6, C_PRI_MID, MATERIAL_MASK.PRIMARY, -1.8, 0);
  // Twin racing stripes along nose
  hull.addBeveledBox(8.2, 6.2, -2.5, 10.0, 0.8, 1.5, 0.15, C_SEC, MATERIAL_MASK.SECONDARY);
  hull.addBeveledBox(8.2, 6.2, 2.5, 10.0, 0.8, 1.5, 0.15, C_SEC, MATERIAL_MASK.SECONDARY);
  // Twin rear jet booster thrusters with glowing vents
  for (const s of [-1, 1]) {
    hull.addCylinder(-14.2, 4.6, s * 4.4, 2.3, 1.9, 5.2, 10, C_STEEL_DARK, MATERIAL_MASK.METALLIC, 'x');
    hull.addCylinder(-16.7, 4.6, s * 4.4, 1.5, 1.5, 0.9, 10, C_GLOW_CYAN, MATERIAL_MASK.EMISSIVE, 'x');
  }
  hull.addCylinder(-2.2, 7.2, 0, 5.6, 5.2, 1.0, 10, C_STEEL_DARK, MATERIAL_MASK.METALLIC);

  // Streamlined swept teardrop sniper turret
  turret.addTaperedBox(-0.8, 2.4, 0, 16.5, 11.2, 11.5, 7.4, 5.2, C_PRI, MATERIAL_MASK.PRIMARY, -1.8, 0);
  // Swept rear aero winglets
  for (const s of [-1, 1]) {
    turret.withTransform(-5.8, 3.6, s * 5.8, s * 0.25, s * -0.22, 0, 1, 1, 1, (b) => {
      b.addBeveledBox(0, 0, 0, 7.5, 1.3, 3.4, 0.25, C_SEC, MATERIAL_MASK.SECONDARY);
    });
  }
  // Glowing visor sensor slit on turret front
  turret.addBeveledBox(5.8, 3.2, 0, 2.2, 1.1, 5.4, 0.18, C_GLOW_CYAN, MATERIAL_MASK.EMISSIVE);
  // Low sleek gun housing
  turret.addBeveledBox(7.2, 2.5, 0, 4.6, 2.8, 3.8, 0.4, C_STEEL_DARK, MATERIAL_MASK.METALLIC);

  // Extra-long slender rail-sniper barrel with cooling rails & glowing tip
  const barrelY = 2.6;
  barrel.addCylinder(17.5, barrelY, 0, 1.1, 0.85, 19.5, 10, C_STEEL, MATERIAL_MASK.METALLIC, 'x');
  barrel.addBeveledBox(15.5, barrelY + 1.0, 0, 12.0, 0.7, 1.0, 0.12, C_SEC, MATERIAL_MASK.SECONDARY);
  barrel.addBeveledBox(15.5, barrelY - 1.0, 0, 12.0, 0.7, 1.0, 0.12, C_SEC, MATERIAL_MASK.SECONDARY);
  barrel.addCylinder(26.8, barrelY, 0, 1.15, 1.15, 1.4, 8, C_GLOW_CYAN, MATERIAL_MASK.EMISSIVE, 'x');

  const turretPivot = [-2.2, 7.3, 0];
  const muzzleTurretLocal = [27.6, barrelY, 0];
  return {
    styleId: 'viper',
    hull: hull.build(),
    turret: turret.build(),
    barrelRecoilMesh: barrel.build(),
    turretPivot,
    muzzleTurretLocal,
    muzzleLocal: [turretPivot[0] + muzzleTurretLocal[0], turretPivot[1] + muzzleTurretLocal[1], turretPivot[2]],
    hullRadius: 13.0,
  };
}

function buildMortarTank() {
  const hull = new MeshBuilder();
  const turret = new MeshBuilder();
  const barrel = new MeshBuilder();

  // Compact stocky siege treads
  addTrackPod(hull, -9.2, 23.5, 5.6, 7.4, 4, C_PRI_DARK, MATERIAL_MASK.PRIMARY);
  addTrackPod(hull, 9.2, 23.5, 5.6, 7.4, 4, C_PRI_DARK, MATERIAL_MASK.PRIMARY);

  // Chunky tall compact siege hull
  hull.addBeveledBox(0.2, 5.8, 0, 22.5, 7.4, 14.2, 1.0, C_PRI, MATERIAL_MASK.PRIMARY);
  // Heavy front bulldozer bumper bar
  hull.addBeveledBox(12.0, 4.4, 0, 2.4, 4.0, 15.6, 0.4, C_SEC, MATERIAL_MASK.SECONDARY);
  // Twin rear hydraulic stabilizer spades planted toward ground
  for (const s of [-1, 1]) {
    hull.withTransform(-13.2, 3.6, s * 6.4, 0, 0, 0.48, 1, 1, 1, (b) => {
      b.addBeveledBox(0, 0, 0, 2.0, 6.2, 4.4, 0.25, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
    });
    hull.addBeveledBox(-14.8, 1.0, s * 6.4, 2.4, 2.0, 4.8, 0.25, C_SEC, MATERIAL_MASK.SECONDARY);
  }
  hull.addCylinder(-1.2, 9.4, 0, 6.8, 6.4, 1.2, 10, C_STEEL_DARK, MATERIAL_MASK.METALLIC);

  // Tall boxy armored casemate turret
  turret.addBeveledBox(0, 4.4, 0, 14.8, 9.2, 13.8, 0.9, C_PRI, MATERIAL_MASK.PRIMARY);
  // Armored side cheek plates
  for (const s of [-1, 1]) {
    turret.addBeveledBox(-0.5, 4.8, s * 7.2, 11.4, 6.2, 1.0, 0.25, C_SEC, MATERIAL_MASK.SECONDARY);
  }
  // Top loader hatch + tall binoculars periscope
  turret.addCylinder(-2.6, 9.4, 2.4, 3.0, 2.8, 1.4, 10, C_STEEL, MATERIAL_MASK.METALLIC);
  turret.addCylinder(3.2, 10.6, -3.2, 0.9, 0.8, 3.6, 8, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  turret.addBeveledBox(3.8, 12.2, -3.2, 2.2, 1.6, 3.2, 0.25, C_SEC, MATERIAL_MASK.SECONDARY);
  turret.addBox(5.0, 12.2, -3.2, 0.35, 0.9, 2.2, C_GLOW_WARM, MATERIAL_MASK.EMISSIVE);
  // Heavy recoil cradle housing
  turret.addBeveledBox(7.8, 4.6, 0, 3.8, 5.4, 6.4, 0.4, C_STEEL_DARK, MATERIAL_MASK.METALLIC);

  // Stubby wide-bore howitzer barrel with hydraulic recoil cylinder & muzzle collar
  const barrelY = 4.9;
  barrel.addCylinder(13.6, barrelY, 0, 2.55, 2.35, 10.2, 12, C_STEEL, MATERIAL_MASK.METALLIC, 'x');
  // Underslung recoil recuperator tube
  barrel.addCylinder(12.0, barrelY - 2.4, 0, 1.2, 1.2, 7.2, 8, C_STEEL_DARK, MATERIAL_MASK.METALLIC, 'x');
  // Thick banded muzzle collar
  barrel.addCylinder(18.6, barrelY, 0, 3.05, 2.95, 2.4, 12, C_SEC, MATERIAL_MASK.SECONDARY, 'x');

  const turretPivot = [-1.2, 9.4, 0];
  const muzzleTurretLocal = [19.9, barrelY, 0];
  return {
    styleId: 'mortar',
    hull: hull.build(),
    turret: turret.build(),
    barrelRecoilMesh: barrel.build(),
    turretPivot,
    muzzleTurretLocal,
    muzzleLocal: [turretPivot[0] + muzzleTurretLocal[0], turretPivot[1] + muzzleTurretLocal[1], turretPivot[2]],
    hullRadius: 13.5,
  };
}

function buildPrismTank() {
  const hull = new MeshBuilder();
  const turret = new MeshBuilder();
  const barrel = new MeshBuilder();

  // Hovering hexagonal sci-fi anti-grav chassis elevated cleanly above Y = 2.6!
  hull.addPrism(0, 5.8, 0, 14.0, 5.8, 6, C_PRI, MATERIAL_MASK.PRIMARY, 0, 11.4);
  // Lower beveled hover-skirt ring
  hull.addPrism(0, 3.2, 0, 12.2, 1.4, 6, C_STEEL_DARK, MATERIAL_MASK.METALLIC, 0, 13.6);
  // Glowing underside anti-grav core + 3 hover-pad rings
  hull.addCylinder(0, 2.5, 0, 4.6, 5.4, 0.9, 6, C_GLOW_CYAN, MATERIAL_MASK.EMISSIVE);
  for (let i = 0; i < 3; i += 1) {
    const a = (i / 3) * TWO_PI + Math.PI / 6;
    hull.addCylinder(Math.cos(a) * 8.0, 2.6, -Math.sin(a) * 8.0, 2.2, 2.6, 0.8, 6, C_GLOW_CYAN, MATERIAL_MASK.EMISSIVE);
  }
  // 4 angled sci-fi energy stabilizer fins around hull
  for (const s of [-1, 1]) {
    hull.withTransform(-4.5, 6.2, s * 10.6, s * -0.25, s * -0.35, 0, 1, 1, 1, (b) => {
      b.addBeveledBox(0, 0, 0, 8.8, 1.6, 4.0, 0.3, C_SEC, MATERIAL_MASK.SECONDARY);
    });
    hull.withTransform(6.5, 5.8, s * 8.6, s * -0.18, s * 0.42, 0, 1, 1, 1, (b) => {
      b.addBeveledBox(0, 0, 0, 7.2, 1.5, 3.0, 0.25, C_SEC, MATERIAL_MASK.SECONDARY);
    });
  }
  // Glowing central hover-spindle linking hull to floating diamond turret
  hull.addCylinder(0, 9.7, 0, 3.0, 2.4, 2.4, 6, C_GLOW_CYAN, MATERIAL_MASK.EMISSIVE);

  // Floating hexagonal/diamond crystal turret
  turret.addPrism(0, 2.6, 0, 8.0, 5.0, 6, C_PRI, MATERIAL_MASK.PRIMARY, 0, 5.8);
  turret.addPrism(0, 0.1, 0, 5.2, 1.4, 6, C_SEC, MATERIAL_MASK.SECONDARY, 0, 7.6);
  // Top glowing energy crystal core
  turret.addCone(0, 6.2, 0, 3.6, 2.8, 6, C_GLOW_CYAN, MATERIAL_MASK.EMISSIVE);
  // Forked railgun breech mount
  turret.addBeveledBox(6.8, 2.8, 0, 4.4, 3.8, 4.8, 0.45, C_SEC, MATERIAL_MASK.SECONDARY);

  // Forked twin-prong electromagnetic railgun barrel with glowing plasma core
  const barrelY = 2.8;
  barrel.addBeveledBox(15.2, barrelY + 1.35, 0, 16.5, 1.2, 1.6, 0.2, C_STEEL_BRIGHT, MATERIAL_MASK.METALLIC);
  barrel.addBeveledBox(15.2, barrelY - 1.35, 0, 16.5, 1.2, 1.6, 0.2, C_STEEL_BRIGHT, MATERIAL_MASK.METALLIC);
  // Side rail clamps
  barrel.addBeveledBox(11.5, barrelY, 0, 2.4, 4.0, 2.8, 0.25, C_SEC, MATERIAL_MASK.SECONDARY);
  // Central glowing plasma rail channel
  barrel.addBox(15.6, barrelY, 0, 15.0, 0.9, 0.9, C_GLOW_CYAN, MATERIAL_MASK.EMISSIVE);

  const turretPivot = [0, 10.6, 0];
  const muzzleTurretLocal = [23.8, barrelY, 0];
  return {
    styleId: 'prism',
    hull: hull.build(),
    turret: turret.build(),
    barrelRecoilMesh: barrel.build(),
    turretPivot,
    muzzleTurretLocal,
    muzzleLocal: [turretPivot[0] + muzzleTurretLocal[0], turretPivot[1] + muzzleTurretLocal[1], turretPivot[2]],
    hullRadius: 13.5,
  };
}

function buildDieselTank() {
  const hull = new MeshBuilder();
  const turret = new MeshBuilder();
  const barrel = new MeshBuilder();

  // High-arched retro scale-model armored track frames
  addTrackPod(hull, -8.8, 25.5, 5.2, 8.0, 5, C_PRI_DARK, MATERIAL_MASK.PRIMARY);
  addTrackPod(hull, 8.8, 25.5, 5.2, 8.0, 5, C_PRI_DARK, MATERIAL_MASK.PRIMARY);

  // Classic retro sloped riveted hull
  hull.addBeveledBox(0, 6.2, 0, 23.0, 7.2, 13.2, 0.9, C_PRI, MATERIAL_MASK.PRIMARY);
  hull.addTaperedBox(10.8, 5.2, 0, 5.2, 12.6, 2.6, 11.4, 5.4, C_PRI_MID, MATERIAL_MASK.PRIMARY, -1.2, 0);
  // Cute single vintage round headlight
  hull.addCylinder(11.8, 8.2, -3.4, 1.35, 1.35, 1.6, 8, C_STEEL_DARK, MATERIAL_MASK.METALLIC, 'x');
  hull.addCylinder(12.6, 8.2, -3.4, 1.05, 1.05, 0.4, 8, C_GLOW_WARM, MATERIAL_MASK.EMISSIVE, 'x');
  // Twin iconic cylindrical rear fuel drums + stowage rack
  hull.addCylinder(-13.0, 7.2, -3.6, 2.2, 2.2, 5.6, 10, C_SEC, MATERIAL_MASK.SECONDARY, 'z');
  hull.addCylinder(-13.0, 7.2, 3.6, 2.2, 2.2, 5.6, 10, C_SEC, MATERIAL_MASK.SECONDARY, 'z');
  hull.addBeveledBox(-10.2, 9.8, 0, 4.2, 1.2, 11.0, 0.2, C_STEEL, MATERIAL_MASK.METALLIC);
  hull.addCylinder(0.6, 9.8, 0, 6.6, 6.4, 1.0, 12, C_STEEL_DARK, MATERIAL_MASK.METALLIC);

  // Cast rounded dome turret (classic WWII miniature charm!)
  turret.addCylinder(0, 2.2, 0, 7.6, 7.2, 4.4, 12, C_PRI, MATERIAL_MASK.PRIMARY);
  turret.addHexDome(0, 4.1, 0, 7.2, 3.6, 3, C_PRI, MATERIAL_MASK.PRIMARY, 12);
  // Offset raised commander cupola hatch
  turret.addCylinder(-2.2, 7.4, -2.0, 2.6, 2.4, 2.0, 10, C_SEC, MATERIAL_MASK.SECONDARY);
  // Curved cast steel mantlet shield
  turret.addCylinder(6.8, 3.6, 0, 2.6, 2.6, 6.0, 10, C_STEEL, MATERIAL_MASK.METALLIC, 'z');

  // Classic tapered tank cannon with rounded muzzle bell
  const barrelY = 3.6;
  barrel.addCylinder(14.8, barrelY, 0, 1.65, 1.15, 15.0, 10, C_STEEL, MATERIAL_MASK.METALLIC, 'x');
  barrel.addCylinder(22.4, barrelY, 0, 1.65, 1.45, 1.8, 10, C_STEEL_DARK, MATERIAL_MASK.METALLIC, 'x');

  const turretPivot = [0.6, 9.8, 0];
  const muzzleTurretLocal = [23.3, barrelY, 0];
  return {
    styleId: 'diesel',
    hull: hull.build(),
    turret: turret.build(),
    barrelRecoilMesh: barrel.build(),
    turretPivot,
    muzzleTurretLocal,
    muzzleLocal: [turretPivot[0] + muzzleTurretLocal[0], turretPivot[1] + muzzleTurretLocal[1], turretPivot[2]],
    hullRadius: 13.0,
  };
}

function buildShogunTank() {
  const hull = new MeshBuilder();
  const turret = new MeshBuilder();
  const barrel = new MeshBuilder();

  // Heavy dark tracks tucked under layered samurai shoulder skirts
  addTrackPod(hull, -9.0, 26.0, 5.2, 6.8, 4, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  addTrackPod(hull, 9.0, 26.0, 5.2, 6.8, 4, C_STEEL_DARK, MATERIAL_MASK.METALLIC);

  // Layered lamellar shoulder armor skirts on left and right flanks
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i += 1) {
      const px = -7.8 + i * 7.8;
      hull.withTransform(px, 6.4, s * 11.4, s * 0.24, 0, 0, 1, 1, 1, (b) => {
        b.addBeveledBox(0, 0, 0, 6.8, 4.4, 1.6, 0.3, i === 1 ? C_SEC : C_PRI_DARK, i === 1 ? MATERIAL_MASK.SECONDARY : MATERIAL_MASK.PRIMARY);
      });
    }
  }

  // Stepped armored samurai command hull
  hull.addTaperedBox(-0.4, 5.8, 0, 25.8, 14.8, 20.8, 12.6, 6.8, C_PRI, MATERIAL_MASK.PRIMARY, -0.8, 0);
  // Crisp prow crest bumper + glowing visor optics
  hull.addBeveledBox(13.0, 5.0, 0, 3.0, 4.2, 12.4, 0.5, C_SEC, MATERIAL_MASK.SECONDARY);
  hull.addBox(14.5, 5.6, -3.2, 0.4, 0.9, 2.8, C_GLOW_GOLD, MATERIAL_MASK.EMISSIVE);
  hull.addBox(14.5, 5.6, 3.2, 0.4, 0.9, 2.8, C_GLOW_GOLD, MATERIAL_MASK.EMISSIVE);
  hull.addCylinder(-0.5, 9.4, 0, 7.0, 6.6, 1.2, 10, C_STEEL_DARK, MATERIAL_MASK.METALLIC);

  // Stepped Kabuto command turret
  turret.addTaperedBox(-0.4, 2.8, 0, 15.8, 14.4, 13.0, 11.8, 5.6, C_PRI, MATERIAL_MASK.PRIMARY, -0.6, 0);
  turret.addTaperedBox(-0.8, 6.4, 0, 11.8, 10.8, 8.4, 7.8, 2.6, C_SEC, MATERIAL_MASK.SECONDARY);
  // Iconic V-crest kuwagata horn ornament at front brow!
  for (const s of [-1, 1]) {
    turret.withTransform(5.2, 8.6, s * 3.2, s * -0.45, s * -0.25, -0.25, 1, 1, 1, (b) => {
      b.addBeveledBox(0, 0, 0, 2.2, 5.8, 1.2, 0.2, C_SEC, MATERIAL_MASK.SECONDARY);
    });
  }
  turret.addBeveledBox(6.2, 6.6, 0, 1.8, 2.2, 2.4, 0.25, C_GLOW_GOLD, MATERIAL_MASK.EMISSIVE);
  // Mini vertical battle-standard / antenna mast on rear-left
  turret.addCylinder(-6.2, 10.6, -4.6, 0.42, 0.35, 11.0, 6, C_STEEL_BRIGHT, MATERIAL_MASK.METALLIC);
  turret.addBeveledBox(-7.8, 13.2, -4.6, 3.4, 4.6, 0.7, 0.12, C_SEC, MATERIAL_MASK.SECONDARY);
  // Heavy armored gun mantlet
  turret.addBeveledBox(7.2, 3.6, 0, 4.2, 4.2, 6.2, 0.5, C_STEEL_DARK, MATERIAL_MASK.METALLIC);

  // Heavy reinforced octagonal-shrouded cannon
  const barrelY = 3.8;
  barrel.addCylinder(14.5, barrelY, 0, 1.65, 1.45, 15.0, 8, C_STEEL, MATERIAL_MASK.METALLIC, 'x');
  barrel.addCylinder(11.6, barrelY, 0, 2.3, 2.1, 4.8, 8, C_SEC, MATERIAL_MASK.SECONDARY, 'x');
  barrel.addCylinder(22.2, barrelY, 0, 2.0, 1.85, 2.2, 8, C_STEEL_DARK, MATERIAL_MASK.METALLIC, 'x');

  const turretPivot = [-0.5, 9.5, 0];
  const muzzleTurretLocal = [23.4, barrelY, 0];
  return {
    styleId: 'shogun',
    hull: hull.build(),
    turret: turret.build(),
    barrelRecoilMesh: barrel.build(),
    turretPivot,
    muzzleTurretLocal,
    muzzleLocal: [turretPivot[0] + muzzleTurretLocal[0], turretPivot[1] + muzzleTurretLocal[1], turretPivot[2]],
    hullRadius: 13.8,
  };
}

function buildAegisTank() {
  const hull = new MeshBuilder();
  const turret = new MeshBuilder();
  const barrel = new MeshBuilder();

  // Tucked heavy armored treads
  addTrackPod(hull, -9.6, 25.0, 5.4, 7.2, 4, C_PRI_DARK, MATERIAL_MASK.PRIMARY);
  addTrackPod(hull, 9.6, 25.0, 5.4, 7.2, 4, C_PRI_DARK, MATERIAL_MASK.PRIMARY);

  // Broad hexagonal bulwark hull
  hull.addPrism(-1.0, 5.6, 0, 14.4, 7.4, 6, C_PRI, MATERIAL_MASK.PRIMARY, 0, 12.6);

  // Signature curved 3-facet front bulldozer / riot-shield prow!
  hull.withTransform(13.6, 5.2, 0, 0, 0, -0.22, 1, 1, 1, (b) => {
    b.addBeveledBox(0, 0, 0, 2.6, 8.4, 13.0, 0.45, C_SEC, MATERIAL_MASK.SECONDARY);
    b.addBeveledBox(0.5, -3.4, 0, 2.2, 2.0, 14.2, 0.3, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
    // Central glowing shield emblem bar
    b.addBox(1.4, 0.6, 0, 0.45, 3.8, 2.2, C_GLOW_CYAN, MATERIAL_MASK.EMISSIVE);
  });
  for (const s of [-1, 1]) {
    hull.withTransform(11.6, 5.0, s * 9.2, 0, s * 0.48, -0.20, 1, 1, 1, (b) => {
      b.addBeveledBox(0, 0, 0, 2.4, 7.8, 7.2, 0.4, C_SEC_DARK, MATERIAL_MASK.SECONDARY);
    });
  }
  hull.addCylinder(-1.2, 9.5, 0, 7.4, 7.0, 1.2, 12, C_STEEL_DARK, MATERIAL_MASK.METALLIC);

  // Compact smooth heavy dome turret with dual optic sensors
  turret.addCylinder(0, 2.2, 0, 8.2, 7.6, 4.4, 12, C_PRI, MATERIAL_MASK.PRIMARY);
  turret.addHexDome(0, 4.2, 0, 7.6, 3.8, 3, C_PRI, MATERIAL_MASK.PRIMARY, 12);
  // Heavy armored brow collar
  turret.addBeveledBox(5.6, 4.8, 0, 4.2, 2.6, 8.8, 0.4, C_SEC, MATERIAL_MASK.SECONDARY);
  // Dual glowing optic sensor lenses
  turret.addCylinder(7.6, 4.9, -2.3, 1.0, 1.0, 0.8, 8, C_GLOW_CYAN, MATERIAL_MASK.EMISSIVE, 'x');
  turret.addCylinder(7.6, 4.9, 2.3, 1.0, 1.0, 0.8, 8, C_GLOW_CYAN, MATERIAL_MASK.EMISSIVE, 'x');
  // Thick mantlet
  turret.addBeveledBox(7.2, 3.0, 0, 4.0, 4.0, 6.0, 0.5, C_STEEL_DARK, MATERIAL_MASK.METALLIC);

  // Reinforced short heavy defense cannon
  const barrelY = 3.2;
  barrel.addCylinder(12.2, barrelY, 0, 2.2, 2.0, 6.2, 10, C_SEC, MATERIAL_MASK.SECONDARY, 'x');
  barrel.addCylinder(17.2, barrelY, 0, 1.75, 1.65, 6.8, 10, C_STEEL, MATERIAL_MASK.METALLIC, 'x');
  barrel.addCylinder(20.6, barrelY, 0, 2.25, 2.15, 2.0, 10, C_STEEL_DARK, MATERIAL_MASK.METALLIC, 'x');

  const turretPivot = [-1.2, 9.8, 0];
  const muzzleTurretLocal = [21.7, barrelY, 0];
  return {
    styleId: 'aegis',
    hull: hull.build(),
    turret: turret.build(),
    barrelRecoilMesh: barrel.build(),
    turretPivot,
    muzzleTurretLocal,
    muzzleLocal: [turretPivot[0] + muzzleTurretLocal[0], turretPivot[1] + muzzleTurretLocal[1], turretPivot[2]],
    hullRadius: 14.0,
  };
}

const TANK_BUILDERS = Object.freeze({
  vanguard: buildVanguardTank,
  colossus: buildColossusTank,
  viper: buildViperTank,
  mortar: buildMortarTank,
  prism: buildPrismTank,
  diesel: buildDieselTank,
  shogun: buildShogunTank,
  aegis: buildAegisTank,
});

/**
 * Builds the collectible 3D tank meshes for one of the 8 chassis styles.
 *
 * Coordinate convention:
 * - `hull` sits with tracks resting cleanly on `Y = 0` (except `'prism'` hover tank at `Y = 2.5`),
 *   nose facing `+X` (matching `simAngle = 0`).
 * - `turret` and `barrelRecoilMesh` are centered at `(0, 0, 0)` in turret-pivot space,
 *   attaching at `turretPivot = [px, py, pz]` on the hull, with cannon pointing `+X`
 *   (apply recoil kick via `mat4Translation(-recoil, 0, 0)` in turret space).
 *
 * @param {string} styleId One of `TANK_STYLE_IDS` (defaults to `'vanguard'` if unknown).
 * @returns {{
 *   styleId: string,
 *   hull: ReturnType<MeshBuilder['build']>,
 *   turret: ReturnType<MeshBuilder['build']>,
 *   barrelRecoilMesh: ReturnType<MeshBuilder['build']>,
 *   turretPivot: [number, number, number],
 *   muzzleTurretLocal: [number, number, number],
 *   muzzleLocal: [number, number, number],
 *   hullRadius: number,
 * }}
 */
export function buildTankStyleMeshes(styleId) {
  const key = typeof styleId === 'string' ? styleId.trim().toLowerCase() : 'vanguard';
  const builderFn = TANK_BUILDERS[key] || TANK_BUILDERS.vanguard;
  return builderFn();
}

// ============================================================================
// Rectangular Collectible Diorama Plinth & Top Deck
// ============================================================================

/**
 * Builds the rectangular collectible tabletop display base (`plinthMesh`) and
 * UV-mapped arena floor deck (`deckMesh`, UVs 0..1 matching sim `[0..arenaW] x [0..arenaH]`).
 *
 * Deck sits cleanly at `Y = 0`; the multi-layered cutaway plinth extends downward
 * to `Y = -62` with a `+24`-unit outer rim overhang for perimeter props.
 *
 * @param {number} arenaW Arena simulation width.
 * @param {number} arenaH Arena simulation height.
 * @param {string | object} [plinthPalette='walnut'] Plinth style name or color overrides.
 * @returns {{
 *   deckMesh: ReturnType<MeshBuilder['build']>,
 *   plinthMesh: ReturnType<MeshBuilder['build']>,
 *   plinthBounds: { width: number, depth: number, rimOverhang: number, bottomY: number },
 * }}
 */
export function buildDioramaPlinth(arenaW, arenaH, plinthPalette = 'walnut') {
  const w = Number.isFinite(arenaW) && arenaW > 20 ? arenaW : 780;
  const h = Number.isFinite(arenaH) && arenaH > 20 ? arenaH : 540;
  const hw = w * 0.5;
  const hh = h * 0.5;
  const pal = resolvePlinthPalette(plinthPalette);

  const rimColor = parseColorRGB(pal.rim);
  const stratumColor = parseColorRGB(pal.stratum);
  const grooveColor = parseColorRGB(pal.groove);
  const pedestalColor = parseColorRGB(pal.pedestal);
  const footColor = parseColorRGB(pal.foot);
  const metalColor = parseColorRGB(pal.metal);
  const brassColor = parseColorRGB(pal.brass);
  const plaqueFrameColor = parseColorRGB(pal.plaqueFrame);

  // 1. Separate UV-mapped top deck quad at Y = 0 (UV (0,0) = NW / sim(0,0), (1,1) = SE / sim(W,H))
  const deck = new MeshBuilder();
  deck.addQuad(
    [-hw, 0, -hh],
    [-hw, 0, hh],
    [hw, 0, hh],
    [hw, 0, -hh],
    [1, 1, 1],
    MATERIAL_MASK.STATIC,
    [0, 0],
    [0, 1],
    [1, 1],
    [1, 0]
  );

  // 2. Thick multi-layered cutaway rectangular collectible plinth (Y = 0 down to Y = -62)
  const plinth = new MeshBuilder();
  const overhang = 24;
  const outerW = w + overhang * 2;
  const outerH = h + overhang * 2;

  // Outer rim ledge frame surrounding the deck (top flush at Y = -0.25 so deck at Y=0 never z-fights!)
  const rimThickness = overhang;
  const rimH = 6.2;
  const rimCy = -0.25 - rimH * 0.5;
  // North & South rim strips (full outer width)
  plinth.addBeveledBox(0, rimCy, -(hh + rimThickness * 0.5), outerW, rimH, rimThickness, 1.5, rimColor, MATERIAL_MASK.STATIC);
  plinth.addBeveledBox(0, rimCy, hh + rimThickness * 0.5, outerW, rimH, rimThickness, 1.5, rimColor, MATERIAL_MASK.STATIC);
  // West & East rim strips (between north & south strips)
  plinth.addBeveledBox(-(hw + rimThickness * 0.5), rimCy, 0, rimThickness, rimH, h + 0.4, 1.5, rimColor, MATERIAL_MASK.STATIC);
  plinth.addBeveledBox(hw + rimThickness * 0.5, rimCy, 0, rimThickness, rimH, h + 0.4, 1.5, rimColor, MATERIAL_MASK.STATIC);

  // Solid sub-deck backing slab under the arena deck (Y = -6.5 to Y = -0.6)
  plinth.addBox(0, -3.55, 0, w + 4, 5.9, h + 4, stratumColor, MATERIAL_MASK.STATIC);

  // Upper soil / masonry cutaway stratum (Y = -22 to Y = -6.2)
  plinth.addBeveledBox(0, -14.1, 0, outerW - 4, 15.8, outerH - 4, 1.2, stratumColor, MATERIAL_MASK.STATIC);

  // Dark recessed architectural reveal groove (Y = -25.5 to Y = -22)
  plinth.addBox(0, -23.75, 0, outerW - 10, 3.6, outerH - 10, grooveColor, MATERIAL_MASK.STATIC);

  // Lower solid collector's display pedestal flaring subtly outward (Y = -54 to Y = -25.5)
  plinth.addTaperedBox(
    0,
    -39.75,
    0,
    outerW + 10,
    outerH + 10,
    outerW - 4,
    outerH - 4,
    28.5,
    pedestalColor,
    MATERIAL_MASK.STATIC
  );

  // Chamfered display foot base (Y = -62 to Y = -54)
  plinth.addBeveledBox(0, -58.0, 0, outerW + 18, 8.0, outerH + 18, 2.0, footColor, MATERIAL_MASK.STATIC);

  // 4 metallic corner trim L-brackets wrapping the plinth corners
  const cxOff = outerW * 0.5 - 1.0;
  const czOff = outerH * 0.5 - 1.0;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      // Upper rim corner clasp
      plinth.addBeveledBox(sx * (cxOff - 5), -3.2, sz * (czOff + 0.4), 13.0, 6.8, 3.0, 0.5, metalColor, MATERIAL_MASK.METALLIC);
      plinth.addBeveledBox(sx * (cxOff + 0.4), -3.2, sz * (czOff - 5), 3.0, 6.8, 13.0, 0.5, metalColor, MATERIAL_MASK.METALLIC);
      // Lower pedestal corner bumper (bottom flush at Y = -62.0)
      plinth.addBeveledBox(sx * (cxOff + 5.5), -56.25, sz * (czOff + 5.5), 11.0, 11.5, 11.0, 1.2, metalColor, MATERIAL_MASK.METALLIC);
    }
  }

  // Front collector's brass nameplate plaque centered on the +Z (South/Front) pedestal face
  const plaqueW = Math.min(136, w * 0.24);
  const plaqueH = 16.0;
  const plaqueZ = hh + overhang + 2.2;
  const plaqueY = -39.5;
  plinth.addBeveledBox(0, plaqueY, plaqueZ, plaqueW + 8, plaqueH + 5, 3.6, 0.8, plaqueFrameColor, MATERIAL_MASK.STATIC);
  plinth.addBeveledBox(0, plaqueY, plaqueZ + 1.5, plaqueW, plaqueH, 2.2, 0.5, brassColor, MATERIAL_MASK.METALLIC);
  // 4 tiny corner rivets on brass nameplate
  for (const rx of [-1, 1]) {
    for (const ry of [-1, 1]) {
      plinth.addCylinder(
        rx * (plaqueW * 0.44),
        plaqueY + ry * (plaqueH * 0.34),
        plaqueZ + 2.7,
        1.1,
        1.0,
        0.9,
        6,
        plaqueFrameColor,
        MATERIAL_MASK.METALLIC,
        'z'
      );
    }
  }

  return {
    deckMesh: deck.build(),
    plinthMesh: plinth.build(),
    plinthBounds: {
      width: outerW + 18,
      depth: outerH + 18,
      rimOverhang: overhang,
      bottomY: -62,
    },
  };
}

// ============================================================================
// Diorama Architecture, Rooftop Props, Walls & Outer Plinth Rim Props
// ============================================================================

function addMiniaturePineTree(b, x, yBase, z, scale, pal, separateCanopy = false) {
  const s = scale;
  const wood = parseColorRGB(pal.wood);
  const darkLeaf = parseColorRGB(pal.foliageDark);
  const lightLeaf = parseColorRGB(pal.foliageLight);
  const midLeaf = mixRGB(darkLeaf, lightLeaf, 0.5);

  // Trunk (always static so swaying canopy stays grounded cleanly)
  b.addCylinder(x, yBase + 3.2 * s, z, 1.8 * s, 1.2 * s, 6.4 * s, 6, wood, MATERIAL_MASK.STATIC);
  if (!separateCanopy) {
    // 3 stacked faceted cel-shaded pine tiers
    b.addCone(x, yBase + 9.2 * s, z, 7.6 * s, 9.2 * s, 7, darkLeaf, MATERIAL_MASK.STATIC);
    b.addCone(x, yBase + 14.8 * s, z, 6.0 * s, 8.4 * s, 7, midLeaf, MATERIAL_MASK.STATIC, 'y', 0.35);
    b.addCone(x, yBase + 19.6 * s, z, 4.1 * s, 7.2 * s, 7, lightLeaf, MATERIAL_MASK.STATIC, 'y', 0.7);
  }
}

function addMiniatureRoundTree(b, x, yBase, z, scale, pal) {
  const s = scale;
  const wood = parseColorRGB(pal.wood);
  const darkLeaf = parseColorRGB(pal.foliageDark);
  const lightLeaf = parseColorRGB(pal.foliageLight);

  b.addCylinder(x, yBase + 4.0 * s, z, 1.6 * s, 1.1 * s, 8.0 * s, 6, wood, MATERIAL_MASK.STATIC);
  b.addSphere(x, yBase + 11.0 * s, z, 6.2 * s, 5.6 * s, 6.2 * s, 6, 8, darkLeaf, MATERIAL_MASK.STATIC);
  b.addSphere(x + 2.2 * s, yBase + 13.0 * s, z - 1.6 * s, 4.4 * s, 4.0 * s, 4.4 * s, 5, 7, lightLeaf, MATERIAL_MASK.STATIC);
  b.addSphere(x - 2.4 * s, yBase + 9.8 * s, z + 2.0 * s, 3.8 * s, 3.4 * s, 3.8 * s, 5, 7, mixRGB(darkLeaf, lightLeaf, 0.45), MATERIAL_MASK.STATIC);
}

function addMiniatureBush(b, x, yBase, z, scale, pal, separateCanopy = false) {
  if (separateCanopy) return;
  const s = scale;
  const darkLeaf = parseColorRGB(pal.foliageDark);
  const lightLeaf = parseColorRGB(pal.foliageLight);
  b.addSphere(x, yBase + 3.2 * s, z, 5.0 * s, 3.8 * s, 4.8 * s, 5, 7, darkLeaf, MATERIAL_MASK.STATIC);
  b.addSphere(x + 3.4 * s, yBase + 2.6 * s, z + 1.4 * s, 3.6 * s, 2.9 * s, 3.5 * s, 5, 7, lightLeaf, MATERIAL_MASK.STATIC);
  b.addSphere(x - 3.0 * s, yBase + 2.4 * s, z - 1.2 * s, 3.4 * s, 2.7 * s, 3.4 * s, 5, 7, mixRGB(darkLeaf, lightLeaf, 0.55), MATERIAL_MASK.STATIC);
}

function addMiniatureLamp(b, x, yBase, z, scale, pal, inwardAngle = 0) {
  const s = scale;
  const metal = parseColorRGB(pal.metal);
  const glow = parseColorRGB(pal.lampGlow);

  b.withTransform(x, yBase, z, 0, inwardAngle, 0, s, s, s, (m) => {
    m.addCylinder(0, 1.4, 0, 2.2, 1.6, 2.8, 6, shadeRGB(metal, 0.72), MATERIAL_MASK.METALLIC);
    m.addCylinder(0, 10.2, 0, 0.85, 0.65, 16.0, 6, shadeRGB(metal, 0.78), MATERIAL_MASK.METALLIC);
    m.addBeveledBox(2.0, 18.2, 0, 5.2, 1.0, 1.0, 0.15, shadeRGB(metal, 0.78), MATERIAL_MASK.METALLIC);
    m.addCylinder(4.0, 16.4, 0, 1.45, 1.85, 2.8, 6, glow, MATERIAL_MASK.EMISSIVE);
    m.addCone(4.0, 18.6, 0, 2.8, 1.8, 6, shadeRGB(metal, 0.65), MATERIAL_MASK.METALLIC);
  });
}

function addMiniatureCrateStack(b, x, yBase, z, scale, pal) {
  const s = scale;
  const wood = parseColorRGB(pal.wood);
  const woodLight = shadeRGB(wood, 1.18);
  const trim = shadeRGB(wood, 0.68);
  const metal = parseColorRGB(pal.metal);

  b.withTransform(x, yBase, z, 0, 0.18, 0, s, s, s, (m) => {
    m.addBeveledBox(-2.2, 3.2, 0.8, 6.4, 6.4, 6.4, 0.5, wood, MATERIAL_MASK.STATIC);
    m.addBeveledBox(3.6, 2.6, -1.0, 5.2, 5.2, 5.2, 0.45, woodLight, MATERIAL_MASK.STATIC);
    m.withTransform(-1.2, 8.6, 0.4, 0, 0.35, 0, 1, 1, 1, (top) => {
      top.addBeveledBox(0, 0, 0, 4.6, 4.6, 4.6, 0.4, trim, MATERIAL_MASK.STATIC);
    });
    m.addCylinder(4.0, 7.6, -1.2, 1.7, 1.7, 4.8, 8, metal, MATERIAL_MASK.METALLIC);
  });
}

const DEFAULT_TURBINE_YAW = 0.52;

function addTurbinePylon(b, x, baseY, z, yaw, metal) {
  b.addCylinder(x, baseY + 4.6, z, 0.85, 0.62, 9.2, 6, shadeRGB(metal, 1.15), MATERIAL_MASK.METALLIC);
  b.withTransform(x, baseY + 9.2, z, 0, yaw, 0, 1, 1, 1, (m) => {
    m.addBeveledBox(0, 0, 0.4, 2.0, 2.0, 3.4, 0.3, shadeRGB(metal, 1.25), MATERIAL_MASK.METALLIC);
  });
}

function addRooftopProp(b, propKind, cx, roofY, cz, bw, bd, pal, seed, separateAnimated = true) {
  if (!propKind || propKind === 'none') return;
  const metal = parseColorRGB(pal.metal);
  const wood = parseColorRGB(pal.wood);
  const glow = parseColorRGB(pal.windowGlow);
  const accent = parseColorRGB(pal.accents[seed % pal.accents.length]);

  if (propKind === 'radar') {
    // Pedestal + vertical mast remain static; spinning dish is drawn separately when separateAnimated is true
    b.addCylinder(cx, roofY + 2.4, cz, 2.8, 2.0, 4.8, 6, shadeRGB(metal, 0.8), MATERIAL_MASK.METALLIC);
    b.addCylinder(cx, roofY + 6.4, cz, 1.1, 0.9, 4.4, 6, metal, MATERIAL_MASK.METALLIC);
    if (!separateAnimated) {
      b.withTransform(cx, roofY + 10.6, cz, 0.55, (seed * 1.1) % TWO_PI, 0, 1, 1, 1, (m) => {
        m.addCylinder(0, 0, 0, 6.6, 3.2, 2.4, 10, shadeRGB(metal, 1.25), MATERIAL_MASK.METALLIC);
        m.addCylinder(0, 3.0, 0, 0.45, 0.35, 4.4, 6, metal, MATERIAL_MASK.METALLIC);
        m.addSphere(0, 5.4, 0, 1.1, 1.1, 1.1, 5, 6, parseColorRGB(pal.beaconGlow), MATERIAL_MASK.EMISSIVE);
      });
    }
    return;
  }

  if (propKind === 'vents' || propKind === 'turbine') {
    const off = Math.min(bw, bd) * 0.2;
    b.addBeveledBox(cx - off, roofY + 3.0, cz - off * 0.5, 9.6, 6.0, 7.6, 0.6, shadeRGB(metal, 1.12), MATERIAL_MASK.METALLIC);
    b.addBeveledBox(cx + off, roofY + 2.4, cz + off * 0.6, 7.2, 4.8, 6.4, 0.5, metal, MATERIAL_MASK.METALLIC);
    b.addCylinder(cx - off, roofY + 6.5, cz - off * 0.5, 2.4, 2.4, 1.2, 8, shadeRGB(metal, 0.65), MATERIAL_MASK.METALLIC);
    // Miniature rooftop wind-turbine pylon & nacelle (rotor blades spin dynamically when separateAnimated is true)
    addTurbinePylon(b, cx + off, roofY + 4.8, cz + off * 0.6, DEFAULT_TURBINE_YAW, metal);
    if (!separateAnimated) {
      const hx = cx + off + Math.sin(DEFAULT_TURBINE_YAW) * 2.3;
      const hz = cz + off * 0.6 + Math.cos(DEFAULT_TURBINE_YAW) * 2.3;
      b.withTransform(hx, roofY + 14.0, hz, 0, DEFAULT_TURBINE_YAW, 0, 1, 1, 1, (m) => {
        m.addCylinder(0, 0, 0, 1.0, 0.6, 1.4, 6, accent, MATERIAL_MASK.STATIC, 'z');
        for (let k = 0; k < 3; k += 1) {
          m.withTransform(0, 0, 0.2, 0, 0, (k * TWO_PI) / 3, 1, 1, 1, (bl) => {
            bl.addBox(0, 4.2, 0, 1.3, 7.6, 0.35, [0.96, 0.97, 0.99], MATERIAL_MASK.STATIC);
          });
        }
      });
    }
    return;
  }

  if (propKind === 'skylight') {
    const sw = Math.min(bw * 0.62, 26);
    const sd = Math.min(bd * 0.52, 20);
    b.addBeveledBox(cx, roofY + 1.2, cz, sw + 2, 2.4, sd + 2, 0.4, shadeRGB(metal, 0.8), MATERIAL_MASK.METALLIC);
    b.addGableRoof(cx, roofY + 5.2, cz, sw, 5.8, sd, mixRGB(glow, [0.65, 0.9, 1.0], 0.55), MATERIAL_MASK.METALLIC, sw >= sd ? 'x' : 'z', 0.4);
    return;
  }

  if (propKind === 'watertower') {
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        b.addCylinder(cx + sx * 4.4, roofY + 3.6, cz + sz * 4.4, 0.7, 0.6, 7.2, 6, shadeRGB(metal, 0.72), MATERIAL_MASK.METALLIC);
      }
    }
    b.addCylinder(cx, roofY + 11.4, cz, 6.2, 6.2, 8.8, 10, wood, MATERIAL_MASK.STATIC);
    b.addTorusOrRing(cx, roofY + 9.2, cz, 6.3, 0.45, 10, 5, metal, MATERIAL_MASK.METALLIC);
    b.addTorusOrRing(cx, roofY + 13.4, cz, 6.3, 0.45, 10, 5, metal, MATERIAL_MASK.METALLIC);
    b.addCone(cx, roofY + 18.2, cz, 7.2, 5.2, 10, shadeRGB(metal, 1.1), MATERIAL_MASK.METALLIC);
    return;
  }

  if (propKind === 'trees') {
    const spanX = Math.max(8, bw * 0.22);
    const spanZ = Math.max(8, bd * 0.22);
    if (bw > bd * 1.35) {
      addMiniaturePineTree(b, cx - spanX, roofY, cz - 2, 0.95, pal, separateAnimated);
      addMiniatureRoundTree(b, cx + spanX, roofY, cz + 2, 0.92, pal);
      addMiniatureBush(b, cx, roofY, cz + 4, 0.85, pal, separateAnimated);
    } else {
      addMiniaturePineTree(b, cx - spanX * 0.5, roofY, cz - spanZ * 0.4, 0.98, pal, separateAnimated);
      addMiniatureBush(b, cx + spanX * 0.6, roofY, cz + spanZ * 0.45, 0.85, pal, separateAnimated);
    }
    return;
  }

  if (propKind === 'lantern') {
    b.addBeveledBox(cx, roofY + 1.4, cz, 6.2, 2.8, 6.2, 0.4, shadeRGB(metal, 0.8), MATERIAL_MASK.STATIC);
    b.addCylinder(cx, roofY + 5.2, cz, 1.4, 1.2, 5.2, 6, shadeRGB(metal, 0.7), MATERIAL_MASK.STATIC);
    b.addBeveledBox(cx, roofY + 9.4, cz, 4.4, 4.0, 4.4, 0.3, glow, MATERIAL_MASK.EMISSIVE);
    b.addHipRoof(cx, roofY + 12.8, cz, 6.4, 3.2, 6.4, accent, MATERIAL_MASK.STATIC, 0.2, 0.8);
    return;
  }

  if (propKind === 'chimney') {
    const ox = bw * 0.22;
    const oz = -bd * 0.18;
    b.addCylinder(cx + ox, roofY + 8.5, cz + oz, 3.4, 2.6, 17.0, 8, shadeRGB(metal, 0.72), MATERIAL_MASK.METALLIC);
    b.addTorusOrRing(cx + ox, roofY + 13.5, cz + oz, 2.9, 0.55, 8, 5, accent, MATERIAL_MASK.STATIC);
    b.addCylinder(cx + ox, roofY + 17.4, cz + oz, 3.0, 3.2, 1.4, 8, shadeRGB(metal, 0.55), MATERIAL_MASK.METALLIC);
    return;
  }

  if (propKind === 'crate_stack') {
    addMiniatureCrateStack(b, cx, roofY, cz, 0.92, pal);
  }
}

function addWindowsAlongFacade(b, cx, cz, width, depth, baseY, topY, pal, style = 'house') {
  const frameCol = parseColorRGB(pal.windowFrame);
  const glowCol = parseColorRGB(pal.windowGlow);
  const usableH = topY - baseY;
  if (usableH < 12) return;

  const floors = usableH >= 38 ? 2 : 1;
  const winW = style === 'bastion' || style === 'tower' ? 3.8 : 6.2;
  const winH = style === 'bastion' || style === 'tower' ? 7.8 : 6.6;

  // Front (+Z) and Back (-Z) facades
  const countX = Math.max(1, Math.min(4, Math.floor((width - 10) / 14)));
  for (let f = 0; f < floors; f += 1) {
    const wy = baseY + ((f + 0.58) / (floors + 0.15)) * usableH;
    for (let i = 0; i < countX; i += 1) {
      const wx = cx + ((i + 0.5) / countX - 0.5) * (width - 14);
      for (const sz of [-1, 1]) {
        const wz = cz + sz * (depth * 0.5 + 0.35);
        b.addBox(wx, wy, wz, winW + 1.4, winH + 1.4, 0.8, frameCol, MATERIAL_MASK.STATIC);
        b.addBox(wx, wy, wz + sz * 0.32, winW, winH, 0.4, glowCol, MATERIAL_MASK.EMISSIVE);
      }
    }
  }

  // Left (-X) and Right (+X) facades
  const countZ = Math.max(1, Math.min(4, Math.floor((depth - 10) / 14)));
  for (let f = 0; f < floors; f += 1) {
    const wy = baseY + ((f + 0.58) / (floors + 0.15)) * usableH;
    for (let i = 0; i < countZ; i += 1) {
      const wz = cz + ((i + 0.5) / countZ - 0.5) * (depth - 14);
      for (const sx of [-1, 1]) {
        const wx = cx + sx * (width * 0.5 + 0.35);
        b.addBox(wx, wy, wz, 0.8, winH + 1.4, winW + 1.4, frameCol, MATERIAL_MASK.STATIC);
        b.addBox(wx + sx * 0.32, wy, wz, 0.4, winH, winW, glowCol, MATERIAL_MASK.EMISSIVE);
      }
    }
  }
}

const FALLBACK_RIM_PROPS = Object.freeze([
  Object.freeze({ side: 'north', t: 0.14, kind: 'pine', scale: 0.95 }),
  Object.freeze({ side: 'north', t: 0.86, kind: 'pine', scale: 0.9 }),
  Object.freeze({ side: 'south', t: 0.22, kind: 'lamp', scale: 0.95 }),
  Object.freeze({ side: 'south', t: 0.78, kind: 'lamp', scale: 0.95 }),
  Object.freeze({ side: 'west', t: 0.5, kind: 'bush', scale: 0.9 }),
  Object.freeze({ side: 'east', t: 0.5, kind: 'crate', scale: 0.9 }),
]);

function computeBlockLayout(block, cellSize, halfW, halfH) {
  const bw = Math.max(18, (block.w || 1) * cellSize - 2.4);
  const bd = Math.max(18, (block.h || 1) * cellSize - 2.4);
  const wx = (block.c + (block.w || 1) * 0.5) * cellSize - halfW;
  const wz = (block.r + (block.h || 1) * 0.5) * cellSize - halfH;
  const elev = Math.max(18, Number(block.elevation) || 38);
  const kind = block.kind || 'bastion';
  const roofType = block.roofType || 'flat';

  if (kind === 'planter' || roofType === 'planter') {
    const planterH = Math.min(elev, 20);
    const roofTopY = planterH + 2.6;
    const effectiveProp = block.rooftopProp && block.rooftopProp !== 'none' ? block.rooftopProp : 'trees';
    return { bw, bd, wx, wz, elev, kind, roofType, wallTopY: planterH, roofTopY, effectiveProp };
  }

  if (kind === 'container') {
    return {
      bw,
      bd,
      wx,
      wz,
      elev,
      kind,
      roofType,
      wallTopY: elev,
      roofTopY: elev + 1.6,
      effectiveProp: block.rooftopProp || 'none',
    };
  }

  const roofH = roofType === 'gable' ? 14 : roofType === 'hip' ? 13 : roofType === 'stepped' ? 10 : 4.5;
  const wallTopY = Math.max(18, roofType === 'gable' || roofType === 'hip' ? elev - roofH * 0.65 : elev);

  let roofTopY = wallTopY + 1.2;
  if (roofType === 'gable') {
    roofTopY = wallTopY + 1.5 + roofH;
  } else if (roofType === 'hip') {
    roofTopY = wallTopY + 1.6 + roofH;
  } else if (roofType === 'stepped') {
    roofTopY = wallTopY + 10.6;
  } else if (roofType === 'parapet') {
    roofTopY = wallTopY + 2.6;
  } else if (roofType === 'ribbed') {
    roofTopY = wallTopY + 3.6;
  }

  const propAllowed =
    roofType === 'flat' ||
    roofType === 'stepped' ||
    roofType === 'parapet' ||
    roofType === 'ribbed' ||
    block.rooftopProp === 'chimney' ||
    block.rooftopProp === 'lantern';

  return {
    bw,
    bd,
    wx,
    wz,
    elev,
    kind,
    roofType,
    roofH,
    wallTopY,
    roofTopY,
    effectiveProp: propAllowed ? (block.rooftopProp || 'none') : 'none',
  };
}

function buildArchitectureBlock(b, block, cellSize, halfW, halfH, pal, idx, separateAnimated = true) {
  const layout = computeBlockLayout(block, cellSize, halfW, halfH);
  const { bw, bd, wx, wz, elev, kind, roofType, wallTopY, roofTopY, effectiveProp } = layout;
  const accentIdx = Math.abs(Number(block.accent) || 0) % pal.accents.length;
  const accentCol = parseColorRGB(pal.accents[accentIdx]);
  const wallCol = parseColorRGB(pal.wall);
  const trimCol = parseColorRGB(pal.wallTrim);
  const copingCol = parseColorRGB(pal.coping);
  const metalCol = parseColorRGB(pal.metal);

  // Foundation plinth apron anchoring every structure cleanly to Y = 0
  const apronH = 3.6;
  b.addBeveledBox(wx, apronH * 0.5, wz, bw + 2.0, apronH, bd + 2.0, 0.6, trimCol, MATERIAL_MASK.STATIC);

  if (kind === 'planter' || roofType === 'planter') {
    const planterH = wallTopY;
    // Stone planter curb walls + soil bed
    b.addBeveledBox(wx, planterH * 0.5, wz, bw, planterH, bd, 1.0, wallCol, MATERIAL_MASK.STATIC);
    b.addBeveledBox(wx, planterH + 1.0, wz, bw + 2.4, 2.6, bd + 2.4, 0.6, copingCol, MATERIAL_MASK.STATIC);
    // Inset dark rich garden soil
    b.addBox(wx, planterH + 1.8, wz, bw - 6, 1.8, bd - 6, parseColorRGB(pal.soil), MATERIAL_MASK.STATIC);
    addRooftopProp(b, effectiveProp, wx, roofTopY, wz, bw, bd, pal, idx, separateAnimated);
    return;
  }

  if (kind === 'container') {
    // Shipping container block with crisp vertical corrugation ribs & corner steel castings
    const bodyH = elev;
    b.addBeveledBox(wx, bodyH * 0.5, wz, bw - 1.2, bodyH, bd - 1.2, 0.8, accentCol, MATERIAL_MASK.STATIC);
    const ribCol = shadeRGB(accentCol, 0.86);
    if (bw >= bd) {
      const ribCount = Math.max(4, Math.floor(bw / 9));
      for (let i = 0; i < ribCount; i += 1) {
        const rx = wx + ((i + 0.5) / ribCount - 0.5) * (bw - 8);
        b.addBox(rx, bodyH * 0.5, wz, 2.8, bodyH - 5, bd + 0.4, ribCol, MATERIAL_MASK.STATIC);
      }
      // Cargo door vertical steel lock rods on ends
      for (const sx of [-1, 1]) {
        for (const dz of [-4.5, 4.5]) {
          b.addCylinder(wx + sx * (bw * 0.5 - 0.2), bodyH * 0.5, wz + dz, 0.7, 0.7, bodyH - 6, 6, metalCol, MATERIAL_MASK.METALLIC);
        }
      }
    } else {
      const ribCount = Math.max(4, Math.floor(bd / 9));
      for (let i = 0; i < ribCount; i += 1) {
        const rz = wz + ((i + 0.5) / ribCount - 0.5) * (bd - 8);
        b.addBox(wx, bodyH * 0.5, rz, bw + 0.4, bodyH - 5, 2.8, ribCol, MATERIAL_MASK.STATIC);
      }
      for (const sz of [-1, 1]) {
        for (const dx of [-4.5, 4.5]) {
          b.addCylinder(wx + dx, bodyH * 0.5, wz + sz * (bd * 0.5 - 0.2), 0.7, 0.7, bodyH - 6, 6, metalCol, MATERIAL_MASK.METALLIC);
        }
      }
    }
    // 8 dark steel ISO corner blocks
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        b.addBeveledBox(wx + sx * (bw * 0.5 - 2.2), bodyH - 2.2, wz + sz * (bd * 0.5 - 2.2), 5.0, 5.0, 5.0, 0.4, shadeRGB(metalCol, 0.72), MATERIAL_MASK.METALLIC);
      }
    }
    // Ribbed container roof ridges
    const roofRibs = Math.max(4, Math.floor(Math.max(bw, bd) / 10));
    for (let i = 0; i < roofRibs; i += 1) {
      if (bw >= bd) {
        const rx = wx + ((i + 0.5) / roofRibs - 0.5) * (bw - 10);
        b.addBox(rx, bodyH + 0.8, wz, 3.0, 1.6, bd - 5, shadeRGB(accentCol, 1.08), MATERIAL_MASK.STATIC);
      } else {
        const rz = wz + ((i + 0.5) / roofRibs - 0.5) * (bd - 10);
        b.addBox(wx, bodyH + 0.8, rz, bw - 5, 1.6, 3.0, shadeRGB(accentCol, 1.08), MATERIAL_MASK.STATIC);
      }
    }
    addRooftopProp(b, effectiveProp, wx, roofTopY, wz, bw, bd, pal, idx, separateAnimated);
    return;
  }

  // Standard solid building body (bastion, house, tower, foundry, pavilion)
  const bodyColor =
    kind === 'foundry'
      ? mixRGB(wallCol, metalCol, 0.35)
      : kind === 'pavilion'
        ? mixRGB(wallCol, accentCol, 0.16)
        : wallCol;
  const roofH = layout.roofH;

  if (kind === 'bastion' || kind === 'tower') {
    // Slightly battered fortress body + bold corner buttress pilasters
    b.addTaperedBox(wx, wallTopY * 0.5, wz, bw, bd, bw - 3.2, bd - 3.2, wallTopY, bodyColor, MATERIAL_MASK.STATIC);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        b.addBeveledBox(wx + sx * (bw * 0.5 - 2.6), wallTopY * 0.5, wz + sz * (bd * 0.5 - 2.6), 7.0, wallTopY + 1.0, 7.0, 0.7, trimCol, MATERIAL_MASK.STATIC);
      }
    }
    // Accent banner/band near cornice
    b.addBox(wx, wallTopY - 4.0, wz, bw - 1.2, 3.2, bd - 1.2, accentCol, MATERIAL_MASK.STATIC);
    addWindowsAlongFacade(b, wx, wz, bw - 2.2, bd - 2.2, 5.5, wallTopY - 5.5, pal, kind);
  } else if (kind === 'foundry') {
    b.addBeveledBox(wx, wallTopY * 0.5, wz, bw, wallTopY, bd, 1.2, bodyColor, MATERIAL_MASK.STATIC);
    // Steel I-beam corner columns
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        b.addBeveledBox(wx + sx * (bw * 0.5 - 1.6), wallTopY * 0.5, wz + sz * (bd * 0.5 - 1.6), 5.2, wallTopY + 1.5, 5.2, 0.4, shadeRGB(metalCol, 0.75), MATERIAL_MASK.METALLIC);
      }
    }
    // Industrial hazard accent belt + glowing forge strip window
    b.addBox(wx, 8.5, wz, bw + 0.8, 3.4, bd + 0.8, accentCol, MATERIAL_MASK.STATIC);
    b.addBox(wx, wallTopY * 0.62, wz, bw + 0.7, 4.2, bd - 14, parseColorRGB(pal.windowGlow), MATERIAL_MASK.EMISSIVE);
    b.addBox(wx, wallTopY * 0.62, wz, bw - 14, 4.2, bd + 0.7, parseColorRGB(pal.windowGlow), MATERIAL_MASK.EMISSIVE);
  } else {
    // House / Pavilion
    b.addBeveledBox(wx, wallTopY * 0.5, wz, bw, wallTopY, bd, 1.0, bodyColor, MATERIAL_MASK.STATIC);
    // Subtle mid-height cornice trim
    if (wallTopY > 30) {
      b.addBox(wx, wallTopY * 0.52, wz, bw + 1.2, 1.8, bd + 1.2, trimCol, MATERIAL_MASK.STATIC);
    }
    // Front doorway + cute awning on South (+Z) facade
    b.addBox(wx, 6.2, wz + bd * 0.5 + 0.35, 7.6, 10.2, 0.9, parseColorRGB(pal.windowFrame), MATERIAL_MASK.STATIC);
    b.addBeveledBox(wx, 12.2, wz + bd * 0.5 + 2.2, 10.6, 1.8, 4.6, 0.3, accentCol, MATERIAL_MASK.STATIC);
    addWindowsAlongFacade(b, wx, wz, bw, bd, 12.0, wallTopY - 2.5, pal, kind);
  }

  // Roof treatments
  const roofCol = idx % 2 === 0 ? parseColorRGB(pal.roofPrimary) : parseColorRGB(pal.roofSecondary);
  const flatRoofCol = parseColorRGB(pal.roofFlat);

  if (roofType === 'gable') {
    b.addBeveledBox(wx, wallTopY + 0.8, wz, bw + 2.2, 2.0, bd + 2.2, 0.4, copingCol, MATERIAL_MASK.STATIC);
    b.addGableRoof(wx, wallTopY + 1.5 + roofH * 0.5, wz, bw, roofH, bd, roofCol, MATERIAL_MASK.STATIC, bw >= bd ? 'x' : 'z', 2.6);
  } else if (roofType === 'hip') {
    b.addBeveledBox(wx, wallTopY + 0.8, wz, bw + 2.6, 2.2, bd + 2.6, 0.4, copingCol, MATERIAL_MASK.STATIC);
    b.addHipRoof(wx, wallTopY + 1.6 + roofH * 0.5, wz, bw, roofH, bd, roofCol, MATERIAL_MASK.STATIC, 0.38, 2.8);
  } else if (roofType === 'stepped') {
    b.addBeveledBox(wx, wallTopY + 1.0, wz, bw + 1.4, 2.2, bd + 1.4, 0.5, copingCol, MATERIAL_MASK.STATIC);
    b.addBeveledBox(wx, wallTopY + 5.6, wz, bw * 0.70, 7.6, bd * 0.70, 0.8, trimCol, MATERIAL_MASK.STATIC);
    b.addBeveledBox(wx, wallTopY + 9.8, wz, bw * 0.72, 1.6, bd * 0.72, 0.4, accentCol, MATERIAL_MASK.STATIC);
  } else if (roofType === 'parapet') {
    // Fortress deck with crisp crenellated battlements!
    b.addBeveledBox(wx, wallTopY + 1.0, wz, bw + 2.2, 2.4, bd + 2.2, 0.5, copingCol, MATERIAL_MASK.STATIC);
    b.addBox(wx, wallTopY + 2.0, wz, bw - 5, 1.2, bd - 5, flatRoofCol, MATERIAL_MASK.STATIC);
    const merlonH = 5.4;
    const merlonY = wallTopY + 2.2 + merlonH * 0.5;
    const stepX = Math.max(2, Math.floor(bw / 15));
    const stepZ = Math.max(2, Math.floor(bd / 15));
    for (let i = 0; i <= stepX; i += 1) {
      const mx = wx + (i / stepX - 0.5) * (bw - 5);
      b.addBeveledBox(mx, merlonY, wz - (bd * 0.5 - 2.0), 6.2, merlonH, 4.4, 0.4, copingCol, MATERIAL_MASK.STATIC);
      b.addBeveledBox(mx, merlonY, wz + (bd * 0.5 - 2.0), 6.2, merlonH, 4.4, 0.4, copingCol, MATERIAL_MASK.STATIC);
    }
    for (let j = 1; j < stepZ; j += 1) {
      const mz = wz + (j / stepZ - 0.5) * (bd - 5);
      b.addBeveledBox(wx - (bw * 0.5 - 2.0), merlonY, mz, 4.4, merlonH, 6.2, 0.4, copingCol, MATERIAL_MASK.STATIC);
      b.addBeveledBox(wx + (bw * 0.5 - 2.0), merlonY, mz, 4.4, merlonH, 6.2, 0.4, copingCol, MATERIAL_MASK.STATIC);
    }
  } else if (roofType === 'ribbed') {
    b.addBeveledBox(wx, wallTopY + 1.0, wz, bw + 1.2, 2.2, bd + 1.2, 0.4, shadeRGB(metalCol, 0.85), MATERIAL_MASK.METALLIC);
    const ribs = Math.max(4, Math.floor(bw / 10));
    for (let i = 0; i < ribs; i += 1) {
      const rx = wx + ((i + 0.5) / ribs - 0.5) * (bw - 6);
      b.addBox(rx, wallTopY + 2.8, wz, 2.8, 1.8, bd - 4, metalCol, MATERIAL_MASK.METALLIC);
    }
  } else {
    // 'flat' roof with clean parapet lip
    b.addBox(wx, wallTopY + 0.5, wz, bw - 3, 1.2, bd - 3, flatRoofCol, MATERIAL_MASK.STATIC);
    const lipH = 4.2;
    const lipY = wallTopY + lipH * 0.5;
    b.addBeveledBox(wx, lipY, wz - (bd * 0.5 - 1.8), bw + 1.0, lipH, 3.8, 0.4, copingCol, MATERIAL_MASK.STATIC);
    b.addBeveledBox(wx, lipY, wz + (bd * 0.5 - 1.8), bw + 1.0, lipH, 3.8, 0.4, copingCol, MATERIAL_MASK.STATIC);
    b.addBeveledBox(wx - (bw * 0.5 - 1.8), lipY, wz, 3.8, lipH, bd - 5.2, 0.4, copingCol, MATERIAL_MASK.STATIC);
    b.addBeveledBox(wx + (bw * 0.5 - 1.8), lipY, wz, 3.8, lipH, bd - 5.2, 0.4, copingCol, MATERIAL_MASK.STATIC);
  }

  if (effectiveProp && effectiveProp !== 'none') {
    addRooftopProp(b, effectiveProp, wx, roofTopY, wz, bw, bd, pal, idx, separateAnimated);
  }
}

function resolveRimPropPlacement(prop, arenaW, arenaH) {
  const hw = arenaW * 0.5;
  const hh = arenaH * 0.5;
  const ledgeOffset = 13.5; // Centered neatly on the +24-unit outer plinth rim
  const t = Math.max(0.04, Math.min(0.96, Number(prop.t) || 0.5));
  const scale = Math.max(0.65, Math.min(1.5, Number(prop.scale) || 1.0));
  const side = prop.side || 'south';

  let x = 0, z = 0, inwardAngle = 0;
  if (side === 'north') {
    x = (t - 0.5) * arenaW;
    z = -(hh + ledgeOffset);
    inwardAngle = -Math.PI * 0.5;
  } else if (side === 'south') {
    x = (t - 0.5) * arenaW;
    z = hh + ledgeOffset;
    inwardAngle = Math.PI * 0.5;
  } else if (side === 'west') {
    x = -(hw + ledgeOffset);
    z = (t - 0.5) * arenaH;
    inwardAngle = 0;
  } else {
    x = hw + ledgeOffset;
    z = (t - 0.5) * arenaH;
    inwardAngle = Math.PI;
  }
  return { x, yBase: -0.2, z, scale, inwardAngle, kind: prop.kind || 'pine' };
}

function addRimProp(b, prop, arenaW, arenaH, pal, separateAnimated = true) {
  const { x, yBase, z, scale: s, inwardAngle, kind } = resolveRimPropPlacement(prop, arenaW, arenaH);

  if (kind === 'pine') {
    addMiniaturePineTree(b, x, yBase, z, s * 0.95, pal, separateAnimated);
  } else if (kind === 'bush') {
    addMiniatureBush(b, x, yBase, z, s * 0.95, pal, separateAnimated);
  } else if (kind === 'lamp') {
    addMiniatureLamp(b, x, yBase, z, s, pal, inwardAngle);
  } else if (kind === 'bollard') {
    const metal = parseColorRGB(pal.metal);
    const accent = parseColorRGB(pal.accents[0]);
    b.addCylinder(x, yBase + 4.5 * s, z, 2.6 * s, 2.2 * s, 9.0 * s, 8, shadeRGB(metal, 0.72), MATERIAL_MASK.METALLIC);
    b.addTorusOrRing(x, yBase + 7.2 * s, z, 2.35 * s, 0.45 * s, 8, 5, accent, MATERIAL_MASK.STATIC);
    b.addSphere(x, yBase + 9.4 * s, z, 2.2 * s, 1.4 * s, 2.2 * s, 5, 8, metal, MATERIAL_MASK.METALLIC);
  } else if (kind === 'crate') {
    addMiniatureCrateStack(b, x, yBase, z, s * 0.85, pal);
  } else if (kind === 'beacon') {
    const metal = parseColorRGB(pal.metal);
    const glow = parseColorRGB(pal.beaconGlow);
    b.addCylinder(x, yBase + 2.0 * s, z, 3.8 * s, 3.2 * s, 4.0 * s, 8, shadeRGB(metal, 0.75), MATERIAL_MASK.METALLIC);
    b.addCylinder(x, yBase + 7.4 * s, z, 2.2 * s, 1.6 * s, 7.6 * s, 8, parseColorRGB(pal.coping), MATERIAL_MASK.STATIC);
    b.addSphere(x, yBase + 12.6 * s, z, 2.4 * s, 2.4 * s, 2.4 * s, 6, 8, glow, MATERIAL_MASK.EMISSIVE);
  } else if (kind === 'signpost') {
    const wood = parseColorRGB(pal.wood);
    const coping = parseColorRGB(pal.coping);
    b.withTransform(x, yBase, z, 0, inwardAngle + 0.35, 0, s, s, s, (m) => {
      m.addCylinder(0, 7.0, 0, 0.85, 0.75, 14.0, 6, wood, MATERIAL_MASK.STATIC);
      m.addBeveledBox(1.8, 12.0, 0, 7.8, 2.6, 0.9, 0.15, coping, MATERIAL_MASK.STATIC);
      m.addBeveledBox(-1.4, 9.2, 0.4, 6.8, 2.2, 0.9, 0.15, parseColorRGB(pal.accents[1 % pal.accents.length]), MATERIAL_MASK.STATIC);
    });
  }
}

/**
 * Generates a single batched static cel-shaded 3D mesh containing all indestructible
 * diorama buildings, static rooftop pedestals/props, indestructible internal tactical
 * cover walls/parapets, low beveled outer perimeter curb, and static outer plinth rim props.
 *
 * Walls with `wall.destructible === true` are intentionally skipped so breaking a
 * destructible barricade never requires rebuilding the static architecture VBO.
 * Rotating radar dishes, wind turbine rotors, and wind-swaying foliage canopies are
 * omitted by default (`options.separateAnimatedProps !== false`) and supplied via
 * `extractAnimatedProps(map, themePalette)` + `buildAnimatedPropMeshes()`.
 *
 * @param {object} map Map object returned by `generateMaze` (including `map.walls`, `map.diorama`).
 * @param {object} [themePalette] Optional theme palette color overrides.
 * @param {{ separateAnimatedProps?: boolean }} [options]
 * @returns {ReturnType<MeshBuilder['build']>}
 */
export function buildDioramaArchitectureMesh(map, themePalette, options = {}) {
  const b = new MeshBuilder();
  if (!map || !Number.isFinite(map.width) || !Number.isFinite(map.height)) {
    return b.build();
  }

  const separateAnimated = options?.separateAnimatedProps !== false;
  const arenaW = map.width;
  const arenaH = map.height;
  const halfW = arenaW * 0.5;
  const halfH = arenaH * 0.5;
  const cellSize = Number.isFinite(map.cellSize) && map.cellSize > 0 ? map.cellSize : 60;
  const diorama = map.diorama && typeof map.diorama === 'object' ? map.diorama : {};
  const themeName = diorama.theme || map.theme || 'sandstone';
  const pal = resolveArchPalette(themeName, themePalette);

  const blocks = Array.isArray(diorama.blocks) ? diorama.blocks : [];
  const wallHeight = Number.isFinite(diorama.wallHeight) ? diorama.wallHeight : 24;
  const perimeterHeight = Number.isFinite(diorama.perimeterHeight) ? diorama.perimeterHeight : 15;

  // Precompute block footprints in simulation coordinates so we skip duplicating
  // internal physics walls that already coincide with solid 3D building facades.
  const blockRects = blocks.map((blk) => ({
    x0: blk.c * cellSize,
    y0: blk.r * cellSize,
    x1: (blk.c + (blk.w || 1)) * cellSize,
    y1: (blk.r + (blk.h || 1)) * cellSize,
  }));

  function isWallCoveredByBlock(wall) {
    const mx = (wall.x1 + wall.x2) * 0.5;
    const my = (wall.y1 + wall.y2) * 0.5;
    for (let i = 0; i < blockRects.length; i += 1) {
      const r = blockRects[i];
      if (mx >= r.x0 - 1.5 && mx <= r.x1 + 1.5 && my >= r.y0 - 1.5 && my <= r.y1 + 1.5) {
        return true;
      }
    }
    return false;
  }

  // 1. Build all solid 3D architectural buildings / planters / containers / towers
  for (let i = 0; i < blocks.length; i += 1) {
    buildArchitectureBlock(b, blocks[i], cellSize, halfW, halfH, pal, i, separateAnimated);
  }

  // 2. Build remaining indestructible non-block internal cover parapets + deduplicated corner pilasters
  const wallCol = parseColorRGB(pal.wall);
  const trimCol = parseColorRGB(pal.wallTrim);
  const copingCol = parseColorRGB(pal.coping);
  const wallThick = 8.4;
  const pilasterPoints = new Map();

  const walls = Array.isArray(map.walls) ? map.walls : [];
  for (let i = 0; i < walls.length; i += 1) {
    const w = walls[i];
    if (w.boundary || w.destructible) continue;
    if (isWallCoveredByBlock(w)) continue;

    const dx = w.x2 - w.x1;
    const dy = w.y2 - w.y1;
    const len = Math.hypot(dx, dy);
    if (len < 1.0) continue;

    const mx = (w.x1 + w.x2) * 0.5 - halfW;
    const mz = (w.y1 + w.y2) * 0.5 - halfH;
    const angle = Math.atan2(dy, dx);

    b.withTransform(mx, 0, mz, 0, -angle, 0, 1, 1, 1, (m) => {
      // Base curb
      m.addBeveledBox(0, 1.8, 0, len + 2.0, 3.6, wallThick + 1.8, 0.45, trimCol, MATERIAL_MASK.STATIC);
      // Parapet body
      m.addBeveledBox(0, wallHeight * 0.5, 0, len, wallHeight, wallThick, 0.75, wallCol, MATERIAL_MASK.STATIC);
      // Top stone/steel coping cap
      m.addBeveledBox(0, wallHeight + 1.2, 0, len + 2.2, 2.8, wallThick + 2.4, 0.55, copingCol, MATERIAL_MASK.STATIC);
    });

    const k1 = `${Math.round(w.x1)},${Math.round(w.y1)}`;
    const k2 = `${Math.round(w.x2)},${Math.round(w.y2)}`;
    if (!pilasterPoints.has(k1)) pilasterPoints.set(k1, [w.x1 - halfW, w.y1 - halfH]);
    if (!pilasterPoints.has(k2)) pilasterPoints.set(k2, [w.x2 - halfW, w.y2 - halfH]);
  }

  for (const [px, pz] of pilasterPoints.values()) {
    b.addBeveledBox(px, (wallHeight + 1.8) * 0.5, pz, wallThick + 2.6, wallHeight + 1.8, wallThick + 2.6, 0.7, trimCol, MATERIAL_MASK.STATIC);
    b.addBeveledBox(px, wallHeight + 2.4, pz, wallThick + 4.0, 2.2, wallThick + 4.0, 0.5, copingCol, MATERIAL_MASK.STATIC);
  }

  // 3. Low beveled outer perimeter curb (shifted slightly outside deck edge so camera stays open & tanks never clip)
  const perimCol = parseColorRGB(pal.perimeter);
  const curbT = 6.6;
  const curbShift = curbT * 0.45;
  // North & South curbs
  b.addBeveledBox(0, perimeterHeight * 0.5, -(halfH + curbShift), arenaW + curbT * 2, perimeterHeight, curbT, 0.7, perimCol, MATERIAL_MASK.STATIC);
  b.addBeveledBox(0, perimeterHeight + 0.9, -(halfH + curbShift), arenaW + curbT * 2 + 1.6, 2.2, curbT + 1.8, 0.45, copingCol, MATERIAL_MASK.STATIC);

  b.addBeveledBox(0, perimeterHeight * 0.5, halfH + curbShift, arenaW + curbT * 2, perimeterHeight, curbT, 0.7, perimCol, MATERIAL_MASK.STATIC);
  b.addBeveledBox(0, perimeterHeight + 0.9, halfH + curbShift, arenaW + curbT * 2 + 1.6, 2.2, curbT + 1.8, 0.45, copingCol, MATERIAL_MASK.STATIC);

  // West & East curbs
  b.addBeveledBox(-(halfW + curbShift), perimeterHeight * 0.5, 0, curbT, perimeterHeight, arenaH, 0.7, perimCol, MATERIAL_MASK.STATIC);
  b.addBeveledBox(-(halfW + curbShift), perimeterHeight + 0.9, 0, curbT + 1.8, 2.2, arenaH, 0.45, copingCol, MATERIAL_MASK.STATIC);

  b.addBeveledBox(halfW + curbShift, perimeterHeight * 0.5, 0, curbT, perimeterHeight, arenaH, 0.7, perimCol, MATERIAL_MASK.STATIC);
  b.addBeveledBox(halfW + curbShift, perimeterHeight + 0.9, 0, curbT + 1.8, 2.2, arenaH, 0.45, copingCol, MATERIAL_MASK.STATIC);

  // 4 perimeter corner posts with decorative accent cap
  const postH = perimeterHeight + 6.0;
  const postAccent = parseColorRGB(pal.accents[0]);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const px = sx * (halfW + curbShift);
      const pz = sz * (halfH + curbShift);
      b.addBeveledBox(px, postH * 0.5, pz, 11.0, postH, 11.0, 0.9, trimCol, MATERIAL_MASK.STATIC);
      b.addBeveledBox(px, postH + 1.4, pz, 12.6, 2.8, 12.6, 0.6, copingCol, MATERIAL_MASK.STATIC);
      b.addBeveledBox(px, postH + 3.6, pz, 5.4, 2.2, 5.4, 0.4, postAccent, MATERIAL_MASK.STATIC);
    }
  }

  // 4. Outer plinth ledge miniature props (pines, bushes, lamps, bollards, crates, beacons, signposts)
  const rimProps = Array.isArray(diorama.rimProps) && diorama.rimProps.length > 0 ? diorama.rimProps : FALLBACK_RIM_PROPS;
  for (let i = 0; i < rimProps.length; i += 1) {
    addRimProp(b, rimProps[i], arenaW, arenaH, pal, separateAnimated);
  }

  return b.build();
}

// ============================================================================
// Destructible Tactical Cover Barricade Meshes & Rubble Debris Chunk
// ============================================================================

function buildRubbleChunkMesh() {
  const b = new MeshBuilder();
  // Faceted irregular rock/wood debris prism (radius ~1.0, PRIMARY white for material tinting)
  b.addTaperedBox(0, 0, 0, 1.55, 1.35, 1.10, 0.95, 1.25, [1, 1, 1], MATERIAL_MASK.PRIMARY, 0.14, -0.10);
  b.withTransform(0.35, 0.25, 0.22, 0.42, 0.55, -0.25, 0.85, 0.72, 0.80, (m) => {
    m.addBox(0, 0, 0, 1.0, 0.9, 1.0, [0.88, 0.88, 0.90], MATERIAL_MASK.PRIMARY);
  });
  return b.build();
}

/**
 * Builds canonical unit-extent (`X in [-0.5, +0.5]`, `Y in [0, 1.0]`, `Z in [-0.5, +0.5]`)
 * cel-shaded 3D barricade meshes for all 4 destructible cover materials (`wood`, `masonry`,
 * `sandbag`, `crate`), each providing distinct `intact` and `damaged` silhouettes, plus a
 * reusable `rubbleChunk` debris mesh.
 *
 * Placement transform for any wall `(x1,y1)->(x2,y2)`:
 * `mat4TRS(mx, 0, mz, 0, -angle, 0, wallLen, wallHeight, wallThick)`
 *
 * @returns {{
 *   wood: { intact: ReturnType<MeshBuilder['build']>, damaged: ReturnType<MeshBuilder['build']> },
 *   masonry: { intact: ReturnType<MeshBuilder['build']>, damaged: ReturnType<MeshBuilder['build']> },
 *   sandbag: { intact: ReturnType<MeshBuilder['build']>, damaged: ReturnType<MeshBuilder['build']> },
 *   crate: { intact: ReturnType<MeshBuilder['build']>, damaged: ReturnType<MeshBuilder['build']> },
 *   rubbleChunk: ReturnType<MeshBuilder['build']>,
 * }}
 */
export function buildDestructibleWallMeshes() {
  // 1. WOOD: Sturdy timber palisade posts + 3 horizontal planks + iron straps
  const woodIntact = new MeshBuilder();
  const cWoodPost = parseColorRGB('#6b4428');
  const cWoodA = parseColorRGB('#a67247');
  const cWoodB = parseColorRGB('#94623b');
  const cWoodC = parseColorRGB('#b57f52');
  const cWoodChar = parseColorRGB('#4d321f');
  for (const px of [-0.43, -0.14, 0.14, 0.43]) {
    woodIntact.addBox(px, 0.50, 0, 0.085, 1.0, 0.64, cWoodPost, MATERIAL_MASK.STATIC);
  }
  woodIntact.addBox(0, 0.22, 0, 0.98, 0.22, 0.88, cWoodB, MATERIAL_MASK.STATIC);
  woodIntact.addBox(0, 0.52, 0, 1.00, 0.22, 0.92, cWoodA, MATERIAL_MASK.STATIC);
  woodIntact.addBox(0, 0.82, 0, 0.96, 0.21, 0.86, cWoodC, MATERIAL_MASK.STATIC);
  // Iron strap bands
  for (const px of [-0.43, 0.43]) {
    woodIntact.addBox(px, 0.52, 0, 0.05, 0.78, 0.98, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  }

  const woodDamaged = new MeshBuilder();
  woodDamaged.addBox(-0.43, 0.48, 0, 0.085, 0.96, 0.64, cWoodPost, MATERIAL_MASK.STATIC);
  woodDamaged.addBox(-0.14, 0.30, 0, 0.085, 0.60, 0.64, cWoodChar, MATERIAL_MASK.STATIC);
  woodDamaged.addBox(0.14, 0.36, 0, 0.085, 0.72, 0.64, cWoodChar, MATERIAL_MASK.STATIC);
  woodDamaged.addBox(0.43, 0.46, 0, 0.085, 0.92, 0.64, cWoodPost, MATERIAL_MASK.STATIC);
  // Bottom plank intact, upper planks breached/snapped in center
  woodDamaged.addBox(0, 0.20, 0, 0.96, 0.22, 0.88, cWoodB, MATERIAL_MASK.STATIC);
  woodDamaged.addBox(-0.30, 0.50, 0, 0.38, 0.21, 0.90, cWoodA, MATERIAL_MASK.STATIC);
  woodDamaged.addBox(0.32, 0.52, 0, 0.34, 0.21, 0.90, cWoodA, MATERIAL_MASK.STATIC);
  woodDamaged.withTransform(-0.31, 0.78, 0.04, 0, 0, -0.18, 1, 1, 1, (m) => {
    m.addBox(0, 0, 0, 0.34, 0.19, 0.84, cWoodC, MATERIAL_MASK.STATIC);
  });
  woodDamaged.withTransform(0.34, 0.76, -0.04, 0, 0, 0.22, 1, 1, 1, (m) => {
    m.addBox(0, 0, 0, 0.30, 0.19, 0.84, cWoodChar, MATERIAL_MASK.STATIC);
  });

  // 2. MASONRY: Dressed brick courses + stone coping cap
  const masonryIntact = new MeshBuilder();
  const cMortar = parseColorRGB('#786a5e');
  const cBrickA = parseColorRGB('#c77d5e');
  const cBrickB = parseColorRGB('#b36b4d');
  const cBrickC = parseColorRGB('#d48e6c');
  const cCoping = parseColorRGB('#e3dacb');
  const cSoot = parseColorRGB('#544841');
  masonryIntact.addBox(0, 0.46, 0, 0.96, 0.90, 0.78, cMortar, MATERIAL_MASK.STATIC);
  const brickPalette = [cBrickA, cBrickB, cBrickC];
  for (let row = 0; row < 4; row += 1) {
    const ry = 0.12 + row * 0.22;
    const cols = row % 2 === 0 ? 4 : 3;
    const span = row % 2 === 0 ? 0.96 : 0.76;
    const bw = span / cols - 0.025;
    for (let c = 0; c < cols; c += 1) {
      const rx = ((c + 0.5) / cols - 0.5) * span;
      masonryIntact.addBox(rx, ry, 0, bw, 0.19, 0.92, brickPalette[(row + c) % 3], MATERIAL_MASK.STATIC);
    }
  }
  masonryIntact.addBox(0, 0.95, 0, 1.00, 0.10, 1.00, cCoping, MATERIAL_MASK.STATIC);

  const masonryDamaged = new MeshBuilder();
  // Cracked lower courses + jagged central V-breach
  masonryDamaged.addBox(0, 0.20, 0, 0.96, 0.40, 0.86, cBrickB, MATERIAL_MASK.STATIC);
  masonryDamaged.addBox(-0.29, 0.54, 0, 0.38, 0.32, 0.90, cBrickA, MATERIAL_MASK.STATIC);
  masonryDamaged.addBox(0.30, 0.52, 0, 0.36, 0.32, 0.90, cBrickC, MATERIAL_MASK.STATIC);
  masonryDamaged.addBox(0, 0.42, 0, 0.24, 0.14, 0.78, cSoot, MATERIAL_MASK.STATIC);
  masonryDamaged.addBox(-0.34, 0.78, 0, 0.28, 0.20, 0.86, cBrickC, MATERIAL_MASK.STATIC);
  masonryDamaged.addBox(0.35, 0.76, 0, 0.26, 0.20, 0.86, cBrickA, MATERIAL_MASK.STATIC);
  masonryDamaged.addBox(-0.35, 0.92, 0, 0.30, 0.09, 0.96, cCoping, MATERIAL_MASK.STATIC);
  masonryDamaged.addBox(0.36, 0.90, 0, 0.28, 0.09, 0.96, cCoping, MATERIAL_MASK.STATIC);

  // 3. SANDBAG: 3 plump staggered courses of canvas sandbags + wooden stakes
  const sandbagIntact = new MeshBuilder();
  const cBagA = parseColorRGB('#cbb78f');
  const cBagB = parseColorRGB('#baa47c');
  const cBagC = parseColorRGB('#d9c7a0');
  const cBagDark = parseColorRGB('#8a7858');
  const bagCols = [cBagA, cBagB, cBagC];
  const sandbagRows = [
    { y: 0.17, count: 4, depth: 0.96, h: 0.34 },
    { y: 0.48, count: 3, depth: 0.86, h: 0.32 },
    { y: 0.78, count: 3, depth: 0.76, h: 0.30 },
  ];
  for (let r = 0; r < sandbagRows.length; r += 1) {
    const row = sandbagRows[r];
    const span = r === 0 ? 0.96 : r === 1 ? 0.88 : 0.80;
    const bagW = span / row.count - 0.02;
    for (let c = 0; c < row.count; c += 1) {
      const bx = ((c + 0.5) / row.count - 0.5) * span;
      sandbagIntact.addTaperedBox(bx, row.y, 0, bagW, row.depth, bagW * 0.86, row.depth * 0.82, row.h, bagCols[(r + c) % 3], MATERIAL_MASK.STATIC);
    }
  }
  for (const sx of [-0.47, 0.47]) {
    sandbagIntact.addBox(sx, 0.48, 0, 0.06, 0.96, 0.30, cWoodPost, MATERIAL_MASK.STATIC);
  }

  const sandbagDamaged = new MeshBuilder();
  for (let c = 0; c < 4; c += 1) {
    const bx = ((c + 0.5) / 4 - 0.5) * 0.96;
    sandbagDamaged.addTaperedBox(bx, 0.17, 0, 0.22, 0.96, 0.19, 0.80, 0.34, bagCols[c % 3], MATERIAL_MASK.STATIC);
  }
  sandbagDamaged.addTaperedBox(-0.28, 0.46, 0.03, 0.28, 0.84, 0.23, 0.70, 0.30, cBagB, MATERIAL_MASK.STATIC);
  sandbagDamaged.addTaperedBox(0.30, 0.46, -0.03, 0.28, 0.84, 0.23, 0.70, 0.30, cBagA, MATERIAL_MASK.STATIC);
  // Torn center bag + spilled sand mound
  sandbagDamaged.addTaperedBox(0, 0.38, 0, 0.24, 0.94, 0.12, 0.54, 0.24, cBagDark, MATERIAL_MASK.STATIC);
  sandbagDamaged.addTaperedBox(-0.32, 0.72, 0, 0.22, 0.72, 0.17, 0.58, 0.26, cBagC, MATERIAL_MASK.STATIC);
  sandbagDamaged.addBox(-0.47, 0.44, 0, 0.06, 0.88, 0.30, cWoodPost, MATERIAL_MASK.STATIC);
  sandbagDamaged.addBox(0.47, 0.38, 0, 0.06, 0.76, 0.30, cWoodPost, MATERIAL_MASK.STATIC);

  // 4. CRATE: 3 clustered military supply crates with timber framing & iron clasps
  const crateIntact = new MeshBuilder();
  const cCrateA = parseColorRGB('#b08354');
  const cCrateB = parseColorRGB('#996f45');
  const cCrateC = parseColorRGB('#bf9160');
  const cCrateTrim = parseColorRGB('#5e4128');
  const crateSpecs = [
    { x: -0.33, h: 0.86, col: cCrateA },
    { x: 0.0, h: 0.98, col: cCrateC },
    { x: 0.33, h: 0.88, col: cCrateB },
  ];
  for (const cs of crateSpecs) {
    crateIntact.addBox(cs.x, cs.h * 0.5, 0, 0.30, cs.h, 0.88, cs.col, MATERIAL_MASK.STATIC);
    crateIntact.addBox(cs.x, cs.h - 0.06, 0, 0.32, 0.11, 0.96, cCrateTrim, MATERIAL_MASK.STATIC);
    crateIntact.addBox(cs.x, 0.06, 0, 0.32, 0.11, 0.96, cCrateTrim, MATERIAL_MASK.STATIC);
    crateIntact.addBox(cs.x, cs.h * 0.5, 0, 0.06, cs.h * 0.6, 0.98, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  }

  const crateDamaged = new MeshBuilder();
  crateDamaged.withTransform(-0.33, 0.40, 0, 0, 0, 0.08, 1, 1, 1, (m) => {
    m.addBox(0, 0, 0, 0.29, 0.80, 0.86, cCrateA, MATERIAL_MASK.STATIC);
    m.addBox(0, 0.36, 0, 0.31, 0.10, 0.94, cCrateTrim, MATERIAL_MASK.STATIC);
  });
  // Center crate smashed low
  crateDamaged.addBox(0, 0.20, 0, 0.28, 0.40, 0.84, cCrateTrim, MATERIAL_MASK.STATIC);
  crateDamaged.withTransform(0.02, 0.44, 0.05, 0.18, 0, -0.26, 1, 1, 1, (m) => {
    m.addBox(0, 0, 0, 0.28, 0.10, 0.88, cCrateC, MATERIAL_MASK.STATIC);
  });
  crateDamaged.withTransform(0.34, 0.38, 0, 0, 0, -0.09, 1, 1, 1, (m) => {
    m.addBox(0, 0, 0, 0.29, 0.76, 0.86, cCrateB, MATERIAL_MASK.STATIC);
    m.addBox(0, 0.34, 0, 0.31, 0.10, 0.94, cCrateTrim, MATERIAL_MASK.STATIC);
  });

  return {
    wood: { intact: woodIntact.build(), damaged: woodDamaged.build() },
    masonry: { intact: masonryIntact.build(), damaged: masonryDamaged.build() },
    sandbag: { intact: sandbagIntact.build(), damaged: sandbagDamaged.build() },
    crate: { intact: crateIntact.build(), damaged: crateDamaged.build() },
    rubbleChunk: buildRubbleChunkMesh(),
  };
}

// ============================================================================
// Living Diorama Animated Sub-Props Extraction & Meshes
// ============================================================================

/**
 * Extracts world-space anchor descriptors for animated environmental props
 * (spinning rooftop radars, spinning wind turbines, wind-swaying pines/bushes,
 * and shimmering water fountains/basins) matching `buildDioramaArchitectureMesh`
 * with zero geometry duplication.
 *
 * @param {object} map Map object returned by `generateMaze`.
 * @param {object} [themePalette] Optional theme palette overrides.
 * @returns {{
 *   radars: Array<{ x: number, y: number, z: number, scale: number, phase: number }>,
 *   turbines: Array<{ x: number, y: number, z: number, scale: number, yaw: number, speed: number, phase: number, spinAxis: 'z' }>,
 *   swayFoliage: Array<{ x: number, y: number, z: number, scale: number, kind: 'pine'|'bush', phase: number, color: [number, number, number] }>,
 *   fountains: Array<{ x: number, y: number, z: number, radius: number, width: number, depth: number }>,
 * }}
 */
export function extractAnimatedProps(map, themePalette) {
  const radars = [];
  const turbines = [];
  const swayFoliage = [];
  const fountains = [];

  if (!map || !Number.isFinite(map.width) || !Number.isFinite(map.height)) {
    return { radars, turbines, swayFoliage, fountains };
  }

  const arenaW = map.width;
  const arenaH = map.height;
  const halfW = arenaW * 0.5;
  const halfH = arenaH * 0.5;
  const cellSize = Number.isFinite(map.cellSize) && map.cellSize > 0 ? map.cellSize : 60;
  const diorama = map.diorama && typeof map.diorama === 'object' ? map.diorama : {};
  const themeName = diorama.theme || map.theme || 'sandstone';
  const pal = resolveArchPalette(themeName, themePalette);
  const foliageColor = parseColorRGB(pal.foliageLight);

  const blocks = Array.isArray(diorama.blocks) ? diorama.blocks : [];
  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i];
    const layout = computeBlockLayout(blk, cellSize, halfW, halfH);
    const { bw, bd, wx, wz, roofTopY, effectiveProp } = layout;

    if (effectiveProp === 'radar') {
      radars.push({
        x: wx,
        y: roofTopY + 10.6,
        z: wz,
        scale: 1.0,
        phase: (i * 1.1) % TWO_PI,
      });
    } else if (effectiveProp === 'vents' || effectiveProp === 'turbine') {
      const off = Math.min(bw, bd) * 0.2;
      const yaw = DEFAULT_TURBINE_YAW;
      turbines.push({
        x: wx + off + Math.sin(yaw) * 2.3,
        y: roofTopY + 14.0,
        z: wz + off * 0.6 + Math.cos(yaw) * 2.3,
        scale: 1.0,
        yaw,
        speed: 2.6 + (i % 3) * 0.45,
        phase: (i * 1.7) % TWO_PI,
        spinAxis: 'z',
      });
    } else if (effectiveProp === 'trees') {
      const spanX = Math.max(8, bw * 0.22);
      const spanZ = Math.max(8, bd * 0.22);
      if (bw > bd * 1.35) {
        swayFoliage.push({
          x: wx - spanX,
          y: roofTopY + 4.8 * 0.95,
          z: wz - 2,
          scale: 0.95,
          kind: 'pine',
          phase: hash2D(i * 3, 11) * TWO_PI,
          color: foliageColor,
        });
        swayFoliage.push({
          x: wx,
          y: roofTopY,
          z: wz + 4,
          scale: 0.85,
          kind: 'bush',
          phase: hash2D(i * 3 + 1, 23) * TWO_PI,
          color: foliageColor,
        });
      } else {
        swayFoliage.push({
          x: wx - spanX * 0.5,
          y: roofTopY + 4.8 * 0.98,
          z: wz - spanZ * 0.4,
          scale: 0.98,
          kind: 'pine',
          phase: hash2D(i * 3, 17) * TWO_PI,
          color: foliageColor,
        });
        swayFoliage.push({
          x: wx + spanX * 0.6,
          y: roofTopY,
          z: wz + spanZ * 0.45,
          scale: 0.85,
          kind: 'bush',
          phase: hash2D(i * 3 + 2, 31) * TWO_PI,
          color: foliageColor,
        });
      }
    }
  }

  // Rim foliage props (pines & bushes)
  const rimProps = Array.isArray(diorama.rimProps) && diorama.rimProps.length > 0 ? diorama.rimProps : FALLBACK_RIM_PROPS;
  for (let i = 0; i < rimProps.length; i += 1) {
    const p = resolveRimPropPlacement(rimProps[i], arenaW, arenaH);
    const s = p.scale * 0.95;
    if (p.kind === 'pine') {
      swayFoliage.push({
        x: p.x,
        y: p.yBase + 4.8 * s,
        z: p.z,
        scale: s,
        kind: 'pine',
        phase: hash2D(i + 101, arenaW | 0) * TWO_PI,
        color: foliageColor,
      });
    } else if (p.kind === 'bush') {
      swayFoliage.push({
        x: p.x,
        y: p.yBase,
        z: p.z,
        scale: s,
        kind: 'bush',
        phase: hash2D(i + 211, arenaH | 0) * TWO_PI,
        color: foliageColor,
      });
    }
  }

  // Water basins / fountains
  const floorZones = Array.isArray(diorama.floorZones) ? diorama.floorZones : [];
  for (let i = 0; i < floorZones.length; i += 1) {
    const z = floorZones[i];
    if (z.kind === 'water_basin' || z.kind === 'fountain') {
      const zw = (z.w || 1) * cellSize;
      const zd = (z.h || 1) * cellSize;
      fountains.push({
        x: (z.c + (z.w || 1) * 0.5) * cellSize - halfW,
        y: 0.25,
        z: (z.r + (z.h || 1) * 0.5) * cellSize - halfH,
        radius: Math.min(zw, zd) * 0.34,
        width: zw,
        depth: zd,
      });
    }
  }

  return { radars, turbines, swayFoliage, fountains };
}

/**
 * Builds reusable lean 3D meshes for all animated diorama environmental props:
 * - `radarDish`: Pivoted at `(0,0,0)`, spins smoothly around `+Y`.
 * - `windTurbine`: 3-blade mini wind-turbine rotor pivoted at `(0,0,0)`, spins around `+Z`
 *   (use `mat4TRS(t.x, t.y, t.z, 0, t.yaw, spinAngle, t.scale, t.scale, t.scale)`).
 * - `pineCanopy`: 3 stacked cel-shaded pine tiers pivoted at base `(0,0,0)` (`MATERIAL_MASK.PRIMARY`
 *   with tonal gradient so `uPrimaryColor` tints cleanly to each theme's foliage!).
 * - `bushCluster`: 3 overlapping cel-shaded bush spheres pivoted at base `(0,0,0)` (`MATERIAL_MASK.PRIMARY`).
 * - `rubbleChunk`: Faceted debris chunk (`MATERIAL_MASK.PRIMARY`, unit radius ~1.0).
 *
 * @returns {{
 *   radarDish: ReturnType<MeshBuilder['build']>,
 *   windTurbine: ReturnType<MeshBuilder['build']>,
 *   pineCanopy: ReturnType<MeshBuilder['build']>,
 *   bushCluster: ReturnType<MeshBuilder['build']>,
 *   rubbleChunk: ReturnType<MeshBuilder['build']>,
 * }}
 */
export function buildAnimatedPropMeshes() {
  // 1. Rotating tilted radar dish head pivoted at (0,0,0)
  const radarDish = new MeshBuilder();
  radarDish.withTransform(0, 0, 0, 0.55, 0, 0, 1, 1, 1, (m) => {
    m.addCylinder(0, 0, 0, 6.4, 3.0, 2.2, 8, [0.76, 0.82, 0.88], MATERIAL_MASK.METALLIC);
    m.addCylinder(0, 2.9, 0, 0.45, 0.35, 4.2, 6, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
    m.addSphere(0, 5.2, 0, 1.1, 1.1, 1.1, 4, 6, parseColorRGB('#fb923c'), MATERIAL_MASK.EMISSIVE);
  });

  // 2. 3-blade miniature rooftop wind-turbine rotor (in XY plane, spins around +Z)
  const windTurbine = new MeshBuilder();
  windTurbine.addCone(0, 0, 0.7, 1.1, 1.8, 6, [0.95, 0.76, 0.30], MATERIAL_MASK.STATIC, 'z');
  windTurbine.addCylinder(0, 0, -0.1, 1.1, 1.1, 0.8, 6, C_STEEL_DARK, MATERIAL_MASK.METALLIC, 'z');
  for (let i = 0; i < 3; i += 1) {
    windTurbine.withTransform(0, 0, 0.15, 0, 0, (i * TWO_PI) / 3, 1, 1, 1, (m) => {
      m.addTaperedBox(0, 4.4, 0, 1.45, 0.42, 0.65, 0.24, 7.6, [0.96, 0.98, 1.0], MATERIAL_MASK.STATIC);
    });
  }

  // 3. Wind-swaying 3-tier pine canopy pivoted at base (0,0,0), tinted via uPrimaryColor
  const pineCanopy = new MeshBuilder();
  pineCanopy.addCone(0, 4.4, 0, 7.6, 9.2, 7, [0.72, 0.80, 0.74], MATERIAL_MASK.PRIMARY);
  pineCanopy.addCone(0, 10.0, 0, 6.0, 8.4, 7, [0.86, 0.90, 0.86], MATERIAL_MASK.PRIMARY, 'y', 0.35);
  pineCanopy.addCone(0, 14.8, 0, 4.1, 7.2, 7, [1.0, 1.0, 1.0], MATERIAL_MASK.PRIMARY, 'y', 0.7);

  // 4. Wind-swaying bush cluster pivoted at base (0,0,0), tinted via uPrimaryColor
  const bushCluster = new MeshBuilder();
  bushCluster.addSphere(0, 3.2, 0, 5.0, 3.8, 4.8, 5, 7, [0.76, 0.82, 0.78], MATERIAL_MASK.PRIMARY);
  bushCluster.addSphere(3.4, 2.6, 1.4, 3.6, 2.9, 3.5, 5, 7, [1.0, 1.0, 1.0], MATERIAL_MASK.PRIMARY);
  bushCluster.addSphere(-3.0, 2.4, -1.2, 3.4, 2.7, 3.4, 5, 7, [0.88, 0.92, 0.88], MATERIAL_MASK.PRIMARY);

  return {
    radarDish: radarDish.build(),
    windTurbine: windTurbine.build(),
    pineCanopy: pineCanopy.build(),
    bushCluster: bushCluster.build(),
    rubbleChunk: buildRubbleChunkMesh(),
  };
}

// ============================================================================
// 10 Floating Collectible Power-Up Crate Meshes (NO MINE!)
// ============================================================================

/**
 * Builds the 10 distinct collectible 3D power-up crate meshes centered near `(0, 0, 0)`
 * so the renderer can bob & rotate them cleanly above the diorama deck.
 *
 * Strictly 10 kinds: `SHIELD`, `SCATTER`, `LASER`, `OVERDRIVE`, `HOMING`, `EMP`,
 * `AMMO_BOX`, `CLOAK`, `SHOCKWAVE`, `BREACHER`.
 *
 * @returns {Record<'SHIELD'|'SCATTER'|'LASER'|'OVERDRIVE'|'HOMING'|'EMP'|'AMMO_BOX'|'CLOAK'|'SHOCKWAVE'|'BREACHER', ReturnType<MeshBuilder['build']>>}
 */
export function buildPowerupCrateMeshes() {
  // 1. SHIELD: Glowing sky-blue hexagonal energy orb caged in titanium protective ring & corner shields
  const shield = new MeshBuilder();
  const cShieldGlow = parseColorRGB('#38bdf8');
  const cShieldTrim = parseColorRGB('#bae6fd');
  shield.addSphere(0, 0, 0, 5.2, 5.2, 5.2, 5, 6, cShieldGlow, MATERIAL_MASK.EMISSIVE);
  shield.addTorusOrRing(0, 0, 0, 7.6, 1.05, 8, 6, cShieldTrim, MATERIAL_MASK.METALLIC, 'y');
  shield.addTorusOrRing(0, 0, 0, 7.4, 0.85, 8, 6, C_STEEL_BRIGHT, MATERIAL_MASK.METALLIC, 'x');
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * TWO_PI + Math.PI / 4;
    shield.withTransform(Math.cos(a) * 8.2, 0, -Math.sin(a) * 8.2, 0, a, 0, 1, 1, 1, (m) => {
      m.addBeveledBox(0, 0, 0, 1.8, 6.2, 4.4, 0.3, cShieldTrim, MATERIAL_MASK.STATIC);
    });
  }

  // 2. SCATTER: Tri-warhead orange ordnance rack with 3 angled shells
  const scatter = new MeshBuilder();
  const cScatter = parseColorRGB('#fb923c');
  const cScatterTip = parseColorRGB('#fef08a');
  scatter.addBeveledBox(0, -3.2, 0, 13.5, 3.6, 11.0, 0.6, cScatter, MATERIAL_MASK.STATIC);
  scatter.addBeveledBox(0, -1.2, 0, 12.0, 1.4, 9.6, 0.3, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  for (const [ox, oz, tiltZ] of [[-3.6, 0, 0.16], [0, 0, 0], [3.6, 0, -0.16]]) {
    scatter.withTransform(ox, 2.2, oz, 0, 0, tiltZ, 1, 1, 1, (m) => {
      m.addCylinder(0, -0.8, 0, 1.9, 1.85, 5.8, 8, C_STEEL_BRIGHT, MATERIAL_MASK.METALLIC);
      m.addCone(0, 4.2, 0, 1.85, 4.4, 8, cScatterTip, MATERIAL_MASK.EMISSIVE);
    });
  }

  // 3. LASER: Tall glowing magenta crystal prism emitter between angular emitter rings
  const laser = new MeshBuilder();
  const cLaserGlow = parseColorRGB('#e879f9');
  const cLaserCore = parseColorRGB('#f5d0fe');
  laser.addCone(0, 4.6, 0, 4.2, 7.6, 6, cLaserGlow, MATERIAL_MASK.EMISSIVE);
  laser.withTransform(0, -4.6, 0, Math.PI, 0, 0, 1, 1, 1, (m) => {
    m.addCone(0, 0, 0, 4.2, 7.6, 6, cLaserGlow, MATERIAL_MASK.EMISSIVE);
  });
  laser.addPrism(0, 0, 0, 4.6, 2.2, 6, cLaserCore, MATERIAL_MASK.EMISSIVE);
  laser.addTorusOrRing(0, 3.6, 0, 6.8, 0.9, 6, 5, C_STEEL_BRIGHT, MATERIAL_MASK.METALLIC);
  laser.addTorusOrRing(0, -3.6, 0, 6.8, 0.9, 6, 5, C_STEEL_BRIGHT, MATERIAL_MASK.METALLIC);
  for (let i = 0; i < 3; i += 1) {
    const a = (i / 3) * TWO_PI;
    laser.withTransform(Math.cos(a) * 6.8, 0, -Math.sin(a) * 6.8, 0, a, 0, 1, 1, 1, (m) => {
      m.addBeveledBox(0, 0, 0, 1.6, 8.2, 2.0, 0.25, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
    });
  }

  // 4. OVERDRIVE: Twin-bolt golden turbo core
  const overdrive = new MeshBuilder();
  const cOverGold = parseColorRGB('#fbbf24');
  const cOverBright = parseColorRGB('#fef08a');
  overdrive.addPrism(0, 0, 0, 5.4, 11.2, 8, cOverGold, MATERIAL_MASK.STATIC);
  overdrive.addCylinder(0, 6.2, 0, 4.6, 3.8, 2.0, 8, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  overdrive.addCylinder(0, -6.2, 0, 3.8, 4.6, 2.0, 8, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  overdrive.addTorusOrRing(0, 0, 0, 6.0, 0.85, 10, 5, cOverBright, MATERIAL_MASK.EMISSIVE);
  for (const s of [-1, 1]) {
    overdrive.withTransform(s * 6.6, 1.6, 0, 0, 0, s * -0.45, 1, 1, 1, (m) => {
      m.addBeveledBox(0, 0, 0, 2.0, 7.6, 2.2, 0.25, cOverBright, MATERIAL_MASK.EMISSIVE);
    });
    overdrive.withTransform(s * 5.8, -2.4, 0, 0, 0, s * 0.45, 1, 1, 1, (m) => {
      m.addBeveledBox(0, 0, 0, 1.8, 6.4, 2.0, 0.25, cOverGold, MATERIAL_MASK.EMISSIVE);
    });
  }

  // 5. HOMING: Finned mini-missile pod
  const homing = new MeshBuilder();
  const cHoming = parseColorRGB('#84cc16');
  const cHomingGlow = parseColorRGB('#d9f99d');
  homing.addBeveledBox(0, -4.6, 0, 11.4, 2.6, 11.4, 0.5, cHoming, MATERIAL_MASK.STATIC);
  homing.withTransform(0, 1.6, 0, 0, 0, -0.35, 1, 1, 1, (m) => {
    m.addCylinder(0, 0, 0, 2.4, 2.2, 9.6, 8, [0.92, 0.95, 0.98], MATERIAL_MASK.METALLIC);
    m.addCone(0, 6.8, 0, 2.2, 4.2, 8, cHomingGlow, MATERIAL_MASK.EMISSIVE);
    m.addCylinder(0, -5.2, 0, 1.6, 1.8, 1.4, 8, parseColorRGB('#fb923c'), MATERIAL_MASK.EMISSIVE);
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * TWO_PI + Math.PI / 4;
      m.withTransform(Math.cos(a) * 2.8, -3.0, -Math.sin(a) * 2.8, 0, a, 0, 1, 1, 1, (fin) => {
        fin.addBeveledBox(0, 0, 0, 2.6, 3.6, 0.7, 0.12, cHoming, MATERIAL_MASK.STATIC);
      });
    }
  });

  // 6. EMP: Copper & cyan miniature Tesla coil
  const emp = new MeshBuilder();
  const cCopper = parseColorRGB('#d97742');
  const cEmpGlow = parseColorRGB('#22d3ee');
  const cEmpCore = parseColorRGB('#a5f3fc');
  emp.addPrism(0, -5.6, 0, 6.4, 3.0, 8, C_STEEL_DARK, MATERIAL_MASK.METALLIC, 0, 5.4);
  emp.addCylinder(0, -0.2, 0, 2.2, 2.0, 8.6, 8, cCopper, MATERIAL_MASK.METALLIC);
  for (const ry of [-2.8, -0.4, 2.0]) {
    emp.addTorusOrRing(0, ry, 0, 4.6, 0.85, 10, 5, cCopper, MATERIAL_MASK.METALLIC);
  }
  emp.addTorusOrRing(0, 5.2, 0, 5.2, 1.25, 10, 6, cEmpGlow, MATERIAL_MASK.EMISSIVE);
  emp.addSphere(0, 5.4, 0, 2.8, 2.8, 2.8, 6, 8, cEmpCore, MATERIAL_MASK.EMISSIVE);

  // 7. AMMO_BOX: Olive-drab military ammo box with propped lid clasp + 3 gleaming golden rounds!
  const ammoBox = new MeshBuilder();
  const cOlive = parseColorRGB('#5d7543');
  const cOliveDark = parseColorRGB('#3d4f2b');
  const cOliveLid = parseColorRGB('#718c52');
  const cBrass = parseColorRGB('#eab308');
  const cGoldTip = parseColorRGB('#fef08a');
  // Main rugged box body & corner reinforcement trim
  ammoBox.addBeveledBox(0, -2.4, 0, 13.6, 7.6, 9.4, 0.65, cOlive, MATERIAL_MASK.STATIC);
  ammoBox.addBox(0, -5.6, 0, 14.2, 1.5, 10.0, cOliveDark, MATERIAL_MASK.STATIC);
  // Front gleaming brass latch clasp
  ammoBox.addBeveledBox(0, -1.6, 4.9, 3.2, 4.2, 1.1, 0.2, cBrass, MATERIAL_MASK.METALLIC);
  // Hinged angled lid tilted slightly open toward -Z so the 3 golden rounds shine out!
  ammoBox.withTransform(0, 2.6, -4.4, -0.52, 0, 0, 1, 1, 1, (m) => {
    m.addBeveledBox(0, 0.9, 4.2, 14.0, 1.8, 9.6, 0.4, cOliveLid, MATERIAL_MASK.STATIC);
    m.addBox(0, 2.2, 4.2, 5.8, 0.9, 1.2, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  });
  // 3 gleaming brass/golden bullet cartridges rising from top
  for (const bx of [-3.6, 0, 3.6]) {
    ammoBox.addCylinder(bx, 2.4, 0.8, 1.45, 1.4, 4.4, 8, cBrass, MATERIAL_MASK.METALLIC);
    ammoBox.addCone(bx, 6.2, 0.8, 1.4, 3.4, 8, cGoldTip, MATERIAL_MASK.EMISSIVE);
  }

  // 8. CLOAK: Faceted crystalline stealth octahedron suspended inside sleek dark-metal gyro brackets
  const cloak = new MeshBuilder();
  const cCloakCore = parseColorRGB('#a78bfa');
  const cCloakCyan = parseColorRGB('#67e8f9');
  const cCloakDark = parseColorRGB('#283142');
  const cCloakTrim = parseColorRGB('#7c3aed');
  // Crystalline stealth double-pyramid core
  cloak.addCone(0, 3.6, 0, 4.6, 7.2, 4, cCloakCore, MATERIAL_MASK.EMISSIVE);
  cloak.withTransform(0, -3.6, 0, Math.PI, 0, 0, 1, 1, 1, (m) => {
    m.addCone(0, 0, 0, 4.6, 7.2, 4, cCloakCyan, MATERIAL_MASK.EMISSIVE);
  });
  // Interlocking sleek dark titanium gyro rings
  cloak.withTransform(0, 0, 0, 0.48, 0, 0.32, 1, 1, 1, (m) => {
    m.addTorusOrRing(0, 0, 0, 7.6, 0.8, 8, 5, cCloakDark, MATERIAL_MASK.METALLIC, 'y');
  });
  cloak.withTransform(0, 0, 0, -0.52, 0.4, -0.35, 1, 1, 1, (m) => {
    m.addTorusOrRing(0, 0, 0, 7.2, 0.72, 8, 5, cCloakTrim, MATERIAL_MASK.METALLIC, 'x');
  });
  // 4 stealth angular corner shrouds
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * TWO_PI + Math.PI / 4;
    cloak.withTransform(Math.cos(a) * 7.8, 0, -Math.sin(a) * 7.8, 0, a, 0, 1, 1, 1, (m) => {
      m.addTaperedBox(0, 0, 0, 1.6, 3.2, 1.0, 1.8, 4.6, cCloakDark, MATERIAL_MASK.METALLIC);
    });
  }

  // 9. SHOCKWAVE: Twin concentric beveled cobalt-silver repulsion rings cradling pulsing white-cyan sphere
  const shockwave = new MeshBuilder();
  const cShockCobalt = parseColorRGB('#2563eb');
  const cShockSilver = parseColorRGB('#cbd5e1');
  const cShockCore = parseColorRGB('#e0f2fe');
  shockwave.addSphere(0, 0, 0, 4.2, 4.2, 4.2, 6, 8, cShockCore, MATERIAL_MASK.EMISSIVE);
  shockwave.addTorusOrRing(0, 0, 0, 6.8, 1.15, 10, 6, cShockCobalt, MATERIAL_MASK.STATIC, 'y');
  shockwave.withTransform(0, 0, 0, 0.58, 0.35, 0, 1, 1, 1, (m) => {
    m.addTorusOrRing(0, 0, 0, 8.6, 0.9, 10, 5, cShockSilver, MATERIAL_MASK.METALLIC, 'y');
  });
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * TWO_PI;
    shockwave.addBeveledBox(Math.cos(a) * 7.2, 0, -Math.sin(a) * 7.2, 2.2, 2.8, 2.2, 0.3, cShockSilver, MATERIAL_MASK.METALLIC);
  }

  // 10. BREACHER: Chunky armored demolition bunker-buster warhead with hazard stripes & glowing tip
  const breacher = new MeshBuilder();
  const cBreachOrange = parseColorRGB('#f97316');
  const cBreachRed = parseColorRGB('#dc2626');
  const cBreachGlow = parseColorRGB('#fef08a');
  // Heavy armored ordnance cradle base
  breacher.addBeveledBox(0, -4.8, 0, 12.2, 2.8, 10.4, 0.5, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
  breacher.withTransform(0, 1.4, 0, 0, 0, -0.42, 1, 1, 1, (m) => {
    // Chunky bunker-buster warhead cylinder + crimson hazard collar
    m.addCylinder(0, -0.4, 0, 3.3, 3.0, 8.2, 8, cBreachOrange, MATERIAL_MASK.STATIC);
    m.addCylinder(0, 1.0, 0, 3.35, 3.3, 2.2, 8, cBreachRed, MATERIAL_MASK.STATIC);
    m.addCylinder(0, -2.6, 0, 3.4, 3.35, 1.6, 8, C_STEEL_DARK, MATERIAL_MASK.METALLIC);
    // Fiery pointed demolition breaching cone
    m.addCone(0, 6.2, 0, 3.0, 5.2, 8, cBreachGlow, MATERIAL_MASK.EMISSIVE);
    // 4 chunky armored stabilizer tail fins
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * TWO_PI + Math.PI / 4;
      m.withTransform(Math.cos(a) * 3.6, -3.4, -Math.sin(a) * 3.6, 0, a, 0, 1, 1, 1, (fin) => {
        fin.addBeveledBox(0, 0, 0, 2.8, 3.8, 1.1, 0.2, cBreachRed, MATERIAL_MASK.STATIC);
      });
    }
  });

  return {
    SHIELD: shield.build(),
    SCATTER: scatter.build(),
    LASER: laser.build(),
    OVERDRIVE: overdrive.build(),
    HOMING: homing.build(),
    EMP: emp.build(),
    AMMO_BOX: ammoBox.build(),
    CLOAK: cloak.build(),
    SHOCKWAVE: shockwave.build(),
    BREACHER: breacher.build(),
  };
}

// ============================================================================
// Reusable 3D Combat & Weather FX Primitives
// ============================================================================

function addJaggedBoltSegment(b, p0, p1, r0, r1, color, mask) {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const dz = p1[2] - p0[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-5) return;
  const ux = dx / len, uy = dy / len, uz = dz / len;

  const refX = Math.abs(uy) < 0.9 ? 0 : 1;
  const refY = Math.abs(uy) < 0.9 ? 1 : 0;
  const refZ = 0;

  let ax = refY * uz - refZ * uy;
  let ay = refZ * ux - refX * uz;
  let az = refX * uy - refY * ux;
  const al = Math.hypot(ax, ay, az);
  ax /= al; ay /= al; az /= al;

  const bx = uy * az - uz * ay;
  const by = uz * ax - ux * az;
  const bz = ux * ay - uy * ax;

  const dirs = [
    [ax, ay, az],
    [bx, by, bz],
    [-ax, -ay, -az],
    [-bx, -by, -bz],
  ];
  const ring0 = dirs.map((d) => [p0[0] + d[0] * r0, p0[1] + d[1] * r0, p0[2] + d[2] * r0]);
  const ring1 = dirs.map((d) => [p1[0] + d[0] * r1, p1[1] + d[1] * r1, p1[2] + d[2] * r1]);
  const ctr = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5, (p0[2] + p1[2]) * 0.5];

  for (let i = 0; i < 4; i += 1) {
    const ni = (i + 1) % 4;
    b._addOutwardQuad(ring0[i], ring0[ni], ring1[ni], ring1[i], ctr, color, mask);
  }
  b._addOutwardQuad(ring0[0], ring0[1], ring0[2], ring0[3], ctr, color, mask);
  b._addOutwardQuad(ring1[0], ring1[1], ring1[2], ring1[3], ctr, color, mask);
}

/**
 * Builds reusable unit-scale 3D combat & weather FX primitive meshes:
 * Wave 1: `sphere`, `lowPolySphere`, `missile`, `beamCylinder`, `shieldDome`,
 *         `ring`, `diamond`, `disc`, `quad`, `box`.
 * Wave 2: `rainDrop`, `snowflake`, `gustRibbon`, `lightningBolt`, `breacherShell`, `shockwaveDome`.
 */
export function buildFxPrimitives() {
  // 1. Unit sphere (radius 1.0, PRIMARY so uPrimaryColor tints cleanly)
  const sphere = new MeshBuilder();
  sphere.addSphere(0, 0, 0, 1.0, 1.0, 1.0, 9, 14, [1, 1, 1], MATERIAL_MASK.PRIMARY);

  // 2. Coarser faceted sphere (for crisp anime smoke clouds / explosive chunks)
  const lowPolySphere = new MeshBuilder();
  lowPolySphere.addSphere(0, 0, 0, 1.0, 1.0, 1.0, 5, 8, [1, 1, 1], MATERIAL_MASK.PRIMARY);

  // 3. Finned homing missile pointing along +X (length ~10, radius ~1.8)
  const missile = new MeshBuilder();
  missile.addCylinder(0, 0, 0, 1.65, 1.55, 6.2, 8, [1, 1, 1], MATERIAL_MASK.PRIMARY, 'x');
  missile.addCone(4.8, 0, 0, 1.55, 3.6, 8, [1.0, 0.96, 0.85], MATERIAL_MASK.EMISSIVE, 'x');
  missile.addCylinder(-3.6, 0, 0, 1.1, 1.3, 1.2, 8, parseColorRGB('#fb923c'), MATERIAL_MASK.EMISSIVE, 'x');
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * TWO_PI + Math.PI / 4;
    missile.withTransform(-2.2, Math.cos(a) * 2.0, Math.sin(a) * 2.0, a, 0, 0, 1, 1, 1, (m) => {
      m.addBeveledBox(0, 0, 0, 2.8, 2.0, 0.55, 0.1, [1, 1, 1], MATERIAL_MASK.SECONDARY);
    });
  }

  // 4. Unit beam cylinder spanning X in [0..1], radius 1.0, EMISSIVE white
  const beamCylinder = new MeshBuilder();
  beamCylinder.addCylinder(0.5, 0, 0, 1.0, 1.0, 1.0, 10, [1, 1, 1], MATERIAL_MASK.EMISSIVE, 'x');

  // 5. Unit hexagonal protective shield dome (base Y = 0, radius 1.0, height 1.0)
  const shieldDome = new MeshBuilder();
  shieldDome.addHexDome(0, 0, 0, 1.0, 1.0, 3, [1, 1, 1], MATERIAL_MASK.PRIMARY, 8);

  // 6. Unit horizontal shockwave / halo ring in XZ plane (majorR = 1.0, minorR = 0.11)
  const ring = new MeshBuilder();
  ring.addTorusOrRing(0, 0, 0, 1.0, 0.11, 20, 6, [1, 1, 1], MATERIAL_MASK.PRIMARY, 'y');

  // 7. Unit vertical diamond / octahedron prism (for laser bounce nodes & markers)
  const diamond = new MeshBuilder();
  diamond.addCone(0, 0.5, 0, 0.72, 1.0, 4, [1, 1, 1], MATERIAL_MASK.EMISSIVE);
  diamond.withTransform(0, -0.5, 0, Math.PI, 0, 0, 1, 1, 1, (m) => {
    m.addCone(0, 0, 0, 0.72, 1.0, 4, [1, 1, 1], MATERIAL_MASK.EMISSIVE);
  });

  // 8. Unit flat ground disc in XZ plane at Y = 0 facing +Y (contact shadows, rings)
  const disc = new MeshBuilder();
  const discSegs = 20;
  const center = [0, 0, 0];
  for (let i = 0; i < discSegs; i += 1) {
    const a0 = (i / discSegs) * TWO_PI;
    const a1 = ((i + 1) / discSegs) * TWO_PI;
    disc.addTri(
      center,
      [Math.cos(a0), 0, -Math.sin(a0)],
      [Math.cos(a1), 0, -Math.sin(a1)],
      [1, 1, 1],
      MATERIAL_MASK.PRIMARY,
      [0.5, 0.5],
      [0.5 + 0.5 * Math.cos(a0), 0.5 - 0.5 * Math.sin(a0)],
      [0.5 + 0.5 * Math.cos(a1), 0.5 - 0.5 * Math.sin(a1)]
    );
  }

  // 9. Unit vertical double-sided barrier quad (X in [-0.5, 0.5], Y in [0, 1], Z = 0)
  const quad = new MeshBuilder();
  quad.addQuad([-0.5, 1.0, 0], [-0.5, 0.0, 0], [0.5, 0.0, 0], [0.5, 1.0, 0], [1, 1, 1], MATERIAL_MASK.EMISSIVE, [0, 0], [0, 1], [1, 1], [1, 0]);
  quad.addQuad([0.5, 1.0, 0], [0.5, 0.0, 0], [-0.5, 0.0, 0], [-0.5, 1.0, 0], [1, 1, 1], MATERIAL_MASK.EMISSIVE, [0, 0], [0, 1], [1, 1], [1, 0]);

  // 10. Unit centered 1x1x1 cube (debris chunks, sparks, 3D ribbon trail segments)
  const box = new MeshBuilder();
  box.addBox(0, 0, 0, 1.0, 1.0, 1.0, [1, 1, 1], MATERIAL_MASK.PRIMARY);

  // 11. rainDrop: Thin tapered vertical cel rain streak blade (Y in [-0.5, +0.5], 8 tris!)
  const rainDrop = new MeshBuilder();
  const rdCtr = [0, -0.1, 0];
  const rdTop = [0, 0.5, 0];
  const rdBot = [0, -0.5, 0];
  const rdRing = [
    [0.09, -0.18, 0],
    [0, -0.18, -0.09],
    [-0.09, -0.18, 0],
    [0, -0.18, 0.09],
  ];
  for (let i = 0; i < 4; i += 1) {
    const ni = (i + 1) % 4;
    rainDrop._addOutwardTri(rdRing[i], rdRing[ni], rdTop, rdCtr, [0.88, 0.96, 1.0], MATERIAL_MASK.EMISSIVE);
    rainDrop._addOutwardTri(rdRing[ni], rdRing[i], rdBot, rdCtr, [0.75, 0.90, 1.0], MATERIAL_MASK.EMISSIVE);
  }

  // 12. snowflake: Crisp 6-point hexagonal crystal flake (radius 1.0, lean 54 tris)
  const snowflake = new MeshBuilder();
  const cSnow = [0.97, 0.99, 1.0];
  snowflake.addPrism(0, 0, 0, 0.44, 0.24, 6, cSnow, MATERIAL_MASK.EMISSIVE);
  for (let i = 0; i < 3; i += 1) {
    snowflake.withTransform(0, 0, 0, 0, (i * Math.PI) / 3, 0, 1, 1, 1, (m) => {
      m.addBox(0, 0, 0, 2.0, 0.18, 0.24, cSnow, MATERIAL_MASK.EMISSIVE);
    });
  }

  // 13. gustRibbon: Curved double-sided wind streak along X in [-0.5, +0.5] (PRIMARY white for weather tint)
  const gustRibbon = new MeshBuilder();
  const gSegs = 6;
  const gTop = [];
  const gBot = [];
  for (let i = 0; i <= gSegs; i += 1) {
    const u = i / gSegs;
    const x = u - 0.5;
    const y = Math.sin(u * TWO_PI) * 0.08;
    const z = Math.sin(u * Math.PI) * 0.14;
    const halfH = Math.max(0.015, Math.sin(u * Math.PI) * 0.14);
    gTop.push([x, y + halfH, z]);
    gBot.push([x, y - halfH, z]);
  }
  for (let i = 0; i < gSegs; i += 1) {
    gustRibbon.addQuad(gTop[i], gBot[i], gBot[i + 1], gTop[i + 1], [1, 1, 1], MATERIAL_MASK.PRIMARY);
    gustRibbon.addQuad(gTop[i + 1], gBot[i + 1], gBot[i], gTop[i], [1, 1, 1], MATERIAL_MASK.PRIMARY);
  }

  // 14. lightningBolt: High-contrast jagged vertical emissive lightning bolt from Y=0 to Y=180 + 2 side forks!
  const lightningBolt = new MeshBuilder();
  const cBoltCore = [0.95, 0.99, 1.0];
  const cBoltFork = [0.65, 0.92, 1.0];
  const boltPts = [
    [0, 0, 0],
    [7.5, 28, -4.5],
    [-8.5, 58, 5.0],
    [11.0, 92, -6.5],
    [-9.5, 126, 6.0],
    [6.5, 154, -3.5],
    [0, 180, 0],
  ];
  for (let i = 0; i < boltPts.length - 1; i += 1) {
    const r0 = 2.6 + (i / (boltPts.length - 1)) * 2.4;
    const r1 = 2.6 + ((i + 1) / (boltPts.length - 1)) * 2.4;
    addJaggedBoltSegment(lightningBolt, boltPts[i], boltPts[i + 1], r0, r1, cBoltCore, MATERIAL_MASK.EMISSIVE);
  }
  // Fork branch 1 (mid-high)
  addJaggedBoltSegment(lightningBolt, boltPts[4], [-22, 102, 14], 2.2, 1.3, cBoltFork, MATERIAL_MASK.EMISSIVE);
  addJaggedBoltSegment(lightningBolt, [-22, 102, 14], [-30, 78, 18], 1.3, 0.4, cBoltFork, MATERIAL_MASK.EMISSIVE);
  // Fork branch 2 (mid-low)
  addJaggedBoltSegment(lightningBolt, boltPts[3], [24, 68, -14], 2.0, 1.1, cBoltFork, MATERIAL_MASK.EMISSIVE);
  addJaggedBoltSegment(lightningBolt, [24, 68, -14], [32, 46, -18], 1.1, 0.4, cBoltFork, MATERIAL_MASK.EMISSIVE);

  // 15. breacherShell: Chunky heavy finned demolition shell along +X (length ~13.5, radius ~2.5)
  const breacherShell = new MeshBuilder();
  breacherShell.addCylinder(0, 0, 0, 2.45, 2.30, 7.2, 8, [1, 1, 1], MATERIAL_MASK.PRIMARY, 'x');
  breacherShell.addCylinder(-1.4, 0, 0, 2.6, 2.55, 2.0, 8, C_STEEL_DARK, MATERIAL_MASK.METALLIC, 'x');
  breacherShell.addCone(5.8, 0, 0, 2.30, 4.4, 8, parseColorRGB('#fef08a'), MATERIAL_MASK.EMISSIVE, 'x');
  breacherShell.addCylinder(-4.3, 0, 0, 1.55, 1.85, 1.5, 8, parseColorRGB('#fb923c'), MATERIAL_MASK.EMISSIVE, 'x');
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * TWO_PI + Math.PI / 4;
    breacherShell.withTransform(-2.8, Math.cos(a) * 2.8, Math.sin(a) * 2.8, a, 0, 0, 1, 1, 1, (m) => {
      m.addBeveledBox(0, 0, 0, 3.4, 2.6, 0.85, 0.14, [1, 1, 1], MATERIAL_MASK.SECONDARY);
    });
  }

  // 16. shockwaveDome: Translucent faceted expanding hemisphere dome (base Y=0, r=1, h=1, 12 sides x 4 rings)
  const shockwaveDome = new MeshBuilder();
  shockwaveDome.addHexDome(0, 0, 0, 1.0, 1.0, 4, [1, 1, 1], MATERIAL_MASK.PRIMARY, 12);

  return {
    sphere: sphere.build(),
    lowPolySphere: lowPolySphere.build(),
    missile: missile.build(),
    beamCylinder: beamCylinder.build(),
    shieldDome: shieldDome.build(),
    ring: ring.build(),
    diamond: diamond.build(),
    disc: disc.build(),
    quad: quad.build(),
    box: box.build(),
    rainDrop: rainDrop.build(),
    snowflake: snowflake.build(),
    gustRibbon: gustRibbon.build(),
    lightningBolt: lightningBolt.build(),
    breacherShell: breacherShell.build(),
    shockwaveDome: shockwaveDome.build(),
  };
}
