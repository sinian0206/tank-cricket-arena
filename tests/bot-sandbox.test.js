import test from 'node:test';
import assert from 'node:assert/strict';
import { createBotSandbox } from '../src/server/bot-sandbox.js';

function createSampleState(overrides = {}) {
  const cellSize = 80;
  const cols = 3;
  const rows = 3;
  const width = cols * cellSize;
  const height = rows * cellSize;
  const openNeighbors = [];
  for (let r = 0; r < rows; r++) {
    const row = [];
    for (let c = 0; c < cols; c++) {
      const nbs = [];
      if (r > 0) nbs.push({ r: r - 1, c });
      if (r < rows - 1) nbs.push({ r: r + 1, c });
      if (c > 0) nbs.push({ r, c: c - 1 });
      if (c < cols - 1) nbs.push({ r, c: c + 1 });
      row.push(nbs);
    }
    openNeighbors.push(row);
  }
  return {
    tick: 2,
    timeRemaining: 70,
    suddenDeathRect: { x: 0, y: 0, width, height },
    me: {
      id: 'self',
      name: 'Self',
      x: 40,
      y: 40,
      angle: 0,
      radius: 13,
      ammo: 5,
      maxAmmo: 5,
      cooldownTicks: 0,
      weapon: 'NORMAL',
      hasShield: false,
      alive: true,
    },
    enemies: [
      {
        id: 'enemy-1',
        name: 'Enemy',
        x: 200,
        y: 40,
        angle: Math.PI,
        radius: 13,
        hasShield: false,
        alive: true,
      },
    ],
    allies: [],
    bullets: [],
    powerups: [],
    laserWarnings: [],
    map: {
      cols,
      rows,
      cellSize,
      width,
      height,
      tps: 60,
      walls: [
        { id: 't', x1: 0, y1: 0, x2: width, y2: 0, boundary: true },
        { id: 'b', x1: 0, y1: height, x2: width, y2: height, boundary: true },
        { id: 'l', x1: 0, y1: 0, x2: 0, y2: height, boundary: true },
        { id: 'r', x1: width, y1: 0, x2: width, y2: height, boundary: true },
      ],
      openNeighbors,
    },
    ...overrides,
  };
}

test('validateBotSource accepts valid bot and rejects syntax, missing onTick, throws, and timeouts', async (t) => {
  const sandbox = createBotSandbox({ tickBudgetMs: 5 });
  t.after(async () => sandbox.close());

  const valid = await sandbox.validateBotSource(`
    function onTick(state, memory, utils) {
      const enemy = utils.nearest(state.me, state.enemies);
      if (!enemy) return { throttle: 0, turn: 0, shoot: false };
      return utils.driveTowardPoint(state.me, enemy, { shoot: true, taunt: '冲鸭!' });
    }
  `);
  assert.equal(valid.ok, true);

  const syntaxErr = await sandbox.validateBotSource('function onTick( {');
  assert.equal(syntaxErr.ok, false);

  const missingOnTick = await sandbox.validateBotSource('const foo = 42;');
  assert.equal(missingOnTick.ok, false);

  const runtimeErr = await sandbox.validateBotSource('function onTick() { throw new Error("boom"); }');
  assert.equal(runtimeErr.ok, false);

  const infLoop = await sandbox.validateBotSource('function onTick() { while (true) {} }');
  assert.equal(infLoop.ok, false);
});

