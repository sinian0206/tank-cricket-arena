/**
 * @fileoverview Deterministic multi-seed free-for-all benchmark runner for Tank Cricket bots.
 *
 * Pure isomorphic ESM with zero `node:*` imports so both Node CLI/tests and browser
 * Web Workers (`local-sandbox-worker.js`) run identical evaluation loops.
 */

import { createRng } from './prng.js';
import { createArenaUtils } from './geometry-utils.js';
import { BUILTIN_BOTS } from './builtin-bots.js';
import {
  createBoutSimulation,
  DEFAULT_SIM_CONFIG,
  sanitizeTankAction,
} from './simulation.js';

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function nowMs() {
  if (
    typeof globalThis.performance !== 'undefined' &&
    typeof globalThis.performance.now === 'function'
  ) {
    return globalThis.performance.now();
  }
  return Date.now();
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      deepFreeze(value[i]);
    }
  } else {
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) {
      deepFreeze(value[keys[i]]);
    }
  }
  return value;
}

/**
 * Expands an integer seed count or explicit seed array into a deterministic seed list.
 *
 * @param {number|Array<number|string>} seeds
 * @returns {Array<number|string>}
 */
function resolveSeedList(seeds) {
  if (Array.isArray(seeds)) {
    return seeds.map((s) => (typeof s === 'number' && Number.isFinite(s) ? Math.floor(s) : s));
  }
  const count = seeds === undefined || seeds === null ? 8 : Math.floor(Number(seeds));
  if (!Number.isFinite(count) || count <= 0) {
    return [];
  }
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = (i + 1) * 101;
  }
  return out;
}

/**
 * Computes fallback placement (1 = best, ties share better rank) when simulation stats
 * do not carry an explicit `placement` field.
 *
 * @param {object} result
 * @param {string} botId
 * @returns {number}
 */
function resolvePlacement(result, botId) {
  const statsMap = result?.statsByBot || {};
  const own = statsMap[botId];
  if (own && Number.isFinite(own.placement)) {
    return own.placement;
  }

  const allStats = Object.values(statsMap);
  if (allStats.length === 0) {
    return 1;
  }

  const sorted = allStats.slice().sort((a, b) => {
    const aliveA = a?.alive ? 1 : 0;
    const aliveB = b?.alive ? 1 : 0;
    if (aliveA !== aliveB) return aliveB - aliveA;
    const survA = Number(a?.survivalTicks || 0);
    const survB = Number(b?.survivalTicks || 0);
    if (survA !== survB) return survB - survA;
    const killsA = Number(a?.kills || 0);
    const killsB = Number(b?.kills || 0);
    if (killsA !== killsB) return killsB - killsA;
    return Number(a?.deaths || 0) - Number(b?.deaths || 0);
  });

  let rank = 1;
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      const sameTier =
        Boolean(prev?.alive) === Boolean(curr?.alive) &&
        Number(prev?.survivalTicks || 0) === Number(curr?.survivalTicks || 0) &&
        Number(prev?.kills || 0) === Number(curr?.kills || 0) &&
        Number(prev?.deaths || 0) === Number(curr?.deaths || 0);
      if (!sameTier) {
        rank = i + 1;
      }
    }
    if (sorted[i]?.botId === botId) {
      return rank;
    }
  }
  return sorted.length;
}

/**
 * Computes the weighted 0–100 composite benchmark score:
 * 45% winRate + 25% placement + 15% K/D + 10% accuracy + 5% errorFree.
 *
 * @param {object} metrics
 * @returns {number}
 */
