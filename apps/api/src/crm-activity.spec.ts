import { it, expect, vi } from 'vitest';
import type { FastifyRequest, FastifyReply } from 'fastify';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import type pg from 'pg';
import type { AiImageService } from './ai-image.service.js';
import { CrmUserController, requestPage } from './crm-user.controller.js';
const target = '12345678-1234-4123-a123-123456789abc';
it('rejects partial, oversized, forged and malformed request criteria', () => {
  expect(requestPage({})).toEqual([null, null, null, null, null, 20, null]);
  expect(requestPage({ kind: 'student', target, limit: '150' })).toEqual([
    'student',
    target,
    null,
    null,
    null,
    150,
    null,
  ]);
  for (const x of [
    { kind: 'student' },
    { seat: target },
    { from: '2026-01-01' },
    { limit: '151' },
    { kind: 'student', target: 'bad' },
    { cursor: 'wrong' },
    { model: ['invalid'] },
    { limit: ['20'] },
  ])
    expect(() => requestPage(x)).toThrow();
});
it('never sends stored bytes after a grant change, and releases transfer capacity', async () => {
  const releaseTransfer = vi.fn(),
    send = vi.fn(),
    bytes = vi.fn().mockResolvedValue(Buffer.from('fixture'));
  const lookup = vi
    .fn()
    .mockResolvedValueOnce({
      rows: [{ value: { owner: 'owner', thread: 'thread', image: 'image' } }],
    })
    .mockResolvedValueOnce({ rows: [{ value: {} }] });
  const controller = new CrmUserController(
    { resolve: async () => ({ principalId: 'principal' }) } as unknown as ActiveContextUseCase,
    {
      connect: async () => ({
        query: async (sql: string) => (sql.includes('crm_request_read') ? lookup() : {}),
        release: vi.fn(),
      }),
    } as unknown as pg.Pool,
    { bytes, acquireTransfer: async () => 'permit', releaseTransfer } as unknown as AiImageService,
  );
  await expect(
    controller.image(
      { cookies: { asa_session: 'session' }, id: 'test' } as unknown as FastifyRequest,
      'account',
      target,
      target,
      { send } as unknown as FastifyReply,
    ),
  ).rejects.toMatchObject({ status: 404 });
  expect(bytes).toHaveBeenCalledWith('owner', 'thread', 'image');
  expect(send).not.toHaveBeenCalled();
  expect(releaseTransfer).toHaveBeenCalledWith('owner', 'permit');
});
