/**
 * @fileoverview CLI benchmark runner for Tank Cricket bots using isolated `node:vm` contexts.
 *
 * Usage:
 *   node scripts/bench-bot.js <bot.js> [--seeds 20] [--scale standard] [--json] [--report]
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { runBotBenchmark } from '../src/shared/bot-benchmark.js';
import { BUILTIN_BOTS } from '../src/shared/builtin-bots.js';
import * as simulationMod from '../src/shared/simulation.js';

const VALID_SCALES = new Set(['compact', 'standard', 'spacious', 'colossal']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const TCA_META_LINE_RE = /^[ \t]*\/\/[ \t]*@tca-meta[ \t]+(\{[^\n]*\})[ \t]*(?:\n|$)/;

const VM_CALL_TIMEOUT_MS = 50;
const VM_COMPILE_TIMEOUT_MS = 100;
const MAX_MEMORY_CHARS = 65536;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GEOMETRY_UTILS_PATH = path.resolve(__dirname, '../src/shared/geometry-utils.js');

function printUsage(stream = process.stdout) {
  stream.write(
    [
      'Usage: node scripts/bench-bot.js <bot.js> [--seeds 20] [--scale standard] [--json] [--report]',
      '',
      'Options:',
      '  --seeds <n|list>   Number of deterministic seeds (default: 20) or comma-separated list',
      '  --scale <preset>   compact | standard | spacious | colossal (default: standard)',
      '  --json             Output machine-readable JSON only',
      '  --report           Output AI feedback Markdown report via battle-report.js',
      '  -h, --help         Show this help message',
      '',
    ].join('\n')
  );
}

function parseCliArgs(argv) {
  let filePath = null;
  let seeds = 20;
  let scale = 'standard';
  let json = false;
  let report = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--report') {
      report = true;
      continue;
    }
    if (arg === '--seeds' || arg.startsWith('--seeds=')) {
      const raw = arg === '--seeds' ? argv[++i] : arg.slice('--seeds='.length);
      if (raw === undefined) {
        throw new Error('Missing value for --seeds');
      }
      if (raw.includes(',')) {
        const list = raw
          .split(',')
          .map((part) => Number(part.trim()))
          .filter((n) => Number.isFinite(n));
        if (list.length === 0) {
          throw new Error(`Invalid --seeds list: ${raw}`);
        }
        seeds = list;
      } else {
        const n = Number(raw);
        if (!Number.isInteger(n) || n <= 0) {
          throw new Error(`Invalid --seeds count (expected positive integer): ${raw}`);
        }
        seeds = n;
      }
      continue;
    }
    if (arg === '--scale' || arg.startsWith('--scale=')) {
      const raw = arg === '--scale' ? argv[++i] : arg.slice('--scale='.length);
      if (!raw || !VALID_SCALES.has(raw)) {
        throw new Error(`Invalid --scale "${raw || ''}". Expected compact|standard|spacious|colossal`);
      }
      scale = raw;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (filePath !== null) {
      throw new Error(`Unexpected extra positional argument: ${arg}`);
    }
    filePath = arg;
  }

  return { filePath, seeds, scale, json, report, help };
}

function parseBotFile(resolvedPath) {
  const rawText = fs.readFileSync(resolvedPath, 'utf8');
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const stem = path.basename(resolvedPath, path.extname(resolvedPath)) || 'candidate';

  let body = normalized;
  let name = stem.slice(0, 24);
  let color = '#22c55e';
  let accentColor = '#bef264';
  let introTaunt = '';
  let killTaunt = '';

  const match = normalized.match(TCA_META_LINE_RE);
  if (match) {
    try {
      const meta = JSON.parse(match[1]);
      if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
        body = normalized.slice(match[0].length);
        if (typeof meta.name === 'string' && meta.name.trim()) {
          name = meta.name.trim().slice(0, 24);
        }
        if (typeof meta.color === 'string' && HEX_COLOR_RE.test(meta.color.trim())) {
          color = meta.color.trim().toLowerCase();
        }
        if (
          typeof meta.accentColor === 'string' &&
          HEX_COLOR_RE.test(meta.accentColor.trim())
        ) {
          accentColor = meta.accentColor.trim().toLowerCase();
        }
        if (typeof meta.introTaunt === 'string') {
          introTaunt = meta.introTaunt.trim().slice(0, 14);
        }
        if (typeof meta.killTaunt === 'string') {
          killTaunt = meta.killTaunt.trim().slice(0, 14);
        }
      }
    } catch {
      // Ignore malformed @tca-meta header and evaluate code as-is.
    }
  }

  const code = body.trimEnd();
  if (!code.trim()) {
    throw new Error(`Bot file is empty: ${resolvedPath}`);
  }

  return {
    id: 'candidate',
    name,
    color,
    accentColor,
    introTaunt,
    killTaunt,
    code,
  };
}

/**
 * Builds an isolated `node:vm` bot compiler using stripped `geometry-utils.js`,
 * JSON state/memory isolation, and per-call 50ms execution timeouts.
 *
 * @param {number} [tickBudgetMs=10]
 * @returns {{
 *   compile: (code: string, botId: string) => (state: object, memory: object, utils: object) => object,
 *   getTelemetry: (botId: string) => { decisions: number, totalDecisionMs: number, maxDecisionMs: number, overBudgetCount: number, errors: number, firstError: string | null }
 * }}
 */
