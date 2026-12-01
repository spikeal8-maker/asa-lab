import {
  AI_IMAGE_PRESETS,
  type AiImageRecipe,
  type AiImageStoredSize,
  type AiImageProfileSnapshot,
} from '@asa-lab/contracts';
import { describe, expect, it, vi } from 'vitest';
import { deflateSync } from 'node:zlib';
import { ComfyImageTransport, imageWorkflowDigest } from './ai-image-comfyui.js';
import {
  builtinImageProfile,
  builtinImageProfiles,
  profileDefinitionDigest,
  validateImportedManifest,
} from './ai-image-profiles.js';

const id = '12345678-1234-4234-8234-123456789012';
const marker = 'ASA_' + id.replaceAll('-', '');
const receiptDigest = imageWorkflowDigest('A blue tree', 512, 42, marker);
const json = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length);
  out.write(type, 4);
  data.copy(out, 8);
  let crc = 0xffffffff;
  for (const byte of out.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, out.length - 4);
  return out;
}
function png(size = 512, height = size): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('tEXt', Buffer.from('prompt\0private')),
    chunk('IDAT', deflateSync(Buffer.alloc((size * 3 + 1) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
async function fixture(
  options: {
    size?: AiImageStoredSize;
    recipe?: AiImageRecipe;
    snapshot?: AiImageProfileSnapshot;
    filename?: string;
    image?: Buffer;
    mutate?: (entry: Record<string, unknown>) => void;
  } = {},
) {
  let tuple: unknown[] = [];
  const mock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/prompt')) {
      const body = JSON.parse(String(init?.body));
      tuple = [
        0,
        id,
        body.prompt,
        body.extra_data,
        [options.snapshot?.manifest.outputNode ?? '12'],
      ];
      return json({ prompt_id: id, node_errors: {} });
    }
    if (path.includes('/history/')) {
      const entry: Record<string, unknown> = {
        prompt: tuple,
        status: { completed: true, status_str: 'success' },
        outputs: {
          [options.snapshot?.manifest.outputNode ?? '12']: {
            images: [
              {
                filename: options.filename ?? marker + '_00001_.png',
                subfolder: '',
                type: 'output',
              },
            ],
          },
        },
      };
      options.mutate?.(entry);
      return json({ [id]: entry });
    }
    if (path.includes('/view?')) return new Response(new Uint8Array(options.image ?? png()));
    return json({ queue_running: [], queue_pending: [] });
  });
  const transport = new ComfyImageTransport({ fetchImpl: mock as typeof fetch });
  await transport.dispatch(
    id,
    'A blue tree',
    options.size ?? 512,
    42,
    marker,
    options.recipe,
    options.snapshot,
  );
  return { transport, mock, tuple };
}
describe('fixed native Comfy image transport', () => {
  it('submits the native four-step recipe once with caller UUID, seed and opaque prefix', async () => {
    const { mock } = await fixture();
    expect(mock).toHaveBeenCalledTimes(1);
    const init = mock.mock.calls[0][1];
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    const body = JSON.parse(String(init?.body));
    expect(body.prompt_id).toBe(id);
    expect(body.prompt['1'].inputs.unet_name).toBe('flux-2-klein-4b-fp8.safetensors');
    expect(body.prompt['7'].inputs.noise_seed).toBe(42);
    expect(body.prompt['8'].inputs).toEqual({ steps: 4, width: 512, height: 512 });
    expect(body.prompt['12'].inputs.filename_prefix).toBe(marker);
  });
  it.each(['disconnect', 'mismatch', 'malformed'])(
    'keeps %s dispatch uncertain and never retries',
    async (kind) => {
      const mock = vi.fn(async () => {
        if (kind === 'disconnect') throw new Error('secret');
        return json(kind === 'malformed' ? null : { prompt_id: 'foreign' });
      });
      const transport = new ComfyImageTransport({ fetchImpl: mock });
      await expect(transport.dispatch(id, 'tree', 512, 0, marker)).rejects.toMatchObject({
        uncertain: true,
        code: 'ai_image_dispatch_unknown',
      });
      expect(mock).toHaveBeenCalledTimes(1);
    },
  );
  it('recovers only owned node 12, validates square PNG and strips prompt metadata', async () => {
    const { transport, mock } = await fixture();
    const result = await transport.recover(id, marker, 512, receiptDigest);
    expect(result.state).toBe('complete');
    expect(result.png?.includes(Buffer.from('private'))).toBe(false);
    expect(mock.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true);
  });
  it.each(['../bad.png', marker + '_00001_.png?x=1', 'foreign_00001_.png', marker + '\\bad.png'])(
    'rejects unsafe output path %s before image fetch',
    async (filename) => {
      const { transport, mock } = await fixture({ filename });
      await expect(transport.recover(id, marker, 512, receiptDigest)).rejects.toBeDefined();
      expect(mock).toHaveBeenCalledTimes(2);
    },
  );
  it.each([Buffer.from('not png'), png(768), Buffer.alloc(8 * 1024 * 1024 + 1)])(
    'rejects invalid, wrong dimensions or oversize bytes',
    async (image) => {
      const { transport } = await fixture({ image });
      await expect(transport.recover(id, marker, 512, receiptDigest)).rejects.toMatchObject({
        code: 'ai_image_output_invalid',
      });
    },
  );
  it('rejects another graph even with copied marker and digest', async () => {
    const { transport } = await fixture({
      mutate: (entry) => {
        const tuple = entry.prompt as unknown[];
        const workflow = tuple[2] as Record<string, unknown>;
        workflow['13'] = { class_type: 'Danger' };
      },
    });
    await expect(transport.recover(id, marker, 512, receiptDigest)).rejects.toBeDefined();
  });
  it.each(['prompt', 'seed'])(
    'rejects a self-consistent provider-forged %s against the immutable receipt',
    async (kind) => {
      const { transport, mock } = await fixture({
        mutate: (entry) => {
          const tuple = entry.prompt as unknown[];
          const workflow = tuple[2] as Record<string, { inputs: Record<string, unknown> }>;
          const prompt = kind === 'prompt' ? 'Forged provider prompt' : 'A blue tree';
          const seed = kind === 'seed' ? 43 : 42;
          workflow['4'].inputs.text = prompt;
          workflow['7'].inputs.noise_seed = seed;
          (tuple[3] as { asa_image: { digest: string } }).asa_image.digest = imageWorkflowDigest(
            prompt,
            512,
            seed,
            marker,
          );
        },
      });
      await expect(transport.recover(id, marker, 512, receiptDigest)).rejects.toBeDefined();
      expect(mock).toHaveBeenCalledTimes(2);
    },
  );
  it('missing history uses GET queue only and never resubmits', async () => {
    const mock = vi.fn(async (...args: Parameters<typeof fetch>) => {
      expect(args[1]?.method).toBe('GET');
      return json({ queue_running: [], queue_pending: [] });
    });
    const transport = new ComfyImageTransport({ fetchImpl: mock });
    expect(await transport.recover(id, marker, 512, receiptDigest)).toEqual({ state: 'missing' });
    expect(mock.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });
  it('does not cancel a missing or running job', async () => {
    const { transport, mock } = await fixture();
    expect(await transport.cancelPending(id, marker, 512, receiptDigest)).toBe(false);
    expect(mock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });
  it('recovers running and pending entries without any provider mutation', async () => {
    const { tuple } = await fixture();
    for (const state of ['running', 'pending'] as const) {
      const mock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(init?.method).toBe('GET');
        return json(
          String(url).includes('/history/')
            ? {}
            : {
                queue_running: state === 'running' ? [tuple] : [],
                queue_pending: state === 'pending' ? [tuple] : [],
              },
        );
      });
      const transport = new ComfyImageTransport({ fetchImpl: mock });
      expect(await transport.recover(id, marker, 512, receiptDigest)).toEqual({ state });
      expect(mock.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
      if (state === 'running')
        expect(await transport.cancelPending(id, marker, 512, receiptDigest)).toBe(false);
    }
  });
  it('deletes only a verified owned pending ID and confirms its absence', async () => {
    const { tuple } = await fixture();
    let deleted = false;
    const mock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({ delete: [id] });
        deleted = true;
        return json({});
      }
      return json({ queue_running: [], queue_pending: deleted ? [] : [tuple] });
    });
    expect(
      await new ComfyImageTransport({ fetchImpl: mock }).cancelPending(
        id,
        marker,
        512,
        receiptDigest,
      ),
    ).toBe(true);
    expect(mock).toHaveBeenCalledTimes(3);
  });
  it.each(['marker', 'uuid', 'node'])(
    'rejects foreign %s history before reading bytes',
    async (kind) => {
      const { transport, mock } = await fixture({
        mutate: (entry) => {
          const tuple = entry.prompt as unknown[];
          if (kind === 'uuid') tuple[1] = 'foreign';
          else if (kind === 'marker')
            (tuple[3] as { asa_image: { marker: string } }).asa_image.marker = 'foreign';
          else entry.outputs = { '13': { images: [] } };
        },
      });
      await expect(transport.recover(id, marker, 512, receiptDigest)).rejects.toBeDefined();
      expect(mock).toHaveBeenCalledTimes(2);
    },
  );
  it('rejects redirected output even if a fetch implementation returns it', async () => {
    const response = new Response(new Uint8Array(png()));
    Object.defineProperty(response, 'redirected', { value: true });
    const { tuple } = await fixture();
    const mock = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('/view?')
        ? response
        : json({
            [id]: {
              prompt: tuple,
              status: { completed: true, status_str: 'success' },
              outputs: {
                '12': {
                  images: [{ filename: marker + '_00001_.png', subfolder: '', type: 'output' }],
                },
              },
            },
          }),
    );
    await expect(
      new ComfyImageTransport({ fetchImpl: mock }).recover(id, marker, 512, receiptDigest),
    ).rejects.toMatchObject({ code: 'ai_image_output_invalid' });
  });
  it('denies public origins and unsupported readiness', async () => {
    expect(() => new ComfyImageTransport({ baseUrl: 'http://example.org:8188' })).toThrow();
    const transport = new ComfyImageTransport({
      fetchImpl: vi.fn(async () => json({ system: { comfyui_version: '0.42.0' } })),
    });
    expect(await transport.readiness()).toMatchObject({ ready: false });
  });
  it('advertises readiness only for the exact available native model and compatible inputs', async () => {
    const { tuple } = await fixture();
    const workflow = tuple[2] as Record<
      string,
      { class_type: string; inputs: Record<string, unknown> }
    >;
    const outputs: Record<string, string> = {
      '1': 'MODEL',
      '2': 'CLIP',
      '3': 'VAE',
      '4': 'CONDITIONING',
      '5': 'GUIDER',
      '6': 'LATENT',
      '7': 'NOISE',
      '8': 'SIGMAS',
      '9': 'SAMPLER',
      '10': 'LATENT',
      '11': 'IMAGE',
    };
    let missingModel = false;
    let modernSaveImage = false;
    const mock = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/system_stats'))
        return json({ system: { comfyui_version: '0.42.1' } });
      const type = String(url).split('/').at(-1);
      const node = Object.values(workflow).find((node) => node.class_type === type)!;
      const fields = Object.fromEntries(
        Object.entries(node.inputs).map(([key, value]) => [
          key,
          [
            Array.isArray(value)
              ? outputs[String(value[0])]
              : typeof value === 'number'
                ? 'INT'
                : ['unet_name', 'clip_name', 'vae_name'].includes(key)
                  ? [missingModel ? 'foreign.safetensors' : value]
                  : 'STRING',
          ],
        ]),
      );
      if (node.class_type === 'KSamplerSelect')
        fields['sampler_name'] = ['COMBO', { multiselect: false, options: ['euler'] }];
      return json({
        [node.class_type]: {
          input: { required: fields },
          output:
            node.class_type === 'SaveImage'
              ? modernSaveImage
                ? ['IMAGE']
                : []
              : node.class_type === 'SamplerCustomAdvanced'
                ? ['LATENT', 'LATENT']
                : [outputs[Object.entries(workflow).find(([, n]) => n === node)![0]]],
          ...(node.class_type === 'SaveImage' && modernSaveImage
            ? { output_node: true, output_is_list: [false] }
            : {}),
        },
      });
    });
    const transport = new ComfyImageTransport({ fetchImpl: mock });
    expect(await transport.readiness()).toEqual({ ready: true, reason: null });
    modernSaveImage = true;
    expect(await transport.readiness()).toEqual({ ready: true, reason: null });
    missingModel = true;
    expect(await transport.readiness()).toMatchObject({ ready: false });
  });
});

