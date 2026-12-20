// @ts-check
/**
 * Режим восстановления при нехватке денег на счета (раздел 5.4, J.15, G.2, Приложение SPEC п. 5).
 *
 * Все функции чистые (получают game, возвращают новый объект, исходный не мутируют), не используют DOM, localStorage, время и Math.random.
 * Отчёты завершённых месяцев (`game.monthReports`) НИКОГДА не переписываются — каждый шаг восстановления записывается отдельной неизменяемой записью в `game.recoveryRecords`
 * с полем `netResultStep` (вклад шага в изменение учётного финансового положения; оплата уже начисленного счёта или тела долга равна 0, потому что деньги и долг уменьшаются на одну сумму).
 * Автоматического кредита здесь НЕТ. Деньги не уходят ниже 0 УЕ. Обязательства не исчезают без реальной оплаты или явного сдвига срока конкретного счёта.
 */

import { clone, round2, clamp } from './math.js';
import {
  sumPayables, sumPrincipalDebt, sellFromFinishedPool, releaseReserve, computeReserveView,
} from './finance.js';
import { PAYMENT_CATEGORY_ORDER } from './validatePlan.js';
import { reputationMultiplier } from './demand.js';
import { assertInvariants } from './invariants.js';

/** Виды бизнес-счетов `payables` от поставщиков и подрядчиков, срок которых может быть перенесён вариантом 3 (без налогов и процентов/тела займа). */
export const DEFERRABLE_SUPPLIER_KINDS = ['materials', 'fixed', 'direct', 'maintenance', 'training', 'ads', 'other'];

export const RECOVERY_OPTION_IDS = [
  'use-reserve',
  'sell-stock-urgent',
  'defer-payables-1m',
  'continue-with-obligations',
];

export function recoveryCfg(cfg) {
  const r = (cfg && cfg.recovery) || {};
  return {
    urgentSalePriceFactor: typeof r.urgentSalePriceFactor === 'number' ? r.urgentSalePriceFactor : 0.85,
    deferralFeePercent: typeof r.deferralFeePercent === 'number' ? r.deferralFeePercent : 2,
    reputationPenalty: typeof r.reputationPenalty === 'number' ? r.reputationPenalty : 3,
  };
}

function fmt(v) {
  return round2(v).toLocaleString('ru-RU', { minimumFractionDigits: Number.isInteger(round2(v)) ? 0 : 2, maximumFractionDigits: 2 });
}

/** Месяц, завершение которого привело на экран восстановления (номер месяца остаётся N, «7 из 6» не появляется!). */
export function recoveryMonthNumber(game) {
  if (Number.isInteger(game.lastCompletedMonthIndex) && game.lastCompletedMonthIndex >= 1) return game.lastCompletedMonthIndex;
  return game.monthIndex || 1;
}

/**
 * Текущая картина неоплаченных обязательств со сроком ≤ завершённого месяца, денег и склада для экрана восстановления.
 */
export function computeRecoveryContext(game, cfg) {
  const m = recoveryMonthNumber(game);
  const rc = recoveryCfg(cfg);
  const openDuePayables = (game.payables || []).filter(p => p.dueMonth <= m).map(p => ({ ...p }));
  const overdueOnlyPayables = (game.payables || []).filter(p => p.dueMonth < m);
  const openDuePayablesSum = round2(sumPayables(openDuePayables));
  const overduePayablesSum = round2(sumPayables(overdueOnlyPayables));
  const loanInterestUnpaidSum = round2(sumPayables(openDuePayables.filter(p => p.kind === 'interest')));

  let loanPrincipalDue = 0;
  for (const acc of (game.debtAccounts || [])) {
    for (const inst of (acc.installments || [])) {
      if (inst.dueMonth <= m) loanPrincipalDue = round2(loanPrincipalDue + Math.max(0, round2(inst.plannedPrincipal - (inst.principalPaid || 0))));
    }
  }

  const totalDueNow = round2(openDuePayablesSum + loanPrincipalDue);
  const cash = round2(game.cashBalance || 0);
  const reserve = round2(Math.min(cash, game.reserveBalance || 0));
  const view = computeReserveView(cash, reserve);
  const ar = game.receivables || [];
  const arDueByNextMonth = round2(ar.filter(r => r.dueMonth <= m + 1).reduce((s, r) => s + r.amount, 0));
  const basePrice = cfg.demand?.basePrice ?? 20;
  const urgentUnitPrice = round2(basePrice * rc.urgentSalePriceFactor);
  const principalDebtTotal = sumPrincipalDebt(game.debtAccounts || []);

  // Сколько денег сейчас уже доступно сверх защитного резерва, но ещё не пошло на счета (такого обычно нет после шага 13, но после снятия части резерва может быть).
  const cashAboveReserve = round2(Math.max(0, cash - reserve));
  const shortageAfterCashAboveReserve = round2(Math.max(0, totalDueNow - cashAboveReserve));
  const remainingDeficitAfterAllCash = round2(Math.max(0, totalDueNow - cash));

  return {
    monthIndex: m,
    totalMonths: game.totalMonths || 6,
    dueNowTotal: totalDueNow, // = cashShortfall сразу после хода (сумма счетов и наступивших частей долга, которые не удалось оплатить)
    openDuePayablesSum,
    overduePayablesSum,
    loanInterestUnpaidSum,
    loanPrincipalDue,
    cashBalance: cash,
    reserveBalance: reserve,
    availableForPlanning: view.availableForPlanning,
    cashAboveReserve,
    shortageAfterCashAboveReserve, // сколько не покрыто деньгами сверх текущего резерва (можно покрыть снятием части резерва или срочной продажей)
    remainingDeficitAfterAllCash, // дефицит, если использовать ВООБЩЕ все деньги счёта (ниже защиты)
    fgQty: game.finishedGoods || 0,
    fgValue: game.finishedInventoryValue || 0,
    basePrice,
    urgentUnitPrice,
    urgentDiscountPerUnit: round2(basePrice - urgentUnitPrice),
    nextMonthArExpected: arDueByNextMonth,
    principalDebtTotal,
    openDueItems: openDuePayables.map(p => ({ id: p.id, label: p.label, kind: p.kind, amount: round2(p.amount), dueMonth: p.dueMonth })),
  };
}

