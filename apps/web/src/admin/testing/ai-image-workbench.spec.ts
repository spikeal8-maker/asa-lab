// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  AiImageProfileCatalog,
  AiImageProfileManifest,
  AiImageProfileParameter,
  AiImageRecipe,
} from '@asa-lab/contracts';
import { call, type AdminApiResult } from '../admin-api';
import { call as personalCall } from '../../api-call';
import { AdminComfyUiPage } from '../AdminComfyUiPage';

vi.mock('../admin-api', () => ({ call: vi.fn() }));
vi.mock('../../api-call', () => ({ call: vi.fn() }));
const ROOT = '/api/admin/v1/ai/images';
const seedTexts = [
  ...readFileSync('migrations/0341_ai_image_profiles.sql', 'utf8').matchAll(
    /\$asa_profile\$(.*?)\$asa_profile\$/gs,
  ),
].map((match) => match[1]!);
const FP4 = 'flux2-klein-4b-v1',
  FP8 = 'flux2-klein-4b-fp8-izo-v1',
  SDXL = 'sdxl-base-1.0@1';
const endpoint = {
  configurationVersion: 2,
  baseUrl: 'http://host.docker.internal:8188',
  source: 'database',
};
const status = {
  connected: true,
  baseUrl: endpoint.baseUrl,
  version: '0.46.0',
  devices: [{ name: 'RTX 3060', vramTotalBytes: 12 * 1024 ** 3 }],
};
function parameters(manifest: AiImageProfileManifest): AiImageProfileParameter[] {
  const result: AiImageProfileParameter[] = [];
  if (manifest.defaults.steps !== undefined)
    result.push({
      key: 'steps',
      kind: 'integer',
      min: 1,
      max: 100,
      step: 1,
      value: manifest.defaults.steps,
    });
  if (manifest.defaults.cfg !== undefined)
    result.push({
      key: 'cfg',
      kind: 'number',
      min: 0,
      max: 30,
      step: 0.1,
      value: manifest.defaults.cfg,
    });
  if (manifest.defaults.sampler !== undefined)
    result.push({
      key: 'sampler',
      kind: 'enum',
      values: ['euler', 'er_sde'],
      value: manifest.defaults.sampler,
    });
  if (manifest.defaults.scheduler !== undefined)
    result.push({
      key: 'scheduler',
      kind: 'enum',
      values: ['normal', 'simple'],
      value: manifest.defaults.scheduler,
    });
  if (manifest.defaults.negativePrompt !== undefined)
    result.push({
      key: 'negativePrompt',
      kind: 'text',
      maxLength: 3000,
      value: manifest.defaults.negativePrompt,
    });
  return result;
}
function fixture(): AiImageProfileCatalog {
  const profiles = seedTexts.map((text, index) => {
    const manifest = JSON.parse(text) as AiImageProfileManifest;
    return {
      recipe: [FP4, FP8, SDXL][index] as AiImageRecipe,
      name: manifest.name,
      architecture: manifest.architecture,
      sizes: manifest.sizes,
      ready: index !== 0,
      reason: index === 0 ? 'Нет энкодера FP4' : null,
      digest: createHash('sha256').update(text).digest('hex'),
      manifest,
      availableToUsers: index < 2,
      publishedSizes: index < 2 ? ([768] as const) : [],
      approvedSizes: [],
      legacyEnabled: index < 2,
      issues:
        index === 0
          ? [
              {
                code: 'model_missing',
                message: 'Нет энкодера FP4',
                remedy: 'Установите указанный энкодер или выберите другой профиль.',
              },
            ]
          : [],
      parameters: parameters(manifest),
    };
  });
  return {
    registryVersion: 3,
    endpointRevision: 2,
    endpointFingerprint: 'a'.repeat(64),
    activeRecipe: FP4,
    probeDailyLimit: 10,
    probeRemainingToday: 9,
    profiles,
    discovery: {
      connected: true,
      version: '0.46.0',
      reason: null,
      diffusionModels: ['flux-2-klein-4b-fp8.safetensors', 'new-flux.safetensors'],
      textEncoders: ['qwen_3_4b.safetensors'],
      vaeModels: ['flux2-vae.safetensors'],
      checkpoints: ['sd_xl_base_1.0.safetensors'],
      nodes: ['SaveImage', 'KSampler'],
    },
  };
}
let catalog: AiImageProfileCatalog, host: HTMLDivElement, root: Root;
const denied = vi.fn(),
  dirty = vi.fn();
