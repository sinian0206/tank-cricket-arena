import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { getLanInfo } from '../src/server/lan-info.js';
import { encodeServerFrame } from '../src/server/ws-server.js';
import { createArenaServer } from '../src/server/main.js';

function maskClientFrame(opcode, payloadBuf, { fin = true } = {}) {
  const maskKey = crypto.randomBytes(4);
  const len = payloadBuf.length;
  let header;
  const firstByte = (fin ? 0x80 : 0x00) | (opcode & 0x0f);

  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = firstByte;
    header[1] = 0x80 | len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = firstByte;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = firstByte;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payloadBuf[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, maskKey, masked]);
}

function parseServerFrames(buf) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const fin = (buf[offset] & 0x80) !== 0;
    const opcode = buf[offset] & 0x0f;
    const masked = (buf[offset + 1] & 0x80) !== 0;
    let len = buf[offset + 1] & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buf.length) break;
      len = buf.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      if (pos + 8 > buf.length) break;
      len = Number(buf.readBigUInt64BE(pos));
      pos += 8;
    }
    if (masked) pos += 4;
    if (pos + len > buf.length) break;
    const payload = buf.subarray(pos, pos + len);
    frames.push({ fin, opcode, payload });
    offset = pos + len;
  }
  return { frames, remaining: buf.subarray(offset) };
}

async function apiJson(baseUrl, path, { method = 'GET', body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}

function waitForWsEvent(wsUrl, predicate, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const events = [];
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for WS event`));
    }, timeoutMs);

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        events.push(msg);
        if (predicate(msg, events)) {
          clearTimeout(timer);
          ws.close();
          resolve({ matched: msg, events });
        }
      } catch {}
    });

    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(err?.error || new Error('WebSocket error'));
    });
  });
}

test('getLanInfo prioritizes physical LAN IPv4 ahead of virtual adapters and falls back offline', () => {
  const mockIfaces = {
    'Loopback Pseudo-Interface 1': [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    'vEthernet (WSL)': [{ address: '172.24.16.1', family: 'IPv4', internal: false }],
    'VMware Network Adapter VMnet8': [{ address: '192.168.188.1', family: 'IPv4', internal: false }],
    'WLAN': [{ address: '192.168.1.42', family: 'IPv4', internal: false }],
    'Ethernet': [{ address: '10.0.0.15', family: 'IPv4', internal: false }],
  };

  const info = getLanInfo(3100, mockIfaces);
  assert.equal(info.port, 3100);
  assert.equal(info.primaryUrl, 'http://192.168.1.42:3100');
  assert.equal(info.arenaUrl, 'http://192.168.1.42:3100/arena');
  assert.equal(info.allUrls[0], 'http://192.168.1.42:3100');
  assert.equal(info.allUrls[1], 'http://10.0.0.15:3100');
  assert.ok(!info.allUrls.some((u) => u.includes('127.0.0.1')));

  const offlineInfo = getLanInfo(3000, {
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
  });
  assert.equal(offlineInfo.primaryUrl, 'http://127.0.0.1:3000');
  assert.equal(offlineInfo.arenaUrl, 'http://127.0.0.1:3000/arena');
});

test('HTTP server enforces static routes, nosniff, path traversal defense, and method guards', async (t) => {
  const srv = await createArenaServer({ port: 0, host: '127.0.0.1' });
  t.after(async () => srv.close());

  for (const route of [
    '/',
    '/arena',
    '/assets-3d/diorama-math.js',
    '/assets-3d/diorama-meshes.js',
    '/assets-3d/diorama-gl-engine.js',
    '/assets-3d/README.md',
    '/shared/simulation.js',
    '/shared/builtin-bots.js',
  ]) {
    const res = await fetch(`${srv.url}${route}`);
    assert.equal(res.status, 200, `${route} expected 200`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }

  for (const legacyRoute of ['/diorama-math.js', '/diorama-meshes.js', '/diorama-gl-engine.js']) {
    const legacyRes = await fetch(`${srv.url}${legacyRoute}`);
    assert.equal(legacyRes.status, 404, `${legacyRoute} should be 404 after move to /assets-3d/`);
  }

  // Path traversal attempts must be rejected with 403.
  async function rawHttpStatus(reqPath) {
    return new Promise((resolve, reject) => {
      const sock = net.connect(srv.port, '127.0.0.1', () => {
        sock.write(`GET ${reqPath} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
      });
      let raw = '';
      sock.on('data', (chunk) => {
        raw += chunk.toString('utf8');
      });
      sock.on('end', () => {
        resolve(Number(raw.split(' ')[1]));
      });
      sock.on('error', reject);
    });
  }

  assert.equal(await rawHttpStatus('/shared/../../package.json'), 403);
  assert.equal(await rawHttpStatus('/shared/%2e%2e/%2e%2e/package.json'), 403);
  assert.equal(await rawHttpStatus('/../../package.json'), 403);

  // Method guards: GET on mutation route -> 405, POST on read route -> 405.
  const getBots = await fetch(`${srv.url}/api/bots`);
  assert.equal(getBots.status, 405);
  const postRoom = await fetch(`${srv.url}/api/room`, { method: 'POST', body: '{}' });
  assert.equal(postRoom.status, 405);
});

