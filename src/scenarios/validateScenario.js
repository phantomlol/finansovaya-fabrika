// @ts-check
/**
 * Валидатор сценария и конфигурации партии (§3.4, §9.3, Приложение D, G.2).
 * Проверяет диапазоны и типы параметров scenarioConfig, уникальность ID карточек, белый список реальных ключей эффектов
 * (SUPPORTED_EFFECT_KEYS) и согласованность стартового капитала с реальными стартовыми активами (без денег из воздуха).
 *
 * Модуль чистый: ничего не меняет во входном объекте и не обращается к DOM/localStorage.
 */

import { SUPPORTED_EFFECT_KEYS } from '../domain/eventModifiers.js';
import { round2 } from '../domain/math.js';

/**
 * Разумные пределы значений учебного сценария (Приложение D: «доля моментальной оплаты от 0 до 1, ставка от 0 до разумного
 * установленного предела, длина сценария — положительное целое число, идентификаторы уникальны»).
 */
export const SCENARIO_SAFETY_BOUNDS = {
  taxRateMax: 0.5,               // условный учебный налог — максимум 50% от прибыли до налога
  loanMonthlyRateMax: 0.2,       // учебный заём — максимум 20% в месяц на остаток основного долга
  loanTermMaxMonths: 24,         // срок займа — целое от 1 до 24 месяцев
  deferMonthsMax: 12,            // отсрочка оплаты клиентами — целое от 1 до 12 месяцев (ядро использует Math.max(1, deferMonths))
  noiseShareMax: 0.5,            // шум спроса — предел самой функции computeDemandForecast: [0, 0,5] (±50%)
  maxDemandCapLimit: 5000,       // потолок спроса месяца — не более 5000 шт. (не «бессмысленные значения», 8.1)
  baseDemandMax: 2000,           // базовый спрос — 0..2000 шт.
  baseCapacityMax: 5000,         // мощность месяца — целое 1..5000 шт.
  warehouseRawMax: 5000,         // склад сырья — целое 1..5000 компл.
  maxPriceCeiling: 10000,        // верхний технический предел поля цены в конфигурации — не выше 10 000 УЕ
  fixedCostMax: 50000,           // постоянные расходы месяца — 0..50 000 УЕ
  materialPriceMax: 1000,        // цена комплекта сырья — (0; 1000] УЕ
  priceMultiplierBounds: [0.1, 5],   // ценовой множитель min/max (чтобы диапазон спроса не вырождался в 0/∞)
  minDurationMonths: 1,
  maxDurationMonths: 12,         // длина учебной кампании/песочницы в рамках проекта — от 1 до 12 месяцев (песочница ограничена 3–12)
};

const NUMERIC_EFFECT_RULES = {
  demandMultiplier: [0.05, 10],
  demandAddUnits: [-500, 500],
  materialPriceMultiplier: [0.1, 10],
  materialPriceDelta: [-100, 100],
  materialPriceNextMonthMultiplier: [0.1, 10],
  supplierDelayFraction: [0, 0.8],          // в ядре delayFrac ограничен Math.min(0.8, ...) — карточка не должна обещать больше!
  capacityDelta: [-500, 500],
  defectAdd: [-0.3, 0.3],                   // доля (−30 п.п. … +30 п.п.), в партии итоговый брак всё равно зажат в 0–30%
  extraExpense: [0, 100000],                // прочий разовый расход по карточке (не отрицательный «подарок» под видом расхода)
  damageFinishedUnits: [0, 1000],
  reputationDelta: [-100, 100],
  delayMonths: [1, 12],                     // перенос счетов — целое число месяцев (проверяется отдельно)
  delayReceivablesUpTo: [0, 100000],
  delayReceivablesShare: [0, 1],            // доля счетов с наступившим сроком (0..1!)
  partialDuePaymentShare: [0, 1],           // доля наступивших счетов, которую клиенты платят сейчас (0..1)
  maintenanceDiscountPercent: [0, 100],
  supplierCreditFeePercent: [0, 100],
  maintenanceSkipExtraExpense: [0, 100000],
  maintenanceSkipConditionLoss: [0, 100],
  volumeDiscountMinKits: [1, 100000],
  volumeDiscountUnitPrice: [0.01, 1000],
  altMaterialPriceExtra: [-50, 200],        // доплата за комплект альтернативного сырья (УЕ); важно: само НАЛИЧИЕ ключа включает альтернативный канал!
  altMaterialDefectAdd: [0, 0.3],
  earlyPaymentDiscountPercent: [0, 50],
  earlyPaymentMaxSum: [0, 1000000],
  extraOrderQty: [0, 1000],
  extraOrderUnitPrice: [0.01, 5000],
  competitorReferencePrice: [0.1, 5000],
};

