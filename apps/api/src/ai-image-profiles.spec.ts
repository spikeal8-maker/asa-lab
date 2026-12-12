import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AiImageProfileManifest, AiImageProfileSnapshot } from '@asa-lab/contracts';
import {
  AiImageProfileError,
  builtinImageProfile,
  builtinImageProfiles,
  canonicalProfileDefinition,
  checkProfileCompatibility,
  comfyModelEnum,
  compileProfile,
  profileDefinitionDigest,
  validateImportedManifest,
  validateProfileSnapshot,
} from './ai-image-profiles.js';

type EditableManifest = Omit<
  {
    -readonly [Key in keyof AiImageProfileManifest]: AiImageProfileManifest[Key];
  },
  'workflow'
> & {
  workflow: Record<
    string,
    { class_type: string; inputs: Record<string, unknown>; _meta?: unknown }
  >;
};
const marker = 'ASA_12345678123442348234123456789012';
function imported(): EditableManifest {
  const result = structuredClone(
    builtinImageProfile('sdxl-base-1.0@1')!.manifest,
  ) as EditableManifest;
  result.id = 'studio-sdxl';
  return result;
}
function snapshot(raw: unknown = imported()): AiImageProfileSnapshot {
  const manifest = validateImportedManifest(raw);
  return {
    recipeKey: `${manifest.id}@${manifest.version}`,
    digest: profileDefinitionDigest(manifest),
    manifest,
  };
}
const OUTPUTS: Record<string, string[]> = {
  CheckpointLoaderSimple: ['MODEL', 'CLIP', 'VAE'],
  UNETLoader: ['MODEL'],
  CLIPLoader: ['CLIP'],
  VAELoader: ['VAE'],
  CLIPTextEncode: ['CONDITIONING'],
  BasicGuider: ['GUIDER'],
  EmptyLatentImage: ['LATENT'],
  EmptyFlux2LatentImage: ['LATENT'],
  RandomNoise: ['NOISE'],
  Flux2Scheduler: ['SIGMAS'],
  KSamplerSelect: ['SAMPLER'],
  SamplerCustomAdvanced: ['LATENT', 'LATENT'],
  KSampler: ['LATENT'],
  ModelSamplingAuraFlow: ['MODEL'],
  VAEDecode: ['IMAGE'],
  SaveImage: ['IMAGE'],
};
interface TestNodeInfo {
  input: { required: Record<string, unknown[]>; optional?: Record<string, unknown[]> };
  output: string[];
  output_is_list: boolean[];
  output_node: boolean;
  python_module: string;
}
function capabilities(profile: AiImageProfileSnapshot): Record<string, TestNodeInfo> {
  const result: Record<string, TestNodeInfo> = {};
  for (const node of Object.values(profile.manifest.workflow)) {
    const required = Object.fromEntries(
      Object.entries(node.inputs).map(([name, value]) => {
        if (Array.isArray(value))
          return [name, [OUTPUTS[profile.manifest.workflow[value[0]]!.class_type]![value[1]]]];
        if (typeof value === 'number')
          return [
            name,
            [
              name === 'cfg' || name === 'shift' || name === 'denoise' ? 'FLOAT' : 'INT',
              { min: 0, max: 0xffffffff },
            ],
          ];
        return [name, [name === 'text' || name === 'filename_prefix' ? 'STRING' : [value]]];
      }),
    );
    result[node.class_type] = {
      input: { required },
      output: [...OUTPUTS[node.class_type]!],
      output_is_list: OUTPUTS[node.class_type]!.map(() => false),
      output_node: node.class_type === 'SaveImage',
      python_module: 'nodes',
    };
  }
  return result;
}

