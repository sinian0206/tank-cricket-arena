/**
 * @fileoverview Zero-dependency 3D linear algebra, projection utilities, and
 * smoothly damped tabletop diorama orbit camera for Tank Cricket Arena.
 *
 * Pure ES module with zero DOM or Node dependencies (fully testable in Node.js).
 *
 * ## Right-Handed Y-Up Coordinate Convention
 * All 3D diorama meshes, camera matrices, and WebGL2 shaders share this convention:
 * - Matrices are 4x4 column-major `Float32Array(16)` (OpenGL / WebGL convention).
 * - Arena 2D physics `(simX, simY)` in `[0..mapWidth] x [0..mapHeight]` maps to:
 *     * `worldX = simX - mapWidth * 0.5`   (East = `+X`)
 *     * `worldY = elevation`               (`0` = top deck floor, `+Y` = UP, plinth down to `-62`)
 *     * `worldZ = simY - mapHeight * 0.5`  (South = `+Z`)
 * - Tank heading angle `simAngle` (`0` = `+X`, `+PI/2` = `+Z` in 2D sim) maps to
 *   a right-handed rotation around `+Y` by `ry = -simAngle`, so local tank nose `+X`
 *   rotates to `(cos(simAngle), 0, sin(simAngle))`.
 */

const TWO_PI = Math.PI * 2;
const DEFAULT_FOV_Y_RAD = (34 * Math.PI) / 180;
const DEFAULT_DAMPING = 11.0;
const DEFAULT_AUTO_ORBIT_SPEED = 0.22; // rad/s gentle showcase turntable

/**
 * Clamps a value to `[min, max]`.
 *
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Linear interpolation between `a` and `b`.
 *
 * @param {number} a
 * @param {number} b
 * @param {number} t
 * @returns {number}
 */
export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Hermite smoothstep interpolation.
 *
 * @param {number} edge0
 * @param {number} edge1
 * @param {number} x
 * @returns {number}
 */
export function smoothstep(edge0, edge1, x) {
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-12) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Maps 2D simulation coordinates `(simX, simY)` to 3D diorama world space.
 *
 * @param {number} simX
 * @param {number} simY
 * @param {number} mapWidth
 * @param {number} mapHeight
 * @param {number} [elevation=0] Height above deck top surface (`0` = deck floor).
 * @param {Float32Array | number[]} [out]
 * @returns {Float32Array | number[]} `[worldX, worldY, worldZ]`
 */
export function simToWorld(simX, simY, mapWidth, mapHeight, elevation = 0, out = new Float32Array(3)) {
  out[0] = simX - mapWidth * 0.5;
  out[1] = elevation;
  out[2] = simY - mapHeight * 0.5;
  return out;
}

/**
 * Converts a 2D simulation heading angle (`0` = `+X`, `+PI/2` = `+Z`) into a
 * right-handed `+Y` rotation angle (`-simAngle`) so local `+X` aligns with
 * `(cos(simAngle), 0, sin(simAngle))`.
 *
 * @param {number} simAngle
 * @returns {number}
 */
export function simAngleToWorldYaw(simAngle) {
  return -simAngle;
}

// ============================================================================
// vec3 helpers
// ============================================================================

/**
 * @param {number} [x=0]
 * @param {number} [y=0]
 * @param {number} [z=0]
 * @returns {Float32Array}
 */
export function vec3Create(x = 0, y = 0, z = 0) {
  const v = new Float32Array(3);
  v[0] = x;
  v[1] = y;
  v[2] = z;
  return v;
}

/**
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function vec3Add(a, b, out = new Float32Array(3)) {
  out[0] = a[0] + b[0];
  out[1] = a[1] + b[1];
  out[2] = a[2] + b[2];
  return out;
}

/**
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function vec3Sub(a, b, out = new Float32Array(3)) {
  out[0] = a[0] - b[0];
  out[1] = a[1] - b[1];
  out[2] = a[2] - b[2];
  return out;
}

/**
 * @param {ArrayLike<number>} a
 * @param {number} s
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function vec3Scale(a, s, out = new Float32Array(3)) {
  out[0] = a[0] * s;
  out[1] = a[1] * s;
  out[2] = a[2] * s;
  return out;
}

/**
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 * @returns {number}
 */
