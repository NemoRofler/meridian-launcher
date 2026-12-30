'use strict';

/* Minecraft 1.21.1 + NeoForge: план установки, загрузка, установка NeoForge,
   проверка целостности, сборка аргументов запуска и запуск процесса игры. */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const {
  fetchJson, fetchText, downloadMany, downloadToFile, sha1File, fileSize,
  isAborted, abortError, removeFile
} = require('./download');

const MC_VERSION = '1.21.1';
const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const RESOURCES_URL = 'https://resources.download.minecraft.net';
const NEOFORGE_MAVEN = 'https://maven.neoforged.net/releases';
const NEOFORGE_METADATA_URL = `${NEOFORGE_MAVEN}/net/neoforged/neoforge/maven-metadata.xml`;

function gamePaths(gameDir) {
  return {
    gameDir,
    versionsDir: path.join(gameDir, 'versions'),
    librariesDir: path.join(gameDir, 'libraries'),
    assetsDir: path.join(gameDir, 'assets'),
    indexesDir: path.join(gameDir, 'assets', 'indexes'),
    objectsDir: path.join(gameDir, 'assets', 'objects'),
    cacheDir: path.join(gameDir, 'meridian-cache')
  };
}

function vanillaJsonPath(gameDir) {
  return path.join(gamePaths(gameDir).versionsDir, MC_VERSION, `${MC_VERSION}.json`);
}

function vanillaJarPath(gameDir) {
  return path.join(gamePaths(gameDir).versionsDir, MC_VERSION, `${MC_VERSION}.jar`);
}

function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, typeof data === 'string' ? data : JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/* ------------------------------ Правила ---------------------------------- */

function currentOsName() {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'osx';
  return 'linux';
}

function archMatches(want) {
  const ours = process.arch;
  if (want === 'x86') return ours === 'ia32';
  if (want === 'x86_64' || want === 'amd64' || want === 'x64') return ours === 'x64';
  return want === ours;
}

function ruleMatches(rule, features) {
  if (rule.os) {
    if (rule.os.name && rule.os.name !== currentOsName()) return false;
    if (rule.os.version) {
      try { if (!new RegExp(rule.os.version).test(os.release())) return false; } catch (_) { /* ignore */ }
    }
    if (rule.os.arch && !archMatches(rule.os.arch)) return false;
  }
  if (rule.features) {
    for (const [key, value] of Object.entries(rule.features)) {
      if (Boolean(features[key]) !== Boolean(value)) return false;
    }
  }
  return true;
}

function evaluateRules(rules, features = {}) {
  if (!rules || !rules.length) return true;
  let allowed = false;
  for (const rule of rules) {
    if (ruleMatches(rule, features)) allowed = rule.action === 'allow';
  }
  return allowed;
}

/* --------------------------- Версия Minecraft ---------------------------- */

/** Скачивает официальный version json 1.21.1 по манифесту Mojang и сохраняет его локально. */
async function fetchVanillaVersion(gameDir, { signal } = {}) {
  if (isAborted(signal)) throw abortError();
  const manifest = await fetchJson(MANIFEST_URL, { signal });
  const entry = (manifest.versions || []).find((v) => v.id === MC_VERSION);
  if (!entry || !entry.url) throw new Error(`В манифесте Mojang не найдена версия ${MC_VERSION}`);
  const text = await fetchText(entry.url, { signal });
  if (entry.sha1) {
    const actual = crypto.createHash('sha1').update(text, 'utf8').digest('hex');
    if (actual !== entry.sha1) throw new Error('Файл версии Minecraft повреждён (не совпала контрольная сумма)');
  }
  let versionJson;
  try { versionJson = JSON.parse(text); } catch (_) { throw new Error('Некорректный JSON версии Minecraft'); }
  writeJsonFile(vanillaJsonPath(gameDir), text);
  return versionJson;
}

/** Берёт локальный version json 1.21.1 или скачивает его. */
async function ensureVanillaVersion(gameDir, { signal } = {}) {
  const local = readJsonFile(vanillaJsonPath(gameDir));
  if (local && local.id === MC_VERSION && Array.isArray(local.libraries)) return local;
  return fetchVanillaVersion(gameDir, { signal });
}

