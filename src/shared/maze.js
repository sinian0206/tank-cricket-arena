/**
 * @fileoverview Deterministic braided grid maze generator and farthest-point spawn allocator.
 */

import { createRng } from './prng.js';

export const MAP_STYLES = Object.freeze([
  Object.freeze({
    id: 'classic',
    name: '经典迷宫',
    desc: '均衡迂回的传统编织迷宫，攻防节奏平衡',
    defaultTheme: 'slate',
  }),
  Object.freeze({
    id: 'crossfire',
    name: '十字竞技场',
    desc: '中央开阔决战广场与四角掩体通道，中远程交火激烈',
    defaultTheme: 'concrete',
  }),
  Object.freeze({
    id: 'fortress',
    name: '对称堡垒',
    desc: '左右上下轴对称战术要塞，专为多阵营团战打造',
    defaultTheme: 'sandstone',
  }),
  Object.freeze({
    id: 'pillars',
    name: '矩阵柱阵',
    desc: '规则掩体柱群与纵横通廊，适合走位穿插与精准折射',
    defaultTheme: 'blueprint',
  }),
  Object.freeze({
    id: 'corridors',
    name: '折光长廊',
    desc: '纵深狭长通道配周期破口，让 4 跳折射激光大放异彩',
    defaultTheme: 'monochrome',
  }),
  Object.freeze({
    id: 'open_brawl',
    name: '开阔乱斗',
    desc: '少量散落战术挡板的高机动开阔场地，短兵相接',
    defaultTheme: 'forest',
  }),
]);

export const MAP_THEMES = Object.freeze([
  Object.freeze({ id: 'slate', name: '玄铁工坊' }),
  Object.freeze({ id: 'sandstone', name: '荒漠沙盘' }),
  Object.freeze({ id: 'blueprint', name: '工程蓝图' }),
  Object.freeze({ id: 'concrete', name: '工业水泥' }),
  Object.freeze({ id: 'forest', name: '林地要塞' }),
  Object.freeze({ id: 'monochrome', name: '极简素描' }),
]);

const CONCRETE_STYLE_IDS = MAP_STYLES.map((s) => s.id);
const CONCRETE_THEME_IDS = MAP_THEMES.map((t) => t.id);
const STYLE_BY_ID = new Map(MAP_STYLES.map((s) => [s.id, s]));

export const VALID_MAP_STYLES = new Set([...CONCRETE_STYLE_IDS, 'random']);
export const VALID_MAP_THEMES = new Set([...CONCRETE_THEME_IDS, 'auto']);

/**
 * Resolves a requested map style (`'random'` picks deterministically from concrete styles).
 *
 * @param {string | undefined} requestedStyle
 * @param {{ nextInt?: (min: number, max: number) => number } | (() => number)} [rng]
 * @returns {string}
 */
export function resolveMapStyle(requestedStyle, rng) {
  const clean = typeof requestedStyle === 'string' ? requestedStyle.trim().toLowerCase() : 'classic';
  if (clean === 'random') {
    const floatFn = toFloatFn(rng);
    const idx = Math.floor(floatFn() * CONCRETE_STYLE_IDS.length) % CONCRETE_STYLE_IDS.length;
    return CONCRETE_STYLE_IDS[idx];
  }
  return STYLE_BY_ID.has(clean) ? clean : 'classic';
}

/**
 * Resolves a concrete map visual theme (`'auto'` pairs cleanly with the active map style).
 *
 * @param {string | undefined} requestedTheme
 * @param {string} [resolvedStyle='classic']
 * @returns {string}
 */
export function resolveMapTheme(requestedTheme, resolvedStyle = 'classic') {
  const clean = typeof requestedTheme === 'string' ? requestedTheme.trim().toLowerCase() : 'auto';
  if (clean !== 'auto' && CONCRETE_THEME_IDS.includes(clean)) {
    return clean;
  }
  return STYLE_BY_ID.get(resolvedStyle)?.defaultTheme || 'slate';
}

