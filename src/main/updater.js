'use strict';

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function createUpdater({ autoUpdater, app, getWindow, checkDelayMs = 3000, logger = console }) {
  let state = {
    status: 'idle',
    currentVersion: app.getVersion(),
    version: '',
    percent: 0,
    bytesPerSecond: 0,
    error: '',
    failedStage: ''
  };
  let activeAction = '';
  let activeSilent = false;
  let started = false;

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
        percent: 0,
        bytesPerSecond: 0,
        error: '',
        failedStage: ''
      });
    });

    autoUpdater.on('update-not-available', () => {
      setState({ status: 'idle', version: '', percent: 0, bytesPerSecond: 0, error: '', failedStage: '' });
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
    }
  }

  function getState() {
    return { ...state };
  }

  async function check(options = {}) {
    if (!app.isPackaged) return getState();
    if (state.status === 'downloading' || state.status === 'downloaded') return getState();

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
    autoUpdater.quitAndInstall(true, true);
    return true;
  }

  return { init, getState, check, download, install };
}

module.exports = { createUpdater };
