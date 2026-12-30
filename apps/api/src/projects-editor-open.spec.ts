import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { ProjectsController } from './projects.controller.js';
import { STUDENT_SESSION_COOKIE } from './seat-context.js';
import { SESSION_COOKIE } from './tokens.js';

const projectId = randomUUID();
const openId = randomUUID();
function fixture(cookies: Record<string, string>) {
  const account = { principalId: randomUUID(), tenantId: randomUUID() };
  const seat = {
    ...account,
    principalId: randomUUID(),
    seatId: randomUUID(),
    classroomId: randomUUID(),
  };
  const activeContext = {
    resolve: vi.fn(async (token?: string) => (token === 'account' ? account : null)),
  };
  const seatContext = {
    resolve: vi.fn(async (token?: string) => (token === 'seat' ? seat : null)),
  };
  const query = vi.fn(async () => ({ rows: [] }));
  const controller = Object.create(ProjectsController.prototype) as ProjectsController;
  Object.assign(controller, { activeContext, seatContext, pool: { query } });
  const request = { cookies } as unknown as FastifyRequest;
  return {
    account,
    seat,
    activeContext,
    query,
    record: (body: unknown) => controller.editorOpened(request, projectId, body),
  };
}

describe('project editor opening receipt', () => {
  it.each([true, false])(
    'uses only the selected server identity (seat=%s) and the original visit ID',
    async (useSeat) => {
      const f = fixture({
        [SESSION_COOKIE]: 'account',
        ...(useSeat ? { [STUDENT_SESSION_COOKIE]: 'seat' } : {}),
      });
      await expect(f.record({ openId })).resolves.toEqual({ accepted: true });
      expect(f.query).toHaveBeenCalledWith('SELECT public.record_project_editor_open($1,$2,$3)', [
        useSeat ? f.seat.principalId : f.account.principalId,
        projectId,
        openId,
      ]);
      if (useSeat) expect(f.activeContext.resolve).not.toHaveBeenCalled();
    },
  );

  it.each([{}, { [SESSION_COOKIE]: 'account', [STUDENT_SESSION_COOKIE]: 'revoked' }])(
    'does not fall back from invalid credentials',
    async (cookies) => {
      const f = fixture(cookies);
      await expect(f.record({ openId })).rejects.toMatchObject({ status: 401 });
      expect(f.query).not.toHaveBeenCalled();
    },
  );

  it.each([
    null,
    {},
    { openId: 'invalid' },
    { openId, principalId: randomUUID() },
    { openId, count: 100 },
  ])('rejects invalid or forged receipts %j', async (body) => {
    const f = fixture({ [SESSION_COOKIE]: 'account' });
    await expect(f.record(body)).rejects.toMatchObject({ status: 400 });
    expect(f.query).not.toHaveBeenCalled();
  });
});
