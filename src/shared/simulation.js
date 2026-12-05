/**
 * @fileoverview Deterministic 60Hz bout physics engine, power-up crates, sudden death hazard,
 * bullet-time detection, and post-bout award computation.
 */

import { createRng } from './prng.js';
import {
  resolveChassisStyle,
  resolveTreadStyle,
  normalizeOptionalHexColor,
} from './factions.js';
import { generateMaze, pickSpawnPoints } from './maze.js';
import { createArenaUtils } from './geometry-utils.js';

const ARENA_UTILS = createArenaUtils();

/**
 * Default bout configuration constants shared between Node host and browser sparring worker.
 */
export const DEFAULT_SIM_CONFIG = {
  tps: 60,
  botDecisionInterval: 2,
  roundSeconds: 75,
  warmupSeconds: 1.2,
  aftermathTicks: 45,
  tankRadius: 13,
  tankSpeed: 135,
  reverseSpeed: 95,
  turnSpeed: 3.8,
  turretTurnSpeed: 5.4,
  maxAmmo: 5,
  fireCooldownTicks: 16,
  bulletSpeed: 235,
  bulletRadius: 3.5,
  maxBounces: 6,
  bulletLifetimeTicks: 600,
  selfHitGraceTicks: 8,
  powerupIntervalTicks: 270,
  maxPowerupsOnField: 3,
  suddenDeathSeconds: 24,
  mazeScale: 'standard',
};

export const CRATE_KINDS = Object.freeze([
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
const LASER_SPEED_MULTIPLIER = 2.1;
const LASER_BOUNCES = 3;
const LASER_CHARGE_TICKS = 10;
const LASER_COOLDOWN_TICKS = 30;
const LASER_MAX_RANGE = null;
const LASER_CAST_MAX_DIST = 1e7;
const LASER_HIT_RADIUS = 2.0;
const LASER_BEAM_TTL_TICKS = 28;
const SCATTER_SPREAD_RAD = 0.18;
const OVERDRIVE_TICKS = 300;
const OVERDRIVE_SPEED_MULTIPLIER = 1.45;
const OVERDRIVE_TURN_MULTIPLIER = 1.35;
const OVERDRIVE_COOLDOWN_MULTIPLIER = 0.6;
const OVERDRIVE_MIN_COOLDOWN_TICKS = 6;
const HOMING_SPEED_MULTIPLIER = 0.88;
const HOMING_TURN_RATE = 2.35;
const HOMING_RADIUS = 4.5;
const EMP_RADIUS = 165;
const EMP_JAM_TICKS = 45;
const EMP_PULSE_TTL_TICKS = 22;
const AMMO_BOOST_TICKS = 300;
const AMMO_CAP_BOOST_TICKS = 600;
const AMMO_CAP_BONUS = 2;
const TACTICAL_ITEM_TICKS = 600;
const CLOAK_TICKS = 270;
const CLOAK_REVEAL_RADIUS = 115;
const SHOCKWAVE_RADIUS = 155;
const SHOCKWAVE_PUSH_SPEED = 42;
const BREACHER_SPEED = 440;
const BREACHER_RADIUS = 5.5;
const BREACHER_MAX_BOUNCES = 2;
const BREACHER_BLAST_RADIUS = 46;

function clamp(v, min, max) {
  if (v < min) return min;
  if (v > max) return max;
  return v;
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

function intersectRaySegment(ox, oy, dx, dy, wall) {
  const sx = wall.x2 - wall.x1;
  const sy = wall.y2 - wall.y1;
  const denom = dx * sy - dy * sx;
  if (Math.abs(denom) < 1e-9) return null;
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
    return { t, x: ox + t * dx, y: oy + t * dy, nx, ny };
  }
  return null;
}

/**
 * Computes widescreen maze grid dimensions scaled to combatant count and host scale preset.
 * Keeps cell sizes at least 60px so radius-13 tanks retain comfortable maneuvering corridors.
 *
 * @param {number} combatantCount Number of combatants in the bout (1..12).
 * @param {'compact'|'standard'|'spacious'|'colossal'} [mazeScale='standard'] Arena scale preset.
 * @returns {{ cols: number, rows: number, cellSize: number }} Grid dimensions.
 */
export function computeAdaptiveMazeDims(combatantCount, mazeScale = 'standard') {
  const n = Math.max(2, Math.floor(Number(combatantCount) || 2));
  const scale =
    mazeScale === 'compact' || mazeScale === 'spacious' || mazeScale === 'colossal'
      ? mazeScale
      : 'standard';

  const tables = {
    compact: [
      { max: 2, cols: 8, rows: 5, cellSize: 76 },
      { max: 4, cols: 10, rows: 6, cellSize: 74 },
      { max: 6, cols: 11, rows: 7, cellSize: 72 },
      { max: 8, cols: 13, rows: 8, cellSize: 68 },
      { max: Infinity, cols: 15, rows: 9, cellSize: 64 },
    ],
    standard: [
      { max: 2, cols: 12, rows: 7, cellSize: 74 },
      { max: 4, cols: 14, rows: 8, cellSize: 72 },
      { max: 6, cols: 16, rows: 9, cellSize: 70 },
      { max: 8, cols: 18, rows: 10, cellSize: 68 },
      { max: Infinity, cols: 20, rows: 11, cellSize: 66 },
    ],
    spacious: [
      { max: 2, cols: 15, rows: 9, cellSize: 72 },
      { max: 4, cols: 18, rows: 10, cellSize: 70 },
      { max: 6, cols: 20, rows: 11, cellSize: 68 },
      { max: 8, cols: 22, rows: 12, cellSize: 66 },
      { max: Infinity, cols: 24, rows: 13, cellSize: 64 },
    ],
    colossal: [
      { max: 2, cols: 18, rows: 10, cellSize: 68 },
      { max: 4, cols: 22, rows: 12, cellSize: 66 },
      { max: 6, cols: 24, rows: 14, cellSize: 64 },
      { max: 8, cols: 26, rows: 15, cellSize: 62 },
      { max: Infinity, cols: 28, rows: 16, cellSize: 60 },
    ],
  };

  const rows = tables[scale];
  for (let i = 0; i < rows.length; i++) {
    if (n <= rows[i].max) {
      return { cols: rows[i].cols, rows: rows[i].rows, cellSize: rows[i].cellSize };
    }
  }
  return { cols: 14, rows: 8, cellSize: 72 };
}

/**
 * Sanitizes untrusted bot output from VM/Web Worker execution into bounded control primitives.
 *
 * @param {unknown} raw Untrusted return object from `onTick`.
 * @returns {{
 *   throttle: number,
 *   turn: number,
 *   shoot: boolean,
 *   taunt: string,
 *   debugDraw: Array<
 *     | { type: 'line', x1: number, y1: number, x2: number, y2: number, color?: string }
 *     | { type: 'circle', x: number, y: number, r: number, color?: string }
 *   >
 * }} Sanitized tank control action.
 */
export function sanitizeTankAction(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      throttle: 0,
      turn: 0,
      turretTurn: null,
      aimAngle: null,
      shoot: false,
      useItem: false,
      taunt: '',
      debugDraw: [],
    };
  }

  const throttle = Number.isFinite(raw.throttle) ? clamp(raw.throttle, -1, 1) : 0;
  const turn = Number.isFinite(raw.turn) ? clamp(raw.turn, -1, 1) : 0;
  const turretTurn =
    raw.turretTurn !== undefined && raw.turretTurn !== null && Number.isFinite(Number(raw.turretTurn))
      ? clamp(Number(raw.turretTurn), -1, 1)
      : null;
  const rawAim = raw.aimAngle !== undefined ? raw.aimAngle : raw.turretAngle;
  const aimAngle =
    rawAim !== undefined && rawAim !== null && Number.isFinite(Number(rawAim))
      ? ARENA_UTILS.normalizeAngle(Number(rawAim))
      : null;
  const shoot = Boolean(raw.shoot);
  const useItem = Boolean(raw.useItem);
  const taunt =
    typeof raw.taunt === 'string'
      ? raw.taunt.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 14)
      : '';

  const debugDraw = [];
  if (Array.isArray(raw.debugDraw)) {
    for (let i = 0; i < raw.debugDraw.length && debugDraw.length < 6; i++) {
      const p = raw.debugDraw[i];
      if (!p || typeof p !== 'object') continue;
      const color = typeof p.color === 'string' ? p.color.slice(0, 32) : undefined;
      if (
        p.type === 'line' &&
        Number.isFinite(p.x1) &&
        Number.isFinite(p.y1) &&
        Number.isFinite(p.x2) &&
        Number.isFinite(p.y2)
      ) {
        const entry = { type: 'line', x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2 };
        if (color) entry.color = color;
        debugDraw.push(entry);
      } else if (
        p.type === 'circle' &&
        Number.isFinite(p.x) &&
        Number.isFinite(p.y) &&
        Number.isFinite(Number.isFinite(p.r) ? p.r : p.radius)
      ) {
        const rawR = Number.isFinite(p.r) ? p.r : p.radius;
        if (rawR > 0) {
          const entry = { type: 'circle', x: p.x, y: p.y, r: clamp(rawR, 1, 600) };
          if (color) entry.color = color;
          debugDraw.push(entry);
        }
      }
    }
  }

  return { throttle, turn, turretTurn, aimAngle, shoot, useItem, taunt, debugDraw };
}

function mergeConfig(userConfig) {
  const merged = { ...DEFAULT_SIM_CONFIG, ...(userConfig || {}) };
  merged.tps = Math.max(15, Number(merged.tps) || 60);
  merged.botDecisionInterval = Math.max(1, Math.floor(Number(merged.botDecisionInterval) || 2));
  merged.roundSeconds = Math.max(1, Number(merged.roundSeconds) || 75);
  merged.warmupSeconds = Math.max(0, Number(merged.warmupSeconds) || 0);
  merged.aftermathTicks = Math.max(0, Math.floor(Number(merged.aftermathTicks) || 0));
  merged.tankRadius = Math.max(6, Number(merged.tankRadius) || 13);
  merged.tankSpeed = Math.max(10, Number(merged.tankSpeed) || 135);
  merged.reverseSpeed = Math.max(10, Number(merged.reverseSpeed) || 95);
  merged.turnSpeed = Math.max(0.5, Number(merged.turnSpeed) || 3.8);
  merged.turretTurnSpeed = Math.max(0.5, Number(merged.turretTurnSpeed) || 5.4);
  merged.maxAmmo = clamp(Math.floor(Number(merged.maxAmmo) || 5), 1, 15);
  merged.fireCooldownTicks = Math.max(1, Math.floor(Number(merged.fireCooldownTicks) || 16));
  merged.bulletSpeed = Math.max(20, Number(merged.bulletSpeed) || 235);
  merged.bulletRadius = Math.max(1, Number(merged.bulletRadius) || 3.5);
  merged.maxBounces = clamp(
    Math.floor(
      merged.maxBounces !== undefined &&
        merged.maxBounces !== null &&
        Number.isFinite(Number(merged.maxBounces))
        ? Number(merged.maxBounces)
        : 6
    ),
    0,
    20
  );
  merged.bulletLifetimeTicks = Math.max(10, Math.floor(Number(merged.bulletLifetimeTicks) || 600));
  merged.selfHitGraceTicks = Math.max(
    0,
    Math.floor(
      merged.selfHitGraceTicks !== undefined &&
        merged.selfHitGraceTicks !== null &&
        Number.isFinite(Number(merged.selfHitGraceTicks))
        ? Number(merged.selfHitGraceTicks)
        : 8
    )
  );
  merged.powerupIntervalTicks = Math.max(10, Math.floor(Number(merged.powerupIntervalTicks) || 270));
  merged.maxPowerupsOnField = clamp(Math.floor(Number(merged.maxPowerupsOnField) ?? 3), 0, 10);
  merged.suddenDeathSeconds = Math.max(0, Number(merged.suddenDeathSeconds) || 0);
  return merged;
}

/**
 * Builds the frozen public rule-set exposed on `state.rules` for Bot API v2.
 *
 * @param {Partial<typeof DEFAULT_SIM_CONFIG>} [cfg] Simulation configuration overrides.
 * @returns {Readonly<{
 *   apiVersion: number,
 *   tps: number,
 *   decisionIntervalTicks: number,
 *   tankRadius: number,
 *   tankSpeed: number,
 *   reverseSpeed: number,
 *   turnSpeed: number,
 *   maxAmmo: number,
 *   fireCooldownTicks: number,
 *   bulletSpeed: number,
 *   bulletRadius: number,
 *   maxBounces: number,
 *   bulletLifetimeTicks: number,
 *   selfHitGraceTicks: number,
 *   laserSpeedMultiplier: number,
 *   laserBounces: number,
 *   laserChargeTicks: number,
 *   laserCooldownTicks: number,
 *   laserMaxRange: number | null,
 *   laserHitRadius: number,
 *   scatterSpreadRad: number,
 *   overdriveTicks: number,
 *   overdriveSpeedMultiplier: number,
 *   empRadius: number,
 *   homingTurnRate: number,
 *   warmupTicks: number,
 *   totalTicks: number,
 *   suddenDeathStartTick: number,
 *   mazeScale: string
 * }>} Frozen public rule constants.
 */
