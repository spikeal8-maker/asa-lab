import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { expect, it } from 'vitest';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { hashSessionToken } from '../../contexts/identity/domain/session-token';
import { seedTeacher } from './helpers';
import { profileTeacherIdentity } from './classroom-profile-fixture';
import type { ClassroomGalleryPage } from '../../apps/web/src/classroom-observation-api';

async function seed(db: PGlite) {
  const client = {
    async query(sql: string, params?: unknown[]) {
      if (params?.length) return db.query(sql, params);
      const rows = await db.exec(sql);
      return { rows: rows.at(-1)?.rows ?? [] };
    },
    release() {},
  };
  const pool = { ...client, connect: async () => client } as unknown as pg.Pool;
  await applyPlan(client, planMigrations('migrations'));
  const teacher = await seedTeacher(pool, 'gallery');
  const actor = await profileTeacherIdentity(pool, teacher);
  const other = await profileTeacherIdentity(pool, await seedTeacher(pool, 'outsider'));
  async function room(title: string, student: string) {
    const id = randomUUID();
    await db.query(
      'INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by) VALUES($1,$2,$3,$4,$5,$6)',
      [id, teacher.tenantId, teacher.schoolId, teacher.periodId, title, teacher.teacherId],
    );
    await db.query(
      "INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role) VALUES($1,$2,$3,$4,'owner')",
      [teacher.tenantId, id, teacher.teacherId, actor.account_id],
    );
    const seat = (
      await db.query<{ id: string }>(
        'SELECT id FROM classroom_management_add_seat($1,$2,$3,$4,true)',
        [actor.account_id, id, student, randomUUID().replaceAll('-', '').slice(0, 8)],
      )
    ).rows[0]!.id;
    await db.query("UPDATE classroom_student_seats SET status='active' WHERE id=$1", [seat]);
    await db.query('SELECT classroom_participant_prepare($1,$2)', [actor.principal_id, [id]]);
    const author = (
      await db.query<{ id: string }>('SELECT id FROM principals WHERE seat_id=$1', [seat])
    ).rows[0]!.id;
    return { id, seat, author };
  }
  async function work(
    r: Awaited<ReturnType<typeof room>>,
    title: string,
    status = 'active',
    moduleKey = 'electronics',
  ) {
    const id = randomUUID();
    await db.query(
      "INSERT INTO projects(id,tenant_id,project_scope,module_key,title,status,owner_principal_id) VALUES($1,$2,'personal',$6,$3,$4,$5)",
      [id, teacher.tenantId, title, status, r.author, moduleKey],
    );
    await db.query(
      "INSERT INTO project_drafts(project_id,tenant_id,document_json,updated_by_principal_id) VALUES($1,$2,'{}',$3)",
      [id, teacher.tenantId, r.author],
    );
    return id;
  }
  const one = await room('Лаборатория 1', 'Мария');
  const two = await room('Лаборатория 2', 'Антон');
  const first = await work(one, 'Робот');
  const second = await work(two, 'Датчик');
  await work(two, 'Старая работа', 'archived');
  await db.query(
    "UPDATE classroom_memberships SET member_role='co_teacher' WHERE classroom_id=$1",
    [two.id],
  );
  const gallery = async (
    opts: {
      group?: string;
      room?: string;
      sort?: string;
      search?: string;
      archive?: boolean;
      offset?: number;
      actor?: string;
      module?: string;
      assignment?: string;
    } = {},
  ) =>
    (
      await db.query<{ v: ClassroomGalleryPage | null }>(
        'SELECT classroom_project_gallery($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS v',
        [
          opts.actor ?? actor.principal_id,
          opts.room ?? null,
          opts.group ?? 'all',
          opts.module ?? null,
          opts.search ?? null,
          opts.assignment ?? null,
          opts.archive ?? false,
          opts.sort ?? 'updated',
          opts.offset ?? 0,
          30,
        ],
      )
    ).rows[0]!.v;
  return { actor, other, one, two, first, second, gallery, work, teacher };
}
it('scopes the cross-class gallery, orders before paging and checks permission again on refresh', async () => {
  const db = new PGlite();
  try {
    const f = await seed(db);
    // Exercise the real planner with unrelated projects. Count actual calls
    // inside one transaction instead of asserting machine-dependent latency.
    await db.query(
      `INSERT INTO projects(id,tenant_id,project_scope,module_key,title,status,owner_principal_id)
       SELECT gen_random_uuid(),$1,'personal','electronics','Посторонний','active',$2
       FROM generate_series(1,180)`,
      [f.teacher.tenantId, f.other.principal_id],
    );
    await db.exec("ANALYZE; BEGIN; SET LOCAL track_functions='all'; SET LOCAL ROLE asalab_app");
    expect(await f.gallery()).toMatchObject({ total: 2 });
    await db.exec('RESET ROLE');
    const visits = await db.query<{ calls: number }>(
      "SELECT calls::integer FROM pg_stat_xact_user_functions WHERE funcid='public.project_context_for_principal(uuid,uuid)'::regprocedure",
    );
    expect(visits.rows).toEqual([{ calls: 2 }]);
    await db.exec('COMMIT');
    await db.exec('SET ROLE asalab_app');
    const profile = async (actor: string) =>
      (
        await db.query<{ v: { student: { lastLoginAt: string | null } } | null }>(
          'SELECT classroom_participant_profile($1,$2,$3) AS v',
          [actor, f.one.id, f.one.seat],
        )
      ).rows[0]!.v;
    expect((await profile(f.actor.principal_id))?.student.lastLoginAt).toBeNull();
    await db.exec('RESET ROLE');
    const cred = await db.query<{ version: number }>(
      `INSERT INTO classroom_seat_credentials(seat_id,credential_hash,version,last_request_id,issued_by_account_id)
         VALUES($1,$2,1,$3,$4)
         ON CONFLICT (seat_id) DO UPDATE SET credential_hash=excluded.credential_hash,
           version=classroom_seat_credentials.version+1,last_request_id=excluded.last_request_id
         RETURNING version`,
      [f.one.seat, hashSessionToken(randomUUID()), randomUUID(), f.actor.account_id],
    );
    const start = (
      await db.query<{ created_at: Date }>(
        "INSERT INTO classroom_student_sessions(seat_id,token_hash,expires_at,credential_version) VALUES($1,$2,now()+interval '1 day',$3) RETURNING created_at",
        [f.one.seat, hashSessionToken(randomUUID()), cred.rows[0]!.version],
      )
    ).rows[0]!.created_at;
    await db.exec('SET ROLE asalab_app');
    expect(Date.parse((await profile(f.actor.principal_id))!.student.lastLoginAt!)).toBe(
      start.getTime(),
    );
    expect(await profile(f.other.principal_id)).toBeNull();
    expect(await f.gallery({ actor: f.one.author })).toBeNull();
    expect(await f.gallery({ actor: f.other.principal_id, room: f.one.id })).toBeNull();
    expect(await f.gallery({ room: randomUUID() })).toBeNull();
    expect(await f.gallery({ sort: 'title' })).toMatchObject({
      total: 2,
      items: [
        {
          id: f.second,
          seatId: f.two.seat,
          student: 'Антон',
          classroomTitle: 'Лаборатория 2',
          classroomId: f.two.id,
          assigned: false,
        },
        { id: f.first, seatId: f.one.seat },
      ],
    });
    await db.exec('RESET ROLE');
    const custom = randomUUID();
    await db.query(
      "INSERT INTO classroom_custom_avatars(id,classroom_id,title,data_url,secret,created_by) VALUES($1,$2,'Сова','data:image/png;base64,AAAA',true,$3)",
      [custom, f.one.id, f.actor.principal_id],
    );
    await db.query('INSERT INTO classroom_custom_avatar_choices(seat_id,avatar_id) VALUES($1,$2)', [
      f.one.seat,
      custom,
    ]);
    await db.exec('SET ROLE asalab_app');
    const classAvatar = async () => (await f.gallery({ room: f.one.id }))?.items[0]?.avatarUrl;
    expect(await classAvatar()).toBeNull();
    await expect(
      db.query('SELECT public.classroom_work_avatar($1,$2)', [f.one.id, f.one.seat]),
    ).rejects.toMatchObject({ code: '42501' });
    await db.exec('RESET ROLE');
    await db.query('INSERT INTO classroom_custom_avatar_grants(seat_id,avatar_id) VALUES($1,$2)', [
      f.one.seat,
      custom,
    ]);
    await db.exec('SET ROLE asalab_app');
    const url =
      '/api/classrooms/' +
      f.one.id +
      '/participants/' +
      f.one.seat +
      '/avatars/' +
      custom +
      '/image';
    expect(await classAvatar()).toBe(url);
    const single = await db.query<{ v: ClassroomGalleryPage }>(
      'SELECT classroom_observation_projects($1,$2,null,null,null,null,false,0,30) AS v',
      [f.actor.principal_id, f.one.id],
    );
    expect(single.rows[0]?.v.items[0]?.avatarUrl).toBe(url);
    expect((await f.gallery({ room: f.two.id }))?.items[0]?.avatarUrl).toBeNull();
    const count = async () => (await f.gallery({ room: f.one.id }))?.items[0]?.usage?.openCount;
    expect(await count()).toBeNull();
    const opened = async (actor: string, id: string) =>
      db.query('SELECT record_project_editor_open($1,$2,$3)', [actor, f.first, id]);
    const openId = randomUUID();
    await opened(f.actor.principal_id, randomUUID());
    await opened(f.two.author, randomUUID());
    expect(await count()).toBeNull();
    await opened(f.one.author, openId);
    await opened(f.one.author, openId);
    expect(await count()).toBe(1);
    await opened(f.one.author, randomUUID());
    expect(await count()).toBe(2);
    await expect(db.query('SELECT * FROM classroom_project_editor_opens')).rejects.toMatchObject({
      code: '42501',
    });
    expect((await f.gallery({ sort: 'opens' }))?.items[0]?.id).toBe(f.first);
    expect(await f.gallery({ search: 'Мар' })).toMatchObject({
      total: 1,
      items: [{ id: f.first }],
    });
    expect(await f.gallery({ group: 'shared', archive: true })).toMatchObject({ total: 2 });
    expect(await f.gallery({ group: 'own', sort: 'time' })).toMatchObject({
      total: 1,
      items: [{ id: f.first }],
    });
    expect(await f.gallery({ module: 'blocks' })).toMatchObject({ total: 0 });
    expect(await f.gallery({ assignment: 'assigned' })).toMatchObject({ total: 0 });
    await db.exec('RESET ROLE');
    const s = [randomUUID(), randomUUID(), randomUUID()];
    for (const session of s.slice(0, 2))
      await db.query(
        "INSERT INTO product_module_sessions(id,actor_kind,principal_id,seat_id,tenant_id,project_id,module_key,network_kind) VALUES($1,'student',$2,$3,$4,$5,'electronics','unknown')",
        [session, f.one.author, f.one.seat, f.teacher.tenantId, f.first],
      );
    await db.query(
      "INSERT INTO product_module_sessions(id,actor_kind,account_id,principal_id,tenant_id,project_id,module_key,network_kind) VALUES($1,'account',$2,$3,$4,$5,'electronics','unknown')",
      [s[2], f.actor.account_id, f.actor.principal_id, f.teacher.tenantId, f.first],
    );
    await db.query(
      "INSERT INTO product_module_activity_slices(session_id,started_at,ended_at,active_seconds) VALUES($1,'2026-01-01T10:00:00Z','2026-01-01T10:01:00Z',60),($2,'2026-01-01T10:00:30Z','2026-01-01T10:01:30Z',60),($3,'2026-01-01T10:05:00Z','2026-01-01T10:06:00Z',60)",
      s,
    );
    await db.exec('SET ROLE asalab_app');
    expect((await f.gallery({ sort: 'time' }))?.items[0]).toMatchObject({
      id: f.first,
      usage: { activeSeconds: 90, openCount: 2 },
    });
    await db.exec('RESET ROLE');
    await db.query("UPDATE classrooms SET status='archived',archived_at=now() WHERE id=$1", [
      f.two.id,
    ]);
    for (let i = 0; i < 30; i++) await f.work(f.one, 'A' + String(i).padStart(2, '0'));
    await db.exec('SET ROLE asalab_app');
    expect(await f.gallery({ group: 'archived' })).toMatchObject({
      total: 1,
      items: [{ classroomArchived: true, id: f.second }],
    });
    const page1 = await f.gallery({ sort: 'title' });
    const page2 = await f.gallery({ sort: 'title', offset: 30 });
    expect(page1?.nextOffset).toBe(30);
    expect(page2?.nextOffset).toBeNull();
    expect(new Set([...page1!.items, ...page2!.items].map((w) => w.id)).size).toBe(32);
    await db.exec('RESET ROLE');
    // A readable personal project can be linked to two seats. Select the matching
    // seat before deduplicating, including when it belongs to the archive.
    for (const [room, name] of [
      [f.one, 'Даша'],
      [f.two, 'Дарья'],
    ] as const) {
      const linked = await db.query<{ id: string }>(
        `INSERT INTO classroom_student_seats(tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,safe_mode,status,created_by,account_id)
        VALUES($1,$2,$3,$4,$4,true,'active',$5,$6) RETURNING id`,
        [
          f.teacher.tenantId,
          room.id,
          name,
          'acc:' + f.actor.account_id.replaceAll('-', '').slice(0, 20),
          f.teacher.teacherId,
          f.actor.account_id,
        ],
      );
      await db.query("INSERT INTO principals(kind,seat_id) VALUES('student_seat',$1)", [
        linked.rows[0]!.id,
      ]);
      await db.query('SELECT classroom_participant_prepare($1,$2)', [
        f.actor.principal_id,
        [room.id],
      ]);
    }
    const shared = await f.work({ ...f.one, author: f.actor.principal_id }, 'Мост');
    await db.exec('SET ROLE asalab_app');
    expect(await f.gallery({ search: 'Мост' })).toMatchObject({
      total: 1,
      items: [{ id: shared, classroomId: f.one.id }],
    });
    expect(await f.gallery({ search: 'Дарья' })).toMatchObject({
      total: 1,
      items: [{ id: shared, classroomId: f.two.id }],
    });
    await db.exec('RESET ROLE');
    await db.query('DELETE FROM classroom_memberships WHERE classroom_id=$1', [f.two.id]);
    await db.exec('SET ROLE asalab_app');
    expect(await f.gallery({ room: f.two.id })).toBeNull();
    expect(await f.gallery({ archive: true, sort: 'opens' })).toMatchObject({ total: 32 });
  } finally {
    await db.close();
  }
}, 90000);

