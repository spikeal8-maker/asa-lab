import { isAiAnalytics } from '@asa-lab/contracts';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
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
const from = '2026-04-04',
  to = '2026-04-05';
async function report(actor = admin, a = from, b = to) {
  return (
    await runtime<{ data: import('@asa-lab/contracts').AiAnalytics }>(
      'SELECT ai_usage_analytics($1,$2,$3) data',
      [actor, a, b],
    )
  ).rows[0]!.data;
}
async function catalog(
  filters: Record<string, string>,
  sort = 'ai_requests',
  cursor: object | null = null,
  limit = 20,
) {
  return (
    await runtime<{
      data: {
        items: Array<{
          principalId: string;
          aiLastAt: string;
          aiRequests: number;
          recentActivityCount: number;
          aiPeriodDays: number;
        }>;
        next: object | null;
        matchedCount: number;
        analytics: { activeInPeriod: number; activeObserved: number };
      };
    }>(
      "SELECT admin_user_catalog_v2($1,'platform',NULL,NULL,'all','all',$2,'desc',$3,$4,$5,'page') data",
      [admin, sort, limit, cursor, filters],
    )
  ).rows[0]!.data;
}
let first: string, second: string;
beforeAll(async () => {
  first = await identity();
  second = await identity();
  const chat = randomUUID();
  await db.query(
    "INSERT INTO capability_grants(account_id,capability,state,policy_version,granted_by) SELECT account_id,'registered_student','verified','admin-stage-a-2026-08','admin' FROM principals WHERE id=$1",
    [first],
  );
  for (const [owner, at, model, status, tokens] of [
    [first, '2026-04-03T20:59:59Z', 'excluded', 'failed', 50],
    [first, '2026-04-03T21:00:00Z', 'a', 'succeeded', '9007199254740991'],
    [first, '2026-04-03T22:00:00Z', 'a', 'succeeded', 2],
    [first, '2026-04-04T21:40:00Z', 'b', 'failed', null],
    [second, '2026-04-05T20:59:59Z', 'a', 'running', null],
    [second, '2026-04-05T21:00:00Z', 'excluded', 'failed', 50],
  ]) {
    await db.query(
      "INSERT INTO ai_usage_journal(owner_principal_id,account_id,thread_id,request_id,admitted_at,operation,requested_model,status,input_tokens) SELECT id,account_id,$2,$3,$4,'chat',$5,$6,$7 FROM principals WHERE id=$1",
      [owner, chat, randomUUID(), at, model, status, tokens],
    );
  }
});
it('uses Moscow midnight, distinct owners, exact known totals, missing data and ordered model transitions', async () => {
  const data = await report();
  expect(isAiAnalytics(data, from, to)).toBe(true);
  expect(isAiAnalytics({ ...data, requests: Number.MAX_SAFE_INTEGER + 1 }, from, to)).toBe(false);
  expect(isAiAnalytics(await report(admin, to, to), to, to)).toBe(true);
  expect(data).toMatchObject({
    requests: 4,
    people: 2,
    failed: 1,
    pending: 1,
    completed: 2,
    input: '9007199254740993',
    output: null,
    unknownInput: 2,
    unknownOutput: 4,
    switches: 1,
    transitions: [{ from: 'a', to: 'b', count: 1 }],
  });
  expect(data.series.map((d) => d.requests)).toEqual([2, 2]);
  expect(data.models[0]).toMatchObject({
    name: 'a',
    requests: 3,
    people: 2,
    points: { '2026-04-04 00:00': 2, '2026-04-05 00:00': 1 },
  });
  expect(data.recent[0]).toMatchObject({ model: 'a', status: 'running' });
  for (const forbidden of [
    first,
    second,
    'excluded',
    'principal',
    'request_id',
    'thread_id',
    'prompt',
    'email',
    'content',
  ])
    expect(JSON.stringify(data)).not.toContain(forbidden);
  expect((await report(admin, from, from)).series).toHaveLength(24);
  expect((await report(admin, '2026-01-01', '2026-01-07')).series.map((x) => x.requests)).toEqual([
    0, 0, 0, 0, 0, 0, 0,
  ]);
});
it('counts only elapsed requests at 01:10 Moscow while UTC is still on the previous date', async () => {
  // The same Moscow day contains a request at 00:40 and another at 23:59:59.
  const instant = Date.parse('2026-04-04T22:10:00Z');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(instant);
  try {
    const data = await report(admin, to, to);
    expect(Date.parse(data.generatedAt)).toBe(instant);
    expect(data.requests).toBe(1);
    expect(data.series.map((point) => point.requests)).toEqual([1, ...Array(23).fill(0)]);
    expect(data.recent.map((event) => event.model)).toEqual(['b']);
  } finally {
    clock.mockRestore();
  }
});
it('matches the model drill-down, including registered adults and excluding them without an age predicate', async () => {
  const f = { aiFrom: from, aiTo: to, aiUse: 'yes', aiModel: 'a' };
  const page = await catalog(f, 'ai_requests', null, 1);
  expect(page.matchedCount).toBe(2);
  expect(page.items[0]).toMatchObject({ principalId: first, aiRequests: 2, aiPeriodDays: 2 });
  expect(page.next).toBeTruthy();
  expect((await catalog(f, 'ai_requests', page.next, 1)).items[0]?.principalId).toBe(second);
  expect((await catalog({ ...f, students: 'only' })).items.map((x) => x.principalId)).toEqual([
    first,
  ]);
  expect((await catalog({ ...f, students: 'exclude' })).items.map((x) => x.principalId)).toEqual([
    second,
  ]);
  expect((await catalog(f, 'ai_last')).items[0]?.principalId).toBe(second);
  expect((await catalog(f, 'ai_tokens')).items[0]?.principalId).toBe(first);
  await expect(catalog({ ...f, aiModel: 'b' }, 'ai_requests', page.next)).rejects.toMatchObject({
    code: '22023',
  });
});
it('uses the same activity window for counts, filtered rows, ordering and cursors', async () => {
  for (const [owner, days] of [
    [first, 2],
    [second, 18],
    [second, 23],
    [second, 45],
  ] as const) {
    await db.query(
      `INSERT INTO product_analytics_events(actor_kind, account_id, principal_id, event_type, outcome, occurred_at, persisted_at)
       SELECT 'account',account_id,id,'auth.login','succeeded',clock_timestamp()-make_interval(days=>$2),clock_timestamp()
       FROM principals WHERE id=$1`,
      [owner, days],
    );
  }
  for (const [days, leader, count] of [
    ['7', first, 1],
    ['30', second, 2],
    ['90', second, 3],
  ] as const) {
    const page = await catalog({ days }, 'activity', null, 1);
    expect(page.items[0]).toMatchObject({ principalId: leader, recentActivityCount: count });
    expect(page.next).toBeTruthy();
  }
  const short = await catalog({ days: '7' }, 'last_activity');
  expect(short.analytics).toMatchObject({ activeInPeriod: 1, activeObserved: 2 });
  const recent = await catalog({ days: '7', activity: 'recent' }, 'last_activity');
  expect(recent.items.map((row) => row.principalId)).toEqual([first]);
  const quiet = await catalog({ days: '7', activity: 'quiet' }, 'last_activity');
  expect(quiet.matchedCount + recent.matchedCount).toBe(short.matchedCount);
  expect(quiet.items.map((row) => row.principalId)).toEqual(
    expect.arrayContaining([admin, second]),
  );
  const month = await catalog({ activity: 'recent' }, 'last_activity', null, 1);
  expect(month.analytics.activeInPeriod).toBe(2);
  expect(month.next).toBeTruthy();
  expect(
    (await catalog({ activity: 'recent' }, 'last_activity', month.next, 1)).items[0]?.principalId,
  ).toBe(second);
  await expect(
    catalog({ activity: 'recent', days: '7' }, 'last_activity', month.next, 1),
  ).rejects.toMatchObject({ code: '22023' });
  expect((await catalog({ activity: 'unknown' })).items.map((row) => row.principalId)).toContain(
    admin,
  );
  expect((await catalog({ activity: 'observed' })).matchedCount).toBe(2);
});
it('rejects non-admins and invalid windows and applies migrations only once', async () => {
  await expect(report(first)).rejects.toMatchObject({ code: '42501' });
  await expect(report(admin, to, from)).rejects.toMatchObject({ code: '22023' });
  await expect(catalog({ aiFrom: from })).rejects.toMatchObject({ code: '22023' });
  expect(await applyPlan(client(), plan)).toBe(0);
});

