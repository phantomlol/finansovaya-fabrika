// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';

import { createBaseConfig } from '../src/scenarios/baseConfig.js';
import { sumPayables, sumPrincipalDebt } from '../src/domain/finance.js';
import { computeDemandForecast, reputationMultiplier } from '../src/domain/demand.js';
import { assertInvariants } from '../src/domain/invariants.js';
import {
  defaultDraftPlanForMonth, executeMonth, simulateMonth, advanceAfterMonthResult,
  computePaymentCalendar, computePositionSnapshot, computeCampaignSummary,
  createLoanAccountObject, formatN,
} from '../src/domain/resolveMonth.js';
import { validatePlanStructure } from '../src/domain/validatePlan.js';
import {
  RECOVERY_OPTION_IDS, DEFERRABLE_SUPPLIER_KINDS,
  computeRecoveryContext, previewRecoveryOption, applyRecoveryOption,
  listRecoveryOptions, finishRecovery, recoveryMonthNumber, recoveryCfg,
} from '../src/domain/recovery.js';

function deepClone(x) { return JSON.parse(JSON.stringify(x)); }

/** Настоящий законченный месяц 1 (без дефицита) — чтобы recovery-тесты опирались на реальный неизменяемый monthReports[0]. */
function realMonthOne() {
  const cfg = createBaseConfig();
  const g0 = {
    schemaVersion: 2, scenarioId: 'tutorial', gameMode: 'tutorial', monthIndex: 1, totalMonths: 6,
    phase: 'overview', ...createBaseConfig().start,
    debtAccounts: [], receivables: [], payables: [], incomingDeliveries: [],
    completedMonthIndices: [], resolvedTurnIds: [], processedTransactionIds: [], ownerContributions: 0,
    monthReports: [], journalEntries: [], recoveryRecords: [], trainingLevel: 0,
    rngSeed: 2026, rngStep: 0, initialCashSnapshot: cfg.start.cashBalance,
    toolsAvailable: cfg.tools,
  };
  const plan = { ...defaultDraftPlanForMonth(g0, cfg), price: 20, production: 60, purchaseRaw: 40, ads: 0, desiredReserve: 300 };
  const { report, nextGame } = executeMonth(g0, plan, cfg, { demandRoll: 0, activeEvents: [] });
  assert.equal(nextGame.phase, 'result');
  return { cfg, monthReport: report, gameAfterRealM1: nextGame };
}

/**
 * Контролируемое состояние экрана восстановления за месяц M=1 с настоящим monthReports[0] (для проверки неизменности отчётов).
 * Касса 100, в ней защищённый резерв 100; ГП 20 шт. на 180 УЕ (средняя 9 УЕ); сырьё 10 компл. на 50 УЕ.
 * Счета к оплате со сроком ≤ 1: сырьё 400 УЕ (можно переносить) + условный налог 30 УЕ (не переносится) = 430 УЕ.
 * Займ 600 УЕ (условно взят в месяце 0): наступившая часть тела в месяце 1 = 200 УЕ, всего основного долга 600 УЕ.
 * Значит: openDuePayablesSum = 430, loanPrincipalDue = 200, dueNowTotal = 630!
 */