/**
 * Guarantees every cell in `[0..rows-1] x [0..cols-1]` belongs to a single connected component
 * by opening minimal bridge walls between disconnected regions.
 *
 * @param {boolean[][]} hWalls
 * @param {boolean[][]} vWalls
 * @param {number} rows
 * @param {number} cols
 * @param {{ pick: <T>(arr: T[]) => T }} rng
 */
function ensureFullyConnected(hWalls, vWalls, rows, cols, rng) {
  const totalCells = rows * cols;
  if (totalCells <= 1) return;

  for (let safety = 0; safety < totalCells; safety += 1) {
    const comp = Array.from({ length: rows }, () => Array(cols).fill(-1));
    let compCount = 0;

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        if (comp[r][c] !== -1) continue;
        const id = compCount++;
        const queue = [{ r, c }];
        comp[r][c] = id;
        let head = 0;
        while (head < queue.length) {
          const cur = queue[head++];
          if (cur.r > 0 && !hWalls[cur.r - 1][cur.c] && comp[cur.r - 1][cur.c] === -1) {
            comp[cur.r - 1][cur.c] = id;
            queue.push({ r: cur.r - 1, c: cur.c });
          }
          if (cur.r < rows - 1 && !hWalls[cur.r][cur.c] && comp[cur.r + 1][cur.c] === -1) {
            comp[cur.r + 1][cur.c] = id;
            queue.push({ r: cur.r + 1, c: cur.c });
          }
          if (cur.c > 0 && !vWalls[cur.r][cur.c - 1] && comp[cur.r][cur.c - 1] === -1) {
            comp[cur.r][cur.c - 1] = id;
            queue.push({ r: cur.r, c: cur.c - 1 });
          }
          if (cur.c < cols - 1 && !vWalls[cur.r][cur.c] && comp[cur.r][cur.c + 1] === -1) {
            comp[cur.r][cur.c + 1] = id;
            queue.push({ r: cur.r, c: cur.c + 1 });
          }
        }
      }
    }

    if (compCount <= 1) {
      return;
    }

    const bridges = [];
    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        if (hWalls[r][c] && comp[r][c] !== comp[r + 1][c]) {
          bridges.push({ type: 'h', r, c });
        }
      }
    }
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols - 1; c += 1) {
        if (vWalls[r][c] && comp[r][c] !== comp[r][c + 1]) {
          bridges.push({ type: 'v', r, c });
        }
      }
    }

    if (bridges.length === 0) return;
    const chosen = rng.pick(bridges);
    if (chosen.type === 'h') {
      hWalls[chosen.r][chosen.c] = false;
    } else {
      vWalls[chosen.r][chosen.c] = false;
    }
  }
}

