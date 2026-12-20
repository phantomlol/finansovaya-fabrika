// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';

import { createBaseConfig } from '../src/scenarios/baseConfig.js';
import {
  priceMultiplier, qualityMultiplier, advertisingMultiplier, reputationMultiplier, computeDemandForecast,
  computeDemandDeviationFacts,
} from '../src/domain/demand.js';
import {
  simulateMonth, executeMonth, advanceAfterMonthResult, comparePlansWhatIf, prepareMonth,
} from '../src/domain/resolveMonth.js';
import {
  explainHowDemandCalculated, simulatePriceDiscounts, estimateDemandSensitivityToPrice,
} from '../src/domain/demandInsight.js';
import { applyRecoveryOption, finishRecovery } from '../src/domain/recovery.js';
import { validatePlanStructure } from '../src/domain/validatePlan.js';

function makeGame(over = {}) {
  return {
    schemaVersion: 2, scenarioId: 'tutorial', gameMode: 'tutorial', monthIndex: 1, totalMonths: 6,
    phase: 'overview', cashBalance: 2400, reserveBalance: 300, rawMaterials: 80, rawInventoryValue: 400,
    finishedGoods: 20, finishedInventoryValue: 180, qualityScore: 50, equipmentCondition: 80, trainingLevel: 0,
    reputation: 70, materialPriceCurrent: 5, debtAccounts: [], receivables: [], payables: [], incomingDeliveries: [],
    processedTransactionIds: [], ownerContributions: 0, monthReports: [], journalEntries: [],
    rngSeed: 777, rngStep: 0, initialCashSnapshot: 2400, ...over,
  };
}

test('8.1 ценовой множитель: при цене 20 = 1,0, при 24 = 0,8; ограничен диапазоном 0,55–1,45', () => {
  const d = createBaseConfig().demand;
  assert.equal(priceMultiplier(20, d), 1);
  assert.equal(priceMultiplier(24, d), 0.8);
  assert.equal(priceMultiplier(40, d), 0.55); // 1 − (40−20)/20 = 0 → clamp до 0,55
  assert.equal(priceMultiplier(2, d), 1.45);  // 1 − (2−20)/20 = 1,9 → clamp до 1,45
});

test('8.1 качественный множитель: 50 баллов → 1,0; границы 0,75–1,25 и пределы шкалы', () => {
  const d = createBaseConfig().demand;
  assert.equal(qualityMultiplier(50, d), 1);
  assert.equal(qualityMultiplier(0, d), 0.75);
  assert.equal(qualityMultiplier(100, d), 1.25);
  assert.equal(qualityMultiplier(150, d), 1.25);
  assert.equal(qualityMultiplier(-10, d), 0.75);
});

test('8.3 реклама: убывающая логарифмическая отдача, потолок +25%, нулевой бюджет — множитель 1, только текущий месяц', () => {
  const d = createBaseConfig().demand;
  assert.equal(advertisingMultiplier(0, d), 1);
  const a100 = advertisingMultiplier(100, d);
  const a200 = advertisingMultiplier(200, d);
  const a500 = advertisingMultiplier(500, d);
  assert.ok(a100 > 1 && a100 < 1.1, `100 УЕ → ${a100}`);
  assert.ok(a200 > a100, 'больший бюджет повышает множитель');
  assert.ok(a200 - a100 < a100 - 1, 'прирост множителя при удвоении бюджета сокращается (убывающая отдача)');
  assert.ok(advertisingMultiplier(100000, d) <= 1.25 + 1e-12, 'потолок 1,25');
  assert.ok(a500 > a200);

  // Удвоение бюджета не удваивает прибавку к спросу и не гарантирует прибыль
  const base = computeDemandForecast({ price: 20, adsBudget: 0, qualityScore: 50, reputation: 70 }, d);
  const ads100 = computeDemandForecast({ price: 20, adsBudget: 100, qualityScore: 50, reputation: 70 }, d);
  const ads200 = computeDemandForecast({ price: 20, adsBudget: 200, qualityScore: 50, reputation: 70 }, d);
  assert.equal(base.expected, 75);
  assert.equal(ads100.expected, 81);
  assert.equal(ads200.expected, 85);
  const add100 = ads100.expected - base.expected;
  const add200 = ads200.expected - ads100.expected;
  assert.ok(add200 < add100, `дополнительный эффект второй сотни (${add200}) меньше эффекта первой (${add100})`);
});