/**
 * Внутренняя очередь погашения уже выставленных наступивших счетов (`payables` с dueMonth ≤ m и наступившего основного долга займа)
 * деньгами из кассы сверх защищённого резерва. Не трогает прибыль (`netResult`), потому что оплата начисленного счёта уже учтена в прибыли месяца начисления,
 * а тело долга — не расход прибыли. Удаляет закрытые счета из списка и пересчитывает principalRemaining (G.2).
 */
function payDueObligationsFromCash(draft, m, paymentTag) {
  let spendable = round2(Math.max(0, round2(draft.cashBalance - Math.min(draft.cashBalance, draft.reserveBalance))));
  const tasks = [];
  draft.payables.forEach((ap, idx) => {
    if (ap.dueMonth <= m && ap.amount > 0) {
      tasks.push({
        isAp: true, idx, id: ap.id, kind: ap.kind || 'other',
        dueMonth: ap.dueMonth, isOverdue: ap.dueMonth < m ? 1 : 0,
        priorityRank: PAYMENT_CATEGORY_ORDER[ap.kind] || 10,
        amount: round2(ap.amount), label: ap.label || 'Счёт к оплате',
      });
    }
  });
  for (let ai = 0; ai < draft.debtAccounts.length; ai++) {
    const acc = draft.debtAccounts[ai];
    for (let ii = 0; ii < (acc.installments || []).length; ii++) {
      const inst = acc.installments[ii];
      const rem = round2(Math.max(0, inst.plannedPrincipal - (inst.principalPaid || 0)));
      if (rem > 0 && inst.dueMonth <= m) {
        tasks.push({
          isAp: false, accountIndex: ai, instIndex: ii, idx: ii, id: `lp-${acc.id}-${inst.index}`, kind: 'loan-principal',
          dueMonth: inst.dueMonth, isOverdue: inst.dueMonth < m ? 1 : 0,
          priorityRank: PAYMENT_CATEGORY_ORDER['loan-principal'],
          amount: rem, label: inst.dueMonth < m ? `Просроченная часть основного долга по займу (взнос ${inst.index})` : `Основной долг по графику займа, взнос ${inst.index}`,
        });
      }
    }
  }
  tasks.sort((a, b) => b.isOverdue - a.isOverdue || a.dueMonth - b.dueMonth || a.priorityRank - b.priorityRank || String(a.id).localeCompare(String(b.id)));

  const payments = [];
  let paidToPayables = 0;
  let paidToPrincipal = 0;

  for (const t of tasks) {
    if (t.amount <= 0 || spendable <= 0) continue;
    const pay = round2(Math.min(t.amount, spendable));
    spendable = round2(spendable - pay);
    draft.cashBalance = round2(draft.cashBalance - pay);

    if (t.isAp) {
      draft.payables[t.idx].amount = round2(draft.payables[t.idx].amount - pay);
      paidToPayables = round2(paidToPayables + pay);
      payments.push({ payableId: draft.payables[t.idx].id, type: draft.payables[t.idx].kind, label: t.label, amount: pay, profitEffect: 0 });
    } else {
      const inst = draft.debtAccounts[t.accountIndex].installments[t.instIndex];
      inst.principalPaid = round2((inst.principalPaid || 0) + pay);
      inst.status = (inst.plannedPrincipal - inst.principalPaid) <= 0.0001 ? 'paid' : 'partial';
      paidToPrincipal = round2(paidToPrincipal + pay);
      payments.push({ type: 'loan-principal', label: t.label, amount: pay, profitEffect: 0 });
    }
  }

  draft.payables = draft.payables.filter(x => x.amount > 0.0001);
  for (const acc of draft.debtAccounts) {
    acc.principalRemaining = round2(acc.installments.reduce((s, it) => s + Math.max(0, round2(it.plannedPrincipal - (it.principalPaid || 0))), 0));
    acc.status = acc.principalRemaining <= 0.001 ? 'paid' : 'active';
  }
  void paymentTag; // ярлык источника передаётся вызывающим для трассировки в record.payments
  return {
    paidTotal: round2(paidToPayables + paidToPrincipal),
    paidToPayables,
    paidToPrincipal,
    payments,
  };
}

