# Автообновление Meridian Launcher — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Установленный лаунчер сам проверяет GitHub Releases при запуске, показывает карточку обновления, скачивает новую версию и после «Перезапустить» тихо устанавливает её.

**Architecture:** `electron-updater` 6.x + `build.publish` на GitHub Releases (`NemoRofler/meridian-launcher`). Новый модуль `src/main/updater.js` с внедряемыми зависимостями (тестируется `node --test` без Electron) транслирует события `autoUpdater` в IPC `updater:status`; preload отдаёт `meridian.updater`; рендерер рисует карточку в сайдбаре и панель «О лаунчере» в настройках. Релиз = git-тег `vX.Y.Z` + три файла из `dist/` в опубликованном GitHub Release.

**Tech Stack:** Electron 45, electron-builder 26, electron-updater ^6, Node 26 (`node --test`, `node:assert/strict`), ванильный JS/CSS в рендерере.

**Spec:** `docs/superpowers/specs/2026-12-30-auto-update-design.md`

## Global Constraints

- Платформа: только Windows x64, NSIS one-click, per-user (`perMachine: false`).
- `electron-updater` ставится в `dependencies` (не `devDependencies`), версия `^6`.
- `build.publish`: ровно `[{ "provider": "github", "owner": "NemoRofler", "repo": "meridian-launcher" }]`.
- Версия первого релиза с апдейтером: `1.4.1` (в `package.json` и в `config/server.json` → `game.build`); тестовый релиз — `1.4.2`.
- GitHub Release обязан быть **опубликован** (не draft, не prerelease), тег `vX.Y.Z`, ассеты с точными именами: `Meridian-Launcher-win.exe`, `latest.yml`, `Meridian-Launcher-win.exe.blockmap`.
- `autoUpdater.autoDownload = false`, `autoUpdater.autoInstallOnAppQuit = true`.
- «Перезапустить» вызывает `autoUpdater.quitAndInstall(true, true)`.
- В dev-режиме (`!app.isPackaged`) модуль обновлений не делает сетевых вызовов.
- Тексты интерфейса — русские, как в остальном лаунчере.
- На Windows в этом окружении npm запускать как `npm.cmd` (PowerShell блокирует `npm.ps1`).
- После каждого шага-проверки фиксировать результат; коммит — только после зелёной проверки.

## Review Focus

1. **Нет сети / GitHub недоступен при старте** — лаунчер стартует как обычно, карточка обновления не появляется, ошибка только в лог. Тест: Task 2, «ошибка тихой автопроверки не показывается».
2. **Повторные клики «Обновить» / «Проверить» во время проверки или загрузки** — никаких повторных `checkForUpdates`/`downloadUpdate` и двойного запуска установщика. Тесты: Task 2, «download только из available», «check во время загрузки игнорируется», «install только для downloaded».
3. **Окно закрыто/уничтожено во время события обновления** — broadcast не бросает исключение. Тест: Task 2, «уничтоженное окно не ломает обновление состояния».
4. **Ошибка скачивания (диск, обрыв)** — состояние `error` с `failedStage: 'download'`, кнопка «Повторить» реально перезапускает загрузку. Тест: Task 2, «ошибка загрузки → повторный download() работает».
5. **Перезапуск после тихой установки** — старый процесс закрывается, установщик (`${isUpdated}` в `build/installer.nsh`) обновляет файлы, новая версия стартует сама и видит прежние настройки. Проверка: Task 5 (реальный прогон 1.4.1 → 1.4.2).

---

## File Structure

- Modify: `package.json`, `package-lock.json` (через `npm install`), `.gitignore`, `config/server.json`
- Create: `src/main/updater.js` — логика проверки/загрузки/установки, DI, без `require('electron')`
- Create: `tests/updater.test.js` — юнит-тесты модуля на `node:test`
- Modify: `src/main/main.js` — создание updater, IPC-обработчики `updater:*`
- Modify: `src/preload/preload.js` — `meridian.updater`
- Modify: `src/renderer/index.html` — карточка `#updateCard`, панель «О лаунчере», подключение `js/updater.js`
- Create: `src/renderer/js/updater.js` — модуль `MeridianModules.updater` (рендер карточки/панели, действия)
- Modify: `src/renderer/js/app.js` — `'updater'` в списке init-модулей, тестовые виды `update*` в `__meridianTest`
- Modify: `src/renderer/css/components.css` — стили `.update-*`

---

### Task 1: Git-репозиторий, зависимость, publish-конфиг, версия 1.4.1

**Files:**
- Modify: `package.json`, `package-lock.json`, `.gitignore`, `config/server.json`

