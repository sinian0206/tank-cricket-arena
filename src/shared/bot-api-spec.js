/**
 * @fileoverview Single source of truth for Tank Cricket Arena Bot API v2 documentation,
 * schema metadata, pitfalls, and tactical strategy tips.
 *
 * Consumed by `buildAiPromptText()` in `src/shared/builtin-bots.js` and dynamically rendered
 * into the Workbench API reference modal (`#api-dialog`).
 * Must remain 100% browser- and VM-safe (zero `node:*` imports).
 */

export const BOT_API_VERSION = 2;

/**
 * Every rule key returned by `buildPublicRules(cfg)` mapped to `{ unit, desc }`.
 */
export const RULES_DOC = Object.freeze({
  apiVersion: Object.freeze({
    unit: '–',
    desc: 'Bot API 版本号，当前固定为 2。',
  }),
  tps: Object.freeze({
    unit: 'tick/s',
    desc: '物理仿真步进频率（默认 60 tick/s）。',
  }),
  decisionIntervalTicks: Object.freeze({
    unit: 'tick',
    desc: '两次 onTick 决策调用之间相隔的仿真帧数（默认 2 tick，即约 30Hz 决策）。',
  }),
  tankRadius: Object.freeze({
    unit: 'px',
    desc: '坦克碰撞半径（默认 13px）。',
  }),
  tankSpeed: Object.freeze({
    unit: 'px/s',
    desc: '满油门前进（throttle = 1）时的线速度。',
  }),
  reverseSpeed: Object.freeze({
    unit: 'px/s',
    desc: '满油门倒车（throttle = -1）时的退行速度。',
  }),
  turnSpeed: Object.freeze({
    unit: 'rad/s',
    desc: '满转向（turn = ±1）时的车体角速度。',
  }),
  maxAmmo: Object.freeze({
    unit: 'rounds',
    desc: '单台坦克在场上同时允许存在的最大己方子弹数（命中或销毁立即退还）。',
  }),
  fireCooldownTicks: Object.freeze({
    unit: 'tick',
    desc: '两次开火之间的最小冷却帧数。',
  }),
  bulletSpeed: Object.freeze({
    unit: 'px/s',
    desc: '普通弹（NORMAL）与散弹（SCATTER）的飞行速率。',
  }),
  bulletRadius: Object.freeze({
    unit: 'px',
    desc: '子弹碰撞判定半径。',
  }),
  maxBounces: Object.freeze({
    unit: 'count',
    desc: '普通与散弹子弹在销毁前的最大墙壁反弹次数（HOMING 追踪弹上限为 min(3, maxBounces)，瞬时 LASER 激光束固定为 laserBounces = 4 跳）。',
  }),
  bulletLifetimeTicks: Object.freeze({
    unit: 'tick',
    desc: '子弹在场上的最长存活帧数，超时自动销毁并退还弹药。',
  }),
  selfHitGraceTicks: Object.freeze({
    unit: 'tick',
    desc: '己方子弹发射后的自伤免疫期（小于此帧数不击中自己，期满后反弹回来会自杀扣 1 分）。',
  }),
  laserSpeedMultiplier: Object.freeze({
    unit: '×',
    desc: '历史兼容激光弹速倍率常量（2.1 倍）；当前 LASER 已升级为瞬时 4 跳穿透折射激光束（见 laserBounces）。',
  }),
  laserBounces: Object.freeze({
    unit: 'count',
    desc: 'LASER 瞬时折射激光束的最大墙壁反射次数（固定 4 次，最多 5 段折线 / 6 个顶点，瞬时穿透命中路径上的敌方坦克与已武装地雷）。',
  }),
  scatterSpreadRad: Object.freeze({
    unit: 'rad',
    desc: 'SCATTER 三连散弹左右两侧弹丸相对中心角 ± 的扇形夹角（0.18 rad）。',
  }),
  mineArmTicks: Object.freeze({
    unit: 'tick',
    desc: '拾取 MINE 能量箱布雷后，地雷从埋设到进入武装激活态的延迟帧数（45 tick）。',
  }),
  mineTriggerRadius: Object.freeze({
    unit: 'px',
    desc: '已武装地雷的踩踏触发半径（26px；爆炸杀伤半径为 42px）。',
  }),
  mineVisibleRadius: Object.freeze({
    unit: 'px',
    desc: '敌方地雷对己方的最大可见距离（95px）；己方与同阵营友军地雷始终可见。',
  }),
  overdriveTicks: Object.freeze({
    unit: 'tick',
    desc: '拾取 OVERDRIVE 过载能量箱后获得的强化持续帧数（300 tick，60 TPS 下为 5 秒）。',
  }),
  overdriveSpeedMultiplier: Object.freeze({
    unit: '×',
    desc: 'OVERDRIVE 过载状态下的前进与倒车移速倍率（1.45 倍；同步提供 1.35 倍转向角速度与 0.6 倍开火冷却，最低 6 tick）。',
  }),
  empRadius: Object.freeze({
    unit: 'px',
    desc: '拾取 EMP 脉冲能量箱时立即触发的电磁冲击波半径（165px），清除范围内敌弹与敌雷并对敌方施加 45 tick 武器干扰冷却。',
  }),
  homingTurnRate: Object.freeze({
    unit: 'rad/s',
    desc: 'HOMING 追踪导弹每帧朝最近存活敌方坦克平滑转向的最大角速率（2.35 rad/s，弹速为 bulletSpeed * 0.88，碰撞半径 4.5px）。',
  }),
  warmupTicks: Object.freeze({
    unit: 'tick',
    desc: '开局热身保护帧数，期间不可移动与开火。',
  }),
  totalTicks: Object.freeze({
    unit: 'tick',
    desc: '单局常规总帧数（含 warmupTicks，不含淘汰后余波 aftermathTicks）。',
  }),
  suddenDeathStartTick: Object.freeze({
    unit: 'tick',
    desc: '缩圈电网开始收缩的帧号；若禁用缩圈则为 totalTicks + 1。',
  }),
  mazeScale: Object.freeze({
    unit: '–',
    desc: "迷宫尺寸档位：'compact' | 'standard' | 'spacious' | 'colossal'。",
  }),
});