function makeRecoveryState(cfg, monthReport, over = {}) {
  const g = {
    schemaVersion: 2, scenarioId: 'tutorial', gameMode: 'tutorial',
    monthIndex: 1, lastCompletedMonthIndex: 1, totalMonths: 6, phase: 'recovery',
    cashBalance: 100, reserveBalance: 100,
    rawMaterials: 10, rawInventoryValue: 50,
    finishedGoods: 20, finishedInventoryValue: 180,
    qualityScore: 50, equipmentCondition: 80, trainingLevel: 0, reputation: 70, materialPriceCurrent: 5,
    debtAccounts: [createLoanAccountObject(cfg, 0, 1)],
    receivables: [{ id: 'ar-ctrl-1', counterparty: 'Студия «Свет»', label: 'Счёт клиента со сроком в месяце 2', amount: 300, createdMonth: 1, revenueMonth: 1, dueMonth: 2 }],
    payables: [
      { id: 'ap-mat-rec', kind: 'materials', label: 'Счёт поставщика за сырьё (месяц 1)', amount: 400, createdMonth: 1, dueMonth: 1 },
      { id: 'ap-tax-rec', kind: 'tax', label: 'Условный налог месяца 1 (упрощение)', amount: 30, createdMonth: 1, dueMonth: 1 },
    ],
    incomingDeliveries: [], completedMonthIndices: [1], resolvedTurnIds: ['turn-rec-1'],
    processedTransactionIds: [], ownerContributions: 0,
    monthReports: [deepClone(monthReport)], journalEntries: [], recoveryRecords: [],
    recoveryContinueUsedMonths: [], reputationPenaltyAppliedMonths: [],
    rngSeed: 77, rngStep: 1, initialCashSnapshot: 2400,
    ...over,
  };
  assertInvariants(g, cfg);
  return g;
}

test('5.4 и J.15: реальный месяц с нехваткой переходит в recovery, касса не ниже 0, резерв ≤ кассы, автокредит не выдаётся, warning до хода не блокирует', () => {
  const cfg = createBaseConfig();
  const g0 = {
    schemaVersion: 2, scenarioId: 'tutorial', gameMode: 'tutorial', monthIndex: 1, totalMonths: 6,
    phase: 'overview', cashBalance: 400, reserveBalance: 300,
    rawMaterials: 0, rawInventoryValue: 0, finishedGoods: 0, finishedInventoryValue: 0,
    qualityScore: 50, equipmentCondition: 80, trainingLevel: 0, reputation: 70, materialPriceCurrent: 5,
    debtAccounts: [], receivables: [], payables: [], incomingDeliveries: [],
    completedMonthIndices: [], resolvedTurnIds: [], processedTransactionIds: [], ownerContributions: 0,
    monthReports: [], journalEntries: [], recoveryRecords: [], rngSeed: 11, rngStep: 0, initialCashSnapshot: 400,
  };
  // План: производства нет (production 0, ГП 0 → продаж и выручки 0!), закупка 60 компл. по 5 = 300 УЕ, реклама 100, резерв 300.
  // Счета месяца: сырьё 300 + постоянные 350 + реклама 100 = 750 УЕ. Деньги 400, защищены 300 → свободно 100 → недооплата 650 УЕ!
  const plan = { price: 20, production: 0, purchaseRaw: 60, ads: 100, desiredReserve: 300, maintenance: 0, training: 0, takeLoan: false };
  // Отдельно проверяем: выбор займа до открытия инструмента в сценарии — блокирующая ошибка по SPEC 5.3 (не молчаливый игнор):
  const earlyLoanCheck = validatePlanStructure(g0, { ...plan, takeLoan: true }, { activeEvents: [] }, cfg);
  assert.equal(earlyLoanCheck.ok, false, 'выбор недоступного в этом месяце займа блокирует подтверждение с объяснением');
  assert.ok(earlyLoanCheck.errors.some(e => e.field === 'takeLoan' || /заём/i.test(e.title)));

  const sim = simulateMonth(g0, plan, cfg, { activeEvents: [], demandRoll: 0 });
  assert.equal(sim.totals.hasCashShortfall, true);
  assert.equal(sim.totals.cashShortfall, 650);
  assert.equal(sim.totals.cashEnd, 300);
  assert.equal(sim.totals.revenue, 0);

  const chk = validatePlanStructure(g0, plan, { activeEvents: [], cashShortfallPreview: sim.totals.cashShortfall }, cfg);
  assert.ok(chk.warnings.some(w => w.code === 'cash-shortfall-risk' && w.blocksProgress === false));
  assert.ok(!chk.warnings.some(w => w.code === 'cash-shortfall-risk' && w.blocksProgress === true));

  const { report, nextGame } = executeMonth(g0, plan, cfg, { activeEvents: [], demandRoll: 0 });
  assert.equal(nextGame.phase, 'recovery');
  assert.equal(nextGame.cashBalance, 300);
  assert.equal(nextGame.reserveBalance, 300);
  assert.equal(nextGame.cashBalance >= 0, true);
  assert.equal(report.totals.cashShortfall, 650);
  assert.equal(sumPayables(nextGame.payables), 650);
  assert.equal(sumPrincipalDebt(nextGame.debtAccounts), 0, 'автокредит запрещён: takeLoan вне срока открытия не создаёт долг');
  assert.equal(nextGame.monthReports.length, 1);
  assert.ok(report.explanation.warnings.some(w => w.code === 'cash-shortfall' && w.title.includes('Нехватка')));
  assertInvariants(nextGame, cfg);
});

