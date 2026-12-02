import {
  AI_IMAGE_PRESETS,
  AI_IMAGE_RECIPES,
  type AiImageRecipe,
  aiImageDimensions,
  isAiImageSize,
  type AiImageStoredSize,
  type AiImageProfileSnapshot,
  type AiImageProfileIssue,
  type AiImageProfileCompatibility,
  type AiImageProfileCatalog,
  type AiImageProfileAdminEntry,
  type AiImageProfileCheckRequest,
  type AiImageProfileCheckResult,
  type AiImageProfileProbe,
  type AiImagePublishedProfile,
} from '@asa-lab/contracts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type pg from 'pg';
import { AiToolPolicyService } from './ai-tool-policy.js';
import type {
  AiGeneratedImage,
  AiImageGenerationAdminConfig,
  AiImageGenerationAdminUpdate,
  AiImageGenerationJob,
  AiImageGenerationRequest,
  AiImageGenerationStatus,
  AiImageJobState,
  AiImageSize,
} from '@asa-lab/contracts';
import {
  ComfyImageTransport,
  ComfyTransportError,
  imageWorkflowDigest,
} from './ai-image-comfyui.js';
import { comfyUiRuntimeOrigin } from './ai-comfyui-settings.js';
import { discoverComfyUi } from './ai-comfyui.js';
import {
  AiImageProfileError,
  canonicalProfileDefinition,
  validateImportedManifest,
  validateProfileSnapshot,
} from './ai-image-profiles.js';
import {
  AiImageWorkerDiagnostics,
  type AiImageWorkerLog,
  type AiImageWorkerStage,
} from './ai-image-worker-diagnostics.js';
import { readBlocksObjectStorageConfig } from './blocks-asset-storage.js';
import {
  AiAttachmentStorageError,
  S3AiAttachmentBlobStore,
  type AiAttachmentBlobStore,
  type AiAttachmentObject,
} from './ai-attachments/blob-store.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export class AiImageError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly issues?: readonly AiImageProfileIssue[],
  ) {
    super(message);
  }
}
export interface ImageJobRow {
  recipe: AiImageRecipe;
  profile_snapshot?: AiImageProfileSnapshot | null;
  profile_name?: string | null;
  endpoint_revision?: number | null;
  endpoint_fingerprint?: string | null;
  purpose?: 'generation' | 'profile_test';
  graph_digest: string;
  owner_principal_id: string;
  request_id: string;
  thread_id: string;
  provider_id: string;
  marker: string;
  seed: number;
  prompt: string | null;
  size: AiImageStoredSize;
  state: AiImageJobState;
  created_at: string;
  cancel_requested: boolean;
  error_code: string | null;
  deleted_at: string | null;
  sha256: string | null;
  size_bytes: number | null;
  put_started: boolean;
  put_uncertain: boolean;
  cleanup_required: boolean;
  queue_paused?: boolean;
  /** Transient SQL result flag, never a persisted/public receipt property. */
  fresh_admission?: boolean;
}
interface ImageConfig extends Omit<AiImageGenerationAdminConfig, 'ready' | 'reason'> {
  remainingToday?: number;
  registryVersion: number;
  endpointRevision: number;
  profileSnapshot?: AiImageProfileSnapshot | null;
}
interface StoredProfile {
  snapshot: AiImageProfileSnapshot;
  availableToUsers: boolean;
  publishedSizes: readonly AiImageSize[];
  approvedSizes: readonly AiImageSize[];
  legacyEnabled: boolean;
  endpointCurrent: boolean;
}
interface ProfileState extends ImageConfig {
  profiles: readonly StoredProfile[];
}
export interface AiImageServiceOptions {
  transport?: Pick<ComfyImageTransport, 'readiness' | 'dispatch' | 'recover' | 'cancelPending'> &
    Partial<Pick<ComfyImageTransport, 'compatibility' | 'compatibilities'>>;
  fetchImpl?: typeof fetch;
  blobs?: AiAttachmentBlobStore;
  env?: NodeJS.ProcessEnv;
  maintenance?: boolean;
  workerLog?: AiImageWorkerLog;
}
function isRecipe(value: unknown): value is AiImageRecipe {
  return (
    typeof value === 'string' &&
    (AI_IMAGE_RECIPES.includes(value as AiImageRecipe) ||
      /^[a-z][a-z0-9.-]{1,47}@[1-9][0-9]{0,5}$/.test(value))
  );
}
function profileRecipe(value: unknown): AiImageRecipe {
  if (!isRecipe(value))
    throw new AiImageError('ai_image_profile_invalid', 400, 'Укажите версию профиля генерации.');
  return value;
}
function positiveVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function profileCheckInput(raw: unknown): AiImageProfileCheckRequest {
  const p = raw as Partial<AiImageProfileCheckRequest> | null;
  if (
    !p ||
    typeof p !== 'object' ||
    typeof p.profileDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(p.profileDigest) ||
    !positiveVersion(p.endpointRevision) ||
    typeof p.endpointFingerprint !== 'string' ||
    !/^[a-f0-9]{64}$/.test(p.endpointFingerprint)
  )
    throw new AiImageError(
      'ai_image_profile_invalid',
      400,
      'Обновите каталог и выберите актуальную версию профиля.',
    );
  return {
    profileDigest: p.profileDigest,
    endpointRevision: p.endpointRevision,
    endpointFingerprint: p.endpointFingerprint,
  };
}
export function imageId(value: string): string {
  if (!UUID.test(value))
    throw new AiImageError('ai_image_input_invalid', 400, 'Неверный идентификатор запроса.');
  return value.toLowerCase();
}
export function imageInput(raw: unknown): AiImageGenerationRequest {
  const p = raw as Partial<AiImageGenerationRequest> | null;
  if (
    !p ||
    typeof p !== 'object' ||
    typeof p.requestId !== 'string' ||
    !UUID.test(p.requestId) ||
    typeof p.prompt !== 'string' ||
    p.prompt.trim().length < 1 ||
    p.prompt.length > 3000 ||
    /[\p{Cc}]/u.test(p.prompt) ||
    !isAiImageSize(p.size) ||
    typeof p.size !== 'number' ||
    (p.recipe !== undefined && !isRecipe(p.recipe))
  )
    throw new AiImageError(
      'ai_image_input_invalid',
      400,
      'Введите описание до 3000 символов и выберите размер.',
    );
  return {
    requestId: imageId(p.requestId),
    prompt: p.prompt.trim(),
    size: p.size as AiImageSize,
    ...(p.recipe === undefined ? {} : { recipe: p.recipe }),
  };
}
export function imageAdminInput(raw: unknown): AiImageGenerationAdminUpdate {
  const p = raw as AiImageGenerationAdminUpdate | null;
  if (
    !p ||
    typeof p !== 'object' ||
    typeof p.requestId !== 'string' ||
    !UUID.test(p.requestId) ||
    !Number.isSafeInteger(p.configurationVersion) ||
    p.configurationVersion < 1 ||
    (p.recipe !== undefined && !isRecipe(p.recipe)) ||
    typeof p.enabled !== 'boolean' ||
    !Number.isSafeInteger(p.dailyLimit) ||
    p.dailyLimit < 1 ||
    p.dailyLimit > 100 ||
    !Number.isSafeInteger(p.globalConcurrency) ||
    p.globalConcurrency < 1 ||
    p.globalConcurrency > 1 ||
    !Array.isArray(p.sizes) ||
    p.sizes.length < 1 ||
    p.sizes.length > AI_IMAGE_PRESETS.length ||
    new Set(p.sizes).size !== p.sizes.length ||
    p.sizes.some((v) => !isAiImageSize(v))
  )
    throw new AiImageError(
      'ai_image_config_invalid',
      400,
      'Проверьте настройки генерации изображений.',
    );
  return {
    requestId: imageId(p.requestId),
    configurationVersion: p.configurationVersion,
    enabled: p.enabled,
    dailyLimit: p.dailyLimit,
    globalConcurrency: p.globalConcurrency,
    sizes: p.sizes,
    ...(p.recipe === undefined ? {} : { recipe: p.recipe }),
  };
}
function descriptor(j: ImageJobRow): AiAttachmentObject {
  if (!j.sha256 || !j.size_bytes)
    throw new AiImageError('ai_image_unavailable', 503, 'Изображение пока недоступно.');
  return {
    ownerId: j.owner_principal_id,
    uploadId: j.request_id,
    sha256: j.sha256,
    sizeBytes: j.size_bytes,
    purpose: 'generated',
  };
}
function image(j: ImageJobRow): AiGeneratedImage {
  return {
    requestId: j.request_id,
    recipe: j.recipe,
    ...(j.profile_name ? { profileName: j.profile_name } : {}),
    ...aiImageDimensions(j.size),
    mimeType: 'image/png',
    sizeBytes: j.size_bytes!,
    downloadUrl: `/api/ai/threads/${j.thread_id}/image-generations/${j.request_id}/image`,
  };
}
export function imageJob(j: ImageJobRow): AiImageGenerationJob {
  return {
    recipe: j.recipe,
    ...(j.profile_name ? { profileName: j.profile_name } : {}),
    ...(j.purpose ? { purpose: j.purpose } : {}),
    size: j.size,
    requestId: j.request_id,
    threadId: j.thread_id,
    state: j.state,
    prompt: j.prompt ?? '',
    createdAt: new Date(j.created_at).toISOString(),
    cancelRequested: j.cancel_requested,
    errorCode: j.error_code,
    queuePaused: j.queue_paused === true,
    image: j.state === 'complete' && !j.cancel_requested && !j.deleted_at ? image(j) : null,
  };
}
/** One dispatch CAS, one provider POST, one immutable object PUT. Recovery only reads. */
export class AiImageService implements OnModuleInit, OnModuleDestroy {
  private readonly toolPolicy: AiToolPolicyService;
  private readonly transport: AiImageServiceOptions['transport'];
  private blobsValue: AiAttachmentBlobStore | undefined;
  private readonly env: NodeJS.ProcessEnv;
  private timer: ReturnType<typeof setInterval> | undefined;
  private sweeping: Promise<void> | undefined;
  private closing = false;
  private readonly diagnostics: AiImageWorkerDiagnostics;
  constructor(
    private readonly pool: pg.Pool,
    private readonly options: AiImageServiceOptions = {},
  ) {
    this.toolPolicy = new AiToolPolicyService(pool);
    this.transport = options.transport;
    this.blobsValue = options.blobs;
    this.env = options.env ?? process.env;
    this.diagnostics = new AiImageWorkerDiagnostics(options.workerLog);
  }
  private blobs(): AiAttachmentBlobStore {
    if (this.blobsValue) return this.blobsValue;
    try {
      return (this.blobsValue = new S3AiAttachmentBlobStore(
        readBlocksObjectStorageConfig(this.env),
      ));
    } catch {
      throw new AiImageError(
        'ai_image_storage_unavailable',
        503,
        'Приватное хранилище изображений не настроено.',
      );
    }
  }
  private async value<T>(sql: string, args: unknown[] = []): Promise<T> {
    try {
      const result = await this.pool.query<{ value: T }>(sql, args);
      return result.rows[0]!.value;
    } catch (e) {
      if (e instanceof AiImageError) throw e;
      const m = e instanceof Error ? e.message : '';
      if (/AI_(?:SCOPE|STUDENT|ADMIN|THREAD)_DENIED/.test(m))
        throw new AiImageError('ai_image_denied', 403, 'Нет доступа к генерации в этом диалоге.');
      if (/AI_(?:IMAGE_BUSY|IMAGE_QUOTA_EXHAUSTED)/.test(m))
        throw new AiImageError(
          'ai_image_busy',
          429,
          'Лимит генерации исчерпан или видеокарта занята.',
        );
      if (/AI_IMAGE_OWNER_QUEUE_FULL/.test(m))
        throw new AiImageError(
          'ai_image_owner_queue_full',
          429,
          'У вас уже два незавершённых задания. Дождитесь результата или отмените задание в очереди.',
        );
      if (/AI_IMAGE_QUEUE_FULL/.test(m))
        throw new AiImageError(
          'ai_image_queue_full',
          429,
          'Очередь изображений заполнена. Подождите освобождения места.',
        );
      if (/AI_REQUEST_ID_REUSED/.test(m))
        throw new AiImageError('ai_image_conflict', 409, 'Запрос или настройки уже изменились.');
      if (/AI_CONFIG_CHANGED|AI_IMAGE_PROFILE_CHANGED/.test(m))
        throw new AiImageError(
          'ai_image_config_changed',
          409,
          'Настройки или подключение изменились. Обновите каталог.',
        );
      if (/AI_IMAGE_PROFILE_(?:INVALID|REQUIRED)/.test(m))
        throw new AiImageError(
          'ai_image_profile_invalid',
          400,
          'Нужен корректный проверенный профиль генерации.',
        );
      if (/AI_IMAGE_PROFILE_EXISTS/.test(m))
        throw new AiImageError(
          'ai_image_profile_exists',
          409,
          'Такая версия уже существует. Увеличьте номер версии.',
        );
      if (/AI_IMAGE_PROFILE_LIMIT/.test(m))
        throw new AiImageError(
          'ai_image_profile_limit',
          429,
          'Достигнут предел в 100 версий профилей.',
        );
      if (/AI_IMAGE_PROFILE_TEST_REQUIRED/.test(m))
        throw new AiImageError(
          'ai_image_profile_test_required',
          409,
          'Для каждого выбранного размера завершите собственную пробную генерацию на текущем подключении.',
        );
      if (/AI_IMAGE_PROFILE_UNAVAILABLE/.test(m))
        throw new AiImageError(
          'ai_image_profile_unavailable',
          403,
          'Этот профиль или размер пока не предоставлен пользователям на текущем подключении.',
        );
      if (/AI_IMAGE_FILE_TARGET_INVALID/.test(m))
        throw new AiImageError(
          'ai_image_file_target_invalid',
          409,
          'Сначала сохраните актуальный HTML с единственным местом для создаваемого изображения.',
        );
      if (/AI_IMAGE_NOT_FOUND/.test(m))
        throw new AiImageError('ai_image_not_found', 404, 'Изображение не найдено.');
      if (/AI_IMAGE_INPUT_INVALID/.test(m))
        throw new AiImageError(
          'ai_image_input_invalid',
          400,
          'Выберите доступный размер изображения.',
        );
      if (/AI_IMAGE_UNAVAILABLE/.test(m))
        throw new AiImageError(
          'ai_image_unavailable',
          503,
          'Сервис генерации или приватное хранилище недоступны.',
        );
      if (/AI_IMAGE_DISABLED/.test(m))
        throw new AiImageError('ai_image_disabled', 403, 'Генерация изображений выключена.');
      throw e;
    }
  }
  private async readiness(
    recipe: AiImageRecipe = 'flux2-klein-4b-v1',
    snapshot?: AiImageProfileSnapshot,
    origin?: string,
  ) {
    try {
      this.blobs();
    } catch {
      return { ready: false, reason: 'Приватное хранилище изображений недоступно.' };
    }
    try {
      return await (await this.provider(undefined, origin)).readiness(recipe, snapshot);
    } catch {
      return { ready: false, reason: 'Сервер генерации изображений недоступен.' };
    }
  }
  private async provider(expectedFingerprint?: string, fixedOrigin?: string) {
    // Released receipts have no pinned endpoint. Preserve the injected legacy
    // transport contract; contextual jobs always attest their effective origin.
    if (this.transport && expectedFingerprint === undefined) return this.transport;
    const origin = fixedOrigin ?? (await comfyUiRuntimeOrigin(this.pool, this.env));
    if (
      expectedFingerprint &&
      createHash('sha256').update(origin).digest('hex') !== expectedFingerprint
    )
      throw new AiImageError(
        'ai_image_endpoint_changed',
        409,
        'Подключение изменилось. Сохранённое задание ожидает исходный сервер.',
      );
    return (
      this.transport ??
      new ComfyImageTransport({ baseUrl: origin, fetchImpl: this.options.fetchImpl ?? fetch })
    );
  }
  private async profileEnvironment(actor: string | null, owner: string | null) {
    const origin = await comfyUiRuntimeOrigin(this.pool, this.env);
    const fingerprint = createHash('sha256').update(origin).digest('hex');
    const state = await this.value<ProfileState>(
      'SELECT ai_image_profiles_state($1,$2,$3::varchar) AS value',
      [actor, owner, fingerprint],
    );
    return { state, origin, fingerprint };
  }
  private selectedProfile(state: ProfileState, recipe: AiImageRecipe): StoredProfile {
    const selected = state.profiles.find((entry) => entry.snapshot.recipeKey === recipe);
    if (!selected)
      throw new AiImageError(
        'ai_image_profile_unavailable',
        403,
        'Профиль не найден или недоступен. Обновите каталог.',
      );
    validateProfileSnapshot(selected.snapshot);
    return selected;
  }
  private async compatibilities(
    profiles: readonly StoredProfile[],
    origin: string,
  ): Promise<readonly AiImageProfileCompatibility[]> {
    if (profiles.length === 0) return [];
    const provider = await this.provider(undefined, origin);
    const results = provider.compatibilities
      ? await provider.compatibilities(profiles.map((entry) => entry.snapshot))
      : await Promise.all(
          profiles.map(async (entry) => {
            const result = await provider.readiness(entry.snapshot.recipeKey, entry.snapshot);
            return {
              ...result,
              issues: [],
              parameters: [],
              checkedSizes: result.ready ? entry.snapshot.manifest.sizes : [],
            };
          }),
        );
    try {
      this.blobs();
    } catch {
      return results.map((result) => ({
        ...result,
        ready: false,
        reason: 'Приватное хранилище изображений недоступно.',
        issues: [
          ...result.issues,
          {
            code: 'private_storage_unavailable',
            message: 'Приватное хранилище изображений недоступно.',
            remedy: 'Проверьте штатное подключение приватного хранилища ASA.',
          },
        ],
      }));
    }
    return results;
  }
  async status(owner: string, preferredRecipe?: AiImageRecipe): Promise<AiImageGenerationStatus> {
    const { state: c, origin } = await this.profileEnvironment(null, owner);
    const checked = await this.compatibilities(c.profiles, origin);
    const profiles: AiImagePublishedProfile[] = c.profiles.map((entry, i) => {
      const sizes = entry.endpointCurrent
        ? entry.publishedSizes.filter((size) => entry.snapshot.manifest.sizes.includes(size))
        : [];
      return {
        recipe: entry.snapshot.recipeKey,
        name: entry.snapshot.manifest.name,
        architecture: entry.snapshot.manifest.architecture,
        sizes,
        ready: c.enabled && sizes.length > 0 && checked[i].ready,
        reason: !c.enabled
          ? 'Генерация изображений выключена.'
          : !entry.endpointCurrent
            ? 'Профиль ожидает проверки на текущем подключении.'
            : checked[i].reason,
      };
    });
    const recipe = preferredRecipe ?? c.recipe;
    const selected = profiles.find((entry) => entry.recipe === recipe);
    const sizes =
      selected?.sizes.filter((size) => preferredRecipe !== undefined || c.sizes.includes(size)) ??
      [];
    return {
      recipe,
      ...(selected ? { profileName: selected.name } : {}),
      profiles,
      enabled: c.enabled,
      ready: !!selected?.ready && sizes.length > 0,
      reason: !c.enabled
        ? 'Генерация изображений выключена.'
        : (selected?.reason ?? (selected ? null : 'Выбранный профиль пока недоступен.')),
      sizes,
      dailyLimit: c.dailyLimit,
      remainingToday: c.remainingToday ?? 0,
    };
  }
  async admin(actor: string): Promise<AiImageGenerationAdminConfig> {
    const c = await this.value<ImageConfig>('SELECT ai_image_config($1) AS value', [actor]);
    return { ...c, ...(await this.readiness(c.recipe, c.profileSnapshot ?? undefined)) };
  }
  async saveAdmin(actor: string, raw: unknown): Promise<AiImageGenerationAdminConfig> {
    const input = imageAdminInput(raw);
    if (
      await this.value<boolean>('SELECT ai_image_settings_replay($1,$2::jsonb) AS value', [
        actor,
        JSON.stringify(input),
      ])
    )
      return this.admin(actor);
    const { state, fingerprint } = await this.profileEnvironment(actor, null);
    await this.value('SELECT ai_image_config_set($1,$2::jsonb) AS value', [
      actor,
      JSON.stringify({
        ...input,
        endpointRevision: state.endpointRevision,
        endpointFingerprint: fingerprint,
      }),
    ]);
    return this.admin(actor);
  }
  async catalog(actor: string): Promise<AiImageProfileCatalog> {
    const { state, origin, fingerprint } = await this.profileEnvironment(actor, null);
    const [checked, discovery] = await Promise.all([
      this.compatibilities(state.profiles, origin),
      discoverComfyUi(origin, this.options.fetchImpl)
        .then((value) => ({
          connected: true,
          version: value.version,
          reason: value.catalogIssues.length
            ? value.catalogIssues
                .map((issue) => `${issue.category}: ${issue.reason}`)
                .join('; ')
                .slice(0, 2000)
            : null,
          diffusionModels: value.diffusionModels,
          textEncoders: value.textEncoders,
          vaeModels: value.vaeModels,
          checkpoints: value.checkpoints,
          nodes: value.nodes,
        }))
        .catch(() => ({
          connected: false,
          version: null,
          reason: 'Не удалось обновить каталог ComfyUI. Проверьте подключение.',
          diffusionModels: [],
          textEncoders: [],
          vaeModels: [],
          checkpoints: [],
          nodes: [],
        })),
    ]);
    const profiles: AiImageProfileAdminEntry[] = state.profiles.map((entry, i) => ({
      recipe: entry.snapshot.recipeKey,
      digest: entry.snapshot.digest,
      manifest: entry.snapshot.manifest,
      name: entry.snapshot.manifest.name,
      architecture: entry.snapshot.manifest.architecture,
      sizes: entry.snapshot.manifest.sizes,
      availableToUsers: entry.availableToUsers,
      publishedSizes: entry.endpointCurrent ? entry.publishedSizes : [],
      approvedSizes: entry.approvedSizes,
      legacyEnabled: entry.legacyEnabled,
      ready: checked[i].ready,
      reason: checked[i].reason,
      issues: checked[i].issues,
      parameters: checked[i].parameters,
    }));
    return {
      registryVersion: state.registryVersion,
      endpointRevision: state.endpointRevision,
      endpointFingerprint: fingerprint,
      activeRecipe: state.recipe,
      profiles,
      discovery,
      probeDailyLimit: state.dailyLimit,
      probeRemainingToday: state.remainingToday ?? 0,
    };
  }
  async importProfile(actor: string, raw: unknown): Promise<AiImageProfileCatalog> {
    await this.value('SELECT ai_image_config($1) AS value', [actor]);
    const input = raw as { requestId?: unknown; registryVersion?: unknown } | null;
    if (!input || typeof input.requestId !== 'string' || !positiveVersion(input.registryVersion))
      throw new AiImageError(
        'ai_image_profile_invalid',
        400,
        'Нужны идентификатор операции и актуальная версия каталога.',
      );
    let canonical: string;
    try {
      canonical = canonicalProfileDefinition(validateImportedManifest(raw));
    } catch (error) {
      if (error instanceof AiImageProfileError)
        throw new AiImageError(error.code, 400, error.message, [error.issue]);
      throw error;
    }
    await this.value('SELECT ai_image_profile_import($1,$2,$3::bigint,$4::text) AS value', [
      actor,
      imageId(input.requestId),
      input.registryVersion,
      canonical,
    ]);
    return this.catalog(actor);
  }
  private checkProfileIdentity(
    entry: StoredProfile,
    state: ProfileState,
    fingerprint: string,
    input: AiImageProfileCheckRequest,
  ): void {
    if (
      entry.snapshot.digest !== input.profileDigest ||
      state.endpointRevision !== input.endpointRevision ||
      fingerprint !== input.endpointFingerprint
    )
      throw new AiImageError(
        'ai_image_config_changed',
        409,
        'Профиль или подключение изменились. Обновите каталог.',
      );
  }
  async checkProfile(
    actor: string,
    recipeValue: unknown,
    raw: unknown,
  ): Promise<AiImageProfileCheckResult> {
    const { state, origin, fingerprint } = await this.profileEnvironment(actor, null);
    const recipe = profileRecipe(recipeValue),
      input = profileCheckInput(raw);
    const entry = this.selectedProfile(state, recipe);
    this.checkProfileIdentity(entry, state, fingerprint, input);
    const [result] = await this.compatibilities([entry], origin);
    return {
      ...result,
      recipe,
      profileDigest: entry.snapshot.digest,
      endpointRevision: state.endpointRevision,
      endpointFingerprint: fingerprint,
    };
  }
  private admissionContext(
    state: ImageConfig,
    snapshot: AiImageProfileSnapshot,
    fingerprint: string,
    requestedRecipe: AiImageRecipe | undefined,
  ) {
    return {
      configurationVersion: state.configurationVersion,
      definitionDigest: snapshot.digest,
      endpointRevision: state.endpointRevision,
      endpointFingerprint: fingerprint,
      requestedRecipe: requestedRecipe ?? null,
    };
  }
  private async beginProfile(
    owner: string,
    thread: string | null,
    input: AiImageGenerationRequest,
    snapshot: AiImageProfileSnapshot,
    state: ImageConfig,
    fingerprint: string,
    ready: boolean,
    purpose: 'generation' | 'profile_test',
  ): Promise<ImageJobRow> {
    const provider = randomUUID(),
      seed = randomBytes(4).readUInt32BE();
    const graphDigest = imageWorkflowDigest(
      input.prompt,
      input.size,
      seed,
      'ASA_' + provider.replaceAll('-', ''),
      snapshot.recipeKey,
      snapshot,
    );
    return this.value<ImageJobRow>(
      'SELECT ai_image_begin_profile($1,$2,$3,$4::varchar,$5::integer,$6,$7::bigint,$8::boolean,$9::varchar,$10::varchar,$11::jsonb,$12::varchar) AS value',
      [
        owner,
        thread,
        input.requestId,
        input.prompt,
        input.size,
        provider,
        seed,
        ready,
        graphDigest,
        snapshot.recipeKey,
        JSON.stringify(this.admissionContext(state, snapshot, fingerprint, input.recipe)),
        purpose,
      ],
    );
  }
  async probeProfile(
    actor: string,
    recipeValue: unknown,
    raw: unknown,
  ): Promise<AiImageProfileProbe> {
    let admitted = false;
    try {
      await this.value('SELECT ai_image_config($1) AS value', [actor]);
      const recipe = profileRecipe(recipeValue),
        check = profileCheckInput(raw);
      const input = imageInput({ ...(raw as object), recipe });
      const prior = await this.value<ImageJobRow | null>(
        'SELECT ai_image_replay($1,NULL,$2,$3::varchar,$4::integer,$5::varchar) AS value',
        [actor, input.requestId, input.prompt, input.size, recipe],
      );
      if (prior) {
        if (
          prior.purpose !== 'profile_test' ||
          prior.profile_snapshot?.digest !== check.profileDigest ||
          Number(prior.endpoint_revision) !== check.endpointRevision ||
          prior.endpoint_fingerprint !== check.endpointFingerprint
        )
          throw new AiImageError(
            'ai_image_conflict',
            409,
            'Восстановите исходные параметры пробного задания.',
          );
        admitted = true;
        return this.getProfileProbe(actor, input.requestId);
      }
      const { state, origin, fingerprint } = await this.profileEnvironment(actor, null);
      const entry = this.selectedProfile(state, recipe);
      this.checkProfileIdentity(entry, state, fingerprint, check);
      const [ready] = await this.compatibilities([entry], origin);
      if (!ready.ready)
        throw new AiImageError(
          'ai_image_unavailable',
          503,
          ready.reason ?? 'Профиль пока не готов.',
          ready.issues,
        );
      await this.beginProfile(
        actor,
        null,
        input,
        entry.snapshot,
        state,
        fingerprint,
        true,
        'profile_test',
      );
      admitted = true;
      // Explicit probe admission joins the same worker and fair GPU queue. No
      // provider POST is hidden in checking, importing, saving or publication.
      return this.getProfileProbe(actor, input.requestId);
    } catch (error) {
      if (
        !admitted &&
        error instanceof AiImageError &&
        ([400, 403, 429].includes(error.status) ||
          ['ai_image_config_changed', 'ai_image_unavailable'].includes(error.code))
      )
        throw new AiImageError('ai_image_not_admitted', error.status, error.message, error.issues);
      throw error;
    }
  }
  async getProfileProbe(actor: string, request: string): Promise<AiImageProfileProbe> {
    const result = await this.value<Omit<AiImageProfileProbe, 'job'> & { job: ImageJobRow }>(
      'SELECT ai_image_profile_probe_get($1,$2) AS value',
      [actor, imageId(request)],
    );
    return {
      ...result,
      job: imageJob(result.job),
      elapsedMs: result.elapsedMs === null ? null : Number(result.elapsedMs),
    };
  }
  async cancelProfileProbe(actor: string, request: string): Promise<AiImageProfileProbe> {
    const probe = await this.getProfileProbe(actor, request);
    await this.cancel(actor, probe.job.threadId, request);
    return this.getProfileProbe(actor, request);
  }
  async publishProfile(
    actor: string,
    recipeValue: unknown,
    raw: unknown,
  ): Promise<AiImageProfileCatalog> {
    const recipe = profileRecipe(recipeValue),
      check = profileCheckInput(raw);
    const input = raw as {
      requestId?: unknown;
      registryVersion?: unknown;
      availableToUsers?: unknown;
      sizes?: unknown;
    };
    if (
      typeof input.requestId !== 'string' ||
      !positiveVersion(input.registryVersion) ||
      typeof input.availableToUsers !== 'boolean' ||
      !Array.isArray(input.sizes) ||
      input.sizes.length > 6 ||
      (input.availableToUsers && input.sizes.length === 0) ||
      input.sizes.some((size) => !isAiImageSize(size)) ||
      new Set(input.sizes).size !== input.sizes.length
    )
      throw new AiImageError(
        'ai_image_profile_invalid',
        400,
        'Выберите доступность и проверенные размеры профиля.',
      );
    const payload = {
      ...check,
      requestId: imageId(input.requestId),
      registryVersion: input.registryVersion,
      availableToUsers: input.availableToUsers,
      sizes: input.sizes,
    };
    if (
      await this.value<boolean>(
        'SELECT ai_image_profile_publish_replay($1,$2::varchar,$3::jsonb) AS value',
        [actor, recipe, JSON.stringify(payload)],
      )
    )
      return this.catalog(actor);
    const { state, fingerprint } = await this.profileEnvironment(actor, null);
    this.checkProfileIdentity(this.selectedProfile(state, recipe), state, fingerprint, check);
    await this.value('SELECT ai_image_profile_publish($1,$2::varchar,$3::jsonb) AS value', [
      actor,
      recipe,
      JSON.stringify(payload),
    ]);
    return this.catalog(actor);
  }
  private async admit(owner: string, thread: string, raw: unknown): Promise<ImageJobRow> {
    try {
      const input = imageInput(raw);
      const t = imageId(thread);
      const replay = await this.value<ImageJobRow | null>(
        'SELECT ai_image_replay($1,$2,$3,$4::varchar,$5::integer,$6::varchar) AS value',
        [owner, t, input.requestId, input.prompt, input.size, input.recipe ?? null],
      );
      if (replay) {
        if (replay.purpose === 'profile_test')
          throw new AiImageError(
            'ai_image_conflict',
            409,
            'Это идентификатор административной проверки.',
          );
        return replay;
      }
      if (!(await this.toolPolicy.manualImageAllowed(owner, t, input.requestId)))
        throw new AiImageError(
          'ai_image_disabled',
          409,
          'Создание изображений выключено администратором.',
        );
      const { state, origin, fingerprint } = await this.profileEnvironment(null, owner);
      const entry = this.selectedProfile(state, input.recipe ?? state.recipe);
      const availability = await this.readiness(entry.snapshot.recipeKey, entry.snapshot, origin);
      return await this.beginProfile(
        owner,
        t,
        input,
        entry.snapshot,
        state,
        fingerprint,
        availability.ready,
        'generation',
      );
    } catch (problem) {
      if (
        problem instanceof AiImageError &&
        ([400, 403, 429].includes(problem.status) ||
          (problem.status === 409 && problem.code === 'ai_image_disabled') ||
          (problem.status === 503 && problem.code === 'ai_image_unavailable'))
      )
        throw new AiImageError('ai_image_not_admitted', problem.status, problem.message);
      throw problem;
    }
  }
  async create(owner: string, thread: string, raw: unknown): Promise<AiImageGenerationJob> {
    if (raw && typeof raw === 'object' && (raw as { size?: unknown }).size === 512) {
      // 512 is receipt-only. Prove the existing owner-bound job before parsing its old intent;
      // SQL compares the original immutable payload digest, including size and thread.
      const input = imageInput({ ...raw, size: 768 });
      const t = imageId(thread);
      const existing = await this.value<ImageJobRow>('SELECT ai_image_get($1,$2,$3) AS value', [
        owner,
        t,
        input.requestId,
      ]);
      if (input.recipe !== undefined && input.recipe !== existing.recipe)
        throw new AiImageError('ai_image_conflict', 409, 'Восстановите исходный профиль запроса.');
      await this.value(
        'SELECT ai_image_begin($1,$2,$3,$4,$5::integer,$6,$7::bigint,false,$8::varchar) AS value',
        [
          owner,
          t,
          input.requestId,
          input.prompt,
          512,
          existing.provider_id,
          Number(existing.seed),
          existing.graph_digest,
        ],
      );
      // Even an admitted legacy job resumes through the worker, never a replay POST.
      return this.get(owner, t, input.requestId);
    }
    const j = await this.admit(owner, thread, raw);
    if (j.fresh_admission === true) await this.dispatchAdmitted(j);
    return this.get(owner, j.thread_id, j.request_id);
  }
  private async dispatchAdmitted(j: ImageJobRow, attemptId = randomUUID()): Promise<void> {
    if (j.state === 'admitted') {
      const claimed = await this.value<boolean>('SELECT ai_image_dispatch($1,$2) AS value', [
        j.owner_principal_id,
        j.request_id,
      ]);
      if (claimed) {
        // An uncertain CAS response never reaches this branch; this POST is never retried.
        let stage: AiImageWorkerStage = 'provider_configuration';
        try {
          const provider = await this.provider(j.endpoint_fingerprint ?? undefined);
          stage = 'dispatch';
          await provider.dispatch(
            j.provider_id,
            j.prompt!,
            j.size,
            Number(j.seed),
            j.marker,
            j.recipe,
            j.profile_snapshot ?? undefined,
          );
        } catch (problem) {
          this.diagnostics.report(stage, j.request_id, attemptId, problem);
          if (
            problem instanceof ComfyTransportError &&
            problem.code === 'ai_image_dispatch_rejected' &&
            !problem.uncertain
          ) {
            // The only new terminal path is a validated rejection before ComfyUI
            // inserted this exact provider UUID. An uncertain SQL reply still
            // never grants another POST or releases somebody else's permit.
            await this.value('SELECT ai_image_submission_rejected($1,$2,$3) AS value', [
              j.owner_principal_id,
              j.request_id,
              j.provider_id,
            ]);
          }
          /* durable submitting is reconciled by known UUID only */
        }
      }
    }
  }
  async createFromTool(
    owner: string,
    thread: string,
    parent: string,
    prompt: string,
    size: AiImageSize,
    signal: AbortSignal,
    requestedRecipe?: AiImageRecipe,
    target?: Readonly<{ name: string; expectedVersion: number; placeholder: string }>,
  ): Promise<AiImageGenerationJob> {
    const input = imageInput({
      requestId: randomUUID(),
      prompt,
      size,
      ...(requestedRecipe ? { recipe: requestedRecipe } : {}),
    });
    if (signal.aborted) throw new AiImageError('ai_image_cancelled', 409, 'Запрос остановлен.');
    const prior = await this.value<ImageJobRow | null>(
      'SELECT ai_tool_image_receipt($1,$2,$3) AS value',
      [owner, imageId(thread), imageId(parent)],
    );
    let recipe: AiImageRecipe,
      provider: string,
      seed: number,
      digest: string,
      ready = false;
    let context: Record<string, unknown> = {};
    if (prior) {
      recipe = requestedRecipe ?? prior.recipe;
      provider = prior.provider_id;
      seed = Number(prior.seed);
      digest = prior.graph_digest;
    } else {
      const selection = await this.value<{ recipe: AiImageRecipe; profileDigest: string } | null>(
        'SELECT ai_tool_image_selection($1,$2,$3) AS value',
        [owner, thread, parent],
      );
      if (!selection)
        throw new AiImageError('ai_image_conflict', 409, 'Не найден исходный выбор инструмента.');
      recipe = requestedRecipe ?? selection.recipe;
      if (recipe !== selection.recipe)
        throw new AiImageError(
          'ai_image_conflict',
          409,
          'Модель вызвала другой профиль, чем был предложен.',
        );
      const { state, origin, fingerprint } = await this.profileEnvironment(null, owner);
      const entry = this.selectedProfile(state, recipe);
      if (entry.snapshot.digest !== selection.profileDigest)
        throw new AiImageError(
          'ai_image_conflict',
          409,
          'Изменилось определение предложенного профиля.',
        );
      ready = (await this.readiness(recipe, entry.snapshot, origin)).ready;
      provider = randomUUID();
      seed = randomBytes(4).readUInt32BE();
      digest = imageWorkflowDigest(
        input.prompt,
        input.size,
        seed,
        'ASA_' + provider.replaceAll('-', ''),
        recipe,
        entry.snapshot,
      );
      context = this.admissionContext(state, entry.snapshot, fingerprint, recipe);
    }
    const j = await this.value<ImageJobRow>(
      'SELECT ai_tool_image_begin_profile($1,$2,$3,$4,$5::varchar,$6::integer,$7,$8::bigint,$9::boolean,$10::varchar,$11::varchar,$12::jsonb,$13::jsonb) AS value',
      [
        owner,
        imageId(thread),
        imageId(parent),
        input.requestId,
        input.prompt,
        input.size,
        provider,
        seed,
        ready,
        digest,
        recipe,
        JSON.stringify(context),
        target ? JSON.stringify(target) : null,
      ],
    );
    const cancel = () => {
      void this.cancel(owner, thread, j.request_id).catch(() => undefined);
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if (signal.aborted) await this.cancel(owner, thread, j.request_id);
      // The native SQL receipt may be a replay. Only the durable worker dispatches;
      // repeating a tool call never becomes a provider POST.
      return await this.get(owner, thread, j.request_id);
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  async nativeStatus(
    owner: string,
    thread: string,
    parent: string,
  ): Promise<AiImageGenerationStatus> {
    const selection = await this.value<{ recipe: AiImageRecipe } | null>(
      'SELECT ai_tool_image_selection($1,$2,$3) AS value',
      [owner, imageId(thread), imageId(parent)],
    );
    const status = await this.status(owner, selection?.recipe);
    return selection
      ? status
      : { ...status, ready: false, sizes: [], reason: 'Не найден исходный выбор инструмента.' };
  }
  async nativeSchemaReady(): Promise<boolean> {
    const result = await this.pool.query<{ ready: boolean }>(
      "SELECT to_regprocedure('public.ai_tool_image_begin_profile(uuid,uuid,uuid,uuid,character varying,integer,uuid,bigint,boolean,character varying,character varying,jsonb,jsonb)') IS NOT NULL AND to_regprocedure('public.ai_tool_image_selection(uuid,uuid,uuid)') IS NOT NULL AS ready",
    );
    return result.rows[0]?.ready === true;
  }
  async fileBindingReady(): Promise<boolean> {
    const result = await this.pool.query<{ ready: boolean }>(
      "SELECT to_regprocedure('public.ai_tool_image_file_begin(uuid,uuid,uuid,uuid,character varying,integer,uuid,bigint,boolean,character varying,character varying,jsonb)') IS NOT NULL AS ready",
    );
    return result.rows[0]?.ready === true;
  }
  async replayTool(
    owner: string,
    thread: string,
    parent: string,
  ): Promise<AiImageGenerationJob | null> {
    const j = await this.value<ImageJobRow | null>(
      'SELECT ai_tool_image_receipt($1,$2,$3) AS value',
      [owner, imageId(thread), imageId(parent)],
    );
    if (!j) return null;
    // GET-only reconciliation belongs to the worker; a replay never retries GPU submission.
    return this.get(owner, thread, j.request_id);
  }
  async pendingTools(owner: string, thread: string): Promise<readonly AiImageGenerationJob[]> {
    const rows = await this.value<readonly ImageJobRow[]>(
      'SELECT ai_tool_image_pending($1,$2) AS value',
      [owner, imageId(thread)],
    );
    return rows.map(imageJob);
  }
  toolContext(owner: string, thread: string): Promise<unknown> {
    return this.value('SELECT ai_tool_image_context($1,$2) AS value', [owner, imageId(thread)]);
  }
  async get(owner: string, thread: string, request: string): Promise<AiImageGenerationJob> {
    return imageJob(
      await this.value<ImageJobRow>('SELECT ai_image_get($1,$2,$3) AS value', [
        owner,
        imageId(thread),
        imageId(request),
      ]),
    );
  }
  async cancel(owner: string, thread: string, request: string): Promise<AiImageGenerationJob> {
    return imageJob(
      await this.value<ImageJobRow>('SELECT ai_image_cancel($1,$2,$3) AS value', [
        owner,
        imageId(thread),
        imageId(request),
      ]),
    );
  }
  async bytes(owner: string, thread: string, request: string): Promise<Buffer> {
    const j = await this.value<ImageJobRow>('SELECT ai_image_get($1,$2,$3) AS value', [
      owner,
      imageId(thread),
      imageId(request),
    ]);
    if (j.state !== 'complete' || j.cancel_requested || j.deleted_at)
      throw new AiImageError('ai_image_unavailable', 409, 'Изображение пока недоступно.');
    const bytes = await this.blobs().read(descriptor(j));
    if (!bytes) throw new AiImageError('ai_image_unavailable', 503, 'Изображение недоступно.');
    return bytes;
  }
  async acquireTransfer(owner: string): Promise<string> {
    const permit = randomUUID();
    if (
      !(await this.value<boolean>('SELECT ai_image_transfer($1,$2,true) AS value', [owner, permit]))
    )
      throw new AiImageError('ai_image_busy', 429, 'Дождитесь завершения скачивания.');
    return permit;
  }
  async releaseTransfer(owner: string, permit: string): Promise<void> {
    await this.value('SELECT ai_image_transfer($1,$2,false) AS value', [owner, permit]);
  }
  onModuleInit(): void {
    if (this.options.maintenance === false) return;
    this.timer = setInterval(() => {
      void this.sweep().catch(() => undefined);
    }, 2500);
    this.timer.unref();
  }
  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    if (this.timer) clearInterval(this.timer);
    await this.sweeping?.catch(() => undefined);
    this.diagnostics.health(true);
    this.blobsValue?.close?.();
  }
  sweep(): Promise<void> {
    if (this.sweeping) return this.sweeping;
    if (this.closing) return Promise.resolve();
    const p = this.one().finally(() => {
      this.diagnostics.health();
      this.sweeping = undefined;
    });
    this.sweeping = p;
    return p;
  }
  private async transition(
    j: ImageJobRow,
    lease: string,
    state: AiImageJobState,
    sha: string | null = null,
    bytes: number | null = null,
    error: string | null = null,
  ) {
    return this.value<boolean>(
      'SELECT ai_image_transition($1,$2,$3,$4::varchar,$5::varchar,$6::integer,$7::varchar) AS value',
      [j.owner_principal_id, j.request_id, lease, state, sha, bytes, error],
    );
  }
  private async one(): Promise<void> {
    const lease = randomUUID();
    const attemptId = randomUUID();
    let j: ImageJobRow | null;
    try {
      j = await this.value<ImageJobRow | null>('SELECT ai_image_claim($1) AS value', [lease]);
    } catch (problem) {
      this.diagnostics.report('claim', null, attemptId, problem);
      throw problem;
    }
    if (!j) return;
    let stage: AiImageWorkerStage = 'cleanup_remove';
    try {
      if (j.cleanup_required) {
        if (await this.blobs().remove(descriptor(j))) {
          stage = 'cleanup_ack';
          await this.value('SELECT ai_image_cleanup_done($1,$2,$3) AS value', [
            j.owner_principal_id,
            j.request_id,
            lease,
          ]);
        }
        return;
      }
      if (j.state === 'admitted') {
        stage = 'dispatch_claim';
        await this.dispatchAdmitted(j, attemptId);
        return;
      }
      if (j.state === 'storing') {
        stage = 'storage_verify';
        const verified = await this.blobs().verify(descriptor(j));
        stage = 'transition';
        if (verified) await this.transition(j, lease, 'complete');
        else await this.transition(j, lease, 'storing');
        return;
      }
      stage = 'provider_configuration';
      const provider = await this.provider(j.endpoint_fingerprint ?? undefined);
      stage = 'recover';
      const result = await provider.recover(
        j.provider_id,
        j.marker,
        j.size,
        j.graph_digest,
        j.recipe,
        j.profile_snapshot ?? undefined,
      );
      stage = 'transition';
      if (result.state === 'missing') {
        await this.transition(j, lease, 'unknown');
        return;
      }
      if (result.state === 'failed') {
        await this.transition(
          j,
          lease,
          j.cancel_requested ? 'cancelled' : 'failed',
          null,
          null,
          'ai_image_provider_failed',
        );
        return;
      }
      if (result.state === 'pending' || result.state === 'running') {
        // Cancelling never interrupts shared GPU execution. Drain the exact job and suppress publication.
        await this.transition(j, lease, 'running');
        return;
      }
      stage = 'output_validate';
      if (!result.png) throw new Error('AI_IMAGE_BYTES_MISSING');
      stage = 'transition';
      if (j.cancel_requested || j.deleted_at) {
        await this.transition(j, lease, 'cancelled');
        return;
      }
      const png = result.png;
      stage = 'output_validate';
      const sha = createHash('sha256').update(png).digest('hex');
      stage = 'transition';
      if (!(await this.transition(j, lease, 'storing', sha, png.length))) {
        await this.transition(j, lease, 'cancelled');
        return;
      }
      const object = { ...j, sha256: sha, size_bytes: png.length };
      let directory: string | undefined;
      try {
        stage = 'storage_prepare';
        directory = await mkdtemp(join(tmpdir(), 'asa-generated-'));
        const path = join(directory, 'image.png');
        await writeFile(path, png, { flag: 'wx', mode: 0o600 });
        stage = 'storage_put';
        await this.blobs().putImmutable({
          ...descriptor(object),
          sourcePath: path,
          md5Base64: createHash('md5').update(png).digest('base64'),
        });
        stage = 'transition';
        await this.transition(object, lease, 'complete');
      } catch (e) {
        this.diagnostics.report(stage, j.request_id, attemptId, e);
        if (e instanceof AiAttachmentStorageError && e.outcome === 'not_written') {
          stage = 'transition';
          await this.transition(object, lease, 'failed', null, null, 'ai_image_storage_rejected');
        } /* unknown PUT stays storing; recovery only verifies */
      } finally {
        if (directory) {
          await rm(directory, { recursive: true, force: true }).catch((problem: unknown) => {
            stage = 'storage_cleanup';
            throw problem;
          });
        }
      }
    } catch (problem) {
      this.diagnostics.report(stage, j.request_id, attemptId, problem);
      /* Durable lease expires. Reconciliation never posts or repeats a PUT. */
    }
  }
}