/**
 * Exhaustive schema for `state` passed into `onTick(state, memory, utils)`.
 */
export const STATE_SCHEMA = Object.freeze([
  {
    path: 'state.tick',
    type: 'number',
    desc: '当前仿真帧号（自 0 递增，默认 60 tick = 1 秒）。',
    since: 1,
  },
  {
    path: 'state.timeRemaining',
    type: 'number',
    desc: '距离本局常规时间结束的剩余秒数。',
    since: 1,
  },
  {
    path: 'state.aliveCount',
    type: 'number',
    desc: '当前场上存活坦克总数（含自己）。',
    since: 2,
  },
  {
    path: 'state.rules',
    type: 'Readonly<Record<string, number | string>>',
    desc: '本局冻结的公开物理与赛制规则常量对象（对应 RULES_DOC 中的全部 28 个键）。',
    since: 2,
  },
  {
    path: 'state.suddenDeathRect',
    type: '{ active: boolean, x: number, y: number, width: number, height: number }',
    desc: '缩圈电网安全区矩形（每局最终安全区位置与尺寸均为随机偏移、四边非对称收缩，不会固定缩向地图正中）。当 active === true 且坦克中心超出 [x, x + width] × [y, y + height] 时触发 sudden_death 电击危害：若持有 shield 则消耗护盾并获得 30 tick 电击豁免缓冲，否则直接淘汰。',
    since: 1,
  },
  {
    path: 'state.recentEvents',
    type: 'Array<{ type: string, tick: number, [key: string]: unknown }>',
    desc: "自本坦克上次决策以来的公开事件切片（最多 16 条）：'kill' | 'self_kill' | 'shot_fired' | 'powerup_collected' | 'mine_armed'（仅己方地雷）| 'shield_break' | 'emp_pulse' | 'sudden_death'。",
    since: 2,
  },
  {
    path: 'state.me',
    type: 'object | null',
    desc: '己方坦克当前状态对象（若已淘汰或不存在则为 null）。',
    since: 1,
  },
  {
    path: 'state.me.id',
    type: 'string',
    desc: '己方坦克唯一标识符。',
    since: 1,
  },
  {
    path: 'state.me.name',
    type: 'string',
    desc: '己方坦克展示名称。',
    since: 1,
  },
  {
    path: 'state.me.x',
    type: 'number',
    desc: '己方坦克中心 X 坐标（px）。',
    since: 1,
  },
  {
    path: 'state.me.y',
    type: 'number',
    desc: '己方坦克中心 Y 坐标（px）。',
    since: 1,
  },
  {
    path: 'state.me.vx',
    type: 'number',
    desc: '己方坦克上一物理步 X 轴速度分量（px/s）。',
    since: 1,
  },
  {
    path: 'state.me.vy',
    type: 'number',
    desc: '己方坦克上一物理步 Y 轴速度分量（px/s）。',
    since: 1,
  },
  {
    path: 'state.me.angle',
    type: 'number',
    desc: '己方坦克当前朝向弧度 (-PI, PI]（炮管与车体同向）。',
    since: 1,
  },
  {
    path: 'state.me.radius',
    type: 'number',
    desc: '己方坦克碰撞半径（默认 13px）。',
    since: 1,
  },
  {
    path: 'state.me.alive',
    type: 'boolean',
    desc: '己方坦克是否存活。',
    since: 1,
  },
  {
    path: 'state.me.ammo',
    type: 'number',
    desc: '当前可用剩余弹药数（[0, maxAmmo]）。',
    since: 1,
  },
  {
    path: 'state.me.maxAmmo',
    type: 'number',
    desc: '场上允许同时存在的己方最大子弹数。',
    since: 1,
  },
  {
    path: 'state.me.fireCooldown',
    type: 'number',
    desc: '距离下次可开火的剩余冷却帧数（0 表示冷却完毕）。',
    since: 1,
  },
  {
    path: 'state.me.shield',
    type: 'boolean',
    desc: '是否持有一次性护盾（可抵挡 1 次子弹、地雷或缩圈电击）。',
    since: 1,
  },
  {
    path: 'state.me.specialWeapon',
    type: "'SCATTER' | 'LASER' | 'HOMING' | null",
    desc: "当前待发单次特殊武器：'SCATTER'（±0.18 rad 三连散弹）、'LASER'（瞬时 4 跳穿透折射激光束，开火不消耗常规弹药）或 'HOMING'（2.35 rad/s 自动追踪导弹，最多 3 跳）；注：'SHIELD'/'MINE'/'OVERDRIVE'/'EMP' 拾取后立即生效而非写入该字段。",
    since: 1,
  },
  {
    path: 'state.me.overdriveTicks',
    type: 'number',
    desc: '己方当前剩余 OVERDRIVE 过载强化帧数（> 0 时移速 ×1.45、转向 ×1.35、开火冷却 ×0.6 最低 6 tick）。',
    since: 2,
  },
  {
    path: 'state.me.team',
    type: "'red' | 'blue' | 'gold' | 'green' | 'purple' | 'orange' | null",
    desc: '己方在多阵营团战（team_clash，支持 2~6 阵营自由指派）中所属阵营标识；非团队赛模式恒为 null。',
    since: 2,
  },
  {
    path: 'state.me.color',
    type: 'string',
    desc: '己方车体主色 HEX。',
    since: 1,
  },
  {
    path: 'state.me.accentColor',
    type: 'string',
    desc: '己方车体点缀色 HEX。',
    since: 1,
  },
  {
    path: 'state.me.cell',
    type: '{ col: number, row: number }',
    desc: '己方坦克当前所处迷宫网格索引（已钳位到 [0, cols-1] × [0, rows-1]）。',
    since: 2,
  },
  {
    path: 'state.me.bulletsInFlight',
    type: 'number',
    desc: '当前场上属于己方的活跃飞行子弹数。',
    since: 2,
  },
  {
    path: 'state.enemies',
    type: 'Array<EnemyTank>',
    desc: '当前存活的敌方坦克数组（仅含存活对手；在 team_clash 团战模式下自动排除同阵营友军）。',
    since: 1,
  },
  {
    path: 'state.enemies[].id',
    type: 'string',
    desc: '敌方坦克唯一标识符。',
    since: 1,
  },
  {
    path: 'state.enemies[].name',
    type: 'string',
    desc: '敌方坦克名称。',
    since: 1,
  },
  {
    path: 'state.enemies[].x',
    type: 'number',
    desc: '敌方坦克中心 X 坐标（px）。',
    since: 1,
  },
  {
    path: 'state.enemies[].y',
    type: 'number',
    desc: '敌方坦克中心 Y 坐标（px）。',
    since: 1,
  },
  {
    path: 'state.enemies[].vx',
    type: 'number',
    desc: '敌方坦克 X 轴速度（px/s）。',
    since: 1,
  },
  {
    path: 'state.enemies[].vy',
    type: 'number',
    desc: '敌方坦克 Y 轴速度（px/s）。',
    since: 1,
  },
  {
    path: 'state.enemies[].angle',
    type: 'number',
    desc: '敌方坦克朝向弧度 (-PI, PI]。',
    since: 1,
  },
  {
    path: 'state.enemies[].radius',
    type: 'number',
    desc: '敌方坦克碰撞半径。',
    since: 1,
  },
  {
    path: 'state.enemies[].alive',
    type: 'boolean',
    desc: '敌方坦克存活标志（列表内恒为 true）。',
    since: 1,
  },
  {
    path: 'state.enemies[].shield',
    type: 'boolean',
    desc: '敌方坦克是否持有护盾。',
    since: 1,
  },
  {
    path: 'state.enemies[].specialWeapon',
    type: "'SCATTER' | 'LASER' | 'HOMING' | null",
    desc: '敌方坦克当前持有的待发特殊武器类型。',
    since: 1,
  },
  {
    path: 'state.enemies[].overdriveTicks',
    type: 'number',
    desc: '敌方坦克剩余 OVERDRIVE 过载强化帧数（0 表示未过载）。',
    since: 2,
  },
  {
    path: 'state.enemies[].team',
    type: "'red' | 'blue' | 'gold' | 'green' | 'purple' | 'orange' | null",
    desc: '敌方坦克在多阵营团战中的阵营标识（最多 6 阵营，严禁硬编码只判断 red/blue）；非团队赛恒为 null。',
    since: 2,
  },
  {
    path: 'state.enemies[].color',
    type: 'string',
    desc: '敌方车体主色 HEX。',
    since: 1,
  },
  {
    path: 'state.enemies[].cell',
    type: '{ col: number, row: number }',
    desc: '敌方坦克当前所在迷宫网格索引 { col, row }。',
    since: 2,
  },
  {
    path: 'state.enemies[].bulletsInFlight',
    type: 'number',
    desc: '该敌方当前在场的飞行子弹数量。',
    since: 2,
  },
  {
    path: 'state.allies',
    type: 'Array<EnemyTank>',
    desc: '当前存活的同阵营友军坦克列表（不含自己，字段结构与 enemies[] 一致；非 team_clash 模式下恒为空数组 []，己方武器不会误伤同队友军）。',
    since: 2,
  },
  {
    path: 'state.bullets',
    type: 'Array<Bullet>',
    desc: '场上全部飞行中的子弹列表。',
    since: 1,
  },
  {
    path: 'state.bullets[].id',
    type: 'string',
    desc: '子弹唯一 ID。',
    since: 1,
  },
  {
    path: 'state.bullets[].ownerId',
    type: 'string',
    desc: '发射该子弹的坦克 ID。',
    since: 1,
  },
  {
    path: 'state.bullets[].x',
    type: 'number',
    desc: '子弹当前 X 坐标（px）。',
    since: 1,
  },
  {
    path: 'state.bullets[].y',
    type: 'number',
    desc: '子弹当前 Y 坐标（px）。',
    since: 1,
  },
  {
    path: 'state.bullets[].vx',
    type: 'number',
    desc: '子弹 X 轴速度（px/s）。',
    since: 1,
  },
  {
    path: 'state.bullets[].vy',
    type: 'number',
    desc: '子弹 Y 轴速度（px/s）。',
    since: 1,
  },
  {
    path: 'state.bullets[].angle',
    type: 'number',
    desc: '子弹飞行方向弧度。',
    since: 1,
  },
  {
    path: 'state.bullets[].speed',
    type: 'number',
    desc: '子弹飞行速率（px/s）。',
    since: 1,
  },
  {
    path: 'state.bullets[].radius',
    type: 'number',
    desc: '子弹碰撞半径（默认 3.5px）。',
    since: 1,
  },
  {
    path: 'state.bullets[].bounces',
    type: 'number',
    desc: '该子弹已反弹次数。',
    since: 1,
  },
  {
    path: 'state.bullets[].maxBounces',
    type: 'number',
    desc: '该子弹允许的最大反弹次数。',
    since: 1,
  },
  {
    path: 'state.bullets[].ageTicks',
    type: 'number',
    desc: '该子弹已发射存活的帧数。',
    since: 1,
  },
  {
    path: 'state.bullets[].lifeRemainingTicks',
    type: 'number',
    desc: '距离超时销毁的剩余帧数。',
    since: 1,
  },
  {
    path: 'state.bullets[].kind',
    type: "'NORMAL' | 'SCATTER' | 'HOMING'",
    desc: "飞行弹丸弹种类型（注：LASER 为瞬时 4 跳光束，不在 bullets 队列驻留；HOMING 导弹会自动追踪最近敌方）。",
    since: 1,
  },
  {
    path: 'state.bullets[].isMine',
    type: 'boolean',
    desc: '是否为己方发射的子弹（ownerId === me.id）。',
    since: 2,
  },
  {
    path: 'state.bullets[].canHitOwner',
    type: 'boolean',
    desc: '是否已过自伤免疫期（ageTicks >= selfHitGraceTicks），为 true 时己方子弹反弹回来会击杀自己。',
    since: 2,
  },
  {
    path: 'state.powerups',
    type: "Array<{ id: string, kind: 'SHIELD' | 'SCATTER' | 'LASER' | 'MINE' | 'OVERDRIVE' | 'HOMING' | 'EMP', x: number, y: number }>",
    desc: '场上待拾取的 7 种能量箱列表（接触半径 tank.radius + 14px 即触发拾取）。',
    since: 1,
  },
  {
    path: 'state.mines',
    type: 'Array<{ id: string, ownerId: string, x: number, y: number, armed: boolean, radius: number }>',
    desc: '可见地雷列表。己方地雷始终可见；敌方地雷仅在距自己 <= mineVisibleRadius（95px）内才可见。radius 为触发半径（26px），爆炸杀伤半径为 42px。',
    since: 1,
  },
  {
    path: 'state.map',
    type: 'ArenaMap',
    desc: '本局静态只读迷宫几何与邻接图（单局内跨 tick 冻结复用）。',
    since: 1,
  },
  {
    path: 'state.map.cols',
    type: 'number',
    desc: '迷宫列数（水平格数）。',
    since: 1,
  },
  {
    path: 'state.map.rows',
    type: 'number',
    desc: '迷宫行数（垂直格数）。',
    since: 1,
  },
  {
    path: 'state.map.cellSize',
    type: 'number',
    desc: '单个方形网格边长（px，>= 60px）。',
    since: 1,
  },
  {
    path: 'state.map.width',
    type: 'number',
    desc: '战场总宽度（cols * cellSize，px）。',
    since: 1,
  },
  {
    path: 'state.map.height',
    type: 'number',
    desc: '战场总高度（rows * cellSize，px）。',
    since: 1,
  },
  {
    path: 'state.map.tps',
    type: 'number',
    desc: '地图附带的仿真 tick/s 速率（与 rules.tps 一致）。',
    since: 1,
  },
  {
    path: 'state.map.walls',
    type: 'Array<{ id: string, x1: number, y1: number, x2: number, y2: number, boundary: boolean }>',
    desc: '所有外围边界墙与内部障碍墙线段集合，每条包含端点 (x1, y1)-(x2, y2)、id 与 boundary 标志。',
    since: 1,
  },
  {
    path: 'state.map.openNeighbors',
    type: 'Array<Array<Array<{ r: number, c: number }>>>',
    desc: '三维邻接表：openNeighbors[r][c] 为第 r 行第 c 列格子所有无墙阻隔、可直接连通的相邻格坐标 { r, c } 数组（注意键名为 r/c，而非 cellOf 返回的 col/row）。',
    since: 1,
  },
].map((entry) => Object.freeze(entry)));

