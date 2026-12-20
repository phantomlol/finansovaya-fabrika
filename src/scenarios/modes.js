// @ts-check
/**
 * Сценарные режимы кампании (§3.4 SPEC, 3.4 промта, 9.1, 9.4):
 * «Обучение» (tutorial), «Стандарт» (standard), «Испытание на устойчивость» (challenge).
 * Песочница (sandbox) собирается в отдельном модуле `sandbox.js` и подключается единым входом в `index.js`.
 *
 * Все режимы используют ОДИН расчётный код (`src/domain/*`) и одни формулы спроса, производства, прибыли, налога, кредита.
 * Режимы различаются прозрачными предпосылками, явно объявленными в scenarioConfig и карточке режима ДО старта:
 * - уровнем подробности подсказок (`hintsLevel`: 'full' у Обучения, 'short' у Стандарта и Испытания),
 * - способом задания карточек событий (фиксированный `eventsByMonth` по месяцам у Обучения и Стандарта;
 *   у Испытания — заранее объявленный `challengePool` из 6 рисков с известным набором и неизвестным заранее порядком по seed),
 * - шириной диапазона неопределённости спроса (`demand.noiseShare`: ±5% у Обучения, ±10% у Стандарта и Испытания),
 * - стартовыми ресурсами и постоянными расходами (у Испытания скромнее: касса 2 200 УЕ с резервом 250 УЕ внутри неё,
 *   сырьё 60 компл. на 300 УЕ, постоянные расходы 370 УЕ/мес., стартовый капитал 2 500 УЕ = 2 200 + 300),
 * - очередностью открытия инструментов (`tools`).
 */

import { createBaseConfig } from './baseConfig.js';
import { getTutorialEventsByMonth, getStandardEventsByMonth, getChallengeRisks } from './events.js';
import { assertValidScenario, validateScenario } from './validateScenario.js';
import { buildChallengeOrder, prepareMonth } from '../domain/resolveMonth.js';
import { assertInvariants } from '../domain/invariants.js';
import { clone, round2 } from '../domain/math.js';

export const CAMPAIGN_MODE_KEYS = ['tutorial', 'standard', 'challenge'];

/**
 * Базовые описания трёх режимов для экрана выбора сценария (содержание карточек до старта).
 */