const unknown = {
  ok: false as const,
  status: 0,
  error: { code: 'network', message: 'Неизвестный результат' },
};
async function routes(path: string, init?: RequestInit): Promise<AdminApiResult<unknown>> {
  if (path.endsWith('/catalog')) return { ok: true, status: 200, data: catalog };
  if (path.endsWith('/comfyui/settings')) return { ok: true, status: 200, data: endpoint };
  if (path.endsWith('/comfyui/status')) return { ok: true, status: 200, data: status };
  if (path === ROOT)
    return {
      ok: true,
      status: 200,
      data: {
        configurationVersion: 4,
        enabled: false,
        ready: false,
        reason: 'Нет энкодера FP4',
        recipe: FP4,
        dailyLimit: 10,
        globalConcurrency: 1,
        sizes: [768],
      },
    };
  if (path.endsWith('/check')) {
    const profile = catalog.profiles.find(
      (item) => item.recipe === decodeURIComponent(path.split('/').at(-2)!),
    )!;
    return {
      ok: true,
      status: 200,
      data: {
        ...JSON.parse(String(init?.body)),
        recipe: profile.recipe,
        ready: profile.ready,
        reason: profile.reason,
        issues: profile.issues,
        parameters: profile.parameters,
        checkedSizes: profile.sizes,
      },
    };
  }
  if (path.endsWith('/publication')) {
    const body = JSON.parse(String(init?.body));
    const recipe = decodeURIComponent(path.split('/').at(-2)!);
    catalog = {
      ...catalog,
      registryVersion: catalog.registryVersion + 1,
      profiles: catalog.profiles.map((profile) =>
        profile.recipe === recipe
          ? {
              ...profile,
              availableToUsers: body.availableToUsers,
              publishedSizes: body.sizes,
              legacyEnabled: false,
            }
          : profile,
      ),
    };
    return { ok: true, status: 200, data: catalog };
  }
  return unknown;
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.clear();
  catalog = fixture();
  dirty.mockReset();
  denied.mockReset();
  vi.mocked(call).mockReset().mockImplementation(routes);
  vi.mocked(personalCall).mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render() {
  await act(async () =>
    root.render(
      createElement(AdminComfyUiPage, {
        principalId: 'owner',
        onAccessDenied: denied,
        onDirtyChange: dirty,
      }),
    ),
  );
}
function button(text: string, scope: ParentNode = host): HTMLButtonElement {
  return [...scope.querySelectorAll('button')].find((item) => item.textContent === text)!;
}
async function click(text: string) {
  await act(async () => button(text).click());
}
function field(label: string) {
  return host.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    '[aria-label="' + label + '"]',
  )!;
}
async function enter(label: string, value: string) {
  const input = field(label);
  await act(async () => {
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : input instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(
      new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    );
  });
}
async function select(recipe: string) {
  await enter('Профиль для настройки', recipe);
}
const writes = (suffix: string) =>
  vi
    .mocked(call)
    .mock.calls.filter(
      ([path, init]) => path.endsWith(suffix) && ['POST', 'PUT'].includes(String(init?.method)),
    );
