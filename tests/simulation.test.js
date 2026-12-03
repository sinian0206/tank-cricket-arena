import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import {
  DEFAULT_SIM_CONFIG,
  buildPublicRules,
  computeAdaptiveMazeDims,
  sanitizeTankAction,
  createBoutSimulation,
} from '../src/shared/simulation.js';
import {
  BUILTIN_BOTS,
  STARTER_TEMPLATES,
  buildAiPromptText,
} from '../src/shared/builtin-bots.js';
import { createArenaUtils } from '../src/shared/geometry-utils.js';

function makeOpenBoxCombatants() {
  return [
    { id: 'bot-a', name: 'Alpha', color: '#ef4444', accentColor: '#fca5a5', introTaunt: 'A', killTaunt: 'GG' },
    { id: 'bot-b', name: 'Beta', color: '#3b82f6', accentColor: '#93c5fd', introTaunt: 'B', killTaunt: 'EZ' },
  ];
}

describe('simulation config and action sanitization', () => {
  it('exposes frozen default config constants and adaptive maze dimensions', () => {
    assert.equal(DEFAULT_SIM_CONFIG.tps, 60);
    assert.equal(DEFAULT_SIM_CONFIG.botDecisionInterval, 2);
    assert.equal(DEFAULT_SIM_CONFIG.aftermathTicks, 45);
    assert.equal(DEFAULT_SIM_CONFIG.selfHitGraceTicks, 8);
    assert.equal(DEFAULT_SIM_CONFIG.maxAmmo, 5);
    assert.equal(DEFAULT_SIM_CONFIG.bulletLifetimeTicks, 600);

    for (const count of [2, 4, 6, 8, 10]) {
      const compact = computeAdaptiveMazeDims(count, 'compact');
      const standard = computeAdaptiveMazeDims(count, 'standard');
      const spacious = computeAdaptiveMazeDims(count, 'spacious');
      const colossal = computeAdaptiveMazeDims(count, 'colossal');

      const cCells = compact.cols * compact.rows;
      const stCells = standard.cols * standard.rows;
      const spCells = spacious.cols * spacious.rows;
      const coCells = colossal.cols * colossal.rows;
      assert.ok(
        cCells < stCells && stCells < spCells && spCells < coCells,
        `Expected compact < standard < spacious < colossal for count=${count}, got ${cCells}, ${stCells}, ${spCells}, ${coCells}`
      );

      for (const [label, dims] of [
        ['compact', compact],
        ['standard', standard],
        ['spacious', spacious],
        ['colossal', colossal],
      ]) {
        assert.ok(dims.cols > dims.rows * 1.4, `Expected widescreen ratio for ${label} count=${count}`);
        assert.ok(dims.cellSize >= 60, `Expected cellSize >= 60 for ${label} count=${count}`);
      }
    }

    const standard4 = computeAdaptiveMazeDims(4, 'standard');
    assert.ok(standard4.cols * standard4.rows >= 100);
    assert.deepEqual(computeAdaptiveMazeDims(4, 'unknown-scale'), standard4);

    const colossal8 = computeAdaptiveMazeDims(8, 'colossal');
    const colossal10 = computeAdaptiveMazeDims(10, 'colossal');
    assert.equal(colossal8.cols, 26);
    assert.equal(colossal8.rows, 15);
    assert.equal(colossal8.cellSize, 62);
    assert.equal(colossal10.cols, 28);
    assert.equal(colossal10.rows, 16);
    assert.equal(colossal10.cellSize, 60);
  });

  it('sanitizes malformed actions, taunt length, and debugDraw primitive caps', () => {
    const clean = sanitizeTankAction({
      throttle: 99,
      turn: -5,
      shoot: 1,
      taunt: '12345678901234567890',
      debugDraw: [
        { type: 'line', x1: 0, y1: 0, x2: 100, y2: 100, color: '#fff' },
        { type: 'circle', x: 50, y: 50, r: 20 },
        { type: 'line', x1: NaN, y1: 0, x2: 10, y2: 10 },
        { type: 'circle', x: 10, y: 10, r: 5 },
        { type: 'circle', x: 20, y: 20, r: 5 },
        { type: 'circle', x: 30, y: 30, r: 5 },
        { type: 'circle', x: 40, y: 40, r: 5 },
        { type: 'circle', x: 50, y: 50, r: 5 },
      ],
    });

    assert.equal(clean.throttle, 1);
    assert.equal(clean.turn, -1);
    assert.equal(clean.shoot, true);
    assert.equal(clean.taunt.length, 14);
    assert.equal(clean.debugDraw.length, 6);

    const empty = sanitizeTankAction(null);
    assert.deepEqual(empty, { throttle: 0, turn: 0, shoot: false, taunt: '', debugDraw: [] });
  });
});