export const SCENARIO_MODE_CARDS = {
  tutorial: {
    modeKey: 'tutorial',
    gameMode: 'tutorial',
    id: 'tutorial-campaign',
    title: 'Обучение',
    shortTitle: 'Обучение',
    subtitle: '6 месяцев с фиксированными событиями и пошаговыми подсказками',
    hintsLevel: 'full',
    hintsText: 'Пошаговые развёрнутые подсказки (одна крупная учебная карточка за раз; важные подсказки всегда доступны через значок «?»).',
    eventsText: 'События строго фиксированы по месяцам в конфигурации сценария (7 учебных карточек за 6 месяцев, последний месяц — 2 события одновременно). Их можно повторять в занятии с классом в точно таком же порядке.',
    demandText: 'Узкий диапазон спроса ±5% вокруг ориентира, факт спроса воспроизводится по фиксированному seed. В настройках есть переключатель «Фиксированный спрос в обучении» (0% шума) — он влияет только на ещё не сыгранные месяцы и никогда не переписывает прошлые отчёты.',
    toolsText: 'Цена, выпуск, закупка сырья, реклама и резерв — с 1-го месяца; обслуживание — с месяца 4 (в месяце 4 можно посмотреть график будущего займа); обучение работников (100 УЕ) и заём 600 УЕ — с месяца 5.',
    durationMonths: 6,
  },
  standard: {
    modeKey: 'standard',
    gameMode: 'standard',
    id: 'standard-campaign',
    title: 'Стандарт',
    shortTitle: 'Стандарт',
    subtitle: '6 месяцев: более широкий диапазон спроса, механики открываются плотнее',
    hintsLevel: 'short',
    hintsText: 'Подсказки короче (`hintsLevel = "short"`), но подробные объяснения после каждого хода, формулы и журнал остаются доступны.',
    eventsText: 'Состав учебных событий задан в конфигурации сценария и показан до старта (не выбирается скрытым генератором). Карточка текущего месяца известна в Новостях до составления плана.',
    demandText: 'Спрос колеблется в явно указанных пределах ±10% вокруг центральной оценки (ширина шума задаётся конфигурацией и воспроизводится по seed).',
    toolsText: 'Цена, выпуск, закупка сырья, реклама и резерв — с 1-го месяца; обслуживание — с месяца 2; обучение работников — с месяца 3; заём 600 УЕ — с месяца 4 (смотреть описание графика можно через справку раньше).',
    durationMonths: 6,
  },
  challenge: {
    modeKey: 'challenge',
    gameMode: 'challenge',
    id: 'challenge-resilience',
    title: 'Испытание на устойчивость',
    shortTitle: 'Испытание',
    subtitle: '6 месяцев с ограниченными ресурсами и заранее известным набором из 6 рисков',
    hintsLevel: 'short',
    hintsText: 'Короткие подсказки (`hintsLevel = "short"`), при этом формулы, калькуляции и предупреждения о рисках НЕ скрываются.',
    eventsText: 'До старта вы видите ВЕСЬ набор из 6 возможных рисков, их названия, точные правила и диапазоны последствий, но не их порядок: порядок один раз определяется seed при создании партии. В начале каждого месяца карточка этого месяца открывается в «Новостях» до плана — её прямой эффект честно известен заранее.',
    demandText: 'Неопределённость факта спроса — ±10% в заранее заданном пределе по seed.',
    resourcesText: 'Ресурсы старта скромнее базовых: деньги на счету 2 200 УЕ (внутри них защищённая метка резерва 250 УЕ — резерв НЕ прибавляется к деньгам сверху!), сырьё на складе 60 комплектов на сумму 300 УЕ (по 5 УЕ за комплект, 1 компл. = 1 лампа), аренда и постоянные расходы — 370 УЕ в месяц, начальный капитал владельца = 2 500 УЕ (2 200 денег + 300 сырья).',
    toolsText: 'Обслуживание — с месяца 2, заём 600 УЕ (необязателен) — с месяца 3, обучение работников — с месяца 5 (6 рисковых карточек дополнительно курсы не открывают).',
    durationMonths: 6,
  },
};

function buildToolsForMode(modeKey) {
  if (modeKey === 'tutorial') {
    return {
      maintenanceFromMonth: 4,
      trainingFromMonth: 5,
      loanFromMonth: 5,
      loanPreviewFromMonth: 4,
    };
  }
  if (modeKey === 'standard') {
    return {
      maintenanceFromMonth: 2,
      trainingFromMonth: 3,
      loanFromMonth: 4,
      loanPreviewFromMonth: 4,
    };
  }
  if (modeKey === 'challenge') {
    return {
      maintenanceFromMonth: 2,
      trainingFromMonth: 5,
      loanFromMonth: 3,
      loanPreviewFromMonth: 3,
    };
  }
  throw new Error(`Неизвестный ключ режима кампании: ${String(modeKey)}`);
}

/**
 * Собирает полную `scenarioConfig` для одного из 3 основных режимов кампании и сразу проверяет её валидатором.
 * @param {'tutorial'|'standard'|'challenge'} modeKey
 * @param {{seed?: number}} [options] — необязательный seed кампании (по умолчанию 2026 для Обучения и 3030/6006 — фиксированные константы для повторяемости)
 * @returns {object} глубоко самостоятельная конфигурация (можно безопасно изменять, исходные шаблоны не меняются)
 */