export function vec3Dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function vec3Cross(a, b, out = new Float32Array(3)) {
  const ax = a[0];
  const ay = a[1];
  const az = a[2];
  const bx = b[0];
  const by = b[1];
  const bz = b[2];
  out[0] = ay * bz - az * by;
  out[1] = az * bx - ax * bz;
  out[2] = ax * by - ay * bx;
  return out;
}

/**
 * @param {ArrayLike<number>} a
 * @returns {number}
 */
export function vec3Length(a) {
  return Math.hypot(a[0], a[1], a[2]);
}

/**
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 * @returns {number}
 */
export function vec3Distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * @param {ArrayLike<number>} a
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function vec3Normalize(a, out = new Float32Array(3)) {
  const len = Math.hypot(a[0], a[1], a[2]);
  if (len > 1e-9) {
    const inv = 1 / len;
    out[0] = a[0] * inv;
    out[1] = a[1] * inv;
    out[2] = a[2] * inv;
  } else {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
  }
  return out;
}

/**
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 * @param {number} t
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function vec3Lerp(a, b, t, out = new Float32Array(3)) {
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
  return out;
}

// ============================================================================
// mat4 helpers (column-major Float32Array(16))
// ============================================================================

/**
 * Creates a new identity 4x4 column-major matrix.
 *
 * @returns {Float32Array}
 */
