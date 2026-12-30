import { randomUUID } from 'node:crypto';
import { PNG } from 'pngjs';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashSessionToken } from '../../contexts/identity/dist/index.js';
import { PgProjectRepository } from '../../contexts/projects/infrastructure/pg-project.repository';
import { testAdminPool, testAppPool, seedTeacher } from './helpers';
import { studentProjectPolicyFixture } from './student-project-policy-fixture';
import { buildTestApp, inject, type NestApp } from './app';
let admin: pg.Pool;
let runtime: pg.Pool;
let app: NestApp;
let repo: PgProjectRepository;
const projects: string[] = [];
beforeAll(async () => {
  admin = testAdminPool();
  runtime = testAppPool();
  repo = new PgProjectRepository(runtime);
  app = await buildTestApp(runtime);
}, 90_000);
afterAll(async () => {
  try {
    if (projects.length)
      await admin.query(
        "UPDATE project_publication_state SET state='revoked',revoked_at=now() WHERE project_id=ANY($1::uuid[])",
        [projects],
      );
  } finally {
    await app?.close();
    await admin?.end();
    // The application owns and closes its runtime pool on shutdown.
    if (!app) await runtime?.end();
  }
});
async function identity(platform = false) {
  const teacher = await seedTeacher(admin, `comments-${randomUUID().slice(0, 8)}`);
  const row = (
    await admin.query(
      'SELECT principal_id,account_id FROM legacy_user_account_links WHERE tenant_id=$1 AND user_id=$2',
      [teacher.tenantId, teacher.teacherId],
    )
  ).rows[0]!;
  const principal = row.principal_id as string;
  const account = row.account_id as string;
  await admin.query("UPDATE accounts SET email_verification_state='verified' WHERE id=$1", [
    account,
  ]);
  if (platform)
    await admin.query(
      "INSERT INTO capability_grants(account_id,capability,state,policy_version,granted_by) VALUES($1,'platform_admin','verified','comments-test','admin')",
      [account],
    );
  const workspace = (
    await admin.query(
      'SELECT workspace_id FROM workspace_memberships WHERE account_id=$1 LIMIT 1',
      [account],
    )
  ).rows[0]!.workspace_id;
  const token = randomUUID();
  const hash = hashSessionToken(token);
  await admin.query(
    "INSERT INTO sessions_v2(principal_id,active_workspace_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
    [principal, workspace, hash],
  );
  return { teacher, principal, account, hash, token, cookies: { asa_session: token } };
}
async function source(moduleKey = 'electronics') {
  const owner = await identity();
  const actor = { userId: owner.teacher.teacherId, principalId: owner.principal };
  const created = await repo.createWithDraft({
    tenantId: owner.teacher.tenantId,
    scope: 'personal',
    classroomId: null,
    actor,
    moduleKey,
    title: 'Comments immutable source',
    idempotencyKey: randomUUID(),
    requestFingerprint: randomUUID().replaceAll('-', '').repeat(2),
    initialDocument: { schemaVersion: 1, components: [], connections: [] },
    initialPreview: null,
  });
  if (created.kind !== 'created') throw new Error('fixture source not created');
  const projectId = created.project.id;
  projects.push(projectId);
  const png = new PNG({ width: 32, height: 32 });
  png.data.fill(255);
  await repo.saveSnapshot({
    tenantId: owner.teacher.tenantId,
    actor,
    projectId,
    sourceRevision: 1,
    image: { bytes: PNG.sync.write(png), contentType: 'image/png', width: 32, height: 32 },
  });
  const publish = async (title = 'Published comments source') =>
    (
      await runtime.query('SELECT project_publication_publish($1,$2,$3::jsonb) result', [
        owner.principal,
        projectId,
        JSON.stringify({ title, license: 'reserved' }),
      ])
    ).rows[0]!.result;
  const result = await publish();
  return {
    owner,
    projectId,
    publish,
    publicationId: result.publication.publicationId as string,
    revisionId: result.publication.revisionId as string,
  };
}
type Source = Awaited<ReturnType<typeof source>>;
type Actor = Awaited<ReturnType<typeof identity>>;
const endpoint = (s: Source) => `/api/public-projects/${s.publicationId}/comments`;
const create = (s: Source, a: Actor, body = 'Комментарий', extra: Record<string, unknown> = {}) =>
  inject(app, {
    method: 'POST',
    url: endpoint(s) + '/commands',
    cookies: a.cookies,
    payload: {
      action: 'create',
      body,
      revisionId: s.revisionId,
      mutationId: randomUUID(),
      ...extra,
    },
  });
