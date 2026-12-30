'use strict';

/* Сбор логов в один ZIP-архив для отправки администратору:
   лог игры, лог запуска, свежие crash-reports, манифест модов, state.json и info.txt. */

const fs = require('fs');
const path = require('path');
const { createZip } = require('./zip');

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_CRASH_REPORTS = 3;

function readIfFile(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
    return fs.readFileSync(file);
  } catch (_) {
    return null;
  }
}

function infoText(info) {
  const lines = [
    'Meridian Launcher — архив логов',
    `Дата: ${info.date || new Date().toISOString()}`,
    `Версия лаунчера: ${info.version || 'неизвестно'}`,
    `Electron: ${info.electron || 'неизвестно'}`,
    `Система: ${info.platform || process.platform} ${info.arch || process.arch}`,
    `Сборка: ${info.build || 'неизвестно'}`,
    `Игра: Minecraft ${info.minecraft || 'неизвестно'} · ${info.loader || 'NeoForge'} ${info.loaderVersion || ''}`.trim(),
    `Папка игры: ${info.gameDir || 'неизвестно'}`
  ];
  return `${lines.join('\n')}\n`;
}

/** Собирает список файлов архива: [{ name, data }]. Отсутствующие файлы пропускаются. */
function collectLogEntries({ gameDir, userDataDir, info = {} } = {}) {
  const entries = [];
  const add = (zipName, file) => {
    if (!file) return;
    const data = readIfFile(file);
    if (data) entries.push({ name: zipName, data });
  };

  const logsDir = gameDir ? path.join(gameDir, 'logs') : '';
  add('game/latest.log', logsDir && path.join(logsDir, 'latest.log'));
  add('game/meridian-launch.log', logsDir && path.join(logsDir, 'meridian-launch.log'));

  // Самые свежие crash-reports (не больше трёх).
  if (gameDir) {
    const crashDir = path.join(gameDir, 'crash-reports');
    try {
      const files = fs.readdirSync(crashDir)
        .filter((name) => name.toLowerCase().endsWith('.txt'))
        .map((name) => ({ name, mtime: fs.statSync(path.join(crashDir, name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, MAX_CRASH_REPORTS);
      for (const item of files) add(`game/crash-reports/${item.name}`, path.join(crashDir, item.name));
    } catch (_) { /* папки нет — пропускаем */ }
    add('game/mods-manifest.json', path.join(gameDir, 'meridian-cache', 'mods-manifest.json'));
  }
  if (userDataDir) add('launcher/state.json', path.join(userDataDir, 'state.json'));

  entries.unshift({
    name: 'info.txt',
    data: Buffer.from(infoText({ ...info, gameDir: info.gameDir || gameDir || '' }), 'utf8')
  });
  return entries;
}

/** Готовит ZIP с логами: { entries, buffer, files }. */
function exportLogArchive({ gameDir, userDataDir, info = {}, date = new Date() } = {}) {
  const entries = collectLogEntries({ gameDir, userDataDir, info });
  const buffer = createZip(entries, { date });
  return { entries, buffer, files: entries.map((e) => e.name) };
}

module.exports = { collectLogEntries, exportLogArchive };
