'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const zip = require('../src/main/game/zip');
const logexport = require('../src/main/game/logexport');

function tmpDir(prefix = 'meridian-log-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('zip: createZip собирает архив, который читает extractZip', () => {
  const dir = tmpDir();
  const out = path.join(dir, 'test.zip');
  const dest = path.join(dir, 'out');
  const big = Buffer.from('строка лога повторяется\n'.repeat(40), 'utf8');
  const buf = zip.createZip([
    { name: 'info.txt', data: Buffer.from('привет', 'utf8') },
    { name: 'logs/latest.log', data: big },
    { name: 'small.bin', data: Buffer.from([1, 2, 3]) }
  ]);
  // Локальные заголовки должны иметь сигнатуру PK\x03\x04, а EOCD — в конце.
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  assert.equal(buf.readUInt32LE(buf.length - 22), 0x06054b50);
  fs.writeFileSync(out, buf);
  try {
    const count = zip.extractZip(out, dest);
    assert.equal(count, 3);
    assert.equal(fs.readFileSync(path.join(dest, 'info.txt'), 'utf8'), 'привет');
    assert.deepEqual(fs.readFileSync(path.join(dest, 'logs', 'latest.log')), big);
    assert.deepEqual(fs.readFileSync(path.join(dest, 'small.bin')), Buffer.from([1, 2, 3]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('logexport: архив содержит логи игры, crash-reports, манифест, state.json и info.txt', () => {
  const root = tmpDir();
  const gameDir = path.join(root, 'game');
  const userDataDir = path.join(root, 'userdata');
  fs.mkdirSync(path.join(gameDir, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(gameDir, 'crash-reports'), { recursive: true });
  fs.mkdirSync(path.join(gameDir, 'meridian-cache'), { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(path.join(gameDir, 'logs', 'latest.log'), 'лог игры');
  fs.writeFileSync(path.join(gameDir, 'logs', 'meridian-launch.log'), 'лог запуска');
  fs.writeFileSync(path.join(gameDir, 'crash-reports', 'crash-1.txt'), 'падение');
  fs.writeFileSync(path.join(gameDir, 'meridian-cache', 'mods-manifest.json'), '{"files":[]}');
  fs.writeFileSync(path.join(userDataDir, 'state.json'), '{"settings":{}}');

  try {
    const res = logexport.exportLogArchive({
      gameDir,
      userDataDir,
      info: { version: '1.4.4', electron: '45.8.2', platform: 'win32', arch: 'x64', build: '1.4.4', minecraft: '1.21.1', loader: 'NeoForge', loaderVersion: '21.1.219', date: '2026-12-30T00:00:00.000Z' }
    });
    const names = res.files;
    assert.ok(names.includes('info.txt'));
    assert.ok(names.includes('game/latest.log'));
    assert.ok(names.includes('game/meridian-launch.log'));
    assert.ok(names.includes('game/crash-reports/crash-1.txt'));
    assert.ok(names.includes('game/mods-manifest.json'));
    assert.ok(names.includes('launcher/state.json'));

    const dest = path.join(root, 'out');
    const zipPath = path.join(root, 'logs.zip');
    fs.writeFileSync(zipPath, res.buffer);
    zip.extractZip(zipPath, dest);
    const info = fs.readFileSync(path.join(dest, 'info.txt'), 'utf8');
    assert.match(info, /Версия лаунчера: 1\.4\.4/);
    assert.match(info, /Minecraft 1\.21\.1 · NeoForge 21\.1\.219/);
    assert.equal(fs.readFileSync(path.join(dest, 'game', 'crash-reports', 'crash-1.txt'), 'utf8'), 'падение');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('logexport: при отсутствии файлов архив всё равно содержит info.txt', () => {
  const dir = tmpDir();
  try {
    const res = logexport.exportLogArchive({ gameDir: path.join(dir, 'нет'), userDataDir: path.join(dir, 'нет2'), info: { version: '1.4.4' } });
    assert.deepEqual(res.files, ['info.txt']);
    assert.ok(res.buffer.length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