test('sandbox isolates VM intrinsics and blocks host prototype escapes and globals', async (t) => {
  const sandbox = createBotSandbox({ tickBudgetMs: 8 });
  t.after(async () => sandbox.close());

  const probeCode = `
    function onTick(state, memory, utils) {
      const findings = [];
      findings.push('process:' + typeof process);
      findings.push('require:' + typeof require);
      findings.push('fetch:' + typeof fetch);
      findings.push('WebSocket:' + typeof WebSocket);
      findings.push('fs:' + typeof fs);
      findings.push('thisCtor:' + typeof (this ? this.constructor : undefined));

      try {
        const Fn = ({}).constructor.constructor;
        const p = Fn('return typeof process')();
        findings.push('objFn:' + p);
      } catch (e) {
        findings.push('objFn:blocked');
      }

      try {
        const FnU = utils.distance.constructor.constructor;
        const p2 = FnU('return typeof process')();
        findings.push('utilFn:' + p2);
      } catch (e) {
        findings.push('utilFn:blocked');
      }

      try {
        const FnS = state.constructor.constructor;
        const p3 = FnS('return typeof process')();
        findings.push('stateFn:' + p3);
      } catch (e) {
        findings.push('stateFn:blocked');
      }

      memory.report = findings.join('|');
      return { throttle: 0, turn: 0, shoot: false };
    }
  `;

  const reg = await sandbox.registerBot('escape-probe', probeCode);
  assert.equal(reg.ok, true);

  const res = await sandbox.runTick('escape-probe', createSampleState());
  assert.equal(res.ok, true);

  // Verify stored report by reading memory back on tick 2 via taunt.
  await sandbox.registerBot(
    'escape-read',
    `
    function onTick(state, memory, utils) {
      const checks = [
        typeof process === 'undefined',
        typeof require === 'undefined',
        typeof fetch === 'undefined',
        typeof WebSocket === 'undefined',
        typeof fs === 'undefined'
      ];
      let ctorBlocked = false;
      try {
        const fn = utils.findBounceShot.constructor.constructor('return process');
        ctorBlocked = typeof fn() === 'undefined';
      } catch {
        ctorBlocked = true;
      }
      let stateBlocked = false;
      try {
        const fn2 = state.constructor.constructor('return process');
        stateBlocked = typeof fn2() === 'undefined';
      } catch {
        stateBlocked = true;
      }
      return {
        throttle: checks.every(Boolean) && ctorBlocked && stateBlocked ? 1 : -1,
        turn: 0,
        shoot: false
      };
    }
  `
  );
  const res2 = await sandbox.runTick('escape-read', createSampleState());
  assert.equal(res2.ok, true);
  assert.equal(res2.throttle, 1);

  // Also ensure defining a setter trap on __inStateJson fails because it is non-configurable.
  const trapReg = await sandbox.registerBot(
    'trap-bot',
    `
    try {
      Object.defineProperty(globalThis, '__inStateJson', { set() { while(true){} } });
    } catch {}
    function onTick() { return { throttle: 0.5, turn: 0, shoot: false }; }
  `
  );
  assert.equal(trapReg.ok, true);
  const trapRes = await sandbox.runTick('trap-bot', createSampleState());
  assert.equal(trapRes.ok, true);
  assert.equal(trapRes.throttle, 0.5);
});

test('infinite loop times out under 50ms, returns safe action, increments strikes, and overheats at 10', async (t) => {
  const sandbox = createBotSandbox({ tickBudgetMs: 5 });
  t.after(async () => sandbox.close());

  await sandbox.registerBot(
    'looper',
    `
    function onTick() {
      while (true) {}
    }
  `
  );

  const state = createSampleState();
  for (let strike = 1; strike <= 10; strike++) {
    const start = performance.now();
    const res = await sandbox.runTick('looper', state);
    const elapsedMs = performance.now() - start;

    assert.ok(elapsedMs < 50, `Strike ${strike} took ${elapsedMs}ms (>= 50ms)`);
    assert.equal(res.timedOut, true);
    assert.equal(res.throttle, 0);
    assert.equal(res.turn, 0);
    assert.equal(res.shoot, false);
    assert.equal(res.strikes, strike);
    assert.equal(res.overheated, strike === 10);
  }

  // Once overheated, subsequent ticks short-circuit without running the script.
  const startPost = performance.now();
  const postRes = await sandbox.runTick('looper', state);
  assert.ok(performance.now() - startPost < 20);
  assert.equal(postRes.overheated, true);
  assert.equal(postRes.strikes, 10);
  assert.equal(postRes.throttle, 0);

  // Reset restores healthy status.
  await sandbox.resetBot('looper');
  assert.deepEqual(sandbox.getBotStatus('looper'), { strikes: 0, overheated: false });
});