test('RFC 6455 WebSocket handles fragmented/coalesced TCP chunks, 126/127 lengths, ping/pong, and 512KB limit', async (t) => {
  const srv = await createArenaServer({ port: 0, host: '127.0.0.1' });
  t.after(async () => srv.close());

  const receivedMessages = [];
  srv.wsServer.onMessage((_client, data) => {
    receivedMessages.push(data);
  });

  // 1. Built-in Node WebSocket receives initial room_state and supports large server frames (<126, 126, 127).
  const initialMsg = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    const timer = setTimeout(() => reject(new Error('WS timeout')), 4000);
    ws.addEventListener('message', (ev) => {
      clearTimeout(timer);
      const parsed = JSON.parse(String(ev.data));
      ws.close();
      resolve(parsed);
    });
  });
  assert.equal(initialMsg.type, 'room_state');
  assert.equal(initialMsg.room.phase, 'LOBBY');

  // Verify server broadcast frames at 126-byte and 70KB (127 extended length) boundaries.
  const largeRecv = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    const got = [];
    const timer = setTimeout(() => reject(new Error('Large broadcast timeout')), 4000);
    ws.addEventListener('open', () => {
      srv.wsServer.broadcast('a'.repeat(300));
      srv.wsServer.broadcast('b'.repeat(70000));
    });
    ws.addEventListener('message', (ev) => {
      const s = String(ev.data);
      if (s.startsWith('a') || s.startsWith('b')) {
        got.push(s);
        if (got.length === 2) {
          clearTimeout(timer);
          ws.close();
          resolve(got);
        }
      }
    });
  });
  assert.equal(largeRecv[0].length, 300);
  assert.equal(largeRecv[1].length, 70000);

  // 2. Raw TCP socket test: coalesced upgrade + byte-by-byte fragmented frames + continuation + ping/pong.
  const rawResult = await new Promise((resolve, reject) => {
    const sock = net.connect(srv.port, '127.0.0.1', () => {
      const wsKey = crypto.randomBytes(16).toString('base64');
      const handshake =
        `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${wsKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`;
      const smallFrame = maskClientFrame(0x1, Buffer.from('hello-coalesced', 'utf8'));
      // Coalesce HTTP upgrade and first WS frame in one write!
      sock.write(Buffer.concat([Buffer.from(handshake, 'utf8'), smallFrame]));
    });

    let acc = Buffer.alloc(0);
    let handshakeDone = false;
    let sawPong = false;

    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error('Raw WS TCP test timed out'));
    }, 5000);

    sock.on('data', (chunk) => {
      acc = Buffer.concat([acc, chunk]);
      if (!handshakeDone) {
        const hdrEnd = acc.indexOf('\r\n\r\n');
        if (hdrEnd === -1) return;
        const headerStr = acc.subarray(0, hdrEnd).toString('utf8');
        assert.ok(headerStr.includes('101 Switching Protocols'));
        handshakeDone = true;
        acc = acc.subarray(hdrEnd + 4);

        // Send fragmented continuation message + 126-length frame + 70KB 127-length frame + ping split across TCP chunks.
        const frag1 = maskClientFrame(0x1, Buffer.from('partA-', 'utf8'), { fin: false });
        const frag2 = maskClientFrame(0x0, Buffer.from('partB', 'utf8'), { fin: true });
        const len126 = maskClientFrame(0x1, Buffer.from('m'.repeat(300), 'utf8'));
        const len127 = maskClientFrame(0x1, Buffer.from('z'.repeat(70000), 'utf8'));
        const ping = maskClientFrame(0x9, Buffer.from('ping-payload', 'utf8'));
        const combined = Buffer.concat([frag1, frag2, len126, len127, ping]);

        // Split combined buffer into uneven TCP chunks.
        sock.write(combined.subarray(0, 7));
        setTimeout(() => sock.write(combined.subarray(7, 500)), 10);
        setTimeout(() => sock.write(combined.subarray(500)), 20);
      }

      if (handshakeDone && acc.length > 0) {
        const parsed = parseServerFrames(acc);
        acc = parsed.remaining;
        for (const frame of parsed.frames) {
          if (frame.opcode === 0xa && frame.payload.toString('utf8') === 'ping-payload') {
            sawPong = true;
            clearTimeout(timer);
            const closeFrame = maskClientFrame(0x8, Buffer.from([0x03, 0xe8]));
            sock.end(closeFrame);
            resolve({ sawPong });
          }
        }
      }
    });

    sock.on('error', reject);
  });

  assert.equal(rawResult.sawPong, true);
  assert.ok(receivedMessages.includes('hello-coalesced'));
  assert.ok(receivedMessages.includes('partA-partB'));
  assert.ok(receivedMessages.includes('m'.repeat(300)));
  assert.ok(receivedMessages.includes('z'.repeat(70000)));

  // 3. Oversized (> 512KB) client frame gets 1009 Close and drops cleanly.
  const closeCode = await new Promise((resolve, reject) => {
    const sock = net.connect(srv.port, '127.0.0.1', () => {
      const wsKey = crypto.randomBytes(16).toString('base64');
      sock.write(
        `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${wsKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      );
    });
    let acc = Buffer.alloc(0);
    let upgraded = false;
    sock.on('data', (chunk) => {
      acc = Buffer.concat([acc, chunk]);
      if (!upgraded) {
        const idx = acc.indexOf('\r\n\r\n');
        if (idx === -1) return;
        upgraded = true;
        acc = acc.subarray(idx + 4);
        // Send header claiming 512KB + 1 bytes payload.
        const header = Buffer.alloc(14);
        header[0] = 0x81;
        header[1] = 0x80 | 127;
        header.writeBigUInt64BE(BigInt(512 * 1024 + 1), 2);
        sock.write(header);
      }
      if (upgraded && acc.length > 0) {
        const parsed = parseServerFrames(acc);
        acc = parsed.remaining;
        for (const f of parsed.frames) {
          if (f.opcode === 0x8 && f.payload.length >= 2) {
            const code = f.payload.readUInt16BE(0);
            sock.destroy();
            resolve(code);
          }
        }
      }
    });
    sock.on('error', reject);
  });
  assert.equal(closeCode, 1009);

  // Sanity check exported encodeServerFrame helper covers <126, 126, and 127.
  assert.equal(encodeServerFrame(0x1, Buffer.alloc(10))[1], 10);
  assert.equal(encodeServerFrame(0x1, Buffer.alloc(200))[1], 126);
  assert.equal(encodeServerFrame(0x1, Buffer.alloc(70000))[1], 127);
});

test('Bot upload, editToken protection, hot-swap during COMBAT, and delete lifecycle', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    bettingSeconds: 0,
    roundOverMs: 80,
    roundSeconds: 3,
    warmupSeconds: 0.1,
    bulletTimeDurationMs: 50,
    seedBuiltins: true,
  });
  t.after(async () => srv.close());

  const validCode1 = `function onTick(state, memory, utils) { return { throttle: 1, turn: 0.2, shoot: true, taunt: 'v1' }; }`;
  const validCode2 = `function onTick(state, memory, utils) { return { throttle: -0.5, turn: -0.2, shoot: true, taunt: 'v2' }; }`;

  // Reject invalid bot code with 400.
  const badRes = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: { name: 'BadBot', code: 'function onTick() { while(true){} }' },
  });
  assert.equal(badRes.status, 400);

  // Create bot -> receives editToken; room listing hides editToken.
  const createRes = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: { name: 'PlayerOne', author: 'Tester', color: '#22c55e', code: validCode1 },
  });
  assert.equal(createRes.status, 200);
  assert.ok(createRes.data.editToken);
  const botId = createRes.data.id;
  const editToken = createRes.data.editToken;

  const roomRes = await apiJson(srv.url, '/api/room');
  const listed = roomRes.data.bots.find((b) => b.id === botId);
  assert.ok(listed);
  assert.equal(listed.editToken, undefined);

  // Wrong editToken -> 403.
  const wrongTokenRes = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: { id: botId, editToken: 'wrong-token', name: 'PlayerOne', code: validCode2 },
  });
  assert.equal(wrongTokenRes.status, 403);

  // Start quick bout -> enters COMBAT -> upload hot-swap queues pendingCode.
  const combatPromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (msg) => msg.type === 'combat_frame'
  );
  const startRes = await apiJson(srv.url, '/api/control', {
    method: 'POST',
    body: { action: 'quick_bout' },
  });
  assert.equal(startRes.status, 200);
  await combatPromise;

  const hotSwapRes = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: { id: botId, editToken, name: 'PlayerOne', code: validCode2 },
  });
  assert.equal(hotSwapRes.status, 200);
  assert.equal(hotSwapRes.data.hasPendingCode, true);
  assert.equal(hotSwapRes.data.queuedForNextBout, true);

  // Stop series and wait clean return to LOBBY, then delete player bot.
  await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'stop_series' } });
  const delRes = await apiJson(srv.url, '/api/bots/delete', { method: 'POST', body: { id: botId } });
  assert.equal(delRes.status, 200);

  const afterDel = await apiJson(srv.url, '/api/room');
  assert.ok(!afterDel.data.bots.some((b) => b.id === botId));
});

test('Quick bout completes, records ReplayPackage, and supports betting + parimutuel/2x + bailout', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    bettingSeconds: 5,
    roundOverMs: 80,
    roundSeconds: 2,
    warmupSeconds: 0.05,
    suddenDeathSeconds: 1.5,
    mazeScale: 'compact',
    bulletTimeDurationMs: 50,
    seedBuiltins: true,
  });
  t.after(async () => srv.close());

  // Disable 2 built-ins so only 2 duel for faster deterministic resolution, and replace with aggressive vs passive bots.
  await apiJson(srv.url, '/api/builtin/toggle', { method: 'POST', body: { id: 'builtin-geometry', enabled: false } });
  await apiJson(srv.url, '/api/builtin/toggle', { method: 'POST', body: { id: 'builtin-berserker', enabled: false } });
  await apiJson(srv.url, '/api/builtin/toggle', { method: 'POST', body: { id: 'builtin-camper', enabled: false } });
  await apiJson(srv.url, '/api/builtin/toggle', { method: 'POST', body: { id: 'builtin-duelist', enabled: false } });

  const hunterRes = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: {
      name: 'HunterBot',
      code: `function onTick(state, memory, utils) {
        const foe = utils.nearest(state.me, state.enemies);
        if (!foe) return { throttle: 0, turn: 0, shoot: false };
        const wp = utils.findMazeNextStep(state.me, foe, state.map);
        const los = utils.hasLineOfSight(state.me, foe, state.map);
        const aimAngle = Math.atan2(foe.y - state.me.y, foe.x - state.me.x);
        if (los) {
          const aligned = Math.abs(utils.angleDiff(state.me.angle, aimAngle)) < 0.25;
          return utils.driveTowardPoint(state.me, foe, { shoot: aligned && state.me.fireCooldown === 0 });
        }
        return utils.driveTowardPoint(state.me, wp, { shoot: false });
      }`,
    },
  });
  const idleRes = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: {
      name: 'SittingDuck',
      code: `function onTick() { return { throttle: 0, turn: 0, shoot: false }; }`,
    },
  });

  const hunterId = hunterRes.data.id;
  const duckId = idleRes.data.id;

  // Register 2 wallets: Alice bets on HunterBot (sole winner -> >=2x), Bob bets 900 on SittingDuck -> loses -> <200 triggers bailout!
  await apiJson(srv.url, '/api/wallet', { method: 'POST', body: { walletId: 'alice', name: 'Alice' } });
  await apiJson(srv.url, '/api/wallet', { method: 'POST', body: { walletId: 'bob', name: 'Bob' } });

  // Start quick bout -> enters BETTING (5s) -> place wagers -> skip_betting -> finishes!
  const startRes = await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'quick_bout' } });
  assert.equal(startRes.status, 200);
  assert.equal(startRes.data.phase, 'BETTING');

  const wAlice = await apiJson(srv.url, '/api/wager', {
    method: 'POST',
    body: { walletId: 'alice', botId: hunterId, amount: 200 },
  });
  assert.equal(wAlice.status, 200);
  assert.equal(wAlice.data.wallet.balance, 800);

  const wBob = await apiJson(srv.url, '/api/wager', {
    method: 'POST',
    body: { walletId: 'bob', botId: duckId, amount: 900 },
  });
  assert.equal(wBob.status, 200);
  assert.equal(wBob.data.wallet.balance, 100);

  const seriesDonePromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (msg) => msg.type === 'series_over',
    10000
  );
  const skipRes = await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'skip_betting' } });
  assert.equal(skipRes.status, 200);

  // Betting during COMBAT must be rejected with 400.
  const midCombatWager = await apiJson(srv.url, '/api/wager', {
    method: 'POST',
    body: { walletId: 'alice', botId: hunterId, amount: 50 },
  });
  assert.equal(midCombatWager.status, 400);

  const { matched: seriesOverMsg, events } = await seriesDonePromise;
  assert.ok(events.some((e) => e.type === 'combat_frame'));
  assert.ok(events.some((e) => e.type === 'round_over'));

  const roomAfter = (await apiJson(srv.url, '/api/room')).data;
  const aliceAfter = roomAfter.walletsLeaderboard.find((w) => w.walletId === 'alice');
  const bobAfter = roomAfter.walletsLeaderboard.find((w) => w.walletId === 'bob');

  // If HunterBot won, Alice got totalPool (1100 -> balance 1900) and Bob got bailed out to 200.
  // If draw occurred on timeout, both were refunded (1000 / 1000).
  if (!roomAfter.lastResult.isDraw && roomAfter.lastResult.winnerId === hunterId) {
    assert.equal(aliceAfter.balance, 1900);
    assert.equal(bobAfter.balance, 200);
    assert.equal(bobAfter.bailouts, 1);
  } else if (roomAfter.lastResult.isDraw) {
    assert.equal(aliceAfter.balance, 1000);
    assert.equal(bobAfter.balance, 1000);
  }

  // Verify ReplayPackage structure.
  const replaysList = (await apiJson(srv.url, '/api/replays')).data.replays;
  assert.equal(replaysList.length, 1);
  const latest = (await apiJson(srv.url, '/api/replays/latest')).data;
  assert.equal(latest.version, 1);
  assert.ok(latest.id);
  assert.ok(latest.createdAt);
  assert.ok(latest.map && Array.isArray(latest.map.walls));
  assert.equal(latest.combatants.length, 2);
  assert.ok(Array.isArray(latest.frames) && latest.frames.length >= 1);
  assert.ok(latest.result && Array.isArray(latest.result.awards));

  const byId = (await apiJson(srv.url, `/api/replays/${latest.id}`)).data;
  assert.equal(byId.id, latest.id);
  assert.equal(seriesOverMsg.type, 'series_over');
});

test('duel_bracket handles non-power-of-two BYEs and crowns champion sequentially', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    mode: 'duel_bracket',
    mazeScale: 'compact',
    bettingSeconds: 0,
    roundOverMs: 60,
    roundSeconds: 2,
    warmupSeconds: 0.05,
    suddenDeathSeconds: 1.5,
    bulletTimeDurationMs: 20,
    seedBuiltins: true,
  });
  t.after(async () => srv.close());

  // Leave exactly 3 built-in bots enabled so BYE auto-advance is exercised!
  await apiJson(srv.url, '/api/builtin/toggle', { method: 'POST', body: { id: 'builtin-camper', enabled: false } });

  const donePromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (msg) => msg.type === 'series_over',
    12000
  );

  const startRes = await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'start_series' } });
  assert.equal(startRes.status, 200);

  const bracket = startRes.data.series.bracket;
  assert.equal(bracket.rounds.length, 2);
  assert.ok(bracket.rounds[0].some((m) => m.status === 'bye' && m.winnerId));

  const { matched } = await donePromise;
  assert.ok(matched.series.championId);
  assert.ok(matched.series.championName);
  assert.equal(matched.series.bracket.rounds[1][0].status, 'done');
});

test('king_of_hill rotates challengers and tracks win streak', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    mode: 'king_of_hill',
    mazeScale: 'compact',
    totalRounds: 2,
    bettingSeconds: 0,
    roundOverMs: 60,
    roundSeconds: 2,
    warmupSeconds: 0.05,
    suddenDeathSeconds: 1.5,
    bulletTimeDurationMs: 20,
    seedBuiltins: true,
  });
  t.after(async () => srv.close());

  // 3 bots enabled -> challenger rotates across 2 bouts.
  await apiJson(srv.url, '/api/builtin/toggle', { method: 'POST', body: { id: 'builtin-camper', enabled: false } });

  const donePromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (msg) => msg.type === 'series_over',
    12000
  );

  const startRes = await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'start_series' } });
  assert.equal(startRes.status, 200);
  assert.ok(startRes.data.series.kingState);
  assert.equal(startRes.data.series.kingState.queueBotIds.length, 1);

  const { matched } = await donePromise;
  assert.ok(matched.series.kingState.kingBotId);
  assert.equal(matched.series.currentRound, 2);

  const replays = (await apiJson(srv.url, '/api/replays')).data.replays;
  assert.equal(replays.length, 2);
});

test('hot-swap applies at next bout start, settings update sandbox budget, and stop_series refunds wagers', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    mazeScale: 'compact',
    bettingSeconds: 5,
    roundOverMs: 60,
    roundSeconds: 2,
    warmupSeconds: 0.05,
    suddenDeathSeconds: 1.5,
    bulletTimeDurationMs: 20,
    seedBuiltins: true,
  });
  t.after(async () => srv.close());

  // Settings validation & updates.
  const badSet = await apiJson(srv.url, '/api/settings', { method: 'POST', body: { mode: 'invalid' } });
  assert.equal(badSet.status, 400);

  const okSet = await apiJson(srv.url, '/api/settings', {
    method: 'POST',
    body: {
      mode: 'free_for_all',
      mazeScale: 'compact',
      roundSeconds: 20,
      totalRounds: 2,
      bettingSeconds: 5,
      maxAmmo: 6,
      maxBounces: 4,
      tankSpeed: 150,
      tickBudgetMs: 8,
    },
  });
  assert.equal(okSet.status, 200);
  assert.equal(okSet.data.settings.tickBudgetMs, 8);
  assert.equal(srv.sandbox.getTickBudgetMs(), 8);

  // Check stop_series refunds open wagers placed during BETTING.
  await apiJson(srv.url, '/api/wallet', { method: 'POST', body: { walletId: 'refund-tester', name: 'Refunder' } });
  await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'quick_bout' } });
  const wRes = await apiJson(srv.url, '/api/wager', {
    method: 'POST',
    body: { walletId: 'refund-tester', botId: 'builtin-geometry', amount: 300 },
  });
  assert.equal(wRes.status, 200);
  assert.equal(wRes.data.wallet.balance, 700);

  await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'stop_series' } });
  const roomAfterStop = (await apiJson(srv.url, '/api/room')).data;
  assert.equal(roomAfterStop.phase, 'LOBBY');
  const refundedWallet = roomAfterStop.walletsLeaderboard.find((w) => w.walletId === 'refund-tester');
  assert.equal(refundedWallet.balance, 1000);

  // Hot-swap verification: create bot with v1, enter COMBAT, upload v2, start next bout -> sees v2 taunt!
  await apiJson(srv.url, '/api/settings', { method: 'POST', body: { bettingSeconds: 0 } });
  const createRes = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: {
      name: 'HotSwapBot',
      code: `function onTick() { return { throttle: 0.2, turn: 0.1, shoot: false, taunt: 'tag-v1' }; }`,
    },
  });
  const botId = createRes.data.id;
  const editToken = createRes.data.editToken;

  const combat1 = waitForWsEvent(`ws://127.0.0.1:${srv.port}/ws`, (m) => m.type === 'combat_frame');
  await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'quick_bout' } });
  await combat1;

  const swapRes = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: {
      id: botId,
      editToken,
      name: 'HotSwapBot',
      code: `function onTick() { return { throttle: 0.4, turn: -0.1, shoot: false, taunt: 'tag-v2' }; }`,
    },
  });
  assert.equal(swapRes.data.queuedForNextBout, true);

  await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'stop_series' } });

  const v2FramePromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (m) => m.type === 'combat_frame' && m.frame?.tanks?.some((tk) => tk.id === botId && tk.tauntText === 'tag-v2')
  );
  await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'quick_bout' } });
  await v2FramePromise;

  const roomDuringBout2 = (await apiJson(srv.url, '/api/room')).data;
  const botView = roomDuringBout2.bots.find((b) => b.id === botId);
  assert.equal(botView.hasPendingCode, false);

  await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'stop_series' } });
  await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'reset_scores' } });
  const resetRoom = (await apiJson(srv.url, '/api/room')).data;
  assert.ok(resetRoom.bots.every((b) => b.score === 0 && b.kills === 0));
});

