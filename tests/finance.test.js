import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sellFromFinishedPool, computeProfitTotals, applyRawPurchaseAccounting,
  sumReceivables, sumPayables, sumPrincipalDebt, computeReserveView, releaseReserve,
  computeFinancialPosition, buildLoanSchedule, principalDueForMonth, interestDueForMonth, payLoanPrincipal,
} from '../src/domain/finance.js';
import { computeProductionBatch } from '../src/domain/production.js';
import { createBaseConfig } from '../src/scenarios/baseConfig.js';
import { getEngineExamples } from '../src/content/examples.js';

test('7.4 и J.1 продажи, выручка, COGS и остаток запаса (средневзвешенная стоимость)', () => {
  const r = sellFromFinishedPool({ poolQty: 50, poolValue: 450, requestedSales: 40 }); // 50 ламп по 9
  assert.equal(r.sold, 40);
  assert.equal(r.cogs, 360); // 40 * 9
  assert.equal(r.fgEndQty, 10); // J.1: 50 - 40 = 10
  assert.equal(r.fgEndValue, 90); // 10 * 9
  assert.equal(r.unmetDemand, 0);

  const more = sellFromFinishedPool({ poolQty: 50, poolValue: 500, requestedSales: 70 });
  assert.equal(more.sold, 50); // не выше наличия J.1
  assert.equal(more.cogs, 500);
  assert.equal(more.fgEndQty, 0);
  assert.equal(more.fgEndValue, 0);
  assert.equal(more.unmetDemand, 20); // неудовлетворённый спрос отдельно, запас не отрицательный
});

test('J.2 нулевые продажи: выручка и COGS 0, склад остаётся 30, постоянные снижают прибыль', () => {
  const sale = sellFromFinishedPool({ poolQty: 30, poolValue: 270, requestedSales: 0 });
  assert.equal(sale.sold, 0);
  assert.equal(sale.cogs, 0);
  assert.equal(sale.fgEndQty, 30);
  assert.equal(sale.fgEndValue, 270);
  const p = computeProfitTotals({ revenue: 0, cogs: 0, fixedExpense: 350, taxRate: 0.05 });
  assert.equal(p.revenue, 0);
  assert.equal(p.grossProfit, 0);
  assert.equal(p.operatingProfit, -350);
  assert.equal(p.profitBeforeTax, -350);
  assert.equal(p.tax, 0);
  assert.equal(p.netResult, -350); // убыток законен, запас остаётся положительным
});

test('J.10 пример прибыли и кассового потока: продажа 10 из готового запаса по 9 (profit 60, поток +90, разница +30)', () => {
  // Тест по J.10 выключает игровой налог (разрешено G.4), чтобы сравнить с числами контрольного примера без налога.
  const sale = sellFromFinishedPool({ poolQty: 10, poolValue: 90, requestedSales: 10 });
  assert.equal(sale.cogs, 90);
  const p = computeProfitTotals({ revenue: 200, cogs: sale.cogs, fixedExpense: 50, taxRate: 0 });
  assert.equal(p.revenue, 200);
  assert.equal(p.grossProfit, 110);
  assert.equal(p.operatingProfit, 60);
  const cashInNow = 140; // 70% от 200
  const paidOut = 50;    // постоянные сейчас
  const cashChange = cashInNow - paidOut;
  assert.equal(cashChange, 90);
  assert.equal(cashChange - p.netResult, 30); // разница ровно +30
  // С проверкой сверки учебного финположения: было cash 1000 + FG 90 = 1090, стало cash 1090 + AR 60 + FG 0 = 1150 (+60 = результат)
  const beforePos = 1000 + 90;
  assert.equal((1000 + cashChange) + (200 - cashInNow) + sale.fgEndValue - beforePos, p.netResult);
});

test('J.11 условный налог: 100 → 5 и 95; -100 → 0 и -100', () => {
  const plus = computeProfitTotals({ revenue: 200, cogs: 0, fixedExpense: 100, taxRate: 0.05 });
  assert.equal(plus.profitBeforeTax, 100);
  assert.equal(plus.tax, 5);
  assert.equal(plus.netResult, 95);
  const minus = computeProfitTotals({ revenue: 0, cogs: 0, fixedExpense: 100, taxRate: 0.05 });
  assert.equal(minus.profitBeforeTax, -100);
  assert.equal(minus.tax, 0);
  assert.equal(minus.netResult, -100);
});

test('7.5 формула операционной прибыли: валовая − постоянные − реклама − обслуживание − прочие, тело займа не входит', () => {
  const p = computeProfitTotals({
    revenue: 2000, cogs: 900, fixedExpense: 350, adsExpense: 50, maintenanceExpense: 80,
    trainingExpense: 0, otherOperatingExpense: 20, interestExpense: 12, taxRate: 0.05,
  });
  assert.equal(p.grossProfit, 1100);
  assert.equal(p.operatingExpenses, 500); // 350+50+80+20 (обучение 0)
  assert.equal(p.operatingProfit, 600);
  assert.equal(p.profitBeforeTax, 588); // 600 - 12 процентов (200 основного долга сюда не передано и не входит)
  assert.equal(p.tax, 29.4);
  assert.equal(p.netResult, 558.6);
});

