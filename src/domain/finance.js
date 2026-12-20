// @ts-check
/**
 * Чистая финансовая модель (раздел 7, G.2, J.4, J.6–J.11).
 * Единый метод запасов: средневзвешенная стоимость готовой продукции.
 * Внутри денежные суммы округляются до 0,01 УЕ; снятие метки резерва не создаёт денег;
 * погашение основного долга не попадает в расходы прибыли.
 */
import { clamp, round2 } from './math.js';

/**
 * Списание COGS методом средневзвешенной стоимости из пула готового запаса.
 * Если продаётся весь доступный остаток, списывается вся его стоимость (без остатка пыли).
 *
 * @param {object} params
 * @param {number} params.poolQty — ламп доступно к продаже (старый запас + годный выпуск месяца).
 * @param {number} params.poolValue — их учётная стоимость, УЕ.
 * @param {number} params.requestedSales — сколько хочет купить рынок (спрос), шт.
 * @returns {{sold: number, cogs: number, fgEndQty: number, fgEndValue: number, avgUnitCost: number, unmetDemand: number}}
 */
export function sellFromFinishedPool(params) {
  const poolQty = Math.max(0, Math.floor(params.poolQty || 0));
  const poolValue = round2(Math.max(0, params.poolValue || 0));
  const demand = Math.max(0, Math.floor(params.requestedSales || 0));
  const sold = Math.min(demand, poolQty);
  const fgEndQty = poolQty - sold;
  let cogs = 0;
  if (sold > 0) {
    cogs = sold === poolQty ? poolValue : round2(sold * (poolValue / poolQty));
  }
  const fgEndValue = fgEndQty === 0 ? 0 : round2(poolValue - cogs);
  const avgUnitCost = poolQty > 0 ? poolValue / poolQty : 0;
  return { sold, cogs, fgEndQty, fgEndValue, avgUnitCost, unmetDemand: Math.max(0, demand - sold) };
}

/**
 * Расчёт прибыли по единой последовательности 7.5.
 * Прямая производственная выплата (4 УЕ на начатую лампу) сюда отдельно НЕ передаётся как расход зарплаты —
 * она уже входит в COGS проданного товара и стоимость готового запаса через computeProductionBatch.
 *
 * @param {object} params
 * @param {number} params.revenue
 * @param {number} params.cogs
 * @param {number} [params.fixedExpense]
 * @param {number} [params.adsExpense]
 * @param {number} [params.maintenanceExpense]
 * @param {number} [params.trainingExpense]
 * @param {number} [params.otherOperatingExpense] — прочие начисленные операционные расходы (ремонт события, скидка за раннюю оплату и др.)
 * @param {number} [params.batchLossExpense] — потеря партии при отсутствии годного выпуска
 * @param {number} [params.interestExpense] — проценты, начисленные за этот месяц по займам (НЕ погашение тела)
 * @param {number} [params.taxRate] — доля, например 0,05; 0 отключает налог (G.4)
 * @param {number} [params.priorUnpaidInterestExpense] — 0 по умолчанию (проценты прошлых месяцев уже учтены)
 */
export function computeProfitTotals(params) {
  const revenue = round2(params.revenue);
  const cogs = round2(params.cogs);
  const fixedExpense = round2(params.fixedExpense || 0);
  const adsExpense = round2(params.adsExpense || 0);
  const maintenanceExpense = round2(params.maintenanceExpense || 0);
  const trainingExpense = round2(params.trainingExpense || 0);
  const otherOperatingExpense = round2(params.otherOperatingExpense || 0);
  const batchLossExpense = round2(params.batchLossExpense || 0);
  const interestExpense = round2(params.interestExpense || 0);
  const taxRate = Math.max(0, params.taxRate || 0);

  const grossProfit = round2(revenue - cogs);
  const operatingExpenses = round2(fixedExpense + adsExpense + maintenanceExpense + trainingExpense + otherOperatingExpense + batchLossExpense);
  const operatingProfit = round2(grossProfit - operatingExpenses);
  const profitBeforeTax = round2(operatingProfit - interestExpense);
  const tax = profitBeforeTax > 0 ? round2(profitBeforeTax * taxRate) : 0;
  const netResult = round2(profitBeforeTax - tax);

  return {
    revenue,
    cogs,
    grossProfit,
    expenses: { fixedExpense, adsExpense, maintenanceExpense, trainingExpense, otherOperatingExpense, batchLossExpense },
    operatingExpenses,
    operatingProfit,
    interestExpense,
    profitBeforeTax,
    taxRate,
    tax,
    netResult,
  };
}