it('keeps every model including media and stt, marks missing charges and preserves receipts after deletion', async () => {
  const target = (
    await db.query<{ account_id: string }>('select account_id from principals where id=$1', [first])
  ).rows[0]!.account_id;
  const thread = randomUUID();
  await db.query(
    'insert into ai_assistant_threads(id,account_id,owner_principal_id) values($1,$2,$3)',
    [thread, target, first],
  );
  await db.query(
    "insert into ai_polza_media_jobs(owner_principal_id,thread_id,request_id,kind,model,label,prompt,fingerprint,status,created_at,usage_receipt) select $1,$2,gen_random_uuid(),(ARRAY['video','3d','audio','image'])[1+(i%4)],'polza/test/'||i,'Тест','Пример','test','completed','2026-02-10 12:00+03',case when i>1 then jsonb_build_object('costRub',0.125) end from generate_series(1,104) i",
    [first, thread],
  );
  const request = randomUUID();
  await db.query(
    "insert into ai_polza_stt_attempts(request_id,owner_principal_id,admitted_at) values($1,$2,'2026-02-10 13:00+03')",
    [request, first],
  );
  await runtime("select ai_polza_stt_finish($1,$2,'test/speech',true,0.02065061)", [
    first,
    request,
  ]);
  await db.query('delete from ai_assistant_threads where id=$1', [thread]);
  const day = '2026-02-10';
  const result = await report(admin, day, day);
  expect(isAiAnalytics(result, day, day)).toBe(true);
  expect(result.models).toHaveLength(105);
  expect(result).toMatchObject({
    people: 1,
    completed: 105,
    requests: 105,
    unknownInput: 0,
    unknownOutput: 0,
  });
  expect(result.billing).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'stt', costRub: '0.0206506100' }),
      expect.objectContaining({ kind: '3d', unpriced: 1, costRub: '3.1250000000' }),
    ]),
  );
  expect(JSON.stringify(result)).not.toContain('Пример');
});
