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
    color: '#0ea5e9',
    accentColor: '#7dd3fc',
    introTaunt: '算好入射角了',
    killTaunt: '几何学胜利！',
    description: '优先寻找安全折射线，并在透视镜中实时绘制反弹瞄准射线。',
    code: `function onTick(state, memory, utils) {
  const { me, enemies, bullets, powerups, map, suddenDeathRect } = state;
  const debugDraw = [];

  const threat = utils.predictIncomingBullet(me, bullets, map, 28);
  if (threat) {
    const evade = utils.bestEvadeAngle(me, bullets, map);
    debugDraw.push({
      type: 'line',
      x1: me.x,
      y1: me.y,
      x2: me.x + Math.cos(evade) * 48,
      y2: me.y + Math.sin(evade) * 48,
      color: '#facc15',
    });
    return utils.moveTowardAngle(me, evade, { debugDraw });
  }

  const shot = utils.findBounceShot(me, enemies, map, { maxBounces: 2, avoidSelfHit: true });
  if (shot) {
    for (let i = 0; i < shot.path.length - 1; i++) {
      debugDraw.push({
        type: 'line',
        x1: shot.path[i].x,
        y1: shot.path[i].y,
        x2: shot.path[i + 1].x,
        y2: shot.path[i + 1].y,
        color: '#38bdf8',
      });
    }
    const lastPt = shot.path[shot.path.length - 1];
    debugDraw.push({ type: 'circle', x: lastPt.x, y: lastPt.y, r: 16, color: '#38bdf8' });

    const aligned = Math.abs(utils.angleDiff(me.angle, shot.angle)) < 0.1;
    return utils.turnToward(me, shot.angle, {
      shoot: aligned && me.fireCooldown === 0 && me.ammo > 0,
      debugDraw,
    });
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
      return utils.driveTowardPoint(me, step, { debugDraw });
    }
  }

  const crate = utils.nearest(me, powerups);
  const foe = utils.nearest(me, enemies);
  const goal = crate && (!foe || utils.distance(me, crate) < 180) ? crate : foe;
  if (goal) {
    const wp = utils.findMazeNextStep(me, goal, map);
    debugDraw.push({ type: 'line', x1: me.x, y1: me.y, x2: wp.x, y2: wp.y, color: '#7dd3fc' });
    return utils.driveTowardPoint(me, wp, { debugDraw });
  }

  return { throttle: 0, turn: 0.4, shoot: false, debugDraw };
}`,
  },
  {
    id: 'builtin-berserker',
    name: '莽夫推土机',
    author: '系统助教',
    color: '#ef4444',
    accentColor: '#fca5a5',
    introTaunt: '正面硬刚！',
    killTaunt: '碾过去了！',
    description: '全速沿最短迷宫路径扑向最近对手，只要见缝就开炮压制。',
    code: `function onTick(state, memory, utils) {
  const { me, enemies, bullets, powerups, map } = state;
  const debugDraw = [];

  const threat = utils.predictIncomingBullet(me, bullets, map, 14);
  if (threat) {
    const evade = utils.bestEvadeAngle(me, bullets, map);
    return utils.moveTowardAngle(me, evade, { debugDraw });
  }

  const foe = utils.nearest(me, enemies);
  if (!foe) {
    return { throttle: 0, turn: 0.6, shoot: false, debugDraw };
  }

  const crate = utils.nearest(me, powerups);
  const target = crate && utils.distance(me, crate) < 110 ? crate : foe;
  const wp = utils.findMazeNextStep(me, target, map);

  debugDraw.push({ type: 'line', x1: me.x, y1: me.y, x2: wp.x, y2: wp.y, color: '#f87171' });
  debugDraw.push({ type: 'circle', x: foe.x, y: foe.y, r: 18, color: '#ef4444' });

  const directAngle = Math.atan2(foe.y - me.y, foe.x - me.x);
  const hasLos = utils.hasLineOfSight(me, foe, map);
  if (hasLos) {
    const aimed = Math.abs(utils.angleDiff(me.angle, directAngle)) < 0.22;
    const cmd = utils.driveTowardPoint(me, foe, {
      shoot: aimed && me.fireCooldown === 0 && me.ammo > 0,
      debugDraw,
    });
    return cmd;
  }

  return utils.driveTowardPoint(me, wp, { debugDraw });
}`,
  },
  {
    id: 'builtin-camper',
    name: '转角老六',
    author: '系统助教',
    color: '#10b981',
    accentColor: '#6ee7b7',
    introTaunt: '转角遇到爱',
    killTaunt: '老六偷袭成功',
    description: '抢占道具箱与安全区拐角，利用墙体遮挡打出阴险盲狙折射。',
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
    debugDraw.push({ type: 'line', x1: me.x, y1: me.y, x2: wp.x, y2: wp.y, color: '#34d399' });
    return utils.driveTowardPoint(me, wp, { debugDraw });
  }

  const shot = utils.findBounceShot(me, enemies, map, { maxBounces: 2, avoidSelfHit: true });
  if (shot) {
    for (let i = 0; i < shot.path.length - 1; i++) {
      debugDraw.push({
        type: 'line',
        x1: shot.path[i].x,
        y1: shot.path[i].y,
        x2: shot.path[i + 1].x,
        y2: shot.path[i + 1].y,
        color: '#10b981',
      });
    }
    const aligned = Math.abs(utils.angleDiff(me.angle, shot.angle)) < 0.09;
    return utils.turnToward(me, shot.angle, {
      shoot: aligned && me.fireCooldown === 0 && me.ammo > 0,
      debugDraw,
    });
  }

  const foe = utils.nearest(me, enemies);
  if (foe && utils.distance(me, foe) > 260) {
    const wp = utils.findMazeNextStep(me, foe, map);
    return utils.driveTowardPoint(me, wp, { debugDraw });
  }

  return { throttle: 0, turn: 0.35, shoot: false, debugDraw };
}`,
  },
  {
    id: 'builtin-duelist',
    name: '凌波游侠',
    author: '系统助教',
    color: '#a855f7',
    accentColor: '#d8b4fe',
    introTaunt: '打不着我吧',
    killTaunt: '身法带走！',
    description: '高优先级弹道预警与倒车蛇皮走位，兼顾护盾散弹与灵活侧翼切入。',
    code: `function onTick(state, memory, utils) {
  const { me, enemies, bullets, powerups, mines, map, suddenDeathRect } = state;
  const debugDraw = [];

  // Dodge nearby enemy mines first.
  for (let i = 0; i < mines.length; i++) {
    const mine = mines[i];
    if (mine.ownerId !== me.id && utils.distance(me, mine) < 55) {
      const away = Math.atan2(me.y - mine.y, me.x - mine.x);
      return utils.moveTowardAngle(me, away, { debugDraw });
    }
  }

  const threat = utils.predictIncomingBullet(me, bullets, map, 34);
  if (threat) {
    const evade = utils.bestEvadeAngle(me, bullets, map);
    debugDraw.push({ type: 'circle', x: threat.hitX, y: threat.hitY, r: 10, color: '#f43f5e' });
    debugDraw.push({
      type: 'line',
      x1: me.x,
      y1: me.y,
      x2: me.x + Math.cos(evade) * 52,
      y2: me.y + Math.sin(evade) * 52,
      color: '#c084fc',
    });
    return utils.moveTowardAngle(me, evade, { debugDraw });
  }

  const shot = utils.findBounceShot(me, enemies, map, { maxBounces: 1, avoidSelfHit: true });
  if (shot && Math.abs(utils.angleDiff(me.angle, shot.angle)) < 0.14 && me.fireCooldown === 0 && me.ammo > 0) {
    for (let i = 0; i < shot.path.length - 1; i++) {
      debugDraw.push({
        type: 'line',
        x1: shot.path[i].x,
        y1: shot.path[i].y,
        x2: shot.path[i + 1].x,
        y2: shot.path[i + 1].y,
        color: '#d8b4fe',
      });
    }
    return utils.turnToward(me, shot.angle, { shoot: true, debugDraw });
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
      return utils.driveTowardPoint(me, wp, { debugDraw });
    }
  }

  const crate = utils.nearest(me, powerups);
  if (crate && utils.distance(me, crate) < 200) {
    const wp = utils.findMazeNextStep(me, crate, map);
    return utils.driveTowardPoint(me, wp, { debugDraw });
  }

  if (shot) {
    return utils.turnToward(me, shot.angle, { shoot: false, debugDraw });
  }

  const foe = utils.nearest(me, enemies);
  if (foe) {
    const wp = utils.findMazeNextStep(me, foe, map);
    debugDraw.push({ type: 'line', x1: me.x, y: me.y, x2: wp.x, y: wp.y, color: '#a855f7' });
    return utils.driveTowardPoint(me, wp, { debugDraw });
  }

  return { throttle: 0.4, turn: 0.5, shoot: false, debugDraw };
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
    summary: '迷宫寻路追击 + 直视开火 + 基础闪避（经典 v1 模板）',
    code: `function onTick(state, memory, utils) {
  const { me, enemies, bullets, map } = state;
  const threat = utils.predictIncomingBullet(me, bullets, map, 25);
  if (threat) {
    return utils.moveTowardAngle(me, utils.bestEvadeAngle(me, bullets, map));
  }

  const target = utils.nearest(me, enemies);
  if (!target) {
    return { throttle: 0, turn: 0.5, shoot: false };
  }

  if (utils.hasLineOfSight(me, target, map)) {
    const aim = Math.atan2(target.y - me.y, target.x - me.x);
    const aligned = Math.abs(utils.angleDiff(me.angle, aim)) < 0.14;
    return utils.turnToward(me, aim, { shoot: aligned && me.ammo > 0 });
  }

  const next = utils.findMazeNextStep(me, target, map);
  return utils.driveTowardPoint(me, next);
}`,
  },
  {
    id: 'starter-bouncer',
    label: '几何狙击手 v2',
    summary: 'leadShot 提前量预判 + 预算守卫 + 折射安全验证（Bot API v2）',
    code: `function onTick(state, memory, utils) {
  const { me, enemies, bullets, map } = state;
  const rules = state.rules || {};
  const tps = rules.tps || 60;
  const debugDraw = [];

  const threat = utils.threatAt(me, bullets, map, {
    horizonTicks: 34,
    radius: (me.radius || 13) + 4,
    selfId: me.id,
    tps,
  });
  if (threat) {
    return utils.moveTowardAngle(me, utils.bestEvadeAngle(me, bullets, map), { debugDraw });
  }

  const foe = utils.nearest(me, enemies);
  if (!foe) return { throttle: 0, turn: 0.3, shoot: false, debugDraw };

  const bulletSpeed =
    me.specialWeapon === 'LASER'
      ? (rules.bulletSpeed || 235) * (rules.laserSpeedMultiplier || 2.1)
      : (rules.bulletSpeed || 235);

  let shot = utils.leadShot(me, foe, map, {
    bulletSpeed,
    tps,
    maxBounces: 1,
    avoidSelfHit: true,
    maxInterceptTicks: 150,
  });
  if (!shot && utils.budgetLeft() > 1.5) {
    shot = utils.findBounceShot(me, enemies, map, { maxBounces: 2, avoidSelfHit: true });
  }

  if (shot) {
    const end = shot.aimPoint || (shot.path && shot.path[shot.path.length - 1]);
    if (end) {
      debugDraw.push({ type: 'circle', x: end.x, y: end.y, r: 12, color: '#38bdf8' });
    }
    const wallOk = utils.wallDistance(me, shot.angle, map, 40) > 24 || shot.bounces === 0;
    const ok = wallOk && Math.abs(utils.angleDiff(me.angle, shot.angle)) < 0.085;
    if (me.fireCooldown === 0 && me.ammo > 0) {
      return utils.turnToward(me, shot.angle, { shoot: ok, debugDraw });
    }
  }

  const path = utils.findPath(me, foe, map);
  const wp = path.length > 0 ? path[0] : foe;
  return utils.driveTowardPoint(me, wp, { debugDraw });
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
  // state: { tick, timeRemaining, aliveCount, rules, suddenDeathRect, recentEvents, me, enemies, allies, bullets, powerups, mines, map }
  // memory: 本局持久 JSON 对象（上限 64KB），可存放巡逻目标、防卡墙状态机等数据
  // 返回值: { throttle: -1..1, turn: -1..1, shoot: boolean, taunt?: string, debugDraw?: [] }
  const foe = utils.nearest(state.me, state.enemies);
  if (!foe) {
    return { throttle: 0, turn: 0.3, shoot: false };
  }
  const path = utils.findPath(state.me, foe, state.map);
  const wp = path.length > 0 ? path[0] : foe;
  return utils.driveTowardPoint(state.me, wp, {
    shoot: utils.hasLineOfSight(state.me, foe, state.map) &&
      Math.abs(utils.angleDiff(state.me.angle, Math.atan2(foe.y - state.me.y, foe.x - state.me.x))) < 0.15,
  });
}`,
  },
];