**Interfaces:**
- Consumes: ничего.
- Produces: `package.json` с `version: "1.4.1"`, `scripts.test = "node --test tests/updater.test.js"`, `dependencies.electron-updater`, `build.publish`; git-репозиторий с remote `origin`.

- [ ] **Step 1: Инициализировать git и настроить remote**

Run (в `C:\Users\Admin\Desktop\MeridianLauncher1`):
```powershell
git init -b main
git config user.name "NemoRofler"
git config user.email "NemoRofler@users.noreply.github.com"
git remote add origin https://github.com/NemoRofler/meridian-launcher.git
```
Expected: `Initialized empty Git repository`, remote добавлен (`git remote -v` показывает origin с обоими URL).

- [ ] **Step 2: Дополнить `.gitignore` и сделать базовый коммит**

В `.gitignore` добавить строку `/Meridian-Launcher-win.exe` (корневая копия установщика — артефакт сборки). Затем:
```powershell
git add -A
git status --short
```
Expected: в списке нет `node_modules/`, `dist/`, `Meridian-Launcher-win.exe`, `*.rar`; есть `package.json`, `package-lock.json`, `src/`, `build/`, `config/`, `scripts/`, `README.md`, `docs/superpowers/specs/2026-12-30-auto-update-design.md`, `docs/superpowers/plans/2026-12-30-auto-update.md`.
```powershell
git commit -m "chore: исходники Meridian Launcher 1.4.0"
```

- [ ] **Step 3: Установить electron-updater в dependencies**

Run:
```powershell
npm.cmd install electron-updater@^6 --save
node -e "console.log(require('electron-updater/package.json').version)"
```
Expected: версия `6.x.x`, в `package.json` появился блок `"dependencies": { "electron-updater": "^6.x.x" }`.

- [ ] **Step 4: Обновить `package.json` и `config/server.json`**

В `package.json`:
- `"version": "1.4.1"`;
- в `"scripts"` добавить `"test": "node --test tests/updater.test.js"`;
- в `"build"` добавить (на одном уровне с `"appId"`, `"win"` и т.д.):
```json
"publish": [
  {
    "provider": "github",
    "owner": "NemoRofler",
    "repo": "meridian-launcher"
  }
],
```
В `config/server.json` поле `game.build` → `"1.4.1"`.

- [ ] **Step 5: Проверить конфиг**

Run:
```powershell
node -e "const p=require('./package.json'); console.log(p.version, JSON.stringify(p.build.publish), p.scripts.test, p.dependencies['electron-updater'])"
node -e "console.log(require('./config/server.json').game.build)"
```
Expected: `1.4.1 [{"provider":"github","owner":"NemoRofler","repo":"meridian-launcher"}] node --test tests/updater.test.js ^6...` и `1.4.1`.

- [ ] **Step 6: Коммит**

```powershell
git add package.json package-lock.json .gitignore config/server.json
git commit -m "build: electron-updater, публикация в GitHub Releases, версия 1.4.1"
```

---

### Task 2: Модуль обновлений `src/main/updater.js` + юнит-тесты

**Files:**
- Create: `src/main/updater.js`
- Test: `tests/updater.test.js`

**Interfaces:**
- Consumes: ничего из предыдущих задач (только `node:events` в тестах).
- Produces:
  - `createUpdater({ autoUpdater, app, getWindow, checkDelayMs = 3000, logger = console }) -> updater`
  - `updater.init(): void`, `updater.getState(): UpdateState`, `updater.check(options?: { silent?: boolean }): Promise<UpdateState>`, `updater.download(): Promise<UpdateState>`, `updater.install(): boolean`
  - `UpdateState = { status: 'idle'|'checking'|'available'|'downloading'|'downloaded'|'error', currentVersion: string, version: string, percent: number, bytesPerSecond: number, error: string, failedStage: ''|'check'|'download' }`
  - broadcast: `getWindow().webContents.send('updater:status', state)` (только если окно есть и `!isDestroyed()`).

- [ ] **Step 1: Написать падающие тесты `tests/updater.test.js`**

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createUpdater } = require('../src/main/updater');

class FakeAutoUpdater extends EventEmitter {
  constructor() {
    super();
    this.autoDownload = true;
    this.autoInstallOnAppQuit = false;
    this.checkCalls = 0;
    this.downloadCalls = 0;
    this.quitCalls = [];
    this.onCheck = async () => {};
    this.onDownload = async () => {};
  }
  async checkForUpdates() { this.checkCalls += 1; return this.onCheck(); }
  async downloadUpdate() { this.downloadCalls += 1; return this.onDownload(); }
  quitAndInstall(...args) { this.quitCalls.push(args); }
}

