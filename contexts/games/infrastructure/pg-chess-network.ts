import { platformRead } from './platform-standings.js';
import { GameTimer, type GameObservation, type GameOperation } from './game-observation.js';
import { busy, networkCapacity, type GameSlot } from './network-capacity.js';
import type pg from 'pg';
import { ChessNetworkError } from '../domain/chess-network.js';

export interface ChessNetworkSource {
  kind: 'account' | 'student_seat';
  sessionHash: string;
  observe?: (event: GameObservation) => void;
}
export interface ChessNetworkTransaction {
  actorId: string;
  owner: string;
  query<T>(sql: string, values?: unknown[]): Promise<T>;
}
type Inbox = { playerId: string; incoming: { id: string; expiresAt: number }[] };
type InboxRead = {
  game: 'chess' | 'checkers';
  withCards: boolean;
  consume: (actor: string) => void;
};

// SQL comes exclusively from these fixed expressions. A denied game must
// not read its inbox or renew its presence on behalf of the other game.
function inboxExpression(read: InboxRead) {
  if (read.game === 'chess')
    return read.withCards ? "games.inbox_cards('chess')" : 'games.chess_notifications()';
  return read.withCards ? "games.inbox_cards('checkers')" : 'games.checkers_notifications()';
}

async function readInboxes(tx: ChessNetworkTransaction, first: InboxRead, second?: InboxRead) {
  const results: (Inbox | ChessNetworkError)[] = [];
  const allowed: number[] = [];
  const expressions: string[] = [];
  for (const [index, read] of [first, second].entries()) {
    if (!read) continue;
    try {
      read.consume(tx.actorId);
      allowed.push(index);
      expressions.push(inboxExpression(read));
    } catch (error) {
      if (!(error instanceof ChessNetworkError) || error.status !== 429) throw error;
      results[index] = error;
    }
  }
  if (expressions.length) {
    // One round trip even for two different inbox formats. Never carry a
    // response or a prior permission check over to another transaction.
    const rows = await tx.query<Inbox[]>(
      `SELECT jsonb_build_array(${expressions.join(', ')}) data`,
    );
    if (rows.length !== allowed.length) throw Error('Incomplete inbox data');
    for (const [position, index] of allowed.entries()) {
      try {
        results[index] = checkedNetworkResult(rows[position]!);
      } catch (error) {
        if (!(error instanceof ChessNetworkError) || error.status !== 429) throw error;
        results[index] = error;
      }
    }
  }
  return results;
}

