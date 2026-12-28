import { AuthRequestError } from './auth-request';

// Fixed labels only: never export a URL, route parameter, body or error message.
export const REQUEST_OPERATIONS = [
  'auth_me',
  'auth_refresh',
  'auth_other',
  'project_read',
  'project_save',
  'electronics_draft_read',
  'electronics_draft_write',
  'blocks_runtime_session',
  'game_invitations',
  'game_lobby',
  'game_access',
  'game_command',
  'game_state',
  'game_accept',
  'game_invite',
  'game_awards',
  'game_standings',
  'game_schulte_round',
  'game_memory_round',

  'other_api',
] as const;
export const REQUEST_METHODS = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'OTHER',
] as const;
export const REQUEST_FAILURE_KINDS = [
  'http',
  'timeout',
  'cancelled',
  'network',
  'unknown',
] as const;

export function requestMethod(method: string): string {
  const normalized = method.toUpperCase();
  return REQUEST_METHODS.includes(normalized as (typeof REQUEST_METHODS)[number])
    ? normalized
    : 'OTHER';
}

export function requestOperation(path: string, method: string, module: string): string {
  const gameRoute = /^\/api\/games\/(?:chess|checkers)\/(notifications|access|lobby)$/.exec(
    path,
  )?.[1];
  if (method === 'GET' && gameRoute === 'notifications') return 'game_invitations';
  if (method === 'GET' && gameRoute === 'access') return 'game_access';
  if (method === 'POST' && gameRoute === 'lobby') return 'game_lobby';
  if (method === 'POST' && /^\/api\/games\/(chess|checkers)\/matches\/[^/]+\/commands$/.test(path))
    return 'game_command';
  if (method === 'GET' && /^\/api\/games\/(chess|checkers)\/matches\/[^/]+$/.test(path))
    return 'game_state';
  if (method === 'POST' && /^\/api\/games\/(chess|checkers)\/invites\/[^/]+\/accept$/.test(path))
    return 'game_accept';
  if (
    method === 'POST' &&
    /^\/api\/games\/(chess|checkers)\/(invites|players\/[^/]+\/challenge)$/.test(path)
  )
    return 'game_invite';
  if (
    method === 'GET' &&
    /^\/api\/games\/(avatar-honors|match-honors\/(chess|checkers)\/[^/]+)$/.test(path)
  )
    return 'game_awards';
  if (
    method === 'GET' &&
    /^\/api\/games\/champions\/(chess|checkers|chess-bots|checkers-bots|schulte|memory)$/.test(path)
  )
    return 'game_standings';
  if (method === 'POST' && path === '/api/games/memory/round') return 'game_memory_round';
  if (method === 'POST' && path === '/api/games/schulte/round') return 'game_schulte_round';
  if (path === '/api/auth/me') return 'auth_me';
  if (path === '/api/auth/refresh') return 'auth_refresh';
  if (path.startsWith('/api/auth/')) return 'auth_other';
  if (/^\/api\/projects\/[^/]+\/blocks\/runtime-session$/.test(path))
    return 'blocks_runtime_session';
  const read = method === 'GET' || method === 'HEAD';
  if (/^\/api\/projects\/[^/]+$/.test(path) && read)
    return module === 'electronics' ? 'electronics_draft_read' : 'project_read';
  if (/^\/api\/projects\/[^/]+\/draft$/.test(path) && (read || method === 'PUT'))
    return module === 'electronics'
      ? read
        ? 'electronics_draft_read'
        : 'electronics_draft_write'
      : read
        ? 'project_read'
        : 'project_save';
  return 'other_api';
}

export function requestFailureKind(failure: unknown, signal?: AbortSignal | null): string {
  const dom = failure instanceof DOMException;
  if (signal?.aborted && (signal.reason === failure || (dom && failure.name === 'AbortError'))) {
    const reason = signal.reason;
    if (
      (reason instanceof AuthRequestError && reason.code === 'auth_timeout') ||
      (reason instanceof DOMException && reason.name === 'TimeoutError')
    )
      return 'timeout';
    return 'cancelled';
  }
  return !signal?.aborted && failure instanceof TypeError ? 'network' : 'unknown';
}

export function validRequestDetails(v: Record<string, unknown>): boolean {
  return (
    (v.operation === undefined ||
      REQUEST_OPERATIONS.includes(v.operation as (typeof REQUEST_OPERATIONS)[number])) &&
    (v.method === undefined ||
      REQUEST_METHODS.includes(v.method as (typeof REQUEST_METHODS)[number])) &&
    (v.failureKind === undefined ||
      REQUEST_FAILURE_KINDS.includes(v.failureKind as (typeof REQUEST_FAILURE_KINDS)[number])) &&
    (v.code !== 'request_cancelled' ||
      (v.failureKind === 'cancelled' &&
        ['GET', 'HEAD'].includes(v.method as string) &&
        v.phase === 'request'))
  );
}
