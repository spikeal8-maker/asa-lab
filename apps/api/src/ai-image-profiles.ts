import {
  AI_IMAGE_LEGACY_RECIPES,
  AI_IMAGE_PRESETS,
  aiImageDimensions,
  isAiImageSize,
  type AiComfyWorkflow,
  type AiComfyWorkflowInput,
  type AiImageProfileCompatibility,
  type AiImageProfileDefaults,
  type AiImageProfileIssue,
  type AiImageProfileManifest,
  type AiImageProfileModelBinding,
  type AiImageProfileParameter,
  type AiImageProfileSlot,
  type AiImageProfileSlots,
  type AiImageProfileSnapshot,
  type AiImageRecipe,
  type AiImageStoredSize,
} from '@asa-lab/contracts';
import { createHash } from 'node:crypto';

type ObjectValue = Record<string, unknown>;
type MutableWorkflow = Record<
  string,
  { class_type: string; inputs: Record<string, AiComfyWorkflowInput> }
>;
type PortType =
  | 'MODEL'
  | 'CLIP'
  | 'VAE'
  | 'CONDITIONING'
  | 'LATENT'
  | 'NOISE'
  | 'GUIDER'
  | 'SAMPLER'
  | 'SIGMAS'
  | 'IMAGE';
type FieldType =
  | PortType
  | 'INT'
  | 'FLOAT'
  | 'STRING'
  | 'ENUM'
  | 'checkpoint'
  | 'diffusion'
  | 'text_encoder'
  | 'vae';
interface NativeOperation {
  readonly inputs: Readonly<Record<string, FieldType>>;
  readonly outputs: readonly PortType[];
}

