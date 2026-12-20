// @ts-check
/**
 * Песочница (9.3 промта и SPEC, 00-preflight: длительность песочницы 3–12 месяцев).
 *
 * Что может настроить игрок (у каждого поля есть разумный диапазон, единица измерения и подсказка):
 * 1. durationMonths — длина игры (3–12 мес., целое) → game.totalMonths и scenario.durationMonths;
 * 2. initialRawKits — исходный запас сырья (0–200 комплектов, целое) → start.rawMaterials и учётная стоимость этого запаса
 *    по выбранной цене сырья (`initialRawKits × materialPrice`); начальный капитал владельца пересчитывается по фактическим активам
 *    (`cashBalance + rawInventoryValue`), поэтому ни копейки «из воздуха» и сводка «Финансовое положение» сходится;
 * 3. baseDemand — базовый спрос покупателей (20–150 ламп в месяц, целое) → `demand.baseDemand` в формуле спроса движка;
 * 4. materialPrice — цена материала для новых закупок (3–10 УЕ за комплект) → `material.basePrice`, `start.materialPriceCurrent`
 *    и `production.baseUnitCostBeforeDefect` (стоимость сырья на лампу + 4 УЕ прямых выплат — на этот ориентир ориентируются предупреждения о цене ниже себестоимости);
 * 5. paymentDelayMonths — задержка (отсрочка) оплаты клиентами (1–3 месяца, целое) → `paymentTerms.deferMonths` (срок оплаты отложенной доли счетов);
 * 6. rentMonthly — стоимость аренды / постоянные расходы в месяц (150–600 УЕ в месяц) → `economy.fixedCostMonthly`;
 * 7. eventsMode — наличие событий: 'fixed' (фиксированный учебный список по месяцам), 'random' (случайный порядок из открытого списка из 12 карт по seed)
 *    или 'none' (без карточек событий вообще).
 *
 * Дополнительно (приватность и воспроизводимость):
 * - seed песочницы (целое 1..1 000 000, по умолчанию 7 777) — делает случайные события и факт спроса воспроизводимыми при том же seed;
 * - необязательная подпись эксперимента `companyLabel` (необязательное название мастерской, ≤ 40 символов, только локально, без личных данных).
 *   Какие именно признаки личных данных отклоняются машинно и почему: email, URL-адреса, телефонные номера (7 и более цифр), даты рождения в виде дд.мм.гггг,
 *   слова «паспорт», «снилс», «инн» и длинные числовые коды, а также HTML-скобки `<`/`>`. ФИО, адрес или никнейм, записанные обычными словами,
 *   мы не пытаемся «угадывать» нейросетью или профилировать человека (SPEC п.3 — никаких функций слежения за пользователем): вместо этого игроку прямо сказано
 *   не указывать личные данные и предлагается вымышленное условное название, а по умолчанию используется нейтральное «Мастерская «Люмен»».
 *
 * Формулы расчёта спроса, производства, прибыли, налога и учёта НЕ меняются — меняются только числовые параметры сценария.
 */

import { createBaseConfig } from './baseConfig.js';
import { getStandardEventsByMonth, getSandboxEventCatalog } from './events.js';
import { assertValidScenario } from './validateScenario.js';
import { prepareMonth } from '../domain/resolveMonth.js';
import { assertInvariants } from '../domain/invariants.js';
import { drawUnitFloat } from '../domain/rng.js';
import { clone, round2 } from '../domain/math.js';

export const SANDBOX_DISCLAIMERS = {
  conditionalExperiment: 'Все параметры песочницы условные и предназначены для учебного эксперимента — это не прогноз рынка и не обещание прибыли или заранее известного результата.',
  privacy: 'Не указывайте в названии мастерской личные данные (ФИО, телефон, адрес, email и т. п.). Поле подписи необязательно, хранится только локально в вашем браузере и ограничено по длине.',
  localOnly: 'Подпись мастерской и прогресс песочницы сохраняются только локально на этом устройстве и никуда не отправляются.',
  educationOnly: 'Учебная симуляция. Не является финансовой, инвестиционной, юридической, бухгалтерской или налоговой консультацией.',
};

export const SANDBOX_DEFAULTS = Object.freeze({
  durationMonths: 6,
  initialRawKits: 80,
  baseDemand: 75,
  materialPrice: 5,
  paymentDelayMonths: 1,
  rentMonthly: 350,
  eventsMode: 'fixed',
  seed: 7777,
  companyLabel: '',
});