/**
 * Проверка одной денежной закупки сырья без изменения прибыли (J.4, 7.6).
 * @param {object} state — фрагмент состояния {cashBalance, rawMaterials, rawInventoryValue}
 * @param {number} quantity — куплено комплектов (поступило на склад сразу)
 * @param {number} unitPrice — цена комплекта в УЕ
 * @param {'immediate'|'credit-1m'} paymentMode — способ оплаты
 * @returns {{cashBalance: number, rawMaterials: number, rawInventoryValue: number, amountSpentNow: number, newPayableAmount: number, dueMonthOffset: number, profitExpenseAddedNow: number}}
 */
export function applyRawPurchaseAccounting(state, quantity, unitPrice, paymentMode = 'immediate') {
  const qty = Math.max(0, Math.floor(quantity || 0));
  const totalCost = round2(qty * unitPrice);
  const isCredit = paymentMode === 'credit-1m';
  // Сумма счетов поставщику = то, что не заплачено деньгами сразу (всё при отсрочке, остаток при нехватке наличных).
  const paidFromCashNow = isCredit ? 0 : Math.min(round2(Math.max(0, state.cashBalance)), totalCost);
  const owedToSupplier = round2(totalCost - paidFromCashNow);
  return {
    cashBalance: round2(state.cashBalance - paidFromCashNow),
    rawMaterials: state.rawMaterials + qty,
    rawInventoryValue: round2(state.rawInventoryValue + totalCost),
    paidFromCashNow,
    amountDueNow: paidFromCashNow,
    newPayableAmount: owedToSupplier,
    dueMonthOffset: isCredit ? 1 : 0,
    profitExpenseAddedNow: 0, // прибыль уменьшится через COGS только при продаже ламп!
  };
}

/**
 * Сумма открытой дебиторской задолженности (только реальные записи массива, N.1/G.2).
 * @param {Array<{amount: number}>} receivables
 */
export function sumReceivables(receivables) {
  return round2((receivables || []).reduce((acc, r) => acc + (Number(r.amount) || 0), 0));
}

/**
 * Сумма открытой кредиторской задолженности (записи массива payables, без основного долга займа).
 * @param {Array<{amount: number}>} payables
 */
export function sumPayables(payables) {
  return round2((payables || []).reduce((acc, p) => acc + (Number(p.amount) || 0), 0));
}

/**
 * Остаток основного долга по активным займам (первично считается по частям графика).
 * @param {Array<{status: string, principalRemaining?: number, installments?: Array<{plannedPrincipal: number, principalPaid: number}>}>} debtAccounts
 */
export function sumPrincipalDebt(debtAccounts) {
  let total = 0;
  for (const acc of debtAccounts || []) {
    if (acc.status === 'paid') continue;
    if (Array.isArray(acc.installments)) {
      const rem = acc.installments.reduce((s, it) => s + Math.max(0, round2(it.plannedPrincipal - it.principalPaid)), 0);
      total = round2(total + rem);
    } else {
      total = round2(total + (acc.principalRemaining || 0));
    }
  }
  return total;
}

/**
 * Представление резерва и доступного для планирования бюджета (7.7, J.9).
 * Никогда не складывает деньги с резервом как два разных поступления.
 */
export function computeReserveView(cashBalance, reserveBalance) {
  const cash = round2(Math.max(0, cashBalance || 0));
  const res = round2(clamp(0, cash, reserveBalance || 0));
  return {
    cashBalance: cash,
    reserveBalance: res,
    availableForPlanning: round2(Math.max(0, cash - res)),
  };
}