function createIsolatedVmCompiler(tickBudgetMs = 10) {
  const rawGeometrySource = fs.readFileSync(GEOMETRY_UTILS_PATH, 'utf8');
  const vmGeometrySource = rawGeometrySource.replace(/^\s*export\s+/gm, '');

  const bootstrapSource = `
(function () {
  'use strict';
  const _parse = JSON.parse;
  const _stringify = JSON.stringify;
  const _keys = Object.keys;
  const _freeze = Object.freeze;
  let _prngState = 1;
  function _nextFloat() {
    _prngState = (_prngState + 0x6d2b79f5) | 0;
    let t = Math.imul(_prngState ^ (_prngState >>> 15), 1 | _prngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const _utils = createArenaUtils(_nextFloat);
  const _global = globalThis;
  let _cachedMap = null;

  function _deepFreeze(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    const keys = _keys(obj);
    for (let i = 0; i < keys.length; i++) {
      _deepFreeze(obj[keys[i]]);
    }
    return _freeze(obj);
  }

  Object.defineProperty(_global, '__inStateJson', {
    value: '',
    writable: true,
    configurable: false,
    enumerable: false,
  });
  Object.defineProperty(_global, '__inMemoryJson', {
    value: '',
    writable: true,
    configurable: false,
    enumerable: false,
  });
  Object.defineProperty(_global, '__inMapJson', {
    value: '',
    writable: true,
    configurable: false,
    enumerable: false,
  });
  Object.defineProperty(_global, '__inBudgetMs', {
    value: 5,
    writable: true,
    configurable: false,
    enumerable: false,
  });
  Object.defineProperty(_global, '__inRngSeed', {
    value: 1,
    writable: true,
    configurable: false,
    enumerable: false,
  });

  Object.defineProperty(_global, '__vmSetMap', {
    value: function __vmSetMap() {
      const mapJson = typeof _global.__inMapJson === 'string' ? _global.__inMapJson : '';
      _global.__inMapJson = '';
      _prngState = (Number(_global.__inRngSeed) || 1) >>> 0;
      _cachedMap = mapJson ? _deepFreeze(_parse(mapJson)) : null;
    },
    enumerable: false,
    writable: false,
    configurable: false,
  });

  Object.defineProperty(_global, '__vmRunTick', {
    value: function __vmRunTick() {
      const stateJson = typeof _global.__inStateJson === 'string' ? _global.__inStateJson : '{}';
      const memoryJson = typeof _global.__inMemoryJson === 'string' ? _global.__inMemoryJson : '{}';
      const budgetMs = Number(_global.__inBudgetMs) || 5;
      _global.__inStateJson = '';
      _global.__inMemoryJson = '';

      if (typeof _global.onTick !== 'function') {
        throw new Error('Bot must define function onTick(state, memory, utils)');
      }

      const state = _parse(stateJson);
      if (state && typeof state === 'object' && state.map === undefined && _cachedMap !== null) {
        state.map = _cachedMap;
      }
      const memory = _parse(memoryJson);

      if (typeof _utils.__beginTick === 'function') {
        _utils.__beginTick(budgetMs);
      }
      const rawAction = _global.onTick(state, memory, _utils);

      let nextMemoryJson = memoryJson;
      try {
        const serializedMemory = _stringify(memory);
        if (typeof serializedMemory === 'string' && serializedMemory.length <= ${MAX_MEMORY_CHARS}) {
          nextMemoryJson = serializedMemory;
        }
      } catch {
        // Keep prior JSON memory snapshot when bot writes unserializable values.
      }

      let actionJson = 'null';
      try {
        const serializedAction = _stringify(rawAction === undefined ? null : rawAction);
        actionJson = typeof serializedAction === 'string' ? serializedAction : 'null';
      } catch {
        actionJson = 'null';
      }

      return '{"action":' + actionJson + ',"memoryJson":' + _stringify(nextMemoryJson) + '}';
    },
    enumerable: false,
    writable: false,
    configurable: false,
  });
})();
`;

  const geometryScript = new vm.Script(vmGeometrySource, { filename: 'geometry-utils.vm.js' });
  const bootstrapScript = new vm.Script(bootstrapSource, { filename: 'bench-bootstrap.vm.js' });
  const setMapScript = new vm.Script('__vmSetMap()', { filename: 'bench-set-map.vm.js' });
  const tickScript = new vm.Script('__vmRunTick()', { filename: 'bench-tick.vm.js' });
  const checkOnTickScript = new vm.Script('typeof globalThis.onTick === "function"', {
    filename: 'bench-check-ontick.vm.js',
  });

  const telemetryByBot = new Map();

  function compile(code, botId) {
    const context = vm.createContext(Object.create(null), {
      name: `bench-bot-${botId}`,
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: 'afterEvaluate',
    });

    geometryScript.runInContext(context, { timeout: VM_COMPILE_TIMEOUT_MS });
    bootstrapScript.runInContext(context, { timeout: VM_COMPILE_TIMEOUT_MS });

    const userScript = new vm.Script(String(code), { filename: `bot-${botId}.js` });
    userScript.runInContext(context, { timeout: VM_CALL_TIMEOUT_MS });

    const hasOnTick = checkOnTickScript.runInContext(context, { timeout: VM_COMPILE_TIMEOUT_MS });
    if (!hasOnTick) {
      throw new Error(`Bot "${botId}" must define function onTick(state, memory, utils)`);
    }

    const telemetry = {
      decisions: 0,
      totalDecisionMs: 0,
      maxDecisionMs: 0,
      overBudgetCount: 0,
      errors: 0,
      firstError: null,
    };
    telemetryByBot.set(botId, telemetry);

    let lastMapRef = null;
    let lastMemoryRef = null;
    let vmMemoryJson = '{}';
    let roundCounter = 0;

    return function vmRunner(state, memory) {
      if (state && state.map && state.map !== lastMapRef) {
        lastMapRef = state.map;
        roundCounter += 1;
        context.__inRngSeed = roundCounter * 2654435761;
        context.__inMapJson = JSON.stringify(state.map);
        setMapScript.runInContext(context, { timeout: VM_COMPILE_TIMEOUT_MS });
      }

      if (memory !== lastMemoryRef) {
        lastMemoryRef = memory;
        try {
          vmMemoryJson = JSON.stringify(memory || {});
        } catch {
          vmMemoryJson = '{}';
        }
      }

      let stateWithoutMap = state;
      if (state && typeof state === 'object' && state.map !== undefined && lastMapRef !== null) {
        const { map: _ignored, ...rest } = state;
        stateWithoutMap = rest;
      }

      context.__inBudgetMs = tickBudgetMs;
      context.__inStateJson = JSON.stringify(stateWithoutMap || {});
      context.__inMemoryJson = vmMemoryJson;

      const t0 = performance.now();
      try {
        const packed = tickScript.runInContext(context, { timeout: VM_CALL_TIMEOUT_MS });
        const dt = Math.max(0, performance.now() - t0);
        telemetry.decisions += 1;
        telemetry.totalDecisionMs += dt;
        if (dt > telemetry.maxDecisionMs) telemetry.maxDecisionMs = dt;
        if (dt > tickBudgetMs) telemetry.overBudgetCount += 1;

        const parsed = JSON.parse(packed);
        if (typeof parsed.memoryJson === 'string') {
          vmMemoryJson = parsed.memoryJson;
        }
        return parsed.action;
      } catch (err) {
        const dt = Math.max(0, performance.now() - t0);
        telemetry.decisions += 1;
        telemetry.totalDecisionMs += dt;
        if (dt > telemetry.maxDecisionMs) telemetry.maxDecisionMs = dt;
        if (dt > tickBudgetMs) telemetry.overBudgetCount += 1;
        telemetry.errors += 1;
        if (!telemetry.firstError) {
          telemetry.firstError = err instanceof Error ? err.message : String(err);
        }
        throw err;
      }
    };
  }

  return {
    compile,
    getTelemetry(botId) {
      return telemetryByBot.get(botId) || {
        decisions: 0,
        totalDecisionMs: 0,
        maxDecisionMs: 0,
        overBudgetCount: 0,
        errors: 0,
        firstError: null,
      };
    },
  };
}

