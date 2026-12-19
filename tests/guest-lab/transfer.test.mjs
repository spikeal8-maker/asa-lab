import test from 'node:test';
import assert from 'node:assert/strict';
import {
  claimPending,
  clearGuestSession,
  dismissPending,
  pendingKey,
  readPending,
  stagePrompt,
  takePrompt,
  transferTrack,
} from '../../apps/web/src/guest/guestTransfer.ts';
import { translateTrack } from '../../apps/web/src/guest/route.ts';

const draft = {
  app: 'asa.create.drafts.v2',
  id: 'track',
  title: 'Маршрут TT',
  date: '19.12.2026',
  values: ['drive(188)\nleft(55.4)\ndrive(109.3)', 188, 0, 1, 1, 0, '', 65, 25],
};
function storage(data = { draft }) {
  const map = new Map([[pendingKey, JSON.stringify(data)]]);
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
  };
}

test('guest envelopes have bounded size, a known version and a known workshop', () => {
  assert.deepEqual(readPending(storage()).draft, draft);
  for (const invalid of [
    {},
    null,
    { draft: null },
    { draft: { ...draft, app: 'old' } },
    { draft: { ...draft, id: 'unknown' } },
    { draft: { ...draft, values: {} } },
    { draft, prompt: 123 },
    { draft: null, prompt: 'a'.repeat(8001) },
    { draft: { ...draft, values: ['a'.repeat(256001)] } },
  ])
    assert.equal(readPending(storage(invalid)), null);
  assert.equal(
    readPending({
      getItem: () => {
        throw new Error('blocked');
      },
    }),
    null,
  );
});
test('closing the panel cannot erase a newer draft or touch local saves', () => {
  const store = storage();
  store.setItem(draft.app, 'local');
  const item = readPending(store);
  store.setItem(pendingKey, 'new');
  dismissPending(store, item);
  assert.equal(store.getItem(pendingKey), 'new');
  assert.equal(store.getItem(draft.app), 'local');
});
test('prompt requires a click, exact account, personal chat and current envelope', () => {
  const store = storage({ draft: null, prompt: '  Собери прототип  ' });
  const item = readPending(store);
  assert.equal(takePrompt(store, 'a'), '');
  stagePrompt('a', item);
  assert.equal(takePrompt(store, 'b'), '');
  stagePrompt('a', item);
  assert.equal(takePrompt(store, 'a', 'student-seat'), '');
  stagePrompt('a', item);
  assert.equal(takePrompt(store, 'a'), 'Собери прототип');
  assert.equal(takePrompt(store, 'a'), '');
  assert.equal(readPending(store), null);
  stagePrompt('a', item);
  assert.equal(takePrompt(store, 'a'), '');
});
test('guest comments are discarded and numeric TT commands are translated', () => {
  const route = translateTrack(draft.values);
  assert.equal(route.field.obstacles.length, 1);
  assert.equal(route.field.floorMarks.length, 3);
  assert.ok(Math.abs(route.field.floorMarks[1].end.xMeters - 2.9) < 0.01);
  assert.match(route.python, /if sensors.distance_cm\(\) > 25:/);
  assert.match(route.python, /motors.turn\("left", 18\)/);
  const off = translateTrack(['right(1.5)\ndrive(48) # import os', 0, 0, 0, 0]);
  assert.equal(off.field.obstacles.length, 0);
  assert.doesNotMatch(off.python, /distance_cm|import os/);
  assert.match(off.python, /wait\(1.000000\)/);
});
test('unsafe commands and incomplete projects fail before the API', () => {
  for (const bad of [
    '# nothing',
    'pass',
    'drive(-1)',
    'drive(0)',
    'left(361)',
    'drive(1)\n'.repeat(31),
    'drive(3)\nprint(123)',
    'drive(4); import os',
  ]) {
    assert.throws(() => translateTrack([bad, 0, 0, 1, 0]));
  }
  assert.throws(() => translateTrack(['drive(100)', 0, 0, 1, 1, 0, '', 65, '10: import x']));
});

