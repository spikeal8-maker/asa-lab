import { createHash } from 'node:crypto';
import { previewDigest } from '@asa-lab/module-sdk';
import {
  isProjectScope,
  isProjectStatus,
  isValidCheckpointLabel,
  isValidProjectTitle,
  LearningWorkProtectedError,
  LearningWorkReadOnlyError,
  type Project,
  type ProjectDraft,
  type ProjectPreview,
  type ProjectScope,
  type ProjectStatus,
  type ProjectVersion,
} from '../domain/project.js';
import {
  decodeSnapshotDataUrl,
  validateSnapshotImage,
  type ProjectSnapshot,
  type ProjectSnapshotBytes,
} from '../domain/snapshot.js';
import type {
  ModuleCatalogPort,
  ProjectActor,
  ProjectListFilter,
  ProjectModule,
  ProjectRepositoryPort,
  ProjectDraftPersistenceGuardPort,
} from './ports.js';

export type ProjectErrorCode =
  | 'validation_error'
  | 'dependency_unavailable'
  | 'idempotency_conflict'
  | 'project_revision_conflict'
  | 'learning_work_protected'
  | 'learning_work_read_only'
  | 'classroom_not_found'
  | 'project_not_found';

export type UseCaseResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: ProjectErrorCode;
      readonly message: string;
      readonly reasonCode?: string;
    };

function fail<T>(code: ProjectErrorCode, message: string, reasonCode?: string): UseCaseResult<T> {
  return { ok: false, code, message, ...(reasonCode ? { reasonCode } : {}) };
}

/**
 * Previews are built where the document is written, never where a list is read:
 * the list is the busiest screen in the product and must not parse a document
 * per card. A module that throws while describing its own preview must not cost
 * a learner their save, so the failure degrades to a card without a picture.
 */
function previewOf(module: ProjectModule, document: unknown): ProjectPreview | null {
  try {
    const descriptor = module.describePreview(document);
    return descriptor === null ? null : { digest: previewDigest(descriptor), descriptor };
  } catch {
    return null;
  }
}

export function projectRequestFingerprint(input: {
  scope: ProjectScope;
  classroomId: string | null;
  moduleKey: string;
  title: string;
  automaticTitle?: boolean;
  templateId?: string;
}): string {
  const payload = input.automaticTitle
    ? {
        scope: input.scope,
        classroomId: input.classroomId,
        moduleKey: input.moduleKey,
        automaticTitle: true,
      }
    : {
        scope: input.scope,
        classroomId: input.classroomId,
        moduleKey: input.moduleKey,
        title: input.title,
      };
  // Preserve retry fingerprints for existing requests without a template.
  return createHash('sha256')
    .update(JSON.stringify({ ...payload, templateId: input.templateId }))
    .digest('hex');
}

export class CreateProjectUseCase {
  constructor(
    private readonly repository: ProjectRepositoryPort,
    private readonly modules: ModuleCatalogPort,
  ) {}

  /** Preserve module-derived document and preview creation inside an outer transaction. */
  withRepository(repository: ProjectRepositoryPort): CreateProjectUseCase {
    return new CreateProjectUseCase(repository, this.modules);
  }

