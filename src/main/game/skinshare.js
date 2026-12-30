'use strict';

/*
 * Общие скины для всех пользователей лаунчера.
 *
 * Как это работает:
 *  1. Каждый клиент запускает локальный HTTP-сервер (только 127.0.0.1) в формате
 *     CustomSkinAPI, который понимает мод CustomSkinLoader.
 *  2. Загруженный в лаунчере скин (base64 PNG) выкладывается в общее хранилище
 *     (MantleDB, namespace из config/server.json → skins) под ключом skins/<ник>.
 *  3. Когда в игре появляется другой игрок с ником X, CustomSkinLoader запрашивает
 *     у локального сервера /X.json и /textures/X.png. Сервер берёт скин из общего
 *     хранилища (с кэшем), поэтому скин виден всем, кто играет через этот лаунчер,
 *     даже если сам игрок сейчас не в сети.
 *  4. Мод CustomSkinLoader скачивается с Modrinth (SHA-1 проверяется) и кладётся в
 *     <gameDir>/mods; конфиг пишется в <gameDir>/CustomSkinLoader/CustomSkinLoader.json.
 *
 * Старый способ (ресурспак resourcepacks/meridian-skin) убирается: он подменял
 * стандартные скины всех игроков и мешал чужим скинам.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const LEGACY_PACK_NAME = 'meridian-skin';
const LEGACY_PACK_ENTRY = `file/${LEGACY_PACK_NAME}`;
const MAX_SHARED_BASE64 = 60 * 1024; // MantleDB: до 64 КБ на запись
const REMOTE_TIMEOUT_MS = 4000;
const REMOTE_CACHE_TTL_MS = 30 * 1000;
const REMOTE_NOT_FOUND_TTL_MS = 10 * 1000;

/* ----------------------------- Общее хранилище ----------------------------- */

function storePath(cfg, suffix) {
  const base = String(cfg.storeUrl || '').replace(/\/+$/, '');
  const ns = encodeURIComponent(String(cfg.namespace || ''));
  return `${base}/v2/${ns}/${suffix}`;
}

function configured(cfg) {
  return Boolean(cfg && cfg.storeUrl && cfg.namespace && cfg.key);
}

/** Читает запись скина из общего хранилища: { skin, updatedAt } или null. */
async function remoteGet(cfg, username) {
  if (!configured(cfg)) return null;
  const res = await fetch(storePath(cfg, `skins/${encodeURIComponent(username)}`), {
    headers: { 'X-Mantle-Key': cfg.key, Accept: 'application/json' },
    signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS)
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`store GET ${res.status}`);
  const data = await res.json();
  if (!data || typeof data.skin !== 'string' || !data.skin) return null;
  return { skin: data.skin, updatedAt: Number(data.updatedAt) || 0 };
}

/** Публикует скин в общем хранилище. */
async function remotePut(cfg, username, entry) {
  if (!configured(cfg)) throw new Error('общее хранилище скинов не настроено');
  const base64 = String((entry && entry.skin) || '');
  if (!base64) throw new Error('пустой скин');
  if (base64.length > MAX_SHARED_BASE64) throw new Error('слишком большой файл для общего хранилища');
  const payload = JSON.stringify({ skin: base64, updatedAt: Number(entry.updatedAt) || Date.now() });
  const res = await fetch(storePath(cfg, `skins/${encodeURIComponent(username)}`), {
    method: 'POST',
    headers: { 'X-Mantle-Key': cfg.key, 'Content-Type': 'application/json' },
    body: payload,
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`store POST ${res.status}${text ? `: ${text.slice(0, 120)}` : ''}`);
  }
  return true;
}

/** Убирает скин из общего хранилища (например, при нажатии «Убрать»). */
async function remoteDelete(cfg, username) {
  if (!configured(cfg)) return false;
  const res = await fetch(storePath(cfg, `skins/${encodeURIComponent(username)}`), {
    method: 'DELETE',
    headers: { 'X-Mantle-Key': cfg.key },
    signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS)
  });
  return res.ok || res.status === 404;
}

/* -------------------------- Локальный CustomSkinAPI ------------------------- */

/**
 * Поднимает локальный HTTP-сервер для CustomSkinLoader.
 * Отдаёт:
 *   GET /<ник>.json       → { username, skins: { default: "<ник>.png" } }
 *   GET /textures/<ник>.png → PNG скина
 * Сначала проверяет локальный профиль (свой скин), затем кэш и общее хранилище.
 */
