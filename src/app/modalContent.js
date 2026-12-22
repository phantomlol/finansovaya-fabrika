// @ts-check
/**
 * Содержимое модальных окон приложения. Все окна рендерятся в #modal-root (вне #app),
 * имеют заголовок #modal-title, роли dialog, aria-modal="true" и кнопки с data-action.
 * Тексты нейтральные и учебные: никакого давления и штрафов за просмотр формул.
 */

import { esc, cleanMd, money, fmtUE, fmtNum, fmtSignedUE } from '../components/format.js';
import { icon } from '../components/icons.js';
import { explainHowDemandCalculated } from '../domain/demandInsight.js';
import { computePaymentCalendar } from '../domain/resolveMonth.js';
import { buildLoanScheduleTable, buildLoanConfirmationDialog } from '../scenarios/campaign.js';
import { TUTORIAL_STEPS } from '../scenarios/tutorial.js';
import { SCREEN_NAMES, modeShortTitle, EDUCATION_DISCLAIMER } from '../pages/sharedChrome.js';
import { buildDetailedRulesHtml } from '../pages/glossarySettings.js';
import { GLOSSARY_TERMS } from '../content/glossary.js';

function loanScheduleTableHtml(t) {
  const rows = (t && t.rows) || [];
  return `<div class="table-scroll-wrap">
    <table class="simple-table loan-sched-table">
      <caption class="visually-hidden-caption">График погашения учебного займа по месяцам: тело отдельно, проценты отдельно</caption>
      <thead><tr>
        <th scope="col">Платёж</th>
        <th scope="col">Основной долг (тело)</th>
        <th scope="col">Проценты (расход)</th>
        <th scope="col">Всего к оплате</th>
        <th scope="col">Остаток долга после</th>
      </tr></thead>
      <tbody>
        ${rows.map(r => `<tr>
          <th scope="row">${esc(r.label || ('Месяц ' + r.dueMonth))}${r.afterCampaignEnd ? '<span class="block muted small-text">уже после последнего месяца кампании</span>' : ''}</th>
          <td class="num">${fmtUE(r.principalPart ?? r.principalPayment ?? 0)}</td>
          <td class="num">${fmtUE(r.interestPart ?? r.interestPayment ?? 0)}</td>
          <td class="num"><strong>${fmtUE(r.totalPayment ?? 0)}</strong></td>
          <td class="num">${fmtUE(r.principalRemainingAfter ?? 0)}</td>
        </tr>`).join('')}
      </tbody>
      <tfoot><tr>
        <th scope="row">Итого</th>
        <td class="num"><strong>${fmtUE(t && (t.principalTotal || t.amount) || 0)}</strong></td>
        <td class="num"><strong>${fmtUE(t && t.totalInterest || 0)}</strong></td>
        <td class="num"><strong>${fmtUE(t && t.totalPayments || 0)}</strong></td>
        <td>—</td>
      </tr></tfoot>
    </table>
  </div>`;
}

export function modalShellContent(title, bodyHtml, opts = {}) {
  const closeLabel = opts.closeLabel || 'Закрыть окно';
  const dismissible = opts.dismissible !== false;
  return `<div class="modal-head">
      <h2 id="modal-title" class="modal-title" tabindex="-1">${esc(title)}</h2>
      ${dismissible ? `<button type="button" class="btn btn-icon-close" data-action="close-modal" aria-label="${esc(closeLabel)}">${icon('close', 20)}</button>` : ''}
    </div>
    <div class="modal-body">
      ${bodyHtml}
    </div>`;
}