it.each(AI_IMAGE_PRESETS)(
  'dispatches and recovers the exact $width × $height preset',
  async (preset) => {
    const { transport, mock } = await fixture({
      size: preset.id,
      image: png(preset.width, preset.height),
    });
    const submitted = JSON.parse(String(mock.mock.calls[0]?.[1]?.body));
    expect(submitted.prompt['6'].inputs).toMatchObject({
      width: preset.width,
      height: preset.height,
      batch_size: 1,
    });
    expect(submitted.prompt['8'].inputs).toEqual({
      steps: 4,
      width: preset.width,
      height: preset.height,
    });
    const result = await transport.recover(
      id,
      marker,
      preset.id,
      imageWorkflowDigest('A blue tree', preset.id, 42, marker),
    );
    expect(result.state).toBe('complete');
  },
);
it('rejects swapped portrait dimensions even for an otherwise owned PNG', async () => {
  const { transport } = await fixture({ size: 864, image: png(1536, 864) });
  await expect(
    transport.recover(id, marker, 864, imageWorkflowDigest('A blue tree', 864, 42, marker)),
  ).rejects.toMatchObject({ code: 'ai_image_output_invalid' });
});

// Golden digests computed from the integrated pre-preset 4cf9369a graph.
it.each([
  [512, '362252dc2ff7f99d7d341d1b72b0cdb92d7c546638fd34b3a8cb7e15ee98a0f8'],
  [768, '1b6c249fa107d0852bbe4f67a3a60068f6716e8b6ddad57deee48aebfe3ff83c'],
  [1024, '1dbc80bf14665e2254acd607028f2012edc84230accd24b9f8bea33e68d423f5'],
] as const)('preserves the immutable legacy %i workflow receipt', async (size, expected) => {
  expect(imageWorkflowDigest('A blue tree', size, 42, marker)).toBe(expected);
  const { transport } = await fixture({ size, image: png(size) });
  expect((await transport.recover(id, marker, size, expected)).state).toBe('complete');
});

