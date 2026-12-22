// @ts-check
/**
 * Экраны 8 и 13: month-result («Факт», план/факт, группы с формулами, события, карточки L по правилу L.13,
 * мини-вопросы без оценки) и recovery (дефицит, 4 ограниченных варианта с ценой, без автокредита).
 */

import { esc, cleanMd, money, fmtUE, fmtNum, fmtSignedUE, fmtCellValue } from '../components/format.js';
import { icon } from '../components/icons.js';
import { computeRecoveryContext, listRecoveryOptions, previewRecoveryOption } from '../domain/recovery.js';
import { sumPayables, sumPrincipalDebt } from '../domain/finance.js';
import { REVENUE_DEFINITION_TEXT, getRevenueQuestion, answerRevenueQuestion, getStageAfterTurnFeedback, getLoanCostQuestion, answerLoanCostQuestion } from '../scenarios/campaign.js';
import { CONCEPT_CARDS } from '../content/glossary.js';
import { MONTH_CHECK_QUESTIONS } from '../content/comprehension.js';
import { parseNumberInput } from '../domain/validatePlan.js';
import { renderProgressRoute } from './sharedChrome.js';

/** Выбирает 2–3 карточки понятий по реальным темам месяца и фактическому отчёту. */
export function pickContextCardsForMonth(m, report) {
  const t = report?.totals || {};
  const byMonth = {
    1: ['l1', 'l3'],
    2: ['l1', 'l7', 'l3'],
    3: ['l2', 'l11'],
    4: ['l5', 'l4'],
    5: ['l6', 'l11'],
    6: ['l10', 'l12'],
  };
  const list = (byMonth[m] || ['l1', 'l2']).slice();
  if (t.hasCashShortfall && !list.includes('l11')) list.unshift('l11');
  if ((t.defectPercent || 0) >= 6 && !list.includes('l12') && m !== 2) list.splice(1, 0, 'l12');
  if ((t.interestExpense || 0) > 0 && !list.includes('l6')) list.push('l6');
  // Уникальные, не более 3:
  return Array.from(new Set(list)).slice(0, 3).map(id => CONCEPT_CARDS.find(c => c.id === id)).filter(Boolean);
}

function renderStageSpecificFeedback(m, report, gameAfter) {
  try {
    const fb = getStageAfterTurnFeedback(m, report, { gameAfter });
    if (m === 1 && fb.revenueFormulaText) {
      const pvs = fb.producedVsSold || {};
      return `<section class="card stage-review-card" aria-labelledby="sr-title">
        <h2 id="sr-title" class="section-title">Этап 1: как устроена выручка и откуда берутся лампы</h2>
        <p class="small-text">${esc(fb.successExplanation || '')}</p>
        <div class="f2-rule-banner" data-f2-rule="true">${esc(REVENUE_DEFINITION_TEXT)}.</div>
        <p class="small-text">${esc(fb.revenueFormulaText)}</p>
        ${pvs.text ? `<p class="small-text">${esc(pvs.text)}</p>` : ''}
        ${fb.stockIsNotMoneyText ? `<p class="small-text muted">${esc(fb.stockIsNotMoneyText)}</p>` : ''}
      </section>`;
    }
    if (m === 2) {
      return `<section class="card stage-review-card" aria-labelledby="sr-title">
        <h2 id="sr-title" class="section-title">Этап 2: остаток на складе и непроданные лампы</h2>
        <p class="small-text">${esc(fb.stockIsCashText || '')}</p>
        ${fb.comparisonSummaryText ? `<p class="small-text">${esc(fb.comparisonSummaryText)}</p>` : ''}
        ${fb.lostSalesText ? `<p class="small-text">${esc(fb.lostSalesText)}</p>` : ''}
        ${fb.adsReminderText ? `<p class="small-text muted">${esc(fb.adsReminderText)}</p>` : ''}
      </section>`;
    }
    if (m === 3) {
      return `<section class="card stage-review-card" aria-labelledby="sr-title">
        <h2 id="sr-title" class="section-title">Этап 3: почему клиенты платят позже, чем признаётся выручка</h2>
        ${(fb.differenceBetweenProfitAndCashText || '').split('\n').map(t => t.trim()).filter(Boolean).map(t => `<p class="small-text">${esc(t)}</p>`).join('')}
        ${fb.revenueNotRewrittenText ? `<p class="small-text"><strong>${esc(fb.revenueNotRewrittenText)}</strong></p>` : ''}
        ${fb.reflectionQuestionText ? `<div class="reflection-box">${icon('question', 20)}<p class="reflection-q">${esc(fb.reflectionQuestionText)}</p></div>` : ''}
      </section>`;
    }
    if (m === 4) {
      return `<section class="card stage-review-card" aria-labelledby="sr-title">
        <h2 id="sr-title" class="section-title">Этап 4: резерв или рост — компромисс, а не оценка вас лично</h2>
        ${fb.advantageOfChoiceText ? `<p class="small-text"><strong>Что дал выбранный путь:</strong> ${esc(fb.advantageOfChoiceText)}</p>` : ''}
        ${fb.missedOpportunityText ? `<p class="small-text"><strong>Что осталось неиспользованным:</strong> ${esc(fb.missedOpportunityText)}</p>` : ''}
        ${fb.reserveProtectionLimitsText ? `<p class="small-text muted">${esc(fb.reserveProtectionLimitsText)}</p>` : ''}
      </section>`;
    }
    if (m === 5) {
      return `<section class="card stage-review-card" aria-labelledby="sr-title">
        <h2 id="sr-title" class="section-title">Этап 5: кредит и планы — деньги сейчас, обязательства потом</h2>
        <p class="small-text">${esc(fb.text || fb.loanIsNotProfitText || '')}</p>
        ${fb.principalAndInterestSeparateText && fb.principalAndInterestSeparateText !== fb.text ? `<p class="small-text">${esc(fb.principalAndInterestSeparateText)}</p>` : ''}
      </section>`;
    }
    if (m === 6) {
      return `<section class="card stage-review-card" aria-labelledby="sr-title">
        <h2 id="sr-title" class="section-title">Этап 6: шесть связей устойчивой мастерской</h2>
        ${fb.dependenceReminderText ? `<p class="small-text">${esc(fb.dependenceReminderText)}</p>` : ''}
        ${fb.eventsSummaryText ? `<p class="small-text">${esc(fb.eventsSummaryText)}</p>` : ''}
      </section>`;
    }
  } catch (_e) { /* дополнительный разбор этапа не должен ломать отчёт */ }
  return '';
}