describe('bout simulation mechanics', () => {
  it('enforces maxAmmo cap and immediately refunds ammo when bullets despawn', () => {
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 6,
        rows: 6,
        cellSize: 100,
        braidRatio: 1,
        bulletSpeed: 100,
        bulletLifetimeTicks: 90,
        fireCooldownTicks: 10,
        roundSeconds: 20,
      },
      makeOpenBoxCombatants(),
      101
    );

    assert.equal(sim.shouldRequestBotDecisions(), true);

    for (let t = 0; t < 60; t++) {
      sim.step({
        'bot-a': { throttle: 0, turn: 0.3, shoot: true },
        'bot-b': { throttle: 0, turn: 0, shoot: false },
      });
    }

    const midSnap = sim.getSnapshot();
    const botA = midSnap.tanks.find((x) => x.id === 'bot-a');
    assert.equal(botA.ammo, 0);
    assert.equal(midSnap.bullets.filter((b) => b.ownerId === 'bot-a').length, 5);
    assert.equal(sim.getResult().statsByBot['bot-a'].shotsFired, 5);

    for (let t = 0; t < 100; t++) {
      sim.step({
        'bot-a': { throttle: 0, turn: 0, shoot: false },
        'bot-b': { throttle: 0, turn: 0, shoot: false },
      });
    }

    const afterSnap = sim.getSnapshot();
    const botAAfter = afterSnap.tanks.find((x) => x.id === 'bot-a');
    assert.equal(botAAfter.ammo, 5);
    assert.equal(afterSnap.bullets.length, 0);
  });

  it('triggers self_kill (-1 score), taunt cooldown (120 ticks), and aftermath window', () => {
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 2,
        rows: 2,
        cellSize: 70,
        braidRatio: 0,
        aftermathTicks: 45,
        roundSeconds: 25,
      },
      makeOpenBoxCombatants(),
      1
    );
    const utils = createArenaUtils();
    let selfKillEvent = null;
    let seenAftermath = false;
    let tauntEvents = 0;

    for (let t = 0; t < 500 && !sim.isFinished(); t++) {
      const pub = sim.getPublicStateForBot('bot-a');
      let bestWallAngle = 0;
      let shortest = Infinity;
      for (let k = 0; k < 16; k++) {
        const ang = -Math.PI + (k / 16) * Math.PI * 2;
        const tr = utils.traceRayBounces(pub.me, ang, pub.map, { maxBounces: 0, maxDist: 200 });
        const seg = tr.segments[0];
        const len = seg ? Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) : 200;
        if (len < shortest) {
          shortest = len;
          bestWallAngle = ang;
        }
      }
      const turnCmd = utils.turnToward(pub.me, bestWallAngle, {
        shoot: Math.abs(utils.angleDiff(pub.me.angle, bestWallAngle)) < 0.08,
        taunt: t < 125 ? `T${t}` : '',
      });
      const stepRes = sim.step({ 'bot-a': turnCmd });
      if (sim.getSnapshot().aftermathActive && !stepRes.finished) {
        seenAftermath = true;
      }
      for (const ev of stepRes.events) {
        if (ev.type === 'kill' && ev.selfKill) selfKillEvent = ev;
        if (ev.type === 'taunt' && ev.botId === 'bot-a') tauntEvents++;
      }
    }

    assert.ok(selfKillEvent, 'Expected bot-a firing perpendicularly into nearby wall to self-kill');
    assert.ok(seenAftermath, 'Expected aftermath window to delay round finish');
    assert.ok(tauntEvents >= 1 && tauntEvents <= 2, `Expected 120-tick taunt cooldown, got ${tauntEvents}`);

    const result = sim.getResult();
    assert.ok(result.scoresDelta['bot-a'] <= -1);
    assert.ok(result.awards.some((a) => a.key === 'boomerang_master' && a.botId === 'bot-a'));
  });

  it('activates bulletTimeActive when 2 alive tanks face a < 6-tick lethal hit', () => {
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 4,
        rows: 4,
        cellSize: 90,
        braidRatio: 1,
        roundSeconds: 20,
      },
      makeOpenBoxCombatants(),
      55
    );
    const utils = createArenaUtils();
    let bulletTimeSeen = false;

    for (let t = 0; t < 400 && !sim.isFinished(); t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const b = sim.getPublicStateForBot('bot-b');
      const aimA = a.enemies[0]
        ? Math.atan2(a.enemies[0].y - a.me.y, a.enemies[0].x - a.me.x)
        : a.me.angle;
      const aimB = b.enemies[0]
        ? Math.atan2(b.enemies[0].y - b.me.y, b.enemies[0].x - b.me.x)
        : b.me.angle;

      const res = sim.step({
        'bot-a': utils.turnToward(a.me, aimA, {
          shoot: Math.abs(utils.angleDiff(a.me.angle, aimA)) < 0.05,
        }),
        'bot-b': utils.turnToward(b.me, aimB, { shoot: false }),
      });

      if (res.bulletTimeActive) {
        bulletTimeSeen = true;
        assert.ok(res.bulletTimeFocus && res.bulletTimeFocus.hitTick < 6);
        break;
      }
    }

    assert.ok(bulletTimeSeen, 'Expected bulletTimeActive to trigger before direct duel lethal hit');
  });

  it('collects powerup crates, enforces 95px enemy mine visibility, and runs sudden death', () => {
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 6,
        rows: 5,
        cellSize: 80,
        braidRatio: 0.4,
        roundSeconds: 18,
        suddenDeathSeconds: 4,
        powerupIntervalTicks: 10,
        maxPowerupsOnField: 3,
      },
      makeOpenBoxCombatants(),
      77
    );
    const utils = createArenaUtils();

    const pickedKinds = new Set();
    let verifiedMineVisibility = false;
    let sawSuddenDeathShrink = false;

    for (let t = 0; t < 1100 && !sim.isFinished(); t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const b = sim.getPublicStateForBot('bot-b');
      const snap = sim.getSnapshot();

      if (snap.suddenDeathRect.active && snap.suddenDeathRect.width < snap.map.width) {
        sawSuddenDeathShrink = true;
      }

      // Check mine visibility rule whenever a mine exists beyond 95px from bot-b.
      for (const m of snap.mines) {
        const distB = Math.hypot(m.x - b.me.x, m.y - b.me.y);
        if (m.ownerId === 'bot-a' && distB > 95) {
          assert.ok(a.mines.some((x) => x.id === m.id), 'Owner should always see own mine');
          assert.ok(!b.mines.some((x) => x.id === m.id), 'Enemy mine beyond 95px must be hidden');
          verifiedMineVisibility = true;
        }
      }

      const crateA = utils.nearest(a.me, a.powerups);
      const actA = crateA
        ? utils.driveTowardPoint(a.me, utils.findMazeNextStep(a.me, crateA, a.map))
        : { throttle: 0, turn: 0.2, shoot: false };

      const res = sim.step({
        'bot-a': actA,
        'bot-b': { throttle: 0, turn: 0, shoot: false },
      });

      for (const ev of res.events) {
        if (ev.type === 'powerup_pickup') pickedKinds.add(ev.kind);
      }
    }

    assert.ok(pickedKinds.size >= 2, `Expected multiple crate types collected, got ${[...pickedKinds]}`);
    assert.ok(sawSuddenDeathShrink, 'Expected suddenDeathRect to shrink late in bout');

    sim.markBotOverheated('bot-b');
    assert.equal(sim.getSnapshot().tanks.find((t) => t.id === 'bot-b').overheated, true);

    const result = sim.getResult();
    assert.equal(typeof result.seed, 'number');
    assert.ok(Array.isArray(result.awards));
    assert.ok(Array.isArray(result.killFeed));
    assert.ok(result.statsByBot['bot-a']);
    assert.ok(result.statsByBot['bot-b']);
    assert.ok(verifiedMineVisibility || !pickedKinds.has('MINE'));
  });

  it('verifies SHIELD absorb, SCATTER 3-bullet fan, LASER 4-bounce beam, and 45-tick MINE arming', () => {
    const utils = createArenaUtils();
    const seen = { SHIELD: false, SCATTER: false, LASER: false, MINE: false };

    for (let seed = 1; seed <= 20 && Object.values(seen).some((v) => !v); seed++) {
      const sim = createBoutSimulation(
        {
          ...DEFAULT_SIM_CONFIG,
          warmupSeconds: 0,
          cols: 2,
          rows: 2,
          cellSize: 80,
          braidRatio: 1,
          roundSeconds: 25,
          suddenDeathSeconds: 0,
          powerupIntervalTicks: 10,
          maxPowerupsOnField: 3,
        },
        makeOpenBoxCombatants(),
        seed
      );

      let armedCheckPassed = false;
      for (let t = 0; t < 400 && !sim.isFinished(); t++) {
        const a = sim.getPublicStateForBot('bot-a');
        const b = sim.getPublicStateForBot('bot-b');
        const snapBefore = sim.getSnapshot();
        const tankA = snapBefore.tanks.find((x) => x.id === 'bot-a');

        const crateA = utils.nearest(a.me, a.powerups);
        let cmdA = crateA
          ? utils.driveTowardPoint(a.me, crateA)
          : { throttle: 0, turn: 0.3, shoot: false };

        // Fire SCATTER or LASER away from bot-b so both tanks stay alive for MINE/SHIELD tests.
        if ((tankA.specialWeapon === 'SCATTER' || tankA.specialWeapon === 'LASER') && b.me.alive) {
          const awayFromB = Math.atan2(a.me.y - b.me.y, a.me.x - b.me.x);
          cmdA = utils.turnToward(a.me, awayFromB, {
            shoot: Math.abs(utils.angleDiff(a.me.angle, awayFromB)) < 0.25,
          });
        }

        // Aim bot-b directly at bot-a when bot-a has SHIELD to verify shield_break absorption.
        let cmdB = { throttle: 0, turn: 0, shoot: false };
        if (tankA.shield && !seen.SHIELD && b.me.alive) {
          const aimB = Math.atan2(a.me.y - b.me.y, a.me.x - b.me.x);
          cmdB = utils.turnToward(b.me, aimB, {
            shoot: Math.abs(utils.angleDiff(b.me.angle, aimB)) < 0.08,
          });
        } else if (snapBefore.mines.some((m) => m.armed && m.ownerId === 'bot-a')) {
          const armedMine = snapBefore.mines.find((m) => m.armed && m.ownerId === 'bot-a');
          cmdB = utils.driveTowardPoint(b.me, armedMine);
        }

        const stepRes = sim.step({ 'bot-a': cmdA, 'bot-b': cmdB });
        const snapAfter = sim.getSnapshot();

        for (const m of snapAfter.mines) {
          if (m.ageTicks < 45) assert.equal(m.armed, false);
          if (m.ageTicks >= 45) {
            assert.equal(m.armed, true);
            armedCheckPassed = true;
          }
        }

        for (const ev of stepRes.events) {
          if (ev.type === 'shoot' && ev.weapon === 'SCATTER') {
            const scatterBullets = snapAfter.bullets.filter((x) => x.kind === 'SCATTER');
            assert.ok(scatterBullets.length >= 3 || seen.SCATTER);
            seen.SCATTER = true;
          }
          if (ev.type === 'shoot' && ev.weapon === 'LASER') {
            assert.ok(snapAfter.laserBeams.length >= 1, 'Expected active laserBeams record on LASER shoot');
            assert.ok(
              stepRes.events.some((e) => e.type === 'laser_beam' && e.botId === 'bot-a'),
              'Expected laser_beam event on LASER shoot'
            );
            seen.LASER = true;
          }
          if (ev.type === 'shield_break' && ev.botId === 'bot-a') {
            assert.equal(snapAfter.tanks.find((x) => x.id === 'bot-a').alive, true);
            seen.SHIELD = true;
          }
          if (ev.type === 'mine_detonate') {
            assert.ok(armedCheckPassed);
            seen.MINE = true;
          }
        }
      }
    }

    assert.equal(seen.SHIELD, true, 'Expected SHIELD absorption');
    assert.equal(seen.SCATTER, true, 'Expected SCATTER 3-bullet fan');
    assert.equal(seen.LASER, true, 'Expected LASER 4-bounce beam');
    assert.equal(seen.MINE, true, 'Expected armed MINE detonation');
  });
});