export const SANDBOX_EVENTS_MODE_OPTIONS = Object.freeze([
  { value: 'fixed', label: 'Фиксированные учебные события по месяцам (порядок известен заранее)', hint: 'В каждом месяце берутся карточки из известного учебного списка: месяцы 1–6 идут как в Стандартном режиме, месяцы 7–12 повторяют тот же цикл заново (для 12 месяцев получается два круга по 6 известных карточек).' },
  { value: 'random', label: 'Случайные события из открытого списка по seed (порядок зависит от seed)', hint: 'Из 12 заранее известных нейтральных карточек каталога песочницы для каждого месяца выбирается одна карточка по seed (две одинаковые карточки не выпадают подряд в соседних месяцах). Список всех 12 возможных карточек открыт игроку.' },
  { value: 'none', label: 'Без событий (в каждом месяце 0 карточек событий)', hint: 'Карточки событий полностью отключены: активный список карточек каждого месяца пуст. При этом обычная неопределённость факта спроса внутри диапазона ±10% от центра в модели спроса остаётся (она воспроизводится по seed песочницы и к карточкам не относится).' },
]);

/**
 * Спецификации всех полей песочницы — используются одновременно и UI-формой, и валидатором (не может разойтись «что в форме» и «что проверяется»).
 */
export const SANDBOX_FIELD_SPECS = Object.freeze([
  {
    key: 'durationMonths',
    label: 'Длина игры',
    type: 'number',
    inputMode: 'numeric',
    min: 3,
    max: 12,
    step: 1,
    integer: true,
    unit: 'месяцев (мес.)',
    defaultValue: SANDBOX_DEFAULTS.durationMonths,
    hint: 'Целое число от 3 до 12 месяцев. После месяца с этим номером игра переходит на экран итогов кампании (не возникает «13 из 12» или «7 из 6»).',
  },
  {
    key: 'initialRawKits',
    label: 'Исходный запас сырья',
    type: 'number',
    inputMode: 'numeric',
    min: 0,
    max: 200,
    step: 1,
    integer: true,
    unit: 'комплектов сырья на складе (1 комплект = 1 начатая лампа)',
    defaultValue: SANDBOX_DEFAULTS.initialRawKits,
    hint: 'Целое число от 0 до 200 комплектов сырья на складе в начале месяца 1. Каждый комплект израсходуется на одну начатую лампу. Сырьё уже лежит на складе (уже куплено до старта): его учётная стоимость посчитается как «исходный запас × цена материала» (например, 80 × 5 = 400 УЕ), а капитал владельца на старте станет равен деньгам 2 400 УЕ плюс стоимость сырья на складе. Денег на счету в начале игры остаётся 2 400 УЕ (резерв 300 УЕ — внутри них).',
  },
  {
    key: 'baseDemand',
    label: 'Базовый спрос покупателей',
    type: 'number',
    inputMode: 'numeric',
    min: 20,
    max: 150,
    step: 1,
    integer: true,
    unit: 'ламп в месяц (шт./мес.)',
    defaultValue: SANDBOX_DEFAULTS.baseDemand,
    hint: 'Целое число от 20 до 150 ламп в месяц — базовая точка спроса при цене лампы 20 УЕ, качестве 50 баллов и репутации 70. Реальный спрос умножается на множители вашей цены, качества, репутации, рекламы, событий и колебания ±10%, но продажи не могут быть больше готовых ламп у вас на складе (и базовый предел оборудования 100 ламп/мес. никуда не исчезает).',
  },
  {
    key: 'materialPrice',
    label: 'Цена материала (комплекта сырья)',
    type: 'number',
    inputMode: 'decimal',
    min: 3,
    max: 10,
    step: 0.5,
    integer: false,
    unit: 'УЕ за комплект сырья (УЕ/компл.)',
    defaultValue: SANDBOX_DEFAULTS.materialPrice,
    hint: 'Число от 3 до 10 УЕ за комплект (привычный шаг 0,5 УЕ: 3; 3,5; …; 10). Эта цена задаёт цену текущего месяца 1 для новых закупок сырья и меняет предел себестоимости лампы до брака (цена сырья + 4 УЕ прямых выплат на каждую начатую лампу — при базе 5 УЕ это 9 УЕ). Запас сырья, уже лежащий на складе, в последующих месяцах не переоценивается задним числом.',
  },
  {
    key: 'paymentDelayMonths',
    label: 'Задержка оплаты клиентами (отсрочка отложенных счетов)',
    type: 'number',
    inputMode: 'numeric',
    min: 1,
    max: 3,
    step: 1,
    integer: true,
    unit: 'месяцев задержки',
    defaultValue: SANDBOX_DEFAULTS.paymentDelayMonths,
    hint: 'Целое число от 1 до 3 месяцев — через сколько месяцев после месяца отгрузки покупатели оплачивают отложенную долю выручки (30% выручки при стандартных условиях; остальные 70% по-прежнему приходят сразу при отгрузке). Минимум — 1 месяц, потому что это отложенные счета («потом»), а не оплата в момент продажи.',
  },
  {
    key: 'rentMonthly',
    label: 'Стоимость аренды (постоянные расходы мастерской в месяц)',
    type: 'number',
    inputMode: 'numeric',
    min: 150,
    max: 600,
    step: 10,
    integer: false,
    unit: 'УЕ в месяц (УЕ/мес.)',
    defaultValue: SANDBOX_DEFAULTS.rentMonthly,
    hint: 'Сумма от 150 до 600 УЕ в месяц (привычный шаг 10 УЕ). Это постоянные расходы на аренду и базовые нужды мастерской: они начисляются каждый месяц в одинаковом размере независимо от того, выпустили вы 0 ламп или 100 и сколько продали.',
  },
  {
    key: 'eventsMode',
    label: 'Наличие событий',
    type: 'select',
    min: undefined,
    max: undefined,
    values: SANDBOX_EVENTS_MODE_OPTIONS.map(o => o.value),
    options: clone(SANDBOX_EVENTS_MODE_OPTIONS),
    unit: 'режим выбора карточек событий (один из 3 вариантов списка)',
    defaultValue: SANDBOX_DEFAULTS.eventsMode,
    hint: 'Выберите «Фиксированные учебные события» (повторяемый учебный порядок), «Случайные события из открытого списка» (порядок зависит от seed песочницы из 12 заранее известных карт) или «Без событий» (0 карточек во все месяцы).',
  },
  {
    key: 'seed',
    label: 'Ключ повторяемости (seed песочницы)',
    type: 'number',
    inputMode: 'numeric',
    min: 1,
    max: 1_000_000,
    step: 1,
    integer: true,
    unit: 'целое число (1–1 000 000)',
    defaultValue: SANDBOX_DEFAULTS.seed,
    hint: 'Целое число от 1 до 1 000 000. Один и тот же seed вместе с теми же настройками и теми же вашими решениями даёт точно такие же карточки событий и точно такой же фактический спрос внутри диапазона ±10%.',
  },
  {
    key: 'companyLabel',
    label: 'Необязательная подпись вашей мастерской',
    type: 'text',
    min: 0,
    max: 40,
    maxLength: 40,
    optional: true,
    unit: 'текстовая подпись (необязательно, до 40 знаков)',
    defaultValue: SANDBOX_DEFAULTS.companyLabel,
    hint: 'Необязательное поле: можно оставить пустым (тогда остаётся «Мастерская «Люмен»»). Если вписываете название — придумайте вымышленное (например, «Северный свет»), до 40 символов. Не пишите ФИО, телефон, email, адрес или другие личные данные. Подпись хранится только локально в браузере и никуда не отправляется.',
  },
]);

