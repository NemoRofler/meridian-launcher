'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createUpdater, notesToText } = require('../src/main/updater');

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
    checkDelayMs: opts.checkDelayMs ?? 5, logger,
    checkIntervalMs: opts.checkIntervalMs ?? 0
  });
  return { updater, fake, app, sent, win, warnings };
}

test('init: настраивает autoDownload/autoInstallOnAppQuit и не проверяет сразу', () => {
  const { updater, fake } = setup({ checkDelayMs: 1000 });
  updater.init();
  assert.equal(fake.autoDownload, false);
  assert.equal(fake.autoInstallOnAppQuit, true);
  assert.deepEqual(updater.getState(), {
    status: 'idle', currentVersion: '1.4.1', version: '', notes: '', percent: 0,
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

test('notesToText: убирает HTML и сущности, оставляет строки списка', () => {
  const html = '<h3>Что нового</h3>\n<ul><li>Список изменений в карточке</li><li>Проверка по таймеру &amp; ещё</li></ul>';
  assert.equal(notesToText(html), 'Что нового\n• Список изменений в карточке\n• Проверка по таймеру & ещё');
  assert.equal(notesToText([{ version: '1.4.2', note: '<p>Одно</p>' }]), 'Одно');
  assert.equal(notesToText(undefined), '');
  assert.equal(notesToText(''), '');
});

test('notesToText: ограничивает длину и число строк', () => {
  const many = Array.from({ length: 40 }, (_, i) => `строка ${i}`).join('<br>');
  const lines = notesToText(many).split('\n');
  assert.equal(lines.length, 12);
  assert.ok(notesToText('я'.repeat(2000)).length <= 600);
});

test('update-available: заметки о версии попадают в состояние и в broadcast', async () => {
  const { updater, fake, sent } = setup();
  updater.init();
  fake.onCheck = async () => {
    fake.emit('update-available', { version: '1.4.2', releaseNotes: '<p>Новое</p><p>Ещё</p>' });
  };
  const state = await updater.check();
  assert.equal(state.notes, 'Новое\nЕщё');
  assert.equal(sent.at(-1)[1].notes, 'Новое\nЕщё');
});

test('periodic: сам проверяет обновления по таймеру', async () => {
  const { updater, fake } = setup({ checkDelayMs: 1000, checkIntervalMs: 15 });
  updater.init();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(fake.checkCalls >= 1, `ожидалась проверка по таймеру, вызовов: ${fake.checkCalls}`);
  updater.stop();
});

test('periodic: не проверяет, пока доступно обновление или идёт загрузка', async () => {
  const { updater, fake } = setup({ checkDelayMs: 1000, checkIntervalMs: 15 });
  fake.onCheck = async () => {
    fake.emit('checking-for-update');
    fake.emit('update-available', { version: '1.4.2' });
  };
  updater.init();
  await updater.check();
  assert.equal(fake.checkCalls, 1);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fake.checkCalls, 1);
  updater.stop();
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
