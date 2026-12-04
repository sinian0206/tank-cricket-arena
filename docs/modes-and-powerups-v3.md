# Wave 6+ Contract: 7 Tournament Modes, 10 Power-Ups, Classic 2D Tactical Maps & 2D Tank Visual Styles

## 1. Power-Ups & 4-Bounce Unlimited Telegraphed Refracting Laser (`src/shared/simulation.js`)

### 1.1 `CRATE_KINDS` (10 total — `MINE` removed)
`['SHIELD', 'SCATTER', 'LASER', 'OVERDRIVE', 'HOMING', 'EMP', 'AMMO_BOX', 'CLOAK', 'SHOCKWAVE', 'BREACHER']`

1. **`SHIELD`**: sets `tank.shield = true` (absorbs 1 hit from bullet, laser, or sudden death).
2. **`SCATTER`**: sets `tank.specialWeapon = 'SCATTER'` (1-use 3-bullet fan `±0.18 rad`).
3. **`LASER`** (**4-bounce unlimited-range telegraphed refracting piercing beam**):
   - Pickup sets `tank.specialWeapon = 'LASER'` (single-use: consumed when locking charge).
   - On fire (`wantShoot && fireCooldown === 0`, fires even at `ammo === 0` without consuming regular ammo):
     - Locks a specular polyline from muzzle `(tank.x + cos(angle)*(radius+2), tank.y + sin(angle)*(radius+2))` along `tank.angle` with **exact `maxBounces = 4`** (`LASER_BOUNCES = 4`, 5 full wall-to-wall segments / 6 vertices, `LASER_MAX_RANGE = null` unlimited).
     - Shooter braces in place for `LASER_CHARGE_TICKS = 15` (0.25s) while exposing the locked warning path on `state.laserWarnings` and `snapshot.laserWarnings`. If eliminated, shocked, or hit by EMP during charge, the laser cancels (`laser_cancel`).
     - Upon discharge: applies `LASER_COOLDOWN_TICKS = 30` (18 in OVERDRIVE), increments `shotsFired += 1`, and resolves piercing hits across every segment `s = 0..segments.length - 1` (`target.radius + LASER_HIT_RADIUS`, `LASER_HIT_RADIUS = 2.0`):
       - Segment `0` skips `tank.id` (shooter); reflected segments `s >= 1` CAN hit `tank.id` (self-kill).
       - Skips same-team allies when `teamByBotId` is active.
       - Respects shields (`shield_break`); otherwise eliminates with `{ selfKill: target.id === tank.id, bounces: s, weapon: 'LASER', cause: 'bullet' }`.
     - Pushes visual beam into active `laserBeams` list (decays over `28 ticks`):
       `{ id, ownerId: tank.id, color: tank.bulletColor || tank.accentColor || '#e879f9', points: [{ x, y }, ...], bounces: actualBounces, ttlTicks: 28, maxTtlTicks: 28 }`
     - Emits events: `laser_charge` on lock, and `shoot` / `laser_beam` / public `shot_fired` on discharge.
4. **`OVERDRIVE`**: instant pickup buff setting `tank.overdriveTicks = 300` (5s at 60 TPS):
   - Forward & reverse speed multiplied by `1.45`, turn speed multiplied by `1.35`, fire cooldown multiplied by `0.6` (min `6` ticks).
   - Exposed on `state.me.overdriveTicks`, `state.enemies[i].overdriveTicks`, and snapshot `tanks[i].overdriveTicks`.
5. **`HOMING`**: pickup sets `tank.specialWeapon = 'HOMING'` (single-use).
   - Fires guided projectile `{ kind: 'HOMING', speed: cfg.bulletSpeed * 0.88, maxBounces: Math.min(3, cfg.maxBounces), radius: 4.5, refundsAmmo: true }`.
   - Every tick while alive, smoothly steers velocity angle toward nearest alive visible enemy tank (excluding same-team allies and cloaked enemies beyond `115px`) at up to `2.35 rad/s` (`HOMING_TURN_RATE`).
   - Emits `{ type: 'shoot', botId: tank.id, weapon: 'HOMING', x: tank.x, y: tank.y }` and public `shot_fired`.
