# 电子斗蛐蛐：坦克迷宫竞技场（Tank Cricket Arena）

零第三方依赖、100% 离线可用的局域网可编程 AI 坦克对战竞技场（Programmable Tank Trouble Arena）。  
每位参与者只需编写一个 `function onTick(state, memory, utils)` 脚本（或直接把内置提示词交给大模型生成），即可在私有沙盒陪练、跑基准测试，并部署到局域网大屏同场竞技与竞猜。

---

## 核心特性

- **零依赖 · 100% 离线运行**：纯 Node.js（ESM，`node:http` / `node:vm` / `node:worker_threads` + 原生 RFC 6455 WebSocket）与零外链浏览器前端（Canvas 2D + 程序化 Web Audio 音效），无需 `npm install`。
- **7 大赛制 + 5 种随机趣味词条**
  - **自由混战积分赛**（`free_for_all`）
  - **1v1 单败淘汰赛**（`duel_bracket`，支持非 2 的幂次轮空晋级树）
  - **擂台守擂悬赏赛**（`king_of_hill`，弑君连胜悬赏机制）
  - **循环积分联赛**（`round_robin`，圆桌循环 3/1/0 积分制）
  - **末位淘汰吃鸡赛**（`elimination_royale`，每局淘汰末位并加速缩圈）
  - **道具狂欢乱斗**（`bounty_blitz`，高频刷箱 + 自动随机词条 + 赏金榜首 +2 分）
  - **多阵营团战**（`team_clash`，支持红/蓝/金/绿/紫/橙 **2–6 阵营**自由指派与一键均衡分队，同阵营零友伤协同作战）
  - 可选随机词条：**激光狂潮** / **极速狂飙** / **弹幕地狱** / **满地神装** / **铁甲护体**。
- **7 种定制矢量图标道具 & 4 跳瞬发折射激光**
  - 彻底采用预烘焙 Canvas 2D 矢量图标箱：`SHIELD`（能量盾）、`SCATTER`（三连散弹）、`LASER`（**捡到发射一次、瞬发 4 次镜面折射穿透发光折线** + 4 跳瞄准预览）、`MINE`（感应地雷）、`OVERDRIVE`（涡轮过载 5 秒加速/射速强化）、`HOMING`（追踪导弹）、`EMP`（165px 电磁脉冲清弹清雷并令敌方武器卡壳）。
- **多样化战场地形与随机偏心缩圈毒圈**
  - **6 种 100% 连通地形**：经典迷宫、十字竞技场、对称堡垒、矩阵柱阵、折光长廊、开阔乱斗（及每局随机）。
  - **6 种克制建筑风配色**：玄铁工坊、荒漠沙盘、工程蓝图、工业水泥、林地要塞、极简素描。
  - **随机范围偏心毒圈**：每局随机生成偏心安全区范围与尺寸，四边非对称平滑收缩。
- **选手工坊 & Bot API v2 闭环**
  - **多坦克车库**：单浏览器管理无限槽位，支持新建、克隆、`.js` 批量导入/导出、一键全部部署、热更新与本地「车库内战」。
  - **Bot API v2 + 25 个几何/战术原语**：提供 `leadShot`、`threatAt`、`findBounceShot`、`traceRayBounces`、`mazeDistanceField`、`findPath`、`budgetLeft` 等高阶接口，单帧 5ms VM 隔离防死循环。
  - **一键复制 AI 提示词 & 战报诊断闭环**：自动从单一规范源生成带当前房间规则的大模型提示词，赛后提供 12 条诊断规则与一键复制优化报告，并内置 CLI 多局基准测评工具。

---

## 快速开始

### 环境要求

- **Node.js >= 20**（已在 Node.js v24 验证）
- 现代桌面浏览器（Chrome / Edge / Firefox / Safari）

### 启动服务

```bash
node src/server/main.js
```

默认监听端口 `3000`（可通过环境变量 `PORT=8080 node src/server/main.js` 自定义）：

- **选手编程工作台**：`http://localhost:3000/`
- **主持人 / 观战大屏**：`http://localhost:3000/arena`

同一局域网下的队友直接访问大屏左上角显示的局域网 IP 地址即可编写并部署多台坦克参战。

### 运行自动化测试与 CLI 基准测评

```bash
# 运行全部自动化测试
npm test

# 使用独立 VM 沙盒对单个坦克脚本进行多种子基准测评
node scripts/bench-bot.js <path-to-bot.js> --seeds 12 --report
```

---

## 项目结构

```text
tank-cricket-arena/
├── src/
│   ├── shared/              # 前后端同构：确定性物理仿真、多地形迷宫、多阵营、Bot API v2 规范、战报与基准评测
│   ├── server/              # 零依赖 HTTP + RFC 6455 WebSocket 服务、赛制调度房间、Worker Thread + node:vm 沙盒
│   └── web/public/          # 选手工坊 (/)、赛场大屏 (/arena)、高帧率插值渲染器、程序化 WebAudio 音效
├── scripts/                 # 命令行 Bot 基准测评工具 (bench-bot.js)
├── tests/                   # Node 原生 node:test 单元测试与端到端集成测试
├── docs/                    # 架构决策记录 (ADR) 与 Bot API / 赛制规范文档
└── CONTEXT.md               # 领域术语表
```

---

## Bot 脚本最小示例

```javascript
function onTick(state, memory, utils) {
  const { me, enemies, bullets, map, suddenDeathRect } = state;

  // 1. 优先躲避即将命中的炮弹（含反弹弹）
  const threat = utils.predictIncomingBullet(me, bullets, map, 28);
  if (threat) {
    return utils.moveTowardAngle(me, utils.bestEvadeAngle(me, bullets, map));
  }

  // 2. 毒圈收缩时动态向安全区中心机动（切勿写死地图正中）
  if (suddenDeathRect && suddenDeathRect.active) {
    const safeCenter = {
      x: suddenDeathRect.x + suddenDeathRect.width * 0.5,
      y: suddenDeathRect.y + suddenDeathRect.height * 0.5,
    };
    if (
      me.x < suddenDeathRect.x + 36 ||
      me.x > suddenDeathRect.x + suddenDeathRect.width - 36 ||
      me.y < suddenDeathRect.y + 36 ||
      me.y > suddenDeathRect.y + suddenDeathRect.height - 36
    ) {
      return utils.driveTowardPoint(me, utils.findMazeNextStep(me, safeCenter, map));
    }
  }

  // 3. 寻找安全折射瞄准线并开火
  const shot = utils.findBounceShot(me, enemies, map, { maxBounces: 2, avoidSelfHit: true });
  if (shot) {
    const aligned = Math.abs(utils.angleDiff(me.angle, shot.angle)) < 0.1;
    return utils.turnToward(me, shot.angle, {
      shoot: aligned && me.fireCooldown === 0 && (me.ammo > 0 || me.specialWeapon === 'LASER'),
    });
  }

  const foe = utils.nearest(me, enemies);
  if (!foe) return { throttle: 0, turn: 0.4, shoot: false };
  return utils.driveTowardPoint(me, utils.findMazeNextStep(me, foe, map));
}
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