describe('immutable safe image profile templates', () => {
  it('ships three distinct profiles and preserves isolated manifest copies', () => {
    const profiles = builtinImageProfiles();
    expect(profiles.map((profile) => profile.recipeKey)).toEqual([
      'flux2-klein-4b-v1',
      'flux2-klein-4b-fp8-izo-v1',
      'sdxl-base-1.0@1',
    ]);
    expect(
      profiles[0]!.manifest.models.some(
        (model) => model.filename === 'qwen_3_4b_fp4_flux2.safetensors',
      ),
    ).toBe(true);
    expect(profiles[1]!.manifest.defaults).toMatchObject({
      steps: 4,
      cfg: 1,
      sampler: 'er_sde',
      scheduler: 'simple',
    });
    expect(profiles[2]!.manifest.models).toEqual([
      {
        role: 'checkpoint',
        nodeId: 'checkpoint',
        input: 'ckpt_name',
        filename: 'sd_xl_base_1.0.safetensors',
      },
    ]);
    (profiles[2]!.manifest.workflow['sampler']!.inputs as Record<string, unknown>)['steps'] = 999;
    expect(builtinImageProfile('sdxl-base-1.0@1')!.manifest.defaults.steps).toBe(20);
  });
  it('strips runtime prompt, seed, output prefix and editor metadata before immutable storage', () => {
    const manifest = imported();
    manifest.workflow['positive']!.inputs['text'] = 'PRIVATE PROMPT FROM EXPORTED JOB';
    manifest.workflow['sampler']!.inputs['seed'] = 98421;
    manifest.workflow['output']!.inputs['filename_prefix'] = '../../not-an-authorized-output';
    manifest.workflow['positive']!._meta = { title: 'PRIVATE EXPORT TITLE' };
    const saved = snapshot(manifest);
    const definition = canonicalProfileDefinition(saved.manifest);
    expect(definition).not.toContain('PRIVATE');
    expect(definition).not.toContain('98421');
    expect(definition).not.toContain('not-an-authorized-output');
    expect(definition).not.toContain('_meta');
    expect(createHash('sha256').update(definition, 'utf8').digest('hex')).toBe(saved.digest);
    const workflow = compileProfile(saved, { prompt: 'A blue tree', size: 1280, seed: 42, marker });
    expect(workflow['positive']!.inputs['text']).toBe('A blue tree');
    expect(workflow['sampler']!.inputs['seed']).toBe(42);
    expect(workflow['latent']!.inputs).toMatchObject({ width: 1280, height: 720, batch_size: 1 });
    expect(workflow['output']!.inputs['filename_prefix']).toBe(marker);
    expect(saved.manifest.workflow['positive']!.inputs['text']).toBe('');
  });
  it('adds another installed checkpoint as data and requires a different immutable digest', () => {
    const old = snapshot();
    const updated = imported();
    updated.version = 2;
    updated.workflow['checkpoint']!.inputs['ckpt_name'] = 'studio/model-v2.safetensors';
    updated.models = [
      {
        nodeId: 'checkpoint',
        input: 'ckpt_name',
        role: 'checkpoint',
        filename: 'studio/model-v2.safetensors',
      },
    ];
    updated.defaults = { ...updated.defaults, steps: 24, cfg: 6 };
    const next = snapshot(updated);
    expect(next.recipeKey).toBe('studio-sdxl@2');
    expect(next.digest).not.toBe(old.digest);
    expect(
      compileProfile(next, { prompt: 'A tree', size: 768, seed: 1, marker })['sampler']!.inputs[
        'steps'
      ],
    ).toBe(24);
    expect(
      compileProfile(old, { prompt: 'A tree', size: 768, seed: 1, marker })['sampler']!.inputs[
        'steps'
      ],
    ).toBe(20);
  });
  it.each([
    '../../model.safetensors',
    '/tmp/model.safetensors',
    'C:\\models\\model.safetensors',
    'safe/../model.safetensors',
    'safe\\..\\model.safetensors',
    'https://host/model.safetensors',
    'model.ckpt',
    '%2e%2e/model.safetensors',
  ])('rejects unsafe model path %s even before capability discovery', (filename) => {
    const raw = imported();
    raw.workflow['checkpoint']!.inputs['ckpt_name'] = filename;
    raw.models = [{ ...raw.models[0]!, filename }];
    expect(() => snapshot(raw)).toThrow(AiImageProfileError);
  });
  it.each([
    'PythonExecute',
    'LoadImage',
    'LoadLatent',
    'HTTPDownload',
    'SaveTextFile',
    'unknown.CustomNode',
  ])('never grants execution from an imported class name: %s', (type) => {
    const raw = imported();
    raw.workflow['checkpoint']!.class_type = type;
    expect(() => snapshot(raw)).toThrow(AiImageProfileError);
  });
  it('rejects cycles, missing links, mismatched ports and disconnected executable nodes', () => {
    const cycle = structuredClone(
      builtinImageProfile('flux2-klein-4b-fp8-izo-v1')!.manifest,
    ) as EditableManifest;
    cycle.workflow['8']!.inputs['model'] = ['8', 0];
    expect(() => snapshot(cycle)).toThrow(AiImageProfileError);
    const missing = imported();
    missing.workflow['sampler']!.inputs['model'] = ['absent', 0];
    expect(() => snapshot(missing)).toThrow(AiImageProfileError);
    const mismatch = imported();
    mismatch.workflow['decode']!.inputs['vae'] = ['checkpoint', 0];
    expect(() => snapshot(mismatch)).toThrow(AiImageProfileError);
    const disconnected = imported();
    disconnected.workflow['unused'] = {
      class_type: 'CLIPTextEncode',
      inputs: { clip: ['checkpoint', 1], text: '' },
    };
    expect(() => snapshot(disconnected)).toThrow(AiImageProfileError);
  });
  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf'])(
    'rejects an inherited workflow source %s with a typed link issue',
    (sourceId) => {
      const raw = imported();
      raw.workflow['sampler']!.inputs['model'] = [sourceId, 0];
      try {
        snapshot(raw);
        expect.fail('Expected an absent own source node to be rejected');
      } catch (error) {
        expect(error).toBeInstanceOf(AiImageProfileError);
        expect(error).toMatchObject({
          issue: {
            code: 'profile_link_type',
            nodeId: 'sampler',
            input: 'model',
            remedy: expect.stringContaining('все узлы должны существовать'),
          },
        });
      }
    },
  );
  it('preserves a real own workflow node named toString through validation and compilation', () => {
    const raw = imported();
    raw.workflow['toString'] = raw.workflow['positive']!;
    delete raw.workflow['positive'];
    raw.workflow['sampler']!.inputs['positive'] = ['toString', 0];
    raw.slots = { ...raw.slots, prompt: [{ nodeId: 'toString', input: 'text' }] };
    const profile = snapshot(raw);
    const workflow = compileProfile(profile, { prompt: 'A blue tree', size: 768, seed: 1, marker });
    expect(Object.hasOwn(workflow, 'toString')).toBe(true);
    expect(workflow['toString']).toMatchObject({
      class_type: 'CLIPTextEncode',
      inputs: { text: 'A blue tree' },
    });
    expect(workflow['sampler']!.inputs['positive']).toEqual(['toString', 0]);
    expect(checkProfileCompatibility(profile, capabilities(profile)).ready).toBe(true);
  });
  it('rejects batch amplification, multiple saves, undeclared or ambiguous runtime slots', () => {
    const batch = imported();
    batch.workflow['latent']!.inputs['batch_size'] = 2;
    expect(() => snapshot(batch)).toThrow(AiImageProfileError);
    const saves = imported();
    saves.workflow['otherOutput'] = { ...saves.workflow['output']! };
    expect(() => snapshot(saves)).toThrow(AiImageProfileError);
    const missing = imported();
    missing.slots = { ...missing.slots, prompt: [] };
    expect(() => snapshot(missing)).toThrow(AiImageProfileError);
    const duplicate = imported();
    duplicate.slots = { ...duplicate.slots, negativePrompt: duplicate.slots.prompt };
    expect(() => snapshot(duplicate)).toThrow(AiImageProfileError);
    const hidden = imported();
    hidden.workflow['output']!.inputs['extra_pnginfo'] = 'private';
    expect(() => snapshot(hidden)).toThrow(AiImageProfileError);
  });
  it('rejects GUI workflow, excessive nodes, executable values and prototype keys', () => {
    expect(() => snapshot({ ...imported(), workflow: { nodes: [], links: [] } })).toThrow(
      /формате ComfyUI API/,
    );
    const huge = imported();
    for (let index = 0; index < 65; index++)
      huge.workflow['extra' + index] = { class_type: 'CLIPTextEncode', inputs: {} };
    expect(() => snapshot(huge)).toThrow(/64/);
    expect(() => snapshot({ ...imported(), name: () => 'bad' })).toThrow(AiImageProfileError);
    const polluted = JSON.parse(
      JSON.stringify(imported()).replace('"workflow":{', '"workflow":{"__proto__":{},'),
    );
    expect(() => snapshot(polluted)).toThrow(AiImageProfileError);
    expect({}.toString).toBe(Object.prototype.toString);
  });
  it('does not silently accept tampered snapshot digest, defaults, identifiers or unsupported runtime dimensions', () => {
    const saved = snapshot();
    expect(() => validateProfileSnapshot({ ...saved, digest: '0'.repeat(64) })).toThrow(
      AiImageProfileError,
    );
    expect(() => validateProfileSnapshot({ ...saved, recipeKey: 'other@1' })).toThrow(
      AiImageProfileError,
    );
    expect(() =>
      validateProfileSnapshot({
        ...saved,
        manifest: { ...saved.manifest, defaults: { ...saved.manifest.defaults, steps: 21 } },
      }),
    ).toThrow(AiImageProfileError);
    expect(() => compileProfile(saved, { prompt: 'Tree', size: 512, seed: 1, marker })).toThrow(
      AiImageProfileError,
    );
    expect(() =>
      compileProfile(saved, { prompt: 'Tree', size: 768, seed: 1, marker: '../out' }),
    ).toThrow(AiImageProfileError);
    expect(() =>
      compileProfile(saved, { prompt: 'Tree', size: 768, seed: 0x1_0000_0000, marker }),
    ).toThrow(AiImageProfileError);
  });
  it('matches SQL version and canonical UTF-8 byte limits independently of raw import size', () => {
    expect(snapshot({ ...imported(), version: 999999 }).manifest.version).toBe(999999);
    expect(() => snapshot({ ...imported(), version: 1000000 })).toThrow(AiImageProfileError);
    const chain = (count: number) => {
      const raw = imported();
      raw.defaults = { ...raw.defaults, negativePrompt: '界'.repeat(3000) };
      const negative = [...raw.slots.negativePrompt!];
      let previous = 'negative';
      for (let index = 0; index < count; index++) {
        const text = 'extraText' + index,
          combine = 'combine' + index;
        raw.workflow[text] = {
          class_type: 'CLIPTextEncode',
          inputs: { clip: ['checkpoint', 1], text: '' },
        };
        raw.workflow[combine] = {
          class_type: 'ConditioningCombine',
          inputs: { conditioning_1: [previous, 0], conditioning_2: [text, 0] },
        };
        negative.push({ nodeId: text, input: 'text' });
        previous = combine;
      }
      raw.workflow['sampler']!.inputs['negative'] = [previous, 0];
      raw.slots = { ...raw.slots, negativePrompt: negative };
      return raw;
    };
    expect(
      Buffer.byteLength(canonicalProfileDefinition(snapshot(chain(4)).manifest), 'utf8'),
    ).toBeLessThanOrEqual(65536);
    const tooLarge = chain(6);
    expect(Buffer.byteLength(JSON.stringify(tooLarge), 'utf8')).toBeLessThan(256 * 1024);
    try {
      snapshot(tooLarge);
      expect.fail('Expected canonical byte limit rejection');
    } catch (error) {
      expect(error).toMatchObject({ issue: { code: 'profile_definition_limit' } });
    }
  });
});

