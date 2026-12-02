import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

it('requires both classroom scopes and preserves the source seat during consent', async () => {
  const db = new PGlite();
  const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  try {
    await db.exec(`
      CREATE ROLE asalab_app;
      CREATE TABLE accounts(id uuid PRIMARY KEY);
      CREATE TABLE classrooms(id uuid PRIMARY KEY,tenant_id uuid, UNIQUE(tenant_id,id));
      CREATE TABLE classroom_student_seats(id uuid PRIMARY KEY, tenant_id uuid,classroom_id uuid,status varchar);
      CREATE TABLE teachers(actor uuid,classroom_id uuid);
      CREATE FUNCTION classroom_teacher_access(uuid,uuid) RETURNS TABLE(tenant_id uuid) LANGUAGE sql AS
        'SELECT c.tenant_id FROM public.teachers t JOIN public.classrooms c ON c.id=t.classroom_id WHERE t.actor=$1 AND c.id=$2';
      CREATE FUNCTION classroom_public_resolve_join_code(varchar) RETURNS TABLE(tenant_id uuid,classroom_id uuid)
        LANGUAGE sql AS 'SELECT c.tenant_id,c.id FROM public.classrooms c WHERE c.id::text=$1';
    `);
    await db.exec(await readFile('migrations/0345_school_transfer_consents.sql', 'utf8'));
    await db.query('INSERT INTO accounts VALUES ($1),($2)', [id(1), id(2)]);
    await db.query('INSERT INTO classrooms VALUES ($1,$2),($3,$4)', [id(3), id(4), id(5), id(6)]);
    await db.query('INSERT INTO teachers VALUES ($1,$2),($3,$4)', [id(1), id(3), id(2), id(5)]);
    await db.query("INSERT INTO classroom_student_seats VALUES ($1,$2,$3,'active')", [
      id(7),
      id(4),
      id(3),
    ]);
    const offer = (actor: string) =>
      db.query('SELECT school_transfer_offer($1,$2,$3,$4,$5) AS state', [
        actor,
        id(3),
        id(7),
        id(5),
        id(8),
      ]);
    const accept = (actor: string) =>
      db.query('SELECT school_transfer_consent($1,$2,$3,true) AS state', [actor, id(5), id(8)]);
    expect((await offer(id(2))).rows).toEqual([{ state: 'unavailable' }]);
    expect((await offer(id(1))).rows).toEqual([{ state: 'pending' }]);
    expect((await offer(id(1))).rows).toEqual([{ state: 'pending' }]);
    expect((await accept(id(1))).rows).toEqual([{ state: 'unavailable' }]);
    expect((await accept(id(2))).rows).toEqual([{ state: 'accepted' }]);
    expect((await accept(id(2))).rows).toEqual([{ state: 'accepted' }]);
    expect((await db.query('SELECT classroom_id FROM classroom_student_seats')).rows).toEqual([
      { classroom_id: id(3) },
    ]);
    await db.exec('SET ROLE asalab_app');
    await expect(db.query('SELECT * FROM school_transfer_consents')).rejects.toThrow(
      /permission denied/,
    );
  } finally {
    await db.close();
  }
}, 30000);
