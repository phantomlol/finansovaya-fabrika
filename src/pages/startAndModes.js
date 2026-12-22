// @ts-check
/**
 * Экраны 1–3 (старт, выбор сценария, обучение-знакомство) и стадии подготовки песочницы и «Испытания».
 * Все значения session.screen берутся строго из списка из 14 допустимых — подготовка песочницы и интро «Испытания»
 * оформлены как стадии session.scenarioStage внутри экрана 'scenario-select'.
 */

import { esc, cleanMd, money, fmtUE as fmtUEPlain, fmtNum } from '../components/format.js';
import { icon, brandMark } from '../components/icons.js';
import { workshopSceneSVG } from '../components/workshopScene.js';
import { SCENARIO_MODE_CARDS, createCampaignModeConfig } from '../scenarios/modes.js';
import { SANDBOX_DEFAULTS, SANDBOX_DISCLAIMERS, SANDBOX_FIELD_SPECS, validateSandboxSettings } from '../scenarios/sandbox.js';
import { getChallengeRisks } from '../scenarios/events.js';
import { WELCOME_START_CHOICES, WELCOME_CONSTRAINT_TEXTS } from '../scenarios/campaign.js';
import { EDUCATION_DISCLAIMER, renderSimpleTopbar, renderAppFooter, SCREEN_NAMES } from './sharedChrome.js';

