'use strict';

const { app, BrowserWindow, ipcMain, shell, dialog, Menu, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const dns = require('dns');
const crypto = require('crypto');
const javaRuntime = require('./game/java');
const skinShare = require('./game/skinshare');
const { createGameLauncher } = require('./game/launcher');
const { autoUpdater } = require('electron-updater');
const { createUpdater } = require('./updater');
const { createDiscordPresence } = require('./discord');
const logexport = require('./game/logexport');

app.setName('Meridian Launcher');
// Dev-хук: отдельная папка данных (state, скины, Java) для тестовых запусков.
if (process.env.MERIDIAN_USER_DATA) {
  try { app.setPath('userData', path.resolve(process.env.MERIDIAN_USER_DATA)); } catch (_) { /* ignore */ }
}
if (process.platform === 'win32') app.setAppUserModelId('ru.meridian.launcher');

const APP_ROOT = path.join(__dirname, '..', '..');
const CONFIG_DIR = app.isPackaged ? path.join(process.resourcesPath, 'config') : path.join(APP_ROOT, 'config');

const DEFAULT_SETTINGS = {
  memory: 4,
  javaPath: '',
  javaMode: '',
  gameDir: '',
  closeOnLaunch: true,
  fullscreen: true,
  showConsole: false,
  autoVerify: true
};

const DEFAULT_STATE = () => ({
  profile: { nickname: 'NemoRofler', skinFile: '', skinName: '' },
  settings: { ...DEFAULT_SETTINGS }
});

let mainWindow = null;
let state = DEFAULT_STATE();
let config = null;
let content = { mods: [] };
let stateFile = '';
let demoOnline = 0;
let gameLauncher = null;
let updater = null;
let skinApi = null;
let skinApiReady = null;
let skinSyncQueue = Promise.resolve();
let lastUploadSig = '';
let discordPresence = null;

/* ------------------------------------------------------------------ */
/* Config & state                                                      */
/* ------------------------------------------------------------------ */

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.warn(`[config] Не удалось прочитать ${file}:`, err.message);
    return fallback;
  }
}

function loadConfig() {
  const fallback = {
    server: {
      name: 'Меридиан',
      tagline: 'Эпоха открытий',
      season: 'Сезон I',
      address: 'play.meridian-mc.ru',
      port: 25565,
      slots: 35,
      demoOnline: 32,
      demoStatus: false
    },
    game: { minecraft: '1.21.1', loader: 'NeoForge', loaderVersion: '21.1.219', build: '1.4.0' },
    links: { discord: 'https://discord.gg/9kQc9zNkjn' },
    skins: { storeUrl: '', namespace: '', key: '', csl: {} },
    discord: { enabled: true, clientId: '', largeImageKey: '', largeImageText: '', launcherDetails: 'В лаунчере', gameDetails: 'В игре' }
  };
  const loaded = readJson(path.join(CONFIG_DIR, 'server.json'), {});
  config = {
    server: { ...fallback.server, ...(loaded.server || {}) },
    game: { ...fallback.game, ...(loaded.game || {}) },
    links: { ...fallback.links, ...(loaded.links || {}) },
    skins: { ...fallback.skins, ...(loaded.skins || {}) },
    discord: { ...fallback.discord, ...(loaded.discord || {}) }
  };
  const loadedContent = readJson(path.join(CONFIG_DIR, 'content.json'), { mods: [] });
  content = { mods: Array.isArray(loadedContent.mods) ? loadedContent.mods : [] };
  demoOnline = Number.isFinite(config.server.demoOnline) ? config.server.demoOnline : 32;
}

function defaultGameDir() {
  return path.join(os.homedir(), 'AppData', 'Roaming', '.meridian');
}

/* ------------------------------------------------------------------ */
/* Скин пользователя                                                   */
/* ------------------------------------------------------------------ */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SKIN_DIMENSIONS = [[64, 64], [64, 32], [128, 128], [128, 64]];
const MAX_SKIN_BYTES = 4 * 1024 * 1024;