  async execute(input: {
    tenantId: string;
    scope: unknown;
    classroomId: unknown;
    actor: ProjectActor;
    moduleKey: unknown;
    creationOptions?: unknown;
    title: unknown;
    automaticTitle?: unknown;
    idempotencyKey: string;
  }): Promise<UseCaseResult<{ project: Project; created: boolean }>> {
    if (!isProjectScope(input.scope)) {
      return fail('validation_error', 'scope must be personal or classroom');
    }

    let classroomId: string | null = null;
    if (input.scope === 'classroom') {
      if (typeof input.classroomId !== 'string' || input.classroomId.length === 0) {
        return fail('validation_error', 'classroomId is required for a classroom project');
      }
      classroomId = input.classroomId;
    } else if (input.classroomId !== null && input.classroomId !== undefined) {
      return fail('validation_error', 'personal projects must not contain classroomId');
    }

    if (typeof input.moduleKey !== 'string' || input.moduleKey.length === 0) {
      return fail('validation_error', 'module is required');
    }
    const module = this.modules.getCreatable(input.moduleKey, input.creationOptions);
    if (!module) {
      return fail('validation_error', `module "${input.moduleKey}" is not available for creation`);
    }
    if (
      (input.automaticTitle !== true || input.title !== undefined) &&
      !isValidProjectTitle(input.title)
    ) {
      return fail('validation_error', 'title must be 1..255 characters');
    }
    if (input.automaticTitle !== undefined && typeof input.automaticTitle !== 'boolean') {
      return fail('validation_error', 'automaticTitle must be a boolean');
    }

    const title =
      input.automaticTitle === true
        ? module.defaultProjectTitlePrefix
        : (input.title as string).trim();
    const automaticTitle = input.automaticTitle === true;
    const initialDocument = module.createEmptyProject();
    const result = await this.repository.createWithDraft({
      tenantId: input.tenantId,
      scope: input.scope,
      classroomId,
      actor: input.actor,
      moduleKey: module.moduleKey,
      title,
      ...(automaticTitle ? { automaticTitlePrefix: module.defaultProjectTitlePrefix } : {}),
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: projectRequestFingerprint({
        scope: input.scope,
        classroomId,
        moduleKey: module.moduleKey,
        title,
        automaticTitle,
        ...(module.templateId ? { templateId: module.templateId } : {}),
      }),
      initialDocument,
      initialPreview: previewOf(module, initialDocument),
    });

    if (result.kind === 'conflict') {
      return fail(
        'idempotency_conflict',
        'the same Idempotency-Key was already used with a different payload',
      );
    }
    if (result.kind === 'classroom_not_found') {
      return fail('classroom_not_found', 'classroom does not exist in this tenant');
    }
    return { ok: true, value: { project: result.project, created: result.kind === 'created' } };
  }
}

export class SuggestProjectTitleUseCase {
  constructor(
    private readonly repository: ProjectRepositoryPort,
    private readonly modules: ModuleCatalogPort,
  ) {}

  async execute(input: {
    tenantId: string;
    scope: unknown;
    classroomId: unknown;
    actor: ProjectActor;
    moduleKey: unknown;
    creationOptions?: unknown;
  }): Promise<UseCaseResult<{ title: string; sequence: number }>> {
    if (!isProjectScope(input.scope)) {
      return fail('validation_error', 'scope must be personal or classroom');
    }
    let classroomId: string | null = null;
    if (input.scope === 'classroom') {
      if (typeof input.classroomId !== 'string' || input.classroomId.length === 0) {
        return fail('validation_error', 'classroomId is required for a classroom project');
      }
      classroomId = input.classroomId;
    } else if (input.classroomId !== null && input.classroomId !== undefined) {
      return fail('validation_error', 'personal projects must not contain classroomId');
    }
    if (typeof input.moduleKey !== 'string' || input.moduleKey.length === 0) {
      return fail('validation_error', 'module is required');
    }
    const module = this.modules.getCreatable(input.moduleKey, input.creationOptions);
    if (!module) {
      return fail('validation_error', `module "${input.moduleKey}" is not available for creation`);
    }
    const sequence = await this.repository.nextTitleSequence({
      tenantId: input.tenantId,
      scope: input.scope,
      classroomId,
      actor: input.actor,
      moduleKey: module.moduleKey,
    });
    if (sequence === null) {
      return fail('classroom_not_found', 'classroom does not exist in this tenant');
    }
    return {
      ok: true,
      value: { title: `${module.defaultProjectTitlePrefix} ${sequence}`, sequence },
    };
  }
}

export class ListProjectsUseCase {
  constructor(private readonly repository: ProjectRepositoryPort) {}

