"""Check the exact identities of external #1071 cases in the Studio JUnit report."""
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

ACQUIRE = 'Отдельный опыт'
ARCHIVE = 'Архив измерений'
BINARY = 'Эталонная сборка и исходные данные'
# List only external gates. The three source-only checks must run in normal CI.
EXTERNAL = {
    'arduino-tt-composed-terrain-seams.spec.ts': {
        'acquires the one composed-terrain real Arduino powered and LOW native pair': (
            ACQUIRE, 'TT_TERRAIN_NATIVE',
        ),
        'acquires the one exterior-union real Arduino powered and LOW native pair': (
            ACQUIRE, 'TT_UNION_NATIVE',
        ),
        'acquires the one controlled-recovery exterior-union real Arduino powered and LOW native pair': (
            ACQUIRE, 'TT_UNION_RECOVERY_NATIVE',
        ),
        'pins and revalidates the actual first zero-step error and cleanup receipt before recovery without native': (
            ARCHIVE, 'TT_UNION_RECOVERY_PRIOR_RAW TT_UNION_RECOVERY_ARCHIVED_SPEC',
        ),
        'checks exact AOT assets without importing engine': (
            BINARY, 'TT_TERRAIN_ENGINE TT_TERRAIN_LICENSE',
        ),
        'links full immutable old raw to independently regenerated pure replay without importing old test/engine': (
            ARCHIVE, 'TT_TERRAIN_PRIOR_RAW TT_TERRAIN_PRIOR_REPLAY',
        ),
        'independently decodes the entire old40180 pair and all eight prospective negatives without native or oldspec import': (
            ARCHIVE, 'TT_UNION_PRIOR_RAW TT_UNION_PRIOR_REPLAY TT_UNION_ARCHIVED_SPEC',
        ),
    },
    'arduino-tt-native-drive.spec.ts': {
        'drives a real TT shaft and real stop with Arduino through 10 seconds': (
            ACQUIRE, 'ROBOTICS_TT_NATIVE_OUTPUT',
        ),
    },
    'arduino-tt-sphere-push.spec.ts': {
        'checks the same admitted AOT bytes without importing native': (
            BINARY, 'TT_SPHERE_ENGINE TT_SPHERE_LICENSE',
        ),
        'acquires one fresh real Arduino powered sphere-push and matched LOW native pair': (
            ACQUIRE, 'TT_SPHERE_NATIVE',
        ),
    },
    'editable-ramp-native-static.spec.ts': {
        'admits one exact native static program with two forwards and zero steps': (
            ACQUIRE, 'RAMP_STATIC_ENABLE',
        ),
    },
    'editable-ramp-rolling.spec.ts': {
        'checks externally supplied exact engine bytes and declarations without importing native code': (
            BINARY, 'RAMP_ENGINE RAMP_LICENSE',
        ),
        'measures the six fresh native sphere worlds under the frozen finite-ramp oracle': (
            ACQUIRE, 'RAMP_ROLLING_RUN',
        ),
    },
    'mujoco-finite-cap-admission.spec.ts': {
        'binds every original PRE record and independently reproduces all sealed top-face witnesses': (
            ARCHIVE, 'D01_CAP_ARCHIVES D01_CAP_ORACLE',
        ),
        'acquires only positional geometry for the patched pair and stock controls': (
            ACQUIRE, 'D01_CAP_RUN',
        ),
    },
    'mujoco-finite-cap-biased-sweep.spec.ts': {
        'binds the immutable archived servo, exact XML projection, and integer-time control': (
            ARCHIVE, 'D01_BIASED_SWEEP_ARCHIVE',
        ),
        'checks both exact engine artifacts without loading them': (
            BINARY, 'D01_BIASED_SWEEP_CANDIDATE D01_BIASED_SWEEP_STOCK',
        ),
        'recomputes the sealed fixed 28-degree comparison from 8000 PRE and solved frames': (
            ARCHIVE, 'D01_BIASED_SWEEP_ARCHIVE D01_BIASED_SWEEP_FIXED_R2_RAW',
        ),
        'records the paired native servo sweep from 28.00 to 28.24 degrees': (
            ACQUIRE, 'D01_BIASED_SWEEP_RUN',
        ),
    },
    'mujoco-finite-cap-near-threshold.spec.ts': {
        'losslessly compacts all13000 frozen rows including candidate4-contact and independently preserves old contact oracles': (
            ARCHIVE, 'D01_NEAR_BIASED_RAW',
        ),
        'pins current AOT assets without importing engine glue': (
            BINARY, 'D01_NEAR_ENGINE D01_NEAR_LICENSE',
        ),
        'acquires exactly the registered two local native threshold worlds': (
            ACQUIRE, 'D01_NEAR_RUN',
        ),
        'replays all58000 consumed native intervals and first16500 exact prefix without any native import': (
            ARCHIVE, 'D01_STAGE6_PRIOR_RAW',
        ),
        'acquires only the new identical-prefix stage6 diagnostic pair; physical FAIL is retained separately from diagnostic validity': (
            ACQUIRE, 'D01_STAGE6_RUN',
        ),
    },
    'mujoco-phy01-current-artifact.spec.ts': {
        'verifies current AOT bytes and original Git blobs without importing native': (
            BINARY, 'PHY01_CURRENT_ENGINE PHY01_CURRENT_LICENSE',
        ),
        'acquires the registered twenty current-AOT freefall worlds once': (
            ACQUIRE, 'PHY01_CURRENT_RUN',
        ),
    },
    'mujoco-union-cylinder-static-witness.spec.ts': {
        'verifies complete immutable prior inputs and AOT bytes without importing engine or archived executable code': (
            BINARY, 'STATIC_VERIFY_INPUTS',
        ),
        'acquires only the selected isolated EPA trace mode with exact old public parity and zero dynamics': (
            ACQUIRE, 'CCD_TRACE_NATIVE / STATIC_WITNESS_NATIVE',
        ),
        'purely replays complete new receipt from disk without native and rejects content tampering': (
            ARCHIVE, 'STATIC_REPLAY_RECEIPT',
        ),
        'dry-applies exact trace patch and proves original numerical source inverse, full baseline replay and original72-member archive, without any build/native': (
            BINARY, 'CCD_TRACE_VERIFY_INPUTS',
        ),
    },
}


