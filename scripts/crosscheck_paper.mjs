// Перекрёстная проверка: независимая Python-модель (Decimal) против JS-функций домена.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { computeProductionBatch } from '../src/domain/production.js';
import { round2 } from '../src/domain/math.js';
import { sellFromFinishedPool, computeProfitTotals, computeFinancialPosition } from '../src/domain/finance.js';
import { computeDemandForecast } from '../src/domain/demand.js';
import { createBaseConfig } from '../src/scenarios/baseConfig.js';

const paper = JSON.parse(fs.readFileSync('/home/user/docs/paper-sequences.json', 'utf8'));
const cfg = createBaseConfig();
const prodCfg = cfg.production;

const plans = [
  { price: 20, production: 80, purchaseRaw: 40, ads: 0, maintenance: 0, training: 0, desiredReserve: 300 },
  { price: 32, production: 80, purchaseRaw: 0, ads: 0, maintenance: 0, training: 0, desiredReserve: 300 },
  { price: 18, production: 100, purchaseRaw: 80, ads: 250, maintenance: 0, training: 0, desiredReserve: 800 },
];

assert.equal(paper.length, 3);
let passed = 0;

for (let i = 0; i < 3; i++) {
  const py = paper[i];
  const plan = plans[i];
  const start = { ...cfg.start, receivables: [], payables: [], debtAccounts: [] };

  const buyCost = plan.purchaseRaw * cfg.material.basePrice;
  const rawBeforeProd = start.rawMaterials + plan.purchaseRaw;
  const rawValBeforeProd = start.rawInventoryValue + buyCost;

  const b = computeProductionBatch({
    rawKitsBefore: rawBeforeProd, rawValueBefore: rawValBeforeProd,
    fgQtyBefore: start.finishedGoods, fgValueBefore: start.finishedInventoryValue,
    requestedProduction: plan.production, effectiveCapacity: prodCfg.baseCapacity, laborCapacity: prodCfg.laborCapacity,
    equipmentCondition: start.equipmentCondition, trainingLevel: 0, maintained: plan.maintenance > 0,
  }, prodCfg);

  assert.equal(b.started, py.started, `план ${i + 1}: started`);
  assert.equal(b.defects, py.defects, `план ${i + 1}: defects`);
  assert.equal(b.goodProduced, py.good, `план ${i + 1}: good`);
  assert.equal(b.materialCostUsed, Number(py.matUsed), `план ${i + 1}: materialCostUsed`);
  assert.equal(b.directCostTotal, Number(py.directTotal), `план ${i + 1}: directCostTotal`);
  assert.equal(b.batchCostTotal, Number(py.batchCost), `план ${i + 1}: batchCost`);
  assert.equal(Number(b.rawKitsAfter), b.rawKitsAfter);

  const d = computeDemandForecast({
    price: plan.price, adsBudget: plan.ads, qualityScore: start.qualityScore, reputation: start.reputation,
    seasonalityMultiplier: 1, eventDemandMultiplier: 1.05, noiseShare: 0.05,
  }, cfg.demand);
  assert.equal(d.expected, py.demand.expected, `план ${i + 1}: expected demand`);
  assert.equal(d.low, py.demand.range[0], `план ${i + 1}: low demand`);
  assert.equal(d.high, py.demand.range[1], `план ${i + 1}: high demand`);

  const fgPoolQty = start.finishedGoods + b.goodProduced;
  const fgPoolVal = Number((start.finishedInventoryValue + b.fgAddedValue).toFixed(2));
  const s = sellFromFinishedPool({ poolQty: fgPoolQty, poolValue: fgPoolVal, requestedSales: d.expected });
  assert.equal(s.sold, py.sold, `план ${i + 1}: sold`);
  assert.equal(s.cogs, Number(py.cogs), `план ${i + 1}: cogs`);
  assert.equal(s.fgEndQty, Number(py.fgEndQty), `план ${i + 1}: fgEndQty`);
  assert.equal(s.fgEndValue, Number(py.fgEndVal), `план ${i + 1}: fgEndValue`);

  const interestExpense = 0;
  const p = computeProfitTotals({
    revenue: s.sold * plan.price, cogs: s.cogs, fixedExpense: cfg.economy.fixedCostMonthly,
    adsExpense: plan.ads, maintenanceExpense: plan.maintenance, trainingExpense: plan.training,
    otherOperatingExpense: 0, batchLossExpense: b.batchLossExpense, interestExpense, taxRate: cfg.economy.taxRate,
  });
  assert.equal(p.grossProfit, Number(py.gross), `план ${i + 1}: gross`);
  assert.equal(p.operatingProfit, Number(py.opProfit), `план ${i + 1}: opProfit`);
  assert.equal(p.tax, Number(py.tax), `план ${i + 1}: tax`);
  assert.equal(p.netResult, Number(py.net), `план ${i + 1}: netResult`);

  // Симуляция очереди payables и учёта по спискам (то, как это сделает resolveMonth)
  const payables = [];
  if (buyCost > 0) payables.push({ id: 'ap-mat', kind: 'materials', label: 'Закупка сырья', amount: buyCost, dueMonth: 1 });
  payables.push({ id: 'ap-fix', kind: 'fixed', label: 'Постоянные расходы', amount: cfg.economy.fixedCostMonthly, dueMonth: 1 });
  if (b.directCostTotal > 0) payables.push({ id: 'ap-dir', kind: 'direct', label: 'Прямые выплаты', amount: b.directCostTotal, dueMonth: 1 });
  if (plan.maintenance > 0) payables.push({ id: 'ap-m', kind: 'maintenance', label: 'Обслуживание', amount: plan.maintenance, dueMonth: 1 });
  if (plan.training > 0) payables.push({ id: 'ap-tr', kind: 'training', label: 'Обучение', amount: plan.training, dueMonth: 1 });
  if (plan.ads > 0) payables.push({ id: 'ap-ads', kind: 'ads', label: 'Реклама', amount: plan.ads, dueMonth: 1 });
  if (p.tax > 0) payables.push({ id: 'ap-tax', kind: 'tax', label: 'Условный налог', amount: p.tax, dueMonth: 1 });

  const orderKinds = ['materials', 'fixed', 'direct', 'interest', 'maintenance', 'training', 'ads', 'tax', 'other'];
  const dueList = payables.filter(x => x.dueMonth <= 1).sort((a, b2) => orderKinds.indexOf(a.kind) - orderKinds.indexOf(b2.kind));
  // Сумма моментальной оплаты за продажи текущего месяца (округление half-up до 2 знаков через функцию round2):
  const cashNow = round2(s.sold * plan.price * 0.70);
  const cashPreQueue = Number((start.cashBalance + cashNow).toFixed(2));
  const protectedRes = Math.min(plan.desiredReserve, cashPreQueue);
  let spendable = Number((cashPreQueue - protectedRes).toFixed(2));
  let totalPaid = 0;
  for (const item of dueList) {
    const pay = Math.min(item.amount, Math.max(0, spendable));
    item.amount = Number((item.amount - pay).toFixed(2));
    spendable = Number((spendable - pay).toFixed(2));
    totalPaid = Number((totalPaid + pay).toFixed(2));
  }
  assert.equal(totalPaid, Number(py.paid), `план ${i + 1}: total paid`);
  const cashEnd = Number((cashPreQueue - totalPaid).toFixed(2));
  assert.equal(cashEnd, Number(py.cashEnd), `план ${i + 1}: cashEnd`);
  const leftPayables = payables.filter(x => x.amount > 0);
  const reserveEnd = Math.min(plan.desiredReserve, cashEnd);
  const receivables = [];
  let leftDef = Number((s.sold * plan.price - cashNow).toFixed(2));
  while (leftDef > 0) {
    const chunk = Math.min(300, leftDef);
    receivables.push({ id: 'ar-' + receivables.length, amount: chunk, dueMonth: 2 });
    leftDef = Number((leftDef - chunk).toFixed(2));
  }
  const endState = {
    cashBalance: cashEnd, rawInventoryValue: b.rawValueAfter, finishedInventoryValue: s.fgEndValue,
    receivables, payables: leftPayables, debtAccounts: [],
  };
  const pos = computeFinancialPosition(endState, cfg.economy.initialOwnerCapital);
  assert.equal(pos.netPosition, Number(py.netPosEnd), `план ${i + 1}: netPosition`);
  assert.equal(Number((pos.netPosition - cfg.economy.initialOwnerCapital).toFixed(2)), p.netResult, `план ${i + 1}: прирост сводки = чистому результату`);
  assert.ok(Math.abs(reserveEnd - Number(py.reserveEnd)) < 1e-9);
  passed++;
}

console.log(`Кросс-проверка JS (production+finance+demand) против Python Decimal успешна: ${passed}/3 последовательности совпали до 0,01 УЕ, сверка финположения с чистым результатом сошлась (diff = 0,00).`);
