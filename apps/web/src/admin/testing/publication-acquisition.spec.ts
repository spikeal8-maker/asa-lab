// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PublicationAcquisitionSettings } from '../PublicationAcquisitionSettings';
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
it('uses the displayed version directly and reloads the switch after a conflict', async () => {
  vi.mocked(call)
    .mockResolvedValueOnce({ ok: true, status: 200, data: { enabled: false, version: 7 } })
    .mockResolvedValueOnce({
      ok: false,
      status: 409,
      error: { code: 'conflict', message: 'private' },
    });
  await act(async () =>
    root.render(createElement(PublicationAcquisitionSettings, { onAccessDenied: vi.fn() })),
  );
  expect(host.textContent).toContain('Копирование проектов');
  expect(host.textContent).toContain('Отключено для всех');
  expect(host.querySelector('button')!.textContent).toBe('Включить копирование');
  expect(host.querySelector('input, textarea')).toBeNull();
  await act(async () => host.querySelector('button')!.click());
  expect(call).toHaveBeenLastCalledWith('/api/admin/v1/publications/acquisition', {
    method: 'POST',
    body: JSON.stringify({ enabled: true, expectedVersion: 7 }),
  });
  expect(host.querySelector('button')!.textContent).toBe('Проверить состояние');
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('изменилась');
  expect(host.textContent).not.toContain('private');
  vi.mocked(call).mockResolvedValueOnce({
    ok: true,
    status: 200,
    data: { enabled: true, version: 8 },
  });
  await act(async () => host.querySelector('button')!.click());
  expect(host.querySelector('button')!.textContent).toBe('Отключить копирование');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