/** An execution allowlist, never derived from untrusted object_info or an imported graph. */
const NATIVE_OPERATIONS: Readonly<Record<string, NativeOperation>> = {
  CheckpointLoaderSimple: {
    inputs: { ckpt_name: 'checkpoint' },
    outputs: ['MODEL', 'CLIP', 'VAE'],
  },
  UNETLoader: { inputs: { unet_name: 'diffusion', weight_dtype: 'ENUM' }, outputs: ['MODEL'] },
  CLIPLoader: {
    inputs: { clip_name: 'text_encoder', type: 'ENUM', device: 'ENUM' },
    outputs: ['CLIP'],
  },
  DualCLIPLoader: {
    inputs: {
      clip_name1: 'text_encoder',
      clip_name2: 'text_encoder',
      type: 'ENUM',
      device: 'ENUM',
    },
    outputs: ['CLIP'],
  },
  VAELoader: { inputs: { vae_name: 'vae' }, outputs: ['VAE'] },
  CLIPTextEncode: { inputs: { text: 'STRING', clip: 'CLIP' }, outputs: ['CONDITIONING'] },
  ConditioningCombine: {
    inputs: { conditioning_1: 'CONDITIONING', conditioning_2: 'CONDITIONING' },
    outputs: ['CONDITIONING'],
  },
  ConditioningZeroOut: { inputs: { conditioning: 'CONDITIONING' }, outputs: ['CONDITIONING'] },
  FluxGuidance: {
    inputs: { conditioning: 'CONDITIONING', guidance: 'FLOAT' },
    outputs: ['CONDITIONING'],
  },
  BasicGuider: { inputs: { model: 'MODEL', conditioning: 'CONDITIONING' }, outputs: ['GUIDER'] },
  CFGGuider: {
    inputs: { model: 'MODEL', positive: 'CONDITIONING', negative: 'CONDITIONING', cfg: 'FLOAT' },
    outputs: ['GUIDER'],
  },
  EmptyLatentImage: {
    inputs: { width: 'INT', height: 'INT', batch_size: 'INT' },
    outputs: ['LATENT'],
  },
  EmptySD3LatentImage: {
    inputs: { width: 'INT', height: 'INT', batch_size: 'INT' },
    outputs: ['LATENT'],
  },
  EmptyFlux2LatentImage: {
    inputs: { width: 'INT', height: 'INT', batch_size: 'INT' },
    outputs: ['LATENT'],
  },
  RandomNoise: { inputs: { noise_seed: 'INT' }, outputs: ['NOISE'] },
  Flux2Scheduler: { inputs: { steps: 'INT', width: 'INT', height: 'INT' }, outputs: ['SIGMAS'] },
  BasicScheduler: {
    inputs: { model: 'MODEL', scheduler: 'ENUM', steps: 'INT', denoise: 'FLOAT' },
    outputs: ['SIGMAS'],
  },
  KSamplerSelect: { inputs: { sampler_name: 'ENUM' }, outputs: ['SAMPLER'] },
  SamplerCustomAdvanced: {
    inputs: {
      noise: 'NOISE',
      guider: 'GUIDER',
      sampler: 'SAMPLER',
      sigmas: 'SIGMAS',
      latent_image: 'LATENT',
    },
    outputs: ['LATENT', 'LATENT'],
  },
  KSampler: {
    inputs: {
      model: 'MODEL',
      positive: 'CONDITIONING',
      negative: 'CONDITIONING',
      latent_image: 'LATENT',
      seed: 'INT',
      steps: 'INT',
      cfg: 'FLOAT',
      sampler_name: 'ENUM',
      scheduler: 'ENUM',
      denoise: 'FLOAT',
    },
    outputs: ['LATENT'],
  },
  ModelSamplingAuraFlow: {
    inputs: { model: 'MODEL', shift: 'FLOAT', sampling: 'ENUM' },
    outputs: ['MODEL'],
  },
  ModelSamplingSD3: { inputs: { model: 'MODEL', shift: 'FLOAT' }, outputs: ['MODEL'] },
  ModelSamplingFlux: {
    inputs: {
      model: 'MODEL',
      max_shift: 'FLOAT',
      base_shift: 'FLOAT',
      width: 'INT',
      height: 'INT',
    },
    outputs: ['MODEL'],
  },
  VAEDecode: { inputs: { samples: 'LATENT', vae: 'VAE' }, outputs: ['IMAGE'] },
  SaveImage: { inputs: { images: 'IMAGE', filename_prefix: 'STRING' }, outputs: [] },
};
const MODEL_ROLES = new Set<FieldType>(['checkpoint', 'diffusion', 'text_encoder', 'vae']);
const SCALARS = new Set<FieldType>(['INT', 'FLOAT', 'STRING', 'ENUM', ...MODEL_ROLES]);
const ID = /^[a-z][a-z0-9.-]{1,47}$/;
const NODE_ID = /^[A-Za-z0-9_-]{1,40}$/;
const RUNTIME_SLOTS = ['prompt', 'seed', 'width', 'height', 'filenamePrefix'] as const;
const PARAMETER_SLOTS = ['negativePrompt', 'steps', 'cfg', 'sampler', 'scheduler'] as const;
const ALL_SLOTS = [...RUNTIME_SLOTS, ...PARAMETER_SLOTS] as const;
type SlotName = (typeof ALL_SLOTS)[number];
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export class AiImageProfileError extends Error {
  readonly code = 'ai_image_profile_invalid';
  constructor(readonly issue: AiImageProfileIssue) {
    super(issue.message);
    this.name = 'AiImageProfileError';
  }
}
function fail(code: string, message: string, remedy: string, slot?: AiImageProfileSlot): never {
  throw new AiImageProfileError({
    code,
    message,
    remedy,
    ...(slot ? { nodeId: slot.nodeId, input: slot.input } : {}),
  });
}
function object(value: unknown, label: string): ObjectValue {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    fail(
      'profile_shape',
      `Неверный объект: ${label}.`,
      'Используйте JSON профиля ASA с workflow в формате API.',
    );
  return value as ObjectValue;
}
function keys(value: ObjectValue, allowed: readonly string[], label: string): void {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    fail(
      'profile_field',
      `Неизвестное поле в ${label}.`,
      'Удалите неподдерживаемые поля; произвольные команды и расширения не исполняются.',
    );
}
function bounded(value: unknown): void {
  let count = 0;
  const seen = new Set<object>();
  const walk = (item: unknown, depth: number): void => {
    if (++count > 6000 || depth > 16)
      fail(
        'profile_limit',
        'Профиль слишком сложный.',
        'Используйте не более 64 узлов и 256 КиБ JSON.',
      );
    if (typeof item === 'number' && !Number.isFinite(item))
      fail(
        'profile_number',
        'Числовое значение не является конечным.',
        'Используйте обычные конечные числа.',
      );
    if (
      typeof item === 'string' &&
      (item.length > 8000 ||
        Array.from(item).some((character) => {
          const code = character.charCodeAt(0);
          return (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127;
        }))
    )
      fail(
        'profile_string',
        'Недопустимая строка в профиле.',
        'Удалите управляющие символы и сократите строку.',
      );
    if (item && typeof item === 'object') {
      if (seen.has(item))
        fail(
          'profile_cycle',
          'JSON содержит цикл.',
          'Импортируйте обычный JSON без ссылок на объекты.',
        );
      seen.add(item);
      for (const [key, child] of Object.entries(item)) {
        if (FORBIDDEN_KEYS.has(key))
          fail(
            'profile_key',
            'Недопустимое имя поля.',
            'Используйте обычные имена полей API workflow.',
          );
        walk(child, depth + 1);
      }
      seen.delete(item);
    } else if (!['string', 'number', 'boolean'].includes(typeof item) && item !== null)
      fail(
        'profile_value',
        'Профиль содержит значение вне JSON.',
        'Импортируйте JSON без функций и исполняемого кода.',
      );
  };
  walk(value, 0);
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > 256 * 1024)
    fail(
      'profile_limit',
      'Профиль превышает 256 КиБ.',
      'Сократите workflow и удалите графические данные редактора.',
    );
}
function text(value: unknown, limit: number, label: string, empty = false): string {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    (!empty && !value.trim()) ||
    /[\p{Cc}\p{Cf}]/u.test(value)
  )
    fail(
      'profile_string',
      `Неверное поле ${label}.`,
      'Укажите короткое текстовое значение без управляющих символов.',
    );
  return value;
}
export function isSafeModelFilename(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 255 ||
    /[\p{Cc}\p{Cf}:%]/u.test(value) ||
    /^[\\/]/.test(value)
  )
    return false;
  const parts = value.replaceAll('\\', '/').split('/');
  return (
    parts.every((part) => !!part && part !== '.' && part !== '..' && part.trim() === part) &&
    /[.]safetensors$/i.test(value)
  );
}
/** Stable UTF-8 representation shared with the SQL canonical_definition digest boundary. */
export function canonicalImageValue(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalImageValue).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => JSON.stringify(key) + ':' + canonicalImageValue(item))
        .join(',') +
      '}'
    );
  return JSON.stringify(value) ?? 'null';
}
function numberBounds(key: string): { min: number; max: number } {
  if (key === 'seed' || key === 'noise_seed') return { min: 0, max: 0xffffffff };
  if (key === 'steps') return { min: 1, max: 100 };
  if (key === 'width' || key === 'height') return { min: 64, max: 2048 };
  if (key === 'batch_size') return { min: 1, max: 1 };
  if (key === 'cfg' || key === 'guidance') return { min: 0, max: 30 };
  if (key === 'denoise') return { min: 0, max: 1 };
  return { min: 0, max: 100 };
}
function scalar(
  value: unknown,
  type: FieldType,
  nodeId: string,
  input: string,
): AiComfyWorkflowInput {
  const slot = { nodeId, input };
  if (type === 'INT' || type === 'FLOAT') {
    const range = numberBounds(input);
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      (type === 'INT' && !Number.isSafeInteger(value)) ||
      value < range.min ||
      value > range.max
    )
      fail(
        'profile_range',
        `Недопустимое значение ${nodeId}.${input}.`,
        `Разрешён диапазон ${range.min}–${range.max}; batch всегда равен 1.`,
        slot,
      );
    return value;
  }
  if (typeof value !== 'string' || value.length > (input === 'text' ? 4000 : 255))
    fail(
      'profile_scalar',
      `Неверное значение ${nodeId}.${input}.`,
      'Используйте скалярное значение, соответствующее входу узла.',
      slot,
    );
  if (MODEL_ROLES.has(type) && !isSafeModelFilename(value))
    fail(
      'profile_model_path',
      `Недопустимое имя модели в ${nodeId}.${input}.`,
      'Выберите относительное имя установленного safetensors-файла без обхода каталогов.',
      slot,
    );
  return value;
}
function slotInput(
  name: SlotName,
  node: { class_type: string; inputs: Record<string, AiComfyWorkflowInput> },
  input: string,
): boolean {
  if (name === 'prompt' || name === 'negativePrompt')
    return node.class_type === 'CLIPTextEncode' && input === 'text';
  if (name === 'seed')
    return (
      (input === 'seed' && node.class_type === 'KSampler') ||
      (input === 'noise_seed' && node.class_type === 'RandomNoise')
    );
  if (name === 'filenamePrefix')
    return node.class_type === 'SaveImage' && input === 'filename_prefix';
  if (name === 'sampler') return input === 'sampler_name';
  return input === name;
}

