"""Repeatable stock measurements. Historical admission and one-shot guards stay separate."""
from collections import Counter
import gzip
import hashlib
import json
import math
import shutil
import struct
import subprocess
import xml.etree.ElementTree as ET

SPEC = 'tests/robotics/studio-measurements.test.ts'
CONFIG = 'tests/robotics/studio-measurements.vitest.ts'
# Link by gate, never by order in a JUnit file. A relationship is not an
# equivalence: e.g. integration parity cannot establish a candidate's identity.
LINKS = {
    'five-drive': 'TT_TERRAIN_NATIVE',
    'union-first': 'TT_UNION_NATIVE',
    'union-drive': 'TT_UNION_RECOVERY_NATIVE',
    'union-replay': 'TT_UNION_RECOVERY_PRIOR_RAW',
    'terrain-profile': 'TT_TERRAIN_ENGINE',
    'sphere-replay': 'TT_TERRAIN_PRIOR_RAW',
    'five-replay': 'TT_UNION_PRIOR_RAW',
    'sphere-profile': 'TT_SPHERE_ENGINE',
    'sphere-drive': 'TT_SPHERE_NATIVE',
    'ramp-static': 'RAMP_STATIC_ENABLE',
    'ramp-profile': 'RAMP_ENGINE',
    'ramp-roll': 'RAMP_ROLLING_RUN',
    'support-replay': 'D01_CAP_ARCHIVES',
    'support': 'D01_CAP_RUN',
    'servo-model': 'D01_BIASED_SWEEP_ARCHIVE',
    'integration-parity': 'D01_BIASED_SWEEP_CANDIDATE',
    'fixed': 'D01_BIASED_SWEEP_FIXED_R2_RAW',
    'sweep': 'D01_BIASED_SWEEP_RUN',
    'sweep-replay': 'D01_NEAR_BIASED_RAW',
    'tilt-profile': 'D01_NEAR_ENGINE',
    'tilt': 'D01_NEAR_RUN',
    'tilt-replay': 'D01_STAGE6_PRIOR_RAW',
    'stage6': 'D01_STAGE6_RUN',
    'fall-profile': 'PHY01_CURRENT_ENGINE',
    'fall': 'PHY01_CURRENT_RUN',
    'wheel-inputs': 'STATIC_VERIFY_INPUTS',
    'wheel-distance': 'CCD_TRACE_NATIVE',
    'wheel-replay': 'STATIC_REPLAY_RECEIPT',
    'distance-inputs': 'CCD_TRACE_VERIFY_INPUTS',
}


def require(ok, label):
    if not ok:
        raise ValueError(f'Studio stock: {label}')


def load(path):
    def invalid(value):
        raise ValueError(f'{path.name}: {value}')
    return json.loads(path.read_bytes(), parse_constant=invalid)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_report(report):
    rows = ET.parse(report).findall('.//testcase')
    require(Counter((c.get('classname', '').replace('\\', '/'), c.get('name')) for c in rows)
            == Counter((SPEC, name) for name in LINKS), 'case identities')
    for case in rows:
        require(all(case.find(tag) is None for tag in ('skipped', 'failure', 'error')), case.get('name'))


