"""Check the exact identities of external #1071 cases in the Studio JUnit report."""
import json
import sys
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from pathlib import Path

ACQUIRE = 'Отдельный опыт'
ARCHIVE = 'Архив измерений'
BINARY = 'Эталонная сборка и исходные данные'
# List only external gates. The three source-only checks must run in normal CI.
EXTERNAL = {
    'arduino-tt-composed-terrain-seams.spec.ts': {
        'acquires the one composed-terrain real Arduino powered and LOW native pair': (
            ACQUIRE, 'TT_TERRAIN_NATIVE',
            'Составная трасса TT', 'Старый запуск закрыт в коде. Зафиксирован FAIL в четырёх интервалах на стыках.',
        ),
        'acquires the one exterior-union real Arduino powered and LOW native pair': (
            ACQUIRE, 'TT_UNION_NATIVE',
            'Первый запуск объединённой трассы', 'Исполнение остановилось до первого шага. Повтор явно запрещён.',
        ),
        'acquires the one controlled-recovery exterior-union real Arduino powered and LOW native pair': (
            ACQUIRE, 'TT_UNION_RECOVERY_NATIVE',
            'Восстановление трассы', 'Попытка использована. Сохраняется физический FAIL.',
        ),
        'pins and revalidates the actual first zero-step error and cleanup receipt before recovery without native': (
            ARCHIVE, 'TT_UNION_RECOVERY_PRIOR_RAW TT_UNION_RECOVERY_ARCHIVED_SPEC',
            'Очистка после нулевого шага', 'Журнал первой попытки, пустой bin и архивный исходник до восстановления.',
        ),
        'checks exact AOT assets without importing engine': (
            BINARY, 'TT_TERRAIN_ENGINE TT_TERRAIN_LICENSE',
            'Трасса, сборка AOT', 'Нужны JS, WASM, типы, лицензия и оба протокола сборки и браузера.',
        ),
        'links full immutable old raw to independently regenerated pure replay without importing old test/engine': (
            ARCHIVE, 'TT_TERRAIN_PRIOR_RAW TT_TERRAIN_PRIOR_REPLAY',
            'Толчок мяча, архив', 'Оба файла sphere-push, независимый отчёт и исходный проверяющий скрипт.',
        ),
        'independently decodes the entire old40180 pair and all eight prospective negatives without native or oldspec import': (
            ARCHIVE, 'TT_UNION_PRIOR_RAW TT_UNION_PRIOR_REPLAY TT_UNION_ARCHIVED_SPEC',
            'Трасса, 40 180 интервалов', 'Оба файла seams, прежняя спецификация, отчёт и восемь вложений.',
        ),
    },
    'arduino-tt-native-drive.spec.ts': {
        'drives a real TT shaft and real stop with Arduino through 10 seconds': (
            ACQUIRE, 'ROBOTICS_TT_NATIVE_OUTPUT',
            'Двигатель TT с упором', 'Обязателен каждый раз. Два повтора свободного хода и нагрузки.',
        ),
    },
    'arduino-tt-sphere-push.spec.ts': {
        'checks the same admitted AOT bytes without importing native': (
            BINARY, 'TT_SPHERE_ENGINE TT_SPHERE_LICENSE',
            'Мяч, сборка AOT', 'Нужна полная сборка с лицензией и протоколами сборки и браузера.',
        ),
        'acquires one fresh real Arduino powered sphere-push and matched LOW native pair': (
            ACQUIRE, 'TT_SPHERE_NATIVE',
            'Толчок мяча, Arduino', 'Однократная пара с питанием и LOW. Исторический PASS ограничен этой парой.',
        ),
    },
    'editable-ramp-native-static.spec.ts': {
        'admits one exact native static program with two forwards and zero steps': (
            ACQUIRE, 'RAMP_STATIC_ENABLE',
            'Статика рампы', 'Отдельный допуск на два расчёта без шага времени.',
        ),
    },
    'editable-ramp-rolling.spec.ts': {
        'checks externally supplied exact engine bytes and declarations without importing native code': (
            BINARY, 'RAMP_ENGINE RAMP_LICENSE',
            'Рампа, сборка AOT', 'Нужна полная сборка с лицензией и протоколами сборки и браузера.',
        ),
        'measures the six fresh native sphere worlds under the frozen finite-ramp oracle': (
            ACQUIRE, 'RAMP_ROLLING_RUN',
            'Качение по рампе', 'Шесть миров уже сняты в отдельном опыте.',
        ),
    },
    'mujoco-finite-cap-admission.spec.ts': {
        'binds every original PRE record and independently reproduces all sealed top-face witnesses': (
            ARCHIVE, 'D01_CAP_ARCHIVES D01_CAP_ORACLE',
            'Опора банки, 401 поза', 'Три архива и независимый эталон геометрии e96ecae9.',
        ),
        'acquires only positional geometry for the patched pair and stock controls': (
            ACQUIRE, 'D01_CAP_RUN',
            'Геометрия опоры', 'Отдельный опыт с исправленной и исходной сборками, контрольными позами и наблюдателем.',
        ),
    },
    'mujoco-finite-cap-biased-sweep.spec.ts': {
        'binds the immutable archived servo, exact XML projection, and integer-time control': (
            ARCHIVE, 'D01_BIASED_SWEEP_ARCHIVE',
            'Траектория сервопривода', 'Архив исходников и finite-cap-position-only.json.',
        ),
        'checks both exact engine artifacts without loading them': (
            BINARY, 'D01_BIASED_SWEEP_CANDIDATE D01_BIASED_SWEEP_STOCK',
            'Две версии движка', 'Отдельная сборка кандидата до AOT, включая типы и протокол.',
        ),
        'recomputes the sealed fixed 28-degree comparison from 8000 PRE and solved frames': (
            ARCHIVE, 'D01_BIASED_SWEEP_ARCHIVE D01_BIASED_SWEEP_FIXED_R2_RAW',
            'Опора при 28°', 'Архив сервопривода и 8 000 исходных кадров fixed R2.',
        ),
        'records the paired native servo sweep from 28.00 to 28.24 degrees': (
            ACQUIRE, 'D01_BIASED_SWEEP_RUN',
            'Наклон 28,00–28,24°', 'Исторический FAIL штатной сборки. Парный опыт использован.',
        ),
    },
    'mujoco-finite-cap-near-threshold.spec.ts': {
        'losslessly compacts all13000 frozen rows including candidate4-contact and independently preserves old contact oracles': (
            ARCHIVE, 'D01_NEAR_BIASED_RAW',
            'Наклон, 13 000 строк', 'Оригинальный mujoco-finite-cap-biased-sweep.ndjson.',
        ),
        'pins current AOT assets without importing engine glue': (
            BINARY, 'D01_NEAR_ENGINE D01_NEAR_LICENSE',
            'Порог опрокидывания, AOT', 'Полная сборка, лицензия, протоколы и Git-объекты 9a51aff и 5133da7.',
        ),
        'acquires exactly the registered two local native threshold worlds': (
            ACQUIRE, 'D01_NEAR_RUN',
            'Порог опрокидывания', 'Два режима уже сняты. Сохраняется физический FAIL.',
        ),
        'replays all58000 consumed native intervals and first16500 exact prefix without any native import': (
            ARCHIVE, 'D01_STAGE6_PRIOR_RAW',
            'Порог, 58 000 интервалов', 'Оба файла near-threshold и исходник из Git 7588042.',
        ),
        'acquires only the new identical-prefix stage6 diagnostic pair; physical FAIL is retained separately from diagnostic validity': (
            ACQUIRE, 'D01_STAGE6_RUN',
            'Диагностика этапа 6', 'Диагностика завершена. Физический FAIL остаётся в силе.',
        ),
    },
    'mujoco-phy01-current-artifact.spec.ts': {
        'verifies current AOT bytes and original Git blobs without importing native': (
            BINARY, 'PHY01_CURRENT_ENGINE PHY01_CURRENT_LICENSE',
            'Свободное падение, AOT', 'Полная сборка с протоколами, лицензия и четыре Git-объекта 5c2b812.',
        ),
        'acquires the registered twenty current-AOT freefall worlds once': (
            ACQUIRE, 'PHY01_CURRENT_RUN',
            'Свободное падение', 'Однократная серия из 20 миров уже выполнена.',
        ),
    },
    'mujoco-union-cylinder-static-witness.spec.ts': {
        'verifies complete immutable prior inputs and AOT bytes without importing engine or archived executable code': (
            BINARY, 'STATIC_VERIFY_INPUTS',
            'Входные данные контакта', 'Две пары журналов, два независимых отчёта, сертификат и полная AOT-сборка.',
        ),
        'acquires only the selected isolated EPA trace mode with exact old public parity and zero dynamics': (
            ACQUIRE, 'CCD_TRACE_NATIVE / STATIC_WITNESS_NATIVE',
            'Трассировка контакта', 'Только зарегистрированный режим разовой трассировки. Старые входы отключены.',
        ),
        'purely replays complete new receipt from disk without native and rejects content tampering': (
            ARCHIVE, 'STATIC_REPLAY_RECEIPT',
            'Контакт колеса', 'Оригинальный mujoco-union-cylinder-static-witness.jsonl.',
        ),
        'dry-applies exact trace patch and proves original numerical source inverse, full baseline replay and original72-member archive, without any build/native': (
            BINARY, 'CCD_TRACE_VERIFY_INPUTS',
            'Проверка патча CCD', 'Архив из 72 частей, параметры компиляции, исходники, протокол контакта и аудит.',
        ),
    },
}

