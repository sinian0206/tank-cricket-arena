import crypto from 'node:crypto';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_MAX_PAYLOAD_BYTES = 512 * 1024;
const EMPTY_BUFFER = Buffer.alloc(0);

const OPCODE_CONTINUATION = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_BINARY = 0x2;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

/**
 * Encodes an unmasked RFC 6455 server-to-client WebSocket frame.
 *
 * Supports all three payload length encodings (`< 126`, `126` 16-bit, and
 * `127` 64-bit) as required by RFC 6455 section 5.2.
 *
 * @param {number} opcode RFC 6455 frame opcode.
 * @param {Buffer} [payload=EMPTY_BUFFER] Frame payload bytes.
 * @return {Buffer} Complete wire-ready WebSocket frame.
 */
export function encodeServerFrame(opcode, payload = EMPTY_BUFFER) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
  const len = body.length;
  let header;

  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return len === 0 ? header : Buffer.concat([header, body]);
}

/**
 * Builds an RFC 6455 close frame payload with a 2-byte big-endian status code.
 *
 * @param {number} code WebSocket close status code (e.g., 1000, 1001, 1002, 1009).
 * @param {string} [reason=''] Optional UTF-8 close reason (truncated safely to fit 123 bytes).
 * @return {Buffer} Close frame buffer.
 */
function encodeCloseFrame(code, reason = '') {
  const reasonBuf = reason ? Buffer.from(reason, 'utf8').subarray(0, 123) : EMPTY_BUFFER;
  const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  if (reasonBuf.length > 0) {
    reasonBuf.copy(payload, 2);
  }
  return encodeServerFrame(OPCODE_CLOSE, payload);
}

/**
 * Creates a per-connection RFC 6455 frame parser capable of handling fragmented
 * TCP packets, coalesced multi-frame buffers, and multi-fragment WebSocket messages.
 *
 * @param {{
 *   maxPayloadBytes?: number,
 *   onMessage: (data: string | Buffer, isBinary: boolean) => void,
 *   onPing: (payload: Buffer) => void,
 *   onPong: (payload: Buffer) => void,
 *   onCloseFrame: (code: number, reason: string) => void,
 *   onProtocolError: (code: number, reason: string) => void,
 * }} handlers Frame lifecycle callbacks.
 * @return {{ push: (chunk: Buffer) => void }} Incremental parser instance.
 */
