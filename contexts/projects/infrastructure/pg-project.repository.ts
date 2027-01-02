import type pg from 'pg';
import { withTenantContext } from '@asa-lab/database';
import type { ModulePreviewDescriptor } from '@asa-lab/module-sdk';
import { LearningWorkProtectedError, LearningWorkReadOnlyError } from '../domain/project.js';
import type {
  Project,
  ProjectDraft,
  ProjectPreview,
  ProjectScope,
  ProjectStatus,
  ProjectVersion,
} from '../domain/project.js';
import type { ProjectSnapshot, ProjectSnapshotBytes, SnapshotFormat } from '../domain/snapshot.js';
import type {
  CreateProjectInput,
  CreateProjectResult,
  DuplicateProjectInput,
  DuplicateProjectResult,
  ProjectActor,
  ProjectListFilter,
  ProjectLoadOptions,
  ProjectRepositoryPort,
  PreparedDraftSave,
  SaveDraftInput,
  SaveSnapshotInput,
} from '../application/ports.js';

interface SnapshotRow {
  project_id: string;
  content_type: SnapshotFormat;
  width: number;
  height: number;
  source_revision: number | string;
  captured_at: string;
}

function toSnapshot(row: SnapshotRow): ProjectSnapshot {
  return {
    projectId: row.project_id,
    contentType: row.content_type,
    width: Number(row.width),
    height: Number(row.height),
    sourceRevision: Number(row.source_revision),
    capturedAt: String(row.captured_at),
  };
}

interface PreviewRow {
  preview_json?: ModulePreviewDescriptor | null;
  preview_digest?: string | null;
  snapshot_revision?: number | string | null;
}

interface ProjectRow extends PreviewRow {
  id: string;
  project_scope: ProjectScope;
  private_classroom_copy?: boolean;
  classroom_id: string | null;
  module_key: string;
  title: string;
  status: ProjectStatus;
  created_at: string;
  updated_at?: string;
  request_fingerprint?: string | null;
  copied_from_project_id?: string | null;
  copied_from_author?: string | null;
  copied_from_title?: string | null;
  copied_at?: string | Date | null;
  description?: string | null;
  tags?: string[] | null;
  license?: string | null;
}

/**
 * Both columns are filled together or not at all, but a row written by an older
 * build, a restored backup or a partial migration can carry one without the
 * other. A half-preview is treated as no preview rather than as a card with a
 * picture nobody can invalidate.
 */
function toPreview(row: PreviewRow): ProjectPreview | null {
  const descriptor = row.preview_json ?? null;
  const digest = row.preview_digest ?? null;
  if (descriptor === null || digest === null) return null;
  return { digest, descriptor };
}

function toProject(row: ProjectRow, preview: ProjectPreview | null = toPreview(row)): Project {
  const revision = row.snapshot_revision;
  return {
    id: row.id,
    scope: row.project_scope,
    ...(row.private_classroom_copy === true ? { privateClassroomCopy: true } : {}),
    classroomId: row.classroom_id,
    moduleKey: row.module_key,
    title: row.title,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at ?? row.created_at).toISOString(),
    preview,
    snapshotRevision: revision === null || revision === undefined ? null : Number(revision),
    description: row.description ?? null,
    tags: row.tags ?? [],
    license: row.license ?? 'reserved',
    copiedFrom:
      row.copied_from_project_id && row.copied_from_author && row.copied_from_title
        ? {
            projectId: row.copied_from_project_id,
            author: row.copied_from_author,
            title: row.copied_from_title,
            at:
              row.copied_at instanceof Date
                ? row.copied_at.toISOString()
                : String(row.copied_at ?? ''),
          }
        : null,
  };
}

function compareProjectPageRows(
  left: Project,
  right: Project,
  sort: ProjectListFilter['sort'],
): number {
  const order =
    sort === 'title'
      ? Buffer.compare(Buffer.from(left.title), Buffer.from(right.title))
      : Date.parse(left.updatedAt) - Date.parse(right.updatedAt);
  const tie = left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  return (sort === 'title' || sort === 'oldest' ? 1 : -1) * (order || tie);
}

const ACCESS_SQL = `(
  (p.project_scope = 'personal'
     AND ((p.owner_principal_id IS NOT NULL AND p.owner_principal_id = $3)
          OR ($4::uuid IS NOT NULL AND p.created_by = $4)))
  OR (p.project_scope = 'classroom' AND EXISTS (
        SELECT 1 FROM classroom_memberships m
         WHERE m.tenant_id = p.tenant_id AND m.classroom_id = p.classroom_id
           AND $4::uuid IS NOT NULL AND m.user_id = $4
           AND (m.member_role IN ('owner', 'co_teacher')
                OR NOT learning_seat_owned_classroom_assignment_work_project(p.id))))
  OR (p.project_scope = 'personal' AND p.owner_principal_id IN (
        SELECT scope.seat_principal_id FROM teacher_seat_scope($3) scope))
  OR (p.project_scope = 'personal' AND learning_linked_project_access($3, p.id))
  OR (p.project_scope = 'classroom' AND learning_legacy_classroom_work_access($3, p.id))
)`;

// The teacher's authority to open a pupil's personal draft belongs to the
// classroom flow. A personal card may only read its owner's work (including
// linked accounts), or a class project managed by the caller.
const OWN_PREVIEW_FILTER = `AND p.status <> 'trashed'
  AND p.module_key IN ('electronics','three-d','robotics','cad')
  AND (
    p.owner_principal_id = $3
    OR (p.owner_principal_id IS NULL AND p.created_by = $4)
    OR learning_linked_project_access($3, p.id)
    OR learning_legacy_classroom_work_access($3, p.id)
    OR (p.project_scope = 'classroom' AND NOT learning_seat_owned_classroom_assignment_work_project(p.id) AND EXISTS (
      SELECT 1 FROM classroom_memberships m
       WHERE m.tenant_id = p.tenant_id AND m.classroom_id = p.classroom_id
         AND m.user_id = $4 AND m.member_role IN ('owner', 'co_teacher')))
  )`;

const EDIT_ACCESS_SQL = `(
  (p.project_scope = 'personal'
     AND ((p.owner_principal_id IS NOT NULL AND p.owner_principal_id = $3)
          OR ($4::uuid IS NOT NULL AND p.created_by = $4)))
  OR (p.project_scope = 'classroom' AND EXISTS (
        SELECT 1 FROM classroom_memberships m
         WHERE m.tenant_id = p.tenant_id AND m.classroom_id = p.classroom_id
           AND $4::uuid IS NOT NULL AND m.user_id = $4
           AND m.member_role IN ('owner', 'co_teacher')))
  OR (p.project_scope = 'personal' AND p.owner_principal_id IN (
        SELECT scope.seat_principal_id FROM teacher_seat_scope($3) scope))
  OR (p.project_scope = 'personal' AND learning_linked_project_access($3, p.id))
  OR (p.project_scope = 'classroom' AND learning_legacy_classroom_work_access($3, p.id))
)`;

interface ResolvedProjectContext {
  readonly tenantId: string;
  readonly userId: string | null;
}

/** Composition may add a current subject policy without replacing Project ACL.
 * Runs on the same transaction client before protected data is read or changed.
 * Any locks it acquires live through the Project transaction's commit/rollback.
 */
export type ProjectTransactionGuard = (
  client: pg.PoolClient,
  input: {
    readonly tenantId: string;
    readonly actor: ProjectActor;
    readonly projectId?: string;
    readonly moduleKey?: string;
    readonly operation?: 'list' | 'create';
    readonly scope?: ProjectScope;
  },
) => Promise<void | { readonly excludeGames: true }>;

/**
 * Notes project work in the record of the class it belongs to.
 *
 * Which class that is follows from the project, so the caller passes only who
 * acted and what they did. A personal project owned by a learner belongs to
 * their class whoever is working on it, which is what puts a teacher's
 * correction on the learner's own record. A teacher's own project belongs to no
 * class and is not recorded.
 *
 * An optional activity failure is isolated with a savepoint, so it cannot
 * abort the surrounding project transaction. Failure to recover still aborts
 * the write; the caller must never acknowledge work that was rolled back.
 */
