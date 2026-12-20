import { createHash, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
let db: PGlite, admin: string;
const plan = planMigrations('migrations');
function client() {
  return {
    query: async (sql: string, params?: unknown[]) =>
      params?.length ? db.query(sql, params) : { rows: (await db.exec(sql)).at(-1)?.rows ?? [] },
  };
}
async function runtime<T>(sql: string, params: unknown[] = []) {
  await db.exec('SET ROLE asalab_app');
  try {
    return await db.query<T>(sql, params);
  } finally {
    await db.exec('RESET ROLE');
  }
}
async function identity(elevated = false) {
  const account = (
    await db.query<{ id: string }>(
      "INSERT INTO accounts(email,password_hash,birth_date,country) VALUES($1,'test',DATE '1990-01-01','RU') RETURNING id",
      ['search-' + randomUUID() + '@example.test'],
    )
  ).rows[0]!.id;
  const principal = (
    await db.query<{ id: string }>(
      "INSERT INTO principals(kind,account_id) VALUES('account',$1) RETURNING id",
      [account],
    )
  ).rows[0]!.id;
  if (elevated)
    await db.query(
      "INSERT INTO capability_grants(account_id,capability,state,policy_version,granted_by) VALUES($1,'platform_admin','verified','admin-stage-a-2026-08','admin')",
      [account],
    );
  return principal;
}
beforeAll(async () => {
  db = new PGlite();
  await applyPlan(client(), plan);
  if (!(await db.query("SELECT 1 FROM pg_proc WHERE proname='digest'")).rows.length)
    await db.exec(
      "CREATE FUNCTION public.digest(bytea,text) RETURNS bytea LANGUAGE sql AS 'SELECT sha256($1)'",
    );
  admin = await identity(true);
}, 60000);
afterAll(async () => db.close());

async function account() {
  const username = 'u' + randomUUID(),
    email = username + '@example.test',
    session = randomUUID().replaceAll('-', '').repeat(2);
  const row = (
    await db.query<{ account_id: string; principal_id: string }>(
      "select * from auth_register_account($1,'old password','Example',$2,'1990-01-01','RU','v1',$3,6)",
      [email, username, session],
    )
  ).rows[0]!;
  return { target: row.account_id, actor: row.principal_id, username, email, session };
}

const page = async (
  actor = admin,
  target: string | null = null,
  cursor: object | null = null,
  limit = 20,
) => {
  return (
    await runtime<{
      v: {
        items: { id: string; title: string; name: string; targetId: string }[];
        next: object | null;
      };
    }>("select crm_requests($1,$2,$3,null,null,null,$4,$5,'list') v", [
      actor,
      target ? 'account' : null,
      target,
      limit,
      cursor,
    ])
  ).rows[0]!.v;
};
it('joins the exact request, returns title only until opened and pages equal timestamps without repeats', async () => {
  const user = await account(),
    other = await account(),
    thread = randomUUID(),
    request = randomUUID();
  await db.query(
    "insert into ai_assistant_threads(id,owner_principal_id,account_id,title) values($1,$2,$3,'Моя модель')",
    [thread, user.actor, user.target],
  );
  await db.query(
    "insert into ai_assistant_messages(thread_id,owner_principal_id,account_id,request_id,role,content,ordinal) values($1,$2,$3,$4,'user','Запрос пользователя',1),($1,$2,$3,$4,'assistant','Ответ помощника',2)",
    [thread, user.actor, user.target, request],
  );
  await db.query(
    "insert into ai_usage_journal(owner_principal_id,account_id,thread_id,request_id,admitted_at,operation,requested_model,status) select $1,$2,$3,case when i=1 then $4::uuid else gen_random_uuid() end,'2026-02-01 02:00:00+00','chat','test-model','succeeded' from generate_series(1,151) as i",
    [user.actor, user.target, thread, request],
  );
  await expect(page(other.actor)).rejects.toMatchObject({ code: '42501' });
  const first = await page(),
    second = await page(admin, null, first.next);
  expect(first.items.length).toBe(20);
  expect(new Set([...first.items, ...second.items].map((i) => i.id)).size).toBe(40);
  expect(first.items[0]).toMatchObject({
    title: 'Моя модель',
    name: 'Example',
    targetId: user.target,
  });
  expect(JSON.stringify(first)).not.toContain('Запрос пользователя');
  await expect(page(admin, user.target, first.next)).rejects.toMatchObject({ code: '22023' });
  await expect(page(admin, null, first.next, 50)).rejects.toMatchObject({ code: '22023' });
  const wide = await page(admin, user.target, null, 150);
  expect(wide.items).toHaveLength(150);
  const last = await page(admin, user.target, wide.next, 150);
  expect(last.items.length).toBe(1);
  expect(last.next).toBeNull();
  const detail = async (target: string) =>
    (
      await runtime<{ v: object }>("select crm_request_read($1,'account',$2,$3,false,'open') v", [
        admin,
        target,
        request,
      ])
    ).rows[0]!.v;
  expect(await detail(other.target)).toEqual({});
  expect(await detail(user.target)).toMatchObject({
    question: 'Запрос пользователя',
    answer: 'Ответ помощника',
    title: 'Моя модель',
  });
  const history = await runtime<{ v: { items: { title: string }[] } }>(
    "select crm_content_named($1,'account',$2,null,'messages',25,null,'history') v",
    [admin, user.target],
  );
  expect(history.rows[0]!.v.items[0]?.title).toBe('Моя модель');
  await db.query('delete from ai_assistant_threads where id=$1', [thread]);
  expect(await detail(user.target)).toEqual({});
  expect((await page()).items[0]?.title).toBeNull();
});
it('shows linked and teaching classes separately and keeps student codes and unrelated classes out', async () => {
  const teacher = await account(),
    student = await account(),
    unrelated = await account();
  await db.query(
    "insert into capability_grants(account_id,capability,state,policy_version,granted_by) values ($1,'educator','verified','site-test','admin')",
    [teacher.target],
  );
  const c = (
    await db.query<{
      tenant_id: string;
      school_id: string;
      academic_period_id: string;
      user_id: string;
    }>('select * from classroom_ensure_personal_teacher($1)', [teacher.target])
  ).rows[0]!;
  const room = (
    await db.query<{ id: string }>(
      "insert into classrooms(tenant_id,school_id,academic_period_id,title,created_by) values ($1,$2,$3,'Робототехника',$4) returning id",
      [c.tenant_id, c.school_id, c.academic_period_id, c.user_id],
    )
  ).rows[0]!.id;
  await db.query(
    "insert into classroom_memberships(tenant_id,classroom_id,user_id,member_role,account_id) values ($1,$2,$3,'owner',$4)",
    [c.tenant_id, room, c.user_id, teacher.target],
  );
  const seat = (
    await db.query<{ id: string }>(
      "insert into classroom_student_seats(tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,status,created_by,account_id) values ($1,$2,'Ученик','secret-code','secret-code','active',$3,$4) returning id",
      [c.tenant_id, room, c.user_id, student.target],
    )
  ).rows[0]!.id;
  const principal = (
    await runtime<{ principal_id: string }>('select * from student_seat_principal($1)', [seat])
  ).rows[0]!.principal_id;
  await db.query(
    "insert into classroom_activity_events(tenant_id,classroom_id,seat_id,actor_principal_id,action,project_title) values ($1,$2,$3,$4,'project.saved','Светофор')",
    [c.tenant_id, room, seat, principal],
  );
  await db.query(
    "insert into ai_usage_journal(owner_principal_id,account_id,seat_id,request_id,admitted_at,operation,requested_model,status) values($1,$2,null,gen_random_uuid(),'2026-03-15 12:00+03','chat','dual','succeeded'),($3,null,$4,gen_random_uuid(),'2026-03-15 12:01+03','chat','dual','succeeded')",
    [student.actor, student.target, principal, seat],
  );
  const usage = (
    await runtime<{ v: { people: number; requests: number; models: { people: number }[] } }>(
      "select ai_usage_analytics($1,'2026-03-15','2026-03-15') v",
      [admin],
    )
  ).rows[0]!.v;
  expect(usage).toMatchObject({ people: 1, requests: 2, models: [{ people: 1 }] });
  const catalog = (
    await runtime<{ v: object }>(
      "select admin_user_catalog_v2($1,'platform',NULL,NULL,'all','all','ai_requests','desc',20,null,$2,'page') v",
      [admin, { aiFrom: '2026-03-15', aiTo: '2026-03-15', aiModel: 'dual' }],
    )
  ).rows[0]!.v;
  expect(catalog).toMatchObject({ matchedCount: 2, analytics: { people: 1 } });
  await db.query("update classroom_student_seats set avatar_key='asa-avatar-09' where id=$1", [
    seat,
  ]);
  await db.query(
    "update profiles set avatar_data_url='data:image/png;base64,iVBORw0KGgo=' where account_id=$1",
    [student.target],
  );
  expect(
    (await runtime("select crm_avatar($1,'student',$2) v", [teacher.actor, seat])).rows[0],
  ).toMatchObject({ v: { builtinKey: 'asa-avatar-09' } });
  expect(
    (await runtime("select crm_avatar($1,'account',$2) v", [admin, student.target])).rows[0],
  ).toMatchObject({ v: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' } });
  await expect(
    runtime("select crm_avatar($1,'account',$2)", [teacher.actor, student.target]),
  ).rejects.toThrow(/CRM_DENIED/);
  const thread = randomUUID(),
    mediaId = randomUUID();
  await db.query(
    "insert into ai_assistant_threads(id,owner_principal_id,title) values($1,$2,'Занятие')",
    [thread, principal],
  );
  await db.query(
    "insert into ai_polza_media_jobs(owner_principal_id,thread_id,request_id,kind,model,label,prompt,fingerprint,created_at) values($1,$2,$3,'video','polza/demo/video','Демо','Как работает мотор','test','2026-03-16 12:00+03')",
    [principal, thread, mediaId],
  );
  for (const costRub of [4.25, 500]) {
    await runtime('select ai_polza_media_finish($1,$2,$3,$4)', [
      principal,
      thread,
      mediaId,
      {
        status: 'completed',
        url: 'https://example.test/media.mp4',
        costRub,
        inputTokens: 13,
        outputTokens: 20,
      },
    ]);
  }
  const kinds = [
    {
      kind: 'video',
      requests: 1,
      completed: 1,
      input: '13',
      output: '20',
      costRub: '4.2500000000',
      unpriced: 0,
    },
  ];
  const report = (
    await runtime("select ai_usage_analytics($1,'2026-03-16','2026-03-16') v", [admin])
  ).rows[0];
  expect(report).toMatchObject({
    v: {
      people: 1,
      requests: 1,
      billing: kinds,
      models: [{ name: 'polza/demo/video', costRub: '4.2500000000' }],
    },
  });
  expect(
    (
      await runtime(
        "select admin_get_ai_dashboard_usage($1,'2026-03-16 00:00+03','2026-03-17 00:00+03',3600) v",
        [admin],
      )
    ).rows[0],
  ).toMatchObject({ v: { requests: 1, billing: kinds } });
  expect(
    (
      await runtime(
        "select admin_user_catalog_v2($1,'platform',NULL,NULL,'all','all','ai_requests','desc',20,null,$2,'page') v",
        [admin, { aiFrom: '2026-03-16', aiTo: '2026-03-16', aiModel: 'polza/demo/video' }],
      )
    ).rows[0],
  ).toMatchObject({
    v: {
      matchedCount: 1,
      items: [
        {
          aiInputTokens: '13',
          aiOutputTokens: '20',
          aiCharge: { costRub: '4.2500000000', unpriced: 0 },
        },
      ],
    },
  });
  const journal = (actor: string, kind: string | null, target: string | null) =>
    runtime<{ v: { items: { id: string }[] } }>(
      "select crm_requests($1,$2,$3,'2026-03-16','2026-03-16',null,20,null,'list') v",
      [actor, kind, target],
    );
  const work = (await journal(teacher.actor, 'student', seat)).rows[0]!.v.items;
  expect(work).toMatchObject([
    { operation: 'video', costRub: '4.2500000000', input: '13', output: '20' },
  ]);
  const read = (actor: string) =>
    runtime("select crm_request_read($1,'student',$2,$3,false,'open') v", [
      actor,
      seat,
      work[0]!.id,
    ]);
  expect((await read(teacher.actor)).rows[0]).toMatchObject({
    v: { question: 'Как работает мотор', media: { url: 'https://example.test/media.mp4' } },
  });
  await expect(journal(teacher.actor, null, null)).rejects.toThrow(/CRM_DENIED/);
  await expect(journal(teacher.actor, 'account', student.target)).rejects.toThrow(/CRM_DENIED/);
  await expect(journal(unrelated.actor, 'student', seat)).rejects.toThrow(/CRM_DENIED/);
  await expect(read(unrelated.actor)).rejects.toThrow(/CRM_DENIED/);
  const card = async (actor: string) =>
    (await runtime("select crm_card($1,'student',$2,$3,'open') v", [actor, seat, room])).rows[0];
  expect(await card(teacher.actor)).toMatchObject({ v: { canReadAiRequests: true } });
  const schoolAdmin = await account();
  const workspace = (
    await db.query<{ id: string }>(
      `with org as (insert into tenants(title,workspace_slug) values('School',$1) returning id)
       insert into workspaces(tenant_id,kind,title) select id,'organization','School' from org returning id`,
      [randomUUID()],
    )
  ).rows[0]!.id;
  await db.query(
    "insert into workspace_memberships(account_id,workspace_id,role,state) values($1,$2,'school_admin','active')",
    [schoolAdmin.target, workspace],
  );
  await runtime("select crm_bind_class($1,$2,$3,null,'School class','bind')", [
    admin,
    room,
    workspace,
  ]);
  expect(await card(schoolAdmin.actor)).toMatchObject({ v: { canReadAiRequests: false } });
  await expect(
    runtime("select crm_content_named($1,'student',$2,$3,'messages',25,null,'open',null) v", [
      schoolAdmin.actor,
      seat,
      room,
    ]),
  ).resolves.toMatchObject({ rows: [{ v: { items: expect.any(Array) } }] });
  await expect(journal(schoolAdmin.actor, 'student', seat)).rejects.toThrow(/CRM_DENIED/);
  await expect(read(schoolAdmin.actor)).rejects.toThrow(/CRM_DENIED/);
  const classes = async (target: string, kind = 'account', actor = admin) =>
    (
      await runtime<{ v: { items: object[] } }>("select crm_classes($1,$2,$3,'classes') v", [
        actor,
        kind,
        target,
      ])
    ).rows[0]!.v.items;
  expect(await classes(teacher.target)).toMatchObject([
    { role: 'owner', title: 'Робототехника', actions: [] },
  ]);
  const handout = (
    await db.query<{ id: string }>(
      "with authored as (insert into teacher_assignments(tenant_id,owner_principal_id,title,brief,module_key,visibility) values($1,$2,'Собрать робота','Задание','robotics','private') returning id) insert into classroom_assignments(tenant_id,classroom_id,assignment_id,status,created_by) select $1,$3,id,'open',$4 from authored returning id",
      [c.tenant_id, teacher.actor, room, c.user_id],
    )
  ).rows[0]!.id;
  const project = (
    await db.query<{ id: string }>(
      "insert into projects(tenant_id,owner_principal_id,title,module_key,project_scope,status) values($1,$2,'Мой робот','robotics','personal','active') returning id",
      [c.tenant_id, principal],
    )
  ).rows[0]!.id;
  await db.query(
    'insert into project_drafts(project_id,tenant_id,document_json,revision,updated_by_principal_id) values($1,$2,$3,3,$4)',
    [project, c.tenant_id, { motor: 2 }, principal],
  );
  await db.query(
    'insert into classroom_assignment_work(tenant_id,assignment_id,seat_id,project_id,submitted_at) values($1,$2,$3,$4,now())',
    [c.tenant_id, handout, seat, project],
  );
  const items = await classes(student.target);
  expect(items).toMatchObject([
    {
      projects: 1,
      assignments: 1,
      work: [
        {
          title: 'Собрать робота',
          module: 'robotics',
          personal: false,
          projectId: project,
          submitted: true,
        },
      ],
    },
  ]);
  expect(
    (
      await runtime<{ v: object }>(
        "select crm_project_read($1,'student',$2,null,$3,null,'project') v",
        [admin, seat, project],
      )
    ).rows[0]!.v,
  ).toMatchObject({ revision: 3, document: { motor: 2 } });
  await expect(
    runtime("select crm_project_read($1,'account',$2,null,$3,null,'project') v", [
      admin,
      student.target,
      project,
    ]),
  ).rejects.toMatchObject({ code: '42501' });
  expect(items).toMatchObject([
    { role: 'student', seatId: seat, title: 'Робототехника', actions: [{ title: 'Светофор' }] },
  ]);
  expect(items).toEqual(await classes(seat, 'student'));
  await db.query(
    "insert into classroom_activity_events(tenant_id,classroom_id,seat_id,actor_principal_id,action,project_title,occurred_at) values ($1,$2,$3,$4,'project.saved','Мой робот',now()+interval '1 minute'),($1,$2,$3,$5,'project.saved','Другой пользователь',now()+interval '2 minutes')",
    [c.tenant_id, room, seat, student.actor, unrelated.actor],
  );
  expect(await classes(student.target)).toMatchObject([
    { actions: [{ title: 'Мой робот' }, { title: 'Светофор' }] },
  ]);
  expect(await classes(seat, 'student')).toEqual(items);
  // A registered learner's project can live in a different, personal tenant.
  // Never project that personal work onto the standalone classroom seat.
  const learner = randomUUID();
  await db.query('insert into learner_identities(id,tenant_id,school_id) values($1,$2,$3)', [
    learner,
    c.tenant_id,
    c.school_id,
  ]);
  await db.query(
    "insert into learner_identity_links(id,tenant_id,school_id,learner_identity_id,link_kind,seat_id,account_id) values(gen_random_uuid(),$1,$2,$3,'student_seat',$4,null),(gen_random_uuid(),$1,$2,$3,'account',null,$5)",
    [c.tenant_id, c.school_id, learner, seat, student.target],
  );
  const courseHandout = (
    await db.query<{ id: string }>(
      "with authored as (insert into teacher_assignments(tenant_id,owner_principal_id,title,brief,module_key,visibility) values($1,$2,'Схема','Задание','electronics','private') returning id) insert into classroom_assignments(tenant_id,classroom_id,assignment_id,status,created_by) select $1,$3,id,'open',$4 from authored returning id",
      [c.tenant_id, teacher.actor, room, c.user_id],
    )
  ).rows[0]!.id;
  await db.query("select set_config('app.tenant_id',$1,false)", [c.tenant_id]);
  const command = async (sql: string, params: unknown[], field: string) => {
    const row = (await runtime<Record<string, string>>(sql, params)).rows[0]!;
    expect(row.result_code).toBe('ok');
    return row[field]!;
  };
  const actId = await command(
    "select * from learning_activity_create($1,$2,'school','private','project','Схема','Условия','graded',20,$3::jsonb,'electronics',null,null,null,'crm:create:activity')",
    [
      teacher.actor,
      c.tenant_id,
      JSON.stringify({
        attemptPolicy: { maxAttempts: 2 },
        resultSelectionPolicy: { mode: 'latest' },
        completionPolicy: { mode: 'submission' },
        latePolicy: { mode: 'allow_mark_late' },
        assessmentPolicy: { mode: 'manual' },
        feedbackReleasePolicy: { mode: 'after_review' },
      }),
    ],
    'activity_id',
  );
  const version = await command(
    "select * from learning_activity_publish($1,$2,$3,1,'crm:publish:activity')",
    [teacher.actor, c.tenant_id, actId],
    'activity_version_id',
  );
  const run = await command(
    "select * from activity_run_create($1,$2,$3,'direct',null,null,null,null,null,null,null,'{}'::jsonb,'crm:run:activity')",
    [teacher.actor, courseHandout, version],
    'activity_run_id',
  );
  const part = await command(
    'select * from activity_participation_assign($1,$2,$3,null)',
    [teacher.actor, run, learner],
    'participation_id',
  );
  await db.exec('reset app.tenant_id');
  const personal = (
    await db.query<{ id: string; tenant_id: string }>(
      "insert into projects(tenant_id,owner_principal_id,title,module_key,project_scope,status) select w.tenant_id,$1,'Моя схема','electronics','personal','active' from workspace_memberships m join workspaces w on w.id=m.workspace_id where m.account_id=$2 and w.kind='personal' returning id,tenant_id",
      [student.actor, student.target],
    )
  ).rows[0]!;
  await db.query(
    "insert into learning_project_origins(project_id,project_tenant_id,participation_id,school_tenant_id,school_id,learner_identity_id,activity_run_id,learning_activity_version_id,source_kind,owner_principal_id) values($1,$2,$3,$4,$5,$6,$7,$8,'direct',$9)",
    [
      personal.id,
      personal.tenant_id,
      part,
      c.tenant_id,
      c.school_id,
      learner,
      run,
      version,
      student.actor,
    ],
  );
  await db.query(
    "insert into learning_attempts(tenant_id,classroom_id,classroom_assignment_id,learning_activity_version_id,seat_id,learner_identity_id,activity_participation_id,attempt_number,state) values($1,$2,$3,$4,$5,$6,$7,1,'in_progress')",
    [c.tenant_id, room, courseHandout, version, seat, learner, part],
  );
  expect(await classes(student.target)).toMatchObject([
    {
      projects: 2,
      assignments: 2,
      actions: expect.arrayContaining([
        expect.objectContaining({ action: 'attempt.in_progress', title: 'Схема · попытка 1' }),
      ]),
      work: expect.arrayContaining([
        expect.objectContaining({
          projectId: personal.id,
          personal: true,
          title: 'Схема',
          submitted: false,
        }),
      ]),
    },
  ]);
  expect(await classes(seat, 'student')).toMatchObject([
    { projects: 1, assignments: 2, work: [{ projectId: project }] },
  ]);
  expect(JSON.stringify(items)).not.toContain('secret-code');
  expect(await classes(unrelated.target)).toHaveLength(0);
  await expect(classes(student.target, 'account', teacher.actor)).rejects.toMatchObject({
    code: '42501',
  });
});

it('counts and filters all retained projects before paging and binds the cursor to the module', async () => {
  const user = await account();
  await db.query(
    "insert into projects(tenant_id,owner_principal_id,title,module_key,project_scope,status) select w.tenant_id,$1,'Мой проект',case when i<=26 then 'electronics' else 'blocks' end,'personal','archived' from workspace_memberships m join workspaces w on w.id=m.workspace_id cross join generate_series(1,27) as i where m.account_id=$2 and w.kind='personal'",
    [user.actor, user.target],
  );
  const projects = async (m: string | null, cursor: object | null = null) =>
    (
      await runtime<{
        v: { items: object[]; modules: Record<string, number>; next: object | null };
      }>("select crm_content_named($1,'account',$2,null,'projects',25,$3,'projects',$4) v", [
        admin,
        user.target,
        cursor,
        m,
      ])
    ).rows[0]!.v;
  const page = await projects('electronics');
  expect(page.modules).toEqual({ electronics: 26, blocks: 1 });
  expect(page.items).toHaveLength(25);
  expect((await projects('electronics', page.next)).items).toHaveLength(1);
  expect((await projects(null)).modules).toEqual(page.modules);
  await expect(projects('blocks', page.next)).rejects.toMatchObject({ code: '22023' });
});

it('binds an exact version to each tool request including pre-upgrade edits, rejects unrelated reads', async () => {
  const user = await account(),
    stranger = await account(),
    thread = randomUUID(),
    first = randomUUID(),
    second = randomUUID(),
    third = randomUUID(),
    file = randomUUID();
  await db.query(
    "insert into ai_assistant_threads(id,owner_principal_id,account_id,title) values($1,$2,$3,'Вид')",
    [thread, user.actor, user.target],
  );
  for (const [i, request] of [first, second, third].entries())
    await db.query(
      "insert into ai_usage_journal(owner_principal_id,account_id,thread_id,request_id,admitted_at,operation,status) values($1,$2,$3,$4,$5,'chat','succeeded')",
      [
        user.actor,
        user.target,
        thread,
        request,
        ['2026-03-20T20:59:59Z', '2026-03-20T21:00:00Z', '2026-03-21T21:00:00Z'][i],
      ],
    );
  await db.query(
    "insert into ai_working_files(id,owner_principal_id,thread_id,name,head,anchor_request_id) values($1,$2,$3,'plot.html',4,$4)",
    [file, user.actor, thread, first],
  );
  const hex = createHash('sha256')
    .update(second + ':working-file:1')
    .digest('hex');
  const old = hex.slice(0, 12) + '4' + hex.slice(13, 16) + '8' + hex.slice(17, 32);
  for (const version of [1, 2, 3, 4])
    await db.query(
      "insert into ai_working_file_versions(file_id,owner_principal_id,version,base_version,operation_id,content,summary,request_id) values($1,$2,$3,$4,$5,$6,'ok',$7)",
      [
        file,
        user.actor,
        version,
        version - 1,
        version === 2 ? old : randomUUID(),
        '<h1>v' + version + '</h1>',
        version === 3 ? third : null,
      ],
    );
  const read = (request: string, n: number, actor = admin, target = user.target) =>
    runtime<{ v: object }>("select crm_request_file($1,'account',$2,$3,'plot.html',$4,'open') v", [
      actor,
      target,
      request,
      n,
    ]);
  for (const [i, request] of [first, second, third].entries()) {
    const detail = (
      await runtime<{ v: object }>(
        "select crm_request_read($1,'account',$2,$3,false,'details') v",
        [admin, user.target, request],
      )
    ).rows[0]!.v;
    expect(detail).toMatchObject({ files: [{ name: 'plot.html', version: i + 1 }] });
    expect((await read(request, i + 1)).rows[0]!.v).toMatchObject({
      content: '<h1>v' + (i + 1) + '</h1>',
    });
  }
  for (const attempt of [
    () => read(first, 2),
    () => read(third, 4),
    () => read(first, 1, stranger.actor),
    () => read(first, 1, admin, stranger.target),
  ])
    await expect(attempt()).rejects.toMatchObject({ code: '42501' });
  const range = (from: string, to: string, actor = admin) =>
    runtime<{ v: object }>("select crm_user_dashboard($1,'account',$2,null,'read',$3,$4) v", [
      actor,
      user.target,
      from,
      to,
    ]);
  expect((await range('2026-03-21', '2026-03-21')).rows[0]!.v).toMatchObject({
    period: { days: 1, timeZone: 'Europe/Moscow' },
    totals: { aiRequests: 1 },
    activity: [{ date: '2026-03-21', aiRequests: 1 }],
    latestActions: [{ eventType: 'ai.request' }],
  });
  await expect(range('2026-03-22', '2026-03-21')).rejects.toMatchObject({ code: '22023' });
  await expect(range('2025-03-21', '2026-03-21')).rejects.toMatchObject({ code: '22023' });
  await expect(range('2026-03-21', '2026-03-21', stranger.actor)).rejects.toMatchObject({
    code: '42501',
  });
});

it('rechecks Scratch document assets, draft revision, subject and access after opening', async () => {
  const user = await account(),
    stranger = await account();
  const project = (
    await db.query<{ id: string; tenant_id: string }>(
      "insert into projects(tenant_id,owner_principal_id,title,module_key,project_scope,status) select w.tenant_id,$1,'Моя сцена','blocks','personal','active' from workspace_memberships m join workspaces w on w.id=m.workspace_id where m.account_id=$2 and w.kind='personal' returning id,tenant_id",
      [user.actor, user.target],
    )
  ).rows[0]!;
  const assetId = 'a'.repeat(32),
    sha256 = 'b'.repeat(64),
    ref = { assetId, sha256, sizeBytes: 20, dataFormat: 'png' };
  await db.query(
    "insert into blocks_blobs(tenant_id,sha256,data_format,size_bytes,object_key) values($1,$2,'png',20,'fixture')",
    [project.tenant_id, sha256],
  );
  await db.query(
    "insert into blocks_asset_aliases(tenant_id,asset_id,data_format,sha256) values($1,$2,'png',$3)",
    [project.tenant_id, assetId, sha256],
  );
  await db.query(
    'insert into project_drafts(project_id,tenant_id,document_json,revision,updated_by_principal_id) values($1,$2,$3,2,$4)',
    [project.id, project.tenant_id, { assets: [ref] }, user.actor],
  );
  const read = async (
    actor = admin,
    target = user.target,
    revision = 2,
    version: string | null = null,
  ) =>
    (
      await runtime("select * from crm_scratch_asset($1,'account',$2,null,$3,$4,$5,$6,'png')", [
        actor,
        target,
        project.id,
        version,
        revision,
        assetId,
      ])
    ).rows;
  expect(await read()).toMatchObject([{ asset_id: assetId, sha256 }]);
  expect(await read(stranger.actor)).toEqual([]);
  expect(await read(admin, stranger.target)).toEqual([]);
  expect(await read(admin, user.target, 1)).toEqual([]);
  expect(await read(admin, user.target, 2, randomUUID())).toEqual([]);
  await db.query('update project_drafts set revision=3,document_json=$1 where project_id=$2', [
    { assets: [] },
    project.id,
  ]);
  expect(await read()).toEqual([]);
  expect(await read(admin, user.target, 3)).toEqual([]);
});
