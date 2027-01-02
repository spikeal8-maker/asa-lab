import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { PgClassroomRepository } from '../../contexts/classroom';
import { PgPresentationPreferences } from '../../contexts/identity';
import { expect, it } from 'vitest';
import { gamesProjectGuard } from '../../apps/api/src/games-project-guard';
import {
  OpenProjectUseCase,
  PgProjectRepository,
  SaveDraftUseCase,
  type ModuleCatalogPort,
} from '../../contexts/projects/index';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { profileTeacherIdentity } from './classroom-profile-fixture';
import { seedTeacher } from './helpers';

// Count client calls at the Project boundary, including transaction control.
// No HTTP session checks, network, persistent database, timing thresholds or load generator.
function fixture(db: PGlite) {
  let acquisitions = 0;
  let queries = 0;
  let contextChecks = 0;
  // Keep only the SELECT templates, never parameters or project contents.
  const reads = new Map<string, string>();
  const client = {
    async query(sql: string, values?: unknown[]) {
      queries++;
      if (sql.includes('project_context_for_principal(')) contextChecks++;
      if (sql.includes('AND c.user_id IS NULL')) reads.set('owner', sql);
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
    acquisitions = queries = contextChecks = 0;
    const result = await operation();
    return { result, calls: { acquisitions, queries }, contextChecks };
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
  const gameId = randomUUID();
  await pool.query(
    "INSERT INTO projects(id,tenant_id,project_scope,module_key,title,owner_principal_id) VALUES($1,$2,'personal','chess','Game',$3)",
    [gameId, tenantId, principalId],
  );
  await pool.query(
    "INSERT INTO project_drafts(project_id,tenant_id,document_json,updated_by_principal_id) VALUES($1,$2,'{}',$3)",
    [gameId, tenantId, principalId],
  );
  return {
    tenantId,
    gameId,
    accountId: owner.account_id,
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
    const { tenantId, actor, outsider, accountId, gameId } = await seedSeat(pool);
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
    expect(read.calls).toEqual({ acquisitions: 1, queries: 6 });
    expect(read.contextChecks).toBe(1);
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
    expect(first.calls).toEqual({ acquisitions: 3, queries: 23 });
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
    expect(second.calls).toEqual({ acquisitions: 2, queries: 18 });
    // Prepare, writer's guard, and CAS/replay's current_access.
    expect(second.contextChecks).toBe(3);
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
    const ownerValues = [tenantId, projectId, actor.principalId];
    const owner = await explain(db, reads.get('owner')!, ownerValues);
    const values = [...ownerValues, 'electronics'];
    const editor = await explain(db, reads.get('editor')!, values);
    const prepare = await explain(db, reads.get('prepare')!, [...values, ['electronics']]);
    // Neither projected SELECT may return data after an owner or module mismatch.
    for (const [key, extra] of [
      ['editor', []],
      ['prepare', [['electronics']]],
    ] as const) {
      const sql = reads.get(key)!;
      expect((await db.query(sql, [...ownerValues, 'robotics', ...extra])).rows).toHaveLength(0);
      expect(
        (await db.query(sql, [tenantId, projectId, outsider.principalId, 'electronics', ...extra]))
          .rows,
      ).toHaveLength(0);
    }
    await db.exec('ROLLBACK');
    console.info('Synthetic Project plan nodes', { owner, editor, prepare });

    for (const moduleKey of ['three-d', 'blocks', 'robotics']) {
      const created = await repository.createWithDraft({
        ...input,
        moduleKey,
        idempotencyKey: randomUUID(),
      });
      if (created.kind !== 'created') throw new Error('test editor creation failed');
      const id = created.project.id;
      const opened = await measure(() => repository.load(tenantId, id, actor));
      expect(opened.calls).toEqual({ acquisitions: 1, queries: 6 });
      expect(opened.result?.project.moduleKey).toBe(moduleKey);
      const preparation = await measure(() =>
        repository.prepareDraftSave(tenantId, id, actor, ['electronics', 'robotics']),
      );
      expect(preparation.calls).toEqual({ acquisitions: 1, queries: 5 });
      expect(preparation.contextChecks).toBe(1);
      expect(preparation.result?.moduleKey).toBe(moduleKey);
      expect(preparation.result?.previousDraft?.document).toBe(
        moduleKey === 'robotics' ? 1 : undefined,
      );
    }

    // A personal game still runs the live game policy. This fixture has no
    // valid game session, so both opening and save preparation must fail.
    await expect(repository.load(tenantId, gameId, actor)).rejects.toMatchObject({
      status: 403,
      response: { error: { code: 'games_access_denied' } },
    });
    await expect(repository.prepareDraftSave(tenantId, gameId, actor)).rejects.toMatchObject({
      status: 403,
      response: { error: { code: 'games_access_denied' } },
    });
    // An attempted direct read of someone else's project cannot use Seat authority.
    const foreign = { ...actor, principalId: outsider.principalId };
    expect(await repository.load(tenantId, projectId, foreign)).toBeNull();
    expect(await repository.prepareDraftSave(tenantId, projectId, foreign)).toBeNull();
    // An own-preview projection and a different active tenant retain the general ACL.
    const preview = await measure(() =>
      repository.load(tenantId, projectId, actor, { includeVersions: false, ownPreview: true }),
    );
    expect(preview.calls).toEqual({ acquisitions: 2, queries: 6 });
    expect(preview.result?.project.id).toBe(projectId);
    const different = await measure(() => repository.load(randomUUID(), projectId, actor));
    expect(different.calls).toEqual({ acquisitions: 2, queries: 7 });
    expect(different.result?.project.id).toBe(projectId);

    // A failed guard is not a cache miss. The normal project-id guard also
    // remains authoritative on the actual write after successful preparation.
    const checked: string[] = [];
    const revocable = new PgProjectRepository(pool, undefined, async (connection, check) => {
      await gamesProjectGuard(connection, check);
      checked.push(check.moduleKey ?? 'project-id');
      if (checked.length > 1) throw new Error('test access revoked');
    });
    const target = await revocable.prepareDraftSave(tenantId, projectId, actor);
    expect(target?.moduleKey).toBe('electronics');
    await expect(
      target!.save({
        document: 4,
        preview: null,
        baseRevision: receipt.value.revision,
        mutationId: randomUUID(),
      }),
    ).rejects.toThrow('test access revoked');
    await expect(revocable.load(tenantId, projectId, actor)).rejects.toThrow('test access revoked');
    await expect(revocable.prepareDraftSave(tenantId, projectId, actor)).rejects.toThrow(
      'test access revoked',
    );
    expect(checked).toEqual(['electronics', 'project-id', 'electronics', 'electronics']);
    expect(await repository.load(tenantId, projectId, actor)).toMatchObject({
      draft: receipt.value,
    });

    // A single real pg-pool slot fronts the embedded database. All three
    // repositories compete for that slot, including pool.query(callback).
    class EmbeddedClient extends EventEmitter {
      _queryable = true;
      connect(done: () => void) {
        queueMicrotask(done);
      }
      end(done: () => void) {
        queueMicrotask(done);
      }
      query(sql: string, values?: unknown[], done?: (err: unknown, rows?: unknown) => void) {
        const result = client.query(sql, values);
        if (done)
          return result.then(
            (rows) => done(null, rows),
            (err: unknown) => done(err),
          );
        return result;
      }
    }
    const shared = new pg.Pool({ max: 1, Client: EmbeddedClient } as unknown as pg.PoolConfig);
    try {
      const prefs = new PgPresentationPreferences(shared);
      const initialPrefs = await prefs.read(accountId);
      const classes = new PgClassroomRepository(shared);
      const projects = new OpenProjectUseCase(
        new PgProjectRepository(shared, undefined, gamesProjectGuard),
      );
      const competing = Promise.all([
        projects.execute(tenantId, projectId, actor, 'editor'),
        classes.listForAccount(accountId),
        prefs.write(accountId, {
          revision: initialPrefs!.revision,
          requestId: randomUUID(),
          sidebar: 'collapsed',
          motion: 'reduce',
        }),
      ]);
      const waiting = shared.waitingCount;
      const [reopened, classrooms, written] = await competing;
      expect(waiting).toBeGreaterThan(0);
      expect(reopened).toMatchObject({ ok: true, value: { draft: receipt.value } });
      expect(classrooms.some((c) => c.id === actor.studentSession.classroomId)).toBe(true);
      expect(written.code).toBe('ok');
      // The fallback must release the first lease before it resolves a different context.
      expect(await projects.execute(tenantId, projectId, foreign, 'editor')).toMatchObject({
        ok: false,
        code: 'project_not_found',
      });
      expect(await prefs.read(accountId)).toMatchObject({ sidebar: 'collapsed', motion: 'reduce' });
      expect(shared.waitingCount).toBe(0);
      expect(shared.idleCount).toBe(1);
    } finally {
      await shared.end();
    }
  } finally {
    await db.close();
  }
}, 90000);