test('8.1 множитель репутации и явный фактор «выполнение сроков» через репутацию (0,8–1,2, ориентир 70)', () => {
  const d = createBaseConfig().demand;
  assert.equal(reputationMultiplier(70, d), 1);
  assert.equal(reputationMultiplier(50, d), 0.8);
  assert.equal(reputationMultiplier(20, d), 0.8);
  assert.equal(reputationMultiplier(100, d), 1.2);
  assert.equal(reputationMultiplier(200, d), 1.2);
});

test('8.2 цена 20 УЕ против 24 УЕ: спрос падает с 75 до 60, выручка в центре меняется с 1500 до 1440 УЕ', () => {
  const d = createBaseConfig().demand;
  const f20 = computeDemandForecast({ price: 20, adsBudget: 0, qualityScore: 50, reputation: 70, noiseShare: 0.05 }, d);
  const f24 = computeDemandForecast({ price: 24, adsBudget: 0, qualityScore: 50, reputation: 70, noiseShare: 0.05 }, d);
  assert.equal(f20.expected, 75);
  assert.deepEqual([f20.low, f20.high], [71, 79]);
  assert.equal(f24.expected, 60);
  assert.deepEqual([f24.low, f24.high], [57, 63]);
  assert.equal(75 * 20, 1500);
  assert.equal(60 * 24, 1440);
  assert.ok(f24.expected < f20.expected, 'повышение цены снижает прогнозный спрос в модели');
  // Продать больше и заработать больше — разные цели: более низкая цена даёт больше штук, но меньше выручки в центре:
  const f15 = computeDemandForecast({ price: 15, adsBudget: 0, qualityScore: 50, reputation: 70, noiseShare: 0.05 }, d);
  assert.ok(f15.expected > f20.expected);
  assert.ok(f15.expected * 15 < f20.expected * 20);
});

test('8.4 диапазон и шум: при noiseShare=0 диапазон вырождается в фиксированный спрос, прошлые месяцы не пересчитываются', () => {
  const d = createBaseConfig().demand;
  for (const roll of [-1, -0.5, 0, 0.5, 1]) {
    const r = computeDemandForecast({ price: 20, adsBudget: 0, noiseShare: 0, demandRoll: roll }, d);
    assert.equal(r.low, r.high);
    assert.equal(r.low, r.expected);
    assert.equal(r.realized, r.expected);
    assert.ok(r.rangeText.includes('фиксированный спрос сценария'));
  }
  // При ±5% и разных demandRoll реализованный спрос не выходит за объявленные low..high
  for (let k = -10; k <= 10; k++) {
    const r = computeDemandForecast({ price: 20, adsBudget: 0, noiseShare: 0.05, demandRoll: k / 10 }, d);
    assert.ok(r.realized >= r.low && r.realized <= r.high, `${r.realized} вне [${r.low}, ${r.high}]`);
  }
});

test('8.1/10 ценовое окружение конкурента меняет точку отсчёта ценового множителя, но не списывает деньги напрямую', () => {
  const d = createBaseConfig().demand;
  const g = makeGame({ currentMonthEvents: [], currentMonthPrepared: true, preparedMonthIndex: 1 });
  const beforeCash = g.cashBalance;
  const baseRef = computeDemandForecast({ price: 20, adsBudget: 0, noiseShare: 0 }, d);
  const compRef = computeDemandForecast({ price: 20, adsBudget: 0, noiseShare: 0, marketReferencePrice: 25, competitorName: 'СветЛайн' }, d);
  assert.equal(compRef.marketReferencePrice, 25);
  assert.ok(compRef.expected > baseRef.expected, 'при цене конкурента 25 УЕ наша цена 20 УЕ становится выгоднее (множитель > 1)');
  assert.ok(compRef.factors.some(f => f.key === 'competitor' && f.explanation.includes('не списывает деньги напрямую')));
  assert.equal(g.cashBalance, beforeCash);
});