export function createClientFrameParser(handlers) {
  const maxPayloadBytes = handlers.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  let recvBuffer = EMPTY_BUFFER;
  let fragmentOpcode = null;
  let fragmentChunks = [];
  let fragmentBytes = 0;
  let terminated = false;

  function fail(code, reason) {
    if (terminated) {
      return;
    }
    terminated = true;
    recvBuffer = EMPTY_BUFFER;
    fragmentChunks = [];
    handlers.onProtocolError(code, reason);
  }

  function push(chunk) {
    if (terminated || !chunk || chunk.length === 0) {
      return;
    }
    recvBuffer = recvBuffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([recvBuffer, chunk]);

    while (!terminated && recvBuffer.length >= 2) {
      const byte0 = recvBuffer[0];
      const byte1 = recvBuffer[1];
      const fin = (byte0 & 0x80) !== 0;
      const rsv = byte0 & 0x70;
      const opcode = byte0 & 0x0f;
      const masked = (byte1 & 0x80) !== 0;
      const len7 = byte1 & 0x7f;

      if (rsv !== 0) {
        fail(1002, 'Unsupported reserved bits');
        return;
      }
      if (!masked) {
        fail(1002, 'Client frames must be masked');
        return;
      }

      let offset = 2;
      let payloadLen = len7;

      if (len7 === 126) {
        if (recvBuffer.length < 4) {
          break;
        }
        payloadLen = recvBuffer.readUInt16BE(2);
        offset = 4;
      } else if (len7 === 127) {
        if (recvBuffer.length < 10) {
          break;
        }
        const bigLen = recvBuffer.readBigUInt64BE(2);
        if (bigLen > BigInt(maxPayloadBytes)) {
          fail(1009, 'Payload exceeds 512KB limit');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > maxPayloadBytes) {
        fail(1009, 'Payload exceeds 512KB limit');
        return;
      }

      const isControl = opcode >= 0x8;
      if (isControl && (!fin || payloadLen > 125)) {
        fail(1002, 'Invalid control frame');
        return;
      }

      const totalFrameBytes = offset + 4 + payloadLen;
      if (recvBuffer.length < totalFrameBytes) {
        break;
      }

      const maskKey = recvBuffer.subarray(offset, offset + 4);
      const maskedPayload = recvBuffer.subarray(offset + 4, totalFrameBytes);
      const payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = maskedPayload[i] ^ maskKey[i & 3];
      }

      recvBuffer =
        totalFrameBytes === recvBuffer.length
          ? EMPTY_BUFFER
          : Buffer.from(recvBuffer.subarray(totalFrameBytes));

      if (opcode === OPCODE_CLOSE) {
        terminated = true;
        const closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        const closeReason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        handlers.onCloseFrame(closeCode, closeReason);
        return;
      }
      if (opcode === OPCODE_PING) {
        handlers.onPing(payload);
        continue;
      }
      if (opcode === OPCODE_PONG) {
        handlers.onPong(payload);
        continue;
      }

      if (opcode === OPCODE_TEXT || opcode === OPCODE_BINARY) {
        if (fragmentOpcode !== null) {
          fail(1002, 'Interleaved data frame before FIN');
          return;
        }
        if (fin) {
          const isBinary = opcode === OPCODE_BINARY;
          handlers.onMessage(isBinary ? payload : payload.toString('utf8'), isBinary);
        } else {
          fragmentOpcode = opcode;
          fragmentChunks = [payload];
          fragmentBytes = payload.length;
        }
        continue;
      }

      if (opcode === OPCODE_CONTINUATION) {
        if (fragmentOpcode === null) {
          fail(1002, 'Unexpected continuation frame');
          return;
        }
        if (fragmentBytes + payload.length > maxPayloadBytes) {
          fail(1009, 'Fragmented payload exceeds 512KB limit');
          return;
        }
        fragmentChunks.push(payload);
        fragmentBytes += payload.length;
        if (fin) {
          const full = Buffer.concat(fragmentChunks, fragmentBytes);
          const isBinary = fragmentOpcode === OPCODE_BINARY;
          fragmentOpcode = null;
          fragmentChunks = [];
          fragmentBytes = 0;
          handlers.onMessage(isBinary ? full : full.toString('utf8'), isBinary);
        }
        continue;
      }

      fail(1002, 'Unknown opcode');
      return;
    }
  }

  return { push };
}

/**
 * Attaches a zero-dependency RFC 6455 WebSocket server onto an existing Node HTTP server.
 *
 * Uses `node:http` `upgrade` + `node:crypto` SHA-1 handshake, handles arbitrary TCP
 * fragmentation/coalescing, enforces a 512KB client payload limit, responds to pings,
 * and cleans up open sockets on `.close()`.
 *
 * @param {import('node:http').Server} httpServer HTTP server instance.
 * @param {{
 *   path?: string,
 *   maxPayloadBytes?: number,
 *   heartbeatMs?: number,
 *   onConnection?: (client: object, req: import('node:http').IncomingMessage) => void,
 *   onMessage?: (client: object, data: string | Buffer, isBinary: boolean) => void,
 *   onClose?: (client: object) => void,
 * }} [options={}] Server options.
 * @return {{
 *   clients: Set<object>,
 *   send: (client: object, message: string | object) => boolean,
 *   broadcast: (message: string | object) => void,
 *   broadcastJson: (payload: object) => void,
 *   onConnection: (fn: Function) => void,
 *   onMessage: (fn: Function) => void,
 *   close: () => void,
 * }} WebSocket server controller.
 */
