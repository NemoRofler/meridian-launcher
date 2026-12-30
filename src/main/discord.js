'use strict';

/* Discord Rich Presence через локальный IPC Discord (без сторонних библиотек).
   Показывает активность «В лаунчере» сразу после запуска и «В игре», когда игра запущена.
   Нужен Application ID из Discord Developer Portal (config/server.json → discord.clientId). */

const net = require('net');
const path = require('path');

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;
const RECONNECT_MS = 15000;
const MAX_TEXT = 128;

/** Собирает кадр протокола Discord IPC: 4 байта op + 4 байта длины + JSON (little-endian). */
function encodeFrame(op, payload) {
  const json = Buffer.from(JSON.stringify(payload === undefined ? {} : payload), 'utf8');
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0);
  head.writeInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
}

/** Разбирает все полные кадры из буфера. Возвращает { frames, rest }. */
function decodeFrames(buffer) {
  const frames = [];
  let buf = buffer;
  while (buf.length >= 8) {
    const op = buf.readInt32LE(0);
    const len = buf.readInt32LE(4);
    if (len < 0 || len > 1024 * 1024) break;
    if (buf.length < 8 + len) break;
    const body = buf.subarray(8, 8 + len).toString('utf8');
    let data = null;
    try { data = JSON.parse(body); } catch (_) { data = null; }
    frames.push({ op, data });
    buf = buf.subarray(8 + len);
  }
  return { frames, rest: buf };
}

function cut(text) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1)}…` : value;
}

function pipeCandidates(platform = process.platform, env = process.env, index = 0) {
  if (platform === 'win32') return [`\\\\?\\pipe\\discord-ipc-${index}`];
  const base = env.XDG_RUNTIME_DIR || env.TMPDIR || env.TMP || env.TEMP || '/tmp';
  return [path.join(base, `discord-ipc-${index}`), path.join('/tmp', `discord-ipc-${index}`)];
}

/**
 * Создаёт клиент Rich Presence.
 * opts: clientId, logger, connect (для тестов: (socketPath) => net.Socket), reconnectMs.
 */
function createDiscordPresence({ clientId, logger = console, connect = null, reconnectMs = RECONNECT_MS } = {}) {
  const id = String(clientId || '').trim();
  let socket = null;
  let ready = false;
  let closed = false;
  let activity = null;
  let startedAt = Math.floor(Date.now() / 1000);
  let reconnectTimer = null;
  let connectAttempt = 0;
  let seq = 0;

  function log(msg) {
    try { logger.warn('[discord]', msg); } catch (_) { /* ignore */ }
  }

  function send(op, payload) {
    if (!socket || socket.destroyed) return false;
    try {
      socket.write(encodeFrame(op, payload));
      return true;
    } catch (_) {
      return false;
    }
  }

  function activityPayload() {
    if (!activity) return null;
    const payload = {
      details: cut(activity.details),
      state: cut(activity.state),
      timestamps: { start: startedAt },
      instance: false
    };
    if (activity.largeImageKey) payload.assets = { large_image: activity.largeImageKey, large_text: cut(activity.largeImageText || '') };
    return payload;
  }

  function pushActivity() {
    if (!ready) return;
    seq += 1;
    send(OP_FRAME, {
      cmd: 'SET_ACTIVITY',
      args: { pid: process.pid, activity: activityPayload() },
      nonce: `${process.pid}-${seq}`
    });
  }

  function scheduleReconnect() {
    if (closed || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      tryConnect();
    }, reconnectMs);
    if (reconnectTimer && typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
  }

  function cleanupSocket() {
    const old = socket;
    socket = null;
    ready = false;
    if (old) {
      try { old.removeAllListeners(); } catch (_) { /* ignore */ }
      try { old.destroy(); } catch (_) { /* ignore */ }
    }
  }

  function tryConnect() {
    if (closed) return;
    const index = connectAttempt % 10;
    const paths = pipeCandidates(process.platform, process.env, index);
    connectAttempt += 1;
    const makeSocket = connect || ((p) => net.createConnection(p));
    let sock;
    try {
      sock = makeSocket(paths[0]);
    } catch (_) {
      scheduleReconnect();
      return;
    }
    if (!sock) {
      scheduleReconnect();
      return;
    }
    socket = sock;
    let buffer = Buffer.alloc(0);
    let settled = false;

    sock.on('connect', () => {
      settled = true;
      send(OP_HANDSHAKE, { v: 1, client_id: id });
    });
    sock.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
      const { frames, rest } = decodeFrames(buffer);
      buffer = rest;
      for (const frame of frames) {
        if (frame.op === OP_PING) {
          send(OP_PONG, frame.data || {});
        } else if (frame.op === OP_FRAME && frame.data && frame.data.evt === 'READY') {
          ready = true;
          connectAttempt = 0;
          pushActivity();
        } else if (frame.op === OP_FRAME && frame.data && frame.data.evt === 'ERROR') {
          log(`Discord отклонил активность: ${frame.data.data && frame.data.data.message ? frame.data.data.message : 'неизвестная ошибка'}`);
        }
      }
    });
    sock.on('error', () => {
      if (socket !== sock) return;
      cleanupSocket();
      scheduleReconnect();
    });
    sock.on('close', () => {
      if (socket !== sock) return;
      cleanupSocket();
      scheduleReconnect();
    });
    if (!settled) {
      // Если соединение не установилось быстро, пробуем следующий канал.
      const timer = setTimeout(() => {
        if (socket === sock && !settled) {
          cleanupSocket();
          scheduleReconnect();
        }
      }, 1500);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }
  }

  function start() {
    if (!id || !/^\d{15,25}$/.test(id)) {
      log('не указан корректный clientId — Rich Presence выключен');
      return false;
    }
    closed = false;
    startedAt = Math.floor(Date.now() / 1000);
    tryConnect();
    return true;
  }

  function setActivity(next) {
    activity = next && next.details ? {
      details: next.details,
      state: next.state || '',
      largeImageKey: next.largeImageKey || '',
      largeImageText: next.largeImageText || ''
    } : null;
    pushActivity();
  }

  function destroy() {
    closed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    cleanupSocket();
  }

  return { start, setActivity, destroy, isReady: () => ready };
}

module.exports = { encodeFrame, decodeFrames, pipeCandidates, createDiscordPresence, OP_HANDSHAKE, OP_FRAME, OP_PING, OP_PONG };