export function createCampaignModeConfig(modeKey, options = {}) {
  if (!CAMPAIGN_MODE_KEYS.includes(modeKey)) {
    throw new Error(`createCampaignModeConfig принимает 'tutorial', 'standard' или 'challenge' (получено ${String(modeKey)})`);
  }
  const cfg = createBaseConfig();
  const card = SCENARIO_MODE_CARDS[modeKey];
  const defaultSeeds = { tutorial: 2026, standard: 3030, challenge: 6006 };
  const seedRaw = options.seed !== undefined ? options.seed : defaultSeeds[modeKey];
  const seed = typeof seedRaw === 'number' && Number.isFinite(seedRaw) ? Math.trunc(seedRaw) : defaultSeeds[modeKey];

  cfg.tools = buildToolsForMode(modeKey);
  const durationMonths = card.durationMonths;
  const sharedGoals = {
    tutorial: [
      'Видеть разницу между ценой, выпуском, продажами и выручкой.',
      'Отличать запас готовых ламп и долги покупателей от денег на счету.',
      'Планировать ближайшие платежи с учётом постоянных расходов, закупок и отсрочки клиентов.',
      'Понимать цену резерва, цену кредита (основной долг отдельно от процентов) и зачем беречь качество.',
    ],
    standard: [
      'Учитывать более широкий (±10%) диапазон неопределённости спроса при выборе цены и партии.',
      'Планировать производство и закупки заранее с открытием обслуживания (мес. 2), обучения (мес. 3) и займа (мес. 4).',
      'Сопоставлять ликвидность, долги, склад и себестоимость без единственного «правильного» плана.',
    ],
    challenge: [
      'Удерживать ликвидность и вовремя выполнять обязательства при скромном стартовом запасе денег (2 200 УЕ).',
      'Использовать заранее известный набор из 6 рисков для подготовки без знания их точного порядка.',
      'Сохранять качество продукции и честно объяснять последствия своих решений вместо сравнения себя с другими.',
    ],
  }[modeKey];

  if (modeKey === 'tutorial') {
    cfg.demand.noiseShare = 0.05;
    cfg.scenario = {
      id: card.id,
      modeKey: 'tutorial',
      gameMode: 'tutorial',
      title: card.title,
      name: card.title,
      description: 'Шестимесячный учебный маршрут мастерской «Люмен» с последовательными короткими шагами, строго фиксированным порядком 7 событий и узким диапазоном спроса ±5%.',
      durationMonths,
      seed,
      product: clone(cfg.product),
      hintsLevel: 'full',
      maxLargeHintsAtOnce: 1,
      eventsByMonth: getTutorialEventsByMonth(),
      fixedEventsOrder: true,
      learningGoals: sharedGoals,
      toolsOverviewText: card.toolsText,
      eventsOverviewText: card.eventsText,
      demandOverviewText: card.demandText,
      fixedDemandToggleLabel: 'Фиксированный спрос в обучении',
    };
  } else if (modeKey === 'standard') {
    cfg.demand.noiseShare = 0.10;
    cfg.scenario = {
      id: card.id,
      modeKey: 'standard',
      gameMode: 'standard',
      title: card.title,
      name: card.title,
      description: 'Шестимесячная кампания с более широким диапазоном спроса ±10%, составом учебных событий из конфигурации сценария и более плотным графиком открытия инструментов.',
      durationMonths,
      seed,
      product: clone(cfg.product),
      hintsLevel: 'short',
      eventsByMonth: getStandardEventsByMonth(),
      fixedEventsByConfig: true,
      learningGoals: sharedGoals,
      toolsOverviewText: card.toolsText,
      eventsOverviewText: card.eventsText,
      demandOverviewText: card.demandText,
    };
  } else {
    // challenge — «Испытание на устойчивость»
    cfg.demand.noiseShare = 0.10;
    cfg.start.cashBalance = 2200;
    cfg.start.reserveBalance = 250; // часть внутри денег 2 200 УЕ, не прибавка!
    cfg.start.rawMaterials = 60;
    cfg.start.rawInventoryValue = 300; // 60 × 5 УЕ
    cfg.start.finishedGoods = 0;
    cfg.start.finishedInventoryValue = 0;
    cfg.start.materialPriceCurrent = 5;
    cfg.economy.fixedCostMonthly = 370;
    cfg.economy.initialOwnerCapital = 2500; // 2 200 + 300 УЕ сырья = 2 500 УЕ

    const risks = getChallengeRisks();
    cfg.scenario = {
      id: card.id,
      modeKey: 'challenge',
      gameMode: 'challenge',
      title: card.title,
      name: card.title,
      description: 'Шестимесячный сценарий на устойчивость: ограниченные стартовые ресурсы (касса 2 200 УЕ, сырьё 60 компл., постоянные расходы 370 УЕ) и заранее объявленный набор из 6 рисков в воспроизводимом по seed порядке.',
      durationMonths,
      seed,
      product: clone(cfg.product),
      hintsLevel: 'short',
      eventMode: 'challenge-seeded',
      challengePool: risks,         // полный пул из 6 рисков — известен до старта
      challengeRisks: clone(risks), // синоним для логической схемы/валидатора: один набор из 6 карточек
      showChallengePoolBeforeStart: true, // названия и диапазоны последствий всех 6 рисков видны до старта
      challengeOrderRule: 'buildChallengeOrder(seed, 6): порядок считается ровно один раз при создании партии и хранится в game.challengeOrder; карточка текущего месяца открывается в Новостях до плана',
      learningGoals: sharedGoals,
      toolsOverviewText: card.toolsText,
      eventsOverviewText: card.eventsText,
      demandOverviewText: card.demandText,
      resourcesOverviewText: card.resourcesText,
    };
  }

  assertValidScenario(cfg);
  return cfg;
}