function renderStartScreen(ctx) {
  const sv = ctx.saveInfo || { status: 'none' };
  const hasValidSave = sv.status === 'valid' && sv.envelope && sv.envelope.game;
  const savedGame = hasValidSave ? sv.envelope.game : null;
  const totalM = savedGame ? (savedGame.totalMonths || 6) : 6;
  const curM = savedGame ? (savedGame.monthIndex || 1) : 1;
  const savedModeName = savedGame
    ? (savedGame.gameMode === 'sandbox' ? 'Песочница' : savedGame.gameMode === 'tutorial' ? 'Обучение' : savedGame.gameMode === 'challenge' ? 'Испытание на устойчивость' : 'Стандарт')
    : '';
  const saveSummary = hasValidSave
    ? `<div class="saved-info-box" data-save-kind="valid">
        <p class="saved-info-title">${icon('save', 18)}<strong>Сохранение найдено: ${esc(savedModeName)}</strong></p>
        <p class="saved-info-text">${savedGame.phase === 'campaign-summary' ? `Кампания завершена (пройдено ${fmtNum((savedGame.completedMonthIndices || []).length, 0)} мес. из ${totalM}). Продолжить — открыть итоги.` : `Продолжить можно с месяца ${curM} из ${totalM}. ${(savedGame.completedMonthIndices || []).length > 0 ? `Уже завершено месяцев: ${fmtNum((savedGame.completedMonthIndices || []).length, 0)}.` : 'Месяц ещё не завершался.'}`}</p>
      </div>`
    : (sv.status === 'corrupt'
      ? `<div class="msg msg-warning" role="status">
          <span class="msg-icon">${icon('info', 18)}</span>
          <div class="msg-body">
            <p class="msg-text"><strong>Не удалось прочитать локальный прогресс.</strong> Можно начать новую игру; повреждённые данные не отправляются наружу. Кнопка продолжения здесь не показывается: целостного сохранения нет. Можно начать новую игру или открыть справочник.</p>
          </div>
        </div>`
      : `<div class="no-save-note">
          <p><strong>Сохранённого прогресса в этом браузере пока нет.</strong> Начните новую игру — или сначала откройте справочник с правилами. Прогресс партии хранится локально и появится на этом экране после начала игры.</p>
        </div>`);

  const storageBanner = !ctx.storageInfo.persistent
    ? `<div class="storage-banner-on-start" role="status">
        ${icon('info', 20)}
        <div>
          <strong>Локальное сохранение недоступно в этом окружении.</strong>
          <p>Играть можно прямо сейчас — прогресс держится в памяти открытого окна, но не переживёт его перезагрузку или закрытие. Никакие данные не отправляются наружу.</p>
        </div>
      </div>`
    : '';

  const heroSvg = workshopSceneSVG(null, { forceState: 'start', decorative: true, compact: true });

  return `
    <a class="skip-link" href="#main-content">Перейти к основному содержанию</a>
    <header class="start-topbar">
      <div class="start-topbar-inner">
        <div class="brand-lockup">${brandMark(36)}<span class="brand-lockup-name">Финансовая фабрика</span></div>
        <div class="start-topbar-links">
          <span class="soft-pill start-offline-pill">Офлайн · без регистрации</span>
          <button type="button" class="btn btn-sm btn-secondary start-top-guide-btn" data-action="open-ui-guide" data-focus-key="start-top-guide">${icon('compass', 17)}<span class="start-guide-full">Как пользоваться сайтом</span><span class="start-guide-short">Тур по сайту</span></button>
        </div>
      </div>
    </header>
    <main class="start-main" id="main-content" tabindex="-1">
      <div class="start-layout">
        <section class="start-hero-card" aria-labelledby="start-heading" data-tour="start-hero">
          <div class="start-hero-copy">
            <p class="eyebrow-pill">Учебная браузерная игра без регистрации</p>
            <h1 id="start-heading" class="start-title" tabindex="-1">Финансовая фабрика</h1>
            <p class="start-tagline">Обещание игры: вы за 15–25 минут попробуете роль владельца небольшой мастерской настольных ламп <strong>«Люмен»</strong> и на собственном примере увидите, почему прибыль на бумаге ещё не всегда означает деньги на счету.</p>
            <p class="start-desc">Шесть месяцев решений: какую цену поставить, сколько ламп произвести, сколько сырья закупить и сколько оставить в резерве. Модель считает не только прибыль, но и живые деньги — с задержкой оплаты от клиентов, складом, оборудованием, браком и займами.</p>
            <div class="start-chips" aria-label="Ключевые факты">
              <span class="fact-chip">${icon('clock', 15)} 6 месяцев · 15–25 минут</span>
              <span class="fact-chip">${icon('clients', 15)} Без регистрации и имён</span>
              <span class="fact-chip">${icon('shield', 15)} Все суммы в УЕ (условных единицах)</span>
            </div>
          </div>
          <figure class="start-hero-art" aria-hidden="true">
            ${heroSvg}
            <figcaption class="visually-hidden-caption">Мастерская «Люмен» на старте</figcaption>
          </figure>
        </section>

        <div class="start-storage-slot">${storageBanner}</div>

        <section class="start-actions-card" aria-label="Действия" data-tour="start-actions">
          <div class="start-primary-buttons" data-tour="start-primary-btns">
            <button type="button" class="btn btn-primary btn-lg btn-block" data-action="new-game-main" data-focus-key="start-new-game" >
              ${icon('lamp', 22)}<span>Новая игра</span>
            </button>
            ${hasValidSave ? `<button type="button" class="btn btn-primary-soft btn-lg btn-block" data-action="continue-save" data-focus-key="continue-save">
              ${icon('arrowRight', 20)}<span>Продолжить</span>
            </button>` : ''}
          </div>

          ${saveSummary}

          <div class="ui-tour-box" data-tour="ui-tour-box">
            <div class="utb-head">${icon('compass', 20)}<strong>Освоиться на сайте за 1 минуту</strong></div>
            <p class="utb-text">Покажем на самих кнопках и разделах, где деньги, план, подсказки и как удобно возвращаться назад.</p>
            <div class="ui-tour-box-btns">
              <button type="button" class="btn btn-primary-soft btn-md" data-action="start-ui-tour" data-focus-key="start-ui-tour">${icon('compass', 18)}<span>Тур с подсветкой</span></button>
              <button type="button" class="btn btn-secondary btn-md" data-action="open-ui-guide" data-focus-key="start-ui-guide">${icon('book', 18)}<span>Памятка</span></button>
            </div>
          </div>

          <div class="start-secondary-grid" data-tour="start-secondary">
            <button type="button" class="btn btn-secondary btn-md" data-action="start-tutorial-mode" data-focus-key="start-tutorial">
              ${icon('book', 19)}<span>Обучение</span>
            </button>
            <button type="button" class="btn btn-secondary btn-md" data-action="open-glossary-start" data-focus-key="start-glossary">
              ${icon('journal', 19)}<span>Справочник</span>
            </button>
            <button type="button" class="btn btn-secondary btn-md" data-action="open-sandbox-from-start" data-focus-key="start-sandbox">
              ${icon('flask', 19)}<span>Песочница</span>
            </button>
            <button type="button" class="btn btn-secondary btn-md" data-action="open-settings-start" data-focus-key="start-settings">
              ${icon('settings', 19)}<span>Настройки</span>
            </button>
          </div>
          <p class="start-small-note"><strong>«Обучение»</strong> — учит правилам мастерской и экономике в игре. <strong>«Тур с подсветкой»</strong> выше — учит пользоваться самим сайтом.</p>
        </section>

        <section class="start-cycle-strip" aria-label="Один игровой месяц в четырёх шагах">
          <div class="scs-intro"><strong>Как идёт один месяц:</strong><span>вся партия — это 6 таких циклов</span></div>
          <div class="scs-track">
            <div class="scs-step"><span class="scs-n">1</span><div><strong>Обзор</strong><small>Деньги, склад и новости</small></div></div>
            <div class="scs-arrow" aria-hidden="true">→</div>
            <div class="scs-step"><span class="scs-n">2</span><div><strong>План</strong><small>Цена, выпуск, закупки</small></div></div>
            <div class="scs-arrow" aria-hidden="true">→</div>
            <div class="scs-step"><span class="scs-n">3</span><div><strong>Проверка</strong><small>Прогноз и подсказки</small></div></div>
            <div class="scs-arrow" aria-hidden="true">→</div>
            <div class="scs-step"><span class="scs-n">4</span><div><strong>Факт</strong><small>Отчёт «план / факт»</small></div></div>
          </div>
          <p class="edu-model-inline"><strong>Все суммы</strong> — в учебных условных единицах (УЕ), все компании и события вымышлены. Подробная оговорка об учебной модели — внизу экрана.</p>
        </section>
      </div>
    </main>
${renderAppFooter(ctx)}
  `;
}