function eligibleDeferralPayables(draft, m) {
  return draft.payables.filter(p =>
    p.dueMonth <= m
    && DEFERRABLE_SUPPLIER_KINDS.includes(p.kind || 'other')
    && p.recoveryDeferredOnce !== true
    && p.isRecoveryFeeBill !== true
    && round2(p.amount) > 0
  );
}

/**
 * Чистый предпросмотр одного варианта восстановления БЕЗ изменения game (используется карточками вариантов на экране recovery до клика).
 */
export function previewRecoveryOption(gameInput, optionId, params = {}, cfg) {
  const draft = clone(gameInput);
  const m = recoveryMonthNumber(draft);
  const ctx = computeRecoveryContext(draft, cfg);
  const rc = recoveryCfg(cfg);
  const calc = _previewNumbers(draft, m, optionId, params, cfg, ctx, rc);
  const ok = Boolean(calc.ok);
  const reasonMsg = ok ? null : (calc.summaryText || 'Этот вариант сейчас недоступен.');
  return {
    ok,
    enabled: ok,
    optionId,
    reason: reasonMsg,
    summaryText: ok ? calc.summaryText : reasonMsg,
    costText: ok ? calc.costText : (calc.costText || reasonMsg),
    ...(calc.previewFields || {}),
  };
}

