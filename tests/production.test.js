import test from 'node:test';
import assert from 'node:assert/strict';
import { computeMaxProduction, computeDefectRate, computeProductionBatch, averageFinishedUnitCost } from '../src/domain/production.js';
import { round2, roundIntHalfUp, clamp } from '../src/domain/math.js';

const cfg = {
  materialPerLamp: 1,
  directCostPerStarted: 4,
  baseCapacity: 100,
  laborCapacity: 100,
  baseDefectRate: 0.04,
  minDefectRate: 0,
  maxDefectRate: 0.30,
  overloadMildThreshold: 0.75,
  overloadHighThreshold: 0.90,
  overloadMildAdd: 0.01,
  overloadHighAdd: 0.03,
  wearThreshold: 70,
  wearPerPoint: 0.002,
  equipmentWearPerMonth: 4,
  maintenanceConditionGain: 15,
  maintenanceDefectReduction: 0.02,
  trainingDefectReduction: 0.02,
  maxTrainingDefectReduction: 0.08,
};

test('6.3 формула min(план, мощность, floor(сырьё/расход), рабочая сила)', () => {
  const r = computeMaxProduction({ requestedProduction: 50, effectiveCapacity: 100, laborCapacity: 80, rawKitsAvailable: 90, materialPerLamp: 2 });
  assert.equal(r.maxByMaterial, 45); // floor(90/2)
  assert.equal(r.maxFromResources, 45); // min(100 мощность, 45 материал, 80 рабочая сила)
});

test('J.5 материал 30, план 40, мощность 100 → выпуск не выше 30 и сырьё 0 без минуса, объяснение лимита', () => {
  const r = computeProductionBatch({
    rawKitsBefore: 30, rawValueBefore: 150,
    fgQtyBefore: 0, fgValueBefore: 0,
    requestedProduction: 40, effectiveCapacity: 100, laborCapacity: 100,
    equipmentCondition: 80, trainingLevel: 0,
  }, cfg);
  assert.equal(r.started, 30);
  assert.equal(r.rawKitsAfter, 0);
  assert.equal(r.rawValueAfter, 0);
  assert.equal(r.limitReason.includes('30') && r.limitReason.includes('40'), true);
});

test('6.3 выпуск ограничен мощностью и рабочей силой, никогда не создаёт воображаемое сырьё', () => {
  const byCap = computeProductionBatch({
    rawKitsBefore: 300, rawValueBefore: 1500, fgQtyBefore: 0, fgValueBefore: 0,
    requestedProduction: 150, effectiveCapacity: 100, laborCapacity: 100,
    equipmentCondition: 80, trainingLevel: 0,
  }, cfg);
  assert.equal(byCap.started, 100);
  assert.equal(byCap.rawKitsAfter, 200);

  const byLabor = computeProductionBatch({
    rawKitsBefore: 300, rawValueBefore: 1500, fgQtyBefore: 0, fgValueBefore: 0,
    requestedProduction: 150, effectiveCapacity: 120, laborCapacity: 90,
    equipmentCondition: 80, trainingLevel: 0,
  }, cfg);
  assert.equal(byLabor.started, 90);
});