/** Загружает индекс ресурсов (assets index) локально или из сети. */
async function ensureAssetIndex(gameDir, vanillaJson, { signal } = {}) {
  const info = vanillaJson.assetIndex;
  if (!info || !info.id) return null;
  const p = gamePaths(gameDir);
  const localFile = path.join(p.indexesDir, `${info.id}.json`);
  let raw = null;
  try {
    if (fileSize(localFile) === info.size) raw = fs.readFileSync(localFile, 'utf8');
  } catch (_) { raw = null; }
  if (!raw) {
    raw = await fetchText(info.url, { signal, timeoutMs: 60000 });
  }
  if (info.sha1) {
    const actual = crypto.createHash('sha1').update(raw, 'utf8').digest('hex');
    if (actual !== info.sha1) throw new Error('Индекс ресурсов Minecraft повреждён');
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch (_) { throw new Error('Некорректный индекс ресурсов Minecraft'); }
  if (!fs.existsSync(localFile) || fileSize(localFile) !== info.size) {
    fs.mkdirSync(path.dirname(localFile), { recursive: true });
    fs.writeFileSync(localFile, raw, 'utf8');
  }
  return parsed;
}

/** Собирает список файлов ванильного Minecraft (клиент, библиотеки, ресурсы, конфиг логов). */
function buildVanillaFilePlan(gameDir, vanillaJson, assetIndexJson) {
  const p = gamePaths(gameDir);
  const files = new Map();
  const add = (file) => {
    const key = file.path.toLowerCase();
    if (!files.has(key)) files.set(key, file);
  };

  for (const lib of vanillaJson.libraries || []) {
    if (!evaluateRules(lib.rules, {})) continue;
    const art = lib.downloads && lib.downloads.artifact;
    if (art && art.url) {
      add({
        kind: 'library', name: art.path, path: path.join(p.librariesDir, art.path),
        url: art.url, sha1: art.sha1, size: art.size
      });
    }
    if (lib.downloads && lib.downloads.classifiers && lib.natives && lib.natives[currentOsName()]) {
      const classifier = String(lib.natives[currentOsName()]).replace('${arch}', process.arch === 'x64' ? '64' : '32');
      const c = lib.downloads.classifiers[classifier];
      if (c && c.url) {
        add({
          kind: 'native', name: c.path, path: path.join(p.librariesDir, c.path),
          url: c.url, sha1: c.sha1, size: c.size
        });
      }
    }
  }

  const client = vanillaJson.downloads && vanillaJson.downloads.client;
  if (client && client.url) {
    add({
      kind: 'client', name: `${MC_VERSION}.jar`, path: vanillaJarPath(gameDir),
      url: client.url, sha1: client.sha1, size: client.size
    });
  }

  const assetIndex = vanillaJson.assetIndex;
  if (assetIndex && assetIndex.url) {
    add({
      kind: 'assetIndex', name: `indexes/${assetIndex.id}.json`,
      path: path.join(p.indexesDir, `${assetIndex.id}.json`),
      url: assetIndex.url, sha1: assetIndex.sha1, size: assetIndex.size
    });
    const objects = (assetIndexJson && assetIndexJson.objects) || {};
    for (const [assetName, obj] of Object.entries(objects)) {
      if (!obj || !obj.hash) continue;
      const hash = String(obj.hash);
      add({
        kind: 'asset', name: assetName,
        path: path.join(p.objectsDir, hash.slice(0, 2), hash),
        url: `${RESOURCES_URL}/${hash.slice(0, 2)}/${hash}`,
        sha1: hash, size: obj.size
      });
    }
  }

  const logCfg = vanillaJson.logging && vanillaJson.logging.client && vanillaJson.logging.client.file;
  if (logCfg && logCfg.url) {
    add({
      kind: 'logConfig', name: logCfg.id,
      path: path.join(p.assetsDir, 'log_configs', logCfg.id),
      url: logCfg.url, sha1: logCfg.sha1, size: logCfg.size
    });
  }

  return [...files.values()];
}

/* ------------------------------- NeoForge -------------------------------- */

async function resolveNeoForgeVersion(preferred, { signal } = {}) {
  const pref = String(preferred || '').trim();
  if (/^21\.1\.\d+$/.test(pref)) return pref;
  const xml = await fetchText(NEOFORGE_METADATA_URL, { signal });
  const versions = [...xml.matchAll(/<version>(21\.1\.\d+)<\/version>/g)].map((m) => m[1]);
  if (!versions.length) throw new Error('Не удалось найти версию NeoForge для Minecraft 1.21.1');
  return versions[versions.length - 1];
}

function neoforgeInstallerUrl(version) {
  return `${NEOFORGE_MAVEN}/net/neoforged/neoforge/${version}/neoforge-${version}-installer.jar`;
}

function neoforgePaths(gameDir, version) {
  const p = gamePaths(gameDir);
  const id = `neoforge-${version}`;
  const libBase = path.join(p.librariesDir, 'net', 'neoforged', 'neoforge', version);
  return {
    id,
    jsonPath: path.join(p.versionsDir, id, `${id}.json`),
    clientJar: path.join(libBase, `neoforge-${version}-client.jar`),
    universalJar: path.join(libBase, `neoforge-${version}-universal.jar`),
    installerJar: path.join(p.cacheDir, `neoforge-${version}-installer.jar`)
  };
}

/** Ищет установленный version json NeoForge (по имени или сканируя папку versions). */
function findNeoForgeVersion(gameDir, version) {
  const np = neoforgePaths(gameDir, version);
  const direct = readJsonFile(np.jsonPath);
  if (direct && direct.id) return { id: direct.id, path: np.jsonPath, json: direct };
  const p = gamePaths(gameDir);
  let dirs = [];
  try { dirs = fs.readdirSync(p.versionsDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { return null; }
  for (const d of dirs) {
    if (!/neoforge/i.test(d.name)) continue;
    const jsonPath = path.join(p.versionsDir, d.name, `${d.name}.json`);
    const json = readJsonFile(jsonPath);
    if (json && json.id && json.inheritsFrom === MC_VERSION) {
      return { id: json.id, path: jsonPath, json };
    }
  }
  return null;
}

function neoforgeEssentialFiles(gameDir, version) {
  const np = neoforgePaths(gameDir, version);
  return [np.clientJar, np.universalJar];
}

function isNeoForgeInstalled(gameDir, version) {
  const found = findNeoForgeVersion(gameDir, version);
  if (!found) return false;
  return neoforgeEssentialFiles(gameDir, version).every((f) => fileSize(f) > 0);
}

/** Запускает установщик NeoForge в режиме --installClient. */
function runNeoForgeInstaller(javaPath, installerJar, gameDir, { version, signal, onLog, onOutput } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(javaPath, ['-Xmx1G', '-jar', installerJar, '--installClient', gameDir], {
        cwd: gameDir,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      reject(new Error(`Не удалось запустить установщик NeoForge: ${err.message}`));
      return;
    }
    let tail = '';
    let settled = false;
    let killedByAbort = false;

    const onAbort = () => {
      killedByAbort = true;
      killProcessTree(child);
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    const handleChunk = (chunk) => {
      const text = String(chunk);
      if (onLog) onLog(text);
      tail = (tail + text).slice(-6000);
      if (onOutput) {
        for (const line of text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          if (/^(Downloading|Extracting|Processor:|Considering|Installing|Patching|Applying|Validating)/i.test(trimmed)) onOutput(trimmed);
        }
      }
    };
    child.stdout.on('data', handleChunk);
    child.stderr.on('data', handleChunk);

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(new Error(`Ошибка запуска установщика NeoForge: ${err.message}`));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      if (killedByAbort) return reject(abortError());
      if (code === 0 && isNeoForgeInstalled(gameDir, version)) return resolve({ ok: true });
      const lastLines = tail.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-6).join(' | ');
      reject(new Error(`Установщик NeoForge завершился с ошибкой${code !== null ? ` (код ${code})` : ''}${lastLines ? `: ${lastLines}` : ''}`));
    });
  });
}