const V2_REFERENCE_STRATEGY_CODE = `function onTick(state, memory, utils) {
  const { me, enemies, bullets, powerups, mines, map, suddenDeathRect } = state;
  if (!me || !me.alive) {
    return { throttle: 0, turn: 0, shoot: false };
  }

  const rules = state.rules || {};
  const tps = rules.tps || 60;
  const tankRadius = rules.tankRadius || me.radius || 13;
  const baseSpeed = rules.bulletSpeed || 235;
  const laserMult = rules.laserSpeedMultiplier || 2.1;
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

  function mineHazardPenalty(px, py) {
    let penalty = 0;
    for (let i = 0; i < mines.length; i++) {
      const m = mines[i];
      if (!m.armed && m.ownerId === me.id) continue;
      const d = Math.hypot(px - m.x, py - m.y);
      const safeD = (m.radius || 26) + tankRadius + 16;
      if (d < safeD) {
        penalty += (safeD - d) * 14;
      }
    }
    return penalty;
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

  // 2. High-priority threat evasion via threatAt + candidate position verification.
  const immediateThreat = utils.threatAt(me, bullets, map, {
    horizonTicks: 40,
    radius: tankRadius + 5,
    selfId: me.id,
    tps,
  });
  const nearbyMinePenalty = mineHazardPenalty(me.x, me.y);

  if (immediateThreat || nearbyMinePenalty > 0) {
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
      score -= mineHazardPenalty(nx, ny);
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
    let evadeShoot = false;
    if (me.ammo > 0 && me.fireCooldown === 0 && enemies.length > 0 && utils.wallDistance(me, me.angle, map, 40) > 26) {
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (!e || e.alive === false) continue;
        const aim = Math.atan2(e.y - me.y, e.x - me.x);
        if (Math.abs(utils.angleDiff(me.angle, aim)) < 0.1 && utils.hasLineOfSight(me, e, map)) {
          evadeShoot = true;
          break;
        }
      }
    }
    return finish(utils.moveTowardAngle(me, bestAng, { shoot: evadeShoot, debugDraw }));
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

  // 4. Offensive ballistics: instant 4-bounce LASER, HOMING, leadShot (0 & 1 bounce) + findBounceShot.
  const isLaser = me.specialWeapon === 'LASER';
  const isScatter = me.specialWeapon === 'SCATTER';
  const isHoming = me.specialWeapon === 'HOMING';
  const shotSpeed = isLaser ? baseSpeed * laserMult : isHoming ? baseSpeed * 0.88 : baseSpeed;
  const bounceCap = isLaser ? (rules.laserBounces || 4) : Math.min(2, maxRuleBounces);

  let chosenShot = null;
  let chosenEnemy = rankedEnemies.length > 0 ? rankedEnemies[0].enemy : null;

  if ((me.ammo > 0 || isLaser) && me.fireCooldown === 0 && rankedEnemies.length > 0) {
    if (isLaser) {
      // Instant 4-bounce refracting beam: prefer direct LOS or up to 3-bounce safe beam.
      for (let i = 0; i < Math.min(3, rankedEnemies.length); i++) {
        const e = rankedEnemies[i].enemy;
        if (utils.hasLineOfSight(me, e, map)) {
          chosenShot = {
            angle: Math.atan2(e.y - me.y, e.x - me.x),
            bounces: 0,
            path: [{ x: me.x, y: me.y }, { x: e.x, y: e.y }],
            aimPoint: { x: e.x, y: e.y },
            interceptTicks: 1,
          };
          chosenEnemy = e;
          break;
        }
      }
      if (!chosenShot && utils.budgetLeft() > 1.8) {
        const bs = utils.findBounceShot(me, enemies, map, {
          maxBounces: Math.min(3, bounceCap),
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
        maxBounces: rules.laserBounces || 4,
        maxDist: Math.max(1600, (map.width + map.height) * 1.45),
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

  if (chosenShot && isShotSafe(chosenShot)) {
    const aimDiff = Math.abs(utils.angleDiff(me.angle, chosenShot.angle));
    const tol = chosenShot.bounces === 0 ? (isScatter ? 0.13 : 0.09) : 0.065;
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
          color: '#38bdf8',
        });
      }
    }
    if (!conserveLastShell && aimDiff < tol) {
      return finish(utils.turnToward(me, chosenShot.angle, { shoot: true, debugDraw }));
    }
    if (chosenShot.bounces === 0 || (aimDiff < 0.72 && targetDist < 300)) {
      return finish(utils.turnToward(me, chosenShot.angle, { shoot: false, debugDraw }));
    }
  }

  // 5. Macro navigation: unstuck -> sudden death -> high-value crates -> flanking enemy.
  if (memory.unstuckTicks > 0) {
    memory.unstuckTicks -= 1;
    return finish(utils.moveTowardAngle(me, memory.unstuckAngle, { debugDraw }));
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
      else if (p.kind === 'OVERDRIVE') bonus = 2.9;
      else if (p.kind === 'HOMING' && !me.specialWeapon) bonus = 2.5;
      else if (p.kind === 'EMP') bonus = 2.4;
      else if (p.kind === 'SCATTER' && !me.specialWeapon) bonus = 2.2;
      else if (p.kind === 'MINE') bonus = 0.8;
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
    if (dEnemy < 115 && utils.hasLineOfSight(me, chosenEnemy, map)) {
      const strafeAng = Math.atan2(me.y - chosenEnemy.y, me.x - chosenEnemy.x);
      return finish(utils.moveTowardAngle(me, strafeAng, { debugDraw }));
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
    debugDraw.push({ type: 'line', x1: me.x, y1: me.y, x2: wp.x, y2: wp.y, color: '#34d399' });
    if (nextDangerous || mineHazardPenalty(stepCheck.x, stepCheck.y) > 0) {
      return finish(utils.turnToward(me, wpAng, { shoot: false, debugDraw }));
    }
    return finish(utils.driveTowardPoint(me, wp, { debugDraw }));
  }

  return finish({ throttle: 0, turn: 0.35, shoot: false, debugDraw });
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
      : 5;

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
    '  // 返回 { throttle, turn, shoot, taunt?, debugDraw? }',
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
    '【四、内置几何与战术工具 utils（全部 25 个公开成员）】',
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
