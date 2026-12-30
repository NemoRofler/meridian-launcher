/* Страница «Настройки»: черновик настроек, сохранение, Java, папка игры */
(function () {
  const M = (window.MeridianModules = window.MeridianModules || {});
  let A = null;
  let draft = null;
  let dirty = false;
  let detectedJava = null;
  let saveTimer = null;

  let els = {};

  const TOGGLE_KEYS = ['closeOnLaunch', 'fullscreen', 'showConsole', 'autoVerify'];

  function pickSettings(src) {
    return {
      memory: Number(src.memory) || 4,
      javaPath: src.javaPath || '',
      gameDir: src.gameDir || '',
      closeOnLaunch: Boolean(src.closeOnLaunch),
      fullscreen: Boolean(src.fullscreen),
      showConsole: Boolean(src.showConsole),
      autoVerify: Boolean(src.autoVerify)
    };
  }

  function isDirty() {
    if (!draft) return false;
    const saved = pickSettings(A.state.settings);
    return JSON.stringify(draft) !== JSON.stringify(saved);
  }

  function syncDirty() {
    dirty = isDirty();
    els.dirtyBadge.hidden = !dirty;
    els.saveBtn.disabled = !dirty;
  }

  function updateMemoryUI() {
    const value = draft.memory;
    els.memoryRange.value = String(value);
    const min = Number(els.memoryRange.min);
    const max = Number(els.memoryRange.max);
    const pct = ((value - min) / (max - min)) * 100;
    els.memoryRange.style.setProperty('--fill', `${pct}%`);
    els.memoryValue.textContent = `${value} ГБ`;
    let hint = '';
    if (value <= 3) hint = 'Для стабильной работы Minecraft этого может не хватить — рекомендуем хотя бы 4 ГБ.';
    else if (value <= 6) hint = 'Рекомендуем 4–6 ГБ для стабильной игры и шейдеров.';
    else if (value <= 10) hint = 'С запасом для шейдеров и дальности прорисовки. Следите, чтобы память оставалась системе.';
    else hint = 'Много памяти для Minecraft. Убедитесь, что у компьютера достаточно свободной ОЗУ.';
    els.memoryHint.textContent = hint;
  }

  function updateJavaUI(java) {
    const manual = draft.javaPath.trim();
    els.javaPathInput.placeholder = (java && java.found && java.path) ? java.path : 'Путь к java.exe';
    if (manual && (!java || !java.found || manual !== java.path)) {
      els.javaStatus.textContent = 'Указан вручную';
      els.javaStatus.classList.add('missing');
      els.javaHint.textContent = 'Путь к java.exe указан вручную. При сохранении он будет использован для запуска (нужна Java 21 x64).';
      els.javaHint.title = manual;
    } else if (java && java.found) {
      els.javaStatus.textContent = `Java ${java.version}`;
      els.javaStatus.classList.remove('missing');
      els.javaHint.textContent = `Найдена Java ${java.version} (${java.arch || 'x64'}): ${java.path}`;
      els.javaHint.title = java.path;
    } else if (java && java.reason && (java.path || java.version)) {
      els.javaStatus.textContent = 'Не подходит';
      els.javaStatus.classList.add('missing');
      els.javaHint.textContent = `${java.reason}. Нужна Java 21 x64: лаунчер предложит установить её при первом запуске или можно указать путь вручную.`;
      els.javaHint.title = java.path || '';
    } else {
      els.javaStatus.textContent = 'Не найдена';
      els.javaStatus.classList.add('missing');
      els.javaHint.textContent = 'Java 21 не найдена автоматически. При первом запуске лаунчер скачает Java 21 x64 в свою папку, либо укажите путь к java.exe вручную.';
      els.javaHint.title = '';
    }
  }

  function syncUI() {
    els.memoryRange.value = String(draft.memory);
    updateMemoryUI();
    els.javaPathInput.value = draft.javaPath;
    updateJavaUI(detectedJava);
    els.gameDirInput.value = draft.gameDir;
    TOGGLE_KEYS.forEach((key) => {
      const sw = els.toggles[key];
      if (sw) sw.setAttribute('aria-checked', String(Boolean(draft[key])));
    });
    syncDirty();
  }

  function resetSaveLabel() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    els.saveLabel.textContent = 'Сохранить';
  }

  async function save() {
    if (!draft) return;
    els.saveBtn.disabled = true;
    els.saveLabel.textContent = 'Сохранение…';
    try {
      const saved = await A.api.settings.save({ ...draft });
      if (!saved || typeof saved !== 'object') throw new Error('Некорректный ответ');
      A.state.settings = saved;
      draft = pickSettings(saved);
      syncUI();
      A.onSettingsChanged();
      A.toast('Настройки сохранены', 'success', 2400);
      els.saveLabel.textContent = 'Сохранено';
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(resetSaveLabel, 1600);
    } catch (err) {
      syncDirty();
      resetSaveLabel();
      A.toast('Не удалось сохранить настройки', 'error');
    }
  }

  function init(app) {
    A = app;
    els = {
      memoryRange: document.getElementById('memoryRange'),
      memoryValue: document.getElementById('memoryValue'),
      memoryHint: document.getElementById('memoryHint'),
      javaPathInput: document.getElementById('javaPathInput'),
      javaStatus: document.getElementById('javaStatus'),
      javaHint: document.getElementById('javaHint'),
      detectJavaBtn: document.getElementById('detectJavaBtn'),
      gameDirInput: document.getElementById('gameDirInput'),
      changeDirBtn: document.getElementById('changeDirBtn'),
      openDirBtn: document.getElementById('openDirBtn'),
      saveBtn: document.getElementById('saveSettingsBtn'),
      saveLabel: document.getElementById('saveSettingsLabel'),
      resetBtn: document.getElementById('resetSettingsBtn'),
      dirtyBadge: document.getElementById('dirtyBadge'),
      toggles: {}
    };
    detectedJava = A.state.java || null;
    draft = pickSettings(A.state.settings);

    TOGGLE_KEYS.forEach((key) => {
      const sw = document.querySelector(`.switch[data-setting="${key}"]`);
      els.toggles[key] = sw;
      if (!sw) return;
      sw.addEventListener('click', () => {
        draft[key] = !draft[key];
        sw.setAttribute('aria-checked', String(draft[key]));
        syncDirty();
      });
    });

    els.memoryRange.addEventListener('input', () => {
      draft.memory = Number(els.memoryRange.value) || 4;
      updateMemoryUI();
      syncDirty();
    });

    els.javaPathInput.addEventListener('input', () => {
      draft.javaPath = els.javaPathInput.value;
      updateJavaUI(detectedJava);
      syncDirty();
    });

    els.detectJavaBtn.addEventListener('click', async () => {
      els.detectJavaBtn.disabled = true;
      els.javaStatus.textContent = 'Поиск…';
      els.javaStatus.classList.remove('missing');
      try {
        const res = await A.api.java.detect();
        detectedJava = res;
        A.state.java = res;
        if (res && res.found) {
          draft.javaPath = res.path;
          els.javaPathInput.value = res.path;
          updateJavaUI(res);
          A.toast(`Найдена Java ${res.version} (${res.arch || 'x64'})`, 'success', 2400);
        } else {
          updateJavaUI(res);
          A.toast((res && res.reason ? res.reason : 'Java 21 не найдена') + '. Установите Java 21 x64 или укажите путь вручную', 'error', 4200);
        }
        syncDirty();
      } catch (err) {
        updateJavaUI(detectedJava);
        A.toast('Не удалось выполнить поиск Java', 'error');
      } finally {
        els.detectJavaBtn.disabled = false;
      }
    });

    els.changeDirBtn.addEventListener('click', async () => {
      try {
        const res = await A.api.dialog.chooseDirectory(draft.gameDir);
        if (!res || res.canceled || !res.path) return;
        draft.gameDir = res.path;
        els.gameDirInput.value = res.path;
        syncDirty();
      } catch (err) {
        A.toast('Не удалось выбрать папку', 'error');
      }
    });

    els.openDirBtn.addEventListener('click', async () => {
      try {
        const res = await A.api.shell.openGameDir(draft.gameDir || A.state.settings.gameDir);
        if (res && res.ok) A.toast('Папка игры открыта', 'info', 1800);
        else A.toast((res && res.error) || 'Не удалось открыть папку игры', 'error');
      } catch (err) {
        A.toast('Не удалось открыть папку игры', 'error');
      }
    });

    els.resetBtn.addEventListener('click', () => {
      const defaults = A.state.defaults || {};
      draft = {
        memory: 4,
        javaPath: '',
        gameDir: draft.gameDir,
        closeOnLaunch: defaults.closeOnLaunch !== undefined ? Boolean(defaults.closeOnLaunch) : true,
        fullscreen: defaults.fullscreen !== undefined ? Boolean(defaults.fullscreen) : true,
        showConsole: Boolean(defaults.showConsole),
        autoVerify: defaults.autoVerify !== undefined ? Boolean(defaults.autoVerify) : true
      };
      syncUI();
      A.toast('Значения сброшены. Нажмите «Сохранить», чтобы применить', 'info', 2600);
    });

    els.saveBtn.addEventListener('click', save);

    // «Проверить и исправить файлы» — запускает проверку без игры, прогресс на главной.
    const repairBtn = document.getElementById('verifyRepairBtn');
    if (repairBtn) {
      repairBtn.addEventListener('click', async () => {
        if (!A.startRepairFlow) return;
        repairBtn.disabled = true;
        try { await A.startRepairFlow(); } finally { repairBtn.disabled = false; }
      });
    }

    const logBtn = document.getElementById('openGameLogBtn');
    if (logBtn) {
      logBtn.addEventListener('click', async () => {
        try {
          const res = await A.api.logs.open('latest');
          if (!res || !res.ok) A.toast((res && res.error) || 'Файл лога ещё не создан', 'error', 3000);
        } catch (_) {
          A.toast('Не удалось открыть лог', 'error');
        }
      });
    }

    const exportBtn = document.getElementById('exportLogsBtn');
    if (exportBtn) {
      exportBtn.addEventListener('click', async () => {
        exportBtn.disabled = true;
        try {
          const res = await A.api.logs.export();
          if (!res || res.canceled) return;
          if (!res.ok) {
            A.toast((res && res.error) || 'Не удалось сохранить архив логов', 'error', 4200);
            return;
          }
          A.toast(`Логи сохранены: ${res.path}`, 'success', 5200);
        } catch (_) {
          A.toast('Не удалось сохранить архив логов', 'error', 3600);
        } finally {
          exportBtn.disabled = false;
        }
      });
    }

    syncUI();
  }

  function onShow() {
    if (!draft) return;
    syncUI();
  }

  /** Основной процесс изменил настройки (например, сохранил путь к установленной Java). */
  function onSavedExternally(settings) {
    if (!settings) return;
    if (!dirty) {
      draft = pickSettings(settings);
      syncUI();
    }
    // Перепроверяем Java, чтобы статус и подсказка были актуальными.
    A.api.java.detect().then((res) => {
      detectedJava = res;
      A.state.java = res;
      if (!dirty) {
        draft = pickSettings(A.state.settings);
        syncUI();
      }
    }).catch(() => {});
  }

  M.settings = { init, onShow, onSavedExternally };
})();
