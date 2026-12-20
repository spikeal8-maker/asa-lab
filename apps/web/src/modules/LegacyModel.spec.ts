// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type ModuleSummary } from '../api';
import * as apiCall from '../api-call';
import * as launch from '../creator-portal/cad-launch';
import { invalidatePortalSession } from '../portal-requests';
import LegacyModel from './LegacyModel';

vi.mock('../three-d/ThreeDEditor', () => ({ ThreeDEditor: () => 'Classic editor' }));
vi.mock('../components/ClassroomSubmittedProjectPreview', () => ({
  FreeProjectPreview: () => 'Source preview',
}));
const user = { id: 'owner', displayName: 'Автор', email: null };
const source = {
  projectId: 'original',
  moduleKey: 'three-d',
  revision: 7,
  document: { shapes: [] },
};
const pair = {
  sourceProjectId: 'original',
  sourceRevision: 7,
  currentRevision: 7,
  cadProjectId: 'copy',
};
const success = <T>(data: T) => ({ ok: true as const, status: 200, data });
const catalog = (enabled: boolean) =>
  success({
    items: [
      {
        moduleKey: 'cad',
        availability: enabled ? 'active' : 'disabled',
        creatable: enabled,
      } as ModuleSummary,
    ],
  });
const classicChange = vi.fn();
const assign = vi.fn(),
  replace = vi.fn();
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('location', { assign, replace });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(api, 'listProjectModules').mockResolvedValue(catalog(true));
  vi.spyOn(launch, 'checkCadRelease').mockResolvedValue(undefined);
  vi.spyOn(apiCall, 'call').mockImplementation(async (path) => {
    if (path === '/api/projects/original/preview') return success(source);
    if (path === '/api/projects/cad/legacy-copies') return success({ copies: [] });
    if (path === '/api/projects/original/cad-copy') return success(pair);
    throw Error('Unexpected request ' + path);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function open(seatLearner = false) {
  await act(async () =>
    root.render(
      createElement(LegacyModel, {
        user,
        projectId: 'original',
        seatLearner,
        onBack: vi.fn(),
        onClassicChange: classicChange,
        returnTo: { kind: 'home' },
      }),
    ),
  );
}
const clickCopy = async () => {
  const button = host.querySelector<HTMLButtonElement>('button.btn-primary');
  expect(button?.textContent).toContain('Создать копию');
  await act(async () => button!.click());
};
const posts = () =>
  vi.mocked(apiCall.call).mock.calls.filter(([, init]) => init?.method === 'POST');

it('preserves the original, its download and an existing current copy without a write', async () => {
  vi.mocked(apiCall.call)
    .mockResolvedValueOnce(success(source))
    .mockResolvedValueOnce(
      success({
        copies: [
          { ...pair, cadProjectId: 'stale', sourceRevision: 6 },
          { ...pair, cadProjectId: 'original' },
          pair,
        ],
      }),
    );
  await open();
  expect(host.textContent).toContain('Source preview');
  expect(classicChange).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Скачать оригинал');
  expect(host.textContent).not.toContain('Classic editor');
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/cad/projects/copy?returnTo=%2Fhome');
  expect(posts()).toEqual([]);
  expect(assign).not.toHaveBeenCalled();
});

it('replaces the old bookmark for an actual CAD project without another conversion', async () => {
  vi.mocked(apiCall.call).mockResolvedValueOnce(success({ ...source, moduleKey: 'cad' }));
  await open();
  expect(replace).toHaveBeenCalledExactlyOnceWith('/cad/projects/original?returnTo=%2Fhome');
  expect(classicChange).not.toHaveBeenCalled();
  expect(apiCall.call).toHaveBeenCalledTimes(1);
  expect(posts()).toEqual([]);
});

it('only converts a confirmed revision on request and navigates to a distinct project', async () => {
  await open();
  expect(posts()).toEqual([]);
  await clickCopy();
  expect(launch.checkCadRelease).toHaveBeenCalledOnce();
  expect(posts()).toEqual([
    [
      '/api/projects/original/cad-copy',
      expect.objectContaining({
        body: JSON.stringify({ sourceRevision: 7 }),
        headers: { 'idempotency-key': expect.any(String) },
      }),
    ],
  ]);
  expect(assign).toHaveBeenCalledExactlyOnceWith('/cad/projects/copy?returnTo=%2Fhome');
  expect(host.textContent).toContain('Скачать оригинал');
});

it('does not follow a mismatched or stale copy receipt', async () => {
  await open();
  vi.mocked(apiCall.call).mockResolvedValueOnce(success({ ...pair, currentRevision: 8 }));
  await clickCopy();
  expect(assign).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Копия не подтверждена');
  expect(host.textContent).toContain('Скачать оригинал');
});

it('leaves the original available when the editor is unavailable and never posts the copy', async () => {
  vi.mocked(launch.checkCadRelease).mockRejectedValueOnce(new Error('offline'));
  await open();
  await clickCopy();
  expect(posts()).toEqual([]);
  expect(host.textContent).toContain('Скачать оригинал');
  expect(host.textContent).toContain('Не удалось подключить');
});

it('does not post or navigate if the portal session changes during the release check', async () => {
  vi.mocked(launch.checkCadRelease).mockImplementationOnce(async () => invalidatePortalSession());
  await open();
  await clickCopy();
  expect(posts()).toEqual([]);
  expect(assign).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Сеанс изменился');
  expect(host.textContent).not.toMatch(/Source preview|Скачать оригинал|Проверяем копию/);
});

it('retires an existing copy link and the source download when the session changes', async () => {
  vi.mocked(apiCall.call)
    .mockResolvedValueOnce(success(source))
    .mockResolvedValueOnce(success({ copies: [pair] }));
  await open();
  expect(host.querySelector('a')).not.toBeNull();
  await act(async () => invalidatePortalSession());
  expect(host.querySelector('a')).toBeNull();
  expect(host.textContent).not.toMatch(/Source preview|Скачать оригинал/);
  expect(posts()).toEqual([]);
});

it('does not follow a late successful conversion after leaving the original', async () => {
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await open();
  vi.mocked(apiCall.call).mockImplementationOnce(async () => {
    await waiting;
    return success(pair);
  });
  await clickCopy();
  await act(async () => root.render(null));
  await act(async () => finish());
  expect(assign).not.toHaveBeenCalled();
});

it('opens the read-only source for a seat without requesting account copy mappings', async () => {
  await open(true);
  expect(apiCall.call).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('Скачать оригинал');
  expect(host.textContent).not.toMatch(/Создать копию|Classic editor/);
});

it('fails closed for a different project instead of navigating or loading the old editor', async () => {
  vi.mocked(apiCall.call).mockResolvedValueOnce(
    success({ ...source, projectId: 'other', moduleKey: 'cad' }),
  );
  await open();
  expect(host.textContent).toContain('Нет доступа');
  expect(host.textContent).not.toContain('Classic editor');
  expect(replace).not.toHaveBeenCalled();
  expect(posts()).toEqual([]);
});

it('preserves the classic editor when the pilot is off', async () => {
  vi.mocked(api.listProjectModules).mockResolvedValue(catalog(false));
  await open();
  expect(host.textContent).toBe('Classic editor');
  expect(classicChange).toHaveBeenCalledExactlyOnceWith(true);
  await act(async () => root.render(null));
  expect(classicChange).toHaveBeenLastCalledWith(false);
  expect(apiCall.call).not.toHaveBeenCalled();
  expect(launch.checkCadRelease).not.toHaveBeenCalled();
});