  async execute(
    tenantId: string,
    actor: ProjectActor,
    rawFilter: {
      scope?: unknown;
      kind?: unknown;
      collection?: unknown;
      classroomId?: unknown;
      status?: unknown;
      moduleKey?: unknown;
      limit?: unknown;
      search?: unknown;
      sort?: unknown;
      cursor?: unknown;
      excludeGames?: unknown;
    },
  ): Promise<UseCaseResult<Project[]>> {
    let scope: ProjectScope | undefined;
    let classroomId: string | undefined;
    let status: ProjectStatus | undefined;
    if (rawFilter.scope !== undefined) {
      if (!isProjectScope(rawFilter.scope)) {
        return fail('validation_error', 'scope must be personal or classroom');
      }
      scope = rawFilter.scope;
    }
    if (
      rawFilter.kind !== undefined &&
      !['all', 'personal', 'learning'].includes(String(rawFilter.kind))
    ) {
      return fail('validation_error', 'kind must be all, personal or learning');
    }
    if (rawFilter.kind !== undefined && scope !== 'personal') {
      return fail('validation_error', 'kind is only available for personal projects');
    }
    if (
      rawFilter.collection !== undefined &&
      (scope !== 'personal' ||
        rawFilter.kind !== 'learning' ||
        !['active', 'completed', 'learning_archive'].includes(String(rawFilter.collection)))
    ) {
      return fail('validation_error', 'collection requires a learning personal list');
    }
    if (rawFilter.classroomId !== undefined) {
      if (typeof rawFilter.classroomId !== 'string' || rawFilter.classroomId.length === 0) {
        return fail('validation_error', 'classroomId must be a non-empty string');
      }
      classroomId = rawFilter.classroomId;
    }
    if ('status' in rawFilter && rawFilter.status !== undefined) {
      if (!isProjectStatus(rawFilter.status)) {
        return fail('validation_error', 'status must be active, archived or trashed');
      }
      status = rawFilter.status;
    }
    if (
      rawFilter.moduleKey !== undefined &&
      (typeof rawFilter.moduleKey !== 'string' ||
        !/^[a-z][a-z0-9-]{0,63}$/.test(rawFilter.moduleKey))
    ) {
      return fail('validation_error', 'invalid module filter');
    }
    const limit = rawFilter.limit === undefined ? undefined : Number(rawFilter.limit);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
      return fail('validation_error', 'limit must be 1..100');
    }
    const filter: ProjectListFilter = {
      ...(rawFilter.kind === undefined
        ? {}
        : { kind: rawFilter.kind as 'all' | 'personal' | 'learning' }),
      ...(rawFilter.collection === undefined
        ? {}
        : {
            collection: rawFilter.collection as 'active' | 'completed' | 'learning_archive',
          }),
      ...(rawFilter.moduleKey === undefined ? {} : { moduleKey: rawFilter.moduleKey as string }),
      ...(limit === undefined ? {} : { limit }),
      ...(scope === undefined ? {} : { scope }),
      ...(classroomId === undefined ? {} : { classroomId }),
      ...(status === undefined ? {} : { status }),
    };
    if (
      rawFilter.sort !== undefined &&
      !['recent', 'oldest', 'title'].includes(String(rawFilter.sort))
    ) {
      return fail('validation_error', 'invalid project sort');
    }
    if (
      rawFilter.search !== undefined &&
      (typeof rawFilter.search !== 'string' || rawFilter.search.length > 255)
    ) {
      return fail('validation_error', 'invalid project search');
    }
    const sort = (rawFilter.sort ?? 'recent') as 'recent' | 'oldest' | 'title';
    let after: ProjectListFilter['after'];
    if (rawFilter.cursor !== undefined) {
      try {
        if (
          typeof rawFilter.cursor !== 'string' ||
          rawFilter.cursor.length > 2048 ||
          limit === undefined
        )
          throw new Error('cursor');
        const value = JSON.parse(
          Buffer.from(rawFilter.cursor, 'base64url').toString('utf8'),
        ) as unknown;
        if (
          !Array.isArray(value) ||
          value.length !== 4 ||
          value[0] !== sort ||
          typeof value[1] !== 'string' ||
          !/^\d{4}-\d\d-\d\dT/.test(value[1]) ||
          !Number.isFinite(Date.parse(value[1])) ||
          typeof value[2] !== 'string' ||
          !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value[2]) ||
          typeof value[3] !== 'string' ||
          value[3].length > 255
        )
          throw new Error('cursor');
        after = { updatedAt: new Date(value[1]).toISOString(), id: value[2], title: value[3] };
      } catch {
        return fail('validation_error', 'invalid project cursor');
      }
    }
    if (filter.scope === 'personal' && filter.classroomId) {
      return fail('validation_error', 'personal project list must not contain classroomId');
    }
    if (filter.scope === 'classroom' && !filter.classroomId) {
      return fail('validation_error', 'classroomId is required for classroom projects');
    }
    return {
      ok: true,
      value: await this.repository.listForActor(tenantId, actor, {
        ...filter,
        ...(rawFilter.sort === undefined ? {} : { sort }),
        ...(rawFilter.search ? { search: (rawFilter.search as string).trim() } : {}),
        ...(rawFilter.excludeGames === 'true' ? { excludeGames: true } : {}),
        ...(after ? { after } : {}),
      }),
    };
  }
}