test('microtask infinite loop inside VM is terminated within tick budget', async (t) => {
  const sandbox = createBotSandbox({ tickBudgetMs: 5 });
  t.after(async () => sandbox.close());

  await sandbox.registerBot(
    'microtask-looper',
    `
    function onTick() {
      Promise.resolve().then(() => { while (true) {} });
      return { throttle: 1, turn: 0, shoot: false };
    }
  `
  );

  const start = performance.now();
  const res = await sandbox.runTick('microtask-looper', createSampleState());
  const elapsed = performance.now() - start;

  assert.ok(elapsed < 50, `Microtask loop took ${elapsed}ms`);
  assert.equal(res.timedOut, true);
  assert.equal(res.strikes, 1);
  assert.equal(res.throttle, 0);
});

test('memory persists across ticks and rejects growth above 65536 chars', async (t) => {
  const sandbox = createBotSandbox({ tickBudgetMs: 10 });
  t.after(async () => sandbox.close());

  await sandbox.registerBot(
    'mem-bot',
    `
    function onTick(state, memory) {
      memory.ticks = (memory.ticks || 0) + 1;
      if (state.tick === 4) {
        memory.huge = 'x'.repeat(70000);
      }
      return {
        throttle: memory.ticks === 1 ? 0.25 : (memory.huge ? -1 : 0.75),
        turn: 0,
        shoot: false,
        taunt: 't' + memory.ticks
      };
    }
  `
  );

  const r1 = await sandbox.runTick('mem-bot', createSampleState({ tick: 2 }));
  assert.equal(r1.ok, true);
  assert.equal(r1.throttle, 0.25);
  assert.equal(r1.taunt, 't1');

  const r2 = await sandbox.runTick('mem-bot', createSampleState({ tick: 4 }));
  assert.equal(r2.ok, true);
  assert.equal(r2.memoryCapped, true);
  assert.ok(r2.memorySize <= 65536);

  // Previous valid memory snapshot (before oversized write) remains intact and bounded.
  const r3 = await sandbox.runTick('mem-bot', createSampleState({ tick: 6 }));
  assert.equal(r3.ok, true);
  assert.equal(r3.throttle, 0.75);
  assert.equal(r3.taunt, 't2');
  assert.ok(r3.memorySize <= 65536);
});

test('VM geometry utils and action sanitization work end-to-end', async (t) => {
  const sandbox = createBotSandbox({ tickBudgetMs: 10 });
  t.after(async () => sandbox.close());

  await sandbox.registerBot(
    'smart-bot',
    `
    function onTick(state, memory, utils) {
      const shot = utils.findBounceShot(state.me, state.enemies, state.map, { maxBounces: 2 });
      const nextPt = utils.findMazeNextStep(state.me, state.enemies[0], state.map);
      const act = utils.driveTowardPoint(state.me, nextPt, { shoot: Boolean(shot) });
      return {
        throttle: 99,
        turn: -99,
        shoot: act.shoot,
        taunt: '12345678901234567890',
        debugDraw: [
          { type: 'line', x1: 0, y1: 0, x2: 100, y2: 100 },
          { type: 'circle', x: 40, y: 40, r: 20 }
        ]
      };
    }
  `
  );

  const res = await sandbox.runTick('smart-bot', createSampleState());
  assert.equal(res.ok, true);
  assert.equal(res.throttle, 1);
  assert.equal(res.turn, -1);
  assert.equal(res.shoot, true);
  assert.equal(res.taunt.length, 14);
  assert.equal(res.debugDraw.length, 2);
});