6. **`EMP`**: instant activation on pickup (`EMP_RADIUS = 165`):
   - Vaporizes all enemy bullets (non-owner, non-teammate) within `165px` (refunding their owners' ammo cleanly).
   - Cancels enemy laser charge-ups (`laser_cancel`) and adds `fireCooldown = Math.max(fireCooldown, 45)` weapon jam to enemy tanks within `165px`.
   - Pushes visual pulse into `empPulses` (decays over `22 ticks`): `{ id, ownerId: tank.id, x: tank.x, y: tank.y, radius: 165, ttlTicks: 22, maxTtlTicks: 22 }`.
   - Emits `{ type: 'emp_pulse', botId: tank.id, x: tank.x, y: tank.y, radius: 165, clearedBullets }` and public `{ type: 'emp_pulse', tick, botId: tank.id, x: tank.x, y: tank.y, radius: 165 }`.
7. **`AMMO_BOX`** (弹药箱): instant pickup refill:
   - Refills `tank.ammo = tank.maxAmmo`, resets `tank.fireCooldown = 0`, and grants `tank.ammoBoostTicks = 300` (5s of halved fire & laser cooldowns, min `4` ticks).
   - Emits `{ type: 'ammo_refill', tankId, botId, x, y }`.
8. **`CLOAK`** (光学迷彩): instant pickup optical stealth:
   - Grants `tank.cloakTicks = 270` (4.5s). Enemy bots omit cloaked tanks from `state.enemies` (and `HOMING` auto-lock) unless within `cloakRevealRadius = 115px`. Firing any weapon immediately terminates cloak (`cloakTicks = 0`).
   - Emits `{ type: 'cloak_engage', tankId, botId, x, y }`.
9. **`SHOCKWAVE`** (斥力脉冲): instant kinetic parry burst (`shockwaveRadius = 155`):
   - Reflects/parries every non-ally bullet within `155px` outward away from activator, switching `ownerId` and `bulletColor` to activator, resetting bounces/grace, and refunding the original owner's ammo.
   - Pushes nearby non-ally tanks outward (clamped cleanly against walls) and interrupts laser charge-ups (`laser_cancel`).
   - Emits `{ type: 'shockwave_pulse', tankId, botId, x, y, radius: 155, reflectedCount }`.
10. **`BREACHER`** (破甲高爆弹): pickup sets `tank.specialWeapon = 'BREACHER'` (1 shot, 0 regular ammo cost):
    - Fires heavy high-explosive shell (`kind: 'BREACHER'`, `speed: 440`, `maxBounces: 1`, `radius: 5.5`).
    - On hitting a tank, exceeding bounce limit (`> 1`), or expiring: detonates with `{ type: 'breacher_blast', tankId, botId, x, y, radius: 46 }`, dealing lethal AoE splash to vulnerable tanks within `46px` (shields absorb).

### 1.2 Classic 2D Tactical Maps & Themes (`src/shared/maze.js`)
- **6 Classic 2D Map Styles (`MAP_STYLES`, 100% connected across ALL `rows * cols` cells)**:
  1. `classic` (`经典迷宫`, default, `defaultTheme: 'slate'`)
  2. `crossfire` (`十字竞技场`, `defaultTheme: 'concrete'`)
  3. `fortress` (`对称堡垒`, `defaultTheme: 'sandstone'`)
  4. `pillars` (`矩阵柱阵`, `defaultTheme: 'blueprint'`)
  5. `corridors` (`折光长廊`, `defaultTheme: 'monochrome'`)
  6. `open_brawl` (`开阔乱斗`, `defaultTheme: 'forest'`)
- **6 Classic 2D Themes (`MAP_THEMES`)**: `slate` (`玄铁工坊`), `sandstone` (`荒漠沙盘`), `blueprint` (`工程蓝图`), `concrete` (`工业水泥`), `forest` (`林地要塞`), `monochrome` (`极简素描`).
- Clean 2D physics: no weather mutations, no destructible walls, no `solidCells`, and no `diorama` overlays.

### 1.3 Team Clash & Mutator Config Hooks (`createBoutSimulation`)
- Optional `config.teamByBotId`: `Record<string, 'red' | 'blue' | 'gold' | 'green' | 'purple' | 'orange'> | null`
  - Each tank gets `team: teamByBotId?.[id] || null` in snapshots, `state.me.team`, `state.enemies[i].team`, and `state.allies` (array of alive same-team teammates excluding self, always present as `[]` in non-team modes).
  - `state.enemies` excludes same-team teammates when `teamByBotId` is active.
  - Bullets, laser beams, EMP, SHOCKWAVE, and BREACHER splash do not damage same-team teammates (`ownerId !== targetId && ownerTeam === targetTeam`).
  - Team win condition: triggers aftermath when alive tanks belong to `<= 1` team; `getResult()` adds `winnerTeam`.
- Optional `config.startWithShield`: boolean (default `false`; if `true`, all tanks spawn with `shield = true`).
- Optional `config.crateWeights`: optional `Record<string, number>` weighting crate random rolls (default equal weights across all 10 kinds).

### 1.4 Snapshot, 2D Tank Visual Style Catalog & Public Rules
- `src/shared/factions.js` exports:
  - `TANK_CHASSIS_STYLES` (8 styles: `vanguard`, `colossus`, `viper`, `mortar`, `prism`, `diesel`, `shogun`, `aegis`) + `TANK_CHASSIS_STYLES_BY_ID`, `VALID_CHASSIS_STYLES`, `normalizeChassisStyle`, `getChassisStyleMeta`, `resolveChassisStyle`.
  - `TANK_TREAD_STYLES` (7 styles: `classic`, `neon`, `spark`, `frost`, `flame`, `pixel`, `stealth`) + `TANK_TREAD_STYLES_BY_ID`, `VALID_TREAD_STYLES`, `normalizeTreadStyle`, `getTreadStyleMeta`, `resolveTreadStyle`.
  - `normalizeOptionalHexColor(raw)` (`#rrggbb` lowercase or `''`).
- `getSnapshot()` includes `laserWarnings`, `laserBeams`, `empPulses` (no `mines`, no `weather`, no `destroyedWallIds`/`damagedWalls`):
  - Each tank in `snapshot.tanks[]` emits `color`, `accentColor`, `chassisStyle` (resolved concrete ID), `treadStyle` (resolved concrete ID), `barrelColor`, `bulletColor`, `treadColor`, `overdriveTicks`, `laserChargeTicks`, `cloakTicks`, `ammoBoostTicks`, and `team`.
  - Each bullet in `snapshot.bullets[]` emits `color` and `bulletColor` inherited from the firing (or parrying) tank.
- `getSnapshot({ includeMap: true }).map` emits `{ cols, rows, cellSize, width, height, style, theme, walls }`.
- `buildPublicRules(cfg)` exposes **35** frozen keys (no `mine*`, no `lightningStunTicks`): includes `laserBounces: 4`, `laserChargeTicks: 15`, `laserCooldownTicks: 30`, `laserMaxRange: null`, `laserHitRadius: 2.0`, `overdriveTicks: 300`, `overdriveSpeedMultiplier: 1.45`, `empRadius: 165`, `homingTurnRate: 2.35`, `ammoBoostTicks: 300`, `cloakTicks: 270`, `cloakRevealRadius: 115`, `shockwaveRadius: 155`, `breacherSpeed: 440`, `breacherBlastRadius: 46`.
- `src/shared/bot-api-spec.js` maintains 100% strict bidirectional parity with `buildPublicRules`, `getPublicStateForBot`, and `createArenaUtils()`.

---

## 2. 7 Tournament Modes & Random Mutators (`src/server/arena-room.js`)

`VALID_MODES = new Set(['free_for_all', 'duel_bracket', 'king_of_hill', 'round_robin', 'elimination_royale', 'bounty_blitz', 'team_clash'])`

- Default `settings.mapStyle = 'classic'`, `settings.mapTheme = 'auto'`.
- `settings.randomMutators`: boolean (default `false`; always active in `bounty_blitz`).
- 5 Mutators (`MUTATORS`):
  1. `laser_frenzy` (`⚡ 激光狂潮`, `crateWeights: { LASER: 4 }`)
  2. `turbo_arena` (`🚀 极速狂飙`, `tankSpeed * 1.3`, `bulletSpeed * 1.25`)
  3. `bullet_hell` (`💥 弹幕地狱`, `maxAmmo + 3`, `maxBounces + 3`)
  4. `loot_rain` (`🎁 满地神装`, `powerupIntervalTicks: 95`, `maxPowerupsOnField: 6`)
  5. `iron_wall` (`🛡️ 铁甲护体`, `startWithShield: true`)
- `series.activeMutator`: `{ id, name, icon, desc } | null`
- `series.roundHistory`: `Array<{ round, matchLabel, winnerId, winnerName, winnerTeam, isDraw, mutatorName }>`

### Mode Details
1. **`free_for_all`**: tracks `roundHistory`, optional `activeMutator`.
2. **`duel_bracket`**: Round-0 BYE auto-advance (`rounds.length === 2` for 3 bots), `tieBreakReason`, `durationTicks`, `winWeapon` on completed matches.
3. **`king_of_hill`**: `kingState.queueBotIds`, `kingState.bountyPoints` (= current `streak`; dethroning grants `+bountyPoints`), `kingState.queueBots`, `kingState.history`.
4. **`round_robin`**: 1v1 circle-method schedule (Win = 3, Draw = 1, Loss = 0), `series.robinState`.
5. **`elimination_royale`**: eliminates worst-placed bot each round until 1 champion remains, accelerating sudden death each round.
6. **`bounty_blitz`**: high-chaos FFA with fast power-ups (`powerupIntervalTicks: 95`, `maxPowerupsOnField: 6`, `maxBounces >= 8`), automatic random mutator, and Bounty Leader (`+2` bonus).
7. **`team_clash`**: supports 2–6 customizable factions (`red`, `blue`, `gold`, `green`, `purple`, `orange`) with auto-balance snake draft and zero friendly fire.

---

## 3. Crisp 2D Canvas Rendering, Visual Styles & Standby 3D Assets (`tactical-renderer.js`, `audio-synth.js`, `assets-3d/`)
- `tactical-renderer.js`:
  - Renders crisp 2D top-down braided maze & tactical maps with pre-baked offscreen theme canvases (`slate`, `sandstone`, `blueprint`, `concrete`, `forest`, `monochrome`), zero-GC FX pools, 8 distinct 2D tank chassis silhouettes, 7 tread trail styles (`classic`, `neon`, `spark`, `frost`, `flame`, `pixel`, `stealth`), custom hull/accent/barrel/bullet/tread colors, all 10 tactical crates & FX, and 4-bounce unlimited-range telegraphed laser beams.
- Standby 3D diorama assets are preserved intact under `src/web/public/assets-3d/` (`diorama-math.js`, `diorama-meshes.js`, `diorama-gl-engine.js`) for future reuse.
- `audio-synth.js`:
  - Procedural Web Audio synthesis for `playShoot`, `playLaserCharge`, `playEmpPulse`, `playOverdrive`, `playAmmoPickup`, `playCloak`, `playShockwave`, `playBreacherBlast`.