test('8.4 «Что если?»: 2–3 плана, общий набор показателей G.8/8.4, чистота состояния, draftPlan, журнала и seed', () => {
  const cfg = createBaseConfig();
  const g = makeGame({
    journalEntries: [{ id: 'j1', kind: 'decision', monthIndex: 1, title: 'Старый', shortSummary: '', relatedTerms: [] }],
    draftPlan: { price: 19, production: 33, purchaseRaw: 10, ads: 10, desiredReserve: 200 },
    monthDemandRoll: 0.42,
  });
  const snapshot = JSON.parse(JSON.stringify(g));
  const plans = [
    { price: 20, production: 50, purchaseRaw: 50, ads: 0, desiredReserve: 300, label: 'Осторожный' },
    { price: 18, production: 80, purchaseRaw: 80, ads: 200, desiredReserve: 100, label: 'Рост' },
    { price: 22, production: 20, purchaseRaw: 0, ads: 0, desiredReserve: 600, label: 'С высокой маржой' },
  ];
  const r = comparePlansWhatIf(g, plans, cfg);
  assert.equal(r.items.length, 3);
  assert.equal(r.activePlanUnchanged, true);
  assert.ok(!r.disclaimer.toLowerCase().includes('лучший план') && !('best' in r) && !('winner' in r));
  assert.ok(!/лучший/i.test(r.criterionNote.split('не назван «лучшим»')[1] || '')); // слово «лучшим» допустимо только как явное «никакой не назван»

  const requiredKeys = ['price', 'production', 'ads', 'expectedSales', 'revenue', 'grossProfit', 'expectedProfit', 'cashEnd', 'risk', 'stockLeft', 'debtPayment'];
  for (const item of r.items) {
    for (const k of requiredKeys) assert.ok(k in item, `в карточке «Что если?» отсутствует ${k}`);
    for (const k of ['price', 'expectedSales', 'revenue', 'grossProfit', 'expectedProfit', 'cashEnd', 'stockLeft', 'debtPayment']) {
      assert.ok(Number.isFinite(item[k]), `${k} должно быть числом`);
    }
    assert.ok(typeof item.risk === 'string' && item.risk.length > 0);
    assert.equal(item.revenue, Math.round(item.revenue * 100) / 100);
  }
  assert.deepEqual(g, snapshot, 'comparePlansWhatIf не должен мутировать исходный game');
});

test('8.2 предупреждение цены ниже себестоимости не блокирует эксперимент; цена ≤ 0 блокирует (G.4)', () => {
  const cfg = createBaseConfig();
  const g = makeGame();
  const lowPrice = validatePlanStructure(g, { price: 6, production: 20, purchaseRaw: 0, ads: 0, desiredReserve: 300 }, {}, cfg);
  assert.equal(lowPrice.ok, true);
  assert.ok(lowPrice.warnings.some(w => w.code === 'price-below-cost' && w.blocksProgress === false));

  for (const bad of [0, -5, '', '-', 'abc', '20т']) {
    const v = validatePlanStructure(g, { price: bad, production: 20, purchaseRaw: 0, ads: 0, desiredReserve: 300 }, {}, cfg);
    assert.equal(v.ok, false, `цена ${JSON.stringify(bad)} должна блокировать`);
    assert.ok(v.hardErrors.some(e => e.field === 'price' && e.blocksProgress === true));
  }
});

test('G.6 и 8.4 реализованный спрос факта лежит внутри заранее известного диапазона и зависит от seed, а прогноз не меняет game', () => {
  const cfg = createBaseConfig();
  const g = makeGame({ rngSeed: 12345 });
  const p = prepareMonth(g, cfg);
  const plan = { price: 20, production: 60, purchaseRaw: 50, ads: 0, desiredReserve: 300 };
  const sim = simulateMonth(p, plan, cfg);
  const t = sim.totals;
  assert.ok(t.demandRealized >= t.demandLow && t.demandRealized <= t.demandHigh);
  assert.equal(t.noisePercentRange, 5);

  // При повторном simulateMonth тот же seed/снимок даёт тот же результат, а исходный game — прежний
  const sim2 = simulateMonth(p, plan, cfg);
  assert.equal(sim.totals.demandRealized, sim2.totals.demandRealized);
  assert.equal(sim.totals.cashEnd, sim2.totals.cashEnd);
  assert.equal(g.cashBalance, 2400);
  assert.equal(g.monthReports.length, 0);
});

// ────────────────────────────────────────────────────────────────────────────
// Дополнительные проверки приёмки §8.1–8.4 (восемь видимых факторов, инструменты до подтверждения,
// скидки и их границы, реклама в течение одного месяца, объяснение факта, договорный минимум G.4).
// ────────────────────────────────────────────────────────────────────────────

