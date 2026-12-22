// @ts-check
/**
 * Главный контроллер приложения «Финансовая фабрика: от идеи до устойчивого бизнеса».
 * Отвечает за маршруты 14 канонических состояний session.screen (12.10, 00-preflight),
 * отдельный черновик намерений, единое доменное game, локальный сейв v2 с fallback в память (S.4),
 * живой ввод 5 полей без пересоздания input и сброса каретки, модалки с focus-trap/Esc/возвратом фокуса,
 * ровно один executeMonth с защитой от даблклика/повторного перехода и сохранением только целостного результата.
 */

import { esc, cleanMd, fmtNum, fmtUE, money } from '../components/format.js';
import { icon, brandMark } from '../components/icons.js';
import { formatPointReadout } from '../components/charts.js';
import { parseNumberInput } from '../domain/validatePlan.js';
import { executeMonth, advanceAfterMonthResult, simulateMonth } from '../domain/resolveMonth.js';
import { computeFinancialPosition } from '../domain/finance.js';
import { previewRecoveryOption, applyRecoveryOption, finishRecovery, listRecoveryOptions, computeRecoveryContext } from '../domain/recovery.js';
import { createCampaignGame, setTutorialFixedDemand } from '../scenarios/modes.js';
import { createSandboxGame, validateSandboxSettings, restartSandboxWithSameSettings, SANDBOX_DEFAULTS } from '../scenarios/sandbox.js';
import { WELCOME_START_CHOICES } from '../scenarios/campaign.js';
import { applyLoanConfirmationDecision } from '../scenarios/campaign.js';
import { GLOSSARY_TERMS } from '../content/glossary.js';
import { TUTORIAL_STEPS } from '../scenarios/tutorial.js';
import { buildUiGuideModalHtml, UI_TOUR_STEPS_GAME } from '../content/uiGuide.js';
import { startSiteTour, stopSiteTour, isSiteTourActive, syncSiteTour } from './siteTour.js';
import { createContextHintController } from './contextHints.js';

import {
  SAVE_SCHEMA_VERSION, S4_STORAGE_MESSAGE, isPersistentStorageAvailable, getStorageInfo,
  readSavedEnvelope, writeSavedEnvelope, removeSavedEnvelope,
  writeInterfaceSettings, readInterfaceSettings,
  readCampaignArchive, appendCampaignArchive, clearCampaignArchive,
} from '../storage/saveStore.js';

import { computePlanningModel, defaultRawDraft, normalizeRawDraft, getNumericFieldSpec, NUMERIC_DRAFT_KEYS } from './planningModel.js';

import { comparePlansWhatIf } from '../domain/resolveMonth.js';
import { getMonth4PlanCards } from '../scenarios/campaign.js';
import { createCampaignModeConfig } from '../scenarios/modes.js';
import { renderWhatIfResultsHtml as renderWhatIfResultsHtmlFn } from '../pages/overviewPlanning.js';
import { SANDBOX_FIELD_SPECS } from '../scenarios/sandbox.js';

import {
  buildCalcPreviewHtml, buildLoanSchedulePreviewHtml, buildLoanConfirmHtml, buildFinishConfirmHtml,
  buildRulesModalHtml, buildStepHelpHtml, buildNewGameConfirmHtml, buildSimpleConfirmHtml, buildInfoModalHtml,
} from './modalContent.js';

import { renderStartAndModesScreen } from '../pages/startAndModes.js';
import { renderMonthOverview, renderPlanningScreen, renderPlanReviewScreen, renderPlanNowBody, renderPlanMessagesRegion, renderSingleFieldStatusHtml, renderStageSupportHtml, renderDemandInsightHtml, renderMobileForecastBody } from '../pages/overviewPlanning.js';
import { renderMonthResult, renderRecoveryScreen } from '../pages/resultRecovery.js';
import { renderCampaignSummaryPage } from '../pages/summaryJournal.js';
import { renderJournalScreen } from '../pages/summaryJournal.js';
import { renderGlossaryScreen, renderSettingsScreen, renderErrorScreen, renderGlossarySearchArea } from '../pages/glossarySettings.js';
import {
  renderGameShell, renderSimpleTopbar, renderAppFooter, renderResolvingScreen,
  renderModalLayer, SCREEN_NAMES, modeShortTitle, EDUCATION_DISCLAIMER,
} from '../pages/sharedChrome.js';

const VALID_SCREENS = [
  'start', 'scenario-select', 'tutorial', 'month-overview', 'planning', 'plan-review',
  'resolving', 'month-result', 'campaign-summary', 'journal', 'glossary', 'settings', 'recovery', 'error',
];
const VALID_GAME_PHASES = ['overview', 'planning', 'result', 'recovery', 'campaign-summary'];
const AUX_SCREENS = ['journal', 'glossary', 'settings'];

const DEFAULT_SETTINGS = {
  soundEnabled: false,
  reduceMotion: false,
  textSize: 'normal',
  hintsLevel: 'full',
  tutorialFixedDemand: false,
  highlightHints: true,
};

/** Единый контейнер состояния приложения. */
const app = {
  game: null,                  // доменное состояние (кампания или песочница — текущее активное в окне)
  pausedGameForArchiveView: null, // временная пауза песочницы, когда игрок из журнала смотрит отчёт кампании
  savedCampaignGame: null,     // последнее известное состояние кампании (никогда песочницы) — для журнала из песочницы
  rawDraft: null,              // отдельный черновик плана: строки в 5 числовых полях, инструменты и реакции на события
  draftMonth: null,            // к какому месяцу относится rawDraft
  draftDirtyMonth: {},         // какие месяцы уже редактировались (чтобы показывать «Продолжить план»)
  whatIfResult: null,
  lastValidSim: null,
  lastValidSimMonth: null,
  settings: { ...DEFAULT_SETTINGS },
  navStack: [],                 // история посещённых экранов для честного «Назад — туда, откуда зашёл»
  session: {
    screen: 'start',
    scenarioStage: 'cards',
    returnTo: 'start',
    returnFocusKey: '',
    returnScroll: 0,
    demoMode: false,
    tutorialFixedDemand: false,
    tutorialHintChoice: 'normal',
    tutorialHiddenMonths: [],
    hideShortHints: false,
    glossarySearch: '',
    glossaryFocusTermId: '',
    sandboxRaw: { ...SANDBOX_DEFAULTS },
    whatifPlans: null,
    lastWhatIfResult: null,
    m1AnswerValue: '',
    monthCheckAnswers: {},
    loanCostAnswer: '',
    openedLCards: {},
    dismissedLOffers: {},
    recoveryInputs: {},
    recoveryLog: [],
    viewingReportMonth: null,
    touchedAllFields: false,
    safeError: null,
    errorReturnScreen: 'start',
  },
  modal: null,                 // { type, html, wide }
  modalReturnFocus: null,      // { focusKey, id, tagName }
  modalResumeAction: null,     // например, после ответа про займ открыть подтверждение месяца
  busy: false,
  execToken: 0,
  saveInfo: { status: 'none', envelope: null, persistent: true },
  campaignArchive: [],
  audioCtx: null,
};

// ------------------------------------------------------------
// Базовые утилиты и снимки
// ------------------------------------------------------------

function deepClone(v) {
  return v === null || v === undefined ? v : JSON.parse(JSON.stringify(v));
}

function isCampaignGame(g) {
  return Boolean(g && g.gameMode !== 'sandbox');
}

function isSandboxGame(g) {
  return Boolean(g && g.gameMode === 'sandbox');
}

// Строгая проверка целостности сейва на уровне UI (домен и saveStore.js не меняем):
// сейв без числового seed или со строкой/NaN в числовом поле партии не считается пригодным для «Продолжить» (S.1, S.4, ТЗ стр.1640).
function isStrictUiSaveGameValid(g) {
  if (!g || typeof g !== 'object') return false;
  if (typeof g.seed !== 'number' || !Number.isFinite(g.seed)) return false;
  const numFields = ['cashBalance', 'reserveBalance', 'rawMaterials', 'rawInventoryValue', 'finishedGoods', 'qualityScore', 'equipmentCondition', 'reputation', 'materialPriceCurrent'];
  for (const f of numFields) {
    if (typeof g[f] !== 'number' || !Number.isFinite(g[f])) return false;
  }
  const arrFields = ['debtAccounts', 'receivables', 'payables'];
  for (const f of arrFields) {
    if (g[f] !== undefined && !Array.isArray(g[f])) return false;
  }
  return true;
}

function readStrictSavedEnvelope() {
  const info = readSavedEnvelope();
  if (info && info.status === 'valid' && info.envelope && !isStrictUiSaveGameValid(info.envelope.game)) {
    return { ...info, status: 'corrupt', envelope: null };
  }
  return info;
}

function refreshSaveMeta() {
  try {
    app.saveInfo = readStrictSavedEnvelope();
  } catch (_err) {
    app.saveInfo = { status: 'none', envelope: null, persistent: false };
  }
  if (app.saveInfo.status === 'valid' && isCampaignGame(app.saveInfo.envelope.game)) {
    app.savedCampaignGame = app.saveInfo.envelope.game;
  }
}

function isGameScreenReachable(screen, game) {
  if (screen === 'start' || screen === 'scenario-select' || screen === 'tutorial') return true;
  if (AUX_SCREENS.includes(screen) || screen === 'error') return true;
  if (!game) return false;
  switch (screen) {
    case 'month-overview': return true;
    case 'planning':
    case 'plan-review':
      return game.phase !== 'recovery' && game.phase !== 'result' && game.phase !== 'campaign-summary' && !(game.completedMonthIndices || []).includes(game.monthIndex);
    case 'month-result':
      return Boolean((game.monthReports || []).length > 0);
    case 'recovery':
      return game.phase === 'recovery';
    case 'campaign-summary':
      return game.phase === 'campaign-summary' || (game.campaignSummary !== null && game.campaignSummary !== undefined && game.gameMode !== 'sandbox');
    default:
      return false;
  }
}

function phaseDefaultScreen(game) {
  if (!game) return 'start';
  switch (game.phase) {
    case 'recovery': return 'recovery';
    case 'result': return 'month-result';
    case 'campaign-summary': return 'campaign-summary';
    default: return 'month-overview';
  }
}

/** Приводит возврат из журнала/справочника к экрану, допустимому для текущей фазы (без сброса черновика!). */
function coerceScreenForGame(requested, game) {
  if (isGameScreenReachable(requested, game)) {
    // Для фазы recovery нельзя открывать форму редактирования плана — лучше отправим на recovery или overview:
    if (game && game.phase === 'recovery' && (requested === 'planning' || requested === 'plan-review')) return 'recovery';
    if (game && (game.phase === 'result' || game.phase === 'campaign-summary') && (requested === 'planning' || requested === 'plan-review')) return phaseDefaultScreen(game);
    return requested;
  }
  return phaseDefaultScreen(game);
}

// ------------------------------------------------------------
// Сохранение: только целостные фазы, конверт v2, fallback S.4
// ------------------------------------------------------------

function safeSessionSnapshotForSave(screenForResume) {
  const s = app.session;
  return {
    screen: screenForResume,
    scenarioStage: 'cards',
    returnTo: screenForResume,
    hintsLevel: app.settings.hintsLevel || 'full',
    tutorialFixedDemand: Boolean(s.tutorialFixedDemand),
    tutorialHintChoice: s.tutorialHintChoice || 'normal',
    tutorialHiddenMonths: Array.isArray(s.tutorialHiddenMonths) ? s.tutorialHiddenMonths.slice(0, 20) : [],
    glossarySearch: typeof s.glossarySearch === 'string' ? s.glossarySearch.slice(0, 80) : '',
    m1AnswerValue: typeof s.m1AnswerValue === 'string' ? s.m1AnswerValue : '',
    monthCheckAnswers: deepClone(s.monthCheckAnswers || {}),
    loanCostAnswer: typeof s.loanCostAnswer === 'string' ? s.loanCostAnswer : '',
    openedLCards: deepClone(s.openedLCards || {}),
    dismissedLOffers: deepClone(s.dismissedLOffers || {}),
  };
}

/**
 * Пишет локальное сохранение ТОЛЬКО кампании и ТОЛЬКО с целостной доменной фазой.
 * Никогда не вызывается посреди расчёта месяца (экран resolving никогда не попадает в сейв).
 */
function saveCampaignNow(reason = 'manual') {
  writeInterfaceSettings(app.settings);
  const g = app.game;
  if (!isCampaignGame(g)) {
    app.saveInfo = readStrictSavedEnvelope();
    return { ok: true, skippedSandbox: true };
  }
  if (!VALID_GAME_PHASES.includes(g.phase)) {
    return { ok: false, reason: 'bad-phase' };
  }
  // Целостность: при фазе result/recovery отчёт за завершённый ход уже должен быть записан:
  if ((g.phase === 'result' || g.phase === 'recovery') && !(g.completedMonthIndices || []).includes(g.monthIndex)) {
    return { ok: false, reason: 'incomplete-report' };
  }
  const resumeScreen = phaseDefaultScreen(g);
  const rawDraftClean = app.rawDraft && app.draftMonth === g.monthIndex ? deepClone(app.rawDraft) : defaultRawDraft(g);
  const res = writeSavedEnvelope({
    game: deepClone(g),
    draftPlan: rawDraftClean,
    session: safeSessionSnapshotForSave(resumeScreen),
    settings: { ...app.settings },
  });
  app.savedCampaignGame = deepClone(g);
  refreshSaveMeta();
  void reason;
  return res;
}

function saveBetweenMonthsIfSafe() {
  const g = app.game;
  if (!isCampaignGame(g)) return;
  if (g.phase === 'overview') saveCampaignNow('between-months');
  else writeInterfaceSettings(app.settings);
}

// ------------------------------------------------------------
// Инициализация при загрузке и восстановление из конверта
// ------------------------------------------------------------

function applySettingsToDocument() {
  const root = document.documentElement;
  root.classList.toggle('ff-text-large', app.settings.textSize === 'large');
  root.classList.toggle('ff-text-xl', app.settings.textSize === 'xl');
  root.classList.toggle('reduce-motion', Boolean(app.settings.reduceMotion));
  root.classList.toggle('ff-highlight-hints', app.settings.highlightHints !== false);
  root.setAttribute('data-text-size', app.settings.textSize || 'normal');
}

function initFromStorage() {
  const storedSettings = readInterfaceSettings();
  if (storedSettings && typeof storedSettings === 'object') {
    app.settings = {
      ...DEFAULT_SETTINGS,
      ...storedSettings,
      soundEnabled: Boolean(storedSettings.soundEnabled),
      reduceMotion: Boolean(storedSettings.reduceMotion),
      highlightHints: storedSettings.highlightHints !== false,
    };
  }
  applySettingsToDocument();
  refreshSaveMeta();
  try { app.campaignArchive = readCampaignArchive(); } catch (_err) { app.campaignArchive = []; }
  app.session.tutorialFixedDemand = Boolean(app.settings.tutorialFixedDemand);
  app.session.hintsLevel = app.settings.hintsLevel || 'full';

  // При загрузке игрок всегда видит стартовый экран — и только при валидном сохранении кнопку «Продолжить».
  // Если сохранение повреждено (corrupt) — оно не запускается и не мешает начать новое (со сказанным предупреждением).
  app.session.screen = 'start';
}

function restoreSessionFieldsFromEnvelope(env) {
  const es = env.session || {};
  app.session.tutorialFixedDemand = Boolean(es.tutorialFixedDemand);
  app.session.tutorialHintChoice = es.tutorialHintChoice || 'normal';
  app.session.tutorialHiddenMonths = Array.isArray(es.tutorialHiddenMonths) ? es.tutorialHiddenMonths.slice() : [];
  app.session.m1AnswerValue = typeof es.m1AnswerValue === 'string' ? es.m1AnswerValue : '';
  app.session.monthCheckAnswers = (es.monthCheckAnswers && typeof es.monthCheckAnswers === 'object') ? deepClone(es.monthCheckAnswers) : {};
  app.session.loanCostAnswer = typeof es.loanCostAnswer === 'string' ? es.loanCostAnswer : '';
  app.session.openedLCards = (es.openedLCards && typeof es.openedLCards === 'object') ? deepClone(es.openedLCards) : {};
  app.session.dismissedLOffers = (es.dismissedLOffers && typeof es.dismissedLOffers === 'object') ? deepClone(es.dismissedLOffers) : {};
  if (env.settings && typeof env.settings === 'object') {
    app.settings = { ...app.settings, ...env.settings, soundEnabled: Boolean(env.settings.soundEnabled), reduceMotion: Boolean(env.settings.reduceMotion) };
    applySettingsToDocument();
  }
  if (app.game) app.session.hintsLevel = app.settings.hintsLevel || (app.game.hintsLevel || 'full');
}

function continueFromSaved() {
  refreshSaveMeta();
  if (app.saveInfo.status !== 'valid' || !app.saveInfo.envelope) {
    app.session.screen = 'start';
    announce('Целостное сохранение для продолжения не найдено. Можно начать новую кампанию.');
    render({ focusPageTitle: true });
    return;
  }
  const env = app.saveInfo.envelope;
  try {
    const g = deepClone(env.game);
    // Страховка по консистентности фазы и отчётов: половинчатого хода быть не может:
    if (g.phase === 'result' || g.phase === 'recovery') {
      if (!(g.completedMonthIndices || []).includes(g.monthIndex)) {
        g.phase = 'overview';
        const maxDone = (g.completedMonthIndices || []).length ? Math.max(...g.completedMonthIndices) : 0;
        g.monthIndex = Math.min(g.totalMonths || 6, maxDone + 1);
      }
    }
    app.game = g;
    app.pausedGameForArchiveView = null;
    app.savedCampaignGame = deepClone(g);
    restoreSessionFieldsFromEnvelope(env);
    app.draftMonth = g.monthIndex;
    app.rawDraft = normalizeRawDraft(env.draftPlan, g);
    app.draftDirtyMonth[g.monthIndex] = true;
    app.lastValidSim = null;
    app.lastValidSimMonth = g.monthIndex;
    app.session.viewingReportMonth = null;
    app.session.recoveryInputs = {};
    app.session.recoveryLog = [];
    app.session.returnTo = phaseDefaultScreen(g);
    app.session.screen = phaseDefaultScreen(g);
    // Если сохранение оказалось после перехода месяца с фазой overview, lastValidSim посчитаем заранее в памяти для баннера плана:
    primeValidSim();
    announce('Прогресс восстановлен из локального сохранения. Продолжаем с того же места.');
    render({ focusPageTitle: true });
  } catch (_err) {
    showSafeError('Не получилось открыть сохранение', 'Сохранённая запись не смогла открыться целиком, поэтому мы её не использовали. Вы можете начать новую игру или вернуться в меню.', 'start');
  }
}

function primeValidSim() {
  if (!app.game || !app.rawDraft) return;
  const model = computePlanningModel(app.game, app.rawDraft);
  if (model.numCheck.ok && model.sim) {
    app.lastValidSim = model.sim;
    app.lastValidSimMonth = app.game.monthIndex;
  }
}

// ------------------------------------------------------------
// Запуск новых сценариев (без переноса долга и чужого seed — S.1)
// ------------------------------------------------------------

