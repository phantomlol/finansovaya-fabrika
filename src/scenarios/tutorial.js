// @ts-check
/**
 * Пошаговый обучающий режим (9.1 промта, 4.2–4.4, SPEC §3.4).
 *
 * Модуль управляет СОСТОЯНИЕМ УЧЕБНЫХ ПОДСКАЗОК И ЧЕРНОВИКОМ ПЛАНА (для поля session интерфейса и draftPlan),
 * и никогда не переписывает `game` (деньги, склад, долги и отчёты завершённых месяцев меняет только ядро `executeMonth`).
 *
 * Гарантии 9.1:
 * - ровно 6 последовательных коротких шагов с `goal` (цель), `action` (действие), `explanation` (пояснение),
 *   `canCancelInput: true` (возможность отменить ввод до подтверждения — отдельное состояние черновика);
 * - одновременно видно НЕ БОЛЬШЕ ОДНОЙ крупной подсказки (`getVisibleTutorialHints(guide).length <= 1`);
 * - игрок может закрыть крупную подсказку (`dismissTutorialStepHint`) — она не считается пройденной принудительно,
 *   но вся важная информация по этому шагу остаётся доступной через кнопку справки «?» (`openTutorialHelp`);
 * - в режиме Обучение события строго фиксированы по месяцам (см. `TUTORIAL_EVENTS_BY_MONTH` и `modes.js`).
 */

import { clone } from '../domain/math.js';
import { defaultDraftPlanForMonth } from '../domain/resolveMonth.js';

