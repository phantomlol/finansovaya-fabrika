// @ts-check
/**
 * ЕДИНЫЙ 16-шаговый путь расчёта месяца (Приложение G.1, раздел 5, раздел 7, Приложение N).
 *
 * Принципы реализации:
 * - Чистые функции: получают game, план и cfg; работают с глубокой копией, не читают DOM, localStorage и не зовут Math.random().
 * - Одна внутренняя функция runMonthCore содержит шаги 1–16 в строго фиксированном порядке (см. комментарии «ШАГ N»).
 *   Прогноз («simulateMonth»), «Что если?» («whatIf») и фактический ход («executeMonth») вызывают ИМЕННО её.
 * - Отчёт хода имеет ровно четыре верхнеуровневых ключа N: input, operations, totals, explanation.
 * - Доменные фазы game.phase — строго набор из 00-preflight (N.1): 'overview' | 'planning' | 'result' | 'recovery' | 'campaign-summary'.
 *   UI-экраны (14 имён из 12.10) живут в session.screen, отдельно от домена.
 */

import { clone, round2, clamp, roundIntHalfUp } from './math.js';
import { computeProductionBatch } from './production.js';
import {
  sellFromFinishedPool, computeProfitTotals, sumReceivables, sumPayables,
  sumPrincipalDebt, buildLoanSchedule,
} from './finance.js';
import { computeDemandForecast, computeDemandDeviationFacts } from './demand.js';
import { drawUnitFloat, deterministicShuffleIndices } from './rng.js';
import { computeMonthEffects, normalizeEventOptionMap } from './eventModifiers.js';
import {
  validatePlanStructure, makeMessage, parseNumberInput, PAYMENT_CATEGORY_ORDER,
} from './validatePlan.js';
import { assertInvariants } from './invariants.js';
import { releaseReserve } from './finance.js';

/**
 * Доменные фазы игры (совпадают с 00-preflight.md §3 и N.1).
 */
export const DOMAIN_PHASES = ['overview', 'planning', 'result', 'recovery', 'campaign-summary'];

/**
 * Значения полей плана по умолчанию из сценария (5.2, 12.12 п. 5, 6.2).
 */
export function defaultDraftPlanForMonth(game, cfg) {
  return {
    price: cfg.scenario?.defaults?.price ?? cfg.demand.basePrice,
    production: cfg.scenario?.defaults?.production ?? 60,
    purchaseRaw: cfg.scenario?.defaults?.purchaseRaw ?? 40,
    ads: cfg.scenario?.defaults?.ads ?? 0,
    desiredReserve: game.reserveBalance ?? cfg.start.reserveBalance ?? 0,
    maintenance: 0,
    training: 0,
    takeLoan: false,
    eventOption: null,
    supplierPaymentChoice: 'immediate',
  };
}

/**
 * Детерминированный порядок 6 известных заранее рисков для «Испытания на устойчивость» (3.4, 9).
 * Считается ровно один раз при создании партии и хранится в game.challengeOrder.
 */
export function buildChallengeOrder(seed, count) {
  return deterministicShuffleIndices(count, seed || 1);
}

/**
 * Выбирает события месяца из конфигурации сценария / списка рисков испытания.
 * В обучении события строго фиксированы и привязаны к месяцам — никакой скрытой случайной выборки (9, A, F).
 */
export function resolveEventsForMonth(game, cfg, options = {}) {
  if (game.noRandomEvents || game.gameMode === 'no-events' || cfg.scenario?.noRandomEvents === true) {
    return [];
  }
  if (game.eventMode === 'challenge-seeded') {
    const pool = game.challengePool || [];
    const order = game.challengeOrder || buildChallengeOrder(game.rngSeed || 1, pool.length);
    const pos = (game.monthIndex - 1) % Math.max(1, order.length);
    const pickedIdx = order.length > 0 ? order[pos] : 0;
    const picked = pool[pickedIdx];
    return picked ? [clone(picked)] : [];
  }
  const byMonth = options.eventsByMonth || cfg.scenario?.eventsByMonth || game.eventsByMonth;
  if (byMonth && Array.isArray(byMonth[game.monthIndex])) {
    return byMonth[game.monthIndex].filter(ev => ev && ev.enabled !== false).map(clone);
  }
  const catalog = options.scenarioEvents || cfg.scenario?.events || game.scenarioEvents || [];
  return catalog.filter(ev => Array.isArray(ev.months) && ev.months.includes(game.monthIndex) && ev.enabled !== false).map(clone);
}

/**
 * Начало месяца (подготовка). Фиксирует активные карточки месяца ДО плана и их ценовые/мощностные эффекты.
 * Не тратит счётчик RNG при повторных вызовах: при одном (gameId, monthIndex) события и demandRoll одни и те же.
 */
export function prepareMonth(gameInput, cfg, options = {}) {
  const g = clone(gameInput);
  if (!g.currentMonthPrepared || g.preparedMonthIndex !== g.monthIndex) {
    g.currentMonthPrepared = true;
    g.preparedMonthIndex = g.monthIndex;
    g.currentMonthEvents = resolveEventsForMonth(g, cfg, options);
    // Отклонение спроса месяца от середины (demandRoll ∈ [−1, 1]) определено парой (seed, номер месяца).
    // Оно одинаково для прогнозов «Что если?» (там сравниваются планы при одном относительном отклонении), но НЕ показывается игроку как обещание!
    g.monthDemandRoll = Math.round((drawUnitFloat(g.rngSeed || 1, g.monthIndex, 202) * 2 - 1) * 1e6) / 1e6;
  }
  return g;
}

/**
 * Формирует платежный календарь из реальных открытых записей на текущий месяц M, M+1, M+2 и более поздний срок (G.7).
 * Суммы и строки берутся из game.receivables, game.payables, game.debtAccounts и game.incomingDeliveries.
 */
export function computePaymentCalendar(game, cfg, extraIncoming = []) {
  const m = game.monthIndex || 1;
  const total = game.totalMonths || 6;
  const buckets = [0, 1, 2, 'later'].map(k => ({
    key: k,
    label: k === 0 ? `Месяц ${m} (текущий)` : (k === 'later' ? 'Позже' : `Месяц ${m + k}`),
    relativeText: k === 0 ? 'в этом месяце' : (k === 'later' ? 'срок позже M+2 или после кампании' : `через ${k} мес.`),
    inflows: [],
    outflows: [],
    inTotal: 0,
    outTotal: 0,
  }));
  const bucketFor = (dueM) => {
    if (dueM <= m) return buckets[0];
    if (dueM === m + 1) return buckets[1];
    if (dueM === m + 2) return buckets[2];
    return buckets[3];
  };

  for (const r of (game.receivables || [])) {
    const b = bucketFor(r.dueMonth);
    const overdue = r.dueMonth < m;
    b.inflows.push({
      id: r.id, label: r.label || 'Счёт покупателя к получению', amount: r.amount, dueMonth: r.dueMonth,
      status: overdue ? `просрочено (срок был месяц ${r.dueMonth})` : `срок: месяц ${r.dueMonth}`,
    });
  }

  for (const p of (game.payables || [])) {
    const b = bucketFor(p.dueMonth);
    const overdue = p.dueMonth < m;
    b.outflows.push({
      id: p.id, label: p.label || 'Счёт к оплате', amount: p.amount, dueMonth: p.dueMonth, kind: p.kind || 'other',
      status: overdue ? `просрочено (не оплачено в месяце ${p.dueMonth})` : `срок: месяц ${p.dueMonth}`,
      note: 'оплата уже начисленного счёта — не списывается в прибыль повторно',
    });
  }

  for (const acc of (game.debtAccounts || [])) {
    for (const inst of (acc.installments || [])) {
      const pRem = round2(Math.max(0, inst.plannedPrincipal - (inst.principalPaid || 0)));
      // Проценты показываем в календаре их месяца начисления, если ещё не закрыты
      if (!inst.interestCharged) {
        const bi = bucketFor(inst.dueMonth);
        bi.outflows.push({
          id: `${acc.id}-int-${inst.index}`, label: `Проценты по займу, взнос ${inst.index} (стоимость кредита — расход)`, amount: inst.plannedInterest,
          dueMonth: inst.dueMonth, kind: 'interest', status: inst.dueMonth < m ? 'просрочено' : `срок: месяц ${inst.dueMonth}`,
          note: 'проценты входят в расходы прибыли месяца начисления',
        });
      }
      if (pRem > 0) {
        const bp = bucketFor(inst.dueMonth);
        bp.outflows.push({
          id: `${acc.id}-pr-${inst.index}`, label: `Основной долг по займу, взнос ${inst.index} из ${acc.termMonths || 3}`, amount: pRem,
          dueMonth: inst.dueMonth, kind: 'loan-principal', status: inst.dueMonth < m ? `просрочено (не погашено вовремя)` : `срок: месяц ${inst.dueMonth}${inst.dueMonth > total ? ' (после последнего месяца кампании)' : ''}`,
          note: 'погашение основного долга уменьшает долг и деньги, но НЕ прибыль',
        });
      }
    }
  }

  // Ожидаемые поставки сырья в пути (не деньги сейчас! Оплата при получении — договорная стоимость, показана явно):
  const deliveriesNote = (game.incomingDeliveries || []).map(d => ({
    id: d.id, quantity: d.quantity, arrivalMonth: d.arrivalMonth,
    expectedAmount: round2(d.quantity * (d.unitPrice ?? cfg.material.basePrice)),
    unitPrice: d.unitPrice ?? cfg.material.basePrice,
  }));

  // Дополнительные прогнозные строки (помечены forecast: true — не часть реального долга сейчас!):
  for (const ex of extraIncoming) {
    const b = bucketFor(ex.dueMonth ?? m);
    const target = ex.direction === 'in' ? b.inflows : b.outflows;
    target.push({ ...ex, status: ex.status || 'прогноз по текущему плану (ещё не счёт)', forecast: true });
  }

  for (const b of buckets) {
    b.outflows.sort((a, b2) => a.dueMonth - b2.dueMonth || (PAYMENT_CATEGORY_ORDER[a.kind] || 10) - (PAYMENT_CATEGORY_ORDER[b2.kind] || 10));
    b.inTotal = round2(b.inflows.reduce((s, x) => s + x.amount, 0));
    b.outTotal = round2(b.outflows.reduce((s, x) => s + x.amount, 0));
  }
  return { monthIndex: m, periods: buckets, incomingDeliveries: deliveriesNote };
}

/**
 * Учебная сводка «Финансовое положение» (7.10) — не полный бухгалтерский баланс.
 */
export function computePositionSnapshot(s) {
  const cash = round2(Math.max(0, s.cashBalance || 0));
  const receivablesTotal = sumReceivables(s.receivables || []);
  const rawInventoryValue = round2(Math.max(0, s.rawInventoryValue || 0));
  const finishedInventoryValue = round2(Math.max(0, s.finishedInventoryValue || 0));
  const assetsCountedTotal = round2(cash + receivablesTotal + rawInventoryValue + finishedInventoryValue);
  const payablesTotal = sumPayables(s.payables || []);
  const principalDebtTotal = sumPrincipalDebt(s.debtAccounts || []);
  const liabilitiesTotal = round2(payablesTotal + principalDebtTotal);
  return {
    cash, receivablesTotal, rawInventoryValue, finishedInventoryValue,
    assetsCountedTotal, payablesTotal, principalDebtTotal, liabilitiesTotal,
    netPosition: round2(assetsCountedTotal - liabilitiesTotal),
  };
}

function fmt(v) {
  return formatN(v);
}

export function formatN(v) {
  const n = Math.round((Number(v) || 0) * 100) / 100;
  const neg = n < 0;
  const fixed = Math.abs(n).toFixed(2);
  const [ip, dp] = fixed.split('.');
  const grouped = ip.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return (neg ? '−' : '') + grouped + (dp === '00' ? '' : ',' + dp);
}

/**
 * Цена новой закупки сырья в текущем месяце (учитывает долгосрочную цену состояния g.materialPriceCurrent,
 * разовые множители/добавки событий месяца, скидку за объём и выбор альтернативного материала).
 * Чистая функция — используется в плане, прогнозе и факте одинаково.
 */
export function computePurchasePricing(game, purchaseQty, eff, cfg) {
  const baseNow = typeof game.materialPriceCurrent === 'number' && game.materialPriceCurrent > 0
    ? game.materialPriceCurrent
    : (cfg.material?.basePrice ?? 5);
  let unitPrice = round2(baseNow * (eff.materialPriceMultiplier || 1) + (eff.materialPriceDelta || 0));
  unitPrice = Math.max(0.01, unitPrice);
  let volumeApplied = false;
  let volumeInfo = null;
  if (eff.volumeDiscount) {
    const disc = eff.volumeDiscount;
    volumeInfo = {
      minKits: disc.minKits,
      normalUnitPrice: unitPrice,
      discountedUnitPrice: Math.min(unitPrice, round2(disc.unitPrice)),
      eligible: purchaseQty >= disc.minKits && purchaseQty > 0,
    };
    if (volumeInfo.eligible) {
      unitPrice = volumeInfo.discountedUnitPrice;
      volumeApplied = true;
    }
  }
  let altApplied = false;
  if (eff.altMaterialOption) {
    unitPrice = round2(unitPrice + (eff.altMaterialOption.priceExtraPerKit || 0));
    altApplied = true;
  }
  return { unitPrice: Math.max(0.01, unitPrice), baseNow, volumeApplied, volumeInfo, altApplied };
}

/**
 * Предварительный расчёт максимума для подсказки «штук за месяц, максимум N» — сколько можно ПРОИЗВЕСТИ
 * при выбранной закупке с учётом сегодняшнего прихода и физической мощности месяца (без проверки денег — деньги это риск!).
 */
export function computeMonthLimits(game, plan, cfg, options = {}) {
  const activeEvents = options.activeEvents !== undefined ? options.activeEvents : (game.currentMonthEvents || []);
  const eff = computeMonthEffects(activeEvents, normalizeEventOptionMap(plan?.eventOption, activeEvents));
  const baseCapacity = options.baseCapacity ?? cfg.production.baseCapacity ?? 100;
  const effectiveCapacity = Math.max(0, Math.floor(baseCapacity + (eff.capacityDelta || 0)));
  const buyQty = Math.max(0, Math.floor(Number(plan?.purchaseRaw) || 0));
  const m = game.monthIndex || 1;
  let oldArriving = 0;
  for (const d of (game.incomingDeliveries || [])) {
    if (d.arrivalMonth <= m) oldArriving += d.quantity;
  }
  const delayFrac = eff.altMaterialOption ? 0 : Math.min(0.8, Math.max(0, eff.supplierDelayFraction || 0));
  const wantedNewArriving = Math.max(0, buyQty - Math.floor(buyQty * delayFrac));
  const whCap = cfg.warehouse?.rawCapacity ?? 400;
  const oldAccepted = Math.min(oldArriving, Math.max(0, whCap - (game.rawMaterials || 0)));
  const newAccepted = Math.min(wantedNewArriving, Math.max(0, whCap - (game.rawMaterials || 0) - oldAccepted));
  const rawAvail = (game.rawMaterials || 0) + oldAccepted + newAccepted;
  const labor = cfg.production.laborCapacity ?? 100;
  const perLamp = cfg.material?.materialPerLamp || 1;
  const maxByMaterial = Math.floor(rawAvail / perLamp);
  const maxPhysicalProduction = Math.min(effectiveCapacity, labor);
  const maxAllowedProduction = Math.min(maxPhysicalProduction, maxByMaterial);
  return {
    baseCapacity, effectiveCapacity, capacityDelta: eff.capacityDelta || 0,
    laborCapacity: labor, physicalMaxProduction: maxPhysicalProduction,
    rawOnStart: game.rawMaterials || 0, arrivingFromPast: oldAccepted, arrivingFromNewPlan: newAccepted,
    rawAvailableBeforeProduction: rawAvail, materialPerLamp: perLamp,
    maxByMaterial, maxAllowedProduction,
    freeWarehouseSpace: Math.max(0, whCap - (game.rawMaterials || 0) - oldAccepted),
    warehouseRawCapacity: whCap,
    materialsPricePreview: computePurchasePricing(game, buyQty, eff, cfg),
    monthEffects: eff,
  };
}

/**
 * Симуляция месяца для прогноза («simulateMonth»): не пишет в game, не меняет его денег, журнала и фазы.
 * Принимает ЛЮБЫЕ планы (даже выходящие за пределы мощности — для «Что если?» и ядра J.5), а движок физически ограничивает выпуск и склад.
 * @param {object} gameInput — снимок начала месяца (не меняется!)
 * @param {object} rawPlan — рассматриваемый план
 * @param {object} cfg — полная конфигурация сценария
 * @param {object} [options] — { activeEvents, toolsAvailable, seasonalityMultiplier, demandRoll, baseCapacity }
 * @returns {object} report с четырьмя ключами input, operations, totals, explanation
 */
export function simulateMonth(gameInput, rawPlan, cfg, options = {}) {
  const g = prepareMonth(clone(gameInput), cfg, options);
  const activeEvents = options.activeEvents !== undefined ? options.activeEvents : (g.currentMonthEvents || []);
  // Неуказанные поля частичного плана дополняются разумными значениями по умолчанию текущего месяца (но явные '' или неверные числа сохраняются и диагностируются!).
  const mergedPlan = { ...defaultDraftPlanForMonth(g, cfg), ...clone(rawPlan || {}) };
  const run = runMonthCore(g, mergedPlan, cfg, { ...options, activeEvents, writeToState: false });
  return run.report;
}

/**
 * Фактический расчёт месяца (executeMonth) — вызывается ровно один раз контроллером после подтверждения.
 * - Отклоняет повторный расчёт уже закрытого месяца (completedMonthIndices содержит месяц или turnId уже в resolvedTurnIds).
 * - Отклоняет блокирующие ошибки формы (`INVALID_PLAN`), КРОМЕ предупреждённого ограничения по СЫРЬЮ (J.5):
 *   выпуск в пределах мощности, но выше сырья проходит с предупреждением и фактически выпускает `min(план, мощность, сырьё, труд)`!
 * - Сохраняет НЕИЗМЕНЯЕМЫЙ отчёт месяца в `game.monthReports` (замороженная копия JSON — её не переписывают ни справка, ни восстановление!).
 */