const command = (s: Source, a: Actor, action: string, input: Record<string, unknown>) =>
  inject(app, {
    method: 'POST',
    url: endpoint(s) + '/commands',
    cookies: a.cookies,
    payload: { action, ...input },
  });
const read = (s: Source, a?: Actor, query = '') =>
  inject(app, { method: 'GET', url: endpoint(s) + query, ...(a ? { cookies: a.cookies } : {}) });
const moderate = (s: Source, a: Actor, action: string, input: Record<string, unknown>) =>
  inject(app, {
    method: 'POST',
    url: `/api/admin/v1/publications/${s.publicationId}/comments/commands`,
    cookies: a.cookies,
    payload: { action, reason: 'Проверено модератором', ...input },
  });

describe('real publication discussion identity, policy and moderation boundary', () => {
  it('stores real comments, safely returns text, replays lost responses and never exposes private identity', async () => {
    const s = await source(),
      a = await identity();
    const guest = await read(s);
    expect(guest.statusCode).toBe(200);
    expect(guest.json().state).toMatchObject({
      authenticated: false,
      canComment: false,
      canManage: false,
    });
    expect(
      (
        await inject(app, {
          method: 'POST',
          url: endpoint(s) + '/commands',
          payload: {
            action: 'create',
            body: 'anonymous',
            revisionId: s.revisionId,
            mutationId: randomUUID(),
          },
        })
      ).statusCode,
    ).toBe(401);
    const key = randomUUID(),
      body = '<img src=x onerror=alert(1)> Текст';
    const first = await create(s, a, body, { mutationId: key });
    expect(first.statusCode).toBe(200);
    expect(first.json().comment.body).toBe(body);
    const again = await create(s, a, body, { mutationId: key });
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(first.json().id);
    expect(again.json().replayed).toBe(true);
    expect((await create(s, a, 'Другой текст', { mutationId: key })).statusCode).toBe(409);
    const listed = (await read(s)).json();
    expect(listed.items).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(a.principal);
    const fresh = (await create(s, a, 'Новый комментарий без фото')).json();
    expect(fresh.comment.avatarUrl).toBeNull();
    expect(JSON.stringify(listed)).not.toContain(a.account);
    expect(listed.items[0].body).toBe(body);
  });
  it('paginates with stable cursors and bounds replies to one level in the same publication', async () => {
    const s = await source(),
      a = s.owner;
    const ids = [];
    for (const body of ['Первый', 'Второй', 'Третий'])
      ids.push((await create(s, a, body)).json().id);
    const first = (await read(s, a, '?limit=1')).json();
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toBeTruthy();
    const second = (await read(s, a, `?limit=1&before=${first.nextCursor}`)).json();
    expect(second.items[0].id).not.toBe(first.items[0].id);
    const third = (await read(s, a, `?limit=1&before=${second.nextCursor}`)).json();
    expect(third.nextCursor).toBeNull();
    expect(new Set([first.items[0].id, second.items[0].id, third.items[0].id]).size).toBe(3);
    const reply = await create(s, a, 'Ответ', { parentId: ids[0] });
    expect(reply.statusCode).toBe(200);
    expect((await create(s, a, 'Слишком глубоко', { parentId: reply.json().id })).statusCode).toBe(
      400,
    );
    const other = await source();
    expect((await create(other, other.owner, 'Чужая ветка', { parentId: ids[0] })).statusCode).toBe(
      400,
    );
    const replies = (await read(s, a, `?parentId=${ids[0]}`)).json();
    expect(replies.items.map((x: { body: string }) => x.body)).toEqual(['Ответ']);
    expect((await read(other, other.owner, `?before=${ids[0]}`)).statusCode).toBe(400);
    expect((await read(s, a, '?limit=31')).statusCode).toBe(400);
  });
  it('rechecks the actual learner score at the comment command even after a successful read', async () => {
    const s = await source(),
      f = await studentProjectPolicyFixture(admin, runtime);
    const cookies = { asa_student_session: f.token };
    const comment = () =>
      inject(app, {
        method: 'POST',
        url: endpoint(s) + '/commands',
        cookies,
        payload: {
          action: 'create',
          body: 'Работа ученика',
          mutationId: randomUUID(),
          revisionId: s.revisionId,
        },
      });
    const policy = {
      publish: false,
      download: false,
      comments: true,
      commentsMinRating: 20,
      expectedVersion: 0,
    };
    await f.write(policy);
    expect((await comment()).statusCode).toBe(403);
    const rating = async (expectedRevision: number, periodDays: number) =>
      runtime.query("SELECT classroom_participant_write($1,$2,'settings',$3::jsonb) AS result", [
        f.actor,
        f.classroomId,
        JSON.stringify({
          requestId: randomUUID(),
          expectedRevision,
          periodDays,
          factors: { projects: true, days: false, time: false, logins: false, grades: false },
        }),
      ]);
    // One project has exactly 20 points over 7 days and 4 points over 30 days.
    expect((await rating(0, 7)).rows[0].result.revision).toBe(1);
    expect((await comment()).statusCode).toBe(200);
    expect((await rating(1, 30)).rows[0].result.revision).toBe(2);
    expect((await comment()).statusCode).toBe(403);
  });
  it('inherits independent classroom comment permission and enforces individual deny/allow without publication permission', async () => {
    const s = await source(),
      f = await studentProjectPolicyFixture(admin, runtime);
    const cookies = { asa_student_session: f.token };
    const seatCreate = () =>
      inject(app, {
        method: 'POST',
        url: endpoint(s) + '/commands',
        cookies,
        payload: {
          action: 'create',
          body: 'От ученика',
          mutationId: randomUUID(),
          revisionId: s.revisionId,
        },
      });
    expect((await f.read()).comments).toBe(false);
    expect((await seatCreate()).statusCode).toBe(403);
    const setClass = async (comments: boolean) =>
      f.write({
        publish: false,
        download: false,
        comments,
        expectedVersion: (await f.read()).version,
      });
    const setSeat = async (commentsOverride: string) =>
      f.write(
        {
          publishOverride: 'inherit',
          downloadOverride: 'inherit',
          commentsOverride,
          expectedVersion: (await f.read()).version,
        },
        f.seatId,
      );
    expect((await setClass(true)).comments).toBe(true);
    expect((await seatCreate()).statusCode).toBe(200);
    expect((await f.read()).publish).toBe(false);
    await setSeat('deny');
    expect((await seatCreate()).statusCode).toBe(403);
    await setClass(false);
    await setSeat('allow');
    expect((await seatCreate()).statusCode).toBe(200);
    await setSeat('inherit');
    expect((await seatCreate()).statusCode).toBe(403);
    const old = await f.read();
    expect(
      (await f.write({ publish: true, download: true, expectedVersion: old.version })).comments,
    ).toBe(false);
    expect(
      (
        await f.write({
          publish: true,
          download: true,
          comments: true,
          expectedVersion: old.version,
        })
      ).error,
    ).toBe('version_conflict');
    const unrelated = await identity();
    const denied = await runtime.query(
      'SELECT classroom_project_policy_write($1,$2,$3,$4,$5::jsonb,$6) result',
      [
        unrelated.principal,
        f.teacher.tenantId,
        f.classroomId,
        null,
        JSON.stringify({
          publish: false,
          download: false,
          comments: true,
          expectedVersion: (await f.read()).version,
        }),
        randomUUID(),
      ],
    );
    expect(denied.rows[0].result.error).toBe('forbidden');
    await setClass(true);
    expect(
      (
        await f.write({
          publish: false,
          download: false,
          expectedVersion: (await f.read()).version,
        })
      ).comments,
    ).toBe(true);
    await setSeat('deny');
    expect(
      (
        await f.write(
          {
            publishOverride: 'inherit',
            downloadOverride: 'inherit',
            expectedVersion: (await f.read()).version,
          },
          f.seatId,
        )
      ).commentsOverride,
    ).toBe('deny');
    await admin.query(
      'UPDATE classroom_student_sessions SET revoked_at=now() WHERE token_hash=$1',
      [f.hash],
    );
    const mixed = await inject(app, {
      method: 'POST',
      url: endpoint(s) + '/commands',
      cookies: { ...s.owner.cookies, ...cookies },
      payload: {
        action: 'create',
        body: 'No fallback',
        mutationId: randomUUID(),
        revisionId: s.revisionId,
      },
    });
    // The global mutation guard rejects mixed Account/Seat cookies before
    // the controller can resolve either identity. There is no fallback.
    expect(mixed.statusCode).toBe(409);
    expect(mixed.json().error.code).toBe('session_conflict');
  });
  it('allows owner close without losing records and preserves own-delete after close', async () => {
    const s = await source(),
      a = await identity();
    const c = (await create(s, a)).json();
    expect(
      (await command(s, a, 'settings', { enabled: false, expectedVersion: 0 })).statusCode,
    ).toBe(403);
    expect(
      (await command(s, s.owner, 'settings', { enabled: false, expectedVersion: 0 })).statusCode,
    ).toBe(200);
    expect((await create(s, a)).statusCode).toBe(403);
    expect((await read(s)).json().items[0].body).toBe('Комментарий');
    expect(
      (await command(s, s.owner, 'settings', { enabled: true, expectedVersion: 0 })).statusCode,
    ).toBe(409);
    expect(
      (await command(s, a, 'delete', { commentId: c.id, expectedVersion: 0 })).statusCode,
    ).toBe(200);
    const deleted = (await read(s)).json().items[0];
    expect(deleted.status).toBe('deleted');
    expect(deleted.body).toBeNull();
    expect(deleted.author).toBeNull();
    expect(
      (await command(s, s.owner, 'settings', { enabled: true, expectedVersion: 1 })).statusCode,
    ).toBe(200);
  });
  it('routes reports to guarded admin moderation and keeps owner/admin hiding independent with an audit reason', async () => {
    const s = await source(),
      a = await identity(),
      mod = await identity(true);
    const c = (await create(s, a, 'Проверяемый комментарий')).json();
    expect(
      (
        await inject(app, {
          method: 'GET',
          url: `/api/admin/v1/publications/${s.publicationId}/comments`,
          cookies: a.cookies,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await command(s, a, 'report', { commentId: c.id, reason: 'Оскорбление' })).statusCode,
    ).toBe(200);
    expect(
      (await command(s, a, 'report', { commentId: c.id, reason: 'Повтор жалобы' })).statusCode,
    ).toBe(200);
    const queue = await inject(app, {
      method: 'GET',
      url: `/api/admin/v1/publications/${s.publicationId}/comments`,
      cookies: mod.cookies,
    });
    expect(queue.statusCode).toBe(200);
    expect(queue.json().items[0].reports).toHaveLength(1);
    expect(
      (await moderate(s, mod, 'hide', { commentId: c.id, expectedVersion: 0 })).statusCode,
    ).toBe(200);
    const hidden = (await read(s)).json().items[0];
    expect(hidden.status).toBe('moderator_hidden');
    expect(hidden.body).toBeNull();
    expect(
      (await command(s, s.owner, 'restore', { commentId: c.id, expectedVersion: 1 })).statusCode,
    ).toBe(200);
    expect((await read(s)).json().items[0].status).toBe('moderator_hidden');
    expect(
      (await moderate(s, mod, 'restore', { commentId: c.id, expectedVersion: 2 })).statusCode,
    ).toBe(200);
    expect(
      (await command(s, s.owner, 'hide', { commentId: c.id, expectedVersion: 3 })).statusCode,
    ).toBe(200);
    expect(
      (await moderate(s, mod, 'restore', { commentId: c.id, expectedVersion: 4 })).statusCode,
    ).toBe(200);
    expect((await read(s)).json().items[0].status).toBe('owner_hidden');
    expect(
      (await moderate(s, mod, 'settings', { enabled: false, expectedVersion: 0 })).statusCode,
    ).toBe(200);
    expect(
      (await command(s, s.owner, 'settings', { enabled: true, expectedVersion: 1 })).statusCode,
    ).toBe(200);
    expect((await create(s, a)).statusCode).toBe(403);
    const audit = await admin.query(
      "SELECT reason_text FROM administrative_audit_events WHERE actor_principal_id=$1 AND action='publication.comment.hide'",
      [mod.principal],
    );
    expect(audit.rows.some((r) => r.reason_text === 'Проверено модератором')).toBe(true);
    await admin.query(
      "UPDATE capability_grants SET state='revoked' WHERE account_id=$1 AND capability='platform_admin'",
      [mod.account],
    );
    expect(
      (await moderate(s, mod, 'settings', { enabled: true, expectedVersion: 1 })).statusCode,
    ).toBe(403);
  });
  it('enforces Unicode body, reply and per-actor rate limits while allowing an idempotent retry', async () => {
    const s = await source(),
      a = s.owner;
    expect((await create(s, a, '🚀'.repeat(2001))).statusCode).toBe(400);
    expect((await create(s, a, '  ')).statusCode).toBe(400);
    const key = randomUUID();
    expect((await create(s, a, '🚀'.repeat(2000), { mutationId: key })).statusCode).toBe(200);
    for (let i = 0; i < 9; i++) expect((await create(s, a, `Запись ${i}`)).statusCode).toBe(200);
    expect((await create(s, a, 'Ограничение')).statusCode).toBe(429);
    expect((await create(s, a, '🚀'.repeat(2000), { mutationId: key })).statusCode).toBe(200);
    await admin.query(
      "UPDATE publication_comments SET created_at=clock_timestamp()-interval '2 minutes' WHERE author_principal_id=$1",
      [a.principal],
    );
    await admin.query(
      "INSERT INTO publication_comments(publication_id,revision_id,author_principal_id,body,mutation_id,created_at) SELECT $1,$2,$3,'Часовой лимит',gen_random_uuid(),clock_timestamp()-interval '2 minutes' FROM generate_series(1,90)",
      [s.publicationId, s.revisionId, a.principal],
    );
    expect((await create(s, a, 'Часовой предел')).statusCode).toBe(429);
  });
  it('rejects stale sessions, revoked publications, direct table reads and forged identity', async () => {
    const s = await source(),
      a = await identity();
    await expect(runtime.query('SELECT * FROM publication_comments')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(runtime.query('SELECT * FROM publication_comment_reports')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      runtime.query('SELECT publication_comment_allowed($1)', [a.principal]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query("SELECT publication_comment_write($1,'fake',$2,'create',$3::jsonb,$4)", [
        a.principal,
        s.publicationId,
        JSON.stringify({ body: 'fake', revisionId: s.revisionId, mutationId: randomUUID() }),
        randomUUID(),
      ]),
    ).rejects.toMatchObject({ code: 'P5R01' });
    await admin.query('UPDATE sessions_v2 SET revoked_at=now() WHERE token_hash=$1', [a.hash]);
    expect((await create(s, a)).statusCode).toBe(401);
    await admin.query(
      "UPDATE project_publication_state SET state='revoked',revoked_at=now() WHERE id=$1",
      [s.publicationId],
    );
    expect((await read(s)).statusCode).toBe(404);
    expect((await create(s, s.owner)).statusCode).toBe(404);
  });
  it('serializes simultaneous same-key submissions without duplicate comments', async () => {
    const s = await source(),
      key = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => create(s, s.owner, 'Один комментарий', { mutationId: key })),
    );
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(responses.map((r) => r.json().id)).size).toBe(1);
    expect((await read(s)).json().items).toHaveLength(1);
  });
  it('persists idempotent comment likes independently of classroom write permission, with live identity and removal after hide', async () => {
    const s = await source(),
      reader = await identity();
    const c = (await create(s, s.owner, 'Полезный комментарий')).json();
    const like = (actor: typeof reader, on = true) =>
      command(s, actor, 'like', { commentId: c.id, on });
    expect((await like(s.owner)).statusCode).toBe(403);
    const parallel = await Promise.all(Array.from({ length: 5 }, () => like(reader)));
    expect(parallel.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect((await read(s, reader)).json().items[0]).toMatchObject({
      likeCount: 1,
      liked: true,
      canLike: true,
    });
    const f = await studentProjectPolicyFixture(admin, runtime);
    expect((await f.read()).comments).toBe(false);
    const seatLike = await inject(app, {
      method: 'POST',
      url: endpoint(s) + '/commands',
      cookies: { asa_student_session: f.token },
      payload: { action: 'like', commentId: c.id, on: true },
    });
    expect(seatLike.statusCode, seatLike.body).toBe(200);
    expect((await read(s)).json().items[0].likeCount).toBe(2);
    expect(
      (
        await inject(app, {
          method: 'POST',
          url: endpoint(s) + '/commands',
          payload: { action: 'like', commentId: c.id, on: true },
        })
      ).statusCode,
    ).toBe(401);
    await command(s, s.owner, 'hide', { commentId: c.id, expectedVersion: 0 });
    expect((await like(reader)).statusCode).toBe(404);
    expect((await like(reader, false)).statusCode).toBe(200);
    expect((await read(s, reader)).json().items[0]).toMatchObject({
      body: null,
      likeCount: 0,
      liked: false,
    });
    await expect(runtime.query('SELECT * FROM publication_comment_likes')).rejects.toMatchObject({
      code: '42501',
    });
    await admin.query('UPDATE sessions_v2 SET revoked_at=now() WHERE token_hash=$1', [reader.hash]);
    expect((await like(reader, false)).statusCode).toBe(401);
  });
  it('pins one visible root for an owner or live platform admin and keeps hidden pins out of public projection', async () => {
    const s = await source(),
      other = await identity(),
      mod = await identity(true);
    const a = (await create(s, s.owner, 'Первый')).json(),
      b = (await create(s, s.owner, 'Второй')).json();
    const pin = (actor: typeof other, id: string, on: boolean, version: number) =>
      command(s, actor, 'pin', { commentId: id, on, expectedVersion: version });
    // The menu is driven by the read model, not just the command permission.
    expect((await read(s, s.owner)).json().state.canPin).toBe(true);
    expect((await read(s, mod)).json().state.canPin).toBe(true);
    expect((await read(s, other)).json().state.canPin).toBe(false);
    expect((await read(s)).json().state.canPin).toBe(false);
    expect((await pin(other, a.id, true, 0)).statusCode).toBe(403);
    expect((await pin(s.owner, a.id, true, 0)).statusCode).toBe(200);
    const pinned = (await read(s, s.owner)).json();
    expect(pinned.pinnedComment).toMatchObject({ id: a.id, pinned: true });
    expect(pinned.items.map((i: { id: string }) => i.id)).toEqual([b.id, a.id]);
    const legacy = (
      await runtime.query('SELECT publication_comments_read($1,$2,$3,NULL,NULL,20) result', [
        s.owner.principal,
        s.owner.hash,
        s.publicationId,
      ])
    ).rows[0].result;
    expect(legacy.items.map((i: { id: string }) => i.id)).toContain(a.id);
    expect((await pin(mod, b.id, true, 1)).statusCode).toBe(200);
    expect((await pin(s.owner, a.id, false, 1)).statusCode).toBe(409);
    expect((await read(s)).json().pinnedComment.id).toBe(b.id);
    const reply = (await create(s, s.owner, 'Ответ', { parentId: a.id })).json();
    expect((await pin(s.owner, reply.id, true, 2)).statusCode).toBe(404);
    await command(s, s.owner, 'hide', { commentId: b.id, expectedVersion: 0 });
    expect((await read(s)).json().pinnedComment).toBeNull();
    expect(
      (
        await admin.query(
          "SELECT count(*)::int n FROM administrative_audit_events WHERE actor_principal_id=$1 AND action='publication.comment.pin'",
          [mod.principal],
        )
      ).rows[0].n,
    ).toBe(1);
    await admin.query(
      "UPDATE capability_grants SET state='revoked' WHERE account_id=$1 AND capability='platform_admin'",
      [mod.account],
    );
    expect((await pin(mod, a.id, true, 2)).statusCode).toBe(403);
  });
  it('sorts and keyset-pages new, old and popular comments on the server', async () => {
    const s = await source(),
      r1 = await identity(),
      r2 = await identity();
    const a = (await create(s, s.owner, 'Старый популярный')).json(),
      b = (await create(s, s.owner, 'Средний')).json(),
      c = (await create(s, s.owner, 'Новый')).json();
    for (const actor of [r1, r2])
      expect((await command(s, actor, 'like', { commentId: a.id, on: true })).statusCode).toBe(200);
    await command(s, r1, 'like', { commentId: b.id, on: true });
    expect(
      (await read(s, r1, '?sort=newest')).json().items.map((i: { id: string }) => i.id),
    ).toEqual([c.id, b.id, a.id]);
    for (const sort of ['oldest', 'popular']) {
      const ids: string[] = [];
      let cursor = '';
      for (let n = 0; n < 3; n++) {
        const p = (
          await read(s, r1, `?sort=${sort}&limit=1${cursor ? '&before=' + cursor : ''}`)
        ).json();
        ids.push(p.items[0].id);
        cursor = p.nextCursor;
      }
      expect(ids).toEqual([a.id, b.id, c.id]);
      expect(cursor).toBeNull();
    }
    expect((await read(s, r1, '?sort=unknown')).statusCode).toBe(400);
  });
  it('serves selected Account and Seat avatars through public comment IDs without leaking identity or embedding pixels in lists', async () => {
    const s = await source(),
      a = await identity();
    const c = (await create(s, a, 'С аватаром')).json();
    expect((await read(s)).json().items[0].avatarUrl).toBeNull();
    expect(
      (await inject(app, { method: 'GET', url: endpoint(s) + '/' + c.id + '/avatar' })).statusCode,
    ).toBe(404);
    const png = new PNG({ width: 32, height: 32 });
    png.data.fill(255);
    const bytes = PNG.sync.write(png);
    const data = 'data:image/png;base64,' + bytes.toString('base64');
    await admin.query('UPDATE profiles SET avatar_data_url=$2 WHERE account_id=$1', [
      a.account,
      data,
    ]);
    const listed = (await read(s)).json();
    expect(listed.items[0].avatarUrl).toBe(endpoint(s) + '/' + c.id + '/avatar');
    expect(JSON.stringify(listed)).not.toContain('base64');
    expect(JSON.stringify(listed)).not.toContain(a.account);
    expect(JSON.stringify(listed)).not.toContain(a.principal);
    const avatar = await inject(app, { method: 'GET', url: listed.items[0].avatarUrl });
    expect(avatar.statusCode, avatar.body).toBe(200);
    expect(avatar.headers['content-type']).toContain('image/png');
    expect(avatar.headers['cache-control']).toBe('private, no-store');
    expect(avatar.rawPayload.equals(bytes)).toBe(true);
    const other = await source();
    expect(
      (await inject(app, { method: 'GET', url: endpoint(other) + '/' + c.id + '/avatar' }))
        .statusCode,
    ).toBe(404);
    const reply = (await create(s, a, 'Ответ с аватаром', { parentId: c.id })).json();
    expect(
      (await inject(app, { method: 'GET', url: endpoint(s) + '/' + reply.id + '/avatar' }))
        .statusCode,
    ).toBe(200);
    await command(s, s.owner, 'hide', { commentId: c.id, expectedVersion: 0 });
    expect((await read(s)).json().items[0].avatarUrl).toBeNull();
    expect((await inject(app, { method: 'GET', url: listed.items[0].avatarUrl })).statusCode).toBe(
      404,
    );
    expect(
      (await inject(app, { method: 'GET', url: endpoint(s) + '/' + reply.id + '/avatar' }))
        .statusCode,
    ).toBe(404);
    const f = await studentProjectPolicyFixture(admin, runtime);
    await f.write({ publish: false, download: false, comments: true, expectedVersion: 0 });
    await admin.query("UPDATE classroom_student_seats SET avatar_key='asa-avatar-03' WHERE id=$1", [
      f.seatId,
    ]);
    const seat = await inject(app, {
      method: 'POST',
      url: endpoint(s) + '/commands',
      cookies: { asa_student_session: f.token },
      payload: {
        action: 'create',
        body: 'От ученика',
        mutationId: randomUUID(),
        revisionId: s.revisionId,
      },
    });
    expect(seat.statusCode, seat.body).toBe(200);
    const seatAvatar = await inject(app, {
      method: 'GET',
      url: endpoint(s) + '/' + seat.json().id + '/avatar',
    });
    expect(seatAvatar.statusCode).toBe(302);
    expect(seatAvatar.headers.location).toBe('/assets/avatars/default/avatar-03.webp');
    const custom = (
      await admin.query(
        'INSERT INTO classroom_custom_avatars(classroom_id,title,data_url,created_by) VALUES($1,$2,$3,$4) RETURNING id',
        [f.classroomId, 'Личный аватар', data, f.actor],
      )
    ).rows[0].id;
    await admin.query(
      'INSERT INTO classroom_custom_avatar_choices(seat_id,avatar_id) VALUES($1,$2)',
      [f.seatId, custom],
    );
    const selected = await inject(app, {
      method: 'GET',
      url: endpoint(s) + '/' + seat.json().id + '/avatar',
    });
    expect(selected.statusCode).toBe(200);
    expect(selected.rawPayload.equals(bytes)).toBe(true);
    await admin.query("UPDATE classroom_student_seats SET status='removed' WHERE id=$1", [
      f.seatId,
    ]);
    expect(
      (await inject(app, { method: 'GET', url: endpoint(s) + '/' + seat.json().id + '/avatar' }))
        .statusCode,
    ).toBe(404);
  });
});

describe('publication author identity and projects-only catalog', () => {
  it('orders the full catalog before pagination and rejects unknown sorting', async () => {
    const a = await source(),
      b = await source(),
      c = await source();
    const title = 'Catalog sorting ' + randomUUID();
    await a.publish(title);
    const bRevision = (await b.publish(title)).publication.revisionId;
    await c.publish(title);
    await runtime.query('SELECT publication_like_write($1,$2,$3,true,$4)', [
      c.owner.principal,
      b.publicationId,
      bRevision,
      c.owner.hash,
    ]);
    const url = '/api/public-projects?catalog=projects&q=' + encodeURIComponent(title);
    const order = async (sort: string, offset = 0) => {
      const res = await inject(app, {
        method: 'GET',
        url: url + '&sort=' + sort + '&limit=1&offset=' + offset,
      });
      expect(res.statusCode, res.body).toBe(200);
      return res.json().items[0].publicationId;
    };
    expect(await order('newest')).toBe(c.publicationId);
    expect(await order('oldest')).toBe(a.publicationId);
    expect(await order('likes')).toBe(b.publicationId);
    expect(await order('likes', 1)).toBe(c.publicationId);
    expect(await order('copies')).toBe(c.publicationId);
    expect((await inject(app, { method: 'GET', url: url + '&sort=unknown' })).statusCode).toBe(400);
    expect(
      (await inject(app, { method: 'GET', url: '/api/public-projects?sort=likes' })).statusCode,
    ).toBe(400);
  });
  it('uses the published author profile and guards the avatar when publication is removed', async () => {
    const s = await source();
    const png = new PNG({ width: 16, height: 16 });
    png.data.fill(255);
    const bytes = PNG.sync.write(png);
    await admin.query(
      'UPDATE profiles SET display_name=$2,avatar_data_url=$3 WHERE account_id=$1',
      [s.owner.account, 'Анна — автор схемы', 'data:image/png;base64,' + bytes.toString('base64')],
    );
    const detail = await inject(app, {
      method: 'GET',
      url: '/api/public-projects/' + s.publicationId,
    });
    expect(detail.statusCode, detail.body).toBe(200);
    const publication = detail.json().publication;
    expect(publication.authorLabel).toBe('Анна — автор схемы');
    expect(publication.authorAvatarUrl).toBe(
      '/api/public-projects/' + s.publicationId + '/author-avatar',
    );
    const avatar = await inject(app, { method: 'GET', url: publication.authorAvatarUrl });
    expect(avatar.statusCode, avatar.body).toBe(200);
    expect(avatar.rawPayload.equals(bytes)).toBe(true);
    expect(avatar.headers['cache-control']).toBe('private, no-store');
    const other = await source();
    expect(
      (
        await inject(app, { method: 'GET', url: '/api/public-projects/' + other.publicationId })
      ).json().publication.authorAvatarUrl,
    ).toBeNull();
    await admin.query(
      "UPDATE project_publication_state SET state='revoked',revoked_at=now() WHERE id=$1",
      [s.publicationId],
    );
    expect(
      (await inject(app, { method: 'GET', url: publication.authorAvatarUrl })).statusCode,
    ).toBe(404);
  });
  it('filters games before pagination without changing general reads or game publication links', async () => {
    const circuit = await source();
    const chess = await source('chess');
    const checkers = await source('checkers');
    const title = 'Catalog boundary ' + randomUUID();
    await circuit.publish(title);
    await chess.publish(title);
    await checkers.publish(title);
    const url = '/api/public-projects?q=' + encodeURIComponent(title);
    const first = await inject(app, { method: 'GET', url: url + '&catalog=projects&limit=1' });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().items.map((p: { publicationId: string }) => p.publicationId)).toEqual([
      circuit.publicationId,
    ]);
    expect(first.json().nextOffset).toBeNull();
    expect(
      (await inject(app, { method: 'GET', url: url + '&limit=10' })).json().items,
    ).toHaveLength(3);
    for (const game of [chess, checkers]) {
      expect(
        (await inject(app, { method: 'GET', url: '/api/public-projects/' + game.publicationId }))
          .statusCode,
      ).toBe(200);
    }
    expect((await inject(app, { method: 'GET', url: url + '&catalog=unknown' })).statusCode).toBe(
      400,
    );
  });
});
