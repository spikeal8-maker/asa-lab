import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, plan, shardIds, timing, modules } from './plan.mjs';
import { checkPacket } from './worker.mjs';
import { client, runtime, assertTarget, origin } from './client.mjs';
import { isolated, provision } from './host.mjs';
import { merge, record, summary, combine } from './stats.mjs';

const sha = 'a'.repeat(40);
const runId = randomUUID();

test('same 3000 people in every module, no drift across shards, both admissions', () => {
  for (const mix of [
    ...modules,
    'mixed',
    'festival',
    'scratch>games>learning',
    'blocks=70,games=30>blocks=10,games=90',
  ]) {
    for (const users of [30, 60, 100, 300, 1000, 3000]) {
      for (const arrival of ['burst', 'ramp'])
        for (const admission of ['warm', 'fresh']) {
          const p = plan({ mix, users, shards: 7, arrival, admission });
          const ids = Array.from({ length: 7 }, (_, s) => shardIds(p, s)).flat();
          assert.equal(new Set(ids).size, users);
          assert.equal(ids.length, users);
          for (const [i, map] of p.phases.entries()) {
            assert.equal(map.length, users);
            if (modules.includes(mix)) assert.equal(p.counts[i][mix], users);
            for (const id of ids) {
              const t = timing(p, i, id);
              assert.ok(t.open >= i * p.slotMs && t.open < i * p.slotMs + p.rampMs);
              assert.ok(t.steady >= t.open + 10000);
              assert.ok(t.steady + (t.rounds - 1) * t.intervalMs + t.stagger < t.finish);
            }
          }
        }
    }
  }
});