/** Validates the whole executable DAG and removes every runtime prompt/seed/output prefix. */
export function validateImportedManifest(raw: unknown): AiImageProfileManifest {
  bounded(raw);
  const p = object(raw, 'profile');
  keys(
    p,
    [
      'schemaVersion',
      'id',
      'version',
      'name',
      'architecture',
      'workflow',
      'slots',
      'models',
      'defaults',
      'sizes',
      'outputNode',
      'requestId',
      'registryVersion',
    ],
    'profile',
  );
  if (
    p['schemaVersion'] !== 1 ||
    typeof p['id'] !== 'string' ||
    !ID.test(p['id']) ||
    !Number.isSafeInteger(p['version']) ||
    Number(p['version']) < 1 ||
    Number(p['version']) > 999_999
  )
    fail(
      'profile_identity',
      'Неверный идентификатор или версия профиля.',
      'Укажите schemaVersion=1, короткий id латиницей и положительную целую version.',
    );
  const name = text(p['name'], 120, 'name');
  const architecture = text(p['architecture'], 60, 'architecture');
  if (
    !Array.isArray(p['sizes']) ||
    !p['sizes'].length ||
    p['sizes'].length > AI_IMAGE_PRESETS.length ||
    p['sizes'].some((size) => !isAiImageSize(size)) ||
    new Set(p['sizes']).size !== p['sizes'].length
  )
    fail(
      'profile_sizes',
      'Неверные размеры профиля.',
      'Выберите непустое подмножество стандартных размеров ASA.',
    );
  const sizes = p['sizes'] as AiImageProfileManifest['sizes'];
  const source = object(p['workflow'], 'workflow');
  if ('nodes' in source || 'links' in source)
    fail(
      'profile_editor_workflow',
      'Нужен workflow в формате ComfyUI API.',
      'В ComfyUI экспортируйте API workflow; JSON редактора с nodes/links не исполняется.',
    );
  const entries = Object.entries(source);
  if (!entries.length || entries.length > 64)
    fail(
      'profile_node_limit',
      'Разрешено от 1 до 64 узлов.',
      'Сократите workflow до одной генерации и одного SaveImage.',
    );
  const workflow: MutableWorkflow = {};
  let edges = 0;
  for (const [nodeId, value] of entries) {
    if (!NODE_ID.test(nodeId))
      fail(
        'profile_node_id',
        'Неверный идентификатор узла.',
        'Используйте короткие идентификаторы узлов API.',
      );
    const node = object(value, `workflow.${nodeId}`);
    keys(node, ['class_type', 'inputs', '_meta'], `workflow.${nodeId}`);
    const type = node['class_type'];
    if (typeof type !== 'string' || !Object.hasOwn(NATIVE_OPERATIONS, type))
      fail(
        'profile_node_unsupported',
        `Узел ${String(type).slice(0, 100)} не разрешён.`,
        'Используйте проверенные native-узлы загрузки safetensors, text-to-image, sampling и SaveImage. Custom nodes, код, сеть и произвольные файлы запрещены.',
      );
    const operation = NATIVE_OPERATIONS[type]!;
    const inputs = object(node['inputs'], `${nodeId}.inputs`);
    if (Object.keys(inputs).length > 24)
      fail(
        'profile_input_limit',
        'Слишком много входов узла.',
        'Оставьте только входы native workflow.',
      );
    const parsed: Record<string, AiComfyWorkflowInput> = {};
    for (const [input, value] of Object.entries(inputs)) {
      const rule = operation.inputs[input];
      if (!Object.hasOwn(operation.inputs, input) || !rule)
        fail(
          'profile_input_unsupported',
          `Вход ${type}.${input} не разрешён.`,
          'Удалите неподдерживаемый вход или используйте проверенный native workflow.',
          { nodeId, input },
        );
      if (Array.isArray(value)) {
        if (
          SCALARS.has(rule) ||
          value.length !== 2 ||
          typeof value[0] !== 'string' ||
          !NODE_ID.test(value[0]) ||
          !Number.isSafeInteger(value[1]) ||
          value[1] < 0 ||
          value[1] > 15 ||
          ++edges > 128
        )
          fail(
            'profile_link',
            `Неверная связь ${nodeId}.${input}.`,
            'Связь должна указывать на разрешённый выход существующего узла.',
            { nodeId, input },
          );
        parsed[input] = [value[0], value[1]];
      } else {
        if (!SCALARS.has(rule))
          fail(
            'profile_link_required',
            `Вход ${nodeId}.${input} требует связь.`,
            'Соедините совместимые порты native-узлов.',
            { nodeId, input },
          );
        parsed[input] = scalar(value, rule, nodeId, input);
      }
    }
    workflow[nodeId] = { class_type: type, inputs: parsed };
  }
  const outputNode = p['outputNode'];
  const saveNodes = Object.entries(workflow).filter(([, node]) => node.class_type === 'SaveImage');
  if (typeof outputNode !== 'string' || saveNodes.length !== 1 || saveNodes[0]![0] !== outputNode)
    fail(
      'profile_output',
      'Нужен ровно один управляемый SaveImage.',
      'Укажите его id в outputNode и привяжите filenamePrefix.',
    );
  const latentNodes = Object.values(workflow).filter((node) =>
    /^Empty(?:SD3|Flux2)?LatentImage$/.test(node.class_type),
  );
  if (latentNodes.length !== 1 || latentNodes[0]!.inputs['batch_size'] !== 1)
    fail(
      'profile_batch',
      'Профиль должен создавать одно изображение.',
      'Используйте один EmptyLatentImage/EmptySD3LatentImage/EmptyFlux2LatentImage с batch_size=1.',
    );
  const visiting = new Set<string>(),
    visited = new Set<string>();
  const visit = (nodeId: string): void => {
    if (visiting.has(nodeId))
      fail(
        'profile_graph_cycle',
        'Workflow содержит цикл.',
        'Используйте ациклический граф одной генерации.',
      );
    if (visited.has(nodeId)) return;
    visiting.add(nodeId);
    const node = workflow[nodeId]!;
    for (const [input, value] of Object.entries(node.inputs)) {
      if (!Array.isArray(value)) continue;
      const upstream = Object.hasOwn(workflow, value[0]) ? workflow[value[0]] : undefined;
      if (
        !upstream ||
        NATIVE_OPERATIONS[upstream.class_type]!.outputs[value[1]] !==
          NATIVE_OPERATIONS[node.class_type]!.inputs[input]
      )
        fail(
          'profile_link_type',
          `Несовместимая связь ${nodeId}.${input}.`,
          'Соедините выход и вход одинакового типа; все узлы должны существовать.',
          { nodeId, input },
        );
      visit(value[0]);
    }
    visiting.delete(nodeId);
    visited.add(nodeId);
  };
  visit(outputNode);
  if (visited.size !== entries.length)
    fail(
      'profile_disconnected',
      'Workflow содержит неиспользуемые узлы.',
      'Удалите узлы, не связанные с единственным SaveImage.',
    );
  const rawSlots = object(p['slots'], 'slots');
  keys(rawSlots, ALL_SLOTS, 'slots');
  const slots: Partial<Record<SlotName, AiImageProfileSlot[]>> = {};
  const bound = new Map<string, SlotName>();
  for (const key of ALL_SLOTS) {
    const raw = rawSlots[key];
    if (raw === undefined && !RUNTIME_SLOTS.includes(key as (typeof RUNTIME_SLOTS)[number]))
      continue;
    if (!Array.isArray(raw) || !raw.length || raw.length > 64)
      fail(
        'profile_slot',
        `Нужны точные привязки ${key}.`,
        'Укажите массив {nodeId,input} для каждого используемого параметра.',
      );
    slots[key] = raw.map((value) => {
      const slot = object(value, `slots.${key}`);
      keys(slot, ['nodeId', 'input'], `slots.${key}`);
      const nodeId = slot['nodeId'],
        input = slot['input'];
      if (
        typeof nodeId !== 'string' ||
        typeof input !== 'string' ||
        !Object.hasOwn(workflow, nodeId) ||
        !Object.hasOwn(workflow[nodeId]!.inputs, input) ||
        !slotInput(key, workflow[nodeId]!, input) ||
        bound.has(`${nodeId}.${input}`)
      )
        fail(
          'profile_slot_target',
          `Неверная или повторная привязка ${key}.`,
          'Каждый slot должен указывать на один совместимый скалярный вход.',
        );
      bound.set(`${nodeId}.${input}`, key);
      return { nodeId, input };
    });
  }
  const rawDefaults = object(p['defaults'], 'defaults');
  keys(rawDefaults, PARAMETER_SLOTS, 'defaults');
  const defaults: Record<string, string | number> = {};
  for (const key of PARAMETER_SLOTS) {
    if (!slots[key]) {
      if (rawDefaults[key] !== undefined)
        fail(
          'profile_parameter_slot',
          `Параметр ${key} не связан с workflow.`,
          'Удалите параметр или укажите его точную привязку.',
        );
      continue;
    }
    const value = rawDefaults[key];
    if (key === 'steps' || key === 'cfg') {
      const range = numberBounds(key);
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < range.min ||
        value > range.max ||
        (key === 'steps' && !Number.isInteger(value))
      )
        fail(
          'profile_default',
          `Неверное значение ${key}.`,
          `Укажите значение ${range.min}–${range.max}.`,
        );
      defaults[key] = value;
    } else if (key === 'negativePrompt') {
      if (typeof value !== 'string' || value.length > 3000)
        fail(
          'profile_default',
          'Неверный negativePrompt.',
          'Укажите до 3000 символов; это общая настройка профиля, а не пользовательский промпт.',
        );
      defaults[key] = value;
    } else defaults[key] = text(value, 80, key);
  }
  if (!Array.isArray(p['models']) || p['models'].length < 1 || p['models'].length > 8)
    fail(
      'profile_models',
      'Нужны точные привязки моделей.',
      'Укажите установленный safetensors-файл для каждого loader-входа.',
    );
  const modelTargets = new Set<string>();
  const models: AiImageProfileModelBinding[] = p['models'].map((raw) => {
    const m = object(raw, 'models');
    keys(m, ['nodeId', 'input', 'role', 'filename'], 'models');
    const nodeId = m['nodeId'],
      input = m['input'],
      role = m['role'],
      filename = m['filename'];
    if (
      typeof nodeId !== 'string' ||
      typeof input !== 'string' ||
      typeof role !== 'string' ||
      !MODEL_ROLES.has(role as FieldType) ||
      !Object.hasOwn(workflow, nodeId) ||
      NATIVE_OPERATIONS[workflow[nodeId]!.class_type]!.inputs[input] !== role ||
      !Object.hasOwn(workflow[nodeId]!.inputs, input) ||
      !isSafeModelFilename(filename) ||
      modelTargets.has(`${nodeId}.${input}`)
    )
      fail(
        'profile_model_binding',
        'Неверная привязка модели.',
        'Привяжите каждое точное имя safetensors к соответствующему loader-входу один раз.',
      );
    if (workflow[nodeId]!.inputs[input] !== filename)
      fail(
        'profile_model_conflict',
        'Имя модели отличается от workflow.',
        'Укажите один и тот же точный файл в workflow и models.',
      );
    modelTargets.add(`${nodeId}.${input}`);
    return { nodeId, input, role: role as AiImageProfileModelBinding['role'], filename };
  });
  if (
    models.filter((model) => model.role === 'checkpoint' || model.role === 'diffusion').length !== 1
  )
    fail(
      'profile_model_count',
      'Нужна одна основная модель.',
      'Используйте один checkpoint или один diffusion loader.',
    );
  for (const [nodeId, node] of Object.entries(workflow))
    for (const [input] of Object.entries(node.inputs)) {
      const type = NATIVE_OPERATIONS[node.class_type]!.inputs[input]!;
      const target = `${nodeId}.${input}`;
      if (MODEL_ROLES.has(type) && !modelTargets.has(target))
        fail(
          'profile_unbound_model',
          `Не привязана модель ${target}.`,
          'Добавьте явную привязку файла в models.',
        );
      const expected: SlotName | undefined =
        input === 'text'
          ? 'prompt'
          : input === 'seed' || input === 'noise_seed'
            ? 'seed'
            : input === 'filename_prefix'
              ? 'filenamePrefix'
              : input === 'sampler_name'
                ? 'sampler'
                : ['width', 'height', 'steps', 'cfg', 'scheduler'].includes(input)
                  ? (input as SlotName)
                  : undefined;
      if (expected) {
        const actual = bound.get(target);
        const valid =
          expected === 'prompt'
            ? actual === 'prompt' || actual === 'negativePrompt'
            : actual === expected;
        if (!valid)
          fail(
            'profile_unbound_input',
            `Не привязан управляемый вход ${target}.`,
            'Укажите все prompt/seed/размеры/параметры/output-prefix в slots.',
          );
      }
    }
  const dimensions = aiImageDimensions(sizes[0]!);
  const replacements: Record<SlotName, string | number> = {
    prompt: '',
    seed: 0,
    width: dimensions.width,
    height: dimensions.height,
    filenamePrefix: '',
    negativePrompt: defaults['negativePrompt'] ?? '',
    steps: defaults['steps'] ?? 4,
    cfg: defaults['cfg'] ?? 1,
    sampler: defaults['sampler'] ?? '',
    scheduler: defaults['scheduler'] ?? '',
  };
  for (const [key, targets] of Object.entries(slots))
    for (const target of targets)
      workflow[target.nodeId]!.inputs[target.input] = replacements[key as SlotName];
  const manifest: AiImageProfileManifest = {
    schemaVersion: 1,
    id: p['id'],
    version: Number(p['version']),
    name,
    architecture,
    workflow,
    slots: slots as unknown as AiImageProfileSlots,
    models,
    defaults: defaults as AiImageProfileDefaults,
    sizes: [...sizes],
    outputNode,
  };
  if (Buffer.byteLength(canonicalImageValue(manifest), 'utf8') > 65536)
    fail(
      'profile_definition_limit',
      'Сохранённое определение профиля превышает 64 КиБ.',
      'Сократите граф и общие текстовые настройки; импорт ограничен 256 КиБ, нормализованный профиль — 64 КиБ.',
    );
  return manifest;
}