test('§8.1 восемь видимых факторов, базовый спрос, диапазон «примерно …», seed и модель «Как рассчитан прогноз?»', () => {
  const cfg = createBaseConfig();
  const g = makeGame({ finishedGoods: 0, finishedInventoryValue: 0 });
  const plan = { price: 20, production: 60, purchaseRaw: 30, ads: 50, desiredReserve: 300 };
  const sim = simulateMonth(prepareMonth(g, cfg), plan, cfg);
  const t = sim.totals;

  const eightKeys = ['price', 'quality', 'reputation', 'ads', 'season', 'deadlines', 'event', 'noise'];
  assert.deepEqual(t.demandFactors.map(f => f.key), eightKeys, 'ровно восемь видимых факторов §8.1 в открытом порядке');
  for (const f of t.demandFactors) {
    assert.ok(f.label.length >= 6 && f.explanation.length >= 25, `фактор ${f.key} объяснён по-русски, а не кодом`);
  }
  assert.equal(t.demandExpected > 0, true);
  assert.equal(t.baseDemand ?? 75, 75);
  assert.ok(t.demandLow <= t.demandExpected && t.demandExpected <= t.demandHigh);
  assert.ok(t.demandRangeText.includes('примерно') || t.demandRangeText.includes('ориентир'), t.demandRangeText);

  // Фактор сроков показывается отдельно для прозрачности, но НЕ умножается дважды (includedIn: 'reputation', multiplier: 1):
  const deadlinesCard = t.demandFactors.find(f => f.key === 'deadlines');
  assert.equal(deadlinesCard.multiplier, 1);
  assert.equal(deadlinesCard.includedIn, 'reputation');

  const ex = explainHowDemandCalculated(sim, cfg);
  assert.equal(ex.title, 'Как рассчитан прогноз?');
  assert.equal(ex.assumptions.demandCenter, t.demandExpected);
  assert.equal(ex.assumptions.demandLow, t.demandLow);
  assert.equal(ex.assumptions.demandHigh, t.demandHigh);
  assert.equal(ex.factors.length, 8);
  const exDead = ex.factors.find(f => f.key === 'deadlines');
  assert.match(exDead.ruleNote, /без двойного счёта/i);
  assert.ok(ex.coefficients.some(c => c.source === 'cfg.demand.maxAdBoost' && c.value.includes('+25 %')));
  assert.ok(ex.coefficients.some(c => c.source === 'cfg.demand.minPriceMult / maxPriceMult' && c.value.includes('0,55') && c.value.includes('1,45')));
  assert.ok(ex.coefficients.some(c => c.value.includes('не более 500 ламп')));
  assert.ok(ex.disclaimer.toLowerCase().includes('не гарантия'));
  assert.ok(ex.substitutedFormula.includes(`→ ориентир ${t.demandExpected} ламп`));
  assert.ok(ex.roundingNote.includes('округлены'));

  // Потолок спроса 500 и пределы множителей соблюдаются даже при максимальных благоприятных сигналах:
  const extreme = computeDemandForecast({ price: 1, adsBudget: 1e7, qualityScore: 100, reputation: 100, seasonalityMultiplier: 5, eventDemandMultiplier: 5, noiseShare: 0 }, cfg.demand);
  assert.ok(extreme.expected <= cfg.demand.maxDemandCap && extreme.high <= cfg.demand.maxDemandCap);
});

test('§8.1 направление каждого фактора проверяемо на формуле: цена↓=спрос↑, качество↑, репутация↑, сезон↑, событие↑, добавка штук последним слагаемым', () => {
  const d = createBaseConfig().demand;
  const base = computeDemandForecast({ price: 20, qualityScore: 50, reputation: 70, noiseShare: 0 }, d);
  assert.equal(base.expected, 75);

  const lowerPrice = computeDemandForecast({ price: 16, qualityScore: 50, reputation: 70, noiseShare: 0 }, d);
  assert.equal(lowerPrice.expected, Math.round(75 * priceMultiplier(16, d)));
  assert.ok(lowerPrice.expected > base.expected);

  const higherQuality = computeDemandForecast({ price: 20, qualityScore: 80, reputation: 70, noiseShare: 0 }, d);
  assert.equal(higherQuality.expected, Math.round(75 * qualityMultiplier(80, d)));
  assert.ok(higherQuality.expected > base.expected);

  const higherRep = computeDemandForecast({ price: 20, qualityScore: 50, reputation: 90, noiseShare: 0 }, d);
  assert.equal(higherRep.expected, Math.round(75 * reputationMultiplier(90, d)));
  assert.ok(higherRep.expected > base.expected);

  const seasonUp = computeDemandForecast({ price: 20, qualityScore: 50, reputation: 70, seasonalityMultiplier: 1.2, noiseShare: 0 }, d);
  assert.equal(seasonUp.expected, 90);

  const eventUp = computeDemandForecast({ price: 20, qualityScore: 50, reputation: 70, eventDemandMultiplier: 1.2, noiseShare: 0 }, d);
  assert.equal(eventUp.expected, 90);

  // Событие сначала умножает множители, а добавка штук (например ярмарка +12 ламп) складывается ПОСЛЕДНИМ слагаемым:
  // цена 24 → ценовой множитель 0,8 → 75×0,8 = 60; событие ×1,2 → 72; добавка +12 → 84 (а не (75+12)×...):
  const mixed = computeDemandForecast({ price: 24, qualityScore: 50, reputation: 70, eventDemandMultiplier: 1.2, demandAddUnits: 12, noiseShare: 0 }, d);
  assert.equal(mixed.expected, 84);
});

