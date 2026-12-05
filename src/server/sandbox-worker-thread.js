import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { parentPort, workerData } from 'node:worker_threads';

const MAX_MEMORY_CHARS = 65536;
const MAX_STRIKES = 10;

const geometryUtilsPath =
  workerData?.geometryUtilsPath ||
  path.resolve(process.cwd(), 'src/shared/geometry-utils.js');

const rawGeometrySource = fs.readFileSync(geometryUtilsPath, 'utf8');
// Strip ES module `export` keywords so `createArenaUtils` runs strictly inside
// each isolated VM context and creates objects bound only to VM intrinsics.
const vmGeometrySource = rawGeometrySource.replace(/^\s*export\s+/gm, '');

const BOOTSTRAP_SCRIPT_SOURCE = `
(function () {
  'use strict';
  const _parse = JSON.parse;
  const _stringify = JSON.stringify;
  const _keys = Object.keys;
  const _freeze = Object.freeze;
  const _isFinite = Number.isFinite;
  const _utils = createArenaUtils();
  const _hasBeginTick = typeof _utils.__beginTick === 'function';
  const _global = globalThis;
  let _cachedMap = null;

  function _deepFreeze(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    const keys = _keys(obj);
    for (let i = 0; i < keys.length; i++) {
      _deepFreeze(obj[keys[i]]);
    }
    return _freeze(obj);
  }

  // Pre-define non-configurable data slots so untrusted bot scripts cannot
  // install setter traps triggered when the worker writes primitive inputs.
  Object.defineProperty(_global, '__inStateJson', {
    value: '',
    writable: true,
    configurable: false,
    enumerable: false,
  });
  Object.defineProperty(_global, '__inMemoryJson', {
    value: '',
    writable: true,
    configurable: false,
    enumerable: false,
  });
  Object.defineProperty(_global, '__inMapJson', {
    value: '',
    writable: true,
    configurable: false,
    enumerable: false,
  });
  Object.defineProperty(_global, '__inTickBudgetMs', {
    value: 10,
    writable: true,
    configurable: false,
    enumerable: false,
  });
  Object.defineProperty(_global, '__cachedBoutMap', {
    get() {
      return _cachedMap;
    },
    configurable: false,
    enumerable: false,
  });

  Object.defineProperty(_global, '__sandboxSetMap', {
    value: function __sandboxSetMap() {
      const mapJson = typeof _global.__inMapJson === 'string' ? _global.__inMapJson : '';
      _global.__inMapJson = '';
      if (!mapJson) {
        _cachedMap = null;
        return;
      }
      _cachedMap = _deepFreeze(_parse(mapJson));
    },
    enumerable: false,
    writable: false,
    configurable: false,
  });

  Object.defineProperty(_global, '__sandboxRunTick', {
    value: function __sandboxRunTick() {
      const stateJson = typeof _global.__inStateJson === 'string' ? _global.__inStateJson : '{}';
      const memoryJson = typeof _global.__inMemoryJson === 'string' ? _global.__inMemoryJson : '{}';
      const rawBudget = _global.__inTickBudgetMs;
      const _tickBudgetMs = typeof rawBudget === 'number' && _isFinite(rawBudget) ? rawBudget : 10;
      _global.__inStateJson = '';
      _global.__inMemoryJson = '';
      _global.__inTickBudgetMs = 10;

      if (typeof _global.onTick !== 'function') {
        throw new Error('Bot must define function onTick(state, memory, utils)');
      }

      const state = _parse(stateJson);
      if (state && typeof state === 'object') {
        if (state.map === undefined && _cachedMap !== null) {
          state.map = _cachedMap;
        }
        if (state.rules && typeof state.rules === 'object') {
          _freeze(state.rules);
        }
      }
      const memory = _parse(memoryJson);
      if (_hasBeginTick) {
        _utils.__beginTick(_tickBudgetMs);
      }
      const rawAction = _global.onTick(state, memory, _utils);

      let memoryChanged = false;
      let nextMemoryJson = memoryJson;
      let memoryCapped = false;
      try {
        const serializedMemory = _stringify(memory);
        if (typeof serializedMemory === 'string' && serializedMemory.length <= ${MAX_MEMORY_CHARS}) {
          if (serializedMemory !== memoryJson) {
            nextMemoryJson = serializedMemory;
            memoryChanged = true;
          }
        } else {
          memoryCapped = true;
        }
      } catch {
        memoryCapped = true;
      }

      let actionJson = 'null';
      try {
        const serializedAction = _stringify(rawAction === undefined ? null : rawAction);
        actionJson = typeof serializedAction === 'string' ? serializedAction : 'null';
      } catch {
        actionJson = 'null';
      }

      if (!memoryChanged) {
        return '{"action":' + actionJson + ',"memoryCapped":' + (memoryCapped ? 'true' : 'false') + '}';
      }
      return (
        '{"action":' +
        actionJson +
        ',"memoryCapped":' +
        (memoryCapped ? 'true' : 'false') +
        ',"memoryJson":' +
        _stringify(nextMemoryJson) +
        '}'
      );
    },
    enumerable: false,
    writable: false,
    configurable: false,
  });
})();
`;