test('6.4 и G.5 доля брака от факторов в интервале 0–30%, штуки брака по round', () => {
  const none = computeDefectRate({ baseDefectRate: 0.04, started: 0, effectiveCapacity: 100, equipmentCondition: 80 }, cfg);
  assert.equal(none.loadRatio, 0);

  const l74 = computeDefectRate({ baseDefectRate: 0.04, started: 74, effectiveCapacity: 100, equipmentCondition: 80 }, cfg);
  assert.ok(Math.abs(l74.defectRate - 0.04) < 1e-12);

  const l75 = computeDefectRate({ baseDefectRate: 0.04, started: 75, effectiveCapacity: 100, equipmentCondition: 80 }, cfg);
  assert.ok(Math.abs(l75.defectRate - 0.05) < 1e-12);

  const l90 = computeDefectRate({ baseDefectRate: 0.04, started: 90, effectiveCapacity: 100, equipmentCondition: 80 }, cfg);
  assert.ok(Math.abs(l90.defectRate - 0.05) < 1e-12);

  const l91 = computeDefectRate({ baseDefectRate: 0.04, started: 91, effectiveCapacity: 100, equipmentCondition: 80 }, cfg);
  assert.ok(Math.abs(l91.defectRate - 0.07) < 1e-12);

  const wear = computeDefectRate({ baseDefectRate: 0.04, started: 40, effectiveCapacity: 100, equipmentCondition: 50 }, cfg);
  // износ: (70-50)*0.002 = 0.04 (4 п.п.) + база 4% = 8%
  assert.ok(Math.abs(wear.defectRate - 0.08) < 1e-12);

  const maxed = computeDefectRate({ baseDefectRate: 0.25, started: 100, effectiveCapacity: 100, equipmentCondition: 20, eventDefectAdd: 0.2 }, cfg);
  assert.equal(maxed.defectRate, 0.30);

  const minned = computeDefectRate({ baseDefectRate: 0.01, started: 20, effectiveCapacity: 100, equipmentCondition: 100, trainingLevel: 5, maintained: true }, cfg);
  assert.equal(minned.defectRate, 0);

  // Малая партия не превращается весь выпуск в брак: 5 ламп при 4% → round(0.2)=0
  const small = computeProductionBatch({
    rawKitsBefore: 10, rawValueBefore: 50, fgQtyBefore: 0, fgValueBefore: 0,
    requestedProduction: 5, effectiveCapacity: 100, laborCapacity: 100,
    equipmentCondition: 80, trainingLevel: 0,
  }, cfg);
  assert.equal(small.defects, 0);
  assert.equal(small.goodProduced, 5);
});

test('6.6 обучение действует со СЛЕДУЮЩЕГО месяца, не задним числом', () => {
  const base = {
    rawKitsBefore: 100, rawValueBefore: 500, fgQtyBefore: 0, fgValueBefore: 0,
    requestedProduction: 100, effectiveCapacity: 100, laborCapacity: 100,
    equipmentCondition: 80,
  };
  const currentMonthTraining = computeProductionBatch({ ...base, trainingLevel: 0, trainingChosenNow: 100 }, cfg);
  // trainingLevel передаётся только из состояния начала месяца — игнорирует trainingChosenNow!
  const withTrainingLevel1 = computeProductionBatch({ ...base, trainingLevel: 1 }, cfg);
  assert.ok(currentMonthTraining.defectRate > withTrainingLevel1.defectRate);
  assert.ok(Math.abs(withTrainingLevel1.defectRate - (0.04 + 0.03 - 0.02)) < 1e-12); // загрузка 100% +3 п.п., обучение -2 п.п.
});

test('обслуживание до партии снижает брак на 2 п.п. и поднимает состояние, расход не дублируется в производстве', () => {
  const b = computeProductionBatch({
    rawKitsBefore: 100, rawValueBefore: 500, fgQtyBefore: 0, fgValueBefore: 0,
    requestedProduction: 100, effectiveCapacity: 100, laborCapacity: 100,
    equipmentCondition: 60, trainingLevel: 0, maintained: true,
  }, cfg);
  // состояние 60 + 15 = 75 (не ниже 70 → эффект износа 0); загрузка 100% +3 п.п., база 4%, обслуживание -2 п.п. → 5%
  assert.ok(Math.abs(b.defectRate - 0.05) < 1e-12);
  assert.equal(b.equipmentConditionAfterMaint, 75);
  assert.equal(b.equipmentConditionEnd, 71); // -4 износ за месяц
  assert.equal(b.materialCostUsed, 500);
  assert.equal(b.directCostTotal, 400);
  assert.equal(b.batchCostTotal, 900);
});

test('7.4 / J.3 пример промта: изготовлено 100, стоимость 9, брак 5, годных 95 → себестоимость годной ≈ 9,47', () => {
  // Воспроизводим пример 7.4 напрямую в пуле (с выбранным нулём мощностных порогов, чтобы доля была ровно 5%):
  const customCfg = { ...cfg, baseDefectRate: 0.05, overloadMildThreshold: 2, overloadHighThreshold: 3 };
  const b = computeProductionBatch({
    rawKitsBefore: 100, rawValueBefore: 500, fgQtyBefore: 0, fgValueBefore: 0,
    requestedProduction: 100, effectiveCapacity: 200, laborCapacity: 200,
    equipmentCondition: 80, trainingLevel: 0,
  }, customCfg);
  assert.equal(b.started, 100);
  assert.equal(b.defects, 5);
  assert.equal(b.goodProduced, 95);
  assert.equal(b.batchCostTotal, 900); // 500 материал (5 на лампу * 100) + 400 прямые (4*100) = 900
  assert.equal(b.fgAddedValue, 900);
  assert.equal(b.defectCostEmbedded, 45); // 5 * 9 = 45 УЕ на брак перенесены в годные
  assert.ok(Math.abs(averageFinishedUnitCost(b.fgAddedValue, b.goodProduced) - 900 / 95) < 1e-12);
});

