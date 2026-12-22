// @ts-check
/**
 * Модуль локального сохранения «Финансовой фабрики» (N.1–N.2, S.1, S.4, §14).
 * Конверт: { schemaVersion: 2, game, draftPlan, session, settings }.
 * Работает и в обычном браузере (localStorage), и в sandboxed preview с запретом localStorage
 * (SecurityError перехватывается, переход в память страницы с честным сообщением S.4).
 */

export const SAVE_KEY = 'lumen-factory.save.v2';
export const ARCHIVE_KEY = 'lumen-factory.archive.v1';
export const SETTINGS_KEY = 'lumen-factory.settings.v2';
export const SAVE_SCHEMA_VERSION = 2;

export const S4_STORAGE_MESSAGE = 'Не удалось сохранить прогресс. Можно продолжить, но изменения могут не пережить перезагрузку';

const VALID_PHASES = ['overview', 'planning', 'result', 'recovery', 'campaign-summary'];

// Память страницы — резерв на случай недоступности localStorage.
const memoryStore = new Map();
let lastStorageInfo = { persistent: false, mode: 'memory', message: S4_STORAGE_MESSAGE };
let warnedStorageUnavailable = false;

function getLocalStorage() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      // Пробная операция — в некоторых режимах доступ к свойству проходит, но setItem бросает SecurityError.
      return globalThis.localStorage;
    }
  } catch (_err) {
    // Доступ запрещён политикой окружения.
  }
  return null;
}

function safeGetItem(key) {
  const ls = getLocalStorage();
  if (!ls) {
    lastStorageInfo = { persistent: false, mode: 'memory', message: S4_STORAGE_MESSAGE };
    return { value: memoryStore.has(key) ? memoryStore.get(key) : null, fromPersistent: false };
  }
  try {
    const v = ls.getItem(key);
    if (!warnedStorageUnavailable) {
      lastStorageInfo = { persistent: true, mode: 'localStorage', message: 'Прогресс сохраняется локально в этом браузере' };
    }
    return { value: v, fromPersistent: true };
  } catch (_err) {
    lastStorageInfo = { persistent: false, mode: 'memory', message: S4_STORAGE_MESSAGE };
    warnedStorageUnavailable = true;
    return { value: memoryStore.has(key) ? memoryStore.get(key) : null, fromPersistent: false };
  }
}

function safeSetItem(key, value) {
  const ls = getLocalStorage();
  if (!ls) {
    memoryStore.set(key, value);
    lastStorageInfo = { persistent: false, mode: 'memory', message: S4_STORAGE_MESSAGE };
    return false;
  }
  try {
    ls.setItem(key, value);
    if (!warnedStorageUnavailable) {
      lastStorageInfo = { persistent: true, mode: 'localStorage', message: 'Сохранено в браузере' };
    }
    return true;
  } catch (_err) {
    memoryStore.set(key, value);
    lastStorageInfo = { persistent: false, mode: 'memory', message: S4_STORAGE_MESSAGE };
    warnedStorageUnavailable = true;
    return false;
  }
}

function safeRemoveItem(key) {
  memoryStore.delete(key);
  const ls = getLocalStorage();
  if (ls) {
    try { ls.removeItem(key); } catch (_err) { /* память уже очищена */ }
  }
}

/** Доступно ли постоянное сохранение localStorage прямо сейчас. */
export function isPersistentStorageAvailable() {
  const ls = getLocalStorage();
  if (!ls) return false;
  try {
    const testKey = '__lumen_probe__';
    ls.setItem(testKey, '1');
    ls.removeItem(testKey);
    return true;
  } catch (_err) {
    return false;
  }
}

export function getStorageInfo() {
  return { ...lastStorageInfo };
}