function renderMiniQuestion(ctx, m, report) {
  const s = ctx.session || {};
  if (m === 1) {
    const q = getRevenueQuestion();
    const chosen = s.m1AnswerValue || '';
    const answered = Boolean(chosen);
    const ans = answered ? answerRevenueQuestion(chosen) : null;
    return `<section class="card mini-question-card" aria-labelledby="mq1-title" data-mini-question="m1">
      <div class="mq-head">
        <h2 id="mq1-title" class="section-title">${icon('question', 20)} Мини-вопрос на понимание (необязательно, без оценок)</h2>
        <span class="soft-pill">Не влияет на деньги</span>
      </div>
      <p class="mq-question"><strong>${esc(q.question)}</strong></p>
      <p class="muted small-text">Ответить можно один раз за просмотр — штрафов к кассе, прибыли или результату мастерской нет ни при одном варианте.</p>
      <div class="mq-options" role="group" aria-label="Варианты ответа на вопрос о выручке">
        ${q.options.map(o => {
          const isPicked = chosen === o.value;
          const cls = answered ? (isPicked ? (ans.correct ? 'is-right' : 'is-wrong-soft') : '') : '';
          return `<button type="button" class="mq-opt-btn ${cls}" data-action="answer-m1-question" data-value="${esc(o.value)}" data-focus-key="mq1-${esc(o.value)}" ${answered ? 'disabled aria-disabled="true"' : ''}>
            <span class="mq-opt-label">${esc(o.label)}</span>
            ${o.description ? `<span class="mq-opt-sub">${esc(o.description)}</span>` : ''}
          </button>`;
        }).join('')}
      </div>
      ${answered && ans ? `<div class="mq-feedback" role="status">
        <p class="mq-feedback-title">${ans.correct ? icon('check', 18) : icon('info', 18)} <strong>${esc(ans.exactTextAfterAnswer || REVENUE_DEFINITION_TEXT)}</strong></p>
        <p class="small-text">${esc(cleanMd(ans.fullExplanation || ans.explanation || ''))}</p>
      </div>` : ''}
    </section>`;
  }

  const qobj = MONTH_CHECK_QUESTIONS[m];
  if (!qobj) return '';
  const answersMap = s.monthCheckAnswers || {};
  const chosenIdx = answersMap[m];
  const answered = chosenIdx !== undefined && chosenIdx !== null;
  return `<section class="card mini-question-card" aria-labelledby="mq-title" data-mini-question="m${m}">
    <div class="mq-head">
      <h2 id="mq-title" class="section-title">${icon('question', 20)} Мини-вопрос месяца (по желанию)</h2>
      <span class="soft-pill">Без оценок и без баллов</span>
    </div>
    <p class="mq-question"><strong>${esc(qobj.question)}</strong></p>
    <div class="mq-options" role="group" aria-label="Варианты ответа">
      ${qobj.options.map((opt, idx) => {
        const isPicked = Number(chosenIdx) === idx;
        const cls = answered ? (isPicked ? (idx === qobj.correctIndex ? 'is-right' : 'is-wrong-soft') : '') : '';
        return `<button type="button" class="mq-opt-btn ${cls}" data-action="answer-month-check" data-month="${m}" data-index="${idx}" data-focus-key="mq-${m}-${idx}">
          <span class="mq-opt-label">${esc(opt)}</span>
        </button>`;
      }).join('')}
    </div>
    ${answered ? `<div class="mq-feedback" role="status">
      <p class="mq-feedback-title">${Number(chosenIdx) === qobj.correctIndex ? icon('check', 18) : icon('info', 18)} <strong>${esc(qobj.ruleText)}</strong></p>
      <p class="small-text">${esc(typeof qobj.explain === 'function' ? qobj.explain(report.totals || {}) : String(qobj.explain || ''))}</p>
    </div>` : ''}
  </section>`;
}

/** Блок мини-вопроса о стоимости займа для месяца 5 (из движка campaign.js) — вызывается отдельно от обязательного UI. */
function renderLoanCostMiniCheck(session) {
  const q = getLoanCostQuestion();
  const chosen = session.loanCostAnswer || '';
  const answered = Boolean(chosen);
  const ans = answered ? answerLoanCostQuestion(chosen) : null;
  return `<details class="loan-cost-details" data-keep-key="loan-cost-m5">
    <summary>Проверить себя: чем проценты по займу отличаются от тела долга? (необязательный вопрос)</summary>
    <div class="loan-cost-body">
      <p class="small-text"><strong>${esc(q.question)}</strong></p>
      <div class="mq-options">
        ${q.options.map(o => `<button type="button" class="mq-opt-btn" data-action="answer-loan-cost" data-value="${esc(o.value)}" data-focus-key="lcq-${esc(o.value)}">
          <span class="mq-opt-label">${esc(o.label)}</span>
        </button>`).join('')}
      </div>
      ${answered && ans ? `<div class="mq-feedback" role="status">
        <p class="small-text">${esc(cleanMd(ans.explanation || ''))}</p>
        ${ans.principalVsInterestSummary ? `<p class="small-text">${esc(cleanMd(ans.principalVsInterestSummary))}</p>` : ''}
      </div>` : ''}
    </div>
  </details>`;
}

