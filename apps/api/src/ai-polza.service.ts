import { historyCharge, transcriptionCost, transcriptionId } from './ai-polza-prices.js';
import { discoverPolzaModels, readPolzaCatalog, type PolzaCatalog } from './ai-polza-catalog.js';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { inspectPolzaAudioSeconds } from './ai-polza-audio.js';
import {
  MediaError,
  mediaKinds,
  mediaCall,
  mediaRequest,
  mediaSettings,
  type MediaKind,
  soundMime,
  type MediaOutcome,
} from './ai-polza-media.js';

function publicMediaId(id: string) {
  return 'media-' + createHash('sha256').update(id).digest('hex').slice(0, 24);
}
function displayName(value: string) {
  return (
    value
      .replace(/polza(?:\.ai| ai)?\s*[:·/|-]?/gi, '')
      .replace(/^[^:]{1,32}:\s+/, '')
      .replace(/^[\s·/-]+|[\s·/-]+$/g, '')
      .trim() || 'Модель'
  );
}
type MediaEntry = {
  settings?: Record<string, string | number | boolean>;
  sourceId?: string;
  prompt: string;
  model: string;
  label: string;
  reason?: string;
  requestId: string;
  kind: MediaKind;
  status: string;
  url?: string;
};
function mediaId(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value))
    throw new MediaError('media_invalid', 400, 'Проверьте идентификатор чата или запроса.');
  return value;
}

export const POLZA_API_BASE = 'https://polza.ai/api/v1';
export const POLZA_STT_MODEL = 'ai-sage/gigaam-v3';
export const POLZA_AUDIO_MAX_BYTES = 512_000;

export class AiPolzaError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AiPolzaError';
  }
}

export interface PolzaAdminConfig {
  configurationVersion: number;
  enabled: boolean;
  transcriptionEnabled: boolean;
  dailySecondsLimit: number;
  paidOperationsPerHour?: number;
  textConfigurationVersion?: number;
  globalDailySecondsLimit: number;
  maxAudioSeconds: number;
  apiKeyConfigured: boolean;
  keyFingerprint: string | null;
  updatedAt: string;
  encryptionReady: boolean;
}

interface PolzaRuntime {
  enabled: boolean;
  transcription_enabled: boolean;
  daily_seconds_limit: number;
  global_daily_seconds_limit: number;
  max_audio_seconds: number;
  api_key_ciphertext: string | null;
  api_key_iv: string | null;
  api_key_auth_tag: string | null;
  revision: number;
}

/** Read a bounded provider response even when transfer encoding is chunked and
 * Content-Length is absent or lies. Never buffer unbounded upstream JSON. */
async function readLimitedSttJson(response: Response, limit = 16_384): Promise<unknown> {
  const lengthHeader = response.headers.get('content-length');
  const declared = lengthHeader === null ? 0 : Number(lengthHeader);
  if (
    lengthHeader !== null &&
    (!Number.isSafeInteger(declared) || declared < 0 || declared > limit)
  )
    throw new AiPolzaError('ai_stt_response_invalid', 502, 'Некорректный ответ распознавания.');
  const reader = response.body?.getReader();
  if (!reader) throw new AiPolzaError('ai_stt_response_invalid', 502, 'Ответ распознавания пуст.');
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > limit) {
        void reader.cancel().catch(() => undefined);
        throw new AiPolzaError(
          'ai_stt_response_invalid',
          502,
          'Ответ распознавания превышает лимит.',
        );
      }
      chunks.push(Buffer.from(part.value));
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new AiPolzaError(
      'ai_stt_response_invalid',
      502,
      'Не удалось прочитать ответ распознавания.',
    );
  }
}

export interface PolzaSttInput {
  requestId: string;
  audioBase64: string;
  mimeType: 'audio/webm' | 'audio/ogg' | 'audio/mp4';
  durationSeconds: number;
}
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MIME = ['audio/webm', 'audio/ogg', 'audio/mp4'] as const;
// Two active upstream requests plus the queue accommodate a 30-learner burst.
const MAX_QUEUED = 32;
const MAX_ACTIVE = 2;

function keyFromEnvironment(raw: string | undefined): Buffer | null {
  const value = raw?.trim() ?? '';
  const key = /^[0-9a-f]{64}$/i.test(value)
    ? Buffer.from(value, 'hex')
    : /^[a-zA-Z0-9_-]{43}$/.test(value)
      ? Buffer.from(value, 'base64url')
      : Buffer.alloc(0);
  return key.length === 32 ? key : null;
}

function textRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AiPolzaError('ai_polza_invalid', 400, 'Неверные параметры подключения Polza AI.');
  return value as Record<string, unknown>;
}

