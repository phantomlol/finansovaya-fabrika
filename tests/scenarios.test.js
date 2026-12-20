// @ts-check
/**
 * Тесты пункта 9 («Раздел 9 — Сценарии, кампания и прогрессия») и связанных частей модуля сценариев
 * (песочница, обучение, кампания, «Испытание на устойчивость», исходы завершения, бумажная сверка P1,
 * условия F.1–F.7 как учебное наполнение этапов кампании и правила балансировки F.8).
 *
 * Файл полностью самодостаточен: использует только `node:test`, `node:assert/strict`, `node:fs`
 * (для чтения сохранённой бумажной последовательности `docs/paper-sequences.json`) и модули проекта
 * из `src/` и снимка модели ядра `src/domain/` и `src/scenarios/` (никаких внешних временных файлов).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import * as barrel from '../src/scenarios/index.js';
import * as modBase from '../src/scenarios/baseConfig.js';
import * as modValidate from '../src/scenarios/validateScenario.js';
import * as modEvents from '../src/scenarios/events.js';
import * as modModes from '../src/scenarios/modes.js';
import * as modSandbox from '../src/scenarios/sandbox.js';
import * as modTutorial from '../src/scenarios/tutorial.js';
import * as modCampaign from '../src/scenarios/campaign.js';

import {
  createBaseConfig,
  validateScenario,
  createCampaignModeConfig,
  createCampaignGame,
  setTutorialFixedDemand,
  CAMPAIGN_MODE_KEYS,
  SANDBOX_DEFAULTS,
  SANDBOX_FIELD_SPECS,
  SANDBOX_RESET_BUTTON,
  SANDBOX_DISCLAIMERS,
  buildSandboxConfig,
  createSandboxGame,
  validateSandboxSettings,
  validateSandboxCompanyLabel,
  buildSandboxRulesBlock,
  buildSandboxEventsByMonth,
  resetSandboxSettingsToDefaults,
  restartSandboxWithSameSettings,
  TUTORIAL_STEPS,
  CAMPAIGN_OUTCOME_NAMES,
  OUTCOME_STEADY,
  OUTCOME_GROWTH_RISK,
  OUTCOME_RECOVERY_NEEDED,
  OUTCOME_PROFIT_LIQUIDITY_FRAGILE,
  TITLE92_STAGE_NAMES,
  TITLEF_STAGE_NAMES,
} from '../src/scenarios/index.js';

import {
  executeMonth, advanceAfterMonthResult, computeMonthLimits, simulateMonth,
  buildChallengeOrder, defaultDraftPlanForMonth,
} from '../src/domain/resolveMonth.js';
import { validatePlanStructure } from '../src/domain/validatePlan.js';
import { checkInvariants } from '../src/domain/invariants.js';
import {
  computeRecoveryContext, listRecoveryOptions, applyRecoveryOption, finishRecovery,
} from '../src/domain/recovery.js';
import { sumReceivables, sumPayables } from '../src/domain/finance.js';

const clone = (x) => structuredClone(x);

function assertNoBrokenTokens(text, label = '') {
  const s = typeof text === 'string' ? text : JSON.stringify(text);
  assert.equal(/undefined|\bNaN\b|\bInfinity\b/.test(s), false, `В тексте/данных есть служебный мусор (${label}): ${s.slice(0, 180)}`);
}

/** Мапа выбранных вариантов карточек текущего месяца — всегда по ключу ev.id из currentMonthEvents. */
function defaultEventMap(game, overrideValue = null) {
  const map = {};
  for (const ev of (game.currentMonthEvents || [])) {
    if (Array.isArray(ev.options) && ev.options.length) {
      const v = overrideValue !== null ? overrideValue : (ev.defaultOption ?? ev.options[0].value);
      map[ev.id] = ev.options.some(o => o.value === v) ? v : (ev.defaultOption ?? ev.options[0].value);
    }
  }
  return map;
}

/**
 * Штатное завершение режима восстановления через реальные правила домена:
 * сначала использует доступные конструктивные шаги (снятие метки резерва, срочная продажа остатка,
 * перенос бизнес-счетов, осознанное продолжение с обязательствами — каждый не чаще раза за месяц),
 * затем вызывает `finishRecovery` и проверяет инварианты.
 */
function resolveRecoveryWithDomain(gIn, cfg) {
  let cur = clone(gIn);
  for (let iter = 0; iter < 12 && cur.phase === 'recovery'; iter++) {
    const ctx = computeRecoveryContext(cur, cfg);
    if (ctx.dueNowTotal <= 0.005) break;
    const opts = listRecoveryOptions(cur, cfg);
    const used = new Set((cur.recoveryRecords || []).filter(r => r.monthIndex === ctx.monthIndex).map(r => r.optionId));

    if (!used.has('use-reserve') && cur.reserveBalance > 0.005 && ctx.cashAboveReserve < ctx.dueNowTotal) {
      const amount = Math.min(cur.reserveBalance, Math.max(1, roundUp2(ctx.shortageAfterCashAboveReserve + 0.05)));
      const r = applyRecoveryOption(cur, 'use-reserve', { amount }, cfg);
      if (r.ok) { cur = r.nextGame; continue; }
    }
    if (!used.has('sell-stock-urgent') && cur.finishedGoods > 0) {
      const gapMoney = Math.max(0, ctx.dueNowTotal - Math.max(0, cur.cashBalance - Math.min(cur.reserveBalance, cur.cashBalance)));
      const qty = Math.min(cur.finishedGoods, Math.max(1, Math.ceil(gapMoney / Math.max(1, ctx.urgentUnitPrice))));
      const r = applyRecoveryOption(cur, 'sell-stock-urgent', { qty }, cfg);
      if (r.ok) { cur = r.nextGame; continue; }
    }
    if (!used.has('defer-payables-1m') && opts.find(o => o.id === 'defer-payables-1m')?.available) {
      const r = applyRecoveryOption(cur, 'defer-payables-1m', {}, cfg);
      if (r.ok) { cur = r.nextGame; continue; }
    }
    if (!used.has('continue-with-obligations') && opts.find(o => o.id === 'continue-with-obligations')?.available) {
      const r = applyRecoveryOption(cur, 'continue-with-obligations', {}, cfg);
      if (r.ok) { cur = r.nextGame; continue; }
    }
    break;
  }
  if (cur.phase === 'recovery') cur = finishRecovery(cur, cfg).nextGame;
  assert.ok(checkInvariants(cur, cfg).length === 0, `Инварианты после шагов восстановления: ${JSON.stringify(checkInvariants(cur, cfg))}`);
  return cur;
}

function roundUp2(n) {
  return Math.ceil(n * 100) / 100;
}

/**
 * Прогон полного цикла кампании (tutorial / standard / challenge) через реальный `executeMonth`
 * и `advanceAfterMonthResult` без единого подменённого расчёта.
 * `planFn(g, m, cfg)` возвращает черновик плана игрока; `pickOption(ev, m, g, plan)` — выбор варианта карточки.
 */
function playFullCampaign(modeKey, seed, planFn, pickOption = null, recoveryHandler = null) {
  const cfg = createCampaignModeConfig(modeKey, { seed });
  let g = createCampaignGame(modeKey, { seed, cfg });
  const reports = [];
  const limitsByMonth = [];
  const planSnapshots = [];
  const eventChoices = [];
  let invariantViolations = 0;
  let recoveryVisits = 0;

  for (let step = 0; step < 20 && g.phase !== 'campaign-summary'; step++) {
    const m = g.monthIndex;
    const userPlan = planFn(g, m, cfg) || {};
    const p = {
      price: 20, production: 80, purchaseRaw: 40, ads: 0, desiredReserve: 300,
      maintenance: 0, training: 0, takeLoan: false, ...userPlan,
    };
    // Держим валидационные правила поля в силе до проверки плана:
    const limPre = computeMonthLimits(g, p, cfg);
    p.production = Math.max(0, Math.min(Math.floor(Number(p.production) || 0), limPre.physicalMaxProduction));
    p.purchaseRaw = Math.max(0, Math.min(Math.floor(Number(p.purchaseRaw) || 0), limPre.freeWarehouseSpace));
    p.ads = Math.max(0, Math.min(Number(p.ads) || 0, cfg.limits?.maxAdsBudget ?? 5000));
    p.desiredReserve = Math.max(0, Math.min(Number(p.desiredReserve) || 0, cfg.limits?.maxDesiredReserve ?? 10000));
    p.price = Math.max(1, Math.min(Number(p.price) || 20, cfg.limits?.maxPrice ?? 200));

    const mCost = cfg.production.maintenanceCost || 80;
    const tCost = cfg.production.trainingCost || 100;
    p.maintenance = (m >= (cfg.tools.maintenanceFromMonth ?? 4) && (p.maintenance === true || Number(p.maintenance) >= mCost)) ? mCost : 0;
    p.training = (m >= (cfg.tools.trainingFromMonth ?? 5) && (g.trainingLevel || 0) < 4 && (p.training === true || Number(p.training) >= tCost)) ? tCost : 0;
    if (m < (cfg.tools.loanFromMonth ?? 5)) p.takeLoan = false;

    const evMap = {};
    for (const ev of (g.currentMonthEvents || [])) {
      if (Array.isArray(ev.options) && ev.options.length) {
        const want = pickOption ? pickOption(ev, m, g, p) : (ev.defaultOption ?? ev.options[0].value);
        evMap[ev.id] = ev.options.some(o => o.value === want) ? want : (ev.defaultOption ?? ev.options[0].value);
      }
    }
    p.eventOption = evMap;

    const limBefore = computeMonthLimits(g, p, cfg);
    const chk = validatePlanStructure(g, p, { activeEvents: g.currentMonthEvents || [] }, cfg);
    assert.equal(chk.ok, true, `Блокировка плана в ${modeKey}, мес. ${m}, seed ${seed}: ${JSON.stringify(chk.errors.map(e => `${e.code}: ${e.fact}`))}`);

    const out = executeMonth(g, p, cfg);
    const t = out.report.totals;
    assert.ok(t.started <= p.production && t.started <= limBefore.physicalMaxProduction && t.started <= limBefore.maxAllowedProduction,
      `started=${t.started} превысил лимит: plan=${p.production}, physMax=${limBefore.physicalMaxProduction}, maxAllowed=${limBefore.maxAllowedProduction}`);
    assert.ok(checkInvariants(out.nextGame, cfg).length === 0, `Инварианты сразу после executeMonth мес. ${m} нарушены`);

    reports.push(out.report);
    limitsByMonth.push(limBefore);
    planSnapshots.push(clone(p));
    eventChoices.push(clone(evMap));

    let cur = out.nextGame;
    if (cur.phase === 'recovery') {
      recoveryVisits += 1;
      cur = recoveryHandler ? recoveryHandler(cur, cfg, m) : resolveRecoveryWithDomain(cur, cfg);
      if (cur.phase === 'recovery') cur = finishRecovery(cur, cfg).nextGame;
    }
    if (checkInvariants(cur, cfg).length) invariantViolations += 1;
    g = advanceAfterMonthResult(cur, cfg).nextGame;
    if (checkInvariants(g, cfg).length) invariantViolations += 1;
  }

  assert.equal(g.phase, 'campaign-summary', `Кампания ${modeKey} должна заканчиваться в campaign-summary`);
  assert.equal(g.monthReports.length, g.totalMonths, 'В истории все сыгранные отчёты месяцев');
  assert.ok(g.campaignSummary, 'Сводка кампании campaignSummary сформирована');
  return { game: g, cfg, reports, limitsByMonth, planSnapshots, eventChoices, recoveryVisits, invariantViolations };
}

/** Центральный прогноз спроса месяца из доступного ДО хода инструмента моделирования (`simulateMonth` с центром шума). */
function expectedDemandCenter(g, price, ads, cfg) {
  const probe = {
    price, production: 0, purchaseRaw: 0, ads, desiredReserve: 0,
    maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g),
  };
  return simulateMonth(g, probe, cfg, { demandRoll: 0 }).totals.demandExpected;
}

// ════════════════════════════════════════════════════════════════════════════════════════════
// А. Баррель, валидаторы и базовые конфигурации
// ════════════════════════════════════════════════════════════════════════════════════════════

test('Баррель src/scenarios/index.js реэкспортирует все 7 сценарных модулей без потерь экспортов', () => {
  const mods = [modBase, modValidate, modEvents, modModes, modSandbox, modTutorial, modCampaign];
  let totalBindings = 0;
  for (const mod of mods) {
    for (const key of Object.keys(mod)) {
      totalBindings += 1;
      assert.ok(Object.prototype.hasOwnProperty.call(barrel, key), `В барреле отсутствует экспорт ${key}`);
      assert.equal(barrel[key], mod[key], `Экспорт ${key} в барреле должен указывать на ту же функцию/константу`);
    }
  }
  assert.ok(totalBindings >= 110, `Ожидается много публичных точек входа (насчитано ${totalBindings})`);
  assert.equal(typeof barrel.validateScenario, 'function');
});

test('Базовая и режимные конфигурации проходят validateScenario; стартовый капитал согласован с деньгами и сырьём', () => {
  const base = createBaseConfig();
  assert.equal(base.start.cashBalance, 2400);
  assert.ok(base.start.reserveBalance > 0 && base.start.reserveBalance < base.start.cashBalance, 'Резерв находится внутри денег на счету');
  // Сам по себе экономический пакет baseConfig не несёт блока метаданных сценария `scenario` — и валидатор этого строго требует:
  const bareCheck = validateScenario(base);
  assert.equal(bareCheck.ok, false);
  assert.ok(bareCheck.errors.some(e => e.includes('scenario')), 'Валидатор требует самодостаточный блок scenario');
  assert.equal(validateScenario({ ...clone(base), scenario: clone(createCampaignModeConfig('tutorial').scenario) }).ok, true, 'С добавленным валидным блоком scenario пакет проходит валидацию');

  for (const modeKey of CAMPAIGN_MODE_KEYS) {
    const cfg = createCampaignModeConfig(modeKey);
    const res = validateScenario(cfg);
    assert.equal(res.ok, true, `Конфигурация ${modeKey} невалидна: ${res.errors.join('; ')}`);
    assert.equal(cfg.scenario.modeKey, modeKey);
    const startVal = cfg.start.cashBalance + cfg.start.rawInventoryValue + (cfg.start.finishedInventoryValue || 0);
    assert.equal(cfg.economy.initialOwnerCapital, startVal, 'Начальный капитал равен сумме учтённых денег, сырья и готовой продукции');
  }
  const sbCfg = buildSandboxConfig(SANDBOX_DEFAULTS);
  assert.equal(validateScenario(sbCfg).ok, true);
});

test('validateScenario отклоняет некорректные конфигурации и не мутирует проверяемый объект', () => {
  const base = createCampaignModeConfig('tutorial', { seed: 2026 });
  const snapshot = JSON.stringify(base);
  assert.equal(validateScenario(base).ok, true);
  assert.equal(JSON.stringify(base), snapshot, 'validateScenario чистая — не меняет входной конфиг');

  const mutants = [
    ['пустой scenario.id', (c) => { c.scenario.id = ''; }],
    ['несовпадение initialOwnerCapital', (c) => { c.economy.initialOwnerCapital = c.economy.initialOwnerCapital + 500; }],
    ['отрицательный стартовый остаток кассы', (c) => { c.start.cashBalance = -10; }],
    ['нулевая/отрицательная цена материала', (c) => { c.material.basePrice = 0; }],
  ];
  for (const [name, mut] of mutants) {
    const c = clone(base);
    mut(c);
    const res = validateScenario(c);
    assert.equal(res.ok, false, `Мутант «${name}» должен быть отклонён`);
    assert.ok(res.errors.length > 0, `У мутанта «${name}» есть понятные ошибки`);
  }

  const chBase = createCampaignModeConfig('challenge');
  const chFew = clone(chBase);
  chFew.scenario.challengeRisks = chFew.scenario.challengeRisks.slice(0, 5);
  const chFewRes = validateScenario(chFew);
  assert.equal(chFewRes.ok, false);
  assert.ok(chFewRes.errors.some(e => e.includes('ровно 6')), 'Указано требование ровно 6 рисков');

  const shortDesc = clone(base);
  shortDesc.scenario.eventsByMonth[1][0].description = 'коротко';
  assert.equal(validateScenario(shortDesc).ok, false, 'Слишком короткое описание карточки отклоняется');

  const shortOpt = clone(base);
  const cardWithOpts = shortOpt.scenario.eventsByMonth[3][0];
  assert.ok(Array.isArray(cardWithOpts.options) && cardWithOpts.options.length >= 2);
  cardWithOpts.options[0].description = 'мало';
  assert.equal(validateScenario(shortOpt).ok, false, 'Слишком короткое описание варианта карточки отклоняется');

  // У карточек с вариантами корневой effects пустой (последствия задаются внутри выбранного варианта):
  for (const list of [
    ...Object.values(barrel.getTutorialEventsByMonth()).flat(),
    ...Object.values(barrel.getStandardEventsByMonth()).flat(),
    ...barrel.getChallengeRisks(),
    ...barrel.getSandboxEventCatalog(),
  ]) {
    if (Array.isArray(list.options) && list.options.length > 0) {
      assert.deepEqual(list.effects || {}, {}, `У карточки ${list.id} с вариантами корневой effects должен быть пустым`);
    }
  }
});

