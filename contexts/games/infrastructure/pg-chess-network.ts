import { GameTimer, type GameObservation, type GameOperation } from './game-observation.js';
import { busy, networkCapacity } from './network-capacity.js';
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
type InboxRead = (tx: ChessNetworkTransaction) => Promise<Inbox>;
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
  async inbox(
    source: ChessNetworkSource,
    game: 'chess' | 'checkers',
    read: InboxRead,
  ): Promise<Inbox> {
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
    const work = async (tx: ChessNetworkTransaction) => {
      const results: (Inbox | ChessNetworkError)[] = [];
      for (const request of [read, pair.second]) {
        if (!request) continue;
        try {
          results.push(await request(tx));
        } catch (error) {
          // An application budget is per game. Database errors still roll back the batch.
          if (!(error instanceof ChessNetworkError) || error.status !== 429) throw error;
          results.push(error);
        }
      }
      return results;
    };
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
    beforeAuthenticate?: () => void,
  ) {
    const timer = new GameTimer(name, ranking);
    const background = ranking || ['inbox', 'lobby', 'avatar', 'history', 'access'].includes(name);
    const enter = () => {
      timer.enter('slot');
      return this.capacity.all.run(
        () => this.execute(source, operation, ranking, timer, beforeAuthenticate),
        source.kind + ':' + source.sessionHash,
        background,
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
    operation: (tx: ChessNetworkTransaction) => Promise<T>,
    ranking: boolean,
    timer: GameTimer,
    beforeAuthenticate?: () => void,
  ) {
    timer.enter('pool');
    const client = await this.pool.connect();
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
      beforeAuthenticate?.();
      timer.enter('auth');
      timer.queries++;
      const authenticated = await client.query<{
        data: { playerId: string; sourceId: string } | null;
      }>('SELECT games.authenticate($1,$2) data', [source.kind, source.sessionHash]);
      const actor = authenticated.rows[0]?.data;
      if (!actor) throw new ChessNetworkError('UNAUTHORIZED', 'Войдите в ASA заново.', 401);
      timer.enter('sql');
      const result = await operation({
        actorId: actor.playerId,
        owner: source.kind + ':' + actor.sourceId,
        query: async <TResult>(sql: string, values: unknown[] = []) => {
          timer.queries++;
          const response = await client.query<{ data: TResult }>(sql, values);
          return checkedNetworkResult(response.rows[0]?.data as TResult);
        },
      });
      timer.enter('commit');
      timer.queries++;
      await client.query('COMMIT');
      return result;
    } catch (error) {
      timer.failedAt = timer.phase;
      timer.enter('rollback');
      timer.queries++;
      await client.query('ROLLBACK');
      if (error && typeof error === 'object' && 'code' in error) {
        if (error.code === '55P03') throw busy('lock_timeout');
        if (error.code === '57014') throw busy('statement_timeout');
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