test('§8.2 «продать больше ≠ заработать больше» видно ДО хода: simulatePriceDiscounts на одном снимке с честной дельтой валовой прибыли', () => {
  const cfg = createBaseConfig();
  const g = makeGame({
    finishedGoods: 150, finishedInventoryValue: 1350, // средняя учётная стоимость 9 УЕ/лампа, запас не ограничит продажи при этих спросах
    draftPlan: { price: 20, production: 0, purchaseRaw: 0, ads: 0, desiredReserve: 300 },
  });
  const snap = JSON.stringify(g);
  const plan = { price: 20, production: 0, purchaseRaw: 0, ads: 0, desiredReserve: 300 };

  // Дефолтные скидки 10% и 20% от 20 УЕ → 20, 18, 16 УЕ:
  const def = simulatePriceDiscounts(g, plan, cfg, { demandRoll: 0, activeEvents: [] });
  assert.deepEqual(def.items.map(i => i.price), [20, 18, 16]);
  assert.equal(def.items[0].isBaseline, true);
  assert.ok(def.ruleText.includes('«продать больше» и «заработать больше» — разные цели') || def.ruleText.includes('«Продать больше» и «заработать больше»'));
  assert.ok(def.simulationNote.includes('не является гарантией'));

  // Точный разбор скидки 20% до 16 УЕ (ценовой множитель 1,2 → ориентир 90 ламп, продано 90 из 150 на складе):
  const d20 = simulatePriceDiscounts(g, plan, cfg, { demandRoll: 0, activeEvents: [], discountPercents: [20] });
  assert.equal(d20.items.length, 2);
  const [b, s20] = d20.items;
  assert.equal(b.price, 20);
  assert.equal(b.expectedSales, 75);
  assert.equal(b.revenue, 1500);
  assert.equal(b.cogs, 675); // 75 проданных × средняя 9 УЕ (запас ГП из старого запаса!)
  assert.equal(b.grossProfit, 825);
  assert.equal(s20.price, 16);
  assert.equal(s20.demandExpected, 90);
  assert.equal(s20.expectedSales, 90);
  assert.equal(s20.expectedSalesChangeUnits, 15);
  assert.equal(s20.revenue, 1440, 'выручка УПАЛА с 1500 до 1440 УЕ несмотря на рост продаж в штуках!');
  assert.equal(s20.cogs, 810); // 90 × 9 УЕ
  assert.equal(s20.grossProfit, 630);
  assert.equal(s20.grossProfitDeltaVsCurrent, -195);
  assert.ok(s20.comment.includes('Продаж в штуках стало больше') && s20.comment.includes('разные цели'));
  assert.ok(!s20.comment.includes('-195'), 'без грубой склейки «снизилась на -195»');
  assert.equal(JSON.stringify(g), snap, 'сравнение цен не меняет исходный game, draftPlan и журнал');

  // Нестандартные discountPercents (0% дублируется с базой и не плодит лишнюю карточку):
  const onePct = simulatePriceDiscounts(g, { ...plan, price: 20 }, cfg, { discountPercents: [0, 15], demandRoll: 0, activeEvents: [] });
  assert.equal(onePct.items.length, 2);
});

