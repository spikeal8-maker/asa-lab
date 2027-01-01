import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import type pg from 'pg';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { seedTeacher } from '../portal/helpers';

it('authorizes media through current knowledge editions, including cover overrides and removal', async () => {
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
    const admin = await user('moderator'),
      author = await user('writer'),
      reader = await user('reader');
    await db.query(
      "INSERT INTO capability_grants(account_id,capability,state,policy_version,granted_by) VALUES($1,'platform_admin','verified','desk','admin')",
      [admin.account],
    );
    await db.exec('UPDATE knowledge_policy SET article_threshold=0');
    const course = randomUUID();
    await db.query(
      "INSERT INTO courses(id,tenant_id,owner_principal_id,title,visibility) VALUES($1,$2,$3,'Чтение','public')",
      [course, author.tenant, author.id],
    );
    await db.query(
      `INSERT INTO course_versions(tenant_id,course_id,version_number,title,outline,content_hash,published_by_principal_id)
      VALUES($1,$2,1,'Курс','{"sections":[]}'::jsonb,md5('outline'),$3)`,
      [author.tenant, course, author.id],
    );
    await db.exec('SET ROLE asalab_app');
    async function scalar<T>(sql: string, ...args: unknown[]) {
      return (await db.query<{ value: T }>('SELECT ' + sql + ' AS value', args)).rows[0]!.value;
    }
    const locator = "decode('004153414d01','hex')||uuid_send($2)||$3::bytea||int4send($5)";
    const reserve = (actor: string, tenant: string, type: string, seed: number, bytes = 42) =>
      scalar<string | null>(
        '(SELECT result FROM knowledge_reserve_media($1,' + locator + ',$4,$6))',
        actor,
        tenant,
        Buffer.alloc(32, seed),
        type,
        bytes,
        bytes,
      );
    const finalize = (actor: string, tenant: string, type: string, seed: number) =>
      scalar<string>(
        'knowledge_store_media($1,' + locator + ',$4)',
        actor,
        tenant,
        Buffer.alloc(32, seed),
        type,
        42,
      );
    const store = async (actor: string, tenant: string, type: string, seed: number) => {
      expect(await reserve(actor, tenant, type, seed)).toBe('reserved');
      return finalize(actor, tenant, type, seed);
    };
    const readable = (actor: string, file: string) =>
      scalar<boolean>('EXISTS(SELECT FROM knowledge_read_media($1,$2))', actor, file);
    const change = (
      actor: string,
      action: string,
      id: string | null,
      revision: number,
      data: Record<string, string> = {},
    ) =>
      scalar<{ id: string; revision: number }>(
        'knowledge_command($1,$2,$3,$4,$5)',
        actor,
        action,
        id,
        revision,
        JSON.stringify({ title: 'Устройство цепи', reason: 'Уточнить схему', ...data }),
      );
    const itemCover = (id: string) =>
      scalar<string>("knowledge_desk($1,'item',$2,'all','',0)->>'cover'", reader.id, id);
    const courseCover = () => scalar<string>('knowledge_course_cover($1,$2)', course, reader.id);
    expect(await reserve(author.id, reader.tenant, 'image/png', 0)).toBeNull();
    expect(await reserve(author.id, author.tenant, 'image/svg+xml', 0)).toBeNull();
    expect(await finalize(author.id, author.tenant, 'image/png', 1)).toBeNull();
    const image = await store(author.id, author.tenant, 'image/png', 1);
    expect(image).toBeTruthy();
    expect(await reserve(author.id, author.tenant, 'image/png', 1)).toBe('ready');
    expect(await finalize(author.id, author.tenant, 'image/png', 1)).toEqual(image);
    const cover = await store(author.id, author.tenant, 'image/jpeg', 2);
    const video = await store(author.id, author.tenant, 'video/mp4', 3);
    const html = await store(author.id, author.tenant, 'text/plain', 4);
    const stray = await store(reader.id, reader.tenant, 'image/webp', 5);
    expect(await readable(author.id, image)).toBe(true);
    expect(await readable(reader.id, image)).toBe(false);
    expect(await readable(admin.id, image)).toBe(false);
    const body = [
      'Введение',
      '[[image:' + image + ']] Рис. 1',
      '[[html:' + html + ']]',
      '[[video:' + video + ']]',
    ].join('\r\n');
    const draft = { kind: 'article', body };
    for (const bad of [
      { cover: stray },
      { cover: video },
      { body: '[[image:' + html + ']]' },
      { body: '[[image:bad-id]]' },
      { body: '[[image:' + stray + ']]' },
      { body: '\u00a0[[image:' + stray + ']]' },
      { body: ('[[image:' + image + ']]\n').repeat(41) },
      { body: ('[[video:' + video + ']]\n').repeat(9) },
    ]) {
      expect(await change(author.id, 'create', null, 0, { ...draft, ...bad })).toEqual({
        error: 'invalid',
      });
    }
    const { id } = await change(author.id, 'create', null, 0, draft);
    expect(await readable(admin.id, html)).toBe(false);
    expect(await readable(reader.id, video)).toBe(false);
    await change(author.id, 'publish', id, 1);
    expect(await itemCover(id)).toEqual(image);
    for (const file of [image, video, html]) expect(await readable(reader.id, file)).toBe(true);
    expect(await readable(reader.id, cover)).toBe(false);
    expect(await change(reader.id, 'create', null, 0, draft)).toEqual({ error: 'invalid' });
    await change(author.id, 'edit', id, 2, { ...draft, cover });
    expect(await itemCover(id)).toBe(cover);
    expect(await readable(reader.id, cover)).toBe(true);
    const replacement = await store(admin.id, admin.tenant, 'image/webp', 6);
    await change(admin.id, 'edit', id, 3, {
      body: 'Новый материал\n[[image:' + image + ']]',
      cover: replacement,
    });
    expect(await itemCover(id)).toBe(replacement);
    expect(await readable(reader.id, html)).toBe(false);
    expect(await readable(reader.id, video)).toBe(false);
    expect(await readable(reader.id, cover)).toBe(false);
    expect(await readable(reader.id, replacement)).toBe(true);
    await change(author.id, 'withdraw', id, 4);
    expect(await readable(reader.id, replacement)).toBe(false);
    expect(await readable(author.id, replacement)).toBe(true);
    await change(author.id, 'publish', id, 5);
    await change(admin.id, 'hide', id, 6);
    expect(await readable(reader.id, image)).toBe(false);
    expect(await readable(admin.id, image)).toBe(true);
    await change(author.id, 'describe', course, 1, { cover });
    expect(await courseCover()).toBe(cover);
    expect(await readable(reader.id, cover)).toBe(true);
    await change(admin.id, 'block', course, 2);
    expect(await courseCover()).toBeNull();
    expect(await readable(reader.id, cover)).toBe(false);
    await expect(db.query('SELECT * FROM knowledge_media_files')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(db.query('SELECT knowledge_cover($1)', [id])).rejects.toMatchObject({
      code: '42501',
    });
    await expect(db.query('SELECT * FROM knowledge_upload_budget')).rejects.toMatchObject({
      code: '42501',
    });
    // At 30 x 50 MB the byte cap binds even if none are attached to a draft.
    // A repeat of the same descriptor is not charged twice.
    await db.exec(
      "RESET ROLE; UPDATE knowledge_upload_budget SET reserved_at=now()-interval '25 hours'; SET ROLE asalab_app",
    );
    const reserveVideo = (seed: number) =>
      reserve(author.id, author.tenant, 'video/mp4', seed, 50_000_000);
    for (let i = 0; i < 30; i++) expect(await reserveVideo(i)).toBe('reserved');
    expect(await reserveVideo(0)).toBe('reserved');
    expect(await reserveVideo(30)).toBe('limit');
    expect(await reserve(author.id, author.tenant, 'image/png', 1)).toBe('ready');
    const reservePhoto = (seed: number) => reserve(reader.id, reader.tenant, 'image/png', seed);
    for (let i = 0; i < 128; i++) expect(await reservePhoto(i)).toBe('reserved');
    expect(await reservePhoto(128)).toBe('limit');
    await db.exec(
      "RESET ROLE; UPDATE knowledge_upload_budget SET reserved_at=now()-interval '25 hours'; SET ROLE asalab_app",
    );
    expect(await reservePhoto(128)).toBe('reserved');
    expect(await readable(author.id, image)).toBe(true);
  } finally {
    await db.close();
  }
}, 60000);
