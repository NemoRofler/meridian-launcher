'use strict';

const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const MAX_NOTES_LINES = 12;
const MAX_NOTES_CHARS = 600;

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function decodeEntities(text) {
  return String(text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&#x0*27;/gi, "'")
    .replace(/&amp;/gi, '&');
}

/** Приводит заметки о версии из GitHub (HTML или список версий) к простому тексту. */
function notesToText(notes) {
  if (!notes) return '';
  let raw = '';
  if (Array.isArray(notes)) {
    raw = notes.map((item) => (item && typeof item === 'object' ? item.note || '' : String(item || ''))).join('\n');
  } else if (typeof notes === 'object') {
    raw = notes.note || '';
  } else if (typeof notes === 'string') {
    raw = notes;
  }
  raw = String(raw)
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]*>/g, '');
  raw = decodeEntities(raw);
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);
  // Убираем заголовок-дубликат версии и лишние разделители.
  const useful = lines.filter((line) => !/^[#*\s-]*$/.test(line));
  let text = useful.slice(0, MAX_NOTES_LINES).join('\n');
  if (text.length > MAX_NOTES_CHARS) text = `${text.slice(0, MAX_NOTES_CHARS - 1).trimEnd()}…`;
  return text;
}

function createUpdater({
  autoUpdater,
  app,
  getWindow,
  checkDelayMs = 3000,
  checkIntervalMs = CHECK_INTERVAL_MS,
  logger = console
}) {
  let state = {
    status: 'idle',
    currentVersion: app.getVersion(),
    version: '',
    notes: '',
    percent: 0,
    bytesPerSecond: 0,
    error: '',
    failedStage: ''
  };
  let activeAction = '';
  let activeSilent = false;
  let started = false;
  let intervalTimer = null;

  function broadcast() {
    const win = getWindow && getWindow();
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send('updater:status', { ...state });
    } catch (err) {
      logger.warn('[updater] Не удалось отправить статус окну:', err && err.message);
    }
  }

  function setState(patch) {
    state = { ...state, ...patch };
    broadcast();
  }

  function handleError(err) {
    const stage = activeAction || (state.status === 'downloading' ? 'download' : 'check');
    const text = (err && err.message) || 'Ошибка обновления';
    if (stage === 'check' && activeSilent) {
      logger.warn('[updater] Тихая проверка не удалась:', text);
      setState({ status: 'idle', error: '', failedStage: '', percent: 0, bytesPerSecond: 0 });
      return;
    }
    setState({ status: 'error', error: text, failedStage: stage, bytesPerSecond: 0 });
  }

  function init() {
    if (started) return;
    started = true;

    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('checking-for-update', () => {
      setState({ status: 'checking', error: '', failedStage: '' });
    });

    autoUpdater.on('update-available', (info) => {
      setState({
        status: 'available',
        version: (info && info.version) || '',
        notes: notesToText(info && info.releaseNotes),
        percent: 0,
        bytesPerSecond: 0,
        error: '',
        failedStage: ''
      });
    });

    autoUpdater.on('update-not-available', () => {
      setState({ status: 'idle', version: '', notes: '', percent: 0, bytesPerSecond: 0, error: '', failedStage: '' });
    });

    autoUpdater.on('download-progress', (p) => {
      const percent = clamp(Math.round(Number(p && p.percent) || 0), 0, 100);
      setState({
        status: 'downloading',
        percent,
        bytesPerSecond: Number(p && p.bytesPerSecond) || 0
      });
    });

    autoUpdater.on('update-downloaded', (info) => {
      setState({
        status: 'downloaded',
        version: (info && info.version) || state.version,
        notes: (info && info.releaseNotes) ? notesToText(info.releaseNotes) : state.notes,
        percent: 100,
        bytesPerSecond: 0
      });
    });

    autoUpdater.on('error', (err) => {
      handleError(err);
    });

    if (app.isPackaged) {
      const timer = setTimeout(() => {
        check({ silent: true });
      }, checkDelayMs);
      if (timer && typeof timer.unref === 'function') timer.unref();

      // Периодическая проверка: лаунчер может быть открыт долго.
      if (checkIntervalMs > 0) {
        intervalTimer = setInterval(() => {
          if (state.status === 'idle') check({ silent: true });
        }, checkIntervalMs);
        if (intervalTimer && typeof intervalTimer.unref === 'function') intervalTimer.unref();
      }
    }
  }

  function stop() {
    if (intervalTimer) clearInterval(intervalTimer);
    intervalTimer = null;
  }

  function getState() {
    return { ...state };
  }

  async function check(options = {}) {
    if (!app.isPackaged) return getState();
    if (['checking', 'downloading', 'downloaded'].includes(state.status)) return getState();

    setState({ status: 'checking', error: '', failedStage: '', percent: 0, bytesPerSecond: 0 });
    activeAction = 'check';
    activeSilent = Boolean(options.silent);
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      handleError(err);
    } finally {
      activeAction = '';
      activeSilent = false;
    }
    return getState();
  }

  async function download() {
    const canDownload = state.status === 'available' ||
      (state.status === 'error' && state.failedStage === 'download');
    if (!canDownload) return getState();

    setState({ status: 'downloading', percent: 0, bytesPerSecond: 0, error: '', failedStage: '' });
    activeAction = 'download';
    activeSilent = false;
    try {
      await autoUpdater.downloadUpdate();
    } catch (err) {
      handleError(err);
    } finally {
      activeAction = '';
    }
    return getState();
  }

  function install() {
    if (state.status !== 'downloaded') return false;
    stop();
    autoUpdater.quitAndInstall(true, true);
    return true;
  }

  return { init, stop, getState, check, download, install };
}

module.exports = { createUpdater, notesToText, CHECK_INTERVAL_MS };