test('Multi-bot uploads, /api/bots/toggle auth & host mode, delete editToken guard, and maxBotsPerBout cap', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    mazeScale: 'compact',
    bettingSeconds: 5,
    roundOverMs: 60,
    roundSeconds: 2,
    warmupSeconds: 0.05,
    suddenDeathSeconds: 1.5,
    bulletTimeDurationMs: 20,
    seedBuiltins: true,
  });
  t.after(async () => srv.close());

  const simpleCode = `function onTick() { return { throttle: 0.3, turn: 0.1, shoot: false }; }`;

  // Default maxBotsPerBout is 10; GET /api/bots/toggle is rejected with 405.
  const initialRoom = (await apiJson(srv.url, '/api/room')).data;
  assert.equal(initialRoom.settings.maxBotsPerBout, 10);
  const getToggle = await fetch(`${srv.url}/api/bots/toggle`);
  assert.equal(getToggle.status, 405);

  // 1. Unlimited per-player bot uploads (upload 4 custom bots in sequence, including optional enabled: false).
  const createdBots = [];
  for (let i = 0; i < 4; i++) {
    const res = await apiJson(srv.url, '/api/bots', {
      method: 'POST',
      body: {
        name: `GarageTank-${i + 1}`,
        author: 'MultiOwner',
        code: simpleCode,
        ...(i === 3 ? { enabled: false } : {}),
      },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(
      Object.keys(res.data).sort(),
      [
        'bot',
        'botId',
        'deployedSignature',
        'editToken',
        'hasPendingCode',
        'id',
        'ok',
        'queuedForNextBout',
        'slotId',
        'updatedExisting',
      ]
    );
    assert.equal(res.data.ok, true);
    assert.equal(res.data.id, res.data.botId);
    assert.ok(res.data.editToken);
    assert.equal(res.data.bot.enabled, i !== 3);
    createdBots.push(res.data);
  }
  const uniqueIds = new Set(createdBots.map((b) => b.id));
  const uniqueTokens = new Set(createdBots.map((b) => b.editToken));
  assert.equal(uniqueIds.size, 4);
  assert.equal(uniqueTokens.size, 4);

  // 2. POST /api/bots/toggle: wrong editToken -> 403, valid editToken -> 200, omitted host mode -> 200.
  const target = createdBots[0];
  const wrongToggle = await apiJson(srv.url, '/api/bots/toggle', {
    method: 'POST',
    body: { botId: target.id, enabled: false, editToken: 'bad-token' },
  });
  assert.equal(wrongToggle.status, 403);
  assert.equal(wrongToggle.data.ok, false);

  const emptyTokenToggle = await apiJson(srv.url, '/api/bots/toggle', {
    method: 'POST',
    body: { botId: target.id, enabled: false, editToken: '' },
  });
  assert.equal(emptyTokenToggle.status, 403);

  // Valid editToken benches player bot and returns updated bot + room snapshot.
  const benchRes = await apiJson(srv.url, '/api/bots/toggle', {
    method: 'POST',
    body: { botId: target.id, enabled: false, editToken: target.editToken },
  });
  assert.equal(benchRes.status, 200);
  assert.equal(benchRes.data.ok, true);
  assert.equal(benchRes.data.bot.enabled, false);
  assert.ok(benchRes.data.room && Array.isArray(benchRes.data.room.bots));
  assert.equal(benchRes.data.room.bots.find((b) => b.id === target.id)?.enabled, false);

  // Omitted editToken (host on /arena) toggles player bot back on and then off again.
  const hostEnableRes = await apiJson(srv.url, '/api/bots/toggle', {
    method: 'POST',
    body: { id: target.id },
  });
  assert.equal(hostEnableRes.status, 200);
  assert.equal(hostEnableRes.data.bot.enabled, true);

  const hostBenchRes = await apiJson(srv.url, '/api/bots/toggle', {
    method: 'POST',
    body: { botId: target.id, enabled: false },
  });
  assert.equal(hostBenchRes.status, 200);
  assert.equal(hostBenchRes.data.bot.enabled, false);

  // Built-in toggle still works on both /api/bots/toggle and backward-compatible /api/builtin/toggle.
  const builtinOff = await apiJson(srv.url, '/api/bots/toggle', {
    method: 'POST',
    body: { botId: 'builtin-camper', enabled: false },
  });
  assert.equal(builtinOff.status, 200);
  assert.equal(builtinOff.data.bot.enabled, false);
  const builtinOn = await apiJson(srv.url, '/api/builtin/toggle', {
    method: 'POST',
    body: { id: 'builtin-camper', enabled: true },
  });
  assert.equal(builtinOn.status, 200);
  assert.equal(builtinOn.data.bot.enabled, true);
  assert.ok(builtinOn.data.room);

  // 3. POST /api/settings updates maxBotsPerBout clamped to 2..24.
  const lowClamp = await apiJson(srv.url, '/api/settings', {
    method: 'POST',
    body: { maxBotsPerBout: 1 },
  });
  assert.equal(lowClamp.status, 200);
  assert.equal(lowClamp.data.settings.maxBotsPerBout, 2);

  const highClamp = await apiJson(srv.url, '/api/settings', {
    method: 'POST',
    body: { maxBotsPerBout: 99 },
  });
  assert.equal(highClamp.status, 200);
  assert.equal(highClamp.data.settings.maxBotsPerBout, 24);

  const invalidClamp = await apiJson(srv.url, '/api/settings', {
    method: 'POST',
    body: { maxBotsPerBout: 'not-a-number' },
  });
  assert.equal(invalidClamp.status, 200);
  assert.equal(invalidClamp.data.settings.maxBotsPerBout, 24);

  const setFour = await apiJson(srv.url, '/api/settings', {
    method: 'POST',
    body: { maxBotsPerBout: 4 },
  });
  assert.equal(setFour.status, 200);
  assert.equal(setFour.data.settings.maxBotsPerBout, 4);

  // 4 built-ins + 2 enabled custom bots (GarageTank-2, GarageTank-3) = 6 enabled;
  // GarageTank-1 (toggled off) and GarageTank-4 (created with enabled: false) are disabled.
  const bout4 = await apiJson(srv.url, '/api/control', {
    method: 'POST',
    body: { action: 'quick_bout' },
  });
  assert.equal(bout4.status, 200);
  assert.equal(bout4.data.phase, 'BETTING');
  assert.equal(bout4.data.series.activeCombatantIds.length, 4);
  assert.ok(!bout4.data.series.activeCombatantIds.includes(createdBots[0].id));
  assert.ok(!bout4.data.series.activeCombatantIds.includes(createdBots[3].id));

  // Verify combat frame also spawns exactly 4 tanks and excludes disabled bots.
  const combatFramePromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (m) => m.type === 'combat_frame'
  );
  await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'skip_betting' } });
  const { matched: firstFrame } = await combatFramePromise;
  assert.equal(firstFrame.frame.tanks.length, 4);
  assert.ok(!firstFrame.frame.tanks.some((tk) => tk.id === createdBots[0].id || tk.id === createdBots[3].id));

  await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'stop_series' } });

  // Verify maxBotsPerBout > 10 lifts old hardcoded 10-bot cap.
  for (let i = 4; i < 10; i++) {
    const extra = await apiJson(srv.url, '/api/bots', {
      method: 'POST',
      body: { name: `GarageTank-${i + 1}`, author: 'MultiOwner', code: simpleCode },
    });
    assert.equal(extra.status, 200);
  }
  await apiJson(srv.url, '/api/settings', { method: 'POST', body: { maxBotsPerBout: 12 } });
  const bout12 = await apiJson(srv.url, '/api/control', {
    method: 'POST',
    body: { action: 'quick_bout' },
  });
  assert.equal(bout12.status, 200);
  assert.equal(bout12.data.series.activeCombatantIds.length, 12);
  assert.ok(!bout12.data.series.activeCombatantIds.includes(createdBots[0].id));
  assert.ok(!bout12.data.series.activeCombatantIds.includes(createdBots[3].id));
  await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'stop_series' } });

  // 4. POST /api/bots/delete editToken enforcement + host mode + room snapshot in response.
  const wrongDel = await apiJson(srv.url, '/api/bots/delete', {
    method: 'POST',
    body: { botId: createdBots[1].id, editToken: 'wrong-delete-token' },
  });
  assert.equal(wrongDel.status, 403);

  const validDel = await apiJson(srv.url, '/api/bots/delete', {
    method: 'POST',
    body: { botId: createdBots[1].id, editToken: createdBots[1].editToken },
  });
  assert.equal(validDel.status, 200);
  assert.equal(validDel.data.ok, true);
  assert.equal(validDel.data.id, createdBots[1].id);
  assert.ok(validDel.data.room && !validDel.data.room.bots.some((b) => b.id === createdBots[1].id));

  // Omitted editToken (host delete) preserves existing deletion behavior and returns room.
  const hostDel = await apiJson(srv.url, '/api/bots/delete', {
    method: 'POST',
    body: { id: createdBots[2].id },
  });
  assert.equal(hostDel.status, 200);
  assert.equal(hostDel.data.ok, true);
  assert.ok(hostDel.data.room && !hostDel.data.room.bots.some((b) => b.id === createdBots[2].id));
});

