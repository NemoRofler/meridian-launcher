/* Страница «Моды» — справочный список сборки (без выбора и переключателей).
   Если config/content.json содержит моды, они отображаются карточками;
   при пустом списке показывается заглушка «Модов пока нет». */
(function () {
  const M = (window.MeridianModules = window.MeridianModules || {});
  let A = null;
  let grid, sub, emptyEl;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function plural(n, one, few, many) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
  }

  function cardHtml(mod, index) {
    return `
      <article class="mod-card" data-mod-card="${esc(mod.id)}" style="animation-delay:${Math.min(index * 22, 180)}ms">
        <div class="mod-icon" style="--c1:${esc(mod.c1)};--c2:${esc(mod.c2)}">${icon(mod.icon)}</div>
        <div class="mod-info">
          <div class="mod-top">
            <h3 title="${esc(mod.name)}">${esc(mod.name)}</h3>
            <span class="mod-ver">v${esc(mod.version)}</span>
          </div>
          <p>${esc(mod.desc)}</p>
          <span class="mod-cat">${esc(mod.category)}</span>
        </div>
      </article>`;
  }

  function render() {
    const mods = A.state.mods || [];
    const isEmpty = mods.length === 0;
    if (sub) {
      sub.textContent = isEmpty
        ? 'Список модов сборки'
        : `${mods.length} ${plural(mods.length, 'мод', 'мода', 'модов')} в сборке`;
    }
    grid.innerHTML = isEmpty ? '' : mods.map(cardHtml).join('');
    grid.style.display = isEmpty ? 'none' : '';
    emptyEl.hidden = !isEmpty;
  }

  function init(app) {
    A = app;
    grid = document.getElementById('modsGrid');
    sub = document.getElementById('modsSub');
    emptyEl = document.getElementById('modsEmpty');

    document.getElementById('modsFolderBtn').addEventListener('click', async () => {
      try {
        const res = await A.api.mods.openFolder();
        if (res && res.ok) A.toast('Папка модов открыта', 'info', 1800);
        else A.toast((res && res.error) || 'Не удалось открыть папку модов', 'error');
      } catch (err) {
        A.toast('Не удалось открыть папку модов', 'error');
      }
    });

    render();
  }

  M.mods = {
    init,
    onShow: render
  };
})();