async function ensureNeoForgeInstalled(gameDir, version, javaPath, { signal, onProgress, force } = {}) {
  if (!force && isNeoForgeInstalled(gameDir, version)) return { skipped: true, ...neoforgePaths(gameDir, version) };
  const p = gamePaths(gameDir);
  const np = neoforgePaths(gameDir, version);
  fs.mkdirSync(p.cacheDir, { recursive: true });
  fs.mkdirSync(p.versionsDir, { recursive: true });

  if (onProgress) onProgress({ phase: 'download-installer' });
  if (fileSize(np.installerJar) < 1024 * 1024) {
    await downloadToFile(neoforgeInstallerUrl(version), np.installerJar, { signal, timeoutMs: 120000 });
  }
  if (isAborted(signal)) throw abortError();

  // Установщику NeoForge нужен launcher_profiles.json в папке игры.
  const profilesFile = path.join(gameDir, 'launcher_profiles.json');
  if (!fs.existsSync(profilesFile)) {
    fs.writeFileSync(profilesFile, JSON.stringify({ profiles: {}, settings: {}, version: 3 }, null, 2), 'utf8');
  }

  if (onProgress) onProgress({ phase: 'run-installer' });
  await runNeoForgeInstaller(javaPath, np.installerJar, gameDir, {
    version,
    signal,
    onOutput: (line) => { if (onProgress) onProgress({ phase: 'run-installer', line }); }
  });
  if (!isNeoForgeInstalled(gameDir, version)) {
    throw new Error('После установки NeoForge не найдены необходимые файлы (version json или client/universal jar)');
  }
  return { skipped: false, ...np };
}