test('Каталог событий: 31 различный шаблон карточек (7 + 6 + 6 + 12) и 6 рисков испытания в режиме challenge', () => {
  const tut = Object.values(barrel.getTutorialEventsByMonth()).flat();
  const std = Object.values(barrel.getStandardEventsByMonth()).flat();
  const ch = barrel.getChallengeRisks();
  const sb = barrel.getSandboxEventCatalog();
  assert.equal(tut.length, 7, '7 учебных карт: 1–5 по одной, месяц 6 — две');
  assert.equal(std.length, 6, '6 стандартных карт — по одной на месяцы 1–6');
  assert.equal(ch.length, 6, '6 рисков испытания');
  assert.equal(sb.length, 12, '12 карт открытого каталога песочницы');

  const all = [...tut, ...std, ...ch, ...sb];
  assert.equal(all.length, 31);
  assert.equal(new Set(all.map(e => e.id)).size, 31, 'Все 31 шаблон имеют уникальные идентификаторы');

  const tutByM = barrel.getTutorialEventsByMonth();
  for (let m = 1; m <= 5; m++) assert.equal(tutByM[m].length, 1, `Обучение месяц ${m}: фиксированно 1 карта`);
  assert.equal(tutByM[6].length, 2, 'Обучение месяц 6: ровно 2 события (поставщик и дилер)');
  const stdByM = barrel.getStandardEventsByMonth();
  for (let m = 1; m <= 6; m++) assert.equal(stdByM[m].length, 1, `Стандарт месяц ${m}: 1 карта`);

  for (const ev of all) {
    assert.ok(typeof ev.id === 'string' && ev.id.length >= 3);
    assert.ok(typeof ev.title === 'string' && ev.title.length >= 3);
    assert.ok(typeof ev.description === 'string' && ev.description.length >= 20);
    assertNoBrokenTokens({ t: ev.title, d: ev.description, o: (ev.options || []).map(o => `${o.label}|${o.description}`) }, ev.id);
  }

  const chRisks = chBaseRiskCheck();
  assert.ok(chRisks.every(r => r.id.startsWith('risk-ch-')), 'Все 6 рисков испытания имеют префикс risk-ch-');

  // Геттеры отдают глубокие копии — внешняя мутация не портит каталог:
  const copy = barrel.getSandboxEventCatalog();
  copy[0].title = 'ИЗМЕНЕНО ИЗВНЕ';
  assert.notEqual(barrel.getSandboxEventCatalog()[0].title, 'ИЗМЕНЕНО ИЗВНЕ');
});

function chBaseRiskCheck() {
  const cfg = createCampaignModeConfig('challenge', { seed: 6006 });
  assert.equal(cfg.scenario.challengeRisks.length, 6);
  assert.deepEqual(cfg.scenario.challengeRisks.map(r => r.id), barrel.getChallengeRisks().map(r => r.id));
  return cfg.scenario.challengeRisks;
}

// ════════════════════════════════════════════════════════════════════════════════════════════
// Б. §9.2 «Кампания из шести этапов» и режимные карточки, снимок конфигурации, скрытый порядок рисков
// ════════════════════════════════════════════════════════════════════════════════════════════

test('6 этапов кампании имеют два согласованных названия (§9.2 и Прил. F), цели и правильный порядок месяцев', () => {
  assert.deepEqual(TITLE92_STAGE_NAMES, [
    'Первая партия', 'Не всё продано', 'Клиент платит позже', 'Резерв или расширение', 'Кредит и планы', 'Устойчивый бизнес',
  ]);
  assert.deepEqual(TITLEF_STAGE_NAMES, [
    'Первая партия', 'Остаток на складе', 'Клиент оплатит позже', 'Резерв или рост', 'График кредита', 'Устойчивая мастерская',
  ]);
  const stages = barrel.getCampaignStages();
  assert.equal(stages.length, 6);
  stages.forEach((s, i) => {
    assert.equal(s.stageNumber, i + 1);
    assert.equal(s.monthIndex, i + 1);
    assert.equal(s.title, TITLE92_STAGE_NAMES[i]);
    assert.equal(s.title92, TITLE92_STAGE_NAMES[i]);
    assert.equal(s.titleF, TITLEF_STAGE_NAMES[i]);
    assert.ok(typeof s.goal === 'string' && s.goal.length > 20);
    assert.equal(barrel.getCampaignStage(i + 1).title, s.title);
  });
  const overview = barrel.getCampaignProgressionOverview(createCampaignModeConfig('tutorial'));
  assert.equal(overview.stages.length, 6);
  assert.equal(typeof overview.rulesBlock.text, 'string');
});

test('Конфигурации 3 режимов кампании фиксируют сценарные различия и сохраняют единые формулы ядра', () => {
  assert.deepEqual(CAMPAIGN_MODE_KEYS, ['tutorial', 'standard', 'challenge']);
  const tutCfg = createCampaignModeConfig('tutorial', { seed: 2026 });
  const stdCfg = createCampaignModeConfig('standard', { seed: 3030 });
  const chCfg = createCampaignModeConfig('challenge', { seed: 6006 });

  // Инструменты открываются позже в обучении, чем в стандартном/испытании:
  assert.equal(tutCfg.tools.maintenanceFromMonth, 4);
  assert.equal(tutCfg.tools.trainingFromMonth, 5);
  assert.equal(tutCfg.tools.loanFromMonth, 5);
  assert.equal(stdCfg.tools.maintenanceFromMonth, 2);
  assert.equal(stdCfg.tools.trainingFromMonth, 3);
  assert.equal(stdCfg.tools.loanFromMonth, 4);
  assert.equal(chCfg.tools.loanFromMonth, 3);

  // В испытании меньше стартовых денег, сырья, выше аренда — ресурсы ограничены (§9.4):
  assert.ok(chCfg.start.cashBalance < stdCfg.start.cashBalance, 'Стартовая касса в испытании меньше стандартной');
  assert.ok(chCfg.start.rawMaterials < stdCfg.start.rawMaterials, 'Стартовый запас сырья в испытании меньше');
  assert.ok(chCfg.economy.fixedCostMonthly > stdCfg.economy.fixedCostMonthly, 'Постоянные расходы в испытании выше');

  for (const cfg of [tutCfg, stdCfg, chCfg]) {
    const rules = barrel.buildRulesOfModeBlock(cfg);
    assert.ok(Array.isArray(rules.lines) && rules.lines.length >= 5);
    assert.equal(rules.text, rules.lines.join('\n'));
  }

  for (const mk of ['tutorial', 'standard', 'challenge', 'sandbox']) {
    const card = barrel.getScenarioCardInfo(mk);
    assert.equal(card.modeKey, mk);
    assert.ok(typeof card.title === 'string' && card.title.length > 2);
    const lead = card.subtitle || card.summary;
    assert.ok(typeof lead === 'string' && lead.length > 20, `У карточки режима ${mk} есть человеческий подзаголовок/описание`);
  }
});

test('Партия хранит снимок scenarioConfig, игрок не зависит от последующих мутаций внешнего cfg', () => {
  const cfg = createCampaignModeConfig('tutorial', { seed: 4242 });
  const cfgBefore = JSON.stringify(cfg);
  const g = createCampaignGame('tutorial', { seed: 4242, cfg });
  assert.deepEqual(g.scenarioConfig, cfg);
  assert.notEqual(g.scenarioConfig, cfg, 'game.scenarioConfig — глубокая копия-снимок');
  assert.equal(g.phase, 'overview');
  assert.equal(g.monthIndex, 1);
  assert.equal(g.totalMonths, 6);
  assert.ok(g.currentMonthEvents.length === 1, 'Карточка месяца 1 уже видна в Новостях');

  cfg.demand.baseDemand = 5;
  cfg.start.cashBalance = 1;
  assert.notEqual(g.scenarioConfig.demand.baseDemand, 5);
  assert.equal(g.scenarioConfig.start.cashBalance, cfg.scenarioConfig ? 2400 : 2400);
  assert.equal(JSON.stringify(g.scenarioConfig.start), JSON.stringify(createCampaignModeConfig('tutorial', { seed: 4242 }).start));
});

test('Переключатель «Фиксированный спрос в обучении» делает спрос будущего месяца равным центру и не меняет историю', () => {
  const cfg = createCampaignModeConfig('tutorial', { seed: 555 });
  const gOrig = createCampaignGame('tutorial', { seed: 555, cfg });
  const origSnapshot = JSON.stringify(gOrig);
  const gFixed = setTutorialFixedDemand(gOrig, true);
  assert.equal(JSON.stringify(gOrig), origSnapshot, 'Исходный game не мутирует');
  assert.equal(gFixed.tutorialFixedDemandEnabled, true);
  assert.equal(gFixed.monthNoiseShareOverride, 0);

  const out = executeMonth(gFixed, { price: 20, production: 80, purchaseRaw: 0, ads: 0, desiredReserve: 300, maintenance: 0, training: 0, takeLoan: false, eventOption: {} }, cfg);
  assert.equal(out.report.totals.demandRealized, out.report.totals.demandExpected, 'Факт спроса совпадает с центральным ориентиром');

  const gUnfixed = setTutorialFixedDemand(gFixed, false);
  assert.equal('monthNoiseShareOverride' in gUnfixed, false, 'При выключении переопределение снято');
});

test('Испытание: 6 рисков открыты заранее, их порядок скрыт до месяцев, детерминирован seed и в игре по одному', () => {
  const orderA1 = buildChallengeOrder(2026, 6);
  const orderA2 = buildChallengeOrder(2026, 6);
  const orderB = buildChallengeOrder(6006, 6);
  assert.deepEqual(orderA1, orderA2, 'Один и тот же seed даёт один и тот же порядок');
  assert.deepEqual([...orderA1].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5], 'Порядок — перестановка шести индексов');
  assert.notDeepEqual(orderA1, orderB, 'Разные seed дают разный порядок испытания');

  const info = barrel.getScenarioCardInfo('challenge');
  assert.equal(info.challengePoolVisibleBeforeStart, true);
  assert.equal(info.challengePool.length, 6, 'Список 6 возможных рисков известен заранее');
  assert.equal(info.challengeOrderVisibleBeforeStart, false, 'Порядок заранее не показывается');
  assert.equal('challengeOrder' in info, false, 'В стартовой карточке режима нет самой перестановки');

  const runOne = (seed) => {
    let g = createCampaignGame('challenge', { seed });
    const cfg = g.scenarioConfig;
    const orderAtStart = clone(g.challengeOrder);
    const idsByMonth = [];
    for (let m = 1; m <= 6; m++) {
      assert.equal(g.currentMonthEvents.length, 1, `Испытание месяц ${m}: игрок видит только одну текущую карту`);
      const expectedRisk = g.challengePool[orderAtStart[m - 1]];
      assert.equal(g.currentMonthEvents[0].id, expectedRisk.id, 'В месяце m открыт риск из позиции (m-1) зафиксированного порядка');
      idsByMonth.push(g.currentMonthEvents[0].id);

      const p = { price: 21, production: 65, purchaseRaw: 65, ads: 30, desiredReserve: 280, maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g) };
      const lim = computeMonthLimits(g, p, cfg);
      p.production = Math.min(p.production, lim.physicalMaxProduction);
      p.purchaseRaw = Math.min(p.purchaseRaw, lim.freeWarehouseSpace);
      const out = executeMonth(g, p, cfg);
      let cur = out.nextGame;
      if (cur.phase === 'recovery') cur = resolveRecoveryWithDomain(cur, cfg);
      g = advanceAfterMonthResult(cur, cfg).nextGame;
      assert.deepEqual(g.challengeOrder, orderAtStart, 'Порядок рисков за всю партию не меняется');
      assert.ok(checkInvariants(g, cfg).length === 0);
    }
    assert.equal(g.phase, 'campaign-summary');
    assert.equal(new Set(idsByMonth).size, 6, 'За 6 месяцев выпали все 6 различных рисков по одному разу');
    return idsByMonth;
  };

  assert.deepEqual(runOne(6006), runOne(6006), 'Две партии с одним seed проходят через одну и ту же последовательность рисков');
});

// ════════════════════════════════════════════════════════════════════════════════════════════
// В. §9.1 Обучающий режим — 6 шагов, подсказки, справка «?», отмена ввода до подтверждения
// ════════════════════════════════════════════════════════════════════════════════════════════

test('Обучение §9.1: ровно 6 последовательных шагов с целью, действием, пояснением и возможностью отмены ввода', () => {
  assert.equal(TUTORIAL_STEPS.length, 6);
  const expectedSubstrings = [
    ['мастерской', 'стартовым капиталом'],
    ['цену', 'небольшую партию'],
    ['выручку', 'остаток товара'],
    ['позже'],
    ['Сравнить план с фактом', 'денежный остаток'],
    ['резерв', 'заранее известное событие'],
  ];
  TUTORIAL_STEPS.forEach((s, idx) => {
    assert.equal(s.stepNumber, idx + 1);
    assert.ok(typeof s.goal === 'string' && s.goal.length > 15);
    assert.ok(typeof s.action === 'string' && s.action.length > 25);
    assert.ok(typeof s.explanation === 'string' && s.explanation.length > 30);
    assert.equal(s.canCancelInput, true);
    assert.ok(typeof s.cancelNote === 'string' && s.cancelNote.length > 10);
    for (const sub of expectedSubstrings[idx]) {
      assert.ok(`${s.title} ${s.goal} ${s.action}`.toLowerCase().includes(sub.toLowerCase()), `Шаг ${idx + 1} содержит тему «${sub}»`);
    }
  });
});

test('Обучение §9.1: одновременно не больше 1 крупной подсказки; её можно закрыть, а правила остаются в «?»', () => {
  let guide = modTutorial.createTutorialGuide();
  const initialGuideCopy = clone(guide);
  assert.equal(guide.maxLargeHintsAtOnce, 1);
  assert.equal(barrel.isTutorialCompleted(guide), false);

  const seenStepIds = [];
  for (let i = 0; i < 6; i++) {
    const cur = barrel.getCurrentTutorialStep(guide);
    assert.ok(cur && cur.stepNumber === i + 1, `Идём строго по шагам 1..6 (сейчас ${cur && cur.stepNumber})`);
    seenStepIds.push(cur.id);

    const visible = barrel.getVisibleTutorialHints(guide);
    assert.ok(visible.length <= 1, 'Одновременно не более одной крупной подсказки');
    assert.equal(visible.length, 1);
    assert.equal(visible[0].canCloseHint, true);

    // Игрок закрывает крупную подсказку — она скрывается, но шаг сам не пропускается и не завершается:
    guide = modTutorial.dismissTutorialStepHint(guide, cur.id);
    assert.equal(barrel.getVisibleTutorialHints(guide).length, 0, 'После закрытия крупных подсказок не осталось');
    assert.equal(barrel.getCurrentTutorialStep(guide).id, cur.id, 'Шаг остаётся текущим');

    const help = modTutorial.openTutorialHelp(guide, cur.id);
    assert.equal(help.helpButtonLabel, '?');
    assert.equal(help.importantInfoRemainsAvailable, true);
    assert.equal(help.availableAfterDismiss, true);
    assert.ok(help.text.includes(cur.explanation), 'В справке «?» доступно пояснение шага');
    assert.ok(help.text.includes(cur.goal), 'В справке «?» доступна цель шага');

    const beforeComplete = clone(guide);
    guide = barrel.completeTutorialStep(guide, cur.id);
    assert.ok(guide.completedStepIds.includes(cur.id));
    assert.equal(guide.completedStepIds.length, i + 1, 'Завершается ровно один шаг за вызов');
    assert.ok(JSON.stringify(beforeComplete) !== JSON.stringify(guide), 'Шаг продвинулся');
  }

  assert.equal(new Set(seenStepIds).size, 6);
  assert.equal(barrel.isTutorialCompleted(guide), true);
  assert.equal(barrel.getCurrentTutorialStep(guide), null);
  assert.equal(barrel.getVisibleTutorialHints(guide).length, 0);
  const helpAfterAll = modTutorial.openTutorialHelp(guide, TUTORIAL_STEPS[5].id);
  assert.equal(helpAfterAll.availableAfterCompletion, true);
  assert.equal(helpAfterAll.importantInfoRemainsAvailable, true);
  assert.deepEqual(initialGuideCopy.completedStepIds, [], 'Первоначальный снимок guide не был мутирован');
});