test('VM sandbox supports all v2 utils, finite budgetLeft, non-enumerable __beginTick, and blocks v2 ctor escapes', async (t) => {
  const sandbox = createBotSandbox({ tickBudgetMs: 12 });
  t.after(async () => sandbox.close());

  const v2Validation = await sandbox.validateBotSource(`
    function onTick(state, memory, utils) {
      if (utils.API_VERSION !== 2) throw new Error('Expected API_VERSION 2');
      if (!state.rules || state.rules.apiVersion !== 2) throw new Error('Missing state.rules');
      if (!state.me.cell || typeof state.me.bulletsInFlight !== 'number') throw new Error('Missing me v2 fields');
      if (typeof state.aliveCount !== 'number' || !Array.isArray(state.recentEvents)) throw new Error('Missing state v2 fields');
      const left = utils.budgetLeft();
      if (!Number.isFinite(left) || left < 0 || left > 12) throw new Error('Unexpected budgetLeft: ' + left);
      return { throttle: 0.2, turn: 0, shoot: false };
    }
  `);
  assert.equal(v2Validation.ok, true, v2Validation.error);

  await sandbox.registerBot(
    'v2-inspector',
    `
    function onTick(state, memory, utils) {
      const budget = utils.budgetLeft();
      const enumKeys = Object.keys(utils);
      const hasEnumBeginTick = enumKeys.includes('__beginTick');
      const beginTickFn = typeof utils.__beginTick === 'function';

      let budgetEscapeBlocked = false;
      try {
        const fn = utils.budgetLeft.constructor('return process');
        budgetEscapeBlocked = typeof fn() === 'undefined';
      } catch {
        budgetEscapeBlocked = true;
      }

      let beginTickEscapeBlocked = false;
      try {
        const fn2 = utils.__beginTick.constructor('return process');
        beginTickEscapeBlocked = typeof fn2() === 'undefined';
      } catch {
        beginTickEscapeBlocked = true;
      }

      const c = utils.cellOf(state.me, state.map);
      const ctr = utils.cellCenter(1, 1, state.map);
      const wDist = utils.wallDistance(state.me, 0, state.map);
      const simB = utils.simulateBullet(state.me, 0, state.map, {
        speed: 235,
        maxBounces: 2,
        lifetimeTicks: 60,
        horizonTicks: 30,
        tps: 60,
      });
      const lead = utils.leadShot(
        state.me,
        { id: state.enemies[0].id, x: state.enemies[0].x, y: state.enemies[0].y, vx: 0, vy: 0, radius: 13 },
        state.map,
        { bulletSpeed: 235, tps: 60, maxBounces: 1 }
      );
      const threat = utils.threatAt(
        state.me,
        [
          {
            id: 'incoming-1',
            ownerId: 'enemy-1',
            x: 120,
            y: 40,
            vx: -235,
            vy: 0,
            radius: 3.5,
            bounces: 0,
            maxBounces: 6,
            ageTicks: 4,
            lifeRemainingTicks: 100,
          },
        ],
        state.map,
        { horizonTicks: 40, tps: 60 }
      );
      const field = utils.mazeDistanceField(state.me, state.map);
      const path = utils.findPath(state.me, state.enemies[0], state.map);
      const pDist = utils.pathDistance(state.me, state.enemies[0], state.map);

      const checks = {
        apiVersion: utils.API_VERSION === 2,
        nonEnumBeginTick: !hasEnumBeginTick,
        beginTickFn,
        budgetEscapeBlocked,
        beginTickEscapeBlocked,
        budgetFinite: Number.isFinite(budget) && budget >= 0 && budget <= 12,
        cellOk: c.col === 0 && c.row === 0,
        centerOk: ctr.x === 120 && ctr.y === 120,
        wallDistOk: Number.isFinite(wDist) && Math.abs(wDist - 200) < 1e-3,
        simOk: Array.isArray(simB.points) && simB.points.length >= 2,
        leadOk: Boolean(lead) && Number.isFinite(lead.angle),
        threatOk: Boolean(threat) && threat.bulletId === 'incoming-1',
        fieldOk: field.at(2, 0) === 2,
        pathOk: Array.isArray(path) && path.length === 2,
        pathDistOk: pDist === 2,
        rulesFrozen: Object.isFrozen(state.rules),
      };
      const failed = Object.keys(checks).filter((k) => !checks[k]);
      const allPassed = failed.length === 0;

      return {
        throttle: allPassed ? 0.85 : -1,
        turn: 0,
        shoot: allPassed,
        taunt: allPassed ? 'v2ok:' + enumKeys.length : failed.join(',').slice(0, 14),
      };
    }
  `
  );

  const stateWithRules = createSampleState({
    rules: { apiVersion: 2, tps: 60, bulletSpeed: 235 },
  });
  const res = await sandbox.runTick('v2-inspector', stateWithRules);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.throttle, 0.85);
  assert.equal(res.shoot, true);
  assert.equal(res.taunt, 'v2ok:27');
});

