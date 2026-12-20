import { networkCapacity } from './network-capacity.js';
import type pg from 'pg';
import { ChessNetworkError } from '../domain/chess-network.js';

export interface ChessNetworkSource {
  kind: 'account' | 'student_seat';
  sessionHash: string;
}
export interface ChessNetworkTransaction {
  actorId: string;
  owner: string;
  query<T>(sql: string, values?: unknown[]): Promise<T>;
}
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
    return this.capacity.ranking.run(() => this.transaction(source, operation, true));
  }
  async transaction<T>(
    source: ChessNetworkSource,
    operation: (tx: ChessNetworkTransaction) => Promise<T>,
    ranking = false,
  ): Promise<T> {
    return this.capacity.all.run(
      () => this.execute(source, operation, ranking),
      source.kind + ':' + source.sessionHash,
    );
  }
  private async execute<T>(
    source: ChessNetworkSource,
    operation: (tx: ChessNetworkTransaction) => Promise<T>,
    ranking: boolean,
  ) {
    const client = await this.pool.connect();
    try {
      // These short interactive queries evaluate nested authorization predicates.
      // Avoid repeated JIT compilation while the source lock is held. The fixed
      // batch has no caller values and ends all settings on COMMIT or ROLLBACK.
      await client.query(
        ranking
          ? "BEGIN; SET LOCAL jit = off; SET LOCAL lock_timeout = '1000ms'; SET LOCAL statement_timeout = '1500ms'"
          : "BEGIN; SET LOCAL jit = off; SET LOCAL lock_timeout = '1000ms'; SET LOCAL statement_timeout = '5000ms'",
      );
      const authenticated = await client.query<{
        data: { playerId: string; sourceId: string } | null;
      }>('SELECT games.authenticate($1,$2) data', [source.kind, source.sessionHash]);
      const actor = authenticated.rows[0]?.data;
      if (!actor) throw new ChessNetworkError('UNAUTHORIZED', 'Войдите в ASA заново.', 401);
      const result = await operation({
        actorId: actor.playerId,
        owner: source.kind + ':' + actor.sourceId,
        query: async <TResult>(sql: string, values: unknown[] = []) => {
          const response = await client.query<{ data: TResult }>(sql, values);
          return checkedNetworkResult(response.rows[0]?.data as TResult);
        },
      });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        ['57014', '55P03'].includes(String(error.code))
      )
        throw new ChessNetworkError(
          'UNAVAILABLE',
          'Игровой сервер занят. Повторите чуть позже.',
          503,
        );
      throw error;
    } finally {
      client.release();
    }
  }
}