test('5.4: computeRecoveryContext и computePaymentCalendar показывают точный дефицит, срок, части и ближайшие поступления клиентов', () => {
  const { cfg, monthReport } = realMonthOne();
  const g = makeRecoveryState(cfg, monthReport);
  const ctx = computeRecoveryContext(g, cfg);
  assert.equal(ctx.monthIndex, 1);
  assert.equal(recoveryMonthNumber(g), 1);
  assert.equal(ctx.openDuePayablesSum, 430);
  assert.equal(ctx.loanPrincipalDue, 200);
  assert.equal(ctx.dueNowTotal, 630);
  assert.equal(ctx.remainingDeficitAfterAllCash, 530, '630 − вся касса 100');
  assert.equal(ctx.cashAboveReserve, 0);
  assert.equal(ctx.fgQty, 20);
  assert.equal(ctx.urgentUnitPrice, 17, '85% от базовой цены 20 УЕ');
  assert.equal(ctx.urgentDiscountPerUnit, 3);
  assert.equal(ctx.nextMonthArExpected, 300, 'реальный AR 300 УЕ на месяц 2 показан отдельно и не выдаётся за деньги сейчас');
  assert.equal(ctx.principalDebtTotal, 600);

  const cal = computePaymentCalendar(g, cfg);
  assert.equal(cal.periods.length, 4);
  assert.deepEqual(cal.periods.map(b => b.key), [0, 1, 2, 'later']);
  assert.ok(cal.periods[0].outflows.some(x => x.id === 'ap-mat-rec' && x.amount === 400));
  // Погашение тела займа в месяце 1 в календаре отдельно от процентов и подписано, что не расход прибыли:
  assert.ok(cal.periods[0].outflows.some(x => x.kind === 'loan-principal' && x.amount === 200 && /НЕ прибыль/.test(x.note)));
  assert.ok(cal.periods[1].inflows.some(x => x.id === 'ar-ctrl-1' && x.amount === 300));
  // Обязательства не спрятаны за безымянным «прочее»: у каждого исходящего есть содержательный label и сумма:
  for (const b of cal.periods) {
    for (const o of b.outflows) {
      assert.ok(typeof o.label === 'string' && o.label.length >= 8);
      assert.ok(Number.isFinite(o.amount) && o.amount > 0);
    }
  }
});

test('listRecoveryOptions и previewRecoveryOption: 4 объяснённых варианта с реальными preview-полями, ценой и причиной недоступности', () => {
  const { cfg, monthReport } = realMonthOne();
  const g = makeRecoveryState(cfg, monthReport);
  const list = listRecoveryOptions(g, cfg);
  assert.equal(list.length, 4);
  assert.deepEqual(list.map(x => x.id), RECOVERY_OPTION_IDS);
  for (const item of list) {
    assert.equal(typeof item.number, 'number');
    assert.ok(item.title.length > 10);
    assert.ok(item.summaryText.length > 30);
    assert.ok(item.costText.length > 15);
    assert.equal(typeof item.available, 'boolean');
    assert.ok(item.preview && typeof item.preview === 'object', `preview у ${item.id} должен быть объектом`);
    assert.ok(Array.isArray(item.linkedTerms) && item.linkedTerms.length >= 2);
    if (item.available) assert.equal(item.disabledReason, null);
    else assert.equal(typeof item.disabledReason, 'string');
  }
  assert.equal(list[0].preview.releaseAmount > 0, true);
  assert.equal(list[1].preview.suggestedQty, 20, 'предложенное количество для закрытия дыры 630 при цене 17 — все 20 ламп со склада (округление вверх ограничено остатком)');
  assert.equal(list[2].preview.movedTotal, 400);
  assert.equal(list[2].preview.fee, 8, '2% от 400 = 8 УЕ');

  // Нет резерва и нет товара — карточки остаются ВИДИМЫМИ, но выключенными с понятной причиной:
  const poor = { ...g, reserveBalance: 0, finishedGoods: 0, finishedInventoryValue: 0 };
  assertInvariants(poor, cfg);
  const listPoor = listRecoveryOptions(poor, cfg);
  assert.equal(listPoor[0].available, false);
  assert.match(listPoor[0].disabledReason, /резерв равен 0/i);
  assert.equal(listPoor[1].available, false);
  assert.match(listPoor[1].disabledReason, /Склад|складе|0 шт/);
});

