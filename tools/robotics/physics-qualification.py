"""Run Studio, pinned stock measurements and explicitly supplied read-only replays."""
import argparse
import hashlib
import io
import json
import math
import os
from pathlib import Path
import runpy
import struct
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
SUITE = REPO / 'tests/robotics/field-core-qualification'
CURRENT = runpy.run_path(str(HERE / 'studio_measurements.py'))
CHECK = runpy.run_path(str(HERE / 'check-studio-skips.py'))
PINS = json.loads((HERE / 'physics-inputs.json').read_text(encoding='utf-8'))
TT = 'arduino-tt-native-drive'
TERRAIN = 'arduino-tt-composed-terrain-seams'
UNION = 'arduino-tt-composed-terrain-union'
STATIC = 'mujoco-union-cylinder-static-witness'
CAP = 'mujoco-finite-cap-admission'


def require(condition, label):
    if not condition:
        raise ValueError(label)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def verified(data, pin, label):
    require(len(data) == pin['bytes'] and sha(data) == pin['sha256'], f'Bad size or SHA-256: {label}')
    return data


def fixture(stem):
    return json.loads((SUITE / (stem + '.fixture.json')).read_bytes())


def check_sources():
    for name, digest in PINS['sha256'].items():
        require(sha((SUITE / name).read_bytes()) == digest, f'Frozen input changed: {name}')


def install_stock(root, local=None):
    """No npm install, extraction of arbitrary paths or lifecycle hooks."""
    pin = PINS['stock']
    with (local.open('rb') if local else urllib.request.urlopen(pin['url'], timeout=60)) as stream:
        data = verified(stream.read(pin['bytes'] + 1), pin, 'MuJoCo 4.0.0')
    engine = fixture(TT)['engine']
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as package:
        for name, field in [('package.json', 'package'), ('mujoco.js', 'glue'), ('mujoco.wasm', 'wasm')]:
            info = package.getmember('package/' + name)
            require(info.isfile(), name)
            blob = package.extractfile(info).read()
            require(sha(blob) == engine[field + 'Sha256'], name)
            with (root / name).open('xb') as target:
                target.write(blob)


# Each optional group supplies only paths used by frozen verification tests.
# No user-specified variable, acquisition token, receipt destination or loader.
STATIC_PATHS = ('STATIC_UNION_RAW STATIC_FIVE_RAW STATIC_UNION_REPLAY STATIC_FIVE_REPLAY '
                'STATIC_CERTIFICATE STATIC_ENGINE STATIC_LICENSE STATIC_BUILD_RECEIPT '
                'STATIC_BROWSER_RECEIPT')
TRACE_PATHS = ('CCD_TRACE_ARCHIVED_SPEC CCD_TRACE_BASELINE CCD_TRACE_UPSTREAM_GJK '
               'CCD_TRACE_BASELINE_AUDIT CCD_TRACE_BASE_ARCHIVE CCD_TRACE_COMPILE_COMMANDS')
GROUPS = [
    'TT_UNION_RECOVERY_PRIOR_RAW TT_UNION_RECOVERY_ARCHIVED_SPEC',
    'TT_TERRAIN_PRIOR_RAW TT_TERRAIN_PRIOR_REPLAY',
    'TT_UNION_PRIOR_RAW TT_UNION_PRIOR_REPLAY TT_UNION_ARCHIVED_SPEC',
    'D01_CAP_ARCHIVES D01_CAP_ORACLE',
    'D01_BIASED_SWEEP_ARCHIVE', 'D01_BIASED_SWEEP_CANDIDATE',
    'D01_BIASED_SWEEP_FIXED_R2_RAW', 'D01_NEAR_BIASED_RAW',
    'D01_STAGE6_PRIOR_RAW', 'STATIC_REPLAY_RECEIPT', STATIC_PATHS, TRACE_PATHS,
    *(prefix + '_ENGINE ' + prefix + '_LICENSE'
      for prefix in ('TT_TERRAIN', 'TT_SPHERE', 'RAMP', 'D01_NEAR', 'PHY01_CURRENT')),
]


