// @ts-check
/**
 * Экраны 4–6: month-overview (сводка месяца), planning (планирование с «План сейчас») и plan-review (проверка перед фиксацией).
 * Математика и порядок расчёта неизменны (G.1, 7.4, 7.6, 8.1); интерфейс вызывает только функции ядра.
 */

import { esc, escKeepUnit, cleanMd, money, fmtUE, fmtNum, fmtSignedUE, fmtPct } from '../components/format.js';
import { icon } from '../components/icons.js';
import { workshopSceneSVG, workshopVisualState, WORKSHOP_STATE_LABELS } from '../components/workshopScene.js';
import { renderMessageCard, renderRuleDetails, fieldShortName } from '../components/uiHelpers.js';
import { sumReceivables, sumPayables, sumPrincipalDebt } from '../domain/finance.js';
import { computePaymentCalendar } from '../domain/resolveMonth.js';
import { explainHowDemandCalculated } from '../domain/demandInsight.js';
import { parseNumberInput } from '../domain/validatePlan.js';
import { getCampaignStage } from '../scenarios/campaign.js';
import {
  getMonth2AdsComparisonOptions, getMonth5CreditAlternatives, getMonth3DecisionSupport, getMonth4PlanCards, getStage6BeforeTurnBriefing,
} from '../scenarios/campaign.js';
import { renderProgressRoute, renderTutorialHint, modeShortTitle, renderPhaseSteps } from './sharedChrome.js';
import { computePlanningModel, getNumericFieldSpec } from '../app/planningModel.js';

function modeTitleFor(game) {
  const m = game.gameMode || game.scenarioConfig?.scenario?.modeKey;
  if (m === 'sandbox') return modeShortTitle(game);
  if (m === 'tutorial') return 'Обучение';
  if (m === 'challenge') return 'Испытание на устойчивость';
  return 'Стандарт';
}

function stageGoalBlock(game) {
  const m = game.monthIndex || 1;
  const gm = game.gameMode;
  if (gm === 'sandbox') {
    const sbCond = (game.scenarioConfig && game.scenarioConfig.scenario && game.scenarioConfig.scenario.disclaimers && game.scenarioConfig.scenario.disclaimers.conditionalExperiment)
      || 'Все параметры песочницы условные и предназначены для учебного эксперимента — это не прогноз рынка и не обещание прибыли или заранее известного результата.';
    const sbLbl = game.customWorkshopLabel || (game.sandboxSettingsSnapshot && game.sandboxSettingsSnapshot.companyLabel) || '';
    return `<div class="goal-box">
      <h2 class="goal-title">Цель этого учебного месяца</h2>
      <p>Вы задали параметры песочницы сами: следите за тем, как базовый спрос, цена материала и срок задержки оплат влияют на кассу и прибыль. Журнал кампании для песочницы не ведётся.</p>
      ${sbLbl ? `<p class="small-text"><strong>Подпись вашей мастерской:</strong> «${esc(sbLbl)}» <span class="muted">(видна только вам локально; в расчётах и движке работает мастерская «Люмен»)</span></p>` : ''}
      <p class="small-text muted">${esc(sbCond)}</p>
    </div>`;
  }
  if (gm === 'challenge') {
    const evTitles = (game.currentMonthEvents || []).map(e => `«${e.title}»`).join(' и ');
    return `<div class="goal-box">
      <h2 class="goal-title">Цель испытания — устойчивость по четырём направлениям</h2>
      <p>Держать ликвидность (деньги вовремя на счету), выполнять обязательства перед поставщиками, сохранять качество продукции и уметь объяснять последствия своих решений — без рейтинга и сравнения людей между собой.</p>
      ${evTitles ? `<p class="goal-now-event">Известный набор рисков, раскрытый до плана: ${esc(evTitles)}.</p>` : ''}
    </div>`;
  }
  const st = getCampaignStage(m);
  return `<div class="goal-box">
    <p class="goal-kicker">Этап ${fmtNum(m, 0)} · ${esc(st.title)}</p>
    <h2 class="goal-title">Цель месяца: ${esc(st.goal)}</h2>
    <p class="muted">${esc(st.learningTheme || '')}</p>
  </div>`;
}

function renderNewsCards(game, showTitle = true) {
  const events = game.currentMonthEvents || [];
  return `<section class="card news-card" aria-labelledby="news-heading" data-tour="news-events">
    ${showTitle ? `<h2 id="news-heading" class="section-title">${icon('journal', 20)} Новости и условия месяца ${fmtNum(game.monthIndex || 1, 0)} (известны до плана)</h2>` : ''}
    ${events.length === 0
      ? `<p class="muted">На этот месяц карточек событий не выпало — действуют базовые условия сценария. Это не убирает колебания спроса покупателей вокруг ориентира.</p>`
      : `<div class="news-list">
          ${events.map((ev, idx) => {
            const opts = Array.isArray(ev.options) ? ev.options : [];
            return `<article class="news-item" data-news-id="${esc(ev.id)}">
              <div class="news-item-top">
                <span class="news-num">Карточка ${events.length > 1 ? fmtNum(idx + 1, 0) : 'месяца'}</span>
                ${ev.factorLabel ? `<span class="news-tag">${esc(ev.factorLabel)}</span>` : ''}
              </div>
              <h3 class="news-title">${esc(ev.title)}</h3>
              <p class="news-desc">${esc(ev.description || ev.summaryText || '')}</p>
              ${ev.magnitudeText ? `<p class="news-magnitude"><strong>Правило и сила эффекта:</strong> ${esc(ev.magnitudeText)}</p>` : ''}
              ${ev.durationText ? `<p class="news-duration"><strong>Срок действия:</strong> ${esc(ev.durationText)}</p>` : ''}
              ${opts.length > 0
                ? `<div class="news-options-preview"><span class="muted">Есть выбор реакции — варианты доступны на экране «План» (по умолчанию выбран безопасный первый вариант).</span></div>`
                : `<p class="news-noreact">Реакция не требуется: прямой эффект карточки уже заложен в параметры месяца.</p>`}
            </article>`;
          }).join('')}
        </div>`}
  </section>`;
}

export function renderPaymentCalendarCard(cal, opts = {}) {
  const title = opts.title || 'Календарь уже выставленных счетов и графика займа';
  const hasAny = cal.periods.some(p => p.inflows.length > 0 || p.outflows.length > 0);
  return `<section class="card calendar-card" aria-labelledby="${opts.id || 'cal-title'}">
    <div class="card-head-row">
      <h2 id="${opts.id || 'cal-title'}" class="section-title">${icon('calendar', 20)} ${esc(title)}</h2>
      ${opts.badge ? `<span class="soft-pill">${esc(opts.badge)}</span>` : ''}
    </div>
    <div class="header-hint-row header-hint-row-tight"><button type="button" class="btn btn-xs btn-secondary hint-chip" data-action="show-context-hint" data-hint-key="calendar-payments">${icon('question', 14)}<span>Подсказка: как читать календарь</span></button></div>
    <p class="muted small-text">${esc(opts.note || 'Здесь только те счета клиентов, открытые счета поставщиков и части графика займа, которые уже существуют в состоянии партии (не плановые расходы будущего плана). Шкала: текущий месяц M, M+1, M+2 и «Позже».')}</p>
    <div class="cal-grid">
      ${cal.periods.map(p => {
        const isCurrent = p.key === 0;
        return `<div class="cal-col${isCurrent ? ' is-current' : ''}" data-cal-period="${esc(p.key)}">
          <div class="cal-col-head">
            <strong class="cal-label">${esc(p.label)}</strong>
            <span class="cal-rel muted">${esc(p.relativeText)}</span>
          </div>
          <div class="cal-block cal-in">
            <p class="cal-block-title">Ожидает от клиентов: <span class="num">${esc(fmtUE(p.inTotal))}</span></p>
            ${p.inflows.length
              ? `<ul class="cal-lines">${p.inflows.map(x => `<li class="${x.forecast ? 'is-forecast' : ''}" title="${esc(x.note || x.status || '')}"><span>${esc(x.label)}${x.forecast ? ' (прогноз)' : ''}</span><strong class="num">${esc(fmtUE(x.amount))}</strong></li>`).join('')}</ul>`
              : '<p class="muted cal-empty">Открытых счетов к этому сроку нет</p>'}
          </div>
          <div class="cal-block cal-out">
            <p class="cal-block-title">Оплатить по счетам: <span class="num">${esc(fmtUE(p.outTotal))}</span></p>
            ${p.outflows.length
              ? `<ul class="cal-lines">${p.outflows.map(x => `<li class="${x.forecast ? 'is-forecast' : ''}" title="${esc(x.note || x.status || '')}"><span>${esc(x.label)}${x.forecast ? ' (прогноз)' : ''}</span><strong class="num">${esc(fmtUE(x.amount))}</strong></li>`).join('')}</ul>`
              : '<p class="muted cal-empty">Счетов и взносов на этот срок нет</p>'}
          </div>
        </div>`;
      }).join('')}
    </div>
    ${!hasAny ? `<p class="msg-inline-note">${icon('info', 16)} По открытым счетам ближайших запланированных платежей и поступлений сейчас нет. Это не прогноз расходов нового плана — он считается в блоке «План сейчас».</p>` : ''}
    ${cal.incomingDeliveries && cal.incomingDeliveries.length
      ? `<p class="muted small-text">Поставки сырья в пути (деньги спишутся при реальном приходе на склад, сумма зафиксирована): ${cal.incomingDeliveries.map(d => `${esc(fmtNum(d.quantity, 0))} компл. в месяце ${esc(fmtNum(d.arrivalMonth, 0))} на ${esc(fmtUE(d.expectedAmount))} по цене ${esc(fmtNum(d.unitPrice, 2))} УЕ/компл.`).join('; ')}.</p>`
      : ''}
  </section>`;
}

