// @ts-check
/**
 * Чистая производственная модель (раздел 6, G.5, J.3, J.5).
 * Работает со стоимостями сырья и готового запаса методом средневзвешенной стоимости.
 */
import { clamp, round2, roundIntHalfUp } from './math.js';

/**
 * Рассчитывает верхний физически допустимый выпуск начатых ламп (6.3, G.5).
 * Формула: min(плановый выпуск, мощность, floor(сырьё/расход), рабочая сила).
 * Если план не задан (null), возвращает предельный доступный объём из ресурсов.
 *
 * @param {object} input
 * @param {number|null} [input.requestedProduction]
 * @param {number} input.effectiveCapacity — фактическая мощность текущего месяца с учётом событий, шт.
 * @param {number} input.laborCapacity — доступная рабочая сила (штук за месяц).
 * @param {number} input.rawKitsAvailable — комплекты сырья на складе, включая пришедшие сегодня закупки.
 * @param {number} input.materialPerLamp — расход комплектов на одну начатую лампу.
 * @returns {{maxFromResources: number, maxByMaterial: number, limits: string[]}}
 */
export function computeMaxProduction(input) {
  const capacity = Math.max(0, Math.floor(input.effectiveCapacity || 0));
  const labor = Math.max(0, Math.floor(input.laborCapacity || 0));
  const raw = Math.max(0, Math.floor(input.rawKitsAvailable || 0));
  const perLamp = input.materialPerLamp > 0 ? input.materialPerLamp : 1;
  const maxByMaterial = Math.floor(raw / perLamp);
  const maxFromResources = Math.min(capacity, maxByMaterial, labor);
  const requested = input.requestedProduction === null || input.requestedProduction === undefined
    ? maxFromResources
    : input.requestedProduction;
  const started = Math.min(Math.max(0, Math.floor(requested)), maxFromResources);
  const limits = [];
  if (started < requested || requested > maxFromResources) {
    if (maxFromResources === maxByMaterial && maxByMaterial < capacity && maxByMaterial <= labor) {
      limits.push('материал');
    }
    if (capacity <= maxByMaterial && capacity <= labor) limits.push('мощность оборудования');
    if (labor < capacity && labor <= maxByMaterial) limits.push('рабочая сила');
  }
  return { maxFromResources, maxByMaterial, limits };
}

/**
 * Рассчитывает долю брака (0..0,30) и вклад каждого фактора по 6.4 и G.5.
 * Обучение текущего месяца в расчёт НЕ передаётся — учитывается только trainingLevel,
 * накопленный к НАЧАЛУ месяца (эффект обучения начинается со следующего месяца, 6.6).
 *
 * @param {object} params
 * @param {number} params.baseDefectRate — базовая доля (0,04 = 4%).
 * @param {number} params.started — начато ламп (целое ≥ 0).
 * @param {number} params.effectiveCapacity — мощность месяца, шт.
 * @param {number} params.equipmentCondition — состояние оборудования ДО текущего обслуживания, 0..100.
 * @param {boolean} [params.maintained=false] — проведено обслуживание в этом месяце перед партией.
 * @param {number} [params.trainingLevel=0] — количество уже завершённых обучений к началу месяца.
 * @param {number} [params.eventDefectAdd=0] — добавка к доле брака от события месяца (доля, например 0,05).
 * @param {object} cfg — конфигурация модели сценария (production).
 * @returns {{defectRate: number, defectPercent: number, factors: {label: string, pp: number}[], loadRatio: number}}
 */