function nextFreshSeed(modeKey) {
  const bases = { tutorial: 2026, standard: 3030, challenge: 6006 };
  const base = bases[modeKey] || 1000;
  return (base + Math.floor(Math.random() * 50000) + 17) % 100000;
}

function hasExistingCampaignToReplace() {
  if (isCampaignGame(app.game) && (app.game.phase !== 'campaign-summary')) return true;
  if (app.saveInfo && app.saveInfo.status === 'valid' && isCampaignGame(app.saveInfo.envelope && app.saveInfo.envelope.game)) {
    // Если открытый app.game — уже это же сохранение на старте без изменений, но факт сохранения есть — сообщим честно в окне:
    return true;
  }
  return false;
}

function archiveCompletedGameIfAny(g) {
  if (!isCampaignGame(g)) return;
  if (!(g.completedMonthIndices || []).length) return; // пустые неигранные партии в архив не кладём
  try {
    const m = g.gameMode;
    const modeTitle = m === 'tutorial' ? 'Обучение' : m === 'challenge' ? 'Испытание на устойчивость' : 'Стандарт';
    const reports = g.monthReports || [];
    const lastR = reports[reports.length - 1];
    const netSum = reports.reduce((s, r) => s + ((r.totals && r.totals.netResult) || 0), 0);
    const outcomeTitle = (g.campaignSummary && g.campaignSummary.title) || '';
    appendCampaignArchive({
      savedAtIso: new Date().toISOString(),
      savedLabel: `Кампания (${(g.completedMonthIndices || []).length} из ${g.totalMonths || 6} мес. сыграно)`,
      mode: m,
      modeTitle,
      netResult: Math.round(netSum * 100) / 100,
      cashEnd: lastR && lastR.totals ? lastR.totals.cashEnd : (g.cashBalance || 0),
      outcomeTitle,
      summaryLine: `Сыграно ${(g.completedMonthIndices || []).length} из ${g.totalMonths || 6} мес.; сумма чистых результатов завершённых месяцев — ${fmtNum(Math.round(netSum * 100) / 100, 2)} УЕ; деньги на счету — ${fmtNum(g.cashBalance || 0, 2)} УЕ.`,
    });
  } catch (_err) { /* архив необязателен и никогда не ломает запуск новой партии */ }
  app.campaignArchive = readCampaignArchive();
}

function launchCampaignNow(modeKey, seedPlan = 'default', seedValue) {
  try {
    const hasOld = isCampaignGame(app.game) && (app.game.completedMonthIndices || []).length > 0;
    if (hasOld) archiveCompletedGameIfAny(app.game);

    const baseSeeds = { tutorial: 2026, standard: 3030, challenge: 6006 };
    let seed = baseSeeds[modeKey] || 3030;
    if (seedPlan === 'new') seed = nextFreshSeed(modeKey);
    else if (seedPlan === 'same' && seedValue !== undefined && Number.isFinite(Number(seedValue))) seed = Math.trunc(Number(seedValue));

    const fixedDemandTutorial = modeKey === 'tutorial'
      ? (Boolean(app.session.tutorialFixedDemand) || Boolean(app.settings.tutorialFixedDemand) || app.session.tutorialHintChoice === 'short-hint-fixed')
      : false;

    // Демо-режим для класса: в «Стандарте» без случайных событий и с шумом 0 %; в «Обучении» только нулевой шум спроса.
    const opts = { seed };
    if (fixedDemandTutorial || (app.session.demoMode && modeKey !== 'challenge')) opts.fixedDemandTutorial = true;
    if (app.session.demoMode && modeKey === 'tutorial') {
      // В учебных месяцах оставляем учебные сюжетные карточки этапов, но обнуляем отклонение спроса.
    }

    let g = createCampaignGame(modeKey, opts);
    // Применяем учебный уровень подсказок к состоянию игры (используется renderTutorialHint):
    if (modeKey === 'tutorial') {
      const choice = app.session.tutorialHintChoice || 'normal';
      const hl = choice === 'short-hint' || choice === 'short' ? 'short' : 'full';
      g.hintsLevel = hl;
      app.settings.hintsLevel = hl;
      app.session.hintsLevel = hl;
      if (app.session.tutorialFixedDemand || (app.session.demoMode && !g.tutorialFixedDemandEnabled)) {
        g = setTutorialFixedDemand(g, true);
      }
    } else if (app.session.demoMode && modeKey === 'standard') {
      // Отключаем события через честный поддержанный ядром флаг noRandomEvents и фиксированный спрос 0%:
      g.noRandomEvents = true;
      g.tutorialFixedDemandEnabled = true;
      g.monthNoiseShareOverride = 0;
      g.currentMonthEvents = [];
      g.demoModeLabel = 'Демонстрационный режим с фиксированным спросом и без карточек событий';
    }

    app.game = g;
    app.pausedGameForArchiveView = null;
    app.savedCampaignGame = deepClone(g);
    app.draftMonth = g.monthIndex;
    app.rawDraft = defaultRawDraft(g);
    app.draftDirtyMonth = {};
    app.lastValidSim = null;
    app.lastValidSimMonth = null;
    primeValidSim();
    app.whatIfResult = null;
    app.session.lastWhatIfResult = null;
    app.session.whatifPlans = null;
    app.session.viewingReportMonth = null;
    app.session.m1AnswerValue = '';
    app.session.loanCostAnswer = '';
    app.session.openedLCards = {};
    app.session.dismissedLOffers = {};
    app.session.monthCheckAnswers = {};
    app.session.recoveryInputs = {};
    app.session.recoveryLog = [];
    app.session.scenarioStage = 'cards';
    app.session.returnTo = 'month-overview';

    // Старый конверт сохранения кампании убирается, и сразу пишется новый целостный сейв новой партии (без старого долга и чужого seed):
    removeSavedEnvelope();
    app.saveInfo = readStrictSavedEnvelope();
    saveCampaignNow('new-campaign-start');

    closeModal({ restoreFocus: false });
    app.navStack = [];
    app.session.screen = 'month-overview';
    announce(`Кампания «${modeShortTitle(g)}» начата. Открыт обзор месяца 1.`);
    render({ focusPageTitle: true, scrollTop: true });
  } catch (err) {
    console.error('Campaign start failed:', err);
    showSafeError('Не удалось запустить выбранный сценарий', 'Проверьте настройки или выберите другой сценарий. Текущая кампания не была перезаписана.', 'start');
  }
}

function launchSandboxNow() {
  const raw = app.session.sandboxRaw || { ...SANDBOX_DEFAULTS };
  const checked = validateSandboxSettings(raw);
  if (!checked.ok) {
    app.session.screen = 'scenario-select';
    app.session.scenarioStage = 'sandbox';
    render();
    announce('Проверьте параметры песочницы — старт недоступен, пока есть выход за допустимые значения.');
    const errBox = document.getElementById('sandbox-errors-box');
    if (errBox) errBox.focus();
    return;
  }
  try {
    const g = createSandboxGame(checked.settings);
    app.game = g; // песочница живёт в отдельном доменном game в памяти окна и НЕ перезаписывает сейв кампании!
    app.pausedGameForArchiveView = null;
    app.draftMonth = g.monthIndex;
    app.rawDraft = defaultRawDraft(g);
    app.draftDirtyMonth = {};
    app.lastValidSim = null;
    app.lastValidSimMonth = null;
    primeValidSim();
    app.whatIfResult = null;
    app.session.lastWhatIfResult = null;
    app.session.whatifPlans = null;
    app.session.viewingReportMonth = null;
    app.session.recoveryInputs = {};
    app.session.recoveryLog = [];
    app.session.returnTo = 'month-overview';
    app.navStack = [];
    app.session.screen = 'month-overview';
    // Сохраняем настройки интерфейса, но не трогаем сейв кампании!
    writeInterfaceSettings(app.settings);
    app.saveInfo = readStrictSavedEnvelope();
    announce('Песочница запущена с выбранными параметрами. Обзор месяца 1 открыт.');
    render({ focusPageTitle: true, scrollTop: true });
  } catch (err) {
    console.error('Sandbox start failed:', err);
    showSafeError('Не удалось запустить песочницу с этими настройками', 'Проверьте значения полей настройки песочницы и попробуйте ещё раз.', 'scenario-select');
  }
}

function requestLaunchCampaign(modeKey) {
  if (modeKey === 'tutorial') {
    // Сначала проверяем, нужна ли модалка смены кампании. Если активной кампании с прогрессом или валидного сейва нет — запускаем сразу.
    if (!hasExistingCampaignToReplace()) {
      launchCampaignNow('tutorial', 'default');
      return;
    }
  }
  if (!hasExistingCampaignToReplace()) {
    launchCampaignNow(modeKey, 'default');
    return;
  }
  openNewGameConfirmModal(modeKey);
}

function openNewGameConfirmModal(modeKey) {
  const scenarioTitles = { tutorial: 'Обучение (6 месяцев)', standard: 'Стандарт (6 месяцев)', challenge: 'Испытание на устойчивость (6 месяцев)' };
  const defaults = { tutorial: 2026, standard: 3030, challenge: 6006 };
  const currentSeed = app.game ? app.game.seed : defaults[modeKey];
  openModal({
    type: 'new-game',
    html: buildNewGameConfirmHtml({
      currentGame: app.game,
      savedEnvelope: (app.saveInfo && app.saveInfo.status === 'valid') ? app.saveInfo.envelope : null,
      modeKey,
      scenarioTitle: scenarioTitles[modeKey] || modeKey,
      seedDefault: defaults[modeKey] || 3000,
      allowSameSeed: Boolean(app.game && isCampaignGame(app.game) && app.game.gameMode === modeKey),
      currentSeed,
      sandboxWillPause: isSandboxGame(app.game),
    }),
  });
}

// ------------------------------------------------------------
// Безопасная ошибка без stack trace и путей (12.10, S.4)
// ------------------------------------------------------------

function showSafeError(title, text, fallbackScreen) {
  // Сохраняем последнее целостное состояние в консоль разработчика, но игроку не показываем пути/стеки:
  app.session.safeError = {
    title: title || 'Не получилось выполнить действие',
    subtitle: 'Прогресс в безопасности — можно продолжить',
    text: text || 'Что-то помешало выполнить шаг, поэтому мы не показали частично изменённые цифры. Вернитесь к последнему стабильному экрану — ваши введённые данные плана сохранены.',
  };
  app.session.errorReturnScreen = fallbackScreen || phaseDefaultScreen(app.game);
  app.session.screen = 'error';
  closeModal({ restoreFocus: false });
  render({ focusPageTitle: true });
}

// ------------------------------------------------------------
// Модальные окна: рендер вне #app, focus-trap, Esc, возврат фокуса
// ------------------------------------------------------------

function openModal(opts) {
  if (isSiteTourActive()) stopSiteTour('modal');
  hintCtl.close({ restoreFocus: false });
  const active = document.activeElement;
  app.modalReturnFocus = active && active !== document.body ? {
    focusKey: active.getAttribute('data-focus-key') || '',
    id: active.id || '',
    action: active.getAttribute('data-action') || '',
  } : null;

  app.modal = {
    type: opts.type || 'info',
    html: opts.html || '',
    wide: Boolean(opts.wide),
  };
  renderModalRoot();
}

function renderModalRoot() {
  let root = document.getElementById('modal-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'modal-root';
    document.body.appendChild(root);
  }
  const appRoot = document.getElementById('app');
  if (app.modal) {
    root.innerHTML = renderModalLayer(app.modal);
    document.body.classList.add('modal-open');
    if (appRoot) {
      try { appRoot.setAttribute('inert', ''); } catch (_e) { /* noop */ }
      appRoot.setAttribute('aria-hidden', 'true');
    }
    // Переводим фокус внутрь диалога:
    const dialog = root.querySelector('[role="dialog"]');
    if (dialog) {
      const preferred = dialog.querySelector('[data-autofocus], input:not([disabled]), button.btn-primary:not([disabled]), button:not([disabled])');
      const heading = dialog.querySelector('#modal-title');
      // Фокус на заголовок диалога позволяет скринридеру прочитать суть окна, Tab ведёт по кнопкам внутри ловушки:
      if (heading) {
        heading.focus({ preventScroll: true });
      } else if (preferred) {
        preferred.focus({ preventScroll: true });
      } else {
        dialog.setAttribute('tabindex', '-1');
        dialog.focus({ preventScroll: true });
      }
    }
  } else {
    root.innerHTML = '';
    document.body.classList.remove('modal-open');
    if (appRoot) {
      appRoot.removeAttribute('inert');
      appRoot.removeAttribute('aria-hidden');
    }
  }
}

function closeModal(opts = {}) {
  const restoreFocus = opts.restoreFocus !== false;
  const fallbackKey = opts.fallbackFocusKey || '';
  const hadModal = Boolean(app.modal);
  const prev = app.modalReturnFocus;
  app.modal = null;
  app.modalReturnFocus = null;
  app.modalResumeAction = null;
  renderModalRoot();
  if (restoreFocus && hadModal) {
    restoreFocusTo(prev, fallbackKey);
  }
}

function restoreFocusTo(ref, fallbackKey) {
  const tryKey = (fallbackKey || (ref && ref.focusKey) || '');
  if (tryKey) {
    const cand = Array.from(document.querySelectorAll('[data-focus-key]')).find(el => el.getAttribute('data-focus-key') === tryKey && !el.disabled);
    if (cand) {
      try { cand.focus({ preventScroll: true }); } catch (_e) { cand.focus(); }
      return;
    }
  }
  if (ref && ref.id) {
    const elById = document.getElementById(ref.id);
    if (elById && !elById.disabled) {
      try { elById.focus({ preventScroll: true }); } catch (_e) { elById.focus(); }
      return;
    }
  }
  if (ref && ref.action) {
    const byAction = document.querySelector(`[data-action="${CSS.escape(ref.action)}"]`);
    if (byAction && !byAction.disabled) {
      try { byAction.focus({ preventScroll: true }); } catch (_e) { byAction.focus(); }
      return;
    }
  }
  const title = document.getElementById('page-title');
  if (title) {
    if (!title.hasAttribute('tabindex')) title.setAttribute('tabindex', '-1');
    try { title.focus({ preventScroll: true }); } catch (_e) { title.focus(); }
  }
}

function getFocusableIn(container) {
  if (!container) return [];
  const sel = 'a[href], button:not([disabled]):not([aria-disabled="true"]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"]), [role="button"][tabindex="0"]';
  return Array.from(container.querySelectorAll(sel)).filter(el => {
    if (el.closest('[inert]')) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0 || el === document.activeElement;
  });
}

// ------------------------------------------------------------
// Черновик плана и модель планирования (никогда не меняет game)
// ------------------------------------------------------------

function ensureDraftForCurrentMonth() {
  if (!app.game) return;
  if (!app.rawDraft || app.draftMonth !== app.game.monthIndex) {
    // Если домен уже содержит draftPlan под текущий месяц, применим его дефолты как отправную точку, но через наш чистый rawDraft:
    const base = defaultRawDraft(app.game);
    app.rawDraft = base;
    app.draftMonth = app.game.monthIndex;
    app.lastValidSim = null;
    app.lastValidSimMonth = app.game.monthIndex;
  }
}

function currentModel() {
  if (!app.game) return null;
  ensureDraftForCurrentMonth();
  return computePlanningModel(app.game, app.rawDraft);
}

// ------------------------------------------------------------
// Сборка ctx для шаблонов и отрисовка 14 экранов
// ------------------------------------------------------------

// ------------------------------------------------------------
// Навигационный стек «откуда зашёл — туда и вернулся», подсветка подсказок и тур по сайту
// ------------------------------------------------------------

let lastRenderedViewKey = '';
let lastRenderedStableInfo = null;
let activeTourOrigin = null;
let activeTourKind = '';

const hintCtl = createContextHintController({
  reduceMotion: () => isMotionReduced(),
  announce: (t) => announce(t),
  openTerm: (term) => handleOpenTerm(term),
});

