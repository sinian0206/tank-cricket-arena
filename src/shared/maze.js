/**
 * @fileoverview Deterministic architectural 2D maze generator with straight-corridor bias,
 * dead-end-first smart braiding, true axis-symmetric fortress connectivity, collinear wall
 * merging, and BFS maze-distance farthest-point spawn allocation.
 */

import { createRng } from './prng.js';

export const MAP_STYLES = Object.freeze([
  Object.freeze({
    id: 'classic',
    name: '经典迷宫',
    desc: '直道偏好与死角优先编织的均衡战术迷宫，攻防与折返节奏流畅',
    defaultTheme: 'ivory',
  }),
  Object.freeze({
    id: 'crossfire',
    name: '十字竞技场',
    desc: '中央开阔决战广场配四角折角掩体与四通主道，中远程交火激烈',
    defaultTheme: 'concrete',
  }),
  Object.freeze({
    id: 'fortress',
    name: '对称堡垒',
    desc: '严格四象限轴对称战术要塞，专为公平多阵营团战与强强对决打造',
    defaultTheme: 'sandstone',
  }),
  Object.freeze({
    id: 'pillars',
    name: '矩阵柱阵',
    desc: '错落建筑掩体柱岛与宽阔纵横通廊，适合高速走位与精准弹射',
    defaultTheme: 'drafting',
  }),
  Object.freeze({
    id: 'corridors',
    name: '折光长廊',
    desc: '纵深平行通廊配错峰宽门与防堵挡板，让 3 跳蓄力激光大放异彩',
    defaultTheme: 'obsidian',
  }),
  Object.freeze({
    id: 'open_brawl',
    name: '开阔乱斗',
    desc: '成组 L/T 型低密度战术掩体岛的高机动开阔场地，短兵相接',
    defaultTheme: 'olive',
  }),
]);

export const MAP_THEMES = Object.freeze([
  Object.freeze({ id: 'ivory', name: '包豪斯纸盘' }),
  Object.freeze({ id: 'sandstone', name: '北非沙盘' }),
  Object.freeze({ id: 'olive', name: '参谋地形图' }),
  Object.freeze({ id: 'drafting', name: '普鲁士蓝图' }),
  Object.freeze({ id: 'concrete', name: '水泥演习场' }),
  Object.freeze({ id: 'obsidian', name: '黑曜墨盘' }),
]);

/**
 * Legacy theme ID aliases mapped transparently to the redesigned editorial tabletop themes.
 */
export const LEGACY_MAP_THEME_ALIASES = Object.freeze({
  slate: 'ivory',
  blueprint: 'drafting',
  forest: 'olive',
  monochrome: 'obsidian',
});

const CONCRETE_STYLE_IDS = MAP_STYLES.map((s) => s.id);
const CONCRETE_THEME_IDS = MAP_THEMES.map((t) => t.id);
const STYLE_BY_ID = new Map(MAP_STYLES.map((s) => [s.id, s]));

export const VALID_MAP_STYLES = new Set([...CONCRETE_STYLE_IDS, 'random']);
export const VALID_MAP_THEMES = new Set([
  ...CONCRETE_THEME_IDS,
  ...Object.keys(LEGACY_MAP_THEME_ALIASES),
  'auto',
]);

/**
 * Normalizes a requested map style (`'random'` picks deterministically from concrete styles).
 *
 * @param {string | undefined} requestedStyle
 * @param {{ nextInt?: (min: number, max: number) => number, nextFloat?: () => number } | (() => number)} [rng]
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
 * Transparently migrates legacy theme keys (`slate`, `blueprint`, `forest`, `monochrome`).
 *
 * @param {string | undefined} requestedTheme
 * @param {string} [resolvedStyle='classic']
 * @returns {string}
 */
export function resolveMapTheme(requestedTheme, resolvedStyle = 'classic') {
  const clean = typeof requestedTheme === 'string' ? requestedTheme.trim().toLowerCase() : 'auto';
  const mapped = LEGACY_MAP_THEME_ALIASES[clean] || clean;
  if (mapped !== 'auto' && CONCRETE_THEME_IDS.includes(mapped)) {
    return mapped;
  }
  return STYLE_BY_ID.get(resolvedStyle)?.defaultTheme || 'ivory';
}

