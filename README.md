# 电子斗蛐蛐：坦克迷宫竞技场（Tank Cricket Arena）

零第三方依赖、100% 离线可用的局域网可编程 AI 坦克对战竞技场（Programmable Tank Trouble Arena）。  
每位参与者只需编写一个 `function onTick(state, memory, utils)` 脚本（或直接把内置提示词交给大模型生成），即可在私有沙盒陪练、跑基准测试，并部署到局域网大屏同场竞技与竞猜。

---

## 核心特性

- **零依赖 · 100% 离线运行**：纯 Node.js（ESM，`node:http` / `node:vm` / `node:worker_threads` + 原生 RFC 6455 WebSocket）与零外链浏览器前端（高帧率 2D 俯视 Canvas 战术渲染引擎 + 离线高清录像导出 + 程序化 Web Audio 音效），无需 `npm install`。
- **7 大赛制 + 5 种随机趣味词条**
  - **自由混战积分赛**（`free_for_all`）
  - **1v1 单败淘汰赛**（`duel_bracket`，支持非 2 的幂次轮空晋级树）
  - **擂台守擂悬赏赛**（`king_of_hill`，弑君连胜悬赏机制）
  - **循环积分联赛**（`round_robin`，圆桌循环 3/1/0 积分制）
  - **末位淘汰吃鸡赛**（`elimination_royale`，每局淘汰末位并加速缩圈）
  - **道具狂欢乱斗**（`bounty_blitz`，高频刷箱 + 自动随机词条 + 赏金榜首 +2 分）
  - **多阵营团战**（`team_clash`，支持红/蓝/金/绿/紫/橙 **2–6 阵营**自由指派与一键均衡分队，同阵营零友伤协同作战）
  - 可选随机词条：**激光狂潮** / **极速狂飙** / **弹幕地狱** / **满地神装** / **铁甲护体**。
- **10 种战术能量箱 & 4 跳无限射程蓄力预警折射激光**
  - 10 种 2D 矢量战术道具箱：`SHIELD`（能量盾）、`SCATTER`（三连散弹）、`LASER`（**4 跳无限射程蓄力预警穿透折射激光**，15 tick 定身红外锁定预警，完整走完 4 次墙壁折射 / 5 段折线，可横移躲避或被 EMP/斥力/击杀打断）、`OVERDRIVE`（涡轮过载 5 秒加速/射速强化）、`HOMING`（追踪导弹）、`EMP`（165px 电磁脉冲清弹、打断蓄力并令敌方武器卡壳）、`AMMO_BOX`（弹药箱：瞬回满弹 + 清零冷却 + 5 秒装填加倍）、`CLOAK`（光学迷彩：4.5 秒隐身反锁敌，115px 外不可见，开火破隐）、`SHOCKWAVE`（斥力脉冲：155px 弹反敌弹转为己有并震退敌方）、`BREACHER`（破甲高爆弹：440px/s 重型高爆弹，1 跳、0 弹药消耗，命中目标或二次撞墙触发 46px 范围致命爆破，护盾可抵挡）。
- **包豪斯桌面美学 & 真实坦克独立炮塔系统**
  - **独立炮塔机制**：车体航向（`angle`）与世界坐标炮塔朝向（`turretAngle`，默认 `5.4 rad/s` 陀螺稳定）解耦，支持 `aimAngle` / `turretTurn` 及 `utils.aimTurretToward` / `utils.driveAndAim` 实现行进间侧向瞄准；省略炮塔字段时自动兼容旧脚本跟随车体。
  - **9 种 2D 俯视坦克型号（经典款 + 8 款现实名坦）**：`classic`（经典款）、`abrams`（M1A2 艾布拉姆斯）、`leopard`（豹 2A7）、`t90m`（T-90M 突破）、`ztz99a`（99A 主战）、`tiger`（虎式重坦）、`merkava`（梅卡瓦 Mk.4）、`challenger`（挑战者 2）、`leclerc`（勒克莱尔）。
  - **无轮廓纯净炮弹 & 零遮挡观战大屏**：全系炮弹采用无暗色描边的纯净造型；直播播报、击杀条与参战坦克状态栏全面移出地图画布外侧，战场视野 100% 无遮挡。
  - **7 种履带印迹与 5 组自定义配色**：支持车身、细节、炮管、炮弹、印迹独立拾色、一键军事珐琅随机涂装与 `.js` 导入导出。
- **主机持久化账户与车库热编辑（换局域网 IP 不丢坦克）**
  - 主机自动将账户车库、已部署坦克与房间配置原子持久化到 `data/arena-store.json`（支持免密一键恢复或可选 PIN 口令），更换局域网 IP、换浏览器或重启服务后均不丢失。
  - 车库卡片实时渲染 2D 缩略坦克模型，支持在车库、工坊主机榜单及 `/arena` 大屏天梯中**点击任意坦克直接载入代码编辑并热更新**。