function isMotionReduced() {
  if (app.settings && app.settings.reduceMotion) return true;
  try {
    return Boolean(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (_e) { return false; }
}

function viewKeyOf(screen, scenarioStage) {
  return screen === 'scenario-select' ? ('scenario-select:' + (scenarioStage || 'cards')) : String(screen || '');
}

function labelForBackTarget(screenId, stage) {
  switch (screenId) {
    case 'start': return 'Назад: на стартовый экран';
    case 'scenario-select': return stage === 'sandbox' ? 'Назад в песочницу' : (stage === 'challenge-intro' ? 'Назад: условия испытания' : 'Назад к выбору сценария');
    case 'tutorial': return 'Назад: знакомство с мастерской';
    case 'month-overview': return 'Назад к обзору месяца';
    case 'planning': return 'Назад к редактированию плана';
    case 'plan-review': return 'Назад: проверка плана';
    case 'month-result': return 'Назад: результат месяца';
    case 'campaign-summary': return 'Назад: итоги кампании';
    case 'journal': return 'Назад в журнал';
    case 'glossary': return 'Назад в справочник';
    case 'settings': return 'Назад к настройкам';
    default: return 'Вернуться назад';
  }
}

function isStackableView(screen) {
  return VALID_SCREENS.includes(screen) && !['resolving', 'error', 'recovery'].includes(screen);
}

function describeFocusEl(el) {
  if (!el || !(el instanceof HTMLElement) || el === document.body || el === document.documentElement) return null;
  if (el.id === 'page-title' || el.id === 'modal-title') return null;
  return {
    id: el.id || '',
    focusKey: el.getAttribute('data-focus-key') || '',
    action: el.getAttribute('data-action') || '',
    hintKey: el.getAttribute('data-hint-key') || '',
    field: el.getAttribute('data-plan-field') || '',
  };
}

function findFocusFromDesc(d) {
  if (!d || typeof document === 'undefined') return null;
  const ok = (el) => el && !el.disabled && el.getClientRects && el.getClientRects().length > 0;
  if (d.focusKey) {
    const byKey = Array.from(document.querySelectorAll('[data-focus-key]')).find(el => el.getAttribute('data-focus-key') === d.focusKey && ok(el));
    if (byKey) return byKey;
  }
  if (d.id) {
    const byId = document.getElementById(d.id);
    if (ok(byId)) return byId;
  }
  if (d.field) {
    const byF = document.querySelector(`input[data-plan-field="${CSS.escape(d.field)}"]`);
    if (ok(byF)) return byF;
  }
  if (d.action && d.hintKey) {
    const byH = document.querySelector(`[data-action="${CSS.escape(d.action)}"][data-hint-key="${CSS.escape(d.hintKey)}"]`);
    if (ok(byH)) return byH;
  }
  if (d.action) {
    const byA = Array.from(document.querySelectorAll(`[data-action="${CSS.escape(d.action)}"]`)).find(el => ok(el));
    if (byA) return byA;
  }
  return null;
}

/** Мгновенное восстановление координаты прокрутки (без плавной анимации, которая растягивает точку назначения). */
function instantScrollY(y) {
  const top = Math.max(0, Number(y) || 0);
  try { window.scrollTo({ left: 0, top, behavior: 'instant' }); return; } catch (_e) { /* noop */ }
  try { window.scrollTo(0, top); } catch (_e2) { /* noop */ }
}

function resolveBackDestination(entryScreen, scenarioStage) {
  if (!isStackableView(entryScreen)) return null;
  const coerced = app.game ? coerceScreenForGame(entryScreen, app.game) : entryScreen;
  if (!isStackableView(coerced)) return null;
  // Если стек хранил черновик плана, а фаза месяца уже сменилась (месяц завершён), coerce вернул результат —
  // пропускаем такую запись, чтобы «Назад» не крутился на одном и том же месте:
  if ((entryScreen === 'planning' || entryScreen === 'plan-review') && coerced !== entryScreen) return null;
  const stage = coerced === 'scenario-select' ? (scenarioStage || 'cards') : 'cards';
  return { screen: coerced, scenarioStage: stage, viewKey: viewKeyOf(coerced, stage) };
}

function computeBackLabelText() {
  const s = app.session;
  const curStage = s.screen === 'scenario-select' ? (s.scenarioStage || 'cards') : 'cards';
  const curKey = viewKeyOf(s.screen, curStage);
  for (let i = app.navStack.length - 1; i >= 0; i--) {
    const e = app.navStack[i];
    if (!e) continue;
    const dest = resolveBackDestination(e.screen, e.scenarioStage);
    if (!dest || dest.viewKey === curKey) continue;
    if (s.screen === 'plan-review' && dest.screen === 'planning') return 'Назад к редактированию плана';
    return labelForBackTarget(dest.screen, dest.scenarioStage);
  }
  if (s.screen === 'plan-review') return 'Назад к редактированию плана';
  if (s.screen === 'planning') return 'Назад к обзору месяца';
  if (AUX_SCREENS.includes(s.screen)) {
    let fb = s.returnTo || (app.game ? phaseDefaultScreen(app.game) : 'start');
    if (AUX_SCREENS.includes(fb) || fb === 'recovery' || fb === 'resolving') fb = app.game ? phaseDefaultScreen(app.game) : 'start';
    const dest = resolveBackDestination(fb, 'cards');
    if (dest) return labelForBackTarget(dest.screen, dest.scenarioStage);
  }
  if (s.screen === 'scenario-select' && s.scenarioStage !== 'cards') return 'Назад к выбору сценария';
  return 'Назад';
}

function applyLocalBack(opts = {}) {
  const s = app.session;
  if (s.screen === 'month-result' && s.reportFromJournal) {
    closeJournalArchiveReportToJournal();
    return true;
  }
  const curStage = s.screen === 'scenario-select' ? (s.scenarioStage || 'cards') : 'cards';
  const curKey = viewKeyOf(s.screen, curStage);
  hintCtl.close({ restoreFocus: false });

  let chosen = null;
  while (app.navStack.length) {
    const cand = app.navStack.pop();
    if (!cand) continue;
    // Восстанавливаем целостную партию, если уходим из архивного отчёта, открытого из журнала:
    const entryScroll = Number(cand.scrollY) || 0;
    const dest = resolveBackDestination(cand.screen, cand.scenarioStage);
    if (!dest || dest.viewKey === curKey) continue;
    if (['month-result', 'recovery', 'campaign-summary'].includes(s.screen) && (dest.screen === 'planning' || dest.screen === 'plan-review')) continue;
    chosen = { ...dest, scrollY: entryScroll, focus: cand.focus || null };
    break;
  }

  if (!chosen) {
    // Пустой стек — разумный путь по умолчанию, зависящий от того, где мы сейчас:
    let fbScreen = '';
    let fbStage = 'cards';
    if (s.screen === 'plan-review') fbScreen = 'planning';
    else if (s.screen === 'planning') fbScreen = 'month-overview';
    else if (s.screen === 'month-result') fbScreen = (app.game && app.game.phase === 'campaign-summary') ? 'campaign-summary' : 'month-overview';
    else if (s.screen === 'campaign-summary') fbScreen = 'journal';
    else if (s.screen === 'tutorial') { fbScreen = 'scenario-select'; fbStage = 'cards'; }
    else if (s.screen === 'scenario-select') {
      if (s.scenarioStage !== 'cards') { fbScreen = 'scenario-select'; fbStage = 'cards'; }
      else fbScreen = 'start';
    } else if (AUX_SCREENS.includes(s.screen)) {
      fbScreen = s.returnTo || (app.game ? phaseDefaultScreen(app.game) : 'start');
      if (AUX_SCREENS.includes(fbScreen) || fbScreen === 'recovery') fbScreen = app.game ? phaseDefaultScreen(app.game) : 'start';
    }
    if (fbScreen) {
      const dest = resolveBackDestination(fbScreen, fbStage);
      if (dest && dest.viewKey !== curKey) chosen = { ...dest, scrollY: 0, focus: null };
    }
  }

  if (!chosen) {
    announce('Это начальный экран — возвращаться некуда.');
    return false;
  }

  const fromReportJournal = Boolean(s.reportFromJournal || s.viewingReportMonth);
  if (fromReportJournal) {
    if (app.pausedGameForArchiveView) {
      app.game = app.pausedGameForArchiveView;
      app.pausedGameForArchiveView = null;
    }
    s.reportFromJournal = false;
    s.viewingReportMonth = null;
  }

  s.screen = chosen.screen;
  if (chosen.screen === 'scenario-select') s.scenarioStage = chosen.scenarioStage || 'cards';
  if (!AUX_SCREENS.includes(s.screen) && chosen.screen !== 'month-result') {
    s.returnTo = s.screen;
  }
  if (chosen.screen === 'planning' || chosen.screen === 'plan-review') {
    ensureDraftForCurrentMonth();
    if (opts.fromEsc && chosen.screen === 'plan-review') {
      // уже на planning после выбора chosen
    }
  }

  app.navNavigatingBack = true;
  render({ focusPageTitle: false, preserveScroll: true, preserveDetails: true, suppressAutoFocus: true });
  app.navNavigatingBack = false;

  const restoreY = Math.max(0, Number(chosen.scrollY) || 0);
  instantScrollY(restoreY);
  const restoreFocusNode = findFocusFromDesc(chosen.focus) || document.getElementById('page-title') || document.getElementById('start-heading');
  if (restoreFocusNode) {
    try { restoreFocusNode.focus({ preventScroll: true }); } catch (_e) { /* noop */ }
  }
  instantScrollY(restoreY);
  setTimeout(() => {
    if (app.session.screen !== chosen.screen) return;
    instantScrollY(restoreY);
  }, 50);

  if (opts.announceBack !== false) {
    const label = labelForBackTarget(chosen.screen, chosen.scenarioStage).replace(/^Назад[:\s—]*\s*/u, '');
    announce('Вернулись: ' + (label || chosen.screen));
  }
  return true;
}

function canUseEscBack() {
  const s = app.session;
  if (!s) return false;
  // Никогда не покидаем по Esc как «назад» главный стартовый, служебные и принудительные экраны:
  if (['start', 'resolving', 'recovery', 'error'].includes(s.screen)) return false;
  if (s.screen === 'month-result' && s.reportFromJournal) return true;
  if (['journal', 'glossary', 'settings', 'planning', 'plan-review', 'scenario-select', 'tutorial', 'month-result', 'campaign-summary'].includes(s.screen)) return true;
  if (s.screen === 'month-overview') {
    // Со стартового обзора новой партии Esc не выбрасывает человека в главное меню — только если зашли с внутреннего экрана:
    return app.navStack.some(e => e && e.screen && e.screen !== 'start' && e.screen !== 'month-overview');
  }
  return false;
}

function handleUniversalBackRequest(fromEsc) {
  // Строгий порядок Esc: модалка -> подсказка -> тур -> (blur поля обрабатывается в keydown до вызова) -> назад:
  if (app.modal) { closeModal(); return; }
  if (hintCtl.isOpen()) { hintCtl.close({ restoreFocus: true }); return; }
  if (isSiteTourActive()) { stopSiteTour(fromEsc ? 'esc' : 'skip'); return; }
  if (app.session.screen === 'month-result' && app.session.reportFromJournal) {
    closeJournalArchiveReportToJournal();
    return;
  }
  if (canUseEscBack()) applyLocalBack({ fromEsc: Boolean(fromEsc) });
}

function closeJournalArchiveReportToJournal() {
  const s = app.session;
  s.viewingReportMonth = null;
  s.reportFromJournal = false;
  if (app.pausedGameForArchiveView) {
    app.game = app.pausedGameForArchiveView;
    app.pausedGameForArchiveView = null;
  }
  s.screen = 'journal';
  const jEntry = Array.from(app.navStack).reverse().find(e => e && e.screen === 'journal');
  const jScroll = jEntry ? (Number(jEntry.scrollY) || 0) : 0;
  app.navNavigatingBack = true;
  render({ focusPageTitle: false, preserveScroll: true, suppressAutoFocus: true });
  app.navNavigatingBack = false;
  instantScrollY(jScroll);
  const jh = document.getElementById('page-title');
  if (jh) { try { jh.focus({ preventScroll: true }); } catch (_e) { /* noop */ } }
  instantScrollY(jScroll);
}

function buildSiteStartTourSteps() {
  return [
    {
      targetScreen: 'start',
      targets: ['[data-tour="start-hero"]'],
      title: 'Как устроена игра и её месяц',
      text: 'Это «Финансовая фабрика» — игра про мастерскую ламп «Люмен». Любая партия идёт по одному понятному циклу из 4 шагов (полоска прямо под заголовком): 1) Обзор — смотрите деньги и новости, 2) План — выбираете цену, выпуск и покупки, 3) Проверка — сверяете прогноз и подсказки, 4) Факт — отчёт о реальных цифрах месяца.',
    },
    {
      targetScreen: 'start',
      targets: ['[data-tour="start-primary-btns"]'],
      title: 'Здесь начинается партия',
      text: 'Кнопка «Новая игра» открывает выбор режима. Когда вы сыграете хотя бы один месяц, рядом появится кнопка «Продолжить» — она вернёт вас ровно в сохранённый месяц. Прогресс хранится прямо в вашем браузере, без регистрации и интернета.',
    },
    {
      targetScreen: 'start',
      targets: ['[data-tour="start-secondary"]'],
      title: 'Четыре дополнительных раздела',
      text: 'Важно не перепутать: «Обучение» — это игровой режим, где учат правилам бизнеса мастерской. А «Справочник» — словарь понятий, примеры и формулы. «Песочница» — эксперименты с настройками без журнала. «Настройки» — размер шрифта, движение и подсказки.',
    },
    {
      targetScreen: 'start',
      targets: ['[data-tour="ui-tour-box"]'],
      title: 'Тур по сайту и памятка всегда под рукой',
      text: 'Этот тур учит именно пользоваться сайтом, а не считать прибыль. Пройти его можно сколько угодно раз — он ничего не меняет в вашей партии. Статичная памятка с мини-схемами открывается кнопкой «Памятка» здесь или кнопкой «Как работать / Тур» в верхней полосе внутри игры.',
    },
    {
      targetScreen: 'scenario-select',
      scenarioStage: 'cards',
      targets: ['[data-tour="scenario-cards-grid"]'],
      title: 'Экран выбора сценария — сетка карточек',
      text: 'Сейчас мы перешли на экран выбора сценария без старта партии. Три карточки стоят ровной сеткой: у каждой сверху плашка режима и время, в середине — 4 коротких понятных факта с иконками, внутри «Полные условия» можно развернуть детали, а внизу — своя кнопка. Кнопки всех карточек стоят на одной линии!',
    },
    {
      targetScreen: 'scenario-select',
      scenarioStage: 'cards',
      targets: ['.top-back-bar [data-action="app-back"]', '.top-back-bar [data-action="back-to-scenario-cards"]', '.top-back-bar'],
      title: 'Кнопка «Назад» — самый важный навык',
      text: 'Вверху вторичных страниц всегда есть заметная кнопка возврата. Её название называет конкретное место («Назад к обзору месяца», «Назад в журнал») — вы вернётесь туда, откуда пришли, на то же место прокрутки. Черновик плана при этом НЕ стирается.',
    },
    {
      targetScreen: 'scenario-select',
      scenarioStage: 'cards',
      targets: [],
      title: 'Готово! Три правила, которые всегда работают',
      text: '1) Хотите понять блок — нажимайте кнопку «Подсказка» со значком ?: нужная область подсветится мягкой рамкой, а рядом появится объяснение. 2) Хотите назад — жмите «Назад», клавишу Esc (когда не печатаете в поле) или «Назад» самого браузера. 3) Нажмите «Готово» — и мы вернём вас туда, откуда вы запустили этот тур.',
    },
  ];
}

function buildInGameTourSteps() {
  const out = [];
  for (const raw of UI_TOUR_STEPS_GAME) {
    const step = { ...raw, targetScreen: raw.preferredScreen || null, targets: (raw.targets || []).slice() };
    if (step.targetScreen && (!app.game || !isGameScreenReachable(step.targetScreen, app.game))) {
      step.targetScreen = null;
    }
    out.push(step);
  }
  return out;
}

function launchTourByKind(kind, launchEl, launchExtra = {}) {
  hintCtl.close({ restoreFocus: false });
  const s = app.session;
  activeTourOrigin = {
    screen: s.screen,
    scenarioStage: s.scenarioStage || 'cards',
    scrollY: window.scrollY || 0,
  };
  activeTourKind = kind;

  const isGameTour = kind === 'game';
  const steps = isGameTour ? buildInGameTourSteps() : buildSiteStartTourSteps();
  return startSiteTour({
    steps,
    kind: isGameTour ? 'game' : 'site',
    onPrepareStep: (step) => {
      if (!isSiteTourActive()) return;
      const st = app.session;
      if (step.targetScreen && step.targetScreen !== st.screen) {
        // Для игровых экранов переключаемся только когда это разрешено текущей фазой игры:
        const canGo = step.targetScreen === 'start' || step.targetScreen === 'scenario-select'
          || (app.game && isGameScreenReachable(step.targetScreen, app.game));
        if (canGo) {
          app.navNavigatingBack = true; // тур не засоряет стек возврата пользователя
          st.screen = step.targetScreen;
          if (step.targetScreen === 'scenario-select') st.scenarioStage = step.scenarioStage || 'cards';
          if (step.targetScreen === 'planning') ensureDraftForCurrentMonth();
          render({ focusPageTitle: false, scrollTop: true, suppressAutoFocus: true });
          app.navNavigatingBack = false;
        }
      } else if (step.targetScreen === 'scenario-select' && st.screen === 'scenario-select' && (step.scenarioStage || 'cards') !== st.scenarioStage) {
        app.navNavigatingBack = true;
        st.scenarioStage = step.scenarioStage || 'cards';
        render({ focusPageTitle: false, scrollTop: true, suppressAutoFocus: true });
        app.navNavigatingBack = false;
      }
    },
    onEnd: (reason) => {
      hintCtl.close({ restoreFocus: false });
      const origin = activeTourOrigin;
      const returnFocusKey = launchEl && launchEl.getAttribute && launchEl.isConnected ? (launchEl.getAttribute('data-focus-key') || '') : '';
      const returnFocusAction = launchEl && launchEl.getAttribute && launchEl.isConnected ? (launchEl.getAttribute('data-action') || '') : '';
      activeTourOrigin = null;
      activeTourKind = '';
      const s2 = app.session;
      const curChanged = origin && (s2.screen !== origin.screen || (origin.screen === 'scenario-select' && s2.scenarioStage !== origin.scenarioStage));
      if (origin) {
        app.navNavigatingBack = true;
        const destScreen = origin.screen === 'start' || origin.screen === 'scenario-select' || origin.screen === 'tutorial'
          ? origin.screen
          : (app.game ? coerceScreenForGame(origin.screen, app.game) : (AUX_SCREENS.includes(origin.screen) ? origin.screen : 'start'));
        s2.screen = VALID_SCREENS.includes(destScreen) && destScreen !== 'resolving' ? destScreen : 'start';
        if (destScreen === 'scenario-select') s2.scenarioStage = origin.scenarioStage || 'cards';
        render({ focusPageTitle: false, preserveScroll: true, preserveDetails: true, suppressAutoFocus: true });
        app.navNavigatingBack = false;
      }
      const ry = origin ? origin.scrollY : 0;
      instantScrollY(ry);
      const findLaunchFocus = () => {
        const origScreen = origin && origin.screen;
        let node = (launchExtra && launchExtra.focusDesc) ? findFocusFromDesc(launchExtra.focusDesc) : null;
        if (!node && returnFocusKey) {
          node = findFocusFromDesc({ focusKey: returnFocusKey });
        }
        if (!node && returnFocusAction) {
          node = findFocusFromDesc({ action: returnFocusAction });
        }
        if (!node || node.getClientRects().length === 0) {
          node = (s2.screen === 'start' ? document.querySelector('[data-action="start-ui-tour"]') : null)
            || Array.from(document.querySelectorAll('.app-topbar [data-action="open-ui-guide"], [data-action="open-ui-guide"]')).find(el => el.getClientRects().length > 0)
            || document.getElementById('page-title')
            || document.getElementById('start-heading');
        }
        if (node && node.getClientRects().length > 0) {
          try { node.focus({ preventScroll: true }); } catch (_e) { /* noop */ }
        }
        void origScreen;
      };
      findLaunchFocus();
      void curChanged;
      setTimeout(() => {
        if (isSiteTourActive()) return;
        instantScrollY(ry);
        findLaunchFocus();
      }, 40);
      announce(reason === 'finish' ? 'Тур по интерфейсу завершён. Вы вернулись на прежнее место.' : 'Тур закрыт. Вы там, где были.');
    },
  });
}

function buildContext() {
  ensureWhatIfPlansPopulatedBeforeRender();
  const screen = VALID_SCREENS.includes(app.session.screen) ? app.session.screen : 'start';
  app.session.screen = screen;
  let model = null;
  if (app.game) {
    try { model = computePlanningModel(app.game, app.rawDraft); } catch (_e) { model = null; }
  }
  const activeDraftSim = model && model.numCheck && model.numCheck.ok && model.sim ? model.sim : null;
  if (activeDraftSim) {
    app.lastValidSim = activeDraftSim;
    app.lastValidSimMonth = app.game.monthIndex;
  }
  const lastValidForThisMonth = app.lastValidSimMonth === (app.game ? app.game.monthIndex : -1) ? app.lastValidSim : null;

  return {
    screen,
    game: app.game,
    cfg: app.game ? app.game.scenarioConfig : null,
    session: { ...app.session, lastValidSim: lastValidForThisMonth },
    settings: app.settings,
    model,
    lastValidSim: lastValidForThisMonth,
    whatIfResult: app.whatIfResult,
    storageInfo: getStorageInfo(),
    saveInfo: app.saveInfo,
    campaignArchive: app.campaignArchive,
    backLabelText: computeBackLabelText(),
  };
}

function renderStandaloneAuxPage(ctx, innerHtml, subtitle, screenNameForNav) {
  const navCtx = { ...ctx, screen: screenNameForNav || ctx.screen };
  return `<a class="skip-link" href="#main-content">Перейти к содержимому</a>
    ${renderSimpleTopbar(navCtx, { subtitle, showHome: Boolean(app.game) })}
    <main class="page-container page-container-wide" id="main-content" tabindex="-1">
      ${innerHtml}
    </main>
    ${renderAppFooter(ctx)}`;
}

function withShell(ctx, innerHtml, opts = {}) {
  return `<a class="skip-link" href="#main-content">Перейти к содержимому</a>${renderGameShell(ctx, innerHtml, opts)}`;
}

function computeMainHtml(ctx) {
  const s = app.session.screen;
  switch (s) {
    case 'start':
    case 'scenario-select':
    case 'tutorial':
      return renderStartAndModesScreen(ctx);

    case 'campaign-summary':
      return renderCampaignSummaryPage(ctx, ctx.model);

    case 'resolving':
      return renderResolvingScreen(ctx);

    default:
      break;
  }

  if (!app.game) {
    // Случай: справочник, настройки, журнал или ошибка открыты без активной партии (например с первого входа).
    if (s === 'glossary') return renderStandaloneAuxPage(ctx, renderGlossaryScreen(ctx), SCREEN_NAMES.glossary, 'glossary');
    if (s === 'settings') return renderStandaloneAuxPage(ctx, renderSettingsScreen(ctx), SCREEN_NAMES.settings, 'settings');
    if (s === 'journal') {
      const jGame = app.savedCampaignGame || null;
      return renderStandaloneAuxPage({ ...ctx, game: jGame, journalCampaign: jGame, screen: 'journal' }, renderJournalScreen({ ...ctx, game: jGame, journalCampaign: jGame, screen: 'journal' }), SCREEN_NAMES.journal, 'journal');
    }
    return renderStandaloneAuxPage(ctx, renderErrorScreen(ctx), SCREEN_NAMES.error, 'error');
  }

  switch (s) {
    case 'month-overview':
      return withShell(ctx, renderMonthOverview(ctx, ctx.model), { busy: app.busy });
    case 'planning':
      return withShell(ctx, renderPlanningScreen(ctx, ctx.model), { busy: app.busy });
    case 'plan-review':
      return withShell(ctx, renderPlanReviewScreen(ctx, ctx.model), { busy: app.busy });
    case 'month-result':
      return withShell(ctx, renderMonthResult(ctx, ctx.model));
    case 'recovery':
      return withShell(ctx, renderRecoveryScreen(ctx));
    case 'campaign-summary':
      return renderCampaignSummaryPage(ctx, ctx.model);
    case 'journal': {
      const jCtx = { ...ctx, journalCampaign: isCampaignGame(app.game) ? app.game : app.savedCampaignGame };
      return withShell(jCtx, renderJournalScreen(jCtx));
    }
    case 'glossary':
      return withShell(ctx, renderGlossaryScreen(ctx));
    case 'settings':
      return withShell(ctx, renderSettingsScreen(ctx));
    case 'error':
      return withShell(ctx, renderErrorScreen(ctx));
    default:
      return withShell(ctx, renderMonthOverview(ctx, ctx.model));
  }
}

/** Снимок открытых <details data-keep-key> и открытых групп результатов, чтобы не закрывались при обновлении. */
function snapshotKeepStates() {
  const map = new Map();
  document.querySelectorAll('details[data-keep-key]').forEach(el => {
    map.set(el.getAttribute('data-keep-key'), el.open);
  });
  return map;
}

function applyKeepStates(map) {
  if (!map || !map.size) return;
  document.querySelectorAll('details[data-keep-key]').forEach(el => {
    const k = el.getAttribute('data-keep-key');
    if (map.has(k)) el.open = map.get(k);
  });
}

let pendingGlossaryScrollId = '';
let pendingGlossaryScrollSectionId = '';

function render(opts = {}) {
  const appRoot = document.getElementById('app');
  if (!appRoot) return;
  const prevScreen = appRoot.getAttribute('data-rendered-screen') || '';
  const keepStates = opts.preserveDetails ? snapshotKeepStates() : null;

  const sNow = app.session;
  const curStageNow = sNow.screen === 'scenario-select' ? (sNow.scenarioStage || 'cards') : 'cards';
  const nextViewKey = viewKeyOf(sNow.screen, curStageNow);
  const viewChanged = Boolean(lastRenderedViewKey && lastRenderedViewKey !== nextViewKey);

  // Полная перерисовка заменяет innerHTML всей страницы — открытая карточка подсказки живёт в document.body
  // и ссылается на старый DOM. Закрываем её ДО замены при любом render(), чтобы не оставалось «висячих» фокусируемых кнопок вне #app:
  hintCtl.close({ restoreFocus: false });

  if (viewChanged && !app.navNavigatingBack) {
    // Возврат «назад» на уже вершинный экран стека поглощает эту вершину вместо добавления дубля (без петель):
    const top = app.navStack.length ? app.navStack[app.navStack.length - 1] : null;
    const topDest = top ? resolveBackDestination(top.screen, top.scenarioStage) : null;
    if (topDest && topDest.viewKey === nextViewKey) {
      app.navStack.pop();
    } else if (lastRenderedStableInfo && isStackableView(lastRenderedStableInfo.screen)) {
      // Не пишем архивный отчёт из журнала как отдельную точку стека:
      if (!lastRenderedStableInfo.reportFromJournal) {
        app.navStack.push({
          screen: lastRenderedStableInfo.screen,
          scenarioStage: lastRenderedStableInfo.scenarioStage || 'cards',
          viewKey: lastRenderedViewKey,
          scrollY: window.scrollY || 0,
          focus: describeFocusEl(document.activeElement),
        });
        if (app.navStack.length > 60) app.navStack.splice(0, app.navStack.length - 60);
      }
    }
  }

  // Сохраняем состояние фокуса, если нужно вернуть в конкретную кнопку/поле:
  const focusKey = opts.focusKey || '';

  try {
    const ctx = buildContext();
    appRoot.innerHTML = computeMainHtml(ctx);
    appRoot.setAttribute('data-rendered-screen', app.session.screen);
    appRoot.setAttribute('data-game-mode', app.game ? (app.game.gameMode || '') : 'none');
    appRoot.setAttribute('data-game-phase', app.game ? (app.game.phase || '') : 'none');
    applySettingsToDocument();
  } catch (err) {
    console.error('Render failed:', err);
    // Безопасный откат на экран ошибки (без падения всей страницы):
    app.session.safeError = {
      title: 'Экран не смог отрисоваться',
      subtitle: 'Прогресс в безопасности — можно продолжить',
      text: 'При показе этого раздела произошла непредвиденная помеха, поэтому показаны уже целостные сохранённые данные. Попробуйте вернуться к стабильному экрану.',
    };
    app.session.screen = 'error';
    try {
      appRoot.innerHTML = computeMainHtml(buildContext());
    } catch (_e2) {
      appRoot.innerHTML = `<main class="page-container" id="main-content" tabindex="-1"><section class="card"><h1>Не удалось отобразить страницу</h1><p>Обновите страницу — сохранённый прогресс хранится отдельно от экрана.</p></main>`;
    }
  }

  const endStage = app.session.screen === 'scenario-select' ? (app.session.scenarioStage || 'cards') : 'cards';
  lastRenderedViewKey = viewKeyOf(app.session.screen, endStage);
  lastRenderedStableInfo = {
    screen: app.session.screen,
    scenarioStage: endStage,
    reportFromJournal: Boolean(app.session.reportFromJournal),
  };

  // Подставляем специфичные классы ошибок на обёртки input при явно показанных ошибках проверки:
  const model = computePlanningModelSafe();
  if (model && (app.session.screen === 'planning' || app.session.screen === 'plan-review')) {
    syncInputInvalidAttrs(model);
  }

  if (!opts.suppressAutoFocus) {
    if (opts.scrollTop || (viewChanged && !opts.preserveScroll)) {
      window.scrollTo(0, 0);
    }

    // Фокус при смене экрана — на заголовок <h1> (логичный фокус по 12.12):
    if (opts.focusPageTitle || (app.session.screen !== prevScreen && !focusKey)) {
      const h1 = document.getElementById('page-title') || document.getElementById('start-heading');
      if (h1) {
        if (!h1.hasAttribute('tabindex')) h1.setAttribute('tabindex', '-1');
        try { h1.focus({ preventScroll: true }); } catch (_e) { h1.focus(); }
        if (viewChanged && !opts.preserveScroll) {
          window.scrollTo(0, 0);
        }
      }
    }

    if (keepStates) applyKeepStates(keepStates);

    decorateTablesForMobile(appRoot);
    if (opts.focusId) {
      const fid = opts.focusId;
      const fel = document.getElementById(fid);
      if (fel) {
        try { fel.scrollIntoView({ block: 'center', behavior: 'auto' }); } catch (_e) { /* noop */ }
        try { fel.focus({ preventScroll: true }); } catch (_e) { fel.focus(); }
        if (isSiteTourActive()) syncSiteTour();
        if (app.modal) renderModalRoot();
        return;
      }
    }
    if (focusKey) {
      restoreFocusTo({ focusKey }, focusKey);
    }
  } else {
    if (keepStates) applyKeepStates(keepStates);
    decorateTablesForMobile(appRoot);
  }

  if (pendingGlossaryScrollId) {
    const gid = pendingGlossaryScrollId;
    pendingGlossaryScrollId = '';
    const el = document.getElementById('g-term-' + gid);
    if (el) {
      setTimeout(() => {
        try { el.scrollIntoView({ block: 'center', behavior: 'auto' }); } catch (_e) { /* noop */ }
        try { el.focus({ preventScroll: true }); } catch (_e) { /* noop */ }
      }, 0);
    }
  }
  if (pendingGlossaryScrollSectionId) {
    const sid = pendingGlossaryScrollSectionId;
    pendingGlossaryScrollSectionId = '';
    const sec = document.getElementById(sid);
    if (sec) {
      setTimeout(() => {
        try { sec.scrollIntoView({ block: 'start', behavior: 'auto' }); } catch (_e) { /* noop */ }
      }, 0);
    }
  }

  // Экран resolving — короткий нейтральный статус, ровно один расчёт на следующем макрозадачном шаге:
  if (app.session.screen === 'resolving' && app.busy) {
    const token = app.execToken;
    setTimeout(() => runExecutionStep(token), 45);
  }

  if (app.modal) renderModalRoot();
  if (isSiteTourActive()) syncSiteTour();
}

function computePlanningModelSafe() {
  try { return currentModel(); } catch (_e) { return null; }
}

function syncInputInvalidAttrs(model) {
  for (const k of NUMERIC_DRAFT_KEYS) {
    const input = document.querySelector(`input[data-plan-field="${k}"]`);
    if (!input) continue;
    const wrap = input.closest('.form-field');
    const val = app.rawDraft[k];
    const parsed = parseNumberInput(val);
    const activeField = document.activeElement === input && !app.session.touchedAllFields;
    const fieldHardErr = (model.check.errors || []).some(e => e.field === k);
    const invalid = (parsed.status !== 'valid' || fieldHardErr) && (app.session.touchedAllFields || !activeField);
    if (wrap) {
      if (invalid) wrap.classList.add('has-error');
      else if (parsed.status === 'valid') wrap.classList.remove('has-error');
      wrap.classList.toggle('is-modified', String(val) !== String(defaultRawDraft(app.game)[k]));
    }
    if (invalid) input.setAttribute('aria-invalid', 'true');
    else input.setAttribute('aria-invalid', 'false');
  }
}

/**
 * Живое обновление экрана планирования при наборе текста: НИКОГДА не трогает сам <input data-plan-field>,
 * поэтому каретка, клавиатура мобильного и позиция текста остаются на месте!
 */
function refreshPlanningRegions() {
  if (!app.game || (app.session.screen !== 'planning' && app.session.screen !== 'plan-review')) return;
  ensureDraftForCurrentMonth();
  const model = computePlanningModel(app.game, app.rawDraft);
  const ctx = buildContext();

  // Слот «План сейчас»:
  const pn = document.getElementById('plan-now-body');
  if (pn) pn.innerHTML = renderPlanNowBody(ctx, model);

  const mfb = document.getElementById('mobile-forecast-body');
  if (mfb) mfb.innerHTML = renderMobileForecastBody(ctx, model);

  // Лимиты полосы и специальные блоки месяца (m3/m4/m5/m6) и спрос:
  const stg = document.getElementById('plan-stage-support');
  if (stg) stg.innerHTML = renderStageSupportHtml(model);

  const msgR = document.getElementById('plan-messages-region');
  if (msgR) msgR.innerHTML = renderPlanMessagesRegion(model, { compact: false });

  for (const k of NUMERIC_DRAFT_KEYS) {
    const statusEl = document.querySelector(`[data-field-status="${k}"]`);
    const input = document.querySelector(`input[data-plan-field="${k}"]`);
    if (statusEl) {
      const activeNow = input && document.activeElement === input;
      const errs = (model.check.errors || []).filter(e => e.field === k);
      const warns = (model.check.warnings || []).filter(e => e.field === k);
      const parsed = parseNumberInput(app.rawDraft[k]);
      if (parsed.status !== 'valid' && activeNow && !app.session.touchedAllFields) {
        // Мягкая спокойная подсказка во время печати — без красного флага «Ошибка» (12.13):
        statusEl.innerHTML = `<p class="field-live-note">Пока в поле незаконченный ввод — пустая строка и «−» не считаются нулём. Допишите число — прогноз сразу обновится. Если уйдёте из поля без числа, подсказка останется под полем.</p>`;
      } else {
        statusEl.innerHTML = renderSingleFieldStatusHtml(k, model, model.check.errors || [], model.check.warnings || []);
      }
      void errs; void warns;
    }
    if (input) {
      const headEl = document.querySelector(`[data-field-wrap="${k}"] .pf-head`);
    if (headEl) {
      const hasTag = Boolean(headEl.querySelector('.modified-tag'));
      const def = defaultRawDraft(app.game);
      const modifiedNow = String(app.rawDraft[k]) !== String(def[k]);
      if (modifiedNow && !hasTag) {
        const sp = document.createElement('span');
        sp.className = 'modified-tag';
        sp.textContent = 'изменено';
        headEl.appendChild(sp);
      } else if (!modifiedNow && hasTag) {
        const sp2 = headEl.querySelector('.modified-tag');
        if (sp2) sp2.remove();
      }
    }
    }
  }
  syncInputInvalidAttrs(model);

  if (app.session.screen === 'plan-review') {
    // В режиме проверки полного экрана проще и надёжнее полностью перерисовать экран проверки (при клике по кнопке фикса это и происходит отдельно).
    const keep = snapshotKeepStates();
    const ctxFull = buildContext();
    const freshM = computePlanningModel(app.game, app.rawDraft);
    appRootReplaceInnerOnly(withShell(ctxFull, renderPlanReviewScreen(ctxFull, freshM)));
    applyKeepStates(keep);
  }
}

function appRootReplaceInnerOnly(html) {
  hintCtl.close({ restoreFocus: false });
  const appRoot = document.getElementById('app');
  if (appRoot) appRoot.innerHTML = html;
  if (isSiteTourActive()) syncSiteTour();
}

function refreshRecoveryCard(optionId) {
  if (!app.game || app.session.screen !== 'recovery') return;
  const cfg = app.game.scenarioConfig;
  const options = listRecoveryOptions(app.game, cfg);
  const o = options.find(x => x.id === optionId);
  if (!o) return;
  const spec = o.inputSpec || null;
  let params = {};
  let parsedOk = true;
  let parseMsg = '';
  if (spec) {
    const raw = app.session.recoveryInputs[optionId] !== undefined
      ? app.session.recoveryInputs[optionId]
      : (o.preview ? (spec.field === 'amount' ? o.preview.suggestedAmount : o.preview.suggestedQty) : 0);
    const parsed = parseNumberInput(raw);
    if (parsed.status !== 'valid') {
      parsedOk = false;
      parseMsg = parsed.message || 'Введите законченное число';
    } else {
      params = { [spec.field]: parsed.value };
    }
  }
  const pvBox = document.getElementById(`rec-preview-${optionId}`);
  let pv = null;
  if (parsedOk) {
    try { pv = previewRecoveryOption(app.game, optionId, params, cfg); } catch (_e) { pv = null; }
  }
  const pvOk = Boolean(pv && pv.ok);
  if (pvBox) {
    if (!parsedOk) {
      pvBox.innerHTML = `<p class="small-text text-err"><strong>Ожидаем ввод:</strong> ${esc(parseMsg)}</p><p class="small-text muted">${esc(o.costText || '')}</p>`;
    } else {
      const pvText = pv && pv.summaryText ? pv.summaryText : o.summaryText || '';
      const pvCost = pv && pv.costText ? pv.costText : o.costText || '';
      const pvReason = pv && pv.reason ? pv.reason : '';
      pvBox.innerHTML = `
        ${pvText ? `<p class="small-text"><strong>Что будет:</strong> ${esc(cleanMd(pvText))}</p>` : ''}
        ${pvReason ? `<p class="small-text text-err"><strong>Причина недоступности:</strong> ${esc(cleanMd(pvReason))}</p>` : ''}
        ${pvCost ? `<p class="small-text muted"><strong>Цена варианта:</strong> ${esc(cleanMd(pvCost))}</p>` : ''}
      `;
    }
  }
  const btn = document.querySelector(`button[data-action="apply-recovery"][data-option-id="${optionId}"]`);
  if (btn) {
    const can = Boolean(o.available) && parsedOk && pvOk;
    if (can) { btn.removeAttribute('disabled'); btn.removeAttribute('aria-disabled'); }
    else { btn.setAttribute('disabled', ''); btn.setAttribute('aria-disabled', 'true'); }
  }
}

// ------------------------------------------------------------
// Мягкий локальный звук интерфейса (по умолчанию ВЫКЛЮЧЕН!)
// ------------------------------------------------------------

function playCompletionSoundIfEnabled() {
  if (!app.settings.soundEnabled) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!app.audioCtx) app.audioCtx = new Ctx();
    const ctxA = app.audioCtx;
    if (ctxA.state === 'suspended') ctxA.resume();
    const now = ctxA.currentTime;
    const osc = ctxA.createOscillator();
    const gain = ctxA.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(523.25, now);
    osc.frequency.setValueAtTime(659.25, now + 0.08);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.06, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
    osc.connect(gain);
    gain.connect(ctxA.destination);
    osc.start(now);
    osc.stop(now + 0.25);
  } catch (_e) { /* если звук в системе запрещён — игра идёт тихо */ }
}

