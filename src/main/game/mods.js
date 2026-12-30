'use strict';

/* Моды сборки из config/content.json: лаунчер сам скачивает jar-файлы,
   проверяет SHA-1 и удаляет моды, которых больше нет в списке сервера. */

const fs = require('fs');
const path = require('path');

const MANIFEST_NAME = 'mods-manifest.json';

function cacheDirOf(gameDir) {
  return path.join(gameDir, 'meridian-cache');
}

function manifestPath(gameDir) {
  return path.join(cacheDirOf(gameDir), MANIFEST_NAME);
}

/** Имя jar-файла мода: из поля file или из конца адреса загрузки. */
function modFileName(mod) {
  if (!mod || typeof mod !== 'object') return '';
  let name = typeof mod.file === 'string' ? mod.file.trim() : '';
  if (!name && typeof mod.url === 'string' && mod.url) {
    try {
      const last = new URL(mod.url).pathname.split('/').pop() || '';
      name = decodeURIComponent(last);
    } catch (_) { name = ''; }
  }
  name = path.basename(String(name).replace(/\\/g, '/'));
  if (!/\.jar$/i.test(name)) return '';
  return name;
}

function normalizeSha1(value) {
  const sha = String(value || '').trim().toLowerCase();
  return /^[a-f0-9]{40}$/.test(sha) ? sha : '';
}

/** Проверяет список модов из конфига. Возвращает массив текстов ошибок. */
function validateMods(mods) {
  const errors = [];
  if (!Array.isArray(mods)) return errors;
  const seen = new Set();
  for (const mod of mods) {
    if (!mod || typeof mod !== 'object') continue;
    const label = mod.name || mod.id || 'без названия';
    if (!mod.url) continue; // локальный мод без ссылки — не управляется лаунчером
    const file = modFileName(mod);
    if (!file) {
      errors.push(`Мод «${label}»: не удалось определить имя jar-файла (укажите поле "file" или ссылку на .jar)`);
      continue;
    }
    if (seen.has(file.toLowerCase())) {
      errors.push(`Мод «${label}»: файл ${file} уже указан у другого мода`);
    }
    seen.add(file.toLowerCase());
    if (!normalizeSha1(mod.sha1)) {
      errors.push(`Мод «${label}»: не указана или неверна контрольная сумма sha1`);
    }
    if (!/^https?:\/\//i.test(String(mod.url))) {
      errors.push(`Мод «${label}»: ссылка должна начинаться с https://`);
    }
  }
  return errors;
}

/** План загрузки модов: [{ kind:'mod', id, name, path, url, sha1, size }]. */
function buildModsPlan(mods, gameDir) {
  const modsDir = path.join(gameDir, 'mods');
  const files = [];
  for (const mod of Array.isArray(mods) ? mods : []) {
    if (!mod || typeof mod !== 'object' || !mod.url) continue;
    const file = modFileName(mod);
    const sha1 = normalizeSha1(mod.sha1);
    if (!file || !sha1) continue;
    const size = Number(mod.size);
    files.push({
      kind: 'mod',
      id: mod.id || file,
      name: file,
      path: path.join(modsDir, file),
      url: String(mod.url),
      sha1,
      size: Number.isFinite(size) && size > 0 ? size : undefined
    });
  }
  return files;
}

function readManifest(gameDir) {
  try {
    const data = JSON.parse(fs.readFileSync(manifestPath(gameDir), 'utf8'));
    return { files: Array.isArray(data.files) ? data.files.filter((n) => typeof n === 'string') : [] };
  } catch (_) {
    return { files: [] };
  }
}

function writeManifest(gameDir, files) {
  const file = manifestPath(gameDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const names = [...new Set((files || []).map((f) => path.basename(typeof f === 'string' ? f : f.name || '')).filter(Boolean))];
  fs.writeFileSync(file, JSON.stringify({ files: names, updatedAt: Date.now() }, null, 2), 'utf8');
}

/** Моды, которые лаунчер ставил раньше, но которых больше нет в списке сборки. */
function obsoleteMods(gameDir, planFiles) {
  const desired = new Set((planFiles || []).map((f) => path.basename(f.path).toLowerCase()));
  const manifest = readManifest(gameDir);
  return manifest.files
    .filter((name) => !desired.has(String(name).toLowerCase()))
    .map((name) => path.join(gameDir, 'mods', path.basename(name)));
}

/** Удаляет устаревшие моды сборки. Возвращает имена удалённых файлов. */
function removeObsoleteMods(gameDir, planFiles) {
  const removed = [];
  for (const file of obsoleteMods(gameDir, planFiles)) {
    try {
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
        removed.push(path.basename(file));
      }
    } catch (_) { /* файл занят или уже удалён — не критично */ }
  }
  return removed;
}

module.exports = {
  MANIFEST_NAME,
  manifestPath,
  modFileName,
  normalizeSha1,
  validateMods,
  buildModsPlan,
  readManifest,
  writeManifest,
  obsoleteMods,
  removeObsoleteMods
};
