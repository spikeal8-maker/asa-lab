import json
import gzip
import secrets
import sqlite3
from contextlib import ExitStack
import threading
import zipfile
import os
import subprocess
import sys
import tempfile
import unittest
import time
from unittest.mock import patch
from pathlib import Path
from datetime import datetime, timedelta, timezone
from collect_logs import Collector, normalize, now, file_timestamp, clean, RETIRE_SECONDS, write_collector_health, write_process_health, linux_resources, resource_warnings
from test_database_diagnostics import DatabaseDiagnosticTests  # Included by the canonical collector test runner.
from test_database_identity import ActualDatabaseIdentityTests, DatabaseIdentityUnitTests
from test_database_progress import ActualDatabaseProgressTests, DatabaseProgressUnitTests, response
from test_compose_required_sources import ObservedComposePolicyTests


def system_classification_fixture(root, compressed):
    """Synthetic fresh, imported and immutable legacy history for Python/API tests."""
    c = Collector(root, {'retentionDays': 365})
    c.reader_format = 2 if compressed else 1
    sources = ('linux:journal', 'linux:kernel', 'docker-lifecycle', 'api', 'web', 'scratch')
    rows = []
    for generation in ('fresh', 'imported', 'legacy'):
        batch = []
        for source in sources:
            payload = {'msg': 'OBS014 fixture', 'module': 'scratch', 'level': 'warn',
                       'path': '/internal/blocks/editor' if source == 'web' else '/api/projects/fixture'}
            event = normalize(source, json.dumps(payload), '2026-10-02T00:00:00.000Z',
                              generation + source, 'generic-application-origin')
            if generation != 'fresh':
                event.update(subsystem='scratch' if source in sources[:3] else 'host', module='scratch')
            batch.append(event)
        if generation == 'imported':
            archive = root / 'synthetic-import.zip'
            with zipfile.ZipFile(archive, 'w') as z:
                z.writestr('manifest.json', json.dumps({'normalized': True, 'count': len(batch)}))
                z.writestr('records/part-00001.jsonl', '\n'.join(map(json.dumps, batch)) + '\n')
            c.import_history(archive)
            c.import_history(archive)
        elif generation == 'legacy':
            # Model retained old bytes and a valid index, with misleading cached hints.
            first = c.db.execute("SELECT seq FROM sqlite_sequence WHERE name='events'").fetchone()[0] + 1
            for event in batch: c.add(event)
            last = c.db.execute("SELECT max(seq) FROM events").fetchone()[0]
            meta = c.write_segment(f'seg-{first:016d}-{last:016d}.jsonl', batch)
            meta.update(subsystems=['audit'], modules=['scratch'])
            c.set_state('segments', {meta['file']: meta})
            c.db.execute('UPDATE events SET published=1,payload=NULL,time=NULL,source=NULL WHERE seq>=?', (first,))
        else:
            for event in batch: c.add(event)
        rows.extend(batch)
    originals = {p.name: p.read_bytes() for p in c.store.glob('seg-*')}
    c.publish()
    return c, rows, originals


def editor_classification_fixture(root, compressed):
    """Six editor names, explicit levels and all three retained-history paths."""
    c = Collector(root, {'retentionDays': 365})
    c.reader_format = 2 if compressed else 1
    rows = []
    for generation in ('fresh', 'imported', 'legacy'):
        batch = []
        for module in ('scratch', 'electronics', 'robotics', 'three-d', 'chess', 'checkers'):
            for level in ('info', 'warn', 'error'):
                payload = {'kind': 'client_diagnostic', 'module': 'blocks' if module == 'scratch' else module,
                           'level': level, 'path': '/api/diagnostics/client', 'message': 'OBS015 failure marker'}
                event = normalize('api', json.dumps(payload), '2026-10-02T00:00:00.000Z',
                                  generation + module + level, 'application-stdout')
                # Input levels are independently known, including old rows without a payload level.
                event['level'] = level
                if generation != 'fresh':
                    event.update(subsystem='audit', module=payload['module'] if generation == 'imported' else 'portal')
                    event.pop('normalizationVersion', None)
                    old_payload = dict(payload); old_payload.pop('level')
                    event['message'] = json.dumps(old_payload)
                batch.append(event)
        if generation == 'imported':
            archive = root / 'synthetic-editor-import.zip'
            with zipfile.ZipFile(archive, 'w') as z:
                z.writestr('manifest.json', json.dumps({'normalized': True, 'count': len(batch)}))
                z.writestr('records/part-00001.jsonl', '\n'.join(map(json.dumps, batch)) + '\n')
            c.import_history(archive); c.import_history(archive)
        elif generation == 'legacy':
            first = c.db.execute("SELECT seq FROM sqlite_sequence WHERE name='events'").fetchone()[0] + 1
            for event in batch: c.add(event)
            last = c.db.execute('SELECT max(seq) FROM events').fetchone()[0]
            meta = c.write_segment(f'seg-{first:016d}-{last:016d}.jsonl', batch)
            meta.update(subsystems=['audit'], modules=['portal'], levels=['error'])
            c.set_state('segments', {meta['file']: meta})
            c.db.execute('UPDATE events SET published=1,payload=NULL,time=NULL,source=NULL WHERE seq>=?', (first,))
        else:
            for event in batch: c.add(event)
        rows.extend(batch)
    originals = {p.name: p.read_bytes() for p in c.store.glob('seg-*')}
    c.publish()
    return c, rows, originals