const FAST_HUNTER_CODE = `function onTick(state, memory, utils) {
  const foe = utils.nearest(state.me, state.enemies);
  if (!foe) return { throttle: 0, turn: 0, shoot: false };
  const wp = utils.findMazeNextStep(state.me, foe, state.map);
  const los = utils.hasLineOfSight(state.me, foe, state.map);
  const aimAngle = Math.atan2(foe.y - state.me.y, foe.x - state.me.x);
  const dist = utils.distance(state.me, foe);
  if (los && (dist < 110 || state.tick % 24 < 12)) {
    const aligned = Math.abs(utils.angleDiff(state.me.angle, aimAngle)) < 0.22;
    return utils.turnToward(state.me, aimAngle, {
      throttle: 0,
      shoot: aligned && state.me.fireCooldown === 0,
    });
  }
  return utils.driveTowardPoint(state.me, wp, { shoot: false });
}`;

const UNARMED_RUNNER_CODE = `function onTick(state, memory, utils) {
  const foe = utils.nearest(state.me, state.enemies);
  if (!foe) return { throttle: 0, turn: 0, shoot: false };
  const wp = utils.findMazeNextStep(state.me, foe, state.map);
  return utils.driveTowardPoint(state.me, wp, { shoot: false });
}`;

const PASSIVE_DUCK_CODE = `function onTick() { return { throttle: 0, turn: 0, shoot: false }; }`;

test('round_robin completes circle-method pairings, tallies 3/1/0 points, and crowns top standing', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    mode: 'round_robin',
    mazeScale: 'compact',
    bettingSeconds: 0,
    roundOverMs: 40,
    roundSeconds: 1.5,
    warmupSeconds: 0.05,
    suddenDeathSeconds: 1.2,
    bulletTimeDurationMs: 10,
    seedBuiltins: true,
  });
  t.after(async () => srv.close());

  // 3 enabled bots -> 3 unique 1v1 pairings (each plays 2 matches).
  await apiJson(srv.url, '/api/builtin/toggle', { method: 'POST', body: { id: 'builtin-camper', enabled: false } });

  const donePromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (msg) => msg.type === 'series_over',
    12000
  );

  const startRes = await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'start_series' } });
  assert.equal(startRes.status, 200);
  assert.equal(startRes.data.series.mode, 'round_robin');
  assert.equal(startRes.data.series.totalRounds, 3);
  assert.equal(startRes.data.series.robinState.matches.length, 3);
  assert.equal(startRes.data.series.robinState.standings.length, 3);

  const { matched } = await donePromise;
  const rs = matched.series.robinState;
  assert.ok(rs.matches.every((m) => m.status === 'done'));
  assert.equal(rs.currentMatchId, null);
  assert.equal(matched.series.roundHistory.length, 3);

  for (const row of rs.standings) {
    assert.equal(row.played, 2);
    assert.equal(row.wins + row.draws + row.losses, 2);
    assert.equal(row.points, row.wins * 3 + row.draws);
  }
  for (let i = 1; i < rs.standings.length; i++) {
    const prev = rs.standings[i - 1];
    const curr = rs.standings[i];
    assert.ok(
      prev.points > curr.points ||
        (prev.points === curr.points && prev.wins > curr.wins) ||
        (prev.points === curr.points && prev.wins === curr.wins && prev.kills >= curr.kills)
    );
  }
  assert.equal(matched.series.championId, rs.standings[0].id);
  assert.equal(matched.series.championName, rs.standings[0].name);
});