export function buildPublicRules(cfg = DEFAULT_SIM_CONFIG) {
  const merged = mergeConfig(cfg);
  const warmupTicks = Math.round(merged.warmupSeconds * merged.tps);
  const combatTicks = Math.round(merged.roundSeconds * merged.tps);
  const totalTicks = warmupTicks + combatTicks;
  const suddenDeathTicks = Math.round(merged.suddenDeathSeconds * merged.tps);
  const suddenDeathStartTick =
    suddenDeathTicks > 0 ? Math.max(warmupTicks, totalTicks - suddenDeathTicks) : totalTicks + 1;
  const mazeScale =
    merged.mazeScale === 'compact' ||
    merged.mazeScale === 'spacious' ||
    merged.mazeScale === 'colossal'
      ? merged.mazeScale
      : 'standard';

  return Object.freeze({
    apiVersion: 2,
    tps: merged.tps,
    decisionIntervalTicks: merged.botDecisionInterval,
    tankRadius: merged.tankRadius,
    tankSpeed: merged.tankSpeed,
    reverseSpeed: merged.reverseSpeed,
    turnSpeed: merged.turnSpeed,
    turretTurnSpeed: merged.turretTurnSpeed,
    maxAmmo: merged.maxAmmo,
    fireCooldownTicks: merged.fireCooldownTicks,
    bulletSpeed: merged.bulletSpeed,
    bulletRadius: merged.bulletRadius,
    maxBounces: merged.maxBounces,
    bulletLifetimeTicks: merged.bulletLifetimeTicks,
    selfHitGraceTicks: merged.selfHitGraceTicks,
    laserSpeedMultiplier: LASER_SPEED_MULTIPLIER,
    laserBounces: LASER_BOUNCES,
    laserChargeTicks: LASER_CHARGE_TICKS,
    laserCooldownTicks: LASER_COOLDOWN_TICKS,
    laserMaxRange: LASER_MAX_RANGE,
    laserHitRadius: LASER_HIT_RADIUS,
    scatterSpreadRad: SCATTER_SPREAD_RAD,
    overdriveTicks: OVERDRIVE_TICKS,
    overdriveSpeedMultiplier: OVERDRIVE_SPEED_MULTIPLIER,
    empRadius: EMP_RADIUS,
    homingTurnRate: HOMING_TURN_RATE,
    ammoBoostTicks: AMMO_BOOST_TICKS,
    ammoCapBoostTicks: AMMO_CAP_BOOST_TICKS,
    ammoCapBonus: AMMO_CAP_BONUS,
    tacticalItemTicks: TACTICAL_ITEM_TICKS,
    cloakTicks: CLOAK_TICKS,
    cloakRevealRadius: CLOAK_REVEAL_RADIUS,
    shockwaveRadius: SHOCKWAVE_RADIUS,
    breacherSpeed: BREACHER_SPEED,
    breacherBounces: BREACHER_MAX_BOUNCES,
    breacherBlastRadius: BREACHER_BLAST_RADIUS,
    warmupTicks,
    totalTicks,
    suddenDeathStartTick,
    mazeScale,
  });
}

/**
 * Creates a stateful deterministic bout simulation instance.
 *
 * @param {Partial<typeof DEFAULT_SIM_CONFIG>} config Simulation parameters.
 * @param {Array<{ id: string, name: string, color?: string, accentColor?: string, introTaunt?: string, killTaunt?: string }>} combatants Participating combatants.
 * @param {number|string} [seed=1] Deterministic PRNG seed controlling maze, spawns, and crates.
 * @returns {{
 *   shouldRequestBotDecisions: () => boolean,
 *   getPublicStateForBot: (botId: string, options?: { includeMap?: boolean }) => object,
 *   step: (actionsByBotId?: Record<string, object>) => { tick: number, events: Array<object>, bulletTimeActive: boolean, bulletTimeFocus: object | null, finished: boolean },
 *   markBotOverheated: (botId: string) => void,
 *   getSnapshot: (options?: { includeMap?: boolean }) => object,
 *   getMap: () => object,
 *   isFinished: () => boolean,
 *   getResult: () => object
 * }} Simulation controller.
 */