function formatDeathCauseBrief(deathCause) {
  if (!deathCause || typeof deathCause !== 'object') return '-';
  if (deathCause.selfKill) return `self(${deathCause.weapon || 'BULLET'})`;
  if (deathCause.cause === 'sudden_death') return 'sudden_death';
  if (deathCause.cause === 'mine') return `mine(${deathCause.killerName || deathCause.killerId || '?'})`;
  const b = Number(deathCause.bounces || 0);
  const killer = deathCause.killerName || deathCause.killerId || '?';
  return b > 0 ? `${killer} (${b}b)` : killer;
}

function formatSummaryTable({ candidate, mazeScale, summary, rounds }) {
  const lines = [];
  lines.push(`=== Tank Cricket Arena Bot Benchmark ===`);
  lines.push(`Candidate : ${candidate.name} (${candidate.id})`);
  lines.push(`Maze Scale: ${mazeScale} | Rounds: ${summary.rounds}`);
  lines.push('');
  lines.push(`Score     : ${summary.score.toFixed(1)} / 100`);
  lines.push(
    `Record    : ${summary.wins}W / ${summary.draws}D / ${Math.max(0, summary.rounds - summary.wins - summary.draws)}L  (Win Rate: ${(summary.winRate * 100).toFixed(1)}%, Avg Place: ${summary.avgPlacement.toFixed(2)})`
  );
  lines.push(
    `Combat    : Kills=${summary.kills}, Deaths=${summary.deaths}, SelfKills=${summary.selfKills}, Shots=${summary.shotsHit}/${summary.shotsFired} (${(summary.accuracy * 100).toFixed(1)}%)`
  );
  lines.push(
    `Runtime   : Survival=${summary.avgSurvivalSec.toFixed(1)}s, DecisionAvg=${summary.avgDecisionMs.toFixed(3)}ms, DecisionMax=${summary.maxDecisionMs.toFixed(3)}ms, Errors=${summary.errors}`
  );
  lines.push('');
  lines.push('Round | Seed   | Winner               | Place | Dur(s) | K/D | Death Cause');
  lines.push('------+--------+----------------------+-------+--------+-----+-------------------------');
  for (let i = 0; i < rounds.length; i++) {
    const r = rounds[i];
    const cs = r.candidateStats || {};
    const winner = String(r.winnerId || 'DRAW').slice(0, 20).padEnd(20);
    const kd = `${cs.kills ?? 0}/${cs.deaths ?? 0}`;
    const dur = (Number(r.durationTicks || 0) / 60).toFixed(1).padStart(6);
    lines.push(
      `${String(i + 1).padStart(5)} | ${String(r.seed).padStart(6)} | ${winner} | ${String(r.placement).padStart(5)} | ${dur} | ${kd.padEnd(3)} | ${formatDeathCauseBrief(r.deathCause)}`
    );
  }
  return lines.join('\n');
}