test('elimination_royale knocks out 1 bot per round without eliminating sole winner and crowns survivor', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    mode: 'elimination_royale',
    mazeScale: 'compact',
    bettingSeconds: 0,
    roundOverMs: 40,
    roundSeconds: 1.5,
    warmupSeconds: 0.05,
    suddenDeathSeconds: 1.2,
    bulletTimeDurationMs: 10,
    seedBuiltins: true,
  });
  t.after(async () => srv.close());

  // 3 enabled bots -> 2 rounds to knock out 2 bots and crown 1 survivor.
  await apiJson(srv.url, '/api/builtin/toggle', { method: 'POST', body: { id: 'builtin-camper', enabled: false } });

  const donePromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (msg) => msg.type === 'series_over',
    12000
  );

  const startRes = await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'start_series' } });
  assert.equal(startRes.status, 200);
  assert.equal(startRes.data.series.royaleState.aliveBotIds.length, 3);
  assert.equal(startRes.data.series.royaleState.eliminatedBots.length, 0);

  const { matched, events } = await donePromise;
  const roundOvers = events.filter((e) => e.type === 'round_over');
  assert.equal(roundOvers.length, 2);
  assert.equal(roundOvers[0].series.royaleState.aliveBotIds.length, 2);
  assert.equal(roundOvers[0].series.royaleState.eliminatedBots.length, 1);
  assert.equal(roundOvers[0].series.royaleState.eliminatedBots[0].eliminatedRound, 1);
  assert.ok(typeof roundOvers[0].series.royaleState.eliminatedBots[0].deathCause === 'string');

  // Verify sole round winner was never eliminated in its winning round.
  for (let i = 0; i < roundOvers.length; i++) {
    const rEv = roundOvers[i];
    if (!rEv.result.isDraw && rEv.result.winnerId) {
      const eliminatedThisRound = rEv.series.royaleState.eliminatedBots[i];
      assert.notEqual(eliminatedThisRound.id, rEv.result.winnerId);
    }
  }

  const finalRoyale = matched.series.royaleState;
  assert.equal(finalRoyale.aliveBotIds.length, 1);
  assert.equal(finalRoyale.eliminatedBots.length, 2);
  assert.equal(finalRoyale.eliminatedBots[1].eliminatedRound, 2);
  assert.equal(matched.series.championId, finalRoyale.aliveBotIds[0]);
  assert.equal(matched.series.roundHistory.length, 2);
});

test('bounty_blitz activates activeMutator & bountyState automatically and settings support all 7 modes + randomMutators', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    mode: 'bounty_blitz',
    mazeScale: 'compact',
    totalRounds: 2,
    bettingSeconds: 0,
    roundOverMs: 40,
    roundSeconds: 1.5,
    warmupSeconds: 0.05,
    suddenDeathSeconds: 1.2,
    bulletTimeDurationMs: 10,
    randomMutators: false,
    seedBuiltins: true,
  });
  t.after(async () => srv.close());

  // Verify /api/settings accepts all 7 modes and randomMutators boolean.
  for (const mode of [
    'free_for_all',
    'duel_bracket',
    'king_of_hill',
    'round_robin',
    'elimination_royale',
    'team_clash',
    'bounty_blitz',
  ]) {
    const res = await apiJson(srv.url, '/api/settings', {
      method: 'POST',
      body: { mode, randomMutators: true },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.settings.mode, mode);
    assert.equal(res.data.settings.randomMutators, true);
  }

  // Turn randomMutators back off to verify bounty_blitz still auto-rolls activeMutator.
  const offRes = await apiJson(srv.url, '/api/settings', {
    method: 'POST',
    body: { mode: 'bounty_blitz', randomMutators: false },
  });
  assert.equal(offRes.status, 200);
  assert.equal(offRes.data.settings.randomMutators, false);

  const donePromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (msg) => msg.type === 'series_over',
    12000
  );

  const startRes = await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'start_series' } });
  assert.equal(startRes.status, 200);
  const startMutator = startRes.data.series.activeMutator;
  assert.ok(startMutator && startMutator.id && startMutator.name && startMutator.icon && startMutator.desc);
  const startBounty = startRes.data.series.bountyState;
  assert.ok(startBounty && startBounty.leaderBotId && startBounty.leaderName && startBounty.leaderColor);
  assert.equal(startBounty.bountyBonus, 2);

  const { matched } = await donePromise;
  assert.equal(matched.series.roundHistory.length, 2);
  assert.ok(matched.series.roundHistory.every((r) => typeof r.mutatorName === 'string' && r.mutatorName.length > 0));
  assert.ok(matched.series.bountyState.leaderBotId);
  assert.equal(matched.series.bountyState.bountyBonus, 2);
  assert.ok(matched.series.championId);
});

test('team_clash snake-drafts Red/Blue teams, passes teamByBotId into simulation, and increments redScore/blueScore', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    mode: 'team_clash',
    mazeScale: 'compact',
    totalRounds: 2,
    bettingSeconds: 0,
    roundOverMs: 40,
    roundSeconds: 10,
    warmupSeconds: 0.05,
    suddenDeathSeconds: 0,
    bulletTimeDurationMs: 10,
  });
  t.after(async () => srv.close());

  // Safe tankSpeed (< bulletSpeed 235) + zero wall ricochet eliminates self-kills for deterministic Red sweeps.
  await apiJson(srv.url, '/api/settings', { method: 'POST', body: { tankSpeed: 220, maxBounces: 0 } });

  // Disable built-ins and register 4 deterministic bots so snake-draft pairs Hunters (Red) vs Runners (Blue).
  for (const id of ['builtin-geometry', 'builtin-berserker', 'builtin-camper', 'builtin-duelist']) {
    await apiJson(srv.url, '/api/builtin/toggle', { method: 'POST', body: { id, enabled: false } });
  }
  await apiJson(srv.url, '/api/bots', { method: 'POST', body: { name: '01-RedHunter', code: FAST_HUNTER_CODE } });
  await apiJson(srv.url, '/api/bots', { method: 'POST', body: { name: '02-BlueDuck', code: UNARMED_RUNNER_CODE } });
  await apiJson(srv.url, '/api/bots', { method: 'POST', body: { name: '03-BlueDuck', code: UNARMED_RUNNER_CODE } });
  await apiJson(srv.url, '/api/bots', { method: 'POST', body: { name: '04-RedHunter', code: FAST_HUNTER_CODE } });

  const donePromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (msg) => msg.type === 'series_over',
    20000
  );

  const startRes = await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'start_series' } });
  assert.equal(startRes.status, 200);
  const tsStart = startRes.data.series.teamState;
  assert.equal(tsStart.redBots.length, 2);
  assert.equal(tsStart.blueBots.length, 2);
  assert.equal(tsStart.redScore, 0);
  assert.equal(tsStart.blueScore, 0);

  const { matched, events } = await donePromise;
  const combatFrame = events.find((e) => e.type === 'combat_frame' && Array.isArray(e.frame?.tanks));
  assert.ok(combatFrame);

  // Confirm teamByBotId reached createBoutSimulation and stamped tank.team cleanly.
  const redIds = new Set(tsStart.redBots.map((b) => b.id));
  const blueIds = new Set(tsStart.blueBots.map((b) => b.id));
  for (const tank of combatFrame.frame.tanks) {
    if (redIds.has(tank.id)) assert.equal(tank.team, 'red');
    if (blueIds.has(tank.id)) assert.equal(tank.team, 'blue');
  }

  const tsEnd = matched.series.teamState;
  assert.equal(tsEnd.roundWinners.length, 2);
  assert.ok(tsEnd.redScore + tsEnd.blueScore >= 1, 'Expected at least 1 decisive team bout');
  assert.ok(['red', 'blue', 'draw'].includes(tsEnd.winnerTeam));
  assert.equal(matched.series.roundHistory.length, 2);
  assert.ok(['红队联盟', '蓝队联盟', '红蓝平手'].includes(matched.series.championName));
});