/**
 * Exhaustive specification of all 25 enumerable members on `createArenaUtils()`
 * (14 v1 + 11 v2, excluding non-enumerable `__beginTick`).
 */
export const UTILS_SPEC = Object.freeze([
  {
    name: 'normalizeAngle',
    signature: 'utils.normalizeAngle(angle)',
    returns: 'number',
    desc: '将任意弧度归一化到 (-PI, PI] 区间。',
    since: 1,
  },
  {
    name: 'angleDiff',
    signature: 'utils.angleDiff(fromAngle, toAngle)',
    returns: 'number',
    desc: '计算从 fromAngle 转到 toAngle 的最短有符号角差 (-PI, PI]（正值顺时针）。',
    since: 1,
  },
  {
    name: 'distance',
    signature: 'utils.distance(a, b)',
    returns: 'number',
    desc: '计算两点 { x, y } 间的欧氏直线距离（输入无效时返回 Infinity）。',
    since: 1,
  },
  {
    name: 'nearest',
    signature: 'utils.nearest(origin, list)',
    returns: 'object | null',
    desc: '从候选数组中找出距离 origin 最近且 alive !== false 的对象，无有效项返回 null。',
    since: 1,
  },
  {
    name: 'hasLineOfSight',
    signature: 'utils.hasLineOfSight(a, b, map)',
    returns: 'boolean',
    desc: '判定两点之间是否存在无墙体遮挡的直视线。',
    since: 1,
  },
  {
    name: 'traceRayBounces',
    signature: 'utils.traceRayBounces(origin, angle, map, { maxBounces = 3, maxDist = 1200 }?)',
    returns: '{ segments: Array<{ x1, y1, x2, y2 }>, points: Array<{ x, y }> }',
    desc: '沿给定角度发射几何射线并按镜面反射追踪最多 maxBounces 次墙壁反弹路径。',
    since: 1,
  },
  {
    name: 'findBounceShot',
    signature: 'utils.findBounceShot(me, enemies, map, { maxBounces = 2, avoidSelfHit = true, maxDist? }?)',
    returns: '{ angle, targetId, bounces, path: Array<{ x, y }> } | null',
    desc: '在给定最大反弹次数内搜索能命中敌方且优先避免己方反弹自伤（avoidSelfHit: true）的最优弹道。',
    since: 1,
  },
  {
    name: 'predictIncomingBullet',
    signature: 'utils.predictIncomingBullet(me, bullets, map, horizonTicks = 35)',
    returns: '{ bulletId, hitTick, hitX, hitY, incomingAngle } | null',
    desc: '预测未来 horizonTicks 帧内最早可能命中静止 me 位置的来袭子弹与碰撞点（自动跳过尚未过自伤免疫期的己方子弹）。',
    since: 1,
  },
  {
    name: 'bestEvadeAngle',
    signature: 'utils.bestEvadeAngle(me, bullets, map)',
    returns: 'number',
    desc: '综合各候选方向墙距、来弹垂直切线与转向代价，返回最佳闪避移动角（弧度）。',
    since: 1,
  },
  {
    name: 'findMazeNextStep',
    signature: 'utils.findMazeNextStep(fromPos, toPos, map)',
    returns: '{ x, y }',
    desc: '基于 BFS 迷宫寻路返回从 fromPos 前往 toPos 的下一跳网格中心坐标；同格或不可达时返回目标坐标。',
    since: 1,
  },
  {
    name: 'turnToward',
    signature: 'utils.turnToward(me, targetAngle, extra?)',
    returns: '{ throttle: 0, turn, shoot: false, ...extra }',
    desc: '生成原地旋转对齐目标角度的动作对象，可通过 extra 传入 { shoot, taunt, debugDraw }。',
    since: 1,
  },
  {
    name: 'driveTowardPoint',
    signature: 'utils.driveTowardPoint(me, point, extra?)',
    returns: '{ throttle, turn, shoot: false, ...extra }',
    desc: '生成正向转向并驶向目标坐标 { x, y } 的动作对象（偏差大时降油门先转向，距目标 < 6px 时停止）。',
    since: 1,
  },
  {
    name: 'moveTowardAngle',
    signature: 'utils.moveTowardAngle(me, targetAngle, extra?)',
    returns: '{ throttle, turn, shoot: false, ...extra }',
    desc: '智能正/倒车机动动作：若背向角更接近 targetAngle，则自动全速倒车以加速脱离威胁。',
    since: 1,
  },
  {
    name: 'random',
    signature: 'utils.random()',
    returns: 'number',
    desc: '返回 [0, 1) 区间内的确定性伪随机数（与每局仿真种子绑定）。',
    since: 1,
  },
  {
    name: 'API_VERSION',
    signature: 'utils.API_VERSION',
    returns: '2',
    desc: '只读版本号常量，表示当前工具箱提供 Bot API v2 原语集合。',
    since: 2,
  },
  {
    name: 'cellOf',
    signature: 'utils.cellOf(pos, map)',
    returns: '{ col: number, row: number }',
    desc: '将像素坐标 { x, y } 换算并钳位为迷宫格索引 { col, row }。',
    since: 2,
  },
  {
    name: 'cellCenter',
    signature: 'utils.cellCenter(col, row, map)',
    returns: '{ x: number, y: number }',
    desc: '返回迷宫格 (col, row) 中心的像素坐标 { x, y }。',
    since: 2,
  },
  {
    name: 'wallDistance',
    signature: 'utils.wallDistance(pos, angle, map, maxDist = map.width + map.height)',
    returns: 'number',
    desc: '沿给定角度做单次射线求交，返回从 pos 出发到最近墙体的距离（无碰撞时返回 maxDist）。',
    since: 2,
  },
  {
    name: 'simulateBullet',
    signature: 'utils.simulateBullet(origin, angle, map, { speed, maxBounces, lifetimeTicks, horizonTicks = 120, tps = 60 })',
    returns: '{ points: Array<{ x, y, tick }>, segments: Array<{ x1, y1, x2, y2, tickStart, tickEnd }>, endTick: number }',
    desc: '按物理弹速与 tick 时序推演子弹折射轨迹，返回带精确 tick 时间戳的折线点与分段，用于核验提前量与防自伤。',
    since: 2,
  },
  {
    name: 'leadShot',
    signature: 'utils.leadShot(me, target, map, { bulletSpeed, tps = 60, maxBounces = 0, avoidSelfHit = true, maxInterceptTicks = 240 })',
    returns: '{ angle, interceptTicks, aimPoint: { x, y }, bounces, path: Array<{ x, y }> } | null',
    desc: '结合目标实时速度 (vx, vy) 与墙体碰撞边界迭代求解直射或折射拦截弹道，返回最优瞄准角、预计命中帧与预测拦截点。',
    since: 2,
  },
  {
    name: 'threatAt',
    signature: 'utils.threatAt(pos, bullets, map, { horizonTicks = 40, radius = 13, selfId = null, tps = 60 }?)',
    returns: '{ bulletId, hitTick, incomingAngle } | null',
    desc: '查询任意给定候选坐标 pos 在未来 horizonTicks 内是否会遭到子弹（含墙体反弹与过免疫期的己方弹）命中。',
    since: 2,
  },
  {
    name: 'mazeDistanceField',
    signature: 'utils.mazeDistanceField(from, map)',
    returns: '{ from: { col, row }, cols, rows, dist: Int32Array, at(col, row) => number }',
    desc: '计算从起点格出发的全图 BFS 最短步数距离场（不可达格为 -1，单地图带 >= 64 容量 LRU 缓存，O(1) 查询任意格子步数）。',
    since: 2,
  },
  {
    name: 'findPath',
    signature: 'utils.findPath(from, to, map)',
    returns: 'Array<{ x: number, y: number }>',
    desc: '返回从 from 所在格到 to 所在格的完整迷宫路径中心点序列（下一格起至终点格；同格或不可达返回 []）。',
    since: 2,
  },
  {
    name: 'pathDistance',
    signature: 'utils.pathDistance(from, to, map)',
    returns: 'number',
    desc: '返回两点之间按迷宫通路计算的最短网格步数（同格返回 0，不可达返回 Infinity）。',
    since: 2,
  },
  {
    name: 'budgetLeft',
    signature: 'utils.budgetLeft()',
    returns: 'number',
    desc: '返回当前 onTick 决策周期内剩余可用毫秒预算；若宿主机未标记起点则安全返回 Infinity。',
    since: 2,
  },
].map((entry) => Object.freeze(entry)));

