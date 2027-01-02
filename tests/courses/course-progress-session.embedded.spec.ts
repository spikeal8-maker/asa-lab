import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { expect, it } from 'vitest';
import { ClassroomJoinController } from '../../apps/api/src/classroom-join.controller';
import {
  ActiveContextUseCase,
  createSessionToken,
  hashSessionToken,
  PgAccountDirectory,
  PgSessionStore,
  PgSessionV2Store,
} from '../../contexts/identity';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { auditDatabase } from '../../tools/capacity/course-progress/diagnostics.mjs';
import { seedTeacher } from '../portal/helpers';

type Request = Parameters<ClassroomJoinController['courseRuns']>[0];
const request = (cookies: Record<string, string>) => ({ cookies }) as Request;

it('keeps one completion across seat and linked account retries, class boundaries and revocation', async () => {
  const db = new PGlite();
  const reads: string[] = [];
  const client = {
    async query(sql: string, params?: unknown[]) {
      reads.push(sql);
      if (params?.length) return db.query(sql, params);
      const rows = await db.exec(sql);
      return { rows: rows.at(-1)?.rows ?? [] };
    },
    release() {},
  };
  const pool = { ...client, connect: async () => client } as unknown as pg.Pool;
  try {
    await applyPlan(client, planMigrations('migrations'));
    const accounts = new PgAccountDirectory(pool);
    const sessions = new PgSessionV2Store(pool);
    const context = new ActiveContextUseCase(sessions, new PgSessionStore(pool), accounts);
    const api = new ClassroomJoinController(pool, context);
    const teacher = await seedTeacher(pool, 'progress-owner');
    const { tenantId, schoolId, periodId, teacherId } = teacher;
    const owner = (await accounts.accountForUser(tenantId, teacherId))!;
    const learner = await seedTeacher(pool, 'progress-reader');
    const linked = (await accounts.accountForUser(learner.tenantId, learner.teacherId))!;
    const accountToken = createSessionToken();
    await sessions.create(
      linked.principalId,
      linked.workspaceId,
      hashSessionToken(accountToken),
      1,
    );
    const account = () => request({ asa_session: accountToken });

    async function enroll(title: string) {
      const classroom = randomUUID();
      await db.query(
        'INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by) VALUES($1,$2,$3,$4,$5,$6)',
        [classroom, tenantId, schoolId, periodId, title, teacherId],
      );
      await db.query(
        "INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role) VALUES($1,$2,$3,$4,'owner')",
        [tenantId, classroom, teacherId, owner.accountId],
      );
      const { id } = (
        await db.query<{ id: string }>(
          "SELECT id FROM classroom_management_add_seat($1,$2,'Ученик',$3,true)",
          [owner.accountId, classroom, randomUUID().slice(0, 8)],
        )
      ).rows[0]!;
      const token = createSessionToken();
      await db.query("UPDATE classroom_student_seats SET status='active' WHERE id=$1", [id]);
      await db.query(
        'INSERT INTO classroom_seat_credentials(seat_id,credential_hash,version,last_request_id,issued_by_account_id) VALUES($1,$2,1,$3,$4)',
        [id, hashSessionToken(createSessionToken()), randomUUID(), owner.accountId],
      );
      await db.query(
        "INSERT INTO classroom_student_sessions(seat_id,token_hash,expires_at,credential_version) VALUES($1,$2,now()+interval '1 hour',1)",
        [id, hashSessionToken(token)],
      );
      return { classroom, id, session: () => request({ asa_student_session: token }) };
    }

    const seat = await enroll('7А');
    const other = await enroll('7Б');
    await db.query('UPDATE classroom_student_seats SET account_id=$1 WHERE id=$2', [
      linked.accountId,
      seat.id,
    ]);
    await db.query(
      `INSERT INTO learner_identity_links(id,tenant_id,school_id,learner_identity_id,link_kind,account_id)
       SELECT gen_random_uuid(),tenant_id,school_id,learner_identity_id,'account',$1
       FROM learner_identity_links WHERE seat_id=$2 AND link_kind='student_seat' AND status='active'`,
      [linked.accountId, seat.id],
    );
    await db.exec('SET ROLE asalab_app');
    const issued = (
      await db.query<{ result_code: string; run_id: string }>(
        "SELECT * FROM issue_study_material($1,$2,$3,'Датчик','Изучите схему',$4,NULL,'Europe/Moscow',$5)",
        [owner.principalId, tenantId, seat.classroom, [seat.id], randomUUID()],
      )
    ).rows[0]!;
    expect(issued.result_code).toBe('ok');
    const run = issued.run_id;
    const read = async () =>
      (await api.courseRuns(seat.session())).items.find((item) => item.id === run)!.sections[0]!
        .lessons[0]!;
    reads.length = 0;
    const { id: lesson, completedAt } = await read();
    expect(
      reads.map((sql) =>
        sql.includes('classroom_student_session_context')
          ? 'session'
          : sql.includes('classroom_course_runs_for_seat_v2')
            ? 'lessons'
            : sql,
      ),
    ).toEqual(['session', 'lessons']);
    expect(completedAt).toBeNull();
    const session = randomUUID();
    const start = { session, seq: 0, seconds: 0, videos: [] };
    const tick = { ...start, seq: 1, seconds: 11 };
    await expect(api.seatStudy(other.session(), run, lesson, start)).rejects.toMatchObject({
      status: 404,
    });
    for (const body of [start, tick, tick, start]) {
      await expect(api.seatStudy(seat.session(), run, lesson, body)).resolves.toMatchObject({
        writable: true,
      });
    }
    await expect(api.accountStudy(account(), run, lesson, tick)).resolves.toMatchObject({
      writable: true,
    });
    const save = () =>
      api.setCourseLessonProgress(seat.session(), run, lesson, { completed: true });
    const saveAccount = () =>
      api.setAccountCourseLessonProgress(account(), run, lesson, { completed: true });

    // Each call commits independently so a retry cannot inherit the first transaction's now().
    const first = await save();
    expect(first.completedAt).toEqual(expect.any(String));
    await expect(save()).resolves.toEqual(first);
    await expect(saveAccount()).resolves.toEqual(first);
    await expect(saveAccount()).resolves.toEqual(first);
    await expect(
      api.setCourseLessonProgress(other.session(), run, lesson, { completed: true }),
    ).rejects.toMatchObject({ status: 404 });
    expect(await read()).toMatchObject(first);
    reads.length = 0;
    const fromAccount = (await api.accountCourseRuns(account())).items.find(
      (item) => item.id === run,
    );
    expect(fromAccount?.sections[0]?.lessons[0]).toMatchObject({ id: lesson, ...first });
    expect(reads.join(' ')).not.toMatch(
      /learning_canonical_evidence|learning_origin_|classroom_course_activity_occurrences/,
    );

    await db.exec('RESET ROLE');
    await db.query('UPDATE classroom_student_sessions SET revoked_at=now() WHERE seat_id=$1', [
      seat.id,
    ]);
    await db.exec('SET ROLE asalab_app');
    await sessions.revoke(hashSessionToken(accountToken));
    await expect(save()).rejects.toMatchObject({ status: 401 });
    await expect(saveAccount()).rejects.toMatchObject({ status: 401 });
    await db.exec('RESET ROLE');
    const rows = await db.query(
      'SELECT seat_id,completed_at FROM classroom_course_lesson_progress WHERE run_id=$1 AND lesson_id=$2',
      [run, lesson],
    );
    expect(rows.rows).toEqual([{ seat_id: seat.id, completed_at: new Date(first.completedAt!) }]);
    const study = await db.query(
      'SELECT seat_id,last_seq,last_seconds FROM lesson_study WHERE lesson_id=$1',
      [lesson],
    );
    expect(study.rows).toEqual([{ seat_id: seat.id, last_seq: 1, last_seconds: 11 }]);
    // PGlite has a fixed database name. Stub only that metadata, run the real aggregate.
    const reader = {
      query: (sql: string, params?: unknown[]) =>
        sql === 'SELECT current_database() AS name'
          ? Promise.resolve({ rows: [{ name: 'asa_c3000_test' }] })
          : db.query(sql, params),
    };
    await expect(
      auditDatabase(reader, {
        config: { mix: 'learning', shards: 1, users: 1 },
        fixtures: [
          { kind: 'seat', seatId: seat.id, classroomId: seat.classroom, courses: { 0: run } },
        ],
      }),
    ).resolves.toEqual({ seats: 1, targets: 1, marks: 1, completed: 1 });
  } finally {
    await db.close();
  }
}, 60000);