export function renderMonthOverview(ctx, model) {
  const { game } = ctx;
  const m = game.monthIndex || 1;
  const total = game.totalMonths || 6;
  const cfg = game.scenarioConfig;
  const cash = game.cashBalance || 0;
  const reserve = game.reserveBalance || 0;
  const availOutside = Math.max(0, Math.round((cash - reserve) * 100) / 100);
  const arSum = sumReceivables(game.receivables || []);
  const apSum = sumPayables(game.payables || []);
  const princDebt = sumPrincipalDebt(game.debtAccounts || []);
  const cal = model ? model.baseCalendar : computePaymentCalendar(game, cfg, []);
  const currentCalOut = cal.periods[0] ? cal.periods[0].outTotal : 0;
  const limits = model ? model.limits : null;
  const isCurrentDone = (game.completedMonthIndices || []).includes(m) || game.phase === 'result' || game.phase === 'recovery';
  const isSummary = game.phase === 'campaign-summary';
  const wsState = workshopVisualState(game);

  let primaryCta = '';
  if (isSummary) {
    primaryCta = `<button type="button" class="btn btn-primary btn-lg" data-action="go-campaign-summary">Смотреть итоги кампании ${icon('arrowRight', 20)}</button>`;
  } else if (game.phase === 'recovery') {
    primaryCta = `<div class="stack-btns">
      <button type="button" class="btn btn-primary btn-lg" data-action="go-recovery">Перейти к восстановлению ${icon('arrowRight', 20)}</button>
      <p class="muted small-text">Сначала нужно разобраться с неоплаченными счетами этого месяца — до этого новый план составить нельзя.</p>
    </div>`;
  } else if (game.phase === 'result' || isCurrentDone) {
    primaryCta = `<div class="stack-btns">
      <button type="button" class="btn btn-primary btn-lg" data-action="go-month-result" data-focus-key="ov-res">Посмотреть результат месяца ${fmtNum(m, 0)} ${icon('arrowRight', 20)}</button>
      <p class="muted small-text">Этот месяц уже завершён и записан в «Факт» — вернуться и изменить его план нельзя.</p>
    </div>`;
  } else {
    primaryCta = `<button type="button" class="btn btn-primary btn-lg btn-block" data-action="go-planning" data-focus-key="ov-to-plan">
      ${icon('lamp', 20)}<span>${(game.monthIndex || 1) > 1 ? 'Продолжить план' : 'Составить план'}</span>
    </button>`;
  }

  return `
    <div class="page-header-block">
      <div class="page-kicker-row">
        <span class="soft-pill">${esc(modeTitleFor(game))}</span>
        <span class="muted">Состояние мастерской: ${esc(WORKSHOP_STATE_LABELS[wsState])}</span>
      </div>
      <h1 id="page-title" tabindex="-1">Месяц ${fmtNum(m, 0)} из ${fmtNum(total, 0)} — обзор</h1>
      ${renderPhaseSteps(isSummary || game.phase === 'result' || game.phase === 'recovery' ? 4 : 1)}
      <div class="header-hint-row">
        <button type="button" class="btn btn-sm btn-secondary hint-chip" data-action="show-context-hint" data-hint-key="overview-money">${icon('question', 16)}<span>Подсказка: деньги, резерв и ожидания</span></button>
        <button type="button" class="btn btn-sm btn-ghost hint-highlight-toggle" data-action="toggle-hint-highlight-mode" aria-pressed="${ctx.settings && ctx.settings.highlightHints !== false ? 'true' : 'false'}">${icon('bulb', 16)}<span>Подсветка подсказок: ${ctx.settings && ctx.settings.highlightHints !== false ? 'вкл.' : 'выкл.'}</span></button>
      </div>
    </div>

    ${renderProgressRoute(game)}

    ${game.phase === 'recovery' ? `<div class="msg msg-warning" role="status">
      <div class="msg-icon">${icon('alert', 22)}</div>
      <div class="msg-body">
        <p class="msg-title">Месяц ${fmtNum(m, 0)} сыгран, но остались неоплаченные счета со сроком в этом месяце</p>
        <p class="msg-text">Перейдите на экран восстановления, чтобы решить, откуда погасить их — из метки резерва, срочной продажи готовых ламп, переноса срока или продолжения с обязательствами.</p>
      </div>
    </div>` : ''}

    <div class="ov-layout">
      <div class="ov-main-col">
        <div class="card kpi-grid-card" data-tour="kpi-grid">
          <div class="four-kpi-grid">
            <div class="kpi-box kpi-cash">
              <span class="kpi-label">Деньги сейчас</span>
              <strong class="kpi-value">${money(cash)}</strong>
              <span class="kpi-sub">Из них ${fmtUE(reserve)} под меткой резерва (это те же деньги)</span>
            </div>
            <div class="kpi-box kpi-reserve">
              <span class="kpi-label">В резерве</span>
              <strong class="kpi-value">${money(reserve)}</strong>
              <span class="kpi-sub">Свободно от метки: ${money(availOutside)} · <button type="button" class="link-btn" data-action="open-term" data-term="Резерв">Почему не прибавляется?</button></span>
            </div>
            <div class="kpi-box kpi-ar">
              <span class="kpi-label">Ожидает от клиентов</span>
              <strong class="kpi-value">${money(arSum)}</strong>
              <span class="kpi-sub">Ещё не на счету! Оплатить счета сегодня ими нельзя.</span>
            </div>
            <div class="kpi-box kpi-bills">
              <span class="kpi-label">Ближайший платёж</span>
              <strong class="kpi-value">${money(currentCalOut)}</strong>
              <span class="kpi-sub">Открытые бизнес-счета и график займа на текущий срок</span>
            </div>
          </div>
          ${stageGoalBlock(game)}
          ${primaryCta}
        </div>

        ${renderNewsCards(game)}

        <div class="card debt-stock-card">
          <h2 class="section-title">Производство, склад и долги</h2>
          <div class="ps-metrics-grid">
            <div class="ps-metric">
              <span class="ps-label">Сырьё на складе</span>
              <strong class="ps-value">${fmtNum(game.rawMaterials || 0, 0)} компл.</strong>
              <span class="ps-sub">Учётная стоимость ${fmtUE(game.rawInventoryValue || 0)}. Вместимость — ${fmtNum(limits ? limits.warehouseRawCapacity : (cfg.warehouse?.rawCapacity ?? 400), 0)} компл.</span>
            </div>
            <div class="ps-metric">
              <span class="ps-label">Готовые лампы на складе</span>
              <strong class="ps-value">${fmtNum(game.finishedGoods || 0, 0)} шт.</strong>
              <span class="ps-sub">Стоимость ${fmtUE(game.finishedInventoryValue || 0)}. Лампы на полке — ещё не выручка и не деньги.</span>
            </div>
            <div class="ps-metric">
              <span class="ps-label">Мощность и рабочая сила</span>
              <strong class="ps-value">${limits ? fmtNum(limits.effectiveCapacity, 0) : fmtNum(cfg.production?.baseCapacity ?? 100, 0)} шт./мес.</strong>
              <span class="ps-sub">${limits && limits.capacityDelta !== 0 ? `Базовая мощность ${fmtNum(limits.baseCapacity, 0)} шт., влияние события: ${limits.capacityDelta > 0 ? '+' : ''}${fmtNum(limits.capacityDelta, 0)} шт.` : `Базовый предел ${fmtNum(limits ? limits.baseCapacity : (cfg.production?.baseCapacity ?? 100), 0)} шт./мес., труд — до ${fmtNum(limits ? limits.laborCapacity : (cfg.production?.laborCapacity ?? 100), 0)} шт./мес.`}</span>
            </div>
            <div class="ps-metric">
              <span class="ps-label">Состояние оборудования и качество</span>
              <strong class="ps-value">${fmtNum(game.equipmentCondition ?? 80, 0)} из 100 · качество ${fmtNum(game.qualityScore ?? 50, 0)}</strong>
              <span class="ps-sub">Ниже 70 пунктов состояния растёт брак. Репутация мастерской: ${fmtNum(game.reputation ?? 70, 0)} из 100.</span>
            </div>
          </div>

          <div class="two-col-detail">
            <div>
              <h3 class="sub-heading">Открытые счета, которые мы должны поставщикам и подрядчикам</h3>
              <p class="muted small-text">Всего открыто счетов к оплате: <strong class="num">${esc(fmtUE(apSum))}</strong> (включая счета со сроком позже этого месяца).</p>
              ${(game.payables || []).length
                ? `<ul class="compact-list">${game.payables.map(p => `<li><span>${esc(p.label || 'Счёт к оплате')} — срок месяц ${fmtNum(p.dueMonth, 0)}</span><strong class="num">${esc(fmtUE(p.amount))}</strong></li>`).join('')}</ul>`
                : `<p class="muted small-text">Открытых счетов поставщикам сейчас нет.</p>`}
            </div>
            <div>
              <h3 class="sub-heading">Учебные займы</h3>
              ${princDebt <= 0.001
                ? `<p class="big-note"><strong>Займов нет</strong> — у мастерской нет основного долга перед банком.</p>`
                : `<p class="big-note">Остаток основного долга: <strong class="num">${esc(fmtUE(princDebt))}</strong> (это долг, а не расход прибыли). Проценты за пользование считаются отдельно по ставке ${fmtPct(Math.round((cfg.loan?.monthlyRate ?? 0.02) * 1000) / 10, 1)} в месяц и попадают в расходы периода.</p>`}
              ${(game.debtAccounts || []).length
                ? `<ul class="compact-list">${game.debtAccounts.map(d => `<li><span>Заём от месяца ${fmtNum(d.startMonth ?? d.openedMonth ?? 1, 0)} (срок ${fmtNum(d.termMonths || 3, 0)} мес.) — статус: ${d.status === 'paid' ? 'погашен' : 'погашается'}</span><span>Неоплаченные части по графику остаются до погашения</span></li>`).join('')}</ul>`
                : ''}
            </div>
          </div>
        </div>

        ${renderPaymentCalendarCard(cal)}
      </div>

      <aside class="ov-side-col">
        ${renderTutorialHint(ctx, 'overview')}

        <div class="card workshop-card">
          <h2 class="section-title">Мастерская «Люмен»</h2>
          <figure class="ws-figure">
            ${workshopSceneSVG(game, { decorative: true })}
            <figcaption class="figure-caption">${esc(WORKSHOP_STATE_LABELS[wsState])}</figcaption>
          </figure>
          <ul class="kv-list compact-kv">
            <li><span>Собрано и продано за кампанию месяцев</span><strong>${fmtNum((game.completedMonthIndices || []).length, 0)} из ${fmtNum(total, 0)}</strong></li>
            <li><span>Уровень обучения команды</span><strong>${fmtNum(game.trainingLevel || 0, 0)} шагов (эффект до −8 п.п. брака)</strong></li>
            <li><span>Цена сырья сейчас</span><strong>${esc(fmtUE(game.materialPriceCurrent || cfg.material?.basePrice || 5))} за компл.</strong></li>
          </ul>
          <p class="muted small-text">Изображение мастерской отражает реальное состояние партии: полка ламп заполнена, когда на складе есть готовый товар; табличка «Улучшенный процесс» появляется только после реального обучения работников.</p>
        </div>

        <div class="card rules-reminder-card">
          <h2 class="section-title">Порядок расчёта месяца (16 шагов по G.1)</h2>
          <ol class="short-steps-list">
            <li>Счета клиентов со сроком в этом месяце пытаются оплатить (с учётом событий переноса).</li>
            <li>Прибытие сырья из транзита, закупка нового сырья и учёт вместимости склада.</li>
            <li>Выпуск партии в пределах мощности, труда и сырья; подсчёт брака и годных ламп.</li>
            <li>Спрос покупателей (цена, реклама, качество, репутация, сезонность, событие, колебание в диапазоне) и продажи из общего пула готовых ламп.</li>
            <li>Выручка: 70 % приходит сразу при базовых условиях, 30 % — через месяц (счета клиентов).</li>
            <li>Расходы и прибыль месяца (себестоимость проданного по средневзвешенной, постоянные, реклама, проценты, условный налог 5 %).</li>
            <li>Оплата открытых счетов из денег сверх желаемого резерва; износ оборудования (−4 п.) и проверка инвариантов.</li>
          </ol>
          <button type="button" class="btn btn-sm btn-secondary btn-block" data-action="open-detailed-rules">${icon('book', 16)}<span>Подробные правила</span></button>
        </div>
      </aside>
    </div>
  `;
}