export function mat4Create() {
  const m = new Float32Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

/**
 * Sets `out` to the 4x4 identity matrix.
 *
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function mat4Identity(out = new Float32Array(16)) {
  out.fill(0);
  out[0] = 1;
  out[5] = 1;
  out[10] = 1;
  out[15] = 1;
  return out;
}

/**
 * Copies 4x4 matrix `src` into `out`.
 *
 * @param {ArrayLike<number>} src
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function mat4Copy(src, out = new Float32Array(16)) {
  for (let i = 0; i < 16; i += 1) {
    out[i] = src[i];
  }
  return out;
}

/**
 * Multiplies two column-major 4x4 matrices (`out = a * b`).
 * Safe when `out === a` or `out === b`.
 *
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function mat4Multiply(a, b, out = new Float32Array(16)) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  let b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3];
  out[0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[4]; b1 = b[5]; b2 = b[6]; b3 = b[7];
  out[4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[5] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[6] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[7] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[8]; b1 = b[9]; b2 = b[10]; b3 = b[11];
  out[8] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[9] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[10] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[11] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[12]; b1 = b[13]; b2 = b[14]; b3 = b[15];
  out[12] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[13] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[14] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[15] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
  return out;
}

/**
 * Builds a right-handed WebGL perspective projection matrix (`NDC z in [-1, 1]`).
 *
 * @param {number} fovY Vertical field of view in radians.
 * @param {number} aspect Viewport aspect ratio (`width / height`).
 * @param {number} near Positive near clip plane distance.
 * @param {number} far Positive far clip plane distance.
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function mat4Perspective(fovY, aspect, near, far, out = new Float32Array(16)) {
  const safeAspect = Number.isFinite(aspect) && aspect > 1e-6 ? aspect : 1;
  const f = 1 / Math.tan(fovY * 0.5);
  const nf = 1 / (near - far);

  out.fill(0);
  out[0] = f / safeAspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

/**
 * Builds a right-handed WebGL orthographic projection matrix (`NDC z in [-1, 1]`).
 *
 * @param {number} left
 * @param {number} right
 * @param {number} bottom
 * @param {number} top
 * @param {number} near
 * @param {number} far
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function mat4Ortho(left, right, bottom, top, near, far, out = new Float32Array(16)) {
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  const nf = 1 / (near - far);

  out.fill(0);
  out[0] = -2 * lr;
  out[5] = -2 * bt;
  out[10] = 2 * nf;
  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[14] = (far + near) * nf;
  out[15] = 1;
  return out;
}

function readVec3Components(v) {
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    return [v[0], v[1], v[2]];
  }
  return [v.x ?? 0, v.y ?? 0, v.z ?? 0];
}

/**
 * Builds a right-handed camera view matrix looking from `eye` toward `target`.
 *
 * @param {ArrayLike<number> | { x: number, y: number, z: number }} eye
 * @param {ArrayLike<number> | { x: number, y: number, z: number }} target
 * @param {ArrayLike<number> | { x: number, y: number, z: number }} [up=[0, 1, 0]]
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function mat4LookAt(eye, target, up = [0, 1, 0], out = new Float32Array(16)) {
  const [ex, ey, ez] = readVec3Components(eye);
  const [tx, ty, tz] = readVec3Components(target);
  let [ux, uy, uz] = readVec3Components(up);

  let zx = ex - tx;
  let zy = ey - ty;
  let zz = ez - tz;
  let zLen = Math.hypot(zx, zy, zz);
  if (zLen < 1e-9) {
    zx = 0;
    zy = 0;
    zz = 1;
  } else {
    zx /= zLen;
    zy /= zLen;
    zz /= zLen;
  }

  let xx = uy * zz - uz * zy;
  let xy = uz * zx - ux * zz;
  let xz = ux * zy - uy * zx;
  let xLen = Math.hypot(xx, xy, xz);
  if (xLen < 1e-6) {
    // Fallback up vector when viewing straight down along +/-Y.
    ux = 0;
    uy = 0;
    uz = -1;
    xx = uy * zz - uz * zy;
    xy = uz * zx - ux * zz;
    xz = ux * zy - uy * zx;
    xLen = Math.hypot(xx, xy, xz);
  }
  if (xLen > 1e-9) {
    xx /= xLen;
    xy /= xLen;
    xz /= xLen;
  } else {
    xx = 1;
    xy = 0;
    xz = 0;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;

  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;

  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;

  out[12] = -(xx * ex + xy * ey + xz * ez);
  out[13] = -(yx * ex + yy * ey + yz * ez);
  out[14] = -(zx * ex + zy * ey + zz * ez);
  out[15] = 1;
  return out;
}

/**
 * Builds a 4x4 translation matrix.
 *
 * @param {number} tx
 * @param {number} ty
 * @param {number} tz
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function mat4Translation(tx, ty, tz, out = new Float32Array(16)) {
  mat4Identity(out);
  out[12] = tx;
  out[13] = ty;
  out[14] = tz;
  return out;
}

/**
 * Builds a right-handed rotation matrix around `+X`.
 *
 * @param {number} rad Angle in radians.
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function mat4RotationX(rad, out = new Float32Array(16)) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  mat4Identity(out);
  out[5] = c;
  out[6] = s;
  out[9] = -s;
  out[10] = c;
  return out;
}

/**
 * Builds a right-handed rotation matrix around `+Y`.
 * For tank heading `simAngle`, passing `rad = -simAngle` aligns local `+X`
 * with `(cos(simAngle), 0, sin(simAngle))`.
 *
 * @param {number} rad Angle in radians.
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function mat4RotationY(rad, out = new Float32Array(16)) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  mat4Identity(out);
  out[0] = c;
  out[2] = -s;
  out[8] = s;
  out[10] = c;
  return out;
}

/**
 * Builds a right-handed rotation matrix around `+Z`.
 *
 * @param {number} rad Angle in radians.
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function mat4RotationZ(rad, out = new Float32Array(16)) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  mat4Identity(out);
  out[0] = c;
  out[1] = s;
  out[4] = -s;
  out[5] = c;
  return out;
}

/**
 * Builds a 4x4 scale matrix.
 *
 * @param {number} sx
 * @param {number} [sy=sx]
 * @param {number} [sz=sx]
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function mat4Scale(sx, sy = sx, sz = sx, out = new Float32Array(16)) {
  mat4Identity(out);
  out[0] = sx;
  out[5] = sy;
  out[10] = sz;
  return out;
}

/**
 * Composes a TRS transform matrix `T(tx,ty,tz) * Ry(ry) * Rz(rz) * Rx(rx) * S(sx,sy,sz)`.
 *
 * Applying `Ry` outermost keeps local tank pitch (`rz`) and roll (`rx`) aligned
 * to the tank's world heading (`ry = -simAngle`).
 *
 * @param {number} tx
 * @param {number} ty
 * @param {number} tz
 * @param {number} [rx=0] Local roll around +X (radians).
 * @param {number} [ry=0] World yaw around +Y (radians, `-simAngle` for tanks).
 * @param {number} [rz=0] Local pitch around +Z (radians).
 * @param {number} [sx=1]
 * @param {number} [sy=1]
 * @param {number} [sz=1]
 * @param {Float32Array} [out]
 * @returns {Float32Array}
 */
export function mat4TRS(
  tx,
  ty,
  tz,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
  out = new Float32Array(16)
) {
  const cx = Math.cos(rx), sinx = Math.sin(rx);
  const cy = Math.cos(ry), siny = Math.sin(ry);
  const cz = Math.cos(rz), sinz = Math.sin(rz);

  // R = Ry * Rz * Rx
  const r00 = cy * cz;
  const r10 = sinz;
  const r20 = -siny * cz;

  const r01 = -cy * sinz * cx + siny * sinx;
  const r11 = cz * cx;
  const r21 = siny * sinz * cx + cy * sinx;

  const r02 = cy * sinz * sinx + siny * cx;
  const r12 = -cz * sinx;
  const r22 = -siny * sinz * sinx + cy * cx;

  out[0] = r00 * sx;
  out[1] = r10 * sx;
  out[2] = r20 * sx;
  out[3] = 0;

  out[4] = r01 * sy;
  out[5] = r11 * sy;
  out[6] = r21 * sy;
  out[7] = 0;

  out[8] = r02 * sz;
  out[9] = r12 * sz;
  out[10] = r22 * sz;
  out[11] = 0;

  out[12] = tx;
  out[13] = ty;
  out[14] = tz;
  out[15] = 1;
  return out;
}

/**
 * Inverts a 4x4 column-major matrix. Returns `null` if singular.
 * Safe when `out === m`.
 *
 * @param {ArrayLike<number>} m
 * @param {Float32Array} [out]
 * @returns {Float32Array | null}
 */
export function mat4Invert(m, out = new Float32Array(16)) {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    return null;
  }

  const invDet = 1 / det;
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * invDet;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * invDet;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * invDet;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * invDet;

  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * invDet;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * invDet;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * invDet;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * invDet;

  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * invDet;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * invDet;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * invDet;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * invDet;

  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * invDet;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * invDet;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * invDet;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * invDet;
  return out;
}

