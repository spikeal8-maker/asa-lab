import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { hashSessionToken, type ActiveContextUseCase } from '@asa-lab/identity';
import { TOKENS } from './tokens';
import { createApiApp } from './app.factory';
import { AccountVerificationService } from './account-verification.service';
import type { SeatContextUseCase } from './seat-context';

const id = randomUUID(),
  actor = randomUUID(),
  seat = randomUUID();
const path = '/api/knowledge-desk/community/';
const host = '127.0.0.1:4612';
const headers = { host, origin: 'http://' + host, cookie: 'asa_session=test' };
let app: Awaited<ReturnType<typeof createApiApp>>;
let http: FastifyInstance;
const query = vi
  .fn<(params: unknown[]) => Promise<{ rows: { result: Record<string, unknown> }[] }>>()
  .mockResolvedValue({
    rows: [{ result: { ok: true } }],
  });

beforeAll(async () => {
  const pool = {
    async query(sql: string, params: unknown[]) {
      return sql.includes('knowledge_community(') ? query(params) : { rows: [] };
    },
    end: async () => {},
  } as unknown as pg.Pool;
  app = await createApiApp({
    pool,
    analyticsPool: null,
    webDist: null,
    allowedWebOrigin: headers.origin,
  });
  const accounts = app.get<ActiveContextUseCase>(TOKENS.activeContextUseCase);
  vi.spyOn(accounts, 'resolve').mockImplementation(async (token) =>
    token === 'test'
      ? ({ principalId: actor, accountId: actor } as Awaited<
          ReturnType<ActiveContextUseCase['resolve']>
        >)
      : null,
  );
  const seats = app.get<SeatContextUseCase>(TOKENS.seatContextUseCase);
  vi.spyOn(seats, 'resolveExisting').mockImplementation(async (token) =>
    token === 'class'
      ? ({ principalId: seat } as Awaited<ReturnType<SeatContextUseCase['resolveExisting']>>)
      : null,
  );
  vi.spyOn(
    app.get<AccountVerificationService>(TOKENS.accountVerification),
    'isEnabled',
  ).mockResolvedValue(false);
  http = app.getHttpAdapter().getInstance() as unknown as FastifyInstance;
});
afterAll(async () => {
  await app?.close();
  vi.restoreAllMocks();
});
const get = (suffix: string, cookie = headers.cookie) =>
  http.inject({ method: 'GET', url: path + suffix, headers: { ...headers, cookie } });
const post = (payload: Record<string, unknown>, suffix = id as string) =>
  http.inject({ method: 'POST', url: path + suffix, headers, payload });
it('binds personal and classroom sessions and rejects ambiguous cookies', async () => {
  expect((await get(id, 'asa_session=missing')).statusCode).toBe(401);
  expect((await get(id, 'asa_student_session=invalid')).statusCode).toBe(401);
  const student = 'asa_student_session=class';
  expect((await get(id, 'asa_session=test; ' + student)).statusCode).toBe(409);
  expect((await get('reports', student)).statusCode).toBe(403);
  const before = randomUUID();
  const response = await get(id + '?before=' + before, student);
  expect(response.statusCode).toBe(200);
  expect(response.headers['cache-control']).toContain('no-store');
  expect(query).toHaveBeenLastCalledWith([
    seat,
    hashSessionToken('class'),
    'discussion',
    [id],
    before,
    '{}',
  ]);
  const ids = [id, randomUUID()];
  expect((await get('counts?ids=' + ids.join(','))).statusCode).toBe(200);
  expect(query).toHaveBeenLastCalledWith([
    actor,
    hashSessionToken('test'),
    'counts',
    ids,
    null,
    '{}',
  ]);
  const mutationId = randomUUID();
  expect((await post({ action: 'add', body: ' Вопрос ', mutationId })).statusCode).toBe(200);
  expect(query).toHaveBeenLastCalledWith([
    actor,
    hashSessionToken('test'),
    'write',
    [id],
    null,
    JSON.stringify({ action: 'add', body: 'Вопрос', mutationId }),
  ]);
});
it('rejects actor overrides, oversized or malformed data before the database call', async () => {
  query.mockClear();
  const target = { commentId: randomUUID(), revision: 1 };
  for (const payload of [
    { action: 'write' },
    { action: 'like', liked: true, actor },
    { action: 'like', liked: 'yes' },
    { action: 'add', body: 'hello' },
    { action: 'add', mutationId: randomUUID(), body: '  ' },
    { action: 'add', mutationId: randomUUID(), body: '\u0000' },
    { action: 'edit', ...target, body: 'x'.repeat(2001) },
    { action: 'report', ...target, reason: 'x'.repeat(501) },
    { action: 'dismiss', ...target, revision: 0 },
    { action: 'delete', ...target, admin: true },
  ])
    expect((await post(payload)).statusCode).toBe(400);
  expect((await post({ action: 'like', liked: true }, id + '?actor=' + actor)).statusCode).toBe(
    400,
  );
  for (const suffix of [
    id + '?actor=' + actor,
    'bad-id',
    id + '?before=text',
    'reports?ids=' + id,
    'counts?ids=' + Array(51).fill(id).join(','),
  ]) {
    expect((await get(suffix)).statusCode).toBe(400);
  }
  expect(query).not.toHaveBeenCalled();
});
it('maps access, concurrency and quota errors without exposing private data', async () => {
  for (const [error, status] of Object.entries({
    unauthorized: 401,
    forbidden: 403,
    not_available: 404,
    conflict: 409,
    too_many_requests: 429,
  })) {
    query.mockResolvedValueOnce({ rows: [{ result: { error } }] });
    const result = await post({ action: 'like', liked: true });
    expect(result.statusCode).toBe(status);
    expect(result.json()).toMatchObject({ error: { code: error } });
  }
});
