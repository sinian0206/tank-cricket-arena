/**
 * @fileoverview Built-in sparring bots, workbench starter templates, and copy-paste LLM prompt builder.
 */

import {
  BOT_API_VERSION,
  RULES_DOC,
  STATE_SCHEMA,
  UTILS_SPEC,
  ACTION_SCHEMA,
  PITFALLS,
  STRATEGY_TIPS,
} from './bot-api-spec.js';
import { DEFAULT_SIM_CONFIG, buildPublicRules } from './simulation.js';

/**
 * Built-in AI opponents available in both LAN host arenas and local browser sparring.
 */
export const BUILTIN_BOTS = [
  {
    id: 'builtin-geometry',
    name: '几何学助教',
    author: '系统助教',
    color: '#265c8a',
    accentColor: '#d7e3ee',
    chassisStyle: 'ztz99a',
    treadStyle: 'neon',
    barrelColor: '#2d3740',
    bulletColor: '#1f649e',
    treadColor: '#667582',
    introTaunt: '算好入射角了',
    killTaunt: '几何学胜利！',
    description: '优先寻找安全折射线，配合独立炮塔边走位边绘制反弹瞄准射线。',
    code: `function onTick(state, memory, utils) {
  const { me, enemies, bullets, powerups, map, suddenDeathRect } = state;
  const debugDraw = [];
  const turretAng = Number.isFinite(me.turretAngle) ? me.turretAngle : me.angle;

  const threat = utils.predictIncomingBullet(me, bullets, map, 28);
  const foe = utils.nearest(me, enemies);
  const fallbackAim = foe ? Math.atan2(foe.y - me.y, foe.x - me.x) : null;
  if (threat) {
    const evade = utils.bestEvadeAngle(me, bullets, map);
    debugDraw.push({
      type: 'line',
      x1: me.x,
      y1: me.y,
      x2: me.x + Math.cos(evade) * 48,
      y2: me.y + Math.sin(evade) * 48,
      color: '#b87314',
    });
    return utils.driveAndAim(me, evade, fallbackAim, { shoot: false, debugDraw });
  }

  let shot = null;
  if (me.ammo > 0 && me.fireCooldown <= 4) {
    if (memory.lastShotTick === undefined || state.tick - memory.lastShotTick >= 4) {
      shot = utils.findBounceShot(me, enemies, map, { maxBounces: 2, avoidSelfHit: true });
      memory.lastShot = shot ? { angle: shot.angle, path: shot.path } : null;
      memory.lastShotTick = state.tick;
    } else {
      shot = memory.lastShot || null;
    }
  }
  let aimTarget = null;
  let wantShoot = false;
  if (shot) {
    aimTarget = shot.angle;
    for (let i = 0; i < shot.path.length - 1; i++) {
      debugDraw.push({
        type: 'line',
        x1: shot.path[i].x,
        y1: shot.path[i].y,
        x2: shot.path[i + 1].x,
        y2: shot.path[i + 1].y,
        color: '#265c8a',
      });
    }
    const lastPt = shot.path[shot.path.length - 1];
    debugDraw.push({ type: 'circle', x: lastPt.x, y: lastPt.y, r: 16, color: '#265c8a' });
    wantShoot = Math.abs(utils.angleDiff(turretAng, shot.angle)) < 0.095 && me.fireCooldown === 0 && me.ammo > 0;
  }

  if (shot) {
    return utils.aimTurretToward(me, shot.angle, { shoot: wantShoot, debugDraw });
  }

  if (suddenDeathRect && suddenDeathRect.active) {
    const safeCenter = {
      x: suddenDeathRect.x + suddenDeathRect.width * 0.5,
      y: suddenDeathRect.y + suddenDeathRect.height * 0.5,
    };
    const margin = 36;
    if (
      me.x < suddenDeathRect.x + margin ||
      me.x > suddenDeathRect.x + suddenDeathRect.width - margin ||
      me.y < suddenDeathRect.y + margin ||
      me.y > suddenDeathRect.y + suddenDeathRect.height - margin
    ) {
      const step = utils.findMazeNextStep(me, safeCenter, map);
      return utils.driveAndAim(me, step, aimTarget ?? fallbackAim, { shoot: wantShoot, debugDraw });
    }
  }

  const crate = utils.nearest(me, powerups);
  const goal = crate && (!foe || utils.distance(me, crate) < 180) ? crate : foe;
  if (goal) {
    let wp = memory.wp;
    if (!wp || state.tick - (memory.wpTick || -99) >= 4) {
      wp = utils.findMazeNextStep(me, goal, map);
      memory.wp = wp;
      memory.wpTick = state.tick;
    }
    debugDraw.push({ type: 'line', x1: me.x, y1: me.y, x2: wp.x, y2: wp.y, color: '#5b82a6' });
    return utils.driveAndAim(me, wp, aimTarget ?? fallbackAim, { shoot: wantShoot, debugDraw });
  }

  return { throttle: 0, turn: 0.4, turretTurn: 0.5, shoot: false, debugDraw };
}`,
  },
  {
    id: 'builtin-berserker',
    name: '虎式重装突击',
    author: '系统助教',
    color: '#c93424',
    accentColor: '#f2d3a8',
    chassisStyle: 'tiger',
    treadStyle: 'flame',
    barrelColor: '#3a3d40',
    bulletColor: '#d9381e',
    treadColor: '#7a6c5d',
    introTaunt: '正面碾压！',
    killTaunt: '主炮清场！',
    description: '全速沿最短迷宫路径推进，独立炮塔全程锁定最近目标行进间开火。',
    code: `function onTick(state, memory, utils) {
  const { me, enemies, bullets, powerups, map } = state;
  const debugDraw = [];
  const turretAng = Number.isFinite(me.turretAngle) ? me.turretAngle : me.angle;

  const foe = utils.nearest(me, enemies);
  const directAngle = foe ? Math.atan2(foe.y - me.y, foe.x - me.x) : null;
  const hasLos = foe ? utils.hasLineOfSight(me, foe, map) : false;
  const wantShoot =
    hasLos &&
    directAngle !== null &&
    Math.abs(utils.angleDiff(turretAng, directAngle)) < 0.16 &&
    me.fireCooldown === 0 &&
    me.ammo > 0;

  const threat = utils.predictIncomingBullet(me, bullets, map, 14);
  if (threat) {
    const evade = utils.bestEvadeAngle(me, bullets, map);
    return utils.driveAndAim(me, evade, directAngle, { shoot: wantShoot, debugDraw });
  }

  if (!foe) {
    return { throttle: 0, turn: 0.5, turretTurn: 0.7, shoot: false, debugDraw };
  }

  const crate = utils.nearest(me, powerups);
  const target = crate && utils.distance(me, crate) < 110 ? crate : foe;
  let wp = hasLos && target === foe ? foe : memory.wp;
  if (!(hasLos && target === foe) && (!wp || state.tick - (memory.wpTick || -99) >= 4)) {
    wp = utils.findMazeNextStep(me, target, map);
    memory.wp = wp;
    memory.wpTick = state.tick;
  }

  debugDraw.push({ type: 'line', x1: me.x, y1: me.y, x2: wp.x, y2: wp.y, color: '#c93424' });
  debugDraw.push({ type: 'circle', x: foe.x, y: foe.y, r: 18, color: '#d9381e' });

  return utils.driveAndAim(me, wp, directAngle, {
    shoot: wantShoot,
    debugDraw,
  });
}`,
  },
  {
    id: 'builtin-camper',
    name: '转角老六',
    author: '系统助教',
    color: '#3b6b50',
    accentColor: '#d6dfc8',
    chassisStyle: 'challenger',
    treadStyle: 'pixel',
    barrelColor: '#2c3630',
    bulletColor: '#2c7a52',
    treadColor: '#637065',
    introTaunt: '转角遇到爱',
    killTaunt: '折射盲狙成功',
    description: '抢占道具箱与安全区拐角，经典车体联动卡位并伺机打出冷枪折射。',
    code: `function onTick(state, memory, utils) {
  const { me, enemies, bullets, powerups, map, suddenDeathRect } = state;
  const debugDraw = [];

  const threat = utils.predictIncomingBullet(me, bullets, map, 30);
  if (threat) {
    const evade = utils.bestEvadeAngle(me, bullets, map);
    return utils.moveTowardAngle(me, evade, { debugDraw });
  }

  if (
    suddenDeathRect &&
    suddenDeathRect.active &&
    (me.x < suddenDeathRect.x + 42 ||
      me.x > suddenDeathRect.x + suddenDeathRect.width - 42 ||
      me.y < suddenDeathRect.y + 42 ||
      me.y > suddenDeathRect.y + suddenDeathRect.height - 42)
  ) {
    const safeCenter = {
      x: suddenDeathRect.x + suddenDeathRect.width * 0.5,
      y: suddenDeathRect.y + suddenDeathRect.height * 0.5,
    };
    const wp = utils.findMazeNextStep(me, safeCenter, map);
    return utils.driveTowardPoint(me, wp, { debugDraw });
  }

  const crate = utils.nearest(me, powerups);
  if (crate && utils.distance(me, crate) < 220) {
    const wp = utils.findMazeNextStep(me, crate, map);
    debugDraw.push({ type: 'line', x1: me.x, y1: me.y, x2: wp.x, y2: wp.y, color: '#3b6b50' });
    return utils.driveTowardPoint(me, wp, { debugDraw });
  }

  let shot = null;
  if (me.ammo > 0 && me.fireCooldown <= 4) {
    if (memory.lastShotTick === undefined || state.tick - memory.lastShotTick >= 4) {
      shot = utils.findBounceShot(me, enemies, map, { maxBounces: 2, avoidSelfHit: true });
      memory.lastShot = shot ? { angle: shot.angle, path: shot.path } : null;
      memory.lastShotTick = state.tick;
    } else {
      shot = memory.lastShot || null;
    }
  }
  if (shot) {
    for (let i = 0; i < shot.path.length - 1; i++) {
      debugDraw.push({
        type: 'line',
        x1: shot.path[i].x,
        y1: shot.path[i].y,
        x2: shot.path[i + 1].x,
        y2: shot.path[i + 1].y,
        color: '#2c7a52',
      });
    }
    return utils.turnToward(me, shot.angle, {
      shoot: Math.abs(utils.angleDiff(me.angle, shot.angle)) < 0.09 && me.fireCooldown === 0,
      debugDraw,
    });
  }

  const foe = utils.nearest(me, enemies);
  if (foe && utils.distance(me, foe) > 260) {
    const wp = utils.findMazeNextStep(me, foe, map);
    return utils.driveTowardPoint(me, wp, { debugDraw });
  }

  return { throttle: 0, turn: 0.25, shoot: false, debugDraw };
}`,
  },
  {
    id: 'builtin-duelist',
    name: '凌波游侠',
    author: '系统助教',
    color: '#6b4c7a',
    accentColor: '#e4d8eb',
    chassisStyle: 'leclerc',
    treadStyle: 'stealth',
    barrelColor: '#332c38',
    bulletColor: '#7d4c96',
    treadColor: '#6e6373',
    introTaunt: '打不着我吧',
    killTaunt: '行进间带走！',
    description: '高机动倒车蛇皮拉扯，独立炮塔边闪避边精准点射。',
    code: `function onTick(state, memory, utils) {
  const { me, enemies, bullets, powerups, map, suddenDeathRect } = state;
  const debugDraw = [];

  const turretAng = Number.isFinite(me.turretAngle) ? me.turretAngle : me.angle;
  const foe = utils.nearest(me, enemies);
  const fallbackAim = foe ? Math.atan2(foe.y - me.y, foe.x - me.x) : null;

  const threat = utils.predictIncomingBullet(me, bullets, map, 34);
  if (threat) {
    const evade = utils.bestEvadeAngle(me, bullets, map);
    debugDraw.push({ type: 'circle', x: threat.hitX, y: threat.hitY, r: 10, color: '#c93424' });
    debugDraw.push({
      type: 'line',
      x1: me.x,
      y1: me.y,
      x2: me.x + Math.cos(evade) * 52,
      y2: me.y + Math.sin(evade) * 52,
      color: '#6b4c7a',
    });
    return utils.driveAndAim(me, evade, fallbackAim, { shoot: false, debugDraw });
  }

  if (suddenDeathRect && suddenDeathRect.active) {
    const safeCenter = {
      x: suddenDeathRect.x + suddenDeathRect.width * 0.5,
      y: suddenDeathRect.y + suddenDeathRect.height * 0.5,
    };
    if (
      me.x < suddenDeathRect.x + 40 ||
      me.x > suddenDeathRect.x + suddenDeathRect.width - 40 ||
      me.y < suddenDeathRect.y + 40 ||
      me.y > suddenDeathRect.y + suddenDeathRect.height - 40
    ) {
      const wp = utils.findMazeNextStep(me, safeCenter, map);
      return utils.driveAndAim(me, wp, fallbackAim, { shoot: false, debugDraw });
    }
  }

  let shot = null;
  if (me.ammo > 0 && me.fireCooldown <= 4) {
    if (memory.lastShotTick === undefined || state.tick - memory.lastShotTick >= 4) {
      shot = utils.findBounceShot(me, enemies, map, { maxBounces: 1, avoidSelfHit: true });
      memory.lastShot = shot ? { angle: shot.angle, path: shot.path } : null;
      memory.lastShotTick = state.tick;
    } else {
      shot = memory.lastShot || null;
    }
  }
  const aimAngle = shot ? shot.angle : fallbackAim;
  const wantShoot =
    Boolean(shot) &&
    Math.abs(utils.angleDiff(turretAng, shot.angle)) < 0.12 &&
    me.fireCooldown === 0 &&
    me.ammo > 0;
  if (shot) {
    for (let i = 0; i < shot.path.length - 1; i++) {
      debugDraw.push({
        type: 'line',
        x1: shot.path[i].x,
        y1: shot.path[i].y,
        x2: shot.path[i + 1].x,
        y2: shot.path[i + 1].y,
        color: '#7d4c96',
      });
    }
  }

  const crate = utils.nearest(me, powerups);
  if (crate && utils.distance(me, crate) < 200) {
    const wp = utils.findMazeNextStep(me, crate, map);
    return utils.driveAndAim(me, wp, aimAngle, { shoot: wantShoot, debugDraw });
  }

  if (foe) {
    let wp = memory.wp;
    if (!wp || state.tick - (memory.wpTick || -99) >= 4) {
      wp = utils.findMazeNextStep(me, foe, map);
      memory.wp = wp;
      memory.wpTick = state.tick;
    }
    debugDraw.push({ type: 'line', x1: me.x, y1: me.y, x2: wp.x, y2: wp.y, color: '#6b4c7a' });
    return utils.driveAndAim(me, wp, aimAngle, { shoot: wantShoot, debugDraw });
  }

  return { throttle: 0.4, turn: 0.5, turretTurn: 0.6, shoot: false, debugDraw };
}`,
  },
];

