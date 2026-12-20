// @ts-check
/**
 * Проверяемые инварианты G.2 после каждого хода и шага восстановления.
 */
import { sumReceivables, sumPayables, sumPrincipalDebt } from './finance.js';

/**
 * Возвращает список нарушений (пустой массив = все инварианты соблюдены).
 * @param {object} g — игровое состояние (nextState)
 * @param {object} cfg — конфигурация сценария
 * @returns {string[]}
 */
export function checkInvariants(g, cfg = {}) {
  const problems = [];
  const moneyFields = ['cashBalance', 'reserveBalance', 'rawInventoryValue', 'finishedInventoryValue'];
  for (const k of moneyFields) {
    if (!Number.isFinite(g[k])) problems.push(`${k} не является конечным числом`);
    else if (g[k] < -1e-9) problems.push(`${k} отрицательное (${g[k]})`);
  }
  if (Number.isFinite(g.cashBalance) && Number.isFinite(g.reserveBalance) && g.reserveBalance > g.cashBalance + 1e-6) {
    problems.push(`резерв (${g.reserveBalance}) больше денег (${g.cashBalance})`);
  }
  for (const k of ['rawMaterials', 'finishedGoods', 'trainingLevel', 'monthIndex']) {
    if (!Number.isInteger(g[k]) || g[k] < 0) problems.push(`${k} должен быть неотрицательным целым числом (сейчас ${g[k]})`);
  }
  if (typeof g.totalMonths === 'number' && g.monthIndex > g.totalMonths) {
    problems.push(`monthIndex (${g.monthIndex}) превысил totalMonths (${g.totalMonths})`);
  }
  for (const k of ['qualityScore', 'equipmentCondition', 'reputation']) {
    if (!Number.isFinite(g[k]) || g[k] < 0 || g[k] > 100) problems.push(`${k} вне диапазона 0..100 (${g[k]})`);
  }
  if (g.rawMaterials === 0 && Math.abs(g.rawInventoryValue) > 0.0001) {
    problems.push('сырья 0, но стоимость сырья не 0');
  }
  if (g.finishedGoods === 0 && Math.abs(g.finishedInventoryValue) > 0.0001) {
    problems.push('готовых ламп 0, но их стоимость не 0');
  }
  if (!Array.isArray(g.receivables)) {
    problems.push('receivables не массив');
  } else {
    for (const r of g.receivables) {
      if (!Number.isFinite(r.amount) || r.amount <= 0) problems.push(`некорректная сумма открытого счёта клиента ${r.id}: ${r.amount}`);
      if (!Number.isInteger(r.dueMonth) || r.dueMonth < 1) problems.push(`неверный срок счёта клиента ${r.id}`);
    }
  }
  if (!Array.isArray(g.payables)) {
    problems.push('payables не массив');
  } else {
    for (const p of g.payables) {
      if (!Number.isFinite(p.amount) || p.amount <= 0) problems.push(`некорректная сумма открытого счёта к оплате ${p.id}: ${p.amount}`);
      if (!Number.isInteger(p.dueMonth)) problems.push(`неверный срок счёта поставщику ${p.id}`);
    }
  }
  if (!Array.isArray(g.debtAccounts)) {
    problems.push('debtAccounts не массив');
  } else {
    for (const acc of g.debtAccounts) {
      if (!Array.isArray(acc.installments)) {
        problems.push(`займ ${acc.id} без графика installments`);
        continue;
      }
      const sumRem = Math.round(acc.installments.reduce((s, it) => s + Math.max(0, it.plannedPrincipal - it.principalPaid), 0) * 100) / 100;
      if (Math.abs(sumRem - acc.principalRemaining) > 0.011) {
        problems.push(`principalRemaining займа ${acc.id} (${acc.principalRemaining}) не сходится с суммой графика (${sumRem})`);
      }
      for (const it of acc.installments) {
        if (it.principalPaid < -1e-9 || it.principalPaid > it.plannedPrincipal + 0.011) {
          problems.push(`погашение основного долга превышает часть графика в займе ${acc.id}`);
        }
      }
    }
  }
  // Уникальность ID открытых счетов и обработанных транзакций
  const ids = new Set();
  for (const list of [g.receivables || [], g.payables || []]) {
    for (const item of list) {
      if (ids.has(item.id)) problems.push(`повторяющийся ID счёта ${item.id}`);
      ids.add(item.id);
    }
  }
  if (Array.isArray(g.processedTransactionIds)) {
    const seen = new Set();
    for (const id of g.processedTransactionIds) {
      if (seen.has(id)) problems.push(`ID транзакции обработан дважды: ${id}`);
      seen.add(id);
    }
  }
  if (sumReceivables(g.receivables) < 0 || sumPayables(g.payables) < 0 || sumPrincipalDebt(g.debtAccounts) < 0) {
    problems.push('отрицательный итог задолженности');
  }
  if (Array.isArray(g.monthReports)) {
    const months = new Set();
    for (const r of g.monthReports) {
      const mi = r && r.input ? r.input.monthIndex : (r ? r.monthIndex : undefined);
      if (!Number.isInteger(mi)) problems.push('в monthReports отчёт без номера месяца input.monthIndex');
      else if (months.has(mi)) problems.push(`в monthReports два отчёта за месяц ${mi}`);
      if (mi !== undefined) months.add(mi);
    }
  }
  if (g.phase !== undefined && !['overview', 'planning', 'result', 'recovery', 'campaign-summary'].includes(g.phase)) {
    problems.push(`недопустимая доменная фаза game.phase: ${g.phase}`);
  }
  if (cfg.paymentTerms && typeof cfg.paymentTerms.immediateShare === 'number') {
    const share = cfg.paymentTerms.immediateShare;
    if (share < 0 || share > 1) problems.push('доля моментальной оплаты вне [0, 1]');
  }
  return problems;
}

/**
 * Проверяет инварианты и выбрасывает ошибку с понятным техническим кодом при нарушении.
 * Это исключение перехватывается внешним контроллером — игрок не видит stack trace.
 */
export function assertInvariants(g, cfg = {}) {
  const problems = checkInvariants(g, cfg);
  if (problems.length > 0) {
    const err = new Error('INVARIANT_VIOLATION: ' + problems.join('; '));
    err.code = 'INVARIANT_VIOLATION';
    err.details = problems;
    throw err;
  }
  return true;
}