const geometryScript = new vm.Script(vmGeometrySource, { filename: 'geometry-utils.vm.js' });
const bootstrapScript = new vm.Script(BOOTSTRAP_SCRIPT_SOURCE, { filename: 'sandbox-bootstrap.vm.js' });
const setMapInvocationScript = new vm.Script('__sandboxSetMap()', { filename: 'sandbox-set-map.vm.js' });
const tickInvocationScript = new vm.Script('__sandboxRunTick()', { filename: 'sandbox-tick.vm.js' });

const bots = new Map();
let currentBoutMapJson = null;

function isTimeoutError(err) {
  if (!err) {
    return false;
  }
  if (err.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
    return true;
  }
  return /timed out/i.test(String(err.message || ''));
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function normalizeAngle(rad) {
  let a = Number(rad);
  if (!Number.isFinite(a)) {
    return 0;
  }
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return a;
}

function sanitizeAction(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      throttle: 0,
      turn: 0,
      turretTurn: null,
      aimAngle: null,
      shoot: false,
      useItem: false,
      taunt: '',
      debugDraw: [],
    };
  }
  const throttle = Number.isFinite(Number(raw.throttle)) ? clamp(Number(raw.throttle), -1, 1) : 0;
  const turn = Number.isFinite(Number(raw.turn)) ? clamp(Number(raw.turn), -1, 1) : 0;
  const turretTurn =
    raw.turretTurn !== undefined && raw.turretTurn !== null && Number.isFinite(Number(raw.turretTurn))
      ? clamp(Number(raw.turretTurn), -1, 1)
      : null;
  const rawAim = raw.aimAngle !== undefined ? raw.aimAngle : raw.turretAngle;
  const aimAngle =
    rawAim !== undefined && rawAim !== null && Number.isFinite(Number(rawAim))
      ? normalizeAngle(Number(rawAim))
      : null;
  const shoot = Boolean(raw.shoot);
  const useItem = Boolean(raw.useItem);
  const taunt = typeof raw.taunt === 'string' ? raw.taunt.slice(0, 14) : '';
  const debugDraw = [];
  if (Array.isArray(raw.debugDraw)) {
    for (let i = 0; i < raw.debugDraw.length && debugDraw.length < 6; i++) {
      const item = raw.debugDraw[i];
      if (!item || typeof item !== 'object') {
        continue;
      }
      if (
        item.type === 'line' &&
        Number.isFinite(item.x1) &&
        Number.isFinite(item.y1) &&
        Number.isFinite(item.x2) &&
        Number.isFinite(item.y2)
      ) {
        debugDraw.push({
          type: 'line',
          x1: item.x1,
          y1: item.y1,
          x2: item.x2,
          y2: item.y2,
          color: typeof item.color === 'string' ? item.color.slice(0, 24) : '#265c8a',
        });
      } else if (
        item.type === 'circle' &&
        Number.isFinite(item.x) &&
        Number.isFinite(item.y) &&
        Number.isFinite(item.r) &&
        item.r > 0
      ) {
        debugDraw.push({
          type: 'circle',
          x: item.x,
          y: item.y,
          r: Math.min(item.r, 400),
          color: typeof item.color === 'string' ? item.color.slice(0, 24) : '#b87314',
        });
      }
    }
  }
  return { throttle, turn, turretTurn, aimAngle, shoot, useItem, taunt, debugDraw };
}

