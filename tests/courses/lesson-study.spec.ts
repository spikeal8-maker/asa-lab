import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { hashSessionToken } from '../../contexts/identity/dist/index.js';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTestApp, inject, type NestApp } from '../portal/app';
import { seedTeacher, testAdminPool, testAppPool, type SeededTeacher } from '../portal/helpers';
import { acquireLearningSubmissionSuiteLock } from './learning-submission-suite-lock';

interface Actor {
  seed: SeededTeacher;
  principalId: string;
  accountId: string;
  cookie: string;
}
let admin: pg.Pool;
let runtime: pg.Pool;
let api: NestApp;
let owner: Actor;
let foreign: Actor;
let releaseSubmissionSuiteLock: (() => Promise<void>) | undefined;
async function actor(label: string): Promise<Actor> {
  const seed = await seedTeacher(admin, label);
  const identity = (
    await admin.query(
      'SELECT principal_id,account_id FROM legacy_user_account_links WHERE tenant_id=$1 AND user_id=$2',
      [seed.tenantId, seed.teacherId],
    )
  ).rows[0];
  const login = await inject(api, {
    method: 'POST',
    url: '/api/auth/login',
    payload: { workspace: seed.workspace, email: seed.email, password: seed.password },
  });
  expect(login.statusCode, login.body).toBe(200);
  const token = login.cookies.find((cookie) => cookie.name === 'asa_session')?.value;
  expect(token).toBeTruthy();
  return {
    seed,
    principalId: identity.principal_id,
    accountId: identity.account_id,
    cookie: 'asa_session=' + token,
  };
}

// The isolated SQL suite uses the compiled API. Substitute only S3 transport,
// keeping the same descriptors, database authorization and image renderer.
const objects = new Map<string, Buffer>();
beforeAll(async () => {
  const fromApi = createRequire(new URL('../../apps/api/dist/app.factory.js', import.meta.url));
  const sdk = fromApi('@aws-sdk/client-s3');
  vi.stubEnv('ASA_OBJECT_STORAGE_ENDPOINT', 'http://127.0.0.1');
  for (const name of ['REGION', 'BUCKET', 'ACCESS_KEY', 'SECRET_KEY'])
    vi.stubEnv('ASA_OBJECT_STORAGE_' + name, 'test-only');
  vi.stubEnv('ASA_OBJECT_STORAGE_FORCE_PATH_STYLE', 'true');
  vi.spyOn(sdk.S3Client.prototype, 'send').mockImplementation(async (...args: unknown[]) => {
    const command = args[0] as { input: { Key: string; Body?: Buffer } };
    const { Key, Body } = command.input;
    if (Body) {
      objects.set(Key, Body);
      return {};
    }
    const saved = objects.get(Key);
    if (!saved) throw Object.assign(new Error('missing'), { $metadata: { httpStatusCode: 404 } });
    return { ContentLength: saved.length, Body: Readable.from([saved]) };
  });
  // Other existing suites temporarily install submission triggers. Use their
  // established coordination for the non-empty academic-history regression.
  releaseSubmissionSuiteLock = await acquireLearningSubmissionSuiteLock();
  admin = testAdminPool();
  runtime = testAppPool();
  const role = (
    await runtime.query(
      'SELECT current_user AS name, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user',
    )
  ).rows[0];
  expect(role).toEqual({ name: 'asalab_app', rolsuper: false, rolbypassrls: false });
  api = await buildTestApp(runtime);
  owner = await actor('lesson-study-owner');
  foreign = await actor('lesson-study-foreign');
}, 90_000);

afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  try {
    if (api) await api.close();
    else await runtime?.end();
    await admin?.end();
  } finally {
    await releaseSubmissionSuiteLock?.();
  }
});

