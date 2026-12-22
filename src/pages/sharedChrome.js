// @ts-check
/**
 * Единая оболочка приложения: верхняя панель, боковая/мобильная навигация,
 * линия прогресса маршрута партии, учебные подсказки режима Обучение, модальные окна и подвал.
 */

import { esc, cleanMd, money, fmtNum, fmtUE } from '../components/format.js';
import { icon, brandMark } from '../components/icons.js';
import { TUTORIAL_STEPS } from '../scenarios/tutorial.js';
import { getCampaignStage } from '../scenarios/campaign.js';
import { computeFinancialPosition } from '../domain/finance.js';

export const EDUCATION_DISCLAIMER = 'Игра использует упрощённую учебную модель. Она не является финансовой, инвестиционной, юридической, бухгалтерской или налоговой консультацией. Реальные правила, расходы и риски могут отличаться.';

export const SCREEN_NAMES = Object.freeze({
  start: 'Стартовый экран',
  'scenario-select': 'Выбор сценария',
  tutorial: 'Знакомство с мастерской',
  'month-overview': 'Обзор месяца',
  planning: 'Планирование',
  'plan-review': 'Финансовый план и проверка',
  resolving: 'Расчёт месяца',
  'month-result': 'Результат месяца',
  'campaign-summary': 'Итоги кампании',
  journal: 'Журнал и графики',
  glossary: 'Справочник',
  settings: 'Настройки',
  recovery: 'Восстановление',
  error: 'Безопасное сообщение',
});

/** Подпись кнопки «Назад» — всегда называет тот экран, куда действительно вернёт игрока. */
export function auxBackText(ctx) {
  const s = (ctx && ctx.session) || {};
  if (s.auxBackText && typeof s.auxBackText === 'string') return s.auxBackText;
  return backTextForScreen(s.returnTo || 'start');
}

export function backTextForScreen(screenId) {
  const map = {
    start: 'Назад: на стартовый экран',
    'scenario-select': 'Назад к выбору сценария',
    tutorial: 'Назад к знакомству с мастерской',
    'month-overview': 'Назад к обзору месяца',
    planning: 'Назад к редактированию плана',
    'plan-review': 'Назад: проверка плана',
    'month-result': 'Назад к результату месяца',
    recovery: 'Назад к восстановлению',
    'campaign-summary': 'Назад: итоги кампании',
    journal: 'Назад в журнал',
    glossary: 'Назад в справочник',
    settings: 'Назад к настройкам',
  };
  return map[screenId] || 'Вернуться назад';
}

/** Чистая (не кликабельная) визуальная лента 4 шагов внутри одного месяца: Обзор → План → Проверка → Факт. */
export function renderPhaseSteps(currentIndex) {
  const cur = Math.max(1, Math.min(4, Number(currentIndex) || 1));
  const steps = [
    [1, 'Обзор', 'Деньги и новости'],
    [2, 'План', 'Ваши решения'],
    [3, 'Проверка', 'Ошибки и прогноз'],
    [4, 'Факт', 'Итог месяца'],
  ];
  return `<ol class="phase-steps-strip" aria-label="Шаги одного месяца — где вы сейчас">${steps.map(([n, name, sub]) => {
    const cls = n === cur ? 'is-current' : (n < cur ? 'is-done' : '');
    const dot = n < cur ? '✓' : String(n);
    return `<li class="phase-step ${cls}"${n === cur ? ' aria-current="step"' : ''}><span class="ps-dot" aria-hidden="true">${dot}</span><span class="ps-txt"><strong>${esc(name)}</strong><small>${esc(sub)}</small></span></li>`;
  }).join('')}</ol>`;
}

export function modeShortTitle(game) {
  if (!game) return '';
  const cfg = game.scenarioConfig || {};
  const m = game.gameMode || game.scenarioId;
  if (m === 'sandbox') {
    const sbLbl = game.customWorkshopLabel || (game.sandboxSettingsSnapshot && game.sandboxSettingsSnapshot.companyLabel) || game.companyLabel || '';
    return sbLbl ? `Песочница · ${sbLbl}` : 'Песочница';
  }
  if (m === 'tutorial') return 'Обучение';
  if (m === 'challenge') return 'Испытание на устойчивость';
  return (cfg.scenario && cfg.scenario.title) || 'Стандарт';
}

