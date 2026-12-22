// @ts-check
/**
 * Модель представления планирования месяца.
 * Связывает поля интерфейса (где строки черновика могут временно быть пустыми!) с функциями движка:
 *  - computeMonthLimits — живые лимиты мощности, сырья, склада и цены материала;
 *  - simulateMonth — прогноз «Оценка до события» (центр диапазона спроса, demandRoll = 0; не меняет game);
 *  - validatePlanStructure — проверка плана (ошибки / риски / подсказки с fixAction);
 *  - computePaymentCalendar — календарь реальных открытых счетов и графика займа.
 */

import { computeMonthLimits, simulateMonth, computePaymentCalendar } from '../domain/resolveMonth.js';
import { validatePlanStructure, parseNumberInput } from '../domain/validatePlan.js';
import { sumPrincipalDebt, sumReceivables, sumPayables } from '../domain/finance.js';
import { buildNumericPlan, draftNumericValidity, fmtNum } from '../components/format.js';

export const NUMERIC_DRAFT_KEYS = ['price', 'production', 'purchaseRaw', 'ads', 'desiredReserve'];

/** Создаёт свежий черновик плана из дефолтов сценария (числа в строках для честного ввода в поля). */
export function defaultRawDraft(game, cfg = game.scenarioConfig) {
  const dp = (cfg.scenario && cfg.scenario.defaults) || {};
  const evMap = {};
  for (const ev of (game.currentMonthEvents || [])) {
    if (Array.isArray(ev.options) && ev.options.length > 0) {
      evMap[ev.id] = ev.defaultOption !== undefined ? ev.defaultOption : ev.options[0].value;
    }
  }
  return {
    price: String(dp.price ?? cfg.demand?.basePrice ?? 20),
    production: String(dp.production ?? 60),
    purchaseRaw: String(dp.purchaseRaw ?? 40),
    ads: String(dp.ads ?? 0),
    desiredReserve: String(game.reserveBalance ?? cfg.start?.reserveBalance ?? 300),
    maintenance: 0,
    training: 0,
    takeLoan: false,
    eventOption: evMap,
    supplierPaymentChoice: 'immediate',
  };
}

/** Дополняет и проверяет загруженный из сохранения черновик для текущего месяца. */
export function normalizeRawDraft(raw, game, cfg = game.scenarioConfig) {
  const base = defaultRawDraft(game, cfg);
  if (!raw || typeof raw !== 'object') return base;
  const out = { ...base };
  for (const k of NUMERIC_DRAFT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(raw, k)) {
      out[k] = raw[k] === null || raw[k] === undefined ? '' : String(raw[k]);
    }
  }
  out.maintenance = (raw.maintenance === 0 || raw.maintenance === '0') ? 0 : (Number(raw.maintenance) || 0);
  out.training = (raw.training === 0 || raw.training === '0') ? 0 : (Number(raw.training) || 0);
  out.takeLoan = Boolean(raw.takeLoan);
  out.supplierPaymentChoice = raw.supplierPaymentChoice === 'credit-1m' ? 'credit-1m' : 'immediate';
  const evMap = { ...base.eventOption };
  if (raw.eventOption && typeof raw.eventOption === 'object' && !Array.isArray(raw.eventOption)) {
    for (const ev of (game.currentMonthEvents || [])) {
      const v = raw.eventOption[ev.id];
      if (typeof v === 'string' && ev.options && ev.options.some(o => o.value === v)) {
        evMap[ev.id] = v;
      }
    }
  }
  out.eventOption = evMap;
  return out;
}

/**
 * Главный расчёт представления для планирования и просмотра плана.
 * Ничего не меняет в game, не пишет в журнал и не меняет rng.
 */