async function recordClassroomActivity(
  client: { query: (text: string, values: unknown[]) => Promise<unknown> },
  principalId: string,
  projectId: string,
  action: string,
): Promise<void> {
  await client.query('SAVEPOINT project_activity', []);
  try {
    await client.query(`SELECT classroom_activity_record_project($1,$2,$3)`, [
      principalId,
      projectId,
      action,
    ]);
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT project_activity', []);
    // Do not log the query, document, account or database error detail.
    console.warn('project_activity_record_failed', {
      action,
      code:
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'string' &&
        /^[A-Z0-9]{5}$/.test(error.code)
          ? error.code
          : 'unknown',
    });
  }
  await client.query('RELEASE SAVEPOINT project_activity', []);
}

export class PgProjectRepository implements ProjectRepositoryPort {
  constructor(
    private readonly pool: pg.Pool,
    private readonly transactionClient?: pg.PoolClient,
    private readonly transactionGuard?: ProjectTransactionGuard,
    private readonly hideConvertedLegacy = false,
  ) {}

  /** Reuse the caller's transaction for a multi-domain command. */
  inTransaction(client: pg.PoolClient): PgProjectRepository {
    return new PgProjectRepository(
      this.pool,
      client,
      this.transactionGuard,
      this.hideConvertedLegacy,
    );
  }