export const SANDBOX_RESET_BUTTON = Object.freeze({
  id: 'sandbox-reset-defaults',
  label: 'Восстановить стандартные настройки',
  shortLabel: 'Сбросить к стандартным',
  ariaLabel: 'Восстановить стандартные настройки песочницы (как в исходном сценарии)',
  action: 'reset-sandbox-to-defaults',
});

/** Стандартные настройки песочницы — отдельная функция возвращает свежую копию, которую безопасно менять. */
export function getSandboxDefaults() {
  return clone(SANDBOX_DEFAULTS);
}

/** Обработчик отдельной кнопки «Восстановить стандартные настройки»: сбрасывает ВСЕ параметры к стандартным (и подпись к пустой строке). */
export function resetSandboxSettingsToDefaults() {
  return clone(SANDBOX_DEFAULTS);
}

export function getSandboxFieldSpecs() {
  return clone(SANDBOX_FIELD_SPECS);
}

/**
 * Проверка необязательной подписи мастерской на безопасную длину, отсутствие скриптов/HTML и явных цифровых/контактных идентификаторов личных данных.
 * Пустая строка (или только пробелы) — допустима и означает «без подписи, остаётся Мастерская «Люмен»».
 */
export function validateSandboxCompanyLabel(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: '', errors: [] };
  if (typeof raw !== 'string') return { ok: false, value: '', errors: ['Подпись мастерской должна быть текстом'] };
  const errors = [];
  if (raw.length > 40) errors.push('Подпись мастерской должна быть не длиннее 40 символов');
  if (raw.trim().length > 40) errors.push('Введённая подпись без учёта крайних пробелов должна быть не длиннее 40 символов');
  const s = raw.trim();
  if (s.length === 0) return { ok: errors.length === 0, value: '', errors };

  if (/[<>]/.test(raw)) {
    errors.push('В подписи нельзя использовать угловые скобки < или > (мастерская не принимает HTML-код)');
  }
  if (/[\u0000-\u001f\u007f]/.test(raw)) {
    errors.push('Подпись не должна содержать служебных управляющих символов или переносов строк');
  }
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(raw)) {
    errors.push('Похоже на адрес электронной почты — не указывайте личные данные (email) в названии компании');
  }
  if (/https?:\/\/|www\.|\.ru\b|\.com\b|\.net\b/i.test(raw)) {
    errors.push('В подписи не должно быть ссылок или адресов сайтов');
  }
  if (/паспорт|снилс|\bинн\b|пенсионн|водительск/i.test(raw)) {
    errors.push('В подписи не должно быть упоминаний документов, удостоверяющих личность (паспорт, ИНН, СНИЛС и т. п.)');
  }
  // Телефонные и длинные цифровые коды: последовательности из 7+ цифр (с пробелами/скобами/дефисами между группами по 2–5 цифр — телефоны):
  const digitOnlyCount = (raw.match(/\d/g) || []).length;
  if (/\d{7,}/.test(raw) || (/[+(]|\+\d/.test(raw) && digitOnlyCount >= 7) || (/\d[-\s()]\d/.test(raw) && digitOnlyCount >= 7) || /\d{10,}/.test(raw)) {
    errors.push('Подпись содержит длинную последовательность цифр, похожую на номер телефона или номер документа — введите только условное название без личных данных');
  }
  if (/\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/.test(raw)) {
    errors.push('Подпись содержит дату (похоже на дату рождения) — не указывайте личные данные');
  }
  return { ok: errors.length === 0, value: errors.length === 0 ? s : s, errors };
}

function parseUserNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (t === '' || t === '-' || t === '+' || t === '−') return NaN;
    if (!/^-?\d+([.,]\d+)?$/.test(t)) return NaN;
    const v = Number(t.replace(',', '.'));
    return Number.isFinite(v) ? v : NaN;
  }
  return NaN;
}

/**
 * Проверяет настройки песочницы. Принимает частичный объект поверх стандартных значений (как форма с настройками по умолчанию).
 * Возвращает { ok, valid, errors, warnings, settings } — `settings` является нормализованной копией (целые поля — числа, companyLabel без крайних пробелов).
 */
export function validateSandboxSettings(rawSettings = {}) {
  const input = (rawSettings && typeof rawSettings === 'object') ? rawSettings : {};
  const errors = [];
  const warnings = [];

  if (rawSettings !== undefined && rawSettings !== null && typeof rawSettings !== 'object') {
    errors.push('Настройки песочницы должны быть объектом значений полей');
  }

  // Алиасы из естественных формулировок 9.3, на случай если UI передаёт дружелюбные названия ключей:
  const aliasMap = {
    gameLengthMonths: 'durationMonths',
    lengthMonths: 'durationMonths',
    duration: 'durationMonths',
    initialStock: 'initialRawKits',
    initialRawStock: 'initialRawKits',
    initialStockKits: 'initialRawKits',
    startingRawMaterials: 'initialRawKits',
    baseDemandUnits: 'baseDemand',
    demand: 'baseDemand',
    baseMaterialPrice: 'materialPrice',
    materialCost: 'materialPrice',
    materialPricePerKit: 'materialPrice',
    deferMonths: 'paymentDelayMonths',
    paymentDelay: 'paymentDelayMonths',
    delayMonths: 'paymentDelayMonths',
    fixedCostMonthly: 'rentMonthly',
    rentCostMonthly: 'rentMonthly',
    rent: 'rentMonthly',
    fixedCosts: 'rentMonthly',
    events: 'eventsMode',
    hasEvents: 'eventsMode',
    workshopName: 'companyLabel',
    customName: 'companyLabel',
    name: 'companyLabel',
  };
  const merged = { ...SANDBOX_DEFAULTS };
  for (const spec of SANDBOX_FIELD_SPECS) {
    let raw = undefined;
    if (Object.prototype.hasOwnProperty.call(input, spec.key)) {
      raw = input[spec.key];
    } else {
      const aliasKey = Object.keys(aliasMap).find(k => aliasMap[k] === spec.key && Object.prototype.hasOwnProperty.call(input, k));
      if (aliasKey) raw = input[aliasKey];
    }

    if (spec.type === 'select') {
      const v = raw === undefined ? spec.defaultValue : raw;
      if (!spec.values.includes(v)) {
        errors.push(`${spec.label} (${spec.key}): выберите одно из значений ${spec.values.join(', ')} (получено «${String(v)}»)`);
      } else {
        merged[spec.key] = v;
      }
      continue;
    }

    if (spec.type === 'text') {
      const res = validateSandboxCompanyLabel(raw === undefined ? spec.defaultValue : raw);
      if (!res.ok) for (const e of res.errors) errors.push(`${spec.label} (${spec.key}): ${e}`);
      else merged[spec.key] = res.value;
      continue;
    }

    const val = raw === undefined ? spec.defaultValue : parseUserNumber(raw);
    if (!Number.isFinite(val)) {
      errors.push(`${spec.label} (${spec.key}): введите конечное число от ${spec.min} до ${spec.max} ${spec.unit} (пустое значение или текст без числа не допускаются)`);
      continue;
    }
    if (val < spec.min || val > spec.max) {
      errors.push(`${spec.label} (${spec.key}): значение ${val} выходит за разумный диапазон от ${spec.min} до ${spec.max} ${spec.unit}`);
      continue;
    }
    if (spec.integer && !Number.isInteger(val)) {
      errors.push(`${spec.label} (${spec.key}): значение ${val} должно быть целым числом без дробной части (от ${spec.min} до ${spec.max})`);
      continue;
    }
    merged[spec.key] = spec.integer ? val : round2(val);
  }

  // Дополнительная защита понятия «наличие событий» от смешанных типов (boolean true/false — дружелюбно переводим? Лучше строго явный режим, но ошибка понятная):
  // Приведение в merged происходит только выше — никакого молчаливого исправления вышедших за предел значений (пользователь видит ошибку и исправляет сам, 5.3).

  return {
    ok: errors.length === 0,
    valid: errors.length === 0,
    errors,
    warnings,
    settings: clone(merged),
  };
}

