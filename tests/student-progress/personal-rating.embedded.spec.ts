import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { expect, it } from 'vitest';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { randomUUID } from 'node:crypto';
import { hashSessionToken } from '../../contexts/identity/domain/session-token';
import { seedProfileProjectActivity } from '../portal/classroom-profile-fixture';
import { nativeModel, ratingActor } from './personal-rating-fixture';

it('reconciles once, rolls back atomically, and restores a correction on a migrated database', async () => {
  const db = new PGlite();
  const client = {
    async query(sql: string, params?: unknown[]) {
      if (params?.length) return db.query(sql, params);
      const rows = await db.exec(sql);
      return { rows: rows.at(-1)?.rows ?? [] };
    },
    release() {},
  };
  const pool = { ...client, connect: async () => client } as unknown as pg.Pool;
  try {
    await applyPlan(client, planMigrations('migrations'));
    const actor = await ratingActor(pool);
    expect(await actor.read(pool)).toMatchObject({ value: 0, history: [] });
    const first = await actor.model(30);
    await actor.model(30);
    await db.exec('BEGIN; SET LOCAL ROLE asalab_app');
    expect(await actor.read(pool)).toMatchObject({
      value: 10,
      points: { projects: 10 },
      history: [{ delta: 10, reason: 'earned' }],
    });
    await db.exec('ROLLBACK');
    expect((await db.query('SELECT * FROM personal_rating_entries')).rows).toHaveLength(0);
    await db.exec('SET ROLE asalab_app');
    const once = await actor.read(pool);
    expect(await actor.read(pool)).toEqual(once);
    await expect(
      actor.read(pool, [...actor.args.slice(0, 3), '0'.repeat(64)]),
    ).rejects.toMatchObject({ code: 'P6S01' });
    await expect(db.query('SELECT * FROM personal_rating_entries')).rejects.toMatchObject({
      code: '42501',
    });
    await db.exec('RESET ROLE');
    await db.query(
      "UPDATE project_drafts SET revision=revision+1,document_json='{}' WHERE project_id=$1",
      [first],
    );
    expect((await actor.read(pool)).value).toBe(10);
    await db.query(
      "UPDATE project_drafts SET revision=revision+1,document_json='{}' WHERE updated_by_principal_id=$1",
      [actor.owner.principal_id],
    );
    const removed = await actor.read(pool);
    expect(removed.value).toBe(0);
    expect(removed.history[0]).toMatchObject({ delta: -10, reason: 'withdrawn' });
    expect(await actor.read(pool)).toEqual(removed);
    await checkLearning(pool);
  } finally {
    await db.close();
  }
}, 90000);

async function checkLearning(db: pg.Pool) {
  const { teacher, owner, read } = await ratingActor(db);
  const id = randomUUID(),
    hash = hashSessionToken(randomUUID());
  const query = async (sql: string, params: unknown[]) => (await db.query(sql, params)).rows[0];
  await query(
    'INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by) VALUES($1,$2,$3,$4,$5,$6)',
    [id, teacher.tenantId, teacher.schoolId, teacher.periodId, 'Rating', teacher.teacherId],
  );
  await query(
    "INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role) VALUES($1,$2,$3,$4,'owner')",
    [teacher.tenantId, id, teacher.teacherId, owner.account_id],
  );
  const seat = (
    await query("SELECT id FROM classroom_management_add_seat($1,$2,'Learner',$3,true)", [
      owner.account_id,
      id,
      randomUUID().slice(0, 8),
    ])
  ).id;
  await query("UPDATE classroom_student_seats SET status='active' WHERE id=$1", [seat]);
  await query('SELECT classroom_participant_prepare($1,$2)', [owner.principal_id, [id]]);
  const pupil = (await query('SELECT id FROM principals WHERE seat_id=$1', [seat])).id;
  await query(
    'INSERT INTO classroom_seat_credentials(seat_id,credential_hash,version,last_request_id,issued_by_account_id) VALUES($1,$2,1,$3,$4)',
    [seat, hash, randomUUID(), owner.account_id],
  );
  await query(
    "INSERT INTO classroom_student_sessions(seat_id,token_hash,expires_at,credential_version) VALUES($1,$2,now()+interval '1 hour',1)",
    [seat, hash],
  );
  const version = await seedProfileProjectActivity(db, teacher, 'Rating');
  const { classroom_assignment_id: assignment } = await query(
    "SELECT * FROM learning_direct_assignment_create($1,$2,$3,$4,NULL,'named_learners',$5::uuid[],$6)",
    [owner.principal_id, teacher.tenantId, id, version, [seat], randomUUID()],
  );
  const project = await nativeModel(db, teacher.tenantId, pupil, 41);
  await query("SELECT set_config('app.tenant_id',$1,false)", [teacher.tenantId]);
  const work = await query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
    pupil,
    seat,
    assignment,
    project,
  ]);
  expect(work.result_code).toBe('ok');
  const submit = await query(
    'SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4,2)',
    [pupil, seat, assignment, randomUUID()],
  );
  expect(submit.result_code).toBe('ok');
  const points = () => read(db, ['seat', seat, pupil, hash]);
  const review = (decision: string, prior: string | null) =>
    query("SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,$5,NULL,'Review',$6,$7,$8)", [
      owner.account_id,
      owner.principal_id,
      id,
      work.attempt_id,
      decision,
      prior ? 'Update' : null,
      prior,
      randomUUID(),
    ]);
  expect((await points()).value).toBe(0);
  expect((await read(db)).value).toBe(0);
  const accepted = await review('accepted', null);
  expect(accepted.result_code).toBe('ok');
  expect(await points()).toMatchObject({ value: 100, points: { projects: 0, learning: 100 } });
  expect(await read(db)).toMatchObject({ value: 25, points: { teaching: 25 } });
  // Compatibility attempts support a grade correction without reopening.
  // The real API test also covers changes_requested on a native work.
  const revised = await review('incomplete', accepted.assessment_result_id);
  expect(revised.result_code).toBe('ok');
  expect(await points()).toMatchObject({ value: 0, history: [{ delta: -100 }, { delta: 100 }] });
  expect(await read(db)).toMatchObject({ value: 0, history: [{ delta: -25 }, { delta: 25 }] });
  expect((await review('accepted', revised.assessment_result_id)).result_code).toBe('ok');
  expect((await points()).history[0]).toMatchObject({ delta: 100, reason: 'restored' });
  expect((await read(db)).history[0]).toMatchObject({ delta: 25, reason: 'restored' });
}
