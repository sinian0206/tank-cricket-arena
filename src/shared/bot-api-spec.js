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
  turretTurnSpeed: Object.freeze({
    unit: 'rad/s',
    desc: '独立炮塔满转速（turretTurn = ±1 或使用 aimAngle 自动追踪）时的世界角速度（默认 5.4 rad/s，OVERDRIVE 期间同步 ×1.35）。',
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
    desc: '普通与散弹子弹在销毁前的最大墙壁反弹次数（HOMING 追踪弹上限为 min(3, maxBounces)，BREACHER 破甲弹为 breacherBounces = 2 跳，蓄力 LASER 激光束固定为 laserBounces = 3 跳且无限射程）。',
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
    desc: '历史兼容激光弹速倍率常量（2.1 倍）；当前 LASER 为 3 跳无限射程蓄力锁定穿透折射激光束（见 laserBounces / laserChargeTicks / laserMaxRange）。',
  }),
  laserBounces: Object.freeze({
    unit: 'count',
    desc: 'LASER 折射激光束的最大墙壁反射次数（固定 3 次，最多 4 段折线 / 5 个顶点，无限射程，蓄力结束后瞬时穿透路径上的敌方坦克）。',
  }),
  laserChargeTicks: Object.freeze({
    unit: 'tick',
    desc: 'LASER 按下开火后的红外预警蓄力帧数（默认 10 tick ≈ 0.17s）；蓄力期间光路锁定、发射者定身硬直，预警线实时公布在 state.laserWarnings，若蓄力者被击杀或中 EMP/SHOCKWAVE 则激光直接打断取消。',
  }),
  laserCooldownTicks: Object.freeze({
    unit: 'tick',
    desc: 'LASER 主光束激发后的武器后摇冷却帧数（默认 30 tick = 0.50s；OVERDRIVE 过载期间缩减为 18 tick）。',
  }),
  laserMaxRange: Object.freeze({
    unit: 'px',
    desc: 'LASER 光程上限；当前固定为 null（无距离限制，始终完整走完 3 次墙壁折射 / 4 段折线）。',
  }),
  laserHitRadius: Object.freeze({
    unit: 'px',
    desc: 'LASER 主光束核心碰撞半径（默认 2.0px，命中坦克判定距离为 target.radius + laserHitRadius = 15px）。',
  }),
  scatterSpreadRad: Object.freeze({
    unit: 'rad',
    desc: 'SCATTER 三连散弹左右两侧弹丸相对中心角 ± 的扇形夹角（0.18 rad）。',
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
    desc: '持有 EMP 战术道具并触发 useItem: true 时释放的电磁冲击波半径（165px），清除范围内敌弹、打断敌方激光蓄力并对敌方施加 45 tick 武器干扰冷却；拾取后存入战术道具槽，10s（tacticalItemTicks）内可随时使用且不影响开火，超时自动失效。',
  }),
  homingTurnRate: Object.freeze({
    unit: 'rad/s',
    desc: 'HOMING 追踪导弹每帧朝最近存活敌方坦克平滑转向的最大角速率（2.35 rad/s，弹速为 bulletSpeed * 0.88，碰撞半径 4.5px）。',
  }),
  ammoBoostTicks: Object.freeze({
    unit: 'tick',
    desc: '拾取 AMMO_BOX 弹药箱后获得的急速装填强化持续帧数（300 tick = 5s，期间开火/激光冷却减半；同时瞬时填满全部弹药、清零冷却并在 600 tick / 10s 内使弹药上限 +2）。',
  }),
  ammoCapBoostTicks: Object.freeze({
    unit: 'tick',
    desc: '拾取 AMMO_BOX 弹药箱后获得的最大弹药扩容持续帧数（600 tick = 10s，期间最大弹药上限增加 ammoCapBonus 发，到期后恢复房间基础 maxAmmo）。',
  }),
  ammoCapBonus: Object.freeze({
    unit: 'rounds',
    desc: 'AMMO_BOX 弹药箱 10s 扩容期间额外增加的最大弹药上限数量（+2 发，拾取瞬间即按扩容后上限填满弹药）。',
  }),
  tacticalItemTicks: Object.freeze({
    unit: 'tick',
    desc: '拾取 EMP 或 SHOCKWAVE 存入独立战术道具槽后的有效持有帧数（600 tick = 10s）；期间返回 useItem: true 可随时释放且不影响正常开火，超时未使用则自动失效清空。',
  }),
  cloakTicks: Object.freeze({
    unit: 'tick',
    desc: '拾取 CLOAK 光学迷彩箱后的隐身持续帧数（270 tick = 4.5s；开火会立即解除隐身）。',
  }),
  cloakRevealRadius: Object.freeze({
    unit: 'px',
    desc: '敌方坦克处于 CLOAK 隐身状态时的反隐身显形距离阈值（115px）；超出此距离不会出现在敌方的 state.enemies 与 HOMING 自动锁敌中。',
  }),
  shockwaveRadius: Object.freeze({
    unit: 'px',
    desc: '持有 SHOCKWAVE 战术道具并触发 useItem: true 时释放的动能冲击半径（155px），弹反范围内敌方子弹（转为己方所有）、打断敌方激光蓄力并震退附近敌方坦克；拾取后存入战术道具槽，10s（tacticalItemTicks）内可随时使用且不影响开火，超时自动失效。',
  }),
  breacherSpeed: Object.freeze({
    unit: 'px/s',
    desc: 'BREACHER 破甲高爆弹的重型弹丸飞行速率（440 px/s，最多 2 跳，开火不消耗常规弹药）。',
  }),
  breacherBounces: Object.freeze({
    unit: 'count',
    desc: 'BREACHER 破甲高爆弹的最大墙壁反弹次数（固定 2 次，命中坦克或第 3 次撞墙时触发 46px 范围致命爆破）。',
  }),
  breacherBlastRadius: Object.freeze({
    unit: 'px',
    desc: 'BREACHER 破甲高爆弹爆炸时的致命冲击波范围半径（46px；可对范围内敌方坦克造成致命高爆伤害，护盾可抵挡）。',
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
    type: 'Readonly<Record<string, number | string | null>>',
    desc: '本局冻结的公开物理与赛制规则常量对象（对应 RULES_DOC 中的全部 40 个键，含独立炮塔转速 turretTurnSpeed、破甲弹跳数 breacherBounces、战术道具时长 tacticalItemTicks 与弹药扩容常量）。',
    since: 2,
  },
  {
    path: 'state.suddenDeathRect',
    type: '{ active: boolean, x: number, y: number, width: number, height: number }',
    desc: '两阶段绝杀缩圈电网安全区矩形（默认最后 24s 启动，锚定随机高连通迷宫格中心：前 75% 非对称线性收紧至约 1.05~1.35 格决斗区强制近战，最后 25% 线性闭合归零）。当 active === true 且坦克中心超出 [x, x + width] × [y, y + height] 时触发 sudden_death 电击危害：若持有 shield 则消耗护盾并获得 30 tick 电击豁免缓冲，否则直接淘汰。',
    since: 1,
  },
  {
    path: 'state.recentEvents',
    type: 'Array<{ type: string, tick: number, [key: string]: unknown }>',
    desc: "自本坦克上次决策以来的公开事件切片（最多 16 条）：'kill' | 'self_kill' | 'shot_fired' | 'laser_charge' | 'powerup_collected' | 'shield_break' | 'emp_pulse' | 'ammo_refill' | 'cloak_engage' | 'shockwave_pulse' | 'breacher_blast' | 'sudden_death'。",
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
    desc: '己方车体当前行进朝向弧度 (-PI, PI]（控制前进/倒车方向）。',
    since: 1,
  },
  {
    path: 'state.me.turretAngle',
    type: 'number',
    desc: '己方独立炮塔当前世界绝对朝向弧度 (-PI, PI]（所有实弹、散弹、破甲弹、追踪弹与 3 跳蓄力激光均沿此方向发射）。',
    since: 2,
  },
  {
    path: 'state.me.turretRelativeAngle',
    type: 'number',
    desc: '己方炮塔相对车体的有符号偏角 angleDiff(me.angle, me.turretAngle)，范围 (-PI, PI]。',
    since: 2,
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
    desc: '当前有效最大弹药上限（默认等于 rules.maxAmmo；拾取 AMMO_BOX 后的 10s 扩容期内为 rules.maxAmmo + 2）。',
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
    desc: '是否持有一次性护盾（可抵挡 1 次子弹、激光或缩圈电击）。',
    since: 1,
  },
  {
    path: 'state.me.specialWeapon',
    type: "'SCATTER' | 'LASER' | 'HOMING' | 'BREACHER' | null",
    desc: "当前待发单次特殊武器：'SCATTER'（±0.18 rad 三连散弹）、'LASER'（3 跳无限射程蓄力预警穿透折射激光束，10 tick 蓄力定身，不耗常规弹药）、'HOMING'（2.35 rad/s 自动追踪导弹，最多 3 跳）或 'BREACHER'（440 px/s 重型破甲高爆弹，最多 2 跳，不耗常规弹药，命中目标或第 3 次撞墙触发 46px 范围致命爆破，护盾可挡）；注：'EMP'/'SHOCKWAVE' 存入独立的 tacticalItem 槽位而不影响开火，'SHIELD'/'OVERDRIVE'/'AMMO_BOX'/'CLOAK' 拾取后立即生效。",
    since: 1,
  },
  {
    path: 'state.me.laserChargeTicks',
    type: 'number',
    desc: '己方当前激光蓄力剩余帧数（> 0 表示正在定身蓄力并锁定红外预警线，0 表示未处于蓄力态）。',
    since: 2,
  },
  {
    path: 'state.me.overdriveTicks',
    type: 'number',
    desc: '己方当前剩余 OVERDRIVE 过载强化帧数（> 0 时移速 ×1.45、转向 ×1.35、开火冷却 ×0.6 最低 6 tick）。',
    since: 2,
  },
  {
    path: 'state.me.cloakTicks',
    type: 'number',
    desc: '己方当前光学迷彩隐身剩余帧数（> 0 时超出 cloakRevealRadius=115px 的敌方无法在 state.enemies 看到你，开火立即破隐）。',
    since: 2,
  },
  {
    path: 'state.me.ammoBoostTicks',
    type: 'number',
    desc: '己方当前 AMMO_BOX 急速装填强化剩余帧数（> 0 时开火与激光冷却减半，最低 4 tick）。',
    since: 2,
  },
  {
    path: 'state.me.ammoCapBoostTicks',
    type: 'number',
    desc: '己方当前 AMMO_BOX 弹药上限 +2 扩容剩余帧数（最长 600 tick = 10s；到期后 me.maxAmmo 恢复基础上限并钳位备弹）。',
    since: 2,
  },
  {
    path: 'state.me.tacticalItem',
    type: "'EMP' | 'SHOCKWAVE' | null",
    desc: "己方当前持有的独立主动战术道具（'EMP' 或 'SHOCKWAVE'）；不占用 specialWeapon 槽位，返回 useItem: true 即可在当帧触发，完全不影响平时开火。",
    since: 2,
  },
  {
    path: 'state.me.tacticalItemTicks',
    type: 'number',
    desc: '己方当前持有战术道具的剩余有效帧数（最长 600 tick = 10s；超时未使用则自动失效清空）。',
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
    desc: '敌方车体行进朝向弧度 (-PI, PI]。',
    since: 1,
  },
  {
    path: 'state.enemies[].turretAngle',
    type: 'number',
    desc: '敌方独立炮塔世界朝向弧度 (-PI, PI]（可用于预判敌方瞄准线与即将开火方向）。',
    since: 2,
  },
  {
    path: 'state.enemies[].turretRelativeAngle',
    type: 'number',
    desc: '敌方炮塔相对其车体的有符号偏角 (-PI, PI]。',
    since: 2,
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
    type: "'SCATTER' | 'LASER' | 'HOMING' | 'BREACHER' | null",
    desc: '敌方坦克当前持有的待发特殊武器类型。',
    since: 1,
  },
  {
    path: 'state.enemies[].laserChargeTicks',
    type: 'number',
    desc: '该敌方当前激光蓄力剩余帧数（> 0 时对方处于定身硬直状态，是极佳的躲线反杀或 EMP 打断窗口）。',
    since: 2,
  },
  {
    path: 'state.enemies[].overdriveTicks',
    type: 'number',
    desc: '敌方坦克剩余 OVERDRIVE 过载强化帧数（0 表示未过载）。',
    since: 2,
  },
  {
    path: 'state.enemies[].cloakTicks',
    type: 'number',
    desc: '该敌方当前光学迷彩隐身剩余帧数（仅当对方距离 <= cloakRevealRadius=115px 时可见）。',
    since: 2,
  },
  {
    path: 'state.enemies[].ammoBoostTicks',
    type: 'number',
    desc: '该敌方当前 AMMO_BOX 急速装填强化剩余帧数。',
    since: 2,
  },
  {
    path: 'state.enemies[].ammoCapBoostTicks',
    type: 'number',
    desc: '该敌方当前 AMMO_BOX 弹药上限 +2 扩容剩余帧数。',
    since: 2,
  },
  {
    path: 'state.enemies[].tacticalItem',
    type: "'EMP' | 'SHOCKWAVE' | null",
    desc: "该敌方当前持有的待发战术道具（'EMP' 或 'SHOCKWAVE'）；贴近 165px/155px 内需警惕其随时弹反或电磁干扰。",
    since: 2,
  },
  {
    path: 'state.enemies[].tacticalItemTicks',
    type: 'number',
    desc: '该敌方当前持有战术道具的剩余有效帧数（0 表示未持有）。',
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
    type: "'NORMAL' | 'SCATTER' | 'HOMING' | 'BREACHER'",
    desc: "飞行弹丸弹种类型（注：LASER 蓄力预警在 state.laserWarnings；HOMING 自动追踪非隐身敌方；BREACHER 为 440px/s 重型破甲高爆弹，最多 2 跳，命中或第 3 次撞墙触发 46px 范围爆破伤害）。",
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
    type: "Array<{ id: string, kind: 'SHIELD' | 'SCATTER' | 'LASER' | 'OVERDRIVE' | 'HOMING' | 'EMP' | 'AMMO_BOX' | 'CLOAK' | 'SHOCKWAVE' | 'BREACHER', x: number, y: number }>",
    desc: '场上待拾取的 10 种战术能量箱列表（接触半径 tank.radius + 14px 即触发拾取）。',
    since: 1,
  },
  {
    path: 'state.laserWarnings',
    type: 'Array<{ id: string, ownerId: string, isMine: boolean, points: Array<{ x: number, y: number }>, bounces: number, ticksRemaining: number, totalChargeTicks: number }>',
    desc: '场上正在蓄力锁定的 3 跳无限射程激光红外预警列表。当 ticksRemaining 归零时主光束沿 points 折线瞬时击杀路径上目标（宽度 = 目标半径 + laserHitRadius）；请第一时间沿垂直于预警线段的方向横移或倒车脱离！',
    since: 2,
  },
  {
    path: 'state.laserWarnings[].id',
    type: 'string',
    desc: '激光预警唯一标识符。',
    since: 2,
  },
  {
    path: 'state.laserWarnings[].ownerId',
    type: 'string',
    desc: '正在蓄力发射该激光的坦克 ID。',
    since: 2,
  },
  {
    path: 'state.laserWarnings[].isMine',
    type: 'boolean',
    desc: '是否为己方正在蓄力的激光预警。',
    since: 2,
  },
  {
    path: 'state.laserWarnings[].points',
    type: 'Array<{ x: number, y: number }>',
    desc: '已锁定的激光折线顶点序列（固定 3 次反射 / 4 段折线 / 5 个顶点，无限射程贯穿全场）。',
    since: 2,
  },
  {
    path: 'state.laserWarnings[].bounces',
    type: 'number',
    desc: '该条锁定激光光路的实际墙壁折射次数（0..3）。',
    since: 2,
  },
  {
    path: 'state.laserWarnings[].ticksRemaining',
    type: 'number',
    desc: '距离主光束正式激发的剩余蓄力帧数（降为 0 时激发）。',
    since: 2,
  },
  {
    path: 'state.laserWarnings[].totalChargeTicks',
    type: 'number',
    desc: '本次激光蓄力的总预警帧数（默认 10 tick ≈ 0.17s）。',
    since: 2,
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
    desc: '所有外围边界墙与内部障碍墙线段集合（单局内只读不变）。',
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
    name: 'aimTurretToward',
    signature: 'utils.aimTurretToward(me, targetAngle, extra?)',
    returns: '{ throttle, turn, turretTurn, aimAngle, shoot, ...extra }',
    desc: '保持车体静止，独立将炮塔平滑旋转瞄准目标世界角 targetAngle（自动输出 turretTurn 与 aimAngle）。',
    since: 2,
  },
  {
    name: 'driveAndAim',
    signature: 'utils.driveAndAim(me, moveTarget, aimAngle, extra?)',
    returns: '{ throttle, turn, turretTurn?, aimAngle?, shoot, ...extra }',
    desc: '车炮分离核心动作合成器：moveTarget 可传路径点 { x, y } 或移动航向弧度（如闪避角），同时将独立炮塔锁定瞄准 aimAngle，轻松实现“边走位闪避、边锁敌开火”。',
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
    desc: '车体转向角速度输入：按 rules.turnSpeed 旋转车体；若未提供 turretTurn/aimAngle，炮塔自动随车体同步旋转以兼容旧脚本。',
  },
  {
    field: 'turretTurn',
    type: 'number | null',
    range: '可选，[-1, 1]',
    defaultVal: 'null（随车体）',
    desc: '独立炮塔角速度输入（陀螺仪世界角稳定）：传入数值（含 0）后炮塔脱离车体转向干扰，按 rules.turretTurnSpeed 独立旋转。',
  },
  {
    field: 'aimAngle',
    type: 'number | null',
    range: '可选，(-PI, PI] 弧度',
    defaultVal: 'null',
    desc: '独立炮塔目标世界瞄准角：物理引擎每帧自动按最大 rules.turretTurnSpeed 角速度将炮塔平滑转向该角度（优先级高于 turretTurn）。',
  },
  {
    field: 'shoot',
    type: 'boolean',
    range: 'true | false',
    defaultVal: false,
    desc: "是否尝试发射（常规弹/SCATTER/HOMING 需满足 me.ammo > 0 且 me.fireCooldown === 0；持有 LASER 或 BREACHER 时只需 me.fireCooldown === 0 且不消耗 ammo；处于激光蓄力期间不可开火；开火会立即解除 CLOAK 隐身）。",
  },
  {
    field: 'useItem',
    type: 'boolean',
    range: '可选，true | false',
    defaultVal: false,
    desc: "是否主动触发当前持有的战术道具（me.tacticalItem 为 'EMP' 或 'SHOCKWAVE' 时立即释放脉冲并清空槽位）；完全独立于 shoot 与 fireCooldown，不影响平时开火、特殊武器或激光蓄力。",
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
    desc: '炮口紧贴墙体垂直或大角度面向墙面（wallDistance(me, me.turretAngle, map) < 28）开火，弹丸会在极短时间内反复折返，极易在免疫期结束后反杀自己或白白占满 maxAmmo 槽位。',
  },
  {
    id: 'corner_stuck_steering',
    title: '拐角强直行卡墙（wallStuckTicks 飙升）',
    desc: '隔墙时直接对目标调用 driveTowardPoint 会死顶墙面原地摩擦。跨网格应先用 findPath / findMazeNextStep 沿走廊中心点引导，并用 wallDistance 检测车体前向与侧向余量微调转向。',
  },
  {
    id: 'tick_budget_overrun',
    title: '超出单帧 10ms 预算触发过热熔断',
    desc: '主机每帧预算默认 10ms，连续超时 10 次会被判定 overheated 并永久停摆本局！禁止在每帧做多层嵌套或高密度射线暴力扫描；在耗时折射/路径分支前务必检查 utils.budgetLeft() > 1.2。',
  },
  {
    id: 'special_weapon_ballistics',
    title: '10 类战术道具与 3 跳高速蓄力激光/2 跳破甲高爆弹/可持有主动脉冲陷阱',
    desc: 'LASER 为 3 跳无限射程蓄力穿透激光（4 段折线 / 5 个顶点），10 tick 极速预警期间定身并公布于 state.laserWarnings，第 1~3 段折返自身会自杀；BREACHER 为 440px/s 破甲高爆弹（最多 2 跳，0 弹药消耗），命中坦克或第 3 次撞墙触发 46px 范围致命爆破（护盾可抵挡，近距离引爆慎防自伤）；SCATTER 为 ±0.18 rad 三连散弹；HOMING 以 0.88× 弹速追踪非隐身敌方；AMMO_BOX 立刻填满全部弹药、清零冷却、5s 内冷却减半且 10s 内最大弹药上限 +2；CLOAK 隐身 4.5s（115px 外敌方不可见，开火即破隐）；EMP 与 SHOCKWAVE 拾取后存入独立战术道具槽（me.tacticalItem，10s 有效期，到期自动失效），返回 useItem: true 可随时释放且不影响开火；OVERDRIVE 过载 5s。',
  },
  {
    id: 'sudden_death_zone',
    title: '硬编码跑向地图中心导致被随机偏心毒圈电击淘汰',
    desc: 'suddenDeathRect.active 开启后（默认最后 24s），安全区会锚定本局随机高连通迷宫格中心分两阶段收缩：前 75% 非对称收紧至约 1.2 格决斗区，最后 25% 继续闭合至 0×0！严禁写死跑向 (map.width / 2, map.height / 2)，务必动态计算安全区实时中心并提前沿时间安全路径进圈；越界无盾立即淘汰，有盾消耗护盾获 30 tick 豁免。',
  },
].map((entry) => Object.freeze(entry)));