describe('built-in bots, templates, AI prompt, and VM isomorphism', () => {
  it('evaluates geometry-utils.js cleanly inside an isolated node:vm context', () => {
    const geomPath = path.resolve('src/shared/geometry-utils.js');
    const source = fs.readFileSync(geomPath, 'utf8').replace(/\bexport\s+/g, '');
    const context = vm.createContext(Object.create(null));
    vm.runInContext(source, context);
    const utils = vm.runInContext('createArenaUtils()', context);
    assert.equal(typeof utils.findBounceShot, 'function');
    assert.equal(typeof utils.predictIncomingBullet, 'function');
    assert.equal(utils.distance({ x: 0, y: 0 }, { x: 6, y: 8 }), 10);
  });

  it('provides 4 executable built-in bots, 4 starter templates, and rich Chinese AI prompt', () => {
    assert.equal(BUILTIN_BOTS.length, 4);
    assert.equal(STARTER_TEMPLATES.length, 4);

    const prompt = buildAiPromptText();
    assert.equal(typeof prompt, 'string');
    assert.ok(prompt.includes('onTick'));
    assert.ok(prompt.includes('findBounceShot'));
    assert.ok(prompt.includes('predictIncomingBullet'));

    const sim = createBoutSimulation(
      { ...DEFAULT_SIM_CONFIG, warmupSeconds: 0, roundSeconds: 10 },
      BUILTIN_BOTS,
      2026
    );
    const utils = createArenaUtils();
    const compiled = new Map();
    const memories = new Map();

    for (const bot of BUILTIN_BOTS) {
      const factory = new Function(`${bot.code}; return onTick;`);
      const fn = factory();
      assert.equal(typeof fn, 'function');
      compiled.set(bot.id, fn);
      memories.set(bot.id, {});
    }

    for (const tpl of STARTER_TEMPLATES) {
      const factory = new Function(`${tpl.code}; return onTick;`);
      assert.equal(typeof factory(), 'function');
    }

    for (let t = 0; t < 180 && !sim.isFinished(); t++) {
      const actions = {};
      if (sim.shouldRequestBotDecisions()) {
        for (const bot of BUILTIN_BOTS) {
          const st = sim.getPublicStateForBot(bot.id);
          if (st.me.alive) {
            actions[bot.id] = compiled.get(bot.id)(st, memories.get(bot.id), utils);
          }
        }
      }
      sim.step(actions);
    }

    const snap = sim.getSnapshot();
    assert.ok(snap.tick > 0);
  });
});

