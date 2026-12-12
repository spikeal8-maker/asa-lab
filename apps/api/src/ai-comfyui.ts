/** Administrative, bounded discovery of a private ComfyUI instance. No workflow execution. */
import { ollamaBaseUrl } from './ai-ollama.js';
import { comfyModelEnum } from './ai-image-profiles.js';

export interface ComfyUiStatus {
  readonly connected: true;
  readonly baseUrl: string;
  readonly version: string;
  readonly diffusionModels: readonly string[];
  readonly textEncoders: readonly string[];
  readonly vaeModels: readonly string[];
  readonly checkpoints: readonly string[];
  readonly nodes: readonly string[];
  /** Partial discovery is diagnostic; compatibility is decided separately for each workflow. */
  readonly catalogIssues: readonly { category: string; reason: string }[];
  readonly fluxKlein4bFound: boolean;
  readonly checkedAt: string;
  readonly devices: readonly {
    name: string;
    vramTotalBytes: number | null;
    vramFreeBytes: number | null;
  }[];
}

export class ComfyUiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly providerStatus: number | null = null,
  ) {
    super(message);
    this.name = 'ComfyUiError';
  }
}

async function privateJson(
  url: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  maxBytes = 96 * 1024,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      signal,
      headers: { accept: 'application/json' },
    });
  } catch {
    throw new ComfyUiError('ai_comfy_unreachable', 503, 'Нет соединения с ComfyUI.');
  }
  if (!response.ok || response.redirected) {
    await response.body?.cancel().catch(() => undefined);
    throw new ComfyUiError(
      'ai_comfy_unavailable',
      503,
      'Адрес не подтвердил ComfyUI. Проверьте порт: 11434 обычно используется Ollama, ComfyUI — 8188.',
      response.redirected ? null : response.status,
    );
  }
  if (!response.body) throw new ComfyUiError('ai_comfy_invalid', 503, 'Ответ ComfyUI пустой.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.length;
      if (length > maxBytes)
        throw new ComfyUiError('ai_comfy_invalid', 503, 'Каталог ComfyUI слишком большой.');
      chunks.push(item.value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const part of chunks) {
      bytes.set(part, offset);
      offset += part.length;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch (error) {
    if (error instanceof ComfyUiError) throw error;
    throw new ComfyUiError('ai_comfy_invalid', 503, 'Неверный ответ ComfyUI.');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ComfyUiError('ai_comfy_invalid', 503, 'Неверный ответ ComfyUI.');
  return value as Record<string, unknown>;
}
function modelNames(payload: unknown): readonly string[] {
  if (!Array.isArray(payload) || payload.length > 200)
    throw new ComfyUiError('ai_comfy_invalid', 503, 'Неверный список моделей ComfyUI.');
  return [
    ...new Set(
      payload.filter(
        (name): name is string =>
          typeof name === 'string' &&
          name.length > 0 &&
          name.length <= 255 &&
          !/[\p{Cc}\p{Cf}]/u.test(name),
      ),
    ),
  ];
}
const CATEGORIES = [
  { key: 'diffusionModels', route: 'diffusion_models', loader: 'UNETLoader', input: 'unet_name' },
  { key: 'textEncoders', route: 'text_encoders', loader: 'CLIPLoader', input: 'clip_name' },
  { key: 'vaeModels', route: 'vae', loader: 'VAELoader', input: 'vae_name' },
  {
    key: 'checkpoints',
    route: 'checkpoints',
    loader: 'CheckpointLoaderSimple',
    input: 'ckpt_name',
  },
] as const;
type DiscoveryResult = { value: unknown; error?: never } | { value?: never; error: ComfyUiError };

export async function discoverComfyUi(
  baseUrl = process.env['ASA_COMFYUI_BASE_URL'] ?? 'http://host.docker.internal:8188',
  fetchImpl: typeof fetch = fetch,
): Promise<ComfyUiStatus> {
  let origin: string;
  try {
    origin = ollamaBaseUrl(baseUrl);
  } catch {
    throw new ComfyUiError('ai_comfy_url_invalid', 503, 'Адрес ComfyUI не разрешён.');
  }
  const signal = AbortSignal.timeout(7000);
  const read = async (path: string, maxBytes?: number): Promise<DiscoveryResult> => {
    try {
      return { value: await privateJson(origin + path, fetchImpl, signal, maxBytes) };
    } catch (error) {
      return {
        error:
          error instanceof ComfyUiError
            ? error
            : new ComfyUiError('ai_comfy_invalid', 503, 'Неверный ответ ComfyUI.'),
      };
    }
  };
  const [systemResult, infoResult, ...modelResults] = await Promise.all([
    read('/system_stats'),
    read('/object_info', 8 * 1024 * 1024),
    ...CATEGORIES.map((category) => read('/models/' + category.route)),
  ]);
  if (systemResult!.error) throw systemResult!.error;
  const systemInfo = object(systemResult!.value);
  const rawSystem = systemInfo['system'];
  const rawVersion =
    rawSystem && typeof rawSystem === 'object' && !Array.isArray(rawSystem)
      ? (rawSystem as { comfyui_version?: unknown }).comfyui_version
      : undefined;
  const version =
    typeof rawVersion === 'string' &&
    rawVersion.trim().length > 0 &&
    rawVersion.length <= 40 &&
    !/[\p{Cc}\p{Cf}]/u.test(rawVersion)
      ? rawVersion.trim()
      : 'неизвестна';
  const catalogIssues: { category: string; reason: string }[] = [];
  let info: Record<string, unknown> = {};
  if (!infoResult!.error) {
    try {
      info = object(infoResult!.value);
      if (Object.keys(info).length > 3000)
        throw new ComfyUiError('ai_comfy_invalid', 503, 'Каталог узлов ComfyUI слишком большой.');
    } catch (error) {
      info = {};
      catalogIssues.push({
        category: 'nodes',
        reason: error instanceof Error ? error.message : 'Неверный каталог узлов.',
      });
    }
  } else catalogIssues.push({ category: 'nodes', reason: infoResult!.error.message });
  const models: Record<(typeof CATEGORIES)[number]['key'], readonly string[]> = {
    diffusionModels: [],
    textEncoders: [],
    vaeModels: [],
    checkpoints: [],
  };
  await Promise.all(
    CATEGORIES.map(async (category, index) => {
      const result = modelResults[index]!;
      try {
        if (!result.error) {
          models[category.key] = modelNames(result.value);
          return;
        }
        // Only an explicitly absent optional API route permits loader-enum fallback.
        if (result.error.providerStatus !== 404 && result.error.providerStatus !== 405)
          throw result.error;
        let definition = info[category.loader];
        if (!definition) {
          const loader = await read('/object_info/' + category.loader, 256 * 1024);
          if (loader.error) throw loader.error;
          definition = object(loader.value)[category.loader];
          if (definition) info[category.loader] = definition;
        }
        const names = comfyModelEnum(definition, category.input);
        if (!names)
          throw new ComfyUiError(
            'ai_comfy_catalog_missing',
            503,
            `Нет доступного каталога ${category.route} или enum ${category.loader}.${category.input}.`,
          );
        models[category.key] = names;
      } catch (error) {
        catalogIssues.push({
          category: category.route,
          reason: error instanceof ComfyUiError ? error.message : 'Неверный каталог моделей.',
        });
      }
    }),
  );
  const rawDevices = systemInfo['devices'];
  const devices = Array.isArray(rawDevices)
    ? rawDevices
        .slice(0, 8)
        .filter(
          (value) =>
            value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            typeof value.name === 'string' &&
            value.name.length <= 160 &&
            !/[\p{Cc}\p{Cf}]/u.test(value.name),
        )
        .map((value) => {
          const total =
            typeof value.vram_total === 'number' &&
            Number.isFinite(value.vram_total) &&
            value.vram_total > 0
              ? value.vram_total
              : null;
          return {
            name: value.name as string,
            vramTotalBytes: total,
            vramFreeBytes:
              typeof value.vram_free === 'number' &&
              Number.isFinite(value.vram_free) &&
              value.vram_free >= 0 &&
              total !== null &&
              value.vram_free <= total
                ? value.vram_free
                : null,
          };
        })
    : [];
  return {
    connected: true,
    baseUrl: origin,
    version,
    ...models,
    nodes: Object.keys(info)
      .filter((name) => /^[A-Za-z0-9_.:-]{1,100}$/.test(name))
      .sort(),
    catalogIssues: catalogIssues.sort((a, b) => a.category.localeCompare(b.category)),
    fluxKlein4bFound:
      models.diffusionModels.some((value) => /^flux-2-klein-4b-/i.test(value)) &&
      models.textEncoders.some((value) => /qwen_3_4b/i.test(value)) &&
      models.vaeModels.some((value) => /flux2[-_]vae/i.test(value)),
    checkedAt: new Date().toISOString(),
    devices,
  };
}
