import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createArenaRoom } from './arena-room.js';
import { createArenaStore } from './arena-store.js';
import { createBotSandbox } from './bot-sandbox.js';
import { getLanInfo } from './lan-info.js';
import { attachWebSocketServer } from './ws-server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'src', 'web', 'public');
const SHARED_DIR = path.join(PROJECT_ROOT, 'src', 'shared');

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
});

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const payload = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(payload);
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks, totalBytes).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('JSON 请求体必须为对象');
          err.statusCode = 400;
          reject(err);
          return;
        }
        resolve(parsed);
      } catch {
        const err = new Error('无效的 JSON 请求体');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => {
      err.statusCode = 400;
      reject(err);
    });
  });
}

function resolveSafeStaticPath(baseDir, rawRelPath) {
  if (rawRelPath.includes('\0')) {
    return { status: 403, filePath: null };
  }
  const normalizedRel = rawRelPath.replace(/^[/\\]+/, '');
  const resolved = path.resolve(baseDir, normalizedRel);
  const boundaryPrefix = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
  if (resolved !== baseDir && !resolved.startsWith(boundaryPrefix)) {
    return { status: 403, filePath: null };
  }
  return { status: 200, filePath: resolved };
}

async function serveStaticFile(res, method, filePath) {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      sendJson(res, 404, { ok: false, error: 'Not Found' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const content = await fs.readFile(filePath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': content.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(content);
    }
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      sendJson(res, 404, { ok: false, error: 'Not Found' });
      return;
    }
    sendJson(res, 500, { ok: false, error: 'Static file read error' });
  }
}

const POST_ROUTES = new Set([
  '/api/bots',
  '/api/bots/delete',
  '/api/bots/toggle',
  '/api/bots/team',
  '/api/bots/inspect',
  '/api/accounts/login',
  '/api/accounts/garage',
  '/api/accounts/pin',
  '/api/builtin/toggle',
  '/api/settings',
  '/api/control',
  '/api/wallet',
  '/api/wager',
]);

const GET_API_ROUTES = new Set([
  '/api/room',
  '/api/replays',
  '/api/replays/latest',
  '/api/accounts',
  '/api/accounts/garage',
]);

/**
 * Creates and starts the zero-dependency Tank Cricket Arena HTTP + WebSocket server.
 *
 * Serves static workbench (`/`) and broadcast arena (`/arena`) assets along with
 * isomorphic `/shared/*.js` modules, REST mutation/query routes, and the `/ws`
 * RFC 6455 real-time frame broadcaster.
 *
 * @param {{
 *   port?: number,
 *   host?: string,
 *   roundOverMs?: number,
 *   bettingSeconds?: number,
 *   maxBotsPerBout?: number,
 *   tickBudgetMs?: number,
 *   mode?: string,
 *   mazeScale?: string,
 *   randomMutators?: boolean,
 *   bulletTimeDurationMs?: number,
 *   publicDir?: string,
 *   sharedDir?: string,
 * }} [options={}] Server configuration overrides.
 * @return {Promise<{
 *   server: http.Server,
 *   port: number,
 *   host: string,
 *   url: string,
 *   arenaUrl: string,
 *   lanInfo: object,
 *   room: object,
 *   sandbox: object,
 *   wsServer: object,
 *   close: () => Promise<void>,
 * }>} Running server handle.
 */