export function canonicalProfileDefinition(manifest: AiImageProfileManifest): string {
  return canonicalImageValue(validateImportedManifest(manifest));
}
export function profileDefinitionDigest(manifest: AiImageProfileManifest): string {
  return createHash('sha256').update(canonicalProfileDefinition(manifest), 'utf8').digest('hex');
}

function builtinManifest(fp8: boolean): AiImageProfileManifest {
  const workflow: MutableWorkflow = {
    '1': {
      class_type: 'UNETLoader',
      inputs: { unet_name: 'flux-2-klein-4b-fp8.safetensors', weight_dtype: 'default' },
    },
    '2': {
      class_type: 'CLIPLoader',
      inputs: {
        clip_name: fp8 ? 'qwen_3_4b.safetensors' : 'qwen_3_4b_fp4_flux2.safetensors',
        type: 'flux2',
        device: 'default',
      },
    },
    '3': { class_type: 'VAELoader', inputs: { vae_name: 'flux2-vae.safetensors' } },
    '4': { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['2', 0] } },
    '6': {
      class_type: 'EmptyFlux2LatentImage',
      inputs: { width: 768, height: 768, batch_size: 1 },
    },
    '11': { class_type: 'VAEDecode', inputs: { samples: [fp8 ? '7' : '10', 0], vae: ['3', 0] } },
    '12': { class_type: 'SaveImage', inputs: { images: ['11', 0], filename_prefix: '' } },
  };
  if (fp8) {
    workflow['5'] = { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['2', 0] } };
    workflow['7'] = {
      class_type: 'KSampler',
      inputs: {
        seed: 0,
        steps: 4,
        cfg: 1,
        sampler_name: 'er_sde',
        scheduler: 'simple',
        denoise: 1,
        model: ['8', 0],
        positive: ['4', 0],
        negative: ['5', 0],
        latent_image: ['6', 0],
      },
    };
    workflow['8'] = { class_type: 'ModelSamplingAuraFlow', inputs: { shift: 3, model: ['1', 0] } };
  } else {
    workflow['5'] = {
      class_type: 'BasicGuider',
      inputs: { model: ['1', 0], conditioning: ['4', 0] },
    };
    workflow['7'] = { class_type: 'RandomNoise', inputs: { noise_seed: 0 } };
    workflow['8'] = { class_type: 'Flux2Scheduler', inputs: { steps: 4, width: 768, height: 768 } };
    workflow['9'] = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } };
    workflow['10'] = {
      class_type: 'SamplerCustomAdvanced',
      inputs: {
        noise: ['7', 0],
        guider: ['5', 0],
        sampler: ['9', 0],
        sigmas: ['8', 0],
        latent_image: ['6', 0],
      },
    };
  }
  return validateImportedManifest({
    schemaVersion: 1,
    id: fp8 ? 'flux2-klein-4b-fp8-izo' : 'flux2-klein-4b',
    version: 1,
    name: fp8 ? 'FLUX.2 Klein 4B — ИЗО FP8' : 'FLUX.2 Klein 4B — FP4 encoder',
    architecture: 'flux2',
    workflow,
    slots: {
      prompt: [{ nodeId: '4', input: 'text' }],
      seed: [{ nodeId: '7', input: fp8 ? 'seed' : 'noise_seed' }],
      width: [{ nodeId: '6', input: 'width' }, ...(fp8 ? [] : [{ nodeId: '8', input: 'width' }])],
      height: [
        { nodeId: '6', input: 'height' },
        ...(fp8 ? [] : [{ nodeId: '8', input: 'height' }]),
      ],
      filenamePrefix: [{ nodeId: '12', input: 'filename_prefix' }],
      steps: [{ nodeId: fp8 ? '7' : '8', input: 'steps' }],
      sampler: [{ nodeId: fp8 ? '7' : '9', input: 'sampler_name' }],
      ...(fp8
        ? {
            cfg: [{ nodeId: '7', input: 'cfg' }],
            scheduler: [{ nodeId: '7', input: 'scheduler' }],
            negativePrompt: [{ nodeId: '5', input: 'text' }],
          }
        : {}),
    },
    models: [
      {
        nodeId: '1',
        input: 'unet_name',
        role: 'diffusion',
        filename: 'flux-2-klein-4b-fp8.safetensors',
      },
      {
        nodeId: '2',
        input: 'clip_name',
        role: 'text_encoder',
        filename: fp8 ? 'qwen_3_4b.safetensors' : 'qwen_3_4b_fp4_flux2.safetensors',
      },
      { nodeId: '3', input: 'vae_name', role: 'vae', filename: 'flux2-vae.safetensors' },
    ],
    defaults: fp8
      ? { steps: 4, cfg: 1, sampler: 'er_sde', scheduler: 'simple', negativePrompt: '' }
      : { steps: 4, sampler: 'euler' },
    sizes: AI_IMAGE_PRESETS.map((preset) => preset.id),
    outputNode: '12',
  });
}
function sdxlManifest(): AiImageProfileManifest {
  return validateImportedManifest({
    schemaVersion: 1,
    id: 'sdxl-base-1.0',
    version: 1,
    name: 'SDXL Base 1.0',
    architecture: 'sdxl',
    workflow: {
      checkpoint: {
        class_type: 'CheckpointLoaderSimple',
        inputs: { ckpt_name: 'sd_xl_base_1.0.safetensors' },
      },
      positive: { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['checkpoint', 1] } },
      negative: { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['checkpoint', 1] } },
      latent: {
        class_type: 'EmptyLatentImage',
        inputs: { width: 768, height: 768, batch_size: 1 },
      },
      sampler: {
        class_type: 'KSampler',
        inputs: {
          model: ['checkpoint', 0],
          positive: ['positive', 0],
          negative: ['negative', 0],
          latent_image: ['latent', 0],
          seed: 0,
          steps: 20,
          cfg: 7,
          sampler_name: 'euler',
          scheduler: 'normal',
          denoise: 1,
        },
      },
      decode: {
        class_type: 'VAEDecode',
        inputs: { samples: ['sampler', 0], vae: ['checkpoint', 2] },
      },
      output: { class_type: 'SaveImage', inputs: { images: ['decode', 0], filename_prefix: '' } },
    },
    slots: {
      prompt: [{ nodeId: 'positive', input: 'text' }],
      negativePrompt: [{ nodeId: 'negative', input: 'text' }],
      seed: [{ nodeId: 'sampler', input: 'seed' }],
      width: [{ nodeId: 'latent', input: 'width' }],
      height: [{ nodeId: 'latent', input: 'height' }],
      filenamePrefix: [{ nodeId: 'output', input: 'filename_prefix' }],
      steps: [{ nodeId: 'sampler', input: 'steps' }],
      cfg: [{ nodeId: 'sampler', input: 'cfg' }],
      sampler: [{ nodeId: 'sampler', input: 'sampler_name' }],
      scheduler: [{ nodeId: 'sampler', input: 'scheduler' }],
    },
    models: [
      {
        nodeId: 'checkpoint',
        input: 'ckpt_name',
        role: 'checkpoint',
        filename: 'sd_xl_base_1.0.safetensors',
      },
    ],
    defaults: { steps: 20, cfg: 7, sampler: 'euler', scheduler: 'normal', negativePrompt: '' },
    sizes: AI_IMAGE_PRESETS.map((preset) => preset.id),
    outputNode: 'output',
  });
}
let builtins: readonly AiImageProfileSnapshot[] | undefined;
export function builtinImageProfiles(): readonly AiImageProfileSnapshot[] {
  if (!builtins) {
    const manifests = [builtinManifest(false), builtinManifest(true), sdxlManifest()];
    builtins = manifests.map((manifest, index) => ({
      recipeKey: index < 2 ? AI_IMAGE_LEGACY_RECIPES[index]! : 'sdxl-base-1.0@1',
      digest: profileDefinitionDigest(manifest),
      manifest,
    }));
  }
  return structuredClone(builtins);
}
export function builtinImageProfile(recipe: AiImageRecipe): AiImageProfileSnapshot | null {
  return builtinImageProfiles().find((profile) => profile.recipeKey === recipe) ?? null;
}
export function validateProfileSnapshot(raw: unknown): AiImageProfileSnapshot {
  bounded(raw);
  const p = object(raw, 'snapshot');
  keys(p, ['recipeKey', 'digest', 'manifest'], 'snapshot');
  const manifest = validateImportedManifest(p['manifest']);
  const digest = profileDefinitionDigest(manifest);
  if (
    p['digest'] !== digest ||
    canonicalImageValue(p['manifest']) !== canonicalImageValue(manifest)
  )
    fail(
      'profile_digest',
      'Сохранённый профиль не совпадает с его digest.',
      'Восстановите неизменяемую запись профиля; настройки текущей модели не заменяют старый snapshot.',
    );
  const recipe = p['recipeKey'];
  if (recipe !== `${manifest.id}@${manifest.version}`) {
    const builtin =
      typeof recipe === 'string' && AI_IMAGE_LEGACY_RECIPES.some((key) => key === recipe)
        ? builtinImageProfile(recipe as AiImageRecipe)
        : null;
    if (!builtin || builtin.digest !== digest)
      fail(
        'profile_identity',
        'Идентификатор сохранённого профиля изменён.',
        'Используйте точный зарегистрированный id и версию.',
      );
  }
  return { recipeKey: recipe as AiImageRecipe, digest, manifest };
}
export function compileProfile(
  snapshot: AiImageProfileSnapshot,
  input: { prompt: string; size: AiImageStoredSize; seed: number; marker: string },
): AiComfyWorkflow {
  const profile = validateProfileSnapshot(snapshot);
  const legacySize =
    input.size === 512 && AI_IMAGE_LEGACY_RECIPES.some((key) => key === profile.recipeKey);
  if (
    typeof input.prompt !== 'string' ||
    !input.prompt.length ||
    input.prompt.length > 4000 ||
    !Number.isSafeInteger(input.seed) ||
    input.seed < 0 ||
    input.seed > 0xffffffff ||
    !/^ASA_[a-f0-9]{32}$/.test(input.marker) ||
    (!legacySize &&
      !profile.manifest.sizes.includes(input.size as (typeof profile.manifest.sizes)[number]))
  )
    fail(
      'profile_runtime_input',
      'Параметры задания не соответствуют сохранённому профилю.',
      'Используйте разрешённый размер, серверный seed и принадлежащий заданию output prefix.',
    );
  const workflow = structuredClone(profile.manifest.workflow) as MutableWorkflow;
  const dimensions = aiImageDimensions(input.size);
  const values = {
    prompt: input.prompt,
    seed: input.seed,
    width: dimensions.width,
    height: dimensions.height,
    filenamePrefix: input.marker,
  };
  for (const key of RUNTIME_SLOTS)
    for (const slot of profile.manifest.slots[key])
      workflow[slot.nodeId]!.inputs[slot.input] = values[key];
  return workflow;
}