export function computeDefectRate(params, cfg) {
  const started = Math.max(0, Math.floor(params.started || 0));
  const cap = Math.max(1, params.effectiveCapacity || cfg.baseCapacity || 1);
  const loadRatio = started === 0 ? 0 : started / cap;
  const factors = [{ label: 'базовый риск производства', pp: params.baseDefectRate * 100 }];
  let rate = params.baseDefectRate;

  const mildThreshold = cfg.overloadMildThreshold ?? 0.75;
  const highThreshold = cfg.overloadHighThreshold ?? 0.90;
  if (loadRatio > highThreshold) {
    const add = cfg.overloadHighAdd ?? 0.03;
    rate += add;
    factors.push({ label: 'очень высокая загрузка свыше 90% мощности', pp: add * 100 });
  } else if (loadRatio >= mildThreshold) {
    const add = cfg.overloadMildAdd ?? 0.01;
    rate += add;
    factors.push({ label: 'повышенная загрузка от 75% мощности', pp: add * 100 });
  }

  const wearThreshold = cfg.wearThreshold ?? 70;
  const conditionBeforeMaint = clamp(0, 100, params.equipmentCondition ?? 80);
  // Состояние до брак расчёта партии: обслуживание проводится ДО начала партии.
  const conditionBeforeBatch = clamp(0, 100, conditionBeforeMaint + (params.maintained ? (cfg.maintenanceConditionGain ?? 15) : 0));
  // Добавку износа считаем по фактическому состоянию, в котором идёт партия.
  const wearAdd = conditionBeforeBatch < wearThreshold
    ? (wearThreshold - conditionBeforeBatch) * (cfg.wearPerPoint ?? 0.002)
    : 0;
  if (wearAdd > 0) {
    rate += wearAdd;
    factors.push({ label: `износ оборудования (состояние ${Math.round(conditionBeforeBatch)} из 100)`, pp: wearAdd * 100 });
  }

  const eventAdd = params.eventDefectAdd || 0;
  if (eventAdd !== 0) {
    rate += eventAdd;
    factors.push({ label: eventAdd > 0 ? 'особые условия месяца: материалы или проверка качества' : 'улучшение условий партии', pp: eventAdd * 100 });
  }

  const trainingEffect = Math.min(cfg.maxTrainingDefectReduction ?? 0.08, Math.max(0, params.trainingLevel || 0) * (cfg.trainingDefectReduction ?? 0.02));
  if (trainingEffect > 0) {
    rate -= trainingEffect;
    factors.push({ label: 'обучение работников, завершённое ранее', pp: -trainingEffect * 100 });
  }

  const maintenanceEffect = params.maintained ? (cfg.maintenanceDefectReduction ?? 0.02) : 0;
  if (maintenanceEffect > 0) {
    rate -= maintenanceEffect;
    factors.push({ label: 'обслуживание оборудования перед партией', pp: -maintenanceEffect * 100 });
  }

  const bounded = clamp(cfg.minDefectRate ?? 0, cfg.maxDefectRate ?? 0.30, rate);
  return {
    defectRate: bounded,
    defectPercent: bounded * 100,
    factors,
    loadRatio: started === 0 ? 0 : loadRatio,
  };
}

/**
 * Полный расчёт производственной партии и запасов сырья/готовой продукции до продаж.
 * Чистая функция: возвращает новые значения, не мутирует вход.
 * Прямая производственная выплата (4 УЕ за начатую лампу) включается в стоимость партии,
 * поэтому позже входит в COGS только проданных ламп и в стоимость оставшихся ламп на складе.
 * Утилизация забракованных ламп в MVP равна 0 УЕ (6.4): деньги за брак не возвращаются.
 *
 * @param {object} input
 * @param {number} input.rawKitsBefore — комплекты сырья на начало (после поступления прошлых задержек и закупок месяца).
 * @param {number} input.rawValueBefore — стоимость этого сырья в УЕ (по средней цене закупленных партий).
 * @param {number} input.fgQtyBefore — готовые лампы на начало месяца, шт.
 * @param {number} input.fgValueBefore — стоимость готового запаса на начало месяца, УЕ.
 * @param {number} input.requestedProduction — плановое количество начатых ламп, шт.
 * @param {number} input.effectiveCapacity — мощность этого месяца, шт.
 * @param {number} input.laborCapacity — рабочая сила этого месяца, шт.
 * @param {number} input.equipmentCondition — состояние оборудования на начало месяца, 0..100.
 * @param {number} input.trainingLevel — завершённые обучения к началу месяца.
 * @param {number} [input.eventDefectAdd] — влияние события на брак.
 * @param {boolean} [input.maintained] — проведено ли обслуживание перед партией.
 * @param {object} cfg — production config сценария.
 */
