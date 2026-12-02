// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  AiImageGenerationJob,
  AiImageProfileCatalog,
  AiImageProfileManifest,
  AiImageProfileProbe,
} from '@asa-lab/contracts';
import { call as adminCall, type AdminApiResult } from '../admin-api';
import { call as personalCall } from '../../api-call';
import { newClientId } from '../../client-id';
import { AdminComfyImageTest } from '../AdminComfyImageTest';

vi.mock('../admin-api', () => ({ call: vi.fn() }));
vi.mock('../../api-call', () => ({ call: vi.fn() }));
vi.mock('../../client-id', () => ({ newClientId: vi.fn() }));
vi.mock('../../ai/AiGeneratedImage', () => ({
  AiGeneratedImage: ({ image, threadId }: { image: { downloadUrl: string }; threadId: string }) =>
    createElement('a', { href: image.downloadUrl, 'data-thread': threadId }, 'Скачать PNG'),
}));
const ROOT = '/api/admin/v1/ai/images';
const THREAD = '10000000-0000-4000-8000-000000000001';
const OLD = '10000000-0000-4000-8000-000000000010';
const FIRST = '10000000-0000-4000-8000-000000000002';
const RECIPE = 'flux2-klein-4b-fp8-izo-v1';
const DIGEST = 'a'.repeat(64),
  ENDPOINT = 'b'.repeat(64);
