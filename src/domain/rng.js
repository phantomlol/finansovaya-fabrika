// @ts-check
/**
 * Детерминированный генератор псевдослучайных значений без состояния (seed + step).
 * Нигде в домене не используется Math.random(): результат зависит только от входных целых чисел.
 * Поэтому рендер, сохранение, открытие справки и «Что если?» не тратят и не меняют «удачу».
 */

/**
 * Хэширование трёх целых чисел в целое беззнаковое 32-битное значение (вариант хеш-функции Murmur3).
 * @param {number} seed
 * @param {number} step
 * @param {number} salt
 * @returns {number}
 */
export function hashTriple(seed, step, salt) {
  let h = (Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((step | 0) + 0x7f4a7c15, 0xc2b2ae35) ^ Math.imul((salt | 0) + 0x27d4eb2f, 0x165667b1)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Детерминированное число в [0, 1).
 * @param {number} rngSeed
 * @param {number} rngStep
 * @param {number} [salt] — канал (например 101 для спроса) — одинаковые введённые условия дают одинаковый шум.
 */
export function drawUnitFloat(rngSeed, rngStep, salt = 101) {
  return hashTriple(rngSeed, rngStep, salt) / 4294967296;
}

/**
 * Детерминированная перестановка индексов массива (Фишер — Йейтс от seed) — чистая функция.
 * Используется один раз при создании партии «Испытание на устойчивость» известного набора рисков.
 * @param {number} length
 * @param {number} seed
 * @returns {number[]}
 */
export function deterministicShuffleIndices(length, seed) {
  const arr = Array.from({ length }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = hashTriple(seed, i, 777) % (i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}
