import test from 'node:test';
import assert from 'node:assert/strict';

import { createBoutSimulation, DEFAULT_SIM_CONFIG } from '../src/shared/simulation.js';
import { BUILTIN_BOTS } from '../src/shared/builtin-bots.js';
import { createArenaUtils } from '../src/shared/geometry-utils.js';
import { createBotSandbox } from '../src/server/bot-sandbox.js';
import { createArenaServer } from '../src/server/main.js';

function buildEightCombatants() {
  const list = [];
  for (let copy = 1; copy <= 2; copy++) {
    for (const bot of BUILTIN_BOTS) {
      list.push({
        ...bot,
        id: `${bot.id}-c${copy}`,
        name: `${bot.name}#${copy}`,
      });
    }
  }
  return list;
}

function runBoutTicksSync(combatants, compiledRunners, seed, ticks) {
  const sim = createBoutSimulation(
    {
      ...DEFAULT_SIM_CONFIG,
      warmupSeconds: 0,
      roundSeconds: 60,
      suddenDeathSeconds: 0,
    },
    combatants,
    seed
  );
  const utils = createArenaUtils(() => 0.5);
  const memories = new Map(combatants.map((b) => [b.id, {}]));

  const startedAt = performance.now();
  let executedTicks = 0;
  for (let t = 0; t < ticks && !sim.isFinished(); t++) {
    const actions = {};
    if (sim.shouldRequestBotDecisions()) {
      for (let i = 0; i < combatants.length; i++) {
        const bot = combatants[i];
        const st = sim.getPublicStateForBot(bot.id);
        if (st?.me?.alive) {
          actions[bot.id] = compiledRunners.get(bot.id)(st, memories.get(bot.id), utils);
        }
      }
    }
    sim.step(actions);
    sim.getSnapshot({ includeMap: t === 0 });
    executedTicks += 1;
  }
  const elapsedMs = performance.now() - startedAt;
  return { elapsedMs, executedTicks, sim };
}

test('300 ticks of 8-tank BoutSimulation with all 4 BUILTIN_BOTS x2 completes under 350ms', () => {
  const combatants = buildEightCombatants();
  const compiledRunners = new Map(
    combatants.map((b) => [b.id, new Function(`${b.code}; return onTick;`)()])
  );

  // Warmup pass so V8 JIT tiers up geometry and simulation loops.
  runBoutTicksSync(combatants, compiledRunners, 11, 120);

  // Measure a full 300-tick 8-tank run (seed=1 runs all 300 ticks) well under 350ms (< 1.2ms/tick).
  const result = runBoutTicksSync(combatants, compiledRunners, 1, 300);
  const avgPerTickMs = result.elapsedMs / result.executedTicks;

  assert.equal(result.executedTicks, 300, `Expected full 300 ticks executed, got ${result.executedTicks}`);
  assert.ok(
    result.elapsedMs < 350,
    `Expected 300 ticks of 8-tank sim < 350ms, got ${result.elapsedMs.toFixed(2)}ms (${avgPerTickMs.toFixed(3)}ms/tick)`
  );
  assert.ok(
    avgPerTickMs < 1.2,
    `Expected < 1.2ms/tick average, got ${avgPerTickMs.toFixed(3)}ms/tick`
  );
});

test('simulation map views are frozen/reusable and includeMap:false slashes per-tick payload', () => {
  const combatants = buildEightCombatants();
  const sim = createBoutSimulation(
    { ...DEFAULT_SIM_CONFIG, warmupSeconds: 0, roundSeconds: 20 },
    combatants,
    77
  );

  const mapView = sim.getMap();
  assert.ok(Object.isFrozen(mapView));
  assert.ok(Object.isFrozen(mapView.walls));
  assert.equal(sim.getMap(), mapView);

  const fullSnap = sim.getSnapshot();
  const liteSnap = sim.getSnapshot({ includeMap: false });
  assert.equal(fullSnap.map, mapView);
  assert.equal(liteSnap.map, undefined);
  assert.equal('map' in liteSnap, false);

  const fullState = sim.getPublicStateForBot(combatants[0].id);
  const liteState = sim.getPublicStateForBot(combatants[0].id, { includeMap: false });
  assert.ok(Object.isFrozen(fullState.map));
  assert.ok(Object.isFrozen(fullState.map.openNeighbors));
  assert.equal(liteState.map, undefined);
  assert.equal('map' in liteState, false);

  const fullBytes = Buffer.byteLength(JSON.stringify(fullSnap), 'utf8');
  const liteBytes = Buffer.byteLength(JSON.stringify(liteSnap), 'utf8');
  assert.ok(
    liteBytes < fullBytes * 0.62 && fullBytes - liteBytes > 3000,
    `Expected map-omitted snapshot (${liteBytes}B) to slash payload cleanly vs full snapshot (${fullBytes}B)`
  );
});

