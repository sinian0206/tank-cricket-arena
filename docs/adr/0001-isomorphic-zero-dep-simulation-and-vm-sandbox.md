# 0001: Isomorphic Zero-Dependency Simulation and Isolated VM Sandbox

- Status: accepted

## Context

Tank Cricket Arena runs deterministic tank bouts on a LAN host (`src/server`) while also letting participants spar locally offline in their browser (`src/web/public`) and replay recorded bouts identically on the broadcast screen. In addition, participant-submitted scripts execute on the host machine and must be prevented from freezing the event loop or escaping into Node.js host APIs. External package installation (`npm install`) is unavailable because the arena targets zero-setup offline LAN execution.

## Decision

1. **Isomorphic zero-dependency shared core (`src/shared/*.js`)**: All PRNG, maze generation, geometry utilities, simulation physics, and built-in bot templates use standard ES modules with zero `node:*` imports and only relative `./*.js` imports so the exact same files run in Node.js, browser `<script type="module">`, and browser Web Workers.
2. **Self-contained geometry toolbox (`src/shared/geometry-utils.js`)**: `geometry-utils.js` contains zero external imports so the server sandbox can strip its `export` keyword and evaluate `createArenaUtils` directly inside an isolated `node:vm` context, ensuring `utils` objects originate from VM intrinsics rather than host prototypes.
3. **Defense-in-depth script isolation**: Server-side bot execution runs inside `node:worker_threads` backed by `node:vm` (`Object.create(null)` context) with JSON-serialized state boundaries, per-tick timeouts, and strike-based overheating. Client-side private sparring runs inside a dedicated browser Web Worker guarded by a main-thread watchdog timer.

## Consequences

- Browser pages can import `/shared/*.js` directly from the static HTTP server without a bundler or transpile step.
- `geometry-utils.js` must remain strictly import-free; any helper it needs must live inside that file.
- Bot scripts cannot reference Node.js globals, DOM APIs, or shared mutable host objects, guaranteeing deterministic parity between server bouts and client sparring.