function applyCustomTopology(style, hWalls, vWalls, rows, cols, rng) {
  if (style === 'crossfire') {
    const r0 = Math.max(1, Math.floor(rows * 0.25));
    const r1 = Math.min(rows - 2, Math.ceil(rows * 0.75) - 1);
    const c0 = Math.max(1, Math.floor(cols * 0.25));
    const c1 = Math.min(cols - 2, Math.ceil(cols * 0.75) - 1);

    // Clear central combat courtyard
    for (let r = r0; r <= r1; r += 1) {
      for (let c = c0; c <= c1; c += 1) {
        if (r < r1) hWalls[r][c] = false;
        if (c < c1) vWalls[r][c] = false;
      }
    }
    // Open 4 cardinal crossfire avenues into the plaza
    const midR = Math.floor(rows / 2);
    const midC = Math.floor(cols / 2);
    for (let c = 0; c < cols - 1; c += 1) {
      vWalls[midR][c] = false;
    }
    for (let r = 0; r < rows - 1; r += 1) {
      hWalls[r][midC] = false;
    }
    // Add 4 symmetric tactical cover shields inside the plaza if large enough
    if (r1 - r0 >= 2 && c1 - c0 >= 3) {
      hWalls[r0][c0 + 1] = true;
      hWalls[r0][c1 - 1] = true;
      hWalls[r1 - 1][c0 + 1] = true;
      hWalls[r1 - 1][c1 - 1] = true;
    }
    ensureFullyConnected(hWalls, vWalls, rows, cols, rng);
    return;
  }

  if (style === 'fortress') {
    // Reset to open, then build symmetric 4-quadrant fortress cover
    for (let r = 0; r < rows - 1; r += 1) hWalls[r].fill(false);
    for (let r = 0; r < rows; r += 1) vWalls[r].fill(false);

    const halfR = Math.ceil(rows / 2);
    const halfC = Math.ceil(cols / 2);
    for (let r = 0; r < halfR; r += 1) {
      for (let c = 0; c < halfC; c += 1) {
        const mr = rows - 1 - r;
        const mc = cols - 1 - c;
        // Place symmetric inner bastion walls with deterministic variety
        const roll = rng.nextFloat();
        if (r < rows - 1 && roll < 0.34) {
          hWalls[r][c] = true;
          hWalls[r][mc] = true;
          const mirrorHr = rows - 2 - r;
          if (mirrorHr >= 0 && mirrorHr < rows - 1) {
            hWalls[mirrorHr][c] = true;
            hWalls[mirrorHr][mc] = true;
          }
        }
        if (c < cols - 1 && roll >= 0.34 && roll < 0.68) {
          vWalls[r][c] = true;
          vWalls[mr][c] = true;
          const mirrorVc = cols - 2 - c;
          if (mirrorVc >= 0 && mirrorVc < cols - 1) {
            vWalls[r][mirrorVc] = true;
            vWalls[mr][mirrorVc] = true;
          }
        }
      }
    }
    // Guarantee clean center breach corridor connecting opposite flanks
    const midR = Math.floor(rows / 2);
    const midC = Math.floor(cols / 2);
    if (midC > 0 && midC < cols - 1) {
      vWalls[midR][midC - 1] = false;
      vWalls[midR][midC] = false;
    }
    if (midR > 0 && midR < rows - 1) {
      hWalls[midR - 1][midC] = false;
      hWalls[midR][midC] = false;
    }
    ensureFullyConnected(hWalls, vWalls, rows, cols, rng);
    return;
  }

  if (style === 'pillars') {
    for (let r = 0; r < rows - 1; r += 1) hWalls[r].fill(false);
    for (let r = 0; r < rows; r += 1) vWalls[r].fill(false);

    // Structured alternating L-shaped / T-shaped architectural cover islands
    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < cols - 1; c += 1) {
        if ((r + c) % 2 === 0 && (r % 2 === 0 || c % 2 === 0)) {
          const orient = rng.nextInt(0, 3);
          if (orient === 0 || orient === 2) {
            hWalls[r][c] = true;
          }
          if (orient === 1 || orient === 2) {
            vWalls[r][c] = true;
          }
          if (orient === 3) {
            hWalls[r][c + 1] = true;
          }
        }
      }
    }
    ensureFullyConnected(hWalls, vWalls, rows, cols, rng);
    return;
  }

  if (style === 'corridors') {
    for (let r = 0; r < rows - 1; r += 1) hWalls[r].fill(false);
    for (let r = 0; r < rows; r += 1) vWalls[r].fill(false);

    // Long parallel tactical lanes with staggered breach gates for high-bounce lasers
    for (let r = 0; r < rows - 1; r += 1) {
      const gateCount = Math.max(2, Math.floor(cols / 3));
      const gates = new Set();
      for (let g = 0; g < gateCount; g += 1) {
        const base = Math.floor(((g + 0.5) * cols) / gateCount);
        const jitter = rng.nextInt(-1, 1);
        gates.add(Math.max(0, Math.min(cols - 1, base + jitter)));
      }
      for (let c = 0; c < cols; c += 1) {
        hWalls[r][c] = !gates.has(c);
      }
    }
    // Sparse vertical baffles to create crisp 90-degree ricochet pockets
    for (let r = 0; r < rows; r += 1) {
      for (let c = 1; c < cols - 2; c += 3) {
        if (rng.nextFloat() < 0.45) {
          vWalls[r][c] = true;
        }
      }
    }
    ensureFullyConnected(hWalls, vWalls, rows, cols, rng);
    return;
  }

  if (style === 'open_brawl') {
    for (let r = 0; r < rows - 1; r += 1) hWalls[r].fill(false);
    for (let r = 0; r < rows; r += 1) vWalls[r].fill(false);

    // Light scattered tactical cover (~24% wall density) for high-mobility duels
    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        if (rng.nextFloat() < 0.24) {
          hWalls[r][c] = true;
        }
      }
    }
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols - 1; c += 1) {
        if (rng.nextFloat() < 0.24) {
          vWalls[r][c] = true;
        }
      }
    }
    ensureFullyConnected(hWalls, vWalls, rows, cols, rng);
  }
}

