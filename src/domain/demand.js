// @ts-check
/**
 * Чистая модель спроса (раздел 8.1–8.4, G.6).
 * Разделяет ожидаемый (центральный) прогноз с диапазоном и реализованный спрос месяца:
 * реализованный спрос выбирается внутри объявленного заранее диапазона детерминированным
 * параметром demandRoll ∈ [−1, 1] (который берётся из (seed, monthIndex), а не из Math.random).
 */
import { clamp, roundIntHalfUp } from './math.js';

/**
 * Ценовой множитель 8.1: clamp(0.55, 1.45, 1 − эластичность × (цена − базовая) / базовая).
 * Если передана marketReferencePrice (событие конкурента I.4), отсчёт идёт от рыночной цены конкурента.
 */
export function priceMultiplier(price, cfg, referencePrice) {
  const base = referencePrice !== undefined && referencePrice > 0 ? referencePrice : (cfg.basePrice ?? 20);
  const safePrice = Number.isFinite(Number(price)) && Number(price) > 0 ? Number(price) : base;
  return clamp(cfg.minPriceMult ?? 0.55, cfg.maxPriceMult ?? 1.45, 1 - (cfg.elasticity ?? 1) * (safePrice - base) / base);
}

export function qualityMultiplier(qualityScore, cfg) {
  return clamp(cfg.minQualityMult ?? 0.75, cfg.maxQualityMult ?? 1.25, 0.75 + 0.5 * clamp(0, 100, qualityScore) / 100);
}

export function advertisingMultiplier(adsBudget, cfg) {
  const budget = Math.max(0, adsBudget || 0);
  if (budget <= 0) return 1;
  const baseBudget = cfg.adBaseBudget || 100;
  const coef = cfg.adCoefficient ?? 0.12;
  return 1 + Math.min(cfg.maxAdBoost ?? 0.25, Math.log(1 + budget / baseBudget) * coef);
}

export function reputationMultiplier(reputation, cfg) {
  const baseRep = cfg.reputationBase || 70;
  return clamp(cfg.minReputationMult ?? 0.8, cfg.maxReputationMult ?? 1.2, (reputation ?? baseRep) / baseRep);
}

/**
 * Прогноз спроса и реализованный спрос в пределах диапазона (8.1, 8.4, G.6).
 * @param {object} params
 * @param {number} params.price — цена за одну лампу, УЕ
 * @param {number} params.adsBudget — рекламный бюджет, УЕ
 * @param {number} [params.qualityScore] — качество 0..100 (по умолчанию 50)
 * @param {number} [params.reputation] — репутация 0..100 (по умолчанию reputationBase)
 * @param {number} [params.seasonalityMultiplier=1]
 * @param {number} [params.eventDemandMultiplier=1]
 * @param {number} [params.marketReferencePrice] — референс цены конкурента из события I.4 (изменяет ценовое окружение, не списывает деньги напрямую)
 * @param {string} [params.competitorName] — подпись вымышленного конкурента для объяснения
 * @param {number} [params.demandAddUnits=0] — дополнительные условные покупки из-за мероприятия (не доп. заказ — доп. заказ считается отдельно в G.1 шаге 8!)
 * @param {number} [params.noiseShare] — ширина диапазона (например 0.05 = ±5%); если не задана, берётся cfg.noiseShare
 * @param {number} [params.demandRoll=0] — положение факта внутри диапазона в долях от половины ширины: от −1 (нижняя граница) до +1 (верхняя граница), 0 = середина
 * @param {object} cfg — cfg.demand из конфига сценария
 */