function computeCompositeScore({
  rounds,
  winRate,
  avgPlacement,
  combatantCount,
  kills,
  deaths,
  accuracy,
  errors,
}) {
  if (rounds <= 0) {
    return 0;
  }
  const winScore = clamp(winRate, 0, 1);
  const placementScore =
    combatantCount > 1
      ? clamp((combatantCount - avgPlacement) / (combatantCount - 1), 0, 1)
      : 1;
  const kdRatio = kills / Math.max(1, deaths);
  const kdScore = clamp(kdRatio / 2.5, 0, 1);
  const accuracyScore = clamp(accuracy, 0, 1);
  const errorFreeScore =
    errors === 0 ? 1 : Math.max(0, 1 - errors / Math.max(1, rounds));

  const raw =
    45 * winScore +
    25 * placementScore +
    15 * kdScore +
    10 * accuracyScore +
    5 * errorFreeScore;

  return Math.round(clamp(raw, 0, 100) * 10) / 10;
}

/**
 * Runs a deterministic multi-seed free-for-all benchmark of `candidate` against `opponents`.
 *
 * @param {{
 *   candidate: { id?: string, name?: string, color?: string, accentColor?: string, introTaunt?: string, killTaunt?: string, code: string },
 *   opponents?: Array<{ id?: string, name?: string, color?: string, accentColor?: string, introTaunt?: string, killTaunt?: string, code: string }>,
 *   compile: (code: string, botId: string) => (state: object, memory: object, utils: object) => object,
 *   seeds?: number | Array<number | string>,
 *   mazeScale?: 'compact' | 'standard' | 'spacious' | 'colossal',
 *   config?: object,
 *   tickBudgetMs?: number,
 *   onProgress?: ((info: { done: number, total: number, seed: number | string, round: object }) => void) | null
 * }} options Benchmark configuration.
 * @returns {{
 *   summary: {
 *     rounds: number,
 *     wins: number,
 *     draws: number,
 *     winRate: number,
 *     avgPlacement: number,
 *     kills: number,
 *     deaths: number,
 *     selfKills: number,
 *     shotsFired: number,
 *     shotsHit: number,
 *     accuracy: number,
 *     avgSurvivalSec: number,
 *     avgDecisionMs: number,
 *     maxDecisionMs: number,
 *     errors: number,
 *     score: number
 *   },
 *   rounds: Array<{
 *     seed: number | string,
 *     winnerId: string | null,
 *     placement: number,
 *     durationTicks: number,
 *     candidateStats: object | null,
 *     deathCause: object | null
 *   }>
 * }} Benchmark summary and per-round details.
 */