  private async withEditorWriteContext<T>(
    tenantId: string,
    projectId: string,
    operation: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await withTenantContext(this.pool, tenantId, async (client) => {
        const hasImmutableOrigin = async () => {
          const result = await client.query<{ has_origin: boolean }>(
            'SELECT project_editor_has_immutable_learning_origin($1) AS has_origin',
            [projectId],
          );
          return result.rows[0].has_origin;
        };
        // A committed immutable origin stays protected even after its Work is
        // withdrawn. Publication rejects it before Draft, so retain the existing
        // School writer order instead of introducing Project -> Draft there.
        if (!(await hasImmutableOrigin())) {
          // Nothing has been written or row-locked in this transaction yet.
          // Origin INSERT guards also lock Project. READ COMMITTED needs a new
          // statement after the wait: the initial absence may no longer hold.
          await client.query('SAVEPOINT project_publication_order');
          await client.query('SELECT id FROM projects WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [
            tenantId,
            projectId,
          ]);
          if (await hasImmutableOrigin()) {
            // Roll back only the classification lock, before any operation SQL.
            // Keeping it would invert a concurrent legacy submission's order.
            await client.query('ROLLBACK TO SAVEPOINT project_publication_order');
          }
          await client.query('RELEASE SAVEPOINT project_publication_order');
        }
        // An ordinary Project keeps its early lock through commit; concurrent
        // publication and origin attachment cannot cross its Draft/Snapshot.
        // The operation's actor/access predicates and Learning guards still run.
        return operation(client);
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P5L02'
      ) {
        throw new LearningWorkReadOnlyError();
      }
      throw error;
    }
  }

  private async markPersonalLearningProjects(
    client: pg.PoolClient,
    viewerPrincipalId: string,
    rows: ProjectRow[],
  ): Promise<Project[]> {
    if (rows.length === 0) return [];
    const markers = await client.query<{ project_id: string }>(
      `SELECT project_id FROM learning_personal_project_origin_ids($1::uuid,$2::uuid[])`,
      [viewerPrincipalId, rows.map((row) => row.id)],
    );
    const learningIds = new Set(markers.rows.map((row) => row.project_id));
    return rows.map((row) => ({ ...toProject(row), isLearningWork: learningIds.has(row.id) }));
  }

  private async mergeLinkedPersonalProjects(
    actor: ProjectActor,
    status: ProjectStatus,
    filter: ProjectListFilter,
    own: Project[],
  ): Promise<Project[]> {
    if (filter.kind === 'personal') return own;
    const linkedRows: ProjectRow[] = [];
    const linkedPageSize = filter.limit ?? 100;
    let linkedAfter = filter.after;
    while (true) {
      const linked = await this.pool.query<{ project: ProjectRow }>(
        `SELECT project FROM learning_linked_account_project_list(
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          actor.principalId,
          status,
          filter.moduleKey ?? null,
          filter.search ?? null,
          filter.excludeGames ?? false,
          filter.sort ?? 'recent',
          linkedAfter?.id ?? null,
          (filter.sort === 'title' ? linkedAfter?.title : linkedAfter?.updatedAt) ?? null,
          linkedPageSize,
          filter.collection ?? null,
        ],
      );
      linkedRows.push(...linked.rows.map((row) => row.project));
      if (filter.limit !== undefined || linked.rows.length < linkedPageSize) break;
      const last = toProject(linked.rows.at(-1)!.project);
      linkedAfter = { id: last.id, title: last.title, updatedAt: last.updatedAt };
    }
    const combined = new Map(own.map((project) => [project.id, project]));
    for (const row of linkedRows) {
      const project = toProject(row);
      combined.set(project.id, { ...project, isLearningWork: true });
    }
    return [...combined.values()]
      .sort((left, right) => compareProjectPageRows(left, right, filter.sort))
      .slice(0, filter.limit);
  }

  private async projectContext(
    _activeTenantId: string,
    projectId: string,
    actor: ProjectActor,
  ): Promise<ResolvedProjectContext | null> {
    void _activeTenantId;
    const result = await this.pool.query(
      `SELECT tenant_id, user_id FROM project_context_for_principal($1, $2)`,
      [actor.principalId, projectId],
    );
    const row = result.rows[0] as { tenant_id: string; user_id: string | null } | undefined;
    return row ? { tenantId: row.tenant_id, userId: row.user_id } : null;
  }

  /** Resolve a Seat's own editor in its active tenant without waiting for the
   * pool twice. A linked or classroom project may live elsewhere, so a miss
   * falls back to the full context resolver after releasing this connection. */
  private async withDraftRead<T>(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    ownPreview: boolean,
    read: (
      client: pg.PoolClient,
      access: ResolvedProjectContext,
      predicate: string,
      values: [string, string, string, string | null],
    ) => Promise<T | null>,
  ): Promise<T | null> {
    const guard = this.transactionGuard;
    const principalId = actor.principalId;
    if (
      !ownPreview &&
      guard &&
      actor.userId === null &&
      actor.studentSession?.tenantId === tenantId
    ) {
      const local = await withTenantContext(this.pool, tenantId, async (client) => {
        const found = await client.query<{ module_key: string }>(
          `SELECT p.module_key FROM public.projects p
            WHERE p.tenant_id=$1 AND p.id=$2
              AND p.project_scope='personal' AND p.owner_principal_id=$3
              AND p.module_key IN ('blocks','electronics','three-d','robotics')
              AND EXISTS (
                SELECT 1 FROM public.project_context_for_principal($3,$2) c
                 WHERE c.tenant_id=p.tenant_id AND c.user_id IS NULL
              )`,
          [tenantId, projectId, principalId],
        );
        const moduleKey = found.rows[0]?.module_key;
        if (!moduleKey) return null;
        // The module came from the same authorized RLS read as the context.
        // A guard rejection or a later failed ownership check is final.
        await guard(client, { tenantId, actor, moduleKey });
        const result = await read(
          client,
          { tenantId, userId: null },
          "p.project_scope='personal' AND p.owner_principal_id=$3 AND p.module_key=$4",
          [tenantId, projectId, principalId, moduleKey],
        );
        return { result };
      });
      if (local) return local.result;
    }
    const access = await this.projectContext(tenantId, projectId, actor);
    if (!access) return null;
    return withTenantContext(this.pool, access.tenantId, async (client) => {
      await guard?.(client, { tenantId: access.tenantId, actor, projectId });
      return read(client, access, ownPreview ? `${ACCESS_SQL} ${OWN_PREVIEW_FILTER}` : ACCESS_SQL, [
        access.tenantId,
        projectId,
        principalId,
        access.userId,
      ]);
    });
  }

  async authorize(
    tenantId: string,
    projectId: string,
    principalId: string,
    access: 'read' | 'edit',
  ) {
    const context = await this.projectContext(tenantId, projectId, { principalId, userId: null });
    if (!context) return null;
    return withTenantContext(this.pool, context.tenantId, async (client) => {
      const predicate = access === 'edit' ? EDIT_ACCESS_SQL : ACCESS_SQL;
      const result = await client.query(
        `SELECT p.id,p.module_key,p.status
           FROM projects p
          WHERE p.tenant_id=$1 AND p.id=$2 AND p.status <> 'trashed' AND ${predicate}`,
        [context.tenantId, projectId, principalId, context.userId],
      );
      const row = result.rows[0] as
        { id: string; module_key: string; status: ProjectStatus } | undefined;
      return row
        ? {
            tenantId: context.tenantId,
            userId: context.userId,
            projectId: row.id,
            moduleKey: row.module_key,
            status: row.status,
          }
        : null;
    });
  }

  async createWithDraft(input: CreateProjectInput): Promise<CreateProjectResult> {
    return this.createWithDraftInternal(input, null);
  }

  // The origin of an ordinary duplicate is resolved only from its locked
  // source Project. No controller/HTTP port can provide this internal branch.
  private async createWithDraftInternal(
    input: CreateProjectInput,
    inheritedProjectId: string | null,
  ): Promise<CreateProjectResult> {
    const privateClassroomCopy = input.privateClassroomCopyOrigin;
    if (
      privateClassroomCopy &&
      (input.scope !== 'personal' ||
        input.classroomId !== null ||
        inheritedProjectId !== null ||
        input.publicationCopyOrigin)
    ) {
      throw new Error('invalid private classroom copy destination');
    }
    if (inheritedProjectId !== null && input.publicationCopyOrigin) {
      throw new Error('ordinary duplicate cannot create a new public acquisition');
    }
    const { principalId, userId } = input.actor;
    let projectTenantId = input.tenantId;
    let projectUserId = userId;
    if (input.scope === 'classroom') {
      const access = await this.pool.query(
        `SELECT tenant_id, user_id
           FROM classroom_project_context_for_principal($1, $2)`,
        [principalId, input.classroomId],
      );
      const row = access.rows[0] as { tenant_id: string; user_id: string } | undefined;
      if (!row) return { kind: 'classroom_not_found' };
      projectTenantId = row.tenant_id;
      projectUserId = row.user_id;
    }
    // Prepare the largest parameters before borrowing the write connection.
    const documentJson = JSON.stringify(input.initialDocument);
    const previewJson = input.initialPreview
      ? JSON.stringify(input.initialPreview.descriptor)
      : null;
    const create = async (client: pg.PoolClient): Promise<CreateProjectResult> => {
      await this.transactionGuard?.(client, {
        tenantId: projectTenantId,
        actor: input.actor,
        moduleKey: input.moduleKey,
        operation: 'create',
        scope: input.scope,
      });
      let projectTitle = input.title;
      if (input.automaticTitlePrefix) {
        const sequenceLockKey = JSON.stringify([
          projectTenantId,
          principalId,
          input.scope,
          input.classroomId,
          input.moduleKey,
        ]);
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
          sequenceLockKey,
        ]);
        const counted = await client.query(
          `SELECT COUNT(*)::integer AS project_count
             FROM projects p
            WHERE p.tenant_id = $1
              AND p.project_scope = $2
              AND p.module_key = $3
              AND ($4::uuid IS NULL OR p.classroom_id = $4)
              AND ((p.owner_principal_id IS NOT NULL AND p.owner_principal_id = $5)
                   OR ($6::uuid IS NOT NULL AND p.created_by = $6))`,
          [
            projectTenantId,
            input.scope,
            input.moduleKey,
            input.classroomId,
            principalId,
            projectUserId,
          ],
        );
        const row = counted.rows[0] as { project_count: number | string } | undefined;
        projectTitle = `${input.automaticTitlePrefix} ${Number(row?.project_count ?? 0) + 1}`;
      }
      const conflictTarget =
        projectUserId === null
          ? `(tenant_id, owner_principal_id, idempotency_key)
             WHERE idempotency_key IS NOT NULL AND owner_principal_id IS NOT NULL`
          : `(tenant_id, created_by, idempotency_key)
             WHERE idempotency_key IS NOT NULL`;
      const inserted = await client.query(
        `INSERT INTO projects
           (tenant_id, project_scope, classroom_id, module_key, title,
            created_by, owner_principal_id, idempotency_key, request_fingerprint,
            copied_from_project_id, copied_from_author, copied_from_title, copied_at,
            copied_from_publication_id, copied_from_revision_id, copied_from_version_id,
            copied_from_license, license)
         SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,
                CASE WHEN $17::uuid IS NOT NULL THEN source.copied_from_project_id ELSE $10::uuid END,
                CASE WHEN $17::uuid IS NOT NULL THEN source.copied_from_author ELSE $11::varchar END,
                CASE WHEN $17::uuid IS NOT NULL THEN source.copied_from_title ELSE $12::varchar END,
                CASE WHEN $17::uuid IS NOT NULL THEN source.copied_at
                     WHEN $10::uuid IS NULL THEN NULL ELSE now() END,
                CASE WHEN $17::uuid IS NOT NULL THEN source.copied_from_publication_id ELSE $13::uuid END,
                CASE WHEN $17::uuid IS NOT NULL THEN source.copied_from_revision_id ELSE $14::uuid END,
                CASE WHEN $17::uuid IS NOT NULL THEN source.copied_from_version_id ELSE $15::uuid END,
                CASE WHEN $17::uuid IS NOT NULL THEN source.copied_from_license ELSE $16::varchar END,
                COALESCE($16::varchar,'reserved'::varchar)
           FROM (SELECT 1) AS one_insert
           LEFT JOIN projects source ON source.tenant_id=$1::uuid AND source.id=$17::uuid
          WHERE $17::uuid IS NULL OR source.id IS NOT NULL
         ON CONFLICT ${conflictTarget} DO NOTHING
         RETURNING id, project_scope, classroom_id, module_key, title, status, created_at,
                   copied_from_project_id, copied_from_author, copied_from_title, copied_at, license`,
        [
          projectTenantId,
          input.scope,
          input.classroomId,
          input.moduleKey,
          projectTitle,
          projectUserId,
          principalId,
          input.idempotencyKey,
          input.requestFingerprint,
          input.publicationCopyOrigin?.projectId ?? null,
          input.publicationCopyOrigin?.author ?? null,
          input.publicationCopyOrigin?.title ?? null,
          input.publicationCopyOrigin?.publicationId ?? null,
          input.publicationCopyOrigin?.revisionId ?? null,
          input.publicationCopyOrigin?.versionId ?? null,
          input.publicationCopyOrigin?.license ?? null,
          inheritedProjectId,
        ],
      );
      if (inserted.rows.length === 0) {
        const existing = await client.query(
          `SELECT p.id, p.project_scope, p.classroom_id, p.module_key, p.title,
           p.copied_from_project_id, p.copied_from_author, p.copied_from_title, p.copied_at,
           p.description, p.tags, p.license,
                  p.status, p.created_at, p.request_fingerprint,
                  d.preview_json, d.preview_digest
             FROM projects p
             LEFT JOIN project_drafts d ON d.tenant_id = p.tenant_id AND d.project_id = p.id
            WHERE p.tenant_id = $1 AND p.idempotency_key = $2
              AND ((p.owner_principal_id IS NOT NULL AND p.owner_principal_id = $3)
                   OR ($4::uuid IS NOT NULL AND p.created_by = $4))`,
          [projectTenantId, input.idempotencyKey, principalId, projectUserId],
        );
        const row = existing.rows[0] as ProjectRow | undefined;
        if (!row || row.request_fingerprint !== input.requestFingerprint) {
          return { kind: 'conflict' };
        }
        return { kind: 'existing', project: toProject(row) };
      }
      const project = toProject(inserted.rows[0] as ProjectRow, input.initialPreview);
      // Mark the trusted internal writer path within this INSERT transaction.
      // Old/direct-SQL writers without a marker remain unknown.
      const writerOperation =
        inheritedProjectId !== null
          ? 'ordinary_duplicate'
          : input.publicationCopyOrigin
            ? 'public_acquisition'
            : 'native';
      if (!privateClassroomCopy) {
        await client.query(
          'SELECT public.record_project_writer_evidence($1::uuid,$2::uuid,$3::varchar,$4::uuid)',
          [principalId, project.id, writerOperation, inheritedProjectId],
        );
      }
      await client.query(
        `INSERT INTO project_drafts
           (project_id, tenant_id, document_json, updated_by, updated_by_principal_id,
            preview_json, preview_digest)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
        [
          project.id,
          projectTenantId,
          documentJson,
          projectUserId,
          principalId,
          previewJson,
          input.initialPreview?.digest ?? null,
        ],
      );
      if (privateClassroomCopy) {
        const { source } = privateClassroomCopy;
        await client.query(
          'SELECT public.record_classroom_private_project_copy($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [
            principalId,
            project.id,
            privateClassroomCopy.classroomId,
            privateClassroomCopy.seatId,
            privateClassroomCopy.projectId,
            source.kind === 'free' ? source.revision : null,
            source.kind === 'submission' ? source.attemptId : null,
            source.kind === 'submission' ? source.submissionId : null,
            source.kind === 'submission' ? source.projectVersionId : null,
          ],
        );
      }
      // Only this newly created public acquisition issues a durable receipt.
      // Inherited ordinary duplicates and idempotent replays never reach it.
      if (input.publicationCopyOrigin) {
        await client.query(
          'SELECT public.record_publication_copy_acquisition($1::uuid,$2::uuid,$3::uuid,$4::uuid)',
          [
            principalId,
            project.id,
            input.publicationCopyOrigin.publicationId,
            input.publicationCopyOrigin.revisionId,
          ],
        );
      }
      await client.query(
        `INSERT INTO audit_events
           (tenant_id, actor_user_id, entity_type, entity_id, action, payload_json)
         VALUES ($1,$2,'project',$3,'project.created',$4)`,
        [
          projectTenantId,
          projectUserId,
          project.id,
          JSON.stringify({
            title: project.title,
            moduleKey: project.moduleKey,
            scope: project.scope,
            classroomId: project.classroomId,
            actorPrincipalId: principalId,
          }),
        ],
      );
      await recordClassroomActivity(client, principalId, project.id, 'project.created');
      return { kind: 'created', project };
    };
    if (this.transactionClient) {
      await this.transactionClient.query("SELECT set_config('app.tenant_id', $1, true)", [
        projectTenantId,
      ]);
      return create(this.transactionClient);
    }
    return withTenantContext(this.pool, projectTenantId, create);
  }

  async duplicateWithDraft(input: DuplicateProjectInput): Promise<DuplicateProjectResult> {
    const access = await this.projectContext(input.tenantId, input.projectId, input.actor);
    if (access === null) return { kind: 'project_not_found' };
    return withTenantContext(this.pool, access.tenantId, async (client) => {
      await this.transactionGuard?.(client, {
        tenantId: access.tenantId,
        actor: input.actor,
        projectId: input.projectId,
      });
      // Origin and legacy-work claims lock this same Project row before writing
      // their immutable proof. Keep the lock until the copy is committed so a
      // retry cannot race a new claim or return an earlier idempotent copy.
      const found = await client.query(
        `SELECT p.id,p.project_scope,p.classroom_id,p.module_key,p.status,
                d.document_json,d.preview_json,d.preview_digest
           FROM projects p
           JOIN project_drafts d ON d.tenant_id=p.tenant_id AND d.project_id=p.id
          WHERE p.tenant_id=$1 AND p.id=$2 AND p.status <> 'trashed'
            AND ${ACCESS_SQL}
          FOR UPDATE OF p`,
        [access.tenantId, input.projectId, input.actor.principalId, access.userId],
      );
      const source = found.rows[0] as (ProjectRow & { document_json: unknown }) | undefined;
      if (!source) return { kind: 'project_not_found' };
      const policy = await client.query<{ allowed: boolean }>(
        `SELECT learning_original_project_duplicate_allowed($1,$2) AS allowed`,
        [input.actor.principalId, input.projectId],
      );
      if (!policy.rows[0]?.allowed) return { kind: 'learning_work_protected' };
      return this.inTransaction(client).createWithDraftInternal(
        {
          tenantId: access.tenantId,
          scope: source.project_scope,
          classroomId: source.classroom_id,
          actor: input.actor,
          moduleKey: source.module_key,
          title: input.title,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: input.requestFingerprint,
          initialDocument: source.document_json,
          // A copy of the same document is the same picture.
          initialPreview: toPreview(source),
        },
        source.id,
      );
    });
  }

  async nextTitleSequence(input: {
    readonly tenantId: string;
    readonly scope: ProjectScope;
    readonly classroomId: string | null;
    readonly actor: ProjectActor;
    readonly moduleKey: string;
  }): Promise<number | null> {
    let projectTenantId = input.tenantId;
    let projectUserId = input.actor.userId;
    if (input.scope === 'classroom') {
      const access = await this.pool.query(
        `SELECT tenant_id, user_id
           FROM classroom_project_context_for_principal($1, $2)`,
        [input.actor.principalId, input.classroomId],
      );
      const row = access.rows[0] as { tenant_id: string; user_id: string } | undefined;
      if (!row) return null;
      projectTenantId = row.tenant_id;
      projectUserId = row.user_id;
    }

    return withTenantContext(this.pool, projectTenantId, async (client) => {
      await this.transactionGuard?.(client, {
        tenantId: projectTenantId,
        actor: input.actor,
        moduleKey: input.moduleKey,
      });
      const counted = await client.query(
        `SELECT COUNT(*)::integer AS project_count
           FROM projects p
          WHERE p.tenant_id = $1
            AND p.project_scope = $2
            AND p.module_key = $3
            AND ($4::uuid IS NULL OR p.classroom_id = $4)
            AND ((p.owner_principal_id IS NOT NULL AND p.owner_principal_id = $5)
                 OR ($6::uuid IS NOT NULL AND p.created_by = $6))`,
        [
          projectTenantId,
          input.scope,
          input.moduleKey,
          input.classroomId,
          input.actor.principalId,
          projectUserId,
        ],
      );
      const row = counted.rows[0] as { project_count: number | string } | undefined;
      return Number(row?.project_count ?? 0) + 1;
    });
  }

  async listForActor(
    tenantId: string,
    actor: ProjectActor,
    filter: ProjectListFilter,
  ): Promise<Project[]> {
    // Group the two personal editors in one query, before applying the cursor
    // and LIMIT. Individual rows retain their real module and route.
    const models = filter.scope === 'personal' && filter.moduleKey === 'models';
    const status = filter.status ?? 'active';
    const kind = filter.kind ?? 'all';
    // Apply this before the cursor and LIMIT. The explicit three-d filter,
    // older installations and a disabled CAD pilot always expose originals.
    const withoutCopies = async (client: pg.PoolClient): Promise<string> => {
      if (
        !this.hideConvertedLegacy ||
        status !== 'active' ||
        filter.scope === 'classroom' ||
        kind === 'learning' ||
        (filter.moduleKey !== undefined && !models)
      )
        return '';
      const schema = await client.query<{ installed: boolean }>(
        `SELECT set_config('app.cad_legacy_owner',$1,true),
                to_regclass('public.cad_active_legacy_copies') IS NOT NULL AS installed`,
        [actor.principalId],
      );
      return schema.rows[0]?.installed
        ? `AND NOT EXISTS (
             SELECT 1 FROM public.cad_active_legacy_copies link
              WHERE link.tenant_id=$1 AND link.owner_principal_id=$2
                AND link.source_project_id=p.id AND link.source_revision=link.current_revision
           )`
        : '';
    };
    // Cursor precision matches the ISO milliseconds exposed by the API. ID is
    // the tie breaker, including multiple writes in the same millisecond.
    const sortColumn =
      filter.sort === 'title' ? 'p.title COLLATE "C"' : "date_trunc('milliseconds', d.updated_at)";
    const ascending = filter.sort === 'title' || filter.sort === 'oldest';
    // updateStatus timestamps the draft when it enters the trash. Draft edits
    // are blocked there. Expire only its list entry, before pagination, so a
    // frozen publication and the owner's ability to restore by ID survive.
    const trashWindow =
      status === 'trashed' && filter.scope !== 'classroom'
        ? `AND (p.project_scope <> 'personal' OR d.updated_at > now() - interval '168 hours'
                OR learning_personal_project_is_learning($2, p.id))`
        : '';
    const tail = (index: number): string =>
      ` AND ($${index}::text IS NULL OR ${models ? "p.module_key IN ('three-d','cad')" : `p.module_key=$${index}`})
        AND ($${index + 2}::text IS NULL OR strpos(lower(p.title), lower($${index + 2})) > 0)
        AND (NOT $${index + 3}::boolean OR p.module_key NOT IN ('chess', 'checkers'))
        ${trashWindow}
        AND ($${index + 4}::uuid IS NULL OR (${sortColumn}, p.id) ${ascending ? '>' : '<'}
          (${filter.sort === 'title' ? `$${index + 5}::text COLLATE "C"` : `$${index + 5}::timestamptz`}, $${index + 4}::uuid))
        ORDER BY ${sortColumn} ${ascending ? 'ASC' : 'DESC'}, p.id ${ascending ? 'ASC' : 'DESC'} LIMIT $${index + 1}`;
    // Recheck inside the same transaction that reads game rows. Mixed lists
    // keep ordinary projects when admission is denied; an explicit game filter
    // is rejected by the injected application guard. Existing ACL is unchanged.
    let excludeGames = filter.excludeGames ?? false;
    const pageValuesFor = async (client: pg.PoolClient, scopedTenantId: string) => {
      if (!excludeGames) {
        const guarded = await this.transactionGuard?.(client, {
          tenantId: scopedTenantId,
          actor,
          operation: 'list',
          ...(filter.moduleKey === undefined ? {} : { moduleKey: filter.moduleKey }),
        });
        if (guarded?.excludeGames) excludeGames = true;
      }
      return [
        filter.moduleKey ?? null,
        filter.limit ?? null,
        filter.search ?? null,
        excludeGames,
        filter.after?.id ?? null,
        (filter.sort === 'title' ? filter.after?.title : filter.after?.updatedAt) ?? null,
      ];
    };
    const finishPersonalPage = async (own: Project[]) => {
      let personalProjects = own;
      if (
        filter.scope === 'personal' &&
        kind !== 'learning' &&
        (filter.collection === undefined || filter.collection === 'active')
      ) {
        const other = await this.pool.query<{ tenant_id: string | null }>(
          'SELECT public.project_private_classroom_copy_tenant($1,$2) AS tenant_id',
          [actor.principalId, tenantId],
        );
        const personalTenant = other.rows[0]?.tenant_id;
        if (personalTenant) {
          const copies = await withTenantContext(this.pool, personalTenant, async (client) => {
            const result = await client.query<ProjectRow>(
              `SELECT p.id,p.project_scope,p.classroom_id,p.module_key,p.title,p.status,p.created_at,
                      p.description,p.tags,p.license,d.updated_at,d.preview_json,d.preview_digest,
                      s.source_revision AS snapshot_revision
                 FROM projects p
                 JOIN public.project_private_classroom_copies($2,NULL) copy ON copy.project_id=p.id
                 JOIN project_drafts d ON d.tenant_id=p.tenant_id AND d.project_id=p.id
                 LEFT JOIN project_snapshots s ON s.tenant_id=p.tenant_id AND s.project_id=p.id
                WHERE p.tenant_id=$1 AND p.owner_principal_id=$2
                  AND p.project_scope='personal' AND p.status=$3
                ${tail(4)}`,
              [
                personalTenant,
                actor.principalId,
                status,
                ...(await pageValuesFor(client, personalTenant)),
              ],
            );
            return result.rows.map((row) => toProject(row));
          });
          personalProjects = [...own, ...copies]
            .sort((left, right) => compareProjectPageRows(left, right, filter.sort))
            .slice(0, filter.limit);
        }
      }
      return this.mergeLinkedPersonalProjects(
        actor,
        status,
        // Linked coursework may include legacy scenes. CAD is personal-only.
        { ...filter, ...(models ? { moduleKey: 'three-d' } : {}), excludeGames },
        personalProjects,
      );
    };
    if (filter.scope === 'classroom' && filter.classroomId) {
      const access = await this.pool.query(
        `SELECT tenant_id, user_id
           FROM classroom_project_context_for_principal($1, $2)`,
        [actor.principalId, filter.classroomId],
      );
      const row = access.rows[0] as { tenant_id: string; user_id: string } | undefined;
      if (!row) return [];
      return withTenantContext(this.pool, row.tenant_id, async (client) => {
        const pageValues = await pageValuesFor(client, row.tenant_id);
        const result = await client.query(
          `SELECT p.id,p.project_scope,p.classroom_id,p.module_key,p.title,p.status,p.created_at,
                  d.updated_at,d.preview_json,d.preview_digest,s.source_revision AS snapshot_revision
             FROM projects p
             JOIN project_drafts d ON d.tenant_id=p.tenant_id AND d.project_id=p.id
             LEFT JOIN project_snapshots s ON s.tenant_id=p.tenant_id AND s.project_id=p.id
            WHERE p.tenant_id=$1 AND p.project_scope='classroom'
              AND p.classroom_id=$2 AND p.status=$3
            ${tail(4)}`,
          [row.tenant_id, filter.classroomId, status, ...pageValues],
        );
        return (result.rows as ProjectRow[]).map((row) => toProject(row));
      });
    }
    if (actor.userId === null) {
      if (filter.scope === 'classroom') return [];
      const own = await withTenantContext(this.pool, tenantId, async (client) => {
        const pageValues = await pageValuesFor(client, tenantId);
        const result = await client.query(
          `SELECT p.id, p.project_scope, p.classroom_id, p.module_key, p.title,
           p.copied_from_project_id, p.copied_from_author, p.copied_from_title, p.copied_at,
           p.description, p.tags, p.license,
                  p.status, p.created_at, d.updated_at, d.preview_json, d.preview_digest,
                  s.source_revision AS snapshot_revision
             FROM projects p
             JOIN project_drafts d ON d.tenant_id=p.tenant_id AND d.project_id=p.id
             LEFT JOIN project_snapshots s ON s.tenant_id=p.tenant_id AND s.project_id=p.id
            WHERE p.tenant_id=$1 AND p.owner_principal_id=$2
              AND p.project_scope='personal' AND p.status=$3
              AND ($10::text = 'all' OR
                   learning_personal_project_is_learning($2,p.id) = ($10::text = 'learning'))
              AND (($11::text IS NULL AND
                    COALESCE(learning_project_archive_bucket($2,p.id),'active') <> 'learning_archive')
                   OR ($11::text IS NOT NULL AND
                    COALESCE(learning_project_archive_bucket($2,p.id),'active') = $11))
            ${await withoutCopies(client)}
            ${tail(4)}`,
          [tenantId, actor.principalId, status, ...pageValues, kind, filter.collection ?? null],
        );
        return this.markPersonalLearningProjects(
          client,
          actor.principalId,
          result.rows as ProjectRow[],
        );
      });
      return finishPersonalPage(own);
    }
    if (filter.scope === 'personal') {
      const own = await withTenantContext(this.pool, tenantId, async (client) => {
        const pageValues = await pageValuesFor(client, tenantId);
        const result = await client.query(
          `SELECT p.id, p.project_scope, p.classroom_id, p.module_key, p.title,
           p.copied_from_project_id, p.copied_from_author, p.copied_from_title, p.copied_at,
           p.description, p.tags, p.license,
                  p.status, p.created_at, d.updated_at, d.preview_json, d.preview_digest,
                  s.source_revision AS snapshot_revision
             FROM projects p
             JOIN project_drafts d ON d.tenant_id=p.tenant_id AND d.project_id=p.id
             LEFT JOIN project_snapshots s ON s.tenant_id=p.tenant_id AND s.project_id=p.id
            WHERE p.tenant_id = $1 AND p.project_scope = 'personal' AND p.status = $4
              AND ((p.owner_principal_id IS NOT NULL AND p.owner_principal_id = $2)
                   OR p.created_by = $3)
              AND ($11::text = 'all' OR
                   learning_personal_project_is_learning($2,p.id) = ($11::text = 'learning'))
              AND (($12::text IS NULL AND
                    COALESCE(learning_project_archive_bucket($2,p.id),'active') <> 'learning_archive')
                   OR ($12::text IS NOT NULL AND
                    COALESCE(learning_project_archive_bucket($2,p.id),'active') = $12))
            ${await withoutCopies(client)}
            ${tail(5)}`,
          [
            tenantId,
            actor.principalId,
            actor.userId,
            status,
            ...pageValues,
            kind,
            filter.collection ?? null,
          ],
        );
        return this.markPersonalLearningProjects(
          client,
          actor.principalId,
          result.rows as ProjectRow[],
        );
      });
      return finishPersonalPage(own);
    }
    return withTenantContext(this.pool, tenantId, async (client) => {
      const pageValues = await pageValuesFor(client, tenantId);
      const result = await client.query(
        `SELECT DISTINCT ${sortColumn} AS page_order,
                p.id,p.project_scope,p.classroom_id,p.module_key,p.title,p.status,p.created_at,
                d.updated_at,d.preview_json,d.preview_digest,s.source_revision AS snapshot_revision
           FROM projects p
           JOIN project_drafts d ON d.tenant_id=p.tenant_id AND d.project_id=p.id
           LEFT JOIN project_snapshots s ON s.tenant_id=p.tenant_id AND s.project_id=p.id
           LEFT JOIN classroom_memberships m
             ON m.tenant_id=p.tenant_id AND m.classroom_id=p.classroom_id
            AND m.user_id=$3
          WHERE p.tenant_id=$1 AND p.status=$4
            AND ((p.project_scope='personal'
                  AND ((p.owner_principal_id IS NOT NULL AND p.owner_principal_id=$2)
                       OR p.created_by=$3))
                 OR (p.project_scope='classroom' AND m.user_id IS NOT NULL
                     AND (m.member_role IN ('owner', 'co_teacher')
                          OR NOT learning_seat_owned_classroom_assignment_work_project(p.id)
                          OR learning_legacy_classroom_work_access($2, p.id))))
          ${await withoutCopies(client)}
          ${tail(5)}`,
        [tenantId, actor.principalId, actor.userId, status, ...pageValues],
      );
      return (result.rows as ProjectRow[]).map((row) => toProject(row));
    });
  }

  async load(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    options?: ProjectLoadOptions,
  ): Promise<{ project: Project; draft: ProjectDraft; versions: ProjectVersion[] } | null> {
    return this.withDraftRead(
      tenantId,
      projectId,
      structuredClone(actor),
      !!options?.ownPreview,
      async (client, access, predicate, values) => {
        // Only the editor needs this distribution flag. Keep the owner check in
        // the canonical reader and share the authorized draft's statement snapshot.
        const privateCopyProjection = options?.includePrivateClassroomCopy
          ? `, CASE WHEN p.project_scope='personal' THEN EXISTS (
              SELECT 1 FROM public.project_private_classroom_copies($3, ARRAY[p.id])
            ) ELSE false END AS private_classroom_copy`
          : '';
        const found = await client.query(
          `SELECT p.id,p.project_scope,p.classroom_id,p.module_key,p.title,p.status,p.created_at,
                p.copied_from_project_id,p.copied_from_author,p.copied_from_title,p.copied_at,
                d.document_json,d.revision,d.updated_at,d.preview_json,d.preview_digest
                ${privateCopyProjection}
           FROM projects p
           JOIN project_drafts d ON d.tenant_id=p.tenant_id AND d.project_id=p.id
          WHERE p.tenant_id=$1 AND p.id=$2 AND ${predicate}`,
          values,
        );
        const row = found.rows[0];
        if (!row) return null;
        const versions =
          options?.includeVersions === false
            ? { rows: [] }
            : await client.query(
                `SELECT id, project_id, version_no, label, created_at
           FROM project_versions
          WHERE tenant_id=$1 AND project_id=$2
          ORDER BY version_no DESC`,
                [access.tenantId, projectId],
              );
        return {
          project: toProject(row as ProjectRow),
          draft: {
            projectId,
            document: row.document_json,
            revision: row.revision,
            updatedAt: String(row.updated_at),
            preview: toPreview(row as PreviewRow),
          },
          versions: versions.rows.map(
            (version: {
              id: string;
              project_id: string;
              version_no: number;
              label: string | null;
              created_at: string;
            }) => ({
              id: version.id,
              projectId: version.project_id,
              versionNo: version.version_no,
              label: version.label ?? null,
              createdAt: String(version.created_at),
            }),
          ),
        };
      },
    );
  }

  async rename(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    title: string,
  ): Promise<Project | null> {
    const access = await this.projectContext(tenantId, projectId, actor);
    if (access === null) return null;
    return this.withEditorWriteContext(access.tenantId, projectId, async (client) => {
      await this.transactionGuard?.(client, {
        tenantId: access.tenantId,
        actor: actor,
        projectId: projectId,
      });
      const updated = await client.query(
        `UPDATE projects p SET title=$5
          WHERE p.tenant_id=$1 AND p.id=$2 AND p.status <> 'trashed' AND ${EDIT_ACCESS_SQL}
          RETURNING id,project_scope,classroom_id,module_key,title,status,created_at`,
        [access.tenantId, projectId, actor.principalId, access.userId, title],
      );
      const row = updated.rows[0] as ProjectRow | undefined;
      if (!row) return null;
      const activity = await client.query(
        `UPDATE project_drafts
            SET updated_at=now()
          WHERE tenant_id=$1 AND project_id=$2
          RETURNING updated_at, preview_json, preview_digest`,
        [access.tenantId, projectId],
      );
      const activityRow = activity.rows[0] as (PreviewRow & { updated_at?: string }) | undefined;
      if (activityRow?.updated_at !== undefined) row.updated_at = String(activityRow.updated_at);
      row.preview_json = activityRow?.preview_json ?? null;
      row.preview_digest = activityRow?.preview_digest ?? null;
      await client.query(
        `INSERT INTO audit_events
           (tenant_id,actor_user_id,entity_type,entity_id,action,payload_json)
         VALUES ($1,$2,'project',$3,'project.renamed',$4)`,
        [
          access.tenantId,
          access.userId,
          projectId,
          JSON.stringify({ title, actorPrincipalId: actor.principalId }),
        ],
      );
      await recordClassroomActivity(client, actor.principalId, projectId, 'project.renamed');
      return toProject(row);
    });
  }

  async prepareDraftSave(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    replacementModuleKeys: readonly string[] = [],
  ): Promise<PreparedDraftSave | null> {
    // Capture identity before awaiting; the returned writer accepts no identity.
    const boundActor = structuredClone(actor);
    const resolved = await this.withDraftRead(
      tenantId,
      projectId,
      boundActor,
      false,
      async (client, access, predicate, values) => {
        // The registry supplies an optimization hint only. Use the actual
        // authorized module, never a module key from the editor request.
        const previous = replacementModuleKeys.length
          ? `, d.revision, CASE WHEN p.module_key = ANY($5::text[]) THEN d.document_json END AS previous_document`
          : '';
        const result = await client.query<{
          module_key: string;
          revision?: number;
          previous_document?: unknown;
        }>(
          `SELECT p.module_key${previous} FROM projects p
           JOIN project_drafts d ON d.tenant_id=p.tenant_id AND d.project_id=p.id
          WHERE p.tenant_id=$1 AND p.id=$2 AND ${predicate}`,
          previous ? [...values, replacementModuleKeys] : values,
        );
        const prepared = result.rows[0];
        return prepared ? { prepared, access } : null;
      },
    );
    if (!resolved) return null;
    const { prepared, access } = resolved;
    return {
      moduleKey: prepared.module_key,
      ...(prepared.revision !== undefined &&
      prepared.previous_document !== undefined &&
      replacementModuleKeys.includes(prepared.module_key)
        ? { previousDraft: { revision: prepared.revision, document: prepared.previous_document } }
        : {}),
      save: (draft) =>
        this.saveDraftInContext(
          {
            document: draft.document,
            preview: draft.preview,
            baseRevision: draft.baseRevision,
            mutationId: draft.mutationId,
            tenantId: access.tenantId,
            projectId,
            actor: boundActor,
          },
          access,
          true,
        ),
    };
  }

  async saveDraft(input: SaveDraftInput): Promise<ProjectDraft | null> {
    const access = await this.projectContext(input.tenantId, input.projectId, input.actor);
    if (access === null) return null;
    return this.saveDraftInContext(input, access);
  }

  private async saveDraftInContext(
    input: SaveDraftInput,
    access: ResolvedProjectContext,
    recheckContext = false,
  ): Promise<ProjectDraft | null> {
    // Serialization must not lengthen the Project row lock or occupy a pool slot.
    const documentJson = JSON.stringify(input.document);
    const previewJson = input.preview ? JSON.stringify(input.preview.descriptor) : null;
    // Prepared metadata is not authority: mutable classroom/legacy links must
    // still resolve to this context in the statement performing CAS or replay.
    const currentContextCte = recheckContext
      ? `current_access AS MATERIALIZED (
          SELECT 1 FROM project_context_for_principal($3,$2) current_context
           WHERE current_context.tenant_id=$1
             AND current_context.user_id IS NOT DISTINCT FROM $4::uuid
        ),`
      : '';
    const currentContextSql = recheckContext ? 'AND EXISTS (SELECT 1 FROM current_access)' : '';
    return this.withEditorWriteContext(access.tenantId, input.projectId, async (client) => {
      await this.transactionGuard?.(client, {
        tenantId: access.tenantId,
        actor: input.actor,
        projectId: input.projectId,
      });
      const updated = await client.query(
        `WITH ${currentContextCte} updated AS (
          UPDATE project_drafts d
            SET document_json=$5, revision=revision+1, updated_at=now(),
                updated_by=$4, updated_by_principal_id=$3,
                preview_json=$6::jsonb, preview_digest=$7,
                last_mutation_id=$9::uuid
           FROM projects p
          WHERE d.tenant_id=$1 AND d.project_id=$2
            AND p.tenant_id=d.tenant_id AND p.id=d.project_id
            AND p.status <> 'trashed'
            AND d.revision=$8
            AND ${EDIT_ACCESS_SQL}
            ${currentContextSql}
          RETURNING d.project_id,d.document_json,d.revision,d.updated_at,
                    d.preview_json,d.preview_digest,false AS was_replayed
        ), replayed AS (
          SELECT d.project_id,d.document_json,d.revision,d.updated_at,
                 d.preview_json,d.preview_digest,true AS was_replayed
            FROM project_drafts d
            JOIN projects p ON p.tenant_id=d.tenant_id AND p.id=d.project_id
           WHERE d.tenant_id=$1 AND d.project_id=$2
             AND p.status <> 'trashed' AND ${EDIT_ACCESS_SQL}
             ${currentContextSql}
             AND d.revision=$8+1 AND d.last_mutation_id=$9::uuid
             AND d.document_json=$5::jsonb
             AND NOT EXISTS (SELECT 1 FROM updated)
        )
        SELECT * FROM updated
        UNION ALL
        SELECT * FROM replayed
        LIMIT 1`,
        [
          access.tenantId,
          input.projectId,
          input.actor.principalId,
          access.userId,
          documentJson,
          previewJson,
          input.preview?.digest ?? null,
          input.baseRevision,
          input.mutationId,
        ],
      );
      const row = updated.rows[0];
      if (!row) return null;
      if (row.was_replayed !== true) {
        await recordClassroomActivity(
          client,
          input.actor.principalId,
          input.projectId,
          'project.saved',
        );
      }
      return {
        projectId: row.project_id,
        document: row.document_json,
        revision: row.revision,
        updatedAt: String(row.updated_at),
        preview: toPreview(row as PreviewRow),
      };
    });
  }

  async updateStatus(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    status: ProjectStatus,
  ): Promise<Project | null> {
    const access = await this.projectContext(tenantId, projectId, actor);
    if (access === null) return null;
    return withTenantContext(this.pool, access.tenantId, async (client) => {
      await this.transactionGuard?.(client, {
        tenantId: access.tenantId,
        actor: actor,
        projectId: projectId,
      });
      const updated = await client
        .query(
          `UPDATE projects p SET status=$5
          WHERE p.tenant_id=$1 AND p.id=$2 AND ${EDIT_ACCESS_SQL}
            AND (($5 = 'archived' AND p.status = 'active')
              OR ($5 = 'trashed' AND p.status IN ('active', 'archived'))
              OR ($5 = 'active' AND p.status IN ('archived', 'trashed')))
          RETURNING id,project_scope,classroom_id,module_key,title,status,created_at`,
          [access.tenantId, projectId, actor.principalId, access.userId, status],
        )
        .catch((error: unknown) => {
          if (
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            error.code === 'P5L01'
          ) {
            throw new LearningWorkProtectedError();
          }
          throw error;
        });
      const row = updated.rows[0] as ProjectRow | undefined;
      if (!row) return null;
      const activity = await client.query(
        `UPDATE project_drafts SET updated_at=now()
          WHERE tenant_id=$1 AND project_id=$2
          RETURNING updated_at, preview_json, preview_digest`,
        [access.tenantId, projectId],
      );
      const activityRow = activity.rows[0] as (PreviewRow & { updated_at?: string }) | undefined;
      if (activityRow?.updated_at !== undefined) {
        row.updated_at = String(activityRow.updated_at);
      }
      row.preview_json = activityRow?.preview_json ?? null;
      row.preview_digest = activityRow?.preview_digest ?? null;
      await client.query(
        `INSERT INTO audit_events
           (tenant_id,actor_user_id,entity_type,entity_id,action,payload_json)
         VALUES ($1,$2,'project',$3,'project.status_changed',$4)`,
        [
          access.tenantId,
          access.userId,
          projectId,
          JSON.stringify({ status, actorPrincipalId: actor.principalId }),
        ],
      );
      await recordClassroomActivity(client, actor.principalId, projectId, `project.${status}`);
      return toProject(row);
    });
  }

  async createCheckpoint(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    label: string | null,
  ): Promise<ProjectVersion | null> {
    const access = await this.projectContext(tenantId, projectId, actor);
    if (access === null) return null;
    return this.withEditorWriteContext(access.tenantId, projectId, async (client) => {
      await this.transactionGuard?.(client, {
        tenantId: access.tenantId,
        actor: actor,
        projectId: projectId,
      });
      const draft = await client.query(
        `SELECT d.document_json
           FROM project_drafts d
           JOIN projects p ON p.tenant_id=d.tenant_id AND p.id=d.project_id
          WHERE d.tenant_id=$1 AND d.project_id=$2 AND p.status <> 'trashed' AND ${EDIT_ACCESS_SQL}
          FOR UPDATE OF d`,
        [access.tenantId, projectId, actor.principalId, access.userId],
      );
      if (draft.rows.length === 0) return null;
      const inserted = await client.query(
        `INSERT INTO project_versions
           (tenant_id,project_id,version_no,document_json,label,
            created_by,created_by_principal_id)
         SELECT $1,$2,COALESCE(MAX(version_no),0)+1,$3::jsonb,$4,$5,$6
           FROM project_versions
          WHERE tenant_id=$1 AND project_id=$2
         RETURNING id,project_id,version_no,label,created_at`,
        [
          access.tenantId,
          projectId,
          JSON.stringify(draft.rows[0].document_json),
          label,
          access.userId,
          actor.principalId,
        ],
      );
      const row = inserted.rows[0];
      await client.query(
        `UPDATE project_drafts
            SET updated_at=now()
          WHERE tenant_id=$1 AND project_id=$2`,
        [access.tenantId, projectId],
      );
      await client.query(
        `INSERT INTO audit_events
           (tenant_id,actor_user_id,entity_type,entity_id,action,payload_json)
         VALUES ($1,$2,'project',$3,'project.checkpoint_created',$4)`,
        [
          access.tenantId,
          access.userId,
          projectId,
          JSON.stringify({
            versionNo: row.version_no,
            actorPrincipalId: actor.principalId,
          }),
        ],
      );
      await recordClassroomActivity(client, actor.principalId, projectId, 'project.checkpoint');
      return {
        id: row.id,
        projectId: row.project_id,
        versionNo: row.version_no,
        label: row.label ?? null,
        createdAt: String(row.created_at),
      };
    });
  }

  async listVersions(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
  ): Promise<readonly ProjectVersion[] | null> {
    const access = await this.projectContext(tenantId, projectId, actor);
    if (access === null) return null;
    return withTenantContext(this.pool, access.tenantId, async (client) => {
      await this.transactionGuard?.(client, {
        tenantId: access.tenantId,
        actor: actor,
        projectId: projectId,
      });
      const rows = await client.query(
        `SELECT v.id, v.project_id, v.version_no, v.label, v.created_at
           FROM project_versions v
           JOIN projects p ON p.tenant_id = v.tenant_id AND p.id = v.project_id
          WHERE v.tenant_id = $1 AND v.project_id = $2
            AND p.status <> 'trashed' AND ${ACCESS_SQL}
          ORDER BY v.version_no DESC`,
        [access.tenantId, projectId, actor.principalId, access.userId],
      );
      return rows.rows.map((row) => ({
        id: row.id as string,
        projectId: row.project_id as string,
        versionNo: Number(row.version_no),
        label: (row.label as string | null) ?? null,
        createdAt: String(row.created_at),
      }));
    });
  }

  async restoreVersion(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    versionId: string,
  ): Promise<{ draft: ProjectDraft; versions: readonly ProjectVersion[] } | null> {
    const access = await this.projectContext(tenantId, projectId, actor);
    if (access === null) return null;
    return this.withEditorWriteContext(access.tenantId, projectId, async (client) => {
      await this.transactionGuard?.(client, {
        tenantId: access.tenantId,
        actor: actor,
        projectId: projectId,
      });
      // The version being returned to.
      const target = await client.query(
        `SELECT v.document_json, v.version_no
           FROM project_versions v
          WHERE v.tenant_id = $1 AND v.project_id = $2 AND v.id = $3`,
        [access.tenantId, projectId, versionId],
      );
      if (target.rows.length === 0) return null;

      // What is on screen now, locked so nothing lands between reading it and
      // replacing it.
      const current = await client.query(
        `SELECT d.document_json
           FROM project_drafts d
           JOIN projects p ON p.tenant_id = d.tenant_id AND p.id = d.project_id
          WHERE d.tenant_id = $1 AND d.project_id = $2
            AND p.status <> 'trashed' AND ${EDIT_ACCESS_SQL}
          FOR UPDATE OF d`,
        [access.tenantId, projectId, actor.principalId, access.userId],
      );
      if (current.rows.length === 0) return null;

      // Keep it first. Going back has to be something you can come back from —
      // a history where one wrong press loses the afternoon is worse than none.
      await client.query(
        `INSERT INTO project_versions
           (tenant_id, project_id, version_no, document_json, label,
            created_by, created_by_principal_id)
         SELECT $1, $2, COALESCE(MAX(version_no), 0) + 1, $3::jsonb, $4, $5, $6
           FROM project_versions
          WHERE tenant_id = $1 AND project_id = $2`,
        [
          access.tenantId,
          projectId,
          JSON.stringify(current.rows[0].document_json),
          'Перед возвратом',
          access.userId,
          actor.principalId,
        ],
      );

      const restored = await client.query(
        `UPDATE project_drafts d
            SET document_json = $5, revision = revision + 1, updated_at = now(),
                updated_by = $4, updated_by_principal_id = $3,
                preview_json = NULL, preview_digest = NULL
           FROM projects p
          WHERE d.tenant_id = $1 AND d.project_id = $2
            AND p.tenant_id = d.tenant_id AND p.id = d.project_id
            AND p.status <> 'trashed'
            AND ${EDIT_ACCESS_SQL}
          RETURNING d.project_id, d.document_json, d.revision, d.updated_at,
                    d.preview_json, d.preview_digest`,
        [
          access.tenantId,
          projectId,
          actor.principalId,
          access.userId,
          JSON.stringify(target.rows[0].document_json),
        ],
      );
      const row = restored.rows[0];
      if (!row) return null;

      await client.query(
        `INSERT INTO audit_events
           (tenant_id,actor_user_id,entity_type,entity_id,action,payload_json)
         VALUES ($1,$2,'project',$3,'project.version_restored',$4)`,
        [
          access.tenantId,
          access.userId,
          projectId,
          JSON.stringify({
            versionNo: Number(target.rows[0].version_no),
            actorPrincipalId: actor.principalId,
          }),
        ],
      );
      await recordClassroomActivity(client, actor.principalId, projectId, 'project.saved');

      const versions = await client.query(
        `SELECT id, project_id, version_no, label, created_at
           FROM project_versions
          WHERE tenant_id = $1 AND project_id = $2
          ORDER BY version_no DESC`,
        [access.tenantId, projectId],
      );

      return {
        draft: {
          projectId: row.project_id,
          document: row.document_json,
          revision: row.revision,
          updatedAt: String(row.updated_at),
          preview: toPreview(row as PreviewRow),
        },
        versions: versions.rows.map((entry) => ({
          id: entry.id as string,
          projectId: entry.project_id as string,
          versionNo: Number(entry.version_no),
          label: (entry.label as string | null) ?? null,
          createdAt: String(entry.created_at),
        })),
      };
    });
  }

  async saveSnapshot(input: SaveSnapshotInput): Promise<ProjectSnapshot | null> {
    const access = await this.projectContext(input.tenantId, input.projectId, input.actor);
    if (access === null) return null;
    return this.withEditorWriteContext(access.tenantId, input.projectId, async (client) => {
      await this.transactionGuard?.(client, {
        tenantId: access.tenantId,
        actor: input.actor,
        projectId: input.projectId,
      });
      // The image is accepted only while the draft is still the exact revision
      // from which the editor rendered it. Otherwise an older canvas could be
      // stored under a newer immutable card URL.
      const saved = await client.query(
        `INSERT INTO project_snapshots
           (project_id, tenant_id, image, content_type, width, height,
            source_revision, captured_by, captured_by_principal_id)
         SELECT p.id, p.tenant_id, $5::bytea, $6::varchar, $7::integer, $8::integer,
                $9::integer, $4::uuid, $3::uuid
           FROM projects p
           JOIN project_drafts d ON d.tenant_id=p.tenant_id AND d.project_id=p.id
          WHERE p.tenant_id=$1 AND p.id=$2 AND p.status <> 'trashed'
            AND d.revision=$9 AND ${EDIT_ACCESS_SQL}
         ON CONFLICT (project_id) DO UPDATE
            SET image=EXCLUDED.image, content_type=EXCLUDED.content_type,
                width=EXCLUDED.width, height=EXCLUDED.height,
                source_revision=EXCLUDED.source_revision, captured_at=now(),
                captured_by=EXCLUDED.captured_by,
                captured_by_principal_id=EXCLUDED.captured_by_principal_id
         RETURNING project_id, content_type, width, height, source_revision, captured_at`,
        [
          access.tenantId,
          input.projectId,
          input.actor.principalId,
          access.userId,
          Buffer.from(input.image.bytes),
          input.image.contentType,
          input.image.width,
          input.image.height,
          input.sourceRevision,
        ],
      );
      const row = saved.rows[0] as SnapshotRow | undefined;
      return row ? toSnapshot(row) : null;
    });
  }

  async loadSnapshot(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
  ): Promise<ProjectSnapshotBytes | null> {
    const access = await this.projectContext(tenantId, projectId, actor);
    if (access === null) return null;
    return withTenantContext(this.pool, access.tenantId, async (client) => {
      await this.transactionGuard?.(client, {
        tenantId: access.tenantId,
        actor: actor,
        projectId: projectId,
      });
      const found = await client.query(
        `SELECT s.project_id, s.image, s.content_type, s.width, s.height,
                s.source_revision, s.captured_at
           FROM project_snapshots s
           JOIN projects p ON p.tenant_id=s.tenant_id AND p.id=s.project_id
          WHERE s.tenant_id=$1 AND s.project_id=$2 AND ${ACCESS_SQL}`,
        [access.tenantId, projectId, actor.principalId, access.userId],
      );
      const row = found.rows[0] as (SnapshotRow & { image: Buffer }) | undefined;
      return row ? { ...toSnapshot(row), bytes: new Uint8Array(row.image) } : null;
    });
  }
}
