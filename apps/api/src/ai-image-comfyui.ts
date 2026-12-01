import {
  aiImageDimensions,
  isAiImageSize,
  type AiImageRecipe,
  type AiImageProfileSnapshot,
  type AiImageProfileCompatibility,
  type AiImageStoredSize,
} from '@asa-lab/contracts';
import { createHash } from 'node:crypto';
import { ollamaBaseUrl } from './ai-ollama.js';
import { validateAiAttachment } from './ai-attachments/validation.js';
import {
  AiImageProfileError,
  builtinImageProfile,
  checkProfileCompatibility,
  compileProfile,
  validateProfileSnapshot,
} from './ai-image-profiles.js';

type Size = AiImageStoredSize;
type JsonObject = Record<string, unknown>;
export type ComfyImageRecovery = {
  state: 'pending' | 'running' | 'missing' | 'failed' | 'complete';
  png?: Buffer;
};
const RECIPE: AiImageRecipe = 'flux2-klein-4b-v1';
export class ComfyTransportError extends Error {
  constructor(
    readonly code: string,
    readonly uncertain = false,
  ) {
    super(code);
    this.name = 'ComfyTransportError';
  }
}
function invalid(): never {
  throw new ComfyTransportError('ai_image_provider_invalid');
}
function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as JsonObject;
}
function identity(id: string, marker: string, size: Size): void {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ||
    marker !== 'ASA_' + id.replaceAll('-', '') ||
    !(size === 512 || isAiImageSize(size))
  )
    invalid();
}
function profile(recipe: AiImageRecipe, snapshot?: AiImageProfileSnapshot): AiImageProfileSnapshot {
  const selected = snapshot ?? builtinImageProfile(recipe);
  if (!selected || selected.recipeKey !== recipe) invalid();
  return validateProfileSnapshot(selected);
}
function graph(
  prompt: string,
  size: Size,
  seed: number,
  marker: string,
  recipe: AiImageRecipe = RECIPE,
  snapshot?: AiImageProfileSnapshot,
): JsonObject {
  return compileProfile(profile(recipe, snapshot), { prompt, size, seed, marker });
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
        .join(',') +
      '}'
    );
  return JSON.stringify(value) ?? 'null';
}
function digest(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}
/** Compare a hostile history graph at the fixed API depth, without traversing arbitrary objects. */
function exactWorkflow(actual: JsonObject, expected: JsonObject): boolean {
  if (Object.keys(actual).length !== Object.keys(expected).length) return false;
  for (const [id, raw] of Object.entries(expected)) {
    if (!Object.hasOwn(actual, id)) return false;
    const wanted = object(raw),
      received = object(actual[id]);
    if (
      Object.keys(received).sort().join(',') !== 'class_type,inputs' ||
      received['class_type'] !== wanted['class_type']
    )
      return false;
    const values = object(received['inputs']),
      inputs = object(wanted['inputs']);
    if (Object.keys(values).length !== Object.keys(inputs).length) return false;
    for (const [key, value] of Object.entries(inputs)) {
      if (!Object.hasOwn(values, key)) return false;
      const found = values[key];
      if (Array.isArray(value)) {
        if (
          !Array.isArray(found) ||
          found.length !== 2 ||
          found[0] !== value[0] ||
          found[1] !== value[1]
        )
          return false;
      } else if (found !== value) return false;
    }
  }
  return true;
}
/** Immutable server receipt digest, computed before dispatch and retained after prompt deletion. */
export function imageWorkflowDigest(
  prompt: string,
  size: Size,
  seed: number,
  marker: string,
  recipe: AiImageRecipe = RECIPE,
  snapshot?: AiImageProfileSnapshot,
): string {
  return digest(graph(prompt, size, seed, marker, recipe, snapshot));
}
function validDigest(value: string): void {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) invalid();
}
async function bounded(response: Response, max: number, validationError = false): Promise<Buffer> {
  if (
    (!response.ok && !(validationError && response.status === 400)) ||
    response.redirected ||
    !response.body
  )
    invalid();
  const reader = response.body.getReader();
  const parts: Buffer[] = [];
  let length = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.byteLength;
      if (length > max) invalid();
      parts.push(Buffer.from(item.value));
    }
    return Buffer.concat(parts, length);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