function skinsDir() {
  return path.join(app.getPath('userData'), 'skins');
}

function skinPath() {
  return state.profile.skinFile ? path.join(skinsDir(), path.basename(state.profile.skinFile)) : '';
}

/** Профиль для рендерера: поля состояния + data URL скина для превью. */
function profilePayload() {
  const payload = {
    nickname: state.profile.nickname,
    skinFile: state.profile.skinFile,
    skinName: state.profile.skinName,
    skinDataUrl: ''
  };
  const file = skinPath();
  if (file) {
    try {
      if (fs.existsSync(file)) payload.skinDataUrl = `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
    } catch (_) { /* файл мог быть удалён — просто нет превью */ }
  }
  return payload;
}

function validateSkinBuffer(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) return { ok: false, error: 'Пустой файл' };
  if (buf.length > MAX_SKIN_BYTES) return { ok: false, error: 'Файл слишком большой (максимум 4 МБ)' };
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return { ok: false, error: 'Это не PNG-файл. Нужен скин в формате PNG' };
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return { ok: false, error: 'Повреждённый PNG-файл' };
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!SKIN_DIMENSIONS.some(([w, h]) => w === width && h === height)) {
    return { ok: false, error: `Нужен скин 64×64 или 64×32 (выбран файл ${width}×${height})` };
  }
  return { ok: true, width, height };
}

function skinStoreConfig() {
  return (config && config.skins) || {};
}

/** Профиль для локального CustomSkinAPI: свой скин отдаётся сразу, без сети. */
function localSkinProfile(username) {
  if (!state.profile.skinFile) return null;
  if (String(username).toLowerCase() !== String(state.profile.nickname).toLowerCase()) return null;
  const file = skinPath();
  if (!file) return null;
  try {
    const buf = fs.readFileSync(file);
    return { username: state.profile.nickname, skin: buf.toString('base64'), updatedAt: fs.statSync(file).mtimeMs };
  } catch (_) {
    return null;
  }
}

function ensureSkinApi() {
  if (!skinApiReady) {
    skinApiReady = skinShare.startSkinApi({
      getLocalProfile: localSkinProfile,
      storeConfig: skinStoreConfig(),
      log: (msg) => console.warn('[skins]', msg)
    }).then((api) => {
      skinApi = api;
      return api;
    }).catch((err) => {
      console.warn('[skins] не удалось запустить локальный API скинов:', err.message);
      skinApiReady = null;
      throw err;
    });
  }
  return skinApiReady;
}

/** Публикует текущий скин в общем хранилище, чтобы его видели другие игроки с лаунчером. */
function shareCurrentSkin(force) {
  const cfg = skinStoreConfig();
  const nickname = state.profile.nickname;
  const file = skinPath();
  if (!nickname || !file) return;
  let buf;
  try { buf = fs.readFileSync(file); } catch (_) { return; }
  const base64 = buf.toString('base64');
  if (base64.length > skinShare.MAX_SHARED_BASE64) {
    console.warn('[skins] скин слишком большой для общего хранилища — его увидят только на этом компьютере');
    return;
  }
  const sig = `${nickname}:${crypto.createHash('sha1').update(buf).digest('hex')}`;
  if (!force && sig === lastUploadSig) return;
  lastUploadSig = sig;
  skinShare.remotePut(cfg, nickname, { skin: base64, updatedAt: Date.now() })
    .catch((err) => {
      lastUploadSig = '';
      console.warn('[skins] не удалось опубликовать скин:', err.message);
    });
}

function unshareSkin(nickname) {
  if (!nickname) return;
  lastUploadSig = '';
  skinShare.remoteDelete(skinStoreConfig(), nickname)
    .catch((err) => console.warn('[skins] не удалось удалить общий скин:', err.message));
}

async function doSyncSkinToGameDir() {
  const dir = state.settings.gameDir || defaultGameDir();
  const src = skinPath();
  const hasSkin = Boolean(src && fs.existsSync(src));
  try {
    const target = path.join(dir, 'meridian-skin.png');
    fs.mkdirSync(dir, { recursive: true });
    if (hasSkin) {
      fs.copyFileSync(src, target);
    } else if (fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  } catch (_) { /* папка игры может быть недоступна — не критично */ }
  // Старый ресурспак подменял стандартные скины всех игроков — убираем его.
  try { skinShare.removeLegacySkinPack(dir); } catch (_) { /* не критично */ }

  let api = null;
  try { api = await ensureSkinApi(); } catch (_) { /* без локального API скины не раздаются */ }
  const cfg = skinStoreConfig();
  if (api && cfg && cfg.csl) {
    try { skinShare.writeCslConfig(dir, api.port, cfg.csl); } catch (err) { console.warn('[skins] конфиг CustomSkinLoader:', err.message); }
  }
  if (hasSkin) shareCurrentSkin();
  if (api && cfg && cfg.csl) {
    try {
      await skinShare.ensureSkinMod(dir, app.getPath('userData'), cfg.csl, (msg) => console.warn('[skins]', msg));
    } catch (err) {
      console.warn('[skins] CustomSkinLoader:', err.message);
    }
  }
}

/**
 * Готовит папку игры к показу общих скинов: копия скина, конфиг и мод CustomSkinLoader.
 * Вызовы выполняются последовательно, чтобы не конфликтовать при записи файлов.
 */
function syncSkinToGameDir() {
  const run = () => doSyncSkinToGameDir();
  skinSyncQueue = skinSyncQueue.then(run, run).catch((err) => {
    console.warn('[skins]', err.message);
  });
  return skinSyncQueue;
}

function applySkinFile(sourcePath) {
  let buf;
  try {
    buf = fs.readFileSync(sourcePath);
  } catch (_) {
    return { ok: false, error: 'Не удалось прочитать выбранный файл' };
  }
  const checked = validateSkinBuffer(buf);
  if (!checked.ok) return checked;
  try {
    fs.mkdirSync(skinsDir(), { recursive: true });
    fs.writeFileSync(path.join(skinsDir(), 'custom-skin.png'), buf);
    state.profile.skinFile = 'custom-skin.png';
    state.profile.skinName = path.basename(sourcePath).slice(0, 120);
    saveState();
    syncSkinToGameDir();
    return { ok: true, profile: profilePayload() };
  } catch (_) {
    return { ok: false, error: 'Не удалось сохранить скин' };
  }
}

function loadState() {
  const base = DEFAULT_STATE();
  // Первый запуск: файла состояния ещё нет — это нормально, не засоряем консоль.
  const loaded = fs.existsSync(stateFile) ? readJson(stateFile, {}) : {};
  const rawProfile = loaded.profile && typeof loaded.profile === 'object' ? loaded.profile : {};
  state = {
    profile: {
      nickname: typeof rawProfile.nickname === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(rawProfile.nickname.trim())
        ? rawProfile.nickname.trim()
        : base.profile.nickname,
      skinFile: typeof rawProfile.skinFile === 'string' ? path.basename(rawProfile.skinFile) : '',
      skinName: typeof rawProfile.skinName === 'string' ? rawProfile.skinName.slice(0, 120) : ''
    },
    settings: { ...base.settings, ...(loaded.settings || {}) }
  };
  if (!state.profile.skinFile || !fs.existsSync(path.join(skinsDir(), state.profile.skinFile))) {
    state.profile.skinFile = '';
    state.profile.skinName = '';
  }
  if (!state.settings.gameDir) state.settings.gameDir = defaultGameDir();
  if (!['system', 'bundled', ''].includes(state.settings.javaMode)) state.settings.javaMode = '';
  delete state.settings.demoLaunch;
}

function saveState() {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    console.error('[state] Ошибка сохранения:', err.message);
  }
}

function mergedMods() {
  // Список модов сборки теперь справочный: выбор и переключатели убраны.
  return content.mods.map((mod) => {
    const copy = { ...mod };
    delete copy.enabled;
    return copy;
  });
}

/* ------------------------------------------------------------------ */
/* Server status                                                       */
/* ------------------------------------------------------------------ */

function writeVarInt(value) {
  const bytes = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    bytes.push(b);
  } while (v);
  return Buffer.from(bytes);
}

function readVarInt(buf, offset) {
  let numRead = 0;
  let result = 0;
  let read;
  do {
    if (offset + numRead >= buf.length) return null;
    read = buf[offset + numRead];
    result |= (read & 0x7f) << (7 * numRead);
    numRead += 1;
    if (numRead > 5) return null;
  } while ((read & 0x80) !== 0);
  return { value: result >>> 0, size: numRead };
}

function packet(id, data) {
  const payload = Buffer.concat([writeVarInt(id), data || Buffer.alloc(0)]);
  return Buffer.concat([writeVarInt(payload.length), payload]);
}

function mcString(str) {
  const b = Buffer.from(str, 'utf8');
  return Buffer.concat([writeVarInt(b.length), b]);
}

/** Реальный ping Minecraft-сервера (Java Edition, protocol status).
 *  targetHost/targetPort — куда реально подключаемся (после SRV),
 *  handshakeHost — адрес, который передаём в handshake (обычно исходный домен). */
function pingMinecraft(targetHost, targetPort, timeoutMs = 4500, handshakeHost = targetHost) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let buffer = Buffer.alloc(0);
    const socket = net.createConnection({ host: targetHost, port: targetPort });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, error: 'timeout' });
    }, timeoutMs);

    socket.on('connect', () => {
      try {
        const portBuf = Buffer.alloc(2);
        portBuf.writeUInt16BE(targetPort, 0);
        const handshakeData = Buffer.concat([writeVarInt(767), mcString(String(handshakeHost)), portBuf, writeVarInt(1)]);
        socket.write(Buffer.concat([packet(0x00, handshakeData), packet(0x00)]));
      } catch (err) {
        finish({ ok: false, error: err.message });
      }
    });

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const len = readVarInt(buffer, 0);
      if (!len) return;
      const total = len.size + len.value;
      if (buffer.length < total) return;
      try {
        let offset = len.size;
        const id = readVarInt(buffer, offset);
        if (!id) return finish({ ok: false, error: 'bad packet' });
        offset += id.size;
        const strLen = readVarInt(buffer, offset);
        if (!strLen) return finish({ ok: false, error: 'bad packet' });
        offset += strLen.size;
        const jsonStr = buffer.slice(offset, offset + strLen.value).toString('utf8');
        const data = JSON.parse(jsonStr);
        finish({
          ok: true,
          online: Number(data.players && data.players.online) || 0,
          max: Number(data.players && data.players.max) || config.server.slots || 35,
          ping: Math.max(1, Date.now() - started),
          version: (data.version && data.version.name) || '',
          demo: false
        });
      } catch (err) {
        finish({ ok: false, error: err.message });
      }
    });

    socket.on('error', (err) => finish({ ok: false, error: err.message }));
    socket.on('close', () => finish({ ok: false, error: 'closed' }));
  });
}

/** Ищет SRV-запись _minecraft._tcp.<домен>, если порт стандартный (25565). */
async function resolveServerTarget(address, port) {
  let targetHost = address;
  let targetPort = port;
  if (port === 25565 && !net.isIP(address)) {
    try {
      const records = await dns.promises.resolveSrv(`_minecraft._tcp.${address}`);
      if (Array.isArray(records) && records.length) {
        const best = records.slice().sort((a, b) => (a.priority - b.priority) || (b.weight - a.weight))[0];
        if (best && best.name && best.port) {
          targetHost = best.name;
          targetPort = best.port;
        }
      }
    } catch (_) { /* SRV-записи нет — подключаемся напрямую */ }
  }
  return { targetHost, targetPort };
}

async function getServerStatus() {
  const srv = config.server;
  if (srv.demoStatus) {
    const slots = Math.max(1, Number(srv.slots) || 35);
    const drift = Math.floor(Math.random() * 3) - 1;
    demoOnline = Math.min(slots, Math.max(Math.min(demoOnline, slots - 2), demoOnline + drift));
    if (slots - demoOnline > 4) demoOnline += 1;
    return {
      ok: true,
      online: demoOnline,
      max: slots,
      ping: 19 + Math.floor(Math.random() * 9),
      version: config.game.minecraft,
      demo: true
    };
  }
  const address = String(srv.address || '').trim();
  const port = Number(srv.port) || 25565;
  if (!address) {
    return { ok: false, online: 0, max: 0, ping: 0, version: '', demo: false, error: 'address-not-set' };
  }
  const { targetHost, targetPort } = await resolveServerTarget(address, port);
  const result = await pingMinecraft(targetHost, targetPort, 4500, address);
  if (!result.ok) {
    return { ok: false, online: 0, max: Number(srv.slots) || 0, ping: 0, version: '', demo: false, error: result.error };
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Real launch / install routing                                       */
/* ------------------------------------------------------------------ */

function emitLaunch(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('launch:progress', payload);
  }
}

function startLaunch() {
  if (!gameLauncher) return { ok: false, error: 'Модуль запуска ещё не готов' };
  return gameLauncher.start();
}

function cancelLaunch() {
  if (gameLauncher) return gameLauncher.cancel();
  return { ok: false };
}

function stopLaunch() {
  if (gameLauncher) return gameLauncher.stop();
  return { ok: false };
}

function setupGameLauncher() {
  gameLauncher = createGameLauncher({
    userDataDir: app.getPath('userData'),
    config,
    emit: (payload) => emitLaunch(payload),
    getSettings: () => state.settings,
    updateSettings: (patch) => {
      Object.assign(state.settings, patch || {});
      saveState();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('settings:updated', state.settings);
      }
    },
    getProfile: () => ({ nickname: state.profile.nickname }),
    getGameDir: () => state.settings.gameDir || defaultGameDir(),
    getMods: () => content.mods,
    syncSkin: syncSkinToGameDir,
    onGameStarted: () => {
      // «Закрывать лаунчер при запуске» — сворачиваем окно, пока игрок в игре.
      if (state.settings.closeOnLaunch && !process.env.MERIDIAN_CAPTURE_DIR && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.minimize();
      }
      setDiscordActivity('game');
    },
    onGameStopped: () => {
      setDiscordActivity('launcher');
    }
  });
}

/* ------------------------------------------------------------------ */
/* Discord Rich Presence                                               */
/* ------------------------------------------------------------------ */

function discordActivity(kind) {
  const d = (config && config.discord) || {};
  const srv = (config && config.server) || {};
  const game = (config && config.game) || {};
  const activity = kind === 'game'
    ? { details: d.gameDetails || 'В игре', state: `Minecraft ${game.minecraft || '1.21.1'} · ${game.loader || 'NeoForge'}` }
    : { details: d.launcherDetails || 'В лаунчере', state: `${srv.name || 'Меридиан'} · ${srv.tagline || 'Лаунчер'}` };
  if (d.largeImageKey) {
    activity.largeImageKey = d.largeImageKey;
    activity.largeImageText = d.largeImageText || `${srv.name || 'Меридиан'} — лаунчер`;
  }
  return activity;
}

function setDiscordActivity(kind) {
  if (discordPresence) discordPresence.setActivity(discordActivity(kind));
}

function setupDiscord() {
  const d = (config && config.discord) || {};
  if (d.enabled === false) return;
  // Без корректного clientId модуль сам напишет предупреждение и останется выключенным.
  discordPresence = createDiscordPresence({ clientId: d.clientId, logger: console });
  if (discordPresence.start()) discordPresence.setActivity(discordActivity('launcher'));
}

function setupUpdater() {
  updater = createUpdater({
    autoUpdater,
    app,
    getWindow: () => mainWindow
  });
  updater.init();
}

async function detectJavaInfo() {
  return javaRuntime.detectJava({
    userDataDir: app.getPath('userData'),
    preferredPath: state.settings.javaPath || ''
  });
}

/* ------------------------------------------------------------------ */
/* Window                                                              */
/* ------------------------------------------------------------------ */

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1040,
    minHeight: 700,
    show: true,
    frame: false,
    backgroundColor: '#12110f',
    title: 'Meridian Launcher',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false
    }
  });

  Menu.setApplicationMenu(null);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  if (process.env.MERIDIAN_CAPTURE_DIR) {
    mainWindow.webContents.on('console-message', (...args) => {
      const first = args[0];
      if (first && typeof first === 'object' && 'message' in first) {
        console.log(`[renderer:${first.level}]`, first.message);
      } else {
        console.log('[renderer]', args[1], args[2]);
      }
    });
  }

  mainWindow.on('maximize', () => mainWindow.webContents.send('window:maximized', true));
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('window:maximized', false));
  mainWindow.on('closed', () => {
    if (gameLauncher) gameLauncher.cancel();
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });
}

/* ------------------------------------------------------------------ */
/* IPC                                                                 */
/* ------------------------------------------------------------------ */

function registerIpc() {
  ipcMain.handle('app:bootstrap', async () => {
    const detected = await detectJavaInfo();
    return {
      config,
      state: { ...state, profile: profilePayload() },
      mods: mergedMods(),
      java: detected,
      game: gameLauncher ? gameLauncher.status() : null,
      defaults: { settings: DEFAULT_SETTINGS }
    };
  });

  ipcMain.handle('server:status', () => getServerStatus());

  ipcMain.handle('settings:save', (_event, partial) => {
    const next = { ...state.settings };
    if (partial && typeof partial === 'object') {
      if (partial.memory !== undefined) next.memory = Math.min(32, Math.max(2, Math.round(Number(partial.memory) || 4)));
      if (typeof partial.gameDir === 'string') next.gameDir = partial.gameDir.trim();
      // Ручное изменение пути к Java означает выбор собственной Java (не из папки лаунчера).
      if (typeof partial.javaPath === 'string') {
        const newPath = partial.javaPath.trim();
        if (newPath !== state.settings.javaPath) {
          next.javaPath = newPath;
          next.javaMode = newPath ? 'system' : '';
        }
      }
      if (!next.gameDir) next.gameDir = defaultGameDir();
      for (const key of ['closeOnLaunch', 'fullscreen', 'showConsole', 'autoVerify']) {
        if (typeof partial[key] === 'boolean') next[key] = partial[key];
      }
    }
    if (!['system', 'bundled', ''].includes(next.javaMode)) next.javaMode = '';
    state.settings = next;
    saveState();
    syncSkinToGameDir();
    return state.settings;
  });

  ipcMain.handle('profile:save', (_event, partial) => {
    const oldNickname = state.profile.nickname;
    if (partial && typeof partial === 'object') {
      if (typeof partial.nickname === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(partial.nickname.trim())) {
        state.profile.nickname = partial.nickname.trim();
        saveState();
      }
    }
    if (state.profile.nickname !== oldNickname && state.profile.skinFile) {
      unshareSkin(oldNickname);
      shareCurrentSkin();
    }
    return profilePayload();
  });

  ipcMain.handle('profile:chooseSkin', async () => {
    let sourcePath = '';
    // Тестовый хук для скриншотов: путь к PNG из переменной окружения вместо диалога.
    if (process.env.MERIDIAN_CAPTURE_DIR && process.env.MERIDIAN_TEST_SKIN) {
      sourcePath = process.env.MERIDIAN_TEST_SKIN;
    } else {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Выберите скин персонажа',
        filters: [{ name: 'Скин Minecraft (PNG)', extensions: ['png'] }],
        properties: ['openFile']
      });
      if (result.canceled || !result.filePaths.length) return { canceled: true };
      sourcePath = result.filePaths[0];
    }
    return applySkinFile(sourcePath);
  });

  ipcMain.handle('profile:clearSkin', () => {
    const nickname = state.profile.nickname;
    try {
      const file = skinPath();
      if (file && fs.existsSync(file)) fs.unlinkSync(file);
    } catch (_) { /* ignore */ }
    state.profile.skinFile = '';
    state.profile.skinName = '';
    saveState();
    unshareSkin(nickname);
    syncSkinToGameDir();
    return { ok: true, profile: profilePayload() };
  });

  ipcMain.handle('mods:openFolder', async () => {
    const dir = path.join(state.settings.gameDir || defaultGameDir(), 'mods');
    try {
      fs.mkdirSync(dir, { recursive: true });
      const err = await shell.openPath(dir);
      return { ok: !err, path: dir, error: err || '' };
    } catch (err) {
      return { ok: false, path: dir, error: err.message };
    }
  });

  ipcMain.handle('shell:openGameDir', async (_event, target) => {
    const dir = target || state.settings.gameDir || defaultGameDir();
    try {
      fs.mkdirSync(dir, { recursive: true });
      const err = await shell.openPath(dir);
      return { ok: !err, path: dir, error: err || '' };
    } catch (err) {
      return { ok: false, path: dir, error: err.message };
    }
  });

  ipcMain.handle('shell:openExternal', async (_event, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return { ok: false };
    await shell.openExternal(url);
    return { ok: true };
  });

  ipcMain.handle('dialog:chooseDirectory', async (_event, current) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Выберите папку игры',
      defaultPath: current && fs.existsSync(current) ? current : undefined,
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths.length) return { canceled: true };
    return { canceled: false, path: result.filePaths[0] };
  });

  ipcMain.handle('logs:open', async (_event, kind) => {
    const dir = state.settings.gameDir || defaultGameDir();
    const primary = kind === 'launch'
      ? path.join(dir, 'logs', 'meridian-launch.log')
      : path.join(dir, 'logs', 'latest.log');
    const fallback = path.join(dir, 'logs', 'meridian-launch.log');
    const file = fs.existsSync(primary) ? primary : (kind !== 'launch' && fs.existsSync(fallback) ? fallback : primary);
    if (!fs.existsSync(file)) return { ok: false, path: file, error: 'Файл лога ещё не создан' };
    const err = await shell.openPath(file);
    return { ok: !err, path: file, error: err || '' };
  });

  ipcMain.handle('logs:openFolder', async () => {
    const dir = path.join(state.settings.gameDir || defaultGameDir(), 'logs');
    try {
      fs.mkdirSync(dir, { recursive: true });
      const err = await shell.openPath(dir);
      return { ok: !err, path: dir, error: err || '' };
    } catch (err) {
      return { ok: false, path: dir, error: err.message };
    }
  });

  ipcMain.handle('logs:export', async () => {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const baseDir = app.getPath('documents') || app.getPath('userData');
    const picked = await dialog.showSaveDialog(mainWindow, {
      title: 'Сохранить логи',
      defaultPath: path.join(baseDir, `Meridian-logs-${stamp}.zip`),
      filters: [{ name: 'Архив ZIP', extensions: ['zip'] }]
    });
    if (picked.canceled || !picked.filePath) return { canceled: true };
    let filePath = picked.filePath;
    if (!/\.zip$/i.test(filePath)) filePath += '.zip';
    try {
      const result = logexport.exportLogArchive({
        gameDir: state.settings.gameDir || defaultGameDir(),
        userDataDir: app.getPath('userData'),
        info: {
          date: now.toISOString(),
          version: app.getVersion(),
          electron: process.versions.electron,
          platform: process.platform,
          arch: process.arch,
          build: config.game.build,
          minecraft: config.game.minecraft,
          loader: config.game.loader,
          loaderVersion: config.game.loaderVersion
        },
        date: now
      });
      fs.writeFileSync(filePath, result.buffer);
      return { ok: true, path: filePath, files: result.files, count: result.files.length };
    } catch (err) {
      return { ok: false, error: `Не удалось сохранить архив логов: ${err.message}` };
    }
  });

  ipcMain.handle('java:detect', () => detectJavaInfo());

  ipcMain.handle('app:info', () => ({ version: app.getVersion(), name: app.getName(), electron: process.versions.electron }));

  // Updater
  ipcMain.handle('updater:state', () => (updater ? updater.getState() : null));
  ipcMain.handle('updater:check', () => (updater ? updater.check() : null));
  ipcMain.handle('updater:download', () => (updater ? updater.download() : null));
  ipcMain.handle('updater:install', () => (updater ? updater.install() : false));

  // Launch / install
  ipcMain.handle('launch:start', () => startLaunch());
  ipcMain.handle('launch:repair', () => (gameLauncher ? gameLauncher.startRepair() : { ok: false, error: 'Модуль запуска ещё не готов' }));
  ipcMain.handle('launch:cancel', () => cancelLaunch());
  ipcMain.handle('launch:stop', () => stopLaunch());
  ipcMain.handle('launch:status', () => (gameLauncher ? gameLauncher.status() : null));
  ipcMain.handle('launch:chooseJava', (_event, mode) => (gameLauncher ? gameLauncher.chooseJava(mode) : { ok: false }));

  // Window controls
  ipcMain.on('window:minimize', () => { if (mainWindow) mainWindow.minimize(); });
  ipcMain.on('window:toggle-maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('window:close', () => { if (mainWindow) mainWindow.close(); });
  ipcMain.handle('window:is-maximized', () => Boolean(mainWindow && mainWindow.isMaximized()));
}

/* ------------------------------------------------------------------ */
/* Dev helper: capture screenshots via env                             */
/* ------------------------------------------------------------------ */

async function runCaptureHelper() {
  const outDir = process.env.MERIDIAN_CAPTURE_DIR;
  if (!outDir) return;
  fs.mkdirSync(outDir, { recursive: true });
  const views = (process.env.MERIDIAN_CAPTURE_VIEWS || 'home').split(',').filter(Boolean);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Ждём, пока интерфейс инициализируется (медленный первый рендер, проверка Java и т.п.).
  for (let i = 0; i < 160; i += 1) {
    try {
      const ready = await mainWindow.webContents.executeJavaScript('typeof window.__meridianTest === "function" && document.getElementById("app").classList.contains("is-ready")');
      if (ready) break;
    } catch (_) { /* страница ещё загружается */ }
    await wait(150);
  }
  const sizeMatch = /^(\d+)x(\d+)$/.exec(process.env.MERIDIAN_CAPTURE_SIZE || '');
  if (sizeMatch) {
    mainWindow.setSize(Number(sizeMatch[1]), Number(sizeMatch[2]));
    await wait(500);
  }
  await wait(700);
  for (const view of views) {
    try {
      const result = await mainWindow.webContents.executeJavaScript(`window.__meridianTest(${JSON.stringify(view)})`);
      console.log('view', view, result);
      await wait(900);
      // Первый кадр только что показанного окна иногда приходит устаревшим (экран загрузки) —
      // «прогреваем» захват и снимаем ещё раз.
      try { await mainWindow.webContents.capturePage(); } catch (_) { /* ignore */ }
      await wait(400);
      const img = await mainWindow.webContents.capturePage();
      fs.writeFileSync(path.join(outDir, `${view}.png`), img.toPNG());
      console.log('captured', view);
    } catch (err) {
      console.error('capture failed', view, err.message);
    }
  }
  app.quit();
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    nativeTheme.themeSource = 'dark';
    stateFile = path.join(app.getPath('userData'), 'state.json');
    loadConfig();
    loadState();
    ensureSkinApi().then(() => syncSkinToGameDir()).catch(() => {});
    registerIpc();
    createWindow();
    setupGameLauncher();
    setupUpdater();
    setupDiscord();
    if (process.env.MERIDIAN_CAPTURE_DIR) runCaptureHelper();
  });

  app.on('will-quit', () => {
    if (skinApi) {
      try { skinApi.close(); } catch (_) { /* ignore */ }
    }
    if (discordPresence) {
      try { discordPresence.destroy(); } catch (_) { /* ignore */ }
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}