export function buildCalcPreviewHtml(model) {
  if (!model || !model.numCheck || !model.numCheck.ok || !model.sim || !model.sim.totals) {
    return `<div class="msg msg-warning">
        <div class="msg-icon">${icon('info', 20)}</div>
        <div class="msg-body">
          <p class="msg-title">Предварительный расчёт появится после ввода всех пяти чисел</p>
          <p class="msg-text">Сейчас не заполнено законченным числом: ${esc((model && model.missingLabels ? model.missingLabels.join(', ') : 'одно из полей плана'))}. Пустое поле и «−» мы не считаем нулём. Введите числа в плане — таблица сразу посчитается на снимке месяца ${fmtNum((model && model.m) || 1, 0)}.</p>
        </div>
      </div>
      <div class="modal-actions-right"><button type="button" class="btn btn-primary" data-action="close-modal">Понятно, вернуться к полям плана</button></div>`;
  }
  const t = model.sim.totals;
  const m = model.m;
  const cfg = model.cfg;
  let demandInfo = null;
  try { demandInfo = explainHowDemandCalculated(model.sim, cfg); } catch (_e) { demandInfo = null; }

  const row = (label, valHtml, formula) => `<tr><th scope="row">${esc(label)}</th><td class="num">${valHtml}</td><td class="small-text muted">${esc(formula)}</td></tr>`;

  const body = `
    <p class="small-text">Период расчёта: <strong>месяц ${fmtNum(m, 0)} из ${fmtNum(model.totalMonths || 6, 0)}</strong>. Это предварительная оценка «План сейчас» по центру диапазона спроса (<code>demandRoll = 0</code>) и условиям текущего месяца. Метка блока — <strong>прогноз</strong>, а не «Факт»: факт появится только после завершения месяца, и внутри диапазона спроса фактическое количество покупателей может отличаться от середины.</p>

    <div class="table-scroll-wrap">
      <table class="simple-table calc-preview-table">
        <thead><tr><th scope="col">Показатель</th><th scope="col">Прогноз на этот план</th><th scope="col">Формула или правило</th></tr></thead>
        <tbody>
          ${row('Ожидаемый спрос (диапазон)', `${fmtNum(t.demandLow, 0)}–${fmtNum(t.demandHigh, 0)} шт.`, `Ориентир ${fmtNum(t.demandExpected, 0)} шт. с учётом цены, рекламы, качества, репутации, сезона и карточек месяца`)}
          ${row('Годных ламп к продаже (пул)', `${fmtNum(t.fgPoolQtyBeforeSales ?? (t.sold + (t.fgQtyEnd || 0)), 0)} шт.`, `Склад готовых на начало + годные из новой партии (начато ${fmtNum(t.started, 0)} минус брак ${fmtNum(t.defects, 0)})`)}
          ${row('Продано ламп (при ориентире)', `${fmtNum(t.sold, 0)} шт.`, 'Меньшее из двух: спрос и общий пул готовых ламп')}
          ${row('Выручка', money(t.revenue), 'Цена за одну лампу × фактически продано ламп (не начато в план!)')}
          ${row('Себестоимость проданного (COGS)', '−' + fmtUE(t.cogs), 'Продано ламп × средняя учётная стоимость годной лампы пула (затраты брака уже внутри)')}
          ${row('Валовая прибыль', money(t.grossProfit), 'Выручка − себестоимость проданного')}
          ${row('Постоянные расходы (аренда и базовые)', '−' + fmtNum(t.fixedExpense, 2) + ' УЕ', `Аренда и базовые расходы мастерской (${fmtUE(cfg.economy?.fixedCostMonthly ?? 350)} в месяц, фиксированы)`)}
          ${row('Реклама', '−' + fmtNum(Number(model.draft.ads) || 0, 2) + ' УЕ', 'Расход текущего месяца (не откладывается)')}
          ${row('Проценты по займу (расход прибыли)', '−' + fmtNum(t.interestExpense || 0, 2) + ' УЕ', 'Ставка на остаток основного долга; получение заёма прибылью НЕ является')}
          ${row('Плата за обслуживание и обучение', '−' + fmtNum((t.maintenanceExpense || 0) + (t.trainingExpense || 0), 2) + ' УЕ', 'За реально выполненное обслуживание и выбранные курсы')}
          ${row('Условный учебный налог (упрощение)', '−' + fmtNum(t.tax || 0, 2) + ' УЕ', '5 % от положительной прибыли до налога (условный параметр модели)')}
          ${row('Чистый результат (прибыль периода)', money(t.netResult), 'Валовая прибыль − расходы периода − учебный налог')}
          ${row('Деньги на счету в начале месяца', money(t.cashStart), 'Фактический стартовый остаток денег этого месяца (уже известен)')}
          ${row('Поступлений денег за месяц (ожидание)', '+' + fmtNum(t.cashInTotal, 2) + ' УЕ', '70 % новой выручки сразу + счета клиентов, наступившие в этом месяце + заём, если выбран')}
          ${row('Оплачено по счетам (прогноз очереди)', '−' + fmtNum(t.cashOutTotal || 0, 2) + ' УЕ', 'Очередь счетов оплачивается из денег сверх желаемого резерва')}
          ${row('Ожидаемый остаток денег на конец', money(t.cashEnd), 'Деньги на счету в начале + поступления − оплаченные счета')}
          ${row('Внутри этого остатка метка резерва', money(t.reserveEnd || 0), 'reserveEnd = min(желаемый резерв плана, деньги на конец) — не сверх денег!')}
          ${row('Доступно свободно от метки резерва', money(t.availableOutsideReserve || 0), 'Деньги на конец − метка резерва')}
          ${row('Риск нехватки на счета', t.hasCashShortfall ? money(t.cashShortfall) + ' (нужен шаг восстановления)' : '0 УЕ (по ориентиру хватает)', 'Разница между счетами со сроком «сейчас» и доступными деньгами сверх желаемого резерва')}
          ${row('Основной долг по займам на конец', (t.principalDebtEnd || 0) > 0 ? money(t.principalDebtEnd) : 'Займов нет', 'Полученный основной долг минус погашенные части тела долга (проценты сюда не входят)')}
        </tbody>
      </table>
    </div>

    ${demandInfo ? `<section class="modal-subsection">
      <h3 class="sub-heading">Как получен ориентир спроса в этом месяце</h3>
      <p class="small-text"><strong>${esc(demandInfo.substitutedFormula || '')}</strong></p>
      <ul class="plain-list small-text">${(demandInfo.factors || []).slice(0, 6).map(f => `<li><strong>${esc(f.label)}:</strong> ${esc(f.multiplierText || '')} — ${esc(f.explanation || '')}</li>`).join('')}</ul>
      <p class="small-text muted">${esc(demandInfo.disclaimer || 'Прогноз не гарантирует будущий спрос.')}</p>
    </section>` : ''}

    <div class="modal-actions-right">
      <button type="button" class="btn btn-secondary" data-action="modal-go-glossary">Полные формулы в справочнике</button>
      <button type="button" class="btn btn-primary" data-action="close-modal">Вернуться к плану</button>
    </div>
  `;
  return modalShellContent('Посмотреть расчёт: прогноз по текущему плану месяца ' + m, body, { closeLabel: 'Закрыть просмотр расчёта и вернуться к плану' });
}

