import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { runBotBenchmark } from '../src/shared/bot-benchmark.js';
import { BUILTIN_BOTS } from '../src/shared/builtin-bots.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function compileLocalFn(code) {
  const fn = new Function(
    'state',
    'memory',
    'utils',
    `"use strict";\n${code}\nif (typeof onTick !== 'function') throw new Error('missing onTick');\nreturn onTick(state, memory, utils);`
  );
  return (state, memory, utils) => fn(state, memory, utils);
}

test('bot-benchmark.js keeps zero node:* imports for browser/Node isomorphism', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'src/shared/bot-benchmark.js'), 'utf8');
  assert.equal(/from\s+['"]node:/.test(src), false);
});

test('runBotBenchmark produces deterministic summaries and rounds across identical seeds', () => {
  const candidate = {
    id: 'cand-geom',
    name: 'CandGeom',
    color: '#22c55e',
    accentColor: '#bef264',
    code: BUILTIN_BOTS[0].code,
  };
  const opponents = [BUILTIN_BOTS[1], BUILTIN_BOTS[2]];
  const progressA = [];

  const runA = runBotBenchmark({
    candidate,
    opponents,
    compile: compileLocalFn,
    seeds: [101, 202],
    mazeScale: 'compact',
    config: { roundSeconds: 12 },
    onProgress: (info) => progressA.push(info),
  });

  const runB = runBotBenchmark({
    candidate,
    opponents,
    compile: compileLocalFn,
    seeds: [101, 202],
    mazeScale: 'compact',
    config: { roundSeconds: 12 },
  });

  assert.equal(progressA.length, 2);
  assert.deepEqual(
    progressA.map((p) => ({ done: p.done, total: p.total, seed: p.seed })),
    [
      { done: 1, total: 2, seed: 101 },
      { done: 2, total: 2, seed: 202 },
    ]
  );

  assert.equal(runA.rounds.length, 2);
  assert.equal(runA.summary.rounds, 2);
  assert.ok(runA.summary.score >= 0 && runA.summary.score <= 100);
  assert.ok(runA.summary.avgDecisionMs >= 0);
  assert.ok(runA.summary.maxDecisionMs >= runA.summary.avgDecisionMs);

  const deterministicKeys = [
    'rounds',
    'wins',
    'draws',
    'winRate',
    'avgPlacement',
    'kills',
    'deaths',
    'selfKills',
    'shotsFired',
    'shotsHit',
    'accuracy',
    'avgSurvivalSec',
    'errors',
    'score',
  ];
  for (const key of deterministicKeys) {
    assert.equal(runA.summary[key], runB.summary[key], `summary.${key} should be deterministic`);
  }
  assert.deepEqual(runA.rounds, runB.rounds);

  for (const round of runA.rounds) {
    assert.ok(Number.isInteger(round.placement) && round.placement >= 1 && round.placement <= 3);
    assert.ok(round.durationTicks > 0);
    assert.ok(round.candidateStats && typeof round.candidateStats === 'object');
  }
});

test('runBotBenchmark expands integer seed count deterministically', () => {
  const out = runBotBenchmark({
    candidate: { id: 'cand-int', name: 'IntSeeds', code: BUILTIN_BOTS[3].code },
    opponents: [BUILTIN_BOTS[1]],
    compile: compileLocalFn,
    seeds: 3,
    mazeScale: 'compact',
    config: { roundSeconds: 4 },
  });

  assert.equal(out.summary.rounds, 3);
  assert.equal(out.rounds.length, 3);
  assert.deepEqual(
    out.rounds.map((r) => r.seed),
    [101, 202, 303]
  );
  assert.ok(out.summary.score >= 0 && out.summary.score <= 100);
});

