import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CAMERA_LIMITS,
  CAMERA_PRESETS,
  createDioramaCamera,
  mat3NormalFromMat4,
  mat4Create,
  mat4Invert,
  mat4LookAt,
  mat4Multiply,
  mat4Ortho,
  mat4Perspective,
  mat4RotationY,
  mat4Scale,
  mat4TRS,
  projectWorldToScreen,
  simAngleToWorldYaw,
  simToWorld,
  vec3Cross,
  vec3Dot,
  vec3Length,
  vec3Normalize,
} from '../src/web/public/assets-3d/diorama-math.js';
import {
  DESTRUCTIBLE_WALL_MATERIALS,
  MATERIAL_MASK,
  MeshBuilder,
  POWERUP_CRATE_IDS,
  TANK_STYLE_IDS,
  buildAnimatedPropMeshes,
  buildDestructibleWallMeshes,
  buildDioramaArchitectureMesh,
  buildDioramaPlinth,
  buildFxPrimitives,
  buildPowerupCrateMeshes,
  buildTankStyleMeshes,
  extractAnimatedProps,
  parseColorRGB,
} from '../src/web/public/assets-3d/diorama-meshes.js';
import {
  DIORAMA_THEME_PALETTES,
  QUALITY_PRESETS,
  parseHexRgb,
  resolveQualityPreset,
} from '../src/web/public/assets-3d/diorama-gl-engine.js';
import {
  CRATE_KIND_IDS,
  TANK_CHASSIS_STYLE_IDS,
  TANK_TREAD_STYLE_IDS,
  createTacticalRenderer,
} from '../src/web/public/tactical-renderer.js';
import { MAP_STYLES, MAP_THEMES, generateMaze } from '../src/shared/maze.js';
import {
  TANK_CHASSIS_STYLES,
  TANK_TREAD_STYLES,
  VALID_CHASSIS_STYLES,
  VALID_TREAD_STYLES,
  getChassisStyleMeta,
  getTreadStyleMeta,
  normalizeChassisStyle,
  normalizeOptionalHexColor,
  normalizeTreadStyle,
  resolveChassisStyle,
  resolveTreadStyle,
} from '../src/shared/factions.js';
import { CRATE_KINDS } from '../src/shared/simulation.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../src/web/public');
const ASSETS_3D_DIR = path.join(PUBLIC_DIR, 'assets-3d');

const VALID_MATERIAL_MASKS = new Set(Object.values(MATERIAL_MASK));

/**
 * Validates that a procedural 3D mesh conforms to WebGL2 buffer invariants:
 * finite attributes, unit-length face normals & welded smoothNormals, valid
 * material masks, in-range triangle indices, and coherent bounding box.
 *
 * @param {object} mesh
 * @param {string} label
 */