export function assertValidSandboxSettings(settings) {
  const r = validateSandboxSettings(settings);
  if (!r.ok) {
    const err = new Error('INVALID_SANDBOX_SETTINGS: ' + r.errors.join('; '));
    err.code = 'INVALID_SANDBOX_SETTINGS';
    err.errors = r.errors;
    throw err;
  }
  return true;
}

/**
 * Детерминированное построение `eventsByMonth` для всех месяцев 1..durationMonths по выбранному `eventsMode`.
 * Чистая функция: не зависит от времени, DOM и Math.random — только от `settings` и списков карточек.
 */
export function buildSandboxEventsByMonth(settingsInput) {
  const s = validateSandboxSettings(settingsInput).settings;
  const out = {};
  if (s.eventsMode === 'none') {
    for (let m = 1; m <= s.durationMonths; m++) out[m] = [];
    return out;
  }

  if (s.eventsMode === 'fixed') {
    const stdByMonth = getStandardEventsByMonth();
    for (let m = 1; m <= s.durationMonths; m++) {
      const cycleMonth = ((m - 1) % 6) + 1; // 1..6 и далее снова 1..6 при длине > 6 мес.
      out[m] = (stdByMonth[cycleMonth] || []).map(card => {
        const c = clone(card);
        c.baseCardId = card.id;
        c.id = `${card.id}-in-m${m}`; // уникальный ID экземпляра карточки в eventsByMonth (Прил. D); шаблон — в baseCardId
        c.months = [m];
        c.appearanceCondition = `Месяц ${m} песочницы — фиксированный учебный цикл событий (${cycleMonth}-я позиция цикла из 6 месяцев)`;
        c.positionOrChanceText = `Фиксировано в цикле: карточка месяца ${m} задана списком песочницы (вероятность 100% при включённых событиях режима 'fixed')`;
        return c;
      });
    }
    return out;
  }

  // eventsMode === 'random': детерминированный выбор из открытого каталога (12 карт), без одинаковой карточки в соседних месяцах
  const catalog = getSandboxEventCatalog();
  let prevId = null;
  for (let m = 1; m <= s.durationMonths; m++) {
    const u = drawUnitFloat(s.seed, m, 505); // канал 505 — выбор карточки песочницы (отдельный от спроса 202)
    let idx = Math.min(catalog.length - 1, Math.floor(u * catalog.length));
    let card = catalog[idx];
    if (card && card.id === prevId && catalog.length > 1) {
      idx = (idx + 1) % catalog.length;
      card = catalog[idx];
    }
    prevId = card ? card.id : null;
    if (!card) { out[m] = []; continue; }
    const chosen = clone(card);
    chosen.baseCardId = card.id; // неизменный ID карточки-шаблона из открытого каталога (один шаблон может попасться в разных месяцах — но не подряд)
    chosen.id = `${card.id}-in-m${m}`; // уникальный ID конкретной карточки месяца m в eventsByMonth (Прил. D)
    chosen.months = [m];
    chosen.appearanceCondition = `Месяц ${m} песочницы — выбран из открытого списка из ${catalog.length} карт по seed ${s.seed}`;
    chosen.positionOrChanceText = `Детерминированная выборка из ${catalog.length} равновероятно предлагаемых карт каталога (фиксировано при создании партии из пары seed = ${s.seed}, месяц = ${m}; повтор одной и той же карты в соседних месяцах исключён правилом переноса на следующую)`;
    chosen.seedRuleText = `Индекс карточки = floor(hash(seed=${s.seed}, step=${m}, salt=505) / 2^32 × ${catalog.length}); если индекс совпал с карточкой месяца ${m - 1}, берётся следующий по порядку в каталоге с переносом по кругу — сценарий сохраняется в снимке и не меняется при повторном открытии`;
    out[m] = [chosen];
  }
  return out;
}