/**
 * Текстовый блок «Правила этого режима» (§3.4 SPEC), который показывается игроку ДО старта.
 */
export function buildRulesOfModeBlock(cfg) {
  const s = cfg.scenario || {};
  const t = cfg.tools || {};
  const modeKey = s.modeKey || 'tutorial';
  const fixedN = cfg.paymentTerms?.immediateShare ?? 0.7;
  const fixedPct = Math.round(fixedN * 1000) / 10;
  const deferredPct = Math.round((1 - fixedN) * 1000) / 10;
  const noisePct = Math.round((cfg.demand?.noiseShare ?? 0.05) * 1000) / 10;
  const lines = [
    `Режим: ${s.title || s.name}. Длина партии: ${s.durationMonths || cfg.totalMonths || 6} мес. Валюта — условные учебные единицы (УЕ), товар — настольная лампа «Люмен».`,
    `Стартовые деньги на счету: ${cfg.start.cashBalance} УЕ (внутри этой суммы под меткой резерва: ${cfg.start.reserveBalance} УЕ — резерв является частью денег, а не прибавкой к ним).`,
    `Стартовый сырьевой запас: ${cfg.start.rawMaterials} комплектов на ${cfg.start.rawInventoryValue} УЕ (${cfg.material.basePrice} УЕ за комплект при базовой закупке, 1 комплект = 1 начатая лампа). Готовых ламп на старте: ${cfg.start.finishedGoods} шт. Начальный капитал владельца: ${cfg.economy.initialOwnerCapital} УЕ.`,
    `Постоянные расходы (аренда и базовые расходы мастерской): ${cfg.economy.fixedCostMonthly} УЕ в месяц независимо от объёма продаж.`,
    `Условия оплаты клиентов по умолчанию: ${fixedPct} % от выручки приходит сразу при отгрузке, ${deferredPct} % — отложенными счетами с оплатой через ${cfg.paymentTerms?.deferMonths ?? 1} мес. Условный учебный налог: ${Math.round((cfg.economy.taxRate ?? 0.05) * 1000) / 10} % от положительной прибыли до налога в том же месяце («упрощение» модели, не налоговая консультация).`,
    `Базовый спрос: около ${cfg.demand.baseDemand} ламп в месяц при цене ${cfg.demand.basePrice} УЕ, качестве 50 и репутации 70; ширина диапазона неопределённости спроса — ±${noisePct} % (факт воспроизводим по seed = ${s.seed}).`,
    `Доступность инструментов по месяцам: обслуживание (модуль стоимостью ${cfg.production.maintenanceCost} УЕ — в поле плана допускаются только значения 0 или ${cfg.production.maintenanceCost}) — с месяца ${t.maintenanceFromMonth}; обучение работников (модуль ${cfg.production.trainingCost} УЕ, в плане 0 или ${cfg.production.trainingCost}, снижение брака со следующего месяца на 2 п.п. за курс, потолок 8 п.п.) — с месяца ${t.trainingFromMonth}; учебный заём ${cfg.loan.amount} УЕ (срок ${cfg.loan.termMonths} мес., ставка ${Math.round(cfg.loan.monthlyRate * 1000) / 10} % в месяц на остаток долга; необязателен, выдаётся только при вашем явном выборе и если нет непогашенного займа) — с месяца ${t.loanFromMonth}.`,
    `Правила предпочтительности и подсказок: ${s.hintsLevel === 'full' ? 'пошаговые развёрнутые подсказки (`full`), не больше одной крупной подсказки одновременно, закрытые подсказки доступны через «?»' : 'короткие подсказки (`short`), формулы, предупреждения о рисках и подробные объяснения после хода остаются'}.`,
    'Математические формулы во всех режимах одни и те же и не меняются тайно после принятия решения. Это учебная симуляция, а не финансовая, инвестиционная, юридическая, бухгалтерская или налоговая консультация.',
  ];

  if (modeKey === 'challenge') {
    lines.push(`Риски в Испытании: все ${(s.challengeRisks || s.challengePool || []).length} рисков ниже показаны вам ДО старта с названиями и диапазонами последствий, но их порядок по месяцам до начала партии не известен — порядок считается один раз из seed = ${s.seed}. В начале каждого месяца карточка этого месяца открывается в «Новостях» до составления плана.`);
    for (const r of (s.challengeRisks || s.challengePool || [])) {
      lines.push(`• ${r.title} (${r.factorLabel || r.factorType}) — ${r.magnitudeText || r.description}`);
    }
  } else {
    const byM = s.eventsByMonth || {};
    const monthsCount = s.durationMonths || 6;
    for (let m = 1; m <= monthsCount; m++) {
      const list = byM[m] || [];
      lines.push(`Месяц ${m}, события по конфигурации (${s.eventsOverviewText ? 'фиксированы в конфигурации' : 'по списку сценария'}): ${list.length > 0 ? list.map(e => e.title).join(' + ') : 'без событий (карточки не заданы)'}.`);
    }
    if (modeKey === 'tutorial') {
      lines.push('В настройках доступен переключатель «Фиксированный спрос в обучении»: когда он включён, для ещё не завершённых месяцев `monthNoiseShareOverride = 0` (факт спроса равен центральному ориентиру); уже закрытые месяцы никогда не пересчитываются.');
    }
  }

  return {
    title: 'Правила этого режима',
    modeKey,
    hintsLevel: s.hintsLevel || 'short',
    scenarioCoefficients: {
      initialCash: cfg.start.cashBalance,
      initialReserve: cfg.start.reserveBalance,
      initialRawKits: cfg.start.rawMaterials,
      initialRawValue: cfg.start.rawInventoryValue,
      initialOwnerCapital: cfg.economy.initialOwnerCapital,
      fixedCostMonthly: cfg.economy.fixedCostMonthly,
      materialBasePrice: cfg.material.basePrice,
      baseDemand: cfg.demand.baseDemand,
      basePrice: cfg.demand.basePrice,
      noiseShare: cfg.demand.noiseShare,
      taxRate: cfg.economy.taxRate,
      immediateShare: cfg.paymentTerms.immediateShare,
      deferMonths: cfg.paymentTerms.deferMonths,
      loan: clone(cfg.loan),
      tools: clone(cfg.tools),
      durationMonths: s.durationMonths || 6,
      seed: s.seed,
    },
    lines,
    text: lines.join('\n'),
  };
}