const KEY = 'asa-ai-image-profile-probe:v1:owner';
const LEGACY_KEY = 'asa-ai-image:personal:' + THREAD;
const manifest = JSON.parse(
  [
    ...readFileSync('migrations/0341_ai_image_profiles.sql', 'utf8').matchAll(
      /\$asa_profile\$(.*?)\$asa_profile\$/gs,
    ),
  ][1]![1]!,
) as AiImageProfileManifest;
function fixture(): AiImageProfileCatalog {
  return {
    registryVersion: 3,
    endpointRevision: 2,
    endpointFingerprint: ENDPOINT,
    activeRecipe: RECIPE,
    probeDailyLimit: 10,
    probeRemainingToday: 8,
    profiles: [
      {
        recipe: RECIPE,
        name: manifest.name,
        architecture: manifest.architecture,
        sizes: [768, 1024],
        ready: true,
        reason: null,
        digest: DIGEST,
        manifest,
        availableToUsers: false,
        publishedSizes: [],
        approvedSizes: [],
        legacyEnabled: false,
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
}
function saved(requestId = OLD) {
  return {
    purpose: 'profile_test',
    principalId: 'owner',
    requestId,
    recipe: RECIPE,
    profileDigest: DIGEST,
    endpointRevision: 2,
    endpointFingerprint: ENDPOINT,
    size: 768,
  };
}
function job(
  requestId: string,
  state: AiImageGenerationJob['state'] = 'admitted',
  legacy = false,
): AiImageGenerationJob {
  return {
    requestId,
    threadId: THREAD,
    recipe: RECIPE,
    profileName: 'Сохранённый профиль FP8',
    size: 768,
    purpose: legacy ? 'generation' : 'profile_test',
    state,
    prompt: 'Робот',
    cancelRequested: false,
    createdAt: '2026-11-20T12:00:00Z',
    errorCode: state === 'failed' ? 'failed' : null,
    image:
      state === 'complete'
        ? {
            requestId,
            recipe: RECIPE,
            profileName: 'Сохранённый профиль FP8',
            width: 768,
            height: 768,
            mimeType: 'image/png',
            sizeBytes: 1234,
            downloadUrl: '/api/ai/threads/' + THREAD + '/image-generations/' + requestId + '/image',
          }
        : null,
  };
}
function probe(
  requestId: string,
  state: AiImageGenerationJob['state'] = 'admitted',
): AiImageProfileProbe {
  return {
    recipe: RECIPE,
    profileDigest: DIGEST,
    endpointRevision: 2,
    endpointFingerprint: ENDPOINT,
    size: 768,
    job: job(requestId, state),
    elapsedMs: state === 'complete' ? 12600 : null,
    imageSha256: state === 'complete' ? 'c'.repeat(64) : null,
  };
}
const missing = {
  ok: false as const,
  status: 404,
  error: { code: 'missing', message: 'Not found yet' },
};
const unknown = { ok: false as const, status: 0, error: { code: 'network', message: 'Unknown' } };
let root: Root, host: HTMLDivElement, catalog: AiImageProfileCatalog, nextId: number;
const settled = vi.fn(),
  dirty = vi.fn(),
  denied = vi.fn();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  sessionStorage.clear();
  catalog = fixture();
  nextId = 2;
  vi.mocked(newClientId)
    .mockReset()
    .mockImplementation(() => '10000000-0000-4000-8000-' + String(nextId++).padStart(12, '0'));
  vi.mocked(adminCall)
    .mockReset()
    .mockImplementation(async (path, init) => {
      const id =
        init?.method === 'POST' && path.endsWith('/probes')
          ? JSON.parse(String(init.body)).requestId
          : path.split('/').at(-1)!;
      return { ok: true, status: 200, data: probe(id) };
    });
  vi.mocked(personalCall).mockReset().mockResolvedValue(missing);
  settled.mockReset();
  dirty.mockReset();
  denied.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  sessionStorage.clear();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function render(overrides: Partial<ComponentProps<typeof AdminComfyImageTest>> = {}) {
  await act(async () =>
    root.render(
      createElement(AdminComfyImageTest, {
        principalId: 'owner',
        catalog,
        profile: catalog.profiles[0]!,
        onSettled: settled,
        onDirtyChange: dirty,
        onAccessDenied: denied,
        ...overrides,
      }),
    ),
  );
}
async function prompt(text = 'Робот на светлом фоне') {
  const area = host.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const button = (label: string) =>
  [...host.querySelectorAll('button')].find((item) => item.textContent === label)!;
async function click(label: string) {
  await act(async () => button(label).click());
}
const posts = () =>
  vi
    .mocked(adminCall)
    .mock.calls.filter(([path, init]) => path.endsWith('/probes') && init?.method === 'POST');
async function poll() {
  await act(async () => vi.advanceTimersByTimeAsync(1600));
}

it('persists owner, purpose and exact identity before its only explicit queue POST without public readiness or thread creation', async () => {
  let persisted: unknown;
  vi.mocked(adminCall).mockImplementation(async (path, init) => {
    if (path.endsWith('/probes')) {
      persisted = JSON.parse(sessionStorage.getItem(KEY)!);
      return { ok: true, status: 201, data: probe(JSON.parse(String(init?.body)).requestId) };
    }
    return { ok: true, status: 200, data: probe(FIRST) };
  });
  await render();
  expect(adminCall).not.toHaveBeenCalled();
  expect(personalCall).not.toHaveBeenCalled();
  await prompt();
  await click('Сгенерировать');
  expect(posts()).toHaveLength(1);
  expect(persisted).toEqual(saved(FIRST));
  expect(JSON.parse(String(posts()[0]![1]!.body))).toEqual({
    requestId: FIRST,
    prompt: 'Робот на светлом фоне',
    size: 768,
    profileDigest: DIGEST,
    endpointRevision: 2,
    endpointFingerprint: ENDPOINT,
  });
  expect(personalCall).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(KEY)).not.toContain('Робот');
  expect(button('Сгенерировать').disabled).toBe(true);
});

it('keeps an uncertain POST and GET 404 durable across remount and never resubmits', async () => {
  vi.mocked(adminCall).mockImplementation(async (_path, init) =>
    init?.method === 'POST' ? unknown : missing,
  );
  await render();
  await prompt();
  await click('Сгенерировать');
  await poll();
  expect(posts()).toHaveLength(1);
  expect(sessionStorage.getItem(KEY)).toContain(FIRST);
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
  await poll();
  await click('Проверить статус пробы');
  expect(posts()).toHaveLength(1);
  expect(
    vi
      .mocked(adminCall)
      .mock.calls.filter(([, init]) => init?.method !== 'POST')
      .every(([path]) => path === ROOT + '/profile-probes/' + FIRST),
  ).toBe(true);
  expect(button('Сгенерировать').disabled).toBe(true);
  expect(sessionStorage.getItem(KEY)).toContain(FIRST);
});

it.each([
  [409, 'ai_image_conflict'],
  [503, 'ai_image_unavailable'],
  [403, 'ai_admin_denied'],
  [401, 'unauthorized'],
  [500, 'ai_image_not_admitted'],
  [400, 'bad_request'],
])('retains UUID for unproven admission status %s code %s', async (status, code) => {
  vi.mocked(adminCall).mockImplementation(async (_path, init) =>
    init?.method === 'POST'
      ? { ok: false, status, error: { code, message: 'Неопределённый результат' } }
      : missing,
  );
  await render();
  await prompt();
  await click('Сгенерировать');
  expect(sessionStorage.getItem(KEY)).toContain(FIRST);
  expect(button('Сгенерировать').disabled).toBe(true);
  expect(posts()).toHaveLength(1);
});

it.each([400, 403, 409, 429, 503])(
  'permits a corrected new request only after exact first-POST non-admission %s and verified local removal',
  async (status) => {
    vi.mocked(adminCall).mockImplementation(async (_path, init) =>
      init?.method === 'POST'
        ? {
            ok: false,
            status,
            error: { code: 'ai_image_not_admitted', message: 'Явный отказ до очереди' },
          }
        : missing,
    );
    await render();
    await prompt();
    await click('Сгенерировать');
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(settled).toHaveBeenCalledOnce();
    expect(button('Сгенерировать').disabled).toBe(false);
    await prompt('Исправленное описание');
    await click('Сгенерировать');
    expect(posts()).toHaveLength(2);
    expect(JSON.parse(String(posts()[0]![1]!.body)).requestId).not.toBe(
      JSON.parse(String(posts()[1]![1]!.body)).requestId,
    );
  },
);

it('does not treat the same non-admission marker on a GET as permission to send again', async () => {
  sessionStorage.setItem(KEY, JSON.stringify(saved()));
  vi.mocked(adminCall).mockResolvedValue({
    ok: false,
    status: 409,
    error: { code: 'ai_image_not_admitted', message: 'Refusal on read' },
  });
  await render();
  await poll();
  expect(sessionStorage.getItem(KEY)).toContain(OLD);
  expect(posts()).toHaveLength(0);
  expect(button('Сгенерировать').disabled).toBe(true);
});

it('refuses to dispatch when storage is unavailable and stays blocked if refusal removal fails', async () => {
  await render();
  await prompt();
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  await click('Сгенерировать');
  expect(posts()).toHaveLength(0);
  expect(host.textContent).toContain('Генерация не отправлена');
  write.mockRestore();
  await click('Проверить статус пробы');
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  vi.mocked(adminCall).mockImplementation(async (_path, init) =>
    init?.method === 'POST'
      ? { ok: false, status: 429, error: { code: 'ai_image_not_admitted', message: 'Quota' } }
      : missing,
  );
  await click('Сгенерировать');
  expect(posts()).toHaveLength(1);
  expect(sessionStorage.getItem(KEY)).toContain('profile_test');
  expect(button('Сгенерировать').disabled).toBe(true);
  expect(host.textContent).toContain('не удалось очистить');
});

it('recovers the old admin pair first and preserves both old GET 404 and new receipt without another POST', async () => {
  sessionStorage.setItem('asa-ai-image-admin-preview:owner', THREAD);
  sessionStorage.setItem(LEGACY_KEY, OLD);
  sessionStorage.setItem(KEY, JSON.stringify(saved(FIRST)));
  await render();
  await poll();
  expect(personalCall).toHaveBeenCalledWith(
    '/api/ai/threads/' + THREAD + '/image-generations/' + OLD,
    expect.any(Object),
  );
  expect(adminCall).not.toHaveBeenCalled();
  expect(sessionStorage.getItem(LEGACY_KEY)).toBe(OLD);
  expect(sessionStorage.getItem(KEY)).toContain(FIRST);
  expect(button('Сгенерировать').disabled).toBe(true);
  vi.mocked(personalCall).mockResolvedValue({
    ok: true,
    status: 200,
    data: job(OLD, 'failed', true),
  });
  await click('Проверить статус пробы');
  expect(sessionStorage.getItem(LEGACY_KEY)).toBeNull();
  expect(adminCall).toHaveBeenCalledWith(ROOT + '/profile-probes/' + FIRST, expect.any(Object));
  expect(posts()).toHaveLength(0);
});

it('cancels only its recovered legacy request and continues reading after an uncertain cancellation', async () => {
  sessionStorage.setItem('asa-ai-image-admin-preview:owner', THREAD);
  sessionStorage.setItem(LEGACY_KEY, OLD);
  vi.mocked(personalCall).mockImplementation(async (_path, init) =>
    init?.method === 'POST' ? unknown : { ok: true, status: 200, data: job(OLD, 'running', true) },
  );
  await render();
  await click('Отменить пробу');
  const cancellations = vi
    .mocked(personalCall)
    .mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(cancellations).toHaveLength(1);
  expect(cancellations[0]![0]).toBe(
    '/api/ai/threads/' + THREAD + '/image-generations/' + OLD + '/cancel',
  );
  expect(sessionStorage.getItem(LEGACY_KEY)).toBe(OLD);
  expect(posts()).toHaveLength(0);
});

it('keeps a pending receipt bound to its original profile through a selection change and cancels through its own admin route', async () => {
  sessionStorage.setItem(KEY, JSON.stringify(saved()));
  vi.mocked(adminCall).mockImplementation(async (_path, init) =>
    init?.method === 'POST' ? unknown : { ok: true, status: 200, data: probe(OLD, 'running') },
  );
  await render();
  await render({
    profile: { ...catalog.profiles[0]!, recipe: 'other-model@1', name: 'Другой профиль' },
  });
  await click('Отменить пробу');
  const cancellations = vi
    .mocked(adminCall)
    .mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(cancellations).toHaveLength(1);
  expect(cancellations[0]![0]).toBe(ROOT + '/profile-probes/' + OLD + '/cancel');
  expect(sessionStorage.getItem(KEY)).toContain(RECIPE);
  expect(posts()).toHaveLength(0);
  expect(host.textContent).toContain('Сохранённый профиль FP8');
});

it('ignores old-principal late replies and preserves that owner receipt', async () => {
  sessionStorage.setItem(KEY, JSON.stringify(saved()));
  let finish!: (value: AdminApiResult<unknown>) => void;
  const pending = new Promise<AdminApiResult<unknown>>((resolve) => {
    finish = resolve;
  });
  vi.mocked(adminCall).mockReturnValue(pending);
  await render();
  await render({ principalId: 'other-owner' });
  await act(async () => finish({ ok: true, status: 200, data: probe(OLD, 'complete') }));
  expect(sessionStorage.getItem(KEY)).toContain(OLD);
  expect(settled).not.toHaveBeenCalled();
  expect(host.querySelector('a')).toBeNull();
  expect(posts()).toHaveLength(0);
});

it('retains the receipt after malformed, mismatched and rejected reads until an exact terminal result arrives', async () => {
  sessionStorage.setItem(KEY, JSON.stringify(saved()));
  vi.mocked(adminCall).mockResolvedValue({ ok: true, status: 200, data: null });
  await render();
  expect(sessionStorage.getItem(KEY)).toContain(OLD);
  vi.mocked(adminCall).mockResolvedValue({
    ok: true,
    status: 200,
    data: { ...probe(OLD, 'complete'), endpointFingerprint: 'f'.repeat(64) },
  });
  await click('Проверить статус пробы');
  expect(sessionStorage.getItem(KEY)).toContain(OLD);
  vi.mocked(adminCall).mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      ...probe(OLD, 'complete'),
      job: { ...job(OLD, 'complete'), recipe: 'other-model@1' },
    },
  });
  await click('Проверить статус пробы');
  expect(sessionStorage.getItem(KEY)).toContain(OLD);
  vi.mocked(adminCall).mockRejectedValue(new Error('temporary outage'));
  await click('Проверить статус пробы');
  expect(sessionStorage.getItem(KEY)).toContain(OLD);
  vi.mocked(adminCall).mockResolvedValue({ ok: true, status: 200, data: probe(OLD, 'complete') });
  await click('Проверить статус пробы');
  expect(sessionStorage.getItem(KEY)).toBeNull();
  expect(settled).toHaveBeenCalledOnce();
  expect(host.querySelector('a')?.getAttribute('data-thread')).toBe(THREAD);
  expect(host.querySelector('a')?.getAttribute('href')).toContain(
    '/image-generations/' + OLD + '/image',
  );
  expect(host.textContent).toContain('12.6');
  expect(host.textContent).toContain('VRAM');
  expect(vi.mocked(adminCall).mock.calls.some(([path]) => path.endsWith('/publication'))).toBe(
    false,
  );
});

it('fails closed for corrupt stored operations and respects independent probe quota or readiness', async () => {
  sessionStorage.setItem(KEY, '{"requestId":"broken"}');
  await render();
  await prompt();
  await click('Сгенерировать');
  expect(posts()).toHaveLength(0);
  expect(host.textContent).toContain('Не удалось прочитать сохранённую пробу');
  sessionStorage.clear();
  await act(async () => root.unmount());
  root = createRoot(host);
  catalog = { ...catalog, probeRemainingToday: 0 };
  await render();
  await prompt();
  expect(button('Сгенерировать').disabled).toBe(true);
  expect(host.textContent).toContain('Дневной лимит исчерпан');
  await render({ catalog: fixture(), profile: { ...catalog.profiles[0]!, ready: false } });
  expect(button('Сгенерировать').disabled).toBe(true);
  expect(posts()).toHaveLength(0);
});