function setup(opts = {}) {
  const fake = new FakeAutoUpdater();
  const app = { isPackaged: opts.packaged !== false, getVersion: () => '1.4.1' };
  const sent = [];
  const win = opts.window || {
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => sent.push([channel, payload]) }
  };
  const warnings = [];
  const logger = { warn: (...args) => warnings.push(args) };
  const updater = createUpdater({
    autoUpdater: fake, app, getWindow: () => win,
    checkDelayMs: opts.checkDelayMs ?? 5, logger
  });
  return { updater, fake, app, sent, win, warnings };
}

test('init: настраивает autoDownload/autoInstallOnAppQuit и не проверяет сразу', () => {
  const { updater, fake } = setup({ checkDelayMs: 1000 });
  updater.init();
  assert.equal(fake.autoDownload, false);
  assert.equal(fake.autoInstallOnAppQuit, true);
  assert.deepEqual(updater.getState(), {
    status: 'idle', currentVersion: '1.4.1', version: '', percent: 0,
    bytesPerSecond: 0, error: '', failedStage: ''
  });
  assert.equal(fake.checkCalls, 0);
});

test('init: в упакованном приложении сам проверяет после задержки', async () => {
  const { updater, fake, sent } = setup({ checkDelayMs: 5 });
  fake.onCheck = async () => {
    fake.emit('checking-for-update');
    fake.emit('update-available', { version: '1.4.2' });
  };
  updater.init();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(fake.checkCalls, 1);
  assert.equal(updater.getState().status, 'available');
  assert.equal(updater.getState().version, '1.4.2');
  assert.equal(sent.at(-1)[0], 'updater:status');
  assert.equal(sent.at(-1)[1].status, 'available');
});

test('check: в dev-режиме ничего не делает', async () => {
  const { updater, fake } = setup({ packaged: false });
  updater.init();
  const state = await updater.check();
  assert.equal(fake.checkCalls, 0);
  assert.equal(state.status, 'idle');
});

test('check: update-not-available возвращает idle', async () => {
  const { updater, fake } = setup();
  updater.init();
  fake.onCheck = async () => {
    fake.emit('checking-for-update');
    fake.emit('update-not-available', { version: '1.4.1' });
  };
  const state = await updater.check();
  assert.equal(state.status, 'idle');
  assert.equal(fake.checkCalls, 1);
});

test('check: ошибка тихой автопроверки не показывается', async () => {
  const { updater, fake, warnings } = setup({ checkDelayMs: 5 });
  fake.onCheck = async () => {
    const err = new Error('net down');
    fake.emit('error', err);
    throw err;
  };
  updater.init();
  await new Promise((resolve) => setTimeout(resolve, 25));
  const state = updater.getState();
  assert.equal(state.status, 'idle');
  assert.equal(state.error, '');
  assert.ok(warnings.length >= 1);
});

test('check: ошибка ручной проверки -> error/failedStage=check', async () => {
  const { updater, fake } = setup();
  updater.init();
  fake.onCheck = async () => { throw new Error('net down'); };
  const state = await updater.check();
  assert.equal(state.status, 'error');
  assert.equal(state.failedStage, 'check');
  assert.equal(state.error, 'net down');
});

test('download: только из available; прогресс и завершение', async () => {
  const { updater, fake, sent } = setup();
  updater.init();
  assert.equal((await updater.download()).status, 'idle');
  assert.equal(fake.downloadCalls, 0);

  fake.onCheck = async () => { fake.emit('update-available', { version: '1.4.2' }); };
  await updater.check();
  fake.onDownload = async () => {
    fake.emit('download-progress', { percent: 42.4, bytesPerSecond: 1024, transferred: 10, total: 20 });
    fake.emit('update-downloaded', { version: '1.4.2' });
  };
  const done = await updater.download();
  assert.equal(fake.downloadCalls, 1);
  assert.equal(done.status, 'downloaded');
  assert.equal(done.version, '1.4.2');
  assert.equal(done.percent, 100);
  const progress = sent.map(([, s]) => s).find((s) => s.status === 'downloading' && s.percent === 42);
  assert.ok(progress, 'должен быть broadcast промежуточного прогресса с percent=42');
});

test('download: ошибка -> error/download, повторный download() работает', async () => {
  const { updater, fake } = setup();
  updater.init();
  fake.onCheck = async () => { fake.emit('update-available', { version: '1.4.2' }); };
  await updater.check();
  fake.onDownload = async () => { throw new Error('disk full'); };
  let state = await updater.download();
  assert.equal(state.status, 'error');
  assert.equal(state.failedStage, 'download');
  fake.onDownload = async () => { fake.emit('update-downloaded', { version: '1.4.2' }); };
  state = await updater.download();
  assert.equal(fake.downloadCalls, 2);
  assert.equal(state.status, 'downloaded');
});