function buildSynthesizedReportInput({ candidate, mazeScale, summary, rounds, candidateTelemetry }) {
  const lossOrDeathRound =
    rounds.find((r) => r.deathCause) ||
    rounds.find((r) => r.winnerId !== candidate.id) ||
    rounds[0] ||
    null;

  let totalWallStuckTicks = 0;
  let totalDistance = 0;
  let totalShotsExpired = 0;
  let totalSurvivalTicks = 0;
  for (let i = 0; i < rounds.length; i++) {
    const cs = rounds[i].candidateStats;
    if (!cs) continue;
    totalWallStuckTicks += Number(cs.wallStuckTicks || 0);
    totalDistance += Number(cs.distanceTraveled || 0);
    totalShotsExpired += Number(cs.shotsExpired || 0);
    totalSurvivalTicks += Number(cs.survivalTicks || 0);
  }

  const count = Math.max(1, rounds.length);
  const aggCandidateStats = {
    botId: candidate.id,
    name: candidate.name,
    alive: summary.wins > summary.rounds / 2,
    kills: summary.kills,
    deaths: summary.deaths,
    selfKills: summary.selfKills,
    shotsFired: summary.shotsFired,
    shotsHit: summary.shotsHit,
    hitsLanded: summary.shotsHit,
    survivalTicks: Math.round(totalSurvivalTicks / count),
    wallStuckTicks: Math.round(totalWallStuckTicks / count),
    distanceTraveled: Math.round(totalDistance / count),
    shotsExpired: Math.round(totalShotsExpired / count),
    deathCause: lossOrDeathRound?.deathCause ?? null,
    placement: Math.max(1, Math.round(summary.avgPlacement || 1)),
  };

  const simConfig = { ...simulationMod.DEFAULT_SIM_CONFIG, mazeScale };
  const rules =
    typeof simulationMod.buildPublicRules === 'function'
      ? simulationMod.buildPublicRules(simConfig)
      : {
          apiVersion: 2,
          tps: simConfig.tps,
          decisionIntervalTicks: simConfig.botDecisionInterval,
          tankRadius: simConfig.tankRadius,
          tankSpeed: simConfig.tankSpeed,
          reverseSpeed: simConfig.reverseSpeed,
          turnSpeed: simConfig.turnSpeed,
          maxAmmo: simConfig.maxAmmo,
          fireCooldownTicks: simConfig.fireCooldownTicks,
          bulletSpeed: simConfig.bulletSpeed,
          bulletRadius: simConfig.bulletRadius,
          maxBounces: simConfig.maxBounces,
          bulletLifetimeTicks: simConfig.bulletLifetimeTicks,
          selfHitGraceTicks: simConfig.selfHitGraceTicks,
          mazeScale,
        };

  return {
    result: {
      seed: lossOrDeathRound?.seed ?? 101,
      durationTicks: lossOrDeathRound?.durationTicks ?? Math.round(summary.avgSurvivalSec * rules.tps),
      winnerId: summary.winRate >= 0.5 ? candidate.id : lossOrDeathRound?.winnerId ?? null,
      winnerName: summary.winRate >= 0.5 ? candidate.name : lossOrDeathRound?.winnerId ?? null,
      isDraw: summary.wins === 0 && summary.draws === summary.rounds,
      statsByBot: {
        [candidate.id]: aggCandidateStats,
      },
    },
    botTelemetry: {
      [candidate.id]: candidateTelemetry,
    },
    rules,
    focusBotId: candidate.id,
    benchmark: summary,
  };
}

