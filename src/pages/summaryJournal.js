// @ts-check
/**
 * Экраны 9 и 10: campaign-summary (многокритериальные итоги кампании) и journal (реальные решения, события, итоги и 4 графика с таблицами).
 */

import { esc, cleanMd, money, fmtUE, fmtNum, fmtSignedUE, fmtPct } from '../components/format.js';
import { icon, brandMark } from '../components/icons.js';
import { workshopSceneSVG } from '../components/workshopScene.js';
import { lineChartCard } from '../components/charts.js';
import {
  computeCampaignOutcome, buildCampaignResultProfile, buildChallengeEvaluation,
} from '../scenarios/campaign.js';
import { sumPayables, sumPrincipalDebt, sumReceivables } from '../domain/finance.js';
import { CONCEPT_CARDS, GLOSSARY_TERMS } from '../content/glossary.js';
import { renderSimpleTopbar, renderAppFooter } from './sharedChrome.js';

export function renderCampaignSummary(ctx, model) {
  const { game } = ctx;
  const cfg = game.scenarioConfig;
  const isChallenge = game.gameMode === 'challenge';
  const isSandbox = game.gameMode === 'sandbox';
  const summary = game.campaignSummary || {};
  const t = summary.totals || {};
  let outcome = null;
  let profile = null;
  let chalEval = null;
  try {
    outcome = computeCampaignOutcome(game, cfg);
    profile = outcome.resultProfile || buildCampaignResultProfile(game, cfg, summary);
  } catch (_e) {
    outcome = null;
    profile = null;
  }
  if (isChallenge) {
    try {
      chalEval = buildChallengeEvaluation(game, { cfg });
    } catch (_e) {
      chalEval = null;
    }
  }

  const liquidityPanel = (outcome && outcome.liquidityPanel) || summary.liquidityPanel || [];
  const strengths = (outcome && outcome.strengthsFromModel) || summary.strengths || [];
  const risks = (outcome && outcome.risksFromModel) || summary.risks || [];
  const reasons = (outcome && outcome.reasons) || [];
  const conceptsToRevisit = (outcome && outcome.conceptsToRevisit) || summary.concepts || [];
  const mdPanel = (profile && profile.multidimensionalPanel) || null;
  const posDiff = outcome && typeof outcome.positionCheckDiff === 'number' ? outcome.positionCheckDiff : (t.positionCheckDiff || 0);
  const netPosEnd = (outcome && outcome.metricsFacts && outcome.metricsFacts.positionNow) || (typeof t.positionNow === 'number' ? t.positionNow : (t.positionNow && t.positionNow.netPosition) || 0);
  const initialCap = (t.initialCapital ?? game.initialCapitalSnapshot ?? 2800);

  const strengthTexts = strengths.map(s => typeof s === 'string' ? s : (s.text || '')).filter(Boolean);
  const riskTexts = risks.map(s => typeof s === 'string' ? s : (s.text || '')).filter(Boolean);
  const personalConclusion = (outcome && outcome.personalConclusionFromModel) || summary.personalConclusion || '';

  return `
    <div class="page-header-block summary-header-block">
      <p class="eyebrow-soft">${esc(isSandbox ? 'Песочница · завершённый эксперимент' : (isChallenge ? 'Испытание на устойчивость · 6 месяцев позади' : `Кампания завершена · ${fmtNum(game.totalMonths || 6, 0)} месяцев позади`))}</p>
      <h1 id="page-title" tabindex="-1">Итоги кампании: ${esc(isSandbox ? 'ваш эксперимент в песочнице' : (outcome ? outcome.title : 'итог шести месяцев'))}</h1>
      <p class="lead">${esc(cleanMd(outcome ? outcome.introText : `Месяцы сыграны честно по правилам модели. Ниже — несколько независимых показателей и причины вашего профиля.`))}</p>
    </div>

    <section class="card outcome-hero-card" aria-labelledby="out-title">
      <div class="outcome-hero-grid">
        <div>
          <span class="soft-pill">Учебный профиль мастерской · подпись: «Игрок»</span>
          <h2 id="out-title" class="outcome-main-title">${esc(outcome ? outcome.title : 'Итог кампании')}</h2>
          ${profile && profile.name && profile.name !== (outcome && outcome.title) ? `<p class="outcome-subprofile">Профиль результатов: <strong>«${esc(profile.name)}»</strong></p>` : ''}
          ${reasons.length
            ? `<ul class="out-reasons-list">${reasons.slice(0, 5).map(r => `<li>${esc(cleanMd(r))}</li>`).join('')}</ul>`
            : `<p class="small-text">${esc(summary.personalConclusion || 'Посмотрите показатели ниже и сравните их между собой — прибыль, деньги, склад и долги живут по разным законам сроков.')}</p>`}
        </div>
        <div class="outcome-art-box">
          ${workshopSceneSVG(game, { decorative: true, compact: true })}
          <p class="figure-caption">${esc(game.trainingLevel > 0 ? 'В финале — улучшенная мастерская: работники прошли обучение' : 'Финальное состояние мастерской после 6 месяцев')}</p>
        </div>
      </div>
      <p class="success-criterion-note">${icon('info', 16)} Это не экзамен на «победу» и не магический балл. Успешное прохождение не обязывает мастерскую давать максимальную прибыль в каждом месяце: учебная цель — понять компромисс решений и удерживать ближайшие обязательства.</p>
    </section>

    <section class="card summary-numbers-card" aria-labelledby="sum-num-title">
      <h2 id="sum-num-title" class="section-title-lg">Главные цифры за весь период (${esc(summary.periodRangeText || 'шесть месяцев')})</h2>
      <div class="summary-kpi-grid">
        <div class="sum-kpi"><span>Выручка суммарно</span><strong>${money(t.revenue || 0)}</strong></div>
        <div class="sum-kpi"><span>Чистый результат месяцев</span><strong class="${(t.netResult || 0) >= 0 ? 'text-ok' : 'text-err'}">${esc(fmtSignedUE(t.netResult || 0))}</strong></div>
        <div class="sum-kpi"><span>Деньги на конец периода</span><strong>${money(t.cashEnd ?? game.cashBalance)}</strong><small>из них метка резерва ${fmtUE(t.reserveEnd || 0)}</small></div>
        <div class="sum-kpi"><span>Учётное финансовое положение</span><strong>${money(netPosEnd)}</strong><small>стартовый капитал — ${fmtUE(initialCap)}</small></div>
        <div class="sum-kpi"><span>Продано ламп всего</span><strong>${fmtNum(t.sold || 0, 0)} шт.</strong><small>начато ${fmtNum(t.started || 0, 0)} шт.</small></div>
        <div class="sum-kpi"><span>Средняя доля брака</span><strong>${fmtPct(t.avgDefectPercent || 0, 1)}</strong><small>брак всего ${fmtNum(t.defects || 0, 0)} шт.</small></div>
      </div>
      ${posDiff !== null && Math.abs(posDiff) < 0.05 ? `<p class="small-text text-ok">Сверка движка: изменение учтённой финансовой позиции совпало с суммой чистых результатов месяцев и шагов восстановления запасов (расхождение — ${fmtNum(posDiff, 2)} УЕ). Это значит, что в наших отчётах деньги, запасы и прибыль сходятся между собой.</p>` : ''}
    </section>

    ${mdPanel ? `<section class="card md-panel-card" aria-labelledby="md-title">
      <h2 id="md-title" class="section-title-lg">Пять независимых линз взгляда на результат</h2>
      <div class="md-lenses-grid">
        <div class="md-lens"><h3>Прибыль и положение</h3><p class="small-text">${esc(mdPanel.profitAndPosition || '')}</p></div>
        <div class="md-lens"><h3>Ликвидность (деньги вовремя)</h3><p class="small-text">${esc(mdPanel.liquidity || '')}</p></div>
        <div class="md-lens"><h3>Качество</h3><p class="small-text">${esc(mdPanel.quality || '')}</p></div>
        <div class="md-lens"><h3>Обязательства</h3><p class="small-text">${esc(mdPanel.obligations || '')}</p></div>
        <div class="md-lens"><h3>Концентрация поставщика и клиентов</h3><p class="small-text">${esc(mdPanel.concentration || '')}</p></div>
      </div>
    </section>` : ''}

    ${chalEval ? `<section class="card challenge-eval-card" aria-labelledby="ch-eval-title">
      <h2 id="ch-eval-title" class="section-title-lg">${esc(chalEval.title || 'Испытание: четыре измерения устойчивости')}</h2>
      <p class="muted small-text">${esc(chalEval.gentleGuidanceText || '')}</p>
      <div class="chal-dims-grid">
        ${['liquidity', 'obligations', 'quality', 'explanation'].map(k => {
          const d = chalEval[k];
          if (!d) return '';
          const labelMap = { liquidity: 'Ликвидность', obligations: 'Выполнение обязательств', quality: 'Качество', explanation: 'Понимание причин и следствий' };
          return `<article class="chal-dim-card">
            <h3 class="chal-dim-title">${esc(d.label || labelMap[k])}</h3>
            <p class="small-text">${esc(cleanMd(d.text || ''))}</p>
            ${d.basisText ? `<p class="small-text muted">${esc(d.basisText)}</p>` : ''}
          </article>`;
        }).join('')}
      </div>
      <p class="small-text">Подпись участника: «${esc(chalEval.authorLabel || chalEval.signature || 'Игрок')}». Сравнения с другими людьми или рейтинга между игроками нет — сравниваем только ваши решения и вашу мастерскую по месяцам.</p>
    </section>` : ''}

    <div class="summary-two-col">
      <section class="card" aria-labelledby="s-str-title">
        <h2 id="s-str-title" class="section-title text-ok">${icon('check', 20)} Что в вашей мастерской работало хорошо</h2>
        ${strengthTexts.length ? `<ul class="plain-list">${strengthTexts.slice(0, 5).map(s => `<li class="small-text">${esc(cleanMd(s))}</li>`).join('')}</ul>` : '<p class="small-text muted">Посмотрите свои сильные месяцы в таблице ниже — каждый решение оставило свой след в запасе и кассе.</p>'}
      </section>
      <section class="card" aria-labelledby="s-risk-title">
        <h2 id="s-risk-title" class="section-title text-warn">${icon('alert', 20)} Что создавало риск и чему учит этот опыт</h2>
        ${riskTexts.length ? `<ul class="plain-list">${riskTexts.slice(0, 5).map(s => `<li class="small-text">${esc(cleanMd(s))}</li>`).join('')}</ul>` : '<p class="small-text muted">Серьёзных уязвимых мест за этот период движок не выделил — тем не менее будущий факт реального бизнеса зависит и от вещей вне модели.</p>'}
      </section>
    </div>

    ${liquidityPanel.length ? `<section class="card liquidity-panel-card" aria-labelledby="lp-title">
      <h2 id="lp-title" class="section-title">Панель ликвидности за кампанию</h2>
      <div class="table-scroll-wrap">
        <table class="simple-table">
          <thead><tr><th scope="col">Показатель</th><th scope="col">Значение</th><th scope="col">Что это означает</th></tr></thead>
          <tbody>${liquidityPanel.map(r => `<tr><th scope="row">${esc(r.label)}</th><td class="num"><strong>${esc(r.value)}</strong></td><td class="small-text">${esc(r.explanation || '')}</td></tr>`).join('')}</tbody>
        </table>
      </div>
    </section>` : ''}

    ${(summary.byMonth || []).length ? `<section class="card by-month-card" aria-labelledby="bm-title">
      <h2 id="bm-title" class="section-title">По месяцам: как менялась мастерская</h2>
      <div class="table-scroll-wrap">
        <table class="simple-table">
          <thead><tr><th scope="col">Месяц</th><th scope="col">Продано (шт.)</th><th scope="col">Выручка</th><th scope="col">Чистый результат</th><th scope="col">Деньги на конец</th><th scope="col">Основной долг</th></tr></thead>
          <tbody>${summary.byMonth.map(b => `<tr>
            <th scope="row">Месяц ${fmtNum(b.monthIndex, 0)}</th>
            <td class="num">${fmtNum(b.sold || 0, 0)}</td>
            <td class="num">${fmtUE(b.revenue || 0)}</td>
            <td class="num">${esc(fmtSignedUE(b.netResult || 0))}</td>
            <td class="num">${fmtUE(b.cashEnd || 0)}</td>
            <td class="num">${b.principalDebt ? fmtUE(b.principalDebt) : 'Займов нет'}</td>
          </tr>`).join('')}</tbody>
        </table>
      </div>
    </section>` : ''}

    ${personalConclusion ? `<section class="card personal-conclusion-card" aria-labelledby="pc-title">
      <h2 id="pc-title" class="section-title">Персональный вывод по цифрам именно вашей партии</h2>
      <p class="small-text">${esc(cleanMd(personalConclusion))}</p>
      ${profile && profile.personalReviewOfGameDecisions ? (Array.isArray(profile.personalReviewOfGameDecisions) ? profile.personalReviewOfGameDecisions.slice(0, 4).map(n => `<p class="small-text muted">• ${esc(cleanMd(typeof n === 'string' ? n : (n.text || n.note || '')))}</p>`).join('') : '') : ''}
    </section>` : ''}

    <section class="card concepts-revisit-card" aria-labelledby="cr-title">
      <h2 id="cr-title" class="section-title">Что можно повторить о понятиях этой партии</h2>
      <p class="muted small-text">Это не домашняя работа и не оценка — просто подсказки тем, которые звучали в ваших отчётах чаще всего. Нажмите на строку термина, чтобы прочитать определение прямо здесь, без перехода и без изменения итогов.</p>
      <div class="terms-details-list">
        ${(conceptsToRevisit || []).slice(0, 6).map(c => {
          const termStr = typeof c === 'string' ? c : (c.term || String(c));
          const found = GLOSSARY_TERMS.find(t => t.term.toLowerCase() === termStr.toLowerCase())
            || GLOSSARY_TERMS.find(t => termStr.toLowerCase().includes(t.term.toLowerCase().slice(0, 6)));
          return `<details class="term-inline-details"><summary>${esc(found ? found.term : termStr)}</summary><p class="small-text">${esc(found ? found.definition : 'Определение этого понятия можно прочитать в полном справочнике раздела C.')}</p>${found && found.example ? `<p class="small-text muted">Пример: ${esc(found.example)}</p>` : ''}</details>`;
        }).join('')}
      </div>
      <p class="small-text muted">В справочнике также собраны все 22 термина приложения C, 12 карточек понятий L.1–L.12, 8 числовых примеров из расчётного движка и таблица упрощений модели.</p>
    </section>

    <section class="card summary-actions-card" aria-labelledby="sa-title">
      <h2 id="sa-title" class="section-title">Что делать дальше?</h2>
      <div class="summary-four-grid">
        <button type="button" class="btn summary-four-buttons btn-primary btn-lg" data-action="summary-replay" data-focus-key="sum-replay">Переиграть</button>
        <button type="button" class="btn summary-four-buttons btn-secondary btn-lg" data-action="summary-open-journal" data-focus-key="sum-journal">Открыть журнал</button>
        <button type="button" class="btn summary-four-buttons btn-secondary btn-lg" data-action="summary-open-sandbox" data-focus-key="sum-sandbox">Перейти в песочницу</button>
        <button type="button" class="btn summary-four-buttons btn-secondary btn-lg" data-action="summary-go-menu" data-focus-key="sum-menu">Вернуться в меню</button>
      </div>
      <p class="muted small-text">«Переиграть» предложит выбрать новый ключ seed (или оставить тот же в режиме с фиксированными событиями) — при этом старая кампания предварительно добавится в архив журнала и не исчезнет незаметно. Долг и состояние «Обучения» между новыми партиями не переносятся.</p>
    </section>
  `;
}

