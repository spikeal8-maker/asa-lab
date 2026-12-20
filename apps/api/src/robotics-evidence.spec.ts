import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type pg from 'pg';
import type { FastifyRequest } from 'fastify';
import type { AccountDirectoryPort, ActiveContextUseCase } from '@asa-lab/identity';
import { createInitialRoboticsProject } from '@asa-lab/robotics/document';
import { LearningEssayAttemptsController } from './learning-essay-attempts.controller.js';
import { RoboticsEvidenceController } from './robotics-evidence.controller.js';
import type { SeatContextUseCase } from './seat-context.js';
import { createApiModuleRegistry } from './module-registry.js';

const request = {
  cookies: { asa_student_session: 'seat', asa_session: 'account' },
} as unknown as FastifyRequest;
const principal = randomUUID(),
  project = randomUUID(),
  run = randomUUID(),
  attempt = randomUUID(),
  snapshot = randomUUID();
const registry = createApiModuleRegistry();
function setup(educator = true) {
  const query = vi.fn();
  const active = vi.fn(async () => ({ principalId: randomUUID(), accountId: randomUUID() }));
  const controller = new RoboticsEvidenceController(
    { query } as unknown as pg.Pool,
    { resolve: active } as unknown as ActiveContextUseCase,
    { resolve: async () => ({ principalId: principal }) } as unknown as SeatContextUseCase,
    {
      capabilities: async () => (educator ? [{ capability: 'educator', state: 'verified' }] : []),
    } as unknown as AccountDirectoryPort,
    registry,
  );
  return { query, controller, active };
}
it('computes a view-only artifact from the server-side robot, using the seat instead of the linked account', async () => {
  const { query, controller, active } = setup();
  const doc = createInitialRoboticsProject();
  const hash = Buffer.alloc(32);
  query
    .mockResolvedValueOnce({ rows: [{ document_json: doc, source_hash: hash }] })
    .mockResolvedValueOnce({ rows: [{ snapshot_id: snapshot, title: 'Робот', revision: 3 }] });
  const result = await controller.attach(request, run, attempt, {
    projectId: project,
    revision: 3,
  });
  expect(active).not.toHaveBeenCalled();
  expect(query).toHaveBeenNthCalledWith(1, expect.stringContaining('learning_robotics_source'), [
    principal,
    run,
    attempt,
    project,
    3,
  ]);
  expect(result).toEqual({ snapshotId: snapshot, title: 'Робот', revision: 3 });
  const saved = JSON.parse(query.mock.calls[1]![1][6]);
  expect(saved).toMatchObject({
    schemaVersion: 7,
    viewerFamily: 'robotics',
    provenance: { publicationId: project, revisionNumber: 3 },
    capabilities: { readOnly: true, download: false },
    world: { bindings: doc.world.bindings },
    circuit: { simulation: { running: false } },
  });
  query.mockResolvedValueOnce({
    rows: [{ review_artifact: saved, revision: 3, title: 'Робот', created_at: new Date() }],
  });
  const review = await controller.review(request, randomUUID(), attempt, snapshot);
  expect(review.artifact).toEqual(saved);
});
it('rejects client-supplied evidence, an unsupported source and an absent teaching capability', async () => {
  const { controller, query } = setup(false);
  await expect(
    controller.attach(request, run, attempt, { projectId: project, revision: 3, artifact: {} }),
  ).rejects.toMatchObject({ status: 400 });
  await expect(controller.review(request, randomUUID(), attempt, snapshot)).rejects.toMatchObject({
    status: 403,
  });
  expect(query).not.toHaveBeenCalled();
  query.mockResolvedValueOnce({ rows: [{ document_json: {}, source_hash: Buffer.alloc(32) }] });
  await expect(
    controller.attach(request, run, attempt, { projectId: project, revision: 3 }),
  ).rejects.toMatchObject({ status: 409 });
  expect(query).toHaveBeenCalledTimes(1);
});

it('returns a recoverable 409 on a rejected submission without swallowing unrelated database errors', async () => {
  const query = vi
    .fn()
    .mockRejectedValueOnce({ code: 'P7R01' })
    .mockRejectedValueOnce({ code: 'other' });
  const controller = new LearningEssayAttemptsController(
    { query } as unknown as pg.Pool,
    {} as ActiveContextUseCase,
    { resolve: async () => ({ principalId: principal }) } as unknown as SeatContextUseCase,
  );
  const body = { attemptId: attempt, expectedRevision: 2, requestId: randomUUID() };
  await expect(controller.submit(request, run, body)).rejects.toMatchObject({
    status: 409,
    response: {
      error: {
        code: 'robotics_snapshot_invalid',
        message: expect.stringContaining('Черновик сохранён'),
      },
    },
  });
  await expect(controller.submit(request, run, body)).rejects.toMatchObject({ code: 'other' });
});
it('explains the snapshot limit without removing another tab’s selection', async () => {
  const { controller, query } = setup();
  query
    .mockResolvedValueOnce({
      rows: [{ document_json: createInitialRoboticsProject(), source_hash: Buffer.alloc(32) }],
    })
    .mockRejectedValueOnce({ code: 'P7R02' });
  await expect(
    controller.attach(request, run, attempt, { projectId: project, revision: 1 }),
  ).rejects.toMatchObject({
    status: 409,
    response: { error: { message: expect.stringContaining('четыре снимка') } },
  });
});