def optional_inputs(paths, stock):
    require(isinstance(paths, dict), 'Expected a JSON object of replay paths')
    unknown = set(paths) - set(' '.join(GROUPS).split())
    require(not unknown, f'Unknown or unsafe replay keys: {sorted(unknown)}')
    for group in GROUPS:
        keys = set(group.split())
        require(not keys.intersection(paths) or keys <= paths.keys(), 'Incomplete group: ' + group)
    values = {}
    for key, path in paths.items():
        require(isinstance(path, str) and Path(path).is_absolute(), key + ' needs an absolute path')
        location = Path(path)
        require(location.resolve(strict=True) == location and not location.is_symlink(), key)
        values[key] = str(location.resolve())
    if 'D01_BIASED_SWEEP_FIXED_R2_RAW' in paths:
        require('D01_BIASED_SWEEP_ARCHIVE' in paths, 'Missing D01_BIASED_SWEEP_ARCHIVE')
    if 'D01_BIASED_SWEEP_CANDIDATE' in paths:
        values['D01_BIASED_SWEEP_STOCK'] = str(stock)
    if 'STATIC_REPLAY_RECEIPT' in paths:
        pin = fixture('mujoco-cylinder-primary-trace')['immutableInputs']['static_raw']
        with Path(paths['STATIC_REPLAY_RECEIPT']).open('rb') as stream:
            verified(stream.read(pin['bytes'] + 1), pin, pin['file'])
        values['STATIC_REPLAY_SHA256'] = pin['sha256']
    if 'STATIC_ENGINE' in paths:
        values['STATIC_VERIFY_INPUTS'] = 'verify'
    if 'CCD_TRACE_BASELINE' in paths:
        values['CCD_TRACE_VERIFY_INPUTS'] = 'verify'
    return values


def environment(root, optional):
    prefix = ('ASA_TT_', 'ASA_RAMP_', 'ASA_ROBOTICS_TT_', 'ASA_D01_', 'ASA_STATIC_',
              'ASA_CCD_TRACE_', 'ASA_PHY01_')
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(prefix)}
    pins = PINS['sha256']
    for group, name in [('TERRAIN', TERRAIN), ('UNION', UNION), ('UNION_RECOVERY', UNION)]:
        env[f'ASA_TT_{group}_SOURCE_SHA256'] = pins[TERRAIN + '.spec.ts']
        env[f'ASA_TT_{group}_FIXTURE_SHA256'] = pins[name + '.fixture.json']
    env.update(ASA_ROBOTICS_TT_NATIVE_ENGINE_ROOT=str(root),
               ASA_ROBOTICS_TT_NATIVE_SOURCE_SHA256=pins[TT + '.spec.ts'],
               ASA_ROBOTICS_TT_NATIVE_OUTPUT=str(root / 'tt.jsonl'))
    env.update({'ASA_' + k: v for k, v in optional.items()})
    return env