function announce(text) {
  let lr = document.getElementById('live-region');
  if (!lr) {
    lr = document.createElement('div');
    lr.id = 'live-region';
    lr.className = 'sr-only';
    lr.setAttribute('aria-live', 'polite');
    lr.setAttribute('aria-atomic', 'true');
    document.body.appendChild(lr);
  }
  lr.textContent = '';
  setTimeout(() => { lr.textContent = String(text || ''); }, 20);
}

// ------------------------------------------------------------
// Ровно один executeMonth: переход resolving и защита от даблклика
// ------------------------------------------------------------

function beginMonthExecution() {
  if (!app.game || app.busy) return;
  const g = app.game;
  const m = g.monthIndex || 1;
  if (app.session.screen !== 'plan-review' && app.session.screen !== 'planning') return;
  if (g.phase === 'recovery' || g.phase === 'result' || g.phase === 'campaign-summary' || (g.completedMonthIndices || []).includes(m)) {
    closeModal({ restoreFocus: false });
    app.session.screen = phaseDefaultScreen(g);
    render({ focusPageTitle: true });
    announce('Этот месяц уже завершён — повторное проведение не запускается.');
    return;
  }
  const model = computePlanningModel(app.game, app.rawDraft);
  if (!model.numCheck.ok || !model.check.ok) {
    closeModal({ restoreFocus: false });
    app.session.touchedAllFields = true;
    app.session.screen = 'plan-review';
    render({ focusPageTitle: true });
    announce('План не рассчитан, поэтому деньги не изменены: исправьте блокирующие ошибки в списке.');
    return;
  }

  app.busy = true;
  app.execToken += 1;
  closeModal({ restoreFocus: false });
  app.session.screen = 'resolving';
  // Сохранение посреди расчёта НЕ вызывается. Если закрыть вкладку сейчас — перезагрузка откроет последний целостный сейв до хода (S.1).
  render();
}

