import { randomUUID } from 'node:crypto';
import { createInitialRoboticsProject } from '@asa-lab/robotics/document';
import { hashSessionToken } from '../../contexts/identity/domain/session-token';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createEmptyThreeDDocument,
  createThreeDNode,
} from '../../contexts/three-d/domain/document';
import { createApiModuleRegistry } from '../../apps/api/src/module-registry';
import { testAdminPool, testAppPool, seedTeacher } from './helpers';
import { buildTestApp, inject, type NestApp } from './app';
import {
  profileTeacherIdentity,
  seedProfileProjectActivity,
  seedProfileTheory,
} from './classroom-profile-fixture';
import type {
  ObservationSummary,
  ObservationProjectsPage,
  ObservationHistoryPage,
} from '../../apps/web/src/classroom-observation-api';

let admin: pg.Pool, runtime: pg.Pool, api: NestApp;
beforeAll(async () => {
  admin = testAdminPool();
  runtime = testAppPool();
  // App-owned pool and direct-query pool have separate lifecycle owners.
  const httpPool = testAppPool();
  httpPool.options.statement_timeout = 15_000;
  httpPool.options.application_name = 'asa558_observation_http';
  api = await buildTestApp(httpPool);
}, 30_000);
afterAll(async () => {
  const closed = await Promise.allSettled([api?.close(), admin?.end(), runtime?.end()]);
  const failures = closed.filter(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  );
  if (failures.length)
    throw new AggregateError(
      failures.map((result) => result.reason),
      'test_cleanup_failed',
    );
});
async function read<T>(fn: string, args: unknown[]): Promise<T> {
  const result = await runtime.query(
    `SELECT ${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) data`,
    args,
  );
  return result.rows[0]?.data as T;
}
async function allowPrivateCopies(accountId: string, classId: string, seatId: string) {
  const tenant = (
    await admin.query('INSERT INTO tenants(title,workspace_slug) VALUES($1,$2) RETURNING id', [
      'Личные проекты педагога',
      `teacher-copy-${randomUUID()}`,
    ])
  ).rows[0].id as string;
  const workspace = (
    await admin.query(
      "INSERT INTO workspaces(tenant_id,kind,title) VALUES($1,'personal','Мои проекты') RETURNING id",
      [tenant],
    )
  ).rows[0].id;
  await admin.query(
    "INSERT INTO workspace_memberships(account_id,workspace_id,role) VALUES($1,$2,'owner')",
    [accountId, workspace],
  );
  await admin.query('UPDATE classrooms SET safe_mode_default=false WHERE id=$1', [classId]);
  await admin.query('UPDATE classroom_student_seats SET safe_mode=false WHERE id=$1', [seatId]);
  return tenant;
}

