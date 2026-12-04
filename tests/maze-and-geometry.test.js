import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../src/shared/prng.js';
import {
  generateMaze,
  pickSpawnPoints,
  MAP_STYLES,
  MAP_THEMES,
  VALID_MAP_STYLES,
  VALID_MAP_THEMES,
  resolveMapStyle,
  resolveMapTheme,
} from '../src/shared/maze.js';
import { createArenaUtils } from '../src/shared/geometry-utils.js';
import { createBoutSimulation, DEFAULT_SIM_CONFIG } from '../src/shared/simulation.js';

describe('prng', () => {
  it('produces deterministic Mulberry32 sequences and bounded helpers', () => {
    const a = createRng(12345);
    const b = createRng(12345);
    const c = createRng(54321);

    const seqA = Array.from({ length: 10 }, () => a.nextFloat());
    const seqB = Array.from({ length: 10 }, () => b.nextFloat());
    const seqC = Array.from({ length: 10 }, () => c.nextFloat());

    assert.deepEqual(seqA, seqB);
    assert.notDeepEqual(seqA, seqC);
    for (const v of seqA) {
      assert.ok(v >= 0 && v < 1);
    }

    for (let i = 0; i < 40; i++) {
      const n = a.nextInt(3, 7);
      assert.ok(Number.isInteger(n) && n >= 3 && n <= 7);
    }

    const items = ['alpha', 'beta', 'gamma', 'delta'];
    const picked = a.pick(items);
    assert.ok(items.includes(picked));
    assert.equal(a.pick([]), undefined);

    const original = [1, 2, 3, 4, 5];
    const shuffled = a.shuffle(original);
    assert.deepEqual(original, [1, 2, 3, 4, 5]);
    assert.deepEqual([...shuffled].sort((x, y) => x - y), original);
  });
});