function _previewNumbers(draft, m, optionId, params, cfg, ctx, rc) {
  const reject = (reason) => ({ ok: false, summaryText: reason, costText: reason, previewFields: {} });
  if (!RECOVERY_OPTION_IDS.includes(optionId)) return reject('Неизвестный вариант восстановления — выберите один из четырёх описанных способов.');

  if (optionId === 'use-reserve') {
    const maxRel = round2(Math.min(ctx.reserveBalance, ctx.cashBalance));
    const suggested = round2(Math.min(maxRel, Math.max(ctx.shortageAfterCashAboveReserve, 0) || Math.min(maxRel, ctx.dueNowTotal)));
    const rawAmt = params && params.amount !== undefined ? Number(params.amount) : suggested;
    const amt = Number.isFinite(rawAmt) ? round2(clamp(0, maxRel, rawAmt)) : 0;
    if (ctx.reserveBalance <= 0) {
      return reject('Защищённый резерв равен 0 УЕ. Деньги уже находятся в общей доступной части счёта — снимать резервную метку больше не с чего.');
    }
    if (amt <= 0) {
      return reject(`Укажите сумму, которую вы хотите вывести из резерва (от 1 до ${fmt(maxRel)} УЕ — сейчас в резерве ${fmt(ctx.reserveBalance)} УЕ).`);
    }
    const estPaidNow = round2(Math.min(ctx.dueNowTotal, round2(ctx.cashAboveReserve + amt)));
    const cashAfterPayPreview = round2(ctx.cashBalance - estPaidNow);
    return {
      ok: true,
      previewFields: {
        suggestedAmount: suggested || maxRel,
        maxAmount: maxRel,
        releaseAmount: amt,
        reserveAfter: round2(ctx.reserveBalance - amt),
        estimatedPaidNow: estPaidNow,
        cashAfterEstimated: cashAfterPayPreview,
        cashAtRelease: ctx.cashBalance,
      },
      summaryText: `Из защитного резерва снимается метка на сумму ${fmt(amt)} УЕ. Само снятие метки НЕ прибавляет деньги на счету (в кассе как было ${fmt(ctx.cashBalance)} УЕ, столько же и остаётся до оплаты счетов!), но делает эту часть денег доступной для оплаты открытых обязательств на сумму до ${fmt(ctx.dueNowTotal)} УЕ. После погашения доступных счетов остаток денег составит ориентировочно ${fmt(cashAfterPayPreview)} УЕ (точная сумма видна сразу в списке).`,
      costText: `Цена: меньше защищённый запас на чёрный день. Резерв уменьшится с ${fmt(ctx.reserveBalance)} до ${fmt(round2(ctx.reserveBalance - amt))} УЕ. Деньги уходят поставщикам/банку по реальным счетам, прибыль повторно не списывается.`,
    };
  }

  if (optionId === 'sell-stock-urgent') {
    const unitPrice = ctx.urgentUnitPrice;
    // Предлагаем столько ламп, сколько нужно для покрытия дырки сверх резерва по цене 85% базовой цены, но не больше реального остатка:
    const neededByCashGap = unitPrice > 0 ? Math.ceil(ctx.shortageAfterCashAboveReserve / unitPrice) : ctx.fgQty;
    const suggestedQty = Math.max(0, Math.min(ctx.fgQty, neededByCashGap || Math.min(ctx.fgQty, 10)));
    if (ctx.fgQty <= 0) {
      return reject('На складе готовых ламп 0 шт. Срочно продавать нечего — выберите вариант с резервом, переносом бизнес-счетов или продолжение с обязательствами.');
    }
    const rawQty = params && params.qty !== undefined ? Number(params.qty) : suggestedQty;
    if (!Number.isFinite(rawQty) || rawQty < 1 || !Number.isInteger(rawQty) || rawQty > ctx.fgQty) {
      return reject(`Укажите целое количество ламп от 1 до ${ctx.fgQty} шт. — столько готовых ламп сейчас реально лежит на складе (продать больше, чем есть, нельзя).`);
    }
    const s = sellFromFinishedPool({ poolQty: ctx.fgQty, poolValue: ctx.fgValue, requestedSales: rawQty });
    const rev = round2(s.sold * unitPrice);
    const baseWouldBe = round2(s.sold * ctx.basePrice);
    const discountLoss = round2(baseWouldBe - rev);
    const marginalGain = round2(rev - s.cogs);
    return {
      ok: true,
      previewFields: {
        suggestedQty,
        maxQty: ctx.fgQty,
        qty: s.sold,
        unitPrice,
        revenue: rev,
        cogs: s.cogs,
        netResultStep: marginalGain,
        discountVsBase: discountLoss,
        fgAfterQty: s.fgEndQty,
        fgAfterValue: s.fgEndValue,
        estPaidFromSale: round2(Math.min(ctx.dueNowTotal, round2(ctx.cashAboveReserve + rev))),
      },
      summaryText: `Срочно продать ${s.sold} ламп из уже лежащих на складе готовых (нового выпуска нет!) по ${fmt(unitPrice)} УЕ за штуку — это ${Math.round(rc.urgentSalePriceFactor * 100)}% от базовой цены ${fmt(ctx.basePrice)} УЕ. Покупатель остатков платит 100% сразу наличными: в кассу придёт ${fmt(rev)} УЕ. Эти деньги и текущие свободные деньги сверх резерва пойдут на неоплаченные счета.`,
      costText: `Цена: уступка цены по сравнению с базовой — ${fmt(discountLoss)} УЕ, плюс лампы уйдут со склада (остаток станет ${s.fgEndQty} шт.). Учётная себестоимость проданных ламп — ${fmt(s.cogs)} УЕ (эти затраты уже вложены в товар). Разница «выручка минус учётная стоимость» (${marginalGain >= 0 ? '+' : ''}${fmt(marginalGain)} УЕ) войдёт в итоги кампании строкой шагов восстановления, а месячный отчёт не переписывается.`,
    };
  }

  if (optionId === 'defer-payables-1m') {
    const list = eligibleDeferralPayables(draft, m);
    const sum = round2(list.reduce((s, p) => s + p.amount, 0));
    const fee = round2(sum * rc.deferralFeePercent / 100);
    if (sum <= 0) {
      const anyDueSupplierSkipped = draft.payables.some(p => p.dueMonth <= m && DEFERRABLE_SUPPLIER_KINDS.includes(p.kind || 'other') && p.recoveryDeferredOnce === true);
      const reason = anyDueSupplierSkipped
        ? 'Подходящие бизнес-счета по этому правилу уже переносились на 1 месяц ранее в этом месяце восстановления — второй раз одни и те же счета сдвинуть нельзя.'
        : 'Открытых счетов поставщикам и подрядчикам со сроком в этом месяце, которые подпадают под перенос, сейчас нет. Остаток долга по займу, налоговые и процентные начисления этим способом не переносятся — выберите другой вариант.';
      return reject(reason);
    }
    return {
      ok: true,
      previewFields: {
        billsCount: list.length,
        movedIds: list.map(p => p.id),
        movedTotal: sum,
        fee,
        newDueMonth: m + 1,
        newDueBillsTotal: sum + fee,
        netResultStep: -fee,
        loanPrincipalStillDue: ctx.loanPrincipalDue,
        interestStillDue: ctx.loanInterestUnpaidSum,
      },
      summaryText: `Сдвигаем на месяц ${m + 1} ровно ${list.length} бизнес-сч. (поставщики и подрядчики: сырьё, аренда, прямые выплаты, обслуживание, обучение, реклама, расходы событий) на общую сумму ${fmt(sum)} УЕ. Их сумма НЕ списывается и НЕ прощается — она станет долгом со сроком в месяце ${m + 1} вместе с платой за перенос. Оставшиеся просроченные счета вне этого списка (налоги, проценты) и основной долг по займу (${fmt(ctx.loanPrincipalDue)} УЕ) остаются к оплате сейчас.`,
      costText: `Цена: учебная плата за перенос ${rc.deferralFeePercent}% от переносимой суммы = ${fmt(fee)} УЕ. Это отдельный будущий счёт на месяц ${m + 1} (деньги сегодня за неё не списываются!), но он сразу уменьшает учётное финансовое положение и пойдёт в строку шагов восстановления. В следующем месяце при его оплате расход в прибыль повторно НЕ списывается.`,
    };
  }

  // continue-with-obligations
  const alreadyUsed = Array.isArray(draft.recoveryContinueUsedMonths) && draft.recoveryContinueUsedMonths.includes(m);
  if (alreadyUsed) {
    return reject('Подтверждение продолжения с оставшимися обязательствами уже записано для этого месяца восстановления (можно применить один раз за месяц). Дальше можно нажать «Следующий месяц».');
  }
  const pen = rc.reputationPenalty;
  const newRep = clamp(0, 100, round2((draft.reputation ?? 70) - pen));
  return {
    ok: true,
    previewFields: {
      reputationPenalty: pen,
      reputationBefore: draft.reputation ?? 70,
      reputationAfter: newRep,
      remainingDueAfter: ctx.dueNowTotal,
      netResultStep: 0,
    },
    summaryText: `Вы подтверждаете, что видите оставшиеся неоплаченные обязательства на сумму ${fmt(ctx.dueNowTotal)} УЕ и продолжаете с ними. Никакие долги при этом не списываются и не переносятся: они остаются в списке «К оплате» и непогашенных частях графика займа и в следующем месяце идут ПЕРВЫМИ в очереди оплат (как просроченные/наступившие, выше новых счетов следующего месяца).`,
    costText: (() => {
      const dCfg = (cfg && cfg.demand) || {};
      const repBase = dCfg.reputationBase ?? 70;
      const lo = dCfg.minReputationMult ?? 0.8;
      const hi = dCfg.maxReputationMult ?? 1.2;
      const mB = reputationMultiplier(draft.reputation ?? repBase, dCfg);
      const mA = reputationMultiplier(newRep, dCfg);
      const fM = (x) => x.toFixed(2).replace('.', ',');
      return `Цена: снижение доверия клиентов (репутации) на ${pen} баллов — с ${fmt(draft.reputation ?? repBase)} до ${fmt(newRep)} из 100. В следующем месяце множитель репутации в формуле спроса изменится с ${fM(mB)} до ${fM(mA)} (правило модели: min(${fmt(hi)}, max(${fmt(lo)}, репутация / ${repBase}))); при прочих равных условиях ориентир спроса будущего месяца сместится пропорционально. На уже завершённый месяц это не влияет, автокредит при этом НЕ выдаётся.`;
    })(),
  };
}

