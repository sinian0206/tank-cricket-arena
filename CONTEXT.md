# Tank Cricket Arena

A LAN multiplayer programmable tank combat arena where participants author autonomous combatant scripts, test them in private sparring, and wager virtual currency on live tournament bouts.

## Language

**Cricket**:
An autonomous programmable tank combatant controlled by a participant-authored or built-in decision script.
_Avoid_: Player character, AI agent, drone

**Bout**:
A single timed match inside one maze arena between two or more Crickets, ending when at most one survivor remains after the aftermath window or when the clock expires.
_Avoid_: Game, skirmish, session

**MatchSeries**:
A scheduled sequence of Bouts governed by a tournament format such as free-for-all, single-elimination duel bracket, or king-of-the-hill.
_Avoid_: Season, league, campaign

**CellMaze**:
A rectangular grid arena bounded by an unbroken outer perimeter with internal wall segments removed selectively to preserve connectivity and tactical loops.
_Avoid_: Level, board, dungeon

**RicochetBullet**:
A projectile fired by a Cricket that reflects specularly off CellMaze walls up to a bounce limit and can strike either opponents or its own shooter after a brief launch grace period.
_Avoid_: Shell, missile, projectile

**Crate**:
A temporary power-up pickup spawned on an open cell center that grants a defensive shield or specialized firing mode on contact.
_Avoid_: Loot box, drop, item

**SuddenDeath**:
The late-bout hazard phase in which an inward-shrinking boundary damages Crickets caught outside the safe zone.
_Avoid_: Overtime, storm, shrink ring

**BrainOverlay**:
An optional visual debugging layer rendered over the arena showing each Cricket's emitted targeting rays, planned waypoints, and threat geometry.
_Avoid_: Gizmo, HUD trace, wireframe

**AftermathWindow**:
The brief post-elimination grace interval after at most one Cricket remains standing, allowing in-flight projectiles to resolve mutual knockouts into a draw.
_Avoid_: Cooldown, buffer, overtime

**Wager**:
A stake of virtual arena currency placed on a Cricket before combat begins and settled proportionally upon bout resolution.
_Avoid_: Bet ticket, chip, gamble

**Award**:
A post-bout honorary title granted from observed combat metrics such as multi-bounce hits, self-eliminations, close dodges, or missed shots.
_Avoid_: Achievement, medal, trophy

**BotApiSpec**:
The single-source-of-truth specification module (`src/shared/bot-api-spec.js`) defining public `state` fields, `utils` signatures, `rules` keys, action schema, pitfalls, and strategy tips used to generate LLM prompts and render the API reference dialog.
_Avoid_: Prompt template blob, hardcoded docs

**BattleReport**:
A structured post-bout or post-benchmark diagnostic artifact (`buildBattleReport` and `formatReportForAi`) combining survival/combat telemetry, death causes, rule context, and actionable Chinese improvement insights for human review or iterative AI code refinement.
_Avoid_: Raw log, crash dump

**BotBenchmark**:
A deterministic multi-seed free-for-all evaluation harness (`runBotBenchmark` and `bench-bot.js`) measuring a candidate Cricket script against baseline opponents across win rate, average placement, K/D, accuracy, decision latency, and error count.
_Avoid_: Unit test, smoke check

**IndependentTurret**:
The gyro-stabilized world-space turret heading (`turretAngle`, `turretTurnSpeed`) decoupled from hull orientation (`angle`), controlled via `turretTurn` or `aimAngle` with automatic legacy hull-tracking fallback when omitted.
_Avoid_: Fixed barrel, gimbal lock

**HostAccount**:
A host-disk-persisted player profile (`data/arena-store.json`) storing multi-tank garage slots, optional PIN hash, and deployed Cricket ownership so changing LAN IP addresses or browsers never loses saved tanks.
_Avoid_: Cookie session, ephemeral browser draft
