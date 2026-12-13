import type { FastifyRequest, FastifyReply } from 'fastify';
import { hashPasswordAsync, hashSessionToken, type ActiveContextUseCase } from '@asa-lab/identity';
import type pg from 'pg';
import { it, expect, vi } from 'vitest';
import { CrmUserController } from './crm-user.controller.js';
const target = '12345678-1234-4123-a123-123456789abc';
const request = {
  cookies: { asa_session: 'session' },
  headers: { origin: 'https://asa.test', host: 'asa.test', 'content-type': 'application/json' },
  id: 'test',
  raw: { socket: { remoteAddress: '127.0.0.1' } },
  socket: { remoteAddress: '127.0.0.1' },
} as unknown as FastifyRequest;
const reply = { header: vi.fn() } as unknown as FastifyReply;
function make(password: string) {
  const sql = vi.fn(async (query: string, args?: unknown[]) => ({
    rowCount: args?.length,
    rows: [{ value: query.includes('crm_account_access') ? { action: 'issue' } : true }],
  }));
  const controller = new CrmUserController(
    {
      resolve: async () => ({ accountId: 'actor', principalId: 'principal' }),
    } as unknown as ActiveContextUseCase,
    {
      query: async () => ({ rows: [{ password_hash: password }] }),
      connect: async () => ({ query: sql, release: vi.fn() }),
    } as unknown as pg.Pool,
  );
  return { controller, sql };
}
it('confirms the administrator password, excludes credentials from SQL and only exposes the generated proof once', async () => {
  const password = 'test administrator secret',
    { controller, sql } = make(await hashPasswordAsync(password));
  const input = { action: 'issue', version: 'a'.repeat(64), reason: 'Поддержка', password };
  await expect(
    controller.accountAccess(request, reply, target, { ...input, password: 'incorrect' }),
  ).rejects.toMatchObject({ status: 400 });
  expect(sql).not.toHaveBeenCalled();
  const value = await controller.accountAccess(request, reply, target, input);
  const proof = 'token' in value ? value.token : '';
  expect(proof).toMatch(/^[a-zA-Z0-9_-]{43}$/);
  expect(JSON.stringify(sql.mock.calls)).not.toContain(proof);
  expect(JSON.stringify(sql.mock.calls)).not.toContain(password);
  expect(sql.mock.calls[2]![1]).toContain(hashSessionToken(proof));
  expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  await expect(
    controller.recover(request, reply, { token: proof, password: 'a new private password' }),
  ).resolves.toEqual({ changed: true });
  expect(JSON.stringify(sql.mock.calls)).not.toContain('a new private password');
});
it('rejects a foreign origin, account selector and short password before querying', async () => {
  const { controller, sql } = make('invalid');
  const body = { password: 'example long password', token: 'a'.repeat(43) };
  await expect(
    controller.recover(
      {
        ...request,
        headers: { ...request.headers, origin: 'https://elsewhere.test' },
      } as FastifyRequest,
      reply,
      body,
    ),
  ).rejects.toMatchObject({ status: 403 });
  for (const change of [{ target }, { password: 'short' }, { token: 'invalid' }])
    await expect(controller.recover(request, reply, { ...body, ...change })).rejects.toMatchObject({
      status: 400,
    });
  expect(sql).not.toHaveBeenCalled();
});