it('retains the historical v1 digest while a distinct FP8 profile owns and recovers its graph', async () => {
  const recipe = 'flux2-klein-4b-fp8-izo-v1' as const;
  const { transport, tuple } = await fixture({ recipe, size: 1024, image: png(1024) });
  const workflow = tuple[2] as Record<
    string,
    { inputs: Record<string, unknown>; class_type: string }
  >;
  expect(workflow['2'].inputs.clip_name).toBe('qwen_3_4b.safetensors');
  expect(workflow['7']).toMatchObject({
    class_type: 'KSampler',
    inputs: {
      seed: 42,
      steps: 4,
      cfg: 1,
      sampler_name: 'er_sde',
      scheduler: 'simple',
      denoise: 1,
      negative: ['5', 0],
      model: ['8', 0],
    },
  });
  expect(workflow['8']).toEqual({
    class_type: 'ModelSamplingAuraFlow',
    inputs: { shift: 3, model: ['1', 0] },
  });
  const digest = imageWorkflowDigest('A blue tree', 1024, 42, marker, recipe);
  expect(digest).not.toBe(imageWorkflowDigest('A blue tree', 1024, 42, marker));
  expect((await transport.recover(id, marker, 1024, digest, recipe)).state).toBe('complete');
  await expect(transport.recover(id, marker, 1024, digest)).rejects.toThrow();
});

