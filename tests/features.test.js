'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const diskspace = require('../src/main/game/diskspace');
const errors = require('../src/main/game/errors');
const mods = require('../src/main/game/mods');
const dl = require('../src/main/game/download');
const discord = require('../src/main/discord');
const zip = require('../src/main/game/zip');
const logexport = require('../src/main/game/logexport');

function tmpDir(prefix = 'meridian-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha1(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

/* ------------------------------ Диск ------------------------------ */

test('diskspace: formatBytes', () => {
  assert.equal(diskspace.formatBytes(1024 * 1024 * 350), '350 МБ');
  assert.equal(diskspace.formatBytes(1024 ** 3), '1 ГБ');
  assert.equal(diskspace.formatBytes(1.5 * 1024 ** 3), '1,5 ГБ');
  assert.equal(diskspace.formatBytes(2.25 * 1024 ** 3), '2,25 ГБ');
});

test('diskspace: pendingBytes считает только отсутствующие или неполные файлы', () => {
  const dir = tmpDir();
  const present = path.join(dir, 'a.bin');
  fs.writeFileSync(present, Buffer.alloc(100));
  const files = [
    { path: present, url: 'https://x/a', size: 100 },  // уже есть — не считаем
    { path: path.join(dir, 'b.bin'), url: 'https://x/b', size: 250 }, // нет — считаем
    { path: path.join(dir, 'c.bin'), url: '', size: 999 }, // без url — пропускаем
    { path: path.join(dir, 'd.bin'), url: 'https://x/d' } // без размера — пропускаем
  ];
  assert.equal(diskspace.pendingBytes(files), 250);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('diskspace: ensureFreeSpace сообщает ok=true, если места хватает', () => {
  const dir = tmpDir();
  const statfs = () => ({ bavail: 10, bsize: 1024 * 1024 * 100 }); // 1 ГБ свободно
  const res = diskspace.ensureFreeSpace(dir, 500 * 1024 * 1024, { statfs });
  assert.equal(res.ok, true);
  assert.equal(res.required, 600 * 1024 * 1024);
  assert.equal(res.free, 1000 * 1024 * 1024);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('diskspace: ensureFreeSpace сообщает ok=false и понятную ошибку, если места мало', () => {
  const dir = tmpDir();
  const statfs = () => ({ bavail: 1, bsize: 1024 * 1024 * 100 }); // 100 МБ свободно
  const res = diskspace.ensureFreeSpace(dir, 900 * 1024 * 1024, { statfs });
  assert.equal(res.ok, false);
  const err = diskspace.diskSpaceError(res);
  assert.equal(err.code, 'DISK_SPACE');
  assert.match(err.message, /Недостаточно места на диске/);
  assert.match(err.message, /нужно около 1000 МБ/);
  assert.match(err.message, /свободно 100 МБ/);
  assert.equal(err.title, 'Недостаточно места на диске');
  assert.ok(err.hint.length > 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('diskspace: при недоступной файловой системе проверка не блокирует установку', () => {
  const res = diskspace.ensureFreeSpace(os.tmpdir(), 123, { statfs: () => { throw new Error('unsupported'); } });
  assert.equal(res.ok, true);
  assert.equal(res.unknown, true);
});

/* ----------------------------- Ошибки ----------------------------- */

test('errors: распознаёт частые сбои игры и установки', () => {
  assert.equal(errors.analyzeFailure({ tail: 'java.lang.OutOfMemoryError: Java heap space' }).title, 'Не хватает оперативной памяти');
  assert.equal(errors.analyzeFailure({ tail: 'java.lang.UnsupportedClassVersionError: class file version 65.0' }).title, 'Нужна Java 21');
  assert.equal(errors.analyzeFailure({ tail: 'net.neoforged.fml.ModLoadingException: Failed to load mod' }).title, 'Ошибка загрузки модов');
  assert.equal(errors.analyzeFailure({ tail: 'Could not find or load main class cpw.mods.bootstraplauncher.BootstrapLauncher' }).title, 'Повреждены файлы сборки');
  assert.equal(errors.analyzeFailure({ error: 'java.lang.RuntimeException: boom' }), null);
  assert.equal(errors.analyzeFailure({}), null);
});

test('errors: describeFailure для ошибки списка модов сохраняет заголовок и подсказку', () => {
  const err = new Error('Ошибка в списке модов сборки: не указана sha1');
  err.title = 'Ошибка в списке модов сборки';
  err.hint = 'Сообщите администратору';
  const info = errors.describeFailure(err);
  assert.equal(info.title, 'Ошибка в списке модов сборки');
  assert.equal(info.hint, 'Сообщите администратору');
  assert.match(info.message, /не указана sha1/);
});

test('errors: describeError и extractErrorLine', () => {
  const err = new Error('disk full');
  err.code = 'ENOSPC';
  assert.match(errors.describeError(err), /Недостаточно места на диске/);
  assert.equal(errors.describeError(new Error('просто ошибка')), 'просто ошибка');
  assert.equal(errors.extractErrorLine('строка 1\nERROR: сломалось\nстрока 3'), 'ERROR: сломалось');
});

/* ------------------------------ Моды ------------------------------ */

test('mods: имя файла и проверка списка', () => {
  assert.equal(mods.modFileName({ url: 'https://cdn.example/mods/My%20Mod-1.2.jar' }), 'My Mod-1.2.jar');
  assert.equal(mods.modFileName({ file: 'C:\\evil\\..\\mod.jar', url: 'https://x/a.jar' }), 'mod.jar');
  assert.equal(mods.modFileName({ url: 'https://x/page.html' }), '');

  const ok = [{ id: 'a', name: 'A', url: 'https://x/a.jar', sha1: 'a'.repeat(40) }];
  assert.deepEqual(mods.validateMods(ok), []);

  const bad = [
    { name: 'Без хеша', url: 'https://x/a.jar' },
    { name: 'Без jar', url: 'https://x/page' },
    { name: 'Не http', url: 'ftp://x/a.jar', sha1: 'b'.repeat(40) },
    { name: 'Дубль', url: 'https://x/a.jar', file: 'a.jar', sha1: 'c'.repeat(40) },
    { name: 'Локальный', file: 'local.jar' } // без url — не проверяется
  ];
  const errs = mods.validateMods(bad);
  assert.equal(errs.length, 5);
  assert.ok(errs.some((e) => /sha1/.test(e)));
  assert.ok(errs.some((e) => /\.jar/.test(e)));
  assert.ok(errs.some((e) => /https/.test(e)));
  assert.ok(errs.some((e) => /уже указан/.test(e)));
});

test('mods: план загрузки, манифест и удаление устаревших модов', () => {
  const dir = tmpDir();
  const list = [
    { id: 'jei', name: 'JEI', url: 'https://x/jei.jar', sha1: 'A'.repeat(40), size: 123 },
    { id: 'local', name: 'Local', file: 'local.jar' }
  ];
  const plan = mods.buildModsPlan(list, dir);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].path, path.join(dir, 'mods', 'jei.jar'));
  assert.equal(plan[0].sha1, 'a'.repeat(40));
  assert.equal(plan[0].size, 123);
  assert.equal(plan[0].kind, 'mod');

  fs.mkdirSync(path.join(dir, 'mods'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'mods', 'old.jar'), 'old');
  fs.writeFileSync(path.join(dir, 'mods', 'jei.jar'), 'new');
  fs.writeFileSync(path.join(dir, 'mods', 'local.jar'), 'user');
  mods.writeManifest(dir, plan);

  // Список изменился: old.jar и jei.jar больше не нужны, но local.jar трогать нельзя.
  const removed = mods.removeObsoleteMods(dir, []);
  assert.deepEqual(removed, ['jei.jar']);
  assert.equal(fs.existsSync(path.join(dir, 'mods', 'jei.jar')), false);
  assert.equal(fs.existsSync(path.join(dir, 'mods', 'local.jar')), true);
  assert.equal(fs.existsSync(path.join(dir, 'mods', 'old.jar')), true); // его ставили не мы

  mods.writeManifest(dir, plan);
  assert.deepEqual(mods.readManifest(dir).files, ['jei.jar']);
  fs.rmSync(dir, { recursive: true, force: true });
});

/* ------------------------ Докачка файлов (Range) ------------------------ */

function startRangeServer(payload, { supportRange = true } = {}) {
  const seen = { ranges: [], requests: 0 };
  const server = http.createServer((req, res) => {
    seen.requests += 1;
    const range = req.headers.range;
    if (range && supportRange) {
      const m = /^bytes=(\d+)-$/.exec(range);
      const start = m ? Number(m[1]) : 0;
      seen.ranges.push(start);
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': payload.length - start,
        'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}`
      });
      res.end(payload.subarray(start));
      return;
    }
    if (range) seen.ranges.push(0);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': payload.length });
    res.end(payload);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}/file.bin` }));
  });
}

test('download: докачивает файл с места обрыва через Range', async () => {
  const payload = Buffer.from('a'.repeat(700) + 'b'.repeat(300));
  const digest = sha1(payload);
  const { server, seen, url } = await startRangeServer(payload);
  const dir = tmpDir();
  const dest = path.join(dir, 'file.bin');
  fs.writeFileSync(`${dest}.part`, payload.subarray(0, 400));
  try {
    const res = await dl.downloadToFile(url, dest, { size: payload.length, sha1: digest });
    assert.equal(res.resumed, true);
    assert.equal(res.size, payload.length);
    assert.deepEqual(seen.ranges, [400]);
    assert.deepEqual(fs.readFileSync(dest), payload);
    assert.equal(fs.existsSync(`${dest}.part`), false);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('download: если сервер не поддерживает Range, файл скачивается заново', async () => {
  const payload = Buffer.from('c'.repeat(500));
  const { server, url } = await startRangeServer(payload, { supportRange: false });
  const dir = tmpDir();
  const dest = path.join(dir, 'file.bin');
  fs.writeFileSync(`${dest}.part`, Buffer.from('mrrr'));
  try {
    const res = await dl.downloadToFile(url, dest, { size: payload.length, sha1: sha1(payload) });
    assert.equal(res.resumed, false);
    assert.deepEqual(fs.readFileSync(dest), payload);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('download: повреждённый .part удаляется, файл скачивается с начала', async () => {
  const payload = Buffer.from('d'.repeat(500));
  const { server, url } = await startRangeServer(payload);
  const dir = tmpDir();
  const dest = path.join(dir, 'file.bin');
  const bad = Buffer.alloc(payload.length, 0x21); // тот же размер, но не тот файл
  fs.writeFileSync(`${dest}.part`, bad);
  try {
    const res = await dl.downloadToFile(url, dest, { size: payload.length, sha1: sha1(payload) });
    assert.equal(res.resumed, false);
    assert.deepEqual(fs.readFileSync(dest), payload);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* --------------------------- Discord RPC --------------------------- */

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.destroyed = false;
    this.writes = [];
  }
  write(buf) {
    this.writes.push(Buffer.from(buf));
    return true;
  }
  destroy() {
    this.destroyed = true;
  }
}

test('discord: кадры кодируются и разбираются', () => {
  const frame = discord.encodeFrame(discord.OP_FRAME, { cmd: 'SET_ACTIVITY', args: { pid: 1 } });
  assert.equal(frame.readInt32LE(0), discord.OP_FRAME);
  assert.equal(frame.readInt32LE(4), frame.length - 8);
  const two = Buffer.concat([discord.encodeFrame(1, { a: 1 }), discord.encodeFrame(3, { b: 2 }), Buffer.from([1, 2, 3])]);
  const { frames, rest } = discord.decodeFrames(two);
  assert.equal(frames.length, 2);
  assert.deepEqual(frames[0], { op: 1, data: { a: 1 } });
  assert.deepEqual(frames[1], { op: 3, data: { b: 2 } });
  assert.equal(rest.length, 3);
});

test('discord: handshake, активность «В лаунчере» и «В игре»', () => {
  const sock = new FakeSocket();
  const warnings = [];
  const presence = discord.createDiscordPresence({
    clientId: '123456789012345678',
    connect: () => sock,
    reconnectMs: 100000,
    logger: { warn: (...args) => warnings.push(args) }
  });
  assert.equal(presence.start(), true);
  sock.emit('connect');
  assert.equal(discord.decodeFrames(sock.writes[0]).frames[0].data.client_id, '123456789012345678');
  presence.setActivity({ details: 'В лаунчере', state: 'Меридиан · Эпоха открытий' });
  assert.equal(sock.writes.length, 1, 'до READY активность не отправляется');

  sock.emit('data', discord.encodeFrame(discord.OP_FRAME, { evt: 'READY', data: {} }));
  assert.equal(presence.isReady(), true);
  let last = discord.decodeFrames(sock.writes.at(-1)).frames[0].data;
  assert.equal(last.cmd, 'SET_ACTIVITY');
  assert.equal(last.args.activity.details, 'В лаунчере');
  assert.equal(last.args.activity.state, 'Меридиан · Эпоха открытий');
  assert.ok(last.args.activity.timestamps.start > 0);

  presence.setActivity({ details: 'В игре', state: 'Minecraft 1.21.1 · NeoForge' });
  last = discord.decodeFrames(sock.writes.at(-1)).frames[0].data;
  assert.equal(last.args.activity.details, 'В игре');

  // Ping от Discord — отвечаем Pong.
  sock.emit('data', discord.encodeFrame(discord.OP_PING, { nonce: 'n1' }));
  const pong = discord.decodeFrames(sock.writes.at(-1)).frames[0];
  assert.equal(pong.op, discord.OP_PONG);

  presence.destroy();
  assert.equal(sock.destroyed, true);
  assert.equal(warnings.length, 0);
});

test('discord: без корректного clientId не подключается', () => {
  const warnings = [];
  const presence = discord.createDiscordPresence({
    clientId: '',
    connect: () => { throw new Error('must not connect'); },
    logger: { warn: (...args) => warnings.push(args) }
  });
  assert.equal(presence.start(), false);
  assert.equal(presence.isReady(), false);
  assert.ok(warnings.length >= 1);
});
