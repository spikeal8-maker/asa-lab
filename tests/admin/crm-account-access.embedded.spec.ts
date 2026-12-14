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
async function support() {
  const actor = await account();
  await db.query(
    "insert into capability_grants(account_id,capability,state,policy_version,granted_by) values ($1,'platform_admin','verified','admin-stage-a-2026-08','admin')",
    [actor.target],
  );
  return actor;
}
type User = Awaited<ReturnType<typeof account>>;
async function version(user: User) {
  return (
    await runtime<{ v: string }>("select crm_card($1,'account',$2,null,'read')->>'version' v", [
      admin,
      user.target,
    ])
  ).rows[0]!.v;
}
async function manage(
  issuer: User,
  user: User,
  action = 'issue',
  digest = 'a'.repeat(64),
  confirm = user.username,
  expected?: string,
) {
  return runtime('select crm_account_access($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
    issuer.actor,
    user.target,
    issuer.session,
    action,
    expected ?? (await version(user)),
    confirm,
    digest,
    'Обращение пользователя',
    'support',
  ]);
}
async function redeem(digest: string) {
  return (
    await runtime<{ done: boolean }>("select crm_recover_password($1,$2,'recover') done", [
      digest,
      'new hash'.repeat(12),
    ])
  ).rows[0]!.done;
}
it('guards the table, self, staff, role, current session, typed confirmation and version', async () => {
  const actor = await support(),
    user = await account(),
    other = await support(),
    ordinary = await account();
  for (const request of [
    () => runtime('select * from crm_account_recovery'),
    () => manage(actor, actor),
    () => manage(actor, other),
    () => manage(user, actor),
    () => manage(user, ordinary),
    () => manage({ ...actor, session: 'stale' }, user),
  ])
    await expect(request()).rejects.toMatchObject({ code: '42501' });
  await expect(manage(actor, user, 'close', undefined, 'bad')).rejects.toMatchObject({
    code: '22023',
  });
  await expect(
    manage(actor, user, 'issue', undefined, user.username, '0'.repeat(64)),
  ).rejects.toMatchObject({ code: '40001' });
});
it('rotates a single-use link, revokes sessions on redemption, preserves unverified address and excludes proof from audit', async () => {
  const actor = await support(),
    user = await account(),
    digest = 'b'.repeat(64);
  await manage(actor, user);
  await manage(actor, user, 'issue', digest);
  expect(await redeem('a'.repeat(64))).toBe(false);
  expect(await redeem(digest)).toBe(true);
  expect(await redeem(digest)).toBe(false);
  const row = (
    await db.query(
      'select email,email_verification_state,password_hash,revoked_at is not null as revoked from accounts a join principals p on p.account_id=a.id join sessions_v2 s on s.principal_id=p.id where a.id=$1',
      [user.target],
    )
  ).rows[0];
  expect(row).toMatchObject({
    email: user.email,
    email_verification_state: 'unverified',
    password_hash: 'new hash'.repeat(12),
    revoked: true,
  });
  const audit = await db.query('select * from administrative_audit_events where target_id=$1', [
    user.target,
  ]);
  expect(JSON.stringify(audit.rows)).not.toContain(digest);
  expect(JSON.stringify(audit.rows)).not.toContain('new hash');
});
it('rejects expired, cancelled or superseded proof after contact, password, status and grant changes', async () => {
  const actor = await support(),
    user = await account();
  const actions = [
    'update crm_account_recovery set expires_at=now() where target=$1',
    'update accounts set email=null where id=$1',
    "update accounts set password_hash='a different hash' where id=$1",
    "update accounts set status='suspended' where id=$1",
  ];
  for (const [index, sql] of actions.entries()) {
    const digest = String(index).repeat(64);
    await manage(actor, user, 'issue', digest);
    await db.query(sql, [user.target]);
    expect(await redeem(digest)).toBe(false);
  }
  expect(
    (
      await db.query('select 1 from sessions_v2 where principal_id=$1 and revoked_at is null', [
        user.actor,
      ])
    ).rows,
  ).toHaveLength(0);
  await db.query("update accounts set status='active' where id=$1", [user.target]);
  await manage(actor, user, 'issue', 'c'.repeat(64));
  await manage(actor, user, 'cancel');
  expect(await redeem('c'.repeat(64))).toBe(false);
  await manage(actor, user, 'issue', 'd'.repeat(64));
  await db.query("update accounts set status='suspended' where id=$1", [actor.target]);
  expect(await redeem('d'.repeat(64))).toBe(false);
});
it('closes the precise Account, invalidates the link and permits a fresh registration on the released email without inheriting history', async () => {
  const actor = await support(),
    user = await account();
  await manage(actor, user, 'issue', 'e'.repeat(64));
  await manage(actor, user, 'close');
  expect(await redeem('e'.repeat(64))).toBe(false);
  expect(
    (await db.query('select status,email,password_hash from accounts where id=$1', [user.target]))
      .rows[0],
  ).toEqual({ status: 'closed', email: null, password_hash: null });
  const fresh = (
    await db.query<{ account_id: string }>(
      "select * from auth_register_account($1,'another password','New','newuser','1990-01-01','RU','v1',$2,6)",
      [user.email, 'f'.repeat(64)],
    )
  ).rows[0]!;
  expect(fresh.account_id).not.toBe(user.target);
  await expect(
    runtime("select admin_set_account_status($1,$2,'active','restore','test')", [
      actor.actor,
      user.target,
    ]),
  ).rejects.toMatchObject({ code: '22023' });
});