/**
 * Computes the column-major 3x3 normal matrix (inverse transpose of upper-left 3x3)
 * for transforming normals under non-uniformly scaled model matrices.
 *
 * @param {ArrayLike<number>} m 4x4 model matrix.
 * @param {Float32Array} [out] 9-element Float32Array.
 * @returns {Float32Array}
 */
export function mat3NormalFromMat4(m, out = new Float32Array(9)) {
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[4], a11 = m[5], a12 = m[6];
  const a20 = m[8], a21 = m[9], a22 = m[10];

  const c00 = a11 * a22 - a12 * a21;
  const c01 = a12 * a20 - a10 * a22;
  const c02 = a10 * a21 - a11 * a20;

  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    out.fill(0);
    out[0] = 1;
    out[4] = 1;
    out[8] = 1;
    return out;
  }

  const inv = 1 / det;
  // Column-major inverse transpose == row-major cofactor matrix * invDet
  out[0] = c00 * inv;
  out[1] = c01 * inv;
  out[2] = c02 * inv;

  out[3] = (a02 * a21 - a01 * a22) * inv;
  out[4] = (a00 * a22 - a02 * a20) * inv;
  out[5] = (a01 * a20 - a00 * a21) * inv;

  out[6] = (a01 * a12 - a02 * a11) * inv;
  out[7] = (a02 * a10 - a00 * a12) * inv;
  out[8] = (a00 * a11 - a01 * a10) * inv;
  return out;
}

/**
 * Projects a 3D world-space point `(x, y, z)` through `viewProj` into Canvas 2D
 * viewport pixel coordinates (`top-left = (0, 0)`, `bottom-right = (viewW, viewH)`).
 *
 * @param {ArrayLike<number>} viewProj Column-major 4x4 `proj * view` matrix.
 * @param {number} x World X.
 * @param {number} y World Y (elevation).
 * @param {number} z World Z.
 * @param {number} viewW Viewport width in logical pixels.
 * @param {number} viewH Viewport height in logical pixels.
 * @returns {{ x: number, y: number, depth: number, ndcX: number, ndcY: number, ndcZ: number, visible: boolean }}
 */
