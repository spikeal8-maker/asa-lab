import type pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { testAdminPool, testAppPool } from '../portal/helpers';
import { ratingActor } from './personal-rating-fixture';

let admin: pg.Pool;
let runtime: pg.Pool;
beforeAll(() => {
  admin = testAdminPool();
  runtime = testAppPool();
});
afterAll(async () => {
  await runtime?.end();
  await admin?.end();
});

it('keeps credits and permissions stable on a lost response and 100 parallel reads', async () => {
  const a = await ratingActor(admin),
    b = await ratingActor(admin);
  for (let i = 0; i < 12; i++) await a.model(30 + i);
  const client = await runtime.connect();
  try {
    await client.query('BEGIN');
    expect((await a.read(client)).value).toBe(100);
    await client.query('ROLLBACK');
  } finally {
    client.release();
  }
  const count = async () =>
    (
      await admin.query(
        'SELECT count(*)::int AS n FROM personal_rating_entries WHERE principal_id=$1',
        [a.owner.principal_id],
      )
    ).rows[0].n;
  expect(await count()).toBe(0);
  const start = performance.now();
  const pages = await Promise.all(Array.from({ length: 100 }, () => a.read(runtime)));
  const elapsed = performance.now() - start;
  expect(pages[0]).toMatchObject({ value: 100, points: { projects: 100 } });
  for (const page of pages) expect(page).toEqual(pages[0]);
  expect(await count()).toBe(10);
  expect((await b.read(runtime)).value).toBe(0);
  console.log('Personal rating, 100 requests, 12 original projects, ms:', Math.round(elapsed));
  for (const table of [
    'personal_rating_entries',
    'personal_rating_selection',
    'personal_rating_project_cache',
  ]) {
    await expect(runtime.query('SELECT * FROM ' + table)).rejects.toMatchObject({ code: '42501' });
  }
  await expect(
    runtime.query('SELECT personal_rating_reconcile($1,$2,NULL)', [
      a.owner.principal_id,
      [b.owner.principal_id],
    ]),
  ).rejects.toMatchObject({ code: '42501' });
  await expect(
    a.read(runtime, ['account', a.owner.account_id, a.owner.principal_id, b.args[3]]),
  ).rejects.toMatchObject({ code: 'P6S01' });
  await admin.query('UPDATE sessions_v2 SET revoked_at=now() WHERE token_hash=$1', [a.args[3]]);
  await expect(a.read(runtime)).rejects.toMatchObject({ code: 'P6S01' });
  expect(await count()).toBe(10);
}, 30000);