test('king_of_hill tracks bountyPoints, queueBots, history, and awards dethrone bounty bonus', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    mode: 'king_of_hill',
    mazeScale: 'compact',
    totalRounds: 2,
    bettingSeconds: 0,
    roundOverMs: 40,
    roundSeconds: 2.5,
    warmupSeconds: 0.05,
    suddenDeathSeconds: 1.8,
    bulletTimeDurationMs: 10,
  });
  t.after(async () => srv.close());

  for (const id of ['builtin-geometry', 'builtin-berserker', 'builtin-camper', 'builtin-duelist']) {
    await apiJson(srv.url, '/api/builtin/toggle', { method: 'POST', body: { id, enabled: false } });
  }

  // KingBot hunts WeakDuck in Round 1 (earning streak=1, bountyPoints=1), then yields to KingSlayer in Round 2.
  const kingCode = `function onTick(state, memory, utils) {
    const foe = utils.nearest(state.me, state.enemies);
    if (!foe || foe.name === 'KingSlayer') return { throttle: 0, turn: 0, shoot: false };
    const wp = utils.findMazeNextStep(state.me, foe, state.map);
    const los = utils.hasLineOfSight(state.me, foe, state.map);
    const aimAngle = Math.atan2(foe.y - state.me.y, foe.x - state.me.x);
    if (los) {
      const aligned = Math.abs(utils.angleDiff(state.me.angle, aimAngle)) < 0.25;
      return utils.driveTowardPoint(state.me, foe, { shoot: aligned && state.me.fireCooldown === 0 });
    }
    return utils.driveTowardPoint(state.me, wp, { shoot: false });
  }`;

  await apiJson(srv.url, '/api/bots', { method: 'POST', body: { name: 'KingBot', color: '#f59e0b', code: kingCode } });
  await apiJson(srv.url, '/api/bots', { method: 'POST', body: { name: 'WeakDuck', color: '#64748b', code: PASSIVE_DUCK_CODE } });
  const slayerRes = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: { name: 'KingSlayer', color: '#ef4444', code: FAST_HUNTER_CODE },
  });
  const slayerId = slayerRes.data.id;

  const donePromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (msg) => msg.type === 'series_over',
    12000
  );

  const startRes = await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'start_series' } });
  assert.equal(startRes.status, 200);
  const ksStart = startRes.data.series.kingState;
  assert.equal(ksStart.bountyPoints, 0);
  assert.equal(ksStart.queueBotIds.length, 1);
  assert.equal(ksStart.queueBots.length, 1);
  assert.equal(ksStart.queueBots[0].name, 'KingSlayer');
  assert.equal(ksStart.queueBots[0].color, '#ef4444');
  assert.deepEqual(ksStart.history, []);

  const { matched, events } = await donePromise;
  const roundOvers = events.filter((e) => e.type === 'round_over');
  assert.equal(roundOvers.length, 2);

  const ksEnd = matched.series.kingState;
  assert.equal(ksEnd.history.length, 2);
  assert.equal(ksEnd.bountyPoints, ksEnd.streak);
  assert.equal(ksEnd.queueBots.length, ksEnd.queueBotIds.length);
  assert.equal(matched.series.roundHistory.length, 2);

  // If Round 1 was won by KingBot and Round 2 dethroned by KingSlayer, verify exact +1 bounty bonus!
  const r1Hist = ksEnd.history[0];
  const r2Hist = ksEnd.history[1];
  if (r1Hist.winnerName === 'KingBot' && r2Hist.dethroned) {
    assert.equal(r2Hist.bountyAwarded, 1);
    const slayerDelta = roundOvers[1].result.scoresDelta?.[slayerId] ?? 0;
    const slayerEntry = matched.leaderboard.find((b) => b.id === slayerId);
    assert.equal(slayerEntry.score, slayerDelta + 1);
  }
});

test('Default arena starts with zero built-in assistants, supports /api/bots/team multi-faction assignment and map styles', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    mode: 'team_clash',
    mazeScale: 'compact',
    mapStyle: 'fortress',
    mapTheme: 'sandstone',
    totalRounds: 1,
    bettingSeconds: 0,
    roundOverMs: 40,
    roundSeconds: 12,
    warmupSeconds: 0.05,
    suddenDeathSeconds: 0,
    bulletTimeDurationMs: 10,
  });
  t.after(async () => srv.close());

  // 1. Default LAN arena room must start completely free of built-in teaching-assistant bots!
  const initialRoom = (await apiJson(srv.url, '/api/room')).data;
  assert.equal(initialRoom.bots.length, 0, 'Default arena room should contain 0 built-in assistants');
  assert.equal(initialRoom.settings.mapStyle, 'fortress');
  assert.equal(initialRoom.settings.mapTheme, 'sandstone');

  // Verify settings accepts all mapStyle/mapTheme values and rejects unknown ones.
  const badStyle = await apiJson(srv.url, '/api/settings', { method: 'POST', body: { mapStyle: 'lava_world' } });
  assert.equal(badStyle.status, 400);
  const okStyle = await apiJson(srv.url, '/api/settings', {
    method: 'POST',
    body: { mapStyle: 'crossfire', mapTheme: 'blueprint', tankSpeed: 220, maxBounces: 0 },
  });
  assert.equal(okStyle.status, 200);
  assert.equal(okStyle.data.settings.mapStyle, 'crossfire');
  assert.equal(okStyle.data.settings.mapTheme, 'blueprint');

  // 2. Upload 3 custom player bots and assign to 3 distinct factions (red, blue, gold).
  const b1 = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: { name: 'RedAce', code: FAST_HUNTER_CODE, team: 'red' },
  });
  const b2 = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: { name: 'BlueRunner', code: PASSIVE_DUCK_CODE },
  });
  const b3 = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: { name: 'GoldRunner', code: PASSIVE_DUCK_CODE },
  });
  assert.equal(b1.status, 200);
  assert.equal(b1.data.bot.team, 'red');

  // Reject single-faction start when all bots are assigned to red.
  await apiJson(srv.url, '/api/bots/team', {
    method: 'POST',
    body: { assignments: { [b1.data.id]: 'red', [b2.data.id]: 'red', [b3.data.id]: 'red' } },
  });
  const sameTeamStart = await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'start_series' } });
  assert.equal(sameTeamStart.status, 400);

  // Reject invalid team ID with 400.
  const badTeam = await apiJson(srv.url, '/api/bots/team', {
    method: 'POST',
    body: { botId: b2.data.id, team: 'invalid-faction' },
  });
  assert.equal(badTeam.status, 400);

  // Auto-balance across 3 factions -> assigns red, blue, gold cleanly.
  const autoRes = await apiJson(srv.url, '/api/bots/team', {
    method: 'POST',
    body: { autoBalance: true, factionCount: 3 },
  });
  assert.equal(autoRes.status, 200);
  assert.equal(autoRes.data.factionCount, 3);

  // Explicitly pin RedAce->red, BlueRunner->blue, GoldRunner->gold via batch assignment.
  const pinRes = await apiJson(srv.url, '/api/bots/team', {
    method: 'POST',
    body: { assignments: { [b1.data.id]: 'red', [b2.data.id]: 'blue', [b3.data.id]: 'gold' } },
  });
  assert.equal(pinRes.status, 200);
  assert.equal(pinRes.data.room.teamPreview.ready, true);

  const donePromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (msg) => msg.type === 'series_over',
    18000
  );

  const startRes = await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'start_series' } });
  assert.equal(startRes.status, 200);
  assert.equal(startRes.data.series.teamState.factions.length, 3);

  const { matched, events } = await donePromise;
  const firstFrame = events.find((e) => e.type === 'combat_frame' && e.frame?.map);
  assert.ok(firstFrame);
  assert.equal(firstFrame.frame.map.style, 'crossfire');
  assert.equal(firstFrame.frame.map.theme, 'drafting');

  const teamSet = new Set(firstFrame.frame.tanks.map((tk) => tk.team));
  assert.deepEqual([...teamSet].sort(), ['blue', 'gold', 'red']);
  assert.equal(matched.series.teamState.factions.length, 3);
  assert.equal(matched.series.teamState.winnerTeam, 'red');
  assert.equal(matched.series.championName, '红队联盟');

  // Clear all assignments cleanly.
  const clearRes = await apiJson(srv.url, '/api/bots/team', { method: 'POST', body: { clearAll: true } });
  assert.equal(clearRes.status, 200);
  assert.ok(clearRes.data.room.bots.every((b) => b.team === null));
});

test('Default arena server configures 10ms overheat tick budget and disables betting (bettingSeconds: 0) by default', async (t) => {
  const srv = await createArenaServer({ port: 0, host: '127.0.0.1' });
  t.after(async () => srv.close());

  const roomRes = await apiJson(srv.url, '/api/room');
  assert.equal(roomRes.status, 200);
  assert.equal(roomRes.data.settings.tickBudgetMs, 10);
  assert.equal(roomRes.data.settings.bettingSeconds, 0);
  assert.equal(srv.sandbox.getTickBudgetMs(), 10);
});