function fixture() {
  const store = storage();
  const project = {
    id: 'p',
    moduleKey: 'robotics',
    status: 'active',
    scope: 'personal',
    classroomId: null,
  };
  const state = { projectId: 'p', revision: 8, document: 'empty' };
  const calls = [];
  let sequence = 0;
  const api = {
    async createProject(options) {
      calls.push(['create', options.idempotencyKey]);
      assert.equal(options.scope, 'personal');
      return { ok: true, data: { project } };
    },
    async openProject(id) {
      calls.push(['read', id]);
      return { ok: true, data: { project, draft: { ...state } } };
    },
    async saveDraft(id, document, revision) {
      calls.push(['save', id, revision]);
      state.document = document;
      state.revision++;
      return { ok: true, data: { draft: { ...state } } };
    },
  };
  const input = {
    api,
    item: readPending(store),
    store,
    owner: 'account-1',
    newId: () => 'retry-' + ++sequence,
    assertActive() {},
    document: 'saved',
    classify: (value) => value,
  };
  return { input, state, project, calls };
}
test('only the opened draft revision is sent and successful transfer clears the envelope', async () => {
  const { input, calls } = fixture();
  assert.equal(await transferTrack(input), 'p');
  assert.deepEqual(calls, [
    ['create', 'retry-1'],
    ['read', 'p'],
    ['save', 'p', 8],
  ]);
  assert.equal(readPending(input.store), null);
});
test('lost commit response reuses key and never saves twice', async () => {
  const { input, calls } = fixture();
  const save = input.api.saveDraft;
  input.api.saveDraft = async (...args) => {
    await save(...args);
    throw new Error('connection lost');
  };
  await assert.rejects(transferTrack(input), /connection lost/);
  assert.ok(readPending(input.store));
  assert.equal(await transferTrack(input), 'p');
  assert.equal(calls.filter(([kind]) => kind === 'save').length, 1);
  assert.deepEqual(
    calls.filter(([kind]) => kind === 'create'),
    [
      ['create', 'retry-1'],
      ['create', 'retry-1'],
    ],
  );
});
test('conflict preserves the guest copy and a retry refuses to overwrite user changes', async () => {
  const { input, state, calls } = fixture();
  input.api.saveDraft = async () => ({ ok: false, error: { message: 'revision conflict' } });
  await assert.rejects(transferTrack(input), /revision conflict/);
  state.document = 'changed';
  await assert.rejects(transferTrack(input), /уже изменён/);
  assert.equal(calls.at(-1)[0], 'read');
  assert.ok(readPending(input.store));
});
test('wrong scope and cancelled requests do not save', async () => {
  for (const changes of [
    { scope: 'classroom' },
    { classroomId: 'seat' },
    { moduleKey: 'chess' },
    { status: 'trashed' },
  ]) {
    const { input, project, calls } = fixture();
    Object.assign(project, changes);
    await assert.rejects(transferTrack(input));
    assert.equal(calls.length, 1);
  }
  const { input, calls } = fixture();
  input.assertActive = () => {
    throw new Error('cancelled');
  };
  await assert.rejects(transferTrack(input), /cancelled/);
  assert.equal(calls.length, 0);
});
test('storage failure aborts before project creation', async () => {
  const { input, calls } = fixture();
  input.store.setItem = () => {
    throw new Error('quota');
  };
  await assert.rejects(transferTrack(input), /quota/);
  assert.deepEqual(calls, []);
});
test('a later revision reset to the empty template is never overwritten on retry', async () => {
  const { input, state } = fixture();
  input.api.saveDraft = async () => ({ ok: false, error: { message: 'conflict' } });
  await assert.rejects(transferTrack(input), /conflict/);
  state.revision++;
  await assert.rejects(transferTrack(input), /Версия проекта изменилась/);
});

test('a claimed guest draft cannot move to another account in the same tab', () => {
  const store = storage();
  assert.deepEqual(claimPending(store, 'first').draft, draft);
  assert.deepEqual(claimPending(store, 'first').draft, draft);
  assert.equal(claimPending(store, 'second'), null);
  assert.equal(readPending(store), null);
});

test('logout clears only temporary handoff data and disarms the personal prompt', () => {
  const store = storage({ draft: null, prompt: 'hello' });
  store.setItem('unrelated', 'keep');
  store.setItem('asa.flow.autosave.v3', 'data');
  const item = claimPending(store, 'first');
  stagePrompt('first', item);
  clearGuestSession(store);
  assert.equal(readPending(store), null);
  assert.equal(store.getItem('asa.flow.autosave.v3'), null);
  assert.equal(store.getItem('unrelated'), 'keep');
  store.setItem(pendingKey, item.raw);
  assert.equal(takePrompt(store, 'first'), '');
});