def main(report):
    rows = []
    unknown = []
    expected = {(file, title) for file, group in EXTERNAL.items() for title in group}
    for case in ET.parse(report).iter('testcase'):
        path = case.get('classname', '').replace('\\', '/')
        title = case.get('name', '')
        file = path.split('/')[-1]
        known = path == f'tests/robotics/field-core-qualification/{file}' and (file, title) in expected
        if known:
            expected.remove((file, title))
        if case.find('skipped') is None:
            continue
        if not known:
            unknown.append((path, title))
            continue
        reason, gate = EXTERNAL[file][title]
        rows.append((reason, file, title, gate))
    print('\n### Внешние проверки #1071')
    for reason, count in sorted(Counter(row[0] for row in rows).items()):
        print(f'- {reason} — {count}')
    print('\nУказаны условия допуска ASA_*. Для проведения опытов нужны также исходные данные и отдельный допуск.')
    print('\n| Проверка | Причина пропуска | Условие без префикса ASA_ |')
    print('| --- | --- | --- |')
    for reason, file, title, gate in sorted(rows):
        print(f'| {file.removesuffix(".spec.ts")} · {title} | {reason} | `{gate}` |')
    for path, title in sorted(expected):
        print(f'- В отчёте отсутствует проверка `{path}` · {title}')
    for path, title in unknown:
        print(f'- Неожиданный пропуск `{path}` · {title}')
    return int(bool(unknown or expected))


if __name__ == '__main__':
    raise SystemExit(main(Path(sys.argv[1])))