test('runBotBenchmark counts throwing bot decisions as errors without crashing and preserves score bounds', () => {
  const throwingCandidate = {
    id: 'cand-throw',
    name: 'Thrower',
    code: `function onTick(state, memory, utils) {
      throw new Error('intentional tick error');
    }`,
  };

  const out = runBotBenchmark({
    candidate: throwingCandidate,
    opponents: [BUILTIN_BOTS[1]],
    compile: compileLocalFn,
    seeds: [404],
    mazeScale: 'compact',
    config: { roundSeconds: 5 },
  });

  assert.equal(out.rounds.length, 1);
  assert.ok(out.summary.errors > 0);
  assert.ok(out.summary.score >= 0 && out.summary.score <= 100);

  // Opponent throwing must not crash the bout or penalize healthy candidate errors.
  const healthyCandidate = {
    id: 'cand-healthy',
    name: 'Healthy',
    code: `function onTick(state) {
      return { throttle: 0.4, turn: 0.2, shoot: state.tick % 20 === 0 };
    }`,
  };
  const throwingOpponent = {
    id: 'opp-throw',
    name: 'OppThrow',
    code: `function onTick() { throw new Error('opp error'); }`,
  };
  const outHealthy = runBotBenchmark({
    candidate: healthyCandidate,
    opponents: [throwingOpponent],
    compile: compileLocalFn,
    seeds: [505],
    mazeScale: 'compact',
    config: { roundSeconds: 5 },
  });

  assert.equal(outHealthy.summary.errors, 0);
  assert.ok(outHealthy.summary.score >= 0 && outHealthy.summary.score <= 100);
});

test('runBotBenchmark records deathCause and placement from simulation when candidate is eliminated', () => {
  // Candidate stands still near the outer perimeter while sudden death shrinks aggressively.
  const passiveCandidate = {
    id: 'cand-passive',
    name: 'SittingDuck',
    code: `function onTick(state, memory, utils) {
      return { throttle: 0, turn: 0, shoot: false };
    }`,
  };

  const out = runBotBenchmark({
    candidate: passiveCandidate,
    opponents: [BUILTIN_BOTS[1], BUILTIN_BOTS[2]],
    compile: compileLocalFn,
    seeds: [707, 808],
    mazeScale: 'compact',
    config: { warmupSeconds: 0, roundSeconds: 15, suddenDeathSeconds: 10 },
  });

  assert.equal(out.rounds.length, 2);
  for (const r of out.rounds) {
    assert.ok(Number.isInteger(r.placement) && r.placement >= 1 && r.placement <= 3);
    if (r.candidateStats && r.candidateStats.deaths > 0) {
      assert.ok(r.deathCause && typeof r.deathCause === 'object', 'Expected deathCause on killed round');
      assert.ok(['bullet', 'mine', 'sudden_death'].includes(r.deathCause.cause));
      assert.equal(typeof r.deathCause.tick, 'number');
    }
  }
  assert.ok(out.summary.deaths > 0);
});