test('Classic 2D default (classic), zero weather/destructibles/mines, preserved 10 crates & 4-bounce unlimited laser, and full 2D tank style propagation', async (t) => {
  const srv = await createArenaServer({
    port: 0,
    host: '127.0.0.1',
    bettingSeconds: 0,
    roundOverMs: 40,
    roundSeconds: 2,
    warmupSeconds: 0.05,
    bulletTimeDurationMs: 10,
    tickBudgetMs: 15,
  });
  t.after(async () => srv.close());

  // Default mapStyle must be 'classic' (经典迷宫) with zero weather setting
  const initialRoom = (await apiJson(srv.url, '/api/room')).data;
  assert.equal(initialRoom.settings.mapStyle, 'classic');
  assert.equal(initialRoom.settings.weather, undefined);

  // Verify all 6 classic 2D styles + random are accepted and invalid styles rejected
  for (const style of ['classic', 'crossfire', 'fortress', 'pillars', 'corridors', 'open_brawl', 'random']) {
    const res = await apiJson(srv.url, '/api/settings', {
      method: 'POST',
      body: { mapStyle: style },
    });
    assert.equal(res.status, 200, `mapStyle=${style} should be accepted`);
    assert.equal(res.data.settings.mapStyle, style);
  }
  const badStyle = await apiJson(srv.url, '/api/settings', {
    method: 'POST',
    body: { mapStyle: 'nonexistent_diorama_alias' },
  });
  assert.equal(badStyle.status, 400);

  // Restore classic default with ivory theme (legacy 'slate' alias also maps cleanly to 'ivory')
  const setClassic = await apiJson(srv.url, '/api/settings', {
    method: 'POST',
    body: { mapStyle: 'classic', mapTheme: 'ivory' },
  });
  assert.equal(setClassic.status, 200);
  assert.equal(setClassic.data.settings.mapStyle, 'classic');
  assert.equal(setClassic.data.settings.mapTheme, 'ivory');

  // Upload two bots:
  // 1) Explicit 2D visual style (legacy 'SHOGUN' migrates cleanly to 'leopard') + custom barrel/bullet/tread colors
  const firingCode = `function onTick(state) { return { throttle: 0.4, turn: 0.1, shoot: state.me.fireCooldown === 0 }; }`;
  const shogunRes = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: {
      name: 'LeopardUnit',
      color: '#22C55E',
      accentColor: '#BEF264',
      chassisStyle: 'SHOGUN',
      treadStyle: 'NEON',
      barrelColor: '#38BDF8',
      bulletColor: '#F43F5E',
      treadColor: '#A855F7',
      code: firingCode,
    },
  });
  assert.equal(shogunRes.status, 200);
  assert.equal(shogunRes.data.bot.chassisStyle, 'leopard');
  assert.equal(shogunRes.data.bot.treadStyle, 'neon');
  assert.equal(shogunRes.data.bot.barrelColor, '#38bdf8');
  assert.equal(shogunRes.data.bot.bulletColor, '#f43f5e');
  assert.equal(shogunRes.data.bot.treadColor, '#a855f7');

  // 2) Invalid style & color inputs normalize cleanly to auto / ''
  const autoRes = await apiJson(srv.url, '/api/bots', {
    method: 'POST',
    body: {
      name: 'AutoUnit',
      chassisStyle: 'nonexistent_model',
      treadStyle: 'warp_drive',
      barrelColor: 'not-a-hex',
      bulletColor: 'auto',
      treadColor: '#fff',
      code: PASSIVE_DUCK_CODE,
    },
  });
  assert.equal(autoRes.status, 200);
  assert.equal(autoRes.data.bot.chassisStyle, 'auto');
  assert.equal(autoRes.data.bot.treadStyle, 'auto');
  assert.equal(autoRes.data.bot.barrelColor, '');
  assert.equal(autoRes.data.bot.bulletColor, '');
  assert.equal(autoRes.data.bot.treadColor, '');

  // Verify room listing preserves all 5 visual style fields
  const roomState = (await apiJson(srv.url, '/api/room')).data;
  const listedShogun = roomState.bots.find((b) => b.id === shogunRes.data.id);
  assert.equal(listedShogun?.chassisStyle, 'leopard');
  assert.equal(listedShogun?.treadStyle, 'neon');
  assert.equal(listedShogun?.barrelColor, '#38bdf8');
  assert.equal(listedShogun?.bulletColor, '#f43f5e');
  assert.equal(listedShogun?.treadColor, '#a855f7');

  // Capture live combat_frame (including map metadata & a live bullet fired by ShogunUnit)
  const framesPromise = waitForWsEvent(
    `ws://127.0.0.1:${srv.port}/ws`,
    (m, all) =>
      m.type === 'combat_frame' &&
      all.some((ev) => ev.type === 'combat_frame' && ev.frame?.map) &&
      Array.isArray(m.frame?.bullets) &&
      m.frame.bullets.some((b) => b.ownerId === shogunRes.data.id),
    8000
  );
  const startRes = await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'quick_bout' } });
  assert.equal(startRes.status, 200);

  const { matched: bulletFrameMsg, events } = await framesPromise;
  const mapFrame = events.find((ev) => ev.type === 'combat_frame' && ev.frame?.map)?.frame;
  const liveFrame = bulletFrameMsg.frame;

  // Classic 2D map invariants: zero diorama / solidCells / destructible walls
  assert.ok(mapFrame?.map, 'initial combat_frame must carry map');
  assert.equal(mapFrame.map.style, 'classic');
  assert.equal(mapFrame.map.theme, 'ivory');
  assert.equal(mapFrame.map.diorama, undefined, 'classic 2D map must not emit diorama metadata');
  assert.equal(mapFrame.map.solidCells, undefined, 'classic 2D map must not emit solidCells');
  assert.ok(
    Array.isArray(mapFrame.map.walls) && mapFrame.map.walls.every((w) => !w.destructible),
    'classic 2D map must contain zero destructible walls'
  );

  // Zero weather / destructibles / mines on live combat_frame; laser arrays preserved
  assert.equal(liveFrame.mines, undefined, 'live combat_frame must not contain mines');
  assert.equal(liveFrame.weather, undefined, 'live combat_frame must not contain weather');
  assert.equal(liveFrame.destroyedWallIds, undefined, 'live combat_frame must not contain destroyedWallIds');
  assert.equal(liveFrame.damagedWalls, undefined, 'live combat_frame must not contain damagedWalls');
  assert.ok(Array.isArray(liveFrame.laserWarnings), 'live combat_frame must preserve laserWarnings for 3-bounce laser');
  assert.ok(Array.isArray(liveFrame.laserBeams), 'live combat_frame must preserve laserBeams for 3-bounce laser');

  // Verify full style propagation on live tank snapshots & bullet snapshot
  const shogunTank = liveFrame.tanks.find((tk) => tk.id === shogunRes.data.id);
  const autoTank = liveFrame.tanks.find((tk) => tk.id === autoRes.data.id);
  assert.equal(shogunTank?.chassisStyle, 'leopard');
  assert.equal(typeof shogunTank?.turretAngle, 'number');
  assert.equal(shogunTank?.treadStyle, 'neon');
  assert.equal(shogunTank?.barrelColor, '#38bdf8');
  assert.equal(shogunTank?.bulletColor, '#f43f5e');
  assert.equal(shogunTank?.treadColor, '#a855f7');
  assert.equal(typeof shogunTank?.cloakTicks, 'number');
  assert.equal(typeof shogunTank?.ammoBoostTicks, 'number');
  assert.equal(typeof shogunTank?.ammoCapBoostTicks, 'number');
  assert.equal(shogunTank?.tacticalItem, null);
  assert.equal(typeof shogunTank?.tacticalItemTicks, 'number');
  assert.equal(typeof shogunTank?.laserChargeTicks, 'number');
  assert.equal(shogunTank?.stunTicks, undefined, 'tank snapshot must omit removed stunTicks');
  assert.equal(shogunTank?.surfaceZone, undefined, 'tank snapshot must omit removed surfaceZone');

  assert.ok(
    ['classic', 'abrams', 'leopard', 't90m', 'ztz99a', 'tiger', 'merkava', 'challenger', 'leclerc'].includes(autoTank?.chassisStyle),
    `auto tank must resolve to concrete 2D chassisStyle, got ${autoTank?.chassisStyle}`
  );
  assert.ok(
    ['classic', 'neon', 'spark', 'frost', 'flame', 'pixel', 'stealth'].includes(autoTank?.treadStyle),
    `auto tank must resolve to concrete 2D treadStyle, got ${autoTank?.treadStyle}`
  );
  assert.equal(autoTank?.barrelColor, '');
  assert.equal(autoTank?.bulletColor, '');
  assert.equal(autoTank?.treadColor, '');

  const shogunBullet = liveFrame.bullets.find((b) => b.ownerId === shogunRes.data.id);
  assert.equal(shogunBullet?.bulletColor, '#f43f5e', 'fired bullet must inherit custom bulletColor');

  // Confirm preserved 10-crate pool & 3-bounce 10-tick unlimited laser + 2-bounce breacher + pocket items
  const { CRATE_KINDS, buildPublicRules } = await import('../src/shared/simulation.js');
  assert.equal(CRATE_KINDS.length, 10);
  assert.equal(CRATE_KINDS.includes('MINE'), false);
  const rules = buildPublicRules();
  assert.equal(rules.laserBounces, 3);
  assert.equal(rules.laserMaxRange, null);
  assert.equal(rules.laserChargeTicks, 10);
  assert.equal(rules.breacherBounces, 2);
  assert.equal(rules.ammoCapBoostTicks, 600);
  assert.equal(rules.ammoCapBonus, 2);
  assert.equal(rules.tacticalItemTicks, 600);

  await apiJson(srv.url, '/api/control', { method: 'POST', body: { action: 'stop_series' } });
});