it('clears only a confirmed personal profile and its chats, rolls back a busy account and preserves usage', async () => {
  const actor = await support(),
    user = await account(),
    other = await account(),
    thread = randomUUID(),
    request = randomUUID();
  const erase = async (confirm = user.username, by = actor) =>
    runtime("select crm_account_erase($1,$2,$3,$4,$5,'Запрос владельца','erase')", [
      by.actor,
      user.target,
      by.session,
      await version(user),
      confirm,
    ]);
  await db.query(
    "insert into ai_assistant_threads(id,owner_principal_id,account_id,title) values($1,$2,$3,'Закрытый чат'),(gen_random_uuid(),$4,$5,'Прочий чат')",
    [thread, user.actor, user.target, other.actor, other.target],
  );
  await db.query(
    "insert into ai_usage_journal(owner_principal_id,account_id,thread_id,request_id,admitted_at,operation,status) values($1,$2,$3,$4,now(),'chat','succeeded')",
    [user.actor, user.target, thread, request],
  );
  await expect(erase('wrong')).rejects.toMatchObject({ code: '22023' });
  await expect(erase(user.username, other)).rejects.toMatchObject({ code: '42501' });
  await db.query(
    "update ai_assistant_threads set busy_until=now()+interval '2 minutes',active_request_id=$2 where id=$1",
    [thread, request],
  );
  await expect(erase()).rejects.toMatchObject({ code: 'P0350' });
  expect(
    (await db.query('select email,status from accounts where id=$1', [user.target])).rows[0],
  ).toMatchObject({ email: user.email, status: 'active' });
  await db.query(
    'update ai_assistant_threads set busy_until=null,active_request_id=null where id=$1',
    [thread],
  );
  await erase();
  expect(
    (
      await db.query(
        'select email,birth_date,country,status,username,display_name from accounts join profiles on account_id=id where id=$1',
        [user.target],
      )
    ).rows[0],
  ).toMatchObject({
    email: null,
    birth_date: null,
    country: null,
    status: 'closed',
    username: expect.stringMatching(/^closed_/),
    display_name: 'Удалённый пользователь',
  });
  expect(
    (await db.query('select 1 from ai_assistant_threads where id=$1', [thread])).rows,
  ).toHaveLength(0);
  expect(
    (await db.query('select 1 from ai_usage_journal where request_id=$1', [request])).rows,
  ).toHaveLength(1);
  expect(
    (
      await db.query('select 1 from ai_assistant_threads where owner_principal_id=$1', [
        other.actor,
      ])
    ).rows,
  ).toHaveLength(1);
  await expect(
    db.query('update accounts set birth_date=null where id=$1', [other.target]),
  ).rejects.toMatchObject({ code: '23514' });
});