/**
 * Return object contract for `onTick(state, memory, utils)`.
 */
export const ACTION_SCHEMA = Object.freeze([
  {
    field: 'throttle',
    type: 'number',
    range: '[-1, 1]',
    defaultVal: 0,
    desc: '前后油门输入：正数按 rules.tankSpeed 前进，负数按 rules.reverseSpeed 倒车。',
  },
  {
    field: 'turn',
    type: 'number',
    range: '[-1, 1]',
    defaultVal: 0,
    desc: '转向角速度输入：按 rules.turnSpeed 旋转车体与炮管。',
  },
  {
    field: 'shoot',
    type: 'boolean',
    range: 'true | false',
    defaultVal: false,
    desc: "是否尝试发射（常规弹/SCATTER/HOMING 需满足 me.ammo > 0 且 me.fireCooldown === 0；持有瞬时 LASER 时只需 me.fireCooldown === 0 且不消耗 ammo）。",
  },
  {
    field: 'taunt',
    type: 'string',
    range: '可选，0..14 字符',
    defaultVal: "''",
    desc: '战场弹幕气泡文本（触发冷却 120 tick，换行/制表符会被清洗为空格）。',
  },
  {
    field: 'debugDraw',
    type: 'Array<LinePrimitive | CirclePrimitive>',
    range: '可选，最多 6 个图元',
    defaultVal: '[]',
    desc: "脑回路透视图元：{ type: 'line', x1, y1, x2, y2, color? } 或 { type: 'circle', x, y, r, color? }（r 钳位至 1..600）。",
  },
].map((entry) => Object.freeze(entry)));