/** Поля ввода одного из 5 числовых показателей плана. */
function renderPlanField(key, model, fieldErrors, fieldWarnings) {
  const { draft } = model;
  const spec = getNumericFieldSpec(key, model);
  const rawVal = draft[key] === undefined || draft[key] === null ? '' : String(draft[key]);
  const parsed = parseNumberInput(rawVal);
  const localInvalid = parsed.status !== 'valid';
  const hasHardFieldErr = fieldErrors.some(e => e.field === key);
  const hasFieldWarn = fieldWarnings.some(w => w.field === key);
  const invalid = localInvalid || hasHardFieldErr;
  const isModified = String(model.draft[key]) !== String(defaultsBaseline(key, model));

  const wrapCls = [
    'form-field', 'plan-num-field',
    invalid ? 'has-error' : '',
    !invalid && hasFieldWarn ? 'has-warning' : '',
    isModified ? 'is-modified' : '',
    'plan-input-' + key,
  ].filter(Boolean).join(' ');

  const id = `pf-${key}`;
  const errId = `pf-err-${key}`;
  const helpId = `pf-help-${key}`;

  return `<div class="${wrapCls}" data-field-wrap="${esc(key)}">
    <div class="pf-head">
      <label class="field-label" for="${id}">${esc(spec.label)}</label>
      ${isModified ? '<span class="modified-tag">изменено</span>' : ''}
    </div>
    <p class="field-unit" id="${id}-unit">${esc(spec.unitLine)}</p>
    <div class="num-input-row">
      <button type="button" class="btn btn-step" data-action="step-plan-field" data-field="${esc(key)}" data-dir="-1" aria-label="Уменьшить «${esc(spec.label)}» на шаг" ${key === 'production' || key === 'purchaseRaw' ? 'data-step-int="1"' : ''}>${icon('minus', 16)}</button>
      <input type="text" class="input input-num plan-main-input" id="${id}" name="${esc(key)}"
        inputmode="${spec.inputMode}" autocomplete="off" spellcheck="false"
        value="${esc(rawVal)}" data-plan-field="${esc(key)}" data-focus-key="pf-${esc(key)}"
        aria-describedby="${id}-unit ${helpId} ${errId}"
        ${invalid ? 'aria-invalid="true"' : 'aria-invalid="false"'}>
      <button type="button" class="btn btn-step" data-action="step-plan-field" data-field="${esc(key)}" data-dir="1" aria-label="Увеличить «${esc(spec.label)}» на шаг">${icon('plus', 16)}</button>
      <span class="input-unit-badge" aria-hidden="true">${esc(spec.shortUnit)}</span>
    </div>
    <p class="field-range" id="${helpId}">${esc(spec.minMaxText)}</p>
    <div class="field-status-slot" id="${errId}" data-field-status="${esc(key)}" aria-live="off">
      ${renderSingleFieldStatusHtml(key, model, fieldErrors, fieldWarnings)}
    </div>
  </div>`;
}

function defaultsBaseline(key, model) {
  const cfg = model.cfg || {};
  switch (key) {
    case 'price': return String(cfg.demand?.basePrice ?? 20);
    case 'production': return '60';
    case 'purchaseRaw': return '40';
    case 'ads': return '0';
    case 'desiredReserve': return String(model.game.reserveBalance ?? 300);
    default: return '';
  }
}

/** Текст статуса под конкретным полем (обновляется при вводе без перерисовки самого input). */
export function renderSingleFieldStatusHtml(key, model, fieldErrors, fieldWarnings) {
  const raw = model.draft[key];
  const parsed = parseNumberInput(raw);
  const lines = [];
  if (parsed.status !== 'valid') {
    lines.push(`<p class="field-error-text">${icon('alert', 14)} <span>${esc(parsed.message || 'Введите число')}</span></p>`);
  }
  const myErrs = (fieldErrors || []).filter(e => e.field === key).slice(0, 1);
  const myWarns = (fieldWarnings || []).filter(w => w.field === key).slice(0, 1);
  if (myErrs.length) {
    lines.push(`<p class="field-error-text">${icon('alert', 14)} <span><strong>${esc(myErrs[0].title)}.</strong> ${esc(myErrs[0].fixText || myErrs[0].consequence || '')}</span></p>`);
  } else if (myWarns.length) {
    lines.push(`<p class="field-warn-text">${icon('alert', 14)} <span>${esc(myWarns[0].title)} — предупреждение риска, продолжить можно.</span></p>`);
  }
  return lines.join('');
}

/** Перерисовываемая часть сообщений по плану (три уровня: блокирующие ошибки, риски-предупреждения, полезные подсказки). */
export function renderPlanMessagesRegion(model, opts = {}) {
  const { check } = model;
  const errs = check.errors || check.blockErrors || [];
  const warns = check.warnings || [];
  const info = (check.info || []).slice(0, opts.compact ? 2 : 5);
  const extraNotices = opts.extraHtml || '';

  if (!model.numCheck.ok) {
    const list = model.missingLabels.join(', ');
    return `${extraNotices}
      <div class="msg msg-warning" role="status">
        <div class="msg-icon">${icon('info', 20)}</div>
        <div class="msg-body">
          <p class="msg-title">В плане есть незаполненное или незаконченное поле: ${esc(list)}</p>
          <p class="msg-text">Сохраняем введённый вами текст как есть: пустая строка или «−» не превращаются в ноль. Чтобы перейти к ходу, впишите число (0 — вводите явно, если хотите ноль).</p>
          <p class="msg-text">Подтверждение месяца заблокировано до исправления. Это сообщение класса: предупреждение блокирует фиксацию только потому, что план ещё не задан числом.</p>
        </div>
      </div>`;
  }

  if (errs.length === 0 && warns.length === 0 && info.length === 0) {
    return `${extraNotices}
      <div class="msg msg-info plan-clean-msg" role="status">
        <div class="msg-icon">${icon('check', 20)}</div>
        <div class="msg-body">
          <p class="msg-title">По структуре план допустим</p>
          <p class="msg-text">Блокирующих ошибок не найдено. Вы всё равно можете получить любой фактический результат спроса в диапазоне — это норма модели.</p>
        </div>
      </div>`;
  }

  const isReview = Boolean(opts.reviewMode);
  return `${extraNotices}
    ${errs.length ? `<div class="messages-group group-err">
      <h3 class="msg-group-title">${icon('alert', 18)} Блокирующие ошибки — до завершения месяца нужно исправить (${errs.length})</h3>
      ${errs.map(e => renderMessageCard({ ...e, severity: 'error' }, { withFixButtons: true, showFieldLink: !isReview, currentScreen: isReview ? 'plan-review' : 'planning' })).join('')}
    </div>` : ''}
    ${warns.length ? `<div class="messages-group group-warn">
      <h3 class="msg-group-title">${icon('alert', 18)} Предупреждения о риске — можно продолжить, зная последствие (${warns.length})</h3>
      ${warns.map(w => renderMessageCard({ ...w, severity: 'warning' }, { withFixButtons: true, showFieldLink: !isReview, currentScreen: isReview ? 'plan-review' : 'planning' })).join('')}
    </div>` : ''}
    ${info.length ? `<div class="messages-group group-info">
      <h3 class="msg-group-title">${icon('info', 18)} Полезно знать (${info.length})</h3>
      ${info.map(m => renderMessageCard({ ...m, severity: 'info' }, { withFixButtons: true, showFieldLink: !isReview, currentScreen: isReview ? 'plan-review' : 'planning' })).join('')}
    </div>` : ''}`;
}