function runExecutionStep(token) {
  if (!app.busy || token !== app.execToken || app.session.screen !== 'resolving') return;
  const g = app.game;
  const m = g ? g.monthIndex : 1;
  try {
    if (!g) throw new Error('NO_GAME');
    // Проверка до вызова executeMonth — дубль хода невозможен:
    if ((g.completedMonthIndices || []).includes(m) || g.phase === 'result' || g.phase === 'recovery' || g.phase === 'campaign-summary') {
      app.busy = false;
      app.session.screen = phaseDefaultScreen(g);
      render({ focusPageTitle: true });
      return;
    }
    const model = computePlanningModel(g, app.rawDraft);
    if (!model.numCheck.ok || !model.check.ok) {
      app.busy = false;
      app.session.touchedAllFields = true;
      app.session.screen = 'plan-review';
      render({ focusPageTitle: true });
      return;
    }

    // Передаём движку полностью согласованный числовой план — ровно тот, что в model.plan и model.sim.
    // Никакого дальнейшего вызова executeMonth для этого месяца не будет (внутри движка ещё свой resolvedTurnIds/completedMonthIndices guard).
    const cleanPlan = {
      ...model.plan,
      takeLoan: Boolean(model.plan.takeLoan),
      loanSeparateConfirmationHandled: Boolean(app.rawDraft.loanSeparateConfirmationHandled),
    };

    const out = executeMonth(g, cleanPlan, g.scenarioConfig, { turnId: `turn-${g.monthIndex}-${g.gameId || 'lumen'}-m${g.monthIndex}` });
    // С этого момента ход целостно посчитан: записываем новый game и фазу:
    app.game = out.nextGame;
    app.savedCampaignGame = isCampaignGame(app.game) ? app.game : app.savedCampaignGame;
    app.draftMonth = app.game.monthIndex;
    app.busy = false;
    app.session.viewingReportMonth = null;
    app.session.reportFromJournal = false;
    app.session.touchedAllFields = false;
    app.lastValidSim = null;
    app.lastValidSimMonth = -1;

    // Сохраняем ТОЛЬКО целостный результат в фазе result/recovery (не для песочницы!):
    saveCampaignNow('after-complete-turn');

    app.session.screen = 'month-result';
    playCompletionSoundIfEnabled();
    announce(`Месяц ${m} завершён. Показан фактический результат.`);
    render({ focusPageTitle: true, scrollTop: true });
  } catch (err) {
    app.busy = false;
    if (err && (err.code === 'TURN_ALREADY_COMPLETED' || err.code === 'INVALID_PLAN' || err.code === 'RECOVERY_STILL_OPEN')) {
      // Восстанавливаемся по целостному снимку из хранилища или текущему неподменённому game:
      refreshSaveMeta();
      if (err.code === 'TURN_ALREADY_COMPLETED' && app.saveInfo.status === 'valid') {
        app.game = deepClone(app.saveInfo.envelope.game);
      }
      app.session.screen = err.code === 'INVALID_PLAN' ? 'plan-review' : phaseDefaultScreen(app.game);
      render({ focusPageTitle: true });
      announce('План не рассчитан повторно, поэтому деньги не изменены.');
      return;
    }
    console.error('executeMonth failed:', err);
    // S.3: при технической ошибке восстанавливаем состояние по снимку ДО хода (app.game не изменялся до успешного возврата из executeMonth — domain использует clone(gameInput)!):
    showSafeError(
      'План не рассчитан, поэтому деньги не изменены',
      'В момент расчёта произошла техническая помеха. Мы вернули состояние до хода: сыгранные раньше месяцы и введённые вами значения плана сохранены. Попробуйте открыть план и завершить месяц ещё раз.',
      'planning'
    );
  }
}

function advanceToNextMonth() {
  if (!app.game) return;
  try {
    const out = advanceAfterMonthResult(app.game, app.game.scenarioConfig);
    app.game = out.nextGame;
    app.draftMonth = app.game.monthIndex;
    app.rawDraft = defaultRawDraft(app.game);
    app.draftDirtyMonth[app.game.monthIndex] = false;
    app.lastValidSim = null;
    app.lastValidSimMonth = app.game.monthIndex;
    app.whatIfResult = null;
    app.session.lastWhatIfResult = null;
    app.session.whatifPlans = null;
    app.session.viewingReportMonth = null;
    app.session.reportFromJournal = false;
    app.session.touchedAllFields = false;
    app.session.reportFromJournal = false;
    app.session.viewingReportMonth = null;
    app.session.recoveryInputs = {};
    app.session.recoveryLog = [];
    app.session.loanCostAnswer = '';
    app.navStack = [];

    if (out.becameSummary || app.game.phase === 'campaign-summary') {
      if (isSandboxGame(app.game)) {
        // Страховка: в песочнице при завершении последнего месяца показываем его отчёт с кнопками перезапуска:
        app.session.screen = 'month-result';
      } else {
        app.session.screen = 'campaign-summary';
        saveCampaignNow('campaign-summary');
      }
    } else {
      app.session.screen = 'month-overview';
      primeValidSim();
      if (isCampaignGame(app.game)) saveCampaignNow('advance-to-next-month');
    }
    render({ focusPageTitle: true, scrollTop: true });
  } catch (err) {
    if (err && err.code === 'RECOVERY_STILL_OPEN') {
      app.session.screen = 'recovery';
      render({ focusPageTitle: true });
      announce('Сначала завершите шаг восстановления на экране «Восстановление».');
      return;
    }
    console.error('advance failed', err);
    showSafeError('Не удалось перейти к следующему месяцу', 'Ход текущего месяца не изменён. Откройте экран результата и попробуйте перейти дальше ещё раз.', 'month-result');
  }
}

// ------------------------------------------------------------
// Вспомогательные переходы («returnTo» без потери плана и прокрутки)
// ------------------------------------------------------------

function goAux(targetScreen, opts = {}) {
  if (!AUX_SCREENS.includes(targetScreen)) return;
  const cur = app.session.screen;
  if (!AUX_SCREENS.includes(cur)) {
    app.session.returnTo = cur;
    app.session.returnScroll = window.scrollY || 0;
  }
  if (opts.focusKey) app.session.returnFocusKey = opts.focusKey;
  if (targetScreen !== 'glossary') {
    app.session.glossaryFocusTermId = '';
  }
  app.session.screen = targetScreen;
  saveBetweenMonthsIfSafe();
  render({ focusPageTitle: true, scrollTop: true });
}

function returnFromAux() {
  applyLocalBack({ announceBack: true });
}

// ------------------------------------------------------------
// Графики журнала: клик/касание и клавиатура (Enter/Space) -> текстовое значение
// ------------------------------------------------------------

function journalPointsForKey(key) {
  let gameForJournal = app.game;
  if (isSandboxGame(app.game)) gameForJournal = app.savedCampaignGame || null;
  const reports = (gameForJournal && Array.isArray(gameForJournal.monthReports)) ? gameForJournal.monthReports : [];
  const metricName = key === 'cash' ? 'деньги на счету на конец месяца' : key === 'revenue' ? 'выручка от продаж' : key === 'net' ? 'чистый результат периода' : 'основной долг по займам';
  const field = key === 'cash' ? 'cashEnd' : key === 'revenue' ? 'revenue' : key === 'net' ? 'netResult' : 'principalDebtEnd';
  return reports.map(r => {
    const m = (r.input && r.input.monthIndex) || 1;
    return {
      value: Number(r.totals ? r.totals[field] : 0) || 0,
      label: `Месяц ${m}`,
      shortLabel: `М${m}`,
      fullLabel: `Месяц ${m} — ${metricName}`,
    };
  });
}

function activateChartPoint(pointEl) {
  const chartId = pointEl.getAttribute('data-chart') || '';
  const idx = Number(pointEl.getAttribute('data-idx'));
  const pts = journalPointsForKey(chartId);
  const p = pts[idx];
  const outBox = document.getElementById('chart-readout-' + chartId);
  if (outBox && p) {
    outBox.innerHTML = `<span class="point-readout-pill">${esc(formatPointReadout(p))}</span>`;
    outBox.setAttribute('data-selected-point', String(idx));
  }
  document.querySelectorAll(`.chart-point[data-chart="${chartId}"]`).forEach(g => g.classList.remove('is-selected-point'));
  pointEl.classList.add('is-selected-point');
}

// ------------------------------------------------------------
// Подбор термина справочника по открытию (open-term)
// ------------------------------------------------------------

function findGlossaryTerm(termStr) {
  const raw = String(termStr || '').trim();
  if (!raw) return null;
  const low = raw.toLowerCase();
  const byExact = GLOSSARY_TERMS.find(t => t.term.toLowerCase() === low);
  if (byExact) return byExact;

  const aliases = [
    [/постоянн(ые|ых) расход/i, 'Фиксированные расходы'],
    [/ближайш(ий|его) плат/i, 'Ликвидность'],
    [/чист(ый|ого) результат|прибыл/i, 'Прибыль'],
    [/займ|кредит/i, 'Основной долг'],
    [/склад.*сырь|сырьё/i, 'Запас'],
    [/готов(ые|ый).*ламп/i, 'Запас'],
    [/эффект рекламы|реклам/i, 'Спрос'],
    [/себестоимост/i, 'Себестоимость'],
    [/репутац/i, 'Баланс'],
  ];
  for (const [re, termName] of aliases) {
    if (re.test(low)) {
      const f = GLOSSARY_TERMS.find(t => t.term === termName);
      if (f) return f;
    }
  }
  const byInclude = GLOSSARY_TERMS.find(t => low.includes(t.term.toLowerCase()) || t.term.toLowerCase().includes(low));
  if (byInclude) return byInclude;
  // Последняя попытка — поиск термина в определении/примере:
  return GLOSSARY_TERMS.find(t => `${t.term} ${t.definition} ${t.example}`.toLowerCase().includes(low.slice(0, Math.min(12, low.length)).trim())) || null;
}

function handleOpenTerm(rawTerm) {
  const t = findGlossaryTerm(rawTerm);
  if (t) {
    goAux('glossary', {});
    app.session.glossarySearch = '';
    app.session.glossaryFocusTermId = t.id;
    pendingGlossaryScrollId = t.id;
    // Мгновенная перерисовка справочника с нужной карточкой:
    render();
    return;
  }
  // Если термин не нашли среди C, но это понятное название (например «Качество», «Цена») — ищем поиском по описанию, либо показываем модалку:
  const knownFallback = findGlossaryTerm(String(rawTerm).split(' ')[0]);
  if (knownFallback) {
    handleOpenTerm(knownFallback.term);
    return;
  }
  openModal({
    type: 'term-info',
    html: buildInfoModalHtml(
      `Подсказка: «${esc(rawTerm || 'показатель')}»`,
      `<p class="small-text">Этот термин связан с общими показателями мастерской — деньгами на счету, выручкой, прибылью, запасами на складе, резервом и обязательствами перед поставщиками и банком. Все 22 основных термина с полными определениями, числовыми примерами и 12 карточками понятий собраны в разделе «Справочник».</p>`,
    ),
  });
}

// ------------------------------------------------------------
// Обработчики ВСЕХ data-action кнопок
// ------------------------------------------------------------