/* ------------------------- Проверка и план файлов ------------------------- */

function neoforgeFileList(gameDir, version) {
  const files = [];
  const vanilla = readJsonFile(vanillaJsonPath(gameDir));
  const found = findNeoForgeVersion(gameDir, version);
  if (!vanilla || !found) return files;
  for (const lib of found.json.libraries || []) {
    if (!evaluateRules(lib.rules, {})) continue;
    const art = lib.downloads && lib.downloads.artifact;
    if (art && art.path) {
      files.push({ kind: 'neoforgeLibrary', name: art.path, path: path.join(gamePaths(gameDir).librariesDir, art.path) });
    }
  }
  return files;
}

async function verifyFileList(files, { verifyHashes = true, signal, onProgress, concurrency = 12 } = {}) {
  const bad = [];
  let checked = 0;
  let index = 0;
  const worker = async () => {
    for (;;) {
      if (isAborted(signal)) throw abortError();
      const i = index;
      index += 1;
      if (i >= files.length) return;
      const f = files[i];
      let ok = false;
      const size = fileSize(f.path);
      if (size >= 0 && (!Number.isFinite(f.size) || size === f.size)) {
        if (verifyHashes && f.sha1) {
          try { ok = (await sha1File(f.path)) === f.sha1; } catch (_) { ok = false; }
        } else {
          ok = true;
        }
      }
      if (!ok) bad.push(f);
      checked += 1;
      if (onProgress) onProgress(checked, files.length, f);
    }
  };
  const workers = [];
  const n = Math.max(1, Math.min(concurrency, files.length || 1));
  for (let i = 0; i < n; i += 1) workers.push(worker());
  await Promise.all(workers);
  return { bad, checked };
}

/**
 * Быстрая проверка установки (без сети): есть ли version json, индекс ресурсов,
 * все файлы нужного размера и файлы NeoForge.
 */
function quickCheckInstalled(gameDir, neoforgeVersion) {
  const vanilla = readJsonFile(vanillaJsonPath(gameDir));
  if (!vanilla) return { installed: false, reason: 'minecraft-json' };
  const indexInfo = vanilla.assetIndex;
  let assetIndex = null;
  if (indexInfo) {
    const idxFile = path.join(gamePaths(gameDir).indexesDir, `${indexInfo.id}.json`);
    if (fileSize(idxFile) !== indexInfo.size) return { installed: false, reason: 'asset-index' };
    assetIndex = readJsonFile(idxFile);
    if (!assetIndex) return { installed: false, reason: 'asset-index' };
  }
  const files = buildVanillaFilePlan(gameDir, vanilla, assetIndex);
  for (const f of files) {
    if (fileSize(f.path) !== f.size) return { installed: false, reason: `file:${f.name}` };
  }
  if (!isNeoForgeInstalled(gameDir, neoforgeVersion)) return { installed: false, reason: 'neoforge' };
  const found = findNeoForgeVersion(gameDir, neoforgeVersion);
  const neoLibs = [];
  for (const lib of (found && found.json.libraries) || []) {
    if (!evaluateRules(lib.rules, {})) continue;
    const art = lib.downloads && lib.downloads.artifact;
    if (art && art.path) {
      const p = path.join(gamePaths(gameDir).librariesDir, art.path);
      if (fileSize(p) < 0) return { installed: false, reason: `neoforge-lib:${art.path}` };
      neoLibs.push(p);
    }
  }
  return { installed: true, vanilla, assetIndex, files, neoforge: found, neoLibs };
}

/* --------------------------- Сборка аргументов --------------------------- */

function offlineUuid(nickname) {
  const hash = crypto.createHash('md5').update(`OfflinePlayer:${nickname}`, 'utf8').digest();
  hash[6] = (hash[6] & 0x0f) | 0x30;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function collectArguments(list, features, replacements) {
  const result = [];
  const subst = (str) => String(str).replace(/\$\{([^}]+)\}/g, (_m, key) => (key in replacements ? String(replacements[key]) : ''));
  for (const item of list || []) {
    if (typeof item === 'string') {
      result.push(subst(item));
    } else if (item && typeof item === 'object') {
      if (!evaluateRules(item.rules, features)) continue;
      const values = Array.isArray(item.value) ? item.value : [item.value];
      for (const v of values) if (v !== undefined && v !== null) result.push(subst(v));
    }
  }
  return result.filter((v) => v !== '');
}