function renderScenarioCard(modeKey, card) {
  const isChallenge = modeKey === 'challenge';
  const shortFacts = {
    tutorial: [
      ['book', 'Подсказки', 'Развёрнутые, по одной учебной карточке шаг за шагом'],
      ['chart', 'Спрос', 'Близко к ожидаемому: ±5 % (в настройках можно 0 %)'],
      ['calendar', 'События', 'Фиксированы учебной программой на все 6 месяцев'],
      ['gear', 'Инструменты', 'Базовые с мес. 1; сервис — мес. 4, заём и курсы — мес. 5'],
    ],
    standard: [
      ['bulb', 'Подсказки', 'Короче, но разбор, журнал и формулы всегда открыты'],
      ['chart', 'Спрос', 'Колеблется в пределах ±10 % вокруг ориентира'],
      ['calendar', 'События', 'Учебные события показаны в Новостях до плана'],
      ['gear', 'Инструменты', 'Сервис — мес. 2, курсы — мес. 3, заём — мес. 4'],
    ],
    challenge: [
      ['wallet', 'Стартовые деньги', '2 200 УЕ (метка резерва 250 УЕ уже внутри)'],
      ['shield', 'Риски заранее', 'Все 6 рисков известны, но их порядок скрыт'],
      ['chart', 'Спрос', '±10 % вокруг ориентира (разброс по ключу seed)'],
      ['gear', 'Инструменты', 'Сервис — мес. 2, заём — мес. 3, курсы — мес. 5'],
    ],
  }[modeKey] || [];

  const bannerBadge = modeKey === 'tutorial' ? 'Лучший старт' : (isChallenge ? 'Сложнее и напряжённее' : 'Классическая кампания');
  const bannerIcon = modeKey === 'tutorial' ? 'book' : (isChallenge ? 'shield' : 'lamp');
  const fullRules = [
    ['Время партии', '6 месяцев (обычно 15–25 минут)'],
    ['Подсказки', cleanMd(card.hintsText)],
    ['Спрос', cleanMd(card.demandText)],
    ['События', cleanMd(card.eventsText)],
    ...(isChallenge && card.resourcesText ? [['Ресурсы старта', cleanMd(card.resourcesText)]] : []),
    ['Инструменты по месяцам', cleanMd(card.toolsText)],
  ];

  return `<article class="scenario-card card sc-mode-${esc(modeKey)}${isChallenge ? ' scenario-card-challenge' : ''}" data-mode-card="${esc(modeKey)}">
    <div class="scenario-card-banner scb-${esc(modeKey)}">
      <div class="sc-banner-top">
        <span class="sc-mode-pill">${icon(bannerIcon, 14)}<span>${esc(bannerBadge)}</span></span>
        <span class="sc-time-pill">${icon('clock', 14)}<span>6 мес. · 15–25 мин</span></span>
      </div>
      <h3 class="scenario-card-title">${esc(card.title)}</h3>
      <p class="scenario-card-sub">${esc(cleanMd(card.subtitle))}</p>
    </div>
    <ul class="scenario-fact-list sc-fact-list">
      ${shortFacts.map(f => `<li><span class="sc-f-ico" aria-hidden="true">${icon(f[0], 17)}</span><span class="sc-f-body"><strong>${esc(f[1])}</strong><span>${esc(f[2])}</span></span></li>`).join('')}
    </ul>
    <details class="sc-more-details" data-keep-key="sc-more-${esc(modeKey)}">
      <summary class="sc-more-sum">Полные условия режима подробно</summary>
      <dl class="sc-more-dl">${fullRules.map(([k, v]) => `<div class="sc-more-row"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    </details>
    <div class="scenario-card-footer">
      ${modeKey === 'tutorial'
        ? `<button type="button" class="btn btn-primary btn-md btn-block" data-action="pick-tutorial" data-focus-key="card-tutorial">${icon('book', 18)}<span>Выбрать «Обучение»</span></button>`
        : modeKey === 'standard'
          ? `<button type="button" class="btn btn-primary btn-md btn-block" data-action="request-campaign-start" data-mode="standard" data-focus-key="card-standard">Начать «Стандарт»</button>`
          : `<button type="button" class="btn btn-primary btn-md btn-block" data-action="open-challenge-intro" data-focus-key="card-challenge">Посмотреть ресурсы и риски</button>`}
    </div>
  </article>`;
}

function renderSandboxSetupStage(ctx) {
  const raw = ctx.session.sandboxRaw || { ...SANDBOX_DEFAULTS };
  const checked = validateSandboxSettings(raw);
  const specs = SANDBOX_FIELD_SPECS;

  const renderField = (spec) => {
    const key = spec.key;
    const val = raw[key];
    const strVal = val === undefined || val === null ? '' : String(val);
    const relatedErrs = (checked.errors || []).filter(e => typeof e === 'string' && e.toLowerCase().includes('(' + String(key).toLowerCase() + ')'));
    const hasErr = relatedErrs.length > 0;
    const descBase = spec.type === 'number' ? `sb-help-${key} sb-range-${key}` : `sb-help-${key}`;
    const descAll = hasErr ? `${descBase} sb-err-${key}` : descBase;
    const errHtml = hasErr ? `<p class="field-error-text" id="sb-err-${esc(key)}" data-sb-live-err="1" role="alert">${esc(relatedErrs.join(' '))}</p>` : '';
    if (spec.type === 'select') {
      return `<div class="form-field${hasErr ? ' has-error' : ''}" data-field-wrap="${esc(key)}">
        <label class="field-label" for="sb-${esc(key)}">${esc(spec.label)}</label>
        <p class="field-unit" id="sb-unit-${esc(key)}">${esc(spec.unit || '')}</p>
        <select class="input" id="sb-${esc(key)}" name="${esc(key)}" data-sb-field="${esc(key)}" data-sb-desc-base="${esc(descBase)}" aria-describedby="${esc(descAll)}" aria-invalid="${hasErr ? 'true' : 'false'}">
          ${(spec.options || []).map(o => `<option value="${esc(o.value)}"${String(o.value) === String(val) ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}
        </select>
        <p class="field-help" id="sb-help-${esc(key)}">${esc(spec.hint || '')}</p>
        ${errHtml}
      </div>`;
    }
    if (spec.type === 'text') {
      return `<div class="form-field${hasErr ? ' has-error' : ''}" data-field-wrap="${esc(key)}">
        <label class="field-label" for="sb-${esc(key)}">${esc(spec.label)}</label>
        <p class="field-unit">${esc(spec.unit || '')}</p>
        <input class="input" type="text" id="sb-${esc(key)}" name="${esc(key)}" maxlength="${spec.maxLength || 40}" value="${esc(strVal)}" data-sb-field="${esc(key)}" data-sb-desc-base="${esc(descBase)}" data-raw-keep="1" autocomplete="off" spellcheck="false" aria-invalid="${hasErr ? 'true' : 'false'}" aria-describedby="${esc(descAll)}">
        <p class="field-help" id="sb-help-${esc(key)}">${esc(spec.hint || '')} Только условное вымышленное название мастерской — без имён, фамилий, телефонов и почты.</p>
        ${errHtml}
      </div>`;
    }
    return `<div class="form-field${hasErr ? ' has-error' : ''}" data-field-wrap="${esc(key)}">
      <label class="field-label" for="sb-${esc(key)}">${esc(spec.label)}</label>
      <p class="field-unit">${esc(spec.unit || '')}</p>
      <input class="input input-num" type="text" inputmode="${key === 'materialPrice' || key === 'rentMonthly' ? 'decimal' : 'numeric'}" id="sb-${esc(key)}" name="${esc(key)}" value="${esc(strVal)}" data-sb-field="${esc(key)}" data-sb-desc-base="${esc(descBase)}" data-raw-keep="1" autocomplete="off" aria-describedby="${esc(descAll)}" aria-invalid="${hasErr ? 'true' : 'false'}">
      <p class="field-range" id="sb-range-${esc(key)}">Допустимо: от ${esc(fmtNum(spec.min, 2))} до ${esc(fmtNum(spec.max, 2))} ${esc(spec.unit || '')}. Сейчас: ${esc(strVal === '' ? 'пусто (проверка не пройдена)' : strVal)}.</p>
      <p class="field-help" id="sb-help-${esc(key)}">${esc(spec.hint || '')}</p>
      ${errHtml}
    </div>`;
  };

  const evMode = raw.eventsMode || SANDBOX_DEFAULTS.eventsMode;
  const eventModeExplainer = evMode === 'none'
    ? 'Выбран режим «Без событий»: случайные события и кризисы подрядчика отключены, но колебания спроса покупателей остаются — в песочнице сохраняется шум спроса ±10 % вокруг ориентира.'
    : evMode === 'fixed'
      ? 'Выбран режим «Заданные учебные события»: набор и порядок событий воспроизводятся по указанному seed — удобно для повторения ситуации в группе.'
      : 'Выбран режим «Случайные события»: состав событий зависит от seed. Измените seed, чтобы получить другую последовательность при повторном запуске.';

  return `
    <div class="top-back-bar">
      <button type="button" class="btn btn-sm btn-secondary back-pill-btn" data-action="back-to-scenario-cards" data-focus-key="sb-back-top">${icon('arrowLeft', 16)}<span>Вернуться к выбору сценария</span></button>
      <span class="tb-crumb muted small-text">Выбор сценария → Песочница</span>
    </div>
    <div class="page-header-block">
      <h1 id="page-title" tabindex="-1">Песочница: настройте свою мастерскую</h1>
      <p class="lead">Задайте длину партии (от 3 до 12 месяцев), исходный запас сырья, базовый спрос, цену материала, задержку оплаты клиентов и стоимость аренды. Все параметры условные и предназначены для эксперимента, а не для рыночного прогноза.</p>
      <p class="small-text sb-conditional-note"><strong>Честная оговорка:</strong> ${esc(SANDBOX_DISCLAIMERS.conditionalExperiment)}</p>
    </div>

    <div class="sandbox-intro-grid">
      <div class="card compact-info-card">
        <h2 class="card-subtitle">Как работает песочница</h2>
        <ul class="plain-list">
          <li>Те же честные правила расчёта месяца, что и в кампании, но свои входные параметры.</li>
          <li>Не влияет на «Испытание на устойчивость», не записывается в журнал кампании и не затирает сохранённую кампанию. Отчёт «Факт» внутри песочницы считается тем же движком, но живёт только в памяти текущего окна.</li>
          <li>Песочницу можно перезапустить с текущими настройками или вернуть их к стандартным в один клик (спросит подтверждение).</li>
        </ul>
      </div>
      <div class="card compact-info-card">
        <h2 class="card-subtitle">О колебаниях и шуме</h2>
        <p class="compact-text" id="sandbox-events-mode-note">${esc(eventModeExplainer)}</p>
      </div>
    </div>

    <section class="card sandbox-form-card" aria-labelledby="sb-form-title">
      <div class="card-head-row">
        <h2 id="sb-form-title" class="section-title">Параметры старта</h2>
        <button type="button" class="btn btn-sm btn-secondary" data-action="reset-sandbox-form">Вернуть параметры по умолчанию</button>
      </div>

      <div class="sandbox-events-tabs" role="group" aria-label="Режим событий в песочнице">
        ${[
          { v: 'fixed', label: 'Фиксированные события' },
          { v: 'random', label: 'Случайные события (по seed)' },
          { v: 'none', label: 'Без событий (остаётся шум спроса ±10 %)' },
        ].map(o => `<button type="button" class="chip-btn${evMode === o.v ? ' is-active' : ''}" aria-pressed="${evMode === o.v ? 'true' : 'false'}" data-action="set-sandbox-events-mode" data-value="${o.v}">${esc(o.label)}</button>`).join('')}
      </div>

      ${!checked.ok ? `<div class="msg msg-error sandbox-summary-errors" id="sandbox-errors-box" role="status" tabindex="-1">
        <span class="msg-icon">${icon('alert', 20)}</span>
        <div class="msg-body">
          <p class="msg-head"><strong>Старт пока недоступен — исправьте отмеченные поля (${checked.errors.length}):</strong></p>
          <ul class="msg-list">${checked.errors.map(e => `<li class="msg-text">${esc(e)}</li>`).join('')}</ul>
          <p class="msg-text">Проверка выполняется функцией validateSandboxSettings: игра не запустится с пустыми или выходящими за диапазон значениями.</p>
        </div>
      </div>` : `<div class="msg msg-info sandbox-ok-note" role="status">
        <span class="msg-icon">${icon('check', 20)}</span>
        <div class="msg-body"><p class="msg-text">Все параметры в допустимых пределах. Можно начинать песочницу — откроется обзор первого месяца песочницы.</p></div>
      </div>`}

      <div class="sandbox-fields-grid">
        ${specs.map(s => renderField(s)).join('')}
      </div>

      <div class="sticky-action-bar inline-bar">
        <button type="button" class="btn btn-secondary" data-action="back-to-scenario-cards">${icon('arrowLeft', 16)}<span>К выбору сценария</span></button>
        <button type="button" class="btn btn-primary" data-action="start-sandbox-submit" ${checked.ok ? '' : 'disabled aria-disabled="true"'} data-focus-key="sandbox-start-btn">
          ${icon('flask', 18)}<span>Начать песочницу</span>
        </button>
      </div>
    </section>
  `;
}