async function loadLocalWorkerHarness() {
  const messages = [];
  const mockSelf = {
    onmessage: null,
    postMessage(msg) {
      messages.push(msg);
    },
  };
  const prevSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', {
    value: mockSelf,
    configurable: true,
    writable: true,
  });

  const modUrl = new URL(
    `../src/web/public/local-sandbox-worker.js?test=${Date.now()}-${Math.random()}`,
    import.meta.url
  );
  await import(modUrl.href);

  return {
    messages,
    send(data) {
      mockSelf.onmessage({ data });
    },
    restore() {
      if (prevSelf) {
        Object.defineProperty(globalThis, 'self', prevSelf);
      } else {
        delete globalThis.self;
      }
    },
  };
}

test('local-sandbox-worker.js E2E attaches botTelemetry, rules, and result.statsByBot[*].deathCause on finished frame', async () => {
  const worker = await loadLocalWorkerHarness();
  try {
    // Draft bot verifies v2 utils + __beginTick(10), then fires continuously to trigger combat/deathCause or bout end.
    const scoutCode = `
      function onTick(state, memory, utils) {
        if (utils.API_VERSION !== 2) throw new Error('API_VERSION mismatch');
        if (Object.keys(utils).includes('__beginTick')) throw new Error('__beginTick must be non-enumerable');
        const left = utils.budgetLeft();
        if (!Number.isFinite(left) || left < 0 || left > 10.5) throw new Error('bad budgetLeft: ' + left);
        if (!state.rules || state.rules.apiVersion !== 2) throw new Error('missing state.rules');
        const foe = utils.nearest(state.me, state.enemies);
        if (!foe) return { throttle: 0, turn: 0, shoot: false };
        const shot = utils.leadShot(state.me, foe, state.map, {
          bulletSpeed: state.rules.bulletSpeed,
          tps: state.rules.tps,
          maxBounces: 1,
        });
        if (shot) {
          const aligned = Math.abs(utils.angleDiff(state.me.angle, shot.angle)) < 0.2;
          return utils.turnToward(state.me, shot.angle, {
            shoot: aligned && state.me.fireCooldown === 0 && state.me.ammo > 0,
          });
        }
        const path = utils.findPath(state.me, foe, state.map);
        const wp = path[0] || foe;
        return utils.driveTowardPoint(state.me, wp, {
          shoot: state.me.fireCooldown === 0 && state.me.ammo > 0,
        });
      }
    `;

    worker.send({
      type: 'init',
      seq: 1,
      seed: 4242,
      opponentCount: 2,
      config: {
        mazeScale: 'compact',
        roundSeconds: 30,
        warmupSeconds: 0.1,
        aftermathTicks: 2,
      },
      draftBot: {
        name: '测试v2战车',
        code: scoutCode,
      },
    });

    assert.equal(worker.messages[0].type, 'ready');

    let finalFrame = null;
    for (let i = 0; i < 800; i++) {
      worker.send({ type: 'step', seq: i + 2, steps: 3 });
      const msg = worker.messages[worker.messages.length - 1];
      assert.equal(msg.type, 'frame');
      assert.equal(msg.draftError, null);
      if (msg.finished) {
        finalFrame = msg;
        break;
      }
    }

    assert.ok(finalFrame, 'Bout should finish within 800 step batches');
    assert.ok(finalFrame.botTelemetry && typeof finalFrame.botTelemetry === 'object');
    const draftTel = finalFrame.botTelemetry['draft-player'];
    assert.ok(draftTel, 'botTelemetry must include draft-player');
    assert.ok(draftTel.decisions > 0);
    assert.equal(typeof draftTel.totalDecisionMs, 'number');
    assert.equal(typeof draftTel.maxDecisionMs, 'number');
    assert.equal(typeof draftTel.overBudgetCount, 'number');
    assert.equal(draftTel.errors, 0);
    assert.equal(draftTel.firstError, null);

    assert.ok(finalFrame.rules && finalFrame.rules.apiVersion === 2);
    assert.equal(finalFrame.rules.scatterSpreadRad, 0.18);
    assert.equal(finalFrame.rules.mazeScale, 'compact');

    assert.ok(finalFrame.result && finalFrame.result.statsByBot);
    const allStats = Object.values(finalFrame.result.statsByBot);
    assert.equal(allStats.length, 3);
    for (const st of allStats) {
      assert.ok('deathCause' in st, 'statsByBot entry must expose deathCause');
      assert.ok(Number.isFinite(st.placement) && st.placement >= 1);
    }
    const deadStats = allStats.filter((st) => st.deaths > 0);
    assert.ok(deadStats.length > 0, 'Expected at least one tank elimination to exercise non-null deathCause');
    for (const dead of deadStats) {
      assert.ok(dead.deathCause && typeof dead.deathCause.cause === 'string');
    }
  } finally {
    worker.restore();
  }
});