test('J.4 покупка сырья 20 × 5 при деньгах 1000: сразу vs отсрочка, прибыль не меняется сразу', () => {
  const imm = applyRawPurchaseAccounting({ cashBalance: 1000, rawMaterials: 0, rawInventoryValue: 0 }, 20, 5, 'immediate');
  assert.equal(imm.cashBalance, 900);
  assert.equal(imm.rawMaterials, 20);
  assert.equal(imm.rawInventoryValue, 100);
  assert.equal(imm.profitExpenseAddedNow, 0);
  assert.equal(imm.newPayableAmount, 0);

  const cred = applyRawPurchaseAccounting({ cashBalance: 1000, rawMaterials: 0, rawInventoryValue: 0 }, 20, 5, 'credit-1m');
  assert.equal(cred.cashBalance, 1000); // деньги НЕ изменились
  assert.equal(cred.rawMaterials, 20);  // сырьё прибавилось
  assert.equal(cred.newPayableAmount, 100); // кредиторка выросла на 100
  assert.equal(cred.profitExpenseAddedNow, 0);
});

test('7.8 и J.8 график займа 600 на 3 мес. под 2%: 212, 208, 204, сумма процентов 24, остаток 400→200→0', () => {
  // takenMonth = 0 → месяцы платежей 1, 2, 3, как в J.8; получение займа в месяце 0 даёт +600 денег и +600 долга
  const sch = buildLoanSchedule({ amount: 600, termMonths: 3, monthlyRate: 0.02, takenMonth: 0 });
  assert.deepEqual(sch.installments.map(i => i.plannedTotal), [212, 208, 204]);
  assert.deepEqual(sch.installments.map(i => i.plannedPrincipal), [200, 200, 200]);
  assert.deepEqual(sch.installments.map(i => i.plannedInterest), [12, 8, 4]);
  assert.equal(sch.totalInterest, 24);
  assert.equal(sch.totalPayments, 624);

  let account = { id: 'loan-test', status: 'active', principalRemaining: 600, installments: sch.installments };
  assert.equal(account.principalRemaining, 600);
  assert.equal(sumPrincipalDebt([account]), 600);

  // Месяц 1 платежей
  assert.equal(interestDueForMonth(account, 1), 12);
  assert.equal(principalDueForMonth(account, 1), 200);
  account = payLoanPrincipal(account, 1, 200);
  assert.equal(account.principalRemaining, 400);
  assert.equal(account.status, 'active');

  // Месяц 2 платежей
  assert.equal(interestDueForMonth(account, 2), 8);
  account = payLoanPrincipal(account, 2, 200);
  assert.equal(account.principalRemaining, 200);

  // Месяц 3 платежей
  assert.equal(interestDueForMonth(account, 3), 4);
  account = payLoanPrincipal(account, 3, 200);
  assert.equal(account.principalRemaining, 0);
  assert.equal(account.status, 'paid');
  assert.equal(sumPrincipalDebt([account]), 0);

  // Правило 7.8 о невозможности дробного остатка: сумма 650 на 3 месяца — последний платёж забирает остаток
  const odd = buildLoanSchedule({ amount: 650, termMonths: 3, monthlyRate: 0.02, takenMonth: 0 });
  assert.equal(odd.installments.reduce((s, i) => s + i.plannedPrincipal, 0), 650);
  assert.equal(odd.installments[0].plannedPrincipal, odd.installments[1].plannedPrincipal);
  assert.throws(() => buildLoanSchedule({ amount: 600, termMonths: 0, monthlyRate: 0.02, takenMonth: 1 }), /INVALID_LOAN_TERM/);
});

test('7.8 при задержке платежа основной долг не исчезает, прошлые взносы переносятся в dueMonth<=current', () => {
  const sch = buildLoanSchedule({ amount: 600, termMonths: 3, monthlyRate: 0.02, takenMonth: 0 });
  let account = { id: 'loan-late', status: 'active', principalRemaining: 600, installments: sch.installments };
  account = payLoanPrincipal(account, 1, 50); // заплатили только 50 вместо 200
  assert.equal(account.principalRemaining, 550);
  assert.equal(principalDueForMonth(account, 2), 350); // остаток прошлого взноса 150 + текущий взнос 200
});

