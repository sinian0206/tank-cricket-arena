# Preserved 3-to-2 WebGL2 Miniature Diorama Assets

This directory archives the self-contained, zero-dependency WebGL2 cel-shaded miniature diorama rendering stack for future reuse, experimental modes, or standalone 3D showcase views.

The active game renderer in `../tactical-renderer.js` uses the crisp top-down Canvas 2D engine, while these three ES modules remain intact, offline-safe (zero external URLs, zero `node:*` imports), and directly importable in both browsers and Node.js ESM tests.

## Files

- **`diorama-math.js`** — Column-major `Float32Array` 4x4/3x3 matrix and vector math (`mat4TRS`, `mat4Ortho`, `mat4LookAt`, `mat3NormalFromMat4`), world-to-screen projection (`projectWorldToScreen`), and damped 3rd-person orbit/pan/zoom diorama camera presets (`CAMERA_PRESETS`, `createDioramaCamera`).
- **`diorama-meshes.js`** — Pure procedural 3D geometry generator (`Float32Array` positions, face normals, welded `smoothNormals`, material-masked vertex colors, UVs, and `Uint32Array` indices):
  - 8 miniature tank styles (`TANK_STYLE_IDS`: `vanguard`, `colossus`, `viper`, `mortar`, `prism`, `diesel`, `shogun`, `aegis`)
  - 10 tactical power-up crates (`POWERUP_CRATE_IDS`)
  - 6 themed architectural plinths, destructible cover wall meshes, animated environment props, and 16 combat/weather FX primitives
- **`diorama-gl-engine.js`** — Zero-dependency WebGL2 NPR cel-shaded renderer (`createDioramaGlEngine`) with real-time directional shadow mapping, 3-band stepped toon shading, inverted-hull ink outlines, 3 graphics quality tiers (`QUALITY_PRESETS`: `high`, `balanced`, `fast`), zero-GC pre-allocated draw pools, and a 2.5D projected Canvas 2D fallback.

## Reuse Notes

All cross-module imports inside this folder use local relative paths (`./diorama-math.js`, `./diorama-meshes.js`), so the directory is self-contained and can be imported directly from browser modules served under `/assets-3d/` or tested via Node ESM.