export function computeDemandForecast(params = {}, cfg = {}) {
  const rawPrice = Number(params.price);
  const price = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : (cfg.basePrice ?? 20);
  const marketRef = (typeof params.marketReferencePrice === 'number' && params.marketReferencePrice > 0) ? params.marketReferencePrice : (cfg.basePrice ?? 20);
  const pMult = priceMultiplier(price, cfg, params.marketReferencePrice);
  const qRaw = Number(params.qualityScore);
  const qualityScore = Number.isFinite(qRaw) ? clamp(0, 100, qRaw) : 50;
  const rRaw = Number(params.reputation);
  const reputation = Number.isFinite(rRaw) ? clamp(0, 100, rRaw) : (cfg.reputationBase ?? 70);
  const overduePayablesSum = Math.max(0, round2Safe(params.overduePayablesSum ?? 0));
  const qMult = qualityMultiplier(qualityScore, cfg);
  const aMult = advertisingMultiplier(params.adsBudget, cfg);
  const rMult = reputationMultiplier(reputation, cfg);
  const seasonMult = params.seasonalityMultiplier ?? 1;
  const eventMult = (params.eventDemandMultiplier ?? 1) * (params.competitorPriceShiftMult ?? 1);
  const addUnits = params.demandAddUnits || 0;
  const baseDemand = Math.max(0, Number.isFinite(Number(cfg.baseDemand)) ? Number(cfg.baseDemand) : 75);
  const rawDemandFloat = baseDemand * pMult * qMult * aMult * rMult * seasonMult * eventMult + addUnits;
  const expected = roundIntHalfUp(clamp(0, cfg.maxDemandCap ?? 500, rawDemandFloat));
  const noise = params.noiseShare !== undefined ? clamp(0, 0.5, params.noiseShare) : clamp(0, 0.5, cfg.noiseShare ?? 0);
  const cap = cfg.maxDemandCap ?? 500;
  const low = Math.max(0, Math.floor(expected * (1 - noise)));
  const high = Math.min(cap, Math.ceil(expected * (1 + noise)));
  const roll = clamp(-1, 1, typeof params.demandRoll === 'number' && Number.isFinite(params.demandRoll) ? params.demandRoll : 0);
  const realized = noise > 0
    ? clamp(low, high, roundIntHalfUp(clamp(0, cap, rawDemandFloat * (1 + roll * noise))))
    : expected;

  const noisePct = Math.round(noise * 1000) / 10;
  // 8 факторов из §8.1 — в порядке списка промта, все видимые, без скрытых коэффициентов.
  const factors = [
    {
      key: 'price',
      label: 'Цена относительно базовой',
      value: price,
      reference: marketRef,
      multiplier: pMult,
      explanation: params.marketReferencePrice !== undefined && params.marketReferencePrice !== (cfg.basePrice ?? 20)
        ? `ценовой ориентир рынка сейчас ${formatNum(marketRef)} УЕ (карточка рынка), ваша цена ${formatNum(price)} УЕ — множитель ${formatMult(pMult)}`
        : (price === marketRef
          ? `цена равна базовой ${formatNum(marketRef)} УЕ — множитель ${formatMult(pMult)}`
          : (price > marketRef ? `цена ${formatNum(price)} УЕ выше базовой ${formatNum(marketRef)} УЕ — часть покупателей выбирает дешевле (множитель ${formatMult(pMult)})` : `цена ${formatNum(price)} УЕ ниже базовой ${formatNum(marketRef)} УЕ — ценовой множитель ${formatMult(pMult)} (в пределах ${formatMult(cfg.minPriceMult ?? 0.55)}–${formatMult(cfg.maxPriceMult ?? 1.45)})`)),
      formulaNote: `clamp(${formatNum(cfg.minPriceMult ?? 0.55)}, ${formatNum(cfg.maxPriceMult ?? 1.45)}, 1 − ${formatNum(cfg.elasticity ?? 1)} × (цена − ориентир) / ориентир)`,
    },
    {
      key: 'quality',
      label: 'Качество товара',
      value: qualityScore,
      multiplier: qMult,
      explanation: `при качестве ${Math.round(qualityScore)} баллов из 100 множитель ${formatMult(qMult)} (границы ${formatMult(cfg.minQualityMult ?? 0.75)}–${formatMult(cfg.maxQualityMult ?? 1.25)})`,
      formulaNote: `clamp(${formatNum(cfg.minQualityMult ?? 0.75)}, ${formatNum(cfg.maxQualityMult ?? 1.25)}, 0,75 + 0,5 × качество / 100)`,
    },
    {
      key: 'reputation',
      label: 'Репутация и удовлетворённость клиентов',
      value: reputation,
      multiplier: rMult,
      explanation: `при ${Math.round(reputation)} баллах доверия (ориентир ${cfg.reputationBase ?? 70} баллов = 1,00) множитель ${formatMult(rMult)} в пределах ${formatMult(cfg.minReputationMult ?? 0.8)}–${formatMult(cfg.maxReputationMult ?? 1.2)}`,
      formulaNote: `clamp(${formatNum(cfg.minReputationMult ?? 0.8)}, ${formatNum(cfg.maxReputationMult ?? 1.2)}, репутация / ${formatNum(cfg.reputationBase ?? 70)})`,
    },
    {
      key: 'ads',
      label: 'Реклама',
      value: params.adsBudget ?? 0,
      multiplier: aMult,
      explanation: params.adsBudget > 0
        ? `реклама на ${formatNum(params.adsBudget)} УЕ действует только в этом месяце: логарифмический (убывающий) эффект, не больше +${Math.round((cfg.maxAdBoost ?? 0.25) * 100)}% к множителю — сейчас ${formatMult(aMult)}`
        : 'реклама не заказывалась (0 УЕ) — множитель рекламы 1,00, скрытых расходов и автоматических изменений репутации от рекламы нет',
      formulaNote: `1 + min(${formatNum(cfg.maxAdBoost ?? 0.25)}, log(1 + реклама / ${formatNum(cfg.adBaseBudget || 100)}) × ${formatNum(cfg.adCoefficient ?? 0.12)})`,
    },
    {
      key: 'season',
      label: 'Сезонность',
      value: seasonMult,
      multiplier: seasonMult,
      explanation: seasonMult === 1 ? 'сезонный множитель этого месяца равен 1,00 (обычный сезон по сценарию)' : `сезонность месяца задана сценарием заранее: множитель ${formatMult(seasonMult)}`,
      formulaNote: 'сезонный множитель месяца из открытых параметров сценария (в обучении 1,00)',
    },
    {
      key: 'deadlines',
      label: 'Выполнение сроков',
      value: overduePayablesSum,
      multiplier: 1,
      includedIn: 'reputation',
      explanation: overduePayablesSum > 0
        ? `Сейчас есть просроченные к оплате счета на сумму ${formatNum(round2Safe(overduePayablesSum))} УЕ. В этой модели выполнение сроков влияет на спрос через репутацию (доверие): непогашенные после восстановления счета с наступившим сроком (срок не позже завершённого месяца) снижают репутацию на 2 балла при переходе к следующему месяцу, а сорванная отгрузка принятого доп. заказа — ещё на 2 балла. Этот минус репутации учитывается в множителе «Репутация» следующего месяца, поэтому повторно умножать спрос здесь не нужно (множитель 1,00 — защита от двойного счёта).`
        : `Просроченных счетов к оплате на начало месяца нет (0 УЕ). Если оставить после восстановления непогашенные счета или сорвать принятый дополнительный заказ, репутация снизится на 2 балла (см. множитель «Репутация» следующих месяцев) — отдельного скрытого множителя за сроки нет (1,00).`,
      formulaNote: 'действует через репутацию будущих месяцев (повторно не умножается, чтобы не считать один фактор дважды)',
    },
    {
      key: 'event',
      label: 'Событие месяца',
      value: eventMult,
      multiplier: eventMult,
      explanation: eventMult === 1 ? 'карточка месяца не меняет множитель спроса (1,00)' : `известная карточка месяца меняет спрос множителем ${formatMult(eventMult)} (применяется один раз в открытом порядке)`,
      formulaNote: 'множитель спроса активных карточек месяца из блока «Новости»',
    },
  ];
  if (params.marketReferencePrice !== undefined && params.marketReferencePrice !== (cfg.basePrice ?? 20)) {
    factors.push({
      key: 'competitor', label: 'Ценовое окружение конкурента', value: marketRef, multiplier: 1,
      explanation: `вымышленный конкурент ${params.competitorName ? `«${params.competitorName}»` : ''} выставил цену ${formatNum(marketRef)} УЕ — это меняет точку сравнения для ценового множителя выше, а не списывает деньги напрямую`,
    });
  }
  if (addUnits !== 0) {
    factors.push({ key: 'demandAdd', label: 'Дополнительный спрос события (шт.)', value: addUnits, multiplier: 1, explanation: `${addUnits > 0 ? '+' : ''}${addUnits} шт. к спросу по условиям карточки (складывается последним слагаемым)` });
  }
  factors.push({
    key: 'noise',
    label: 'Сценарная неопределённость',
    value: noisePct,
    noisePercent: noisePct,
    range: { low, high },
    multiplier: 1,
    explanation: noise > 0
      ? `фактический спрос месяца отклоняется от ориентира ${expected} ламп в пределах ±${formatNum(noisePct)} % — от ${low} до ${high} шт. Конкретная точка внутри этого диапазона определяется заранее заданным seed партии и воспроизводима, а до хода неизвестна; для центрального ориентира множитель равен 1,00.`
      : 'шум спроса выключен (0 %) — ожидаемый спрос равен ориентиру, диапазон сузился до одной точки (фиксированный спрос сценария)',
    formulaNote: `low = max(0, floor(ориентир × (1 − ${formatNum(noisePct)}%))), high = min(${cap}, ceil(ориентир × (1 + ${formatNum(noisePct)}%)))`,
  });

  return {
    baseDemand,
    noiseShareValue: noise,
    maxDemandCap: cap,
    marketReferencePrice: marketRef,
    expected,
    expectedFloat: Math.round(rawDemandFloat * 1000) / 1000,
    low,
    high,
    realized,
    rangeText: low === high ? `${expected} ламп (фиксированный спрос сценария)` : `примерно от ${low} до ${high} ламп (ориентир ${expected})`,
    noisePercent: Math.round(noise * 1000) / 10,
    factors,
  };
}