/**
 * Снятие защитной метки резерва (перевод части денег из «в резерве» в «доступно»).
 * Общая сумма денег cashBalance НЕ изменяется ни на копейку (7.7, J.9)!
 *
 * @param {{cashBalance: number, reserveBalance: number}} state
 * @param {number} requestedAmount — сколько УЕ из резерва игрок явно решает использовать (снять метку)
 */
export function releaseReserve(state, requestedAmount) {
  const viewBefore = computeReserveView(state.cashBalance, state.reserveBalance);
  const released = round2(clamp(0, viewBefore.reserveBalance, requestedAmount || 0));
  const newReserve = round2(viewBefore.reserveBalance - released);
  const viewAfter = computeReserveView(viewBefore.cashBalance, newReserve);
  return {
    cashBalance: viewAfter.cashBalance,       // не изменилось!
    reserveBalance: viewAfter.reserveBalance, // стало меньше ровно на released
    released,                                 // сумма, выведенная из-под защиты резерва
    availableForPlanning: viewAfter.availableForPlanning,
  };
}

/**
 * Учебная сводка «Финансовое положение» (НЕ полный бухгалтерский баланс — 7.10, Прил. A).
 * Оборудование по остаточной стоимости не моделируется (амортизация отсутствует в MVP).
 */
export function computeFinancialPosition(game, initialCapital = 2800) {
  const cash = round2(game.cashBalance || 0);
  const ar = sumReceivables(game.receivables);
  const rawV = round2(game.rawInventoryValue || 0);
  const fgV = round2(game.finishedInventoryValue || 0);
  const ap = sumPayables(game.payables);
  const debt = sumPrincipalDebt(game.debtAccounts);
  const resourcesSum = round2(cash + ar + rawV + fgV);
  const obligationsSum = round2(ap + debt);
  const netPosition = round2(resourcesSum - obligationsSum);
  return {
    cash,
    receivables: ar,
    rawInventoryValue: rawV,
    finishedInventoryValue: fgV,
    resourcesSum,
    payables: ap,
    principalDebt: debt,
    obligationsSum,
    netPosition,
    initialOwnerCapital: round2(initialCapital),
    ownerContributions: round2(game.ownerContributions || 0),
    note: 'Учебная сводка «Финансовое положение», а не бухгалтерская отчётность: оборудование в остаточной оценке и амортизация в модели не учитываются.',
  };
}

/**
 * Построение графика займа с равным погашением основного долга (7.8, J.8, F.6).
 * Месяц взятия (`takenMonth`) — получение денег; первый платёж приходится на `takenMonth + 1`
 * (через 1 месяц после получения). Если нужен контрольный сдвиг (например takenMonth = 0 → платежи в месяцы 1, 2, 3),
 * он полностью определяется переданным takenMonth и виден в каждой строке dueMonth.
 * Проценты простые по плановому остатку тела начала месяца платежа — сумма процентов не растёт от просрочки процентов,
 * основной долг не прощается и не исчезает.
 */