export class ChangeProjectStatusUseCase {
  constructor(private readonly repository: ProjectRepositoryPort) {}

  async execute(input: {
    tenantId: string;
    projectId: string;
    actor: ProjectActor;
    status: unknown;
  }): Promise<UseCaseResult<Project>> {
    if (!isProjectStatus(input.status)) {
      return fail('validation_error', 'status must be active, archived or trashed');
    }
    const current = await this.repository.load(input.tenantId, input.projectId, input.actor);
    if (!current) return fail('project_not_found', 'project not found');
    const transitions: Record<ProjectStatus, readonly ProjectStatus[]> = {
      active: ['archived', 'trashed'],
      archived: ['active', 'trashed'],
      trashed: ['active'],
    };
    if (!transitions[current.project.status].includes(input.status)) {
      return fail(
        'validation_error',
        `project cannot change from ${current.project.status} to ${input.status}`,
      );
    }
    let project: Project | null;
    try {
      project = await this.repository.updateStatus(
        input.tenantId,
        input.projectId,
        input.actor,
        input.status,
      );
    } catch (error) {
      if (error instanceof LearningWorkProtectedError) {
        return fail('learning_work_protected', error.message);
      }
      throw error;
    }
    return project === null
      ? fail('project_not_found', 'project not found')
      : { ok: true, value: project };
  }
}

export class DuplicateProjectUseCase {
  constructor(private readonly repository: ProjectRepositoryPort) {}

  async execute(input: {
    tenantId: string;
    projectId: string;
    actor: ProjectActor;
    title: unknown;
    idempotencyKey: string;
  }): Promise<UseCaseResult<{ project: Project; created: boolean }>> {
    if (!isValidProjectTitle(input.title)) {
      return fail('validation_error', 'title must be 1..255 characters');
    }
    const title = input.title.trim();
    const requestFingerprint = createHash('sha256')
      .update(JSON.stringify({ sourceProjectId: input.projectId, title }))
      .digest('hex');
    const result = await this.repository.duplicateWithDraft({
      tenantId: input.tenantId,
      projectId: input.projectId,
      actor: input.actor,
      title,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint,
    });
    if (result.kind === 'project_not_found') {
      return fail('project_not_found', 'project not found');
    }
    if (result.kind === 'learning_work_protected') {
      return fail('learning_work_protected', new LearningWorkProtectedError().message);
    }
    if (result.kind === 'conflict') {
      return fail(
        'idempotency_conflict',
        'the same Idempotency-Key was already used with a different payload',
      );
    }
    if (result.kind === 'classroom_not_found') {
      return fail('classroom_not_found', 'classroom does not exist in this tenant');
    }
    return { ok: true, value: { project: result.project, created: result.kind === 'created' } };
  }
}

export class OpenProjectUseCase {
  constructor(private readonly repository: ProjectRepositoryPort) {}

  async execute(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    purpose?: 'own-preview' | 'editor',
  ): Promise<UseCaseResult<{ project: Project; draft: ProjectDraft; versions: ProjectVersion[] }>> {
    const loaded =
      purpose === 'own-preview'
        ? await this.repository.load(tenantId, projectId, actor, {
            includeVersions: false,
            ownPreview: true,
          })
        : await this.repository.load(
            tenantId,
            projectId,
            actor,
            purpose === 'editor' ? { includePrivateClassroomCopy: true } : undefined,
          );
    return loaded === null
      ? fail('project_not_found', 'project not found')
      : { ok: true, value: loaded };
  }
}