function assertValidMesh(mesh, label) {
  assert.ok(mesh && typeof mesh === 'object', `${label}: mesh object missing`);
  assert.ok(mesh.positions instanceof Float32Array, `${label}: positions must be Float32Array`);
  assert.ok(mesh.normals instanceof Float32Array, `${label}: normals must be Float32Array`);
  assert.ok(mesh.smoothNormals instanceof Float32Array, `${label}: smoothNormals must be Float32Array`);
  assert.ok(mesh.colors instanceof Float32Array, `${label}: colors must be Float32Array`);
  assert.ok(mesh.uvs instanceof Float32Array, `${label}: uvs must be Float32Array`);
  assert.ok(
    mesh.indices instanceof Uint32Array || mesh.indices instanceof Uint16Array,
    `${label}: indices must be Uint32Array or Uint16Array`
  );

  assert.ok(mesh.vertexCount > 0, `${label}: vertexCount must be > 0`);
  assert.ok(mesh.indexCount > 0, `${label}: indexCount must be > 0`);
  assert.equal(mesh.indexCount % 3, 0, `${label}: indexCount must be a multiple of 3`);
  assert.equal(mesh.positions.length, mesh.vertexCount * 3, `${label}: positions length mismatch`);
  assert.equal(mesh.normals.length, mesh.vertexCount * 3, `${label}: normals length mismatch`);
  assert.equal(mesh.smoothNormals.length, mesh.vertexCount * 3, `${label}: smoothNormals length mismatch`);
  assert.equal(mesh.colors.length, mesh.vertexCount * 4, `${label}: colors length mismatch`);
  assert.equal(mesh.uvs.length, mesh.vertexCount * 2, `${label}: uvs length mismatch`);
  assert.equal(mesh.indices.length, mesh.indexCount, `${label}: indices length mismatch`);

  for (let i = 0; i < mesh.vertexCount; i += 1) {
    const px = mesh.positions[i * 3];
    const py = mesh.positions[i * 3 + 1];
    const pz = mesh.positions[i * 3 + 2];
    assert.ok(
      Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz),
      `${label}: non-finite position at vertex ${i}`
    );

    const nx = mesh.normals[i * 3];
    const ny = mesh.normals[i * 3 + 1];
    const nz = mesh.normals[i * 3 + 2];
    const nLen = Math.hypot(nx, ny, nz);
    assert.ok(
      Number.isFinite(nLen) && Math.abs(nLen - 1) < 1e-3,
      `${label}: normal at vertex ${i} not unit length (${nLen})`
    );

    const sx = mesh.smoothNormals[i * 3];
    const sy = mesh.smoothNormals[i * 3 + 1];
    const sz = mesh.smoothNormals[i * 3 + 2];
    const sLen = Math.hypot(sx, sy, sz);
    assert.ok(
      Number.isFinite(sLen) && Math.abs(sLen - 1) < 1e-3,
      `${label}: smoothNormal at vertex ${i} not unit length (${sLen})`
    );

    const r = mesh.colors[i * 4];
    const g = mesh.colors[i * 4 + 1];
    const b = mesh.colors[i * 4 + 2];
    const mask = mesh.colors[i * 4 + 3];
    assert.ok(
      Number.isFinite(r) &&
        Number.isFinite(g) &&
        Number.isFinite(b) &&
        r >= -1e-4 &&
        r <= 1.0001 &&
        g >= -1e-4 &&
        g <= 1.0001 &&
        b >= -1e-4 &&
        b <= 1.0001,
      `${label}: invalid RGB color at vertex ${i}: [${r}, ${g}, ${b}]`
    );
    assert.ok(VALID_MATERIAL_MASKS.has(mask), `${label}: invalid materialMask ${mask} at vertex ${i}`);

    const u = mesh.uvs[i * 2];
    const v = mesh.uvs[i * 2 + 1];
    assert.ok(Number.isFinite(u) && Number.isFinite(v), `${label}: non-finite UV at vertex ${i}`);
  }

  for (let i = 0; i < mesh.indexCount; i += 1) {
    const idx = mesh.indices[i];
    assert.ok(
      Number.isInteger(idx) && idx >= 0 && idx < mesh.vertexCount,
      `${label}: index ${idx} at offset ${i} out of range [0, ${mesh.vertexCount - 1}]`
    );
  }

  assert.ok(
    mesh.bounds && Array.isArray(mesh.bounds.min) && Array.isArray(mesh.bounds.max),
    `${label}: bounds missing`
  );
  for (let axis = 0; axis < 3; axis += 1) {
    assert.ok(
      Number.isFinite(mesh.bounds.min[axis]) && Number.isFinite(mesh.bounds.max[axis]),
      `${label}: non-finite bounds`
    );
    assert.ok(
      mesh.bounds.min[axis] <= mesh.bounds.max[axis] + 1e-6,
      `${label}: bounds min > max on axis ${axis}`
    );
  }
}

/**
 * Creates a headless Canvas2D stub that tracks draw operations and validates that no
 * numeric coordinate or radius argument is NaN/Infinity during 2D tactical rendering.
 *
 * @param {number} [width=960]
 * @param {number} [height=600]
 */
function createMockCanvas2d(width = 960, height = 600) {
  let drawOps = 0;
  let invalidNumericArgs = 0;
  const gradStub = { addColorStop() {} };

  function checkFiniteNums(...nums) {
    for (const n of nums) {
      if (typeof n === 'number' && !Number.isFinite(n)) {
        invalidNumericArgs += 1;
      }
    }
  }

  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    shadowBlur: 0,
    shadowColor: 'transparent',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    setTransform(...args) { checkFiniteNums(...args); },
    translate(x, y) { checkFiniteNums(x, y); },
    rotate(a) { checkFiniteNums(a); },
    scale(x, y) { checkFiniteNums(x, y); },
    beginPath() {},
    closePath() {},
    moveTo(x, y) { checkFiniteNums(x, y); },
    lineTo(x, y) { checkFiniteNums(x, y); },
    quadraticCurveTo(cpx, cpy, x, y) { checkFiniteNums(cpx, cpy, x, y); },
    bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x, y) { checkFiniteNums(cp1x, cp1y, cp2x, cp2y, x, y); },
    arc(x, y, r, s, e) { checkFiniteNums(x, y, r, s, e); },
    arcTo(x1, y1, x2, y2, r) { checkFiniteNums(x1, y1, x2, y2, r); },
    ellipse(x, y, rx, ry, rot, s, e) { checkFiniteNums(x, y, rx, ry, rot, s, e); },
    rect(x, y, w, h) { checkFiniteNums(x, y, w, h); },
    roundRect(x, y, w, h) { checkFiniteNums(x, y, w, h); },
    clip() {},
    setLineDash() {},
    fill() { drawOps += 1; },
    stroke() { drawOps += 1; },
    fillRect(x, y, w, h) { checkFiniteNums(x, y, w, h); drawOps += 1; },
    strokeRect(x, y, w, h) { checkFiniteNums(x, y, w, h); drawOps += 1; },
    clearRect(x, y, w, h) { checkFiniteNums(x, y, w, h); },
    fillText(_t, x, y) { checkFiniteNums(x, y); drawOps += 1; },
    strokeText(_t, x, y) { checkFiniteNums(x, y); drawOps += 1; },
    drawImage(_img, ...args) { checkFiniteNums(...args); drawOps += 1; },
    measureText(text) { return { width: String(text || '').length * 7 }; },
    createLinearGradient(x0, y0, x1, y1) { checkFiniteNums(x0, y0, x1, y1); return gradStub; },
    createRadialGradient(x0, y0, r0, x1, y1, r1) { checkFiniteNums(x0, y0, r0, x1, y1, r1); return gradStub; },
  };

  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getDrawOps: () => drawOps,
    getInvalidNumericArgs: () => invalidNumericArgs,
    getBoundingClientRect() {
      return { left: 0, top: 0, width, height, right: width, bottom: height };
    },
    getContext(kind) {
      return kind === '2d' ? ctx : null;
    },
  };
}

