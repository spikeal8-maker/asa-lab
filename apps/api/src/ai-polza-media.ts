import { publicWebUrl } from './ai-web-search-provider.js';
import type { PolzaModel } from './ai-polza-catalog.js';

export const mediaKinds = ['image', 'video', '3d'] as const;
export type MediaKind = (typeof mediaKinds)[number];
export type MediaProfile = {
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
      : inputs.includes('text') && params.prompt
        ? 'prompt'
        : undefined;
  if (!source) return;
  const defaults: MediaProfile['defaults'] = {};
  for (const [name, val] of Object.entries(params)) {
    const p = record(val);
    if (name === source || p.required !== true) continue;
    if (
      ![
        'duration',
        'aspect_ratio',
        'resolution',
        'image_resolution',
        'size',
        'n',
        'mode',
        'generate_audio',
        'output_format',
        'enable_safety_checker',
      ].includes(name)
    )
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
  };
}
export function mediaRequest(model: PolzaModel, prompt: string, reference?: string) {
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
    if (reference || !prompt.trim() || prompt.length > p.limit)
      throw new MediaError('media_prompt', 400, 'Укажите описание до ' + p.limit + ' символов.');
  } else if (prompt || !reference || !publicWebUrl(reference))
    throw new MediaError(
      'media_reference',
      400,
      'Для этой модели нужно готовое изображение из текущего чата.',
    );
  return {
    model: model.upstream,
    async: true,
    input: { ...p.defaults, [p.source]: p.source === 'prompt' ? prompt : reference },
  };
}
export type MediaOutcome = {
  status: 'processing' | 'completed' | 'failed';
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
  if (['failed', 'cancelled', 'canceled', 'error'].includes(String(item.status)))
    return { status: 'failed', reason: 'Провайдер не завершил генерацию.' };
  const data = record(Array.isArray(item.data) ? item.data[0] : item.data);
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
    return { status: 'completed', url, ...(preview ? { preview } : {}) };
  }
  if (
    (expected || id) &&
    ['pending', 'queued', 'processing', 'running', 'in_progress', undefined].includes(
      item.status as string | undefined,
    )
  )
    return { status: 'processing', remoteId: (expected || id)! };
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
  const max = 256 * 1024;
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    if (poll && res.status !== 410) throw new Error('MEDIA_POLL_RETRY');
    if (res.status >= 500 || res.status === 408) throw new Error('MEDIA_DISPATCH_UNKNOWN');
    return {
      status: 'failed',
      reason:
        res.status === 402
          ? 'Недостаточно средств или исчерпан лимит Polza.'
          : res.status === 429
            ? 'Слишком много запросов к Polza.'
            : res.status === 401 || res.status === 403
              ? 'Проверьте доступ к Polza в админке.'
              : res.status === 410
                ? 'Срок хранения результата истёк.'
                : 'Polza отклонила запрос. Проверьте модель и параметры.',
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
