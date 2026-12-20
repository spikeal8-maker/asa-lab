import type pg from 'pg';
import { PgChessNetworkRepository } from '../infrastructure/pg-chess-network.js';
import { expect, it, vi } from 'vitest';
import { GameReadBudget, GameSlots, networkCapacity } from '../infrastructure/network-capacity.js';

it.each([false, true])(
  'starts the bounded transaction in one round trip (ranking=%s)',
  async (ranking) => {
    const statements: string[] = [];
    const query = vi.fn(async (sql: string) => {
      statements.push(sql);
      return { rows: [{ data: { playerId: 'player', sourceId: 'account' } }] };
    });
    const release = vi.fn();
    const pool = { connect: async () => ({ query, release }) } as unknown as pg.Pool;
    const repository = new PgChessNetworkRepository(pool);
    const source = { kind: 'account' as const, sessionHash: 'opaque-session' };
    await repository.transaction(source, (tx) => tx.query('SELECT 1 AS data'), ranking);
    expect(statements).toEqual([
      "BEGIN; SET LOCAL jit = off; SET LOCAL lock_timeout = '1000ms'; SET LOCAL statement_timeout = '" +
        (ranking ? '1500ms' : '5000ms') +
        "'",
      'SELECT games.authenticate($1,$2) data',
      'SELECT 1 AS data',
      'COMMIT',
    ]);
    expect(release).toHaveBeenCalledOnce();
  },
);

it('admits new players after 10000 occupied windows expire', () => {
  const budget = new GameReadBudget();
  for (let i = 0; i < 10000; i++) budget.consume(String(i), 0);
  expect(() => budget.consume('new', 59999)).toThrow();
  expect(() => budget.consume('new', 60000)).not.toThrow();
  for (let i = 1; i < 300; i++) budget.consume('new', 60001);
  expect(() => budget.consume('new', 60002)).toThrow();
});
it('shares a bounded pool across games and reserves room for moves during a rankings burst', async () => {
  const pool = {};
  const { all, ranking } = networkCapacity(pool, 10);
  expect(networkCapacity(pool, 10).all).toBe(all);
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let games = 0,
    boards = 0;
  const jobs = Array.from({ length: 60 }, () =>
    ranking.run(() =>
      all.run(async () => {
        boards++;
        await gate;
      }),
    ),
  );
  await new Promise((r) => setTimeout(r, 0));
  jobs.push(
    ...Array.from({ length: 10 }, () =>
      all.run(async () => {
        games++;
        await gate;
      }),
    ),
  );
  await new Promise((r) => setTimeout(r, 0));
  expect([boards, games]).toEqual([2, 3]);
  release();
  await Promise.all(jobs);
  expect([boards, games]).toEqual([60, 10]);
});
it('sheds excess work before database checkout, expires queued work and recovers after failure', async () => {
  vi.useFakeTimers();
  try {
    const slots = new GameSlots(1);
    let release!: () => void;
    const busy = slots.run(
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    const operation = vi.fn(async () => 1);
    const results = Promise.allSettled(Array.from({ length: 100 }, () => slots.run(operation)));
    await vi.advanceTimersByTimeAsync(1201);
    expect((await results).filter((r) => r.status === 'rejected')).toHaveLength(100);
    expect(operation).not.toHaveBeenCalled();
    release();
    await busy;
    await expect(
      slots.run(async () => {
        throw new Error('test');
      }),
    ).rejects.toThrow('test');
    expect(await slots.run(operation)).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it('buffers two inboxes per pupil on reconnect without consuming the whole database pool', async () => {
  const { all } = networkCapacity({}, 10);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = Array.from({ length: 5 }, () => all.run(() => gate));
  const read = vi.fn(async () => true);
  const inboxes = Promise.all(
    Array.from({ length: 60 }, () => Promise.all([all.run(read), all.run(read)])),
  );
  const remaining = Promise.all(Array.from({ length: 8 }, () => all.run(read)));
  await expect(all.run(read)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  expect(read).not.toHaveBeenCalled();
  release();
  await Promise.all([...held, inboxes, remaining]);
  expect(read).toHaveBeenCalledTimes(128);
});

it('queues the second inbox before checkout, lets peers through and releases the session on rollback', async () => {
  const query = vi.fn(async () => ({
    rows: [{ data: { playerId: 'player', sourceId: 'account' } }],
  }));
  const connect = vi.fn(async () => ({ query, release: vi.fn() }));
  const pool = { options: { max: 4 }, connect } as unknown as pg.Pool;
  const chess = new PgChessNetworkRepository(pool);
  const checkers = new PgChessNetworkRepository(pool);
  const actor = { kind: 'account' as const, sessionHash: 'session-a' };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = chess.transaction(actor, async () => {
    await gate;
    throw Error('rollback');
  });
  const next = vi.fn(async () => true);
  const inbox = checkers.transaction(actor, next);
  const peer = await checkers.transaction({ ...actor, sessionHash: 'session-b' }, async () => 42);
  expect(peer).toBe(42);
  expect(connect).toHaveBeenCalledTimes(2);
  expect(next).not.toHaveBeenCalled();
  release();
  await expect(first).rejects.toThrow('rollback');
  await expect(inbox).resolves.toBe(true);
  expect(connect).toHaveBeenCalledTimes(3);
  expect(next).toHaveBeenCalledTimes(1);
});

it('keeps waiting bounded for one session and never revives expired work', async () => {
  vi.useFakeTimers();
  try {
    const slots = new GameSlots(2, 1, 100);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = slots.run(() => gate, 'a');
    const read = vi.fn(async () => true);
    const expired = expect(slots.run(read, 'a')).rejects.toMatchObject({ status: 503 });
    await expect(slots.run(read, 'a')).rejects.toMatchObject({ status: 503 });
    await expect(slots.run(async () => 42, 'b')).resolves.toBe(42);
    await vi.advanceTimersByTimeAsync(101);
    await expired;
    release();
    await held;
    expect(read).not.toHaveBeenCalled();
    await expect(slots.run(read, 'a')).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