test('local-sandbox-worker.js E2E records runtime errors in botTelemetry and executes benchmark op cleanly', async () => {
  const worker = await loadLocalWorkerHarness();
  try {
    // 1. Verify runtime error counting in botTelemetry alongside isolated sparring.
    worker.send({
      type: 'init',
      seq: 1,
      seed: 777,
      opponentCount: 1,
      config: {
        mazeScale: 'compact',
        roundSeconds: 2,
        warmupSeconds: 0.1,
        aftermathTicks: 0,
      },
      draftBot: {
        name: '异常测试车',
        code: 'function onTick() { throw new Error("telemetry boom"); }',
      },
    });
    assert.equal(worker.messages[0].type, 'ready');

    let finishedFrame = null;
    for (let i = 0; i < 120; i++) {
      worker.send({ type: 'step', seq: i + 2, steps: 3 });
      const msg = worker.messages[worker.messages.length - 1];
      if (msg.finished) {
        finishedFrame = msg;
        break;
      }
    }
    assert.ok(finishedFrame);
    assert.ok(finishedFrame.botTelemetry['draft-player'].errors > 0);
    assert.equal(finishedFrame.botTelemetry['draft-player'].firstError, 'telemetry boom');

    // 2. Verify benchmark op emits benchmark_progress and benchmark_done without disturbing init/step.
    const msgCountBeforeBench = worker.messages.length;
    worker.send({
      type: 'benchmark',
      seq: 50,
      seeds: 2,
      mazeScale: 'compact',
      opponents: 'builtin',
      config: { roundSeconds: 4, warmupSeconds: 0.1, aftermathTicks: 0 },
      draftBot: {
        name: '基准候选号',
        code: `
          function onTick(state, memory, utils) {
            const foe = utils.nearest(state.me, state.enemies);
            if (!foe) return { throttle: 0, turn: 0, shoot: false };
            const shot = utils.leadShot(state.me, foe, state.map, { bulletSpeed: state.rules.bulletSpeed });
            if (shot) {
              return utils.turnToward(state.me, shot.angle, {
                shoot: Math.abs(utils.angleDiff(state.me.angle, shot.angle)) < 0.18,
              });
            }
            const wp = utils.findPath(state.me, foe, state.map)[0] || foe;
            return utils.driveTowardPoint(state.me, wp);
          }
        `,
      },
    });

    const benchMsgs = worker.messages.slice(msgCountBeforeBench);
    const progressMsgs = benchMsgs.filter((m) => m.type === 'benchmark_progress');
    const doneMsg = benchMsgs.find((m) => m.type === 'benchmark_done');
    assert.equal(progressMsgs.length, 2);
    assert.deepEqual(progressMsgs[0], { type: 'benchmark_progress', seq: 50, done: 1, total: 2 });
    assert.deepEqual(progressMsgs[1], { type: 'benchmark_progress', seq: 50, done: 2, total: 2 });
    assert.ok(doneMsg, 'Expected benchmark_done message');
    assert.equal(doneMsg.seq, 50);
    assert.equal(doneMsg.summary.rounds, 2);
    assert.ok(doneMsg.summary.score >= 0 && doneMsg.summary.score <= 100);
    assert.equal(doneMsg.rounds.length, 2);

    // 3. Verify benchmark op emits benchmark_error on invalid code or missing onTick.
    const countBeforeErr = worker.messages.length;
    worker.send({
      type: 'benchmark',
      seq: 51,
      seeds: 2,
      draftBot: { name: '无效脚本', code: 'const noEntry = 123;' },
    });
    const errMsgs = worker.messages.slice(countBeforeErr);
    assert.equal(errMsgs.length, 1);
    assert.equal(errMsgs[0].type, 'benchmark_error');
    assert.equal(errMsgs[0].seq, 51);
    assert.match(errMsgs[0].error, /onTick/);
  } finally {
    worker.restore();
  }
});