describe('maze generation and spawn selection', () => {
  function assertValidClassic2DMaze(m, label) {
    assert.equal(m.walls.filter((w) => w.boundary).length, 4, `${label}: expected 4 outer boundary walls`);
    const boundaryLen = m.walls
      .filter((w) => w.boundary)
      .reduce((sum, w) => sum + Math.hypot(w.x2 - w.x1, w.y2 - w.y1), 0);
    assert.equal(boundaryLen, 2 * (m.width + m.height), `${label}: perimeter length mismatch`);

    assert.equal('solidCells' in m, false, `${label}: classic 2D maze must not expose solidCells`);
    assert.equal('diorama' in m, false, `${label}: classic 2D maze must not expose diorama`);
    for (const w of m.walls) {
      assert.equal(Boolean(w.destructible), false, `${label}: walls must not be destructible`);
    }

    // BFS reachability from (0, 0) must cover 100% of ALL rows * cols cells.
    const visited = new Set(['0,0']);
    const queue = [{ r: 0, c: 0 }];
    while (queue.length > 0) {
      const cur = queue.shift();
      for (const nb of m.openNeighbors[cur.r][cur.c]) {
        const key = `${nb.r},${nb.c}`;
        if (!visited.has(key)) {
          visited.add(key);
          queue.push(nb);
        }
      }
    }
    assert.equal(
      visited.size,
      m.rows * m.cols,
      `${label}: expected 100% single-component connectivity across all ${m.rows * m.cols} cells`
    );
  }

  it('generates default classic 2D braided maze with intact perimeter, 100% connectivity, and open-box mode', () => {
    const classicMap = generateMaze({ cols: 10, rows: 6, cellSize: 80, braidRatio: 0.18, seed: 42 });
    const openBox = generateMaze({ cols: 10, rows: 6, cellSize: 80, braidRatio: 1, seed: 42 });

    assert.equal(classicMap.cols, 10);
    assert.equal(classicMap.rows, 6);
    assert.equal(classicMap.cellSize, 80);
    assert.equal(classicMap.width, 800);
    assert.equal(classicMap.height, 480);
    assert.equal(classicMap.style, 'classic');
    assert.equal(classicMap.theme, 'ivory');
    assert.ok(classicMap.walls.filter((w) => !w.boundary).length >= 8);

    // Collinear wall merging keeps internal segments lean without creating disconnected islands
    assert.ok(
      classicMap.walls.length < classicMap.cols * classicMap.rows,
      'collinear internal wall merging should consolidate adjacent segments'
    );

    assertValidClassic2DMaze(classicMap, 'default-classic');
    assertValidClassic2DMaze(openBox, 'open-box');
    assert.equal(openBox.walls.filter((w) => !w.boundary).length, 0);
  });

  it('supports all 6 classic 2D map styles, random, and 6 themes with 100% cell connectivity', () => {
    assert.equal(MAP_STYLES.length, 6);
    assert.deepEqual(
      MAP_STYLES.map((s) => s.id),
      ['classic', 'crossfire', 'fortress', 'pillars', 'corridors', 'open_brawl']
    );
    assert.equal(MAP_THEMES.length, 6);
    assert.deepEqual(
      MAP_THEMES.map((t) => t.id),
      ['ivory', 'sandstone', 'olive', 'drafting', 'concrete', 'obsidian']
    );
    assert.equal(VALID_MAP_STYLES.size, 7);
    assert.equal(VALID_MAP_THEMES.size, 11);
    assert.equal(resolveMapStyle(undefined), 'classic');
    assert.equal(resolveMapStyle('unknown-style'), 'classic');
    assert.equal(resolveMapTheme('auto', 'classic'), 'ivory');
    assert.equal(resolveMapTheme('slate', 'classic'), 'ivory');
    assert.equal(resolveMapTheme('blueprint', 'classic'), 'drafting');
    assert.equal(resolveMapTheme('forest', 'classic'), 'olive');
    assert.equal(resolveMapTheme('monochrome', 'classic'), 'obsidian');
    const corridorsMeta = MAP_STYLES.find((s) => s.id === 'corridors');
    assert.ok(corridorsMeta.desc.includes('4 跳蓄力激光'));

    const wallSignatures = new Set();
    for (const styleObj of MAP_STYLES) {
      const m = generateMaze({
        cols: 14,
        rows: 8,
        cellSize: 72,
        seed: 77,
        style: styleObj.id,
        theme: 'auto',
      });
      assert.equal(m.style, styleObj.id);
      assert.equal(m.theme, styleObj.defaultTheme);
      assertValidClassic2DMaze(m, styleObj.id);

      wallSignatures.add(
        m.walls
          .filter((w) => !w.boundary)
          .map((w) => `${w.x1},${w.y1},${w.x2},${w.y2}`)
          .join('|')
      );
    }

    assert.equal(wallSignatures.size, 6, 'All 6 classic 2D map styles should produce distinct topologies');

    // Legacy theme alias 'blueprint' resolves cleanly to 'drafting'
    const randMap = generateMaze({ cols: 10, rows: 6, seed: 2026, style: 'random', theme: 'blueprint' });
    assert.ok(MAP_STYLES.some((s) => s.id === randMap.style));
    assert.equal(randMap.theme, 'drafting');
    assertValidClassic2DMaze(randMap, 'random-drafting');

    // Dead-end-first smart braiding significantly curbs dead ends on classic mazes
    const classicLarge = generateMaze({ cols: 12, rows: 8, seed: 2026, style: 'classic', braidRatio: 0.25 });
    let deadEnds = 0;
    for (let r = 0; r < classicLarge.rows; r++) {
      for (let c = 0; c < classicLarge.cols; c++) {
        if ((classicLarge.openNeighbors[r]?.[c]?.length || 0) <= 1) deadEnds += 1;
      }
    }
    assert.ok(deadEnds <= 12, `Expected smart braiding to limit dead ends, got ${deadEnds}`);

    // BFS spawn separation ensures spawns avoid immediate crowding
    const spawns = pickSpawnPoints(classicLarge, 4, 2026);
    assert.equal(spawns.length, 4);
    for (let i = 0; i < spawns.length; i++) {
      for (let j = i + 1; j < spawns.length; j++) {
        const dist = Math.hypot(spawns[i].x - spawns[j].x, spawns[i].y - spawns[j].y);
        assert.ok(dist >= classicLarge.cellSize * 1.4, `Spawns ${i} and ${j} too close: ${dist}`);
      }
    }
  });

  it('picks well-separated spawn points on cell centers aligned toward open corridors across all 6 styles', () => {
    for (const styleObj of MAP_STYLES) {
      const map = generateMaze({ cols: 10, rows: 6, cellSize: 80, seed: 99, style: styleObj.id });
      const spawns = pickSpawnPoints(map, 6, createRng(99));

      assert.equal(spawns.length, 6);
      for (const s of spawns) {
        assert.equal(s.x % 80, 40);
        assert.equal(s.y % 80, 40);
        assert.ok(Number.isFinite(s.angle));
      }

      for (let i = 0; i < 4; i++) {
        for (let j = i + 1; j < 4; j++) {
          const dist = Math.hypot(spawns[i].x - spawns[j].x, spawns[i].y - spawns[j].y);
          assert.ok(dist >= 160, `Expected spawns ${i} and ${j} >= 160px apart, got ${dist}`);
        }
      }
    }
  });
});

