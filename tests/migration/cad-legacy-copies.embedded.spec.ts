import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as conversion from '../../apps/api/src/cad-legacy-converter';
import { createEmptyThreeDDocument, createThreeDNode } from '@asa-lab/three-d';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { PgProjectRepository } from '../../contexts/projects/infrastructure/pg-project.repository';
import {
  createCadLegacyCopy,
  listCadLegacyCopies,
  runCadLegacyCopy,
} from '../../apps/api/src/cad-legacy-copies';

const db = new PGlite();
const tenant = randomUUID(),
  actor = randomUUID(),
  other = randomUUID();
const migrationClient = {
  async query(sql: string, params?: unknown[]) {
    if (params?.length) return db.query(sql, params);
    const result = await db.exec(sql);
    return { rows: result.at(-1)?.rows ?? [] };
  },
};
const pool = {
  query: (sql: string, params?: unknown[]) => db.query(sql, params),
  async connect() {
    return {
      async query(sql: string, params?: unknown[]) {
        const result = await db.query(sql, params);
        return { ...result, command: sql.split(' ')[0] };
      },
      release() {},
    };
  },
} as unknown as pg.Pool;

async function asApp<T>(fn: () => Promise<T>) {
  await db.exec('SET ROLE asalab_app');
  try {
    return await fn();
  } finally {
    await db.exec('RESET ROLE');
  }
}

async function fixture(primitive: 'box' | 'text' | 'cylinder' = 'box', snapshot = 2) {
  const id = randomUUID();
  const document = {
    ...createEmptyThreeDDocument(),
    nodes: [{ ...createThreeDNode(primitive, 'box-1'), bevel: primitive === 'text' ? 1 : 0 }],
  };
  await db.query(
    `INSERT INTO projects(id,tenant_id,module_key,project_scope,title,owner_principal_id)
    VALUES($1,$2,'three-d','personal','Старая модель',$3)`,
    [id, tenant, actor],
  );
  await db.query(
    `INSERT INTO project_drafts(project_id,tenant_id,document_json,revision,updated_by_principal_id)
    VALUES($1,$2,$3,2,$4)`,
    [id, tenant, JSON.stringify(document), actor],
  );
  await db.query(
    `INSERT INTO project_versions(project_id,tenant_id,document_json,version_no,created_by_principal_id)
    VALUES($1,$2,$3,1,$4)`,
    [id, tenant, JSON.stringify(createEmptyThreeDDocument()), actor],
  );
  await db.query(
    `INSERT INTO project_snapshots(project_id,tenant_id,image,content_type,width,height,source_revision,captured_by_principal_id)
    VALUES($1,$2,decode(repeat('42',64),'hex'),'image/png',100,100,$3,$4)`,
    [id, tenant, snapshot, actor],
  );
  return id;
}

async function rowsOf(id: string) {
  const result = await db.query(
    `SELECT row_to_json(p) AS project,row_to_json(d) AS draft,
     row_to_json(s) AS snapshot,row_to_json(v) AS version
    FROM projects p JOIN project_drafts d ON d.project_id=p.id
    LEFT JOIN project_snapshots s ON s.project_id=p.id
    JOIN project_versions v ON v.project_id=p.id WHERE p.id=$1`,
    [id],
  );
  return result.rows;
}

async function countCopies() {
  const data = await db.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM projects WHERE module_key='cad'",
  );
  return data.rows[0].count;
}

async function projectIds(
  enabled: boolean,
  moduleKey?: string,
  userId: string | null = null,
  limit?: number,
) {
  const repository = new PgProjectRepository(pool, undefined, undefined, enabled);
  const projects = await asApp(() =>
    repository.listForActor(
      tenant,
      { principalId: actor, userId },
      {
        scope: 'personal',
        kind: 'personal',
        sort: 'oldest',
        ...(moduleKey ? { moduleKey } : {}),
        ...(limit ? { limit } : {}),
      },
    ),
  );
  return projects.map((project) => project.id);
}

let source: string, before: unknown;
beforeAll(async () => {
  const migrations = planMigrations('migrations');
  await applyPlan(
    migrationClient,
    migrations.filter((m) => m.version < '0377'),
  );
  await db.query("INSERT INTO tenants(id,title,workspace_slug) VALUES($1,'Test','cad-legacy')", [
    tenant,
  ]);
  for (const principal of [actor, other]) {
    const account = randomUUID();
    await db.query(
      `INSERT INTO accounts(id,email,password_hash,birth_date,country)
      VALUES ($1,$2,'unused',DATE '1990-01-01','RU')`,
      [account, principal + '@example.test'],
    );
    await db.query("INSERT INTO principals(id,kind,account_id) VALUES($1,'account',$2)", [
      principal,
      account,
    ]);
  }
  source = await fixture();
  before = await rowsOf(source);
  expect(await projectIds(true, 'models')).toEqual([source]);
  expect(await asApp(() => listCadLegacyCopies(pool, tenant, actor))).toEqual({ copies: [] });
  await applyPlan(
    migrationClient,
    migrations.filter((m) => m.version <= '0377'),
  );
  await db.exec(
    'REVOKE UPDATE ON TABLE projects FROM asalab_app; GRANT UPDATE(title,status) ON TABLE projects TO asalab_app;',
  );
}, 60000);
afterAll(() => db.close());