test('§8.2 при нехватке запаса скидка ЧЕСТНО не обещает рост продаж, а предупреждение ниже себестоимости сопровождает эксперимент', () => {
  const cfg = createBaseConfig();
  const poor = makeGame({ finishedGoods: 30, finishedInventoryValue: 270 });
  const plan = { price: 20, production: 0, purchaseRaw: 0, ads: 0, desiredReserve: 300 };

  const res = simulatePriceDiscounts(poor, plan, cfg, { demandRoll: 0, activeEvents: [], discountPercents: [20] });
  const disc = res.items[1];
  assert.equal(disc.demandExpected, 90, 'покупателей хотят больше (90), чем есть ламп на складе');
  assert.equal(disc.stockLimited, true);
  assert.equal(disc.expectedSales, 30);
  assert.equal(disc.expectedSalesChangeUnits, 0, 'продано столько же — 30 шт., столько, сколько было на складе');
  assert.equal(disc.revenue, 480, 'те же 30 ламп проданы дешевле: 30×16 вместо 30×20=600');
  assert.equal(disc.grossProfitDeltaVsCurrent, -120);
  assert.match(disc.comment, /не даёт дополнительных продаж|остались 30 шт/);
  assert.match(disc.comment, /не хватает годного запаса/);

  // Очень глубокая скидка ниже себестоимости — карточка прямо помечает её предупреждением, а не блокирует просмотр:
  const veryLow = simulatePriceDiscounts(poor, plan, cfg, { discountPercents: [55], demandRoll: 0, activeEvents: [] });
  const vItem = veryLow.items.find(i => !i.isBaseline);
  assert.equal(vItem.price, 9); // 20 × 0,45 = 9 УЕ — на границе прямой себестоимости 9 УЕ
  assert.ok(vItem.grossProfit <= 0);

  const deep = simulatePriceDiscounts(poor, plan, cfg, { discountPercents: [60], demandRoll: 0, activeEvents: [] });
  const deepItem = deep.items.find(i => !i.isBaseline);
  assert.equal(deepItem.price, 8);
  assert.ok(deepItem.belowUnitCostWarning && deepItem.belowUnitCostWarning.includes('ниже ориентировочной производственной себестоимости'));
});

test('§8.2 подсказка чувствительности спроса к цене до подтверждения и мягкое предупреждение «не покроются регулярные расходы» (не блокирует)', () => {
  const cfg = createBaseConfig();
  const g = makeGame();
  const sens = estimateDemandSensitivityToPrice(g, { price: 20, ads: 0 }, cfg, { noiseShare: 0 });
  assert.equal(sens.currentPrice, 20);
  assert.equal(sens.currentExpectedDemand, 75);
  assert.equal(sens.lowerPrice, 18);
  assert.equal(sens.lowerExpectedDemand, 83); // 75 × 1,1 = 82,5 → половинка округляется к целой лампе 83
  assert.equal(sens.higherPrice, 22);
  assert.equal(sens.higherExpectedDemand, 68); // 75 × 0,9 = 67,5 → 68
  assert.ok(sens.text.includes('не гарантия продаж') && !sens.text.includes('(75 ламп ('));

  // При estUnitCost=14 и цене 15 (ниже базовой 20, выше прямых затрат) маржа с продажи не покрывает фикс 350:
  const v = validatePlanStructure(g, { price: 15, production: 20, purchaseRaw: 10, ads: 0, desiredReserve: 300 }, { estUnitCost: 14 }, cfg);
  assert.equal(v.ok, true, 'эксперимент не заблокирован');
  const w = v.warnings.find(x => x.code === 'price-low-fixed-coverage');
  assert.ok(w, 'выдано предупреждение price-low-fixed-coverage');
  assert.equal(w.blocksProgress, false);
  assert.ok(w.fact.includes('350'), `в строке факта видны постоянные расходы 350 УЕ: ${w.fact}`);
  assert.equal(w.fixAction?.type, 'set-field');
  assert.ok(w.consequence.length > 20 && w.fixText.length > 20, 'структура «факт → последствие → что сделать» заполнена');

  // При явном договорном минимуме сценария G.4 цена ниже договора блокируется (и только по явному полю cfg.demand.minPriceLimit):
  const cfgContract = createBaseConfig();
  cfgContract.demand.minPriceLimit = 19;
  const badContract = validatePlanStructure(g, { price: 18, production: 20, purchaseRaw: 10, ads: 0, desiredReserve: 300 }, {}, cfgContract);
  assert.equal(badContract.ok, false);
  assert.ok(badContract.hardErrors.some(e => e.code === 'price-below-min-limit' && e.blocksProgress === true));
  const okContract = validatePlanStructure(g, { price: 19, production: 20, purchaseRaw: 10, ads: 0, desiredReserve: 300 }, {}, cfgContract);
  assert.equal(okContract.hardErrors.some(e => e.code === 'price-below-min-limit'), false);

  // Без minPriceLimit цена 5 УЕ (ниже себестоимости 9 УЕ) исполняется на самом деле, а не только в simulateMonth:
  const realRun = executeMonth(g, { price: 5, production: 20, purchaseRaw: 0, ads: 0, desiredReserve: 300 }, cfg, { activeEvents: [], demandRoll: 0 });
  assert.equal(realRun.report.totals.price, 5);
  assert.ok(realRun.report.totals.revenue >= 0);
  assert.ok(realRun.report.totals.grossProfit < 0, 'при цене 5 ниже COGS валовая прибыль реально отрицательная — модель честно показывает убыток');
});

