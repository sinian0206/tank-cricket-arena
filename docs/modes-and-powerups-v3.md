# Wave 6 Contract: 7 Tournament Modes, Vector Power-Ups & 4-Bounce Refracting Laser

All changes are **additive and backward-compatible** with existing v1/v2 bots and tests.

## 1. Power-Ups & 4-Bounce Refracting Laser (`src/shared/simulation.js`)

### 1.1 `CRATE_KINDS` (7 total)
`['SHIELD', 'SCATTER', 'LASER', 'MINE', 'OVERDRIVE', 'HOMING', 'EMP']`

1. **`SHIELD`**: sets `tank.shield = true` (absorbs 1 hit from bullet, laser, mine, or sudden death).
2. **`SCATTER`**: sets `tank.specialWeapon = 'SCATTER'` (1-use 3-bullet fan `±0.18 rad`).
3. **`LASER`** (upgraded to **instant 4-bounce refracting beam polyline**):
   - Pickup sets `tank.specialWeapon = 'LASER'` (single-use: consumed on next fire).
   - On fire (`wantShoot && fireCooldown === 0`, does NOT require or permanently consume regular ammo slots, though `ammo > 0` or `specialWeapon === 'LASER'` should still allow firing; increments `shotsFired += 1`, sets `fireCooldown`):
     - Traces a specular polyline from muzzle `(tank.x + cos(angle)*(radius+2), tank.y + sin(angle)*(radius+2))` along `tank.angle` with **exact `maxBounces = 4`** (`LASER_BOUNCES = 4`, up to 5 segments / 6 points, `maxDist = Math.max(1600, (map.width + map.height) * 1.45)`).
     - **Piercing beam hit resolution** across every segment `s = 0..segments.length - 1`:
       - Segment `0` skips `tank.id` (shooter); reflected segments `s >= 1` CAN hit `tank.id` (self-kill).
       - Skips same-team allies when `teamByBotId` is active (`ownerTeam && targetTeam && ownerTeam === targetTeam && target.id !== tank.id`).
       - Each distinct tank is hit at most once per laser shot (earliest segment): if `target.shield`, triggers `shield_break` (absorbs beam hit, tank survives); else eliminates tank with `{ selfKill: target.id === tank.id, bounces: s, weapon: 'LASER', cause: 'bullet' }` (preserving `cause: 'bullet'` for full `battle-report.js` compatibility!).
       - Any armed mine intersected along any segment immediately detonates (`detonateMine`).
     - Pushes visual beam into active `laserBeams` list (decays over `28 ticks`):
       `{ id, ownerId: tank.id, color: tank.accentColor || '#e879f9', points: [{ x, y }, ...], bounces: actualBounces, ttlTicks: 28, maxTtlTicks: 28 }`
     - Emits events:
       - `{ type: 'shoot', botId: tank.id, weapon: 'LASER', x: tank.x, y: tank.y }`
       - `{ type: 'laser_beam', botId: tank.id, points, bounces: actualBounces, x: muzzleX, y: muzzleY }`
       - Public event: `{ type: 'shot_fired', tick, botId: tank.id, weapon: 'LASER', x: tank.x, y: tank.y }`.
4. **`MINE`**: drops proximity mine immediately (45 ticks arm, 26px trigger, 42px blast, 95px enemy visibility).
5. **`OVERDRIVE`** (NEW): instant pickup buff setting `tank.overdriveTicks = 300` (5s at 60 TPS):
   - Forward & reverse speed multiplied by `1.45`, turn speed multiplied by `1.35`, fire cooldown multiplied by `0.6` (min `6` ticks).
   - Exposed on `state.me.overdriveTicks`, `state.enemies[i].overdriveTicks`, and snapshot `tanks[i].overdriveTicks`.
6. **`HOMING`** (NEW): pickup sets `tank.specialWeapon = 'HOMING'` (single-use).
   - Fires guided projectile `{ kind: 'HOMING', speed: cfg.bulletSpeed * 0.88, maxBounces: Math.min(3, cfg.maxBounces), radius: 4.5, refundsAmmo: true }`.
   - Every tick while alive, smoothly steers velocity angle toward nearest alive enemy tank (excluding same-team allies) at up to `2.35 rad/s` (`HOMING_TURN_RATE`).
   - Emits `{ type: 'shoot', botId: tank.id, weapon: 'HOMING', x: tank.x, y: tank.y }` and public `shot_fired`.