function getCellDegree(hWalls, vWalls, rows, cols, r, c) {
  let deg = 0;
  if (r > 0 && !hWalls[r - 1][c]) deg += 1;
  if (r < rows - 1 && !hWalls[r][c]) deg += 1;
  if (c > 0 && !vWalls[r][c - 1]) deg += 1;
  if (c < cols - 1 && !vWalls[r][c]) deg += 1;
  return deg;
}

/**
 * Returns true if opening edge `(type, r, c)` would create a completely wall-free 2x2 open void.
 */
function wouldCreate2x2Void(hWalls, vWalls, rows, cols, type, r, c) {
  const checkSquare = (sr, sc) => {
    if (sr < 0 || sc < 0 || sr >= rows - 1 || sc >= cols - 1) return false;
    const topOpen = !vWalls[sr][sc];
    const botOpen = !vWalls[sr + 1][sc];
    const leftOpen = !hWalls[sr][sc];
    const rightOpen = !hWalls[sr][sc + 1];
    return topOpen && botOpen && leftOpen && rightOpen;
  };

  if (type === 'h') {
    const prev = hWalls[r][c];
    hWalls[r][c] = false;
    const creates = checkSquare(r, c - 1) || checkSquare(r, c);
    hWalls[r][c] = prev;
    return creates;
  }
  const prev = vWalls[r][c];
  vWalls[r][c] = false;
  const creates = checkSquare(r - 1, c) || checkSquare(r, c);
  vWalls[r][c] = prev;
  return creates;
}

/**
 * Returns true if removing `(type, r, c)` would leave an isolated wall vertex floating mid-room
 * with zero attached wall segments on one side (not an outer perimeter corner).
 */
function vertexWallCount(hWalls, vWalls, rows, cols, vr, vc) {
  // Outer perimeter vertices always stay anchored to boundary walls.
  if (vr === 0 || vr === rows || vc === 0 || vc === cols) return 4;
  let count = 0;
  if (vc > 0 && hWalls[vr - 1][vc - 1]) count += 1;
  if (vc < cols && hWalls[vr - 1][vc]) count += 1;
  if (vr > 0 && vWalls[vr - 1][vc - 1]) count += 1;
  if (vr < rows && vWalls[vr][vc - 1]) count += 1;
  return count;
}

/**
 * Computes connected components for `[0..rows-1] x [0..cols-1]`.
 */
function computeComponents(hWalls, vWalls, rows, cols) {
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
  return { comp, compCount };
}

/**
 * Guarantees every cell in `[0..rows-1] x [0..cols-1]` belongs to a single connected component
 * by opening minimal bridge walls between disconnected regions. When `symmetric` is true,
 * opens mirrored bridge quadruplets simultaneously to preserve exact 4-way fortress symmetry.
 */
function ensureFullyConnected(hWalls, vWalls, rows, cols, rng, symmetric = false) {
  const totalCells = rows * cols;
  if (totalCells <= 1) return;

  for (let safety = 0; safety < totalCells; safety += 1) {
    const { comp, compCount } = computeComponents(hWalls, vWalls, rows, cols);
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
      if (symmetric) {
        const mc = cols - 1 - chosen.c;
        const mirrorHr = rows - 2 - chosen.r;
        hWalls[chosen.r][mc] = false;
        if (mirrorHr >= 0 && mirrorHr < rows - 1) {
          hWalls[mirrorHr][chosen.c] = false;
          hWalls[mirrorHr][mc] = false;
        }
      }
    } else {
      vWalls[chosen.r][chosen.c] = false;
      if (symmetric) {
        const mr = rows - 1 - chosen.r;
        const mirrorVc = cols - 2 - chosen.c;
        vWalls[mr][chosen.c] = false;
        if (mirrorVc >= 0 && mirrorVc < cols - 1) {
          vWalls[chosen.r][mirrorVc] = false;
          vWalls[mr][mirrorVc] = false;
        }
      }
    }
  }
}

/**
 * Dead-end-first smart braiding for the classic maze:
 * 1) Prioritize opening walls from dead-end cells (`degree === 1`) into adjacent corridors
 *    while avoiding 2x2 empty blobs when possible.
 * 2) Use any remaining removal budget on interior walls that form clean tactical loops
 *    without creating awkward floating wall stubs or empty voids (unless `braidRatio` is near 1).
 */