def drive_proof(path):
    """Bind the JUnit result to a complete, fresh, contiguous four-world receipt."""
    f = fixture(TT)
    require(path.stat().st_size <= f['limits']['receiptMaxBytes'], 'TT receipt size')
    total, worlds, pairs = hashlib.sha256(), [], []
    expected = [(i, mode) for i in range(2) for mode in ('free', 'stop')]
    current = None
    finished = False
    with path.open('rb') as stream:
        for number, line in enumerate(stream):
            total.update(line)
            row = json.loads(line)
            event = row['type']
            require(not finished and event != 'first-error', 'TT receipt error or trailing data')
            if number == 0:
                require(event == 'start' and row['source'] == PINS['sha256'][TT + '.spec.ts']
                        and row['fixtureSha256'] == PINS['sha256'][TT + '.fixture.json']
                        and row['engine'] == f['engine'] and row['intervalColumns'][:2] == ['from', 'to'],
                        'TT identity')
            elif event == 'case-start':
                current_id = (row['repeat'], row['kind'])
                require(current is None and len(worlds) < 4 and current_id == expected[len(worlds)],
                        'TT world order')
                current = current_id
                count = end = 0
                trace = hashlib.sha256()
            elif event == 'interval':
                start, until = row['values'][:2]
                require(current and start == end and 0 < until - start <= f['limits']['maxIntervalUs'],
                        'TT discontinuous interval')
                end = until
                count += 1
                trace.update(line)
            elif event == 'case-summary':
                summary = row['summary']
                require(current == (row['repeat'], row['kind']) and count == summary['intervals']
                        and end == f['windows']['horizonUs'] and trace.hexdigest() == summary['intervalDigest']
                        and summary['sessionDisposed'] and summary['statesDeleted'] == 3
                        and math.isfinite(summary['residualJ']) and max(0, summary['residualJ']) <= summary['limitJ'], 'TT incomplete world')
                worlds.append(dict(mode=current[1], repeat=current[0], intervals=count,
                                   residualJ=summary['residualJ'], sha256=trace.hexdigest()))
                current = None
            elif event == 'pair':
                require(current is None and row['repeat'] == len(pairs)
                        and len(worlds) == 2 * (1 + len(pairs)), 'TT pair order')
                pairs.append(row)
            elif event == 'finish':
                require(row['status'] == 'PASS', 'TT experiment failed')
                finished = True
            else:
                require(current and event in ('gpio', 'case-cleanup'), 'Unexpected TT record')
    require(finished and len(pairs) == 2 and len(worlds) == 4, 'Incomplete TT receipt')
    for first, second in zip(worlds[:2], worlds[2:]):
        require(first['sha256'] == second['sha256'], 'TT repeat divergence')
    witness = f['witness']
    for pair in pairs:
        for measurement, lower in (
            ('speedDifference', 'minimumDrivenMeanSpeedDifferenceRadPerSecond'),
            ('currentDifference', 'minimumDrivenMeanCurrentDifferenceA'),
            ('stopImpulseNs', 'minimumStopContactImpulseNs'),
            ('coastRadian', 'minimumFreeCoastAngleRadian'),
            ('freeFlybackA', 'minimumFlybackCurrentAmp'),
            ('stopFlybackA', 'minimumFlybackCurrentAmp'),
        ):
            require(math.isfinite(pair[measurement]) and pair[measurement] >= witness[lower], measurement)
    return dict(sha256=total.hexdigest(), intervals=sum(w['intervals'] for w in worlds),
                worlds=worlds, pairs=pairs)


def frame_table(data):
    offset = 0
    while offset < len(data):
        size, = struct.unpack_from('<I', data, offset)
        offset += 4
        require(0 < size <= len(data) - offset, 'Truncated archive frame')
        yield data[offset:offset + size]
        offset += size


def tagged_pose(pose):
    # Frozen v1 tagged journal: doubles are LE and signed zero is significant.
    result = bytearray(b'\x04\x03\0\0\0pre\x06\x03\0\0\0')
    for key, width in [('qpos', 8), ('qvel', 7), ('time', 1)]:
        result.extend(b'\x04\x04\0\0\0' + key.encode())
        if width != 1:
            result.extend(b'\x05' + struct.pack('<I', width))
        numbers = pose['preState'][key]
        numbers = [numbers] if width == 1 else numbers
        bits = struct.pack(f'<{width}d', *numbers)
        require(bits.hex() == pose['preStateFloat64LE'][key], 'PRE binary64')
        for v in numbers:
            result.extend(struct.pack('<Bd', 3, v))
    return bytes(result)