const DIRS = [
  { dr: -1, dc: 0 },
  { dr: 0, dc: 1 },
  { dr: 1, dc: 0 },
  { dr: 0, dc: -1 },
];

/**
 * Normalizes a random source (either createRng object or () => number) to a [0, 1) float function.
 * @param {(() => number)|{ nextFloat?: () => number }|undefined} rng Random source.
 * @returns {() => number} Float generator in [0, 1).
 */
function toFloatFn(rng) {
  if (typeof rng === 'function') {
    return rng;
  }
  if (rng && typeof rng.nextFloat === 'function') {
    return () => rng.nextFloat();
  }
  return () => Math.random();
}

/**
 * Generates a 100%-connected grid maze with selective internal loops (braiding) and intact perimeter walls.
 *
 * Invariant: All cells are reachable from (0, 0) via `openNeighbors`, and outer boundary segments
 * (`boundary: true`) always enclose `[0, width] x [0, height]` with zero gaps.
 *
 * @param {object} [options] Maze parameters.
 * @param {number} [options.cols=9] Number of horizontal cells (>= 2).
 * @param {number} [options.rows=7] Number of vertical cells (>= 2).
 * @param {number} [options.cellSize=80] Width/height of each square cell in world pixels.
 * @param {number} [options.braidRatio=0.18] Fraction of post-tree internal walls removed to form loops.
 * @param {number|string} [options.seed=1] Deterministic PRNG seed.
 * @returns {{
 *   cols: number,
 *   rows: number,
 *   cellSize: number,
 *   width: number,
 *   height: number,
 *   walls: Array<{ id: string, x1: number, y1: number, x2: number, y2: number, boundary: boolean }>,
 *   openNeighbors: Array<Array<Array<{ r: number, c: number }>>>
 * }} Maze geometry and cell adjacency graph.
 */