export function renderJournalScreen(ctx) {
  const activeGame = ctx.game;
  const isSandbox = activeGame && activeGame.gameMode === 'sandbox';
  // Журнал кампании — это только кампания (никогда месяцы песочницы). Если мы сейчас в песочнице,
  // показываем сохранённую кампанию (ctx.journalCampaign) или пустое состояние журнала кампании.
  const fromSave = (ctx.saveInfo && ctx.saveInfo.envelope && ctx.saveInfo.envelope.game && ctx.saveInfo.envelope.game.gameMode !== 'sandbox') ? ctx.saveInfo.envelope.game : null;
  const game = isSandbox ? (ctx.journalCampaign || fromSave || null) : activeGame;
  const reports = (game && Array.isArray(game.monthReports)) ? game.monthReports : [];
  const jEntries = (game && Array.isArray(game.journalEntries)) ? game.journalEntries.slice() : [];
  const archive = ctx.campaignArchive || [];
  const hasFacts = reports.length > 0;

  // Точки 4 графиков — только факт по завершённым месяцам кампании:
  const makePoints = (fn, metricName) => reports.map(r => {
    const m = r.input?.monthIndex || r.totals?.monthIndex || 1;
    return {
      value: Number(fn(r.totals || {})) || 0,
      label: `Месяц ${m}`,
      shortLabel: `М${m}`,
      fullLabel: `Месяц ${m} — ${metricName}`,
      monthIndex: m,
    };
  });

  const pCash = makePoints(t => t.cashEnd, 'деньги на счету на конец месяца');
  const pRev = makePoints(t => t.revenue, 'выручка от продаж');
  const pNet = makePoints(t => t.netResult, 'чистый результат периода');
  const pDebt = makePoints(t => t.principalDebtEnd, 'основной долг по займам');

  return `
    <div class="top-back-bar">
      <button type="button" class="btn btn-sm btn-secondary back-pill-btn" data-action="return-from-aux" data-focus-key="journal-back">${icon('arrowLeft', 16)}<span>${esc(ctx.backLabelText || 'Вернуться назад')}</span></button>
      <span class="tb-crumb muted small-text">${esc(game ? 'Фактические ходы кампании' : 'История кампании')}</span>
    </div>
    <div class="page-header-block">
      <h1 id="page-title" tabindex="-1">Журнал решений и графики</h1>
      <p class="lead">Здесь только реальные сыгранные ходы вашей кампании: принятые решения, события, влияние восстановления и фактические итоги. Прогнозы и «Что если?» в журнал не записываются.</p>
    ${isSandbox ? `<p class="small-text muted" data-sb-own-note="true">В текущей песочнице в этом окне уже завершено шагов: ${(activeGame.monthReports || []).length} из ${activeGame.totalMonths || 0}. Их можно смотреть на отчётах песочницы — в журнал кампании ниже они не смешиваются.</p>` : ''}
    </div>

    ${isSandbox ? `<div class="msg msg-info" role="note">
      <div class="msg-icon">${icon('info', 20)}</div>
      <div class="msg-body">
        <p class="msg-title">Вы в песочнице — песочница в журнал кампании не пишется</p>
        <p class="msg-text">Ваши эксперименты здесь не попадают в историю кампаний «Обучения», «Стандарта» или «Испытания» и не меняют их цифры. Ниже видны архив завершённых кампаний этого браузера и честное состояние журнала кампании.</p>
      </div>
    </div>` : ''}

    ${game ? `<section class="card j-progress-card" aria-label="Статус партии">
      <p class="small-text">Режим: <strong>${esc(game.gameMode === 'tutorial' ? 'Обучение' : game.gameMode === 'challenge' ? 'Испытание на устойчивость' : 'Стандарт')}</strong> · Завершено месяцев: <strong>${reports.length} из ${fmtNum(game.totalMonths || 6, 0)}</strong> · Текущий месяц: ${fmtNum(game.monthIndex || 1, 0)}.</p>
    </section>` : ''}

    ${!hasFacts
      ? `<section class="card empty-journal-card" aria-labelledby="empty-j-title">
          <div class="empty-illu" aria-hidden="true">${icon('journal', 38)}</div>
          <h2 id="empty-j-title" class="section-title">В журнале пока нет завершённых месяцев</h2>
          <p class="muted">Это нормальное начальное состояние: мы не показываем выдуманные «примерные» столбики и не сравниваем с несуществующим прошлым месяцем. Как только вы завершите первый ход и увидите отчёт, в журнале появятся цена, выпуск, закупка, реклама, резерв, события и точные цифры месяца — а графики нарисуют настоящие линии факта.</p>
          ${isSandbox ? `<button type="button" class="btn btn-primary" data-action="nav-overview" data-focus-key="back-to-sb-ov">Вернуться в текущую песочницу</button>` : (game ? `<button type="button" class="btn btn-primary" data-action="nav-overview">Перейти к месяцу ${fmtNum(game.monthIndex || 1, 0)} и сыграть первый ход</button>` : `<button type="button" class="btn btn-primary" data-action="go-scenario-select">Выбрать сценарий и начать игру</button>`)}
        </section>`
      : ''}

    <section aria-labelledby="ch-grid-title">
      <div class="card-head-row">
        <h2 id="ch-grid-title" class="section-title-lg">Четыре линейных графика факта</h2>
        <span class="muted small-text">Шкала включает ноль, отдельно подписана нулевая линия · Только факт завершённых ходов</span>
      </div>
      <div class="header-hint-row header-hint-row-tight"><button type="button" class="btn btn-xs btn-secondary hint-chip" data-action="show-context-hint" data-hint-key="journal-charts">${icon('question', 14)}<span>Подсказка: как читать графики</span></button></div>
      <p class="muted small-text">Каждая точка доступна с клавиатуры: нажмите Tab, чтобы перейти к точке, и Enter или пробел — чтобы увидеть значение строкой под графиком. Под каждым графиком можно развернуть таблицу «Показать данные таблицей». Точки лежат на фактических цифрах отчётов (все цифры в УЕ, без прогнозных столбцов).</p>
      <div class="charts-grid" data-tour="journal-charts">
        ${lineChartCard({ id: 'cash', title: 'Деньги на счету на конец месяца', unitLabel: 'УЕ', points: pCash, color: '#21685F', zeroLabel: '0 УЕ' })}
        ${lineChartCard({ id: 'revenue', title: 'Выручка от продаж за месяц', unitLabel: 'УЕ', points: pRev, color: '#315D75', zeroLabel: '0 УЕ' })}
        ${lineChartCard({ id: 'net', title: 'Чистый результат месяца (прибыль)', unitLabel: 'УЕ', points: pNet, color: '#75500B', zeroLabel: '0 УЕ' })}
        ${lineChartCard({ id: 'debt', title: 'Основной долг по займам на конец месяца', unitLabel: 'УЕ', points: pDebt, color: '#A23832', zeroLabel: '0 УЕ' })}
      </div>
    </section>

    ${hasFacts ? `<section class="card j-turns-card" aria-labelledby="j-turns-title">
      <h2 id="j-turns-title" class="section-title-lg">Фактические решения и результаты по каждому месяцу</h2>
      ${reports.map(r => {
        const p = r.input?.plan || {};
        const t = r.totals || {};
        const m = r.input?.monthIndex || 1;
        const evTitles = r.input?.activeEventTitles || [];
        return `<details class="j-month-block" data-keep-key="j-m-${m}" ${m === reports[reports.length - 1].input?.monthIndex ? 'open' : ''}>
          <summary class="j-month-summary"><strong>Месяц ${fmtNum(m, 0)}</strong><span>Цена ${fmtNum(p.price || 0, 2)} УЕ · План выпуска ${fmtNum(p.production || 0, 0)} шт. · Продано ${fmtNum(t.sold || 0, 0)} шт. · Чистый результат ${fmtSignedUE(t.netResult || 0)}</span></summary>
          <div class="j-month-body">
            <div class="two-col-detail">
              <div>
                <h3 class="sub-heading">Что решил игрок до хода</h3>
                <ul class="kv-list compact-kv">
                  <li><span>Цена лампы</span><strong>${fmtNum(p.price || 0, 2)} УЕ</strong></li>
                  <li><span>План производства</span><strong>${fmtNum(p.production || 0, 0)} шт. (начато фактически ${fmtNum(t.started || 0, 0)})</strong></li>
                  <li><span>Закупка сырья по плану</span><strong>${fmtNum(p.purchaseRaw || 0, 0)} компл.</strong></li>
                  <li><span>Рекламный бюджет</span><strong>${fmtUE(p.ads || 0)}</strong></li>
                  <li><span>Желаемый резерв</span><strong>${fmtUE(p.desiredReserve || 0)}</strong></li>
                  <li><span>Обслуживание / обучение</span><strong>${fmtNum(p.maintenance || 0, 0)} / ${fmtNum(p.training || 0, 0)} УЕ</strong></li>
                  <li><span>Заём</span><strong>${p.takeLoan ? 'Взят учебный заём' : 'Не брался'}</strong></li>
                  ${p.eventOption && Object.keys(p.eventOption).length ? `<li><span>Реакции на события</span><strong>${esc(Object.values(p.eventOption).join(', '))}</strong></li>` : ''}
                </ul>
              </div>
              <div>
                <h3 class="sub-heading">События и факт месяца</h3>
                <p class="small-text"><strong>События:</strong> ${evTitles.length ? esc(evTitles.join('; ')) : 'без карточек событий'}.</p>
                <ul class="kv-list compact-kv">
                  <li><span>Выручка</span><strong>${fmtUE(t.revenue || 0)}</strong></li>
                  <li><span>Себестоимость проданного</span><strong>${fmtUE(t.cogs || 0)}</strong></li>
                  <li><span>Чистый результат</span><strong>${fmtSignedUE(t.netResult || 0)}</strong></li>
                  <li><span>Деньги на конец</span><strong>${fmtUE(t.cashEnd || 0)}</strong></li>
                  <li><span>Готовых на складе в конце</span><strong>${fmtNum(t.fgQtyEnd || 0, 0)} шт.</strong></li>
                </ul>
              </div>
            </div>
            <button type="button" class="btn btn-sm btn-secondary top-gap" data-action="view-month-report-from-journal" data-month="${m}">Открыть этот отчёт</button>
          </div>
        </details>`;
      }).join('')}
    </section>` : ''}

    ${jEntries.length ? `<section class="card j-feed-card" aria-labelledby="j-feed-title">
      <h2 id="j-feed-title" class="section-title">Лента записей движка (хронология)</h2>
      <ol class="journal-feed-list">
        ${jEntries.slice().reverse().slice(0, 60).map(e => `<li class="jf-item">
          <div class="jf-head"><span class="soft-pill">${esc(e.periodLabel || `Месяц ${e.monthIndex || 1}`)}</span><strong class="jf-title">${esc(e.title || 'Запись журнала')}</strong></div>
          <p class="small-text muted">${esc(cleanMd(e.shortSummary || ''))}</p>
          ${(e.relatedTerms && e.relatedTerms.length) ? `<div class="terms-chip-cloud small-cloud">${e.relatedTerms.map(t => `<button type="button" class="term-chip" data-action="open-term" data-term="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
        </li>`).join('')}
      </ol>
    </section>` : ''}

    <section class="card j-archive-card" aria-labelledby="j-arch-title">
      <div class="card-head-row">
        <h2 id="j-arch-title" class="section-title">Явно сохранённый локальный архив прошлых кампаний</h2>
        <span class="soft-pill">${archive.length} из 12 мест</span>
      </div>
      <p class="muted small-text">Если вы решили переиграть кампанию с итогового экрана или начать новую поверх завершённой, итоговые показатели прошлой партии записываются сюда (до 12 последних кампаний, только игровые цифры и режим — без имён и личных данных). Записи этой партии в «Месяцах» выше и архив — разные списки, одно другого не затирает молча.</p>
      ${archive.length
        ? `<ul class="archive-list">${archive.map((a, i) => `<li class="arch-item">
            <div><strong>${esc(a.modeTitle || a.mode || 'Кампания')}</strong> <span class="muted small-text">— ${esc(a.savedLabel || 'завершённая партия')}</span>
              <p class="small-text">${esc(a.summaryLine || `Итоговый результат ${fmtUE(a.netResult || 0)}, деньги на конец ${fmtUE(a.cashEnd || 0)}`)}</p>
            </div>
            ${a.outcomeTitle ? `<span class="soft-pill">${esc(a.outcomeTitle)}</span>` : ''}
          </li>`).join('')}</ul>`
        : `<p class="muted small-text">Архив прошлых кампаний пока пуст — здесь появятся итоги партий, которые вы переиграете или завершите и закроете новой кампанией.</p>`}
    </section>

    <div class="bottom-back-bar">
      <button type="button" class="btn btn-secondary btn-lg" data-action="return-from-aux">${icon('arrowLeft', 18)}<span>${esc(ctx.backLabelText || 'Вернуться назад')}</span></button>
    </div>
  `;
}

/**
 * Полная страница итогов кампании: на ней ровно четыре <button> —
 * «Переиграть», «Открыть журнал», «Перейти в песочницу», «Вернуться в меню» (12.9).
 */
export function renderCampaignSummaryPage(ctx, model) {
  return `
    <a class="skip-link" href="#main-content">Перейти к содержимому</a>
    <header class="app-topbar simple-topbar summary-topbar">
      <div class="topbar-inner">
        <div class="topbar-left">
          ${brandMark(32)}
          <div class="topbar-titles">
            <span class="topbar-brand">Финансовая фабрика</span>
            <span class="topbar-context">Итоги кампании · Финансовая фабрика</span>
          </div>
        </div>
        <div class="topbar-right">
          <span class="save-pill ${ctx.storageInfo && ctx.storageInfo.persistent ? 'is-ok' : 'is-memory'}">${ctx.storageInfo && ctx.storageInfo.persistent ? 'Сохранено локально' : 'Временная память'}</span>
        </div>
      </div>
    </header>
    <main class="page-container page-container-wide campaign-summary-main" id="main-content" tabindex="-1">
      ${renderCampaignSummary(ctx, model)}
    </main>
    ${renderAppFooter(ctx)}
  `;
}