/**
 * Собирает самодостаточную валидную `scenarioConfig` песочницы с сохранёнными в снимке значениями настроек игрока.
 */
export function buildSandboxConfig(settingsInput = {}) {
  assertValidSandboxSettings(settingsInput);
  const s = validateSandboxSettings(settingsInput).settings;
  const cfg = createBaseConfig();

  // Песочница — учебный эксперимент с уже знакомыми инструментами: все инструменты открыты с 1-го месяца (прямо объявлено в правилах),
  // чтобы на длине игры от 3 месяцев можно было исследовать обслуживание, обучение и кредит, а не ждать месяца 4–5.
  cfg.tools = {
    maintenanceFromMonth: 1,
    trainingFromMonth: 1,
    loanFromMonth: 1,
    loanPreviewFromMonth: 1,
  };

  cfg.demand.baseDemand = s.baseDemand;
  cfg.demand.noiseShare = 0.10; // заявленный в правилах песочницы предел колебания спроса ±10% вокруг центра

  cfg.material.basePrice = round2(s.materialPrice);
  cfg.start.materialPriceCurrent = round2(s.materialPrice);
  cfg.start.rawMaterials = s.initialRawKits;
  cfg.start.rawInventoryValue = round2(s.initialRawKits * round2(s.materialPrice));
  cfg.start.finishedGoods = 0;
  cfg.start.finishedInventoryValue = 0;
  // Деньги и резерв внутри них остаются стандартными Прил. A (2 400 УЕ, из которых 300 УЕ — метка резерва):
  // меняется исходный складской запас сырья, поэтому капитал владельца честно считаем по реальным активам:
  cfg.start.cashBalance = 2400;
  cfg.start.reserveBalance = 300;

  cfg.economy.fixedCostMonthly = round2(s.rentMonthly);
  cfg.economy.initialOwnerCapital = round2(cfg.start.cashBalance + cfg.start.rawInventoryValue + cfg.start.finishedInventoryValue);
  cfg.production.baseUnitCostBeforeDefect = round2(round2(s.materialPrice) * (cfg.material.materialPerLamp || 1) + (cfg.production.directCostPerStarted ?? 4));
  // Трудовой лимит песочницы на уровне 120 ламп/мес. — только чтобы карточка дополнительной смены (`ev-sb-labor-overtime`,
  // +20 к мощности оборудования) реально поднимала доступный потолок выпуска до 120 при явной доплате 50 УЕ.
  // Базовая мощность оборудования (`baseCapacity`) остаётся ровно 100 ламп/мес.: без такой карточки потолок обычного месяца
  // равен min(100, 120) = 100 лампам и меняется только иным условием самого оборудования (`capacityDelta`).
  cfg.production.laborCapacity = 120;

  cfg.paymentTerms.deferMonths = s.paymentDelayMonths;
  cfg.paymentTerms.immediateShare = 0.70; // доля сразу при отгрузке 70% (меняем именно задержку оплаты — 30% отложенной доли)

  const eventsByMonth = buildSandboxEventsByMonth(s);
  const modeOpt = SANDBOX_EVENTS_MODE_OPTIONS.find(o => o.value === s.eventsMode);

  cfg.scenario = {
    id: 'sandbox-experiment',
    modeKey: 'sandbox',
    gameMode: 'sandbox',
    title: 'Песочница',
    name: 'Песочница',
    description: 'Режим свободного учебного эксперимента: параметры мастерской «Люмен» задаёт сам игрок в заранее ограниченных учебных рамках. Это условные значения для опыта, а не прогноз рынка.',
    durationMonths: s.durationMonths,
    seed: s.seed,
    product: clone(cfg.product),
    hintsLevel: 'short',
    isMarketForecast: false,
    conditionalParametersOnly: true,
    eventsByMonth,
    sandboxEventsMode: s.eventsMode,
    sandboxEventsCatalog: s.eventsMode === 'random'
      ? getSandboxEventCatalog()
      : (s.eventsMode === 'fixed' ? getStandardEventsByMonth() : getSandboxEventCatalog()),
    noRandomEvents: s.eventsMode === 'none',
    sandboxSettings: clone(s),
    customCompanyLabel: s.companyLabel || null,
    companyLabelStoredLocallyOnly: true,
    localOnlyStorage: true,
    collectingPersonalData: false,
    fixedEventsByConfig: s.eventsMode === 'fixed',
    disclaimers: clone(SANDBOX_DISCLAIMERS),
    learningGoals: [
      'Понять, как выбранные игроком параметры сценария меняют спрос, запасы, постоянные расходы, кассу и прибыль — при неизменных формулах модели.',
      'Проверить устойчивость стратегии при разной длине периода (3–12 месяцев) и разной величине задержки оплаты клиентов.',
      'Отличить условный учебный эксперимент от рыночного прогноза реального бизнеса.',
    ],
    toolsOverviewText: 'В песочнице все инструменты открыты с месяца 1, чтобы их можно было исследовать на любой выбранной вами длине игры (от 3 до 12 месяцев): обслуживание (модуль 80 УЕ, поле плана 0 или 80), обучение (модуль 100 УЕ, поле плана 0 или 100, эффект на брак со следующего месяца), заём 600 УЕ (3 месяца, 2% в месяц на остаток долга, необязателен).',
    eventsOverviewText: modeOpt ? modeOpt.label : 'По выбранному режиму',
    demandOverviewText: `Центр спроса задаётся параметром «Базовый спрос» = ${s.baseDemand} ламп при цене 20 УЕ; колебание факта спроса в месяце — в пределах ±10% от центрального ориентира (воспроизводимо по seed = ${s.seed}).`,
  };

  assertValidScenario(cfg);
  return cfg;
}