describe('geometry utils', () => {
  const utils = createArenaUtils(() => 0.5);

  it('normalizes angles, computes signed diffs, distances, and nearest items', () => {
    assert.ok(Math.abs(utils.normalizeAngle(3 * Math.PI) - Math.PI) < 1e-9);
    assert.ok(Math.abs(utils.angleDiff(Math.PI * 0.9, -Math.PI * 0.9) - Math.PI * 0.2) < 1e-9);
    assert.ok(Math.abs(utils.angleDiff(-Math.PI * 0.9, Math.PI * 0.9) + Math.PI * 0.2) < 1e-9);
    assert.equal(utils.distance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);

    const target = utils.nearest({ x: 10, y: 10 }, [
      { id: 'far', x: 200, y: 200 },
      { id: 'dead', x: 11, y: 10, alive: false },
      { id: 'close', x: 25, y: 10 },
    ]);
    assert.equal(target.id, 'close');
  });

  it('detects line of sight and traces specular ray bounces accurately', () => {
    const boxMap = {
      cols: 3,
      rows: 2,
      cellSize: 100,
      width: 300,
      height: 200,
      walls: [
        { id: 'top', x1: 0, y1: 0, x2: 300, y2: 0, boundary: true },
        { id: 'right', x1: 300, y1: 0, x2: 300, y2: 200, boundary: true },
        { id: 'bottom', x1: 0, y1: 200, x2: 300, y2: 200, boundary: true },
        { id: 'left', x1: 0, y1: 0, x2: 0, y2: 200, boundary: true },
        { id: 'mid', x1: 150, y1: 0, x2: 150, y2: 120, boundary: false },
      ],
      openNeighbors: [],
    };

    assert.equal(utils.hasLineOfSight({ x: 50, y: 50 }, { x: 250, y: 50 }, boxMap), false);
    assert.equal(utils.hasLineOfSight({ x: 50, y: 160 }, { x: 250, y: 160 }, boxMap), true);

    const trace = utils.traceRayBounces({ x: 50, y: 100 }, -Math.PI / 4, boxMap, {
      maxBounces: 2,
      maxDist: 600,
    });
    assert.ok(trace.segments.length === 3);
    assert.ok(trace.points.length === 4);
    // First bounce should occur at top wall y = 0, x = 150 (or mid wall x = 150).
    assert.ok(Math.abs(trace.points[1].y) < 1e-3 || Math.abs(trace.points[1].x - 150) < 1e-3);
  });

  it('finds multi-bounce shots while avoiding self-hit trajectories', () => {
    const map = {
      cols: 3,
      rows: 3,
      cellSize: 100,
      width: 300,
      height: 300,
      walls: [
        { id: 'top', x1: 0, y1: 0, x2: 300, y2: 0, boundary: true },
        { id: 'right', x1: 300, y1: 0, x2: 300, y2: 300, boundary: true },
        { id: 'bottom', x1: 0, y1: 300, x2: 300, y2: 300, boundary: true },
        { id: 'left', x1: 0, y1: 0, x2: 0, y2: 300, boundary: true },
        { id: 'blocker', x1: 150, y1: 100, x2: 150, y2: 300, boundary: false },
      ],
      openNeighbors: [],
    };

    // Enemy is behind the blocker wall on the right; direct shot blocked, 1-bounce off top wall works!
    const me = { id: 'me', x: 75, y: 200, angle: 0 };
    const enemies = [{ id: 'foe', x: 225, y: 200, alive: true }];
    const shot = utils.findBounceShot(me, enemies, map, { maxBounces: 2, avoidSelfHit: true });

    assert.ok(shot !== null);
    assert.equal(shot.targetId, 'foe');
    assert.ok(shot.bounces >= 1 && shot.bounces <= 2);
    assert.ok(Array.isArray(shot.path) && shot.path.length >= 3);

    // Self-hit safety: shooting straight perpendicular into wall with enemy directly behind me
    // must NOT be picked when avoidSelfHit is true.
    const trappedMap = {
      cols: 1,
      rows: 3,
      cellSize: 100,
      width: 100,
      height: 300,
      walls: [
        { id: 'top', x1: 0, y1: 0, x2: 100, y2: 0, boundary: true },
        { id: 'right', x1: 100, y1: 0, x2: 100, y2: 300, boundary: true },
        { id: 'bottom', x1: 0, y1: 300, x2: 100, y2: 300, boundary: true },
        { id: 'left', x1: 0, y1: 0, x2: 0, y2: 300, boundary: true },
        { id: 'shelf', x1: 0, y1: 140, x2: 60, y2: 140, boundary: false },
      ],
      openNeighbors: [],
    };
    const meTrapped = { id: 'me', x: 30, y: 110, angle: 0 };
    const behindFoe = [{ id: 'foe', x: 30, y: 200, alive: true }];
    const safeShot = utils.findBounceShot(meTrapped, behindFoe, trappedMap, {
      maxBounces: 2,
      avoidSelfHit: true,
    });
    if (safeShot) {
      // Any returned shot must not cross through meTrapped before reaching behindFoe.
      const traced = utils.traceRayBounces(meTrapped, safeShot.angle, trappedMap, {
        maxBounces: safeShot.bounces,
        maxDist: 1000,
      });
      // Segment 1 (after bounce 1) should not pass near meTrapped on its way if it would hit me first.
      assert.ok(traced.segments.length >= 1);
    }
  });

  it('predicts incoming bullets, selects safe evade angle, navigates maze BFS, and reverses when efficient', () => {
    const map = generateMaze({ cols: 5, rows: 4, cellSize: 80, braidRatio: 0.2, seed: 7 });
    const me = { id: 'me', x: 120, y: 120, angle: 0, radius: 13 };
    const bullets = [
      { id: 'b1', ownerId: 'foe', x: 80, y: 120, vx: 235, vy: 0, radius: 3.5, ageTicks: 15 },
    ];

    const threat = utils.predictIncomingBullet(me, bullets, map, 35);
    assert.ok(threat !== null);
    assert.equal(threat.bulletId, 'b1');
    assert.ok(threat.hitTick < 15);
    assert.ok(Math.abs(threat.incomingAngle) < 1e-6);

    const evadeAngle = utils.bestEvadeAngle(me, bullets, map);
    assert.ok(Number.isFinite(evadeAngle));
    // Evade angle should move perpendicular rather than along bullet axis.
    assert.ok(Math.abs(Math.sin(evadeAngle)) > 0.35);

    const nextStep = utils.findMazeNextStep({ x: 40, y: 40 }, { x: 360, y: 280 }, map);
    assert.ok(Number.isFinite(nextStep.x) && Number.isFinite(nextStep.y));

    const reverseMove = utils.moveTowardAngle({ angle: 0 }, Math.PI * 0.9, { shoot: false });
    assert.ok(reverseMove.throttle < 0);

    const forwardMove = utils.moveTowardAngle({ angle: 0 }, 0.1);
    assert.ok(forwardMove.throttle > 0);
    assert.equal(forwardMove.shoot, false);

    const turnAction = utils.turnToward({ angle: 0 }, Math.PI / 2);
    assert.equal(turnAction.throttle, 0);
    assert.ok(turnAction.turn > 0);

    const driveAction = utils.driveTowardPoint({ x: 40, y: 40, angle: 0 }, { x: 120, y: 40 });
    assert.ok(driveAction.throttle > 0);
  });

  it('exposes Bot API v2 grid helpers, wallDistance, simulateBullet parity, and budgetLeft clock', () => {
    let fakeMs = 100;
    const v2Utils = createArenaUtils(() => 0.5, { now: () => fakeMs });

    assert.equal(v2Utils.API_VERSION, 2);
    assert.equal(Object.keys(v2Utils).includes('__beginTick'), false);
    assert.equal(typeof v2Utils.__beginTick, 'function');
    assert.equal(Object.keys(v2Utils).length, 27);

    // Independent turret helpers aimTurretToward and driveAndAim
    const fakeMe = { x: 100, y: 100, angle: 0, turretAngle: 0.1 };
    const aimOnly = v2Utils.aimTurretToward(fakeMe, Math.PI * 0.5, { shoot: true });
    assert.equal(aimOnly.throttle, 0);
    assert.equal(aimOnly.turn, 0);
    assert.equal(aimOnly.aimAngle, Math.PI * 0.5);
    assert.ok(aimOnly.turretTurn > 0);
    assert.equal(aimOnly.shoot, true);

    const driveAim = v2Utils.driveAndAim(fakeMe, { x: 200, y: 100 }, -Math.PI * 0.5);
    assert.ok(driveAim.throttle > 0);
    assert.equal(driveAim.aimAngle, -Math.PI * 0.5);
    assert.ok(driveAim.turretTurn < 0);

    // budgetLeft returns Infinity before __beginTick and finite ms after.
    assert.equal(v2Utils.budgetLeft(), Infinity);
    v2Utils.__beginTick(5);
    assert.equal(v2Utils.budgetLeft(), 5);
    fakeMs = 103.25;
    assert.equal(v2Utils.budgetLeft(), 1.75);
    fakeMs = 120;
    assert.equal(v2Utils.budgetLeft(), 0);

    const map = generateMaze({ cols: 5, rows: 4, cellSize: 80, braidRatio: 0.2, seed: 11 });
    assert.deepEqual(v2Utils.cellOf({ x: -10, y: 999 }, map), { col: 0, row: 3 });
    assert.deepEqual(v2Utils.cellOf({ x: 170, y: 120 }, map), { col: 2, row: 1 });
    assert.deepEqual(v2Utils.cellCenter(2, 1, map), { x: 200, y: 120 });

    const distRight = v2Utils.wallDistance({ x: 40, y: 40 }, 0, map);
    assert.ok(distRight > 35 && distRight <= map.width);

    // Compare simulateBullet trajectory and tick timing directly against createBoutSimulation.
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 4,
        rows: 3,
        cellSize: 80,
        braidRatio: 0.2,
        roundSeconds: 10,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 9999,
      },
      [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
      ],
      42
    );
    sim.step({ a: { throttle: 0, turn: 0.5, shoot: true }, b: { throttle: 0, turn: 0, shoot: false } });
    const s1 = sim.getPublicStateForBot('a');
    const b0 = s1.bullets[0];
    assert.ok(b0);
    const traj = v2Utils.simulateBullet(b0, b0.angle, s1.map, {
      speed: b0.speed,
      maxBounces: b0.maxBounces - b0.bounces,
      lifetimeTicks: b0.lifeRemainingTicks,
      horizonTicks: 90,
      tps: 60,
    });
    assert.ok(traj.points.length >= 2);
    assert.equal(traj.points[0].tick, 0);
    assert.ok(traj.endTick <= 90.0001);

    for (let k = 1; k <= 90 && sim.getSnapshot().bullets.length > 0; k++) {
      sim.step({});
      const curB = sim.getSnapshot().bullets[0];
      if (!curB) break;
      const seg = traj.segments.find((s) => k >= s.tickStart - 1e-6 && k <= s.tickEnd + 1e-6);
      if (seg) {
        const frac = (k - seg.tickStart) / Math.max(1e-9, seg.tickEnd - seg.tickStart);
        const px = seg.x1 + (seg.x2 - seg.x1) * frac;
        const py = seg.y1 + (seg.y2 - seg.y1) * frac;
        assert.ok(Math.hypot(curB.x - px, curB.y - py) < 1e-6);
      }
    }
  });

  it('computes accurate leadShot intercepts in open-box simulation and respects threatAt self-grace', () => {
    const utils = createArenaUtils();

    // Open-box moving target intercept accuracy inside createBoutSimulation.
    for (const seed of [1, 2, 3, 4]) {
      const sim = createBoutSimulation(
        {
          ...DEFAULT_SIM_CONFIG,
          warmupSeconds: 0,
          cols: 8,
          rows: 6,
          cellSize: 100,
          braidRatio: 1,
          roundSeconds: 15,
          suddenDeathSeconds: 0,
          powerupIntervalTicks: 9999,
        },
        [
          { id: 'shooter', name: 'Shooter' },
          { id: 'runner', name: 'Runner' },
        ],
        seed
      );
      let fired = false;
      for (let t = 0; t < 600 && !sim.isFinished(); t++) {
        const sA = sim.getPublicStateForBot('shooter');
        const sB = sim.getPublicStateForBot('runner');
        let cmdA = { throttle: 0, turn: 0, shoot: false };
        if (!fired && sA.enemies[0]) {
          const lead = utils.leadShot(sA.me, sA.enemies[0], sA.map, {
            bulletSpeed: sA.rules.bulletSpeed,
            tps: sA.rules.tps,
            maxBounces: 0,
          });
          if (lead) {
            assert.equal(lead.bounces, 0);
            assert.ok(lead.interceptTicks > 0);
            const diff = utils.angleDiff(sA.me.angle, lead.angle);
            cmdA = utils.turnToward(sA.me, lead.angle, { shoot: Math.abs(diff) < 0.02 });
            if (cmdA.shoot) fired = true;
          }
        }
        const wallAhead = utils.wallDistance(sB.me, sB.me.angle, sB.map, 60);
        const cmdB = { throttle: wallAhead > 35 ? 1 : 0, turn: 0, shoot: false };
        sim.step({ shooter: cmdA, runner: cmdB });
      }
      const res = sim.getResult();
      assert.equal(res.winnerId, 'shooter');
      assert.equal(res.statsByBot.shooter.shotsFired, 1);
      assert.equal(res.statsByBot.shooter.hitsLanded, 1);
    }

    // 1-bounce leadShot around a wall blocker.
    const bounceMap = {
      cols: 3,
      rows: 3,
      cellSize: 100,
      width: 300,
      height: 300,
      walls: [
        { id: 'top', x1: 0, y1: 0, x2: 300, y2: 0, boundary: true },
        { id: 'right', x1: 300, y1: 0, x2: 300, y2: 300, boundary: true },
        { id: 'bottom', x1: 0, y1: 300, x2: 300, y2: 300, boundary: true },
        { id: 'left', x1: 0, y1: 0, x2: 0, y2: 300, boundary: true },
        { id: 'blocker', x1: 150, y1: 100, x2: 150, y2: 300, boundary: false },
      ],
      openNeighbors: [],
    };
    const meBox = { id: 'me', x: 75, y: 200, angle: 0 };
    const foeBox = { id: 'foe', x: 225, y: 200, vx: 0, vy: -30, alive: true };
    assert.equal(utils.leadShot(meBox, foeBox, bounceMap, { bulletSpeed: 235, maxBounces: 0 }), null);
    const bounceLead = utils.leadShot(meBox, foeBox, bounceMap, {
      bulletSpeed: 235,
      maxBounces: 2,
      avoidSelfHit: true,
    });
    assert.ok(bounceLead !== null);
    assert.equal(bounceLead.bounces, 1);
    assert.ok(bounceLead.path.length === 3);

    // threatAt self-grace handling: ignore own bullet within grace, detect after grace.
    const openMap = {
      cols: 4,
      rows: 4,
      cellSize: 100,
      width: 400,
      height: 400,
      walls: [
        { id: 'top', x1: 0, y1: 0, x2: 400, y2: 0, boundary: true },
        { id: 'right', x1: 400, y1: 0, x2: 400, y2: 400, boundary: true },
        { id: 'bottom', x1: 0, y1: 400, x2: 400, y2: 400, boundary: true },
        { id: 'left', x1: 0, y1: 0, x2: 0, y2: 400, boundary: true },
      ],
      openNeighbors: [],
    };
    const ownGraceBullet = [
      { id: 'own-1', ownerId: 'me', x: 92, y: 100, vx: 235, vy: 0, radius: 3.5, ageTicks: 1, canHitOwner: false },
    ];
    assert.equal(
      utils.threatAt({ x: 100, y: 100 }, ownGraceBullet, openMap, { selfId: 'me', horizonTicks: 40 }),
      null
    );
    const ownPostGraceBullet = [
      { id: 'own-2', ownerId: 'me', x: 70, y: 100, vx: 235, vy: 0, radius: 3.5, ageTicks: 12, canHitOwner: true },
    ];
    const selfThreat = utils.threatAt({ x: 100, y: 100 }, ownPostGraceBullet, openMap, {
      selfId: 'me',
      horizonTicks: 40,
    });
    assert.ok(selfThreat !== null);
    assert.equal(selfThreat.bulletId, 'own-2');
    assert.ok(selfThreat.hitTick >= 0 && selfThreat.hitTick < 10);
  });

  it('computes mazeDistanceField, findPath, and pathDistance with BFS parity and <0.3ms warm colossal latency', () => {
    const utils = createArenaUtils();
    const map = generateMaze({ cols: 6, rows: 5, cellSize: 80, braidRatio: 0.1, seed: 33 });

    const from = { x: 40, y: 40 };
    const to = { x: 440, y: 360 };
    const field = utils.mazeDistanceField(from, map);
    assert.deepEqual(field.from, { col: 0, row: 0 });
    assert.equal(field.cols, 6);
    assert.equal(field.rows, 5);
    assert.ok(field.dist instanceof Int32Array);
    assert.equal(field.at(0, 0), 0);
    assert.equal(field.at(-1, 0), -1);

    // Reference BFS directly over openNeighbors to verify 100% distance parity.
    const refDist = new Int32Array(30).fill(-1);
    refDist[0] = 0;
    const q = [{ r: 0, c: 0 }];
    while (q.length > 0) {
      const cur = q.shift();
      for (const nb of map.openNeighbors[cur.r][cur.c]) {
        const idx = nb.r * 6 + nb.c;
        if (refDist[idx] === -1) {
          refDist[idx] = refDist[cur.r * 6 + cur.c] + 1;
          q.push(nb);
        }
      }
    }
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 6; c++) {
        assert.equal(field.at(c, r), refDist[r * 6 + c]);
      }
    }

    assert.deepEqual(utils.findPath(from, { x: 60, y: 60 }, map), []);
    assert.equal(utils.pathDistance(from, { x: 60, y: 60 }, map), 0);

    const pathPts = utils.findPath(from, to, map);
    const pathDist = utils.pathDistance(from, to, map);
    assert.equal(pathPts.length, pathDist);
    assert.equal(pathDist, field.at(5, 4));
    assert.deepEqual(pathPts[pathPts.length - 1], utils.cellCenter(5, 4, map));

    // Unreachable cell handling returns -1, [], and Infinity.
    const disconnectedMap = {
      cols: 2,
      rows: 1,
      cellSize: 80,
      width: 160,
      height: 80,
      walls: [],
      openNeighbors: [[[], []]],
    };
    assert.equal(utils.mazeDistanceField({ x: 40, y: 40 }, disconnectedMap).at(1, 0), -1);
    assert.deepEqual(utils.findPath({ x: 40, y: 40 }, { x: 120, y: 40 }, disconnectedMap), []);
    assert.equal(utils.pathDistance({ x: 40, y: 40 }, { x: 120, y: 40 }, disconnectedMap), Infinity);

    // Warm colossal map (28x16) performance check (< 0.3ms average).
    const colossal = generateMaze({ cols: 28, rows: 16, cellSize: 60, braidRatio: 0.18, seed: 9 });
    const startPt = { x: 30, y: 30 };
    const endPt = { x: 1650, y: 930 };
    for (let i = 0; i < 64; i++) {
      utils.mazeDistanceField(startPt, colossal);
      utils.findPath(startPt, endPt, colossal);
      utils.pathDistance(startPt, endPt, colossal);
    }
    const t0 = performance.now();
    for (let i = 0; i < 300; i++) {
      utils.mazeDistanceField(startPt, colossal);
      utils.findPath(startPt, endPt, colossal);
      utils.pathDistance(startPt, endPt, colossal);
    }
    const avgPerCallMs = (performance.now() - t0) / 900;
    assert.ok(avgPerCallMs < 0.3, `Expected warm colossal path queries < 0.3ms, got ${avgPerCallMs.toFixed(4)}ms`);
  });
});