/** Содержимое карточки «План сейчас» — перерисовывается отдельно при наборе текста. */
export function renderPlanNowBody(ctx, model) {
  const { game, cfg } = model;
  const curSim = model.sim;
  const usingFallback = !model.numCheck.ok;
  const sim = usingFallback ? (ctx.lastValidSim || (ctx.session && ctx.session.lastValidSim) || null) : curSim;

  let fallbackBanner = '';
  if (usingFallback) {
    fallbackBanner = `<div class="incomplete-banner" role="status" data-incomplete-banner="true">
      <p class="incomplete-title">${icon('info', 16)} Незавершённый ввод — показан последний полный прогноз</p>
      <p class="incomplete-text">Не введено законченное число в поле(ях): ${esc(model.missingLabels.join(', '))}. Мы <strong>не пересчитываем</strong> прогноз по пустому значению и не превращаем пустоту в ноль. Как только вы допишете число, «План сейчас» пересчитается мгновенно.</p>
    </div>`;
  }

  if (!sim || !sim.totals) {
    return `${fallbackBanner}
      <p class="muted">Введите законченные числа во все пять полей — и здесь сразу появится оценка спроса, продаж, денег, прибыли и рисков этого плана.</p>`;
  }

  const t = sim.totals;
  const fp = sim.input?.forecastBeforeEvent || {};
  const hasShortfall = Boolean(t.hasCashShortfall) && t.cashShortfall > 0.001;
  const reserveTooHigh = hasShortfall && (t.cashBeforeCurrentBillsPayment || 0) >= (t.cashOutTotal || 0);
  const fixReserveVal = Math.max(0, Math.round(Math.min(model.game.reserveBalance || 0, Math.max(0, (t.cashEnd || 0) - 1)) - (t.cashShortfall || 0) - 50));
  const fixedCashNote = t.noisePercentRange === 0 || game.monthNoiseShareOverride === 0;

  return `${fallbackBanner}
    <div class="plan-now-meta">
      <span class="plan-now-badge">Оценка до события — отдельно от факта</span>
      <span class="muted small-text">Считаем при середине диапазона спроса, на одном снимке месяца ${fmtNum(model.m, 0)}</span>
    </div>

    <div class="pn-section pn-demand">
      <div class="pn-row pn-row-main">
        <span class="pn-label">Ожидаемый спрос (после карточек месяца)</span>
        <strong class="pn-value">${fmtNum(t.demandLow, 0)}–${fmtNum(t.demandHigh, 0)} шт.</strong>
      </div>
      <p class="pn-sub">Середина диапазона (ориентир): ${fmtNum(t.demandExpected, 0)} шт. · В «Оценке до события» (до множителя карточек): ${esc(fp.demandLow !== undefined ? `${fp.demandLow}–${fp.demandHigh} шт. (центр ${fp.demandCenter})` : `${fmtNum(t.demandEarlyLow, 0)}–${fmtNum(t.demandEarlyHigh, 0)} шт.`)}</p>
      ${fixedCashNote ? `<p class="pn-sub"><strong>Включён фиксированный спрос обучения:</strong> отклонение 0 % — продажи идут точно по ориентиру, если хватает годных ламп.</p>` : `<p class="pn-sub">${esc(fp.disclaimer || 'Прогноз — не гарантия')}: фактический спрос в месяце возьмётся по seed внутри диапазона ${fmtNum(t.demandLow, 0)}–${fmtNum(t.demandHigh, 0)} шт.</p>`}
    </div>

    <dl class="pn-dl">
      <div class="pn-pair">
        <dt>Годных на продажу и склад (запуск ${fmtNum(t.plannedProduction, 0)} → начато ${fmtNum(t.started, 0)})</dt>
        <dd class="num">${fmtNum(t.goodProduced, 0)} годных из пула ${fmtNum(t.fgPoolQtyBeforeSales, 0)} шт.</dd>
      </div>
      <div class="pn-pair">
        <dt>Брак партии</dt>
        <dd class="num">${fmtNum(t.defects, 0)} шт. (${esc(t.defectPercentText || fmtPct(t.defectPercent, 1))})</dd>
      </div>
      <div class="pn-pair">
        <dt>Ожидаемые продажи (при спросе-ориентире)</dt>
        <dd class="num"><strong>${fmtNum(t.sold, 0)} шт.</strong> · выручка ${money(t.revenue)}</dd>
      </div>
      <div class="pn-pair">
        <dt>Остаток готовых ламп на конец (на складе)</dt>
        <dd class="num">${fmtNum(t.fgQtyEnd, 0)} шт. (${esc(fmtUE(t.fgValueEnd))})</dd>
      </div>
      <div class="pn-pair">
        <dt>Остаток сырья на конец</dt>
        <dd class="num">${fmtNum(t.rawKitsEnd, 0)} компл. (использовано ${fmtNum(t.rawKitsUsed, 0)})</dd>
      </div>
    </dl>

    <div class="pn-money-block">
      <h4 class="pn-subhead">Движение денег на счету</h4>
      <dl class="pn-dl">
        <div class="pn-pair">
          <dt>Поступит денег за месяц</dt>
          <dd class="num">+${money(t.cashInTotal)}</dd>
        </div>
      </dl>
      <ul class="pn-mini-list">
        <li>Из них от прошлых счетов клиентов (AR): ${money(t.cashInFromPriorAR)}</li>
        <li>Сразу при отгрузке новых продаж (70 %): ${money(t.cashInImmediateSales)}</li>
        ${t.cashInEarlyDiscountedTotalReceived ? `<li>Досрочные оплаты со скидкой (получено на счёт): ${money(t.cashInEarlyDiscountedTotalReceived)}</li>` : ''}
        ${t.cashInLoanReceived ? `<li>Полученный заём (не выручка!): +${money(t.cashInLoanReceived)}</li>` : ''}
      </ul>
      <dl class="pn-dl">
        <div class="pn-pair">
          <dt>Будет оплачено по счетам</dt>
          <dd class="num">−${money(t.cashOutTotal)}</dd>
        </div>
        <div class="pn-pair pn-pair-highlight">
          <dt>Ожидаемый остаток денег (не гарантия)</dt>
          <dd class="num">${money(t.cashEnd)}</dd>
        </div>
      </dl>
      <p class="pn-sub">Внутри этой суммы метка резерва — ${fmtUE(t.reserveEnd)} (не сверх денег!). Доступно без метки резерва: <strong>${money(t.availableOutsideReserve)}</strong>. Не оплаченная сразу часть новых продаж (30 %): ${money(Math.max(0, Math.round((t.revenue - t.cashInImmediateSales) * 100) / 100))} уйдёт в ожидаемые от клиентов на месяц ${fmtNum(model.m + 1, 0)}.</p>
      ${t.cashInLoanReceived || t.paidLoanPrincipal ? `<p class="pn-sub">Тело займа (основной долг): выплачено ${money(t.paidLoanPrincipal)} — это меняет долг и кассу, но не прибыль.</p>` : ''}
    </div>

    <div class="pn-profit-block">
      <div class="pn-row">
        <span class="pn-label">Ожидаемый чистый результат (прибыль)</span>
        <strong class="pn-value ${t.netResult >= 0 ? 'text-ok' : 'text-err'}">${fmtSignedUE(t.netResult)}</strong>
      </div>
      <p class="pn-sub">Выручка ${fmtUE(t.revenue)} минус себестоимость проданного ${fmtUE(t.cogs)} и расходы периода (постоянные ${fmtUE(t.fixedExpense)}, реклама, обслуживание, проценты ${fmtUE(t.interestExpense)}, налог ${fmtUE(t.tax)}). Прибыль ≠ денежный приход.</p>
    </div>

    <div class="pn-risk-box ${hasShortfall ? 'is-risky' : 'is-calm'}" data-shortfall="${hasShortfall ? 'yes' : 'no'}">
      <p class="pn-risk-title">${icon(hasShortfall ? 'alert' : 'shield', 18)} Риск по деньгам</p>
      ${hasShortfall
        ? `<p class="pn-risk-text">Не хватит денег на наступившие счета примерно на <strong>${fmtUE(t.cashShortfall)}</strong>.${reserveTooHigh ? ' Деньги на счету есть, но часть удерживается вашей меткой желаемого резерва!' : ' Денег на счету меньше суммы счетов и доступных поступлений.'} Тогда после расчёта откроется восстановление (никакого автокредита!).</p>
           <button type="button" class="btn btn-sm btn-secondary btn-block" data-action="quick-lower-reserve" data-target-reserve="${Math.max(0, Math.min(Number(model.draft.desiredReserve) || 0, (t.reserveStart || 0) - Math.ceil(t.cashShortfall)))}">Снизить желаемый резерв в плане до ${fmtNum(Math.max(0, Math.round((Number(model.draft.desiredReserve) || 0) - (t.cashShortfall || 0))), 0)} УЕ</button>`
        : `<p class="pn-risk-text">По этой оценке сверх желаемого резерва хватает денег, чтобы закрыть счета текущего месяца. Это прогноз при ориентире спроса, а не обещание будущего остатка.</p>`}
    </div>

    ${renderRuleDetails(t.defectFactors ? `Факторы доли брака партии: ${(t.defectFactors || []).map(f => typeof f === 'string' ? f : `${f.label || 'фактор'} (${Number(f.pp) >= 0 ? '+' : ''}${fmtNum(f.pp, 1)} п.п.)`).join('; ') || 'базовые условия'}. Средняя учётная стоимость одной годной лампы этой партии (вместе с затратами на брак): ${fmtNum(t.avgBatchUnitCost, 2)} УЕ.` : 'Затраты партии делятся на годные лампы — затраты брака учтены в себестоимости.', 'Откуда берутся затраты на лампу')}
  `;
}

/** Компактная мобильная сводка «План сейчас» над полями плана (обновляется в refreshPlanningRegions без перерисовки полей). */
export function renderMobileForecastBody(ctx, model) {
  const t = model && model.sim ? model.sim.totals : null;
  if (!t || model.numCheck.ok === false) {
    return `<span class="mfs-note">Заполните числа в полях — и здесь сразу появится оценка.</span>`;
  }
  return `<div class="mfs-grid">
    <div class="mfs-item"><span>Продажи (прогноз)</span><strong>${fmtNum(t.sold, 0)} шт.</strong></div>
    <div class="mfs-item"><span>Выручка</span><strong>${fmtUE(t.revenue)}</strong></div>
    <div class="mfs-item"><span>Прибыль (оценка)</span><strong class="${t.netResult >= 0 ? 'text-ok' : 'text-err'}">${fmtSignedUE(t.netResult)}</strong></div>
    <div class="mfs-item"><span>Деньги на конец</span><strong>${money(t.cashEnd)}</strong></div>
  </div>
  <div class="mfs-foot"><span class="mfs-tag">Оценка до события — не факт</span><button type="button" class="btn btn-xs btn-ghost" data-action="scroll-to-section" data-section-id="plan-now-panel">Подробнее</button></div>`;
}

