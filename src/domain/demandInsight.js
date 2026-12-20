// @ts-check
/**
 * Помощники прозрачного спроса для интерфейса («Как рассчитан прогноз?», сравнение цены и скидки в §8.1–8.4).
 * Модуль НЕ рисует DOM и не хранит состояние: все числа берутся из чистого расчётного ядра (`simulateMonth` / `computeDemandForecast`).
 */

import { clamp, round2 } from './math.js';
import { prepareMonth, simulateMonth, defaultDraftPlanForMonth } from './resolveMonth.js';
import { computeDemandForecast } from './demand.js';

function fmtRu(v, digits = 2) {
  const n = Number.isFinite(Number(v)) ? Number(v) : 0;
  return n.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

/**
 * Готовая модель блока «Как рассчитан прогноз?» (§8.1, §8.4, §5.3).
 * Принимает отчёт `simulateMonth` (тот же, из которого UI рисует панель «План сейчас»), поэтому цифры в пояснении
 * и цифры на панели прогноза никогда не расходятся.
 *
 * @param {object} simReport — отчёт из simulateMonth(game, plan, cfg)
 * @param {object} cfg — полный конфиг сценария (или config.engineConfig — один и тот же объект)
 */
export function explainHowDemandCalculated(simReport, cfg) {
  const t = (simReport && simReport.totals) || {};
  const input = (simReport && simReport.input) || {};
  const dCfg = (cfg && cfg.demand) || {};
  const baseDemand = t.baseDemand ?? dCfg.baseDemand ?? 75;
  const basePrice = t.basePrice ?? dCfg.basePrice ?? 20;
  const price = t.price ?? input.plan?.price ?? basePrice;
  const quality = t.demandFactors?.find(f => f.key === 'quality')?.value ?? 50;
  const ads = t.adsBudget ?? input.plan?.ads ?? 0;

  const mFor = (key, fallback = 1) => {
    const f = (t.demandFactors || []).find(x => x.key === key);
    if (f && typeof f.multiplier === 'number') return f.multiplier;
    if (key === 'price') return t.priceMultiplier ?? fallback;
    if (key === 'quality') return t.qualityMultiplier ?? fallback;
    if (key === 'ads') return t.adsMultiplier ?? fallback;
    if (key === 'reputation') return t.reputationMultiplier ?? fallback;
    if (key === 'season') return t.seasonalityMultiplier ?? fallback;
    if (key === 'event') return t.eventDemandMultiplier ?? fallback;
    return fallback;
  };

  const pM = mFor('price');
  const qM = mFor('quality');
  const rM = mFor('reputation');
  const aM = mFor('ads');
  const sM = mFor('season');
  const eM = mFor('event');
  const addU = t.eventDemandAddUnits || 0;
  const cap = dCfg.maxDemandCap ?? 500;
  const noisePct = t.noisePercentRange ?? (dCfg.noiseShare ?? 0) * 100;

  const formulaText = 'Ориентир (середина) = округление до целой лампы( max(0, min(потолок спроса, базовый спрос × множитель цены × множитель качества × множитель репутации × множитель рекламы × сезонный множитель × множитель события + добавка штук от события)) ). Продажи ≤ годным лампам на складе (с учётом принятого доп. заказа).';
  const substitutedFormula = `${baseDemand} × ${fmtRu(pM)} (цена) × ${fmtRu(qM)} (качество) × ${fmtRu(rM)} (репутация) × ${fmtRu(aM)} (реклама) × ${fmtRu(sM)} (сезон) × ${fmtRu(eM)} (событие)${addU ? ` + ${addU} шт. (событие)` : ''} → ориентир ${t.demandExpected} ламп, диапазон ${t.demandLow}–${t.demandHigh} ламп (±${fmtRu(noisePct, 1)} %).`;

  const factorCards = (t.demandFactors || []).map(f => ({
    key: f.key,
    label: f.label,
    value: f.value,
    multiplierText: f.multiplier !== undefined ? fmtRu(f.multiplier, 4) : '—',
    explanation: f.explanation,
    formulaNote: f.formulaNote || '',
    ruleNote: f.includedIn ? 'Уже учтено в другом множителе (без двойного счёта)' : '',
  }));

  const coeffTable = [
    { name: 'Базовый спрос месяца', value: `${baseDemand} ламп`, source: 'cfg.demand.baseDemand' },
    { name: 'Базовая цена', value: `${basePrice} УЕ`, source: 'cfg.demand.basePrice' },
    { name: 'Эластичность цены', value: fmtRu(dCfg.elasticity ?? 1), source: 'cfg.demand.elasticity' },
    { name: 'Границы множителя цены', value: `${fmtRu(dCfg.minPriceMult ?? 0.55)}–${fmtRu(dCfg.maxPriceMult ?? 1.45)}`, source: 'cfg.demand.minPriceMult / maxPriceMult' },
    { name: 'Границы множителя качества', value: `${fmtRu(dCfg.minQualityMult ?? 0.75)}–${fmtRu(dCfg.maxQualityMult ?? 1.25)}`, source: 'cfg.demand.minQualityMult / maxQualityMult' },
    { name: 'Рекламный масштаб и коэффициент', value: `${dCfg.adBaseBudget ?? 100} УЕ и ${fmtRu(dCfg.adCoefficient ?? 0.12)}`, source: 'cfg.demand.adBaseBudget / adCoefficient' },
    { name: 'Потолок прибавки рекламы', value: `+${Math.round((dCfg.maxAdBoost ?? 0.25) * 100)} % к множителю`, source: 'cfg.demand.maxAdBoost' },
    { name: 'Множитель репутации (ориентир и пределы)', value: `ориентир ${dCfg.reputationBase ?? 70}, границы ${fmtRu(dCfg.minReputationMult ?? 0.8)}–${fmtRu(dCfg.maxReputationMult ?? 1.2)}`, source: 'cfg.demand.reputationBase / minReputationMult / maxReputationMult' },
    { name: 'Верхняя сценарная граница спроса', value: `не более ${cap} ламп в месяц`, source: 'cfg.demand.maxDemandCap' },
    { name: 'Предел шума в этом расчёте', value: noisePct === 0 ? '0 % (фиксированный спрос)' : `±${fmtRu(noisePct, 1)} % по seed партии`, source: 'настройка «Фиксированный спрос» или cfg.demand.noiseShare сценария' },
  ];

  return {
    title: 'Как рассчитан прогноз?',
    periodLabel: input.periodLabel || `Месяц ${input.monthIndex ?? 1}`,
    disclaimer: 'Прогноз — не гарантия. Это учебная формула модели ламп, а не исследование реального рынка.',
    sourceText: `Источник допущений: параметры сценария «${input.scenarioName || cfg?.scenario?.name || 'Обучение'}», ваш текущий план (цена ${fmtRu(price)} УЕ, реклама ${fmtRu(ads)} УЕ) и карточки месяца, известные до подтверждения. Незавершённый ввод полей здесь не считается нулём.`,
    assumptions: {
      baseDemand,
      basePrice,
      price,
      qualityScore: quality,
      adsBudget: ads,
      seasonalityMultiplier: sM,
      eventDemandMultiplier: eM,
      noisePercent: noisePct,
      demandLow: t.demandLow,
      demandHigh: t.demandHigh,
      demandCenter: t.demandExpected,
    },
    formulaText,
    substitutedFormula,
    factors: factorCards,
    coefficients: coeffTable,
    stockNote: `Важно: спрос (${t.demandExpected} ламп в центре) и продажи — не одно и то же. Продать можно не больше, чем есть годных ламп на складе (в этом прогнозе доступный пул годных ламп до продаж — ${t.fgPoolQtyBeforeSales ?? '—'} шт.), поэтому ожидаемые отгрузки в модели — ${t.sold ?? '—'} шт.`,
    fixedByScenario: [
      `Базовый спрос ${baseDemand} ламп и базовая цена ${basePrice} УЕ заданы сценарием (меняются только событиями в их явных пределах).`,
      `Пределы множителей и потолок спроса (${cap} ламп) заданы сценарием и не меняются после подтверждения плана.`,
      `Предельный разброс спроса (±${fmtRu(noisePct, 1)} %) известен до хода и не расширяется задним числом.`,
    ],
    roundingNote: 'На экране суммы округлены для удобства. Из-за округления итог может отличаться от суммы отображённых строк на небольшую величину.',
  };
}

/**
 * Сравнение текущей цены плана со скидочными вариантами (§8.2, §8.4):
 * - один снимок game, одинаковые активные карточки, один общий demandRoll (по умолчанию 0 — середина диапазона);
 * - показывает новый ожидаемый объём, продажи с учётом запаса, выручку, валовую прибыль и её приблизительное изменение;
 * - не обещает, что скидка обязательно увеличит продажи или прибыль (при ограниченном спросе/запасе явно говорит об этом);
 * - чистый расчёт: исходный game, его draftPlan, журнал и rngSeed/rngStep не меняются.
 */
export function simulatePriceDiscounts(gameInput, rawPlan, cfg, options = {}) {
  const prepared = prepareMonth(structuredCloneSafe(gameInput), cfg, options);
  const def = defaultDraftPlanForMonth(prepared, cfg);
  const baseMerged = { ...def, ...structuredCloneSafe(rawPlan || {}) };
  const givenPrice = Number(baseMerged.price);
  const basePlanPrice = Number.isFinite(givenPrice) && givenPrice > 0 ? round2(givenPrice) : (cfg.demand?.basePrice ?? 20);

  const discountPercents = Array.isArray(options.discountPercents)
    ? options.discountPercents.slice(0, 2).map(x => clamp(0, 90, Number(x) || 0))
    : [10, 20];

  const sharedRoll = options.demandRoll !== undefined ? clamp(-1, 1, options.demandRoll) : 0;
  const sharedOptions = {
    ...options,
    activeEvents: options.activeEvents !== undefined ? options.activeEvents : (prepared.currentMonthEvents || []),
    demandRoll: sharedRoll,
  };
  const simOpts = { ...sharedOptions };
  delete simOpts.discountPercents;

  const specs = [{ label: `Текущая цена плана (${fmtRu(basePlanPrice)} УЕ)`, price: basePlanPrice, discountPercent: 0, isBaseline: true }];
  for (const pct of discountPercents) {
    const p = Math.max(0.5, round2(basePlanPrice * (1 - pct / 100)));
    if (specs.some(s => Math.abs(s.price - p) < 1e-9)) continue; // одинаковая цена после округления — не дублируем пустую карточку
    specs.push({
      label: pct === 0 ? `Цена ${fmtRu(p)} УЕ` : `Скидка ${fmtRu(pct, 1)} % от цены плана → ${fmtRu(p)} УЕ`,
      price: p, discountPercent: pct, isBaseline: false,
    });
  }
  if (specs.length === 1) {
    const alt = round2(Math.max(0.5, (cfg.demand?.basePrice ?? 20) * 0.85));
    if (alt !== basePlanPrice) specs.push({ label: `Вариант со скидкой к текущей цене → ${fmtRu(alt)} УЕ`, price: alt, discountPercent: round2((1 - alt / basePlanPrice) * 100), isBaseline: false });
  }

  const refUnitCost = round2((cfg.material?.basePrice ?? 5) * (cfg.material?.materialPerLamp ?? 1) + (cfg.production?.directCostPerStarted ?? 4));
  const reports = specs.map(s => ({ spec: s, r: simulateMonth(prepared, { ...baseMerged, price: s.price }, cfg, simOpts) }));
  const baseT = reports[0].r.totals;

  const items = reports.map(({ spec, r }) => {
    const t = r.totals;
    const gpDelta = round2(t.grossProfit - baseT.grossProfit);
    const dExpectedDelta = t.demandExpected - baseT.demandExpected;
    const stockLimited = t.marketSold < t.demandExpected;
    let comment = '';
    if (spec.isBaseline) {
      comment = `Ваша текущая цена ${fmtRu(t.price)} УЕ: ценовой множитель ${fmtRu(t.priceMultiplier, 2)}, ориентир спроса ${t.demandExpected} ламп (${t.demandLow}–${t.demandHigh}).`;
    } else if (stockLimited && Math.abs(t.sold - baseT.sold) < 1e-9) {
      const afterExtraStock = Math.max(0, (t.fgPoolQtyBeforeSales ?? 0) - (t.extraOrderSold || 0));
      comment = `Скидка меняет цену продажи, но ожидаемые продажи обычному рынку в этом прогоне остались ${t.marketSold} шт. (${t.marketSold < t.demandExpected ? `не хватает годного запаса на складе — на рынок после доп. заказа остаётся не больше ${afterExtraStock} шт.` : 'рыночный спрос и так ограничен условиями сценария'}). Снижение цены в этой ситуации не даёт дополнительных продаж: валовая прибыль меняется на ${fmtSignedDelta(gpDelta)} УЕ.`;
    } else if (t.sold > baseT.sold) {
      comment = gpDelta >= 0
        ? `Скидка увеличила ожидаемые продажи с ${baseT.sold} до ${t.sold} шт. (+${t.sold - baseT.sold} шт.), и валовая прибыль в этом прогоне выросла на +${fmtRu(gpDelta)} УЕ. Это прогноз при заданных допущениях, а не обещание результата (часть спроса ещё и колеблется в диапазоне ${t.demandLow}–${t.demandHigh}).`
        : `Продаж в штуках стало больше (${baseT.sold} → ${t.sold} шт., +${t.sold - baseT.sold}), но заработок на каждой лампе упал сильнее: ожидаемая валовая прибыль снизилась на ${fmtRu(Math.abs(gpDelta))} УЕ. «Продать больше» и «заработать больше» — разные цели (§8.2).`;
    } else {
      comment = `В этой модели скидка от ${fmtRu(basePlanPrice)} УЕ до ${fmtRu(t.price)} УЕ не увеличила ожидаемые продажи (${baseT.sold} → ${t.sold} шт.): продажи упираются либо в количество ламп на складе, либо в ограничения спроса сценария. Потому что цена ниже, валовая прибыль меняется на ${fmtSignedDelta(gpDelta)} УЕ.`;
    }

    const belowCost = t.price < refUnitCost;
    return {
      label: spec.label,
      isBaseline: spec.isBaseline,
      discountPercent: spec.discountPercent,
      price: t.price,
      demandExpected: t.demandExpected,
      demandLow: t.demandLow,
      demandHigh: t.demandHigh,
      demandRangeText: `${t.demandLow}–${t.demandHigh} ламп (ориентир ${t.demandExpected})`,
      expectedDemandChangeUnits: dExpectedDelta,
      expectedSales: t.sold,
      marketSold: t.marketSold,
      expectedSalesChangeUnits: t.sold - baseT.sold,
      revenue: t.revenue,
      cogs: t.cogs,
      grossProfit: t.grossProfit,
      grossProfitDeltaVsCurrent: gpDelta,
      netResult: t.netResult,
      cashEnd: t.cashEnd,
      stockLeft: t.fgQtyEnd,
      stockLimited,
      belowUnitCostWarning: belowCost
        ? `Цена ${fmtRu(t.price)} УЕ ниже ориентировочной производственной себестоимости ${fmtRu(refUnitCost)} УЕ — эксперимент разрешён, но каждая проданная лампа может убыточна по производственным затратам.`
        : null,
      comment,
    };
  });

  return {
    title: 'Цена и скидка: спрос против маржи',
    periodLabel: sharedRoll === 0
      ? `Месяц ${prepared.monthIndex} — сравнение на одном снимке и в центре диапазона спроса`
      : `Месяц ${prepared.monthIndex} — сравнение на одном снимке при одном общем положении в диапазоне спроса`,
    basePriceOfComparison: basePlanPrice,
    items,
    ruleText: 'Изменение цены может повлиять на спрос: формула ценового множителя уменьшает спрос при цене выше ориентира и увеличивает при цене ниже (в заданных сценарием пределах). Но «продать больше» и «заработать больше» — разные цели. Модель НЕ обещает, что снижение цены обязательно увеличит продажи, особенно когда спрос ограничен сценарием или на складе мало годных ламп.',
    simulationNote: 'Все варианты рассчитаны одним и тем же движком на одном исходном состоянии мастерской, одних карточках месяца и в центре диапазона спроса (или при одном общем demandRoll), поэтому отличия — от цены, а не от удачи. Прогноз не является гарантией. Открытие этого сравнения не меняет план игрока и его деньги.',
    roundingNote: 'На экране суммы округлены для удобства. Из-за округления итог может отличаться от суммы отображённых строк на небольшую величину.',
  };
}

/**
 * Оценка чувствительности спроса к цене в текущем состоянии (чистая функция спроса без производства):
 * возвращает спрос при вашей цене и при цене на 10 % ниже / 10 % выше — используется в «Новостях»/подсказке §8.2
 * «Перед подтверждением игрок видит, что изменение цены может повлиять на спрос».
 */
export function estimateDemandSensitivityToPrice(game, plan, cfg, options = {}) {
  const dCfg = cfg.demand || {};
  const rawP = Number(plan.price);
  const price = Number.isFinite(rawP) && rawP > 0 ? rawP : (dCfg.basePrice ?? 20);
  const common = {
    qualityScore: game?.qualityScore ?? 50,
    reputation: game?.reputation ?? dCfg.reputationBase ?? 70,
    seasonalityMultiplier: options.seasonalityMultiplier ?? 1,
    eventDemandMultiplier: options.eventDemandMultiplier ?? 1,
    noiseShare: options.noiseShare !== undefined ? options.noiseShare : (dCfg.noiseShare ?? 0.05),
    demandRoll: 0,
  };
  const base = computeDemandForecast({ ...common, price, adsBudget: Math.max(0, Number(plan.ads) || 0) }, dCfg);
  const lowerPrice = round2(Math.max(0.5, price * 0.9));
  const higherPrice = round2(price * 1.1);
  const lower = computeDemandForecast({ ...common, price: lowerPrice, adsBudget: Math.max(0, Number(plan.ads) || 0) }, dCfg);
  const higher = computeDemandForecast({ ...common, price: higherPrice, adsBudget: Math.max(0, Number(plan.ads) || 0) }, dCfg);
  return {
    currentPrice: round2(price),
    currentExpectedDemand: base.expected,
    currentRangeText: base.rangeText,
    lowerPrice,
    lowerExpectedDemand: lower.expected,
    higherPrice,
    higherExpectedDemand: higher.expected,
    text: `Перед подтверждением учитывайте: изменение цены влияет на спрос. При вашей цене ${fmtRu(price)} УЕ ориентир — ${base.rangeText}; если снизить цену примерно на 10 % (до ${fmtRu(lowerPrice)} УЕ), ценовой множитель поднимется и центральная оценка спроса составит ${lower.expected} ламп; при цене ${fmtRu(higherPrice)} УЕ (+10 %) — ${higher.expected} ламп. Это зависимость внутри учебной модели, а не гарантия продаж: продажи ограничены ещё и годными лампами на складе.`,
  };
}

function fmtSignedDelta(d) {
  if (Math.abs(d) < 0.005) return '0';
  return (d > 0 ? '+' : '−') + fmtRu(Math.abs(d));
}

function structuredCloneSafe(v) {
  return JSON.parse(JSON.stringify(v ?? null));
}