export function renderMonthResult(ctx, model) {
  const { game, session } = ctx;
  const total = game.totalMonths || 6;
  const reports = game.monthReports || [];
  const viewM = session.viewingReportMonth ? Number(session.viewingReportMonth) : null;
  const fromJournalView = Boolean(viewM && session.reportFromJournal);
  const isArchiveView = Boolean(viewM && (fromJournalView || viewM !== game.monthIndex || (game.phase !== 'result' && game.phase !== 'recovery')));
  const m = isArchiveView ? viewM : (game.monthIndex || 1);
  const report = reports.find(r => r.input && r.input.monthIndex === m) || (!isArchiveView ? reports[reports.length - 1] : null);

  if (!report) {
    return `<div class="page-header-block">
      <h1 id="page-title" tabindex="-1">Результат месяца ${fmtNum(m, 0)}</h1>
    </div>
    <div class="card">
      <p>Отчёт по этому месяцу ещё не создан — расчёт месяца не выполнялся. Вернитесь к плану и завершите ход.</p>
      <button type="button" class="btn btn-primary" data-action="nav-overview">К обзору месяца</button>
    </div>`;
  }

  const t = report.totals || {};
  const ex = report.explanation || {};
  const ops = report.operations || {};
  const isSandbox = game.gameMode === 'sandbox';
  const inRecovery = game.phase === 'recovery' && !isArchiveView;
  const isLastMonth = m >= total;
  const groups = Array.isArray(ex.groups12_6) ? ex.groups12_6.filter(g => (g.rows && g.rows.length) || g.customNotes) : [];
  const pvf = Array.isArray(ex.planVsFact) ? ex.planVsFact : [];
  const whyLines = Array.isArray(ex.whyProfitDiffersFromCash) ? ex.whyProfitDiffersFromCash : [];
  const whatChanged = Array.isArray(ex.whatChanged) ? ex.whatChanged : [];
  const eventMsgs = Array.isArray(ex.eventMessages) ? ex.eventMessages : [];
  const titles = report.input?.activeEventTitles || (game.currentMonthEvents || []).map(e => e.title);
  const reviewItems = Array.isArray(ex.decisionsReview) ? ex.decisionsReview : [];
  const notesList = [...(ex.warnings || []), ...(ex.infoNotes || [])];

  const suggCards = pickContextCardsForMonth(m, report);
  const openedMap = session.openedLCards || {};
  const dismissedMap = session.dismissedLOffers || {};

  // Следующий шаг:
  let nextStepBlock = '';
  if (isArchiveView) {
    const backLabel = fromJournalView ? 'Вернуться в журнал решений' : `Вернуться к текущему ходу (месяц ${fmtNum(game.monthIndex || 1, 0)})`;
    nextStepBlock = `<div class="next-step-box">
      <h2 class="section-title">Вы смотрите отчёт месяца ${fmtNum(m, 0)} из журнала</h2>
      <p class="small-text">Это уже сыгранный месяц. Текущий ход вашей партии (месяц ${fmtNum(game.monthIndex || 1, 0)}) не изменился и не сброшен — цифры факта при открытии отчёта не пересчитываются.</p>
      <button type="button" class="btn btn-primary btn-lg" data-action="close-journal-report" data-focus-key="close-j-rep">${esc(backLabel)}</button>
    </div>`;
  } else if (inRecovery) {
    nextStepBlock = `<div class="next-step-box is-recovery">
      <h2 class="section-title">Ход сыгран, но денег не хватило на часть счетов</h2>
      <p class="small-text">По итогам оплаты месяца ${fmtNum(m, 0)} остались обязательства, для которых не хватило денег сверх резерва (размер недостачи на шаге оплаты: около ${fmtUE(t.cashShortfall || 0)}). Перейдите в восстановление — там 4 понятных варианта, без автокредита.</p>
      <button type="button" class="btn btn-primary btn-lg" data-action="go-recovery" data-focus-key="res-to-rec">Перейти к восстановлению ${icon('arrowRight', 20)}</button>
    </div>`;
  } else if (isSandbox && isLastMonth) {
    nextStepBlock = `<div class="next-step-box">
      <h2 class="section-title">Песочница: партия из ${fmtNum(total, 0)} месяцев сыграна</h2>
      <p class="small-text">Песочница не входит в журнал кампании и не влияет на «Испытание». Можно повторить с теми же параметрами, изменить их или вернуться в кампанию.</p>
      <div class="btn-row-wrap">
        <button type="button" class="btn btn-primary btn-lg" data-action="restart-sandbox-direct" data-focus-key="sb-restart-res">Перезапустить песочницу</button>
        <button type="button" class="btn btn-secondary btn-lg" data-action="go-sandbox-setup">Изменить настройки песочницы</button>
        <button type="button" class="btn btn-ghost btn-lg" data-action="go-start-plain">В главное меню</button>
      </div>
    </div>`;
  } else if (isSandbox) {
    nextStepBlock = `<div class="next-step-box">
      <h2 class="section-title">Следующий шаг — месяц ${fmtNum(m + 1, 0)} песочницы</h2>
      <p class="small-text">Откроется новая сводка месяца. Предыдущий месяц уже сыгран и не редактируется.</p>
      <button type="button" class="btn btn-primary btn-lg" data-action="advance-next-month" data-focus-key="next-m-btn">Следующий месяц (${fmtNum(m + 1, 0)}) ${icon('arrowRight', 20)}</button>
    </div>`;
  } else if (isLastMonth) {
    nextStepBlock = `<div class="next-step-box" data-final-next="true">
      <h2 class="section-title">Месяц 6 из 6 сыгран — кампания подходит к итогам</h2>
      <p class="small-text">Нажмите «Итоги кампании», чтобы открыть многокритериальный профиль вашей мастерской: несколько независимых показателей и причины, без одного «магического балла» и без рейтинга игроков.</p>
      <button type="button" class="btn btn-primary btn-lg" data-action="advance-next-month" data-focus-key="final-summary-btn">${icon('chart', 20)}<span>Итоги кампании</span></button>
    </div>`;
  } else {
    nextStepBlock = `<div class="next-step-box">
      <h2 class="section-title">Ход завершён — можно идти дальше</h2>
      <p class="small-text">Откроется обзор месяца ${fmtNum(m + 1, 0)} с новой карточкой новостей и остатками склада и денег. План месяца ${fmtNum(m, 0)} уже сохранён в отчётах и больше не изменится.</p>
      <button type="button" class="btn btn-primary btn-lg" data-action="advance-next-month" data-focus-key="next-m-btn">Следующий месяц (${fmtNum(m + 1, 0)}) ${icon('arrowRight', 20)}</button>
    </div>`;
  }

  return `
    ${isArchiveView ? `<div class="top-back-bar">
      <button type="button" class="btn btn-sm btn-secondary back-pill-btn" data-action="close-journal-report" data-focus-key="close-j-rep-top">${icon('arrowLeft', 16)}<span>${fromJournalView ? 'Вернуться в журнал решений' : 'Вернуться к текущему ходу'}</span></button>
      <span class="tb-crumb muted small-text">Просмотр отчёта месяца ${fmtNum(m, 0)} из журнала</span>
    </div>` : ''}
    <div class="page-header-block result-header">
      <div class="fact-banner-row">
        <span class="fact-banner">${icon('check', 18)} Факт — результат месяца ${fmtNum(m, 0)}</span>
        <span class="muted small-text">Завершённый месяц сохранён в отчётах и не редактируется</span>
      </div>
      <h1 id="page-title" tabindex="-1">Результат месяца ${fmtNum(m, 0)} из ${fmtNum(total, 0)}</h1>
      <p class="lead result-summary-lead">${esc(cleanMd(ex.summaryText || `Месяц ${m} рассчитан.`))}</p>
      ${ex.demandMainFactorLabel ? `<p class="small-text muted">Главный фактор разницы спроса с первичной оценкой: ${esc(ex.demandMainFactorLabel)}.</p>` : ''}
    </div>

    ${!isSandbox ? renderProgressRoute(game) : ''}

    <div class="result-kpi-grid">
      <div class="card rk-card">
        <span class="kpi-label">Деньги на конец месяца</span>
        <strong class="kpi-value">${money(t.cashEnd)}</strong>
        <span class="kpi-sub">Было на начало: ${fmtUE(t.cashStart)} · Изменение: <strong>${fmtSignedUE(t.cashChange)}</strong></span>
        <span class="kpi-sub">Под меткой резерва внутри суммы: ${fmtUE(t.reserveEnd || 0)} · Вне метки: ${fmtUE(t.availableOutsideReserve || 0)}</span>
      </div>
      <div class="card rk-card">
        <span class="kpi-label">Чистый результат (прибыль)</span>
        <strong class="kpi-value ${Number(t.netResult) >= 0 ? 'text-ok' : 'text-err'}">${esc(fmtSignedUE(t.netResult))}</strong>
        <span class="kpi-sub">Выручка ${fmtUE(t.revenue)} − себестоимость ${fmtUE(t.cogs)} − расходы периода и налог</span>
      </div>
      <div class="card rk-card">
        <span class="kpi-label">Продано ламп и выручка</span>
        <strong class="kpi-value">${fmtNum(t.sold, 0)} шт.</strong>
        <span class="kpi-sub">По цене ${fmtUE(t.price || 0)} = <strong>${fmtUE(t.revenue)}</strong></span>
        ${!t.sold ? `<span class="kpi-sub">В этом месяце продаж не было — причина разобрана ниже.</span>` : ''}
      </div>
      <div class="card rk-card">
        <span class="kpi-label">Остатки на складах</span>
        <strong class="kpi-value">${fmtNum(t.fgQtyEnd, 0)} ламп · ${fmtNum(t.rawKitsEnd, 0)} компл.</strong>
        <span class="kpi-sub">Готовые лампы: ${fmtUE(t.fgValueEnd)} · Сырьё: ${fmtUE(t.rawInventoryValueEnd)} (это товар и материалы, не касса)</span>
      </div>
    </div>

    ${nextStepBlock}

    <div class="result-layout">
      <div class="result-main-col">
        <section class="card pvfc-card" aria-labelledby="pvf-title">
          <div class="card-head-row">
            <h2 id="pvf-title" class="section-title">План и факт — почему реальность отличилась от прогноза</h2>
            <span class="soft-pill">План / Факт / Причина</span>
          </div>
          <div class="table-scroll-wrap">
            <table class="simple-table plan-vs-fact-table">
              <caption class="visually-hidden-caption">Сравнение плана и факта месяца ${fmtNum(m, 0)}</caption>
              <thead><tr><th scope="col">Показатель</th><th scope="col">План</th><th scope="col">Факт</th><th scope="col">Причина расхождения</th></tr></thead>
              <tbody>
                ${pvf.map(row => `<tr>
                  <th scope="row" data-label="Показатель">${esc(row.item)}</th>
                  <td class="num" data-label="План">${esc(fmtCellValue(row.plan))}</td>
                  <td class="num" data-label="Факт"><strong>${esc(fmtCellValue(row.actual))}</strong></td>
                  <td data-label="Причина расхождения">${esc(cleanMd(row.reason || ''))}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </section>

        ${whyLines.length ? `<section class="card why-cash-card" aria-labelledby="why-title">
          <h2 id="why-title" class="section-title">${icon('wallet', 20)} Почему прибыль и деньги — не одно и то же в этом месяце</h2>
          <ul class="why-list">${whyLines.map(s => `<li>${esc(cleanMd(s))}</li>`).join('')}</ul>
        </section>` : ''}

        <section class="result-groups-wrap" aria-labelledby="calc-groups-title">
          <div class="rg-header">
            <h2 id="calc-groups-title" class="section-title-lg">Калькуляция месяца по группам (с формулами)</h2>
            <p class="muted small-text">Раскройте нужную группу, чтобы увидеть каждую строку и правило, по которому она посчитана. ${esc(ex.roundingNote || '')}</p>
          </div>
          ${groups.map((g, idx) => `<details class="card calc-group-details" data-keep-key="calc-grp-${esc(g.id)}" ${idx === 0 || idx === 1 ? 'open' : ''}>
            <summary class="calc-group-summary"><span class="cgs-title">${esc(g.title)}</span><span class="muted small-text">${(g.rows || []).length} строк · с формулами</span></summary>
            <div class="calc-group-body">
              ${(g.rows || []).length ? `<div class="table-scroll-wrap">
                <table class="simple-table calc-rows-table">
                  <thead><tr><th scope="col">Строка</th><th scope="col">Значение</th><th scope="col">Правило и формула</th></tr></thead>
                  <tbody>${g.rows.map(r => `<tr><th scope="row">${esc(r.label)}</th><td class="num calc-val-cell">${esc(r.value)}</td><td class="calc-rule-cell">${esc(cleanMd(r.rule || ''))}</td></tr>`).join('')}</tbody>
                </table>
              </div>` : ''}
              ${g.id === 'review' ? `<div class="review-notes-stack">
                ${(reviewItems.length ? reviewItems.map(d => `<div class="rev-note-card"><strong>${esc(d.area || 'Разбор решения')}</strong><p class="small-text">${esc(cleanMd(d.note || ''))}</p></div>`) : (whatChanged.map(w => `<p class="small-text">${esc(cleanMd(w))}</p>`).join('')))}
                ${ex.reflectionQuestion ? `<div class="reflection-box">${icon('question', 20)}<p class="reflection-q">${esc(ex.reflectionQuestion)}</p></div>` : ''}
              </div>` : ''}
            </div>
          </details>`).join('')}
        </section>

        <section class="card events-after-card" aria-labelledby="ev-after-title">
          <h2 id="ev-after-title" class="section-title">Какие события действовали и что они сделали</h2>
          ${titles.length ? `<div class="ev-pill-row">${titles.map(t => `<span class="ev-pill">${esc(t)}</span>`).join('')}</div>` : '<p class="muted small-text">Месяц прошёл без дополнительных карточек событий.</p>'}
          ${eventMsgs.length ? `<ul class="plain-list">${eventMsgs.map(s => `<li class="small-text">${esc(cleanMd(s))}</li>`).join('')}</ul>` : ''}
          ${(ex.demandFactSummary || []).length ? `<div class="demand-fact-box"><h3 class="sub-heading">О спросе этого месяца</h3><ul class="plain-list">${ex.demandFactSummary.map(s => `<li class="small-text">${esc(cleanMd(s))}</li>`).join('')}</ul></div>` : ''}
          ${(ops.payments || []).length ? `<details class="inline-sub-details" data-keep-key="rep-payments-${m}"><summary>Реально списанные деньги по очереди счетов (${ops.payments.length} плат.)</summary>
            <ul class="compact-list">${ops.payments.map(p => `<li><span>${esc(p.label || 'Платёж')}</span><strong class="num">${esc(fmtUE(p.amount))}</strong></li>`).join('')}</ul>
          </details>` : '<p class="small-text muted">В этом месяце списаний со счёта по очереди платежей не потребовалось.</p>'}
        </section>

        ${renderStageSpecificFeedback(m, report, game)}

        ${m === 5 ? renderLoanCostMiniCheck(session) : ''}

        ${notesList.length ? `<section class="card warnings-after-card" aria-labelledby="warn-after-title">
          <h2 id="warn-after-title" class="section-title">Наблюдения к результату (без оценки личности)</h2>
          ${notesList.slice(0, 5).map(n => typeof n === 'string' ? `<p class="small-text">• ${esc(cleanMd(n))}</p>` : `<div class="rev-note-card"><strong>${esc(n.title || 'Наблюдение')}</strong><p class="small-text">${esc(cleanMd([n.fact, n.consequence].filter(Boolean).join(' ')))}</p></div>`).join('')}
        </section>` : ''}

        ${renderMiniQuestion(ctx, m, report)}
      </div>

      <aside class="result-side-col">
        <div class="card l13-side-card" aria-labelledby="l13-title">
          <h2 id="l13-title" class="section-title">Понятия к вашей ситуации</h2>
          <p class="small-text muted">По правилу L.13 здесь не выдаётся обязательная лекция из всех карточек: ниже предложены 2–3 понятия именно по ситуации вашего месяца. Можно открыть любую, закрыть — основная игра продолжается. Все 12 карточек всегда есть в справочнике, а число открытых карточек ни на что не влияет.</p>

          <div class="l-offers-list">
            ${suggCards.map(c => {
              const isOpen = Boolean(openedMap[`${m}:${c.id}`]);
              const isDismissed = Boolean(dismissedMap[`${m}:${c.id}`]) && !isOpen;
              if (isDismissed) {
                return `<div class="l-offer-collapsed">
                  <button type="button" class="btn btn-xs btn-ghost" data-action="restore-l-offer" data-card-id="${esc(c.id)}">Вернуть предложение «${esc(c.title)}»</button>
                </div>`;
              }
              if (isOpen) {
                return `<article class="l-inline-card is-open" data-open-l-card="${esc(c.id)}">
                  <div class="l-inline-head">
                    <span class="l-code-pill">${esc(c.code || 'L')}</span>
                    <h3 class="l-inline-title">${esc(c.title)}</h3>
                    <button type="button" class="btn btn-xs btn-ghost" data-action="close-l-card" data-card-id="${esc(c.id)}" aria-label="Закрыть карточку «${esc(c.title)}» — игра продолжается">${icon('close', 16)}</button>
                  </div>
                  <p class="small-text"><strong>Коротко:</strong> ${esc(c.short)}</p>
                  <p class="small-text"><strong>Пример:</strong> ${esc(c.example)}</p>
                  ${c.caveat ? `<p class="small-text muted"><strong>Оговорка:</strong> ${esc(c.caveat)}</p>` : ''}
                  <p class="small-text"><strong>Частое заблуждение:</strong> ${esc(c.misconception)}</p>
                  <p class="small-text"><strong>Вопрос себе:</strong> ${esc(c.question)}</p>
                  <button type="button" class="btn btn-sm btn-text-dark" data-action="dismiss-l-offer" data-card-id="${esc(c.id)}">Закрыть подсказку полностью (не мешает играть)</button>
                </article>`;
              }
              return `<div class="l-offer-card" data-l-offer="${esc(c.id)}">
                <span class="l-code-pill">${esc(c.code || 'L')}</span>
                <h3 class="l-offer-title">${esc(c.title)}</h3>
                <p class="small-text">${esc(c.short)}</p>
                <div class="l-offer-btns">
                  <button type="button" class="btn btn-sm btn-secondary" data-action="open-l-card" data-card-id="${esc(c.id)}" data-focus-key="open-l-${esc(c.id)}">Открыть карточку</button>
                  <button type="button" class="btn btn-xs btn-ghost" data-action="dismiss-l-offer" data-card-id="${esc(c.id)}">Не сейчас</button>
                </div>
              </div>`;
            }).join('')}
          </div>
          <button type="button" class="btn btn-sm btn-ghost btn-block top-gap" data-action="open-concept-cards-in-glossary" data-focus-key="all-l-gloss">Все 12 карточек понятий — в справочнике</button>
        </div>

        <div class="card side-terms-card">
          <h3 class="sub-heading">Термины этого отчёта</h3>
          <p class="muted small-text">Нажмите на термин, чтобы открыть его определение в справочнике (можно вернуться сюда без потери места).</p>
          <div class="terms-chip-cloud">
            ${(ex.termsExplained || []).slice(0, 14).map(term => `<button type="button" class="term-chip" data-action="open-term" data-term="${esc(term)}">${esc(term)}</button>`).join('')}
          </div>
          ${ex.stockNote ? '' : ''}
          <div class="next-month-hint">
            ${isArchiveView ? `<button type="button" class="btn btn-secondary btn-block" data-action="close-journal-report">Вернуться к текущему месяцу</button>` : inRecovery ? `<button type="button" class="btn btn-secondary btn-block" data-action="go-recovery">Перейти к восстановлению</button>` : `<button type="button" class="btn btn-secondary btn-block" data-action="${isSandbox && isLastMonth ? 'restart-sandbox-direct' : 'advance-next-month'}">${isSandbox ? 'В песочницу дальше' : (isLastMonth ? 'Итоги кампании' : `К месяцу ${fmtNum(m + 1, 0)}`)}</button>`}
          </div>
        </div>
      </aside>
    </div>
  `;
}

export function renderRecoveryScreen(ctx) {
  const { game, session } = ctx;
  const cfg = game.scenarioConfig;
  const m = game.monthIndex || 1;
  const rctx = computeRecoveryContext(game, cfg);
  const options = listRecoveryOptions(game, cfg);
  const inputs = session.recoveryInputs || {};
  const log = session.recoveryLog || [];
  const allOpenPayables = game.payables || [];
  const allPayablesSum = sumPayables(allOpenPayables);
  const principalDebt = sumPrincipalDebt(game.debtAccounts || []);

  return `
    <div class="page-header-block">
      <div class="fact-banner-row">
        <span class="recovery-badge">${icon('shield', 18)} Восстановление после месяца ${fmtNum(m, 0)}</span>
        <span class="muted small-text">Штатный этап модели для работы с кассовым разрывом — без ярлыков и без спешки</span>
      </div>
      <h1 id="page-title" tabindex="-1">Восстановление: нехватка денег на счета месяца ${fmtNum(m, 0)}</h1>
      <p class="lead">Месяц уже рассчитан один раз (прибыль и склад пересчитаны, история не переписывается). Сейчас решается один вопрос: чем закрыть счета, на которые не хватило свободных денег.</p>
    </div>

    <section class="card rec-summary-card" aria-labelledby="rec-def-title">
      <h2 id="rec-def-title" class="section-title">Сколько нужно закрыть и к какому сроку</h2>
      <div class="rec-kpi-grid">
        <div class="rec-kpi">
          <span class="kpi-label">Счета со сроком «сейчас»</span>
          <strong class="kpi-value">${money(rctx.dueNowTotal)}</strong>
          <span class="kpi-sub">Крайний срок по модели — месяц ${fmtNum(m, 0)}</span>
        </div>
        <div class="rec-kpi">
          <span class="kpi-label">Деньги на счету сейчас</span>
          <strong class="kpi-value">${money(rctx.cashBalance)}</strong>
          <span class="kpi-sub">Внутри них под меткой резерва: ${fmtUE(rctx.reserveBalance)}</span>
        </div>
        <div class="rec-kpi">
          <span class="kpi-label">Доступно без снятия метки резерва</span>
          <strong class="kpi-value">${money(rctx.cashAboveReserve ?? rctx.availableForPlanning)}</strong>
          <span class="kpi-sub">Деньги минус текущий резерв на счету</span>
        </div>
        <div class="rec-kpi is-deficit">
          <span class="kpi-label">Не хватает денег сверх резерва</span>
          <strong class="kpi-value">${money(rctx.shortageAfterCashAboveReserve !== undefined ? rctx.shortageAfterCashAboveReserve : rctx.dueNowTotal)}</strong>
          <span class="kpi-sub">Столько ещё не закрыто свободными от метки резерва деньгами</span>
        </div>
      </div>

      <div class="two-col-detail top-gap">
        <div>
          <h3 class="sub-heading">Какие именно обязательства ждут оплаты сейчас</h3>
          ${rctx.openDueItems && rctx.openDueItems.length
            ? `<ul class="compact-list">${rctx.openDueItems.map(it => `<li><span>${esc(it.label)}</span><strong class="num">${esc(fmtUE(it.amount))}</strong></li>`).join('')}</ul>`
            : `<p class="small-text muted">По расчёту контекста наступивших неоплаченных счетов уже не осталось — можно завершить восстановление кнопкой ниже.</p>`}
        </div>
        <div>
          <h3 class="sub-heading">Что происходит с обязательствами</h3>
          <ul class="plain-list small-text">
            <li><strong>Никакого автокредита нет:</strong> модель никогда сама не выдаёт скрытый заём и не приписывает деньги от владельца.</li>
            <li><strong>Долги не исчезают и не прощаются:</strong> при переносе счёт остаётся в долгах со сроком на следующий месяц, а плата за перенос — отдельным будущим счётом.</li>
            <li><strong>Прибыль не списывается второй раз:</strong> когда вы потом оплачиваете ранее выставленный счёт поставщика или тело займа, это движение денег, а не новый расход в прибыли.</li>
            <li><strong>Общий остаток всех открытых счетов к оплате (включая будущие сроки):</strong> ${money(allPayablesSum)}; остаток основного долга по займам: ${principalDebt > 0.001 ? money(principalDebt) : '0 УЕ (Займов нет)'}</li>
          </ul>
          <p class="small-text muted">Готовых ламп на складе сейчас: ${fmtNum(rctx.fgQty, 0)} шт. (учётная стоимость ${fmtUE(rctx.fgValue)}). Для срочной продажи цена — ${fmtNum(rctx.urgentUnitPrice, 2)} УЕ/шт. (85 % базовой цены ${fmtNum(rctx.basePrice, 2)} УЕ). Ожидаемые от клиентов поступления в следующем месяце — около ${fmtUE(rctx.nextMonthArExpected || 0)}.</p>
        </div>
      </div>
    </section>

    ${log.length ? `<section class="card rec-log-card" aria-labelledby="rec-log-title">
      <h2 id="rec-log-title" class="section-title">Что уже сделано в этом восстановлении (${log.length})</h2>
      <ol class="rec-log-list" aria-live="polite">
        ${log.map(item => `<li class="small-text">${esc(cleanMd(item))}</li>`).join('')}
      </ol>
    </section>` : ''}

    <section aria-labelledby="rec-opts-title">
      <h2 id="rec-opts-title" class="section-title-lg">Четыре ограниченных варианта (можно применять по очереди несколько шагов)</h2>
      <p class="muted small-text">Каждый вариант явно называет цену и показывает последствие до нажатия кнопки. Можно применить один или несколько подходящих шагов и затем завершить восстановление.</p>

      <div class="rec-options-grid">
        ${options.map(o => renderRecoveryOptionCard(o, inputs, game, cfg)).join('')}
      </div>
    </section>

    <section class="card rec-finish-card" aria-labelledby="rec-fin-title">
      <div>
        <h2 id="rec-fin-title" class="section-title">Когда вы закончите шаги восстановления</h2>
        <p class="small-text">Кнопка справа закрывает восстановление и переводит на полный отчёт месяца ${fmtNum(m, 0)} в фазе «результат». Если на счетах с текущим сроком что-то всё ещё останется неоплаченным, эти счета останутся в очереди долгов и при переходе к следующему месяцу доверие клиентов (репутация) может снизиться на 2 балла.</p>
      </div>
      <button type="button" class="btn btn-primary btn-lg" data-action="finish-recovery" data-focus-key="finish-rec-btn">
        ${icon('check', 20)}<span>Завершить восстановление и к отчёту</span>
      </button>
    </section>
  `;
}

function renderRecoveryOptionCard(o, inputs, game, cfg) {
  const id = o.id;
  const spec = o.inputSpec;
  const rawInp = inputs[id];

  let params = {};
  let defaultVal = '';
  if (spec) {
    const f = spec.field;
    const suggested = o.preview ? (f === 'amount' ? o.preview.suggestedAmount : o.preview.suggestedQty) : 0;
    defaultVal = suggested !== undefined && Number.isFinite(Number(suggested)) ? Number(suggested) : 0;
    const valToUse = rawInp !== undefined ? rawInp : String(defaultVal);
    const parsed = parseNumberInput(valToUse);
    if (parsed.status !== 'valid') {
      return `<article class="card rec-option-card" data-rec-card="${esc(id)}">
        <div class="rec-opt-head"><span class="rec-opt-num">Вариант ${fmtNum(o.number, 0)}</span><h3 class="rec-opt-title">${esc(o.title)}</h3></div>
        <p class="small-text">${esc(o.subtitle)}</p>
        ${renderRecInputHtml(id, spec, String(rawInp === undefined ? defaultVal : rawInp))}
        <div class="rec-preview-box" id="rec-preview-${esc(id)}"><p class="small-text text-err"><strong>Ожидаем ввод:</strong> ${esc(parsed.message || 'Введите число')}</p><p class="small-text muted">${esc(o.costText || '')}</p></div>
        <div class="rec-apply-row"><button type="button" class="btn btn-primary btn-md" data-action="apply-recovery" data-option-id="${esc(id)}" disabled aria-disabled="true">${icon('check', 17)}<span>Применить этот вариант</span></button></div>
      </article>`;
    }
    params = { [f]: parsed.value };
  }

  let pv = null;
  try {
    pv = previewRecoveryOption(game, id, params, cfg);
  } catch (_e) {
    pv = null;
  }
  const pvOk = pv ? Boolean(pv.ok) : false;
  const canShowBtn = Boolean(o.available) && pvOk;
  const pvText = pv && pv.summaryText ? pv.summaryText : o.summaryText || '';
  const pvCost = pv && pv.costText ? pv.costText : o.costText || '';
  const pvReason = pv && pv.reason ? pv.reason : (!pvOk && rawInp !== undefined ? 'Эта сумма не подходит для варианта — смотрите подсказку выше.' : '');

  return `<article class="card rec-option-card" data-rec-card="${esc(id)}">
    <div class="rec-opt-head">
      <span class="rec-opt-num">Вариант ${fmtNum(o.number, 0)}</span>
      <h3 class="rec-opt-title">${esc(o.title)}</h3>
    </div>
    <p class="small-text">${esc(o.subtitle)}</p>

    ${spec ? renderRecInputHtml(id, spec, String(rawInp !== undefined ? rawInp : defaultVal)) : ''}

    <div class="rec-preview-box" id="rec-preview-${esc(id)}">
      ${pvText ? `<p class="small-text"><strong>Что будет:</strong> ${esc(cleanMd(pvText))}</p>` : ''}
      ${pvReason ? `<p class="small-text text-err"><strong>Причина недоступности:</strong> ${esc(cleanMd(pvReason))}</p>` : ''}
      ${pvCost ? `<p class="small-text muted"><strong>Цена варианта:</strong> ${esc(cleanMd(pvCost))}</p>` : ''}
    </div>

    <div class="rec-apply-row">
      ${!o.available && o.disabledReason ? `<p class="small-text muted">${esc(o.disabledReason)}</p>` : ''}
      <button type="button" class="btn btn-primary btn-md" data-action="apply-recovery" data-option-id="${esc(id)}" data-focus-key="apply-${esc(id)}" ${canShowBtn ? '' : 'disabled aria-disabled="true"'}>
        ${icon('check', 17)}<span>Применить этот вариант</span>
      </button>
      ${id === 'use-reserve' ? `<p class="muted small-text">По правилу модели само снятие защитной метки с резерва <strong>не увеличивает деньги на счету</strong>: эти деньги уже лежат на счету, просто становятся доступными для оплаты счетов. Реальное уменьшение денег происходит, когда эти счета оплачиваются.</p>` : ''}
    </div>
  </article>`;
}

function renderRecInputHtml(id, spec, shownVal) {
  return `<div class="form-field rec-input-field" data-rec-wrap="${esc(id)}">
    <label class="field-label" for="rec-input-${esc(id)}">${esc(spec.label)}</label>
    <p class="field-unit">${esc(spec.unit)} — значение не сбрасывается, если вы стёрли поле для ввода нового числа.</p>
    <div class="num-input-row">
      <input type="text" inputmode="decimal" class="input input-num" id="rec-input-${esc(id)}" value="${esc(shownVal)}" data-rec-input="${esc(id)}" data-rec-field="${esc(spec.field)}" autocomplete="off" spellcheck="false" aria-describedby="rec-preview-${esc(id)}">
      ${id === 'use-reserve' ? `<button type="button" class="btn btn-sm btn-secondary" data-action="set-rec-max" data-option-id="${esc(id)}" data-max-type="reserve">Весь резерв</button>` : `<button type="button" class="btn btn-sm btn-secondary" data-action="set-rec-max" data-option-id="${esc(id)}" data-max-type="stock">Весь остаток</button>`}
    </div>
  </div>`;
}