export function renderPlanningScreen(ctx, model) {
  const { game, cfg, draft, limits, m, totalMonths, check } = model;
  const tools = game.toolsAvailable || cfg.tools || {};
  const maintFrom = tools.maintenanceFromMonth ?? cfg.tools?.maintenanceFromMonth ?? 4;
  const trainFrom = tools.trainingFromMonth ?? cfg.tools?.trainingFromMonth ?? 5;
  const loanFrom = tools.loanFromMonth ?? cfg.tools?.loanFromMonth ?? 5;
  const maintCost = cfg.production?.maintenanceCost ?? 80;
  const trainCost = cfg.production?.trainingCost ?? 100;
  const me = limits.monthEffects || {};
  const maintAllowed = m >= maintFrom || me.maintenanceChoiceEffect !== null && Boolean(me.maintenanceChoiceEffect);
  const trainAllowed = m >= trainFrom || Boolean(me.offersTraining);
  const principalDebt = model.principalDebt;
  const loanEnabled = cfg.loan?.enabled !== false;
  const loanAllowed = loanEnabled && m >= loanFrom && principalDebt <= 0.01;
  const maintVal = Number(draft.maintenance) || 0;
  const trainVal = Number(draft.training) || 0;
  const errors = check.errors || [];
  const warns = check.warnings || [];


  // Месяц 2: сравнение трёх вариантов рекламы из движка:
  let month2AdsBlock = '';
  if (m === 2 && model.numCheck.ok) {
    try {
      const adsPack = getMonth2AdsComparisonOptions(game, model.draft, cfg);
      const opts = (adsPack.options || []).slice(0, 3);
      month2AdsBlock = `<div class="month-special-box" data-block="m2-ads-options">
        <h3 class="sub-heading">${esc(adsPack.title || 'Реклама во втором месяце: сравните варианты')}</h3>
        <p class="muted small-text">${esc(adsPack.adIsExpenseText || '')}</p>
        <div class="m2-ads-options-grid">
          ${opts.map(o => {
            const active = Number(draft.ads) === Number(o.budget ?? o.adsBudgetUE ?? 0);
            const budget = Number(o.budget ?? o.adsBudgetUE ?? 0);
            return `<div class="m2-ads-card${active ? ' is-current-choice' : ''}">
              <strong class="m2-opt-label">${esc(o.label || `Реклама ${budget} УЕ`)}</strong>
              <p class="small-text">Бюджет: ${money(o.adsBudgetUE ?? o.budget)} · выручка-прогноз: ${money(o.revenueUE ?? o.expectedRevenue)}</p>
              <p class="small-text">Чистый результат при ориентире: ${money(o.expectedProfitUE ?? o.netResultExpected)} · спрос: ${esc(o.demandRangeText || 'в диапазоне сценария')}</p>
              <button type="button" class="btn btn-sm btn-secondary" data-action="apply-ads-budget" data-budget="${esc(budget)}">${active ? 'Уже выбрано — пересчитать' : `Поставить рекламу ${fmtNum(budget, 0)} УЕ`}</button>
            </div>`;
          }).join('')}
        </div>
      </div>`;
    } catch (_e) { month2AdsBlock = ''; }
  }

  // Месяц 3/5/6 дополнительная опора из движка (без перегруза — одна компактная карточка подсказки):
  let extraStageSupport = '';
  if (m === 3) {
    extraStageSupport = `<div class="month-special-box">
      <h3 class="sub-heading">Смотрим шире одного месяца (поддержка 3-го месяца)</h3>
      <p class="small-text">В прогнозе выше разделены строки «Поступит денег» (в том числе оплата прошлых счетов клиентов и 70 % новых продаж) и «Ожидаемый чистый результат» (прибыль по правилу начисления). Разница между ними — это отложенные счета, запасы и разница сроков оплаты.</p>
      <p class="small-text">Условия обучения: можно также сравнить варианты «Что если?» ниже с разным объёмом закупки сырья и отсрочкой по событию — оригинальный черновик при этом не меняется.</p>
    </div>`;
  }
  if (m === 5 && (loanAllowed || draft.takeLoan)) {
    try {
      const alt = getMonth5CreditAlternatives(game, model.draft, cfg);
      extraStageSupport = `<div class="month-special-box" data-block="m5-credit-alternatives">
        <h3 class="sub-heading">${esc(alt.title || 'Месяц 5: три честных пути — с заёмом или без него')}</h3>
        <p class="muted small-text">${esc(alt.loanAvailabilityText || '')}</p>
        <ul class="plain-list small-text">
          ${(alt.options || []).map(o => `<li><strong>${esc(o.title)}:</strong> ${esc(o.description)}</li>`).join('')}
        </ul>
        <p class="small-text"><strong>${esc(alt.principalVsInterestSeparateText || '')}</strong></p>
      </div>`;
    } catch (_e) { /* опора необязательна */ }
  }

  const events = game.currentMonthEvents || [];
  const hasEvOptions = events.some(ev => Array.isArray(ev.options) && ev.options.length > 0);

  const topBackLabel = (ctx && ctx.backLabelText) ? ctx.backLabelText : 'Назад к обзору месяца';

  return `
    <div class="top-back-bar">
      <button type="button" class="btn btn-sm btn-secondary back-pill-btn" data-action="app-back" data-focus-key="plan-back-top">${icon('arrowLeft', 16)}<span>${esc(topBackLabel)}</span></button>
      <span class="tb-crumb muted small-text">Черновик сохраняется</span>
    </div>
    <div class="page-header-block">
      <div class="page-kicker-row">
        <span class="soft-pill">План месяца ${fmtNum(m, 0)}</span>
        <span class="muted">Пока вы не подтвердите ход, деньги и склад не меняются</span>
      </div>
      <h1 id="page-title" tabindex="-1">План месяца ${fmtNum(m, 0)} из ${fmtNum(totalMonths, 0)}</h1>
      <p class="lead">Меняйте решения в полях и сразу смотрите оценку «План сейчас». Можно зайти в журнал или справочник и вернуться кнопкой «Назад» — введённые числа и место на странице сохранятся.</p>
      ${renderPhaseSteps(2)}
      <div class="header-hint-row">
        <button type="button" class="btn btn-sm btn-secondary hint-chip" data-action="show-context-hint" data-hint-key="plan-fields">${icon('question', 16)}<span>Подсказка: как работать с полями плана</span></button>
        <button type="button" class="btn btn-sm btn-ghost hint-highlight-toggle" data-action="toggle-hint-highlight-mode" aria-pressed="${ctx.settings && ctx.settings.highlightHints !== false ? 'true' : 'false'}">${icon('bulb', 16)}<span>Подсветка подсказок: ${ctx.settings && ctx.settings.highlightHints !== false ? 'вкл.' : 'выкл.'}</span></button>
      </div>
    </div>

    ${game.phase === 'recovery' ? `<div class="msg msg-error"><div class="msg-icon">${icon('alert', 20)}</div><div class="msg-body"><p class="msg-text">Месяц уже сыгран и ждёт восстановления. План этого месяца повторно применять нельзя — <button type="button" class="link-btn" data-action="go-recovery">перейти к восстановлению</button>.</p></div></div>` : ''}

    ${renderTutorialHint(ctx, 'planning')}

    <div id="plan-stage-support" class="plan-stage-support-wrap">
      ${renderStageSupportHtml(model)}
    </div>

    <form class="planning-form" id="plan-form" novalidate data-form="plan">
      <div class="planning-grid">
        <div class="plan-left-col" data-tour="plan-fields">
          <div class="card mobile-forecast-strip" id="mobile-forecast-strip">
            <div class="mfs-head">${icon('chart', 16)}<strong>План сейчас · короткий прогноз</strong></div>
            <div id="mobile-forecast-body">${renderMobileForecastBody(ctx, model)}</div>
          </div>
          <section class="card plan-group-card" aria-labelledby="pg-price-title">
            <h2 id="pg-price-title" class="group-title">${icon('wallet', 20)} 1. Цена за настольную лампу «Люмен»</h2>
            ${renderPlanField('price', model, errors, warns)}
          </section>

          <section class="card plan-group-card" aria-labelledby="pg-prod-title">
            <h2 id="pg-prod-title" class="group-title">${icon('lamp', 20)} 2. Производство и закупка сырья</h2>
            <div class="two-fields-row">
              ${renderPlanField('production', model, errors, warns)}
            </div>
            ${renderPlanField('purchaseRaw', model, errors, warns)}

            <div class="limits-summary-strip">
              <span>Доступная мощность сейчас: <strong class="num">${fmtNum(limits.effectiveCapacity, 0)} шт.</strong></span>
              <span>Труд: <strong class="num">${fmtNum(limits.laborCapacity, 0)} шт.</strong></span>
              <span>Сырья с учётом прихода и закупки: <strong class="num">${fmtNum(limits.rawAvailableBeforeProduction, 0)} компл.</strong></span>
              <span>Максимум начать по ресурсам: <strong class="num">${fmtNum(limits.maxAllowedProduction ?? limits.physicalMaxProduction, 0)} шт.</strong></span>
            </div>
            ${limits.maxAllowedProduction !== undefined ? `<p class="field-help">Почему максимум начать — ${fmtNum(limits.maxAllowedProduction, 0)} шт.? Выпуск фактически ограничен минимумом из физической мощности (${fmtNum(limits.effectiveCapacity, 0)} шт.), рабочей силы (${fmtNum(limits.laborCapacity, 0)} шт.) и комплектов сырья (${fmtNum(limits.rawAvailableBeforeProduction, 0)} компл., по ${fmtNum(limits.materialPerLamp, 0)} компл. на лампу).</p>` : ''}

            ${me.supplierCreditOffered
              ? `<fieldset class="radio-fieldset">
                  <legend class="field-label">Условия оплаты сырья в этом месяце (поставщик «Материал+» предложил выбор по событию)</legend>
                  <label class="radio-option"><input type="radio" name="supplierPaymentChoice" value="immediate" data-plan-choice="supplierPaymentChoice" ${draft.supplierPaymentChoice !== 'credit-1m' ? 'checked' : ''}><span>Оплатить сразу при поступлении на склад — деньги уйдут в этом месяце, без доплаты поставщику.</span></label>
                  <label class="radio-option"><input type="radio" name="supplierPaymentChoice" value="credit-1m" data-plan-choice="supplierPaymentChoice" ${draft.supplierPaymentChoice === 'credit-1m' ? 'checked' : ''}><span>Отсрочка поставщика на 1 месяц — счёт попадёт в открытые «К оплате» сроком на месяц ${fmtNum(m + 1, 0)}${me.supplierCreditFeePercent ? `, учебная плата за отсрочку — ${fmtNum(me.supplierCreditFeePercent, 1)} % (учтена движком отдельно)` : ''}.</span></label>
                </fieldset>`
              : `<p class="muted small-text">Условия оплаты поставщику в этом месяце стандартные: счёт за пришедший новый сырьевой запас выставляется с оплатой в месяц прихода.</p>`}
          </section>

          <section class="card plan-group-card" aria-labelledby="pg-ads-title">
            <h2 id="pg-ads-title" class="group-title">${icon('clients', 20)} 3. Реклама и защитный резерв</h2>
            ${renderPlanField('ads', model, errors, warns)}
            ${month2AdsBlock}
            ${renderPlanField('desiredReserve', model, errors, warns)}
          </section>

          <section class="card plan-group-card" aria-labelledby="pg-tools-title">
            <h2 id="pg-tools-title" class="group-title">${icon('gear', 20)} 4. Обслуживание, обучение и займ</h2>

            <div class="tool-row" data-tool-row="maintenance">
              <div class="tool-info">
                <strong class="tool-title">Обслуживание оборудования</strong>
                <p class="muted small-text">Базовая цена — ${fmtUE(maintCost)}. Повышает состояние оборудования на +${fmtNum(cfg.production?.maintenanceConditionGain ?? 15, 0)} пунктов (не выше 100) и снижает долю брака текущей партии на 2 п.п. Сейчас состояние оборудования — ${fmtNum(game.equipmentCondition, 0)} из 100 (износ −${fmtNum(cfg.production?.equipmentWearPerMonth ?? 4, 0)} п. в конце каждого месяца).</p>
                ${!maintAllowed ? `<p class="locked-note">${icon('clock', 14)} Доступно с месяца ${fmtNum(maintFrom, 0)} в этом сценарии — сейчас выбран «Не проводить» (0 УЕ). Это сценарное ограничение, а не ошибка плана.</p>` : ''}
                ${me.maintenanceDiscountPercent ? `<p class="small-text">Событие месяца: скидка на обслуживание ${fmtNum(me.maintenanceDiscountPercent, 0)} % учтена движком.</p>` : ''}
              </div>
              <div class="segmented-btns" role="group" aria-label="Обслуживание оборудования">
                <button type="button" class="seg-btn${maintVal === 0 ? ' is-active' : ''}" aria-pressed="${maintVal === 0 ? 'true' : 'false'}" data-action="set-tool-choice" data-field="maintenance" data-value="0" data-focus-key="maint-0" ${!maintAllowed && maintVal !== 0 ? '' : ''}>Не проводить (0 УЕ)</button>
                <button type="button" class="seg-btn${maintVal > 0 ? ' is-active' : ''}" aria-pressed="${maintVal > 0 ? 'true' : 'false'}" data-action="set-tool-choice" data-field="maintenance" data-value="${maintCost}" data-focus-key="maint-cost" ${maintAllowed ? '' : `disabled aria-disabled="true"`}>Провести за ${fmtNum(maintCost, 0)} УЕ</button>
              </div>
            </div>

            <div class="tool-row" data-tool-row="training">
              <div class="tool-info">
                <strong class="tool-title">Обучение работников</strong>
                <p class="muted small-text">Стоимость — ${fmtUE(trainCost)} в этом месяце (расход месяца и счёт к оплате). Эффект на брак начинается <strong>со следующего месяца</strong>: −2 п.п. за курс, суммарно не больше −8 п.п. за всю игру (сейчас суммарный бонус: −${fmtNum((game.trainingLevel || 0) * 2, 0)} п.п.). Улучшенная мастерская на картинке появится после реального обучения.</p>
                ${!trainAllowed ? `<p class="locked-note">${icon('clock', 14)} Доступно с месяца ${fmtNum(trainFrom, 0)} (или когда событие месяца откроет курсы) — сейчас выбрано «Не обучать» (0 УЕ).</p>` : (me.offersTraining && m < trainFrom ? `<p class="small-text text-ok">В этом месяце карточка события открыла возможность обучения раньше срока.</p>` : '')}
              </div>
              <div class="segmented-btns" role="group" aria-label="Обучение работников">
                <button type="button" class="seg-btn${trainVal === 0 ? ' is-active' : ''}" aria-pressed="${trainVal === 0 ? 'true' : 'false'}" data-action="set-tool-choice" data-field="training" data-value="0" data-focus-key="train-0">Не обучать (0 УЕ)</button>
                <button type="button" class="seg-btn${trainVal > 0 ? ' is-active' : ''}" aria-pressed="${trainVal > 0 ? 'true' : 'false'}" data-action="set-tool-choice" data-field="training" data-value="${trainCost}" data-focus-key="train-cost" ${trainAllowed ? '' : 'disabled aria-disabled="true"'}>Обучить за ${fmtNum(trainCost, 0)} УЕ</button>
              </div>
            </div>

            <div class="tool-row" data-tool-row="takeLoan">
              <div class="tool-info">
                <strong class="tool-title">Учебный заём ${fmtUE(cfg.loan?.amount ?? 600)}</strong>
                <p class="muted small-text">Срок — ${fmtNum(cfg.loan?.termMonths ?? 3, 0)} мес., ставка — ${fmtPct(Math.round((cfg.loan?.monthlyRate ?? 0.02) * 1000) / 10, 1)} в месяц на остаток основного долга. Заём приходит на счёт сразу, но увеличивает долг на ту же сумму и <strong>не увеличивает прибыль</strong>. Проценты уменьшают прибыль, погашение основного долга — только деньги и долг.</p>
                ${!loanAllowed
                  ? `<p class="locked-note">${icon('clock', 14)} ${principalDebt > 0.01 ? `У вас уже есть активный заём (остаток основного долга ${fmtUE(principalDebt)}): по правилам одновременно можно иметь только один.` : (loanEnabled ? `Заём доступен с месяца ${fmtNum(loanFrom, 0)} в этом сценарии.` : 'Займы выключены правилами сценария.')} ${m >= (tools.loanPreviewFromMonth ?? loanFrom) - 0 ? 'Проверить будущие платежи по графику можно заранее кнопкой справа.' : ''}</p>`
                  : `<p class="small-text">Если выберете «Брать заём», при нажатии «Завершить месяц» откроется отдельное окно подтверждения займа с точным графиком.</p>`}
              </div>
              <div class="stack-btns">
                <div class="segmented-btns" role="group" aria-label="Учебный заём">
                  <button type="button" class="seg-btn${!draft.takeLoan ? ' is-active' : ''}" aria-pressed="${!draft.takeLoan ? 'true' : 'false'}" data-action="set-take-loan" data-value="0" data-focus-key="loan-no">Без займа</button>
                  <button type="button" class="seg-btn${draft.takeLoan ? ' is-active' : ''}" aria-pressed="${draft.takeLoan ? 'true' : 'false'}" data-action="set-take-loan" data-value="1" data-focus-key="loan-yes" ${loanAllowed ? '' : 'disabled aria-disabled="true"'}>Взять ${fmtNum(cfg.loan?.amount ?? 600, 0)} УЕ</button>
                </div>
                <button type="button" class="btn btn-xs btn-secondary" data-action="open-loan-schedule-preview" data-focus-key="loan-prev-btn">График платежей займа</button>
              </div>
            </div>
          </section>

          <section class="card plan-group-card" aria-labelledby="pg-ev-title">
            <h2 id="pg-ev-title" class="group-title">${icon('journal', 20)} 5. Реакция на события месяца</h2>
            ${events.length === 0 ? `<p class="muted">В этом месяце нет карточек событий — дополнительных решений по событиям нет.</p>` : ''}
            ${events.map(ev => {
              const opts = Array.isArray(ev.options) ? ev.options : [];
              if (opts.length === 0) {
                return `<div class="ev-react-item" data-event-id="${esc(ev.id)}">
                  <p class="ev-react-title"><strong>${esc(ev.title)}</strong></p>
                  <p class="muted">Реакция не требуется: эффект карточки применяется сам по условиям, описанным в «Новостях».</p>
                </div>`;
              }
              return `<fieldset class="radio-fieldset ev-react-item" data-event-id="${esc(ev.id)}">
                <legend class="field-label">${esc(ev.title)} — выберите реакцию</legend>
                ${ev.description ? `<p class="muted small-text">${esc(ev.description)}</p>` : ''}
                ${opts.map((o, idx) => {
                  const val = o.value ?? o.id ?? String(idx);
                  const cur = draft.eventOption && draft.eventOption[ev.id] !== undefined ? draft.eventOption[ev.id] : (ev.defaultOption ?? val);
                  const checked = String(cur) === String(val) || (draft.eventOption === undefined && idx === 0);
                  return `<label class="radio-option">
                    <input type="radio" name="ev-${esc(ev.id)}" value="${esc(val)}" data-event-option="${esc(ev.id)}" ${checked ? 'checked' : ''}>
                    <span><strong>${esc(o.label || o.title || `Вариант ${idx + 1}`)}</strong>${o.description || o.effectText ? ` — ${esc(o.description || o.effectText)}` : ''}${o.consequenceText ? `<span class="block muted small-text">${esc(o.consequenceText)}</span>` : ''}</span>
                  </label>`;
                }).join('')}
              </fieldset>`;
            }).join('')}
            ${!hasEvOptions && events.length > 0 ? `<p class="small-text muted">Выбор вариантов в этом месяце не требуется — надпись «Реакция не требуется» показана у каждой карточки.</p>` : ''}
          </section>

          <section class="card plan-review-entry" aria-labelledby="pre-check-title" data-tour="plan-review-entry">
            <h2 id="pre-check-title" class="section-title">Готовы перейти к проверке плана?</h2>
            <div id="plan-messages-region">
              ${renderPlanMessagesRegion(model, { compact: false })}
            </div>
            <div class="sticky-action-bar inline-bar">
              <button type="button" class="btn btn-secondary" data-action="cancel-draft-to-overview">К обзору месяца (черновик сохранится)</button>
              <div class="bar-actions-right">
                <button type="button" class="btn btn-secondary" data-action="open-calc-preview" data-focus-key="see-calc-btn">Посмотреть расчёт</button>
                <button type="submit" class="btn btn-primary btn-lg" data-action="go-review" data-focus-key="go-review-btn">Проверить план ${icon('arrowRight', 18)}</button>
              </div>
            </div>
          </section>
        </div>

        <aside class="plan-right-col" aria-label="Оценка текущего плана">
          <section class="card plan-now-card" id="plan-now-panel" aria-labelledby="pn-heading">
            <div class="pn-header">
              <h2 id="pn-heading" class="section-title">План сейчас</h2>
              <div class="pn-head-side"><span class="pn-tag">Прогноз, не факт</span><button type="button" class="btn btn-xs btn-secondary hint-chip hint-chip-compact" data-action="show-context-hint" data-hint-key="plan-forecast" aria-label="Подсказка: как читать блок План сейчас">${icon('question', 14)}<span>Подсказка</span></button></div>
            </div>
            <div id="plan-now-body">
              ${renderPlanNowBody(ctx, model)}
            </div>
          </section>

          <div class="side-quick-links card">
            <h3 class="sub-heading">Быстрые инструменты плана</h3>
            <div class="stack-btns">
              <button type="button" class="btn btn-secondary btn-block" data-action="scroll-to-section" data-section-id="what-if-section">${icon('refresh', 18)}<span>Что если? — сравнить варианты</span></button>
              <button type="button" class="btn btn-secondary btn-block" data-action="scroll-to-section" data-section-id="demand-insight-section">${icon('chart', 18)}<span>Как рассчитан спрос?</span></button>
              <button type="button" class="btn btn-secondary btn-block" data-action="scroll-to-section" data-section-id="plan-cal-section">${icon('calendar', 18)}<span>Календарь платежей</span></button>
              <button type="button" class="btn btn-ghost btn-block" data-action="go-nav-return" data-target="journal">${icon('journal', 18)}<span>Журнал (черновик сохранится)</span></button>
              <button type="button" class="btn btn-ghost btn-block" data-action="go-nav-return" data-target="glossary">${icon('book', 18)}<span>Справочник (черновик сохранится)</span></button>
            </div>
            <button type="button" class="btn btn-sm btn-secondary btn-block top-gap" data-action="reset-draft-to-default">Сбросить поля плана к стартовым значениям месяца</button>
          </div>
        </aside>
      </div>
    </form>

    <div class="planning-lower-blocks">

      <section id="demand-insight-section" class="card demand-insight-card" aria-labelledby="di-title">
        <h2 id="di-title" class="section-title">Как рассчитан спрос в этом месяце?</h2>
        ${renderDemandInsightHtml(model)}
      </section>

      <div id="plan-cal-section" class="scroll-anchor" tabindex="-1">
        ${renderPaymentCalendarCard(model.baseCalendar, { id: 'plan-cal-title', title: 'Календарь открытых счетов и графика займа (без нового плана)' })}
        <p class="muted small-text">Здесь показаны только реальные уже открытые счета и платежи графика займа. В оценку «План сейчас» выше дополнительно входят счета, которые породит ваш новый план закупки и производства.</p>
      </div>

      ${renderWhatIfSection(ctx, model)}
    </div>
  `;
}