ROOT = 'tests/robotics/field-core-qualification/'
TERRAIN = 'arduino-tt-composed-terrain-seams.spec.ts'
PREFLIGHT = (
    'dry-preflights exact recovery source and unchanged fixture without native import',
    'dry-preflights exact union source and fixture without native import',
    'dry-preflights current exact source and fixture pins without native import',
)
DRIVE = 'ROBOTICS_TT_NATIVE_OUTPUT'
REGRESSION = 'tests/robotics/studio-physics-regressions.spec.ts'
EXPECTED = {(ROOT + file, title): entry
            for file, group in EXTERNAL.items() for title, entry in group.items()}


def evaluate(report, enabled=()):
    observed = defaultdict(list)
    errors = []
    for case in ET.parse(report).iter('testcase'):
        path = case.get('classname', '').replace('\\', '/')
        key = path, case.get('name', '')
        if case.find('failure') is not None or case.find('error') is not None:
            result = 'FAIL'
            errors.append(f'Ошибка {path} · {key[1]}')
        elif case.find('skipped') is not None:
            result = 'NOT_RUN'
            if key not in EXPECTED:
                errors.append(f'Неожиданный пропуск {path} · {key[1]}')
        else:
            result = 'PASS'
        observed[key].append(result)

    def status(key):
        outcomes = observed.get(key, [])
        if len(outcomes) != 1:
            errors.append(f'Нужно ровно одно выполнение {key[0]} · {key[1]}, найдено {len(outcomes)}')
            return 'DUPLICATE' if outcomes else 'MISSING'
        return outcomes[0]

    for title in PREFLIGHT:
        status((ROOT + TERRAIN, title))
    regressions = [key for key in observed if key[0] == REGRESSION]
    for key in regressions:
        status(key)
    if len(regressions) < 30:
        errors.append(f'Неполный набор регрессий физики Studio — {len(regressions)} из 30')
    rows = []
    for key, (group, gates, label, reason) in EXPECTED.items():
        required = gates == DRIVE or all(k in enabled for k in gates.split())
        actual = status(key)
        if required and actual != 'PASS':
            errors.append(f'Обязательная проверка не пройдена — {label}')
        if actual == 'PASS' and not required:
            errors.append(f'Незапрошенная внешняя проверка — {label}')
        rows.append(dict(file=key[0], title=key[1], group=group, gates=gates,
                         label=label, requirement=reason, required=required, status=actual))
    return {'checks': rows, 'errors': errors,
            'studio': sum(len(v) for (path, _), v in observed.items() if path == REGRESSION)}