function buildIsolatedBotEntry(botId, code, compileTimeoutMs) {
  // Null-prototype context prevents inheriting Object.prototype from host realm;
  // microtaskMode: 'afterEvaluate' keeps Promise callbacks bounded by the tick timeout;
  // codeGeneration.strings: false blocks eval / new Function inside untrusted scripts.
  const context = vm.createContext(Object.create(null), {
    name: `bot-${botId}`,
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: 'afterEvaluate',
  });

  geometryScript.runInContext(context, { timeout: 100 });
  bootstrapScript.runInContext(context, { timeout: 100 });

  const userScript = new vm.Script(String(code), { filename: `bot-${botId}.js` });
  userScript.runInContext(context, { timeout: compileTimeoutMs });

  const checkOnTick = new vm.Script('typeof onTick === "function"', { filename: 'check-ontick.vm.js' });
  const hasOnTick = checkOnTick.runInContext(context, { timeout: compileTimeoutMs });
  if (!hasOnTick) {
    throw new Error('Bot 代码必须定义全局函数 function onTick(state, memory, utils)');
  }

  return {
    botId,
    context,
    memoryJson: '{}',
    strikes: 0,
    overheated: false,
    compileError: null,
  };
}

function applyMapToEntry(entry, mapJson) {
  if (!entry || !entry.context || entry.compileError) {
    return;
  }
  entry.context.__inMapJson = typeof mapJson === 'string' ? mapJson : '';
  setMapInvocationScript.runInContext(entry.context, { timeout: 100 });
}

function executeEntryTick(entry, stateJson, tickBudgetMs) {
  const startNs = process.hrtime.bigint();
  entry.context.__inStateJson = stateJson;
  entry.context.__inMemoryJson = entry.memoryJson;
  entry.context.__inTickBudgetMs = Number.isFinite(Number(tickBudgetMs)) ? Number(tickBudgetMs) : 10;

  try {
    const packed = tickInvocationScript.runInContext(entry.context, { timeout: tickBudgetMs });
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;

    if (typeof packed !== 'string') {
      throw new Error('Sandbox tick returned invalid payload');
    }

    const parsed = JSON.parse(packed);
    if (typeof parsed.memoryJson === 'string') {
      entry.memoryJson = parsed.memoryJson;
    }
    const action = sanitizeAction(parsed.action);

    return {
      ok: true,
      timedOut: false,
      error: null,
      strikes: entry.strikes,
      overheated: entry.overheated,
      memoryCapped: Boolean(parsed.memoryCapped),
      memorySize: entry.memoryJson.length,
      durationMs,
      throttle: action.throttle,
      turn: action.turn,
      turretTurn: action.turretTurn,
      aimAngle: action.aimAngle,
      shoot: action.shoot,
      useItem: action.useItem,
      taunt: action.taunt,
      debugDraw: action.debugDraw,
      action,
    };
  } catch (err) {
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    const timedOut = isTimeoutError(err);
    if (timedOut) {
      entry.strikes += 1;
      if (entry.strikes >= MAX_STRIKES) {
        entry.overheated = true;
      }
    }
    const safeAction = sanitizeAction(null);
    return {
      ok: false,
      timedOut,
      error: err instanceof Error ? err.message : String(err),
      strikes: entry.strikes,
      overheated: entry.overheated,
      memoryCapped: false,
      memorySize: entry.memoryJson.length,
      durationMs,
      throttle: safeAction.throttle,
      turn: safeAction.turn,
      turretTurn: safeAction.turretTurn,
      aimAngle: safeAction.aimAngle,
      shoot: safeAction.shoot,
      useItem: safeAction.useItem,
      taunt: safeAction.taunt,
      debugDraw: safeAction.debugDraw,
      action: safeAction,
    };
  }
}

function runBotTickById(botId, stateJson, tickBudgetMs) {
  const entry = bots.get(botId);
  if (!entry) {
    const safeAction = sanitizeAction(null);
    return {
      ok: false,
      timedOut: false,
      error: `Bot ${botId} is not registered`,
      strikes: 0,
      overheated: false,
      memoryCapped: false,
      memorySize: 2,
      durationMs: 0,
      ...safeAction,
      action: safeAction,
    };
  }
  if (entry.overheated) {
    const safeAction = sanitizeAction(null);
    return {
      ok: true,
      timedOut: false,
      error: 'Bot overheated after 10 timeouts',
      strikes: entry.strikes,
      overheated: true,
      memoryCapped: false,
      memorySize: entry.memoryJson.length,
      durationMs: 0,
      ...safeAction,
      action: safeAction,
    };
  }
  if (entry.compileError || !entry.context) {
    const safeAction = sanitizeAction(null);
    return {
      ok: false,
      timedOut: false,
      error: entry.compileError || 'Bot failed compilation',
      strikes: entry.strikes,
      overheated: false,
      memoryCapped: false,
      memorySize: entry.memoryJson.length,
      durationMs: 0,
      ...safeAction,
      action: safeAction,
    };
  }

  return executeEntryTick(entry, stateJson, tickBudgetMs);
}

