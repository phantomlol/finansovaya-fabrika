// @ts-check
/**
 * ЕДИНЫЙ источник свода эффектов активных карточек месяца.
 * Используется одинаково:
 *  - проверкой плана validatePlanStructure (узнать мощность, цену сырья и лимиты закупки ДО плана),
 *  - живым прогнозом и «Что если?»,
 *  - реальным расчётом месяца G.1 (применяет каждое поле ровно в своём шаге!).
 * Ничего не применяется «сразу на сумму денег» здесь: функция только собирает параметры-эффекты.
 */

export function normalizeEventOptionMap(rawOption, activeEvents) {
  const map = {};
  const list = activeEvents || [];
  if (rawOption !== null && typeof rawOption === 'object' && !Array.isArray(rawOption)) {
    for (const k of Object.keys(rawOption)) map[k] = rawOption[k];
  }
  for (const ev of list) {
    if (Array.isArray(ev.options) && ev.options.length > 0) {
      if (map[ev.id] === undefined || map[ev.id] === null) {
        map[ev.id] = ev.defaultOption !== undefined ? ev.defaultOption : ev.options[0].value;
      }
      if (typeof rawOption === 'string' && ev.options.some(o => o.value === rawOption)) {
        map[ev.id] = rawOption;
      }
    }
  }
  return map;
}

export function selectedOptionFor(event, chosenValue) {
  if (!event || !Array.isArray(event.options) || event.options.length === 0) return null;
  return event.options.find(o => o.value === chosenValue)
    || event.options.find(o => o.value === event.defaultOption)
    || event.options[0];
}

/**
 * Собирает объединённый набор эффектов месяца из списка активных карточек с учётом выбранных игроком вариантов.
 * Правило комбинации нескольких карточек (S.2): суммы складываются (capacityDelta, demandAddUnits, extraExpense,
 * defectAdd, extraMaterialCostPerKit), множители перемножаются (demandMultiplier, materialPriceMultiplier),
 * доля задержки поставщика берётся максимумом, а перенос счетов ограничен суммой лимитов delayReceivablesUpTo
 * (если доля задана — складываются доли, но общая сумма не выше суммы реальных счетов!).
 */
