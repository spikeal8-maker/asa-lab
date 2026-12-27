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

it('reserves admission and queue space for commands even across games, without concurrent work on one source', async () => {
  const slots = new GameSlots(3, 8);
  let release!: () => void;
  const held = new Promise<void>((r) => {
    release = r;
  });
  const order: string[] = [];
  const jobs = Array.from({ length: 8 }, (_, i) =>
    slots.run(
      async () => {
        order.push('bg' + i);
        await held;
      },
      String(i),
      true,
    ),
  );
  await expect(slots.run(async () => 0, 'excess', true)).rejects.toMatchObject({
    reason: 'queue_full',
  });
  const same = slots.run(async () => {
    order.push('same');
  }, '0');
  await slots.run(async () => {
    order.push('move');
  }, 'free');
  expect(order).toEqual(['bg0', 'bg1', 'move']);
  release();
  await Promise.all([...jobs, same]);
  expect(order[3]).toBe('same');
});
it.each([
  ['55P03', 'lock_timeout'],
  ['57014', 'statement_timeout'],
])('reports %s at the failing phase, without secrets', async (code, reason) => {
  const observe = vi.fn();
  const query = vi.fn(async (sql: string) => {
    if (sql === 'private sql') throw { code, detail: 'sensitive' };
    return { rows: [{ data: { playerId: 'hidden', sourceId: 'sensitive' } }] };
  });
  const pool = { connect: async () => ({ query, release: vi.fn() }) } as unknown as pg.Pool;
  await expect(
    new PgChessNetworkRepository(pool).perform(
      { kind: 'account', sessionHash: 'private session', observe },
      'inbox',
      (tx) => tx.query('private sql', ['sensitive']),
    ),
  ).rejects.toMatchObject({ status: 503, reason });
  expect(observe).toHaveBeenCalledWith(
    expect.objectContaining({
      operation: 'inbox',
      phase: 'sql',
      reason,
      queries: 4,
      times: expect.objectContaining({
        auth: expect.any(Number),
        pool: expect.any(Number),
        slot: expect.any(Number),
        sql: expect.any(Number),
        rollback: expect.any(Number),
      }),
    }),
  );
  expect(JSON.stringify(observe.mock.calls)).not.toMatch(/hidden|sensitive|private/);
});

it('pairs only opposite queued inboxes for the same source, then forgets them', async () => {
  const authenticate = vi.fn();
  const connect = vi.fn(async () => ({
    query: vi.fn(async (sql: string) => {
      if (sql.includes('games.authenticate')) authenticate();
      const data = sql.includes('jsonb_build_array')
        ? sql.split(', ').map((part) => ({
            playerId: part.includes('checkers') ? 'black' : 'white',
            incoming: [],
          }))
        : { playerId: 'p', sourceId: 's' };
      if (sql.endsWith('; COMMIT'))
        return [{ command: 'SELECT', rows: [{ data }] }, { command: 'COMMIT' }];
      return { rows: [{ data }] };
    }),
    release: vi.fn(),
  }));
  const pool = { connect, options: { max: 10 } } as unknown as pg.Pool;
  const a = new PgChessNetworkRepository(pool);
  const b = new PgChessNetworkRepository(pool);
  const source = { kind: 'account' as const, sessionHash: 'one' };
  const read = (game: 'chess' | 'checkers') => ({ game, withCards: true, consume: vi.fn() });
  const result = await Promise.all([
    a.inbox(source, read('chess')),
    b.inbox(source, read('checkers')),
    b.inbox({ ...source, sessionHash: 'two' }, read('checkers')),
    a.inbox(source, read('chess')),
  ]);
  expect(result.map((r) => r.playerId)).toEqual(['white', 'black', 'black', 'white']);
  expect(authenticate).toHaveBeenCalledTimes(3);
  expect(connect).toHaveBeenCalledTimes(2);
  await b.inbox(source, read('checkers'));
  expect(authenticate).toHaveBeenCalledTimes(4);
  expect(connect).toHaveBeenCalledTimes(3);
});

it.each(['setup', 'auth'] as const)(
  'closes pairing before the live authorization query (%s)',
  async (phase) => {
    let resume!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let checks = 0;
    const query = async (sql: string) => {
      const auth = sql.includes('games.authenticate');
      if ((phase === 'auth' && auth) || (phase === 'setup' && sql.startsWith('BEGIN'))) {
        entered();
        await gate;
      }
      // A session revoked after the first authentication is never reusable.
      if (sql.includes('jsonb_build_array')) {
        const one = { playerId: 'p', incoming: [] };
        const data = sql.includes('checkers_notifications') ? [one, one] : [one];
        return [{ command: 'SELECT', rows: [{ data }] }, { command: 'COMMIT' }];
      }
      const data = auth && ++checks === 1 ? { playerId: 'p', sourceId: 's' } : null;
      return { rows: [{ data }] };
    };
    const connect = vi.fn(async () => ({ query, release: vi.fn() }));
    const pool = { connect, options: { max: 10 } } as unknown as pg.Pool;
    const repo = new PgChessNetworkRepository(pool);
    const source = { kind: 'student_seat' as const, sessionHash: 'one' };
    const read = vi.fn();
    const first = repo.inbox(source, { game: 'chess', withCards: false, consume: read });
    await started;
    const second = repo.inbox(source, { game: 'checkers', withCards: false, consume: read });
    resume();
    await first;
    if (phase === 'setup') {
      await expect(second).resolves.toMatchObject({ playerId: 'p' });
      expect(connect).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(2);
    } else {
      await expect(second).rejects.toMatchObject({ status: 401 });
      expect(checks).toBe(2);
      expect(connect).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(1);
    }
  },
);
