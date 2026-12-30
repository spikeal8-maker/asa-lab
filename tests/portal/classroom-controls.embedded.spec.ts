import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { expect, it } from 'vitest';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { hashSessionToken } from '../../contexts/identity/domain/session-token';
import { seedTeacher } from './helpers';
import { profileTeacherIdentity } from './classroom-profile-fixture';

it('applies class and personal protection, weighted scores and independent cutoffs to real Seat decisions', async () => {
  const db = new PGlite();
  try {
    const client = {
      async query(sql: string, params?: unknown[]) {
        if (params?.length) return db.query(sql, params);
        const rows = await db.exec(sql);
        return { rows: rows.at(-1)?.rows ?? [] };
      },
      release() {},
    };
    const pool = { ...client, connect: async () => client } as unknown as pg.Pool;
    const plan = planMigrations('migrations');
    await applyPlan(
      client,
      plan.filter((item) => Number(item.version) < 395),
    );
    const owner = await seedTeacher(pool, 'controls');
    const actor = await profileTeacherIdentity(pool, owner);
    const other = await profileTeacherIdentity(pool, await seedTeacher(pool, 'external'));
    const tenant = owner.tenantId,
      room = randomUUID();
    await db.query(
      "INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by,safe_mode_default) VALUES($1,$2,$3,$4,'Access',$5,false)",
      [room, tenant, owner.schoolId, owner.periodId, owner.teacherId],
    );
    await db.query(
      "INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role) VALUES($1,$2,$3,$4,'owner')",
      [tenant, room, owner.teacherId, actor.account_id],
    );
    const scalar = async <T = unknown>(expression: string, args: unknown[] = []) =>
      (await db.query<{ v: T }>('SELECT ' + expression + ' AS v', args)).rows[0]!.v;
    const seat = await scalar<string>(
      "(SELECT id FROM classroom_management_add_seat($1,$2,'A','ba5c0011',false))",
      [actor.account_id, room],
    );
    await db.query("UPDATE classroom_student_seats SET status='active' WHERE id=$1", [seat]);
    const principal = await scalar<string>('(SELECT id FROM principals WHERE seat_id=$1)', [seat]);
    const session = hashSessionToken(randomUUID());
    const version = await db.query<{ version: number }>(
      `INSERT INTO classroom_seat_credentials(seat_id,credential_hash,version,last_request_id,issued_by_account_id)
         VALUES($1,$2,1,$3,$4)
         ON CONFLICT (seat_id) DO UPDATE SET credential_hash=excluded.credential_hash,
           version=classroom_seat_credentials.version+1,last_request_id=excluded.last_request_id
         RETURNING version`,
      [seat, hashSessionToken(randomUUID()), randomUUID(), actor.account_id],
    );
    await db.query(
      "INSERT INTO classroom_student_sessions(seat_id,token_hash,expires_at,credential_version) VALUES($1,$2,now()+interval '1 day',$3)",
      [seat, session, version.rows[0]!.version],
    );
    for (const module of ['robotics', 'cad']) {
      await db.query(
        "INSERT INTO projects(id,tenant_id,project_scope,module_key,title,status,owner_principal_id) VALUES($1,$2,'personal',$3,'My work','active',$4)",
        [randomUUID(), tenant, module, principal],
      );
    }
    await applyPlan(client, plan);
    const asTeacher = (safe: boolean, reset = false, account = actor.account_id) =>
      scalar('classroom_manage_protection($1,$2,$3,$4)', [account, room, safe, reset]);
    const legacy = () => scalar('classroom_legacy_protection($1,$2)', [actor.account_id, room]);
    // This predicate is private to the comment reader/writer. The runtime
    // itself has no direct execute grant. Its HTTP path is covered in PostgreSQL.
    const commentAllowed = async () => {
      await db.exec('RESET ROLE');
      try {
        return await scalar('publication_comment_allowed($1)', [principal]);
      } finally {
        await db.exec('SET ROLE asalab_app');
      }
    };
    const decisions = async () => ({
      copy: await scalar(
        "(classroom_project_admission_lock($1,$2,$3,$4,$5)->>'download')::boolean",
        [principal, tenant, room, seat, session],
      ),
      comment: await commentAllowed(),
    });
    const projects = (input: unknown, individual = false) =>
      scalar('classroom_project_policy_write($1,$2,$3,$4,$5::jsonb,$6)', [
        actor.principal_id,
        tenant,
        room,
        individual ? seat : null,
        JSON.stringify(input),
        randomUUID(),
      ]);
    const metrics = () =>
      scalar("(SELECT item FROM classroom_participant_metrics($1) WHERE item->>'seatId'=$2)", [
        room,
        seat,
      ]);
    const rating = (input: unknown) =>
      scalar("classroom_participant_write($1,$2,'settings',$3::jsonb)", [
        actor.principal_id,
        room,
        JSON.stringify(input),
      ]);
    const factors = { projects: true, grades: true, time: false, logins: false, days: false };
    const weights = { projects: 3, grades: 1, time: 1, logins: 1, days: 1 };
    const config = {
      requestId: randomUUID(),
      expectedRevision: 0,
      periodDays: 7,
      factors,
      weights,
    };
    const policy = {
      expectedVersion: 0,
      publish: false,
      download: true,
      comments: true,
      downloadMinRating: 30,
      commentsMinRating: 31,
    };
    await db.exec('SET ROLE asalab_app');
    expect(await legacy()).toBe(true);
    expect(await decisions()).toEqual({ copy: false, comment: false });
    expect(await asTeacher(false, true, other.account_id)).toBe(false);
    expect(await asTeacher(true, true)).toBe(false);
    expect(await asTeacher(false)).toBe(true);
    expect(await decisions()).toEqual({ copy: true, comment: true });
    expect(await asTeacher(true)).toBe(true);
    expect(await decisions()).toEqual({ copy: false, comment: false });
    for (const invalid of [
      { ...weights, grades: 11 },
      { ...weights, time: 0 },
      { ...weights, days: 2.5 },
      {},
      null,
    ]) {
      expect(await rating({ ...config, weights: invalid })).toMatchObject({
        error: 'invalid_settings',
      });
    }
    expect(await rating(config)).toMatchObject({ weights, revision: 1 });
    expect(await rating(config)).toMatchObject({ weights, revision: 1 });
    expect(await rating({ ...config, requestId: randomUUID() })).toMatchObject({
      error: 'revision_conflict',
    });
    await db.exec('RESET ROLE');
    expect(await metrics()).toMatchObject({
      score: 30,
      totalWorks: 2,
      rank: 1,
      sources: { logins: 1, projects: 2 },
    });
    await db.exec('SET ROLE asalab_app');
    for (const cutoff of [-1, 101, 12.5, '30', true]) {
      expect(await projects({ ...policy, downloadMinRating: cutoff })).toMatchObject({
        error: 'invalid_policy',
      });
    }
    expect(await projects(policy)).toMatchObject({
      downloadMinRating: 30,
      commentsMinRating: 31,
      version: 1,
    });
    expect(await decisions()).toEqual({ copy: true, comment: false });
    expect(
      await projects({
        ...policy,
        expectedVersion: 1,
        downloadMinRating: 31,
        commentsMinRating: 30,
      }),
    ).toMatchObject({ version: 2 });
    expect(await decisions()).toEqual({ copy: false, comment: true });
    expect(await projects(policy)).toMatchObject({ error: 'version_conflict' });
    expect(await projects({ expectedVersion: 2, publish: false, download: true })).toMatchObject({
      version: 3,
      downloadMinRating: 31,
      commentsMinRating: 30,
    });
    expect(await projects({ ...policy, expectedVersion: 3, commentsMinRating: 0 })).toMatchObject({
      version: 4,
    });
    expect(
      await rating({
        expectedRevision: 1,
        periodDays: 30,
        requestId: randomUUID(),
        factors: { ...factors, projects: false, grades: false },
      }),
    ).toMatchObject({ revision: 2, weights });
    expect(await decisions()).toEqual({ copy: false, comment: false });
    await db.exec('RESET ROLE');
    await db.query('UPDATE classroom_student_seats SET safe_mode=true WHERE id=$1', [seat]);
    await db.exec('SET ROLE asalab_app');
    expect(await asTeacher(false)).toBe(true);
    expect(await legacy()).toBe(false);
    expect(await decisions()).toEqual({ copy: false, comment: false });
    expect(await asTeacher(false, true)).toBe(true);
    expect(await decisions()).toEqual({ copy: true, comment: true });
    expect(
      await projects(
        {
          expectedVersion: 4,
          publishOverride: 'inherit',
          downloadOverride: 'deny',
          commentsOverride: 'allow',
        },
        true,
      ),
    ).toMatchObject({ version: 5 });
    expect(await decisions()).toEqual({ copy: false, comment: true });
    expect(await asTeacher(true)).toBe(true);
    expect(await decisions()).toEqual({ copy: false, comment: true });
    expect(
      await projects({
        ...policy,
        expectedVersion: 5,
        downloadMinRating: null,
        commentsMinRating: null,
      }),
    ).toMatchObject({ version: 6 });
    expect(
      await projects(
        {
          expectedVersion: 6,
          publishOverride: 'inherit',
          downloadOverride: 'inherit',
          commentsOverride: 'inherit',
        },
        true,
      ),
    ).toMatchObject({ version: 7 });
    expect(await decisions()).toEqual({ copy: true, comment: true });
    const reminders = (id: string) =>
      scalar('learning_class_reminders($1,$2,1,true,true)', [id, room]);
    expect(await reminders(other.principal_id)).toBeNull();
    expect(await reminders(actor.principal_id)).toMatchObject({
      due: true,
      overdue: true,
      revision: 2,
    });
    expect(await reminders(actor.principal_id)).toMatchObject({ error: 'revision_conflict' });
    expect(await scalar('learning_notification_sweep()')).toBe(0);
    await db.exec('RESET ROLE');
    await db.query("UPDATE classrooms SET status='archived',archived_at=now() WHERE id=$1", [room]);
    await db.exec('SET ROLE asalab_app');
    expect(await asTeacher(false, true)).toBe(false);
    expect(await reminders(actor.principal_id)).toBeNull();
    expect(await decisions()).toEqual({ copy: null, comment: false });
  } finally {
    await db.close();
  }
}, 90000);
