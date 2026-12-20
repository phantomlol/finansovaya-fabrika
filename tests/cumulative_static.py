#!/usr/bin/env python3
"""Накопительные проверки артефактов уже завершённых пунктов."""
from __future__ import annotations
import argparse
import json
from pathlib import Path

ROOT = Path('/home/user')

def require(cond: bool, msg: str) -> None:
    if not cond:
        raise SystemExit('CHECK FAILED: ' + msg)

def read(rel: str) -> str:
    p = ROOT / rel
    require(p.is_file(), f'нет файла {rel}')
    return p.read_text(encoding='utf-8')

def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--up-to', type=int, required=True)
    args = ap.parse_args()
    up = args.up_to
    st = json.loads((ROOT / 'docs' / 'audit-state.json').read_text(encoding='utf-8'))
    require([d['n'] for d in st['completed']] == list(range(1, len(st['completed']) + 1)), 'непрерывный порядок пунктов')
    require(len(st['completed']) >= min(up, 42), f'завершены пункты до {up}')
    for d in st['completed']:
        require(len(d['rechecks']) >= 1 and len(d['evidence']) >= 1, f'повторная проверка пункта {d["n"]} записана')
    for g in range(3, up, 3):
        require(any(x['after'] == g for x in st['groups']), f'накопительная группа после {g} записана')
    # preflight always verified
    pre = read('docs/00-preflight.md')
    require('localStorage' in pre and '14' in pre and 'stule.css' in pre, 'preflight содержит окружение, 14 состояний и stule.css')

    spec = (ROOT / 'docs' / 'SPECIFICATION.md').read_text(encoding='utf-8') if (ROOT / 'docs' / 'SPECIFICATION.md').exists() else ''
    if up >= 1:
        for s in ['Финансовая фабрика: от идеи до устойчивого бизнеса', 'Этап А', 'Этап Б', 'Этап В', 'Этап Г', 'Этап Д', 'Этап Е', 'арифметическая и логическая корректность']:
            require(s.lower() in spec.lower(), f'раздел 1 спецификации: {s}')
    if up >= 2:
        for s in ['Производи с умом. Считай деньги. Переживи неожиданный месяц.', 'Люмен', 'условных единиц', 'не является финансовой, инвестиционной, юридической, бухгалтерской или налоговой консультацией', 'Криптовалюты'.lower()]:
            require(s.lower() in spec.lower(), f'раздел 2 спецификации: {s}')
        require('криптовалют' in spec.lower(), 'нет криптовалют в MVP')
    if up >= 3:
        for s in ['14–18', 'Новичок', 'Любознательный стратег', 'Преподаватель', 'Обучение', 'Стандарт', 'Испытание']:
            require(s in spec, f'раздел 3 спецификации: {s}')
    model = (ROOT / 'docs' / 'MODEL_SPEC.md').read_text(encoding='utf-8') if (ROOT / 'docs' / 'MODEL_SPEC.md').exists() else ''
    if up >= 4:
        for s in ['14', 'Люмен', 'качеств', 'резерв']:
            require(s.lower() in spec.lower(), f'раздел 4 спецификации (содержательный маркер): {s}')
        require('## Пункт 4.' in spec, 'в SPECIFICATION.md записан Пункт 4 (образовательный дизайн)')
    if up >= 5:
        require('## Пункт 5.' in spec, 'в SPECIFICATION.md записан Пункт 5 (основной игровой цикл)')
        for s in ['plan-review', 'month-result', 'Восстановление', 'Финансовое положение', '85%']:
            require(s in spec, f'раздел 5 спецификации: {s}')
    if up >= 6:
        require('6.2' in model and 'MODEL_SPEC.md' in spec, 'пункт 6 (производство и 6.2) записан в связанном MODEL_SPEC.md и упомянут в SPEC')
        for s in ['materialPerLamp', 'fixedCostMonthly', 'directCostPerStarted']:
            require(s in model or s in spec, f'модель производства содержит параметр {s}')
    if up >= 7:
        require('Пункт 7.' in model and 'средневзвешенн' in model.lower(), 'пункт 7 (финансы, средневзвешенный метод) записан в MODEL_SPEC.md')
        for s in ['кредиторская задолженность', 'Основной долг', 'COGS']:
            require(s.lower() in model.lower(), f'раздел 7 модели: {s}')
    if up >= 8:
        require('## Пункт 8. Спрос, цена, реклама и рыночные факторы' in model, 'в MODEL_SPEC.md записан Пункт 8')
        require('docs/MODEL_SPEC.md' in spec and 'Пункт 8' in spec, 'SPECIFICATION.md явно связывает с разделом «Пункт 8» модели')
        for s in ['Как рассчитан прогноз?', 'Что если?', 'продать больше', '0,55', '1,45', '1,25', 'price-below-cost', 'price-low-fixed-coverage', 'price-below-min-limit', 'simulatePriceDiscounts', 'computeDemandDeviationFacts']:
            require(s.lower() in model.lower(), f'раздел 8 модели: {s}')
        # Реальные доменные модули пункта 8 существуют и содержат экспорты функций:
        dm = read('src/domain/demand.js')
        di = read('src/domain/demandInsight.js')
        for fn in ['computeDemandForecast', 'priceMultiplier', 'qualityMultiplier', 'advertisingMultiplier', 'reputationMultiplier', 'computeDemandDeviationFacts']:
            require(f'export function {fn}' in dm, f'demand.js экспортирует {fn}')
        for fn in ['explainHowDemandCalculated', 'simulatePriceDiscounts', 'estimateDemandSensitivityToPrice']:
            require(f'export function {fn}' in di, f'demandInsight.js экспортирует {fn}')
    if up >= 9:
        require('## Пункт 9. Сценарии, кампания и прогрессия' in spec, 'в SPECIFICATION.md записан Пункт 9')
        for s in ['9.1. Обучающий режим', '9.2. Кампания из шести этапов', '9.3. Песочница', '9.4. Испытание на устойчивость', '9.5. Условия завершения кампании',
                  'Первая партия', 'Не всё продано', 'Клиент платит позже', 'Резерв или расширение', 'Кредит и планы', 'Устойчивый бизнес',
                  'Остаток на складе', 'Клиент оплатит позже', 'Резерв или рост', 'График кредита', 'Устойчивая мастерская',
                  'устойчивая мастерская', 'рост с повышенным риском', 'нужен план восстановления', 'прибыль есть, ликвидность уязвима',
                  'стабильные платежи, умеренный рост', 'высокий рост с большей чувствительностью к задержкам', 'низкая ликвидность при хорошем спросе',
                  'F.1', 'F.2', 'F.3', 'F.4', 'F.5', 'F.6', 'F.7', 'F.8',
                  'Осторожная', 'Умеренная', 'Более рискованная', 'initialRawKits', 'baseDemand', 'materialPrice', 'paymentDelayMonths', 'rentMonthly', 'eventsMode',
                  'buildChallengeEvaluation', 'buildChallengeReflectionItem', 'computeCampaignOutcome', 'buildSandboxEventsByMonth', 'getStage6DependenceIndicators']:
            require(s in spec, f'раздел 9 спецификации содержит маркер {s}')

        scen_files = {
            'src/scenarios/baseConfig.js': ['createBaseConfig'],
            'src/scenarios/validateScenario.js': ['validateScenario', 'assertValidScenario'],
            'src/scenarios/events.js': ['getTutorialEventsByMonth', 'getStandardEventsByMonth', 'getChallengeRisks', 'getSandboxEventCatalog'],
            'src/scenarios/modes.js': ['CAMPAIGN_MODE_KEYS', 'createCampaignModeConfig', 'createCampaignGame', 'getScenarioCardInfo'],
            'src/scenarios/sandbox.js': ['SANDBOX_FIELD_SPECS', 'SANDBOX_DEFAULTS', 'buildSandboxConfig', 'createSandboxGame', 'validateSandboxSettings', 'validateSandboxCompanyLabel', 'resetSandboxSettingsToDefaults', 'buildSandboxEventsByMonth'],
            'src/scenarios/tutorial.js': ['TUTORIAL_STEPS', 'createTutorialGuide', 'getVisibleTutorialHints', 'openTutorialHelp', 'beginTutorialDraftEdit'],
            'src/scenarios/campaign.js': ['getCampaignStages', 'computeCampaignOutcome', 'buildChallengeEvaluation', 'buildChallengeReflectionItem', 'buildWelcomeScreen'],
        }
        for rel, fns in scen_files.items():
            src = read(rel)
            for fn in fns:
                require(f'export function {fn}' in src or f'export const {fn}' in src, f'{rel} экспортирует {fn}')
            sl = src.lower()
            for bad_word in ['поражение', 'проигрыш', 'проиграл']:
                require(bad_word not in sl, f'{rel} не использует запрещённую бинарную лексику ({bad_word})')
        idx_src = read('src/scenarios/index.js')
        for m in ['baseConfig', 'validateScenario', 'events', 'modes', 'sandbox', 'tutorial', 'campaign']:
            require(f"from './{m}.js'" in idx_src, f'index.js реэкспортирует {m}.js')

        st_js = read('tests/scenarios.test.js')
        for s in ['node:test', 'playFullCampaign', 'F.8', 'Осторожная', 'Умеренная', 'Более рискованная', 'use-reserve', 'paper-sequences.json']:
            require(s in st_js, f'tests/scenarios.test.js содержит {s}')
        require('поражение' not in st_js and 'проигрыш' not in st_js, 'в тесте сценариев литералы стоп-слов не продублированы')
    print(f'cumulative_static OK: пункты 1–{up} учтены и проверены доступные артефакты.')

if __name__ == '__main__':
    main()
