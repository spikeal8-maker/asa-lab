import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { buildTestApp, inject, type NestApp } from '../portal/app';
import { seedTeacher, testAdminPool, testAppPool, type SeededTeacher } from '../portal/helpers';

let admin: pg.Pool;
let runtime: pg.Pool;
let api: NestApp;
let owner: SeededTeacher;
let colleague: SeededTeacher;
let principal: string;
let account: string;
let cookie: string;
let outsider: string;
let room: string;
const activityPath = '/api/learning/activities';
const coursePath = '/api/courses';
const policies = {
  attemptPolicy: { maxAttempts: 1 },
  resultSelectionPolicy: { mode: 'latest' },
  completionPolicy: { mode: 'submission' },
  latePolicy: { mode: 'allow_mark_late' },
  assessmentPolicy: { mode: 'manual' },
  feedbackReleasePolicy: { mode: 'after_review' },
};

async function login(teacher: SeededTeacher) {
  const result = await inject(api, {
    method: 'POST',
    url: '/api/auth/login',
    payload: { workspace: teacher.workspace, email: teacher.email, password: teacher.password },
  });
  expect(result.statusCode, result.body).toBe(200);
  return 'asa_session=' + result.cookies.find((c) => c.name === 'asa_session')?.value;
}

beforeAll(async () => {
  admin = testAdminPool();
  runtime = testAppPool();
  api = await buildTestApp(runtime);
  owner = await seedTeacher(admin, 'life-owner');
  colleague = await seedTeacher(admin, 'life-peer');
  cookie = await login(owner);
  outsider = await login(colleague);
  const linked = (
    await admin.query(
      'SELECT principal_id,account_id FROM legacy_user_account_links WHERE tenant_id=$1 AND user_id=$2',
      [owner.tenantId, owner.teacherId],
    )
  ).rows[0];
  principal = linked.principal_id;
  account = linked.account_id;
  room = (
    await admin.query(
      "INSERT INTO classrooms(tenant_id,school_id,academic_period_id,title,created_by) VALUES($1,$2,$3,'7Б',$4) RETURNING id",
      [owner.tenantId, owner.schoolId, owner.periodId, owner.teacherId],
    )
  ).rows[0].id;
  await admin.query(
    "INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role) VALUES($1,$2,$3,$4,'owner')",
    [owner.tenantId, room, owner.teacherId, account],
  );
}, 90_000);

afterAll(async () => {
  if (api) await api.close();
  else await runtime?.end();
  await admin?.end();
});

async function post(url: string, payload: Record<string, unknown>, status = 201, session = cookie) {
  const result = await inject(api, { method: 'POST', url, headers: { cookie: session }, payload });
  expect(result.statusCode, result.body).toBe(status);
  return result.json();
}

async function ids(url: string, session = cookie) {
  const result = await inject(api, { method: 'GET', url, headers: { cookie: session } });
  expect(result.statusCode, result.body).toBe(200);
  return result.json().items.map((item: { id: string }) => item.id);
}

const create = (path: string, requestId = randomUUID(), status = 201) =>
  post(
    path,
    path === coursePath
      ? { title: 'Пробный курс', requestId }
      : {
          title: 'Короткий ответ',
          kind: 'essay',
          instructions: 'Почему?',
          policies,
          resultMode: 'completion',
          requestId,
        },
    status,
  );

