import { describe, expect, it, vi } from 'vitest';
import { ComfyUiError, discoverComfyUi } from './ai-comfyui';

const data: Record<string, unknown> = {
  '/system_stats': { system: { comfyui_version: '0.42.1' } },
  '/models/diffusion_models': ['flux-2-klein-4b-fp8.safetensors'],
  '/models/text_encoders': ['qwen_3_4b_fp4_flux2.safetensors'],
  '/models/vae': ['flux2-vae.safetensors'],
  '/models/checkpoints': ['sd_xl_base_1.0.safetensors'],
  '/object_info': {
    UNETLoader: { input: { required: { unet_name: [['flux-2-klein-4b-fp8.safetensors']] } } },
    CLIPLoader: {
      input: {
        required: { clip_name: ['COMBO', { options: ['qwen_3_4b_fp4_flux2.safetensors'] }] },
      },
    },
    VAELoader: { input: { required: { vae_name: [['flux2-vae.safetensors']] } } },
    CheckpointLoaderSimple: {
      input: { required: { ckpt_name: [['sd_xl_base_1.0.safetensors']] } },
    },
  },
};

describe('ComfyUI private read-only detection', () => {
  it('discovers FLUX.2 Klein 4B packages without running a workflow', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      expect(init?.method).toBe('GET');
      expect(init?.redirect).toBe('error');
      const path = new URL(String(url)).pathname;
      return new Response(JSON.stringify(data[path]), { status: 200 });
    });
    const found = await discoverComfyUi('http://host.docker.internal:8188', fetchImpl);
    expect(found.connected).toBe(true);
    expect(found.version).toBe('0.42.1');
    expect(found.fluxKlein4bFound).toBe(true);
    expect(found.diffusionModels).toEqual(['flux-2-klein-4b-fp8.safetensors']);
    expect(found.checkpoints).toEqual(['sd_xl_base_1.0.safetensors']);
    expect(found.nodes).toContain('CheckpointLoaderSimple');
    expect(found.catalogIssues).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(
      fetchImpl.mock.calls.every(
        ([url]) => new URL(String(url)).origin === 'http://host.docker.internal:8188',
      ),
    ).toBe(true);
  });

  it('rejects browser/internet destinations before network access', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(discoverComfyUi('https://example.com', fetchImpl)).rejects.toMatchObject({
      code: 'ai_comfy_url_invalid',
    } satisfies Partial<ComfyUiError>);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not claim a complete model when the encoder is absent', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      const path = new URL(String(url)).pathname;
      return new Response(JSON.stringify(path === '/models/text_encoders' ? [] : data[path]), {
        status: 200,
      });
    });
    expect((await discoverComfyUi('http://127.0.0.1:8188', fetchImpl)).fluxKlein4bFound).toBe(
      false,
    );
  });
  it('detects a remote private GPU without following redirects or running a graph', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async (url) => new Response(JSON.stringify(data[new URL(String(url)).pathname])),
    );
    const result = await discoverComfyUi('http://192.168.10.20:8188', fetchImpl);
    expect(result.baseUrl).toBe('http://192.168.10.20:8188');
    expect(fetchImpl.mock.calls).toHaveLength(6);
  });
  it('does not accept a redirected success or a JSON service without ComfyUI identity', async () => {
    const redirected = () => {
      const response = new Response('{}');
      Object.defineProperty(response, 'redirected', { value: true });
      return response;
    };
    await expect(
      discoverComfyUi(
        'http://192.168.1.20:8188',
        vi.fn(async () => redirected()),
      ),
    ).rejects.toBeInstanceOf(ComfyUiError);
    await expect(
      discoverComfyUi(
        'http://192.168.1.20:8188',
        vi.fn(async () => new Response('[]')),
      ),
    ).rejects.toMatchObject({ code: 'ai_comfy_invalid' });
  });
});

it.each([undefined, '', null, 42, 'x'.repeat(41), 'bad\nversion'])(
  'keeps missing/bad version %s diagnostic when discovery protocol is valid',
  async (version) => {
    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      expect(init?.method).toBe('GET');
      const path = new URL(String(url)).pathname;
      return new Response(
        JSON.stringify(
          path === '/system_stats'
            ? version === undefined
              ? {}
              : { system: { comfyui_version: version } }
            : data[path],
        ),
      );
    });
    const found = await discoverComfyUi('http://127.0.0.1:8188', fetchImpl);
    expect(found.version).toBe('неизвестна');
    expect(found.connected).toBe(true);
    expect(found.fluxKlein4bFound).toBe(true);
  },
);
it('rejects a wrong-service 404 even with optional version metadata', async () => {
  await expect(
    discoverComfyUi(
      'http://127.0.0.1:11434',
      vi.fn(async () => new Response('{}', { status: 404 })),
    ),
  ).rejects.toMatchObject({ code: 'ai_comfy_unavailable' });
});