test('Обучение §9.1: изменения черновика можно отменить до подтверждения — деньги, склад и сохранённый план не меняются', () => {
  const g = createCampaignGame('tutorial', { seed: 2026 });
  const gameSnap = JSON.stringify(g);
  const committed = barrel.getDefaultDraftForTutorialMonth(g, g.scenarioConfig);
  assert.ok(committed && typeof committed.price === 'number', 'Получен дефолтный черновик месяца');

  const committedSnap = clone(committed);
  let edit = modTutorial.beginTutorialDraftEdit(committed);
  assert.deepEqual(edit.draft, committedSnap);
  assert.equal(edit.dirty, false);

  edit = modTutorial.updateTutorialDraftEdit(edit, { price: 33, production: 95, desiredReserve: 1200 });
  assert.equal(edit.draft.price, 33);
  assert.equal(edit.draft.production, 95);
  assert.equal(edit.draft.desiredReserve, 1200);
  assert.equal(edit.dirty, true);
  assert.deepEqual(edit.savedDraft, committedSnap, 'Эталон savedDraft не перезаписывается правками');
  assert.deepEqual(committed, committedSnap);

  const cancelled = modTutorial.cancelTutorialDraftEdit(edit);
  assert.deepEqual(cancelled.draft, committedSnap, 'Отмена вернула ровно сохранённый черновик');
  assert.equal(cancelled.dirty, false);
  assert.equal(cancelled.cancelledLastEdit, true);
  assert.equal(JSON.stringify(g), gameSnap, 'Доменное состояние игры (деньги, склад, фаза) не затронуто отменой черновика');

  const restored = modTutorial.restoreDraftBeforeConfirm(committedSnap);
  assert.deepEqual(restored, committedSnap);
  assert.notEqual(restored, committedSnap, 'Возвращается независимая копия');
});

test('Обучение: порядок событий фиксирован и не зависит от seed; карточки инструментов до открытия не обходятся', () => {
  const sequences = [];
  for (const seed of [101, 202, 303]) {
    let g = createCampaignGame('tutorial', { seed });
    const cfg = g.scenarioConfig;
    const seq = [];
    for (let m = 1; m <= 6; m++) {
      seq.push((g.currentMonthEvents || []).map(e => e.baseCardId || e.id).sort().join(','));
      if (m < cfg.tools.maintenanceFromMonth) {
        const badMaint = { price: 20, production: 50, purchaseRaw: 0, ads: 0, desiredReserve: 300, maintenance: 80, training: 0, takeLoan: false, eventOption: defaultEventMap(g) };
        assert.equal(validatePlanStructure(g, badMaint, { activeEvents: g.currentMonthEvents }, cfg).ok, false, 'Обслуживание заблокировано до его открытия');
      }
      if (m < cfg.tools.trainingFromMonth) {
        const badTrain = { price: 20, production: 50, purchaseRaw: 0, ads: 0, desiredReserve: 300, maintenance: 0, training: 100, takeLoan: false, eventOption: defaultEventMap(g) };
        assert.equal(validatePlanStructure(g, badTrain, { activeEvents: g.currentMonthEvents }, cfg).ok, false, 'Обучение персонала заблокировано до его открытия');
      }
      if (m < cfg.tools.loanFromMonth) {
        const badLoan = { price: 20, production: 50, purchaseRaw: 0, ads: 0, desiredReserve: 300, maintenance: 0, training: 0, takeLoan: true, eventOption: defaultEventMap(g) };
        assert.equal(validatePlanStructure(g, badLoan, { activeEvents: g.currentMonthEvents }, cfg).ok, false, 'Заём заблокирован до месяца его открытия');
      }

      const p = { price: 20, production: 60, purchaseRaw: 50, ads: 0, desiredReserve: 300, maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g) };
      const out = executeMonth(g, p, cfg);
      let cur = out.nextGame;
      if (cur.phase === 'recovery') cur = resolveRecoveryWithDomain(cur, cfg);
      g = advanceAfterMonthResult(cur, cfg).nextGame;
    }
    sequences.push(seq);
  }
  assert.deepEqual(sequences[0], sequences[1]);
  assert.deepEqual(sequences[1], sequences[2], 'Во всех трёх прогонах события учебного сценария идентичны и неизменны');
});

// ════════════════════════════════════════════════════════════════════════════════════════════
// Г. §9.3 Песочница — 9 полей, диапазоны, сброс, приватность, влияние каждого поля, отсутствие рыночного прогноза
// ════════════════════════════════════════════════════════════════════════════════════════════

test('Песочница §9.3: ровно 9 настраиваемых полей с разумными диапазонами, единицами измерения и подсказками', () => {
  assert.equal(SANDBOX_FIELD_SPECS.length, 9);
  assert.equal(Object.keys(SANDBOX_DEFAULTS).length, 9);
  const requiredSeven = ['durationMonths', 'initialRawKits', 'baseDemand', 'materialPrice', 'paymentDelayMonths', 'rentMonthly', 'eventsMode'];
  const specKeys = SANDBOX_FIELD_SPECS.map(s => s.key);
  for (const k of requiredSeven) assert.ok(specKeys.includes(k), `Поле 9.3 «${k}» есть в форме`);
  assert.deepEqual([...new Set(specKeys)].sort(), Object.keys(SANDBOX_DEFAULTS).sort());

  for (const spec of SANDBOX_FIELD_SPECS) {
    assert.ok(typeof spec.label === 'string' && spec.label.length > 3, `${spec.key}: есть человеческое название`);
    assert.ok(typeof spec.unit === 'string' && spec.unit.length > 3, `${spec.key}: указана единица измерения`);
    assert.ok(typeof spec.hint === 'string' && spec.hint.length > 25, `${spec.key}: есть развёрнутая подсказка`);
    if (spec.type === 'number') {
      assert.equal(typeof spec.min, 'number');
      assert.equal(typeof spec.max, 'number');
      assert.ok(spec.min < spec.max, `${spec.key}: min < max`);
      assert.ok(spec.defaultValue >= spec.min && spec.defaultValue <= spec.max);
    } else if (spec.type === 'select') {
      assert.deepEqual(spec.values, ['fixed', 'random', 'none']);
      assert.ok(spec.values.includes(spec.defaultValue));
    }
  }
});

test('Песочница §9.3: валидация диапазонов всех числовых полей и списка событий', () => {
  const numericBounds = [
    ['durationMonths', 3, 12, 2, 13],
    ['initialRawKits', 0, 200, -1, 201],
    ['baseDemand', 20, 150, 19, 151],
    ['materialPrice', 3, 10, 2.5, 10.5],
    ['paymentDelayMonths', 1, 3, 0, 4],
    ['rentMonthly', 150, 600, 140, 610],
    ['seed', 1, 1000000, 0, 1000001],
  ];
  for (const [key, min, max, badMin, badMax] of numericBounds) {
    const atMin = validateSandboxSettings({ ...SANDBOX_DEFAULTS, [key]: min });
    const atMax = validateSandboxSettings({ ...SANDBOX_DEFAULTS, [key]: max });
    assert.equal(atMin.ok, true, `${key}=${min} принимается`);
    assert.equal(atMin.settings[key], min);
    assert.equal(atMax.ok, true, `${key}=${max} принимается`);
    assert.equal(atMax.settings[key], max);

    for (const bad of [badMin, badMax]) {
      const res = validateSandboxSettings({ ...SANDBOX_DEFAULTS, [key]: bad });
      assert.equal(res.ok, false, `${key}=${bad} должно быть отклонено (диапазон ${min}–${max})`);
      assert.ok(res.errors.length > 0);
      assertNoBrokenTokens(res.errors.join(' '));
    }
  }

  for (const em of ['fixed', 'random', 'none']) {
    assert.equal(validateSandboxSettings({ ...SANDBOX_DEFAULTS, eventsMode: em }).ok, true);
  }
  assert.equal(validateSandboxSettings({ ...SANDBOX_DEFAULTS, eventsMode: 'bogus' }).ok, false);

  // Дробное значение для целочисленного поля (длина игры) отклоняется:
  assert.equal(validateSandboxSettings({ ...SANDBOX_DEFAULTS, durationMonths: 4.5 }).ok, false);
});

test('Песочница §9.3: отдельная кнопка восстанавливает стандартные настройки, копия сбрасывается свежей', () => {
  assert.ok(SANDBOX_RESET_BUTTON && typeof SANDBOX_RESET_BUTTON.label === 'string' && SANDBOX_RESET_BUTTON.label.length > 5);
  assert.ok(typeof SANDBOX_RESET_BUTTON.action === 'string' && SANDBOX_RESET_BUTTON.action.length > 3);

  const messy = {
    durationMonths: 11, initialRawKits: 10, baseDemand: 140, materialPrice: 9,
    paymentDelayMonths: 3, rentMonthly: 590, eventsMode: 'random', seed: 424242, companyLabel: 'Тест',
  };
  const restored = resetSandboxSettingsToDefaults();
  assert.deepEqual(restored, SANDBOX_DEFAULTS, 'Сброс возвращает ровно стандартные настройки');
  assert.notEqual(restored, SANDBOX_DEFAULTS);
  restored.rentMonthly = 999;
  assert.equal(SANDBOX_DEFAULTS.rentMonthly, 350, 'Возвращённая копия не мутирует эталонные константы');
  assert.notDeepEqual(messy, restored);
});

test('Песочница §9.3: параметры условны и предназначены для эксперимента, нет видимости рыночного прогноза', () => {
  const cfg = buildSandboxConfig({ ...SANDBOX_DEFAULTS, companyLabel: 'Северный свет' });
  const rules = buildSandboxRulesBlock(cfg);
  assert.ok(rules.text.includes('условные'), 'Прямо указано, что параметры песочницы условные');
  assert.ok(rules.text.includes('учебного эксперимента'), 'Прямо указана цель — учебный эксперимент');
  assert.ok(rules.text.includes('не прогноз рынка'), 'Явно сказано: это не прогноз рынка');
  assert.equal(rules.text.includes(SANDBOX_DISCLAIMERS.conditionalExperiment), true);

  assert.equal(cfg.scenario.isMarketForecast, false);
  assert.equal(cfg.scenario.conditionalParametersOnly, true);
  assert.equal(cfg.scenario.title, 'Песочница');

  const g = createSandboxGame({ ...SANDBOX_DEFAULTS, companyLabel: 'Северный свет' });
  assert.equal(g.scenarioConfig.scenario.isMarketForecast, false);
  assert.ok(g.modeRulesSummary.some(l => l.includes('не прогноз рынка')), 'Правила партии тоже несут этот дисклеймер');
});

test('Песочница §9.3: необязательное название компании — приватность, длина и защита от личных данных', () => {
  assert.equal(validateSandboxCompanyLabel('').ok, true, 'Пустое название допускается — поле необязательно');
  assert.equal(validateSandboxCompanyLabel(undefined).ok, true);
  assert.equal(validateSandboxCompanyLabel('Северный свет').ok, true);

  const forbidden = [
    'ivan.ivanov@example.com',   // email
    '8-999-123-45-67',           // телефон
    '+7 (916) 123-45-67',        // телефон в скобках
    'Дата рождения 21.05.1990',  // дата рождения
    'мой паспорт 123456',        // упоминание документа
    '<script>alert(1)</script>', // HTML/скрипт
    'ссылка https://example.ru', // ссылка
    'й'.repeat(41),              // длина > 40
  ];
  for (const bad of forbidden) {
    const v = validateSandboxCompanyLabel(bad);
    assert.equal(v.ok, false, `Название «${bad}» должно быть отклонено`);
    assert.ok(v.errors.length > 0);
  }

  // Правила и спека поля явно предупреждают не вводить личные данные, указывают на локальное хранение:
  const labelSpec = SANDBOX_FIELD_SPECS.find(s => s.key === 'companyLabel');
  assert.equal(labelSpec.optional, true);
  assert.ok(labelSpec.hint.includes('личные данные') && labelSpec.hint.includes('локально'));
  assert.ok(SANDBOX_DISCLAIMERS.privacy.includes('Не указывайте') && SANDBOX_DISCLAIMERS.privacy.includes('локально'));
  assert.throws(
    () => buildSandboxConfig({ ...SANDBOX_DEFAULTS, companyLabel: 'ivan@example.com' }),
    /INVALID_SANDBOX_SETTINGS/,
    'Попытка собрать конфиг с email в названии мастерской явно отклоняется ошибкой валидации',
  );

  // Локальная подпись сохраняется у игры, официальное имя мастерской не меняется, на расчёт не влияет:
  const gLabel = createSandboxGame({ ...SANDBOX_DEFAULTS, companyLabel: 'Северный свет' });
  const gEmpty = createSandboxGame({ ...SANDBOX_DEFAULTS, companyLabel: '' });
  assert.equal(gLabel.customWorkshopLabel, 'Северный свет');
  assert.equal(gEmpty.customWorkshopLabel, null);
  assert.equal(gLabel.companyLabelStorageScope, 'local-only');
  assert.equal(gLabel.scenarioConfig.scenario.collectingPersonalData, false);
  assert.equal(gLabel.scenarioConfig.scenario.localOnlyStorage, true);

  const plan = { price: 20, production: 50, purchaseRaw: 30, ads: 10, desiredReserve: 200, maintenance: 0, training: 0, takeLoan: false, eventOption: {} };
  const rL = executeMonth(gLabel, plan, gLabel.scenarioConfig, { demandRoll: 0 }).report.totals;
  const rE = executeMonth(gEmpty, plan, gEmpty.scenarioConfig, { demandRoll: 0 }).report.totals;
  assert.equal(rL.revenue, rE.revenue);
  assert.equal(rL.netResult, rE.netResult);
  assert.equal(rL.cashEnd, rE.cashEnd);
});

test('Песочница §9.3: поле «Длина игры» (3 и 12 мес.) меняет настоящую длину партии и корректный экран итогов', () => {
  for (const dur of [3, 12]) {
    let g = createSandboxGame({ ...SANDBOX_DEFAULTS, durationMonths: dur, initialRawKits: 120, eventsMode: 'fixed', seed: 7777 });
    const cfg = g.scenarioConfig;
    assert.equal(g.totalMonths, dur);
    assert.equal(g.durationMonths, dur);
    let playedMonths = 0;
    while (g.phase !== 'campaign-summary') {
      const m = g.monthIndex;
      assert.ok(m >= 1 && m <= dur, `Месяц ${m} внутри заданной длины 1..${dur}`);
      const p = {
        price: 20, production: 65, purchaseRaw: 55, ads: 20, desiredReserve: 300,
        maintenance: m >= (cfg.tools.maintenanceFromMonth ?? 4) ? 80 : 0,
        training: 0, takeLoan: false, eventOption: defaultEventMap(g),
      };
      const out = executeMonth(g, p, cfg);
      let cur = out.nextGame;
      if (cur.phase === 'recovery') cur = resolveRecoveryWithDomain(cur, cfg);
      g = advanceAfterMonthResult(cur, cfg).nextGame;
      playedMonths += 1;
      assert.ok(checkInvariants(g, cfg).length === 0);
    }
    assert.equal(playedMonths, dur, `Сыграно ровно ${dur} месяцев, ни одного «лишнего» после конца длины`);
    assert.equal(g.monthIndex, dur);
    assert.equal(g.monthReports.length, dur);
    assert.ok(g.campaignSummary);
    assert.equal(g.campaignSummary.byMonth.length, dur);
  }
});

test('Песочница §9.3: исходный запас сырья, базовый спрос и цена материала реально влияют на партию', () => {
  const runOne = (over, planOver = {}) => {
    const s = { ...SANDBOX_DEFAULTS, eventsMode: 'none', ...over };
    const cfg = buildSandboxConfig(s);
    const g = createSandboxGame(s);
    const p = { price: 20, production: 40, purchaseRaw: 40, ads: 0, desiredReserve: 0, maintenance: 0, training: 0, takeLoan: false, eventOption: {}, ...planOver };
    const out = executeMonth(g, p, cfg, { demandRoll: 0 });
    assert.ok(checkInvariants(out.nextGame, cfg).length === 0);
    return { cfg, g, t: out.report.totals, nextGame: out.nextGame };
  };

  // 1) Исходный запас сырья:
  const raw0 = runOne({ initialRawKits: 0, materialPrice: 5 }, { purchaseRaw: 0 });
  const raw120 = runOne({ initialRawKits: 120, materialPrice: 5 }, { purchaseRaw: 0 });
  assert.equal(raw0.t.rawKitsStart, 0);
  assert.equal(raw120.t.rawKitsStart, 120);
  assert.equal(raw0.cfg.economy.initialOwnerCapital, 2400);
  assert.equal(raw120.cfg.economy.initialOwnerCapital, 2400 + 120 * 5);
  assert.equal(raw0.cfg.start.cashBalance, 2400, 'Деньги на счету не уменьшаются за уже купленное сырьё на полке');
  assert.equal(raw0.t.started, 0, 'Без сырья на складе и без закупки произвести 0');

  // 2) Базовый спрос (без карточек и с нулевым шумом — детерминированно равен выбранному ориентиру):
  const d25 = runOne({ baseDemand: 25 }, { production: 0, purchaseRaw: 0 });
  const d120 = runOne({ baseDemand: 120 }, { production: 0, purchaseRaw: 0 });
  assert.equal(d25.t.demandRealized, 25);
  assert.equal(d120.t.demandRealized, 120);
  assert.equal(d25.t.sold, 0, 'Без готовых ламп продаж нет, но спрос посчитан');

  // 3) Цена материала:
  const mp3 = runOne({ materialPrice: 3, initialRawKits: 0 }, { production: 30, purchaseRaw: 50 });
  const mp10 = runOne({ materialPrice: 10, initialRawKits: 0 }, { production: 30, purchaseRaw: 50 });
  assert.equal(mp3.t.buyUnitPriceForNew, 3);
  assert.equal(mp10.t.buyUnitPriceForNew, 10);
  assert.equal(mp3.t.materialBilledToPayablesNow, 50 * 3);
  assert.equal(mp10.t.materialBilledToPayablesNow, 50 * 10);
  assert.equal(mp3.cfg.economy.initialOwnerCapital, 2400);
  assert.equal(mp10.cfg.economy.initialOwnerCapital, 2400);
});

