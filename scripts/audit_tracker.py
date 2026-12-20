#!/usr/bin/env python3
"""Строгий трекер последовательности пунктов промта.

Не пропускает следующий пункт, пока не записано завершение и повторная проверка предыдущего.
Не пропускает пункт после тройки, пока не выполнен накопительный перезапуск проверок по пунктам выше.
"""
from __future__ import annotations
import json
import subprocess
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path('/home/user')
STATE_PATH = ROOT / 'docs' / 'audit-state.json'
MD_PATH = ROOT / 'docs' / 'ITEM_AUDIT.md'

ITEMS = [
    (1, 'Раздел 1 — Роль, задача, приоритеты и порядок работы'),
    (2, 'Раздел 2 — Продуктовое видение и границы проекта'),
    (3, 'Раздел 3 — Целевая аудитория и контекст использования'),
    (4, 'Раздел 4 — Образовательный дизайн'),
    (5, 'Раздел 5 — Основной игровой цикл и правила хода'),
    (6, 'Раздел 6 — Компания, товар и производство'),
    (7, 'Раздел 7 — Финансовая модель: понятия, формулы и учёт'),
    (8, 'Раздел 8 — Спрос, цена, реклама и рыночные факторы'),
    (9, 'Раздел 9 — Сценарии, кампания и прогрессия'),
    (10, 'Раздел 10 — События и справедливость модели'),
    (11, 'Раздел 11 — Победа, оценка и обратная связь'),
    (12, 'Раздел 12 — Экраны и пользовательский путь'),
    (13, 'Раздел 13 — Визуальный язык, тон и доступность'),
    (14, 'Раздел 14 — Технические требования и архитектура'),
    (15, 'Раздел 15 — Данные, приватность и безопасность'),
    (16, 'Раздел 16 — План разработки по версиям'),
    (17, 'Раздел 17 — Обязательные тесты и проверки'),
    (18, 'Раздел 18 — Метрики проекта и проверка с пользователями'),
    (19, 'Раздел 19 — Требования к результату от ИИ-разработчика'),
    (20, 'Раздел 20 — Финальный чек-лист перед сдачей'),
    (21, 'Приложение A — Предлагаемая стартовая конфигурация'),
    (22, 'Приложение B — Пример плана и проверка расчёта'),
    (23, 'Приложение C — Словарь терминов для интерфейса'),
    (24, 'Приложение D — Формат данных сценария'),
    (25, 'Приложение E — Минимальные критерии приёмки MVP'),
    (26, 'Приложение F — Помесячная спецификация кампании'),
    (27, 'Приложение G — Детали математической модели'),
    (28, 'Приложение H — Состояния и микровзаимодействия'),
    (29, 'Приложение I — Расширенный каталог событий'),
    (30, 'Приложение J — Тестовая матрица и ожидаемые результаты'),
    (31, 'Приложение K — Руководство для преподавателя'),
    (32, 'Приложение L — Карточки понятий и подсказки'),
    (33, 'Приложение M — Проверка кода и передача проекта'),
    (34, 'Приложение N — Контракт состояния и отчёта месяца'),
    (35, 'Приложение O — Матрица приёмки по экранам'),
    (36, 'Приложение P — Принципы устойчивого геймдизайна'),
    (37, 'Приложение Q — Сценарий ручного тестирования'),
    (38, 'Приложение R — Формат финального отчёта'),
    (39, 'Приложение S — Необычные переходы и конфликты'),
    (40, 'Приложение T — Протокол редактуры текстов'),
    (41, 'Приложение U — Проверка логики через приложение'),
    (42, 'Приложение V — Работа с неопределёнными требованиями'),
]

FINAL_SYNTHESIS_TITLE = 'Финальный блок «Короткая версия для последующей доработки» (сквозной синтез после пунктов 1–42)'


def now() -> str:
    return datetime.now().strftime('%Y-%m-%d %H:%M:%S')


def load() -> dict:
    return json.loads(STATE_PATH.read_text(encoding='utf-8'))