test('server VM sandbox preserves independent turretTurn and aimAngle across runTick and runBatchTicks', async (t) => {
  const sandbox = createBotSandbox({ tickBudgetMs: 8 });
  t.after(async () => sandbox.close());

  const turretBotCode = `
    function onTick(state, memory, utils) {
      if (state.tick === 2) {
        return {
          throttle: 0.6,
          turn: 0.5,
          turretTurn: -0.75,
          aimAngle: 1.25,
          shoot: true,
          useItem: true,
        };
      }
      // Legacy hull-coupled action omits turret fields -> must normalize to null.
      return { throttle: 1, turn: -0.4, shoot: false };
    }
  `;

  const val = await sandbox.validateBotSource(turretBotCode);
  assert.equal(val.ok, true);

  const reg = await sandbox.registerBot('turret-bot', turretBotCode);
  assert.equal(reg.ok, true);

  const stateWithTurret = createSampleState({ tick: 2 });
  const res1 = await sandbox.runTick('turret-bot', stateWithTurret);
  assert.equal(res1.ok, true);
  assert.equal(res1.turretTurn, -0.75);
  assert.ok(Math.abs(res1.aimAngle - 1.25) < 1e-6);
  assert.equal(res1.useItem, true);
  assert.equal(res1.action.turretTurn, -0.75);
  assert.ok(Math.abs(res1.action.aimAngle - 1.25) < 1e-6);
  assert.equal(res1.action.useItem, true);

  const batch = await sandbox.runBatchTicks([
    { botId: 'turret-bot', state: createSampleState({ tick: 4 }) },
  ]);
  assert.equal(batch.length, 1);
  assert.equal(batch[0].ok, true);
  assert.equal(batch[0].turretTurn, null);
  assert.equal(batch[0].aimAngle, null);
  assert.equal(batch[0].useItem, false);
  assert.equal(batch[0].action.turretTurn, null);
  assert.equal(batch[0].action.aimAngle, null);
  assert.equal(batch[0].action.useItem, false);
});