/** Строгая проверка целостности конверта сохранения — «половинчатых» месяцев в списке «Продолжить» быть не может. */
export function isValidSaveEnvelope(env) {
  try {
    if (!env || typeof env !== 'object' || env.schemaVersion !== SAVE_SCHEMA_VERSION) return false;
    const g = env.game;
    if (!g || typeof g !== 'object') return false;
    if (typeof g.monthIndex !== 'number' || !Number.isInteger(g.monthIndex) || g.monthIndex < 1) return false;
    const total = typeof g.totalMonths === 'number' ? g.totalMonths : 6;
    if (!Number.isInteger(total) || total < 1 || g.monthIndex > total) return false;
    if (!Array.isArray(g.completedMonthIndices) || !Array.isArray(g.monthReports)) return false;
    if (g.monthReports.length !== g.completedMonthIndices.length) return false;
    // Список завершённых месяцев без дублей:
    if (new Set(g.completedMonthIndices).size !== g.completedMonthIndices.length) return false;
    if (!g.scenarioConfig || typeof g.scenarioConfig !== 'object' || !g.scenarioConfig.start || !g.scenarioConfig.scenario) return false;
    if (typeof g.cashBalance !== 'number' || !Number.isFinite(g.cashBalance)) return false;
    if (typeof g.reserveBalance !== 'number' || !Number.isFinite(g.reserveBalance)) return false;
    if (!VALID_PHASES.includes(g.phase)) return false;
    // При фазе recovery итоговый незакрытый ход должен быть уже записан в monthReports:
    if (g.phase === 'recovery' && !g.completedMonthIndices.includes(g.monthIndex)) return false;
    return true;
  } catch (_err) {
    return false;
  }
}

/**
 * Читает сырое сохранение.
 * Возвращает { status: 'none' | 'valid' | 'corrupt', envelope, persistent, message }.
 */
export function readSavedEnvelope() {
  const { value, fromPersistent } = safeGetItem(SAVE_KEY);
  if (value === null || value === undefined) {
    return { status: 'none', envelope: null, persistent: isPersistentStorageAvailable() };
  }
  try {
    const parsed = JSON.parse(value);
    if (isValidSaveEnvelope(parsed)) {
      return { status: 'valid', envelope: parsed, persistent: fromPersistent };
    }
    return { status: 'corrupt', envelope: null, persistent: fromPersistent };
  } catch (_err) {
    return { status: 'corrupt', envelope: null, persistent: fromPersistent };
  }
}

/** Записывает конверт сохранения (JSON сериализуется заранее — если не сериализуется, состояние не трогается). */
export function writeSavedEnvelope({ game, draftPlan, session, settings }) {
  const payload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: new Date().toISOString(),
    game,
    draftPlan: draftPlan || null,
    session: session || {},
    settings: settings || {},
  };
  let json;
  try {
    json = JSON.stringify(payload);
  } catch (_err) {
    lastStorageInfo = { persistent: false, mode: lastStorageInfo.mode, message: S4_STORAGE_MESSAGE };
    return { ok: false, persistent: false, savedAt: null };
  }
  const persistent = safeSetItem(SAVE_KEY, json);
  return {
    ok: true,
    persistent,
    savedAt: payload.savedAt,
    message: persistent ? 'Сохранено в браузере' : S4_STORAGE_MESSAGE,
  };
}

export function removeSavedEnvelope() {
  safeRemoveItem(SAVE_KEY);
}

export function writeInterfaceSettings(settings) {
  try {
    safeSetItem(SETTINGS_KEY, JSON.stringify(settings || {}));
  } catch (_err) { /* хранилище недоступно — настройки останутся в памяти */ }
}

export function readInterfaceSettings() {
  try {
    const { value } = safeGetItem(SETTINGS_KEY);
    if (!value) return null;
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_err) {
    return null;
  }
}

/** Локальный архив только итоговых показателей завершённых партий (без имён и личных данных). */
export function readCampaignArchive() {
  try {
    const { value } = safeGetItem(ARCHIVE_KEY);
    if (!value) return [];
    const arr = JSON.parse(value);
    return Array.isArray(arr) ? arr.filter(x => x && typeof x === 'object').slice(0, 12) : [];
  } catch (_err) {
    return [];
  }
}

export function appendCampaignArchive(entry) {
  const arr = [entry, ...readCampaignArchive()].slice(0, 12);
  try { safeSetItem(ARCHIVE_KEY, JSON.stringify(arr)); } catch (_err) { /* локально недоступно */ }
  return arr;
}

export function clearCampaignArchive() {
  safeRemoveItem(ARCHIVE_KEY);
}
