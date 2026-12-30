'use strict';

/* Проверка свободного места на диске перед установкой сборки. */

const fs = require('fs');
const path = require('path');

// Запас на распаковку архивов, временные файлы, логи и сохранения.
const SAFETY_BYTES = 100 * 1024 * 1024;

function formatBytes(bytes) {
  const v = Math.max(0, Number(bytes) || 0);
  if (v >= 1024 ** 3) {
    const gb = (v / 1024 ** 3).toFixed(2).replace('.', ',');
    return `${gb.replace(/,?0+$/, '')} ГБ`;
  }
  return `${Math.max(1, Math.round(v / 1024 ** 2))} МБ`;
}

/** Сколько байт ещё нужно скачать: файлы с адресом, которых нет на месте нужного размера. */
function pendingBytes(files) {
  let sum = 0;
  for (const f of files || []) {
    if (!f || !f.url) continue;
    const need = Number(f.size);
    if (!Number.isFinite(need) || need <= 0) continue;
    let have = -1;
    try { have = fs.statSync(f.path).size; } catch (_) { /* файла ещё нет */ }
    if (have !== need) sum += need;
  }
  return sum;
}

function nearestExistingDir(dir) {
  let probe = path.resolve(dir || '.');
  for (;;) {
    if (fs.existsSync(probe)) return probe;
    const parent = path.dirname(probe);
    if (parent === probe) return probe;
    probe = parent;
  }
}

/**
 * Проверяет, хватает ли места для neededBytes + запаса.
 * Возвращает { ok, free, required, dir, unknown }.
 */
function ensureFreeSpace(dir, neededBytes, { safetyBytes = SAFETY_BYTES, statfs = null } = {}) {
  const probe = nearestExistingDir(dir);
  let st;
  try {
    st = (statfs || fs.statfsSync)(probe);
  } catch (_) {
    return { ok: true, free: 0, required: 0, dir: probe, unknown: true };
  }
  const free = Number(st && st.bavail) * Number(st && st.bsize);
  const required = Math.max(0, Math.round(Number(neededBytes) || 0)) + safetyBytes;
  if (!Number.isFinite(free)) return { ok: true, free: 0, required, dir: probe, unknown: true };
  return { ok: free >= required, free, required, dir: probe, unknown: false };
}

function diskSpaceError(info) {
  const err = new Error(
    `Недостаточно места на диске (${info.dir}): нужно около ${formatBytes(info.required)}, ` +
    `свободно ${formatBytes(info.free)}. Освободите место и нажмите «Играть» снова.`
  );
  err.code = 'DISK_SPACE';
  err.title = 'Недостаточно места на диске';
  err.hint = 'Освободите место на диске или выберите другую папку игры в настройках и повторите попытку.';
  return err;
}

module.exports = { SAFETY_BYTES, formatBytes, pendingBytes, nearestExistingDir, ensureFreeSpace, diskSpaceError };
