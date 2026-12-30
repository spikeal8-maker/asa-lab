import { describe, expect, it, vi } from 'vitest';
import type { ActiveContext } from '@asa-lab/identity';
import type { FastifyRequest } from 'fastify';
import { ProductAnalyticsController } from './product-analytics.controller.js';
import type { ProductAnalyticsService } from './product-analytics.service.js';
import type { SeatContext } from './seat-context.js';

const ID = '11111111-1111-4111-8111-111111111111';
function fixture(account: boolean, seat: boolean) {
  const accountContext = {
    principalId: 'account-principal',
    accountId: 'account',
    workspaceId: 'workspace',
  } as ActiveContext;
  const seatContext = { principalId: 'seat-principal', seatId: 'seat' } as SeatContext;
  const analytics = {
    authenticatedRequest: vi.fn(
      async (
        _account: unknown,
        _seat: unknown,
        run: (a: ActiveContext | null, s: SeatContext | null) => Promise<unknown>,
      ) => run(account ? accountContext : null, seat ? seatContext : null),
    ),
    startModuleSession: vi.fn(async () => false),
    touchModuleSession: vi.fn(async () => false),
  };
  const controller = new ProductAnalyticsController(
    analytics as unknown as ProductAnalyticsService,
  );
  const request = {
    cookies: { asa_session: 'account-cookie', asa_student_session: 'seat-cookie' },
    headers: {},
    ip: '127.0.0.1',
    raw: { socket: { remoteAddress: '127.0.0.1' } },
  } as unknown as FastifyRequest;
  return { controller, request, analytics, accountContext, seatContext };
}
describe.each(['blocks', 'robotics', 'cad'] as const)(
  '%s uses authenticated ProductAnalytics endpoints',
  (moduleKey) => {
    it.each(['account', 'student'] as const)(
      'takes %s identity from cookies, never the client body',
      async (kind) => {
        const f = fixture(kind === 'account', kind === 'student');
        const result = await f.controller.startModuleSession(f.request, {
          sessionId: ID,
          projectId: ID,
          moduleKey,
        });
        expect(result).toEqual({ accepted: false, sessionId: ID });
        expect(f.analytics.startModuleSession).toHaveBeenCalledWith(
          expect.objectContaining({
            sessionId: ID,
            projectId: ID,
            moduleKey,
            actor: { kind, context: kind === 'account' ? f.accountContext : f.seatContext },
          }),
        );
        await f.controller.touchModuleSession(f.request, { sessionId: ID, closed: true });
        expect(f.analytics.touchModuleSession).toHaveBeenCalledWith({
          sessionId: ID,
          closed: true,
          actor: { kind, context: kind === 'account' ? f.accountContext : f.seatContext },
        });
        await expect(
          f.controller.startModuleSession(f.request, {
            sessionId: ID,
            projectId: ID,
            moduleKey,
            actorId: 'foreign',
          }),
        ).rejects.toMatchObject({ status: 400 });
      },
    );
    it('rejects simultaneous valid Account and Seat cookies and anonymous sessions', async () => {
      for (const [account, seat, status] of [
        [true, true, 409],
        [false, false, 401],
      ] as const) {
        const f = fixture(account, seat);
        await expect(
          f.controller.startModuleSession(f.request, {
            sessionId: ID,
            projectId: ID,
            moduleKey,
          }),
        ).rejects.toMatchObject({ status });
        await expect(
          f.controller.touchModuleSession(f.request, { sessionId: ID }),
        ).rejects.toMatchObject({ status });
        expect(f.analytics.startModuleSession).not.toHaveBeenCalled();
        expect(f.analytics.touchModuleSession).not.toHaveBeenCalled();
      }
    });
    it('still rejects unimplemented or unknown module keys', async () => {
      const f = fixture(true, false);
      for (const denied of ['drawing', 'unknown-module']) {
        await expect(
          f.controller.startModuleSession(f.request, {
            sessionId: ID,
            projectId: ID,
            moduleKey: denied,
          }),
        ).rejects.toMatchObject({ status: 400 });
      }
      expect(f.analytics.startModuleSession).not.toHaveBeenCalled();
    });
  },
);