export function projectWorldToScreen(viewProj, x, y, z, viewW, viewH) {
  const cx = viewProj[0] * x + viewProj[4] * y + viewProj[8] * z + viewProj[12];
  const cy = viewProj[1] * x + viewProj[5] * y + viewProj[9] * z + viewProj[13];
  const cz = viewProj[2] * x + viewProj[6] * y + viewProj[10] * z + viewProj[14];
  const cw = viewProj[3] * x + viewProj[7] * y + viewProj[11] * z + viewProj[15];

  if (!Number.isFinite(cw) || cw <= 1e-6) {
    return {
      x: 0,
      y: 0,
      depth: 1,
      ndcX: 0,
      ndcY: 0,
      ndcZ: 1,
      visible: false,
    };
  }

  const invW = 1 / cw;
  const ndcX = cx * invW;
  const ndcY = cy * invW;
  const ndcZ = cz * invW;

  const sx = (ndcX * 0.5 + 0.5) * viewW;
  const sy = (0.5 - ndcY * 0.5) * viewH;
  const depth = ndcZ * 0.5 + 0.5;
  const visible =
    ndcX >= -1 && ndcX <= 1 && ndcY >= -1 && ndcY <= 1 && ndcZ >= -1 && ndcZ <= 1;

  return { x: sx, y: sy, depth, ndcX, ndcY, ndcZ, visible };
}

// ============================================================================
// Camera Presets & Smooth Damped Tabletop Diorama Orbit Camera
// ============================================================================

/**
 * Clamping bounds for the interactive 3rd-person diorama camera.
 */
export const CAMERA_LIMITS = Object.freeze({
  minPitch: 0.30,
  maxPitch: 1.50,
  minZoom: 0.55,
  maxZoom: 2.35,
  maxPanRatio: 0.65,
});

/**
 * Curated collectible tabletop camera angle presets.
 */
export const CAMERA_PRESETS = Object.freeze({
  diorama: Object.freeze({ yaw: 0.62, pitch: 0.74, zoom: 1.0, panX: 0, panZ: 0 }),
  hero: Object.freeze({ yaw: 0.82, pitch: 0.44, zoom: 1.24, panX: 0, panZ: 0 }),
  topdown: Object.freeze({ yaw: 0.0, pitch: 1.46, zoom: 1.04, panX: 0, panZ: 0 }),
});

function shortestAngleTarget(currentAngle, desiredAngle) {
  let diff = (desiredAngle - currentAngle) % TWO_PI;
  if (diff > Math.PI) diff -= TWO_PI;
  if (diff < -Math.PI) diff += TWO_PI;
  return currentAngle + diff;
}

/**
 * Creates a smoothly damped 3rd-person spherical orbit camera tailored to
 * inspecting a rectangular collectible miniature diorama.
 *
 * Spherical convention:
 * - `yaw = 0` places the camera South (`+Z`) looking North (`-Z`), so screen-right
 *   is `+X` (East) and screen-up is `-Z` (North), matching 2D map orientation.
 * - `pitch` is elevation angle above the XZ deck plane (`[0.30, 1.50]` rad).
 * - `zoom` scales camera distance inversely (`[0.55, 2.35]`).
 * - `(panX, panZ)` offsets the look-at target on the deck, clamped radially to
 *   `0.65 * arenaRadius` so the miniature base never leaves the viewport.
 *
 * @param {object} [initialOpts]
 * @param {string} [initialOpts.preset='diorama'] Initial preset name.
 * @param {number} [initialOpts.yaw]
 * @param {number} [initialOpts.pitch]
 * @param {number} [initialOpts.zoom]
 * @param {number} [initialOpts.panX]
 * @param {number} [initialOpts.panZ]
 * @param {boolean} [initialOpts.autoOrbit=false]
 * @param {number} [initialOpts.autoOrbitSpeed=0.22] Radians per second.
 * @param {number} [initialOpts.damping=11.0] Exponential damping factor.
 * @param {number} [initialOpts.fovY] Vertical FOV in radians (default ~34 deg).
 * @param {number} [initialOpts.arenaRadius=480] Initial bounding radius for pan clamp.
 */
