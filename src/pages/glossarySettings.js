// @ts-check
/**
 * Экраны 11, 12 и 14: glossary (22 термина дословно, 12 карточек L, 8 примеров движка, упрощения и памятка ведущему,
 * живой поиск с пустым результатом), settings (звук выкл. по умолчанию, анимация, размер текста, подсказки, фикс. спрос, удаление)
 * и error (безопасное сообщение без stack trace, путей и служебных значений).
 */

import { esc, cleanMd, fmtUE, fmtNum } from '../components/format.js';
import { icon } from '../components/icons.js';
import { GLOSSARY_TERMS, CONCEPT_CARDS, MODEL_SIMPLIFICATIONS, TEACHER_GUIDE } from '../content/glossary.js';
import { getEngineExamples } from '../content/examples.js';
import { buildRulesOfModeBlock } from '../scenarios/modes.js';
import { EDUCATION_DISCLAIMER } from './sharedChrome.js';
import { createCampaignModeConfig } from '../scenarios/modes.js';

export function buildDetailedRulesHtml(cfgInput) {
  const cfg = cfgInput || createCampaignModeConfig('standard');
  const fixedCost = cfg.economy?.fixedCostMonthly ?? 350;
  const basePrice = cfg.demand?.basePrice ?? 20;
  const baseDemand = cfg.demand?.baseDemand ?? 75;
  const loan = cfg.loan || { amount: 600, termMonths: 3, monthlyRate: 0.02 };
  const baseCap = cfg.production?.baseCapacity ?? 100;
  const laborCap = cfg.production?.laborCapacity ?? 100;

  return `<div class="detailed-rules-body">
    <div class="msg msg-info">
      <span class="msg-icon">${icon('info', 20)}</span>
      <div class="msg-body">
        <p class="msg-text"><strong>Условные единицы (УЕ):</strong> в мастерской «Люмен» считают лампы в штуках, сырьё в комплектах, а деньги — в условных единицах УЕ. Это не рубли и не валюта любой страны.</p>
      </div>
    </div>

    <h3 class="rules-h3">1. Цикл одного месяца</h3>
    <ol class="plain-list">
      <li><strong>Обзор месяца и Новости:</strong> вы видите деньги, метку резерва, открытые счета клиентов («ожидает от клиентов»), свои долги поставщикам, график займа и <strong>карточки событий месяца до плана</strong>.</li>
      <li><strong>План и проверка:</strong> вы выбираете цену, план производства, закупку сырья, рекламу, желаемый резерв и (когда открыты инструменты) обслуживание, обучение и заём. На экране сразу работает оценка «План сейчас» и проверка ошибок и рисков.</li>
      <li><strong>Подтверждение:</strong> вы нажимаете «Завершить месяц», проверяете решения в коротком окне (и отдельно график займа, если решили его взять), и только тогда движок один раз считает ход.</li>
      <li><strong>Результат («Факт») и, при необходимости, восстановление:</strong> вы видите таблицу «План / Факт / Причина», 5 групп показателей с формулами и разбор решений. Если денег не хватило на счета месяца, открывается восстановление — и только потом вы переходите в следующий месяц.</li>
    </ol>

    <h3 class="rules-h3">2. Строгий порядок расчёта внутри одного месяца</h3>
    <ol class="plain-list">
      <li><strong>Шаги событий и старых счетов:</strong> определяются активные карточки месяца; переносы сроков уже открытых счетов клиентов меняют срок получения денег (<strong>прошлая выручка от этого не переписывается</strong>). Затем очередь пытается оплатить счета клиентов, у которых наступил срок в этом месяце.</li>
      <li><strong>Сырьё:</strong> приходят комплекты, которые ждали в пути (<code>incomingDeliveries</code> — они оплачиваются только сейчас, когда реально прибыли на склад, по зафиксированной цене заказа). Новая закупка приходит сразу в месяце плана (часть может быть задержана карточкой события — эта часть станет поставкой в пути, и деньги за неё сейчас не спишутся). На склад нельзя принять больше свободного места (вместимость склада сырья — ${fmtNum(cfg.warehouse?.rawCapacity ?? 400, 0)} компл.).</li>
      <li><strong>Обслуживание до производства:</strong> если вы заказали обслуживание (${fmtNum(cfg.production?.maintenanceCost ?? 80, 0)} УЕ), состояние оборудования растёт на +${fmtNum(cfg.production?.maintenanceConditionGain ?? 15, 0)} пунктов (но не выше 100), а брак партии уменьшается на 2 п.п.</li>
      <li><strong>Производство партии (не больше мощности):</strong> начато ламп = минимум из плана производства, доступной мощности (с учётом событий), рабочей силы (${fmtNum(laborCap, 0)} шт.) и комплектов сырья, доступных до производства. На 1 начатую лампу расходуется ${fmtNum(cfg.material?.materialPerLamp ?? 1, 0)} компл. сырья. Партия производится и поступает на склад <strong>внутри того же месяца</strong>.</li>
      <li><strong>Брак:</strong> базовая доля брака — ${fmtPctPlain((cfg.production?.baseDefectRate ?? 0.04) * 100, 1)} % (общий предел доли брака в модели — от 0 % до 30 %). При загрузке от 75 % до 90 % мощности — +1 п.п., выше 90 % — +3 п.п.; если состояние оборудования ниже 70 пунктов — добавляется (70 − состояние) × 0,2 п.п. на 1 пункт; обслуживание снижает брак на 2 п.п. этой партии, обучения прошлых месяцев — по −2 п.п. со следующего месяца после курса (суммарно обучениями можно снизить не больше чем на 8 п.п.). Брак считается с округлением до целой лампы: <code>round(начато × доля_брака)</code>.</li>
      <li><strong>Затраты партии и стоимость годной лампы:</strong> каждый начатый комплект сырья имеет свою учётную стоимость (средневзвешенная стоимость склада сырья — старое сырьё не переоценивается при скачке цены материала, в расчёте идёт его учётная стоимость, а для новых покупок цена — ${fmtUEPlain(cfg.material?.basePrice ?? 5)} за компл.), плюс <strong>4 УЕ прямых затрат</strong> (сборка) за каждую начатую лампу. Общая стоимость партии делится <strong>только на годные лампы</strong> — то есть стоимость брака не исчезает, а входит в себестоимость годных! Бракованные лампы утилизируются за 0 УЕ.</li>
      <li><strong>Продажи:</strong> считается рыночный спрос месяца (формула ниже). Продаётся столько ламп, сколько одновременно хотят купить покупатели (фактический спрос внутри диапазона) И сколько есть годных ламп в общем пуле «склад готовых ламп на начало месяца + годные лампы новой партии». Себестоимость продаж (COGS) списывается <strong>только на фактически проданные лампы</strong> по средневзвешенной стоимости этого пула! Непроданные годные лампы остаются на складе по своей учётной стоимости.</li>
      <li><strong>Выручка и деньги от покупателей (70/30):</strong> выручка = цена × фактически продано ламп (при обычных продажах на рынок). При базовых условиях ${Math.round((cfg.paymentTerms?.immediateShare ?? 0.7) * 100)} % выручки приходит на счёт сразу при отгрузке, а оставшиеся 30 % оформляются открытыми счетами клиентов <code>receivables</code> со сроком ровно через 1 месяц. События могут давать досрочную оплату со скидкой или перенос срока отложенных счетов — выручку прошлого месяца они не трогают.</li>
      <li><strong>Расчёт прибыли периода:</strong> валовая прибыль = выручка − себестоимость проданного (COGS). Из неё вычитаются постоянные расходы (${fmtUEPlain(fixedCost)} в месяц — аренда и базовые расходы мастерской), реклама текущего месяца, обслуживание, обучение, проценты по займам и другие расходы месяца — получается прибыль до налога. С неё берётся <strong>условный учебный налог ${Math.round((cfg.economy?.taxRate ?? 0.05) * 100)} % только с положительной</strong> прибыли до налога (это упрощение модели, а не налоговая система страны!).</li>
      <li><strong>Очередь оплаты счетов деньгами:</strong> счета поставщиков, постоянных расходов, прямых выплат, налога, процентов и частей основного долга оплачиваются живыми деньгами со счёта. Но в этом месяце очередь использует деньги <strong>сверх вашего желаемого резерва из плана</strong>. Поэтому высокий желаемый резерв может временно «удержать» деньги от уплаты счетов — и причина этого показывается заранее! Порядок очерёдности: сначала старые просроченные счета, затем налоги и проценты, затем остальные наступившие счета по категориям и графику.</li>
      <li><strong>Резерв на конец:</strong> метка резерва после оплат становится равной <code>min(желаемый резерв из плана, деньги на счету на конец)</code>. Резерв — это метка <strong>внутри</strong> суммы денег, поэтому «деньги + резерв» складывать нельзя! Доступно без метки = деньги на счету − метка резерва.</li>
      <li><strong>Износ, качество и репутация:</strong> состояние оборудования в конце месяца снижается на 4 пункта износа (не ниже 0). Показатель качества растёт на +2, если фактическая доля брака ниже базовых 4 %, и падает на −3, если выше 8 %. Если после восстановления на конец месяца остаются просроченные бизнес-счета с текущим или прошлым сроком, при переходе к следующему месяцу репутация снижается на 2 балла.</li>
    </ol>

    <h3 class="rules-h3">3. Формула спроса (8.1) — точные множители</h3>
    <div class="formula-box">
      <p><strong>Ориентир спроса = базовый спрос (${fmtNum(baseDemand, 0)} шт.) × множитель цены × множитель рекламы × множитель качества × множитель репутации × сезонность × множитель события + добавка события</strong> (округляется до целых ламп).</p>
      <ul class="plain-list small-text">
        <li><strong>Ценовой множитель</strong> (базовая цена — ${fmtNum(basePrice, 0)} УЕ): ограничен пределами от 0,55 до 1,45: <code>clamp(0,55, 1,45, 1 − 1,0 × (цена − ${fmtNum(basePrice, 0)}) / ${fmtNum(basePrice, 0)})</code>. При цене 20 УЕ множитель ровно 1,0. Слишком высокая цена больше не срезает спрос ниже 0,55 от базы.</li>
        <li><strong>Множитель рекламы:</strong> <code>1 + min(0,25, ln(1 + реклама / 100) × 0,12)</code>. При рекламе 0 УЕ множитель = 1,0 (никаких скрытых трат). Эффект растёт медленнее, чем бюджет, и имеет потолок +25 % к спросу — и работает только в том месяце, где вы его заплатили!</li>
        <li><strong>Качество:</strong> <code>clamp(0,75, 1,25, 0,75 + 0,5 × качество / 100)</code> — при стартовом качестве 50 баллов множитель ровно 1,0.</li>
        <li><strong>Репутация (доверие клиентов):</strong> <code>clamp(0,8, 1,2, репутация / 70)</code> — при стартовой репутации 70 множитель ровно 1,0.</li>
        <li><strong>Разброс спроса вокруг ориентира:</strong> в «Обучении» ±5 % (или 0 %, если включён фиксированный спрос), в «Стандарте» и «Испытании» ±10 %. Фактический спрос выбирается внутри этого диапазона <strong>детерминированно по ключу seed партии</strong> — один и тот же seed даст один и тот же разброс при тех же событиях, но игроку никогда не обещается конкретная точка внутри диапазона.</li>
      </ul>
    </div>

    <h3 class="rules-h3">4. Учебный заём (не бесплатные деньги и не прибыль)</h3>
    <p class="small-text">Сумма займа — ${fmtUEPlain(loan.amount)}, срок — ${fmtNum(loan.termMonths, 0)} месяца, ставка — ${Math.round(loan.monthlyRate * 1000) / 10} % в месяц от остатка основного долга. Выдача происходит в момент хода месяца, в котором вы его взяли: деньги на счету вырастают ровно на ${fmtUEPlain(loan.amount)}, но одновременно такую же сумму долга появляется в обязательствах (<strong>прибыль не меняется</strong>). Выплаты по графику начинаются <strong>со следующего месяца</strong> и делятся на две части: равные части основного долга (${fmtUEPlain(loan.amount / (loan.termMonths || 3))} УЕ в каждом из ${fmtNum(loan.termMonths, 0)} платёжных месяцев — уменьшают деньги и долг, но не прибыль) и проценты (падают каждый месяц, так как долг меньше — проценты уменьшают и прибыль, и деньги). Взносы, выпадающие на месяцы после конца кампании, всё равно остаются честным долгом и показываются в календаре и итогах — игра не прощает их молча.</p>

    <h3 class="rules-h3">5. Учётное «Финансовое положение» (не полный бухгалтерский баланс)</h3>
    <p class="small-text">В модели считается упрощённая учебная финансовая позиция: деньги на счету + открытые счета покупателей к получению (AR) + учётная стоимость сырья на складе + учётная стоимость готовых ламп на складе − открытые счета поставщикам к оплате − остаток основного долга по займам. Денежная остаточная стоимость самого станка и наработки «репутации» в эту денежную сумму не добавляются, чтобы учебные цифры сходились между собой (поэтому в начале игры: 2 400 УЕ денег + 400 УЕ сырья = 2 800 УЕ).</p>
  </div>`;
}