/**
 * Полный текст блока «Правила этого режима» песочницы (показывается до старта и в сводке параметров).
 */
export function buildSandboxRulesBlock(cfg) {
  const s = cfg.scenario.sandboxSettings;
  const fixedPct = Math.round((cfg.paymentTerms.immediateShare ?? 0.7) * 1000) / 10;
  const defPct = round2(100 - fixedPct);
  const labelLine = s.companyLabel
    ? `Локальная подпись эксперимента игрока: «${s.companyLabel}» (только подпись для игрока, хранится локально вместе с игрой; официальное имя мастерской во всех расчётах — Мастерская «Люмен»).`
    : 'Подпись эксперимента не задана (поле было необязательным) — в игре используется стандартное название Мастерская «Люмен».';
  const modeOpt = SANDBOX_EVENTS_MODE_OPTIONS.find(o => o.value === s.eventsMode);
  const lines = [
    'Примечание к мощности песочницы: предел базового оборудования — 100 ламп/мес., а трудовой лимит цеха с возможной дополнительной сменой рассчитан до 120 ламп/мес. Поэтому в обычный месяц выпуск не выше 100 ламп (предел мощности станков), а в месяц события «Дополнительная смена на полировке металла» при выборе бригады (доплата 50 УЕ) потолок выпуска повышается до 120 ламп — но всё равно не выше фактически доступного сырья.',
    `Режим «Песочница» — длина игры: ${s.durationMonths} мес. (месяцы 1–${s.durationMonths}, после завершения месяца ${s.durationMonths} открывается сводка итогов).`,
    `Исходный запас сырья на складе: ${s.initialRawKits} комплектов (на ${cfg.start.rawInventoryValue} УЕ по цене материала ${s.materialPrice} УЕ/компл.). Деньги на счету на старте: ${cfg.start.cashBalance} УЕ, в том числе под меткой резерва внутри этих денег ${cfg.start.reserveBalance} УЕ (не прибавка). Начальный капитал владельца: ${cfg.economy.initialOwnerCapital} УЕ.`,
    `Базовый спрос: ${s.baseDemand} ламп в месяц (при базовой цене лампы ${cfg.demand.basePrice} УЕ, качестве 50 и репутации 70); неопределённость факта спроса внутри месяца — ±10% вокруг центра (повторяемо по seed = ${s.seed}).`,
    `Цена материала (комплекта сырья): ${s.materialPrice} УЕ/компл. для новых закупок стартового периода. Ориентир себестоимости лампы до учёта брака: ${cfg.production.baseUnitCostBeforeDefect} УЕ (сырьё ${s.materialPrice} УЕ + прямые выплаты ${cfg.production.directCostPerStarted} УЕ на начатую лампу). Предел мощности базового оборудования: ${cfg.production.baseCapacity} ламп/мес., вместимость склада сырья: ${cfg.warehouse.rawCapacity} компл.`,
    `Задержка оплаты клиентами: ${s.paymentDelayMonths} мес. — ${fixedPct} % выручки приходит сразу при отгрузке, а оставшиеся ${defPct} % оплачиваются счетами в AR с поступлением через ${s.paymentDelayMonths} мес. после отгрузки.`,
    `Стоимость аренды (постоянные расходы): ${s.rentMonthly} УЕ в месяц.`,
    `Наличие событий: ${modeOpt ? modeOpt.label : s.eventsMode}. ${modeOpt ? modeOpt.hint : ''}`,
    cfg.scenario.toolsOverviewText,
    `Налог в модели — учебное упрощение: ${Math.round(cfg.economy.taxRate * 1000) / 10} % от положительной прибыли до налога в том же месяце.`,
    labelLine,
    SANDBOX_DISCLAIMERS.conditionalExperiment,
    SANDBOX_DISCLAIMERS.privacy,
    SANDBOX_DISCLAIMERS.educationOnly,
  ];
  return {
    title: 'Правила этого режима (Песочница)',
    modeKey: 'sandbox',
    lines,
    text: lines.join('\n'),
  };
}