/**
 * Карточка режима до старта (для экрана `scenario-select`).
 */
export function getScenarioCardInfo(modeKey) {
  if (modeKey === 'sandbox') {
    return {
      modeKey: 'sandbox', title: 'Песочница',
      summary: 'Самостоятельный эксперимент: вы сами задаёте длину игры (3–12 мес.), начальный запас сырья, базовый спрос, цену сырья, срок задержки оплаты, аренду и наличие событий. Параметры условные — это не прогноз рынка.',
    };
  }
  const cfg = createCampaignModeConfig(modeKey);
  const rules = buildRulesOfModeBlock(cfg);
  const card = SCENARIO_MODE_CARDS[modeKey];
  return {
    ...clone(card),
    tools: clone(cfg.tools),
    toolsDetail: {
      maintenanceFromMonth: cfg.tools.maintenanceFromMonth,
      trainingFromMonth: cfg.tools.trainingFromMonth,
      loanFromMonth: cfg.tools.loanFromMonth,
      loanPreviewFromMonth: cfg.tools.loanPreviewFromMonth,
    },
    noiseShare: cfg.demand.noiseShare,
    initialCash: cfg.start.cashBalance,
    initialReserve: cfg.start.reserveBalance,
    initialRawKits: cfg.start.rawMaterials,
    initialRawValue: cfg.start.rawInventoryValue,
    fixedCostMonthly: cfg.economy.fixedCostMonthly,
    initialOwnerCapital: cfg.economy.initialOwnerCapital,
    seed: cfg.scenario.seed,
    formulasUnchanged: true,
    formulasUnchangedText: 'Математические формулы ядра во всех режимах одинаковы; меняются только явно перечисленные здесь предпосылки.',
    rulesBeforeStart: rules,
    challengePoolVisibleBeforeStart: modeKey === 'challenge',
    challengePool: modeKey === 'challenge'
      ? (cfg.scenario.challengeRisks || []).map(r => ({
        id: r.id, title: r.title, factorType: r.factorType, factorLabel: r.factorLabel,
        description: r.description, magnitudeText: r.magnitudeText, durationText: r.durationText,
        knownBeforeText: r.knownBeforeText, knownAfterText: r.knownAfterText,
        options: (r.options || []).map(o => ({ value: o.value, label: o.label, description: o.description })),
      }))
      : null,
    challengeOrderVisibleBeforeStart: false,
    challengeOrderText: modeKey === 'challenge'
      ? 'Порядок 6 рисков заранее не показывается: он определяется сохранённым seed при создании партии. В начале каждого месяца карточка этого месяца открывается в Новостях до плана.'
      : null,
  };
}