test('Вариант 1 use-reserve: снятие метки не создаёт деньги, очередь платит ровно один раз, шаблон H.7 точный, чистый игровой вход не мутируется', () => {
  const { cfg, monthReport } = realMonthOne();
  const g = makeRecoveryState(cfg, monthReport);
  const snapshot = JSON.stringify(g);
  const reportsBefore = JSON.stringify(g.monthReports);
  const posBefore = computePositionSnapshot(g).netPosition;

  const pv = previewRecoveryOption(g, 'use-reserve', { amount: 50 }, cfg);
  assert.equal(pv.ok, true);
  assert.equal(pv.releaseAmount, 50);
  assert.equal(pv.reserveAfter, 50);
  assert.equal(pv.cashAtRelease, 100, 'в момент снятия метки касса остаётся 100');

  const res = applyRecoveryOption(g, 'use-reserve', { amount: 50 }, cfg);
  assert.equal(res.ok, true);
  assert.equal(JSON.stringify(g), snapshot, 'исходный game не изменён');
  assert.equal(JSON.stringify(res.nextGame.monthReports), reportsBefore, 'отчёт месяца не переписан');

  const n = res.nextGame;
  assert.equal(n.cashBalance, 50, '100 кассы минус 50 реально оплаченных счетов; снятие метки само денег не добавило');
  assert.equal(n.reserveBalance, 50);
  assert.equal(sumPayables(n.payables), 380, 'счета уменьшились на ровно 50 (400→350 по сырью + 30 налог)');
  assert.equal(res.record.paidToPayables, 50);
  assert.equal(res.record.paidToPrincipal, 0);
  assert.equal(res.record.payments.length, 1);
  assert.equal(res.record.payments[0].type, 'materials');
  assert.equal(res.record.netResultStep, 0, 'оплата уже начисленного счёта не меняет финансовое положение (деньги и долг −50 одновременно)');
  assert.equal(computePositionSnapshot(n).netPosition, posBefore);
  assert.ok(res.record.messages[0].startsWith('Из резерва использовано 50 УЕ. Общая сумма денег не увеличилась; доступный резерв стал меньше.'));
  assertInvariants(n, cfg);

  // Снять больше резерва нельзя — release не больше reserve:
  const all = applyRecoveryOption(n, 'use-reserve', { amount: 1000 }, cfg);
  assert.equal(all.ok, true);
  assert.equal(all.nextGame.reserveBalance >= 0, true);
  assert.equal(all.nextGame.cashBalance >= 0, true);
  assertInvariants(all.nextGame, cfg);
});