export function buildLoanSchedulePreviewHtml(game, cfg) {
  const m = (game && game.monthIndex) || 1;
  const loanAmount = cfg?.loan?.amount ?? 600;
  const t = buildLoanScheduleTable(m, cfg);
  const startNote = `Если взять ${fmtUE(loanAmount)} в месяце ${fmtNum(m, 0)}, первый платёж придётся на месяц ${fmtNum(t.firstPaymentMonth, 0)}.`;
  const noteAfter = (game && game.totalMonths && t.lastPaymentMonth > game.totalMonths)
    ? `<div class="msg msg-info"><span class="msg-icon">${icon('info', 20)}</span><div class="msg-body"><p class="msg-text">Внимание: последний платёж (месяц ${fmtNum(t.lastPaymentMonth, 0)}) попадает <strong>после конца кампании из ${fmtNum(game.totalMonths, 0)} месяцев</strong> (в настоящей жизни обязательство от этого не исчезает — поэтому мы показываем его честно, а не стираем за кадром). Остаток основного долга увидят в итогах кампании.</p></div></div>`
    : '';
  const body = `<p class="small-text">${esc(startNote)} Срок — ${fmtNum(t.termMonths, 0)} мес., ставка — ${fmtNum(Math.round((t.monthlyRate || 0) * 1000) / 10, 1)} % в месяц на остаток основного долга.</p>
    ${noteAfter}
    ${loanScheduleTableHtml(t)}
    <p class="small-text"><strong>Как читать колонки:</strong> «Основной долг (тело)» — возврат тех самых заёмных денег: он уменьшает деньги и уменьшает долг, но не уменьшает прибыль. «Проценты» — плата за пользование деньгами: они и уменьшают деньги, и входят в расходы прибыли. Сумма процентов за все месяцы — ${fmtUE(t.totalInterest)}.</p>
    <div class="modal-actions-right"><button type="button" class="btn btn-primary" data-action="close-modal">Понятно, закрыть график</button></div>`;
  return modalShellContent('График платежей учебного займа: тело и проценты раздельно', body);
}