def layout():
    # name -> (rows, width, sample period in us, or zero for non-periodic data)
    expected = {
        'first': (1, 25, 0), 'five-contacts': (10, 9, 0), 'union-contacts': (6, 9, 0),
        'fixed-0': (4000, 22, 500), 'fixed-1': (4000, 22, 500), 'support': (401, 6, 0),
        'split': (6500, 22, 500), 'full': (6500, 22, 500),
        'stage6-normal': (21000, 22, 500), 'stage6-slow': (21500, 22, 500),
        'tilt-normal': (range(19000, 46501), 22, 500), 'tilt-slow': (range(39000, 89001), 22, 500),
    }
    for track in ('five', 'union', 'sphere'):
        for power in ('powered', 'control'):
            expected[f'{track}-{power}'] = (20090, 38 if track == 'sphere' else 25, 0)
    for angle in (5, 10, 15):
        for repeat in range(2):
            expected[f'roll-{angle}-{repeat}'] = (2000, 19, 500)
    for mass in (0.02, 0.5, 2):
        for step in (500, 250):
            for repeat in range(4 if mass == 0.5 else 3):
                expected[f'fall-{mass}-{step}-{repeat}'] = (400000 // step, 26, step)
    return expected


def decode(folder, key, meta, shape):
    count, width, step = shape
    rows = meta['rows']
    require(type(rows) is int and (rows in count if isinstance(count, range) else rows == count), key)
    require(len(meta['columns']) == len(set(meta['columns'])) == width, key + ' columns')
    size = 8 * rows * width
    with gzip.open(folder / (key + '.f64.gz'), 'rb') as stream:
        raw = stream.read(size + 1)
    require(len(raw) == size and digest(raw) == meta['sha256'], key + ' data')
    for i, row in enumerate(struct.iter_unpack(f'<{width}d', raw), 1):
        require(all(map(math.isfinite, row)), key + ' nonfinite')
        if step:
            require(row[0] == i * step, key + ' clock')
        yield row


def compare_fall(rows, fixture):
    original = json.loads(fixture('mujoco-phy01-current-artifact')['historical']['fixtureUtf8'])
    tolerance = original['tolerance']
    comparisons = 0
    for step in original['nativeStepUs']:
        for repeat in range(original['repeats']):
            for us in original['sampleTimesUs']:
                velocities = math.hypot(*original['gravity']) * us / 1000000
                displacement = velocities * us / 2000000
                values = [rows[f'fall-{mass}-{step}-{repeat}', us] for mass in original['massesKg']]
                for i, a in enumerate(values):
                    for b in values[i+1:]:
                        require(math.dist(a[1:4], b[1:4]) <= max(tolerance['positionAbsoluteM'],
                                tolerance['relative'] * displacement), 'mass dependence: position')
                        require(math.dist(a[8:11], b[8:11]) <= max(tolerance['velocityAbsoluteMps'],
                                tolerance['relative'] * velocities), 'mass dependence: velocity')
                        comparisons += 1
    return comparisons


def verify_series(folder, facts, fixture, support_margin):
    manifest = load(folder / 'streams.json')
    expected = layout()
    require(manifest.keys() == expected.keys(), 'stream inventory')
    cap = fixture('mujoco-finite-cap-admission')
    tilt = fixture('mujoco-finite-cap-near-threshold')['model']
    margins = []
    fall_samples = {}
    controls = json.loads(fixture('mujoco-phy01-current-artifact')['historical']['fixtureUtf8'])['sampleTimesUs']
    results = {}
    for key, shape in expected.items():
        meta = manifest[key]
        tt = key.endswith(('-powered', '-control'))
        if tt:
            track, power = key.split('-')
            entry = facts[track + '-drive'][power]
            require(entry['sha256'] == meta['sha256'], key + ' drive identity')
            time = bad = steps = 0
            anomalies = []
        if shape[1] == 22:
            require(meta['xmlSha256'] == tilt['sha256'], key + ' XML')
        for index, row in enumerate(decode(folder, key, meta, shape)):
            if tt:
                require(0 < row[0] - time <= 500 and row[3] >= row[4] >= 0, key + ' interval')
                if row[4]:
                    bad += row[4]
                    steps += 1
                    anomalies.append(int(time))
                time = row[0]
            if key.startswith('fall-') and row[0] in controls:
                fall_samples[key, row[0]] = row
            if key == 'fixed-0' and index >= meta['rows'] - cap['can']['count']:
                q = list(row[7:15])
                q[0] += math.radians(tilt['baseDeg'])
                margins.append(support_margin(q, cap))
        if tt:
            require(time == 10000000 and bad == entry['badContacts'] and steps == entry['badSteps'],
                    key + ' census')
            require(bad == len(entry['anomalies']) and
                    sorted({v['us'] for v in entry['anomalies']}) == anomalies, key + ' event times')
            pairs = [[v['us'], v['ground'], v['wheel']] for v in entry['anomalies']]
            results[key] = dict(rejected=int(bad), timesUs=anomalies, pairs=pairs)
    require(len(margins) == cap['can']['count'] and min(margins) >= cap['math']['minimumProjectedSupportM'],
            'projected support')
    require(len(fall_samples) == 80, 'free fall census')
    return dict(massComparisons=compare_fall(fall_samples, fixture),
                streams=len(expected), samples=sum(m['rows'] for m in manifest.values()),
                supportMinM=min(margins), supportMaxM=max(margins), contacts=results)


def verify_contacts(contacts, fixture):
    # The five-mesh layout is the failing control. Preserve the actual verdict,
    # and reject new failures even when the total event count stays the same.
    allowed = fixture('arduino-tt-composed-terrain-union')['atlas']['negativePairs']
    for name, result in contacts.items():
        if name == 'five-powered':
            known = Counter((int(t), *pair) for t, pairs in allowed.items() for pair in pairs)
            require(Counter(map(tuple, result['pairs'])) <= known, 'new seam failure')
        else:
            require(result['rejected'] == 0, name + ' wheel support')


def verify(folder, report, fixture, support_margin):
    check_report(report)
    facts = {}
    for name in LINKS:
        entry = load(folder / (name + '.json'))
        require(entry['key'] == name and isinstance(entry['facts'], dict) and entry['facts'], name)
        facts[name] = entry['facts']
    result = verify_series(folder, facts, fixture, support_margin)
    result['receipts'] = {name: digest((folder / (name + '.json')).read_bytes()) for name in LINKS}
    result['stock'] = fixture('arduino-tt-native-drive')['engine']['version']
    result['seriesSha256'] = digest((folder / 'streams.json').read_bytes())
    result['checks'] = {key: dict(gate=gate, facts=facts[key]) for key, gate in LINKS.items()}
    return result


def acquire(repo, root, env, output, audit, fixture, support_margin):
    folder = root / 'measurements'
    folder.mkdir()
    report = root / 'measurements.xml'
    proc = subprocess.run(
        ['node', 'node_modules/vitest/vitest.mjs', 'run', '--config', CONFIG,
         '--reporter=default', '--reporter=junit', '--outputFile.junit=' + str(report)],
        cwd=repo, env=env, check=False,
    )
    # Keep partial evidence on failure too. Never verify output from a previous run.
    if report.is_file():
        shutil.copyfile(report, output / report.name)
    destination = output / 'measurements'
    destination.mkdir(exist_ok=True)
    for path in folder.iterdir():
        shutil.copyfile(path, destination / path.name)
    require(proc.returncode == 0, f'Vitest exit {proc.returncode}')
    result = verify(folder, report, fixture, support_margin)
    audit['fresh'] = result
    verify_contacts(result['contacts'], fixture)


def check_saved(output, fixture, support_margin, pins):
    audit = load(output / 'physics.json')
    require(not audit['errors'] and audit['stockSha256'] == pins['stock']['sha256'], 'run incomplete')
    result = verify(output / 'measurements', output / 'measurements.xml', fixture, support_margin)
    require(audit['fresh'] == result, 'measurements differ from physics.json')
    verify_contacts(result['contacts'], fixture)
    return result
