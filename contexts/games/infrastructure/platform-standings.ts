import type pg from 'pg';
import { ChessNetworkError } from '../domain/chess-network.js';
import { GameTimer } from './game-observation.js';
import type { GameSlot, networkCapacity } from './network-capacity.js';
import type { ChessNetworkSource } from './pg-chess-network.js';

type Board = { game: string; size: number; days: number };
type Reader = {
  source: ChessNetworkSource;
  consume: (actor: string) => void;
  timer: GameTimer;
  result?: unknown;
};
type Group = { readers: Reader[]; done: Promise<void>; join: (next: Reader) => boolean };
type Execute = (
  timer: GameTimer,
  slot: GameSlot,
  selectBatch: () => ((client: pg.PoolClient) => Promise<void>) | undefined,
) => Promise<unknown>;

const collecting = new WeakMap<pg.Pool, Map<string, Group>>();
const MAX_VIEWERS = 64;

async function calculate(client: pg.PoolClient, board: Board, readers: Reader[]) {
  // Different session hashes can refer to the same linked account. Serialize
  // only multi-source transactions before taking any source locks, so two
  // groups cannot hold A waiting for B and B waiting for A. Singles and
  // commands never take this guard. Keep the existing lock timeout.
  const sorted = readers
    .slice()
    .sort((a, b) => a.source.sessionHash.localeCompare(b.source.sessionHash));
  const kind = readers[0]!.source.kind;
  const timer = readers[0]!.timer;
  const auth = await client.query<{ data: { playerId: string } | null }>(
    `WITH guard AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtextextended('games:standings:multi',0)))
     SELECT games.authenticate($1,h) data FROM guard CROSS JOIN unnest($2::text[]) WITH ORDINALITY AS s(h,i) ORDER BY i`,
    [kind, sorted.map((r) => r.source.sessionHash)],
  );
  if (auth.rows.length !== sorted.length) throw Error('Incomplete ranking authentication');
  const approved: Reader[] = [];
  const ids: string[] = [];
  for (const [index, reader] of sorted.entries()) {
    const actor = auth.rows[index]!.data;
    if (!actor) {
      reader.timer.failedAt = 'auth';
      reader.result = new ChessNetworkError('UNAUTHORIZED', 'Войдите в ASA заново.', 401);
      continue;
    }
    try {
      reader.consume(actor.playerId);
    } catch (error) {
      if (!(error instanceof ChessNetworkError) || error.status !== 429) throw error;
      reader.timer.failedAt = 'auth';
      reader.result = error;
      continue;
    }
    approved.push(reader);
    ids.push(actor.playerId);
  }
  if (!approved.length) return;
  timer.enter('sql');
  timer.queries++;
  timer.calculations++;
  // Revalidate the credentials inside the definer. The array of actor IDs
  // constrains the earlier budget decision, it never confers access.
  const response = await client.query<{
    pos: number;
    data: { error?: string; leaders?: { me: boolean }[] };
    public_cards: Record<string, unknown>[] | null;
  }>(
    'SELECT pos,data,public_cards FROM games.platform_standings($1,$2,$3,$4,$5::text[],$6::uuid[]) ORDER BY pos',
    [board.game, board.size, board.days, kind, approved.map((r) => r.source.sessionHash), ids],
  );
  if (response.rows.length !== approved.length) throw Error('Incomplete standings');
  const cards = response.rows.find((row) => row.public_cards)?.public_cards ?? [];
  const seen = new Set<number>();
  for (const { pos, data } of response.rows) {
    const reader = approved[pos - 1];
    if (!reader || seen.has(pos) || !data) throw Error('Invalid standings ordinal');
    seen.add(pos);
    if ('error' in data) reader.timer.failedAt = 'sql';
    else if (data.leaders) {
      if (data.leaders.length !== cards.length) throw Error('Incomplete public cards');
      data.leaders = data.leaders.map((row, index) => (row.me ? row : { ...cards[index], ...row }));
    }
    reader.result = data;
  }
}

// Collect during admission, checkout and setup, never after authentication
// starts. No artificial delay or reuse of a completed response.
export async function platformRead(
  pool: pg.Pool,
  capacity: ReturnType<typeof networkCapacity>,
  source: ChessNetworkSource,
  board: Board,
  consume: Reader['consume'],
  execute: Execute,
  check: (data: unknown) => unknown,
) {
  const groups = collecting.get(pool) ?? new Map<string, Group>();
  collecting.set(pool, groups);
  const key = JSON.stringify([source.kind, board.game, board.size, board.days]);
  const timer = new GameTimer('standings', true);
  const reader: Reader = { source, consume, timer };
  let group = groups.get(key);
  if (group?.join(reader)) {
    timer.shared = true;
    group.readers.push(reader);
    if (group.readers.length === MAX_VIEWERS) groups.delete(key);
  } else {
    const readers = [reader];
    let held: GameSlot | undefined;
    const join = (next: Reader) => {
      if (timer.phase === 'ranking') return true;
      if (
        (timer.phase !== 'pool' && timer.phase !== 'setup') ||
        !held?.tryJoin?.(source.kind + ':' + next.source.sessionHash)
      )
        return false;
      next.timer.enter(timer.phase);
      timer.followers!.push(next.timer);
      return true;
    };
    const close = () => {
      if (groups.get(key)?.readers === readers) groups.delete(key);
    };
    const done = capacity.ranking
      .run(async () => {
        timer.followers = readers.slice(1).map((r) => r.timer);
        timer.enter('slot');
        const sessions = readers.map((r) => source.kind + ':' + r.source.sessionHash);
        await capacity.all.run(
          async (slot) => {
            held = slot;
            const single = await execute(timer, slot, () => {
              close();
              return readers.length === 1
                ? undefined
                : (client) => calculate(client, board, readers);
            });
            if (readers.length === 1) reader.result = single;
          },
          sessions,
          true,
        );
      }, key)
      .catch((error: unknown) => {
        if (timer.failedAt)
          for (const other of readers.slice(1)) other.timer.failedAt = timer.failedAt;
        throw error;
      })
      .finally(() => {
        close();
        delete timer.followers;
      });
    group = { readers, done, join };
    groups.set(key, group);
  }
  try {
    await group.done;
    if (reader.result instanceof ChessNetworkError) throw reader.result;
    const value = check(reader.result);
    timer.report(pool, source.observe);
    return value;
  } catch (error) {
    timer.report(pool, source.observe, error);
    throw error;
  }
}