/**
 * Создаёт начальное доменное состояние игры (`game`) по конфигурации одного из 3 режимов кампании.
 * Проверяет конфигурацию валидатором (битый конфиг → ошибка INVALID_SCENARIO, а не неверный расчёт) и инвариантами G.2.
 * Сохраняет полный снимок `scenarioConfig` внутри `game.scenarioConfig` и подготавливает месяц 1 (`currentMonthEvents` уже есть для Новостей).
 */
export function createCampaignGame(modeKey, options = {}) {
  const cfg = options.cfg ? clone(options.cfg) : createCampaignModeConfig(modeKey, options);
  assertValidScenario(cfg);
  const mKey = cfg.scenario.modeKey || modeKey;
  if (!CAMPAIGN_MODE_KEYS.includes(mKey)) {
    throw new Error(`createCampaignGame поддерживает режимы tutorial, standard, challenge (получено ${mKey}); для песочницы используйте createSandboxGame`);
  }
  const seed = options.seed !== undefined ? Math.trunc(Number(options.seed)) : (cfg.scenario.seed ?? 1);
  const fixedDemandOn = options.fixedDemandTutorial === true || options.fixedDemand === true;

  const game = {
    schemaVersion: 2,
    scenarioId: cfg.scenario.id,
    gameMode: mKey,
    monthIndex: 1,
    totalMonths: cfg.scenario.durationMonths || 6,
    durationMonths: cfg.scenario.durationMonths || 6,
    phase: 'overview',
    ...clone(cfg.start),
    trainingLevel: 0,
    debtAccounts: [],
    receivables: [],
    payables: [],
    incomingDeliveries: [],
    completedMonthIndices: [],
    resolvedTurnIds: [],
    processedTransactionIds: [],
    ownerContributions: 0,
    monthReports: [],
    journalEntries: [
      {
        id: 'j-campaign-created',
        kind: 'system',
        monthIndex: 1,
        periodLabel: `Месяц 1 из ${cfg.scenario.durationMonths || 6}`,
        title: `Начата партия «${cfg.scenario.title}»`,
        shortSummary: `Стартовые деньги ${cfg.start.cashBalance} УЕ (резерв внутри них ${cfg.start.reserveBalance} УЕ), сырьё ${cfg.start.rawMaterials} компл., seed ${seed}.`,
        relatedTerms: ['Резерв', 'Капитал', 'Сценарий'],
      },
    ],
    recoveryRecords: [],
    rngSeed: Number.isInteger(seed) ? seed : cfg.scenario.seed,
    seed: Number.isInteger(seed) ? seed : cfg.scenario.seed,
    rngStep: 0,
    initialCashSnapshot: cfg.start.cashBalance,
    toolsAvailable: clone(cfg.tools),
    hintsLevel: options.hintsLevel || cfg.scenario.hintsLevel || 'short',
    scenarioConfig: clone(cfg), // полный снимок сценарных коэффициентов внутри состояния партии
    modeRulesSummary: buildRulesOfModeBlock(cfg).lines.slice(),
    tutorialFixedDemandEnabled: mKey === 'tutorial' ? fixedDemandOn : undefined,
  };
  game.cashBalance = cfg.start.cashBalance;
  game.reserveBalance = cfg.start.reserveBalance;

  if (mKey === 'tutorial' && fixedDemandOn) {
    game.monthNoiseShareOverride = 0; // только для будущих ходов обучения
  }
  if (mKey === 'challenge') {
    game.eventMode = 'challenge-seeded';
    game.challengePool = clone(cfg.scenario.challengeRisks || cfg.scenario.challengePool || []);
    // Порядок считается ОДИН раз здесь — при создании партии — и хранится в game.challengeOrder
    game.challengeOrder = buildChallengeOrder(game.rngSeed, game.challengePool.length);
    game.challengePoolShownBeforeStart = true;
    game.challengeOrderRuleText = cfg.scenario.challengeOrderRule;
  }

  assertInvariants(game, cfg);
  const prepared = prepareMonth(game, cfg);
  assertInvariants(prepared, cfg);
  return prepared;
}

/**
 * Переключатель «Фиксированный спрос в обучении» (3.4 SPEC).
 * Возвращает НОВЫЙ объект game: меняет только `monthNoiseShareOverride` для будущих (не завершённых) ходов и флаг подписи,
 * НЕ трогая `monthReports`, закрытые месяцы, кассу или историю.
 */
export function setTutorialFixedDemand(game, enabled) {
  const next = clone(game);
  const on = Boolean(enabled);
  next.tutorialFixedDemandEnabled = on;
  if (on) next.monthNoiseShareOverride = 0;
  else delete next.monthNoiseShareOverride; // если свойства нет — ядро берёт cfg.demand.noiseShare (0,05 у Обучения)
  assertInvariants(next);
  return next;
}

export { validateScenario };