export class RenameProjectUseCase {
  constructor(private readonly repository: ProjectRepositoryPort) {}

  async execute(input: {
    tenantId: string;
    projectId: string;
    actor: ProjectActor;
    title: unknown;
  }): Promise<UseCaseResult<Project>> {
    if (!isValidProjectTitle(input.title)) {
      return fail('validation_error', 'title must be 1..255 characters');
    }
    let project: Project | null;
    try {
      project = await this.repository.rename(
        input.tenantId,
        input.projectId,
        input.actor,
        input.title.trim(),
      );
    } catch (error) {
      if (error instanceof LearningWorkReadOnlyError) {
        return fail('learning_work_read_only', error.message);
      }
      throw error;
    }
    return project === null
      ? fail('project_not_found', 'project not found')
      : { ok: true, value: project };
  }
}

export class SaveDraftUseCase {
  constructor(
    private readonly repository: ProjectRepositoryPort,
    private readonly modules: ModuleCatalogPort,
    private readonly persistenceGuard?: ProjectDraftPersistenceGuardPort,
  ) {}

  async execute(input: {
    tenantId: string;
    projectId: string;
    actor: ProjectActor;
    document: unknown;
    baseRevision: number;
    mutationId: string;
    /** Set by a module-specific transport, never by the request JSON. */
    expectedModuleKey?: string;
  }): Promise<UseCaseResult<ProjectDraft>> {
    const result = await this.executeWithModule(input);
    return result.ok ? { ok: true, value: result.value.draft } : result;
  }

