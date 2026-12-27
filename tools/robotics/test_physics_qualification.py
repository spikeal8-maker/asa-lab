"""Negative controls for the Studio physics runner. No network, DB or native run."""
import gzip
import io
import struct
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

RUN = runpy.run_path(str(Path(__file__).with_name('physics-qualification.py')))
CHECK = RUN['CHECK']


class ReportTests(unittest.TestCase):
    def setUp(self):
        self.xml = ET.Element('testsuites')
        self.rows = {}
        suite = ET.SubElement(self.xml, 'testsuite')
        for (path, title), (_, gates, _, _) in CHECK['EXPECTED'].items():
            row = ET.SubElement(suite, 'testcase', classname=path, name=title)
            self.rows[gates] = row
            if gates != CHECK['DRIVE']:
                ET.SubElement(row, 'skipped')
        for title in CHECK['PREFLIGHT']:
            self.pin = ET.SubElement(suite, 'testcase', classname=CHECK['ROOT'] + CHECK['TERRAIN'], name=title)
        for i in range(30):
            self.live = ET.SubElement(suite, 'testcase', classname=CHECK['REGRESSION'], name=str(i))
        self.suite = suite
        self.drive = self.rows[CHECK['DRIVE']]

    def audit(self, *enabled):
        return CHECK['evaluate'](io.BytesIO(ET.tostring(self.xml)), enabled)

    def test_exact_census(self):
        result = self.audit()
        self.assertEqual(len(result['checks']), 30)
        self.assertEqual(len(self.rows), 30)
        self.assertEqual(sum(r['status'] == 'NOT_RUN' for r in result['checks']), 29)
        self.assertEqual([r['gates'] for r in result['checks'] if r['required']], [CHECK['DRIVE']])
        self.assertFalse(result['errors'])

    def test_old_30_skips_are_rejected(self):
        ET.SubElement(self.drive, 'skipped')
        self.assertTrue(self.audit()['errors'])

    def test_failure_even_without_skip(self):
        ET.SubElement(self.drive, 'failure')
        self.assertTrue(self.audit()['errors'])

    def test_unknown_skip_or_cloned_name_in_another_directory(self):
        ET.SubElement(ET.SubElement(self.suite, 'testcase', name=self.drive.get('name'),
                                    classname='other/arduino-tt-native-drive.spec.ts'), 'skipped')
        self.assertTrue(self.audit()['errors'])

    def test_missing_source_check_and_missing_optional_case(self):
        for item in (self.pin, self.rows['STATIC_REPLAY_RECEIPT'], self.live):
            self.suite.remove(item)
            self.assertTrue(self.audit()['errors'])
            self.suite.append(item)

    def test_duplicate_pass_does_not_replace_skipped_entry(self):
        ET.SubElement(self.suite, 'testcase', **self.rows['STATIC_REPLAY_RECEIPT'].attrib)
        self.assertTrue(self.audit()['errors'])

    def test_explicit_replay_must_run(self):
        key = 'STATIC_REPLAY_RECEIPT'
        self.assertTrue(self.audit(key)['errors'])
        self.rows[key].remove(self.rows[key].find('skipped'))
        self.assertFalse(self.audit(key)['errors'])
        self.assertTrue(self.audit()['errors'])

    def test_unrequested_native_success_is_a_fault(self):
        item = self.rows['TT_TERRAIN_NATIVE']
        item.remove(item.find('skipped'))
        self.assertTrue(self.audit()['errors'])


class InputTests(unittest.TestCase):
    def test_frozen_sources_and_prior_physical_failure(self):
        RUN['check_sources']()
        data = RUN['recorded_evidence']()
        self.assertEqual([r['physical'] for r in data['archived']], ['PASS', 'FAIL'])
        self.assertEqual(len(data['invalid']), 4)
        self.assertFalse(data['fullRawReplayed'])

    def test_every_read_only_case_has_a_path_to_execution(self):
        supported = set(' '.join(RUN['GROUPS']).split())
        supported.update(('D01_BIASED_SWEEP_STOCK', 'STATIC_VERIFY_INPUTS', 'CCD_TRACE_VERIFY_INPUTS'))
        for group, gates, *_ in CHECK['EXPECTED'].values():
            if group != CHECK['ACQUIRE']:
                self.assertLessEqual(set(gates.split()), supported)
            else:
                self.assertFalse(set(gates.split()) & supported)

    def test_opt_ins_do_not_leak_from_parent(self):
        parent = {'ASA_TT_UNION_NATIVE': 'yes', 'ASA_D01_CAP_RUN': 'yes',
                  'ASA_STATIC_WITNESS_NATIVE': 'yes', 'ASA_ROBOTICS_TT_NATIVE_OUTPUT': 'old'}
        with patch.dict(os.environ, parent):
            env = RUN['environment'](Path('temp'), {})
        for key in parent:
            self.assertNotEqual(env.get(key), parent[key])
        self.assertEqual(env['ASA_ROBOTICS_TT_NATIVE_OUTPUT'], str(Path('temp/tt.jsonl')))

    def test_reject_partial_or_unsafe_paths(self):
        root = Path.cwd()
        for key in ['TT_TERRAIN_ENGINE', 'STATIC_BUILD_RECEIPT', 'D01_BIASED_SWEEP_FIXED_R2_RAW',
                    'STATIC_REPLAY_SHA256', 'RAMP_ROLLING_RUN', 'NODE_OPTIONS', 'TT_UNION_NATIVE']:
            with self.subTest(key=key), self.assertRaises(ValueError):
                RUN['optional_inputs']({key: str(root)}, root)

    def test_changed_package_or_receipt_is_not_an_optional_skip(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name).resolve()
            file = root / 'invalid'
            file.write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'SHA-256'):
                RUN['install_stock'](root, file)
            self.assertFalse((root / 'mujoco.js').exists())
            with self.assertRaisesRegex(ValueError, 'SHA-256'):
                RUN['optional_inputs']({'STATIC_REPLAY_RECEIPT': str(file)}, root)

    def test_empty_and_truncated_native_receipt(self):
        with tempfile.TemporaryDirectory() as name:
            file = Path(name) / 'tt.jsonl'
            for data in ['', '{"type":"finish","status":"PASS"}\n', '{']:
                file.write_text(data, encoding='utf-8')
                with self.assertRaises(ValueError):
                    RUN['drive_proof'](file)

    def test_malformed_archive_frames_and_pre_state(self):
        with self.assertRaises(ValueError):
            list(RUN['frame_table'](b'\x02\0\0\0x'))
        original = {'preState': {'qpos': [0.0] * 8}, 'preStateFloat64LE': {'qpos': '00' * 64}}
        original['preState']['qpos'][3] = -0.0
        with self.assertRaises(ValueError):
            RUN['tagged_pose'](original)

    def test_degenerate_contact_rejected(self):
        f = RUN['fixture'](RUN['CAP'])
        with self.assertRaises(ValueError):
            RUN['support_margin']([0, 0, 0, f['can']['halfHeight'], 1, 0, 0, 0], f)


class MeasurementTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.current = RUN['CURRENT']

    def test_one_link_for_every_historical_gate_except_mandatory_drive(self):
        links = self.current['LINKS']
        self.assertEqual(len(links), 29)
        self.assertEqual(len(self.current['layout']()), 44)
        gates = [g.split() for _, g, *_ in CHECK['EXPECTED'].values() if g != CHECK['DRIVE']]
        paired = [next(k for k in reversed(row) if k in links.values()) for row in gates]
        self.assertCountEqual(paired, links.values())

    def test_report_rejects_missing_duplicate_failed_foreign_and_skipped(self):
        file = self.root / 'measurements.xml'
        for change in (None, 'missing', 'duplicate', 'failure', 'error', 'foreign', 'skipped'):
            with self.subTest(change=change):
                suite = ET.Element('testsuite')
                for name in self.current['LINKS']:
                    case = ET.SubElement(suite, 'testcase', name=name, classname=self.current['SPEC'])
                if change == 'missing':
                    suite.remove(case)
                elif change == 'duplicate':
                    suite.append(case)
                elif change == 'foreign':
                    case.set('classname', 'another/file.ts')
                elif change:
                    ET.SubElement(case, change)
                ET.ElementTree(suite).write(file)
                if change:
                    with self.assertRaises(ValueError):
                        self.current['check_report'](file)
                else:
                    self.current['check_report'](file)

    def test_series_checks_raw_bytes_width_and_time(self):
        raw = struct.pack('<4d', 500, -0.0, 1000, 1)
        file = self.root / 'run.f64.gz'
        meta = dict(rows=2, columns=['us', 'x'], sha256=RUN['sha'](raw))

        def decode():
            return list(self.current['decode'](self.root, 'run', meta, (2, 2, 500)))

        file.write_bytes(gzip.compress(raw))
        self.assertEqual(len(decode()), 2)
        for data in (raw[:-1], raw + b'0', struct.pack('<4d', 500, 0.0, 1000, 1)):
            file.write_bytes(gzip.compress(data))
            with self.assertRaises(ValueError):
                decode()
        for data in (struct.pack('<4d', 500, 0, 500, 1), struct.pack('<4d', 500, 0, 1000, float('nan'))):
            meta['sha256'] = RUN['sha'](data)
            file.write_bytes(gzip.compress(data))
            with self.assertRaises(ValueError):
                decode()
        meta.update(columns=['us', 'us'], sha256=RUN['sha'](raw))
        file.write_bytes(gzip.compress(raw))
        with self.assertRaises(ValueError):
            decode()

    def test_detects_mass_dependence_at_the_same_step(self):
        rows = {(name, us): [0.] * 26 for name in self.current['layout']() if name.startswith('fall-')
                for us in (100000, 200000, 300000, 400000)}
        compare = self.current['compare_fall']
        self.assertEqual(compare(rows, RUN['fixture']), 72)
        rows['fall-2-250-1', 200000][9] = 1.
        with self.assertRaises(ValueError):
            compare(rows, RUN['fixture'])

    def test_seam_control_cannot_mask_a_new_pair_or_a_union_failure(self):
        check = self.current['verify_contacts']
        event = [3376500, 2, 9]
        control = {'rejected': 1, 'pairs': [event]}
        check({'five-powered': control}, RUN['fixture'])
        for key in ('union-powered', 'five-control', 'union-control'):
            with self.assertRaises(ValueError):
                check({key: control}, RUN['fixture'])
        for pairs in ([event, event], [[3376500, 2, 8]], [[3376501, 2, 9]]):
            with self.assertRaises(ValueError):
                check({'five-powered': dict(rejected=len(pairs), pairs=pairs)}, RUN['fixture'])


if __name__ == '__main__':
    unittest.main()