describe('Standby assets-3d/diorama-math.js 3D linear algebra, projection, and tabletop orbit camera', () => {
  it('enforces right-handed Y-up coordinate & tank heading rotation conventions', () => {
    const world = simToWorld(390, 270, 780, 540, 12);
    assert.deepEqual([...world], [0, 12, 0]);

    const corner = simToWorld(780, 540, 780, 540, 0);
    assert.deepEqual([...corner], [390, 0, 270]);

    // Tank local nose (+1, 0, 0) rotated by Ry(-simAngle) must map to (cos(simAngle), 0, sin(simAngle))
    for (const simAngle of [0, Math.PI * 0.25, Math.PI * 0.5, -Math.PI * 0.75, Math.PI]) {
      const ry = simAngleToWorldYaw(simAngle);
      const rot = mat4RotationY(ry);
      assert.ok(Math.abs(rot[0] - Math.cos(simAngle)) < 1e-6, `X mismatch for angle ${simAngle}`);
      assert.ok(Math.abs(rot[1]) < 1e-6);
      assert.ok(Math.abs(rot[2] - Math.sin(simAngle)) < 1e-6, `Z mismatch for angle ${simAngle}`);
    }

    const trs = mat4TRS(15, -8, 24, 0.2, -0.6, 0.15, 2, 1.5, 0.75);
    const inv = mat4Invert(trs);
    assert.ok(inv, 'non-singular TRS matrix must invert');
    const prod = mat4Multiply(trs, inv);
    const ident = mat4Create();
    for (let i = 0; i < 16; i += 1) {
      assert.ok(Math.abs(prod[i] - ident[i]) < 1e-4, `M * M^-1 entry ${i} drifted: ${prod[i]}`);
    }

    const singular = mat4Scale(1, 0, 1);
    assert.equal(mat4Invert(singular), null);

    const scaled = mat4Scale(2, 0.5, 4);
    const nMat = mat3NormalFromMat4(scaled);
    assert.ok(Math.abs(nMat[0] - 0.5) < 1e-5);
    assert.ok(Math.abs(nMat[4] - 2.0) < 1e-5);
    assert.ok(Math.abs(nMat[8] - 0.25) < 1e-5);

    const ortho = mat4Ortho(-100, 100, -100, 100, 1, 500);
    assert.ok(Number.isFinite(ortho[0]) && ortho[15] === 1);
    const cross = vec3Cross([1, 0, 0], [0, 1, 0]);
    assert.deepEqual([...cross], [0, 0, 1]);
    assert.equal(vec3Dot(vec3Normalize([3, 4, 0]), [0.6, 0.8, 0]).toFixed(5), '1.00000');
    assert.equal(vec3Length([0, 3, 4]), 5);
  });

  it('defines diorama, hero, and topdown camera presets and clamps orbit/pan/zoom bounds', () => {
    assert.deepEqual(Object.keys(CAMERA_PRESETS).sort(), ['diorama', 'hero', 'topdown']);
    assert.ok(CAMERA_PRESETS.hero.pitch < CAMERA_PRESETS.diorama.pitch);
    assert.ok(CAMERA_PRESETS.diorama.pitch < CAMERA_PRESETS.topdown.pitch);

    const cam = createDioramaCamera({ preset: 'diorama', arenaRadius: 400 });
    const initial = cam.getState();
    assert.equal(initial.preset, 'diorama');
    assert.ok(Math.abs(initial.yaw - CAMERA_PRESETS.diorama.yaw) < 1e-6);

    cam.setPreset('hero', true);
    assert.equal(cam.getState().preset, 'hero');
    cam.setPreset('topdown', true);
    assert.equal(cam.getState().preset, 'topdown');

    cam.orbit(0.4, 99);
    for (let i = 0; i < 120; i += 1) cam.update(1 / 60);
    assert.ok(Math.abs(cam.getState().pitch - CAMERA_LIMITS.maxPitch) < 1e-4);

    cam.orbit(-0.4, -99);
    for (let i = 0; i < 120; i += 1) cam.update(1 / 60);
    assert.ok(Math.abs(cam.getState().pitch - CAMERA_LIMITS.minPitch) < 1e-4);

    cam.zoomBy(100);
    for (let i = 0; i < 120; i += 1) cam.update(1 / 60);
    assert.ok(Math.abs(cam.getState().zoom - CAMERA_LIMITS.maxZoom) < 1e-4);

    cam.zoomBy(0.001);
    for (let i = 0; i < 120; i += 1) cam.update(1 / 60);
    assert.ok(Math.abs(cam.getState().zoom - CAMERA_LIMITS.minZoom) < 1e-4);

    cam.panScreen(-50000, 50000, 10);
    for (let i = 0; i < 120; i += 1) cam.update(1 / 60);
    const panned = cam.getState();
    const panDist = Math.hypot(panned.panX, panned.panZ);
    const maxPan = 400 * CAMERA_LIMITS.maxPanRatio;
    assert.ok(panDist <= maxPan + 1e-2);
    assert.ok(panDist > maxPan * 0.9);

    cam.reset(true);
    assert.equal(cam.getState().preset, 'diorama');
    assert.equal(cam.getState().panX, 0);
    assert.equal(cam.getState().panZ, 0);
  });

  it('converges exponentially under update(dt), advances auto-orbit, and projects world points accurately', () => {
    const cam = createDioramaCamera({ preset: 'diorama' });
    cam.setPreset('hero', false);
    cam.update(1 / 60);
    const step1 = cam.getState();
    assert.ok(step1.pitch < CAMERA_PRESETS.diorama.pitch && step1.pitch > CAMERA_PRESETS.hero.pitch);

    for (let i = 0; i < 90; i += 1) cam.update(1 / 60);
    assert.ok(Math.abs(cam.getState().pitch - CAMERA_PRESETS.hero.pitch) < 1e-3);

    cam.setAutoOrbit(true);
    const yawBefore = cam.getState().yaw;
    for (let i = 0; i < 60; i += 1) cam.update(1 / 60);
    assert.ok(cam.getState().yaw - yawBefore > 0.12);
    cam.setAutoOrbit(false);

    cam.reset(true);
    const mats = cam.computeMatrices(1280, 720, 780, 540);
    const center = projectWorldToScreen(
      mats.viewProj,
      mats.target[0],
      mats.target[1],
      mats.target[2],
      1280,
      720
    );
    assert.equal(center.visible, true);
    assert.ok(Math.abs(center.x - 640) < 1e-2 && Math.abs(center.y - 360) < 1e-2);

    const directV = mat4LookAt([0, 0, 10], [0, 0, 0], [0, 1, 0]);
    const directP = mat4Perspective(Math.PI / 3, 1, 0.1, 100);
    const directVP = mat4Multiply(directP, directV);
    const originProj = projectWorldToScreen(directVP, 0, 0, 0, 400, 400);
    assert.equal(originProj.visible, true);
    assert.equal(projectWorldToScreen(directVP, 0, 0, 25, 400, 400).visible, false);
  });
});

