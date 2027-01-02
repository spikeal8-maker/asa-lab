import type { ModulePreviewDescriptor } from '@asa-lab/module-sdk';
import type {
  Project,
  ProjectDraft,
  ProjectPreview,
  ProjectScope,
  ProjectStatus,
  ProjectVersion,
} from '../domain/project.js';
import type { ProjectSnapshot, ProjectSnapshotBytes, SnapshotImage } from '../domain/snapshot.js';

export interface ProjectActor {
  readonly principalId: string;
  readonly userId: string | null;
  /** Server-resolved StudentSeat context. Never accepted from a project request body. */
  readonly studentSession?: {
    readonly tenantId: string;
    readonly classroomId: string;
    readonly seatId: string;
    readonly tokenHash: string;
  };
}

export type ProjectAccessMode = 'read' | 'edit';
export interface ProjectAuthorization {
  readonly tenantId: string;
  readonly userId: string | null;
  readonly projectId: string;
  readonly moduleKey: string;
  readonly status: ProjectStatus;
}

/** Trusted exact-publication lineage, supplied only by the server source resolver. */
export interface PublicationCopyOrigin {
  readonly projectId: string;
  readonly publicationId: string;
  readonly revisionId: string;
  readonly versionId: string;
  readonly author: string;
  readonly title: string;
  readonly license: 'public-domain';
}

export interface CreateProjectInput {
  readonly publicationCopyOrigin?: PublicationCopyOrigin;
  readonly privateClassroomCopyOrigin?: {
    readonly classroomId: string;
    readonly seatId: string;
    readonly projectId: string;
    readonly source:
      | { readonly kind: 'free'; readonly revision: number }
      | {
          readonly kind: 'submission';
          readonly attemptId: string;
          readonly submissionId: string;
          readonly projectVersionId: string;
        };
  };
  readonly tenantId: string;
  readonly scope: ProjectScope;
  readonly classroomId: string | null;
  readonly actor: ProjectActor;
  readonly moduleKey: string;
  readonly title: string;
  /** Present only when the title must be allocated atomically at insertion. */
  readonly automaticTitlePrefix?: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly initialDocument: unknown;
  readonly initialPreview: ProjectPreview | null;
}

export type CreateProjectResult =
  | { readonly kind: 'created'; readonly project: Project }
  | { readonly kind: 'existing'; readonly project: Project }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'classroom_not_found' };

export interface DuplicateProjectInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly actor: ProjectActor;
  readonly title: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
}

export type DuplicateProjectResult =
  | CreateProjectResult
  | { readonly kind: 'project_not_found' }
  | { readonly kind: 'learning_work_protected' };

export interface ProjectListFilter {
  readonly scope?: ProjectScope;
  readonly kind?: 'all' | 'personal' | 'learning';
  readonly collection?: 'active' | 'completed' | 'learning_archive';
  readonly classroomId?: string;
  readonly status?: ProjectStatus;
  readonly moduleKey?: string;
  readonly limit?: number;
  readonly search?: string;
  readonly sort?: 'recent' | 'oldest' | 'title';
  readonly excludeGames?: boolean;
  readonly after?: { readonly id: string; readonly updatedAt: string; readonly title: string };
}

export interface SaveDraftInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly actor: ProjectActor;
  readonly document: unknown;
  readonly preview: ProjectPreview | null;
  /** The exact server revision the editor opened or last saved. */
  readonly baseRevision: number;
  /** Stable across retries of this exact document mutation. */
  readonly mutationId: string;
}

export interface SaveSnapshotInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly actor: ProjectActor;
  readonly image: SnapshotImage;
  /** The confirmed draft revision from which the editor rendered this image. */
  readonly sourceRevision: number;
}

/** A single command's metadata and identity-bound writer, never a cached grant.
 * Implementations must recheck current access inside the write transaction.
 */
export interface PreparedDraftSave {
  readonly moduleKey: string;
  /** From the same authorized read, only when the module needs a replacement check. */
  readonly previousDraft?: Pick<ProjectDraft, 'document' | 'revision'>;
  save(
    input: Pick<SaveDraftInput, 'document' | 'preview' | 'baseRevision' | 'mutationId'>,
  ): Promise<ProjectDraft | null>;
}

export type ProjectDocumentValidation =
  | { readonly ok: true; readonly document: unknown }
  | { readonly ok: false; readonly message: string; readonly reasonCode?: string };