async function seat(actor: Actor, classroomId: string) {
  return (
    await admin.query(
      `INSERT INTO classroom_student_seats
         (tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,safe_mode,status,created_by)
       VALUES($1,$2,'Ученик',$3,$3,true,'active',$4) RETURNING id`,
      [
        actor.seed.tenantId,
        classroomId,
        'read-' + randomUUID().replaceAll('-', '').slice(0, 20),
        actor.seed.teacherId,
      ],
    )
  ).rows[0].id as string;
}

async function loginSeat(teacher: Actor, seatId: string) {
  const token = randomUUID().replaceAll('-', '').repeat(2);
  const hash = hashSessionToken(token);
  await admin.query(
    'INSERT INTO classroom_seat_credentials(seat_id,credential_hash,version,last_request_id,issued_by_account_id) VALUES($1,$2,1,$3,$4)',
    [seatId, hash, randomUUID(), teacher.accountId],
  );
  await admin.query(
    "INSERT INTO classroom_student_sessions(seat_id,token_hash,expires_at,credential_version) VALUES($1,$2,now()+interval '1 hour',1)",
    [seatId, hash],
  );
  return 'asa_student_session=' + token;
}

async function setupClass(actor: Actor) {
  const classroomId = (
    await admin.query(
      `INSERT INTO classrooms(tenant_id,school_id,academic_period_id,title,created_by)
       VALUES($1,$2,$3,'Изучение материалов',$4) RETURNING id`,
      [actor.seed.tenantId, actor.seed.schoolId, actor.seed.periodId, actor.seed.teacherId],
    )
  ).rows[0].id as string;
  await admin.query(
    `INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role)
     VALUES($1,$2,$3,$4,'owner')`,
    [actor.seed.tenantId, classroomId, actor.seed.teacherId, actor.accountId],
  );
  const seatId = await seat(actor, classroomId);
  return { classroomId, seatId };
}