export function executeMonth(gameInput, rawPlan, cfg, options = {}) {
  const prepared = prepareMonth(clone(gameInput), cfg, options);
  const mergedPlan = { ...defaultDraftPlanForMonth(prepared, cfg), ...clone(rawPlan || {}) };
  const m = prepared.monthIndex;
  const turnId = options.turnId || `turn-${prepared.gameId || 'g'}-${m}`;

  if ((prepared.completedMonthIndices || []).includes(m) || (prepared.resolvedTurnIds || []).includes(turnId)) {
    const err = new Error(`TURN_ALREADY_COMPLETED: месяц ${m} уже завершён — повторный расчёт и переигрывание запрещены (H.4, J.14).`);
    err.code = 'TURN_ALREADY_COMPLETED';
    throw err;
  }

  const activeEvents = options.activeEvents !== undefined ? options.activeEvents : (prepared.currentMonthEvents || []);
  const limits = computeMonthLimits(prepared, mergedPlan, cfg, { ...options, activeEvents });
  const check = validatePlanStructure(prepared, mergedPlan, {
    monthIndex: m,
    activeEvents,
    toolsAvailable: options.toolsAvailable || prepared.toolsAvailable || cfg.tools,
    baseCapacity: options.baseCapacity ?? cfg.production.baseCapacity,
    effectiveCapacity: limits.effectiveCapacity,
    estUnitCost: options.estUnitCost,
  }, cfg);

  if (!check.ok && options.allowFormBypass !== true) {
    const err = new Error('INVALID_PLAN: ' + check.errors.map(e => e.title).join('; '));
    err.code = 'INVALID_PLAN';
    err.errors = check.errors;
    throw err;
  }

  const run = runMonthCore(prepared, mergedPlan, cfg, { ...options, activeEvents, writeToState: true, turnId, formValidation: check });
  const next = run.nextGame;
  next.completedMonthIndices = [...(prepared.completedMonthIndices || []), m];
  next.phase = run.report.totals.hasCashShortfall ? 'recovery' : 'result';
  next.lastCompletedMonthIndex = m;
  next.resolvedTurnIds = Array.from(new Set([...(prepared.resolvedTurnIds || []), turnId]));
  next.lastResolvedTurnId = turnId;
  next.acceptedPlan = clone(mergedPlan);
  // Журнал решений, событий и итогов (12.7):
  next.journalEntries.push({
    id: `j-plan-${m}`,
    kind: 'decision',
    monthIndex: m,
    periodLabel: `Месяц ${m} из ${next.totalMonths || 6}`,
    title: `Решения месяца ${m}: цена ${formatN(next.acceptedPlan.price ?? run.report.totals.price)} УЕ, выпуск ${next.acceptedPlan.production ?? run.report.totals.plannedProduction} шт., закупка ${next.acceptedPlan.purchaseRaw ?? 0} компл.`,
    shortSummary: `План принят игроком после проверки (${check.warnings.length > 0 ? `предупреждений риска до подтверждения: ${check.warnings.length}` : 'без предупреждений о риске сырья'}).`,
    relatedTerms: ['Цена', 'План производства', 'Резерв'],
  });
  next.journalEntries.push({
    id: `j-events-${m}`,
    kind: 'event',
    monthIndex: m,
    periodLabel: `Месяц ${m} из ${next.totalMonths || 6}`,
    title: activeEvents.length > 0 ? `События месяца ${m}: ${activeEvents.map(e => e.title).join('; ')}` : `Месяц ${m}: без карточек случайных событий`,
    shortSummary: run.report.explanation.eventMessages.join(' ') || 'Месяц прошёл без дополнительных карточек событий.',
    relatedTerms: ['Спрос', 'Постоянные расходы', 'Репутация'],
  });
  assertInvariants(next, cfg);
  return { report: run.report, nextGame: next };
}

/**
 * Сравнение 2–3 планов на ОДНОМ снимке game, одной конфигурации, одних и тех же событиях и одном demandRoll («Что если?», 8.4, G.8).
 * Ничего не меняет в основной игре. В карточках — общий набор показателей G.8 и честный выбранный критерий без «лучшего» без условия.
 */
export function comparePlansWhatIf(gameInput, plansList, cfg, options = {}) {
  const base = clone(gameInput);
  const prepared = prepareMonth(base, cfg, options);
  const sharedEvents = options.activeEvents !== undefined ? options.activeEvents : (prepared.currentMonthEvents || []);
  const sharedNoise = options.noiseShare !== undefined
    ? options.noiseShare
    : (typeof gameInput.monthNoiseShareOverride === 'number' ? gameInput.monthNoiseShareOverride : (cfg.demand?.noiseShare ?? 0.05));
  // Одинаковый настрой спроса для всех сравниваемых планов: либо общая середина диапазона (0 — честное «ожидание» без случайного сдвига),
  // либо явно переданный общий options.demandRoll. Во всех случаях ВСЕ планы считаются при ОДНОМ И ТОМ ЖЕ относительном положении в одном и том же диапазоне.
  const sharedRoll = options.demandRoll !== undefined ? clamp(-1, 1, options.demandRoll) : 0;
  const sharedOptions = { ...options, activeEvents: sharedEvents, noiseShare: sharedNoise, demandRoll: sharedRoll };

  const plans = (plansList || []).slice(0, 3).map(p => ({ ...defaultDraftPlanForMonth(base, cfg), ...clone(p) }));
  const items = plans.map((plan, idx) => {
    const r = simulateMonth(prepared, plan, cfg, sharedOptions);
    const t = r.totals;
    const riskText = t.hasCashShortfall
      ? `Риск нехватки ${formatN(t.cashShortfall)} УЕ на счета со сроком в этом месяце`
      : (t.unmetDemand > 0
        ? `Возможен неудовлетворённый спрос: около ${t.unmetDemand} шт. покупатели хотели больше, чем есть на складе`
        : (t.started < t.plannedProduction
          ? `Выпуск ограничится доступными ресурсами: начато ${t.started} из ${t.plannedProduction} шт.`
          : 'Кассовый разрыв при текущих предположениях не ожидается'));
    const cal = computePaymentCalendar({ ...prepared }, cfg, []);
    const m1 = cal.periods[1];
    const m2 = cal.periods[2];
    return {
      label: (plan && plan.label) || `План ${['А', 'Б', 'В'][idx] || (idx + 1)}`,
      // Полный набор показателей G.8 + §8.4, все из одного согласованного расчёта этого плана:
      price: t.price,
      production: t.plannedProduction,
      started: t.started,
      ads: t.adsBudget,
      demandExpected: t.demandExpected,
      demandRangeText: `${t.demandLow}–${t.demandHigh} шт. (ориентир ${t.demandExpected})`,
      expectedSales: t.sold, // фактические ожидаемые продажи модели при спросе ориентира (не больше пула ГП!)
      expectedMarketSales: t.marketSold,
      extraOrderSold: t.extraOrderSold,
      revenue: t.revenue,   // выручка-прогноз = фактические продажи модели этого плана × цена (+ цена доп. заказа), не план производства
      grossProfit: t.grossProfit,
      expectedProfit: t.netResult, // ожидаемая прибыль (чистый результат периода)
      operatingProfit: t.operatingProfit,
      cashEnd: t.cashEnd,
      cashShortfall: t.cashShortfall,
      risk: riskText,
      riskShortfallText: riskText,
      stockLeft: t.fgQtyEnd, // остаток готового запаса (ламп)
      stockValueLeft: t.fgValueEnd,
      rawLeft: t.rawKitsEnd,
      debtPayment: round2(t.paidLoanPrincipal), // платёж по основному долгу (не в прибыли)
      interestExpense: t.interestExpense,
      futureBillsText: `Открытые отложенные счета и график займа по календарю без нового плана: месяц ${prepared.monthIndex + 1} — ${formatN(m1.outTotal)} УЕ, месяц ${prepared.monthIndex + 2} — ${formatN(m2.outTotal)} УЕ`,
      m1OutTotal: m1.outTotal,
      m2OutTotal: m2.outTotal,
      note: `При ориентире спроса (${sharedNoise > 0 ? `диапазон ${t.demandLow}–${t.demandHigh} шт., для сравнения взят одинаковый центр диапазона` : 'фиксированный спрос сценария'}). Прогноз — не гарантия.`,
    };
  });
  return {
    snapshotLabel: `Снимок на начало месяца ${base.monthIndex} (деньги ${formatN(base.cashBalance)} УЕ, одинаковые карточки месяца и общий ориентир спроса)`,
    disclaimer: 'Все варианты рассчитаны одним и тем же движком на одном исходном состоянии, одних карточках событий и одинаковом положении в диапазоне спроса (для чистого сравнения планов — в центре диапазона, если не выбран общий сдвиг). Это не гарантия будущего факта.',
    criterionNote: 'Никакой план здесь не назван «лучшим»: показаны независимые показатели и риски, а выбор зависит от вашей цели месяца (прибыль, запас денег, резерв или минимальный риск дефицита).',
    items,
    activePlanUnchanged: true,
  };
}

/**
 * Переход из результата закрытого месяца (или после завершения восстановления) к следующему месяцу либо в итог кампании.
 * Никогда не допускает «7 из 6»: после последнего месяца totalMonths фаза становится campaign-summary и monthIndex = totalMonths.
 */
export function advanceAfterMonthResult(gameInput, cfg, options = {}) {
  const g = clone(gameInput);
  if (g.phase === 'recovery') {
    const err = new Error('Сначала завершите шаг восстановления на экране «Восстановление».');
    err.code = 'RECOVERY_STILL_OPEN';
    throw err;
  }
  const total = g.totalMonths || 6;
  const completed = Array.from(g.completedMonthIndices || []);
  if (completed.length === 0) {
    throw new Error('CANNOT_ADVANCE: ни один месяц ещё не завершён.');
  }
  const lastDone = Math.max(...completed);

  // Штраф репутации за просроченные к концу месяца после восстановления счета (00-preflight §6) — один раз за месяц.
  const appliedPenaltyMonths = g.reputationPenaltyAppliedMonths || [];
  const mDone = lastDone;
  if (!appliedPenaltyMonths.includes(mDone)) {
    const overdueLeft = (g.payables || []).filter(p => p.dueMonth <= mDone);
    if (overdueLeft.length > 0) {
      g.reputation = clamp(0, 100, round2(g.reputation - 2));
      g.journalEntries.push({
        id: `j-rep-${mDone}`, kind: 'reputation', monthIndex: mDone, periodLabel: `Месяц ${mDone} из ${total}`,
        title: `Просроченные обязательства по итогам месяца ${mDone} — влияние на доверие`,
        shortSummary: `На конец месяца ${mDone} после восстановления остались неоплаченные счета с текущим сроком на сумму ${formatN(sumPayables(overdueLeft))} УЕ. По правилу модели репутация мастерской снизилась на 2 балла (сейчас ${Math.round(g.reputation)} из 100), что изменяет множитель доверия клиентов в спросе будущего месяца.`,
        relatedTerms: ['Репутация', 'Кредиторская задолженность'],
      });
    }
    g.reputationPenaltyAppliedMonths = [...appliedPenaltyMonths, mDone];
  }

  // Очищаем дешёвые вспомогательные флаги начала месяца.
  g.currentMonthPrepared = false;
  g.preparedMonthIndex = null;
  g.lastResolvedTurnId = null;
  g.recoveryOutcome = null;

  if (lastDone >= total) {
    g.monthIndex = total; // остаётся 6, а не 7!
    g.phase = 'campaign-summary';
    g.campaignSummary = computeCampaignSummary(g, cfg);
    assertInvariants(g, cfg);
    return { nextGame: g, becameSummary: true };
  }

  g.monthIndex = lastDone + 1;
  g.phase = 'overview';
  g.draftPlan = defaultDraftPlanForMonth(g, cfg);
  const next = prepareMonth(g, cfg, options);
  assertInvariants(next, cfg);
  return { nextGame: next, becameSummary: false };
}

/**
 * Подсчёт итогов кампании и многокритериальной панели (11.1, 12.9, F.7 — без одного «магического» индекса).
 */
export function computeCampaignSummary(game, cfg) {
  const reports = game.monthReports || [];
  const n = reports.length;
  const sum = (fn) => round2(reports.reduce((s, r) => s + (fn(r.totals) || 0), 0));
  const totalRevenue = sum(t => t.revenue);
  const totalCogs = sum(t => t.cogs);
  const totalGross = sum(t => t.grossProfit);
  const totalOperating = sum(t => t.operatingProfit);
  const totalNet = sum(t => t.netResult);
  const totalTax = sum(t => t.tax);
  const totalInterest = sum(t => t.interestExpense);
  const totalGood = sum(t => t.goodProduced);
  const totalDefects = sum(t => t.defects);
  const totalStarted = sum(t => t.started);
  const totalSold = sum(t => t.sold);
  const recoveryNetSum = round2((game.recoveryRecords || []).reduce((s, r) => s + (r.netResultStep || 0), 0));
  const minCash = reports.length > 0 ? Math.min(...reports.map(r => r.totals.cashEnd)) : game.cashBalance;
  const maxCash = reports.length > 0 ? Math.max(...reports.map(r => r.totals.cashEnd)) : game.cashBalance;
  const fixedCostCfg = cfg.economy?.fixedCostMonthly ?? 350;
  const monthsWithRisk = reports.filter(r => r.totals.hasCashShortfall || r.totals.cashEnd < (cfg.economy?.fixedCostMonthly ?? 350)).length;
  const monthsWithShortfall = reports.filter(r => r.totals.hasCashShortfall).length;
  const posNow = computePositionSnapshot(game);
  const initialCapital = cfg.economy?.initialOwnerCapital ?? 2800;
  const ownerContributions = round2(game.ownerContributions || 0);
  const checkDiff = round2(posNow.netPosition - (initialCapital + ownerContributions + totalNet + recoveryNetSum));

  const totalCashFromCurrentImmediate = sum(t => t.cashInImmediateSales);
  const totalMarketRealDemand = sum(t => (t.demandRealized !== undefined ? t.demandRealized : t.demandExpected));
  const totalExtraOrderDemand = sum(t => t.extraOrderOfferedQty || 0);
  const totalAllRealDemand = round2(totalMarketRealDemand + totalExtraOrderDemand);
  const totalRealUnmet = sum(t => t.totalUnservedIncludingOrder !== undefined ? t.totalUnservedIncludingOrder : (t.unmetDemand || 0));
  // Доля выполненного ФАКТИЧЕСКОГО спроса месяцев (реальный рыночный спрос месяца + принятые доп. заказы, а не прогнозный центр):
  const totalUnmet = totalRealUnmet;
  const fulfilledDemandShare = totalAllRealDemand > 0 ? Math.min(100, Math.round((totalSold / totalAllRealDemand) * 1000) / 10) : 100;

  // Концентрация по условному составу выручки: модель имеет одного вымышленного ключевого оптового дилера «Студия «Свет»» (или счета разных дилеров).
  // Покажем структуру поступлений (сразу vs отсрочка) и метрики зависимости из F.7 — с пояснением, как считаются!

  const concentrationReview = computeConcentrationSnapshot(game, cfg);

  // Сильные решения и моменты риска — на основе фактических данных месяцев (без оценки личности игрока, 11.2, 12.9):
  const strengths = [];
  const risks = [];
  const monthNotes = reports.map(r => ({ m: r.totals.cashStart !== undefined ? r.input.monthIndex : r.operations.monthIndex, t: r.totals, r }));

  if (totalNet > 0) strengths.push({ text: `За всё время кампании суммарный чистый результат положительный (${totalNet >= 0 ? '+' : ''}${formatN(totalNet)} УЕ) — выручка от проданных ламп перекрыла их себестоимость и расходы периода.`, month: null });
  const bestProfitMonth = monthNotes.reduce((best, cur) => (!best || cur.t.netResult > best.t.netResult) ? cur : best, null);
  if (bestProfitMonth && bestProfitMonth.t.netResult > 0) {
    strengths.push({ text: `Самый сильный месяц по чистому результату — месяц ${bestProfitMonth.m} (${bestProfitMonth.t.netResult >= 0 ? '+' : ''}${formatN(bestProfitMonth.t.netResult)} УЕ): продано ${bestProfitMonth.t.sold} ламп при выручке ${formatN(bestProfitMonth.t.revenue)} УЕ и запасе готовых на конец ${bestProfitMonth.t.fgQtyEnd} шт.`, month: bestProfitMonth.m });
  }
  const lowestDefectMonth = monthNotes.filter(x => x.t.started >= 20).reduce((best, cur) => (!best || cur.t.defects / Math.max(1, cur.t.started) < best.t.defects / Math.max(1, best.t.started)) ? cur : best, null);
  if (lowestDefectMonth && lowestDefectMonth.t.trainingLevelEnd > 0) {
    strengths.push({ text: `К моменту месяца ${lowestDefectMonth.m} вложения в обучение работников проявились в снижении брака партий (снижение брака действует со следующего месяца после курса — это видно по уровню подготовки ${lowestDefectMonth.t.trainingLevelEnd}).`, month: lowestDefectMonth.m });
  }
  if (strengths.length === 0 && reports.length > 0) {
    strengths.push({ text: 'Вы последовательно управляли мастерской в течение всех 6 месяцев и наблюдали взаимосвязь цены, производства и платежей на реальных решениях.', month: null });
  }

  if (monthsWithShortfall > 0) {
    const firstShort = monthNotes.find(x => x.t.hasCashShortfall);
    risks.push({ text: `В ${monthsWithShortfall} из ${n} завершённых месяцев возникал недостаток денег на счета с наступившим сроком${firstShort ? ` (впервые в месяце ${firstShort.m} — не хватило ${formatN(firstShort.t.cashShortfall)} УЕ)` : ''}. Это ситуация ликвидности, а не «плохой игрок».`, month: firstShort ? firstShort.m : null });
  } else if (risks.length === 0 || n > 0) {
    if (monthsWithShortfall === 0) risks.push({ text: `Ни в одном из ${n} завершённых месяцев обязательства месяца не остались неоплаченными на конец расчёта: у мастерской хватило денежных поступлений или стартовой подушки на текущие счета.`, month: null });
  }
  if (minCash < (cfg.economy?.fixedCostMonthly ?? 350)) {
    risks.push({ text: `Минимальный остаток денег за кампанию опускался до ${formatN(minCash)} УЕ — ниже одного месяца постоянных расходов (${formatN(cfg.economy?.fixedCostMonthly ?? 350)} УЕ).`, month: null });
  }
  if (posNow.principalDebtTotal > 0) {
    risks.push({ text: `На момент итогов остаётся непогашенный основной долг по займам ${formatN(posNow.principalDebtTotal)} УЕ${game.phase === 'campaign-summary' && (game.monthIndex || 6) >= 6 ? ' — часть платежей по графику приходится уже на время после последнего месяца кампании (см. график кредита)' : ''}.`, month: null });
  }

  const concepts = ['Выручка и продажи', 'Себестоимость и брак', 'Постоянные и переменные затраты', 'Дебиторская задолженность и ликвидность', 'Резерв', 'Основной долг и проценты', 'Условный налог'];
  if ((game.ownerContributions || 0) > 0) concepts.push('Собственный капитал (вклад владельца)');

  // Один персонализированный вывод строго на основе игровых данных (12.9, 11.2)
  let personalConclusion;
  if (checkDiff !== 0) {
    personalConclusion = `По данным ваших шести месяцев: в сумме продано ${totalSold} ламп, выручка составила ${formatN(totalRevenue)} УЕ. Обратите внимание на связку «деньги на счету» и «счета клиентов к получению» — часть ресурсов сейчас находится в товарном запасе (${game.finishedGoods} ламп) или ожидается от покупателей.`;
  } else {
    const cashDelta = round2(game.cashBalance - (game.initialCashSnapshot ?? cfg.start?.cashBalance ?? 2400));
    personalConclusion = `По вашим цифрам кампании: начальный учётный капитал мастерской ${formatN(initialCapital)} УЕ превратился в учтённую финансовую позицию ${formatN(posNow.netPosition)} УЕ (вклад владельца плюс сумма чистых результатов месяцев ${totalNet >= 0 ? '+' : ''}${formatN(totalNet)} УЕ и шагов восстановления запасов ${formatN(recoveryNetSum)} УЕ${ownerContributions > 0 ? ` и дополнительные вклады владельца ${formatN(ownerContributions)} УЕ` : ''}). Изменение наличных денег за время игры (${cashDelta >= 0 ? '+' : ''}${formatN(cashDelta)} УЕ) не всегда совпадает с этой суммой, потому что часть средств ушла в запасы сырья, готовых ламп или осталась в счетах покупателей.`;
  }

  return {
    monthsCompleted: n,
    periodRangeText: `Месяцы 1–${game.totalMonths || 6}`,
    totals: {
      revenue: totalRevenue, cogs: totalCogs, grossProfit: totalGross, operatingProfit: totalOperating,
      tax: totalTax, interest: totalInterest, netResult: totalNet, recoveryResult: recoveryNetSum,
      sold: totalSold, started: totalStarted, goodProduced: totalGood, defects: totalDefects,
      unmetDemand: totalUnmet, avgDefectPercent: totalStarted > 0 ? Math.round(totalDefects / totalStarted * 1000) / 10 : 0,
      fulfilledDemandShare,
      cashStartCampaign: game.initialCashSnapshot ?? cfg.start?.cashBalance ?? 2400,
      cashEnd: game.cashBalance, minCash, maxCash,
      reserveEnd: game.reserveBalance,
      principalDebtEnd: posNow.principalDebtTotal, payablesEnd: posNow.payablesTotal, receivablesEnd: posNow.receivablesTotal,
      finishedGoodsEnd: game.finishedGoods, finishedValueEnd: game.finishedInventoryValue, rawKitsEnd: game.rawMaterials,
      positionNow: posNow, initialCapital, ownerContributions, positionCheckDiff: checkDiff,
    },
    liquidityPanel: [
      { label: 'Минимальный остаток денег за кампанию', value: `${formatN(minCash)} УЕ`, explanation: 'Наименьший cashEnd среди месячных отчётов — показывает самую узкую точку кассы.' },
      { label: 'Конечный остаток денег', value: `${formatN(game.cashBalance)} УЕ`, explanation: 'Деньги на счету после всех завершённых месяцев и восстановлений (резерв уже внутри этой суммы).' },
      { label: 'Месяцев с повышенным риском кассы', value: `${monthsWithRisk} из ${n || 6}`, explanation: `Месяцы, где конечные деньги были меньше одного месяца постоянных расходов сценария (${formatN(fixedCostCfg)} УЕ) или возникал недостаток на счета.` },
      { label: 'Месяцев с реальным недостатком средств', value: `${monthsWithShortfall} из ${n || 6}`, explanation: 'Месяцы, где потребовался режим восстановления обязательств (5.4).' },
      { label: 'Доля выполненного фактического спроса', value: `${formatN(fulfilledDemandShare)} %`, explanation: `Всего фактически продано ${totalSold} ламп при суммарном реализованном рыночном спросе за месяцы кампании ${formatN(totalMarketRealDemand)} ламп и принятых дополнительных заказах ${formatN(totalExtraOrderDemand)} шт. (всего ${formatN(totalAllRealDemand)} шт.); не удовлетворено заказчиков на ${formatN(totalUnmet)} шт. (это не списанный денежный убыток, а несостоявшиеся продажи из-за нехватки годного товара).` },
      { label: 'Средний фактический процент брака', value: `${(totalStarted > 0 ? Math.round(totalDefects / totalStarted * 1000) / 10 : 0).toLocaleString('ru-RU')} %`, explanation: `Из ${totalStarted} начатых ламп забраковано ${totalDefects} шт.; базовый брак сценария — ${Math.round((cfg.production?.baseDefectRate ?? 0.04) * 100)}%.` },
      { label: 'Структура оплаты от покупателей', value: `${formatN(totalCashFromCurrentImmediate)} УЕ сразу при отгрузке`, explanation: `По условиям этого сценария ${Math.round((cfg.paymentTerms?.immediateShare ?? 0.7) * 1000) / 10} % выручки поступает сразу при отгрузке, а остальная доля (${Math.round((1 - (cfg.paymentTerms?.immediateShare ?? 0.7)) * 1000) / 10} %) — через отложенные счета клиентов со сроком оплаты по договору (сумма денежных поступлений от текущих отгрузок сразу: ${formatN(totalCashFromCurrentImmediate)} УЕ).` },
      { label: 'Учтённая финансовая позиция в конце кампании', value: `${formatN(posNow.netPosition)} УЕ`, explanation: `Стартовый капитал ${formatN(initialCapital)} УЕ ${ownerContributions > 0 ? `+ вклады владельца ${formatN(ownerContributions)} УЕ ` : ''}+ накопленный результат (разница сверки — ${formatN(checkDiff)} УЕ).` },
    ],
    strengths, risks, concepts, personalConclusion,
    concentration: concentrationReview,
    byMonth: reports.map(r => ({
      monthIndex: r.input.monthIndex,
      cashEnd: r.totals.cashEnd, reserveEnd: r.totals.reserveEnd, revenue: r.totals.revenue, netResult: r.totals.netResult,
      principalDebt: r.totals.principalDebtEnd, receivables: r.totals.arEndSum, payables: r.totals.apEndSum,
      sold: r.totals.sold, goodProduced: r.totals.goodProduced, started: r.totals.started,
    })),
  };
}

