# 0002: Bot API v2 Composable Primitives, Single-Source Spec, and AI Feedback Loop

- Status: accepted

## Context

In Bot API v1, participant scripts received raw arena snapshots without explicit physics rules (`tankSpeed`, `bulletSpeed`, `selfHitGraceTicks`, `suddenDeathStartTick`), had no timed intercept or bullet-trajectory primitives, lacked per-cell maze distance fields and CPU budget introspection, and depended on a hand-maintained prompt string and static HTML reference table that drifted from simulation behavior. In addition, players iterating on bot scripts with external LLMs lacked structured post-bout telemetry explaining why a bot lost (self-kills, wall sticking, ricochet deaths, missed moving shots, or tick-budget overruns).

## Decision

1. **Composable tactical primitives over one-call autopilots**: Extend `state` with frozen `state.rules`, cell coordinates, `bulletsInFlight`, `isMine`/`canHitOwner`, `aliveCount`, and `recentEvents`, and extend `utils` (`src/shared/geometry-utils.js`) with timed ballistics (`simulateBullet`, `leadShot`), position-parameterized threat queries (`threatAt`), cached maze distance fields (`mazeDistanceField`, `findPath`, `pathDistance`), ray clearance (`wallDistance`), and host-driven budget introspection (`budgetLeft()` + non-enumerable `__beginTick(budgetMs)`). All v1 fields and methods remain backward-compatible, and `geometry-utils.js` stays strictly import-free so it executes safely inside isolated `node:vm` contexts without exposing host functions.
2. **Single-source API specification (`src/shared/bot-api-spec.js`)**: Centralize `BOT_API_VERSION`, `RULES_DOC`, `STATE_SCHEMA`, `UTILS_SPEC`, `ACTION_SCHEMA`, `PITFALLS`, and `STRATEGY_TIPS` in one shared module. Both `buildAiPromptText(options)` in `src/shared/builtin-bots.js` and the Workbench `#api-dialog` render dynamically from this specification, backed by automated schema-parity tests against `createArenaUtils()` and `buildPublicRules(DEFAULT_SIM_CONFIG)`.
3. **Closed-loop diagnostics and multi-seed benchmarking**: Provide deterministic multi-seed evaluation (`src/shared/bot-benchmark.js` and `scripts/bench-bot.js`) and structured bout diagnostics (`src/shared/battle-report.js`) mapping simulation telemetry (`deathCause`, `wallStuckTicks`, `shotsExpired`, `placement`) and worker timing (`avgDecisionMs`, `overBudgetCount`, `errors`) into actionable Chinese feedback and copy-ready AI refinement prompts.

## Consequences

- Any addition or change to `createArenaUtils()` or `buildPublicRules()` triggers an immediate consistency test failure in `tests/bot-api-spec.test.js` until `bot-api-spec.js` is updated, eliminating prompt/UI/code drift.
- Prompt generation reflects custom room rule overrides (`maxAmmo`, `maxBounces`, `tankSpeed`, `mazeScale`) dynamically while preserving a stable 4-bot `BUILTIN_BOTS` v1 baseline for deterministic regression benchmarking.
- Because `geometry-utils.js` computes `budgetLeft()` via a VM-local clock and receives only a plain numeric budget from `__beginTick`, VM isolation invariants from ADR 0001 remain intact.