function smartBraidMaze(hWalls, vWalls, rows, cols, braidRatio, rng) {
  const closedInternal = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols; c++) {
      if (hWalls[r][c]) closedInternal.push({ type: 'h', r, c });
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols - 1; c++) {
      if (vWalls[r][c]) closedInternal.push({ type: 'v', r, c });
    }
  }

  let remainingRemovals = Math.round(closedInternal.length * braidRatio);
  if (remainingRemovals <= 0) return;

  // Fast path: full open-box arena (`braidRatio === 1`).
  if (remainingRemovals >= closedInternal.length) {
    for (const edge of closedInternal) {
      if (edge.type === 'h') hWalls[edge.r][edge.c] = false;
      else vWalls[edge.r][edge.c] = false;
    }
    return;
  }

  // Phase 1: Eliminate dead-ends first (up to ~72% of removal budget) to keep flow snappy.
  const deadEnds = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (getCellDegree(hWalls, vWalls, rows, cols, r, c) === 1) {
        deadEnds.push({ r, c });
      }
    }
  }

  const shuffledDeadEnds = rng.shuffle(deadEnds);
  const deadEndBudget = Math.min(remainingRemovals, Math.max(1, Math.ceil(remainingRemovals * 0.72)));
  let openedFromDeadEnds = 0;

  for (let i = 0; i < shuffledDeadEnds.length && openedFromDeadEnds < deadEndBudget; i++) {
    const { r, c } = shuffledDeadEnds[i];
    if (getCellDegree(hWalls, vWalls, rows, cols, r, c) !== 1) continue;

    const candidates = [];
    if (r > 0 && hWalls[r - 1][c]) candidates.push({ type: 'h', r: r - 1, c, nr: r - 1, nc: c });
    if (r < rows - 1 && hWalls[r][c]) candidates.push({ type: 'h', r, c, nr: r + 1, nc: c });
    if (c > 0 && vWalls[r][c - 1]) candidates.push({ type: 'v', r, c: c - 1, nr: r, nc: c - 1 });
    if (c < cols - 1 && vWalls[r][c]) candidates.push({ type: 'v', r, c, nr: r, nc: c + 1 });
    if (candidates.length === 0) continue;

    // Prefer opening into another dead-end or corridor without forming a 2x2 void.
    const scored = rng.shuffle(candidates).sort((a, b) => {
      const voidA = wouldCreate2x2Void(hWalls, vWalls, rows, cols, a.type, a.r, a.c) ? 1 : 0;
      const voidB = wouldCreate2x2Void(hWalls, vWalls, rows, cols, b.type, b.r, b.c) ? 1 : 0;
      if (voidA !== voidB) return voidA - voidB;
      const degA = getCellDegree(hWalls, vWalls, rows, cols, a.nr, a.nc);
      const degB = getCellDegree(hWalls, vWalls, rows, cols, b.nr, b.nc);
      return degA - degB;
    });

    const pick = scored[0];
    if (pick.type === 'h') hWalls[pick.r][pick.c] = false;
    else vWalls[pick.r][pick.c] = false;
    openedFromDeadEnds += 1;
    remainingRemovals -= 1;
  }

  if (remainingRemovals <= 0) return;

  // Phase 2: Spend remaining removal budget on clean tactical loops (avoiding 2x2 voids first).
  const stillClosed = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols; c++) {
      if (hWalls[r][c]) stillClosed.push({ type: 'h', r, c });
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols - 1; c++) {
      if (vWalls[r][c]) stillClosed.push({ type: 'v', r, c });
    }
  }

  const shuffledRest = rng.shuffle(stillClosed);
  const fallbackPass = [];
  for (let i = 0; i < shuffledRest.length && remainingRemovals > 0; i++) {
    const edge = shuffledRest[i];
    if (wouldCreate2x2Void(hWalls, vWalls, rows, cols, edge.type, edge.r, edge.c)) {
      fallbackPass.push(edge);
      continue;
    }
    if (edge.type === 'h') hWalls[edge.r][edge.c] = false;
    else vWalls[edge.r][edge.c] = false;
    remainingRemovals -= 1;
  }

  for (let i = 0; i < fallbackPass.length && remainingRemovals > 0; i++) {
    const edge = fallbackPass[i];
    if (edge.type === 'h') hWalls[edge.r][edge.c] = false;
    else vWalls[edge.r][edge.c] = false;
    remainingRemovals -= 1;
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
    // Add 4 symmetric L-shaped tactical cover shields framing the central plaza
    if (r1 - r0 >= 2 && c1 - c0 >= 3) {
      hWalls[r0][c0 + 1] = true;
      hWalls[r0][c1 - 1] = true;
      hWalls[r1 - 1][c0 + 1] = true;
      hWalls[r1 - 1][c1 - 1] = true;
      if (c1 - c0 >= 5 && r1 - r0 >= 3) {
        vWalls[r0 + 1][c0] = true;
        vWalls[r0 + 1][c1 - 1] = true;
        vWalls[r1 - 1][c0] = true;
        vWalls[r1 - 1][c1 - 1] = true;
      }
    }
    ensureFullyConnected(hWalls, vWalls, rows, cols, rng, false);
    return;
  }

  if (style === 'fortress') {
    // True 4-quadrant axis-symmetric bastion cover with guaranteed symmetric connectivity.
    for (let r = 0; r < rows - 1; r += 1) hWalls[r].fill(false);
    for (let r = 0; r < rows; r += 1) vWalls[r].fill(false);

    const halfR = Math.ceil(rows / 2);
    const halfC = Math.ceil(cols / 2);
    for (let r = 0; r < halfR; r += 1) {
      for (let c = 0; c < halfC; c += 1) {
        const mr = rows - 1 - r;
        const mc = cols - 1 - c;
        const roll = rng.nextFloat();
        if (r < rows - 1 && roll < 0.32) {
          hWalls[r][c] = true;
          hWalls[r][mc] = true;
          const mirrorHr = rows - 2 - r;
          if (mirrorHr >= 0 && mirrorHr < rows - 1) {
            hWalls[mirrorHr][c] = true;
            hWalls[mirrorHr][mc] = true;
          }
        } else if (c < cols - 1 && roll >= 0.32 && roll < 0.64) {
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
    // Keep clean central symmetric crossroads open
    const midR = Math.floor(rows / 2);
    const midC = Math.floor(cols / 2);
    if (midC > 0 && midC < cols - 1) {
      vWalls[midR][midC - 1] = false;
      vWalls[midR][midC] = false;
      if (rows % 2 === 0 && midR > 0) {
        vWalls[midR - 1][midC - 1] = false;
        vWalls[midR - 1][midC] = false;
      }
    }
    if (midR > 0 && midR < rows - 1) {
      hWalls[midR - 1][midC] = false;
      hWalls[midR][midC] = false;
      if (cols % 2 === 0 && midC > 0) {
        hWalls[midR - 1][midC - 1] = false;
        hWalls[midR][midC - 1] = false;
      }
    }
    // Repair any disconnected pockets symmetrically so 4-way symmetry stays 100% intact.
    ensureFullyConnected(hWalls, vWalls, rows, cols, rng, true);
    ensureFullyConnected(hWalls, vWalls, rows, cols, rng, false);
    return;
  }

  if (style === 'pillars') {
    for (let r = 0; r < rows - 1; r += 1) hWalls[r].fill(false);
    for (let r = 0; r < rows; r += 1) vWalls[r].fill(false);

    // Architectural rhythmic cover islands (clean L-brackets and crisp baffles on 2x2 cadence)
    for (let r = 0; r < rows - 1; r += 2) {
      for (let c = 0; c < cols - 1; c += 2) {
        const pattern = rng.nextInt(0, 3);
        if (pattern === 0) {
          hWalls[r][c] = true;
          vWalls[r][c] = true;
        } else if (pattern === 1) {
          hWalls[r][c + 1] = true;
          vWalls[r][c] = true;
        } else if (pattern === 2) {
          hWalls[r][c] = true;
          if (r + 1 < rows) vWalls[r + 1][c] = true;
        } else {
          hWalls[r][c + 1] = true;
          if (r + 1 < rows) vWalls[r + 1][c] = true;
        }
      }
    }
    ensureFullyConnected(hWalls, vWalls, rows, cols, rng, false);
    return;
  }

  if (style === 'corridors') {
    for (let r = 0; r < rows - 1; r += 1) hWalls[r].fill(false);
    for (let r = 0; r < rows; r += 1) vWalls[r].fill(false);

    // Parallel tactical galleries with staggered breach gates (avoiding aligned stacked gates)
    const gatesByRow = [];
    let prevGates = new Set();
    for (let r = 0; r < rows - 1; r += 1) {
      const gateCount = Math.max(2, Math.floor(cols / 3));
      const gates = new Set();
      for (let g = 0; g < gateCount; g += 1) {
        const base = Math.floor(((g + 0.5) * cols) / gateCount);
        let chosenCol = Math.max(0, Math.min(cols - 1, base + rng.nextInt(-1, 1)));
        if (prevGates.has(chosenCol)) {
          const alt = chosenCol + 1 < cols ? chosenCol + 1 : Math.max(0, chosenCol - 1);
          chosenCol = alt;
        }
        gates.add(chosenCol);
      }
      gatesByRow.push(gates);
      prevGates = gates;
      for (let c = 0; c < cols; c += 1) {
        hWalls[r][c] = !gates.has(c);
      }
    }

    // Place vertical ricochet baffles strictly away from adjacent gate columns so passages never choke
    for (let r = 0; r < rows; r += 1) {
      const aboveGates = r > 0 ? gatesByRow[r - 1] : null;
      const belowGates = r < rows - 1 ? gatesByRow[r] : null;
      for (let c = 1; c < cols - 2; c += 3) {
        const blocksGate =
          (aboveGates && (aboveGates.has(c) || aboveGates.has(c + 1))) ||
          (belowGates && (belowGates.has(c) || belowGates.has(c + 1)));
        if (!blocksGate && rng.nextFloat() < 0.52) {
          vWalls[r][c] = true;
        }
      }
    }
    ensureFullyConnected(hWalls, vWalls, rows, cols, rng, false);
    return;
  }

  if (style === 'open_brawl') {
    for (let r = 0; r < rows - 1; r += 1) hWalls[r].fill(false);
    for (let r = 0; r < rows; r += 1) vWalls[r].fill(false);

    // Structured modular L/I tactical cover islands spaced cleanly across the arena (no noisy confetti)
    const anchors = [];
    for (let r = 0; r < rows - 1; r += 2) {
      for (let c = 0; c < cols - 1; c += 2) {
        anchors.push({ r, c });
      }
    }
    const shuffledAnchors = rng.shuffle(anchors);
    const islandCount = Math.max(2, Math.round(anchors.length * 0.48));
    for (let i = 0; i < Math.min(islandCount, shuffledAnchors.length); i += 1) {
      const { r, c } = shuffledAnchors[i];
      const kind = rng.nextInt(0, 3);
      if (kind === 0) {
        hWalls[r][c] = true;
        vWalls[r][c] = true;
      } else if (kind === 1) {
        hWalls[r][c] = true;
        if (c + 1 < cols && rng.nextFloat() < 0.45) {
          hWalls[r][c + 1] = true;
        }
      } else if (kind === 2) {
        vWalls[r][c] = true;
        if (r + 1 < rows && rng.nextFloat() < 0.45) {
          vWalls[r + 1][c] = true;
        }
      } else {
        hWalls[r][c + 1] = true;
        vWalls[r + 1 < rows ? r + 1 : r][c] = true;
      }
    }
    ensureFullyConnected(hWalls, vWalls, rows, cols, rng, false);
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
 * Generates a 100%-connected grid maze with straight-corridor bias, dead-end-first smart braiding,
 * collinear internal wall merging, and intact outer perimeter walls.
 *
 * Invariant: All cells are reachable from (0, 0) via `openNeighbors`, and outer boundary segments
 * (`boundary: true`) always enclose `[0, width] x [0, height]` with zero gaps.
 *
 * @param {object} [options] Maze parameters.
 * @param {number} [options.cols=9] Number of horizontal cells (>= 2).
 * @param {number} [options.rows=7] Number of vertical cells (>= 2).
 * @param {number} [options.cellSize=80] Width/height of each square cell in world pixels.
 * @param {number} [options.braidRatio=0.22] Fraction of post-tree internal walls removed to form loops.
 * @param {number|string} [options.seed=1] Deterministic PRNG seed.
 * @param {string} [options.style='classic'] Tactical 2D map style ID or `'random'`.
 * @param {string} [options.theme='auto'] Tactical 2D color theme ID or `'auto'`.
 * @returns {{
 *   cols: number,
 *   rows: number,
 *   cellSize: number,
 *   width: number,
 *   height: number,
 *   style: string,
 *   theme: string,
 *   walls: Array<{ id: string, x1: number, y1: number, x2: number, y2: number, boundary: boolean }>,
 *   openNeighbors: Array<Array<Array<{ r: number, c: number }>>>
 * }} Maze geometry and cell adjacency graph.
 */
export function generateMaze({
  cols = 9,
  rows = 7,
  cellSize = 80,
  braidRatio = 0.22,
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
  const stack = [{ r: startR, c: startC, prevDr: 0, prevDc: 0 }];
  visited[startR][startC] = true;

  // Momentum-biased iterative randomized DFS creates readable straightaways + crisp 90° turns.
  const STRAIGHT_BIAS = 0.56;
  while (stack.length > 0) {
    const cur = stack[stack.length - 1];
    const unvisited = [];
    let straightOpt = null;
    for (const d of DIRS) {
      const nr = cur.r + d.dr;
      const nc = cur.c + d.dc;
      if (nr >= 0 && nr < safeRows && nc >= 0 && nc < safeCols && !visited[nr][nc]) {
        const opt = { nr, nc, dr: d.dr, dc: d.dc };
        unvisited.push(opt);
        if (d.dr === cur.prevDr && d.dc === cur.prevDc) {
          straightOpt = opt;
        }
      }
    }
    if (unvisited.length === 0) {
      stack.pop();
      continue;
    }

    const chosen =
      straightOpt && unvisited.length > 1 && rng.nextFloat() < STRAIGHT_BIAS
        ? straightOpt
        : rng.pick(unvisited);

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
    stack.push({ r: chosen.nr, c: chosen.nc, prevDr: chosen.dr, prevDc: chosen.dc });
  }

  // Smart dead-end-first braiding keeps loops rich without generating messy 2x2 holes.
  smartBraidMaze(hWalls, vWalls, safeRows, safeCols, safeBraid, rng);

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

  // Merge collinear internal horizontal & vertical runs into continuous segments:
  // eliminates mid-wall endpoint seams for bullet physics & halves raycast checks.
  let wallIdx = 0;
  for (let r = 0; r < safeRows - 1; r++) {
    const y = (r + 1) * safeCellSize;
    let c = 0;
    while (c < safeCols) {
      if (!hWalls[r][c]) {
        c += 1;
        continue;
      }
      const startC = c;
      while (c < safeCols && hWalls[r][c]) {
        c += 1;
      }
      walls.push({
        id: `w-${wallIdx++}`,
        x1: startC * safeCellSize,
        y1: y,
        x2: c * safeCellSize,
        y2: y,
        boundary: false,
      });
    }
  }
  for (let c = 0; c < safeCols - 1; c++) {
    const x = (c + 1) * safeCellSize;
    let r = 0;
    while (r < safeRows) {
      if (!vWalls[r][c]) {
        r += 1;
        continue;
      }
      const startR = r;
      while (r < safeRows && vWalls[r][c]) {
        r += 1;
      }
      walls.push({
        id: `w-${wallIdx++}`,
        x1: x,
        y1: startR * safeCellSize,
        x2: x,
        y2: r * safeCellSize,
        boundary: false,
      });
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
 * Checks whether two cells in the same row or column have an unobstructed straight corridor
 * between them (0-bounce immediate spawn-kill line of sight).
 */
function hasStraightCorridorSight(cellA, cellB, openNeighbors) {
  if (!openNeighbors) return false;
  if (cellA.r === cellB.r) {
    const r = cellA.r;
    const step = cellB.c > cellA.c ? 1 : -1;
    for (let c = cellA.c; c !== cellB.c; c += step) {
      const nbs = openNeighbors[r]?.[c];
      if (!nbs || !nbs.some((nb) => nb.r === r && nb.c === c + step)) {
        return false;
      }
    }
    return true;
  }
  if (cellA.c === cellB.c) {
    const c = cellA.c;
    const step = cellB.r > cellA.r ? 1 : -1;
    for (let r = cellA.r; r !== cellB.r; r += step) {
      const nbs = openNeighbors[r]?.[c];
      if (!nbs || !nbs.some((nb) => nb.r === r + step && nb.c === c)) {
        return false;
      }
    }
    return true;
  }
  return false;
}

/**
 * Computes BFS shortest-path distances (in cells) from a source cell to all grid cells.
 */
function computeBfsDistances(startR, startC, rows, cols, openNeighbors) {
  const dist = new Int32Array(rows * cols);
  dist.fill(-1);
  if (!openNeighbors) return dist;

  const startIdx = startR * cols + startC;
  dist[startIdx] = 0;
  const queue = new Int32Array(rows * cols);
  let head = 0;
  let tail = 0;
  queue[tail++] = startIdx;

  while (head < tail) {
    const idx = queue[head++];
    const r = Math.floor(idx / cols);
    const c = idx - r * cols;
    const dNext = dist[idx] + 1;
    const nbs = openNeighbors[r]?.[c];
    if (!nbs) continue;
    for (let i = 0; i < nbs.length; i += 1) {
      const nb = nbs[i];
      const nIdx = nb.r * cols + nb.c;
      if (dist[nIdx] === -1) {
        dist[nIdx] = dNext;
        queue[tail++] = nIdx;
      }
    }
  }
  return dist;
}

/**
 * Selects well-separated spawn points on cell centers using BFS maze-graph farthest-point
 * sampling, prioritizing non-dead-end cells (`degree >= 2`) and avoiding direct tick-0
 * corridor sightlines between opponents. Initial facing angles align toward an open corridor.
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
  const rows = map.rows;
  const cols = map.cols;
  const cells = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const degree = map.openNeighbors?.[r]?.[c]?.length ?? 0;
      cells.push({
        idx: r * cols + c,
        r,
        c,
        degree,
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
  const minBfsDist = new Int32Array(cells.length);
  minBfsDist.fill(1e9);

  // Pick first spawn preferring a non-dead-end cell (`degree >= 2`).
  const nonDeadEnds = cells.filter((c) => c.degree >= 2);
  const firstPool = nonDeadEnds.length > 0 ? nonDeadEnds : cells;
  const firstCell = firstPool[Math.floor(floatFn() * firstPool.length) % firstPool.length];
  chosen.push(firstCell);
  used.add(firstCell.idx);

  const updateMinBfs = (srcCell) => {
    const dists = computeBfsDistances(srcCell.r, srcCell.c, rows, cols, map.openNeighbors);
    for (let i = 0; i < cells.length; i += 1) {
      const d = dists[i];
      if (d >= 0 && d < minBfsDist[i]) {
        minBfsDist[i] = d;
      }
    }
  };
  updateMinBfs(firstCell);

  while (chosen.length < count && used.size < cells.length) {
    let bestCell = null;
    let bestScore = -Infinity;

    for (let i = 0; i < cells.length; i++) {
      const cand = cells[i];
      if (used.has(cand.idx)) continue;

      let minEuclidSq = Infinity;
      let directSightCount = 0;
      for (let j = 0; j < chosen.length; j += 1) {
        const s = chosen[j];
        const dx = cand.x - s.x;
        const dy = cand.y - s.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < minEuclidSq) minEuclidSq = dSq;
        if (hasStraightCorridorSight(cand, s, map.openNeighbors)) {
          directSightCount += 1;
        }
      }

      const bfsSteps = minBfsDist[cand.idx] < 1e8 ? minBfsDist[cand.idx] : 0;
      const euclidCells = Math.sqrt(minEuclidSq) / Math.max(1, map.cellSize);
      const nonDeadEndBonus = cand.degree >= 2 ? 0.65 : 0;
      const sightPenalty = directSightCount * 1.65;

      // Primary objective: true maze-graph travel distance; secondary: spatial spread, openness, no instant LOS.
      const score = bfsSteps * 2.2 + euclidCells * 0.55 + nonDeadEndBonus - sightPenalty;
      if (score > bestScore) {
        bestScore = score;
        bestCell = cand;
      }
    }

    if (!bestCell) break;
    used.add(bestCell.idx);
    chosen.push(bestCell);
    updateMinBfs(bestCell);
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
      let bestDiff = Infinity;
      for (const nb of neighbors) {
        const nx = (nb.c + 0.5) * map.cellSize;
        const ny = (nb.r + 0.5) * map.cellSize;
        const nbAngle = Math.atan2(ny - cell.y, nx - cell.x);
        let diff = Math.abs(nbAngle - toCenterAngle);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        if (diff < bestDiff) {
          bestDiff = diff;
          angle = nbAngle;
        }
      }
    }
    return { x: cell.x, y: cell.y, angle };
  });
}
