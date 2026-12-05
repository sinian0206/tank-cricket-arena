import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_FILE = path.join(__dirname, 'sandbox-worker-thread.js');
const DEFAULT_GEOMETRY_UTILS_PATH = path.resolve(__dirname, '../shared/geometry-utils.js');

const DEFAULT_SAFE_ACTION = Object.freeze({
  throttle: 0,
  turn: 0,
  turretTurn: null,
  aimAngle: null,
  shoot: false,
  useItem: false,
  taunt: '',
  debugDraw: [],
});

function clampTickBudget(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num)) {
    return 10;
  }
  return Math.max(2, Math.min(25, Math.round(num)));
}

/**
 * Creates an isolated bot script execution sandbox backed by a dedicated
 * `node:worker_threads` worker and per-bot `node:vm` null-prototype contexts.
 *
 * State and memory cross the worker/VM boundary strictly as JSON strings, and
 * `src/shared/geometry-utils.js` is evaluated inside each VM context so no host
 * objects or prototype chains are ever exposed to untrusted bot scripts.
 *
 * @param {{ tickBudgetMs?: number, geometryUtilsPath?: string }} [options={}] Sandbox options.
 * @return {{
 *   validateBotSource: (code: string) => Promise<{ ok: boolean, error?: string }>,
 *   registerBot: (botId: string, code: string) => Promise<{ ok: boolean, error?: string }>,
 *   setBoutMap: (mapObj: object | string | null) => Promise<{ ok: boolean, error?: string }>,
 *   runTick: (botId: string, stateOrJson: object | string) => Promise<object>,
 *   runBatchTicks: (entries: Array<{ botId: string, state?: object, stateJson?: string }>) => Promise<Array<object>>,
 *   resetBot: (botId: string) => Promise<{ ok: boolean }>,
 *   removeBot: (botId: string) => Promise<{ ok: boolean }>,
 *   setTickBudgetMs: (ms: number) => number,
 *   getTickBudgetMs: () => number,
 *   getBotStatus: (botId: string) => { strikes: number, overheated: boolean } | null,
 *   close: () => Promise<void>,
 * }} Sandbox controller.
 */
