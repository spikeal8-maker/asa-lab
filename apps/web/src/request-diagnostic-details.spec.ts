import { describe, expect, it } from 'vitest';
import { AuthRequestError } from './auth-request';
import { requestFailureKind, requestMethod, requestOperation } from './request-diagnostic-details';

describe('bounded request classifications', () => {
  it.each([
    ['/api/games/chess/notifications', 'GET', 'chess', 'game_invitations'],
    ['/api/games/checkers/notifications', 'GET', 'checkers', 'game_invitations'],
    ['/api/games/checkers/access', 'GET', 'checkers', 'game_access'],
    ['/api/games/chess/lobby', 'POST', 'chess', 'game_lobby'],
    ['/api/games/chess/lobby', 'GET', 'chess', 'other_api'],
    ['/api/games/chess/notifications/private', 'GET', 'chess', 'other_api'],
    ['/api/games/chess/matches/private/commands', 'POST', 'portal', 'game_command'],
    ['/api/games/checkers/matches/private', 'GET', 'portal', 'game_state'],
    ['/api/games/checkers/invites/1234/accept', 'POST', 'portal', 'game_accept'],
    ['/api/games/chess/players/private/challenge', 'POST', 'portal', 'game_invite'],
    ['/api/games/chess/invites', 'POST', 'portal', 'game_invite'],
    ['/api/games/chess/invites', 'GET', 'portal', 'other_api'],
    ['/api/games/checkers/matches/private/commands', 'GET', 'portal', 'other_api'],
    ['/api/games/chess/matches/private', 'POST', 'portal', 'other_api'],
    ['/api/games/other/matches/private', 'GET', 'portal', 'other_api'],
    ['/api/games/avatar-honors', 'GET', 'robotics', 'game_awards'],
    ['/api/games/champions/chess-bots', 'GET', 'portal', 'game_standings'],
    ['/api/games/champions/checkers-bots', 'GET', 'portal', 'game_standings'],
    ['/api/games/champions/memory-bots', 'GET', 'portal', 'other_api'],
    ['/api/games/champions/schulte', 'GET', 'portal', 'game_standings'],
    ['/api/games/champions/memory', 'GET', 'portal', 'game_standings'],
    ['/api/games/memory/round', 'POST', 'portal', 'game_memory_round'],
    ['/api/games/schulte/round', 'POST', 'portal', 'game_schulte_round'],
    ['/api/auth/me', 'GET', 'electronics', 'auth_me'],
    ['/api/auth/refresh', 'POST', 'electronics', 'auth_refresh'],
    ['/api/projects/private-user', 'GET', 'portal', 'project_read'],
    ['/api/projects/private-user', 'GET', 'electronics', 'electronics_draft_read'],
    ['/api/projects/private-user/draft', 'PUT', 'electronics', 'electronics_draft_write'],
    ['/api/projects/private-user/draft', 'PUT', 'scratch', 'project_save'],
    [
      '/api/projects/private-user/blocks/runtime-session',
      'POST',
      'scratch',
      'blocks_runtime_session',
    ],
    ['/api/private-token', 'GET', 'electronics', 'other_api'],
  ])('maps %s to a fixed operation', (path, method, module, operation) => {
    expect(requestOperation(path, method, module)).toBe(operation);
  });
  it('normalizes methods and distinguishes confirmed aborts from ambiguous failures', () => {
    expect(requestMethod('patch')).toBe('PATCH');
    expect(requestMethod('private')).toBe('OTHER');
    const signal = new AbortController();
    const timeout = new AuthRequestError('auth_timeout');
    signal.abort(timeout);
    expect(requestFailureKind(timeout, signal.signal)).toBe('timeout');
    expect(requestFailureKind(new TypeError('private'), signal.signal)).toBe('unknown');
    const cancel = new AbortController();
    cancel.abort(new AuthRequestError('auth_cancelled'));
    expect(requestFailureKind(cancel.signal.reason, cancel.signal)).toBe('cancelled');
    expect(requestFailureKind(new DOMException('private', 'AbortError'))).toBe('unknown');
    expect(requestFailureKind(new TypeError('private'))).toBe('network');
  });
});