test('Вариант 2 sell-stock-urgent: цена 17 (85% от 20), 100% оплаты сразу, списание только проданного со средней ценой, лимит запаса', () => {
  const { cfg, monthReport } = realMonthOne();
  const g = makeRecoveryState(cfg, monthReport);

  for (const badQty of [0, -2, 2.5, 21]) {
    const pv = previewRecoveryOption(g, 'sell-stock-urgent', { qty: badQty }, cfg);
    assert.equal(pv.ok, false, `qty=${badQty} не должно продаваться`);
    const badRes = applyRecoveryOption(g, 'sell-stock-urgent', { qty: badQty }, cfg);
    assert.equal(badRes.ok, false);
    assert.deepEqual(badRes.nextGame, g, 'при отказе исходное состояние не меняется ни одним полем');
  }

  const posBefore = computePositionSnapshot(g).netPosition;
  const res = applyRecoveryOption(g, 'sell-stock-urgent', { qty: 5 }, cfg);
  assert.equal(res.ok, true);
  const n = res.nextGame;
  assert.equal(n.finishedGoods, 15);
  assert.equal(n.finishedInventoryValue, 135, '20 шт. по средней 9 → остаток 15 шт. на 135 УЕ');
  assert.equal(res.record.revenue, 85, '5 × 17 УЕ');
  assert.equal(res.record.cogs, 45, '5 × средняя 9 УЕ');
  assert.equal(res.record.netResultStep, 40, 'вклад сделки в результат: 85 − 45');
  assert.equal(res.record.discountVsBase, 15, 'скидка к базовой цене 20 УЕ: 5×3 = 15');
  assert.equal(res.record.paidToPayables, 85, 'все 85 УЕ выручки сразу направлены на открытые счета сверх резерва');
  assert.equal(n.cashBalance, 100, '100 + 85 приход − 85 оплата счёта = 100 наличных');
  assert.equal(n.reserveBalance, 100, 'защищённый резерв не тронут');
  assert.equal(sumPayables(n.payables), 345);
  assert.equal(computePositionSnapshot(n).netPosition, posBefore + 40);
  assert.equal(n.debtAccounts.length, 1, 'никакого автокредита');
  assert.ok(res.record.messages.join(' ').includes('Шаги восстановления'));
  assertInvariants(n, cfg);
});

test('Вариант 3 defer-payables-1m: переносит только бизнес-счета (не налог и не займ), долг не прощается, плата 2% — будущий счёт в M+1', () => {
  const { cfg, monthReport } = realMonthOne();
  const g = makeRecoveryState(cfg, monthReport);
  assert.ok(!DEFERRABLE_SUPPLIER_KINDS.includes('tax'));
  assert.ok(!DEFERRABLE_SUPPLIER_KINDS.includes('interest'));
  assert.ok(!DEFERRABLE_SUPPLIER_KINDS.includes('loan-principal'));

  const res = applyRecoveryOption(g, 'defer-payables-1m', {}, cfg);
  assert.equal(res.ok, true);
  const n = res.nextGame;
  const mat = n.payables.find(p => p.id === 'ap-mat-rec');
  const tax = n.payables.find(p => p.id === 'ap-tax-rec');
  const feeBill = n.payables.find(p => p.isRecoveryFeeBill === true);
  assert.ok(mat && tax && feeBill);
  assert.equal(mat.dueMonth, 2);
  assert.equal(mat.amount, 400, 'сумма счёта осталась 400 — ничего не прощено');
  assert.equal(mat.recoveryDeferredOnce, true);
  assert.equal(tax.dueMonth, 1, 'налог на месяц 1 не перенесён');
  assert.equal(tax.amount, 30);
  assert.equal(feeBill.amount, 8, 'плата 2% от 400 УЕ = 8 УЕ');
  assert.equal(feeBill.dueMonth, 2, 'счёт платы запланирован в месяц M+1 = 2');
  assert.equal(feeBill.kind, 'other');
  assert.equal(res.record.netResultStep, -8);
  assert.equal(n.cashBalance, 100, 'деньгами сейчас плата не списана');
  assert.equal(res.record.movedAmount, 400);
  assert.equal(sumPrincipalDebt(n.debtAccounts), 600, 'долг банку не переносится');
  assert.equal(computePositionSnapshot(n).netPosition, computePositionSnapshot(g).netPosition - 8);

  const ctxAfter = computeRecoveryContext(n, cfg);
  assert.equal(ctxAfter.openDuePayablesSum, 30, 'из бизнес-счетов на сегодня остался только налог 30 УЕ');
  assert.equal(ctxAfter.loanPrincipalDue, 200);

  // Второй раз в том же месяце восстановления перенести то же нельзя — ни перенесённые счета, ни счёт платы не переносятся повторно:
  const second = applyRecoveryOption(n, 'defer-payables-1m', {}, cfg);
  assert.equal(second.ok, false);
  assert.deepEqual(second.nextGame, n);
  assertInvariants(n, cfg);
});