/**
 * Common engineering pitfalls that cause self-kills, overheats, or wall-stuck loops.
 */
export const PITFALLS = Object.freeze([
  {
    id: 'bounce_self_kill',
    title: '忽略 selfHitGraceTicks 导致反弹自杀',
    desc: '己方子弹仅在发射前 selfHitGraceTicks（默认 8 tick）内对自己免疫；超过后一旦经墙体折返命中自己会立刻自杀并扣 1 分。务必保持 avoidSelfHit: true，并用 threatAt / simulateBullet 检视 bullets[i].canHitOwner === true 的己方危险子弹。',
  },
  {
    id: 'close_wall_fire',
    title: '贴墙盲射造成瞬间回弹自伤或废弹',
    desc: '炮口紧贴墙体垂直或大角度面向墙面（wallDistance(me, me.angle, map) < 28）开火，弹丸会在极短时间内反复折返，极易在免疫期结束后反杀自己或白白占满 maxAmmo 槽位。',
  },
  {
    id: 'corner_stuck_steering',
    title: '拐角强直行卡墙（wallStuckTicks 飙升）',
    desc: '隔墙时直接对目标调用 driveTowardPoint 会死顶墙面原地摩擦。跨网格应先用 findPath / findMazeNextStep 沿走廊中心点引导，并用 wallDistance 检测车体前向与侧向余量微调转向。',
  },
  {
    id: 'tick_budget_overrun',
    title: '超出单帧 5ms 预算触发过热熔断',
    desc: '主机每帧预算默认 5ms，连续超时 10 次会被判定 overheated 并永久停摆本局！禁止在每帧做多层嵌套或高密度射线暴力扫描；在耗时折射/路径分支前务必检查 utils.budgetLeft() > 1.2。',
  },
  {
    id: 'special_weapon_ballistics',
    title: '7 类特殊道具与瞬时 4 跳激光自伤陷阱',
    desc: 'LASER 为瞬时 4 跳穿透折射激光束（laserBounces = 4，最多 5 段折线）：第 0 段跳过自己，但第 1~4 折射段若折返穿过自身会立刻自杀！开火前请用 traceRayBounces(..., { maxBounces: 4 }) 检查折返路径。SCATTER 一次射出 ±0.18 rad 三连散弹，贴墙慎用；HOMING 以 0.88× 弹速发射并按 2.35 rad/s 自动追踪最近敌方（最多 3 跳）；OVERDRIVE 持续 300 tick（移速 ×1.45、转向 ×1.35、冷却 ×0.6）；EMP 拾取瞬间清除 165px 内敌弹与敌雷并令敌方武器卡顿 45 tick。',
  },
  {
    id: 'sudden_death_zone',
    title: '硬编码跑向地图中心导致被随机偏心毒圈电击淘汰',
    desc: 'suddenDeathRect.active 开启后，安全区会向本局随机生成的偏心范围非对称收缩（可能在四角或侧翼，并非固定在地图正中）！严禁写死跑向 (map.width / 2, map.height / 2)，务必动态计算安全区实时中心 (suddenDeathRect.x + suddenDeathRect.width * 0.5, suddenDeathRect.y + suddenDeathRect.height * 0.5) 并提前沿 findPath 进圈；越界无盾立即淘汰，有盾消耗护盾获 30 tick 豁免。',
  },
].map((entry) => Object.freeze(entry)));