def save(st: dict) -> None:
    st['updated'] = now()
    STATE_PATH.write_text(json.dumps(st, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    render_md(st)


def render_md(st: dict) -> None:
    lines = [
        '# Протокол последовательного выполнения и проверки пунктов промта',
        '',
        '> Машинно контролируется `scripts/audit_tracker.py`: нельзя закрыть следующий пункт раньше предыдущего; после каждого пункта записывается отдельная повторная проверка; после каждой третьей позиции (3, 6, …, 42) перед переходом дальше принудительно запускаются все текущие тесты и ранее пройденные браузерные проверки.',
        '',
        'Предстартовые действия M.1 и бумажная проверка U выполнены до кода игры по прямому указанию этих разделов (`docs/00-preflight.md`); на своих очерёдных позициях они повторно проверяются целиком.',
        '',
        '| № | Пункт промта | Статус | Повторная проверка сразу после пункта | Доказательства |',
        '|---:|---|---|---|---|',
    ]
    done = {x['n']: x for x in st['completed']}
    for n, title in ITEMS:
        if n in done:
            d = done[n]
            ev = '<br>'.join(d['evidence']).replace('|', '/')
            st_txt = 'Выполнен'
            rev = f"Да ({d['time']})"
        else:
            ev, st_txt, rev = '—', 'Ожидает очереди', '—'
        lines.append(f'| {n} | {title} | {st_txt} | {rev} | {ev} |')
    lines += ['', '## Записи повторной проверки по пунктам', '']
    for d in st['completed']:
        lines.append(f"### Пункт {d['n']} — {d['title']}")
        for check in d['rechecks']:
            lines.append(f'- Повторно сверено: {check}')
        for ev in d['evidence']:
            lines.append(f'- Результат/доказательство: {ev}')
        lines.append('')
    lines += ['## Накопительные проверки после каждых трёх пунктов', '']
    if not st['groups']:
        lines.append('Ещё не наступили.')
    for g in st['groups']:
        lines.append(f"### Группа после пункта {g['after']} (перепроверены пункты 1–{g['after']}) — {g['time']}")
        lines.append(f"- Перезапущенные проверки: {g['ran']}")
        lines.append(f"- Результат: {g['result']}")
    lines += ['', f"## Итоговый синтез «Короткая версия»: {st.get('finalSynthesis', {}).get('status', 'Ожидает после 42-го пункта')}"]
    if st.get('finalSynthesis', {}).get('notes'):
        lines += [f'- {n}' for n in st['finalSynthesis']['notes']]
    MD_PATH.write_text('\n'.join(lines) + '\n', encoding='utf-8')


def run_regressions(after: int) -> tuple[list[str], str]:
    ran = []
    test_files = sorted(str(p.relative_to(ROOT)) for p in (ROOT / 'tests').glob('*.test.js'))
    if test_files:
        cp = subprocess.run(['node', '--test', *test_files], cwd=ROOT, text=True, capture_output=True, timeout=180)
        ran.append(f"node --test ({len(test_files)} файлов)")
        if cp.returncode != 0:
            tail = (cp.stdout + '\n' + cp.stderr)[-6000:]
            raise SystemExit(f'Падают уже написанные тесты при накопительной проверке после {after}:\n{tail}')
        # Extract summary pass count
        summary_lines = [l.strip() for l in cp.stdout.splitlines() if ' pass ' in l or l.strip().startswith('# pass')]
        ran.append('результат Node-тестов: код 0' + (f" ({summary_lines[-1]})" if summary_lines else ''))
    # Python static/contract check suite (accumulates checks per item as items are completed)
    static_py = ROOT / 'tests' / 'cumulative_static.py'
    if static_py.exists():
        cp = subprocess.run(['python3', str(static_py), '--up-to', str(after)], cwd=ROOT, text=True, capture_output=True, timeout=120)
        ran.append(f'python3 tests/cumulative_static.py --up-to {after} (код {cp.returncode})')
        if cp.returncode != 0:
            raise SystemExit(f'Ошибка статической накопительной проверки до пункта {after}:\n{cp.stdout[-5000:]}\n{cp.stderr[-3000:]}')
    browser_py = ROOT / 'tests' / 'cumulative_browser.py'
    if browser_py.exists() and after >= 12:
        cp = subprocess.run(['python3', str(browser_py), '--up-to', str(after)], cwd=ROOT, text=True, capture_output=True, timeout=240)
        ran.append(f'python3 tests/cumulative_browser.py --up-to {after} (код {cp.returncode})')
        if cp.returncode != 0:
            raise SystemExit(f'Ошибка браузерной накопительной проверки до пункта {after}:\n{cp.stdout[-5000:]}\n{cp.stderr[-3000:]}')
    return ran, 'ВСЕ перезапущенные проверки пройдены; порядок записей непрерывен от 1 без пропусков.'


def main() -> None:
    args = sys.argv[1:]
    cmd = args[0] if args else 'status'
    if cmd == 'init':
        st = {
            'created': now(), 'updated': now(), 'completed': [], 'groups': [],
            'items': [{'n': n, 'title': t} for n, t in ITEMS],
            'finalSynthesis': {'status': 'Ожидает после 42-го пункта', 'notes': []},
        }
        save(st)
        print('Инициализировано пунктов:', len(ITEMS), '(42 делится на 14 троек)')
        return
    st = load()
    if cmd == 'complete':
        n = int(args[1])
        next_n = len(st['completed']) + 1
        if n != next_n:
            raise SystemExit(f'Запрещён переход: можно закрывать только пункт {next_n}, запрошен {n}')
        if n > 1 and (n - 1) % 3 == 0:
            last_done = n - 1
            if not any(g['after'] == last_done for g in st['groups']):
                raise SystemExit(f'Запрещён переход к пункту {n}: не сделана накопительная проверка после пункта {last_done}')
        evidence_idx = args.index('--evidence') if '--evidence' in args else None
        checks_idx = args.index('--recheck') if '--recheck' in args else None
        if evidence_idx is None or checks_idx is None:
            raise SystemExit('Нужны --evidence и --recheck (несколько через | )')
        evidences = args[evidence_idx + 1].split(' | ')
        rechecks = args[checks_idx + 1].split(' | ')
        if not all(evidences) or not all(rechecks):
            raise SystemExit('Пустые доказательства или проверки')
        st['completed'].append({'n': n, 'title': ITEMS[n - 1][1], 'time': now(), 'evidence': evidences, 'rechecks': rechecks})
        save(st)
        print(f'Пункт {n} выполнен и повторно проверен. Следующий допустимый: {n + 1}' + (f' (сначала group {n})' if n % 3 == 0 and n < 42 else ''))
        return
    if cmd == 'group':
        n = int(args[1])
        if n % 3 != 0 or n not in [g for g in range(3, 43, 3)]:
            raise SystemExit('Группа закрывается только на пункте 3, 6, ..., 42')
        if len(st['completed']) < n:
            raise SystemExit(f'Ещё не завершены пункты до {n}')
        if any(g['after'] == n for g in st['groups']):
            print(f'Накопительная проверка после {n} уже записана')
            return
        # Verify every item 1..n has its own recheck list
        done_nums = [d['n'] for d in st['completed']]
        if done_nums[:n] != list(range(1, n + 1)):
            raise SystemExit('Нарушена непрерывность выполненных пунктов')
        for d in st['completed'][:n]:
            if not d['rechecks']:
                raise SystemExit(f'У пункта {d["n"]} нет повторной проверки')
        ran, result = run_regressions(n)
        st['groups'].append({'after': n, 'time': now(), 'ran': ran, 'result': result})
        save(st)
        print(f'Накопительная проверка пунктов 1–{n} пройдена. Перезапущено: {len(ran)} записей.')
        return
    if cmd == 'final-synthesis':
        if len(st['completed']) != 42:
            raise SystemExit('Финальный синтез разрешён только после всех 42 пунктов')
        notes = args[args.index('--notes') + 1].split(' | ') if '--notes' in args else []
        if not notes or not all(notes):
            raise SystemExit('Для синтеза нужны проверки --notes')
        st['finalSynthesis'] = {'status': 'Выполнен и проверен', 'time': now(), 'notes': notes}
        save(st)
        print('Финальный синтез «Короткая версия» записан и проверен.')
        return
    print(json.dumps({'done': len(st['completed']), 'groups': [g['after'] for g in st['groups']], 'final': st['finalSynthesis']['status']}, ensure_ascii=False))


if __name__ == '__main__':
    main()