def support_margin(q, f):
    """Independent projected support triangle in the tilted deck's local plane."""
    theta, x, y, z, w, a, b, c = q
    co, sn = math.cos(theta), math.sin(theta)
    cx, cz = co * x - sn * z, sn * x + co * z
    # Rotate the original can axis into deck coordinates. Project the lowest
    # rim point and the two half-depth points onto the finite support.
    u, v, t = 2 * (a * c + w * b), 2 * (b * c - w * a), 1 - 2 * (a * a + b * b)
    nx, ny, nz = co * u - sn * t, v, sn * u + co * t
    radius, half = f['can']['radius'], f['can']['halfHeight']
    length = math.hypot(nx, ny)
    base = cz - half * nz
    reach = radius * length
    require(nz > 0 and abs(base) < reach, 'PRE finite rim section')
    cosine = (1 + base / reach) / 2
    sine = math.sqrt(1 - cosine * cosine)
    points = []
    for cos, sin in [(1, 0), (cosine, sine), (cosine, -sine)]:
        px = cx - half * nx + radius * (nz * nx * cos - ny * sin) / length
        py = y - half * ny + radius * (nz * ny * cos + nx * sin) / length
        require(base - reach * cos < 0 and all(abs(p) < limit - f['deck']['interior']
                for p, limit in zip((px, py), f['deck']['halfSize'])), 'PRE finite deck')
        points.append((px, py))
    distances = []
    for (x1, y1), (x2, y2) in zip(points, points[1:] + points[:1]):
        dx, dy = x2 - x1, y2 - y1
        distances.append((dx * (y - y1) - dy * (x / co - x1)) / math.hypot(dx, dy))
    return min(distances)


def verify_archives(root):
    # These three authentic files can be checked without the separate sealed
    # geometry oracle. Never use these computed margins to generate that oracle.
    f = fixture(CAP)
    def data(key):
        pin = f['archives'][key]
        with (root / pin['path']).open('rb') as stream:
            return verified(stream.read(pin['bytes'] + 1), pin, key)

    poses = json.loads(data('cylinderPre'))
    require(poses['raw']['sha256'] == f['archives']['cylinderJournal']['sha256']
            and poses['world'] == f['can']['world'] and len(poses['records']) == 401, 'PRE source')
    margins = []
    # In the pinned log, frame 4187 begins the 400 pre-failure records.
    # The terminal record is nested inside failure.observation.lastObservation.
    for index, frame in enumerate(frame_table(data('cylinderJournal'))):
        if not 4187 <= index <= 4587:
            continue
        pose = poses['records'][index - 4187]
        tick = f['can']['firstTick'] + index - 4187
        marker = b'lastObservation' if index == 4587 else b'bytes\x07' + struct.pack('<I', pose['recordBytes'])
        start = frame.index(marker) + len(marker)
        inner = frame[start:start + pose['recordBytes']]
        require(pose['tick'] == tick and pose['intervalStartUs'] == (tick - 1) * 500
                and sha(inner) == pose['recordSha256'] and tagged_pose(pose) in inner,
                f'PRE source frame {index}')
        margins.append(support_margin(pose['preState']['qpos'], f))
    require(len(margins) == f['can']['count'] and min(margins) >= f['math']['minimumProjectedSupportM'],
            'PRE support')
    r = f['rolling']
    frames = {r['invocationFrame']: r['invocationSha256'], r['initialFrame']: r['initialPayloadSha256'],
              **{item['frame']: item['sha256'] for item in r['profiles']}}
    for index, frame in enumerate(frame_table(data('rollingJournal'))):
        if index in frames:
            require(sha(frame) == frames.pop(index), f'Rolling source frame {index}')
    require(not frames, 'Missing rolling frame')
    return dict(poses=len(margins), minimumMarginM=min(margins), maximumMarginM=max(margins),
                rampProfiles=len(r['profiles']), sealedOracleChecked=False)


def recorded_evidence():
    """Read the exact embedded receipts, not a reconstruction of missing raw archives."""
    sphere = fixture(TERRAIN)['frozen']
    prior = fixture(UNION)['predecessor']
    records = []
    for pin, source, binary, meta, physical in (
        (sphere['replayReceipt'], sphere['source'], sphere['priorBinary'], sphere['priorMeta'], 'PASS'),
        (prior['receipt'], prior['commit'], prior['inputs']['binary'], prior['inputs']['jsonl'], 'FAIL'),
    ):
        result = json.loads(verified(pin['utf8'].encode(), pin, pin['file']))
        require(result.get('source_commit', result['source'].get('commit')) == source
                and result['inputs']['binary'] == binary and result['inputs']['jsonl'] == meta
                and result['verdict']['physical'] == physical, pin['file'])
        records.append(dict(name=pin['file'], sha256=pin['sha256'], physical=physical))
    terrain = result
    require(terrain['full_replay']['parsed_intervals'] == 40180
            and terrain['invalid_interval_pairs'] == {
                '3376500': [[2, 9], [2, 10]], '3799500': [[2, 7], [2, 8]],
                '4396500': [[3, 9], [3, 10]], '4729500': [[3, 7], [3, 8]]}, 'Terrain negatives')
    cases = fixture(STATIC)['cases']
    require(len(cases) == 2, 'Static witness count')
    for case in cases:
        frame = bytes.fromhex(case['frameHex'])
        require(case['raw_from_us'] == 4729500 and len(frame) == case['frame_bytes']
                and sha(frame) == case['frame_sha256'], case['id'])
    return dict(archived=records, frames=len(cases), invalid=terrain['invalid_interval_pairs'],
                fullRawReplayed=False)