test('J.9 резерв 200 внутри денег 500 → доступно 300; снятие 50 даёт резерв 150 и доступно 350 без роста денег', () => {
  const before = computeReserveView(500, 200);
  assert.equal(before.cashBalance, 500);
  assert.equal(before.availableForPlanning, 300);
  const after = releaseReserve({ cashBalance: 500, reserveBalance: 200 }, 50);
  assert.equal(after.cashBalance, 500); // деньги НЕ выросли!
  assert.equal(after.reserveBalance, 150);
  assert.equal(after.availableForPlanning, 350);
  // При нулевом резерве не снимается больше наличия; при деньгах 0 резерв не бывает положительным
  assert.equal(releaseReserve({ cashBalance: 0, reserveBalance: 0 }, 100).reserveBalance, 0);
  assert.equal(computeReserveView(0, 50).reserveBalance, 0);
});

test('7.9 и G.2 суммы AR и AP совпадают со списками открытых счетов (никаких параллельных несогласованных полей)', () => {
  const rec = [{ id: 'r1', amount: 100.5 }, { id: 'r2', amount: 199.5 }];
  const pay = [{ id: 'p1', amount: 80 }, { id: 'p2', amount: 20 }];
  assert.equal(sumReceivables(rec), 300);
  assert.equal(sumPayables(pay), 100);
  const pos = computeFinancialPosition({
    cashBalance: 1000, receivables: rec, rawInventoryValue: 200, finishedInventoryValue: 300,
    payables: pay, debtAccounts: [], rawMaterials: 40, finishedGoods: 33,
  });
  assert.equal(pos.netPosition, 1000 + 300 + 200 + 300 - 100);
});

test('Многопартийный учёт по средневзвешенной: производство двух партий и продажа не создают расхождения', () => {
  const cfg = { ...createBaseConfig().production, baseDefectRate: 0 };
  // Партия 1: 10 ламп из сырья по 5 + 4 прямых = 90 УЕ
  const p1 = computeProductionBatch({
    rawKitsBefore: 20, rawValueBefore: 100, fgQtyBefore: 0, fgValueBefore: 0,
    requestedProduction: 10, effectiveCapacity: 100, laborCapacity: 100, equipmentCondition: 80, trainingLevel: 0,
  }, cfg);
  assert.equal(p1.fgAddedValue, 90);
  // Докупили 10 компл. сырья по 6 УЕ (новая цена от события! Старый остаток сырья был по 5 — средняя становится между 5 и 6)
  const rawQty = p1.rawKitsAfter + 10;
  const rawVal = p1.rawValueAfter + 60;
  const p2 = computeProductionBatch({
    rawKitsBefore: rawQty, rawValueBefore: rawVal, fgQtyBefore: p1.goodProduced, fgValueBefore: p1.fgAddedValue,
    requestedProduction: 10, effectiveCapacity: 100, laborCapacity: 100, equipmentCondition: 80, trainingLevel: 0,
  }, cfg);
  // В пуле FG: 10 старых за 90 УЕ + 10 новых (материал со средней стоимостью сырья + 4 прямых)
  assert.ok(p2.rawValueAfter > 0 || p2.rawKitsAfter >= 0);
  const soldAllOldPlusHalf = sellFromFinishedPool({
    poolQty: p1.goodProduced + p2.goodProduced,
    poolValue: p1.fgAddedValue + p2.fgAddedValue,
    requestedSales: 15,
  });
  assert.equal(soldAllOldPlusHalf.sold, 15);
  assert.ok(Math.abs((soldAllOldPlusHalf.cogs + soldAllOldPlusHalf.fgEndValue) - (p1.fgAddedValue + p2.fgAddedValue)) < 0.001);
  assert.equal(soldAllOldPlusHalf.fgEndQty, 5);
});

test('7.11 все восемь числовых примеров для справочника присутствуют, вычислены движком и содержат УЕ и шаги', () => {
  const examples = getEngineExamples();
  assert.equal(examples.length, 8);
  const expectedKinds = [
    'выручка и себестоимость',
    'продажа с отсрочкой оплаты',
    'покупка материала и запас',
    'выплата кредита, где часть — проценты, часть — основной долг',
    'резерв как часть уже имеющихся денег',
    'кассовый разрыв при положительной прибыли',
    'падение спроса после повышения цены',
    'производство выше доступной мощности',
  ];
  for (const kind of expectedKinds) {
    assert.ok(examples.some(e => e.kind === kind), 'нет примера типа: ' + kind);
  }
  for (const e of examples) {
    assert.ok(e.title && e.lines.length >= 4 && e.takeaway, e.id);
    assert.ok(e.lines.join(' ').includes('УЕ'), 'нет УЕ в ' + e.id);
    assert.ok(!e.lines.join(' ').includes('NaN'));
  }
  const cr = examples.find(e => e.kind === 'кассовый разрыв при положительной прибыли');
  assert.ok(cr.lines.join(' ').includes('+190'));
  assert.ok(cr.lines.join(' ').includes('110 УЕ'));
});