export function generateMaze({
  cols = 9,
  rows = 7,
  cellSize = 80,
  braidRatio = 0.18,
  seed = 1,
  style = 'classic',
  theme = 'auto',
} = {}) {
  const safeCols = Math.max(2, Math.floor(cols));
  const safeRows = Math.max(2, Math.floor(rows));
  const safeCellSize = Math.max(20, Number(cellSize) || 80);
  const safeBraid = Math.min(1, Math.max(0, Number(braidRatio) || 0));
  const rng = createRng(seed);
  const styleRng = style === 'random' ? createRng(`${seed}:style`) : rng;
  const resolvedStyle = resolveMapStyle(style, styleRng);
  const resolvedTheme = resolveMapTheme(theme, resolvedStyle);

  const width = safeCols * safeCellSize;
  const height = safeRows * safeCellSize;

  // hWalls[r][c] blocks passage between (r, c) and (r + 1, c).
  const hWalls = Array.from({ length: Math.max(0, safeRows - 1) }, () =>
    Array(safeCols).fill(true)
  );
  // vWalls[r][c] blocks passage between (r, c) and (r, c + 1).
  const vWalls = Array.from({ length: safeRows }, () =>
    Array(Math.max(0, safeCols - 1)).fill(true)
  );

  const visited = Array.from({ length: safeRows }, () => Array(safeCols).fill(false));
  const startR = rng.nextInt(0, safeRows - 1);
  const startC = rng.nextInt(0, safeCols - 1);
  const stack = [{ r: startR, c: startC }];
  visited[startR][startC] = true;

  // Iterative randomized DFS builds a guaranteed 100%-connected spanning tree.
  while (stack.length > 0) {
    const cur = stack[stack.length - 1];
    const unvisited = [];
    for (const d of DIRS) {
      const nr = cur.r + d.dr;
      const nc = cur.c + d.dc;
      if (nr >= 0 && nr < safeRows && nc >= 0 && nc < safeCols && !visited[nr][nc]) {
        unvisited.push({ nr, nc, dr: d.dr, dc: d.dc });
      }
    }
    if (unvisited.length === 0) {
      stack.pop();
      continue;
    }
    const chosen = rng.pick(unvisited);
    if (chosen.dr === 1) {
      hWalls[cur.r][cur.c] = false;
    } else if (chosen.dr === -1) {
      hWalls[chosen.nr][cur.c] = false;
    } else if (chosen.dc === 1) {
      vWalls[cur.r][cur.c] = false;
    } else if (chosen.dc === -1) {
      vWalls[cur.r][chosen.nc] = false;
    }
    visited[chosen.nr][chosen.nc] = true;
    stack.push({ r: chosen.nr, c: chosen.nc });
  }

  // Collect remaining closed internal walls and open ~braidRatio to add tactical loops.
  const closedInternal = [];
  for (let r = 0; r < safeRows - 1; r++) {
    for (let c = 0; c < safeCols; c++) {
      if (hWalls[r][c]) {
        closedInternal.push({ type: 'h', r, c });
      }
    }
  }
  for (let r = 0; r < safeRows; r++) {
    for (let c = 0; c < safeCols - 1; c++) {
      if (vWalls[r][c]) {
        closedInternal.push({ type: 'v', r, c });
      }
    }
  }

  const removeCount = Math.round(closedInternal.length * safeBraid);
  const shuffledClosed = rng.shuffle(closedInternal);
  for (let i = 0; i < removeCount; i++) {
    const edge = shuffledClosed[i];
    if (edge.type === 'h') {
      hWalls[edge.r][edge.c] = false;
    } else {
      vWalls[edge.r][edge.c] = false;
    }
  }

  if (resolvedStyle !== 'classic') {
    applyCustomTopology(resolvedStyle, hWalls, vWalls, safeRows, safeCols, rng);
  }

  // Build openNeighbors adjacency graph.
  const openNeighbors = Array.from({ length: safeRows }, () =>
    Array.from({ length: safeCols }, () => [])
  );
  for (let r = 0; r < safeRows; r++) {
    for (let c = 0; c < safeCols; c++) {
      if (r < safeRows - 1 && !hWalls[r][c]) {
        openNeighbors[r][c].push({ r: r + 1, c });
        openNeighbors[r + 1][c].push({ r, c });
      }
      if (c < safeCols - 1 && !vWalls[r][c]) {
        openNeighbors[r][c].push({ r, c: c + 1 });
        openNeighbors[r][c + 1].push({ r, c });
      }
    }
  }

  // Outer perimeter segments stay intact so bullets and tanks cannot exit the arena.
  const walls = [
    { id: 'b-top', x1: 0, y1: 0, x2: width, y2: 0, boundary: true },
    { id: 'b-right', x1: width, y1: 0, x2: width, y2: height, boundary: true },
    { id: 'b-bottom', x1: 0, y1: height, x2: width, y2: height, boundary: true },
    { id: 'b-left', x1: 0, y1: 0, x2: 0, y2: height, boundary: true },
  ];

  let wallIdx = 0;
  for (let r = 0; r < safeRows - 1; r++) {
    for (let c = 0; c < safeCols; c++) {
      if (hWalls[r][c]) {
        const y = (r + 1) * safeCellSize;
        walls.push({
          id: `w-${wallIdx++}`,
          x1: c * safeCellSize,
          y1: y,
          x2: (c + 1) * safeCellSize,
          y2: y,
          boundary: false,
        });
      }
    }
  }
  for (let r = 0; r < safeRows; r++) {
    for (let c = 0; c < safeCols - 1; c++) {
      if (vWalls[r][c]) {
        const x = (c + 1) * safeCellSize;
        walls.push({
          id: `w-${wallIdx++}`,
          x1: x,
          y1: r * safeCellSize,
          x2: x,
          y2: (r + 1) * safeCellSize,
          boundary: false,
        });
      }
    }
  }

  return {
    cols: safeCols,
    rows: safeRows,
    cellSize: safeCellSize,
    width,
    height,
    style: resolvedStyle,
    theme: resolvedTheme,
    walls,
    openNeighbors,
  };
}