def run(args, audit):
    check_sources()
    audit['recordedEvidence'] = recorded_evidence()
    paths = {}
    if args.inputs:
        paths = json.loads(args.inputs.read_text(encoding='utf-8-sig'))
        require(isinstance(paths, dict) and paths, 'Empty input configuration')
    if args.archives:
        audit['archivedGeometry'] = verify_archives(args.archives)
    with tempfile.TemporaryDirectory(prefix='asa-studio-tt-') as name:
        root = Path(name).resolve()
        require(not root.is_relative_to(REPO), 'Use a temporary directory outside the checkout')
        optional = optional_inputs(paths, root)
        env = environment(root, optional)
        install_stock(root, args.stock)
        report = root / 'vitest.xml'
        result = subprocess.run(
            ['node', 'node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=2',
             'tests/robotics/', 'contexts/robotics/testing', 'apps/web/src/robotics/testing',
             '--reporter=default', '--reporter=junit', '--outputFile.junit=' + str(report)],
            cwd=REPO, env=env, check=False,
        )
        require(report.is_file(), f'Vitest did not write JUnit (exit {result.returncode})')
        (args.output / 'vitest.xml').write_bytes(report.read_bytes())
        audit.update(CHECK['evaluate'](report, optional))
        if result.returncode:
            audit['errors'].append(f'Vitest exit {result.returncode}')
        audit['drive'] = drive_proof(root / 'tt.jsonl')
        CURRENT['acquire'](REPO, root, environment(root, {}), args.output, audit, fixture, support_margin)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stock', type=Path, help='Use a local pinned 4.0.0 tgz instead of npm')
    parser.add_argument('--archives', type=Path, help='Original cylinder PRE and rolling journals')
    parser.add_argument('--inputs', type=Path, help='JSON map of paths to optional read-only inputs')
    parser.add_argument('--output', type=Path, default=REPO / 'reports/robotics')
    parser.add_argument('--verify-measurements', type=Path, metavar='REPORT_DIR',
                        help='Verify saved stock measurements without a network or simulator run')
    args = parser.parse_args()
    if args.verify_measurements:
        require(not (args.inputs or args.archives or args.stock), 'Use verification separately')
        check_sources()
        result = CURRENT['check_saved'](args.verify_measurements, fixture, support_margin, PINS)
        print(f"Проверено записей — {result['samples']}, рядов — {result['streams']}, "
              f"сценариев — {len(result['checks'])}.")
        return 0
    args.output.mkdir(parents=True, exist_ok=True)
    audit = dict(checks=[], errors=[], studio=0,
                 revision=subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=REPO, text=True).strip(),
                 stockSha256=PINS['stock']['sha256'])
    try:
        run(args, audit)
    except Exception as error:
        audit['errors'].append(f'{type(error).__name__} — {error}')
    if not audit['checks']:
        audit['checks'] = [
            dict(file=file, title=title, group=group, gates=gates, label=label,
                 requirement=reason, status='NO_REPORT')
            for (file, title), (group, gates, label, reason) in CHECK['EXPECTED'].items()
        ]
    path = args.output / 'physics.json'
    path.write_text(json.dumps(audit, ensure_ascii=False, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    return CHECK['summary'](audit)


if __name__ == '__main__':
    sys.exit(main())