/**
 * Recommended v2 tactical guidelines for AI-generated bots.
 */
export const STRATEGY_TIPS = Object.freeze([
  {
    id: 'threat_eval_and_safe_evade',
    title: '基于 threatAt 的精确闪避与落点复核',
    desc: '先用 utils.threatAt(me, bullets, map, { horizonTicks: 38, radius: me.radius + 4, selfId: me.id, tps: rules.tps }) 检测即刻威胁（涵盖反弹弹与可伤己子弹），再对多个候选方位微步终点调用 threatAt 复核，选出既不撞墙、不踩雷又能脱离弹线的路径。',
  },
  {
    id: 'lead_plus_bounce_combo',
    title: 'leadShot 动态提前量 + findBounceShot 墙角冷枪',
    desc: '存在直视线或浅折角时优先用 utils.leadShot 预判移动敌人提前量；目标躲在遮挡后方且预算充裕（budgetLeft() > 1.6）时，使用 findBounceShot({ maxBounces: Math.min(2, rules.maxBounces), avoidSelfHit: true }) 捕捉盲区折射击杀，并用 simulateBullet 二次核验弹道。',
  },
  {
    id: 'distance_field_control',
    title: 'mazeDistanceField 全图估值与 7 类能量箱抢夺',
    desc: '每帧只需一次 utils.mazeDistanceField(me, map) 即可 O(1) 读取到每个敌人的真实迷宫步数、缩圈安全格中心以及 SHIELD / LASER / HOMING / OVERDRIVE / EMP / SCATTER / MINE 能量箱距离。持有 LASER 时可直接用 traceRayBounces(..., { maxBounces: rules.laserBounces || 4 }) 搜索 0~4 跳瞬时穿墙秒杀线（并确认第 1~4 段不经过自身）；弹幕密集时优先冲刺拾取 EMP 瞬间清场并反手压制。',
  },
  {
    id: 'team_clash_coordination',
    title: '多阵营团战（team_clash，2~6 阵营）协同与混战决策',
    desc: '在 team_clash 中，state.me.team 可能为 red/blue/gold/green/purple/orange 之一，严禁硬编码只认红蓝；state.enemies 已自动排除同阵营友军，state.allies 提供存活友军坐标与姿态。己方子弹、4 跳激光、地雷与 EMP 均不会误伤友军；在 3~6 阵营大混战中，可结合 enemies[i].team 识别第三方互殴态势，优先集火孤立敌人或侧翼收割。',
  },
  {
    id: 'diverse_map_adaptation',
    title: '多地形战场自适应（开阔广场 / 对称堡垒 / 折光长廊）',
    desc: '战场地形不限于传统狭窄迷宫，还包含十字竞技场、对称堡垒、矩阵柱阵、折光长廊与开阔乱斗。切勿假设永远隔墙贴脸：在开阔视线区优先使用 leadShot 提前量并保持横向蛇皮机动防远程偷袭；在长廊与柱阵区重点利用 findBounceShot 与 4 跳 LASER 打盲角折杀。',
  },
  {
    id: 'ammo_and_budget_discipline',
    title: '弹药节制与算力自适应降级',
    desc: '保留至少 1 发应急近防弹（避免盲目远距离连射耗空 maxAmmo），开火前检查 wallDistance >= 26 且瞄准误差与弹速匹配；当 utils.budgetLeft() 偏低时自动跳过高跳数折射搜索。',
  },
].map((entry) => Object.freeze(entry)));