test('Вариант 4 continue-with-obligations: штраф репутации 3 из конфига, точный множитель, без двойного штрафа при переходе, 1 раз за месяц', () => {
  const { cfg, monthReport } = realMonthOne();
  const rc = recoveryCfg(cfg);
  assert.equal(rc.reputationPenalty, 3);

  const g = makeRecoveryState(cfg, monthReport);
  const pv = previewRecoveryOption(g, 'continue-with-obligations', {}, cfg);
  assert.equal(pv.ok, true);
  assert.equal(pv.reputationAfter, 67);
  const mB = reputationMultiplier(70, cfg.demand).toFixed(2).replace('.', ',');
  const mA = reputationMultiplier(67, cfg.demand).toFixed(2).replace('.', ',');
  assert.ok(pv.costText.includes(`${mB}`) && pv.costText.includes(`${mA}`), `в costText точные множители ${mB}→${mA}, текст: ${pv.costText}`);

  const res = applyRecoveryOption(g, 'continue-with-obligations', {}, cfg);
  assert.equal(res.ok, true);
  assert.equal(res.nextGame.reputation, 67);
  assert.equal(sumPayables(res.nextGame.payables), 430, 'долги остались в полном размере');
  assert.equal(sumPrincipalDebt(res.nextGame.debtAccounts), 600);
  assert.equal(res.record.netResultStep, 0);

  const twice = applyRecoveryOption(res.nextGame, 'continue-with-obligations', {}, cfg);
  assert.equal(twice.ok, false, 'не больше одного раза за месяц восстановления');

  // finishRecovery → advanceAfterMonthResult: без второго штрафа −2 за ту же задержку:
  const fin = finishRecovery(res.nextGame, cfg);
  assert.equal(fin.nextGame.phase, 'result');
  const adv = advanceAfterMonthResult(fin.nextGame, cfg);
  assert.equal(adv.nextGame.monthIndex, 2);
  assert.equal(adv.nextGame.phase, 'overview');
  assert.equal(adv.nextGame.reputation, 67, 'штраф уплачен один раз (3 балла), двойного наказания −2 нет');
  assertInvariants(adv.nextGame, cfg);

  // А если уйти с экрана восстановления вообще без шагов — штраф по открытому правилу −2 (не 0 и не двойной −3):
  const finPlain = finishRecovery(g, cfg);
  const advPlain = advanceAfterMonthResult(finPlain.nextGame, cfg);
  assert.equal(advPlain.nextGame.reputation, 68);
});

test('Экран восстановления: applyRecoveryOption работает только в фазе recovery и не меняет прошлые месяцы; предпросмотр ничего не меняет', () => {
  const { cfg, monthReport } = realMonthOne();
  const gNotRec = { ...makeRecoveryState(cfg, monthReport), phase: 'overview' };
  const before = JSON.stringify(gNotRec);
  const bad = applyRecoveryOption(gNotRec, 'use-reserve', { amount: 50 }, cfg);
  assert.equal(bad.ok, false);
  assert.equal(JSON.stringify(bad.nextGame), before);

  const g = makeRecoveryState(cfg, monthReport);
  const gCopy = JSON.stringify(g);
  previewRecoveryOption(g, 'sell-stock-urgent', { qty: 10 }, cfg);
  listRecoveryOptions(g, cfg);
  computeRecoveryContext(g, cfg);
  assert.equal(JSON.stringify(g), gCopy);

  // Неизвестный ID варианта безопасно отклоняется:
  const unk = applyRecoveryOption(g, 'auto-magic-loan', {}, cfg);
  assert.equal(unk.ok, false);
});

