import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import type pg from 'pg';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { ratingActor } from '../student-progress/personal-rating-fixture';

type Actor = { id: string; hash: string };
type Entry = { id: string; revision: number; reported: boolean; body: string; reasons?: string[] };
type Result = {
  error?: string;
  items: Entry[];
  item: Entry;
  nextBefore: string | null;
  liked: boolean;
  likeCount: number;
  commentCount: number;
};

it('limits discussions to live publications and valid sessions, serializes votes, reports and comments', async () => {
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
    async function user() {
      const { teacher, owner, args } = await ratingActor(pool);
      return {
        teacher,
        account: owner.account_id as string,
        id: owner.principal_id as string,
        hash: args[3] as string,
      };
    }
    const admin = await user(),
      author = await user(),
      reader = await user(),
      other = await user();
    await db.query(
      "INSERT INTO capability_grants(account_id,capability,state,policy_version,granted_by) VALUES($1,'platform_admin','verified','desk','admin')",
      [admin.account],
    );
    const classroom = randomUUID(),
      teacher = reader.teacher;
    await db.query(
      "INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by) VALUES($1,$2,$3,$4,'Чтение',$5)",
      [classroom, teacher.tenantId, teacher.schoolId, teacher.periodId, teacher.teacherId],
    );
    await db.query(
      "INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role) VALUES($1,$2,$3,$4,'owner')",
      [teacher.tenantId, classroom, teacher.teacherId, reader.account],
    );
    const privateLabel = 'Личная подпись ученика 6Б';
    const publicName = 'Публичный автор';
    await db.query('UPDATE profiles SET display_name=$2 WHERE account_id=$1', [
      reader.account,
      publicName,
    ]);
    const seatId = (
      await db.query<{ id: string }>(
        'SELECT id FROM classroom_management_add_seat($1,$2,$3,$4,true)',
        [reader.account, classroom, privateLabel, randomUUID().slice(0, 8)],
      )
    ).rows[0]!.id;
    const seat = {
      id: (await db.query<{ id: string }>('SELECT id FROM principals WHERE seat_id=$1', [seatId]))
        .rows[0]!.id,
      hash: randomUUID().replaceAll('-', '').repeat(2),
    };
    await db.query("UPDATE classroom_student_seats SET status='active',account_id=$2 WHERE id=$1", [
      seatId,
      reader.account,
    ]);
    await db.query(
      'INSERT INTO classroom_seat_credentials(seat_id,credential_hash,version,last_request_id,issued_by_account_id) VALUES($1,$2,1,$3,$4)',
      [seatId, seat.hash, randomUUID(), reader.account],
    );
    await db.query(
      "INSERT INTO classroom_student_sessions(seat_id,token_hash,expires_at,credential_version) VALUES($1,$2,now()+interval '1 hour',1)",
      [seatId, seat.hash],
    );
    await db.query(
      "INSERT INTO learner_identity_links(id,tenant_id,school_id,learner_identity_id,link_kind,account_id) SELECT $1,tenant_id,school_id,learner_identity_id,'account',$2 FROM learner_identity_links WHERE seat_id=$3",
      [randomUUID(), reader.account, seatId],
    );
    const course = randomUUID(),
      article = randomUUID(),
      news = randomUUID();
    await db.query(
      "INSERT INTO courses(id,tenant_id,owner_principal_id,title,visibility) VALUES($1,$2,$3,'Чтение','public')",
      [course, author.teacher.tenantId, author.id],
    );
    await db.query(
      "INSERT INTO course_versions(tenant_id,course_id,version_number,title,outline,content_hash,published_by_principal_id) VALUES($1,$2,1,'Курс','{\"sections\":[]}'::jsonb,md5('outline'),$3)",
      [author.teacher.tenantId, course, author.id],
    );
    await db.query(
      "INSERT INTO knowledge_editions(id,kind,author,title,state) VALUES($1,'article',$3,'Светодиод','published'),($2,'news',$4,'Новость','published')",
      [article, news, author.id, admin.id],
    );
    const asAdmin = async (sql: string, params: unknown[]) => {
      await db.exec('RESET ROLE');
      await db.query(sql, params);
      await db.exec('SET ROLE asalab_app');
    };
    await db.exec('SET ROLE asalab_app');
    const api = async (
      who: Actor,
      mode: string,
      ids: string[],
      body: unknown = {},
      before: string | null = null,
    ) =>
      (
        await db.query<{ result: Result }>(
          'SELECT knowledge_community($1,$2,$3,$4,$5,$6) AS result',
          [who.id, who.hash, mode, ids, before, JSON.stringify(body)],
        )
      ).rows[0]!.result;
    const write = (who: Actor, command: unknown, id = article) => api(who, 'write', [id], command);
    const page = (who: Actor, id = article) => api(who, 'discussion', [id]);
    const vote = { action: 'like', liked: true };
    const add = { action: 'add', body: 'Важный вопрос', mutationId: randomUUID() };
    const forbidden = { error: 'forbidden' };
    const gone = { error: 'not_available' };
    await expect(db.query('SELECT * FROM knowledge_comments')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      db.query("SELECT knowledge_community_write($1,ARRAY[$1::uuid],true,$2,'{}')", [
        reader.id,
        article,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    expect(await page({ ...reader, hash: author.hash })).toEqual({ error: 'unauthorized' });
    expect(await page(seat)).toMatchObject({ canComment: false, admin: false });
    expect(await write(seat, add)).toEqual(forbidden);
    expect(await write(author, vote)).toEqual(forbidden);
    expect(await write(reader, vote)).toMatchObject({ liked: true, likeCount: 1 });
    expect(await write(seat, vote)).toMatchObject({ likeCount: 1 });
    expect(await write(seat, { action: 'like', liked: false })).toMatchObject({
      likeCount: 0,
      liked: false,
    });
    expect(await write(reader, vote)).toMatchObject({ likeCount: 1 });
    expect(await write(reader, vote, course)).toMatchObject({ likeCount: 1 });
    expect(await write(reader, vote, news)).toMatchObject({ likeCount: 1 });
    for (let i = 0; i < 60; i++) {
      const liked = i % 2 === 0;
      expect(await write(other, { action: 'like', liked }, news)).toMatchObject({
        liked,
        likeCount: liked ? 2 : 1,
      });
    }
    expect(await write(other, vote, news)).toEqual({ error: 'too_many_requests' });
    expect(await write(other, { action: 'like', liked: false }, news)).toMatchObject({
      liked: false,
      likeCount: 1,
    });
    expect((await api(reader, 'counts', [article, news, course])).items).toHaveLength(3);
    await asAdmin('UPDATE courses SET archived_at=now() WHERE id=$1', [course]);
    expect(await page(reader, course)).toEqual(gone);
    expect(await write(reader, vote, course)).toEqual(gone);
    expect((await api(reader, 'counts', [course])).items).toEqual([]);

    const first = await write(reader, add);
    expect(first).toMatchObject({
      commentCount: 1,
      item: { body: add.body, mine: true, revision: 1, reported: false },
    });
    expect(await write(reader, add)).toEqual(first);
    expect((await page(other)).items[0]).toMatchObject({ authorName: publicName });
    expect(await write(reader, { ...add, body: 'Повтор' })).toEqual({ error: 'conflict' });
    const target = { commentId: first.item.id, revision: 1 };
    const edit = { ...target, action: 'edit', body: 'Исправленный вопрос' };
    expect(await write(admin, edit)).toEqual(forbidden);
    expect(await write(reader, edit, news)).toEqual(gone);
    expect(await write(reader, edit)).toMatchObject({ item: { revision: 2, edited: true } });
    expect(await write(reader, { ...target, action: 'delete' })).toEqual({ error: 'conflict' });
    const report = { ...target, action: 'report', revision: 2, reason: 'Спам' };
    expect(await write(reader, report)).toEqual(forbidden);
    expect(await write(seat, report)).toEqual(forbidden);
    expect((await page(seat)).items[0]).toMatchObject({
      mine: false,
      canReport: false,
      canDelete: false,
    });
    expect(await write(other, report)).toMatchObject({ item: { revision: 3, reported: true } });
    expect(await write(other, report)).toMatchObject({ item: { revision: 3 } });
    expect(await write(author, { ...target, revision: 3, action: 'delete' })).toEqual(forbidden);
    expect(await api(other, 'reports', [])).toEqual(forbidden);
    expect((await page(reader)).items[0]).not.toHaveProperty('reasons');
    expect((await api(admin, 'reports', [])).items).toMatchObject([
      { editionId: article, kind: 'article', reportCount: 1, reasons: ['Спам'] },
    ]);
    for (const state of ['hidden', 'blocked', 'revision', 'draft', 'removed']) {
      await asAdmin('UPDATE knowledge_editions SET state=$1 WHERE id=$2', [state, article]);
      expect(await page(reader)).toEqual(gone);
      expect(await write(reader, add)).toEqual(gone);
      expect((await api(admin, 'reports', [])).items).toEqual([]);
      expect((await api(reader, 'counts', [article])).items).toEqual([]);
    }
    await asAdmin("UPDATE knowledge_editions SET state='published' WHERE id=$1", [article]);
    const dismiss = { ...target, action: 'dismiss', revision: 3 };
    expect(await write(author, dismiss)).toEqual(forbidden);
    expect(await write(admin, dismiss)).toMatchObject({ ok: true });
    expect((await api(admin, 'reports', [])).items).toEqual([]);
    expect(await write(other, { ...report, revision: 4 })).toMatchObject({ item: { revision: 5 } });
    expect(await write(admin, { ...target, action: 'delete', revision: 5 })).toMatchObject({
      commentCount: 0,
    });
    expect(await write(reader, add)).toEqual({ error: 'conflict' });
    expect((await page(reader)).items).toEqual([]);
    await asAdmin(
      'UPDATE classrooms SET safe_mode_default=false,standard_student_access=true WHERE id=$1',
      [classroom],
    );
    await asAdmin('UPDATE classroom_student_seats SET safe_mode=false WHERE id=$1', [seatId]);
    expect(await page(seat)).toMatchObject({ canComment: true });
    const student = await write(seat, add);
    expect(student).toMatchObject({ commentCount: 1, item: { authorName: 'Участник' } });
    const viewedByOther = await page(other);
    expect(viewedByOther.items).toMatchObject([{ authorName: 'Участник', mine: false }]);
    for (const hidden of [
      privateLabel,
      publicName,
      seatId,
      seat.id,
      reader.id,
      reader.account,
      classroom,
    ]) {
      expect(JSON.stringify(viewedByOther)).not.toContain(hidden);
    }
    expect(
      await write(other, { ...report, commentId: student.item.id, revision: 1 }),
    ).toMatchObject({ item: { authorName: 'Участник' } });
    expect((await api(admin, 'reports', [])).items).toMatchObject([{ authorName: 'Участник' }]);
    await asAdmin('UPDATE classroom_student_seats SET safe_mode=true WHERE id=$1', [seatId]);
    expect(await write(seat, { ...edit, commentId: student.item.id })).toEqual(forbidden);
    expect(
      await write(seat, { action: 'delete', revision: 2, commentId: student.item.id }),
    ).toMatchObject({ commentCount: 0 });

    for (const who of [author, other, admin]) {
      for (let i = 0; i < 10; i++)
        expect(await write(who, { ...add, mutationId: randomUUID() })).toMatchObject({ ok: true });
    }
    expect(await write(other, { ...add, mutationId: randomUUID() })).toEqual({
      error: 'too_many_requests',
    });
    const head = await page(reader);
    expect(head.items).toHaveLength(20);
    expect(head.nextBefore).toBe(head.items[19]!.id);
    const tail = await api(reader, 'discussion', [article], {}, head.nextBefore);
    for (const [index, entry] of head.items.entries()) {
      expect(
        await write(index < 10 ? reader : author, { ...report, commentId: entry.id, revision: 1 }),
      ).toMatchObject({ ok: true });
    }
    const lastReport = { ...report, commentId: tail.items[0]!.id, revision: 1 };
    expect(await write(reader, lastReport)).toEqual({ error: 'too_many_requests' });
    expect(await write(admin, lastReport)).toMatchObject({ ok: true });
    const queue = await api(admin, 'reports', []);
    expect(queue.items).toHaveLength(20);
    expect(queue.nextBefore).toBe(head.nextBefore);
    expect(
      await write(admin, { action: 'delete', revision: 1, commentId: head.nextBefore }),
    ).toEqual({ error: 'conflict' });
    expect(
      await write(admin, { action: 'delete', revision: 2, commentId: head.nextBefore }),
    ).toMatchObject({ commentCount: 29 });
    expect((await api(admin, 'reports', [], {}, queue.nextBefore)).items).toMatchObject([
      { id: tail.items[0]!.id },
    ]);
    expect((await api(reader, 'discussion', [article], {}, head.nextBefore)).items).toHaveLength(
      10,
    );
    await asAdmin('UPDATE sessions_v2 SET revoked_at=now() WHERE principal_id=$1', [reader.id]);
    expect(await page(reader)).toEqual({ error: 'unauthorized' });
  } finally {
    await db.close();
  }
}, 60000);