function fmtUEPlain(n) { return fmtUE(n); }
function fmtPctPlain(n, d) { return fmtNum(n, d) + '\u00A0%'; }

function termMatches(t, q) {
  const hay = `${t.term} ${t.definition} ${t.example || ''} ${t.misconception || ''} ${t.where || ''}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}
function cardMatches(c, q) {
  const hay = `${c.title} ${c.short} ${c.example} ${c.misconception || ''}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}
function exMatches(e, q) {
  const hay = `${e.title} ${e.kind} ${(e.lines || []).join(' ')} ${e.takeaway || ''}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

export function renderGlossarySearchArea(query, focusTermId) {
  const q = String(query || '').trim();
  const allExamples = getEngineExamples();
  const filteredTerms = q ? GLOSSARY_TERMS.filter(t => termMatches(t, q)) : GLOSSARY_TERMS;
  const filteredCards = q ? CONCEPT_CARDS.filter(c => cardMatches(c, q)) : CONCEPT_CARDS;
  const filteredEx = q ? allExamples.filter(e => exMatches(e, q)) : allExamples;
  const totalMatches = filteredTerms.length + filteredCards.length + filteredEx.length;

  const termsHtml = filteredTerms.map(t => {
    const isHighlighted = focusTermId === t.id;
    return `<article class="card g-term-card${isHighlighted ? ' is-target-term' : ''}" id="g-term-${esc(t.id)}" data-g-term-id="${esc(t.id)}" tabindex="-1">
      <div class="gt-head">
        <h3 class="gt-term-name">${esc(t.term)}</h3>
      </div>
      <p class="gt-definition" data-term-definition="${esc(t.id)}">${esc(t.definition)}</p>
      <div class="gt-extra">
        <p class="small-text"><strong>Пример из модели:</strong> ${esc(cleanMd(t.example || ''))}</p>
        ${t.misconception ? `<p class="small-text gt-misconception"><strong>Частая путаница:</strong> ${esc(cleanMd(t.misconception))}</p>` : ''}
        ${t.where ? `<p class="small-text muted"><strong>Где в игре:</strong> ${esc(cleanMd(t.where))}</p>` : ''}
      </div>
    </article>`;
  }).join('');

  const cardsHtml = filteredCards.map(c => `<article class="card concept-card-full" id="gcard-${esc(c.id)}" data-l-card-id="${esc(c.id)}" tabindex="-1">
    <div class="gt-head"><span class="l-code-pill">${esc(c.code)}</span><h3 class="gt-term-name">${esc(c.title)}</h3></div>
    <p class="small-text"><strong>Коротко:</strong> ${esc(c.short)}</p>
    <p class="small-text"><strong>Пример:</strong> ${esc(c.example)}</p>
    ${c.caveat ? `<p class="small-text"><strong>Оговорка:</strong> ${esc(c.caveat)}</p>` : ''}
    <p class="small-text"><strong>Частое заблуждение:</strong> ${esc(c.misconception)}</p>
    <p class="small-text"><strong>Вопрос:</strong> ${esc(c.question)}</p>
  </article>`).join('');

  const exHtml = filteredEx.map(e => `<article class="card example-full-card" id="gex-${esc(e.id)}" data-ex-id="${esc(e.id)}">
    <div class="gt-head"><span class="soft-pill">${esc(e.kind || 'числовой пример')}</span></div>
    <h3 class="gt-term-name">${esc(e.title)}</h3>
    <ol class="plain-list numbered-steps">${(e.lines || []).map(l => `<li class="small-text">${esc(cleanMd(l))}</li>`).join('')}</ol>
    ${e.takeaway ? `<div class="ex-takeaway"><strong>Главная мысль:</strong> ${esc(cleanMd(e.takeaway))}</div>` : ''}
  </article>`).join('');

  return `
    ${q ? `<div class="g-search-summary" role="status" id="g-search-status">
      ${totalMatches === 0
        ? `<div class="empty-search-box card" data-empty-search="true">
            <h2 class="section-title">${icon('question', 20)} По запросу «${esc(q)}» ничего не найдено</h2>
            <p>В справочнике нет терминов, карточек или числовых примеров с такими словами. Попробуйте короткое слово: «деньги», «прибыль», «резерв», «спрос», «склад», «налог», «займ», «брак» — или посмотрите весь список.</p>
            <button type="button" class="btn btn-primary" data-action="clear-glossary-search" data-focus-key="clear-gs-btn">Показать весь справочник</button>
          </div>`
        : `<p class="small-text">По запросу <strong>«${esc(q)}»</strong> найдено: терминов — ${filteredTerms.length}, карточек понятий — ${filteredCards.length}, примеров — ${filteredEx.length}. <button type="button" class="btn btn-xs btn-secondary" data-action="clear-glossary-search">Очистить поиск</button></p>`}
    </div>` : ''}

    <div id="gloss-live-sections" class="${q && totalMatches === 0 ? 'hidden-when-empty-search' : ''}">
      ${(filteredTerms.length > 0) ? `<section class="g-section-block" id="g-sec-terms" aria-labelledby="gs-terms-h">
        <div class="card-head-row">
          <h2 id="gs-terms-h" class="section-title-lg">Словарь терминов — Приложение C (${filteredTerms.length} из ${GLOSSARY_TERMS.length})</h2>
        </div>
        <p class="muted small-text">Все ${GLOSSARY_TERMS.length} терминов перенесены в основное поле «Определение» <strong>дословно</strong> из Приложения C мастер-промта (в самом Приложении C их ровно ${GLOSSARY_TERMS.length} — 22 пункта, без выдуманного лишнего слова). Ниже даются только примеры из модели, частые путаницы и подсказка, где термин встречается на экране.</p>
        <div class="g-terms-grid">${termsHtml}</div>
      </section>` : ''}

      ${(filteredCards.length > 0) ? `<section class="g-section-block" id="g-sec-concepts" aria-labelledby="gs-conc-h">
        <h2 id="gs-conc-h" class="section-title-lg">12 карточек понятий L.1–L.12 (${filteredCards.length})</h2>
        <p class="muted small-text">Карточки передают тексты «Коротко», «Пример», «Оговорка» (у карточки L.4), «Частое заблуждение» и «Вопрос» из Приложения L дословно. Их можно читать в любом порядке — игра не выставляет оценку за то, открыли вы их или нет.</p>
        <div class="g-concepts-grid">${cardsHtml}</div>
      </section>` : ''}

      ${(filteredEx.length > 0) ? `<section class="g-section-block" id="g-sec-examples" aria-labelledby="gs-ex-h">
        <h2 id="gs-ex-h" class="section-title-lg">8 числовых примеров из расчётного движка (${filteredEx.length})</h2>
        <p class="muted small-text">Каждый пример посчитан нашим же движком функций <code>getEngineExamples()</code> — его цифры и правила точно совпадают с тем, как считает игра.</p>
        <div class="g-ex-grid">${exHtml}</div>
      </section>` : ''}
    </div>
  `;
}

export function renderGlossaryScreen(ctx) {
  const s = ctx.session || {};
  const query = s.glossarySearch || '';
  const cfg = (ctx.game && ctx.game.scenarioConfig) ? ctx.game.scenarioConfig : createCampaignModeConfig('standard');

  const modesBlock = buildRulesOfModeBlock(cfg);

  return `
    <div class="top-back-bar">
      <button type="button" class="btn btn-sm btn-secondary back-pill-btn" data-action="return-from-aux" data-focus-key="gloss-back">${icon('arrowLeft', 16)}<span>${esc(ctx.backLabelText || 'Вернуться назад')}</span></button>
      <span class="tb-crumb muted small-text">Черновик и место сохраняются</span>
    </div>
    <div class="page-header-block">
      <h1 id="page-title" tabindex="-1">Справочник</h1>
      <p class="lead">Все термины из Приложения C, карточки понятий L, восемь посчитанных движком примеров, формулы и таблица упрощений модели, а также памятка преподавателю. Без бухгалтерского жаргона — где слово нужно, оно сразу объяснено.</p>
    </div>

    <section class="g-search-panel card" aria-label="Поиск по справочнику">
      <label class="field-label" for="glossary-search">Найти термин, понятие или слово в примере</label>
      <div class="g-search-row">
        <input type="text" class="input g-search-input" id="glossary-search" placeholder="Например: прибыль, резерв, брак, кредиторская…" value="${esc(query)}" data-glossary-search="1" autocomplete="off" spellcheck="false" aria-describedby="gs-help-text">
        ${query ? `<button type="button" class="btn btn-secondary" data-action="clear-glossary-search">Очистить</button>` : ''}
      </div>
      <p class="field-help" id="gs-help-text">Поиск работает мгновенно и не закрывает клавиатуру (фокус остаётся в поле ввода). Результаты сразу обновляются ниже.</p>
      <nav class="g-jump-nav" aria-label="Перейти к разделу справочника">
        <button type="button" class="btn btn-xs btn-secondary" data-action="g-jump" data-section-id="g-sec-terms">22 термина</button>
        <button type="button" class="btn btn-xs btn-secondary" data-action="g-jump" data-section-id="g-sec-concepts">12 карточек L</button>
        <button type="button" class="btn btn-xs btn-secondary" data-action="g-jump" data-section-id="g-sec-examples">8 примеров</button>
        <button type="button" class="btn btn-xs btn-secondary" data-action="g-jump" data-section-id="g-sec-simpl">Формулы и упрощения</button>
        <button type="button" class="btn btn-xs btn-secondary" data-action="g-jump" data-section-id="g-sec-teacher">Памятка ведущему</button>
      </nav>
    </section>

    <div id="glossary-search-results-region" aria-live="polite" aria-atomic="false">
      ${renderGlossarySearchArea(query, s.glossaryFocusTermId || '')}
    </div>

    <section class="g-section-block" id="g-sec-simpl" aria-labelledby="gs-simpl-h">
      <h2 id="gs-simpl-h" class="section-title-lg">Формулы игры и честная таблица упрощений</h2>
      <p class="muted small-text">Мы специально не делаем вид, что игра — это настоящая компания с отчётом МСФО. Вот главные формулы и ${MODEL_SIMPLIFICATIONS.length} сознательных упрощений, чтобы вы знали, где заканчивается игра и начинается реальная жизнь.</p>

      <div class="formula-strip-grid">
        <div class="formula-mini"><strong>Выручка</strong><span>= цена продажи × количество фактически проданных ламп</span></div>
        <div class="formula-mini"><strong>Себестоимость проданного (COGS)</strong><span>= продано ламп × средняя учётная стоимость 1 годной лампы пула готового запаса</span></div>
        <div class="formula-mini"><strong>Валовая прибыль</strong><span>= выручка − себестоимость проданного</span></div>
        <div class="formula-mini"><strong>Чистый результат</strong><span>= валовая прибыль − постоянные и прочие расходы периода (включая проценты) − учебный налог</span></div>
        <div class="formula-mini"><strong>Резерв</strong><span>= min(желаемый резерв плана, деньги на счету на конец) ≤ деньги на счету</span></div>
        <div class="formula-mini"><strong>Доступно вне метки резерва</strong><span>= деньги на счету − метка резерва</span></div>
      </div>

      <div class="table-scroll-wrap top-gap">
        <table class="simple-table simpl-table">
          <thead><tr><th scope="col">Тема</th><th scope="col">Как упрощено в игре</th><th scope="col">Почему так сделано для обучения</th></tr></thead>
          <tbody>
            ${MODEL_SIMPLIFICATIONS.map(m => `<tr><th scope="row">${esc(m.topic)}</th><td>${esc(cleanMd(m.rule))}</td><td>${esc(cleanMd(m.why))}</td></tr>`).join('')}
            <tr><th scope="row">Средневзвешенная стоимость готовой лампы и брак</th><td>Общие затраты партии (материалы всех начатых ламп + 4 УЕ прямых расходов на каждую начатую) делятся на число годных ламп: брак не списывается отдельным «пожаром», а увеличивает учётную цену каждой годной лампы.</td><td>Учит главному: испорченная лампа всё равно потребляла материал и труд — игра называет это не сгоревшими деньгами сверху, а более дорогими годными.</td></tr>
            <tr><th scope="row">Оценки за личность и рейтинг</th><td>Игра не ставит отметки за открытие подсказок, не ранжирует участников между собой, не сравнивает с реальными отраслевыми средними и не пишет «вы плохой менеджер».</td><td>Безопасная учебная среда: можно спокойно анализировать ошибки модели и стратегии, не боясь унижения.</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="g-section-block" id="g-sec-teacher" aria-labelledby="gs-teach-h">
      <h2 id="gs-teach-h" class="section-title-lg">Памятка ведущему и преподавателю (K)</h2>
      <div class="teacher-guide-card card">
        <p class="small-text">${esc(TEACHER_GUIDE.intro)}</p>
        <h3 class="sub-heading">Подготовка к занятию</h3>
        <ul class="plain-list">${TEACHER_GUIDE.prep.map(s => `<li class="small-text">${esc(s)}</li>`).join('')}</ul>
        <h3 class="sub-heading">Тайминг урока (около 45–50 минут на один полный цикл с обсуждением)</h3>
        <div class="table-scroll-wrap">
          <table class="simple-table">
            <thead><tr><th scope="col">Время</th><th scope="col">Что происходит</th></tr></thead>
            <tbody>${TEACHER_GUIDE.schedule.map(row => `<tr><td><strong>${esc(row.time || '')}</strong></td><td>${esc(row.what || '')}</td></tr>`).join('')}</tbody>
          </table>
        </div>
        <p class="small-text muted">${esc(TEACHER_GUIDE.tempoNote)}</p>
        <h3 class="sub-heading">Вопросы для разбора после месяцев</h3>
        <ol class="plain-list">${TEACHER_GUIDE.questions.map(q => `<li class="small-text">${esc(q)}</li>`).join('')}</ol>
        <div class="teacher-tone-box">
          <p class="small-text"><strong>Тон обсуждения:</strong> ${esc(TEACHER_GUIDE.discussionTone)}</p>
          <p class="small-text"><strong>Этика оценивания:</strong> ${esc(TEACHER_GUIDE.ethics)}</p>
        </div>
      </div>
    </section>

    <section class="g-section-block compact-glossary-extra" aria-label="Режимы и особенности">
      <div class="card">
        <h2 class="section-title">Правила текущего выбранного режима</h2>
        <ul class="plain-list">${(modesBlock.lines || []).slice(0, 6).map(l => `<li class="small-text">${esc(cleanMd(l))}</li>`).join('')}</ul>
      </div>
    </section>

    <div class="glossary-edu-note" role="note">
      <p class="small-text muted">${esc(EDUCATION_DISCLAIMER)} Игра работает офлайн: прогресс хранится в вашем браузере и никуда не передаётся.</p>
    </div>

    <div class="bottom-back-bar">
      <button type="button" class="btn btn-secondary btn-lg" data-action="return-from-aux">${icon('arrowLeft', 18)}<span>${esc(ctx.backLabelText || 'Вернуться назад')}</span></button>
    </div>
  `;
}

export function renderSettingsScreen(ctx) {
  const st = ctx.settings || {};
  const soundOn = Boolean(st.soundEnabled);
  const motionOn = Boolean(st.reduceMotion);
  const textSize = st.textSize || 'normal';
  const hintsLevel = st.hintsLevel || (ctx.game && ctx.game.hintsLevel) || 'full';
  const fixedDemandOn = ctx.game && ctx.game.gameMode === 'tutorial'
    ? Boolean(ctx.game.tutorialFixedDemandEnabled)
    : Boolean(st.tutorialFixedDemand);
  const stInfo = ctx.storageInfo || { persistent: true };
  const sv = ctx.saveInfo || { status: 'none' };

  return `
    <div class="top-back-bar">
      <button type="button" class="btn btn-sm btn-secondary back-pill-btn" data-action="return-from-aux" data-focus-key="set-back">${icon('arrowLeft', 16)}<span>${esc(ctx.backLabelText || 'Вернуться назад')}</span></button>
      <span class="tb-crumb muted small-text">${esc(ctx.game ? 'Настройки интерфейса' : 'Интерфейс и сохранения')}</span>
    </div>
    <div class="page-header-block">
      <h1 id="page-title" tabindex="-1">Настройки интерфейса и прогресса</h1>
      <p class="lead">Настройки носят только интерфейсный характер и не меняют экономику уже завершённых месяцев. Здесь нет анкет, профиля или сбора личных и поведенческих данных.</p>
    </div>

    <div class="settings-layout">
      <section class="card settings-card" aria-labelledby="st-visual-h">
        <h2 id="st-visual-h" class="section-title">Отображение, звук и комфорт</h2>

        <div class="setting-row">
          <div class="setting-text">
            <label class="field-label" for="set-sound">Звуковые сигналы интерфейса</label>
            <p class="small-text muted">По умолчанию <strong>выключены</strong>. Если включить, мягкий короткий сигнал будет звучать только в моменты важного завершения хода (не фоновая музыка, никакие файлы не скачиваются).</p>
            <p class="setting-current-state">Сейчас: <strong>${soundOn ? 'включены' : 'выключены (по умолчанию)'}</strong></p>
          </div>
          <button type="button" class="btn ${soundOn ? 'btn-primary' : 'btn-secondary'} setting-toggle-btn" id="set-sound" role="switch" aria-checked="${soundOn ? 'true' : 'false'}" data-action="toggle-setting" data-setting-key="soundEnabled" data-focus-key="set-sound">
            ${soundOn ? 'Включён — выключить' : 'Выключен — включить'}
          </button>
        </div>

        <div class="setting-row">
          <div class="setting-text">
            <label class="field-label" for="set-motion">Уменьшенная анимация</label>
            <p class="small-text muted">Убирает плавные переходы и плавные перемещения всплывающих панелей. При системном флаге «уменьшить движение» браузер применяет это правило самостоятельно.</p>
            <p class="setting-current-state">Сейчас: <strong>${motionOn ? 'уменьшенная включена' : 'обычные мягкие переходы (120–180 мс)'}</strong></p>
          </div>
          <button type="button" class="btn ${motionOn ? 'btn-primary' : 'btn-secondary'} setting-toggle-btn" id="set-motion" role="switch" aria-checked="${motionOn ? 'true' : 'false'}" data-action="toggle-setting" data-setting-key="reduceMotion" data-focus-key="set-motion">
            ${motionOn ? 'Включена — отключить' : 'Выключена — включить'}
          </button>
        </div>

        <div class="setting-row">
          <div class="setting-text">
            <label class="field-label" for="set-highlightHints">Подсветка подсказок и пояснений</label>
            <p class="small-text muted">Включает мягкий тёплый фон и акцентную полоску у поясняющих текстов, диапазонов полей, подсказок обучения и информационных карточек — их проще заметить взглядом. Ошибки и предупреждения остаются в своих цветах. А кнопки «Подсказка» со знаком ? подсвечивают конкретный блок на экране по одному нажатию.</p>
            <p class="setting-current-state">Сейчас: <strong>${st.highlightHints !== false ? 'подсветка включена' : 'подсветка выключена'}</strong></p>
          </div>
          <button type="button" class="btn ${st.highlightHints !== false ? 'btn-primary' : 'btn-secondary'} setting-toggle-btn" id="set-highlightHints" role="switch" aria-checked="${st.highlightHints !== false ? 'true' : 'false'}" data-action="toggle-setting" data-setting-key="highlightHints" data-focus-key="set-highlightHints">
            ${st.highlightHints !== false ? 'Включена — выключить' : 'Выключена — включить'}
          </button>
        </div>

        <div class="setting-row setting-row-col">
          <div class="setting-text">
            <span class="field-label" id="text-size-label">Размер текста</span>
            <p class="small-text muted">Меняет базовый размер шрифта интерфейса (обычный — 16 px). Таблицы и кнопки подстраиваются под ширину экрана.</p>
            <p class="setting-current-state">Сейчас: <strong>${textSize === 'large' ? 'крупный (18 px)' : textSize === 'xl' ? 'очень крупный (20 px)' : 'обычный (16 px)'}</strong></p>
          </div>
          <div class="segmented-btns text-size-btns" role="group" aria-labelledby="text-size-label">
            <button type="button" class="seg-btn ${textSize === 'normal' ? 'is-active' : ''}" aria-pressed="${textSize === 'normal' ? 'true' : 'false'}" data-action="set-text-size" data-value="normal" data-focus-key="ts-normal">Обычный</button>
            <button type="button" class="seg-btn ${textSize === 'large' ? 'is-active' : ''}" aria-pressed="${textSize === 'large' ? 'true' : 'false'}" data-action="set-text-size" data-value="large" data-focus-key="ts-large">Крупный</button>
            <button type="button" class="seg-btn ${textSize === 'xl' ? 'is-active' : ''}" aria-pressed="${textSize === 'xl' ? 'true' : 'false'}" data-action="set-text-size" data-value="xl" data-focus-key="ts-xl">Очень крупный</button>
          </div>
        </div>

        <div class="setting-row setting-row-col">
          <div class="setting-text">
            <span class="field-label" id="hints-level-label">Уровень подсказок</span>
            <p class="small-text muted">В режиме «Обучение» «Короткие» оставляют по одной краткой строке (остальные можно вызвать вручную), «Развёрнутые» — цель месяца и пояснение действия. Формулы, правила и справочник остаются открыты в любом режиме.</p>
            <p class="setting-current-state">Сейчас: <strong>${hintsLevel === 'short' ? 'короткие' : 'развёрнутые'}</strong></p>
          </div>
          <div class="segmented-btns" role="group" aria-labelledby="hints-level-label">
            <button type="button" class="seg-btn ${hintsLevel === 'short' ? 'is-active' : ''}" aria-pressed="${hintsLevel === 'short' ? 'true' : 'false'}" data-action="set-hints-level" data-value="short" data-focus-key="hl-short">Короткие</button>
            <button type="button" class="seg-btn ${hintsLevel === 'full' ? 'is-active' : ''}" aria-pressed="${hintsLevel === 'full' ? 'true' : 'false'}" data-action="set-hints-level" data-value="full" data-focus-key="hl-full">Развёрнутые</button>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-text">
            <label class="field-label" for="set-fixed-demand">Фиксированный спрос в «Обучении»</label>
            <p class="small-text muted">В обычном «Обучении» факт спроса выбирается внутри ±5 % вокруг ориентира. С этой настройкой разброс становится 0 %: продажи идут ровно по ориентиру (пока хватает годных ламп). Действует только на ещё не сыгранные месяцы и не переписывает закрытые отчёты.</p>
            <p class="setting-current-state">Сейчас: <strong>${fixedDemandOn ? 'включён (разброс 0 %)' : 'выключен (разброс обучения по умолчанию)'}</strong></p>
          </div>
          <button type="button" class="btn ${fixedDemandOn ? 'btn-primary' : 'btn-secondary'} setting-toggle-btn" id="set-fixed-demand" role="switch" aria-checked="${fixedDemandOn ? 'true' : 'false'}" data-action="toggle-fixed-demand" aria-label="Переключить фиксированный спрос в обучении" data-focus-key="set-fixed-demand">
            ${fixedDemandOn ? 'Включён — вернуть разброс' : 'Выключен — включить фиксацию'}
          </button>
        </div>
      </section>

      <section class="card settings-card" aria-labelledby="st-data-h">
        <h2 id="st-data-h" class="section-title">Локальное сохранение и удаление данных</h2>
        ${!stInfo.persistent ? `<div class="msg msg-warning"><span class="msg-icon">${icon('info', 20)}</span><div class="msg-body"><p class="msg-text"><strong>Не удалось сохранить прогресс. Можно продолжить, но изменения могут не пережить перезагрузку.</strong> В этом окружении браузер ограничил доступ к локальному хранилищу (например, в режиме приватности или песочницы iframe). Игра работает в памяти страницы.</p></div></div>` : `<div class="msg msg-info"><span class="msg-icon">${icon('check', 20)}</span><div class="msg-body"><p class="msg-text">Локальное хранилище браузера доступно. Прогресс записывается на устройство этого пользователя — на сервер ничего не отправляется.</p></div></div>`}

        <p class="small-text">Сохраняется ровно одна активная партия (конверт версии 2: само состояние <code>game</code>, отдельный черновик намерений, экран возвращения и настройки). Запись обновляется только после целостного расчёта хода, когда месяц действительно сыгран, а также между ходами для черновика плана — никогда посреди применения месяца.</p>
        <p class="small-text">Текущий статус сохранения: <strong>${sv.status === 'valid' ? 'есть целостное сохранение партии' : sv.status === 'corrupt' ? 'есть повреждённая запись (она не запускается автоматически)' : 'активной партии в хранилище пока нет'}</strong>.</p>

        <div class="danger-zone" role="group" aria-labelledby="dz-title">
          <h3 id="dz-title" class="sub-heading">Удаление сохранения (с подтверждением)</h3>
          <p class="small-text">Стирает сохранённую партию из этого браузера (и по вашему выбору в этом же окне — архив прошлых кампаний). Текущая открытая партия не будет тихо переписана, пока вы не подтвердите удаление отдельной кнопкой.</p>
          <div class="btn-row-wrap">
            <button type="button" class="btn btn-danger-outline" data-action="request-delete-progress" data-focus-key="req-del-save">Удалить локальное сохранение…</button>
            <button type="button" class="btn btn-secondary" data-action="request-clear-archive">Очистить архив прошлых кампаний</button>
          </div>
        </div>

        <div class="privacy-block">
          <h3 class="sub-heading">Приватность и офлайн-режим</h3>
          <ul class="plain-list small-text">
            <li>Игра не спрашивает настоящие имя, почту, телефон, местоположение и финансовые данные.</li>
            <li>Ни при каких действиях игра не обращается к серверам или аналитике — все вычисления выполняются вашим браузером локально.</li>
            <li>Если вы решите начать новую игру, игра заранее покажет, какой именно сохранённый прогресс будет заменён, а начиная новую партию, <strong>не переносит</strong> старый долг или прошлый ключ seed предыдущей партии (если вы сами не попросите повторить seed).</li>
          </ul>
        </div>
      </section>
    </div>

    <div class="bottom-back-bar">
      <button type="button" class="btn btn-secondary btn-lg" data-action="return-from-aux">${icon('arrowLeft', 18)}<span>${esc(ctx.backLabelText || 'Вернуться назад без потери плана')}</span></button>
    </div>
  `;
}

export function renderErrorScreen(ctx) {
  const info = ctx.session.safeError || {};
  const hasGame = Boolean(ctx.game);
  return `
    <div class="page-header-block">
      <h1 id="page-title" tabindex="-1">${esc(info.title || 'Не получилось выполнить действие')}</h1>
    </div>
    <section class="card safe-error-card" role="alert" aria-labelledby="err-safe-title">
      <div class="safe-error-icon">${icon('shield', 36)}</div>
      <h2 id="err-safe-title" class="section-title">${esc(info.subtitle || 'Прогресс в безопасности — можно продолжить')}</h2>
      <p class="lead">${esc(info.text || 'Что-то помешало расчёту на этом шаге, поэтому мы не стали показывать частично изменённые цифры. Вернитесь к последнему стабильному экрану — вы можете повторить ход или открыть другой раздел.')}</p>
      <p class="muted small-text">Мы специально не показываем технические трассировки и внутренние коды: в них нет нужной учебной информации. Уже сыгранные и записанные месяцы не изменяются.</p>
      <div class="btn-row-wrap">
        ${hasGame ? `<button type="button" class="btn btn-primary btn-lg" data-action="error-back-safe" data-focus-key="err-back">Вернуться к партии</button>` : `<button type="button" class="btn btn-primary btn-lg" data-action="go-start-plain" data-focus-key="err-home">На стартовый экран</button>`}
        <button type="button" class="btn btn-secondary btn-lg" data-action="go-start-plain">В меню</button>
      </div>
    </section>
  `;
}