export function attachWebSocketServer(httpServer, options = {}) {
  const wsPath = options.path ?? '/ws';
  const maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const heartbeatMs = options.heartbeatMs ?? 25000;
  const clients = new Set();
  const connectionListeners = [];
  const messageListeners = [];

  if (typeof options.onConnection === 'function') {
    connectionListeners.push(options.onConnection);
  }
  if (typeof options.onMessage === 'function') {
    messageListeners.push(options.onMessage);
  }

  let closed = false;
  let clientSeq = 0;

  function writeRaw(client, frameBuffer) {
    if (client.closed || client.socket.destroyed || !client.socket.writable) {
      return false;
    }
    try {
      client.socket.write(frameBuffer);
      return true;
    } catch {
      client.close(1011, 'Write error');
      return false;
    }
  }

  function send(client, message) {
    const text = typeof message === 'string' ? message : JSON.stringify(message);
    return writeRaw(client, encodeServerFrame(OPCODE_TEXT, Buffer.from(text, 'utf8')));
  }

  function broadcast(message) {
    if (clients.size === 0) {
      return;
    }
    const text = typeof message === 'string' ? message : JSON.stringify(message);
    const frame = encodeServerFrame(OPCODE_TEXT, Buffer.from(text, 'utf8'));
    for (const client of clients) {
      writeRaw(client, frame);
    }
  }

  function broadcastJson(payload) {
    broadcast(JSON.stringify(payload));
  }

  function handleUpgrade(req, socket, head) {
    if (closed) {
      socket.destroy();
      return;
    }

    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (pathname !== wsPath) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const upgradeHeader = String(req.headers.upgrade || '').toLowerCase();
    const wsKey = req.headers['sec-websocket-key'];
    if (upgradeHeader !== 'websocket' || typeof wsKey !== 'string' || !wsKey.trim()) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(`${wsKey.trim()}${WS_MAGIC_GUID}`)
      .digest('base64');

    socket.setNoDelay(true);
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey}`,
        '',
        '',
      ].join('\r\n')
    );

    const client = {
      id: ++clientSeq,
      socket,
      closed: false,
      lastSeenAt: Date.now(),
      send: (msg) => send(client, msg),
      close: (code = 1000, reason = '') => {
        if (client.closed) {
          return;
        }
        client.closed = true;
        clients.delete(client);
        if (!socket.destroyed && socket.writable) {
          try {
            socket.end(encodeCloseFrame(code, reason));
          } catch {
            socket.destroy();
          }
        }
        if (typeof options.onClose === 'function') {
          options.onClose(client);
        }
      },
    };

    clients.add(client);

    const parser = createClientFrameParser({
      maxPayloadBytes,
      onMessage: (data, isBinary) => {
        client.lastSeenAt = Date.now();
        for (const fn of messageListeners) {
          fn(client, data, isBinary);
        }
      },
      onPing: (payload) => {
        client.lastSeenAt = Date.now();
        writeRaw(client, encodeServerFrame(OPCODE_PONG, payload));
      },
      onPong: () => {
        client.lastSeenAt = Date.now();
      },
      onCloseFrame: (code, reason) => {
        client.close(code === 1005 ? 1000 : code, reason);
      },
      onProtocolError: (code, reason) => {
        if (!client.closed && !socket.destroyed && socket.writable) {
          try {
            socket.end(encodeCloseFrame(code, reason));
          } catch {
            socket.destroy();
          }
        }
        client.closed = true;
        clients.delete(client);
      },
    });

    socket.on('data', (chunk) => {
      parser.push(chunk);
    });

    socket.on('error', () => {
      client.closed = true;
      clients.delete(client);
      socket.destroy();
    });

    socket.on('close', () => {
      if (!client.closed) {
        client.closed = true;
        clients.delete(client);
        if (typeof options.onClose === 'function') {
          options.onClose(client);
        }
      }
    });

    for (const fn of connectionListeners) {
      fn(client, req);
    }

    // Process bytes already coalesced after the HTTP upgrade headers.
    if (head && head.length > 0) {
      parser.push(head);
    }
  }

  httpServer.on('upgrade', handleUpgrade);

  const heartbeatTimer =
    heartbeatMs > 0
      ? setInterval(() => {
          const pingFrame = encodeServerFrame(OPCODE_PING, EMPTY_BUFFER);
          for (const client of clients) {
            writeRaw(client, pingFrame);
          }
        }, heartbeatMs)
      : null;
  if (heartbeatTimer && typeof heartbeatTimer.unref === 'function') {
    heartbeatTimer.unref();
  }

  return {
    clients,
    send,
    broadcast,
    broadcastJson,
    onConnection(fn) {
      if (typeof fn === 'function') {
        connectionListeners.push(fn);
      }
    },
    onMessage(fn) {
      if (typeof fn === 'function') {
        messageListeners.push(fn);
      }
    },
    close() {
      if (closed) {
        return;
      }
      closed = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
      }
      httpServer.off('upgrade', handleUpgrade);
      for (const client of Array.from(clients)) {
        client.close(1001, 'Server closing');
        client.socket.destroy();
      }
      clients.clear();
    },
  };
}