export const TUTORIAL_STEPS = Object.freeze([
  Object.freeze({
    id: 'tut-step-1-meet-workshop',
    stepNumber: 1,
    title: 'Познакомиться с мастерской и стартовым капиталом',
    goal: 'Понять, чем мастерская торгует, сколько денег у неё есть на старте и что входит в начальный капитал владельца.',
    action: 'Откройте карточку мастерской «Люмен» на сводке месяца и найдите три строки: «Деньги на счету», «Резерв» и «Сырьё на складе». Подтверждать ход пока не нужно.',
    explanation: 'Мастерская «Люмен» выпускает настольные лампы в учебных единицах УЕ. На счету в начале 2 400 УЕ, и внутри этой суммы 300 УЕ помечены как резерв: резерв — это не 2 400 + 300 УЕ сверху, а часть тех же денег. На складе лежит 80 комплектов сырья на сумму 400 УЕ (по 5 УЕ за комплект). Поэтому начальный капитал владельца — 2 800 УЕ = 2 400 денег + 400 УЕ сырья (готовых ламп на старте пока нет).',
    helpText: 'Разница между кассой и капиталом: касса — это только деньги на счету. Финансовое положение (учтённая чистая позиция в этой модели) считается как деньги плюс долги покупателей (открытые счета AR), плюс учётная стоимость сырья на складе и готовой продукции, минус ваши долги поставщикам и остаток основного долга по займам. Подробные формулы можно открыть в справочнике («?») в любой момент, даже после того как вы закрыли подсказку.',
    suggestedScreen: 'tutorial',
    inputFields: [],
    canCancelInput: true,
    canDismissHint: true,
    helpButtonLabel: '?',
    helpTopic: 'capital-reserve',
    cancelNote: 'До подтверждения месяца любой ввод в плане можно отменить кнопкой «Отменить изменения» — на деньги и склад это не повлияет.',
  }),
  Object.freeze({
    id: 'tut-step-2-price-small-batch',
    stepNumber: 2,
    title: 'Установить цену и произвести небольшую партию',
    goal: 'Задать свою цену за лампу и разумный план выпуска в пределах мощности и сырья, посмотрев прогноз до фиксации решения.',
    action: 'В плане месяца 1 выберите цену (подсказочный ориентир — 20 УЕ за лампу) и небольшую партию выпуска, например 40–60 ламп. Проверьте поле закупки сырья: на складе уже есть 80 комплектов (1 комплект нужен на 1 начатую лампу), поэтому маленькой партии хватит даже без закупки. Нажмите «Проверить план», но пока не «Завершить месяц».',
    explanation: 'В месяце оборудование способно выпустить в среднем до 100 ламп, но только если хватит сырья и рабочих (1 комплект = 1 начатая лампа). Каждая начатая лампа требует прямых выплат 4 УЕ (сверх учтённой стоимости сырья в себестоимости). Пока вы не подтвердили ход, движок только считает прогноз (`simulateMonth`): деньги не списываются, сырьё не списывается, месяц не закрывается.',
    helpText: 'Прогноз спроса показывает не одно обещанное число, а диапазон (в Обучении ±5% вокруг центрального ориентира при базовом шуме сценария; переключатель «Фиксированный спрос в обучении» в настройках позволяет преподавателю поставить шум 0% для будущих месяцев). Чем выше цена относительно базовой 20 УЕ, тем ниже ценовой множитель спроса, и наоборот. Это компромисс цены и количества покупателей, а не правило «всегда ставь максимум или минимум».',
    suggestedScreen: 'planning',
    inputFields: ['price', 'production', 'purchaseRaw'],
    canCancelInput: true,
    canDismissHint: true,
    helpButtonLabel: '?',
    helpTopic: 'price-and-production-limit',
    cancelNote: 'Отмена ввода (`cancelTutorialDraftEdit`) возвращает все изменённые поля черновика к последнему сохранённому (неподтверждённому ходом) плану — кнопка активна в любой момент до подтверждения.',
  }),
  Object.freeze({
    id: 'tut-step-3-calc-revenue-cost-stock',
    stepNumber: 3,
    title: 'Рассчитать выручку, переменные расходы и остаток товара',
    goal: 'Посчитать ожидаемую выручку, себестоимость проданных ламп и понять, какой товар останется на складе.',
    action: 'На панели «Прогноз» откройте «Посмотреть расчёт» и сопоставьте три величины: план выпуска (ламп), ожидаемые продажи (ламп) и остаток готовой продукции на конец (ламп). Нажмите «Отменить изменения», если хотите вернуть прошлый черновик, или измените цену/выпуск заново и посмотрите новый расчёт.',
    explanation: 'Выручка — это цена, умноженная на фактически проданные лампы, а не на произведённые! Если выпущено годных 80 ламп, а продано 60, то выручка = 60 × цена, а 20 ламп остаются на складе как запас. Себестоимость проданного товара (COGS) — это учётная стоимость сырья и прямых выплат, которая списывается в расходы именно на проданное количество (запас на складе ещё ждёт продажи). Постоянные расходы (аренда 350 УЕ в Обучении) платятся каждый месяц одинаково — независимо от объёма.',
    helpText: 'Производственная партия складывается из стоимости израсходованного сырья (по средней учётной стоимости склада сырья) и прямых выплат 4 УЕ на каждую начатую лампу. Бракованные лампы не попадают на склад, их стоимость ложится на годные лампы этой партии — поэтому при высоком браке одна годная лампа «обходится» мастерской дороже. Вся прибыль в модели считается по формуле: валовая прибыль = выручка − себестоимость проданного; далее вычитаются постоянные, операционные расходы, проценты и учебный налог 5% от положительной прибыли до налога.',
    suggestedScreen: 'planning',
    inputFields: ['price', 'production'],
    canCancelInput: true,
    canDismissHint: true,
    helpButtonLabel: '?',
    helpTopic: 'revenue-cogs-stock',
    cancelNote: 'Можно сколько угодно раз менять цену и выпуск и откатывать их к последнему черновику кнопкой отмены — прогноз пересчитывается мгновенно без траты денег.',
  }),
  Object.freeze({
    id: 'tut-step-4-client-pays-part-later',
    stepNumber: 4,
    title: 'Увидеть, что заказчик оплачивает часть покупки позже',
    goal: 'Различить признанную выручку и фактические деньги на счету из-за отложенных счетов покупателей.',
    action: 'В календаре платежей и строке поступлений найдите блок «Сразу при отгрузке» и «Отложенные счета покупателей (AR)» (в Обучении 70% выручки приходит сразу и 30% через месяц). Увидеть фактический перенос счетов можно будет и в событии месяца 3 — все правила фиксированы заранее.',
    explanation: 'Когда лампа отгружена, выручка признана сразу за всю сумму продажи. Но деньги на счёт приходят по частям: например, при базовых условиях 70% выручки поступает сегодня, а 30% оформляются счетами к покупателям со сроком оплаты в следующем месяце — это дебиторская задолженность (AR). Долг клиентов — это ваше право на деньги в будущем, а не живые деньги в кассе для сегодняшней аренды.',
    helpText: 'Пример: выручка по продажам составила 1 520 УЕ. В кассу при отгрузке сразу поступило 70% = 1 064 УЕ, а ещё 456 УЕ записаны в счета клиентов со сроком через месяц (счета разбиваются на части до 300 УЕ, и первый идёт условному дилеру «Студия «Свет»»). Если в следующем месяце один из дилеров попросит перенести оплату уже отложенного счёта ещё на месяц, выручка прошлого месяца не изменится, но денег в месяце переноса придёт меньше.',
    suggestedScreen: 'planning',
    inputFields: ['production', 'purchaseRaw', 'desiredReserve'],
    canCancelInput: true,
    canDismissHint: true,
    helpButtonLabel: '?',
    helpTopic: 'revenue-vs-cash-ar',
    cancelNote: 'Любые правки плана закупки, рекламы или желаемого резерва можно отменить до нажатия «Завершить месяц».',
  }),
  Object.freeze({
    id: 'tut-step-5-plan-vs-fact-cash',
    stepNumber: 5,
    title: 'Сравнить план с фактом и объяснить денежный остаток',
    goal: 'На экране итогов месяца найти разницу между ожиданием и фактом и понять, откуда взялась сумма денег на конец месяца.',
    action: 'После завершения хода откройте таблицу «План / Факт / Причина расхождения» на экране результата месяца и вкладку «Деньги». Найдите три суммы: «Деньги на начало», «Поступило денег» и «Уплачено по счетам», а затем сверьте «Деньги на конец».',
    explanation: 'Факт может отличаться от плана даже без ошибок: фактический спрос находится внутри объявленного диапазона ±5%, количество бракованных ламп считается по округлённой доле брака от партии, а поступления от клиентов зависят от сроков старых и новых счетов. Денежный остаток в конце — это не прибыль, а сумма начальных денег плюс все реально пришедшие наличные минус все реально оплаченные суммы (включая погашение тела займа, если займ уже есть).',
    helpText: 'Прибыль и денежный поток могут двигаться в разные стороны: мастерская может показать положительную прибыль (например, за счёт продаж с отсрочкой оплаты), но денег на счету станет меньше, потому что часть оплат придёт только в следующем месяце, а закупка сырья или взнос по займу уже потребовали денег сегодня (погашение основного долга уменьшает деньги и долг, но не прибыль).',
    suggestedScreen: 'month-result',
    inputFields: [],
    canCancelInput: true,
    canDismissHint: true,
    helpButtonLabel: '?',
    helpTopic: 'plan-fact-cash-bridge',
    cancelNote: 'Уже завершённый месяц нельзя «отменить» — его отчёт неизменяем, — а новый ввод для следующего месяца можно отменять до подтверждения следующего хода.',
  }),
  Object.freeze({
    id: 'tut-step-6-reserve-known-event',
    stepNumber: 6,
    title: 'Создать резерв и пережить заранее известное событие',
    goal: 'Осознанно выбрать размер защищённого резерва (метку желаемого запаса денег) и подготовить кассу к карточке, которая уже открыта в Новостях.',
    action: 'Перейдите к месяцу 4 (когда открывается обслуживание и карточка обслуживания известна в Новостях до плана) и установите поле «Желаемый резерв» в плане, сравнив его с ближайшими счетами в календаре. Затем можно нажать «Что если?» и сравнить 2–3 варианта плана без изменения основной партии.',
    explanation: 'Защищённый резерв — это сумма денег на счету, которую очередь платежей старается оставить нетронутой при оплате текущих счетов месяца. Если свободных денег сверх этого порога не хватит на наступившие счета, игра не проигрывается «внезапно» и не берёт за вас автокредит: открывается спокойный экран «Восстановление», где вы сами решаете, выпустить ли часть резерва на оплату счетов, продать ли запасы срочно или перенести срок бизнес-счетов. Но резерв — не бесплатная магия: пока деньги лежат под этой меткой, они недоступны для большей рекламы или закупок прямо сейчас, а при большом счёте самого резерва может не хватить.',
    helpText: 'В Обучении все карточки идут строго по зафиксированному списку месяцев (месяц 1 «Любопытство к новой лампе», месяц 2 «Покупатели сравнивают цены», месяц 3 «Клиент платит позже», месяц 4 «Обслуживание сейчас или мелкий ремонт потом», месяц 5 «Срочный заказ студии «Кампус»», месяц 6 — поставщик и крупный дилер). Так преподаватель и тестировщик воспроизводят один и тот же маршрут при одном и том же seed.',
    suggestedScreen: 'planning',
    inputFields: ['desiredReserve', 'maintenance', 'ads'],
    canCancelInput: true,
    canDismissHint: true,
    helpButtonLabel: '?',
    helpTopic: 'reserve-and-known-events',
    cancelNote: 'Поле «Желаемый резерв» — это лишь настройка вашего будущего плана: до нажатия «Завершить месяц» его значение можно отменить или вернуть к текущему фактическому резерву на счету.',
  }),
]);