export function computeMonthEffects(activeEvents, eventOptionMap) {
  const list = activeEvents || [];
  const optionMap = eventOptionMap || {};
  const eff = {
    demandMultiplier: 1,
    demandAddUnits: 0,
    materialPriceMultiplier: 1,
    materialPriceDelta: 0,
    materialPriceNextMonthMultiplier: 1,
    supplierDelayFraction: 0,
    capacityDelta: 0,
    defectAdd: 0,
    extraExpense: 0,
    damageFinishedUnits: 0,
    reputationDelta: 0,
    delayReceivablesUpTo: 0,
    delayReceivablesShare: 0,
    hasDelayEvent: false,
    delayMonths: 1,
    hasPartialDuePayment: false,
    partialDuePaymentShare: 1,
    supplierCreditOffered: false,
    supplierCreditFeePercent: 0,
    maintenanceDiscountPercent: 0,
    maintenanceChoiceEffect: null,   // { skipExtraExpense, skipConditionLoss } для карточки планового обслуживания
    volumeDiscount: null,            // { minKits, unitPrice } скидка за объём
    altMaterialOption: null,         // { priceExtraPerKit, defectAddExtra } выбранный вариант альтернативного материала
    earlyPaymentDiscountPercent: 0,  // скидка за раннюю оплату УЖЕ отгруженного счёта (I.1)
    earlyPaymentMaxSum: 0,           // максимум суммы уже выставленных счетов, которую можно погасить раньше сейчас
    extraOrder: null,                // { qty, unitPrice } принятый дополнительный заказ (I.1)
    competitorReferencePrice: null,  // цена конкурента для ценового окружения (I.4)
    competitorName: null,
    conditionalReputationBonus: null,// условие положительного отзыва (I.4)
    reminderOnly: false,
    offersTraining: false,
    appliedEventTitles: [],
    appliedEventTags: [],
  };

  for (const ev of list) {
    const chosen = selectedOptionFor(ev, optionMap[ev.id]);
    const base = ev.effects || {};
    const ov = (chosen && chosen.effects) ? chosen.effects : {};
    // У каждого варианта карточки effects опции дополняют базовые (поэтому у карточек с вариантами базовые effects для ветки не дублируем — ставим их в defaultOption или в каждую опцию!)
    const e = { ...base, ...ov };
    eff.appliedEventTitles.push(ev.title);
    eff.appliedEventTags.push(chosen ? `${ev.title} — ${chosen.label}` : ev.title);

    if (typeof e.demandMultiplier === 'number') eff.demandMultiplier *= e.demandMultiplier;
    if (typeof e.demandAddUnits === 'number') eff.demandAddUnits += e.demandAddUnits;
    if (typeof e.materialPriceMultiplier === 'number') eff.materialPriceMultiplier *= e.materialPriceMultiplier;
    if (typeof e.materialPriceDelta === 'number') eff.materialPriceDelta += e.materialPriceDelta;
    if (typeof e.materialPriceNextMonthMultiplier === 'number') eff.materialPriceNextMonthMultiplier *= e.materialPriceNextMonthMultiplier;
    if (typeof e.supplierDelayFraction === 'number') eff.supplierDelayFraction = Math.max(eff.supplierDelayFraction, e.supplierDelayFraction);
    if (typeof e.capacityDelta === 'number') eff.capacityDelta += e.capacityDelta;
    if (typeof e.defectAdd === 'number') eff.defectAdd += e.defectAdd;
    if (typeof e.extraExpense === 'number') eff.extraExpense += e.extraExpense;
    if (typeof e.damageFinishedUnits === 'number') eff.damageFinishedUnits = Math.min(1000, eff.damageFinishedUnits + Math.max(0, Math.floor(e.damageFinishedUnits)));
    if (typeof e.reputationDelta === 'number') eff.reputationDelta += e.reputationDelta;
    if (typeof e.delayMonths === 'number') eff.delayMonths = Math.max(1, Math.floor(e.delayMonths));
    if (typeof e.maintenanceDiscountPercent === 'number') eff.maintenanceDiscountPercent = Math.max(eff.maintenanceDiscountPercent, e.maintenanceDiscountPercent);

    if (e.offersTraining) eff.offersTraining = true;
    if (e.supplierTerms === 'credit-1m') {
      eff.supplierCreditOffered = true;
      eff.supplierCreditFeePercent = Math.max(eff.supplierCreditFeePercent, e.supplierCreditFeePercent || 0);
    }
    if (typeof e.delayReceivablesUpTo === 'number' || typeof e.delayReceivablesShare === 'number') {
      eff.hasDelayEvent = true;
      if (typeof e.delayReceivablesUpTo === 'number') eff.delayReceivablesUpTo += e.delayReceivablesUpTo;
      if (typeof e.delayReceivablesShare === 'number') eff.delayReceivablesShare = Math.min(1, eff.delayReceivablesShare + e.delayReceivablesShare);
    }
    if (typeof e.partialDuePaymentShare === 'number') {
      eff.hasPartialDuePayment = true;
      eff.partialDuePaymentShare = Math.min(eff.partialDuePaymentShare, Math.max(0, Math.min(1, e.partialDuePaymentShare)));
    }

    // Специализированные механики (не накапливаются повторно поверх одной и той же карточки):
    if (e.maintenanceSkipExtraExpense !== undefined || e.maintenanceSkipConditionLoss !== undefined) {
      eff.maintenanceChoiceEffect = {
        skipExtraExpense: e.maintenanceSkipExtraExpense || 0,
        skipConditionLoss: e.maintenanceSkipConditionLoss || 0,
      };
    }
    if (e.volumeDiscountMinKits && e.volumeDiscountUnitPrice) {
      eff.volumeDiscount = { minKits: e.volumeDiscountMinKits, unitPrice: e.volumeDiscountUnitPrice };
    }
    if (e.altMaterialPriceExtra !== undefined || e.altMaterialDefectAdd !== undefined) {
      eff.altMaterialOption = {
        priceExtraPerKit: e.altMaterialPriceExtra || 0,
        defectAddExtra: e.altMaterialDefectAdd || 0,
      };
    }
    if (typeof e.earlyPaymentDiscountPercent === 'number' && e.earlyPaymentDiscountPercent > 0) {
      eff.earlyPaymentDiscountPercent = Math.max(eff.earlyPaymentDiscountPercent, e.earlyPaymentDiscountPercent);
      eff.earlyPaymentMaxSum = (eff.earlyPaymentMaxSum || 0) + (e.earlyPaymentMaxSum ?? 1e9);
    }
    if (e.extraOrderQty && e.extraOrderQty > 0) {
      eff.extraOrder = { qty: e.extraOrderQty, unitPrice: e.extraOrderUnitPrice ?? 20 };
    }
    if (typeof e.competitorReferencePrice === 'number' && e.competitorReferencePrice > 0) {
      eff.competitorReferencePrice = e.competitorReferencePrice;
      eff.competitorName = e.competitorName || 'СветЛайн';
    }
    if (e.conditionalReputationBonus) {
      eff.conditionalReputationBonus = e.conditionalReputationBonus;
    }
  }

  if (list.length > 0 && list.every(ev => ev.reminderOnly)) eff.reminderOnly = true;
  return eff;
}

/**
 * Полный белый список ключей эффектов, которые реально читаются ядром (eventModifiers + resolveMonth).
 * validateScenarioConfig отклоняет карточки с неизвестными ключами эффектов, чтобы игроку не показывали обещание, которого нет в расчёте.
 */
export const SUPPORTED_EFFECT_KEYS = [
  'demandMultiplier', 'demandAddUnits',
  'materialPriceMultiplier', 'materialPriceDelta', 'materialPriceNextMonthMultiplier',
  'supplierDelayFraction', 'capacityDelta', 'defectAdd', 'extraExpense', 'damageFinishedUnits',
  'reputationDelta', 'delayMonths', 'delayReceivablesUpTo', 'delayReceivablesShare',
  'partialDuePaymentShare', 'maintenanceDiscountPercent',
  'supplierTerms', 'supplierCreditFeePercent',
  'maintenanceSkipExtraExpense', 'maintenanceSkipConditionLoss',
  'volumeDiscountMinKits', 'volumeDiscountUnitPrice',
  'altMaterialPriceExtra', 'altMaterialDefectAdd',
  'earlyPaymentDiscountPercent', 'earlyPaymentMaxSum',
  'extraOrderQty', 'extraOrderUnitPrice',
  'competitorReferencePrice', 'competitorName',
  'conditionalReputationBonus', 'offersTraining',
];