export function buildLoanConfirmHtml(game, model) {
  const cfg = model.cfg;
  const d = buildLoanConfirmationDialog(game, model.plan, cfg);
  const body = `
    <div class="msg msg-info">
      <span class="msg-icon">${icon('info', 20)}</span>
      <div class="msg-body"><p class="msg-text">По учебному правилу игры взятие займа подтверждается <strong>отдельным окном</strong> — чтобы решение о долге было осознанным и не проскочило между остальными полями плана.</p></div>
    </div>
    <ul class="plain-list">
      ${(d.lines || []).map(line => `<li class="small-text">${esc(line)}</li>`).join('')}
    </ul>
    ${loanScheduleTableHtml(d.scheduleTable)}
    <p class="small-text muted">${esc(d.alternativeWithoutLoanAvailableInPlan || '')}</p>
    <div class="modal-actions-right two-branch-actions">
      <button type="button" class="btn btn-secondary" data-action="loan-confirm-cancel" data-focus-key="loan-cancel-btn">${esc(d.cancelButtonLabel || 'Отмена — оставить план без займа')}</button>
      <button type="button" class="btn btn-primary" data-action="loan-confirm-accept" data-focus-key="loan-accept-btn">${esc(d.confirmButtonLabel || 'Подтвердить заём в плане')}</button>
    </div>
  `;
  return modalShellContent(d.title || 'Подтверждение учебного займа', body, { closeLabel: 'Оставить займ выключенным и закрыть окно' });
}

export function buildFinishConfirmHtml(game, model) {
  const m = model.m;
  const t = model.sim && model.sim.totals ? model.sim.totals : {};
  const d = model.draft;
  const evRows = [];
  for (const ev of (game.currentMonthEvents || [])) {
    if (Array.isArray(ev.options) && ev.options.length) {
      const chosenVal = (d.eventOption && d.eventOption[ev.id] !== undefined) ? d.eventOption[ev.id] : ev.defaultOption;
      const opt = ev.options.find(o => String(o.value ?? o.id) === String(chosenVal)) || ev.options[0];
      evRows.push(`<li><strong>${esc(ev.title)}:</strong> ${esc(opt ? (opt.label || opt.title || String(opt.value)) : String(chosenVal))}</li>`);
    }
  }
  const warns = model.check && Array.isArray(model.check.warnings) ? model.check.warnings : [];
  const body = `
    <p class="small-text">Вы в месяце <strong>${fmtNum(m, 0)} из ${fmtNum(model.totalMonths || 6, 0)}</strong>. После подтверждения месяц будет рассчитан <strong>ровно один раз</strong>, отчёт станет «Фактом» и его нельзя будет изменить задним числом (если кассы не хватит — откроется понятный шаг восстановления).</p>
    <h3 class="sub-heading">Краткий перечень ваших решений</h3>
    <dl class="review-dl compact-review-dl">
      <div class="review-row"><dt>Цена одной лампы</dt><dd><strong>${esc(fmtNum(Number(model.plan.price), 2))} УЕ</strong></dd></div>
      <div class="review-row"><dt>План производства</dt><dd><strong>${esc(fmtNum(Number(model.plan.production), 0))} шт.</strong> (доступно мощности: ${fmtNum(model.limits.effectiveCapacity, 0)} шт.)</dd></div>
      <div class="review-row"><dt>Закупка сырья</dt><dd><strong>${esc(fmtNum(Number(model.plan.purchaseRaw), 0))} компл.</strong>${d.supplierPaymentChoice === 'credit-1m' ? ' (с отсрочкой поставщика на 1 месяц)' : ''}</dd></div>
      <div class="review-row"><dt>Рекламный бюджет</dt><dd><strong>${esc(fmtNum(Number(model.plan.ads), 0))} УЕ</strong></dd></div>
      <div class="review-row"><dt>Желаемый резерв</dt><dd><strong>${esc(fmtNum(Number(model.plan.desiredReserve), 0))} УЕ</strong></dd></div>
      <div class="review-row"><dt>Обслуживание / обучение</dt><dd><strong>${fmtNum(Number(d.maintenance) || 0, 0)} УЕ / ${fmtNum(Number(d.training) || 0, 0)} УЕ</strong></dd></div>
      <div class="review-row"><dt>Учебный заём</dt><dd><strong>${d.takeLoan ? 'Взять ' + fmtUE(cfgAmount(model.cfg)) : 'Без займа'}</strong>${d.takeLoan ? ' (условия подтверждены отдельно)' : ''}</dd></div>
    </dl>
    ${evRows.length ? `<ul class="plain-list small-text top-gap">${evRows.join('')}</ul>` : ''}

    <div class="review-forecast-strip">
      <div><span class="muted small-text">Прогноз выручки</span><strong class="block">${money(t.revenue || 0)}</strong></div>
      <div><span class="muted small-text">Прогноз чистого результата</span><strong class="block">${money(t.netResult || 0)}</strong></div>
      <div><span class="muted small-text">Прогноз денег на конец</span><strong class="block">${money(t.cashEnd || 0)}</strong></div>
    </div>
    <p class="small-text muted">Цифры выше — ожидание по ориентиру спроса (не «Факт» и не обещание).</p>
    ${warns.length ? `<div class="msg msg-warning"><div class="msg-icon">${icon('alert', 20)}</div><div class="msg-body"><p class="msg-title">Вы видели предупреждение о риске (${warns.length}) — ход можно продолжить</p><ul class="msg-list">${warns.slice(0, 4).map(w => `<li class="small-text">${esc(w.title || String(w))}</li>`).join('')}</ul></div></div>` : ''}

    <div class="modal-actions-right">
      <button type="button" class="btn btn-secondary btn-lg" data-action="close-modal" data-focus-key="stay-edit-plan">Вернуться к плану (ничего не фиксировать)</button>
      <button type="button" class="btn btn-primary btn-lg" data-action="confirm-finish-month" data-focus-key="final-confirm-go">${icon('check', 18)}<span>Завершить месяц — подтвердить и рассчитать</span></button>
    </div>
  `;
  return modalShellContent(`Завершить месяц ${m}? Подтверждение решений`, body, { closeLabel: 'Остаться в плане и не подтверждать ход' });
}