function mergeLibraries(vanillaJson, neoforgeJson) {
  const map = new Map();
  for (const lib of vanillaJson.libraries || []) map.set(lib.name, lib);
  for (const lib of neoforgeJson.libraries || []) map.set(lib.name, lib);
  return [...map.values()];
}

/**
 * Формирует команду запуска Minecraft 1.21.1 + NeoForge в офлайн-режиме.
 * Ник берётся из профиля, авторизация Microsoft не требуется.
 */
function buildLaunchCommand({ gameDir, javaPath, profile, settings, neoforgeVersion, launcherVersion }) {
  const p = gamePaths(gameDir);
  const vanilla = readJsonFile(vanillaJsonPath(gameDir));
  if (!vanilla) throw new Error('Не найден version json Minecraft 1.21.1 — требуется установка');
  const neo = findNeoForgeVersion(gameDir, neoforgeVersion);
  if (!neo) throw new Error(`Не найден version json NeoForge ${neoforgeVersion} — требуется установка`);

  const libraries = mergeLibraries(vanilla, neo.json);
  const allowed = libraries.filter((lib) => evaluateRules(lib.rules, {}));
  const classpath = [];
  for (const lib of allowed) {
    let rel = lib.downloads && lib.downloads.artifact && lib.downloads.artifact.path;
    if (!rel) {
      // на случай библиотек без downloads (локальные) — путь из maven-координат
      const parts = String(lib.name || '').split(':');
      if (parts.length >= 3) {
        const [group, artifact, version, classifier] = parts;
        const file = classifier ? `${artifact}-${version}-${classifier}.jar` : `${artifact}-${version}.jar`;
        rel = `${group.replace(/\./g, '/')}/${artifact}/${version}/${file}`;
      }
    }
    if (!rel) continue;
    const full = path.join(p.librariesDir, rel);
    if (!classpath.includes(full)) classpath.push(full);
  }
  const clientJar = vanillaJarPath(gameDir);
  if (!classpath.includes(clientJar)) classpath.push(clientJar);

  const versionId = neo.id;
  const nativesDir = path.join(p.versionsDir, versionId, 'natives');
  fs.mkdirSync(nativesDir, { recursive: true });

  const nickname = String((profile && profile.nickname) || 'Player').trim() || 'Player';
  const memory = Math.min(32, Math.max(2, Math.round(Number(settings && settings.memory) || 4)));
  const uuid = offlineUuid(nickname);
  const features = {
    is_demo_user: false,
    has_custom_resolution: false,
    has_quick_plays_support: false,
    is_quick_play_singleplayer: false,
    is_quick_play_multiplayer: false,
    is_quick_play_realms: false
  };
  const replacements = {
    natives_directory: nativesDir,
    launcher_name: 'MeridianLauncher',
    launcher_version: String(launcherVersion || '1.0.0'),
    classpath: classpath.join(path.delimiter),
    classpath_separator: path.delimiter,
    library_directory: p.librariesDir,
    version_name: versionId,
    game_directory: gameDir,
    assets_root: p.assetsDir,
    assets_index_name: vanilla.assetIndex ? vanilla.assetIndex.id : '17',
    auth_player_name: nickname,
    auth_uuid: uuid,
    auth_access_token: '0',
    auth_session: '0',
    access_token: '0',
    clientid: '',
    auth_xuid: '',
    user_type: 'legacy',
    version_type: neo.json.type || vanilla.type || 'release',
    user_properties: '{}',
    resolution_width: '1280',
    resolution_height: '800',
    quickPlayPath: '',
    quickPlaySingleplayer: '',
    quickPlayMultiplayer: '',
    quickPlayRealms: ''
  };

  const jvmArgs = [`-Xms512M`, `-Xmx${memory}G`];

  const logging = vanilla.logging && vanilla.logging.client;
  if (logging && logging.file) {
    const logFile = path.join(p.assetsDir, 'log_configs', logging.file.id);
    if (fs.existsSync(logFile)) {
      const logArg = collectArguments([logging.argument || '-Dlog4j.configurationFile=${path}'], features, { ...replacements, path: logFile });
      jvmArgs.push(...logArg);
    }
  }

  const jvmFromJson = collectArguments(
    [...((vanilla.arguments && vanilla.arguments.jvm) || []), ...((neo.json.arguments && neo.json.arguments.jvm) || [])],
    features, replacements
  );
  // BootstrapLauncher игнорирует по префиксу имени файла: ванильный client-jar (1.21.1.jar)
  // обязан быть исключён из модулей, иначе возникает конфликт пакетов с модулем minecraft
  // (srg-клиент NeoForge). В version json NeoForge указан ${version_name}.jar, что для
  // стороннего лаунчера не совпадает с именем ванильного jar.
  const ignoreEntry = `-DignoreList=client-extra,${MC_VERSION}.jar`;
  for (let i = 0; i < jvmFromJson.length; i += 1) {
    if (String(jvmFromJson[i]).startsWith('-DignoreList=')) jvmFromJson[i] = ignoreEntry;
  }
  jvmArgs.push(...jvmFromJson);

  const gameArgs = collectArguments(
    [...((vanilla.arguments && vanilla.arguments.game) || []), ...((neo.json.arguments && neo.json.arguments.game) || [])],
    features, replacements
  );
  if (settings && settings.fullscreen) gameArgs.push('--fullscreen');
  else gameArgs.push('--width', '1280', '--height', '800');
  // Тестовый хук: сразу войти в указанный одиночный мир (для проверки скинов в игре).
  const testQuickPlay = process.env.MERIDIAN_TEST_QUICK_PLAY_SINGLEPLAYER;
  if (testQuickPlay) gameArgs.push('--quickPlaySingleplayer', testQuickPlay);

  const args = [...jvmArgs, neo.json.mainClass || vanilla.mainClass, ...gameArgs];
  return {
    command: javaPath,
    args,
    cwd: gameDir,
    versionId,
    nickname,
    uuid,
    offline: true,
    logFile: path.join(gameDir, 'logs', 'meridian-launch.log')
  };
}