test('same seats can change subject at a fixed time with exact custom proportions', () => {
  const p = plan({ mix: 'scratch=70,games=30>scratch=10,games=90', users: 3000, shards: 2 });
  assert.deepEqual(
    p.counts.map((c) => [c.blocks, c.games]),
    [
      [2100, 900],
      [300, 2700],
    ],
  );
  assert.deepEqual(describe(p).shardSizes, [1500, 1500]);
  assert.deepEqual(plan(p.config), p);
  assert.equal(timing(p, 1, 1).steady - timing(p, 0, 1).steady, p.slotMs);
  assert.equal(plan({ users: 3000 }).counts[0].blocks, 1200);
  assert.equal(timing(plan({ mix: 'learning' }), 0, 1).rounds, 90);
  assert.equal(timing(plan({ mix: 'scratch' }), 0, 1).rounds, 30);
});
test('fail closed on invalid mix, time and allocation', () => {
  for (const mix of [
    '',
    'games=60',
    'bad=100',
    'scratch=50,blocks=50',
    'games=-1',
    'constructor',
    'mixed>',
    'games=100=0',
    'memory=1.5',
  ])
    assert.throws(() => plan({ mix }));
  for (const options of [
    { users: 3001 },
    { shards: 0 },
    { users: 3, shards: 4 },
    { seconds: 0 },
    { admission: 'none' },
    { users: 3.2 },
    { arrival: 'auto' },
    { scale: 61 },
  ])
    assert.throws(() => plan(options));
});
test('production and non-loopback DB blocked, even with explicit opt in', () => {
  const e = {
    NODE_ENV: 'test',
    ASA_C3000: 'disposable',
    APP_DATABASE_URL:
      'postgresql://asalab_app:' + 'a'.repeat(32) + '@127.0.0.1:5432/asa_c3000_test',
    ASA_BLOCKS_RUNTIME_ORIGIN: origin,
    ASA_OBJECT_STORAGE_ENDPOINT: 'http://127.0.0.1:19000',
    ASA_OBJECT_STORAGE_BUCKET: 'capacity-fixture',
  };
  isolated(e);
  for (const patch of [
    { NODE_ENV: 'production' },
    { ASA_C3000: 'yes' },
    { APP_DATABASE_URL: e.APP_DATABASE_URL.replace('_test', '') },
    { APP_DATABASE_URL: e.APP_DATABASE_URL.replace('127.0.0.1', 'example.org') },
  ])
    assert.throws(() => isolated({ ...e, ...patch }));
});
test('no off-site requests, no redirects and reject wrong marker before login', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls++;
    assert.equal(new URL(url).origin, origin);
    assert.equal(init.redirect, 'error');
    return new Response('{}', { headers: { 'x-c3000-run': 'wrong' } });
  });
  const request = client(runtime(runId), () => 'p0.blocks');
  await assert.rejects(request('read.test', 'https://example.invalid'));
  await assert.rejects(request('read.test', '/api/x/../../../control'));
  assert.equal(calls, 0);
  await assert.rejects(assertTarget(runId), /marker/);
  assert.equal(calls, 1);
});
test('distributed percentile is not the mean of worker percentiles, timeouts counted', () => {
  const a = {},
    b = {};
  record(a, 'p0.games.read', 2, 200, true, 0, 0, 98);
  record(b, 'p0.games.read', 10000, 0, false, 0, 0, 2);
  const metric = summary(combine([a, b])['p0.games.read']);
  assert.equal(metric.p95, 2);
  assert.equal(metric.p99, 10000);
  assert.equal(metric.errors, 2);
});
function pair() {
  const p = plan({ users: 2, shards: 2, mix: 'games', seconds: 20 });
  return [0, 1].map((shard) => {
    const book = {};
    for (const op of ['opened', 'verified', 'write.answer'])
      record(book, 'p0.games.' + op, 10, 200, true);
    return {
      shard,
      book,
      epoch: 123,
      runId,
      sourceSha: sha,
      planHash: p.hash,
      config: p.config,
      lagP99Ms: 5,
      actors: [{ id: shard, identity: String(shard), ticks: 1, completed: 1 }],
    };
  });
}
test('missing, duplicate, foreign or mismatched generator evidence rejected', () => {
  const [a, b] = pair();
  const report = merge([a, b]);
  assert.equal(report.complete, 2);
  assert.equal(report.capacityAcceptance, 'NOT_ASSESSED');
  assert.equal(report.apiTrial, 'WITHIN_OBSERVED_LIMITS');
  for (const bad of [
    [a],
    [a, a],
    [a, { ...b, runId: 'other' }],
    [a, { ...b, sourceSha: 'b'.repeat(40) }],
    [a, { ...b, epoch: 45 }],
    [a, { ...b, actors: a.actors }],
  ])
    assert.throws(() => merge(bad));
  b.actors[0].identity = '0';
  assert.throws(() => merge([a, b]));
});
test('late, failed or underdelivered work is never positive evidence', () => {
  const [a, b] = pair();
  record(a.book, 'p0.games.write.answer', 10000, 429, false);
  delete b.book['p0.games.verified'];
  b.actors[0].ticks = 0;
  b.lagP99Ms = 300;
  const report = merge([a, b]);
  for (const reason of [
    'write-errors',
    'latency',
    'missing-evidence',
    'incomplete-or-unverified',
    'generator-delay',
  ])
    assert.ok(report.problems.includes(reason));
});
test('per-class provisioning creates fresh courses for every wave without leaking credentials', async (t) => {
  const p = plan({ users: 31, mix: 'courses>courses', shards: 2 });
  let issued = 0,
    seat = 0;
  t.mock.method(globalThis, 'fetch', async (url, { method }) => {
    const path = new URL(url).pathname;
    let data = {};
    if (path === '/api/classrooms') data = { classroom: { id: randomUUID() } };
    if (method === 'GET') data = { classroom: { joinCode: 'unique-class' } };
    if (path.endsWith('/seats'))
      data = { student: { id: randomUUID(), studentCode: 'secret-' + seat++ } };
    if (path.endsWith('/study-material')) {
      issued++;
      data = { runId: randomUUID() };
    }
    return new Response(JSON.stringify(data), {
      status: method === 'GET' ? 200 : 201,
      headers: { 'x-c3000-run': runId },
    });
  });
  const r = runtime(runId);
  const packets = await provision(p, r, sha, false);
  assert.equal(issued, 4);
  for (const packet of packets) {
    checkPacket(packet, sha);
    assert.throws(() => checkPacket(packet, 'f'.repeat(40)));
    const f = packet.fixtures[0];
    assert.notEqual(f.courses[0], f.courses[1]);
    packet.fixtures.push(f);
    assert.throws(() => checkPacket(packet, sha));
  }
  assert.ok(!JSON.stringify(r.book).includes('secret-'));
});
