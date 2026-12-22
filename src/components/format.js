// @ts-check
/**
 * Единые форматтеры текста и чисел интерфейса «Финансовая фабрика».
 * Число и единица измерения соединяются неразрывным пробелом (U+00A0), чтобы «УЕ» не переносилась отдельно.
 */

const NBSP = '\u00A0';

/** Безопасное HTML-экранирование любого значения (null → пустая строка, никогда не печатает литерал неопределённости). */
export function esc(value) {
  if (value === null || value === void 0) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Очищает простую markdown-разметку из текстов движка (`код`, **жирный**, *курсив*) для аккуратного чистого UI. */
export function cleanMd(text) {
  if (text === null || text === void 0) return '';
  return String(text)
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Число с русской группировкой тысяч и запятой в дробной части (до 2 знаков по умолчанию). */
export function fmtNum(value, decimals = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const d = Math.min(4, Math.max(0, Math.trunc(decimals)));
  const absRounded = d === 0 ? Math.floor(Math.abs(n) + 0.5) : Math.round(Math.abs(n) * Math.pow(10, d)) / Math.pow(10, d);
  let fixed = absRounded.toFixed(d);
  if (fixed.includes('.')) {
    fixed = fixed.replace(/0+$/, '').replace(/\.$/, '');
  }
  const parts = fixed.split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  const sign = n < -Math.pow(10, -d) / 2 ? '−' : '';
  return sign + (parts.length > 1 ? `${parts[0]},${parts[1]}` : parts[0]);
}

/** Деньги в УЕ в одном неразрывном фрагменте: «12 450 УЕ» или «−240 УЕ». */
export function fmtUE(value) {
  return `${fmtNum(value, 2)}${NBSP}УЕ`;
}

/** Денежный HTML-фрагмент с классом табличных цифр и запретом переноса перед единицей. */
export function money(value, extraClass = '') {
  return `<span class="num money${extraClass ? ' ' + esc(extraClass) : ''}">${esc(fmtUE(value))}</span>`;
}

/** Денежная величина со знаком «+» для положительных значений. */
export function fmtSignedUE(value) {
  const n = Number(value) || 0;
  if (Math.abs(n) < 0.005) return `0${NBSP}УЕ`;
  return `${n > 0 ? '+' : ''}${fmtUE(n)}`;
}

/** Подпись процентов: 4,9 % (неразрывный пробел перед знаком процента). */
export function fmtPct(value, decimals = 1) {
  return `${fmtNum(value, decimals)}${NBSP}%`;
}

/** Приводит строки движка (где встречаются « УЕ» обычным пробелом) к неразрывному виду и экранирует. */
export function escKeepUnit(text) {
  if (text === null || text === void 0) return '';
  return esc(String(text)).replace(/ УЕ/g, `${NBSP}УЕ`).replace(/ %/g, `${NBSP}%`);
}

/** Значение ячейки план/факт из отчёта движка (число или строка). */
export function fmtCellValue(v) {
  if (v === null || v === void 0) return '—';
  if (typeof v === 'number') return fmtNum(v, 2);
  return String(v);
}

/**
 * Строгое правило без потери промежуточного ввода:
 * живой пересчёт simulateMonth запускается только если все 5 числовых полей плана содержат законченное число
 * (по парсеру движка parseNumberInput статус 'valid' — включая явно введённый 0, чтобы игрок видел последствие числа!).
 * Пустая строка, одиночный минус или буквы → возвращает список таких полей и НЕ подменяет их нулём.
 */
export function draftNumericValidity(rawDraft, parser) {
  const fields = ['price', 'production', 'purchaseRaw', 'ads', 'desiredReserve'];
  const bad = [];
  for (const f of fields) {
    const raw = rawDraft ? rawDraft[f] : '';
    const r = parser ? parser(raw) : null;
    const ok = r ? r.status === 'valid' : (raw !== '' && Number.isFinite(Number(String(raw).replace(',', '.'))));
    if (!ok) {
      bad.push({
        field: f,
        reason: r ? r.status : 'invalid',
        message: r ? r.message : 'Введите число',
      });
    }
  }
  return { ok: bad.length === 0, badFields: bad.map(b => b.field), badDetails: bad };
}

/** Собирает из строк черновика чистый числовой план для функций движка (simulateMonth, validatePlanStructure, executeMonth). */
export function buildNumericPlan(rawDraft) {
  const num = (v, fallback = 0) => {
    if (v === '' || v === null || v === undefined) return '';
    const cleaned = String(v).replace(/[\s\u00A0\u202F]/g, '').replace(',', '.');
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return String(v);
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : fallback;
  };
  const eventOption = (rawDraft.eventOption && typeof rawDraft.eventOption === 'object')
    ? { ...rawDraft.eventOption }
    : (rawDraft.eventOption ?? null);
  return {
    price: num(rawDraft.price, 20),
    production: num(rawDraft.production, 60),
    purchaseRaw: num(rawDraft.purchaseRaw, 40),
    ads: num(rawDraft.ads, 0),
    desiredReserve: num(rawDraft.desiredReserve, 300),
    maintenance: rawDraft.maintenance === '' || rawDraft.maintenance === undefined ? 0 : Number(rawDraft.maintenance) || 0,
    training: rawDraft.training === '' || rawDraft.training === undefined ? 0 : Number(rawDraft.training) || 0,
    takeLoan: Boolean(rawDraft.takeLoan),
    eventOption,
    supplierPaymentChoice: rawDraft.supplierPaymentChoice === 'credit-1m' ? 'credit-1m' : 'immediate',
  };
}

/** Склонение простых существительных в нужном количестве (лампа, комплект). */
export function plural(n, one, few, many) {
  const k = Math.abs(Math.round(Number(n) || 0)) % 100;
  const k1 = k % 10;
  if (k > 10 && k < 20) return many;
  if (k1 > 1 && k1 < 5) return few;
  if (k1 === 1) return one;
  return many;
}
