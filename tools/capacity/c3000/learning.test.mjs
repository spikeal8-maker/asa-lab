import assert from 'node:assert/strict';
import test from 'node:test';
import { learning, prepareCourse } from './learning.mjs';

const classroomId = '20cf9d7f-8afb-4975-8e08-c03681c55a64';
const courseRunId = '08b23961-4c79-4759-a0db-33bf49199bb1';
const lessonId = '87a2bd12-6212-4c81-b070-48dc76fa868e';
const completedAt = '2026-12-22T09:30:25.123Z';
const material = { id: lessonId, kind: 'material', completedAt: null };
const fixture = { kind: 'seat', courseRunId };
const list = (...lessons) => ({
  items: [{ id: courseRunId, status: 'open', sections: [{ lessons }] }],
});

test('course setup issues one reading lesson to a fresh classroom', async () => {
  const request = async (op, path, { method, body }) => {
    assert.equal(op, 'setup.issue-material');
    assert.equal(path, `/api/classrooms/${classroomId}/study-material`);
    assert.equal(method, 'POST');
    assert.match(body.requestKey, /^[a-zA-Z0-9._:-]{8,64}$/);
    assert.ok(body.instructions);
    assert.equal(body.learnerIds, undefined);
    return { runId: courseRunId };
  };
  assert.deepEqual(await prepareCourse(request, classroomId), { courseRunId });
  await assert.rejects(prepareCourse(request, '../invalid'), /invalid-id/);
  await assert.rejects(
    prepareCourse(async () => ({}), classroomId),
    /invalid-id/,
  );
});

for (const [kind, scope] of [
  ['seat', 'me'],
  ['account', 'account'],
]) {
  test(`course session for ${kind} sends study heartbeats and reads progress back`, async () => {
    const base = `/api/class-join/${scope}/course-runs`;
    const url = `${base}/${courseRunId}/lessons/${lessonId}`;
    const studies = [];
    let reads = 0;
    let done = null;
    const request = async (op, path, options = {}) => {
      if (path === base) {
        reads++;
        assert.equal(op, 'read.course-list');
        assert.equal(options.method ?? 'GET', 'GET');
        return list({ ...material, completedAt: done });
      }
      if (path === `${url}/help`) {
        assert.equal(op, 'read.course-help');
        return { status: 'none', revision: 0 };
      }
      assert.equal(options.method, 'POST');
      if (path === `${url}/study`) {
        studies.push(options.body);
        return { writable: true };
      }
      assert.equal(path, `${url}/progress`);
      assert.deepEqual(options.body, { completed: true });
      done = completedAt;
      return { completedAt };
    };
    const actor = await learning({ fixture: { kind, courseRunId }, request });
    await actor.tick(0);
    await actor.tick(1);
    await actor.finish();
    assert.equal(reads, 2);
    assert.equal(done, completedAt);
    assert.deepEqual(
      studies.map((s) => s.seq),
      [0, 1, 2],
    );
    assert.equal(studies[0].seconds, 0);
    assert.ok(studies[0].session);
    assert.ok(studies.every((s) => s.session === studies[0].session && !s.videos.length));
  });
}

test('course refuses wrong, ambiguous or stale lesson before writes', async () => {
  for (const data of [
    { items: [] },
    list({ ...material, kind: 'assignment' }),
    list(material, { ...material, id: classroomId }),
    list({ ...material, completedAt }),
    list({ ...material, id: '../invalid' }),
  ]) {
    const request = async (op) => {
      assert.equal(op, 'read.course-list');
      return data;
    };
    await assert.rejects(learning({ fixture, request }), /learning-/);
  }
});

test('course fails on unavailable study, malformed progress and wrong read-back', async () => {
  for (const stage of ['study', 'receipt', 'verify']) {
    const request = async (op) => {
      if (op === 'read.course-list') return list(material);
      if (op === 'write.course-study') return { writable: stage !== 'study' };
      if (op === 'read.course-help') return { status: 'none', revision: 0 };
      return { completedAt: stage === 'receipt' ? null : completedAt };
    };
    if (stage === 'study') {
      await assert.rejects(learning({ fixture, request }), /study-not-writable/);
    } else {
      const actor = await learning({ fixture, request });
      await assert.rejects(actor.finish(), stage === 'receipt' ? /unconfirmed/ : /mismatch/);
    }
  }
});