function renderChallengeIntroStage(ctx) {
  const cfg = createCampaignModeConfig('challenge');
  const start = cfg.start || {};
  const tools = cfg.tools || {};
  const demoGame = {
    id: 'challenge-preview',
    gameMode: 'challenge',
    scenarioConfig: cfg,
    finishedGoods: start.finishedGoods ?? 0,
    trainingLevel: 0,
    completedMonthIndices: [],
  };
  const riskCards = getChallengeRisks();

  return `
    <div class="top-back-bar">
      <button type="button" class="btn btn-sm btn-secondary back-pill-btn" data-action="back-to-scenario-cards" data-focus-key="ch-back-top">${icon('arrowLeft', 16)}<span>Вернуться к выбору сценария</span></button>
      <span class="tb-crumb muted small-text">Выбор сценария → Испытание</span>
    </div>
    <div class="page-header-block">
      <h1 id="page-title" tabindex="-1">Испытание на устойчивость: 6 рисков</h1>
      <p class="lead">Здесь меньше денег на старте, а обслуживание оборудования и доступ к займу появляются раньше. Вы заранее видите весь состав из шести возможных рисков, но не знаете их порядок.</p>
    </div>

    <div class="challenge-intro-grid">
      <section class="card" aria-labelledby="ch-res-title">
        <h2 id="ch-res-title" class="section-title">Что будет в мастерской на старте</h2>
        <div class="challenge-start-scene">${workshopSceneSVG(demoGame, { forceState: 'start', decorative: true, compact: true })}</div>
        <ul class="kv-list">
          <li><span>Деньги на счету</span><strong>${money(start.cashBalance ?? 2200)}</strong></li>
          <li><span>Резервная метка (внутри суммы на счету, не сверх неё)</span><strong>${money(start.reserveBalance ?? 250)}</strong></li>
          <li><span>Готовые лампы на складе</span><strong>${fmtNum(start.finishedGoods ?? 0, 0)} шт.</strong></li>
          <li><span>Сырьё на складе</span><strong>${fmtNum(start.rawMaterials ?? 60, 0)} компл. (на сумму ${fmtUEPlain(start.rawInventoryValue ?? 300)})</strong></li>
          <li><span>Состояние оборудования</span><strong>${fmtNum(start.equipmentCondition ?? 80, 0)} пунктов из 100</strong></li>
          <li><span>Постоянные расходы и аренда в месяц</span><strong>${money(cfg.economy?.fixedCostMonthly ?? 370)}</strong></li>
          <li><span>Обслуживание оборудования</span><strong>доступно с месяца ${fmtNum(tools.maintenanceFromMonth ?? 2, 0)}</strong></li>
          <li><span>Работа с займом</span><strong>доступна с месяца ${fmtNum(tools.loanFromMonth ?? 3, 0)}</strong></li>
          <li><span>Диапазон спроса вокруг ориентира</span><strong>±${Math.round((cfg.demand?.noiseShare ?? 0.1) * 100)} %</strong></li>
        </ul>
        <div class="msg msg-info">
          <span class="msg-icon">${icon('shield', 20)}</span>
          <div class="msg-body">
            <p class="msg-text"><strong>Почему мы не прячем список рисков?</strong> Учебная цель испытания — не угадать случайность, а выстроить запас прочности, диверсификацию поставок и денежный буфер на любой известный набор ударов.</p>
          </div>
        </div>
      </section>

      <section aria-labelledby="ch-risks-title">
        <div class="card">
          <h2 id="ch-risks-title" class="section-title">Шесть возможных рисков (порядок скрыт до партии)</h2>
          <ol class="risk-set-list">
            ${riskCards.map((r, idx) => `<li class="risk-set-item">
              <div class="risk-set-num" aria-hidden="true">${idx + 1}</div>
              <div>
                <h3 class="risk-set-title">${esc(r.title)}</h3>
                <p class="risk-set-desc">${esc(r.description)}</p>
                <p class="risk-set-effect"><strong>Диапазон последствий по вариантам выбора:</strong> ${esc(r.magnitudeText)}</p>
                ${r.durationText ? `<p class="risk-set-effect"><strong>Срок действия:</strong> ${esc(r.durationText)}</p>` : ''}
              </div>
            </li>`).join('')}
          </ol>
          <p class="muted small-text">Порядок выпадения один раз задаётся ключом seed при старте партии. В начале каждого месяца актуальная карточка открывается в «Новостях» до составления плана — прямой эффект известен заранее.</p>
        </div>
      </section>
    </div>

    <div class="sticky-action-bar">
      <button type="button" class="btn btn-secondary" data-action="back-to-scenario-cards">${icon('arrowLeft', 16)}<span>Назад к выбору сценария</span></button>
      <div class="bar-actions-right">
        <button type="button" class="btn btn-secondary" data-action="open-sandbox-from-challenge">Сначала потренироваться в песочнице</button>
        <button type="button" class="btn btn-primary btn-lg" data-action="request-campaign-start" data-mode="challenge" data-focus-key="ch-start-final">${icon('shield', 20)}<span>Начать испытание на устойчивость</span></button>
      </div>
    </div>
  `;
}

