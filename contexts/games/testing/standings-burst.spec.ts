import type pg from 'pg';
import { expect, it, vi } from 'vitest';
import type { GameObservation } from '../infrastructure/game-observation.js';
import { GameReadBudget, GameSlots } from '../infrastructure/network-capacity.js';
import {
  PgChessNetworkRepository,
  type ChessNetworkSource,
} from '../infrastructure/pg-chess-network.js';

const player = (hash: string) => 'player-' + hash;
const board = (hash: string) => ({ self: { alias: player(hash), me: true } });
type Kind = ChessNetworkSource['kind'];

function setup() {
  const events: GameObservation[] = [];
  const groups: { game: string; size: number; days: number; kind: Kind; hashes: string[] }[] = [];
  const statements: string[] = [];
  const release = vi.fn();
  const onSetup = vi.fn(async () => {});
  const onAuth = vi.fn(async () => {});
  const onCalculate = vi.fn(async () => {});
  const connect = vi.fn(async () => {
    let single = '';
    return {
      release,
      async query(sql: string, args: unknown[] = []) {
        statements.push(sql);
        if (sql.startsWith('BEGIN')) {
          await onSetup();
          return { command: 'BEGIN' };
        }
        if (sql === 'COMMIT' || sql === 'ROLLBACK') return { command: sql };
        if (sql.includes('games.authenticate')) {
          const input = args[1] as string | string[];
          const hashes = Array.isArray(input) ? [...input] : [input];
          if (Array.isArray(input)) {
            expect(sql).toContain('unnest');
            expect(hashes).toEqual([...hashes].sort());
            await onAuth();
          } else single = input;
          return {
            rows: hashes.map((hash) => ({
              data: hash === 'revoked' ? null : { playerId: player(hash), sourceId: 'src-' + hash },
            })),
          };
        }
        if (sql.includes('games.champions')) return { rows: [{ data: board(single) }] };
        if (sql.includes('games.platform_standings')) {
          const [game, size, days, kind, hashes, actors] = args as [
            string,
            number,
            number,
            Kind,
            string[],
            string[],
          ];
          expect(actors).toEqual(hashes.map(player));
          groups.push({ game, size, days, kind, hashes });
          await onCalculate();
          // The SQL contract specifies pos, not physical row order.
          const rows = hashes.map((hash, i) => ({
            pos: i + 1,
            data: hash === 'denied' ? { error: 'POLICY_DENIED' } : board(hash),
          }));
          return { rows: rows.reverse() };
        }
        throw Error('Unexpected query: ' + sql);
      },
    };
  });
  const pool = { connect, options: { max: 10 } } as unknown as pg.Pool;
  const repo = new PgChessNetworkRepository(pool);
  const budget = new GameReadBudget(1);
  const consume = vi.fn((actor: string) => budget.consume(actor, 0));
  const source = (sessionHash: string, kind: Kind = 'student_seat') => ({ kind, sessionHash });
  const read = (hash: string, game = 'memory', size = 5, days = 30, kind?: Kind) =>
    repo.platformStandings<ReturnType<typeof board>>(
      { ...source(hash, kind), observe: (event) => events.push(event) },
      game,
      size,
      days,
      consume,
    );
  return {
    repo,
    source,
    read,
    consume,
    budget,
    groups,
    statements,
    events,
    release,
    onAuth,
    onSetup,
    onCalculate,
  };
}

it('bounds each shared calculation at 64 viewers and assigns each result by position', async () => {
  const { read, groups, events, consume } = setup();
  const hashes = Array.from({ length: 100 }, (_, i) => 'p' + (199 - i));
  const results = await Promise.all(hashes.map((hash) => read(hash)));
  expect(results).toEqual(hashes.map(board));
  expect(groups.map((group) => group.hashes.length).sort((a, b) => a - b)).toEqual([36, 64]);
  expect(consume).toHaveBeenCalledTimes(100);
  expect(events).toHaveLength(100);
  expect(events.filter((event) => event.shared)).toHaveLength(98);
  expect(events.filter((event) => event.calculations === 1)).toHaveLength(2);
  expect(events.filter((event) => event.calculations === 0)).toHaveLength(98);
  for (const event of events) {
    expect(event).toMatchObject({ operation: 'standings', reason: 'ok' });
    expect(JSON.stringify(event)).not.toMatch(/player-|src-|p1\d\d/);
  }
});

it('isolates authentication, individual read budgets and policy denials', async () => {
  const { read, groups, budget, consume, events } = setup();
  budget.consume(player('limited'), 0);
  const requests = ['revoked', 'z', 'limited', 'denied', 'a'].map((hash) => read(hash));
  expect(await Promise.allSettled(requests)).toMatchObject([
    { status: 'rejected', reason: { status: 401 } },
    { status: 'fulfilled', value: board('z') },
    { status: 'rejected', reason: { status: 429 } },
    { status: 'rejected', reason: { status: 403 } },
    { status: 'fulfilled', value: board('a') },
  ]);
  expect(events.filter((e) => e.reason === 'ok').map((e) => e.phase)).toEqual(['commit', 'commit']);
  expect(consume).toHaveBeenCalledTimes(4);
  expect(consume).not.toHaveBeenCalledWith(player('revoked'));
  expect(groups).toHaveLength(1);
  expect([...groups[0]!.hashes].sort()).toEqual(['a', 'denied', 'z']);
});