function buildMockValidationStates() {
  const cellSize = 80;
  const cols = 3;
  const rows = 3;
  const width = cols * cellSize;
  const height = rows * cellSize;
  const walls = [
    { id: 'w-top', x1: 0, y1: 0, x2: width, y2: 0, boundary: true },
    { id: 'w-bottom', x1: 0, y1: height, x2: width, y2: height, boundary: true },
    { id: 'w-left', x1: 0, y1: 0, x2: 0, y2: height, boundary: true },
    { id: 'w-right', x1: width, y1: 0, x2: width, y2: height, boundary: true },
    { id: 'w-mid', x1: 80, y1: 80, x2: 80, y2: 160, boundary: false },
  ];
  const openNeighbors = [];
  for (let r = 0; r < rows; r++) {
    const row = [];
    for (let c = 0; c < cols; c++) {
      const nbs = [];
      if (r > 0) nbs.push({ r: r - 1, c });
      if (r < rows - 1) nbs.push({ r: r + 1, c });
      if (c > 0) nbs.push({ r, c: c - 1 });
      if (c < cols - 1) nbs.push({ r, c: c + 1 });
      row.push(nbs);
    }
    openNeighbors.push(row);
  }
  const map = { cols, rows, cellSize, width, height, walls, openNeighbors, tps: 60 };
  const suddenDeathRect = { active: false, x: 0, y: 0, width, height };
  const rules = {
    apiVersion: 2,
    tps: 60,
    decisionIntervalTicks: 2,
    tankRadius: 13,
    tankSpeed: 135,
    reverseSpeed: 95,
    turnSpeed: 3.8,
    turretTurnSpeed: 5.4,
    maxAmmo: 5,
    fireCooldownTicks: 16,
    bulletSpeed: 235,
    bulletRadius: 3.5,
    maxBounces: 6,
    bulletLifetimeTicks: 600,
    selfHitGraceTicks: 8,
    laserSpeedMultiplier: 2.1,
    laserBounces: 3,
    laserChargeTicks: 10,
    laserCooldownTicks: 30,
    laserMaxRange: null,
    laserHitRadius: 2,
    scatterSpreadRad: 0.18,
    overdriveTicks: 300,
    overdriveSpeedMultiplier: 1.45,
    empRadius: 165,
    homingTurnRate: 2.35,
    ammoBoostTicks: 300,
    ammoCapBoostTicks: 600,
    ammoCapBonus: 2,
    tacticalItemTicks: 600,
    cloakTicks: 270,
    cloakRevealRadius: 115,
    shockwaveRadius: 155,
    breacherSpeed: 440,
    breacherBounces: 2,
    breacherBlastRadius: 46,
    warmupTicks: 72,
    totalTicks: 4500,
    suddenDeathStartTick: 3420,
    mazeScale: 'standard',
  };

  const tick0 = {
    tick: 0,
    timeRemaining: 75,
    suddenDeathRect,
    rules,
    aliveCount: 2,
    recentEvents: [],
    me: {
      id: 'smoke-self',
      name: 'SmokeBot',
      x: 40,
      y: 40,
      vx: 0,
      vy: 0,
      angle: 0,
      turretAngle: 0,
      turretRelativeAngle: 0,
      radius: 13,
      alive: true,
      ammo: 5,
      maxAmmo: 5,
      fireCooldown: 0,
      shield: false,
      specialWeapon: null,
      laserChargeTicks: 0,
      overdriveTicks: 0,
      cloakTicks: 0,
      ammoBoostTicks: 0,
      ammoCapBoostTicks: 0,
      tacticalItem: null,
      tacticalItemTicks: 0,
      team: null,
      color: '#22c55e',
      accentColor: '#bef264',
      cell: { col: 0, row: 0 },
      bulletsInFlight: 0,
    },
    enemies: [
      {
        id: 'smoke-enemy',
        name: 'TargetDummy',
        x: 200,
        y: 200,
        vx: 0,
        vy: 0,
        angle: Math.PI,
        turretAngle: Math.PI,
        turretRelativeAngle: 0,
        radius: 13,
        alive: true,
        shield: false,
        specialWeapon: null,
        laserChargeTicks: 0,
        overdriveTicks: 0,
        cloakTicks: 0,
        ammoBoostTicks: 0,
        ammoCapBoostTicks: 0,
        tacticalItem: null,
        tacticalItemTicks: 0,
        team: null,
        color: '#ef4444',
        cell: { col: 2, row: 2 },
        bulletsInFlight: 0,
      },
    ],
    allies: [],
    bullets: [],
    powerups: [{ id: 'p-1', kind: 'SHIELD', x: 120, y: 120 }],
    laserWarnings: [],
    map,
  };

  const tick2 = {
    ...tick0,
    tick: 2,
    timeRemaining: 74.96,
    recentEvents: [{ type: 'shot_fired', tick: 1, botId: 'smoke-enemy', weapon: 'NORMAL' }],
    enemies: [
      {
        ...tick0.enemies[0],
        bulletsInFlight: 1,
      },
    ],
    bullets: [
      {
        id: 'b-1',
        ownerId: 'smoke-enemy',
        x: 160,
        y: 40,
        vx: -235,
        vy: 0,
        angle: Math.PI,
        speed: 235,
        radius: 3.5,
        bounces: 0,
        maxBounces: 6,
        ageTicks: 4,
        lifeRemainingTicks: 476,
        kind: 'NORMAL',
        isMine: false,
        canHitOwner: false,
      },
    ],
  };

  return [JSON.stringify(tick0), JSON.stringify(tick2)];
}

