'use strict';

/* Понятные сообщения об ошибках запуска и установки. */

function describeError(err) {
  const msg = err && err.message ? err.message : String(err);
  const code = err && err.code;
  if (code === 'DISK_SPACE') return msg;
  if (code === 'ENOSPC') return `Недостаточно места на диске (${msg})`;
  if (code === 'EACCES' || code === 'EPERM') return `Нет доступа к папке игры или файлам (${msg})`;
  if (code === 'ENOTDIR') return `Папка игры указана неверно (${msg})`;
  return msg;
}

function extractErrorLine(tail) {
  const lines = String(tail || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/ERROR|FATAL|Exception|Error:|Caused by|EXCEPTION_ACCESS_VIOLATION/i.test(lines[i])) return lines[i].slice(0, 220);
  }
  const last = lines[lines.length - 1];
  return last ? last.slice(0, 220) : '';
}

// Правила распознавания частых сбоев. Проверяются по тексту ошибки и хвосту лога.
const RULES = [
  {
    test: /OutOfMemoryError|Java heap space|GC overhead limit exceeded|Could not reserve enough space|insufficient memory/i,
    title: 'Не хватает оперативной памяти',
    hint: 'Увеличьте объём ОЗУ для игры в настройках лаунчера (например, до 6 ГБ) и закройте лишние программы.'
  },
  {
    test: /UnsupportedClassVersionError|compiled by a more recent version of the Java Runtime|requires Java 21|Unsupported class file major version/i,
    title: 'Нужна Java 21',
    hint: 'Укажите в настройках Java 21 x64 или нажмите «Играть» и выберите вариант со скачиванием Java в папку лаунчера.'
  },
  {
    test: /ModLoadingException|Missing or unsupported mandatory dependencies|Incompatible mods found|ModResolutionException|Failure during mod loading|LoadingFailedException/i,
    title: 'Ошибка загрузки модов',
    hint: 'Нажмите «Проверить и исправить файлы» в настройках. Если ошибка осталась, список модов сборки на сервере несовместим — сообщите администратору.'
  },
  {
    test: /EXCEPTION_ACCESS_VIOLATION|EXCEPTION_STACK_OVERFLOW|A fatal error has been detected by the Java Runtime|hs_err_pid/i,
    title: 'Игра аварийно завершилась',
    hint: 'Обновите драйвер видеокарты и попробуйте уменьшить объём ОЗУ в настройках. Подробности — в логе игры.'
  },
  {
    test: /Could not find or load main class|ClassNotFoundException|NoClassDefFoundError|ClassNotFoundException|Invalid or corrupt jarfile/i,
    title: 'Повреждены файлы сборки',
    hint: 'Нажмите «Проверить и исправить файлы» в настройках — лаунчер скачает повреждённые файлы заново.'
  },
  {
    test: /Недостаточно места|ENOSPC|no space left on device/i,
    title: 'Недостаточно места на диске',
    hint: 'Освободите место на диске или выберите другую папку игры в настройках.'
  },
  {
    test: /Не удалось запустить Java|Не найден java\.exe|spawn \S+ ENOENT|ENOENT.*java/i,
    title: 'Не удалось запустить Java',
    hint: 'Проверьте путь к Java 21 x64 в настройках или нажмите «Найти» / переустановите Java через лаунчер.'
  },
  {
    test: /UnknownHostException|ConnectException|Connection refused|timed out|Превышено время ожидания|ENOTFOUND|EAI_AGAIN|ECONNRESET|socket hang up|HTTP 5\d\d|Сервер вернул HTTP/i,
    title: 'Проблема с подключением к интернету',
    hint: 'Проверьте подключение к сети и повторите попытку. Если помогает VPN или прокси — временно отключите их.'
  }
];

/** Возвращает { title, hint } для известного сбоя или null. */
function analyzeFailure({ tail = '', error = '' } = {}) {
  const text = `${error || ''}\n${tail || ''}`;
  if (!text.trim()) return null;
  for (const rule of RULES) {
    if (rule.test.test(text)) return { title: rule.title, hint: rule.hint };
  }
  return null;
}

/** Заголовок и подсказка для ошибки установки/запуска (исключение в основном процессе). */
function describeFailure(err) {
  const text = describeError(err);
  const known = analyzeFailure({ error: `${text}\n${err && err.code ? err.code : ''}` });
  return {
    title: (err && err.title) || (known && known.title) || 'Не удалось выполнить запуск',
    message: text,
    hint: (err && err.hint) || (known && known.hint) || ''
  };
}

module.exports = { describeError, extractErrorLine, analyzeFailure, describeFailure };