def current_summary(result):
    checks = result['checks']
    print('\n### Повторяемые измерения MuJoCo')
    print(f"\nВыполнено {len(checks)} из 29, сборка npm {result['stock']}. "
          f"Сохранено рядов — {result['streams']}, записей — {result['samples']}.")
    print('\n| Трасса | Контакты вне допуска | Начало интервалов, мкс |')
    print('| --- | ---: | --- |')
    for key, title in [('five', 'Пять участков'), ('union', 'Объединённая')]:
        run = result['contacts'][key + '-powered']
        times = ', '.join(map(str, run['timesUs'])) or '—'
        verdict = checks[key + '-drive']['facts']['powered']['surface']
        print(f"| {title} · {verdict} | {run['rejected']} | {times} |")
    sphere = checks['sphere-drive']['facts']
    print(f"\nСдвиг мяча при включённом двигателе {sphere['powered']['displacement']:.4f} м, "
          f"в контроле {sphere['control']['displacement']:.3g} м.")
    lean = [v['angle'] for v in checks['tilt']['facts']['observations']]
    print(f"\nЗапас опоры в 401 позе {result['supportMinM'] * 1000:.4f}–"
          f"{result['supportMaxM'] * 1000:.4f} мм. Крен 45° при задании "
          f"{lean[0]:.2f}° и {lean[1]:.2f}°. Порог статической модели "
          f"{checks['tilt']['facts']['criticalDeg']:.2f}°.")
    print('\nВыполнение измерения и соответствие физическому допуску учитываются отдельно. '
          'Отчёт об исходных сборках и архивах приведён ниже.')