it.each(['0.19.3', '0.42.0', '0.99.1', '1.2.0', undefined, '', null, { invalid: true }])(
  'checks actual FP8 capabilities on %s, denying model/output/input changes',
  async (version) => {
    const recipe = 'flux2-klein-4b-fp8-izo-v1' as const;
    const { tuple } = await fixture({ recipe });
    const workflow = tuple[2] as Record<
      string,
      { inputs: Record<string, unknown>; class_type: string }
    >;
    const outputs: Record<string, string[]> = {
      UNETLoader: ['MODEL'],
      CLIPLoader: ['CLIP'],
      VAELoader: ['VAE'],
      CLIPTextEncode: ['CONDITIONING'],
      EmptyFlux2LatentImage: ['LATENT'],
      KSampler: ['LATENT'],
      ModelSamplingAuraFlow: ['MODEL'],
      VAEDecode: ['IMAGE'],
      SaveImage: [],
    };
    let failure = '';
    let saveImageOutput: string[] = [];
    let saveImageOutputNode = true;
    let saveImageOutputIsList = [false];
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/system_stats'))
        return json(version === undefined ? {} : { system: { comfyui_version: version } });
      const type = String(url).split('/').at(-1)!;
      const node = Object.values(workflow).find((n) => n.class_type === type)!;
      const required = Object.fromEntries(
        Object.entries(node.inputs).map(([key, value]) => [
          key,
          Array.isArray(value)
            ? [outputs[workflow[String(value[0])].class_type][0]]
            : typeof value === 'number'
              ? [
                  type === 'ModelSamplingAuraFlow' || key === 'cfg' || key === 'denoise'
                    ? 'FLOAT'
                    : 'INT',
                  { min: 0, max: Number('18446744073709551615') },
                ]
              : key === 'text' || key === 'filename_prefix'
                ? ['STRING']
                : [[failure === 'model' && key === 'clip_name' ? 'foreign.safetensors' : value]],
        ]),
      );
      if (failure === 'required') required['foreign_required'] = ['STRING'];
      return json({
        [type]: {
          input: { required },
          output:
            failure === 'output'
              ? ['FOREIGN']
              : type === 'SaveImage'
                ? saveImageOutput
                : outputs[type],
          ...(type === 'SaveImage'
            ? { output_node: saveImageOutputNode, output_is_list: saveImageOutputIsList }
            : {}),
        },
      });
    });
    const transport = new ComfyImageTransport({ fetchImpl });
    expect(await transport.readiness(recipe)).toEqual({ ready: true, reason: null });
    saveImageOutput = ['IMAGE'];
    expect(await transport.readiness(recipe)).toEqual({ ready: true, reason: null });
    saveImageOutputNode = false;
    expect((await transport.readiness(recipe)).ready).toBe(false);
    saveImageOutputNode = true;
    saveImageOutputIsList = [true];
    // An unconsumed terminal return value does not change our owned PNG output.
    expect((await transport.readiness(recipe)).ready).toBe(true);
    saveImageOutputIsList = [false];
    for (saveImageOutput of [['LATENT'], ['IMAGE', 'IMAGE']])
      expect((await transport.readiness(recipe)).ready).toBe(true);
    saveImageOutput = ['IMAGE'];
    for (failure of ['model', 'required', 'output'])
      expect((await transport.readiness(recipe)).ready).toBe(false);
    expect(fetchImpl.mock.calls.every(([url]) => !String(url).includes('/prompt'))).toBe(true);
  },
);