it.each([404, 405])(
  'falls back from absent optional model routes (%i) to actual loader enums',
  async (status) => {
    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      expect(init?.method).toBe('GET');
      const path = new URL(String(url)).pathname;
      return path.startsWith('/models/')
        ? new Response('{}', { status })
        : new Response(JSON.stringify(data[path]));
    });
    const found = await discoverComfyUi('http://127.0.0.1:8188', fetchImpl);
    expect(found.diffusionModels).toEqual(['flux-2-klein-4b-fp8.safetensors']);
    expect(found.textEncoders).toEqual(['qwen_3_4b_fp4_flux2.safetensors']);
    expect(found.checkpoints).toEqual(['sd_xl_base_1.0.safetensors']);
    expect(found.catalogIssues).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  },
);

it('uses the bounded per-loader endpoint when both catalog route and aggregate object_info are absent', async () => {
  const definitions = data['/object_info'] as Record<string, unknown>;
  const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
    expect(init?.method).toBe('GET');
    const path = new URL(String(url)).pathname;
    if (path === '/object_info' || path.startsWith('/models/'))
      return new Response('{}', { status: 404 });
    if (path.startsWith('/object_info/')) {
      const type = path.slice('/object_info/'.length);
      return new Response(JSON.stringify({ [type]: definitions[type] }));
    }
    return new Response(JSON.stringify(data[path]));
  });
  const result = await discoverComfyUi('http://127.0.0.1:8188', fetchImpl);
  expect(result.checkpoints).toEqual(['sd_xl_base_1.0.safetensors']);
  expect(result.nodes).toContain('CheckpointLoaderSimple');
  expect(result.catalogIssues).toEqual([expect.objectContaining({ category: 'nodes' })]);
  expect(fetchImpl).toHaveBeenCalledTimes(10);
});

it('keeps a failed optional catalog diagnostic without hiding other model families or silently falling back', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async (url) => {
    const path = new URL(String(url)).pathname;
    return path === '/models/text_encoders'
      ? new Response('{}', { status: 500 })
      : new Response(JSON.stringify(data[path]));
  });
  const found = await discoverComfyUi('http://127.0.0.1:8188', fetchImpl);
  expect(found.connected).toBe(true);
  expect(found.textEncoders).toEqual([]);
  expect(found.checkpoints).toEqual(['sd_xl_base_1.0.safetensors']);
  expect(found.diffusionModels).toEqual(['flux-2-klein-4b-fp8.safetensors']);
  expect(found.catalogIssues).toEqual([expect.objectContaining({ category: 'text_encoders' })]);
  expect(
    fetchImpl.mock.calls.some(([url]) => String(url).endsWith('/object_info/CLIPLoader')),
  ).toBe(false);
});

it('bounds aggregate metadata and model arrays while preserving known discovery results', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path === '/object_info') return new Response(' '.repeat(8 * 1024 * 1024 + 1));
    if (path === '/models/text_encoders')
      return new Response(JSON.stringify(Array(201).fill('large.safetensors')));
    return new Response(JSON.stringify(data[path]));
  });
  const found = await discoverComfyUi('http://127.0.0.1:8188', fetchImpl);
  expect(found.nodes).toEqual([]);
  expect(found.textEncoders).toEqual([]);
  expect(found.checkpoints).toEqual(['sd_xl_base_1.0.safetensors']);
  expect(found.catalogIssues.map((issue) => issue.category)).toEqual(['nodes', 'text_encoders']);
});

it('reports observed VRAM without claiming an unmeasured peak or replacing unknown with zero', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async (url) => {
    const path = new URL(String(url)).pathname;
    return new Response(
      JSON.stringify(
        path === '/system_stats'
          ? {
              system: { comfyui_version: '0.46.0' },
              devices: [
                { name: 'RTX 3060', vram_total: 12884901888, vram_free: 1000000000 },
                { name: 'unknown' },
              ],
            }
          : data[path],
      ),
    );
  });
  const found = await discoverComfyUi('http://127.0.0.1:8188', fetchImpl);
  expect(found.devices).toEqual([
    { name: 'RTX 3060', vramTotalBytes: 12884901888, vramFreeBytes: 1000000000 },
    { name: 'unknown', vramTotalBytes: null, vramFreeBytes: null },
  ]);
  expect(found).not.toHaveProperty('peakVram');
});
