import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

it('keeps a requested move pending until the destination teacher accepts it exactly once', async () => {
  const db = new PGlite();
  const ids = Array.from({ length: 8 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`);
  const [tenant, source, target, seat, sender, recipient, request, outsider] = ids;
  try {
    await db.exec(`
      CREATE ROLE asalab_app;
      CREATE TABLE accounts(id uuid PRIMARY KEY);
      CREATE TABLE classrooms(tenant_id uuid,id uuid PRIMARY KEY,title varchar, archived_at timestamptz, UNIQUE(tenant_id,id));
      CREATE TABLE classroom_student_seats(id uuid PRIMARY KEY, tenant_id uuid,classroom_id uuid,display_label varchar,status varchar,updated_at timestamptz);
      CREATE TABLE classroom_student_sessions(seat_id uuid,revoked_at timestamptz);
      CREATE TABLE classroom_student_code_protected(seat_id uuid,tenant_id uuid,classroom_id uuid,credential_version int,encryption_key_id varchar,encryption_nonce bytea,encryption_ciphertext bytea,encryption_tag bytea,lookup_key_id varchar,lookup_digest varchar,updated_at timestamptz);
      CREATE TABLE classroom_student_code_retired_digests(tenant_id uuid,classroom_id uuid,lookup_key_id varchar,lookup_digest varchar);
      CREATE TABLE teachers(account_id uuid,class_id uuid,tenant_id uuid);
      CREATE FUNCTION classroom_teacher_access(uuid,uuid) RETURNS TABLE(tenant_id uuid) LANGUAGE sql AS 'SELECT t.tenant_id FROM public.teachers t WHERE t.account_id=$1 AND t.class_id=$2';
      CREATE FUNCTION classroom_public_resolve_join_code(varchar) RETURNS TABLE(tenant_id uuid,classroom_id uuid) LANGUAGE sql AS 'SELECT tenant_id,id FROM public.classrooms WHERE title=$1';
    `);
    await db.exec(await readFile('migrations/0343_classroom_transfer_requests.sql', 'utf8'));
    await db.query('INSERT INTO accounts VALUES ($1),($2)', [sender, recipient]);
    await db.query("INSERT INTO classrooms(tenant_id,id,title) VALUES ($1,$2,'A'),($1,$3,'B')", [
      tenant,
      source,
      target,
    ]);
    await db.query('INSERT INTO teachers VALUES ($1,$2,$3),($4,$5,$3)', [
      sender,
      source,
      tenant,
      recipient,
      target,
    ]);
    await db.query(
      "INSERT INTO classroom_student_seats VALUES ($1,$2,$3,'РЈС‡РµРЅРёРє','active',now())",
      [seat, tenant, source],
    );
    await db.query('INSERT INTO classroom_student_sessions VALUES ($1,NULL)', [seat]);
    const send = () =>
      db.query("SELECT request_status FROM classroom_transfer_request($1,$2,$3,'B',$4)", [
        sender,
        source,
        seat,
        request,
      ]);
    expect((await send()).rows).toEqual([{ request_status: 'pending' }]);
    expect((await send()).rows).toEqual([{ request_status: 'pending' }]);
    const archived = '00000000-0000-4000-8000-000000000099';
    await db.query(
      "INSERT INTO classrooms(tenant_id,id,title,archived_at) VALUES ($1,$2,'Archived',now())",
      [tenant, archived],
    );
    await db.query(
      'UPDATE classroom_transfer_requests SET destination_classroom_id=$1 WHERE id=$2',
      [archived, request],
    );
    const replacement = '00000000-0000-4000-8000-000000000098';
    expect(
      (
        await db.query("SELECT request_status FROM classroom_transfer_request($1,$2,$3,'B',$4)", [
          sender,
          source,
          seat,
          replacement,
        ])
      ).rows,
    ).toEqual([{ request_status: 'pending' }]);
    expect(
      (await db.query('SELECT status FROM classroom_transfer_requests WHERE id=$1', [request]))
        .rows,
    ).toEqual([{ status: 'rejected' }]);
    const decide = (actor: string) =>
      db.query(
        "SELECT classroom_transfer_decide($1,$2,$3,'approved',NULL,NULL,NULL,NULL,NULL,NULL,NULL,'[]') AS status",
        [actor, target, replacement],
      );
    expect((await decide(outsider)).rows).toEqual([{ status: 'unavailable' }]);
    expect((await db.query('SELECT classroom_id FROM classroom_student_seats')).rows).toEqual([
      { classroom_id: source },
    ]);
    expect((await decide(recipient)).rows).toEqual([{ status: 'approved' }]);
    expect((await decide(recipient)).rows).toEqual([{ status: 'approved' }]);
    expect((await db.query('SELECT classroom_id FROM classroom_student_seats')).rows).toEqual([
      { classroom_id: target },
    ]);
    expect(
      (await db.query('SELECT revoked_at IS NOT NULL AS revoked FROM classroom_student_sessions'))
        .rows,
    ).toEqual([{ revoked: true }]);
  } finally {
    await db.close();
  }
}, 30000);