async function main() {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    printUsage(process.stderr);
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    printUsage(process.stdout);
    return;
  }

  if (!args.filePath) {
    process.stderr.write('Error: Missing <bot.js> file path.\n');
    printUsage(process.stderr);
    process.exitCode = 1;
    return;
  }

  const resolvedPath = path.resolve(process.cwd(), args.filePath);
  if (!fs.existsSync(resolvedPath)) {
    process.stderr.write(`Error: Bot file not found: ${resolvedPath}\n`);
    process.exitCode = 1;
    return;
  }

  let candidate;
  try {
    candidate = parseBotFile(resolvedPath);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 1;
    return;
  }

  const tickBudgetMs = 10;
  const vmCompiler = createIsolatedVmCompiler(tickBudgetMs);

  let benchmarkOut;
  try {
    benchmarkOut = runBotBenchmark({
      candidate,
      opponents: BUILTIN_BOTS,
      compile: vmCompiler.compile,
      seeds: args.seeds,
      mazeScale: args.scale,
      tickBudgetMs,
    });
  } catch (err) {
    process.stderr.write(`Benchmark failed: ${err?.message || String(err)}\n`);
    process.exitCode = 1;
    return;
  }

  const { summary, rounds } = benchmarkOut;

  let reportObj = null;
  let reportMarkdown = null;
  let reportUnavailableNote = null;

  if (args.report) {
    try {
      const battleReportMod = await import('../src/shared/battle-report.js');
      if (
        typeof battleReportMod.buildBattleReport === 'function' &&
        typeof battleReportMod.formatReportForAi === 'function'
      ) {
        const reportInput = buildSynthesizedReportInput({
          candidate,
          mazeScale: args.scale,
          summary,
          rounds,
          candidateTelemetry: vmCompiler.getTelemetry(candidate.id),
        });
        reportObj = battleReportMod.buildBattleReport(reportInput);
        reportMarkdown = battleReportMod.formatReportForAi(reportObj, {
          code: candidate.code,
        });
      } else {
        reportUnavailableNote =
          'Note: src/shared/battle-report.js does not export buildBattleReport/formatReportForAi yet.';
      }
    } catch {
      reportUnavailableNote =
        'Note: src/shared/battle-report.js is not available yet; showing benchmark summary instead.';
    }
  }

  if (args.json) {
    const payload = {
      candidate: {
        id: candidate.id,
        name: candidate.name,
        color: candidate.color,
        accentColor: candidate.accentColor,
      },
      mazeScale: args.scale,
      summary,
      rounds,
      ...(reportObj ? { report: reportObj, reportMarkdown } : {}),
      ...(reportUnavailableNote ? { note: reportUnavailableNote } : {}),
    };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }

  if (args.report) {
    if (reportMarkdown) {
      process.stdout.write(`${reportMarkdown.trimEnd()}\n`);
      return;
    }
    if (reportUnavailableNote) {
      process.stdout.write(`${reportUnavailableNote}\n\n`);
    }
  }

  process.stdout.write(
    `${formatSummaryTable({ candidate, mazeScale: args.scale, summary, rounds })}\n`
  );
}

main();