export function createBotSandbox(options = {}) {
  let tickBudgetMs = clampTickBudget(options.tickBudgetMs ?? 10);
  const geometryUtilsPath = options.geometryUtilsPath || DEFAULT_GEOMETRY_UTILS_PATH;

  let worker = null;
  let readyPromise = null;
  let nextReqId = 1;
  let closed = false;
  let currentBoutMapJson = null;

  const pending = new Map();
  const registeredBots = new Map();
  const botStatuses = new Map();

  function buildFallbackResult(botId, { timedOut, error, strikes, overheated, durationMs }) {
    return {
      botId,
      ok: false,
      timedOut,
      error,
      strikes,
      overheated,
      memoryCapped: false,
      memorySize: 2,
      durationMs,
      ...DEFAULT_SAFE_ACTION,
      action: { ...DEFAULT_SAFE_ACTION },
    };
  }

  function rejectAllPending(reason) {
    for (const [reqId, item] of pending.entries()) {
      clearTimeout(item.watchdog);
      pending.delete(reqId);
      item.reject(new Error(reason));
    }
  }

  function spawnWorker() {
    if (closed) {
      return Promise.reject(new Error('Bot sandbox is closed'));
    }

    // Clear execArgv so host flags (e.g. --input-type=module) do not break Worker module boot.
    const w = new Worker(WORKER_FILE, {
      workerData: { geometryUtilsPath },
      execArgv: [],
    });
    worker = w;

    readyPromise = new Promise((resolve, reject) => {
      let settled = false;

      const onMessage = (msg) => {
        if (msg && msg.type === 'ready') {
          if (!settled) {
            settled = true;
            resolve();
          }
          return;
        }
        if (!msg || typeof msg.reqId !== 'number') {
          return;
        }
        const entry = pending.get(msg.reqId);
        if (!entry) {
          return;
        }
        clearTimeout(entry.watchdog);
        pending.delete(msg.reqId);
        entry.resolve(msg);
      };

      const onError = (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
        if (worker === w) {
          worker = null;
          readyPromise = null;
          rejectAllPending(err?.message || 'Sandbox worker crashed');
        }
      };

      const onExit = (code) => {
        if (!settled) {
          settled = true;
          reject(new Error(`Sandbox worker exited prematurely (${code})`));
        }
        if (worker === w) {
          worker = null;
          readyPromise = null;
          rejectAllPending(`Sandbox worker exited (${code})`);
        }
      };

      w.on('message', onMessage);
      w.on('error', onError);
      w.on('exit', onExit);
    });

    return readyPromise;
  }

  async function ensureWorkerReady() {
    if (closed) {
      throw new Error('Bot sandbox is closed');
    }
    if (!worker || !readyPromise) {
      await spawnWorker();
      // Re-register active bots and restore cached bout map after an unexpected worker respawn.
      for (const [botId, code] of registeredBots.entries()) {
        await sendOp('register', { botId, code, tickBudgetMs });
      }
      if (currentBoutMapJson !== null) {
        await sendOp('setBoutMap', { mapJson: currentBoutMapJson, tickBudgetMs });
      }
      return;
    }
    await readyPromise;
  }

  async function sendOp(op, payload, watchdogMs = 0) {
    await ensureWorkerReady();
    const currentWorker = worker;
    if (!currentWorker) {
      throw new Error('Sandbox worker unavailable');
    }

    const reqId = nextReqId++;
    return new Promise((resolve, reject) => {
      const watchdog =
        watchdogMs > 0
          ? setTimeout(() => {
              pending.delete(reqId);
              if (worker === currentWorker) {
                worker = null;
                readyPromise = null;
                currentWorker.terminate().catch(() => {});
              }
              reject(new Error(`Sandbox worker watchdog exceeded ${watchdogMs}ms`));
            }, watchdogMs)
          : null;

      pending.set(reqId, { resolve, reject, watchdog });
      currentWorker.postMessage({ reqId, op, ...payload });
    });
  }

  // Warm up the worker thread immediately so initial ticks avoid thread-spawn jitter.
  spawnWorker().catch(() => {});

  return {
    setTickBudgetMs(ms) {
      tickBudgetMs = clampTickBudget(ms);
      return tickBudgetMs;
    },

    getTickBudgetMs() {
      return tickBudgetMs;
    },

    getBotStatus(botId) {
      const status = botStatuses.get(botId);
      return status ? { ...status } : null;
    },

    async validateBotSource(code) {
      if (closed) {
        return { ok: false, error: 'Sandbox is closed' };
      }
      try {
        const res = await sendOp(
          'validate',
          { code: typeof code === 'string' ? code : '', tickBudgetMs },
          Math.max(500, tickBudgetMs * 20)
        );
        return res.ok ? { ok: true } : { ok: false, error: res.error || '校验失败' };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },

    async registerBot(botId, code) {
      if (closed) {
        return { ok: false, error: 'Sandbox is closed' };
      }
      registeredBots.set(botId, code);
      botStatuses.set(botId, { strikes: 0, overheated: false });
      try {
        const res = await sendOp(
          'register',
          { botId, code, tickBudgetMs },
          Math.max(500, tickBudgetMs * 20)
        );
        return res.ok ? { ok: true } : { ok: false, error: res.error || '注册失败' };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },

    /**
     * Caches a frozen isolated bout map inside every registered bot VM context once per bout.
     *
     * @param {object | string | null} mapObj Public map object (or pre-serialized JSON) to cache.
     * @return {Promise<{ ok: boolean, error?: string }>} Status response.
     */
    async setBoutMap(mapObj) {
      if (closed) {
        return { ok: false, error: 'Sandbox is closed' };
      }
      currentBoutMapJson =
        mapObj == null ? null : typeof mapObj === 'string' ? mapObj : JSON.stringify(mapObj);
      try {
        const res = await sendOp(
          'setBoutMap',
          { mapJson: currentBoutMapJson, tickBudgetMs },
          Math.max(500, tickBudgetMs * 20)
        );
        return res.ok ? { ok: true } : { ok: false, error: res.error || '缓存地图失败' };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },

    async runTick(botId, stateOrJson) {
      if (closed) {
        return buildFallbackResult(botId, {
          timedOut: false,
          error: 'Sandbox is closed',
          strikes: 0,
          overheated: false,
          durationMs: 0,
        });
      }
      const stateJson =
        typeof stateOrJson === 'string' ? stateOrJson : JSON.stringify(stateOrJson ?? {});
      const watchdogMs = Math.max(250, tickBudgetMs * 20);
      try {
        const res = await sendOp('tick', { botId, stateJson, tickBudgetMs }, watchdogMs);
        botStatuses.set(botId, {
          strikes: Number(res.strikes) || 0,
          overheated: Boolean(res.overheated),
        });
        return res;
      } catch (err) {
        const prev = botStatuses.get(botId) || { strikes: 0, overheated: false };
        const strikes = prev.strikes + 1;
        const overheated = strikes >= 10;
        botStatuses.set(botId, { strikes, overheated });
        return buildFallbackResult(botId, {
          timedOut: true,
          error: err instanceof Error ? err.message : String(err),
          strikes,
          overheated,
          durationMs: watchdogMs,
        });
      }
    },

    /**
     * Executes all active bots for a decision tick in a single Worker IPC round-trip.
     * Each entry's `state` may omit `map` when `setBoutMap(publicMap)` has been called.
     *
     * @param {Array<{ botId: string, state?: object, stateJson?: string }>} entries Batch entries.
     * @return {Promise<Array<object>>} Ordered list of `{ botId, ...tickResult }` records.
     */
    async runBatchTicks(entries) {
      if (!Array.isArray(entries) || entries.length === 0) {
        return [];
      }
      if (closed) {
        return entries.map((entry) =>
          buildFallbackResult(entry.botId, {
            timedOut: false,
            error: 'Sandbox is closed',
            strikes: 0,
            overheated: false,
            durationMs: 0,
          })
        );
      }

      const items = new Array(entries.length);
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        items[i] = {
          botId: entry.botId,
          stateJson:
            typeof entry.stateJson === 'string'
              ? entry.stateJson
              : JSON.stringify(entry.state ?? {}),
        };
      }

      const watchdogMs = Math.max(250, tickBudgetMs * 20 * items.length);
      try {
        const res = await sendOp('batchTick', { items, tickBudgetMs }, watchdogMs);
        const results = Array.isArray(res.results) ? res.results : [];
        for (let i = 0; i < results.length; i++) {
          const r = results[i];
          if (r && r.botId) {
            botStatuses.set(r.botId, {
              strikes: Number(r.strikes) || 0,
              overheated: Boolean(r.overheated),
            });
          }
        }
        return results;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return items.map((item) => {
          const prev = botStatuses.get(item.botId) || { strikes: 0, overheated: false };
          const strikes = prev.strikes + 1;
          const overheated = strikes >= 10;
          botStatuses.set(item.botId, { strikes, overheated });
          return buildFallbackResult(item.botId, {
            timedOut: true,
            error: errMsg,
            strikes,
            overheated,
            durationMs: watchdogMs,
          });
        });
      }
    },

    async resetBot(botId) {
      if (closed) {
        return { ok: false };
      }
      botStatuses.set(botId, { strikes: 0, overheated: false });
      try {
        await sendOp('reset', { botId }, 500);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },

    async removeBot(botId) {
      registeredBots.delete(botId);
      botStatuses.delete(botId);
      if (closed || !worker) {
        return { ok: true };
      }
      try {
        await sendOp('remove', { botId }, 500);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },

    async close() {
      if (closed) {
        return;
      }
      closed = true;
      rejectAllPending('Bot sandbox closed');
      const activeWorker = worker;
      worker = null;
      readyPromise = null;
      if (activeWorker) {
        await activeWorker.terminate();
      }
    },
  };
}