export function createBoutSimulation(config, combatants, seed = 1) {
  const cfg = mergeConfig(config);
  const numericSeed =
    typeof seed === 'number' && Number.isFinite(seed) ? Math.floor(seed) : 1;
  const rng = createRng(seed);
  const roster = Array.isArray(combatants) ? combatants : [];

  const adaptive = computeAdaptiveMazeDims(roster.length, cfg.mazeScale);
  const cols = Number.isFinite(config?.cols) ? Math.max(2, Math.floor(config.cols)) : adaptive.cols;
  const rows = Number.isFinite(config?.rows) ? Math.max(2, Math.floor(config.rows)) : adaptive.rows;
  const cellSize = Number.isFinite(config?.cellSize)
    ? Math.max(24, Number(config.cellSize))
    : adaptive.cellSize;
  const braidRatio = Number.isFinite(config?.braidRatio) ? config.braidRatio : 0.18;
  const mapStyle = typeof config?.mapStyle === 'string' ? config.mapStyle : 'classic';
  const mapTheme = typeof config?.mapTheme === 'string' ? config.mapTheme : 'auto';

  const map = generateMaze({
    cols,
    rows,
    cellSize,
    braidRatio,
    seed,
    style: mapStyle,
    theme: mapTheme,
  });
  const frozenWalls = Object.freeze(map.walls.map((w) => Object.freeze({ ...w })));
  const frozenOpenNeighbors = Object.freeze(
    map.openNeighbors.map((row) =>
      Object.freeze(row.map((cell) => Object.freeze(cell.map((nb) => Object.freeze({ ...nb })))))
    )
  );
  const publicMapView = Object.freeze({
    cols: map.cols,
    rows: map.rows,
    cellSize: map.cellSize,
    width: map.width,
    height: map.height,
    tps: cfg.tps,
    walls: frozenWalls,
    openNeighbors: frozenOpenNeighbors,
  });
  const snapshotMapView = Object.freeze({
    cols: map.cols,
    rows: map.rows,
    cellSize: map.cellSize,
    width: map.width,
    height: map.height,
    style: map.style,
    theme: map.theme,
    walls: frozenWalls,
  });

  // Pre-build wall AABBs and axis-sorted wall partitions once per bout for zero-GC fast raycasts.
  const wallBounds = [];
  const hWalls = [];
  const vWalls = [];
  const otherWalls = [];
  for (let i = 0; i < map.walls.length; i++) {
    const w = map.walls[i];
    const sx = w.x2 - w.x1;
    const sy = w.y2 - w.y1;
    const lenSq = sx * sx + sy * sy;
    const len = Math.sqrt(lenSq);
    wallBounds.push({
      x1: w.x1,
      y1: w.y1,
      x2: w.x2,
      y2: w.y2,
      minX: w.x1 < w.x2 ? w.x1 : w.x2,
      maxX: w.x1 > w.x2 ? w.x1 : w.x2,
      minY: w.y1 < w.y2 ? w.y1 : w.y2,
      maxY: w.y1 > w.y2 ? w.y1 : w.y2,
      sx,
      sy,
      lenSq,
    });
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
    } else {
      otherWalls.push(w);
    }
  }
  hWalls.sort((a, b) => a.y - b.y);
  vWalls.sort((a, b) => a.x - b.x);

  const spawns = pickSpawnPoints(map, roster.length, rng);

  const warmupTicks = Math.round(cfg.warmupSeconds * cfg.tps);
  const combatTicks = Math.round(cfg.roundSeconds * cfg.tps);
  const totalTicks = warmupTicks + combatTicks;
  const suddenDeathTicks = Math.round(cfg.suddenDeathSeconds * cfg.tps);
  const suddenDeathStartTick =
    suddenDeathTicks > 0 ? Math.max(warmupTicks, totalTicks - suddenDeathTicks) : totalTicks + 1;

  const publicRules = buildPublicRules(cfg);
  const scoresDelta = {};
  const statsByBot = {};
  const killFeed = [];
  const publicEventLog = [];
  const MAX_PUBLIC_EVENT_LOG = 128;
  const decisionTicksByBot = new Map();

  function recordPublicEvent(ev) {
    publicEventLog.push(ev);
    if (publicEventLog.length > MAX_PUBLIC_EVENT_LOG) {
      publicEventLog.splice(0, publicEventLog.length - 64);
    }
  }

  function cellOfCoords(x, y) {
    return {
      col: clamp(Math.floor(x / map.cellSize), 0, map.cols - 1),
      row: clamp(Math.floor(y / map.cellSize), 0, map.rows - 1),
    };
  }

  const teamByBotId =
    config && config.teamByBotId && typeof config.teamByBotId === 'object'
      ? config.teamByBotId
      : null;
  const startWithShield = Boolean(config && config.startWithShield);
  const rawCrateWeights =
    config && config.crateWeights && typeof config.crateWeights === 'object'
      ? config.crateWeights
      : null;
  const crateWeights = CRATE_KINDS.map((kind) => {
    if (rawCrateWeights && Object.prototype.hasOwnProperty.call(rawCrateWeights, kind)) {
      const w = Number(rawCrateWeights[kind]);
      if (Number.isFinite(w) && w >= 0) return w;
    }
    return 1;
  });
  const totalCrateWeight = crateWeights.reduce((sum, w) => sum + w, 0);

  const tanks = roster.map((c, idx) => {
    const sp = spawns[idx] || { x: map.width / 2, y: map.height / 2, angle: 0 };
    const id = String(c.id || `bot-${idx}`);
    const name = String(c.name || id);
    const intro = typeof c.introTaunt === 'string' ? c.introTaunt.trim().slice(0, 14) : '';
    const killTaunt = typeof c.killTaunt === 'string' ? c.killTaunt.trim().slice(0, 14) : '';
    const rawTeam =
      teamByBotId && Object.prototype.hasOwnProperty.call(teamByBotId, id)
        ? teamByBotId[id]
        : null;
    const team = typeof rawTeam === 'string' && rawTeam.trim().length > 0 ? rawTeam.trim() : null;

    scoresDelta[id] = 0;
    statsByBot[id] = {
      botId: id,
      name,
      color: c.color || '#38bdf8',
      accentColor: c.accentColor || '#bae6fd',
      alive: true,
      kills: 0,
      deaths: 0,
      selfKills: 0,
      shotsFired: 0,
      hitsLanded: 0,
      shotsHit: 0,
      bounceKills: 0,
      maxKillBounces: 0,
      nearMisses: 0,
      cratesCollected: 0,
      shieldBlocks: 0,
      overheated: false,
      survivalTicks: 0,
      deathCause: null,
      wallStuckTicks: 0,
      distanceTraveled: 0,
      shotsExpired: 0,
      placement: 1,
    };

    return {
      id,
      name,
      color: c.color || '#38bdf8',
      accentColor: c.accentColor || '#bae6fd',
      chassisStyle: resolveChassisStyle(c.chassisStyle, seed, idx),
      treadStyle: resolveTreadStyle(c.treadStyle, seed, idx),
      barrelColor: normalizeOptionalHexColor(c.barrelColor),
      bulletColor: normalizeOptionalHexColor(c.bulletColor),
      treadColor: normalizeOptionalHexColor(c.treadColor),
      introTaunt: intro,
      killTaunt,
      team,
      x: sp.x,
      y: sp.y,
      vx: 0,
      vy: 0,
      angle: sp.angle,
      turretAngle: sp.angle,
      radius: cfg.tankRadius,
      alive: true,
      ammo: cfg.maxAmmo,
      maxAmmo: cfg.maxAmmo,
      fireCooldown: 0,
      shield: startWithShield,
      shieldGraceTicks: 0,
      electricGraceTicks: 0,
      overdriveTicks: 0,
      cloakTicks: 0,
      ammoBoostTicks: 0,
      ammoCapBoostTicks: 0,
      tacticalItem: null,
      tacticalItemTicks: 0,
      specialWeapon: null,
      laserCharge: null,
      overheated: false,
      tauntText: warmupTicks > 0 ? intro : '',
      tauntTicks: warmupTicks > 0 && intro ? warmupTicks : 0,
      tauntCooldownTicks: 0,
      lastAction: {
        throttle: 0,
        turn: 0,
        turretTurn: null,
        aimAngle: null,
        shoot: false,
        useItem: false,
        taunt: '',
        debugDraw: [],
      },
    };
  });

  const tanksById = new Map(tanks.map((t) => [t.id, t]));
  const initialTeams = new Set(tanks.map((t) => t.team).filter(Boolean));
  const isTeamMode = initialTeams.size >= 2;
  const stepPrevX = new Float64Array(tanks.length);
  const stepPrevY = new Float64Array(tanks.length);
  const stepAbsThrottle = new Float64Array(tanks.length);
  const stepExpectedDisp = new Float64Array(tanks.length);
  const stepOverdrive = new Uint8Array(tanks.length);
  const stepAmmoBoost = new Uint8Array(tanks.length);

  let tick = 0;
  let finished = false;
  let finalizedScores = false;
  let aftermathActive = false;
  let aftermathRemainingTicks = cfg.aftermathTicks;
  let bulletTimeActive = false;
  let bulletTimeFocus = null;
  let nextEntityId = 1;
  let powerupSpawnTimer = Math.min(120, cfg.powerupIntervalTicks);
  let lastEvents = [];

  const bullets = [];
  const powerups = [];
  const laserCharges = [];
  const laserBeams = [];
  const empPulses = [];

  function isSameTeamByIds(idA, idB) {
    if (!idA || !idB || idA === idB) return false;
    const a = tanksById.get(idA);
    const b = tanksById.get(idB);
    return Boolean(a && b && a.team && b.team && a.team === b.team);
  }

  function isSameTeamAlly(ownerId, targetTank) {
    if (!ownerId || !targetTank || ownerId === targetTank.id) return false;
    const owner = tanksById.get(ownerId);
    return Boolean(owner && owner.team && targetTank.team && owner.team === targetTank.team);
  }

  let suddenDeathRect = {
    active: false,
    x: 0,
    y: 0,
    width: map.width,
    height: map.height,
  };

  // Dedicated deterministic RNG stream so randomized safe-zone placement never perturbs
  // maze, spawn, or power-up RNG determinism.
  // Two-stage Sudden Death:
  //   Stage 1 (0..75%): asymmetric linear shrink into a compact ~1.2-cell duel box anchored on
  //                     a high-connectivity open maze cell (no wall-split stalemates).
  //   Stage 2 (75..100%): symmetric linear collapse from the duel box down to 0x0 at the anchor
  //                       center so matches always resolve decisively instead of timing out.
  const SD_DUEL_PHASE_FRACTION = 0.75;
  const sdRng = createRng(`${seed}:sudden-death-zone`);
  const interiorDeg3 = [];
  const interiorDeg2 = [];
  const anyDeg2 = [];
  const allCells = [];
  const hasInterior = map.cols >= 3 && map.rows >= 3;
  for (let r = 0; r < map.rows; r++) {
    for (let c = 0; c < map.cols; c++) {
      const deg = map.openNeighbors?.[r]?.[c]?.length ?? 0;
      const isInterior = !hasInterior || (c >= 1 && c <= map.cols - 2 && r >= 1 && r <= map.rows - 2);
      const cellRef = { c, r };
      allCells.push(cellRef);
      if (deg >= 2) {
        anyDeg2.push(cellRef);
        if (isInterior) {
          interiorDeg2.push(cellRef);
          if (deg >= 3) interiorDeg3.push(cellRef);
        }
      }
    }
  }
  const anchorPool =
    interiorDeg3.length > 0
      ? interiorDeg3
      : interiorDeg2.length > 0
        ? interiorDeg2
        : anyDeg2.length > 0
          ? anyDeg2
          : allCells;
  const anchorCell = anchorPool[Math.floor(sdRng.nextFloat() * anchorPool.length)] || {
    c: Math.floor(map.cols / 2),
    r: Math.floor(map.rows / 2),
  };
  const anchorX = (anchorCell.c + 0.5) * map.cellSize;
  const anchorY = (anchorCell.r + 0.5) * map.cellSize;
  const sdTargetW = clamp(
    map.cellSize * (1.05 + sdRng.nextFloat() * 0.3),
    Math.min(map.width, 64),
    Math.min(map.width * 0.45, Math.max(96, map.cellSize * 1.45))
  );
  const sdTargetH = clamp(
    map.cellSize * (1.05 + sdRng.nextFloat() * 0.3),
    Math.min(map.height, 64),
    Math.min(map.height * 0.45, Math.max(96, map.cellSize * 1.45))
  );
  const sdX = clamp(anchorX - sdTargetW * 0.5, 0, Math.max(0, map.width - sdTargetW));
  const sdY = clamp(anchorY - sdTargetH * 0.5, 0, Math.max(0, map.height - sdTargetH));
  const suddenDeathTarget = {
    x: sdX,
    y: sdY,
    width: sdTargetW,
    height: sdTargetH,
  };
  const suddenDeathCollapse = {
    x: sdX + sdTargetW * 0.5,
    y: sdY + sdTargetH * 0.5,
  };

  function isWarmupActive() {
    return tick < warmupTicks;
  }

  function lowerBoundH(target) {
    let lo = 0;
    let hi = hWalls.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (hWalls[mid].y < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function upperBoundH(target) {
    let lo = 0;
    let hi = hWalls.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (hWalls[mid].y <= target) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  function lowerBoundV(target) {
    let lo = 0;
    let hi = vWalls.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (vWalls[mid].x < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function upperBoundV(target) {
    let lo = 0;
    let hi = vWalls.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (vWalls[mid].x <= target) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  function findNearestBulletWallHit(ox, oy, dx, dy, maxDist, hitOut) {
    let hT = Infinity;
    let hX = 0;
    let hY = 0;
    let hNy = 0;

    if (hWalls.length > 0) {
      if (dy > 1e-12) {
        const start = lowerBoundH(oy);
        for (let i = start; i < hWalls.length; i++) {
          const w = hWalls[i];
          const t = (w.y - oy) / dy;
          if (t > maxDist) break;
          if (t <= 1e-4) continue;
          if (dy * w.len < 1e-9) continue;
          const hx = ox + t * dx;
          if (hx >= w.xMin && hx <= w.xMax) {
            hT = t;
            hX = hx;
            hY = w.y;
            hNy = -1;
            break;
          }
        }
      } else if (dy < -1e-12) {
        const start = upperBoundH(oy);
        const absDy = -dy;
        for (let i = start; i >= 0; i--) {
          const w = hWalls[i];
          const t = (w.y - oy) / dy;
          if (t > maxDist) break;
          if (t <= 1e-4) continue;
          if (absDy * w.len < 1e-9) continue;
          const hx = ox + t * dx;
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
    const vMaxT = hT !== Infinity ? Math.min(maxDist, hT + 1e-3) : maxDist;

    if (vWalls.length > 0) {
      if (dx > 1e-12) {
        const start = lowerBoundV(ox);
        for (let i = start; i < vWalls.length; i++) {
          const w = vWalls[i];
          const t = (w.x - ox) / dx;
          if (t > vMaxT) break;
          if (t <= 1e-4) continue;
          if (dx * w.len < 1e-9) continue;
          const hy = oy + t * dy;
          if (hy >= w.yMin && hy <= w.yMax) {
            vT = t;
            vX = w.x;
            vY = hy;
            vNx = -1;
            break;
          }
        }
      } else if (dx < -1e-12) {
        const start = upperBoundV(ox);
        const absDx = -dx;
        for (let i = start; i >= 0; i--) {
          const w = vWalls[i];
          const t = (w.x - ox) / dx;
          if (t > vMaxT) break;
          if (t <= 1e-4) continue;
          if (absDx * w.len < 1e-9) continue;
          const hy = oy + t * dy;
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

    if (hT <= vT && hT <= maxDist) {
      bestT = hT;
      bestX = hX;
      bestY = hY;
      bestNx = 0;
      bestNy = hNy;
      if (vT <= maxDist && Math.abs(vT - hT) <= 1e-3) {
        hasOrtho = true;
        orthoNx = vNx;
        orthoNy = 0;
      }
    } else if (vT < hT && vT <= maxDist) {
      bestT = vT;
      bestX = vX;
      bestY = vY;
      bestNx = vNx;
      bestNy = 0;
      if (hT <= maxDist && Math.abs(hT - vT) <= 1e-3) {
        hasOrtho = true;
        orthoNx = 0;
        orthoNy = hNy;
      }
    }

    if (otherWalls.length > 0) {
      let otherHits = null;
      for (let i = 0; i < otherWalls.length; i++) {
        const h = intersectRaySegment(ox, oy, dx, dy, otherWalls[i]);
        if (h && h.t <= maxDist) {
          if (!otherHits) otherHits = [];
          otherHits.push(h);
          if (h.t < bestT) {
            bestT = h.t;
            bestX = h.x;
            bestY = h.y;
            bestNx = h.nx;
            bestNy = h.ny;
            hasOrtho = false;
          }
        }
      }
      if (otherHits && bestT <= maxDist) {
        if (hT <= maxDist && Math.abs(hT - bestT) <= 1e-3 && Math.abs(hNy * bestNy) < 0.25) {
          hasOrtho = true;
          orthoNx = 0;
          orthoNy = hNy;
        } else if (vT <= maxDist && Math.abs(vT - bestT) <= 1e-3 && Math.abs(vNx * bestNx) < 0.25) {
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

    if (bestT > maxDist) {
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

  function resolveWallsForTank(tank, passes = 3) {
    const r = tank.radius;
    const rSq = r * r;
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 0; i < wallBounds.length; i++) {
        const w = wallBounds[i];
        if (
          tank.x + r < w.minX ||
          tank.x - r > w.maxX ||
          tank.y + r < w.minY ||
          tank.y - r > w.maxY
        ) {
          continue;
        }
        let cx;
        let cy;
        if (w.lenSq < 1e-12) {
          cx = w.x1;
          cy = w.y1;
        } else {
          const t = clamp(((tank.x - w.x1) * w.sx + (tank.y - w.y1) * w.sy) / w.lenSq, 0, 1);
          cx = w.x1 + t * w.sx;
          cy = w.y1 + t * w.sy;
        }
        const dx = tank.x - cx;
        const dy = tank.y - cy;
        const distSq = dx * dx + dy * dy;
        if (distSq < rSq) {
          if (distSq > 1e-12) {
            const dist = Math.sqrt(distSq);
            const overlap = r - dist;
            tank.x += (dx / dist) * overlap;
            tank.y += (dy / dist) * overlap;
          } else {
            // Degenerate center-on-wall guard: nudge toward arena center.
            const rx = map.width / 2 - tank.x;
            const ry = map.height / 2 - tank.y;
            const cLen = Math.hypot(rx, ry) || 1;
            tank.x += (rx / cLen) * r;
            tank.y += (ry / cLen) * r;
          }
        }
      }
      tank.x = clamp(tank.x, r, map.width - r);
      tank.y = clamp(tank.y, r, map.height - r);
    }
  }

  function refundBulletAmmo(bullet) {
    if (!bullet.refundsAmmo) return;
    const owner = tanksById.get(bullet.ownerId);
    if (owner) {
      owner.ammo = Math.min(owner.maxAmmo, owner.ammo + 1);
    }
  }

  function applyTaunt(tank, text, events) {
    if (!text || tank.tauntCooldownTicks > 0) return;
    tank.tauntText = text.slice(0, 14);
    tank.tauntTicks = 120;
    tank.tauntCooldownTicks = 120;
    events.push({ type: 'taunt', botId: tank.id, text: tank.tauntText });
  }

  function cancelLaserCharge(tank, reason, events) {
    if (!tank || !tank.laserCharge) return;
    const charge = tank.laserCharge;
    tank.laserCharge = null;
    const idx = laserCharges.indexOf(charge);
    if (idx !== -1) {
      laserCharges.splice(idx, 1);
    }
    events.push({
      type: 'laser_cancel',
      botId: tank.id,
      reason: reason || 'interrupted',
      x: tank.x,
      y: tank.y,
    });
  }

  function eliminateTank(victim, killerId, { selfKill, bounces, weapon, cause }, events) {
    if (!victim.alive) return;
    cancelLaserCharge(victim, 'eliminated', events);
    victim.tacticalItem = null;
    victim.tacticalItemTicks = 0;
    victim.alive = false;
    victim.vx = 0;
    victim.vy = 0;
    statsByBot[victim.id].alive = false;
    statsByBot[victim.id].deaths += 1;

    const killer = killerId ? tanksById.get(killerId) : null;
    statsByBot[victim.id].deathCause = {
      cause: cause || 'bullet',
      killerId: killerId || null,
      killerName: killer ? killer.name : null,
      selfKill: Boolean(selfKill),
      bounces: bounces || 0,
      weapon: weapon || 'NORMAL',
      tick,
    };

    if (selfKill) {
      statsByBot[victim.id].selfKills += 1;
      scoresDelta[victim.id] -= 1;
    } else if (killer) {
      statsByBot[killer.id].kills += 1;
      statsByBot[killer.id].hitsLanded += 1;
      statsByBot[killer.id].shotsHit += 1;
      if (bounces >= 1) {
        statsByBot[killer.id].bounceKills += 1;
      }
      if (bounces > statsByBot[killer.id].maxKillBounces) {
        statsByBot[killer.id].maxKillBounces = bounces;
      }
      scoresDelta[killer.id] += 1;
      if (killer.alive && killer.killTaunt) {
        applyTaunt(killer, killer.killTaunt, events);
      }
    }

    const feedEntry = {
      tick,
      killerId: killerId || null,
      killerName: killer ? killer.name : null,
      victimId: victim.id,
      victimName: victim.name,
      selfKill: Boolean(selfKill),
      bounces: bounces || 0,
      weapon: weapon || 'NORMAL',
      cause: cause || 'bullet',
    };
    killFeed.push(feedEntry);
    events.push({
      type: cause === 'sudden_death' ? 'sudden_death_zap' : 'kill',
      ...feedEntry,
      x: victim.x,
      y: victim.y,
    });
    recordPublicEvent({
      type: selfKill ? 'self_kill' : 'kill',
      ...feedEntry,
      ...(selfKill ? { botId: victim.id } : {}),
      x: victim.x,
      y: victim.y,
    });
  }

  const bulletHitOut = {
    t: 0,
    x: 0,
    y: 0,
    nx: 0,
    ny: 0,
    hasOrtho: false,
    orthoNx: 0,
    orthoNy: 0,
  };
  const laserHitOut = {
    t: 0,
    x: 0,
    y: 0,
    nx: 0,
    ny: 0,
    hasOrtho: false,
    orthoNx: 0,
    orthoNy: 0,
  };

  function computeEffectiveFireCooldown(
    baseCd,
    hasOverdrive,
    hasAmmoBoost,
    minOverdrive = OVERDRIVE_MIN_COOLDOWN_TICKS
  ) {
    if (!hasOverdrive && !hasAmmoBoost) {
      return baseCd;
    }
    let cd = baseCd;
    let minCd = minOverdrive;
    if (hasOverdrive) {
      cd *= OVERDRIVE_COOLDOWN_MULTIPLIER;
    }
    if (hasAmmoBoost) {
      cd *= 0.5;
      minCd = Math.min(minCd, 4);
    }
    return Math.max(minCd, Math.round(cd));
  }

  function detonateBreacher(bullet, detX, detY, events) {
    events.push({
      type: 'breacher_blast',
      tankId: bullet.ownerId,
      botId: bullet.ownerId,
      x: detX,
      y: detY,
      radius: BREACHER_BLAST_RADIUS,
    });
    recordPublicEvent({
      type: 'breacher_blast',
      tick,
      botId: bullet.ownerId,
      x: detX,
      y: detY,
      radius: BREACHER_BLAST_RADIUS,
    });

    // Lethal high-explosive splash to every vulnerable tank within 46px (shields absorb).
    for (let tIdx = 0; tIdx < tanks.length; tIdx++) {
      const target = tanks[tIdx];
      if (!target.alive || target.shieldGraceTicks > 0) continue;
      if (isSameTeamAlly(bullet.ownerId, target)) continue;
      if (bullet.ownerId === target.id && bullet.ageTicks < cfg.selfHitGraceTicks) continue;
      if (Math.hypot(target.x - detX, target.y - detY) <= BREACHER_BLAST_RADIUS) {
        if (target.shield) {
          target.shield = false;
          target.shieldGraceTicks = 10;
          statsByBot[target.id].shieldBlocks += 1;
          events.push({
            type: 'shield_break',
            botId: target.id,
            bulletId: bullet.id,
            x: target.x,
            y: target.y,
          });
          recordPublicEvent({
            type: 'shield_break',
            tick,
            botId: target.id,
            x: target.x,
            y: target.y,
          });
        } else {
          eliminateTank(
            target,
            bullet.ownerId,
            {
              selfKill: bullet.ownerId === target.id,
              bounces: bullet.bounces,
              weapon: 'BREACHER',
              cause: 'bullet',
            },
            events
          );
        }
      }
    }
  }

  function advanceBulletDistance(bullet, totalDist, events) {
    let remaining = totalDist;
    let alive = true;

    for (let segIdx = 0; segIdx < 8 && remaining > 1e-4 && alive; segIdx++) {
      const speed = Math.hypot(bullet.vx, bullet.vy) || 1;
      const dx = bullet.vx / speed;
      const dy = bullet.vy / speed;

      const hasWallHit = findNearestBulletWallHit(bullet.x, bullet.y, dx, dy, remaining, bulletHitOut);
      const travelDist = hasWallHit ? bulletHitOut.t : remaining;
      const endX = hasWallHit ? bulletHitOut.x : bullet.x + dx * travelDist;
      const endY = hasWallHit ? bulletHitOut.y : bullet.y + dy * travelDist;

      // Check tank hits along bullet segment.
      let hitTank = null;
      let hitTankT = Infinity;
      for (let tIdx = 0; tIdx < tanks.length; tIdx++) {
        const tank = tanks[tIdx];
        if (!tank.alive) continue;
        if (isSameTeamAlly(bullet.ownerId, tank)) continue;
        if (bullet.ownerId === tank.id && bullet.ageTicks < cfg.selfHitGraceTicks) continue;
        if (tank.shieldGraceTicks > 0) continue;

        const cp = closestPointOnSegment(tank.x, tank.y, bullet.x, bullet.y, endX, endY);
        const hitRadius = tank.radius + bullet.radius;
        if (cp.dist <= hitRadius) {
          if (cp.t < hitTankT) {
            hitTankT = cp.t;
            hitTank = { tank, x: cp.x, y: cp.y };
          }
        } else if (
          cp.dist < hitRadius + 9 &&
          bullet.ownerId !== tank.id &&
          !bullet.nearMissedTankIds.has(tank.id)
        ) {
          bullet.nearMissedTankIds.add(tank.id);
          statsByBot[tank.id].nearMisses += 1;
          events.push({ type: 'near_miss', botId: tank.id, bulletId: bullet.id });
        }
      }

      if (hitTank) {
        const target = hitTank.tank;
        refundBulletAmmo(bullet);
        alive = false;
        if (bullet.kind === 'BREACHER') {
          if (bullet.ownerId !== target.id && bullet.nearMissedTankIds.delete(target.id)) {
            statsByBot[target.id].nearMisses = Math.max(0, statsByBot[target.id].nearMisses - 1);
          }
          detonateBreacher(bullet, hitTank.x, hitTank.y, events);
          break;
        }
        if (target.shield) {
          target.shield = false;
          target.shieldGraceTicks = 10;
          statsByBot[target.id].shieldBlocks += 1;
          events.push({
            type: 'shield_break',
            botId: target.id,
            bulletId: bullet.id,
            x: hitTank.x,
            y: hitTank.y,
          });
          recordPublicEvent({
            type: 'shield_break',
            tick,
            botId: target.id,
            x: hitTank.x,
            y: hitTank.y,
          });
        } else {
          if (bullet.ownerId !== target.id && bullet.nearMissedTankIds.delete(target.id)) {
            statsByBot[target.id].nearMisses = Math.max(0, statsByBot[target.id].nearMisses - 1);
          }
          eliminateTank(
            target,
            bullet.ownerId,
            {
              selfKill: bullet.ownerId === target.id,
              bounces: bullet.bounces,
              weapon: bullet.kind,
              cause: 'bullet',
            },
            events
          );
        }
        break;
      }

      if (!hasWallHit) {
        bullet.x = endX;
        bullet.y = endY;
        remaining = 0;
        break;
      }

      // Wall bounce reached before hitting any tank.
      const hitX = bulletHitOut.x;
      const hitY = bulletHitOut.y;

      bullet.bounces += 1;

      if (bullet.kind === 'BREACHER' && bullet.bounces > bullet.maxBounces) {
        detonateBreacher(bullet, hitX, hitY, events);
        alive = false;
        break;
      }

      events.push({
        type: 'wall_bounce',
        bulletId: bullet.id,
        bounces: bullet.bounces,
        x: hitX,
        y: hitY,
      });

      if (bullet.bounces > bullet.maxBounces) {
        refundBulletAmmo(bullet);
        if (statsByBot[bullet.ownerId]) {
          statsByBot[bullet.ownerId].shotsExpired += 1;
        }
        events.push({
          type: 'bullet_despawn',
          bulletId: bullet.id,
          x: hitX,
          y: hitY,
        });
        alive = false;
        break;
      }

      if (bulletHitOut.hasOrtho) {
        bullet.vx = -bullet.vx;
        bullet.vy = -bullet.vy;
        bullet.x = hitX + (bulletHitOut.nx + bulletHitOut.orthoNx) * 1e-3;
        bullet.y = hitY + (bulletHitOut.ny + bulletHitOut.orthoNy) * 1e-3;
      } else {
        const dot = dx * bulletHitOut.nx + dy * bulletHitOut.ny;
        const rx = dx - 2 * dot * bulletHitOut.nx;
        const ry = dy - 2 * dot * bulletHitOut.ny;
        const rLen = Math.hypot(rx, ry) || 1;
        bullet.vx = (rx / rLen) * speed;
        bullet.vy = (ry / rLen) * speed;
        bullet.x = hitX + bulletHitOut.nx * 1e-3;
        bullet.y = hitY + bulletHitOut.ny * 1e-3;
      }

      bullet.angle = Math.atan2(bullet.vy, bullet.vx);
      remaining -= travelDist;
    }

    return alive;
  }

  function spawnProjectile(tank, angle, { speed, maxBounces, kind, refundsAmmo, radius }, events) {
    const bullet = {
      id: `b-${nextEntityId++}`,
      ownerId: tank.id,
      color: tank.bulletColor || tank.accentColor || tank.color,
      bulletColor: tank.bulletColor || '',
      x: tank.x,
      y: tank.y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      angle: ARENA_UTILS.normalizeAngle(angle),
      speed,
      radius: Number.isFinite(radius) ? radius : cfg.bulletRadius,
      bounces: 0,
      maxBounces,
      ageTicks: 0,
      lifeRemainingTicks: cfg.bulletLifetimeTicks,
      kind,
      refundsAmmo,
      nearMissedTankIds: new Set(),
    };
    // Advance from tank center to muzzle length via swept reflection so nose-to-wall shots bounce cleanly.
    const aliveAfterMuzzle = advanceBulletDistance(bullet, tank.radius + 1.5, events);
    if (aliveAfterMuzzle) {
      bullets.push(bullet);
    }
  }

  function beginLaserCharge(tank, events) {
    const fireAngle = Number.isFinite(tank.turretAngle) ? tank.turretAngle : tank.angle;
    const initDx = Math.cos(fireAngle);
    const initDy = Math.sin(fireAngle);
    const muzzleOffset = tank.radius + 2;
    let muzzleX = tank.x + initDx * muzzleOffset;
    let muzzleY = tank.y + initDy * muzzleOffset;
    // Clamp muzzle inside arena corridor when nose is pressed flush against a wall.
    if (findNearestBulletWallHit(tank.x, tank.y, initDx, initDy, muzzleOffset, laserHitOut)) {
      const safeOffset = Math.max(0, laserHitOut.t - 0.5);
      muzzleX = tank.x + initDx * safeOffset;
      muzzleY = tank.y + initDy * safeOffset;
    }

    let ox = muzzleX;
    let oy = muzzleY;
    let dx = initDx;
    let dy = initDy;
    const points = [{ x: ox, y: oy }];
    const segments = [];
    let actualBounces = 0;

    for (let segIdx = 0; segIdx <= LASER_BOUNCES; segIdx++) {
      const hasHit = findNearestBulletWallHit(ox, oy, dx, dy, LASER_CAST_MAX_DIST, laserHitOut);
      if (!hasHit) {
        const fallbackDist = Math.max(2000, map.width + map.height);
        const ex = ox + dx * fallbackDist;
        const ey = oy + dy * fallbackDist;
        segments.push({ x1: ox, y1: oy, x2: ex, y2: ey });
        points.push({ x: ex, y: ey });
        break;
      }

      const hx = laserHitOut.x;
      const hy = laserHitOut.y;
      segments.push({ x1: ox, y1: oy, x2: hx, y2: hy });
      points.push({ x: hx, y: hy });

      if (segIdx === LASER_BOUNCES) {
        break;
      }

      actualBounces += 1;
      if (laserHitOut.hasOrtho) {
        dx = -dx;
        dy = -dy;
        ox = hx + (laserHitOut.nx + laserHitOut.orthoNx) * 1e-3;
        oy = hy + (laserHitOut.ny + laserHitOut.orthoNy) * 1e-3;
      } else {
        const dot = dx * laserHitOut.nx + dy * laserHitOut.ny;
        const rx = dx - 2 * dot * laserHitOut.nx;
        const ry = dy - 2 * dot * laserHitOut.ny;
        const rLen = Math.hypot(rx, ry) || 1;
        dx = rx / rLen;
        dy = ry / rLen;
        ox = hx + laserHitOut.nx * 1e-3;
        oy = hy + laserHitOut.ny * 1e-3;
      }
    }

    const charge = {
      id: `lc-${nextEntityId++}`,
      ownerId: tank.id,
      color: tank.bulletColor || tank.accentColor || '#e879f9',
      points,
      segments,
      bounces: actualBounces,
      ticksRemaining: LASER_CHARGE_TICKS,
      totalChargeTicks: LASER_CHARGE_TICKS,
    };
    tank.laserCharge = charge;
    laserCharges.push(charge);

    events.push({
      type: 'laser_charge',
      botId: tank.id,
      points,
      bounces: actualBounces,
      x: muzzleX,
      y: muzzleY,
      chargeTicks: LASER_CHARGE_TICKS,
    });
    recordPublicEvent({
      type: 'laser_charge',
      tick,
      botId: tank.id,
      x: tank.x,
      y: tank.y,
      ticksRemaining: LASER_CHARGE_TICKS,
    });
  }

  function dischargeLaserCharge(charge, events) {
    const cIdx = laserCharges.indexOf(charge);
    if (cIdx !== -1) {
      laserCharges.splice(cIdx, 1);
    }
    const tank = tanksById.get(charge.ownerId);
    if (!tank) return;
    if (tank.laserCharge === charge) {
      tank.laserCharge = null;
    }
    if (!tank.alive || tank.overheated) return;

    const laserCd = computeEffectiveFireCooldown(
      LASER_COOLDOWN_TICKS,
      tank.overdriveTicks > 0,
      tank.ammoBoostTicks > 0,
      16
    );
    tank.fireCooldown = Math.max(tank.fireCooldown, laserCd);
    statsByBot[tank.id].shotsFired += 1;
    if (tank.cloakTicks > 0) tank.cloakTicks = 0;

    const { points, segments, bounces: actualBounces } = charge;
    const muzzleX = points[0]?.x ?? tank.x;
    const muzzleY = points[0]?.y ?? tank.y;

    const beamId = `l-${nextEntityId++}`;
    laserBeams.push({
      id: beamId,
      ownerId: tank.id,
      color: charge.color || '#e879f9',
      points,
      bounces: actualBounces,
      ttlTicks: LASER_BEAM_TTL_TICKS,
      maxTtlTicks: LASER_BEAM_TTL_TICKS,
    });

    events.push({ type: 'shoot', botId: tank.id, weapon: 'LASER', x: tank.x, y: tank.y });
    events.push({
      type: 'laser_beam',
      botId: tank.id,
      points,
      bounces: actualBounces,
      x: muzzleX,
      y: muzzleY,
    });
    recordPublicEvent({
      type: 'shot_fired',
      tick,
      botId: tank.id,
      weapon: 'LASER',
      x: tank.x,
      y: tank.y,
    });

    // Piercing resolution across every locked segment s = 0..segments.length - 1.
    const hitTankIds = new Set();
    for (let s = 0; s < segments.length; s++) {
      const seg = segments[s];
      const segHits = [];

      for (let tIdx = 0; tIdx < tanks.length; tIdx++) {
        const target = tanks[tIdx];
        if (!target.alive || target.shieldGraceTicks > 0 || hitTankIds.has(target.id)) continue;
        if (s === 0 && target.id === tank.id) continue;
        if (isSameTeamAlly(tank.id, target)) continue;
        const cp = closestPointOnSegment(target.x, target.y, seg.x1, seg.y1, seg.x2, seg.y2);
        if (cp.dist <= target.radius + LASER_HIT_RADIUS) {
          segHits.push({ kind: 'tank', t: cp.t, target, x: cp.x, y: cp.y });
        }
      }

      if (segHits.length > 1) {
        segHits.sort((a, b) => a.t - b.t);
      }

      for (let hIdx = 0; hIdx < segHits.length; hIdx++) {
        const hit = segHits[hIdx];
        const target = hit.target;
        if (!target.alive || hitTankIds.has(target.id)) continue;
        hitTankIds.add(target.id);
        if (target.shield) {
          target.shield = false;
          target.shieldGraceTicks = 10;
          statsByBot[target.id].shieldBlocks += 1;
          events.push({
            type: 'shield_break',
            botId: target.id,
            bulletId: beamId,
            x: hit.x,
            y: hit.y,
          });
          recordPublicEvent({
            type: 'shield_break',
            tick,
            botId: target.id,
            x: hit.x,
            y: hit.y,
          });
        } else {
          eliminateTank(
            target,
            tank.id,
            {
              selfKill: target.id === tank.id,
              bounces: s,
              weapon: 'LASER',
              cause: 'bullet',
            },
            events
          );
        }
      }
    }
  }

  function triggerEmpPulse(tank, events) {
    let clearedBullets = 0;
    for (let bIdx = bullets.length - 1; bIdx >= 0; bIdx--) {
      const b = bullets[bIdx];
      if (b.ownerId === tank.id || isSameTeamByIds(tank.id, b.ownerId)) continue;
      if (Math.hypot(b.x - tank.x, b.y - tank.y) <= EMP_RADIUS) {
        refundBulletAmmo(b);
        bullets.splice(bIdx, 1);
        clearedBullets += 1;
      }
    }

    for (let tIdx = 0; tIdx < tanks.length; tIdx++) {
      const other = tanks[tIdx];
      if (!other.alive || other.id === tank.id || isSameTeamAlly(tank.id, other)) continue;
      if (Math.hypot(other.x - tank.x, other.y - tank.y) <= EMP_RADIUS) {
        other.fireCooldown = Math.max(other.fireCooldown, EMP_JAM_TICKS);
        cancelLaserCharge(other, 'emp', events);
      }
    }

    empPulses.push({
      id: `e-${nextEntityId++}`,
      ownerId: tank.id,
      x: tank.x,
      y: tank.y,
      radius: EMP_RADIUS,
      ttlTicks: EMP_PULSE_TTL_TICKS,
      maxTtlTicks: EMP_PULSE_TTL_TICKS,
    });

    events.push({
      type: 'emp_pulse',
      botId: tank.id,
      x: tank.x,
      y: tank.y,
      radius: EMP_RADIUS,
      clearedBullets,
    });
    recordPublicEvent({
      type: 'emp_pulse',
      tick,
      botId: tank.id,
      x: tank.x,
      y: tank.y,
      radius: EMP_RADIUS,
    });
  }

  function triggerShockwavePulse(tank, events) {
    let reflectedCount = 0;
    for (let bIdx = 0; bIdx < bullets.length; bIdx++) {
      const b = bullets[bIdx];
      if (b.ownerId === tank.id || isSameTeamByIds(tank.id, b.ownerId)) continue;
      const dx = b.x - tank.x;
      const dy = b.y - tank.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= SHOCKWAVE_RADIUS) {
        refundBulletAmmo(b);
        b.refundsAmmo = false;
        b.ownerId = tank.id;
        b.bulletColor = tank.bulletColor || '';
        b.color = tank.bulletColor || tank.accentColor || tank.color;
        let nx;
        let ny;
        if (dist > 1e-4) {
          nx = dx / dist;
          ny = dy / dist;
        } else {
          const vLen = Math.hypot(b.vx, b.vy) || 1;
          nx = -b.vx / vLen;
          ny = -b.vy / vLen;
        }
        b.vx = nx * b.speed;
        b.vy = ny * b.speed;
        b.angle = ARENA_UTILS.normalizeAngle(Math.atan2(b.vy, b.vx));
        b.bounces = 0;
        b.ageTicks = 0;
        b.lifeRemainingTicks = Math.max(b.lifeRemainingTicks, 180);
        b.nearMissedTankIds.clear();
        reflectedCount += 1;
      }
    }

    for (let tIdx = 0; tIdx < tanks.length; tIdx++) {
      const other = tanks[tIdx];
      if (!other.alive || other.id === tank.id || isSameTeamAlly(tank.id, other)) continue;
      const dx = other.x - tank.x;
      const dy = other.y - tank.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= SHOCKWAVE_RADIUS) {
        const nx = dist > 1e-4 ? dx / dist : 1;
        const ny = dist > 1e-4 ? dy / dist : 0;
        const pushDist = SHOCKWAVE_PUSH_SPEED * (1 - (dist / SHOCKWAVE_RADIUS) * 0.45);
        other.x += nx * pushDist;
        other.y += ny * pushDist;
        resolveWallsForTank(other, 3);
        cancelLaserCharge(other, 'shockwave', events);
      }
    }

    events.push({
      type: 'shockwave_pulse',
      tankId: tank.id,
      botId: tank.id,
      x: tank.x,
      y: tank.y,
      radius: SHOCKWAVE_RADIUS,
      reflectedCount,
    });
    recordPublicEvent({
      type: 'shockwave_pulse',
      tick,
      botId: tank.id,
      x: tank.x,
      y: tank.y,
      radius: SHOCKWAVE_RADIUS,
      reflectedCount,
    });
  }

  function pickCrateKind() {
    if (!rawCrateWeights || totalCrateWeight <= 0) {
      return rng.pick(CRATE_KINDS);
    }
    let roll = rng.nextFloat() * totalCrateWeight;
    for (let i = 0; i < CRATE_KINDS.length; i++) {
      roll -= crateWeights[i];
      if (roll < 0) return CRATE_KINDS[i];
    }
    return CRATE_KINDS[CRATE_KINDS.length - 1];
  }

  function spawnPowerupCrate(events) {
    if (powerups.length >= cfg.maxPowerupsOnField) return;
    const candidates = [];
    for (let r = 0; r < map.rows; r++) {
      for (let c = 0; c < map.cols; c++) {
        const cx = (c + 0.5) * map.cellSize;
        const cy = (r + 0.5) * map.cellSize;
        if (
          suddenDeathRect.active &&
          (cx < suddenDeathRect.x + 16 ||
            cx > suddenDeathRect.x + suddenDeathRect.width - 16 ||
            cy < suddenDeathRect.y + 16 ||
            cy > suddenDeathRect.y + suddenDeathRect.height - 16)
        ) {
          continue;
        }
        const occupied =
          tanks.some((t) => t.alive && Math.hypot(t.x - cx, t.y - cy) < 36) ||
          powerups.some((p) => Math.hypot(p.x - cx, p.y - cy) < 32);
        if (!occupied) {
          candidates.push({ x: cx, y: cy });
        }
      }
    }
    if (candidates.length === 0) return;
    const spot = rng.pick(candidates);
    const kind = pickCrateKind();
    const crate = { id: `p-${nextEntityId++}`, kind, x: spot.x, y: spot.y };
    powerups.push(crate);
    events.push({ type: 'powerup_spawn', ...crate });
  }

  function finalizeRoundIfNeeded() {
    if (!finished || finalizedScores) return;
    finalizedScores = true;
    const alive = tanks.filter((t) => t.alive);
    if (isTeamMode) {
      const aliveTeams = new Set();
      for (let i = 0; i < alive.length; i++) {
        if (alive[i].team) aliveTeams.add(alive[i].team);
      }
      if (aliveTeams.size === 1) {
        const winTeam = [...aliveTeams][0];
        for (let i = 0; i < alive.length; i++) {
          if (alive[i].team === winTeam) {
            scoresDelta[alive[i].id] += 3;
          }
        }
      }
      return;
    }
    if (alive.length === 1 && roster.length >= 2) {
      scoresDelta[alive[0].id] += 3;
    }
  }

  function shouldRequestBotDecisions() {
    return !finished && tick % cfg.botDecisionInterval === 0;
  }

  function markBotOverheated(botId) {
    const tank = tanksById.get(botId);
    if (tank) {
      if (tank.laserCharge) {
        const idx = laserCharges.indexOf(tank.laserCharge);
        if (idx !== -1) laserCharges.splice(idx, 1);
        tank.laserCharge = null;
      }
      tank.overheated = true;
      tank.lastAction = {
        throttle: 0,
        turn: 0,
        turretTurn: null,
        aimAngle: null,
        shoot: false,
        useItem: false,
        taunt: '',
        debugDraw: [],
      };
    }
    if (statsByBot[botId]) {
      statsByBot[botId].overheated = true;
    }
  }

  function getPublicStateForBot(botId, options = {}) {
    const includeMap = !options || options.includeMap !== false;
    const meTank = tanksById.get(botId);
    const timeRemaining = Math.max(0, (totalTicks - tick) / cfg.tps);

    const bulletsInFlightByOwner = Object.create(null);
    const publicBullets = new Array(bullets.length);
    for (let i = 0; i < bullets.length; i++) {
      const b = bullets[i];
      bulletsInFlightByOwner[b.ownerId] = (bulletsInFlightByOwner[b.ownerId] || 0) + 1;
      publicBullets[i] = {
        id: b.id,
        ownerId: b.ownerId,
        isMine: b.ownerId === botId,
        canHitOwner: b.ageTicks >= cfg.selfHitGraceTicks,
        x: b.x,
        y: b.y,
        vx: b.vx,
        vy: b.vy,
        angle: b.angle,
        speed: b.speed,
        radius: b.radius,
        bounces: b.bounces,
        maxBounces: b.maxBounces,
        ageTicks: b.ageTicks,
        lifeRemainingTicks: b.lifeRemainingTicks,
        kind: b.kind,
      };
    }

    const me = meTank
      ? {
          id: meTank.id,
          name: meTank.name,
          x: meTank.x,
          y: meTank.y,
          cell: cellOfCoords(meTank.x, meTank.y),
          vx: meTank.vx,
          vy: meTank.vy,
          angle: meTank.angle,
          turretAngle: meTank.turretAngle,
          turretRelativeAngle: ARENA_UTILS.angleDiff(meTank.angle, meTank.turretAngle),
          radius: meTank.radius,
          alive: meTank.alive,
          ammo: meTank.ammo,
          maxAmmo: meTank.maxAmmo,
          bulletsInFlight: bulletsInFlightByOwner[meTank.id] || 0,
          fireCooldown: meTank.fireCooldown,
          shield: meTank.shield,
          specialWeapon: meTank.specialWeapon,
          laserChargeTicks: meTank.laserCharge ? meTank.laserCharge.ticksRemaining : 0,
          overdriveTicks: meTank.overdriveTicks,
          cloakTicks: meTank.cloakTicks,
          ammoBoostTicks: meTank.ammoBoostTicks,
          ammoCapBoostTicks: meTank.ammoCapBoostTicks,
          tacticalItem: meTank.tacticalItem,
          tacticalItemTicks: meTank.tacticalItemTicks,
          team: meTank.team,
          color: meTank.color,
          accentColor: meTank.accentColor,
        }
      : null;

    let aliveCount = 0;
    const enemies = [];
    const allies = [];
    const meTeam = meTank ? meTank.team : null;
    for (let i = 0; i < tanks.length; i++) {
      const t = tanks[i];
      if (!t.alive) continue;
      aliveCount += 1;
      if (t.id !== botId) {
        const isAlly = Boolean(meTeam && t.team && t.team === meTeam);
        if (!isAlly && t.cloakTicks > 0 && meTank) {
          const dxC = t.x - meTank.x;
          const dyC = t.y - meTank.y;
          if (dxC * dxC + dyC * dyC > CLOAK_REVEAL_RADIUS * CLOAK_REVEAL_RADIUS) {
            continue;
          }
        }
        const otherView = {
          id: t.id,
          name: t.name,
          x: t.x,
          y: t.y,
          cell: cellOfCoords(t.x, t.y),
          vx: t.vx,
          vy: t.vy,
          angle: t.angle,
          turretAngle: t.turretAngle,
          turretRelativeAngle: ARENA_UTILS.angleDiff(t.angle, t.turretAngle),
          radius: t.radius,
          alive: true,
          bulletsInFlight: bulletsInFlightByOwner[t.id] || 0,
          shield: t.shield,
          specialWeapon: t.specialWeapon,
          laserChargeTicks: t.laserCharge ? t.laserCharge.ticksRemaining : 0,
          overdriveTicks: t.overdriveTicks,
          cloakTicks: t.cloakTicks,
          ammoBoostTicks: t.ammoBoostTicks,
          ammoCapBoostTicks: t.ammoCapBoostTicks,
          tacticalItem: t.tacticalItem,
          tacticalItemTicks: t.tacticalItemTicks,
          team: t.team,
          color: t.color,
        };
        if (isAlly) {
          allies.push(otherView);
        } else {
          enemies.push(otherView);
        }
      }
    }

    const publicPowerups = new Array(powerups.length);
    for (let i = 0; i < powerups.length; i++) {
      const p = powerups[i];
      publicPowerups[i] = { id: p.id, kind: p.kind, x: p.x, y: p.y };
    }

    let tickWindow = decisionTicksByBot.get(botId);
    if (!tickWindow) {
      tickWindow = { prevTick: -1, curTick: tick };
      decisionTicksByBot.set(botId, tickWindow);
    } else if (tickWindow.curTick !== tick) {
      tickWindow.prevTick = tickWindow.curTick;
      tickWindow.curTick = tick;
    }

    const recentEvents = [];
    if (publicEventLog.length > 0) {
      const minTick = tickWindow.prevTick;
      for (let i = publicEventLog.length - 1; i >= 0 && recentEvents.length < 16; i--) {
        const ev = publicEventLog[i];
        if (ev.tick <= minTick) break;
        recentEvents.push({ ...ev });
      }
      if (recentEvents.length > 1) {
        recentEvents.reverse();
      }
    }

    return {
      tick,
      timeRemaining,
      aliveCount,
      suddenDeathRect: { ...suddenDeathRect },
      me,
      enemies,
      allies,
      bullets: publicBullets,
      powerups: publicPowerups,
      laserWarnings: laserCharges.map((lc) => ({
        id: lc.id,
        ownerId: lc.ownerId,
        isMine: lc.ownerId === botId,
        points: lc.points,
        bounces: lc.bounces,
        ticksRemaining: lc.ticksRemaining,
        totalChargeTicks: lc.totalChargeTicks,
      })),
      recentEvents,
      rules: publicRules,
      ...(includeMap ? { map: publicMapView } : {}),
    };
  }

  function step(actionsByBotId = {}) {
    if (finished) {
      return {
        tick,
        events: [],
        bulletTimeActive: false,
        bulletTimeFocus: null,
        finished: true,
      };
    }

    const dt = 1 / cfg.tps;
    const events = [];
    const warmupActive = isWarmupActive();

    tick += 1;

    // 0. Decay transient visual beams and EMP pulses from previous ticks.
    for (let i = laserBeams.length - 1; i >= 0; i--) {
      laserBeams[i].ttlTicks -= 1;
      if (laserBeams[i].ttlTicks <= 0) {
        laserBeams.splice(i, 1);
      }
    }
    for (let i = empPulses.length - 1; i >= 0; i--) {
      empPulses[i].ttlTicks -= 1;
      if (empPulses[i].ttlTicks <= 0) {
        empPulses.splice(i, 1);
      }
    }

    // 1. Update timers & sanitize incoming bot actions.
    for (let i = 0; i < tanks.length; i++) {
      const tank = tanks[i];
      if (!tank.alive) continue;

      statsByBot[tank.id].survivalTicks += 1;

      if (tank.fireCooldown > 0) tank.fireCooldown -= 1;
      if (tank.shieldGraceTicks > 0) tank.shieldGraceTicks -= 1;
      if (tank.electricGraceTicks > 0) tank.electricGraceTicks -= 1;
      const hasOverdrive = tank.overdriveTicks > 0;
      if (hasOverdrive) tank.overdriveTicks -= 1;
      stepOverdrive[i] = hasOverdrive ? 1 : 0;
      const hasAmmoBoost = tank.ammoBoostTicks > 0;
      if (hasAmmoBoost) tank.ammoBoostTicks -= 1;
      stepAmmoBoost[i] = hasAmmoBoost ? 1 : 0;
      if (tank.ammoCapBoostTicks > 0) {
        tank.ammoCapBoostTicks -= 1;
        if (tank.ammoCapBoostTicks === 0) {
          tank.maxAmmo = cfg.maxAmmo;
          if (tank.ammo > tank.maxAmmo) {
            tank.ammo = tank.maxAmmo;
          }
        }
      }
      if (tank.tacticalItemTicks > 0) {
        tank.tacticalItemTicks -= 1;
        if (tank.tacticalItemTicks === 0) {
          tank.tacticalItem = null;
        }
      }
      if (tank.cloakTicks > 0) tank.cloakTicks -= 1;
      if (tank.tauntCooldownTicks > 0) tank.tauntCooldownTicks -= 1;
      if (tank.tauntTicks > 0) {
        tank.tauntTicks -= 1;
        if (tank.tauntTicks === 0) {
          tank.tauntText = '';
        }
      }

      let action;
      if (tank.overheated) {
        action = {
          throttle: 0,
          turn: 0,
          turretTurn: null,
          aimAngle: null,
          shoot: false,
          useItem: false,
          taunt: '',
          debugDraw: [],
        };
      } else if (
        actionsByBotId &&
        Object.prototype.hasOwnProperty.call(actionsByBotId, tank.id)
      ) {
        action = sanitizeTankAction(actionsByBotId[tank.id]);
        tank.lastAction = action;
      } else {
        action = { ...tank.lastAction, shoot: false, useItem: false };
      }

      if (action.taunt) {
        applyTaunt(tank, action.taunt, events);
      }

      if (!warmupActive) {
        stepPrevX[i] = tank.x;
        stepPrevY[i] = tank.y;
        if (tank.laserCharge) {
          // Tank braces in place while locking its 4-bounce laser telegraph.
          stepAbsThrottle[i] = 0;
          stepExpectedDisp[i] = 0;
          tank.vx = 0;
          tank.vy = 0;
        } else {
          const turnSpeed = hasOverdrive ? cfg.turnSpeed * OVERDRIVE_TURN_MULTIPLIER : cfg.turnSpeed;
          const turretSpeed = hasOverdrive
            ? cfg.turretTurnSpeed * OVERDRIVE_TURN_MULTIPLIER
            : cfg.turretTurnSpeed;
          const fwdSpeed = hasOverdrive ? cfg.tankSpeed * OVERDRIVE_SPEED_MULTIPLIER : cfg.tankSpeed;
          const revSpeed = hasOverdrive ? cfg.reverseSpeed * OVERDRIVE_SPEED_MULTIPLIER : cfg.reverseSpeed;
          const hullDelta = action.turn * turnSpeed * dt;
          tank.angle = ARENA_UTILS.normalizeAngle(tank.angle + hullDelta);

          // Gyro-stabilized independent turret with seamless legacy hull-coupled fallback.
          if (action.aimAngle !== null) {
            const diff = ARENA_UTILS.angleDiff(tank.turretAngle, action.aimAngle);
            const maxStep = turretSpeed * dt;
            tank.turretAngle = ARENA_UTILS.normalizeAngle(
              tank.turretAngle + clamp(diff, -maxStep, maxStep)
            );
          } else if (action.turretTurn !== null) {
            tank.turretAngle = ARENA_UTILS.normalizeAngle(
              tank.turretAngle + action.turretTurn * turretSpeed * dt
            );
          } else {
            const coupled = ARENA_UTILS.normalizeAngle(tank.turretAngle + hullDelta);
            const alignDiff = ARENA_UTILS.angleDiff(coupled, tank.angle);
            const maxAlign = turretSpeed * dt;
            tank.turretAngle = ARENA_UTILS.normalizeAngle(
              coupled + clamp(alignDiff, -maxAlign, maxAlign)
            );
          }

          const speed = action.throttle >= 0 ? action.throttle * fwdSpeed : action.throttle * revSpeed;
          stepAbsThrottle[i] = Math.abs(action.throttle);
          stepExpectedDisp[i] = Math.abs(speed) * dt;
          tank.vx = Math.cos(tank.angle) * speed;
          tank.vy = Math.sin(tank.angle) * speed;
          tank.x += tank.vx * dt;
          tank.y += tank.vy * dt;
          resolveWallsForTank(tank, 3);
        }
      } else {
        tank.vx = 0;
        tank.vy = 0;
      }
    }

    // 2. Tank-tank separation.
    if (!warmupActive) {
      for (let i = 0; i < tanks.length; i++) {
        const a = tanks[i];
        if (!a.alive) continue;
        for (let j = i + 1; j < tanks.length; j++) {
          const b = tanks[j];
          if (!b.alive) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy);
          const minDist = a.radius + b.radius;
          if (dist < minDist) {
            const nx = dist > 1e-6 ? dx / dist : 1;
            const ny = dist > 1e-6 ? dy / dist : 0;
            const halfOverlap = (minDist - dist) * 0.5;
            a.x -= nx * halfOverlap;
            a.y -= ny * halfOverlap;
            b.x += nx * halfOverlap;
            b.y += ny * halfOverlap;
            resolveWallsForTank(a, 1);
            resolveWallsForTank(b, 1);
          }
        }
      }

      for (let i = 0; i < tanks.length; i++) {
        const tank = tanks[i];
        if (!tank.alive) continue;
        const dx = tank.x - stepPrevX[i];
        const dy = tank.y - stepPrevY[i];
        const disp = Math.sqrt(dx * dx + dy * dy);
        const botStats = statsByBot[tank.id];
        botStats.distanceTraveled += disp;
        if (stepAbsThrottle[i] > 0.3 && disp < stepExpectedDisp[i] * 0.15) {
          botStats.wallStuckTicks += 1;
        }
      }

      // 2.5 Process active tactical item activation (EMP / SHOCKWAVE — independent of firing & cooldown).
      for (let i = 0; i < tanks.length; i++) {
        const tank = tanks[i];
        if (!tank.alive || tank.overheated || !tank.tacticalItem) continue;
        const hasCmd =
          actionsByBotId && Object.prototype.hasOwnProperty.call(actionsByBotId, tank.id);
        const wantUseItem = hasCmd ? tank.lastAction.useItem : false;
        if (!wantUseItem) continue;
        const itemKind = tank.tacticalItem;
        tank.tacticalItem = null;
        tank.tacticalItemTicks = 0;
        if (itemKind === 'EMP') {
          triggerEmpPulse(tank, events);
        } else if (itemKind === 'SHOCKWAVE') {
          triggerShockwavePulse(tank, events);
        }
      }

      // 3. Advance active laser charge-ups and discharge beams whose telegraph countdown finished.
      if (laserCharges.length > 0) {
        const dueCharges = [];
        for (let cIdx = 0; cIdx < laserCharges.length; cIdx++) {
          const charge = laserCharges[cIdx];
          charge.ticksRemaining -= 1;
          if (charge.ticksRemaining <= 0) {
            dueCharges.push(charge);
          }
        }
        for (let dIdx = 0; dIdx < dueCharges.length; dIdx++) {
          const charge = dueCharges[dIdx];
          if (laserCharges.includes(charge)) {
            dischargeLaserCharge(charge, events);
          }
        }
      }

      // 3.5 Process weapon firing.
      for (let i = 0; i < tanks.length; i++) {
        const tank = tanks[i];
        if (!tank.alive || tank.overheated || tank.laserCharge) continue;
        const hasCmd =
          actionsByBotId && Object.prototype.hasOwnProperty.call(actionsByBotId, tank.id);
        const wantShoot = hasCmd ? tank.lastAction.shoot : false;
        const isLaserWeapon = tank.specialWeapon === 'LASER';
        const isBreacherWeapon = tank.specialWeapon === 'BREACHER';
        if (!wantShoot || tank.fireCooldown > 0) continue;
        if (!isLaserWeapon && !isBreacherWeapon && tank.ammo <= 0) continue;

        // Firing any weapon immediately terminates optical camouflage.
        if (tank.cloakTicks > 0) {
          tank.cloakTicks = 0;
        }

        if (isLaserWeapon) {
          tank.specialWeapon = null;
          beginLaserCharge(tank, events);
          continue;
        }

        const effectiveCooldown = computeEffectiveFireCooldown(
          cfg.fireCooldownTicks,
          Boolean(stepOverdrive[i]),
          Boolean(stepAmmoBoost[i])
        );
        tank.fireCooldown = effectiveCooldown;
        statsByBot[tank.id].shotsFired += 1;

        const fireAngle = Number.isFinite(tank.turretAngle) ? tank.turretAngle : tank.angle;

        if (isBreacherWeapon) {
          tank.specialWeapon = null;
          spawnProjectile(
            tank,
            fireAngle,
            {
              speed: BREACHER_SPEED,
              maxBounces: BREACHER_MAX_BOUNCES,
              kind: 'BREACHER',
              refundsAmmo: false,
              radius: BREACHER_RADIUS,
            },
            events
          );
          events.push({ type: 'shoot', botId: tank.id, weapon: 'BREACHER', x: tank.x, y: tank.y });
          recordPublicEvent({
            type: 'shot_fired',
            tick,
            botId: tank.id,
            weapon: 'BREACHER',
            x: tank.x,
            y: tank.y,
          });
          continue;
        }

        tank.ammo -= 1;

        if (tank.specialWeapon === 'SCATTER') {
          tank.specialWeapon = null;
          spawnProjectile(
            tank,
            fireAngle - SCATTER_SPREAD_RAD,
            { speed: cfg.bulletSpeed, maxBounces: cfg.maxBounces, kind: 'SCATTER', refundsAmmo: false },
            events
          );
          spawnProjectile(
            tank,
            fireAngle,
            { speed: cfg.bulletSpeed, maxBounces: cfg.maxBounces, kind: 'SCATTER', refundsAmmo: true },
            events
          );
          spawnProjectile(
            tank,
            fireAngle + SCATTER_SPREAD_RAD,
            { speed: cfg.bulletSpeed, maxBounces: cfg.maxBounces, kind: 'SCATTER', refundsAmmo: false },
            events
          );
          events.push({ type: 'shoot', botId: tank.id, weapon: 'SCATTER', x: tank.x, y: tank.y });
          recordPublicEvent({
            type: 'shot_fired',
            tick,
            botId: tank.id,
            weapon: 'SCATTER',
            x: tank.x,
            y: tank.y,
          });
        } else if (tank.specialWeapon === 'HOMING') {
          tank.specialWeapon = null;
          spawnProjectile(
            tank,
            fireAngle,
            {
              speed: cfg.bulletSpeed * HOMING_SPEED_MULTIPLIER,
              maxBounces: Math.min(3, cfg.maxBounces),
              kind: 'HOMING',
              refundsAmmo: true,
              radius: HOMING_RADIUS,
            },
            events
          );
          events.push({ type: 'shoot', botId: tank.id, weapon: 'HOMING', x: tank.x, y: tank.y });
          recordPublicEvent({
            type: 'shot_fired',
            tick,
            botId: tank.id,
            weapon: 'HOMING',
            x: tank.x,
            y: tank.y,
          });
        } else {
          spawnProjectile(
            tank,
            fireAngle,
            { speed: cfg.bulletSpeed, maxBounces: cfg.maxBounces, kind: 'NORMAL', refundsAmmo: true },
            events
          );
          events.push({ type: 'shoot', botId: tank.id, weapon: 'NORMAL', x: tank.x, y: tank.y });
          recordPublicEvent({
            type: 'shot_fired',
            tick,
            botId: tank.id,
            weapon: 'NORMAL',
            x: tank.x,
            y: tank.y,
          });
        }
      }
    }

    // 4. Advance active bullets.
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i];
      b.ageTicks += 1;
      b.lifeRemainingTicks -= 1;
      if (b.lifeRemainingTicks <= 0) {
        if (b.kind === 'BREACHER') {
          detonateBreacher(b, b.x, b.y, events);
        } else {
          refundBulletAmmo(b);
          if (statsByBot[b.ownerId]) {
            statsByBot[b.ownerId].shotsExpired += 1;
          }
          events.push({ type: 'bullet_despawn', bulletId: b.id, x: b.x, y: b.y });
        }
        bullets.splice(i, 1);
        continue;
      }
      if (b.kind === 'HOMING') {
        let target = null;
        let bestDistSq = Infinity;
        for (let tIdx = 0; tIdx < tanks.length; tIdx++) {
          const t = tanks[tIdx];
          if (!t.alive || t.id === b.ownerId) continue;
          if (isSameTeamAlly(b.ownerId, t)) continue;
          const dxT = t.x - b.x;
          const dyT = t.y - b.y;
          const dSq = dxT * dxT + dyT * dyT;
          if (t.cloakTicks > 0 && dSq > CLOAK_REVEAL_RADIUS * CLOAK_REVEAL_RADIUS) continue;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            target = t;
          }
        }
        if (target) {
          const desired = Math.atan2(target.y - b.y, target.x - b.x);
          const curAngle = Math.atan2(b.vy, b.vx);
          const diff = ARENA_UTILS.angleDiff(curAngle, desired);
          const maxTurn = HOMING_TURN_RATE * dt;
          const nextAngle = ARENA_UTILS.normalizeAngle(curAngle + clamp(diff, -maxTurn, maxTurn));
          b.angle = nextAngle;
          b.vx = Math.cos(nextAngle) * b.speed;
          b.vy = Math.sin(nextAngle) * b.speed;
        }
      }
      const stepDist = b.speed * dt;
      const alive = advanceBulletDistance(b, stepDist, events);
      if (!alive) {
        bullets.splice(i, 1);
      }
    }

    // 5. Power-up crate spawning and collection.
    if (!warmupActive) {
      powerupSpawnTimer -= 1;
      if (powerupSpawnTimer <= 0) {
        powerupSpawnTimer = cfg.powerupIntervalTicks;
        spawnPowerupCrate(events);
      }

      for (let pIdx = powerups.length - 1; pIdx >= 0; pIdx--) {
        const crate = powerups[pIdx];
        for (let tIdx = 0; tIdx < tanks.length; tIdx++) {
          const tank = tanks[tIdx];
          if (!tank.alive) continue;
          if (Math.hypot(tank.x - crate.x, tank.y - crate.y) <= tank.radius + 14) {
            powerups.splice(pIdx, 1);
            statsByBot[tank.id].cratesCollected += 1;
            events.push({
              type: 'powerup_pickup',
              botId: tank.id,
              kind: crate.kind,
              x: crate.x,
              y: crate.y,
            });
            recordPublicEvent({
              type: 'powerup_collected',
              tick,
              botId: tank.id,
              kind: crate.kind,
              x: crate.x,
              y: crate.y,
            });
            if (crate.kind === 'SHIELD') {
              tank.shield = true;
            } else if (
              crate.kind === 'SCATTER' ||
              crate.kind === 'LASER' ||
              crate.kind === 'HOMING' ||
              crate.kind === 'BREACHER'
            ) {
              tank.specialWeapon = crate.kind;
            } else if (crate.kind === 'OVERDRIVE') {
              tank.overdriveTicks = OVERDRIVE_TICKS;
            } else if (crate.kind === 'EMP' || crate.kind === 'SHOCKWAVE') {
              tank.tacticalItem = crate.kind;
              tank.tacticalItemTicks = TACTICAL_ITEM_TICKS;
            } else if (crate.kind === 'AMMO_BOX') {
              tank.ammoCapBoostTicks = AMMO_CAP_BOOST_TICKS;
              tank.maxAmmo = cfg.maxAmmo + AMMO_CAP_BONUS;
              tank.ammo = tank.maxAmmo;
              tank.fireCooldown = 0;
              tank.ammoBoostTicks = AMMO_BOOST_TICKS;
              events.push({
                type: 'ammo_refill',
                tankId: tank.id,
                botId: tank.id,
                x: tank.x,
                y: tank.y,
              });
              recordPublicEvent({
                type: 'ammo_refill',
                tick,
                botId: tank.id,
                x: tank.x,
                y: tank.y,
              });
            } else if (crate.kind === 'CLOAK') {
              tank.cloakTicks = CLOAK_TICKS;
              events.push({
                type: 'cloak_engage',
                tankId: tank.id,
                botId: tank.id,
                x: tank.x,
                y: tank.y,
              });
              recordPublicEvent({
                type: 'cloak_engage',
                tick,
                botId: tank.id,
                x: tank.x,
                y: tank.y,
              });
            }
            break;
          }
        }
      }

      // 6. Two-stage Sudden Death electric zone: compact ~1.2-cell duel box by 75%, then zero-collapse by 100%.
      if (tick >= suddenDeathStartTick && suddenDeathTicks > 0) {
        const wasActive = suddenDeathRect.active;
        const progress = clamp((tick - suddenDeathStartTick) / suddenDeathTicks, 0, 1);
        let left;
        let top;
        let right;
        let bottom;
        if (progress <= SD_DUEL_PHASE_FRACTION) {
          const p1 = progress / SD_DUEL_PHASE_FRACTION;
          left = suddenDeathTarget.x * p1;
          top = suddenDeathTarget.y * p1;
          const targetRight = suddenDeathTarget.x + suddenDeathTarget.width;
          const targetBottom = suddenDeathTarget.y + suddenDeathTarget.height;
          right = map.width + (targetRight - map.width) * p1;
          bottom = map.height + (targetBottom - map.height) * p1;
        } else {
          const p2 = clamp((progress - SD_DUEL_PHASE_FRACTION) / (1 - SD_DUEL_PHASE_FRACTION), 0, 1);
          const duelR = suddenDeathTarget.x + suddenDeathTarget.width;
          const duelB = suddenDeathTarget.y + suddenDeathTarget.height;
          left = suddenDeathTarget.x + (suddenDeathCollapse.x - suddenDeathTarget.x) * p2;
          top = suddenDeathTarget.y + (suddenDeathCollapse.y - suddenDeathTarget.y) * p2;
          right = duelR + (suddenDeathCollapse.x - duelR) * p2;
          bottom = duelB + (suddenDeathCollapse.y - duelB) * p2;
        }
        suddenDeathRect = {
          active: true,
          x: left,
          y: top,
          width: Math.max(0, right - left),
          height: Math.max(0, bottom - top),
        };
        if (!wasActive) {
          recordPublicEvent({
            type: 'sudden_death',
            tick,
            x: suddenDeathRect.x,
            y: suddenDeathRect.y,
            width: suddenDeathRect.width,
            height: suddenDeathRect.height,
          });
        }

        for (let tIdx = 0; tIdx < tanks.length; tIdx++) {
          const tank = tanks[tIdx];
          if (!tank.alive || tank.electricGraceTicks > 0) continue;
          if (
            tank.x < suddenDeathRect.x ||
            tank.x > suddenDeathRect.x + suddenDeathRect.width ||
            tank.y < suddenDeathRect.y ||
            tank.y > suddenDeathRect.y + suddenDeathRect.height
          ) {
            if (tank.shield) {
              tank.shield = false;
              tank.electricGraceTicks = 30;
              statsByBot[tank.id].shieldBlocks += 1;
              events.push({
                type: 'shield_break',
                botId: tank.id,
                bulletId: 'sudden-death',
                x: tank.x,
                y: tank.y,
              });
              recordPublicEvent({
                type: 'shield_break',
                tick,
                botId: tank.id,
                x: tank.x,
                y: tank.y,
              });
            } else {
              eliminateTank(
                tank,
                null,
                { selfKill: false, bounces: 0, weapon: 'SUDDEN_DEATH', cause: 'sudden_death' },
                events
              );
            }
          }
        }
      }
    }

    // 8. Aftermath window and bout completion check.
    const aliveTanks = tanks.filter((t) => t.alive);
    if (!aftermathActive) {
      let roundDecided = false;
      if (isTeamMode) {
        const aliveTeams = new Set();
        for (let i = 0; i < aliveTanks.length; i++) {
          if (aliveTanks[i].team) aliveTeams.add(aliveTanks[i].team);
        }
        roundDecided = aliveTeams.size <= 1;
      } else {
        roundDecided = roster.length >= 2 && aliveTanks.length <= 1;
      }

      if (roundDecided) {
        aftermathActive = true;
        aftermathRemainingTicks = cfg.aftermathTicks;
        if (aftermathRemainingTicks <= 0) {
          finished = true;
        }
      } else if (tick >= totalTicks) {
        finished = true;
      }
    } else {
      aftermathRemainingTicks -= 1;
      if (aftermathRemainingTicks <= 0) {
        finished = true;
      }
    }

    finalizeRoundIfNeeded();

    // 9. Bullet-Time detection when 2 hostile tanks remain and a lethal hit is < 6 ticks away.
    bulletTimeActive = false;
    bulletTimeFocus = null;
    const sameTeamPair =
      isTeamMode &&
      aliveTanks.length === 2 &&
      aliveTanks[0].team &&
      aliveTanks[0].team === aliveTanks[1].team;
    if (!finished && !warmupActive && aliveTanks.length === 2 && !sameTeamPair) {
      let closestThreat = null;
      let threatenedTank = null;
      for (let i = 0; i < aliveTanks.length; i++) {
        const tank = aliveTanks[i];
        if (tank.shield) continue;
        const threat = ARENA_UTILS.predictIncomingBullet(tank, bullets, publicMapView, 6);
        if (threat && threat.hitTick < 6) {
          if (!closestThreat || threat.hitTick < closestThreat.hitTick) {
            closestThreat = threat;
            threatenedTank = tank;
          }
        }
      }
      if (closestThreat && threatenedTank) {
        bulletTimeActive = true;
        bulletTimeFocus = {
          x: (threatenedTank.x + closestThreat.hitX) * 0.5,
          y: (threatenedTank.y + closestThreat.hitY) * 0.5,
          targetId: threatenedTank.id,
          bulletId: closestThreat.bulletId,
          hitTick: closestThreat.hitTick,
        };
      }
    }

    lastEvents = events;
    return {
      tick,
      events,
      bulletTimeActive,
      bulletTimeFocus,
      finished,
    };
  }

  function getSnapshot(options = {}) {
    const includeMap = !options || options.includeMap !== false;
    return {
      tick,
      timeRemaining: Math.max(0, (totalTicks - tick) / cfg.tps),
      totalTicks,
      warmupActive: isWarmupActive(),
      aftermathActive,
      bulletTimeActive,
      bulletTimeFocus: bulletTimeFocus ? { ...bulletTimeFocus } : null,
      suddenDeathRect: { ...suddenDeathRect },
      ...(includeMap ? { map: snapshotMapView } : {}),
      tanks: tanks.map((t) => ({
        id: t.id,
        name: t.name,
        color: t.color,
        accentColor: t.accentColor,
        chassisStyle: t.chassisStyle,
        treadStyle: t.treadStyle,
        barrelColor: t.barrelColor,
        bulletColor: t.bulletColor,
        treadColor: t.treadColor,
        x: t.x,
        y: t.y,
        vx: t.vx,
        vy: t.vy,
        angle: t.angle,
        turretAngle: t.turretAngle,
        radius: t.radius,
        alive: t.alive,
        ammo: t.ammo,
        maxAmmo: t.maxAmmo,
        fireCooldown: t.fireCooldown,
        shield: t.shield,
        specialWeapon: t.specialWeapon,
        laserChargeTicks: t.laserCharge ? t.laserCharge.ticksRemaining : 0,
        overdriveTicks: t.overdriveTicks,
        cloakTicks: t.cloakTicks,
        ammoBoostTicks: t.ammoBoostTicks,
        ammoCapBoostTicks: t.ammoCapBoostTicks,
        tacticalItem: t.tacticalItem,
        tacticalItemTicks: t.tacticalItemTicks,
        team: t.team,
        overheated: t.overheated,
        tauntText: t.tauntText,
        tauntTicks: t.tauntTicks,
        debugDraw: t.lastAction.debugDraw,
        kills: statsByBot[t.id].kills,
        deaths: statsByBot[t.id].deaths,
        selfKills: statsByBot[t.id].selfKills,
        scoreDelta: scoresDelta[t.id],
      })),
      bullets: bullets.map((b) => ({
        id: b.id,
        ownerId: b.ownerId,
        color: b.color,
        bulletColor: b.bulletColor,
        x: b.x,
        y: b.y,
        vx: b.vx,
        vy: b.vy,
        angle: b.angle,
        radius: b.radius,
        bounces: b.bounces,
        maxBounces: b.maxBounces,
        kind: b.kind,
      })),
      powerups: powerups.map((p) => ({ id: p.id, kind: p.kind, x: p.x, y: p.y })),
      laserWarnings: laserCharges.map((lc) => ({
        id: lc.id,
        ownerId: lc.ownerId,
        color: lc.color,
        points: lc.points,
        bounces: lc.bounces,
        ticksRemaining: lc.ticksRemaining,
        totalChargeTicks: lc.totalChargeTicks,
      })),
      laserBeams: laserBeams.map((lb) => ({
        id: lb.id,
        ownerId: lb.ownerId,
        color: lb.color,
        points: lb.points,
        bounces: lb.bounces,
        ttlTicks: lb.ttlTicks,
        maxTtlTicks: lb.maxTtlTicks,
      })),
      empPulses: empPulses.map((ep) => ({
        id: ep.id,
        ownerId: ep.ownerId,
        x: ep.x,
        y: ep.y,
        radius: ep.radius,
        ttlTicks: ep.ttlTicks,
        maxTtlTicks: ep.maxTtlTicks,
      })),
      events: lastEvents,
    };
  }

  function computeAwards() {
    const allStats = Object.values(statsByBot);
    const awards = [];

    const geom = allStats
      .filter((s) => s.bounceKills >= 1)
      .sort(
        (a, b) =>
          b.bounceKills - a.bounceKills ||
          b.maxKillBounces - a.maxKillBounces ||
          b.hitsLanded - a.hitsLanded
      )[0];
    if (geom) {
      awards.push({
        key: 'geometry_prof',
        title: '几何学教授',
        botId: geom.botId,
        botName: geom.name,
        value: geom.bounceKills,
        reason: `折射击杀 ${geom.bounceKills} 次（最高 ${geom.maxKillBounces} 跳）`,
      });
    }

    const boom = allStats
      .filter((s) => s.selfKills >= 1)
      .sort((a, b) => b.selfKills - a.selfKills)[0];
    if (boom) {
      awards.push({
        key: 'boomerang_master',
        title: '回旋镖大师',
        botId: boom.botId,
        botName: boom.name,
        value: boom.selfKills,
        reason: `反弹自尽 ${boom.selfKills} 次`,
      });
    }

    const eva = allStats
      .filter((s) => s.nearMisses >= 1)
      .sort((a, b) => b.nearMisses - a.nearMisses || b.survivalTicks - a.survivalTicks)[0];
    if (eva) {
      awards.push({
        key: 'evasion_god',
        title: '凌波微步',
        botId: eva.botId,
        botName: eva.name,
        value: eva.nearMisses,
        reason: `极限擦弹 ${eva.nearMisses} 次`,
      });
    }

    const storm = allStats
      .filter((s) => s.shotsFired >= 3 && s.hitsLanded / s.shotsFired < 0.35)
      .sort(
        (a, b) =>
          a.hitsLanded / a.shotsFired - b.hitsLanded / b.shotsFired ||
          b.shotsFired - a.shotsFired
      )[0];
    if (storm) {
      const pct = Math.round((storm.hitsLanded / storm.shotsFired) * 100);
      awards.push({
        key: 'stormtrooper',
        title: '人体描边大师',
        botId: storm.botId,
        botName: storm.name,
        value: storm.shotsFired,
        reason: `开火 ${storm.shotsFired} 发仅命中 ${storm.hitsLanded} 发（${pct}%）`,
      });
    }

    return awards;
  }

  function isFinished() {
    return finished;
  }

  function computePlacements() {
    if (tanks.length === 0) return;
    const ranked = tanks.map((t) => {
      const st = statsByBot[t.id];
      return {
        id: t.id,
        alive: t.alive ? 1 : 0,
        survivalTicks: st.survivalTicks,
        scoreDelta: scoresDelta[t.id] || 0,
        kills: st.kills,
      };
    });
    ranked.sort(
      (a, b) =>
        b.alive - a.alive ||
        b.survivalTicks - a.survivalTicks ||
        b.scoreDelta - a.scoreDelta ||
        b.kills - a.kills
    );
    for (let i = 0; i < ranked.length; i++) {
      const cur = ranked[i];
      if (i === 0) {
        statsByBot[cur.id].placement = 1;
      } else {
        const prev = ranked[i - 1];
        const tied =
          cur.alive === prev.alive &&
          cur.survivalTicks === prev.survivalTicks &&
          cur.scoreDelta === prev.scoreDelta &&
          cur.kills === prev.kills;
        statsByBot[cur.id].placement = tied ? statsByBot[prev.id].placement : i + 1;
      }
    }
  }

  function getResult() {
    computePlacements();
    const alive = tanks.filter((t) => t.alive);
    let winnerTeam = null;
    if (isTeamMode) {
      const aliveTeams = new Set();
      for (let i = 0; i < alive.length; i++) {
        if (alive[i].team) aliveTeams.add(alive[i].team);
      }
      if (aliveTeams.size === 1) {
        winnerTeam = [...aliveTeams][0];
      }
    }
    const hasSoleWinner = alive.length === 1 && (roster.length >= 2 || roster.length === 1);
    const winner = hasSoleWinner ? alive[0] : null;
    const isDraw = isTeamMode ? !winnerTeam : !winner;

    return {
      seed: numericSeed,
      durationTicks: tick,
      winnerId: winner ? winner.id : null,
      winnerName: winner ? winner.name : null,
      winnerTeam,
      isDraw,
      scoresDelta: { ...scoresDelta },
      statsByBot: structuredClone(statsByBot),
      awards: computeAwards(),
      killFeed: killFeed.slice(),
    };
  }

  function getMap() {
    return snapshotMapView;
  }

  return {
    shouldRequestBotDecisions,
    getPublicStateForBot,
    step,
    markBotOverheated,
    getSnapshot,
    getMap,
    isFinished,
    getResult,
  };
}