async function saveEditor() {
  await act(async () =>
    host
      .querySelector('[aria-label="Редактор профиля"] form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
}

it('uses per-profile readiness with a failed default and never dispatches on read, refresh or compatibility check', async () => {
  await render();
  await select(SDXL);
  await enter('Описание тестового изображения', 'Робот в школьном кабинете');
  expect(button('Сгенерировать').disabled).toBe(false);
  expect(host.textContent).toContain('Нет энкодера FP4');
  expect(host.textContent).toContain('SDXL Base 1.0');
  expect(host.textContent).toContain('RTX 3060');
  await click('Проверить совместимость');
  await click('Обновить каталог');
  const checks = writes('/check');
  expect(checks).toHaveLength(1);
  expect(JSON.parse(String(checks[0]![1]!.body))).toEqual({
    profileDigest: catalog.profiles[2]!.digest,
    endpointRevision: 2,
    endpointFingerprint: 'a'.repeat(64),
  });
  expect(vi.mocked(call).mock.calls.some(([path]) => path.endsWith('/probes'))).toBe(false);
  expect(personalCall).not.toHaveBeenCalled();
});

it('uses only the selected workflow descriptors and preserves the old immutable manifest while cloning models and defaults', async () => {
  await render();
  await click('Создать новую версию');
  expect(field('CFG')).toBeNull();
  expect(field('Scheduler')).toBeNull();
  expect(field('Количество шагов').value).toBe('4');
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  await select(FP8);
  await click('Создать новую версию');
  const original = JSON.stringify(catalog.profiles[1]!.manifest);
  expect(field('Версия профиля').value).toBe('2');
  await enter('Название профиля', 'Школьный FLUX');
  await enter('Количество шагов', '6');
  await enter('CFG', '1.5');
  await enter('Файл модели 1.unet_name', 'new-flux.safetensors');
  await saveEditor();
  const body = JSON.parse(String(writes('/profiles/import')[0]![1]!.body));
  expect(body).toMatchObject({
    id: 'flux2-klein-4b-fp8-izo',
    version: 2,
    name: 'Школьный FLUX',
    registryVersion: 3,
    defaults: { steps: 6, cfg: 1.5 },
    workflow: { '1': { inputs: { unet_name: 'new-flux.safetensors' } } },
  });
  expect(body.models[0].filename).toBe('new-flux.safetensors');
  expect(body.manifest).toBeUndefined();
  expect(JSON.stringify(catalog.profiles[1]!.manifest)).toBe(original);
  expect(writes('/probes')).toHaveLength(0);
});

it('preserves editor and quota drafts across refresh and both source tabs, then adopts a registry CAS explicitly', async () => {
  await render();
  await select(FP8);
  await click('Создать новую версию');
  await enter('Название профиля', 'Сохранить мой черновик');
  const editorWorkflow = field('Workflow JSON').value;
  const quota = host.querySelector<HTMLInputElement>(
    '.asa-image-settings-panel input[type=number]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(quota, '17');
    quota.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('API-провайдеры');
  expect(host.querySelector<HTMLElement>('#asa-image-tab-local')!.hidden).toBe(true);
  await click('ComfyUI');
  catalog = { ...catalog, registryVersion: 4 };
  await click('Обновить каталог');
  expect(field('Название профиля').value).toBe('Сохранить мой черновик');
  expect(field('Workflow JSON').value).toBe(editorWorkflow);
  expect(quota.value).toBe('17');
  expect(dirty).toHaveBeenLastCalledWith(true);
  await saveEditor();
  await saveEditor();
  let imports = writes('/profiles/import').map(([, init]) => JSON.parse(String(init?.body)));
  expect(imports).toHaveLength(2);
  expect(imports[0].requestId).toBe(imports[1].requestId);
  expect(imports[1].registryVersion).toBe(3);
  await click('Использовать актуальную версию каталога');
  await saveEditor();
  imports = writes('/profiles/import').map(([, init]) => JSON.parse(String(init?.body)));
  expect(imports[2].registryVersion).toBe(4);
  expect(imports[2].requestId).not.toBe(imports[1].requestId);
  expect(field('Название профиля').value).toBe('Сохранить мой черновик');
});

it.each(['model selection', 'raw workflow', 'newer upload'])(
  'preserves a newer workflow edit from %s when an older file read finishes',
  async (edit) => {
    await render();
    await select(FP8);
    await click('Создать новую версию');
    const oldWorkflow = field('Workflow JSON').value;
    let finishOldRead!: (text: string) => void;
    const oldRead = new Promise<string>((resolve) => {
      finishOldRead = resolve;
    });
    const oldFile = new File([oldWorkflow], 'older-workflow.json', { type: 'application/json' });
    Object.defineProperty(oldFile, 'text', { value: () => oldRead });
    const upload = field('Загрузить API workflow') as HTMLInputElement;
    await act(async () => {
      Object.defineProperty(upload, 'files', { configurable: true, value: [oldFile] });
      upload.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const filename = 'new-flux.safetensors';
    if (edit === 'model selection') {
      await enter('Файл модели 1.unet_name', filename);
    } else {
      const graph = JSON.parse(oldWorkflow);
      graph['1'].inputs.unet_name = filename;
      const bindings = JSON.parse(field('Привязки моделей JSON').value);
      bindings[0].filename = filename;
      await enter('Привязки моделей JSON', JSON.stringify(bindings));
      if (edit === 'raw workflow') {
        await enter('Workflow JSON', JSON.stringify(graph));
      } else {
        const latestFile = new File([JSON.stringify(graph)], 'latest-workflow.json', {
          type: 'application/json',
        });
        Object.defineProperty(latestFile, 'text', { value: async () => JSON.stringify(graph) });
        await act(async () => {
          Object.defineProperty(upload, 'files', { configurable: true, value: [latestFile] });
          upload.dispatchEvent(new Event('change', { bubbles: true }));
        });
      }
    }
    await act(async () => finishOldRead(oldWorkflow));
    expect(JSON.parse(field('Workflow JSON').value)['1'].inputs.unet_name).toBe(filename);
    expect(JSON.parse(field('Привязки моделей JSON').value)[0].filename).toBe(filename);
    await saveEditor();
    const body = JSON.parse(String(writes('/profiles/import')[0]![1]!.body));
    expect(body.workflow['1'].inputs.unet_name).toBe(filename);
    expect(body.models[0].filename).toBe(filename);
    expect(writes('/probes')).toHaveLength(0);
  },
);

it.each([
  ['{"nodes":[],"links":[]}', 'API workflow'],
  ['{"__proto__":{"polluted":true}}', 'недопустимое имя поля'],
  ['{"1":', 'неверный JSON'],
  ['{"1":"' + 'x'.repeat(256 * 1024) + '"}', 'превышен предел'],
])('rejects unsafe or incompatible raw workflow locally (case %#)', async (raw, message) => {
  await render();
  await select(FP8);
  await click('Создать новую версию');
  await enter('Workflow JSON', raw);
  await saveEditor();
  expect(writes('/profiles/import')).toHaveLength(0);
  expect(host.textContent).toContain(message);
  expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
});

it('shows server validation remedies and keeps the rejected raw draft for correction', async () => {
  await render();
  await select(FP8);
  await click('Создать новую версию');
  const value = field('Workflow JSON').value;
  vi.mocked(call).mockImplementation((path, init) =>
    path.endsWith('/profiles/import')
      ? Promise.resolve({
          ok: false,
          status: 400,
          error: {
            code: 'unsafe',
            message: 'Invalid profile',
            issues: [
              {
                code: 'node_unknown',
                message: 'Узел не поддержан',
                remedy: 'Используйте проверенный native-узел.',
                nodeId: '1',
              },
            ],
          },
        })
      : routes(path, init),
  );
  await saveEditor();
  expect(host.textContent).toContain('Узел не поддержан Используйте проверенный native-узел.');
  expect(field('Workflow JSON').value).toBe(value);
  expect(writes('/probes')).toHaveLength(0);
});

it('requires this administrator per-size proof and publishes only explicit checked dimensions', async () => {
  await render();
  await select(SDXL);
  const visibility = field('Доступен пользователям') as HTMLInputElement;
  await act(async () => visibility.click());
  expect((field('Предоставить размер 768 × 768') as HTMLInputElement).disabled).toBe(true);
  expect(button('Сохранить доступность').disabled).toBe(true);
  catalog = {
    ...catalog,
    profiles: catalog.profiles.map((profile) =>
      profile.recipe === SDXL ? { ...profile, approvedSizes: [768] } : profile,
    ),
  };
  await click('Обновить каталог');
  expect(writes('/publication')).toHaveLength(0);
  expect((field('Доступен пользователям') as HTMLInputElement).checked).toBe(true);
  expect((field('Предоставить размер 1024 × 1024') as HTMLInputElement).disabled).toBe(true);
  await act(async () => (field('Предоставить размер 768 × 768') as HTMLInputElement).click());
  await click('Сохранить доступность');
  const body = JSON.parse(String(writes('/publication')[0]![1]!.body));
  expect(body).toMatchObject({
    availableToUsers: true,
    sizes: [768],
    registryVersion: 3,
    endpointRevision: 2,
    endpointFingerprint: 'a'.repeat(64),
    profileDigest: catalog.profiles[2]!.digest,
  });
  expect(writes('/probes')).toHaveLength(0);
});

it('preserves a publication draft when a new profile version is saved and retries an uncertain publication with the same UUID', async () => {
  catalog = {
    ...catalog,
    profiles: catalog.profiles.map((profile) =>
      profile.recipe === SDXL ? { ...profile, approvedSizes: [768] } : profile,
    ),
  };
  await render();
  await select(SDXL);
  await act(async () => (field('Доступен пользователям') as HTMLInputElement).click());
  await act(async () => (field('Предоставить размер 768 × 768') as HTMLInputElement).click());
  await click('Создать новую версию');
  await enter('Название профиля', 'Следующая SDXL');
  vi.mocked(call).mockImplementation((path, init) => {
    if (path.endsWith('/publication')) return Promise.resolve(unknown);
    if (path.endsWith('/profiles/import')) {
      const original = catalog.profiles[2]!;
      catalog = {
        ...catalog,
        registryVersion: 4,
        profiles: [
          ...catalog.profiles,
          {
            ...original,
            recipe: 'sdxl-base-1.0@2',
            name: 'Следующая SDXL',
            digest: 'c'.repeat(64),
            approvedSizes: [],
            manifest: { ...original.manifest, version: 2, name: 'Следующая SDXL' },
          },
        ],
      };
      return Promise.resolve({ ok: true, status: 200, data: catalog });
    }
    return routes(path, init);
  });
  await saveEditor();
  expect(field('Профиль для настройки').value).toBe(SDXL);
  expect(field('Название профиля')).toBeNull();
  expect((field('Доступен пользователям') as HTMLInputElement).checked).toBe(true);
  expect((field('Предоставить размер 768 × 768') as HTMLInputElement).checked).toBe(true);
  await click('Обновить условия публикации');
  await click('Сохранить доступность');
  await click('Сохранить доступность');
  const publications = writes('/publication').map(([, init]) => JSON.parse(String(init?.body)));
  expect(publications).toHaveLength(2);
  expect(publications[0]).toEqual(publications[1]);
  expect(publications[0]).toMatchObject({
    registryVersion: 4,
    sizes: [768],
    availableToUsers: true,
  });
  expect(writes('/probes')).toHaveLength(0);
});

it('does not treat legacy availability as a passed probe and permits withdrawing access without new GPU work', async () => {
  await render();
  await select(FP8);
  expect(host.textContent).toContain('Это не подтверждение новой пробной генерации');
  expect(button('Сохранить доступность').disabled).toBe(true);
  await act(async () => (field('Доступен пользователям') as HTMLInputElement).click());
  await click('Сохранить доступность');
  expect(JSON.parse(String(writes('/publication')[0]![1]!.body))).toMatchObject({
    availableToUsers: false,
    sizes: [],
  });
  expect(writes('/probes')).toHaveLength(0);
});

it('preserves dirty publication choices across endpoint change but refuses stale proofs and CAS', async () => {
  catalog = {
    ...catalog,
    profiles: catalog.profiles.map((profile) =>
      profile.recipe === SDXL ? { ...profile, approvedSizes: [768] } : profile,
    ),
  };
  await render();
  await select(SDXL);
  await act(async () => {
    (field('Доступен пользователям') as HTMLInputElement).click();
  });
  await act(async () => {
    (field('Предоставить размер 768 × 768') as HTMLInputElement).click();
  });
  catalog = {
    ...catalog,
    registryVersion: 4,
    endpointRevision: 3,
    endpointFingerprint: 'b'.repeat(64),
    profiles: catalog.profiles.map((profile) => ({ ...profile, approvedSizes: [] })),
  };
  await click('Обновить каталог');
  expect((field('Предоставить размер 768 × 768') as HTMLInputElement).checked).toBe(true);
  expect(button('Сохранить доступность').disabled).toBe(true);
  await click('Обновить условия публикации');
  expect(button('Сохранить доступность').disabled).toBe(true);
  expect(writes('/publication')).toHaveLength(0);
});

it.each([false, true])(
  'adopts current publication after reverting a dirty draft to its old baseline (server available %s)',
  async (serverAvailable) => {
    catalog = {
      ...catalog,
      profiles: catalog.profiles.map((profile) =>
        profile.recipe === SDXL ? { ...profile, approvedSizes: [768, 1024] } : profile,
      ),
    };
    await render();
    await select(SDXL);
    await act(async () => (field('Доступен пользователям') as HTMLInputElement).click());
    await act(async () => (field('Предоставить размер 768 × 768') as HTMLInputElement).click());
    catalog = {
      ...catalog,
      registryVersion: 4,
      profiles: catalog.profiles.map((profile) =>
        profile.recipe === SDXL
          ? {
              ...profile,
              availableToUsers: serverAvailable,
              publishedSizes: serverAvailable ? [1024] : [],
            }
          : profile,
      ),
    };
    await click('Обновить каталог');
    expect((field('Доступен пользователям') as HTMLInputElement).checked).toBe(true);
    expect((field('Предоставить размер 768 × 768') as HTMLInputElement).checked).toBe(true);
    expect(button('Сохранить доступность').disabled).toBe(true);
    await act(async () => (field('Предоставить размер 768 × 768') as HTMLInputElement).click());
    await act(async () => (field('Доступен пользователям') as HTMLInputElement).click());
    expect((field('Доступен пользователям') as HTMLInputElement).checked).toBe(serverAvailable);
    expect((field('Предоставить размер 1024 × 1024') as HTMLInputElement).checked).toBe(
      serverAvailable,
    );
    expect((field('Предоставить размер 768 × 768') as HTMLInputElement).checked).toBe(false);
    expect(button('Сохранить доступность').disabled).toBe(false);
    expect(host.querySelector('[aria-label="Доступность профиля"] .asa-image-unsaved')).toBeNull();
    await click('Сохранить доступность');
    expect(JSON.parse(String(writes('/publication')[0]![1]!.body))).toMatchObject({
      registryVersion: 4,
      availableToUsers: serverAvailable,
      sizes: serverAvailable ? [1024] : [],
    });
    expect(writes('/probes')).toHaveLength(0);
  },
);

it('invalidates a previous compatible result when its explicit recheck fails', async () => {
  await render();
  await select(SDXL);
  await enter('Описание тестового изображения', 'Синий робот');
  expect(button('Сгенерировать').disabled).toBe(false);
  vi.mocked(call).mockImplementation((path, init) =>
    path.endsWith('/check') ? Promise.reject(new Error('offline')) : routes(path, init),
  );
  await click('Проверить совместимость');
  expect(button('Сгенерировать').disabled).toBe(true);
  expect(host.textContent).toContain('Не удалось подтвердить совместимость профиля.');
});

it('ignores a delayed compatibility result after a newer catalogue endpoint snapshot', async () => {
  await render();
  await select(SDXL);
  let finish!: (result: AdminApiResult<unknown>) => void;
  const pending = new Promise<AdminApiResult<unknown>>((resolve) => {
    finish = resolve;
  });
  const old = catalog;
  vi.mocked(call).mockImplementation((path, init) =>
    path.endsWith('/check') ? pending : routes(path, init),
  );
  await click('Проверить совместимость');
  catalog = {
    ...catalog,
    endpointRevision: 3,
    endpointFingerprint: 'b'.repeat(64),
    profiles: catalog.profiles.map((profile) =>
      profile.recipe === SDXL
        ? {
            ...profile,
            ready: false,
            reason: 'Требуется VAE',
            issues: [{ code: 'missing', message: 'Требуется VAE', remedy: 'Установите VAE.' }],
          }
        : profile,
    ),
  };
  await click('Обновить каталог');
  await act(async () =>
    finish({
      ok: true,
      status: 200,
      data: {
        recipe: SDXL,
        profileDigest: old.profiles[2]!.digest,
        endpointRevision: 2,
        endpointFingerprint: old.endpointFingerprint,
        ready: true,
        reason: null,
        issues: [],
        parameters: old.profiles[2]!.parameters,
        checkedSizes: [768],
      },
    }),
  );
  await enter('Описание тестового изображения', 'Робот');
  expect(button('Сгенерировать').disabled).toBe(true);
  expect(host.textContent).toContain('Требуется VAE');
});