7. **`EMP`** (NEW): instant activation on pickup (`EMP_RADIUS = 165`):
   - Vaporizes all enemy bullets (non-owner, non-teammate) within `165px` (refunding their owners' ammo cleanly).
   - Disarms/removes enemy mines within `165px` (emits `emp_clear` or clears cleanly).
   - Adds `+45 ticks` weapon jam (`fireCooldown = Math.max(fireCooldown, 45)`) to enemy tanks within `165px`.
   - Pushes visual pulse into `empPulses` (decays over `22 ticks`): `{ id, ownerId: tank.id, x: tank.x, y: tank.y, radius: 165, ttlTicks: 22, maxTtlTicks: 22 }`.
   - Emits `{ type: 'emp_pulse', botId: tank.id, x: tank.x, y: tank.y, radius: 165, clearedBullets, clearedMines }` and public `{ type: 'emp_pulse', tick, botId: tank.id, x: tank.x, y: tank.y, radius: 165 }`.

### 1.2 Team Clash & Mutator Config Hooks (`createBoutSimulation`)
- Optional `config.teamByBotId`: `Record<string, 'red' | 'blue'> | null`
  - Each tank gets `team: teamByBotId?.[id] || null` in snapshots, `state.me.team`, `state.enemies[i].team`, and `state.allies` (array of alive same-team teammates excluding self, always present as `[]` in non-team modes).
  - `state.enemies` excludes same-team teammates when `teamByBotId` is active.
  - Bullets, laser beams, mines, and EMP do not damage same-team teammates (`ownerId !== targetId && ownerTeam === targetTeam`).
  - Team win condition: triggers aftermath when alive tanks belong to `<= 1` team; `getResult()` adds `winnerTeam: 'red' | 'blue' | null`.
- Optional `config.startWithShield`: boolean (default `false`; if `true`, all tanks spawn with `shield = true`).
- Optional `config.crateWeights`: optional `Record<string, number>` weighting crate random rolls (default equal weights across all 7 kinds).

### 1.3 Snapshot & Public Rules Additions
- `getSnapshot()` adds `laserBeams: Array<...>` and `empPulses: Array<...>`, and each tank includes `overdriveTicks` and `team`.
- `buildPublicRules(cfg)` adds 5 frozen keys:
  - `laserBounces: 4`
  - `overdriveTicks: 300`
  - `overdriveSpeedMultiplier: 1.45`
  - `empRadius: 165`
  - `homingTurnRate: 2.35`
- `src/shared/bot-api-spec.js` MUST document all 5 new `RULES_DOC` keys and new `STATE_SCHEMA` fields (`me.overdriveTicks`, `me.team`, `enemies[].overdriveTicks`, `enemies[].team`, `allies`) so `tests/bot-api-spec.test.js` strict bidirectional parity passes 100%!

---

## 2. 7 Tournament Modes & Random Mutators (`src/server/arena-room.js`)

`VALID_MODES = new Set(['free_for_all', 'duel_bracket', 'king_of_hill', 'round_robin', 'elimination_royale', 'bounty_blitz', 'team_clash'])`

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
1. **`free_for_all`** (enhanced): tracks `roundHistory`, optional `activeMutator`.
2. **`duel_bracket`** (enhanced): keeps exact Round-0 BYE auto-advance (`rounds.length === 2` for 3 bots!), adds `tieBreakReason`, `durationTicks`, `winWeapon` on completed matches.
3. **`king_of_hill`** (enhanced): keeps `kingState.queueBotIds` intact, adds `kingState.bountyPoints` (= current `streak`; dethroning the king grants `+bountyPoints` bonus score to the slayer!), `kingState.queueBots` (`[{ id, name, color }]`), and `kingState.history` (`[{ round, kingName, challengerName, winnerName, dethroned, bountyAwarded }]`).
4. **`round_robin`** (NEW): 1v1 circle-method schedule across all enabled bots (up to `Math.min(allPairs.length, Math.max(settings.totalRounds * 2, 15))` or all pairs when `<= 15`). Points: Win = 3, Draw = 1, Loss = 0. `series.robinState = { matches: [{ matchId, botA, botB, winnerId, winnerName, isDraw, status }], currentMatchId, standings: [{ id, name, color, played, wins, draws, losses, kills, points }] }`.
5. **`elimination_royale`** (NEW): all enabled bots start alive (`series.royaleState = { aliveBotIds, eliminatedBots: [{ id, name, color, eliminatedRound, deathCause }] }`). After every round, the worst-placed participant (1st eliminated / lowest survivalTicks) is eliminated from `aliveBotIds` until 1 champion remains! Sudden death accelerates slightly each round (`max(8, suddenDeathSeconds - round*1.5)`).
6. **`bounty_blitz`** (NEW): high-chaos FFA with fast power-ups (`powerupIntervalTicks: 95`, `maxPowerupsOnField: 6`, `maxBounces: Math.max(8, settings.maxBounces)`), automatic per-round random mutator, and **Bounty Leader (`series.bountyState = { leaderBotId, leaderName, leaderColor, bountyBonus: 2 }`)** — eliminating the bounty leader awards `+2` extra bonus points!
7. **`team_clash`** (NEW): snake-drafts enabled bots into Red (`'red'`) vs Blue (`'blue'`) teams, passes `teamByBotId` to `createBoutSimulation`, awards `+1` team win point per bout (`series.teamState = { redScore, blueScore, redBots: [{ id, name, color }], blueBots: [{ id, name, color }], winnerTeam, roundWinners }`), and crowns the winning team after `totalRounds`!

---

## 3. Vector Power-Up Rendering, 4-Bounce Laser FX & Audio (`tactical-renderer.js`, `audio-synth.js`)
- `tactical-renderer.js`:
  - Replace text-label crate rendering with **pre-baked offscreen vector icon sprites** for all 7 kinds (`SHIELD`, `SCATTER`, `LASER`, `MINE`, `OVERDRIVE`, `HOMING`, `EMP`) inside octagonal chamfered holographic crates with rotating reticle corners.
  - When a tank holds `specialWeapon === 'LASER'`, trace and draw a **4-bounce dashed targeting sightline polyline** with reflection node diamonds!
  - Render `snap.laserBeams` as 3-layer glowing neon zigzag polylines (outer bloom + mid beam + white-hot core + vertex star flares) with micro-shake on fresh `laser_beam` events.
  - Render `snap.empPulses` as expanding double concentric electric-blue shockwaves with arc sparks.
  - Render `OVERDRIVE` tanks (`overdriveTicks > 0`) with golden speed aura + twin flame trails, `HOMING` missiles with directional nose + lock-on ring, and `team` tanks (`'red'` / `'blue'`) with team-colored outer ring accents.
- `audio-synth.js`:
  - Add `playEmpPulse()`, `playOverdrive()`, enhance `playShoot('LASER')` (prism zap + shimmer), and add `playShoot('HOMING')`.

---

## 4. Arena Broadcast UI (`arena.html`, `arena.css`, `arena-view.js`, `workbench.js`)
- `#settings-dialog` `<fieldset><legend>赛制模式</legend>` uses `<select id="cfg-mode-select" name="mode">` for all 7 modes (per `forms` 6+ decision matrix!) + live `#mode-rule-hint` + `<input type="checkbox" id="cfg-random-mutators" name="randomMutators">`.
- `#mutator-banner` floating pill in `.hud-top-center` (hidden when `series.activeMutator` is null).
- Dedicated tournament cards in `#panel-standings`:
  - `#duel-bracket-card` (enhanced)
  - `#king-hill-card` (enhanced with bounty badge, queue chips, recent history)
  - `#round-robin-card` + `#round-robin-body`
  - `#royale-card` + `#royale-body`
  - `#team-clash-card` + `#team-clash-body`
  - `#bounty-blitz-card` + `#bounty-blitz-body`
- Sync `MODE_LABELS` across `arena-view.js` and `workbench.js` for all 7 modes.