test('Многошаговое восстановление (варианты 2 и 3 вместе): можно применить несколько вариантов подряд до явного finishRecovery', () => {
  const { cfg, monthReport } = realMonthOne();
  const g = makeRecoveryState(cfg, monthReport);
  const s1 = applyRecoveryOption(g, 'sell-stock-urgent', { qty: 10 }, cfg);
  assert.equal(s1.ok, true);
  assert.equal(s1.nextGame.phase, 'recovery', 'после одного варианта игрок остаётся на экране восстановления и видит новый баланс');

  const s2 = applyRecoveryOption(s1.nextGame, 'defer-payables-1m', {}, cfg);
  assert.equal(s2.ok, true);
  assert.equal(s2.nextGame.recoveryRecords.length, 2);

  // Проверка тождества изменения финансового положения от суммы netResultStep шагов восстановления:
  const posDelta = computePositionSnapshot(s2.nextGame).netPosition - computePositionSnapshot(g).netPosition;
  const sumSteps = s2.nextGame.recoveryRecords.reduce((acc, r) => acc + r.netResultStep, 0);
  assert.equal(Math.round(posDelta * 100) / 100, Math.round(sumSteps * 100) / 100);
  assert.equal(s2.nextGame.debtAccounts.length, 1, 'новых займов автоматически не появилось');
  assertInvariants(s2.nextGame, cfg);
});

