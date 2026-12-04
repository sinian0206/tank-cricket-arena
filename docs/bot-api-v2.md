# Bot API v2 Contract (Wave 5)

Status: frozen interface contract. All changes are **additive**: every v1 field, util, worker message and return shape stays backward compatible, so existing uploaded bots keep working.

Principle: give bots **composable primitives** (physics constants, timed ballistics, intercept math, maze distance fields, threat queries), never a one-call autopilot, so strategies stay diverse. Never expose hidden info (other bots' `memory` or code).

## 1. `state` v2 — owner `src/shared/simulation.js`
### 1.1 `state.rules` (frozen, built once per bout)
`export function buildPublicRules(cfg)` (pure; returns a frozen object). `getPublicStateForBot` attaches the same frozen object as `state.rules`. Keys:

| key | unit | meaning |
|---|---|---|
| `apiVersion` | – | always `2` |
| `tps` | tick/s | simulation rate |
| `decisionIntervalTicks` | tick | `onTick` cadence (`botDecisionInterval`) |
| `tankRadius` | px | tank hit radius |
| `tankSpeed` | px/s | forward speed at `throttle = 1` |
| `reverseSpeed` | px/s | reverse speed at `throttle = -1` |
| `turnSpeed` | rad/s | turn rate at `turn = ±1` |
| `maxAmmo` | rounds | max own bullets alive at once |
| `fireCooldownTicks` | tick | min ticks between shots |
| `bulletSpeed` | px/s | NORMAL/SCATTER bullet speed |
| `bulletRadius` | px | bullet radius |
| `maxBounces` | count | bounces before despawn |
| `bulletLifetimeTicks` | tick | bullet lifetime |
| `selfHitGraceTicks` | tick | own bullet cannot hit its shooter before this age |
| `laserSpeedMultiplier` | × | legacy compatibility constant (`2.1`) |
| `laserBounces` | count | LASER max wall reflections (`4`) |
| `laserChargeTicks` | tick | LASER locked telegraph charge duration (`15`) |
| `laserCooldownTicks` | tick | LASER post-discharge cooldown (`30`) |
| `laserMaxRange` | px | LASER max total path range (`null` = unlimited across all 4 bounces / 5 segments) |
| `laserHitRadius` | px | LASER core beam hit radius (`2.0`) |
| `scatterSpreadRad` | rad | angle between SCATTER pellets (real value from code) |
| `overdriveTicks` | tick | OVERDRIVE buff duration (`300`) |
| `overdriveSpeedMultiplier` | × | OVERDRIVE forward/reverse speed multiplier (`1.45`) |
| `empRadius` | px | EMP pulse shockwave radius (`165`) |
| `homingTurnRate` | rad/s | HOMING missile steering rate (`2.35`) |
| `ammoBoostTicks` | tick | AMMO_BOX rapid-reload duration (`300`, halves fire/laser cooldown) |
| `cloakTicks` | tick | CLOAK optical stealth duration (`270`, broken immediately on fire) |
| `cloakRevealRadius` | px | distance within which cloaked enemy tanks become visible (`115`) |
| `shockwaveRadius` | px | SHOCKWAVE kinetic parry & knockback radius (`155`) |
| `breacherSpeed` | px/s | BREACHER heavy high-explosive shell speed (`440`) |
| `breacherBlastRadius` | px | BREACHER detonation lethal AoE splash radius (`46`, shields absorb) |
| `warmupTicks` | tick | no-fire warmup |
| `totalTicks` | tick | bout length incl. warmup |
| `suddenDeathStartTick` | tick | safe zone starts shrinking (`totalTicks + 1` if disabled) |
| `mazeScale` | – | `compact`/`standard`/`spacious`/`colossal` |

### 1.2 Entity additions
- `state.me.cell` – `{ col, row }`; `state.me.bulletsInFlight` – number; `state.me.laserChargeTicks` – number; `state.me.overdriveTicks` – number; `state.me.cloakTicks` – number; `state.me.ammoBoostTicks` – number; `state.me.team` – faction ID or `null`.
- `state.enemies[i].cell` – `{ col, row }`; `state.enemies[i].bulletsInFlight` – number; `state.enemies[i].laserChargeTicks` – number; `state.enemies[i].overdriveTicks` – number; `state.enemies[i].cloakTicks` – number; `state.enemies[i].ammoBoostTicks` – number; `state.enemies[i].team` – faction ID or `null` (cloaked enemies beyond `cloakRevealRadius` are omitted).
- `state.allies` – array of alive same-team teammates (empty in non-team modes).
- `state.bullets[i].isMine` (`ownerId === me.id`); `state.bullets[i].canHitOwner` (`ageTicks >= selfHitGraceTicks`).
- `state.laserWarnings` – active locked 4-bounce unlimited-range laser telegraph lines.
- `state.aliveCount` – tanks alive including me.
- `state.recentEvents` – up to 16 public events since this bot's previous decision: `{ type, tick, ...publicFields }`.
  - Types: `kill`, `self_kill`, `shot_fired`, `laser_charge`, `powerup_collected`, `shield_break`, `emp_pulse`, `ammo_refill`, `cloak_engage`, `shockwave_pulse`, `breacher_blast`, `sudden_death`.

### 1.3 Result telemetry (`getResult().statsByBot[botId]`, added fields)
- `deathCause`: `null` or `{ cause: 'bullet'|'sudden_death', killerId, killerName, selfKill, bounces, weapon, tick }`.
- `wallStuckTicks`: ticks where `|throttle| > 0.3` but displacement < 15 % of expected.
- `distanceTraveled` (px).
- `shotsExpired`: own bullets despawned without hitting a tank.
- `placement` (1 = winner; ties share the better rank).

All existing stats fields are unchanged. Perf: 300 ticks × 8 tanks stays under the 350 ms benchmark.

## 2. `utils` v2 — owner `src/shared/geometry-utils.js`
`createArenaUtils(rngFn, options = {})` stays self-contained (zero imports, VM-safe).
- `options.now` defaults to the local realm's `performance.now` if defined, else `Date.now`.
- Never accept host functions inside the VM.

All v1 utils are unchanged. New members:

| member | signature → return |
|---|---|
| `API_VERSION` | `2` |
| `cellOf` | `(pos, map) → { col, row }` (clamped) |
| `cellCenter` | `(col, row, map) → { x, y }` |
| `wallDistance` | `(pos, angle, map, maxDist = map.width + map.height) → number` |
| `simulateBullet` | `(origin, angle, map, { speed, maxBounces, lifetimeTicks, horizonTicks = 120, tps = 60 }) → { points: [{x,y,tick}], segments: [{x1,y1,x2,y2,tickStart,tickEnd}], endTick }` |
| `leadShot` | `(me, target, map, { bulletSpeed, tps = 60, maxBounces = 0, avoidSelfHit = true, maxInterceptTicks = 240 }) → { angle, interceptTicks, aimPoint:{x,y}, bounces, path } \| null` |
| `threatAt` | `(pos, bullets, map, { horizonTicks = 40, radius = 13, selfId = null, tps = 60 }) → { bulletId, hitTick, incomingAngle } \| null` |
| `mazeDistanceField` | `(from, map) → { from:{col,row}, cols, rows, dist: Int32Array, at(col,row) }` (BFS over `openNeighbors`, `-1` = unreachable, LRU ≥ 64 per map) |
| `findPath` | `(from, to, map) → Array<{x,y}>` (next cell … target cell; `[]` if same cell or unreachable) |
| `pathDistance` | `(from, to, map) → number` (cells; `Infinity` if unreachable) |
| `budgetLeft` | `() → number` (ms left in this decision; `Infinity` if host never began a tick) |
| `__beginTick` | `(budgetMs) → void`, NON-enumerable (`Object.defineProperty`), called by hosts before each `onTick` |

Per-call target: < 0.3 ms on a `colossal` map with warm cache.

## 3. Runtime hooks — owners `src/server/sandbox-worker-thread.js`, `src/server/bot-sandbox.js`, `src/web/public/local-sandbox-worker.js`
- Hosts call `utils.__beginTick(tickBudgetMs)` right before each `onTick`. The server VM does this inside the bootstrap with a plain number (default 10 ms); the browser worker uses 10 ms.
- `local-sandbox-worker.js` telemetry:
  - Collect per bot `{ decisions, totalDecisionMs, maxDecisionMs, overBudgetCount, errors, firstError }`.
  - Attach `botTelemetry` (by bot id), `rules` and `result` (`sim.getResult()`) to the final `frame` where `finished === true`.
- New benchmark op, never mixed with stepping:
  - request `{ type:'benchmark', seq, draftBot, seeds = 8, mazeScale = 'standard', opponents = 'builtin' }`
  - progress `{ type:'benchmark_progress', seq, done, total }`
  - done `{ type:'benchmark_done', seq, summary, rounds }`
  - error `{ type:'benchmark_error', seq, error }`

## 4. Benchmark — owners `src/shared/bot-benchmark.js`, `scripts/bench-bot.js`
```js
export function runBotBenchmark({ candidate, opponents /* default BUILTIN_BOTS */, compile /* (code, botId) => (state, memory, utils) => action */, seeds = 8 /* count or number[] */, mazeScale = 'standard', config = {}, tickBudgetMs = 10, onProgress = null }) → { summary, rounds }
```
- One free-for-all bout per seed (deterministic).
- `rounds[i] = { seed, winnerId, placement, durationTicks, candidateStats, deathCause }`.
- `summary = { rounds, wins, draws, winRate, avgPlacement, kills, deaths, selfKills, shotsFired, shotsHit, accuracy, avgSurvivalSec, avgDecisionMs, maxDecisionMs, errors, score }`.
  - `score` is 0–100: win rate 45 %, placement 25 %, K/D 15 %, accuracy 10 %, error-free 5 %.
- A throwing decision counts as an error and the bot idles that turn.
- CLI: `node scripts/bench-bot.js <bot.js> [--seeds 20] [--scale standard] [--json] [--report]`.
  - Each bot runs in its own `node:vm` context with a per-call timeout.
  - `--report` prints `formatReportForAi(...)`.
  - `package.json` gets `"bench": "node scripts/bench-bot.js"`.

## 5. Battle report — owner `src/shared/battle-report.js`
```js
export function buildBattleReport({ result, botTelemetry = {}, rules, focusBotId, benchmark = null }) → { focusBotId, outcome: 'win'|'loss'|'draw', headline, metrics: { placement, kills, deaths, selfKills, accuracy, survivalSec, wallStuckSec, distanceTraveled, shotsExpired, avgDecisionMs, maxDecisionMs, overBudgetCount, errors }, deathCause, perBot: [{ id, name, placement, kills, deaths, accuracy }], insights: [{ severity: 'critical'|'warn'|'info', code, message, suggestion }] }
export function formatReportForAi(report, { code = '', promptVersion = 2 } = {}) → string
```
Insight codes (Chinese message; each suggestion names a concrete v2 util):

| code | trigger / suggestion |
|---|---|
| `SELF_KILL` | → `simulateBullet`/`avoidSelfHit` |
| `DIED_TO_RICOCHET` | → `threatAt` with a longer horizon |
| `DIED_TO_DIRECT_SHOT` | – |
| `DIED_IN_SUDDEN_DEATH` | → `findPath` to the safe-zone center |
| `WALL_STUCK` | > 3 s → `findPath`/`wallDistance` |
| `LOW_ACCURACY` | < 15 % with ≥ 5 shots → `leadShot` |
| `NEVER_FIRED` | – |
| `OVER_BUDGET` | → `budgetLeft` |
| `RUNTIME_ERRORS` | – |
| `PASSIVE_SURVIVOR` | – |
| `BENCH_LOW_WIN_RATE` | benchmark win rate too low |

`formatReportForAi` returns Markdown with:
- the task instruction (keep the `function onTick(state, memory, utils)` signature; fix critical insights first);
- a metrics table, the insights and the death cause;
- an optional benchmark summary;
- the current code in a fenced block.

## 6. Prompt & spec — owners `src/shared/bot-api-spec.js`, `src/shared/builtin-bots.js`
- `bot-api-spec.js` is the single doc source:
  - `BOT_API_VERSION`;
  - `RULES_DOC` (key → `{ unit, desc }` for every `buildPublicRules` key);
  - `STATE_SCHEMA` `[{ path, type, desc, since }]`;
  - `UTILS_SPEC` `[{ name, signature, returns, desc, since }]` covering every enumerable `createArenaUtils()` member;
  - `ACTION_SCHEMA`, `PITFALLS`, `STRATEGY_TIPS`.
- `buildAiPromptText(options = {})`:
  - Generated from the spec plus `buildPublicRules({ ...DEFAULT_SIM_CONFIG, ...options.rules })`.
  - Still contains `onTick`, `findBounceShot` and `predictIncomingBullet`.
  - Embeds one strong v2 reference strategy.
- `BUILTIN_BOTS` is unchanged (stable baseline, length 4). `STARTER_TEMPLATES` stays length 4 and may use v2 utils.
- A consistency test fails if any util, state field or rule key exists in code but is not in the spec, or vice versa.
