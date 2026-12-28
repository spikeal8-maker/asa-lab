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
