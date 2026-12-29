import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import type pg from 'pg';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { seedTeacher } from './helpers';

async function seedPublications(db: PGlite) {
  const client = {
    async query(sql: string, params?: unknown[]) {
      if (params?.length) return db.query(sql, params);
      const rows = await db.exec(sql);
      return { rows: rows.at(-1)?.rows ?? [] };
    },
    release() {},
  };
  const pool = { ...client, connect: async () => client } as unknown as pg.Pool;
  const plan = planMigrations('migrations');
  await applyPlan(
    client,
    plan.filter((m) => Number(m.version) < 392),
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
  async function project(title: string) {
    const id = randomUUID();
    await db.query(
      "INSERT INTO projects(id,tenant_id,project_scope,module_key,title,owner_principal_id,license) VALUES($1,$2,'personal','electronics',$3,$4,'reserved')",
      [id, author.tenant, title, author.id],
    );
    await db.query(
      `INSERT INTO project_drafts(project_id,tenant_id,document_json,updated_by_principal_id)
        VALUES ($1,$2,'{"schemaVersion":1,"components":[],"connections":[]}', $3)`,
      [id, author.tenant, author.id],
    );
    await db.query(
      `INSERT INTO project_snapshots(project_id,tenant_id,image,content_type,width,height,source_revision,captured_by_principal_id)
        VALUES ($1,$2,decode(repeat('11',64),'hex'),'image/png',16,16,1,$3)`,
      [id, author.tenant, author.id],
    );
    return id;
  }
  return { client, plan, author, admin, reader, project };
}

it('keeps a frozen publication after trash, scopes card edits and separates admin removal from author withdrawal', async () => {
  const db = new PGlite();
  try {
    const { client, plan, author, admin, reader, project } = await seedPublications(db);
    const original = await project('Светофор');
    const old = await project('Старая корзина');
    const move = async (id: string, status: string) => {
      await db.exec('RESET ROLE');
      await db.query('UPDATE projects SET status=$2 WHERE id=$1', [id, status]);
      await db.exec('SET ROLE asalab_app');
    };
    await db.exec('SET ROLE asalab_app');
    await db.query('SELECT project_publication_publish($1,$2)', [author.id, old]);
    await move(old, 'trashed');
    await db.exec('RESET ROLE');
    await applyPlan(client, plan);
    await db.exec('SET ROLE asalab_app');
    type Item = {
      publicationId: string;
      revisionId: string;
      title: string;
      description: string | null;
      sourceStatus: string;
      publicPath: string | null;
      versionNo: number;
      removed: boolean;
      canEdit: boolean;
    };
    const mine = async (user: string) =>
      (
        await db.query<{ result: { items: Item[] } }>(
          'SELECT project_publication_mine($1,0,25) AS result',
          [user],
        )
      ).rows[0]!.result.items;
    const list = async (q: string, filter: string) =>
      (
        await db.query<{ result: { items: Item[] } }>(
          'SELECT admin_publications_filtered($1,0,25,$2,$3) AS result',
          [admin.id, q, filter],
        )
      ).rows[0]!.result.items;
    expect(await mine(author.id)).toMatchObject([
      { title: 'Старая корзина', publicPath: null, canEdit: false },
    ]);
    const pub = async (rev: string | null) =>
      (
        await db.query<{ result: { publication: Item } }>(
          'SELECT project_publication_publish_checked($1,$2,$3,$4,NULL) AS result',
          [author.id, original, JSON.stringify({ title: 'Светофор' }), rev],
        )
      ).rows[0]!.result.publication;
    const v1 = await pub(null);
    const id = v1.publicationId;
    const read = async () =>
      (await db.query('SELECT * FROM public_projects_read($1,NULL,NULL,1,0)', [id])).rows;
    const edit = async (
      user: string,
      rev: string,
      moderation: number,
      title: string,
      asAdmin = false,
      license = 'reserved',
    ) =>
      (
        await db.query<{ result: { revisionId: string } | null }>(
          'SELECT project_publication_card_edit($1,$2,$3,$4,$5,$6,$7,$8) AS result',
          [
            user,
            id,
            rev,
            moderation,
            JSON.stringify({ title, description: 'Три цвета', tags: ['Лампы'], license }),
            asAdmin,
            asAdmin ? 'Исправление подписи' : null,
            randomUUID(),
          ],
        )
      ).rows[0]!.result;
    const remove = async (user: string, rev: string, version: number) =>
      db.query('SELECT admin_publication_remove($1,$2,$3,$4,$5,$6)', [
        user,
        id,
        rev,
        version,
        'Нарушение',
        randomUUID(),
      ]);
    const moderate = async (rev: string, version: number, hidden: boolean) =>
      db.query('SELECT admin_publication_transition($1,$2,$3,$4,$5,$6,$7)', [
        admin.id,
        id,
        hidden,
        'Причина',
        randomUUID(),
        version,
        rev,
      ]);
    expect(await mine(reader.id)).toEqual([]);
    expect(await edit(reader.id, v1.revisionId, 0, 'Чужое')).toBeNull();
    await expect(edit(reader.id, v1.revisionId, 0, 'Чужое', true)).rejects.toMatchObject({
      code: '42501',
    });
    await expect(remove(reader.id, v1.revisionId, 0)).rejects.toMatchObject({ code: '42501' });
    await expect(pub(null)).rejects.toMatchObject({ code: '40001' });
    await db.exec('RESET ROLE');
    await db.query(
      `UPDATE project_drafts SET revision=revision+1,document_json='{"private":"not for the gallery"}' WHERE project_id=$1`,
      [original],
    );
    await db.query(
      `UPDATE project_snapshots SET source_revision=2,image=decode(repeat('22',64),'hex') WHERE project_id=$1`,
      [original],
    );
    await move(original, 'trashed');
    expect(await read()).toHaveLength(1);
    expect(await mine(author.id)).toContainEqual(
      expect.objectContaining({
        publicationId: id,
        sourceStatus: 'trashed',
        canEdit: true,
        publicPath: '#/public-projects/' + id,
      }),
    );
    const v2 = (await edit(author.id, v1.revisionId, 0, 'Мой светофор'))!;
    expect(v2.revisionId).not.toBe(v1.revisionId);
    await expect(edit(author.id, v1.revisionId, 0, 'Устарело')).rejects.toMatchObject({
      code: '40001',
    });
    await expect(
      db.query('SELECT project_publication_revoke_checked($1,$2,$3,NULL)', [
        author.id,
        original,
        v1.revisionId,
      ]),
    ).rejects.toMatchObject({ code: '40001' });
    await expect(pub(v2.revisionId)).rejects.toMatchObject({ code: 'P5P01' });
    expect(await list('МОЙ све', 'visible')).toMatchObject([
      { title: 'Мой светофор', canEdit: true },
    ]);
    expect(await list('нет такого', 'all')).toEqual([]);
    expect(await list('', 'unavailable')).toMatchObject([{ title: 'Старая корзина' }]);
    await moderate(v2.revisionId, 0, true);
    expect(await read()).toEqual([]);
    await expect(edit(admin.id, v2.revisionId, 0, 'Конфликт', true)).rejects.toMatchObject({
      code: '40001',
    });
    await expect(
      edit(admin.id, v2.revisionId, 1, 'Смена прав', true, 'public-domain'),
    ).rejects.toMatchObject({ code: '42501' });
    const v3 = (await edit(admin.id, v2.revisionId, 1, 'Светофор на перекрёстке', true))!;
    expect(await read()).toEqual([]);
    expect(await list(id, 'hidden')).toMatchObject([
      { title: 'Светофор на перекрёстке', revisionId: v3.revisionId },
    ]);
    await expect(remove(admin.id, v2.revisionId, 1)).rejects.toMatchObject({ code: '40001' });
    await moderate(v3.revisionId, 1, false);
    expect(await read()).toHaveLength(1);
    await db.exec('RESET ROLE');
    const revisions = (
      await db.query(
        'SELECT project_version_id,preview_image,published_by_principal_id FROM project_publication_revisions WHERE publication_id=$1 ORDER BY revision_no',
        [id],
      )
    ).rows;
    expect(revisions).toHaveLength(3);
    expect(revisions[0]).toMatchObject({ published_by_principal_id: author.id });
    expect(revisions[2]).toEqual(revisions[0]);
    expect(revisions[1]).toEqual(revisions[0]);
    await db.exec('SET ROLE asalab_app');
    await remove(admin.id, v3.revisionId, 2);
    expect(await read()).toEqual([]);
    expect(await list(id, 'removed')).toMatchObject([{ removed: true, canEdit: false }]);
    expect(await mine(author.id)).toContainEqual(
      expect.objectContaining({ publicationId: id, removed: true, publicPath: null }),
    );
    await move(original, 'active');
    const ownerStatus = async () =>
      (await db.query('SELECT project_publication_status($1,$2) AS result', [author.id, original]))
        .rows[0];
    expect(await ownerStatus()).toMatchObject({
      result: {
        canPublish: false,
        reasonCode: 'publication_removed',
        moderationReason: 'Нарушение',
      },
    });
    await expect(pub(null)).rejects.toMatchObject({ code: 'P5P01' });
    await moderate(v3.revisionId, 3, false);
    expect(await read()).toEqual([]);
    expect(await ownerStatus()).toMatchObject({ result: { canPublish: true, reasonCode: null } });
    // An update tab opened before removal must not silently republish.
    await expect(pub(v3.revisionId)).rejects.toMatchObject({ code: '40001' });
    const v4 = await pub(null);
    expect(v4.versionNo).toBeGreaterThan(v1.versionNo);
    expect(await read()).toHaveLength(1);
    await move(original, 'trashed');
    await db.query('SELECT project_publication_revoke_checked($1,$2,$3,NULL)', [
      author.id,
      original,
      v4.revisionId,
    ]);
    await move(original, 'active');
    expect(await read()).toEqual([]);
    await expect(remove(admin.id, v4.revisionId, 4)).rejects.toMatchObject({ code: '40001' });
    await db.exec('RESET ROLE');
    expect(
      (
        await db.query(
          "SELECT action FROM administrative_audit_events WHERE action IN ('publication.edit','publication.remove')",
        )
      ).rows,
    ).toHaveLength(2);
  } finally {
    await db.close();
  }
}, 90000);

it('removes retained v1 and hidden withdrawn listings without opening the historical revision', async () => {
  const db = new PGlite();
  try {
    const { client, plan, author, admin, reader, project } = await seedPublications(db);
    await applyPlan(
      client,
      plan.filter((m) => Number(m.version) < 393),
    );
    const active = await project('Публичная работа');
    const old = await project('Первая версия');
    type Item = { publicationId: string; revisionId: string; moderationVersion: number };
    const publish = async (id: string) =>
      (
        await db.query<{ result: { publication: Item } }>(
          'SELECT project_publication_publish_checked($1,$2,$3,NULL,NULL) AS result',
          [author.id, id, '{}'],
        )
      ).rows[0]!.result.publication;
    await db.exec('SET ROLE asalab_app');
    const keep = await publish(active);
    const { publicationId: id, revisionId: previous } = await publish(old);
    const legacy = randomUUID();
    await db.exec('RESET ROLE');
    await db.query(
      `INSERT INTO project_publication_revisions
          (id,publication_id,tenant_id,project_id,revision_no,project_version_id,title,published_by_principal_id,schema_version)
        SELECT $1,publication_id,tenant_id,project_id,revision_no+1,project_version_id,title,published_by_principal_id,1
        FROM project_publication_revisions WHERE id=$2`,
      [legacy, previous],
    );
    await db.query('UPDATE project_publication_state SET current_revision_id=$1 WHERE id=$2', [
      legacy,
      id,
    ]);
    await applyPlan(client, plan);
    await db.exec('SET ROLE asalab_app');
    const list = async (filter: string) =>
      (
        await db.query<{ result: { items: Item[]; nextOffset: number | null } }>(
          "SELECT admin_publications_filtered($1,0,1,'',$2) AS result",
          [admin.id, filter],
        )
      ).rows[0]!.result;
    const remove = (revision: string, version: number, actor = admin.id) =>
      db.query('SELECT admin_publication_remove($1,$2,$3,$4,$5,$6) AS result', [
        actor,
        id,
        revision,
        version,
        'Очистка каталога',
        randomUUID(),
      ]);
    const moderate = (revision: string, version: number, hidden: boolean) =>
      db.query('SELECT admin_publication_transition($1,$2,$3,$4,$5,$6,$7) AS result', [
        admin.id,
        id,
        hidden,
        'Модерация',
        randomUUID(),
        version,
        revision,
      ]);
    const publicRows = async () =>
      (await db.query('SELECT * FROM public_projects_read($1,NULL,NULL,1,0)', [id])).rows;
    expect(await list('all')).toMatchObject({ items: [{ publicationId: id }], nextOffset: 1 });
    expect(await list('unavailable')).toMatchObject({
      items: [
        {
          revisionId: legacy,
          schemaVersion: 1,
          moderationSupported: false,
          editorialEligible: false,
        },
      ],
      nextOffset: null,
    });
    expect((await list('visible')).items).toMatchObject([{ publicationId: keep.publicationId }]);
    expect(await publicRows()).toEqual([]);
    await expect(moderate(legacy, 0, true)).rejects.toMatchObject({ code: 'P5P04' });
    await expect(remove(legacy, 0, reader.id)).rejects.toMatchObject({ code: '42501' });
    await expect(remove(previous, 0)).rejects.toMatchObject({ code: '40001' });
    await expect(remove(legacy, 1)).rejects.toMatchObject({ code: '40001' });
    expect((await remove(legacy, 0)).rows[0]).toMatchObject({
      result: { removed: true, hidden: true, state: 'revoked', moderationVersion: 1 },
    });
    await expect(remove(legacy, 1)).rejects.toMatchObject({ code: '40001' });
    const working = { items: [{ publicationId: keep.publicationId }], nextOffset: null };
    expect(await list('all')).toMatchObject(working);
    expect(
      (await db.query('SELECT admin_publications_list($1,0,1) AS result', [admin.id])).rows[0],
    ).toMatchObject({ result: working });
    expect((await list('removed')).items).toMatchObject([{ publicationId: id, removed: true }]);
    expect((await list('unavailable')).items).toEqual([]);
    expect((await list('hidden')).items).toEqual([]);
    expect(
      (await db.query('SELECT * FROM admin_publication_image($1,$2)', [admin.id, id])).rows,
    ).toEqual([]);
    await expect(publish(old)).rejects.toMatchObject({ code: 'P5P01' });
    await expect(moderate(legacy, 0, false)).rejects.toMatchObject({ code: 'P5M09' });
    await moderate(legacy, 1, false);
    expect(await publicRows()).toEqual([]);
    expect((await list('removed')).items).toEqual([]);
    expect(await list('all')).toMatchObject(working);
    await db.exec('RESET ROLE');
    expect(
      (
        await db.query(
          'SELECT state,current_revision_id FROM project_publication_state WHERE id=$1',
          [id],
        )
      ).rows,
    ).toEqual([{ state: 'revoked', current_revision_id: legacy }]);
    expect(
      (
        await db.query(
          `SELECT action,reason_text,actor_principal_id,before_version::int,after_version::int
       FROM administrative_audit_events WHERE target_type='project_publication' AND target_id=$1 ORDER BY before_version`,
          [id],
        )
      ).rows,
    ).toEqual([
      {
        action: 'publication.remove',
        actor_principal_id: admin.id,
        reason_text: 'Очистка каталога',
        before_version: 0,
        after_version: 1,
      },
      {
        action: 'publication.restore',
        actor_principal_id: admin.id,
        reason_text: 'Модерация',
        before_version: 1,
        after_version: 2,
      },
    ]);
    await db.exec('SET ROLE asalab_app');
    // Only an explicit publication by the owner creates a supported replacement.
    for (const [visibility, version, state] of [
      ['private', 2, 'revoked'],
      ['link', 5, 'unlisted'],
    ] as const) {
      const current = await publish(old);
      expect(current.revisionId).not.toBe(legacy);
      expect(await publicRows()).toHaveLength(1);
      await moderate(current.revisionId, version, true);
      await db.query('SELECT project_visibility_set($1,$2,$3)', [author.id, old, visibility]);
      expect((await list('hidden')).items).toMatchObject([{ publicationId: id, state }]);
      expect((await list('unavailable')).items).toEqual([]);
      await remove(current.revisionId, version + 1);
      expect((await list('hidden')).items).toEqual([]);
      expect((await list('removed')).items).toMatchObject([
        { publicationId: id, state: 'revoked' },
      ]);
      await moderate(current.revisionId, version + 2, false);
      expect(await publicRows()).toEqual([]);
    }

    // The author can withdraw or restrict a listing without changing its
    // current revision or moderation version. A stale hide must not bring it back.
    for (const visibility of ['private', 'link'] as const) {
      const current = await publish(old);
      const snapshot = (await list('visible')).items[0]!;
      expect(snapshot.revisionId).toBe(current.revisionId);
      await db.query('SELECT project_visibility_set($1,$2,$3)', [author.id, old, visibility]);
      await expect(
        moderate(snapshot.revisionId, snapshot.moderationVersion, true),
      ).rejects.toMatchObject({ code: 'P5M09' });
      await expect(remove(snapshot.revisionId, snapshot.moderationVersion)).rejects.toMatchObject({
        code: '40001',
      });
      expect((await list('hidden')).items).toEqual([]);
      expect(await list('all')).toMatchObject(working);
    }
  } finally {
    await db.close();
  }
}, 90000);