/** Official validate_prompt rejection, returned before prompt_queue.put; other 400s are unknown. */
function rejectedBeforeEnqueue(value: unknown, submitted: unknown): boolean {
  try {
    const body = object(value),
      error = object(body['error']),
      nodes = object(body['node_errors']);
    const graph = object(object(submitted)['prompt']);
    if (
      Object.keys(body).sort().join(',') !== 'error,node_errors' ||
      Object.keys(error).sort().join(',') !== 'details,extra_info,message,type' ||
      error['type'] !== 'prompt_outputs_failed_validation' ||
      error['message'] !== 'Prompt outputs failed validation' ||
      typeof error['details'] !== 'string' ||
      Object.keys(object(error['extra_info'])).length !== 0 ||
      Object.keys(nodes).length < 1 ||
      Object.keys(nodes).length > 64
    )
      return false;
    for (const [nodeId, raw] of Object.entries(nodes)) {
      const node = object(raw);
      if (
        !Object.hasOwn(graph, nodeId) ||
        Object.keys(node).sort().join(',') !== 'class_type,dependent_outputs,errors' ||
        node['class_type'] !== object(graph[nodeId])['class_type'] ||
        !Array.isArray(node['errors']) ||
        !node['errors'].length ||
        node['errors'].length > 64 ||
        !Array.isArray(node['dependent_outputs']) ||
        !node['dependent_outputs'].length ||
        node['dependent_outputs'].some(
          (id) =>
            typeof id !== 'string' ||
            !Object.hasOwn(graph, id) ||
            object(graph[id])['class_type'] !== 'SaveImage',
        )
      )
        return false;
      for (const rawError of node['errors']) {
        const detail = object(rawError);
        if (
          Object.keys(detail).sort().join(',') !== 'details,extra_info,message,type' ||
          typeof detail['type'] !== 'string' ||
          !/^[a-z][a-z0-9_]{1,80}$/.test(detail['type']) ||
          typeof detail['message'] !== 'string' ||
          typeof detail['details'] !== 'string'
        )
          return false;
        object(detail['extra_info']);
      }
    }
    return true;
  } catch {
    return false;
  }
}
/** Only server configuration supplies the private origin. No retries or global controls. */
export class ComfyImageTransport {
  private readonly origin: string;
  private readonly fetchImpl: typeof fetch;
  constructor(options: { baseUrl?: string; fetchImpl?: typeof fetch } = {}) {
    try {
      this.origin = ollamaBaseUrl(
        options.baseUrl ??
          process.env['ASA_COMFYUI_BASE_URL'] ??
          'http://host.docker.internal:8188',
      );
    } catch {
      throw new ComfyTransportError('ai_image_provider_configuration');
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
  }
  private async json(path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    try {
      const response = await this.fetchImpl(this.origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        signal: signal ?? AbortSignal.timeout(7000),
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const validationError = path === '/prompt' && body !== undefined && response.status === 400;
      const value = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(
          await bounded(response, 256 * 1024, validationError),
        ),
      ) as unknown;
      if (validationError) {
        if (
          response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ===
            'application/json' &&
          rejectedBeforeEnqueue(value, body)
        )
          throw new ComfyTransportError('ai_image_dispatch_rejected');
        invalid();
      }
      return value;
    } catch (error) {
      if (error instanceof ComfyTransportError && error.code === 'ai_image_dispatch_rejected')
        throw error;
      throw new ComfyTransportError('ai_image_provider_unavailable', body !== undefined);
    }
  }
  async compatibilities(
    snapshots: readonly AiImageProfileSnapshot[],
  ): Promise<readonly AiImageProfileCompatibility[]> {
    if (snapshots.length > 100) invalid();
    if (!snapshots.length) return [];
    const selected = snapshots.map((snapshot) => {
      try {
        return validateProfileSnapshot(snapshot);
      } catch {
        return null;
      }
    });
    try {
      const signal = AbortSignal.timeout(7000);
      object(await this.json('/system_stats', undefined, signal));
      const types = [
        ...new Set(
          selected.flatMap((snapshot) =>
            snapshot
              ? Object.values(snapshot.manifest.workflow).map((node) => node.class_type)
              : [],
          ),
        ),
      ];
      const definitions: Record<string, unknown> = {};
      // One bounded catalog operation shares one deadline and at most four metadata reads.
      for (let offset = 0; offset < types.length; offset += 4) {
        await Promise.all(
          types.slice(offset, offset + 4).map(async (type) => {
            try {
              const response = object(
                await this.json('/object_info/' + encodeURIComponent(type), undefined, signal),
              );
              definitions[type] = object(response[type]);
            } catch {
              // Absence stays local to affected profiles; another model remains usable.
            }
          }),
        );
      }
      return snapshots.map((snapshot) => checkProfileCompatibility(snapshot, definitions));
    } catch (error) {
      const issue =
        error instanceof AiImageProfileError
          ? error.issue
          : {
              code: 'provider_unavailable',
              message:
                'Адрес не подтвердил ComfyUI. Проверьте сервер и порт (11434 обычно Ollama, 8188 — ComfyUI).',
              remedy: 'Проверьте доступность /system_stats из API ASA и обновите каталог.',
            };
      return snapshots.map(() => ({
        ready: false,
        reason: issue.message,
        issues: [issue],
        parameters: [],
        checkedSizes: [],
      }));
    }
  }
  async compatibility(snapshot: AiImageProfileSnapshot): Promise<AiImageProfileCompatibility> {
    return (await this.compatibilities([snapshot]))[0]!;
  }
  async readiness(
    recipe: AiImageRecipe = RECIPE,
    snapshot?: AiImageProfileSnapshot,
  ): Promise<{ ready: boolean; reason: string | null }> {
    try {
      const result = await this.compatibility(profile(recipe, snapshot));
      return { ready: result.ready, reason: result.reason };
    } catch {
      return { ready: false, reason: 'Не найден проверенный неизменяемый профиль генерации.' };
    }
  }
  async dispatch(
    providerUUID: string,
    prompt: string,
    size: Size,
    seed: number,
    marker: string,
    recipe: AiImageRecipe = RECIPE,
    snapshot?: AiImageProfileSnapshot,
  ): Promise<void> {
    identity(providerUUID, marker, size);
    if (
      typeof prompt !== 'string' ||
      prompt.length < 1 ||
      prompt.length > 4000 ||
      !Number.isSafeInteger(seed) ||
      seed < 0 ||
      seed > 0xffffffff
    )
      invalid();
    const workflow = graph(prompt, size, seed, marker, recipe, snapshot);
    // The durable caller CAS must precede this sole POST. ComfyUI does not deduplicate IDs.
    try {
      const response = object(
        await this.json('/prompt', {
          prompt_id: providerUUID,
          prompt: workflow,
          extra_data: {
            asa_image: {
              marker,
              recipe,
              digest: digest(workflow),
              ...(snapshot ? { profile_digest: snapshot.digest } : {}),
            },
          },
        }),
      );
      if (
        response['prompt_id'] !== providerUUID ||
        (response['node_errors'] && Object.keys(object(response['node_errors'])).length)
      )
        invalid();
    } catch (error) {
      if (
        error instanceof ComfyTransportError &&
        error.code === 'ai_image_dispatch_rejected' &&
        !error.uncertain
      )
        throw error;
      throw new ComfyTransportError('ai_image_dispatch_unknown', true);
    }
  }
  private owned(
    tuple: unknown,
    id: string,
    marker: string,
    size: Size,
    expectedDigest: string,
    recipe: AiImageRecipe = RECIPE,
    snapshot?: AiImageProfileSnapshot,
  ): boolean {
    if (!Array.isArray(tuple) || tuple[1] !== id) return false;
    const workflow = object(tuple[2]);
    const meta = object(object(tuple[3])['asa_image']);
    const selected = profile(recipe, snapshot);
    const promptSlot = selected.manifest.slots.prompt[0]!;
    const seedSlot = selected.manifest.slots.seed[0]!;
    const prompt = object(object(workflow[promptSlot.nodeId])['inputs'])[promptSlot.input];
    const seed = object(object(workflow[seedSlot.nodeId])['inputs'])[seedSlot.input];
    if (
      typeof prompt !== 'string' ||
      prompt.length < 1 ||
      prompt.length > 4000 ||
      typeof seed !== 'number' ||
      !Number.isSafeInteger(seed) ||
      seed < 0 ||
      seed > 0xffffffff
    )
      return false;
    const expected = graph(prompt, size, seed, marker, recipe, snapshot);
    return (
      meta['marker'] === marker &&
      meta['recipe'] === recipe &&
      meta['digest'] === expectedDigest &&
      (!snapshot || meta['profile_digest'] === snapshot.digest) &&
      digest(expected) === expectedDigest &&
      exactWorkflow(workflow, expected)
    );
  }
  private async queue(
    id: string,
    marker: string,
    size: Size,
    expectedDigest: string,
    recipe: AiImageRecipe = RECIPE,
    snapshot?: AiImageProfileSnapshot,
  ): Promise<'pending' | 'running' | 'missing'> {
    const queue = object(await this.json('/queue'));
    for (const [key, state] of [
      ['queue_running', 'running'],
      ['queue_pending', 'pending'],
    ] as const) {
      const entries = queue[key];
      if (!Array.isArray(entries) || entries.length > 2000) invalid();
      for (const entry of entries) {
        if (Array.isArray(entry) && entry[1] === id) {
          if (!this.owned(entry, id, marker, size, expectedDigest, recipe, snapshot)) invalid();
          return state;
        }
      }
    }
    return 'missing';
  }
  async recover(
    id: string,
    marker: string,
    size: Size,
    expectedDigest: string,
    recipe: AiImageRecipe = RECIPE,
    snapshot?: AiImageProfileSnapshot,
  ): Promise<ComfyImageRecovery> {
    identity(id, marker, size);
    validDigest(expectedDigest);
    const history = object(await this.json('/history/' + id));
    if (!Object.hasOwn(history, id))
      return { state: await this.queue(id, marker, size, expectedDigest, recipe, snapshot) };
    const entry = object(history[id]);
    if (!this.owned(entry['prompt'], id, marker, size, expectedDigest, recipe, snapshot)) invalid();
    const status = object(entry['status']);
    if (status['status_str'] === 'error') return { state: 'failed' };
    if (status['completed'] !== true || status['status_str'] !== 'success')
      return { state: 'running' };
    const outputNode = profile(recipe, snapshot).manifest.outputNode;
    const images = object(object(entry['outputs'])[outputNode])['images'];
    if (!Array.isArray(images) || images.length !== 1) invalid();
    const image = object(images[0]);
    const filename = image['filename'];
    if (
      typeof filename !== 'string' ||
      !new RegExp('^' + marker + '_[0-9]{5,}_[.]png$').test(filename) ||
      filename.length > 150 ||
      image['subfolder'] !== '' ||
      image['type'] !== 'output'
    )
      invalid();
    let png: Buffer;
    try {
      const response = await this.fetchImpl(
        this.origin +
          '/view?' +
          new URLSearchParams({ filename, subfolder: '', type: 'output' }).toString(),
        { redirect: 'error', signal: AbortSignal.timeout(15000), headers: { accept: 'image/png' } },
      );
      png = await bounded(response, 8 * 1024 * 1024);
      const validated = validateAiAttachment(png, 'result.png');
      const dimensions = aiImageDimensions(size);
      if (validated.width !== dimensions.width || validated.height !== dimensions.height) invalid();
      const chunks = [png.subarray(0, 8)];
      for (let offset = 8; offset < png.length;) {
        const end = offset + 12 + png.readUInt32BE(offset);
        if (!['tEXt', 'zTXt', 'iTXt'].includes(png.toString('ascii', offset + 4, offset + 8)))
          chunks.push(png.subarray(offset, end));
        offset = end;
      }
      png = Buffer.concat(chunks);
    } catch {
      throw new ComfyTransportError('ai_image_output_invalid');
    }
    return { state: 'complete', png };
  }
  async cancelPending(
    id: string,
    marker: string,
    size: Size,
    expectedDigest: string,
    recipe: AiImageRecipe = RECIPE,
    snapshot?: AiImageProfileSnapshot,
  ): Promise<boolean> {
    identity(id, marker, size);
    validDigest(expectedDigest);
    if ((await this.queue(id, marker, size, expectedDigest, recipe, snapshot)) !== 'pending')
      return false;
    // /queue delete targets only this caller-owned ID; never interrupt running work.
    await this.json('/queue', { delete: [id] });
    return (await this.queue(id, marker, size, expectedDigest, recipe, snapshot)) === 'missing';
  }
}
