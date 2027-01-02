import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { expect, it } from 'vitest';
import { gamesProjectGuard } from '../../apps/api/src/games-project-guard';
import { OpenProjectUseCase, PgProjectRepository, SaveDraftUseCase } from '../../contexts/projects';
import type { ModuleCatalogPort } from '../../contexts/projects';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { profileTeacherIdentity } from './classroom-profile-fixture';
import { seedTeacher } from './helpers';

// Count client calls at the Project boundary, including transaction control.
// No HTTP session checks, network, persistent database, timing thresholds or load generator.
function fixture(db: PGlite) {
  let acquisitions = 0;
  let queries = 0;
  // Keep only the two SELECT templates, never parameters or project contents.
  const reads = new Map<string, string>();
  const client = {
    async query(sql: string, values?: unknown[]) {
      queries++;
      if (sql.includes('AS private_classroom_copy')) reads.set('editor', sql);
      if (sql.includes('AS previous_document')) reads.set('prepare', sql);
      if (values?.length) return db.query(sql, values);
      const results = await db.exec(sql);
      return { rows: results.at(-1)?.rows ?? [], command: sql.split(' ')[0] };
    },
    release() {},
  };
  const pool = {
    async connect() {
      acquisitions++;
      return client;
    },
    async query(sql: string, values?: unknown[]) {
      acquisitions++;
      return client.query(sql, values);
    },
  } as unknown as pg.Pool;
  async function measure<T>(operation: () => Promise<T>) {
    acquisitions = queries = 0;
    const result = await operation();
    return { result, calls: { acquisitions, queries } };
  }
  return { client, pool, measure, reads };
}

// Run after counting application calls. Planner choices on a single synthetic
// project are diagnostic only. Never print predicates, literal values or SQL.
async function explain(db: PGlite, sql: string, values: unknown[]) {
  const { rows } = await db.query<{ 'QUERY PLAN': string }>(
    'EXPLAIN (ANALYZE, BUFFERS) ' + sql,
    values,
  );
  const lines = rows.map((row) => row['QUERY PLAN']);
  expect(lines[0]).toMatch(/actual .*rows=1 loops=1/);
  return lines
    .filter((line) => line.includes('actual '))
    .flatMap(
      (line) =>
        line.match(/Nested Loop|(?:Index Scan using|Function Scan on|Seq Scan on) \w+/g) ?? [],
    );
}

async function seedSeat(pool: pg.Pool) {
  const teacher = await seedTeacher(pool, 'queues');
  const owner = await profileTeacherIdentity(pool, teacher);
  const { tenantId, schoolId, periodId, teacherId } = teacher;
  const classroomId = randomUUID();
  await pool.query(
    'INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by) VALUES($1,$2,$3,$4,$5,$6)',
    [classroomId, tenantId, schoolId, periodId, 'Test', teacherId],
  );
  await pool.query(
    "INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role) VALUES($1,$2,$3,$4,'owner')",
    [tenantId, classroomId, teacherId, owner.account_id],
  );
  const seatId = (
    await pool.query('SELECT id FROM classroom_management_add_seat($1,$2,$3,$4,true)', [
      owner.account_id,
      classroomId,
      'Student',
      randomUUID().replaceAll('-', '').slice(0, 8),
    ])
  ).rows[0].id;
  await pool.query("UPDATE classroom_student_seats SET status='active' WHERE id=$1", [seatId]);
  await pool.query('SELECT classroom_participant_prepare($1,$2)', [
    owner.principal_id,
    [classroomId],
  ]);
  const principalId = (await pool.query('SELECT id FROM principals WHERE seat_id=$1', [seatId]))
    .rows[0].id;
  const other = await seedTeacher(pool, 'other');
  const outsider = await profileTeacherIdentity(pool, other);
  return {
    tenantId,
    actor: {
      principalId,
      userId: null,
      studentSession: { tenantId, classroomId, seatId, tokenHash: 'synthetic' },
    },
    outsider: { principalId: outsider.principal_id, userId: other.teacherId },
  };
}

