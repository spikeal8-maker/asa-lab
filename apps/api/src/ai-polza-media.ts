import { polzaReceipt } from './ai-polza-prices.js';
import { providerTokenCount } from './ai-provider-usage.js';
import { publicWebUrl } from './ai-web-search-provider.js';
import type { PolzaModel } from './ai-polza-catalog.js';

export const mediaKinds = ['image', 'video', '3d', 'audio'] as const;
export type MediaKind = (typeof mediaKinds)[number];
type Setting = string | number | boolean;
const fields = {
  aspect_ratio: 'Пропорции',
  resolution: 'Разрешение',
  image_resolution: 'Разрешение',
  size: 'Размер',
  duration: 'Длительность',
  generate_audio: 'Звук',
  sound: 'Звук',
  quality: 'Качество',
  output_format: 'Формат',
  geometry_quality: 'Детализация',
  texture_quality: 'Текстуры',
  topology: 'Сетка',
  texture: 'Текстура',
  should_texture: 'Текстура',
  pbr: 'PBR',
  enable_pbr: 'PBR',
  voice: 'Голос',
  instrumental: 'Без вокала',
  soundLoop: 'Зациклить',
  response_format: 'Формат звука',
};
type Option = {
  key: string;
  label: string;
  values: Setting[];
  initial?: Setting;
  labels?: string[];
};
function choice(key: keyof typeof fields, p: Record<string, unknown>): Option | undefined {
  const numeric = p.type === 'number' || p.type === 'integer';
  const min = Number(p.min),
    max = Number(p.max);
  const raw = Array.isArray(p.values)
    ? p.values
    : typeof p.default === 'boolean' || p.type === 'boolean'
      ? [false, true]
      : key === 'duration' &&
          (numeric || (typeof p.default === 'string' && /^\d+$/.test(p.default))) &&
          Number.isInteger(min) &&
          Number.isInteger(max) &&
          min > 0 &&
          max >= min &&
          max <= 60
        ? Array.from({ length: max - min + 1 }, (_, i) => (numeric ? min + i : String(min + i)))
        : [];
  const values: Setting[] = [];
  for (const item of raw.slice(0, 100)) {
    const v = numeric && typeof item === 'string' ? Number(item) : item;
    if (
      ((typeof v === 'string' && /^[\p{L}\p{N}_.: +/×-]{1,64}$/u.test(v)) ||
        (typeof v === 'number' && Number.isFinite(v)) ||
        typeof v === 'boolean') &&
      !values.includes(v)
    )
      values.push(v);
  }
  if (!values.length) return;
  const initial = values.find((v) => String(v) === String(p.default));
  const labels = values.map((v) => record(p.value_labels)[String(v)]);
  return {
    key,
    label: fields[key],
    values,
    ...(initial !== undefined ? { initial } : {}),
    ...(labels.every((v): v is string => typeof v === 'string' && v.length <= 64)
      ? { labels }
      : {}),
  };
}
export type MediaProfile = {
  options?: Option[];
  speech?: boolean;
  images?: boolean;
  source: 'prompt' | 'image_url' | 'input_image_url';
  limit: number;
  defaults: Record<string, string | number | boolean>;
};
export class MediaError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
/** Never forward arbitrary provider fields, webhook addresses or credentials. */
export function mediaProfile(
  kind: string,
  raw: unknown,
  inputs: unknown[],
  endpoints: unknown[],
  speech = false,
): MediaProfile | undefined {
  if (!mediaKinds.some((k) => k === kind) || !endpoints.includes('/api/v1/media')) return;
  const params = record(raw);
  const source =
    kind === '3d' &&
    inputs.includes('image') &&
    (!params.prompt ||
      record(params.image_url).required === true ||
      record(params.input_image_url).required === true)
      ? params.image_url
        ? 'image_url'
        : params.input_image_url
          ? 'input_image_url'
          : undefined
      : (inputs.includes('text') || inputs.length === 0) && params.prompt
        ? 'prompt'
        : undefined;
  if (!source) return;
  const options: Option[] = [];
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    const option = choice(key, record(params[key]));
    if (option) options.push(option);
  }
  const defaults: MediaProfile['defaults'] = {};
  for (const [name, val] of Object.entries(params)) {
    const p = record(val);
    if (name === source || p.required !== true) continue;
    if (!Object.hasOwn(fields, name) && !['n', 'mode', 'enable_safety_checker'].includes(name))
      return;
    const d = p.default;
    if (
      (typeof d === 'string' && d.length <= 64) ||
      (typeof d === 'number' && Number.isFinite(d)) ||
      typeof d === 'boolean'
    )
      defaults[name] = d;
    else return;
  }
  const max = Number(record(params.prompt).max_length);
  return {
    source,
    limit: Number.isSafeInteger(max) && max > 0 ? Math.min(max, 3000) : 3000,
    defaults,
    ...(speech ? { speech: true } : {}),
    ...(source === 'prompt' &&
    (inputs.includes('image') || inputs.length === 0) &&
    params.images &&
    (record(params.images).type === 'array' || Number(record(params.images).max) > 0)
      ? { images: true }
      : {}),
    options,
  };
}
export function mediaSettings(profile: MediaProfile, raw: unknown) {
  const result: Record<string, Setting> = {};
  if (raw === undefined) return result;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new MediaError('media_settings', 400, 'Проверьте настройки генерации.');
  for (const [key, value] of Object.entries(raw)) {
    const field = profile.options?.find((o) => o.key === key);
    const allowed = field?.values.find((v) => v === value);
    if (!Object.hasOwn(fields, key) || allowed === undefined)
      throw new MediaError(
        'media_settings',
        400,
        'Параметр недоступен для этой модели. Обновите список.',
      );
    result[key] = allowed;
  }
  return result;
}
export function mediaRequest(
  model: PolzaModel,
  prompt: string,
  reference?: string,
  settings?: unknown,
) {
  const p = model.media;
  if (
    !p ||
    !mediaKinds.some((k) => k === model.kind) ||
    model.id !== 'polza/' + model.upstream ||
    !model.active ||
    !model.selected
  )
    throw new MediaError('media_unavailable', 409, 'Модель отключена. Обновите список.');
  if (p.source === 'prompt') {
    if (
      (reference !== undefined && (!p.images || !publicWebUrl(reference))) ||
      !prompt.trim() ||
      prompt.length > p.limit
    )
      throw new MediaError('media_prompt', 400, 'Укажите описание до ' + p.limit + ' символов.');
  } else if (prompt || !reference || !publicWebUrl(reference))
    throw new MediaError(
      'media_reference',
      400,
      'Для этой модели нужно готовое изображение из текущего чата.',
    );
  // Some speech backends otherwise substitute a voice from another model family.
  const voice = p.speech ? p.options?.find((o) => o.key === 'voice') : undefined;
  const initialVoice = voice?.initial ?? voice?.values[0];
  return {
    model: model.upstream,
    async: !p.speech,
    input: {
      ...(initialVoice !== undefined ? { voice: initialVoice } : {}),
      ...p.defaults,
      ...mediaSettings(p, settings),
      ...(p.images && reference ? { images: [reference] } : {}),
      [p.source]: p.source === 'prompt' ? prompt : reference,
    },
  };
}
const maxRecording = 8 * 1024 * 1024;
export function soundMime(bytes: Buffer) {
  const tag = bytes.subarray(0, 4).toString('ascii');
  if (tag === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE') return 'audio/wav';
  if (tag === 'OggS') return 'audio/ogg';
  if (tag === 'fLaC') return 'audio/flac';
  if (tag.startsWith('ID3') || (bytes[0] === 255 && ((bytes[1] ?? 0) & 224) === 224))
    return 'audio/mpeg';
  return undefined;
}
export type MediaOutcome = {
  costRub?: number;
  inputTokens?: number;
  outputTokens?: number;
  recording?: Buffer;
  status: 'processing' | 'completed' | 'failed' | 'unknown';
  remoteId?: string;
  url?: string;
  preview?: string;
  reason?: string;
};
const opaque = /^[A-Za-z0-9][A-Za-z0-9_-]{0,191}$/;
export function mediaResult(raw: unknown, kind: MediaKind, expected?: string): MediaOutcome {
  const item = record(raw);
  const id = typeof item.id === 'string' && opaque.test(item.id) ? item.id : undefined;
  if (expected && item.id !== undefined && id !== expected) throw new Error('MEDIA_RESPONSE_ID');
  const usage = record(item.usage);
  const inputTokens = providerTokenCount(usage.input_tokens),
    outputTokens = providerTokenCount(usage.output_tokens);
  const receipt = {
    ...polzaReceipt(item),
    ...(inputTokens !== null ? { inputTokens } : {}),
    ...(outputTokens !== null ? { outputTokens } : {}),
  };
  if (['failed', 'cancelled', 'canceled', 'error'].includes(String(item.status)))
    return { ...receipt, status: 'failed', reason: 'Модель не завершила генерацию.' };
  const data = record(Array.isArray(item.data) ? item.data[0] : item.data);
  if (
    kind === 'audio' &&
    (item.status === 'completed' || item.status === 'success' || item.status === undefined)
  ) {
    const encoded = data.b64_json ?? data.b64Json ?? data.audio;
    if (
      typeof encoded === 'string' &&
      encoded.length <= Math.ceil(maxRecording / 3) * 4 &&
      data.type === 'audio'
    ) {
      const recording = Buffer.from(encoded, 'base64');
      if (
        recording.length <= maxRecording &&
        soundMime(recording) &&
        recording.toString('base64') === encoded
      )
        return { ...receipt, status: 'completed', recording };
    }
  }
  const output = record(data.output);
  const file = record(data.model_file);
  const url = [
    ...(kind === '3d'
      ? [
          data.model_url,
          data.glb_url,
          file.url,
          output.model_url,
          record(data.model).url,
          data.model_file,
        ]
      : []),
    ...(kind === 'audio'
      ? [
          data.audio_url,
          record(data.audio).url,
          output.audio_url,
          record(Array.isArray(data.tracks) ? data.tracks[0] : null).audio_url,
        ]
      : []),
    data.url,
    output.url,
    typeof item.data === 'string' ? item.data : undefined,
  ]
    .map(publicWebUrl)
    .find(Boolean);
  if (
    url &&
    (item.status === 'completed' || item.status === 'success' || item.status === undefined)
  ) {
    const preview = publicWebUrl(
      data.preview_url ?? data.thumbnail_url ?? record(data.preview).url,
    );
    return { ...receipt, status: 'completed', url, ...(preview ? { preview } : {}) };
  }
  if (
    (expected || id) &&
    ['pending', 'queued', 'processing', 'running', 'in_progress', undefined].includes(
      item.status as string | undefined,
    )
  )
    return { ...receipt, status: 'processing', remoteId: (expected || id)! };
  throw new Error('MEDIA_RESPONSE_INVALID');
}
export async function mediaCall(
  transport: typeof fetch,
  key: string,
  kind: MediaKind,
  request: ReturnType<typeof mediaRequest> | string,
): Promise<MediaOutcome> {
  const poll = typeof request === 'string';
  if (poll && !opaque.test(request)) throw new Error('MEDIA_INVALID_ID');
  const res = await transport('https://polza.ai/api/v1/media' + (poll ? '/' + request : ''), {
    method: poll ? 'GET' : 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(poll ? 15000 : 45000),
    headers: {
      authorization: 'Bearer ' + key,
      accept: 'application/json',
      'content-type': 'application/json',
    },
    ...(!poll ? { body: JSON.stringify(request) } : {}),
  });
  // Speech responses can contain three aliases of the same base64 recording.
  const max = kind === 'audio' ? 4 * maxRecording + 256 * 1024 : 256 * 1024;
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    if (poll && res.status !== 410) throw new Error('MEDIA_POLL_RETRY');
    if (res.status === 503 && kind === 'audio' && !poll)
      return {
        status: 'failed',
        reason: 'Модель звука временно недоступна. Выберите другую модель или попробуйте позже.',
      };
    if (res.status >= 500 || res.status === 408) throw new Error('MEDIA_DISPATCH_UNKNOWN');
    return {
      status: 'failed',
      reason:
        res.status === 402
          ? 'Исчерпан лимит генерации.'
          : res.status === 429
            ? 'Слишком много запросов. Попробуйте позже.'
            : res.status === 401 || res.status === 403
              ? 'Модель недоступна. Обратитесь к администратору.'
              : res.status === 410
                ? 'Срок хранения результата истёк.'
                : 'Модель отклонила запрос. Проверьте модель и параметры.',
    };
  }
  if (!res.body) throw new Error('MEDIA_EMPTY');
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw new Error('MEDIA_TOO_LARGE');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return mediaResult(
    JSON.parse(Buffer.concat(chunks).toString('utf8')),
    kind,
    poll ? request : undefined,
  );
}