// Captured from the accepted c8c3de3 transport before the profile compiler refactor.
it.each([
  ['flux2-klein-4b-v1', 512, '362252dc2ff7f99d7d341d1b72b0cdb92d7c546638fd34b3a8cb7e15ee98a0f8'],
  ['flux2-klein-4b-v1', 768, '1b6c249fa107d0852bbe4f67a3a60068f6716e8b6ddad57deee48aebfe3ff83c'],
  ['flux2-klein-4b-v1', 1024, '1dbc80bf14665e2254acd607028f2012edc84230accd24b9f8bea33e68d423f5'],
  ['flux2-klein-4b-v1', 1280, 'e34c7111a7aeb8e05ee9a40c2330eb158b31e8310918dfba141d60e355a8a98b'],
  ['flux2-klein-4b-v1', 1536, 'b8d465175635b945cbbf907c421ed7015cadecc34c9c655a5f5244536a3d0b19'],
  ['flux2-klein-4b-v1', 720, '0b6adc8f710fc92b3d0ab6138948ef22f41fc9275846b50a376bfa461ccdb5cd'],
  ['flux2-klein-4b-v1', 864, '850b4e0a3c15246f31d52c177488da27a131753f3fbfccf0c63dba3787c44836'],
  [
    'flux2-klein-4b-fp8-izo-v1',
    512,
    '84ed20a9c014f3d417edc181f0bdff8252d70ef90c9f40627895dd593e3789bb',
  ],
  [
    'flux2-klein-4b-fp8-izo-v1',
    768,
    'd26a2fb992fef737552b1408018d4665ca21c79399cd510fbca866089862bcff',
  ],
  [
    'flux2-klein-4b-fp8-izo-v1',
    1024,
    '0c7e82118b1fe5ccf8b73b586d1d3af60c71db19d1c3be1bb9c41fcd84abe0cc',
  ],
  [
    'flux2-klein-4b-fp8-izo-v1',
    1280,
    'eab7714c33a70e5e35fde6e71f7eba28893dc608595dd6e6dfcc57a30bc84d74',
  ],
  [
    'flux2-klein-4b-fp8-izo-v1',
    1536,
    '9ad512537f00163f0b0b620b725611a0ffe1537258c64f73ae9fa359145548c6',
  ],
  [
    'flux2-klein-4b-fp8-izo-v1',
    720,
    '1f226c953e5eace7c3ad0da0394429c031a3f27058ca010a6aba1c5fb253cc65',
  ],
  [
    'flux2-klein-4b-fp8-izo-v1',
    864,
    '62be8a60cf3cc2e1ccad05676004fda1107876f97ebbd0b938a39978d610a0f1',
  ],
] as const)('retains %s size %i immutable golden digest', (recipe, size, expected) => {
  expect(imageWorkflowDigest('A blue tree', size, 42, marker, recipe)).toBe(expected);
  expect(
    imageWorkflowDigest('A blue tree', size, 42, marker, recipe, builtinImageProfile(recipe)!),
  ).toBe(expected);
});