/** Subject-neutral contract consumed by Project Core. */
export interface ProjectModule {
  readonly moduleKey: string;
  readonly defaultProjectTitlePrefix: string;
  validateDocument(value: unknown): ProjectDocumentValidation;
  validateReplacement?(
    previous: unknown,
    next: unknown,
  ):
    | { readonly ok: true }
    | { readonly ok: false; readonly message: string; readonly reasonCode?: string };
  /**
   * The card picture for an already-validated document. Null means the module
   * has nothing to draw yet, which is not an error — the card shows its title
   * and summary instead.
   */
  describePreview(document: unknown): ModulePreviewDescriptor | null;
}

export interface CreatableProjectModule extends ProjectModule {
  /** Canonical identity of an optional, provider-selected starting template. */
  readonly templateId?: string;
  createEmptyProject(): unknown;
}

export interface ModuleCatalogPort {
  /** Optional query hint. The actual module validator still determines the checks. */
  readonly replacementModuleKeys?: readonly string[];
  get(moduleKey: string): ProjectModule | null;
  getCreatable(moduleKey: string, options?: unknown): CreatableProjectModule | null;
}

export interface ProjectLoadOptions {
  /** Omit unused history for internal readers. Default is full history. */
  readonly includeVersions?: false;
  readonly ownPreview?: true;
  readonly includePrivateClassroomCopy?: true;
}

export interface ProjectRepositoryPort {
  createWithDraft(input: CreateProjectInput): Promise<CreateProjectResult>;
  /** Authorize and copy the source under one Project row lock and transaction. */
  duplicateWithDraft(input: DuplicateProjectInput): Promise<DuplicateProjectResult>;
  /**
   * Returns the next per-owner sequence number for a module. Every historical
   * row counts, including archived and trashed projects, so deleting a card
   * never reuses its number. Null means the classroom is not accessible.
   */
  nextTitleSequence(input: {
    readonly tenantId: string;
    readonly scope: ProjectScope;
    readonly classroomId: string | null;
    readonly actor: ProjectActor;
    readonly moduleKey: string;
  }): Promise<number | null>;
  listForActor(
    tenantId: string,
    actor: ProjectActor,
    filter: ProjectListFilter,
  ): Promise<Project[]>;
  authorize(
    tenantId: string,
    projectId: string,
    principalId: string,
    access: ProjectAccessMode,
  ): Promise<ProjectAuthorization | null>;
  load(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    options?: ProjectLoadOptions,
  ): Promise<{ project: Project; draft: ProjectDraft; versions: ProjectVersion[] } | null>;
  rename(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    title: string,
  ): Promise<Project | null>;
  updateStatus(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    status: ProjectStatus,
  ): Promise<Project | null>;
  saveDraft(input: SaveDraftInput): Promise<ProjectDraft | null>;
  /** Resolve the previous document only for modules that validate replacements. */
  prepareDraftSave?(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    replacementModuleKeys?: readonly string[],
  ): Promise<PreparedDraftSave | null>;
  createCheckpoint(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    label: string | null,
  ): Promise<ProjectVersion | null>;
  /**
   * Puts the project back to how a saved version looked.
   *
   * The state being left behind is checkpointed first, so going back is itself
   * something you can come back from. A history where one wrong press loses an
   * afternoon's work is worse than no history at all.
   */
  restoreVersion(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
    versionId: string,
  ): Promise<{ draft: ProjectDraft; versions: readonly ProjectVersion[] } | null>;
  listVersions(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
  ): Promise<readonly ProjectVersion[] | null>;
  /**
   * Stores the picture only while the draft still has sourceRevision. The
   * compare prevents an older canvas from being labelled as a newer project.
   */
  saveSnapshot(input: SaveSnapshotInput): Promise<ProjectSnapshot | null>;
  loadSnapshot(
    tenantId: string,
    projectId: string,
    actor: ProjectActor,
  ): Promise<ProjectSnapshotBytes | null>;
}

/** Optional subject-neutral policy, supplied by composition before a draft is committed. */
export type ProjectPersistenceGuardResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: 'validation_error' | 'dependency_unavailable';
      readonly message: string;
    };

export interface ProjectDraftPersistenceGuardPort {
  validate(input: {
    readonly tenantId: string;
    readonly projectId: string;
    readonly actor: ProjectActor;
    readonly moduleKey: string;
    readonly document: unknown;
  }): Promise<ProjectPersistenceGuardResult>;
}
