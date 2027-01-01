import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { games, prepareMemoryClass } from './games.mjs';

test('enable ranked memory only for a newly created synthetic classroom', async () => {
  const id = randomUUID();
  const request = async (op, path, options) => {
    assert.equal(path, '/api/games/chess/policy/' + id);
    if (!options) return { enabled: false, version: 0 };
    assert.equal(options.method, 'PUT');
    assert.ok(options.headers['idempotency-key']);
    assert.deepEqual(options.body, { scope: 'platform', enabled: true, expectedVersion: 0 });
    return { enabled: true, version: 1, scope: 'platform' };
  };
  assert.deepEqual(await prepareMemoryClass(request, id), { memoryScope: 'platform' });
  await assert.rejects(
    prepareMemoryClass(async () => ({ version: 1 }), id),
    /new-class/,
  );
});

function player(opts = {}) {
  const state = {
    best: null,
    recent: null,
    elapsed: 0,
    misses: 0,
    answers: 0,
    catalog: 0,
    ...opts,
  };
  const ctx = {
    id: 0,
    users: 1,
    intervalMs: 60000,
    gamesOnly: true,
    fixture: {},
    async sleep(ms) {
      assert.ok(ms >= 0);
      state.elapsed += ms;
    },
    async request(op, path, options) {
      if (path === '/api/modules') return { items: [] };
      if (path === '/api/games/access?game=all') {
        state.catalog++;
        return { memory: { granted: true } };
      }
      if (path === '/api/games/access?game=memory') return { granted: true };
      if (path === '/api/games/memory/access') return { allowed: true, scopes: ['platform'] };
      if (path === '/api/games/champions/memory?scope=platform&size=5&days=30') {
        const self = { score: state.recent, rank: 1, me: true };
        return {
          personal: state.best,
          recent: state.recent,
          self,
          leaders: state.recent ? [self] : [],
          ...state.board,
        };
      }
      assert.equal(path, '/api/games/memory/round');
      assert.equal(options.method, 'POST');
      const { token, answer, scope } = options.body;
      assert.equal(scope, 'platform');
      if (!token) {
        state.challenge = { number: '123', token: randomUUID() };
        return state.challenge;
      }
      state.answers++;
      assert.equal(token, state.challenge.token);
      const correct = answer === state.challenge.number;
      if (!correct) state.misses++;
      const score = correct ? answer.length : 0;
      state.best = Math.max(state.best, score);
      state.recent = Math.max(state.recent, score);
      state.challenge = correct ? { number: answer + '4', token: randomUUID() } : undefined;
      return { correct, score, best: state.best, next: state.challenge, ...state.receipt };
    },
  };
  return { ctx, state };
}

test('complete ranked chain, controlled miss, refresh and verify a single learner', async () => {
  const { ctx, state } = player();
  const game = await games(ctx);
  await game.tick(0);
  await game.finish();
  assert.equal(state.answers, 8);
  assert.equal(state.misses, 1);
  assert.equal(state.best, 9);
  assert.equal(state.elapsed, 48200);
  assert.equal(state.catalog, 2);
});

test('one short attempt still writes and reads back a real score', async () => {
  const { ctx, state } = player();
  const game = await games({ ...ctx, intervalMs: 8000 });
  await game.tick(0);
  assert.equal(state.best, 3);
  await game.finish();
});

test('fresh competition checks rank and exact top ten across shards, including ties', async () => {
  for (const [id, rank] of [
    [0, 1],
    [5, 2],
    [6, 3000],
  ]) {
    const { ctx, state } = player();
    const game = await games({ ...ctx, id, users: 3000 });
    await game.tick(0);
    await game.tick(1);
    state.board = {
      self: { score: state.best, rank, me: true },
      leaders: Array.from({ length: 10 }, (_, i) => ({
        rank: i + 1,
        score: i ? 8 : 9,
        me: i + 1 === rank,
      })),
    };
    await game.finish();
    state.board.leaders[9].score = 7;
    await assert.rejects(game.finish(), /tournament-mismatch/);
  }
});

test('denial must not silently downgrade to local practice or a smaller circle', async () => {
  const { ctx } = player();
  await assert.rejects(games({ ...ctx, fixture: { memoryScope: 'school' } }), /scope-denied/);
});

test('pre-existing scores require a mixed scenario and cannot mask a bad receipt', async () => {
  const { ctx, state } = player({ best: 10, recent: 6 });
  await assert.rejects(games(ctx), /fresh-player/);
  const game = await games({ ...ctx, gamesOnly: false });
  await game.tick(0);
  await game.finish();
  state.receipt = { score: 15 };
  await assert.rejects(game.tick(1), /receipt-mismatch/);
});

test('a successful HTTP status cannot hide a missing score', async () => {
  const { ctx, state } = player();
  const game = await games(ctx);
  await game.tick(0);
  state.board = { recent: null };
  await assert.rejects(game.finish(), /record-mismatch/);
});

test('offline oracle for 3,000 actors: every score and tied place on one synthetic board', async () => {
  const entries = [];
  for (let id = 0; id < 3000; id++) {
    const { ctx, state } = player();
    const game = await games({ ...ctx, id, users: 3000 });
    await game.tick(0);
    entries.push({ state, game });
  }
  entries.sort((a, b) => b.state.best - a.state.best);
  assert.equal(entries[0].state.best, 9);
  assert.equal(entries[1].state.best, 8);
  assert.equal(entries.at(-1).state.best, 3);
  const top = entries.slice(0, 10).map(({ state }, i) => ({ rank: i + 1, score: state.best }));
  for (const [i, { state, game }] of entries.entries()) {
    state.board = {
      self: { score: state.best, rank: i + 1, me: true },
      leaders: top.map((row, j) => ({ ...row, me: j === i })),
    };
    await game.finish();
  }
});

test('existing platform leader invalidates a clean tournament before any score write', async () => {
  const { ctx, state } = player({ board: { leaders: [{ rank: 1, score: 18, me: false }] } });
  await assert.rejects(games(ctx), /empty-tournament-required/);
  assert.equal(state.answers, 0);
});

test('20-second smoke handles a tied first place ordered by the server', async () => {
  const { ctx, state } = player();
  const game = await games({ ...ctx, id: 2, users: 3, intervalMs: 20000 });
  await game.tick(0);
  assert.equal(state.elapsed, 13200);
  assert.equal(state.best, 5);
  state.board = {
    self: { score: 5, rank: 2, me: true },
    leaders: [
      { rank: 1, score: 5, me: false },
      { rank: 2, score: 5, me: true },
      { rank: 3, score: 4, me: false },
    ],
  };
  await game.finish();
});
