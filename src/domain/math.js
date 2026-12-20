// @ts-check
/**
 * Детерминированные математические примитивы домена.
 * Ни одна функция не обращается к DOM, времени системы, сети или Math.random().
 */

/**
 * Ограничивает значение интервалом [lo, hi].
 * @param {number} lo
 * @param {number} hi
 * @param {number} value
 * @returns {number}
 */
export function clamp(lo, hi, value) {
  if (!Number.isFinite(value)) return lo;
  return Math.min(hi, Math.max(lo, value));
}

/**
 * Денежное округление G.3 до 2 знаков (сотых УЕ) с округлением половин от нуля вверх.
 * Симметрично для положительных и отрицательных величин, детерминировано.
 * @param {number} value
 * @returns {number}
 */
export function round2(value) {
  if (!Number.isFinite(value)) return 0;
  const scaled = Math.abs(value) * 100;
  const r = Math.sign(value) * Math.round(scaled + 1e-9) / 100;
  return r === 0 ? 0 : r; // защита от −0 (ни «−0 УЕ» на экране, ни путаницы в строгих сравнениях)
}

/**
 * Округление до целого по правилу Math.round для положительных чисел (0,5 → 1).
 * Используется для штук (ламп, комплектов), чтобы бумажная модель и JS совпадали.
 * @param {number} value
 * @returns {number}
 */
export function roundIntHalfUp(value) {
  return Math.sign(value) * Math.floor(Math.abs(value) + 0.5);
}

/**
 * Приводит число, вычисленное через сложение дробей, к точному значению с 2 знаками.
 * Внутри движка денежные суммы хранятся с точностью до 0,01 УЕ.
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
export function addMoney(a, b) {
  return round2(round2(a) + round2(b));
}

/**
 * Разница денежных сумм с защитой от погрешности float.
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
export function subMoney(a, b) {
  return round2(round2(a) - round2(b));
}

/**
 * Глубокая копия данных модели (простые объекты, массивы, числа, строки, null).
 * Используется для защиты входного состояния game и неизменяемых отчётов от побочных мутаций.
 * @param {*} value
 * @returns {*}
 */
export function clone(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value));
}