it('counts one editor visit across idle restarts and sums only active author time in all five editors', async () => {
  const db = new PGlite();
  try {
    const f = await seed(db);
    for (const moduleKey of ['electronics', 'three-d', 'cad', 'blocks', 'robotics']) {
      const title = 'Проверка ' + moduleKey;
      const projectId = await f.work(f.one, title, 'active', moduleKey);
      const visitId = randomUUID();
      const sessionId = randomUUID();
      await db.exec('SET ROLE asalab_app');
      const opened = (actor: string, id: string) =>
        db.query('SELECT record_project_editor_open($1,$2,$3)', [actor, projectId, id]);
      await opened(f.actor.principal_id, randomUUID());
      await opened(f.one.author, visitId);
      await opened(f.one.author, visitId);
      const start = (session: string) =>
        db.query(
          "SELECT analytics_start_module_session($1,'student',NULL,$2,$3,NULL,$4,$5,NULL,'unknown',NULL)",
          [session, f.one.author, f.one.seat, moduleKey, projectId],
        );
      await start(sessionId);
      await db.exec('RESET ROLE');
      // Reproduce a normal observed interval without waiting for wall time in CI.
      await db.query(
        "UPDATE product_module_sessions SET started_at=now()-interval '12 seconds',last_seen_at=now()-interval '12 seconds' WHERE id=$1",
        [sessionId],
      );
      await db.exec('SET ROLE asalab_app');
      const close = async (id: string) =>
        (
          await db.query<{ seconds: number }>(
            "SELECT analytics_touch_module_session($1,'student',NULL,$2,true) AS seconds",
            [id, f.one.author],
          )
        ).rows[0]!.seconds;
      const seconds = await close(sessionId);
      expect(seconds).toBeGreaterThanOrEqual(12);
      expect(await close(sessionId)).toBe(0);
      const resume = randomUUID();
      await start(resume);
      await db.exec('RESET ROLE');
      await db.query(
        "UPDATE product_module_sessions SET last_seen_at=now()-interval '3 minutes' WHERE id=$1",
        [resume],
      );
      await db.exec('SET ROLE asalab_app');
      expect(await close(resume)).toBe(0);
      const usage = { openCount: 1, activeSeconds: seconds };
      expect(await f.gallery({ room: f.one.id, search: title })).toMatchObject({
        total: 1,
        items: [{ id: projectId, moduleKey, usage }],
      });
      await db.exec('RESET ROLE');
      const card = await db.query<{ v: unknown }>('SELECT project_card_usage($1,$2,$3) AS v', [
        projectId,
        f.teacher.tenantId,
        f.one.author,
      ]);
      expect(card.rows[0]?.v).toEqual(usage);

      // A quick reopen must not discard the final <5 s. Keep the two
      // measured ranges separate so overlap merging remains observable.
      const quick = randomUUID();
      await db.exec('SET ROLE asalab_app');
      await opened(f.one.author, randomUUID());
      await start(quick);
      await db.exec('RESET ROLE');
      await db.query(
        "UPDATE product_module_activity_slices SET started_at=started_at-interval '60 seconds',ended_at=ended_at-interval '60 seconds' WHERE session_id=$1",
        [sessionId],
      );
      await db.query(
        "UPDATE product_module_sessions SET started_at=now()-interval '2.5 seconds',last_seen_at=now()-interval '2.5 seconds' WHERE id=$1",
        [quick],
      );
      await db.exec('SET ROLE asalab_app');
      const quickSeconds = await close(quick);
      expect(quickSeconds).toBeGreaterThanOrEqual(2);
      const updated = await f.gallery({ room: f.one.id, search: title });
      expect(updated?.items[0]?.usage?.openCount).toBe(2);
      expect(updated?.items[0]?.usage?.activeSeconds).toBeGreaterThanOrEqual(
        seconds + quickSeconds,
      );
      await db.exec('RESET ROLE');
    }
  } finally {
    await db.close();
  }
}, 90000);
