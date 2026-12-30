/* Автообновление — карточка в сайдбаре и панель «О лаунчере» в настройках. */
(function () {
  'use strict';

  const M = (window.MeridianModules = window.MeridianModules || {});
  let A = null;
  let card, title, pct, text, bar, barFill, btn, notesEl;
  let launcherVersion, statusInput, checkBtn;
  let lastState = { status: 'idle' };
  let busy = false;

  function formatSpeed(bps) {
    const v = Number(bps) || 0;
    if (v < 1024 * 1024) return `${Math.max(1, Math.round(v / 1024))} КБ/с`;
    return `${(v / (1024 * 1024)).toFixed(1).replace('.', ',')} МБ/с`;
  }

  function renderNotes(s) {
    if (!notesEl) return;
    const visible = ['available', 'downloading', 'downloaded'].includes(s.status);
    const notes = visible && s.notes ? String(s.notes) : '';
    notesEl.textContent = notes;
    notesEl.hidden = !notes;
  }

  function render(state) {
    const s = state && typeof state === 'object' ? state : { status: 'idle' };
    lastState = s;
    if (!card) return;

    if (launcherVersion) launcherVersion.textContent = s.currentVersion || '';
    renderNotes(s);

    const visible = ['available', 'downloading', 'downloaded', 'error'].includes(s.status);
    card.hidden = !visible;

    if (!visible) {
      if (statusInput) statusInput.value = s.status === 'checking' ? 'Проверка обновлений…' : 'Установлена последняя версия';
      if (checkBtn) checkBtn.disabled = s.status === 'checking' || busy;
      return;
    }

    const version = s.version || '';
    const percent = Math.max(0, Math.min(100, Math.round(Number(s.percent) || 0)));

    if (s.status === 'available') {
      title.textContent = 'Доступно обновление';
      pct.textContent = '';
      pct.hidden = true;
      text.textContent = `Версия ${version}`;
      bar.hidden = true;
      btn.hidden = false;
      btn.textContent = 'Обновить';
      if (statusInput) statusInput.value = `Доступно обновление ${version}`;
      if (checkBtn) checkBtn.disabled = busy;
    } else if (s.status === 'downloading') {
      const speed = Number(s.bytesPerSecond) || 0;
      title.textContent = 'Загрузка обновления…';
      pct.textContent = `${percent}%`;
      pct.hidden = false;
      text.textContent = `Версия ${version}${speed > 0 ? ` · ${formatSpeed(speed)}` : ''}`;
      bar.hidden = false;
      barFill.style.width = `${percent}%`;
      btn.hidden = true;
      if (statusInput) statusInput.value = `Загрузка обновления… ${percent}%`;
      if (checkBtn) checkBtn.disabled = true;
    } else if (s.status === 'downloaded') {
      title.textContent = 'Обновление готово';
      pct.textContent = '100%';
      pct.hidden = false;
      text.textContent = `Версия ${version} установится после перезапуска`;
      bar.hidden = false;
      barFill.style.width = '100%';
      btn.hidden = false;
      btn.textContent = 'Перезапустить';
      if (statusInput) statusInput.value = `Обновление ${version} готово`;
      if (checkBtn) checkBtn.disabled = true;
    } else if (s.status === 'error') {
      const msg = s.failedStage === 'download' ? 'Не удалось скачать обновление' : 'Не удалось проверить обновления';
      title.textContent = 'Не удалось обновить';
      pct.textContent = '';
      pct.hidden = true;
      text.textContent = msg;
      bar.hidden = true;
      btn.hidden = false;
      btn.textContent = 'Повторить';
      if (statusInput) statusInput.value = msg;
      if (checkBtn) checkBtn.disabled = busy;
    }
  }

  async function onUpdateClick() {
    if (!A || !A.api || !A.api.updater || busy) return;
    const s = lastState;
    busy = true;
    btn.disabled = true;
    try {
      let res = null;
      if (s.status === 'available') {
        res = await A.api.updater.download();
      } else if (s.status === 'downloaded') {
        A.api.updater.install();
      } else if (s.status === 'error') {
        res = s.failedStage === 'download'
          ? await A.api.updater.download()
          : await A.api.updater.check();
      }
      if (res) render(res);
    } catch (err) {
      A.toast('Не удалось обновить лаунчер', 'error');
    } finally {
      busy = false;
      btn.disabled = false;
      render(lastState);
    }
  }

  async function onCheckClick() {
    if (!A || !A.api || !A.api.updater || busy) return;
    busy = true;
    if (checkBtn) checkBtn.disabled = true;
    try {
      const res = await A.api.updater.check();
      if (res) render(res);
      if (res && res.status === 'idle') A.toast('У вас последняя версия', 'success', 2000);
      if (res && res.status === 'error') A.toast('Не удалось проверить обновления', 'error');
    } catch (err) {
      A.toast('Не удалось проверить обновления', 'error');
    } finally {
      busy = false;
      render(lastState);
    }
  }

  function init(app) {
    A = app;
    card = document.getElementById('updateCard');
    title = document.getElementById('updateTitle');
    pct = document.getElementById('updatePct');
    text = document.getElementById('updateText');
    notesEl = document.getElementById('updateNotes');
    bar = document.getElementById('updateBar');
    barFill = document.getElementById('updateBarFill');
    btn = document.getElementById('updateBtn');
    launcherVersion = document.getElementById('launcherVersion');
    statusInput = document.getElementById('updateStatusInput');
    checkBtn = document.getElementById('checkUpdatesBtn');

    btn.addEventListener('click', onUpdateClick);
    checkBtn.addEventListener('click', onCheckClick);

    render({ status: 'idle' });

    const upd = A.api && A.api.updater;
    if (!upd) return;

    if (typeof upd.onStatus === 'function') upd.onStatus(render);
    Promise.resolve()
      .then(() => upd.state())
      .then((st) => {
        if (st) render(st);
      })
      .catch(() => {});
  }

  M.updater = {
    init,
    preview: (state) => render(state)
  };
})();