type InboxPair = {
  game: 'chess' | 'checkers';
  second?: InboxRead;
  observe?: NonNullable<ChessNetworkSource['observe']>;
  result: Promise<(Inbox | ChessNetworkError)[]>;
};
const waitingInboxes = new WeakMap<pg.Pool, Map<string, InboxPair>>();
const statuses: Record<string, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  POLICY_DENIED: 403,
  NOT_FOUND: 404,
  INVALID_COMMAND: 400,
  RATE_LIMITED: 429,
};
const messages: Record<string, string> = {
  UNAUTHORIZED: 'Войдите в ASA заново.',
  FORBIDDEN: 'Нет доступа к этому действию.',
  POLICY_DENIED: 'Учитель ограничил сетевую игру или круг соперников.',
  NOT_FOUND: 'Партия или приглашение не найдены.',
  INVALID_COMMAND: 'Некорректный запрос.',
  RATE_LIMITED: 'Слишком много запросов. Подождите минуту.',
  VERSION_CONFLICT: 'Позиция уже изменилась. Обновляем партию.',
  IDEMPOTENCY_CONFLICT: 'Команда уже использована для другого действия.',
  INVITE_EXPIRED: 'Срок действия приглашения истёк.',
  INVALID_STATE: 'Действие сейчас недоступно.',
};
export function checkedNetworkResult<T>(value: T): T {
  if (value && typeof value === 'object' && 'error' in value) {
    const code = String(value.error);
    throw new ChessNetworkError(
      code,
      messages[code] ?? 'Действие сейчас недоступно.',
      statuses[code] ?? 409,
    );
  }
  return value;
}
/** No tenant/superuser context: normal runtime executes only narrow Games functions. */
export class PgChessNetworkRepository {
  private readonly capacity: ReturnType<typeof networkCapacity>;
  constructor(private readonly pool: pg.Pool) {
    this.capacity = networkCapacity(pool, pool.options?.max ?? 10);
  }
  ranking<T>(source: ChessNetworkSource, operation: (tx: ChessNetworkTransaction) => Promise<T>) {
    return this.run(source, operation, 'standings', true);
  }
  async platformStandings<T>(
    source: ChessNetworkSource,
    game: string,
    size: number,
    days: number,
    consume: (actor: string) => void,
  ): Promise<T> {
    const data = await platformRead(
      this.pool,
      this.capacity,
      source,
      { game, size, days },
      consume,
      (timer, slot, batch) =>
        this.execute(
          source,
          batch
            ? { batch }
            : async (tx) => {
                consume(tx.actorId);
                return tx.query('SELECT games.champions($1,$2,$3,$4) data', [
                  game,
                  'platform',
                  size,
                  days,
                ]);
              },
          true,
          timer,
          slot,
        ),
      checkedNetworkResult,
    );
    return data as T;
  }
  transaction<T>(
    source: ChessNetworkSource,
    operation: (tx: ChessNetworkTransaction) => Promise<T>,
    ranking = false,
  ) {
    return this.run(source, operation, 'transaction', ranking);
  }
  // Pool acquisition and BEGIN may overlap the second request. Close the pair
  // before issuing authentication. Never delay the first read to collect a pair
  // or reuse a previous authorization, and release the slot before polling.
  async inbox(source: ChessNetworkSource, read: InboxRead): Promise<Inbox> {
    const { game } = read;
    const pending = waitingInboxes.get(this.pool) ?? new Map<string, InboxPair>();
    waitingInboxes.set(this.pool, pending);
    const key = source.kind + ':' + source.sessionHash;
    const first = pending.get(key);
    if (first && first.game !== game && !first.second) {
      pending.delete(key);
      first.second = read;
      if (source.observe) first.observe = source.observe;
      const result = (await first.result)[1]!;
      if (result instanceof ChessNetworkError) throw result;
      return result;
    }
    const close = () => {
      if (pending.get(key) === pair) pending.delete(key);
    };
    const observed = {
      ...source,
      observe: (event: GameObservation) => {
        source.observe?.(event);
        pair.observe?.({ ...event, shared: true });
      },
    };
    const work = (tx: ChessNetworkTransaction) => readInboxes(tx, read, pair.second);
    const pair: InboxPair = { game, result: this.run(observed, work, 'inbox', false, close) };
    if (!first) pending.set(key, pair);
    try {
      const result = (await pair.result)[0]!;
      if (result instanceof ChessNetworkError) throw result;
      return result;
    } finally {
      close();
    }
  }
  perform<T>(
    source: ChessNetworkSource,
    name: GameOperation,
    operation: (tx: ChessNetworkTransaction) => Promise<T>,
  ) {
    return this.run(
      source,
      operation,
      name,
      ['standings', 'awards', 'match_honors'].includes(name),
    );
  }
  private async run<T>(
    source: ChessNetworkSource,
    operation: (tx: ChessNetworkTransaction) => Promise<T>,
    name: GameOperation,
    ranking: boolean,
    closePair?: () => void,
  ) {
    const timer = new GameTimer(name, ranking);
    const background = ranking || ['inbox', 'lobby', 'avatar', 'history', 'access'].includes(name);
    const enter = () => {
      timer.enter('slot');
      return this.capacity.all.run(
        (slot) => this.execute(source, operation, ranking, timer, slot, closePair),
        source.kind + ':' + source.sessionHash,
        background,
        closePair !== undefined,
      );
    };
    try {
      const result = await (ranking ? this.capacity.ranking.run(enter) : enter());
      timer.report(this.pool, source.observe);
      return result;
    } catch (error) {
      timer.report(this.pool, source.observe, error);
      throw error;
    }
  }
  private async execute<T>(
    source: ChessNetworkSource,
    operation:
      | ((tx: ChessNetworkTransaction) => Promise<T>)
      | { batch: (client: pg.PoolClient) => Promise<T> },
    ranking: boolean,
    timer: GameTimer,
    slot: GameSlot,
    closePair?: () => void,
  ) {
    timer.enter('pool');
    const lease = slot.inbox;
    delete slot.inbox;
    const client = lease?.client ?? (await this.pool.connect());
    timer.reusedCheckout = !!lease;
    const acquiredAt = lease?.acquiredAt ?? performance.now();
    let discard = false;
    let inboxCommitted = false;
    try {
      // These short interactive queries evaluate nested authorization predicates.
      // Avoid repeated JIT compilation while the source lock is held. The fixed
      // batch has no caller values and ends all settings on COMMIT or ROLLBACK.
      timer.enter('setup');
      timer.queries++;
      await client.query(
        ranking
          ? "BEGIN; SET LOCAL jit = off; SET LOCAL lock_timeout = '1000ms'; SET LOCAL statement_timeout = '1500ms'"
          : "BEGIN; SET LOCAL jit = off; SET LOCAL lock_timeout = '1000ms'; SET LOCAL statement_timeout = '5000ms'",
      );
      closePair?.();
      timer.enter('auth');
      timer.queries++;
      let result: T;
      if (typeof operation !== 'function') {
        result = await operation.batch(client);
      } else {
        const authenticated = await client.query<{
          data: { playerId: string; sourceId: string } | null;
        }>('SELECT games.authenticate($1,$2) data', [source.kind, source.sessionHash]);
        const actor = authenticated.rows[0]?.data;
        if (!actor) throw new ChessNetworkError('UNAUTHORIZED', 'Войдите в ASA заново.', 401);
        timer.enter('sql');
        result = await operation({
          actorId: actor.playerId,
          owner: source.kind + ':' + actor.sourceId,
          query: async <TResult>(sql: string, values: unknown[] = []) => {
            timer.queries++;
            if (timer.operation === 'standings') timer.calculations++;
            if (closePair) {
              // Only readInboxes uses this path. Its single, fixed SELECT has no
              // parameters. Both application budgets and live authentication
              // have completed. A PostgreSQL error stops the batch before COMMIT.
              if (inboxCommitted || values.length) throw Error('Invalid inbox batch');
              timer.enter('sqlCommit');
              const batch: unknown = await client.query(sql + '; COMMIT');
              if (
                !Array.isArray(batch) ||
                batch.length !== 2 ||
                batch[0]?.command !== 'SELECT' ||
                batch[1]?.command !== 'COMMIT' ||
                !Array.isArray(batch[0]?.rows?.[0]?.data)
              ) {
                discard = true;
                throw Error('Incomplete inbox transaction');
              }
              inboxCommitted = true;
              return batch[0].rows[0].data as TResult;
            }
            const response = await client.query<{ data: TResult }>(sql, values);
            return checkedNetworkResult(response.rows[0]?.data as TResult);
          },
        });
      }
      // A fully rate-limited pair has no SELECT. Commands and other reads
      // retain their explicit commit after the application operation.
      if (!inboxCommitted) {
        timer.enter('commit');
        timer.queries++;
        const commit = await client.query('COMMIT');
        inboxCommitted = !!closePair && commit.command === 'COMMIT';
      }
      // Only a confirmed COMMIT clears locks and transaction-local identity.
      // The scheduler either hands off synchronously or releases immediately.
      if (inboxCommitted && !this.pool.ending) {
        slot.inbox = { client, acquiredAt, transactions: (lease?.transactions ?? 0) + 1 };
      }
      return result;
    } catch (error) {
      timer.failedAt = timer.phase;
      if (inboxCommitted) throw error;
      timer.enter('rollback');
      timer.queries++;
      try {
        await client.query('ROLLBACK');
      } catch {
        // A broken connection must not re-enter the pool or mask the original failure.
        discard = true;
      }
      if (error && typeof error === 'object' && 'code' in error) {
        if (error.code === '55P03') throw busy('lock_timeout');
        if (error.code === '57014') throw busy('statement_timeout');
      }
      throw error;
    } finally {
      if (!slot.inbox) client.release(discard);
    }
  }
}