test('Песочница §9.3: задержка оплаты клиентами, аренда, наличие событий, seed и честный повтор настроек', () => {
  // 1) paymentDelayMonths — сдвигает dueMonth новых счетов AR, но не долю мгновенной выручки:
  const pdRes = (delay) => {
    const s = { ...SANDBOX_DEFAULTS, eventsMode: 'none', paymentDelayMonths: delay };
    const cfg = buildSandboxConfig(s);
    const g = createSandboxGame(s);
    const out = executeMonth(g, { price: 20, production: 60, purchaseRaw: 20, ads: 0, desiredReserve: 0, maintenance: 0, training: 0, takeLoan: false, eventOption: {} }, cfg, { demandRoll: 0 });
    return { cfg, ar: out.nextGame.receivables, t: out.report.totals };
  };
  const pd1 = pdRes(1);
  const pd3 = pdRes(3);
  assert.equal(pd1.cfg.paymentTerms.deferMonths, 1);
  assert.equal(pd3.cfg.paymentTerms.deferMonths, 3);
  assert.ok(pd1.ar.length > 0 && pd3.ar.length > 0, 'Созданы счета к получению');
  assert.ok(pd1.ar.every(r => r.dueMonth === 2), 'При задержке 1 мес. счета должны быть оплачены в месяце 2');
  assert.ok(pd3.ar.every(r => r.dueMonth === 4), 'При задержке 3 мес. счета должны быть оплачены в месяце 4');
  assert.equal(pd1.t.revenue, pd3.t.revenue);
  assert.equal(pd1.t.cashInImmediateSales, pd3.t.cashInImmediateSales, 'Доля оплаты при отгрузке от настройки срока отложенных счетов не зависит');

  // 2) rentMonthly — постоянные расходы месяца:
  const rentRes = (rent) => {
    const s = { ...SANDBOX_DEFAULTS, eventsMode: 'none', rentMonthly: rent };
    const cfg = buildSandboxConfig(s);
    const g = createSandboxGame(s);
    return executeMonth(g, { price: 20, production: 0, purchaseRaw: 0, ads: 0, desiredReserve: 0, maintenance: 0, training: 0, takeLoan: false, eventOption: {} }, cfg, { demandRoll: 0 }).report.totals;
  };
  assert.equal(rentRes(150).fixedExpense, 150);
  assert.equal(rentRes(600).fixedExpense, 600);
  assert.equal(rentRes(150).netResult, -150);
  assert.equal(rentRes(600).netResult, -600);

  // 3) eventsMode — fixed (фиксированный цикл не зависит от seed и повторяется через 6 мес.), random (из каталога по seed), none (0 карт):
  const cycleFixedA = buildSandboxEventsByMonth({ ...SANDBOX_DEFAULTS, eventsMode: 'fixed', durationMonths: 12, seed: 111 });
  const cycleFixedB = buildSandboxEventsByMonth({ ...SANDBOX_DEFAULTS, eventsMode: 'fixed', durationMonths: 12, seed: 999 });
  const stdBaseIds = [];
  for (let m = 1; m <= 6; m++) stdBaseIds.push(mEventsStandardFirstId(m));
  for (let m = 1; m <= 12; m++) {
    assert.equal(cycleFixedA[m].length, 1);
    assert.equal(cycleFixedA[m][0].baseCardId, cycleFixedB[m][0].baseCardId, 'Фиксированный порядок песочницы не зависит от seed');
    const expectedBase = stdBaseIds[((m - 1) % 6)];
    assert.equal(cycleFixedA[m][0].baseCardId, expectedBase, `В цикле месяц ${m} повторяет позицию цикла ${((m - 1) % 6) + 1}`);
    assert.notEqual(cycleFixedA[m][0].baseCardId, 'ev-sb-labor-overtime', 'Допсмены нет в обычном фиксированном цикле песочницы');
  }

  const noneByM = buildSandboxEventsByMonth({ ...SANDBOX_DEFAULTS, eventsMode: 'none', durationMonths: 12 });
  for (let m = 1; m <= 12; m++) assert.deepEqual(noneByM[m], [], 'При режиме «без событий» карточек нет');

  const catIds = new Set(barrel.getSandboxEventCatalog().map(e => e.id));
  const seqRandom1 = buildSandboxEventsByMonth({ ...SANDBOX_DEFAULTS, eventsMode: 'random', durationMonths: 12, seed: 321 });
  const seqRandom2 = buildSandboxEventsByMonth({ ...SANDBOX_DEFAULTS, eventsMode: 'random', durationMonths: 12, seed: 321 });
  const seqRandomOther = buildSandboxEventsByMonth({ ...SANDBOX_DEFAULTS, eventsMode: 'random', durationMonths: 12, seed: 987654 });
  for (let m = 1; m <= 12; m++) {
    assert.equal(seqRandom1[m].length, 1);
    assert.ok(catIds.has(seqRandom1[m][0].baseCardId), 'Случайная карта берётся только из открытого каталога песочницы');
    assert.equal(seqRandom1[m][0].baseCardId, seqRandom2[m][0].baseCardId, 'При одном seed порядок random воспроизводим');
    if (m > 1) assert.notEqual(seqRandom1[m][0].baseCardId, seqRandom1[m - 1][0].baseCardId, 'Одинаковая карта не выпадает дважды подряд');
  }
  const basesA = []; for (let m = 1; m <= 12; m++) basesA.push(seqRandom1[m][0].baseCardId);
  const basesB = []; for (let m = 1; m <= 12; m++) basesB.push(seqRandomOther[m][0].baseCardId);
  assert.notDeepEqual(basesA, basesB, 'Разные seed в режиме random дают разную последовательность карт');

  // И фактическая игра песочницы в режиме none действительно не показывает карточек в Новостях:
  const gNone = createSandboxGame({ ...SANDBOX_DEFAULTS, eventsMode: 'none' });
  assert.equal(gNone.noRandomEvents, true);
  assert.equal(gNone.currentMonthEvents.length, 0);

  // 4) seed песочницы меняет случайный отклик спроса (канал фактического спроса), но не делает невозможного:
  const rollForSeed = (sd) => {
    const g = createSandboxGame({ ...SANDBOX_DEFAULTS, eventsMode: 'none', seed: sd, initialRawKits: 150 });
    const t = executeMonth(g, { price: 20, production: 90, purchaseRaw: 0, ads: 0, desiredReserve: 0, maintenance: 0, training: 0, takeLoan: false, eventOption: {} }, g.scenarioConfig).report.totals;
    return t.demandRollUsed;
  };
  const rA = rollForSeed(111);
  const rB = rollForSeed(222);
  assert.equal(typeof rA, 'number');
  assert.notEqual(rA, rB, 'Случайный множитель месяца воспроизводимо зависит от seed');

  // 5) Честный перезапуск песочницы теми же настройками (restartSandboxWithSameSettings):
  let played = createSandboxGame({ ...SANDBOX_DEFAULTS, durationMonths: 9, initialRawKits: 40, rentMonthly: 500, companyLabel: 'Лаборатория' });
  const oneStep = executeMonth(played, { price: 20, production: 30, purchaseRaw: 10, ads: 0, desiredReserve: 0, maintenance: 0, training: 0, takeLoan: false, eventOption: {} }, played.scenarioConfig, { demandRoll: 0 });
  played = advanceAfterMonthResult(oneStep.nextGame, played.scenarioConfig).nextGame;
  assert.equal(played.monthIndex, 2);
  const fresh = restartSandboxWithSameSettings(played);
  assert.equal(fresh.monthIndex, 1);
  assert.equal(fresh.phase, 'overview');
  assert.equal(fresh.totalMonths, 9);
  assert.equal(fresh.rawMaterials, 40);
  assert.equal(fresh.cashBalance, 2400);
  assert.equal(fresh.scenarioConfig.economy.fixedCostMonthly, 500);
  assert.equal(fresh.customWorkshopLabel, 'Лаборатория');
});

function mEventsStandardFirstId(m) {
  const std = barrel.getStandardEventsByMonth();
  return std[m][0].id;
}

test('Песочница: предел оборудования 100 ламп, а допсмена из карт песочницы поднимает фактический выпуск до 120', () => {
  // Штатно проходим месяц 1 песочницы в режиме 'random' с seed = 2, чтобы карта допсмены выпала самой в месяце 2:
  const settings = { ...SANDBOX_DEFAULTS, eventsMode: 'random', seed: 2, initialRawKits: 150 };
  let g = createSandboxGame(settings);
  const cfg = g.scenarioConfig;
  assert.equal(cfg.production.laborCapacity, 120, 'В конфиге песочницы лимит рабочей силы — до 120');

  // До открытия карты допсмены (месяц 1) максимум оборудования — 100, план 120 блокируется валидатором:
  const limM1 = computeMonthLimits(g, { price: 20, production: 120, purchaseRaw: 0, ads: 0 }, cfg);
  assert.equal(limM1.physicalMaxProduction, 100, 'В обычный месяц без допсмены лимит оборудования 100');
  const badM1Plan = { price: 20, production: 120, purchaseRaw: 0, ads: 0, desiredReserve: 0, maintenance: 0, training: 0, takeLoan: false, eventOption: {} };
  assert.equal(validatePlanStructure(g, badM1Plan, { activeEvents: g.currentMonthEvents }, cfg).ok, false);

  const pM1 = { price: 20, production: 40, purchaseRaw: 30, ads: 0, desiredReserve: 0, maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g) };
  const outM1 = executeMonth(g, pM1, cfg);
  let cur = outM1.nextGame;
  if (cur.phase === 'recovery') cur = resolveRecoveryWithDomain(cur, cfg);
  g = advanceAfterMonthResult(cur, cfg).nextGame;

  assert.equal(g.monthIndex, 2);
  const otEv = g.currentMonthEvents.find(ev => (ev.baseCardId || ev.id) === 'ev-sb-labor-overtime');
  assert.ok(otEv, 'В месяце 2 песочницы (random, seed=2) реально открыта карточка дополнительной смены');

  // При отказе от допсмены (обычная смена) физический предел остаётся 100:
  const pNormal = { price: 20, production: 120, purchaseRaw: 0, ads: 0, desiredReserve: 0, maintenance: 0, training: 0, takeLoan: false, eventOption: { [otEv.id]: 'normal-shift-only' } };
  assert.equal(computeMonthLimits(g, pNormal, cfg).physicalMaxProduction, 100);
  assert.equal(validatePlanStructure(g, pNormal, { activeEvents: g.currentMonthEvents }, cfg).ok, false);

  // При выборе допсмены (hire-temp-help, доплата 50 УЕ) потолок вырастает до 120 и реальный выпуск доходит до 120:
  const pOvertime = { ...pNormal, eventOption: { [otEv.id]: 'hire-temp-help' } };
  const limOT = computeMonthLimits(g, pOvertime, cfg);
  assert.equal(limOT.effectiveCapacity, 120);
  assert.equal(limOT.laborCapacity, 120);
  assert.equal(limOT.physicalMaxProduction, 120);
  assert.ok(limOT.maxAllowedProduction >= 120, `Достаточно сырья для 120 ламп (maxAllowed=${limOT.maxAllowedProduction})`);
  assert.equal(validatePlanStructure(g, pOvertime, { activeEvents: g.currentMonthEvents }, cfg).ok, true);

  const exOT = executeMonth(g, pOvertime, cfg);
  assert.equal(exOT.report.totals.started, 120, 'Фактически начато ровно 120 ламп при допсмене');
  assert.equal(exOT.report.totals.laborCapacity, 120);
  assert.ok(checkInvariants(exOT.nextGame, cfg).length === 0);

  // Правила песочницы объясняют этот компромисс 100/120 и доплату:
  assert.ok(g.modeRulesSummary.some(line => line.includes('120') && line.includes('100')));
});

// ════════════════════════════════════════════════════════════════════════════════════════════
// Д. Приложение F.1–F.7 — экранное и проверочное наполнение этапов кампании (связано с §9.2)
// ════════════════════════════════════════════════════════════════════════════════════════════

test('F.1 «Знакомство с мастерской»: 3 ограничения, 3 варианта старта, без ввода настоящего имени', () => {
  const w = modCampaign.buildWelcomeScreen();
  assert.equal(w.title, 'Знакомство с мастерской');
  assert.equal(modCampaign.WELCOME_CONSTRAINTS.length, 3);
  assert.equal(w.constraints.length, 3);
  assert.ok(w.constraints.every(c => typeof c === 'string' && c.length > 60), 'Каждое ограничение сформулировано словами понятно для старта');
  assert.deepEqual(w.constraintsDetail.map(c => c.id), ['equipment-limit', 'must-buy-material', 'not-all-pay-now']);
  assert.ok(w.constraints[0].includes('мощность') || w.constraints[0].includes('предел'), 'Ограничение 1 — предел мощности');
  assert.ok(w.constraints[1].includes('Сырьё') && w.constraints[1].includes('комплект'), 'Ограничение 2 — закупка сырья на каждую лампу');
  assert.ok(w.constraints[2].includes('70') && w.constraints[2].includes('30') && w.constraints[2].includes('месяц'), 'Ограничение 3 — не все клиенты платят сразу (70% сразу, 30% через месяц)');
  assert.deepEqual(w.choices.map(c => c.id), ['short-hint', 'normal', 'explain-rules-first']);
  assert.equal(w.asksRealName, false);
  assert.equal(w.personalNameField, null);
  assert.equal(w.journalSignature, 'Игрок');
  assert.equal(modCampaign.resolveJournalAuthorSignature({}), 'Игрок');
  const autoLabels = [];
  for (let s = 1; s <= 14; s++) {
    const lbl = modCampaign.generateFictionalJournalLabel(s);
    assert.equal(modCampaign.resolveJournalAuthorSignature({ fictionalSeed: s }), lbl, `Для вымышленного названия «${lbl}» подпись возвращает его, а не «Игрок»`);
    autoLabels.push(lbl);
  }
  assert.ok(new Set(autoLabels).size >= 5, 'Автоматические вымышленные названия разнообразны');
  assert.equal(modCampaign.getJournalSignature({ useFictionalWorkshopLabel: 'Иван Иванов' }), 'Игрок', 'ФИО человека не попадает в подпись журнала');
  assert.equal(modCampaign.getJournalSignature({ useFictionalWorkshopLabel: 'ivan@example.com' }), 'Игрок', 'Email не попадает в подпись журнала');
  assert.equal(w.fullRulesAvailableOnDemand, true);
  assert.equal(w.detailedRulesRequiredBeforeStart, false);
  assert.equal(w.promisesGuaranteedSuccess, false);
  assert.equal(w.comperesWithRealMarket || w.comparesWithRealMarket, false);

  const shortHint = modCampaign.applyWelcomeChoice('short-hint');
  assert.equal(shortHint.opensFullRulesFirst, false);
  assert.equal(shortHint.targetAfterChoice, 'overview');

  const explain = modCampaign.applyWelcomeChoice('explain-rules-first');
  assert.equal(explain.opensFullRulesFirst, true);
  assert.equal(explain.showDetailedRulesOnScreen, true);
  assert.ok(explain.rulesExplanation.lines.length >= 10, 'По просьбе игрока подробные правила действительно выдаются');
  assert.ok(explain.rulesExplanation.text.length > 500);
});

test('F.2: проверка выручки показывает дословную строку после любого ответа без штрафов, а итог мес. 1 различает выпуск и продажи', () => {
  const q = modCampaign.getRevenueQuestion();
  assert.ok(Array.isArray(q.options) && q.options.length >= 2);
  assert.equal(q.correctValue, 'sold-value');

  for (const opt of q.options) {
    const ans = modCampaign.answerRevenueQuestion(opt.value);
    assert.equal(ans.explanation, 'Выручка — стоимость фактически проданных ламп до вычета себестоимости и расходов');
    assert.equal(ans.feedbackText, ans.explanation);
    assert.equal(ans.moneyPenalty, 0);
    assert.equal(ans.penaltyToResult, 0);
    assert.ok(ans.example && ans.example.producedGoodLamps === 80 && ans.example.soldLamps === 60 && ans.example.leftOnStockLamps === 20);
    assert.equal(ans.example.revenueUE, 1200);
  }

  const g1 = createCampaignGame('tutorial', { seed: 2026 });
  const t1 = executeMonth(g1, { price: 20, production: 80, purchaseRaw: 40, ads: 0, desiredReserve: 300, maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g1) }, g1.scenarioConfig).report;
  const fb1 = modCampaign.getStageAfterTurnFeedback(1, t1, { game: g1, cfg: g1.scenarioConfig });
  assert.equal(fb1.successCriterionMet, true, 'Критерий этапа 1 — игрок завершил ход — выполнен');
  assert.ok(typeof fb1.revenueFormulaText === 'string' && fb1.revenueFormulaText.includes('Выручка'));
  assert.ok(typeof fb1.stockIsNotMoneyText === 'string');
});

