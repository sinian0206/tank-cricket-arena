import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildBattleReport,
  formatReportForAi,
} from '../src/shared/battle-report.js';
import {
  createBoutSimulation,
  DEFAULT_SIM_CONFIG,
} from '../src/shared/simulation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BATTLE_REPORT_PATH = path.resolve(__dirname, '../src/shared/battle-report.js');

function makeBaseResult(focusPatch = {}, otherPatch = {}, resultOverrides = {}) {
  const focus = {
    botId: 'draft-player',
    name: '测试战车',
    alive: false,
    kills: 1,
    deaths: 1,
    selfKills: 0,
    shotsFired: 6,
    shotsHit: 2,
    hitsLanded: 2,
    survivalTicks: 900,
    wallStuckTicks: 30,
    distanceTraveled: 1400,
    shotsExpired: 3,
    placement: 2,
    deathCause: null,
    ...focusPatch,
  };
  const other = {
    botId: 'builtin-geometry',
    name: '几何学助教',
    alive: true,
    kills: 1,
    deaths: 0,
    selfKills: 0,
    shotsFired: 8,
    shotsHit: 3,
    hitsLanded: 3,
    survivalTicks: 945,
    wallStuckTicks: 10,
    distanceTraveled: 1850,
    shotsExpired: 4,
    placement: 1,
    deathCause: null,
    ...otherPatch,
  };

  return {
    seed: 42,
    durationTicks: 945,
    winnerId: other.botId,
    winnerName: other.name,
    isDraw: false,
    scoresDelta: { [focus.botId]: 1, [other.botId]: 4 },
    statsByBot: {
      [focus.botId]: focus,
      [other.botId]: other,
    },
    awards: [],
    killFeed: [],
    ...resultOverrides,
  };
}