function handleAction(action, el, ev) {
  const s = app.session;
  const game = app.game;
  const cfg = game ? game.scenarioConfig : null;

  switch (action) {
    // ---------------- Старт, выбор сценария, вводные экраны ----------------
    case 'new-game-main':
      s.scenarioStage = 'cards';
      s.screen = 'scenario-select';
      render({ focusPageTitle: true, scrollTop: true });
      return;

    case 'go-scenario-select':
      s.scenarioStage = 'cards';
      s.screen = 'scenario-select';
      render({ focusPageTitle: true, scrollTop: true });
      return;

    case 'back-to-scenario-cards':
      s.scenarioStage = 'cards';
      s.screen = 'scenario-select';
      render({ focusPageTitle: true, scrollTop: true });
      return;

    case 'start-tutorial-mode':
    case 'pick-tutorial':
      s.tutorialFixedDemand = Boolean(s.tutorialFixedDemand || app.settings.tutorialFixedDemand);
      s.screen = 'tutorial';
      render({ focusPageTitle: true, scrollTop: true });
      return;

    case 'confirm-start-tutorial':
      if (hasExistingCampaignToReplace()) openNewGameConfirmModal('tutorial');
      else launchCampaignNow('tutorial', 'default');
      return;

    case 'request-campaign-start': {
      const modeKey = el.getAttribute('data-mode') || 'standard';
      requestLaunchCampaign(modeKey);
      return;
    }

    case 'open-challenge-intro':
      s.scenarioStage = 'challenge-intro';
      s.screen = 'scenario-select';
      render({ focusPageTitle: true, scrollTop: true });
      return;

    case 'open-sandbox-setup':
    case 'go-sandbox-setup':
      s.scenarioStage = 'sandbox';
      s.screen = 'scenario-select';
      render({ focusPageTitle: true, scrollTop: true });
      return;

    case 'open-sandbox-from-start':
    case 'open-sandbox-from-challenge':
    case 'summary-open-sandbox':
      s.scenarioStage = 'sandbox';
      s.screen = 'scenario-select';
      render({ focusPageTitle: true, scrollTop: true });
      return;

    case 'set-sandbox-events-mode':
      if (!s.sandboxRaw) s.sandboxRaw = { ...SANDBOX_DEFAULTS };
      s.sandboxRaw.eventsMode = el.getAttribute('data-value') || 'fixed';
      render({ preserveDetails: true, preserveScroll: true });
      return;

    case 'reset-sandbox-form':
      openModal({
        type: 'confirm-reset-sb',
        html: buildSimpleConfirmHtml('Вернуть параметры песочницы по умолчанию?', 'Текущие значения в форме параметров будут заменены стандартными. Сохранённая кампания в браузере при этом не меняется.', 'Да, вернуть стандартные параметры', 'confirm-reset-sandbox-form'),
      });
      return;

    case 'confirm-reset-sandbox-form':
      s.sandboxRaw = { ...SANDBOX_DEFAULTS };
      closeModal({ restoreFocus: false });
      s.scenarioStage = 'sandbox';
      s.screen = 'scenario-select';
      render({ focusPageTitle: true, scrollTop: true });
      announce('Параметры песочницы возвращены к стандартным.');
      return;

    case 'start-sandbox-submit':
      launchSandboxNow();
      return;

    case 'restart-sandbox-direct':
      try {
        const ng = restartSandboxWithSameSettings(game);
        app.game = ng;
        app.draftMonth = ng.monthIndex;
        app.rawDraft = defaultRawDraft(ng);
        app.lastValidSim = null;
        app.lastValidSimMonth = ng.monthIndex;
        primeValidSim();
        s.viewingReportMonth = null;
        s.screen = 'month-overview';
        render({ focusPageTitle: true, scrollTop: true });
        announce('Песочница перезапущена с теми же настройками.');
      } catch (err) {
        console.error(err);
        goOpenSandboxSetupSafe();
      }
      return;

    case 'continue-save':
      continueFromSaved();
      return;

    case 'go-start-plain':
    case 'go-start-menu':
      if (game && isCampaignGame(game) && VALID_GAME_PHASES.includes(game.phase) && !s.viewingReportMonth) {
        saveCampaignNow('go-to-start');
      }
      closeModal({ restoreFocus: false });
      app.navStack = [];
      s.screen = 'start';
      render({ focusPageTitle: true, scrollTop: true });
      return;

    case 'go-campaign-summary':
      if (game && isCampaignGame(game)) {
        if (game.phase !== 'campaign-summary') {
          try { advanceToNextMonth(); } catch (_e) { s.screen = 'campaign-summary'; render({ focusPageTitle: true }); }
          return;
        }
      }
      s.screen = 'campaign-summary';
      render({ focusPageTitle: true, scrollTop: true });
      return;

    // ---------------- Оболочка, навигация, журнал/справочник/настройки ----------------
    case 'nav-overview':
    case 'nav-overview-safe':
      if (!game) { goScenarioFallbackFromNoGame(); return; }
      s.reportFromJournal = false;
      s.viewingReportMonth = null;
      if (game.phase === 'campaign-summary') {
        s.viewingReportMonth = null;
        s.screen = 'campaign-summary';
      } else {
        s.viewingReportMonth = null;
        s.screen = 'month-overview';
      }
      render({ focusPageTitle: true });
      return;

    case 'nav-plan':
      handleGoPlanning();
      return;

    case 'go-planning':
      handleGoPlanning();
      return;

    case 'cancel-draft-to-overview':
      if (game) {
        const ovEntry = Array.from(app.navStack).reverse().find(e => e && e.screen === 'month-overview');
        const ovY = ovEntry ? (Number(ovEntry.scrollY) || 0) : 0;
        s.screen = game.phase === 'recovery' ? 'recovery' : 'month-overview';
        app.navNavigatingBack = true;
        render({ focusPageTitle: false, preserveScroll: true, preserveDetails: true, suppressAutoFocus: true });
        app.navNavigatingBack = false;
        instantScrollY(s.screen === 'month-overview' ? ovY : 0);
        const ovH = document.getElementById('page-title');
        if (ovH) { try { ovH.focus({ preventScroll: true }); } catch (_e) { /* noop */ } }
        saveBetweenMonthsIfSafe();
      }
      return;

    case 'nav-glossary':
      goAux('glossary');
      return;

    case 'go-nav-return': {
      const target = el.getAttribute('data-target') || '';
      if (target === 'journal') goAux('journal');
      else if (target === 'glossary') goAux('glossary');
      else if (target === 'plan') handleGoPlanning();
      else if (target === 'overview') handleAction('nav-overview', el, ev);
      else goAux('journal');
      return;
    }

    case 'open-glossary-start':
      goAux('glossary', { focusKey: 'start-top-gloss' });
      return;

    case 'open-settings':
    case 'open-settings-start':
      goAux('settings');
      return;

    case 'nav-journal':
      goAux('journal');
      return;

    case 'summary-open-journal':
      goAux('journal');
      return;

    case 'return-from-aux':
      returnFromAux();
      return;

    case 'app-back':
      applyLocalBack({ announceBack: true });
      return;

    case 'show-context-hint': {
      const hk = el.getAttribute('data-hint-key') || '';
      if (hintCtl.isOpen() && hintCtl.getKey() === hk) hintCtl.close({ restoreFocus: true });
      else hintCtl.open(hk, el);
      return;
    }

    case 'close-context-hint':
      hintCtl.close({ restoreFocus: true });
      return;

    case 'toggle-hint-highlight-mode': {
      app.settings.highlightHints = !(app.settings.highlightHints !== false);
      writeInterfaceSettings(app.settings);
      applySettingsToDocument();
      const fk = el.getAttribute('data-focus-key') || '';
      render({ focusPageTitle: false, preserveScroll: true, suppressAutoFocus: true });
      const nextBtn = (fk && document.querySelector(`[data-focus-key="${CSS.escape(fk)}"]`)) || document.querySelector('[data-action="toggle-hint-highlight-mode"]');
      if (nextBtn) try { nextBtn.focus({ preventScroll: true }); } catch (_e) { /* noop */ }
      announce(app.settings.highlightHints !== false ? 'Подсветка пояснений и подсказок включена.' : 'Подсветка пояснений и подсказок выключена.');
      return;
    }

    case 'open-ui-guide':
      openModal({ type: 'ui-guide', html: buildUiGuideModalHtml(), wide: true });
      return;

    case 'start-ui-tour':
      if (isSiteTourActive()) stopSiteTour('restart');
      launchTourByKind('site', el);
      return;

    case 'start-ui-tour-game':
      if (isSiteTourActive()) stopSiteTour('restart');
      launchTourByKind(app.game ? 'game' : 'site', el);
      return;

    case 'start-ui-tour-from-guide': {
      const originFd = app.modalReturnFocus ? { ...app.modalReturnFocus } : null;
      closeModal({ restoreFocus: false });
      if (isSiteTourActive()) stopSiteTour('restart');
      const s = app.session;
      const inGameLike = Boolean(app.game) && !['start', 'scenario-select', 'tutorial'].includes(s.screen);
      launchTourByKind(inGameLike ? 'game' : 'site', el, { focusDesc: originFd });
      return;
    }

    case 'open-term':
      handleOpenTerm(el.getAttribute('data-term') || '');
      return;

    case 'open-detailed-rules':
      openModal({ type: 'rules', html: buildRulesModalHtml(cfg || game?.scenarioConfig || (game && game.scenarioConfig) || defaultCfgForRules()), wide: true });
      return;

    case 'open-step-help':
      openModal({ type: 'step-help', html: buildStepHelpHtml(el.getAttribute('data-step-id') || ''), wide: false });
      return;

    case 'open-loan-schedule-preview':
      if (game && cfg) openModal({ type: 'loan-schedule', html: buildLoanSchedulePreviewHtml(game, cfg), wide: true });
      return;

    case 'open-calc-preview': {
      const m = computePlanningModelSafe();
      openModal({ type: 'calc-preview', html: buildCalcPreviewHtml(m), wide: true });
      return;
    }

    case 'modal-go-glossary':
      closeModal({ restoreFocus: false });
      goAux('glossary');
      return;

    case 'open-concept-cards-in-glossary':
      goAux('glossary');
      pendingGlossaryScrollSectionId = 'g-sec-concepts';
      s.glossarySearch = '';
      s.glossaryFocusTermId = '';
      render();
      return;

    case 'g-jump': {
      const secId = el.getAttribute('data-section-id') || '';
      const sec = document.getElementById(secId);
      if (sec) {
        try { sec.scrollIntoView({ block: 'start', behavior: app.settings.reduceMotion ? 'auto' : 'smooth' }); } catch (_e) { sec.scrollIntoView(); }
      }
      return;
    }

    case 'clear-glossary-search':
      s.glossarySearch = '';
      s.glossaryFocusTermId = '';
      render({ preserveDetails: true });
      {
        const inp = document.getElementById('glossary-search');
        if (inp) inp.focus();
      }
      return;

    // ---------------- План, поля и проверка ----------------
    case 'go-review':
      if (game && (game.phase === 'recovery' || game.phase === 'result' || game.phase === 'campaign-summary' || (game.completedMonthIndices || []).includes(game.monthIndex))) {
        s.screen = phaseDefaultScreen(game);
        render({ focusPageTitle: true });
        return;
      }
      s.touchedAllFields = true;
      s.screen = 'plan-review';
      render({ focusPageTitle: true, scrollTop: true });
      return;

    case 'apply-fix': {
      const field = el.getAttribute('data-field') || '';
      const value = el.getAttribute('data-value');
      if (!field || value === null || !game) return;
      if (!app.rawDraft) ensureDraftForCurrentMonth();
      if (NUMERIC_DRAFT_KEYS.includes(field)) app.rawDraft[field] = String(value);
      else if (field === 'maintenance' || field === 'training') app.rawDraft[field] = Number(value) || 0;
      else app.rawDraft[field] = value;
      app.draftDirtyMonth[game.monthIndex] = true;
      saveBetweenMonthsIfSafe();
      if (s.screen === 'planning') {
        render({ focusPageTitle: false, preserveDetails: true, preserveScroll: true });
        restoreFocusTo({ id: 'pf-' + field }, '');
        announce('Значение плана исправлено автоматически. Проверьте изменённое поле.');
      } else {
        render({ focusPageTitle: false, preserveDetails: true, preserveScroll: true });
        const nextFixBtn = document.querySelector('button[data-action="apply-fix"]:not([disabled])');
        if (nextFixBtn) {
          try { nextFixBtn.focus({ preventScroll: true }); } catch (_e) { nextFixBtn.focus(); }
        } else {
          restoreFocusTo({ id: 'page-title' }, '');
        }
        announce('Значение плана исправлено автоматически.');
      }
      return;
    }

    case 'go-field-in-plan': {
      const field = el.getAttribute('data-field') || 'price';
      if (!game) return;
      if (game.phase === 'result' || game.phase === 'recovery' || game.phase === 'campaign-summary' || (game.completedMonthIndices || []).includes(game.monthIndex)) {
        s.screen = phaseDefaultScreen(game);
        render({ focusPageTitle: true });
        return;
      }
      s.screen = 'planning';
      render({ focusPageTitle: false });
      const inp = document.getElementById('pf-' + field) || document.querySelector(`[name="${CSS.escape(field)}"]`);
      if (inp) {
        try { inp.scrollIntoView({ block: 'center' }); } catch (_e) { /* noop */ }
        try { inp.focus({ preventScroll: true }); } catch (_e) { inp.focus(); }
      }
      return;
    }

    case 'step-plan-field': {
      if (!game || !app.rawDraft) return;
      const field = el.getAttribute('data-field') || '';
      if (!NUMERIC_DRAFT_KEYS.includes(field)) return;
      const model = computePlanningModelSafe();
      const spec = getNumericFieldSpec(field, model);
      const dir = Number(el.getAttribute('data-dir')) >= 0 ? 1 : -1;
      const parsed = parseNumberInput(app.rawDraft[field]);
      let cur = parsed.status === 'valid' ? parsed.value : 0;
      let nextVal = cur + dir * (spec.step || 1);
      const minV = spec.buttonMin !== undefined ? Number(spec.buttonMin) : 0;
      if (nextVal < minV) nextVal = minV;
      if (spec.buttonMax !== undefined && nextVal > Number(spec.buttonMax)) {
        // Для production ограничение кнопки — мощность, чтобы «+» не уводило в явно невозможное без предупреждения:
        nextVal = Number(spec.buttonMax);
      }
      if (field === 'production' || field === 'purchaseRaw') nextVal = Math.round(nextVal);
      else nextVal = Math.round(nextVal * 100) / 100;
      app.rawDraft[field] = String(nextVal);
      app.draftDirtyMonth[game.monthIndex] = true;
      const inp = document.querySelector(`input[data-plan-field="${field}"]`);
      if (inp) inp.value = app.rawDraft[field];
      refreshPlanningRegions();
      saveBetweenMonthsIfSafe();
      return;
    }

    case 'apply-ads-budget':
      if (!game) return;
      app.rawDraft.ads = String(el.getAttribute('data-budget') || '0');
      app.draftDirtyMonth[game.monthIndex] = true;
      {
        const inp = document.querySelector('input[data-plan-field="ads"]');
        if (inp) inp.value = app.rawDraft.ads;
      }
      refreshPlanningRegions();
      return;

    case 'set-tool-choice': {
      if (!game) return;
      const field = el.getAttribute('data-field') || 'maintenance';
      const val = Number(el.getAttribute('data-value')) || 0;
      if (el.hasAttribute('disabled')) return;
      app.rawDraft[field] = val;
      app.draftDirtyMonth[game.monthIndex] = true;
      render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
      restoreFocusTo({ focusKey: `maint-${field === 'training' ? (val > 0 ? 'cost' : '0') : (val > 0 ? 'cost' : '0')}` }, '');
      // Более точное восстановление фокуса на нажатой кнопке:
      const btn = document.querySelector(`button[data-action="set-tool-choice"][data-field="${field}"][data-value="${val}"]`);
      if (btn) try { btn.focus({ preventScroll: true }); } catch (_e) { /* noop */ }
      return;
    }

    case 'set-take-loan': {
      if (!game || el.hasAttribute('disabled')) return;
      const take = el.getAttribute('data-value') === '1';
      app.rawDraft.takeLoan = take;
      app.rawDraft.loanSeparateConfirmationHandled = false; // отдельное окно займа откроется при «Завершить месяц»
      app.draftDirtyMonth[game.monthIndex] = true;
      render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
      const btn = document.querySelector(`button[data-action="set-take-loan"][data-value="${take ? '1' : '0'}"]`);
      if (btn) try { btn.focus({ preventScroll: true }); } catch (_e) { /* noop */ }
      return;
    }

    case 'apply-m4-card': {
      if (!game || !app.rawDraft) return;
      try {
        const idx = Number(el.getAttribute('data-m4-index')) || 0;
        const draftForCards = app.rawDraft;
        const m4 = getMonth4CardsForPlan(game, draftForCards, cfg);
        const chosen = (m4.cards || m4.options || [])[idx];
        if (chosen && chosen.plan) {
          const p = chosen.plan;
          for (const k of NUMERIC_DRAFT_KEYS) {
            if (p[k] !== undefined && p[k] !== null) app.rawDraft[k] = String(p[k]);
          }
          app.rawDraft.maintenance = Number(p.maintenance) || 0;
          app.rawDraft.training = Number(p.training) || 0;
          app.rawDraft.takeLoan = Boolean(p.takeLoan);
          if (p.supplierPaymentChoice === 'credit-1m') app.rawDraft.supplierPaymentChoice = 'credit-1m';
          const evs = game.currentMonthEvents || [];
          for (const ev of evs) {
            if (Array.isArray(ev.options) && ev.options.length) {
              const valOpt = p.eventOption;
              if (typeof valOpt === 'string' && ev.options.some(o => o.value === valOpt)) {
                app.rawDraft.eventOption[ev.id] = valOpt;
              } else if (valOpt && typeof valOpt === 'object' && valOpt[ev.id] !== undefined) {
                app.rawDraft.eventOption[ev.id] = valOpt[ev.id];
              }
            }
          }
          app.draftDirtyMonth[game.monthIndex] = true;
          refreshPlanningRegions();
          render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
          announce('Вариант плана подставлен в поля. Прогноз пересчитан, решение ещё не зафиксировано.');
        }
      } catch (err) { console.warn('m4 apply skipped', err); }
      return;
    }

    case 'quick-lower-reserve': {
      if (!game) return;
      const val = Number(el.getAttribute('data-target-reserve')) || 0;
      app.rawDraft.desiredReserve = String(val);
      app.draftDirtyMonth[game.monthIndex] = true;
      const inp = document.querySelector('input[data-plan-field="desiredReserve"]');
      if (inp) inp.value = app.rawDraft.desiredReserve;
      refreshPlanningRegions();
      announce(`Желаемый резерв в черновике изменён на ${fmtNum(val, 0)} УЕ.`);
      return;
    }

    case 'reset-draft-to-default':
      if (!game) return;
      app.rawDraft = defaultRawDraft(game);
      app.draftMonth = game.monthIndex;
      app.draftDirtyMonth[game.monthIndex] = false;
      s.touchedAllFields = false;
      s.whatifPlans = null;
      app.whatIfResult = null;
      render({ focusPageTitle: false });
      announce('Поля плана возвращены к стартовым значениям этого месяца.');
      return;

    case 'compute-what-if': {
      if (!game || !app.rawDraft) return;
      const mModel = computePlanningModelSafe();
      if (!mModel || !mModel.numCheck.ok) {
        openModal({ type: 'info', html: buildInfoModalHtml('Сначала завершите ввод основного плана', '<p class="small-text">Вариант А в сравнении «Что если?» берётся из ваших текущих пяти полей плана. Заполните их законченными числами — и сравнение сразу посчитается.</p>') });
        return;
      }
      const plansW = s.whatifPlans || [];
      const pA = { ...mModel.plan, label: 'План А (ваш план)' };
      const makeAlt = (i, label) => {
        const w = plansW[i] || {};
        const out = { ...mModel.plan };
        for (const key of ['price', 'production', 'ads']) {
          const pv = parseNumberInput(w[key] !== undefined ? w[key] : mModel.draft[key]);
          if (pv.status !== 'valid') {
            openModal({ type: 'info', html: buildInfoModalHtml('Проверьте поля сравниваемых вариантов', '<p class="small-text">В одном из вариантов цена, выпуск или реклама пустые или записаны не числом. Заполните их числами (0 — можно вводить явно) или оставьте те значения, которые были при открытии «Что если?».</p>') });
            return null;
          }
          out[key] = pv.value;
        }
        out.label = label;
        return out;
      };
      const pB = makeAlt(1, 'План Б');
      if (!pB) return;
      const pC = makeAlt(2, 'План В');
      if (!pC) return;
      try {
        const cmp = comparePlansWhatIfViaDomain(game, [pA, pB, pC], cfg);
        app.whatIfResult = cmp;
        s.lastWhatIfResult = cmp;
        const slot = document.getElementById('whatif-results-slot');
        if (slot) {
          const renderWhatIfResultsHtml = renderWhatIfResultsHtmlFn;
          slot.innerHTML = renderWhatIfResultsHtml(buildContext());
          const box = document.getElementById('whatif-results');
          if (box) { try { box.focus({ preventScroll: true }); } catch (_e) { /* noop */ } }
        }
      } catch (err) {
        console.error('what-if failed', err);
        openModal({ type: 'info', html: buildInfoModalHtml('Сравнение сейчас не рассчиталось', '<p class="small-text">Проверьте числа во втором и третьем вариантах (например, не ставьте отрицательный выпуск). Ваш основной план не изменился.</p>') });
      }
      return;
    }

    // ---------------- Подтверждение и завершение хода ----------------
    case 'open-finish-confirm': {
      if (!game || el.hasAttribute('disabled')) return;
      const model = computePlanningModelSafe();
      const m = game.monthIndex || 1;
      const locked = !model || !model.numCheck.ok || !model.check.ok
        || game.phase === 'recovery' || game.phase === 'result' || game.phase === 'campaign-summary'
        || (game.completedMonthIndices || []).includes(m);
      if (locked) {
        openModal({
          type: 'info',
          html: buildInfoModalHtml('Ход пока нельзя подтвердить', `<p class="small-text">План не рассчитан, поэтому деньги не изменены. Причина: ${!model || !model.numCheck.ok ? 'в пяти числовых полях есть пустые или незаконченные значения (пустая строка и «−» — не ноль)' : game.phase === 'result' || (game.completedMonthIndices || []).includes(m) ? 'этот месяц уже завершён' : 'в проверке есть блокирующие ошибки плана'}. Вернитесь в форму плана и внесите исправления.</p>`),
        });
        return;
      }
      if (app.rawDraft.takeLoan && !app.rawDraft.loanSeparateConfirmationHandled) {
        openModal({ type: 'loan-confirm', html: buildLoanConfirmHtml(game, model), wide: true });
      } else {
        openModal({ type: 'finish-month', html: buildFinishConfirmHtml(game, model), wide: true });
      }
      return;
    }

    case 'loan-confirm-accept':
      if (!app.rawDraft) return;
      app.rawDraft = { ...applyLoanConfirmationDecision(app.rawDraft, true), loanSeparateConfirmationHandled: true };
      closeModal({ restoreFocus: false });
      {
        const m2 = computePlanningModelSafe();
        openModal({ type: 'finish-month', html: buildFinishConfirmHtml(game, m2), wide: true });
      }
      return;

    case 'loan-confirm-cancel':
      if (!app.rawDraft) return;
      app.rawDraft = { ...applyLoanConfirmationDecision(app.rawDraft, false), loanSeparateConfirmationHandled: true };
      app.rawDraft.takeLoan = false;
      closeModal({ restoreFocus: false });
      if (s.screen === 'plan-review' || s.screen === 'planning') {
        render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
        const noLoanBtn = document.querySelector('button[data-action="set-take-loan"][data-value="0"]');
        if (noLoanBtn) try { noLoanBtn.focus({ preventScroll: true }); } catch (_e) { /* noop */ }
      }
      return;

    case 'confirm-finish-month':
      beginMonthExecution();
      return;

    case 'close-modal':
      closeModal();
      return;

    case 'go-recovery':
      if (game && game.phase === 'recovery') {
        s.viewingReportMonth = null;
        s.screen = 'recovery';
        render({ focusPageTitle: true, scrollTop: true });
      } else if (game) {
        s.screen = phaseDefaultScreen(game);
        render({ focusPageTitle: true });
      }
      return;

    case 'advance-next-month':
      advanceToNextMonth();
      return;

    case 'summary-replay': {
      if (!game) { s.screen = 'scenario-select'; render({ focusPageTitle: true }); return; }
      const mKey = game.gameMode === 'sandbox' ? 'standard' : (game.gameMode || 'standard');
      openNewGameConfirmModal(mKey);
      return;
    }

    case 'confirm-new-campaign-run': {
      const modeKey = el.getAttribute('data-mode-key') || 'standard';
      const seedMode = el.getAttribute('data-seed-mode') || 'default';
      const seedVal = el.getAttribute('data-seed-value');
      launchCampaignNow(modeKey, seedMode, seedVal !== null ? Number(seedVal) : undefined);
      return;
    }

    case 'summary-go-menu':
      s.screen = 'start';
      render({ focusPageTitle: true, scrollTop: true });
      return;

    // ---------------- Журнал и графики ----------------
    case 'chart-point':
      activateChartPoint(el);
      return;

    case 'view-month-report-from-journal': {
      const targetM = Number(el.getAttribute('data-month')) || 1;
      // Если мы в песочнице, но смотрим журнал кампании — временно показываем отчёт из сохранённой кампании, сохраняя песочницу в памяти:
      const jGame = isCampaignGame(game) ? game : app.savedCampaignGame;
      if (jGame) {
        if (game !== jGame) {
          app.pausedGameForArchiveView = game;
          app.game = deepClone(jGame);
        }
        s.viewingReportMonth = targetM;
        s.reportFromJournal = true;
        s.screen = 'month-result';
        render({ focusPageTitle: true, scrollTop: true });
      }
      return;
    }

    case 'close-journal-report': {
      const wasFromJournal = Boolean(s.reportFromJournal);
      s.viewingReportMonth = null;
      s.reportFromJournal = false;
      if (app.pausedGameForArchiveView) {
        app.game = app.pausedGameForArchiveView;
        app.pausedGameForArchiveView = null;
        s.screen = 'journal';
      } else if (wasFromJournal) {
        s.screen = 'journal';
      } else if (game) {
        s.screen = game.phase === 'result' ? 'month-result' : phaseDefaultScreen(game);
      } else {
        s.screen = 'journal';
      }
      render({ focusPageTitle: true });
      return;
    }

    // ---------------- Восстановление ----------------
    case 'set-rec-max': {
      const id = el.getAttribute('data-option-id') || '';
      const maxType = el.getAttribute('data-max-type') || 'reserve';
      if (!game) return;
      const val = maxType === 'stock'
        ? Math.max(0, Math.floor(game.finishedGoods || 0))
        : Math.max(0, Math.floor((game.reserveBalance || 0) * 100) / 100);
      s.recoveryInputs[id] = String(val);
      const inp = document.querySelector(`input[data-rec-input="${CSS.escape(id)}"]`);
      if (inp) inp.value = s.recoveryInputs[id];
      refreshRecoveryCard(id);
      return;
    }

    case 'apply-recovery': {
      if (!game || game.phase !== 'recovery' || el.hasAttribute('disabled')) return;
      const optionId = el.getAttribute('data-option-id') || '';
      try {
        const opts = listRecoveryOptions(game, cfg);
        const opt = opts.find(o => o.id === optionId);
        if (!opt || !opt.available) {
          openModal({ type: 'info', html: buildInfoModalHtml('Этот вариант сейчас недоступен', `<p class="small-text">${esc(opt && opt.disabledReason ? opt.disabledReason : 'Выберите другой доступный вариант восстановления — у вас есть выбор из доступных инструментов.')}</p>`) });
          return;
        }
        let params = {};
        if (opt.inputSpec) {
          const f = opt.inputSpec.field;
          const rawVal = s.recoveryInputs[optionId];
          const parsed = parseNumberInput(rawVal !== undefined ? rawVal : '');
          if (parsed.status !== 'valid') {
            refreshRecoveryCard(optionId);
            announce('Введите законченное число в поле варианта.');
            return;
          }
          params = { [f]: parsed.value };
        }
        const res = applyRecoveryOption(game, optionId, params, cfg);
        if (res && res.ok) {
          app.game = res.nextGame;
          delete s.recoveryInputs[optionId];
          const msg = res.message || res.summaryText || `Шаг восстановления «${opt.title}» применён.`;
          s.recoveryLog = [...(s.recoveryLog || []), msg];
          saveCampaignNow('after-recovery-step');
          render({ preserveDetails: true, focusKey: `apply-${optionId}` });
          // Если кнопка после шага стала disabled — restoreFocusTo её пропустит и переведёт фокус на page-title (это логично и понятно).
          announce(msg);
        } else {
          refreshRecoveryCard(optionId);
          openModal({
            type: 'info',
            html: buildInfoModalHtml('Этот шаг с указанным числом сейчас не применяется', `<p class="small-text">${esc(cleanMd((res && (res.message || res.reason)) || 'Проверьте сумму или количество в поле варианта — предпросмотр над кнопкой подсказывает допустимые пределы.'))}</p>`),
          });
        }
      } catch (err) {
        console.error('applyRecoveryOption failed:', err);
        showSafeError('Шаг восстановления не применён', 'При применении шага возникла техническая помеха, поэтому состояние мастерской оставлено неизменным. Вы можете повторить шаг на экране восстановления.', 'recovery');
      }
      return;
    }

    case 'finish-recovery': {
      if (!game || game.phase !== 'recovery') return;
      try {
        const out = finishRecovery(game, cfg);
        app.game = out.nextGame; // внутри phase = 'result'
        s.recoveryInputs = {};
        saveCampaignNow('after-finish-recovery');
        s.screen = 'month-result';
        render({ focusPageTitle: true, scrollTop: true });
        announce(`Восстановление месяца ${game.monthIndex} завершено. Открыт полный отчёт месяца.`);
      } catch (err) {
        console.error('finishRecovery failed', err);
        showSafeError('Не получилось завершить восстановление', 'Состояние мастерской не изменилось. Проверьте суммы на экране восстановления и попробуйте ещё раз.', 'recovery');
      }
      return;
    }

    // ---------------- Мини-вопросы и карточки L.13 ----------------
    case 'answer-m1-question': {
      if (!s.m1AnswerValue) {
        s.m1AnswerValue = el.getAttribute('data-value') || '';
        saveBetweenMonthsIfSafe();
        const val = s.m1AnswerValue;
        render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
        const btn = document.querySelector(`button[data-action="answer-m1-question"][data-value="${CSS.escape(val)}"]`);
        if (btn) { btn.focus(); } else {
          const fb = document.querySelector('.mq-feedback');
          if (fb) fb.scrollIntoView({ block: 'nearest' });
        }
      }
      return;
    }

    case 'answer-month-check': {
      const m = Number(el.getAttribute('data-month')) || game?.monthIndex || 1;
      const idx = Number(el.getAttribute('data-index'));
      if (!s.monthCheckAnswers) s.monthCheckAnswers = {};
      s.monthCheckAnswers[m] = idx;
      saveBetweenMonthsIfSafe();
      render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
      const btn = document.querySelector(`button[data-action="answer-month-check"][data-month="${m}"][data-index="${idx}"]`);
      if (btn) try { btn.focus({ preventScroll: true }); } catch (_e) { btn.focus(); }
      return;
    }

    case 'answer-loan-cost':
      s.loanCostAnswer = el.getAttribute('data-value') || '';
      render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
      {
        const fb = document.querySelector('.loan-cost-details[data-keep-key="loan-cost-m5"]');
        if (fb && !fb.open) fb.open = true;
      }
      return;

    case 'open-l-card': {
      const cid = el.getAttribute('data-card-id') || '';
      const m = game ? game.monthIndex : 1;
      if (!s.openedLCards) s.openedLCards = {};
      s.openedLCards[`${m}:${cid}`] = true;
      render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
      {
        const card = document.querySelector(`[data-open-l-card="${CSS.escape(cid)}"]`);
        if (card) card.scrollIntoView({ block: 'nearest' });
      }
      return;
    }

    case 'close-l-card': {
      const cid = el.getAttribute('data-card-id') || '';
      const m = game ? game.monthIndex : 1;
      if (s.openedLCards) delete s.openedLCards[`${m}:${cid}`];
      render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
      {
        const openBtn = document.querySelector(`button[data-action="open-l-card"][data-card-id="${CSS.escape(cid)}"]`);
        if (openBtn) try { openBtn.focus({ preventScroll: true }); } catch (_e) { openBtn.focus(); }
      }
      return;
    }

    case 'dismiss-l-offer': {
      const cid = el.getAttribute('data-card-id') || '';
      const m = game ? game.monthIndex : 1;
      if (!s.dismissedLOffers) s.dismissedLOffers = {};
      s.dismissedLOffers[`${m}:${cid}`] = true;
      if (s.openedLCards) delete s.openedLCards[`${m}:${cid}`];
      render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
      {
        const restoreBtn = document.querySelector(`button[data-action="restore-l-offer"][data-card-id="${CSS.escape(cid)}"]`);
        if (restoreBtn) try { restoreBtn.focus({ preventScroll: true }); } catch (_e) { restoreBtn.focus(); }
      }
      return;
    }

    case 'restore-l-offer': {
      const cid = el.getAttribute('data-card-id') || '';
      const m = game ? game.monthIndex : 1;
      if (s.dismissedLOffers) delete s.dismissedLOffers[`${m}:${cid}`];
      render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
      {
        const openBtn = document.querySelector(`button[data-action="open-l-card"][data-card-id="${CSS.escape(cid)}"]`);
        if (openBtn) try { openBtn.focus({ preventScroll: true }); } catch (_e) { openBtn.focus(); }
      }
      return;
    }

    // ---------------- Настройки ----------------
    case 'toggle-setting': {
      const key = el.getAttribute('data-setting-key') || '';
      if (!key) return;
      app.settings[key] = !app.settings[key];
      writeInterfaceSettings(app.settings);
      applySettingsToDocument();
      render({ focusPageTitle: false, preserveScroll: true });
      restoreFocusTo({ focusKey: 'set-' + key }, '');
      {
        const btn = document.querySelector(`button[data-action="toggle-setting"][data-setting-key="${CSS.escape(key)}"]`);
        if (btn) try { btn.focus({ preventScroll: true }); } catch (_e) { btn.focus(); }
      }
      return;
    }

    case 'set-text-size':
      app.settings.textSize = el.getAttribute('data-value') || 'normal';
      writeInterfaceSettings(app.settings);
      applySettingsToDocument();
      render({ preserveScroll: true, focusPageTitle: false });
      {
        const btn = document.querySelector(`button[data-action="set-text-size"][data-value="${CSS.escape(app.settings.textSize)}"]`);
        if (btn) try { btn.focus({ preventScroll: true }); } catch (_e) { btn.focus(); }
      }
      return;

    case 'set-hints-level': {
      const v = el.getAttribute('data-value') === 'short' ? 'short' : 'full';
      app.settings.hintsLevel = v;
      s.hintsLevel = v;
      if (game) game.hintsLevel = v;
      writeInterfaceSettings(app.settings);
      saveBetweenMonthsIfSafe();
      render({ preserveScroll: true, focusPageTitle: false });
      {
        const btn = document.querySelector(`button[data-action="set-hints-level"][data-value="${v}"]`);
        if (btn) try { btn.focus({ preventScroll: true }); } catch (_e) { btn.focus(); }
      }
      return;
    }

    case 'toggle-fixed-demand': {
      const currently = game && game.gameMode === 'tutorial'
        ? Boolean(game.tutorialFixedDemandEnabled)
        : Boolean(s.tutorialFixedDemand || app.settings.tutorialFixedDemand);
      const nextOn = !currently;
      s.tutorialFixedDemand = nextOn;
      app.settings.tutorialFixedDemand = nextOn;
      writeInterfaceSettings(app.settings);
      if (game && game.gameMode === 'tutorial') {
        game = setTutorialFixedDemand(game, nextOn);
        app.game = game;
        // При переключении фиксированного спроса обновим «План сейчас» и модель без изменения фактов уже сыгранных месяцев:
        primeValidSim();
        if (isCampaignGame(game)) saveCampaignNow('toggle-fixed-demand');
      }
      render({ preserveScroll: true, focusPageTitle: false });
      {
        const btn = document.querySelector('button[data-action="toggle-fixed-demand"]');
        if (btn) try { btn.focus({ preventScroll: true }); } catch (_e) { btn.focus(); }
      }
      return;
    }

    case 'request-delete-progress':
      openModal({
        type: 'confirm-delete-save',
        html: buildSimpleConfirmHtml(
          'Удалить локальное сохранение кампании?',
          'Это удалит локальный прогресс игры на этом устройстве. Продолжить? Из этого браузера будет удалено сохранённое состояние кампании. На этой открытой странице текущие цифры исчезнут из списка «Продолжить» после удаления; архив завершённых кампаний можно очистить отдельной кнопкой.',
          'Да, удалить сохранение кампании',
          'confirm-delete-save'
        ),
      });
      return;

    case 'confirm-delete-save':
      removeSavedEnvelope();
      app.game = isSandboxGame(app.game) ? app.game : null;
      app.savedCampaignGame = null;
      app.pausedGameForArchiveView = null;
      refreshSaveMeta();
      closeModal({ restoreFocus: false });
      s.screen = 'start';
      render({ focusPageTitle: true, scrollTop: true });
      announce('Локальное сохранение удалено.');
      return;

    case 'request-clear-archive':
      openModal({
        type: 'confirm-clear-archive',
        html: buildSimpleConfirmHtml('Очистить архив прошлых кампаний?', 'Из архива будут удалены только сохранённые ранее итоговые записи прошлых партий. Ваша текущая кампания, журнал текущей партии и локальный сейв «Продолжить» останутся на месте.', 'Да, очистить архив', 'confirm-clear-archive'),
      });
      return;

    case 'confirm-clear-archive':
      clearCampaignArchive();
      app.campaignArchive = [];
      closeModal({ restoreFocus: false });
      if (!game && s.screen !== 'settings') s.screen = 'start';
      render({ preserveScroll: true, focusPageTitle: false });
      announce('Архив прошлых кампаний очищен.');
      return;

    case 'hide-tutorial-hint': {
      const hk = el.getAttribute('data-hide-key') || '';
      if (!Array.isArray(s.tutorialHiddenMonths)) s.tutorialHiddenMonths = [];
      if (!s.tutorialHiddenMonths.includes(hk)) s.tutorialHiddenMonths.push(hk);
      s.hideShortHints = true;
      render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
      return;
    }

    case 'show-tutorial-hint': {
      const hk = el.getAttribute('data-hide-key') || '';
      s.tutorialHiddenMonths = (s.tutorialHiddenMonths || []).filter(x => x !== hk);
      s.hideShortHints = false;
      render({ preserveDetails: true, preserveScroll: true, focusPageTitle: false });
      {
        const hideBtn = document.querySelector(`button[data-action="hide-tutorial-hint"][data-hide-key="${CSS.escape(hk)}"]`);
        if (hideBtn) try { hideBtn.focus({ preventScroll: true }); } catch (_e) { hideBtn.focus(); }
      }
      return;
    }

    // ---------------- Ошибки и возврат к безопасному месту ----------------
    case 'error-back-safe':
      s.screen = coerceScreenForGame(s.errorReturnScreen || phaseDefaultScreen(game), game);
      render({ focusPageTitle: true });
      return;

    case 'go-month-result':
      if (!game) return;
      s.viewingReportMonth = null;
      s.screen = 'month-result';
      render({ focusPageTitle: true, scrollTop: true });
      return;

    case 'scroll-to-section': {
      const secId = el.getAttribute('data-section-id') || '';
      const sec = document.getElementById(secId);
      if (!sec) return;
      let p = sec.parentElement;
      while (p) {
        if (p.tagName === 'DETAILS' && !p.open) p.open = true;
        p = p.parentElement;
      }
      if (!sec.hasAttribute('tabindex')) sec.setAttribute('tabindex', '-1');
      try { sec.scrollIntoView({ block: 'start', behavior: app.settings.reduceMotion ? 'auto' : 'smooth' }); } catch (_e) { sec.scrollIntoView(); }
      try { sec.focus({ preventScroll: true }); } catch (_e) { /* noop */ }
      return;
    }

    default:
      // Оставляем безопасный след в консоли разработчика, не показывая игроку технических сбоев.
      console.warn('Unhandled UI action:', action);
      return;
  }
}

