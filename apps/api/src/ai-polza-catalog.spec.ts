import { providerUsage, mergeProviderUsage } from './ai-provider-usage';
import { addNativeUsage } from './ai-native-tools';
import { expect, it, vi } from 'vitest';
import { discoverPolzaModels, parsePolzaModels } from './ai-polza-catalog';
import {
  buildAiTextRequest,
  installPolzaModelCatalog,
  supportsAiImageInput,
  supportsAiTools,
} from './ai-model-catalog';
const chat = {
  id: 'qwen/vision',
  name: 'Vision',
  type: 'chat',
  architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
  endpoints: ['/api/v1/chat/completions'],
  top_provider: { supported_parameters: ['tools'], max_completion_tokens: 2048 },
};
it('uses explicit endpoint and modality metadata, never names, for Vision/tools and text selection', () => {
  const rows = parsePolzaModels({
    data: [
      chat,
      {
        ...chat,
        id: 'fake/vision',
        type: 'stt',
        architecture: { input_modalities: ['audio'], output_modalities: ['text'] },
        endpoints: ['/api/v1/audio/transcriptions'],
      },
    ],
  });
  expect(rows[0]).toMatchObject({
    id: 'polza/qwen/vision',
    vision: true,
    tools: true,
    maxOutputTokens: 2048,
    selected: false,
  });
  expect(rows[1]).toMatchObject({ kind: 'stt', vision: false, tools: false });
  installPolzaModelCatalog({
    version: 1,
    checkedAt: '2026-11-02T00:00:00Z',
    credentialCurrent: true,
    items: rows.map((m) => ({ ...m, selected: m.kind === 'chat' })),
  });
  const request = buildAiTextRequest(
    'polza',
    'polza/qwen/vision',
    [{ role: 'user', content: 'Check' }],
    'Test',
    true,
    ['data:image/png;base64,aA=='],
  );
  expect(request.url).toBe('https://polza.ai/api/v1/chat/completions');
  expect(request.body).toMatchObject({ model: 'qwen/vision', max_tokens: 2048, stream: true });
  expect(supportsAiImageInput('polza', 'polza/qwen/vision')).toBe(true);
  expect(supportsAiTools('polza', 'polza/qwen/vision')).toBe(true);
  expect(() => buildAiTextRequest('polza', 'polza/fake/vision', [], '', true)).toThrow();
});
it.each([
  ['image', ['text'], ['image'], '/api/v1/media', 'image'],
  ['3d', ['text'], ['3d'], '/api/v1/media', '3d'],
  ['3d', ['text'], ['image'], '/api/v1/media', 'other'],
  ['video', ['text'], ['video', 'text'], '/api/v1/media', 'video'],
  ['stt', ['audio'], ['transcription'], '/api/v1/audio/transcriptions', 'stt'],
  ['video', ['text'], ['video'], '/api/v1/chat/completions', 'other'],
  ['chat', ['text'], ['image'], '/api/v1/chat/completions', 'other'],
] as const)(
  'classifies Polza %s models by modality and endpoint',
  (type, inputs, outputs, endpoint, kind) => {
    expect(
      parsePolzaModels({
        data: [
          {
            ...chat,
            type,
            architecture: { input_modalities: inputs, output_modalities: outputs },
            endpoints: [endpoint],
          },
        ],
      })[0],
    ).toMatchObject({ kind, vision: false, tools: false, selected: false });
  },
);
it.each([
  { data: [chat, chat] },
  { data: [{ ...chat, id: 'https://evil.test/key' }] },
  { data: [chat], has_more: true },
  { data: Array(1201).fill(chat) },
])('rejects ambiguous, injected or truncated metadata', (raw) =>
  expect(() => parsePolzaModels(raw)).toThrow(),
);
it('bounds transfer, pins the vendor origin and does not follow redirects', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data: [chat] })));
  expect(await discoverPolzaModels('test-only', fetcher)).toHaveLength(1);
  expect(fetcher).toHaveBeenCalledWith(
    'https://polza.ai/api/v1/models',
    expect.objectContaining({ method: 'GET', redirect: 'error' }),
  );
  await expect(
    discoverPolzaModels('test-only', async () => new Response('x'.repeat(2 * 1024 * 1024 + 1))),
  ).rejects.toThrow('TOO_LARGE');
  await expect(
    discoverPolzaModels('test-only', async () => new Response('', { status: 401 })),
  ).rejects.toThrow('UNAVAILABLE');
});

it.each([
  [65536, 32768, 32768],
  [13000, 16384, 13000],
  [undefined, 32768, 8192],
  [32768, undefined, 8192],
  [32768, 2048, 2048],
] as const)(
  'caps a file step by catalogue and tool policy (%s, %s)',
  (maximum, configured, effective) => {
    const items = parsePolzaModels({
      data: [{ ...chat, top_provider: { ...chat.top_provider, max_completion_tokens: maximum } }],
    });
    installPolzaModelCatalog({ version: 2, checkedAt: null, credentialCurrent: true, items });
    expect(
      buildAiTextRequest('polza', 'polza/qwen/vision', [], '', true, [], configured).body
        .max_tokens,
    ).toBe(effective);
  },
);

it('keeps tier conditions and effective context prices, with no arbitrary provider metadata', () => {
  const prices = {
    currency: 'RUB',
    prompt_per_million: '15.00',
    completion_per_million: '100',
    overrides: [{ min_prompt_tokens: 45000, prompt_per_million: 33 }],
    tiers: [{ conditions: ['image_resolution=2K'], cost_rub: '4.50000000' }],
    secret: 'unused',
  };
  const model = (pricing: unknown) =>
    parsePolzaModels({ data: [{ ...chat, top_provider: { ...chat.top_provider, pricing } }] })[0]!;
  expect(model(prices).prices).toEqual([
    { unit: 'prompt_per_million', rub: 15, conditions: [] },
    { unit: 'completion_per_million', rub: 100, conditions: [] },
    { unit: 'prompt_per_million', rub: 33, conditions: ['min_prompt_tokens=45000'] },
    { unit: 'per_request', rub: 4.5, conditions: ['image_resolution=2K'] },
  ]);
  expect(model({ ...prices, currency: 'USD' }).prices).toBeUndefined();
  expect(model({ currency: 'RUB', per_request: -1 }).prices).toBeUndefined();
});
it('merges repeated stream frames once, sums paid rounds and preserves unknown charges', () => {
  const first = providerUsage('polza', { usage: { prompt_tokens: 10, cost_rub: '0.013' } });
  const next = providerUsage('polza', { usage: { completion_tokens: 2, cost: 0.09 } });
  expect(mergeProviderUsage(first, first)?.costRub).toBe(0.013);
  expect(addNativeUsage(first, next).costRub).toBe(0.103);
  expect(addNativeUsage(first, undefined).costRub).toBeUndefined();
  expect(providerUsage('openai', { usage: { cost: 20 } })?.costRub).toBeUndefined();
  expect(providerUsage('polza', { usage: { cost_rub: 0 } })?.costRub).toBe(0);
});
