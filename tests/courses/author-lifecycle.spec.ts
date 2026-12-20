// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { call } from '../../apps/web/src/api-call';
import {
  AuthorLifecycleActions,
  AuthorLifecycleBin,
} from '../../apps/web/src/components/AuthorLifecycle';

vi.mock('../../apps/web/src/api-call', () => ({ call: vi.fn() }));
const request = vi.mocked(call);
const item = { id: 'task-1', title: 'Работа с таблицами', draftRevision: 4 };
const onChanged = vi.fn();
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function click(label: string) {
  const button = [...document.querySelectorAll('button')]
    .filter((b) => b.textContent === label)
    .at(-1);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}

describe('Author lifecycle actions', () => {
  it('keeps cancellation local and sends the confirmed draft revision once', async () => {
    await act(async () =>
      root.render(
        createElement(AuthorLifecycleActions, {
          kind: 'activity',
          item: { ...item, currentPublishedVersionId: null },
          onChanged,
        }),
      ),
    );
    await click('Удалить черновик');
    expect(document.querySelector('dialog')?.textContent).toContain(item.title);
    await click('Отмена');
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce({ ok: true, status: 201, data: {} });
    await click('Удалить черновик');
    await click('В корзину');
    expect(request).toHaveBeenCalledWith('/api/learning/activities/task-1/lifecycle', {
      method: 'POST',
      body: JSON.stringify({ action: 'trash', expectedRevision: 4 }),
    });
    expect(onChanged).toHaveBeenCalledOnce();
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('only offers archive for a publication and keeps conflicts visible', async () => {
    await act(async () =>
      root.render(
        createElement(AuthorLifecycleActions, {
          kind: 'activity',
          item: { ...item, currentPublishedVersionId: 'v1' },
          onChanged,
        }),
      ),
    );
    expect(host.textContent).not.toContain('Удалить');
    request.mockResolvedValueOnce({
      ok: false,
      status: 409,
      error: { code: 'revision_conflict', message: 'Обновите список' },
    });
    await click('В архив');
    await click('В архив');
    expect(document.querySelector('[role=alert]')?.textContent).toBe('Обновите список');
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('loads storage on demand, partitions the list and requires a second confirmation for purge', async () => {
    request.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        items: [
          { ...item, area: 'archive', changedAt: '2026-01-01' },
          {
            ...item,
            id: 'item-2',
            area: 'trash',
            changedAt: '2026-01-02',
            title: 'Пробное задание',
          },
        ],
      },
    });
    await act(async () =>
      root.render(createElement(AuthorLifecycleBin, { kind: 'activity', onChanged })),
    );
    expect(request).not.toHaveBeenCalled();
    await click('Архив и корзина');
    expect(document.querySelector('dialog')?.textContent).toContain(item.title);
    expect(document.querySelector('dialog')?.textContent).not.toContain('Удалить навсегда');
    await click('Корзина');
    expect(document.querySelector('dialog')?.textContent).not.toContain(item.title);
    await click('Удалить навсегда');
    expect(request).toHaveBeenCalledOnce();
    request.mockResolvedValueOnce({ ok: true, status: 201, data: {} });
    await click('Удалить навсегда');
    expect(request).toHaveBeenLastCalledWith('/api/learning/activities/item-2/lifecycle', {
      method: 'POST',
      body: JSON.stringify({ action: 'purge', expectedRevision: 4, confirmPurgeId: 'item-2' }),
    });
    expect(document.querySelector('dialog')?.textContent).toContain('Корзина пуста.');
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('restores courses from trash without altering the existing course archive', async () => {
    request.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { items: [{ ...item, area: 'trash', changedAt: '2026-01-01' }] },
    });
    await act(async () =>
      root.render(createElement(AuthorLifecycleBin, { kind: 'course', onChanged })),
    );
    await click('Корзина');
    expect(request).toHaveBeenCalledWith('/api/courses/lifecycle/list', expect.anything());
    request.mockResolvedValueOnce({ ok: true, status: 201, data: {} });
    await click('Восстановить');
    await click('Восстановить');
    expect(request).toHaveBeenLastCalledWith('/api/courses/task-1/lifecycle', {
      method: 'POST',
      body: JSON.stringify({ action: 'restore', expectedRevision: 4 }),
    });
    expect(onChanged).toHaveBeenCalledOnce();
  });
});
