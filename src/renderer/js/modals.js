/* Модальное окно профиля: игровой ник и загрузка своего скина */
(function () {
  const M = (window.MeridianModules = window.MeridianModules || {});
  let A = null;

  let profileDialog;
  let javaDialog;
  let errorDialog;
  let profileDraft = { nickname: '', skinFile: '', skinName: '', skinDataUrl: '' };

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function hydrateIcons(root) {
    root.querySelectorAll('[data-icon]').forEach((node) => {
      node.innerHTML = window.icon(node.dataset.icon);
    });
  }

  function bindDialogBasics(dialog) {
    // Закрытие по клику на затемнённый фон.
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
  }

  /* ---------------------------- Профиль ---------------------------- */

  /**
   * Рисует переднюю сторону скина (голова, тело, руки, ноги) на canvas.
   * Поддерживает форматы 64×64, 64×32 и HD-версии 128×128 / 128×64.
   */
  function drawSkinFront(canvas, dataUrl) {
    return new Promise((resolve, reject) => {
      if (!dataUrl) return resolve(false);
      const img = new Image();
      img.onload = () => {
        try {
          const ctx = canvas.getContext('2d');
          const s = img.naturalWidth / 64; // 1 для 64×64, 2 для 128×128
          const u = canvas.width / 16; // ширина персонажа — 16 пикселей скина
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.imageSmoothingEnabled = false;

          const part = (sx, sy, sw, sh, dx, dy) => {
            ctx.drawImage(img, sx * s, sy * s, sw * s, sh * s, dx * u, dy * u, sw * u, sh * u);
          };
          const legacy = img.naturalHeight * 2 === img.naturalWidth; // старый формат 64×32 / 128×64

          // Голова и второй слой (волосы / головной убор)
          part(8, 8, 8, 8, 4, 0);
          part(40, 8, 8, 8, 4, 0);
          // Тело и его второй слой
          part(20, 20, 8, 12, 4, 8);
          part(20, 36, 8, 12, 4, 8);
          // Правая рука (слева на экране) и слой
          part(44, 20, 4, 12, 0, 8);
          part(44, 36, 4, 12, 0, 8);
          // Правая нога и слой
          part(4, 20, 4, 12, 4, 20);
          if (!legacy) part(4, 36, 4, 12, 4, 20);

          if (!legacy) {
            // Левая рука и левая нога со слоями (формат 64×64)
            part(36, 52, 4, 12, 12, 8);
            part(52, 52, 4, 12, 12, 8);
            part(20, 52, 4, 12, 8, 20);
            part(4, 52, 4, 12, 8, 20);
          } else {
            // Старый формат 64×32: левые конечности зеркалятся с правых
            ctx.save();
            ctx.translate(16 * u, 8 * u);
            ctx.scale(-1, 1);
            ctx.drawImage(img, 44 * s, 20 * s, 4 * s, 12 * s, 0, 0, 4 * u, 12 * u);
            ctx.restore();
            ctx.save();
            ctx.translate(12 * u, 20 * u);
            ctx.scale(-1, 1);
            ctx.drawImage(img, 4 * s, 20 * s, 4 * s, 12 * s, 0, 0, 4 * u, 12 * u);
            ctx.restore();
          }
          resolve(true);
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error('image'));
      img.src = dataUrl;
    });
  }

  function openProfile() {
    const profile = A.state.profile || {};
    profileDraft = {
      nickname: profile.nickname || '',
      skinFile: profile.skinFile || '',
      skinName: profile.skinName || '',
      skinDataUrl: profile.skinDataUrl || ''
    };

    profileDialog.innerHTML = `
      <div class="modal-card">
        <div class="modal-head">
          <div>
            <h2>Профиль</h2>
            <p>Ник и свой скин, с которыми вы играете на сервере</p>
          </div>
          <button class="modal-close" type="button" data-modal-close aria-label="Закрыть">${window.icon('x')}</button>
        </div>

        <div class="profile-top">
          <div class="profile-top-info">
            <strong id="profilePreviewName">${esc(profileDraft.nickname)}</strong>
            <span id="profilePreviewSkin">Скин не выбран</span>
          </div>
        </div>

        <label class="field-label" for="profileNickname">Игровой ник</label>
        <input class="text-input" id="profileNickname" type="text" maxlength="16" autocomplete="off" spellcheck="false" value="${esc(profileDraft.nickname)}" placeholder="Например, NemoRofler">
        <div class="field-error" id="profileError" role="alert"></div>

        <span class="field-label" style="margin-top:16px">Скин персонажа</span>
        <div class="skin-upload" id="skinUpload">
          <div class="skin-preview">
            <canvas id="skinCanvas" width="64" height="128" hidden></canvas>
            <span class="skin-preview-empty ic" id="skinPreviewEmpty" data-icon="user"></span>
          </div>
          <div class="skin-upload-info">
            <strong id="skinFileName">Скин не выбран</strong>
            <p>Загрузите свой скин в PNG: 64×64 или 64×32 (подойдёт и HD 128×128). Лаунчер запомнит его и передаст персонажу при запуске игры.</p>
            <div class="skin-upload-actions">
              <button class="btn primary" type="button" id="chooseSkinBtn"><span class="ic" data-icon="upload"></span><span id="chooseSkinLabel">Загрузить скин</span></button>
              <button class="btn ghost" type="button" id="clearSkinBtn" hidden><span class="ic" data-icon="trash"></span><span>Убрать</span></button>
            </div>
          </div>
        </div>
        <div class="field-error" id="skinError" role="alert"></div>

        <div class="modal-actions">
          <button class="btn ghost" type="button" data-modal-close>Отмена</button>
          <button class="btn primary" type="button" id="saveProfileBtn">${window.icon('check')}<span>Сохранить</span></button>
        </div>
      </div>`;

    hydrateIcons(profileDialog);
    profileDialog.querySelectorAll('[data-modal-close]').forEach((b) => b.addEventListener('click', () => profileDialog.close()));

    const nameInput = profileDialog.querySelector('#profileNickname');
    const errorEl = profileDialog.querySelector('#profileError');
    const skinErrorEl = profileDialog.querySelector('#skinError');
    const previewName = profileDialog.querySelector('#profilePreviewName');
    const previewSkin = profileDialog.querySelector('#profilePreviewSkin');
    const uploadBox = profileDialog.querySelector('#skinUpload');
    const canvas = profileDialog.querySelector('#skinCanvas');
    const emptyEl = profileDialog.querySelector('#skinPreviewEmpty');
    const fileNameEl = profileDialog.querySelector('#skinFileName');
    const chooseBtn = profileDialog.querySelector('#chooseSkinBtn');
    const chooseLabel = profileDialog.querySelector('#chooseSkinLabel');
    const clearBtn = profileDialog.querySelector('#clearSkinBtn');
    const saveBtn = profileDialog.querySelector('#saveProfileBtn');

    const validate = () => {
      const value = nameInput.value.trim();
      if (!value) return 'Введите игровой ник';
      if (!/^[A-Za-z0-9_]{3,16}$/.test(value)) return '3–16 символов: латиница, цифры и нижнее подчёркивание';
      return '';
    };

    const renderSkinBlock = async () => {
      const has = Boolean(profileDraft.skinDataUrl);
      const label = profileDraft.skinName || 'Мой скин';
      uploadBox.classList.toggle('has-skin', has);
      canvas.hidden = !has;
      emptyEl.hidden = has;
      fileNameEl.textContent = has ? label : 'Скин не выбран';
      previewSkin.textContent = has ? `Скин: ${label}` : 'Скин не выбран';
      chooseLabel.textContent = has ? 'Заменить скин' : 'Загрузить скин';
      clearBtn.hidden = !has;
      if (has) {
        try {
          await drawSkinFront(canvas, profileDraft.skinDataUrl);
        } catch (_) {
          canvas.hidden = true;
          emptyEl.hidden = false;
        }
      } else {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    };

    nameInput.addEventListener('input', () => {
      const value = nameInput.value.trim();
      previewName.textContent = value || 'Без имени';
      errorEl.textContent = '';
      nameInput.classList.remove('is-invalid');
    });
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveBtn.click();
      }
    });

    chooseBtn.addEventListener('click', async () => {
      skinErrorEl.textContent = '';
      chooseBtn.disabled = true;
      try {
        const res = await A.api.profile.chooseSkin();
        if (!res || res.canceled) return;
        if (!res.ok) {
          skinErrorEl.textContent = (res && res.error) || 'Не удалось загрузить скин';
          return;
        }
        profileDraft.skinFile = res.profile.skinFile;
        profileDraft.skinName = res.profile.skinName;
        profileDraft.skinDataUrl = res.profile.skinDataUrl;
        if (A.state.profile) A.state.profile = { ...A.state.profile, ...res.profile };
        await renderSkinBlock();
      } catch (_) {
        skinErrorEl.textContent = 'Не удалось открыть диалог выбора файла';
      } finally {
        chooseBtn.disabled = false;
      }
    });

    clearBtn.addEventListener('click', async () => {
      skinErrorEl.textContent = '';
      try {
        const res = await A.api.profile.clearSkin();
        if (res && res.ok) {
          profileDraft.skinFile = '';
          profileDraft.skinName = '';
          profileDraft.skinDataUrl = '';
          if (A.state.profile) A.state.profile = { ...A.state.profile, ...res.profile };
        }
      } catch (_) { /* ignore */ }
      await renderSkinBlock();
    });

    saveBtn.addEventListener('click', async () => {
      const error = validate();
      if (error) {
        errorEl.textContent = error;
        nameInput.classList.add('is-invalid');
        nameInput.focus();
        return;
      }
      const next = { nickname: nameInput.value.trim() };
      saveBtn.disabled = true;
      try {
        const saved = await A.api.profile.save(next);
        if (!saved || !saved.nickname) throw new Error('Некорректный ответ');
        A.state.profile = saved;
        A.onProfileChanged();
        profileDialog.close();
        A.toast('Профиль сохранён', 'success', 2200);
      } catch (err) {
        saveBtn.disabled = false;
        errorEl.textContent = 'Не удалось сохранить профиль. Попробуйте ещё раз.';
      }
    });

    profileDialog.showModal();
    renderSkinBlock();
    nameInput.focus();
    nameInput.select();
  }

  /* --------------------------- Выбор Java --------------------------- */

  /**
   * Предлагает два варианта, когда при установке найдена Java 21 x64:
   * использовать установленную или скачать отдельную копию в папку лаунчера.
   */
  function openJavaChoice(info) {
    if (!javaDialog) return;
    const path = (info && info.path) || '';
    const version = (info && info.version) || '21';
    javaDialog.innerHTML = `
      <div class="modal-card modal-card-sm">
        <div class="modal-head">
          <div>
            <h2>Java 21 найдена</h2>
            <p>Для Minecraft 1.21.1 нужна Java 21 x64. Можно использовать уже установленную Java или скачать отдельную копию в папку лаунчера.</p>
          </div>
        </div>
        <div class="java-options">
          <button class="java-option" type="button" id="javaUseSystemBtn">
            <span class="java-option-ic ic" data-icon="coffee"></span>
            <span class="java-option-text">
              <strong>Использовать установленную Java</strong>
              <span>Java ${esc(version)} · 64-bit · дополнительная копия не скачивается</span>
              <code title="${esc(path)}">${esc(path)}</code>
            </span>
            <span class="java-option-go ic" data-icon="chevronRight"></span>
          </button>
          <button class="java-option" type="button" id="javaUseBundledBtn">
            <span class="java-option-ic ic" data-icon="download"></span>
            <span class="java-option-text">
              <strong>Скачать Java 21 в папку лаунчера</strong>
              <span>Adoptium Temurin JRE 21 x64 · около 45 МБ · не изменяет систему</span>
            </span>
            <span class="java-option-go ic" data-icon="chevronRight"></span>
          </button>
        </div>
        <div class="modal-actions">
          <button class="btn ghost" type="button" id="javaCancelBtn"><span>Отменить установку</span></button>
        </div>
      </div>`;
    hydrateIcons(javaDialog);

    const buttons = [...javaDialog.querySelectorAll('.java-option')];
    const cancelBtn = javaDialog.querySelector('#javaCancelBtn');
    const choose = async (mode) => {
      buttons.forEach((b) => { b.disabled = true; });
      if (cancelBtn) cancelBtn.disabled = true;
      try { await A.api.launch.chooseJava(mode); } catch (_) { /* основной процесс сам сообщит об ошибке */ }
      if (javaDialog.open) javaDialog.close();
    };
    javaDialog.querySelector('#javaUseSystemBtn').addEventListener('click', () => choose('system'));
    javaDialog.querySelector('#javaUseBundledBtn').addEventListener('click', () => choose('bundled'));
    cancelBtn.addEventListener('click', async () => {
      try { await A.api.launch.cancel(); } catch (_) { /* ignore */ }
      if (javaDialog.open) javaDialog.close();
    });
    if (!javaDialog.open) javaDialog.showModal();
  }

  function closeJavaChoice() {
    if (javaDialog && javaDialog.open) javaDialog.close();
  }

  /* ----------------------- Окно причины сбоя ----------------------- */

  /**
   * Показывает понятную причину сбоя запуска: заголовок, сообщение, подсказку
   * и кнопки «Повторить», «Открыть лог», «Папка логов», «Собрать логи».
   * data.onRetry — функция повторного запуска/проверки (необязательно).
   */
  function openError(info) {
    if (!errorDialog) return;
    const data = info && typeof info === 'object' ? info : { message: String(info || '') };
    const title = data.title || 'Не удалось выполнить запуск';
    const message = data.error || data.message || 'Неизвестная ошибка';
    const hint = data.hint || '';
    const canRetry = typeof data.onRetry === 'function';
    const retryLabel = data.retryLabel || 'Повторить';
    errorDialog.innerHTML = `
      <div class="modal-card modal-card-sm">
        <div class="modal-head">
          <div>
            <h2>${esc(title)}</h2>
            <p>Лаунчер не смог завершить действие</p>
          </div>
          <button class="modal-close" type="button" data-modal-close aria-label="Закрыть">${window.icon('x')}</button>
        </div>
        <div class="error-box">
          <span class="error-box-ic ic">${window.icon('alert')}</span>
          <div class="error-box-text">
            <strong>Что случилось</strong>
            <p>${esc(message)}</p>
          </div>
        </div>
        ${hint ? `<div class="error-hint"><strong>Что делать</strong><p>${esc(hint)}</p></div>` : ''}
        <div class="modal-actions error-actions">
          <button class="btn ghost" type="button" id="errorOpenLogBtn">${window.icon('info')}<span>Открыть лог</span></button>
          <button class="btn ghost" type="button" id="errorOpenLogsFolderBtn">${window.icon('folder')}<span>Папка логов</span></button>
          <button class="btn ghost" type="button" id="errorSaveLogsBtn">${window.icon('download')}<span>Собрать логи</span></button>
          ${canRetry ? `<button class="btn primary" type="button" id="errorRetryBtn">${window.icon('refresh')}<span>${esc(retryLabel)}</span></button>` : ''}
          <button class="btn ${canRetry ? 'ghost' : 'primary'}" type="button" id="errorCloseBtn">${window.icon('check')}<span>Понятно</span></button>
        </div>
      </div>`;

    errorDialog.querySelectorAll('[data-modal-close]').forEach((b) => b.addEventListener('click', () => errorDialog.close()));
    const closeBtn = errorDialog.querySelector('#errorCloseBtn');
    if (closeBtn) closeBtn.addEventListener('click', () => errorDialog.close());
    const retryBtn = errorDialog.querySelector('#errorRetryBtn');
    if (retryBtn) retryBtn.addEventListener('click', () => {
      const action = data.onRetry;
      errorDialog.close();
      try { action(); } catch (_) { /* ошибку покажет сам запуск */ }
    });
    const saveLogsBtn = errorDialog.querySelector('#errorSaveLogsBtn');
    if (saveLogsBtn) saveLogsBtn.addEventListener('click', async () => {
      saveLogsBtn.disabled = true;
      try {
        const res = await A.api.logs.export();
        if (!res || res.canceled) return;
        if (!res.ok) A.toast((res && res.error) || 'Не удалось сохранить архив логов', 'error', 4200);
        else A.toast(`Логи сохранены: ${res.path}`, 'success', 5200);
      } catch (_) {
        A.toast('Не удалось сохранить архив логов', 'error', 3600);
      } finally {
        saveLogsBtn.disabled = false;
      }
    });
    const logBtn = errorDialog.querySelector('#errorOpenLogBtn');
    if (logBtn) logBtn.addEventListener('click', async () => {
      try {
        const res = await A.api.logs.open('latest');
        if (!res || !res.ok) A.toast((res && res.error) || 'Файл лога ещё не создан', 'error', 3000);
      } catch (_) {
        A.toast('Не удалось открыть лог', 'error');
      }
    });
    const folderBtn = errorDialog.querySelector('#errorOpenLogsFolderBtn');
    if (folderBtn) folderBtn.addEventListener('click', async () => {
      try {
        const res = await A.api.logs.openFolder();
        if (!res || !res.ok) A.toast((res && res.error) || 'Не удалось открыть папку логов', 'error', 3000);
      } catch (_) {
        A.toast('Не удалось открыть папку логов', 'error');
      }
    });
    if (!errorDialog.open) errorDialog.showModal();
  }

  function init(app) {
    A = app;
    profileDialog = document.getElementById('profileDialog');
    javaDialog = document.getElementById('javaDialog');
    errorDialog = document.getElementById('errorDialog');
    bindDialogBasics(profileDialog);
    bindDialogBasics(errorDialog);
    if (javaDialog) {
      // Esc во время выбора Java отменяет установку, а не оставляет её висеть.
      javaDialog.addEventListener('cancel', async (e) => {
        e.preventDefault();
        try { await A.api.launch.cancel(); } catch (_) { /* ignore */ }
        if (javaDialog.open) javaDialog.close();
      });
    }
  }

  function closeAll() {
    if (profileDialog && profileDialog.open) profileDialog.close();
    if (javaDialog && javaDialog.open) javaDialog.close();
    if (errorDialog && errorDialog.open) errorDialog.close();
  }

  M.modals = { init, openProfile, openJavaChoice, closeJavaChoice, openError, closeAll };
})();