function startSkinApi(opts) {
  const { getLocalProfile, storeConfig, log } = opts || {};
  const cache = new Map(); // lower(nick) → { profile, fetchedAt }
  const notFound = new Map(); // lower(nick) → timestamp

  async function resolveProfile(username) {
    try {
      const local = typeof getLocalProfile === 'function' ? getLocalProfile(username) : null;
      if (local && local.skin) return { username, skin: local.skin, updatedAt: local.updatedAt || 0 };
    } catch (_) { /* ignore */ }

    const key = username.toLowerCase();
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && now - cached.fetchedAt < REMOTE_CACHE_TTL_MS) return cached.profile;
    const missAt = notFound.get(key);
    if (!cached && missAt && now - missAt < REMOTE_NOT_FOUND_TTL_MS) return null;

    try {
      const remote = await remoteGet(storeConfig, username);
      if (remote) {
        const profile = { username, skin: remote.skin, updatedAt: remote.updatedAt };
        cache.set(key, { profile, fetchedAt: now });
        notFound.delete(key);
        return profile;
      }
      cache.delete(key);
      notFound.set(key, now);
      return null;
    } catch (err) {
      if (log) log(`не удалось получить скин ${username}: ${err.message}`);
      // Хранилище недоступно — отдаём устаревший кэш, если он есть.
      return cached ? cached.profile : null;
    }
  }

  const server = http.createServer(async (req, res) => {
    const send = (code, body, type, headOnly) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
      res.writeHead(code, {
        'Content-Type': type,
        'Content-Length': buf.length,
        'Cache-Control': 'no-store'
      });
      res.end(headOnly ? undefined : buf);
    };
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        send(405, 'method not allowed', 'text/plain; charset=utf-8', false);
        return;
      }
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const jsonMatch = /^\/([A-Za-z0-9_]{3,16})\.json$/.exec(u.pathname);
      const texMatch = /^\/textures\/([A-Za-z0-9_]{3,16})(?:\.[a-f0-9]{6,40})?\.png$/i.exec(u.pathname);
      if (!jsonMatch && !texMatch) {
        send(404, '{"error":"not found"}', 'application/json; charset=utf-8', req.method === 'HEAD');
        return;
      }
      const username = (jsonMatch || texMatch)[1];
      const profile = await resolveProfile(username);
      if (!profile) {
        send(404, '{"error":"skin not found"}', 'application/json; charset=utf-8', req.method === 'HEAD');
        return;
      }
      const png = Buffer.from(profile.skin, 'base64');
      const version = crypto.createHash('sha1').update(png).digest('hex').slice(0, 10);
      if (jsonMatch) {
        // Версия в имени файла: CustomSkinLoader кэширует текстуры в assets/skins по имени
        // без расширения, поэтому при смене скина имя должно меняться — иначе игра
        // продолжит показывать старую текстуру из кэша.
        const body = JSON.stringify({ username, skins: { default: `${username}.${version}.png` } });
        send(200, body, 'application/json; charset=utf-8', req.method === 'HEAD');
      } else {
        send(200, png, 'image/png', req.method === 'HEAD');
      }
    } catch (err) {
      if (log) log(`ошибка локального API скинов: ${err.message}`);
      try { send(500, '{"error":"internal"}', 'application/json; charset=utf-8', false); } catch (_) { /* ignore */ }
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        url: `http://127.0.0.1:${port}/`,
        close: () => { try { server.close(); } catch (_) { /* ignore */ } }
      });
    });
  });
}

/* ---------------------------- CustomSkinLoader ----------------------------- */

function cslConfigPath(gameDir) {
  return path.join(gameDir, 'CustomSkinLoader', 'CustomSkinLoader.json');
}

/** Пишет конфиг CustomSkinLoader, указывающий только на локальный API лаунчера. */
function writeCslConfig(gameDir, port, csl) {
  const dir = path.join(gameDir, 'CustomSkinLoader');
  fs.mkdirSync(dir, { recursive: true });
  const conf = {
    version: String((csl && csl.version) || '15.2'),
    buildNumber: Number(csl && csl.buildNumber) || 42,
    loadlist: [
      {
        name: 'Meridian',
        type: 'CustomSkinAPI',
        root: `http://127.0.0.1:${port}/`,
        userAgent: 'MeridianLauncher'
      }
    ],
    enableTransparentSkin: true,
    forceLoadAllTextures: false,
    enableCape: false,
    threadPoolSize: 2,
    enableLogStdOut: false,
    cacheExpiry: 1,
    forceUpdateSkull: false,
    enableLocalProfileCache: false,
    enableCacheAutoClean: false,
    forceDisableCache: true
  };
  fs.writeFileSync(cslConfigPath(gameDir), `${JSON.stringify(conf, null, 2)}\n`, 'utf8');
}

