'use strict';

/* Java 21 x64: поиск, проверка версии/архитектуры, загрузка и установка JRE от Adoptium. */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { downloadToFile, isAborted, abortError, removeFile } = require('./download');
const { extractZip } = require('./zip');

const JAVA_MAJOR = 21;
const ADOPTIUM_URL = 'https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jre/hotspot/normal/eclipse';

function run(exe, args, timeout = 8000) {
  return new Promise((resolve) => {
    try {
      execFile(exe, args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        resolve({ ok: !err, out: `${stdout || ''}\n${stderr || ''}`, code: err ? err.code : 0 });
      });
    } catch (err) {
      resolve({ ok: false, out: String(err.message || err), code: -1 });
    }
  });
}

function is64BitArch(arch) {
  return ['amd64', 'x86_64', 'x64', 'aarch64', 'arm64'].includes(String(arch || '').toLowerCase());
}

function isX64Arch(arch) {
  return ['amd64', 'x86_64', 'x64'].includes(String(arch || '').toLowerCase());
}

/** Приводит путь к java.exe (поддерживает кавычки, папку, javaw.exe). */
function normalizeJavaExe(input) {
  let p = String(input || '').trim().replace(/^"|"$/g, '');
  if (!p) return '';
  try {
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
      const win = path.join(p, 'bin', 'java.exe');
      if (fs.existsSync(win)) return win;
      const nix = path.join(p, 'bin', 'java');
      if (fs.existsSync(nix)) return nix;
      return win;
    }
  } catch (_) { /* ignore */ }
  if (/javaw\.exe$/i.test(p)) {
    const sibling = path.join(path.dirname(p), 'java.exe');
    if (fs.existsSync(sibling)) return sibling;
  }
  return p;
}

/** Проверяет конкретный java.exe: версию, мажорную версию и разрядность. */
async function inspectJava(file) {
  const exe = normalizeJavaExe(file);
  if (!exe) return null;
  let exists = false;
  try { exists = fs.existsSync(exe) && fs.statSync(exe).isFile(); } catch (_) { exists = false; }
  if (!exists) return null;

  const res = await run(exe, ['-XshowSettings:properties', '-version']);
  const text = res.out || '';
  const versionMatch = text.match(/java\.version\s*=\s*([^\s]+)/) || text.match(/version "([^"]+)"/);
  const archMatch = text.match(/os\.arch\s*=\s*([^\s]+)/);
  const version = versionMatch ? versionMatch[1] : '';
  const arch = archMatch ? archMatch[1] : '';
  const major = version ? (version.startsWith('1.') ? Number(version.split('.')[1]) : Number(version.split(/[.+-]/)[0])) : 0;
  const bits = is64BitArch(arch) ? 64 : (arch ? 32 : 0);
  const compatible = major === JAVA_MAJOR && isX64Arch(arch);
  return {
    found: compatible,
    compatible,
    path: exe,
    version,
    major,
    arch,
    bits,
    reason: compatible ? '' : (version ? (major !== JAVA_MAJOR ? `нужна Java ${JAVA_MAJOR}, найдена Java ${version}` : 'нужна 64-битная Java (x64)') : 'не удалось определить версию Java')
  };
}

function listDirs(root) {
  try {
    return fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(root, d.name));
  } catch (_) {
    return [];
  }
}

/** Собирает список вероятных путей к java.exe: установленная в лаунчере, PATH, JAVA_HOME, Program Files. */
function collectJavaCandidates({ userDataDir, preferredPath } = {}) {
  const candidates = [];
  const add = (p) => {
    const exe = normalizeJavaExe(p);
    if (exe) candidates.push(exe);
  };

  if (preferredPath) add(preferredPath);

  if (userDataDir) {
    const launcherJava = path.join(userDataDir, 'java');
    for (const dir of listDirs(launcherJava)) {
      add(path.join(dir, 'bin', 'java.exe'));
      add(path.join(dir, 'bin', 'java'));
      for (const nested of listDirs(dir)) {
        add(path.join(nested, 'bin', 'java.exe'));
        add(path.join(nested, 'bin', 'java'));
      }
    }
  }

  if (process.env.JAVA_HOME) {
    add(path.join(process.env.JAVA_HOME, 'bin', 'java.exe'));
    add(path.join(process.env.JAVA_HOME, 'bin', 'java'));
  }

  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    const roots = [
      path.join(pf, 'Java'),
      path.join(pf, 'Eclipse Adoptium'),
      path.join(pf, 'Eclipse Foundation'),
      path.join(pf, 'Microsoft'),
      path.join(pf, 'Zulu'),
      path.join(pf, 'Amazon Corretto'),
      path.join(pf, 'BellSoft'),
      path.join(pf, 'Semeru'),
      path.join(pf, 'AdoptOpenJDK'),
      path.join(pf86, 'Java'),
      path.join(pf86, 'Eclipse Adoptium'),
      local ? path.join(local, 'Programs', 'Eclipse Adoptium') : '',
      local ? path.join(local, 'Programs', 'Java') : ''
    ].filter(Boolean);
    for (const root of roots) {
      for (const dir of listDirs(root)) {
        add(path.join(dir, 'bin', 'java.exe'));
      }
    }
    const common = [
      'C:\\Program Files\\Common Files\\Oracle\\Java\\javapath\\java.exe',
      'C:\\Program Files\\Common Files\\Oracle\\Java\\javapath\\javaw.exe'
    ];
    common.forEach(add);
  } else {
    ['/usr/bin/java', '/usr/local/bin/java', '/opt/homebrew/bin/java'].forEach(add);
  }

  return [...new Set(candidates)];
}