/** Показывается ли боковая/компактная навигация активной партии на этом экране. */
export function useGameShell(screen, game) {
  if (!game) return false;
  return ['month-overview', 'planning', 'plan-review', 'month-result', 'campaign-summary', 'journal', 'glossary', 'recovery', 'settings'].includes(screen);
}

function isItemAvailable(id, ctx) {
  const { game, screen } = ctx;
  if (id === 'glossary') return { ok: true, reason: '' };
  if (!game) return { ok: false, reason: 'Партия ещё не начата' };
  if (id === 'journal') return { ok: true, reason: '' };
  if (id === 'overview') {
    // Обзор доступен всегда, но если игрок на восстановлении — предупреждаем честно кнопкой (откроет обзор с призывом закончить восстановление).
    return { ok: true, reason: '' };
  }
  if (id === 'plan') {
    const doneCurrent = (game.completedMonthIndices || []).includes(game.monthIndex);
    if (doneCurrent || game.phase === 'result' || game.phase === 'campaign-summary') {
      return { ok: false, reason: 'Этот месяц уже завершён и записан в «Факт» — изменить его план нельзя. Откройте результат или следующий месяц' };
    }
    if (game.phase === 'recovery' || screen === 'recovery') {
      return { ok: false, reason: 'Сначала завершите шаг восстановления — открыть его можно с текущего экрана' };
    }
    if (screen === 'month-result') {
      return { ok: false, reason: 'Ход месяца уже рассчитан — начните следующий месяц кнопкой «Следующий месяц» в результате' };
    }
    return { ok: true, reason: '' };
  }
  return { ok: true, reason: '' };
}

function isNavCurrent(id, screen) {
  if (id === 'overview') return screen === 'month-overview';
  if (id === 'plan') return screen === 'planning' || screen === 'plan-review';
  if (id === 'journal') return screen === 'journal';
  if (id === 'glossary') return screen === 'glossary';
  if (id === 'settings') return screen === 'settings';
  return false;
}

export function renderNavItems(ctx, layoutClass) {
  const items = [
    { id: 'overview', label: 'Обзор', icon: 'home', action: 'nav-overview' },
    { id: 'plan', label: 'План', icon: 'lamp', action: 'nav-plan' },
    { id: 'journal', label: 'Журнал', icon: 'journal', action: 'nav-journal' },
    { id: 'glossary', label: 'Справочник', icon: 'book', action: 'nav-glossary' },
  ];
  const primary = items.map(it => {
    const av = isItemAvailable(it.id, ctx);
    const cur = isNavCurrent(it.id, ctx.screen);
    if (!av.ok) {
      return `<li><button type="button" class="nav-btn is-disabled" disabled aria-disabled="true" title="${esc(av.reason)}">
        ${icon(it.icon, 18)}<span>${esc(it.label)}</span>
      </button></li>`;
    }
    return `<li><button type="button" class="nav-btn${cur ? ' is-current' : ''}" ${cur ? 'aria-current="page"' : ''} data-action="${it.action}">
      ${icon(it.icon, 18)}<span>${esc(it.label)}</span>
    </button></li>`;
  }).join('');

  const secondary = [
    `<li><button type="button" class="nav-btn${isNavCurrent('settings', ctx.screen) ? ' is-current' : ''}" ${isNavCurrent('settings', ctx.screen) ? 'aria-current="page"' : ''} data-action="open-settings" data-focus-key="nav-settings">${icon('settings', 18)}<span>Настройки</span></button></li>`,
    `<li><button type="button" class="nav-btn" data-action="go-start-menu" data-focus-key="nav-home">${icon('arrowLeft', 18)}<span>В меню</span></button></li>`,
  ].join('');

  return `<ul class="${layoutClass}">${primary}${secondary}</ul>`;
}