def summary(audit):
    if fresh := audit.get('fresh'):
        current_summary(fresh)
    print('\n### Исходные 30 проверок физики №1071')
    counts = Counter(row['status'] for row in audit['checks'])
    print(f"\nПройдено {counts['PASS']}, без запуска {counts['NOT_RUN']}, "
          f"ошибок или нет подтверждения {len(audit['checks']) - counts['PASS'] - counts['NOT_RUN']}. "
          f"Отдельно проверок ядра Studio в отчёте — {audit['studio']}.")
    for group, n in sorted(Counter(row['group'] for row in audit['checks']
                                   if row['status'] == 'NOT_RUN').items()):
        print(f'- {group} — {n}')
    drive = audit.get('drive')
    if drive:
        pair = drive['pairs'][0]
        print(f"\nTT · {drive['intervals']} интервалов, 2 пары по 10 с на режим. "
              f"С упором скорость ниже на {pair['speedDifference']:.3f} рад/с, "
              f"ток выше на {pair['currentDifference']:.3f} А.")
    if audit.get('recordedEvidence'):
        print('\nВ архиве трассы сохраняется FAIL для восьми контактов в четырёх интервалах. '
              'Проверены сохранённые отчёты и два кадра. Это не полный повтор измерений.')
    if geometry := audit.get('archivedGeometry'):
        print(f"\nАрхив банки · {geometry['poses']} поз, запас опоры "
              f"{geometry['minimumMarginM'] * 1000:.4f}–{geometry['maximumMarginM'] * 1000:.4f} мм. "
              f"Кадров рампы — {geometry['rampProfiles']}.")
    links = {item['gate']: name for name, item in (fresh or {}).get('checks', {}).items()}
    print('\n| Сценарий | Исходный запуск | Связанный новый тест | Условия и предыдущие результаты |')
    print('| --- | --- | --- | --- |')
    for row in audit['checks']:
        related = next((links[g] for g in reversed(row['gates'].split()) if g in links), '—')
        print(f"| {row['label']} | {row['status']} | {related} | {row['requirement']} |")
    print('\nПропуски не засчитываются. Подробности и точные имена — в physics.json.')
    for error in audit['errors']:
        print(f'- {error}')
    return int(bool(audit['errors']))


if __name__ == '__main__':
    source = Path(sys.argv[1])
    if source.suffix == '.xml':
        result = evaluate(source)
    else:
        result = json.loads(source.read_text(encoding='utf-8'))
        if (len(result['checks']) != len(EXPECTED) or not result.get('drive')
                or len(result.get('fresh', {}).get('checks', {})) != 29):
            result['errors'].append('Нет полных результатов физики и измерений TT')
    raise SystemExit(summary(result))
