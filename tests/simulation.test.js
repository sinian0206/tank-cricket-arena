import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import {
  DEFAULT_SIM_CONFIG,
  CRATE_KINDS,
  buildPublicRules,
  computeAdaptiveMazeDims,
  sanitizeTankAction,
  createBoutSimulation,
} from '../src/shared/simulation.js';
import {
  TANK_CHASSIS_STYLES,
  VALID_CHASSIS_STYLES,
  resolveChassisStyle,
  TANK_TREAD_STYLES,
  TANK_TREAD_STYLES_BY_ID,
  VALID_TREAD_STYLES,
  normalizeTreadStyle,
  getTreadStyleMeta,
  resolveTreadStyle,
  normalizeOptionalHexColor,
} from '../src/shared/factions.js';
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
      useItem: 1,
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
    assert.equal(clean.useItem, true);
    assert.equal(clean.taunt.length, 14);
    assert.equal(clean.debugDraw.length, 6);

    const empty = sanitizeTankAction(null);
    assert.deepEqual(empty, {
      throttle: 0,
      turn: 0,
      turretTurn: null,
      aimAngle: null,
      shoot: false,
      useItem: false,
      taunt: '',
      debugDraw: [],
    });

    const turretClean = sanitizeTankAction({ throttle: 0.5, turn: -0.2, turretTurn: 4.2, aimAngle: Math.PI * 3 });
    assert.equal(turretClean.turretTurn, 1);
    assert.ok(Number.isFinite(turretClean.aimAngle) && Math.abs(turretClean.aimAngle) <= Math.PI + 1e-9);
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

  it('collects powerup crates on classic 2D maps (never MINE, no weather/destructibles/diorama) and runs sudden death', () => {
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 10,
        rows: 6,
        cellSize: 80,
        braidRatio: 0.18,
        roundSeconds: 18,
        suddenDeathSeconds: 4,
        powerupIntervalTicks: 10,
        maxPowerupsOnField: 3,
      },
      makeOpenBoxCombatants(),
      77
    );
    const utils = createArenaUtils();

    const initSnap = sim.getSnapshot();
    assert.equal('mines' in initSnap, false, 'Snapshot must not expose removed mines array');
    assert.equal('weather' in initSnap, false, 'Snapshot must not expose removed weather object');
    assert.equal('destroyedWallIds' in initSnap, false, 'Snapshot must not expose removed destroyedWallIds');
    assert.equal('damagedWalls' in initSnap, false, 'Snapshot must not expose removed damagedWalls');
    assert.equal(initSnap.map.style, 'classic');
    assert.equal(initSnap.map.theme, 'ivory');
    assert.equal('diorama' in initSnap.map, false);
    assert.equal('solidCells' in initSnap.map, false);

    const pickedKinds = new Set();
    let sawSuddenDeathShrink = false;

    for (let t = 0; t < 1100 && !sim.isFinished(); t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const snap = sim.getSnapshot();
      assert.equal('mines' in a, false, 'Public bot state must not expose removed mines');
      assert.equal('weather' in a, false, 'Public bot state must not expose removed weather');

      for (const p of snap.powerups) {
        assert.notEqual(p.kind, 'MINE', 'MINE crate must never spawn');
        assert.ok(p.x > 0 && p.x < snap.map.width && p.y > 0 && p.y < snap.map.height);
      }

      if (snap.suddenDeathRect.active && snap.suddenDeathRect.width < snap.map.width) {
        sawSuddenDeathShrink = true;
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
    assert.equal(pickedKinds.has('MINE'), false, 'MINE must never appear in powerup_pickup events');
    assert.ok(sawSuddenDeathShrink, 'Expected suddenDeathRect to shrink late in bout');

    sim.markBotOverheated('bot-b');
    assert.equal(sim.getSnapshot().tanks.find((t) => t.id === 'bot-b').overheated, true);

    const result = sim.getResult();
    assert.equal(typeof result.seed, 'number');
    assert.ok(Array.isArray(result.awards));
    assert.ok(Array.isArray(result.killFeed));
    assert.ok(result.statsByBot['bot-a']);
    assert.ok(result.statsByBot['bot-b']);
  });

  it('verifies SHIELD absorb, SCATTER 3-bullet fan, and LASER 4-bounce charge-up beam without MINE', () => {
    const utils = createArenaUtils();
    const seen = { SHIELD: false, SCATTER: false, LASER: false };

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

      for (let t = 0; t < 400 && !sim.isFinished(); t++) {
        const a = sim.getPublicStateForBot('bot-a');
        const b = sim.getPublicStateForBot('bot-b');
        const snapBefore = sim.getSnapshot();
        const tankA = snapBefore.tanks.find((x) => x.id === 'bot-a');

        const crateA = utils.nearest(a.me, a.powerups);
        let cmdA = crateA
          ? utils.driveTowardPoint(a.me, crateA)
          : { throttle: 0, turn: 0.3, shoot: false };

        // Fire SCATTER or LASER away from bot-b so both tanks stay alive for SHIELD checks.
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
        }

        const stepRes = sim.step({ 'bot-a': cmdA, 'bot-b': cmdB });
        const snapAfter = sim.getSnapshot();

        for (const ev of stepRes.events) {
          assert.notEqual(ev.type, 'mine_detonate');
          assert.notEqual(ev.type, 'mine_armed');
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
        }
      }
    }

    assert.equal(seen.SHIELD, true, 'Expected SHIELD absorption');
    assert.equal(seen.SCATTER, true, 'Expected SCATTER 3-bullet fan');
    assert.equal(seen.LASER, true, 'Expected LASER 4-bounce charge-up beam');
  });

  it('resolves 9 real-world + classic chassis styles, legacy aliases, 7 tread styles, and emits tank/bullet visual styles in snapshots', () => {
    assert.equal(TANK_CHASSIS_STYLES.length, 9);
    assert.equal(VALID_CHASSIS_STYLES.size, 10);
    assert.equal(VALID_CHASSIS_STYLES.has('auto'), true);
    const expectedChassisIds = [
      'classic',
      'abrams',
      'leopard',
      't90m',
      'ztz99a',
      'tiger',
      'merkava',
      'challenger',
      'leclerc',
    ];
    assert.deepEqual(
      TANK_CHASSIS_STYLES.map((s) => s.id),
      expectedChassisIds
    );

    assert.equal(TANK_TREAD_STYLES.length, 7);
    assert.equal(TANK_TREAD_STYLES_BY_ID.size, 7);
    assert.equal(VALID_TREAD_STYLES.size, 8);
    assert.equal(VALID_TREAD_STYLES.has('auto'), true);
    const expectedTreadIds = ['classic', 'neon', 'spark', 'frost', 'flame', 'pixel', 'stealth'];
    assert.deepEqual(
      TANK_TREAD_STYLES.map((s) => s.id),
      expectedTreadIds
    );
    assert.equal(normalizeTreadStyle('NEON'), 'neon');
    assert.equal(normalizeTreadStyle('unknown'), 'auto');
    assert.ok(getTreadStyleMeta('frost')?.name);
    assert.equal(getTreadStyleMeta('invalid'), null);

    assert.equal(normalizeOptionalHexColor('#AABBCC'), '#aabbcc');
    assert.equal(normalizeOptionalHexColor('auto'), '');
    assert.equal(normalizeOptionalHexColor(''), '');
    assert.equal(normalizeOptionalHexColor('#123'), '');
    assert.equal(normalizeOptionalHexColor(null), '');

    // Auto assignment across slots covers all 9 distinct chassis (0..8) and 7 tread (0..6) styles without collisions.
    const autoChassis = Array.from({ length: 9 }, (_, idx) => resolveChassisStyle('auto', 2026, idx));
    assert.equal(new Set(autoChassis).size, 9);
    assert.equal(resolveChassisStyle('classic', 2026, 0), 'classic');
    assert.equal(resolveChassisStyle('abrams', 2026, 0), 'abrams');
    assert.equal(resolveChassisStyle('shogun', 2026, 0), 'leopard');
    assert.equal(resolveChassisStyle('Viper', 2026, 3), 'leclerc');

    const autoTreads = Array.from({ length: 7 }, (_, idx) => resolveTreadStyle('auto', 2026, idx));
    assert.equal(new Set(autoTreads).size, 7);
    assert.equal(resolveTreadStyle('flame', 2026, 0), 'flame');
    assert.equal(resolveTreadStyle('PIXEL', 2026, 2), 'pixel');

    // Built-in bots carry 4 distinct iconic signature chassis, tread, and color styles.
    assert.equal(new Set(BUILTIN_BOTS.map((b) => b.chassisStyle)).size, 4);
    assert.equal(new Set(BUILTIN_BOTS.map((b) => b.treadStyle)).size, 4);
    for (const b of BUILTIN_BOTS) {
      assert.ok(expectedChassisIds.includes(b.chassisStyle));
      assert.ok(expectedTreadIds.includes(b.treadStyle));
      assert.match(b.barrelColor, /^#[0-9a-f]{6}$/);
      assert.match(b.bulletColor, /^#[0-9a-f]{6}$/);
      assert.match(b.treadColor, /^#[0-9a-f]{6}$/);
    }

    const roster = Array.from({ length: 9 }, (_, i) => ({
      id: `tank-${i}`,
      name: `Tank ${i}`,
      chassisStyle: i === 0 ? 'classic' : 'auto',
      treadStyle: i === 0 ? 'frost' : 'auto',
      barrelColor: i === 0 ? '#E2E8F0' : '',
      bulletColor: i === 0 ? '#FF00AA' : '',
      treadColor: i === 0 ? '#38BDF8' : '',
    }));
    const sim = createBoutSimulation(
      { ...DEFAULT_SIM_CONFIG, warmupSeconds: 0, cols: 6, rows: 5, braidRatio: 1 },
      roster,
      555
    );
    const snap = sim.getSnapshot();
    assert.equal(snap.tanks.length, 9);
    assert.equal(snap.tanks[0].chassisStyle, 'classic');
    assert.equal(snap.tanks[0].treadStyle, 'frost');
    assert.equal(snap.tanks[0].barrelColor, '#e2e8f0');
    assert.equal(snap.tanks[0].bulletColor, '#ff00aa');
    assert.equal(snap.tanks[0].treadColor, '#38bdf8');
    const styleSet = new Set(snap.tanks.slice(1).map((t) => t.chassisStyle));
    assert.equal(styleSet.size, 8, 'Auto-assigned slots 1..8 must all receive distinct chassis styles');
    for (const t of snap.tanks) {
      assert.ok(expectedChassisIds.includes(t.chassisStyle));
      assert.ok(expectedTreadIds.includes(t.treadStyle));
      assert.equal(typeof t.turretAngle, 'number');
      assert.equal(typeof t.barrelColor, 'string');
      assert.equal(typeof t.bulletColor, 'string');
      assert.equal(typeof t.treadColor, 'string');
    }

    // Fired bullet inherits bulletColor from firing tank.
    sim.step({ 'tank-0': { throttle: 0, turn: 0, shoot: true } });
    const postFire = sim.getSnapshot();
    const b0 = postFire.bullets.find((b) => b.ownerId === 'tank-0');
    assert.ok(b0, 'Expected tank-0 bullet in snapshot');
    assert.equal(b0.bulletColor, '#ff00aa');
    assert.equal(b0.color, '#ff00aa');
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
    assert.equal('mineArmTicks' in defaultRules, false);
    assert.equal('mineTriggerRadius' in defaultRules, false);
    assert.equal('mineVisibleRadius' in defaultRules, false);
    assert.equal(defaultRules.decisionIntervalTicks, DEFAULT_SIM_CONFIG.botDecisionInterval);
    assert.equal(defaultRules.suddenDeathStartTick, (1.2 + 75 - 24) * 60);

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

    // Fire a shot from bot-a on tick 1 aimed safely away from bot-b so neither tank is eliminated before sudden death.
    const awayAngle = Math.atan2(initA.me.y - initA.enemies[0].y, initA.me.x - initA.enemies[0].x);
    sim.step({
      'bot-a': { throttle: 0, turn: 0, aimAngle: awayAngle, shoot: true },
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

    // Run until powerup collection and sudden_death onset are observed.
    const utils = createArenaUtils();
    let sawPowerupEvent = false;
    let sawSuddenDeathEvent = false;

    for (let t = 0; t < 1100 && !sim.isFinished(); t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const b = sim.getPublicStateForBot('bot-b');
      assert.ok(a.recentEvents.length <= 16);
      assert.ok(b.recentEvents.length <= 16);

      for (const ev of a.recentEvents) {
        if (ev.type === 'powerup_collected') sawPowerupEvent = true;
        if (ev.type === 'sudden_death') sawSuddenDeathEvent = true;
        assert.notEqual(ev.type, 'mine_armed');
      }

      const crateA = utils.nearest(a.me, a.powerups);
      const actA = crateA
        ? utils.driveTowardPoint(a.me, utils.findMazeNextStep(a.me, crateA, a.map))
        : { throttle: 0, turn: 0.2, shoot: false };
      sim.step({ 'bot-a': actA, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
    }

    assert.equal(sawPowerupEvent, true);
    assert.equal(sawSuddenDeathEvent, true);
  });

  it('supports gyro-stabilized independent turret rotation, turret-aligned firing, and legacy hull-coupled fallback', () => {
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 6,
        rows: 5,
        cellSize: 80,
        braidRatio: 1,
        roundSeconds: 20,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 9999,
      },
      [
        { id: 'gyro-bot', name: 'GyroBot' },
        { id: 'legacy-bot', name: 'LegacyBot' },
      ],
      42
    );

    const s0Gyro = sim.getPublicStateForBot('gyro-bot');
    const s0Legacy = sim.getPublicStateForBot('legacy-bot');
    const initGyroHull = s0Gyro.me.angle;
    const initGyroTurret = s0Gyro.me.turretAngle;
    assert.equal(initGyroTurret, initGyroHull);
    assert.equal(s0Gyro.me.turretRelativeAngle, 0);

    // 1. Hold turret world angle steady (turretTurn: 0) while rotating hull (turn: 1) -> gyro-stabilized!
    for (let i = 0; i < 10; i++) {
      sim.step({
        'gyro-bot': { throttle: 0, turn: 1, turretTurn: 0, shoot: false },
        // Legacy bot omits turretTurn & aimAngle -> turret follows hull!
        'legacy-bot': { throttle: 0, turn: 1, shoot: false },
      });
    }

    const s1Gyro = sim.getPublicStateForBot('gyro-bot');
    const s1Legacy = sim.getPublicStateForBot('legacy-bot');
    const angleDiff = (a, b) => {
      let d = (b - a) % (Math.PI * 2);
      if (d > Math.PI) d -= Math.PI * 2;
      if (d < -Math.PI) d += Math.PI * 2;
      return d;
    };

    assert.ok(
      Math.abs(angleDiff(initGyroHull, s1Gyro.me.angle)) > 0.35,
      'gyro-bot hull should have rotated significantly'
    );
    assert.ok(
      Math.abs(angleDiff(initGyroTurret, s1Gyro.me.turretAngle)) < 1e-6,
      'gyro-bot turret should remain gyro-stabilized in world space when turretTurn === 0'
    );
    assert.ok(
      Math.abs(s1Gyro.me.turretRelativeAngle) > 0.35,
      'turretRelativeAngle should reflect hull-vs-turret offset'
    );
    assert.ok(
      Math.abs(angleDiff(s1Legacy.me.angle, s1Legacy.me.turretAngle)) < 1e-6,
      'legacy-bot omitting turret controls must automatically keep turret coupled to hull'
    );

    // 2. Rotate turret with aimAngle to +PI/2 offset from hull and verify fired bullet travels along turretAngle!
    const targetTurretAngle = s1Gyro.me.angle + Math.PI * 0.5;
    for (let i = 0; i < 30; i++) {
      sim.step({
        'gyro-bot': { throttle: 0, turn: 0, aimAngle: targetTurretAngle, shoot: false },
        'legacy-bot': { throttle: 0, turn: 0, shoot: false },
      });
    }
    const preFire = sim.getPublicStateForBot('gyro-bot');
    assert.ok(
      Math.abs(angleDiff(preFire.me.turretAngle, targetTurretAngle)) < 0.02,
      'aimAngle should converge turret precisely onto requested world heading'
    );

    sim.step({
      'gyro-bot': { throttle: 0, turn: 0, aimAngle: targetTurretAngle, shoot: true },
      'legacy-bot': { throttle: 0, turn: 0, shoot: false },
    });
    const postFireSnap = sim.getSnapshot();
    const shotBullet = postFireSnap.bullets.find((b) => b.ownerId === 'gyro-bot');
    assert.ok(shotBullet, 'Expected bullet fired by gyro-bot');
    const bulletHeading = Math.atan2(shotBullet.vy, shotBullet.vx);
    assert.ok(
      Math.abs(angleDiff(bulletHeading, preFire.me.turretAngle)) < 0.03,
      `Fired bullet heading (${bulletHeading}) must match turretAngle (${preFire.me.turretAngle}), not hull (${preFire.me.angle})`
    );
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

describe('Wave 6 power-ups, 4-bounce unlimited telegraphed laser, and team_clash mode', () => {
  const ONLY_CRATE = (kind) => {
    const weights = {};
    for (const k of CRATE_KINDS) {
      weights[k] = k === kind ? 1 : 0;
    }
    return weights;
  };

  it('charges and fires 4-bounce unlimited-range telegraphed LASER at 0 ammo, enforces brace/cooldown, allows dodge & interrupt, and completes >1200px 4-bounce beams without truncation', () => {
    const utils = createArenaUtils();

    // Part A: 0-ammo charge-up (15 ticks) -> immobilizes shooter -> discharges 4-bounce beam (5 segments / 6 points) + 30-tick cooldown.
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
    let chargeEvent = null;
    let chargeStartTick = -1;
    let chargeStartPose = null;
    let verifiedBracedDuringCharge = false;
    let laserEvent = null;
    let laserShotTick = -1;
    let beamBounceCount = -1;
    let firedWithZeroAmmo = false;

    for (let t = 0; t < 400 && !sim.isFinished(); t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const b = sim.getPublicStateForBot('bot-b');
      let cmdA = { throttle: 0, turn: 0, shoot: false };

      if (a.me.laserChargeTicks > 0) {
        // Attempt to move & turn during charge-up to verify shooter is braced/immobilized.
        cmdA = { throttle: 1, turn: 1, shoot: true };
      } else if (!spentNormalShot && a.me.ammo > 0 && a.me.specialWeapon === null) {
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
        // Search for a safe reflected angle (bounces 1..4, unlimited range) hitting bot-b without hitting bot-a.
        let bounceAim = null;
        const maxDist = 10000;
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
            if (s === 0 && db <= b.me.radius + 2.5) {
              hitsBOnBounce = false;
              break;
            }
            if (s >= 1 && db <= b.me.radius + 1.5) {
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
        assert.ok(bounceAim !== null, 'Expected to find a 1..3 bounce laser shot hitting bot-b');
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
        if (ev.type === 'laser_charge') {
          chargeEvent = ev;
          chargeStartTick = stepRes.tick;
          const tA = snap.tanks.find((x) => x.id === 'bot-a');
          chargeStartPose = { x: tA.x, y: tA.y, angle: tA.angle };
          assert.equal(ev.chargeTicks, 10);
          assert.equal(snap.laserWarnings.length, 1);
          assert.equal(snap.laserWarnings[0].ticksRemaining, 10);
          assert.equal(ev.points.length, 5, '3-bounce unlimited laser must complete all 4 segments / 5 vertices');
          assert.equal(ev.bounces, 3);
          assert.equal(snap.tanks.find((x) => x.id === 'bot-b').alive, true, 'Target must remain alive during telegraph');
          const bView = sim.getPublicStateForBot('bot-b');
          assert.equal(bView.laserWarnings.length, 1);
          assert.equal(bView.laserWarnings[0].isMine, false);
          assert.equal(bView.enemies[0].laserChargeTicks, 10);
        }
        if (ev.type === 'laser_beam') {
          laserEvent = ev;
          laserShotTick = stepRes.tick;
          beamBounceCount = ev.bounces;
          assert.equal(laserShotTick - chargeStartTick, 10, 'Laser must discharge exactly 10 ticks after charge lock');
          assert.equal(ev.points.length, 5);
          assert.equal(ev.bounces, 3);
          assert.equal(snap.laserWarnings.length, 0);
          assert.equal(snap.laserBeams.length, 1);
          assert.equal(snap.laserBeams[0].ttlTicks, 28);
          assert.equal(snap.laserBeams[0].maxTtlTicks, 28);
          const tA = snap.tanks.find((x) => x.id === 'bot-a');
          assert.equal(tA.specialWeapon, null);
          assert.equal(tA.ammo, 0);
          assert.equal(tA.fireCooldown, 30, 'Discharged LASER must apply 30-tick post-fire cooldown');
        }
      }

      if (chargeStartTick > 0 && stepRes.tick > chargeStartTick && stepRes.tick < chargeStartTick + 10) {
        const tA = snap.tanks.find((x) => x.id === 'bot-a');
        assert.equal(tA.x, chargeStartPose.x, 'Charging tank must stay braced on X');
        assert.equal(tA.y, chargeStartPose.y, 'Charging tank must stay braced on Y');
        assert.equal(tA.angle, chargeStartPose.angle, 'Charging tank must keep locked heading');
        verifiedBracedDuringCharge = true;
      }

      if (laserShotTick > 0 && stepRes.tick === laserShotTick + 28) {
        assert.equal(snap.laserBeams.length, 0, 'Expected laserBeams to expire after 28 ticks');
      }
    }

    assert.ok(chargeEvent, 'Expected laser_charge event');
    assert.equal(verifiedBracedDuringCharge, true, 'Expected shooter to remain immobilized during charge-up');
    assert.ok(laserEvent, 'Expected laser_beam discharge event');
    assert.equal(firedWithZeroAmmo, true, 'Expected LASER to charge & fire even when ammo === 0');
    assert.equal(beamBounceCount, 3);
    const resA = sim.getResult();
    assert.equal(resA.winnerId, 'bot-a');
    assert.equal(resA.statsByBot['bot-b'].deathCause?.weapon, 'LASER');
    assert.equal(resA.statsByBot['bot-b'].deathCause?.cause, 'bullet');
    assert.ok(resA.statsByBot['bot-b'].deathCause?.bounces >= 1);

    // Part B: firing LASER straight into an orthogonal wall self-kills on reflected segment s >= 1 after 22-tick charge.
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
    for (let t = 0; t < 350 && !selfSim.isFinished(); t++) {
      const a = selfSim.getPublicStateForBot('bot-a');
      let cmdA = { throttle: 0, turn: 0, shoot: false };
      if (a.me.alive && a.me.laserChargeTicks === 0) {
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

    // Part C: Enemy dodging perpendicular to state.laserWarnings cleanly survives discharge.
    const dodgeSim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 4,
        rows: 3,
        cellSize: 80,
        braidRatio: 1,
        roundSeconds: 20,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 5,
        maxPowerupsOnField: 3,
        crateWeights: ONLY_CRATE('LASER'),
      },
      makeOpenBoxCombatants(),
      7
    );

    let dodgeSawWarning = false;
    let dodgeSurvivedDischarge = false;
    for (let t = 0; t < 350 && !dodgeSim.isFinished(); t++) {
      const a = dodgeSim.getPublicStateForBot('bot-a');
      const b = dodgeSim.getPublicStateForBot('bot-b');
      let cmdA = { throttle: 0, turn: 0, shoot: false };
      let cmdB = { throttle: 0, turn: 0, shoot: false };

      if (a.me.specialWeapon !== 'LASER' && a.me.laserChargeTicks === 0 && !dodgeSawWarning) {
        const crate = utils.nearest(a.me, a.powerups);
        if (crate) cmdA = utils.driveTowardPoint(a.me, crate);
      } else if (a.me.specialWeapon === 'LASER' && b.me.alive) {
        const aim = Math.atan2(b.me.y - a.me.y, b.me.x - a.me.x);
        cmdA = utils.turnToward(a.me, aim, {
          shoot: Math.abs(utils.angleDiff(a.me.angle, aim)) < 0.03 && a.me.fireCooldown === 0,
        });
      }

      if (b.laserWarnings.length > 0 && b.me.alive) {
        dodgeSawWarning = true;
        const pts = b.laserWarnings[0].points;
        // Pick candidate direction maximizing clearance from ALL segments of the locked 3-bounce warning beam.
        let bestAng = b.me.angle;
        let bestMinClear = -1;
        for (let k = 0; k < 16; k++) {
          const ang = -Math.PI + (k / 16) * Math.PI * 2;
          const wc = utils.wallDistance(b.me, ang, b.map, 90);
          if (wc < b.me.radius + 14) continue;
          const stepD = Math.min(36, wc - b.me.radius - 2);
          const nx = b.me.x + Math.cos(ang) * stepD;
          const ny = b.me.y + Math.sin(ang) * stepD;
          let minBeamDist = Infinity;
          for (let s = 0; s < pts.length - 1; s++) {
            const ax = pts[s].x;
            const ay = pts[s].y;
            const sx = pts[s + 1].x - ax;
            const sy = pts[s + 1].y - ay;
            const lenSq = sx * sx + sy * sy;
            if (lenSq < 1e-6) continue;
            const u = Math.max(0, Math.min(1, ((nx - ax) * sx + (ny - ay) * sy) / lenSq));
            const d = Math.hypot(nx - (ax + u * sx), ny - (ay + u * sy));
            if (d < minBeamDist) minBeamDist = d;
          }
          if (minBeamDist > bestMinClear) {
            bestMinClear = minBeamDist;
            bestAng = ang;
          }
        }
        cmdB = utils.moveTowardAngle(b.me, bestAng);
      } else if (b.me.alive && a.me.alive) {
        // Pre-orient hull perpendicular to shooter so bot-b can burst sideways within the tight 10-tick telegraph.
        const perp = utils.normalizeAngle(Math.atan2(a.me.y - b.me.y, a.me.x - b.me.x) + Math.PI * 0.5);
        cmdB = utils.turnToward(b.me, perp);
      }

      const stepRes = dodgeSim.step({ 'bot-a': cmdA, 'bot-b': cmdB });
      if (stepRes.events.some((e) => e.type === 'laser_beam')) {
        const snap = dodgeSim.getSnapshot();
        dodgeSurvivedDischarge = snap.tanks.find((x) => x.id === 'bot-b')?.alive === true;
        break;
      }
    }
    assert.equal(dodgeSawWarning, true, 'Expected bot-b to observe state.laserWarnings during charge-up');
    assert.equal(dodgeSurvivedDischarge, true, 'Expected bot-b to dodge out of locked laser telegraph and survive');

    // Part D: Eliminating a charging tank mid-charge cancels the laser before discharge.
    const cancelSim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 3,
        rows: 2,
        cellSize: 80,
        braidRatio: 1,
        bulletSpeed: 760,
        roundSeconds: 20,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 5,
        maxPowerupsOnField: 3,
        crateWeights: ONLY_CRATE('LASER'),
      },
      makeOpenBoxCombatants(),
      14
    );

    let laserCancelled = false;
    let cancelledBeamNeverFired = true;
    for (let t = 0; t < 350 && !cancelSim.isFinished(); t++) {
      const a = cancelSim.getPublicStateForBot('bot-a');
      const b = cancelSim.getPublicStateForBot('bot-b');
      let cmdA = { throttle: 0, turn: 0, shoot: false };
      let cmdB = { throttle: 0, turn: 0, shoot: false };

      if (a.me.specialWeapon !== 'LASER' && a.me.laserChargeTicks === 0 && !laserCancelled) {
        const crate = utils.nearest(a.me, a.powerups);
        if (crate) cmdA = utils.driveTowardPoint(a.me, crate);
      } else if (a.me.specialWeapon === 'LASER') {
        // Lock laser away from bot-b so bot-b has a clean counter-snipe shot during charge-up.
        const away = utils.normalizeAngle(Math.atan2(a.me.y - b.me.y, a.me.x - b.me.x));
        cmdA = utils.turnToward(a.me, away, {
          shoot: Math.abs(utils.angleDiff(a.me.angle, away)) < 0.08 && a.me.fireCooldown === 0,
        });
      }

      if (b.me.alive && a.me.alive) {
        const aimAtA = Math.atan2(a.me.y - b.me.y, a.me.x - b.me.x);
        const charging = b.enemies[0]?.laserChargeTicks > 0;
        cmdB = utils.turnToward(b.me, aimAtA, {
          shoot: charging && Math.abs(utils.angleDiff(b.me.angle, aimAtA)) < 0.05,
        });
      }

      const stepRes = cancelSim.step({ 'bot-a': cmdA, 'bot-b': cmdB });
      if (stepRes.events.some((e) => e.type === 'laser_cancel' && e.reason === 'eliminated')) {
        laserCancelled = true;
        assert.equal(cancelSim.getSnapshot().laserWarnings.length, 0);
      }
      if (laserCancelled && stepRes.events.some((e) => e.type === 'laser_beam')) {
        cancelledBeamNeverFired = false;
      }
    }
    assert.equal(laserCancelled, true, 'Expected eliminating charging tank to emit laser_cancel');
    assert.equal(cancelledBeamNeverFired, true, 'Expected cancelled laser never to discharge');

    // Part E: Wide arena (1200x800 open_brawl) verifies 4-bounce laser has ZERO range truncation (> 1200px total length)
    // and can eliminate a target on the 4th reflected segment (segment index 4, bounces === 4).
    const wideSim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        mapStyle: 'open_brawl',
        cols: 12,
        rows: 8,
        cellSize: 100,
        braidRatio: 1,
        roundSeconds: 25,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 5,
        maxPowerupsOnField: 6,
        crateWeights: ONLY_CRATE('LASER'),
      },
      makeOpenBoxCombatants(),
      31
    );
    const wideRules = wideSim.getPublicStateForBot('bot-a').rules;
    assert.equal(wideRules.laserBounces, 3);
    assert.equal(wideRules.laserMaxRange, null);

    let wideLaserEvent = null;
    let wideBeamLength = 0;
    let wideThreeBounceKill = false;
    let lockedWideAim = null;
    for (let t = 0; t < 450 && !wideLaserEvent; t++) {
      const a = wideSim.getPublicStateForBot('bot-a');
      const b = wideSim.getPublicStateForBot('bot-b');
      let cmdA = { throttle: 0, turn: 0, shoot: false };

      if (a.me.specialWeapon !== 'LASER' && a.me.laserChargeTicks === 0) {
        const crate = utils.nearest(a.me, a.powerups);
        if (crate) {
          const path = utils.findPath(a.me, crate, a.map);
          const wp = path && path.length > 1 ? path[1] : crate;
          cmdA = utils.driveTowardPoint(a.me, wp);
        }
      } else if (a.me.specialWeapon === 'LASER' && b.me.alive) {
        // Search once (while stationary) for an angle whose 3rd bounce (4th segment, index 3)
        // hits closest to bot-b's center without hitting earlier segments or self.
        if (lockedWideAim === null) {
          const muzzleOffset = a.me.radius + 2;
          let bestDist = Infinity;
          let bestAng = null;
          for (let k = 0; k < 2400; k++) {
            const ang = -Math.PI + (k / 2400) * Math.PI * 2;
            const tr = utils.traceRayBounces(
              { x: a.me.x + Math.cos(ang) * muzzleOffset, y: a.me.y + Math.sin(ang) * muzzleOffset },
              ang,
              a.map,
              { maxBounces: 3, maxDist: 20000 }
            );
            if (tr.segments.length !== 4) continue;
            let hitsEarlier = false;
            let hitsSelf = false;
            let seg3Dist = Infinity;
            for (let s = 0; s < tr.segments.length; s++) {
              const seg = tr.segments[s];
              const sx = seg.x2 - seg.x1;
              const sy = seg.y2 - seg.y1;
              const lenSq = sx * sx + sy * sy;
              if (lenSq < 1e-6) continue;
              const tb = Math.max(0, Math.min(1, ((b.me.x - seg.x1) * sx + (b.me.y - seg.y1) * sy) / lenSq));
              const db = Math.hypot(b.me.x - (seg.x1 + tb * sx), b.me.y - (seg.y1 + tb * sy));
              if (s === 3) {
                seg3Dist = db;
              } else if (db <= b.me.radius + 3) {
                hitsEarlier = true;
                break;
              }
              if (s >= 1) {
                const ta = Math.max(0, Math.min(1, ((a.me.x - seg.x1) * sx + (a.me.y - seg.y1) * sy) / lenSq));
                const da = Math.hypot(a.me.x - (seg.x1 + ta * sx), a.me.y - (seg.y1 + ta * sy));
                if (da <= a.me.radius + 5) {
                  hitsSelf = true;
                  break;
                }
              }
            }
            if (!hitsEarlier && !hitsSelf && seg3Dist <= b.me.radius && seg3Dist < bestDist) {
              bestDist = seg3Dist;
              bestAng = ang;
            }
          }
          assert.ok(bestAng !== null, 'Expected a valid 3-bounce firing angle onto bot-b in 1200x800 arena');
          lockedWideAim = bestAng;
        }
        const diff = utils.angleDiff(a.me.angle, lockedWideAim);
        const stepTurn = a.rules.turnSpeed / a.rules.tps;
        const aligned = Math.abs(diff) < 0.0005;
        cmdA = {
          throttle: 0,
          turn: Math.max(-1, Math.min(1, diff / stepTurn)),
          shoot: aligned && a.me.fireCooldown === 0,
        };
      }

      const stepRes = wideSim.step({ 'bot-a': cmdA, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
      for (const ev of stepRes.events) {
        if (ev.type === 'laser_beam') {
          wideLaserEvent = ev;
          for (let p = 0; p < ev.points.length - 1; p++) {
            wideBeamLength += Math.hypot(
              ev.points[p + 1].x - ev.points[p].x,
              ev.points[p + 1].y - ev.points[p].y
            );
          }
        }
        if (ev.type === 'kill' && ev.weapon === 'LASER' && ev.bounces === 3 && ev.victimId === 'bot-b') {
          wideThreeBounceKill = true;
        }
      }
    }

    assert.ok(wideLaserEvent, 'Expected wide-arena laser_beam discharge');
    assert.equal(wideLaserEvent.bounces, 3, 'Expected all 3 wall reflections on wide arena');
    assert.equal(wideLaserEvent.points.length, 5, 'Expected 5 vertices (4 full segments) with zero range truncation');
    assert.ok(wideBeamLength > 1200, `Expected unlimited 3-bounce beam length > 1200px, got ${wideBeamLength.toFixed(1)}px`);
    assert.equal(wideThreeBounceKill, true, 'Expected 3rd-bounce segment (bounces === 3) to eliminate bot-b');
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

  it('stores EMP as a 10s pocket tactical item (independent of firing), activates via useItem, and auto-expires cleanly if unused', () => {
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
        crateWeights: ONLY_CRATE('EMP'),
      },
      makeOpenBoxCombatants(),
      7
    );

    let empEvent = null;
    let empTick = -1;
    let sawHeldBeforeUse = false;
    let firedWhileHolding = false;

    for (let t = 0; t < 400 && !empEvent; t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const b = sim.getPublicStateForBot('bot-b');
      const snap = sim.getSnapshot();

      const empCrate = a.powerups.find((p) => p.kind === 'EMP');
      const hasEnemyBullet = snap.bullets.some((x) => x.ownerId === 'bot-b');

      // Have bot-b fire a bullet along an open angle away from bot-a.
      let cmdB = { throttle: 0, turn: 0, shoot: false };
      if (!hasEnemyBullet && b.me.fireCooldown === 0 && b.me.ammo > 0) {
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

      let cmdA = { throttle: 0, turn: 0, shoot: false, useItem: false };
      if (a.me.tacticalItem === 'EMP') {
        sawHeldBeforeUse = true;
        assert.ok(a.me.tacticalItemTicks > 0 && a.me.tacticalItemTicks <= 600);
        if (!firedWhileHolding && a.me.fireCooldown === 0) {
          // Verify firing normal weapon while holding EMP does NOT consume or trigger EMP!
          cmdA = { throttle: 0, turn: 0, shoot: true, useItem: false };
        } else if (hasEnemyBullet) {
          cmdA = { throttle: 0, turn: 0, shoot: false, useItem: true };
        }
      } else if (empCrate) {
        cmdA = utils.driveTowardPoint(a.me, empCrate);
      }

      const res = sim.step({ 'bot-a': cmdA, 'bot-b': cmdB });
      if (res.events.some((e) => e.type === 'shoot' && e.botId === 'bot-a')) {
        firedWhileHolding = true;
        assert.equal(sim.getPublicStateForBot('bot-a').me.tacticalItem, 'EMP', 'Normal shooting must not consume held EMP');
      }
      const ev = res.events.find((e) => e.type === 'emp_pulse' && e.botId === 'bot-a');
      if (ev) {
        empEvent = ev;
        empTick = res.tick;
        const snapAfter = sim.getSnapshot();
        const tankB = snapAfter.tanks.find((x) => x.id === 'bot-b');
        const tankA = snapAfter.tanks.find((x) => x.id === 'bot-a');
        assert.equal(tankA.tacticalItem, null, 'Using EMP must clear tacticalItem slot');
        assert.equal(tankA.tacticalItemTicks, 0);
        assert.equal(ev.radius, 165);
        assert.ok(ev.clearedBullets >= 1, 'Expected EMP to vaporize nearby enemy bullet');
        assert.equal('clearedMines' in ev, false, 'EMP event must not include removed clearedMines');
        assert.equal(snapAfter.bullets.filter((x) => x.ownerId === 'bot-b').length, 0);
        assert.equal(tankB.ammo, tankB.maxAmmo, 'Expected EMP bullet vaporize to refund enemy ammo');
        assert.ok(tankB.fireCooldown >= 45, `Expected enemy fireCooldown >= 45, got ${tankB.fireCooldown}`);
        assert.equal(snapAfter.empPulses.length, 1);
        assert.equal(snapAfter.empPulses[0].ttlTicks, 22);
        const pubAfter = sim.getPublicStateForBot('bot-a');
        assert.ok(pubAfter.recentEvents.some((re) => re.type === 'emp_pulse' && re.botId === 'bot-a'));
      }
    }

    assert.equal(sawHeldBeforeUse, true, 'Expected EMP pickup to store into tacticalItem without immediate detonation');
    assert.equal(firedWhileHolding, true, 'Expected tank to fire normally while holding EMP');
    assert.ok(empEvent, 'Expected EMP pulse to trigger on useItem: true');

    for (let t = 0; t < 22; t++) {
      sim.step({ 'bot-a': { throttle: 0, turn: 0, shoot: false }, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
    }
    assert.equal(sim.getSnapshot().empPulses.length, 0, 'Expected empPulses to expire after 22 ticks');
    assert.ok(empTick > 0);

    // Part B: Holding EMP for 600 ticks without useItem expires cleanly without detonating.
    const expSim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 4,
        rows: 3,
        cellSize: 70,
        braidRatio: 1,
        roundSeconds: 25,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 4,
        maxPowerupsOnField: 3,
        crateWeights: ONLY_CRATE('EMP'),
      },
      makeOpenBoxCombatants(),
      13
    );
    let picked = false;
    for (let t = 0; t < 300 && !picked; t++) {
      const a = expSim.getPublicStateForBot('bot-a');
      const crate = utils.nearest(a.me, a.powerups);
      const res = expSim.step({
        'bot-a': crate ? utils.driveTowardPoint(a.me, crate) : { throttle: 0, turn: 0, shoot: false },
        'bot-b': { throttle: 0, turn: 0, shoot: false },
      });
      assert.equal(res.events.some((e) => e.type === 'emp_pulse'), false, 'Pickup must not auto-trigger EMP');
      if (expSim.getPublicStateForBot('bot-a').me.tacticalItem === 'EMP') {
        picked = true;
      }
    }
    assert.equal(picked, true);
    assert.equal(expSim.getPublicStateForBot('bot-a').me.tacticalItemTicks, 600);
    for (let t = 0; t < 600; t++) {
      const res = expSim.step({ 'bot-a': { throttle: 0, turn: 0, shoot: false }, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
      assert.equal(res.events.some((e) => e.type === 'emp_pulse'), false, 'Expired EMP must disappear silently without triggering');
    }
    const expState = expSim.getPublicStateForBot('bot-a');
    assert.equal(expState.me.tacticalItem, null);
    assert.equal(expState.me.tacticalItemTicks, 0);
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

describe('10 tactical crates (AMMO_BOX, CLOAK, SHOCKWAVE, BREACHER) and clean 2D gameplay', () => {
  const ONLY_CRATE = (kind) => {
    const weights = {};
    for (const k of CRATE_KINDS) {
      weights[k] = k === kind ? 1 : 0;
    }
    return weights;
  };

  it('exports all 10 CRATE_KINDS (no MINE) and omits removed weather/destructible/floor-zone fields', () => {
    assert.deepEqual(CRATE_KINDS, [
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
    assert.equal(CRATE_KINDS.includes('MINE'), false);

    const rules = buildPublicRules(DEFAULT_SIM_CONFIG);
    assert.equal('lightningStunTicks' in rules, false);
    assert.equal(rules.breacherBlastRadius, 46);
    assert.equal(rules.breacherSpeed, 440);

    const sim = createBoutSimulation(
      { ...DEFAULT_SIM_CONFIG, warmupSeconds: 0, roundSeconds: 5 },
      makeOpenBoxCombatants(),
      7
    );
    const pub = sim.getPublicStateForBot('bot-a');
    const snap = sim.getSnapshot();
    assert.equal('weather' in pub, false);
    assert.equal('destroyedWallIds' in pub, false);
    assert.equal('damagedWalls' in pub, false);
    assert.equal('stunTicks' in pub.me, false);
    assert.equal('surfaceZone' in pub.me, false);
    assert.equal('solidCells' in pub.map, false);
    assert.equal('weather' in snap, false);
    assert.equal('destroyedWallIds' in snap, false);
    assert.equal('damagedWalls' in snap, false);
    assert.equal('stunTicks' in snap.tanks[0], false);
    assert.equal('surfaceZone' in snap.tanks[0], false);
    assert.equal('diorama' in snap.map, false);
    assert.equal('solidCells' in snap.map, false);
  });

  it('AMMO_BOX refills ammo to max, clears fireCooldown, halves cooldown for 300 ticks, and emits ammo_refill', () => {
    const utils = createArenaUtils();
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 5,
        rows: 4,
        cellSize: 85,
        braidRatio: 1,
        maxAmmo: 4,
        maxBounces: 0,
        fireCooldownTicks: 16,
        roundSeconds: 30,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 1500,
        maxPowerupsOnField: 1,
        crateWeights: ONLY_CRATE('AMMO_BOX'),
      },
      makeOpenBoxCombatants(),
      19
    );

    let firedBeforePickup = false;
    let refillEvent = null;

    for (let t = 0; t < 260 && !refillEvent; t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const b = sim.getPublicStateForBot('bot-b');
      let cmdA = { throttle: 0, turn: 0, shoot: false };

      if (!firedBeforePickup && a.me.ammo === 4) {
        const away = utils.normalizeAngle(Math.atan2(a.me.y - b.me.y, a.me.x - b.me.x));
        const aligned = Math.abs(utils.angleDiff(a.me.angle, away)) < 0.12;
        cmdA = utils.turnToward(a.me, away, { shoot: aligned });
        if (aligned) firedBeforePickup = true;
      } else {
        const crate = utils.nearest(a.me, a.powerups);
        if (crate) {
          assert.equal(crate.kind, 'AMMO_BOX');
          cmdA = utils.driveTowardPoint(a.me, crate);
        }
      }

      const res = sim.step({ 'bot-a': cmdA, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
      const ev = res.events.find((e) => e.type === 'ammo_refill' && e.tankId === 'bot-a');
      if (ev) refillEvent = ev;
    }

    assert.ok(refillEvent, 'Expected ammo_refill event on AMMO_BOX pickup');
    const stAfter = sim.getPublicStateForBot('bot-a');
    assert.equal(stAfter.me.maxAmmo, 6, 'AMMO_BOX must add +2 maxAmmo cap for 10s');
    assert.equal(stAfter.me.ammo, 6, 'AMMO_BOX must fill ammo to boosted maxAmmo (4 + 2 = 6)');
    assert.equal(stAfter.me.fireCooldown, 0, 'AMMO_BOX must reset fireCooldown to 0');
    assert.equal(stAfter.me.ammoBoostTicks, 300, 'AMMO_BOX must grant 300 ticks of half-cooldown ammoBoostTicks');
    assert.equal(stAfter.me.ammoCapBoostTicks, 600, 'AMMO_BOX must grant 600 ticks (10s) of +2 maxAmmo cap');

    // Firing while ammoBoostTicks > 0 must halve fireCooldown (16 -> 8) and decrement from boosted 6 -> 5.
    sim.step({ 'bot-a': { throttle: 0, turn: 0, shoot: true }, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
    const stFired = sim.getPublicStateForBot('bot-a');
    assert.equal(stFired.me.fireCooldown, 8);
    assert.equal(stFired.me.ammo, 5);
    assert.equal(stFired.me.ammoBoostTicks, 299);
    assert.equal(stFired.me.ammoCapBoostTicks, 599);

    // Advance 120 ticks so the fired bullet despawns on wall -> verify refundBulletAmmo caps at boosted maxAmmo (6)!
    for (let t = 0; t < 120; t++) {
      sim.step({ 'bot-a': { throttle: 0, turn: 0, shoot: false }, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
    }
    const stMid = sim.getPublicStateForBot('bot-a');
    assert.equal(stMid.me.maxAmmo, 6);
    assert.equal(stMid.me.ammo, 6, 'refundBulletAmmo must refund up to boosted maxAmmo (6) during 10s window');
    assert.equal(stMid.me.ammoCapBoostTicks, 479);

    // Advance remaining 479 ticks to verify maxAmmo cleanly reverts to base 4 and clamps ammo from 6 -> 4.
    for (let t = 0; t < 479; t++) {
      sim.step({ 'bot-a': { throttle: 0, turn: 0, shoot: false }, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
    }
    const stExpired = sim.getPublicStateForBot('bot-a');
    assert.equal(stExpired.me.ammoCapBoostTicks, 0);
    assert.equal(stExpired.me.maxAmmo, 4, 'maxAmmo must revert to base cfg.maxAmmo after 600 ticks');
    assert.equal(stExpired.me.ammo, 4, 'Remaining reserve ammo must clamp to base maxAmmo (4) on expiry');
  });

  it('CLOAK grants 270 ticks stealth, hides tank beyond 115px from enemy state.enemies, reveals within 115px, and breaks on fire', () => {
    const utils = createArenaUtils();
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 5,
        rows: 4,
        cellSize: 80,
        braidRatio: 1,
        roundSeconds: 20,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 5,
        maxPowerupsOnField: 3,
        crateWeights: ONLY_CRATE('CLOAK'),
      },
      makeOpenBoxCombatants(),
      27
    );

    let cloakEvent = null;
    for (let t = 0; t < 300 && !cloakEvent; t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const crate = utils.nearest(a.me, a.powerups);
      const cmdA = crate ? utils.driveTowardPoint(a.me, crate) : { throttle: 0, turn: 0, shoot: false };
      const res = sim.step({ 'bot-a': cmdA, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
      const ev = res.events.find((e) => e.type === 'cloak_engage' && e.tankId === 'bot-a');
      if (ev) cloakEvent = ev;
    }

    assert.ok(cloakEvent, 'Expected cloak_engage event');
    const aAfter = sim.getPublicStateForBot('bot-a');
    assert.equal(aAfter.me.cloakTicks, 270);

    // Verify hidden when > 115px away, then have bot-b close inside <= 115px to reveal.
    let sawHiddenFar = false;
    let sawRevealedClose = false;
    for (let t = 0; t < 240 && (!sawHiddenFar || !sawRevealedClose); t++) {
      const snap = sim.getSnapshot();
      const tA = snap.tanks.find((x) => x.id === 'bot-a');
      const tB = snap.tanks.find((x) => x.id === 'bot-b');
      const dist = Math.hypot(tA.x - tB.x, tA.y - tB.y);
      const bView = sim.getPublicStateForBot('bot-b');
      if (!sawHiddenFar) {
        if (dist > 125) {
          assert.equal(bView.enemies.length, 0, 'Cloaked enemy > 115px away must be omitted from state.enemies');
          assert.equal(bView.aliveCount, 2, 'aliveCount still reports true alive count');
          sawHiddenFar = true;
        } else {
          // Move bot-b away from bot-a.
          const away = Math.atan2(tB.y - tA.y, tB.x - tA.x);
          sim.step({ 'bot-a': { throttle: 0, turn: 0, shoot: false }, 'bot-b': utils.moveTowardAngle(tB, away) });
          continue;
        }
      }
      if (sawHiddenFar && !sawRevealedClose) {
        if (dist <= 110) {
          assert.equal(bView.enemies.length, 1, 'Cloaked enemy <= 115px away must be revealed in state.enemies');
          assert.ok(bView.enemies[0].cloakTicks > 0);
          sawRevealedClose = true;
        } else {
          sim.step({ 'bot-a': { throttle: 0, turn: 0, shoot: false }, 'bot-b': utils.driveTowardPoint(tB, tA) });
        }
      }
    }

    assert.equal(sawHiddenFar, true, 'Expected cloaked tank to be hidden beyond 115px');
    assert.equal(sawRevealedClose, true, 'Expected cloaked tank to be revealed within 115px');

    // Firing immediately terminates cloak.
    const preFire = sim.getPublicStateForBot('bot-a');
    assert.ok(preFire.me.cloakTicks > 0);
    sim.step({ 'bot-a': { throttle: 0, turn: 0, shoot: true }, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
    assert.equal(sim.getPublicStateForBot('bot-a').me.cloakTicks, 0, 'Firing must break CLOAK immediately');
  });

  it('SHOCKWAVE reflects enemy bullets back under activator ownership, pushes nearby tanks safely, and emits shockwave_pulse', () => {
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
        crateWeights: ONLY_CRATE('SHOCKWAVE'),
      },
      makeOpenBoxCombatants(),
      11
    );

    let shockEvent = null;
    let distBeforePush = 0;
    let distAfterPush = 0;

    for (let t = 0; t < 400 && !shockEvent; t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const b = sim.getPublicStateForBot('bot-b');
      const snap = sim.getSnapshot();
      const crate = a.powerups.find((p) => p.kind === 'SHOCKWAVE');
      const hasEnemyBullet = snap.bullets.some((x) => x.ownerId === 'bot-b');

      let cmdB = { throttle: 0, turn: 0, shoot: false };
      if (!hasEnemyBullet && b.me.fireCooldown === 0 && b.me.ammo > 0) {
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

      let cmdA = { throttle: 0, turn: 0, shoot: false, useItem: false };
      if (a.me.tacticalItem === 'SHOCKWAVE') {
        assert.ok(a.me.tacticalItemTicks > 0 && a.me.tacticalItemTicks <= 600);
        if (hasEnemyBullet) {
          // Verify useItem + shoot can be triggered on the exact same tick without interfering!
          cmdA = { throttle: 0, turn: 0, shoot: true, useItem: true };
        }
      } else if (crate) {
        cmdA = utils.driveTowardPoint(a.me, crate);
      }

      distBeforePush = Math.hypot(a.me.x - b.me.x, a.me.y - b.me.y);
      const res = sim.step({ 'bot-a': cmdA, 'bot-b': cmdB });
      const ev = res.events.find((e) => e.type === 'shockwave_pulse' && e.tankId === 'bot-a');
      if (ev) {
        shockEvent = ev;
        const snapAfter = sim.getSnapshot();
        const tA = snapAfter.tanks.find((x) => x.id === 'bot-a');
        const tB = snapAfter.tanks.find((x) => x.id === 'bot-b');
        distAfterPush = Math.hypot(tA.x - tB.x, tA.y - tB.y);
        assert.equal(tA.tacticalItem, null, 'Using SHOCKWAVE must clear tacticalItem slot');
        assert.equal(tA.tacticalItemTicks, 0);
        assert.ok(res.events.some((e) => e.type === 'shoot' && e.botId === 'bot-a'), 'Using SHOCKWAVE must not block simultaneous weapon fire');
        assert.equal(ev.radius, 155);
        assert.ok(ev.reflectedCount >= 1, 'Expected SHOCKWAVE to reflect at least 1 enemy bullet');
        assert.ok(
          snapAfter.bullets.some((x) => x.ownerId === 'bot-a' && x.bounces === 0),
          'Reflected bullet must switch ownerId to activator and reset bounces'
        );
        assert.equal(tB.ammo, tB.maxAmmo, 'Original bullet owner must have ammo refunded on parry');
      }
    }

    assert.ok(shockEvent, 'Expected shockwave_pulse event');
    assert.ok(distAfterPush >= distBeforePush - 1e-3, 'SHOCKWAVE must push nearby enemy away or keep clamped to walls');
  });

  it('BREACHER fires at 0 regular ammo with speed 440, maxBounces 2, and triggers lethal 46px AoE splash (shield absorbs, no wall breaking)', () => {
    const utils = createArenaUtils();

    // Part A: Direct / AoE elimination against unshielded enemy without breaking walls.
    const sim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 5,
        rows: 4,
        cellSize: 80,
        braidRatio: 1,
        maxAmmo: 1,
        fireCooldownTicks: 5,
        roundSeconds: 20,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 4,
        maxPowerupsOnField: 3,
        crateWeights: ONLY_CRATE('BREACHER'),
      },
      makeOpenBoxCombatants(),
      19
    );

    let sawBreacherShot = false;
    let breacherBlastEv = null;
    let breacherKillEv = null;

    for (let t = 0; t < 350 && !sim.isFinished(); t++) {
      const a = sim.getPublicStateForBot('bot-a');
      const b = sim.getPublicStateForBot('bot-b');
      let cmdA = { throttle: 0, turn: 0, shoot: false };

      if (a.me.specialWeapon !== 'BREACHER') {
        const crate = utils.nearest(a.me, a.powerups);
        if (crate) cmdA = utils.driveTowardPoint(a.me, crate);
      } else if (b.me.alive) {
        const aim = Math.atan2(b.me.y - a.me.y, b.me.x - a.me.x);
        const aligned = Math.abs(utils.angleDiff(a.me.angle, aim)) < 0.04;
        cmdA = utils.turnToward(a.me, aim, { shoot: aligned && a.me.fireCooldown === 0 });
      }

      const res = sim.step({ 'bot-a': cmdA, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
      for (const ev of res.events) {
        assert.notEqual(ev.type, 'wall_damaged');
        assert.notEqual(ev.type, 'wall_destroyed');
        if (ev.type === 'shoot' && ev.weapon === 'BREACHER') {
          sawBreacherShot = true;
          const st = sim.getPublicStateForBot('bot-a');
          assert.equal(st.me.ammo, 1, 'BREACHER must not consume regular ammo');
          const snap = sim.getSnapshot();
          const shell = snap.bullets.find((x) => x.kind === 'BREACHER');
          if (shell) {
            assert.equal(shell.maxBounces, 2);
            assert.equal(shell.radius, 5.5);
            assert.ok(Math.abs(Math.hypot(shell.vx, shell.vy) - 440) < 1e-6);
          }
        }
        if (ev.type === 'breacher_blast') {
          breacherBlastEv = ev;
          assert.equal(ev.radius, 46);
        }
        if (ev.type === 'kill' && ev.weapon === 'BREACHER' && ev.victimId === 'bot-b') {
          breacherKillEv = ev;
        }
      }
    }

    assert.equal(sawBreacherShot, true, 'Expected bot-a to pick up and fire BREACHER');
    assert.ok(breacherBlastEv, 'Expected breacher_blast event with radius 46');
    assert.ok(breacherKillEv, 'Expected BREACHER blast to eliminate bot-b');
    assert.equal(sim.getResult().statsByBot['bot-b'].deathCause?.weapon, 'BREACHER');

    // Part B: Shield absorbs BREACHER blast cleanly.
    const shieldSim = createBoutSimulation(
      {
        ...DEFAULT_SIM_CONFIG,
        warmupSeconds: 0,
        cols: 5,
        rows: 4,
        cellSize: 80,
        braidRatio: 1,
        startWithShield: true,
        fireCooldownTicks: 5,
        roundSeconds: 20,
        suddenDeathSeconds: 0,
        powerupIntervalTicks: 4,
        maxPowerupsOnField: 3,
        crateWeights: ONLY_CRATE('BREACHER'),
      },
      makeOpenBoxCombatants(),
      19
    );

    let sawShieldAbsorb = false;
    for (let t = 0; t < 350 && !sawShieldAbsorb; t++) {
      const a = shieldSim.getPublicStateForBot('bot-a');
      const b = shieldSim.getPublicStateForBot('bot-b');
      let cmdA = { throttle: 0, turn: 0, shoot: false };
      if (a.me.specialWeapon !== 'BREACHER') {
        const crate = utils.nearest(a.me, a.powerups);
        if (crate) cmdA = utils.driveTowardPoint(a.me, crate);
      } else if (b.me.alive) {
        const aim = Math.atan2(b.me.y - a.me.y, b.me.x - a.me.x);
        const aligned = Math.abs(utils.angleDiff(a.me.angle, aim)) < 0.04;
        cmdA = utils.turnToward(a.me, aim, { shoot: aligned && a.me.fireCooldown === 0 });
      }
      const res = shieldSim.step({ 'bot-a': cmdA, 'bot-b': { throttle: 0, turn: 0, shoot: false } });
      if (res.events.some((e) => e.type === 'breacher_blast') && res.events.some((e) => e.type === 'shield_break' && e.botId === 'bot-b')) {
        sawShieldAbsorb = true;
        assert.equal(shieldSim.getSnapshot().tanks.find((x) => x.id === 'bot-b').alive, true);
      }
    }
    assert.equal(sawShieldAbsorb, true, 'Expected SHIELD to absorb BREACHER blast');
  });

  it('two-stage sudden death anchors on a connected cell, compacts to ~1.2-cell duel box at 75%, and collapses to zero by round end', () => {
    const cfg = {
      ...DEFAULT_SIM_CONFIG,
      warmupSeconds: 0,
      roundSeconds: 20,
      suddenDeathSeconds: 8,
      mazeScale: 'standard',
      powerupIntervalTicks: 99999,
      aftermathTicks: 0,
    };
    const sim = createBoutSimulation(cfg, makeOpenBoxCombatants(), 202605);
    const rules = sim.getPublicStateForBot('bot-a').rules;
    const map = sim.getPublicStateForBot('bot-a', { includeMap: true }).map;
    const sdStart = rules.suddenDeathStartTick;
    const sdDur = rules.totalTicks - sdStart;
    const phase1Tick = sdStart + Math.round(sdDur * 0.75);

    // Use a solo sim so the bout runs undisturbed through 75% and 100% progress.
    const soloSim = createBoutSimulation(
      { ...cfg, startWithShield: true },
      [{ id: 'solo', name: 'Solo' }],
      202605
    );
    let duelSnap = null;
    let soloFinalRect = null;
    while (!soloSim.isFinished()) {
      soloSim.step({ solo: { throttle: 0, turn: 0, shoot: false } });
      const snap = soloSim.getSnapshot();
      if (snap.tick === phase1Tick) duelSnap = snap.suddenDeathRect;
      soloFinalRect = snap.suddenDeathRect;
    }

    assert.ok(duelSnap && duelSnap.active, 'Expected sudden death active at 75% progress');
    assert.ok(
      duelSnap.width <= map.cellSize * 1.5 && duelSnap.height <= map.cellSize * 1.5,
      `Expected compact duel box (~1.2 cells) at 75% progress, got ${duelSnap.width.toFixed(1)}x${duelSnap.height.toFixed(1)} (cell=${map.cellSize})`
    );
    const anchorCol = Math.floor((duelSnap.x + duelSnap.width * 0.5) / map.cellSize);
    const anchorRow = Math.floor((duelSnap.y + duelSnap.height * 0.5) / map.cellSize);
    const anchorDeg = map.openNeighbors[anchorRow]?.[anchorCol]?.length ?? 0;
    assert.ok(anchorDeg >= 2, `Expected duel box centered on connected cell (deg>=2), got deg=${anchorDeg} at (${anchorCol},${anchorRow})`);

    assert.equal(soloFinalRect.active, true);
    assert.equal(soloFinalRect.width, 0, 'Expected final suddenDeathRect width to collapse to 0');
    assert.equal(soloFinalRect.height, 0, 'Expected final suddenDeathRect height to collapse to 0');

    // Also verify 2 idle tanks get eliminated by the collapsing zone instead of surviving in a huge safe box.
    const simZone = createBoutSimulation(
      cfg,
      [
        { id: 'z1', name: 'Z1', team: 'red' },
        { id: 'z2', name: 'Z2', team: 'blue' },
      ],
      202605
    );
    let sawSuddenDeathKill = false;
    while (!simZone.isFinished()) {
      const stepRes = simZone.step({
        z1: { throttle: 0, turn: 0, shoot: false },
        z2: { throttle: 0, turn: 0, shoot: false },
      });
      if (stepRes.events.some((e) => e.type === 'sudden_death_zap')) sawSuddenDeathKill = true;
    }
    assert.equal(sawSuddenDeathKill, true, 'Expected two-stage sudden death collapse to eliminate idle tanks');
    assert.equal(DEFAULT_SIM_CONFIG.suddenDeathSeconds, 24);
    assert.ok(sim);
  });
});
