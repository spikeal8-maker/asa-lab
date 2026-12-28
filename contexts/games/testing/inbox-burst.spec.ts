import type pg from 'pg';
import { expect, it, vi } from 'vitest';
import { ChessNetworkError } from '../domain/chess-network.js';
import { GameSlots } from '../infrastructure/network-capacity.js';
import { PgChessNetworkRepository } from '../infrastructure/pg-chess-network.js';

function setup(max = 4) {
  const calls: string[] = [];
  const release = vi.fn();
  const blocked = new Set<string>();
  let rollbackFails = false;
  const connect = vi.fn(async () => {
    let actor: string | undefined;
    return {
      release,
      async query(sql: string, args: string[] = []) {
        calls.push(sql);
        if (sql.startsWith('BEGIN')) {
          expect(actor).toBeUndefined();
        } else if (sql.includes('authenticate')) {
          actor = args[1]!;
          return {
            rows: [{ data: blocked.has(actor) ? null : { playerId: actor, sourceId: actor } }],
          };
        } else if (sql.startsWith('SELECT jsonb_build_array')) {
          if (actor === 'fail') throw Object.assign(Error('failed read'), { code: '57014' });
          const data = sql.split(', ').map((part) => ({
            playerId: actor,
            incoming: [{ id: part.includes('checkers') ? 'checkers' : 'chess', expiresAt: 1 }],
          }));
          expect(sql.endsWith('; COMMIT')).toBe(true);
          const command = actor === 'bad-commit' ? 'ROLLBACK' : 'COMMIT';
          actor = undefined;
          return [{ command: 'SELECT', rows: [{ data }] }, { command }];
        } else if (sql === 'COMMIT' || sql === 'ROLLBACK') {
          if (sql === 'ROLLBACK' && rollbackFails) throw Error('failed rollback');
          actor = undefined;
          return { command: sql };
        }
        return { rows: [] };
      },
    };
  });
  // Four connections give one background slot, six give two.
  const pool = { connect, options: { max } } as unknown as pg.Pool;
  const repo = new PgChessNetworkRepository(pool);
  const poll = (
    sessionHash: string,
    game: 'chess' | 'checkers' = 'chess',
    consume: (id: string) => void = () => {},
  ) => repo.inbox({ kind: 'student_seat', sessionHash }, { game, withCards: true, consume });
  return {
    calls,
    connect,
    release,
    poll,
    blocked,
    breakRollback: () => {
      rollbackFails = true;
    },
  };
}

it('bounds checkout reuse, authenticates every queued pupil, and never keeps an idle checkout', async () => {
  const { poll, calls, connect, release } = setup();
  const pupils = Array.from({ length: 9 }, (_, i) => 's' + i);
  const rows = await Promise.all(pupils.flatMap((id) => [poll(id, 'checkers'), poll(id, 'chess')]));
  expect(rows.map((row) => [row.playerId, row.incoming[0]?.id])).toEqual(
    pupils.flatMap((id) => [
      [id, 'checkers'],
      [id, 'chess'],
    ]),
  );
  expect(calls.filter((sql) => sql.includes('authenticate'))).toHaveLength(9);
  expect(calls.filter((sql) => sql.endsWith('; COMMIT'))).toHaveLength(9);
  expect(calls.filter((sql) => sql.includes('jsonb_build_array'))).toHaveLength(9);
  expect(calls).toHaveLength(27);
  expect(connect).toHaveBeenCalledTimes(3);
  expect(release).toHaveBeenCalledTimes(3);
  await poll('next');
  expect(connect).toHaveBeenCalledTimes(4);
  expect(release).toHaveBeenCalledTimes(4);
});

// Two active checkouts, then an ordinary portal backlog ahead of both
// replacements. No wall-clock sleeps or database required.
it.each(['count', 'time'] as const)(
  'keeps one inbox slot working during checkout rotation up to the %s limit',
  async (limit) => {
    const { connect, release, poll, calls } = setup(6);
    const acquire = connect.getMockImplementation()!;
    let resume!: () => void;
    const congested = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let requests = 0;
    connect.mockImplementation(async () => {
      if (++requests > 2) await congested;
      return acquire();
    });
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    const pupils = Array.from({ length: 18 }, (_, i) => 'p' + i);
    const reads = pupils.map((id) =>
      poll(id, 'chess', () => {
        if (limit === 'time' && id === 'p6') clock.mockReturnValue(250);
        if (limit === 'time' && id === 'p10') clock.mockReturnValue(500);
      }),
    );
    try {
      await new Promise<void>((done) => setImmediate(done));
      // One slot yields after four. Its peer can finish twelve total,
      // or must yield earlier at 500ms from its ORIGINAL checkout.
      expect(calls.filter((sql) => sql.endsWith('; COMMIT'))).toHaveLength(
        limit === 'count' ? 16 : 10,
      );
      expect(connect).toHaveBeenCalledTimes(4);
      expect(release).toHaveBeenCalledTimes(2);
    } finally {
      resume();
      clock.mockRestore();
    }
    const results = await Promise.all(reads);
    expect(results.map((row) => row.playerId)).toEqual(pupils);
    expect(calls.filter((sql) => sql.includes('authenticate'))).toHaveLength(pupils.length);
    expect(release).toHaveBeenCalledTimes(connect.mock.calls.length);
  },
);