export function getTutorialSteps() {
  return clone(TUTORIAL_STEPS);
}

export function getTutorialStepById(stepId) {
  return TUTORIAL_STEPS.find(s => s.id === stepId) || null;
}

/** Состояние учебного маршрута подсказок — хранится в session (не в доменных ресурсах game). */
export function createTutorialGuide(options = {}) {
  const g = {
    kind: 'tutorial-guide-9-1',
    currentStepIndex: 0,
    completedStepIds: [],
    dismissedStepIds: [], // скрытые крупные карточки текущих шагов — сами шаги остаются доступны и через «?»
    maxLargeHintsAtOnce: 1,
    hintsDismissedCount: 0,
    stepsCompletedCount: 0,
    helpOpenedCount: 0,
    fixedEventOrderNote: 'В режиме Обучение события строго фиксированы по месяцам в конфигурации (7 учебных карточек за 6 месяцев).',
  };
  if (options.startAtStepId) {
    const idx = TUTORIAL_STEPS.findIndex(s => s.id === options.startAtStepId);
    if (idx >= 0) g.currentStepIndex = idx;
  }
  return g;
}

export function isTutorialCompleted(guide) {
  return TUTORIAL_STEPS.every(s => (guide?.completedStepIds || []).includes(s.id));
}

export function getCurrentTutorialStep(guide) {
  if (!guide) return TUTORIAL_STEPS[0];
  if (isTutorialCompleted(guide)) return null;
  // Первый незавершённый шаг — сохраняет строгую последовательность 1..6, даже если игрок закрывал карточку подсказки.
  return TUTORIAL_STEPS.find(s => !(guide.completedStepIds || []).includes(s.id)) || null;
}