export function renderScenarioSelectScreen(ctx) {
  const s = ctx.session || {};
  const stage = ctx.session.scenarioStage || 'cards';
  let inner = '';
  if (stage === 'sandbox') {
    inner = renderSandboxSetupStage(ctx);
  } else if (stage === 'challenge-intro') {
    inner = renderChallengeIntroStage(ctx);
  } else {
    inner = `
      <div class="top-back-bar">
        <button type="button" class="btn btn-sm btn-secondary back-pill-btn" data-action="app-back" data-focus-key="sc-cards-top-back">${icon('arrowLeft', 16)}<span>${esc(ctx.backLabelText || 'Назад: на стартовый экран')}</span></button>
        <span class="tb-crumb muted small-text">Меню → Выбор сценария</span>
      </div>
      <div class="page-header-block">
        <h1 id="page-title" tabindex="-1">Выберите сценарий</h1>
        <p class="lead">Три кампании по 6 месяцев с разным темпом сложности и песочница для свободных экспериментов. Все деньги — в условных единицах (УЕ).</p>
        <div class="header-hint-row">
          <button type="button" class="btn btn-sm btn-secondary hint-chip" data-action="show-context-hint" data-hint-key="scenario-cards">${icon('question', 16)}<span>Подсказка: как выбрать режим</span></button>
        </div>
      </div>

      <section class="card demo-mode-box" aria-label="Режим демонстрации для занятия">
        <label class="toggle-row compact-toggle" for="demo-mode-checkbox">
          <input type="checkbox" id="demo-mode-checkbox" data-action-change="demo-mode" ${s.demoMode ? 'checked' : ''}>
          <span>
            <strong>Режим демонстрации (для урока с ведущим)</strong>
            <span class="toggle-desc">В «Стандарте» — без карточек случайных событий и с нулевым шумом спроса (0 % вместо ±10 %), чтобы у всего класса на одинаковых решениях получались одинаковые цифры.</span>
          </span>
        </label>
        <details class="demo-extra-details">
          <summary>Подробнее: как демо-режим работает в «Обучении» и «Испытании»</summary>
          <p class="small-text">В «Обучении» флажок убирает только случайное отклонение спроса: учебные сюжетные карточки этапов остаются, чтобы не выпал из учебной истории месяц. В «Испытании» на устойчивость остаётся его собственный заранее объявленный набор из 6 рисков.</p>
        </details>
      </section>

      <div class="scenario-cards-grid" data-tour="scenario-cards-grid">
        ${renderScenarioCard('tutorial', SCENARIO_MODE_CARDS.tutorial)}
        ${renderScenarioCard('standard', SCENARIO_MODE_CARDS.standard)}
        ${renderScenarioCard('challenge', SCENARIO_MODE_CARDS.challenge)}
      </div>

      <section class="card sandbox-teaser-card" aria-labelledby="sandbox-teaser-title">
        <div class="sandbox-teaser-body">
          <div>
            <h2 id="sandbox-teaser-title" class="section-title">Песочница — лаборатория параметров</h2>
            <p class="muted">Сами решите, сколько ламп хотят покупатели, сколько стоит материал, задерживают ли клиенты оплату и сколько месяцев длится партия (3–12). Не участвует в журнале кампаний и не меняет «Испытание».</p>
          </div>
          <button type="button" class="btn btn-secondary btn-lg" data-action="open-sandbox-setup" data-focus-key="open-sandbox-btn">${icon('flask', 20)}<span>Настроить песочницу</span></button>
        </div>
      </section>

      <div class="bottom-back-bar">
        <button type="button" class="btn btn-secondary" data-action="go-start-plain">${icon('arrowLeft', 16)}<span>На стартовый экран</span></button>
      </div>
    `;
  }

  const isSubStage = stage !== 'cards';
  return `
    <a class="skip-link" href="#main-content">Перейти к содержимому</a>
    ${renderSimpleTopbar(ctx, { subtitle: SCREEN_NAMES['scenario-select'], showHome: isSubStage })}
    <main class="page-container page-container-wide" id="main-content" tabindex="-1">
      ${inner}
    </main>
    ${renderAppFooter(ctx)}
  `;
}