/**
 * Создаёт начальное состояние игры песочницы (`game`) по настройкам игрока (и готовую конфигурацию, сохранённую в game.scenarioConfig).
 */
export function createSandboxGame(settingsInput = {}, options = {}) {
  const cfg = options.cfg ? clone(options.cfg) : buildSandboxConfig(settingsInput);
  assertValidScenario(cfg);
  const s = cfg.scenario.sandboxSettings || validateSandboxSettings(settingsInput).settings;
  const seed = s.seed ?? cfg.scenario.seed;

  const game = {
    schemaVersion: 2,
    scenarioId: cfg.scenario.id,
    gameMode: 'sandbox',
    monthIndex: 1,
    totalMonths: s.durationMonths,
    durationMonths: s.durationMonths,
    phase: 'overview',
    ...clone(cfg.start),
    trainingLevel: 0,
    debtAccounts: [],
    receivables: [],
    payables: [],
    incomingDeliveries: [],
    completedMonthIndices: [],
    resolvedTurnIds: [],
    processedTransactionIds: [],
    ownerContributions: 0,
    monthReports: [],
    journalEntries: [
      {
        id: 'j-sandbox-created',
        kind: 'system',
        monthIndex: 1,
        periodLabel: `Месяц 1 из ${s.durationMonths}`,
        title: 'Создана песочница с условными параметрами эксперимента',
        shortSummary: `Длина ${s.durationMonths} мес., сырьё ${s.initialRawKits} компл., спрос базовый ${s.baseDemand}, цена сырья ${s.materialPrice} УЕ, отсрочка ${s.paymentDelayMonths} мес., аренда ${s.rentMonthly} УЕ/мес., события: ${s.eventsMode}. Это учебный эксперимент, не прогноз рынка.`,
        relatedTerms: ['Песочница', 'Спрос', 'Резерв'],
      },
    ],
    recoveryRecords: [],
    rngSeed: seed,
    seed,
    rngStep: 0,
    initialCashSnapshot: cfg.start.cashBalance,
    toolsAvailable: clone(cfg.tools),
    hintsLevel: 'short',
    scenarioConfig: clone(cfg), // полный снимок конфигурации и настроек песочницы
    sandboxSettingsSnapshot: clone(s), // неизменяемые настройки, с которыми партия началась (для честного повтора и сравнения)
    customWorkshopLabel: s.companyLabel || null, // необязательная локальная подпись (не передаётся наружу, хранится только в локальном сейве)
    companyLabelStorageScope: 'local-only',
    noRandomEvents: s.eventsMode === 'none', // включает пустой список событий на месяц для режима 'none' (проверено ядром resolveEventsForMonth)
    modeRulesSummary: buildSandboxRulesBlock(cfg).lines.slice(),
  };

  assertInvariants(game, cfg);
  const prepared = prepareMonth(game, cfg);
  assertInvariants(prepared, cfg);
  return prepared;
}

/**
 * Честное повторное прохождение песочницы: по сохранённому снимку настроек (или свежим настройкам).
 */
export function restartSandboxWithSameSettings(game) {
  const savedSettings = game.sandboxSettingsSnapshot || game.scenarioConfig?.scenario?.sandboxSettings || SANDBOX_DEFAULTS;
  return createSandboxGame(savedSettings);
}