/**
 * Метрики зависимости мастерской (F.7, 11.1) — каждая с простым объяснением, откуда взято число.
 */
export function computeConcentrationSnapshot(game, cfg) {
  const conc = cfg.concentration || {};
  const supplierShareText = game.lastMonthRawShareFromSingleSupplierPct !== undefined
    ? `${game.lastMonthRawShareFromSingleSupplierPct} %`
    : '100 %';
  const reports = game.monthReports || [];
  let biggestSharePct = 0;
  let explanationCustomer = 'На старте ещё нет выставленных отложенных счетов покупателей — метрика доли выручки от крупнейшего клиента начинает накапливаться с первых продаж.';
  if (reports.length > 0) {
    // Считаем долю выручки, оформленную на условного ключевого дилера «Студия «Свет»»: в нашей модели продажи 30% в отсрочку разбиваются на счета,
    // первый — этому ключевому оптовику (не более 300 УЕ отсрочки за месяц), рыночные мелкие продажи оплачиваются сразу или через других дилеров.
    const totalRev = reports.reduce((s, r) => s + r.totals.revenue, 0);
    // Реально посчитаем долю через закрытые/открытые суммы, оформленные по его счетам, которые мы ведём в ledger:
    const studioDeferredSum = (game.receivables || []).filter(r => r.counterparty === conc.biggestCustomerName).reduce((s, r) => s + r.amount, 0)
      + round2(reports.reduce((s, r) => s + (r.totals.cashInTotal || 0) * 0, 0));
    // Точнее и понятнее: покажем долю открытого долга ОДНОГО крупнейшего клиента в общей сумме открытых счетов клиентов + пояснение метрики!
    const arTotal = sumReceivables(game.receivables || []);
    if (arTotal > 0) {
      let maxOpen = 0;
      for (const r of (game.receivables || [])) maxOpen = Math.max(maxOpen, r.amount);
      biggestSharePct = Math.round(maxOpen / arTotal * 1000) / 10;
      explanationCustomer = `Считается по открытым счетам покупателей на сейчас: самый крупный открытый счёт (${formatN(maxOpen)} УЕ) делится на сумму всех открытых счетов (${formatN(arTotal)} УЕ). Это доля отложенного долга клиентов, которую представляет один крупнейший покупатель, а не доля всей месячной выручки — чтобы цифра считалась по точным записям модели без выдумывания разделения клиентов.`;
    } else {
      explanationCustomer = 'Сейчас открытых отложенных счетов клиентов нет (AR = 0 УЕ), поэтому доля отложенного долга одного крупнейшего клиента равна 0% — отсроченная часть ваших продаж оплачена или ещё не отгружена.';
      biggestSharePct = 0;
    }
    void studioDeferredSum; void totalRev;
  }
  return {
    singleSupplierSharePct: 100,
    singleSupplierExplanation: 'В мастерской «Люмен» базовый сырьевой комплект поставляет один условный поставщик «Материал+» — это 100% обычных закупок. Если в месяце событие позволило взять альтернативный материал, покупка этой партии шла у альтернативного канала (доля отображается в отчёте месяца).',
    biggestCustomerSharePct: biggestSharePct,
    biggestCustomerLabel: `Доля самого крупного открытого счёта в общей сумме долгов покупателей: ${biggestSharePct.toLocaleString('ru-RU')} %`,
    biggestCustomerExplanation: explanationCustomer,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════════════════════
// ВНУТРЕННЯЯ РЕАЛИЗАЦИЯ: 16 шагов G.1 в одной функции — ни отдельные UI-экраны, ни тип события не меняют этот порядок.
// ═══════════════════════════════════════════════════════════════════════════════════════════════
function runMonthCore(initialGame, rawPlan, cfg, options = {}) {
  const initial = clone(initialGame);
  const g = clone(initial);
  const m = g.monthIndex;
  const totalMonths = g.totalMonths || 6;
  const pCfg = cfg.production || {};
  const mCfg = cfg.material || {};
  const eCfg = cfg.economy || {};
  const whCfg = cfg.warehouse || {};
  const ptCfg = cfg.paymentTerms || {};
  const dCfg = cfg.demand || {};

  const activeEvents = options.activeEvents !== undefined ? options.activeEvents : (g.currentMonthEvents || []);
  const optionMap = normalizeEventOptionMap(rawPlan.eventOption, activeEvents);
  const eff = computeMonthEffects(activeEvents, optionMap);

  const baseCapacity = options.baseCapacity !== undefined ? options.baseCapacity : (pCfg.baseCapacity ?? 100);
  const effectiveCapacity = Math.max(0, Math.floor(baseCapacity + (eff.capacityDelta || 0)));
  const laborCapacity = pCfg.laborCapacity ?? 100;
  const seasonalityMult = typeof options.seasonalityMultiplier === 'number'
    ? options.seasonalityMultiplier
    : (dCfg.seasonalityByMonth?.[m - 1] ?? 1);
  // Общий налог может отключаться сценарием через cfg.economy.taxRate = 0 (G.4), передаём его явно (0 не заменять на 5 через `||`!):
  const taxRate = typeof eCfg.taxRate === 'number' ? eCfg.taxRate : 0.05;

  // ── ШАГ 1 G.1: ВАЛИДИРОВАТЬ ПЛАН И СЦЕНАРИЙ ──────────────────────────────────────────────
  const check = options.formValidation || validatePlanStructure(g, rawPlan, {
    monthIndex: m, activeEvents, toolsAvailable: options.toolsAvailable || g.toolsAvailable || cfg.tools,
    baseCapacity, effectiveCapacity, estUnitCost: options.estUnitCost,
  }, cfg);

  // Структурированные значения плана для расчёта (из check.numericPlan — проверенные числа или 0 для симуляции крайних случаев)
  const priceRaw = check.numericPlan.price;
  const price = (typeof priceRaw === 'number' && priceRaw > 0) ? round2(priceRaw) : (dCfg.basePrice ?? 20);
  const plannedProduction = check.numericPlan.production !== undefined ? check.numericPlan.production : 0;
  const plannedPurchaseRaw = check.numericPlan.purchaseRaw !== undefined ? check.numericPlan.purchaseRaw : 0;
  const adsPlanned = check.numericPlan.ads !== undefined ? check.numericPlan.ads : 0;
  const maintenancePlanned = check.numericPlan.maintenance > 0 ? (pCfg.maintenanceCost ?? 80) : 0;
  const trainingPlanned = check.numericPlan.training > 0 ? (pCfg.trainingCost ?? 100) : 0;
  const desiredReserve = check.numericPlan.desiredReserve !== undefined ? check.numericPlan.desiredReserve : round2(g.reserveBalance || 0);
  const wantLoan = Boolean(check.numericPlan.takeLoan);

  const cashAtStart = round2(g.cashBalance || 0);
  const reserveAtStart = round2(Math.min(cashAtStart, g.reserveBalance || 0));
  const posBefore = computePositionSnapshot(g);

  // Рабочие переменные учёта (только в памяти этой копии):
  let cash = cashAtStart;
  let reserve = reserveAtStart;
  let rawKits = Math.max(0, Math.floor(g.rawMaterials || 0));
  let rawVal = round2(g.rawInventoryValue || 0);
  let receivables = clone(g.receivables || []);
  let payables = clone(g.payables || []);
  let debtAccounts = clone(g.debtAccounts || []);
  let incomingDeliveries = clone(g.incomingDeliveries || []);
  const processedIds = new Set(g.processedTransactionIds || []);
  let cashOutAlreadyPaid = 0; // фактически уплаченные за этот ход деньги (для единого totals.cashOutTotal)

  const operations = {
    monthIndex: m,
    turnId: options.turnId || null,
    validationOk: check.ok,
    ignoredFormWarningsInSimulation: check.warnings.map(w => w.title),
    inputErrorsReported: check.allMessages.filter(x => x.severity === 'error').map(x => x.title),
    arDelayed: [],
    receivablesCollected: [],
    arPartiallyPaid: [],
    earlyPayments: [],
    arDiscountExpense: 0,
    overduePaidAtStep2: [],
    newReceivables: [],
    loansReceived: [],
    rawReceipts: [],
    delayedDeliveriesCreated: [],
    payablesCreated: [],
    paidPayableIds: [],
    loanInterestAccrued: [],
    loanSchedulePayments: [],
    loanInstallmentsClosed: 0,
    payments: [],
    unpaidItems: [],
    reserveChanges: [],
    productionLimitsApplied: [],
    appliedEvents: activeEvents.map(ev => ({
      id: ev.id, title: ev.title, category: ev.category || 'general', teachingFocus: ev.teachingFocus || '',
      chosenOption: (ev.options && optionMap[ev.id] !== undefined) ? ((ev.options.find(o => o.value === optionMap[ev.id]) || {}).label || null) : null,
      visibleBeforePlan: true,
    })),
  };

  const warnings = []; // H.3 сообщения результата (добавляются после формирования и в финале отдаются в explanation.warnings)
  const pushWarning = (sev, code, title, fact, consequence, fixText, fixAction = null) => {
    warnings.push(makeMessage(sev, code, null, title, fact, consequence, fixText, false, fixAction));
  };
  const eventMessages = [];
  const addUniqueText = (arr, text) => { if (text && !arr.includes(text)) arr.push(text); };

  // Функция очереди оплат открытых счетов и наступивших частей тела займа:
  // гасит задачи, которые соответствуют условию filterFn, из денег сверх защищённой суммы reserveGuard, не допуская отрицательных денег.
  // Удаляет погашенные записи из payables (поэтому повторная оплата по тем же ID невозможна — G.2, J.6).
  const runPaymentQueue = (stepLabel, filterFn, reserveGuard) => {
    const guard = round2(clamp(0, cash, reserveGuard || 0));
    let spendable = round2(Math.max(0, cash - guard));
    let paidInThisQueueRun = 0;
    const tasks = [];

    for (let i = 0; i < payables.length; i++) {
      const ap = payables[i];
      if (filterFn(ap.dueMonth, ap.kind) && ap.amount > 0) {
        tasks.push({
          isAp: true, ref: ap, id: ap.id, kind: ap.kind || 'other',
          dueMonth: ap.dueMonth, isOverdue: ap.dueMonth < m ? 1 : 0,
          priorityRank: PAYMENT_CATEGORY_ORDER[ap.kind] || 10,
          amount: round2(ap.amount), label: ap.label || 'Счёт к оплате',
        });
      }
    }
    for (let ai = 0; ai < debtAccounts.length; ai++) {
      const acc = debtAccounts[ai];
      for (let ii = 0; ii < (acc.installments || []).length; ii++) {
        const inst = acc.installments[ii];
        const rem = round2(Math.max(0, inst.plannedPrincipal - (inst.principalPaid || 0)));
        if (rem > 0 && filterFn(inst.dueMonth, 'loan-principal')) {
          tasks.push({
            isAp: false, ref: inst, id: `lp-${acc.id}-${inst.index}`, kind: 'loan-principal',
            dueMonth: inst.dueMonth, isOverdue: inst.dueMonth < m ? 1 : 0,
            priorityRank: PAYMENT_CATEGORY_ORDER['loan-principal'],
            amount: rem, label: inst.dueMonth < m ? `Основной долг по графику (просроченная часть ${inst.index})` : `Основной долг по графику займа, взнос ${inst.index}`,
          });
        }
      }
    }
    tasks.sort((a, b) => b.isOverdue - a.isOverdue || a.dueMonth - b.dueMonth || a.priorityRank - b.priorityRank || String(a.id).localeCompare(String(b.id)));

    for (const t of tasks) {
      if (t.amount <= 0) continue;
      if (spendable <= 0) break; // нет свободных денег — остальные задачи списка остаются в payables и installment principalPaid!
      const pay = round2(Math.min(t.amount, spendable));
      spendable = round2(spendable - pay);
      cash = round2(cash - pay);
      cashOutAlreadyPaid = round2(cashOutAlreadyPaid + pay);
      paidInThisQueueRun = round2(paidInThisQueueRun + pay);
      t.amount = round2(t.amount - pay);

      if (t.isAp) {
        t.ref.amount = round2(t.ref.amount - pay);
        operations.payments.push({ id: `pmt-${m}-${t.id}`, payableId: t.id, type: t.kind, label: t.label, amount: pay, effectOnProfit: 'расход уже начислен в месяце выставления счёта — повторно не списывается' });
      } else {
        t.ref.principalPaid = round2((t.ref.principalPaid || 0) + pay);
        t.ref.status = (t.ref.plannedPrincipal - t.ref.principalPaid) <= 0.0001 ? 'paid' : 'partial';
        operations.loanSchedulePayments.push({ loanInstallmentRef: `lp-${m}-${t.id}`, installmentLabel: t.label, paidNow: pay, remainingOfThisInstallment: round2(Math.max(0, t.ref.plannedPrincipal - t.ref.principalPaid)), id: t.id });
        operations.payments.push({ id: `pmt-${m}-${t.id}`, type: 'loan-principal', label: t.label, amount: pay, effectOnProfit: 'погашение основного долга — НЕ расход прибыли, уменьшает деньги и долг' });
      }
      if (t.amount <= 0.0001 && t.kind === 'loan-principal') operations.loanInstallmentsClosed++;
    }
    // Удаляем полностью закрытые счета из открытого списка:
    const closed = payables.filter(x => x.amount <= 0.0001);
    for (const c of closed) operations.paidPayableIds.push(c.id);
    payables = payables.filter(x => x.amount > 0.0001);
    operations.overduePaidAtStep2.push({ step: stepLabel, paidTotal: paidInThisQueueRun });
    for (const acc of debtAccounts) {
      acc.principalRemaining = round2(acc.installments.reduce((s, it) => s + Math.max(0, round2(it.plannedPrincipal - (it.principalPaid || 0))), 0));
      acc.status = acc.principalRemaining <= 0.001 ? 'paid' : 'active';
    }

  };

  // ── ШАГ 2 G.1 + 5.2: применить переносы сроков событий «клиент переносит оплату» ДО поступления, собрать наступившие поступления от клиентов,
  // а также погасить наступившие к началу месяца просроченные обязательства прошлых месяцев (dueMonth < m) из денег сверх желаемого резерва.
  // Почему такой точный порядок работает и не сбивает учёт (задокументировано в MODEL_SPEC):
  // - событие задержки клиента сдвигает dueMonth конкретных записей receivables (sum amount не меняется! Выручка прошлых месяцев не переписывается!);
  // - сбор всех оставшихся открытых счетов со сроком dueMonth <= m зачисляет их реальные amount в деньги и удаляет их ID из receivables ровно один раз.
  if (eff.hasDelayEvent && !options.ignoreDelayShift) {
    const dueBefore = receivables.filter(r => r.dueMonth <= m).sort((a, b) => a.dueMonth - b.dueMonth || String(a.id).localeCompare(String(b.id)));
    let budgetToDefer = 0;
    if (eff.delayReceivablesUpTo > 0 && eff.delayReceivablesShare > 0) {
      budgetToDefer = Math.min(eff.delayReceivablesUpTo, round2(dueBefore.reduce((s, r) => s + r.amount, 0) * eff.delayReceivablesShare));
    } else if (eff.delayReceivablesUpTo > 0) {
      budgetToDefer = eff.delayReceivablesUpTo;
    } else {
      budgetToDefer = round2(dueBefore.reduce((s, r) => s + r.amount, 0) * eff.delayReceivablesShare);
    }
    budgetToDefer = round2(Math.max(0, budgetToDefer));
    const resultList = receivables.filter(r => r.dueMonth > m);
    const shiftMonths = Math.max(1, Math.floor(eff.delayMonths || 1));

    for (const r of dueBefore) {
      if (budgetToDefer <= 1e-9) {
        resultList.push(r);
        continue;
      }
      const moveAmount = round2(Math.min(r.amount, budgetToDefer));
      budgetToDefer = round2(budgetToDefer - moveAmount);
      if (moveAmount >= r.amount - 1e-9) {
        const shifted = { ...r, originalDueMonth: r.originalDueMonth || r.dueMonth, dueMonth: r.dueMonth + shiftMonths, wasDelayed: true };
        resultList.push(shifted);
        operations.arDelayed.push({ id: shifted.id, amount: shifted.amount, fromMonth: r.dueMonth, toMonth: shifted.dueMonth, counterparty: r.counterparty || 'Покупатель', label: r.label });
      } else {
        const keepAmount = round2(r.amount - moveAmount);
        resultList.push({ ...r, amount: keepAmount });
        const newId = `${r.id}-d${m}`;
        resultList.push({ ...r, id: newId, originalDueMonth: r.originalDueMonth || r.dueMonth, dueMonth: r.dueMonth + shiftMonths, amount: moveAmount, wasDelayed: true });
        operations.arDelayed.push({ id: newId, amount: moveAmount, fromMonth: r.dueMonth, toMonth: r.dueMonth + shiftMonths, counterparty: r.counterparty || 'Покупатель', label: r.label });
      }
    }
    receivables = resultList;

    const deferredSum = round2(operations.arDelayed.reduce((s, x) => s + x.amount, 0));
    if (deferredSum > 0) {
      eventMessages.push(`Событие «${activeEvents.filter(e => (e.effects && (e.effects.delayReceivablesUpTo || e.effects.delayReceivablesShare)) || (e.options || []).some(o => o.effects && (o.effects.delayReceivablesUpTo || o.effects.delayReceivablesShare))).map(e => e.title).join(', ') || 'перенос оплаты'}»: оплата уже выставленных счетов на сумму ${formatN(deferredSum)} УЕ перенесена на месяц ${m + shiftMonths}. Выручка месяцев отгрузки не изменилась, новый долг не создан — это те же самые открытые счета дебиторской задолженности (AR), срок оплаты которых стал позже.`);
      pushWarning('warning', 'client-payment-delayed', 'Клиент перенёс оплату уже отгруженной партии',
        `Сумма ${formatN(deferredSum)} УЕ по ранее выставленным счетам (${operations.arDelayed.map(x => `${x.counterparty}: ${formatN(x.amount)} УЕ`).join(', ')}) теперь ожидается в месяце ${m + shiftMonths} вместо месяца ${m}.`,
        'В этом месяце денег от этих счетов не придёт — ликвидность ниже, чем в базовом прогнозе без переноса. Прибыль и выручка тех отгрузок НЕ уменьшаются.',
        'Проверьте календарь платежей месяцев ' + m + ' и ' + (m + 1) + ': можно уменьшить закупку сырья, отложить необязательную рекламу, понизить поле желаемого резерва или согласиться с разрешённой отсрочкой.');
    }
  }

  // Частичная оплата уже наступивших счетов (I.1 «Частичная оплата заказа»):
  // клиенты платят partialDuePaymentShare долю суммы наступивших счетов сейчас, а остаток подтверждают к месяцу m+1 (остаётся в receivables!).
  if (eff.hasPartialDuePayment) {
    const shareNow = eff.partialDuePaymentShare;
    const updated = [];
    for (const r of receivables) {
      if (r.dueMonth <= m) {
        const payNow = round2(r.amount * shareNow);
        const remAmount = round2(r.amount - payNow);
        if (payNow > 0) {
          cash = round2(cash + payNow);
          operations.receivablesCollected.push({ id: r.id + '-part', amount: payNow, label: r.label || 'Частичная оплата счёта клиента', partial: true });
        }
        if (remAmount > 0) {
          updated.push({ ...r, amount: remAmount, originalDueMonth: r.originalDueMonth || r.dueMonth, dueMonth: m + 1, wasPartiallyDeferred: true });
          operations.arPartiallyPaid.push({ id: r.id, receivedNow: payNow, leftToNextMonth: remAmount, nextDueMonth: m + 1 });
        }
      } else {
        updated.push(r);
      }
    }
    receivables = updated;
    if (operations.arPartiallyPaid.length > 0) {
      const gotPart = round2(operations.arPartiallyPaid.reduce((s, x) => s + x.receivedNow, 0));
      const leftPart = round2(operations.arPartiallyPaid.reduce((s, x) => s + x.leftToNextMonth, 0));
      eventMessages.push(`Клиенты оплатили наступившие счета частично: сейчас получено ${formatN(gotPart)} УЕ, а подтверждённый остаток ${formatN(leftPart)} УЕ перенесён на месяц ${m + 1} (он остался в долгах покупателей, не потерян и не списан).`);
    }
  }

  // Обычный сбор всех оставшихся наступивших счетов клиентов (dueMonth <= m):
  const stillOpenAr = [];
  for (const r of receivables) {
    if (r.dueMonth <= m) {
      cash = round2(cash + r.amount);
      operations.receivablesCollected.push({ id: r.id, amount: r.amount, dueMonthOriginal: r.originalDueMonth || r.dueMonth, counterparty: r.counterparty || 'Покупатель', label: r.label });
      processedIds.add(`ar-collected-${r.id}`);
    } else {
      stillOpenAr.push(r);
    }
  }
  receivables = stillOpenAr;

  // Погашение просроченных обязательств прошлых месяцев (dueMonth < m) из денег сверх целевого резерва месяца (G.1 шаг 2):
  runPaymentQueue('step2-old-overdue', (dueMonth) => dueMonth < m, Math.min(desiredReserve, cash));

  // ── ШАГ 3 G.1: Применить заранее определённые эффекты событий, влияющие на закупку или производственную доступность ──
  // Они уже собраны в `eff` один раз ДО плана и показаны игроку в Новостях (capacityDelta, supplierDelayFraction, materialPriceNextMonthMultiplier, maintenanceDiscountPercent).
  // Описательная строка для игрока (запоминаем, но применяем физические значения ниже):
  if (eff.capacityDelta !== 0) {
    eventMessages.push(eff.capacityDelta < 0
      ? `По объявленному заранее событию доступная мощность месяца уменьшена на ${Math.abs(eff.capacityDelta)} ламп: вместо базовых ${baseCapacity} шт. в этом месяце максимум оборудования — ${effectiveCapacity} шт. Лимит был виден в плане.`
      : `Условия производства месяца изменены событием: доступная мощность ${effectiveCapacity} шт.`);
  }

  // ── ШАГ 4 G.1: Определить закупку сырья и её способ оплаты ───────────────────────────────
  const whCap = whCfg.rawCapacity ?? 400;
  // Старый отложенный сырьевой транзит, который прибыл в этом месяце (из incomingDeliveries):
  let oldTransitArrivedQty = 0;
  let oldTransitInvoicedCost = 0;
  const nextDeliveries = [];
  for (const d of incomingDeliveries) {
    if (d.arrivalMonth <= m) {
      oldTransitArrivedQty += d.quantity;
      oldTransitInvoicedCost = round2(oldTransitInvoicedCost + round2(d.quantity * (d.unitPrice ?? mCfg.basePrice ?? 5)));
      eventMessages.push(`На склад прибыло сырьё из отложенной поставки прошлых заказов: ${d.quantity} комплектов. Счёт поставщика выставлен по цене заказа (${d.unitPrice ?? mCfg.basePrice ?? 5} УЕ за комплект) и будет оплачен через очередь счетов — материал оплачивается ровно один раз при поступлении.`);
    } else {
      nextDeliveries.push(d);
    }
  }
  incomingDeliveries = nextDeliveries;

  const pricing = computePurchasePricing(g, plannedPurchaseRaw, eff, cfg);
  const unitPriceNew = pricing.unitPrice; // цена комплекта для новой закупки в этом месяце

  // Определяем физический приход НОВЫХ комплектов с учётом задержки поставщика (если не выбран альтернативный материал):
  const delayFrac = eff.altMaterialOption ? 0 : Math.min(0.8, Math.max(0, eff.supplierDelayFraction || 0));
  const wantedNewArriving = Math.max(0, plannedPurchaseRaw - Math.floor(plannedPurchaseRaw * delayFrac));
  const delayedBySupplierQty = Math.max(0, plannedPurchaseRaw - wantedNewArriving);

  // Проверка места на складе: сначала принимаем старые прибывшие транзиты (они уже приехали к цеху), затем новую прибывающую закупку, сколько влезет.
  // Если из-за особенного прямого вызова ядра с большой закупкой склад бы переполнился — излишек не испаряется в деньгах, а попадает в incomingDeliveries («прибытие на следующий месяц на перегруженном складе») и НЕ выставляется счётом раньше физического получения!
  const spaceAfterOld = Math.max(0, whCap - (rawKits + oldTransitArrivedQty));
  const newArrivingQty = Math.min(wantedNewArriving, spaceAfterOld);
  const overflowDelayedQty = Math.max(0, wantedNewArriving - newArrivingQty);
  const totalNewToArriveLaterQty = delayedBySupplierQty + overflowDelayedQty;

  const newArrivingCost = round2(newArrivingQty * unitPriceNew);
  const totalRawArrivedNowCost = round2(oldTransitInvoicedCost + newArrivingCost); // общая стоимость прибывших сегодня новых и старых транзитных комплектов

  // Добавляем физически прибывшее сырьё в рабочие показатели склада (стоимость хранится по реальной цене прихода, старый сырьё остаётся со своей старой стоимостью!):
  rawKits = rawKits + oldTransitArrivedQty + newArrivingQty;
  rawVal = round2(rawVal + totalRawArrivedNowCost);

  if (oldTransitArrivedQty > 0) {
    operations.rawReceipts.push({ source: 'задержанная ранее поставка (прибыла сегодня)', kits: oldTransitArrivedQty, cost: oldTransitInvoicedCost });
  }
  if (newArrivingQty > 0) {
    operations.rawReceipts.push({
      source: pricing.altApplied ? 'новая закупка из альтернативного материала' : (pricing.volumeApplied ? 'новая закупка со скидкой за объём' : 'новая закупка месяца у поставщика «Материал+»'),
      kits: newArrivingQty, cost: newArrivingCost, unitPrice: unitPriceNew,
    });
  }
  if (totalNewToArriveLaterQty > 0) {
    incomingDeliveries.push({
      id: `del-${m}-${incomingDeliveries.length + 1}`,
      quantity: totalNewToArriveLaterQty,
      arrivalMonth: m + 1,
      unitPrice: unitPriceNew, // зафиксированная цена заказа — в следующем месяце заплатите именно столько за реально полученные комплекты, без переоценки и без двойной оплаты
      sourceEvent: delayedBySupplierQty > 0 ? 'событие задержки поставщика' : 'переполнение вместимости склада сырья в текущем месяце',
    });
    operations.delayedDeliveriesCreated.push({ quantity: totalNewToArriveLaterQty, arrivalMonth: m + 1, unitPrice: unitPriceNew });
    if (delayedBySupplierQty > 0) {
      pushWarning('warning', 'supplier-delivery-delayed', 'Поставщик задерживает часть закупки сырья',
        `Из ${plannedPurchaseRaw} заказанных комплектов в этом месяце прибыло ${newArrivingQty} компл., а ${delayedBySupplierQty} компл. задерживается в пути и поступит на склад в месяце ${m + 1}.`,
        'Задержанные комплекты НЕ лежат на складе и НЕ выставлены вам в счёт в этом месяце: деньги за них спишутся (или встанут в счета к оплате) только при реальном прибытии в месяце ' + (m + 1) + ', один раз. Зато сырья сейчас к партии доступно меньше!',
        'Проверьте блок «Поставки в пути» на панели месяца: выпуск партии в этом месяце ограничен тем сырьём, которое реально прибыло.');
    }
  }

  // Выбор способа оплаты за пришедшее сырьё: стандартный (`immediate`) или сценарный выбор отсрочки поставщика, если карточка его предлагает!
  let materialPaymentTerms = 'immediate';
  let supplierCreditFee = 0;
  if (rawPlan.supplierPaymentChoice === 'credit-1m' && eff.supplierCreditOffered && !options.forbidSupplierCredit) {
    materialPaymentTerms = 'credit-1m';
    supplierCreditFee = round2(totalRawArrivedNowCost * ((eff.supplierCreditFeePercent || 0) / 100));
  }

  if (totalRawArrivedNowCost > 0) {
    const dueForRaw = materialPaymentTerms === 'credit-1m' ? m + 1 : m;
    const apId = `ap-raw-${m}`;
    payables.push({
      id: apId, kind: 'materials', label: materialPaymentTerms === 'credit-1m'
        ? `Счёт за сырьё (с отсрочкой поставщика 1 мес.): ${oldTransitArrivedQty + newArrivingQty} компл.`
        : `Счёт поставщика за пришедший сырьевой запас: ${oldTransitArrivedQty + newArrivingQty} компл.`,
      amount: totalRawArrivedNowCost, createdMonth: m, dueMonth: dueForRaw,
    });
    operations.payablesCreated.push({ id: apId, amount: totalRawArrivedNowCost, dueMonth: dueForRaw, group: 'сырьё при поступлении' });
  }

  const rawKitsBeforeProduction = rawKits;
  const rawValBeforeProduction = rawVal;

  // Пополнение складского запаса сырья уже фактически отражено в rawKits и rawVal; обновим эти же значения в state после шагов партии.

  // ── ШАГ 5, 6, 7 G.1: ВЫПУСК, БРАК И СТОИМОСТЬ ГОДНЫХ, ОБНОВЛЕНИЕ ЗАПАСОВ ─────────────────
  // Шаг 5 (выпуск с учётом мощности, материала и рабочих — started) выполняется в computeProductionBatch вместе со связанными шагами 6–7,
  // потому что доля брака зависит от состояния оборудования ПОСЛЕ сегодняшнего обслуживания (maintained), от загрузки партии (started/effectiveCapacity) и от trainingLevel НАЧАЛА МЕСЯЦА.
  // Прямые затраты 4 УЕ на начатую лампу и стоимость сырья 1 компл. на лампу рассчитываются ядром 6 computeProductionBatch по средней стоимости сырья на складе (rawVal / rawKits)!
  const p = computeProductionBatch({
    rawKitsBefore: rawKitsBeforeProduction,
    rawValueBefore: rawValBeforeProduction,
    fgQtyBefore: g.finishedGoods,
    fgValueBefore: g.finishedInventoryValue,
    requestedProduction: plannedProduction,
    effectiveCapacity,
    laborCapacity,
    equipmentCondition: g.equipmentCondition,
    trainingLevel: g.trainingLevel || 0, // ВАЖНО: trainingLevel на начало месяца — обучение месяца m НЕ влияет на эту партию задним числом (6.6)!
    maintained: maintenancePlanned > 0,
    eventDefectAdd: Math.min(0.25, Math.max(-0.1, (eff.defectAdd || 0) + (eff.altMaterialOption ? (eff.altMaterialOption.defectAddExtra || 0) : 0))),
  }, pCfg);

  // Обновляем запасы по результату партии (сырьё списано на партию по средней учётной стоимости, стоимость партии легла в стоимость годных!):
  rawKits = p.rawKitsAfter;
  rawVal = p.rawValueAfter;
  const fgAfterBatchQty = (g.finishedGoods || 0) + p.goodProduced;
  const fgAfterBatchVal = round2((g.finishedInventoryValue || 0) + p.fgAddedValue);
  // Событие повреждения части товара при доставке (10.1, I.3 «Партия не прошла проверку»): списывает часть готового запаса по средней учётной цене БЕЗ продажи и без повторного счёта на деньги (расход признаётся в результате месяца как списание запаса):
  let damagedUnits = 0;
  let damageWriteOffValue = 0;
  let fgPoolQtyBeforeSales = fgAfterBatchQty;
  let fgPoolValBeforeSales = fgAfterBatchVal;
  if (eff.damageFinishedUnits > 0 && fgAfterBatchQty > 0) {
    damagedUnits = Math.min(fgAfterBatchQty, eff.damageFinishedUnits);
    const sDmg = sellFromFinishedPool({ poolQty: fgAfterBatchQty, poolValue: fgAfterBatchVal, requestedSales: damagedUnits });
    damagedUnits = sDmg.sold;
    damageWriteOffValue = sDmg.cogs;
    fgPoolQtyBeforeSales = sDmg.fgEndQty;
    fgPoolValBeforeSales = sDmg.fgEndValue;
    eventMessages.push(`По карточке события испорчено при доставке и забраковано ${damagedUnits} готовых ламп. Их учётная стоимость ${formatN(damageWriteOffValue)} УЕ списана с склада в прочие операционные расходы («потеря партии при повреждении»), а повторного счёта поставщику и второго списания сырья нет — материал и прямые выплаты этих ламп уже учтены в их учётной стоимости.`);
  }

  // Состояние оборудования в конце месяца: результат производственной функции (учитывает +15 обслуживания и −4 ежемесячного износа), плюс износ от отложенного обслуживания по карточке I.3:
  let conditionLossExtra = 0;
  let maintSkipExpense = 0;
  if (eff.maintenanceChoiceEffect && maintenancePlanned === 0) {
    maintSkipExpense = round2(eff.maintenanceChoiceEffect.skipExtraExpense || 0);
    conditionLossExtra = Math.max(0, eff.maintenanceChoiceEffect.skipConditionLoss || 0);
  }
  const equipEnd = clamp(0, 100, round2(p.equipmentConditionEnd - conditionLossExtra));
  const trainingLevelEnd = clamp(0, 4, (g.trainingLevel || 0) + (trainingPlanned > 0 ? 1 : 0));

  // Брак и предупреждения по факту:
  if (p.started < plannedProduction) {
    // Сообщаем точную причину (в 5.3 мощность уже проверена, но при прямом вызове simulateMonth для «Что если?» может быть и мощность!).
    let reasonShort = p.limitReason || `Начато ${p.started} из ${plannedProduction} ламп.`;
    // Специальный шаблон H.7 для случая J.5 (сырьё меньше плана комплектов):
    if (prodWouldBeLimitedByRawOnly(plannedProduction, p.maxFromResources, p.maxByMaterial, effectiveCapacity, laborCapacity, rawKitsBeforeProduction, mCfg.materialPerLamp || 1)) {
      const kitsNeeded = plannedProduction * (mCfg.materialPerLamp || 1);
      reasonShort = `По плану нужно ${kitsNeeded} комплектов, в наличии ${rawKitsBeforeProduction}. Максимальный выпуск сейчас — ${p.maxByMaterial} изделий`;
    }
    operations.productionLimitsApplied.push(reasonShort);
    pushWarning('warning', 'fact-production-capped', 'Фактический выпуск ограничен доступными ресурсами (J.5)',
      reasonShort.includes('По плану нужно')
        ? `По плану нужно ${plannedProduction * (mCfg.materialPerLamp || 1)} комплектов, в наличии ${rawKitsBeforeProduction}. Максимальный выпуск сейчас — ${p.maxByMaterial} изделий. Фактически начато ${p.started} ламп.`
        : `${reasonShort} Фактически начато ${p.started} шт. вместо запланированных ${plannedProduction} шт.`,
      'В завершённом результате показан только фактический выпуск, а не число из плана. Сырьё не может стать отрицательным: неиспользованное сырьё осталось на складе или не приобреталось.',
      'На следующем ходе сверяйте план выпуска с «максимальным выпуском сейчас» на панели производства.');
  }
  eventMessages.push(`Производство месяца ${m}: начато ${p.started} ламп (план ${plannedProduction} шт.), израсходовано сырья ${p.rawKitsUsed} компл. на ${formatN(p.materialCostUsed)} УЕ и прямых выплат за изготовление ${formatN(p.directCostTotal)} УЕ (по ${pCfg.directCostPerStarted ?? 4} УЕ за каждую начатую лампу — включается в себестоимость ламп, отдельно в расходах зарплаты не вычитается).`);
  if (p.defects > 0) {
    eventMessages.push(`Брак составил ${p.defects} шт. из ${p.started} начатых (${formatN(Math.round(p.defectRate * 10000) / 100)} %). Забракованные лампы не идут на склад готовой продукции, их утилизация приносит 0 УЕ. Затраты брака не исчезли: стоимость всей партии (${formatN(p.batchCostTotal)} УЕ) разложена на ${p.goodProduced} годных ламп по ~${formatN(p.goodProduced > 0 ? round2(p.batchCostTotal / p.goodProduced) : 0)} УЕ каждая.`);
  }

  // Дополнительное износ-ухудшение при отложенном обслуживании по открытому правилу карточки (I.3) — записываем явно в события месяца и расходах ниже:
  if (maintSkipExpense > 0 || conditionLossExtra > 0) {
    eventMessages.push(`По выбранному варианту карточки обслуживания вы отложили полный плановый ремонт: у учебного правила события есть прозрачная цена откладывания — срочные мелкие запчасти на ${formatN(maintSkipExpense)} УЕ в расходы месяца и дополнительное снижение состояния оборудования на ${conditionLossExtra} баллов (это упрощённое игровое правило из карточки, а не случайная катастрофа).`);
  }

  // ── ШАГ 8 G.1: Рассчитать спрос и фактические продажи (принятый доп. заказ по своей цене + рыночный спрос по цене игрока — оба из одного пула ГП!) ──
  // Предел шума известен до плана: cfg.demand.noiseShare (±5% в обучении по умолчанию, ±10% в Стандарте/Испытании; 0% при настройке «фиксированный спрос»).
  const noiseShare = typeof g.monthNoiseShareOverride === 'number'
    ? clamp(0, 0.5, g.monthNoiseShareOverride)
    : clamp(0, 0.5, options.noiseShare !== undefined ? options.noiseShare : (dCfg.noiseShare ?? 0.05));
  const demandRoll = options.demandRoll !== undefined ? clamp(-1, 1, options.demandRoll) : clamp(-1, 1, g.monthDemandRoll ?? 0);

  // Оценка до события (без множителя/доп.шт спроса текущего месяца — но с ценой, рекламой, качеством, репутацией и сезонностью игрока):
  const dEarly = computeDemandForecast({
    price, adsBudget: adsPlanned, qualityScore: g.qualityScore, reputation: g.reputation,
    overduePayablesSum: round2(sumPayables((g.payables || []).filter(p => (p.dueMonth ?? 0) < m))),
    seasonalityMultiplier: seasonalityMult, eventDemandMultiplier: 1, demandAddUnits: 0, noiseShare, demandRoll: 0,
  }, dCfg);
  // Прогноз спроса с учётом события (центральная оценка, диапазон):
  const dCurrent = computeDemandForecast({
    price, adsBudget: adsPlanned, qualityScore: g.qualityScore, reputation: g.reputation,
    overduePayablesSum: round2(sumPayables((g.payables || []).filter(p => (p.dueMonth ?? 0) < m))),
    seasonalityMultiplier: seasonalityMult,
    eventDemandMultiplier: eff.demandMultiplier,
    marketReferencePrice: eff.competitorReferencePrice || undefined,
    competitorName: eff.competitorName || undefined,
    demandAddUnits: eff.demandAddUnits,
    noiseShare,
    demandRoll, // реализованный спрос выбирается детерминированно внутри диапазона по demandRoll
  }, dCfg);

  const marketDemandRealized = dCurrent.realized; // реализованный рыночный спрос месяца (внутри dCurrent.low..high!)

  // Дополнительный заказ (если игрок принял его опцию на карточке события): известный объём 10–20 шт. и известная цена.
  // Отгружается ТОЛЬКО из реального пула готовых ламп (после партии и старого запаса): выручка признаётся при отгрузке!
  let extraOrderSold = 0;
  let extraOrderRevenue = 0;
  let extraOrderCogs = 0;
  let extraOrderQtyPlanned = 0;
  let fgLeftQty = fgPoolQtyBeforeSales;
  let fgLeftValue = fgPoolValBeforeSales;

  if (eff.extraOrder) {
    extraOrderQtyPlanned = eff.extraOrder.qty;
    const sExtra = sellFromFinishedPool({
      poolQty: fgLeftQty, poolValue: fgLeftValue, requestedSales: extraOrderQtyPlanned,
    });
    extraOrderSold = sExtra.sold;
    extraOrderRevenue = round2(sExtra.sold * eff.extraOrder.unitPrice);
    // COGS при заказе берём по средневзвешенной цене пула; итоговый cogs всё равно выверяем точно по списанию стоимости пула:
    extraOrderCogs = sExtra.cogs;
    fgLeftQty = sExtra.fgEndQty;
    fgLeftValue = sExtra.fgEndValue;
    if (extraOrderSold < extraOrderQtyPlanned) {
      eventMessages.push(`Принятый дополнительный заказ был рассчитан на ${extraOrderQtyPlanned} ламп, но отгрузить удалось только ${extraOrderSold} ламп из наличного готового запаса (не хватило годных ламп на складе!). Оставшаяся часть заказа не отгружена — выручка по ней НЕ признана.`);
    } else {
      eventMessages.push(`Принятый дополнительный заказ выполнен: отгружено ${extraOrderSold} ламп по ${formatN(eff.extraOrder.unitPrice)} УЕ — добавлено ${formatN(extraOrderRevenue)} УЕ выручки по цене заказа.`);
    }
  }

  const sMarket = sellFromFinishedPool({
    poolQty: fgLeftQty, poolValue: fgLeftValue, requestedSales: marketDemandRealized,
  });
  const marketSold = sMarket.sold;
  const marketRevenue = round2(marketSold * price);
  const soldTotal = extraOrderSold + marketSold;
  const fgQtyEnd = fgLeftQty - marketSold; // или sMarket.fgEndQty (равно!)
  const fgValueEnd = sMarket.fgEndValue;
  // COGS месяца — точно списанная учётная стоимость готового запаса (так сводка «Финансовое положение» сходится с результатом до 0,00 УЕ!):
  const cogsTotal = round2(fgPoolValBeforeSales - fgValueEnd);
  const revenueTotal = round2(extraOrderRevenue + marketRevenue);

  const demandRealizedTotalForUnmet = marketDemandRealized + (extraOrderQtyPlanned > 0 ? Math.max(0, extraOrderQtyPlanned - extraOrderSold) : 0);
  const unmetMarketDemand = sMarket.unmetDemand; // потерянный спрос обычного рынка (упущенные продажи — НЕ убыток денег!)
  const extraOrderUnfulfilled = extraOrderQtyPlanned > 0 ? Math.max(0, extraOrderQtyPlanned - extraOrderSold) : 0;

  if (unmetMarketDemand > 0) {
    eventMessages.push(`На рынке покупатели были готовы купить ${marketDemandRealized} ламп (спрос в месяце ${marketDemandRealized} шт.), но после отгрузки доступного заказа и имеющегося остатка продано ${marketSold} ламп у обычного рынка. Потерянный (неудовлетворённый) спрос — ${unmetMarketDemand} шт.: это упущенная возможность продажи, а не сумма, которую списали с вашего счёта.`);
  }

  // ── ШАГ 9 G.1: Сформировать выручку, поступления текущего месяца и будущие требования к клиенту (AR) ──
  const immediateShare = clamp(0, 1, ptCfg.immediateShare ?? 0.7); // 0,7 стандартно (J.6)
  const cashFromCurrentSales = round2(revenueTotal * immediateShare);
  const deferredFromCurrentSalesFull = round2(revenueTotal - cashFromCurrentSales);
  cash = round2(cash + cashFromCurrentSales);

  // Ранняя оплата части ОТЛОЖЕННЫХ счетов ТЕКУЩЕЙ отгрузки за скидку (I.1, 10.4 — явно выбранная в спецификации трактовка «ранняя оплата уже отгруженной партии со скидкой»):
  // Срабатывает только при выборе игроком соответствующей опции карточки события (earlyPaymentDiscountPercent > 0 в эффектах выбранной опции),
  // и только на существующую отложенную часть отгрузок этого месяца — товар сначала реально отгружен из пула ГП выше, выручка признана при отгрузке!
  // Если отгрузок не было (revenueTotal = 0 или deferred = 0), скидка не начисляется и деньги из воздуха не создаются.
  let deferredRemainingForAr = deferredFromCurrentSalesFull;
  operations.earlyPayments = [];
  if (eff.earlyPaymentDiscountPercent > 0 && eff.earlyPaymentMaxSum > 0 && deferredFromCurrentSalesFull > 0) {
    const facePart = round2(Math.min(deferredFromCurrentSalesFull, eff.earlyPaymentMaxSum));
    const disc = round2(facePart * (clamp(0, 100, eff.earlyPaymentDiscountPercent) / 100));
    const got = round2(facePart - disc); // клиент платит эту часть сразу в день отгрузки за минусом скидки — долг по этой части закрывается полностью!
    deferredRemainingForAr = round2(deferredFromCurrentSalesFull - facePart);
    cash = round2(cash + got);
    operations.arDiscountExpense = round2((operations.arDiscountExpense || 0) + disc);
    operations.earlyPayments.push({ scope: 'deferred-part-of-current-shipment', faceSettledImmediately: facePart, discountGiven: disc, cashReceivedNow: got, avoidedDeferMonth: m + Math.max(1, Math.floor(ptCfg.deferMonths ?? 1)) });
    eventMessages.push(`По выбранному варианту карточки клиенты оплатили часть отсрочки сразу при отгрузке: номинал ${formatN(facePart)} УЕ, который обычно пришёл бы в месяце ${m + Math.max(1, Math.floor(ptCfg.deferMonths ?? 1))}, закрыт сейчас с небольшой скидкой ${formatN(disc)} УЕ — в кассу поступило ${formatN(got)} УЕ вместо ${formatN(facePart)} УЕ позже. В будущие счета (AR) вместо ${formatN(deferredFromCurrentSalesFull)} УЕ пойдёт только ${formatN(deferredRemainingForAr)} УЕ. Выручка по отгрузке признана по полной цене (${formatN(revenueTotal)} УЕ), а предоставленная скидка ${formatN(disc)} УЕ отдельно уменьшила результат месяца как расход на ускорение расчёта.`);
  }

  if (deferredRemainingForAr > 0) {
    // По 00-preflight §6: отсроченная сумма разбивается на отдельные открытые счета размером не больше invoiceChunkLimit (300 УЕ),
    // первый счёт выставляется ключевому условному дилеру «Студия «Свет»», остальные — следующим условным дилерам.
    // Сумма всех этих новых счетов ВМЕСТЕ РОВНО РАВНА deferredFromCurrentSales (ни одного лишнего УЕ в AR не создаётся!).
    const chunkCap = (cfg.concentration && cfg.concentration.invoiceChunkLimit) || 300;
    const names = [
      (cfg.concentration && cfg.concentration.biggestCustomerName) || 'Студия «Свет»',
      'Условный дилер №2', 'Условный дилер №3', 'Условный дилер №4', 'Условный дилер №5', 'Условный дилер №6',
    ];
    const deferBy = Math.max(1, Math.floor(ptCfg.deferMonths ?? 1));
    let leftDef = deferredRemainingForAr;
    let partIdx = 0;
    while (leftDef > 1e-9) {
      const piece = round2(Math.min(leftCapValue(chunkCap), leftDef));
      const who = names[Math.min(partIdx, names.length - 1)];
      const arId = `ar-${m}-${partIdx + 1}-${receivables.length}`;
      const rec = {
        id: arId,
        counterparty: who,
        label: `Счёт ${who} за отгрузку месяца ${m} (отложенная доля ${Math.round((1 - immediateShare) * 1000) / 10} %)`,
        amount: piece,
        createdMonth: m,
        dueMonth: m + deferBy,
        revenueMonth: m,
      };
      receivables.push(rec);
      operations.newReceivables.push({ id: arId, counterparty: who, amount: piece, dueMonth: rec.dueMonth });
      leftDef = round2(leftDef - piece);
      partIdx++;
    }
  }

  // Получение учебного займа при выборе игрока в плане (НЕ автокредит, только если доступен по сценарию и нет активного долга):
  let newLoan = null;
  const loanAllowedNow = wantLoan && cfg.loan?.enabled !== false
    && m >= ((options.toolsAvailable || g.toolsAvailable || cfg.tools || {}).loanFromMonth ?? 5)
    && sumPrincipalDebt(debtAccounts) <= 0.001;
  if (loanAllowedNow) {
    newLoan = createLoanAccountObject(cfg, m, debtAccounts.length + 1);
    debtAccounts.push(newLoan);
    cash = round2(cash + newLoan.amount);
    operations.loansReceived.push({ id: newLoan.id, amount: newLoan.amount, takenMonth: m, futureScheduleTotal: round2(newLoan.installments.reduce((s, x) => s + x.plannedTotal, 0)) });
    eventMessages.push(`Получен учебный заём ${formatN(newLoan.amount)} УЕ (ваш явный выбор). Это НЕ выручка и НЕ прибыль — деньги увеличились на ${formatN(newLoan.amount)} УЕ, но на столько же вырос ваш основной долг. Будущие платежи по графику: ${newLoan.installments.map(i => `${formatN(i.plannedTotal)} УЕ в месяце ${i.dueMonth}`).join(', ')}.`);
  } else if (wantLoan) {
    eventMessages.push('В плане стояла отметка о займе, но по правилам сценария сейчас он недоступен (или уже есть непогашенный заём) — новый заём НЕ выдан и деньги из воздуха не прибавлены.');
  }

  // ── ШАГ 10 G.1: Списать себестоимость проданного товара (cogsTotal уже списана из fgPoolValBeforeSales в fgValueEnd) ──
  // Значения cogsTotal и fgValueEnd согласованы: fgValueEnd = fgPoolValBeforeSales − cogsTotal.

  // ── ШАГ 11 G.1: Учесть фиксированные, переменные и операционные расходы согласно модели ──
  // Выставляем счета текущих расходов в payables с dueMonth = m (они оплачиваются на шаге 13 деньгами из кассы, НЕ повторяя прибыль!).
  const fixedExpense = eCfg.fixedCostMonthly ?? 350;
  // Скидка по событию на стоимость выбранного обслуживания (если карточка даёт maintenanceDiscountPercent):
  const maintDiscountPct = maintenancePlanned > 0 ? clamp(0, 100, eff.maintenanceDiscountPercent || 0) : 0;
  const maintenanceCharged = maintenancePlanned > 0 ? round2(maintenancePlanned * (1 - maintDiscountPct / 100)) : 0;

  if (fixedExpense > 0) pushAp(payables, operations, `ap-fix-${m}`, 'fixed', 'Аренда мастерской и постоянные расходы месяца', fixedExpense, m, m);
  if (p.directCostTotal > 0) pushAp(payables, operations, `ap-direct-${m}`, 'direct', `Прямые производственные выплаты за ${p.started} начатых ламп (4 УЕ за начатую)`, p.directCostTotal, m, m);
  if (maintenanceCharged > 0) pushAp(payables, operations, `ap-maint-${m}`, 'maintenance', `Плановое обслуживание оборудования${maintDiscountPct > 0 ? ` (со скидкой события ${maintDiscountPct} % от 80 УЕ)` : ''}`, maintenanceCharged, m, m);
  if (trainingPlanned > 0) pushAp(payables, operations, `ap-train-${m}`, 'training', 'Обучение работников (эффект на брак — со следующего месяца)', trainingPlanned, m, m);
  if (adsPlanned > 0) pushAp(payables, operations, `ap-ads-${m}`, 'ads', 'Рекламный бюджет мастерской в этом месяце', round2(adsPlanned), m, m);

  const otherExpenseFromCards = round2(eff.extraExpense || 0);
  const totalOtherOperatingForProfit = round2(otherExpenseFromCards + maintSkipExpense + supplierCreditFee + (operations.arDiscountExpense || 0) + (p.batchLossExpense || 0) + damageWriteOffValue);
  if (otherExpenseFromCards > 0) {
    pushAp(payables, operations, `ap-event-exp-${m}`, 'other', 'Расход по карточке события месяца (виден до подтверждения)', otherExpenseFromCards, m, m);
  }
  if (maintSkipExpense > 0) {
    pushAp(payables, operations, `ap-mainskip-${m}`, 'other', 'Внеплановые мелкие запчасти при отложенном обслуживании (учебное правило карточки)', maintSkipExpense, m, m);
  }
  if (supplierCreditFee > 0) {
    pushAp(payables, operations, `ap-supcredit-${m}`, 'other', `Стоимость отсрочки поставщика (${eff.supplierCreditFeePercent} % от суммы сырья)`, supplierCreditFee, m, m);
  }
  // Скидка клиенту за быструю оплату (operations.arDiscountExpense) НЕ выставляется в payables — она уже уменьшила поступившие наличные при закрытии AR!

  // Проценты по займам, начисленные в ЭТОМ месяце (по графику dueMonth === m и ещё не начисленные):
  let interestExpense = 0;
  for (const acc of debtAccounts) {
    for (const inst of (acc.installments || [])) {
      if (inst.dueMonth === m && !inst.interestCharged) {
        interestExpense = round2(interestExpense + inst.plannedInterest);
        inst.interestCharged = true;
        operations.loanInterestAccrued.push({ accountId: acc.id, installmentIndex: inst.index, amount: inst.plannedInterest, dueMonth: m });
      }
    }
  }
  if (interestExpense > 0) {
    pushAp(payables, operations, `ap-interest-${m}`, 'interest', 'Проценты по учебному займу за этот месяц (стоимость пользования займом)', interestExpense, m, m);
  }

  // ── ШАГ 12 G.1: Рассчитать операционную прибыль, проценты и условный налог ──
  // В computeProfitTotals: batchLossExpense передаём через otherOperatingExpense ОДИН раз (параметр batchLossExpense оставляем 0, чтобы не задвоить!).
  const profit = computeProfitTotals({
    revenue: revenueTotal,
    cogs: cogsTotal,
    fixedExpense,
    adsExpense: round2(adsPlanned),
    maintenanceExpense: maintenanceCharged,
    trainingExpense: trainingPlanned,
    otherOperatingExpense: totalOtherOperatingForProfit,
    batchLossExpense: 0, // уже включено в totalOtherOperatingForProfit и в NewCharges payables? НЕТ! batchLossExpense материал и прямые УЖЕ оплачиваются через счета материала и прямых — проверим!
    interestExpense,
    taxRate,
  });
  // ОСОБАЯ ПРОВЕРКА batchLossExpense!
  // batchLossExpense — это стоимость партии (сырьё + прямые), чья стоимость НЕ легла на склад ГП (годных 0).
  // Деньги за это сырьё и прямые оплачиваются через счета в payables: сырьё в `ap-raw-${m}` (за пришедшие компл.), прямые в `ap-direct-${m}`!
  // НО если часть израсходованного сырья взята из СТАРОГО сырья на складе (купленного и оплаченного в прошлом месяце), то деньги за него вышли в ПРОШЛОМ месяце (тогда оно лежало в `rawInventoryValue`), а сегодня `rawVal` уменьшилась на `p.materialCostUsed` — значит `ΔrawVal` уже содержит `−materialCostUsed`!
  // Проверим нашу формулу тождества: ΔnetPosition = revenue − fixed − maint − train − ads − ... − tax − materialCostUsed − directCostTotal − (проверка fgAdded=0)...
  // При goodProduced = 0: ΔfgVal = −cogs (fgAddedValue=0) и ΔrawVal содержит −materialCostUsed! Значит затраты потерянной партии исчезают из позиции САМИ (из запасов rawVal и нет их в fgVal!), поэтому ДА — в netResult эта потеря должна быть ровно p.batchLossExpense, и она уже отражена в исчезновении стоимости запасов! В payables НЕ нужен отдельный счёт batchLossExpense (иначе списали бы деньги дважды)! Поэтому выше ap для batchLoss мы и НЕ создавали — всё сходится идеально!
  // Про скидку за раннюю оплату: она не создаёт счёт в payables — она сократила Δcash на сумму discount, и мы верно включили её в otherOperatingExpense в preTaxProfit (`profit`) — сходится!

  const taxAmount = profit.tax;
  if (taxAmount > 0) {
    pushAp(payables, operations, `ap-tax-${m}`, 'tax', `Условный учебный налог ${Math.round(taxRate * 100)} % с положительной прибыли до налога (упрощение модели, не налоговая система)`, taxAmount, m, m);
  }

  // ── ШАГ 13 G.1: Учесть оплату счетов, кредита и других текущих обязательств ──
  // Деньги, которые у нас есть до оплаты текущих счетов месяца (cash уже включает поступления от клиентов, займы, ранние оплаты минус оплату просрочек на шаге 2):
  const cashBeforeCurrentBillsPayment = round2(cash);
  const protectedReserveMonth = round2(clamp(0, cashBeforeCurrentBillsPayment, desiredReserve));
  runPaymentQueue('step13-current-bills-and-credit', (dueMonth) => dueMonth <= m, protectedReserveMonth);

  // Неоплаченные к концу расчёта счета, срок которых наступил (просроченные + текущие месяца неоплаченные):
  const unpaidItemsNow = [];
  for (const ap of payables) {
    if (ap.dueMonth <= m) unpaidItemsNow.push({ id: ap.id, label: ap.label, kind: ap.kind, amount: round2(ap.amount), dueMonth: ap.dueMonth });
  }
  for (const acc of debtAccounts) {
    for (const inst of (acc.installments || [])) {
      const rem = round2(Math.max(0, inst.plannedPrincipal - (inst.principalPaid || 0)));
      if (inst.dueMonth <= m && rem > 0) {
        unpaidItemsNow.push({ id: `${acc.id}-pr-${inst.index}`, label: `Основной долг по графику займа (взнос ${inst.index})`, kind: 'loan-principal', amount: rem, dueMonth: inst.dueMonth });
      }
    }
  }
  operations.unpaidItems = unpaidItemsNow;
  const cashShortfall = round2(unpaidItemsNow.reduce((s, x) => s + x.amount, 0));

  // ── ШАГ 14 G.1: Рассчитать конечные деньги, резерв и доступный остаток (7.7) ──
  const reserveEnd = round2(clamp(0, cash, desiredReserve));
  reserve = reserveEnd;
  if (reserve !== reserveAtStart) {
    operations.reserveChanges.push({ fromReserve: reserveAtStart, toReserve: reserve, note: 'Метка резерва внутри денег изменена на итоговую сумму — общие деньги от этого отдельно не прибавляются!' });
  }

  // Качество товара по правилу 00-preflight §6: +2, если фактическая доля брака < 4% (и started > 0), −3 при > 8%, иначе 0 (пределы 0–100).
  const qualityBefore = g.qualityScore ?? 50;
  let qualityDelta = 0;
  let qualityReason = 'Доля брака партии укладывалась в спокойный диапазон (от 4 % до 8 %) или выпуска не было — показатель качества без изменений.';
  const baseDefectPctRounded = Math.round((pCfg.baseDefectRate ?? 0.04) * 10000) / 100;
  if (p.started > 0 && p.defectRate < (pCfg.baseDefectRate ?? 0.04) - 1e-9) {
    qualityDelta = 2;
    qualityReason = `Фактическая доля брака (${formatN(Math.round(p.defectRate * 10000) / 100)} %) ниже базовых ${formatN(baseDefectPctRounded)} % благодаря снижающим брак факторам — показатель качества вырос на +2 балла.`;
  } else if (p.started > 0 && p.defectRate > 0.08 + 1e-9) {
    qualityDelta = -3;
    qualityReason = `Доля брака (${formatN(Math.round(p.defectRate * 10000) / 100)} %) превысила порог 8 % — качество продукции в глазах клиентов снизилось на 3 балла (влияет на спрос следующих месяцев через множитель качества).`;
  }
  const qualityEnd = clamp(0, 100, round2(qualityBefore + qualityDelta));

  // Репутация: события (`eff.reputationDelta`) + отзыв по условию качества/заказов (I.4) — применяются в конце хода, действуя на спрос СЛЕДУЮЩЕГО месяца.
  const repReasons = [];
  let repDelta = eff.reputationDelta || 0;
  if (repDelta !== 0) repReasons.push(`По итогам карточек событий месяца: ${repDelta > 0 ? '+' : ''}${repDelta} баллов`);
  if (eff.conditionalReputationBonus) {
    const cb = eff.conditionalReputationBonus;
    const qualityOk = (g.qualityScore || 0) >= (cb.minQuality ?? 50);
    const unmetOk = marketDemandRealized === 0 || (unmetMarketDemand / Math.max(1, marketDemandRealized)) <= (cb.maxUnmetShare ?? 0.1);
    if (qualityOk && unmetOk) {
      repDelta += cb.bonus || 4;
      repReasons.push(`Выполнены условия положительного отзыва клиентов (качество ≥ ${cb.minQuality ?? 50}, потерянный спрос в пределах ${Math.round((cb.maxUnmetShare ?? 0.1) * 100)} %): +${cb.bonus || 4} балла к репутации для будущего спроса`);
    } else {
      repReasons.push(`Положительный отзыв не прибавлен: условия качества (${qualityOk ? 'да' : 'нет'}) или выполнения спроса (${unmetOk ? 'да' : 'нет'}) не совпали`);
    }
  }
  if (extraOrderUnfulfilled > 0) {
    repDelta -= 2;
    repReasons.push(`Часть принятого дополнительного заказа не была отгружена в срок (${extraOrderUnfulfilled} шт.) — жалобы на сроки снижают доверие клиентов в будущем месяце на 2 балла (I.4)`);
  }
  const reputationEnd = clamp(0, 100, round2((g.reputation || 70) + repDelta));

  const posAfter = computePositionSnapshot({
    cashBalance: cash, rawInventoryValue: rawVal, finishedInventoryValue: fgValueEnd,
    receivables, payables, debtAccounts,
  });
  const posDelta = round2(posAfter.netPosition - posBefore.netPosition);
  const posCheckDiff = round2(posDelta - profit.netResult);

  // Подсказки по денежному давлению (при положительном чистом результате и уменьшении денег — шаблон H.7 + объяснение):
  if (profit.netResult > 0 && (cash - cashAtStart) < 0) {
    pushWarning('warning', 'profit-but-cash-down', 'Прибыль положительная, а денег стало меньше',
      `Чистый результат месяца +${formatN(profit.netResult)} УЕ, но деньги на счету уменьшились с ${formatN(cashAtStart)} до ${formatN(cash)} УЕ (изменение ${formatN(cash - cashAtStart)} УЕ).`,
      'Результат периода положительный, но часть оплат придёт позже. Для платежей сейчас доступны только деньги на счету. Деньги также уходят в запас сырья, на отсрочку счетов или погашение долга.',
      'Откройте вкладку «Деньги» в разборе — там показано, что пришло наличными, что ещё должны клиенты (AR на сумму ' + formatN(sumReceivables(receivables)) + ' УЕ) и сколько ушло в запасы.');
  }
  if (cashShortfall > 0.005) {
    pushWarning('warning', 'cash-shortfall', 'Нехватка денег для оплаты наступивших обязательств',
      `На конец расчёта месяца ${m} осталось неоплаченных счетов с наступившим сроком на сумму ${formatN(cashShortfall)} УЕ (${unpaidItemsNow.slice(0, 4).map(u => u.label).join(', ')}${unpaidItemsNow.length > 4 ? ' и др.' : ''}). На счету сейчас ${formatN(cash)} УЕ (из них под защитной меткой резерва ${formatN(reserve)} УЕ).`,
      'Кампания не заканчивается внезапно (5.4): дальше откроется спокойный экран «Восстановление», где можно использовать резерв, продать часть готовых запасов по срочной цене или договориться об отсрочке. Новый займ — только вашим явным решением, никогда автоматически.',
      'Изучите список неоплаченных счетов и выберите понятный вариант на экране восстановления.');
  }

  // Перенос будущего роста цены материала СО СЛЕДУЮЩЕГО месяца (I.2) — применяется в конце хода к g.materialPriceCurrent, НЕ влияя на цену этой закупки и не переоценивая rawVal уже лежащего на складе сырья!
  let materialPriceCurrentEnd = (typeof g.materialPriceCurrent === 'number' && g.materialPriceCurrent > 0) ? g.materialPriceCurrent : (mCfg.basePrice ?? 5);
  let nextMaterialPriceNote = '';
  if (eff.materialPriceNextMonthMultiplier !== 1) {
    materialPriceCurrentEnd = round2(materialPriceCurrentEnd * eff.materialPriceNextMonthMultiplier);
    nextMaterialPriceNote = `Со следующего месяца цена новых закупок сырья у поставщика станет ${formatN(materialPriceCurrentEnd)} УЕ за комплект (сейчас ваша закупка прошла по цене ${formatN(unitPriceNew)} УЕ/компл. для новых комплектов, а уже лежащее на складе сырьё осталось учтённым по своей старой стоимости ${formatN(rawVal)} УЕ за ${rawKits} компл.).`;
    eventMessages.push(nextMaterialPriceNote);
  }

  // Предупреждение из проверки плана об ограничении сырья уже отдано в блок warnings до хода — переносим его ярлык в итог отчёта для игрока, если факт ограничен сырьём:
  const prePlanWarningsForFact = (check.warnings || []).filter(w => w.code === 'prod-over-material').map(w => w.title);

  const cashInFromPriorARVal = round2(operations.receivablesCollected.reduce((sum, x) => sum + x.amount, 0));
  const cashInEarlyVal = round2(operations.earlyPayments.reduce((sum, x) => sum + x.cashReceivedNow, 0));
  const cashOutVal = round2(cashOutAlreadyPaid);
  const cashInTotalVal = round2(cash - cashAtStart + cashOutVal);

  const totals = {
    // Деньги и резерв
    cashStart: cashAtStart, reserveStart: reserveAtStart,
    cashEnd: round2(cash), reserveEnd: round2(reserve),
    cashChange: round2(cash - cashAtStart),
    availableOutsideReserve: round2(Math.max(0, cash - reserve)),
    cashInFromPriorAR: cashInFromPriorARVal,
    cashInImmediateSales: cashFromCurrentSales,
    cashInEarlyDiscountedTotalReceived: cashInEarlyVal,
    cashInLoanReceived: newLoan ? newLoan.amount : 0,
    cashInTotal: cashInTotalVal, // всё реально пришедшее наличное за ход = (fromAR + earlyCash + immediateSales + loan) — проверяется тестом!
    cashInComponentsSum: round2(cashInFromPriorARVal + cashInEarlyVal + cashFromCurrentSales + (newLoan ? newLoan.amount : 0)),
    cashInIdentityDiff: round2(cashInTotalVal - round2(cashInFromPriorARVal + cashInEarlyVal + cashFromCurrentSales + (newLoan ? newLoan.amount : 0))),
    cashOutTotal: cashOutVal, // реально уплаченные деньги за ход — тождество cashStart + cashInTotal − cashOutTotal === cashEnd!
    protectedReserveMonth,
    cashBeforeCurrentBillsPayment,
    cashShortfall,
    hasCashShortfall: cashShortfall > 0.005,
    unpaidItems: unpaidItemsNow,

    // Сырьё и закупки
    plannedPurchaseRaw, purchaseArrivingNewKits: newArrivingQty, purchaseDelayedNewKits: totalNewToArriveLaterQty,
    arrivingFromPastTransitKits: oldTransitArrivedQty,
    rawKitsAfterPurchasesBeforeProd: rawKitsBeforeProduction,
    rawKitsStart: g.rawMaterials || 0, rawKitsEnd: rawKits,
    rawInventoryValueStart: round2(g.rawInventoryValue || 0), rawInventoryValueEnd: round2(rawVal),
    materialBoughtAndArrivedCost: totalRawArrivedNowCost,
    materialBilledToPayablesNow: totalRawArrivedNowCost,
    buyUnitPriceForNew: unitPriceNew,
    materialPriceBeforeNextMonthChange: typeof g.materialPriceCurrent === 'number' ? g.materialPriceCurrent : (mCfg.basePrice ?? 5),
    materialPriceNextMonth: materialPriceCurrentEnd,
    materialPaymentTerms,
    supplierCreditFee,
    warehouseRawCapacity: whCap,

    // Производство, брак и готовый запас
    plannedProduction, effectiveCapacity, baseCapacity, laborCapacity,
    started: p.started, maxFromResources: p.maxFromResources, maxByMaterial: p.maxByMaterial,
    rawKitsUsed: p.rawKitsUsed,
    materialCostUsed: p.materialCostUsed, // стоимость сырья, пошедшего в партии (учётная)
    directCostTotal: p.directCostTotal,   // прямые 4 УЕ за начатые лампы (в партии, НЕ второй раз в расходах!)
    directPerStarted: pCfg.directCostPerStarted ?? 4,
    batchCostTotal: p.batchCostTotal,     // стоимость всей партии (сырьё + прямые)
    defectRate: p.defectRate, defectPercent: p.defectPercent,
    defectPercentText: (Math.round(p.defectPercent * 100) / 100).toLocaleString('ru-RU') + ' %',
    defectFactors: p.defectFactors || [],
    defects: p.defects, goodProduced: p.goodProduced,
    batchLossExpense: p.batchLossExpense || 0, damageWriteOff: damageWriteOffValue, damagedUnits, defectCostEmbedded: p.defectCostEmbedded || 0,
    fgQtyStart: g.finishedGoods || 0, fgValueStart: round2(g.finishedInventoryValue || 0),
    fgPoolQtyBeforeSales, fgPoolValBeforeSales,
    fgQtyEnd: fgQtyEnd, // количество готовых ламп после продаж доп. заказа и рынка
    fgValueEnd: round2(fgValueEnd),
    equipmentConditionStart: g.equipmentCondition, equipmentConditionEnd: equipEnd,
    maintenanceTaken: maintenancePlanned > 0, maintenanceBaseBeforeDiscount: maintenancePlanned,
    maintenanceExpense: maintenanceCharged,
    trainingLevelStart: g.trainingLevel || 0, trainingLevelEnd, trainingTakenThisMonth: trainingPlanned > 0, trainingExpense: trainingPlanned,
    qualityScoreStart: qualityBefore, qualityScoreEnd: qualityEnd, qualityDelta, qualityReason,
    baseDefectPercent: baseDefectPctRounded,
    reputationStart: g.reputation, reputationEnd, reputationDelta: repDelta, reputationReasons: repReasons,

    // Спрос, продажи, выручка, прибыль
    seasonalityMultiplier: seasonalityMult, noisePercentRange: dCurrent.noisePercent,
    demandEarlyExpected: dEarly.expected, demandEarlyLow: dEarly.low, demandEarlyHigh: dEarly.high,
    demandExpected: dCurrent.expected, demandLow: dCurrent.low, demandHigh: dCurrent.high,
    demandRangeText: dCurrent.rangeText,
    demandRealized: marketDemandRealized, // фактический реализованный рыночный спрос месяца (внутри диапазона demandLow..demandHigh!)
    demandRollUsed: demandRoll,
    price, basePrice: dCfg.basePrice ?? 20,
    priceMultiplier: dCurrent.factors.find(f => f.key === 'price')?.multiplier ?? 1,
    adsBudget: round2(adsPlanned), adsMultiplier: dCurrent.factors.find(f => f.key === 'ads')?.multiplier ?? 1,
    qualityMultiplier: dCurrent.factors.find(f => f.key === 'quality')?.multiplier ?? 1,
    reputationMultiplier: dCurrent.factors.find(f => f.key === 'reputation')?.multiplier ?? 1,
    eventDemandMultiplier: eff.demandMultiplier, eventDemandAddUnits: eff.demandAddUnits || 0,
    marketReferencePrice: dCurrent.marketReferencePrice,
    competitorReferencePrice: eff.competitorReferencePrice || null,
    demandFactors: dCurrent.factors,
    extraOrderOfferedQty: extraOrderQtyPlanned, extraOrderSold, extraOrderRevenue, extraOrderUnitPrice: eff.extraOrder ? eff.extraOrder.unitPrice : 0, extraOrderUnfulfilled,
    sold: soldTotal, // суммарно отгружено ламп из пула (доп. заказ + рынок)
    marketSold, unmetDemand: unmetMarketDemand, totalUnservedIncludingOrder: unmetMarketDemand + extraOrderUnfulfilled, demandRealizedTotalForUnmet,

    revenue: revenueTotal,
    marketRevenue, extraOrderRevenuePart: extraOrderRevenue,
    cogs: cogsTotal,
    grossProfit: profit.grossProfit,
    fixedExpense,
    expensesBreakdown: {
      fixed: fixedExpense,
      ads: round2(adsPlanned),
      maintenance: maintenanceCharged,
      training: trainingPlanned,
      eventExtra: otherExpenseFromCards + maintSkipExpense,
      supplierCreditFee,
      earlyPaymentDiscount: operations.arDiscountExpense || 0,
      batchLossExpense: p.batchLossExpense || 0,
      damageWriteOff: damageWriteOffValue,
      damagedUnits,
      sumOfLines: round2(fixedExpense + round2(adsPlanned) + maintenanceCharged + trainingPlanned + totalOtherOperatingForProfit),
    },
    operatingExpenses: profit.operatingExpenses, // fixed + ads + maint + train + other (куда входят события, плата отсрочки, скидка клиенту, batchLoss) — отдельно прямые в COGS не задвоены!
    operatingProfit: profit.operatingProfit,
    interestExpense: round2(interestExpense),
    profitBeforeTax: profit.profitBeforeTax,
    taxRate, tax: profit.tax,
    netResult: profit.netResult,

    // Долги, счета и инварианты
    paidLoanPrincipal: round2(operations.loanSchedulePayments.reduce((s, x) => s + (x.paidNow || 0), 0)),
    paidPayablesAmount: round2(operations.payments.filter(x => x.type !== 'loan-principal').reduce((s, x) => s + x.amount, 0)),
    arStartSum: sumReceivables(g.receivables || []), arEndSum: sumReceivables(receivables), arDelayedSum: round2(operations.arDelayed.reduce((s, x) => s + x.amount, 0)),
    apStartSum: sumPayables(g.payables || []), apEndSum: sumPayables(payables),
    principalDebtStart: sumPrincipalDebt(g.debtAccounts || []), principalDebtEnd: sumPrincipalDebt(debtAccounts),
    netPositionStart: posBefore.netPosition, netPositionEnd: posAfter.netPosition,
    netPositionDelta: posDelta, netPositionCheckDiff: posCheckDiff,
  };
  totals.fgQtyEnd = fgQtyEnd;
  totals.avgBatchUnitCost = p.goodProduced > 0 ? round2(p.batchCostTotal / p.goodProduced) : 0;
  if (totals.principalDebtStart > 0 && totals.principalDebtEnd === 0) {
    addUniqueText(eventMessages, 'Основной долг по этому займу погашен. Последний процентный платёж отражён отдельно');
  }


  const totalsSafe = totals;
  const planVsFactRows = buildPlanVsFactRows(totalsSafe);
  const whyProfitVsCash = buildProfitVsCashLines(totalsSafe, operations);
  const demandDeviation = computeDemandDeviationFacts(totalsSafe);

  const explanation = {
    summaryText: buildShortSummaryText(totals, m, totalMonths),
    demandFactSummary: demandDeviation.lines,
    demandMainFactorLabel: demandDeviation.mainFactorLabel,
    roundingNote: 'На экране суммы округлены для удобства. Из-за округления итог может отличаться от суммы отображённых строк на небольшую величину.',
    whatChanged: [
      `Деньги на счету: было ${formatN(cashAtStart)} УЕ, стало ${formatN(cash)} УЕ (${cash - cashAtStart >= 0 ? '+' : ''}${formatN(cash - cashAtStart)} УЕ). Внутри этой суммы метка резерва — ${formatN(reserve)} УЕ (не прибавляется сверху!).`,
      `Готовые лампы: было ${totals.fgQtyStart} шт., произведено годных ${totals.goodProduced} шт., продано ${totals.sold} шт., осталось на складе ${totals.fgQtyEnd} шт. на учётную сумму ${formatN(fgValueEnd)} УЕ (товар на складе — это не доступные наличные).`,
      `Сырьё: было ${totals.rawKitsStart} компл., поступило ${oldTransitArrivedQty + newArrivingQty} компл., использовано в производстве ${totals.rawKitsUsed} компл., остаток ${totals.rawKitsEnd} компл. (учётная стоимость ${formatN(totals.rawInventoryValueEnd)} УЕ).`,
      `Долги покупателей (счета к получению): ${formatN(totals.arEndSum)} УЕ${totals.arDelayedSum > 0 ? `, включая ${formatN(totals.arDelayedSum)} УЕ, перенесённые событием на следующий месяц` : ''}.`,
      `Долг по займам (основной): ${formatN(totals.principalDebtEnd)} УЕ (было ${formatN(totals.principalDebtStart)} УЕ); открытые бизнес-счета к оплате: ${formatN(totals.apEndSum)} УЕ.`,
    ],
    planVsFact: planVsFactRows.map(r => ({ item: r.metric, plan: r.plan, actual: r.actual, reason: r.reason })),
    planVsFactTable: planVsFactRows,
    whyProfitDiffersFromCash: whyProfitVsCash,
    groups12_6: buildFiveGroups12_6(totals),
    eventMessages: dedupe(eventMessages),
    warnings: dedupeWarnings([...warnings, ...(totals.plannedProduction > totals.started ? (check.warnings || []).filter(w => w.code === 'prod-over-material') : [])]),
    infoNotes: check.info || [],
    decisionsReview: buildDecisionsReview(totals),
    reflectionQuestion: reflectionQuestionForMonth(m),
    termsExplained: ['Выручка', 'Себестоимость продаж (COGS)', 'Валовая прибыль', 'Постоянные и переменные расходы', 'Операционная прибыль', 'Проценты по займу', 'Условный налог', 'Чистый результат', 'Дебиторская задолженность', 'Денежный поток', 'Основной долг', 'Резерв'],
  };

  const report = Object.freeze({
    input: {
      monthIndex: m,
      scenarioSeed: g.rngSeed,
      turnId: options.writeToState ? (options.turnId || `turn-${g.gameId || 'game'}-${m}`) : null,
      periodLabel: `Месяц ${m} из ${totalMonths}`,
      scenarioName: cfg.scenario?.name || g.scenarioName || 'Обучение',
      cashStart: cashAtStart, reserveStart: reserveAtStart,
      rawMaterialsStart: g.rawMaterials || 0, finishedGoodsStart: g.finishedGoods || 0,
      qualityScoreStart: qualityBefore, equipmentConditionStart: g.equipmentCondition, reputationStart: g.reputation,
      activeEventTitles: activeEvents.map(e => e.title),
      plan: {
        price, production: plannedProduction, purchaseRaw: plannedPurchaseRaw, ads: round2(adsPlanned),
        desiredReserve, maintenance: maintenancePlanned, training: trainingPlanned, takeLoan: wantLoan,
        eventOption: clone(optionMap), supplierPaymentChoice: materialPaymentTerms,
      },
      forecastBeforeEvent: { label: 'Оценка до события', period: `Месяц ${m} из ${totalMonths}`, demandLow: dEarly.low, demandHigh: dEarly.high, demandCenter: dEarly.expected, disclaimer: 'Прогноз — не гарантия' },
      seasonalityMultiplier: seasonalityMult,
      noisePercentRange: dCurrent.noisePercent,
    },
    operations: clone(operations),
    totals: clone(totals),
    explanation: clone(explanation),
  });

  const resultNextGame = {
    ...g,
    cashBalance: round2(cash),
    reserveBalance: round2(reserve),
    rawMaterials: rawKits,
    rawInventoryValue: round2(rawVal),
    finishedGoods: fgQtyEnd,
    finishedInventoryValue: round2(fgValueEnd),
    qualityScore: qualityEnd,
    equipmentCondition: equipEnd,
    trainingLevel: trainingLevelEnd,
    reputation: reputationEnd,
    materialPriceCurrent: materialPriceCurrentEnd,
    receivables,
    payables,
    debtAccounts,
    incomingDeliveries,
    processedTransactionIds: Array.from(processedIds),
    ownerContributions: round2(g.ownerContributions || 0),
  };

  if (options.writeToState) {
    // Отчёт месяца сохраняется глубокой копией в отдельном массиве и не переписывается позже шагами восстановления или справки.
    resultNextGame.monthReports = [...(initial.monthReports || []), clone(report)];
    resultNextGame.journalEntries = [
      ...(initial.journalEntries || []),
      {
        id: `j-result-${m}`,
        kind: 'result',
        monthIndex: m,
        periodLabel: `Месяц ${m} из ${totalMonths}`,
        title: `Факт месяца ${m}: продано ${soldTotal} шт., выручка ${formatN(revenueTotal)} УЕ, чистый результат ${profit.netResult >= 0 ? '+' : ''}${formatN(profit.netResult)} УЕ`,
        revenue: revenueTotal, cogs: cogsTotal, grossProfit: profit.grossProfit, operatingProfit: profit.operatingProfit,
        netResult: profit.netResult, cashEnd: cash, cashChange: cash - cashAtStart, sold: soldTotal, started: p.started,
        arEndSum: totals.arEndSum, principalDebtEnd: totals.principalDebtEnd,
        shortSummary: explanation.summaryText,
        detailText: [...explanation.whyProfitDiffersFromCash, ...explanation.whatChanged].join(' '),
        relatedTerms: explanation.termsExplained,
      },
    ];
    // Историческое уведомление об отсрочке для F.4 (если перенос реальный — сумма из факта!):
    if (totals.arDelayedSum > 0) {
      resultNextGame.journalEntries.push({
        id: `j-ar-delay-${m}`, kind: 'finance-note', monthIndex: m, periodLabel: `Месяц ${m} из ${totalMonths}`,
        title: `Поступление от покупателей перенесено на месяц ${m + 1}`,
        shortSummary: `В результате события месяца сумма ${formatN(totals.arDelayedSum)} УЕ стала ожидаемым поступлением, но ещё не была доступна для оплаты текущих счетов месяца ${m} (это реальные выставленные счета из списка долгов клиентов с новым сроком — месяц ${m + 1}, сумма счетов от переноса не изменилась, выручка месяца отгрузки не переписана).${totals.arDelayedSum !== 300 ? ` Предел карточки — до 300 УЕ от уже выставленных счетов, а фактически открытых счетов с наступившим сроком оказалось на сумму ${formatN(totals.arDelayedSum)} УЕ.` : ''}`,
        relatedTerms: ['Дебиторская задолженность', 'Выручка', 'Денежный поток'],
      });
    }
  }

  assertInvariants(resultNextGame, cfg);
  return { report, nextGame: resultNextGame };
}

// ────────────────────────────────────────────────────────────────────────────────────────────
// Маленькие чистые помощники runMonthCore (вынесены ниже, чтобы не путать последовательность шагов G.1)
// ────────────────────────────────────────────────────────────────────────────────────────────
function leftCapValue(x) { return x > 0 ? x : 300; }

function pushAp(payables, operations, id, kind, label, amount, createdMonth, dueMonth) {
  const val = round2(amount);
  if (val <= 0) return;
  payables.push({ id, kind, label, amount: val, createdMonth, dueMonth });
  operations.payablesCreated.push({ id, kind, amount: val, dueMonth, label });
}

export function createLoanAccountObject(cfg, takenMonth, seq = 1) {
  const lCfg = cfg.loan || {};
  const sched = buildLoanSchedule({
    amount: lCfg.amount ?? 600,
    termMonths: lCfg.termMonths ?? 3,
    monthlyRate: lCfg.monthlyRate ?? 0.02,
    takenMonth,
  });
  return {
    id: `loan-${takenMonth}-${seq}`,
    amount: sched.principalTotal,
    termMonths: sched.termMonths,
    monthlyRate: lCfg.monthlyRate ?? 0.02,
    takenMonth,
    installments: sched.installments.map(it => ({ ...it, interestCharged: false })),
    principalRemaining: sched.principalTotal,
    status: 'active',
    totalInterestPlanned: sched.totalInterest,
  };
}

function prodWouldBeLimitedByRawOnly(plan, maxFromRes, maxByMat, effCap, laborCap, rawKits, perLamp) {
  void maxFromRes; void effCap; void laborCap; void perLamp;
  return plan > maxByMat && plan <= Math.min(effCap, laborCap);
}

function paidPrincipalTotalFrom(payables, operations) {
  return round2(operations.payments.filter(x => x.type === 'loan-principal').reduce((s, x) => s + x.amount, 0));
}

function dedupe(list) { return Array.from(new Set(list)); }
function dedupeWarnings(list) {
  const seen = new Set();
  const out = [];
  for (const w of list) {
    if (!seen.has(w.code + '|' + w.title)) { seen.add(w.code + '|' + w.title); out.push(w); }
  }
  return out;
}

function buildShortSummaryText(t, m, total) {
  const parts = [
    `Месяц ${m} из ${total}: начато ${t.started} ламп (план ${t.plannedProduction}), годных получено ${t.goodProduced} (брак ${t.defects} шт.), продано ${t.sold} ламп — выручка ${formatN(t.revenue)} УЕ.`,
    `Себестоимость проданного (COGS) — ${formatN(t.cogs)} УЕ, валовая прибыль — ${formatN(t.grossProfit)} УЕ. После постоянных расходов (${formatN(t.fixedExpense)} УЕ), рекламы (${formatN(t.adsBudget)} УЕ), обслуживания (${formatN(t.maintenanceExpense)} УЕ), обучения (${formatN(t.trainingExpense)} УЕ), прочих операционных расходов, процентов по займам (${formatN(t.interestExpense)} УЕ) и условного налога (${formatN(t.tax)} УЕ) чистый результат периода составил ${t.netResult >= 0 ? '+' : ''}${formatN(t.netResult)} УЕ.`,
    `Деньги на счету: на начало ${formatN(t.cashStart)} УЕ, на конец ${formatN(t.cashEnd)} УЕ. В запасе осталось ${t.fgQtyEnd} готовых ламп и ${t.rawKitsEnd} комплектов сырья — запас не является наличными деньгами.`,
  ];
  if (t.hasCashShortfall) parts.push(`Остались неоплаченные счета с наступившим сроком на сумму ${formatN(t.cashShortfall)} УЕ — игра перейдёт в режим восстановления.`);
  return parts.join(' ');
}

function buildPlanVsFactRows(t) {
  const revenuePlanApprox = round2(Math.min(t.demandEarlyExpected, t.fgPoolQtyBeforeSales) * t.price);
  return [
    { metric: 'Цена за одну лампу', plan: `${formatN(t.price)} УЕ`, actual: `${formatN(t.price)} УЕ`, reason: 'Цена установлена вами в плане и не менялась до подтверждения.' },
    { metric: 'Начато производством (штук)', plan: t.plannedProduction, actual: t.started, reason: t.plannedProduction === t.started ? 'Весь запланированный объём начат — хватило мощности, сырья и рабочей силы.' : `Начато ${t.started} вместо ${t.plannedProduction}: выпуск ограничен пределом мощности (${t.effectiveCapacity} шт.), сырья (${t.maxByMaterial} ламп по имеющимся комплектам) или трудовой мощностью (${t.laborCapacity} шт.).` },
    { metric: 'Закупка сырья — прибыло на склад в этом месяце (комплектов)', plan: t.plannedPurchaseRaw, actual: t.purchaseArrivingNewKits, reason: t.plannedPurchaseRaw === t.purchaseArrivingNewKits ? 'Весь заказанный в плане объём прибыл на склад сейчас.' : `${t.purchaseDelayedNewKits} компл. задержано в пути (или склад переполнен): на склад прибыло ${t.purchaseArrivingNewKits} новых комплектов, счёт выставлен только за прибывшее. Отложенные прибудут в следующем месяце.` },
    { metric: 'Спрос покупателей (штук)', plan: `${t.demandLow}–${t.demandHigh} шт. (середина ${t.demandExpected})`, actual: t.demandRealized, reason: computeDemandDeviationFacts(t).lines.slice(0, 2).join(' ') },
    { metric: 'Продано ламп (штук)', plan: `${Math.min(t.demandEarlyExpected, t.fgPoolQtyBeforeSales)} шт. при ожидаемом спросе и плановом запасе`, actual: t.sold, reason: t.sold < Math.min(t.demandExpected, t.fgPoolQtyBeforeSales) || t.sold < t.demandExpected ? `Фактических продаж получилось меньше, чем было бы при центральном спросе: не хватило либо покупателей, либо годного запаса на складе (${t.fgPoolQtyBeforeSales} шт. доступно до продаж${t.extraOrderOfferedQty > 0 ? ', из которых ' + t.extraOrderSold + ' шт. ушло на принятый доп. заказ' : ''}).` : 'Продажи прошли с учётом доступного пула готовых ламп и реального спроса.' },
    { metric: 'Выручка (УЕ)', plan: `${formatN(revenuePlanApprox)} УЕ (примерно при базовом ожидании продаж)`, actual: `${formatN(t.revenue)} УЕ`, reason: t.extraOrderSold > 0 ? `Включает выручку от дополнительного заказа ${formatN(t.extraOrderRevenue)} УЕ по цене заказа ${formatN(t.extraOrderUnitPrice)} УЕ и рыночные продажи ${formatN(t.marketRevenue)} УЕ.` : `Выручка = ${t.sold} фактически проданных ламп × ${formatN(t.price)} УЕ цены, а не плановый объём производства.` },
    { metric: 'Чистый результат периода (УЕ)', plan: 'Смотрели прогноз до фиксации (не гарантия)', actual: `${t.netResult >= 0 ? '+' : ''}${formatN(t.netResult)} УЕ`, reason: `Валовая прибыль ${formatN(t.grossProfit)} УЕ минус постоянные (${formatN(t.fixedExpense)}), реклама (${formatN(t.adsBudget)}), обслуживание (${formatN(t.maintenanceExpense)}), обучение (${formatN(t.trainingExpense)}) и прочие расходы, минус проценты (${formatN(t.interestExpense)}) и условный налог (${formatN(t.tax)}).` },
    { metric: 'Деньги на счету на конец месяца (УЕ)', plan: 'Зависело от сроков оплаты счетов и события', actual: `${formatN(t.cashEnd)} УЕ (было ${formatN(t.cashStart)})`, reason: `Реально пришло наличными ${formatN(t.cashInTotal)} УЕ, реально выплачено по счетам и графику ${formatN(t.cashOutTotal)} УЕ${t.arDelayedSum > 0 ? `, при этом ${formatN(t.arDelayedSum)} УЕ счетов клиентов задержались до следующего месяца` : ''}.` },
  ];
}

function buildProfitVsCashLines(t, operations) {
  const lines = [
    `Чистый результат (${t.netResult >= 0 ? '+' : ''}${formatN(t.netResult)} УЕ) и изменение денег (${t.cashChange >= 0 ? '+' : ''}${formatN(t.cashChange)} УЕ) — разные вещи.`,
  ];
  const arDelta = round2(t.arEndSum - t.arStartSum);
  if (arDelta !== 0 || t.cashInImmediateSales !== t.revenue) {
    lines.push(`Выручка ${formatN(t.revenue)} УЕ признаётся в момент отгрузки, а наличными сразу пришло только ${formatN(t.cashInImmediateSales)} УЕ от текущих продаж. Остальное ушло в счета покупателей к получению — сейчас на них осталось открытых долгов клиентов ${formatN(t.arEndSum)} УЕ (изменение открытых счетов за месяц: ${arDelta >= 0 ? '+' : ''}${formatN(arDelta)} УЕ; собрано по наступившим прошлым счетам ${formatN(t.cashInFromPriorAR)} УЕ).`);
  }
  const rawStockDelta = round2(t.rawInventoryValueEnd - t.rawInventoryValueStart);
  const fgStockDelta = round2(t.fgValueEnd - t.fgValueStart);
  lines.push(`Запасы изменились так: стоимость сырья на складе ${rawStockDelta >= 0 ? '+' : ''}${formatN(rawStockDelta)} УЕ, стоимость готовых ламп ${fgStockDelta >= 0 ? '+' : ''}${formatN(fgStockDelta)} УЕ. Купленное и оставшееся на складе сырьё НЕ списывается в расход прибыли сразу — в себестоимость продаж (COGS = ${formatN(t.cogs)} УЕ) идёт только сырьё и прямые затраты тех ламп, которые реально проданы!`);
  if (t.paidLoanPrincipal > 0 || t.cashInLoanReceived > 0) {
    lines.push(`Движение по займу: получено ${formatN(t.cashInLoanReceived)} УЕ (деньги пришли, долг вырос — не выручка), погашено основного долга деньгами на ${formatN(t.paidLoanPrincipal)} УЕ (деньги ушли, долг уменьшился — не расход прибыли). В прибыль вошли только проценты за месяц (${formatN(t.interestExpense)} УЕ).`);
  }
  if (t.supplierCreditFee > 0 || t.materialPaymentTerms === 'credit-1m') {
    lines.push(`Отсрочка поставщика: счёт за пришедшее сырьё (${formatN(t.materialBoughtAndArrivedCost)} УЕ) оплатится в месяце ${t.materialPaymentTerms === 'credit-1m' ? 'следующем (проверьте «Ближайший платёж»)' : 'текущем'}, а стоимость услуги отсрочки (${formatN(t.supplierCreditFee)} УЕ) уже учтена в расходах этого месяца.`);
  }
  if (operations.payments && operations.payments.length > 0) {
    const totalByType = {};
    for (const p of operations.payments) totalByType[p.type] = round2((totalByType[p.type] || 0) + p.amount);
    lines.push('Куда реально ушли наличные из очереди оплат: ' + Object.entries(totalByType).map(([k, v]) => `${PAYMENT_RU[k] || k} — ${formatN(v)} УЕ`).join('; ') + '.');
  }
  return lines;
}

const PAYMENT_RU = {
  materials: 'сырьё (оплата ранее выставленных счетов)', fixed: 'аренда и постоянные расходы', direct: 'прямые выплаты за партию',
  interest: 'проценты по займу', 'loan-principal': 'основной долг по графику (не расход прибыли)', maintenance: 'обслуживание',
  training: 'обучение', ads: 'реклама', tax: 'условный налог', other: 'прочие расходы событий',
};

/**
 * Пять дословных групп из 12.6 с формулой/правилом у каждого показателя.
 */
export function buildFiveGroups12_6(t) {
  return [
    {
      id: 'money', title: 'Деньги',
      rows: [
        { label: 'Деньги сейчас (на конец месяца)', value: `${formatN(t.cashEnd)} УЕ`, rule: 'Все реально пришедшие деньги минус реально оплаченные. Формула: деньги на начало + поступления наличными − выплаты наличными.' },
        { label: 'Из них под меткой «В резерве»', value: `${formatN(t.reserveEnd)} УЕ`, rule: 'Резерв — это часть денег на счету (резерв ≤ деньги), а не дополнительная сумма сверху. Правило: min(желаемый резерв плана, деньги на конец).' },
        { label: 'Доступно без защиты резерва', value: `${formatN(t.availableOutsideReserve)} УЕ`, rule: 'Деньги на счету минус метка резерва — то, чем можно расплачиваться, не трогая защищённый запас.' },
        { label: 'Поступило денег за месяц всего', value: `${formatN(t.cashInTotal)} УЕ`, rule: `Собранные старые счета клиентов (${formatN(t.cashInFromPriorAR)} УЕ) + досрочные оплаты клиентов (${formatN(t.cashInEarlyDiscountedTotalReceived)} УЕ) + оплата текущих отгрузок сразу (${formatN(t.cashInImmediateSales)} УЕ) + полученный заём (${formatN(t.cashInLoanReceived)} УЕ — долг, не выручка).` },
        { label: 'Ушло денег на платежи за месяц', value: `${formatN(t.cashOutTotal)} УЕ`, rule: 'Сумма всех реальных списаний по счетам из очереди (материалы, постоянные, прямые выплаты, проценты, тело займа, обслуживание, обучение, реклама, налог).' },
        { label: 'Ожидается от клиентов позже (открытые счета)', value: `${formatN(t.arEndSum)} УЕ`, rule: 'Сумма открытых записей дебиторской задолженности. Эти деньги ещё не на счету — их нельзя тратить как наличные сейчас.' },
      ],
    },
    {
      id: 'profit', title: 'Прибыль',
      rows: [
        { label: 'Выручка', value: `${formatN(t.revenue)} УЕ`, rule: `Только фактически проданные лампы по цене продажи (${t.sold} ламп — из них ${t.extraOrderSold > 0 ? `${t.extraOrderSold} по цене заказа и ` : ''}${t.marketSold} по цене плана ${formatN(t.price)} УЕ). План производства выручкой НЕ является.` },
        { label: 'Себестоимость продаж (COGS)', value: `${formatN(t.cogs)} УЕ`, rule: 'Учётная стоимость только ПРОДАННЫХ в этом месяце ламп (метод средневзвешенной стоимости готового запаса: материал + 4 УЕ прямых за начатые лампы с учётом разнесённых затрат брака).' },
        { label: 'Валовая прибыль', value: `${formatN(t.grossProfit)} УЕ`, rule: 'Формула: выручка − себестоимость проданного (COGS).' },
        { label: 'Постоянные расходы (аренда и базовые платежи)', value: `${formatN(t.fixedExpense)} УЕ`, rule: 'Начисляются каждый месяц фиксированной суммой и не зависят от того, произвели вы 30 ламп или 100.' },
        { label: 'Реклама', value: `${formatN(t.adsBudget)} УЕ`, rule: 'Рекламный бюджет месяца списывается в расходы этого месяца полностью (не в стоимость запаса).' },
        { label: 'Обслуживание оборудования', value: `${formatN(t.maintenanceExpense)} УЕ`, rule: 'Расход услуги обслуживания месяца (0 УЕ без обслуживания; со скидкой события если была активна).' },
        { label: 'Обучение работников', value: `${formatN(t.trainingExpense)} УЕ`, rule: 'В модели расход на курс относится на месяц оплаты курса (100 или 0 УЕ), а эффект на брак начинается со следующего месяца — упрощение, явно подписанное в справке.' },
        { label: 'Прочие операционные расходы', value: `${formatN(round2(t.operatingExpenses - t.fixedExpense - t.adsBudget - t.maintenanceExpense - t.trainingExpense))} УЕ`, rule: 'Сюда входят расходы событий месяца, плата за отсрочку поставщика, скидка за быструю оплату уже выставленных счетов и потеря партии при 100% браке — с деталями в списке отчёта. Сумма всех операционных расходов: ' + formatN(t.operatingExpenses) + ' УЕ.' },
        { label: 'Операционная прибыль', value: `${formatN(t.operatingProfit)} УЕ`, rule: 'Формула: валовая прибыль − все операционные расходы месяца (постоянные + реклама + обслуживание + обучение + прочие операционные).' },
        { label: 'Проценты по займу', value: `${formatN(t.interestExpense)} УЕ`, rule: 'Только проценты (цена кредита) по частям графика, наступившим в этом месяце. Возврат основного долга сюда НЕ входит!' },
        { label: 'Условный учебный налог', value: `${formatN(t.tax)} УЕ`, rule: `Правило упрощения: ставка ${Math.round(t.taxRate * 100)} % от положительной прибыли до налога (${formatN(t.profitBeforeTax)} УЕ), при убытке — 0 УЕ (G.4). Не реальный налоговый режим.` },
        { label: 'Чистый результат периода', value: `${t.netResult >= 0 ? '+' : ''}${formatN(t.netResult)} УЕ`, rule: 'Формула: прибыль до условного налога − условный налог (или чистый убыток без налога при отрицательной прибыли до налога).' },
      ],
    },
    {
      id: 'production', title: 'Производство и запас',
      rows: [
        { label: 'План производства и максимум месяца', value: `план ${t.plannedProduction} / предел месяца ${t.maxFromResources} шт.`, rule: `Доступная мощность мощностью оборудования: ${t.effectiveCapacity} шт., по сырью доступному к партии: ${t.maxByMaterial} шт., по рабочей силе: ${t.laborCapacity} шт. Факт не может быть выше мощности и сырья!` },
        { label: 'Фактически начато', value: `${t.started} ламп`, rule: 'min(план производства, доступная мощность, floor(доступное сырьё / расход на лампу), рабочая сила).' },
        { label: 'Сырьё: остаток и расход на партию', value: `начато сырья ${t.rawKitsStart} + прибыло ${t.arrivingFromPastTransitKits + t.purchaseArrivingNewKits} − израсходовано ${t.rawKitsUsed} = остаток ${t.rawKitsEnd} компл.`, rule: `Расход сырья — 1 комплект на одну начатую лампу. На складе после производства учётная стоимость остатка ${formatN(t.rawInventoryValueEnd)} УЕ. Брак тоже уже забрал своё сырьё — это закономерно.` },
        { label: 'Брак и стоимость годных', value: `брак ${t.defects} шт. (${t.defectPercentText}), годных ${t.goodProduced} шт.`, rule: `Стоимость партии (${formatN(t.batchCostTotal)} УЕ = ${formatN(t.materialCostUsed)} сырьё + ${formatN(t.directCostTotal)} прямые выплаты) ${t.goodProduced > 0 ? `распределяется на ${t.goodProduced} годных ламп (средняя стоимость годной партии ≈ ${formatN(t.avgBatchUnitCost || (t.goodProduced ? round2(t.batchCostTotal / t.goodProduced) : 0))} УЕ)` : 'при 0 годных списывается потерей партии в расходы месяца (строка «Убыток партии»), не оставаясь в запасе'}. Утилизация брака — 0 УЕ.` },
        { label: 'Готовые лампы на складе в конце', value: `${t.fgQtyEnd} шт. (стоимость ${formatN(t.fgValueEnd)} УЕ)`, rule: 'Остаток ГП = старый запас + годные новой партии − фактически проданные. Эти лампы можно продать в следующем месяце без нового выпуска, но потратить как деньги их стоимость нельзя.' },
        { label: 'Состояние оборудования и качество', value: `оборудование ${Math.round(t.equipmentConditionEnd)} / 100, качество ${Math.round(t.qualityScoreEnd)} / 100`, rule: `Конец месяца: состояние оборудования меняется от обслуживания (+15 перед партией) и износа (−4 за месяц) и карточек; качество растёт при фактическом браке ниже базовых ${t.baseDefectPercent ?? 4}% (+2) и падает при браке выше 8% (−3).` },
      ],
    },
    {
      id: 'debt', title: 'Долг и обязательства',
      rows: [
        { label: 'Остаток основного долга по займам', value: `${formatN(t.principalDebtEnd)} УЕ`, rule: 'Сумма ещё не погашенных частей основного долга по всем активным займам. Если займов нет — 0 УЕ («Займов нет»).' },
        { label: 'Открытые бизнес-счета к оплате (AP)', value: `${formatN(t.apEndSum)} УЕ`, rule: 'Неоплаченные счета поставщикам и по другим выставленным обязательствам (включая перенесённые на будущие месяцы сроки). Их выплата позже не списывает прибыль повторно.' },
        { label: 'Ожидает от клиентов (AR)', value: `${formatN(t.arEndSum)} УЕ`, rule: 'Открытые счета покупателей: срок оплаты смотрите в «Платежном календаре». Перенос срока меняет только дату получения, а не сумму.' },
      ],
    },
    {
      id: 'review', title: 'Разбор решения',
      rows: [],
      customNotes: true,
    },
  ];
}

function buildDecisionsReview(t) {
  const out = [];
  out.push({
    area: 'Цена и спрос',
    note: `Ваша цена ${formatN(t.price)} УЕ (базовая ориентировочная ${formatN(t.basePrice)} УЕ) дала ценовой множитель ${formatMultRu(t.priceMultiplier)}.${t.competitorReferencePrice ? ` Учтите событие конкурента: точка сравнения рыночной цены была ${formatN(t.marketReferencePrice)} УЕ.` : ''} Спрос с учётом качества (${formatMultRu(t.qualityMultiplier)}), репутации (${formatMultRu(t.reputationMultiplier)}) и рекламы ${formatN(t.adsBudget)} УЕ (множитель ${formatMultRu(t.adsMultiplier)}) дал факт ${t.demandRealized} шт. внутри диапазона ${t.demandLow}–${t.demandHigh}. Продать больше и заработать больше — разные цели (8.2).`,
  });
  out.push({
    area: 'Выпуск против продаж',
    note: t.goodProduced > t.sold
      ? `Вы произвели ${t.goodProduced} годных ламп (плюс начальный остаток ${t.fgQtyStart}), а продали ${t.sold} шт.: ${t.fgQtyEnd} ламп остались лежать на складе. Их себестоимость (${formatN(t.fgValueEnd)} УЕ) не списана в убыток — она хранится в запасе, но ваша наличность в них «заморожена».`
      : (t.unmetDemand > 0
        ? `Вам хватило товара на ${t.sold} шт., но покупатели хотели больше (неудовлетворённый спрос рынка ${t.unmetDemand} шт.). Это упущенная возможность выручки, а не реальный минус по кассе.`
        : `Количество продаж (${t.sold}) и выпуск с учётом старого запаса сбалансированы: остаток готовых ламп в конце ${t.fgQtyEnd} шт.`),
  });
  out.push({
    area: 'Резерв и платежи',
    note: t.hasCashShortfall
      ? `Хотя часть рисков можно видеть заранее, на этот ход не хватило ${formatN(t.cashShortfall)} УЕ на счета. Это повод разобрать календарь поступлений и запасов, а не оценивать вас лично (11.2).`
      : `На текущие счета месяца хватило наличных денег: после расчёта на счету ${formatN(t.cashEnd)} УЕ (из них метка резерва ${formatN(t.reserveEnd)} УЕ).${t.maintenanceTaken ? ` Вы выбрали обслуживание — оно сократило риск износа и влияло на брак этой партии.` : (t.trainingTakenThisMonth ? ` Вы инвестировали в обучение — снижение брака подействует со следующего месяца.` : '')}`,
  });
  return out;
}

function formatMultRu(m) {
  return (Math.round((m || 1) * 100) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function reflectionQuestionForMonth(m) {
  const bank = {
    1: 'Что в итогах первого месяца оказалось самым большим сюрпризом: разница между произведённым и проданным количеством или сроки получения денег?',
    2: 'Что выгоднее для мастерской в этой ситуации: распродать остаток со склада или выпустить новую партию — и какой из запасов сейчас легче превратить в деньги?',
    3: 'Если выручка хорошая, а денег всё равно не хватает — какие счета можно сдвинуть по сроку без вреда для производства?',
    4: 'Что вам важнее сохранить на ближайшие два месяца — крупную защитную метку резерва или свободные деньги для рекламы и обслуживания, и какой риск вы готовы принять?',
    5: 'Если бы вы не брали займ, какой план без него позволил бы пройти месяц — и чему обошлись бы проценты по займу по сравнению с ростом продаж?',
    6: 'Какой один показатель (деньги, резерв, долг, запас, брак или репутация) вы бы проверяли в первую очередь накануне сложного месяца и почему?',
  };
  return bank[m] || 'Какое предположение в вашем плане больше всего отличалось от реального факта и что бы вы проверили до нажатия «Завершить месяц» в следующий раз?';
}