it('dispatches and recovers SDXL using its own immutable slots and output node', async () => {
  const snapshot = builtinImageProfile('sdxl-base-1.0@1')!;
  const { transport, mock, tuple } = await fixture({
    recipe: snapshot.recipeKey,
    snapshot,
    size: 768,
    image: png(768),
  });
  const workflow = tuple[2] as Record<string, { inputs: Record<string, unknown> }>;
  expect(workflow['checkpoint']!.inputs['ckpt_name']).toBe('sd_xl_base_1.0.safetensors');
  expect(workflow['positive']!.inputs['text']).toBe('A blue tree');
  expect(workflow['sampler']!.inputs).toMatchObject({
    steps: 20,
    cfg: 7,
    sampler_name: 'euler',
    scheduler: 'normal',
    seed: 42,
  });
  expect(tuple[3]).toMatchObject({ asa_image: { profile_digest: snapshot.digest } });
  const digest = imageWorkflowDigest('A blue tree', 768, 42, marker, snapshot.recipeKey, snapshot);
  const manifest = validateImportedManifest({
    ...snapshot.manifest,
    version: 2,
    defaults: { ...snapshot.manifest.defaults, steps: 24 },
  });
  const changed: AiImageProfileSnapshot = {
    recipeKey: 'sdxl-base-1.0@2',
    digest: profileDefinitionDigest(manifest),
    manifest,
  };
  const result = await transport.recover(id, marker, 768, digest, snapshot.recipeKey, snapshot);
  expect(result.state).toBe('complete');
  expect(result.png?.includes(Buffer.from('private'))).toBe(false);
  await expect(
    transport.recover(id, marker, 768, digest, changed.recipeKey, changed),
  ).rejects.toThrow();
  expect(mock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

it('rejects a copied profile digest and an unregistered recipe before reading an image', async () => {
  const snapshot = builtinImageProfile('sdxl-base-1.0@1')!;
  const { transport, mock } = await fixture({
    recipe: snapshot.recipeKey,
    snapshot,
    size: 768,
    mutate: (entry) => {
      const tuple = entry['prompt'] as unknown[];
      (tuple[3] as { asa_image: Record<string, unknown> }).asa_image['profile_digest'] = '0'.repeat(
        64,
      );
    },
  });
  const digest = imageWorkflowDigest('A blue tree', 768, 42, marker, snapshot.recipeKey, snapshot);
  await expect(
    transport.recover(id, marker, 768, digest, snapshot.recipeKey, snapshot),
  ).rejects.toThrow();
  expect(mock.mock.calls.some(([url]) => String(url).includes('/view'))).toBe(false);
  await expect(transport.dispatch(id, 'Tree', 768, 1, marker, 'unregistered@1')).rejects.toThrow();
  expect(mock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

function knownValidationRejection() {
  return {
    error: {
      type: 'prompt_outputs_failed_validation',
      message: 'Prompt outputs failed validation',
      details: '',
      extra_info: {},
    },
    node_errors: {
      '1': {
        class_type: 'UNETLoader',
        dependent_outputs: ['12'],
        errors: [
          {
            type: 'value_not_in_list',
            message: 'Value not in list',
            details: 'unet_name unavailable',
            extra_info: { input_name: 'unet_name' },
          },
        ],
      },
    },
  };
}
it('recognizes only a confirmed native validation rejection before enqueue and never retries it', async () => {
  const fetchImpl = vi.fn(
    async () =>
      new Response(JSON.stringify(knownValidationRejection()), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
  );
  await expect(
    new ComfyImageTransport({ fetchImpl }).dispatch(id, 'Tree', 768, 1, marker),
  ).rejects.toMatchObject({ code: 'ai_image_dispatch_rejected', uncertain: false });
  expect(fetchImpl).toHaveBeenCalledOnce();
});
it.each([
  'success-status',
  'server-error',
  'proxy-shape',
  'prompt-id',
  'foreign-node',
  'foreign-class',
  'no-errors',
  'not-json-content-type',
  'oversize',
  'redirected',
])(
  'retains an uncertain outcome for %s instead of releasing a possibly occupied GPU slot',
  async (kind) => {
    let value: unknown = knownValidationRejection();
    let status = 400;
    if (kind === 'success-status') status = 200;
    if (kind === 'server-error') status = 503;
    if (kind === 'proxy-shape') value = { error: 'bad request' };
    if (kind === 'prompt-id') value = { ...knownValidationRejection(), prompt_id: id };
    if (kind === 'foreign-node')
      value = {
        ...knownValidationRejection(),
        node_errors: { absent: knownValidationRejection().node_errors['1'] },
      };
    if (kind === 'foreign-class')
      value = {
        ...knownValidationRejection(),
        node_errors: {
          '1': { ...knownValidationRejection().node_errors['1'], class_type: 'OtherLoader' },
        },
      };
    if (kind === 'no-errors') value = { ...knownValidationRejection(), node_errors: {} };
    if (kind === 'oversize')
      value = {
        ...knownValidationRejection(),
        error: { ...knownValidationRejection().error, details: 'x'.repeat(256 * 1024) },
      };
    const fetchImpl = vi.fn(async () => {
      const response = new Response(JSON.stringify(value), {
        status,
        headers: {
          'content-type': kind === 'not-json-content-type' ? 'text/plain' : 'application/json',
        },
      });
      if (kind === 'redirected') Object.defineProperty(response, 'redirected', { value: true });
      return response;
    });
    await expect(
      new ComfyImageTransport({ fetchImpl }).dispatch(id, 'Tree', 768, 1, marker),
    ).rejects.toMatchObject({ code: 'ai_image_dispatch_unknown', uncertain: true });
    expect(fetchImpl).toHaveBeenCalledOnce();
  },
);

it('bounds catalog metadata fanout and fetches each shared native class only once', async () => {
  let active = 0,
    maximum = 0;
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    expect(init?.method).toBe('GET');
    if (String(url).endsWith('/system_stats'))
      return json({ system: { comfyui_version: '0.46.0' } });
    active++;
    maximum = Math.max(maximum, active);
    await Promise.resolve();
    active--;
    return json({});
  });
  const results = await new ComfyImageTransport({ fetchImpl }).compatibilities(
    builtinImageProfiles(),
  );
  expect(results).toHaveLength(3);
  expect(
    results.every((result) => !result.ready && result.issues[0]?.code === 'node_missing'),
  ).toBe(true);
  expect(maximum).toBeLessThanOrEqual(4);
  const urls = fetchImpl.mock.calls.map(([url]) => String(url));
  expect(new Set(urls).size).toBe(urls.length);
  expect(new Set(fetchImpl.mock.calls.map(([, init]) => init?.signal)).size).toBe(1);
});
