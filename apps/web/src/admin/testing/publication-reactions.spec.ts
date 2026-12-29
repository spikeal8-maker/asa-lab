// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PublicationReactionSettings } from '../PublicationReactionSettings';
import { call } from '../admin-api';
vi.mock('../admin-api', () => ({ call: vi.fn() }));
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(call).mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
it('allows one-click toggling with current revision and version, retiring counts on conflict', async () => {
  vi.mocked(call)
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { likeCount: 12, reactionsEnabled: false, reactionsVersion: 4 },
    })
    .mockResolvedValueOnce({
      ok: false,
      status: 409,
      error: { code: 'conflict', message: 'private' },
    });
  await act(async () =>
    root.render(
      createElement(PublicationReactionSettings, {
        publicationId: 'pub',
        revisionId: 'revision',
        initial: { likeCount: 12, reactionsEnabled: true, reactionsVersion: 3 },
        onAccessDenied: vi.fn(),
      }),
    ),
  );
  expect(host.querySelector('details, input, textarea')).toBeNull();
  expect(host.textContent).toContain('12 нравится · Реакции включены');
  expect(host.querySelector('button')!.textContent).toBe('Отключить реакции');
  await act(async () => host.querySelector('button')!.click());
  expect(call).toHaveBeenCalledWith('/api/admin/v1/publications/pub/reactions', {
    method: 'POST',
    body: JSON.stringify({
      enabled: false,
      expectedVersion: 3,
      expectedRevisionId: 'revision',
    }),
  });
  expect(host.textContent).toContain('12 нравится · Реакции выключены');
  expect(host.querySelector('button')!.textContent).toBe('Включить реакции');
  await act(async () => host.querySelector('button')!.click());
  expect(call).toHaveBeenLastCalledWith('/api/admin/v1/publications/pub/reactions', {
    method: 'POST',
    body: JSON.stringify({ enabled: true, expectedVersion: 4, expectedRevisionId: 'revision' }),
  });
  expect(host.querySelector('button')).toBeNull();
  expect(host.textContent).not.toContain('12 нравится');
  expect(host.textContent).toContain('изменилась');
  expect(host.textContent).not.toContain('private');
});