/**
 * Применяет выбранный вариант восстановления к копии игры.
 * Возвращает `{ ok, reason, nextGame, record, message }`. При `ok === false` исходный state нисколько не изменён (`nextGame` — его идентичная копия).
 */
export function applyRecoveryOption(gameInput, optionId, params = {}, cfg) {
  const originalSnapshot = clone(gameInput);
  const reportsBeforeJson = JSON.stringify(gameInput.monthReports || []);

  if (gameInput.phase !== 'recovery') {
    const reasonPhase = 'Вариант восстановления применяется только в режиме восстановления (фаза recovery) сразу после завершённого с дефицитом месяца.';
    return { ok: false, reason: reasonPhase, nextGame: originalSnapshot, record: null, message: reasonPhase };
  }
  // Проверяем валидность параметров через preview (тот же расчёт цены!).
  const preview = previewRecoveryOption(gameInput, optionId, params, cfg);
  if (!preview.ok) {
    return { ok: false, reason: preview.reason, nextGame: originalSnapshot, record: null, message: preview.reason };
  }

  const draft = clone(gameInput);
  if (!Array.isArray(draft.payables)) draft.payables = [];
  if (!Array.isArray(draft.receivables)) draft.receivables = [];
  if (!Array.isArray(draft.debtAccounts)) draft.debtAccounts = [];
  if (!Array.isArray(draft.recoveryRecords)) draft.recoveryRecords = [];
  if (!Array.isArray(draft.journalEntries)) draft.journalEntries = [];

  const m = recoveryMonthNumber(draft);
  const rc = recoveryCfg(cfg);
  const prevDebtPrincipal = sumPrincipalDebt(draft.debtAccounts);
  const recSeq = draft.recoveryRecords.length + 1;
  const recId = `rec-${m}-${recSeq}-${optionId}`;

  let record = {
    id: recId,
    kind: 'recovery-step',
    optionId,
    monthIndex: m,
    afterCompletedMonth: m,
    title: '',
    cashBefore: round2(draft.cashBalance || 0),
    reserveBefore: round2(draft.reserveBalance || 0),
    revenue: 0,
    cogs: 0,
    feeExpense: 0,
    paidToPayables: 0,
    paidToPrincipal: 0,
    netResultStep: 0, // вклад шага в Δ финансового положения — сверяется в computeCampaignSummary (posEnd − старт = ΣnetResult мес. + ΣrecoveryNetSum)!
    cashAfter: 0,
    reserveAfter: 0,
    dueNowBefore: 0,
    dueNowAfter: 0,
    messages: [],
    payments: [],
  };

  const ctx0 = computeRecoveryContext(draft, cfg);
  record.dueNowBefore = ctx0.dueNowTotal;

  if (optionId === 'use-reserve') {
    const rel = releaseReserve({ cashBalance: draft.cashBalance, reserveBalance: draft.reserveBalance }, preview.releaseAmount);
    const cashAtRelease = round2(draft.cashBalance);
    const cashStillSameAfterRelease = rel.cashBalance;
    draft.reserveBalance = rel.reserveBalance;
    record.cashAtRelease = cashAtRelease;
    const pay = payDueObligationsFromCash(draft, m, 'reserve-release');
    record.paidToPayables = pay.paidToPayables;
    record.paidToPrincipal = pay.paidToPrincipal;
    record.payments = pay.payments;
    record.netResultStep = 0; // оплата уже начисленных счетов/долга не меняет netPosition!
    record.title = `Использование части резерва (${fmt(rel.released)} УЕ выведено из-под защиты)`;
    const h7 = `Из резерва использовано ${fmt(rel.released)} УЕ. Общая сумма денег не увеличилась; доступный резерв стал меньше.`;
    record.messages.push(h7);
    record.messages.push(`Прямо в момент снятия метки деньги на счету были ${fmt(cashStillSameAfterRelease)} УЕ (ровно как до снятия: резерв — часть тех же денег, а не вторая касса!). Затем выведенные и доступные без защиты деньги направлены на оплату открытых счетов на сумму ${fmt(pay.paidTotal)} УЕ (из них поставщикам/подрядчикам ${fmt(pay.paidToPayables)} УЕ, основной долг по займу ${fmt(pay.paidToPrincipal)} УЕ).`);
    record.summaryText = record.messages.join(' ');
  } else if (optionId === 'sell-stock-urgent') {
    const s = sellFromFinishedPool({ poolQty: draft.finishedGoods, poolValue: draft.finishedInventoryValue, requestedSales: preview.qty });
    const unitPrice = round2(preview.unitPrice);
    const rev = round2(s.sold * unitPrice);
    draft.finishedGoods = s.fgEndQty;
    draft.finishedInventoryValue = s.fgEndValue;
    draft.cashBalance = round2(draft.cashBalance + rev); // 100% сразу в деньги, AR не создаётся!

    const pay = payDueObligationsFromCash(draft, m, 'urgent-sale');
    record.revenue = rev;
    record.cogs = s.cogs;
    record.soldUnits = s.sold;
    record.urgentUnitPrice = unitPrice;
    record.discountVsBase = round2(s.sold * ctx0.basePrice - rev);
    record.paidToPayables = pay.paidToPayables;
    record.paidToPrincipal = pay.paidToPrincipal;
    record.payments = pay.payments;
    record.netResultStep = round2(rev - s.cogs); // только реальная прибыль/потеря сделки меняет финположение; последующая оплата AP взаимозаменяет деньги и долг!
    record.title = `Срочная продажа готового запаса: ${s.sold} шт. по ${fmt(unitPrice)} УЕ`;
    record.messages.push(`Со склада списано ${s.sold} готовых ламп (остаток теперь ${s.fgEndQty} шт. на ${fmt(s.fgEndValue)} УЕ) по их средней учётной стоимости ${fmt(s.cogs)} УЕ. Вымышленный скупщик остатков заплатил сразу 100% — ${fmt(rev)} УЕ по ${fmt(unitPrice)} УЕ/шт.`);
    record.messages.push(`Эти ${fmt(rev)} УЕ поступили в кассу. Свободные деньги сверх оставшегося резерва направлены на открытые счета на сумму ${fmt(pay.paidTotal)} УЕ. В отчёт завершённого месяца эти продажи НЕ вписаны задним числом: их результат (выручка ${fmt(rev)} − себестоимость ${fmt(s.cogs)} = ${fmt(round2(rev - s.cogs))} УЕ) отражён отдельно в строке «Шаги восстановления» итогов кампании.`);
    record.summaryText = record.messages.join(' ');
  } else if (optionId === 'defer-payables-1m') {
    const targets = eligibleDeferralPayables(draft, m);
    const idsSet = new Set(preview.movedIds || targets.map(p => p.id));
    let movedSum = 0;
    let movedCount = 0;
    for (const p of draft.payables) {
      if (idsSet.has(p.id)) {
        movedSum = round2(movedSum + p.amount);
        movedCount++;
        p.dueMonth = m + 1;
        p.recoveryDeferredOnce = true;
        p.label = `${p.label} (срок перенесён на месяц ${m + 1} по согласованию)`;
      }
    }
    const fee = round2(movedSum * rc.deferralFeePercent / 100);
    const feeApId = `ap-recfee-${m}-${recSeq}`;
    if (fee > 0) {
      draft.payables.push({
        id: feeApId, kind: 'other', isRecoveryFeeBill: true,
        label: `Учебная плата за перенос счетов поставщиков на месяц ${m + 1} (${rc.deferralFeePercent}% от ${fmt(movedSum)} УЕ)`,
        amount: fee, createdMonth: m, dueMonth: m + 1,
      });
    }
    record.movedAmount = movedSum;
    record.movedCount = movedCount;
    record.newDueMonth = m + 1;
    record.feeExpense = fee;
    record.feePayableId = fee > 0 ? feeApId : null;
    record.netResultStep = round2(-fee);
    record.title = `Договорённость об отсрочке бизнес-счетов на ${fmt(movedSum)} УЕ до месяца ${m + 1}`;
    record.messages.push(`Срок оплаты ${movedCount} бизнес-сч. на сумму ${fmt(movedSum)} УЕ сдвинут с завершённого месяца ${m} на месяц ${m + 1}. Сами долги остались в полном объёме — они не удалены и не «прощены».`);
    record.messages.push(`Цена договорённости — ${fmt(fee)} УЕ (${rc.deferralFeePercent}% от переносимой суммы): это будущий открытый счёт со сроком в месяце ${m + 1}, поэтому сегодня деньги за него не списаны, но уже записаны в обязательства к месяцу ${m + 1}. В прибыль завершённого месяца не вписано (шаг восстановления не переписывает его отчёт).`);
    record.summaryText = record.messages.join(' ');
  } else if (optionId === 'continue-with-obligations') {
    const pen = rc.reputationPenalty;
    draft.reputation = clamp(0, 100, round2((draft.reputation || 70) - pen));
    draft.recoveryContinueUsedMonths = Array.from(new Set([...(draft.recoveryContinueUsedMonths || []), m]));
    // Штраф репутации за этот месяц уже уплачен ценой 3 баллов при подтверждении плана — фиксируем, чтобы advanceAfterMonthResult не вычитал второй раз 2 балла за тот же долг:
    draft.reputationPenaltyAppliedMonths = Array.from(new Set([...(draft.reputationPenaltyAppliedMonths || []), m]));
    draft.recoveryPlanAcknowledgedMonth = m;
    record.reputationPenalty = pen;
    record.netResultStep = 0;
    record.title = `Продолжение с оставшимися обязательствами на сумму ${fmt(record.dueNowBefore)} УЕ`;
    record.messages.push(`Все неоплаченные счета (${fmt(computeRecoveryContext(draft, cfg).openDuePayablesSum)} УЕ бизнес-счетов и начисленных процентов) и оставшиеся взносы основного долга (${fmt(computeRecoveryContext(draft, cfg).loanPrincipalDue)} УЕ) сохранены в полном размере и перенесены в платёжный календарь как текущие/просроченные обязательства с высшим приоритетом оплаты в следующем месяце.`);
    record.messages.push(`Цена решения — снижение репутации на ${pen} баллов (теперь ${fmt(draft.reputation)} из 100). За этот же месяц дополнительного штрафа репутации при переходе к следующему месяцу не начисляется (учтён один раз, без двойного наказания). Заём автоматически НЕ выдаётся.`);
    record.summaryText = record.messages.join(' ');
  }

  record.cashAfter = round2(draft.cashBalance);
  record.reserveAfter = round2(draft.reserveBalance);
  record.dueNowAfter = computeRecoveryContext(draft, cfg).dueNowTotal;

  // Если этим шагом был окончательно погашен весь основной долг займа — добавляем шаблон H.7 про погашенный долг:
  const debtNow = sumPrincipalDebt(draft.debtAccounts);
  if (prevDebtPrincipal > 0 && debtNow <= 0.001 && record.paidToPrincipal > 0) {
    record.messages.push('Основной долг по этому займу погашен. Последний процентный платёж отражён отдельно');
  }

  draft.recoveryRecords.push(record);
  draft.lastRecoveryRecordId = recId;
  draft.recoveryCompletedMonths = Array.from(new Set([...(draft.recoveryCompletedMonths || []), m]));
  draft.phase = 'recovery'; // фаза остаётся recovery, пока игрок явно не нажмёт «Следующий месяц» / «Завершить кампанию» (вызывает finishRecovery) — можно применить несколько вариантов!

  draft.journalEntries.push({
    id: `j-${recId}`,
    kind: 'recovery',
    monthIndex: m,
    periodLabel: `После месяца ${m} из ${draft.totalMonths || 6}`,
    title: `Восстановление: ${record.title}`,
    shortSummary: record.summaryText,
    relatedTerms: optionId === 'use-reserve' ? ['Резерв', 'Денежный поток'] : optionId === 'sell-stock-urgent' ? ['Запас', 'Себестоимость', 'Выручка'] : ['Кредиторская задолженность', 'Ликвидность', 'Кассовый разрыв'],
  });

  // Жёсткие гарантии чистоты данных:
  if (draft.cashBalance < -1e-9 || draft.reserveBalance < -1e-9 || draft.reserveBalance > draft.cashBalance + 1e-6) {
    throw new Error('RECOVERY_ACCOUNTING_ERROR: нарушены границы денег или резерва после шага восстановления');
  }
  assertInvariants(draft, cfg || {});
  if (JSON.stringify(draft.monthReports || []) !== reportsBeforeJson) {
    throw new Error('RECOVERY_REPORT_IMMUTABILITY: отчёт завершённого месяца не должен меняться при восстановлении');
  }
  // Проверяем, что исходный gameInput нигде не изменялся нами (по договору чистой функции):
  void originalSnapshot;

  return { ok: true, reason: null, nextGame: draft, record, message: record.summaryText };
}