test('Полная 6-месячная кампания с реальным дефицитом, восстановлением и переходом до campaign-summary: positionCheckDiff === 0 на каждом шаге', () => {
  const localCfg = createBaseConfig();
  localCfg.demand.noiseShare = 0.1;
  localCfg.start.cashBalance = 650;
  localCfg.start.reserveBalance = 100;
  localCfg.economy.initialOwnerCapital = 650 + localCfg.start.rawInventoryValue; // 650 денег + 400 сырья = 1 050 УЕ капитала
  localCfg.scenario = { name: 'Тестовая кампания кризисов', noRandomEvents: true, eventsByMonth: {} };

  let game = {
    schemaVersion: 2, scenarioId: 'standard', gameMode: 'standard', monthIndex: 1, totalMonths: 6,
    phase: 'overview', ...deepClone(localCfg.start),
    debtAccounts: [], receivables: [], payables: [], incomingDeliveries: [],
    completedMonthIndices: [], resolvedTurnIds: [], processedTransactionIds: [], ownerContributions: 0,
    monthReports: [], journalEntries: [], recoveryRecords: [], trainingLevel: 0,
    rngSeed: 4242, rngStep: 0, initialCashSnapshot: localCfg.start.cashBalance,
  };

  // Закупка сырья 150 компл. в мес. 1 при нулевом выпуске и кассе 650 съедает резерв и вызывает настоящий разрыв, без скриптовой правки долгов:
  const plansByM = {
    1: { price: 20, production: 0, purchaseRaw: 150, ads: 120, desiredReserve: 100 },
    2: { price: 18, production: 40, purchaseRaw: 20, ads: 150, desiredReserve: 80 },
    3: { price: 17, production: 70, purchaseRaw: 60, ads: 200, desiredReserve: 150 },
    4: { price: 22, production: 50, purchaseRaw: 0, ads: 0, desiredReserve: 200 },
    5: { price: 22, production: 60, purchaseRaw: 60, ads: 50, desiredReserve: 200 },
    6: { price: 22, production: 60, purchaseRaw: 60, ads: 50, desiredReserve: 200 },
  };

  let enteredRecovery = false;
  const usedOptions = new Set();

  for (let m = 1; m <= 6; m++) {
    assert.equal(game.monthIndex, m);
    assert.equal(game.phase, 'overview');
    const plan = { ...defaultDraftPlanForMonth(game, localCfg), ...plansByM[m] };

    const { report, nextGame } = executeMonth(game, plan, localCfg, {});
    game = nextGame;
    assert.equal(report.totals.cashInIdentityDiff, 0, 'cashInTotal равен сумме своих 4 источников');
    assert.equal(report.totals.netPositionCheckDiff, 0, 'изменение финположения за месяц = чистому результату');
    assertInvariants(game, localCfg);

    if (game.phase === 'recovery') {
      enteredRecovery = true;
      const mNum = recoveryMonthNumber(game);
      assert.equal(mNum, m);
      const mReportBefore = JSON.stringify(game.monthReports);

      // Пробуем разные полезные варианты, потом при оставшемся долге — явное продолжение с обязательствами:
      for (const optId of ['use-reserve', 'defer-payables-1m', 'sell-stock-urgent']) {
        const r = applyRecoveryOption(game, optId, {}, localCfg);
        if (r.ok) {
          game = r.nextGame;
          usedOptions.add(optId);
          assertInvariants(game, localCfg);
        }
      }
      assert.equal(JSON.stringify(game.monthReports), mReportBefore, 'после целого блока шагов восстановления отчёты месяцев не переписаны');
      if (computeRecoveryContext(game, localCfg).dueNowTotal > 0.01) {
        const r4 = applyRecoveryOption(game, 'continue-with-obligations', {}, localCfg);
        if (r4.ok) { game = r4.nextGame; usedOptions.add('continue-with-obligations'); }
      }
      assert.equal(game.debtAccounts.length, 0, 'за весь цикл ни разу не выдан автокредит');
      game = finishRecovery(game, localCfg).nextGame;
      assert.equal(game.phase, 'result');
    }

    const adv = advanceAfterMonthResult(game, localCfg);
    game = adv.nextGame;
    assertInvariants(game, localCfg);
    if (m < 6) {
      assert.equal(game.monthIndex, m + 1);
      assert.equal(game.phase, 'overview');
    } else {
      assert.equal(game.monthIndex, 6, 'после 6 месяца нет «7 из 6»');
      assert.equal(game.phase, 'campaign-summary');
      assert.ok(game.campaignSummary);
      assert.equal(game.campaignSummary.totals.positionCheckDiff, 0, 'сводка кампании сходится с капиталом, Σ чистых результатов и Σ шагов восстановления до 0 УЕ');
      assert.ok(game.campaignSummary.liquidityPanel.some(x => x.label === 'Доля выполненного фактического спроса' && !x.value.includes('0 УЕ сразу')));
      for (const row of game.campaignSummary.liquidityPanel) {
        assert.ok(!/NaN|undefined|Infinity/.test(row.value + row.explanation));
      }
      assert.ok(!/NaN|undefined/.test(game.campaignSummary.personalConclusion));
      // Отчёты 6 завершённых месяцев сохранены, все 6 месяцев присутствуют один раз:
      assert.deepEqual(game.monthReports.map(r => r.input.monthIndex), [1, 2, 3, 4, 5, 6]);
    }
  }

  assert.equal(enteredRecovery, true, 'тестовая серия действительно входила в восстановление');
  for (const needed of ['use-reserve', 'defer-payables-1m', 'sell-stock-urgent']) {
    assert.ok(usedOptions.has(needed), `в ходе кампании реально применялся вариант ${needed} (использованы: ${[...usedOptions].join(', ')})`);
  }
  assert.ok(Number.isFinite(computeCampaignSummary(game, localCfg).totals.netResult));
});

test('Форматирование сумм в recovery и спросе не даёт NaN и округлено последовательно (G.3)', () => {
  const { cfg, monthReport } = realMonthOne();
  const g = makeRecoveryState(cfg, monthReport);
  for (const opt of listRecoveryOptions(g, cfg)) {
    const combined = `${opt.title} ${opt.summaryText} ${opt.costText} ${JSON.stringify(opt.preview)}`;
    assert.ok(!/NaN|Infinity|undefined/.test(combined), `нет мусорных чисел в ${opt.id}`);
  }
  assert.equal(formatN(22.5), '22,50');
  assert.equal(formatN(2571.5), '2 571,50');
  const fc = computeDemandForecast({ price: 20, adsBudget: 0 }, cfg.demand);
  assert.ok(Number.isFinite(fc.expected));
});