// Ссылки на функции, чтобы держать плоские простые импорты для сборщика:

function comparePlansWhatIfViaDomain(g, plans, cfg) {
  return comparePlansWhatIf(g, plans, cfg, { demandRoll: 0 });
}
function getMonth4CardsForPlan(g, rawDraft, cfg) {
  // Конвертируем строки черновика в числа через модель планирования, чтобы поддержка m4 считалась на текущих числах игрока:
  const m = computePlanningModelSafe();
  const planDraft = m && m.plan ? m.plan : rawDraft;
  return getMonth4PlanCards(g, planDraft, cfg);
}
function defaultCfgForRules() {
  return createCampaignModeConfig('standard');
}
function gameOrApp() {
  return app.game;
}
function goOpenSandboxSetupSafe() {
  app.session.screen = 'scenario-select';
  app.session.scenarioStage = 'sandbox';
  render({ focusPageTitle: true });
}
function goScenarioFallbackFromNoGame() {
  app.session.screen = 'scenario-select';
  app.session.scenarioStage = 'cards';
  render({ focusPageTitle: true });
}

function handleGoPlanning() {
  if (!app.game) { goScenarioFallbackFromNoGame(); return; }
  const g = app.game;
  const m = g.monthIndex || 1;
  if (g.phase === 'recovery') {
    app.session.screen = 'recovery';
    render({ focusPageTitle: true });
    announce('Месяц уже сыгран и ждёт восстановления — открыт экран восстановления.');
    return;
  }
  if (g.phase === 'result' || g.phase === 'campaign-summary' || (g.completedMonthIndices || []).includes(m)) {
    app.session.screen = g.phase === 'campaign-summary' ? 'campaign-summary' : 'month-result';
    render({ focusPageTitle: true });
    announce('Этот месяц уже завершён и записан в «Факт» — открыт результат.');
    return;
  }
  ensureDraftForCurrentMonth();
  const cameFromReview = app.session.screen === 'plan-review';
  app.session.screen = 'planning';
  app.session.touchedAllFields = cameFromReview;
  saveBetweenMonthsIfSafe();
  if (cameFromReview) {
    const mdl = computePlanningModelSafe();
    let targetId = '';
    if (mdl) {
      const errObj = (mdl.check.errors || []).find(e => e.field);
      if (errObj && errObj.field) targetId = 'pf-' + errObj.field;
      else if (!mdl.numCheck.ok && mdl.numCheck.badFields && mdl.numCheck.badFields[0]) targetId = 'pf-' + mdl.numCheck.badFields[0];
    }
    render({ focusPageTitle: !targetId, focusId: targetId || undefined });
    if (!targetId) restoreFocusTo({ id: 'pf-price' }, 'pf-price');
  } else {
    render({ focusPageTitle: true });
  }
}

// ------------------------------------------------------------
// События ввода, изменения полей, клавиатуры и фокуса
// ------------------------------------------------------------