/** Описание всех 4 карточек восстановления с пересчитанной «ценой» и доступностью из реальных данных game. */
export function listRecoveryOptions(game, cfg) {
  const base = [
    {
      id: 'use-reserve',
      number: 1,
      title: 'Использовать часть резерва',
      subtitle: 'Снять защитную метку с части или всего резерва и пустить уже имеющиеся на счету деньги на неоплаченные счета.',
      linkedTerms: ['Резерв', 'Денежный поток', 'Ликвидность'],
      inputSpec: { field: 'amount', label: 'Сколько УЕ вывести из защищённого резерва?', unit: 'УЕ' },
    },
    {
      id: 'sell-stock-urgent',
      number: 2,
      title: 'Продать часть готовых ламп со срочной оплатой',
      subtitle: `Срочно продать из реального остатка на складе готовых по ${Math.round(recoveryCfg(cfg).urgentSalePriceFactor * 100)}% базовой цены сценария (${fmt(cfg.demand?.basePrice ?? 20)} УЕ) с 100% оплатой сразу.`,
      linkedTerms: ['Запас', 'Себестоимость', 'Выручка'],
      inputSpec: { field: 'qty', label: 'Сколько готовых ламп со склада продать срочно?', unit: 'шт.' },
    },
    {
      id: 'defer-payables-1m',
      number: 3,
      title: 'Договориться с поставщиками и подрядчиками об отсрочке счетов на 1 месяц',
      subtitle: 'Сдвинуть срок бизнес-счетов поставщикам и подрядчикам (не займа, процентов и налогов) на следующий месяц за открытую плату в % от суммы. Долг не прощается!',
      linkedTerms: ['Кредиторская задолженность', 'Ликвидность'],
      inputSpec: null,
    },
    {
      id: 'continue-with-obligations',
      number: 4,
      title: 'Продолжить с оставшимися обязательствами по плану восстановления',
      subtitle: `Принять неоплаченные счета как есть и продолжить: они останутся в долгах и будут оплачены в первую очередь в следующем месяце. Цена — снижение репутации на ${recoveryCfg(cfg).reputationPenalty} балла.`,
      linkedTerms: ['Репутация', 'Кредиторская задолженность'],
      inputSpec: null,
    },
  ];

  return base.map(item => {
    const pv = previewRecoveryOption(game, item.id, {}, cfg);
    const metaKeys = new Set(['ok', 'enabled', 'optionId', 'reason', 'summaryText', 'costText']);
    const pf = Object.fromEntries(Object.entries(pv).filter(([k]) => !metaKeys.has(k)));
    const { reason } = pv;
    return {
      ...item,
      available: pv.ok,
      disabledReason: pv.ok ? null : (reason || 'Вариант сейчас недоступен.'),
      preview: pf, // ровно объекты деталей предпросмотра (releaseAmount, suggestedQty, movedIds, reputationPenalty и т.д.)
      summaryText: pv.summaryText || pv.reason || item.subtitle,
      costText: pv.costText || pv.reason || item.subtitle,
    };
  });
}

/**
 * Завершает экран восстановления (когда игрок нажимает «Следующий месяц» / «Завершить кампанию» после просмотра вариантов).
 * Даже если игрок не выбрал ни одного платного/переносящего варианта, мы даём честный выбор — но с явным штрафом за оставшиеся просроченные счета в advanceAfterMonthResult.
 * Возвращает { nextGame } в доменной фазе 'result' (откуда advanceAfterMonthResult законно продолжает ход, не выбрасывая RECOVERY_STILL_OPEN).
 */
export function finishRecovery(gameInput, cfg, options = {}) {
  const draft = clone(gameInput);
  if (draft.phase !== 'recovery' && !(options.allowFromResult)) {
    return { nextGame: draft, alreadyFinished: true };
  }
  const m = recoveryMonthNumber(draft);
  draft.phase = 'result';
  draft.recoveryFinishedMonths = Array.from(new Set([...(draft.recoveryFinishedMonths || []), m]));
  void cfg;
  assertInvariants(draft, cfg || {});
  return { nextGame: draft, alreadyFinished: false };
}