class CollectorTests(unittest.TestCase):
    def test_web_warning_is_bounded_and_does_not_retain_request_details(self):
        from collect_logs import web_warning
        windows = {}
        def observe(offset, path, status, method='GET'):
            at = (datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=offset)).isoformat()
            row = dict(kind='http_response', method=method, path=path, status=status,
                       client='PRIVATE', extra='PRIVATE')
            return web_warning(windows, normalize('web', json.dumps(row), at, 'PRIVATE'))

        for path, status, method in [('/assets/stale.js', 404, 'GET'),
                                     ('/internal/blocks/vendor/art.svg', 404, 'GET'),
                                     ('/api/class-join', 429, 'POST'), ('/api/auth/login', 401, 'GET'),
                                     ('/api/auth/login', 200, 'POST'), ('/csp-report', 204, 'GET')]:
            for i in range(35):
                self.assertIsNone(observe(i, path, status, method))
        self.assertEqual(windows, {})
        for code, threshold, path, status, method in [
                ('web_probe_burst', 25, '/wp-content/PRIVATE', 404, 'GET'),
                ('web_login_rejected', 12, '/api/auth/login', 401, 'POST'),
                ('web_game_5xx', 3, '/api/games/PRIVATE', 503, 'GET'),
                ('web_other_5xx', 5, '/PRIVATE', 502, 'GET'),
                ('web_csp_reports', 10, '/csp-report', 204, 'POST')]:
            for i in range(threshold - 1):
                self.assertIsNone(observe(55, path, status, method))
            alert = observe(61, path, status, method)
            self.assertEqual((alert['source'], alert['level']), ('web', 'warn'))
            self.assertEqual(json.loads(alert['message']), dict(kind='web_http_alert', code=code,
                             level='warn', threshold=threshold, count=threshold, bucketSeconds=10, buckets=6))
            self.assertIsNone(observe(62, path, status, method))
            self.assertNotIn('PRIVATE', json.dumps([alert, windows]))
            for i in range(70, 361):
                self.assertIsNone(observe(i, path, status, method))
            self.assertLessEqual(len(windows[code]['bins']), 6)
            self.assertIsNotNone(observe(361, path, status, method))
            self.assertIsNone(observe(720, path, status, method))
            self.assertEqual(sum(windows[code]['bins'].values()), 1)

    def test_web_warning_uses_only_new_recent_caddy_events_across_cycles(self):
        with tempfile.TemporaryDirectory() as temp:
            c = Collector(Path(temp), {})
            try:
                created = datetime.now(timezone.utc) - timedelta(minutes=3)
                observed = created + timedelta(minutes=2)
                data = dict(kind='http_response', method='GET', path='/api/games/checkers', status=503)
                def command(args, **kwargs):
                    if args[1] == 'ps':
                        return b'web\npostgres'
                    if args[1] == 'inspect':
                        labels = {'com.docker.compose.project': 'asa-lab-dev',
                                  'com.docker.compose.project.working_dir': str(c.root)}
                        return '\n'.join(json.dumps(dict(Id=service, Created=created.isoformat(),
                            Config=dict(Labels={**labels, 'com.docker.compose.service': service})))
                            for service in ('web', 'postgres')).encode()
                    if args[-1] != 'web':
                        return b''
                    return '\n'.join((observed + timedelta(seconds=i)).isoformat() + ' ' + json.dumps(data)
                                     for i in batch).encode()
                c.command = command
                batch = [0, 1, 2]
                c.docker(history=True)
                self.assertIsNone(c.state('web:alerts:v1'))
                for batch in ([0, 1, 2, 3, 4], [3, 4, 5]):
                    c.set_state('docker:web:recent', created.isoformat())
                    c.docker(history=False)
                rows = [json.loads(gzip.decompress(row[0])) for row in c.db.execute(
                    "SELECT payload FROM events WHERE source='web'")]
                alerts = [r for r in rows if 'web_http_alert' in r['message']]
                self.assertEqual(len(alerts), 1)
                self.assertEqual(alerts[0]['time'], (observed + timedelta(seconds=5)).isoformat(
                    timespec='milliseconds').replace('+00:00', 'Z'))
            finally:
                c.db.close()

    def audit_fixture(self, root, count=8):
        c = Collector(root, {})
        segments = {}
        for i in range(count):
            event = normalize('api', 'retained '+str(i), now(), 'retained-'+str(i))
            c.add(event)
            seq = c.db.execute('SELECT max(seq) FROM events').fetchone()[0]
            meta = c.write_segment(f'seg-{seq:016d}-{seq:016d}.jsonl', [event])
            segments[meta['file']] = meta
            c.db.execute('UPDATE events SET published=1,payload=NULL,time=NULL,source=NULL WHERE seq=?', (seq,))
        c.set_state('segments', segments)
        c.validate_history_index()
        c.set_state('history:audit', {})
        c.db.commit()
        return c

    def test_incremental_audit_bounds_and_fresh_publication(self):
        with tempfile.TemporaryDirectory() as temp, patch('collect_logs.HISTORY_AUDIT_SEGMENTS', 2):
            c = self.audit_fixture(Path(temp))
            try:
                for i in range(4):
                    c.add(normalize('api', 'fresh', now(), 'fresh-'+str(i)))
                    opened = []
                    path_open = Path.open
                    def tracked_open(path, *args, **kwargs):
                        if path.name.startswith('seg-') and args and args[0] == 'rb': opened.append(path.name)
                        return path_open(path, *args, **kwargs)
                    with patch.object(Path, 'open', tracked_open): c.publish()
                    self.assertEqual(len(set(opened)), 2)
                    catalog = json.loads((c.store/'catalog.json').read_text())
                    self.assertEqual(sum(s['count'] for s in catalog['segments']), 9+i)
                    self.assertEqual(catalog['historyAudit']['checked'], (i+1)*2)
                    self.assertEqual(catalog['historyAudit']['state'], 'complete' if i == 3 else 'running')
                    self.assertIsNotNone(catalog['historyAudit']['generation'])
                self.assertIsNotNone(catalog['historyAudit']['lastCompletedAt'])
            finally: c.db.close()

    def interrupted_publication_fixture(self, root, reader, cleanup):
        c = Collector(root, {})
        cleanup.callback(c.db.close)
        c.reader_format = reader
        for i in range(2):
            c.add(normalize('api', 'retained '+str(i), now(), 'retained-'+str(i)))
            c.publish()
        catalog = (c.store/'catalog.json').read_bytes()
        prior = set(c.state('segments'))
        c.add(normalize('api', 'publication pending', now(), 'publication-pending'))
        c.db.commit()
        set_state = c.set_state
        def interrupted(key, value):
            if key == 'segments': raise RuntimeError('publication interrupted before metadata commit')
            return set_state(key, value)
        with patch.object(c, 'set_state', side_effect=interrupted):
            with self.assertRaisesRegex(RuntimeError, 'publication interrupted'):
                c.publish()
        c.db.rollback()
        originals = {p.name: p.read_bytes() for p in c.store.glob('seg-*')}
        missing = set(originals)-prior
        self.assertEqual(len(missing), 1)
        name = missing.pop()
        rows = c.db.execute('SELECT seq,id,published FROM events ORDER BY seq').fetchall()
        self.assertEqual([row[2] for row in rows], [1, 1, 1])
        self.assertEqual((c.store/'catalog.json').read_bytes(), catalog)
        key = (c.private/'segment-verification.key').read_bytes()
        c.db.close()
        c = Collector(root, {})
        cleanup.callback(c.db.close)
        c.reader_format = reader
        self.assertEqual(c.state('history:audit')['state'], 'complete')
        self.assertNotIn(name, c.state('segments'))
        self.assertNotIn(name, {meta['file'] for meta in json.loads(catalog)['segments']})
        self.assertIn(name, c.verified_metadata)
        self.assertIsNotNone(c.db.execute('SELECT 1 FROM segment_verification WHERE name=?', (name,)).fetchone())
        c.db.commit()
        return c, name, catalog, originals, key, rows

    def test_interrupted_publication_metadata_gap_rechecks_before_publish(self):
        for reader in (1, 2):
            with self.subTest(reader=reader), tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
                c, name, _, originals, key, rows = self.interrupted_publication_fixture(Path(temp), reader, cleanup)
                opened = []
                path_open = Path.open
                def tracked_open(path, *args, **kwargs):
                    if path.name == name and args and args[0] == 'rb': opened.append(path.name)
                    return path_open(path, *args, **kwargs)
                with patch('collect_logs.HISTORY_AUDIT_SEGMENTS', 1), patch.object(Path, 'open', tracked_open):
                    c.publish()
                    self.assertIn(name, opened)
                    self.assertEqual(c.state('history:audit')['checked'], 1)
                    self.assertIn(name, c.state('segments'))
                    self.assertIn(name, {meta['file'] for meta in json.loads((c.store/'catalog.json').read_text())['segments']})
                    c.publish(); c.publish()
                self.assertEqual(c.state('history:audit')['state'], 'complete')
                self.assertEqual(c.db.execute('SELECT seq,id,published FROM events ORDER BY seq').fetchall(), rows)
                self.assertEqual({p.name: p.read_bytes() for p in c.store.glob('seg-*')}, originals)
                self.assertEqual((c.private/'segment-verification.key').read_bytes(), key)

    def test_interrupted_publication_metadata_gap_preserves_integrity_failures(self):
        for reader in (1, 2):
            for fault in ('checksum', 'mapping', 'private_metadata', 'catalog_metadata'):
                with self.subTest(reader=reader, fault=fault), tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
                    c, name, _, originals, key, rows = self.interrupted_publication_fixture(Path(temp), reader, cleanup)
                    if fault == 'checksum':
                        raw = gzip.decompress(originals[name]) if reader == 2 else originals[name]
                        corrupt = raw.replace(b'publication pending', b'publication changed')
                        self.assertNotEqual(corrupt, raw)
                        self.assertEqual(len(corrupt), len(raw))
                        (c.store/name).write_bytes(gzip.compress(corrupt, mtime=0) if reader == 2 else corrupt)
                        error = 'checksum differs'
                    elif fault == 'mapping':
                        c.db.execute('UPDATE events SET id=? WHERE seq=?', (bytes.fromhex('f'*64), rows[-1][0]))
                        c.db.commit()
                        error = 'identities differ from private index'
                    else:
                        conflict = {**c.verified_metadata[name], 'sha256': '0'*64}
                        if fault == 'private_metadata':
                            c.set_state('segments', {**c.state('segments'), name: conflict})
                            c.db.commit()
                        else:
                            catalog = json.loads((c.store/'catalog.json').read_text())
                            catalog['segments'].append(conflict)
                            (c.store/'catalog.json').write_text(json.dumps(catalog), encoding='utf-8')
                        error = 'metadata differs from verified history'
                    before = self.history_bytes(c)
                    indexed = c.db.execute('SELECT seq,id,published FROM events ORDER BY seq').fetchall()
                    with patch('collect_logs.HISTORY_AUDIT_SEGMENTS', 1):
                        with self.assertRaisesRegex(RuntimeError, error): c.publish()
                    self.assertEqual(c.state('history:audit')['state'], 'error')
                    with self.assertRaisesRegex(RuntimeError, 'previously failed'): c.publish()
                    self.assertEqual(self.history_bytes(c), before)
                    self.assertEqual(c.db.execute('SELECT seq,id,published FROM events ORDER BY seq').fetchall(), indexed)
                    self.assertEqual((c.private/'segment-verification.key').read_bytes(), key)

    def test_interrupted_publication_sticky_error_requires_successful_cold_audit(self):
        for reader in (1, 2):
            for corrupt_startup in (False, True):
                with self.subTest(reader=reader, corrupt_startup=corrupt_startup), tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
                    root = Path(temp)
                    c, name, catalog, originals, key, rows = self.interrupted_publication_fixture(root, reader, cleanup)
                    path_open = Path.open
                    def unavailable(path, *args, **kwargs):
                        if path.name == name and args and args[0] == 'rb': raise OSError('synthetic temporary segment read failure')
                        return path_open(path, *args, **kwargs)
                    with patch('collect_logs.HISTORY_AUDIT_SEGMENTS', 1), patch.object(Path, 'open', unavailable):
                        with self.assertRaisesRegex(RuntimeError, 'synthetic temporary segment read failure'): c.publish()
                    self.assertEqual(c.state('history:audit')['state'], 'error')
                    with self.assertRaisesRegex(RuntimeError, 'previously failed'): c.publish()
                    failed_audit = c.state('history:audit')
                    self.assertEqual(self.history_bytes(c), {**originals, 'catalog.json': catalog})
                    c.db.close()
                    if corrupt_startup:
                        retained = sorted(originals)[0]
                        raw = gzip.decompress(originals[retained]) if reader == 2 else originals[retained]
                        corrupt = raw.replace(b'retained 0', b'corrupt! 0')
                        self.assertNotEqual(corrupt, raw)
                        self.assertEqual(len(corrupt), len(raw))
                        (c.store/retained).write_bytes(gzip.compress(corrupt, mtime=0) if reader == 2 else corrupt)
                    before = self.history_bytes(c)
                    opened = []
                    def tracked_open(path, *args, **kwargs):
                        if path.name.startswith('seg-') and args and args[0] == 'rb': opened.append(path.name)
                        return path_open(path, *args, **kwargs)
                    with patch.object(Path, 'open', tracked_open):
                        if corrupt_startup:
                            with self.assertRaisesRegex(RuntimeError, 'checksum differs'): Collector(root, {})
                        else:
                            recovered = Collector(root, {})
                            cleanup.callback(recovered.db.close)
                    if not corrupt_startup:
                        self.assertEqual(set(opened), set(originals))
                        self.assertEqual(recovered.state('history:audit')['state'], 'complete')
                        recovered.reader_format = reader
                        with patch('collect_logs.HISTORY_AUDIT_SEGMENTS', 1): recovered.publish()
                        self.assertIn(name, recovered.state('segments'))
                        self.assertEqual({p.name: p.read_bytes() for p in recovered.store.glob('seg-*')}, originals)
                    else:
                        db = sqlite3.connect((c.private/'index.sqlite').as_uri()+'?mode=ro', uri=True)
                        try:
                            self.assertEqual(json.loads(db.execute("SELECT value FROM state WHERE key='history:audit'").fetchone()[0]), failed_audit)
                            self.assertEqual(db.execute('SELECT seq,id,published FROM events ORDER BY seq').fetchall(), rows)
                        finally: db.close()
                        self.assertEqual(self.history_bytes(c), before)
                    self.assertEqual((c.private/'segment-verification.key').read_bytes(), key)

    def test_cold_gap_receipt_cannot_be_replaced_by_unverified_content(self):
        for reader in (1, 2):
            for fault in ('none', 'same_id_content', 'receipt', 'key_loss'):
                with self.subTest(reader=reader, fault=fault), tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
                    root = Path(temp)
                    c, name, _, originals, key, rows = self.interrupted_publication_fixture(root, reader, cleanup)
                    path_open = Path.open
                    def unavailable(path, *args, **kwargs):
                        if path.name == name and args and args[0] == 'rb': raise OSError('synthetic temporary gap read failure')
                        return path_open(path, *args, **kwargs)
                    with patch('collect_logs.HISTORY_AUDIT_SEGMENTS', 1), patch.object(Path, 'open', unavailable):
                        with self.assertRaisesRegex(RuntimeError, 'synthetic temporary gap read failure'): c.publish()
                    with self.assertRaisesRegex(RuntimeError, 'previously failed'): c.publish()
                    failed_audit = c.state('history:audit')
                    self.assertEqual(failed_audit['state'], 'error')
                    if fault == 'receipt':
                        c.db.execute('UPDATE segment_verification SET proof=? WHERE name=?', ('0'*64, name))
                        c.db.commit()
                    receipt = c.db.execute('SELECT proof,metadata FROM segment_verification WHERE name=?', (name,)).fetchone()
                    self.assertIsNotNone(receipt)
                    c.db.close()
                    if fault == 'same_id_content':
                        raw = gzip.decompress(originals[name]) if reader == 2 else originals[name]
                        corrupt = raw.replace(b'publication pending', b'publication changed')
                        self.assertNotEqual(corrupt, raw)
                        self.assertEqual(len(corrupt), len(raw))
                        self.assertEqual([json.loads(line)['id'] for line in corrupt.splitlines()],
                                         [json.loads(line)['id'] for line in raw.splitlines()])
                        (c.store/name).write_bytes(gzip.compress(corrupt, mtime=0) if reader == 2 else corrupt)
                    elif fault == 'key_loss':
                        (c.private/'segment-verification.key').unlink()
                    before = self.history_bytes(c)
                    if fault == 'none':
                        recovered = Collector(root, {})
                        cleanup.callback(recovered.db.close)
                        recovered.reader_format = reader
                        self.assertEqual(recovered.state('history:audit')['state'], 'complete')
                        self.assertEqual(recovered.db.execute('SELECT proof,metadata FROM segment_verification WHERE name=?', (name,)).fetchone(), receipt)
                        with patch('collect_logs.HISTORY_AUDIT_SEGMENTS', 1):
                            for _ in range(3): recovered.publish()
                        self.assertEqual(recovered.state('history:audit')['state'], 'complete')
                        self.assertEqual(recovered.state('segments')[name]['sha256'], json.loads(receipt[1])['sha256'])
                        self.assertEqual(recovered.db.execute('SELECT seq,id,published FROM events ORDER BY seq').fetchall(), rows)
                        self.assertEqual({p.name: p.read_bytes() for p in recovered.store.glob('seg-*')}, originals)
                    else:
                        with self.assertRaisesRegex(RuntimeError, 'receipt cannot authenticate missing metadata'):
                            unexpected = Collector(root, {})
                            cleanup.callback(unexpected.db.close)
                        observed = sqlite3.connect((c.private/'index.sqlite').as_uri()+'?mode=ro', uri=True)
                        cleanup.callback(observed.close)
                        self.assertEqual(json.loads(observed.execute("SELECT value FROM state WHERE key='history:audit'").fetchone()[0]), failed_audit)
                        self.assertEqual(observed.execute('SELECT proof,metadata FROM segment_verification WHERE name=?', (name,)).fetchone(), receipt)
                        self.assertEqual(observed.execute('SELECT seq,id,published FROM events ORDER BY seq').fetchall(), rows)
                        self.assertEqual(self.history_bytes(c), before)
                    if fault != 'key_loss':
                        self.assertEqual((c.private/'segment-verification.key').read_bytes(), key)

    def test_retained_descriptor_preserves_cold_cache_and_key_loss_fallback(self):
        for reader in (1, 2):
            for fault in ('receipt', 'key_loss'):
                for corrupt_content in (False, True):
                    with self.subTest(reader=reader, fault=fault, corrupt_content=corrupt_content), tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
                        root = Path(temp)
                        c, name, _, originals, key, rows = self.interrupted_publication_fixture(root, reader, cleanup)
                        c.publish()
                        retained = c.state('segments')[name]
                        if fault == 'receipt':
                            c.db.execute('UPDATE segment_verification SET proof=? WHERE name=?', ('0'*64, name))
                            c.db.commit()
                        c.db.close()
                        if fault == 'key_loss': (c.private/'segment-verification.key').unlink()
                        if corrupt_content:
                            raw = gzip.decompress(originals[name]) if reader == 2 else originals[name]
                            corrupt = raw.replace(b'publication pending', b'publication changed')
                            self.assertNotEqual(corrupt, raw)
                            self.assertEqual(len(corrupt), len(raw))
                            (c.store/name).write_bytes(gzip.compress(corrupt, mtime=0) if reader == 2 else corrupt)
                        before = self.history_bytes(c)
                        if corrupt_content:
                            with self.assertRaisesRegex(RuntimeError, 'checksum differs'):
                                unexpected = Collector(root, {})
                                cleanup.callback(unexpected.db.close)
                            self.assertEqual(self.history_bytes(c), before)
                        else:
                            recovered = Collector(root, {})
                            cleanup.callback(recovered.db.close)
                            self.assertEqual(recovered.state('history:audit')['state'], 'complete')
                            self.assertEqual(recovered.verified_metadata[name]['sha256'], retained['sha256'])
                            self.assertEqual(recovered.db.execute('SELECT seq,id,published FROM events ORDER BY seq').fetchall(), rows)
                            proof, metadata = recovered.db.execute('SELECT proof,metadata FROM segment_verification WHERE name=?', (name,)).fetchone()
                            self.assertNotEqual(proof, '0'*64)
                            self.assertEqual(json.loads(metadata)['sha256'], retained['sha256'])
                            self.assertEqual(self.history_bytes(recovered), before)
                        if fault == 'key_loss':
                            replacement_key = (c.private/'segment-verification.key').read_bytes()
                            self.assertEqual(len(replacement_key), 32)
                            self.assertNotEqual(replacement_key, key)
                        else:
                            self.assertEqual((c.private/'segment-verification.key').read_bytes(), key)

    def test_warm_gap_verified_checksum_allows_full_receipt_fallback(self):
        for reader in (1, 2):
            with self.subTest(reader=reader), tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
                c, name, _, originals, key, rows = self.interrupted_publication_fixture(Path(temp), reader, cleanup)
                checksum = c.verified_metadata[name]['sha256']
                c.db.execute('UPDATE segment_verification SET proof=? WHERE name=?', ('0'*64, name))
                c.db.commit()
                with patch('collect_logs.HISTORY_AUDIT_SEGMENTS', 1): c.publish()
                self.assertEqual(c.state('segments')[name]['sha256'], checksum)
                proof, metadata = c.db.execute('SELECT proof,metadata FROM segment_verification WHERE name=?', (name,)).fetchone()
                self.assertNotEqual(proof, '0'*64)
                self.assertEqual(json.loads(metadata)['sha256'], checksum)
                self.assertEqual(c.db.execute('SELECT seq,id,published FROM events ORDER BY seq').fetchall(), rows)
                self.assertEqual({p.name: p.read_bytes() for p in c.store.glob('seg-*')}, originals)
                self.assertEqual((c.private/'segment-verification.key').read_bytes(), key)

    def test_incremental_audit_same_size_corruption_is_terminal(self):
        with tempfile.TemporaryDirectory() as temp, patch('collect_logs.HISTORY_AUDIT_SEGMENTS', 2):
            c = self.audit_fixture(Path(temp))
            try:
                target = sorted(c.store.glob('seg-*'))[-1]
                data = target.read_bytes(); target.write_bytes(data.replace(b'retained 7', b'corrupt! 7'))
                self.assertEqual(target.stat().st_size, len(data))
                for _ in range(3): c.publish()
                before = (c.store/'catalog.json').read_bytes()
                with self.assertRaisesRegex(RuntimeError, 'checksum'): c.publish()
                self.assertEqual(c.state('history:audit')['state'], 'error')
                with self.assertRaisesRegex(RuntimeError, 'previously failed'): c.publish()
                self.assertEqual((c.store/'catalog.json').read_bytes(), before)
            finally: c.db.close()

    def test_incremental_audit_overdue_is_visible_in_existing_error_health(self):
        with tempfile.TemporaryDirectory() as temp, patch('collect_logs.HISTORY_AUDIT_SEGMENTS', 2):
            root = Path(temp); c = self.audit_fixture(root)
            try:
                c.publish(); audit = c.state('history:audit'); audit['deadline'] = 0
                c.set_state('history:audit', audit); c.publish()
                write_collector_health(root, 'ok', now(), sources=[dict(source='api', state='ok')])
                health = json.loads((c.store/'collector-health.json').read_text())
                self.assertEqual(health['state'], 'error')
                self.assertFalse(health['coverageComplete'])
                self.assertEqual(health['historyAudit']['state'], 'overdue')
            finally: c.db.close()

    def test_new_segment_corruption_fails_before_catalog_publication(self):
        with tempfile.TemporaryDirectory() as temp:
            c = Collector(Path(temp), {})
            try:
                c.add(normalize('api', 'fresh', now(), 'fresh'))
                write = c.write_segment
                def corrupt(*args):
                    meta = write(*args); file = c.store/meta['file']
                    file.write_bytes(file.read_bytes().replace(b'fresh', b'wrong'))
                    return meta
                with patch.object(c, 'write_segment', side_effect=corrupt):
                    with self.assertRaisesRegex(RuntimeError, 'checksum'): c.publish()
                self.assertFalse((c.store/'catalog.json').exists())
                self.assertEqual(c.db.execute('SELECT published FROM events').fetchone()[0], 0)
            finally: c.db.close()

    def test_late_audit_completion_stays_incomplete_until_timely_full_pass(self):
        with tempfile.TemporaryDirectory() as temp, patch('collect_logs.HISTORY_AUDIT_SEGMENTS', 2):
            root = Path(temp); c = self.audit_fixture(root, 4)
            try:
                c.publish(); audit = c.state('history:audit'); audit['deadline'] = 0
                c.set_state('history:audit', audit); c.publish()
                self.assertEqual(c.state('history:audit')['state'], 'overdue')
                c.publish()
                write_collector_health(root, 'ok', now(), sources=[dict(source='api', state='ok')])
                self.assertEqual(json.loads((c.store/'collector-health.json').read_text())['state'], 'error')
                c.publish()
                self.assertEqual(c.state('history:audit')['state'], 'complete')
                self.assertFalse(c.state('history:audit')['incomplete'])
            finally: c.db.close()

    @staticmethod
    def open_and_close(root):
        Collector(root,{}).db.close()

    @staticmethod
    def history_bytes(collector):
        return {p.name: p.read_bytes() for p in collector.store.iterdir()
                if p.name == 'catalog.json' or p.name.startswith('seg-')}

    def test_obs011_missing_index_preserves_history_without_recreating_index(self):
        for reader in (1, 2):
            with self.subTest(reader=reader), tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
                root=Path(temp); c=Collector(root,{}); cleanup.callback(c.db.close); c.reader_format=reader
                c.add(normalize('api','retained',now(),'retained')); c.publish()
                before=self.history_bytes(c); c.db.close()
                index=c.private/'index.sqlite'; index.unlink()
                with self.assertRaisesRegex(RuntimeError,'restore.*diagnostic snapshot'): self.open_and_close(root)
                self.assertFalse(index.exists()); self.assertEqual(self.history_bytes(c),before)

    def test_obs011_inconsistent_index_fails_before_history_or_catalog_mutation(self):
        for reader in (1, 2):
            for reopen in (False, True):
                for mode in ('empty','sequence','identity','published_without_file'):
                    with self.subTest(reader=reader,reopen=reopen,mode=mode), tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
                        root=Path(temp); c=Collector(root,{}); cleanup.callback(c.db.close); c.reader_format=reader
                        for i in range(2): c.add(normalize('api','retained '+str(i),now(),str(i)))
                        c.publish(); before=self.history_bytes(c)
                        if mode=='empty': c.db.execute('DELETE FROM events')
                        elif mode=='sequence': c.db.execute("UPDATE sqlite_sequence SET seq=0 WHERE name='events'")
                        elif mode=='identity': c.db.execute('UPDATE events SET id=? WHERE seq=1',(bytes.fromhex('a'*64),))
                        else: c.db.execute('INSERT INTO events(id,published) VALUES(?,1)',(bytes.fromhex('b'*64),))
                        c.db.commit()
                        if reopen:
                            c.db.close()
                            with self.assertRaisesRegex(RuntimeError,'restore.*diagnostic snapshot'): self.open_and_close(root)
                        else:
                            with self.assertRaisesRegex(RuntimeError,'restore.*diagnostic snapshot'): c.publish()
                            c.db.close()
                        self.assertEqual(self.history_bytes(c),before)

    def test_obs011_unknown_orphan_identity_cannot_be_adopted(self):
        for reader in (1,2):
            with self.subTest(reader=reader), tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
                c=Collector(Path(temp),{}); cleanup.callback(c.db.close); c.reader_format=reader
                c.add(normalize('api','private',now(),'private')); c.db.commit()
                c.write_segment('seg-0000000000000001-0000000000000001.jsonl',[normalize('api','foreign',now(),'foreign')])
                before=self.history_bytes(c)
                with self.assertRaisesRegex(RuntimeError,'restore.*diagnostic snapshot'): c.publish()
                self.assertEqual(self.history_bytes(c),before); c.db.close()

    def test_obs011_live_sequence_rollback_without_segments_fails_closed(self):
        with tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
            c=Collector(Path(temp),{}); cleanup.callback(c.db.close); c.add(normalize('api','private',now(),'private'))
            c.db.execute("UPDATE sqlite_sequence SET seq=0 WHERE name='events'")
            with self.assertRaisesRegex(RuntimeError,'restore.*diagnostic snapshot'): c.publish()
            self.assertEqual(self.history_bytes(c),{}); c.db.close()

    def test_obs011_unpublished_payload_identity_fails_before_any_publication(self):
        for reader in (1,2):
            for reopen in (False,True):
                with self.subTest(reader=reader,reopen=reopen), tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
                    root=Path(temp); c=Collector(root,{}); cleanup.callback(c.db.close); c.reader_format=reader
                    c.add(normalize('api','retained',now(),'retained')); c.publish()
                    c.add(normalize('api','pending',now(),'pending'))
                    c.db.execute('UPDATE events SET id=? WHERE published=0',(bytes.fromhex('c'*64),)); c.db.commit()
                    before=self.history_bytes(c)
                    if reopen:
                        c.db.close()
                        with self.assertRaisesRegex(RuntimeError,'restore.*diagnostic snapshot'): self.open_and_close(root)
                    else:
                        with self.assertRaisesRegex(RuntimeError,'restore.*diagnostic snapshot'): c.publish()
                    self.assertEqual(self.history_bytes(c),before)

    def test_obs011_segment_collision_preserves_bytes_and_identical_replay(self):
        for reader in (1,2):
            with self.subTest(reader=reader), tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
                c=Collector(Path(temp),{}); cleanup.callback(c.db.close); c.reader_format=reader
                name='seg-0000000000000001-0000000000000001.jsonl'
                event=normalize('api','immutable',now(),'immutable'); meta=c.write_segment(name,[event])
                before=self.history_bytes(c); self.assertEqual(c.write_segment(name,[event]),meta)
                with self.assertRaisesRegex(RuntimeError,'collision.*restore.*diagnostic snapshot'):
                    c.write_segment(name,[{**event,'message':'different bytes, same identity'}])
                self.assertEqual(self.history_bytes(c),before); c.db.close()

    def test_obs011_atomic_competing_segment_creation_never_clobbers(self):
        for reader in (1,2):
            for identical in (False,True):
                with self.subTest(reader=reader,identical=identical), tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
                    c=Collector(Path(temp),{}); cleanup.callback(c.db.close); c.reader_format=reader
                    event=normalize('api','first writer',now(),'first')
                    other=event if identical else normalize('api','second writer',now(),'second')
                    name='seg-0000000000000001-0000000000000001.jsonl'
                    barrier=threading.Barrier(2); link=os.link; outcomes=[]
                    def competing_link(*args,**kwargs):
                        barrier.wait(timeout=5); return link(*args,**kwargs)
                    def write(entry):
                        try: outcomes.append(c.write_segment(name,[entry]))
                        except Exception as exc: outcomes.append(exc)
                    with patch('collect_logs.os.link',side_effect=competing_link):
                        threads=[threading.Thread(target=write,args=(e,)) for e in (event,other)]
                        for thread in threads: thread.start()
                        for thread in threads: thread.join(timeout=10)
                    self.assertEqual(sum(isinstance(v,dict) for v in outcomes),2 if identical else 1)
                    if not identical: self.assertTrue(any(isinstance(v,RuntimeError) for v in outcomes))
                    raw=next(c.store.glob('seg-*')).read_bytes()
                    if reader==2: raw=gzip.decompress(raw)
                    self.assertIn(json.loads(raw),[event,other]); c.db.close()

    def test_obs011_valid_restart_keeps_gapped_sequences_and_retired_history(self):
        with tempfile.TemporaryDirectory() as temp, ExitStack() as cleanup:
            root=Path(temp); c=Collector(root,{}); cleanup.callback(c.db.close)
            event=normalize('api','first',now(),'first'); c.add(event); c.add(event)
            c.add(normalize('api','third',now(),'third')); c.publish(); c.db.close()
            c=Collector(root,{}); c.reader_format=2; c.publish(); c.db.close()
            c=Collector(root,{}); c.reader_format=2; c.publish()
            self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0],2)
            self.assertEqual(sum(s['count'] for s in json.loads((c.store/'catalog.json').read_text())['segments']),2)
            c.db.close()

    def test_real_hardlinked_publication_temps_do_not_modify_foreign_sentinel(self):
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as foreign:
            root = Path(directory).resolve(); collector = Collector(root, {'project': 'fixture'})
            sentinel = Path(foreign) / 'sentinel'; sentinel.write_bytes(b'foreign-data')
            segment = 'seg-0000000000000001-0000000000000001.jsonl'
            for name in ('collector-health.tmp', 'collector-process.tmp', 'catalog.tmp', segment + '.tmp', 'collector-health.json', 'collector-process.json'):
                os.link(sentinel, collector.store / name)
            os.link(sentinel, collector.private / 'windows-cursors.json')
            write_collector_health(root, 'ok')
            write_process_health(root, {'nonce': 'fixture'})
            event = normalize('api', 'fixture', now(), 'fixture')
            collector.add(event)
            collector.write_segment(segment, [event])
            collector.publish()
            if os.name == 'nt':
                with patch.object(collector, 'command', return_value=b'{"events":[],"sources":[]}'):
                    collector.windows()
            self.assertEqual(sentinel.read_bytes(), b'foreign-data')
            self.assertEqual(json.loads((collector.store / 'collector-health.json').read_text())['state'], 'ok')
            self.assertEqual(json.loads((collector.store / 'collector-process.json').read_text())['nonce'], 'fixture')
            self.assertTrue(json.loads((collector.store / 'catalog.json').read_text())['segments'])
            collector.db.close()

    def test_linux_proc_memory_cpu_delta_and_pressure_are_advisory_samples(self):
        with tempfile.TemporaryDirectory() as directory:
            proc = Path(directory); (proc/'sys/vm').mkdir(parents=True)
            (proc/'meminfo').write_text('MemTotal: 67108864 kB\nMemAvailable: 6291456 kB\nCommitLimit: 71827456 kB\nCommitted_AS: 66060288 kB\nSwapTotal: 4194304 kB\nSwapFree: 2097152 kB\n')
            (proc/'sys/vm/overcommit_memory').write_text('0')
            (proc/'stat').write_text('cpu 100 0 100 800 0 0 0 0 10 0\n')
            first, counters = linux_resources(proc)
            self.assertNotIn('cpuPercent', first)
            self.assertEqual(first['memoryAvailableBytes'], 6291456*1024)
            self.assertIn('host_commit_pressure', resource_warnings(first))
            self.assertNotIn('host_memory_low', resource_warnings(first))
            (proc/'stat').write_text('cpu 150 0 100 850 0 0 0 0 10 0\n')
            second, _ = linux_resources(proc, counters); self.assertEqual(second['cpuPercent'], 50)
            self.assertNotIn('host_commit_pressure', resource_warnings({**first, 'commitAvailableBytes': first['commitLimitBytes']//2}))
            self.assertNotIn('host_commit_pressure', resource_warnings({**first, 'commitPolicy': 1}))
            self.assertIn('host_memory_low', resource_warnings({**first, 'memoryAvailableBytes': first['memoryTotalBytes']//100}))
            (proc/'meminfo').write_text('MemTotal: 1 kB\n')
            with self.assertRaises(ValueError): linux_resources(proc)

    def test_journal_bounded_cursor_permission_reset_dedup_and_kernel_oom(self):
        with tempfile.TemporaryDirectory() as directory:
            c = Collector(Path(directory), {})
            at = datetime.now(timezone.utc)
            row = {'__CURSOR': 'opaque-cursor-1', '__REALTIME_TIMESTAMP': str(int(at.timestamp()*1000000)),
                   '_TRANSPORT': 'kernel', 'PRIORITY': '3', 'MESSAGE': 'Out of memory: Killed process 123 password=private-value'}
            with patch('collect_logs.sys.platform', 'linux'), patch('collect_logs.shutil.which', return_value='/usr/bin/journalctl'), patch.object(c, 'journal_batch', return_value=([row], True)):
                c.linux()
            source = json.loads(c.db.execute("SELECT payload FROM sources WHERE name='linux:journal'").fetchone()[0])
            self.assertEqual(source['state'], 'pending'); self.assertEqual(c.state('linux:journal:cursor'), row['__CURSOR'])
            entry = json.loads(gzip.decompress(c.db.execute('SELECT payload FROM events').fetchone()[0]))
            self.assertEqual(entry['subsystem'], 'host'); self.assertIn('kernel_oom', entry['message']); self.assertNotIn('private-value', entry['message'])
            c.set_state('linux:journal:last', 0)
            with patch('collect_logs.sys.platform', 'linux'), patch('collect_logs.shutil.which', return_value='/usr/bin/journalctl'), patch.object(c, 'journal_batch', side_effect=[RuntimeError('Failed to seek cursor'), ([row], False)]):
                c.linux()
            self.assertTrue(c.state('linux:journal:gap')); self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0], 1)
            cursor = c.state('linux:journal:cursor'); c.set_state('linux:journal:last', 0)
            with patch('collect_logs.sys.platform', 'linux'), patch('collect_logs.shutil.which', return_value='/usr/bin/journalctl'), patch.object(c, 'journal_batch', side_effect=PermissionError('system journal access denied')):
                c.linux()
            source = json.loads(c.db.execute("SELECT payload FROM sources WHERE name='linux:journal'").fetchone()[0])
            self.assertEqual(source['state'], 'unavailable'); self.assertEqual(c.state('linux:journal:cursor'), cursor)
            self.assertTrue(Collector.host_segment({'sources': ['linux:journal', 'docker-lifecycle']})); c.db.close()

    def test_docker_lifecycle_is_root_scoped_deduplicated_and_excludes_labels(self):
        with tempfile.TemporaryDirectory() as directory:
            c = Collector(Path(directory), {'project': 'asa-owned'}); c.postgres = 'fixture'
            attrs = {'com.docker.compose.project': 'asa-owned', 'com.docker.compose.project.working_dir': str(c.root),
                     'com.docker.compose.service': 'api', 'secret': 'private-value'}
            stamp = int(time.time()*1e9)
            rows = [dict(Action='oom', timeNano=stamp, Actor={'ID': 'owned', 'Attributes': attrs}),
                    dict(Action='die', timeNano=stamp, Actor={'ID': 'foreign', 'Attributes': {**attrs, 'com.docker.compose.project.working_dir': '/foreign'}})]
            c.command = lambda *args, **kwargs: '\n'.join(json.dumps(row) for row in rows).encode()
            c.lifecycle(); c.lifecycle()
            self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0], 1)
            entry = json.loads(gzip.decompress(c.db.execute('SELECT payload FROM events').fetchone()[0]))
            self.assertEqual(entry['level'], 'error'); self.assertEqual(entry['subsystem'], 'host'); self.assertNotIn('private-value', entry['message'])
            cursor = c.state('docker:lifecycle:through')
            c.command = lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError('unavailable'))
            c.lifecycle(); self.assertEqual(c.state('docker:lifecycle:through'), cursor); c.db.close()

    def test_removed_container_records_possible_known_or_unknown_tail_window(self):
        with tempfile.TemporaryDirectory() as directory:
            c = Collector(Path(directory), {'project': 'asa-owned'}); c.postgres = 'fixture'
            at = datetime.now(timezone.utc); before = (at-timedelta(seconds=20)).isoformat()
            c.set_state('docker:known:recent', before)
            attrs = {'com.docker.compose.project': 'asa-owned', 'com.docker.compose.project.working_dir': str(c.root), 'com.docker.compose.service': 'api'}
            rows = [dict(Action='destroy', timeNano=int(at.timestamp()*1e9), Actor={'ID': cid, 'Attributes': attrs}) for cid in ('known', 'unknown')]
            c.command = lambda *a, **k: '\n'.join(json.dumps(row) for row in rows).encode()
            c.lifecycle(); c.lifecycle()
            windows = c.state('docker:lifecycle:coverage'); self.assertEqual(len(windows), 2)
            self.assertIsNotNone(windows[0]['possibleUncollectedFrom']); self.assertIsNone(windows[1]['possibleUncollectedFrom'])
            source = json.loads(c.db.execute("SELECT payload FROM sources WHERE name='docker-lifecycle'").fetchone()[0]); self.assertTrue(source['possibleCoverageGap'])
            self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0], 2); c.db.close()

    def test_historical_invitation_path_is_redacted_before_retention(self):
        entry = normalize('api', json.dumps({'path':'/api/classroom-teacher-invitations/private-capability/accept'}), now(), 'fixture')
        self.assertNotIn('private-capability', entry['message'])
        self.assertIn('[redacted]', entry['message'])

    def test_multiline_postgres_metrics_use_csv_and_survive_docker_stats_failure(self):
        import csv, io
        sample = {'connections': 17, 'waits': [{'state': 'active', 'wait_event_type': None, 'count': 2}]}
        stream = io.StringIO(); csv.writer(stream).writerow([json.dumps(sample, indent=2)])
        for broken_stats in (False, True):
            with self.subTest(broken_stats=broken_stats), tempfile.TemporaryDirectory() as temp:
                c = Collector(Path(temp), {}); c.postgres = 'fixture'; c.containers = {'fixture': {}}
                def command(args, **kwargs):
                    if args[1] == 'stats':
                        if broken_stats: raise RuntimeError('stats unavailable')
                        return b'{"Name":"fixture","CPUPerc":"1%"}\n'
                    self.assertIn('TO STDOUT WITH CSV', kwargs['sql'])
                    return stream.getvalue().encode()
                c.command = command; c.telemetry()
                row = c.db.execute('SELECT payload FROM events').fetchone()
                metrics = json.loads(json.loads(gzip.decompress(row[0]))['message'])
                self.assertEqual(metrics['database'], sample)
                self.assertEqual(metrics.get('incomplete', False), broken_stats)
                c.db.close()

    def test_subsystems_group_application_logs_and_preserve_stable_ids(self):
        at = now()
        cases = [('api', {'path':'/api/projects/fixture?ignored=x'}, 'projects'),
                 ('api', {'path':'/api/classrooms/fixture'}, 'classrooms'),
                 ('api', {'path':'/api/auth/refresh'}, 'access'),
                 ('api', {'kind':'client_diagnostic', 'module':'electronics'}, 'electronics'),
                 ('web', {'kind':'http_response', 'path':'/internal/blocks/assets/test.js', 'level':'info', 'status':404}, 'scratch'),
                 ('postgres', {}, 'database'), ('windows:System', {}, 'host')]
        with tempfile.TemporaryDirectory() as temp:
            c = Collector(Path(temp), {})
            events = []
            for source, payload, name in cases:
                entry = normalize(source, json.dumps(payload), at, name)
                self.assertEqual(entry['subsystem'], name)
                self.assertEqual(entry['id'], normalize(source, 'different message', at, name)['id'])
                if source == 'web': self.assertEqual(entry['level'], 'warn')
                events.append(entry)
            # A compaction of historical rows must advertise their inferred groups.
            del events[0]['subsystem']
            meta = c.write_segment('seg-0000000000000001-0000000000000007.jsonl', events)
            self.assertEqual(set(meta['subsystems']), {item[2] for item in cases})
            c.db.close()

    def test_obs015_all_editor_names_and_route_source_priorities(self):
        for module in ('scratch', 'electronics', 'robotics', 'three-d', 'chess', 'checkers'):
            with self.subTest(module=module):
                reported = 'blocks' if module == 'scratch' else module
                event = normalize('api', json.dumps({'kind': 'client_diagnostic', 'module': reported, 'level': 'warn'}), now(), module)
                self.assertEqual((event['module'], event['subsystem'], event['level']), (module, module, 'warn'))
                route = 'blocks' if module == 'scratch' else module
                event = normalize('api', json.dumps({'path': '/api/' + route + '/fixture', 'module': 'electronics', 'level': 'info'}), now(), module)
                self.assertEqual((event['module'], event['subsystem']), (module, module))
        for source, payload, expected in (
            ('linux:journal', {'module': 'chess'}, ('system', 'host')),
            ('linux:journal', {'module': 'robotics'}, ('system', 'host')),
            ('scratch', {'module': 'chess'}, ('scratch', 'scratch')),
            ('scratch', {'module': 'robotics'}, ('scratch', 'scratch')),
            ('postgres', {'module': 'chess'}, ('system', 'database')),
            ('postgres', {'module': 'robotics'}, ('system', 'database')),
            ('api', {'kind': 'client_diagnostic', 'module': 'unknown'}, ('portal', 'api')),
            ('api', {'kind': 'client_diagnostic', 'module': 'robotics-extra'}, ('portal', 'api')),
            ('api', {'path': '/api/robotics-extra/fixture'}, ('portal', 'api')),
            ('api', {'path': '/api/robotics.invalid/fixture'}, ('portal', 'api')),
            ('api', {'path': '/api/projects/fixture', 'module': 'chess'}, ('chess', 'projects')),
            ('api', {'path': '/api/projects/fixture', 'module': 'robotics'}, ('robotics', 'projects')),
        ):
            with self.subTest(source=source, payload=payload):
                event = normalize(source, json.dumps(payload), now(), str(payload))
                self.assertEqual((event['module'], event['subsystem']), expected)

    def test_obs015_truncated_json_keeps_classification_collected_before_truncation(self):
        for module in ('scratch', 'electronics', 'robotics', 'three-d', 'chess', 'checkers'):
            payload = {'path': '/api/' + module + '/fixture', 'msg': 'x' * 20000, 'level': 'warn'}
            event = normalize('api', json.dumps(payload), now(), module)
            self.assertTrue(event['truncated'])
            self.assertEqual((event['module'], event['subsystem']), (module, module))
            with tempfile.TemporaryDirectory() as temp:
                c = Collector(Path(temp), {})
                try:
                    self.assertEqual(c.upgrade_file_event(event), event)
                finally: c.db.close()

    def test_obs015_truncated_history_import_preserves_editor_hints_and_source_priority(self):
        for compressed in (False, True):
            with self.subTest(compressed=compressed), tempfile.TemporaryDirectory() as temp:
                root = Path(temp); c = Collector(root, {'retentionDays': 365})
                c.reader_format = 2 if compressed else 1
                try:
                    c.add(normalize('api', 'retained original', now(), 'retained-original'))
                    c.publish()
                    originals = {p.name: p.read_bytes() for p in c.store.glob('seg-*')}
                    rows = []; expected = {}
                    for module in ('scratch', 'electronics', 'robotics', 'three-d', 'chess', 'checkers'):
                        for level in ('info', 'warn', 'error'):
                            event = normalize('api', json.dumps({'path': '/api/' + module + '/fixture', 'msg': 'x' * 20000, 'level': level}), now(), module + level)
                            self.assertTrue(event['truncated'])
                            rows.append(event); expected[event['id']] = (module, module, level)
                    host = normalize('linux:journal', json.dumps({'level': 'warn'}), now(), 'host-control')
                    host.update(module='chess', subsystem='chess', truncated=True)
                    rows.append(host); expected[host['id']] = ('system', 'host', 'warn')
                    database = normalize('audit', json.dumps({'event_type': 'auth.login', 'outcome': 'failed'}), now(), 'database-control', 'product_analytics_events')
                    database.update(subsystem='chess', truncated=True)
                    rows.append(database); expected[database['id']] = ('system', 'analytics', 'error')
                    unknown = normalize('api', 'partial JSON message', now(), 'unknown-hint')
                    unknown.update(subsystem={'untrusted': 'chess'}, truncated=True)
                    rows.append(unknown); expected[unknown['id']] = ('system', 'api', 'info')
                    archive = root/'truncated-editor-history.zip'
                    with zipfile.ZipFile(archive, 'w') as z:
                        z.writestr('manifest.json', json.dumps({'normalized': True, 'count': len(rows)}))
                        z.writestr('records/part-00001.jsonl', '\n'.join(map(json.dumps, rows)) + '\n')
                    archive_bytes = archive.read_bytes()
                    self.assertEqual(c.import_history(archive)['count'], len(rows))
                    self.assertEqual(c.import_history(archive)['count'], len(rows))
                    self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0], len(rows) + 1)
                    imported = {json.loads(gzip.decompress(row[0]))['id']: json.loads(gzip.decompress(row[0]))
                                for row in c.db.execute('SELECT payload FROM events WHERE published=0')}
                    self.assertEqual(set(imported), set(expected))
                    for original in rows:
                        actual = imported[original['id']]
                        self.assertEqual((actual['module'], actual['subsystem'], actual['level']), expected[actual['id']])
                        self.assertEqual(actual['message'], original['message'])
                    c.publish()
                    for file, data in originals.items(): self.assertEqual((c.store/file).read_bytes(), data)
                    self.assertEqual(archive.read_bytes(), archive_bytes)
                    catalog = json.loads((c.store/'catalog.json').read_text(encoding='utf-8'))
                    self.assertEqual(sum(meta['count'] for meta in catalog['segments']), len(rows) + 1)
                    records = []
                    for meta in catalog['segments']:
                        raw = (c.store/meta['file']).read_bytes()
                        if compressed: raw = gzip.decompress(raw)
                        records.extend(json.loads(line) for line in raw.splitlines())
                    for event in records:
                        if event['id'] in expected:
                            self.assertEqual((event['module'], event['subsystem'], event['level']), expected[event['id']])
                finally: c.db.close()

    def test_obs015_editor_import_and_catalog_keep_levels_and_originals(self):
        for compressed in (False, True):
            with self.subTest(compressed=compressed), tempfile.TemporaryDirectory() as temp:
                c, rows, originals = editor_classification_fixture(Path(temp), compressed)
                try:
                    catalog = json.loads((c.store/'catalog.json').read_text(encoding='utf-8'))
                    self.assertEqual(sum(meta['count'] for meta in catalog['segments']), 54)
                    for meta in catalog['segments']:
                        self.assertEqual(set(meta['modules']), {'scratch', 'electronics', 'robotics', 'three-d', 'chess', 'checkers'})
                        self.assertEqual(set(meta['subsystems']), set(meta['modules']))
                        self.assertEqual(set(meta['levels']), {'info', 'warn', 'error'})
                    for file, raw in originals.items(): self.assertEqual((c.store/file).read_bytes(), raw)
                    expected = {row['id']: row for row in rows}
                    seen = []
                    for meta in catalog['segments']:
                        raw = (c.store/meta['file']).read_bytes()
                        if compressed: raw = gzip.decompress(raw)
                        for line in raw.splitlines():
                            event = json.loads(line); seen.append(event['id'])
                            self.assertEqual(event['level'], expected[event['id']]['level'])
                    self.assertEqual(set(seen), set(expected))
                    snapshot = {p.name: p.read_bytes() for p in c.store.glob('seg-*')}
                    c.publish()
                    self.assertEqual({p.name: p.read_bytes() for p in c.store.glob('seg-*')}, snapshot)
                    self.assertEqual(json.loads((c.store/'catalog.json').read_text(encoding='utf-8'))['segments'], catalog['segments'])
                finally: c.db.close()

    def test_obs014_host_source_owns_classification_over_payload(self):
        payload = json.dumps({'module': 'scratch', 'path': '/api/electronics/fixture',
                              'subsystem': 'scratch', 'level': 'warn', 'msg': 'OBS014 fixture'})
        for source in ('linux:journal', 'linux:kernel', 'docker-lifecycle', 'windows:System', 'docker-desktop'):
            with self.subTest(source=source):
                event = normalize(source, payload, now(), 'stable', 'generic-application-origin')
                self.assertEqual(event['subsystem'], 'host')
                self.assertEqual(event['module'], 'system')
                self.assertEqual(event['level'], 'warn')
                self.assertEqual(event['id'], normalize(source, 'other', now(), 'stable')['id'])
                self.assertEqual(json.loads(event['message'])['module'], 'scratch')

    def test_obs014_publish_and_import_classification_preserve_originals(self):
        for compressed in (False, True):
            with self.subTest(compressed=compressed), tempfile.TemporaryDirectory() as temp:
                c, rows, originals = system_classification_fixture(Path(temp), compressed)
                try:
                    catalog = json.loads((c.store / 'catalog.json').read_text(encoding='utf-8'))
                    self.assertEqual(sum(meta['count'] for meta in catalog['segments']), 18)
                    self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0], 18)
                    for name, data in originals.items(): self.assertEqual((c.store / name).read_bytes(), data)
                    by_id = {}
                    for meta in catalog['segments']:
                        data = (c.store / meta['file']).read_bytes()
                        actual = [json.loads(line) for line in (gzip.decompress(data) if meta['file'].endswith('.gz') else data).splitlines()]
                        expected_subsystems = {'host' if e['source'] in ('linux:journal', 'linux:kernel', 'docker-lifecycle')
                                               else 'projects' if e['source'] == 'api' else 'scratch' for e in actual}
                        self.assertEqual(set(meta['subsystems']), expected_subsystems)
                        expected_modules = {'system' if e['source'] in ('linux:journal', 'linux:kernel', 'docker-lifecycle') else e['module'] for e in actual}
                        self.assertEqual(set(meta['modules']), expected_modules)
                        by_id.update((e['id'], e) for e in actual)
                    self.assertEqual(set(by_id), {e['id'] for e in rows})
                    # Only the deliberately retained legacy bytes keep stale outer hints.
                    for event in rows[:12]:
                        stored = by_id[event['id']]
                        self.assertEqual(stored['subsystem'], 'host' if event['source'] in ('linux:journal', 'linux:kernel', 'docker-lifecycle') else 'projects' if event['source'] == 'api' else 'scratch')
                        if event['source'] in ('linux:journal', 'linux:kernel', 'docker-lifecycle'):
                            self.assertEqual(stored['module'], 'system')
                    before = {p.name: p.read_bytes() for p in c.store.glob('seg-*')}
                    c.publish()
                    self.assertEqual({p.name: p.read_bytes() for p in c.store.glob('seg-*')}, before)
                    cached = c.state('classification:system_metadata')
                    catalog = json.loads((c.store / 'catalog.json').read_text(encoding='utf-8'))
                    self.assertTrue(set(cached).issubset({s['file'] for s in catalog['segments']}))
                    with patch('collect_logs.gzip.open', side_effect=AssertionError('redundant classification scan')), patch('builtins.open', side_effect=AssertionError('redundant classification scan')):
                        for meta in catalog['segments']:
                            self.assertEqual(c.system_metadata(meta, cached), meta)
                finally: c.db.close()

    def test_first_startup_failure_publishes_health_without_a_catalog(self):
        with tempfile.TemporaryDirectory() as temp:
            result=subprocess.run([sys.executable,str(Path(__file__).with_name('collect_logs.py')),'--root',temp,'--once'],capture_output=True,timeout=10)
            self.assertNotEqual(result.returncode,0)
            health=json.loads((Path(temp)/'.asa/diagnostics/store/collector-health.json').read_text())
            self.assertEqual(health['state'],'error');self.assertIsNone(health['lastSuccessAt'])
    def test_resource_sample_survives_database_failure_without_sql_or_secrets(self):
        with tempfile.TemporaryDirectory() as temp:
            c=Collector(Path(temp),{});c.postgres='fixture';c.containers={}
            c.command=lambda *args,**kwargs: (_ for _ in ()).throw(RuntimeError('password=private-value'))
            c.telemetry();c.telemetry()
            events=[json.loads(gzip.decompress(row[0])) for row in c.db.execute('SELECT payload FROM events')]
            self.assertEqual(len(events),1);payload=json.loads(events[0]['message'])
            self.assertEqual(events[0]['level'], 'error')
            self.assertTrue(payload['incomplete']);self.assertGreater(payload['host']['diskFreeBytes'],0)
            self.assertNotIn('private-value',events[0]['message']);c.db.close()
    def test_history_reconciliation_is_independent_of_fresh_poll_age(self):
        import csv, io
        with tempfile.TemporaryDirectory() as temp:
            c = Collector(Path(temp), {}); c.postgres = 'fixture'
            stamp = (datetime.now(timezone.utc)-timedelta(days=3)).isoformat()
            row = dict(id='retained-native-id', created_at=stamp, action='fixture')
            queries = []
            def command(args, **kwargs):
                sql = kwargs['sql']; queries.append(sql)
                return response([row]) if '"audit_events"' in sql and ' OR ' not in sql else response([])
            c.command = command
            with patch('collect_logs.time.time', return_value=100000): c.database()
            self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0], 1)
            with patch('collect_logs.time.time', return_value=100121): c.database()
            with patch('collect_logs.time.time', return_value=100242): c.database()
            self.assertEqual(len([s for s in queries if ' OR ' not in s]), 9)
            with patch('collect_logs.time.time', return_value=121601): c.database()
            self.assertEqual(len([s for s in queries if ' OR ' not in s]), 18)
            self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0], 1)
            c.publish(); catalog=json.loads((c.store/'catalog.json').read_text())
            source=next(s for s in catalog['sources'] if s['source']=='database-history:audit_events')
            self.assertIsNotNone(source['retainedFrom']); self.assertEqual(source['state'], 'ok'); c.db.close()

    def test_failed_history_does_not_advance_cursor(self):
        with tempfile.TemporaryDirectory() as temp:
            c=Collector(Path(temp), {}); c.postgres='fixture'
            cursor=(datetime.now(timezone.utc)-timedelta(days=4)).isoformat()
            c.set_state('db:history:audit_events', cursor)
            def command(args, **kwargs):
                if ' OR ' not in kwargs['sql']: raise RuntimeError('bounded query timeout')
                return response([])
            c.command=command; c.database()
            self.assertEqual(c.state('db:history:audit_events'),cursor)
            self.assertIsNone(c.state('db:history:audit_events:completed'))
            self.assertEqual(c.state('db:history:audit_events:span'),15*86400); c.db.close()

    def test_compaction_recovers_after_file_write_without_losing_ids_or_snapshot(self):
        for reopen in (False, True):
            with tempfile.TemporaryDirectory() as temp:
                root=Path(temp); c=Collector(root,{}); c.reader_format=2; ids=set(); metadata={}
                for i in range(256):
                    event=normalize('api','retained '+str(i),now(),str(i)); ids.add(event['id']); c.add(event)
                    meta=c.write_segment(f'seg-{i+1:016d}-{i+1:016d}.jsonl',[event]); metadata[meta['file']]=meta
                c.db.execute('UPDATE events SET published=1'); c.set_state('segments',metadata); c.db.commit()
                with patch.object(c,'compact',side_effect=lambda s,r:(s,r)): c.publish()
                before=json.loads((c.store/'catalog.json').read_text()); write=c.write_segment
                def interrupted(*args): write(*args); raise RuntimeError('simulated power loss')
                c.write_segment=interrupted
                with self.assertRaisesRegex(RuntimeError,'power loss'):c.publish()
                self.assertIsNotNone(c.state('compaction:pending')); c.db.rollback()
                if reopen:
                    c.db.close(); c=Collector(root,{})
                else: c.write_segment=write
                c.reader_format=2; c.publish()
                catalog=json.loads((c.store/'catalog.json').read_text())
                events=[json.loads(line) for s in catalog['segments'] for line in gzip.decompress((c.store/s['file']).read_bytes()).splitlines()]
                self.assertEqual({e['id'] for e in events},ids); self.assertEqual(len(events),256)
                self.assertLess(len(catalog['segments']),256)
                self.assertTrue(all((c.store/s['file']).exists() for s in before['segments']))
                # Finished compaction leaves retired originals with remapped
                # sequences; both restart and another publication remain valid.
                c.db.close(); c=Collector(root,{}); c.reader_format=2; c.publish()
                c.add(normalize('api','after recovery',now(),'later'))
                self.assertGreater(c.db.execute('SELECT max(seq) FROM events').fetchone()[0],288); c.db.close()

    def test_copy_rotation_requires_verified_bytes_and_keeps_repetitions(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp); directory=root/'logs';directory.mkdir(); active=directory/'frpc.log'
            active.write_text('ERROR repeat\nERROR repeat\n',encoding='utf8')
            c=Collector(root,{'includeDockerDesktop':False,'fileSources':[{'source':'tunnel','path':str(directory)}]})
            c.files()
            # Upgrade: the old cursor is at EOF but has no rotation fingerprint.
            c.db.execute("DELETE FROM state WHERE key LIKE 'file:rotation:%'");c.files()
            (directory/'frpc.20261009-000000.log').write_bytes(active.read_bytes()+b'ERROR extra\n')
            active.write_text('ERROR new generation\n',encoding='utf8');c.files();c.files()
            self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0],4)
            (directory/'independent.log').write_text('ERROR repeat\nERROR repeat\n',encoding='utf8');c.files()
            self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0],6);c.db.close()

    def test_transcript_time_is_labelled_and_health_retains_last_success(self):
        with tempfile.TemporaryDirectory() as temp:
            # Use a recent local transcript timestamp: a fixed historical date
            # eventually falls outside Collector's 30-day retention window.
            recent=(datetime.now().astimezone()-timedelta(minutes=2)).strftime('%Y%m%d%H%M%S')
            root=Path(temp); file=root/'backup.log'; file.write_text(f'Start time: {recent}\nbackup complete\nStart time: 99999999999999\n',encoding='utf8')
            c=Collector(root,{'includeDockerDesktop':False,'fileSources':[{'source':'backup','path':str(file)}]});c.files()
            events=[json.loads(gzip.decompress(row[0])) for row in c.db.execute('SELECT payload FROM events')]
            self.assertEqual(len(events),3);self.assertTrue(all(e['timeBasis']=='transcript' for e in events));c.db.close()
            write_collector_health(root,'ok',now()); first=json.loads((root/'.asa/diagnostics/store/collector-health.json').read_text())
            write_collector_health(root,'error',detail='password=private-value')
            health=json.loads((root/'.asa/diagnostics/store/collector-health.json').read_text())
            self.assertEqual(health['lastSuccessAt'],first['lastSuccessAt']);self.assertNotIn('private-value',health['detail'])

    def test_empty_legacy_index_keeps_sequence_after_atomic_swap(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);c=Collector(root,{});c.add(normalize('api','expired',now(),'expired'))
            c.db.execute('DELETE FROM events');c.db.execute("UPDATE sqlite_sequence SET seq=777 WHERE name='events'")
            c.set_state('index:version',1);c.db.commit();c.db.close()
            c=Collector(root,{});c.add(normalize('api','next',now(),'next'))
            self.assertEqual(c.db.execute('SELECT seq FROM events').fetchone()[0],778);c.db.close()

    def test_retirement_clock_starts_after_published_catalog_exclusion(self):
        with tempfile.TemporaryDirectory() as temp:
            c=Collector(Path(temp),{});c.reader_format=2;c.add(normalize('api','old snapshot',now(),'old'));c.publish()
            catalog=json.loads((c.store/'catalog.json').read_text());name=catalog['segments'][0]['file'];file=c.store/name
            # Model a crash after retirement commit but before catalog replacement.
            c.set_state('retired:segments',{name:1});c.db.execute('DELETE FROM events');c.db.commit()
            with patch('collect_logs.time.time',return_value=10000):c.publish()
            self.assertTrue(file.exists());self.assertIsNone(c.state('retired:segments')[name])
            with patch('collect_logs.time.time',return_value=10020):c.publish()
            self.assertTrue(file.exists())
            with patch('collect_logs.time.time',return_value=10020+RETIRE_SECONDS-1):c.publish()
            self.assertTrue(file.exists())
            with patch('collect_logs.time.time',return_value=10020+RETIRE_SECONDS):c.publish()
            self.assertFalse(file.exists());c.db.close()

    def retired_receipt_fixture(self, root, *, compressed=False, gapped=False):
        c = Collector(root, {}); c.reader_format = 2 if compressed else 1
        event = normalize('api', 'retired reference', now(), 'retired-reference')
        c.add(event)
        if gapped:
            c.add(event)
            c.add(normalize('api', 'second reference', now(), 'second-reference'))
        c.publish(); c.publish()  # Persist the original bytes+mapping HMAC receipt.
        catalog_path = c.store/'catalog.json'
        catalog = json.loads(catalog_path.read_text()); name = catalog['segments'][0]['file']
        catalog['segments'] = []; catalog_path.write_text(json.dumps(catalog))
        c.set_state('segments', {}); c.set_state('retired:segments', {name: 1})
        c.set_state('retired:metadata', {}); c.db.execute('DELETE FROM events'); c.db.commit()
        c.db.close()
        return name

    def test_legacy_retirement_recovers_only_authenticated_contiguous_receipt(self):
        for compressed in (False, True):
            with self.subTest(compressed=compressed), tempfile.TemporaryDirectory() as temp:
                root = Path(temp); name = self.retired_receipt_fixture(root, compressed=compressed)
                c = Collector(root, {})
                try:
                    self.assertNotIn(name, c.verified_metadata)
                    c.publish()
                    self.assertFalse((c.store/name).exists())
                    self.assertNotIn(name, c.state('retired:segments'))
                finally: c.db.close()

    def test_legacy_retirement_without_authentic_mapping_fails_before_publication(self):
        for mode in ('missing', 'forged', 'corrupt', 'gapped'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as temp:
                root = Path(temp); name = self.retired_receipt_fixture(root, gapped=mode == 'gapped')
                c = Collector(root, {})
                try:
                    if mode == 'missing': c.db.execute('DELETE FROM segment_verification WHERE name=?', (name,))
                    elif mode == 'forged': c.db.execute('UPDATE segment_verification SET proof=? WHERE name=?', ('0'*64,name))
                    elif mode == 'corrupt':
                        file = c.store/name; file.write_bytes(file.read_bytes().replace(b'retired reference', b'corrupt reference'))
                    c.db.commit()
                    before = self.history_bytes(c)
                    c.add(normalize('api', 'fresh must wait', now(), 'fresh-waits'))
                    with self.assertRaisesRegex(RuntimeError, 'retired segment.*recovery'):
                        c.publish()
                    self.assertEqual(self.history_bytes(c), before)
                    self.assertIn(name, c.state('retired:segments'))
                finally: c.db.close()

    def test_email_redaction_handles_long_identifiers_without_quadratic_delay(self):
        started=time.monotonic()
        for value in ['a'*100000, 'a'*100000+'@invalid', 'a'*100000+'@example.org', 'user.name+tag@example.org']:
            result=clean(value)
            if value.endswith('.org'): self.assertEqual(result,'[email]')
            else: self.assertEqual(result,value)
        self.assertLess(time.monotonic()-started,3)

    def test_corrupt_segment_upgrade_preserves_private_payloads(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);c=Collector(root,{});event=normalize('api','kept private',now(),'kept');c.add(event);c.publish()
            c.set_state('index:version',1)
            c.db.execute('UPDATE events SET id=?,payload=?',(event['id'],json.dumps(event)));c.db.commit()
            file=next(c.store.glob('seg-*.jsonl'));file.write_text('corrupt\n');c.db.close()
            with self.assertRaisesRegex(RuntimeError,'private payloads were preserved'):Collector(root,{})
            import sqlite3
            with sqlite3.connect(root/'.asa/diagnostics/private/index.sqlite') as db:
                self.assertEqual(json.loads(db.execute('SELECT payload FROM events').fetchone()[0])['id'],event['id'])
            db.close()

    def test_source_coverage_uses_actual_source_rows_in_mixed_segment(self):
        with tempfile.TemporaryDirectory() as temp:
            c=Collector(Path(temp),{});c.reader_format=2
            later=now();earlier=(datetime.now(timezone.utc)-timedelta(days=2)).isoformat(timespec='milliseconds').replace('+00:00','Z')
            c.add(normalize('api','old',earlier,'old'));c.add(normalize('scratch','new',later,'new'));c.status('scratch','ok');c.publish()
            cat=json.loads((c.store/'catalog.json').read_text());source=cat['sources'][0]
            self.assertEqual((source['retainedFrom'],source['retainedTo']),(later,later))
            self.assertEqual(cat['segments'][0]['schema'],2);self.assertIn('sha256',cat['segments'][0]);c.db.close()

    def test_short_file_rewrite_is_collected_as_a_new_generation(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);file=root/'test.log';file.write_text('ERROR first\n')
            c=Collector(root,{'includeDockerDesktop':False,'fileSources':[{'source':'test','path':str(file)}]})
            c.files();file.write_text('ERROR other\n');c.files();c.files()
            self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0],2);c.db.close()

    def test_explicit_severity_and_status_override_incidental_error_words(self):
        for value, expected in [(40, 'warn'), (50, 'error'), ('info', 'info'), ('debug', 'info'), ('ERROR', 'error')]:
            self.assertEqual(normalize('api', json.dumps({'level':value,'msg':'The error counter is zero'}), now(), str(value))['level'], expected)
        self.assertEqual(normalize('api', '{"path":"/errors","status":200}', now(), 'ok')['level'], 'info')
        self.assertEqual(normalize('api', '{"status":503}', now(), 'down')['level'], 'error')

    def test_file_json_timestamp_seconds_milliseconds_and_fallback(self):
        stamp = datetime.now(timezone.utc) - timedelta(days=2)
        expected = stamp.isoformat(timespec='milliseconds').replace('+00:00','Z')
        for raw in [json.dumps({'time':stamp.isoformat()}),json.dumps({'timestamp':stamp.isoformat()}),json.dumps({'ts':stamp.timestamp()}),json.dumps({'ts':int(stamp.timestamp()*1000)})]:
            self.assertEqual(file_timestamp(raw, now()), (expected, 'event'))
        fallback = now()
        for raw in ['{"time":"invalid"}', '{"ts":true}', '{"ts":1e30}', '{"time":"2099-01-01T00:00:00Z"}', 'no clock']:
            self.assertEqual(file_timestamp(raw, fallback), (fallback, 'file_mtime'))

    def test_rename_rotation_restart_and_new_file_preserve_occurrences(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);source=root/'source';source.mkdir();file=source/'test.log'
            line=json.dumps({'time':now(),'level':'info','msg':'repeated'})+'\n'
            file.write_text(line+line,encoding='utf8')
            cfg={'includeDockerDesktop':False,'fileSources':[{'source':'test','path':str(source)}]}
            c=Collector(root,cfg);c.files();c.db.commit();c.db.close()
            file.rename(source/'test.log.1');file.write_text(line,encoding='utf8')
            c=Collector(root,cfg);c.files();c.db.commit();self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0],3)
            c.files();c.db.commit();self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0],3);c.db.close()

    def test_legacy_index_and_segments_upgrade_without_changing_ids(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);c=Collector(root,{});event=normalize('api','{"status":500}',now(),'kept');c.add(event);c.publish()
            meta=json.loads((c.store/'catalog.json').read_text())['segments'][0]
            # Recreate the prior private-index representation for upgrade coverage.
            c.set_state('index:version',1)
            c.db.execute('UPDATE events SET id=?,time=?,source=?,payload=?',(event['id'],event['time'],event['source'],json.dumps(event)))
            c.db.execute("UPDATE sqlite_sequence SET seq=777 WHERE name='events'")
            c.db.commit();c.db.close()
            c=Collector(root,{});self.assertIsNone(c.db.execute('SELECT payload FROM events').fetchone()[0]);c.reader_format=2;c.publish()
            catalog=json.loads((c.store/'catalog.json').read_text());self.assertEqual(sum(s['count'] for s in catalog['segments']),1)
            file=c.store/catalog['segments'][0]['file'];self.assertTrue(file.name.endswith('.gz'))
            self.assertEqual(json.loads(gzip.decompress(file.read_bytes()))['id'],event['id'])
            self.assertTrue((c.store/meta['file']).exists()) # old readers keep their immutable snapshot
            c.add(event);c.db.commit();self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0],1)
            c.add(normalize('api','after upgrade',now(),'next'));self.assertGreater(c.db.execute('SELECT max(seq) FROM events').fetchone()[0],777);c.db.close()

    def test_crash_after_segment_write_replay_retires_only_verified_prefix(self):
        with tempfile.TemporaryDirectory() as temp:
            c=Collector(Path(temp),{'retentionDays':3});c.reader_format=2
            old=(datetime.now(timezone.utc)-timedelta(days=2)).isoformat(timespec='milliseconds').replace('+00:00','Z')
            c.add(normalize('api','first',old,'first'))
            write=c.write_segment
            def interrupted(*args):
                write(*args);raise RuntimeError('simulated interruption')
            c.write_segment=interrupted
            with self.assertRaises(RuntimeError):c.publish()
            c.write_segment=write;c.config['retentionDays']=1;c.add(normalize('api','second',now(),'second'));c.publish()
            catalog=json.loads((c.store/'catalog.json').read_text());self.assertEqual(sum(s['count'] for s in catalog['segments']),2)
            self.assertEqual(len(catalog['segments']),1);self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0],2);c.db.close()

    def test_normalized_history_import_is_atomic_and_idempotent(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);c=Collector(root,{});event=normalize('scratch','retained',now(),'archive')
            event.update(requestId='private-value',revision='private-value',windowsRecordId='private-value',windowsEventId=True,timeBasis='private-value')
            archive=root/'old.zip'
            with zipfile.ZipFile(archive,'w') as z:
                z.writestr('manifest.json',json.dumps({'normalized':True,'count':1}))
                z.writestr('records/part-00001.jsonl',json.dumps(event)+'\n')
            c.import_history(archive);c.import_history(archive)
            self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0],1)
            imported=json.loads(gzip.decompress(c.db.execute('SELECT payload FROM events').fetchone()[0]));self.assertNotIn('private-value',json.dumps(imported))
            bad=root/'bad.zip'
            with zipfile.ZipFile(bad,'w') as z:
                z.writestr('manifest.json',json.dumps({'normalized':True,'count':2}))
                z.writestr('records/part-00001.jsonl',json.dumps(normalize('api','new',now(),'bad'))+'\n')
            with self.assertRaises(RuntimeError):c.import_history(bad)
            self.assertEqual(c.db.execute('SELECT count(*) FROM events').fetchone()[0],1);c.db.close()
    def test_replaced_container_collects_current_errors_without_history_delay(self):
        with tempfile.TemporaryDirectory() as temp:
            collector = Collector(Path(temp), {})
            created = datetime.now(timezone.utc) - timedelta(days=2)
            collector.set_state('docker:new-container:recent', (created - timedelta(days=8)).isoformat())
            calls = []
            def command(args, **kwargs):
                if args[1] == 'ps': return b'new-container\npostgres-container'
                if args[1] == 'inspect':
                    records = [dict(Id=cid, Created=created.isoformat(), Config=dict(Labels={'com.docker.compose.project': 'asa-lab-dev', 'com.docker.compose.service': service, 'com.docker.compose.project.working_dir': str(collector.root)})) for cid, service in [('new-container', 'api'), ('postgres-container', 'postgres')]]
                    return '\n'.join(json.dumps(c) for c in records).encode()
                calls.append(args)
                return (now() + ' ERROR startup failure\n').encode()
            collector.command = command
            collector.docker()
            api_calls = [c for c in calls if c[-1] == 'new-container']
            self.assertEqual(len(api_calls), 2)
            self.assertGreater(datetime.fromisoformat(api_calls[0][api_calls[0].index('--since') + 1]), datetime.now(timezone.utc) - timedelta(minutes=6))
            self.assertTrue(all(datetime.fromisoformat(c[c.index('--since') + 1]) >= created for c in api_calls))
            self.assertGreater(collector.db.execute("SELECT count(*) FROM events WHERE source='api'").fetchone()[0], 0)
            collector.db.close()
    @unittest.skipUnless(os.name == 'nt', 'Windows Event Log adapter is host-specific')
    def test_windows_paging_and_channel_recovery(self):
        with tempfile.TemporaryDirectory() as temp:
            subprocess.run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', str(Path(__file__).with_name('test-windows-log-cursors.ps1')), '-TempRoot', temp], check=True, timeout=30)
    def test_secret_cleanup_covers_headers_json_queries_and_metadata(self):
        for raw in ['token=top-secret', 'Cookie: a=first-secret; b=second-secret', 'https://test.invalid/?token=query-secret&x=1', '{"token":"json-secret","requestId":"id-secret","revision":"rev-secret"}', 'postgres://user:db-secret@test.invalid/db']:
            entry = normalize('api', raw, now(), raw)
            text = json.dumps(entry)
            for secret in ['top-secret', 'first-secret', 'second-secret', 'query-secret', 'json-secret', 'id-secret', 'rev-secret', 'db-secret']:
                self.assertNotIn(secret, text)

    def test_equal_lines_are_distinct_occurrences_and_rescan_is_idempotent(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / 'source'; source.mkdir()
            file = source / 'test.log'
            file.write_text('ERROR repeated\nERROR repeated\n', encoding='utf8')
            collector = Collector(root, {'includeDockerDesktop': False, 'fileSources': [{'source': 'test', 'path': str(source)}]})
            collector.files(); collector.db.commit()
            self.assertEqual(collector.db.execute('SELECT count(*) FROM events').fetchone()[0], 2)
            collector.files(); collector.db.commit()
            self.assertEqual(collector.db.execute('SELECT count(*) FROM events').fetchone()[0], 2)
            with file.open('a') as stream: stream.write('ERROR repeated\n')
            collector.files(); collector.db.commit()
            self.assertEqual(collector.db.execute('SELECT count(*) FROM events').fetchone()[0], 3)
            collector.db.close()

    def test_unicode_segments_stay_bounded_and_restart_publishes_existing_data(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp); collector = Collector(root, {})
            for i in range(140): collector.add(normalize('scratch', '🔥' * 16384, now(), str(i)))
            collector.publish()
            catalog = json.loads((collector.store / 'catalog.json').read_text())
            self.assertEqual(sum(s['count'] for s in catalog['segments']), 140)
            self.assertTrue(all(s['bytes'] <= 1024 * 1024 for s in catalog['segments']))
            collector.db.close()
            resumed = Collector(root, {}); resumed.publish()
            self.assertEqual(sum(s['count'] for s in json.loads((resumed.store/'catalog.json').read_text())['segments']), 140)
            resumed.db.close()

    def test_budget_eviction_deletes_exact_private_rows(self):
        with tempfile.TemporaryDirectory() as temp:
            collector = Collector(Path(temp), {'maxBytes': 3 * 1024 * 1024})
            collector.reader_format=2
            host = normalize('linux:journal', 'ERROR system service failure', now(), 'host-error')
            collector.add(host)
            # Random data stays large after compression and exercises real eviction.
            for i in range(400): collector.add(normalize('api', secrets.token_hex(8000), now(), str(i)))
            app = normalize('scratch', 'ERROR important editor failure', now(), 'protected')
            collector.add(app)
            collector.publish()
            catalog = json.loads((collector.store/'catalog.json').read_text())
            self.assertTrue(catalog['trimmed'])
            self.assertIsNone(catalog['errorHistoryLostThrough'])
            retained = sum(s['count'] for s in catalog['segments'])
            self.assertEqual(collector.db.execute('SELECT count(*) FROM events').fetchone()[0], retained)
            self.assertLessEqual(catalog['activeStorageBytes'], 3 * 1024 * 1024)
            kept=[json.loads(line) for s in catalog['segments'] for line in gzip.decompress((collector.store/s['file']).read_bytes()).decode().splitlines()]
            self.assertIn(app['id'],[e['id'] for e in kept])
            self.assertIn(host['id'], [e['id'] for e in kept])
            # An owned VACUUM advances SQLite's schema cookie; it must not be
            # confused with an external index replacement on the next publish.
            collector.publish()
            collector.db.close()

    def test_error_quota_eviction_keeps_a_durable_history_watermark(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            config = {'maxBytes': 3 * 1024 * 1024}
            collector = Collector(path, config)
            collector.reader_format = 2
            for i in range(400):
                collector.add(normalize('api', 'ERROR ' + secrets.token_hex(8000), now(), str(i)))
            host = normalize('linux:journal', 'ERROR system service failure', now(), 'host-error')
            collector.add(host)
            collector.publish()
            catalog = json.loads((collector.store / 'catalog.json').read_text())
            loss = catalog['errorHistoryLostThrough']
            self.assertIsNotNone(loss)
            self.assertTrue(any('linux:journal' in s['sources'] for s in catalog['segments']))
            collector.db.close()
            resumed = Collector(path, config)
            resumed.reader_format = 2
            resumed.publish()
            self.assertEqual(json.loads((resumed.store / 'catalog.json').read_text())['errorHistoryLostThrough'], loss)
            resumed.db.close()


def load_tests(loader, tests, pattern):
    # Existing explicit collector CI entrypoint must run the new regression files;
    # broad discovery already selects them and must not run them twice.
    import fnmatch
    if not pattern or not fnmatch.fnmatch('test_retired_metadata_atomic.py', pattern):
        import test_retired_metadata_atomic, test_retired_successor_recovery
        tests.addTests(loader.loadTestsFromModule(test_retired_metadata_atomic))
        tests.addTests(loader.loadTestsFromModule(test_retired_successor_recovery))
    return tests


if __name__ == '__main__':
    if len(sys.argv) == 4 and sys.argv[1] == '--write-editor-store':
        c, _, _ = editor_classification_fixture(Path(sys.argv[2]), sys.argv[3] == 'gzip')
        c.db.close()
    elif len(sys.argv) == 4 and sys.argv[1] == '--write-system-store':
        c, _, _ = system_classification_fixture(Path(sys.argv[2]), sys.argv[3] == 'gzip')
        c.db.close()
    else: unittest.main()