function formatMult(m) {
  return m.toFixed(2).replace('.', ',');
}

function formatNum(n) {
  return String(n).replace('.', ',');
}

function round2Safe(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}


function formatRuShort(v, digits = 2) {
  return Number(v).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

/**
 * После хода (§8.4): объяснение, какой фактор изменил фактический результат по сравнению с серединой диапазона
 * и как карточки месяца повлияли на саму середину и на фактические продажи. Все числа — из totals одного расчёта.
 */
export function computeDemandDeviationFacts(t) {
  const expected = Number(t.demandExpected ?? 0);
  const realized = Number(t.demandRealized ?? 0);
  const earlyExpected = Number(t.demandEarlyExpected ?? expected);
  const diff = realized - expected;
  const noisePct = Number(t.noisePercentRange ?? 0);
  const low = Number(t.demandLow ?? expected);
  const high = Number(t.demandHigh ?? expected);

  const centerText = diff === 0
    ? `Фактический спрос (${realized} шт.) совпал с серединой объявленного диапазона (${expected} ламп).`
    : `Фактический спрос (${realized} шт.) отклонился от середины диапазона (${expected} ламп) на ${diff > 0 ? '+' : '−'}${Math.abs(diff)} шт. ${diff > 0 ? 'в сторону большего' : 'в сторону меньшего'} спроса.`;
  const uncertaintyText = noisePct > 0
    ? `Этот сдвиг — сценарная неопределённость: заранее объявленный предел колебания ±${formatRuShort(noisePct, 1)} % (итоговый диапазон ${low}–${high} шт. с учётом округления до целых ламп). Точка внутри диапазона выбрана детерминированно по seed партии, а не перебрасывается при открытии отчёта.`
    : 'Шум спроса в этом режиме выключен (0 %): фактический спрос равен середине диапазона.';

  let centerCause = '';
  const evMult = Number(t.eventDemandMultiplier ?? 1);
  const addUnits = Number(t.eventDemandAddUnits ?? 0);
  const mRef = Number(t.marketReferencePrice || t.basePrice || 0);
  const bPrice = Number(t.basePrice || 0);
  if (evMult !== 1 || addUnits !== 0 || (mRef > 0 && bPrice > 0 && mRef !== bPrice) || expected !== earlyExpected) {
    const parts = [];
    if (evMult !== 1) parts.push(`множитель спроса от карточек месяца = ${formatRuShort(evMult, 4)}`);
    if (addUnits !== 0) parts.push(`прямая добавка спроса от карточек = ${addUnits > 0 ? '+' : ''}${addUnits} шт.`);
    if (mRef > 0 && bPrice > 0 && mRef !== bPrice) parts.push(`точка сравнения цены изменена рыночным событием с базовых ${formatRuShort(bPrice)} УЕ на ${formatRuShort(mRef)} УЕ`);
    centerCause = `Сам ориентир (середина) изменился с ${earlyExpected} шт. (оценка ваших решений до множителей события) до ${expected} шт. из-за факторов рынка месяца: ${parts.join(', ') || 'совокупность множителей события'}.`;
  } else {
    centerCause = `Множитель и добавка карточек месяца не сдвигали ориентир спроса: оценка без влияния события и середина диапазона равны ${expected} шт.`;
  }

  const stockPool = Number(t.fgPoolQtyBeforeSales ?? t.sold ?? 0);
  const extraSold = Number(t.extraOrderSold || 0);
  const marketSold = Number(t.marketSold ?? Math.max(0, Number(t.sold || 0) - extraSold));
  const unmet = Number(t.unmetDemand || 0);
  const salesLine = `Продано фактически ${Number(t.sold ?? 0)} ламп: рыночный спрос был ${realized} шт., а годных ламп к продаже (старый остаток + годные новой партии − списанная порча) было не больше ${stockPool} шт.${extraSold > 0 ? ` Из общего количества проданного ${extraSold} шт. отгружено по принятому дополнительному заказу (по его отдельной цене ${formatRuShort(t.extraOrderUnitPrice)} УЕ), а обычному рынку — ${marketSold} шт. по цене плана ${formatRuShort(t.price)} УЕ` : ` все ${marketSold} шт. проданы обычному рынку по цене плана ${formatRuShort(t.price)} УЕ`}.${unmet > 0 ? ` Неудовлетворённый спрос — ${unmet} шт.: это упущенная возможность выручки, а не списанный с кассы убыток.` : ''}`;

  return {
    centerDiffUnits: diff,
    centerText, uncertaintyText, centerCause, salesLine,
    mainFactorLabel: Math.abs(diff) > 0
      ? 'Сценарная неопределённость (факт внутри заранее объявленного диапазона ±' + formatRuShort(noisePct, 1) + ' %)'
      : (expected !== earlyExpected ? 'Условия события месяца (сдвинули середину диапазона)' : 'Запас на складе / цена игрока и спокойный диапазон спроса'),
    lines: [
      `${centerText} ${uncertaintyText}`,
      centerCause,
      salesLine,
    ],
  };
}