describe('CAD copies in migrated PostgreSQL under the application role', () => {
  it('leaves existing bytes untouched and plans without writing', async () => {
    expect(await rowsOf(source)).toEqual(before);
    expect(await asApp(() => runCadLegacyCopy(pool, tenant, actor, source, 'plan'))).toMatchObject({
      status: 'ready',
    });
    await expect(
      asApp(() => runCadLegacyCopy(pool, tenant, actor, source, 'verify')),
    ).rejects.toMatchObject({ reason: 'cad_copy_missing' });
    expect(await countCopies()).toBe(0);
  });

  it('inserts a single draft, checkpoint, thumbnail and verifiable link without editing the source', async () => {
    const first = await asApp(() => createCadLegacyCopy(pool, tenant, actor, source, 2));
    if (!('cadProjectId' in first)) throw new Error('missing destination');
    const id = first.cadProjectId;
    expect(first).toMatchObject({ status: 'created', sourceRevision: 2, currentRevision: 2 });
    expect(id).not.toBe(source);
    const [row] = await rowsOf(id);
    expect(row).toMatchObject({
      project: {
        title: 'Старая модель',
        owner_principal_id: actor,
        module_key: 'cad',
        project_scope: 'personal',
      },
      draft: {
        revision: 1,
        document_json: {
          kind: 'part',
          metadata: { cadEditor: 'vassalite' },
          features: [{ type: 'objects' }],
        },
        preview_json: { cadEditor: 'vassalite', cadKind: 'part' },
      },
      version: { version_no: 1 },
      snapshot: { source_revision: 1 },
    });
    expect(await asApp(() => createCadLegacyCopy(pool, tenant, actor, source, 2))).toMatchObject({
      status: 'verified',
      cadProjectId: id,
    });
    expect(
      await asApp(() => runCadLegacyCopy(pool, tenant, actor, source, 'verify')),
    ).toMatchObject({ status: 'verified', cadProjectId: id });
    expect(await asApp(() => listCadLegacyCopies(pool, tenant, actor))).toEqual({
      copies: [
        {
          sourceProjectId: source,
          cadProjectId: id,
          sourceRevision: 2,
          currentRevision: 2,
        },
      ],
    });
    expect(await countCopies()).toBe(1);
    expect(await rowsOf(source)).toEqual(before);
    const evidence = await db.query(
      'SELECT writer_lineage_coverage,writer_operation FROM project_writer_evidence WHERE project_id=$1',
      [id],
    );
    expect(evidence.rows).toEqual([
      { writer_lineage_coverage: 'unknown', writer_operation: 'ordinary_duplicate' },
    ]);
  });

  it('filters before LIMIT only for mixed active lists, preserving the original when CAD is disabled', async () => {
    const link = (await asApp(() => listCadLegacyCopies(pool, tenant, actor))).copies[0];
    for (const user of [null, randomUUID()]) {
      expect(await projectIds(true, 'models', user, 1)).toEqual([link.cadProjectId]);
      expect(await projectIds(true, undefined, user)).toEqual([link.cadProjectId]);
      expect(await projectIds(true, 'three-d', user)).toEqual([source]);
      expect(await projectIds(false, 'models', user)).toEqual([source, link.cadProjectId]);
    }
    const off = new PgProjectRepository(pool);
    const loaded = await asApp(() =>
      off.load(tenant, source, { principalId: actor, userId: null }),
    );
    expect(loaded?.project.moduleKey).toBe('three-d');
    expect(loaded?.draft.document).toMatchObject({ schemaVersion: 1, nodes: [{ id: 'box-1' }] });
  });

  it('does not leak links or accept unowned, stale, invalid or unsupported requests', async () => {
    expect(await asApp(() => listCadLegacyCopies(pool, tenant, other))).toEqual({ copies: [] });
    expect(await asApp(() => listCadLegacyCopies(pool, randomUUID(), actor))).toEqual({
      copies: [],
    });
    await expect(
      asApp(() => createCadLegacyCopy(pool, tenant, other, source, 2)),
    ).rejects.toMatchObject({ reason: 'project_not_found' });
    await expect(
      asApp(() => createCadLegacyCopy(pool, tenant, actor, source, 1)),
    ).rejects.toMatchObject({ reason: 'project_revision_conflict' });
    await expect(
      asApp(() => createCadLegacyCopy(pool, tenant, actor, source, '2')),
    ).rejects.toMatchObject({ reason: 'validation_error' });
    const text = await fixture('text');
    await expect(
      asApp(() => createCadLegacyCopy(pool, tenant, actor, text, 2)),
    ).rejects.toMatchObject({ reason: 'cad_copy_unsupported' });
    await expect(asApp(() => db.query('DELETE FROM cad_legacy_copies'))).rejects.toThrow(
      /permission denied/,
    );
    expect(await countCopies()).toBe(1);
  });

  it('checks the initial checkpoint without overwriting later edits, or reviving archived copies', async () => {
    const id = await fixture('box', 1);
    const first = await asApp(() => createCadLegacyCopy(pool, tenant, actor, id, 2));
    if (!('cadProjectId' in first)) throw new Error('missing destination');
    const cad = first.cadProjectId;
    expect((await rowsOf(cad))[0]).toMatchObject({ snapshot: null });
    await db.query(
      `UPDATE project_drafts SET revision=revision+1,
      document_json=jsonb_set(document_json,'{title}','"Изменено"'::jsonb) WHERE project_id=$1`,
      [cad],
    );
    const after = await rowsOf(cad);
    expect(await asApp(() => createCadLegacyCopy(pool, tenant, actor, id, 2))).toMatchObject({
      status: 'edited',
      cadProjectId: cad,
    });
    expect(await rowsOf(cad)).toEqual(after);
    await db.query("UPDATE projects SET status='archived' WHERE id=$1", [cad]);
    expect(await projectIds(true, 'models')).toContain(id);
    await expect(
      asApp(() => createCadLegacyCopy(pool, tenant, actor, id, 2)),
    ).rejects.toMatchObject({
      reason: 'cad_copy_conflict',
      response: { error: { message: expect.stringMatching(/«Архив» и «Корзину»/) } },
    });
    expect(
      (await asApp(() => listCadLegacyCopies(pool, tenant, actor))).copies.some(
        (link) => link.sourceProjectId === id,
      ),
    ).toBe(false);
    await db.query("UPDATE projects SET status='active' WHERE id=$1", [cad]);
    expect(await asApp(() => createCadLegacyCopy(pool, tenant, actor, id, 2))).toMatchObject({
      status: 'edited',
      cadProjectId: cad,
    });
    expect(await rowsOf(cad)).toEqual(after);
    await db.query('UPDATE project_drafts SET revision=revision+1 WHERE project_id=$1', [id]);
    expect(await projectIds(true, 'models')).toContain(id);
    await expect(
      asApp(() => createCadLegacyCopy(pool, tenant, actor, id, 3)),
    ).rejects.toMatchObject({ reason: 'cad_copy_conflict' });
    expect(
      (await asApp(() => listCadLegacyCopies(pool, tenant, actor))).copies.find(
        (link) => link.sourceProjectId === id,
      ),
    ).toMatchObject({
      sourceRevision: 2,
      currentRevision: 3,
    });
    expect(await rowsOf(cad)).toEqual(after);
  });

  it('verifies the original checkpoint with its own geometry version across upgrades', async () => {
    const id = await fixture('cylinder');
    const original = conversion.convertLegacyModel;
    const stub = vi
      .spyOn(conversion, 'convertLegacyModel')
      .mockImplementationOnce((input, title, destination) =>
        original(input, title, destination, 1),
      );
    const created = await asApp(() => createCadLegacyCopy(pool, tenant, actor, id, 2)).finally(() =>
      stub.mockRestore(),
    );
    if (!('cadProjectId' in created)) throw Error('missing destination');
    const expected = await rowsOf(created.cadProjectId);
    expect(expected[0]).toMatchObject({
      version: {
        document_json: {
          features: [{ parameters: { objects: [{ shape: { kind: 'cylinder' } }] } }],
        },
      },
    });
    for (const mode of ['verify', 'apply'] as const) {
      expect(await asApp(() => runCadLegacyCopy(pool, tenant, actor, id, mode))).toMatchObject({
        status: 'verified',
        cadProjectId: created.cadProjectId,
      });
    }
    expect(await rowsOf(created.cadProjectId)).toEqual(expected);
    const second = await fixture('cylinder');
    const fresh = await asApp(() => createCadLegacyCopy(pool, tenant, actor, second, 2));
    if (!('cadProjectId' in fresh)) throw Error('missing destination');
    expect((await rowsOf(fresh.cadProjectId))[0]).toMatchObject({
      version: {
        document_json: {
          metadata: { legacyGeometry: 2 },
          features: [{ parameters: { objects: [{ shape: { kind: 'imported' } }] } }],
        },
      },
    });
    expect(
      await asApp(() => runCadLegacyCopy(pool, tenant, actor, second, 'verify')),
    ).toMatchObject({ status: 'verified' });
  });

  it('rolls back even the mapping if a later write fails', async () => {
    const id = await fixture();
    const count = await countCopies();
    const initial = await rowsOf(id);
    await db.exec(`CREATE FUNCTION cad_legacy_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'late failure'; END; $$;
      CREATE TRIGGER cad_legacy_test_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION cad_legacy_test_fail();`);
    try {
      await expect(asApp(() => createCadLegacyCopy(pool, tenant, actor, id, 2))).rejects.toThrow(
        'late failure',
      );
      expect(await countCopies()).toBe(count);
      expect(await rowsOf(id)).toEqual(initial);
      expect(
        (await db.query('SELECT * FROM cad_legacy_copies WHERE source_project_id=$1', [id])).rows,
      ).toHaveLength(0);
    } finally {
      await db.exec(
        'DROP TRIGGER cad_legacy_test_fail ON audit_events; DROP FUNCTION cad_legacy_test_fail();',
      );
    }
  });
});