describe('Standby assets-3d/diorama-meshes.js & diorama-gl-engine.js health checks', () => {
  it('generates valid finite hull, turret, and recoil barrel meshes for all 8 standby 3D tank styles', () => {
    assert.equal(TANK_STYLE_IDS.length, 8);
    assert.deepEqual([...TANK_STYLE_IDS], [
      'vanguard',
      'colossus',
      'viper',
      'mortar',
      'prism',
      'diesel',
      'shogun',
      'aegis',
    ]);

    const silhouettes = new Set();
    for (const styleId of TANK_STYLE_IDS) {
      const model = buildTankStyleMeshes(styleId);
      assert.equal(model.styleId, styleId);
      assertValidMesh(model.hull, `tank:${styleId}:hull`);
      assertValidMesh(model.turret, `tank:${styleId}:turret`);
      assertValidMesh(model.barrelRecoilMesh, `tank:${styleId}:barrel`);
      assert.ok(model.hullRadius >= 12 && model.hullRadius <= 16);
      assert.ok(model.muzzleTurretLocal[0] > 15);
      silhouettes.add(`${model.hull.vertexCount}:${model.turret.vertexCount}:${model.barrelRecoilMesh.vertexCount}`);
    }
    assert.equal(silhouettes.size, 8, 'all 8 standby 3D tank styles should remain geometrically distinct');
    assert.equal(buildTankStyleMeshes('unknown_chassis').styleId, 'vanguard');
  });

  it('generates all 10 power-up crate meshes, destructible wall meshes, animated props, plinths, and FX primitives', () => {
    assert.deepEqual([...POWERUP_CRATE_IDS], [...CRATE_KINDS]);
    assert.equal(POWERUP_CRATE_IDS.includes('MINE'), false);

    const crates = buildPowerupCrateMeshes();
    assert.equal('MINE' in crates, false);
    for (const kind of POWERUP_CRATE_IDS) {
      assertValidMesh(crates[kind], `crate:${kind}`);
    }

    assert.deepEqual([...DESTRUCTIBLE_WALL_MATERIALS], ['wood', 'masonry', 'sandbag', 'crate']);
    const wallMeshes = buildDestructibleWallMeshes();
    assertValidMesh(wallMeshes.rubbleChunk, 'destructible:rubbleChunk');
    for (const mat of DESTRUCTIBLE_WALL_MATERIALS) {
      assertValidMesh(wallMeshes[mat].intact, `destructible:${mat}:intact`);
      assertValidMesh(wallMeshes[mat].damaged, `destructible:${mat}:damaged`);
    }

    const animMeshes = buildAnimatedPropMeshes();
    for (const key of ['radarDish', 'windTurbine', 'pineCanopy', 'bushCluster', 'rubbleChunk']) {
      assertValidMesh(animMeshes[key], `animatedProp:${key}`);
    }

    for (const plinthStyle of ['walnut', 'moss', 'concrete', 'brass', 'slate', 'paper']) {
      const { deckMesh, plinthMesh, plinthBounds } = buildDioramaPlinth(780, 540, plinthStyle);
      assertValidMesh(deckMesh, `plinth:${plinthStyle}:deck`);
      assertValidMesh(plinthMesh, `plinth:${plinthStyle}:body`);
      assert.equal(plinthBounds.bottomY, -62);
    }

    // Standby 3D architecture extrudes cleanly from both restored 2D maps AND synthetic diorama maps
    const base2dMap = generateMaze({ style: 'classic', scale: 'standard', seed: 1001 });
    assert.equal(base2dMap.diorama, undefined, 'active 2D generateMaze must omit diorama metadata');
    const extruded2d = buildDioramaArchitectureMesh(base2dMap);
    assertValidMesh(extruded2d, 'architecture:2d-extrusion');
    assert.ok(extruded2d.bounds.max[1] > 20);

    const syntheticDioramaMap = {
      ...base2dMap,
      walls: [
        ...base2dMap.walls,
        { id: 'dw_test', x1: 120, y1: 120, x2: 180, y2: 120, destructible: true, material: 'wood' },
      ],
      diorama: {
        theme: 'sandstone',
        blocks: [
          { c: 2, r: 2, w: 1, h: 1, kind: 'bastion', roofType: 'parapet', rooftopProp: 'radar' },
          { c: 5, r: 3, w: 1, h: 1, kind: 'foundry', roofType: 'ribbed', rooftopProp: 'turbine' },
        ],
        rimProps: [{ side: 'south', t: 0.3, kind: 'pine', scale: 1.0 }],
        floorZones: [{ c: 3, r: 3, w: 1, h: 1, kind: 'water_basin' }],
      },
    };
    const staticWithDestructible = buildDioramaArchitectureMesh(syntheticDioramaMap);
    const staticWithoutDestructible = buildDioramaArchitectureMesh({
      ...syntheticDioramaMap,
      walls: syntheticDioramaMap.walls.filter((w) => !w.destructible),
    });
    assertValidMesh(staticWithDestructible, 'architecture:synthetic-diorama');
    assert.equal(staticWithDestructible.vertexCount, staticWithoutDestructible.vertexCount);

    const props = extractAnimatedProps(syntheticDioramaMap);
    assert.ok(props.radars.length >= 1);
    assert.ok(props.turbines.length >= 1);
    assert.ok(props.swayFoliage.length >= 1);
    assert.ok(props.fountains.length >= 1);

    // Welded smoothNormals corner check
    const boxBuilder = new MeshBuilder();
    boxBuilder.addBox(0, 0, 0, 10, 10, 10, [1, 1, 1], MATERIAL_MASK.STATIC);
    assertValidMesh(boxBuilder.build(), 'unitBox');

    const fx = buildFxPrimitives();
    for (const key of [
      'sphere',
      'lowPolySphere',
      'missile',
      'beamCylinder',
      'shieldDome',
      'ring',
      'diamond',
      'disc',
      'quad',
      'box',
      'rainDrop',
      'snowflake',
      'gustRibbon',
      'lightningBolt',
      'breacherShell',
      'shockwaveDome',
    ]) {
      assertValidMesh(fx[key], `fx:${key}`);
    }

    assert.deepEqual(parseColorRGB('#ff0080').map((v) => Number(v.toFixed(2))), [1, 0, 0.5]);
    assert.deepEqual(
      Object.keys(DIORAMA_THEME_PALETTES).sort(),
      ['blueprint', 'concrete', 'forest', 'monochrome', 'sandstone', 'slate']
    );
    assert.deepEqual(parseHexRgb('#00ff80').map((v) => Number(v.toFixed(2))), [0, 1, 0.5]);
    assert.deepEqual(Object.keys(QUALITY_PRESETS), ['high', 'balanced', 'fast']);
    assert.equal(resolveQualityPreset('balanced').id, 'balanced');
    assert.equal(resolveQualityPreset('invalid_tier').id, 'high');
  });
});