test('CLI scripts/bench-bot.js runs isolated VM benchmark with @tca-meta, timeout guard, --json and --report', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tca-bench-test-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const botFile = path.join(tmpDir, 'geom-candidate.js');
  const metaHeader = JSON.stringify({
    name: '测试射手',
    color: '#38bdf8',
    accentColor: '#bae6fd',
  });
  fs.writeFileSync(botFile, `// @tca-meta ${metaHeader}\n${BUILTIN_BOTS[0].code}\n`, 'utf8');

  const { stdout } = await execFileAsync(
    process.execPath,
    ['scripts/bench-bot.js', botFile, '--seeds', '2', '--scale', 'compact', '--json'],
    { cwd: REPO_ROOT, timeout: 30000 }
  );

  const parsed = JSON.parse(stdout);
  assert.equal(parsed.candidate.name, '测试射手');
  assert.equal(parsed.candidate.color, '#38bdf8');
  assert.equal(parsed.candidate.accentColor, '#bae6fd');
  assert.equal(parsed.mazeScale, 'compact');
  assert.equal(parsed.summary.rounds, 2);
  assert.equal(parsed.rounds.length, 2);
  assert.equal(parsed.summary.errors, 0);
  assert.ok(parsed.summary.score >= 0 && parsed.summary.score <= 100);

  // Verify human-readable table output (default mode without --json/--report).
  const tableRes = await execFileAsync(
    process.execPath,
    ['scripts/bench-bot.js', botFile, '--seeds', '1', '--scale', 'compact'],
    { cwd: REPO_ROOT, timeout: 30000 }
  );
  assert.match(tableRes.stdout, /Tank Cricket Arena Bot Benchmark/);
  assert.match(tableRes.stdout, /Score\s*:/);

  // Verify package.json declares the "bench" script.
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts?.bench, 'node scripts/bench-bot.js');

  // Verify --report prints AI feedback Markdown via src/shared/battle-report.js.
  const reportRes = await execFileAsync(
    process.execPath,
    ['scripts/bench-bot.js', botFile, '--seeds', '1', '--scale', 'compact', '--report'],
    { cwd: REPO_ROOT, timeout: 30000 }
  );
  assert.match(reportRes.stdout, /坦克对战复盘与迭代任务/);
  assert.match(reportRes.stdout, /多局基准测试摘要/);
  assert.match(reportRes.stdout, /function onTick/);

  // Verify per-call VM timeout stops an infinite loop on tick 0 without hanging the CLI.
  const loopBotFile = path.join(tmpDir, 'loop-bot.js');
  fs.writeFileSync(
    loopBotFile,
    `function onTick(state) {
      if (state.tick === 0) {
        while (true) {}
      }
      return { throttle: 0.4, turn: 0.2, shoot: false };
    }\n`,
    'utf8'
  );
  const loopRes = await execFileAsync(
    process.execPath,
    ['scripts/bench-bot.js', loopBotFile, '--seeds', '1', '--scale', 'compact', '--json'],
    { cwd: REPO_ROOT, timeout: 30000 }
  );
  const loopParsed = JSON.parse(loopRes.stdout);
  assert.equal(loopParsed.candidate.name, 'loop-bot');
  assert.ok(loopParsed.summary.errors >= 1);
  assert.ok(loopParsed.summary.score >= 0 && loopParsed.summary.score <= 100);

  // Verify v2 API & VM isolation invariants inside CLI VM context.
  const v2ProbeBotFile = path.join(tmpDir, 'v2-probe-bot.js');
  fs.writeFileSync(
    v2ProbeBotFile,
    `function onTick(state, memory, utils) {
      if (utils.API_VERSION !== 2) throw new Error('bad API_VERSION');
      if (state.rules?.apiVersion !== 2) throw new Error('missing state.rules');
      if (Object.keys(utils).includes('__beginTick')) throw new Error('enumerable __beginTick');
      const left = utils.budgetLeft();
      if (!Number.isFinite(left) || left < 0 || left > 10) throw new Error('bad budgetLeft: ' + left);
      if (typeof process !== 'undefined') throw new Error('process leaked');
      try {
        ({}).constructor.constructor('return process')();
        throw new Error('eval escape succeeded');
      } catch (e) {
        if (e.message === 'eval escape succeeded') throw e;
      }
      const foe = utils.nearest(state.me, state.enemies);
      if (!foe) return { throttle: 0, turn: 0.4, shoot: false };
      const aim = utils.leadShot(state.me, foe, state.map, { bulletSpeed: state.rules.bulletSpeed, tps: state.rules.tps });
      if (aim) {
        return utils.turnToward(state.me, aim.angle, { shoot: Math.abs(utils.angleDiff(state.me.angle, aim.angle)) < 0.1 });
      }
      const wp = utils.findPath(state.me, foe, state.map)[0] || utils.findMazeNextStep(state.me, foe, state.map);
      return utils.driveTowardPoint(state.me, wp);
    }\n`,
    'utf8'
  );
  const v2ProbeRes = await execFileAsync(
    process.execPath,
    ['scripts/bench-bot.js', v2ProbeBotFile, '--seeds', '1', '--scale', 'compact', '--json'],
    { cwd: REPO_ROOT, timeout: 30000 }
  );
  const v2ProbeParsed = JSON.parse(v2ProbeRes.stdout);
  assert.equal(v2ProbeParsed.summary.errors, 0);
  assert.equal(v2ProbeParsed.summary.rounds, 1);
});