export function renderGameTopbar(ctx) {
  const { game, cfg } = ctx;
  const total = game.totalMonths || 6;
  const m = game.monthIndex || 1;
  const isSummary = game.phase === 'campaign-summary' || ctx.screen === 'campaign-summary';
  const periodText = isSummary ? 'Итоги кампании' : `Месяц ${m} из ${total}`;
  const isSandbox = game && game.gameMode === 'sandbox';
  const savePersistent = ctx.storageInfo && ctx.storageInfo.persistent;
  const saveBadge = isSandbox
    ? `<span class="save-pill is-memory" title="Эксперименты песочницы живут в памяти этого окна и не записываются в сохранение кампании">${icon('flask', 15)}<span>Песочница · без сейва</span></span>`
    : (savePersistent
      ? `<span class="save-pill is-ok" title="Прогресс кампании сохранён в этом браузере">${icon('check', 15)}<span>Сохранено</span></span>`
      : `<span class="save-pill is-memory" title="Прогресс кампании хранится только во временной памяти этого окна">${icon('info', 15)}<span>Без перезагрузки</span></span>`);

  return `<header class="app-topbar" data-tour="game-topbar">
    <div class="topbar-inner">
      <div class="topbar-left">
        ${brandMark(30)}
        <div class="topbar-titles">
          <span class="topbar-brand">Финансовая фабрика</span>
          <span class="topbar-context" title="${esc(modeShortTitle(game) + ' · ' + periodText)}">${esc(modeShortTitle(game))} · <strong>${esc(periodText)}</strong></span>
        </div>
      </div>
      <div class="topbar-right">
        ${saveBadge}
        <button type="button" class="btn btn-sm btn-ghost topbar-tour-btn" data-action="open-ui-guide" data-focus-key="topbar-ui-guide" aria-label="Как пользоваться сайтом: памятка и тур с подсветкой">
          ${icon('compass', 18)}<span class="topbar-tour-full">Как работать</span><span class="topbar-tour-short">Тур</span>
        </button>
        <button type="button" class="btn btn-sm btn-ghost topbar-help-btn" data-action="nav-glossary" data-focus-key="topbar-help" aria-label="Открыть справочник">
          ${icon('question', 18)}<span class="topbar-help-text">Справка</span>
        </button>
      </div>
    </div>
    ${(!savePersistent && !isSandbox) ? `<div class="storage-warning-bar" role="status">
      <span>${icon('info', 16)}</span>
      <p>${esc('Не удалось сохранить прогресс для перезагрузки страницы: ' + 'в этом окружении хранилище браузера ограничено. Можно продолжить игру сейчас, но при закрытии или перезагрузке вкладки прогресс сотрётся')}</p>
    </div>` : ''}
  </header>`;
}

/** Простая верхняя панель для экранов вне активного хода (старт, выбор сценария, обучение-вводный). */
export function renderSimpleTopbar(ctx, opts = {}) {
  return `<header class="app-topbar simple-topbar">
    <div class="topbar-inner">
      <div class="topbar-left">
        ${brandMark(32)}
        <div class="topbar-titles">
          <span class="topbar-brand">Финансовая фабрика</span>
          ${opts.subtitle ? `<span class="topbar-context">${esc(opts.subtitle)}</span>` : '<span class="topbar-context">Мастерская настольных ламп «Люмен»</span>'}
        </div>
      </div>
      <div class="topbar-right">
        ${opts.showHome ? `<button type="button" class="btn btn-sm btn-secondary simple-home-btn" data-action="go-start-plain" data-focus-key="simple-home" aria-label="Перейти в главное меню">${icon('home', 16)}<span>В меню</span></button>` : ''}
        <button type="button" class="btn btn-sm btn-secondary topbar-tour-btn" data-action="open-ui-guide" data-focus-key="simple-ui-guide" aria-label="Как пользоваться сайтом: памятка и тур с подсветкой">${icon('compass', 17)}<span class="topbar-tour-full">Тур по сайту</span><span class="topbar-tour-short">Тур</span></button>
        <button type="button" class="btn btn-sm btn-secondary simple-set-btn" data-action="open-settings" data-focus-key="simple-settings" aria-label="Открыть настройки интерфейса">${icon('settings', 17)}<span class="btn-label-wide">Настройки</span></button>
        <button type="button" class="btn btn-sm btn-secondary simple-gloss-btn" data-action="nav-glossary" data-focus-key="simple-glossary" aria-label="Открыть справочник">${icon('question', 17)}<span class="btn-label-wide">Справочник</span></button>
      </div>
    </div>
  </header>`;
}