describe('2D tank visual styles catalog, color normalization, and Canvas 2D tactical-renderer execution', () => {
  it('validates all 9 real-world + classic 2D chassis styles, legacy aliases, 7 tread styles, and hex color normalization', () => {
    const chassisIds = TANK_CHASSIS_STYLES.map((s) => s.id);
    assert.deepEqual(chassisIds, [
      'classic',
      'abrams',
      'leopard',
      't90m',
      'ztz99a',
      'tiger',
      'merkava',
      'challenger',
      'leclerc',
    ]);
    assert.deepEqual([...TANK_CHASSIS_STYLE_IDS], chassisIds);
    assert.equal(VALID_CHASSIS_STYLES.size, 10);
    assert.equal(VALID_CHASSIS_STYLES.has('auto'), true);

    const treadIds = TANK_TREAD_STYLES.map((s) => s.id);
    assert.deepEqual(treadIds, ['classic', 'neon', 'spark', 'frost', 'flame', 'pixel', 'stealth']);
    assert.deepEqual([...TANK_TREAD_STYLE_IDS], treadIds);
    assert.equal(VALID_TREAD_STYLES.size, 8);
    assert.equal(VALID_TREAD_STYLES.has('auto'), true);

    assert.deepEqual([...CRATE_KIND_IDS], [...CRATE_KINDS]);
    assert.equal(CRATE_KIND_IDS.length, 10);
    assert.equal(CRATE_KIND_IDS.includes('MINE'), false);

    // Normalization, legacy alias migration & metadata lookups
    assert.equal(normalizeChassisStyle('  CLASSIC '), 'classic');
    assert.equal(normalizeChassisStyle('  ZTZ99A '), 'ztz99a');
    assert.equal(normalizeChassisStyle('  SHOGUN '), 'leopard');
    assert.equal(normalizeChassisStyle('unknown_chassis'), 'auto');
    assert.equal(normalizeChassisStyle(null), 'auto');
    assert.ok(getChassisStyleMeta('abrams')?.name);
    assert.ok(getChassisStyleMeta('classic')?.name);
    assert.equal(getChassisStyleMeta('missing'), null);

    assert.equal(normalizeTreadStyle('  NEON '), 'neon');
    assert.equal(normalizeTreadStyle('warp_trail'), 'auto');
    assert.equal(normalizeTreadStyle(undefined), 'auto');
    assert.ok(getTreadStyleMeta('flame')?.name);
    assert.equal(getTreadStyleMeta('missing'), null);

    // Collision-free deterministic auto resolution across slots 0..8 (chassis) and 0..6 (tread)
    const autoChassis = new Set();
    for (let i = 0; i < 9; i += 1) {
      autoChassis.add(resolveChassisStyle('auto', 2026, i));
    }
    assert.equal(autoChassis.size, 9, 'auto chassisStyle must assign all 9 distinct styles across slots 0..8');
    assert.equal(resolveChassisStyle('tiger', 2026, 0), 'tiger');
    assert.equal(resolveChassisStyle('viper', 2026, 0), 'leclerc');

    const autoTreads = new Set();
    for (let i = 0; i < 7; i += 1) {
      autoTreads.add(resolveTreadStyle('auto', 2026, i));
    }
    assert.equal(autoTreads.size, 7, 'auto treadStyle must assign all 7 distinct tread trails across slots 0..6');
    assert.equal(resolveTreadStyle('frost', 2026, 0), 'frost');

    // Optional barrelColor / bulletColor / treadColor normalization
    assert.equal(normalizeOptionalHexColor('#38BDF8'), '#38bdf8');
    assert.equal(normalizeOptionalHexColor('  #f43f5e  '), '#f43f5e');
    assert.equal(normalizeOptionalHexColor(''), '');
    assert.equal(normalizeOptionalHexColor('auto'), '');
    assert.equal(normalizeOptionalHexColor('AUTO'), '');
    assert.equal(normalizeOptionalHexColor('#fff'), '');
    assert.equal(normalizeOptionalHexColor('rgb(255,0,0)'), '');
    assert.equal(normalizeOptionalHexColor(123), '');
  });

  it('executes crisp 2D Canvas tactical-renderer across all 6 maps, 6 themes, 9 chassis with independent turrets, 7 treads, 10 crates, and 4-bounce laser', () => {
    const canvas = createMockCanvas2d(960, 600);
    const renderer = createTacticalRenderer(canvas);

    // Pure 2D renderer must not expose obsolete 3D camera or quality APIs
    assert.equal('setCameraPreset' in renderer, false);
    assert.equal('setQuality' in renderer, false);

    const chassisList = [...TANK_CHASSIS_STYLE_IDS];
    const treadList = [...TANK_TREAD_STYLE_IDS];
    const palette = [
      { color: '#2f6f4e', accent: '#8fbc94', barrel: '#3c4240', bullet: '#c93424', tread: '#4e5a4d' },
      { color: '#c93424', accent: '#f2d3a8', barrel: '#3a3d40', bullet: '#d9381e', tread: '#7a6c5d' },
      { color: '#235789', accent: '#c9ddf0', barrel: '#2e3a46', bullet: '#1f649e', tread: '#5e7080' },
      { color: '#b58d3d', accent: '#f1dfb0', barrel: '', bullet: '', tread: '' },
      { color: '#5b6844', accent: '#d2d9b8', barrel: '#373e30', bullet: '#c85a17', tread: '#5f6353' },
      { color: '#6b4984', accent: '#dcd0e6', barrel: '#3a3442', bullet: '#7d4ea3', tread: '#6b6075' },
      { color: '#c85a17', accent: '#f5d2b3', barrel: '#3e352f', bullet: '#d94816', tread: '#756252' },
      { color: '#3b4a54', accent: '#c5d2da', barrel: '#2a3238', bullet: '#235789', tread: '#59636b' },
      { color: '#8a3a2f', accent: '#e8c4ba', barrel: '#3a302d', bullet: '#c93424', tread: '#6b5650' },
    ];

    let nowMs = 1000;
    for (let mi = 0; mi < MAP_STYLES.length; mi += 1) {
      const styleId = MAP_STYLES[mi].id;
      const themeId = MAP_THEMES[mi].id;
      const map = generateMaze({ style: styleId, theme: themeId, scale: 'standard', seed: 3000 + mi });
      renderer.setMap(map);

      // Push 3 consecutive moving & turning frames per map with independent turretAngle
      for (let step = 0; step < 3; step += 1) {
        const tanks = chassisList.map((chassisStyle, i) => {
          const p = palette[i % palette.length];
          const treadStyle = treadList[i % treadList.length];
          return {
            id: `bot-${i}`,
            name: `Tank-${chassisStyle}`,
            color: p.color,
            accentColor: p.accent,
            chassisStyle,
            treadStyle,
            barrelColor: p.barrel,
            bulletColor: p.bullet,
            treadColor: p.tread,
            team: i % 2 === 0 ? 'red' : 'blue',
            x: 100 + (i % 5) * 145 + step * 12,
            y: 120 + Math.floor(i / 5) * 220 + step * 7,
            angle: i * 0.55 + step * 0.22,
            turretAngle: i * 0.55 - step * 0.35 + 0.8,
            alive: true,
            ammo: 5,
            maxAmmo: 5,
            shield: i === 0,
            overdriveTicks: i === 1 ? 120 : 0,
            empJammedTicks: i === 2 ? 30 : 0,
            laserChargeTicks: i === 3 ? 10 : 0,
            cloakTicks: i === 4 ? 180 : 0,
            ammoBoostTicks: i === 5 ? 200 : 0,
            specialWeapon: i === 3 ? 'LASER' : i === 7 ? 'BREACHER' : i === 6 ? 'SCATTER' : 'NORMAL',
            debugDraw: {
              target: { x: 400, y: 260 },
              path: [
                { x: 110 + (i % 4) * 160, y: 120 + Math.floor(i / 4) * 220 },
                { x: 400, y: 260 },
              ],
            },
          };
        });

        const snap = {
          tick: mi * 10 + step + 1,
          map,
          tanks,
          bullets: [
            { id: `b1-${mi}`, ownerId: 'bot-0', x: 240 + step * 12, y: 180, vx: 180, vy: 40, kind: 'NORMAL', bounces: 0, bulletColor: '#86efac' },
            { id: `b2-${mi}`, ownerId: 'bot-1', x: 320 + step * 10, y: 260, vx: -120, vy: 90, kind: 'HOMING', bounces: 0, bulletColor: '#38bdf8' },
            { id: `b3-${mi}`, ownerId: 'bot-7', x: 400 + step * 18, y: 210, vx: 380, vy: 40, kind: 'BREACHER', bounces: 0, bulletColor: '#2dd4bf' },
          ],
          powerups: CRATE_KIND_IDS.map((kind, i) => ({
            id: `p-${i}`,
            kind,
            x: 90 + (i % 5) * 130,
            y: 160 + Math.floor(i / 5) * 190,
          })),
          laserWarnings: [
            {
              ownerId: 'bot-3',
              color: '#e879f9',
              progress: 0.65,
              remainingTicks: 5,
              totalTicks: 15,
              segments: [
                { x1: 540, y1: 120, x2: 640, y2: 240 },
                { x1: 640, y1: 240, x2: 480, y2: 360 },
                { x1: 480, y1: 360, x2: 300, y2: 280 },
                { x1: 300, y1: 280, x2: 180, y2: 160 },
                { x1: 180, y1: 160, x2: 90, y2: 300 },
              ],
            },
          ],
          laserBeams: [
            {
              ownerId: 'bot-3',
              color: '#e879f9',
              ttl: 8,
              segments: [
                { x1: 540, y1: 120, x2: 640, y2: 240 },
                { x1: 640, y1: 240, x2: 480, y2: 360 },
                { x1: 480, y1: 360, x2: 300, y2: 280 },
                { x1: 300, y1: 280, x2: 180, y2: 160 },
                { x1: 180, y1: 160, x2: 90, y2: 300 },
              ],
            },
          ],
          empPulses: [{ x: 300, y: 220, radius: 110, ttl: 12 }],
          suddenDeathRect: { active: true, x: 36, y: 36, width: map.width - 72, height: map.height - 72 },
          bulletTimeActive: step === 2,
          events:
            step === 1
              ? [
                  { type: 'shoot', tankId: 'bot-0', x: 140, y: 120, angle: 0.2, weapon: 'NORMAL' },
                  { type: 'bounce', x: 250, y: 180, color: '#86efac' },
                  { type: 'laser_charge', tankId: 'bot-3', x: 540, y: 120 },
                  { type: 'laser_cancel', tankId: 'bot-3', x: 540, y: 120 },
                  { type: 'ammo_refill', tankId: 'bot-5', x: 270, y: 340 },
                  { type: 'cloak_engage', tankId: 'bot-4', x: 110, y: 340 },
                  { type: 'shockwave_pulse', tankId: 'bot-0', x: 200, y: 200, radius: 155, reflectedCount: 2 },
                  { type: 'breacher_blast', tankId: 'bot-7', x: 420, y: 210, radius: 46 },
                ]
              : [],
        };

        renderer.pushSnapshot(snap, nowMs);
        nowMs += 16;
        renderer.renderFrame(nowMs, {
          brainOverlay: step === 1,
          nameOnly: step === 2,
          showFpsHud: true,
        });
      }
    }

    assert.ok(canvas.getDrawOps() > 500, `Expected rich 2D draw operations, got ${canvas.getDrawOps()}`);
    assert.equal(canvas.getInvalidNumericArgs(), 0, '2D renderer must emit zero NaN/Infinity canvas coordinates');
    const metrics = renderer.getMetrics();
    assert.ok(Number.isFinite(metrics.fps) && Number.isFinite(metrics.renderMs));

    renderer.resetFx();
    renderer.dispose();
  });

  it('enforces offline compliance across src/web/public/ and src/web/public/assets-3d/ and clean 3D backup migration', () => {
    const publicJsFiles = fs
      .readdirSync(PUBLIC_DIR)
      .filter((name) => name.endsWith('.js'))
      .sort();

    // Old top-level diorama-*.js copies must be migrated to assets-3d/
    for (const legacy of ['diorama-math.js', 'diorama-meshes.js', 'diorama-gl-engine.js']) {
      assert.equal(publicJsFiles.includes(legacy), false, `${legacy} must be moved to src/web/public/assets-3d/`);
      assert.equal(
        fs.existsSync(path.join(ASSETS_3D_DIR, legacy)),
        true,
        `missing standby 3D asset src/web/public/assets-3d/${legacy}`
      );
    }
    assert.equal(fs.existsSync(path.join(ASSETS_3D_DIR, 'README.md')), true, 'missing assets-3d/README.md');

    const assets3dJsFiles = fs
      .readdirSync(ASSETS_3D_DIR)
      .filter((name) => name.endsWith('.js'))
      .sort();

    const allClientJsPaths = [
      ...publicJsFiles.map((name) => ({ label: name, fullPath: path.join(PUBLIC_DIR, name) })),
      ...assets3dJsFiles.map((name) => ({ label: `assets-3d/${name}`, fullPath: path.join(ASSETS_3D_DIR, name) })),
    ];

    for (const { label, fullPath } of allClientJsPaths) {
      const src = fs.readFileSync(fullPath, 'utf8');
      assert.doesNotMatch(src, /['"]node:/, `${label} must not import node:* modules`);
      assert.doesNotMatch(src, /https?:\/\//i, `${label} must contain zero external http(s):// URLs`);
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      assert.doesNotMatch(
        codeOnly,
        /\bMINE\b|playMineDetonation|mine_detonat|地雷/,
        `${label} must have zero MINE code references`
      );
    }

    // Active 2D renderer/audio/video modules must have zero weather/destructible/3D-camera code remnants
    for (const activeFile of ['tactical-renderer.js', 'audio-synth.js', 'video-exporter.js']) {
      const src = fs.readFileSync(path.join(PUBLIC_DIR, activeFile), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      assert.doesNotMatch(
        codeOnly,
        /\bplayWallBreak\b|\bplayThunderStrike\b|\bwall_destroyed\b|\blightning_strike\b|\bcameraState\b|\bsetQuality\b/,
        `${activeFile} must contain zero weather/destructible/3D-camera remnants`
      );
    }
  });
});