export async function createArenaServer(options = {}) {
  const requestedPort = options.port !== undefined ? Number(options.port) : 3000;
  const host = options.host ?? '0.0.0.0';
  const publicDir = path.resolve(options.publicDir || PUBLIC_DIR);
  const sharedDir = path.resolve(options.sharedDir || SHARED_DIR);

  const sandbox = createBotSandbox({
    tickBudgetMs: options.tickBudgetMs ?? 10,
    geometryUtilsPath: path.join(sharedDir, 'geometry-utils.js'),
  });

  const store = createArenaStore({
    storePath: options.storePath !== undefined ? options.storePath : null,
  });

  let boundPort = requestedPort || 3000;
  let wsServer = null;
  let room = null;

  const httpServer = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    let decodedPath;
    let rawDecodedPath;
    try {
      const rawUrlPath = String(req.url || '/').split('?')[0];
      rawDecodedPath = decodeURIComponent(rawUrlPath);
      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      decodedPath = decodeURIComponent(parsedUrl.pathname);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Malformed URL' });
      return;
    }

    if (decodedPath.includes('\0') || /(^|[\\/])\.\.([\\/]|$)/.test(rawDecodedPath)) {
      sendJson(res, 403, { ok: false, error: 'Forbidden' });
      return;
    }

    // API method routing guards (supports GET-only, POST-only, and dual GET/POST routes)
    if (decodedPath.startsWith('/api/')) {
      const isReplayItem = decodedPath.startsWith('/api/replays/') && decodedPath !== '/api/replays/latest';
      const isPostRoute = POST_ROUTES.has(decodedPath);
      const isGetRoute = GET_API_ROUTES.has(decodedPath) || isReplayItem;

      if (isPostRoute && method === 'POST') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, err?.statusCode || 400, { ok: false, error: err?.message || 'Bad Request' });
          return;
        }

        let result;
        if (decodedPath === '/api/bots') {
          result = await room.upsertBot(body);
        } else if (decodedPath === '/api/bots/delete') {
          result = await room.deleteBot(body);
        } else if (decodedPath === '/api/bots/toggle') {
          result = room.toggleBot(body);
        } else if (decodedPath === '/api/bots/team') {
          result = room.assignBotTeam(body);
        } else if (decodedPath === '/api/bots/inspect') {
          result = room.inspectBot(body);
        } else if (decodedPath === '/api/accounts/login') {
          result = store.loginOrCreateAccount(body);
        } else if (decodedPath === '/api/accounts/garage') {
          result = store.saveAccountGarage(body);
        } else if (decodedPath === '/api/accounts/pin') {
          result = store.updateAccountPin(body);
        } else if (decodedPath === '/api/builtin/toggle') {
          result = room.toggleBuiltin(body);
        } else if (decodedPath === '/api/settings') {
          result = room.updateSettings(body);
        } else if (decodedPath === '/api/control') {
          result = room.control(body);
        } else if (decodedPath === '/api/wallet') {
          result = room.registerWallet(body);
        } else if (decodedPath === '/api/wager') {
          result = room.placeWager(body);
        }
        sendJson(res, result.status, result.body);
        return;
      }

      if (isGetRoute && (method === 'GET' || method === 'HEAD')) {
        if (decodedPath === '/api/room') {
          sendJson(res, 200, room.getRoomState());
          return;
        }
        if (decodedPath === '/api/accounts') {
          sendJson(res, 200, { ok: true, accounts: store.listAccounts() });
          return;
        }
        if (decodedPath === '/api/accounts/garage') {
          const reqUrl = new URL(req.url || '/', 'http://localhost');
          const accountId = reqUrl.searchParams.get('accountId') || '';
          const sessionToken =
            reqUrl.searchParams.get('sessionToken') ||
            (typeof req.headers['x-session-token'] === 'string' ? req.headers['x-session-token'] : '');
          const result = store.getAccountGarage(accountId, sessionToken);
          sendJson(res, result.status, result.body);
          return;
        }
        if (decodedPath === '/api/replays') {
          sendJson(res, 200, { replays: room.getReplayList() });
          return;
        }
        if (decodedPath === '/api/replays/latest') {
          const latest = room.getLatestReplay();
          if (!latest) {
            sendJson(res, 404, { ok: false, error: '暂无回放记录' });
            return;
          }
          sendJson(res, 200, latest);
          return;
        }
        const replayId = decodedPath.slice('/api/replays/'.length);
        const replay = room.getReplayById(replayId);
        if (!replay) {
          sendJson(res, 404, { ok: false, error: '未找到指定回放' });
          return;
        }
        sendJson(res, 200, replay);
        return;
      }

      if (isPostRoute || isGetRoute) {
        const allowed = [];
        if (isGetRoute) allowed.push('GET');
        if (isPostRoute) allowed.push('POST');
        sendJson(
          res,
          405,
          { ok: false, error: 'Method Not Allowed' },
          { Allow: allowed.join(', ') }
        );
        return;
      }

      sendJson(res, 404, { ok: false, error: 'API route not found' });
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: 'Method Not Allowed' }, { Allow: 'GET, HEAD' });
      return;
    }

    if (decodedPath === '/') {
      await serveStaticFile(res, method, path.join(publicDir, 'index.html'));
      return;
    }
    if (decodedPath === '/arena') {
      await serveStaticFile(res, method, path.join(publicDir, 'arena.html'));
      return;
    }
    if (decodedPath.startsWith('/shared/')) {
      const rel = decodedPath.slice('/shared/'.length);
      const check = resolveSafeStaticPath(sharedDir, rel);
      if (check.status !== 200) {
        sendJson(res, check.status, { ok: false, error: 'Forbidden' });
        return;
      }
      await serveStaticFile(res, method, check.filePath);
      return;
    }

    const check = resolveSafeStaticPath(publicDir, decodedPath);
    if (check.status !== 200) {
      sendJson(res, check.status, { ok: false, error: 'Forbidden' });
      return;
    }
    await serveStaticFile(res, method, check.filePath);
  });

  wsServer = attachWebSocketServer(httpServer, {
    path: '/ws',
    onConnection(client) {
      if (!room) {
        return;
      }
      const snapshotState = room.getRoomState();
      wsServer.send(client, {
        type: 'room_state',
        room: snapshotState,
      });
      if (snapshotState.phase === 'COMBAT' && snapshotState.activeSnapshot) {
        wsServer.send(client, {
          type: 'combat_frame',
          frame: snapshotState.activeSnapshot,
          matchLabel: snapshotState.series?.matchLabel || '',
          mode: snapshotState.series?.mode || 'free_for_all',
          roundIndex: snapshotState.series?.currentRound || 1,
        });
      }
    },
  });

  room = createArenaRoom({
    sandbox,
    store,
    getLanInfo: () => getLanInfo(boundPort),
    broadcast: (payload) => wsServer.broadcastJson(payload),
    roundOverMs: options.roundOverMs,
    bettingSeconds: options.bettingSeconds,
    roundSeconds: options.roundSeconds,
    totalRounds: options.totalRounds,
    maxBotsPerBout: options.maxBotsPerBout,
    warmupSeconds: options.warmupSeconds,
    suddenDeathSeconds: options.suddenDeathSeconds,
    tickBudgetMs: options.tickBudgetMs,
    bulletTimeDurationMs: options.bulletTimeDurationMs,
    mode: options.mode,
    mazeScale: options.mazeScale,
    mapStyle: options.mapStyle,
    mapTheme: options.mapTheme,
    randomMutators: options.randomMutators,
    seedBuiltins: options.seedBuiltins,
  });

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      httpServer.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      httpServer.off('error', onError);
      const addr = httpServer.address();
      if (addr && typeof addr === 'object') {
        boundPort = addr.port;
      }
      resolve();
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(requestedPort, host);
  });

  const lanInfo = getLanInfo(boundPort);
  const localHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  let closed = false;

  async function close() {
    if (closed) {
      return;
    }
    closed = true;
    room.dispose();
    await store.flush();
    wsServer.close();
    if (typeof httpServer.closeAllConnections === 'function') {
      httpServer.closeAllConnections();
    }
    await new Promise((resolve) => {
      httpServer.close(() => resolve());
    });
    await sandbox.close();
  }

  return {
    server: httpServer,
    port: boundPort,
    host,
    url: `http://${localHost}:${boundPort}`,
    arenaUrl: `http://${localHost}:${boundPort}/arena`,
    lanInfo,
    room,
    store,
    sandbox,
    wsServer,
    close,
  };
}

const isMainEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const defaultStorePath = path.join(PROJECT_ROOT, 'data', 'arena-store.json');
  const storePath =
    process.env.TCA_STORE_PATH === 'memory'
      ? null
      : process.env.TCA_STORE_PATH || defaultStorePath;

  const arenaServer = await createArenaServer({ port, host, storePath });
  const { lanInfo } = arenaServer;

  console.log('');
  console.log('======================================================');
  console.log('  电子斗蛐蛐 · Tank Cricket Arena 已启动');
  console.log('------------------------------------------------------');
  console.log(`  主推局域网工作台 (玩家编程/上传): ${lanInfo.primaryUrl}/`);
  console.log(`  主推局域网大屏   (观战/主持人):   ${lanInfo.arenaUrl}`);
  if (lanInfo.allUrls.length > 1) {
    console.log('  其他可用网卡地址:');
    for (const u of lanInfo.allUrls.slice(1)) {
      console.log(`    - ${u}/  |  ${u}/arena`);
    }
  }
  console.log('======================================================');
  console.log('');

  const shutdown = async () => {
    await arenaServer.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