- **6 大优化 2D 战术迷宫与 6 种桌面配色**
  - **6 种 100% 全连通 2D 战术地形**：经典迷宫（`classic`，含直道偏置与死胡同智能破壁）、十字竞技场（`crossfire`）、4 向对称堡垒（`fortress`）、矩阵柱阵（`pillars`）、折光长廊（`corridors`）、结构化掩体开阔乱斗（`open_brawl`）以及随机轮换（`random`），配套共线墙合并与 BFS 迷宫距离最远出生点分配。
  - **6 种包豪斯桌面配色**：包豪斯纸台（`ivory`）、北非沙盘（`sandstone`）、陆军战术绿（`olive`）、建筑蓝图（`drafting`）、工业混凝（`concrete`）、暗墨石板（`obsidian`）。
  - **随机范围偏心毒圈**：每局随机生成偏心安全区范围与尺寸，四边非对称平滑收缩。
- **选手工坊 & Bot API v2 闭环**
  - **Bot API v2 + 27 个几何/战术原语**：提供 `aimTurretToward`、`driveAndAim`、`leadShot`、`threatAt`、`findBounceShot`、`traceRayBounces`、`mazeDistanceField`、`findPath`、`budgetLeft` 等高阶接口，单帧默认 10ms VM 隔离防死循环。
  - **一键复制 AI 提示词 & 战报诊断闭环**：自动从单一规范源生成带当前房间规则的大模型提示词，赛后提供 11 条诊断规则与一键复制优化报告，并内置 CLI 多局基准测评工具。
  - **备用 3D 资产保留**：前期开发的 WebGL2 三渲二微缩场景模块完整归档保存在 [`src/web/public/assets-3d/`](src/web/public/assets-3d/)，便于后续扩展复用。

---

## 快速开始

### 环境要求

- **Node.js >= 20**（已在 Node.js v24 验证）
- 现代桌面浏览器（Chrome / Edge / Firefox / Safari）

### 一键快速启动（Windows 推荐）

- **双击启动**：直接双击仓库根目录的 `start-arena.bat`，自动检测 `node.exe`、打印本机与局域网地址并自动打开大屏观战页（支持传参改端口：`start-arena.bat 3001`）。
- **PowerShell 启动**：
  ```powershell
  # 默认启动并自动打开大屏观战页（支持 -Port 3001 / -Workbench / -NoBrowser）
  .\start-arena.ps1
  # 或使用 npm 快捷脚本
  npm run quick
  ```
- **通用命令启动**：
  ```bash
  node src/server/main.js
  ```

默认监听端口 `3000`（可通过环境变量 `PORT=8080 node src/server/main.js` 或 `-Port 8080` 自定义）：

- **主持人 / 观战大屏**：`http://127.0.0.1:3000/arena.html`（或 `/arena`）
- **选手编程工作台**：`http://127.0.0.1:3000/`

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
├── start-arena.bat          # Windows 一键双击启动脚本
├── start-arena.ps1          # PowerShell 快速启动脚本
├── src/
│   ├── shared/              # 前后端同构：确定性物理仿真、6 大 2D 战术迷宫、多阵营与 2D 涂装目录、Bot API v2 规范、战报与基准评测
│   ├── server/              # 零依赖 HTTP + RFC 6455 WebSocket 服务、赛制调度房间、Worker Thread + node:vm 沙盒
│   └── web/public/          # 选手工坊 (/)、赛场大屏 (/arena)、高帧率 2D 渲染器、程序化 WebAudio 音效、离线视频导出
│       └── assets-3d/       # 归档保留的 WebGL2 3D 微缩场景模块，供未来扩展复用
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

  // 3. 寻找安全折射瞄准线并利用独立炮塔边走边瞄开火
  const foe = utils.nearest(me, enemies);
  const moveTarget = foe ? utils.findMazeNextStep(me, foe, map) : null;
  const shot = utils.findBounceShot(me, enemies, map, { maxBounces: 2, avoidSelfHit: true });
  if (shot) {
    const aligned = Math.abs(utils.angleDiff(me.turretAngle ?? me.angle, shot.angle)) < 0.09;
    const canFire = aligned && me.fireCooldown === 0 && (me.ammo > 0 || me.specialWeapon === 'LASER' || me.specialWeapon === 'BREACHER');
    if (moveTarget) {
      return utils.driveAndAim(me, moveTarget, shot.angle, { shoot: canFire });
    }
    return utils.aimTurretToward(me, shot.angle, { shoot: canFire });
  }

  if (!foe) return { throttle: 0, turn: 0.4, turretTurn: 0.6, shoot: false };
  return utils.driveAndAim(me, moveTarget, utils.angleTo(me, foe));
}
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
