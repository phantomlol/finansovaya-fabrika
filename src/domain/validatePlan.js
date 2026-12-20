// @ts-check
/**
 * Разбор числового ввода и проверка плана игрока (5.3, 6.3, G.4, H.2, H.3, J.5).
 * Чистые функции, не меняют состояние игры.
 *
 * Три класса предупреждений H.3 (severity + blocksProgress):
 * - error + blocksProgress=true  → блокирующая ошибка (план технически невозможен по формату, знаку, мощности, труду, складу или инструменту сценария);
 * - warning + blocksProgress=false → риск, с которым можно продолжить после прочтения (в т.ч. нехватка СЫРЬЯ под желаемый выпуск — по J.5 и H.7 ядро само ограничит started сырьём и сообщит фактический выпуск!);
 * - info + blocksProgress=false → полезное информационное наблюдение (например план загружает мощность почти полностью, продажи из готового запаса без производства).
 */
import { computeMaxProduction } from './production.js';
import { sumPrincipalDebt } from './finance.js';
import { computeMonthEffects, normalizeEventOptionMap } from './eventModifiers.js';
import { computeDemandForecast } from './demand.js';

/**
 * Безопасный разбор текста числа: поддерживает «22,50» и «22.5», пробелы разрядов.
 * Пустая строка и одиночный минус НЕ превращаются молча в ноль (G.4, 12.13).
 */
export function parseNumberInput(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? { status: 'valid', value: raw } : { status: 'invalid', message: 'Введите конечное число' };
  }
  const s = String(raw ?? '').trim();
  if (s === '') return { status: 'empty', message: 'Поле не заполнено — введите число (0 можно ввести явно)' };
  if (['-', '−', '+', '.', ',', '-,', '-.', '−,', '−.', '+,'].includes(s)) {
    return { status: 'intermediate', message: 'Введите число целиком — одиночный знак или разделитель не считается нулём' };
  }
  const norm = s.replace(/\s+/g, '').replace(/,/g, '.').replace(/−/g, '-');
  if (!/^-?\d+(\.\d+)?$/.test(norm)) {
    return { status: 'invalid', message: 'Введите число без букв (например 20 или 20,50)' };
  }
  const n = Number(norm);
  return Number.isFinite(n) ? { status: 'valid', value: n } : { status: 'invalid', message: 'Число слишком большое' };
}

export const PAYMENT_CATEGORY_ORDER = {
  materials: 1,
  fixed: 2,
  direct: 3,
  interest: 4,
  'loan-principal': 5,
  maintenance: 6,
  training: 7,
  ads: 8,
  tax: 9,
  other: 10,
};

export const SEVERITY_LABELS = {
  error: 'Блокирующая ошибка',
  warning: 'Предупреждение риска',
  info: 'Информационное наблюдение',
};

/**
 * Конструктор сообщения строго из 5 частей H.3:
 * заголовок, факт, последствие, как исправить или проверить, блокирует ли продолжение.
 */
export function makeMessage(severity, code, field, title, fact, consequence, fixText, blocksProgress, fixAction = null) {
  const b = Boolean(blocksProgress);
  return {
    severity,
    code,
    field: field || null,
    title,
    fact,
    consequence,
    fixText,
    blocksProgress: b,
    blockLabel: b ? 'Да — блокирует переход к завершению месяца' : (severity === 'info' ? 'Нет — информационная подсказка' : 'Нет — можно продолжить после прочтения'),
    fixAction,
    extraFixActions: [],
  };
}

function round2SafeLocal(x) { return Math.round(x * 100) / 100; }