test('§9.2 Этап 2 («Не всё продано»): непроданный товар остаётся на складе со стоимостью, а не считается кассой', () => {
  const g0 = createCampaignGame('tutorial', { seed: 2026 });
  const cfg = g0.scenarioConfig;
  const p1 = { price: 20, production: 80, purchaseRaw: 0, ads: 0, desiredReserve: 300, maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g0) };
  const m1Out = executeMonth(g0, p1, cfg);
  const g1After = advanceAfterMonthResult(m1Out.nextGame, cfg).nextGame;

  // Месяц 2: большая партия выпуска при высокой цене 60 УЕ — ламп выпускается существенно больше, чем покупатели берут по этой цене:
  const p2 = { price: 60, production: 90, purchaseRaw: 90, ads: 0, desiredReserve: 300, maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g1After) };
  const lim2 = computeMonthLimits(g1After, p2, cfg);
  p2.production = Math.min(p2.production, lim2.physicalMaxProduction);
  p2.purchaseRaw = Math.min(p2.purchaseRaw, lim2.freeWarehouseSpace);
  assert.equal(validatePlanStructure(g1After, p2, { activeEvents: g1After.currentMonthEvents }, cfg).ok, true);
  const m2Report = executeMonth(g1After, p2, cfg).report;
  assert.ok(m2Report.totals.fgQtyEnd > 0, `По условию стоимости запаса в тесте ожидается остаток FG > 0, получено ${m2Report.totals.fgQtyEnd}`);

  const rev = modCampaign.buildMonth2StockReview(m2Report);
  assert.equal(rev.stockValueIsCash, false);
  assert.equal(rev.stockLeft, m2Report.totals.fgQtyEnd);
  assert.equal(rev.stockValueUE, m2Report.totals.fgValueEnd);
  assert.ok(rev.stockIsCashText.includes('не является доступными деньгами') || rev.stockIsCashText.includes('НЕ является доступными деньгами') || rev.stockIsCashText.includes('только продав'));
  assert.ok(rev.lostSalesText.includes('НЕ реальный убыток') || rev.lostSalesText.length > 20);

  const options2 = modCampaign.getMonth2AdsComparisonOptions(g1After, { production: 60, price: 20 }, cfg);
  assert.equal(options2.options.length, 3);
});

test('§9.2 Этап 3 («Клиент платит позже»): сравнение базового и сценарного прогноза, календарь и несколько путей без займа', () => {
  let g = createCampaignGame('tutorial', { seed: 2026 });
  const cfg = g.scenarioConfig;
  for (let m = 1; m <= 2; m++) {
    const p = { price: 20, production: 80, purchaseRaw: 40, ads: 0, desiredReserve: 300, maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g) };
    g = advanceAfterMonthResult(executeMonth(g, p, cfg).nextGame, cfg).nextGame;
  }
  assert.equal(g.monthIndex, 3);
  assert.equal(g.currentMonthEvents.length, 1);
  const m3Ev = g.currentMonthEvents[0];
  assert.ok(Array.isArray(m3Ev.options) && m3Ev.options.some(o => o.value === 'defer-up-to-300'));

  const basePlan3 = { price: 20, production: 80, purchaseRaw: 70, ads: 30, desiredReserve: 300 };
  const support = modCampaign.getMonth3DecisionSupport(g, { ...basePlan3, eventOption: { [m3Ev.id]: 'half-now-half-next' } }, cfg);
  assert.ok(support.baseForecast && support.scenarioForecast, 'Два прогноза на одном экране');
  assert.ok(Array.isArray(support.waysToPassMonth) && support.waysToPassMonth.length >= 4, `Минимум 4 способа пройти месяц (насчитано ${support.waysToPassMonth.length})`);
  assert.equal(support.multipleWaysAvailable, true);
  assert.equal(support.loanRequired, false, 'Заём не предписывается и не обязателен');
  assert.ok(support.baseForecast.cashEnd !== support.scenarioForecast.cashEnd || support.baseForecast.arEndSum !== support.scenarioForecast.arEndSum,
    'Отложенная оплата клиентами реально меняет кассу или AR в сценарном прогнозе по сравнению с базовым');
  assertNoBrokenTokens(support.comparisonExplanationText);

  // Предупреждение с суммой и сроком появляется, когда по расчёту плана в месяце 3 есть нехватка:
  const tightSupport = modCampaign.getMonth3DecisionSupport(g, { price: 20, production: 80, purchaseRaw: 90, ads: 40, desiredReserve: 3400 }, cfg);
  assert.ok(Array.isArray(tightSupport.warnings) && tightSupport.warnings.length >= 1);
  assert.ok(tightSupport.warnings.some(w => w.amountUE > 0 && w.dueMonth === 3));

  // Оба варианта карточки пропускаются валидатором и оба честно исполняются ядром:
  for (const optVal of ['defer-up-to-300', 'half-now-half-next']) {
    const p = { ...basePlan3, maintenance: 0, training: 0, takeLoan: false, eventOption: { [m3Ev.id]: optVal } };
    assert.equal(validatePlanStructure(g, p, { activeEvents: g.currentMonthEvents }, cfg).ok, true);
    const ex = executeMonth(g, p, cfg);
    assert.equal(ex.report.input.monthIndex, 3);
  }

  // Прохождение месяца 3 для последующих тестов разбора после хода:
  const m3After = modCampaign.buildMonth3AfterTurnReport(executeMonth(g, { ...basePlan3, maintenance: 0, training: 0, takeLoan: false, eventOption: { [m3Ev.id]: 'defer-up-to-300' } }, cfg).report);
  assert.ok(typeof m3After.differenceBetweenProfitAndCashText === 'string' && m3After.differenceBetweenProfitAndCashText.length > 30);
});

test('§9.2 Этап 4 («Резерв или расширение»): событие видно до хода, 3 компромиссные карточки плана, разбор альтернативной стоимости', () => {
  let g = createCampaignGame('tutorial', { seed: 2026 });
  const cfg = g.scenarioConfig;
  for (let m = 1; m <= 3; m++) {
    const p = { price: 20, production: 80, purchaseRaw: 40, ads: 0, desiredReserve: 300, maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g) };
    g = advanceAfterMonthResult(executeMonth(g, p, cfg).nextGame, cfg).nextGame;
  }
  assert.equal(g.monthIndex, 4);
  assert.equal(g.currentMonthEvents.length, 1);
  assert.ok(g.currentMonthEvents[0].options.some(o => o.value === 'service-day-discount'));

  const res4 = modCampaign.getMonth4PlanCards(g, { price: 20, production: 75, purchaseRaw: 50, ads: 20 }, cfg);
  assert.equal(res4.cards.length, 3, 'Две-три карточки плана — здесь ровно три');
  assert.equal(new Set(res4.cards.map(c => `${c.plan.desiredReserve}|${c.plan.ads}|${c.plan.maintenance}`)).size, 3, 'Карточки отличаются по резерву/рекламе/обслуживанию');
  assert.equal(new Set(res4.cards.map(c => c.styleGoal)).size, 3);
  for (const c of res4.cards) {
    assert.equal(c.validationOk, true, `Карточка ${c.id} проходит проверку плана: ${c.validationErrors.join('; ')}`);
    assert.ok(typeof c.shortfallRiskText === 'string' && c.shortfallRiskText.length > 30);
    assert.equal(typeof c.improvementCost, 'number');
  }

  // Выберем осознанно вариант с обслуживанием и умеренным резервом и сыграем месяц:
  const chosen = { ...res4.cards[1].plan, production: 70, purchaseRaw: Math.min(60, computeMonthLimits(g, res4.cards[1].plan, cfg).freeWarehouseSpace) };
  const ex4 = executeMonth(g, chosen, cfg);
  const rev4 = modCampaign.buildMonth4AfterTurnReview(ex4.report, chosen);
  assert.equal(rev4.isPlayerChoiceCalledMistake, false);
  assert.ok(rev4.alternativeCostOfReserveText.includes('Альтернативная стоимость резерва') || rev4.alternativeCostOfReserveText.length > 50);
  assert.ok(rev4.liquidityValueText.length > 40);
  assert.ok(rev4.advantageOfChoiceText.length > 30 && rev4.missedOpportunityText.length > 30);
});

test('§9.2 Этап 5 и F.6: кредит как обязательство с графиком, сравнение 3 путей, отдельное подтверждение, отличие процентов от тела без штрафа', () => {
  let g = createCampaignGame('tutorial', { seed: 2026 });
  const cfg = g.scenarioConfig;
  for (let m = 1; m <= 4; m++) {
    const p = { price: 20, production: 75, purchaseRaw: 55, ads: 10, desiredReserve: 300, maintenance: m >= 4 ? 80 : 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g) };
    g = advanceAfterMonthResult(executeMonth(g, p, cfg).nextGame, cfg).nextGame;
  }
  assert.equal(g.monthIndex, 5);

  const baseP = { price: 20, production: 75, purchaseRaw: 40, ads: 0, desiredReserve: 300, maintenance: 80, training: 0, takeLoan: false, eventOption: {} };
  const alt = modCampaign.getMonth5CreditAlternatives(g, baseP, cfg);
  assert.equal(alt.loanNotPushed, true);
  assert.equal(alt.requiresSeparateLoanConfirmation, true);
  assert.deepEqual(alt.options.map(o => o.id), ['with-loan', 'cut-production-without-loan', 'use-reserve-without-loan']);
  assert.equal(alt.options[0].loanTakenInThisOption, true);
  assert.equal(alt.options[1].loanTakenInThisOption, false);
  assert.equal(alt.options[2].loanTakenInThisOption, false);

  const sch = modCampaign.buildLoanScheduleTable(5, cfg);
  assert.equal(sch.takenMonth, 5);
  assert.equal(sch.amount, 600);
  assert.equal(sch.rows.length, 3);
  assert.deepEqual(sch.rows.map(r => r.dueMonth), [6, 7, 8]);
  assert.deepEqual(sch.rows.map(r => r.totalPayment), [212, 208, 204]);
  assert.deepEqual(sch.rows.map(r => r.principalPart), [200, 200, 200]);
  assert.deepEqual(sch.rows.map(r => r.interestPart), [12, 8, 4]);
  assert.equal(sch.totalInterest, 24);

  // Диалог перед подтверждением займа:
  const dlg = modCampaign.buildLoanConfirmationDialog(g, { ...baseP, takeLoan: true }, cfg);
  assert.equal(dlg.required, true);
  assert.equal(dlg.separateDialog, true);
  assert.equal(dlg.amount, 600);
  assert.equal(dlg.scheduleRows.length, 3);
  assert.equal(dlg.tone, 'neutral-informative-not-alarming');
  assert.ok(dlg.confirmButtonLabel.length > 5 && dlg.cancelButtonLabel.length > 5);

  const rejectedPlan = modCampaign.applyLoanConfirmationDecision({ ...baseP, takeLoan: true }, false);
  assert.equal(rejectedPlan.takeLoan, false, 'При отмене в диалоге заём не берётся');
  const acceptedPlan = modCampaign.applyLoanConfirmationDecision({ ...baseP, takeLoan: false }, true);
  assert.equal(acceptedPlan.takeLoan, true);

  // Заём не увеличивает прибыль (сравниваем исполнение одного плана на одном game со займом и без):
  const simTake = simulateMonth(g, { ...baseP, takeLoan: true }, cfg);
  const simNoTake = simulateMonth(g, { ...baseP, takeLoan: false }, cfg);
  assert.equal(simTake.totals.cashInLoanReceived, 600);
  assert.equal(simNoTake.totals.cashInLoanReceived, 0);
  assert.equal(simTake.totals.netResult, simNoTake.totals.netResult, 'Поступление денег по займу не меняет чистую прибыль месяца выдачи');

  // Реальный ход со займом в месяце 5 и продолжение до месяца 6 с платежом по графику:
  const m5Out = executeMonth(g, { ...baseP, takeLoan: true }, cfg);
  const revM5 = modCampaign.buildMonth5LoanAfterTurnReview(m5Out.report);
  assert.equal(revM5.loanReceivedUE, 600);
  assert.equal(revM5.principalDebtEndUE >= 600, true);
  assert.ok(revM5.loanIsNotProfitText.length > 30);

  let g6 = advanceAfterMonthResult(m5Out.nextGame, cfg).nextGame;
  const p6 = { price: 20, production: 65, purchaseRaw: 55, ads: 0, desiredReserve: 300, maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g6) };
  const ex6 = executeMonth(g6, p6, g6.scenarioConfig);
  assert.equal(ex6.report.totals.paidLoanPrincipal, 200, 'В месяце 6 оплачено тело 200 УЕ');
  assert.equal(ex6.report.totals.interestExpense, 12, 'В месяце 6 процентный расход — 12 УЕ');
  const revLoan6 = modCampaign.buildMonth5LoanAfterTurnReview(ex6.report);
  assert.equal(revLoan6.paidPrincipalUE, 200);
  assert.equal(revLoan6.interestExpenseUE, 12);
  assert.equal(revLoan6.principalDebtEndUE, 400);

  // Вопрос «Что из перечисленного является стоимостью займа за месяц?» — все неверные варианты без штрафа и с разъяснением обеих частей:
  const lq = modCampaign.getLoanCostQuestion();
  assert.equal(lq.question, 'Что из перечисленного является стоимостью займа за месяц?');
  for (const opt of lq.options) {
    const ans = modCampaign.answerLoanCostQuestion(opt.value);
    assert.equal(ans.penalty, 0);
    assert.equal(ans.moneyPenalty, 0);
    assert.equal(ans.penaltyAppliedToGame, false);
    assert.ok(ans.explanation.includes('проценты') && ans.explanation.includes('основной долг'));
    if (opt.value === 'interest') assert.equal(ans.isCorrect, true);
    else assert.equal(ans.isCorrect, false);
  }
});

test('§9.2 Этап 6 и F.7: два фиксированных события в мес. 6, 5 показателей зависимости с пояснениями и разбор выбора', () => {
  let g = createCampaignGame('tutorial', { seed: 2026 });
  const cfg = g.scenarioConfig;
  for (let m = 1; m <= 5; m++) {
    const p = { price: 20, production: 70, purchaseRaw: 55, ads: 0, desiredReserve: 300, maintenance: m >= 4 ? 80 : 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g) };
    g = advanceAfterMonthResult(executeMonth(g, p, cfg).nextGame, cfg).nextGame;
  }
  assert.equal(g.monthIndex, 6);
  assert.equal(g.currentMonthEvents.length, 2, 'В месяце 6 два фиксированных события одновременно');

  const plan6 = { price: 20, production: 70, purchaseRaw: 30, ads: 20, desiredReserve: 300, maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g) };
  const inds = modCampaign.getStage6DependenceIndicators(g, plan6, cfg);
  assert.equal(inds.length, 5, 'Ровно 5 показателей зависимости перед ходом месяца 6');
  for (const ind of inds) {
    assert.ok(typeof ind.label === 'string' && ind.label.length > 5);
    assert.ok(ind.value !== undefined && ind.value !== null);
    assert.ok(typeof ind.explanation === 'string' && ind.explanation.length > 30, `У метрики «${ind.label}» есть пояснение метода расчёта`);
  }
  const allIndText = inds.map(i => `${i.label} ${i.explanation}`).join(' ');
  for (const key of ['поставщик', 'клиент', 'резерв', 'платеж', 'мощност']) {
    assert.ok(allIndText.toLowerCase().includes(key), `Среди 5 показателей есть «${key}»`);
  }

  const brief = modCampaign.getStage6BeforeTurnBriefing(g, cfg, plan6);
  assert.equal(brief.eventsCount, 2);
  assert.equal(brief.twoEventsShownHere, true);
  assert.equal(brief.indicatorsCount, 5);
  assert.equal(brief.everyMetricHasExplanation, true);
  assert.ok(Array.isArray(brief.reactionOptions) && brief.reactionOptions.length >= 3);

  const run6 = playFullCampaign('tutorial', 2026, (game, m) => {
    if (m <= 5) return { price: 20, production: 75, purchaseRaw: 55, ads: 20, desiredReserve: 350, maintenance: m >= 4 ? 80 : 0 };
    return plan6;
  });
  assert.equal(run6.game.phase, 'campaign-summary');
  const fb6 = modCampaign.getStageAfterTurnFeedback(6, run6.reports[5], { game: run6.game, cfg: run6.cfg });
  assert.ok(fb6.outcomePreview && CAMPAIGN_OUTCOME_NAMES.includes(fb6.outcomePreview.outcome));
});