describe('used-port capability compatibility', () => {
  it.each(builtinImageProfiles())(
    'accepts native capabilities for $recipeKey without a version gate',
    (profile) => {
      expect(checkProfileCompatibility(profile, capabilities(profile))).toMatchObject({
        ready: true,
        reason: null,
        checkedSizes: profile.manifest.sizes,
      });
    },
  );
  it.each(
    ['KSampler', 'SaveImage'].flatMap((classType) =>
      ['true', 'false', 0, 1, null, undefined].map((value) => ({ classType, value })),
    ),
  )('rejects non-boolean output_node=$value on $classType', ({ classType, value }) => {
    const profile = snapshot();
    const info = capabilities(profile);
    const malformed = {
      ...info,
      [classType]: {
        ...info[classType],
        output_node: value,
        ...(classType === 'SaveImage' ? { output: [] } : {}),
      },
    };
    expect(checkProfileCompatibility(profile, malformed)).toMatchObject({
      ready: false,
      checkedSizes: [],
      issues: [
        {
          code: 'node_output_metadata',
          nodeId: classType === 'SaveImage' ? 'output' : 'sampler',
          message: expect.stringContaining('output_node'),
          remedy: expect.stringContaining('boolean'),
        },
      ],
    });
  });
  it.each(builtinImageProfiles())(
    'accepts absent legacy and boolean current SaveImage metadata for $recipeKey',
    (profile) => {
      const info = capabilities(profile);
      const legacy: Partial<TestNodeInfo> = {
        ...info['SaveImage'],
        output: [],
        output_is_list: [],
      };
      delete legacy.output_node;
      expect(checkProfileCompatibility(profile, { ...info, SaveImage: legacy }).ready).toBe(true);
      expect(checkProfileCompatibility(profile, info).ready).toBe(true);
    },
  );
  it('accepts the ComfyUI 0.46 optional AuraFlow sampling field and unconsumed outputs', () => {
    const profile = builtinImageProfile('flux2-klein-4b-fp8-izo-v1')!;
    const info = capabilities(profile);
    info['ModelSamplingAuraFlow'].input.optional = { sampling: [['flow', 'img_to_img_velocity']] };
    info['UNETLoader'].output.push('NEW_METADATA');
    info['UNETLoader'].output_is_list.push(true);
    info['SaveImage'].output = ['IMAGE', 'NEW_OUTPUT'];
    info['SaveImage'].output_is_list = [true, true];
    expect(checkProfileCompatibility(profile, info).ready).toBe(true);
  });
  it.each([
    { required: 'MODEL', optional: 'CLIP', ready: true },
    { required: 'CLIP', optional: 'MODEL', ready: false },
  ])(
    'uses required $required rather than duplicate optional $optional for a consumed port',
    ({ required, optional, ready }) => {
      const profile = snapshot();
      const info = capabilities(profile);
      info['KSampler'].input.required.model = [required];
      info['KSampler'].input.optional = { model: [optional] };
      const checked = checkProfileCompatibility(profile, info);
      expect(checked.ready).toBe(ready);
      if (!ready)
        expect(checked.issues).toContainEqual(
          expect.objectContaining({ code: 'output_port', nodeId: 'sampler', input: 'model' }),
        );
    },
  );
  it.each([
    { requiredMax: 80, optionalMax: 5, ready: true },
    { requiredMax: 5, optionalMax: 80, ready: false },
  ])(
    'uses required steps maximum $requiredMax rather than duplicate optional $optionalMax',
    ({ requiredMax, optionalMax, ready }) => {
      const profile = snapshot();
      const info = capabilities(profile);
      info['KSampler'].input.required.steps = ['INT', { min: 1, max: requiredMax }];
      info['KSampler'].input.optional = { steps: ['INT', { min: 1, max: optionalMax }] };
      const checked = checkProfileCompatibility(profile, info);
      expect(checked.ready).toBe(ready);
      expect(checked.parameters).toContainEqual(
        expect.objectContaining({ key: 'steps', min: 1, max: requiredMax, value: 20 }),
      );
      if (!ready)
        expect(checked.issues).toContainEqual(
          expect.objectContaining({ code: 'input_range', nodeId: 'sampler', input: 'steps' }),
        );
    },
  );
  it.each([true, false])(
    'uses required model enum consistently for discovery and compatibility (available=%s)',
    (available) => {
      const profile = snapshot();
      const info = capabilities(profile);
      const filename = profile.manifest.models[0]!.filename;
      const required = available ? filename : 'other.safetensors';
      const optional = available ? 'other.safetensors' : filename;
      info['CheckpointLoaderSimple'].input.required.ckpt_name = [[required]];
      info['CheckpointLoaderSimple'].input.optional = { ckpt_name: [[optional]] };
      expect(comfyModelEnum(info['CheckpointLoaderSimple'], 'ckpt_name')).toEqual([required]);
      const checked = checkProfileCompatibility(profile, info);
      expect(checked.ready).toBe(available);
      if (!available)
        expect(checked.issues).toContainEqual(
          expect.objectContaining({
            code: 'model_missing',
            nodeId: 'checkpoint',
            input: 'ckpt_name',
          }),
        );
    },
  );
  it('uses an optional model enum only when the required key is absent', () => {
    const optional = { ckpt_name: [['sd_xl_base_1.0.safetensors']] };
    expect(
      comfyModelEnum({ input: { required: { ckpt_name: null }, optional } }, 'ckpt_name'),
    ).toBeNull();
    expect(comfyModelEnum({ input: { required: {}, optional } }, 'ckpt_name')).toEqual([
      'sd_xl_base_1.0.safetensors',
    ]);
  });
  it('rejects a changed consumed output, list semantics and newly required inputs with remedies', () => {
    const profile = snapshot();
    for (const change of ['output', 'list', 'required', 'custom'] as const) {
      const info = capabilities(profile);
      if (change === 'output') info['CheckpointLoaderSimple'].output[1] = 'MODEL';
      if (change === 'list') info['CheckpointLoaderSimple'].output_is_list[1] = true;
      if (change === 'required') info['KSampler'].input.required['new_required'] = ['INT'];
      if (change === 'custom') info['KSampler'].python_module = 'custom_nodes.evil';
      const checked = checkProfileCompatibility(profile, info);
      expect(checked.ready).toBe(false);
      expect(checked.issues[0]!.remedy.length).toBeGreaterThan(10);
    }
  });
  it('reports an absent exact model without suppressing independent profiles or valid parameter controls', () => {
    const sdxl = snapshot(),
      flux = builtinImageProfile('flux2-klein-4b-fp8-izo-v1')!;
    const info = { ...capabilities(flux), ...capabilities(sdxl) };
    info['CheckpointLoaderSimple'].input.required.ckpt_name = [['other.safetensors']];
    const failed = checkProfileCompatibility(sdxl, info);
    expect(failed).toMatchObject({
      ready: false,
      issues: [expect.objectContaining({ code: 'model_missing' })],
    });
    expect(failed.parameters.map((parameter) => parameter.key)).toContain('steps');
    expect(checkProfileCompatibility(flux, capabilities(flux)).ready).toBe(true);
  });
  it('normalizes old enum and COMBO metadata while deriving only present architecture controls', () => {
    const sdxl = snapshot(),
      info = capabilities(sdxl);
    info['KSampler'].input.required.sampler_name = ['COMBO', { options: ['euler', 'dpmpp_2m'] }];
    info['KSampler'].input.required.steps = ['INT', { min: 1, max: 80, step: 1 }];
    const checked = checkProfileCompatibility(sdxl, info);
    expect(checked.ready).toBe(true);
    expect(checked.parameters).toContainEqual({
      key: 'sampler',
      kind: 'enum',
      values: ['euler', 'dpmpp_2m'],
      value: 'euler',
    });
    expect(checked.parameters).toContainEqual({
      key: 'steps',
      kind: 'integer',
      min: 1,
      max: 80,
      step: 1,
      value: 20,
    });
    const fp4 = builtinImageProfile('flux2-klein-4b-v1')!;
    expect(
      checkProfileCompatibility(fp4, capabilities(fp4)).parameters.map(
        (parameter) => parameter.key,
      ),
    ).toEqual(['steps', 'sampler']);
  });
  it('validates every declared size and never invents a successful GPU probe', () => {
    const profile = snapshot(),
      info = capabilities(profile);
    info['EmptyLatentImage'].input.required.width = ['INT', { min: 64, max: 1024 }];
    const failure = checkProfileCompatibility(profile, info);
    expect(failure.ready).toBe(false);
    expect(failure.issues[0]!.code).toBe('input_range');
    const smaller = snapshot({ ...profile.manifest, sizes: [768, 1024] });
    expect(checkProfileCompatibility(smaller, info)).toMatchObject({
      ready: true,
      checkedSizes: [768, 1024],
    });
    expect(checkProfileCompatibility(smaller, info)).not.toHaveProperty('approvedSizes');
  });
});