test('check: во время загрузки повторная проверка игнорируется', async () => {
  const { updater, fake } = setup();
  updater.init();
  fake.onCheck = async () => { fake.emit('update-available', { version: '1.4.2' }); };
  await updater.check();
  let release;
  fake.onDownload = () => new Promise((resolve) => { release = resolve; });
  const pending = updater.download();
  assert.equal(updater.getState().status, 'downloading');
  await updater.check();
  assert.equal(fake.checkCalls, 1);
  release();
  await pending;
});

test('install: quitAndInstall(true, true) только для downloaded', async () => {
  const { updater, fake } = setup();
  updater.init();
  assert.equal(updater.install(), false);
  fake.onCheck = async () => { fake.emit('update-available', { version: '1.4.2' }); };
  await updater.check();
  assert.equal(updater.install(), false);
  fake.onDownload = async () => { fake.emit('update-downloaded', { version: '1.4.2' }); };
  await updater.download();
  assert.equal(updater.install(), true);
  assert.deepEqual(fake.quitCalls, [[true, true]]);
});

test('broadcast: уничтоженное окно не ломает обновление состояния', async () => {
  const { updater, fake } = setup({
    window: { isDestroyed: () => true, webContents: { send: () => { throw new Error('must not be called'); } } }
  });
  updater.init();
  fake.onCheck = async () => { fake.emit('update-available', { version: '1.4.2' }); };
  const state = await updater.check();
  assert.equal(state.status, 'available');
});
```

- [ ] **Step 2: Убедиться, что тесты падают**

Run: `npm.cmd test`
Expected: FAIL — `Cannot find module '../src/main/updater'`.

- [ ] **Step 3: Реализовать `src/main/updater.js`**

Экспорт: `module.exports = { createUpdater };`. Стиль как в `src/main/game/*.js`: `'use strict'`, без `require('electron')` и без `require('electron-updater')` (всё приходит параметрами).

Правила поведения:
- Внутреннее состояние `state` = `{ status: 'idle', currentVersion: app.getVersion(), version: '', percent: 0, bytesPerSecond: 0, error: '', failedStage: '' }`; `getState()` возвращает копию (`{ ...state }`).
- `setState(patch)` сливает patch в state и рассылает `updater:status` через `getWindow()` (проверка `win && !win.isDestroyed()`).
- `init()`: `autoUpdater.autoDownload = false; autoUpdater.autoInstallOnAppQuit = true;` подписки на события; если `app.isPackaged` — `setTimeout(() => { check({ silent: true }); }, checkDelayMs)` c `timer.unref?.()`.
- События `autoUpdater`:
  - `checking-for-update` → `{ status: 'checking', error: '', failedStage: '' }`;
  - `update-available` (info) → `{ status: 'available', version: info?.version || '', percent: 0, bytesPerSecond: 0, error: '', failedStage: '' }`;
  - `update-not-available` → `{ status: 'idle', version: '', percent: 0, bytesPerSecond: 0, error: '', failedStage: '' }`;
  - `download-progress` (p) → `{ status: 'downloading', percent: clamp(round(p.percent), 0, 100), bytesPerSecond: Number(p.bytesPerSecond) || 0 }`;
  - `update-downloaded` (info) → `{ status: 'downloaded', version: info?.version || state.version, percent: 100, bytesPerSecond: 0 }`;
  - `error` (err) → обработка ошибки (см. ниже).
- Отслеживание активного действия: `activeAction` (`'' | 'check' | 'download'`) и `activeSilent` (boolean). `handleError(err)`: стадия = `activeAction || (state.status === 'downloading' ? 'download' : 'check')`; текст = `err?.message || 'Ошибка обновления'`; если стадия `check` и `activeSilent` — `logger.warn('[updater] Тихая проверка не удалась:', текст)` и состояние `idle` (error пустой, failedStage пустой); иначе `{ status: 'error', error: текст, failedStage: стадия, bytesPerSecond: 0 }`.
- `check(options = {})`: если `!app.isPackaged` — вернуть `getState()`; если `state.status === 'downloading' || state.status === 'downloaded'` — вернуть `getState()`; выставить `{ status: 'checking', error: '', failedStage: '', percent: 0, bytesPerSecond: 0 }`; `activeAction = 'check'`, `activeSilent = Boolean(options.silent)`; `try { await autoUpdater.checkForUpdates(); } catch (err) { handleError(err); } finally { activeAction = ''; activeSilent = false; }`; вернуть `getState()`.
- `download()`: разрешён только при `state.status === 'available'` или (`state.status === 'error' && state.failedStage === 'download'`), иначе вернуть `getState()`; выставить `{ status: 'downloading', percent: 0, bytesPerSecond: 0, error: '', failedStage: '' }`; `activeAction = 'download'`, `activeSilent = false`; `try { await autoUpdater.downloadUpdate(); } catch (err) { handleError(err); } finally { activeAction = ''; }`; вернуть `getState()`.
- `install()`: если `state.status !== 'downloaded'` вернуть `false`; вызвать `autoUpdater.quitAndInstall(true, true)`; вернуть `true`.

- [ ] **Step 4: Прогнать тесты и синтаксис**

Run:
```powershell
node --check src/main/updater.js
npm.cmd test
```
Expected: 11 тестов PASS, 0 FAIL.

- [ ] **Step 5: Коммит**

```powershell
git add src/main/updater.js tests/updater.test.js
git commit -m "feat: модуль автообновления с юнит-тестами"
```

---

### Task 3: Подключение в `main.js` и `preload.js`

**Files:**
- Modify: `src/main/main.js`, `src/preload/preload.js`

**Interfaces:**
- Consumes: `createUpdater` из Task 2; `autoUpdater` из `require('electron-updater')`.
- Produces: IPC-каналы `updater:state`, `updater:check`, `updater:download`, `updater:install` (invoke) и `updater:status` (on); `window.meridian.updater = { state(), check(), download(), install(), onStatus(cb) }`.

- [ ] **Step 1: `src/main/main.js`**

- Вверху рядом с другими require:
```js
const { autoUpdater } = require('electron-updater');
const { createUpdater } = require('./updater');
```
- Рядом с `let gameLauncher = null;` добавить `let updater = null;`.
- Добавить функцию (рядом с `setupGameLauncher`):
```js
function setupUpdater() {
  updater = createUpdater({
    autoUpdater,
    app,
    getWindow: () => mainWindow
  });
  updater.init();
}
```
- В `registerIpc()` добавить блок «Updater»:
```js
ipcMain.handle('updater:state', () => (updater ? updater.getState() : null));
ipcMain.handle('updater:check', () => (updater ? updater.check() : null));
ipcMain.handle('updater:download', () => (updater ? updater.download() : null));
ipcMain.handle('updater:install', () => (updater ? updater.install() : false));
```
- В `app.whenReady().then(...)` вызвать `setupUpdater();` после `setupGameLauncher();` (до `runCaptureHelper`).

- [ ] **Step 2: `src/preload/preload.js`**

В объект `contextBridge.exposeInMainWorld('meridian', { ... })` добавить:
```js
updater: {
  state: () => ipcRenderer.invoke('updater:state'),
  check: () => ipcRenderer.invoke('updater:check'),
  download: () => ipcRenderer.invoke('updater:download'),
  install: () => ipcRenderer.invoke('updater:install'),
  onStatus: (cb) => on('updater:status', cb)
},
```

- [ ] **Step 3: Проверить синтаксис, тесты и что dev-запуск не падает**

Run:
```powershell
node --check src/main/main.js
node --check src/preload/preload.js
npm.cmd test
```
Expected: без ошибок, 11 тестов PASS.

Затем запустить dev-режим с существующим хелпером скриншотов (проверка, что `require('electron-updater')` грузится в Electron и приложение стартует):
```powershell
$env:MERIDIAN_CAPTURE_DIR='C:\Users\Admin\AppData\Local\Temp\opencode\upd-base'; $env:MERIDIAN_CAPTURE_VIEWS='home'; npm.cmd start
```
Expected: процесс завершается сам, в папке появился `home.png`, в консоли нет ошибок `updater`/`electron-updater` (строки `[updater]` допустимы только как warning при неудачной проверке; в dev их быть не должно).

- [ ] **Step 4: Коммит**

```powershell
git add src/main/main.js src/preload/preload.js
git commit -m "feat: IPC и preload для автообновления"
```

---

### Task 4: Интерфейс — карточка обновления и панель «О лаунчере»

**Files:**
- Modify: `src/renderer/index.html`, `src/renderer/js/app.js`, `src/renderer/css/components.css`
- Create: `src/renderer/js/updater.js`

**Interfaces:**
- Consumes: `window.meridian.updater` из Task 3, `appApi = { api, state, toast, openExternal, onSettingsChanged, onProfileChanged, navigate }`.
- Produces: `MeridianModules.updater = { init(appApi), preview(state) }`; DOM-элементы `#updateCard`, `#updateTitle`, `#updatePct`, `#updateText`, `#updateBar`, `#updateBarFill`, `#updateBtn`, `#launcherVersion`, `#updateStatusInput`, `#checkUpdatesBtn`; тестовые виды `update`, `updatedownloading`, `updatedownloaded`, `updateerror` в `window.__meridianTest`.

- [ ] **Step 1: Разметка в `src/renderer/index.html`**

В `<div class="sidebar-footer">` **перед** `<div class="build-card">` вставить:
```html
<div class="update-card" id="updateCard" hidden>
  <div class="update-top">
    <span class="update-title" id="updateTitle">Доступно обновление</span>
    <span class="update-pct" id="updatePct"></span>
  </div>
  <div class="update-text" id="updateText"></div>
  <div class="update-bar" id="updateBar" hidden><span id="updateBarFill"></span></div>
  <button class="update-btn" id="updateBtn" type="button">Обновить</button>
</div>
```

В правую колонку настроек (`<div class="settings-col">`, после панели «Запуск и поведение») добавить панель:
```html
<section class="panel">
  <div class="panel-head">
    <div class="panel-titles">
      <h3>О лаунчере</h3>
      <p>Версия и обновления</p>
    </div>
    <span class="value-pill" id="launcherVersion"></span>
  </div>
  <div class="panel-body">
    <div class="field-row">
      <div class="input-wrap">
        <span class="ic" data-icon="download"></span>
        <input id="updateStatusInput" type="text" readonly value="Проверка обновлений…">
      </div>
      <button class="btn ghost" id="checkUpdatesBtn" type="button">
        <span class="ic" data-icon="refresh"></span><span>Проверить</span>
      </button>
    </div>
    <p class="hint">Лаунчер сам проверяет обновления при запуске.</p>
  </div>
</section>
```

Перед `<script src="js/app.js"></script>` (после `modals.js`) добавить:
```html
<script src="js/updater.js"></script>
```

- [ ] **Step 2: Модуль `src/renderer/js/updater.js`**

Структура как у `mods.js`/`settings.js`: IIFE, `const M = (window.MeridianModules = window.MeridianModules || {});`, `let A = null;`, DOM-ссылки, `init(app)`.

Правила `render(state)`:
- `state = state || { status: 'idle' }`; `launcherVersion.textContent = state.currentVersion || ''`.
- Видимость карточки: `['available', 'downloading', 'downloaded', 'error'].includes(state.status)`.
- Если карточка скрыта: `updateStatusInput.value = state.status === 'checking' ? 'Проверка обновлений…' : 'Установлена последняя версия'`; `checkUpdatesBtn.disabled = state.status === 'checking'`; выйти.
- `available`: title `Доступно обновление`; pct скрыт; text `Версия ${version}`; bar скрыт; кнопка видима с текстом `Обновить`; `updateStatusInput.value = 'Доступно обновление ' + version`.
- `downloading`: title `Загрузка обновления…`; pct `${percent}%` видим; text `Версия ${version}` + при `bytesPerSecond > 0` добавить ` · ${formatSpeed(bytesPerSecond)}`; bar видим, `updateBarFill.style.width = percent + '%'`; кнопка скрыта; status input `Загрузка обновления… ${percent}%`; `checkUpdatesBtn.disabled = true`.
- `downloaded`: title `Обновление готово`; pct `100%`; text `Версия ${version} установится после перезапуска`; bar видим 100%; кнопка видима с текстом `Перезапустить`; status input `Обновление ${version} готово`; `checkUpdatesBtn.disabled = true`.
- `error`: title `Не удалось обновить`; pct скрыт; text = `failedStage === 'download' ? 'Не удалось скачать обновление' : 'Не удалось проверить обновления'`; bar скрыт; кнопка видима с текстом `Повторить`; status input = тот же текст; `checkUpdatesBtn.disabled = false`.
- `formatSpeed(bps)`: `< 1024*1024` → `${Math.max(1, Math.round(bps / 1024))} КБ/с`, иначе `${(bps / (1024 * 1024)).toFixed(1).replace('.', ',')} МБ/с`.

Обработчики:
- `updateBtn` click → в зависимости от последнего состояния: `available` → `await api.updater.download()`; `downloaded` → `api.updater.install()`; `error` → `failedStage === 'download' ? await api.updater.download() : await api.updater.check()`; после await отрисовать вернувшееся состояние (если оно есть). Кнопку на время await блокировать.
- `checkUpdatesBtn` click → `const res = await api.updater.check()`; `render(res)`; если `res.status === 'idle'` → `A.toast('У вас последняя версия', 'success', 2000)`; если `res.status === 'error'` → `A.toast('Не удалось проверить обновления', 'error')`.
- `init(app)`: сохранить `A = app`, получить элементы, подписаться `api.updater.onStatus(render)` (если `api.updater` есть), затем `api.updater.state().then(render)` (страховка от события, пришедшего до подписки), навесить обработчики, `render({ status: 'idle' })` если state вернул `null`.
- Экспорт: `M.updater = { init, preview: (state) => render(state) };`.

- [ ] **Step 3: `src/renderer/js/app.js`**

- В списке init-модулей: `['mods', 'settings', 'modals', 'updater'].forEach(...)`.
- В `window.__meridianTest(view)` добавить ветки перед `else if (view === 'profile')` (или в конец цепочки):
```js
} else if (view === 'update' || view === 'updatedownloading' || view === 'updatedownloaded' || view === 'updateerror') {
  navigate('home');
  const previews = {
    update: { status: 'available', currentVersion: '1.4.1', version: '1.4.2' },
    updatedownloading: { status: 'downloading', currentVersion: '1.4.1', version: '1.4.2', percent: 42, bytesPerSecond: 2500000 },
    updatedownloaded: { status: 'downloaded', currentVersion: '1.4.1', version: '1.4.2', percent: 100 },
    updateerror: { status: 'error', currentVersion: '1.4.1', version: '1.4.2', failedStage: 'download', error: 'disk full' }
  };
  if (modals) modals.closeAll();
  if (modules.updater) modules.updater.preview(previews[view]);
}
```
(ветку `update` можно оформить и отдельным блоком — главное, чтобы `MERIDIAN_CAPTURE_VIEWS` мог запросить все четыре имени и карточка отрисовалась).

- [ ] **Step 4: Стили в `src/renderer/css/components.css`**

Добавить секцию «Обновление» в конец файла (использовать существующие переменные `--card`, `--line`, `--accent`, `--accent-hover`, `--accent-ink`, `--text`, `--text-2`, `--r-lg`, `--r-md`, `--ease`, `--t-fast`):
```css
/* ---------- Обновление ---------- */
.update-card {
  display: flex; flex-direction: column; gap: 8px;
  background: var(--card);
  border: 1px solid rgba(255, 178, 46, 0.35);
  border-radius: var(--r-lg);
  padding: 12px;
}
.update-top { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.update-title { font-size: 13px; font-weight: 600; color: var(--text); line-height: 1.3; }
.update-pct { font-size: 12px; font-weight: 500; color: var(--text-2); font-variant-numeric: tabular-nums; }
.update-text { font-size: 12px; color: var(--text-2); line-height: 1.4; }
.update-bar { height: 4px; border-radius: 2px; background: rgba(239, 233, 222, 0.08); overflow: hidden; }
.update-bar span { display: block; height: 100%; width: 0; background: var(--accent); border-radius: 2px; transition: width 0.25s var(--ease); }
.update-btn {
  height: 32px; border: none; border-radius: var(--r-md); cursor: pointer;
  background: var(--accent); color: var(--accent-ink);
  font: inherit; font-size: 12.5px; font-weight: 600;
  transition: background-color var(--t-fast) var(--ease), transform var(--t-fast) var(--ease);
}
.update-btn:hover { background: var(--accent-hover); }
.update-btn:active { transform: scale(0.98); }
.update-btn:disabled { opacity: 0.55; cursor: default; }
```

- [ ] **Step 5: Проверка — синтаксис, юнит-тесты и скриншоты**

Run:
```powershell
node --check src/renderer/js/updater.js
node --check src/renderer/js/app.js
npm.cmd test
$env:MERIDIAN_CAPTURE_DIR='C:\Users\Admin\AppData\Local\Temp\opencode\update-shots'; $env:MERIDIAN_CAPTURE_VIEWS='update,updatedownloading,updatedownloaded,updateerror'; npm.cmd start
```
Expected: тесты PASS; в `...\update-shots\` четыре PNG. Открыть `update.png`, `updatedownloading.png`, `updatedownloaded.png`, `updateerror.png` и глазами проверить: карточка в сайдбаре над «Сборка», не вылезает за границы, в `available` кнопка «Обновить», в `downloading` прогресс-бар и 42%, в `downloaded` кнопка «Перезапустить», в `error` кнопка «Повторить», длинные тексты не ломают вёрстку. Если что-то не так — поправить CSS/тексты и переснять. Также проверить страницу настроек (вид `settings`), что панель «О лаунчере» на месте.

- [ ] **Step 6: Коммит**

```powershell
git add src/renderer/index.html src/renderer/js/updater.js src/renderer/js/app.js src/renderer/css/components.css
git commit -m "feat: карточка обновления в сайдбаре и панель «О лаунчере»"
```

---

### Task 5: Сборка 1.4.1, релизы на GitHub и сквозная проверка 1.4.1 → 1.4.2

**Files:**
- Modify: `package.json`, `config/server.json` (версия 1.4.2 на время теста; после проверки можно оставить 1.4.2 как текущую)
- Артефакты: `dist/Meridian-Launcher-win.exe`, `dist/latest.yml`, `dist/Meridian-Launcher-win.exe.blockmap`

**Interfaces:**
- Consumes: всё из задач 1–4; GitHub-репозиторий `NemoRofler/meridian-launcher` (публичный).
- Produces: опубликованные релизы `v1.4.1` и `v1.4.2`, проверенное автообновление.

**Действия владельца (нужны один раз):**
- Создать на GitHub пустой **публичный** репозиторий `meridian-launcher` (без README/.gitignore).
- При `git push` подтвердить вход в браузере (Git Credential Manager).
- Создать два релиза (или выдать токен для GitHub API, если хочет автоматизации).

- [ ] **Step 1: Собрать 1.4.1 и проверить артефакты**

Run:
```powershell
npm.cmd run dist
Get-Content dist/latest.yml
Get-Content dist/win-unpacked/resources/app-update.yml
Get-ChildItem dist | Select-Object Name, Length
```
Expected: `latest.yml` содержит `version: 1.4.1` и `path: Meridian-Launcher-win.exe`; `app-update.yml` содержит `provider: github`, `owner: NemoRofler`, `repo: meridian-launcher`; в `dist` есть exe, blockmap, latest.yml.

- [ ] **Step 2: Пуш в GitHub**

```powershell
git push -u origin main
```
Expected: ветка `main` в `origin`. Если репозиторий ещё не создан — создать и повторить.

- [ ] **Step 3: Опубликовать релиз v1.4.1**

GitHub → Releases → Draft a new release → tag `v1.4.1` → **Publish release** (не draft/prerelease) → прикрепить три файла из `dist/`: `Meridian-Launcher-win.exe`, `latest.yml`, `Meridian-Launcher-win.exe.blockmap`.

- [ ] **Step 4: Установить 1.4.1 поверх текущей 1.4.0 и убедиться, что данные целы**

```powershell
Start-Process -Wait -FilePath 'C:\Users\Admin\Desktop\MeridianLauncher1\dist\Meridian-Launcher-win.exe' -ArgumentList '/S'
(Get-Content 'C:\Users\Admin\AppData\Local\Programs\meridian-launcher\resources\config\server.json' -Raw | ConvertFrom-Json).game.build
Test-Path 'C:\Users\Admin\AppData\Roaming\Meridian Launcher\state.json'
Test-Path 'C:\Users\Admin\AppData\Roaming\.meridian'
```
Expected: `1.4.1`, `state.json` и `.meridian` существуют (настройки и сборка не потеряны).

- [ ] **Step 5: Подготовить и опубликовать тестовый релиз v1.4.2**

Поднять версию: `package.json` → `"1.4.2"`, `config/server.json` → `game.build: "1.4.2"`. Run:
```powershell
npm.cmd run dist
Get-Content dist/latest.yml
```
Expected: `version: 1.4.2`. Закоммитить (`git commit -am "release: 1.4.2"` + push) и опубликовать GitHub Release `v1.4.2` с новыми тремя файлами из `dist/` (снова **Publish release**).

- [ ] **Step 6: Сквозная проверка обновления**

1. Запустить установленный лаунчер: `C:\Users\Admin\AppData\Local\Programs\meridian-launcher\Meridian Launcher.exe`.
2. В течение ~10 секунд в сайдбаре должна появиться карточка «Доступно обновление · Версия 1.4.2». Если не появилась — посмотреть `%APPDATA%\Meridian Launcher\logs` (или `debug.log` установленной копии) и проверить, что релиз `v1.4.2` опубликован и содержит `latest.yml`.
3. Нажать «Обновить» → прогресс до 100% → кнопка «Перезапустить».
4. Нажать «Перезапустить» → лаунчер закрывается, тихо отрабатывает установщик, лаунчер открывается сам.
5. Проверить, что обновление реально применилось:
```powershell
(Get-Content 'C:\Users\Admin\AppData\Local\Programs\meridian-launcher\resources\config\server.json' -Raw | ConvertFrom-Json).game.build
Test-Path 'C:\Users\Admin\AppData\Roaming\Meridian Launcher\state.json'
Test-Path 'C:\Users\Admin\AppData\Roaming\.meridian'
```
Expected: `1.4.2`, обе папки на месте; в сайдбаре версия «Сборка 1.4.2», карточки обновления нет (после запуска 1.4.2 релиз 1.4.2 уже установлен).
6. Проверить, что повторный запуск 1.4.2 не показывает карточку и не предлагает обновиться снова.

- [ ] **Step 7: Коммит (если менялись версии/доки)**

```powershell
git add -A
git commit -m "release: 1.4.2 и проверка автообновления"
git push
```