export function buildLoanSchedule(params) {
  const amount = round2(params.amount ?? 600);
  const termMonths = Math.floor(params.termMonths ?? 3);
  const monthlyRate = params.monthlyRate ?? 0.02;
  const takenMonth = Math.floor(params.takenMonth ?? 1);
  if (termMonths < 1) throw new Error('INVALID_LOAN_TERM: срок займа не может быть меньше 1 месяца');
  if (amount <= 0) throw new Error('INVALID_LOAN_AMOUNT: сумма займа должна быть положительной');

  const installments = [];
  const basePrincipal = round2(amount / termMonths);
  let remaining = amount;
  for (let k = 1; k <= termMonths; k++) {
    const plannedPrincipal = k === termMonths ? round2(remaining) : round2(basePrincipal);
    const openingPrincipal = round2(remaining);
    const plannedInterest = round2(openingPrincipal * monthlyRate);
    installments.push({
      index: k,                       // порядковый номер взноса (1-й, 2-й, 3-й)
      dueMonth: takenMonth + k,       // месяц платежа (через k месяцев после взятия)
      openingPrincipal,               // плановый остаток основного долга до платежа
      plannedPrincipal,               // плановая часть основного долга (последняя забирает остаток — 7.8)
      plannedInterest,                // проценты = остаток × ставка (12, 8, 4)
      plannedTotal: round2(plannedPrincipal + plannedInterest), // 212, 208, 204
      principalPaid: 0,               // сколько основного долга реально оплачено по этой части
      status: 'scheduled',            // scheduled | partial | paid — синхронизируется по principalPaid
    });
    remaining = round2(remaining - plannedPrincipal);
  }
  const totalInterest = round2(installments.reduce((s, i) => s + i.plannedInterest, 0));
  return {
    installments,
    principalTotal: amount,
    totalInterest,
    totalPayments: round2(amount + totalInterest),
    monthlyRate,
    termMonths,
    takenMonth,
    firstPaymentMonth: installments[0].dueMonth,
    lastPaymentMonth: installments[installments.length - 1].dueMonth,
  };
}

/**
 * Взнос по основному долгу, наступающий к оплате в месяц currentMonth (включая просроченные прошлых месяцев).
 * @param {object} account — объект займа в game.debtAccounts
 * @param {number} currentMonth
 */
export function principalDueForMonth(account, currentMonth) {
  let sum = 0;
  for (const it of account.installments || []) {
    if (it.dueMonth <= currentMonth) {
      sum = round2(sum + Math.max(0, it.plannedPrincipal - it.principalPaid));
    }
  }
  return sum;
}

/**
 * Взнос процентов, начисляемый в прибыль и выставляемый в счета месяца currentMonth.
 * Проценты учитываются один раз — в месяц, в котором они начислены по графику (dueMonth === currentMonth).
 */
export function interestDueForMonth(account, currentMonth) {
  let sum = 0;
  for (const it of account.installments || []) {
    if (it.dueMonth === currentMonth) {
      sum = round2(sum + it.plannedInterest);
    }
  }
  return sum;
}

/**
 * Применение фактической денежной выплаты по основному долгу к конкретной части графика (без изменения прибыли).
 * Возвращает новый объект займа (не мутирует входной).
 */
export function payLoanPrincipal(account, installmentIndex, amountToPay) {
  const next = JSON.parse(JSON.stringify(account));
  let principalToPay = Math.max(0, round2(amountToPay || 0));
  const target = next.installments.find(it => it.index === installmentIndex);
  if (target && principalToPay > 0) {
    const open = round2(target.plannedPrincipal - target.principalPaid);
    const pay = Math.min(open, principalToPay);
    target.principalPaid = round2(target.principalPaid + pay);
    target.status = target.principalPaid >= target.plannedPrincipal - 1e-9 ? 'paid' : 'partial';
    principalToPay = round2(principalToPay - pay);
  }
  // Если сумма передана большей остатка конкретной части, остаток направляется на следующие наступившие части по порядку.
  if (principalToPay > 0) {
    const sorted = [...next.installments].sort((a, b) => a.dueMonth - b.dueMonth || a.index - b.index);
    for (const it of sorted) {
      if (principalToPay <= 0) break;
      const open = round2(it.plannedPrincipal - it.principalPaid);
      if (open <= 0) continue;
      const pay = Math.min(open, principalToPay);
      it.principalPaid = round2(it.principalPaid + pay);
      it.status = it.principalPaid >= it.plannedPrincipal - 1e-9 ? 'paid' : 'partial';
      principalToPay = round2(principalToPay - pay);
    }
  }
  next.principalRemaining = round2(next.installments.reduce((s, it) => s + Math.max(0, it.plannedPrincipal - it.principalPaid), 0));
  next.status = next.principalRemaining <= 0 ? 'paid' : 'active';
  return next;
}