export function computePlanningModel(game, rawDraft) {
  const cfg = game.scenarioConfig;
  const draft = normalizeRawDraft(rawDraft, game, cfg);
  const plan = buildNumericPlan(draft);
  const numCheck = draftNumericValidity(draft, parseNumberInput);

  const limits = computeMonthLimits(game, plan, cfg);

  // Валидация структуры плана — работает и с '' и с дробными: движок сам сообщает точную причину и способ исправить.
  let check;
  try {
    check = validatePlanStructure(game, draft, {
      monthIndex: game.monthIndex,
      activeEvents: game.currentMonthEvents || [],
      toolsAvailable: game.toolsAvailable || cfg.tools || {},
      effectiveCapacity: limits.effectiveCapacity,
      cashShortfallPreview: undefined, // подставим ниже после симуляции, чтобы не запускать дважды
    }, cfg);
  } catch (_err) {
    check = { ok: false, errors: [], hardErrors: [], blockErrors: [], warnings: [], info: [], allMessages: [], numericPlan: plan };
  }

  let sim = null;
  if (numCheck.ok) {
    try {
      sim = simulateMonth(game, draft, cfg, { demandRoll: 0 });
    } catch (_err) {
      sim = null;
    }
  }

  // Пересчёт проверки с суммой кассового разрыва прогноза (добавляет честное предупреждение cash-shortfall-risk).
  if (sim) {
    try {
      check = validatePlanStructure(game, draft, {
        monthIndex: game.monthIndex,
        activeEvents: game.currentMonthEvents || [],
        toolsAvailable: game.toolsAvailable || cfg.tools || {},
        effectiveCapacity: limits.effectiveCapacity,
        cashShortfallPreview: sim.totals.cashShortfall,
      }, cfg);
    } catch (_err) { /* остаётся уже полученный check */ }
  }

  // Ошибки, которые есть в sim.operations.inputErrorsReported, но могли не попасть в check (например '', если движок подставил значение в sim — мы sim при '' не запускаем).
  const m = game.monthIndex || 1;
  const totalMonths = game.totalMonths || 6;

  // Календарь уже выставленных счетов и графика займа (без прогнозных — для обзора и базы):
  const baseCalendar = computePaymentCalendar(game, cfg, []);

  // Открытые долги — из очередей (единый источник):
  const arSum = sumReceivables(game.receivables || []);
  const apSum = sumPayables(game.payables || []);
  const principalDebt = sumPrincipalDebt(game.debtAccounts || []);

  return {
    game, m, totalMonths, cfg, draft, plan,
    cashBalance: game.cashBalance, reserveBalance: game.reserveBalance,
    limits, sim, check, numCheck,
    hasUnfilled: !numCheck.ok,
    missingLabels: numCheck.badDetails.map(b => NUMERIC_LABELS[b.field] || b.field),
    baseCalendar,
    arSum, apSum, principalDebt,
  };
}

export const NUMERIC_LABELS = {
  price: '«Цена»',
  production: '«План производства»',
  purchaseRaw: '«Закупка сырья»',
  ads: '«Рекламный бюджет»',
  desiredReserve: '«Желаемый резерв»',
};