it('releases the rotation when a replacement checkout fails', async () => {
  const { connect, poll, release } = setup(6);
  const acquire = connect.getMockImplementation()!;
  connect
    .mockImplementationOnce(acquire)
    .mockImplementationOnce(acquire)
    .mockRejectedValueOnce(Error('pool unavailable'));
  const burst = () => Promise.allSettled(Array.from({ length: 9 }, (_, i) => poll('s' + i)));
  const first = await burst();
  expect(first.filter((r) => r.status === 'rejected')).toHaveLength(1);
  expect(connect).toHaveBeenCalledTimes(3);
  expect(release).toHaveBeenCalledTimes(2);
  // A stale marker would let both slots keep their checkouts past four.
  expect((await burst()).every((r) => r.status === 'fulfilled')).toBe(true);
  expect(connect).toHaveBeenCalledTimes(6);
  expect(release).toHaveBeenCalledTimes(5);
});

it.each(['chess', 'checkers'] as const)(
  'does not renew %s presence when only that budget is exhausted',
  async (denied) => {
    const { poll, calls } = setup();
    const consume = vi.fn((actor: string) => {
      expect(actor).toBe('live');
      throw new ChessNetworkError('RATE_LIMITED', 'limit', 429);
    });
    const other = denied === 'chess' ? 'checkers' : 'chess';
    const results = await Promise.allSettled([
      poll('live', 'chess', denied === 'chess' ? consume : undefined),
      poll('live', 'checkers', denied === 'checkers' ? consume : undefined),
    ]);
    expect(results[denied === 'chess' ? 0 : 1]).toMatchObject({
      status: 'rejected',
      reason: { status: 429 },
    });
    expect(results[other === 'chess' ? 0 : 1]).toMatchObject({
      status: 'fulfilled',
      value: { incoming: [{ id: other }] },
    });
    expect(calls.filter((sql) => sql.includes('inbox_cards'))).toEqual([
      `SELECT jsonb_build_array(games.inbox_cards('${other}')) data; COMMIT`,
    ]);
    expect(consume).toHaveBeenCalledOnce();
  },
);

it('does not reuse a revoked identity or pass a rolled-back checkout to another pupil', async () => {
  const { poll, blocked, connect, release, calls } = setup();
  blocked.add('revoked');
  const results = await Promise.allSettled([poll('one'), poll('revoked'), poll('three')]);
  expect(results[1]).toMatchObject({ status: 'rejected', reason: { status: 401 } });
  expect(results[2]).toMatchObject({ status: 'fulfilled', value: { playerId: 'three' } });
  expect(calls.filter((sql) => sql === 'ROLLBACK')).toHaveLength(1);
  expect(connect).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenCalledTimes(2);
});

it('discards the connection when rollback fails and preserves the timeout outcome', async () => {
  const { poll, connect, release, breakRollback } = setup();
  breakRollback();
  const results = await Promise.allSettled([poll('fail'), poll('b')]);
  expect(results[0]).toMatchObject({
    status: 'rejected',
    reason: { status: 503, reason: 'statement_timeout' },
  });
  expect(results[1]).toMatchObject({ status: 'fulfilled', value: { playerId: 'b' } });
  expect(release).toHaveBeenNthCalledWith(1, true);
  expect(connect).toHaveBeenCalledTimes(2);
});

it('refuses results without COMMIT confirmation and discards the checkout', async () => {
  const { poll, connect, release } = setup();
  const results = await Promise.allSettled([poll('bad-commit'), poll('next')]);
  expect(results[0]).toMatchObject({ status: 'rejected' });
  expect(results[1]).toMatchObject({ status: 'fulfilled', value: { playerId: 'next' } });
  expect(release).toHaveBeenNthCalledWith(1, true);
  expect(connect).toHaveBeenCalledTimes(2);
});

it('returns a checkout whose handoff window elapsed even if another inbox is waiting', async () => {
  const { poll, connect, release } = setup();
  const now = vi.spyOn(performance, 'now').mockReturnValue(0);
  try {
    await Promise.all([poll('slow', 'chess', () => now.mockReturnValue(260)), poll('next')]);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(2);
  } finally {
    now.mockRestore();
  }
});

it('does not renew either presence when both budgets are exhausted', async () => {
  const { poll, calls } = setup();
  const deny = () => {
    throw new ChessNetworkError('RATE_LIMITED', 'limit', 429);
  };
  const results = await Promise.allSettled([
    poll('same', 'chess', deny),
    poll('same', 'checkers', deny),
  ]);
  for (const response of results)
    expect(response).toMatchObject({ status: 'rejected', reason: { status: 429 } });
  expect(calls.some((sql) => sql.includes('jsonb_build_array'))).toBe(false);
  expect(calls.at(-1)).toBe('COMMIT');
});

it('returns the client to pg while a move already holding a slot waits for checkout', async () => {
  const slots = new GameSlots(2);
  let deliver!: () => void;
  const waitingForPool = new Promise<void>((resolve) => {
    deliver = resolve;
  });
  const release = vi.fn(deliver);
  const client = { release } as unknown as pg.PoolClient;
  const first = slots.run(
    async (slot) => {
      slot.inbox = { client, transactions: 1, acquiredAt: performance.now() };
    },
    'first',
    true,
    true,
  );
  const move = slots.run(() => waitingForPool, 'player');
  const next = slots.run(
    async (slot) => {
      expect(slot.inbox).toBeUndefined();
      expect(release).toHaveBeenCalledOnce();
    },
    'second',
    true,
    true,
  );
  await Promise.all([first, move, next]);
  expect(release).toHaveBeenCalledOnce();
});