function sha1(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function fileSha1(file) {
  try { return sha1(fs.readFileSync(file)); } catch (_) { return ''; }
}

/**
 * Проверяет, что в <gameDir>/mods лежит нужный CustomSkinLoader.
 * Если нет — берёт из кэша userData/skin-mod или скачивает с Modrinth (с проверкой SHA-1).
 */
async function ensureSkinMod(gameDir, userDataDir, csl, log) {
  if (!csl || !csl.url || !csl.file) return false;
  const fileName = path.basename(String(csl.file));
  const expected = String(csl.sha1 || '').toLowerCase();
  const modsDir = path.join(gameDir, 'mods');
  const target = path.join(modsDir, fileName);
  const cacheDir = path.join(userDataDir, 'skin-mod');
  const cached = path.join(cacheDir, fileName);
  const matches = (file) => Boolean(expected) && fileSha1(file) === expected;
  const validTarget = () => {
    if (!fs.existsSync(target)) return false;
    return !expected || fileSha1(target) === expected;
  };
  if (validTarget()) return true;
  fs.mkdirSync(modsDir, { recursive: true });
  if (fs.existsSync(cached) && (!expected || matches(cached))) {
    fs.copyFileSync(cached, target);
    return true;
  }

  let res;
  try {
    res = await fetch(csl.url, { signal: AbortSignal.timeout(20000), redirect: 'follow' });
  } catch (err) {
    if (log) log(`не удалось скачать CustomSkinLoader: ${err.message}`);
    return fs.existsSync(target);
  }
  if (!res.ok) {
    if (log) log(`не удалось скачать CustomSkinLoader: HTTP ${res.status}`);
    return fs.existsSync(target);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha1(buf);
  if (expected && got !== expected) {
    if (log) log(`CustomSkinLoader: несовпадение SHA-1 (${got})`);
    return fs.existsSync(target);
  }
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(`${cached}.tmp`, buf);
  fs.renameSync(`${cached}.tmp`, cached);
  fs.writeFileSync(`${target}.tmp`, buf);
  fs.renameSync(`${target}.tmp`, target);
  return true;
}

/* ---------------------- Удаление старого ресурспака ------------------------ */

function parsePackList(text) {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : null;
  } catch (_) {
    return null;
  }
}

/** Убирает file/meridian-skin из options.txt, сохраняя остальные настройки и переводы строк. */
function stripLegacyPackFromOptions(gameDir) {
  const file = path.join(gameDir, 'options.txt');
  if (!fs.existsSync(file)) return;
  const raw = fs.readFileSync(file, 'utf8');
  if (!raw.includes(LEGACY_PACK_ENTRY)) return;
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  let changed = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith('resourcePacks:') || lines[i].startsWith('incompatibleResourcePacks:')) {
      const prefix = lines[i].startsWith('resourcePacks:') ? 'resourcePacks:' : 'incompatibleResourcePacks:';
      const list = parsePackList(lines[i].slice(prefix.length));
      if (!list || !list.includes(LEGACY_PACK_ENTRY)) continue;
      lines[i] = `${prefix}${JSON.stringify(list.filter((item) => item !== LEGACY_PACK_ENTRY))}`;
      changed = true;
    }
  }
  if (changed) fs.writeFileSync(file, lines.join(eol), 'utf8');
}

/** Удаляет ресурспак старой версии (заменён на CustomSkinLoader). */
function removeLegacySkinPack(gameDir) {
  fs.rmSync(path.join(gameDir, 'resourcepacks', LEGACY_PACK_NAME), { recursive: true, force: true });
  stripLegacyPackFromOptions(gameDir);
}

module.exports = {
  MAX_SHARED_BASE64,
  remoteGet,
  remotePut,
  remoteDelete,
  startSkinApi,
  cslConfigPath,
  writeCslConfig,
  ensureSkinMod,
  removeLegacySkinPack
};