/**
 * Selects spawn points on cell centers using greedy farthest-point sampling.
 * Initial facing angles align toward an open corridor neighbor so tanks do not spawn
 * staring point-blank into an adjacent wall.
 *
 * @param {ReturnType<typeof generateMaze>} map Generated maze object.
 * @param {number} count Number of spawns requested.
 * @param {(() => number)|{ nextFloat?: () => number }} [rng] Random source.
 * @returns {Array<{ x: number, y: number, angle: number }>} Selected spawn transforms.
 */
export function pickSpawnPoints(map, count, rng) {
  if (!map || count <= 0) {
    return [];
  }
  const floatFn = toFloatFn(rng);
  const cells = [];
  for (let r = 0; r < map.rows; r++) {
    for (let c = 0; c < map.cols; c++) {
      cells.push({
        r,
        c,
        x: (c + 0.5) * map.cellSize,
        y: (r + 0.5) * map.cellSize,
      });
    }
  }
  if (cells.length === 0) {
    return [];
  }

  const chosen = [];
  const used = new Set();

  const firstIdx = Math.floor(floatFn() * cells.length) % cells.length;
  chosen.push(cells[firstIdx]);
  used.add(firstIdx);

  while (chosen.length < count && used.size < cells.length) {
    let bestIdx = -1;
    let bestMinDistSq = -1;

    for (let i = 0; i < cells.length; i++) {
      if (used.has(i)) continue;
      const cand = cells[i];
      let minDistSq = Infinity;
      for (const s of chosen) {
        const dx = cand.x - s.x;
        const dy = cand.y - s.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < minDistSq) {
          minDistSq = dSq;
        }
      }
      if (minDistSq > bestMinDistSq) {
        bestMinDistSq = minDistSq;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) break;
    used.add(bestIdx);
    chosen.push(cells[bestIdx]);
  }

  // Fallback wrap-around only if caller requests more spawns than total cells.
  while (chosen.length < count) {
    chosen.push(cells[chosen.length % cells.length]);
  }

  const centerX = map.width / 2;
  const centerY = map.height / 2;

  return chosen.map((cell) => {
    const neighbors =
      map.openNeighbors && map.openNeighbors[cell.r] && map.openNeighbors[cell.r][cell.c]
        ? map.openNeighbors[cell.r][cell.c]
        : [];
    const toCenterAngle = Math.atan2(centerY - cell.y, centerX - cell.x);

    let angle = toCenterAngle;
    if (neighbors.length > 0) {
      // Face the open corridor neighbor most aligned with the arena center.
      let bestScore = Infinity;
      for (const nb of neighbors) {
        const nx = (nb.c + 0.5) * map.cellSize;
        const ny = (nb.r + 0.5) * map.cellSize;
        const nbAngle = Math.atan2(ny - cell.y, nx - cell.x);
        let diff = Math.abs(nbAngle - toCenterAngle);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        if (diff < bestScore) {
          bestScore = diff;
          angle = nbAngle;
        }
      }
    }
    return { x: cell.x, y: cell.y, angle };
  });
}
