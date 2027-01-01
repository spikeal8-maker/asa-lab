import type pg from 'pg';
import { ChessNetworkError } from '../domain/chess-network.js';

export type GameOperation =
  | 'transaction'
  | 'command'
  | 'accept'
  | 'invite'
  | 'state'
  | 'history'
  | 'lobby'
  | 'inbox'
  | 'access'
  | 'avatar'
  | 'awards'
  | 'standings'
  | 'match_honors'
  | 'memory_start'
  | 'memory_finish'
  | 'schulte_start'
  | 'schulte_finish'
  | 'bot_win';
export type GamePhase =
  'ranking' | 'slot' | 'pool' | 'setup' | 'auth' | 'sql' | 'sqlCommit' | 'commit' | 'rollback';
type Failure =
  | 'queue_full'
  | 'slot_timeout'
  | 'lock_timeout'
  | 'statement_timeout'
  | 'rejected'
  | 'pool_error'
  | 'database_error';
export type GameObservation = {
  operation: GameOperation;
  phase: GamePhase;
  reason: 'ok' | Failure;
  elapsedMs: number;
  times: Partial<Record<GamePhase, number>>;
  shared?: boolean;
  calculations?: number;
  reusedCheckout?: boolean;
  queries: number;
  poolWaiting: number;
};

function failure(error: unknown, phase: GamePhase): Failure {
  if (error instanceof ChessNetworkError && 'reason' in error) {
    const reason = error.reason;
    if (
      reason === 'queue_full' ||
      reason === 'slot_timeout' ||
      reason === 'lock_timeout' ||
      reason === 'statement_timeout'
    )
      return reason;
  }
  return error instanceof ChessNetworkError
    ? 'rejected'
    : phase === 'pool'
      ? 'pool_error'
      : 'database_error';
}

// Only closed labels, durations and counts can cross the repository boundary.
// Long-poll sleep is outside each measurement. Query time includes successful lock waits.
export class GameTimer {
  private start = performance.now();
  private since = this.start;
  private times: GameObservation['times'] = {};
  queries = 0;
  calculations = 0;
  shared = false;
  followers?: GameTimer[];
  reusedCheckout = false;
  phase: GamePhase;
  failedAt?: GamePhase;
  constructor(
    readonly operation: GameOperation,
    ranking: boolean,
  ) {
    this.phase = ranking ? 'ranking' : 'slot';
  }
  enter(phase: GamePhase) {
    for (const other of this.followers ?? []) other.enter(phase);
    const now = performance.now();
    this.times[this.phase] = Math.round((this.times[this.phase] ?? 0) + now - this.since);
    this.phase = phase;
    this.since = now;
  }
  report(pool: pg.Pool, observe: ((event: GameObservation) => void) | undefined, error?: unknown) {
    if (!observe) return;
    try {
      this.enter(this.phase);
      const phase = this.failedAt ?? this.phase;
      observe({
        operation: this.operation,
        phase,
        reason: error === undefined ? 'ok' : failure(error, phase),
        elapsedMs: Math.round(performance.now() - this.start),
        times: this.times,
        queries: this.queries,
        ...(this.operation === 'standings' ? { calculations: this.calculations } : {}),
        ...(this.shared ? { shared: true } : {}),
        ...(this.reusedCheckout ? { reusedCheckout: true } : {}),
        poolWaiting: pool.waitingCount ?? 0,
      });
    } catch {
      /* Telemetry cannot alter a transaction or mask its result. */
    }
  }
}
