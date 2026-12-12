// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AiAdminWorkspace } from '../AiAdminWorkspace';
import { call } from '../admin-api';
import { aiAdminFixture } from './ai-admin-config.fixture';
import { generationPolicyFixture } from './ai-generation-policy.fixture';
vi.mock('../admin-api', () => ({ call: vi.fn() }));
const comfyConnection = {
  configurationVersion: 1,
  baseUrl: 'http://host.docker.internal:8188',
  source: 'environment',
};
const comfyCatalog = {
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
it('keeps a pending provider switch on cancelled navigation and confirms discard before Settings', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  window.history.replaceState(null, '', '/#/admin/ai?section=connections&provider=deepseek');
  vi.mocked(call).mockImplementation(async (url) => ({
    ok: true,
    status: 200,
    data:
      url === '/api/admin/v1/ai'
        ? aiAdminFixture({
            provider: 'deepseek',
            model: 'deepseek-flash',
            enabled: true,
            apiKeyConfigured: true,
            paidOperationsPerHour: 5,
          })
        : url.includes('generation-policy')
          ? generationPolicyFixture()
          : url.includes('token-budgets')
            ? { configurationVersion: 1, resetAt: '2026-11-01T00:00:00Z', models: [] }
            : { enabled: false },
  }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  try {
    await act(async () =>
      root.render(
        createElement(AiAdminWorkspace, { principalId: 'fixture-owner', onAccessDenied: vi.fn() }),
      ),
    );
    const toggle = host.querySelector<HTMLInputElement>('.asa-cloud-enabled input')!;
    await act(async () => toggle.click());
    expect(host.textContent).toContain('Есть несохранённые изменения');
    const beforeUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);
    const settings = [...host.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(
      (button) => button.textContent === 'Настройки',
    )!;
    await act(async () => settings.click());
    expect(confirm).toHaveBeenCalledOnce();
    expect(settings.getAttribute('aria-selected')).toBe('false');
    expect(toggle.checked).toBe(false);
    expect(vi.mocked(call).mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
    confirm.mockReturnValue(true);
    await act(async () => settings.click());
    expect(settings.getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('[aria-label="Разрешить у провайдера DeepSeek Flash"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  }
});

it.each(['address', 'quota', 'profile', 'prompt'])(
  'protects the ComfyUI %s draft with the existing workspace navigation and unload guard',
  async (draft) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/#/admin/ai?section=comfyui');
    vi.mocked(call)
      .mockReset()
      .mockImplementation(async (path) => ({
        ok: true,
        status: 200,
        data: path.endsWith('/comfyui/settings')
          ? comfyConnection
          : path.endsWith('/comfyui/status')
            ? { connected: true, baseUrl: comfyConnection.baseUrl, version: '0.46.0' }
            : path.endsWith('/images/catalog')
              ? comfyCatalog
              : path.endsWith('/images')
                ? {
                    configurationVersion: 1,
                    recipe: 'flux2-klein-4b-v1',
                    enabled: false,
                    ready: false,
                    reason: 'Missing model',
                    dailyLimit: 10,
                    globalConcurrency: 1,
                    sizes: [768],
                  }
                : path.includes('generation-policy')
                  ? generationPolicyFixture()
                  : path.includes('token-budgets')
                    ? { configurationVersion: 1, resetAt: '2026-11-01T00:00:00Z', models: [] }
                    : { enabled: false },
      }));
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      await act(async () =>
        root.render(
          createElement(AiAdminWorkspace, {
            principalId: 'fixture-owner',
            onAccessDenied: vi.fn(),
          }),
        ),
      );
      if (draft === 'profile') {
        await act(async () =>
          [...host.querySelectorAll('button')]
            .find((button) => button.textContent === 'Добавить профиль')!
            .click(),
        );
      } else {
        const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
          draft === 'address'
            ? '[aria-label="Адрес ComfyUI"]'
            : draft === 'quota'
              ? '.asa-image-settings-panel input[type=number]'
              : '[aria-label="Описание тестового изображения"]',
        )!;
        await act(async () => {
          const prototype =
            field instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(
            field,
            draft === 'address'
              ? 'http://192.168.5.20:8188'
              : draft === 'quota'
                ? '17'
                : 'Мой тестовый робот',
          );
          field.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }
      const beforeUnload = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(beforeUnload);
      expect(beforeUnload.defaultPrevented).toBe(true);
      const settings = [...host.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(
        (button) => button.textContent === 'Настройки',
      )!;
      await act(async () => settings.click());
      expect(confirm).toHaveBeenCalledOnce();
      expect(settings.getAttribute('aria-selected')).toBe('false');
      expect(host.querySelector('[aria-label="Управление генерацией изображений"]')).not.toBeNull();
      expect(
        vi
          .mocked(call)
          .mock.calls.some(([, init]) => init?.method === 'PUT' || init?.method === 'POST'),
      ).toBe(false);
      confirm.mockReturnValue(true);
      await act(async () => settings.click());
      expect(settings.getAttribute('aria-selected')).toBe('true');
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      localStorage.clear();
      sessionStorage.clear();
    }
  },
);