/** Маршрут партии: компактная линия 6 (или totalMonths) шагов, только факт завершённых месяцев + текущий. */
export function renderProgressRoute(game, extraNote = '') {
  const total = game.totalMonths || 6;
  const cur = Math.min(total, game.monthIndex || 1);
  const doneSet = new Set(game.completedMonthIndices || []);
  const items = [];
  for (let i = 1; i <= total; i++) {
    const done = doneSet.has(i) || i < cur;
    const current = i === cur && !done;
    const cls = done ? 'is-done' : (current ? 'is-current' : '');
    const mark = done ? '✓' : String(i);
    const srText = done ? `Месяц ${i} — завершён` : (current ? `Месяц ${i} — текущий` : `Месяц ${i} — впереди`);
    items.push(`<li class="route-step ${cls}" ${current ? 'aria-current="step"' : ''} title="${esc(srText)}">
      <span class="route-dot" aria-hidden="true">${mark}</span>
      <span class="sr-only">${esc(srText)}</span>
    </li>`);
  }
  return `<div class="progress-route-card" data-focus-anchor="progress-route" data-tour="route-progress">
    <div class="progress-route-head">
      <strong>Маршрут кампании: месяц ${cur} из ${total}</strong>
      <span class="muted">${esc(doneSet.size ? `Завершено ходов: ${doneSet.size}` : 'Ни один месяц ещё не завершён')}${extraNote ? ` · ${esc(extraNote)}` : ''}</span>
    </div>
    <ol class="route-track" aria-label="Прогресс по месяцам кампании">${items.join('')}</ol>
  </div>`;
}

/** Учебный блок подсказок Обучения (шаги по месяцу из TUTORIAL_STEPS, 2 уровня подсказок: short/full, скрываемый). */
export function renderTutorialHint(ctx, variant = 'overview') {
  const { game, session, settings } = ctx;
  if (!game || game.gameMode !== 'tutorial') return '';
  const level = (game.hintsLevel || session.hintsLevel || (settings && settings.hintsLevel) || 'full');
  if (level === 'short' && session.hideShortHints) return '';
  const m = game.monthIndex || 1;
  const hiddenMonths = session.tutorialHiddenMonths || [];
  const hiddenThis = hiddenMonths.includes(`${variant}-${m}`);

  // Подбираем шаги TUTORIAL_STEPS, подходящие месяцу: шаги 1–6 идут по порядку, на месяц m берём шаг с таким номером, если есть.
  const step = TUTORIAL_STEPS.find(s => s.stepNumber === m) || TUTORIAL_STEPS[Math.min(TUTORIAL_STEPS.length - 1, m - 1)];
  if (!step) return '';

  const hideKey = `${variant}-${m}`;
  if (hiddenThis) {
    return `<div class="tut-hint-collapsed">
      <button type="button" class="btn btn-sm btn-secondary" data-action="show-tutorial-hint" data-hide-key="${esc(hideKey)}" data-focus-key="show-tut-${esc(hideKey)}">${icon('question', 16)}<span>Показать учебную подсказку: «${esc(step.title)}»</span></button>
    </div>`;
  }

  const isShort = level === 'short';
  const screenHint = variant === 'overview'
    ? `Перед вами обзор месяца ${m}. Откройте карточку мастерской и найдите деньги, резерв и склад — потом нажмите «Составить план».`
    : `Вы сейчас в плане месяца ${m}: меняйте поля и смотрите «Оценку до события» справа — деньги и склад при этом не меняются.`;

  return `<section class="tut-hint-card" aria-label="Подсказка обучения">
    <div class="tut-hint-head">
      <span class="tut-hint-badge">${icon('book', 16)} Подсказка обучения · ${isShort ? 'короткая' : 'шаг ' + step.stepNumber}</span>
      <div class="tut-hint-head-actions">
        ${!isShort ? `<button type="button" class="btn btn-xs btn-ghost" data-action="open-step-help" data-step-id="${esc(step.id)}" data-focus-key="step-help-${esc(step.id)}">Правило шага</button>` : ''}
        <button type="button" class="btn btn-xs btn-ghost" data-action="hide-tutorial-hint" data-hide-key="${esc(hideKey)}" data-focus-key="hide-tut-${esc(hideKey)}" aria-label="Скрыть эту подсказку — можно вернуть кнопкой ниже">Скрыть</button>
      </div>
    </div>
    <h3 class="tut-hint-title">${esc(step.title)}</h3>
    <p class="tut-hint-text">${esc(variant === 'planning' && step.suggestedScreen === 'planning' ? step.action : (isShort ? step.goal : screenHint))}</p>
    ${!isShort && variant === 'overview' && m === 1 ? `<p class="tut-hint-extra">${esc(step.action)}</p>` : ''}
  </section>`;
}