export function runBotBenchmark(options = {}) {
  const {
    candidate,
    opponents = BUILTIN_BOTS,
    compile,
    seeds = 8,
    mazeScale,
    config = {},
    tickBudgetMs = 10,
    onProgress = null,
  } = options || {};

  if (!candidate || typeof candidate !== 'object') {
    throw new TypeError('runBotBenchmark requires a candidate bot object');
  }
  if (typeof compile !== 'function') {
    throw new TypeError('runBotBenchmark requires a compile(code, botId) function');
  }

  const resolvedMazeScale =
    mazeScale !== undefined && mazeScale !== null
      ? mazeScale
      : config?.mazeScale ?? DEFAULT_SIM_CONFIG.mazeScale ?? 'standard';

  const simConfig = {
    ...DEFAULT_SIM_CONFIG,
    ...(config && typeof config === 'object' ? config : {}),
    mazeScale: resolvedMazeScale,
  };

  const budget = Number.isFinite(Number(tickBudgetMs)) && Number(tickBudgetMs) > 0
    ? Number(tickBudgetMs)
    : 10;

  const candidateId =
    typeof candidate.id === 'string' && candidate.id.trim()
      ? candidate.id.trim()
      : 'candidate';

  const combatantSpecs = [
    {
      id: candidateId,
      name:
        typeof candidate.name === 'string' && candidate.name.trim()
          ? candidate.name.trim()
          : candidateId,
      color: typeof candidate.color === 'string' && candidate.color ? candidate.color : '#22c55e',
      accentColor:
        typeof candidate.accentColor === 'string' && candidate.accentColor
          ? candidate.accentColor
          : '#bef264',
      introTaunt: typeof candidate.introTaunt === 'string' ? candidate.introTaunt : '',
      killTaunt: typeof candidate.killTaunt === 'string' ? candidate.killTaunt : '',
      code: typeof candidate.code === 'string' ? candidate.code : '',
      isCandidate: true,
    },
  ];

  const oppList = Array.isArray(opponents) ? opponents : BUILTIN_BOTS;
  const usedIds = new Set([candidateId]);
  for (let i = 0; i < oppList.length; i++) {
    const opp = oppList[i];
    if (!opp || typeof opp !== 'object') continue;
    let oppId =
      typeof opp.id === 'string' && opp.id.trim() ? opp.id.trim() : `opponent-${i + 1}`;
    if (usedIds.has(oppId)) {
      let suffix = 2;
      while (usedIds.has(`${oppId}-${suffix}`)) {
        suffix += 1;
      }
      oppId = `${oppId}-${suffix}`;
    }
    usedIds.add(oppId);

    combatantSpecs.push({
      id: oppId,
      name: typeof opp.name === 'string' && opp.name.trim() ? opp.name.trim() : oppId,
      color: typeof opp.color === 'string' && opp.color ? opp.color : '#38bdf8',
      accentColor:
        typeof opp.accentColor === 'string' && opp.accentColor ? opp.accentColor : '#bae6fd',
      introTaunt: typeof opp.introTaunt === 'string' ? opp.introTaunt : '',
      killTaunt: typeof opp.killTaunt === 'string' ? opp.killTaunt : '',
      code: typeof opp.code === 'string' ? opp.code : '',
      isCandidate: false,
    });
  }

  // Compile all runners upfront; compile errors surface cleanly before running rounds.
  const compiledRunners = combatantSpecs.map((spec) => {
    const runner = compile(spec.code, spec.id);
    if (typeof runner !== 'function') {
      throw new TypeError(`compile() must return a function for bot "${spec.id}"`);
    }
    return runner;
  });

  const simRoster = combatantSpecs.map(({ code, isCandidate, ...meta }) => meta);
  const seedList = resolveSeedList(seeds);

  const tps = Number(simConfig.tps) > 0 ? Number(simConfig.tps) : 60;
  const maxSafetyTicks = Math.max(
    1000,
    Math.round(
      ((Number(simConfig.warmupSeconds) || 0) + (Number(simConfig.roundSeconds) || 75) + 5) * tps
    ) +
      (Number(simConfig.aftermathTicks) || 45) +
      120
  );

  const rounds = [];
  let wins = 0;
  let draws = 0;
  let sumPlacement = 0;
  let kills = 0;
  let deaths = 0;
  let selfKills = 0;
  let shotsFired = 0;
  let shotsHit = 0;
  let totalSurvivalTicks = 0;
  let candidateDecisions = 0;
  let candidateTotalDecisionMs = 0;
  let candidateMaxDecisionMs = 0;
  let errors = 0;

  for (let roundIdx = 0; roundIdx < seedList.length; roundIdx++) {
    const seed = seedList[roundIdx];
    const sim = createBoutSimulation(simConfig, simRoster, seed);

    // Freeze one immutable map view per round so `WeakMap` path/ray caches stay warm
    // across ticks while untrusted bots cannot mutate shared maze geometry.
    const initialPublic = sim.getPublicStateForBot(candidateId, { includeMap: true });
    const cachedMap = initialPublic?.map
      ? deepFreeze(structuredClone(initialPublic.map))
      : null;

    const roundBots = combatantSpecs.map((spec, idx) => {
      const numericSeed =
        typeof seed === 'number' && Number.isFinite(seed) ? Math.floor(seed) : roundIdx + 1;
      const botRng = createRng((numericSeed ^ ((idx + 1) * 0x9e3779b9)) >>> 0);
      return {
        id: spec.id,
        isCandidate: spec.isCandidate,
        runner: compiledRunners[idx],
        memory: {},
        utils: createArenaUtils(() => botRng.nextFloat()),
      };
    });

    let safetyTicks = 0;
    while (!sim.isFinished() && safetyTicks < maxSafetyTicks) {
      const actionsByBotId = {};
      if (sim.shouldRequestBotDecisions()) {
        for (let bIdx = 0; bIdx < roundBots.length; bIdx++) {
          const bot = roundBots[bIdx];
          const publicState = sim.getPublicStateForBot(bot.id, { includeMap: false });
          if (!publicState?.me?.alive) {
            continue;
          }
          if (!publicState.map && cachedMap) {
            publicState.map = cachedMap;
          }

          let rawAction = null;
          const startedAt = nowMs();
          if (typeof bot.utils.__beginTick === 'function') {
            bot.utils.__beginTick(budget);
          }
          try {
            rawAction = bot.runner(publicState, bot.memory, bot.utils);
          } catch {
            if (bot.isCandidate) {
              errors += 1;
            }
            rawAction = { throttle: 0, turn: 0, shoot: false };
          }
          const decisionMs = Math.max(0, nowMs() - startedAt);

          if (bot.isCandidate) {
            candidateDecisions += 1;
            candidateTotalDecisionMs += decisionMs;
            if (decisionMs > candidateMaxDecisionMs) {
              candidateMaxDecisionMs = decisionMs;
            }
          }

          actionsByBotId[bot.id] = sanitizeTankAction(rawAction);
        }
      }
      sim.step(actionsByBotId);
      safetyTicks += 1;
    }

    const result = sim.getResult();
    const candidateStats = result?.statsByBot?.[candidateId] ?? null;
    const placement = resolvePlacement(result, candidateId);
    const deathCause = candidateStats?.deathCause ?? null;

    if (result?.winnerId === candidateId) {
      wins += 1;
    } else if (result?.isDraw || result?.winnerId == null) {
      draws += 1;
    }

    sumPlacement += placement;
    if (candidateStats) {
      kills += Number(candidateStats.kills || 0);
      deaths += Number(candidateStats.deaths || 0);
      selfKills += Number(candidateStats.selfKills || 0);
      shotsFired += Number(candidateStats.shotsFired || 0);
      shotsHit += Number(candidateStats.shotsHit ?? candidateStats.hitsLanded ?? 0);
      totalSurvivalTicks += Number(candidateStats.survivalTicks || 0);
    }

    const roundEntry = {
      seed,
      winnerId: result?.winnerId ?? null,
      placement,
      durationTicks: Number(result?.durationTicks ?? 0),
      candidateStats,
      deathCause,
    };
    rounds.push(roundEntry);

    if (typeof onProgress === 'function') {
      onProgress({
        done: roundIdx + 1,
        total: seedList.length,
        seed,
        round: roundEntry,
      });
    }
  }

  const totalRounds = rounds.length;
  const winRate = totalRounds > 0 ? wins / totalRounds : 0;
  const avgPlacement = totalRounds > 0 ? sumPlacement / totalRounds : 0;
  const accuracy = shotsFired > 0 ? clamp(shotsHit / shotsFired, 0, 1) : 0;
  const avgSurvivalSec = totalRounds > 0 ? totalSurvivalTicks / tps / totalRounds : 0;
  const avgDecisionMs =
    candidateDecisions > 0 ? candidateTotalDecisionMs / candidateDecisions : 0;

  const score = computeCompositeScore({
    rounds: totalRounds,
    winRate,
    avgPlacement,
    combatantCount: combatantSpecs.length,
    kills,
    deaths,
    accuracy,
    errors,
  });

  return {
    summary: {
      rounds: totalRounds,
      wins,
      draws,
      winRate,
      avgPlacement,
      kills,
      deaths,
      selfKills,
      shotsFired,
      shotsHit,
      accuracy,
      avgSurvivalSec,
      avgDecisionMs,
      maxDecisionMs: candidateMaxDecisionMs,
      errors,
      score,
    },
    rounds,
  };
}