describe('battle-report.js isomorphic & structure', () => {
  it('contains zero node:* imports and computes win/loss/draw outcomes accurately', () => {
    const source = fs.readFileSync(BATTLE_REPORT_PATH, 'utf8');
    assert.doesNotMatch(source, /['"]node:/, 'src/shared/battle-report.js must not import node:* modules');

    const winResult = makeBaseResult(
      { alive: true, kills: 2, deaths: 0, placement: 1, shotsFired: 6, shotsHit: 3 },
      { alive: false, kills: 0, deaths: 1, placement: 2 },
      { winnerId: 'draft-player', winnerName: '测试战车', isDraw: false }
    );
    const winReport = buildBattleReport({
      result: winResult,
      botTelemetry: {
        'draft-player': {
          decisions: 100,
          totalDecisionMs: 42.5,
          maxDecisionMs: 1.4,
          overBudgetCount: 0,
          errors: 0,
        },
      },
      rules: { tps: 60 },
      focusBotId: 'draft-player',
    });

    assert.equal(winReport.focusBotId, 'draft-player');
    assert.equal(winReport.outcome, 'win');
    assert.equal(winReport.metrics.placement, 1);
    assert.equal(winReport.metrics.kills, 2);
    assert.equal(winReport.metrics.accuracy, 0.5);
    assert.equal(winReport.metrics.survivalSec, 15);
    assert.equal(winReport.metrics.avgDecisionMs, 0.425);
    assert.equal(winReport.metrics.maxDecisionMs, 1.4);
    assert.equal(winReport.perBot.length, 2);
    assert.equal(winReport.perBot[0].id, 'draft-player');
    assert.equal(winReport.perBot[0].placement, 1);
    assert.equal(winReport.insights.length, 0);

    const drawResult = makeBaseResult(
      { alive: true, kills: 1, deaths: 0, placement: 1, shotsFired: 6, shotsHit: 2 },
      { alive: true, kills: 1, deaths: 0, placement: 1 },
      { winnerId: null, winnerName: null, isDraw: true }
    );
    const drawReport = buildBattleReport({ result: drawResult, focusBotId: 'draft-player' });
    assert.equal(drawReport.outcome, 'draw');

    const lossResult = makeBaseResult();
    const lossReport = buildBattleReport({ result: lossResult, focusBotId: 'draft-player' });
    assert.equal(lossReport.outcome, 'loss');
  });
});

describe('battle-report.js all 12 insight rules & boundaries', () => {
  const seenCodes = new Set();

  function assertInsightPresent(report, code, expectedSeverity) {
    const match = report.insights.find((item) => item.code === code);
    assert.ok(match, `Expected insight ${code}, got [${report.insights.map((i) => i.code).join(', ')}]`);
    if (expectedSeverity) {
      assert.equal(match.severity, expectedSeverity);
    } else {
      assert.ok(['critical', 'warn', 'info'].includes(match.severity));
    }
    assert.match(match.message, /[\u4e00-\u9fff]/, `${code} message must be in Chinese`);
    assert.ok(match.suggestion && match.suggestion.length > 10, `${code} must include concrete suggestion`);
    assert.match(
      match.suggestion,
      /utils\.|state\.rules/,
      `${code} suggestion must reference concrete Bot API v2 utils or rules`
    );
    seenCodes.add(code);
    return match;
  }

  it('triggers SELF_KILL, DIED_TO_RICOCHET, DIED_TO_DIRECT_SHOT, DIED_TO_MINE, DIED_IN_SUDDEN_DEATH', () => {
    const selfKillReport = buildBattleReport({
      result: makeBaseResult({
        selfKills: 1,
        deathCause: {
          cause: 'bullet',
          killerId: 'draft-player',
          killerName: '测试战车',
          selfKill: true,
          bounces: 2,
          weapon: 'NORMAL',
          tick: 320,
        },
      }),
      focusBotId: 'draft-player',
    });
    const sk = assertInsightPresent(selfKillReport, 'SELF_KILL', 'critical');
    assert.match(sk.suggestion, /simulateBullet/);
    assert.match(sk.suggestion, /avoidSelfHit/);

    const ricochetReport = buildBattleReport({
      result: makeBaseResult({
        deathCause: {
          cause: 'bullet',
          killerId: 'builtin-geometry',
          killerName: '几何学助教',
          selfKill: false,
          bounces: 2,
          weapon: 'NORMAL',
          tick: 410,
        },
      }),
      focusBotId: 'draft-player',
    });
    const ric = assertInsightPresent(ricochetReport, 'DIED_TO_RICOCHET', 'critical');
    assert.match(ric.suggestion, /threatAt/);

    const directReport = buildBattleReport({
      result: makeBaseResult({
        deathCause: {
          cause: 'bullet',
          killerId: 'builtin-berserker',
          killerName: '莽夫推土机',
          selfKill: false,
          bounces: 0,
          weapon: 'LASER',
          tick: 240,
        },
      }),
      focusBotId: 'draft-player',
    });
    assertInsightPresent(directReport, 'DIED_TO_DIRECT_SHOT', 'warn');

    const mineReport = buildBattleReport({
      result: makeBaseResult({
        deathCause: {
          cause: 'mine',
          killerId: 'builtin-camper',
          killerName: '转角老六',
          selfKill: false,
          bounces: 0,
          weapon: 'MINE',
          tick: 600,
        },
      }),
      focusBotId: 'draft-player',
    });
    assertInsightPresent(mineReport, 'DIED_TO_MINE', 'warn');

    const sdReport = buildBattleReport({
      result: makeBaseResult({
        deathCause: {
          cause: 'sudden_death',
          killerId: null,
          killerName: null,
          selfKill: false,
          bounces: 0,
          weapon: 'SUDDEN_DEATH',
          tick: 3600,
        },
      }),
      focusBotId: 'draft-player',
    });
    const sd = assertInsightPresent(sdReport, 'DIED_IN_SUDDEN_DEATH', 'critical');
    assert.match(sd.suggestion, /findPath/);
  });

  it('triggers WALL_STUCK, LOW_ACCURACY, NEVER_FIRED, OVER_BUDGET, RUNTIME_ERRORS, PASSIVE_SURVIVOR, BENCH_LOW_WIN_RATE', () => {
    // WALL_STUCK boundary: 180 ticks @ 60 tps = 3.0s (no trigger), 181 ticks (> 3s) triggers
    const exactBoundary = buildBattleReport({
      result: makeBaseResult({ wallStuckTicks: 180 }),
      rules: { tps: 60 },
      focusBotId: 'draft-player',
    });
    assert.equal(exactBoundary.insights.some((i) => i.code === 'WALL_STUCK'), false);

    const stuckReport = buildBattleReport({
      result: makeBaseResult({ wallStuckTicks: 240 }),
      rules: { tps: 60 },
      focusBotId: 'draft-player',
    });
    const ws = assertInsightPresent(stuckReport, 'WALL_STUCK', 'warn');
    assert.match(ws.suggestion, /findPath/);
    assert.match(ws.suggestion, /wallDistance/);

    // LOW_ACCURACY boundary: 4 shots with 0% does NOT trigger LOW_ACCURACY; 5 shots with 0% DOES
    const fourShots = buildBattleReport({
      result: makeBaseResult({ shotsFired: 4, shotsHit: 0, hitsLanded: 0 }),
      focusBotId: 'draft-player',
    });
    assert.equal(fourShots.insights.some((i) => i.code === 'LOW_ACCURACY'), false);

    const lowAccReport = buildBattleReport({
      result: makeBaseResult({ shotsFired: 10, shotsHit: 1, hitsLanded: 1 }),
      focusBotId: 'draft-player',
    });
    const la = assertInsightPresent(lowAccReport, 'LOW_ACCURACY', 'warn');
    assert.match(la.suggestion, /leadShot/);

    // NEVER_FIRED
    const neverFiredReport = buildBattleReport({
      result: makeBaseResult({ shotsFired: 0, shotsHit: 0, hitsLanded: 0, kills: 0, survivalTicks: 300 }),
      focusBotId: 'draft-player',
    });
    assertInsightPresent(neverFiredReport, 'NEVER_FIRED', 'warn');

    // OVER_BUDGET & RUNTIME_ERRORS
    const runtimeReport = buildBattleReport({
      result: makeBaseResult(),
      botTelemetry: {
        'draft-player': {
          decisions: 80,
          totalDecisionMs: 220,
          maxDecisionMs: 9.4,
          overBudgetCount: 4,
          errors: 2,
          firstError: 'Cannot read properties of undefined (reading x)',
        },
      },
      focusBotId: 'draft-player',
    });
    const ob = assertInsightPresent(runtimeReport, 'OVER_BUDGET', 'critical');
    assert.match(ob.suggestion, /budgetLeft/);
    assertInsightPresent(runtimeReport, 'RUNTIME_ERRORS', 'critical');

    // PASSIVE_SURVIVOR
    const passiveReport = buildBattleReport({
      result: makeBaseResult(
        { alive: true, kills: 0, deaths: 0, shotsFired: 2, shotsHit: 0, hitsLanded: 0, survivalTicks: 2400 },
        { alive: true, kills: 0, deaths: 0, shotsFired: 2, survivalTicks: 2400 },
        { winnerId: null, isDraw: true }
      ),
      focusBotId: 'draft-player',
    });
    assertInsightPresent(passiveReport, 'PASSIVE_SURVIVOR', 'info');

    // BENCH_LOW_WIN_RATE
    const benchLowReport = buildBattleReport({
      result: makeBaseResult(),
      focusBotId: 'draft-player',
      benchmark: {
        rounds: 8,
        wins: 1,
        draws: 0,
        winRate: 0.125,
        avgPlacement: 3.5,
        kills: 4,
        deaths: 7,
        selfKills: 0,
        shotsFired: 40,
        shotsHit: 5,
        accuracy: 0.125,
        avgSurvivalSec: 18.2,
        avgDecisionMs: 0.85,
        maxDecisionMs: 2.1,
        errors: 0,
        score: 26.4,
      },
    });
    assertInsightPresent(benchLowReport, 'BENCH_LOW_WIN_RATE');

    const benchOkReport = buildBattleReport({
      result: makeBaseResult(),
      focusBotId: 'draft-player',
      benchmark: {
        rounds: 8,
        wins: 4,
        draws: 0,
        winRate: 0.5,
        avgPlacement: 1.75,
        kills: 14,
        deaths: 4,
        selfKills: 0,
        shotsFired: 48,
        shotsHit: 18,
        accuracy: 0.375,
        avgSurvivalSec: 32.1,
        avgDecisionMs: 0.92,
        maxDecisionMs: 2.3,
        errors: 0,
        score: 68.5,
      },
    });
    assert.equal(benchOkReport.insights.some((i) => i.code === 'BENCH_LOW_WIN_RATE'), false);

    assert.equal(seenCodes.size, 12, 'All 12 required insight codes must be verified');
  });
});

describe('formatReportForAi Markdown generation', () => {
  it('produces Markdown containing instructions, metrics table, death cause, insights, benchmark, and fenced code', () => {
    const report = buildBattleReport({
      result: makeBaseResult({
        selfKills: 1,
        wallStuckTicks: 240,
        deathCause: {
          cause: 'bullet',
          killerId: 'draft-player',
          killerName: '测试战车',
          selfKill: true,
          bounces: 1,
          weapon: 'NORMAL',
          tick: 420,
        },
      }),
      botTelemetry: {
        'draft-player': {
          decisions: 60,
          totalDecisionMs: 48,
          maxDecisionMs: 3.1,
          overBudgetCount: 0,
          errors: 0,
        },
      },
      focusBotId: 'draft-player',
      benchmark: {
        rounds: 8,
        wins: 1,
        draws: 1,
        winRate: 0.125,
        avgPlacement: 3.1,
        kills: 5,
        deaths: 6,
        selfKills: 1,
        shotsFired: 50,
        shotsHit: 10,
        accuracy: 0.2,
        avgSurvivalSec: 21.5,
        avgDecisionMs: 0.8,
        maxDecisionMs: 3.1,
        errors: 0,
        score: 31.2,
      },
    });

    const sampleCode = 'function onTick(state, memory, utils) {\n  return { throttle: 1, turn: 0, shoot: true };\n}';
    const md = formatReportForAi(report, { code: sampleCode, promptVersion: 2 });

    assert.match(md, /function onTick\(state, memory, utils\)/);
    assert.match(md, /\[CRITICAL\]/);
    assert.match(md, /\| 指标 \| 数值 \|/);
    assert.match(md, /SELF_KILL/);
    assert.match(md, /WALL_STUCK/);
    assert.match(md, /BENCH_LOW_WIN_RATE/);
    assert.match(md, /阵亡原因/);
    assert.match(md, /基准测试/);
    assert.match(md, /31\.2 \/ 100/);
    assert.match(md, /```js\nfunction onTick\(state, memory, utils\)/);

    // Without benchmark, benchmark section is omitted
    const reportNoBench = buildBattleReport({
      result: makeBaseResult(),
      focusBotId: 'draft-player',
    });
    const mdNoBench = formatReportForAi(reportNoBench, { code: sampleCode });
    assert.doesNotMatch(mdNoBench, /## 多局基准测试摘要/);
  });

  it('integrates cleanly with real createBoutSimulation getResult() telemetry and state.rules', () => {
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        roundSeconds: 6,
        suddenDeathSeconds: 0,
        aftermathTicks: 0,
        cols: 4,
        rows: 3,
        cellSize: 80,
      },
      [
        { id: 'draft-player', name: 'WallPusher' },
        { id: 'opponent-1', name: 'IdleTarget' },
      ],
      77
    );

    const rules = sim.getPublicStateForBot('draft-player', { includeMap: false }).rules;
    while (!sim.isFinished()) {
      const actions = {};
      if (sim.shouldRequestBotDecisions()) {
        actions['draft-player'] = { throttle: 1, turn: 0, shoot: false };
        actions['opponent-1'] = { throttle: 0, turn: 0, shoot: false };
      }
      sim.step(actions);
    }

    const result = sim.getResult();
    const report = buildBattleReport({
      result,
      botTelemetry: {
        'draft-player': {
          decisions: 180,
          totalDecisionMs: 12,
          maxDecisionMs: 0.4,
          overBudgetCount: 0,
          errors: 0,
        },
      },
      rules,
      focusBotId: 'draft-player',
    });

    assert.equal(report.focusBotId, 'draft-player');
    assert.equal(report.outcome, 'draw');
    assert.ok(report.metrics.wallStuckSec > 3, 'Expected full-throttle wall push to trigger >3s wallStuckSec');
    assert.ok(report.insights.some((i) => i.code === 'WALL_STUCK'));
    assert.ok(report.insights.some((i) => i.code === 'NEVER_FIRED'));
    assert.ok(report.insights.some((i) => i.code === 'PASSIVE_SURVIVOR'));

    const md = formatReportForAi(report, { code: 'function onTick(state, memory, utils) { return { throttle: 1, turn: 0, shoot: false }; }' });
    assert.match(md, /WALL_STUCK/);
    assert.match(md, /WallPusher/);
  });
});