// ════════════════════════════════════════════════════════════════════════════════════════════
// Е. Бумажная проверка P1 (перекрёстная сверка с docs/paper-sequences.json через реальный executeMonth)
// ════════════════════════════════════════════════════════════════════════════════════════════

test('Бумажный P1: реальный executeMonth месяца 1 в режиме tutorial совпадает с независимой бумажной последовательностью до копейки', () => {
  const paper = JSON.parse(fs.readFileSync(new URL('../docs/paper-sequences.json', import.meta.url), 'utf8'));
  assert.equal(Array.isArray(paper) && paper.length === 3, true, 'В файле три бумажные последовательности');
  const p0 = paper[0];

  const g = createCampaignGame('tutorial', { seed: 2026 });
  const plan = {
    price: 20, production: 80, purchaseRaw: 40, ads: 0,
    maintenance: 0, training: 0, desiredReserve: 300, takeLoan: false, eventOption: {},
  };
  const out = executeMonth(g, plan, g.scenarioConfig, { demandRoll: 0 });
  const t = out.report.totals;

  assert.equal(t.demandExpected, p0.demand.expected);
  assert.equal(t.demandLow, p0.demand.range[0]);
  assert.equal(t.demandHigh, p0.demand.range[1]);
  assert.equal(t.started, p0.started);
  assert.equal(t.defects, p0.defects);
  assert.equal(t.goodProduced, p0.good);
  assert.equal(t.batchCostTotal, Number(p0.batchCost));
  assert.equal(t.sold, p0.sold);
  assert.equal(t.fgQtyEnd, p0.fgEndQty);
  assert.equal(t.fgValueEnd, Number(p0.fgEndVal));
  assert.equal(t.rawInventoryValueEnd, Number(p0.rawEndVal));
  assert.equal(t.adsBudget, Number(p0.adsExp));
  assert.equal(t.revenue, Number(p0.revenue));
  assert.equal(t.cogs, Number(p0.cogs));
  assert.equal(t.grossProfit, Number(p0.gross));
  assert.equal(t.fixedExpense, Number(p0.fixed));
  assert.equal(t.tax, Number(p0.tax));
  assert.equal(t.netResult, Number(p0.net));
  assert.equal(t.cashInImmediateSales, Number(p0.cashInNow));
  assert.equal(t.arEndSum, Number(p0.arEnd));
  assert.equal(t.cashEnd, Number(p0.cashEnd));
  assert.equal(t.cashChange, Number(p0.cashChange));
  assert.equal(t.reserveEnd, Number(p0.reserveEnd));
  assert.equal(t.availableOutsideReserve, Number(p0.availEnd));
  assert.equal(t.rawKitsEnd, p0.rawEndQty);
  assert.equal(t.equipmentConditionEnd, Number(p0.equipEnd));
  assert.equal(t.netPositionEnd, Number(p0.netPosEnd));
  assert.equal(t.netPositionCheckDiff, 0);
  assert.ok(checkInvariants(out.nextGame, g.scenarioConfig).length === 0);
});

// ════════════════════════════════════════════════════════════════════════════════════════════
// Ж. §9.4 «Испытание на устойчивость» — 4 измерения, уважительный тон, вопросы саморазбора по реальным цифрам
// ════════════════════════════════════════════════════════════════════════════════════════════

test('§9.4: разбор испытания строится по 4 критериям на 6 реальных отчётах, без ранжирования людей и штрафов за саморазбор', () => {
  const seed = 6006;
  const cfg = createCampaignModeConfig('challenge', { seed });
  let g = createCampaignGame('challenge', { seed, cfg });
  const reflectionItems = [];
  const chosenAnswers = [];

  for (let m = 1; m <= 6; m++) {
    const evMap = defaultEventMap(g);
    // В части месяцев берём недефолтный вариант ответа на риск, чтобы партия была разнообразнее:
    const ev0 = (g.currentMonthEvents || [])[0];
    if (ev0 && Array.isArray(ev0.options) && m % 2 === 0) {
      const alt = ev0.options.find(o => o.value !== ev0.defaultOption);
      if (alt) evMap[ev0.id] = alt.value;
    }
    const p = {
      price: 21, production: 70, purchaseRaw: 70, ads: 45, desiredReserve: 280,
      maintenance: m >= (cfg.tools.maintenanceFromMonth || 99) ? 80 : 0,
      training: 0, takeLoan: false, eventOption: evMap,
    };
    const lim = computeMonthLimits(g, p, cfg);
    p.production = Math.min(p.production, lim.physicalMaxProduction);
    p.purchaseRaw = Math.min(p.purchaseRaw, lim.freeWarehouseSpace);
    assert.equal(validatePlanStructure(g, p, { activeEvents: g.currentMonthEvents }, cfg).ok, true);

    const out = executeMonth(g, p, cfg);
    let cur = out.nextGame;
    if (cur.phase === 'recovery') cur = resolveRecoveryWithDomain(cur, cfg);
    g = advanceAfterMonthResult(cur, cfg).nextGame;

    const riskTitle = out.report?.input?.activeEventTitles?.[0] || 'условия риска месяца';
    const item = modCampaign.buildChallengeReflectionItem(out.report, String(riskTitle));
    assert.equal(item.monthIndex, m);
    assert.ok(typeof item.question === 'string' && item.question.length > 20);
    assert.equal(item.options.length, 3, 'Три варианта причин в вопросе саморазбора');
    assert.ok(item.options.some(o => o.value === item.correctOptionValue), 'Указанный верный вариант присутствует в списке');

    const good = modCampaign.checkChallengeReflectionAnswer(item, item.correctOptionValue);
    assert.equal(good.isCorrect, true);
    const wrongVal = item.options.find(o => o.value !== item.correctOptionValue).value;
    const bad = modCampaign.checkChallengeReflectionAnswer(item, wrongVal);
    assert.equal(bad.isCorrect, false);
    assert.ok(/штраф/.test(bad.explanationText), 'За неверный ответ в саморазборе прямо сказано, что штрафов нет');
    assertNoBrokenTokens(item.explanationAfterAnswer);

    reflectionItems.push(item);
    // Намеренно выбираем 4 верных и 2 неверных ответа, чтобы проверить подсчёт в измерении объяснения:
    chosenAnswers.push(m <= 4 ? good : bad);
  }

  assert.equal(g.phase, 'campaign-summary');
  assert.equal(g.monthReports.length, 6);
  assert.ok(checkInvariants(g, cfg).length === 0);

  const ev = modCampaign.buildChallengeEvaluation(g, { explanationAnswers: chosenAnswers });
  assert.deepEqual(ev.dimensionIds, ['liquidity', 'obligations', 'quality', 'explanation']);
  assert.equal(ev.dimensions.length, 4);
  assert.deepEqual(ev.dimensions.map(d => d.id), ['liquidity', 'obligations', 'quality', 'explanation']);
  for (const d of ev.dimensions) {
    assert.ok(typeof d.label === 'string' && d.label.length > 3);
    assert.ok(typeof d.text === 'string' && d.text.length > 80, `Развёрнутое содержательное пояснение для критерия ${d.id}`);
  }
  assert.equal(ev.monthsFactLinks.length, 6);
  assert.deepEqual(ev.monthsFactLinks.map(x => x.monthIndex), [1, 2, 3, 4, 5, 6]);
  assert.equal(ev.explanationSkill.answersGiven, 6);
  assert.equal(ev.explanationSkill.correctAnswers, 4);
  assert.equal(ev.explanationSkill.correctSharePercent, 67);

  assert.equal(ev.comparesWithOtherParticipants, false, 'Никакого сравнения с другими участниками');
  assert.equal(ev.ranksByTalent, false);
  assert.equal(ev.usesHumiliation, false);
  assert.equal(ev.signature, 'Игрок');
  assert.ok(ev.transitions.some(t => t.kind === 'sandbox' || t.kind === 'replay'));

  const allTexts = [ev.fullText, ev.gentleGuidanceText, ...ev.dimensions.map(d => d.text), ...ev.monthsFactLinks.map(l => `${l.decisionSummary} ${l.outcomeSummary} ${l.causeChainText}`)].join('\n');
  assertNoBrokenTokens(allTexts);
  const noShameWords = [
    ['по', 'раже', 'ние'].join(''),
    ['проиг', 'рыш'].join(''),
    ['проиг', 'рал'].join(''),
  ];
  assert.equal(noShameWords.some(w => allTexts.toLowerCase().includes(w)), false, 'Никаких обесценивающих формулировок в текстах разбора');

  // И без тестов саморазбора модуль честно объясняет цепочки фактов, не ставя оценки за отсутствие ответов:
  const evNoQuiz = modCampaign.buildChallengeEvaluation(g);
  assert.equal(evNoQuiz.explanationSkill.answersGiven, 0);
  assert.ok(evNoQuiz.explanationSkill.text.includes('не ставит здесь никакой оценки человеку за неответ'));
});

// ════════════════════════════════════════════════════════════════════════════════════════════
// З. §9.5 «Условия завершения» — ровно 4 содержательных исхода, причины из цифр, переходы в повтор и песочницу
// ════════════════════════════════════════════════════════════════════════════════════════════

/** Четыре разных игровых сценария, реально завершающихся в модели соответствующими исходами кампании. */
function collectFourCampaignsForOutcomes() {
  const scenarios = [
    {
      expected: OUTCOME_STEADY,
      run: () => playFullCampaign('tutorial', 2026, (g, m, cfg) => {
        const dem = expectedDemandCenter(g, 20, 45, cfg);
        const prod = Math.max(55, Math.min(84, Math.round(dem - (g.finishedGoods || 0) * 0.7)));
        const buy = Math.max(0, Math.min(90, prod + 25 - (g.rawMaterials || 0)));
        return { price: 20, production: prod, purchaseRaw: buy, ads: 40, desiredReserve: 300, maintenance: m >= 4 && g.equipmentCondition < 80 ? 80 : 0, training: 0, takeLoan: false };
      }, (ev) => {
        const ord = ['half-now-half-next', 'service-day-discount', 'decline-rush', 'urgent-alt-material', 'dealer-pays-80-now'];
        return ord.find(v => ev.options.some(o => o.value === v)) || ev.defaultOption || ev.options[0].value;
      }),
    },
    {
      expected: OUTCOME_GROWTH_RISK,
      run: () => playFullCampaign('tutorial', 2026, () => ({
        price: 16, production: 95, purchaseRaw: 110, ads: 110, desiredReserve: 100, maintenance: 0, training: 0, takeLoan: false,
      }), (ev) => {
        const ord = ['defer-up-to-300', 'skip-and-spend-parts', 'accept-rush-15', 'wait-regular-supplier', 'extend-dealer-200'];
        return ord.find(v => ev.options.some(o => o.value === v)) || ev.defaultOption || ev.options[0].value;
      }),
    },
    {
      expected: OUTCOME_PROFIT_LIQUIDITY_FRAGILE,
      run: () => playFullCampaign('tutorial', 2026, (g, m) => {
        if (m === 1) return { price: 35, production: 95, purchaseRaw: 280, ads: 150, desiredReserve: 2000, maintenance: 0, training: 0, takeLoan: false };
        return { price: 20, production: 80, purchaseRaw: Math.max(0, Math.min(85, 100 - (g.rawMaterials || 0))), ads: 30, desiredReserve: 300, maintenance: (m >= 4 && g.equipmentCondition < 78) ? 80 : 0, training: 0, takeLoan: false };
      }, (ev, m) => {
        const ord = m === 3 ? ['half-now-half-next'] : ['service-day-discount', 'half-now-half-next', 'decline-rush', 'urgent-alt-material', 'dealer-pays-80-now'];
        return ord.find(v => ev.options.some(o => o.value === v)) || ev.defaultOption || ev.options[0].value;
      }),
    },
    {
      expected: OUTCOME_RECOVERY_NEEDED,
      run: () => playFullCampaign('tutorial', 2026, (g, m) => ({
        price: 12, production: 95, purchaseRaw: Math.min(95, computeMonthLimits(g, { purchaseRaw: 95 }, g.scenarioConfig).freeWarehouseSpace),
        ads: 600, desiredReserve: 400, maintenance: 0, training: m >= 5 ? 100 : 0, takeLoan: false,
      }), (ev) => {
        const ord = ['defer-up-to-300', 'skip-and-spend-parts', 'accept-rush-15', 'wait-regular-supplier', 'extend-dealer-200'];
        return ord.find(v => ev.options.some(o => o.value === v)) || ev.defaultOption || ev.options[0].value;
      }),
    },
  ];
  return scenarios.map(s => ({ expected: s.expected, result: s.run() }));
}

let cachedFourCampaigns = null;
function getFourCampaigns() {
  if (!cachedFourCampaigns) cachedFourCampaigns = collectFourCampaignsForOutcomes();
  return cachedFourCampaigns;
}

test('§9.5: ровно 4 содержательных названия исходов, и все 4 реально получаются в четырёх разных сыгранных кампаниях', () => {
  assert.deepEqual(CAMPAIGN_OUTCOME_NAMES, [
    'устойчивая мастерская', 'рост с повышенным риском', 'нужен план восстановления', 'прибыль есть, ликвидность уязвима',
  ]);
  assert.equal(new Set(CAMPAIGN_OUTCOME_NAMES).size, 4);

  const four = getFourCampaigns();
  assert.equal(four.length, 4);
  const producedNames = [];
  for (const item of four) {
    const { game, cfg } = item.result;
    assert.equal(game.phase, 'campaign-summary');
    const out = modCampaign.computeCampaignOutcome(game, cfg);
    producedNames.push(out.outcome);
    assert.equal(out.outcome, item.expected, `Ожидаемый исход «${item.expected}» получен фактически (метрики: ${JSON.stringify({ net: game.campaignSummary.totals.netResult, short: game.campaignSummary.totals.minCash })})`);
    assert.ok(CAMPAIGN_OUTCOME_NAMES.includes(out.outcome));
  }
  assert.equal(new Set(producedNames).size, 4, 'Четыре разные партии дали ровно четыре разных исхода');
});

test('§9.5: каждый из 4 исходов сопровождается конкретными причинами, итоговым профилем и переходами в повтор и песочницу', () => {
  for (const item of getFourCampaigns()) {
    const out = modCampaign.computeCampaignOutcome(item.result.game, item.result.cfg);
    assert.equal(out.isBinaryWinLossOnly, false, 'Кампания не сводится к простому «да/нет»');
    assert.ok(Array.isArray(out.reasons) && out.reasons.length >= 2, 'Несколько конкретных причин');
    assert.equal(out.reasonsCount, out.reasons.length);
    assert.ok(out.hasConcreteReasons !== false);
    for (const r of out.reasons) {
      assert.equal(typeof r, 'string');
      assert.ok(r.length > 40, 'Причина содержательная, а не односложный ярлык');
    }
    assert.ok(out.reasons.some(r => /\d/.test(r)), 'В причинах есть конкретные цифры партии');
    assertNoBrokenTokens(out.reasons.join('\n'), out.outcome);

    assert.equal(typeof out.metricsFacts.positionNow, 'number', 'В причинно-фактических метриках учтённая позиция — число');
    assert.ok(Number.isFinite(out.metricsFacts.positionNow));
    assert.equal(out.positionCheckDiff, 0, 'Сверка финансового положения в итогах сходится (расхождение 0)');

    // Профиль результата с причинами и персональным разбором игровых решений (не одним правильным стилем):
    assert.ok(out.resultProfile && typeof out.resultProfile.name === 'string' && out.resultProfile.name.length > 5);
    assert.ok(Array.isArray(out.resultProfile.reasons) && out.resultProfile.reasons.length >= 2);
    assert.ok(Array.isArray(out.resultProfile.personalDecisionNotes) && out.resultProfile.personalDecisionNotes.length >= 6);
    assert.ok(out.resultProfile.personalDecisionNotes.some(n => n.includes('вы выбрали цену')), 'Разбор ссылается на реальные решения игрока (цену, выпуск, рекламу, резерв)');
    assertNoBrokenTokens(out.resultProfile.allText + '\n' + out.resultProfile.allPersonalReviewText);

    // Переходы к повторному прохождению и в песочницу:
    assert.equal(out.replayAvailable, true);
    assert.equal(out.sandboxTransitionAvailable, true);
    const kinds = out.transitions.map(t => t.kind);
    assert.ok(kinds.includes('replay'), 'Есть переход к повторному прохождению');
    assert.ok(kinds.includes('sandbox'), 'Есть переход в песочницу');
    for (const t of out.transitions) assert.ok(typeof t.label === 'string' && t.label.length > 10);
  }

  const tr = modCampaign.getOutcomeTransitions('standard');
  assert.ok(tr.some(t => t.kind === 'replay') && tr.some(t => t.kind === 'sandbox'));
});