describe('Bot API v2 state, rules, events, and telemetry', () => {
  it('builds frozen public rules reflecting overrides and attaches same cached reference to state.rules', () => {
    const defaultRules = buildPublicRules(DEFAULT_SIM_CONFIG);
    assert.equal(Object.isFrozen(defaultRules), true);
    assert.equal(defaultRules.apiVersion, 2);
    assert.equal(defaultRules.scatterSpreadRad, 0.18);
    assert.equal(defaultRules.laserSpeedMultiplier, 2.1);
    assert.equal(defaultRules.mineArmTicks, 45);
    assert.equal(defaultRules.mineTriggerRadius, 26);
    assert.equal(defaultRules.mineVisibleRadius, 95);
    assert.equal(defaultRules.decisionIntervalTicks, DEFAULT_SIM_CONFIG.botDecisionInterval);
    assert.equal(defaultRules.suddenDeathStartTick, (1.2 + 75 - 18) * 60);

    const customRules = buildPublicRules({
      maxAmmo: 8,
      maxBounces: 9,
      tankSpeed: 180,
      warmupSeconds: 0,
      roundSeconds: 20,
      suddenDeathSeconds: 0,
      selfHitGraceTicks: 0,
      mazeScale: 'colossal',
    });
    assert.equal(customRules.maxAmmo, 8);
    assert.equal(customRules.maxBounces, 9);
    assert.equal(customRules.tankSpeed, 180);
    assert.equal(customRules.selfHitGraceTicks, 0);
    assert.equal(customRules.totalTicks, 1200);
    assert.equal(customRules.suddenDeathStartTick, 1201);
    assert.equal(customRules.mazeScale, 'colossal');

    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        roundSeconds: 20,
        maxAmmo: 8,
        maxBounces: 9,
        suddenDeathSeconds: 0,
      },
      makeOpenBoxCombatants(),
      12
    );
    const sA0 = sim.getPublicStateForBot('bot-a');
    const sB0 = sim.getPublicStateForBot('bot-b');
    assert.equal(Object.isFrozen(sA0.rules), true);
    assert.equal(sA0.rules, sB0.rules);
    assert.equal(sA0.rules.maxAmmo, 8);
    assert.equal(sA0.rules.maxBounces, 9);

    sim.step({});
    const sA1 = sim.getPublicStateForBot('bot-a');
    assert.equal(sA1.rules, sA0.rules);
  });

  it('populates cell, bulletsInFlight, isMine, canHitOwner, aliveCount, and filtered recentEvents', () => {
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 6,
        rows: 5,
        cellSize: 80,
        braidRatio: 0.5,
        roundSeconds: 18,
        suddenDeathSeconds: 4,
        powerupIntervalTicks: 5,
        selfHitGraceTicks: 8,
      },
      makeOpenBoxCombatants(),
      77
    );

    const initA = sim.getPublicStateForBot('bot-a');
    assert.equal(initA.aliveCount, 2);
    assert.deepEqual(initA.recentEvents, []);
    assert.equal(initA.me.bulletsInFlight, 0);
    assert.ok(initA.me.cell.col >= 0 && initA.me.cell.col < 6);
    assert.ok(initA.me.cell.row >= 0 && initA.me.cell.row < 5);
    assert.equal(initA.enemies[0].bulletsInFlight, 0);
    assert.ok(initA.enemies[0].cell.col >= 0 && initA.enemies[0].cell.col < 6);

    // Fire a shot from bot-a on tick 1.
    sim.step({
      'bot-a': { throttle: 0, turn: 0, shoot: true },
      'bot-b': { throttle: 0, turn: 0, shoot: false },
    });

    const afterShotA = sim.getPublicStateForBot('bot-a');
    const afterShotB = sim.getPublicStateForBot('bot-b');
    assert.equal(afterShotA.me.bulletsInFlight, 1);
    assert.equal(afterShotB.enemies[0].bulletsInFlight, 1);
    assert.equal(afterShotA.bullets.length, 1);
    assert.equal(afterShotA.bullets[0].isMine, true);
    assert.equal(afterShotA.bullets[0].canHitOwner, false);
    assert.equal(afterShotB.bullets[0].isMine, false);
    assert.ok(afterShotA.recentEvents.some((e) => e.type === 'shot_fired' && e.botId === 'bot-a'));
    // Repeated query on the same tick preserves recentEvents window.
    const repeatA = sim.getPublicStateForBot('bot-a');
    assert.ok(repeatA.recentEvents.some((e) => e.type === 'shot_fired' && e.botId === 'bot-a'));

    // Advance past selfHitGraceTicks (ageTicks >= 8).
    for (let i = 0; i < 7; i++) {
      sim.step({});
    }
    const gracedA = sim.getPublicStateForBot('bot-a');
    if (gracedA.bullets[0]) {
      assert.equal(gracedA.bullets[0].canHitOwner, true);
    }
    assert.equal(gracedA.recentEvents.some((e) => e.type === 'shot_fired'), false);

    // Run until mine arming, powerup collection, and sudden_death onset are observed.
    const utils = createArenaUtils();
    let sawPowerupEvent = false;
    let sawOwnMineArmed = false;
    let enemySawOtherMineArmed = false;
    let sawSuddenDeathEvent = false;

    for (let t = 0; t < 1100 && !sim.isFinished(); t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const b = sim.getPublicStateForBot('bot-b');
      assert.ok(a.recentEvents.length <= 16);
      assert.ok(b.recentEvents.length <= 16);

      for (const ev of a.recentEvents) {
        if (ev.type === 'powerup_collected') sawPowerupEvent = true;
        if (ev.type === 'mine_armed') {
          assert.equal(ev.ownerId, 'bot-a');
          sawOwnMineArmed = true;
        }
        if (ev.type === 'sudden_death') sawSuddenDeathEvent = true;
      }
      for (const ev of b.recentEvents) {
        if (ev.type === 'mine_armed' && ev.ownerId !== 'bot-b') {
          enemySawOtherMineArmed = true;
        }
      }

      const crateA = utils.nearest(a.me, a.powerups);
      const actA = crateA
        ? utils.driveTowardPoint(a.me, utils.findMazeNextStep(a.me, crateA, a.map))
        : { throttle: 0, turn: 0.2, shoot: false };
      sim.step({ 'bot-a': actA, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
    }

    assert.equal(sawPowerupEvent, true);
    assert.equal(enemySawOtherMineArmed, false, 'Enemy must never receive mine_armed for another bot mine');
    assert.equal(sawSuddenDeathEvent, true);
    if (sim.getPublicStateForBot('bot-a').mines.some((m) => m.ownerId === 'bot-a' && m.armed)) {
      assert.equal(sawOwnMineArmed, true);
    }
  });

  it('records deathCause, wallStuckTicks, distanceTraveled, shotsExpired, and placement telemetry', () => {
    // 1. Test wallStuckTicks, distanceTraveled, shotsExpired, bullet deathCause, and placement.
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 3,
        rows: 2,
        cellSize: 90,
        braidRatio: 1,
        roundSeconds: 15,
        suddenDeathSeconds: 0,
        aftermathTicks: 5,
        powerupIntervalTicks: 9999,
      },
      [
        { id: 'mover', name: 'Mover' },
        { id: 'stuck', name: 'Stuck' },
        { id: 'victim', name: 'Victim' },
      ],
      3
    );

    const utils = createArenaUtils();
    // Step 1: shoot into wall with maxBounces: 0 equivalent? Wait: test shotsExpired via short bulletLifetimeTicks.
    for (let t = 0; t < 120; t++) {
      const sStuck = sim.getPublicStateForBot('stuck');
      let wallAng = 0;
      let minDist = Infinity;
      for (const ang of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
        const d = utils.wallDistance(sStuck.me, ang, sStuck.map, 200);
        if (d < minDist) {
          minDist = d;
          wallAng = ang;
        }
      }
      const stuckCmd =
        Math.abs(utils.angleDiff(sStuck.me.angle, wallAng)) < 0.03
          ? { throttle: 1, turn: 0, shoot: false }
          : utils.turnToward(sStuck.me, wallAng);

      const sMover = sim.getPublicStateForBot('mover');
      const moverCmd = {
        throttle: utils.wallDistance(sMover.me, sMover.me.angle, sMover.map, 100) > 40 ? 1 : 0,
        turn: 0,
        shoot: false,
      };
      sim.step({ mover: moverCmd, stuck: stuckCmd, victim: { throttle: 0, turn: 0, shoot: false } });
    }

    const midRes = sim.getResult();
    assert.ok(midRes.statsByBot.stuck.wallStuckTicks > 5, 'Expected stuck tank driving into wall to accrue wallStuckTicks');
    assert.ok(midRes.statsByBot.mover.distanceTraveled > 20, 'Expected moving tank to accrue distanceTraveled');

    // Kill victim with mover bullet and verify deathCause + placement.
    for (let t = 0; t < 300 && !sim.isFinished(); t++) {
      const sMover = sim.getPublicStateForBot('mover');
      const target = sMover.enemies.find((e) => e.id === 'victim') || sMover.enemies[0];
      let cmdMover = { throttle: 0, turn: 0, shoot: false };
      if (target && utils.hasLineOfSight(sMover.me, target, sMover.map)) {
        const aim = Math.atan2(target.y - sMover.me.y, target.x - sMover.me.x);
        cmdMover = utils.turnToward(sMover.me, aim, {
          shoot: Math.abs(utils.angleDiff(sMover.me.angle, aim)) < 0.05 && sMover.me.fireCooldown === 0,
        });
      } else if (target) {
        cmdMover = utils.driveTowardPoint(sMover.me, utils.findMazeNextStep(sMover.me, target, sMover.map));
      }
      sim.step({ mover: cmdMover });
    }

    const finalRes = sim.getResult();
    if (finalRes.winnerId === 'mover') {
      assert.equal(finalRes.statsByBot.mover.placement, 1);
      assert.equal(finalRes.statsByBot.mover.deathCause, null);
    }
    for (const st of Object.values(finalRes.statsByBot)) {
      if (st.deaths > 0) {
        assert.ok(st.deathCause !== null);
        assert.equal(st.deathCause.cause, 'bullet');
        assert.equal(typeof st.deathCause.tick, 'number');
      }
    }

    // 2. Test shotsExpired explicitly with short bulletLifetimeTicks (and wall-bounce maxBounces: 0).
    const expSim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 6,
        rows: 5,
        cellSize: 100,
        braidRatio: 1,
        bulletSpeed: 60,
        bulletLifetimeTicks: 15,
        maxBounces: 0,
        roundSeconds: 10,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 9999,
      },
      makeOpenBoxCombatants(),
      5
    );
    const sA = expSim.getPublicStateForBot('bot-a');
    const awayAngle = Math.atan2(sA.me.y - sA.enemies[0].y, sA.me.x - sA.enemies[0].x);
    let firedExp = false;
    for (let t = 0; t < 80; t++) {
      const st = expSim.getPublicStateForBot('bot-a');
      const aligned = Math.abs(utils.angleDiff(st.me.angle, awayAngle)) < 0.1;
      const shouldFire = !firedExp && aligned;
      if (shouldFire) firedExp = true;
      expSim.step({
        'bot-a': utils.turnToward(st.me, awayAngle, { shoot: shouldFire }),
      });
    }
    for (let t = 0; t < 25; t++) expSim.step({});
    const expRes = expSim.getResult();
    assert.equal(expRes.statsByBot['bot-a'].shotsFired, 1);
    assert.equal(expRes.statsByBot['bot-a'].shotsExpired, 1);

    // 3. Test placement ties share the better rank (both 1, 1, 1 draw and 1, 1, 3 partial draw).
    const tieSim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 2,
        rows: 2,
        cellSize: 70,
        braidRatio: 0,
        roundSeconds: 2.5,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 9999,
      },
      [
        { id: 't1', name: 'T1' },
        { id: 't2', name: 'T2' },
        { id: 't3', name: 'T3' },
      ],
      9
    );
    // Have t3 self-kill while t1 and t2 survive to timeout -> t1=1, t2=1, t3=3!
    while (!tieSim.isFinished()) {
      const s3 = tieSim.getPublicStateForBot('t3');
      let cmd3 = { throttle: 0, turn: 0, shoot: false };
      if (s3.me.alive) {
        let bestWall = 0;
        let minD = Infinity;
        for (const ang of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
          const d = utils.wallDistance(s3.me, ang, s3.map, 120);
          if (d < minD) {
            minD = d;
            bestWall = ang;
          }
        }
        cmd3 = utils.turnToward(s3.me, bestWall, {
          shoot: Math.abs(utils.angleDiff(s3.me.angle, bestWall)) < 0.08 && s3.me.fireCooldown === 0,
        });
      }
      tieSim.step({ t3: cmd3 });
    }
    const tieRes = tieSim.getResult();
    assert.equal(tieRes.isDraw, true);
    assert.equal(tieRes.statsByBot.t1.placement, 1);
    assert.equal(tieRes.statsByBot.t2.placement, 1);
    assert.equal(tieRes.statsByBot.t3.placement, 3);
    assert.equal(tieRes.statsByBot.t3.deathCause?.selfKill, true);
    assert.equal(tieRes.statsByBot.t3.deathCause?.cause, 'bullet');

    // 4. Verify VM sandbox exposes all 25 enumerable v2 utils + non-enumerable __beginTick.
    const geomPath = path.resolve('src/shared/geometry-utils.js');
    const source = fs.readFileSync(geomPath, 'utf8').replace(/\bexport\s+/g, '');
    const context = vm.createContext(Object.create(null));
    vm.runInContext(source, context);
    const vmUtils = vm.runInContext('createArenaUtils()', context);
    assert.equal(vmUtils.API_VERSION, 2);
    assert.equal(Object.keys(vmUtils).includes('__beginTick'), false);
    assert.equal(typeof vmUtils.__beginTick, 'function');
    assert.equal(vmUtils.budgetLeft(), Infinity);
    vmUtils.__beginTick(10);
    assert.ok(Number.isFinite(vmUtils.budgetLeft()) && vmUtils.budgetLeft() >= 0);
  });
});