const NON_PLAIN_EFFECT_KEYS = new Set(['supplierTerms', 'competitorName', 'offersTraining', 'conditionalReputationBonus']);
const INTEGER_EFFECT_KEYS = new Set(['delayMonths', 'damageFinishedUnits', 'volumeDiscountMinKits', 'extraOrderQty']);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isNonEmptyStr(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

function isFiniteIn(v, lo, hi) {
  return typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
}

function isNonNegInt(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

/**
 * Проверка словаря `effects` (карточки или её варианта) на допустимые ключи, типы и диапазоны.
 * @param {any} effects
 * @param {string} where — путь для читаемого сообщения об ошибке
 * @param {string[]} problems — массив, в который складываются найденные нарушения
 */
export function validateEffectsObject(effects, where, problems = []) {
  if (effects === undefined) return problems; // отсутствие поля effects равнозначно пустому {}
  if (!isPlainObject(effects)) {
    problems.push(`${where}.effects должен быть объектом параметров эффекта`);
    return problems;
  }
  for (const key of Object.keys(effects)) {
    const val = effects[key];
    if (!SUPPORTED_EFFECT_KEYS.includes(key)) {
      problems.push(`${where}.effects содержит неподдерживаемый движком ключ «${key}» — игроку нельзя показывать обещание, которого нет в расчёте`);
      continue;
    }
    if (NUMERIC_EFFECT_RULES[key]) {
      const [lo, hi] = NUMERIC_EFFECT_RULES[key];
      if (!isFiniteIn(val, lo, hi)) {
        problems.push(`${where}.effects.${key} = ${String(val)} вне допустимого конечного диапазона [${lo}; ${hi}]`);
        continue;
      }
      if (INTEGER_EFFECT_KEYS.has(key) && !Number.isInteger(val)) {
        problems.push(`${where}.effects.${key} должен быть целым числом (получено ${val})`);
      }
      continue;
    }
    if (!NON_PLAIN_EFFECT_KEYS.has(key)) {
      problems.push(`${where}.effects: ключ «${key}» не описан в таблице проверок валидатора`);
      continue;
    }
    if (key === 'supplierTerms' && val !== 'immediate' && val !== 'credit-1m') {
      problems.push(`${where}.effects.supplierTerms должен быть 'immediate' или 'credit-1m', получено «${String(val)}»`);
    }
    if (key === 'competitorName' && !isNonEmptyStr(val)) {
      problems.push(`${where}.effects.competitorName должен быть непустой строкой вымышленного конкурента`);
    }
    if (key === 'offersTraining' && typeof val !== 'boolean') {
      problems.push(`${where}.effects.offersTraining должен быть булевым значением true/false`);
    }
    if (key === 'conditionalReputationBonus') {
      if (!isPlainObject(val)) {
        problems.push(`${where}.effects.conditionalReputationBonus должен быть объектом условий {minQuality, maxUnmetShare, bonus}`);
      } else {
        if (val.minQuality !== undefined && !isFiniteIn(val.minQuality, 0, 100)) problems.push(`${where}: minQuality вне 0..100`);
        if (val.maxUnmetShare !== undefined && !isFiniteIn(val.maxUnmetShare, 0, 1)) problems.push(`${where}: maxUnmetShare вне 0..1`);
        if (val.bonus !== undefined && !isFiniteIn(val.bonus, -50, 50)) problems.push(`${where}: bonus условного отзыва вне −50..50`);
      }
    }
  }
  return problems;
}

/**
 * Проверка одной карточки события.
 * Принятое правило безопасности карточек с вариантами: базовый `effects` такой карточки должен быть пустым (`{}` или отсутствовать),
 * чтобы эффект не применялся поверх выбранного варианта независимо от выбора игрока (computeMonthEffects мёрджит `{...base, ...ov}`).
 */
export function validateScenarioEvent(ev, where, problems = []) {
  if (!isPlainObject(ev)) {
    problems.push(`${where} должен быть объектом карточки события`);
    return problems;
  }
  if (!isNonEmptyStr(ev.id)) problems.push(`${where} обязан иметь непустую строковую id`);
  if (!isNonEmptyStr(ev.title)) problems.push(`${where} (${String(ev.id || '?')}) обязан иметь понятное title`);
  const desc = ev.description || ev.summary || ev.ruleText;
  if (!isNonEmptyStr(desc) || desc.trim().length < 20) {
    problems.push(`${where} (${String(ev.id || '?')}) обязан иметь содержательное description с объяснением правила (не меньше 20 символов)`);
  }
  if (ev.enabled !== undefined && typeof ev.enabled !== 'boolean') {
    problems.push(`${where}.enabled должен быть true/false, если задан`);
  }
  if (ev.months !== undefined) {
    if (!Array.isArray(ev.months) || !ev.months.every(m => Number.isInteger(m) && m >= 1 && m <= 12)) {
      problems.push(`${where}.months должен быть массивом целых номеров месяцев 1..12`);
    }
  }
  validateEffectsObject(ev.effects, where, problems);

  if (ev.options !== undefined) {
    if (!Array.isArray(ev.options) || ev.options.length < 2) {
      problems.push(`${where}.options должен быть массивом не менее чем из 2 вариантов выбора`);
    } else {
      const values = new Set();
      ev.options.forEach((opt, oi) => {
        const op = `${where}.options[${oi}]`;
        if (!isPlainObject(opt)) {
          problems.push(`${op} должен быть объектом варианта {value, label, description, effects}`);
          return;
        }
        if (!isNonEmptyStr(opt.value)) problems.push(`${op}.value должен быть непустой строкой`);
        else if (values.has(opt.value)) problems.push(`${where}.options: повторяющееся value «${opt.value}» у вариантов карточки`);
        else values.add(opt.value);

        if (!isNonEmptyStr(opt.label)) problems.push(`${op} обязан иметь непустую подпись label для кнопки/радиокнопки`);
        const oDesc = opt.description || opt.effectNote || opt.hint;
        if (!isNonEmptyStr(oDesc) || oDesc.trim().length < 10) {
          problems.push(`${op} обязан иметь понятное description (цену и смысл выбора — не меньше 10 символов)`);
        }
        validateEffectsObject(opt.effects, op, problems);
      });
      if (ev.defaultOption !== undefined && !values.has(ev.defaultOption)) {
        problems.push(`${where}.defaultOption «${String(ev.defaultOption)}» не совпадает ни с одним value вариантов`);
      }
      const baseKeys = ev.effects && isPlainObject(ev.effects) ? Object.keys(ev.effects) : [];
      if (baseKeys.length > 0) {
        problems.push(`${where}: у карточки с вариантами options корневой effects должен быть пустым (сейчас ключи: ${baseKeys.join(', ')}), иначе эффект смешается между ветками выбора`);
      }
    }
  }
  return problems;
}

function collectScenarioEventsByCollection(cfg) {
  const groups = [];
  const s = isPlainObject(cfg.scenario) ? cfg.scenario : {};
  if (isPlainObject(s.eventsByMonth)) {
    for (const key of Object.keys(s.eventsByMonth)) {
      const list = s.eventsByMonth[key];
      if (Array.isArray(list)) groups.push({ where: `scenario.eventsByMonth[${key}]`, list, monthKey: Number(key) });
    }
  }
  if (Array.isArray(s.events)) groups.push({ where: 'scenario.events', list: s.events });
  if (Array.isArray(s.challengeRisks)) groups.push({ where: 'scenario.challengeRisks', list: s.challengeRisks });
  if (Array.isArray(s.sandboxEvents)) groups.push({ where: 'scenario.sandboxEvents', list: s.sandboxEvents });
  return groups;
}

/**
 * Главный валидатор конфигурации сценария (§3.4 SPEC и Приложение D).
 * @param {object} cfg — полная конфигурация сценария (ядро + блок scenario с метаданными и событиями)
 * @returns {{ok: boolean, valid: boolean, errors: string[], warnings: string[]}}
 */
export function validateScenario(cfg) {
  const errors = [];
  const warnings = [];

  if (!isPlainObject(cfg)) {
    const msg = 'Конфигурация сценария должна быть объектом scenarioConfig';
    return { ok: false, valid: false, errors: [msg], warnings };
  }

  const B = SCENARIO_SAFETY_BOUNDS;
  const reqNum = (path, val, lo, hi) => {
    if (!isFiniteIn(val, lo, hi)) errors.push(`${path} должен быть конечным числом в пределах [${lo}; ${hi}] (получено ${String(val)})`);
  };
  const reqInt = (path, val, lo, hi) => {
    if (!isFiniteIn(val, lo, hi) || !Number.isInteger(val)) errors.push(`${path} должен быть целым числом от ${lo} до ${hi} (получено ${String(val)})`);
  };

  // Валюта и товар — вымышленная мастерская «Люмен» в УЕ:
  if (cfg.currency !== 'УЕ') errors.push(`Валюта сценария обязана быть «УЕ» (cfg.currency = ${String(cfg.currency)})`);

  // Стартовые параметры — используется реальный раздел cfg.start ядра:
  const st = cfg.start;
  if (!isPlainObject(st)) {
    errors.push('В сценарии отсутствует объект стартовых параметров start');
  } else {
    reqNum('start.cashBalance', st.cashBalance, 0, 10_000_000);
    reqNum('start.reserveBalance', st.reserveBalance, 0, 10_000_000);
    if (isFiniteIn(st.cashBalance, 0, 10_000_000) && isFiniteIn(st.reserveBalance, 0, 10_000_000) && st.reserveBalance > st.cashBalance + 1e-6) {
      errors.push(`Стартовый резерв (${st.reserveBalance} УЕ) не может быть больше стартовых денег (${st.cashBalance} УЕ): резерв — часть денег, а не прибавка`);
    }
    reqInt('start.rawMaterials', st.rawMaterials, 0, B.warehouseRawMax);
    reqNum('start.rawInventoryValue', st.rawInventoryValue, 0, 10_000_000);
    if (st.rawMaterials === 0 && isFiniteIn(st.rawInventoryValue, 0, 10_000_000) && st.rawInventoryValue !== 0) {
      errors.push('start.rawMaterials = 0, но стартовая стоимость сырья rawInventoryValue не равна 0');
    }
    reqInt('start.finishedGoods', st.finishedGoods, 0, 100_000);
    reqNum('start.finishedInventoryValue', st.finishedInventoryValue, 0, 10_000_000);
    if (st.finishedGoods === 0 && isFiniteIn(st.finishedInventoryValue, 0, 10_000_000) && st.finishedInventoryValue !== 0) {
      errors.push('start.finishedGoods = 0, но стартовая стоимость готовых ламп finishedInventoryValue не равна 0');
    }
    for (const f of ['qualityScore', 'equipmentCondition', 'reputation']) {
      reqNum(`start.${f}`, st[f], 0, 100);
    }
    reqNum('start.materialPriceCurrent', st.materialPriceCurrent, 0.01, B.materialPriceMax);
  }

  // Сырьё, производство и склад:
  const mat = cfg.material || {};
  reqNum('material.basePrice', mat.basePrice, 0.01, B.materialPriceMax);
  reqNum('material.materialPerLamp', mat.materialPerLamp, 0.1, 20);

  const p = cfg.production || {};
  reqInt('production.baseCapacity', p.baseCapacity, 1, B.baseCapacityMax);
  reqInt('production.laborCapacity', p.laborCapacity, 1, B.baseCapacityMax);
  reqNum('production.directCostPerStarted', p.directCostPerStarted, 0, B.materialPriceMax);
  reqNum('production.baseDefectRate', p.baseDefectRate, 0, 0.3);
  reqNum('production.minDefectRate', p.minDefectRate ?? 0, 0, 0.3);
  reqNum('production.maxDefectRate', p.maxDefectRate ?? 0.3, 0, 0.3);
  if (typeof p.minDefectRate === 'number' && typeof p.maxDefectRate === 'number' && p.minDefectRate > p.maxDefectRate) {
    errors.push(`production.minDefectRate (${p.minDefectRate}) не может быть больше production.maxDefectRate (${p.maxDefectRate})`);
  }
  reqNum('production.maintenanceCost', p.maintenanceCost ?? 80, 0, 100_000);
  reqNum('production.trainingCost', p.trainingCost ?? 100, 0, 100_000);
  if (p.wipModeled === true) {
    errors.push('Незавершённое производство (НЗП) в MVP не моделируется (6.5): production.wipModeled должно быть false');
  }

  const w = cfg.warehouse || {};
  reqInt('warehouse.rawCapacity', w.rawCapacity, 1, B.warehouseRawMax);

  const e = cfg.economy || {};
  reqNum('economy.fixedCostMonthly', e.fixedCostMonthly, 0, B.fixedCostMax);
  reqNum('economy.taxRate', e.taxRate, 0, B.taxRateMax);
  if (st && e) {
    reqNum('economy.initialOwnerCapital', e.initialOwnerCapital, 0, 10_000_000);
    const calcStartNetAssets = round2((Number(st.cashBalance) || 0) + (Number(st.rawInventoryValue) || 0) + (Number(st.finishedInventoryValue) || 0));
    if (isFiniteIn(e.initialOwnerCapital, 0, 10_000_000) && Number.isFinite(calcStartNetAssets) && Math.abs(round2(e.initialOwnerCapital) - calcStartNetAssets) > 0.01) {
      errors.push(`economy.initialOwnerCapital (${round2(e.initialOwnerCapital)} УЕ) должен равняться стартовой учтённой чистой позиции без стартовых долгов (${calcStartNetAssets} УЕ = деньги + стоимость сырья + стоимость готовых ламп), иначе сводка «Финансовое положение» даст ложную прибыль/убыток`);
    }
  }

  // Спрос (8.1):
  const d = cfg.demand || {};
  reqNum('demand.baseDemand', d.baseDemand, 0, B.baseDemandMax);
  reqNum('demand.basePrice', d.basePrice, 0.01, B.maxPriceCeiling);
  reqNum('demand.elasticity', d.elasticity, 0, 10);
  reqNum('demand.minPriceMult', d.minPriceMult, B.priceMultiplierBounds[0], d.maxPriceMult ?? B.priceMultiplierBounds[1]);
  reqNum('demand.maxPriceMult', d.maxPriceMult, d.minPriceMult ?? B.priceMultiplierBounds[0], B.priceMultiplierBounds[1]);
  reqNum('demand.minQualityMult', d.minQualityMult, 0.05, 5);
  reqNum('demand.maxQualityMult', d.maxQualityMult, d.minQualityMult ?? 0.05, 5);
  reqNum('demand.adBaseBudget', d.adBaseBudget, 1, 100_000);
  reqNum('demand.adCoefficient', d.adCoefficient, 0, 2);
  reqNum('demand.maxAdBoost', d.maxAdBoost, 0, 1);
  reqNum('demand.minReputationMult', d.minReputationMult, 0.05, 5);
  reqNum('demand.maxReputationMult', d.maxReputationMult, d.minReputationMult ?? 0.05, 5);
  reqInt('demand.maxDemandCap', d.maxDemandCap, 1, B.maxDemandCapLimit);
  reqNum('demand.noiseShare', d.noiseShare, 0, B.noiseShareMax);

  // Условия оплаты клиентами и поставщиком:
  const pt = cfg.paymentTerms || {};
  reqNum('paymentTerms.immediateShare', pt.immediateShare, 0, 1);
  reqInt('paymentTerms.deferMonths', pt.deferMonths, 1, B.deferMonthsMax);
  if (pt.supplierTerms !== undefined && pt.supplierTerms !== 'immediate' && pt.supplierTerms !== 'credit-1m') {
    errors.push("paymentTerms.supplierTerms должен быть 'immediate' или 'credit-1m'");
  }

  // Кредит:
  const ln = cfg.loan || {};
  if (ln.enabled !== undefined && typeof ln.enabled !== 'boolean') errors.push('loan.enabled должен быть true/false');
  reqNum('loan.amount', ln.amount, 1, 1_000_000);
  reqInt('loan.termMonths', ln.termMonths, 1, B.loanTermMaxMonths);
  reqNum('loan.monthlyRate', ln.monthlyRate, 0, B.loanMonthlyRateMax);

  // Инструменты по месяцам:
  const t = cfg.tools || {};
  reqInt('tools.maintenanceFromMonth', t.maintenanceFromMonth, 1, 12);
  reqInt('tools.trainingFromMonth', t.trainingFromMonth, 1, 12);
  reqInt('tools.loanFromMonth', t.loanFromMonth, 1, 12);
  if (t.loanPreviewFromMonth !== undefined) {
    reqInt('tools.loanPreviewFromMonth', t.loanPreviewFromMonth, 1, 12);
  }

  // Пределы формы:
  const lim = cfg.limits || {};
  reqNum('limits.maxPrice', lim.maxPrice, 0.01, B.maxPriceCeiling);
  reqNum('limits.maxDesiredReserve', lim.maxDesiredReserve, 0, 10_000_000);
  reqNum('limits.maxAdsBudget', lim.maxAdsBudget, 0, 1_000_000);
  reqInt('limits.maxProductionInput', lim.maxProductionInput ?? 1000, 1, 1_000_000);
  reqInt('limits.maxPurchaseInput', lim.maxPurchaseInput ?? 2000, 1, 1_000_000);

  // Метаданные и самодостаточность сценария (cfg.scenario):
  const s = cfg.scenario;
  if (!isPlainObject(s)) {
    errors.push('Отсутствует самодостаточный блок метаданных scenario (id, title/name, durationMonths, seed, описание правил и события)');
  } else {
    if (!isNonEmptyStr(s.id)) errors.push('scenario.id должен быть непустой строкой');
    const title = s.title || s.name;
    if (!isNonEmptyStr(title)) errors.push('scenario.title (или scenario.name) должен быть непустой строкой с названием режима');
    if (!isNonEmptyStr(s.description)) errors.push('scenario.description должен быть непустым понятным описанием режима');
    reqInt('scenario.durationMonths', s.durationMonths, B.minDurationMonths, B.maxDurationMonths);
    if (typeof s.durationMonths === 'number' && s.durationMonths > 0 && isPlainObject(cfg.scenario)) {
      // Сверка с верхнеуровневым totalMonths/durationMonths при их наличии в игре делается отдельно; здесь durationMonths положительный целый (D).
    }
    if (typeof s.seed !== 'number' || !Number.isFinite(s.seed) || !Number.isInteger(s.seed)) {
      errors.push('scenario.seed должен быть конечным целым числом (для повторяемости учебного прогона)');
    }
    if (!Array.isArray(s.learningGoals) || s.learningGoals.length < 1 || !s.learningGoals.every(g => isNonEmptyStr(g))) {
      errors.push('scenario.learningGoals должен быть непустым массивом учебных целей сценария');
    }
    if (s.modeKey !== undefined && !['tutorial', 'standard', 'challenge', 'sandbox'].includes(s.modeKey)) {
      errors.push(`Неизвестный scenario.modeKey «${String(s.modeKey)}»`);
    }

    // Карточки и их уникальные идентификаторы (Приложение D: «идентификаторы уникальны»):
    const groups = collectScenarioEventsByCollection(cfg);
    if (groups.length === 0) {
      errors.push('В scenario не задано ни одного списка карточек (eventsByMonth, events, challengeRisks, sandboxEvents)');
    }
    for (const g of groups) {
      if (g.monthKey !== undefined) {
        if (!Number.isInteger(g.monthKey) || g.monthKey < 1 || (s.durationMonths && g.monthKey > s.durationMonths)) {
          errors.push(`scenario.eventsByMonth имеет недопустимый ключ месяца ${g.monthKey} (допустимо от 1 до durationMonths = ${s.durationMonths})`);
        }
      }
      const seenIds = new Set();
      g.list.forEach((ev, idx) => {
        validateScenarioEvent(ev, `${g.where}[${idx}]`, errors);
        if (ev && isNonEmptyStr(ev.id)) {
          if (seenIds.has(ev.id)) {
            errors.push(`В списке ${g.where} повторяется id карточки «${ev.id}» — идентификаторы карточек должны быть уникальны`);
          }
          seenIds.add(ev.id);
        }
      });
    }
    // Все ID по всем месяцам eventsByMonth одного сценария уникальны между собой:
    if (isPlainObject(s.eventsByMonth)) {
      const allMonthIds = [];
      for (const key of Object.keys(s.eventsByMonth)) {
        if (Array.isArray(s.eventsByMonth[key])) for (const ev of s.eventsByMonth[key]) if (ev && isNonEmptyStr(ev.id)) allMonthIds.push(ev.id);
      }
      if (new Set(allMonthIds).size !== allMonthIds.length) {
        errors.push('Идентификаторы карточек в eventsByMonth должны быть уникальны среди всех месяцев сценария');
      }
    }

    // Для Обучения — фиксированный порядок событий и полный набор месяцев от 1 до durationMonths:
    if (s.modeKey === 'tutorial') {
      if (s.hintsLevel !== 'full') errors.push('У режима Обучение hintsLevel должен быть "full"');
      if (!isPlainObject(s.eventsByMonth)) errors.push('Обучение обязано иметь фиксированные события в scenario.eventsByMonth по месяцам');
      else {
        for (let m = 1; m <= (s.durationMonths || 6); m++) {
          if (!Array.isArray(s.eventsByMonth[m])) errors.push(`В eventsByMonth обучения не задан массив карточек месяца ${m} (пусть даже пустой — месяц без карточки, но явный список)`);
        }
      }
    }
    // Для Испытания — заранее объявленный набор ровно из 6 рисков с описанием правил/диапазонов:
    if (s.modeKey === 'challenge') {
      if (!Array.isArray(s.challengeRisks) || s.challengeRisks.length !== 6) {
        errors.push(`Режим «Испытание на устойчивость» требует ровно 6 заранее описанных рисков в scenario.challengeRisks (сейчас ${Array.isArray(s.challengeRisks) ? s.challengeRisks.length : 'нет'})`);
      }
      if (s.hintsLevel !== 'short') warnings.push('В Испытании рекомендуется hintsLevel = "short" (короткие подсказки, но формулы доступны)');
    }
  }

  return { ok: errors.length === 0, valid: errors.length === 0, errors, warnings };
}

/** Псевдоним из комментария eventModifiers.js — тот же валидатор без раздвоения логики. */
export const validateScenarioConfig = validateScenario;

/**
 * Проверяет сценарий и выбрасывает понятное исключение с кодом INVALID_SCENARIO при ошибках (Прил. D).
 */
export function assertValidScenario(cfg) {
  const res = validateScenario(cfg);
  if (!res.ok) {
    const err = new Error('INVALID_SCENARIO: ' + res.errors.join('; '));
    err.code = 'INVALID_SCENARIO';
    err.errors = res.errors;
    throw err;
  }
  return true;
}