/** Описание 5 числовых полей с точными подписями единиц из 12.13 и причинами пределов. */
export function getNumericFieldSpec(key, model) {
  const { game, draft, limits, check, m } = { game: model.game, draft: model.draft, limits: model.limits, check: model.check, m: model.m };
  const cfg = model.cfg;
  const lCfg = cfg.limits || {};
  const tools = cfg.tools || {};
  const maintCost = cfg.production?.maintenanceCost ?? 80;
  const trainCost = cfg.production?.trainingCost ?? 100;
  void game; void draft; void m; void maintCost; void trainCost;

  switch (key) {
    case 'price':
      return {
        key: 'price', label: 'Цена за одну лампу', unitLine: 'за одну лампу, УЕ', shortUnit: 'УЕ',
        inputMode: 'decimal', step: 1, buttonMin: 1, buttonMax: lCfg.maxPrice ?? 200,
        minMaxText: `Больше 0 УЕ, не выше технического предела сценария ${fmtNum(lCfg.maxPrice ?? 200, 0)} УЕ. Можно вводить дробную цену через запятую (до 2 знаков после запятой).`,
        whyText: `Базовый ориентир цены в этом сценарии — ${fmtNum(cfg.demand?.basePrice ?? 20, 2)} УЕ. Повышение цены снижает ценовой множитель спроса (не ниже 0,55), скидка — повышает (не выше 1,45). Ориентир прямых затрат на лампу до учёта брака — около ${fmtNum(model.priceRefCost ?? (cfg.production?.baseUnitCostBeforeDefect ?? 9), 2)} УЕ.`,
      };
    case 'production': {
      const cap = limits.effectiveCapacity;
      return {
        key: 'production', label: 'План производства', unitLine: `штук за месяц, максимум ${fmtNum(cap, 0)}`, shortUnit: 'шт.',
        inputMode: 'numeric', step: 5, buttonMin: 0, buttonMax: Math.max(0, cap),
        minMaxText: `Целое число от 0 до ${fmtNum(cap, 0)} шт. сейчас доступной мощности (базовая мощность ${fmtNum(limits.baseCapacity, 0)} шт., влияние событий — ${limits.capacityDelta > 0 ? '+' : ''}${fmtNum(limits.capacityDelta, 0)} шт.; рабочая сила — ${fmtNum(limits.laborCapacity, 0)} шт./мес.). На 100 % мощности есть добавка брака — смотрите подсказку справа.`,
        whyText: `Выпуск ограничивается тремя рамками: физическая мощность ${fmtNum(cap, 0)} шт., рабочая сила и доступное сырьё. Продажи идут из общего пула готовых ламп (склад плюс новые годные).`,
      };
    }
    case 'purchaseRaw': {
      const perLamp = cfg.material?.materialPerLamp ?? 1;
      const freeSpace = typeof check.freeSpaceToday === 'number' ? check.freeSpaceToday : limits.freeWarehouseSpace;
      return {
        key: 'purchaseRaw', label: 'Закупка сырья', unitLine: `комплектов, на одну лампу требуется ${fmtNum(perLamp, 0)}`, shortUnit: 'компл.',
        inputMode: 'numeric', step: 10, buttonMin: 0, buttonMax: Math.max(0, freeSpace),
        minMaxText: `Целое число от 0 и выше (0 — законно: «не закупать»). Бесплатного места на складе сырья для прихода сегодня: ${fmtNum(freeSpace, 0)} компл. (вместимость склада — ${fmtNum(limits.warehouseRawCapacity, 0)} компл.). Кнопки ограничены местом на складе.`,
        whyText: `На складе сейчас ${fmtNum(limits.rawOnStart, 0)} компл.${limits.arrivingFromPast > 0 ? `, ещё прибудет из старых заказов ${fmtNum(limits.arrivingFromPast, 0)} компл.` : ''} Ориентир цены комплекта новой закупки сейчас — ${fmtNum(limits.materialsPricePreview?.unitPrice ?? cfg.material?.basePrice ?? 5, 2)} УЕ (${limits.materialsPricePreview?.volumeApplied ? 'учтена скидка за объём из события' : limits.materialsPricePreview?.altApplied ? 'учтён альтернативный материал события' : 'без объёмной скидки'}). Оплата за пришедшее сырьё — по счёту в этом месяце, если не выбрана отсрочка поставщика.`,
      };
    }
    case 'ads': {
      const d = cfg.demand || {};
      const coef = d.adCoefficient ?? 0.12;
      const baseAd = d.adBaseBudget ?? 100;
      const maxBoost = Math.round((d.maxAdBoost ?? 0.25) * 100);
      return {
        key: 'ads', label: 'Рекламный бюджет', unitLine: 'УЕ — расход текущего месяца', shortUnit: 'УЕ',
        inputMode: 'decimal', step: 10, buttonMin: 0, buttonMax: Math.min(lCfg.maxAdsBudget ?? 5000, 10000),
        minMaxText: `От 0 УЕ (не рекламировать) до технического предела ${fmtNum(lCfg.maxAdsBudget ?? 5000, 0)} УЕ. 0 УЕ — законное решение.`,
        whyText: `Эффект рекламы убывающий и ограничен: множитель = 1 + min(${fmtNum(d.maxAdBoost ?? 0.25, 2)}; ln(1 + бюджет/${fmtNum(baseAd, 0)}) × ${fmtNum(coef, 2)}) — максимум до +${maxBoost} % к базовому спросу, а не бесконечный рост покупателей. Реклама — расход этого месяца, отложенного счёта по ней нет.`,
      };
    }
    case 'desiredReserve':
    default:
      return {
        key: 'desiredReserve', label: 'Желаемый резерв', unitLine: 'УЕ — метка на часть уже имеющихся денег', shortUnit: 'УЕ',
        inputMode: 'decimal', step: 50, buttonMin: 0, buttonMax: Math.min(lCfg.maxDesiredReserve ?? 10000, 20000),
        minMaxText: `От 0 УЕ (без защитной метки — тоже законно!) до предела поля ${fmtNum(lCfg.maxDesiredReserve ?? 10000, 0)} УЕ. Фактический резерв не может превысить деньги на счету.`,
        whyText: `Сейчас на счету ${fmtNum(model.cashBalance ?? 0, 2)} УЕ, текущий резерв — ${fmtNum(model.reserveBalance ?? 0, 2)} УЕ. Резерв НЕ прибавляется к деньгам сверху: в расчёте месяца счета оплачиваются из денег сверх выбранного вами желаемого резерва. Поэтому слишком большой желаемый резерв ограничивает свободные деньги на счета — его можно снизить или часть снять в восстановлении.`,
      };
  }
}