export function renderDemandInsightHtml(model) {
  if (!model.sim) {
    return `<p class="muted">Формула спроса станет видна сразу, как только во всех пяти полях плана будут законченные числа (сейчас ввод не завершён — формулу по пустой ячейке мы не подставляем).</p>`;
  }
  try {
    const info = explainHowDemandCalculated(model.sim, model.cfg);
    return `
      <p class="small-text"><strong>${esc(info.substitutedFormula || info.formulaText)}</strong></p>
      ${info.formulaText ? `<p class="muted small-text">${esc(cleanMd(info.formulaText))}</p>` : ''}
      <div class="table-scroll-wrap">
        <table class="simple-table factors-table">
          <caption class="visually-hidden-caption">Множители и слагаемые формулы спроса</caption>
          <thead><tr><th scope="col">Фактор спроса</th><th scope="col">Значение во множителях</th><th scope="col">Как понять на человеческом языке</th></tr></thead>
          <tbody>
            ${(info.factors || []).map(f => `<tr>
              <th scope="row">${esc(f.label)}</th>
              <td class="num">${esc(f.multiplierText ?? '—')}</td>
              <td>${esc(cleanMd(f.explanation || f.formulaNote || ''))}${f.formulaNote && f.explanation ? `<span class="block muted small-text">${esc(cleanMd(f.formulaNote))}</span>` : ''}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <ul class="plain-list small-text muted">
        ${(info.assumptions || []).map(a => `<li>${esc(cleanMd(a))}</li>`).join('')}
      </ul>
      ${info.stockNote ? `<p class="small-text"><strong>Запас и спрос:</strong> ${esc(cleanMd(info.stockNote))}</p>` : ''}
      <p class="small-text muted">${esc(cleanMd(info.disclaimer || 'Прогноз — не гарантия'))} ${esc(cleanMd(info.roundingNote || ''))}</p>
    `;
  } catch (_e) {
    return `<p class="muted">Подробный разбор формулы доступен в отчёте месяца и справочнике.</p>`;
  }
}

export function renderWhatIfBody(ctx, model) {
  const cmp = ctx.whatIfResult || (ctx.session && ctx.session.lastWhatIfResult) || null;
  const plansW = ctx.session.whatifPlans || null;
  if (!plansW) return '<p class="muted">Задайте отличия во втором и третьем варианте и нажмите «Сравнить варианты».</p>';

  const cols = ['А', 'Б', 'В'];
  return `<p class="muted small-text">Вариант А — ваш текущий «План сейчас» (берётся напрямую из полей плана выше и никуда отсюда не записывается). Варианты Б и В начинаются с тех же закупки сырья, резерва и инструментов, что и ваш черновик, кроме изменённых вами цены, выпуска и рекламы.</p>
    <div class="whatif-inputs-grid">
      ${[1, 2].map(i => {
        const p = plansW[i] || {};
        return `<fieldset class="whatif-slot-card">
          <legend class="whatif-slot-title">Вариант ${cols[i]} (дополнительный)</legend>
          <div class="wi-field"><label for="wi-${i}-price">Цена (УЕ за лампу)</label><input type="text" inputmode="decimal" class="input input-num" id="wi-${i}-price" value="${esc(p.price ?? '')}" data-whatif-index="${i}" data-whatif-key="price" data-raw-keep="1" autocomplete="off"></div>
          <div class="wi-field"><label for="wi-${i}-production">Выпуск (штук)</label><input type="text" inputmode="numeric" class="input input-num" id="wi-${i}-production" value="${esc(p.production ?? '')}" data-whatif-index="${i}" data-whatif-key="production" data-raw-keep="1" autocomplete="off"></div>
          <div class="wi-field"><label for="wi-${i}-ads">Реклама (УЕ)</label><input type="text" inputmode="decimal" class="input input-num" id="wi-${i}-ads" value="${esc(p.ads ?? '')}" data-whatif-index="${i}" data-whatif-key="ads" data-raw-keep="1" autocomplete="off"></div>
          <p class="muted small-text">Закупка сырья: ${esc(fmtNum(model.plan.purchaseRaw, 0))} компл., желаемый резерв: ${esc(fmtNum(model.plan.desiredReserve, 0))} УЕ — как в вашем текущем плане.</p>
        </fieldset>`;
      }).join('')}
    </div>
    <button type="button" class="btn btn-primary" data-action="compute-what-if" data-focus-key="whatif-run">Сравнить мой план с этими вариантами</button>`;
}

export function renderWhatIfResultsHtml(ctx) {
  const cmp = ctx.whatIfResult || (ctx.session && ctx.session.lastWhatIfResult) || null;
  if (!cmp || !Array.isArray(cmp.items) || cmp.items.length === 0) {
    return `<p class="muted">Сравнение ещё не запускалось — заполните варианты Б и В и нажмите кнопку выше.</p>`;
  }
  const items = cmp.items;
  const metricRow = (label, fn, subFn) => `<tr><th scope="row">${esc(label)}</th>${items.map(it => `<td class="num">${fn(it)}${subFn ? `<span class="block muted small-text">${subFn(it)}</span>` : ''}</td>`).join('')}</tr>`;
  const labels = ['План А (ваш текущий)', 'План Б (вариант)', 'План В (вариант)'];

  return `<div class="whatif-result-box" role="region" aria-label="Результаты сравнения вариантов" tabindex="-1" id="whatif-results">
    <p class="small-text"><strong>${esc(cmp.snapshotLabel || '')}</strong></p>
    <div class="table-scroll-wrap">
      <table class="simple-table whatif-table">
        <caption class="visually-hidden-caption">Сравнение трёх планов на одном снимке месяца</caption>
        <thead><tr><th scope="col">Показатель</th>${items.map((it, i) => `<th scope="col">${esc(labels[i] || `План ${i + 1}`)}<span class="block">Цена: ${esc(fmtNum(it.price, 2))} УЕ</span></th>`).join('')}</tr></thead>
        <tbody>
          ${metricRow('Диапазон спроса', it => esc(it.demandRangeText))}
          ${metricRow('Продано ламп (ожидание)', it => `${fmtNum(it.expectedSales, 0)} шт.`)}
          ${metricRow('Выручка', it => esc(fmtUE(it.revenue)))}
          ${metricRow('Валовая прибыль', it => esc(fmtUE(it.grossProfit)))}
          ${metricRow('Чистый результат (ожидаемая прибыль)', it => esc(fmtSignedUE(it.expectedProfit)))}
          ${metricRow('Деньги на конец (прогноз)', it => esc(fmtUE(it.cashEnd)))}
          ${metricRow('Остаток готовых ламп на складе', it => `${fmtNum(it.stockLeft, 0)} шт.`)}
          ${metricRow('Остаток сырья на складе', it => `${fmtNum(it.rawLeft, 0)} компл.`)}
        </tbody>
      </table>
    </div>
    <div class="whatif-risk-cards">
      ${items.map((it, i) => `<div class="wi-risk-card">
        <strong>${esc(labels[i] || `План ${i + 1}`)}</strong>
        <p class="small-text">${esc(it.risk || it.riskShortfallText || '')}</p>
        <p class="muted small-text">${esc(it.futureBillsText || '')}</p>
      </div>`).join('')}
    </div>
    <p class="small-text">${esc(cmp.criterionNote || '')}</p>
    <p class="small-text muted">${esc(cmp.disclaimer || '')}</p>
    <p class="small-text text-ok"><strong>Ваш основной черновик не изменён сравнением.</strong></p>
  </div>`;
}

function renderWhatIfSection(ctx, model) {
  return `<section id="what-if-section" class="card whatif-card" aria-labelledby="wi-title">
    <div class="card-head-row">
      <h2 id="wi-title" class="section-title">${icon('refresh', 20)} Что если? — сравнение двух-трёх планов</h2>
      <span class="soft-pill">Не меняет ваш план</span>
    </div>
    <p class="muted small-text">Все варианты рассчитываются на одном и том же снимке состояния мастерской, одних и тех же событиях месяца и одной точке диапазона спроса — середине диапазона (demandRoll = 0). Это честное сравнение «что изменилось бы в цифрах, если бы я выбрал другой план», а не попытка угадать случайный спрос.</p>
    <div id="whatif-inputs">
      ${renderWhatIfBody(ctx, model)}
    </div>
    <div id="whatif-results-slot" class="top-gap">
      ${renderWhatIfResultsHtml(ctx)}
    </div>
  </section>`;
}

export function renderPlanReviewScreen(ctx, model) {
  const { game, m, totalMonths, check, draft } = model;
  const canFinish = Boolean(model.numCheck.ok && check.ok && model.sim && game.phase !== 'recovery' && game.phase !== 'campaign-summary' && !(game.completedMonthIndices || []).includes(m));
  const t = model.sim ? model.sim.totals : null;
  const maint = Number(draft.maintenance) || 0;
  const train = Number(draft.training) || 0;

  const decisionRows = [
    ['Цена за одну лампу', model.numCheck.ok ? `${fmtNum(draft.price, 2)} УЕ` : esc(String(draft.price || 'не введено')), 'Цена меняет спрос и выручку за штуку'],
    ['План производства', model.numCheck.ok ? `${fmtNum(draft.production, 0)} шт.` : esc(String(draft.production || 'не введено')), `Фактический запуск будет не больше мощности (${fmtNum(model.limits.effectiveCapacity, 0)} шт.), рабочей силы и сырья`],
    ['Закупка сырья', model.numCheck.ok ? `${fmtNum(draft.purchaseRaw, 0)} компл.` : esc(String(draft.purchaseRaw || 'не введено')), draft.supplierPaymentChoice === 'credit-1m' ? 'Вы выбрали отсрочку поставщика на 1 месяц (по событию)' : 'Оплата счёта за пришедшее сырьё — в месяце прихода'],
    ['Рекламный бюджет', model.numCheck.ok ? `${money(draft.ads)}` : esc(String(draft.ads || 'не введено')), 'Расход текущего месяца (не откладывается и не капитализируется)'],
    ['Обслуживание оборудования', maint > 0 ? `${fmtNum(maint, 0)} УЕ` : '0 УЕ (не проводить)', maint > 0 ? '+15 пунктов состояния и −2 п.п. брака этой партии (с учётом событий)' : 'Состояние оборудования изнашивается на 4 пункта за месяц'],
    ['Обучение работников', train > 0 ? `${fmtNum(train, 0)} УЕ` : '0 УЕ (не обучать)', train > 0 ? '−2 п.п. брака со следующего месяца' : 'Обучение в этом месяце не заказывается'],
    ['Желаемый резерв (метка)', model.numCheck.ok ? money(draft.desiredReserve) : esc(String(draft.desiredReserve || 'не введено')), 'Метка на часть денег: счета оплачиваются из суммы сверх этого значения'],
    ['Финансирование (учебный заём)', draft.takeLoan ? `Взять ${fmtNum(game.scenarioConfig?.loan?.amount ?? 600, 0)} УЕ` : 'Без займа', draft.takeLoan ? 'Откроется отдельное окно подтверждения займа с графиком' : 'Новый заём не берётся'],
  ];

  const evs = game.currentMonthEvents || [];
  for (const ev of evs) {
    if (Array.isArray(ev.options) && ev.options.length) {
      const chosenVal = draft.eventOption ? draft.eventOption[ev.id] : undefined;
      const opt = ev.options.find(o => String(o.value ?? o.id) === String(chosenVal)) || ev.options[0];
      decisionRows.push([`Реакция: ${ev.title}`, opt ? (opt.label || opt.title || String(opt.value)) : String(chosenVal || 'по умолчанию'), 'Этот вариант будет передан в расчёт месяца']);
    }
  }

  const mostImportantWarning = (check.warnings && check.warnings[0]) || null;

  return `
    <div class="top-back-bar">
      <button type="button" class="btn btn-sm btn-secondary back-pill-btn" data-action="app-back" data-focus-key="review-back-top">${icon('arrowLeft', 16)}<span>${esc(ctx.backLabelText || 'Назад к редактированию плана')}</span></button>
      <span class="tb-crumb muted small-text">Черновик сохраняется при возврате</span>
    </div>
    <div class="page-header-block">
      <h1 id="page-title" tabindex="-1">Проверка плана перед завершением месяца ${fmtNum(m, 0)}</h1>
      <p class="lead">Финансовый и плановый аудит перед фиксацией. После нажатия «Завершить месяц» ход рассчитается ровно один раз — уже завершённый месяц нельзя изменить.</p>
    </div>

    ${renderPhaseSteps(3)}
    ${renderProgressRoute(game)}

    <div class="review-layout">
      <div class="review-main-col">
        <section class="card" aria-labelledby="dec-sum-title">
          <h2 id="dec-sum-title" class="section-title">Ваши решения и суммы этого месяца</h2>
          <dl class="review-dl">
            ${decisionRows.map(([label, val, note]) => `<div class="review-row">
              <dt>${esc(label)}</dt>
              <dd><strong class="num">${val}</strong><span class="block muted small-text">${esc(note)}</span></dd>
            </div>`).join('')}
          </dl>
        </section>

        <section class="card" aria-labelledby="fin-check-title">
          <h2 id="fin-check-title" class="section-title">Финансовый прогноз на этом плане</h2>
          ${model.sim && !model.hasUnfilled ? `
            <div class="fin-check-grid">
              <div><span class="muted small-text">Ожидаемые продажи</span><strong class="block big-num">${fmtNum(t.sold, 0)} шт.</strong></div>
              <div><span class="muted small-text">Выручка</span><strong class="block big-num">${money(t.revenue)}</strong></div>
              <div><span class="muted small-text">Чистый результат</span><strong class="block big-num">${money(t.netResult)}</strong></div>
              <div><span class="muted small-text">Ожидаемый остаток денег</span><strong class="block big-num">${money(t.cashEnd)}</strong></div>
            </div>
            ${t.hasCashShortfall ? `<div class="msg msg-warning"><div class="msg-icon">${icon('alert', 20)}</div><div class="msg-body"><p class="msg-title">Риск нехватки денег на счета в размере около ${fmtUE(t.cashShortfall)}</p><p class="msg-text">Ход не заблокирован — модель допускает кассовый разрыв и даёт варианты восстановления после расчёта. Вы можете продолжить как есть или вернуться в план и снизить закупку/желаемый резерв.</p></div></div>` : ''}
            ${(check.warnings || []).some(w => w.code === 'prod-over-material') ? `<p class="msg-inline-note">${icon('info', 16)} Предупреждение: план производства больше доступного сырья. Игра разрешит этот план, а фактический запуск ограничится ${fmtNum(t.started, 0)} лампами (вместо ${fmtNum(t.plannedProduction, 0)} по плану).</p>` : ''}
          ` : `<div class="msg msg-error"><div class="msg-icon">${icon('alert', 20)}</div><div class="msg-body"><p class="msg-text">Прогноз по текущим числам рассчитать нельзя — в полях плана есть пустые или незаконченные значения. Вернитесь к редактированию плана, чтобы их вписать.</p></div></div>`}
        </section>

        <section class="card" aria-labelledby="rev-errs-title">
          <h2 id="rev-errs-title" class="section-title">Результаты проверки и предупреждения</h2>
          <div id="plan-review-errors-region">
            ${renderPlanMessagesRegion(model, { reviewMode: true })}
          </div>
          ${!canFinish && model.numCheck.ok && model.check.ok ? `<p class="muted small-text">Этот месяц уже рассчитан или находится на шаге восстановления — повторное завершение невозможно (защита от двойного хода).</p>` : ''}
        </section>
      </div>

      <aside class="review-side-col">
        <div class="card confirm-side-card" data-tour="review-finish">
          <h2 class="section-title">Финальный шаг</h2>
          ${canFinish
            ? `<p class="small-text">Блокирующих ошибок нет — ${mostImportantWarning ? `есть предупреждение о риске: <strong>${esc(mostImportantWarning.title)}</strong> (можно продолжить)` : 'риски по деньгам в разумных пределах (прогноз не обещает факт)'}.</p>
               <button type="button" class="btn btn-primary btn-lg btn-block" data-action="open-finish-confirm" data-focus-key="finish-month-btn">${icon('check', 20)}<span>Завершить месяц</span></button>`
            : `<div class="blocked-explain-box" data-blocked-reason="true">
                <p class="msg-title">${icon('alert', 18)} Завершение месяца сейчас заблокировано</p>
                <p class="small-text">${!model.numCheck.ok
                  ? `В полях плана не заполнены законченные числа: ${esc(model.missingLabels.join(', '))}. Пустое значение и «−» не равны нулю.`
                  : `Есть блокирующие ошибки (${(check.errors || []).length}): ${esc((check.errors || []).map(e => e.title).slice(0, 3).join('; ') || 'см. список слева')}.`}</p>
                <p class="small-text">Кнопка «Завершить месяц» появится активной, когда все ошибки будут исправлены.</p>
              </div>
              <button type="button" class="btn btn-primary btn-lg btn-block" data-action="open-finish-confirm" disabled aria-disabled="true" title="Исправьте блокирующие ошибки плана">${icon('check', 20)}<span>Завершить месяц</span></button>`}
          <button type="button" class="btn btn-secondary btn-block top-gap" data-action="go-planning" data-focus-key="rev-back-edit">Вернуться к редактированию плана</button>
          <button type="button" class="btn btn-ghost btn-sm btn-block top-gap" data-action="open-calc-preview">Открыть полную таблицу расчёта</button>
          <button type="button" class="btn btn-ghost btn-sm btn-block top-gap hint-chip hint-chip-ghost" data-action="show-context-hint" data-hint-key="review-finish">${icon('question', 15)}<span>Что будет после нажатия?</span></button>
        </div>
      </aside>
    </div>
  `;
}

export function renderStageSupportHtml(model) {
  const { game, cfg, m, draft } = model;
  const me = model.limits.monthEffects || {};
  try {
    if (m === 3) {
      const s3 = getMonth3DecisionSupport(game, model.draft, cfg);
      const bf = s3.baseForecast || {};
      const sf = s3.scenarioForecast || {};
      const sb = s3.forecastsSideBySide || {};
      return `<section class="card m3-support-card" aria-labelledby="m3-supp-h">
        <h2 id="m3-supp-h" class="section-title">Месяц 3 · «Клиент оплатит позже»: два прогноза рядом</h2>
        <p class="small-text">${esc(s3.openReceivables?.explanationText || '')}</p>
        <div class="m3-two-forecasts">
          <div class="m3-fc-box base-fc">
            <h3 class="m3-fc-title">Базовый прогноз — оплата клиентов по плановому графику</h3>
            <p class="small-text">Поступлений денег в этом месяце: <strong class="num">${money(bf.cashInTotal || 0)}</strong></p>
            <p class="small-text">Ожидаемый остаток денег на конец: <strong class="num">${money(bf.cashEnd || 0)}</strong></p>
            <p class="small-text">Чистый результат: <strong class="num">${esc(fmtSignedUE(bf.netResult || 0))}</strong> · Выручка: ${fmtUE(bf.revenue || 0)}</p>
          </div>
          <div class="m3-fc-box scen-fc">
            <h3 class="m3-fc-title">Сценарный прогноз — с учётом события и вашей реакции на него</h3>
            <p class="small-text">Поступлений денег в этом месяце: <strong class="num">${money(sf.cashInTotal || 0)}</strong></p>
            <p class="small-text">Ожидаемый остаток денег на конец: <strong class="num">${money(sf.cashEnd || 0)}</strong></p>
            <p class="small-text">Чистый результат: <strong class="num">${esc(fmtSignedUE(sf.netResult || 0))}</strong> · Выручка: ${fmtUE(sf.revenue || 0)}</p>
          </div>
        </div>
        <p class="small-text"><strong>Разница:</strong> в сценарии на счету на <strong>${esc(fmtUE(Math.abs(sb.differenceCashUE || 0)))}</strong> меньше, чем в базовом графике, а чистый результат (прибыль) в обоих расчётах ${sb.netResultSameInBoth ? 'одинаковый' : 'отличается'}! Перенос оплаты переносит дату поступления денег, а не стирает выручку и не списывает прибыль дважды. Постоянные расходы (${esc(cfg.economy?.fixedCostMonthly || 350)} УЕ) остаются в счетах месяца в обоих случаях.</p>
        ${s3.warningTexts && s3.warningTexts.length ? s3.warningTexts.map(w => `<p class="warn-inline-text">• ${esc(w)}</p>`).join('') : ''}
        <h3 class="sub-heading">Как пройти месяц без принуждения к кредиту</h3>
        <ul class="plain-list small-text">
          ${(s3.waysToPassMonth || []).map(w => `<li><strong>${esc(w.label)}:</strong> ${esc(w.exampleChange || '')} ${esc(w.moneyEffectText || '')}</li>`).join('')}
        </ul>
        <p class="small-text muted">${esc(s3.creditNotPushedText || '')}</p>
      </section>`;
    }
    if (m === 4) {
      const m4 = getMonth4PlanCards(game, model.draft, cfg);
      return `<section class="card m4-support-card" aria-labelledby="m4-supp-h">
        <h2 id="m4-supp-h" class="section-title">${esc(m4.title || 'Резерв или рост')}</h2>
        <p class="small-text muted">Известное событие месяца уже показано выше в Новостях — здесь три примера разных стратегий, рассчитанные на вашем текущем снимке. Никакая из них не объявлена «правильной».</p>
        <div class="m4-cards-grid">
          ${(m4.cards || m4.options || []).slice(0, 3).map((c, idx) => `<div class="m4-card-item">
            <h3 class="m4-card-title">${esc(c.title || c.label || `Вариант ${idx + 1}`)}</h3>
            <p class="small-text">${esc(c.styleGoal || c.playerGoalNote || '')}</p>
            <ul class="kv-list compact-kv small-text">
              <li><span>Реклама / резерв</span><strong>${fmtNum(c.plan?.ads ?? 0, 0)} / ${fmtNum(c.plan?.desiredReserve ?? 0, 0)} УЕ</strong></li>
              <li><span>Обслуживание</span><strong>${fmtNum(c.plan?.maintenance ?? 0, 0)} УЕ</strong></li>
              <li><span>Деньги на счету на конец (прогноз)</span><strong>${money(c.cashEndTotalOnAccount ?? c.cashEnd ?? 0)}</strong></li>
              ${c.netResult !== undefined ? `<li><span>Чистый результат (ожидание)</span><strong>${fmtUE(c.netResult)}</strong></li>` : ''}
            </ul>
            <button type="button" class="btn btn-sm btn-secondary" data-action="apply-m4-card" data-m4-index="${idx}">Поставить этот вариант в поля плана</button>
          </div>`).join('')}
        </div>
        <p class="small-text">${esc(m4.noSingleRightAnswerText || '')}</p>
        <p class="small-text muted"><strong>Важно про резерв:</strong> ${esc(m4.reserveIsNotFreeMagicText || '')}</p>
      </section>`;
    }
    if (m === 5) {
      const alt = getMonth5CreditAlternatives(game, model.draft, cfg);
      return `<section class="card m5-support-card" aria-labelledby="m5-supp-h" data-block="m5-credit-alternatives">
        <h2 id="m5-supp-h" class="section-title">${esc(alt.title || 'График кредита: три честных пути')}</h2>
        <p class="small-text">${esc(alt.loanAvailabilityText || '')}</p>
        <ul class="plain-list small-text">
          ${(alt.options || []).map(o => `<li><strong>${esc(o.title)}</strong> — ${esc(o.description)}</li>`).join('')}
        </ul>
        <p class="small-text"><strong>Отдельно тело и отдельно проценты:</strong> ${esc(alt.principalVsInterestSeparateText || '')}</p>
        <p class="small-text muted">${esc(alt.comparisonRulesText || '')}</p>
      </section>`;
    }
    if (m === 6) {
      const m6 = getStage6BeforeTurnBriefing(game, cfg, model.draft);
      return `<section class="card m6-support-card" aria-labelledby="m6-supp-h">
        <h2 id="m6-supp-h" class="section-title">Устойчивая мастерская: шесть связей перед финальным ходом</h2>
        <p class="small-text">${esc(m6.knownRisksInAdvanceText || '')}</p>
        <div class="m6-ind-grid">
          ${(m6.indicators || []).slice(0, 6).map(it => `<div class="m6-ind-item" tabindex="0">
            <span class="small-text muted">${esc(it.label || 'Показатель')}</span>
            <strong class="m6-ind-val">${esc(it.value ?? '—')}</strong>
            ${it.whyItMatters ? `<p class="small-text">${esc(it.whyItMatters)}</p>` : (it.explanation ? `<p class="small-text">${esc(it.explanation)}</p>` : '')}
          </div>`).join('')}
        </div>
        <h3 class="sub-heading">Варианты реакции на одновременные события месяца 6</h3>
        <ul class="plain-list small-text">
          ${(m6.reactionOptions || []).slice(0, 4).map(r => `<li><strong>${esc(r.label)}</strong> — ${esc(r.explanation || '')}</li>`).join('')}
        </ul>
        ${m6.fixedSeedText ? `<p class="small-text muted">${esc(m6.fixedSeedText)}</p>` : ''}
      </section>`;
    }
  } catch (_e) { /* если подготовительный блок не собрался — основная форма плана работает всё равно */ }
  void me;
  return '';
}