function validateAudio(
  input: unknown,
  maxSeconds: number,
): { bytes: Buffer; mime: PolzaSttInput['mimeType']; seconds: number; requestId: string } {
  const data = textRecord(input);
  const { audioBase64, durationSeconds, mimeType, requestId } = data;
  if (
    Object.keys(data).sort().join(',') !== 'audioBase64,durationSeconds,mimeType,requestId' ||
    typeof requestId !== 'string' ||
    !UUID.test(requestId) ||
    !Number.isFinite(durationSeconds) ||
    typeof durationSeconds !== 'number' ||
    durationSeconds <= 0 ||
    durationSeconds > maxSeconds ||
    !MIME.includes(mimeType as PolzaSttInput['mimeType']) ||
    typeof audioBase64 !== 'string' ||
    audioBase64.length < 16 ||
    audioBase64.length > Math.ceil((POLZA_AUDIO_MAX_BYTES * 4) / 3) + 8 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(audioBase64)
  )
    throw new AiPolzaError('ai_stt_input_invalid', 400, 'Запись повреждена или превышает лимит.');
  const bytes = Buffer.from(audioBase64, 'base64');
  if (
    bytes.length < 16 ||
    bytes.length > POLZA_AUDIO_MAX_BYTES ||
    bytes.toString('base64') !== audioBase64
  )
    throw new AiPolzaError('ai_stt_input_invalid', 400, 'Недопустимый размер записи.');
  const type = mimeType as PolzaSttInput['mimeType'];
  const validContainer =
    type === 'audio/webm'
      ? bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
      : type === 'audio/ogg'
        ? bytes.toString('ascii', 0, 4) === 'OggS'
        : bytes.toString('ascii', 4, 8) === 'ftyp';
  if (!validContainer)
    throw new AiPolzaError('ai_stt_input_invalid', 400, 'Формат аудио не соответствует записи.');
  return { bytes, mime: type, seconds: durationSeconds, requestId: requestId.toLowerCase() };
}

/** Separate encrypted credential and bounded, non-retrying speech adapter.
 * The key can later be reused for text and image adapters without merging provider slots. */