// A synthetic document guard isolates the project queue from circuit calculation.
const catalog: ModuleCatalogPort = {
  get: (moduleKey) => ({
    moduleKey,
    defaultProjectTitlePrefix: 'Test',
    validateDocument: (document) => ({ ok: true, document }),
    validateReplacement: (before, after) =>
      Number(before) <= Number(after) ? { ok: true } : { ok: false, message: 'downgrade' },
    describePreview: () => null,
  }),
  getCreatable: () => null,
};

it('projects the editor flag and prior revision without another pool visit or a stale write grant', async () => {
  const db = new PGlite();
  try {
    const { client, pool, measure, reads } = fixture(db);
    await applyPlan(client, planMigrations('migrations'));
    const { tenantId, actor, outsider } = await seedSeat(pool);
    await db.exec('SET ROLE asalab_app');
    const repository = new PgProjectRepository(pool, undefined, gamesProjectGuard);
    const input = {
      tenantId,
      actor,
      scope: 'personal' as const,
      classroomId: null,
      moduleKey: 'electronics',
      title: 'Test',
      idempotencyKey: randomUUID(),
      requestFingerprint: 'test',
      initialDocument: 1,
      initialPreview: null,
    };
    const creation = await measure(() => repository.createWithDraft(input));
    expect(creation.calls).toEqual({ acquisitions: 1, queries: 10 });
    if (creation.result.kind !== 'created') throw new Error('test project creation failed');
    const projectId = creation.result.project.id;
    expect(await repository.createWithDraft(input)).toMatchObject({
      kind: 'existing',
      project: { id: projectId },
    });
    const open = new OpenProjectUseCase(repository);
    const read = await measure(() => open.execute(tenantId, projectId, actor, 'editor'));
    expect(read.calls).toEqual({ acquisitions: 2, queries: 7 });
    if (!read.result.ok) throw new Error('test project open failed');
    expect(read.result.value.project).not.toHaveProperty('privateClassroomCopy');
    expect((await open.execute(tenantId, projectId, outsider, 'editor')).ok).toBe(false);
    expect(
      await repository.prepareDraftSave(tenantId, projectId, outsider, ['electronics']),
    ).toBeNull();
    expect(
      (await repository.prepareDraftSave(tenantId, projectId, actor, ['robotics']))?.previousDraft,
    ).toBeUndefined();

    // The unhinted catalog exercises the old, still supported authorized re-read.
    const fallback = new SaveDraftUseCase(repository, catalog);
    const optimized = new SaveDraftUseCase(repository, {
      ...catalog,
      replacementModuleKeys: ['electronics'],
    });
    const initial = {
      tenantId,
      actor,
      projectId,
      baseRevision: read.result.value.draft.revision,
      mutationId: randomUUID(),
      document: 2,
    };
    const first = await measure(() => fallback.execute(initial));
    expect(first.calls).toEqual({ acquisitions: 5, queries: 25 });
    if (!first.result.ok) throw new Error('test project save failed');
    const next = {
      ...initial,
      baseRevision: first.result.value.revision,
      mutationId: randomUUID(),
      document: 3,
    };
    expect(await optimized.execute({ ...next, document: 1 })).toMatchObject({
      ok: false,
      code: 'validation_error',
    });
    const second = await measure(() => optimized.execute(next));
    expect(second.calls).toEqual({ acquisitions: 3, queries: 19 });
    const receipt = {
      ok: true,
      value: { revision: next.baseRevision + 1, document: next.document },
    };
    expect(second.result).toMatchObject(receipt);
    expect(await optimized.execute(next)).toMatchObject(receipt);
    expect(
      await optimized.execute({ ...next, mutationId: randomUUID(), document: 4 }),
    ).toMatchObject({
      ok: false,
      code: 'project_revision_conflict',
    });
    expect(await open.execute(tenantId, projectId, actor, 'editor')).toMatchObject({
      ok: true,
      value: { draft: receipt.value },
    });
    await db.exec('BEGIN');
    await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
    const values = [tenantId, projectId, actor.principalId, null];
    const editor = await explain(db, reads.get('editor')!, values);
    const prepare = await explain(db, reads.get('prepare')!, [...values, ['electronics']]);
    await db.exec('ROLLBACK');
    console.info('Synthetic Project plan nodes', { editor, prepare });
  } finally {
    await db.close();
  }
}, 90000);