test('J.3 отдельная проверка: при нулевой доле брака годный выпуск равен фактическому выпуску', () => {
  const zeroDefect = { ...cfg, baseDefectRate: 0 };
  const b = computeProductionBatch({
    rawKitsBefore: 100, rawValueBefore: 500, fgQtyBefore: 10, fgValueBefore: 90,
    requestedProduction: 50, effectiveCapacity: 100, laborCapacity: 100,
    equipmentCondition: 80, trainingLevel: 0,
  }, zeroDefect);
  assert.equal(b.defects, 0);
  assert.equal(b.goodProduced, 50);
  assert.equal(b.fgAddedValue, b.batchCostTotal);
});

test('6.4 потеря при полном браке (краевой тест) видна отдельно и не прячется в запасе', () => {
  const bad = { ...cfg, maxDefectRate: 1, baseDefectRate: 1 };
  const b = computeProductionBatch({
    rawKitsBefore: 20, rawValueBefore: 100, fgQtyBefore: 0, fgValueBefore: 0,
    requestedProduction: 10, effectiveCapacity: 100, laborCapacity: 100,
    equipmentCondition: 80, trainingLevel: 0,
  }, bad);
  assert.equal(b.goodProduced, 0);
  assert.equal(b.fgAddedValue, 0);
  assert.equal(b.batchLossExpense, b.batchCostTotal);
  assert.equal(b.rawKitsAfter, 10);
  assert.equal(b.rawValueAfter, 50);
});

test('модель не мутирует вход и округление работает детерминированно', () => {
  const input = Object.freeze({
    rawKitsBefore: 80, rawValueBefore: 400, fgQtyBefore: 0, fgValueBefore: 0,
    requestedProduction: 80, effectiveCapacity: 100, laborCapacity: 100,
    equipmentCondition: 80, trainingLevel: 0, frozen: true,
  });
  const a = computeProductionBatch(input, cfg);
  const b = computeProductionBatch(input, cfg);
  assert.deepEqual(a, b);
  assert.equal(input.rawKitsBefore, 80);
  assert.equal(roundIntHalfUp(4.5), 5);
  assert.equal(roundIntHalfUp(2.5), 3);
  assert.equal(round2(30.9315), 30.93);
  assert.equal(clamp(0, 1, 2), 1);
});

test('6.1 и 6.2 все 13 параметров сценария хранятся в конфигурации, а не в UI, с единицами', async () => {
  const { createBaseConfig } = await import('../src/scenarios/baseConfig.js');
  const c = createBaseConfig();
  assert.equal(c.material.basePrice, 5);
  assert.equal(c.material.materialPerLamp, 1);
  assert.equal(c.production.directCostPerStarted, 4);
  assert.equal(c.production.baseCapacity, 100);
  assert.equal(c.production.laborCapacity, 100);
  assert.equal(c.economy.fixedCostMonthly, 350);
  assert.equal(c.start.rawMaterials, 80);
  assert.equal(c.start.rawInventoryValue, 400);
  assert.equal(c.start.finishedGoods, 0);
  assert.equal(c.start.qualityScore, 50);
  assert.equal(c.production.baseDefectRate, 0.04);
  assert.equal(c.start.equipmentCondition, 80);
  assert.equal(c.production.maintenanceCost, 80);
  assert.equal(c.production.equipmentWearPerMonth, 4);
  assert.equal(c.production.productionTimeMonths, 0);
  assert.equal(c.production.wipModeled, false);
  assert.equal(c.start.reputation, 70);
  assert.equal(c.start.cashBalance, 2400);
  assert.equal(c.start.reserveBalance, 300);
  assert.ok(c.start.reserveBalance <= c.start.cashBalance);
  assert.equal(c.economy.initialOwnerCapital, c.start.cashBalance + c.start.rawInventoryValue);
  assert.equal(c.production.baseUnitCostBeforeDefect, c.material.basePrice + c.production.directCostPerStarted);
});