it('keeps distinct pools, source kinds, games, sizes and periods separate', async () => {
  const first = setup();
  const other = setup();
  const plans = [
    ['memory', 5, 30, 'student_seat'],
    ['memory', 5, 30, 'account'],
    ['memory', 5, 7, 'student_seat'],
    ['schulte', 5, 30, 'student_seat'],
    ['schulte', 6, 30, 'student_seat'],
  ] as const;
  await Promise.all([
    ...plans.flatMap(([game, size, days, kind], i) =>
      ['x', 'y'].map((prefix) => first.read(prefix + i, game, size, days, kind)),
    ),
    other.read('a'),
    other.read('b'),
  ]);
  expect(first.groups).toHaveLength(plans.length);
  plans.forEach(([game, size, days, kind], i) => {
    expect(first.groups).toContainEqual({ game, size, days, kind, hashes: ['x' + i, 'y' + i] });
  });
  expect(other.groups.map((group) => group.hashes)).toEqual([['a', 'b']]);
});

it('can join at BEGIN only when the arriving session is free, and releases every claim', async () => {
  const { read, repo, source, groups, onSetup } = setup();
  let unblock!: () => void;
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const setupGate = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  onSetup.mockImplementationOnce(async () => {
    entered();
    await setupGate;
  });
  const first = read('x');
  await ready;
  const joined = read('y');
  const move = vi.fn(async () => {});
  const command = repo.transaction(source('y'), move);
  let release!: () => void;
  let locked!: () => void;
  const lock = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holding = repo.transaction(source('z'), async () => {
    locked();
    await wait;
  });
  await lock;
  const separate = read('z');
  try {
    expect(move).not.toHaveBeenCalled();
    unblock();
    expect(await Promise.all([first, joined])).toEqual([board('x'), board('y')]);
    await command;
    expect(move).toHaveBeenCalledOnce();
    expect(groups.map((g) => g.hashes)).toEqual([['x', 'y']]);
  } finally {
    release();
    unblock();
  }
  await holding;
  expect(await separate).toEqual(board('z'));
});

it('never takes a late session away from a queued move on a saturated pool', async () => {
  const slots = new GameSlots(2);
  let move!: Promise<void>;
  await slots.run(
    async (slot) => {
      await slots.run(async () => {
        move = slots.run(async () => {}, 'player');
        expect(slot.tryJoin?.('player')).toBe(false);
        expect(slot.tryJoin?.('free')).toBe(true);
      }, 'foreground');
      await move;
    },
    ['reader'],
    true,
  );
  await expect(slots.run(async () => 1, 'free')).resolves.toBe(1);
});

it('closes before authentication and holds every participating session against commands', async () => {
  const { read, onAuth, repo, source, statements } = setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const authenticating = new Promise<void>((resolve) => {
    entered = resolve;
  });
  onAuth.mockImplementationOnce(async () => {
    entered();
    await gate;
  });
  const first = Promise.all([read('z'), read('a')]);
  await authenticating;
  const late = read('late');
  const command = vi.fn(async () => {});
  const moves = ['z', 'a'].map((hash) => repo.transaction(source(hash), command));
  try {
    await repo.transaction(source('unrelated'), async () => {});
    expect(command).not.toHaveBeenCalled();
  } finally {
    release();
  }
  await Promise.all(moves);
  expect(command).toHaveBeenCalledTimes(2);
  expect(await first).toEqual([board('z'), board('a')]);
  expect(await late).toEqual(board('late'));
  expect(statements.filter((sql) => sql.includes('games.champions'))).toHaveLength(1);
});

it('rolls back a failed calculation and lets the same sessions retry with fresh authorization', async () => {
  const { read, onCalculate, statements, release, consume } = setup();
  consume.mockImplementation(() => {});
  onCalculate.mockRejectedValueOnce(Object.assign(Error('timeout'), { code: '57014' }));
  const failed = await Promise.allSettled([read('z'), read('a')]);
  for (const result of failed) {
    expect(result).toMatchObject({
      status: 'rejected',
      reason: { status: 503, reason: 'statement_timeout' },
    });
  }
  expect(statements.at(-1)).toBe('ROLLBACK');
  expect(release).toHaveBeenCalledOnce();
  expect(await Promise.all([read('z'), read('a')])).toEqual([board('z'), board('a')]);
  expect(statements.filter((sql) => sql.includes('games.authenticate'))).toHaveLength(2);
  expect(statements.at(-1)).toBe('COMMIT');
  expect(release).toHaveBeenCalledTimes(2);
});