test('sandbox.setBoutMap + runBatchTicks for 6 bots averages under 4ms per batch and isolates cached map', async (t) => {
  const sandbox = createBotSandbox({ tickBudgetMs: 5 });
  t.after(async () => sandbox.close());

  const sixBots = [
    ...BUILTIN_BOTS,
    { ...BUILTIN_BOTS[0], id: 'builtin-geometry-2' },
    { ...BUILTIN_BOTS[1], id: 'builtin-berserker-2' },
  ];

  // Register a tamper-check bot too so we verify frozen VM __cachedBoutMap isolation.
  const tamperBotId = 'tamper-check';
  await sandbox.registerBot(
    tamperBotId,
    `
    function onTick(state, memory, utils) {
      let ctorBlocked = false;
      try {
        const fn = state.map.constructor.constructor('return process');
        ctorBlocked = typeof fn() === 'undefined';
      } catch {
        ctorBlocked = true;
      }
      const origWidth = state.map.width;
      try { state.map.width = 0; } catch {}
      try { state.map.walls.push({ id: 'evil' }); } catch {}
      const intact = state.map.width === origWidth && ctorBlocked && utils.hasLineOfSight(state.me, state.me, state.map);
      return { throttle: intact ? 0.5 : -1, turn: 0, shoot: false };
    }
  `
  );

  for (const bot of sixBots) {
    const reg = await sandbox.registerBot(bot.id, bot.code);
    assert.equal(reg.ok, true);
  }

  const sim = createBoutSimulation(
    { ...DEFAULT_SIM_CONFIG, warmupSeconds: 0, roundSeconds: 30, suddenDeathSeconds: 0 },
    sixBots,
    7
  );
  const publicMap = sim.getPublicStateForBot(sixBots[0].id, { includeMap: true }).map;
  const setMapRes = await sandbox.setBoutMap(publicMap);
  assert.equal(setMapRes.ok, true);

  // Verify runTick works when map is omitted after setBoutMap, and cached map is immutable + isolated.
  const liteSingleState = sim.getPublicStateForBot(sixBots[0].id, { includeMap: false });
  const tamperRes = await sandbox.runTick(tamperBotId, liteSingleState);
  assert.equal(tamperRes.ok, true);
  assert.equal(tamperRes.throttle, 0.5);

  const buildBatch = () =>
    sixBots.map((bot) => ({
      botId: bot.id,
      state: sim.getPublicStateForBot(bot.id, { includeMap: false }),
    }));

  // Warmup batches (10 decision ticks) before timing 30 measured decision batches.
  for (let w = 0; w < 10; w++) {
    const res = await sandbox.runBatchTicks(buildBatch());
    const actions = {};
    for (const r of res) {
      assert.equal(r.ok, true);
      actions[r.botId] = r.action;
    }
    sim.step(actions);
    sim.step({});
  }

  const startMs = performance.now();
  for (let b = 0; b < 30; b++) {
    const res = await sandbox.runBatchTicks(buildBatch());
    assert.equal(res.length, 6);
    const actions = {};
    for (const r of res) {
      assert.equal(r.ok, true);
      actions[r.botId] = r.action;
    }
    sim.step(actions);
    sim.step({});
  }
  const totalMs = performance.now() - startMs;
  const avgBatchMs = totalMs / 30;

  assert.ok(
    avgBatchMs < 4,
    `Expected 6-bot runBatchTicks to average < 4ms per batch, got ${avgBatchMs.toFixed(3)}ms`
  );
});

test('server streams 60Hz map-light combat_frame, preserves activeSnapshot.map, tracks avgTickMs, and uses Cache-Control: no-cache', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    mazeScale: 'compact',
    bettingSeconds: 0,
    roundOverMs: 60,
    roundSeconds: 1,
    warmupSeconds: 0.05,
    suddenDeathSeconds: 0,
    bulletTimeDurationMs: 0,
    seedBuiltins: true,
  });
  t.after(async () => srv.close());

  const roomGetRes = await fetch(`${srv.url}/api/room`);
  assert.equal(roomGetRes.status, 200);
  assert.equal(roomGetRes.headers.get('cache-control'), 'no-cache');

  const frames = [];
  let midBoutRoom = null;
  let midBoutCheckDone = false;

  const donePromise = new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      reject(new Error('Timed out waiting for 60Hz bout completion'));
    }, 6000);

    ws.addEventListener('message', async (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.type === 'combat_frame') {
        frames.push(msg.frame);
        if (!midBoutCheckDone && msg.frame.tick >= 5) {
          midBoutCheckDone = true;
          const r = await fetch(`${srv.url}/api/room`);
          midBoutRoom = await r.json();
        }
      } else if (msg.type === 'series_over') {
        clearTimeout(timer);
        ws.close();
        resolve();
      }
    });
    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(err?.error || new Error('WS error'));
    });
  });

  await fetch(`${srv.url}/api/control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'quick_bout' }),
  });

  await donePromise;

  assert.ok(frames.length >= 20, `Expected 60Hz frames, got ${frames.length}`);
  const tick0Frame = frames.find((f) => f.tick === 0);
  assert.ok(tick0Frame && tick0Frame.map && Array.isArray(tick0Frame.map.walls));

  // Verify 60Hz continuity (both odd and even ticks are broadcast) and map omission after tick 0.
  assert.ok(frames.some((f) => f.tick % 2 === 1), 'Expected odd ticks in 60Hz combat_frame stream');
  for (const f of frames) {
    if (f.tick > 0) {
      assert.equal(f.map, undefined, `Expected tick ${f.tick} broadcast frame to omit map`);
    }
  }

  assert.ok(midBoutRoom?.activeSnapshot?.map?.walls?.length > 0, 'Expected GET /api/room activeSnapshot to include map');

  const finalRoomRes = await fetch(`${srv.url}/api/room`);
  const finalRoom = await finalRoomRes.json();
  assert.ok(finalRoom.bots.some((b) => typeof b.avgTickMs === 'number' && b.avgTickMs >= 0));

  const replaysRes = await fetch(`${srv.url}/api/replays`);
  assert.equal(replaysRes.headers.get('cache-control'), 'no-cache');
  const latestReplayRes = await fetch(`${srv.url}/api/replays/latest`);
  assert.equal(latestReplayRes.headers.get('cache-control'), 'no-cache');
  const latestReplay = await latestReplayRes.json();
  assert.ok(latestReplay.map && Array.isArray(latestReplay.map.walls));
  assert.ok(latestReplay.frames.every((f) => f.map === undefined));
});