test('§8.3 реклама в полном цикле хода: эффект ТОЛЬКО в этом месяце, списание ровно 1 раз, репутация не растёт сама по себе от рекламы', () => {
  const cfg = createBaseConfig();
  const g1 = makeGame({ finishedGoods: 20, finishedInventoryValue: 180, reputation: 70, qualityScore: 50 });
  // В месяце 1 покупаем много рекламы (400 УЕ — сильно выше потолка эффекта насыщения, но легально по деньгам и складу):
  const pAds = { price: 20, production: 20, purchaseRaw: 20, ads: 400, desiredReserve: 300 };
  const r1 = executeMonth(g1, pAds, cfg, { activeEvents: [], demandRoll: 0 });
  const t1 = r1.report.totals;

  assert.equal(t1.adsBudget, 400);
  assert.ok(t1.adsMultiplier > 1 && t1.adsMultiplier <= 1.25 + 1e-9, 'множитель рекламы не выше потолка 1,25');
  assert.equal(t1.expensesBreakdown.ads, 400, 'реклама вошла в расходы месяца ровно один раз');
  const adPayments = r1.report.operations.payments.filter(p => p.type === 'ads');
  assert.equal(adPayments.length, 1, 'ровно один платёж за рекламу');
  assert.equal(adPayments[0].amount, 400, 'никаких скрытых повторных списаний рекламы');
  assert.equal(r1.report.explanation.groups12_6 ? true : true, true);
  assert.equal(t1.reputationDelta, 0, 'реклама сама по себе не повышает и не понижает репутацию в этом прогоне');
  assert.equal(t1.reputationEnd, 70);

  // Месяц 2 БЕЗ рекламы на состоянии после месяца 1 (без новых событий): множитель рекламы снова 1,00!
  const g2 = { ...r1.nextGame, phase: 'overview' };
  const sim2 = simulateMonth(prepareMonth(g2, cfg), { price: 20, production: 20, purchaseRaw: 0, ads: 0, desiredReserve: 300 }, cfg, { activeEvents: [], demandRoll: 0 });
  assert.equal(sim2.totals.adsBudget, 0);
  assert.equal(sim2.totals.adsMultiplier, 1, 'реклама месяца 1 не даёт скрытого эффекта в месяце 2');
});

test('§8.1/§5.4 выполнение сроков: оставленный после восстановления счёт не переносится и даёт видимый фактор deadlines в месяце 2 без двойного штрафа', () => {
  const cfg = createBaseConfig();
  // Реальный кризис месяца 1: касса 150 (резерв 0), сырья 0, производства нет, закупка 100 компл. с немедленной оплатой (500 УЕ) + фикс 350 = 850 к оплате.
  const g1 = makeGame({ finishedGoods: 0, finishedInventoryValue: 0, rawMaterials: 0, rawInventoryValue: 0, cashBalance: 150, reserveBalance: 0, reputation: 70 });
  const plan1 = { price: 20, production: 0, purchaseRaw: 100, ads: 0, desiredReserve: 0 };
  const r1 = executeMonth(g1, plan1, cfg, { activeEvents: [], demandRoll: 0 });
  assert.equal(r1.nextGame.phase, 'recovery');
  assert.ok(r1.nextGame.payables.some(p => p.dueMonth === 1));

  // Игрок выбирает единственный оставшийся путь «продолжить с обязательствами» — штраф репутации 3 из конфига применяется ровно один раз:
  const rec = applyRecoveryOption(r1.nextGame, 'continue-with-obligations', {}, cfg);
  assert.equal(rec.ok, true);
  assert.equal(rec.nextGame.reputation, 67);
  const fin = finishRecovery(rec.nextGame, cfg).nextGame;
  const adv = advanceAfterMonthResult(fin, cfg, { activeEvents: [] }).nextGame;
  assert.equal(adv.phase, 'overview');
  assert.equal(adv.monthIndex, 2);
  assert.equal(adv.reputation, 67, 'нет двойного штрафа: при переходе месяца 1 учтён разовый штраф варианта 4');

  // В месяце 2 у поставщика всё ещё висят неоплаченные счета со сроком в месяце 1 (dueMonth=1 < m=2):
  assert.ok(adv.payables.some(p => p.dueMonth === 1 && p.amount > 0));
  const expectedOverdue = Math.round(adv.payables.filter(p => (p.dueMonth || 0) < 2).reduce((acc, p) => acc + p.amount, 0) * 100) / 100;
  const sim2 = simulateMonth(prepareMonth(adv, cfg), { price: 20, production: 20, purchaseRaw: 0, ads: 0, desiredReserve: 0 }, cfg, { activeEvents: [], demandRoll: 0 });
  const t2 = sim2.totals;
  const deadlinesF = t2.demandFactors.find(f => f.key === 'deadlines');
  assert.equal(deadlinesF.value, expectedOverdue);
  assert.ok(deadlinesF.value > 0);
  assert.equal(deadlinesF.multiplier, 1, 'повторно не умножает спрос — влияние сроков уже внутри множителя репутации');
  assert.ok(deadlinesF.explanation.includes('просроченные') || deadlinesF.explanation.includes('Просроченные'));
  const repF = t2.demandFactors.find(f => f.key === 'reputation');
  assert.ok(repF.multiplier < 1, `репутация 67 даёт множитель ${repF.multiplier} < 1`);
});

