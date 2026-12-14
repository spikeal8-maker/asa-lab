// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AI_TOOL_IDS, AI_TOOL_LABELS } from '@asa-lab/contracts';
import { call } from '../admin-api';
import { AiAdminWorkspace } from '../AiAdminWorkspace';

vi.mock('../admin-api', () => ({
  call: vi.fn(async () => ({
    ok: false,
    status: 503,
    error: { code: 'offline', message: 'Fixture offline' },
  })),
}));

vi.mock('../AdminAiGenerationPolicy', () => ({ AdminAiGenerationPolicy: () => null }));
vi.mock('../AdminAiTokenBudgets', () => ({
  AdminAiTokenBudgets: ({ renderModels }: { renderModels: (budgetFor: () => null) => unknown }) =>
    renderModels(() => null),
}));
vi.mock('../AdminAiUsageOverview', () => ({ AdminAiUsageOverview: () => null }));
vi.mock('../AdminAiPage', () => ({ AiAdminPage: () => null }));
vi.mock('../AdminOllamaPage', () => ({ AdminOllamaPage: () => null }));
vi.mock('../AdminComfyUiPage', () => ({ AdminComfyUiPage: () => null }));
vi.mock('../AdminAiWebSearch', () => ({ AdminAiWebSearch: () => null }));

it('mounts the theme opt-in only for Connections and Settings and removes it on navigation and unmount', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/#/admin/ai?section=settings');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const bodyClass = document.body.className;
  const htmlClass = document.documentElement.className;
  const bodyStyle = document.body.getAttribute('style');
  try {
    await act(async () =>
      root.render(
        createElement(AiAdminWorkspace, {
          principalId: 'settings-theme-test',
          onAccessDenied: vi.fn(),
        }),
      ),
    );
    expect(host.querySelector('.asa-ai-settings')?.id).toBe('ai-panel-settings');
    for (const section of [
      'prompt',
      'connections',
      'settings',
      'overview',
      'connections',
      'settings',
    ]) {
      const tab = host.querySelector<HTMLButtonElement>('#ai-tab-' + section)!;
      await act(async () => tab.click());
      expect(host.querySelectorAll('.asa-ai-settings')).toHaveLength(
        section === 'settings' || section === 'connections' ? 1 : 0,
      );
      expect(document.body.className).toBe(bodyClass);
      expect(document.documentElement.className).toBe(htmlClass);
      expect(document.body.getAttribute('style')).toBe(bodyStyle);
    }
  } finally {
    await act(async () => root.unmount());
    expect(host.querySelector('.asa-ai-settings')).toBeNull();
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it('retains the first tool edit through shell updates and uses the latest access guard on explicit reload', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/#/admin/ai?section=settings');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const denied = vi.fn(),
    latest = vi.fn();
  const response = {
    ok: true as const,
    status: 200,
    data: {
      schemaVersion: 1,
      configurationVersion: 2,
      tools: AI_TOOL_IDS.map((id) => ({
        id,
        label: AI_TOOL_LABELS[id],
        enabled: true,
        instructions: '',
        available: true,
        reason: null,
        parameters: [],
        resultDescription: '',
        hardLimits: [],
      })),
    },
  };
  const render = async (onAccessDenied: () => void, principalId = 'settings-editor') =>
    act(async () => root.render(createElement(AiAdminWorkspace, { principalId, onAccessDenied })));
  vi.mocked(call).mockClear().mockResolvedValue(response);
  try {
    await render(denied);
    const weather = () =>
      host.querySelector<HTMLInputElement>('article[aria-label="Погода"] input[type="checkbox"]')!;
    expect(weather().checked).toBe(true);
    await act(async () => weather().click());
    expect(weather().checked).toBe(false);
    // App creates a new callback when session or navigation data arrives.
    await render(latest);
    expect(weather().checked).toBe(false);
    expect(vi.mocked(call).mock.calls.filter(([url]) => url.endsWith('/tool-policy'))).toHaveLength(
      1,
    );
    vi.mocked(call).mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: { code: 'denied', message: 'Нет доступа' },
    });
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('[aria-label="Обновить состояние инструментов"]')!
        .click(),
    );
    expect(latest).toHaveBeenCalledOnce();
    expect(denied).not.toHaveBeenCalled();
    await render(latest, 'another-editor');
    expect(weather().checked).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    vi.mocked(call).mockReset();
    vi.unstubAllGlobals();
  }
});