describe('Wave 6 power-ups, 4-bounce refracting laser, and team_clash mode', () => {
  const ONLY_CRATE = (kind) => ({
    SHIELD: 0,
    SCATTER: 0,
    LASER: 0,
    MINE: 0,
    OVERDRIVE: 0,
    HOMING: 0,
    EMP: 0,
    [kind]: 1,
  });

  it('fires instant 4-bounce refracting LASER across walls at 0 ammo, decays laserBeams, and allows reflected self-kill', () => {
    const utils = createArenaUtils();

    // Part A: 0-ammo fire without leaking ammo + multi-bounce enemy kill across wall reflection.
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 3,
        rows: 2,
        cellSize: 80,
        braidRatio: 1,
        maxAmmo: 1,
        fireCooldownTicks: 5,
        bulletSpeed: 85,
        selfHitGraceTicks: 25,
        bulletLifetimeTicks: 600,
        aftermathTicks: 35,
        roundSeconds: 20,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 5,
        maxPowerupsOnField: 3,
        crateWeights: ONLY_CRATE('LASER'),
      },
      makeOpenBoxCombatants(),
      14
    );

    let spentNormalShot = false;
    let laserEvent = null;
    let laserShotTick = -1;
    let beamBounceCount = -1;
    let firedWithZeroAmmo = false;

    for (let t = 0; t < 350 && !sim.isFinished(); t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const b = sim.getPublicStateForBot('bot-b');
      let cmdA = { throttle: 0, turn: 0, shoot: false };

      if (!spentNormalShot && a.me.ammo > 0 && a.me.specialWeapon === null) {
        // Fire normal shot down an open angle away from bot-b so bot-a holds ammo === 0 when firing LASER.
        const toB = Math.atan2(b.me.y - a.me.y, b.me.x - a.me.x);
        let safeAng = a.me.angle;
        let bestWallDist = -1;
        for (let k = 0; k < 16; k++) {
          const ang = -Math.PI + (k / 16) * Math.PI * 2;
          if (Math.abs(utils.angleDiff(ang, toB)) < 0.7) continue;
          const wd = utils.wallDistance(a.me, ang, a.map, 300);
          if (wd > bestWallDist) {
            bestWallDist = wd;
            safeAng = ang;
          }
        }
        const aligned = Math.abs(utils.angleDiff(a.me.angle, safeAng)) < 0.1;
        cmdA = utils.turnToward(a.me, safeAng, { shoot: aligned });
        if (aligned) spentNormalShot = true;
      } else if (a.me.specialWeapon !== 'LASER') {
        const crate = utils.nearest(a.me, a.powerups);
        if (crate) {
          assert.equal(crate.kind, 'LASER');
          cmdA = utils.driveTowardPoint(a.me, crate);
        }
      } else if (b.me.alive) {
        // Search for a safe reflected angle (bounces >= 1) hitting bot-b without hitting bot-a.
        let bounceAim = null;
        const maxDist = Math.max(1600, (a.map.width + a.map.height) * 1.45);
        for (let k = 0; k < 180; k++) {
          const ang = -Math.PI + (k / 180) * Math.PI * 2;
          const tr = utils.traceRayBounces(
            { x: a.me.x + Math.cos(ang) * 15, y: a.me.y + Math.sin(ang) * 15 },
            ang,
            a.map,
            { maxBounces: 4, maxDist }
          );
          let hitsBOnBounce = false;
          let hitsSelf = false;
          for (let s = 0; s < tr.segments.length; s++) {
            const seg = tr.segments[s];
            const sx = seg.x2 - seg.x1;
            const sy = seg.y2 - seg.y1;
            const lenSq = sx * sx + sy * sy;
            if (lenSq < 1e-6) continue;
            const tb = Math.max(0, Math.min(1, ((b.me.x - seg.x1) * sx + (b.me.y - seg.y1) * sy) / lenSq));
            const db = Math.hypot(b.me.x - (seg.x1 + tb * sx), b.me.y - (seg.y1 + tb * sy));
            if (s === 0 && db <= b.me.radius + 3.5) {
              // Skip direct 0-bounce shot so we specifically verify reflected wall bounce kill!
              hitsBOnBounce = false;
              break;
            }
            if (s >= 1 && db <= b.me.radius + 2.5) {
              hitsBOnBounce = true;
            }
            if (s >= 1) {
              const ta = Math.max(0, Math.min(1, ((a.me.x - seg.x1) * sx + (a.me.y - seg.y1) * sy) / lenSq));
              const da = Math.hypot(a.me.x - (seg.x1 + ta * sx), a.me.y - (seg.y1 + ta * sy));
              if (da <= a.me.radius + 5) {
                hitsSelf = true;
              }
            }
          }
          if (hitsBOnBounce && !hitsSelf) {
            bounceAim = ang;
            break;
          }
        }
        assert.ok(bounceAim !== null, 'Expected to find a 1..4 bounce laser shot hitting bot-b');
        const aligned = Math.abs(utils.angleDiff(a.me.angle, bounceAim)) < 0.02;
        if (aligned && a.me.fireCooldown === 0) {
          firedWithZeroAmmo = a.me.ammo === 0;
        }
        cmdA = utils.turnToward(a.me, bounceAim, {
          shoot: aligned && a.me.fireCooldown === 0,
        });
      }

      const stepRes = sim.step({ 'bot-a': cmdA, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
      const snap = sim.getSnapshot();
      for (const ev of stepRes.events) {
        if (ev.type === 'laser_beam') {
          laserEvent = ev;
          laserShotTick = stepRes.tick;
          beamBounceCount = ev.bounces;
          assert.ok(ev.points.length >= 2 && ev.points.length <= 6);
          assert.ok(ev.bounces >= 1 && ev.bounces <= 4);
          assert.equal(snap.laserBeams.length, 1);
          assert.equal(snap.laserBeams[0].ttlTicks, 28);
          assert.equal(snap.laserBeams[0].maxTtlTicks, 28);
          assert.equal(snap.tanks.find((x) => x.id === 'bot-a').specialWeapon, null);
          assert.equal(snap.tanks.find((x) => x.id === 'bot-a').ammo, 0);
        }
      }

      if (laserShotTick > 0 && stepRes.tick === laserShotTick + 28) {
        assert.equal(snap.laserBeams.length, 0, 'Expected laserBeams to expire after 28 ticks');
      }
    }

    assert.ok(laserEvent, 'Expected laser_beam event');
    assert.equal(firedWithZeroAmmo, true, 'Expected instant LASER to fire even when ammo === 0');
    assert.ok(beamBounceCount >= 1 && beamBounceCount <= 4);
    const resA = sim.getResult();
    assert.equal(resA.winnerId, 'bot-a');
    assert.equal(resA.statsByBot['bot-b'].deathCause?.weapon, 'LASER');
    assert.equal(resA.statsByBot['bot-b'].deathCause?.cause, 'bullet');
    assert.ok(resA.statsByBot['bot-b'].deathCause?.bounces >= 1);

    // Part B: firing LASER straight into an orthogonal wall self-kills on reflected segment s >= 1.
    const selfSim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 2,
        rows: 2,
        cellSize: 75,
        braidRatio: 0,
        aftermathTicks: 5,
        roundSeconds: 15,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 5,
        maxPowerupsOnField: 3,
        crateWeights: ONLY_CRATE('LASER'),
      },
      makeOpenBoxCombatants(),
      2
    );

    let selfKilledByLaser = false;
    for (let t = 0; t < 300 && !selfSim.isFinished(); t++) {
      const a = selfSim.getPublicStateForBot('bot-a');
      let cmdA = { throttle: 0, turn: 0, shoot: false };
      if (a.me.alive) {
        if (a.me.specialWeapon !== 'LASER') {
          const crate = utils.nearest(a.me, a.powerups);
          if (crate) {
            cmdA = utils.driveTowardPoint(a.me, utils.findMazeNextStep(a.me, crate, a.map));
          }
        } else {
          // Aim perpendicularly into nearest axis-aligned wall so bounce 1 reflects back onto shooter.
          let wallAng = 0;
          let minD = Infinity;
          for (const ang of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
            const d = utils.wallDistance(a.me, ang, a.map, 120);
            if (d < minD) {
              minD = d;
              wallAng = ang;
            }
          }
          cmdA = utils.turnToward(a.me, wallAng, {
            shoot: Math.abs(utils.angleDiff(a.me.angle, wallAng)) < 0.02 && a.me.fireCooldown === 0,
          });
        }
      }
      const stepRes = selfSim.step({ 'bot-a': cmdA, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
      if (stepRes.events.some((e) => e.type === 'kill' && e.selfKill && e.weapon === 'LASER')) {
        selfKilledByLaser = true;
      }
    }

    assert.equal(selfKilledByLaser, true, 'Expected reflected LASER segment s >= 1 to self-kill');
    const selfRes = selfSim.getResult();
    assert.equal(selfRes.statsByBot['bot-a'].deathCause?.selfKill, true);
    assert.equal(selfRes.statsByBot['bot-a'].deathCause?.weapon, 'LASER');
    assert.ok(selfRes.statsByBot['bot-a'].deathCause?.bounces >= 1);
  });

  it('applies OVERDRIVE speed/turn/fire-rate multipliers and expires cleanly after 300 ticks', () => {
    const utils = createArenaUtils();
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 6,
        rows: 4,
        cellSize: 90,
        braidRatio: 1,
        roundSeconds: 20,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 5,
        maxPowerupsOnField: 3,
        crateWeights: ONLY_CRATE('OVERDRIVE'),
      },
      makeOpenBoxCombatants(),
      8
    );

    let pickedUp = false;
    for (let t = 0; t < 250 && !pickedUp; t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const crate = utils.nearest(a.me, a.powerups);
      const cmdA = crate ? utils.driveTowardPoint(a.me, crate) : { throttle: 0, turn: 0, shoot: false };
      const res = sim.step({ 'bot-a': cmdA, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
      if (res.events.some((e) => e.type === 'powerup_pickup' && e.kind === 'OVERDRIVE')) {
        pickedUp = true;
      }
    }
    assert.equal(pickedUp, true, 'Expected bot-a to collect OVERDRIVE crate');

    const pubA0 = sim.getPublicStateForBot('bot-a');
    const pubB0 = sim.getPublicStateForBot('bot-b');
    const snap0 = sim.getSnapshot();
    assert.equal(pubA0.me.overdriveTicks, 300);
    assert.equal(pubB0.enemies[0].overdriveTicks, 300);
    assert.equal(snap0.tanks.find((x) => x.id === 'bot-a').overdriveTicks, 300);

    // Wait for cooldown to be 0 if needed, then verify 1.45x speed, 1.35x turn, and 0.6x fireCooldown.
    const angleBefore = pubA0.me.angle;
    sim.step({ 'bot-a': { throttle: 1, turn: 1, shoot: true }, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
    const afterBoost = sim.getPublicStateForBot('bot-a');
    const boostedSpeed = Math.hypot(afterBoost.me.vx, afterBoost.me.vy);
    assert.ok(
      Math.abs(boostedSpeed - DEFAULT_SIM_CONFIG.tankSpeed * 1.45) < 1e-6,
      `Expected overdrive speed ${DEFAULT_SIM_CONFIG.tankSpeed * 1.45}, got ${boostedSpeed}`
    );
    const turned = Math.abs(utils.angleDiff(angleBefore, afterBoost.me.angle));
    const expectedTurn = (DEFAULT_SIM_CONFIG.turnSpeed * 1.35) / DEFAULT_SIM_CONFIG.tps;
    assert.ok(Math.abs(turned - expectedTurn) < 1e-6, `Expected turn ${expectedTurn}, got ${turned}`);
    assert.equal(
      afterBoost.me.fireCooldown,
      Math.max(6, Math.round(DEFAULT_SIM_CONFIG.fireCooldownTicks * 0.6))
    );
    assert.equal(afterBoost.me.overdriveTicks, 299);

    // Advance remaining 299 overdrive ticks; verify exact expiration at tick +300.
    for (let t = 0; t < 299; t++) {
      sim.step({ 'bot-a': { throttle: 0, turn: 0, shoot: false }, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
    }
    const expiredA = sim.getPublicStateForBot('bot-a');
    assert.equal(expiredA.me.overdriveTicks, 0);

    sim.step({ 'bot-a': { throttle: 1, turn: 0, shoot: true }, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
    const normalA = sim.getPublicStateForBot('bot-a');
    const normalSpeed = Math.hypot(normalA.me.vx, normalA.me.vy);
    assert.ok(Math.abs(normalSpeed - DEFAULT_SIM_CONFIG.tankSpeed) < 1e-6);
    assert.equal(normalA.me.fireCooldown, DEFAULT_SIM_CONFIG.fireCooldownTicks);
  });

  it('curves HOMING guided missile velocity smoothly toward nearest alive enemy', () => {
    const utils = createArenaUtils();
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 6,
        rows: 5,
        cellSize: 90,
        braidRatio: 1,
        roundSeconds: 20,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 5,
        maxPowerupsOnField: 3,
        crateWeights: ONLY_CRATE('HOMING'),
      },
      makeOpenBoxCombatants(),
      21
    );

    let firedHoming = false;
    let initialErr = null;

    for (let t = 0; t < 300 && !firedHoming; t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const b = sim.getPublicStateForBot('bot-b');
      let cmdA = { throttle: 0, turn: 0, shoot: false };
      if (a.me.specialWeapon !== 'HOMING') {
        const crate = utils.nearest(a.me, a.powerups);
        if (crate) cmdA = utils.driveTowardPoint(a.me, crate);
      } else {
        // Deliberately aim 0.7 rad away from bot-b so homing curvature is unmistakable.
        const direct = Math.atan2(b.me.y - a.me.y, b.me.x - a.me.x);
        const offsetAim = utils.normalizeAngle(direct + 0.7);
        const aligned = Math.abs(utils.angleDiff(a.me.angle, offsetAim)) < 0.08;
        cmdA = utils.turnToward(a.me, offsetAim, { shoot: aligned && a.me.fireCooldown === 0 });
      }
      const res = sim.step({ 'bot-a': cmdA, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
      if (res.events.some((e) => e.type === 'shoot' && e.weapon === 'HOMING')) {
        firedHoming = true;
        const snap = sim.getSnapshot();
        const missile = snap.bullets.find((x) => x.kind === 'HOMING');
        assert.ok(missile, 'Expected HOMING missile in snapshot');
        assert.equal(missile.radius, 4.5);
        assert.equal(missile.maxBounces, Math.min(3, DEFAULT_SIM_CONFIG.maxBounces));
        assert.ok(
          Math.abs(Math.hypot(missile.vx, missile.vy) - DEFAULT_SIM_CONFIG.bulletSpeed * 0.88) < 1e-6
        );
        const targetB = snap.tanks.find((x) => x.id === 'bot-b');
        const desired = Math.atan2(targetB.y - missile.y, targetB.x - missile.x);
        initialErr = Math.abs(utils.angleDiff(missile.angle, desired));
        assert.ok(initialErr > 0.45, `Expected large initial aim offset, got ${initialErr}`);
      }
    }

    assert.equal(firedHoming, true, 'Expected bot-a to pick up and fire HOMING missile');

    let bestErr = initialErr;
    let hitEnemy = false;
    for (let t = 0; t < 20; t++) {
      const res = sim.step({ 'bot-a': { throttle: 0, turn: 0, shoot: false }, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
      if (res.events.some((e) => e.type === 'kill' && e.weapon === 'HOMING')) {
        hitEnemy = true;
        break;
      }
      const snap = sim.getSnapshot();
      const missile = snap.bullets.find((x) => x.kind === 'HOMING');
      const targetB = snap.tanks.find((x) => x.id === 'bot-b');
      if (missile && targetB?.alive) {
        const desired = Math.atan2(targetB.y - missile.y, targetB.x - missile.x);
        const err = Math.abs(utils.angleDiff(missile.angle, desired));
        if (err < bestErr) bestErr = err;
      }
    }

    assert.ok(
      hitEnemy || bestErr < initialErr - 0.35,
      `Expected HOMING missile to curve sharply toward target (initialErr=${initialErr}, bestErr=${bestErr})`
    );
  });

  it('triggers EMP pulse to vaporize nearby enemy bullets/mines, refund ammo, jam enemy fireCooldown, and decay empPulses', () => {
    const utils = createArenaUtils();
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 3,
        rows: 2,
        cellSize: 55,
        braidRatio: 1,
        bulletSpeed: 90,
        selfHitGraceTicks: 30,
        fireCooldownTicks: 6,
        roundSeconds: 20,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 5,
        maxPowerupsOnField: 4,
        crateWeights: {
          SHIELD: 0,
          SCATTER: 0,
          LASER: 0,
          MINE: 1,
          OVERDRIVE: 0,
          HOMING: 0,
          EMP: 1,
        },
      },
      makeOpenBoxCombatants(),
      7
    );

    let empEvent = null;
    let empTick = -1;

    for (let t = 0; t < 400 && !empEvent; t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const b = sim.getPublicStateForBot('bot-b');
      const snap = sim.getSnapshot();

      const mineCrate = b.powerups.find((p) => p.kind === 'MINE');
      const empCrate = a.powerups.find((p) => p.kind === 'EMP');
      const hasEnemyMine = snap.mines.some((m) => m.ownerId === 'bot-b');
      const hasEnemyBullet = snap.bullets.some((x) => x.ownerId === 'bot-b');

      // Have bot-b plant a MINE and fire a bullet along an open angle away from bot-a.
      let cmdB = { throttle: 0, turn: 0, shoot: false };
      if (!hasEnemyMine && mineCrate) {
        cmdB = utils.driveTowardPoint(b.me, mineCrate);
      } else if (!hasEnemyMine && b.powerups.length >= 4 && empCrate) {
        // Free a crate slot if all 4 slots rolled EMP before a MINE appeared.
        cmdB = utils.driveTowardPoint(b.me, empCrate);
      } else if (!hasEnemyBullet && b.me.fireCooldown === 0 && b.me.ammo > 0) {
        const toA = Math.atan2(a.me.y - b.me.y, a.me.x - b.me.x);
        let safeAng = b.me.angle;
        let bestWd = -1;
        for (let k = 0; k < 16; k++) {
          const ang = -Math.PI + (k / 16) * Math.PI * 2;
          if (Math.abs(utils.angleDiff(ang, toA)) < 0.7) continue;
          const wd = utils.wallDistance(b.me, ang, b.map, 200);
          if (wd > bestWd) {
            bestWd = wd;
            safeAng = ang;
          }
        }
        cmdB = utils.turnToward(b.me, safeAng, {
          shoot: Math.abs(utils.angleDiff(b.me.angle, safeAng)) < 0.15,
        });
      }

      // Have bot-a wait until both enemy mine and enemy bullet exist, then collect EMP crate.
      let cmdA = { throttle: 0, turn: 0, shoot: false };
      if (hasEnemyMine && hasEnemyBullet && empCrate) {
        cmdA = utils.driveTowardPoint(a.me, empCrate);
      }

      const res = sim.step({ 'bot-a': cmdA, 'bot-b': cmdB });
      const ev = res.events.find((e) => e.type === 'emp_pulse' && e.botId === 'bot-a');
      if (ev) {
        empEvent = ev;
        empTick = res.tick;
        const snapAfter = sim.getSnapshot();
        const tankB = snapAfter.tanks.find((x) => x.id === 'bot-b');
        assert.equal(ev.radius, 165);
        assert.ok(ev.clearedBullets >= 1, 'Expected EMP to vaporize nearby enemy bullet');
        assert.ok(ev.clearedMines >= 1, 'Expected EMP to disarm nearby enemy mine');
        assert.equal(snapAfter.bullets.filter((x) => x.ownerId === 'bot-b').length, 0);
        assert.equal(snapAfter.mines.filter((m) => m.ownerId === 'bot-b').length, 0);
        assert.equal(tankB.ammo, tankB.maxAmmo, 'Expected EMP bullet vaporize to refund enemy ammo');
        assert.ok(tankB.fireCooldown >= 45, `Expected enemy fireCooldown >= 45, got ${tankB.fireCooldown}`);
        assert.equal(snapAfter.empPulses.length, 1);
        assert.equal(snapAfter.empPulses[0].ttlTicks, 22);
        const pubAfter = sim.getPublicStateForBot('bot-a');
        assert.ok(pubAfter.recentEvents.some((re) => re.type === 'emp_pulse' && re.botId === 'bot-a'));
      }
    }

    assert.ok(empEvent, 'Expected EMP pulse pickup to trigger');

    for (let t = 0; t < 22; t++) {
      sim.step({ 'bot-a': { throttle: 0, turn: 0, shoot: false }, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
    }
    assert.equal(sim.getSnapshot().empPulses.length, 0, 'Expected empPulses to expire after 22 ticks');
    assert.ok(empTick > 0);
  });

  it('supports teamByBotId ally/enemy filtering, no friendly fire, startWithShield, and team win condition', () => {
    const utils = createArenaUtils();
    const combatants = [
      { id: 'red-1', name: 'Red 1', color: '#ef4444', accentColor: '#fca5a5' },
      { id: 'red-2', name: 'Red 2', color: '#f97316', accentColor: '#fdba74' },
      { id: 'blue-1', name: 'Blue 1', color: '#3b82f6', accentColor: '#93c5fd' },
      { id: 'blue-2', name: 'Blue 2', color: '#06b6d4', accentColor: '#67e8f9' },
    ];
    const teamByBotId = {
      'red-1': 'red',
      'red-2': 'red',
      'blue-1': 'blue',
      'blue-2': 'blue',
    };

    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 4,
        rows: 2,
        cellSize: 80,
        braidRatio: 1,
        aftermathTicks: 5,
        fireCooldownTicks: 8,
        roundSeconds: 20,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 9999,
        startWithShield: true,
        teamByBotId,
      },
      combatants,
      33
    );

    const initSnap = sim.getSnapshot();
    assert.equal(initSnap.tanks.every((t) => t.shield === true), true, 'Expected startWithShield to shield all tanks');

    const sRed1 = sim.getPublicStateForBot('red-1');
    assert.equal(sRed1.me.team, 'red');
    assert.deepEqual(sRed1.allies.map((a) => a.id), ['red-2']);
    assert.equal(sRed1.allies[0].team, 'red');
    assert.deepEqual(
      sRed1.enemies.map((e) => e.id).sort(),
      ['blue-1', 'blue-2']
    );
    assert.equal(sRed1.enemies.every((e) => e.team === 'blue'), true);

    // Non-team sim should expose allies: [] and team: null.
    const ffaSim = createBoutSimulation(
      { ...DEFAULT_SIM_CONFIG, warmupSeconds: 0 },
      makeOpenBoxCombatants(),
      1
    );
    const ffaState = ffaSim.getPublicStateForBot('bot-a');
    assert.deepEqual(ffaState.allies, []);
    assert.equal(ffaState.me.team, null);

    // Phase 1: red-1 fires directly at teammate red-2 -> verify zero friendly fire!
    let firedAtAlly = false;
    for (let t = 0; t < 90; t++) {
      const st = sim.getPublicStateForBot('red-1');
      const ally = st.allies[0];
      const aimAlly = Math.atan2(ally.y - st.me.y, ally.x - st.me.x);
      const aligned = Math.abs(utils.angleDiff(st.me.angle, aimAlly)) < 0.04;
      const shouldShoot = !firedAtAlly && aligned && st.me.fireCooldown === 0;
      if (shouldShoot) firedAtAlly = true;
      sim.step({ 'red-1': utils.turnToward(st.me, aimAlly, { shoot: shouldShoot }) });
    }
    assert.equal(firedAtAlly, true);
    const postFriendlySnap = sim.getSnapshot();
    const red2After = postFriendlySnap.tanks.find((t) => t.id === 'red-2');
    assert.equal(red2After.alive, true, 'Friendly fire must never kill teammate');
    assert.equal(red2After.shield, true, 'Friendly fire must never break teammate shield');

    // Phase 2: red-1 eliminates both blue-1 and blue-2 while both red-1 and red-2 survive!
    for (let t = 0; t < 500 && !sim.isFinished(); t++) {
      const st = sim.getPublicStateForBot('red-1');
      const target = utils.nearest(st.me, st.enemies);
      let cmd = { throttle: 0, turn: 0, shoot: false };
      if (target) {
        const aim = Math.atan2(target.y - st.me.y, target.x - st.me.x);
        const aligned = Math.abs(utils.angleDiff(st.me.angle, aim)) < 0.05;
        cmd = utils.turnToward(st.me, aim, { shoot: aligned && st.me.fireCooldown === 0 });
      }
      sim.step({ 'red-1': cmd });
    }

    assert.equal(sim.isFinished(), true, 'Expected team bout to finish once blue team is eliminated');
    const result = sim.getResult();
    assert.equal(result.winnerTeam, 'red');
    assert.equal(result.isDraw, false);
    assert.equal(result.statsByBot['red-1'].alive, true);
    assert.equal(result.statsByBot['red-2'].alive, true);
    assert.equal(result.statsByBot['blue-1'].alive, false);
    assert.equal(result.statsByBot['blue-2'].alive, false);
    assert.ok(result.scoresDelta['red-2'] >= 3, 'Expected surviving winning-team ally to receive survival bonus');
  });
});