function setupListeners() {
  // 1. Клики по кнопкам и маркерам (делегирование в document — переживает перерисовку DOM):
  document.addEventListener('click', (ev) => {
    const target = ev.target;
    if (!(target instanceof Element)) return;

    // Клик по подложке модалки: закрываем (кроме самого момента расчёта — на resolving модалок нет):
    const backdrop = target.closest('.modal-backdrop');
    if (backdrop && target === backdrop) {
      closeModal();
      return;
    }

    const actionable = target.closest('[data-action]');
    if (actionable) {
      const tag = actionable.tagName.toLowerCase();
      if (tag === 'button' || actionable.getAttribute('role') === 'button' || tag === 'a') {
        ev.preventDefault();
      }
      const action = actionable.getAttribute('data-action');
      try {
        handleAction(action, actionable, ev);
      } catch (err) {
        console.error('Action handler error (' + action + '):', err);
        showSafeError('Действие не выполнено', 'При обработке нажатия произошла непредвиденная помеха. Данные партии и черновик плана остались без изменений.', app.game ? phaseDefaultScreen(app.game) : 'start');
      }
      return;
    }

    // Submit-кнопки форм или клавиша Enter внутри полей плана — не перезагружают страницу!
  });

  // Защита от нативной отправки формы (Enter в поле ввода плана, submit формы):
  document.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const form = ev.target;
    if (form && form.getAttribute('data-form') === 'plan') {
      app.session.touchedAllFields = true;
      app.session.screen = 'plan-review';
      render({ focusPageTitle: true, scrollTop: true });
    }
  });

  // 2. Живой ввод (input):
  document.addEventListener('input', (ev) => {
    const el = ev.target;
    if (!(el instanceof Element)) return;

    // Пять числовых полей плана:
    if (el.hasAttribute('data-plan-field')) {
      const key = el.getAttribute('data-plan-field') || '';
      if (!app.rawDraft) ensureDraftForCurrentMonth();
      app.rawDraft[key] = el.value; // ровно то, что написал игрок ('' и '-' НЕ превращаются в 0!)
      app.draftDirtyMonth[app.game ? app.game.monthIndex : 1] = true;
      try { refreshPlanningRegions(); } catch (err) { console.error('Live planning update error', err); }
      return;
    }

    // Поля песочницы (9 полей):
    if (el.hasAttribute('data-sb-field')) {
      const key = el.getAttribute('data-sb-field') || '';
      if (!app.session.sandboxRaw) app.session.sandboxRaw = { ...SANDBOX_DEFAULTS };
      const prevVal = app.session.sandboxRaw[key];
      app.session.sandboxRaw[key] = el.value;
      // Обновляем ошибки и блокировку кнопки старта, но перерисовываем аккуратно — только область формы песочницы с сохранением узла input!
      updateSandboxFormValidationInPlace(el);
      void prevVal;
      return;
    }

    // Поиск по справочнику — мгновенно обновляем ТОЛЬКО регион результатов:
    if (el.hasAttribute('data-glossary-search')) {
      app.session.glossarySearch = el.value;
      app.session.glossaryFocusTermId = '';
      const region = document.getElementById('glossary-search-results-region');
      if (region) region.innerHTML = renderGlossarySearchArea(app.session.glossarySearch, '');
      return;
    }

    // Числа вариантов «Что если?» (не трогают активный черновик!):
    if (el.hasAttribute('data-whatif-key')) {
      const idx = Number(el.getAttribute('data-whatif-index')) || 1;
      const key = el.getAttribute('data-whatif-key') || '';
      if (!app.session.whatifPlans) prepareDefaultWhatIfPlans();
      if (!app.session.whatifPlans[idx]) app.session.whatifPlans[idx] = { ...defaultRawDraft(app.game) };
      app.session.whatifPlans[idx][key] = el.value;
      return;
    }

    // Поля восстановления:
    if (el.hasAttribute('data-rec-input')) {
      const id = el.getAttribute('data-rec-input') || '';
      app.session.recoveryInputs[id] = el.value;
      refreshRecoveryCard(id);
      return;
    }
  });

  // При потере фокуса поля плана (blur -> focusout): показываем понятную подсказку под полем, если там '' или '-' (12.13):
  document.addEventListener('focusout', (ev) => {
    const el = ev.target;
    if (!(el instanceof Element)) return;
    if (el.hasAttribute('data-plan-field') && app.game && app.session.screen === 'planning') {
      const model = computePlanningModelSafe();
      if (!model) return;
      const key = el.getAttribute('data-plan-field') || '';
      const statusEl = document.querySelector(`[data-field-status="${CSS.escape(key)}"]`);
      if (statusEl) statusEl.innerHTML = renderSingleFieldStatusHtml(key, model, model.check.errors || [], model.check.warnings || []);
      syncInputInvalidAttrs(model);
    }
  });

  // 3. Изменения чекбоксов, radio и select (change):
  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (!(el instanceof Element)) return;

    if (el.getAttribute('data-action-change') === 'demo-mode') {
      app.session.demoMode = Boolean(el.checked);
      render({ preserveScroll: true, focusPageTitle: false });
      return;
    }

    if (el.getAttribute('data-action-change') === 'tutorial-fixed-demand') {
      app.session.tutorialFixedDemand = Boolean(el.checked);
      app.settings.tutorialFixedDemand = app.session.tutorialFixedDemand;
      writeInterfaceSettings(app.settings);
      return;
    }

    if (el.hasAttribute('data-tut-hint-choice')) {
      app.session.tutorialHintChoice = el.getAttribute('data-tut-hint-choice') || 'normal';
      render({ preserveScroll: true, focusPageTitle: false });
      const radio = document.querySelector(`input[name="tutorial-hint-level"][value="${CSS.escape(app.session.tutorialHintChoice)}"]`);
      if (radio) try { radio.focus({ preventScroll: true }); } catch (_e) { radio.focus(); }
      return;
    }

    if (el.hasAttribute('data-plan-choice')) {
      const key = el.getAttribute('data-plan-choice') || '';
      if (!app.rawDraft) ensureDraftForCurrentMonth();
      app.rawDraft[key] = el.value;
      refreshPlanningRegions();
      return;
    }

    if (el.hasAttribute('data-event-option')) {
      const evId = el.getAttribute('data-event-option') || '';
      if (!app.rawDraft) ensureDraftForCurrentMonth();
      if (!app.rawDraft.eventOption || typeof app.rawDraft.eventOption !== 'object') app.rawDraft.eventOption = {};
      app.rawDraft.eventOption[evId] = el.value;
      refreshPlanningRegions();
      return;
    }

    // Для select в песочнице при смене значения тоже сразу обновляем валидацию:
    if (el.hasAttribute('data-sb-field')) {
      const key = el.getAttribute('data-sb-field') || '';
      if (!app.session.sandboxRaw) app.session.sandboxRaw = { ...SANDBOX_DEFAULTS };
      app.session.sandboxRaw[key] = el.value;
      updateSandboxFormValidationInPlace(el);
      return;
    }
  });

  // При клике на «Что если?» блок — убеждаемся, что стартовые варианты Б и В инициализированы под текущие поля:
  document.addEventListener('focusin', (ev) => {
    const el = ev.target;
    if (el instanceof Element && el.hasAttribute('data-whatif-index') && !app.session.whatifPlans) {
      prepareDefaultWhatIfPlans();
    }
  });

  // 5. Кнопка «Назад» браузера и жест назад на телефоне — ведут на шаг назад внутри сайта (пока есть куда):
  setupBrowserBackGuard();

  // 4. Клавиатура глобально: клавиатура графиков, focus-trap в модалке, Esc:
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (app.modal) {
        ev.preventDefault();
        closeModal();
        return;
      }
      if (hintCtl.isOpen()) {
        ev.preventDefault();
        hintCtl.close({ restoreFocus: true });
        return;
      }
      if (isSiteTourActive()) {
        ev.preventDefault();
        stopSiteTour('esc');
        return;
      }
      const tEl = ev.target;
      const inEditable = tEl instanceof Element && (Boolean(tEl.closest('input, textarea, select, [contenteditable="true"]')) || tEl.isContentEditable);
      if (inEditable) {
        // Внутри поля ввода Esc сначала просто убирает курсор — случайно не покидаем план посреди ввода числа:
        ev.preventDefault();
        try { tEl.blur(); } catch (_e) { /* noop */ }
        return;
      }
      if (canUseEscBack()) {
        ev.preventDefault();
        handleUniversalBackRequest(true);
      }
      return;
    }

    if (app.modal && ev.key === 'Tab') {
      const modalRoot = document.getElementById('modal-root');
      const dialog = modalRoot ? modalRoot.querySelector('[role="dialog"]') : null;
      const focusables = getFocusableIn(dialog);
      if (focusables.length === 0) {
        ev.preventDefault();
        if (dialog) dialog.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const activeInside = dialog && dialog.contains(active) && active !== dialog && active.getAttribute('id') !== 'modal-title';
      if (ev.shiftKey) {
        if (!activeInside || active === first) {
          ev.preventDefault();
          last.focus();
        }
      } else {
        if (!activeInside || active === last) {
          ev.preventDefault();
          first.focus();
        }
      }
      return;
    }

    // Первый Tab при пустом фокусе (фокус снят, активен document.body) всегда ведёт к ссылке пропуска к содержанию:
    if (ev.key === 'Tab' && !ev.shiftKey && !app.modal && !isSiteTourActive() && !hintCtl.isOpen()) {
      const actEl = document.activeElement;
      if (!actEl || actEl === document.body || actEl === document.documentElement) {
        const sk = document.querySelector('a.skip-link[href="#main-content"]');
        if (sk) {
          ev.preventDefault();
          try { sk.focus(); } catch (_e) { /* noop */ }
          return;
        }
      }
    }

    // Точки на графике: Enter или пробел (Space) -> текстовое значение в #chart-readout-...
    const target = ev.target instanceof Element ? ev.target.closest('[data-action="chart-point"]') : null;
    if (target && (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar')) {
      ev.preventDefault();
      activateChartPoint(target);
    }
  });

  // При открытии блока «Что если?» (details или простой раздел — подставим дефолтные Б и В из текущих полей заранее при рендере planning):
  window.addEventListener('beforeunload', () => {
    // Между месяцами фиксируем последний черновик (если фаза позволяет целостное сохранение):
    saveBetweenMonthsIfSafe();
  });
}

/** Защищает кнопку «Назад» браузера от случайного выхода из партии, когда внутри сайта есть осмысленный шаг назад. */
function setupBrowserBackGuard() {
  let guardReady = false;
  try {
    if (window.history && typeof window.history.pushState === 'function' && typeof window.history.replaceState === 'function') {
      window.history.replaceState({ ffGuardRoot: true }, '');
      window.history.pushState({ ffGuardInner: true }, '');
      guardReady = true;
    }
  } catch (_e) {
    guardReady = false;
  }

  window.addEventListener('popstate', (ev) => {
    const st = ev.state || {};
    if (st.ffGuardInner) {
      // Вернулись кнопкой «Вперёд» на нашу внутреннюю опору — оставляем двухточечную защиту на месте:
      try { window.history.replaceState({ ffGuardInner: true }, ''); } catch (_e) { /* noop */ }
      return;
    }
    const hasInnerStep = Boolean(
      app.modal
      || isSiteTourActive()
      || hintCtl.isOpen()
      || canUseEscBack()
    );
    if (!hasInnerStep) {
      // На стартовом экране (или вне внутренней точки) не удерживаем человека силой — браузер может выйти штатно:
      guardReady = false;
      return;
    }
    let rearmed = false;
    try {
      window.history.pushState({ ffGuardInner: true }, '');
      rearmed = true;
      guardReady = true;
    } catch (_e) { rearmed = false; }
    if (rearmed) handleUniversalBackRequest(false);
    void guardReady;
  });
}

/** Готовит два дополнительных варианта для «Что если?» из текущего черновика, чтобы поля Б и В сразу имели числа. */
function prepareDefaultWhatIfPlans() {
  if (!app.game || !app.rawDraft) return;
  const model = computePlanningModel(app.game, app.rawDraft);
  const baseP = model.plan;
  const pB = {
    ...app.rawDraft,
    price: String(Math.max(1, Math.round((baseP.price || 20) * 0.9))),
    production: String(Math.min(model.limits.effectiveCapacity || 100, Math.max(0, Math.round((baseP.production || 60) * 1.2)))),
    ads: String(Math.min(1000, (Number(baseP.ads) || 0) + 150)),
  };
  const pC = {
    ...app.rawDraft,
    price: String(Math.round((baseP.price || 20) * 1.15 * 100) / 100),
    production: String(Math.max(0, Math.round((baseP.production || 60) * 0.8))),
    ads: String(0),
  };
  // Сохраняем числовой формат в strings:
  app.session.whatifPlans = [
    { price: String(baseP.price), production: String(baseP.production), ads: String(baseP.ads) },
    { price: String(pB.price), production: String(pB.production), ads: String(pB.ads) },
    { price: String(pC.price), production: String(pC.production), ads: String(pC.ads) },
  ];
}

/**
 * Валидация формы песочницы без пересоздания полей <input>/<select> — каретка и текст остаются нетронутыми.
 * Обновляются только сообщения об ошибках полей, рамки, сводный баннер и активность кнопки «Начать песочницу».
 */
function updateSandboxFormValidationInPlace(sourceEl) {
  const raw = app.session.sandboxRaw || { ...SANDBOX_DEFAULTS };
  const checked = validateSandboxSettings(raw);
  const errList = checked.errors || [];

  for (const spec of sandboxSpecsCached()) {
    const key = spec.key;
    const wrap = document.querySelector(`[data-field-wrap="${CSS.escape(key)}"]`);
    const input = document.getElementById('sb-' + key);
    if (!wrap || !input) continue;
    const useErrs = errList.filter(e => errorMatchesSandboxField(e, key));
    const hasErr = useErrs.length > 0;
    wrap.classList.toggle('has-error', hasErr);
    input.setAttribute('aria-invalid', hasErr ? 'true' : 'false');

    const rangeP = wrap.querySelector('.field-range');
    const strVal = String(raw[key] === undefined || raw[key] === null ? '' : raw[key]);
    if (rangeP) {
      rangeP.textContent = `Допустимо: от ${fmtNum(spec.min, 2)} до ${fmtNum(spec.max, 2)} ${spec.unit || ''}. Сейчас: ${strVal === '' ? 'пусто (проверка не пройдена)' : strVal}.`;
    }
    // Убираем ВСЕ прежние тексты ошибок этого поля (и статические из первого рендера, и созданные на прошлом вводе), чтобы не было старых ошибок и дублей id:
    wrap.querySelectorAll('.field-error-text').forEach(n => n.remove());
    const baseDesc = input.getAttribute('data-sb-desc-base') || (spec.type === 'number' ? `sb-help-${key} sb-range-${key}` : `sb-help-${key}`);
    input.setAttribute('aria-describedby', hasErr ? `${baseDesc} sb-err-${key}` : baseDesc);
    if (hasErr) {
      const p = document.createElement('p');
      p.className = 'field-error-text';
      p.id = `sb-err-${key}`;
      p.setAttribute('role', 'alert');
      p.setAttribute('data-sb-live-err', '1');
      p.textContent = useErrs.join(' ');
      wrap.appendChild(p);
    }
  }

  // Кнопка старта и сводный блок:
  const startBtn = document.querySelector('button[data-action="start-sandbox-submit"]');
  if (startBtn) {
    if (checked.ok) { startBtn.removeAttribute('disabled'); startBtn.removeAttribute('aria-disabled'); }
    else { startBtn.setAttribute('disabled', ''); startBtn.setAttribute('aria-disabled', 'true'); }
  }

  // Обновим сводный блок ошибок/готовности (первый .sandbox-summary-errors или .sandbox-ok-note):
  const summaryBox = document.querySelector('.sandbox-summary-errors, .sandbox-ok-note');
  if (summaryBox) {
    const tmp = document.createElement('div');
    // Используем сам renderer формы песочницы через вызов render? Нет — сделаем аккуратно HTML баннера вручную:
    if (checked.ok) {
      summaryBox.className = 'msg msg-info sandbox-ok-note';
      summaryBox.removeAttribute('id');
      summaryBox.innerHTML = `<span class="msg-icon">${icon('check', 20)}</span><div class="msg-body"><p class="msg-text">Все параметры в допустимых пределах. Можно начинать песочницу — откроется обзор первого месяца песочницы.</p></div>`;
    } else {
      summaryBox.className = 'msg msg-error sandbox-summary-errors';
      summaryBox.setAttribute('id', 'sandbox-errors-box');
      summaryBox.innerHTML = `<span class="msg-icon">${icon('alert', 20)}</span><div class="msg-body"><p class="msg-head"><strong>Старт пока недоступен — исправьте отмеченные значения (${errList.length}):</strong></p><ul class="msg-list">${errList.map(e => `<li class="msg-text">${esc(String(e))}</li>`).join('')}</ul><p class="msg-text">Проверка выполняется функцией validateSandboxSettings: игра не запустится с пустыми или выходящими за диапазон значениями.</p></div>`;
    }
  }
  void sourceEl;
}

let _sbSpecs = null;
function sandboxSpecsCached() {
  if (!_sbSpecs) _sbSpecs = SANDBOX_FIELD_SPECS;
  return _sbSpecs;
}

function errorMatchesSandboxField(err, key) {
  if (typeof err !== 'string' || !key) return false;
  return err.toLowerCase().includes('(' + String(key).toLowerCase() + ')');
}


/**
 * На узких экранах (CSS @media <= 760px) таблицы с обычной плоской сеткой (без colspan/rowspan и с шапкой)
 * получают data-label у ячеек и класс .table-cards — CSS рисует их карточками вместо горизонтальной прокрутки.
 * Семантика <table> и данные в DOM полностью сохраняются.
 */
function decorateTablesForMobile(rootNode) {
  const scope = rootNode || document;
  const tables = scope && scope.nodeType === 1
    ? (scope.matches && scope.matches('table.simple-table') ? [scope, ...(scope.querySelectorAll ? scope.querySelectorAll('table.simple-table') : [])] : (scope.querySelectorAll ? scope.querySelectorAll('table.simple-table') : []))
    : (scope && scope.querySelectorAll ? scope.querySelectorAll('table.simple-table') : []);
  for (const tbl of tables) {
    try {
      const thead = tbl.tHead;
      if (!thead || !thead.rows || !thead.rows.length) { tbl.classList.remove('table-cards'); continue; }
      const headCells = Array.from(thead.rows[0].cells || []);
      if (headCells.length < 2) { tbl.classList.remove('table-cards'); continue; }
      if (Array.from(tbl.querySelectorAll('[colspan], [rowspan]')).length > 0) { tbl.classList.remove('table-cards'); continue; }
      const labels = headCells.map(th => String(th.textContent || '').replace(/\s+/g, ' ').trim());
      const bodyRows = tbl.tBodies && tbl.tBodies.length ? Array.from(tbl.tBodies[0].rows || []) : [];
      let ok = bodyRows.length > 0;
      for (const r of bodyRows) {
        if (r.cells.length !== labels.length) { ok = false; break; }
        for (let j = 0; j < r.cells.length; j++) {
          const wanted = labels[j] || ('Колонка ' + (j + 1));
          if (r.cells[j].getAttribute('data-label') !== wanted) r.cells[j].setAttribute('data-label', wanted);
        }
      }
      tbl.classList.toggle('table-cards', Boolean(ok));
    } catch (_e) { /* декорация необязательна — таблица остаётся обычной */ }
  }
}

// ------------------------------------------------------------
// Подготовка экрана планирования: стартовые варианты «Что если?» уже числами в шаблоне
// ------------------------------------------------------------

function ensureWhatIfPlansPopulatedBeforeRender() {
  if (app.session.screen === 'planning' && app.game && app.rawDraft) {
    if (!app.session.whatifPlans || app.session.whatifMonth !== app.game.monthIndex) {
      prepareDefaultWhatIfPlans();
      app.session.whatifMonth = app.game.monthIndex;
    }
  }
}



// ------------------------------------------------------------
// Запуск приложения
// ------------------------------------------------------------

function boot() {
  try {
    initFromStorage();
    setupListeners();
    render({ focusPageTitle: false });
    // Публичный минимальный мост для ручной отладки разработчика (без личных данных и без внешних запросов):
    window.__FF_APP = {

      get screen() { return app.session.screen; },
      get game() { return app.game; },
      get rawDraft() { return app.rawDraft; },
      get modalOpen() { return Boolean(app.modal); },
    };

// Поддержка карточного вида новых таблиц, вставленных точечно (What-if, поиск справочника и т.д.).
// Следим ТОЛЬКО за childList (не за атрибутами — decorateTablesForMobile меняет только data-label и class), поэтому циклов нет:
if (typeof MutationObserver === 'function') {
  try {
    const tblObserver = new MutationObserver(muts => {
      for (const mu of muts) {
        if (mu && mu.target) decorateTablesForMobile(mu.target);
      }
    });
    const appRootForTables = document.getElementById('app');
    if (appRootForTables) tblObserver.observe(appRootForTables, { childList: true, subtree: true });
  } catch (_e) { /* без наблюдателя тоже всё работает */ }
}

  } catch (err) {
    console.error('Boot error:', err);
    const root = document.getElementById('app');
    if (root) {
      root.innerHTML = `<main class="page-container" id="main-content" tabindex="-1"><section class="card safe-error-card" role="alert">
        <h1>Финансовая фабрика</h1>
        <p class="lead">Страница не смогла полностью инициализироваться при открытии. Обновите вкладку браузера или откройте файл повторно.</p>
      </section></main>`;
    }
  }
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  boot();
}
