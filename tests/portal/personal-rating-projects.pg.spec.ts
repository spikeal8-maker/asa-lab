import { randomUUID } from 'node:crypto';
import { PNG } from 'pngjs';
import type pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { hashSessionToken } from '../../contexts/identity/dist/index.js';
import { PgProjectRepository } from '../../contexts/projects/infrastructure/pg-project.repository';
import {
  createEmptyThreeDDocument,
  createThreeDNode,
} from '../../contexts/three-d/domain/document';
import { seedTeacher, testAdminPool, testAppPool } from './helpers';

let admin: pg.Pool;
let runtime: pg.Pool;
let published: string | undefined;
beforeAll(() => {
  admin = testAdminPool();
  runtime = testAppPool();
});
afterAll(async () => {
  try {
    if (published)
      await admin.query(
        "UPDATE project_publication_state SET state='revoked',revoked_at=now() WHERE id=$1",
        [published],
      );
  } finally {
    await runtime?.end();
    await admin?.end();
  }
});

async function account() {
  const teacher = await seedTeacher(admin, 'rating');
  const actor = (
    await admin.query<{ account_id: string; principal_id: string; workspace_id: string }>(
      'SELECT * FROM auth_account_for_user($1,$2)',
      [teacher.tenantId, teacher.teacherId],
    )
  ).rows[0]!;
  await admin.query("UPDATE accounts SET email_verification_state='verified' WHERE id=$1", [
    actor.account_id,
  ]);
  const hash = hashSessionToken(randomUUID());
  await admin.query(
    "INSERT INTO sessions_v2(principal_id,active_workspace_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
    [actor.principal_id, actor.workspace_id, hash],
  );
  return { ...teacher, ...actor, hash };
}

it('scores the restricted writer, publication and reaction once across concurrent reads, then retracts a removed like', async () => {
  const author = await account();
  const reader = await account();
  const repo = new PgProjectRepository(runtime);
  const scope = {
    tenantId: author.tenantId,
    actor: { principalId: author.principal_id, userId: author.teacherId },
  };
  const rating = async () =>
    (
      await runtime.query("SELECT personal_rating_read('account',$1,$2,$3) result", [
        author.account_id,
        author.principal_id,
        author.hash,
      ])
    ).rows[0]!.result;
  await expect(
    runtime.query('SELECT * FROM personal_rating_project_sources($1)', [[author.principal_id]]),
  ).rejects.toMatchObject({ code: '42501' });
  await expect(runtime.query('SELECT * FROM personal_rating_project_cache')).rejects.toMatchObject({
    code: '42501',
  });
  await expect(
    runtime.query("SELECT personal_rating_read('account',$1,$2,$3)", [
      author.account_id,
      author.principal_id,
      reader.hash,
    ]),
  ).rejects.toMatchObject({ code: 'P6S01' });

  const create = {
    ...scope,
    title: 'Моя модель',
    idempotencyKey: randomUUID(),
    requestFingerprint: randomUUID().replaceAll('-', '').repeat(2),
  };
  const created = await repo.createWithDraft({
    ...create,
    scope: 'personal',
    classroomId: null,
    moduleKey: 'three-d',
    initialDocument: createEmptyThreeDDocument(),
    initialPreview: null,
  });
  if (created.kind !== 'created') throw new Error('Expected native project');
  const projectId = created.project.id;
  expect(await rating()).toMatchObject({ value: 0 });
  const save = async (id: string, shape: 'box' | 'sphere') => {
    const saved = await repo.saveDraft({
      ...scope,
      projectId: id,
      baseRevision: 1,
      mutationId: randomUUID(),
      preview: null,
      document: {
        ...createEmptyThreeDDocument(),
        nodes: [createThreeDNode(shape, 'practice-box')],
      },
    });
    expect(saved?.revision).toBe(2);
  };
  await save(projectId, 'box');
  const duplicate = await repo.duplicateWithDraft({
    ...scope,
    projectId,
    title: 'Копия',
    idempotencyKey: randomUUID(),
    requestFingerprint: randomUUID().replaceAll('-', '').repeat(2),
  });
  if (duplicate.kind !== 'created') throw new Error('Expected ordinary duplicate');
  await save(duplicate.project.id, 'sphere');
  expect(await rating()).toMatchObject({ value: 10, points: { projects: 10 } });

  const png = new PNG({ width: 32, height: 32 });
  png.data.fill(255);
  expect(
    await repo.saveSnapshot({
      ...scope,
      projectId,
      sourceRevision: 2,
      image: { bytes: PNG.sync.write(png), contentType: 'image/png', width: 32, height: 32 },
    }),
  ).not.toBeNull();
  const publication = (
    await runtime.query('SELECT project_publication_publish($1,$2,$3::jsonb) result', [
      author.principal_id,
      projectId,
      JSON.stringify({ title: create.title, license: 'public-domain' }),
    ])
  ).rows[0]!.result.publication;
  published = publication.publicationId;
  const like = (on: boolean) =>
    runtime.query('SELECT publication_like_write($1,$2,$3,$4,$5)', [
      reader.principal_id,
      published,
      publication.revisionId,
      on,
      reader.hash,
    ]);
  await like(true);
  const [first, second] = await Promise.all([rating(), rating()]);
  expect(first).toMatchObject({
    value: 38,
    points: { projects: 10, publications: 20, reactions: 8 },
  });
  expect(second).toEqual(first);
  expect(first.history).toHaveLength(3);
  expect(JSON.stringify(first)).not.toContain(reader.principal_id);
  expect(JSON.stringify(first)).not.toContain(projectId);
  await like(false);
  const removed = await rating();
  expect(removed).toMatchObject({ value: 30, points: { reactions: 0 } });
  expect(removed.history[0]).toMatchObject({
    category: 'reactions',
    delta: -8,
    reason: 'withdrawn',
  });
  await like(true);
  const restored = await rating();
  expect(restored).toMatchObject({ value: 38, points: { reactions: 8 } });
  expect(restored.history[0]).toMatchObject({
    category: 'reactions',
    delta: 8,
    reason: 'restored',
  });
  expect(await rating()).toEqual(restored);
}, 30000);