/**
 * Recommended v2 tactical guidelines for AI-generated bots.
 */
export const STRATEGY_TIPS = Object.freeze([
  {
    id: 'threat_eval_and_safe_evade',
    title: '基于 threatAt、laserWarnings 与口袋脉冲的精确闪避与反打',
    desc: '先用 utils.threatAt(me, bullets, map, { horizonTicks: 38, radius: me.radius + 4, selfId: me.id, tps: rules.tps }) 检测即刻子弹威胁，同时遍历 state.laserWarnings 检查己方是否落在敌方锁定红线（或己方第 1~3 折射段）的 (me.radius + laserHitRadius + 6) 危险带内，垂直于预警线段瞬时横移/倒车撤离；当持有 me.tacticalItem（EMP / SHOCKWAVE）时，可在敌弹贴脸或敌方激光蓄力硬直时返回 useItem: true 瞬时弹反/清弹/打断，同时照常开火反杀。',
  },
  {
    id: 'independent_turret_kiting',
    title: '独立炮塔行进间射击与边躲弹边反杀',
    desc: '炮塔与车体已解耦且具备陀螺稳定！切勿停在原地转车体瞄准——应使用 utils.driveAndAim(me, waypointOrEvadeAngle, shot.angle, { shoot })，让车体保持走位、拉扯、抢道具或躲避来弹，同时让独立炮塔持续跟踪瞄准敌方并检测 |angleDiff(me.turretAngle, shot.angle)| < 0.085 精准开火！',
  },
  {
    id: 'lead_plus_bounce_combo',
    title: 'leadShot 动态提前量 + findBounceShot 墙角冷枪',
    desc: '存在直视线或浅折角时优先用 utils.leadShot 预判移动敌人提前量；目标躲在遮挡后方且预算充裕（budgetLeft() > 1.6）时，使用 findBounceShot({ maxBounces: Math.min(2, rules.maxBounces), avoidSelfHit: true }) 捕捉盲区折射击杀，并用 simulateBullet 二次核验弹道。',
  },
  {
    id: 'distance_field_control',
    title: 'mazeDistanceField 全图估值与 10 类战术能量箱抢夺',
    desc: '每帧只需一次 utils.mazeDistanceField(me, map) 即可 O(1) 读取到每个敌人的真实迷宫步数、缩圈安全格中心以及 SHIELD / LASER / BREACHER / OVERDRIVE / SHOCKWAVE / AMMO_BOX / CLOAK / HOMING / EMP / SCATTER 10 类能量箱距离。拾取 SHOCKWAVE / EMP 后可在 10s 内随时通过 useItem: true 主动弹反敌弹或干扰敌人且不影响开火；抢 AMMO_BOX 可立刻满弹、5s 冷却减半并 10s 扩容 +2 弹药上限；抢到 BREACHER 可凭借 2 跳 + 46px 范围高爆弹强杀拐角与残敌！',
  },
  {
    id: 'team_clash_coordination',
    title: '多阵营团战（team_clash，2~6 阵营）协同与混战决策',
    desc: '在 team_clash 中，state.me.team 可能为 red/blue/gold/green/purple/orange 之一，严禁硬编码只认红蓝；state.enemies 已自动排除同阵营友军，state.allies 提供存活友军坐标与姿态。己方子弹、3 跳蓄力激光、BREACHER 与 EMP/SHOCKWAVE 均不会误伤友军；在 3~6 阵营大混战中，可结合 enemies[i].team 识别第三方互殴态势，优先集火孤立或正在蓄力硬直的敌人。',
  },
  {
    id: 'diverse_map_adaptation',
    title: '6 大经典 2D 战术迷宫自适应（经典 / 十字 / 堡垒 / 柱阵 / 长廊 / 乱斗）',
    desc: '战场包含 6 种 100% 全连通 2D 地形：经典迷宫（classic）、十字竞技场（crossfire）、对称堡垒（fortress）、矩阵柱阵（pillars）、折光长廊（corridors）与开阔乱斗（open_brawl）。切勿假设永远隔墙贴脸：在十字竞技场与开阔乱斗优先使用 leadShot 提前量并保持横向机动；在经典迷宫、矩阵柱阵与折光长廊充分利用墙体角度触发 findBounceShot、2 跳 BREACHER 与 3 跳无限射程蓄力 LASER 盲狙封锁！',
  },
  {
    id: 'ammo_and_budget_discipline',
    title: '弹药节制与算力自适应降级',
    desc: '保留至少 1 发应急近防弹（避免盲目远距离连射耗空 maxAmmo），开火前检查 wallDistance >= 26 且瞄准误差与弹速匹配；当 utils.budgetLeft() 偏低时自动跳过高跳数折射搜索。',
  },
].map((entry) => Object.freeze(entry)));