  /** Reuse the writer's authorized module identity when forming the editor reply. */
  async executeWithModule(
    input: Parameters<SaveDraftUseCase['execute']>[0],
  ): Promise<UseCaseResult<{ readonly draft: ProjectDraft; readonly moduleKey: string }>> {
    // Bind every authorized read and the eventual CAS to one command identity,
    // including when the caller mutates its actor while preparation awaits.
    input = { ...input, actor: { ...input.actor } };
    if (!Number.isSafeInteger(input.baseRevision) || input.baseRevision < 0) {
      return fail(
        'validation_error',
        'baseRevision must be a non-negative integer',
        'draft_base_revision_invalid',
      );
    }
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        input.mutationId,
      )
    ) {
      return fail('validation_error', 'mutationId must be a UUID v4', 'draft_mutation_id_invalid');
    }
    if (this.persistenceGuard) {
      try {
        input = { ...input, actor: { ...input.actor }, document: structuredClone(input.document) };
      } catch {
        return fail(
          'validation_error',
          'Project document must be serializable.',
          'draft_document_unserializable',
        );
      }
    }
    const prepared = this.repository.prepareDraftSave
      ? await this.repository.prepareDraftSave(
          input.tenantId,
          input.projectId,
          input.actor,
          this.modules.replacementModuleKeys,
        )
      : undefined;
    const loaded =
      prepared === undefined
        ? await this.repository.load(input.tenantId, input.projectId, input.actor, {
            includeVersions: false,
          })
        : undefined;
    if (prepared === null || (prepared === undefined && !loaded)) {
      return fail('project_not_found', 'project not found');
    }
    const moduleKey = prepared?.moduleKey ?? loaded!.project.moduleKey;
    if (input.expectedModuleKey !== undefined && input.expectedModuleKey !== moduleKey) {
      return fail('validation_error', 'Draft media type does not match the project module.');
    }
    const module = this.modules.get(moduleKey);
    if (!module) {
      return fail(
        'validation_error',
        `module "${moduleKey}" is not registered`,
        'draft_module_unavailable',
      );
    }
    const parsed = module.validateDocument(input.document);
    if (!parsed.ok) {
      return fail('validation_error', parsed.message, parsed.reasonCode);
    }
    let validatedDocument = parsed.document;
    if (module.validateReplacement !== undefined) {
      if (typeof module.validateReplacement !== 'function')
        return fail('validation_error', 'Project document replacement validation is invalid.');
      try {
        validatedDocument = structuredClone(parsed.document);
      } catch {
        return fail('validation_error', 'Project document must be serializable.');
      }
      const currentDraft =
        prepared?.previousDraft ??
        loaded?.draft ??
        (
          await this.repository.load(input.tenantId, input.projectId, input.actor, {
            includeVersions: false,
          })
        )?.draft;
      if (!currentDraft) return fail('project_not_found', 'project not found');
      // An expected future revision could otherwise become true after a racing
      // format upgrade. Stale requests retain the existing CAS/replay path.
      if (input.baseRevision > currentDraft.revision)
        return fail(
          'project_revision_conflict',
          'Версия проекта изменилась. Текущая работа не была перезаписана.',
        );
      if (input.baseRevision === currentDraft.revision) {
        try {
          const verdict: unknown = module.validateReplacement(
            structuredClone(currentDraft.document),
            structuredClone(validatedDocument),
          );
          if (verdict === null || typeof verdict !== 'object' || Array.isArray(verdict))
            return fail('validation_error', 'Project document replacement validation is invalid.');
          const record = verdict as Record<string, unknown>;
          if (record['ok'] !== true || Object.keys(record).length !== 1) {
            return fail(
              'validation_error',
              typeof record['message'] === 'string'
                ? record['message']
                : 'Project document replacement is not supported.',
              typeof record['reasonCode'] === 'string' ? record['reasonCode'] : undefined,
            );
          }
        } catch {
          return fail(
            'validation_error',
            'Project document replacement validation is unavailable.',
          );
        }
      }
    }
    // Detach the validated document from caller and guard mutations across await.
    let document = validatedDocument;
    if (this.persistenceGuard) {
      try {
        document = structuredClone(validatedDocument);
        const result = await this.persistenceGuard.validate({
          tenantId: input.tenantId,
          projectId: input.projectId,
          actor: { ...input.actor },
          moduleKey,
          document: structuredClone(document),
        });
        if (result.ok !== true) {
          if (
            result.ok === false &&
            (result.code === 'validation_error' || result.code === 'dependency_unavailable')
          )
            return fail(result.code, result.message);
          return fail('dependency_unavailable', 'Project storage validation is unavailable.');
        }
      } catch {
        return fail('dependency_unavailable', 'Project storage validation is unavailable.');
      }
    }
    let draft: ProjectDraft | null;
    try {
      const saveInput = {
        tenantId: input.tenantId,
        projectId: input.projectId,
        actor: input.actor,
        document,
        preview: previewOf(module, document),
        baseRevision: input.baseRevision,
        mutationId: input.mutationId,
      };
      draft = prepared
        ? await prepared.save(saveInput)
        : await this.repository.saveDraft(saveInput);
    } catch (error) {
      if (error instanceof LearningWorkReadOnlyError) {
        return fail('learning_work_read_only', error.message);
      }
      throw error;
    }
    if (draft !== null) return { ok: true, value: { draft, moduleKey } };
    const current = await this.repository.load(input.tenantId, input.projectId, input.actor, {
      includeVersions: false,
    });
    return current === null
      ? fail('project_not_found', 'project not found')
      : fail(
          'project_revision_conflict',
          'Версия проекта на сервере изменилась после открытия. Текущая работа не была перезаписана.',
        );
  }
}

/**
 * The picture the editor captured of its own canvas.
 *
 * Validation happens here rather than at the edge because these bytes outlive
 * the request: they are stored and later served to classmates and teachers.
 * What a caller claims about them — a content type, a file name, a size — is
 * ignored; only what the container itself says is believed.
 */
export class SaveProjectSnapshotUseCase {
  constructor(private readonly repository: ProjectRepositoryPort) {}