const MOCK_STATES_JSON = buildMockValidationStates();

function handleRequest(msg) {
  const { reqId, op } = msg;
  const tickBudgetMs = clamp(Number(msg.tickBudgetMs) || 10, 2, 25);

  if (op === 'validate') {
    const code = typeof msg.code === 'string' ? msg.code : '';
    if (!code.trim()) {
      parentPort.postMessage({ reqId, ok: false, error: 'Bot 代码不能为空' });
      return;
    }
    try {
      const entry = buildIsolatedBotEntry('validate', code, tickBudgetMs);
      for (let i = 0; i < MOCK_STATES_JSON.length; i++) {
        const res = executeEntryTick(entry, MOCK_STATES_JSON[i], tickBudgetMs);
        if (!res.ok) {
          parentPort.postMessage({
            reqId,
            ok: false,
            error: res.timedOut ? `预检超时 (${tickBudgetMs}ms): ${res.error}` : `预检运行错误: ${res.error}`,
          });
          return;
        }
      }
      parentPort.postMessage({ reqId, ok: true });
    } catch (err) {
      parentPort.postMessage({
        reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (op === 'register') {
    const { botId, code } = msg;
    try {
      const entry = buildIsolatedBotEntry(botId, code, tickBudgetMs);
      if (currentBoutMapJson !== null) {
        applyMapToEntry(entry, currentBoutMapJson);
      }
      bots.set(botId, entry);
      parentPort.postMessage({ reqId, ok: true });
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      bots.set(botId, {
        botId,
        context: null,
        memoryJson: '{}',
        strikes: 0,
        overheated: false,
        compileError: errorMsg,
      });
      parentPort.postMessage({ reqId, ok: false, error: errorMsg });
    }
    return;
  }

  if (op === 'setBoutMap') {
    currentBoutMapJson = typeof msg.mapJson === 'string' && msg.mapJson ? msg.mapJson : null;
    try {
      for (const entry of bots.values()) {
        applyMapToEntry(entry, currentBoutMapJson);
      }
      parentPort.postMessage({ reqId, ok: true });
    } catch (err) {
      parentPort.postMessage({
        reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (op === 'tick') {
    const result = runBotTickById(msg.botId, msg.stateJson, tickBudgetMs);
    parentPort.postMessage({ reqId, ...result });
    return;
  }

  if (op === 'batchTick') {
    const items = Array.isArray(msg.items) ? msg.items : [];
    const results = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      results[i] = {
        botId: item.botId,
        ...runBotTickById(item.botId, item.stateJson, tickBudgetMs),
      };
    }
    parentPort.postMessage({ reqId, ok: true, results });
    return;
  }

  if (op === 'reset') {
    const entry = bots.get(msg.botId);
    if (entry) {
      entry.memoryJson = '{}';
      entry.strikes = 0;
      entry.overheated = false;
    }
    parentPort.postMessage({ reqId, ok: true });
    return;
  }

  if (op === 'remove') {
    bots.delete(msg.botId);
    parentPort.postMessage({ reqId, ok: true });
    return;
  }

  parentPort.postMessage({ reqId, ok: false, error: `Unknown sandbox op: ${op}` });
}

parentPort.on('message', handleRequest);
parentPort.postMessage({ type: 'ready' });