/** Единый подвал с локальностью и предупреждением об учебной модели. */
export function renderAppFooter(ctx) {
  const st = ctx.storageInfo || {};
  const storageText = st.persistent !== false
    ? 'Прогресс сохраняется локально в этом браузере на этом устройстве и никуда не отправляется.'
    : 'Сейчас используется временная память окна (хранилище браузера недоступно).';
  return `<footer class="app-footer">
    <p class="footer-disclaimer">${esc(EDUCATION_DISCLAIMER)}</p>
    <p class="footer-meta">Все суммы — в условных единицах (УЕ), а не в реальной валюте. ${esc(storageText)} Работает офлайн без сервера и аккаунта.</p>
  </footer>`;
}

/** Полная оболочка для внутренних экранов игры. */
export function renderGameShell(ctx, mainHtml, opts = {}) {
  const { game, screen } = ctx;
  const showNav = useGameShell(screen, game);
  const body = `<main class="app-main${showNav ? '' : ' app-main-single'}" id="main-content" tabindex="-1"${opts.busy ? ' aria-busy="true"' : ''}>
    ${mainHtml}
  </main>`;
  if (!showNav) {
    return `${renderGameTopbar(ctx)}
      <div class="single-shell-wrap">${body}</div>
      ${renderAppFooter(ctx)}`;
  }
  return `${renderGameTopbar(ctx)}
    <div class="shell-grid">
      <aside class="side-nav-wrap" aria-label="Навигация по партии" data-tour="side-nav">
        <nav aria-label="Разделы игры">${renderNavItems(ctx, 'side-nav-list')}</nav>
        ${renderPositionMiniCard(ctx)}
      </aside>
      <div class="shell-content">
        <nav class="mobile-nav-strip" aria-label="Разделы игры (компактно)" data-tour="mobile-nav">${renderNavItems(ctx, 'mobile-nav-list')}</nav>
        ${body}
      </div>
    </div>
    ${renderAppFooter(ctx)}`;
}

export function renderPositionMiniCard(ctx) {
  const pos = computeFinancialPosition(ctx.game);
  return `<div class="side-mini-card" title="${esc(pos.note)}">
    <p class="side-mini-title">Финансовое положение <span class="muted">(учебная оценка)</span></p>
    <p class="side-mini-value">${money(pos.netPosition)}</p>
    <p class="side-mini-note">Деньги и активы минус долги. Не складывайте с деньгами — деньги уже входят сюда.</p>
    <button type="button" class="btn btn-xs btn-text-dark" data-action="open-term" data-term="Баланс">Что входит?</button>
  </div>`;
}

/** Нейтральный экран состояния resolving. */
export function renderResolvingScreen(ctx) {
  const m = ctx.game ? ctx.game.monthIndex : 1;
  return `<a class="skip-link" href="#main-content">Перейти к содержимому</a>
    ${renderGameTopbar(ctx)}
    <main class="resolving-wrap" id="main-content" tabindex="-1" aria-busy="true">
      <div class="card resolving-card" role="status" aria-live="polite">
        <div class="resolving-mark">${icon('lamp', 32)}</div>
        <h1 id="page-title" tabindex="-1">Завершаем месяц ${m}…</h1>
        <p class="lead">Применяем один раз ваш подтверждённый план: производство, продажи, поступления от клиентов и очередь платежей.</p>
        <p class="muted">Деньги и запасы пересчитываются только здесь и ровно один раз — повторная отправка уже заблокирована.</p>
      </div>
    </main>`;
}

/** Модальный слой (вызывается вне #app, в #modal-root, чтобы изоляция фона была простой и надёжной). */
export function renderModalLayer(modal) {
  if (!modal) return '';
  const boxClass = modal.wide ? 'modal-card modal-wide' : 'modal-card';
  return `<div class="modal-backdrop" data-backdrop="true">
    <div class="${boxClass}" role="dialog" aria-modal="true" aria-labelledby="modal-title"${modal.descId ? ` aria-describedby="${esc(modal.descId)}"` : ''} data-modal-type="${esc(modal.type)}">
      ${modal.html}
    </div>
  </div>`;
}
