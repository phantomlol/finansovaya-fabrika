// @ts-check
/**
 * Баррель сценарного слоя (раздел 9 мастер-промта «Сценарии, кампания и прогрессия»).
 *
 * Реэкспортирует все публичные функции, константы и спецификации семи модулей `src/scenarios/`:
 * - `baseConfig.js` — базовый сценарный контракт `createBaseConfig`;
 * - `validateScenario.js` — проверка и валидация `scenarioConfig` (`validateScenario`, `assertValidScenario`);
 * - `events.js` — каталоги карт событий режимов и песочницы (31 карта-шаблон, включая 6 рисков испытания);
 * - `modes.js` — три режима кампании (`tutorial`, `standard`, `challenge`): правила, карточки режима и создание партии;
 * - `sandbox.js` — песочница (§9.3): 9 настраиваемых полей, диапазоны, валидация, сброс, конфиг и игра;
 * - `tutorial.js` — последовательный обучающий режим (§9.1): 6 шагов, гид, подсказки, отмена ввода черновика;
 * - `campaign.js` — 6 этапов кампании (§9.2), экраны и вопросы Приложения F (F.1–F.7), правила балансировки (F.8 —
 *   проверяются тестами и рантайм-моделью), многомерный разбор испытания (§9.4) и 4 исхода завершения (§9.5).
 *
 * Порядок рисков «Испытания на устойчивость» считает функция `buildChallengeOrder` из домена
 * (`src/domain/resolveMonth.js`), которую `modes.js` вызывает один раз при создании партии.
 */

export * from './baseConfig.js';
export * from './validateScenario.js';
export * from './events.js';
export * from './modes.js';
export * from './sandbox.js';
export * from './tutorial.js';
export * from './campaign.js';

// `modes.js` реэкспортирует ту же самую функцию `validateScenario` из `validateScenario.js`.
// Явный реэкспорт гарантирует однозначное наличие имени в барреле и предотвращает потерю символа при будущих правках.
export { validateScenario } from './validateScenario.js';