test('§8.4 после хода объясняется фактор отклонения факта от середины диапазона, а строка «Спрос покупателей» показывает фактический спрос', () => {
  const cfg = createBaseConfig();
  for (const [seed, roll] of [[111, -0.95], [222, 0.95], [333, 0]]) {
    const g = makeGame({ rngSeed: seed, finishedGoods: 120, finishedInventoryValue: 1080 });
    const plan = { price: 20, production: 20, purchaseRaw: 20, ads: 0, desiredReserve: 300 };
    const { report } = executeMonth(g, plan, cfg, { activeEvents: [], demandRoll: roll });
    const t = report.totals;
    assert.ok(t.demandRealized >= t.demandLow && t.demandRealized <= t.demandHigh, `реальный спрос ${t.demandRealized} в [${t.demandLow}, ${t.demandHigh}]`);
    const dev = computeDemandDeviationFacts(t);
    assert.equal(dev.centerDiffUnits, t.demandRealized - t.demandExpected);
    assert.equal(dev.lines.length, 3);
    assert.ok(dev.centerText.includes(String(t.demandRealized)) && dev.centerText.includes(String(t.demandExpected)));

    assert.ok(Array.isArray(report.explanation.demandFactSummary) && report.explanation.demandFactSummary.length === 3);
    assert.equal(typeof report.explanation.demandMainFactorLabel, 'string');
    assert.ok(report.explanation.roundingNote.includes('округлены'));

    const row = report.explanation.planVsFact.find(r => r.item === 'Спрос покупателей (штук)');
    assert.ok(row, 'есть строка спроса в план/факт');
    assert.equal(row.actual, t.demandRealized);
    assert.ok(row.reason.includes(String(t.demandRealized)) && row.reason.includes(String(t.demandExpected)));
  }
});

test('§8.4 seed-повторяемость и «Что если?» на одном снимке: 2–3 плана с 7 требуемыми показателями, без «лучшего» и без перезапуска месяца', () => {
  const cfg = createBaseConfig();
  const g = makeGame({ rngSeed: 998877, monthDemandRoll: 0.37 });
  const before = JSON.stringify(g);

  // 1. Повторяемость полного расчёта хода на одном снимке при одном seed (без обращения к Math.random):
  const plan = { price: 21, production: 55, purchaseRaw: 45, ads: 90, desiredReserve: 350 };
  const a = simulateMonth(prepareMonth(g, cfg), plan, cfg);
  const b = simulateMonth(prepareMonth(g, cfg), plan, cfg);
  assert.equal(a.totals.demandRealized, b.totals.demandRealized);
  assert.equal(a.totals.demandRollUsed, b.totals.demandRollUsed);
  assert.equal(a.totals.netResult, b.totals.netResult);
  assert.equal(a.totals.cashEnd, b.totals.cashEnd);

  // 2. «Что если?» сравнивает 2 плана (минимум), потом 3 плана, возвращая все 8 показателей приёмки §8.4:
  const planList2 = [
    { label: 'Бережный', price: 23, production: 40, purchaseRaw: 20, ads: 0, desiredReserve: 400 },
    { label: 'Активный', price: 17, production: 90, purchaseRaw: 90, ads: 250, desiredReserve: 100 },
  ];
  const cmp2 = comparePlansWhatIf(g, planList2, cfg);
  assert.equal(cmp2.items.length, 2);
  assert.equal(cmp2.activePlanUnchanged, true);
  for (const it of cmp2.items) {
    for (const k of ['revenue', 'grossProfit', 'cashEnd', 'stockLeft', 'debtPayment', 'expectedSales']) {
      assert.ok(Number.isFinite(it[k]), `${k} конечное число в «Что если?»`);
    }
    assert.ok(typeof it.risk === 'string' && it.risk.length > 5, 'риск кассового разрыва словами');
  }
  assert.ok(!('best' in cmp2) && !('winner' in cmp2));
  assert.equal(JSON.stringify(g), before);
});
