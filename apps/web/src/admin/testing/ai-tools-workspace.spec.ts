// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AI_TOOL_IDS } from '@asa-lab/contracts';
import { readFileSync } from 'node:fs';
import { AdminAiTools } from '../AdminAiTools';
import { call } from '../admin-api';

vi.mock('../admin-api', () => ({ call: vi.fn() }));
vi.mock('../AdminAiToolProbe', () => ({ AdminAiToolProbe: () => null }));
const imageManifest = JSON.parse(
  [
    ...readFileSync('migrations/0341_ai_image_profiles.sql', 'utf8').matchAll(
      /\$asa_profile\$(.*?)\$asa_profile\$/gs,
    ),
  ][1]![1]!,
);
const imageConfig = {
  configurationVersion: 2,
  enabled: true,
  ready: true,
  reason: null,
  dailyLimit: 10,
  globalConcurrency: 1,
  recipe: 'flux2-klein-4b-fp8-izo-v1',
  sizes: [768],
};
const imageCatalog = {
  registryVersion: 1,
  endpointRevision: 1,
  endpointFingerprint: 'a'.repeat(64),
  activeRecipe: imageConfig.recipe,
  probeDailyLimit: 10,
  probeRemainingToday: 10,
  profiles: [
    {
      recipe: imageConfig.recipe,
      name: imageManifest.name,
      architecture: imageManifest.architecture,
      sizes: imageManifest.sizes,
      ready: true,
      reason: null,
      manifest: imageManifest,
      digest: 'b'.repeat(64),
      availableToUsers: true,
      publishedSizes: [768],
      approvedSizes: [],
      legacyEnabled: true,
      issues: [],
      parameters: [],
    },
  ],
  discovery: {
    connected: true,
    version: '0.46.0',
    reason: null,
    diffusionModels: [],
    textEncoders: [],
    vaeModels: [],
    checkpoints: [],
    nodes: [],
  },
};
const policy = {
  schemaVersion: 1,
  configurationVersion: 7,
  tools: AI_TOOL_IDS.map((id) => ({
    id,
    label: id,
    enabled: true,
    instructions: '',
    available: true,
    reason: null,
    parameters: ['query'],
    resultDescription: 'Result',
    hardLimits: ['Owned scope'],
  })),
};
const network = {
  schemaVersion: 1,
  provider: 'searxng',
  configurationVersion: 4,
  enabled: true,
  configured: true,
  weatherEnabled: true,
  weatherConfigured: true,
  operationsPerHour: 100,
  resultsLimit: 8,
  pagesLimit: 2,
  pageCharLimit: 4500,
  allowedDomains: [],
  blockedDomains: [],
  searchInstructions: '',
};
let root: Root;
let host: HTMLDivElement;
const dirty = vi.fn();
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  dirty.mockReset();
  vi.mocked(call)
    .mockReset()
    .mockImplementation(async (path) => ({
      ok: true,
      status: 200,
      data: path.endsWith('/images/catalog')
        ? imageCatalog
        : path.endsWith('/images')
          ? imageConfig
          : path.endsWith('tool-policy')
            ? policy
            : network,
    }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(AdminAiTools, {
        principalId: 'test-admin',
        onAccessDenied: vi.fn(),
        onDirtyChange: dirty,
      }),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function select(id: string) {
  await act(async () => host.querySelector<HTMLButtonElement>('#ai-tool-tab-' + id)!.click());
}
async function enter(selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('retains instruction and network drafts across tool tabs without exposing switches in the detailed editor', async () => {
  await enter('[aria-label="Результатов поиска"]', '5');
  await select('weather');
  const weather = host.querySelector<HTMLElement>('article[aria-label="Погода"]')!;
  expect(weather.querySelector('input[type=checkbox]')).toBeNull();
  const area = weather.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      area,
      'Краткий прогноз.',
    );
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await select('web_search');
  expect(host.querySelector<HTMLInputElement>('[aria-label="Результатов поиска"]')!.value).toBe(
    '5',
  );
  expect(weather.hidden).toBe(true);
  expect(weather.querySelector('textarea')!.value).toBe('Краткий прогноз.');
  expect(dirty).toHaveBeenLastCalledWith(true);
  await act(async () =>
    host
      .querySelector('.asa-ai-tools form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  const writes = vi.mocked(call).mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(writes).toHaveLength(1);
  const payload = JSON.parse(String(writes[0]![1]!.body));
  expect(payload.expectedConfigurationVersion).toBe(7);
  expect(payload.tools.map((tool: { id: string }) => tool.id)).toEqual(AI_TOOL_IDS);
  expect(payload.tools.find((tool: { id: string }) => tool.id === 'weather')).toMatchObject({
    enabled: true,
    instructions: 'Краткий прогноз.',
  });
  // Saving access must not also submit the unsaved network configuration.
  expect(writes[0]![0]).toBe('/api/admin/v1/ai/tool-policy');
});

it('shows page-reading limits on its own tab and preserves hidden network values when saving', async () => {
  await select('read_page');
  const results = host.querySelector<HTMLInputElement>('[aria-label="Результатов поиска"]')!;
  expect(results.closest('label')!.hidden).toBe(true);
  const pages = host.querySelector<HTMLInputElement>('[aria-label="Страниц для чтения"]')!;
  expect(pages.closest('label')!.hidden).toBe(false);
  await enter('[aria-label="Страниц для чтения"]', '1');
  await act(async () =>
    host
      .querySelector('.asa-ai-web-admin form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  const write = vi.mocked(call).mock.calls.find(([, init]) => init?.method === 'PUT')!;
  expect(JSON.parse(String(write[1]!.body))).toMatchObject({
    configurationVersion: 4,
    pagesLimit: 1,
    resultsLimit: 8,
    pageCharLimit: 4500,
    weatherEnabled: true,
  });
});

it('supports keyboard selection without dropping the current draft', async () => {
  await enter('[aria-label="Результатов поиска"]', '4');
  const first = host.querySelector<HTMLButtonElement>('#ai-tool-tab-web_search')!;
  await act(async () =>
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })),
  );
  expect(document.activeElement?.id).toBe('ai-tool-tab-read_page');
  expect(host.querySelector('[aria-selected=true]')?.id).toBe('ai-tool-tab-read_page');
  expect(host.querySelector<HTMLInputElement>('[aria-label="Результатов поиска"]')!.value).toBe(
    '4',
  );
});

it('keeps the real compact image settings draft across tool tabs and saves only the image configuration', async () => {
  await select('generate_image');
  expect(host.querySelector('[aria-label="Профиль по умолчанию"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Каталог профилей"]')).toBeNull();
  expect(host.querySelector('[aria-label="Workflow JSON"]')).toBeNull();
  await enter('.asa-image-settings-panel input[type=number]', '17');
  await select('weather');
  expect(host.querySelector('.asa-image-settings-panel')!.parentElement!.hidden).toBe(true);
  await select('generate_image');
  expect(
    host.querySelector<HTMLInputElement>('.asa-image-settings-panel input[type=number]')!.value,
  ).toBe('17');
  expect(dirty).toHaveBeenLastCalledWith(true);
  await act(async () =>
    host
      .querySelector('.asa-image-settings-panel form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  const writes = vi.mocked(call).mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(writes).toHaveLength(1);
  expect(writes[0]![0]).toBe('/api/admin/v1/ai/images');
  expect(JSON.parse(String(writes[0]![1]!.body))).toMatchObject({
    configurationVersion: 2,
    recipe: imageConfig.recipe,
    dailyLimit: 17,
    sizes: [768],
  });
  expect(vi.mocked(call).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it('saves separate response allowances for creation and revision without changing the other tools', async () => {
  for (const [id, tokens] of [
    ['create_working_file', '16384'],
    ['edit_working_file', '32768'],
  ] as const) {
    await select(id);
    const field = host.querySelector<HTMLSelectElement>(
      'article:not([hidden]) select[aria-label^="Токенов на шаг"]',
    )!;
    expect(field.value).toBe('8192');
    await act(async () => {
      field.value = tokens;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  await select('weather');
  await act(async () =>
    host
      .querySelector('.asa-ai-tools form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  const writes = vi.mocked(call).mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(writes).toHaveLength(1);
  const { tools } = JSON.parse(String(writes[0]![1]!.body));
  expect(tools.filter((tool: { outputTokens?: number }) => tool.outputTokens)).toEqual([
    expect.objectContaining({ id: 'create_working_file', outputTokens: 16384 }),
    expect.objectContaining({ id: 'edit_working_file', outputTokens: 32768 }),
  ]);
});