/**
 * Starter templates displayed in the Player Workbench for quick customization.
 */
export const STARTER_TEMPLATES = [
  {
    id: 'starter-hunter',
    label: '追踪游击手',
    summary: '迷宫寻路追击 + 独立炮塔行进间锁定直瞄开火',
    code: `function onTick(state, memory, utils) {
  const { me, enemies, bullets, map } = state;
  const turretAng = Number.isFinite(me.turretAngle) ? me.turretAngle : me.angle;
  const target = utils.nearest(me, enemies);
  const aim = target ? Math.atan2(target.y - me.y, target.x - me.x) : null;
  const canFire =
    target &&
    utils.hasLineOfSight(me, target, map) &&
    Math.abs(utils.angleDiff(turretAng, aim)) < 0.12 &&
    me.fireCooldown === 0 &&
    me.ammo > 0;

  const threat = utils.predictIncomingBullet(me, bullets, map, 25);
  if (threat) {
    return utils.driveAndAim(me, utils.bestEvadeAngle(me, bullets, map), aim, { shoot: canFire });
  }

  if (!target) {
    return { throttle: 0, turn: 0.4, turretTurn: 0.6, shoot: false };
  }

  const next = utils.findMazeNextStep(me, target, map);
  return utils.driveAndAim(me, next, aim, { shoot: canFire });
}`,
  },
  {
    id: 'starter-bouncer',
    label: '几何狙击手 v2',
    summary: 'leadShot 提前量预判 + 独立炮塔行进间折射击杀（Bot API v2）',
    code: `function onTick(state, memory, utils) {
  const { me, enemies, bullets, map } = state;
  const rules = state.rules || {};
  const tps = rules.tps || 60;
  const turretAng = Number.isFinite(me.turretAngle) ? me.turretAngle : me.angle;
  const debugDraw = [];

  const foe = utils.nearest(me, enemies);
  const bulletSpeed =
    me.specialWeapon === 'LASER'
      ? (rules.bulletSpeed || 235) * (rules.laserSpeedMultiplier || 2.1)
      : (rules.bulletSpeed || 235);

  let shot = foe
    ? utils.leadShot(me, foe, map, {
        bulletSpeed,
        tps,
        maxBounces: 1,
        avoidSelfHit: true,
        maxInterceptTicks: 150,
      })
    : null;
  if (!shot && foe && utils.budgetLeft() > 1.5) {
    shot = utils.findBounceShot(me, enemies, map, { maxBounces: 2, avoidSelfHit: true });
  }

  const aimAng = shot ? shot.angle : foe ? Math.atan2(foe.y - me.y, foe.x - me.x) : null;
  let wantShoot = false;
  if (shot) {
    const end = shot.aimPoint || (shot.path && shot.path[shot.path.length - 1]);
    if (end) {
      debugDraw.push({ type: 'circle', x: end.x, y: end.y, r: 12, color: '#265c8a' });
    }
    const wallOk = utils.wallDistance(me, shot.angle, map, 40) > 24 || shot.bounces === 0;
    wantShoot =
      wallOk &&
      Math.abs(utils.angleDiff(turretAng, shot.angle)) < 0.085 &&
      me.fireCooldown === 0 &&
      (me.ammo > 0 || me.specialWeapon === 'LASER' || me.specialWeapon === 'BREACHER');
  }

  const threat = utils.threatAt(me, bullets, map, {
    horizonTicks: 34,
    radius: (me.radius || 13) + 4,
    selfId: me.id,
    tps,
  });
  if (threat) {
    return utils.driveAndAim(me, utils.bestEvadeAngle(me, bullets, map), aimAng, {
      shoot: wantShoot,
      debugDraw,
    });
  }

  if (!foe) return { throttle: 0, turn: 0.3, turretTurn: 0.5, shoot: false, debugDraw };

  const path = utils.findPath(me, foe, map);
  const wp = path.length > 0 ? path[0] : foe;
  return utils.driveAndAim(me, wp, aimAng, { shoot: wantShoot, debugDraw });
}`,
  },
  {
    id: 'starter-evader',
    label: '太极闪避流 v2',
    summary: 'threatAt 安全复核躲弹 + findPath 缩圈撤离与抢箱（Bot API v2）',
    code: `function onTick(state, memory, utils) {
  const { me, enemies, bullets, powerups, map, suddenDeathRect } = state;
  const rules = state.rules || {};
  const tps = rules.tps || 60;
  const debugDraw = [];

  const threat = utils.threatAt(me, bullets, map, {
    horizonTicks: 38,
    radius: (me.radius || 13) + 4,
    selfId: me.id,
    tps,
  });
  if (threat) {
    const evade = utils.bestEvadeAngle(me, bullets, map);
    debugDraw.push({ type: 'line', x1: me.x, y1: me.y, x2: me.x + Math.cos(evade) * 48, y2: me.y + Math.sin(evade) * 48, color: '#facc15' });
    return utils.moveTowardAngle(me, evade, {
      taunt: threat.hitTick < 10 ? '差一点！' : '',
      debugDraw,
    });
  }

  if (suddenDeathRect && suddenDeathRect.active) {
    const safeCenter = {
      x: suddenDeathRect.x + suddenDeathRect.width * 0.5,
      y: suddenDeathRect.y + suddenDeathRect.height * 0.5,
    };
    const margin = (me.radius || 13) + 28;
    if (
      me.x < suddenDeathRect.x + margin ||
      me.x > suddenDeathRect.x + suddenDeathRect.width - margin ||
      me.y < suddenDeathRect.y + margin ||
      me.y > suddenDeathRect.y + suddenDeathRect.height - margin
    ) {
      const safePath = utils.findPath(me, safeCenter, map);
      return utils.driveTowardPoint(me, safePath[0] || safeCenter, { debugDraw });
    }
  }

  const crate = utils.nearest(me, powerups);
  if (crate) {
    const cratePath = utils.findPath(me, crate, map);
    return utils.driveTowardPoint(me, cratePath[0] || crate, { debugDraw });
  }

  const foe = utils.nearest(me, enemies);
  if (foe && me.fireCooldown === 0 && me.ammo > 0) {
    const shot = utils.leadShot(me, foe, map, {
      bulletSpeed: rules.bulletSpeed || 235,
      tps,
      maxBounces: 1,
      avoidSelfHit: true,
    });
    if (shot) {
      return utils.turnToward(me, shot.angle, {
        shoot: Math.abs(utils.angleDiff(me.angle, shot.angle)) < 0.1,
        debugDraw,
      });
    }
  }

  if (foe) {
    const path = utils.findPath(me, foe, map);
    return utils.driveTowardPoint(me, path[0] || foe, { debugDraw });
  }
  return { throttle: 0, turn: 0.4, shoot: false, debugDraw };
}`,
  },
  {
    id: 'starter-blank',
    label: '极简空白模板',
    summary: '带 v2 字段注释的空白入口，适合直接粘贴 AI 生成代码',
    code: `function onTick(state, memory, utils) {
  // state: { tick, timeRemaining, aliveCount, rules, suddenDeathRect, recentEvents, me, enemies, allies, bullets, powerups, laserWarnings, map }
  // memory: 本局持久 JSON 对象（上限 64KB），可存放巡逻目标、防卡墙状态机等数据
  // 返回值: { throttle: -1..1, turn: -1..1, turretTurn?: -1..1, aimAngle?: rad, shoot: boolean, taunt?: string, debugDraw?: [] }
  const { me, enemies, map } = state;
  const turretAng = Number.isFinite(me.turretAngle) ? me.turretAngle : me.angle;
  const foe = utils.nearest(me, enemies);
  if (!foe) {
    return { throttle: 0, turn: 0.3, turretTurn: 0.5, shoot: false };
  }
  const path = utils.findPath(me, foe, map);
  const wp = path.length > 0 ? path[0] : foe;
  const aim = Math.atan2(foe.y - me.y, foe.x - me.x);
  return utils.driveAndAim(me, wp, aim, {
    shoot: utils.hasLineOfSight(me, foe, map) &&
      Math.abs(utils.angleDiff(turretAng, aim)) < 0.14,
  });
}`,
  },
];