  async execute(input: {
    tenantId: string;
    projectId: string;
    actor: ProjectActor;
    imageDataUrl: unknown;
    sourceRevision: unknown;
  }): Promise<UseCaseResult<ProjectSnapshot>> {
    if (!Number.isSafeInteger(input.sourceRevision) || Number(input.sourceRevision) < 1) {
      return fail('validation_error', 'sourceRevision must be a positive integer');
    }
    const decoded = decodeSnapshotDataUrl(input.imageDataUrl);
    if (!decoded.ok) return fail('validation_error', decoded.message);
    const validation = validateSnapshotImage(decoded.bytes);
    if (!validation.ok) return fail('validation_error', validation.message);
    let saved: ProjectSnapshot | null;
    try {
      saved = await this.repository.saveSnapshot({
        tenantId: input.tenantId,
        projectId: input.projectId,
        actor: input.actor,
        image: validation.image,
        sourceRevision: Number(input.sourceRevision),
      });
    } catch (error) {
      if (error instanceof LearningWorkReadOnlyError) {
        return fail('learning_work_read_only', error.message);
      }
      throw error;
    }
    if (saved !== null) return { ok: true, value: saved };
    const current = await this.repository.load(input.tenantId, input.projectId, input.actor);
    return current === null
      ? fail('project_not_found', 'project not found')
      : fail(
          'project_revision_conflict',
          'Превью относится к другой редакции проекта и не было сохранено.',
        );
  }
}

export class ReadProjectSnapshotUseCase {
  constructor(private readonly repository: ProjectRepositoryPort) {}

  async execute(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
  ): Promise<UseCaseResult<ProjectSnapshotBytes>> {
    const found = await this.repository.loadSnapshot(tenantId, projectId, actor);
    return found === null
      ? fail('project_not_found', 'project has no snapshot')
      : { ok: true, value: found };
  }
}

/**
 * Going back to an earlier version.
 *
 * Children build by trying things, and the try that goes wrong is the one that
 * teaches — as long as there is a way back. This is that way: pick a saved
 * version, and the project returns to it. What was on screen a moment ago is
 * kept as its own version first, so the way back also has a way back.
 */
export class RestoreVersionUseCase {
  constructor(private readonly repository: ProjectRepositoryPort) {}

  async execute(input: {
    tenantId: string;
    projectId: string;
    actor: ProjectActor;
    versionId: unknown;
  }): Promise<UseCaseResult<{ draft: ProjectDraft; versions: readonly ProjectVersion[] }>> {
    if (typeof input.versionId !== 'string' || input.versionId.length === 0) {
      return fail('validation_error', 'versionId is required');
    }
    let restored: { draft: ProjectDraft; versions: readonly ProjectVersion[] } | null;
    try {
      restored = await this.repository.restoreVersion(
        input.tenantId,
        input.projectId,
        input.actor,
        input.versionId,
      );
    } catch (error) {
      if (error instanceof LearningWorkReadOnlyError) {
        return fail('learning_work_read_only', error.message);
      }
      throw error;
    }
    return restored === null
      ? fail('project_not_found', 'project or version not found')
      : { ok: true, value: restored };
  }
}

export class ListVersionsUseCase {
  constructor(private readonly repository: ProjectRepositoryPort) {}

  async execute(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
  ): Promise<UseCaseResult<readonly ProjectVersion[]>> {
    const versions = await this.repository.listVersions(tenantId, projectId, actor);
    return versions === null
      ? fail('project_not_found', 'project not found')
      : { ok: true, value: versions };
  }
}

export class CreateCheckpointUseCase {
  constructor(private readonly repository: ProjectRepositoryPort) {}

  async execute(input: {
    tenantId: string;
    projectId: string;
    actor: ProjectActor;
    label: unknown;
  }): Promise<UseCaseResult<ProjectVersion>> {
    if (!isValidCheckpointLabel(input.label)) {
      return fail('validation_error', 'label must be at most 255 characters');
    }
    const label =
      typeof input.label === 'string' && input.label.trim().length > 0 ? input.label.trim() : null;
    let version: ProjectVersion | null;
    try {
      version = await this.repository.createCheckpoint(
        input.tenantId,
        input.projectId,
        input.actor,
        label,
      );
    } catch (error) {
      if (error instanceof LearningWorkReadOnlyError) {
        return fail('learning_work_read_only', error.message);
      }
      throw error;
    }
    return version === null
      ? fail('project_not_found', 'project not found')
      : { ok: true, value: version };
  }
}