/**
 * Список видимых крупных подсказок прямо сейчас. Длина строго 0 или 1 (никогда больше 1!).
 * Каждая содержит ровно одну крупную карточку цели/действия/пояснения и кнопку закрытия + указание на значок «?».
 */
export function getVisibleTutorialHints(guide) {
  const step = getCurrentTutorialStep(guide);
  if (!step) return [];
  const dismissed = (guide?.dismissedStepIds || []).includes(step.id);
  if (dismissed) return [];
  return [
    {
      isLargeTutorialHint: true,
      stepId: step.id,
      stepNumber: step.stepNumber,
      totalSteps: TUTORIAL_STEPS.length,
      progressText: `Шаг ${step.stepNumber} из ${TUTORIAL_STEPS.length}`,
      title: step.title,
      goal: step.goal,
      action: step.action,
      explanation: step.explanation,
      canCancelInput: true,
      cancelNote: step.cancelNote,
      dismissLabel: 'Скрыть подсказку',
      canCloseHint: true,
      helpIconLabel: '?',
      helpAccessText: `После закрытия эта подсказка и правила шага ${step.stepNumber} остаются доступны через значок справки «?» (тема «${step.title}»).`,
    },
  ];
}

/**
 * Игрок закрывает (скрывает) крупную подсказку шага.
 * Шаг НЕ помечается пройденным автоматически (это просто скрытие карточки подсказки), но информация остаётся доступной через «?».
 */
export function dismissTutorialStepHint(guide, stepId = null) {
  const step = stepId ? getTutorialStepById(stepId) : getCurrentTutorialStep(guide);
  if (!step) return clone(guide || createTutorialGuide());
  const next = clone(guide);
  next.dismissedStepIds = Array.from(new Set([...(next.dismissedStepIds || []), step.id]));
  next.hintsDismissedCount = (next.hintsDismissedCount || 0) + 1;
  return next;
}

/**
 * Повторное открытие видимой подсказки текущего шага (если её только что скрыли) — например, по явному желанию игрока из «?».
 */
export function showTutorialStepHintAgain(guide, stepId = null) {
  const next = clone(guide);
  const targetId = stepId || (next.dismissedStepIds || [])[next.dismissedStepIds.length - 1];
  next.dismissedStepIds = (next.dismissedStepIds || []).filter(id => id !== targetId);
  return next;
}

/**
 * Помечает текущий шаг последовательности завершённым и открывает следующий незавершённый шаг.
 * Идемпотентна: повторный вызов с тем же уже пройденным stepId не добавляет дублей и не перескакивает два шага вперёд.
 */