export function renderTutorialScreen(ctx) {
  const s = ctx.session;
  const fixedDemand = Boolean(s.tutorialFixedDemand);
  const hintLevel = s.tutorialHintChoice || 'normal';
  const normChoice = hintLevel === 'short' ? 'short-hint' : hintLevel === 'rules-first' ? 'explain-rules-first' : hintLevel;
  const tutDemo = {
    id: 'tut-preview',
    gameMode: 'tutorial',
    scenarioConfig: {},
    finishedGoods: 0,
    trainingLevel: 0,
    completedMonthIndices: [],
  };

  const limitCards = [
    {
      icon: 'gear',
      title: '1. Мощность ограничена',
      text: 'В каждом месяце оборудование и рабочая сила позволяют сделать ограниченное число ламп. При базовом сценарии это не больше 100 шт. в месяц — сколько цеха ни попроси, сверх мощности не выпустить. А работа на полной мощности и изношенное оборудование повышают долю брака.',
      number: 'Максимум базовой мощности — 100 шт./мес.',
    },
    {
      icon: 'boxRaw',
      title: '2. Сырьё нужно купить заранее',
      text: 'На одну начатую лампу нужен 1 комплект сырья. Чтобы собрать 80 ламп, нужно 80 комплектов — из остатка на складе, пришедшего из прошлых заказов или закупленного сейчас. Если сырья не хватит, цех физически не сможет выпустить столько ламп, сколько вы запланировали. А если купить слишком много — лишнее займёт место на складе (вместимость — 400 компл.).',
      number: '1 компл. сырья → до 1 лампы (часть может стать браком)',
    },
    {
      icon: 'clock',
      title: '3. Не все платят сразу',
      text: 'Клиенты покупают лампы, но часть выручки они оплачивают не в тот месяц, когда лампа продана, а позже — с отсрочкой оплаты. На отчёте о прибыли выручка видна сразу, а вот денег на счету для оплаты счетов поставщиков, аренды и зарплаты производства может пока не хватить.',
      number: 'Выручка в месяце продажи ≠ приход денег в этом месяце',
    },
  ];

  return `
    <a class="skip-link" href="#main-content">Перейти к содержимому</a>
    ${renderSimpleTopbar(ctx, { subtitle: 'Знакомство с мастерской', showHome: true })}
    <main class="page-container" id="main-content" tabindex="-1">
      <div class="top-back-bar">
        <button type="button" class="btn btn-sm btn-secondary back-pill-btn" data-action="app-back" data-focus-key="tut-top-back">${icon('arrowLeft', 16)}<span>${esc(ctx.backLabelText || 'Назад к выбору сценария')}</span></button>
        <span class="tb-crumb muted small-text">Обучение — учит правилам мастерской</span>
      </div>
      <div class="tut-hero-block">
        <p class="eyebrow-soft">Режим «Обучение» · 6 месяцев</p>
        <h1 id="page-title" class="page-h1" tabindex="-1">Добро пожаловать в мастерскую «Люмен»</h1>
        <p class="lead">Вы управляете небольшим производством настольных ламп. Ваши клиенты покупают лампы в <strong>условных единицах — УЕ</strong>. 1 УЕ в этой модели — просто удобная денежная единица учёта, к рублю или другой реальной валюте она не привязана.</p>
      </div>

      <section class="card workshop-intro-card" aria-labelledby="ws-intro-title">
        <div class="workshop-intro-grid">
          <figure class="workshop-intro-figure">
            ${workshopSceneSVG(tutDemo, { forceState: 'start', compact: true })}
            <figcaption class="figure-caption">Ваш цех на старте: стеллажи с комплектами сырья, стол сборки и полка готовых ламп</figcaption>
          </figure>
          <div class="workshop-intro-copy">
            <h2 id="ws-intro-title" class="section-title">Что здесь производят</h2>
            <p>Мастерская покупает комплекты сырья (материалы, провода, детали и упаковку для одной лампы), собирает из них настольные лампы и продаёт покупателям.</p>
            <p class="muted">Месяц в игре проходит по понятному циклу: вы смотрите обстановку и новости → составляете план (цену, выпуск, закупку, рекламу и резерв) → проверяете его на прогнозе → подтверждаете ход → получаете один готовый отчёт «план против факта». Переписать уже сыгранный месяц нельзя, но из каждого отчёта можно учиться.</p>
          </div>
        </div>
      </section>

      <section aria-labelledby="limits-title" class="limits-section">
        <h2 id="limits-title" class="section-title-lg">Три ограничения, которые определяют игру</h2>
        <div class="three-limits-grid">
          ${limitCards.map(c => `<article class="card limit-card">
            <div class="limit-icon-box">${icon(c.icon, 26)}</div>
            <h3 class="limit-card-title">${esc(c.title)}</h3>
            <p class="limit-card-text">${esc(c.text)}</p>
            <p class="limit-card-number">${esc(c.number)}</p>
          </article>`).join('')}
        </div>
        <div class="welcome-constraints-verbatim"><h3 class="sub-heading">Краткая сводка трёх ограничений по правилам игры</h3><ul class="plain-list"><li class="small-text"><strong>Мощность оборудования:</strong> ${esc(WELCOME_CONSTRAINT_TEXTS[0])}</li><li class="small-text"><strong>Закупка сырья:</strong> ${esc(WELCOME_CONSTRAINT_TEXTS[1])}</li><li class="small-text"><strong>Оплата клиентов не сразу:</strong> ${esc(WELCOME_CONSTRAINT_TEXTS[2])}</li></ul></div>
      </section>

      <section class="card tut-settings-card" aria-labelledby="tut-settings-title">
        <h2 id="tut-settings-title" class="section-title">Какие подсказки вам нужны?</h2>
        <p class="muted">Выбор влияет только на то, сколько объяснений будет открыто рядом с решением. Подробные правила и формулы остаются доступны всегда через кнопку «Подробные правила» или в справочнике.</p>

        <div class="hint-level-options" role="radiogroup" aria-label="Уровень подсказок в обучении">
          ${WELCOME_START_CHOICES.map(o => {
            const active = normChoice === o.id;
            const shortExtra = o.id === 'short-hint' ? ' (одна краткая строка «что сделать» в месяце, остальное — по кнопке)' : (o.id === 'normal' ? ' (стандартные развёрнутые подсказки Обучения — одна карточка шага на экране, её можно скрыть)' : '');
            return `<label class="hint-level-option${active ? ' is-selected' : ''}">
              <input type="radio" name="tutorial-hint-level" value="${esc(o.id)}" data-tut-hint-choice="${esc(o.id)}" ${active ? 'checked' : ''}>
              <span class="hlo-body">
                <strong class="hlo-title">${esc(o.label)}</strong>
                <span class="hlo-desc">${esc(o.description)}${esc(shortExtra)}</span>
              </span>
            </label>`;
          }).join('')}
        </div>

        <div class="fixed-demand-toggle-box">
          <label class="toggle-row" for="tutorial-fixed-demand-checkbox">
            <input type="checkbox" id="tutorial-fixed-demand-checkbox" data-action-change="tutorial-fixed-demand" ${fixedDemand ? 'checked' : ''}>
            <span>
              <strong>Фиксированный спрос (продажи ровно по ориентиру, без колебаний ±5 %)</strong>
              <span class="toggle-desc">В обычном режиме «Обучения» спрос слегка колеблется в пределах ±5 % вокруг ориентира. Если включить фиксацию, спрос в каждом месяце будет строго равен ориентиру из формулы — это удобно, чтобы предсказывать продажи в точности до штуки. Переключатель можно менять в любой момент обучения.</span>
            </span>
          </label>
        </div>

        <div class="details-buttons-row">
          <button type="button" class="btn btn-secondary" data-action="open-detailed-rules" data-focus-key="tut-detail-rules">${icon('book', 18)}<span>Подробные правила</span></button>
          <button type="button" class="btn btn-ghost" data-action="open-glossary-start" data-focus-key="tut-gloss-btn">${icon('question', 18)}<span>Словарь терминов</span></button>
        </div>
      </section>

      <section class="card confirm-changes-card" aria-labelledby="tut-changes-title">
        <h2 id="tut-changes-title" class="section-title">Что меняется от месяца к месяцу в «Обучении»</h2>
        <div class="months-preview-strip">
          ${[
            ['1', 'Первая партия', 'Цена, выпуск, закупка сырья и продажа готовых ламп'],
            ['2', 'Остаток на складе', 'Разница между произведено и продано: склад растёт'],
            ['3', 'Клиент платит позже', 'Дебиторская задолженность: прибыль уже есть, денег ещё нет'],
            ['4', 'Реклама и обслуживание', 'Реклама спроса и обслуживание оборудования требуют денег сейчас'],
            ['5', 'Заём и обучение', 'Можно взять займ (и погашать его позже) и обучить сборщиков'],
            ['6', 'Собираем всё вместе', 'Два события сразу — планируем цену, склад и деньги вместе'],
          ].map(([m, t, d]) => `<div class="mp-card"><span class="mp-num">Мес. ${m}</span><strong class="mp-title">${esc(t)}</strong><span class="mp-desc">${esc(d)}</span></div>`).join('')}
        </div>
      </section>

      <div class="sticky-action-bar">
        <button type="button" class="btn btn-secondary" data-action="go-scenario-select" data-focus-key="tut-back-sel">${icon('arrowLeft', 16)}<span>Назад к выбору сценария</span></button>
        <button type="button" class="btn btn-primary btn-lg" data-action="confirm-start-tutorial" data-focus-key="tut-start-final">${icon('lamp', 20)}<span>Начать обучение — Месяц 1</span></button>
      </div>
    </main>
    ${renderAppFooter(ctx)}
  `;
}

export function renderStartAndModesScreen(ctx) {
  switch (ctx.screen) {
    case 'start': return renderStartScreen(ctx);
    case 'scenario-select': return renderScenarioSelectScreen(ctx);
    case 'tutorial': return renderTutorialScreen(ctx);
    default: return '';
  }
}