test('F.7: итоговые профили результата включают дословные названия Приложения F и у каждого — свои причины', () => {
  const runs = [
    // Плавные, стабильные продажи и платежи:
    playFullCampaign('tutorial', 2026, (g, m) => ({
      price: 20, production: 72, purchaseRaw: Math.max(0, 72 - g.rawMaterials + 15), ads: 40, desiredReserve: 300,
      maintenance: m >= 4 && g.equipmentCondition < 80 ? 80 : 0, training: 0, takeLoan: false,
    }), (ev) => ['half-now-half-next', 'service-day-discount', 'decline-rush', 'urgent-alt-material', 'dealer-pays-80-now'].find(v => ev.options.some(o => o.value === v)) || ev.defaultOption || ev.options[0].value),

    // Резкий рост выпуска во второй половине кампании после накопления запаса в первой:
    playFullCampaign('tutorial', 2026, (g, m) => m <= 3
      ? { price: 21, production: 46, purchaseRaw: Math.max(0, 50 - g.rawMaterials + 40), ads: 10, desiredReserve: 200, maintenance: 0, training: 0, takeLoan: false }
      : { price: 20, production: 94, purchaseRaw: Math.max(0, 150 - g.rawMaterials), ads: 170, desiredReserve: 150, maintenance: 0, training: 0, takeLoan: false },
    (ev) => ['defer-up-to-300', 'skip-and-spend-parts', 'accept-rush-15', 'wait-regular-supplier', 'extend-dealer-200'].find(v => ev.options.some(o => o.value === v)) || ev.defaultOption || ev.options[0].value),

    // Напряжённая ликвидность в первом месяце при последующем хорошем спросе:
    playFullCampaign('tutorial', 2026, (g, m) => m === 1
      ? { price: 35, production: 95, purchaseRaw: 280, ads: 150, desiredReserve: 2000, maintenance: 0, training: 0, takeLoan: false }
      : { price: 20, production: 80, purchaseRaw: Math.max(0, Math.min(85, 95 - (g.rawMaterials || 0))), ads: 35, desiredReserve: 350, maintenance: (m >= 4 && g.equipmentCondition < 78) ? 80 : 0, training: 0, takeLoan: false },
    (ev) => ['half-now-half-next', 'service-day-discount', 'decline-rush', 'urgent-alt-material', 'dealer-pays-80-now'].find(v => ev.options.some(o => o.value === v)) || ev.defaultOption || ev.options[0].value,
    (curG, cfg) => {
      const ctx = computeRecoveryContext(curG, cfg);
      let cur = curG;
      if (ctx.shortageAfterCashAboveReserve > 0 && cur.reserveBalance > 0) {
        const r = applyRecoveryOption(cur, 'use-reserve', { amount: Math.min(cur.reserveBalance, ctx.shortageAfterCashAboveReserve + 1) }, cfg);
        if (r.ok) cur = r.nextGame;
      }
      return finishRecovery(cur, cfg).nextGame;
    }),
  ];

  const profilesSeen = runs.map(r => modCampaign.computeCampaignOutcome(r.game, r.cfg));
  const names = profilesSeen.map(p => p.profileName);
  assert.ok(names.includes('стабильные платежи, умеренный рост'), `Профиль «стабильные платежи, умеренный рост» получен фактически (names=${JSON.stringify(names)})`);
  assert.ok(names.includes('высокий рост с большей чувствительностью к задержкам'), 'Профиль «высокий рост с большей чувствительностью к задержкам» получен фактически');
  assert.ok(names.includes('низкая ликвидность при хорошем спросе'), 'Профиль «низкая ликвидность при хорошем спросе» получен фактически');
  for (const p of profilesSeen) {
    assert.ok(p.resultProfile && p.resultProfile.profileName === p.profileName);
    assert.ok(p.resultProfile.nonPrescriptiveNote.length > 30, 'В профиле прямо указано, что этот стиль не предписан как единственно правильный');
  }
});

// ════════════════════════════════════════════════════════════════════════════════════════════
// И. §5/§7.7 и F.8 связка «Восстановление» и восстановление после одного неудачного месяца (пункт 9 и F.8)
// ════════════════════════════════════════════════════════════════════════════════════════════

test('F.8 и домен восстановления: режим восстановления не берёт автокредит и не меняет прошлые отчёты; все 4 варианта работают', () => {
  // Получаем реальное состояние месяца 1 с нехваткой кассы сверх резерва и складом готовой продукции ~41 шт.:
  const cfg = createCampaignModeConfig('tutorial', { seed: 2026 });
  const gStart = createCampaignGame('tutorial', { seed: 2026, cfg });
  const badPlan = { price: 35, production: 95, purchaseRaw: 280, ads: 150, desiredReserve: 2000, maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(gStart) };
  const lim1 = computeMonthLimits(gStart, badPlan, cfg);
  badPlan.production = Math.min(badPlan.production, lim1.physicalMaxProduction);
  badPlan.purchaseRaw = Math.min(badPlan.purchaseRaw, lim1.freeWarehouseSpace);

  const exBad = executeMonth(gStart, badPlan, cfg);
  const rG = exBad.nextGame;
  assert.equal(rG.phase, 'recovery', 'При нехватке средств сверх защищённого резерва открывается режим восстановления');
  assert.ok(exBad.report.totals.cashShortfall > 0);
  assert.ok(rG.finishedGoods >= 25, 'На складе есть готовая продукция для проверки срочной продажи');
  assert.equal(rG.debtAccounts.length, 0, 'Никакого автоматического займа не выдано!');

  // Вне режима восстановления опции не применяются и возвращают неизменную копию:
  const outside = applyRecoveryOption(clone(gStart), 'use-reserve', { amount: 100 }, cfg);
  assert.equal(outside.ok, false);
  assert.deepEqual(outside.nextGame, gStart);

  const opts = listRecoveryOptions(rG, cfg);
  assert.equal(opts.length, 4, 'Всего 4 варианта восстановления');
  assert.ok(opts.every(o => o.available), 'На данном состоянии все 4 варианта доступны');

  // 1) use-reserve — снимает метку резерва, деньги на счету не создаются из воздуха, а уходят на оплату счетов:
  const ctx0 = computeRecoveryContext(rG, cfg);
  const ur = applyRecoveryOption(clone(rG), 'use-reserve', { amount: Math.min(rG.reserveBalance, ctx0.shortageAfterCashAboveReserve + 1) }, cfg);
  assert.equal(ur.ok, true);
  assert.ok(ur.nextGame.reserveBalance < rG.reserveBalance, 'Метка резерва уменьшилась');
  assert.equal(ur.nextGame.phase, 'recovery', 'Остаётся в recovery до явного finishRecovery (можно шагать несколько раз)');
  assert.equal(computeRecoveryContext(ur.nextGame, cfg).dueNowTotal, 0, 'Наступившие обязательства закрыты');
  assert.equal(sumReceivables(ur.nextGame.receivables), sumReceivables(rG.receivables));

  // 2) sell-stock-urgent — продаёт выбранное число готовых ламп с 100% оплатой сразу без новых AR:
  const qty = 25;
  const arBefore = sumReceivables(rG.receivables);
  const ss = applyRecoveryOption(clone(rG), 'sell-stock-urgent', { qty }, cfg);
  assert.equal(ss.ok, true);
  assert.equal(ss.nextGame.finishedGoods, rG.finishedGoods - qty, 'Со склада списано ровно проданное количество');
  assert.equal(sumReceivables(ss.nextGame.receivables), arBefore, 'Срочная продажа не создаёт новых отсрочек клиентов');

  // 3) defer-payables-1m — переносит бизнес-счета на следующий месяц (не списывает и не берёт заём):
  const apBefore = sumPayables(rG.payables);
  const dp = applyRecoveryOption(clone(rG), 'defer-payables-1m', {}, cfg);
  assert.equal(dp.ok, true);
  assert.ok(dp.nextGame.debtAccounts.length === 0, 'Отсрочка счетов поставщиков — не банковский заём');
  assert.ok(sumPayables(dp.nextGame.payables) >= apBefore, 'Долги не списаны — сумма обязательств не уменьшилась молча');

  // 4) continue-with-obligations — оставляет долги открытыми с однократной репутационной ценой и явно позволяет идти дальше:
  const repBefore = rG.reputation;
  const co = applyRecoveryOption(clone(rG), 'continue-with-obligations', {}, cfg);
  assert.equal(co.ok, true);
  assert.equal(co.nextGame.reputation, repBefore - 3);

  // Отчёт месяца остаётся неизменным во всех шагах, выход из recovery штатный:
  for (const branch of [ur.nextGame, ss.nextGame, dp.nextGame, co.nextGame]) {
    assert.deepEqual(branch.monthReports, rG.monthReports, 'Отчёты месяцев не переписываются шагами восстановления');
    assert.ok(checkInvariants(branch, cfg).length === 0);
    const fin = finishRecovery(branch, cfg).nextGame;
    assert.equal(fin.phase, 'result');
    const adv = advanceAfterMonthResult(fin, cfg).nextGame;
    assert.equal(adv.monthIndex, 2);
    assert.ok(checkInvariants(adv, cfg).length === 0);
    if (branch === co.nextGame) {
      assert.equal(adv.reputation, branch.reputation, 'После осознанного шага «продолжить с обязательствами» нет повторного штрафа за тот же месяц');
    }
  }
});

test('F.8: восстановление после одного неудачного месяца — партия доходит до конца прибыльно, без займов и новых нехваток', () => {
  const run = playFullCampaign('tutorial', 2026, (g, m) => {
    if (m === 1) {
      return { price: 35, production: 95, purchaseRaw: 280, ads: 150, desiredReserve: 2000, maintenance: 0, training: 0, takeLoan: false };
    }
    // Месяцы 2–6 играем разумно и спокойно:
    const prod = Math.max(55, Math.min(85, Math.round(80 - (g.finishedGoods || 0) * 0.8)));
    const buy = Math.max(0, Math.min(95, prod - (g.rawMaterials || 0) + 20));
    return {
      price: 20, production: prod, purchaseRaw: buy, ads: 30, desiredReserve: 300,
      maintenance: (m >= 4 && g.equipmentCondition < 78) ? 80 : 0, training: 0, takeLoan: false,
    };
  }, (ev, m) => {
    if (m === 1) return ev.defaultOption || ev.options[0].value;
    const ord = ['half-now-half-next', 'service-day-discount', 'decline-rush', 'urgent-alt-material', 'dealer-pays-80-now'];
    return ord.find(v => ev.options.some(o => o.value === v)) || ev.defaultOption || ev.options[0].value;
  }, (curG, cfg) => {
    // В неудачном первом месяце реально снимаем часть резерва через вариант восстановления и закрываем счета:
    const ctx = computeRecoveryContext(curG, cfg);
    if (ctx.shortageAfterCashAboveReserve > 0 && curG.reserveBalance > 0) {
      const r = applyRecoveryOption(curG, 'use-reserve', { amount: Math.min(curG.reserveBalance, ctx.shortageAfterCashAboveReserve + 1) }, cfg);
      if (r.ok) curG = r.nextGame;
    }
    if (computeRecoveryContext(curG, cfg).dueNowTotal > 0.005) curG = resolveRecoveryWithDomain(curG, cfg);
    return finishRecovery(curG, cfg).nextGame;
  });

  assert.equal(run.recoveryVisits, 1, 'Режим восстановления открывался ровно один раз (в месяце 1)');
  assert.equal(run.recoveryVisits, 1);
  const monthsWithShortfall = run.reports.filter(r => r.totals.cashShortfall > 0.005 || r.totals.hasCashShortfall).map(r => r.input.monthIndex);
  assert.deepEqual(monthsWithShortfall, [1], 'Неудачный месяц ровно один — первый');
  const months26 = run.reports.slice(1);
  assert.ok(months26.every(r => r.totals.cashShortfall === 0 && !r.totals.hasCashShortfall), 'Месяцы 2–6 проходят без нехватки денег');
  assert.ok(months26.reduce((s, r) => s + r.totals.netResult, 0) > 0, 'Мастерская после восстановления снова зарабатывает прибыль');
  assert.equal(run.game.debtAccounts.length, 0);
  assert.ok(run.reports.every(r => r.totals.cashInLoanReceived === 0), 'Ни один заём за партию не брался и автоматически не выдавался');
  assert.equal(run.invariantViolations, 0);
  const out = modCampaign.computeCampaignOutcome(run.game, run.cfg);
  assert.notEqual(out.outcome, OUTCOME_RECOVERY_NEEDED, 'Итог кампании НЕ говорит, что нужен срочный план восстановления');
});

// ════════════════════════════════════════════════════════════════════════════════════════════
// К. F.8 «Общие правила балансировки кампании» — три стратегии, нет хрупкости одной точки, крайние параметры
// ════════════════════════════════════════════════════════════════════════════════════════════

/** Три понятные игроку стратегии F.8: отличаются ≥3 параметрами плана, каждая ведёт мастерскую по своей логике. */
const F8_STRATEGIES = {
  cautious: {
    key: 'cautious',
    label: 'Осторожная',
    shortDescription: 'Цена около базовой (20 УЕ), спокойные партии под спрос без запаса лишнего товара на полке (примерно 50–68 ламп в месяц, чтобы уже лежащие на складе лампы успевали продаваться), небольшие закупки сырья под партию с мини-запасом около 25 комплектов, скромная реклама 25 УЕ в месяц, высокая подушка — желаемый резерв 450 УЕ и плановое обслуживание станков, когда состояние ниже 85 баллов.',
    makePlan(g, m, cfg) {
      const dem = expectedDemandCenter(g, 20, 25, cfg);
      const prod = Math.max(48, Math.min(70, Math.round(dem - (g.finishedGoods || 0) * 0.85)));
      const buy = Math.max(0, Math.min(85, prod + 25 - (g.rawMaterials || 0)));
      return { price: 20, production: prod, purchaseRaw: buy, ads: 25, desiredReserve: 450, maintenance: (m >= 4 && g.equipmentCondition < 85) ? 80 : 0, training: 0, takeLoan: false };
    },
    pickOption(ev) {
      const ord = ['half-now-half-next', 'service-day-discount', 'decline-rush', 'urgent-alt-material', 'dealer-pays-80-now'];
      return ord.find(v => ev.options.some(o => o.value === v)) || ev.defaultOption || ev.options[0].value;
    },
  },
  moderate: {
    key: 'moderate',
    label: 'Умеренная',
    shortDescription: 'Базовая цена 20 УЕ, выпуск около ожидаемого спроса с небольшим запасом (ориентир около 60–90 ламп с учётом готовых остатков на складе), закупка сырья под партию с рабочим запасом около 30 комплектов, реклама 55 УЕ в месяц, стандартный резерв 300 УЕ, обслуживание оборудования по износу (и в начале доступного периода) и один курс обучения работников после его открытия.',
    makePlan(g, m, cfg) {
      const dem = expectedDemandCenter(g, 20, 55, cfg);
      const prod = Math.max(60, Math.min(92, Math.round(dem + 5 - (g.finishedGoods || 0) * 0.6)));
      const buy = Math.max(0, Math.min(115, prod + 30 - (g.rawMaterials || 0)));
      return { price: 20, production: prod, purchaseRaw: buy, ads: 55, desiredReserve: 300, maintenance: (m >= 4 && (g.equipmentCondition < 78 || m === 4)) ? 80 : 0, training: (m >= 5 && (g.trainingLevel || 0) < 1) ? 100 : 0, takeLoan: false };
    },
    pickOption(ev, m, g, p) {
      if (ev.options.some(o => o.value === 'accept-rush-15')) return ((g.finishedGoods || 0) + (p.production || 0)) >= 85 ? 'accept-rush-15' : 'decline-rush';
      const ord = ['half-now-half-next', 'service-day-discount', 'urgent-alt-material', 'dealer-pays-80-now'];
      return ord.find(v => ev.options.some(o => o.value === v)) || ev.defaultOption || ev.options[0].value;
    },
  },
  risky: {
    key: 'risky',
    label: 'Более рискованная',
    shortDescription: 'Низкая цена 16 УЕ для максимального привлечения покупателей, крупная партия 95 ламп почти под потолок цеха, заметная реклама 110 УЕ каждый месяц, крупные закупки сырья на поток (около 135 комплектов с поправкой на остаток на полке), маленький желаемый резерв 100 УЕ и отказ от планового обслуживания (сервис экономится) — цена вопроса в том, что высокая загрузка и износ сильно повышают брак, а низкая цена и реклама съедают маржу.',
    makePlan(g) {
      const buy = Math.max(0, Math.min(140, Math.round(135 - (g.rawMaterials || 0))));
      return { price: 16, production: 96, purchaseRaw: buy, ads: 110, desiredReserve: 100, maintenance: 0, training: 0, takeLoan: false };
    },
    pickOption(ev) {
      const ord = ['defer-up-to-300', 'skip-and-spend-parts', 'accept-rush-15', 'wait-regular-supplier', 'extend-dealer-200'];
      return ord.find(v => ev.options.some(o => o.value === v)) || ev.defaultOption || ev.options[0].value;
    },
  },
};

