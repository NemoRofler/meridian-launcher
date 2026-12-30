/* ==========================================================================
   Meridian Launcher — ядро интерфейса: загрузка, статус сервера, запуск
   ========================================================================== */
(function () {
  'use strict';

  const modules = (window.MeridianModules = window.MeridianModules || {});
  const api = window.meridian;

  const state = {
    config: null,
    profile: null,
    settings: null,
    defaults: null,
    mods: [],
    java: null,
    install: { installed: null, checked: false, reason: '' },
    page: 'home',
    server: { ok: false, online: 0, max: 0, ping: 0, demo: false, loading: false, error: '' },
    launch: {
      phase: 'idle', progress: 0, title: '', detail: '', error: '',
      action: '',
      installing: false, speed: 0, filesDone: 0, filesTotal: 0
    }
  };

  const el = {};
  let statusTimer = null;
  let copyTimer = null;
  let booted = false;
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------------------------- Утилиты ---------------------------- */

  function plural(n, one, few, many) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
  }

  function setIcon(target, name) {
    if (!target) return;
    target.innerHTML = icon(name);
  }

  function hydrateIcons(root) {
    (root || document).querySelectorAll('[data-icon]').forEach((node) => {
      node.innerHTML = icon(node.dataset.icon);
    });
  }

  function toast(message, type, duration) {
    const kind = type || 'success';
    if (!el.toasts) return;
    const iconName = kind === 'error' ? 'alert' : kind === 'info' ? 'info' : 'check';
    const node = document.createElement('div');
    node.className = `toast ${kind}`;
    node.innerHTML = `${icon(iconName)}<span>${String(message).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))}</span>`;
    el.toasts.appendChild(node);
    while (el.toasts.children.length > 4) el.toasts.firstElementChild.remove();
    const life = duration || 2400;
    setTimeout(() => {
      node.classList.add('is-out');
      setTimeout(() => node.remove(), 230);
    }, life);
  }

  /* ------------------------- Применение данных ------------------------- */

  function applyConfig() {
    const { server, game } = state.config;
    el.serverName.textContent = server.name;
    el.serverAddress.textContent = server.address;
    el.infoVersion.textContent = game.minecraft;
    el.infoLoader.textContent = game.loader;
    el.heroSeason.textContent = String(server.season || '');
    el.heroTagline.textContent = String(server.tagline || '');
    el.buildVersion.textContent = game.build;
    el.buildPct.textContent = '100%';
    document.title = `${server.name} — Meridian Launcher`;
  }

  function renderProfile() {
    const p = state.profile;
    el.profileName.textContent = p.nickname;
  }

  function onProfileChanged() {
    renderProfile();
  }

  /* --------------------------- Навигация --------------------------- */

  function navigate(page) {
    if (!['home', 'mods', 'settings'].includes(page)) page = 'home';
    state.page = page;
    document.querySelectorAll('.view').forEach((view) => {
      view.classList.toggle('is-active', view.id === `view-${page}`);
    });
    document.querySelectorAll('.nav-item').forEach((btn) => {
      const active = btn.dataset.page === page;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    if (el.serverCard) {
      el.serverCard.classList.toggle('is-active', page === 'home');
      if (page === 'home') el.serverCard.setAttribute('aria-current', 'page');
      else el.serverCard.removeAttribute('aria-current');
    }
    const mod = modules[page];
    if (mod && typeof mod.onShow === 'function') mod.onShow();
  }

  /* ----------------------- Статус сервера (главная) ----------------------- */

  async function refreshStatus(manual) {
    if (state.server.loading) return;
    state.server.loading = true;
    el.refreshStatusBtn.classList.add('is-spinning');
    renderStatus();
    let result;
    try {
      result = await api.server.status();
    } catch (err) {
      result = { ok: false, online: 0, max: 0, ping: 0, error: err && err.message ? err.message : 'network' };
    }
    state.server = { ...(result || { ok: false }), loading: false };
    el.refreshStatusBtn.classList.remove('is-spinning');
    renderStatus();
    if (manual) {
      if (state.server.ok) toast(state.server.demo ? 'Статус обновлён (демо-данные)' : 'Статус сервера обновлён', 'success', 1800);
      else toast(`Сервер не отвечает${statusErrorText(state.server.error)}`, 'error', 3200);
    }
  }

  function statusErrorText(code) {
    switch (code) {
      case 'ENOTFOUND': return ': домен не найден';
      case 'ECONNREFUSED': return ': сервер не принимает подключения';
      case 'ETIMEDOUT':
      case 'timeout': return ': превышено время ожидания';
      case 'address-not-set': return ': адрес сервера не указан';
      default: return '';
    }
  }

  function renderStatus() {
    const s = state.server;
    const pill = el.statusPill;
    const checking = Boolean(s.loading && !s.ok);

    pill.classList.toggle('is-offline', !s.ok && !checking);
    pill.classList.toggle('is-checking', checking);
    el.serverLive.classList.toggle('offline', !s.ok && !checking);
    el.serverLive.classList.toggle('checking', checking);

    if (checking) {
      el.statusText.textContent = 'Проверка сервера…';
      pill.title = 'Проверяем доступность сервера';
      el.serverLive.title = 'Проверка сервера…';
      el.infoPing.textContent = '…';
      el.pingDot.classList.remove('warn', 'bad');
      return;
    }

    if (s.ok) {
      el.statusText.textContent = `${s.online} из ${s.max} в игре`;
      pill.title = s.demo ? 'Игроков на сервере сейчас (демо-данные)' : `Сервер работает · игроков сейчас: ${s.online} из ${s.max}`;
      el.serverLive.title = `Сервер работает · ${s.online} из ${s.max} в игре`;
      el.infoPing.textContent = `${s.ping} мс`;
      el.pingDot.classList.remove('warn', 'bad');
      if (s.ping >= 130) el.pingDot.classList.add('bad');
      else if (s.ping >= 60) el.pingDot.classList.add('warn');
    } else {
      el.statusText.textContent = 'Сервер недоступен';
      pill.title = `Сервер не отвечает на запрос статуса${statusErrorText(s.error)}`;
      el.serverLive.title = `Сервер недоступен${statusErrorText(s.error)}`;
      el.infoPing.textContent = '—';
      el.pingDot.classList.remove('warn');
      el.pingDot.classList.add('bad');
    }
  }

  async function copyAddress() {
    const { address, port } = state.config.server;
    const full = Number(port) && Number(port) !== 25565 ? `${address}:${port}` : address;
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(full);
        ok = true;
      }
    } catch (_) { ok = false; }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = full;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch (_) { ok = false; }
    }
    if (ok) {
      toast(`Адрес скопирован: ${full}`, 'success', 2000);
      const ic = el.copyIpBtn.querySelector('.ic');
      setIcon(ic, 'check');
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => setIcon(ic, 'copy'), 1400);
    } else {
      toast(`Не удалось скопировать. Адрес: ${full}`, 'error', 3000);
    }
  }

  /* ----------------------------- Запуск ----------------------------- */

  function formatSpeed(bytesPerSec) {
    const v = Number(bytesPerSec) || 0;
    if (v >= 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(v >= 10 * 1024 * 1024 ? 0 : 1)} МБ/с`;
    return `${Math.max(1, Math.round(v / 1024))} КБ/с`;
  }

  async function refreshInstallStatus() {
    if (!api || typeof api.launch.status !== 'function') return;
    try {
      const st = await api.launch.status();
      if (st) {
        state.install = {
          installed: Boolean(st.installed),
          checked: true,
          reason: st.reason || '',
          javaMode: st.javaMode || '',
          javaPath: st.javaPath || ''
        };
      } else {
        state.install = { installed: null, checked: false, reason: '' };
      }
    } catch (_) {
      state.install = { installed: null, checked: false, reason: '' };
    }
    if (state.launch.phase === 'idle') updateLaunchUI();
  }

  function onSettingsChanged() {
    updateLaunchUI();
    refreshInstallStatus();
  }

  function updateLaunchUI() {
    const phase = state.launch.phase;
    const memory = state.settings ? state.settings.memory : 4;
    const modsCount = state.mods.length;
    const modsText = modsCount > 0
      ? `${modsCount} ${plural(modsCount, 'мод', 'мода', 'модов')} · ${memory} ГБ ОЗУ`
      : `${memory} ГБ ОЗУ`;
    const buildText = state.config ? state.config.game.build : '';
    const install = state.install || {};

    // Итоговое состояние по умолчанию — «готово».
    el.playBtn.classList.remove('is-preparing', 'is-running');
    el.launchStatus.classList.remove('is-busy', 'is-running', 'is-error', 'is-idle');

    if (phase === 'preparing') {
      const pct = Math.max(0, Math.min(100, Number(state.launch.progress) || 0));
      const pctText = `${Math.round(pct)}%`;
      el.playBtn.classList.add('is-preparing');
      el.playBtn.disabled = true;
      setIcon(el.playIcon, 'refresh');
      el.playLabel.textContent = state.launch.installing ? 'Установка…' : 'Запуск…';
      el.cancelBtn.hidden = false;
      el.launchProgress.hidden = false;
      el.lpTitle.textContent = state.launch.title || 'Подготовка к запуску';
      el.lpPct.textContent = pctText;
      el.lpFill.style.transform = `scaleX(${pct / 100})`;
      const total = Number(state.launch.filesTotal) || 0;
      const done = Number(state.launch.filesDone) || 0;
      const speed = Number(state.launch.speed) || 0;
      const showMeta = total > 0 || speed > 0;
      el.lpMeta.hidden = !showMeta;
      if (showMeta) {
        el.lpFiles.textContent = total > 0 ? `Файлы: ${done} / ${total}` : (state.launch.detail || '');
        el.lpSpeed.textContent = speed > 0 ? formatSpeed(speed) : (total > 0 ? '…' : '');
      }
      el.launchStatus.classList.add('is-busy');
      el.lsTitle.textContent = state.launch.title || 'Подготовка к запуску';
      el.lsDetail.textContent = state.launch.detail || modsText;

      setBuild('busy', state.launch.title || 'Подготовка к запуску', pctText, pctText);
      return;
    }

    el.playBtn.disabled = false;
    el.cancelBtn.hidden = true;
    el.launchProgress.hidden = true;
    el.lpMeta.hidden = true;

    if (phase === 'running') {
      el.playBtn.classList.add('is-running');
      setIcon(el.playIcon, 'stop');
      el.playLabel.textContent = 'Остановить игру';
      el.launchStatus.classList.add('is-running');
      el.lsTitle.textContent = 'Игра запущена';
      el.lsDetail.textContent = state.launch.detail || `${state.config.game.loader} ${state.config.game.loaderVersion}`;
      setBuild('ok', 'Игра запущена', '100%', '100%');
      return;
    }

    // idle (в том числе после отмены/остановки/ошибки)
    setIcon(el.playIcon, 'play');
    el.playLabel.textContent = 'Играть';
    if (state.launch.error) {
      el.launchStatus.classList.add('is-error');
      el.lsTitle.textContent = 'Запуск не выполнен';
      el.lsDetail.textContent = state.launch.error;
      setBuild('bad', 'Ошибка запуска', '0%', '0%');
    } else if (install.checked && install.installed === false) {
      el.launchStatus.classList.add('is-idle');
      el.lsTitle.textContent = 'Сборка не установлена';
      el.lsDetail.textContent = `${state.config.game.minecraft} · ${state.config.game.loader} ${state.config.game.loaderVersion} — нажмите «Играть» для установки`;
      setBuild('idle', 'Не установлена', '0%', '0%');
    } else {
      el.lsTitle.textContent = 'Сборка готова к запуску';
      el.lsDetail.textContent = modsText;
      setBuild('ok', 'Готова к запуску', '100%', '100%');
    }
    if (buildText && el.buildVersion) el.buildVersion.textContent = buildText;
  }

  function setBuild(kind, text, pct, width) {
    el.buildDot.classList.toggle('busy', kind === 'busy');
    el.buildDot.classList.toggle('bad', kind === 'bad');
    el.buildDot.classList.toggle('idle', kind === 'idle');
    el.buildStateText.textContent = text;
    el.buildPct.textContent = pct;
    const scale = parseFloat(width) / 100;
    el.buildBarFill.style.transform = `scaleX(${Number.isFinite(scale) ? Math.max(0, Math.min(1, scale)) : 0})`;
  }

  function handleLaunchEvent(ev) {
    if (!ev || !ev.state) return;
    const L = state.launch;
    if (ev.state === 'preparing') {
      L.phase = 'preparing';
      L.progress = Number(ev.progress) || 0;
      L.title = ev.title || 'Подготовка к запуску';
      L.detail = ev.detail || '';
      L.installing = Boolean(ev.installing);
      L.speed = Number(ev.speed) || 0;
      L.filesDone = Number(ev.filesDone) || 0;
      L.filesTotal = Number(ev.filesTotal) || 0;
      L.error = '';
      updateLaunchUI();
    } else if (ev.state === 'java-choice') {
      if (modules.modals && typeof modules.modals.openJavaChoice === 'function') modules.modals.openJavaChoice(ev.java || {});
    } else if (ev.state === 'running') {
      if (modules.modals) modules.modals.closeJavaChoice();
      L.phase = 'running';
      L.progress = 100;
      L.title = ev.title || 'Игра запущена';
      L.detail = ev.detail || '';
      L.installing = false;
      L.speed = 0;
      L.filesDone = 0;
      L.filesTotal = 0;
      L.error = '';
      state.install = { ...(state.install || {}), installed: true, checked: true };
      updateLaunchUI();
      toast('Minecraft запущен · офлайн-режим', 'success', 3200);
    } else if (ev.state === 'cancelled') {
      if (modules.modals) modules.modals.closeJavaChoice();
      L.phase = 'idle';
      L.progress = 0;
      L.title = '';
      L.detail = '';
      L.installing = false;
      L.speed = 0;
      L.filesDone = 0;
      L.filesTotal = 0;
      L.error = '';
      updateLaunchUI();
      toast(ev.message || 'Запуск отменён', 'info', 2200);
      refreshInstallStatus();
    } else if (ev.state === 'stopped') {
      L.phase = 'idle';
      L.progress = 0;
      L.title = '';
      L.detail = '';
      L.installing = false;
      L.speed = 0;
      L.filesDone = 0;
      L.filesTotal = 0;
      L.error = '';
      updateLaunchUI();
      toast(ev.message || 'Игра остановлена', 'info', 2200);
      refreshInstallStatus();
    } else if (ev.state === 'error') {
      if (modules.modals) modules.modals.closeJavaChoice();
      L.phase = 'idle';
      L.progress = 0;
      L.installing = false;
      L.speed = 0;
      L.filesDone = 0;
      L.filesTotal = 0;
      L.error = ev.error || ev.message || 'Неизвестная ошибка запуска';
      updateLaunchUI();
      if (modules.modals && typeof modules.modals.openError === 'function') {
        const wasRepair = L.action === 'repair';
        modules.modals.openError({
          title: ev.title || 'Не удалось выполнить запуск',
          error: ev.error || ev.message || '',
          hint: ev.hint || '',
          logFile: ev.logFile || '',
          retryLabel: wasRepair ? 'Повторить проверку' : 'Повторить запуск',
          onRetry: () => (wasRepair ? startRepairFlow() : onPlayClick())
        });
      } else {
        toast(L.error, 'error', 4600);
      }
      refreshInstallStatus();
    }
  }

  async function onPlayClick() {
    const phase = state.launch.phase;
    if (phase === 'preparing') return;

    if (phase === 'running') {
      try {
        await api.launch.stop();
      } catch (err) {
        toast('Не удалось остановить игру', 'error');
      }
      return;
    }

    let res;
    try {
      res = await api.launch.start();
    } catch (err) {
      res = { ok: false, error: err && err.message ? err.message : 'Не удалось запустить игру' };
    }
    if (!res || !res.ok) {
      state.launch.phase = 'idle';
      state.launch.error = (res && res.error) || 'Не удалось запустить игру';
      updateLaunchUI();
      toast(state.launch.error, 'error', 4200);
    } else {
      state.launch.phase = 'preparing';
      state.launch.action = 'launch';
      state.launch.error = '';
      state.launch.progress = 0;
      state.launch.title = 'Подготовка к запуску';
      state.launch.detail = '';
      updateLaunchUI();
    }
  }

  async function onCancelLaunch() {
    try {
      await api.launch.cancel();
    } catch (err) {
      toast('Не удалось отменить запуск', 'error');
    }
  }

  /** Запустить проверку и исправление файлов; прогресс показывается на главной. */
  async function startRepairFlow() {
    let res;
    try {
      res = await api.launch.repair();
    } catch (err) {
      res = { ok: false, error: err && err.message ? err.message : 'Не удалось начать проверку' };
    }
    if (!res || !res.ok) {
      toast((res && res.error) || 'Не удалось начать проверку файлов', 'error', 3600);
      return false;
    }
    state.launch.phase = 'preparing';
    state.launch.action = 'repair';
    state.launch.error = '';
    state.launch.progress = 0;
    state.launch.title = 'Проверка файлов сборки';
    state.launch.detail = '';
    state.launch.installing = true;
    updateLaunchUI();
    navigate('home');
    return true;
  }

  /* ------------------------------ Ссылки ------------------------------ */

  async function openExternal(url, fallbackMessage) {
    try {
      const res = await api.shell.openExternal(url);
      if (!res || !res.ok) toast(fallbackMessage || 'Не удалось открыть ссылку', 'error', 3000);
    } catch (err) {
      toast(fallbackMessage || 'Не удалось открыть ссылку', 'error', 3000);
    }
  }

  /* ------------------------------ Окно ------------------------------ */

  function bindWindowControls() {
    el.winMin.addEventListener('click', () => api.window.minimize());
    el.winMax.addEventListener('click', () => api.window.toggleMaximize());
    el.winClose.addEventListener('click', () => api.window.close());

    const applyMaximized = (flag) => {
      setIcon(el.winMaxIcon, flag ? 'restore' : 'square');
      el.winMax.title = flag ? 'Восстановить' : 'Развернуть';
    };
    api.window.isMaximized().then(applyMaximized).catch(() => {});
    api.window.onMaximized(applyMaximized);

    // Двойной клик по области перетаскивания разворачивает окно.
    el.drag.addEventListener('dblclick', () => api.window.toggleMaximize());
  }

  /* ------------------------------ События ------------------------------ */

  function bindEvents() {
    el.profileBtn.addEventListener('click', () => modules.modals.openProfile());

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => navigate(btn.dataset.page));
    });

    // Плашка сервера работает как кнопка «На главную».
    el.serverCard.addEventListener('click', () => navigate('home'));

    el.discordBtn.addEventListener('click', () => openExternal(state.config.links.discord, 'Discord пока не настроен'));
    el.homeDiscordBtn.addEventListener('click', () => openExternal(state.config.links.discord, 'Discord пока не настроен'));

    el.refreshStatusBtn.addEventListener('click', () => refreshStatus(true));
    el.copyIpBtn.addEventListener('click', copyAddress);
    el.statusPill.addEventListener('click', () => refreshStatus(false));

    el.playBtn.addEventListener('click', onPlayClick);
    el.cancelBtn.addEventListener('click', onCancelLaunch);
  }

  /* --------------------------- Загрузка приложения --------------------------- */

  async function boot() {
    el.bootScreen = document.getElementById('bootScreen');
    el.bootText = document.getElementById('bootText');
    el.app = document.getElementById('app');

    if (!api) {
      el.bootText.textContent = 'Ошибка: preload-скрипт не загрузился. Перезапустите лаунчер.';
      return;
    }

    try {
      const payload = await api.bootstrap();
      state.config = payload.config;
      state.profile = payload.state.profile;
      state.settings = payload.state.settings;
      state.defaults = payload.defaults && payload.defaults.settings ? payload.defaults.settings : {};
      state.mods = Array.isArray(payload.mods) ? payload.mods : [];
      state.java = payload.java || null;
      if (payload.game) {
        state.install = {
          installed: Boolean(payload.game.installed),
          checked: true,
          reason: payload.game.reason || '',
          javaMode: payload.game.javaMode || '',
          javaPath: payload.game.javaPath || ''
        };
      }
    } catch (err) {
      el.bootText.textContent = `Не удалось загрузить настройки: ${err && err.message ? err.message : err}`;
      return;
    }

    // Ссылки на элементы интерфейса.
    el.drag = document.querySelector('.window-drag');
    el.toasts = document.getElementById('toasts');
    el.serverName = document.getElementById('serverName');
    el.serverLive = document.getElementById('serverLive');
    el.serverAddress = document.getElementById('serverAddress');
    el.infoVersion = document.getElementById('infoVersion');
    el.infoLoader = document.getElementById('infoLoader');
    el.infoPing = document.getElementById('infoPing');
    el.pingDot = document.getElementById('pingDot');
    el.heroSeason = document.getElementById('heroSeason');
    el.heroTagline = document.getElementById('heroTagline');
    el.buildVersion = document.getElementById('buildVersion');
    el.buildPct = document.getElementById('buildPct');
    el.buildDot = document.getElementById('buildDot');
    el.buildStateText = document.getElementById('buildStateText');
    el.buildBarFill = document.getElementById('buildBarFill');
    el.profileBtn = document.getElementById('profileBtn');
    el.profileName = document.getElementById('profileName');
    el.serverCard = document.getElementById('serverCard');
    el.statusPill = document.getElementById('statusPill');
    el.statusText = document.getElementById('statusText');
    el.refreshStatusBtn = document.getElementById('refreshStatusBtn');
    el.homeDiscordBtn = document.getElementById('homeDiscordBtn');
    el.discordBtn = document.getElementById('discordBtn');
    el.copyIpBtn = document.getElementById('copyIpBtn');
    el.playBtn = document.getElementById('playBtn');
    el.playIcon = document.getElementById('playIcon');
    el.playLabel = document.getElementById('playLabel');
    el.cancelBtn = document.getElementById('cancelLaunchBtn');
    el.launchStatus = document.querySelector('.launch-status');
    el.lsTitle = document.getElementById('lsTitle');
    el.lsDetail = document.getElementById('lsDetail');
    el.launchProgress = document.getElementById('launchProgress');
    el.lpTitle = document.getElementById('lpTitle');
    el.lpPct = document.getElementById('lpPct');
    el.lpFill = document.getElementById('lpFill');
    el.lpMeta = document.getElementById('lpMeta');
    el.lpFiles = document.getElementById('lpFiles');
    el.lpSpeed = document.getElementById('lpSpeed');
    el.winMin = document.getElementById('winMin');
    el.winMax = document.getElementById('winMax');
    el.winClose = document.getElementById('winClose');
    el.winMaxIcon = document.getElementById('winMaxIcon');

    // Иконки, данные, модули.
    hydrateIcons();
    applyConfig();
    renderProfile();
    updateLaunchUI();

    const appApi = {
      api,
      state,
      toast,
      openExternal,
      onSettingsChanged,
      onProfileChanged,
      navigate,
      startRepairFlow
    };

    ['mods', 'settings', 'modals', 'updater'].forEach((name) => {
      if (modules[name] && typeof modules[name].init === 'function') modules[name].init(appApi);
    });

    bindEvents();
    navigate('home');
    bindWindowControls();
    api.launch.onProgress(handleLaunchEvent);
    if (api.settings && typeof api.settings.onUpdated === 'function') {
      api.settings.onUpdated((settings) => {
        if (!settings) return;
        state.settings = settings;
        if (modules.settings && typeof modules.settings.onSavedExternally === 'function') {
          modules.settings.onSavedExternally(settings);
        }
        onSettingsChanged();
      });
    }

    // Первый статус сервера и периодическое обновление.
    renderStatus();
    refreshStatus(false);
    statusTimer = setInterval(() => {
      if (!document.hidden) refreshStatus(false);
    }, 20000);
    // При возврате к окну сразу проверяем сервер заново.
    window.addEventListener('focus', () => refreshStatus(false));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshStatus(false);
    });

    booted = true;
    el.app.classList.add('is-ready');
    el.bootScreen.classList.add('is-hidden');
    setTimeout(() => {
      if (el.bootScreen && el.bootScreen.parentNode) el.bootScreen.parentNode.removeChild(el.bootScreen);
    }, 650);
  }

  /* --------------------- Тестовый хук для скриншотов --------------------- */

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  window.__meridianTest = async function (view) {
    try {
      if (!booted) {
        await bootComplete;
        await wait(250);
      }
      if (!booted) return 'not-ready';
      const modals = modules.modals;
      if (modals) modals.closeAll();
      if (view === 'home') {
        navigate('home');
      } else if (view === 'mods') {
        navigate('mods');
      } else if (view === 'settings') {
        navigate('settings');
      } else if (view === 'update' || view === 'updatedownloading' || view === 'updatedownloaded' || view === 'updateerror') {
        navigate('home');
        const notes = '• Моды сборки теперь скачиваются автоматически\n• Понятные причины ошибок и кнопка «Открыть лог»\n• Проверка свободного места перед установкой';
        const previews = {
          update: { status: 'available', currentVersion: '1.4.1', version: '1.4.2', notes },
          updatedownloading: { status: 'downloading', currentVersion: '1.4.1', version: '1.4.2', percent: 42, bytesPerSecond: 2500000, notes },
          updatedownloaded: { status: 'downloaded', currentVersion: '1.4.1', version: '1.4.2', percent: 100, notes },
          updateerror: { status: 'error', currentVersion: '1.4.1', version: '1.4.2', failedStage: 'download', error: 'disk full' }
        };
        if (modals) modals.closeAll();
        if (modules.updater) modules.updater.preview(previews[view]);
      } else if (view === 'error') {
        navigate('home');
        await wait(150);
        modals.openError({
          title: 'Не хватает оперативной памяти',
          error: 'Игра завершилась с ошибкой (код 1). java.lang.OutOfMemoryError: Java heap space',
          hint: 'Увеличьте объём ОЗУ для игры в настройках лаунчера (например, до 6 ГБ) и закройте лишние программы.',
          retryLabel: 'Повторить запуск',
          onRetry: () => {}
        });
      } else if (view === 'profile') {
        navigate('home');
        await wait(150);
        modals.openProfile();
      } else if (view === 'launch') {
        navigate('home');
        await api.launch.start();
        await wait(450);
      } else if (view === 'installprogress') {
        // Реальная установка: снимок делается вскоре после старта (см. runCaptureHelper).
        navigate('home');
        await api.launch.start();
        await wait(2300);
      } else if (view === 'javachoice') {
        // Ожидаем окно выбора Java (когда найдена системная Java 21 x64).
        navigate('home');
        await api.launch.start();
        await wait(1300);
      } else if (view === 'reallaunch') {
        // Реальный запуск: ждём перехода из подготовки (в том числе установки с нуля)
        // в «Игра запущена», ошибку или отмену. Лимит — 6 минут.
        navigate('home');
        const res = await api.launch.start();
        if (!res || !res.ok) return `error: ${(res && res.error) || 'launch.start failed'}`;
        const startedAt = Date.now();
        let seenPreparing = false;
        while (Date.now() - startedAt < 360000) {
          if (state.launch.phase === 'preparing') seenPreparing = true;
          if (seenPreparing && state.launch.phase !== 'preparing') break;
          await wait(200);
        }
        await wait(400);
      } else if (view === 'running') {
        navigate('home');
        await api.launch.start();
        await wait(7900);
      } else if (view === 'profileimport') {
        navigate('home');
        await wait(120);
        modals.openProfile();
        await wait(150);
        document.getElementById('chooseSkinBtn').click();
        await wait(500);
      } else if (view === 'profileselect') {
        navigate('home');
        await wait(120);
        modals.openProfile();
        await wait(150);
        const nick = document.getElementById('profileNickname');
        nick.value = 'Test_User';
        nick.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('chooseSkinBtn').click();
        await wait(500);
      } else if (view === 'profilesaved') {
        const nick = document.getElementById('profileNickname');
        if (nick) {
          nick.value = 'Test_User';
          nick.dispatchEvent(new Event('input', { bubbles: true }));
        }
        document.getElementById('saveProfileBtn').click();
        await wait(450);
      } else if (view === 'settingsdirty') {
        navigate('settings');
        await wait(150);
        const range = document.getElementById('memoryRange');
        range.value = '6';
        range.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('.switch[data-setting="closeOnLaunch"]').click();
        await wait(150);
      } else if (view === 'settingssaved') {
        navigate('settings');
        await wait(150);
        document.getElementById('saveSettingsBtn').click();
        await wait(450);
      } else if (view === 'homeafter') {
        navigate('home');
        await wait(200);
      } else if (view === 'copy') {
        navigate('home');
        await wait(150);
        document.getElementById('copyIpBtn').click();
        await wait(350);
      } else if (view === 'servercard') {
        navigate('mods');
        await wait(200);
        document.getElementById('serverCard').click();
        await wait(450);
      } else if (view === 'cancel') {
        navigate('home');
        await api.launch.start();
        await wait(900);
        document.getElementById('cancelLaunchBtn').click();
        await wait(500);
      } else {
        navigate('home');
      }
      return 'ok';
    } catch (err) {
      return `error: ${err && err.message ? err.message : err}`;
    }
  };

  // Отменяем все таймеры при выгрузке страницы.
  window.addEventListener('beforeunload', () => {
    if (statusTimer) clearInterval(statusTimer);
    if (copyTimer) clearTimeout(copyTimer);
  });

  const bootComplete = document.readyState === 'loading'
    ? new Promise((resolve) => document.addEventListener('DOMContentLoaded', () => boot().then(resolve, resolve), { once: true }))
    : boot();
})();
