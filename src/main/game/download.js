'use strict';

/* Загрузка файлов с прогрессом, проверкой SHA-1/размера, повторами и отменой. */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function abortError() {
  const err = new Error('Отменено');
  err.code = 'ABORTED';
  return err;
}

function isAborted(signal) {
  return Boolean(signal && signal.aborted);
}

function fileSize(file) {
  try { return fs.statSync(file).size; } catch (_) { return -1; }
}

function sha1File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha1');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function removeFile(file) {
  try { fs.unlinkSync(file); } catch (_) { /* ignore */ }
}

/** GET-запрос с таймаутом и повторами; возвращает Response. */
async function request(url, { signal, retries = 2, timeoutMs = 60000 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (isAborted(signal)) throw abortError();
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
      if (!res.ok) {
        const err = new Error(`Сервер вернул HTTP ${res.status}`);
        err.httpStatus = res.status;
        throw err;
      }
      return { res, cleanup: () => { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); } };
    } catch (err) {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (isAborted(signal)) throw abortError();
      lastErr = err.name === 'AbortError' ? new Error('Превышено время ожидания ответа сервера') : err;
      // 4xx (кроме 408/429) повторять бессмысленно.
      if (err.httpStatus && err.httpStatus >= 400 && err.httpStatus < 500 && ![408, 429].includes(err.httpStatus)) break;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr || new Error('Ошибка сети');
}

async function fetchText(url, { signal, timeoutMs = 30000 } = {}) {
  const { res, cleanup } = await request(url, { signal, timeoutMs });
  try {
    return await res.text();
  } finally {
    cleanup();
  }
}

async function fetchJson(url, { signal, timeoutMs = 30000 } = {}) {
  const text = await fetchText(url, { signal, timeoutMs });
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new Error('Сервер вернул некорректный JSON');
  }
}

/**
 * Скачивает файл в dest. Если файл уже на месте и совпадает по размеру — пропускает.
 * Возвращает { skipped, size }. При ошибке или отмене временный файл удаляется.
 */
async function downloadToFile(url, dest, { sha1, size, force = false, onProgress, onStart, onRetry, signal, timeoutMs = 120000, retries = 2 } = {}) {
  if (!url) throw new Error('Не указан адрес загрузки');
  if (!force) {
    if (Number.isFinite(size) && size >= 0) {
      if (fileSize(dest) === size) return { skipped: true, size };
    } else if (sha1) {
      if (fileSize(dest) >= 0) {
        try {
          if ((await sha1File(dest)) === sha1) return { skipped: true, size: fileSize(dest) };
        } catch (_) { /* перекачаем */ }
      }
    }
  }

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part-${process.pid}`;
  // Убираем незавершённые временные файлы от прошлых запусков (например, после отмены).
  try {
    const dir = path.dirname(dest);
    const prefix = `${path.basename(dest)}.part-`;
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(prefix)) removeFile(path.join(dir, name));
    }
  } catch (_) { /* не критично */ }
  let lastErr = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (isAborted(signal)) throw abortError();
    removeFile(tmp);
    if (onRetry) onRetry(attempt);
    let cleanup = null;
    let fd = null;
    try {
      const req = await request(url, { signal, timeoutMs, retries: 0 });
      const res = req.res;
      cleanup = req.cleanup;
      if (!res.body) throw new Error('Пустой ответ сервера');
      if (onStart) onStart(Number(res.headers.get('content-length')) || 0);
      fd = fs.openSync(tmp, 'w');
      const reader = res.body.getReader();
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (isAborted(signal)) throw abortError();
        fs.writeSync(fd, value);
        total += value.length;
        if (onProgress) onProgress(value.length);
      }
      fs.closeSync(fd);
      fd = null;
      cleanup();
      cleanup = null;

      if (Number.isFinite(size) && size >= 0 && total !== size) {
        throw new Error(`Размер файла не совпадает (ожидалось ${size}, получено ${total})`);
      }
      if (sha1) {
        const actual = await sha1File(tmp);
        if (actual !== sha1) throw new Error('Файл повреждён (не совпала контрольная сумма)');
      }
      try {
        fs.renameSync(tmp, dest);
      } catch (_) {
        removeFile(dest);
        fs.renameSync(tmp, dest);
      }
      return { skipped: false, size: total };
    } catch (err) {
      if (fd !== null) { try { fs.closeSync(fd); } catch (_) { /* ignore */ } }
      if (cleanup) cleanup();
      removeFile(tmp);
      if (isAborted(signal) || err.code === 'ABORTED') throw abortError();
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastErr || new Error('Не удалось скачать файл');
}

/**
 * Параллельная загрузка списка файлов: [{ path, url, sha1, size, kind, label }].
 * Уже существующие файлы нужного размера пропускаются.
 */
async function downloadMany(files, { concurrency = 12, signal, force = false, onBytes, onFile, onSkip, onStart, onReset } = {}) {
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) throw abortError();
    signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  let next = 0;
  let completed = 0;
  let totalFiles = files.length;

  const worker = async () => {
    for (;;) {
      if (controller.signal.aborted) throw abortError();
      const index = next;
      next += 1;
      if (index >= files.length) return;
      const file = files[index];
      try {
        const res = await downloadToFile(file.url, file.path, {
          sha1: file.sha1,
          size: file.size,
          force,
          signal: controller.signal,
          onStart: onStart ? (len) => onStart(file, len) : undefined,
          onRetry: onReset ? () => onReset(file) : undefined,
          onProgress: onBytes ? (delta) => onBytes(delta, file) : undefined
        });
        completed += 1;
        if (res.skipped) { if (onSkip) onSkip(file, completed, totalFiles); }
        else if (onFile) onFile(file, completed, totalFiles, res.size);
      } catch (err) {
        controller.abort();
        throw err;
      }
    }
  };

  try {
    const workers = [];
    const n = Math.max(1, Math.min(concurrency, files.length || 1));
    for (let i = 0; i < n; i += 1) workers.push(worker());
    await Promise.all(workers);
  } finally {
    if (signal) signal.removeEventListener('abort', onOuterAbort);
  }
  return { total: totalFiles, completed };
}

module.exports = {
  abortError,
  isAborted,
  fileSize,
  sha1File,
  removeFile,
  request,
  fetchText,
  fetchJson,
  downloadToFile,
  downloadMany
};