const V2_REFERENCE_STRATEGY_CODE = `function onTick(state, memory, utils) {
  const { me, enemies, bullets, powerups, map, suddenDeathRect } = state;
  const laserWarnings = Array.isArray(state.laserWarnings) ? state.laserWarnings : [];
  if (!me || !me.alive) {
    return { throttle: 0, turn: 0, shoot: false };
  }

  const rules = state.rules || {};
  const tps = rules.tps || 60;
  const tankRadius = rules.tankRadius || me.radius || 13;
  const baseSpeed = rules.bulletSpeed || 235;
  const laserMult = rules.laserSpeedMultiplier || 2.1;
  const laserMaxRange = rules.laserMaxRange || 10000;
  const laserHitRadius = rules.laserHitRadius || 2.0;
  const breacherSpeed = rules.breacherSpeed || 440;
  const scatterSpread = rules.scatterSpreadRad || 0.18;
  const maxRuleBounces = Number.isFinite(rules.maxBounces) ? rules.maxBounces : 6;
  const selfGrace = Number.isFinite(rules.selfHitGraceTicks) ? rules.selfHitGraceTicks : 8;
  const bulletLife = rules.bulletLifetimeTicks || 600;
  const debugDraw = [];

  // 1. Track movement progress in memory to break out of corner/wall snags cleanly.
  if (typeof memory.lastX !== 'number') {
    memory.lastX = me.x;
    memory.lastY = me.y;
    memory.stuckTicks = 0;
    memory.unstuckTicks = 0;
    memory.unstuckAngle = me.angle;
    memory.lastThrottle = 0;
  }
  const movedDist = Math.hypot(me.x - memory.lastX, me.y - memory.lastY);
  memory.lastX = me.x;
  memory.lastY = me.y;
  if (Math.abs(memory.lastThrottle) > 0.35 && movedDist < 1.2) {
    memory.stuckTicks += 1;
  } else {
    memory.stuckTicks = 0;
  }
  if (memory.stuckTicks >= 4 && memory.unstuckTicks <= 0) {
    let bestEscapeAngle = me.angle + Math.PI;
    let bestClear = -1;
    for (let k = 0; k < 8; k++) {
      const ang = -Math.PI + (k / 8) * Math.PI * 2;
      const clear = utils.wallDistance(me, ang, map, 120);
      if (clear > bestClear) {
        bestClear = clear;
        bestEscapeAngle = ang;
      }
    }
    memory.unstuckAngle = utils.normalizeAngle(bestEscapeAngle);
    memory.unstuckTicks = 6;
    memory.stuckTicks = 0;
  }

  function finish(action) {
    memory.lastThrottle = action.throttle || 0;
    return action;
  }

  function outsideSafePenalty(px, py) {
    if (!suddenDeathRect || !suddenDeathRect.active) return 0;
    const pad = tankRadius + 14;
    const minX = suddenDeathRect.x + pad;
    const maxX = suddenDeathRect.x + suddenDeathRect.width - pad;
    const minY = suddenDeathRect.y + pad;
    const maxY = suddenDeathRect.y + suddenDeathRect.height - pad;
    let pen = 0;
    if (px < minX) pen += (minX - px) * 6;
    if (px > maxX) pen += (px - maxX) * 6;
    if (py < minY) pen += (minY - py) * 6;
    if (py > maxY) pen += (py - maxY) * 6;
    return pen;
  }

  function laserWarningPenalty(px, py) {
    if (laserWarnings.length === 0) return 0;
    let penalty = 0;
    const safeBand = tankRadius + laserHitRadius + 10;
    for (let i = 0; i < laserWarnings.length; i++) {
      const w = laserWarnings[i];
      const pts = w && Array.isArray(w.points) ? w.points : null;
      if (!pts || pts.length < 2) continue;
      const startSeg = w.isMine ? 1 : 0;
      for (let s = startSeg; s < pts.length - 1; s++) {
        const ax = pts[s].x;
        const ay = pts[s].y;
        const sx = pts[s + 1].x - ax;
        const sy = pts[s + 1].y - ay;
        const lenSq = sx * sx + sy * sy;
        if (lenSq < 1e-6) continue;
        const t = Math.max(0, Math.min(1, ((px - ax) * sx + (py - ay) * sy) / lenSq));
        const d = Math.hypot(px - (ax + t * sx), py - (ay + t * sy));
        if (d < safeBand) {
          const urgency = 1 + Math.max(0, 1 - (w.ticksRemaining || 1) / Math.max(1, w.totalChargeTicks || 15));
          penalty += (safeBand - d) * 24 * urgency;
        }
      }
    }
    return penalty;
  }

  // 2. High-priority threat evasion via threatAt + laserWarnings.
  const immediateThreat = utils.threatAt(me, bullets, map, {
    horizonTicks: 40,
    radius: tankRadius + 5,
    selfId: me.id,
    tps,
  });
  const nearbyLaserPenalty = laserWarningPenalty(me.x, me.y);

  if (immediateThreat || nearbyLaserPenalty > 0) {
    if (immediateThreat) {
      const hitX = me.x + Math.cos(immediateThreat.incomingAngle) * -18;
      const hitY = me.y + Math.sin(immediateThreat.incomingAngle) * -18;
      debugDraw.push({ type: 'circle', x: hitX, y: hitY, r: 9, color: '#f43f5e' });
    }
    const candidateAngles = [];
    for (let k = 0; k < 12; k++) {
      candidateAngles.push(-Math.PI + (k / 12) * Math.PI * 2);
    }
    if (immediateThreat) {
      candidateAngles.push(utils.normalizeAngle(immediateThreat.incomingAngle + Math.PI * 0.5));
      candidateAngles.push(utils.normalizeAngle(immediateThreat.incomingAngle - Math.PI * 0.5));
    }

    let bestAng = me.angle;
    let bestScore = -Infinity;
    for (let i = 0; i < candidateAngles.length; i++) {
      const ang = candidateAngles[i];
      const wc = utils.wallDistance(me, ang, map, 90);
      if (wc < tankRadius + 8) continue;
      const stepD = Math.min(34, Math.max(12, wc - tankRadius - 2));
      const nx = me.x + Math.cos(ang) * stepD;
      const ny = me.y + Math.sin(ang) * stepD;
      const fut = utils.threatAt({ x: nx, y: ny }, bullets, map, {
        horizonTicks: 36,
        radius: tankRadius + 4.5,
        selfId: me.id,
        tps,
      });
      let score = fut ? fut.hitTick * 3.5 : 220;
      score += Math.min(wc, 70) * 0.45;
      score -= laserWarningPenalty(nx, ny);
      score -= outsideSafePenalty(nx, ny);
      if (immediateThreat) {
        score += Math.abs(Math.sin(ang - immediateThreat.incomingAngle)) * 48;
      }
      const turnEffort = Math.min(
        Math.abs(utils.angleDiff(me.angle, ang)),
        Math.abs(utils.angleDiff(me.angle + Math.PI, ang))
      );
      score -= turnEffort * 8;
      if (score > bestScore) {
        bestScore = score;
        bestAng = ang;
      }
    }
    debugDraw.push({
      type: 'line',
      x1: me.x,
      y1: me.y,
      x2: me.x + Math.cos(bestAng) * 48,
      y2: me.y + Math.sin(bestAng) * 48,
      color: '#facc15',
    });
    const evadeTurret = Number.isFinite(me.turretAngle) ? me.turretAngle : me.angle;
    let evadeAim = null;
    let evadeShoot = false;
    if (enemies.length > 0) {
      let bestTarget = null;
      let bestDist = Infinity;
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (!e || e.alive === false) continue;
        const d = utils.distance(me, e);
        if (utils.hasLineOfSight(me, e, map) && d < bestDist) {
          bestDist = d;
          bestTarget = e;
        }
      }
      if (!bestTarget) bestTarget = utils.nearest(me, enemies);
      if (bestTarget) {
        const lead = utils.leadShot(me, bestTarget, map, {
          bulletSpeed: baseSpeed,
          tps,
          maxBounces: 0,
          avoidSelfHit: true,
          maxInterceptTicks: 100,
        });
        evadeAim = lead ? lead.angle : Math.atan2(bestTarget.y - me.y, bestTarget.x - me.x);
        if (
          me.ammo > 0 &&
          me.fireCooldown === 0 &&
          utils.wallDistance(me, evadeTurret, map, 40) > 26 &&
          Math.abs(utils.angleDiff(evadeTurret, evadeAim)) < 0.095 &&
          (lead || utils.hasLineOfSight(me, bestTarget, map))
        ) {
          evadeShoot = true;
        }
      }
    }
    return finish(utils.driveAndAim(me, bestAng, evadeAim, { shoot: evadeShoot, debugDraw }));
  }

  // 3. Build single cached BFS distance field for O(1) enemy and crate evaluation.
  const distField = utils.mazeDistanceField(me, map);
  const rankedEnemies = [];
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    if (!e || e.alive === false) continue;
    const ec = e.cell || utils.cellOf(e, map);
    const cellDist = distField.at(ec.col, ec.row);
    const euclid = utils.distance(me, e);
    const effDist = (cellDist >= 0 ? cellDist * map.cellSize : euclid) + (e.shield ? 60 : 0);
    rankedEnemies.push({ enemy: e, effDist, euclid });
  }
  rankedEnemies.sort((a, b) => a.effDist - b.effDist);

  // 4. Offensive ballistics: 3-bounce unlimited telegraphed LASER, 2-bounce BREACHER, HOMING, leadShot + findBounceShot.
  const isLaser = me.specialWeapon === 'LASER';
  const isScatter = me.specialWeapon === 'SCATTER';
  const isHoming = me.specialWeapon === 'HOMING';
  const isBreacher = me.specialWeapon === 'BREACHER';
  const shotSpeed = isLaser
    ? baseSpeed * laserMult
    : isBreacher
      ? breacherSpeed
      : isHoming
        ? baseSpeed * 0.88
        : baseSpeed;
  const bounceCap = isLaser
    ? (rules.laserBounces || 3)
    : isBreacher
      ? (rules.breacherBounces || 2)
      : Math.min(2, maxRuleBounces);

  // Active pocket tactical item (EMP / SHOCKWAVE): trigger via useItem: true without interrupting gunfire!
  let wantUseItem = false;
  if (me.tacticalItem === 'EMP' || me.tacticalItem === 'SHOCKWAVE') {
    const itemRadius = me.tacticalItem === 'EMP' ? (rules.empRadius || 165) : (rules.shockwaveRadius || 155);
    let nearHostileBullets = 0;
    for (let i = 0; i < bullets.length; i++) {
      const b = bullets[i];
      if (!b.isMine && utils.distance(me, b) <= itemRadius - 8) nearHostileBullets += 1;
    }
    const nearEnemy = rankedEnemies.length > 0 && rankedEnemies[0].euclid <= itemRadius - 6;
    const nearCharging = enemies.some((e) => (e.laserChargeTicks || 0) > 0 && utils.distance(me, e) <= itemRadius);
    if (nearCharging || nearHostileBullets >= 2 || (me.tacticalItem === 'EMP' && nearEnemy) || ((me.tacticalItemTicks || 0) <= 12 && (nearEnemy || nearHostileBullets >= 1))) {
      wantUseItem = true;
    }
  }

  let chosenShot = null;
  let chosenEnemy = rankedEnemies.length > 0 ? rankedEnemies[0].enemy : null;

  if (
    (me.ammo > 0 || isLaser || isBreacher) &&
    me.fireCooldown <= 6 &&
    !me.laserChargeTicks &&
    rankedEnemies.length > 0
  ) {
    if (isLaser) {
      // 3-bounce unlimited-range telegraphed refracting beam: lead moving enemies by charge-up delay.
      const laserLeadSec = (rules.laserChargeTicks || 10) / tps;
      for (let i = 0; i < Math.min(3, rankedEnemies.length); i++) {
        const e = rankedEnemies[i].enemy;
        const predPt = {
          x: Math.max(tankRadius, Math.min(map.width - tankRadius, e.x + (e.vx || 0) * laserLeadSec)),
          y: Math.max(tankRadius, Math.min(map.height - tankRadius, e.y + (e.vy || 0) * laserLeadSec)),
        };
        const targetPt = utils.hasLineOfSight(me, predPt, map) ? predPt : e;
        if (utils.distance(me, targetPt) <= laserMaxRange - 24 && utils.hasLineOfSight(me, targetPt, map)) {
          chosenShot = {
            angle: Math.atan2(targetPt.y - me.y, targetPt.x - me.x),
            bounces: 0,
            path: [{ x: me.x, y: me.y }, targetPt],
            aimPoint: targetPt,
            interceptTicks: rules.laserChargeTicks || 10,
          };
          chosenEnemy = e;
          break;
        }
      }
      if (!chosenShot && utils.budgetLeft() > 1.8) {
        const bs = utils.findBounceShot(me, enemies, map, {
          maxBounces: Math.min(3, bounceCap),
          maxDist: laserMaxRange,
          avoidSelfHit: true,
        });
        if (bs) {
          chosenShot = {
            angle: bs.angle,
            bounces: bs.bounces,
            path: bs.path,
            aimPoint: bs.path[bs.path.length - 1],
            interceptTicks: 1,
          };
        }
      }
    } else {
      for (let i = 0; i < Math.min(3, rankedEnemies.length); i++) {
        const cand = utils.leadShot(me, rankedEnemies[i].enemy, map, {
          bulletSpeed: shotSpeed,
          tps,
          maxBounces: 0,
          avoidSelfHit: true,
          maxInterceptTicks: 140,
        });
        if (cand && (!chosenShot || cand.interceptTicks < chosenShot.interceptTicks)) {
          chosenShot = cand;
          chosenEnemy = rankedEnemies[i].enemy;
        }
      }
      if (!chosenShot && bounceCap >= 1 && utils.budgetLeft() > 1.7) {
        for (let i = 0; i < Math.min(2, rankedEnemies.length); i++) {
          const cand = utils.leadShot(me, rankedEnemies[i].enemy, map, {
            bulletSpeed: shotSpeed,
            tps,
            maxBounces: 1,
            avoidSelfHit: true,
            maxInterceptTicks: 150,
          });
          if (cand && (!chosenShot || cand.interceptTicks < chosenShot.interceptTicks)) {
            chosenShot = cand;
            chosenEnemy = rankedEnemies[i].enemy;
          }
        }
      }
      if (!chosenShot && bounceCap >= 2 && utils.budgetLeft() > 2.0) {
        const bs = utils.findBounceShot(me, enemies, map, {
          maxBounces: bounceCap,
          avoidSelfHit: true,
        });
        if (bs) {
          chosenShot = {
            angle: bs.angle,
            bounces: bs.bounces,
            path: bs.path,
            aimPoint: bs.path[bs.path.length - 1],
            interceptTicks: 90,
          };
        }
      }
    }
  }

  function isShotSafe(shot) {
    if (!shot) return false;
    const fwdWall = utils.wallDistance(me, shot.angle, map, 44);
    if (isLaser) {
      if (fwdWall < 18) return false;
      const tr = utils.traceRayBounces(me, shot.angle, map, {
        maxBounces: rules.laserBounces || 3,
        maxDist: laserMaxRange,
      });
      for (let s = 1; s < tr.segments.length; s++) {
        const seg = tr.segments[s];
        const sx = seg.x2 - seg.x1;
        const sy = seg.y2 - seg.y1;
        const lenSq = sx * sx + sy * sy;
        if (lenSq < 1e-6) continue;
        const t = Math.max(0, Math.min(1, ((me.x - seg.x1) * sx + (me.y - seg.y1) * sy) / lenSq));
        const cx = seg.x1 + t * sx;
        const cy = seg.y1 + t * sy;
        if (Math.hypot(me.x - cx, me.y - cy) < tankRadius + 6) {
          return false;
        }
      }
      return true;
    }
    if (shot.bounces > 0 && fwdWall < 26) return false;
    if (isScatter) {
      if (
        utils.wallDistance(me, shot.angle - scatterSpread, map, 42) < 24 ||
        utils.wallDistance(me, shot.angle + scatterSpread, map, 42) < 24
      ) {
        return shot.bounces === 0 && chosenEnemy && utils.distance(me, chosenEnemy) < 75;
      }
    }
    if (utils.budgetLeft() > 1.0) {
      const sim = utils.simulateBullet(me, shot.angle, map, {
        speed: shotSpeed,
        maxBounces: Math.min(3, maxRuleBounces),
        lifetimeTicks: bulletLife,
        horizonTicks: 90,
        tps,
      });
      for (let s = 1; s < sim.segments.length; s++) {
        const seg = sim.segments[s];
        if (seg.tickEnd < selfGrace) continue;
        const sx = seg.x2 - seg.x1;
        const sy = seg.y2 - seg.y1;
        const lenSq = sx * sx + sy * sy;
        if (lenSq < 1e-6) continue;
        const t = Math.max(0, Math.min(1, ((me.x - seg.x1) * sx + (me.y - seg.y1) * sy) / lenSq));
        const cx = seg.x1 + t * sx;
        const cy = seg.y1 + t * sy;
        const tickAtClosest = seg.tickStart + t * (seg.tickEnd - seg.tickStart);
        if (tickAtClosest >= selfGrace && Math.hypot(me.x - cx, me.y - cy) < tankRadius + 10) {
          if (shot.bounces >= 1 || tickAtClosest < 34) {
            return false;
          }
        }
      }
    }
    return true;
  }

  const myTurretAngle = Number.isFinite(me.turretAngle) ? me.turretAngle : me.angle;
  let desiredAimAngle = chosenEnemy ? Math.atan2(chosenEnemy.y - me.y, chosenEnemy.x - me.x) : null;
  let readyToShoot = false;

  if (chosenShot && isShotSafe(chosenShot)) {
    desiredAimAngle = chosenShot.angle;
    const aimDiff = Math.abs(utils.angleDiff(myTurretAngle, chosenShot.angle));
    const tol = chosenShot.bounces === 0 ? (isScatter ? 0.13 : 0.085) : 0.065;
    const targetDist = chosenEnemy ? utils.distance(me, chosenEnemy) : 999;
    const conserveLastShell = me.ammo <= 1 && chosenShot.bounces >= 2 && targetDist > 210;

    if (chosenShot.path && chosenShot.path.length >= 2) {
      for (let i = 0; i < Math.min(3, chosenShot.path.length - 1); i++) {
        debugDraw.push({
          type: 'line',
          x1: chosenShot.path[i].x,
          y1: chosenShot.path[i].y,
          x2: chosenShot.path[i + 1].x,
          y2: chosenShot.path[i + 1].y,
          color: '#265c8a',
        });
      }
    }
    if (!conserveLastShell && me.fireCooldown === 0 && aimDiff < tol) {
      readyToShoot = true;
    }
  }

  // Avoid head-on bullet trades when an enemy has LOS and is aiming their turret directly at us.
  if (chosenEnemy && utils.hasLineOfSight(me, chosenEnemy, map)) {
    const enemyToMe = Math.atan2(me.y - chosenEnemy.y, me.x - chosenEnemy.x);
    const enemyAim = Number.isFinite(chosenEnemy.turretAngle) ? chosenEnemy.turretAngle : chosenEnemy.angle;
    const enemyLockedOn = Math.abs(utils.angleDiff(enemyAim, enemyToMe)) < 0.28;
    const dEnemy = utils.distance(me, chosenEnemy);
    if (enemyLockedOn && dEnemy < 260) {
      const perpA = utils.normalizeAngle(enemyToMe + Math.PI * 0.5);
      const perpB = utils.normalizeAngle(enemyToMe - Math.PI * 0.5);
      const clearA = utils.wallDistance(me, perpA, map, 80);
      const clearB = utils.wallDistance(me, perpB, map, 80);
      const jukeAng = clearA >= clearB ? perpA : perpB;
      return finish(utils.driveAndAim(me, jukeAng, desiredAimAngle, { shoot: readyToShoot, useItem: wantUseItem, debugDraw }));
    }
  }

  // 5. Macro navigation with continuous independent turret tracking & firing!
  if (memory.unstuckTicks > 0) {
    memory.unstuckTicks -= 1;
    return finish(utils.driveAndAim(me, memory.unstuckAngle, desiredAimAngle, { shoot: readyToShoot, useItem: wantUseItem, debugDraw }));
  }

  let goal = null;
  if (suddenDeathRect && suddenDeathRect.active) {
    const safeMargin = tankRadius + 30;
    if (
      me.x < suddenDeathRect.x + safeMargin ||
      me.x > suddenDeathRect.x + suddenDeathRect.width - safeMargin ||
      me.y < suddenDeathRect.y + safeMargin ||
      me.y > suddenDeathRect.y + suddenDeathRect.height - safeMargin
    ) {
      goal = {
        x: suddenDeathRect.x + suddenDeathRect.width * 0.5,
        y: suddenDeathRect.y + suddenDeathRect.height * 0.5,
      };
    }
  }

  if (!goal && powerups.length > 0) {
    let bestCrate = null;
    let bestCrateScore = Infinity;
    for (let i = 0; i < powerups.length; i++) {
      const p = powerups[i];
      if (outsideSafePenalty(p.x, p.y) > 0) continue;
      const pc = utils.cellOf(p, map);
      const steps = distField.at(pc.col, pc.row);
      if (steps < 0) continue;
      let bonus = 0;
      if (p.kind === 'SHIELD' && !me.shield) bonus = 3.2;
      else if (p.kind === 'LASER' && !me.specialWeapon) bonus = 3.1;
      else if (p.kind === 'BREACHER' && !me.specialWeapon) bonus = 3.0;
      else if (p.kind === 'OVERDRIVE') bonus = 2.9;
      else if (p.kind === 'AMMO_BOX') bonus = me.ammo <= 2 ? 3.2 : 2.6;
      else if (p.kind === 'SHOCKWAVE') bonus = 2.7;
      else if (p.kind === 'CLOAK' && !me.cloakTicks) bonus = 2.6;
      else if (p.kind === 'HOMING' && !me.specialWeapon) bonus = 2.5;
      else if (p.kind === 'EMP') bonus = 2.4;
      else if (p.kind === 'SCATTER' && !me.specialWeapon) bonus = 2.2;
      const effectiveCost = steps - bonus;
      if (steps <= 6 && effectiveCost < bestCrateScore) {
        bestCrateScore = effectiveCost;
        bestCrate = p;
      }
    }
    if (bestCrate) goal = bestCrate;
  }

  if (!goal && chosenEnemy) {
    const dEnemy = utils.distance(me, chosenEnemy);
    if (dEnemy < 185 && utils.hasLineOfSight(me, chosenEnemy, map)) {
      const awayAng = Math.atan2(me.y - chosenEnemy.y, me.x - chosenEnemy.x);
      const strafeAng = utils.normalizeAngle(awayAng + (dEnemy > 125 ? Math.PI * 0.35 : 0));
      return finish(utils.driveAndAim(me, strafeAng, desiredAimAngle, { shoot: readyToShoot, useItem: wantUseItem, debugDraw }));
    }
    goal = chosenEnemy;
  }

  if (goal) {
    const path = utils.findPath(me, goal, map);
    const wp = path.length > 0 ? path[0] : goal;
    const wpAng = Math.atan2(wp.y - me.y, wp.x - me.x);
    const stepCheck = {
      x: me.x + Math.cos(wpAng) * 26,
      y: me.y + Math.sin(wpAng) * 26,
    };
    const nextDangerous = utils.threatAt(stepCheck, bullets, map, {
      horizonTicks: 24,
      radius: tankRadius + 4,
      selfId: me.id,
      tps,
    });
    debugDraw.push({ type: 'line', x1: me.x, y1: me.y, x2: wp.x, y2: wp.y, color: '#2f6f4e' });
    if (nextDangerous || laserWarningPenalty(stepCheck.x, stepCheck.y) > 0) {
      return finish(
        desiredAimAngle !== null
          ? utils.aimTurretToward(me, desiredAimAngle, { shoot: readyToShoot, useItem: wantUseItem, debugDraw })
          : utils.turnToward(me, wpAng, { shoot: false, useItem: wantUseItem, debugDraw })
      );
    }
    return finish(utils.driveAndAim(me, wp, desiredAimAngle, { shoot: readyToShoot, useItem: wantUseItem, debugDraw }));
  }

  if (desiredAimAngle !== null) {
    return finish(utils.aimTurretToward(me, desiredAimAngle, { shoot: readyToShoot, useItem: wantUseItem, debugDraw }));
  }

  return finish({ throttle: 0, turn: 0.35, turretTurn: 0.4, shoot: false, useItem: wantUseItem, debugDraw });
}`;