describe('Материал без ответа и отчёт урока', () => {
  it('выдаёт выбранному участнику один раз, отделяет чтение от открытия и проверяет аудиторию', async () => {
    const { classroomId, seatId } = await setupClass(owner);
    const other = await seat(owner, classroomId);
    const url = '/api/classrooms/' + classroomId + '/study-material';
    const payload = {
      title: 'Изучите датчик',
      instructions: 'Прочтите схему и найдите питание.',
      requestKey: randomUUID(),
      learnerIds: [seatId],
      timeZone: 'Europe/Moscow',
    };
    const send = (
      data: Omit<typeof payload, 'learnerIds'> & { learnerIds?: string[] | undefined } = payload,
    ) => inject(api, { method: 'POST', url, headers: { cookie: owner.cookie }, payload: data });
    const [first, replay] = await Promise.all([send(), send()]);
    expect(first.statusCode, first.body).toBe(201);
    expect(replay.json()).toEqual(first.json());
    const { courseId, runId } = first.json();
    expect(courseId).toBeTruthy();
    expect((await send({ ...payload, title: 'Другая тема' })).statusCode).toBe(409);
    const legacy = await runtime.query(
      'SELECT * FROM issue_study_material($1,$2,$3,$4,$5,$6,NULL,$7,$8)',
      [
        owner.principalId,
        owner.seed.tenantId,
        classroomId,
        payload.title,
        payload.instructions,
        payload.learnerIds,
        payload.timeZone,
        payload.requestKey,
      ],
    );
    expect(legacy.rows[0]).toMatchObject({ result_code: 'ok', course_id: courseId, run_id: runId });
    const report = (actor: Actor) =>
      inject(api, {
        method: 'GET',
        url: '/api/classrooms/' + classroomId + '/course-runs/' + runId + '/study',
        headers: { cookie: actor.cookie },
      });
    const initial = await report(owner);
    expect(initial.statusCode, initial.body).toBe(200);
    const { items } = initial.json();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      seatId,
      firstOpened: null,
      activeSeconds: 0,
      completedAt: null,
    });
    expect((await report(foreign)).json().items).toEqual([]);
    const lesson = items[0].lessonId;
    const session = randomUUID();
    const record = async (id: string, seq: number, seconds = 0, videos: unknown[] = []) =>
      (
        await runtime.query('SELECT lesson_study_record($1,NULL,$2,$3,$4,$5,$6,$7) AS data', [
          id,
          runId,
          lesson,
          session,
          seq,
          seconds,
          JSON.stringify(videos),
        ])
      ).rows[0].data;
    expect(await record(other, 0)).toBeNull();
    // A stale denormalized account_id must not grant access without a live identity link.
    await admin.query('UPDATE classroom_student_seats SET account_id=$1 WHERE id=$2', [
      foreign.accountId,
      seatId,
    ]);
    const denied = await inject(api, {
      method: 'POST',
      url: '/api/class-join/account/course-runs/' + runId + '/lessons/' + lesson + '/study',
      headers: { cookie: foreign.cookie },
      payload: { session, seq: 0, seconds: 0, videos: [] },
    });
    expect(denied.statusCode, denied.body).toBe(404);
    const helpUrl = '/api/class-join/me/course-runs/' + runId + '/lessons/' + lesson + '/help';
    const deniedHelp = await inject(api, {
      method: 'PUT',
      url: helpUrl.replace('/me/', '/account/'),
      headers: { cookie: foreign.cookie },
      payload: { requested: true, revision: 0 },
    });
    expect(deniedHelp.statusCode, deniedHelp.body).toBe(404);
    await admin.query('UPDATE classroom_student_seats SET account_id=NULL WHERE id=$1', [seatId]);
    const headers = { cookie: await loginSeat(owner, seatId) };
    const hand = (requested: boolean, revision: number) =>
      inject(api, { method: 'PUT', url: helpUrl, headers, payload: { requested, revision } });
    const resolve = (teacher: Actor, revision: number) =>
      inject(api, {
        method: 'PUT',
        url:
          '/api/classrooms/' +
          classroomId +
          '/course-runs/' +
          runId +
          '/lessons/' +
          lesson +
          '/help/' +
          seatId,
        headers: { cookie: teacher.cookie },
        payload: { revision },
      });
    const status = () => inject(api, { method: 'GET', url: helpUrl, headers });
    const empty = await status();
    expect(empty.statusCode, empty.body).toBe(200);
    expect(empty.json()).toEqual({ status: 'none', revision: 0 });
    expect(
      (
        await inject(api, {
          method: 'PUT',
          url: helpUrl,
          headers,
          payload: { requested: true, revision: 0, message: 'private' },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await inject(api, {
          method: 'PUT',
          url: helpUrl.replace(lesson, randomUUID()),
          headers,
          payload: { requested: true, revision: 0 },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await runtime.query(
          "SELECT lesson_help_command($1,NULL,NULL,NULL,$2,$3,'request',0) AS denial",
          [other, runId, lesson],
        )
      ).rows[0].denial,
    ).toBeNull();
    const asked = await hand(true, 0);
    expect(asked.statusCode, asked.body).toBe(200);
    expect(asked.json()).toEqual({ status: 'requested', revision: 1 });
    expect((await report(owner)).json().items[0]).toMatchObject({
      firstOpened: null,
      completedAt: null,
      help: { status: 'requested', revision: 1, canResolve: true },
    });
    expect((await resolve(foreign, 1)).statusCode).toBe(404);
    expect((await hand(false, 1)).json()).toEqual({ status: 'withdrawn', revision: 2 });
    expect((await report(owner)).json().items[0].help).toBeNull();
    expect((await hand(true, 2)).json()).toEqual({ status: 'requested', revision: 3 });
    expect((await resolve(owner, 1)).statusCode).toBe(409);
    expect((await resolve(owner, 3)).json()).toEqual({ status: 'resolved', revision: 4 });
    expect((await status()).json()).toEqual({ status: 'resolved', revision: 4 });
    await expect(runtime.query('SELECT * FROM lesson_help')).rejects.toMatchObject({
      code: '42501',
    });
    expect(await record(seatId, 0)).toEqual({ writable: true, positions: {} });
    await admin.query(
      "UPDATE lesson_study SET last_seen=now()-interval '20 seconds' WHERE lesson_id=$1",
      [lesson],
    );
    await record(seatId, 1, 15);
    await record(seatId, 1, 15);
    const read = (await report(owner)).json().items[0];
    expect(read.firstOpened).toBeTruthy();
    expect(read.activeSeconds).toBe(15);
    expect(read.completedAt).toBeNull();
    await runtime.query('SELECT * FROM classroom_course_material_progress_set($1,$2,$3,true)', [
      seatId,
      runId,
      lesson,
    ]);
    expect((await report(owner)).json().items[0].completedAt).toBeTruthy();
    const bad = await send({ ...payload, requestKey: randomUUID(), learnerIds: [randomUUID()] });
    expect(bad.statusCode, bad.body).toBe(409);
    expect(
      (await admin.query('SELECT id FROM courses WHERE owner_principal_id=$1', [owner.principalId]))
        .rows,
    ).toHaveLength(1);
    const whole = await send({
      ...payload,
      requestKey: randomUUID(),
      learnerIds: undefined,
    });
    expect(whole.statusCode, whole.body).toBe(201);
    expect(
      (
        await runtime.query('SELECT * FROM lesson_study_report($1,$2,$3)', [
          owner.accountId,
          classroomId,
          whole.json().runId,
        ])
      ).rows,
    ).toHaveLength(2);
  }, 60000);

  it('показывает выбранному ученику и его аккаунту одну версию с медиа, остальные не получают доступ', async () => {
    const { classroomId, seatId } = await setupClass(owner);
    const other = await seat(owner, classroomId);
    const title = 'Видеоурок по электронике';
    const blocks = [
      { type: 'heading', text: 'Разметка' },
      { type: 'paragraph', text: '<article><h1>Электроника</h1></article>' },
      {
        type: 'link',
        text: 'Видео',
        href: 'https://rutube.ru/video/0123456789abcdef0123456789abcdef/',
      },
    ];
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    // Minimal DB fixture to verify immutable MP4 bytes and per-viewer authorization.
    const movie = Buffer.from(
      '000000206674797069736f6d0000020069736f6d69736f32617663316d703431',
      'hex',
    );
    const publish = async (teacher: Actor, media: boolean) => {
      const headers = { cookie: teacher.cookie };
      const url = '/api/learning/activities';
      const created = await inject(api, {
        method: 'POST',
        url,
        headers,
        payload: {
          requestId: randomUUID(),
          kind: 'manual',
          title,
          blocks,
          visibility: 'private',
          resultMode: 'ungraded',
          policies: {
            attemptPolicy: null,
            resultSelectionPolicy: null,
            completionPolicy: null,
            latePolicy: null,
            assessmentPolicy: null,
            feedbackReleasePolicy: null,
          },
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const activity = created.json().id;
      if (media) {
        const uploaded = await inject(api, {
          method: 'PUT',
          url: url + '/' + activity + '/draft-task-image',
          headers,
          payload: {
            expectedRevision: 1,
            imageDataUrl: 'data:image/png;base64,' + image.toString('base64'),
          },
        });
        expect(uploaded.statusCode, uploaded.body).toBe(200);
        const stored = await admin.query(
          "SELECT octet_length(bytes) AS length,content_hash FROM learning_activity_draft_media WHERE activity_id=$1 AND role='task-image'",
          [activity],
        );
        expect(stored.rows[0]).toMatchObject({
          length: 58,
          content_hash: uploaded.json().contentHash,
        });
        expect(Array.from(objects.values())).toContainEqual(image);
        const file = await runtime.query(
          "SELECT * FROM learning_activity_draft_task_file_set($1,$2,$3,2,$4,'video.mp4','video/mp4')",
          [teacher.principalId, teacher.seed.tenantId, activity, movie],
        );
        expect(file.rows[0].result_code).toBe('ok');
      }
      const published = await inject(api, {
        method: 'POST',
        url: url + '/' + activity + '/publish',
        headers,
        payload: { requestId: randomUUID(), expectedRevision: media ? 3 : 1 },
      });
      expect(published.statusCode, published.body).toBe(201);
      return published.json().id as string;
    };
    const materialVersionId = await publish(owner, true);
    const otherVersion = await publish(owner, false);
    const foreignVersion = await publish(foreign, false);
    const payload = {
      title,
      materialVersionId,
      learnerIds: [seatId],
      timeZone: 'Europe/Moscow',
      requestKey: randomUUID(),
    };
    const send = (overrides: Record<string, unknown> = {}) =>
      inject(api, {
        method: 'POST',
        url: '/api/classrooms/' + classroomId + '/study-material',
        headers: { cookie: owner.cookie },
        payload: { ...payload, ...overrides },
      });
    expect((await send({ materialVersionId: 'draft' })).statusCode).toBe(400);
    expect((await send({ instructions: 'Отдельный текст' })).statusCode).toBe(400);
    const denied = await send({ materialVersionId: foreignVersion });
    expect(denied.statusCode, denied.body).toBe(409);
    expect(denied.json().error.code).toBe('material_unavailable');
    const [issued, retry] = await Promise.all([send(), send({ instructions: '' })]);
    expect(issued.statusCode, issued.body).toBe(201);
    expect(retry.json()).toEqual(issued.json());
    const conflict = await send({ materialVersionId: otherVersion });
    expect(conflict.statusCode, conflict.body).toBe(409);
    expect(conflict.json().error.code).toBe('request_conflict');
    const { runId } = issued.json();
    const get = (url: string, cookie: string) =>
      inject(api, { method: 'GET', url, headers: { cookie } });
    const seatCookie = await loginSeat(owner, seatId);
    const otherCookie = await loginSeat(owner, other);
    const list = '/api/class-join/me/course-runs';
    const inbox = await get(list, seatCookie);
    expect(inbox.statusCode, inbox.body).toBe(200);
    expect(inbox.json().items).toHaveLength(1);
    const lesson = inbox.json().items[0].sections[0].lessons[0];
    expect(lesson).toMatchObject({
      kind: 'material',
      title,
      blocks: [
        { type: 'manual-material', id: 'reading', learningActivityVersionId: materialVersionId },
      ],
    });
    expect((await get(list, otherCookie)).json().items).toEqual([]);
    const path =
      '/api/class-join/course-runs/' + runId + '/lessons/' + lesson.id + '/materials/reading';
    const allowed = async (cookie: string) => {
      const material = await get(path, cookie);
      expect(material.statusCode, material.body).toBe(200);
      expect(material.json()).toMatchObject({
        source: { kind: 'published', id: materialVersionId },
        title,
        blocks: [...blocks, { type: 'image' }, { type: 'file', name: 'video.mp4' }],
      });
      for (const [index, bytes, mime] of [
        [3, image, 'image/png'],
        [4, movie, 'video/mp4'],
      ] as const) {
        const url = material.json().blocks[index].src;
        const response = await get(url, cookie);
        expect(response.statusCode).toBe(200);
        expect(response.headers['content-type']).toBe(mime);
        expect(response.rawPayload).toEqual(bytes);
        expect((await get(url, otherCookie)).statusCode).toBe(404);
      }
    };
    await allowed(seatCookie);
    expect((await get(path, otherCookie)).statusCode).toBe(404);
    await admin.query('UPDATE classroom_student_seats SET account_id=$1 WHERE id=$2', [
      foreign.accountId,
      seatId,
    ]);
    expect((await get(path, foreign.cookie)).statusCode).toBe(404);
    await admin.query(
      `INSERT INTO learner_identity_links
        (id,tenant_id,school_id,learner_identity_id,link_kind,account_id)
       SELECT gen_random_uuid(),tenant_id,school_id,learner_identity_id,'account',$1
       FROM learner_identity_links WHERE seat_id=$2 AND link_kind='student_seat' AND status='active'`,
      [foreign.accountId, seatId],
    );
    const linked = await get('/api/class-join/account/course-runs', foreign.cookie);
    expect(linked.statusCode, linked.body).toBe(200);
    expect(linked.json().items).toContainEqual(expect.objectContaining({ id: runId }));
    await allowed(foreign.cookie);
  }, 60000);

  it('объединяет отрезки повторного просмотра без зачёта перемотки и отвергает старую вкладку', async () => {
    const { classroomId, seatId } = await setupClass(owner);
    const principal = owner.principalId;
    const course = (
      await runtime.query(
        "SELECT * FROM course_save_v2($1,$2,NULL,'Кинематика',NULL,NULL,'private',NULL,$3)",
        [principal, owner.seed.tenantId, randomUUID()],
      )
    ).rows[0].id;
    const section = (
      await admin.query('SELECT id FROM course_sections WHERE course_id=$1', [course])
    ).rows[0].id;
    const block = {
      type: 'file',
      id: 'film',
      url: 'https://rutube.ru/video/0123456789abcdef0123456789abcdef/',
      label: 'Рычаг',
    };
    const saved = await runtime.query(
      "SELECT course_lesson_save_v3($1,$2,$3,NULL,'Кинематика',NULL,$4::jsonb,'material',NULL,5,NULL) AS id",
      [principal, course, section, JSON.stringify([block])],
    );
    expect(saved.rows[0].id).toBeTruthy();
    const pub = await runtime.query(
      'SELECT * FROM course_publish_v4($1,$2,course_draft_revision($1,$2),$3)',
      [principal, course, randomUUID()],
    );
    expect(pub.rows[0].result_code).toBe('ok');
    const run = (
      await runtime.query(
        "SELECT * FROM classroom_course_run_assign_v4($1,$2,$3,NULL,1,'whole_class','{}',$4,'Europe/Moscow')",
        [principal, classroomId, course, randomUUID()],
      )
    ).rows[0].run_id;
    const lesson = (
      await admin.query('SELECT id FROM classroom_course_run_lessons WHERE run_id=$1', [run])
    ).rows[0].id;
    const first = randomUUID(),
      second = randomUUID();
    const record = async (session: string, seq: number, ranges: number[][] = [], seconds = seq) => {
      const videos = ranges.length
        ? [
            {
              blockId: 'film',
              provider: 'rutube',
              durationSeconds: 80,
              positionSeconds: ranges.at(-1)?.[1],
              ranges,
            },
          ]
        : [];
      return (
        await runtime.query('SELECT lesson_study_record($1,NULL,$2,$3,$4,$5,$6,$7) AS data', [
          seatId,
          run,
          lesson,
          session,
          seq,
          seconds,
          JSON.stringify(videos),
        ])
      ).rows[0].data;
    };
    await record(first, 0);
    const early = await record(first, 1, [[0, 80]], 0);
    expect(early.positions).toEqual({});
    await admin.query(
      "UPDATE lesson_study SET last_seen=now()-interval '15 seconds' WHERE lesson_id=$1",
      [lesson],
    );
    await record(
      first,
      2,
      [
        [0, 10],
        [30, 45],
      ],
      15,
    );
    expect((await record(second, 0)).positions.film.positionSeconds).toBe(45);
    expect((await record(first, 2, [[0, 80]])).writable).toBe(false);
    await admin.query(
      "UPDATE lesson_study SET last_seen=now()-interval '2 seconds' WHERE lesson_id=$1",
      [lesson],
    );
    await record(second, 1, [
      [4, 12],
      [31, 32],
    ]);
    await record(second, 1, [[0, 80]]);
    const report = await runtime.query('SELECT * FROM lesson_study_report($1,$2,$3)', [
      owner.accountId,
      classroomId,
      run,
    ]);
    expect(report.rows[0]).toMatchObject({
      completed_at: null,
      videos: [{ blockId: 'film', watchedSeconds: 27, durationSeconds: 80 }],
    });
    await expect(runtime.query('SELECT * FROM lesson_study_video')).rejects.toMatchObject({
      code: '42501',
    });
  }, 60000);
  it('в отчёте различает две выдачи одной практики внутри урока', async () => {
    const { classroomId, seatId } = await setupClass(owner);
    const teacher = owner.principalId;
    const tenant = owner.seed.tenantId;
    const student = (
      await admin.query('SELECT principal_id FROM student_seat_principal($1)', [seatId])
    ).rows[0].principal_id;
    const draft = await runtime.query(
      "SELECT * FROM learning_activity_create($1,$2,'school','private','essay','Краткий ответ','Поясните решение','graded',10,$3::jsonb,NULL,NULL,NULL,NULL,$4,NULL::jsonb,NULL::jsonb)",
      [
        teacher,
        tenant,
        JSON.stringify({
          attemptPolicy: { maxAttempts: 1 },
          resultSelectionPolicy: { mode: 'latest_accepted' },
          completionPolicy: { mode: 'accepted' },
          latePolicy: { mode: 'allow_mark_late' },
          assessmentPolicy: { mode: 'manual' },
          feedbackReleasePolicy: { mode: 'after_review' },
        }),
        randomUUID(),
      ],
    );
    const version = (
      await runtime.query('SELECT * FROM learning_activity_publish($1,$2,$3,1,$4)', [
        teacher,
        tenant,
        draft.rows[0].activity_id,
        randomUUID(),
      ])
    ).rows[0].activity_version_id;
    const course = (
      await runtime.query(
        "SELECT * FROM course_save_v2($1,$2,NULL,'Практики',NULL,NULL,'private',NULL,$3)",
        [teacher, tenant, randomUUID()],
      )
    ).rows[0].id;
    const section = (
      await admin.query('SELECT id FROM course_sections WHERE course_id=$1', [course])
    ).rows[0].id;
    const blocks = ['a', 'b'].map((id) => ({
      id,
      type: 'activity',
      learningActivityVersionId: version,
    }));
    await runtime.query(
      "SELECT course_lesson_save_v3($1,$2,$3,NULL,'Задачи',NULL,$4::jsonb,'material',NULL,5,NULL)",
      [teacher, course, section, JSON.stringify(blocks)],
    );
    await runtime.query('SELECT * FROM course_publish_v4($1,$2,course_draft_revision($1,$2),$3)', [
      teacher,
      course,
      randomUUID(),
    ]);
    const run = (
      await runtime.query(
        "SELECT * FROM classroom_course_run_assign_v4($1,$2,$3,NULL,1,'whole_class','{}',$4,'Europe/Moscow')",
        [teacher, classroomId, course, randomUUID()],
      )
    ).rows[0].run_id;
    const runs = (
      await admin.query(
        'SELECT id FROM activity_runs WHERE source_course_run_id=$1 ORDER BY source_course_block_id',
        [run],
      )
    ).rows;
    expect(runs).toHaveLength(2);
    await runtime.query('SELECT learning_essay_attempt_start($1,$2,$3)', [
      student,
      runs[0].id,
      randomUUID(),
    ]);
    const result = await inject(api, {
      method: 'GET',
      url: '/api/classrooms/' + classroomId + '/course-runs/' + run + '/study',
      headers: { cookie: owner.cookie },
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json().items[0].practices).toEqual([
      { id: runs[0].id, title: 'Краткий ответ', status: 'in_progress' },
      { id: runs[1].id, title: 'Краткий ответ', status: 'not_started' },
    ]);
  }, 60000);
});
