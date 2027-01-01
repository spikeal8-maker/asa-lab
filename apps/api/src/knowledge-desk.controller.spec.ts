import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { KnowledgeDeskController } from './knowledge-desk.controller';
import { STUDENT_SESSION_COOKIE } from './seat-context';

it('rejects actor injection and never uses an administrator session over a class seat', async () => {
  const resolve = vi.fn();
  const controller = new KnowledgeDeskController(null, { resolve } as never, {} as never);
  const request = { cookies: { [STUDENT_SESSION_COOKIE]: 'student' } } as unknown as FastifyRequest;
  await expect(controller.read(request, 'desk', {})).rejects.toMatchObject({ status: 403 });
  await expect(controller.write(request, 'create', { actor: randomUUID() })).rejects.toMatchObject({
    status: 400,
  });
  expect(resolve).not.toHaveBeenCalled();
});

it('binds settings to the server account and accepts only single-purpose commands', async () => {
  const actor = randomUUID(),
    target = randomUUID();
  const query = vi.fn().mockResolvedValue({ rows: [{ result: { articleThreshold: 10 } }] });
  const resolve = vi.fn().mockResolvedValue({ principalId: actor });
  const controller = new KnowledgeDeskController(
    { query } as never,
    { resolve } as never,
    {} as never,
  );
  const req = { cookies: { asa_session: 'account' } } as unknown as FastifyRequest;
  const mixed = {
    cookies: { asa_session: 'account', [STUDENT_SESSION_COOKIE]: 'seat' },
  } as unknown as FastifyRequest;
  await expect(controller.read(mixed, 'settings', {})).rejects.toMatchObject({ status: 403 });
  await expect(controller.write(mixed, 'appoint', { id: target })).rejects.toMatchObject({
    status: 403,
  });
  const requirements = { requireSummary: true, requireCover: false };
  await expect(controller.write(mixed, 'requirements', requirements)).rejects.toMatchObject({
    status: 403,
  });
  for (const invalid of [
    { requireCover: true },
    { ...requirements, requireSummary: 'true' },
    { ...requirements, requireCover: 0 },
    { ...requirements, actor },
    { ...requirements, id: target },
  ])
    await expect(controller.write(req, 'requirements', invalid)).rejects.toMatchObject({
      status: 400,
    });
  await expect(
    controller.write(req, 'edit', { id: target, revision: 1, ...requirements }),
  ).rejects.toMatchObject({ status: 400 });
  for (const value of [-1, 0.5, '10', 1_000_001])
    await expect(controller.write(req, 'threshold', { threshold: value })).rejects.toMatchObject({
      status: 400,
    });
  await expect(controller.write(req, 'appoint', { id: target, actor })).rejects.toMatchObject({
    status: 400,
  });
  await expect(
    controller.write(req, 'create', { cover: 'https://example.test/cover.png' }),
  ).rejects.toMatchObject({ status: 400 });
  await expect(
    controller.write(req, 'create', { kind: 'news', canNews: true }),
  ).rejects.toMatchObject({ status: 400 });
  expect(query).not.toHaveBeenCalled();
  await controller.write(req, 'requirements', requirements);
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining('knowledge_command'), [
    actor,
    'requirements',
    null,
    null,
    JSON.stringify(requirements),
  ]);
  await controller.write(req, 'threshold', { threshold: 10 });
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining('knowledge_command'), [
    actor,
    'threshold',
    null,
    null,
    '{"threshold":10}',
  ]);
  await controller.write(req, 'revoke', { id: target });
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining('knowledge_command'), [
    actor,
    'revoke',
    target,
    null,
    JSON.stringify({ id: target }),
  ]);
  for (const [code, fragment] of [
    ['rating', 'баллов'],
    ['draft_empty', 'черновик'],
    ['publication_incomplete', '10 знаков'],
    ['summary_required', 'краткое описание'],
    ['cover_required', 'обложку'],
    ['summary_cover_required', 'описание и выберите обложку'],
  ] as const) {
    query.mockResolvedValueOnce({ rows: [{ result: { error: code } }] });
    await expect(
      controller.write(req, 'publish', { id: target, revision: 1 }),
    ).rejects.toMatchObject({
      status: 422,
      response: { error: { code, message: expect.stringContaining(fragment) } },
    });
  }
});