export class AiPolzaService {
  private readonly key: Buffer | null;
  private readonly fetchImpl: typeof fetch;
  private readonly inspectDuration: (bytes: Buffer, signal?: AbortSignal) => Promise<number>;
  private active = 0;
  private readonly inFlightOwners = new Set<string>();
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly pool: pg.Pool,
    options: {
      encryptionKey?: string;
      fetchImpl?: typeof fetch;
      inspectDuration?: (bytes: Buffer, signal?: AbortSignal) => Promise<number>;
    } = {},
  ) {
    this.key = keyFromEnvironment(
      options.encryptionKey ?? process.env['ASA_SETTINGS_ENCRYPTION_KEY'],
    );
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.inspectDuration = options.inspectDuration ?? inspectPolzaAudioSeconds;
  }

  private async sqlValue<T>(
    sql: string,
    values: readonly unknown[],
    connection: pg.Pool | pg.PoolClient = this.pool,
  ): Promise<T> {
    try {
      const response = await connection.query<{ value: T }>(sql, [...values]);
      if (!response.rows[0] || response.rows[0].value === null)
        throw new AiPolzaError('ai_polza_unavailable', 503, 'Настройки Polza AI недоступны.');
      return response.rows[0].value;
    } catch (problem) {
      if (problem instanceof AiPolzaError) throw problem;
      const message = problem instanceof Error ? problem.message : '';
      if (message.includes('AI_MEDIA_BUSY'))
        throw new MediaError('media_busy', 409, 'Дождитесь завершения предыдущей генерации.');
      if (message.includes('AI_MEDIA_CONFLICT'))
        throw new MediaError(
          'media_duplicate',
          409,
          'Этот запрос уже отправлен с другими параметрами.',
        );
      if (message.includes('AI_MEDIA_REFERENCE'))
        throw new MediaError(
          'media_reference',
          400,
          'Проверьте описание и исходное изображение в этом диалоге.',
        );
      if (message.includes('AI_PLATFORM_QUOTA_EXHAUSTED'))
        throw new MediaError('media_limit', 429, 'Исчерпан часовой лимит генераций.');
      if (message.includes('AI_SCOPE_DENIED') || message.includes('AI_STUDENT_DENIED'))
        throw new MediaError('media_denied', 403, 'В этом чате генерация недоступна.');
      if (message.includes('AI_ADMIN_DENIED'))
        throw new AiPolzaError('ai_polza_denied', 403, 'Доступ только администратору платформы.');
      if (message.includes('AI_CONFIG_CHANGED'))
        throw new AiPolzaError(
          'ai_polza_conflict',
          409,
          'Настройки изменились. Обновите страницу.',
        );
      if (message.includes('AI_STT_REPLAY_BLOCKED'))
        throw new AiPolzaError('ai_stt_request_reused', 409, 'Эта запись уже отправлена.');
      if (message.includes('AI_STT_DAILY_LIMIT'))
        throw new AiPolzaError('ai_stt_limit', 429, 'Дневной лимит распознавания исчерпан.');
      if (message.includes('AI_STT_DISABLED'))
        throw new AiPolzaError('ai_stt_disabled', 503, 'Транскрибация отключена администратором.');
      if (message.includes('AI_MODEL_UNAVAILABLE'))
        throw new AiPolzaError(
          'ai_polza_model_unavailable',
          400,
          'Выберите доступную модель из каталога Polza.',
        );
      if (message.includes('AI_POLZA_INVALID') || message.includes('AI_KEY_REQUIRED'))
        throw new AiPolzaError('ai_polza_invalid', 400, 'Проверьте ключ и настройки подключения.');
      throw problem;
    }
  }

  private encrypt(secret: string): {
    ciphertext: string;
    iv: string;
    tag: string;
    fingerprint: string;
  } {
    if (!this.key)
      throw new AiPolzaError(
        'ai_polza_encryption_unavailable',
        503,
        'Шифрование ключей на сервере недоступно.',
      );
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return {
      ciphertext: encrypted.toString('base64url'),
      iv: iv.toString('base64url'),
      tag: cipher.getAuthTag().toString('base64url'),
      fingerprint: createHash('sha256').update(secret).digest('hex').slice(0, 12),
    };
  }

  private decrypt(row: PolzaRuntime): string {
    if (!this.key || !row.api_key_ciphertext || !row.api_key_iv || !row.api_key_auth_tag)
      throw new AiPolzaError('ai_polza_key_unavailable', 503, 'Ключ Polza AI не настроен.');
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.key,
        Buffer.from(row.api_key_iv, 'base64url'),
      );
      decipher.setAuthTag(Buffer.from(row.api_key_auth_tag, 'base64url'));
      return Buffer.concat([
        decipher.update(Buffer.from(row.api_key_ciphertext, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new AiPolzaError(
        'ai_polza_key_invalid',
        503,
        'Не удалось прочитать сохранённый API-ключ.',
      );
    }
  }

  private async runtime(): Promise<PolzaRuntime> {
    const r = await this.pool.query<PolzaRuntime>('SELECT * FROM public.ai_polza_runtime()');
    if (!r.rows[0])
      throw new AiPolzaError('ai_polza_unavailable', 503, 'Настройки Polza AI не установлены.');
    return r.rows[0];
  }

  async admin(actor: string): Promise<PolzaAdminConfig> {
    const data = await this.sqlValue<Omit<PolzaAdminConfig, 'encryptionReady'>>(
      'SELECT public.ai_polza_admin_config($1::uuid) AS value',
      [actor],
    );
    return { ...data, encryptionReady: this.key !== null };
  }

  async save(actor: string, input: unknown): Promise<PolzaAdminConfig> {
    const body = textRecord(input);
    const {
      configurationVersion,
      enabled,
      transcriptionEnabled,
      dailySecondsLimit,
      globalDailySecondsLimit,
      maxAudioSeconds,
      apiKey,
      clearApiKey,
      paidOperationsPerHour,
      textConfigurationVersion,
    } = body;
    if (
      !Number.isSafeInteger(configurationVersion) ||
      Number(configurationVersion) < 1 ||
      typeof enabled !== 'boolean' ||
      typeof transcriptionEnabled !== 'boolean' ||
      (enabled === false && transcriptionEnabled) ||
      !Number.isSafeInteger(dailySecondsLimit) ||
      Number(dailySecondsLimit) < 60 ||
      Number(dailySecondsLimit) > 3600 ||
      !Number.isSafeInteger(globalDailySecondsLimit) ||
      Number(globalDailySecondsLimit) < 600 ||
      Number(globalDailySecondsLimit) > 86400 ||
      !Number.isSafeInteger(maxAudioSeconds) ||
      Number(maxAudioSeconds) < 5 ||
      Number(maxAudioSeconds) > 30 ||
      (paidOperationsPerHour !== undefined &&
        (!Number.isSafeInteger(paidOperationsPerHour) ||
          Number(paidOperationsPerHour) < 0 ||
          Number(paidOperationsPerHour) > 10000 ||
          !Number.isSafeInteger(textConfigurationVersion) ||
          Number(textConfigurationVersion) < 1)) ||
      (apiKey !== undefined &&
        (typeof apiKey !== 'string' || !/^pza_[A-Za-z0-9_-]{8,2040}$/.test(apiKey))) ||
      (clearApiKey !== undefined && typeof clearApiKey !== 'boolean') ||
      (clearApiKey === true && apiKey !== undefined)
    )
      throw new AiPolzaError('ai_polza_invalid', 400, 'Проверьте ключ, параметры и ограничения.');
    if (apiKey !== undefined && !this.key)
      throw new AiPolzaError(
        'ai_polza_encryption_unavailable',
        503,
        'Не настроено шифрование API-ключей.',
      );
    const encrypted = typeof apiKey === 'string' ? this.encrypt(apiKey) : {};
    await this.sqlValue<unknown>('SELECT public.ai_polza_admin_set($1::uuid,$2::jsonb) AS value', [
      actor,
      JSON.stringify({
        configurationVersion,
        enabled,
        transcriptionEnabled,
        dailySecondsLimit,
        globalDailySecondsLimit,
        maxAudioSeconds,
        ...(paidOperationsPerHour !== undefined
          ? { paidOperationsPerHour, textConfigurationVersion }
          : {}),
        requestId: randomUUID(),
        action: clearApiKey ? 'clear' : apiKey ? 'replace' : 'keep',
        ...encrypted,
      }),
    ]);
    return this.admin(actor);
  }

  private discoveryTimer?: ReturnType<typeof setInterval>;
  private discovering = false;
  onModuleInit() {
    if (!this.key || this.discoveryTimer) return;
    const tick = () =>
      void this.discoverIfDue().catch(() => {
        // No upstream payloads, account identifiers or secrets in the log.
        console.warn('AI_POLZA_DISCOVERY_DEFERRED');
      });
    this.discoveryTimer = setInterval(tick, 5 * 60_000);
    this.discoveryTimer.unref();
    tick();
  }
  onModuleDestroy() {
    clearInterval(this.discoveryTimer);
  }

  async discoverIfDue() {
    if (this.discovering || !this.key) return;
    this.discovering = true;
    try {
      const hours = Number(
        (
          await this.pool.query<{ hours: string }>(
            "SELECT ai_generation_policy_runtime()->>'catalogRefreshHours' AS hours",
          )
        ).rows[0]?.hours,
      );
      if (![1, 6, 24].includes(hours)) return;
      const state = await this.runtime();
      if (!state.enabled || !state.api_key_ciphertext) return;
      const saved = await readPolzaCatalog(this.pool);
      if (
        !saved.credentialCurrent ||
        !saved.checkedAt ||
        !(Date.parse(saved.checkedAt) + hours * 3600000 <= Date.now())
      )
        return;
      const models = await discoverPolzaModels(this.decrypt(state), this.fetchImpl);
      if (!models.length) throw new Error('AI_POLZA_EMPTY');
      await this.pool.query('SELECT public.ai_polza_discover($1,$2,$3::jsonb)', [
        saved.version,
        state.revision,
        JSON.stringify(models),
      ]);
    } finally {
      this.discovering = false;
    }
  }

  async catalog(actor: string) {
    await this.admin(actor);
    try {
      return await readPolzaCatalog(this.pool);
    } catch {
      throw new AiPolzaError(
        'ai_polza_catalog_unavailable',
        503,
        'Каталог Polza ещё не установлен.',
      );
    }
  }
  async refreshCatalog(actor: string) {
    await this.admin(actor);
    const state = await this.runtime();
    let models;
    try {
      models = await discoverPolzaModels(this.decrypt(state), this.fetchImpl);
    } catch {
      throw new AiPolzaError(
        'ai_polza_catalog_unavailable',
        503,
        'Не удалось обновить каталог. Проверьте ключ и доступность Polza.',
      );
    }
    await this.sqlValue('SELECT ai_polza_catalog_apply($1,$2,$3::jsonb) AS value', [
      actor,
      state.revision,
      JSON.stringify(models),
    ]);
    return this.catalog(actor);
  }
  async selectModels(actor: string, raw: unknown) {
    await this.admin(actor);
    const v = textRecord(raw);
    if (
      (v.defaults !== undefined &&
        (!v.defaults ||
          typeof v.defaults !== 'object' ||
          Array.isArray(v.defaults) ||
          Object.entries(v.defaults).some(
            ([k, id]) =>
              !mediaKinds.some((m) => m === k) ||
              typeof id !== 'string' ||
              !Array.isArray(v.ids) ||
              !v.ids.includes(id),
          ))) ||
      !['ids,version', 'ids,mediaKinds,version', 'defaults,ids,mediaKinds,version'].includes(
        Object.keys(v).sort().join(','),
      ) ||
      (v.mediaKinds !== undefined &&
        (!Array.isArray(v.mediaKinds) ||
          v.mediaKinds.length > mediaKinds.length ||
          v.mediaKinds.some((k) => !mediaKinds.some((m) => m === k)))) ||
      !Number.isSafeInteger(v.version) ||
      Number(v.version) < 1 ||
      !Array.isArray(v.ids) ||
      v.ids.length > 1200 ||
      new Set(v.ids).size !== v.ids.length ||
      v.ids.some(
        (id) => typeof id !== 'string' || !/^polza\/[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/.test(id),
      )
    )
      throw new AiPolzaError('ai_polza_invalid', 400, 'Выберите модели из актуального каталога.');
    if (v.mediaKinds !== undefined) {
      await this.sqlValue(
        v.defaults !== undefined
          ? 'SELECT public.ai_polza_choose($1,$2,$3::jsonb,$4::jsonb,$5::jsonb) AS value'
          : 'SELECT public.ai_polza_media_select($1,$2,$3::jsonb,$4::jsonb) AS value',
        [
          actor,
          v.version,
          JSON.stringify(v.ids),
          JSON.stringify(v.mediaKinds),
          ...(v.defaults !== undefined ? [JSON.stringify(v.defaults)] : []),
        ],
      );
    } else
      await this.sqlValue('SELECT ai_polza_models_select($1,$2,$3::jsonb) AS value', [
        actor,
        v.version,
        JSON.stringify(v.ids),
      ]);
    return this.catalog(actor);
  }

  private optionsRequest: Promise<void> | undefined;
  private nextOptionsCheck = 0;

  // Catalogs saved before media controls lack option metadata. Upgrade only those
  // profiles from the public catalog. Never send the account key, prompts or IDs.
  private async loadMissingOptions(catalog: PolzaCatalog, revision: number) {
    const missing = catalog.items.filter(
      (m) =>
        m.active &&
        m.selected &&
        m.media &&
        !Array.isArray(m.media.options) &&
        catalog.mediaKinds?.some((k) => k === m.kind),
    );
    if (!missing.length) return catalog;
    if (!this.optionsRequest && Date.now() >= this.nextOptionsCheck) {
      this.nextOptionsCheck = Date.now() + 60_000;
      this.optionsRequest = (async () => {
        const publicModels = await discoverPolzaModels(null, this.fetchImpl);
        const updates = missing.flatMap((stored) => {
          const live = publicModels.find(
            (row) =>
              row.id === stored.id && row.kind === stored.kind && row.upstream === stored.upstream,
          );
          if (!live?.media || live.media.source !== stored.media?.source) return [];
          return [
            {
              id: stored.id,
              kind: stored.kind,
              source: stored.media.source,
              options: live.media.options ?? [],
              images: !!live.media.images,
            },
          ];
        });
        if (updates.length)
          await this.pool.query('SELECT public.ai_polza_fill_media_options($1,$2,$3::jsonb)', [
            catalog.version,
            revision,
            JSON.stringify(updates),
          ]);
      })()
        .catch(() => {
          /* Keep existing models usable while the catalog is offline. */
        })
        .finally(() => {
          this.optionsRequest = undefined;
        });
    }
    if (!this.optionsRequest) return catalog;
    await this.optionsRequest;
    return readPolzaCatalog(this.pool);
  }

  async mediaModels() {
    const runtime = await this.runtime();
    if (!runtime.enabled || !runtime.api_key_ciphertext || !this.key) return [];
    const saved = await readPolzaCatalog(this.pool);
    if (!saved.credentialCurrent) return [];
    const catalog = await this.loadMissingOptions(saved, runtime.revision);
    if (!catalog.credentialCurrent) return [];
    const primary = (m: PolzaCatalog['items'][number]) =>
      Number(catalog.defaults?.[m.kind] === m.id);
    return [...catalog.items]
      .sort((a, b) => primary(b) - primary(a))
      .flatMap((m) =>
        m.active && m.selected && m.media && catalog.mediaKinds?.some((k) => k === m.kind)
          ? [
              {
                id: publicMediaId(m.id),
                ...(primary(m) ? { preferred: true } : {}),
                label: displayName(m.label),
                kind: m.kind,
                source: m.media.source,
                limit: m.media.limit,
                options: m.media.options ?? [],
                images: !!m.media.images,
                speech: !!m.media.speech,
              },
            ]
          : [],
      );
  }

  async mediaHistory(owner: string, thread: string) {
    const entries = await this.sqlValue<MediaEntry[]>(
      'SELECT public.ai_polza_media_list($1,$2) AS value',
      [owner, mediaId(thread)],
    );
    return entries.map((j) => ({
      ...j,
      model: publicMediaId(j.model),
      label: displayName(j.label),
      ...(j.reason && /polza|провайдер/i.test(j.reason)
        ? {
            reason:
              j.status === 'unknown'
                ? 'Статус не подтверждён. Перед повтором проверьте историю.'
                : 'Не удалось завершить генерацию.',
          }
        : {}),
    }));
  }
  async submitMedia(owner: string, thread: string, raw: unknown) {
    const v = textRecord(raw);
    const requestId = mediaId(v.requestId);
    const edit = v.editId === undefined ? null : mediaId(v.editId);
    let source = v.sourceId === undefined ? null : mediaId(v.sourceId);
    mediaId(thread);
    if (
      Object.keys(v).some(
        (k) => !['model', 'prompt', 'sourceId', 'requestId', 'settings', 'editId'].includes(k),
      ) ||
      typeof v.model !== 'string' ||
      typeof v.prompt !== 'string' ||
      v.prompt.length > 3000
    )
      throw new MediaError('media_input', 400, 'Проверьте параметры генерации.');
    let prompt = v.prompt.trim();
    const state = await this.runtime();
    const catalog = await readPolzaCatalog(this.pool);
    const model = catalog.items.find(
      (m) =>
        publicMediaId(m.id) === v.model &&
        m.media &&
        m.active &&
        m.selected &&
        catalog.mediaKinds?.some((k) => k === m.kind),
    );
    if (!state.enabled || !catalog.credentialCurrent || !model?.media)
      throw new MediaError('media_disabled', 409, 'Обновите список доступных моделей.');
    const settings = mediaSettings(model.media, v.settings);
    const history = edit || source ? await this.mediaHistory(owner, thread) : [];
    if (edit) {
      const parent = history.find(
        (j) => j.requestId === edit && j.kind === model.kind && j.status === 'completed',
      );
      if (
        !parent ||
        !prompt ||
        source ||
        model.media.source !== 'prompt' ||
        model.media.speech ||
        !parent.prompt
      )
        throw new MediaError(
          'media_edit',
          400,
          'Выберите готовый результат в этом чате и укажите правку.',
        );
      if (model.media.images) source = model.kind === 'image' ? edit : (parent.sourceId ?? null);
      if (model.kind === 'image' && !model.media.images)
        throw new MediaError(
          'media_edit',
          400,
          'Для правки выберите модель, которая принимает исходное фото.',
        );
      if (model.kind !== 'image') prompt = parent.prompt + '\nИзменение: ' + prompt;
      if (prompt.length > model.media.limit)
        throw new MediaError(
          'media_length',
          400,
          'Описание с правками превышает лимит модели. Сократите его или начните новую версию.',
        );
    }
    const reference = source
      ? history.find(
          (j) => j.requestId === source && j.kind === 'image' && j.status === 'completed',
        )?.url
      : undefined;
    if (source && !reference)
      throw new MediaError(
        'media_reference',
        400,
        'Выберите готовое изображение из текущего чата.',
      );
    const request = mediaRequest(model, prompt, reference, settings);
    const key = this.decrypt(state);
    const receipt = await this.sqlValue<{ dispatch: boolean; reference?: string }>(
      'SELECT public.ai_chat_media_begin($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) AS value',
      [
        owner,
        thread,
        requestId,
        model.id,
        prompt,
        source,
        catalog.version,
        state.revision,
        JSON.stringify(settings),
        edit,
      ],
    );
    if (receipt.dispatch) {
      let outcome;
      try {
        outcome = await mediaCall(this.fetchImpl, key, model.kind as MediaKind, request);
      } catch {
        // A lost response may have been billed. Do not retry POST, even on reconnect.
        outcome = {
          status: 'unknown' as const,
          reason: 'Приём запроса не подтверждён. Перед новой генерацией проверьте историю.',
        };
      }
      await this.finishMedia(owner, thread, requestId, outcome);
    }
    return this.mediaHistory(owner, thread);
  }
  async recording(owner: string, thread: string, id: string) {
    const row = await this.pool.query<{ value: Buffer | null }>(
      'SELECT public.ai_polza_recording($1,$2,$3) AS value',
      [owner, mediaId(thread), mediaId(id)],
    );
    const value = row.rows[0]?.value;
    const bytes = value && Buffer.from(value);
    const mime = bytes && soundMime(bytes);
    if (!bytes || !mime) throw new MediaError('media_missing', 404, 'Запись недоступна.');
    return { mime, base64: bytes.toString('base64') };
  }
  private async finishMedia(owner: string, thread: string, id: string, result: MediaOutcome) {
    if (result.recording) {
      const billed =
        result.costRub != null || result.inputTokens != null || result.outputTokens != null;
      await this.pool.query(
        billed
          ? 'SELECT public.ai_polza_recording_priced($1,$2,$3,$4::bytea,$5::jsonb)'
          : 'SELECT public.ai_polza_recording_finish($1,$2,$3,$4::bytea)',
        [
          owner,
          thread,
          id,
          result.recording,
          ...(billed
            ? [
                JSON.stringify({
                  costRub: result.costRub,
                  inputTokens: result.inputTokens,
                  outputTokens: result.outputTokens,
                }),
              ]
            : []),
        ],
      );
      return;
    }
    await this.pool.query('SELECT public.ai_polza_media_finish($1,$2,$3,$4::jsonb)', [
      owner,
      thread,
      id,
      JSON.stringify(result),
    ]);
  }
  async pollMedia(owner: string, thread: string, requestId: string) {
    mediaId(thread);
    mediaId(requestId);
    const state = await this.runtime();
    if (!state.enabled) throw new MediaError('media_disabled', 409, 'Генерация отключена.');
    const claim = await this.sqlValue<{ remoteId?: string; kind: MediaKind }>(
      'SELECT public.ai_polza_media_poll($1,$2,$3,$4) AS value',
      [owner, thread, requestId, state.revision],
    );
    if (claim.remoteId) {
      const key = this.decrypt(state);
      const outcome = await mediaCall(this.fetchImpl, key, claim.kind, claim.remoteId).catch(
        () => null,
      );
      if (!outcome)
        throw new MediaError(
          'media_poll',
          503,
          'Статус пока недоступен. Повторить проверку можно без нового заказа.',
        );
      await this.finishMedia(owner, thread, requestId, outcome);
    }
    return this.mediaHistory(owner, thread);
  }

  async check(actor: string): Promise<{ ready: true; latencyMs: number; checkedAt: string }> {
    await this.admin(actor);
    const key = this.decrypt(await this.runtime());
    const began = Date.now();
    try {
      // The public model list cannot authenticate a key. The balance endpoint requires one.
      const response = await this.fetchImpl('https://polza.ai/api/v2/balance', {
        method: 'GET',
        headers: { authorization: 'Bearer ' + key, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok)
        throw new AiPolzaError(
          response.status === 401 ? 'ai_polza_auth_failed' : 'ai_polza_check_failed',
          response.status === 401 ? 401 : 503,
          response.status === 401
            ? 'Polza AI отклонил API-ключ.'
            : 'Polza AI не подтвердил подключение.',
        );
      return { ready: true, latencyMs: Date.now() - began, checkedAt: new Date().toISOString() };
    } catch (problem) {
      if (problem instanceof AiPolzaError) throw problem;
      throw new AiPolzaError(
        'ai_polza_unavailable',
        503,
        'Polza AI недоступен или не ответил вовремя.',
      );
    }
  }

  private async transcriptionModel(connection: pg.Pool | pg.PoolClient = this.pool) {
    const catalog = await readPolzaCatalog(connection);
    const selected = catalog.items.find(
      (item) => item.kind === 'stt' && item.selected && item.active,
    );
    return selected ? (catalog.credentialCurrent ? selected.upstream : null) : POLZA_STT_MODEL;
  }

  private async admitTranscription(
    owner: string,
    requestId: string,
    revision: number,
    signal?: AbortSignal,
  ): Promise<string> {
    const client = await this.pool.connect();
    let discardClient = false;
    try {
      await client.query('BEGIN');
      // Admission holds the settings lock also taken by catalogue refresh and selection.
      await this.sqlValue<number>(
        'SELECT public.ai_polza_stt_admit($1::uuid,$2::uuid,$3::bigint) AS value',
        [owner, requestId, revision],
        client,
      );
      const model = await this.transcriptionModel(client).catch(() => null);
      if (!model)
        throw new AiPolzaError('ai_stt_disabled', 503, 'Модель распознавания речи недоступна.');
      if (signal?.aborted)
        throw new AiPolzaError('ai_stt_cancelled', 409, 'Распознавание отменено.');
      await client.query('COMMIT');
      return model;
    } catch (problem) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discardClient = true;
      }
      throw problem;
    } finally {
      client.release(discardClient);
    }
  }

  async status(): Promise<{ enabled: boolean; model: string; maxAudioSeconds: number }> {
    const state = await this.runtime();
    let model: string | null = null;
    if (state.enabled && state.transcription_enabled && state.api_key_ciphertext && this.key) {
      try {
        // A restored database with a different encryption key must not advertise
        // an operational microphone or consume quota for undecryptable secrets.
        this.decrypt(state);
        model = await this.transcriptionModel();
      } catch {
        model = null;
      }
    }
    return {
      enabled: model !== null,
      model: model ?? '',
      maxAudioSeconds: state.max_audio_seconds,
    };
  }

  private async acquire(signal?: AbortSignal): Promise<() => void> {
    const cancelled = () => new AiPolzaError('ai_stt_cancelled', 409, 'Распознавание отменено.');
    if (signal?.aborted) throw cancelled();
    const release = () => {
      // Transfer the occupied slot directly to the next waiter; never admit a third
      // concurrent request in the gap between wakeup and awaited resumption.
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    };
    if (this.active < MAX_ACTIVE) {
      this.active += 1;
      return release;
    }
    if (this.waiting.length >= MAX_QUEUED)
      throw new AiPolzaError('ai_stt_busy', 429, 'Сервис распознавания занят. Повторите позже.');
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(deadline);
        signal?.removeEventListener('abort', onAbort);
      };
      const onReady = () => {
        cleanup();
        resolve();
      };
      const onAbort = () => {
        const index = this.waiting.indexOf(onReady);
        if (index !== -1) this.waiting.splice(index, 1);
        cleanup();
        reject(cancelled());
      };
      const deadline = setTimeout(() => {
        const index = this.waiting.indexOf(onReady);
        if (index !== -1) this.waiting.splice(index, 1);
        cleanup();
        reject(new AiPolzaError('ai_stt_busy', 429, 'Очередь распознавания переполнена.'));
      }, 60000);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      else this.waiting.push(onReady);
    });
    // The departing worker transferred its active slot; do not increment active.
    return release;
  }

  async transcribe(
    owner: string,
    raw: unknown,
    signal?: AbortSignal,
    revalidateAccess?: () => Promise<void>,
  ): Promise<{ text: string; model: string }> {
    const state = await this.runtime();
    if (!state.enabled || !state.transcription_enabled || !state.api_key_ciphertext)
      throw new AiPolzaError('ai_stt_disabled', 503, 'Голосовой ввод пока не настроен.');
    const audio = validateAudio(raw, state.max_audio_seconds);
    if (this.inFlightOwners.has(owner))
      throw new AiPolzaError('ai_stt_busy', 429, 'Предыдущая запись ещё распознаётся.');
    this.inFlightOwners.add(owner);
    let measuredModel: string | undefined;
    let sttCharge: number | undefined;
    let recognized = false;
    let release: (() => void) | undefined;
    try {
      release = await this.acquire(signal);
      if (signal?.aborted)
        throw new AiPolzaError('ai_stt_cancelled', 409, 'Распознавание отменено.');
      // Do not trust a client-supplied duration. Examine actual packet timestamps before
      // any paid dispatch or quota reservation, with no audio persisted to the filesystem.
      let measuredSeconds: number;
      try {
        measuredSeconds = await this.inspectDuration(audio.bytes, signal);
      } catch {
        if (signal?.aborted)
          throw new AiPolzaError('ai_stt_cancelled', 409, 'Распознавание отменено.');
        throw new AiPolzaError(
          'ai_stt_input_invalid',
          400,
          'Невозможно проверить длительность или формат записи.',
        );
      }
      if (
        !Number.isFinite(measuredSeconds) ||
        measuredSeconds < 0.1 ||
        measuredSeconds > state.max_audio_seconds + 1 ||
        Math.abs(measuredSeconds - audio.seconds) > 3
      )
        throw new AiPolzaError(
          'ai_stt_duration_invalid',
          400,
          'Длительность записи не соответствует разрешённому лимиту.',
        );
      if (signal?.aborted)
        throw new AiPolzaError('ai_stt_cancelled', 409, 'Распознавание отменено.');
      // School access and the selected Seat may have changed while waiting in the
      // queue or probing the file. Re-check before any potentially paid operation.
      await revalidateAccess?.();
      if (signal?.aborted)
        throw new AiPolzaError('ai_stt_cancelled', 409, 'Распознавание отменено.');
      // A corrupt/restored key must fail before quota is consumed.
      const key = this.decrypt(state);
      // Durable per-owner budget and UUID replay guard happen BEFORE any paid network request.
      const model = await this.admitTranscription(owner, audio.requestId, state.revision, signal);
      measuredModel = model;
      if (signal?.aborted)
        throw new AiPolzaError('ai_stt_cancelled', 409, 'Распознавание отменено.');
      const extension =
        audio.mime === 'audio/mp4' ? 'm4a' : audio.mime === 'audio/ogg' ? 'ogg' : 'webm';
      const body = new FormData();
      body.append(
        'file',
        new Blob([new Uint8Array(audio.bytes)], { type: audio.mime }),
        'speech.' + extension,
      );
      body.append('model', model);
      body.append('language', 'ru');
      body.append('response_format', 'json');
      let response: Response;
      try {
        response = await this.fetchImpl(POLZA_API_BASE + '/audio/transcriptions', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + key },
          body,
          redirect: 'error',
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(35000)])
            : AbortSignal.timeout(35000),
        });
      } catch {
        throw new AiPolzaError(
          'ai_stt_uncertain',
          503,
          'Ответ Polza AI неизвестен. Автоповтора нет, проверьте баланс.',
        );
      }
      if (!response.ok) {
        const code =
          response.status === 401 || response.status === 403
            ? 'ai_stt_auth'
            : response.status === 402
              ? 'ai_stt_balance'
              : response.status === 429
                ? 'ai_stt_rate'
                : 'ai_stt_upstream';
        const message =
          response.status === 402
            ? 'Недостаточно средств у провайдера.'
            : response.status === 429
              ? 'Polza AI ограничил частоту запросов.'
              : response.status === 401 || response.status === 403
                ? 'Проверьте API-ключ Polza AI.'
                : 'Polza AI не смог распознать запись.';
        throw new AiPolzaError(code, response.status === 429 ? 429 : 503, message);
      }
      const result = await readLimitedSttJson(response);
      sttCharge = transcriptionCost(result);
      if (sttCharge === undefined) {
        const id = transcriptionId(result, response.headers);
        if (id) {
          // Read only. Never retry the paid POST or match on time/model alone.
          try {
            const receipt = await this.fetchImpl(
              POLZA_API_BASE + '/history/generations?requestType=audio&status=completed&limit=20',
              {
                method: 'GET',
                headers: { authorization: 'Bearer ' + key },
                redirect: 'error',
                signal: AbortSignal.timeout(2500),
              },
            );
            if (receipt.ok)
              sttCharge = historyCharge(await readLimitedSttJson(receipt, 131072), id, model);
            else await receipt.body?.cancel();
          } catch {
            // The transcript is usable even when history is temporarily unavailable.
          }
        }
        if (sttCharge === undefined)
          console.warn(id ? 'ai_stt_price_history_missing' : 'ai_stt_price_no_reference');
      }
      const text = (result as { text?: unknown } | null)?.text;
      if (typeof text !== 'string' || text.length > 6000)
        throw new AiPolzaError('ai_stt_response_invalid', 502, 'Сервис вернул недопустимый текст.');
      recognized = true;
      return { text: text.trim(), model };
    } finally {
      release?.();
      this.inFlightOwners.delete(owner);
      if (measuredModel) {
        // Never replay paid work if accounting is unavailable.
        try {
          await this.pool.query('SELECT public.ai_polza_stt_finish($1,$2,$3,$4,$5)', [
            owner,
            audio.requestId,
            measuredModel,
            recognized,
            sttCharge ?? null,
          ]);
        } catch {
          console.warn('ai_stt_receipt_unavailable');
        }
      }
    }
  }
}