function nFmt(v) {
  const n = Math.round((Number(v) || 0) * 100) / 100;
  return n.toLocaleString('ru-RU', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
}

/**
 * Проверяет план на конкретном снимке game.
 * @param {object} game
 * @param {object} plan — сырые значения плана (числа или строки из полей ввода)
 * @param {object} ctx — { activeEvents, toolsAvailable, baseCapacity, effectiveCapacity, priceMaterialsNow, cashShortfallPreview, estUnitCost }
 * @param {object} cfg — полный конфиг сценария (с ключами production, material, economy, warehouse, demand, limits, tools, loan, concentration)
 */
export function validatePlanStructure(game, plan, ctx = {}, cfg) {
  const pCfg = cfg.production || {};
  const mCfg = cfg.material || {};
  const lCfg = cfg.limits || {};
  const tCfg = ctx.toolsAvailable || cfg.tools || {};
  const month = game.monthIndex || 1;
  const activeEvents = ctx.activeEvents || [];
  const eff = computeMonthEffects(activeEvents, normalizeEventOptionMap(plan.eventOption, activeEvents));

  const hardErrors = [];
  const blockErrors = [];
  const warnings = [];
  const info = [];

  const numericPlan = {
    price: undefined,
    production: undefined,
    purchaseRaw: undefined,
    ads: undefined,
    maintenance: 0,
    training: 0,
    desiredReserve: undefined,
    takeLoan: Boolean(plan.takeLoan),
    eventOption: plan.eventOption ?? null,
    supplierPaymentChoice: plan.supplierPaymentChoice === 'credit-1m' ? 'credit-1m' : 'immediate',
  };

  // ── ЦЕНА (> 0, дробные разрешены до 2 знаков, поддержка запятой и точки) ──
  const priceP = parseNumberInput(plan.price);
  if (priceP.status !== 'valid') {
    hardErrors.push(makeMessage('error', 'price-invalid', 'price', 'Проверьте цену за одну лампу',
      `В поле цены введено «${String(plan.price ?? '')}». ${priceP.message}.`,
      'Без числовой цены больше 0 УЕ игра не сможет выставить счёт покупателю (пустое поле и «-» не считаются нулём).',
      'Введите число больше 0 — например 20 или 20,50.', true));
  } else {
    numericPlan.price = priceP.value;
    if (priceP.value <= 0) {
      hardErrors.push(makeMessage('error', 'price-zero', 'price', 'Цена должна быть больше нуля',
        `Введена цена ${nFmt(priceP.value)} УЕ — продажа за 0 или отрицательную цену запрещена правилами модели (G.4).`,
        'Цена 0 УЕ означала бы отдачу ламп даром при трате сырья и аренды.',
        `Укажите цену больше 0 УЕ (базовая цена сценария — ${nFmt(cfg.demand?.basePrice ?? 20)} УЕ).`, true,
        { type: 'set-field', field: 'price', value: cfg.demand?.basePrice ?? 20, label: `Вернуть базовую цену ${nFmt(cfg.demand?.basePrice ?? 20)} УЕ` }));
    } else if (priceP.value > (lCfg.maxPrice ?? 200)) {
      hardErrors.push(makeMessage('error', 'price-max', 'price', 'Цена больше предела сценария',
        `Цена ${nFmt(priceP.value)} УЕ превышает максимум для этого сценария ${nFmt(lCfg.maxPrice ?? 200)} УЕ за лампу.`,
        'Очень большие цены выходят за масштаб учебного примера и обнуляют спрос.',
        `Укажите цену от 1 до ${nFmt(lCfg.maxPrice ?? 200)} УЕ.`, true,
        { type: 'set-field', field: 'price', value: lCfg.maxPrice ?? 200, label: `Установить ${nFmt(lCfg.maxPrice ?? 200)} УЕ` }));
    } else if (typeof (cfg.demand || {}).minPriceLimit === 'number' && cfg.demand.minPriceLimit > 0 && priceP.value < cfg.demand.minPriceLimit) {
      hardErrors.push(makeMessage('error', 'price-below-min-limit', 'price', 'Цена ниже договорного минимума сценария',
        `Введена цена ${nFmt(priceP.value)} УЕ, а в этом сценарии договор устанавливает минимальную цену ${nFmt(cfg.demand.minPriceLimit)} УЕ за лампу.`,
        'Это правило конкретного договора/сценария (G.4), а не абсолютная «бизнес-истина»: в сценариях без такого договора снижение цены ниже себестоимости разрешено как учебный эксперимент.',
        `Установите цену от ${nFmt(cfg.demand.minPriceLimit)} УЕ и выше.`, true,
        { type: 'set-field', field: 'price', value: cfg.demand.minPriceLimit, label: `Установить договорный минимум ${nFmt(cfg.demand.minPriceLimit)} УЕ` }));
    }
  }

  // ── ЦЕЛЫЕ НЕОТРИЦАТЕЛЬНЫЕ КОЛИЧЕСТВА: выпуск и закупка ──
  for (const field of ['production', 'purchaseRaw']) {
    const p = parseNumberInput(plan[field]);
    const fieldTitle = field === 'production' ? 'План производства' : 'Закупка сырья';
    if (p.status !== 'valid') {
      hardErrors.push(makeMessage('error', `${field}-invalid`, field, `Проверьте поле «${fieldTitle}»`,
        `Сейчас введено «${String(plan[field] ?? '')}». ${p.message}.`,
        'Пустая строка или промежуточный текст не заменяются нулём автоматически, чтобы не потерять ваше решение.',
        'Введите целое число от 0 и выше (0 — законное значение: «не производить» или «не закупать» в этом месяце).', true));
    } else if (p.value < 0) {
      hardErrors.push(makeMessage('error', `${field}-negative`, field, `Отрицательное количество в поле «${fieldTitle}»`,
        `Введено ${nFmt(p.value)}. Плановое количество не бывает отрицательным (G.4, 5.3).`,
        'Отрицательная закупка или выпуск не описывают реальную работу мастерской.',
        'Поставьте 0 или положительное целое число.', true,
        { type: 'set-field', field, value: 0, label: 'Установить 0' }));
    } else if (!Number.isInteger(p.value)) {
      hardErrors.push(makeMessage('error', `${field}-fraction`, field, `В поле «${fieldTitle}» нужно целое число`,
        `Введено дробное число ${nFmt(p.value)} — лампы и комплекты считаются целыми изделиями.`,
        'Модель не выпускает и не покупает дробные лампы или комплекты.',
        `Округлите до целого: ${Math.floor(p.value)} или ${Math.ceil(p.value)} шт./компл.`, true,
        { type: 'set-field', field, value: Math.max(0, Math.round(p.value)), label: `Установить ${Math.max(0, Math.round(p.value))}` }));
    } else if (p.value > (field === 'production' ? (lCfg.maxProductionInput ?? 1000) : (lCfg.maxPurchaseInput ?? 2000))) {
      const lim = field === 'production' ? (lCfg.maxProductionInput ?? 1000) : (lCfg.maxPurchaseInput ?? 2000);
      hardErrors.push(makeMessage('error', `${field}-input-max`, field, `Число слишком велико для поля «${fieldTitle}»`,
        `Введено ${nFmt(p.value)}, технический потолок поля — ${nFmt(lim)}.`,
        'Предел защищает от случайных десятичных опечаток вроде лишних нулей.',
        `Введите количество не больше ${nFmt(lim)} (реальный выпуск ограничен мощностью цеха ниже).`, true,
        { type: 'set-field', field, value: lim, label: `Установить ${nFmt(lim)}` }));
    } else {
      numericPlan[field] = p.value;
    }
  }

  // ── РЕКЛАМА (>= 0, бюджет в УЕ) ──
  const adsP = parseNumberInput(plan.ads);
  if (adsP.status !== 'valid') {
    hardErrors.push(makeMessage('error', 'ads-invalid', 'ads', 'Проверьте рекламный бюджет',
      `В поле рекламы «${String(plan.ads ?? '')}». ${adsP.message}.`,
      'Рекламный бюджет измеряется в УЕ; пустое поле не трактуется как 0 автоматически.',
      'Введите 0 (не рекламировать в этом месяце) или сумму в УЕ, например 50.', true,
      { type: 'set-field', field: 'ads', value: 0, label: 'Установить рекламу 0 УЕ' }));
  } else if (adsP.value < 0) {
    hardErrors.push(makeMessage('error', 'ads-negative', 'ads', 'Рекламный бюджет не бывает отрицательным',
      `Введено ${nFmt(adsP.value)} УЕ — реклама это расход мастерской, а не доход.`,
      'Отрицательный бюджет исказил бы формулу спроса и денежный поток.',
      'Введите 0 или положительную сумму в УЕ.', true,
      { type: 'set-field', field: 'ads', value: 0, label: 'Установить 0 УЕ' }));
  } else if (adsP.value > (lCfg.maxAdsBudget ?? 5000)) {
    hardErrors.push(makeMessage('error', 'ads-max', 'ads', 'Рекламный бюджет больше лимита сценария',
      `Введено ${nFmt(adsP.value)} УЕ при максимальном пределе ${nFmt(lCfg.maxAdsBudget ?? 5000)} УЕ.`,
      'Лимит рекламы задаёт масштаб учебной кампании.',
      `Укажите рекламный бюджет не выше ${nFmt(lCfg.maxAdsBudget ?? 5000)} УЕ.`, true,
      { type: 'set-field', field: 'ads', value: lCfg.maxAdsBudget ?? 5000, label: `Установить ${nFmt(lCfg.maxAdsBudget ?? 5000)} УЕ` }));
  } else {
    numericPlan.ads = adsP.value;
  }

  // ── ЖЕЛАЕМЫЙ РЕЗЕРВ (>= 0, законно равен 0!) ──
  const resP = parseNumberInput(plan.desiredReserve);
  if (resP.status !== 'valid' || resP.value < 0) {
    hardErrors.push(makeMessage('error', 'reserve-invalid', 'desiredReserve', 'Проверьте желаемый резерв',
      `В поле резерва «${String(plan.desiredReserve ?? '')}». Резерв — это защитная метка на часть ваших денег, а не дополнительные деньги (7.7).`,
      'Резерв не может быть отрицательным, а нулевой резерв полностью законен.',
      'Введите число 0 или больше (например 300 или 0).', true,
      { type: 'set-field', field: 'desiredReserve', value: 0, label: 'Установить резерв 0 УЕ' }));
  } else if (resP.value > (lCfg.maxDesiredReserve ?? 10000)) {
    hardErrors.push(makeMessage('error', 'reserve-max', 'desiredReserve', 'Желаемый резерв больше технического предела',
      `Введено ${nFmt(resP.value)} УЕ, предел поля — ${nFmt(lCfg.maxDesiredReserve ?? 10000)} УЕ.`,
      'Предел задаёт настройка поля сценария.',
      `Укажите число до ${nFmt(lCfg.maxDesiredReserve ?? 10000)} УЕ.`, true,
      { type: 'set-field', field: 'desiredReserve', value: lCfg.maxDesiredReserve ?? 10000, label: `Установить ${nFmt(lCfg.maxDesiredReserve ?? 10000)} УЕ` }));
  } else {
    numericPlan.desiredReserve = resP.value;
  }

  // ── ОБСЛУЖИВАНИЕ И ОБУЧЕНИЕ (фиксированные модули 6.6) ──
  const maintCost = pCfg.maintenanceCost ?? 80;
  const trainCost = pCfg.trainingCost ?? 100;
  const maintVal = plan.maintenance === undefined || plan.maintenance === null || plan.maintenance === '' ? 0 : Number(plan.maintenance);
  const maintFrom = tCfg.maintenanceFromMonth ?? cfg.tools?.maintenanceFromMonth ?? 4;
  if (!Number.isFinite(maintVal) || (maintVal !== 0 && maintVal !== maintCost)) {
    hardErrors.push(makeMessage('error', 'maint-value', 'maintenance', 'Недопустимый выбор обслуживания',
      `Выбрана сумма ${String(plan.maintenance)} УЕ вместо одного из модулей: 0 (без обслуживания) или ${maintCost} УЕ (плановое обслуживание).`,
      'Обслуживание выполняется целиком по модулю и учитывается один раз в расходах и браке.',
      `Выберите «Без обслуживания» (0 УЕ) или «Обслуживание» (${maintCost} УЕ).`, true,
      { type: 'set-field', field: 'maintenance', value: 0, label: 'Без обслуживания' }));
    numericPlan.maintenance = maintVal;
  } else if (maintVal !== 0 && month < maintFrom) {
    blockErrors.push(makeMessage('error', 'maint-locked', 'maintenance', 'Обслуживание ещё не открыто в этом сценарии',
      `Сейчас месяц ${month}, а плановое обслуживание открывается с месяца ${maintFrom}.`,
      'Поле не должно списывать деньги до официального открытия инструмента в сценарии.',
      `Уберите обслуживание до месяца ${maintFrom}.`, true,
      { type: 'set-field', field: 'maintenance', value: 0, label: 'Без обслуживания' }));
    numericPlan.maintenance = maintVal;
  } else {
    numericPlan.maintenance = maintVal;
  }

  const trainVal = plan.training === undefined || plan.training === null || plan.training === '' ? 0 : Number(plan.training);
  const trainFrom = tCfg.trainingFromMonth ?? cfg.tools?.trainingFromMonth ?? 5;
  const maxTrainLevel = Math.ceil((pCfg.maxTrainingDefectReduction ?? 0.08) / (pCfg.trainingDefectReduction ?? 0.02) - 1e-9);
  const trainingCapReached = (game.trainingLevel || 0) >= maxTrainLevel;
  if (!Number.isFinite(trainVal) || (trainVal !== 0 && trainVal !== trainCost)) {
    hardErrors.push(makeMessage('error', 'train-value', 'training', 'Недопустимый выбор обучения',
      `Выбрана сумма ${String(plan.training)} УЕ, а модуль обучения стоит ${trainCost} УЕ.`,
      'Эффект обучения фиксирован в справке и начинается со следующего месяца.',
      `Выберите «Без обучения» (0 УЕ) или «Обучение» (${trainCost} УЕ).`, true,
      { type: 'set-field', field: 'training', value: 0, label: 'Без обучения' }));
    numericPlan.training = trainVal;
  } else if (trainVal !== 0 && ((month < trainFrom && !eff.offersTraining) || trainingCapReached)) {
    blockErrors.push(makeMessage('error', trainingCapReached ? 'train-capped' : 'train-locked', 'training',
      trainingCapReached ? 'Обучение уже достигло предела эффекта (8 п.п. брака)' : 'Обучение работников ещё не открыто в этом месяце',
      trainingCapReached
        ? `Сейчас уже завершено ${game.trainingLevel} обучений; суммарное снижение брака составляет 8 п.п. и ограничено справочным максимумом.`
        : `Сейчас месяц ${month}, а обучение открывается с месяца ${trainFrom} или при открытой карточке события с инструктажем.`, 
      trainingCapReached
        ? 'Оплата ещё одного курса потратит деньги, но эффект больше не вырастет.'
        : 'Обучение не действует до открытия инструмента и начинается со следующего месяца.',
      'Оставьте вариант «Без обучения» (накопленный эффект уже работает на партию).', true,
      { type: 'set-field', field: 'training', value: 0, label: 'Без обучения' }));
    numericPlan.training = trainVal;
  } else {
    numericPlan.training = trainVal;
  }

  // ── ЗАЁМ (600 УЕ, 3 мес., 2% — только если доступен, нет другого активного займа, не автокредит!) ──
  const loanFrom = tCfg.loanFromMonth ?? cfg.tools?.loanFromMonth ?? 5;
  const loanEnabled = (cfg.loan?.enabled !== false) && tCfg.loanEnabled !== false;
  const principalDebtNow = sumPrincipalDebt(game.debtAccounts || []);
  if (numericPlan.takeLoan) {
    if (!loanEnabled || month < loanFrom) {
      blockErrors.push(makeMessage('error', 'loan-locked', 'takeLoan', 'Учебный заём сейчас недоступен',
        month < loanFrom ? `Месяц ${month}: заём по сценарию открывается с месяца ${loanFrom} (подробнее — в справке по графику займа).` : 'В этом режиме займы отключены сценарием.',
        'Заём не выдаётся тайно или автоматически.',
        'Уберите выбор займа или спланируйте план без заёмных денег.', true,
        { type: 'set-field', field: 'takeLoan', value: false, label: 'Без займа' }));
    } else if (principalDebtNow > 0.01) {
      blockErrors.push(makeMessage('error', 'loan-already', 'takeLoan', 'Прежний заём ещё погашается',
        `Остаток основного долга по текущим займам — ${nFmt(principalDebtNow)} УЕ.`,
        'Одновременно по правилам сценария можно иметь только один активный заём (контрольный предел кредитной нагрузки).',
        'Погасите текущий займ по графику или сократите закупку/рекламу.', true,
        { type: 'set-field', field: 'takeLoan', value: false, label: 'Без нового займа' }));
    }
  }

  // ── ФИЗИЧЕСКИЕ ПРЕДЕЛЫ МЕСЯЦА: МОЩНОСТЬ И СЫРЬЁ (раздельно — 5.3 и J.5!) ──
  const prodForLimits = numericPlan.production !== undefined ? numericPlan.production : 0;
  const buyForLimits = numericPlan.purchaseRaw !== undefined ? numericPlan.purchaseRaw : 0;
  const baseCapacity = ctx.baseCapacity ?? pCfg.baseCapacity ?? 100;
  const effectiveCapacity = ctx.effectiveCapacity !== undefined
    ? Math.max(0, Math.floor(ctx.effectiveCapacity))
    : Math.max(0, Math.floor(baseCapacity + (eff.capacityDelta || 0)));
  const laborCapacity = pCfg.laborCapacity ?? 100;
  const materialPerLamp = mCfg.materialPerLamp || 1;
  const rawWarehouseCap = cfg.warehouse?.rawCapacity ?? 400;

  // Старые задержанные поставки прибывают сегодня:
  let arrivingOldTransit = 0;
  for (const d of (game.incomingDeliveries || [])) {
    if ((d.arrivalMonth || month + 1) <= month) arrivingOldTransit += d.quantity;
  }
  // Новая закупка: часть прибывает сегодня, часть задерживается поставщиком (если не выбран альтернативный материал):
  const delayFrac = eff.altMaterialOption ? 0 : Math.min(0.8, Math.max(0, eff.supplierDelayFraction || 0));
  const wantedArrivingNew = Math.max(0, buyForLimits - Math.floor(buyForLimits * delayFrac));
  const spaceForOldTransit = Math.max(0, rawWarehouseCap - (game.rawMaterials || 0));
  // Старый транзит сначала занимает место на складе сырья; остальное место — новой прибывшей закупке:
  const oldTransitAccepted = Math.min(arrivingOldTransit, spaceForOldTransit);
  const spaceAfterOld = Math.max(0, spaceForOldTransit - oldTransitAccepted);
  const newArrivingAccepted = Math.min(wantedArrivingNew, spaceAfterOld);
  const rawBeforeProduction = (game.rawMaterials || 0) + oldTransitAccepted + newArrivingAccepted;
  const maxProdInfo = computeMaxProduction({
    requestedProduction: prodForLimits,
    effectiveCapacity,
    laborCapacity,
    rawKitsAvailable: rawBeforeProduction,
    materialPerLamp,
  });

  // БЛОКИРУЮЩАЯ ОШИБКА 5.3: выпуск выше физической мощности оборудования или рабочей силы (переработки нет!)
  const physicalCapLimit = Math.min(effectiveCapacity, laborCapacity);
  if (numericPlan.production !== undefined && prodForLimits > physicalCapLimit) {
    blockErrors.push(makeMessage('error', 'production-over-capacity', 'production', 'Выпуск выше физической мощности мастерской',
      `Вы запланировали начать ${prodForLimits} ламп, но доступная мощность оборудования в этом месяце — ${effectiveCapacity} шт.${effectiveCapacity !== baseCapacity ? ` (базовая ${baseCapacity} ${eff.capacityDelta < 0 ? 'снижена событием на ' + Math.abs(eff.capacityDelta) + ' шт. простоя' : ''})` : ''}, а рабочая сила рассчитана на ${laborCapacity} шт./мес.`,
      'Переработки сверх мощности в модели нет (6.3, 5.3). План, который невозможно изготовить на станках, нельзя подтвердить.',
      `Уменьшите план производства до ${physicalCapLimit} шт. или меньше (мощность не покупается за один месяц).`, true,
      { type: 'set-field', field: 'production', value: physicalCapLimit, label: `Установить физический максимум ${physicalCapLimit} шт.` }));
  }

  // ПРЕДУПРЕЖДЕНИЕ РИСКА J.5 и шаблон H.7: выпуск в пределах мощности, но по СЫРЬЮ хватит только на меньшее!
  if (numericPlan.production !== undefined && prodForLimits <= physicalCapLimit && prodForLimits > maxProdInfo.maxByMaterial) {
    const maxByMat = maxProdInfo.maxByMaterial;
    const kitsNeeded = prodForLimits * materialPerLamp;
    const kitsDetail = `на складе ${game.rawMaterials || 0} компл.${arrivingOldTransit > 0 ? ` + из старых заказов прибудет ${arrivingOldTransit} компл.` : ''}${newArrivingAccepted > 0 ? ` + из новой закупки прибудет сегодня ${newArrivingAccepted} компл.` : (buyForLimits > 0 ? ' (из новой закупки сегодня прибудет 0 компл. из-за задержки или склада)' : ' (новая закупка в плане не указана — 0 компл.)')}`;
    const w = makeMessage('warning', 'prod-over-material', 'production', 'Выпуск будет ограничен сырьём (J.5)',
      `По плану нужно ${kitsNeeded} комплектов, в наличии ${rawBeforeProduction}. Максимальный выпуск сейчас — ${maxByMat} изделий.`,
      `Фактически мастерская начнёт не больше ${maxByMat} ламп из ${prodForLimits} запланированных: сырьё закончится ровно на нуле (остаток 0, а не минус), и в результате вы увидите факт «начато X из ${prodForLimits}», а не обещание из плана.`,
      `Можно уменьшить план выпуска до ${maxByMat} шт. прямо сейчас (кнопка ниже) или увеличить закупку сырья, если позволяют склад, деньги и приход. Продолжить с текущим планом тоже можно — мастерская выпустит ровно то, на что хватит сырья.`,
      false,
      { type: 'set-field', field: 'production', value: maxByMat, label: `Уменьшить выпуск до ${maxByMat} шт. (по сырью)` });
    w.kitsDetail = kitsDetail;
    w.fullFactText = `По плану нужно ${kitsNeeded} комплектов, в наличии ${rawBeforeProduction} компл. (${kitsDetail}). Максимальный выпуск сейчас — ${maxByMat} изделий.`;
    warnings.push(w);
  }

  // БЛОКИРУЮЩАЯ ОШИБКА склада: новая закупка (плюс старые отложенные заказы) превышает свободное место склада сырья!
  // Учитываем свободное место с запасом на возможную задержку (если задержка спасает от переполнения — объясняем честно в самом тексте).
  const freeSpaceToday = Math.max(0, spaceAfterOld);
  if (numericPlan.purchaseRaw !== undefined && buyForLimits > freeSpaceToday && wantedArrivingNew > freeSpaceToday) {
    blockErrors.push(makeMessage('error', 'buy-over-warehouse', 'purchaseRaw', 'Закупка сырья не поместится на складе',
      `Вместимость склада сырья — ${rawWarehouseCap} компл. На складе сейчас ${game.rawMaterials || 0} компл., сегодня прибудет из прошлых задержанных заказов ${arrivingOldTransit} компл. Места для прихода новой закупки сегодня: ${freeSpaceToday} компл., а вы заказываете ${buyForLimits} компл. (прибыть сегодня должно по карточкам поставки: ${wantedArrivingNew} компл.).`,
      'Склад сырья физически не вмещает больше установленного объёма.',
      `Уменьшите закупку до ${freeSpaceToday} компл. или меньше (тогда сегодня всё поместится на складе).`, true,
      { type: 'set-field', field: 'purchaseRaw', value: freeSpaceToday, label: `Уменьшить закупку до ${freeSpaceToday} компл.` }));
  }

  // Информационные наблюдения (severity = info, не блокируют и не пугают):
  if (numericPlan.production !== undefined && prodForLimits > 0 && prodForLimits === effectiveCapacity) {
    info.push(makeMessage('info', 'full-capacity', 'production', 'Мощность загружена полностью',
      `Запланировано ровно ${prodForLimits} ламп — это 100% доступной мощности оборудования (${effectiveCapacity} шт.).`,
      'На максимальной загрузке нет запаса на непредвиденные сбои, а при загрузке выше 90% модель добавляет 3 п.п. к браку (см. подсказку по производству).',
      'Это допустимое решение: при готовности продать выпуск цена может его окупить. Проверьте, хватит ли сырья и денег.', false));
  } else if (numericPlan.production !== undefined && prodForLimits > effectiveCapacity * (pCfg.overloadMildThreshold ?? 0.75)) {
    info.push(makeMessage('info', 'high-load', 'production', 'Высокая загрузка мощности влияет на брак',
      `План производства ${prodForLimits} шт. использует ${Math.round(prodForLimits / Math.max(1, effectiveCapacity) * 100)}% доступной мощности (${effectiveCapacity} шт.).`,
      'По правилу модели загрузка от 75% добавляет +1 п.п. к базовому браку, а свыше 90% — +3 п.п. (подробно в блоке «Как рассчитан брак?»).',
      'Можно оставить объём ради запаса готовой продукции или снизить его, сравнив итог в «Что если?».', false));
  }

  if (numericPlan.production === 0 && (game.finishedGoods || 0) > 0) {
    info.push(makeMessage('info', 'selling-from-stock', 'production', 'Продажи из готового запаса без производства',
      `План выпуска равен 0, а на складе уже есть ${game.finishedGoods} готовых ламп (учётная стоимость ${nFmt(game.finishedInventoryValue || 0)} УЕ).`,
      'Продавать можно только то, что уже есть на складе готовых ламп; стоимость этих ламп спишется в COGS только по факту продажи.',
      'Проверьте в прогнозе ожидаемый спрос — он ограничит продажи, если покупателей будет меньше, чем запас.', false));
  }

  // Цена ниже ориентировочной себестоимости — предупреждение маржи G.4 / 8.2 (НЕ блокирует эксперимент!)
  const baseMatP = (mCfg.basePrice ?? 5) * (mCfg.materialPerLamp ?? 1);
  const directP = pCfg.directCostPerStarted ?? 4;
  const unitBaselineCost = ctx.estUnitCost !== undefined && Number.isFinite(ctx.estUnitCost) ? ctx.estUnitCost : (pCfg.baseUnitCostBeforeDefect ?? (baseMatP + directP));
  const refCost = unitBaselineCost;
  const fixedMonthly = (cfg.economy && typeof cfg.economy.fixedCostMonthly === 'number') ? cfg.economy.fixedCostMonthly : 350;
  if (numericPlan.price !== undefined && numericPlan.price > 0 && numericPlan.price < refCost) {
    const costBreakdown = ctx.estUnitCost !== undefined
      ? `расчётная средняя стоимость годной лампы в доступном пуле около ${nFmt(refCost)} УЕ`
      : `сырьё ${nFmt(mCfg.basePrice ?? 5)} УЕ × ${mCfg.materialPerLamp ?? 1} + прямые ${nFmt(directP)} УЕ = ${nFmt(baseMatP + directP)} УЕ до учёта брака и складского остатка`;
    warnings.push(makeMessage('warning', 'price-below-cost', 'price', 'Цена ниже ориентировочной себестоимости лампы',
      `Ваша цена ${nFmt(numericPlan.price)} УЕ ниже ориентира производственной себестоимости ${nFmt(refCost)} УЕ (${costBreakdown}).`,
      `При такой цене даже высокий спрос может не покрыть производственные затраты, а вместе с ними и аренду/постоянные платежи (${nFmt(fixedMonthly)} УЕ в месяц) — валовая и итоговая прибыль могут оказаться отрицательными. Модель посчитает это честно (G.4, 8.2).`,
      'Можно оставить цену для учебного эксперимента (сценарий не запрещает минимальную цену договором) или повысить её — сравните варианты в блоке «Цена и скидка».', false,
      { type: 'set-field', field: 'price', value: Math.ceil(refCost + 6), label: `Установить ${Math.ceil(refCost + 6)} УЕ (пример цены выше себестоимости)` }));
  } else if (numericPlan.price !== undefined && numericPlan.price > refCost && numericPlan.price < (cfg.demand?.basePrice ?? 20)) {
    // §8.2: «слишком низкая для покрытия регулярных расходов» — мягкое прозрачное предупреждение по центральной оценке спроса.
    const adsNum = typeof numericPlan.ads === 'number' ? numericPlan.ads : 0;
    const seasonMult = typeof ctx.seasonalityMultiplier === 'number' ? ctx.seasonalityMultiplier : ((cfg.demand?.seasonalityByMonth && cfg.demand.seasonalityByMonth[month - 1]) || 1);
    const dEst = computeDemandForecast({
      price: numericPlan.price, adsBudget: adsNum, qualityScore: game.qualityScore ?? 50, reputation: game.reputation ?? 70,
      seasonalityMultiplier: seasonMult, eventDemandMultiplier: eff.demandMultiplier, demandAddUnits: eff.demandAddUnits || 0,
      marketReferencePrice: eff.competitorReferencePrice || undefined, noiseShare: 0, demandRoll: 0,
    }, cfg.demand || {});
    const roughContribution = round2SafeLocal((numericPlan.price - refCost) * dEst.expected);
    if (roughContribution < fixedMonthly) {
      warnings.push(makeMessage('warning', 'price-low-fixed-coverage', 'price', 'Скидка может не покрыть постоянные расходы месяца',
        `Цена ${nFmt(numericPlan.price)} УЕ выше прямой себестоимости ${nFmt(refCost)} УЕ, но ниже базовой ${nFmt(cfg.demand?.basePrice ?? 20)} УЕ: при центральной оценке спроса ${dEst.expected} ламп (без учёта случайного шума, ориентир ${dEst.low}–${dEst.high}) разница «цена − ориентир затрат» даёт около ${nFmt(roughContribution)} УЕ при постоянных расходах ${nFmt(fixedMonthly)} УЕ в месяц.`,
        'Реальная валовая прибыль считается по средней стоимости готового запаса и реальным продажам в полном расчёте, а точный спрос колеблется в диапазоне — поэтому постоянные расходы (аренда) могут быть покрыты не полностью даже при росте количества покупателей.',
        'Продолжить со скидкой можно (не блокирует), а посмотреть новый ожидаемый объём и изменение валовой прибыли можно в сравнении скидок рядом с планом.', false,
        { type: 'set-field', field: 'price', value: cfg.demand?.basePrice ?? 20, label: `Вернуть базовую цену ${nFmt(cfg.demand?.basePrice ?? 20)} УЕ` }));
    }
  }

  if (typeof ctx.cashShortfallPreview === 'number' && ctx.cashShortfallPreview > 0.005) {
    warnings.push(makeMessage('warning', 'cash-shortfall-risk', 'desiredReserve',
      'Доступных денег может не хватить на счета этого месяца',
      `При текущем плане после прихода денег от отгрузок и выплаты счетов со сроком в месяце ${month} не хватит примерно ${nFmt(ctx.cashShortfallPreview)} УЕ. На дату платежа может не хватить примерно ${String(Math.round(ctx.cashShortfallPreview))} УЕ.`,
      'По модели это кассовый разрыв (не убыток сам по себе, а временная нехватка наличных): при подтверждении плана игра предложит спокойный режим восстановления вместо банкротства (5.4).',
      'Можно уменьшить закупку или отложить необязательную рекламу, понизить поле желаемого резерва (так уже имеющиеся деньги перестанут быть защищены меткой) или продолжить и перейти к восстановлению после расчёта. Новый заём выдаётся только если вы явно выберете его в доступном месяце.', false));
  }

  // Честная подсказка info: выбрана реакция, переносящая счета клиентов, но открытых наступивших счетов сейчас нет.
  const picksTransferOfAr = (eff.delayReceivablesUpTo > 0 || eff.delayReceivablesShare > 0 || eff.hasPartialDuePayment);
  if (picksTransferOfAr) {
    const openArDueNow = (game.receivables || []).filter(r => r.dueMonth <= month).reduce((s, r) => s + (r.amount || 0), 0);
    if (openArDueNow <= 0.005) {
      info.push(makeMessage('info', 'no-ar-to-defer-now', null, 'По этой реакции сейчас переносить нечего — открытых счетов на сегодня нет',
        `Вы выбрали вариант реакции, который сдвигает срок уже выставленным счетам клиентов, но в очереди дебиторской задолженности сейчас нет счетов со сроком в месяце ${month} или раньше (сумма таких счетов 0 УЕ).`,
        'Игра никогда не создаёт выдуманный счёт из воздуха: переносится только реальный долг клиентов из списка «Ожидает от клиентов». Другие физические эффекты карточки (если есть) применяются как описано.',
        'Можно выбрать этот вариант спокойно (перенос просто окажется равен 0 УЕ) или проверить другой вариант реакции.', false));
    }
  }

  const blocking = [...hardErrors, ...blockErrors];
  return {
    hardErrors,
    blockErrors,
    warnings: [...warnings],
    info,
    errors: blocking,     // массив ТОЛЬКО блокирующих ошибок (для ok и executeMonth); мягкие предупреждения — отдельно в warnings
    allMessages: [...blocking, ...warnings, ...info],
    ok: blocking.length === 0,
    okForEngine: blocking.length === 0,
    numericPlan,
    effectiveCapacity,
    laborCapacity,
    physicalCapLimit,
    baseCapacity,
    rawBeforeProduction,
    arrivingOldTransit,
    newArrivingAccepted,
    oldTransitAccepted,
    freeSpaceToday,
    maxAllowedProduction: maxProdInfo.maxFromResources,
    maxByMaterial: maxProdInfo.maxByMaterial,
    productionLimitInfo: maxProdInfo,
    monthEffects: eff,
  };
}
