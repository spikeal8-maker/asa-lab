import { randomUUID } from 'node:crypto';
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
  const items = await classes(student.target);
  expect(items).toMatchObject([
    { role: 'student', seatId: seat, title: 'Робототехника', actions: [{ title: 'Светофор' }] },
  ]);
  expect(items).toEqual(await classes(seat, 'student'));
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