describe('Author archive and trash through the runtime role', () => {
  it.each([activityPath, coursePath])(
    'keeps %s recoverable and fences permanent deletion',
    async (path) => {
      const requestId = randomUUID();
      const { id, draftRevision } = await create(path, requestId);
      const bins = path + '/lifecycle/list';
      const action = path + '/' + id + '/lifecycle';
      const trash = { action: 'trash', expectedRevision: draftRevision };
      const purge = { action: 'purge', expectedRevision: draftRevision, confirmPurgeId: id };
      expect(await ids(path)).toContain(id);
      await post(action, trash, 404, outsider);
      await post(action, purge, 409);
      await post(action, { ...trash, expectedRevision: draftRevision + 1 }, 409);
      await post(action, trash);
      expect(await ids(path)).not.toContain(id);
      expect(await ids(bins)).toContain(id);
      expect(await ids(bins, outsider)).not.toContain(id);
      expect((await create(path, requestId)).id).toBe(id);
      expect(await ids(path)).not.toContain(id);
      await post(action, { action: 'purge', expectedRevision: draftRevision + 1 }, 400);
      await post(
        action,
        { ...purge, expectedRevision: draftRevision + 1, confirmPurgeId: randomUUID() },
        400,
      );
      if (path === coursePath) {
        await post(
          path + '/' + id + '/archive',
          { archived: false, expectedRevision: draftRevision + 1 },
          404,
        );
        const lock = await runtime.query('SELECT course_draft_lock($1,$2,$3) AS ok', [
          principal,
          id,
          draftRevision + 1,
        ]);
        expect(lock.rows[0].ok).toBe(false);
      }
      await post(action, { action: 'restore', expectedRevision: draftRevision + 1 });
      expect(await ids(path)).toContain(id);
      expect(await ids(bins)).not.toContain(id);
      await post(action, { ...trash, expectedRevision: draftRevision + 2 });
      await post(action, { ...purge, expectedRevision: draftRevision + 1 }, 409);
      await post(action, { ...purge, expectedRevision: draftRevision + 3 });
      expect((await create(path, requestId, 409)).error.code).toBe('retired_request');
      expect(await ids(path)).not.toContain(id);
      expect(await ids(bins)).not.toContain(id);
      expect(
        (
          await admin.query(
            "SELECT action FROM audit_events WHERE entity_id=$1 AND action LIKE '%.purged'",
            [id],
          )
        ).rowCount,
      ).toBe(1);
    },
  );

  it('keeps shared courses out of trash and rechecks dependencies on purge', async () => {
    const { id, draftRevision } = await create(coursePath);
    const action = coursePath + '/' + id + '/lifecycle';
    const trash = { action: 'trash', expectedRevision: draftRevision };
    await runtime.query("SELECT content_share_add($1,'course',$2,$3)", [
      principal,
      id,
      colleague.email,
    ]);
    expect((await post(action, trash, 409)).error.code).toBe('in_use');
    await admin.query("DELETE FROM content_shares WHERE subject_kind='course' AND subject_id=$1", [
      id,
    ]);
    await post(action, trash);
    const granted = await runtime.query("SELECT content_share_add($1,'course',$2,$3) AS granted", [
      principal,
      id,
      colleague.email,
    ]);
    expect(granted.rows[0].granted).toBe(false);
    await admin.query(
      "INSERT INTO courses(tenant_id,owner_principal_id,title,copied_from_course_id) VALUES($1,$2,'Копия',$3)",
      [owner.tenantId, principal, id],
    );
    expect(
      (
        await post(
          action,
          { action: 'purge', expectedRevision: draftRevision + 1, confirmPurgeId: id },
          409,
        )
      ).error.code,
    ).toBe('in_use');
    await post(action, { action: 'restore', expectedRevision: draftRevision + 1 });
    const legacy = await runtime.query(
      "SELECT has_function_privilege('course_delete(uuid,uuid)','EXECUTE') AS unsafe",
    );
    expect(legacy.rows[0].unsafe).toBe(false);
  });

  it('archives an assigned activity without changing the published version or existing runs', async () => {
    const { id, draftRevision } = await create(activityPath);
    const action = activityPath + '/' + id + '/lifecycle';
    const version = (
      await runtime.query('SELECT * FROM learning_activity_publish($1,$2,$3,$4,$5)', [
        principal,
        owner.tenantId,
        id,
        draftRevision,
        randomUUID(),
      ])
    ).rows[0];
    expect(version.result_code).toBe('ok');
    const issue = async (requestId: string) =>
      (
        await runtime.query(
          "SELECT * FROM learning_direct_assignment_create($1,$2,$3,$4,NULL,'whole_class','{}'::uuid[],$5)",
          [principal, owner.tenantId, room, version.activity_version_id, requestId],
        )
      ).rows[0];
    const requestId = randomUUID();
    const issued = await issue(requestId);
    expect(issued.result_code).toBe('ok');
    expect(
      (await post(action, { action: 'trash', expectedRevision: draftRevision }, 409)).error.code,
    ).toBe('in_use');
    await post(action, { action: 'archive', expectedRevision: draftRevision });
    expect(await ids(activityPath)).not.toContain(id);
    expect(await ids(activityPath + '/lifecycle/list')).toContain(id);
    expect((await issue(randomUUID())).result_code).toBe('forbidden');
    expect(await issue(requestId)).toMatchObject({
      activity_run_id: issued.activity_run_id,
      reused: true,
    });
    const count = await admin.query(
      'SELECT id FROM activity_runs WHERE learning_activity_version_id=$1',
      [version.activity_version_id],
    );
    expect(count.rows).toEqual([{ id: issued.activity_run_id }]);
    await post(action, { action: 'restore', expectedRevision: draftRevision });
    expect(await ids(activityPath)).toContain(id);
    const restored = await admin.query(
      'SELECT current_published_version_id,draft_revision FROM learning_activities WHERE id=$1',
      [id],
    );
    expect(restored.rows[0]).toEqual({
      current_published_version_id: version.activity_version_id,
      draft_revision: draftRevision,
    });
    expect((await issue(requestId)).activity_run_id).toBe(issued.activity_run_id);
  });

  it('only replays an archived direct delivery for the exact eligible named audience', async () => {
    const { id, draftRevision } = await create(activityPath);
    const publication = (
      await runtime.query('SELECT * FROM learning_activity_publish($1,$2,$3,$4,$5)', [
        principal,
        owner.tenantId,
        id,
        draftRevision,
        randomUUID(),
      ])
    ).rows[0];
    async function seat() {
      return (
        await admin.query(
          "INSERT INTO classroom_student_seats(tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,safe_mode,status,created_by) VALUES($1,$2,'Ученик',$3,$3,true,'active',$4) RETURNING id",
          [owner.tenantId, room, 'life' + randomUUID().slice(0, 8), owner.teacherId],
        )
      ).rows[0].id;
    }
    const first = await seat();
    const other = await seat();
    const requestId = randomUUID();
    const assign = async (seatId: string) =>
      (
        await runtime.query(
          "SELECT * FROM learning_direct_assignment_create($1,$2,$3,$4,NULL,'named_learners',$5::uuid[],$6)",
          [principal, owner.tenantId, room, publication.activity_version_id, [seatId], requestId],
        )
      ).rows[0];
    const issued = await assign(first);
    expect(issued.result_code).toBe('ok');
    await post(activityPath + '/' + id + '/lifecycle', {
      action: 'archive',
      expectedRevision: draftRevision,
    });
    expect(await assign(first)).toMatchObject({
      reused: true,
      activity_run_id: issued.activity_run_id,
    });
    expect((await assign(other)).result_code).toBe('forbidden');
  });

  it('prevents new delivery of a pinned archived activity and keeps the previous receipt', async () => {
    const activity = await create(activityPath);
    const published = (
      await runtime.query('SELECT * FROM learning_activity_publish($1,$2,$3,$4,$5)', [
        principal,
        owner.tenantId,
        activity.id,
        activity.draftRevision,
        randomUUID(),
      ])
    ).rows[0];
    expect(published.result_code).toBe('ok');
    const { id } = await create(coursePath);
    const section = (
      await runtime.query('SELECT section_id FROM course_outline_v3($1,$2,$3,$4) LIMIT 1', [
        id,
        principal,
        account,
        owner.tenantId,
      ])
    ).rows[0];
    const blocks = [
      { id: 'answer', type: 'activity', learningActivityVersionId: published.activity_version_id },
    ];
    const lesson = (
      await runtime.query(
        "SELECT course_lesson_save_v3($1,$2,$3,NULL,'Вопрос',NULL,$4::jsonb,'material',NULL,10,NULL) AS id",
        [principal, id, section.section_id, JSON.stringify(blocks)],
      )
    ).rows[0];
    expect(lesson.id).toBeTruthy();
    const release = (
      await runtime.query(
        'SELECT * FROM course_publish_v4($1,$2,course_draft_revision($1,$2),$3)',
        [principal, id, randomUUID()],
      )
    ).rows[0];
    expect(release.result_code).toBe('ok');
    const revision = (
      await runtime.query('SELECT course_draft_revision($1,$2) AS revision', [principal, id])
    ).rows[0].revision;
    expect(
      (
        await post(
          coursePath + '/' + id + '/lifecycle',
          { action: 'trash', expectedRevision: revision },
          409,
        )
      ).error.code,
    ).toBe('in_use');
    const path = '/api/classrooms/' + room + '/course-runs';
    const input = {
      courseId: id,
      versionNumber: 1,
      audienceType: 'whole_class',
      seatIds: [],
      requestId: randomUUID(),
    };
    const run = await post(path, input);
    const action = activityPath + '/' + activity.id + '/lifecycle';
    await post(action, { action: 'archive', expectedRevision: activity.draftRevision });
    expect(await post(path, input)).toMatchObject({ runId: run.runId, reused: true });
    expect((await post(path, { ...input, requestId: randomUUID() }, 409)).error.code).toBe(
      'activity_archived',
    );
    expect(
      (await admin.query('SELECT id FROM classroom_course_runs WHERE course_id=$1', [id])).rows,
    ).toEqual([{ id: run.runId }]);
    await post(action, { action: 'restore', expectedRevision: activity.draftRevision });
    expect((await post(path, { ...input, requestId: randomUUID() })).runId).not.toBe(run.runId);
  });

  it('serializes publication and deletion and keeps other tenants out', async () => {
    const { id, draftRevision } = await create(activityPath);
    const sql = "SELECT author_lifecycle_set($1,$2,'activity',$3,'trash',$4) AS result";
    expect(
      (await runtime.query(sql, [principal, colleague.tenantId, id, draftRevision])).rows[0].result,
    ).toBe('not_found');
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      const version = (
        await client.query('SELECT * FROM learning_activity_publish($1,$2,$3,$4,$5)', [
          principal,
          owner.tenantId,
          id,
          draftRevision,
          randomUUID(),
        ])
      ).rows[0];
      expect(version.result_code).toBe('ok');
      const concurrent = runtime.query(sql, [principal, owner.tenantId, id, draftRevision]);
      await client.query('COMMIT');
      expect((await concurrent).rows[0].result).toBe('in_use');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await ids(activityPath)).toContain(id);
  });
});