function privateCopyUrl(classId: string, seatId: string, projectId: string) {
  return `/api/classrooms/${classId}/observation/learners/${seatId}/projects/${projectId}/private-copy`;
}
async function fixture(count = 2) {
  const teacher = await seedTeacher(admin, `observation-${randomUUID().slice(0, 8)}`);
  const actor = await profileTeacherIdentity(admin, teacher);
  async function createClass() {
    const id = randomUUID();
    await admin.query(
      'INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by) VALUES($1,$2,$3,$4,$5,$6)',
      [
        id,
        teacher.tenantId,
        teacher.schoolId,
        teacher.periodId,
        `Наблюдение ${id}`,
        teacher.teacherId,
      ],
    );
    await admin.query(
      "INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role) VALUES($1,$2,$3,$4,'owner')",
      [teacher.tenantId, id, teacher.teacherId, actor.account_id],
    );
    return id;
  }
  const classId = await createClass();
  async function seat(targetClass = classId, accountId: string | null = null) {
    let id: string;
    if (accountId) {
      // Account materialization starts with account_id and an independent Seat
      // principal; it never retrofits an initialized StudentCode learner link.
      id = (
        await admin.query(
          `WITH inserted AS (
             INSERT INTO classroom_student_seats(
               tenant_id,classroom_id,display_label,login_handle,
               normalized_login_handle,safe_mode,status,created_by,account_id)
             SELECT access.tenant_id,$2,$3,$4,$4,true,'active',access.user_id,$5
               FROM classroom_teacher_access($1,$2) access
              WHERE access.user_id IS NOT NULL
             RETURNING id
           )
           INSERT INTO principals(kind,seat_id)
           SELECT 'student_seat',id FROM inserted RETURNING seat_id AS id`,
          [
            actor.account_id,
            targetClass,
            `Ученик ${randomUUID().slice(0, 6)}`,
            `acc:${accountId.replaceAll('-', '').slice(0, 20)}`,
            accountId,
          ],
        )
      ).rows[0].id as string;
    } else {
      id = (
        await admin.query('SELECT id FROM classroom_management_add_seat($1,$2,$3,$4,true)', [
          actor.account_id,
          targetClass,
          `Ученик ${randomUUID().slice(0, 6)}`,
          randomUUID().replaceAll('-', '').slice(0, 8),
        ])
      ).rows[0].id as string;
      await admin.query("UPDATE classroom_student_seats SET status='active' WHERE id=$1", [id]);
    }
    expect(await read('classroom_participant_prepare', [actor.principal_id, [targetClass]])).toBe(
      true,
    );
    const principal = (await admin.query('SELECT id FROM principals WHERE seat_id=$1', [id]))
      .rows[0].id as string;
    const token = randomUUID();
    // A Seat session is valid only with the current protected credential version.
    // Seed the same persisted identity/credential contract as a successful issuance.
    const credential = await admin.query<{ version: number }>(
      `INSERT INTO classroom_seat_credentials(seat_id,credential_hash,version,last_request_id,issued_by_account_id)
         VALUES($1,$2,1,$3,$4)
         ON CONFLICT (seat_id) DO UPDATE SET credential_hash=excluded.credential_hash,
           version=classroom_seat_credentials.version+1,last_request_id=excluded.last_request_id
         RETURNING version`,
      [id, hashSessionToken(randomUUID()), randomUUID(), actor.account_id],
    );
    await admin.query(
      "INSERT INTO classroom_student_sessions(seat_id,token_hash,expires_at,credential_version) VALUES($1,$2,now()+interval '1 day',$3)",
      [id, hashSessionToken(token), credential.rows[0]!.version],
    );
    return { id, principal, token };
  }
  type Seat = Awaited<ReturnType<typeof seat>>;
  const seats: Seat[] = [];
  for (let i = 0; i < count; i++) seats.push(await seat());
  const login = await inject(api, {
    method: 'POST',
    url: '/api/auth/login',
    payload: { workspace: teacher.workspace, email: teacher.email, password: teacher.password },
  });
  expect(login.statusCode, login.body).toBe(200);
  const teacherToken = login.cookies.find((c) => c.name === 'asa_session')!.value;
  async function project(
    principal: string,
    module = 'three-d',
    status = 'active',
    targetClass: string | null = null,
    tenant = teacher.tenantId,
  ) {
    const id = randomUUID();
    await admin.query(
      'INSERT INTO projects(id,tenant_id,classroom_id,project_scope,module_key,title,status,owner_principal_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        id,
        tenant,
        targetClass,
        targetClass ? 'classroom' : 'personal',
        module,
        `Работа ${id}`,
        status,
        principal,
      ],
    );
    await admin.query(
      'INSERT INTO project_drafts(project_id,tenant_id,document_json,updated_by_principal_id) VALUES($1,$2,$3::jsonb,$4)',
      [id, tenant, JSON.stringify({ value: 0 }), principal],
    );
    return id;
  }
  const summary = (ids = [classId]) =>
    read<ObservationSummary>('classroom_observation_summary', [actor.principal_id, ids]);
  const projects = (
    filters: {
      module?: string;
      learner?: string;
      search?: string;
      assignment?: string;
      archive?: boolean;
      offset?: number;
      limit?: number;
    } = {},
  ) =>
    read<ObservationProjectsPage>('classroom_observation_projects', [
      actor.principal_id,
      classId,
      filters.module ?? null,
      filters.learner ?? null,
      filters.search ?? null,
      filters.assignment ?? null,
      filters.archive ?? false,
      filters.offset ?? 0,
      filters.limit ?? 30,
    ]);
  const history = (
    category = 'all',
    cursor: string | null = null,
    learner: string | null = null,
  ) => {
    const [before, id] = cursor?.split('|') ?? [];
    return read<ObservationHistoryPage>('classroom_observation_history', [
      actor.principal_id,
      classId,
      learner,
      category,
      null,
      null,
      before ?? null,
      id ?? null,
    ]);
  };
  async function assign(ids: string[], targetClass = classId) {
    const version = await seedProfileProjectActivity(admin, teacher, 'Самостоятельная работа');
    const result = (
      await runtime.query(
        "SELECT * FROM learning_direct_assignment_create($1,$2,$3,$4,NULL,'named_learners',$5::uuid[],$6)",
        [actor.principal_id, teacher.tenantId, targetClass, version, ids, randomUUID()],
      )
    ).rows[0];
    expect(result.result_code).toBe('ok');
    const run = (
      await admin.query('SELECT id FROM activity_runs WHERE source_classroom_assignment_id=$1', [
        result.classroom_assignment_id,
      ])
    ).rows[0].id as string;
    return { assignment: result.classroom_assignment_id as string, run };
  }
  async function withdraw(participation: string) {
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [teacher.tenantId]);
      const result = await client.query('SELECT * FROM activity_participation_withdraw($1,$2)', [
        actor.principal_id,
        participation,
      ]);
      await client.query('COMMIT');
      return result.rows[0].result_code;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  async function start(run: string, pupil = seats[0]!) {
    const response = await inject(api, {
      method: 'POST',
      url: `/api/learning/work/runs/${run}/start`,
      headers: { cookie: `asa_student_session=${pupil.token}` },
      payload: { requestId: randomUUID() },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as { projectId: string; attemptId: string; participationId: string };
  }
  async function complete(run: string, pupil: Seat, targetClass = classId) {
    const started = await start(run, pupil);
    const revision = (
      await admin.query('SELECT revision FROM project_drafts WHERE project_id=$1', [
        started.projectId,
      ])
    ).rows[0].revision;
    expect(
      (
        await runtime.query(
          'SELECT * FROM learning_origin_project_submission_create($1,$2,$3,$4)',
          [pupil.principal, started.projectId, randomUUID(), revision],
        )
      ).rows[0].result_code,
    ).toBe('ok');
    const reviewed = (
      await runtime.query(
        "SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,'accepted',NULL,'Готово',NULL,NULL,$5)",
        [actor.account_id, actor.principal_id, targetClass, started.attemptId, randomUUID()],
      )
    ).rows[0];
    expect(reviewed.result_code).toBe('ok');
    return { started, reviewed };
  }
  return {
    teacher,
    actor,
    classId,
    seats,
    seat,
    createClass,
    teacherToken,
    project,
    summary,
    projects,
    history,
    assign,
    start,
    complete,
    withdraw,
  };
}

describe('classroom observation — real PostgreSQL, restricted runtime and API', () => {
  it('averages configured canonical scores, including real zeros, while excluding unavailable ratings', async () => {
    const f = await fixture(2);
    const factors = { projects: true, logins: false, days: false, time: false, grades: false };
    await admin.query(
      'INSERT INTO classroom_participant_settings(classroom_id,period_days,factors) VALUES($1,7,$2::jsonb)',
      [f.classId, JSON.stringify(factors)],
    );
    await f.project(f.seats[0]!.principal);
    expect((await f.summary()).items[0]).toMatchObject({
      averageRating: 10,
      ratingParticipants: 2,
      ratingPeriodDays: 7,
    });
    const emptyId = await f.createClass();
    expect(
      (await f.summary([f.classId, emptyId])).items.find((i) => i.classroomId === emptyId),
    ).toMatchObject({
      averageRating: null,
      ratingParticipants: 0,
      ratingPeriodDays: 30,
    });
    const disabled = { projects: false, logins: false, days: false, time: false, grades: false };
    await admin.query(
      'UPDATE classroom_participant_settings SET factors=$2::jsonb,revision=revision+1 WHERE classroom_id=$1',
      [f.classId, JSON.stringify(disabled)],
    );
    expect((await f.summary()).items[0]).toMatchObject({
      averageRating: null,
      ratingParticipants: 0,
      ratingPeriodDays: 7,
    });
    const outsider = await fixture(0);
    expect(await f.summary([f.classId, outsider.classId])).toBeNull();
  }, 60_000);

  it('revokes only the removed seat sessions and records a single scoped audit event', async () => {
    const f = await fixture();
    const leaving = f.seats[0]!;
    const peer = f.seats[1]!;
    const otherClass = await f.createClass();
    const other = await f.seat(otherClass);
    const remove = (classroomId: string, seatId: string) =>
      read<boolean>('classroom_management_remove_seat', [f.actor.account_id, classroomId, seatId]);
    const sessionClass = async (token: string) =>
      (
        await runtime.query<{ classroom_id: string }>(
          'SELECT classroom_id FROM classroom_student_session_context($1)',
          [hashSessionToken(token)],
        )
      ).rows.map((row) => row.classroom_id);
    const audit = async () =>
      (
        await admin.query(
          `SELECT entity_id, tenant_id, actor_user_id, payload_json
             FROM audit_events
            WHERE entity_id=ANY($1::uuid[]) AND action='classroom.student_seat_removed'`,
          [[leaving.id, peer.id, other.id]],
        )
      ).rows;

    expect(await sessionClass(leaving.token)).toEqual([f.classId]);
    expect(await sessionClass(other.token)).toEqual([otherClass]);

    // Even a teacher of both classes must identify the seat in its own class.
    expect(await remove(f.classId, other.id)).toBe(false);
    expect(await sessionClass(other.token)).toEqual([otherClass]);
    expect(await audit()).toEqual([]);

    expect(await remove(f.classId, leaving.id)).toBe(true);
    expect(await remove(f.classId, leaving.id)).toBe(false);
    expect(await sessionClass(leaving.token)).toEqual([]);
    expect(await sessionClass(peer.token)).toEqual([f.classId]);
    expect(await sessionClass(other.token)).toEqual([otherClass]);

    const removed = await admin.query(
      `SELECT s.status, ss.revoked_at IS NOT NULL AS revoked
         FROM classroom_student_seats s
         JOIN classroom_student_sessions ss ON ss.seat_id=s.id
        WHERE s.id=$1`,
      [leaving.id],
    );
    expect(removed.rows).toEqual([{ status: 'removed', revoked: true }]);
    expect(await audit()).toEqual([
      {
        entity_id: leaving.id,
        tenant_id: f.teacher.tenantId,
        actor_user_id: f.teacher.teacherId,
        payload_json: { classroomId: f.classId, teacherRole: 'owner' },
      },
    ]);
  }, 30_000);

  it('records confirmed first admission transactionally without allocating an identity principal', async () => {
    const f = await fixture(0);
    const id = randomUUID(),
      handle = randomUUID().replaceAll('-', '').slice(0, 8);
    await admin.query(
      `INSERT INTO classroom_student_seats(id,tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,safe_mode,status,created_by)
       VALUES($1,$2,$3,'Новый ученик',$4::varchar,lower($4::varchar),true,'issued',$5)`,
      [id, f.teacher.tenantId, f.classId, handle, f.teacher.teacherId],
    );
    const principalCount = async () =>
      Number(
        (await admin.query('SELECT count(*) n FROM principals WHERE seat_id=$1', [id])).rows[0].n,
      );
    expect(await principalCount()).toBe(0);
    const client = await admin.connect();
    async function admit() {
      await client.query(
        "INSERT INTO classroom_student_sessions(seat_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",
        [id, hashSessionToken(randomUUID())],
      );
      await client.query("UPDATE classroom_student_seats SET status='active' WHERE id=$1", [id]);
    }
    try {
      await client.query('BEGIN');
      await admit();
      expect(
        Number(
          (
            await client.query(
              'SELECT count(*) n FROM classroom_activation_observations WHERE seat_id=$1',
              [id],
            )
          ).rows[0].n,
        ),
      ).toBe(1);
      await client.query('ROLLBACK');
      expect(
        (
          await admin.query('SELECT * FROM classroom_activation_observations WHERE seat_id=$1', [
            id,
          ])
        ).rows,
      ).toEqual([]);
      await client.query('BEGIN');
      await admit();
      await client.query('COMMIT');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await principalCount()).toBe(0);
    const history = await f.history('access');
    expect(history.items.filter((event) => event.seatId === id)).toEqual([
      expect.objectContaining({ action: 'seat.activated', byTeacher: false, projectId: null }),
    ]);
    expect(await principalCount()).toBe(0);
    const cursor = encodeURIComponent(new Date().toISOString() + '|activation:' + id);
    const nextPage = await inject(api, {
      method: 'GET',
      url: `/api/classrooms/${f.classId}/observation/history?category=access&cursor=${cursor}`,
      headers: { cookie: `asa_session=${f.teacherToken}` },
    });
    expect(nextPage.statusCode, nextPage.body).toBe(200);
    await expect(runtime.query('SELECT * FROM classroom_activation_observations')).rejects.toThrow(
      /permission denied/,
    );
    const outside = await fixture(0);
    expect(
      await read('classroom_observation_history', [
        outside.actor.principal_id,
        f.classId,
        null,
        'all',
        null,
        null,
        null,
        null,
      ]),
    ).toBeNull();
  }, 30_000);

  it('counts a 2-of-30 audience, immutable-origin submission and teacher/self profile identically, without GET side effects', async () => {
    const mark = (phase: string) => console.info('observation_2of30', phase);
    mark('fixture:start');
    const f = await fixture(30);
    mark('fixture:complete');
    const [a, b] = f.seats;
    const issued = await f.assign([a!.id, b!.id]);
    mark('assigned');
    const work = await f.start(issued.run);
    mark('started');
    const revision = (
      await admin.query('SELECT revision FROM project_drafts WHERE project_id=$1', [work.projectId])
    ).rows[0].revision;
    const submit = (
      await runtime.query('SELECT * FROM learning_origin_project_submission_create($1,$2,$3,$4)', [
        a!.principal,
        work.projectId,
        randomUUID(),
        revision,
      ])
    ).rows[0];
    expect(submit.result_code).toBe('ok');
    mark('submitted');
    const summary = await f.summary();
    mark('summary');
    expect(summary.items[0]).toMatchObject({
      students: 30,
      works: 1,
      assigned: 2,
      submitted: 1,
      waiting: 1,
      notSubmitted: 1,
    });
    const progress = (
      await runtime.query('SELECT * FROM classroom_progress_summary($1,$2)', [
        f.actor.account_id,
        f.classId,
      ])
    ).rows[0];
    expect(progress).toMatchObject({
      assigned_count: 2,
      submitted_count: 1,
      awaiting_review: 1,
      behind_count: 1,
    });
    for (const actor of [f.actor.principal_id, a!.principal]) {
      expect(await read('classroom_participant_profile', [actor, f.classId, a!.id])).toMatchObject({
        assignedCount: 1,
        submittedCount: 1,
        awaitingReview: 1,
      });
    }
    expect(
      await read('classroom_participant_profile', [b!.principal, f.classId, a!.id]),
    ).toBeNull();
    const counts = async () =>
      (
        await admin.query(
          `SELECT (SELECT count(*) FROM learning_attempts WHERE classroom_id=$1) attempts,
      (SELECT count(*) FROM learner_identity_links WHERE tenant_id=$2) links,(SELECT count(*) FROM projects WHERE tenant_id=$2) projects`,
          [f.classId, f.teacher.tenantId],
        )
      ).rows[0];
    const before = await counts();
    mark('profiles');
    for (const endpoint of ['projects', 'history']) {
      mark('HTTP ' + endpoint + ':start');
      const probe = setTimeout(() => {
        void admin
          .query(
            `SELECT state,wait_event_type,wait_event,left(query,350) query,
          pg_blocking_pids(pid) blockers FROM pg_stat_activity
          WHERE application_name='asa558_observation_http'`,
          )
          .then((result) => {
            console.info('observation_HTTP_state', endpoint, JSON.stringify(result.rows));
          })
          .catch(() => console.info('observation_HTTP_state_unavailable'));
      }, 5000);
      const result = await inject(api, {
        method: 'GET',
        url: `/api/classrooms/${f.classId}/observation/${endpoint}`,
        headers: { cookie: `asa_session=${f.teacherToken}` },
      });
      clearTimeout(probe);
      mark('HTTP ' + endpoint + ':complete');
      if (endpoint === 'history') {
        // Exercise the real restricted role under both caller JIT settings.
        // A repeatable-read snapshot makes result equality independent of
        // asynchronous analytics delivery. No timeout or access check is relaxed.
        const client = await runtime.connect();
        try {
          await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
          await client.query("SET LOCAL statement_timeout = '3s'");
          const args = [f.actor.principal_id, f.classId, null, 'all', null, null, null, null];
          let reference: ObservationHistoryPage | undefined;
          for (const jit of ['on', 'off']) {
            await client.query("SELECT set_config('jit',$1,true)", [jit]);
            const started = performance.now();
            const history = (
              await client.query<{ data: ObservationHistoryPage }>(
                'SELECT public.classroom_observation_history($1,$2,$3,$4,$5,$6,$7,$8) AS data',
                args,
              )
            ).rows[0]!.data;
            const milliseconds = performance.now() - started;
            console.info(
              'observation_history_bounded',
              JSON.stringify({ jit, milliseconds, items: history.items.length }),
            );
            expect(milliseconds).toBeLessThan(3000);
            expect(history.learners).toHaveLength(30);
            expect(
              history.items.some(
                (event) =>
                  event.action === 'submission.created' && event.projectId === work.projectId,
              ),
            ).toBe(true);
            if (reference) expect(history).toEqual(reference);
            reference = history;
            expect((await client.query("SELECT current_setting('jit') AS jit")).rows[0].jit).toBe(
              jit,
            );
          }
          const options = (
            await client.query(
              "SELECT proconfig,prosecdef FROM pg_proc WHERE oid='public.classroom_observation_history(uuid,uuid,uuid,text,timestamptz,timestamptz,timestamptz,text)'::regprocedure",
            )
          ).rows[0];
          expect(options.proconfig).toContain('jit=off');
          expect(options.prosecdef).toBe(true);
        } finally {
          try {
            await client.query('ROLLBACK');
          } finally {
            client.release();
          }
        }
      }
      expect(result.statusCode, result.body).toBe(200);
    }
    const result = await inject(api, {
      method: 'POST',
      url: '/api/classrooms/observation/summary',
      headers: { cookie: `asa_session=${f.teacherToken}` },
      payload: { classroomIds: [f.classId] },
    });
    expect(result.statusCode).toBe(201);
    expect(result.json()).toEqual(summary);
    mark('HTTP summary');
    expect(await counts()).toEqual(before);
    expect(
      (await f.history('projects')).items.some(
        (e) => e.action === 'submission.created' && e.projectId === work.projectId && !e.byTeacher,
      ),
    ).toBe(true);
  }, 60_000);

  it('counts unique owner editor visits, not teacher reads, activity sessions or replays', async () => {
    const f = await fixture(2);
    const pupil = f.seats[0]!;
    const project = await f.project(pupil.principal);
    const receipt = randomUUID();
    const cookie = 'asa_student_session=' + pupil.token;
    const url = '/api/projects/' + project + '/editor-opened';
    const record = (credentials: string, openId: string) =>
      inject(api, { method: 'POST', url, headers: { cookie: credentials }, payload: { openId } });
    const usage = async () => (await f.projects({ learner: pupil.id })).items[0]?.usage;
    await admin.query(
      "INSERT INTO product_module_sessions(id,actor_kind,principal_id,seat_id,tenant_id,project_id,module_key,network_kind,started_at,last_seen_at) SELECT gen_random_uuid(),'student',$1,$2,$3,$4,'three-d','unknown',now(),now() FROM generate_series(1,2)",
      [pupil.principal, pupil.id, f.teacher.tenantId, project],
    );
    expect((await record('asa_session=' + f.teacherToken, randomUUID())).statusCode).toBe(202);
    expect(
      (await record('asa_student_session=' + f.seats[1]!.token, randomUUID())).statusCode,
    ).toBe(202);
    const denied = await inject(api, {
      method: 'POST',
      url,
      headers: { cookie, origin: 'https://other.invalid' },
      payload: { openId: randomUUID() },
    });
    expect(denied.statusCode).toBe(403);
    expect(await usage()).toMatchObject({ openCount: null });
    expect((await record(cookie, receipt)).statusCode).toBe(202);
    expect((await record(cookie, receipt)).statusCode).toBe(202);
    expect(await usage()).toMatchObject({ openCount: 1 });
    expect((await record(cookie, randomUUID())).statusCode).toBe(202);
    expect(await usage()).toMatchObject({ openCount: 2 });
    const works = await read<{ items: { usage: { openCount: number | null } }[] }>(
      'classroom_participant_works',
      [f.actor.principal_id, f.classId, pupil.id, null, false, false, 0],
    );
    expect(works.items[0]?.usage.openCount).toBe(2);
    const gallery = await inject(api, {
      method: 'GET',
      url: '/api/classrooms/observation/projects?sort=opens&group=all&archive=false&limit=30&offset=0',
      headers: { cookie: 'asa_session=' + f.teacherToken },
    });
    expect(gallery.statusCode, gallery.body).toBe(200);
    expect(gallery.json()).toMatchObject({
      total: 1,
      items: [{ id: project, classroomId: f.classId, seatId: pupil.id, usage: { openCount: 2 } }],
    });
    expect(gallery.headers['cache-control']).toContain('no-store');
    await expect(
      runtime.query('SELECT * FROM public.classroom_project_editor_opens'),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('reads exactly one free project revision through existing teacher visibility', async () => {
    const f = await fixture(2);
    const [learner, peer] = f.seats;
    const free = await f.project(learner!.principal, 'three-d', 'active', f.classId);
    const otherClass = await f.createClass();
    const teacherCookie = `asa_session=${f.teacherToken}`;
    const previewUrl = (projectId = free, classroomId = f.classId, seatId = learner!.id) =>
      `/api/classrooms/${classroomId}/observation/learners/${seatId}/projects/${projectId}/free-preview`;
    const lookup = (url = previewUrl(), cookie = teacherCookie) =>
      inject(api, { method: 'GET', url, headers: { cookie } });
    const initial = await lookup();
    expect(initial.statusCode, initial.body).toBe(200);
    expect(initial.headers['cache-control']).toContain('no-store');
    expect(initial.json()).toEqual({
      projectId: free,
      moduleKey: 'three-d',
      revision: 1,
      document: { value: 0 },
      preview: null,
    });

    const robotDocument = createInitialRoboticsProject();
    const robot = await f.project(learner!.principal, 'robotics', 'active', f.classId);
    await admin.query('UPDATE project_drafts SET document_json=$2::jsonb WHERE project_id=$1', [
      robot,
      JSON.stringify(robotDocument),
    ]);
    const list = await f.projects({ module: 'robotics', learner: learner!.id });
    expect(list.items.map((item) => item.id)).toEqual([robot]);
    const profile = await read<{ items: { id: string }[] }>('classroom_participant_works', [
      f.actor.principal_id,
      f.classId,
      learner!.id,
      'robotics',
      false,
      false,
      0,
    ]);
    expect(profile.items.map((item) => item.id)).toEqual([robot]);
    const robotPreview = await lookup(previewUrl(robot));
    expect(robotPreview.statusCode, robotPreview.body).toBe(200);
    expect(robotPreview.json()).toMatchObject({
      moduleKey: 'robotics',
      projectId: robot,
      document: robotDocument,
    });
    expect((await lookup(previewUrl(robot, otherClass))).statusCode).toBe(404);
    expect((await lookup(previewUrl(robot, f.classId, peer!.id))).statusCode).toBe(404);
    expect((await lookup(previewUrl(robot), `asa_student_session=${peer!.token}`)).statusCode).toBe(
      401,
    );

    expect((await lookup(previewUrl(free, otherClass))).statusCode).toBe(404);
    expect((await lookup(previewUrl(free, f.classId, peer!.id))).statusCode).toBe(404);
    expect((await lookup(previewUrl(), `asa_student_session=${learner!.token}`)).statusCode).toBe(
      401,
    );

    const issued = await f.assign([learner!.id]);
    const started = await f.start(issued.run, learner);
    expect((await lookup(previewUrl(started.projectId))).statusCode).toBe(404);
    const assignedRevision = (
      await admin.query('SELECT revision FROM project_drafts WHERE project_id=$1', [
        started.projectId,
      ])
    ).rows[0].revision;
    const submitted = (
      await runtime.query('SELECT * FROM learning_origin_project_submission_create($1,$2,$3,$4)', [
        learner!.principal,
        started.projectId,
        randomUUID(),
        assignedRevision,
      ])
    ).rows[0];
    expect(submitted.result_code).toBe('ok');
    expect((await lookup(previewUrl(started.projectId))).statusCode).toBe(404);
    const works = await lookup(`/api/classrooms/${f.classId}/participants/${learner!.id}/works`);
    expect(works.statusCode, works.body).toBe(200);
    expect(works.json().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: free, originActivityRunId: null, canonicalState: null }),
        expect.objectContaining({
          id: started.projectId,
          originActivityRunId: issued.run,
          canonicalState: expect.objectContaining({
            activityRunId: issued.run,
            workflowState: 'submitted',
          }),
        }),
      ]),
    );

    await admin.query(
      'UPDATE project_drafts SET revision=2,document_json=\'{"value":2}\'::jsonb WHERE project_id=$1',
      [free],
    );
    await admin.query("UPDATE projects SET status='archived' WHERE id=$1", [free]);
    const archived = await lookup();
    expect(archived.statusCode, archived.body).toBe(200);
    expect(archived.json()).toMatchObject({ revision: 2, document: { value: 2 } });
    expect(initial.json()).toMatchObject({ revision: 1, document: { value: 0 } });
    expect(
      await read('classroom_management_remove_seat', [f.actor.account_id, f.classId, learner!.id]),
    ).toBe(true);
    expect((await lookup()).statusCode).toBe(404);
  });

  it('creates one private teacher copy from the pinned free revision and protects it from redistribution', async () => {
    const f = await fixture(2);
    const [learner, other] = f.seats;
    const projectId = await f.project(learner!.principal, 'three-d', 'active', f.classId);
    const sourceTitle = 'Подставка для датчика';
    await admin.query('UPDATE projects SET title=$2 WHERE id=$1', [projectId, sourceTitle]);
    const document = createEmptyThreeDDocument();
    await admin.query('UPDATE project_drafts SET document_json=$2::jsonb WHERE project_id=$1', [
      projectId,
      JSON.stringify(document),
    ]);
    const url = privateCopyUrl(f.classId, learner!.id, projectId);
    const teacherCookie = `asa_session=${f.teacherToken}`;
    const key = randomUUID();
    const copy = (
      revision: number,
      options: { url?: string; key?: string; cookie?: string } = {},
    ) =>
      inject(api, {
        method: 'POST',
        url: options.url ?? url,
        headers: { cookie: options.cookie ?? teacherCookie, 'idempotency-key': options.key ?? key },
        payload: { kind: 'free', revision },
      });
    const personalTenantId = await allowPrivateCopies(f.actor.account_id, f.classId, learner!.id);
    const capability = () =>
      inject(api, {
        method: 'GET',
        url: `${url}?kind=free&revision=1`,
        headers: { cookie: teacherCookie },
      });
    await admin.query('UPDATE classroom_student_seats SET safe_mode=true WHERE id=$1', [
      learner!.id,
    ]);
    expect((await copy(1)).statusCode).toBe(404);
    expect((await capability()).json()).toEqual({ canCopy: false });
    await admin.query('UPDATE classroom_student_seats SET safe_mode=false WHERE id=$1', [
      learner!.id,
    ]);
    expect((await capability()).json()).toEqual({ canCopy: true });
    for (const [token, identity] of [
      [learner!.token, { authenticated: true, student: { seatId: learner!.id } }],
      [randomUUID(), { authenticated: false }],
    ] as const) {
      const seatCookie = `asa_student_session=${token}`;
      const seat = await inject(api, {
        method: 'GET',
        url: '/api/class-join/me',
        headers: { cookie: seatCookie },
      });
      expect(seat.statusCode, seat.body).toBe(200);
      expect(seat.json()).toMatchObject(identity);
      const mixed = await copy(1, { cookie: `${teacherCookie}; ${seatCookie}` });
      expect(mixed.statusCode, mixed.body).toBe(409);
      expect(mixed.json()).toMatchObject({ error: { code: 'session_conflict' } });
    }
    const seatOnly = await copy(1, { cookie: `asa_student_session=${learner!.token}` });
    expect(seatOnly.statusCode, seatOnly.body).toBe(403);
    expect(seatOnly.json()).toMatchObject({ error: { code: 'account_required' } });
    expect(
      (await copy(1, { url: privateCopyUrl(f.classId, other!.id, projectId) })).statusCode,
    ).toBe(404);
    const unsupportedRobot = await f.project(learner!.principal, 'robotics', 'active', f.classId);
    const unsupported = await copy(1, {
      url: privateCopyUrl(f.classId, learner!.id, unsupportedRobot),
    });
    expect(unsupported.statusCode).toBe(403);
    expect(unsupported.json().error.code).toBe('copy_unsupported');
    const responses = await Promise.all([copy(1), copy(1)]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 201]);
    const receipt = responses.find((response) => response.statusCode === 201)!.json();
    const copyId = receipt.projectId as string;
    expect(receipt).toEqual({ projectId: copyId, moduleKey: 'three-d', created: true });
    expect(responses.find((response) => response.statusCode === 200)!.json()).toEqual({
      ...receipt,
      created: false,
    });
    expect(copyId).not.toBe(projectId);
    const { rows } = await admin.query(
      `SELECT project.tenant_id,project.project_scope,project.classroom_id,project.owner_principal_id,
              draft.document_json,evidence.writer_operation,evidence.classroom_copy_source,
              project.copied_from_publication_id
         FROM projects project JOIN project_drafts draft ON draft.project_id=project.id
         JOIN project_writer_evidence evidence ON evidence.project_id=project.id WHERE project.id=$1`,
      [copyId],
    );
    expect(rows).toEqual([
      {
        tenant_id: personalTenantId,
        project_scope: 'personal',
        classroom_id: null,
        owner_principal_id: f.actor.principal_id,
        document_json: document,
        writer_operation: 'classroom_private',
        classroom_copy_source: {
          classroomId: f.classId,
          seatId: learner!.id,
          projectId,
          revision: 1,
        },
        copied_from_publication_id: null,
      },
    ]);
    const open = await inject(api, {
      method: 'GET',
      url: `/api/projects/${copyId}`,
      headers: { cookie: teacherCookie },
    });
    expect(open.statusCode, open.body).toBe(200);
    expect(open.json().project).toMatchObject({
      id: copyId,
      title: `${sourceTitle} — копия`,
      privateClassroomCopy: true,
      copiedFrom: null,
    });
    expect(open.body).not.toContain(f.classId);
    expect(open.body).not.toContain(learner!.id);
    expect(open.body).not.toContain(projectId);
    expect(open.body).not.toMatch(
      /"(?:classroomCopySource|classroom_copy_source|sourceProjectId)":/,
    );
    const renamed = await inject(api, {
      method: 'PATCH',
      url: `/api/projects/${copyId}`,
      headers: { cookie: teacherCookie },
      payload: { title: 'Педагогическая копия' },
    });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(renamed.json().project.privateClassroomCopy).toBe(true);
    const listed = await inject(api, {
      method: 'GET',
      url: `/api/projects?scope=personal&kind=personal&limit=1&sort=title&search=${encodeURIComponent('Педагогическая копия')}`,
      headers: { cookie: teacherCookie },
    });
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json().items).toEqual([
      expect.objectContaining({
        id: copyId,
        title: 'Педагогическая копия',
        privateClassroomCopy: true,
      }),
    ]);
    expect(
      (
        await inject(api, {
          method: 'POST',
          url: `/api/projects/${copyId}/duplicate`,
          headers: { cookie: teacherCookie, 'idempotency-key': randomUUID() },
          payload: { title: 'Публичная копия' },
        })
      ).statusCode,
    ).toBe(403);
    await expect(
      runtime.query("SELECT project_visibility_set($1,$2,'link')", [f.actor.principal_id, copyId]),
    ).rejects.toThrow('publication_forbidden');
    const policy = (
      await admin.query(
        `SELECT project_distribution_allowed($1,'download') downloadable,
                learning_original_project_action_allowed($1,'attach_learning') attachable`,
        [copyId],
      )
    ).rows[0];
    expect(policy).toEqual({ downloadable: false, attachable: false });
    await admin.query('UPDATE project_drafts SET revision=2 WHERE project_id=$1', [projectId]);
    expect((await copy(1, { key: randomUUID() })).json().error.code).toBe('copy_revision_changed');
    expect((await copy(2)).json().error.code).toBe('idempotency_conflict');
    expect(
      await read('classroom_management_remove_seat', [f.actor.account_id, f.classId, learner!.id]),
    ).toBe(true);
    expect((await copy(2, { key: randomUUID() })).statusCode).toBe(404);
    expect(
      (await admin.query('SELECT document_json FROM project_drafts WHERE project_id=$1', [copyId]))
        .rows,
    ).toEqual([{ document_json: document }]);
  }, 60_000);

  it.each(['electronics', 'robotics'])(
    'copies the exact free %s document with its inline program',
    async (moduleKey) => {
      const f = await fixture(1);
      const [learner] = f.seats;
      await allowPrivateCopies(f.actor.account_id, f.classId, learner!.id);
      const projectId = await f.project(learner!.principal, moduleKey, 'active', f.classId);
      const provider = createApiModuleRegistry().get(moduleKey)!.provider!;
      const initial = provider.createEmptyProject();
      const document = provider.validate(
        moduleKey === 'electronics'
          ? {
              ...(initial as object),
              components: [
                {
                  id: 'program-board',
                  kind: 'visual',
                  componentTypeId: 'arduino-uno',
                  variantId: 'arduino-uno',
                  position: { x: 100, y: 100 },
                  value: 0,
                  stateProperties: {
                    arduinoCodeMode: 'text',
                    arduinoSource: 'void setup() {}\nvoid loop() {}\n',
                  },
                },
              ],
            }
          : initial,
      );
      if (!document.ok) throw new Error('portable project fixture must validate');
      await admin.query('UPDATE project_drafts SET document_json=$2::jsonb WHERE project_id=$1', [
        projectId,
        JSON.stringify(document.payload),
      ]);
      const url = privateCopyUrl(f.classId, learner!.id, projectId);
      const cookie = `asa_session=${f.teacherToken}`;
      const capability = await inject(api, {
        method: 'GET',
        url: `${url}?kind=free&revision=1`,
        headers: { cookie },
      });
      expect(capability.json()).toEqual({ canCopy: true });
      const copied = await inject(api, {
        method: 'POST',
        url,
        headers: { cookie, 'idempotency-key': randomUUID() },
        payload: { kind: 'free', revision: 1 },
      });
      expect(copied.statusCode, copied.body).toBe(201);
      const copyId = copied.json().projectId as string;
      expect(copyId).not.toEqual(projectId);
      const reloaded = await inject(api, {
        method: 'GET',
        url: `/api/projects/${copyId}`,
        headers: { cookie },
      });
      expect(reloaded.statusCode, reloaded.body).toBe(200);
      expect(reloaded.json()).toMatchObject({
        project: { id: copyId, privateClassroomCopy: true, moduleKey },
        draft: { document: document.payload },
      });
    },
    60_000,
  );

  it('resolves the latest saved submission of the visible project and keeps removed seats read-only', async () => {
    const f = await fixture(2);
    const [learner, peer] = f.seats;
    const issued = await f.assign([learner!.id]);
    const started = await f.start(issued.run, learner);
    const reviewUrl = (classroomId = f.classId, seatId = learner!.id) =>
      `/api/classrooms/${classroomId}/observation/learners/${seatId}/projects/${started.projectId}/review`;
    const teacherCookie = `asa_session=${f.teacherToken}`;
    const lookup = (url = reviewUrl(), cookie = teacherCookie) =>
      inject(api, { method: 'GET', url, headers: { cookie } });
    const submit = async () => {
      const revision = (
        await admin.query('SELECT revision FROM project_drafts WHERE project_id=$1', [
          started.projectId,
        ])
      ).rows[0].revision;
      const submission = (
        await runtime.query(
          'SELECT * FROM learning_origin_project_submission_create($1,$2,$3,$4)',
          [learner!.principal, started.projectId, randomUUID(), revision],
        )
      ).rows[0];
      expect(submission.result_code).toBe('ok');
      return submission;
    };
    expect((await lookup()).statusCode).toBe(404);
    const first = await submit();
    const opened = await lookup();
    expect(opened.statusCode, opened.body).toBe(200);
    expect(opened.json()).toEqual({
      assignmentId: issued.assignment,
      activityRunId: issued.run,
      attemptId: started.attemptId,
      submissionId: first.submission_id,
      projectVersionId: first.project_version_id,
      canReview: true,
    });
    const otherClass = await f.createClass();
    for (const url of [reviewUrl(otherClass), reviewUrl(f.classId, peer!.id)]) {
      expect((await lookup(url)).statusCode).toBe(404);
    }
    expect((await lookup(reviewUrl(), `asa_student_session=${learner!.token}`)).statusCode).toBe(
      401,
    );
    expect(
      (
        await runtime.query(
          "SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,'changes_requested',NULL,'Доработать','Уточнение',NULL,$5)",
          [f.actor.account_id, f.actor.principal_id, f.classId, started.attemptId, randomUUID()],
        )
      ).rows[0].result_code,
    ).toBe('ok');
    const next = await f.start(issued.run, learner);
    expect(next.attemptId).not.toEqual(started.attemptId);
    expect((await lookup()).json()).toEqual(opened.json());

    await admin.query('UPDATE project_drafts SET document_json=$2::jsonb WHERE project_id=$1', [
      started.projectId,
      JSON.stringify({
        ...createEmptyThreeDDocument(),
        nodes: [createThreeDNode('box', 'next-model')],
      }),
    ]);
    const latest = await submit();
    expect((await lookup()).json()).toMatchObject({
      assignmentId: issued.assignment,
      activityRunId: issued.run,
      attemptId: next.attemptId,
      submissionId: latest.submission_id,
      projectVersionId: latest.project_version_id,
    });
    await allowPrivateCopies(f.actor.account_id, f.classId, learner!.id);
    const journal = () => lookup(`/api/classrooms/${f.classId}/gradebook`);
    const exact = (attemptId = started.attemptId, classroomId = f.classId) =>
      lookup(`/api/classrooms/${classroomId}/attempts/${attemptId}/submission`);
    const sourceDraft = async () =>
      (await admin.query('SELECT * FROM project_drafts WHERE project_id=$1', [started.projectId]))
        .rows[0];
    const journalBefore = await journal();
    expect(journalBefore.statusCode, journalBefore.body).toBe(200);
    const draftBefore = await sourceDraft();
    const exactBefore = await exact();
    expect(exactBefore.statusCode, exactBefore.body).toBe(200);
    expect(exactBefore.json()).toMatchObject({
      projectId: started.projectId,
      submissionId: first.submission_id,
      projectVersionId: first.project_version_id,
    });
    expect((await exact(started.attemptId, otherClass)).statusCode).toBe(404);
    const copyPinned = (projectVersionId = first.project_version_id) =>
      inject(api, {
        method: 'POST',
        url: privateCopyUrl(f.classId, learner!.id, started.projectId),
        headers: { cookie: teacherCookie, 'idempotency-key': randomUUID() },
        payload: {
          kind: 'submission',
          attemptId: started.attemptId,
          submissionId: first.submission_id,
          projectVersionId,
        },
      });
    expect((await copyPinned(latest.project_version_id)).statusCode).toBe(404);
    const pinnedCopy = await copyPinned();
    expect(pinnedCopy.statusCode, pinnedCopy.body).toBe(201);
    const comparison = (
      await admin.query(
        `SELECT draft.document_json=shown.document_json AS exact,
              draft.document_json<>latest.document_json AS different_from_latest
         FROM project_drafts draft
         JOIN project_versions shown ON shown.id=$2
         JOIN project_versions latest ON latest.id=$3
        WHERE draft.project_id=$1`,
        [pinnedCopy.json().projectId, first.project_version_id, latest.project_version_id],
      )
    ).rows[0];
    expect(comparison).toEqual({ exact: true, different_from_latest: true });
    expect(await sourceDraft()).toEqual(draftBefore);
    expect((await journal()).json()).toEqual(journalBefore.json());
    expect((await exact()).json()).toEqual(exactBefore.json());
    await expect(
      admin.query("UPDATE projects SET status='archived' WHERE id=$1", [started.projectId]),
    ).rejects.toThrow('learning_work_protected');
    const setClassStatus = (status: 'active' | 'archived') =>
      read('classroom_management_set_status', [f.actor.account_id, f.classId, status]);
    expect(await setClassStatus('archived')).toBe(true);
    const archived = await lookup();
    expect(archived.statusCode, archived.body).toBe(200);
    expect(archived.json()).toMatchObject({ canReview: false, attemptId: next.attemptId });
    expect((await exact()).json()).toEqual(exactBefore.json());
    expect((await copyPinned()).statusCode).toBe(404);
    expect(await setClassStatus('active')).toBe(true);

    expect(
      await read('classroom_management_remove_seat', [f.actor.account_id, f.classId, learner!.id]),
    ).toBe(true);
    expect((await lookup()).statusCode).toBe(404);
    const history = await inject(api, {
      method: 'GET',
      url: `/api/classrooms/${f.classId}/attempts/${next.attemptId}/submission`,
      headers: { cookie: teacherCookie },
    });
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json()).toMatchObject({ submissionId: latest.submission_id });
    expect((await copyPinned()).statusCode).toBe(404);
  });

  it('withdraws only the unlinked class from a shared school learner and the activity author', async () => {
    const author = await fixture(0);
    const pupil = await fixture(0);
    const second = await author.createClass();
    const a = await author.seat(author.classId, pupil.actor.account_id);
    const b = await author.seat(second, pupil.actor.account_id);
    await author.complete((await author.assign([a.id])).run, a);
    await author.complete((await author.assign([b.id], second)).run, b, second);
    const rating = (owner: typeof author) =>
      read('public.personal_rating_read', [
        'account',
        owner.actor.account_id,
        owner.actor.principal_id,
        hashSessionToken(owner.teacherToken),
      ]);
    expect(await rating(pupil)).toMatchObject({ value: 200, points: { learning: 200 } });
    expect(await rating(author)).toMatchObject({ value: 50, points: { teaching: 50 } });

    // Keep the Account and A links to this same learner active. The school-wide
    // learner id must not retain B's credit after B's own link is revoked.
    const removed = await admin.query(
      `UPDATE learner_identity_links b SET status='inactive',disabled_at=now()
       WHERE b.seat_id=$1 AND b.status='active'
         AND EXISTS (SELECT 1 FROM learner_identity_links a WHERE a.seat_id=$2
           AND a.learner_identity_id=b.learner_identity_id AND a.status='active')
         AND EXISTS (SELECT 1 FROM learner_identity_links owner WHERE owner.account_id=$3
           AND owner.learner_identity_id=b.learner_identity_id AND owner.status='active')`,
      [b.id, a.id, pupil.actor.account_id],
    );
    expect(removed.rowCount).toBe(1);
    expect(await rating(pupil)).toMatchObject({
      value: 100,
      points: { learning: 100 },
      history: [{ reason: 'withdrawn', delta: -100 }, { delta: 100 }, { delta: 100 }],
    });
    expect(await rating(author)).toMatchObject({
      value: 25,
      points: { teaching: 25 },
      history: [{ reason: 'withdrawn', delta: -25 }, { delta: 25 }, { delta: 25 }],
    });
  }, 60_000);

  it('rejects out-of-audience modern work; preserves whole-class legacy work and stable submission counts after corrections/withdrawal', async () => {
    const f = await fixture(3),
      [a, b, outside] = f.seats;
    const issued = await f.assign([a!.id, b!.id]);
    const points = async (kind: 'seat' | 'account') => {
      const args =
        kind === 'seat'
          ? ['seat', a!.id, a!.principal, hashSessionToken(a!.token)]
          : ['account', f.actor.account_id, f.actor.principal_id, hashSessionToken(f.teacherToken)];
      return (
        await runtime.query('SELECT public.personal_rating_read($1,$2,$3,$4) AS rating', args)
      ).rows[0].rating;
    };
    expect((await points('account')).value).toBe(0);
    expect((await points('seat')).value).toBe(0);
    const ghost = await f.project(outside!.principal);
    // The production trigger forbids creating this out-of-audience state.
    // Preserve the guard and prove no work or counts appear after rejection.
    await expect(
      admin.query(
        'INSERT INTO classroom_assignment_work(tenant_id,assignment_id,seat_id,project_id,submitted_at) VALUES($1,$2,$3,$4,now())',
        [f.teacher.tenantId, issued.assignment, outside!.id, ghost],
      ),
    ).rejects.toThrow(/learning direct assignment unavailable/);
    expect((await f.summary()).totals).toMatchObject({
      assigned: 2,
      submitted: 0,
      waiting: 0,
      notSubmitted: 2,
    });
    const { started, reviewed } = await f.complete(issued.run, a!);
    expect(await points('account')).toMatchObject({
      value: 25,
      points: { teaching: 25, learning: 0 },
    });
    const earned = await points('seat');
    expect(earned).toMatchObject({
      value: 100,
      points: { learning: 100, projects: 0, teaching: 0 },
    });
    expect(await points('seat')).toEqual(earned);
    expect((await f.summary()).totals).toMatchObject({
      assigned: 2,
      submitted: 1,
      waiting: 0,
      notSubmitted: 1,
    });
    const correction = (
      await runtime.query(
        "SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,'changes_requested',NULL,'Доработать','Уточнение',$5,$6)",
        [
          f.actor.account_id,
          f.actor.principal_id,
          f.classId,
          started.attemptId,
          reviewed.assessment_result_id,
          randomUUID(),
        ],
      )
    ).rows[0];
    expect(correction.result_code).toBe('ok');
    expect(await points('account')).toMatchObject({
      value: 0,
      history: [{ reason: 'withdrawn', delta: -25 }, { delta: 25 }],
    });
    const corrected = await points('seat');
    expect(corrected).toMatchObject({
      value: 0,
      history: [{ reason: 'withdrawn', delta: -100 }, { delta: 100 }],
    });
    expect(await points('seat')).toEqual(corrected);
    const revisionWork = await f.start(issued.run);
    expect(revisionWork.attemptId).not.toBe(started.attemptId);
    expect(
      (
        await admin.query('SELECT state FROM learning_attempts WHERE id=$1', [
          revisionWork.attemptId,
        ])
      ).rows[0].state,
    ).toBe('in_progress');
    expect((await f.summary()).totals).toMatchObject({
      assigned: 2,
      submitted: 1,
      waiting: 0,
      notSubmitted: 1,
    });
    expect(await f.withdraw(started.participationId)).toBe('ok');
    expect((await f.summary()).totals).toMatchObject({
      assigned: 1,
      submitted: 0,
      waiting: 0,
      notSubmitted: 1,
    });
    const otherParticipation = (
      await admin.query(
        "SELECT participation.id FROM activity_participations participation JOIN learner_identity_links link ON link.learner_identity_id=participation.learner_identity_id WHERE participation.activity_run_id=$1 AND link.seat_id=$2 AND link.link_kind='student_seat'",
        [issued.run, b!.id],
      )
    ).rows[0].id;
    expect(await f.withdraw(otherParticipation)).toBe('ok');
    expect((await f.summary()).totals).toMatchObject({
      assigned: 0,
      submitted: 0,
      waiting: 0,
      notSubmitted: 0,
    });
    const authored = (
      await admin.query(
        "INSERT INTO teacher_assignments(tenant_id,owner_principal_id,title,brief,module_key,visibility) VALUES($1,$2,'Legacy','Build','three-d','private') RETURNING id",
        [f.teacher.tenantId, f.actor.principal_id],
      )
    ).rows[0].id;
    const legacy = (
      await admin.query(
        "INSERT INTO classroom_assignments(tenant_id,classroom_id,assignment_id,status,created_by) VALUES($1,$2,$3,'open',$4) RETURNING id",
        [f.teacher.tenantId, f.classId, authored, f.teacher.teacherId],
      )
    ).rows[0].id;
    await admin.query(
      'INSERT INTO classroom_assignment_work(tenant_id,assignment_id,seat_id,project_id,submitted_at) VALUES($1,$2,$3,$4,now())',
      [f.teacher.tenantId, legacy, outside!.id, ghost],
    );
    expect((await f.summary()).totals).toMatchObject({
      assigned: 3,
      submitted: 1,
      waiting: 1,
      notSubmitted: 2,
    });
  }, 60_000);

  it('counts active/archived supported projects without assignments, applies filters/pages and never leaks denied content', async () => {
    const f = await fixture(),
      a = f.seats[0]!;
    const ids = [];
    for (let i = 0; i < 55; i++) {
      const id = await f.project(a.principal, ['three-d', 'electronics', 'blocks'][i % 3]);
      await admin.query(
        'UPDATE project_drafts SET updated_at=$2::timestamptz WHERE project_id=$1',
        [id, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()],
      );
      ids.push(id);
    }
    const archived = await f.project(a.principal, 'blocks', 'archived');
    await f.project(a.principal, 'chess');
    await f.project(a.principal, 'electronics', 'trashed');
    expect((await f.summary()).totals).toMatchObject({
      works: 56,
      assigned: 0,
      submitted: 0,
      notSubmitted: 0,
    });
    const first = await f.projects({ limit: 50 });
    expect(first.total).toBe(55);
    expect(first.nextOffset).toBe(50);
    expect(first.items.map((p) => p.id)).toEqual(ids.slice(5).reverse());
    const second = await f.projects({ limit: 50, offset: 50 });
    expect(second.items.map((p) => p.id)).toEqual(ids.slice(0, 5).reverse());
    expect(second.nextOffset).toBeNull();
    expect(
      (await f.projects({ archive: true, module: 'blocks' })).items.some((p) => p.id === archived),
    ).toBe(true);
    expect((await f.projects({ search: ids[17] })).items.map((p) => p.id)).toEqual([ids[17]]);
    expect((await f.projects({ assignment: 'assigned' })).items).toEqual([]);
    expect((await f.projects({ learner: f.seats[1]!.id })).items).toEqual([]);
    const accountId = randomUUID(),
      principal = randomUUID();
    await admin.query(
      "INSERT INTO accounts(id,email,password_hash,birth_date,country) VALUES($1,$2,'test','2000-01-01','RU')",
      [accountId, `${accountId}@test.local`],
    );
    await admin.query("INSERT INTO principals(id,kind,account_id) VALUES($1,'account',$2)", [
      principal,
      accountId,
    ]);
    const linked = await f.seat(f.classId, accountId);
    const outsider = await fixture(0);
    const hidden = await f.project(principal, 'three-d', 'active', null, outsider.teacher.tenantId);
    const denied = await f.projects();
    expect(denied.hidden).toBe(1);
    expect(JSON.stringify(denied)).not.toContain(hidden);
    await admin.query(
      "INSERT INTO classroom_activity_events(tenant_id,classroom_id,seat_id,actor_principal_id,action,project_id,project_title) VALUES($1,$2,$3,$4,'project.saved',$5,'PRIVATE SECRET TITLE')",
      [f.teacher.tenantId, f.classId, linked.id, principal, hidden],
    );
    expect(JSON.stringify(await f.history())).not.toContain('PRIVATE SECRET TITLE');
    expect(
      await read('classroom_observation_projects', [
        outsider.actor.principal_id,
        f.classId,
        null,
        null,
        null,
        null,
        true,
        0,
        50,
      ]),
    ).toBeNull();
    expect(
      await read('classroom_observation_summary', [
        f.actor.principal_id,
        [f.classId, outsider.classId],
      ]),
    ).toBeNull();
    await expect(
      runtime.query('SELECT * FROM classroom_observation_obligations($1)', [f.classId]),
    ).rejects.toMatchObject({ code: '42501' });
  }, 60_000);

  it('deduplicates shared Account work across classes, uses active canonical links despite stale account_id and ends revoked authority', async () => {
    const f = await fixture(0),
      accountId = randomUUID(),
      principal = randomUUID();
    await admin.query(
      "INSERT INTO accounts(id,email,password_hash,birth_date,country) VALUES($1,$2,'test','2000-01-01','RU')",
      [accountId, `${accountId}@test.local`],
    );
    await admin.query("INSERT INTO principals(id,kind,account_id) VALUES($1,'account',$2)", [
      principal,
      accountId,
    ]);
    const second = await f.createClass(),
      a = await f.seat(f.classId, accountId),
      b = await f.seat(second, accountId);
    const shared = await f.project(principal);
    await admin.query('UPDATE classroom_student_seats SET account_id=NULL WHERE id=$1', [a.id]);
    expect(await read('classroom_participant_prepare', [principal, [f.classId]])).toBe(true);
    expect(await read('classroom_participant_profile', [principal, f.classId, a.id])).toMatchObject(
      { assignedCount: 0, submittedCount: 0 },
    );
    await admin.query(
      "INSERT INTO product_analytics_events(actor_kind,account_id,principal_id,event_type,outcome,auth_method,ip_address) VALUES('account',$1,$2,'auth.login','succeeded','password','127.0.0.1')",
      [accountId, principal],
    );
    expect((await f.history('access')).items).toEqual([
      expect.objectContaining({ action: 'asa.signed_in', seatId: a.id, byTeacher: false }),
    ]);
    const linkedLogin = async () =>
      (
        await read<{ student: { lastLoginAt: string | null } }>('classroom_participant_profile', [
          f.actor.principal_id,
          f.classId,
          a.id,
        ])
      ).student.lastLoginAt;
    const event = await admin.query<{ occurred_at: Date }>(
      "SELECT max(occurred_at) occurred_at FROM product_analytics_events WHERE principal_id=$1 AND event_type='auth.login'",
      [principal],
    );
    const loginTime = event.rows[0]!.occurred_at.getTime();
    expect(Date.parse((await linkedLogin())!)).toBe(loginTime);
    const summary = await f.summary([f.classId, second]);
    expect(summary.items.map((i) => i.works)).toEqual([1, 1]);
    expect(summary.totals.works).toBe(1);
    expect(
      (
        await read<{ metrics: { totalWorks: number } }>('classroom_participant_profile', [
          f.actor.principal_id,
          f.classId,
          a.id,
        ])
      ).metrics.totalWorks,
    ).toBe(1);
    expect((await f.summary()).totals.works).toBe(1);
    await admin.query(
      "UPDATE learner_identity_links SET status='inactive',disabled_at=now() WHERE account_id=$1 AND link_kind='account'",
      [accountId],
    );
    expect((await f.summary([f.classId, second])).totals.works).toBe(0);
    const seatLogin = await admin.query<{ created_at: Date }>(
      'SELECT max(created_at) created_at FROM classroom_student_sessions WHERE seat_id=$1',
      [a.id],
    );
    expect(Date.parse((await linkedLogin())!)).toBe(seatLogin.rows[0]!.created_at.getTime());
    expect(await read('classroom_participant_profile', [principal, f.classId, a.id])).toBeNull();
    // Revoking the Account link never removes the Seat's independent projects.
    await f.project(b.principal);
    expect((await f.summary([f.classId, second])).totals.works).toBe(1);
    expect((await admin.query('SELECT id FROM projects WHERE id=$1', [shared])).rows).toHaveLength(
      1,
    );
  }, 30_000);

  it('merges genuine access/edit events with actor provenance, stable cursor/date filters and no host metadata or invented exits', async () => {
    const f = await fixture(),
      a = f.seats[0]!,
      work = await f.project(a.principal);
    const none = await f.history();
    expect(none.items).toEqual([]); // updated_at is not a sign-in or edit event.
    await runtime.query('SELECT analytics_record_admission_v2($1,$2,$3,$4,true,$5::jsonb,now())', [
      randomUUID(),
      randomUUID(),
      a.id,
      f.classId,
      JSON.stringify({ address: '127.0.0.1', networkKind: 'unknown' }),
    ]);
    await runtime.query('SELECT classroom_student_session_revoke($1)', [hashSessionToken(a.token)]);
    await runtime.query('SELECT analytics_record_admission_v2($1,$2,$3,$4,false,$5::jsonb,now())', [
      randomUUID(),
      randomUUID(),
      a.id,
      f.classId,
      JSON.stringify({ address: '127.0.0.1', networkKind: 'unknown' }),
    ]);
    await admin.query(
      'UPDATE project_drafts SET document_json=$2::jsonb,updated_by_principal_id=$3 WHERE project_id=$1',
      [work, JSON.stringify({ value: 1 }), a.principal],
    );
    await admin.query(
      'UPDATE project_drafts SET document_json=$2::jsonb,updated_by_principal_id=$3 WHERE project_id=$1',
      [work, JSON.stringify({ value: 2 }), f.actor.principal_id],
    );
    const history = await f.history();
    expect(history.items.filter((e) => e.action === 'seat.signed_in')).toHaveLength(1);
    expect(history.items.filter((e) => e.action === 'seat.signed_out')).toHaveLength(1);
    expect(
      history.items
        .filter((e) => e.action === 'project.saved')
        .map((e) => e.byTeacher)
        .sort(),
    ).toEqual([false, true]);
    for (const secret of ['127.0.0.1', 'token', 'password', 'email', 'address', 'networkKind'])
      expect(JSON.stringify(history)).not.toContain(secret);
    expect((await f.history('access')).items.every((e) => e.projectId === null)).toBe(true);
    expect((await f.history('projects')).items.every((e) => e.projectId === work)).toBe(true);
    expect((await f.history('all', null, f.seats[1]!.id)).items).toEqual([]);
    // Equal timestamps still page exactly by source-qualified id, not only time.
    for (let i = 0; i < 55; i++)
      await admin.query(
        "INSERT INTO classroom_activity_events(tenant_id,classroom_id,seat_id,actor_principal_id,action,occurred_at) VALUES($1,$2,$3,$4,'seat.signed_in','2026-10-01T12:00:00Z')",
        [f.teacher.tenantId, f.classId, a.id, a.principal],
      );
    const first = await f.history(),
      second = await f.history('all', first.nextCursor);
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).not.toBeNull();
    expect(new Set([...first.items, ...second.items].map((e) => e.id)).size).toBe(
      first.items.length + second.items.length,
    );
    const dateFiltered = await read<ObservationHistoryPage>('classroom_observation_history', [
      f.actor.principal_id,
      f.classId,
      null,
      'all',
      '2026-10-01T00:00:00Z',
      '2026-10-02T00:00:00Z',
      null,
      null,
    ]);
    expect(dateFiltered.items).toHaveLength(50);
    const outsider = await fixture(0);
    expect(
      await read('classroom_observation_history', [
        outsider.actor.principal_id,
        f.classId,
        null,
        'all',
        null,
        null,
        null,
        null,
      ]),
    ).toBeNull();
  }, 60_000);

  it('counts named-audience theory as a completion obligation without manufacturing projects or pending review', async () => {
    const f = await fixture(),
      a = f.seats[0]!;
    const theory = await seedProfileTheory(admin, f.teacher, f.classId, [a.id]);
    expect((await f.summary()).totals).toMatchObject({
      assigned: 1,
      works: 0,
      submitted: 0,
      waiting: 0,
      notSubmitted: 1,
    });
    await admin.query(
      'INSERT INTO classroom_course_lesson_progress(tenant_id,run_id,lesson_id,seat_id) VALUES($1,$2,$3,$4)',
      [f.teacher.tenantId, theory.courseRunId, theory.lessonId, a.id],
    );
    expect((await f.summary()).totals).toMatchObject({
      assigned: 1,
      works: 0,
      submitted: 1,
      waiting: 0,
      notSubmitted: 0,
    });
    await f.assign([a.id]);
    const compatibility = await inject(api, {
      method: 'GET',
      url: `/api/classrooms/${f.classId}/students/${a.id}`,
      headers: { cookie: `asa_session=${f.teacherToken}` },
    });
    expect(compatibility.statusCode, compatibility.body).toBe(200);
    expect(compatibility.json()).toMatchObject({
      submittedCount: 1,
      awaitingReview: 0,
      student: { assignedCount: 2, submittedCount: 1, awaitingReview: 0 },
    });
    expect((await f.summary()).totals).toMatchObject({
      assigned: 2,
      submitted: 1,
      waiting: 0,
      notSubmitted: 0,
    });
  }, 30_000);
});