function enumValues(field: unknown): readonly unknown[] | null {
  if (!Array.isArray(field)) return null;
  if (Array.isArray(field[0])) return field[0];
  if (
    field[0] === 'COMBO' &&
    field[1] &&
    typeof field[1] === 'object' &&
    !Array.isArray(field[1])
  ) {
    const options = (field[1] as ObjectValue)['options'];
    if (Array.isArray(options)) return options;
  }
  return null;
}
export function comfyModelEnum(definition: unknown, inputName: string): readonly string[] | null {
  try {
    const info = object(definition, 'object_info'),
      input = object(info['input'], 'input');
    const required = object(input['required'] ?? {}, 'required'),
      optional = object(input['optional'] ?? {}, 'optional');
    const values = enumValues(
      Object.hasOwn(required, inputName) ? required[inputName] : optional[inputName],
    );
    if (!values || values.length > 200) return null;
    return values.filter(isSafeModelFilename);
  } catch {
    return null;
  }
}

/** Checks only consumed output ports and present inputs; optional additions remain irrelevant. */
export function checkProfileCompatibility(
  raw: AiImageProfileSnapshot,
  definitions: Readonly<Record<string, unknown>>,
): AiImageProfileCompatibility {
  const issues: AiImageProfileIssue[] = [];
  const parameters: AiImageProfileParameter[] = [];
  try {
    const profile = validateProfileSnapshot(raw),
      manifest = profile.manifest;
    const infos = new Map<string, ObjectValue>();
    const fields = new Map<string, ObjectValue>();
    for (const [nodeId, node] of Object.entries(manifest.workflow)) {
      if (!Object.hasOwn(definitions, node.class_type))
        fail(
          'node_missing',
          `Нет native-узла ${node.class_type}.`,
          'Установите совместимую официальную версию ComfyUI или выберите другой проверенный workflow.',
        );
      const info = object(definitions[node.class_type], node.class_type);
      const module = info['python_module'];
      if (
        module !== undefined &&
        (typeof module !== 'string' ||
          (module !== 'nodes' && !/^comfy_extras\.[A-Za-z0-9_.]+$/.test(module)))
      )
        fail(
          'node_custom_override',
          `Узел ${node.class_type} не подтверждён как native.`,
          'Используйте штатный native-узел без подмены custom node.',
        );
      if (Object.hasOwn(info, 'output_node') && typeof info['output_node'] !== 'boolean')
        throw new AiImageProfileError({
          code: 'node_output_metadata',
          message: `Неверный тип output_node native-узла ${node.class_type}.`,
          remedy:
            'Проверьте object_info: присутствующий output_node должен быть boolean (true или false).',
          nodeId,
        });
      if (
        (info['input_is_list'] !== undefined && info['input_is_list'] !== false) ||
        (node.class_type !== 'SaveImage' && info['output_node'] === true)
      )
        fail(
          'node_execution_shape',
          `Изменена семантика узла ${node.class_type}.`,
          'Нужен одиночный native text-to-image workflow с одним выходом SaveImage.',
        );
      if (
        node.class_type === 'SaveImage' &&
        (info['output_node'] === false ||
          (info['output_node'] !== true && canonicalImageValue(info['output']) !== '[]'))
      )
        fail(
          'node_output_sink',
          'SaveImage не подтверждён как выходной узел.',
          'Используйте native SaveImage, сохраняющий результат в output.',
        );
      const input = object(info['input'], `${node.class_type}.input`);
      const required = object(input['required'] ?? {}, 'required');
      const optional = object(input['optional'] ?? {}, 'optional');
      const declared = { ...optional, ...required };
      for (const key of Object.keys(required))
        if (!Object.hasOwn(node.inputs, key))
          fail(
            'input_required',
            `Для ${node.class_type} нужен обязательный вход ${key}.`,
            'Добавьте вход в новую версию проверенного workflow; старый профиль остаётся неизменным.',
            { nodeId, input: key },
          );
      infos.set(nodeId, info);
      fields.set(nodeId, declared);
    }
    for (const key of PARAMETER_SLOTS) {
      const targets = manifest.slots[key];
      if (!targets) continue;
      if (key === 'negativePrompt') {
        parameters.push({
          key,
          kind: 'text',
          maxLength: 3000,
          value: manifest.defaults.negativePrompt!,
        });
      } else if (key === 'steps' || key === 'cfg') {
        const hard = numberBounds(key);
        let min = hard.min,
          max = hard.max,
          step = key === 'steps' ? 1 : 0.1;
        for (const target of targets) {
          const field = fields.get(target.nodeId)![target.input] as unknown[];
          const bounds = field[1] === undefined ? {} : object(field[1], 'bounds');
          for (const bound of ['min', 'max', 'step'])
            if (
              bounds[bound] !== undefined &&
              (typeof bounds[bound] !== 'number' || !Number.isFinite(bounds[bound]))
            )
              fail(
                'input_bounds',
                `Неверные ограничения параметра ${key}.`,
                'Проверьте object_info выбранного native-узла.',
                target,
              );
          if (typeof bounds['min'] === 'number') min = Math.max(min, bounds['min']);
          if (typeof bounds['max'] === 'number') max = Math.min(max, bounds['max']);
          if (typeof bounds['step'] === 'number' && bounds['step'] > 0)
            step = Math.max(step, bounds['step']);
        }
        if (min > max)
          fail(
            'input_bounds',
            `Нет допустимого диапазона ${key}.`,
            'Проверьте общий диапазон связанных параметров.',
          );
        parameters.push({
          key,
          kind: key === 'steps' ? 'integer' : 'number',
          min,
          max,
          step,
          value: manifest.defaults[key]!,
        });
      } else {
        let values: string[] | undefined;
        for (const target of targets) {
          const choices = enumValues(fields.get(target.nodeId)![target.input]);
          if (choices && choices.length > 2000)
            fail(
              'input_enum_limit',
              'Слишком большой список параметров.',
              'Проверьте ответ object_info native-узла.',
            );
          const own = choices
            ? choices.filter(
                (value): value is string =>
                  typeof value === 'string' && value.length <= 80 && !/[\p{Cc}\p{Cf}]/u.test(value),
              )
            : [manifest.defaults[key]!];
          values = values ? values.filter((value) => own.includes(value)) : own;
        }
        parameters.push({
          key,
          kind: 'enum',
          values: values ?? [],
          value: manifest.defaults[key]!,
        });
      }
    }
    for (const size of manifest.sizes) {
      const graph = compileProfile(profile, {
        prompt: 'ASA compatibility',
        size,
        seed: 0,
        marker: 'ASA_00000000000000000000000000000000',
      });
      for (const [nodeId, node] of Object.entries(graph))
        for (const [input, value] of Object.entries(node.inputs)) {
          const slot = { nodeId, input },
            field = fields.get(nodeId)![input];
          if (!Array.isArray(field) || !field.length)
            fail(
              'input_missing',
              `Нет входа ${node.class_type}.${input}.`,
              'Используйте workflow, совместимый с доступным native-узлом.',
              slot,
            );
          const choices = enumValues(field);
          if (Array.isArray(value)) {
            const source = infos.get(value[0])!;
            const outputs = source['output'],
              lists = source['output_is_list'];
            const actual = Array.isArray(outputs) ? outputs[value[1]] : undefined;
            const expected = NATIVE_OPERATIONS[graph[value[0]]!.class_type]!.outputs[value[1]];
            if (
              actual !== expected ||
              field[0] !== expected ||
              (Array.isArray(lists) && lists[value[1]] !== false) ||
              (lists !== undefined && !Array.isArray(lists))
            )
              fail(
                'output_port',
                `Несовместимый используемый выход ${value[0]}[${value[1]}] → ${nodeId}.${input}.`,
                `Нужен одиночный выход ${expected}; неиспользуемые выходы не проверяются.`,
                slot,
              );
          } else if (choices) {
            if (choices.length > 2000 || !choices.includes(value)) {
              const model = manifest.models.find(
                (model) => model.nodeId === nodeId && model.input === input,
              );
              fail(
                model ? 'model_missing' : 'input_choice',
                model
                  ? `Не найден точный файл модели ${model.filename}.`
                  : `Значение ${String(value)} не поддерживается входом ${node.class_type}.${input}.`,
                model
                  ? 'Установите соответствующий safetensors-файл в ComfyUI или создайте новую версию профиля с обнаруженной моделью.'
                  : 'Выберите доступное значение и сохраните новую версию профиля.',
                slot,
              );
            }
          } else if (MODEL_ROLES.has(NATIVE_OPERATIONS[node.class_type]!.inputs[input]!)) {
            fail(
              'model_catalog_missing',
              `Loader не подтверждает файл ${String(value)}.`,
              'Обновите каталог; для модели требуется точное присутствие в enum native-loader.',
              slot,
            );
          } else if (typeof value === 'number') {
            const rule = NATIVE_OPERATIONS[node.class_type]!.inputs[input];
            if (field[0] !== rule || (rule === 'INT' && !Number.isInteger(value)))
              fail(
                'input_type',
                `Изменён тип входа ${node.class_type}.${input}.`,
                'Проверьте типы входов и создайте совместимый workflow.',
                slot,
              );
            const bounds = field[1] === undefined ? {} : object(field[1], 'bounds');
            for (const key of ['min', 'max', 'step'])
              if (
                bounds[key] !== undefined &&
                (typeof bounds[key] !== 'number' || !Number.isFinite(bounds[key]))
              )
                fail(
                  'input_bounds',
                  `Неверные ограничения ${node.class_type}.${input}.`,
                  'Проверьте ответ object_info ComfyUI.',
                  slot,
                );
            if (
              (typeof bounds['min'] === 'number' && value < bounds['min']) ||
              (typeof bounds['max'] === 'number' && value > bounds['max'])
            )
              fail(
                'input_range',
                `Значение ${node.class_type}.${input} для размера ${size} вне допустимого диапазона.`,
                'Уменьшите список размеров или измените параметры в новой версии профиля.',
                slot,
              );
          } else if (typeof value !== 'string' || field[0] !== 'STRING')
            fail(
              'input_type',
              `Несовместимый тип ${node.class_type}.${input}.`,
              'Проверьте native-входы выбранного workflow.',
              slot,
            );
        }
    }
    return { ready: true, reason: null, issues: [], parameters, checkedSizes: [...manifest.sizes] };
  } catch (error) {
    issues.push(
      error instanceof AiImageProfileError
        ? error.issue
        : {
            code: 'provider_metadata_invalid',
            message: 'Некорректные возможности ComfyUI.',
            remedy: 'Обновите каталог и проверьте доступность native API.',
          },
    );
    return { ready: false, reason: issues[0]!.message, issues, parameters, checkedSizes: [] };
  }
}
