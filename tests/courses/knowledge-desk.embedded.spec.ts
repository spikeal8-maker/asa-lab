import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import type pg from 'pg';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import {
  createEmptyThreeDDocument,
  createThreeDNode,
} from '../../contexts/three-d/domain/document';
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
    const post = { kind: 'article', title: 'Электроника', body: 'Длинная пластина\n[[lamp]]' };
    const settings = (actor: string, search = '') =>
      scalar("knowledge_desk($1,'settings',NULL,'all',$2,0)", [actor, search]);
    const configure = (actor: string, rules: object) =>
      scalar("knowledge_command($1,'requirements',NULL,NULL,$2)", [actor, JSON.stringify(rules)]);
    const optional = { requireSummary: false, requireCover: false };
    const required = { requireSummary: true, requireCover: true };
    const setThreshold = (actor: string, threshold: unknown) =>
      scalar("knowledge_command($1,'threshold',NULL,NULL,$2)", [
        actor,
        JSON.stringify({ threshold }),
      ]);
    expect(await settings(reader.id)).toBeNull();
    expect(await configure(reader.id, required)).toBeNull();
    for (const bad of [
      { requireCover: true },
      { ...required, requireSummary: 'true' },
      { ...required, id: author.id },
    ])
      expect(await configure(admin.id, bad)).toEqual({ error: 'invalid' });
    expect(await setThreshold(reader.id, 0)).toBeNull();
    expect(await settings(admin.id, 'reader')).toMatchObject({
      ...optional,
      articleThreshold: 10,
      editors: [],
      candidates: [{ id: reader.account, name: 'Педагог reader' }],
    });
    expect(await settings(admin.id, author.account)).toMatchObject({
      candidates: [{ id: author.account }],
    });
    expect(await read(admin.id, 'mine')).toMatchObject({
      ...optional,
      viewerName: 'Педагог editor',
      admin: true,
      canNews: true,
      canPublishArticle: true,
    });
    for (const invalid of [-1, 0.5, 1000001, '1'])
      expect(await setThreshold(admin.id, invalid)).toEqual({ error: 'invalid' });
    expect(await act(author.id, 'appoint', 0, author.account)).toBeNull();
    expect(await act(author.id, 'create', 0, course, { ...post, cover: randomUUID() })).toEqual({
      error: 'invalid',
    });
    expect(await act(author.id, 'create', 0, course, { ...post, kind: 'news' })).toBeNull();
    const own = ((await act(author.id, 'create', 0, course, post)) as { id: string }).id;
    expect(await read(admin.id, 'detail', own)).toBeNull();
    expect(await read(reader.id, 'own', own)).toBeNull();
    expect(await read(author.id, 'own', own)).toMatchObject({ body: post.body });
    expect(await act(reader.id, 'publish', 1, own)).toBeNull();
    expect(await act(author.id, 'publish', 1, own)).toEqual({ error: 'rating' });
    expect(await read(reader.id, 'item', own)).toBeNull();
    expect(await setThreshold(admin.id, 0)).toMatchObject({ articleThreshold: 0 });
    expect(await act(author.id, 'publish', 1, own)).toMatchObject({ revision: 2 });
    expect(await read(reader.id, 'item', own)).toMatchObject(post);
    expect(await read(author.id, 'mine', own)).toMatchObject({ items: [{ id: own }] });
    expect(await read(reader.id, 'mine', own)).toMatchObject({ items: [] });
    expect(await read(reader.id, 'feed')).toMatchObject({ items: [{ id: own, circuit: true }] });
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
    const published = (await read(reader.id, 'item', id)) as { date: string };
    await act(admin.id, 'feature', 2, id);
    expect(await read(reader.id, 'item', id)).toMatchObject({
      ...post,
      featured: true,
      date: published.date,
    });
    expect(await read(reader.id, 'feed')).toMatchObject({
      items: [{ id, date: published.date, orderDate: expect.any(String) }],
    });
    expect(JSON.stringify(await read(reader.id, 'feed'))).not.toContain('authorId');
    await act(admin.id, 'remove', 3, id);
    expect(await read(reader.id, 'item', id)).toBeNull();
    expect(await read(reader.id, 'feed')).toEqual({ items: [], canWrite: true, canNews: false });
    await act(admin.id, 'restore', 4, id);
    expect(await read(reader.id, 'item', id)).toBeNull();
    const news = (
      (await act(admin.id, 'create', 0, course, { ...post, kind: 'news' })) as { id: string }
    ).id;
    await act(admin.id, 'publish', 1, news);
    expect(await read(reader.id, 'item', news)).toMatchObject({ kind: 'news' });
    // Applying a policy must never silently withdraw a prior publication.
    expect(await configure(admin.id, required)).toMatchObject(required);
    expect(await read(admin.id, 'desk')).toMatchObject({
      ...required,
      viewerName: 'Педагог editor',
    });
    expect(await read(author.id, 'mine')).toMatchObject({
      ...required,
      viewerName: 'Педагог teacher',
    });
    expect(await read(author.id, 'feed')).not.toHaveProperty('viewerName');
    expect(await read(reader.id, 'item', news)).toMatchObject({ kind: 'news', title: post.title });
    expect(await act(admin.id, 'edit', 2, news, { ...post, title: 'Плохая правка' })).toEqual({
      error: 'summary_cover_required',
    });
    expect(await read(reader.id, 'item', news)).toMatchObject({ title: post.title });
    expect(await act(admin.id, 'edit', 2, news, { ...post, summary: 'Резюме' })).toEqual({
      error: 'cover_required',
    });
    expect(await act(admin.id, 'edit', 2, news, { ...post, body: 'Коротко' })).toEqual({
      error: 'publication_incomplete',
    });
    // Private changes can start with one field, but each write retains compare-and-set.
    const partial = { kind: 'article', title: 'Э', draftKey: randomUUID().replaceAll('-', '') };
    expect(
      await act(author.id, 'create', 0, course, { kind: 'article', body: ' \n\u00a0' }),
    ).toEqual({ error: 'draft_empty' });
    expect(
      await act(author.id, 'create', 0, course, { ...partial, title: 'Э'.repeat(181) }),
    ).toEqual({ error: 'invalid' });
    const created = (await act(author.id, 'create', 0, course, partial)) as {
      id: string;
      revision: number;
    };
    const draftId = created.id;
    expect(created).toEqual({ id: draftId, revision: 1 });
    expect(await act(author.id, 'create', 0, course, partial)).toEqual({
      ...created,
      needsEdit: false,
    });
    expect(await act(author.id, 'create', 0, course, { ...partial, title: 'Новая мысль' })).toEqual(
      { ...created, needsEdit: true },
    );
    expect(await act(author.id, 'edit', 1, draftId, { body: 'И' })).toEqual({
      id: draftId,
      revision: 2,
    });
    expect(await act(author.id, 'edit', 1, draftId, post)).toEqual({ error: 'conflict' });
    expect(await act(author.id, 'create', 0, course, partial)).toEqual({ error: 'conflict' });
    expect(await act(author.id, 'edit', 2, draftId, { summary: 'С' })).toEqual({
      id: draftId,
      revision: 3,
    });
    expect(await act(author.id, 'edit', 3, draftId, {})).toEqual({ error: 'draft_empty' });
    expect(await act(author.id, 'publish', 3, draftId, post)).toEqual({
      error: 'publication_incomplete',
    });
    expect(await act(author.id, 'edit', 3, draftId, post)).toEqual({ id: draftId, revision: 4 });
    expect(await act(author.id, 'publish', 4, draftId, { summary: 'Подмена' })).toEqual({
      error: 'summary_cover_required',
    });
    // The automatic cover must come from an access-checked image, not [[lamp]]
    // or an arbitrary URL. Test removal against the new body on live edits.
    const locator = "decode('004153414d01','hex')||uuid_send($2)||$3::bytea||int4send(42)";
    const params = [author.id, author.tenant, Buffer.alloc(32, 8)];
    expect(
      await scalar(
        '(SELECT result FROM knowledge_reserve_media($1,' + locator + ",'image/png',42))",
        params,
      ),
    ).toBe('reserved');
    const image = (await scalar(
      'knowledge_store_media($1,' + locator + ",'image/png')",
      params,
    )) as string;
    const illustrated = { ...post, body: post.body + '\n[[image:' + image + ']] Пример' };
    const vk = '[[embed:https://vkvideo.ru/video_ext.php?oid=-12&id=987]]';
    const rutube = '[[embed:https://rutube.ru/play/embed/0123456789abcdef0123456789abcdef]]';
    const players = ('\t' + vk + ' Подпись ' + rutube + '\r\n\u00a0' + rutube + '\t\r\n').repeat(4);
    const youtube = '[[embed:https://www.youtube-nocookie.com/embed/M7lc1UVf-VE?playsinline=1]]';
    const pictures = ('[[image:' + image + ']] Подпись ' + vk + '\n').repeat(32);
    const full = players.replace(vk, youtube) + pictures + 'В тексте ' + rutube;
    const mixed = (await act(author.id, 'create', 0, course, { ...post, body: full })) as {
      id: string;
    };
    expect(mixed).toMatchObject({ revision: 1 });
    expect(await act(author.id, 'edit', 1, mixed.id, { ...post, body: players + youtube })).toEqual(
      {
        error: 'invalid',
      },
    );
    expect(
      await act(author.id, 'edit', 1, mixed.id, {
        ...post,
        body: full + '\n[[image:' + image + ']]',
      }),
    ).toEqual({ error: 'invalid' });
    await db.exec('RESET ROLE');
    expect(
      await scalar('(SELECT count(*)::integer FROM knowledge_media_links WHERE edition=$1)', [
        mixed.id,
      ]),
    ).toBe(1);
    await db.exec('SET ROLE asalab_app');
    expect(await act(author.id, 'edit', 4, draftId, { cover: image })).toEqual({
      id: draftId,
      revision: 5,
    });
    expect(await act(author.id, 'edit', 5, draftId, { ...illustrated, cover: '' })).toEqual({
      id: draftId,
      revision: 6,
    });
    expect(await act(author.id, 'publish', 6, draftId)).toEqual({ error: 'summary_required' });
    expect(await configure(admin.id, { ...required, requireSummary: false })).toMatchObject({
      requireSummary: false,
      requireCover: true,
    });
    expect(await act(author.id, 'publish', 6, draftId)).toEqual({ id: draftId, revision: 7 });
    expect(await read(reader.id, 'item', draftId)).toMatchObject({ cover: image });
    expect(await act(author.id, 'edit', 7, draftId, post)).toEqual({ error: 'cover_required' });
    expect(await act(author.id, 'edit', 7, draftId, { ...post, cover: image })).toEqual({
      id: draftId,
      revision: 8,
    });
    expect(await configure(admin.id, { ...required, requireCover: false })).toMatchObject({
      requireSummary: true,
      requireCover: false,
    });
    expect(await act(author.id, 'edit', 8, draftId, { ...post, summary: '\t\n\u00a0' })).toEqual({
      error: 'summary_required',
    });
    expect(await act(admin.id, 'edit', 2, news, { ...post, summary: 'Сегодня' })).toEqual({
      id: news,
      revision: 3,
    });
    expect(await act(admin.id, 'return', 8, draftId)).toMatchObject({ revision: 9 });
    expect(await act(author.id, 'edit', 9, draftId, partial)).toEqual({
      id: draftId,
      revision: 10,
    });
    expect(await act(author.id, 'publish', 10, draftId)).toEqual({
      error: 'publication_incomplete',
    });
    expect(await act(admin.id, 'edit', 5, id, partial)).toEqual({
      error: 'publication_incomplete',
    });
    expect(await configure(admin.id, optional)).toMatchObject(optional);
    // Moderators retain the report on a withdrawn edition, never the owner's
    // subsequent private edits. Guessing a draft ID grants no moderation action.
    const deskForDraft = (filter: string, search = '') =>
      scalar("knowledge_desk($1,'desk',$2,$3,$4,0)", [admin.id, draftId, filter, search]);
    const mayRead = (actor: string) =>
      scalar('EXISTS(SELECT FROM knowledge_read_media($1,$2))', [actor, image]);
    for (const action of ['publish', 'block', 'return', 'remove'])
      expect(await act(admin.id, action, 10, draftId)).toBeNull();
    expect(await act(author.id, 'edit', 10, draftId, illustrated)).toMatchObject({ revision: 11 });
    expect(await act(author.id, 'publish', 11, draftId)).toMatchObject({ revision: 12 });
    expect(await mayRead(reader.id)).toBe(true);
    await act(reader.id, 'report', 0, draftId);
    expect(await act(author.id, 'withdraw', 13, draftId)).toMatchObject({ revision: 14 });
    expect(
      await act(author.id, 'edit', 14, draftId, {
        ...illustrated,
        title: 'Закрытый черновик',
        summary: 'Приватно',
        cover: image,
      }),
    ).toMatchObject({ revision: 15 });
    expect(await deskForDraft('all')).toMatchObject({ items: [] });
    expect(await deskForDraft('reports', 'Закрытый')).toMatchObject({ items: [] });
    expect(await deskForDraft('reports')).toMatchObject({
      items: [
        {
          title: 'Снятая публикация',
          summary: null,
          cover: null,
          circuit: false,
          privateDraft: true,
          reports: 1,
        },
      ],
    });
    expect(await read(admin.id, 'detail', draftId)).toMatchObject({
      body: null,
      cover: null,
      reports: [{ reason: 'Проверьте схему' }],
    });
    expect(await read(author.id, 'own', draftId)).toMatchObject({
      body: illustrated.body,
      cover: image,
    });
    expect(await mayRead(admin.id)).toBe(false);
    expect(await mayRead(reader.id)).toBe(false);
    expect(await mayRead(author.id)).toBe(true);
    expect(await act(admin.id, 'publish', 15, draftId)).toBeNull();
    expect(await act(admin.id, 'block', 15, draftId)).toMatchObject({ revision: 16 });
    expect(await mayRead(admin.id)).toBe(false);
    expect(await read(admin.id, 'detail', draftId)).toMatchObject({ body: null, cover: null });
    expect(await act(admin.id, 'remove', 16, draftId)).toMatchObject({ revision: 17 });
    expect(await act(admin.id, 'restore', 17, draftId)).toMatchObject({ revision: 18 });
    expect(await read(admin.id, 'detail', draftId)).toBeNull();
    expect(await act(admin.id, 'publish', 18, draftId)).toBeNull();
    expect(await read(author.id, 'mine', draftId)).toMatchObject({
      items: [{ state: 'draft', title: 'Закрытый черновик' }],
    });
    expect(await read(reader.id, 'item', draftId)).toBeNull();
    await db.exec('RESET ROLE');
    expect(
      await scalar(
        "(SELECT count(*)::integer FROM administrative_audit_events WHERE action='knowledge.requirements' AND actor_principal_id=$1 AND result='succeeded')",
        [admin.id],
      ),
    ).toBe(4);
    expect(
      await scalar(
        "(SELECT count(*)::integer FROM administrative_audit_events WHERE action='knowledge.requirements' AND target_id='summary=true,cover=true')",
        [],
      ),
    ).toBe(1);
    await db.query(
      "UPDATE capability_grants SET state='revoked' WHERE account_id=$1 AND capability='educator'",
      [reader.account],
    );
    await db.exec('SET ROLE asalab_app');
    // No teacher privilege is required for a personal draft. News remains a distinct assignment.
    expect(await setThreshold(admin.id, 10)).toMatchObject({ articleThreshold: 10 });
    expect(await read(reader.id, 'mine')).toMatchObject({
      canWrite: true,
      canNews: false,
      canPublishArticle: false,
      rating: 0,
      articleThreshold: 10,
      admin: false,
    });
    const draft = ((await act(reader.id, 'create', 0, course, post)) as { id: string }).id;
    expect(await act(reader.id, 'publish', 1, draft)).toEqual({ error: 'rating' });
    expect(await act(admin.id, 'appoint', 0, reader.account)).toMatchObject({
      editors: [{ id: reader.account }],
    });
    expect(await read(reader.id, 'feed')).toMatchObject({ canNews: true });
    expect(await read(reader.id, 'desk')).toBeNull();
    expect(await act(reader.id, 'publish', 1, draft)).toEqual({ error: 'rating' });
    expect(await act(reader.id, 'edit', 2, news, post)).toBeNull();
    const update = { ...post, kind: 'news' };
    const assigned = ((await act(reader.id, 'create', 0, course, update)) as { id: string }).id;
    expect(await act(reader.id, 'publish', 1, assigned)).toMatchObject({ revision: 2 });
    expect(
      await act(admin.id, 'edit', 2, assigned, { ...update, title: 'Точная новость' }),
    ).toMatchObject({ revision: 3 });
    expect(await read(author.id, 'item', assigned)).toMatchObject({
      title: 'Точная новость',
      kind: 'news',
    });
    expect(await act(admin.id, 'revoke', 0, reader.account)).toMatchObject({ editors: [] });
    expect(await read(reader.id, 'feed')).toMatchObject({ canNews: false });
    expect(await act(reader.id, 'create', 0, course, update)).toBeNull();
    expect(await act(reader.id, 'edit', 3, assigned, post)).toBeNull();
    expect(await act(reader.id, 'withdraw', 3, assigned)).toMatchObject({ revision: 4 });
    expect(await act(reader.id, 'publish', 4, assigned)).toBeNull();

    // Active evidence at the exact threshold unlocks publication. A stale balance
    // must not allow a public edit after the project is moved to trash.
    const project = randomUUID();
    await db.exec('RESET ROLE');
    await db.transaction(async (tx) => {
      await tx.query("SELECT set_config('app.tenant_id',$1,true)", [reader.tenant]);
      await tx.query(
        "INSERT INTO projects(id,tenant_id,project_scope,module_key,title,owner_principal_id,license) VALUES($1,$2,'personal','three-d','Модель',$3,'reserved')",
        [project, reader.tenant, reader.id],
      );
      await tx.query("SELECT record_project_writer_evidence($1,$2,'native',NULL)", [
        reader.id,
        project,
      ]);
      await tx.query(
        'INSERT INTO project_drafts(project_id,tenant_id,document_json,updated_by_principal_id,revision) VALUES($1,$2,$3,$4,2)',
        [
          project,
          reader.tenant,
          JSON.stringify({
            ...createEmptyThreeDDocument(),
            nodes: [createThreeDNode('box', randomUUID())],
          }),
          reader.id,
        ],
      );
    });
    await db.exec('SET ROLE asalab_app');
    expect(await act(reader.id, 'publish', 1, draft)).toMatchObject({ revision: 2 });
    expect(await read(reader.id, 'mine')).toMatchObject({ canPublishArticle: true, rating: 10 });
    expect(await read(reader.id, 'feed')).not.toHaveProperty('rating');
    await db.exec('RESET ROLE');
    await db.query("UPDATE projects SET status='trashed' WHERE id=$1", [project]);
    await db.exec('SET ROLE asalab_app');
    expect(await act(reader.id, 'edit', 2, draft, { ...post, title: 'Не публиковать' })).toEqual({
      error: 'rating',
    });
    expect(await read(author.id, 'item', draft)).toMatchObject({ title: post.title });
    expect(await act(reader.id, 'withdraw', 2, draft)).toMatchObject({ revision: 3 });
    expect(await act(reader.id, 'edit', 3, draft, post)).toMatchObject({ revision: 4 });
    expect(await act(reader.id, 'publish', 4, draft)).toEqual({ error: 'rating' });
    // A suspended account is not an eligible writer or a candidate for a new grant.
    await db.exec('RESET ROLE');
    await db.query("UPDATE accounts SET status='suspended' WHERE id=$1", [reader.account]);
    expect(
      await scalar(
        "(SELECT count(*)::integer FROM administrative_audit_events WHERE action IN ('knowledge.threshold','knowledge.appoint','knowledge.revoke'))",
        [],
      ),
    ).toBe(4);
    await db.exec('SET ROLE asalab_app');
    expect(await act(admin.id, 'appoint', 0, reader.account)).toEqual({ error: 'invalid' });
    expect(await settings(admin.id, reader.account)).toMatchObject({ candidates: [] });
    expect(await read(reader.id, 'feed')).toMatchObject({ canWrite: false, canNews: false });
    expect(await act(reader.id, 'create', 0, course, post)).toBeNull();
    await expect(db.query('SELECT * FROM knowledge_policy')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(db.query('SELECT * FROM knowledge_news_editors')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(db.query('SELECT * FROM knowledge_reports')).rejects.toMatchObject({
      code: '42501',
    });
  } finally {
    await db.close();
  }
}, 60000);