function cfgAmount(cfg) { return (cfg && cfg.loan && cfg.loan.amount) || 600; }

export function buildRulesModalHtml(cfg) {
  const body = buildDetailedRulesHtml(cfg) + `<div class="modal-actions-right"><button type="button" class="btn btn-primary btn-lg" data-action="close-modal">Закрыть правила и вернуться</button></div>`;
  return modalShellContent('Подробные правила игры: как считаются месяцы, деньги, прибыль и спрос', body);
}

export function buildStepHelpHtml(stepId) {
  const step = TUTORIAL_STEPS.find(s => s.id === stepId) || TUTORIAL_STEPS[0];
  if (!step) return modalShellContent('Подсказка', '<p>Раздел помощи доступен в справочнике.</p>');
  const body = `
    <p class="small-text"><strong>Цель шага:</strong> ${esc(step.goal)}</p>
    <p class="small-text"><strong>Что сделать:</strong> ${esc(step.action)}</p>
    <div class="help-explain-box">
      <p class="small-text">${esc(step.explanation)}</p>
      <p class="small-text muted">${esc(step.helpText)}</p>
    </div>
    ${step.cancelNote ? `<p class="small-text muted"><strong>Про отмену:</strong> ${esc(step.cancelNote)}</p>` : ''}
    <div class="modal-actions-right">
      <button type="button" class="btn btn-primary" data-action="close-modal">Спасибо, понятно</button>
    </div>
  `;
  return modalShellContent('Правило шага: ' + step.title, body);
}

