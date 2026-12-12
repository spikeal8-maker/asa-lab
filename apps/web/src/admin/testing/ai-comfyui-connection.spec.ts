// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdminComfyUiPage } from '../AdminComfyUiPage';
import { call } from '../admin-api';
vi.mock('../admin-api', () => ({ call: vi.fn() }));
const config = {
  configurationVersion: 1,
  baseUrl: 'http://host.docker.internal:8188',
  source: 'environment',
};
const details = {
  connected: true,
  baseUrl: config.baseUrl,
  version: '0.46.0',
  devices: [{ name: 'RTX 3060', vramTotalBytes: 12 * 1024 ** 3 }],
};
const emptyCatalog = {
  registryVersion: 1,
  endpointRevision: 1,
  endpointFingerprint: 'a'.repeat(64),
  activeRecipe: 'flux2-klein-4b-v1',
  probeDailyLimit: 10,
  probeRemainingToday: 10,
  profiles: [],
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
let root: Root, host: HTMLDivElement;
const denied = vi.fn();
const fallback = async (path: string, init?: RequestInit) => ({
  ok: true as const,
  status: 200,
  data: path.endsWith('/settings')
    ? init?.method === 'PUT'
      ? {
          config: {
            ...config,
            configurationVersion: 2,
            baseUrl: JSON.parse(String(init.body)).baseUrl,
          },
          status: { ...details, baseUrl: JSON.parse(String(init.body)).baseUrl },
        }
      : config
    : path.endsWith('/probe')
      ? { ...details, baseUrl: JSON.parse(String(init?.body)).baseUrl }
      : path.endsWith('/catalog')
        ? emptyCatalog
        : path.endsWith('/images')
          ? {
              configurationVersion: 1,
              enabled: false,
              dailyLimit: 10,
              globalConcurrency: 1,
              sizes: [768],
              recipe: 'flux2-klein-4b-v1',
              ready: false,
              reason: 'FP4 encoder missing',
            }
          : details,
});
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  denied.mockReset();
  vi.mocked(call).mockReset().mockImplementation(fallback);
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
async function render() {
  await act(async () => root.render(createElement(AdminComfyUiPage, { onAccessDenied: denied })));
}
async function input(value: string) {
  const field = host.querySelector<HTMLInputElement>('[aria-label="Адрес ComfyUI"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function click(text: string) {
  await act(async () =>
    [...host.querySelectorAll('button')]
      .find((button) => button.textContent === text || button.getAttribute('aria-label') === text)!
      .click(),
  );
}
it('keeps a connected GPU independent of an unavailable default profile and explains an empty catalogue', async () => {
  await render();
  expect(host.textContent).toContain('ComfyUI подключён');
  expect(host.textContent).toContain('RTX 3060');
  expect(host.textContent).toContain('Генерация не готова');
  expect(host.textContent).toContain('Профилей пока нет');
  expect(host.querySelector('a[href*="COMFYUI_LOCAL_IMAGES"]')).not.toBeNull();
  expect(vi.mocked(call).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});
it('rejects malformed GPU metadata without a stale green connection', async () => {
  vi.mocked(call).mockImplementation((path, init) =>
    path.endsWith('/status')
      ? Promise.resolve({ ok: true, status: 200, data: { ...details, devices: [{}] } })
      : fallback(path, init),
  );
  await render();
  expect(host.textContent).toContain('несовместим');
  expect(host.textContent).not.toContain('ComfyUI подключён');
});
it('checks an unsaved address and applies only an explicit revisioned save', async () => {
  await render();
  await input('http://192.168.5.20:8188');
  await click('Проверить адрес');
  expect(host.textContent).toContain('ещё не сохранён');
  expect(vi.mocked(call).mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  await click('Сохранить адрес');
  const writes = vi
    .mocked(call)
    .mock.calls.filter(
      ([path, init]) => path.endsWith('/comfyui/settings') && init?.method === 'PUT',
    );
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0]![1]!.body))).toMatchObject({
    configurationVersion: 1,
    baseUrl: 'http://192.168.5.20:8188',
  });
  expect(host.querySelector<HTMLInputElement>('[aria-label="Адрес ComfyUI"]')!.value).toBe(
    'http://192.168.5.20:8188',
  );
});
it('preserves the same write UUID after an unknown endpoint save', async () => {
  await render();
  await input('http://192.168.5.20:8188');
  vi.mocked(call).mockImplementation((path, init) =>
    path.endsWith('/settings') && init?.method === 'PUT'
      ? Promise.resolve({ ok: false, status: 0, error: { code: 'network', message: 'Unknown' } })
      : fallback(path, init),
  );
  await click('Сохранить адрес');
  await click('Сохранить адрес');
  const writes = vi
    .mocked(call)
    .mock.calls.filter(([, init]) => init?.method === 'PUT')
    .map(([, init]) => JSON.parse(String(init?.body)));
  expect(writes).toHaveLength(2);
  expect(writes[0].requestId).toBe(writes[1].requestId);
});
it('invalidates the green GPU when a manual probe fails or throws', async () => {
  await render();
  vi.mocked(call).mockImplementation((path, init) =>
    path.endsWith('/probe') ? Promise.reject(new Error('offline')) : fallback(path, init),
  );
  await click('Проверить адрес');
  expect(host.textContent).not.toContain('ComfyUI подключён');
  expect(host.textContent).toContain('Нет связи с ComfyUI');
});
it('fences a delayed background success after a newer manual failure', async () => {
  let resolve!: (value: unknown) => void;
  const pending = new Promise((complete) => {
    resolve = complete;
  });
  vi.mocked(call).mockImplementation((path, init) =>
    path.endsWith('/status') ? (pending as ReturnType<typeof call>) : fallback(path, init),
  );
  await render();
  vi.mocked(call).mockImplementation((path, init) =>
    path.endsWith('/probe')
      ? Promise.resolve({
          ok: false,
          status: 503,
          error: { code: 'offline', message: 'Server offline' },
        })
      : fallback(path, init),
  );
  await click('Проверить адрес');
  await act(async () => resolve({ ok: true, status: 200, data: details }));
  expect(host.textContent).not.toContain('ComfyUI подключён');
  expect(host.textContent).toContain('Server offline');
});
it('does not issue refresh reads while a settings save is in flight', async () => {
  await render();
  await input('http://192.168.5.20:8188');
  let finish!: (value: unknown) => void;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  vi.mocked(call).mockImplementation((path, init) =>
    path.endsWith('/settings') && init?.method === 'PUT'
      ? (pending as ReturnType<typeof call>)
      : fallback(path, init),
  );
  await click('Сохранить адрес');
  const reads = vi.mocked(call).mock.calls.length;
  await click('Проверить состояние');
  expect(vi.mocked(call).mock.calls).toHaveLength(reads);
  await act(async () =>
    finish({
      ok: true,
      status: 200,
      data: {
        config: { ...config, configurationVersion: 2, baseUrl: 'http://192.168.5.20:8188' },
        status: { ...details, baseUrl: 'http://192.168.5.20:8188' },
      },
    }),
  );
  expect(host.querySelector<HTMLInputElement>('[aria-label="Адрес ComfyUI"]')!.value).toBe(
    'http://192.168.5.20:8188',
  );
});