export function computeProductionBatch(input, cfg) {
  const materialPerLamp = cfg.materialPerLamp ?? 1;
  const directPerStarted = cfg.directCostPerStarted ?? 4;
  const req = Number.isFinite(input.requestedProduction) ? input.requestedProduction : 0;

  const capInfo = computeMaxProduction({
    requestedProduction: req,
    effectiveCapacity: input.effectiveCapacity,
    laborCapacity: input.laborCapacity,
    rawKitsAvailable: input.rawKitsBefore,
    materialPerLamp,
  });
  // G.5 определяет предварительный выпуск целым через min; план валидируется как целое число,
  // а для прямых вызовов защищаемся от дробного количества начатых единиц.
  const started = Math.min(Math.max(0, Math.floor(req)), capInfo.maxFromResources);

  const kitsUsed = started * materialPerLamp;
  const rawQtyAfter = Math.max(0, input.rawKitsBefore - kitsUsed);
  const avgRawCost = input.rawKitsBefore > 0 ? input.rawValueBefore / input.rawKitsBefore : 0;
  // Если весь сырьевой запас израсходован, обнуляем и его учётную стоимость (без пыли в копейках).
  const materialCostUsed = kitsUsed === 0
    ? 0
    : (kitsUsed === input.rawKitsBefore ? round2(input.rawValueBefore) : round2(kitsUsed * avgRawCost));
  const rawValueAfter = rawQtyAfter === 0 ? 0 : round2(input.rawValueBefore - materialCostUsed);

  const defectInfo = computeDefectRate({
    baseDefectRate: cfg.baseDefectRate ?? 0.04,
    started,
    effectiveCapacity: input.effectiveCapacity,
    equipmentCondition: input.equipmentCondition,
    maintained: Boolean(input.maintained),
    trainingLevel: input.trainingLevel || 0,
    eventDefectAdd: input.eventDefectAdd || 0,
  }, cfg);

  // G.5: брак = round(предварительный_выпуск × доля_брака)
  const defects = started === 0 ? 0 : Math.min(started, roundIntHalfUp(started * defectInfo.defectRate));
  const goodProduced = Math.max(0, started - defects);
  const directCostTotal = round2(started * directPerStarted);
  const batchCostTotal = round2(materialCostUsed + directCostTotal);

  // При положительном годном выпуске затраты брака распределяются в стоимость годных (7.4).
  // При нулевом годном выпуске вся стоимость партии сразу признаётся потерей месяца, чтобы не зависала в запасе.
  const fgAddedValue = started === 0 ? 0 : (goodProduced > 0 ? batchCostTotal : 0);
  const batchLossExpense = goodProduced === 0 ? batchCostTotal : 0;
  const defectCostEmbedded = (started > 0 && goodProduced > 0) ? round2(batchCostTotal * defects / started) : 0;
  const conditionAfterMaint = clamp(0, 100, input.equipmentCondition + (input.maintained ? (cfg.maintenanceConditionGain ?? 15) : 0));
  const equipmentConditionEnd = clamp(0, 100, conditionAfterMaint - (cfg.equipmentWearPerMonth ?? 4));

  const limitReason = buildLimitReason(req, started, capInfo, {
    capacity: input.effectiveCapacity,
    laborCapacity: input.laborCapacity,
    rawKitsBefore: input.rawKitsBefore,
    materialPerLamp,
  });

  return {
    requestedProduction: req,
    started,
    maxFromResources: capInfo.maxFromResources,
    maxByMaterial: capInfo.maxByMaterial,
    rawKitsUsed: kitsUsed,
    rawKitsAfter: rawQtyAfter,
    rawValueAfter,
    materialCostUsed,
    directCostTotal,
    batchCostTotal,
    defectRate: defectInfo.defectRate,
    defectPercent: defectInfo.defectPercent,
    defectFactors: defectInfo.factors,
    defects,
    goodProduced,
    fgAddedValue,
    batchLossExpense,
    defectCostEmbedded,
    equipmentConditionAfterMaint: conditionAfterMaint,
    equipmentConditionEnd,
    limitReason,
  };
}

/**
 * @param {number} requested
 * @param {number} started
 * @param {ReturnType<typeof computeMaxProduction>} capInfo
 * @param {object} info
 */
function buildLimitReason(requested, started, capInfo, info) {
  if (started >= requested) return null;
  const max = capInfo.maxFromResources;
  const reasons = [];
  if (started < requested && info.capacity <= max) reasons.push(`мощность оборудования (${info.capacity} шт. в месяц)`);
  if (started < requested && info.maxByMaterial <= max) reasons.push(`сырьё на складе (${info.rawKitsBefore} компл. при расходе ${info.materialPerLamp} компл. на лампу)`);
  if (started < requested && info.laborCapacity <= max && info.laborCapacity < info.capacity) reasons.push(`доступная рабочая сила (${info.laborCapacity} шт. в месяц)`);
  const unique = Array.from(new Set(reasons));
  return `По плану хотели начать ${requested} ламп, фактически начато ${started}. Ограничение: ${unique.join(' и ') || 'доступные ресурсы'}. Выпуск не может превысить ${max} шт. сейчас.`;
}

/**
 * Оценивает среднюю стоимость одной лампы в доступном пуле готового запаса (без округления внутри).
 * @param {number} fgValuePool — стоимость готового запаса включая поступившие годные лампы, УЕ.
 * @param {number} fgQtyPool — количество доступных к продаже ламп, шт.
 */
export function averageFinishedUnitCost(fgValuePool, fgQtyPool) {
  return fgQtyPool > 0 ? fgValuePool / fgQtyPool : 0;
}
