import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import type pg from 'pg';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { seedTeacher } from '../portal/helpers';

it('gates immutable course versions, complaints and editorial decisions on the app role', async () => {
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
    const plan = planMigrations('migrations');
    await applyPlan(
      client,
      plan.filter((m) => Number(m.version) < 388),
    );
    async function user(label: string) {
      const t = await seedTeacher(pool, label);
      const a = (
        await db.query<{ account_id: string; principal_id: string }>(
          'SELECT * FROM auth_account_for_user($1,$2)',
          [t.tenantId, t.teacherId],
        )
      ).rows[0]!;
      return { tenant: t.tenantId, id: a.principal_id, account: a.account_id };
    }
    const admin = await user('editor'),
      author = await user('teacher'),
      reader = await user('reader');
    await db.query(
      "INSERT INTO capability_grants(account_id,capability,state,policy_version,granted_by) VALUES($1,'platform_admin','verified','desk','admin')",
      [admin.account],
    );
    const course = randomUUID();
    await db.query(
      "INSERT INTO courses(id,tenant_id,owner_principal_id,title,visibility) VALUES($1,$2,$3,'Чтение','public')",
      [course, author.tenant, author.id],
    );
    const lesson = randomUUID();
    async function version(n: number) {
      await db.exec('RESET ROLE');
      await db.query(
        `INSERT INTO course_versions(tenant_id,course_id,version_number,title,outline,content_hash,published_by_principal_id)
 VALUES($1,$2,$3,'Курс',$6::jsonb,md5($4),$5)`,
        [
          author.tenant,
          course,
          n,
          String(n),
          author.id,
          JSON.stringify({
            sections: [
              {
                lessons: [
                  {
                    kind: 'material',
                    sourceLessonId: lesson,
                    title: 'Материал ' + n,
                    content: 'Инструкция ' + n,
                    blocks: [],
                  },
                ],
              },
            ],
          }),
        ],
      );
      await db.exec('SET ROLE asalab_app');
    }
    async function scalar(sql: string, args: unknown[]) {
      return (await db.query<{ value: unknown }>('SELECT ' + sql + ' AS value', args)).rows[0]!
        .value;
    }
    const act = (
      actor: string,
      action: string,
      revision: number,
      id = course,
      extra: Record<string, string> = {},
    ) =>
      scalar('knowledge_command($1,$2,$3,$4,$5)', [
        actor,
        action,
        id,
        revision,
        JSON.stringify({ reason: 'Проверьте схему', ...extra }),
      ]);
    const read = (
      actor: string,
      mode: string,
      id: string | null = ['own', 'detail', 'item', 'status'].includes(mode) ? course : null,
    ) => scalar("knowledge_desk($1,$2,$3,'all','',0)", [actor, mode, id]);
    const visible = () => scalar('knowledge_visible($1,$2)', [course, reader.id]);
    const inLibrary = () =>
      scalar('EXISTS(SELECT FROM course_catalogue_preview_v2($1,$2,$3,$4))', [
        course,
        reader.id,
        reader.account,
        reader.tenant,
      ]);
    await version(1);
    expect(await visible()).toBe(true);
    await db.exec('RESET ROLE');
    await applyPlan(client, plan);
    await db.exec('SET ROLE asalab_app');
    expect(await read(reader.id, 'desk')).toBeNull();
    expect(await read(admin.id, 'desk')).toMatchObject({
      items: [{ state: 'published', confirmed: false, authorId: author.account }],
    });
    expect(await visible()).toBe(true);
    expect(await scalar('EXISTS(SELECT FROM knowledge_inspect($1,$2))', [course, reader.id])).toBe(
      false,
    );
    expect(await scalar('EXISTS(SELECT FROM knowledge_inspect($1,$2))', [course, admin.id])).toBe(
      true,
    );
    expect(await act(author.id, 'confirm', 1)).toBeNull();
    await act(admin.id, 'confirm', 1);
    expect(await visible()).toBe(true);
    await act(reader.id, 'report', 0);
    await act(reader.id, 'report', 0);
    expect(await act(admin.id, 'hide', 2)).toEqual({ error: 'conflict' });
    expect(await read(admin.id, 'detail')).toMatchObject({
      revision: 3,
      reports: [{ reason: 'Проверьте схему' }],
    });
    const current = () =>
      scalar('(SELECT to_jsonb(v) FROM knowledge_course($1,$2) v)', [course, reader.id]);
    const journal = () =>
      scalar('(SELECT to_jsonb(v) FROM knowledge_list($1,$2) v)', [reader.id, reader.account]);
    const save = (v: string, mark = false, from: string | null = null) =>
      scalar('EXISTS(SELECT FROM knowledge_save($1,$2,$3,$4,$5,$6,$7))', [
        reader.id,
        reader.account,
        course,
        v,
        mark ? lesson : null,
        mark,
        from,
      ]);
    const first = ((await current()) as { version_id: string }).version_id;
    expect(await save(first)).toBe(true);
    expect(await save(first, true)).toBe(true);
    await act(admin.id, 'return', 3);
    expect(await visible()).toBe(false);
    expect(JSON.stringify(await read(author.id, 'messages'))).toContain('Проверьте схему');
    expect(await read(admin.id, 'detail')).toMatchObject({ reports: [] });
    await version(2);
    expect(await visible()).toBe(true);
    const pending = (await current()) as { latest_id: string };
    expect.soft(pending).toMatchObject({
      enrolled: true,
      version_id: first,
      latest_number: 2,
      outline: { sections: [] },
      pins: [],
    });
    expect.soft(await journal()).toMatchObject({ last_title: null });
    expect.soft(await save(first, true)).toBe(false);
    expect(await save(pending.latest_id, false, first)).toBe(true);
    expect(await save(pending.latest_id, true)).toBe(true);
    await db.exec('RESET ROLE');
    const exactCopyAvailable = (id: string) =>
      scalar('EXISTS(SELECT FROM course_catalogue_version_v2($1,$2,$3,$4,$5))', [
        course,
        id,
        reader.id,
        reader.account,
        reader.tenant,
      ]);
    expect(await exactCopyAvailable(first)).toBe(false);
    expect(await exactCopyAvailable(pending.latest_id)).toBe(true);
    expect(
      await scalar(
        'EXISTS(SELECT FROM knowledge_readings WHERE version_id=$1 AND NOT active AND $2=ANY(read_lesson_ids))',
        [first, lesson],
      ),
    ).toBe(true);
    await db.query(
      "INSERT INTO content_shares(tenant_id,subject_kind,subject_id,account_id,granted_by) VALUES($1,'course',$2,$3,$4)",
      [author.tenant, course, reader.account, author.id],
    );
    await db.exec('SET ROLE asalab_app');
    const share = (scope: string, actor = reader.id) =>
      scalar("content_is_visible('course',$1,$2,$3,$4,$5,$6,$4)", [
        course,
        scope,
        author.id,
        author.tenant,
        actor,
        reader.account,
      ]);
    expect(await share('teachers')).toBe(true);
    expect(await share('school')).toBe(true);
    await act(admin.id, 'block', 5);
    expect.soft(await share('teachers')).toBe(false);
    expect.soft(await share('school')).toBe(false);
    expect(await share('school', author.id)).toBe(true);
    await version(3);
    expect(await inLibrary()).toBe(false);
    expect(await act(admin.id, 'publish', 7)).toEqual({ error: 'invalid' });
    await act(admin.id, 'unblock', 7);
    await act(admin.id, 'publish', 8);
    expect(await visible()).toBe(true);
    const corrected = ((await current()) as { latest_id: string }).latest_id;
    expect(await save(corrected, false, pending.latest_id)).toBe(true);
    await version(4);
    expect(await current()).toMatchObject({ version_id: corrected, latest_number: 4 });
    expect(await visible()).toBe(true);
    expect(await inLibrary()).toBe(true);
    await act(author.id, 'withdraw', 10);
    expect(await inLibrary()).toBe(true);
    expect(await visible()).toBe(false);
    await version(5);
    expect(await inLibrary()).toBe(true);
    expect(await visible()).toBe(false);
    await act(author.id, 'publish', 12);
    expect(await visible()).toBe(true);
    const fifth = ((await current()) as { latest_id: string }).latest_id;
    expect(await save(fifth, false, corrected)).toBe(true);
    await act(author.id, 'describe', 13, course, { title: 'Новый заголовок', summary: 'Версия 5' });
    expect(await scalar('(SELECT title FROM knowledge_course($1,$2))', [course, reader.id])).toBe(
      'Новый заголовок',
    );
    expect(
      await scalar('(SELECT title FROM knowledge_catalogue($1,$2))', [reader.id, course]),
    ).toBe('Новый заголовок');
    expect.soft(await journal()).toMatchObject({ title: 'Новый заголовок', version_number: 5 });
    await act(reader.id, 'report', 0);
    await act(reader.id, 'report', 0, course, { reason: 'Уточнение к схеме' });
    expect
      .soft(await read(admin.id, 'detail'))
      .toMatchObject({ revision: 16, reports: [{ reason: 'Уточнение к схеме' }] });
    expect.soft(await act(admin.id, 'dismiss', 15)).toEqual({ error: 'conflict' });
    const post = { kind: 'article', title: 'Электроника', body: 'Длинная пластина' };
    expect(await act(author.id, 'create', 0, course, { ...post, kind: 'news' })).toBeNull();
    const own = ((await act(author.id, 'create', 0, course, post)) as { id: string }).id;
    expect(await read(admin.id, 'detail', own)).toBeNull();
    expect(await read(reader.id, 'own', own)).toBeNull();
    expect(await read(author.id, 'own', own)).toMatchObject({ body: post.body });
    expect(await act(reader.id, 'publish', 1, own)).toBeNull();
    await act(author.id, 'publish', 1, own);
    expect(await read(reader.id, 'item', own)).toMatchObject(post);
    expect(await read(author.id, 'mine', own)).toMatchObject({ items: [{ id: own }] });
    expect(await read(reader.id, 'mine', own)).toMatchObject({ items: [] });
    expect(await read(reader.id, 'feed')).toMatchObject({ items: [{ id: own }] });
    await act(author.id, 'edit', 2, own, { ...post, title: 'Исправленная статья' });
    expect(await read(reader.id, 'item', own)).toMatchObject({ title: 'Исправленная статья' });
    await act(author.id, 'withdraw', 3, own);
    expect(await read(reader.id, 'item', own)).toBeNull();
    await act(author.id, 'publish', 4, own);
    await act(admin.id, 'hide', 5, own);
    expect(await act(author.id, 'publish', 6, own)).toBeNull();
    expect(await act(author.id, 'edit', 6, own, post)).toBeNull();
    const { id } = (await act(admin.id, 'create', 0, course, post)) as { id: string };
    expect(await read(reader.id, 'item', id)).toBeNull();
    await act(admin.id, 'publish', 1, id);
    await act(admin.id, 'feature', 2, id);
    expect(await read(reader.id, 'item', id)).toMatchObject({ ...post, featured: true });
    expect(JSON.stringify(await read(reader.id, 'feed'))).not.toContain('authorId');
    await act(admin.id, 'remove', 3, id);
    expect(await read(reader.id, 'item', id)).toBeNull();
    expect(await read(reader.id, 'feed')).toEqual({ items: [], canWrite: false });
    await act(admin.id, 'restore', 4, id);
    expect(await read(reader.id, 'item', id)).toBeNull();
    const news = (
      (await act(admin.id, 'create', 0, course, { ...post, kind: 'news' })) as { id: string }
    ).id;
    await act(admin.id, 'publish', 1, news);
    expect(await read(reader.id, 'item', news)).toMatchObject({ kind: 'news' });
    await db.exec('RESET ROLE');
    await db.query(
      "UPDATE capability_grants SET state='revoked' WHERE account_id=$1 AND capability='educator'",
      [reader.account],
    );
    await db.exec('SET ROLE asalab_app');
    expect(await read(reader.id, 'mine')).toMatchObject({ canWrite: false });
    expect(await act(reader.id, 'create', 0, course, post)).toBeNull();
    await expect(db.query('SELECT * FROM knowledge_reports')).rejects.toMatchObject({
      code: '42501',
    });
  } finally {
    await db.close();
  }
}, 60000);
