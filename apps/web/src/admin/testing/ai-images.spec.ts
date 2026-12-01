// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { call } from '../admin-api';
import { AdminAiImages } from '../AdminAiImages';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { AiImageProfileCatalog, AiImageProfileManifest } from '@asa-lab/contracts';
vi.mock('../admin-api', () => ({ call: vi.fn() }));
const seeds = [
  ...readFileSync('migrations/0341_ai_image_profiles.sql', 'utf8').matchAll(
    /\$asa_profile\$(.*?)\$asa_profile\$/gs,
  ),
];
function catalog(): AiImageProfileCatalog {
  return {
    registryVersion: 3,
    endpointRevision: 2,
    endpointFingerprint: 'a'.repeat(64),
    activeRecipe: 'flux2-klein-4b-fp8-izo-v1',
    probeDailyLimit: 10,
    probeRemainingToday: 10,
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
    profiles: seeds.map((seed, i) => {
      const manifest = JSON.parse(seed[1]!) as AiImageProfileManifest;
      return {
        recipe:
          i === 0 ? 'flux2-klein-4b-v1' : i === 1 ? 'flux2-klein-4b-fp8-izo-v1' : 'sdxl-base-1.0@1',
        name: manifest.name,
        architecture: manifest.architecture,
        sizes: manifest.sizes,
        ready: i !== 0,
        reason: i === 0 ? 'FP4 encoder missing' : null,
        digest: createHash('sha256').update(seed[1]!).digest('hex'),
        manifest,
        availableToUsers: i !== 0,
        publishedSizes: i === 2 ? [1024] : [768, 1024],
        approvedSizes: [1024],
        legacyEnabled: i < 2,
        issues: [],
        parameters: [],
      };
    }),
  };
}
const config = {
  configurationVersion: 4,
  enabled: false,
  dailyLimit: 10,
  globalConcurrency: 1,
  sizes: [768],
  ready: true,
  reason: null,
  recipe: 'flux2-klein-4b-fp8-izo-v1',
};
let host: HTMLDivElement, root: Root;
const denied = vi.fn(),
  dirty = vi.fn();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  denied.mockReset();
  dirty.mockReset();
  vi.mocked(call)
    .mockReset()
    .mockImplementation(async (path) => ({
      ok: true,
      status: 200,
      data: path.endsWith('/catalog') ? catalog() : config,
    }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render(refreshToken = 0, providedCatalog?: AiImageProfileCatalog) {
  await act(async () =>
    root.render(
      createElement(AdminAiImages, {
        onAccessDenied: denied,
        onDirtyChange: dirty,
        refreshToken,
        ...(providedCatalog === undefined ? {} : { catalog: providedCatalog }),
      }),
    ),
  );
}
async function save() {
  await act(async () =>
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
}
async function limit(value: string) {
  const field = host.querySelector<HTMLInputElement>('input[type=number]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
it('keeps global OFF separate, offers only published choices and saves without dispatch', async () => {
  await render();
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
  expect(host.textContent).toContain('Генерация выключена');
  expect(
    [...host.querySelectorAll('select option')].map((item) => (item as HTMLOptionElement).value),
  ).toEqual(['flux2-klein-4b-fp8-izo-v1', 'sdxl-base-1.0@1']);
  expect(host.querySelectorAll('fieldset input[type=checkbox]')).toHaveLength(2);
  expect(host.textContent).not.toContain('512');
  await save();
  const writes = vi.mocked(call).mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0]![1]!.body))).toMatchObject({
    configurationVersion: 4,
    enabled: false,
    dailyLimit: 10,
    sizes: [768],
  });
  expect(vi.mocked(call).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});
it('accepts a versioned default and uses that profile published sizes', async () => {
  await render();
  const select = host.querySelector('select')!;
  await act(async () => {
    select.value = 'sdxl-base-1.0@1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(host.querySelectorAll('fieldset input[type=checkbox]')).toHaveLength(1);
  await save();
  expect(
    JSON.parse(
      String(vi.mocked(call).mock.calls.find(([, init]) => init?.method === 'PUT')![1]!.body),
    ),
  ).toMatchObject({ recipe: 'sdxl-base-1.0@1', sizes: [1024] });
  vi.mocked(call).mockImplementation(async (path) => ({
    ok: true,
    status: 200,
    data: path.endsWith('/catalog')
      ? catalog()
      : { ...config, recipe: 'sdxl-base-1.0@1', sizes: [1024] },
  }));
  await render(1);
  expect(host.querySelector('form')).not.toBeNull();
});
it('retains the exact write UUID after unknown save and explains a revision conflict', async () => {
  await render();
  await limit('12');
  vi.mocked(call).mockResolvedValueOnce({
    ok: false,
    status: 0,
    error: { code: 'network', message: 'Неизвестный результат' },
  });
  await save();
  vi.mocked(call).mockResolvedValueOnce({
    ok: false,
    status: 409,
    error: { code: 'changed', message: 'changed' },
  });
  await save();
  const writes = vi
    .mocked(call)
    .mock.calls.filter(([, init]) => init?.method === 'PUT')
    .map(([, init]) => JSON.parse(String(init?.body)));
  expect(writes[0].requestId).toBe(writes[1].requestId);
  expect(host.textContent).toContain('Загрузите актуальную версию');
});
it('does not overwrite an unsaved quota on catalogue/settings refresh or cancelled reload', async () => {
  await render();
  await limit('17');
  vi.spyOn(window, 'confirm').mockReturnValue(false);
  await render(1);
  expect(host.querySelector<HTMLInputElement>('input[type=number]')!.value).toBe('17');
  expect(dirty).toHaveBeenLastCalledWith(true);
  await act(async () =>
    [...host.querySelectorAll('button')]
      .find((button) => button.textContent === 'Обновить настройки')!
      .click(),
  );
  expect(host.querySelector<HTMLInputElement>('input[type=number]')!.value).toBe('17');
  expect(vi.mocked(call).mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  vi.mocked(window.confirm).mockReturnValue(true);
  await act(async () =>
    [...host.querySelectorAll('button')]
      .find((button) => button.textContent === 'Обновить настройки')!
      .click(),
  );
  expect(host.querySelector<HTMLInputElement>('input[type=number]')!.value).toBe('10');
  expect(dirty).toHaveBeenLastCalledWith(false);
});
it('rejects a quota of 101 even when native form validation is bypassed', async () => {
  await render();
  await limit('101');
  await save();
  expect(host.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true);
  expect(vi.mocked(call).mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
});
it('does not invent settings controls for an older API', async () => {
  vi.mocked(call).mockResolvedValue({
    ok: false,
    status: 404,
    error: { code: 'missing', message: 'missing' },
  });
  await render();
  expect(host.querySelector('form')).toBeNull();
  expect(host.textContent).toContain('Проверьте обновление API');
});

it.each(['embedded', 'standalone'])(
  'keeps a withdrawn selected size visible and correctable without losing the %s settings draft',
  async (consumer) => {
    let currentCatalog = catalog();
    const savedConfig = { ...config, enabled: true, sizes: [768, 1024] };
    vi.mocked(call).mockImplementation(async (path, init) => ({
      ok: true,
      status: 200,
      data: path.endsWith('/catalog')
        ? currentCatalog
        : init?.method === 'PUT'
          ? { ...savedConfig, ...JSON.parse(String(init.body)), configurationVersion: 5 }
          : savedConfig,
    }));
    await render(0, consumer === 'embedded' ? currentCatalog : undefined);
    const size = (value: number) =>
      host.querySelector<HTMLInputElement>('input[aria-label$="' + value + ' × ' + value + '"]')!;
    expect(size(768).checked).toBe(true);
    expect(size(1024).checked).toBe(true);
    await limit('19');
    currentCatalog = {
      ...currentCatalog,
      registryVersion: 4,
      profiles: currentCatalog.profiles.map((profile) =>
        profile.recipe === config.recipe ? { ...profile, publishedSizes: [768] } : profile,
      ),
    };
    await render(1, consumer === 'embedded' ? currentCatalog : undefined);
    expect(host.querySelector<HTMLInputElement>('input[type=number]')!.value).toBe('19');
    await limit('17');
    expect(size(1024)).not.toBeNull();
    expect(size(1024).checked).toBe(true);
    expect(size(1024).disabled).toBe(false);
    expect(size(1024).closest('label')!.textContent).toContain('недоступен');
    expect(host.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true);
    await save();
    expect(vi.mocked(call).mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
    await act(async () => size(768).click());
    expect(host.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true);
    await act(async () => size(768).click());
    await act(async () => size(1024).click());
    expect(host.querySelector<HTMLInputElement>('input[type=number]')!.value).toBe('17');
    expect(host.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(false);
    await save();
    const writes = vi.mocked(call).mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(writes).toHaveLength(1);
    expect(JSON.parse(String(writes[0]![1]!.body))).toMatchObject({
      configurationVersion: 4,
      dailyLimit: 17,
      recipe: config.recipe,
      sizes: [768],
    });
    expect(denied).not.toHaveBeenCalled();
  },
);

it.each([
  ['embedded', true],
  ['standalone', true],
  ['embedded', false],
  ['standalone', false],
] as const)(
  'saves global OFF and quota after every profile is withdrawn (%s, initially enabled: %s)',
  async (consumer, initiallyEnabled) => {
    let currentCatalog = catalog();
    const savedConfig = { ...config, enabled: initiallyEnabled };
    vi.mocked(call).mockImplementation(async (path, init) => ({
      ok: true,
      status: 200,
      data: path.endsWith('/catalog')
        ? currentCatalog
        : init?.method === 'PUT'
          ? { ...savedConfig, ...JSON.parse(String(init.body)), configurationVersion: 5 }
          : savedConfig,
    }));
    await render(0, consumer === 'embedded' ? currentCatalog : undefined);
    if (consumer === 'embedded') await limit('17');
    currentCatalog = {
      ...currentCatalog,
      registryVersion: 4,
      profiles: currentCatalog.profiles.map((profile) => ({
        ...profile,
        availableToUsers: false,
        publishedSizes: [],
        legacyEnabled: false,
      })),
    };
    if (consumer === 'embedded') await render(1, currentCatalog);
    else
      await act(async () =>
        [...host.querySelectorAll('button')]
          .find((button) => button.textContent === 'Обновить настройки')!
          .click(),
      );
    const enabled = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    const size = host.querySelector<HTMLInputElement>('input[aria-label$="768 × 768"]')!;
    const submit = host.querySelector<HTMLButtonElement>('button[type=submit]')!;
    const writes = () => vi.mocked(call).mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(host.querySelectorAll('select option')).toHaveLength(1);
    expect(host.querySelector('select')!.value).toBe(config.recipe);
    expect(size.checked).toBe(true);
    expect(size.disabled).toBe(false);
    expect(size.closest('label')!.textContent).toContain('недоступен');
    if (consumer === 'standalone') await limit('17');
    expect(host.querySelector<HTMLInputElement>('input[type=number]')!.value).toBe('17');
    if (initiallyEnabled) {
      expect(submit.disabled).toBe(true);
      await save();
      expect(writes()).toHaveLength(0);
      await act(async () => enabled.click());
    }
    expect(enabled.checked).toBe(false);
    expect(submit.disabled).toBe(false);
    expect(host.textContent).toContain('Можно сохранить выключение генерации и квоту');
    await limit('101');
    await save();
    expect(submit.disabled).toBe(true);
    expect(writes()).toHaveLength(0);
    await limit('17');
    await save();
    expect(writes()).toHaveLength(1);
    expect(JSON.parse(String(writes()[0]![1]!.body))).toMatchObject({
      configurationVersion: 4,
      enabled: false,
      dailyLimit: 17,
      globalConcurrency: 1,
      recipe: config.recipe,
      sizes: [768],
    });
    expect(dirty).toHaveBeenLastCalledWith(false);
    await act(async () => enabled.click());
    expect(submit.disabled).toBe(true);
    await save();
    expect(writes()).toHaveLength(1);
    await act(async () => enabled.click());
    await act(async () => size.click());
    expect(submit.disabled).toBe(true);
    await save();
    expect(writes()).toHaveLength(1);
    expect(vi.mocked(call).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    expect(denied).not.toHaveBeenCalled();
  },
);

it.each([
  [403, 'ai_image_profile_unavailable', false],
  [403, 'ai_image_disabled', false],
  [403, 'ai_admin_denied', true],
  [403, 'ai_image_denied', true],
  [401, 'unauthorized', true],
] as const)(
  'distinguishes settings refusal %s/%s from lost administrator access',
  async (status, code, accessDenied) => {
    await render();
    await limit('17');
    vi.mocked(call).mockResolvedValueOnce({
      ok: false,
      status,
      error: { code, message: 'Профиль или размер больше не доступен.' },
    });
    await save();
    expect(denied).toHaveBeenCalledTimes(accessDenied ? 1 : 0);
    expect(host.querySelector<HTMLInputElement>('input[type=number]')!.value).toBe('17');
    expect(dirty).toHaveBeenLastCalledWith(true);
    expect(host.textContent).toContain('Профиль или размер больше не доступен.');
  },
);