function summarizePlanVector(run) {
  const ps = run.planSnapshots;
  const sum = (f) => ps.reduce((s, p) => s + f(p), 0);
  const unmetSum = run.reports.reduce((s, r) => s + (r.totals.unmetDemand || 0), 0);
  const soldSum = run.reports.reduce((s, r) => s + (r.totals.sold || 0), 0);
  return {
    sumPrice: sum(p => p.price),
    sumProd: sum(p => p.production),
    sumBuy: sum(p => p.purchaseRaw),
    sumAds: sum(p => p.ads),
    sumReserve: sum(p => p.desiredReserve),
    maintMonths: ps.filter(p => p.maintenance > 0).length,
    trainMonths: ps.filter(p => p.training > 0).length,
    // Результаты для сравнения по разным целям:
    netPosition: run.game.campaignSummary.totals.positionNow.netPosition,
    netResult: run.game.campaignSummary.totals.netResult,
    defects: run.reports.reduce((s, r) => s + (r.totals.defects || 0), 0),
    avgDefectPct: run.game.campaignSummary.totals.avgDefectPercent,
    soldUnits: soldSum,
    unmetShare: unmetSum / Math.max(1, unmetSum + soldSum),
    minCash: run.game.campaignSummary.totals.minCash,
  };
}

function diffVectorCount(v1, v2) {
  return ['sumPrice', 'sumProd', 'sumBuy', 'sumAds', 'sumReserve', 'maintMonths', 'trainMonths'].filter(k => v1[k] !== v2[k]).length;
}

let cachedF8Matrix = null;
function getF8Matrix() {
  if (!cachedF8Matrix) {
    cachedF8Matrix = [];
    const envs = [['tutorial', 2026], ['standard', 3030], ['challenge', 3030], ['challenge', 6006]];
    for (const [modeKey, seed] of envs) {
      for (const key of Object.keys(F8_STRATEGIES)) {
        const s = F8_STRATEGIES[key];
        const run = playFullCampaign(modeKey, seed, (g, m, cfg) => s.makePlan(g, m, cfg), (ev, m, g, p) => s.pickOption(ev, m, g, p));
        cachedF8Matrix.push({ modeKey, seed, key, label: s.label, run, metrics: summarizePlanVector(run) });
      }
    }
  }
  return cachedF8Matrix;
}

test('F.8: три стратегии понятны игроку и различаются не менее чем тремя параметрами плана (попарно)', () => {
  for (const s of Object.values(F8_STRATEGIES)) {
    assert.ok(s.shortDescription.length > 120, `Описание стратегии «${s.label}» объясняет все её приёмы`);
  }
  const matrix = getF8Matrix();
  // Для каждого окружения (режим × seed) сравним попарно векторы фактически отправленных в ядро планов:
  const groups = new Map();
  for (const cell of matrix) {
    const gk = `${cell.modeKey}:${cell.seed}`;
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push(cell);
  }
  for (const [gk, cells] of groups) {
    assert.equal(cells.length, 3);
    for (let i = 0; i < 3; i++) {
      for (let j = i + 1; j < 3; j++) {
        const d = diffVectorCount(cells[i].metrics, cells[j].metrics);
        assert.ok(d >= 3, `В среде ${gk} стратегии ${cells[i].label} и ${cells[j].label} различаются по ${d} параметрам (нужно >= 3)`);
      }
    }
  }
});

test('F.8: все три стратегии проходят полные кампании в трёх режимах — деньги на платежи есть и автозайма нет', () => {
  const matrix = getF8Matrix();
  assert.equal(matrix.length, 12, 'Три стратегии в 4 проверочных окружениях (Обучение, Стандарт и два испытания)');

  for (const cell of matrix) {
    const { run, label } = cell;
    const tag = `${label} (${cell.modeKey}, seed ${cell.seed})`;
    assert.equal(run.game.phase, 'campaign-summary', `${tag}: партия завершена полностью`);
    assert.equal(run.invariantViolations, 0, `${tag}: нарушений инвариантов нет`);
    assert.equal(run.recoveryVisits, 0, `${tag}: ни разу не потребовался режим восстановления`);
    assert.ok(run.reports.every(r => r.totals.cashShortfall === 0 && !r.totals.hasCashShortfall), `${tag}: денег хватает на все наступившие обязательства во всех месяцах`);
    assert.ok(run.reports.every(r => r.totals.cashInLoanReceived === 0), `${tag}: займы не поступали в кассу`);
    assert.ok(run.planSnapshots.every(p => p.takeLoan === false), `${tag}: в планах займ не запрашивался`);
    assert.equal(run.game.debtAccounts.length, 0, `${tag}: долга по займам на конец нет`);
    assert.equal(run.game.campaignSummary.totals.principalDebtEnd, 0);
    assert.equal(run.game.campaignSummary.totals.positionCheckDiff, 0, `${tag}: финансовое положение в сводке сходится`);
    for (let m = 0; m < run.reports.length; m++) {
      const t = run.reports[m].totals;
      assert.ok(t.started <= run.limitsByMonth[m].maxAllowedProduction, `${tag}, мес.${m + 1}: started <= maxAllowedProduction`);
      assert.ok(t.started <= run.limitsByMonth[m].laborCapacity, `${tag}, мес.${m + 1}: started <= laborCapacity`);
    }
  }
});

test('F.8: нет единственной универсально выигрышной стратегии — разные игровые цели выбирают разные стили', () => {
  for (const [modeKey, seed] of [['tutorial', 2026], ['standard', 3030], ['challenge', 3030], ['challenge', 6006]]) {
    const three = getF8Matrix().filter(c => c.modeKey === modeKey && c.seed === seed);
    assert.equal(three.length, 3);

    const bestBy = (fn, maximize) => {
      const sorted = [...three].sort((a, b) => maximize ? (fn(b.metrics) - fn(a.metrics)) : (fn(a.metrics) - fn(b.metrics)));
      // Проверяем строго первое место (нет ничьей за первенство по каждому целевому критерию):
      assert.notEqual(fn(sorted[0].metrics), fn(sorted[1].metrics), `Строго один лидер в среде ${modeKey}:${seed}`);
      return sorted[0].key;
    };

    const bestNetPos = bestBy(m => m.netPosition, true); // Цель владельца — рост учтённой позиции и прибыли
    const bestLowDefect = bestBy(m => m.defects, false); // Цель мастера производства — минимум брака
    const bestUnitsSold = bestBy(m => m.soldUnits, true); // Цель охвата рынка — максимум проданных штук
    const bestFulfillment = bestBy(m => m.unmetShare, false); // Цель лояльности клиентов — минимум неудовлетворённого спроса

    assert.equal(bestNetPos, 'moderate', `${modeKey}:${seed} — умеренная стратегия даёт лучший итоговый капитал`);
    assert.equal(bestLowDefect, 'cautious', `${modeKey}:${seed} — осторожная стратегия даёт минимальный брак`);
    assert.equal(bestUnitsSold, 'risky', `${modeKey}:${seed} — более рискованная стратегия продаёт больше всего штук`);
    assert.equal(bestFulfillment, 'moderate', `${modeKey}:${seed} — умеренная стратегия лучше всего закрывает фактический спрос`);

    // Объединение лидеров по четырём содержательным целям — все три стиля, никто не побеждает «всегда по всем целям»:
    const leadersSet = new Set([bestNetPos, bestLowDefect, bestUnitsSold, bestFulfillment]);
    assert.equal(leadersSet.size, 3, 'Все три стратегии лучшие хотя бы при одной игровой цели — универсального правильного стиля нет');

    // Ни одна стратегия не лучшая одновременно по деньгам в конце и по минимуму брака:
    for (const c of three) {
      const bestAtBoth = (c.key === bestNetPos && c.key === bestLowDefect);
      assert.equal(bestAtBoth, false, 'Стиль «деньги и качество одновременно максимальны без цены» отсутствует');
    }
  }
});

test('F.8: баланс не подогнан под одно точное число — соседние цены (18–22 УЕ) и выпуск (±10%) стабильны на разных seeds', () => {
  const variants = [
    { price: 18, volumeMul: 1.1 },
    { price: 20, volumeMul: 1.0 },
    { price: 22, volumeMul: 0.9 },
  ];
  const envs = [['tutorial', 2026], ['tutorial', 101], ['tutorial', 202]];
  for (const [modeKey, seed] of envs) {
    for (const v of variants) {
      const run = playFullCampaign(modeKey, seed, (g, m, cfg) => {
        const ads = 55;
        const dem = expectedDemandCenter(g, v.price, ads, cfg);
        const prod = Math.max(50, Math.min(95, Math.round(dem * v.volumeMul + 5 - (g.finishedGoods || 0) * 0.6)));
        const buy = Math.max(0, Math.min(120, prod + 30 - (g.rawMaterials || 0)));
        return {
          price: v.price, production: prod, purchaseRaw: buy, ads, desiredReserve: 300,
          maintenance: (m >= 4 && (g.equipmentCondition < 78 || m === 4)) ? 80 : 0,
          training: (m >= 5 && (g.trainingLevel || 0) < 1) ? 100 : 0, takeLoan: false,
        };
      }, (ev, m, g, p) => {
        if (ev.options.some(o => o.value === 'accept-rush-15')) return ((g.finishedGoods || 0) + p.production) >= 85 ? 'accept-rush-15' : 'decline-rush';
        const ord = ['half-now-half-next', 'service-day-discount', 'urgent-alt-material', 'dealer-pays-80-now'];
        return ord.find(x => ev.options.some(o => o.value === x)) || ev.defaultOption || ev.options[0].value;
      });
      assert.equal(run.recoveryVisits, 0, `При цене ${v.price} и выпуске ×${v.volumeMul} на seed ${seed} восстановление не требуется`);
      assert.ok(run.reports.every(r => r.totals.cashShortfall === 0), 'Нехватки наличных нет');
      assert.equal(run.invariantViolations, 0);
      assert.ok(run.game.campaignSummary.totals.netResult > 0, `Соседняя цена ${v.price} приносит прибыль (${run.game.campaignSummary.totals.netResult} УЕ)`);
    }
  }
});

test('F.8: крайние допустимые значения цены, рекламы, объёма и желаемого резерва не роняют ядро и сохраняют лимиты', () => {
  // Сначала проверим сами границы плана на стартовом месяце валидатором:
  const g0 = createCampaignGame('tutorial', { seed: 2026 });
  const cfg = g0.scenarioConfig;
  const maxPrice = cfg.limits.maxPrice; // 200
  const maxAds = cfg.limits.maxAdsBudget; // 5000
  const maxRes = cfg.limits.maxDesiredReserve; // 10000
  const baseOK = { price: 20, production: 50, purchaseRaw: 0, ads: 0, desiredReserve: 300, maintenance: 0, training: 0, takeLoan: false, eventOption: {} };

  assert.equal(validatePlanStructure(g0, { ...baseOK, price: 1 }, { activeEvents: g0.currentMonthEvents }, cfg).ok, true);
  assert.equal(validatePlanStructure(g0, { ...baseOK, price: maxPrice }, { activeEvents: g0.currentMonthEvents }, cfg).ok, true);
  assert.equal(validatePlanStructure(g0, { ...baseOK, ads: maxAds }, { activeEvents: g0.currentMonthEvents }, cfg).ok, true);
  assert.equal(validatePlanStructure(g0, { ...baseOK, desiredReserve: maxRes }, { activeEvents: g0.currentMonthEvents }, cfg).ok, true);

  const badCases = [
    [{ price: 0 }, 'price-zero'],
    [{ price: maxPrice + 1 }, 'price-max'],
    [{ ads: maxAds + 1 }, 'ads-max'],
  ];
  for (const [over, code] of badCases) {
    const v = validatePlanStructure(g0, { ...baseOK, ...over }, { activeEvents: g0.currentMonthEvents }, cfg);
    assert.equal(v.ok, false, `${code}: план должен блокироваться`);
    assert.ok(v.errors.some(e => e.code === code));
  }
  const lim = computeMonthLimits(g0, baseOK, cfg);
  assert.equal(validatePlanStructure(g0, { ...baseOK, production: lim.physicalMaxProduction }, { activeEvents: g0.currentMonthEvents }, cfg).ok, true);
  const overProd = validatePlanStructure(g0, { ...baseOK, production: lim.physicalMaxProduction + 1 }, { activeEvents: g0.currentMonthEvents }, cfg);
  assert.equal(overProd.ok, false, 'Выпуск выше физической мощности блокируется');
  assert.ok(overProd.errors.some(e => e.code === 'production-over-capacity' && e.blocksProgress === true));
  const buyTooMuch = validatePlanStructure(g0, { ...baseOK, purchaseRaw: lim.freeWarehouseSpace + 50 }, { activeEvents: g0.currentMonthEvents }, cfg);
  assert.equal(buyTooMuch.ok, false);
  assert.ok(buyTooMuch.errors.some(e => e.code === 'buy-over-warehouse'), 'Превышение места на складе сырья блокируется');

  // Теперь полные 6-месячные прогоны на всех комбинациях крайних значений через настоящий executeMonth:
  const extremes = [
    { name: 'цена 1 (минимум), максимальный допустимый объём, реклама 0, резерв 0', price: 1, prodMode: 'physMax', ads: 0, reserve: 0 },
    { name: 'цена 200 (максимум), максимальный допустимый объём, реклама 0, резерв 0', price: maxPrice, prodMode: 'physMax', ads: 0, reserve: 0 },
    { name: 'цена 20, выпуск 0, максимум рекламы (5000), резерв 0', price: 20, prodMode: 0, ads: maxAds, reserve: 0 },
    { name: 'цена 20, максимальный объём, максимум рекламы (5000) и максимальный резерв (10000)', price: 20, prodMode: 'physMax', ads: maxAds, reserve: maxRes },
    { name: 'цена 1, выпуск 0, максимум рекламы и максимальный резерв', price: 1, prodMode: 0, ads: maxAds, reserve: maxRes },
  ];

  for (const ex of extremes) {
    let g = createCampaignGame('tutorial', { seed: 2026 });
    const gcfg = g.scenarioConfig;
    for (let step = 0; step < 6 && g.phase !== 'campaign-summary'; step++) {
      const m = g.monthIndex;
      const limM = computeMonthLimits(g, { price: ex.price, production: 100, purchaseRaw: 0, ads: ex.ads }, gcfg);
      const prod = ex.prodMode === 'physMax' ? limM.physicalMaxProduction : 0;
      const p = {
        price: ex.price, production: prod, purchaseRaw: 0, ads: ex.ads, desiredReserve: ex.reserve,
        maintenance: 0, training: 0, takeLoan: false, eventOption: defaultEventMap(g),
      };
      const limBefore = computeMonthLimits(g, p, gcfg);
      assert.equal(validatePlanStructure(g, p, { activeEvents: g.currentMonthEvents }, gcfg).ok, true, `Крайний валидный план «${ex.name}» проходит валидатор`);

      const out = executeMonth(g, p, gcfg);
      const t = out.report.totals;
      assert.ok(Number.isFinite(t.netResult) && Number.isFinite(t.cashEnd) && Number.isFinite(t.fgQtyEnd));
      assert.ok(t.started <= p.production && t.started <= limBefore.maxAllowedProduction && t.started <= limBefore.physicalMaxProduction,
        `${ex.name}: started=${t.started} в пределах лимита ${limBefore.maxAllowedProduction}`);
      assert.ok(t.adsMultiplier <= 1 + (gcfg.demand?.maxAdBoost ?? 0.25) + 1e-9, `Реклама ограничена потолком множителя (adsMultiplier=${t.adsMultiplier})`);

      let cur = out.nextGame;
      if (cur.phase === 'recovery') cur = finishRecovery(cur, gcfg).nextGame; // автокредит не выдаётся — либо recovery-варианты, либо штатный выход с долгами
      assert.equal(checkInvariants(cur, gcfg).length, 0);
      g = advanceAfterMonthResult(cur, gcfg).nextGame;
      assert.equal(checkInvariants(g, gcfg).length, 0);
      assert.ok(['overview', 'campaign-summary'].includes(g.phase), 'Месяц закрыт без зависания');
      void m;
    }
    assert.equal(g.phase, 'campaign-summary', `Крайний прогон «${ex.name}» дошёл до корректного завершения`);
  }
});

test('F.8: сценарные тексты сценариев и тестовых результатов без стоп-маркеров и мусора в модуле сценариев', () => {
  // Проверяем содержательную чистоту выдачи сценарного слоя в ключевых ответах:
  const sources = [
    JSON.stringify(modCampaign.getCampaignProgressionOverview(createCampaignModeConfig('tutorial')).stages),
    JSON.stringify(modSandbox.SANDBOX_FIELD_SPECS),
    JSON.stringify(TUTORIAL_STEPS),
    JSON.stringify(CAMPAIGN_OUTCOME_NAMES),
  ];
  for (const s of sources) assertNoBrokenTokens(s);
});
