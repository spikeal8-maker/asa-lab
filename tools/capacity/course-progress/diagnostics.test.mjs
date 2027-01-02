import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import test from 'node:test';
import { auditApi, auditDatabase, instrument, observe, phase, startEpoch } from './diagnostics.mjs';

const config = {
  mix: 'learning',
  seed: 20261016,
  seconds: 60,
  scale: 1,
  shards: 1,
  users: 175,
  pace: 'sync',
  arrival: 'burst',
  admission: 'fresh',
};
function packet(users) {
  const fixtures = Array.from({ length: users }, (_, id) => ({
    id,
    kind: 'seat',
    seatId: 'seat' + id,
    classroomId: 'class',
    courses: ['run'],
    credentials: { code: 'secret' },
  }));
  return { fixtures, config: { ...config, users }, runId: 'trial' };
}

test('the only control change is the gap after preparation; never pull a later epoch forward', () => {
  const original = { config, setupStartedAt: 0, preparedAt: 1000, preparation: 'original' };
  const outside = { ...original, preparation: 'outside' };
  assert.equal(startEpoch(original, 3500, 'original'), 3500);
  assert.equal(startEpoch(outside, 3500, 'outside'), 302000);
  assert.equal(startEpoch(outside, 310000, 'outside'), 310000);
  assert.throws(() => startEpoch(original, 301000, 'original'), /early-start/);
  assert.throws(() => startEpoch(original, 250000, 'original'), /early-start/);
  assert.throws(() => startEpoch(original, 3500, 'outside'), /control/);
  assert.throws(
    () => startEpoch({ ...outside, config: { ...config, shards: 2 } }, 3500, 'outside'),
    /control/,
  );
});

test('server aggregates by phase, route template, status and actual admission decision', async () => {
  const map = new WeakMap();
  let hook;
  const server = {
    addHook(key, handler) {
      assert.equal(key, 'onResponse');
      hook = handler;
    },
  };
  const snapshot = observe({ getHttpAdapter: () => ({ getInstance: () => server }) }, map);
  const post = async (label, status, budget) => {
    const req = {
      method: 'POST',
      url: '/api/secret',
      routeOptions: { url: '/api/:id/progress' },
      headers: { 'x-c3000-phase': label, cookie: 'secret' },
    };
    if (budget) map.set(req, { blockedBudget: budget });
    await hook(req, { statusCode: status });
  };
  await post(phase('setup.create'), 201);
  await post(phase('write.course-study', 0), 200);
  await post(phase('write.course-study', 3), 429, 'session');
  await post(phase('write.course-progress'), 429, 'anonymous_address');
  await post('progress', 429, 'anonymous_address');
  await post('progress', 429);
  await post('secret', 403);
  assert.deepEqual(
    snapshot().map((r) => [r.phase, r.status, r.blockedBudget, r.count]),
    [
      ['setup', 201, null, 1],
      ['study-0', 200, null, 1],
      ['study-3', 429, 'session', 1],
      ['progress', 429, 'anonymous_address', 2],
      ['progress', 429, null, 1],
      ['other', 403, null, 1],
    ],
  );
  assert.doesNotMatch(JSON.stringify(snapshot()), /secret/);
});

test('after 25 errors the read-only audit sees 71 marks, no retry and no change to measured results', async () => {
  const measured = Object.freeze({ stop: true, streak: 25 });
  const stamp = '2026-10-16T12:00:00Z';
  const states = packet(175).fixtures.map(({ id }) => ({
    jar: id + 1,
    receipt: id < 71 ? stamp : undefined,
  }));
  let reads = 0;
  const api = {
    assertTarget: async (run) => assert.equal(run, 'trial'),
    runtime: () => ({ stop: false }),
    client(audit, label, state) {
      assert.equal(label(), 'audit');
      assert.notEqual(audit, measured);
      return async (op, path, options) => {
        assert.equal(options, undefined);
        if (op === 'identity') return 'seat:seat' + (state.jar - 1);
        assert.equal(path, '/api/class-join/me/course-runs');
        reads++;
        return { id: 'lesson', completedAt: state.jar <= 71 ? stamp : null };
      };
    },
    identity: async (request, expected) => assert.equal(await request('identity'), expected),
    findMaterial(data, run) {
      assert.equal(run, 'run');
      return data;
    },
  };
  const report = await auditApi(packet(175), measured, states, api);
  assert.equal(reads, 350);
  assert.deepEqual(report, {
    expected: 175,
    completed: 71,
    receiptMatches: 71,
    receiptMismatches: 0,
    unread: 0,
    unstable: 0,
    missing: 104,
    noReceipt: 104,
  });
  const lost = await auditApi(packet(175), { markerLost: true }, states, {});
  assert.equal(lost.unread, 175);
  assert.equal(lost.issue, 'marker-lost');
});

test('unread, unstable stamps and lost receipts are distinct from missing marks', async () => {
  const states = [{ jar: 1, receipt: '2026-01-01' }, { jar: 2 }, { jar: 3 }];
  const report = await auditApi(packet(3), {}, states, {
    assertTarget() {},
    runtime: () => ({}),
    identity() {},
    findMaterial: (x) => x,
    client(audit, label, state) {
      let reads = 0;
      return async () => {
        if (state.jar === 3) throw Error('private');
        const completedAt = state.jar === 1 && reads++ === 0 ? '2026-01-01' : '2026-01-02';
        return { id: 'lesson', completedAt };
      };
    },
  });
  assert.deepEqual(report, {
    expected: 3,
    unread: 1,
    unstable: 1,
    completed: 1,
    missing: 0,
    receiptMatches: 0,
    receiptMismatches: 1,
    noReceipt: 1,
  });
});

test('database audit uses only the synthetic roster and rejects ambiguous lessons or wrong DB', async () => {
  const aggregate = { seats: 2, targets: 2, marks: 1, completed: 1 };
  const connection = {
    async query(sql, values) {
      if (!values) return { rows: [{ name: 'asa_c3000_test' }] };
      assert.match(sql, /p.run_id=run AND p.lesson_id=lesson AND p.seat_id=seat/);
      assert.doesNotMatch(JSON.stringify(values), /secret/);
      assert.equal(JSON.parse(values[0]).length, 2);
      return { rows: [aggregate] };
    },
  };
  assert.deepEqual(await auditDatabase(connection, packet(2)), aggregate);
  aggregate.targets++;
  await assert.rejects(auditDatabase(connection, packet(2)), /wrong-database-targets/);
  await assert.rejects(
    auditDatabase({ query: async () => ({ rows: [{ name: 'other' }] }) }, packet(2)),
    /disposable/,
  );
});

const pinned = process.env.C3000_PINNED_TOOLS;
test(
  'pinned overlay builds both variants in memory without executing a generator',
  { skip: !pinned },
  () => {
    for (const mode of ['original', 'outside']) {
      const files = instrument(pinned, 'tools/capacity/unused', mode);
      assert.match(files.host, /snapshot = observe/);
      assert.match(files.host, /const setupStartedAt = Date.now/);
      assert.match(files.worker, /api:await auditApi/);
      assert.match(files.client, /state.receipt = result/);
      assert.match(files.learning, /export function findMaterial/);
      for (const key of ['client', 'worker', 'host', 'learning']) {
        const result = spawnSync(process.execPath, ['--input-type=module', '--check'], {
          input: files[key],
          encoding: 'utf8',
        });
        assert.equal(result.status, 0, result.stderr);
      }
    }
  },
);
