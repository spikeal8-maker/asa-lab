import type pg from 'pg';
import type { SeatContext } from './seat-context.js';

export const CLASSROOM_GAMES = ['chess', 'checkers', 'schulte', 'memory'] as const;
export type OfflineGame = (typeof CLASSROOM_GAMES)[number];
export type GameRules = Partial<
  Record<
    OfflineGame,
    { mode: 'deny'; threshold: null } | { mode: 'rating_threshold'; threshold: number }
  >
>;
export type GamesMode = 'allow' | 'deny' | 'rating_threshold';
export type GamesOverride = 'inherit' | 'allow' | 'deny';
export type GamesReason =
  | 'allowed'
  | 'access_unavailable'
  | 'policy_revoked'
  | 'class_disabled'
  | 'seat_disabled'
  | 'rating_below_threshold'
  | 'rating_unavailable'
  | 'unsupported_game';

/** Own decision only: no identity, roster, score, rank or durable capability. */
export interface GamesAdmission {
  readonly granted: boolean;
  readonly reason: GamesReason;
  readonly threshold: number | null;
}

export interface GamesPolicySnapshot {
  readonly eligible: boolean;
  readonly state: 'active' | 'revoked';
  readonly mode: GamesMode;
  readonly threshold: number | null;
  readonly override: GamesOverride;
  readonly rating: number | null;
  readonly gameRules?: GameRules;
}

export function isOfflineGame(value: unknown): value is OfflineGame {
  return CLASSROOM_GAMES.some((game) => game === value);
}

export function evaluateGamesAccess(
  game: unknown,
  policy: GamesPolicySnapshot | null,
): GamesAdmission {
  const deny = (reason: GamesReason, threshold: number | null = null): GamesAdmission => ({
    granted: false,
    reason,
    threshold,
  });
  if (!isOfflineGame(game)) return deny('unsupported_game');
  if (!policy || policy.eligible !== true) return deny('access_unavailable');
  if (policy.state === 'revoked') return deny('policy_revoked');
  if (policy.state !== 'active') return deny('access_unavailable');
  // Explicit Seat allow bypasses the class rule, never identity/activity/revocation.
  // SQL resolves the standard-access exception for this exact class and Seat.
  if (policy.override === 'deny') return deny('seat_disabled');
  if (policy.override === 'allow') return { granted: true, reason: 'allowed', threshold: null };
  if (policy.override !== 'inherit') return deny('access_unavailable');
  const rule = policy.gameRules?.[game];
  if (policy.mode === 'deny' || rule?.mode === 'deny') return deny('class_disabled');
  const valid = (value: number | null): value is number =>
    value !== null && Number.isFinite(value) && value >= 0 && value <= 100;
  if (policy.mode !== 'allow' && (policy.mode !== 'rating_threshold' || !valid(policy.threshold))) {
    return deny('access_unavailable');
  }
  if (rule !== undefined && (rule.mode !== 'rating_threshold' || !valid(rule.threshold))) {
    return deny('access_unavailable');
  }
  if (policy.mode === 'allow' && !rule)
    return { granted: true, reason: 'allowed', threshold: null };
  const threshold = Math.max(
    policy.mode === 'rating_threshold' ? policy.threshold! : 0,
    rule?.threshold ?? 0,
  );
  if (!valid(policy.rating)) return deny('rating_unavailable', threshold);
  return policy.rating >= threshold
    ? { granted: true, reason: 'allowed', threshold }
    : deny('rating_below_threshold', threshold);
}

/** Re-read on every operation; callers must already have selected a trusted Seat.
 * SQL rechecks exact principal/tenant/class/session/credential/link activity in one
 * snapshot. This helper does not authorize project ACL or assigned game work.
 */
export async function currentSeatGamesSnapshot(
  pool: pg.Pool | null,
  seat: SeatContext,
  sessionHash: string,
): Promise<GamesPolicySnapshot | null> {
  if (!pool) return null;
  const result = await pool.query<{ data: GamesPolicySnapshot | null }>(
    'SELECT public.classroom_games_admission_snapshot($1,$2,$3,$4,$5) AS data',
    [seat.principalId, seat.tenantId, seat.classroomId, seat.seatId, sessionHash],
  );
  return result.rows[0]?.data ?? null;
}

export async function currentSeatGamesAccess(
  pool: pg.Pool | null,
  seat: SeatContext,
  sessionHash: string,
  game: OfflineGame,
): Promise<GamesAdmission> {
  return evaluateGamesAccess(game, await currentSeatGamesSnapshot(pool, seat, sessionHash));
}