export function buildNewGameConfirmHtml(opts) {
  const { currentGame, savedEnvelope, modeKey, seedDefault, scenarioTitle } = opts;
  const lines = [];
  if (currentGame && currentGame.gameMode !== 'sandbox') {
    lines.push(`Сейчас открыта кампания «${esc(modeShortTitle(currentGame))}» на месяце ${fmtNum(currentGame.monthIndex || 1, 0)} из ${fmtNum(currentGame.totalMonths || 6, 0)} (завершено ходов: ${(currentGame.completedMonthIndices || []).length}).`);
  }
  if (savedEnvelope && savedEnvelope.game && savedEnvelope.game.gameMode !== 'sandbox') {
    const sg = savedEnvelope.game;
    lines.push(`В локальном хранилище браузера лежит сохранение «${esc(modeShortTitle(sg))}» (месяц ${fmtNum(sg.monthIndex || 1, 0)} из ${fmtNum(sg.totalMonths || 6, 0)}, завершено ходов: ${(sg.completedMonthIndices || []).length}).`);
  }
  if (opts.sandboxWillPause) {
    lines.push('Сейчас в этом окне идёт песочница — она и так не записана в журнал кампании, а сохранённая кампания в браузере сейчас хранится отдельно.');
  }
  if (lines.length === 0) {
    lines.push('Сохранённой кампании, которую нужно заменить, сейчас нет.');
  }

  const body = `
    <p class="small-text">Вы выбрали запуск «<strong>${esc(scenarioTitle || modeKey)}</strong>».</p>
    ${lines.map(l => `<p class="small-text">• ${l}</p>`).join('')}
    <div class="msg msg-info">
      <span class="msg-icon">${icon('shield', 20)}</span>
      <div class="msg-body">
        <p class="msg-text"><strong>Что НЕ переносится в новую партию автоматически:</strong> ни долг по займам, ни долги поставщикам, ни старый запас ламп, ни случайный seed предыдущей кампании (S.1). Новая партия начинается со своих стартовых условий конфигурации.</p>
      </div>
    </div>
    <p class="small-text muted">Замена сохранения произойдёт только после вашего явного подтверждения ниже.</p>
    <div class="stack-btns modal-stack-btns">
      <button type="button" class="btn btn-primary btn-lg btn-block" data-action="confirm-new-campaign-run" data-seed-mode="new" data-mode-key="${esc(modeKey)}" data-focus-key="new-game-go-seed">
        Начать с новым ключом seed
        <span class="btn-subnote">Свежая вариация спроса и порядка событий${modeKey === 'tutorial' ? ' (в Обучении — в пределах учебной программы)' : ''}</span>
      </button>
      <button type="button" class="btn btn-secondary btn-lg btn-block" data-action="confirm-new-campaign-run" data-seed-mode="default" data-mode-key="${esc(modeKey)}" data-focus-key="new-game-go-def">
        Начать с базовым ключом сценария (${esc(String(seedDefault))})
        <span class="btn-subnote">Удобно для повторения той же учебной партии на уроке</span>
      </button>
      ${opts.allowSameSeed ? `<button type="button" class="btn btn-secondary btn-block" data-action="confirm-new-campaign-run" data-seed-mode="same" data-mode-key="${esc(modeKey)}" data-seed-value="${esc(String(opts.currentSeed || seedDefault))}">Повторить ровно с тем же seed = ${esc(String(opts.currentSeed || seedDefault))}</button>` : ''}
      <button type="button" class="btn btn-ghost btn-block" data-action="close-modal" data-focus-key="new-game-cancel">Отмена — оставить всё как есть</button>
    </div>
  `;
  return modalShellContent('Начать новую кампанию?', body, { closeLabel: 'Отмена' });
}

export function buildSimpleConfirmHtml(title, text, confirmLabel, confirmAction, extraAttrs = '') {
  const body = `
    <p class="small-text">${esc(text)}</p>
    <div class="modal-actions-right">
      <button type="button" class="btn btn-secondary" data-action="close-modal" data-focus-key="simple-confirm-cancel">Отмена</button>
      <button type="button" class="btn btn-danger-outline" data-action="${esc(confirmAction)}" ${extraAttrs} data-focus-key="simple-confirm-ok">${esc(confirmLabel)}</button>
    </div>
  `;
  return modalShellContent(title, body);
}

export function buildInfoModalHtml(title, htmlBody) {
  const body = `${htmlBody}<div class="modal-actions-right"><button type="button" class="btn btn-primary" data-action="close-modal" data-focus-key="info-close">Понятно</button></div>`;
  return modalShellContent(title, body);
}

export function buildPaymentQueueHtml(game, cfg) {
  const cal = computePaymentCalendar(game, cfg, []);
  const rows = cal.periods.map(p => `<tr><th scope="row">${esc(p.label)} <span class="muted small-text">(${esc(p.relativeText || '')})</span></th><td class="num">${fmtUE(p.inTotal || 0)}</td><td class="num">${fmtUE(p.outTotal || 0)}</td></tr>`).join('');
  const body = `<p class="small-text">Календарь реальных открытых счетов и графика займа (без прогнозных счетов нового плана):</p>
    <div class="table-scroll-wrap"><table class="simple-table"><thead><tr><th scope="col">Период</th><th scope="col">Ожидается от клиентов</th><th scope="col">Платежи по счетам</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="small-text muted">${esc(EDUCATION_DISCLAIMER)}</p>`;
  return modalShellContent('Календарь платежей', body);
}

export function screenLabelOf(id) {
  return SCREEN_NAMES[id] || id;
}
export function glossaryTermListRef() {
  return GLOSSARY_TERMS.length;
}
