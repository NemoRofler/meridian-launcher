'use strict';

/* Установка Minecraft 1.21.1 + NeoForge 1.21.1 и реальный запуск в офлайн-режиме.
   Управляет этапами, прогрессом (процент, скорость, файлы), отменой и процессом игры. */

const fs = require('fs');
const path = require('path');
const mc = require('./minecraft');
const java = require('./java');
const dl = require('./download');
const modsLib = require('./mods');
const diskspace = require('./diskspace');
const { describeError, extractErrorLine, analyzeFailure, describeFailure } = require('./errors');

const THROTTLE_MS = 120;
const PROFILE_FROM = 98;

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function makeAbortError() {
  const err = new Error('Отменено');
  err.code = 'ABORTED';
  return err;
}

function isAborted(signal) {
  return Boolean(signal && signal.aborted);
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (isAborted(signal)) return reject(makeAbortError());
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function summarizeBad(bad) {
  const names = (bad || []).slice(0, 3).map((f) => f.name || path.basename(f.path || '')).filter(Boolean);
  const more = bad && bad.length > 3 ? ` и ещё ${bad.length - 3}` : '';
  return `${names.join(', ')}${more}` || 'неизвестные файлы';
}

/** Артефакты, которые установщик NeoForge генерирует в libraries/net/minecraft/client. */
function findNeoForgeClientArtifacts(gameDir) {
  const base = path.join(mc.gamePaths(gameDir).librariesDir, 'net', 'minecraft', 'client');
  let dirs = [];
  try {
    dirs = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (_) {
    return null;
  }
  const result = [];
  for (const d of dirs) {
    const dir = path.join(base, d);
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { continue; }
    const srg = names.find((n) => n.endsWith('-srg.jar'));
    const extra = names.find((n) => n.endsWith('-extra.jar'));
    if (srg && extra) result.push(path.join(dir, srg), path.join(dir, extra));
  }
  return result.length ? result : null;
}

function createGameLauncher(opts) {
  const {
    userDataDir,
    config,
    emit,
    getSettings,
    updateSettings,
    getProfile,
    getGameDir,
    getMods,
    syncSkin,
    onGameStarted,
    onGameStopped
  } = opts;

  let busy = false;
  let running = false;
  let action = '';
  let abortController = null;
  let gameChild = null;
  let gameInfo = null;
  let javaChoice = null;
  let stopRequested = false;
  let resolvedNeoForge = '';

  /* ------------------------------ Моды ------------------------------ */

  function modsList() {
    if (typeof getMods === 'function') {
      try { return getMods() || []; } catch (_) { return []; }
    }
    return (config.content && config.content.mods) || [];
  }

  /** Проверяет список модов и возвращает план загрузки. Бросает понятную ошибку при неверном конфиге. */
  function modsPlan(gameDir) {
    const list = modsList();
    const errors = modsLib.validateMods(list);
    if (errors.length) {
      const err = new Error(`Ошибка в списке модов сборки: ${errors[0]}`);
      err.title = 'Ошибка в списке модов сборки';
      err.hint = 'Сообщите администратору сервера: мод в config/content.json описан неверно.';
      throw err;
    }
    return modsLib.buildModsPlan(list, gameDir);
  }

  /** Удаляет устаревшие моды, которые ставил лаунчер, и сохраняет список установленных. */
  function syncModsFolder(gameDir) {
    const plan = modsPlan(gameDir);
    const removed = modsLib.removeObsoleteMods(gameDir, plan);
    if (removed.length) console.warn('[mods] Удалены устаревшие моды:', removed.join(', '));
    modsLib.writeManifest(gameDir, plan);
    return plan;
  }

  async function modsStage(rep, from, to, ctx) {
    const { gameDir, signal } = ctx;
    const plan = modsPlan(gameDir);
    if (!plan.length) {
      rep.stage('Моды сборки', from, to, { detail: 'Список модов сборки пуст' });
      rep.finish({ filesDone: 0, filesTotal: 0 });
    } else {
      await downloadStage(rep, 'Загрузка модов сборки', from, to, plan, signal, {
        detail: `Модов в сборке: ${plan.length}`
      });
    }
    syncModsFolder(gameDir);
    return plan;
  }

  /** Установка NeoForge с одной автоматической повторной попыткой. */
  async function runNeoForge(rep, gameDir, version, javaPath, signal, from, to, { force = false } = {}) {
    const np = mc.neoforgePaths(gameDir, version);
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (isAborted(signal)) throw makeAbortError();
      if (attempt > 1) {
        // Повтор: заново скачиваем установщик на случай повреждения и запускаем его принудительно.
        try { fs.unlinkSync(np.installerJar); } catch (_) { /* мог не скачаться */ }
      }
      rep.stage(`Установка NeoForge ${version}`, from, to, {
        detail: attempt === 1 ? 'Запуск установщика NeoForge…' : 'Установщик NeoForge не сработал — пробуем ещё раз…'
      });
      let lines = 0;
      try {
        return await mc.ensureNeoForgeInstalled(gameDir, version, javaPath, {
          signal,
          force: force || attempt > 1,
          onProgress: (ev) => {
            if (ev.phase === 'run-installer' && ev.line) {
              lines += 1;
              rep.update(Math.min(0.92, 0.04 + 0.88 * (1 - Math.exp(-lines / 55))), { detail: ev.line.slice(0, 120) });
            }
          }
        });
      } catch (err) {
        if (isAborted(signal) || (err && err.code === 'ABORTED')) throw err;
        lastErr = err;
        console.warn(`[game] Установка NeoForge: попытка ${attempt} не удалась:`, err.message);
      }
    }
    throw lastErr || new Error('Не удалось установить NeoForge');
  }

  function neoforgeVersion() {
    if (resolvedNeoForge) return resolvedNeoForge;
    const pref = String((config.game && config.game.loaderVersion) || '').trim();
    return /^21\.1\.\d+$/.test(pref) ? pref : '21.1.219';
  }

  /* ----------------------------- Прогресс ----------------------------- */

  function makeReporter() {
    const st = {
      title: '', from: 0, to: 0, installing: true, detail: '',
      filesDone: 0, filesTotal: 0, speed: 0, last: 0
    };

    function send(percent, force) {
      const now = Date.now();
      if (!force && now - st.last < THROTTLE_MS) return;
      st.last = now;
      const p = Math.round(Math.max(0, Math.min(100, percent)) * 10) / 10;
      emit({
        state: 'preparing',
        progress: p,
        title: st.title,
        detail: st.detail,
        installing: st.installing,
        speed: st.speed,
        filesDone: st.filesDone,
        filesTotal: st.filesTotal
      });
    }

    return {
      stage(title, from, to, o = {}) {
        st.title = title;
        st.from = from;
        st.to = to;
        st.installing = o.installing !== false;
        st.detail = o.detail || '';
        st.filesDone = Number(o.filesDone) || 0;
        st.filesTotal = Number(o.filesTotal) || 0;
        st.speed = 0;
        send(from, true);
      },
      update(frac, o = {}) {
        const p = st.from + (st.to - st.from) * clamp01(frac);
        if ('speed' in o) st.speed = o.speed || 0;
        if ('filesDone' in o) st.filesDone = o.filesDone || 0;
        if ('filesTotal' in o) st.filesTotal = o.filesTotal || 0;
        if ('detail' in o) st.detail = o.detail || '';
        send(p, Boolean(o.force));
      },
      finish(o = {}) {
        this.update(1, { speed: 0, force: true, ...o });
      }
    };
  }

  /* --------------------------- Загрузка файлов --------------------------- */

  async function downloadStage(rep, title, from, to, files, signal, o = {}) {
    if (!files.length) {
      rep.stage(title, from, to, { detail: o.detail || '' });
      rep.finish({ filesDone: 0, filesTotal: 0 });
      return;
    }
    const totalBytes = files.reduce((sum, f) => sum + (Number.isFinite(f.size) && f.size > 0 ? f.size : 0), 0);
    const useBytes = totalBytes > 0;
    const totalFiles = files.length;
    let finishedBytes = 0;
    let netBytes = 0;
    let doneFiles = 0;
    const active = new Map();
    const samples = [];

    rep.stage(title, from, to, { detail: o.detail || '', filesDone: 0, filesTotal: totalFiles });

    const currentSpeed = () => {
      if (samples.length < 2) return 0;
      const a = samples[0];
      const b = samples[samples.length - 1];
      const dt = b.t - a.t;
      return dt > 0 ? Math.max(0, ((b.n - a.n) / dt) * 1000) : 0;
    };
    const report = (force) => {
      const now = Date.now();
      if (!samples.length || force || now - samples[samples.length - 1].t >= 100) {
        samples.push({ t: now, n: netBytes });
        while (samples.length > 2 && now - samples[0].t > 2600) samples.shift();
      }
      let activeBytes = 0;
      for (const v of active.values()) activeBytes += v;
      const frac = useBytes ? (finishedBytes + activeBytes) / totalBytes : doneFiles / totalFiles;
      rep.update(frac, {
        filesDone: doneFiles,
        filesTotal: totalFiles,
        speed: currentSpeed(),
        detail: o.detail || '',
        force
      });
    };

    report(true);
    await dl.downloadMany(files, {
      concurrency: 12,
      signal,
      force: Boolean(o.force),
      onStart: (file) => { active.set(file.path, 0); },
      onReset: (file) => { active.set(file.path, 0); },
      onBytes: (delta, file) => {
        netBytes += delta;
        active.set(file.path, (active.get(file.path) || 0) + delta);
        report(false);
      },
      onFile: (file, _completed, _total, size) => {
        active.delete(file.path);
        finishedBytes += Number.isFinite(size) ? size : (Number.isFinite(file.size) ? file.size : 0);
        doneFiles += 1;
        report(false);
      },
      onSkip: (file) => {
        active.delete(file.path);
        finishedBytes += Number.isFinite(file.size) && file.size > 0 ? file.size : 0;
        doneFiles += 1;
        report(false);
      }
    });
    if (isAborted(signal)) throw makeAbortError();
    rep.update(1, { filesDone: totalFiles, filesTotal: totalFiles, speed: 0, force: true });
  }

  /* -------------------------------- Java -------------------------------- */

  async function installBundledJava(rep, from, to, signal) {
    const existing = await java.findBundledJava({ userDataDir });
    if (existing) {
      updateSettings({ javaPath: existing.path, javaMode: 'bundled' });
      rep.stage('Проверка Java', from, to, { detail: `Java ${existing.version} · ${existing.arch} · ${existing.path}` });
      rep.finish();
      return existing;
    }

    rep.stage('Установка Java 21', from, to, { detail: 'Загрузка Adoptium Temurin JRE 21 (x64)…' });
    let total = 0;
    let received = 0;
    let frac = 0;
    let windowStart = Date.now();
    let windowBytes = 0;
    const samples = [];

    const info = await java.downloadJava({
      userDataDir,
      signal,
      onStage: (text) => {
        rep.update(frac, { detail: text, speed: 0, force: true });
      },
      onProgress: (delta, tot) => {
        if (tot) total = tot;
        received += delta;
        const now = Date.now();
        windowBytes += delta;
        if (now - windowStart >= 450) {
          samples.push((windowBytes / (now - windowStart)) * 1000);
          if (samples.length > 6) samples.shift();
          windowBytes = 0;
          windowStart = now;
        }
        const speed = samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : 0;
        const est = total || 55 * 1024 * 1024;
        frac = Math.min(0.93, received / est);
        rep.update(frac, { speed, filesDone: 0, filesTotal: 0, detail: 'Загрузка Adoptium Temurin JRE 21 (x64)…' });
      }
    });
    updateSettings({ javaPath: info.path, javaMode: 'bundled' });
    rep.update(1, { speed: 0, force: true });
    return info;
  }

  function promptJavaChoice(info, signal) {
    // Тестовый хук: авто-выбор варианта Java при съёмке скриншотов.
    const forced = process.env.MERIDIAN_CAPTURE_DIR ? process.env.MERIDIAN_TEST_JAVA_CHOICE : '';
    if (forced === 'system' || forced === 'bundled') return Promise.resolve(forced);

    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        if (javaChoice && javaChoice.done === done) javaChoice = null;
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      };
      const onAbort = () => done(null);
      javaChoice = { done };
      emit({
        state: 'java-choice',
        java: { path: info.path, version: info.version, arch: info.arch, bits: info.bits }
      });
      if (isAborted(signal)) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function chooseJava(mode) {
    if (!javaChoice) return { ok: false, error: 'Выбор Java сейчас не запрошен' };
    if (mode !== 'system' && mode !== 'bundled') return { ok: false, error: 'Неизвестный вариант Java' };
    javaChoice.done(mode);
    return { ok: true };
  }

  async function ensureJava(rep, from, to, signal) {
    const settings = getSettings();
    const mode = settings.javaMode || '';
    const split = from + (to - from) * 0.3;

    if (mode === 'bundled') {
      const existing = await java.findBundledJava({ userDataDir });
      if (existing) {
        updateSettings({ javaPath: existing.path, javaMode: 'bundled' });
        rep.stage('Проверка Java', from, to, { detail: `Java ${existing.version} · ${existing.arch} · ${existing.path}` });
        rep.finish();
        return existing;
      }
      return installBundledJava(rep, from, to, signal);
    }

    rep.stage('Проверка Java', from, to, { detail: 'Ищем Java 21 (x64)…' });
    const detected = await java.detectJava({ userDataDir, preferredPath: settings.javaPath || '', signal });
    if (isAborted(signal)) throw makeAbortError();

    if (detected && detected.compatible) {
      if (mode === 'system') {
        updateSettings({ javaPath: detected.path, javaMode: 'system' });
        rep.stage('Проверка Java', from, to, { detail: `Java ${detected.version} · ${detected.arch} · ${detected.path}` });
        rep.finish();
        return detected;
      }
      // Java 21 найдена, вариант ещё не выбран — предлагаем два способа.
      rep.stage('Проверка Java', split, to, { detail: `Найдена Java ${detected.version} (${detected.arch})` });
      const choice = await promptJavaChoice(detected, signal);
      if (isAborted(signal)) throw makeAbortError();
      if (choice === 'system') {
        updateSettings({ javaPath: detected.path, javaMode: 'system' });
        rep.stage('Проверка Java', from, to, { detail: `Java ${detected.version} · ${detected.arch} · ${detected.path}` });
        rep.finish();
        return detected;
      }
      if (choice === 'bundled') return installBundledJava(rep, from, to, signal);
      throw makeAbortError();
    }

    // Подходящей Java нет — скачиваем Java 21 x64 в папку лаунчера.
    return installBundledJava(rep, from, to, signal);
  }

  /* ----------------------------- Проверка ----------------------------- */

  function collectVerifyPlan(gameDir, version) {
    const vanilla = mc.readJsonFile(mc.vanillaJsonPath(gameDir));
    if (!vanilla) return { missing: true, files: [] };
    const p = mc.gamePaths(gameDir);
    let assetIndex = null;
    if (vanilla.assetIndex && vanilla.assetIndex.id) {
      assetIndex = mc.readJsonFile(path.join(p.indexesDir, `${vanilla.assetIndex.id}.json`));
      if (!assetIndex) return { missing: true, files: [] };
    }
    const files = mc.buildVanillaFilePlan(gameDir, vanilla, assetIndex).map((f) => ({ ...f }));
    const found = mc.findNeoForgeVersion(gameDir, version);
    if (found) {
      for (const lib of found.json.libraries || []) {
        if (!mc.evaluateRules(lib.rules, {})) continue;
        const art = lib.downloads && lib.downloads.artifact;
        if (art && art.path) {
          files.push({
            kind: 'neoforgeLibrary',
            name: art.path,
            path: path.join(p.librariesDir, art.path),
            url: art.url || '',
            sha1: art.sha1 || '',
            size: Number.isFinite(art.size) ? art.size : undefined
          });
        }
      }
    }
    for (const f of mc.neoforgeEssentialFiles(gameDir, version)) {
      files.push({ kind: 'neoforgeJar', name: path.basename(f), path: f, url: '', sha1: '' });
    }
    const artifacts = found ? findNeoForgeClientArtifacts(gameDir) : null;
    if (artifacts) {
      for (const f of artifacts) files.push({ kind: 'neoforgeJar', name: path.basename(f), path: f, url: '', sha1: '' });
    } else {
      files.push({
        kind: 'neoforgeClient',
        name: 'client-srg/extra.jar',
        path: path.join(p.librariesDir, 'net', 'minecraft', 'client', '__meridian_missing__'),
        url: '', sha1: ''
      });
    }
    // Моды сборки из config/content.json тоже сверяются и восстанавливаются.
    for (const f of modsPlan(gameDir)) files.push(f);
    return { missing: false, files };
  }

  async function verifyStage(rep, title, from, to, gameDir, version, signal) {
    rep.stage(title, from, to, { detail: 'Сверяем файлы сборки…', filesDone: 0, filesTotal: 0 });
    const plan = collectVerifyPlan(gameDir, version);
    if (plan.missing) {
      rep.finish();
      return { bad: [{ kind: 'missing-base', name: 'версия Minecraft или индекс ресурсов', path: '', url: '' }], missingBase: true };
    }
    const files = plan.files;
    const res = await mc.verifyFileList(files, {
      verifyHashes: true,
      signal,
      concurrency: 8,
      onProgress: (checked, total, file) => {
        rep.update(checked / Math.max(1, total), {
          filesDone: checked,
          filesTotal: total,
          detail: file ? file.name : ''
        });
      }
    });
    if (isAborted(signal)) throw makeAbortError();
    rep.update(1, { filesDone: files.length, filesTotal: files.length, speed: 0, force: true });
    return { bad: res.bad, missingBase: false, files };
  }

  async function repairStage(rep, from, to, ctx, bad) {
    const { signal, gameDir, version } = ctx;
    const downloadable = bad.filter((f) => f.url);
    const neoBad = bad.some((f) => !f.url && /^neoforge/.test(f.kind || ''));
    const unknown = bad.filter((f) => !f.url && !/^neoforge/.test(f.kind || ''));
    if (unknown.length) {
      throw new Error(`Не удалось восстановить файлы: ${summarizeBad(unknown)}`);
    }
    const parts = [];
    if (downloadable.length) parts.push('files');
    if (neoBad) parts.push('neo');
    const count = Math.max(1, parts.length);
    let idx = 0;

    if (downloadable.length) {
      const a = from + ((to - from) * idx) / count;
      idx += 1;
      const b = from + ((to - from) * idx) / count;
      await downloadStage(rep, 'Восстановление файлов', a, b, downloadable, signal, {
        detail: `Повреждено файлов: ${downloadable.length}`,
        force: true
      });
    }
    if (neoBad) {
      const a = from + ((to - from) * idx) / count;
      idx += 1;
      const b = from + ((to - from) * idx) / count;
      // Java нужна только для переустановки NeoForge (в режиме проверки она могла не выбираться).
      if (!ctx.javaPath || !fs.existsSync(ctx.javaPath)) {
        ctx.javaPath = (await ensureJava(rep, a, b, signal)).path;
      }
      await runNeoForge(rep, gameDir, version, ctx.javaPath, signal, a, b, { force: true });
      rep.update(1, { speed: 0, force: true });
    }
  }

  /* ---------------------- Установка и подготовка ---------------------- */

  async function runInstall(rep, ctx, javaReady, opts = {}) {
    const { signal, gameDir, version } = ctx;

    if (!javaReady) ctx.javaPath = (await ensureJava(rep, 1, 7, signal)).path;

    // 4. Minecraft 1.21.1: version json, клиент.
    rep.stage('Загрузка Minecraft 1.21.1', 7, 13, { detail: 'Получаем список файлов версии…' });
    const vanilla = await mc.ensureVanillaVersion(gameDir, { signal });
    const assetIndex = await mc.ensureAssetIndex(gameDir, vanilla, { signal });
    const plan = mc.buildVanillaFilePlan(gameDir, vanilla, assetIndex);
    const clientFiles = plan.filter((f) => f.kind === 'client');
    const libFiles = plan.filter((f) => ['library', 'native', 'assetIndex', 'logConfig'].includes(f.kind));
    const assetFiles = plan.filter((f) => f.kind === 'asset');
    const modsFiles = modsPlan(gameDir);
    const np = mc.neoforgePaths(gameDir, version);
    if (isAborted(signal)) throw makeAbortError();

    // Проверка свободного места на диске до начала загрузки.
    const needList = [...plan, ...modsFiles, { path: np.installerJar, url: 'neoforge', size: 12 * 1024 * 1024 }];
    let neededBytes = diskspace.pendingBytes(needList);
    if (getSettings().javaMode === 'bundled') neededBytes += 60 * 1024 * 1024;
    const space = diskspace.ensureFreeSpace(gameDir, neededBytes);
    if (!space.ok) throw diskspace.diskSpaceError(space);

    if (clientFiles.length) await downloadStage(rep, 'Загрузка Minecraft 1.21.1', 7, 13, clientFiles, signal);
    else { rep.stage('Загрузка Minecraft 1.21.1', 7, 13, { detail: 'Клиент уже загружен' }); rep.finish(); }

    // 5-6. Библиотеки и ресурсы.
    await downloadStage(rep, 'Загрузка библиотек', 13, 22, libFiles, signal);
    await downloadStage(rep, 'Загрузка ресурсов', 22, 57, assetFiles, signal);

    // 7. NeoForge: установщик и его установка.
    fs.mkdirSync(mc.gamePaths(gameDir).cacheDir, { recursive: true });
    const installerSize = dl.fileSize(np.installerJar);
    if (installerSize < 1024 * 1024) {
      await downloadStage(rep, `Загрузка NeoForge ${version}`, 57, 59, [{
        name: `neoforge-${version}-installer.jar`,
        path: np.installerJar,
        url: mc.neoforgeInstallerUrl(version),
        size: undefined
      }], signal);
    } else {
      rep.stage(`Загрузка NeoForge ${version}`, 57, 59, { detail: 'Установщик уже загружен' });
      rep.finish();
    }

    await runNeoForge(rep, gameDir, version, ctx.javaPath, signal, 59, 84);
    rep.update(1, { speed: 0, force: true });

    // 8. Моды сборки из config/content.json.
    await modsStage(rep, 84, 90, ctx);

    // 9. Проверка целостности.
    const ver = await verifyStage(rep, 'Проверка целостности файлов', 90, 94, gameDir, version, signal);
    if (ver.bad.length) {
      ctx.repaired = (ctx.repaired || 0) + ver.bad.length;
      await repairStage(rep, 94, 97, ctx, ver.bad);
      const re = await verifyStage(rep, 'Проверка целостности файлов', 97, 98, gameDir, version, signal);
      if (re.bad.length) {
        throw new Error(`После установки не прошли проверку файлы: ${summarizeBad(re.bad)}`);
      }
    }
  }

  async function runLaunchPreparation(rep, ctx, opts = {}) {
    const { signal, gameDir, version } = ctx;
    // В режиме проверки файлов Java нужна только для восстановления NeoForge.
    if (!opts.forceVerify) ctx.javaPath = (await ensureJava(rep, 1, 7, signal)).path;

    const settings = getSettings();
    if (!settings.autoVerify && !opts.forceVerify) {
      rep.stage('Проверка целостности файлов', 8, 97, { detail: 'Автопроверка отключена в настройках' });
      rep.finish({ filesDone: 0, filesTotal: 0 });
      return;
    }

    const ver = await verifyStage(rep, 'Проверка целостности файлов', 8, 88, gameDir, version, signal);
    if (ver.missingBase) {
      // version json или индекс ресурсов пропали между быстрой проверкой и сверкой — чиним установкой.
      await runInstall(rep, ctx, Boolean(ctx.javaPath));
      return;
    }
    if (ver.bad.length) {
      ctx.repaired = (ctx.repaired || 0) + ver.bad.length;
      await repairStage(rep, 88, 95, ctx, ver.bad);
      const re = await verifyStage(rep, 'Проверка целостности файлов', 95, 97, gameDir, version, signal);
      if (re.bad.length) {
        throw new Error(`Не прошли проверку файлы: ${summarizeBad(re.bad)}`);
      }
    } else {
      rep.stage('Проверка целостности файлов', 88, 97, { detail: 'Все файлы на месте' });
      rep.finish({ filesDone: ver.files.length, filesTotal: ver.files.length });
    }
  }

  async function prepareAndSpawn(rep, ctx) {
    const { signal, gameDir, version } = ctx;
    const settings = getSettings();

    rep.stage('Подготовка профиля запуска', PROFILE_FROM, 100, { detail: 'Собираем аргументы запуска…' });
    const p = mc.gamePaths(gameDir);
    for (const dir of [gameDir, path.join(gameDir, 'mods'), path.join(gameDir, 'logs'), path.join(gameDir, 'saves'), p.librariesDir, p.assetsDir]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    // Убираем моды, которых больше нет в списке сборки, и запоминаем установленные.
    syncModsFolder(gameDir);
    try { if (typeof syncSkin === 'function') await syncSkin(); } catch (_) { /* не критично */ }

    if (!ctx.javaPath || !fs.existsSync(ctx.javaPath)) throw new Error(`Не найден java.exe: ${ctx.javaPath || 'путь не указан'}`);
    const command = mc.buildLaunchCommand({
      gameDir,
      javaPath: ctx.javaPath,
      profile: getProfile(),
      settings,
      neoforgeVersion: version,
      launcherVersion: '1.0.0'
    });
    if (isAborted(signal)) throw makeAbortError();
    rep.finish();

    // 10. Сборка готова к запуску.
    rep.stage('Сборка готова к запуску', 100, 100, { detail: `Minecraft ${mc.MC_VERSION} · NeoForge ${version} · офлайн-режим` });
    rep.finish({ detail: `Minecraft ${mc.MC_VERSION} · NeoForge ${version} · офлайн-режим` });
    await wait(process.env.MERIDIAN_CAPTURE_DIR ? 60 : 350, signal);

    let settled = false;
    let handle = null;
    await new Promise((resolve, reject) => {
      handle = mc.spawnGame({
        command: command.command,
        args: command.args,
        cwd: command.cwd,
        logFile: command.logFile,
        showConsole: Boolean(getSettings().showConsole),
        onError: (err) => {
          if (!settled) {
            settled = true;
            reject(new Error(`Не удалось запустить Java: ${err.message}`));
          } else if (gameChild === handle) {
            handleGameExit(handle, -1, null);
          }
        },
        onExit: ({ code, signal: sig }) => {
          if (!settled) {
            settled = true;
            const tail = handle ? handle.getTail() : '';
            const known = analyzeFailure({ tail });
            const hint = extractErrorLine(tail);
            const err = new Error(`Игра завершилась сразу после запуска (код ${code}).${hint ? ' ' + hint : ''}`);
            err.title = known ? known.title : 'Игра завершилась сразу после запуска';
            err.hint = known ? known.hint : 'Откройте лог игры: в нём есть подробности ошибки.';
            reject(err);
            return;
          }
          handleGameExit(handle, code, sig);
        }
      });
      if (!handle || !handle.child) {
        if (!settled) {
          settled = true;
          reject(new Error('Не удалось создать процесс игры'));
        }
        return;
      }
      handle.child.once('spawn', () => {
        if (settled) return;
        settled = true;
        resolve();
      });
    });

    gameChild = handle;
    gameInfo = { gameDir, logFile: command.logFile, version };
    running = true;
    busy = false;
    action = '';
    stopRequested = false;
    abortController = null;
    emit({
      state: 'running',
      progress: 100,
      title: 'Игра запущена',
      detail: `Minecraft ${mc.MC_VERSION} · NeoForge ${version} · офлайн-режим`,
      offline: true,
      nickname: command.nickname,
      logFile: command.logFile
    });
    try { if (typeof onGameStarted === 'function') onGameStarted(); } catch (_) { /* ignore */ }
  }

  function handleGameExit(handle, code, sig) {
    if (!handle || gameChild !== handle) return;
    gameChild = null;
    running = false;
    busy = false;
    action = '';
    const wasStop = stopRequested;
    stopRequested = false;
    const info = gameInfo;
    gameInfo = null;
    const notifyStopped = () => { try { if (typeof onGameStopped === 'function') onGameStopped(); } catch (_) { /* ignore */ } };
    if (wasStop) {
      emit({ state: 'stopped', message: 'Игра остановлена', code });
      notifyStopped();
      return;
    }
    if (code === 0) {
      emit({ state: 'stopped', message: 'Игра закрыта', code });
      notifyStopped();
      return;
    }
    const tail = handle.getTail();
    const known = analyzeFailure({ tail });
    const hint = extractErrorLine(tail);
    const logPath = (info && info.logFile) || '';
    emit({
      state: 'error',
      title: known ? known.title : 'Игра завершилась с ошибкой',
      error: `Игра завершилась с ошибкой (код ${code}).${hint ? ' ' + hint : ''}`,
      hint: known ? known.hint : 'Откройте лог игры: в нём есть подробности ошибки.',
      logFile: logPath
    });
    notifyStopped();
  }

  /* ------------------------------- Поток ------------------------------- */

  async function runFlow(abort, opts = {}) {
    const launchAfter = opts.launch !== false;
    const signal = abort.signal;
    const rep = makeReporter();
    let mode = launchAfter ? 'launch' : 'repair';
    let ctx = null;
    try {
      const gameDir = getGameDir() || getSettings().gameDir;
      rep.stage('Проверка установленных компонентов', 0, 1, {
        detail: `Minecraft ${mc.MC_VERSION} · NeoForge ${neoforgeVersion()}`
      });
      const version = await mc.resolveNeoForgeVersion((config.game && config.game.loaderVersion) || '', { signal });
      resolvedNeoForge = version;
      if (isAborted(signal)) throw makeAbortError();
      const quick = mc.quickCheckInstalled(gameDir, version);
      const needInstall = !quick.installed;
      mode = needInstall ? 'install' : (launchAfter ? 'launch' : 'repair');
      action = mode;
      ctx = { signal, gameDir, version, repaired: 0 };

      if (needInstall) await runInstall(rep, ctx);
      else await runLaunchPreparation(rep, ctx, { forceVerify: !launchAfter });

      if (!launchAfter) {
        // Режим «Проверить и исправить файлы»: игру не запускаем.
        syncModsFolder(gameDir);
        const message = needInstall
          ? 'Сборка установлена'
          : (ctx.repaired > 0 ? `Восстановлено файлов: ${ctx.repaired}` : 'Все файлы в порядке');
        emit({ state: 'stopped', message, code: 0, repair: true });
        busy = false;
        action = '';
        abortController = null;
        return;
      }

      await prepareAndSpawn(rep, ctx);
    } catch (err) {
      const aborted = Boolean(err && err.code === 'ABORTED');
      if (javaChoice) {
        const choice = javaChoice;
        javaChoice = null;
        choice.done(null);
      }
      if (aborted) {
        emit({
          state: 'cancelled',
          message: mode === 'install' ? 'Установка отменена' : mode === 'repair' ? 'Проверка отменена' : 'Запуск отменён'
        });
      } else {
        const info = describeFailure(err);
        console.error('[game] Ошибка:', info.title, '—', info.message);
        const logsDir = ctx && ctx.gameDir ? path.join(ctx.gameDir, 'logs') : '';
        emit({
          state: 'error',
          title: info.title,
          error: info.message,
          hint: info.hint,
          logFile: logsDir ? path.join(logsDir, 'latest.log') : ''
        });
      }
      busy = false;
      running = false;
      action = '';
      gameChild = null;
      gameInfo = null;
      stopRequested = false;
    } finally {
      if (abortController === abort) abortController = null;
    }
  }

  /* ------------------------------ Публичное ------------------------------ */

  function start() {
    if (running) return { ok: false, error: 'Игра уже запущена' };
    if (busy) return { ok: false, error: action === 'install' ? 'Установка уже выполняется' : 'Запуск уже выполняется' };
    busy = true;
    stopRequested = false;
    const abort = new AbortController();
    abortController = abort;
    setImmediate(() => {
      runFlow(abort, { launch: true }).catch((err) => {
        console.error('[game] Необработанная ошибка:', err);
        busy = false;
        action = '';
        const info = describeFailure(err);
        emit({ state: 'error', title: info.title, error: info.message, hint: info.hint, logFile: '' });
      });
    });
    return { ok: true };
  }

  /** Проверить файлы сборки и исправить повреждённые, не запуская игру. */
  function startRepair() {
    if (running) return { ok: false, error: 'Игра запущена — остановите её перед проверкой файлов' };
    if (busy) return { ok: false, error: action === 'install' ? 'Установка уже выполняется' : 'Дождитесь завершения текущего действия' };
    busy = true;
    stopRequested = false;
    const abort = new AbortController();
    abortController = abort;
    setImmediate(() => {
      runFlow(abort, { launch: false }).catch((err) => {
        console.error('[game] Необработанная ошибка:', err);
        busy = false;
        action = '';
        const info = describeFailure(err);
        emit({ state: 'error', title: info.title, error: info.message, hint: info.hint, logFile: '' });
      });
    });
    return { ok: true };
  }

  function cancel() {
    if (!busy || running) return { ok: false };
    if (javaChoice) {
      const choice = javaChoice;
      javaChoice = null;
      choice.done(null);
    }
    if (abortController) abortController.abort();
    return { ok: true };
  }

  function stop() {
    if (!running || !gameChild) return { ok: false };
    stopRequested = true;
    mc.killProcessTree(gameChild.child);
    return { ok: true };
  }

  function status() {
    const settings = getSettings();
    let installed = false;
    let reason = '';
    try {
      const q = mc.quickCheckInstalled(getGameDir() || settings.gameDir, neoforgeVersion());
      installed = Boolean(q.installed);
      reason = q.reason || '';
    } catch (err) {
      reason = err && err.message ? err.message : 'error';
    }
    return {
      installed,
      reason,
      state: running ? 'running' : busy ? 'busy' : 'idle',
      javaMode: settings.javaMode || '',
      javaPath: settings.javaPath || '',
      minecraft: mc.MC_VERSION,
      loader: (config.game && config.game.loader) || 'NeoForge',
      neoforgeVersion: neoforgeVersion()
    };
  }

  return { start, startRepair, cancel, stop, chooseJava, status };
}

module.exports = { createGameLauncher };