/* ------------------------------- Запуск игры ------------------------------ */

function killProcessTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === 'win32' && child.pid) {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
      try { child.kill(); } catch (_) { /* ignore */ }
    });
  } else {
    try { child.kill('SIGTERM'); } catch (_) { /* ignore */ }
  }
}

/**
 * Запускает java с аргументами Minecraft. Возвращает { child, done, getTail, logFile }.
 * onSpawn вызывается после успешного старта процесса, onExit — при завершении.
 */
function spawnGame({ command, args, cwd, logFile, showConsole, onExit, onError }) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  let logStream = null;
  try { logStream = fs.createWriteStream(logFile, { flags: 'w' }); } catch (_) { logStream = null; }
  let recent = '';
  const append = (chunk) => {
    const text = String(chunk);
    if (logStream) logStream.write(text);
    recent = (recent + text).slice(-8000);
  };
  append(`[Meridian] Запуск: ${command}\n[Meridian] Аргументы: ${args.join(' ')}\n\n`);

  let child;
  try {
    child = spawn(command, args, {
      cwd,
      windowsHide: !showConsole,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (err) {
    if (logStream) { try { logStream.end(); } catch (_) { /* ignore */ } }
    if (onError) onError(err);
    return { child: null, getTail: () => recent, logFile };
  }
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.on('error', (err) => {
    append(`[Meridian] Ошибка запуска процесса: ${err.message}\n`);
    if (onError) onError(err);
  });
  child.on('close', (code, signal) => {
    if (logStream) { try { logStream.end(); } catch (_) { /* ignore */ } }
    if (onExit) onExit({ code, signal });
  });
  return { child, getTail: () => recent, logFile };
}

module.exports = {
  MC_VERSION,
  MANIFEST_URL,
  NEOFORGE_MAVEN,
  NEOFORGE_METADATA_URL,
  gamePaths,
  vanillaJsonPath,
  vanillaJarPath,
  readJsonFile,
  writeJsonFile,
  evaluateRules,
  fetchVanillaVersion,
  ensureVanillaVersion,
  ensureAssetIndex,
  buildVanillaFilePlan,
  resolveNeoForgeVersion,
  neoforgeInstallerUrl,
  neoforgePaths,
  findNeoForgeVersion,
  neoforgeEssentialFiles,
  neoforgeFileList,
  isNeoForgeInstalled,
  ensureNeoForgeInstalled,
  verifyFileList,
  quickCheckInstalled,
  offlineUuid,
  mergeLibraries,
  collectArguments,
  buildLaunchCommand,
  killProcessTree,
  spawnGame
};