export function createDioramaCamera(initialOpts = {}) {
  const opts = initialOpts || {};
  const presetKey =
    typeof opts.preset === 'string' && CAMERA_PRESETS[opts.preset] ? opts.preset : 'diorama';
  const basePreset = CAMERA_PRESETS[presetKey];

  const damping =
    Number.isFinite(opts.damping) && opts.damping > 0 ? opts.damping : DEFAULT_DAMPING;
  const fovY =
    Number.isFinite(opts.fovY) && opts.fovY > 0.1 && opts.fovY < 2.2
      ? opts.fovY
      : DEFAULT_FOV_Y_RAD;
  const autoOrbitSpeed = Number.isFinite(opts.autoOrbitSpeed)
    ? opts.autoOrbitSpeed
    : DEFAULT_AUTO_ORBIT_SPEED;

  let arenaRadius =
    Number.isFinite(opts.arenaRadius) && opts.arenaRadius > 10 ? opts.arenaRadius : 480;
  let autoOrbit = Boolean(opts.autoOrbit);
  let activePreset = presetKey;

  const initYaw = Number.isFinite(opts.yaw) ? opts.yaw : basePreset.yaw;
  const initPitch = clamp(
    Number.isFinite(opts.pitch) ? opts.pitch : basePreset.pitch,
    CAMERA_LIMITS.minPitch,
    CAMERA_LIMITS.maxPitch
  );
  const initZoom = clamp(
    Number.isFinite(opts.zoom) ? opts.zoom : basePreset.zoom,
    CAMERA_LIMITS.minZoom,
    CAMERA_LIMITS.maxZoom
  );
  const initPanX = Number.isFinite(opts.panX) ? opts.panX : basePreset.panX;
  const initPanZ = Number.isFinite(opts.panZ) ? opts.panZ : basePreset.panZ;

  const target = {
    yaw: initYaw,
    pitch: initPitch,
    zoom: initZoom,
    panX: initPanX,
    panZ: initPanZ,
  };
  const current = { ...target };

  function clampPanPair(state) {
    const maxPan = arenaRadius * CAMERA_LIMITS.maxPanRatio;
    const dist = Math.hypot(state.panX, state.panZ);
    if (dist > maxPan && dist > 1e-9) {
      const scale = maxPan / dist;
      state.panX *= scale;
      state.panZ *= scale;
    }
  }

  clampPanPair(target);
  clampPanPair(current);

  // Reusable scratch matrices for computeMatrices output.
  const viewMat = mat4Create();
  const projMat = mat4Create();
  const viewProjMat = mat4Create();
  const eyeVec = vec3Create();
  const targetVec = vec3Create();

  /**
   * Advances smooth exponential damping and optional turntable auto-orbit.
   *
   * @param {number} dtSec Elapsed frame time in seconds.
   */
  function update(dtSec) {
    const dt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, 0.1) : 0;
    if (dt === 0) return;

    if (autoOrbit) {
      target.yaw += autoOrbitSpeed * dt;
    }

    const alpha = 1 - Math.exp(-damping * dt);
    current.yaw += (target.yaw - current.yaw) * alpha;
    current.pitch += (target.pitch - current.pitch) * alpha;
    current.zoom += (target.zoom - current.zoom) * alpha;
    current.panX += (target.panX - current.panX) * alpha;
    current.panZ += (target.panZ - current.panZ) * alpha;

    // Snap tiny residuals to avoid endless micro-drift.
    if (Math.abs(target.yaw - current.yaw) < 1e-5 && !autoOrbit) current.yaw = target.yaw;
    if (Math.abs(target.pitch - current.pitch) < 1e-5) current.pitch = target.pitch;
    if (Math.abs(target.zoom - current.zoom) < 1e-5) current.zoom = target.zoom;
    if (Math.abs(target.panX - current.panX) < 1e-4) current.panX = target.panX;
    if (Math.abs(target.panZ - current.panZ) < 1e-4) current.panZ = target.panZ;
  }

  /**
   * Applies an interactive orbit drag delta.
   *
   * @param {number} dYaw Yaw delta in radians.
   * @param {number} dPitch Pitch delta in radians.
   */
  function orbit(dYaw, dPitch) {
    if (Number.isFinite(dYaw)) {
      target.yaw += dYaw;
    }
    if (Number.isFinite(dPitch)) {
      target.pitch = clamp(
        target.pitch + dPitch,
        CAMERA_LIMITS.minPitch,
        CAMERA_LIMITS.maxPitch
      );
    }
    activePreset = 'custom';
  }

  /**
   * Pans the diorama target along the camera's ground-projected screen axes.
   * Positive `dx` (dragging cursor right) shifts the model right (target moves left);
   * positive `dy` (dragging cursor down) shifts the model down (target moves north/up).
   *
   * @param {number} dx Screen-space horizontal delta (normalized by viewport height, or pixels when `worldSpan` is world-units-per-pixel).
   * @param {number} dy Screen-space vertical delta.
   * @param {number} [worldSpan=1] Scale factor from `(dx, dy)` into world units at `zoom = 1`.
   */
  function panScreen(dx, dy, worldSpan = 1) {
    const safeDx = Number.isFinite(dx) ? dx : 0;
    const safeDy = Number.isFinite(dy) ? dy : 0;
    const span = Number.isFinite(worldSpan) && worldSpan > 0 ? worldSpan : 1;
    const scale = span / Math.max(CAMERA_LIMITS.minZoom, target.zoom);

    const cosY = Math.cos(current.yaw);
    const sinY = Math.sin(current.yaw);
    // Ground-plane Right = (cosY, 0, -sinY), Forward/Up-on-screen = (-sinY, 0, -cosY)
    const moveRight = -safeDx * scale;
    const moveUp = safeDy * scale;

    target.panX += moveRight * cosY + moveUp * -sinY;
    target.panZ += moveRight * -sinY + moveUp * -cosY;
    clampPanPair(target);
    activePreset = 'custom';
  }

  /**
   * Multiplies target zoom by `factor` (`> 1` zooms in, `< 1` zooms out).
   *
   * @param {number} factor
   */
  function zoomBy(factor) {
    if (!Number.isFinite(factor) || factor <= 0) return;
    target.zoom = clamp(
      target.zoom * factor,
      CAMERA_LIMITS.minZoom,
      CAMERA_LIMITS.maxZoom
    );
  }

  /**
   * Transitions to one of `CAMERA_PRESETS` (`'diorama'`, `'hero'`, `'topdown'`).
   *
   * @param {string} name
   * @param {boolean} [instant=false] Snap immediately without damping.
   */
  function setPreset(name, instant = false) {
    const preset = CAMERA_PRESETS[name];
    if (!preset) return;
    activePreset = name;

    if (instant) {
      target.yaw = preset.yaw;
      target.pitch = preset.pitch;
      target.zoom = preset.zoom;
      target.panX = preset.panX;
      target.panZ = preset.panZ;
      current.yaw = preset.yaw;
      current.pitch = preset.pitch;
      current.zoom = preset.zoom;
      current.panX = preset.panX;
      current.panZ = preset.panZ;
    } else {
      target.yaw = shortestAngleTarget(current.yaw, preset.yaw);
      target.pitch = preset.pitch;
      target.zoom = preset.zoom;
      target.panX = preset.panX;
      target.panZ = preset.panZ;
    }
    clampPanPair(target);
    if (instant) clampPanPair(current);
  }

  /**
   * Resets to the default `'diorama'` 3/4 collectible tabletop view.
   *
   * @param {boolean} [instant=false]
   */
  function reset(instant = false) {
    setPreset('diorama', instant);
  }

  /**
   * Enables or disables gentle showcase turntable auto-orbit.
   *
   * @param {boolean} enabled
   */
  function setAutoOrbit(enabled) {
    autoOrbit = Boolean(enabled);
  }

  /**
   * @returns {boolean}
   */
  function isAutoOrbit() {
    return autoOrbit;
  }

  /**
   * Returns a plain serializable snapshot of the camera's current state.
   *
   * @returns {{ yaw: number, pitch: number, zoom: number, panX: number, panZ: number, autoOrbit: boolean, preset: string }}
   */
  function getState() {
    return {
      yaw: current.yaw,
      pitch: current.pitch,
      zoom: current.zoom,
      panX: current.panX,
      panZ: current.panZ,
      autoOrbit,
      preset: activePreset,
    };
  }

  /**
   * Applies an external camera state object (e.g. from video export or UI restore).
   *
   * @param {Partial<{ yaw: number, pitch: number, zoom: number, panX: number, panZ: number, autoOrbit: boolean, preset: string }>} state
   * @param {boolean} [instant=false]
   */
  function setState(state, instant = false) {
    if (!state || typeof state !== 'object') return;
    if (typeof state.preset === 'string' && CAMERA_PRESETS[state.preset] && !Number.isFinite(state.yaw)) {
      setPreset(state.preset, instant);
    }
    if (Number.isFinite(state.yaw)) {
      target.yaw = instant ? state.yaw : shortestAngleTarget(current.yaw, state.yaw);
    }
    if (Number.isFinite(state.pitch)) {
      target.pitch = clamp(state.pitch, CAMERA_LIMITS.minPitch, CAMERA_LIMITS.maxPitch);
    }
    if (Number.isFinite(state.zoom)) {
      target.zoom = clamp(state.zoom, CAMERA_LIMITS.minZoom, CAMERA_LIMITS.maxZoom);
    }
    if (Number.isFinite(state.panX)) target.panX = state.panX;
    if (Number.isFinite(state.panZ)) target.panZ = state.panZ;
    if (typeof state.autoOrbit === 'boolean') autoOrbit = state.autoOrbit;
    if (typeof state.preset === 'string') activePreset = state.preset;
    clampPanPair(target);

    if (instant) {
      current.yaw = target.yaw;
      current.pitch = target.pitch;
      current.zoom = target.zoom;
      current.panX = target.panX;
      current.panZ = target.panZ;
    }
  }

  /**
   * Computes `view`, `proj`, `viewProj`, `eye`, `target`, `fovY`, and `distance`
   * sized to frame the rectangular diorama plinth `(arenaW, arenaH)` crisply
   * inside `(viewW, viewH)`.
   *
   * @param {number} viewW Viewport width in logical pixels.
   * @param {number} viewH Viewport height in logical pixels.
   * @param {number} arenaW Arena simulation width.
   * @param {number} arenaH Arena simulation height.
   * @returns {{ view: Float32Array, proj: Float32Array, viewProj: Float32Array, eye: Float32Array, target: Float32Array, fovY: number, distance: number, near: number, far: number }}
   */
  function computeMatrices(viewW, viewH, arenaW, arenaH) {
    const safeW = Number.isFinite(viewW) && viewW > 1 ? viewW : 1280;
    const safeH = Number.isFinite(viewH) && viewH > 1 ? viewH : 720;
    const safeArenaW = Number.isFinite(arenaW) && arenaW > 10 ? arenaW : 780;
    const safeArenaH = Number.isFinite(arenaH) && arenaH > 10 ? arenaH : 540;

    // Update arena radius for pan clamp so miniature never escapes frame.
    const nextRadius = Math.hypot(safeArenaW, safeArenaH) * 0.5;
    if (Math.abs(nextRadius - arenaRadius) > 0.5) {
      arenaRadius = nextRadius;
      clampPanPair(target);
      clampPanPair(current);
    }

    const aspect = safeW / safeH;
    const tanHalfY = Math.tan(fovY * 0.5);
    const tanHalfX = tanHalfY * aspect;

    // Include plinth lip overhang (+32 per side) and building/plinth relief height.
    const hx = safeArenaW * 0.5 + 32;
    const hz = safeArenaH * 0.5 + 32;
    const diagRadius = Math.hypot(hx, hz);

    const fitHalfW = diagRadius * 0.96;
    const fitHalfH = Math.max(hz, diagRadius * 0.74) + 32;

    const distForH = (fitHalfH * 1.12) / tanHalfY;
    const distForW = (fitHalfW * 1.12) / Math.max(1e-4, tanHalfX);
    const baseDistance = Math.max(distForH, distForW);
    const distance = baseDistance / Math.max(CAMERA_LIMITS.minZoom, current.zoom);

    // Slightly below deck surface (-6) so the thick rectangular plinth feels centered vertically.
    const targetY = -6;
    targetVec[0] = current.panX;
    targetVec[1] = targetY;
    targetVec[2] = current.panZ;

    const horiz = distance * Math.cos(current.pitch);
    eyeVec[0] = targetVec[0] + horiz * Math.sin(current.yaw);
    eyeVec[1] = targetVec[1] + distance * Math.sin(current.pitch);
    eyeVec[2] = targetVec[2] + horiz * Math.cos(current.yaw);

    const near = Math.max(10, distance * 0.08);
    const far = Math.max(distance + diagRadius * 4.5, 4500);

    mat4LookAt(eyeVec, targetVec, [0, 1, 0], viewMat);
    mat4Perspective(fovY, aspect, near, far, projMat);
    mat4Multiply(projMat, viewMat, viewProjMat);

    return {
      view: viewMat,
      proj: projMat,
      viewProj: viewProjMat,
      eye: eyeVec,
      target: targetVec,
      fovY,
      distance,
      near,
      far,
    };
  }

  return {
    update,
    orbit,
    panScreen,
    zoomBy,
    setPreset,
    reset,
    setAutoOrbit,
    isAutoOrbit,
    getState,
    setState,
    computeMatrices,
  };
}