/** Ищет через PATH (where/which). */
async function javaFromPath() {
  const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
  const args = process.platform === 'win32' ? ['java.exe'] : ['java'];
  const res = await run(cmd, args, 5000);
  if (!res.ok) return [];
  return res.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map(normalizeJavaExe);
}

/**
 * Находит подходящую Java 21 x64. Возвращает:
 * { found:true, path, version, major, arch, bits, compatible:true } или
 * { found:false, path, version, ..., reason } (path — первая найденная несовместимая Java, если есть).
 */
async function detectJava({ userDataDir, preferredPath, signal } = {}) {
  const candidates = collectJavaCandidates({ userDataDir, preferredPath });
  const pathCandidates = await javaFromPath();
  for (const p of pathCandidates) if (!candidates.includes(p)) candidates.splice(1, 0, p);

  let firstBad = null;
  const seen = new Set();
  for (const exe of candidates) {
    if (isAborted(signal)) throw abortError();
    const key = exe.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const info = await inspectJava(exe);
    if (!info) continue;
    if (info.compatible) return info;
    if (!firstBad) firstBad = info;
  }
  if (firstBad) {
    return {
      found: false,
      compatible: false,
      path: firstBad.path,
      version: firstBad.version,
      major: firstBad.major,
      arch: firstBad.arch,
      bits: firstBad.bits,
      reason: firstBad.reason
    };
  }
  return {
    found: false,
    compatible: false,
    path: '',
    version: '',
    major: 0,
    arch: '',
    bits: 0,
    reason: 'Java 21 не найдена'
  };
}

function findJavaExe(root) {
  const queue = [root];
  let guard = 0;
  while (queue.length && guard < 4000) {
    guard += 1;
    const dir = queue.shift();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'bin') {
          const exe = path.join(full, process.platform === 'win32' ? 'java.exe' : 'java');
          if (fs.existsSync(exe)) return exe;
        }
        queue.push(full);
      }
    }
  }
  return '';
}

/** Скачивает и распаковывает JRE 21 x64 от Adoptium в <userDataDir>/java. */
async function downloadJava({ userDataDir, onProgress, onStage, signal } = {}) {
  const javaRoot = path.join(userDataDir, 'java');
  fs.mkdirSync(javaRoot, { recursive: true });

  // Если Java уже была скачана ранее — используем её, не качая заново.
  const existing = findJavaExe(javaRoot);
  if (existing) {
    const info = await inspectJava(existing);
    if (info && info.compatible) return info;
  }

  const archive = path.join(javaRoot, 'temurin-21-jre-x64.zip');
  const targetDir = path.join(javaRoot, 'temurin-21');
  if (onStage) onStage('Загрузка Java 21 (Adoptium Temurin JRE x64)');
  let total = 0;
  let received = 0;
  await downloadToFile(ADOPTIUM_URL, archive, {
    signal,
    timeoutMs: 120000,
    onStart: (bytes) => { total = bytes; },
    onProgress: (delta) => {
      received += delta;
      if (onProgress) onProgress(delta, total, received);
    }
  });
  if (isAborted(signal)) throw abortError();

  if (onStage) onStage('Распаковка Java 21');
  try {
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.mkdirSync(targetDir, { recursive: true });
    extractZip(archive, targetDir);
  } catch (err) {
    throw new Error(`Не удалось распаковать Java: ${err.message}`);
  } finally {
    removeFile(archive);
  }

  const exe = findJavaExe(targetDir) || findJavaExe(javaRoot);
  if (!exe) throw new Error('В архиве Java не найден java.exe');
  const info = await inspectJava(exe);
  if (!info || !info.compatible) {
    throw new Error(`Установленная Java не подошла: ${(info && info.reason) || 'не удалось проверить версию'}`);
  }
  return info;
}

/** Ищет уже установленную в папке лаунчера Java 21 x64 (без скачивания). */
async function findBundledJava({ userDataDir } = {}) {
  if (!userDataDir) return null;
  const root = path.join(userDataDir, 'java');
  const exe = findJavaExe(root);
  if (!exe) return null;
  const info = await inspectJava(exe);
  return info && info.compatible ? info : null;
}

module.exports = {
  JAVA_MAJOR,
  ADOPTIUM_URL,
  normalizeJavaExe,
  inspectJava,
  detectJava,
  downloadJava,
  findBundledJava,
  collectJavaCandidates
};