/**
 * Generates a self-contained Chinese LLM prompt explaining the Tank Cricket Bot API v2
 * dynamically from `bot-api-spec.js` and `buildPublicRules`, so players can copy-paste
 * it into any AI assistant to generate custom `onTick` bots.
 *
 * @param {object} [options] Optional rule overrides (e.g. room `settings` or `{ maxAmmo: 8, maxBounces: 9 }`).
 * @param {object} [options.rules] Partial simulation config or rule overrides.
 * @returns {string} Ready-to-copy Chinese system/user prompt.
 */
export function buildAiPromptText(options = {}) {
  const rawOverride =
    options && options.rules && typeof options.rules === 'object' ? options.rules : {};
  const mergedConfig = { ...DEFAULT_SIM_CONFIG, ...rawOverride };
  const baseRules = buildPublicRules(mergedConfig);
  const effectiveRules = { ...baseRules };
  for (const key of Object.keys(RULES_DOC)) {
    if (rawOverride[key] !== undefined && key !== 'apiVersion') {
      effectiveRules[key] = rawOverride[key];
    }
  }

  const tickBudgetMs =
    Number.isFinite(Number(rawOverride.tickBudgetMs)) && Number(rawOverride.tickBudgetMs) > 0
      ? Number(rawOverride.tickBudgetMs)
      : 10;

  const rulesLines = Object.entries(RULES_DOC).map(([key, meta]) => {
    const val = effectiveRules[key];
    const unitStr = meta.unit && meta.unit !== '–' ? ` ${meta.unit}` : '';
    return `- state.rules.${key} = ${JSON.stringify(val)}${unitStr}：${meta.desc}`;
  });

  const stateLines = STATE_SCHEMA.map(
    (item) => `- [v${item.since}] ${item.path} (${item.type})：${item.desc}`
  );

  const utilsLines = UTILS_SPEC.map(
    (item) => `- [v${item.since}] utils.${item.name} | ${item.signature} -> ${item.returns}：${item.desc}`
  );

  const actionLines = ACTION_SCHEMA.map(
    (item) => `- ${item.field} (${item.type}, ${item.range}, 默认 ${item.defaultVal})：${item.desc}`
  );

  const pitfallLines = PITFALLS.map((p, idx) => `${idx + 1}. 【${p.title}】${p.desc}`);

  const tipLines = STRATEGY_TIPS.map((t, idx) => `${idx + 1}. 【${t.title}】${t.desc}`);

  return [
    `你现在是一个「电子斗蛐蛐：几何反弹坦克」Bot API v${BOT_API_VERSION} 战车脚本工程师。请为我编写一段纯 JavaScript 决策代码，只定义一个入口函数：`,
    '',
    'function onTick(state, memory, utils) {',
    '  // 返回 { throttle, turn, turretTurn?, aimAngle?, shoot, useItem?, taunt?, debugDraw? }',
    '}',
    '',
    '【一、严格运行沙盒规则】',
    '1. 只能使用标准 ES 语法和传入的 state、memory、utils；严禁使用 require、import、process、fetch、window、document、setTimeout、eval。',
    `2. 每次调用耗时预算 < ${tickBudgetMs}ms（每 ${effectiveRules.decisionIntervalTicks} tick 决策一次，请善用 utils.budgetLeft() 防止连续 10 次超时触发 overheated 熔断）。`,
    '3. memory 是跨 tick 持久化的普通 JSON 对象（上限 64KB），可用于保存防卡墙坐标、状态机、目标锁定与巡逻点。',
    `4. 当前房间每台坦克同时最多存在 ${effectiveRules.maxAmmo} 发在场子弹（maxAmmo = ${effectiveRules.maxAmmo}），子弹最大反弹 ${effectiveRules.maxBounces} 次（maxBounces = ${effectiveRules.maxBounces}），发射后前 ${effectiveRules.selfHitGraceTicks} tick（selfHitGraceTicks）对自己免疫，免疫期过后反弹命中自己会自杀扣 1 分。`,
    '',
    '【二、本局动态物理与赛制常量 state.rules】',
    ...rulesLines,
    '',
    '【三、输入参数 state 完整字段】',
    ...stateLines,
    '',
    `【四、内置几何与战术工具 utils（全部 ${UTILS_SPEC.length} 个公开成员）】`,
    ...utilsLines,
    '',
    '【五、onTick 返回动作格式】',
    ...actionLines,
    '',
    '【六、常见致命陷阱与避坑指南】',
    ...pitfallLines,
    '',
    '【七、v2 高胜率战术思路】',
    ...tipLines,
    '',
    '【八、v2 参考策略范例（可直接运行或在此基础上进化）】',
    '```javascript',
    V2_REFERENCE_STRATEGY_CODE,
    '```',
    '',
    '请直接输出完整可用的 JavaScript 代码，以 function onTick(state, memory, utils) { 开头，不要包含 Markdown 代码块以外的多余解释。',
  ].join('\n');
}
