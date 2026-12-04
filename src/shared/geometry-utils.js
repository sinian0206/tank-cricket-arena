/**
 * @fileoverview Self-contained arena geometry, ricochet raytracing, threat prediction,
 * BFS maze navigation, and steering helpers.
 *
 * IMPORTANT: Keep this module 100% free of imports/exports beyond `export function createArenaUtils`
 * so the server sandbox can strip `export ` and evaluate it directly inside an isolated `node:vm`
 * context without exposing host prototypes or polluting the VM scope with helper names.
 */

/**
 * Builds the arena utility toolbox bound to a deterministic or caller-supplied random source.
 * @param {() => number} [rngFn=Math.random] Random float generator in [0, 1).
 * @param {{ now?: () => number }} [options={}] Optional local-realm clock override.
 * @returns {object} Utility toolbox exposed to bots and simulation checks.
 */
export function createArenaUtils(rngFn = Math.random, options = {}) {
  const safeRng = typeof rngFn === 'function' ? rngFn : Math.random;
  const nowFn =
    options && typeof options.now === 'function'
      ? options.now
      : typeof performance !== 'undefined' && performance && typeof performance.now === 'function'
        ? () => performance.now()
        : () => Date.now();
  let tickDeadline = Infinity;
  const API_VERSION = 2;
  const MAX_FIELD_LRU = 128;
  const mapAccelCache = new WeakMap();
  const distFieldCache = new WeakMap();
  const EMPTY_WALLS = [];
  const EMPTY_ACCEL = {
    wallsRef: null,
    wallsLen: -1,
    hWalls: [],
    vWalls: [],
    otherWalls: [],
    wallPlanes: { xs: [], ys: [] },
    bfsTotal: 0,
    bfsStamp: null,
    bfsGen: 0,
    bfsParent: null,
    bfsQueue: null,
  };

  function clamp(value, min, max) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }

  function normalizeAngle(angle) {
    if (!Number.isFinite(angle)) return 0;
    const twoPi = Math.PI * 2;
    let wrapped = (((angle + Math.PI) % twoPi) + twoPi) % twoPi - Math.PI;
    if (wrapped <= -Math.PI) {
      wrapped += twoPi;
    }
    return wrapped;
  }

  function angleDiff(fromAngle, toAngle) {
    return normalizeAngle((Number(toAngle) || 0) - (Number(fromAngle) || 0));
  }

  function distance(a, b) {
    if (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) {
      return Infinity;
    }
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  function nearest(origin, list) {
    if (!origin || !Array.isArray(list) || list.length === 0) {
      return null;
    }
    let best = null;
    let bestDistSq = Infinity;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item || item.alive === false) continue;
      if (!Number.isFinite(item.x) || !Number.isFinite(item.y)) continue;
      const dx = item.x - origin.x;
      const dy = item.y - origin.y;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = item;
      }
    }
    return best;
  }

  function closestPointOnSegment(px, py, x1, y1, x2, y2) {
    const sx = x2 - x1;
    const sy = y2 - y1;
    const lenSq = sx * sx + sy * sy;
    if (lenSq < 1e-12) {
      const dx = px - x1;
      const dy = py - y1;
      return { x: x1, y: y1, t: 0, dist: Math.hypot(dx, dy) };
    }
    const t = clamp(((px - x1) * sx + (py - y1) * sy) / lenSq, 0, 1);
    const cx = x1 + t * sx;
    const cy = y1 + t * sy;
    return { x: cx, y: cy, t, dist: Math.hypot(px - cx, py - cy) };
  }

  function intersectRayWithSegment(ox, oy, dx, dy, wall) {
    const sx = wall.x2 - wall.x1;
    const sy = wall.y2 - wall.y1;
    const denom = dx * sy - dy * sx;
    if (Math.abs(denom) < 1e-9) {
      return null;
    }
    const rx = wall.x1 - ox;
    const ry = wall.y1 - oy;
    const t = (rx * sy - ry * sx) / denom;
    const u = (rx * dy - ry * dx) / denom;
    if (t > 1e-4 && u >= -1e-5 && u <= 1 + 1e-5) {
      const len = Math.hypot(sx, sy);
      if (len < 1e-9) return null;
      let nx = -sy / len;
      let ny = sx / len;
      if (dx * nx + dy * ny > 0) {
        nx = -nx;
        ny = -ny;
      }
      return {
        t,
        x: ox + t * dx,
        y: oy + t * dy,
        nx,
        ny,
      };
    }
    return null;
  }

  function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
    const abx = bx - ax;
    const aby = by - ay;
    const cdx = dx - cx;
    const cdy = dy - cy;
    const denom = abx * cdy - aby * cdx;
    if (Math.abs(denom) < 1e-9) {
      return false;
    }
    const acx = cx - ax;
    const acy = cy - ay;
    const t = (acx * cdy - acy * cdx) / denom;
    const u = (acx * aby - acy * abx) / denom;
    return t > 1e-5 && t < 1 - 1e-5 && u >= -1e-5 && u <= 1 + 1e-5;
  }

  function buildMapAccel(walls, prev) {
    const hWalls = [];
    const vWalls = [];
    const otherWalls = [];
    const xSet = new Set();
    const ySet = new Set();

    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      if (!w) continue;
      const sx = w.x2 - w.x1;
      const sy = w.y2 - w.y1;
      const len = Math.hypot(sx, sy);
      if (len < 1e-9) continue;

      if (Math.abs(sy) < 1e-6 && Math.abs(sx) >= 1e-9) {
        const minX = w.x1 < w.x2 ? w.x1 : w.x2;
        const maxX = w.x1 > w.x2 ? w.x1 : w.x2;
        const eps = 1e-5 * len;
        hWalls.push({
          y: (w.y1 + w.y2) * 0.5,
          xMin: minX - eps,
          xMax: maxX + eps,
          len,
        });
        ySet.add(Math.round(w.y1 * 100) / 100);
      } else if (Math.abs(sx) < 1e-6 && Math.abs(sy) >= 1e-9) {
        const minY = w.y1 < w.y2 ? w.y1 : w.y2;
        const maxY = w.y1 > w.y2 ? w.y1 : w.y2;
        const eps = 1e-5 * len;
        vWalls.push({
          x: (w.x1 + w.x2) * 0.5,
          yMin: minY - eps,
          yMax: maxY + eps,
          len,
        });
        xSet.add(Math.round(w.x1 * 100) / 100);
      } else {
        otherWalls.push(w);
        if (Math.abs(sx) < 1e-3) {
          xSet.add(Math.round(w.x1 * 100) / 100);
        } else if (Math.abs(sy) < 1e-3) {
          ySet.add(Math.round(w.y1 * 100) / 100);
        }
      }
    }

    hWalls.sort((a, b) => a.y - b.y);
    vWalls.sort((a, b) => a.x - b.x);

    return {
      wallsRef: walls,
      wallsLen: walls.length,
      hWalls,
      vWalls,
      otherWalls,
      wallPlanes: {
        xs: Array.from(xSet),
        ys: Array.from(ySet),
      },
      bfsTotal: prev ? prev.bfsTotal : 0,
      bfsStamp: prev ? prev.bfsStamp : null,
      bfsGen: prev ? prev.bfsGen : 0,
      bfsParent: prev ? prev.bfsParent : null,
      bfsQueue: prev ? prev.bfsQueue : null,
    };
  }

  function getMapAccel(map) {
    if (!map || typeof map !== 'object') {
      return EMPTY_ACCEL;
    }
    const walls = Array.isArray(map.walls) ? map.walls : EMPTY_WALLS;
    let accel = mapAccelCache.get(map);
    if (!accel || accel.wallsRef !== walls || accel.wallsLen !== walls.length) {
      accel = buildMapAccel(walls, accel);
      mapAccelCache.set(map, accel);
    }
    return accel;
  }

  function lowerBoundH(arr, target) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid].y < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function upperBoundH(arr, target) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid].y <= target) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  function lowerBoundV(arr, target) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid].x < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function upperBoundV(arr, target) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid].x <= target) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  function hasLineOfSight(a, b, map) {
    if (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) {
      return false;
    }
    const accel = getMapAccel(map);
    const ax = a.x;
    const ay = a.y;
    const bx = b.x;
    const by = b.y;
    const abx = bx - ax;
    const aby = by - ay;

    const hWalls = accel.hWalls;
    if (hWalls.length > 0 && Math.abs(aby) > 1e-12) {
      const minY = ay < by ? ay : by;
      const maxY = ay > by ? ay : by;
      const start = lowerBoundH(hWalls, minY);
      for (let i = start; i < hWalls.length; i++) {
        const w = hWalls[i];
        if (w.y > maxY) break;
        if (Math.abs(aby) * w.len < 1e-9) continue;
        const t = (w.y - ay) / aby;
        if (t > 1e-5 && t < 1 - 1e-5) {
          const ix = ax + t * abx;
          if (ix >= w.xMin && ix <= w.xMax) {
            return false;
          }
        }
      }
    }

    const vWalls = accel.vWalls;
    if (vWalls.length > 0 && Math.abs(abx) > 1e-12) {
      const minX = ax < bx ? ax : bx;
      const maxX = ax > bx ? ax : bx;
      const start = lowerBoundV(vWalls, minX);
      for (let i = start; i < vWalls.length; i++) {
        const w = vWalls[i];
        if (w.x > maxX) break;
        if (Math.abs(abx) * w.len < 1e-9) continue;
        const t = (w.x - ax) / abx;
        if (t > 1e-5 && t < 1 - 1e-5) {
          const iy = ay + t * aby;
          if (iy >= w.yMin && iy <= w.yMax) {
            return false;
          }
        }
      }
    }

    const otherWalls = accel.otherWalls;
    for (let i = 0; i < otherWalls.length; i++) {
      const w = otherWalls[i];
      if (segmentsIntersect(ax, ay, bx, by, w.x1, w.y1, w.x2, w.y2)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Finds the nearest ray-wall intersection along `(cx, cy) + t * (dx, dy)` within `remainingDist`,
   * populating a reusable hit record to avoid per-step heap allocations.
   */
  function findNearestWallHit(cx, cy, dx, dy, remainingDist, accel, hitOut) {
    let hT = Infinity;
    let hX = 0;
    let hY = 0;
    let hNy = 0;

    const hWalls = accel.hWalls;
    if (hWalls.length > 0) {
      if (dy > 1e-12) {
        const start = lowerBoundH(hWalls, cy);
        for (let i = start; i < hWalls.length; i++) {
          const w = hWalls[i];
          const t = (w.y - cy) / dy;
          if (t > remainingDist) break;
          if (t <= 1e-4) continue;
          if (dy * w.len < 1e-9) continue;
          const hx = cx + t * dx;
          if (hx >= w.xMin && hx <= w.xMax) {
            hT = t;
            hX = hx;
            hY = w.y;
            hNy = -1;
            break;
          }
        }
      } else if (dy < -1e-12) {
        const start = upperBoundH(hWalls, cy);
        const absDy = -dy;
        for (let i = start; i >= 0; i--) {
          const w = hWalls[i];
          const t = (w.y - cy) / dy;
          if (t > remainingDist) break;
          if (t <= 1e-4) continue;
          if (absDy * w.len < 1e-9) continue;
          const hx = cx + t * dx;
          if (hx >= w.xMin && hx <= w.xMax) {
            hT = t;
            hX = hx;
            hY = w.y;
            hNy = 1;
            break;
          }
        }
      }
    }

    let vT = Infinity;
    let vX = 0;
    let vY = 0;
    let vNx = 0;

    const vWalls = accel.vWalls;
    const vMaxT = hT !== Infinity ? Math.min(remainingDist, hT + 1e-3) : remainingDist;
    if (vWalls.length > 0) {
      if (dx > 1e-12) {
        const start = lowerBoundV(vWalls, cx);
        for (let i = start; i < vWalls.length; i++) {
          const w = vWalls[i];
          const t = (w.x - cx) / dx;
          if (t > vMaxT) break;
          if (t <= 1e-4) continue;
          if (dx * w.len < 1e-9) continue;
          const hy = cy + t * dy;
          if (hy >= w.yMin && hy <= w.yMax) {
            vT = t;
            vX = w.x;
            vY = hy;
            vNx = -1;
            break;
          }
        }
      } else if (dx < -1e-12) {
        const start = upperBoundV(vWalls, cx);
        const absDx = -dx;
        for (let i = start; i >= 0; i--) {
          const w = vWalls[i];
          const t = (w.x - cx) / dx;
          if (t > vMaxT) break;
          if (t <= 1e-4) continue;
          if (absDx * w.len < 1e-9) continue;
          const hy = cy + t * dy;
          if (hy >= w.yMin && hy <= w.yMax) {
            vT = t;
            vX = w.x;
            vY = hy;
            vNx = 1;
            break;
          }
        }
      }
    }

    let bestT = Infinity;
    let bestX = 0;
    let bestY = 0;
    let bestNx = 0;
    let bestNy = 0;
    let hasOrtho = false;
    let orthoNx = 0;
    let orthoNy = 0;

    if (hT <= vT && hT <= remainingDist) {
      bestT = hT;
      bestX = hX;
      bestY = hY;
      bestNx = 0;
      bestNy = hNy;
      if (vT <= remainingDist && Math.abs(vT - hT) <= 1e-3) {
        hasOrtho = true;
        orthoNx = vNx;
        orthoNy = 0;
      }
    } else if (vT < hT && vT <= remainingDist) {
      bestT = vT;
      bestX = vX;
      bestY = vY;
      bestNx = vNx;
      bestNy = 0;
      if (hT <= remainingDist && Math.abs(hT - vT) <= 1e-3) {
        hasOrtho = true;
        orthoNx = 0;
        orthoNy = hNy;
      }
    }

    const otherWalls = accel.otherWalls;
    if (otherWalls.length > 0) {
      let otherHits = null;
      for (let i = 0; i < otherWalls.length; i++) {
        const hit = intersectRayWithSegment(cx, cy, dx, dy, otherWalls[i]);
        if (hit && hit.t <= remainingDist) {
          if (!otherHits) otherHits = [];
          otherHits.push(hit);
          if (hit.t < bestT) {
            bestT = hit.t;
            bestX = hit.x;
            bestY = hit.y;
            bestNx = hit.nx;
            bestNy = hit.ny;
            hasOrtho = false;
          }
        }
      }
      if (otherHits && bestT <= remainingDist) {
        if (hT <= remainingDist && Math.abs(hT - bestT) <= 1e-3 && Math.abs(hNy * bestNy) < 0.25) {
          hasOrtho = true;
          orthoNx = 0;
          orthoNy = hNy;
        } else if (vT <= remainingDist && Math.abs(vT - bestT) <= 1e-3 && Math.abs(vNx * bestNx) < 0.25) {
          hasOrtho = true;
          orthoNx = vNx;
          orthoNy = 0;
        } else {
          for (let i = 0; i < otherHits.length; i++) {
            const h = otherHits[i];
            if (Math.abs(h.t - bestT) <= 1e-3 && Math.abs(h.nx * bestNx + h.ny * bestNy) < 0.25) {
              hasOrtho = true;
              orthoNx = h.nx;
              orthoNy = h.ny;
              break;
            }
          }
        }
      }
    }

    if (bestT > remainingDist) {
      return false;
    }
    hitOut.t = bestT;
    hitOut.x = bestX;
    hitOut.y = bestY;
    hitOut.nx = bestNx;
    hitOut.ny = bestNy;
    hitOut.hasOrtho = hasOrtho;
    hitOut.orthoNx = orthoNx;
    hitOut.orthoNy = orthoNy;
    return true;
  }

  const SCRATCH_HIT = { t: 0, x: 0, y: 0, nx: 0, ny: 0, hasOrtho: false, orthoNx: 0, orthoNy: 0 };
  const SCRATCH_MAX_SEGS = 16;
  const SCRATCH_SEGS = Array.from({ length: SCRATCH_MAX_SEGS }, () => ({
    x1: 0,
    y1: 0,
    x2: 0,
    y2: 0,
    ux: 0,
    uy: 0,
    len: 0,
    distStart: 0,
  }));

  function castSingleRayDist(ox, oy, dx, dy, maxDist, accel) {
    if (maxDist <= 1e-3) return 0;
    if (findNearestWallHit(ox, oy, dx, dy, maxDist, accel, SCRATCH_HIT)) {
      return SCRATCH_HIT.t;
    }
    return maxDist;
  }

  function traceRayIntoScratch(ox, oy, angle, accel, maxBounces, maxDist) {
    let cx = ox;
    let cy = oy;
    let dx = Math.cos(angle);
    let dy = Math.sin(angle);
    let remainingDist = maxDist;
    let bouncesLeft = maxBounces;
    let distAccum = 0;
    let count = 0;

    for (let step = 0; step <= maxBounces && remainingDist > 1e-3; step++) {
      const hasHit = findNearestWallHit(cx, cy, dx, dy, remainingDist, accel, SCRATCH_HIT);
      const seg = SCRATCH_SEGS[count++];
      if (!hasHit) {
        const endX = cx + dx * remainingDist;
        const endY = cy + dy * remainingDist;
        seg.x1 = cx;
        seg.y1 = cy;
        seg.x2 = endX;
        seg.y2 = endY;
        seg.ux = dx;
        seg.uy = dy;
        seg.len = remainingDist;
        seg.distStart = distAccum;
        break;
      }

      seg.x1 = cx;
      seg.y1 = cy;
      seg.x2 = SCRATCH_HIT.x;
      seg.y2 = SCRATCH_HIT.y;
      seg.ux = dx;
      seg.uy = dy;
      seg.len = SCRATCH_HIT.t;
      seg.distStart = distAccum;

      distAccum += SCRATCH_HIT.t;
      remainingDist -= SCRATCH_HIT.t;

      if (bouncesLeft <= 0 || remainingDist <= 1e-3) {
        break;
      }
      bouncesLeft -= 1;

      if (SCRATCH_HIT.hasOrtho) {
        dx = -dx;
        dy = -dy;
        cx = SCRATCH_HIT.x + (SCRATCH_HIT.nx + SCRATCH_HIT.orthoNx) * 1e-3;
        cy = SCRATCH_HIT.y + (SCRATCH_HIT.ny + SCRATCH_HIT.orthoNy) * 1e-3;
      } else {
        const dot = dx * SCRATCH_HIT.nx + dy * SCRATCH_HIT.ny;
        const rx = dx - 2 * dot * SCRATCH_HIT.nx;
        const ry = dy - 2 * dot * SCRATCH_HIT.ny;
        const rLen = Math.hypot(rx, ry) || 1;
        dx = rx / rLen;
        dy = ry / rLen;
        cx = SCRATCH_HIT.x + SCRATCH_HIT.nx * 1e-3;
        cy = SCRATCH_HIT.y + SCRATCH_HIT.ny * 1e-3;
      }
    }

    return count;
  }

  function traceRaySegmentsInternal(ox, oy, angle, accel, maxBounces, maxDist, collectPoints) {
    const segments = [];
    const points = collectPoints ? [{ x: ox, y: oy }] : null;

    let cx = ox;
    let cy = oy;
    let dx = Math.cos(angle);
    let dy = Math.sin(angle);
    let remainingDist = maxDist;
    let bouncesLeft = maxBounces;
    let distAccum = 0;

    for (let step = 0; step <= maxBounces && remainingDist > 1e-3; step++) {
      const hasHit = findNearestWallHit(cx, cy, dx, dy, remainingDist, accel, SCRATCH_HIT);
      if (!hasHit) {
        const endX = cx + dx * remainingDist;
        const endY = cy + dy * remainingDist;
        segments.push({
          x1: cx,
          y1: cy,
          x2: endX,
          y2: endY,
          ux: dx,
          uy: dy,
          len: remainingDist,
          distStart: distAccum,
        });
        if (points) {
          points.push({ x: endX, y: endY });
        }
        break;
      }

      segments.push({
        x1: cx,
        y1: cy,
        x2: SCRATCH_HIT.x,
        y2: SCRATCH_HIT.y,
        ux: dx,
        uy: dy,
        len: SCRATCH_HIT.t,
        distStart: distAccum,
      });
      if (points) {
        points.push({ x: SCRATCH_HIT.x, y: SCRATCH_HIT.y });
      }
      distAccum += SCRATCH_HIT.t;
      remainingDist -= SCRATCH_HIT.t;

      if (bouncesLeft <= 0 || remainingDist <= 1e-3) {
        break;
      }
      bouncesLeft -= 1;

      // Reflect off corner when two orthogonal walls meet at the same distance
      // so the ray bounces back rather than slipping diagonally past the corner.
      if (SCRATCH_HIT.hasOrtho) {
        dx = -dx;
        dy = -dy;
        cx = SCRATCH_HIT.x + (SCRATCH_HIT.nx + SCRATCH_HIT.orthoNx) * 1e-3;
        cy = SCRATCH_HIT.y + (SCRATCH_HIT.ny + SCRATCH_HIT.orthoNy) * 1e-3;
      } else {
        const dot = dx * SCRATCH_HIT.nx + dy * SCRATCH_HIT.ny;
        const rx = dx - 2 * dot * SCRATCH_HIT.nx;
        const ry = dy - 2 * dot * SCRATCH_HIT.ny;
        const rLen = Math.hypot(rx, ry) || 1;
        dx = rx / rLen;
        dy = ry / rLen;
        cx = SCRATCH_HIT.x + SCRATCH_HIT.nx * 1e-3;
        cy = SCRATCH_HIT.y + SCRATCH_HIT.ny * 1e-3;
      }
    }

    return { segments, points };
  }

  function traceRayBounces(origin, angle, map, options = {}) {
    const maxBounces = Number.isFinite(options.maxBounces) ? Math.max(0, Math.floor(options.maxBounces)) : 3;
    const defaultMaxDist = Math.max(1200, (Number(map?.width) || 800) + (Number(map?.height) || 600));
    const maxDist = Number.isFinite(options.maxDist) ? Math.max(0, options.maxDist) : defaultMaxDist;

    if (!origin || !Number.isFinite(origin.x) || !Number.isFinite(origin.y)) {
      return { segments: [], points: [] };
    }

    const accel = getMapAccel(map);
    const trace = traceRaySegmentsInternal(origin.x, origin.y, angle, accel, maxBounces, maxDist, true);
    const segments = new Array(trace.segments.length);
    for (let i = 0; i < trace.segments.length; i++) {
      const s = trace.segments[i];
      segments[i] = { x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 };
    }
    return { segments, points: trace.points };
  }

  function evaluateTraceHit(me, targetEnemy, angle, segments, segCount, avoidSelfHit) {
    const targetRadiusSq = 11.5 * 11.5;
    const selfRadiusSq = 16 * 16;

    for (let i = 0; i < segCount; i++) {
      const seg = segments[i];
      const segLen = seg.len;
      if (segLen < 1e-6) continue;

      const relEx = targetEnemy.x - seg.x1;
      const relEy = targetEnemy.y - seg.y1;
      const projE = relEx * seg.ux + relEy * seg.uy;
      const tE = clamp(projE / segLen, 0, 1);
      const ex = seg.x1 + tE * (seg.x2 - seg.x1);
      const ey = seg.y1 + tE * (seg.y2 - seg.y1);
      const dEx = targetEnemy.x - ex;
      const dEy = targetEnemy.y - ey;
      const hitsEnemy = dEx * dEx + dEy * dEy <= targetRadiusSq;

      if (avoidSelfHit && i >= 1) {
        const relSx = me.x - seg.x1;
        const relSy = me.y - seg.y1;
        const projS = relSx * seg.ux + relSy * seg.uy;
        const tS = clamp(projS / segLen, 0, 1);
        const sx = seg.x1 + tS * (seg.x2 - seg.x1);
        const sy = seg.y1 + tS * (seg.y2 - seg.y1);
        const dSx = me.x - sx;
        const dSy = me.y - sy;
        if (dSx * dSx + dSy * dSy <= selfRadiusSq) {
          if (!hitsEnemy || tS <= tE) {
            return null;
          }
        }
      }

      if (hitsEnemy) {
        const totalDist = seg.distStart + tE * segLen;
        const path = new Array(i + 2);
        path[0] = { x: segments[0].x1, y: segments[0].y1 };
        for (let k = 0; k < i; k++) {
          path[k + 1] = { x: segments[k].x2, y: segments[k].y2 };
        }
        path[i + 1] = { x: ex, y: ey };
        return {
          angle: normalizeAngle(angle),
          targetId: targetEnemy.id,
          bounces: i,
          totalDist,
          path,
        };
      }
    }
    return null;
  }

  function evaluateRayHit(me, targetEnemy, angle, accel, maxBounces, avoidSelfHit, maxDist = 1050) {
    if (maxBounces < SCRATCH_MAX_SEGS) {
      const segCount = traceRayIntoScratch(me.x, me.y, angle, accel, maxBounces, maxDist);
      return evaluateTraceHit(me, targetEnemy, angle, SCRATCH_SEGS, segCount, avoidSelfHit);
    }
    const trace = traceRaySegmentsInternal(me.x, me.y, angle, accel, maxBounces, maxDist, false);
    return evaluateTraceHit(me, targetEnemy, angle, trace.segments, trace.segments.length, avoidSelfHit);
  }

  function findBounceShot(me, enemies, map, options = {}) {
    const maxBounces = Number.isFinite(options.maxBounces) ? Math.max(0, Math.floor(options.maxBounces)) : 2;
    const avoidSelfHit = options.avoidSelfHit !== false;
    const shotMaxDist = Number.isFinite(options.maxDist)
      ? Math.max(100, Number(options.maxDist))
      : Math.max(1150, Math.round(((Number(map?.width) || 800) + (Number(map?.height) || 600)) * 0.78));

    if (!me || !Array.isArray(enemies) || !map) {
      return null;
    }

    const aliveEnemies = [];
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (e && e.alive !== false && Number.isFinite(e.x) && Number.isFinite(e.y)) {
        aliveEnemies.push(e);
      }
    }
    if (aliveEnemies.length === 0) {
      return null;
    }

    // Sort enemies closest first so direct / low-bounce shots resolve quickly.
    aliveEnemies.sort((a, b) => distance(me, a) - distance(me, b));

    const accel = getMapAccel(map);
    let best = null;
    function consider(cand) {
      if (!cand) return;
      if (
        !best ||
        cand.bounces < best.bounces ||
        (cand.bounces === best.bounces && cand.totalDist < best.totalDist)
      ) {
        best = cand;
      }
    }

    // Phase 1: Check 0-bounce direct line-of-sight shots.
    for (let i = 0; i < aliveEnemies.length; i++) {
      const enemy = aliveEnemies[i];
      const directAngle = Math.atan2(enemy.y - me.y, enemy.x - me.x);
      consider(evaluateRayHit(me, enemy, directAngle, accel, 0, avoidSelfHit, shotMaxDist));
    }
    if (best && best.bounces === 0) {
      return {
        angle: best.angle,
        targetId: best.targetId,
        bounces: best.bounces,
        path: best.path,
      };
    }

    if (maxBounces === 0) {
      return null;
    }

    const planes = accel.wallPlanes;
    const maxEnemiesForImages = Math.min(aliveEnemies.length, 4);
    const maxShotDistLimit = shotMaxDist + 16;
    const maxPlaneDist = shotMaxDist * 0.55;

    // Phase 2: Exact mirror-image reflections for 1-bounce shots across grid planes.
    for (let i = 0; i < maxEnemiesForImages; i++) {
      const enemy = aliveEnemies[i];
      const dyE = enemy.y - me.y;
      const dxE = enemy.x - me.x;
      for (let xi = 0; xi < planes.xs.length; xi++) {
        const px = planes.xs[xi];
        if (Math.abs(me.x - px) > maxPlaneDist) continue;
        // A 1-bounce specular reflection off x=px requires me and enemy on the same side of px.
        if ((me.x - px) * (enemy.x - px) <= 0) continue;
        const rx = 2 * px - enemy.x;
        const distEst = Math.hypot(rx - me.x, dyE);
        if (distEst > maxShotDistLimit) continue;
        if (best && best.bounces === 1 && distEst - 13 >= best.totalDist) continue;
        const ang = Math.atan2(dyE, rx - me.x);
        consider(evaluateRayHit(me, enemy, ang, accel, Math.min(maxBounces, 1), avoidSelfHit, shotMaxDist));
      }
      for (let yi = 0; yi < planes.ys.length; yi++) {
        const py = planes.ys[yi];
        if (Math.abs(me.y - py) > maxPlaneDist) continue;
        if ((me.y - py) * (enemy.y - py) <= 0) continue;
        const ry = 2 * py - enemy.y;
        const distEst = Math.hypot(dxE, ry - me.y);
        if (distEst > maxShotDistLimit) continue;
        if (best && best.bounces === 1 && distEst - 13 >= best.totalDist) continue;
        const ang = Math.atan2(ry - me.y, dxE);
        consider(evaluateRayHit(me, enemy, ang, accel, Math.min(maxBounces, 1), avoidSelfHit, shotMaxDist));
      }
    }

    if (best && best.bounces <= 1) {
      return {
        angle: best.angle,
        targetId: best.targetId,
        bounces: best.bounces,
        path: best.path,
      };
    }

    if (maxBounces >= 2) {
      // Phase 3: 2-bounce local mirror pairs for the top 2 nearest enemies + 60-ray angular scan.
      const nearEnemiesCount = Math.min(aliveEnemies.length, 2);
      for (let i = 0; i < nearEnemiesCount; i++) {
        const enemy = aliveEnemies[i];
        const nearXs = planes.xs
          .slice()
          .sort((a, b) => Math.abs(a - me.x) + Math.abs(a - enemy.x) - (Math.abs(b - me.x) + Math.abs(b - enemy.x)))
          .slice(0, 5);
        const nearYs = planes.ys
          .slice()
          .sort((a, b) => Math.abs(a - me.y) + Math.abs(a - enemy.y) - (Math.abs(b - me.y) + Math.abs(b - enemy.y)))
          .slice(0, 5);

        const images1 = [];
        for (let k = 0; k < nearXs.length; k++) {
          images1.push({ x: 2 * nearXs[k] - enemy.x, y: enemy.y, axis: 'x', plane: nearXs[k] });
        }
        for (let k = 0; k < nearYs.length; k++) {
          images1.push({ x: enemy.x, y: 2 * nearYs[k] - enemy.y, axis: 'y', plane: nearYs[k] });
        }

        for (let m = 0; m < images1.length; m++) {
          if (tickDeadline !== Infinity && budgetLeft() < 1.1) {
            break;
          }
          const img = images1[m];
          for (let k = 0; k < nearXs.length; k++) {
            const px2 = nearXs[k];
            if (img.axis === 'x' && img.plane === px2) continue;
            if ((me.x - px2) * (img.x - px2) <= 0) continue;
            const tx = 2 * px2 - img.x;
            const distEst = Math.hypot(tx - me.x, img.y - me.y);
            if (distEst > maxShotDistLimit) continue;
            if (best && distEst - 13 >= best.totalDist) continue;
            const ang = Math.atan2(img.y - me.y, tx - me.x);
            consider(evaluateRayHit(me, enemy, ang, accel, maxBounces, avoidSelfHit, shotMaxDist));
          }
          for (let k = 0; k < nearYs.length; k++) {
            const py2 = nearYs[k];
            if (img.axis === 'y' && img.plane === py2) continue;
            if ((me.y - py2) * (img.y - py2) <= 0) continue;
            const ty = 2 * py2 - img.y;
            const distEst = Math.hypot(img.x - me.x, ty - me.y);
            if (distEst > maxShotDistLimit) continue;
            if (best && distEst - 13 >= best.totalDist) continue;
            const ang = Math.atan2(ty - me.y, img.x - me.x);
            consider(evaluateRayHit(me, enemy, ang, accel, maxBounces, avoidSelfHit, shotMaxDist));
          }
        }
      }

      if (!best) {
        const sweepCount = 60;
        for (let s = 0; s < sweepCount; s++) {
          if ((s & 7) === 0 && tickDeadline !== Infinity && budgetLeft() < 1.1) {
            break;
          }
          const ang = -Math.PI + (s / sweepCount) * Math.PI * 2;
          // Trace each sweep ray once and test all nearby enemies against its segments.
          if (maxBounces < SCRATCH_MAX_SEGS) {
            const segCount = traceRayIntoScratch(me.x, me.y, ang, accel, maxBounces, shotMaxDist);
            for (let i = 0; i < maxEnemiesForImages; i++) {
              consider(evaluateTraceHit(me, aliveEnemies[i], ang, SCRATCH_SEGS, segCount, avoidSelfHit));
            }
          } else {
            const trace = traceRaySegmentsInternal(me.x, me.y, ang, accel, maxBounces, shotMaxDist, false);
            for (let i = 0; i < maxEnemiesForImages; i++) {
              consider(evaluateTraceHit(me, aliveEnemies[i], ang, trace.segments, trace.segments.length, avoidSelfHit));
            }
          }
        }
      }
    }

    if (!best) {
      return null;
    }

    return {
      angle: best.angle,
      targetId: best.targetId,
      bounces: best.bounces,
      path: best.path,
    };
  }

  function pretraceBullets(bullets, map, horizonTicks, accel, tpsOverride, maxTraceBounces = 3) {
    const tps =
      Number.isFinite(tpsOverride) && tpsOverride > 0
        ? tpsOverride
        : map && Number.isFinite(map.tps) && map.tps > 0
          ? map.tps
          : 60;
    const list = [];
    for (let i = 0; i < bullets.length; i++) {
      const b = bullets[i];
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
      const speed = Math.hypot(b.vx || 0, b.vy || 0);
      if (speed < 1e-3) continue;

      const lifeLeft = Number.isFinite(b.lifeRemainingTicks) ? b.lifeRemainingTicks : horizonTicks;
      const effectiveHorizon = Math.min(horizonTicks, lifeLeft);
      if (effectiveHorizon <= 0) continue;

      const speedPerTick = speed / tps;
      const maxDist = speedPerTick * effectiveHorizon;
      const remainingBounces = Math.max(
        0,
        (Number.isFinite(b.maxBounces) ? b.maxBounces : 6) - (Number.isFinite(b.bounces) ? b.bounces : 0)
      );
      const angle = Math.atan2(b.vy, b.vx);
      const trace = traceRaySegmentsInternal(
        b.x,
        b.y,
        angle,
        accel,
        Math.min(maxTraceBounces, remainingBounces),
        maxDist,
        false
      );
      if (trace.segments.length === 0) continue;

      list.push({
        id: b.id,
        ownerId: b.ownerId,
        bulletRadius: Number.isFinite(b.radius) ? b.radius : 3.5,
        speedPerTick,
        lifeLeft,
        ageTicks: Number.isFinite(b.ageTicks) ? b.ageTicks : 999,
        graceTicks: Number.isFinite(b.selfHitGraceTicks)
          ? b.selfHitGraceTicks
          : b.canHitOwner === true
            ? 0
            : 8,
        segments: trace.segments,
      });
    }
    return list;
  }

  function evaluatePretracedThreat(tx, ty, targetRadius, targetId, pretracedBullets, horizonTicks) {
    let earliest = null;
    for (let i = 0; i < pretracedBullets.length; i++) {
      const pb = pretracedBullets[i];
      const effectiveHorizon = Math.min(horizonTicks, pb.lifeLeft);
      if (effectiveHorizon <= 0) continue;

      const hitRadius = targetRadius + pb.bulletRadius;
      const hitRadiusSq = hitRadius * hitRadius;
      const maxDistH = pb.speedPerTick * effectiveHorizon;
      const segs = pb.segments;

      for (let s = 0; s < segs.length; s++) {
        const seg = segs[s];
        if (seg.distStart >= maxDistH) break;
        const availLen = Math.min(seg.len, maxDistH - seg.distStart);
        if (availLen < 1e-6) continue;

        const relX = tx - seg.x1;
        const relY = ty - seg.y1;
        const proj = relX * seg.ux + relY * seg.uy;
        const clampedProj = proj < 0 ? 0 : proj > availLen ? availLen : proj;
        const cx = seg.x1 + clampedProj * seg.ux;
        const cy = seg.y1 + clampedProj * seg.uy;
        const dx = tx - cx;
        const dy = ty - cy;
        const distSq = dx * dx + dy * dy;

        if (distSq <= hitRadiusSq) {
          const offset = Math.sqrt(Math.max(0, hitRadiusSq - distSq));
          const contactAlong = clamp(proj - offset, 0, availLen);
          const totalContactDist = seg.distStart + contactAlong;
          const hitTick = totalContactDist / pb.speedPerTick;

          const ageAtHit = pb.ageTicks + hitTick;
          if (pb.ownerId && targetId && pb.ownerId === targetId && ageAtHit < pb.graceTicks) {
            continue;
          }

          if (hitTick <= effectiveHorizon && (!earliest || hitTick < earliest.hitTick)) {
            earliest = {
              bulletId: pb.id,
              hitTick,
              hitX: seg.x1 + seg.ux * contactAlong,
              hitY: seg.y1 + seg.uy * contactAlong,
              incomingAngle: Math.atan2(seg.uy, seg.ux),
            };
          }
          break;
        }
      }
    }
    return earliest;
  }

  function evaluatePretracedHitTick(tx, ty, targetRadius, targetId, pretracedBullets, horizonTicks) {
    let earliestTick = Infinity;
    for (let i = 0; i < pretracedBullets.length; i++) {
      const pb = pretracedBullets[i];
      const effectiveHorizon = Math.min(horizonTicks, pb.lifeLeft);
      if (effectiveHorizon <= 0) continue;

      const hitRadius = targetRadius + pb.bulletRadius;
      const hitRadiusSq = hitRadius * hitRadius;
      const maxDistH = pb.speedPerTick * effectiveHorizon;
      const segs = pb.segments;

      for (let s = 0; s < segs.length; s++) {
        const seg = segs[s];
        if (seg.distStart >= maxDistH) break;
        const availLen = Math.min(seg.len, maxDistH - seg.distStart);
        if (availLen < 1e-6) continue;

        const relX = tx - seg.x1;
        const relY = ty - seg.y1;
        const proj = relX * seg.ux + relY * seg.uy;
        const clampedProj = proj < 0 ? 0 : proj > availLen ? availLen : proj;
        const dx = tx - (seg.x1 + clampedProj * seg.ux);
        const dy = ty - (seg.y1 + clampedProj * seg.uy);
        const distSq = dx * dx + dy * dy;

        if (distSq <= hitRadiusSq) {
          const offset = Math.sqrt(Math.max(0, hitRadiusSq - distSq));
          const contactAlong = clamp(proj - offset, 0, availLen);
          const hitTick = (seg.distStart + contactAlong) / pb.speedPerTick;

          const ageAtHit = pb.ageTicks + hitTick;
          if (pb.ownerId && targetId && pb.ownerId === targetId && ageAtHit < pb.graceTicks) {
            continue;
          }

          if (hitTick <= effectiveHorizon && hitTick < earliestTick) {
            earliestTick = hitTick;
          }
          break;
        }
      }
    }
    return earliestTick;
  }

  function predictIncomingBullet(me, bullets, map, horizonTicks = 35) {
    if (!me || !Array.isArray(bullets) || bullets.length === 0) {
      return null;
    }
    const meRadius = Number.isFinite(me.radius) ? me.radius : 13;
    const safeHorizon = Math.max(1, Number(horizonTicks) || 35);
    const accel = getMapAccel(map);
    const pretraced = pretraceBullets(bullets, map, safeHorizon, accel);
    return evaluatePretracedThreat(me.x, me.y, meRadius, me.id, pretraced, safeHorizon);
  }

  function bestEvadeAngle(me, bullets, map) {
    if (!me) return 0;
    const accel = getMapAccel(map);
    const meRadius = Number.isFinite(me.radius) ? me.radius : 13;
    const hasBullets = Array.isArray(bullets) && bullets.length > 0;
    // Trace active bullet bounce paths once upfront so candidate headings evaluate without re-raycasting bullets.
    const pretraced = hasBullets ? pretraceBullets(bullets, map, 40, accel) : [];
    const threat = pretraced.length > 0
      ? evaluatePretracedThreat(me.x, me.y, meRadius, me.id, pretraced, 40)
      : null;

    const candidateCount = threat ? 18 : 16;
    let bestAngle = normalizeAngle((me.angle || 0) + Math.PI / 2);
    let bestScore = -Infinity;

    for (let i = 0; i < candidateCount; i++) {
      let ang;
      if (i < 16) {
        ang = -Math.PI + (i / 16) * Math.PI * 2;
      } else if (i === 16) {
        ang = normalizeAngle(threat.incomingAngle + Math.PI / 2);
      } else {
        ang = normalizeAngle(threat.incomingAngle - Math.PI / 2);
      }

      const cosAng = Math.cos(ang);
      const sinAng = Math.sin(ang);
      const wallClearance = castSingleRayDist(me.x, me.y, cosAng, sinAng, 70, accel);

      const stepDist = Math.min(34, Math.max(8, wallClearance - 14));
      const px = me.x + cosAng * stepDist;
      const py = me.y + sinAng * stepDist;
      const futureHitTick = pretraced.length > 0
        ? evaluatePretracedHitTick(px, py, meRadius, me.id, pretraced, 35)
        : Infinity;

      let score = 0;
      if (wallClearance < 22) {
        score -= 200;
      } else {
        score += Math.min(wallClearance, 65) * 0.45;
      }

      if (futureHitTick === Infinity) {
        score += 180;
      } else {
        score += futureHitTick * 3;
      }

      if (threat) {
        // Strongly reward perpendicular movement relative to the incoming bullet path.
        score += Math.abs(Math.sin(ang - threat.incomingAngle)) * 45;
      }

      // Slightly prefer directions that need minimal turning (either forward or reverse).
      const turnEffort = Math.min(
        Math.abs(angleDiff(me.angle || 0, ang)),
        Math.abs(angleDiff((me.angle || 0) + Math.PI, ang))
      );
      score -= turnEffort * 8;

      if (score > bestScore) {
        bestScore = score;
        bestAngle = ang;
      }
    }

    return normalizeAngle(bestAngle);
  }

  function findMazeNextStep(fromPos, toPos, map) {
    if (!fromPos || !toPos) {
      return toPos ? { x: toPos.x, y: toPos.y } : { x: 0, y: 0 };
    }
    if (!map || !Array.isArray(map.openNeighbors) || map.openNeighbors.length === 0 || !map.cellSize) {
      return { x: toPos.x, y: toPos.y };
    }

    const sr = clamp(Math.floor(fromPos.y / map.cellSize), 0, map.rows - 1);
    const sc = clamp(Math.floor(fromPos.x / map.cellSize), 0, map.cols - 1);
    const tr = clamp(Math.floor(toPos.y / map.cellSize), 0, map.rows - 1);
    const tc = clamp(Math.floor(toPos.x / map.cellSize), 0, map.cols - 1);

    if (sr === tr && sc === tc) {
      return { x: toPos.x, y: toPos.y };
    }

    const totalCells = map.rows * map.cols;
    const accel = getMapAccel(map);
    let visitedStamp = accel.bfsStamp;
    let parent = accel.bfsParent;
    let queue = accel.bfsQueue;
    if (!visitedStamp || accel.bfsTotal !== totalCells) {
      visitedStamp = new Uint32Array(totalCells);
      parent = new Int32Array(totalCells);
      queue = new Int32Array(totalCells);
      accel.bfsTotal = totalCells;
      accel.bfsStamp = visitedStamp;
      accel.bfsGen = 0;
      accel.bfsParent = parent;
      accel.bfsQueue = queue;
    }

    accel.bfsGen += 1;
    if (accel.bfsGen >= 0xffffffff) {
      visitedStamp.fill(0);
      accel.bfsGen = 1;
    }
    const stamp = accel.bfsGen;
    parent.fill(-1);

    const startIdx = sr * map.cols + sc;
    const targetIdx = tr * map.cols + tc;
    let head = 0;
    let tail = 0;
    queue[tail++] = startIdx;
    visitedStamp[startIdx] = stamp;

    let found = false;
    while (head < tail) {
      const curIdx = queue[head++];
      if (curIdx === targetIdx) {
        found = true;
        break;
      }
      const r = Math.floor(curIdx / map.cols);
      const c = curIdx % map.cols;
      const neighbors = (map.openNeighbors[r] && map.openNeighbors[r][c]) || [];
      for (let i = 0; i < neighbors.length; i++) {
        const nb = neighbors[i];
        const nbIdx = nb.r * map.cols + nb.c;
        if (visitedStamp[nbIdx] !== stamp) {
          visitedStamp[nbIdx] = stamp;
          parent[nbIdx] = curIdx;
          queue[tail++] = nbIdx;
        }
      }
    }

    if (!found) {
      return { x: toPos.x, y: toPos.y };
    }

    let stepIdx = targetIdx;
    while (parent[stepIdx] !== -1 && parent[stepIdx] !== startIdx) {
      stepIdx = parent[stepIdx];
    }

    const nr = Math.floor(stepIdx / map.cols);
    const nc = stepIdx % map.cols;
    return {
      x: (nc + 0.5) * map.cellSize,
      y: (nr + 0.5) * map.cellSize,
    };
  }

  function turnToward(me, targetAngle, extra = {}) {
    const diff = angleDiff(me ? me.angle : 0, targetAngle);
    const turn = clamp(diff / 0.35, -1, 1);
    return { throttle: 0, turn, shoot: false, ...extra };
  }

  function moveTowardAngle(me, targetAngle, extra = {}) {
    const currentAngle = me ? me.angle : 0;
    const backDiff = angleDiff(currentAngle + Math.PI, targetAngle);
    if (Math.abs(backDiff) < Math.PI * 0.38) {
      return {
        throttle: -1,
        turn: clamp(backDiff / 0.35, -1, 1),
        shoot: false,
        ...extra,
      };
    }

    const fwdDiff = angleDiff(currentAngle, targetAngle);
    const turn = clamp(fwdDiff / 0.35, -1, 1);
    const throttle = Math.abs(fwdDiff) > Math.PI * 0.55 ? 0.2 : 1;
    return { throttle, turn, shoot: false, ...extra };
  }

  function driveTowardPoint(me, point, extra = {}) {
    if (!me || !point) {
      return { throttle: 0, turn: 0, shoot: false, ...extra };
    }
    if (distance(me, point) < 6) {
      return { throttle: 0, turn: 0, shoot: false, ...extra };
    }
    const targetAngle = Math.atan2(point.y - me.y, point.x - me.x);
    const fwdDiff = angleDiff(me.angle || 0, targetAngle);
    const turn = clamp(fwdDiff / 0.35, -1, 1);
    const throttle = Math.abs(fwdDiff) > Math.PI * 0.45 ? 0.15 : 1;
    return { throttle, turn, shoot: false, ...extra };
  }

  /**
   * Computes an independent turret-only aiming action slewing `me.turretAngle` toward `targetAngle`
   * without moving or rotating the tank hull.
   */
  function aimTurretToward(me, targetAngle, extra = {}) {
    const currentTurret = Number.isFinite(me?.turretAngle)
      ? me.turretAngle
      : Number.isFinite(me?.angle)
        ? me.angle
        : 0;
    const normalized = normalizeAngle(targetAngle);
    const diff = angleDiff(currentTurret, normalized);
    const turretTurn = clamp(diff / 0.28, -1, 1);
    return {
      throttle: 0,
      turn: 0,
      turretTurn,
      aimAngle: normalized,
      shoot: false,
      ...extra,
    };
  }

  /**
   * Combines independent hull movement (`moveTarget` as a `{ x, y }` waypoint or numeric heading
   * angle in radians, or `null` to stay stationary) with gyro-stabilized turret aiming toward
   * `aimAngle` (or `null` to track hull movement).
   */
  function driveAndAim(me, moveTarget, aimAngle, extra = {}) {
    let baseAction;
    if (typeof moveTarget === 'number' && Number.isFinite(moveTarget)) {
      baseAction = moveTowardAngle(me, moveTarget);
    } else if (moveTarget && typeof moveTarget === 'object' && Number.isFinite(moveTarget.x) && Number.isFinite(moveTarget.y)) {
      baseAction = driveTowardPoint(me, moveTarget);
    } else {
      baseAction = { throttle: 0, turn: 0, shoot: false };
    }

    if (typeof aimAngle === 'number' && Number.isFinite(aimAngle)) {
      const currentTurret = Number.isFinite(me?.turretAngle)
        ? me.turretAngle
        : Number.isFinite(me?.angle)
          ? me.angle
          : 0;
      const normalizedAim = normalizeAngle(aimAngle);
      const diff = angleDiff(currentTurret, normalizedAim);
      baseAction.turretTurn = clamp(diff / 0.28, -1, 1);
      baseAction.aimAngle = normalizedAim;
    }

    return { ...baseAction, ...extra };
  }

  function random() {
    return safeRng();
  }

  function cellOf(pos, map) {
    const cols = map && Number.isFinite(map.cols) && map.cols > 0 ? Math.floor(map.cols) : 0;
    const rows = map && Number.isFinite(map.rows) && map.rows > 0 ? Math.floor(map.rows) : 0;
    const cellSize = map && Number.isFinite(map.cellSize) && map.cellSize > 0 ? map.cellSize : 0;
    if (!pos || cols <= 0 || rows <= 0 || cellSize <= 0) {
      return { col: 0, row: 0 };
    }
    if (Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      return {
        col: clamp(Math.floor(pos.x / cellSize), 0, cols - 1),
        row: clamp(Math.floor(pos.y / cellSize), 0, rows - 1),
      };
    }
    if (Number.isFinite(pos.col) && Number.isFinite(pos.row)) {
      return {
        col: clamp(Math.floor(pos.col), 0, cols - 1),
        row: clamp(Math.floor(pos.row), 0, rows - 1),
      };
    }
    return { col: 0, row: 0 };
  }

  function cellCenter(col, row, map) {
    const cellSize = map && Number.isFinite(map.cellSize) && map.cellSize > 0 ? map.cellSize : 0;
    if (!map || cellSize <= 0) {
      return { x: 0, y: 0 };
    }
    const rawCol = Number.isFinite(col) ? Math.floor(col) : 0;
    const rawRow = Number.isFinite(row) ? Math.floor(row) : 0;
    const c =
      Number.isFinite(map.cols) && map.cols > 0 ? clamp(rawCol, 0, Math.floor(map.cols) - 1) : rawCol;
    const r =
      Number.isFinite(map.rows) && map.rows > 0 ? clamp(rawRow, 0, Math.floor(map.rows) - 1) : rawRow;
    return {
      x: (c + 0.5) * cellSize,
      y: (r + 0.5) * cellSize,
    };
  }

  function wallDistance(pos, angle, map, maxDist) {
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !map) {
      return 0;
    }
    const defaultMax = (Number(map.width) || 0) + (Number(map.height) || 0);
    const limit = Number.isFinite(maxDist)
      ? Math.max(0, Number(maxDist))
      : defaultMax > 0
        ? defaultMax
        : 2000;
    if (limit <= 1e-3) return 0;
    const safeAngle = Number.isFinite(angle) ? angle : 0;
    const accel = getMapAccel(map);
    return castSingleRayDist(pos.x, pos.y, Math.cos(safeAngle), Math.sin(safeAngle), limit, accel);
  }

  function simulateBullet(origin, angle, map, options = {}) {
    if (!origin || !Number.isFinite(origin.x) || !Number.isFinite(origin.y)) {
      return { points: [], segments: [], endTick: 0 };
    }
    const opts = options && typeof options === 'object' ? options : {};
    const tps =
      Number.isFinite(opts.tps) && opts.tps > 0
        ? Number(opts.tps)
        : map && Number.isFinite(map.tps) && map.tps > 0
          ? Number(map.tps)
          : 60;
    const speed = Number.isFinite(opts.speed) && opts.speed > 0 ? Number(opts.speed) : 235;
    const maxBounces = Number.isFinite(opts.maxBounces) ? Math.max(0, Math.floor(opts.maxBounces)) : 6;
    const horizonTicks = Number.isFinite(opts.horizonTicks) ? Math.max(0, Number(opts.horizonTicks)) : 120;
    const lifetimeTicks = Number.isFinite(opts.lifetimeTicks)
      ? Math.max(0, Number(opts.lifetimeTicks))
      : horizonTicks;
    const maxTicks = Math.min(horizonTicks, lifetimeTicks);
    const speedPerTick = speed / tps;
    if (maxTicks <= 0 || speedPerTick <= 1e-9) {
      return { points: [{ x: origin.x, y: origin.y, tick: 0 }], segments: [], endTick: 0 };
    }

    const maxDist = speedPerTick * maxTicks;
    const safeAngle = Number.isFinite(angle) ? angle : 0;
    const accel = getMapAccel(map);
    const trace = traceRaySegmentsInternal(origin.x, origin.y, safeAngle, accel, maxBounces, maxDist, false);
    const segments = new Array(trace.segments.length);
    const points = new Array(trace.segments.length + 1);
    points[0] = { x: origin.x, y: origin.y, tick: 0 };
    let endTick = 0;

    for (let i = 0; i < trace.segments.length; i++) {
      const s = trace.segments[i];
      const tickStart = s.distStart / speedPerTick;
      const tickEnd = (s.distStart + s.len) / speedPerTick;
      segments[i] = {
        x1: s.x1,
        y1: s.y1,
        x2: s.x2,
        y2: s.y2,
        tickStart,
        tickEnd,
      };
      points[i + 1] = {
        x: s.x2,
        y: s.y2,
        tick: tickEnd,
      };
      endTick = tickEnd;
    }

    return { points, segments, endTick };
  }

  function solveInterceptTime(rx, ry, vx, vy, vBullet) {
    const c = rx * rx + ry * ry;
    if (c <= 1e-6) return 0;
    if (vBullet <= 1e-9) return null;
    const a = vx * vx + vy * vy - vBullet * vBullet;
    const b = 2 * (rx * vx + ry * vy);
    if (Math.abs(a) < 1e-9) {
      if (b >= -1e-9) return null;
      const t = -c / b;
      return t >= 0 ? t : null;
    }
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const sqrtDisc = Math.sqrt(disc);
    const inv2a = 0.5 / a;
    const t1 = (-b - sqrtDisc) * inv2a;
    const t2 = (-b + sqrtDisc) * inv2a;
    if (t1 >= 0 && t2 >= 0) return Math.min(t1, t2);
    if (t1 >= 0) return t1;
    if (t2 >= 0) return t2;
    return null;
  }

  function predictClampedTargetPos(target, vxPerTick, vyPerTick, ticks, accel, targetRadius) {
    const speedPerTick = Math.hypot(vxPerTick, vyPerTick);
    if (speedPerTick < 1e-6 || ticks <= 0) {
      return { x: target.x, y: target.y, clamped: false };
    }
    const ux = vxPerTick / speedPerTick;
    const uy = vyPerTick / speedPerTick;
    const desiredDist = speedPerTick * ticks;
    const wallDist = castSingleRayDist(target.x, target.y, ux, uy, desiredDist + targetRadius, accel);
    const maxFreeDist = Math.max(0, wallDist - targetRadius);
    if (desiredDist <= maxFreeDist) {
      return {
        x: target.x + ux * desiredDist,
        y: target.y + uy * desiredDist,
        clamped: false,
      };
    }
    return {
      x: target.x + ux * maxFreeDist,
      y: target.y + uy * maxFreeDist,
      clamped: true,
    };
  }

  function computePathLength(path) {
    let total = 0;
    for (let i = 1; i < path.length; i++) {
      total += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
    }
    return total;
  }

  function leadShot(me, target, map, options = {}) {
    if (
      !me ||
      !target ||
      !map ||
      target.alive === false ||
      !Number.isFinite(me.x) ||
      !Number.isFinite(me.y) ||
      !Number.isFinite(target.x) ||
      !Number.isFinite(target.y)
    ) {
      return null;
    }

    const opts = options && typeof options === 'object' ? options : {};
    const bulletSpeed = Number.isFinite(opts.bulletSpeed) && opts.bulletSpeed > 0 ? Number(opts.bulletSpeed) : 235;
    const tps =
      Number.isFinite(opts.tps) && opts.tps > 0
        ? Number(opts.tps)
        : Number.isFinite(map.tps) && map.tps > 0
          ? Number(map.tps)
          : 60;
    const maxBounces = Number.isFinite(opts.maxBounces) ? Math.max(0, Math.floor(opts.maxBounces)) : 0;
    const avoidSelfHit = opts.avoidSelfHit !== false;
    const maxInterceptTicks = Number.isFinite(opts.maxInterceptTicks)
      ? Math.max(1, Number(opts.maxInterceptTicks))
      : 240;

    const vBullet = bulletSpeed / tps;
    if (vBullet <= 1e-9) return null;

    const vxT = Number.isFinite(target.vx) ? Number(target.vx) / tps : 0;
    const vyT = Number.isFinite(target.vy) ? Number(target.vy) / tps : 0;
    const targetRadius = Number.isFinite(target.radius) ? target.radius : 13;
    const targetId = target.id ?? 'target';
    const accel = getMapAccel(map);
    const maxDist = vBullet * maxInterceptTicks;

    // 1. Direct (0-bounce) intercept.
    const tDirect = solveInterceptTime(target.x - me.x, target.y - me.y, vxT, vyT, vBullet);
    if (tDirect !== null && tDirect <= maxInterceptTicks) {
      const pred = predictClampedTargetPos(target, vxT, vyT, tDirect, accel, targetRadius);
      const tFinal = pred.clamped ? Math.hypot(pred.x - me.x, pred.y - me.y) / vBullet : tDirect;
      if (tFinal <= maxInterceptTicks && hasLineOfSight(me, pred, map)) {
        const ang = normalizeAngle(Math.atan2(pred.y - me.y, pred.x - me.x));
        return {
          angle: ang,
          interceptTicks: tFinal,
          aimPoint: { x: pred.x, y: pred.y },
          bounces: 0,
          path: [
            { x: me.x, y: me.y },
            { x: pred.x, y: pred.y },
          ],
        };
      }
    }

    if (maxBounces === 0) {
      return null;
    }

    // 2. 1-bounce exact mirror-plane intercept.
    const planes = accel.wallPlanes;
    const maxPlaneDist = maxDist * 0.55;
    let best = null;
    function considerLead(cand) {
      if (!cand) return;
      if (
        !best ||
        cand.bounces < best.bounces ||
        (cand.bounces === best.bounces && cand.interceptTicks < best.interceptTicks)
      ) {
        best = cand;
      }
    }

    for (let xi = 0; xi < planes.xs.length; xi++) {
      const px = planes.xs[xi];
      if (Math.abs(me.x - px) > maxPlaneDist) continue;
      if ((me.x - px) * (target.x - px) <= 0) continue;
      const imgX = 2 * px - target.x;
      const imgY = target.y;
      const tImg = solveInterceptTime(imgX - me.x, imgY - me.y, -vxT, vyT, vBullet);
      if (tImg === null || tImg <= 0 || tImg > maxInterceptTicks) continue;

      const pred = predictClampedTargetPos(target, vxT, vyT, tImg, accel, targetRadius);
      const aimImgX = 2 * px - pred.x;
      const aimImgY = pred.y;
      const distEst = Math.hypot(aimImgX - me.x, aimImgY - me.y);
      if (distEst > maxDist + 16) continue;
      if (best && best.bounces === 1 && distEst / vBullet - 2 >= best.interceptTicks) continue;

      const ang = Math.atan2(aimImgY - me.y, aimImgX - me.x);
      const hit = evaluateRayHit(
        me,
        { id: targetId, x: pred.x, y: pred.y },
        ang,
        accel,
        Math.min(maxBounces, 1),
        avoidSelfHit,
        maxDist
      );
      if (!hit) continue;

      const hitTicks = hit.totalDist / vBullet;
      if (hitTicks > maxInterceptTicks) continue;
      const realAtHit = predictClampedTargetPos(target, vxT, vyT, hitTicks, accel, targetRadius);
      const hitEnd = hit.path[hit.path.length - 1];
      if (distance(hitEnd, realAtHit) <= targetRadius + 3) {
        considerLead({
          angle: hit.angle,
          interceptTicks: hitTicks,
          aimPoint: { x: hitEnd.x, y: hitEnd.y },
          bounces: hit.bounces,
          path: hit.path,
        });
      }
    }

    for (let yi = 0; yi < planes.ys.length; yi++) {
      const py = planes.ys[yi];
      if (Math.abs(me.y - py) > maxPlaneDist) continue;
      if ((me.y - py) * (target.y - py) <= 0) continue;
      const imgX = target.x;
      const imgY = 2 * py - target.y;
      const tImg = solveInterceptTime(imgX - me.x, imgY - me.y, vxT, -vyT, vBullet);
      if (tImg === null || tImg <= 0 || tImg > maxInterceptTicks) continue;

      const pred = predictClampedTargetPos(target, vxT, vyT, tImg, accel, targetRadius);
      const aimImgX = pred.x;
      const aimImgY = 2 * py - pred.y;
      const distEst = Math.hypot(aimImgX - me.x, aimImgY - me.y);
      if (distEst > maxDist + 16) continue;
      if (best && best.bounces === 1 && distEst / vBullet - 2 >= best.interceptTicks) continue;

      const ang = Math.atan2(aimImgY - me.y, aimImgX - me.x);
      const hit = evaluateRayHit(
        me,
        { id: targetId, x: pred.x, y: pred.y },
        ang,
        accel,
        Math.min(maxBounces, 1),
        avoidSelfHit,
        maxDist
      );
      if (!hit) continue;

      const hitTicks = hit.totalDist / vBullet;
      if (hitTicks > maxInterceptTicks) continue;
      const realAtHit = predictClampedTargetPos(target, vxT, vyT, hitTicks, accel, targetRadius);
      const hitEnd = hit.path[hit.path.length - 1];
      if (distance(hitEnd, realAtHit) <= targetRadius + 3) {
        considerLead({
          angle: hit.angle,
          interceptTicks: hitTicks,
          aimPoint: { x: hitEnd.x, y: hitEnd.y },
          bounces: hit.bounces,
          path: hit.path,
        });
      }
    }

    if (best) {
      return best;
    }

    // 3. Multi-bounce (>= 2) fixed-point refinement over findBounceShot.
    if (maxBounces >= 2) {
      let tEst = Math.min(maxInterceptTicks, Math.max(1, distance(me, target) / vBullet));
      for (let iter = 0; iter < 3; iter++) {
        const pred = predictClampedTargetPos(target, vxT, vyT, tEst, accel, targetRadius);
        const cand = findBounceShot(
          me,
          [{ id: targetId, x: pred.x, y: pred.y, alive: true }],
          map,
          { maxBounces, avoidSelfHit, maxDist }
        );
        if (!cand) break;
        const totalDist = computePathLength(cand.path);
        const tActual = totalDist / vBullet;
        if (tActual > maxInterceptTicks) break;
        const aimPt = cand.path[cand.path.length - 1];
        const realAtHit = predictClampedTargetPos(target, vxT, vyT, tActual, accel, targetRadius);
        if (Math.abs(tActual - tEst) <= 1.5 || distance(aimPt, realAtHit) <= targetRadius + 2) {
          return {
            angle: cand.angle,
            interceptTicks: tActual,
            aimPoint: { x: aimPt.x, y: aimPt.y },
            bounces: cand.bounces,
            path: cand.path,
          };
        }
        tEst = tActual;
      }
    }

    return null;
  }

  function threatAt(pos, bullets, map, options = {}) {
    if (
      !pos ||
      !Number.isFinite(pos.x) ||
      !Number.isFinite(pos.y) ||
      !Array.isArray(bullets) ||
      bullets.length === 0
    ) {
      return null;
    }
    const opts = options && typeof options === 'object' ? options : {};
    const horizonTicks = Number.isFinite(opts.horizonTicks) ? Number(opts.horizonTicks) : 40;
    if (horizonTicks <= 0) return null;
    const radius = Number.isFinite(opts.radius)
      ? Math.max(0, Number(opts.radius))
      : Number.isFinite(pos.radius)
        ? Math.max(0, Number(pos.radius))
        : 13;
    const selfId = opts.selfId !== undefined && opts.selfId !== null ? opts.selfId : (pos.id ?? null);
    const tps =
      Number.isFinite(opts.tps) && opts.tps > 0
        ? Number(opts.tps)
        : map && Number.isFinite(map.tps) && map.tps > 0
          ? Number(map.tps)
          : 60;
    const accel = getMapAccel(map);
    const pretraced = pretraceBullets(bullets, map, horizonTicks, accel, tps, 6);
    const hit = evaluatePretracedThreat(pos.x, pos.y, radius, selfId, pretraced, horizonTicks);
    if (!hit) return null;
    return {
      bulletId: hit.bulletId,
      hitTick: hit.hitTick,
      incomingAngle: hit.incomingAngle,
    };
  }

  function resolveCell(posOrCell, map) {
    if (!posOrCell || !map || !Number.isFinite(map.cols) || !Number.isFinite(map.rows)) {
      return null;
    }
    const cols = Math.floor(map.cols);
    const rows = Math.floor(map.rows);
    if (cols <= 0 || rows <= 0) return null;
    if (Number.isFinite(posOrCell.x) && Number.isFinite(posOrCell.y)) {
      if (!Number.isFinite(map.cellSize) || map.cellSize <= 0) return null;
      return {
        col: clamp(Math.floor(posOrCell.x / map.cellSize), 0, cols - 1),
        row: clamp(Math.floor(posOrCell.y / map.cellSize), 0, rows - 1),
      };
    }
    if (Number.isFinite(posOrCell.col) && Number.isFinite(posOrCell.row)) {
      return {
        col: clamp(Math.floor(posOrCell.col), 0, cols - 1),
        row: clamp(Math.floor(posOrCell.row), 0, rows - 1),
      };
    }
    if (Number.isFinite(posOrCell.c) && Number.isFinite(posOrCell.r)) {
      return {
        col: clamp(Math.floor(posOrCell.c), 0, cols - 1),
        row: clamp(Math.floor(posOrCell.r), 0, rows - 1),
      };
    }
    return null;
  }

  const EMPTY_FIELD_ENTRY = {
    field: {
      from: { col: 0, row: 0 },
      cols: 0,
      rows: 0,
      dist: new Int32Array(0),
      at() {
        return -1;
      },
    },
    parent: new Int32Array(0),
  };

  function getDistanceFieldEntry(from, map) {
    const startCell = resolveCell(from, map);
    if (!startCell) {
      return EMPTY_FIELD_ENTRY;
    }
    const cols = Math.floor(map.cols);
    const rows = Math.floor(map.rows);
    const key = startCell.row * cols + startCell.col;

    let lru = distFieldCache.get(map);
    if (!lru) {
      lru = new Map();
      distFieldCache.set(map, lru);
    } else if (lru.has(key)) {
      const hit = lru.get(key);
      lru.delete(key);
      lru.set(key, hit);
      return hit;
    }

    const total = cols * rows;
    const dist = new Int32Array(total);
    dist.fill(-1);
    const parent = new Int32Array(total);
    parent.fill(-1);
    dist[key] = 0;

    if (Array.isArray(map.openNeighbors) && map.openNeighbors.length > 0) {
      const accel = getMapAccel(map);
      let queue = accel.bfsQueue;
      if (!queue || queue.length < total) {
        queue = new Int32Array(total);
        accel.bfsQueue = queue;
      }
      let head = 0;
      let tail = 0;
      queue[tail++] = key;

      while (head < tail) {
        const curIdx = queue[head++];
        const curDist = dist[curIdx];
        const r = (curIdx / cols) | 0;
        const c = curIdx - r * cols;
        const neighbors = (map.openNeighbors[r] && map.openNeighbors[r][c]) || [];
        for (let i = 0; i < neighbors.length; i++) {
          const nb = neighbors[i];
          if (!nb) continue;
          const nr = nb.r !== undefined ? nb.r : nb.row;
          const nc = nb.c !== undefined ? nb.c : nb.col;
          if (!Number.isFinite(nr) || !Number.isFinite(nc)) continue;
          if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
          const nbIdx = nr * cols + nc;
          if (dist[nbIdx] === -1) {
            dist[nbIdx] = curDist + 1;
            parent[nbIdx] = curIdx;
            queue[tail++] = nbIdx;
          }
        }
      }
    }

    const field = {
      from: { col: startCell.col, row: startCell.row },
      cols,
      rows,
      dist,
      at(col, row) {
        if (!Number.isFinite(col) || !Number.isFinite(row)) return -1;
        const c = Math.floor(col);
        const r = Math.floor(row);
        if (c < 0 || c >= cols || r < 0 || r >= rows) return -1;
        return dist[r * cols + c];
      },
    };

    const entry = { field, parent };
    if (lru.size >= MAX_FIELD_LRU) {
      const oldestKey = lru.keys().next().value;
      lru.delete(oldestKey);
    }
    lru.set(key, entry);
    return entry;
  }

  function mazeDistanceField(from, map) {
    return getDistanceFieldEntry(from, map).field;
  }

  function pathDistance(from, to, map) {
    const fromCell = resolveCell(from, map);
    const toCell = resolveCell(to, map);
    if (!fromCell || !toCell) {
      return Infinity;
    }
    if (fromCell.col === toCell.col && fromCell.row === toCell.row) {
      return 0;
    }
    if (!Array.isArray(map.openNeighbors) || map.openNeighbors.length === 0) {
      return Infinity;
    }
    const d = getDistanceFieldEntry(fromCell, map).field.at(toCell.col, toCell.row);
    return d >= 0 ? d : Infinity;
  }

  function findPath(from, to, map) {
    const fromCell = resolveCell(from, map);
    const toCell = resolveCell(to, map);
    if (
      !fromCell ||
      !toCell ||
      (fromCell.col === toCell.col && fromCell.row === toCell.row) ||
      !Array.isArray(map.openNeighbors) ||
      map.openNeighbors.length === 0 ||
      !Number.isFinite(map.cellSize) ||
      map.cellSize <= 0
    ) {
      return [];
    }

    const entry = getDistanceFieldEntry(fromCell, map);
    const cols = entry.field.cols;
    const targetIdx = toCell.row * cols + toCell.col;
    const steps = entry.field.dist[targetIdx];
    if (steps <= 0) {
      return [];
    }

    const out = new Array(steps);
    const cellSize = map.cellSize;
    let cur = targetIdx;
    for (let k = steps - 1; k >= 0; k--) {
      const r = (cur / cols) | 0;
      const c = cur - r * cols;
      out[k] = {
        x: (c + 0.5) * cellSize,
        y: (r + 0.5) * cellSize,
      };
      cur = entry.parent[cur];
    }
    return out;
  }

  function __beginTick(budgetMs) {
    if (!Number.isFinite(budgetMs)) {
      tickDeadline = Infinity;
      return;
    }
    tickDeadline = nowFn() + Math.max(0, Number(budgetMs));
  }

  function budgetLeft() {
    if (tickDeadline === Infinity) {
      return Infinity;
    }
    return Math.max(0, tickDeadline - nowFn());
  }

  const utils = {
    API_VERSION,
    normalizeAngle,
    angleDiff,
    distance,
    nearest,
    hasLineOfSight,
    traceRayBounces,
    findBounceShot,
    predictIncomingBullet,
    bestEvadeAngle,
    findMazeNextStep,
    turnToward,
    driveTowardPoint,
    moveTowardAngle,
    aimTurretToward,
    driveAndAim,
    random,
    cellOf,
    cellCenter,
    wallDistance,
    simulateBullet,
    leadShot,
    threatAt,
    mazeDistanceField,
    findPath,
    pathDistance,
    budgetLeft,
  };

  Object.defineProperty(utils, '__beginTick', {
    value: __beginTick,
    enumerable: false,
    configurable: false,
    writable: false,
  });

  return utils;
}