test('Host account system & disk persistence survive server restart / LAN IP change and support click-to-inspect code editing', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tca-store-'));
  const storePath = path.join(tmpDir, 'arena-store.json');
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const botCodeV1 = `function onTick(state, memory, utils) { return { throttle: 0.4, turn: 0.2, turretTurn: -0.5, shoot: false }; }`;
  const botCodeV2 = `function onTick(state, memory, utils) { return { throttle: 0.8, turn: 0, aimAngle: 1.2, shoot: true }; }`;

  // === Server Lifecycle 1 ===
  const srv1 = await createArenaServer({ port: 0, host: '127.0.0.1', storePath });
  let accountId;
  let sessionToken;
  let deployedBotId;
  try {
    // 1. Create a PIN-protected host account
    const loginRes = await apiJson(srv1.url, '/api/accounts/login', {
      method: 'POST',
      body: { username: '老王装甲厂', pin: '2026' },
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.data.ok, true);
    assert.equal(loginRes.data.created, true);
    assert.equal(loginRes.data.account.hasPin, true);
    accountId = loginRes.data.account.accountId;
    sessionToken = loginRes.data.sessionToken;

    // Wrong PIN must be rejected
    const badPin = await apiJson(srv1.url, '/api/accounts/login', {
      method: 'POST',
      body: { username: '老王装甲厂', pin: '9999' },
    });
    assert.equal(badPin.status, 403);

    // 2. Save multi-tank garage to host disk
    const saveGarageRes = await apiJson(srv1.url, '/api/accounts/garage', {
      method: 'POST',
      body: {
        accountId,
        sessionToken,
        activeSlotId: 'slot-classic',
        slots: [
          {
            slotId: 'slot-classic',
            name: '经典一号',
            chassisStyle: 'classic',
            color: '#2f6f4e',
            accentColor: '#8fbc94',
            code: botCodeV1,
          },
          {
            slotId: 'slot-abrams',
            name: 'M1A2 突击',
            chassisStyle: 'abrams',
            color: '#c93424',
            accentColor: '#f2d3a8',
            code: botCodeV2,
          },
        ],
      },
    });
    assert.equal(saveGarageRes.status, 200);
    assert.equal(saveGarageRes.data.ok, true);

    // 3. Deploy a tank owned by this account
    const uploadRes = await apiJson(srv1.url, '/api/bots', {
      method: 'POST',
      body: {
        accountId,
        sessionToken,
        name: '经典一号',
        author: '老王装甲厂',
        chassisStyle: 'classic',
        color: '#2f6f4e',
        accentColor: '#8fbc94',
        code: botCodeV1,
      },
    });
    assert.equal(uploadRes.status, 200);
    deployedBotId = uploadRes.data.id;
  } finally {
    await srv1.close();
  }

  assert.equal(fs.existsSync(storePath), true, 'Host store JSON must be atomically written to disk');

  // === Server Lifecycle 2 (simulates host restart OR LAN IP change!) ===
  const srv2 = await createArenaServer({ port: 0, host: '127.0.0.1', storePath });
  t.after(async () => srv2.close());

  // 1. Account directory & deployed bot automatically restored on boot!
  const accountsRes = await apiJson(srv2.url, '/api/accounts');
  assert.equal(accountsRes.status, 200);
  assert.equal(accountsRes.data.accounts.length, 1);
  assert.equal(accountsRes.data.accounts[0].username, '老王装甲厂');
  assert.equal(accountsRes.data.accounts[0].tankCount, 2);

  const roomRes = await apiJson(srv2.url, '/api/room');
  assert.equal(roomRes.status, 200);
  const restoredBot = roomRes.data.bots.find((b) => b.id === deployedBotId);
  assert.ok(restoredBot, 'Deployed bot must survive server restart on host');
  assert.equal(restoredBot.chassisStyle, 'classic');

  // 2. Re-login from a fresh browser (new LAN IP, empty localStorage) with username + PIN restores entire garage!
  const reloginRes = await apiJson(srv2.url, '/api/accounts/login', {
    method: 'POST',
    body: { username: '老王装甲厂', pin: '2026' },
  });
  assert.equal(reloginRes.status, 200);
  assert.equal(reloginRes.data.created, false);
  assert.equal(reloginRes.data.account.slots.length, 2);
  assert.equal(reloginRes.data.account.slots[1].chassisStyle, 'abrams');
  const freshToken = reloginRes.data.sessionToken;

  // 2b. Verify GET /api/accounts/garage restores session on page reload (and rejects DELETE with Allow: GET, POST)
  const getGarageRes = await apiJson(
    srv2.url,
    `/api/accounts/garage?accountId=${encodeURIComponent(accountId)}&sessionToken=${encodeURIComponent(freshToken)}`
  );
  assert.equal(getGarageRes.status, 200);
  assert.equal(getGarageRes.data.ok, true);
  assert.equal(getGarageRes.data.account.slots.length, 2);
  assert.equal(getGarageRes.data.account.slots[1].chassisStyle, 'abrams');

  const badMethodGarageRes = await fetch(`${srv2.url}/api/accounts/garage`, { method: 'DELETE' });
  assert.equal(badMethodGarageRes.status, 405);
  assert.equal(badMethodGarageRes.headers.get('allow'), 'GET, POST');

  // 3. Click-to-inspect bot: unauthenticated visitor cannot steal PIN-protected owner's code
  const guestInspect = await apiJson(srv2.url, '/api/bots/inspect', {
    method: 'POST',
    body: { botId: deployedBotId },
  });
  assert.equal(guestInspect.status, 200);
  assert.equal(guestInspect.data.editable, false);
  assert.equal(guestInspect.data.requiresOwnerLogin, true);
  assert.equal(guestInspect.data.code, undefined);

  // Owner inspecting with new sessionToken gets editable: true and can update code without old browser editToken!
  const ownerInspect = await apiJson(srv2.url, '/api/bots/inspect', {
    method: 'POST',
    body: { botId: deployedBotId, accountId, sessionToken: freshToken },
  });
  assert.equal(ownerInspect.status, 200);
  assert.equal(ownerInspect.data.editable, true);
  assert.equal(ownerInspect.data.code, botCodeV1);

  const hotUpdateRes = await apiJson(srv2.url, '/api/bots', {
    method: 'POST',
    body: {
      botId: deployedBotId,
      accountId,
      sessionToken: freshToken,
      name: '经典一号改',
      chassisStyle: 'classic',
      color: '#2f6f4e',
      accentColor: '#8fbc94',
      code: botCodeV2,
    },
  });
  assert.equal(hotUpdateRes.status, 200);
  assert.equal(hotUpdateRes.data.bot.name, '经典一号改');

  // 4. Persisted PIN session survives host restart (original pre-restart sessionToken still works!)
  const preRestartSessionCheck = await apiJson(
    srv2.url,
    `/api/accounts/garage?accountId=${encodeURIComponent(accountId)}&sessionToken=${encodeURIComponent(sessionToken)}`
  );
  assert.equal(
    preRestartSessionCheck.status,
    200,
    'PIN-protected sessionToken must survive server restart cleanly without silent 401 logout'
  );
  assert.equal(preRestartSessionCheck.data.account.username, '老王装甲厂');

  // 5. Strict duplicate-name prohibition: deploying a different slot with the same name returns 409 Conflict
  const dupDeployRes = await apiJson(srv2.url, '/api/bots', {
    method: 'POST',
    body: {
      slotId: 'slot-duplicate-attempt',
      accountId,
      sessionToken: freshToken,
      name: '  经典一号改  ',
      chassisStyle: 'tiger',
      code: botCodeV1,
    },
  });
  assert.equal(dupDeployRes.status, 409);
  assert.equal(dupDeployRes.data.duplicateName, true);

  // 6. Deploying a brand-new bot with slotId auto-mirrors into the account garage on disk even without POST /api/accounts/garage!
  const thirdBotRes = await apiJson(srv2.url, '/api/bots', {
    method: 'POST',
    body: {
      slotId: 'slot-tiger-auto',
      accountId,
      sessionToken: freshToken,
      name: '虎式王牌',
      chassisStyle: 'tiger',
      code: botCodeV2,
    },
  });
  assert.equal(thirdBotRes.status, 200);
  assert.equal(thirdBotRes.data.updatedExisting, false);
  const tigerBotId = thirdBotRes.data.id;

  // Re-deploying the SAME slotId without botId seamlessly updates the original bot instead of spawning a duplicate!
  const rebindBySlotRes = await apiJson(srv2.url, '/api/bots', {
    method: 'POST',
    body: {
      slotId: 'slot-tiger-auto',
      accountId,
      sessionToken: freshToken,
      name: '虎式王牌',
      chassisStyle: 'tiger',
      code: botCodeV1,
    },
  });
  assert.equal(rebindBySlotRes.status, 200);
  assert.equal(rebindBySlotRes.data.updatedExisting, true);
  assert.equal(rebindBySlotRes.data.id, tigerBotId);

  // Logging in immediately shows all 3 tanks (including auto-mirrored 虎式王牌!)
  const afterDeployLogin = await apiJson(srv2.url, '/api/accounts/login', {
    method: 'POST',
    body: { username: '老王装甲厂', pin: '2026' },
  });
  assert.equal(afterDeployLogin.status, 200);
  const slotNames = afterDeployLogin.data.account.slots.map((s) => s.name);
  assert.ok(slotNames.includes('虎式王牌'), `Expected 虎式王牌 in account slots, got: ${slotNames.join(', ')}`);

  // Deleting bot from arena detaches remoteBotId from account slot without erasing the saved script
  const delRes = await apiJson(srv2.url, '/api/bots/delete', {
    method: 'POST',
    body: { botId: tigerBotId, accountId, sessionToken: freshToken },
  });
  assert.equal(delRes.status, 200);
  const afterDelGarage = await apiJson(
    srv2.url,
    `/api/accounts/garage?accountId=${encodeURIComponent(accountId)}&sessionToken=${encodeURIComponent(freshToken)}`
  );
  const detachedTiger = afterDelGarage.data.account.slots.find((s) => s.name === '虎式王牌');
  assert.ok(detachedTiger, 'Deleting from arena must keep tank script safely in account garage');
  assert.equal(detachedTiger.remoteBotId, null);
});