export function completeTutorialStep(guide, stepId = null) {
  const current = getCurrentTutorialStep(guide);
  const next = clone(guide);
  const target = stepId ? getTutorialStepById(stepId) : current;
  if (!target) return next;

  if (!(next.completedStepIds || []).includes(target.id)) {
    // Если вызывают для текущего шага — завершаем текущий. Если явно передан другой ранний незавершённый — завершаем его (не прыгая через будущие без вызова).
    next.completedStepIds.push(target.id);
  }
  const allDone = TUTORIAL_STEPS.every(s => next.completedStepIds.includes(s.id));
  next.currentStepIndex = allDone
    ? TUTORIAL_STEPS.length
    : TUTORIAL_STEPS.findIndex(s => !next.completedStepIds.includes(s.id));
  next.stepsCompletedCount = next.completedStepIds.length;
  // Следующий шаг снова показывается с одной видимой крупной подсказкой (его карточку можно будет скрыть отдельно).
  return next;
}

/**
 * Вся важная информация о шаге (и даже дополнительная статья) доступна через значок «?» — и после закрытия подсказки, и после прохождения шага!
 */
export function openTutorialHelp(guide, stepIdOrTopic = null) {
  let step = stepIdOrTopic ? getTutorialStepById(stepIdOrTopic) : getCurrentTutorialStep(guide);
  if (!step && stepIdOrTopic) {
    step = TUTORIAL_STEPS.find(s => s.helpTopic === stepIdOrTopic || s.id === stepIdOrTopic) || null;
  }
  if (!step) {
    step = TUTORIAL_STEPS[0]; // справка «первые правила мастерской» — никогда не падает в пустоту
  }
  const next = guide ? clone(guide) : createTutorialGuide();
  next.helpOpenedCount = (next.helpOpenedCount || 0) + 1;
  return {
    helpButtonLabel: '?',
    title: `Шаг ${step.stepNumber}. ${step.title}`,
    topicId: step.helpTopic,
    stepId: step.id,
    goal: step.goal,
    action: step.action,
    explanation: step.explanation,
    fullArticle: `${step.goal} ${step.explanation} ${step.helpText} ${step.cancelNote}`,
    text: `${step.goal}\n\nЧто сделать: ${step.action}\n\nПояснение: ${step.explanation}\n\nПодробнее: ${step.helpText}\n\nОтмена ввода: ${step.cancelNote}`,
    importantInfoRemainsAvailable: true,
    availableAfterDismiss: (guide?.dismissedStepIds || []).includes(step.id),
    availableAfterCompletion: (guide?.completedStepIds || []).includes(step.id),
  };
}

/**
 * Начало редактирования черновика плана ДО подтверждения хода.
 * Ничего в доменном `game` не меняет — редактируется только отдельный черновик намерений.
 */
export function beginTutorialDraftEdit(committedDraftPlan) {
  const saved = clone(committedDraftPlan);
  return {
    savedDraft: clone(saved),
    draft: clone(saved),
    dirty: false,
    confirmedTurn: false,
  };
}

/**
 * Изменение одного или нескольких полей черновика плана (до подтверждения). Исходный `savedDraft` остаётся нетронутым — для отмены!
 */
export function updateTutorialDraftEdit(editState, patch) {
  if (!editState || typeof editState !== 'object') throw new Error('Нужен объект черновика из beginTutorialDraftEdit');
  const patchObj = (patch && typeof patch === 'object') ? patch : {};
  return {
    ...clone(editState),
    draft: { ...clone(editState.draft), ...clone(patchObj) },
    dirty: JSON.stringify({ ...editState.draft, ...patchObj }) !== JSON.stringify(editState.savedDraft),
    confirmedTurn: false,
  };
}

/**
 * ОТМЕНА ВВОДА ДО ПОДТВЕРЖДЕНИЯ: возвращает все поля черновика точно к последнему сохранённому `savedDraft`.
 * Деньги, склад и `game` в эту функцию не передаются — отмена заведомо не может списать деньги или сломать партию.
 */
export function cancelTutorialDraftEdit(editState) {
  if (!editState || typeof editState !== 'object') throw new Error('Нужен объект черновика из beginTutorialDraftEdit');
  const restored = clone(editState.savedDraft);
  return {
    ...clone(editState),
    draft: clone(restored),
    dirty: false,
    cancelledLastEdit: true,
    confirmedTurn: false,
  };
}

/**
 * Вспомогательная «Отменить» для простого вызова без обёртки editState:
 * возвращает чистую копию черновика, каким он был в `savedDraft` (ничего лишнего не добавляет).
 */
export function restoreDraftBeforeConfirm(savedDraft) {
  return clone(savedDraft);
}

/** Возврат черновика к стандартным начальным значениям текущего месяца (`defaultDraftPlanForMonth` ядра) — тоже только в черновике. */
export function getDefaultDraftForTutorialMonth(game, cfg) {
  return clone(defaultDraftPlanForMonth(game, cfg));
}
