// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClassroomProjectSettings } from './ClassroomProjectSettings';
import { call } from '../api-call';
vi.mock('../api-call', () => ({ call: vi.fn() }));
let host: HTMLDivElement;
let root: Root;
const defaults = {
  ok: true as const,
  status: 200,
  data: { publish: false, download: false, version: 0 },
};
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(call).mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render(classroomId = 'class-a', seatId?: string) {
  await act(async () => {
    root.render(
      createElement(ClassroomProjectSettings, {
        classroomId,
        ...(seatId === undefined ? {} : { seatId }),
      }),
    );
  });
}
async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}
describe('Classroom project permissions', () => {
  it('renders default OFF, independent switches, pending save and recoverable conflict', async () => {
    vi.mocked(call).mockResolvedValueOnce(defaults);
    await render();
    const inputs = host.querySelectorAll('input');
    expect([...inputs].every((input) => !input.checked)).toBe(true);
    await click(inputs[0]!);
    let resolve!: (value: unknown) => void;
    vi.mocked(call).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done as typeof resolve;
        }),
    );
    await click(
      [...host.querySelectorAll('button')].find(
        (button) => button.textContent === 'Сохранить разрешения',
      )!,
    );
    expect([...inputs].every((input) => input.disabled)).toBe(true);
    expect(call).toHaveBeenLastCalledWith(expect.stringContaining('class-a/policy'), {
      method: 'PUT',
      body: JSON.stringify({ publish: true, download: false, expectedVersion: 0 }),
    });
    await act(async () => {
      resolve({ ok: false, status: 409, error: { code: 'version_conflict', message: 'conflict' } });
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Настройки уже изменились');
    vi.mocked(call).mockResolvedValueOnce({
      ...defaults,
      data: { publish: false, download: true, version: 1 },
    });
    await click(
      [...host.querySelectorAll('button')].find(
        (button) => button.textContent === 'Обновить разрешения',
      )!,
    );
    expect(host.querySelectorAll('input')[1]!.checked).toBe(true);
  });
  it.each([0, 2])(
    'refreshes only an implicit publication default on mode change, preserving local work (version %i)',
    async (version) => {
      vi.mocked(call).mockResolvedValueOnce({
        ...defaults,
        data: { ...defaults.data, comments: false, version },
      });
      const show = (standardAccess: boolean) =>
        act(async () =>
          root.render(
            createElement(ClassroomProjectSettings, { classroomId: 'class-a', standardAccess }),
          ),
        );
      await show(false);
      const [publish, download] = host.querySelectorAll('input');
      await click(download!);
      expect(publish!.checked).toBe(false);
      await show(true);
      expect(host.textContent).toContain('только для учеников с личной защитой');
      expect(publish!.checked).toBe(version === 0);
      expect(download!.checked).toBe(true);
      await show(false);
      expect(host.textContent).not.toContain('только для учеников с личной защитой');
      expect(publish!.checked).toBe(false);
      expect(download!.checked).toBe(true);
    },
  );
  it('does not adopt an old class response after switching context', async () => {
    let resolve!: (value: unknown) => void;
    vi.mocked(call).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done as typeof resolve;
        }),
    );
    await render('old-class');
    vi.mocked(call).mockResolvedValueOnce(defaults);
    await render('new-class');
    await act(async () => {
      resolve({ ...defaults, data: { publish: true, download: true, version: 9 } });
    });
    expect([...host.querySelectorAll('input')].every((input) => !input.checked)).toBe(true);
  });
  it('keeps two independent per-Seat inherit/allow/deny controls', async () => {
    vi.mocked(call).mockResolvedValueOnce({
      ...defaults,
      data: { ...defaults.data, publishOverride: 'inherit', downloadOverride: 'inherit' },
    });
    await render('class-a', 'seat-a');
    const selects = host.querySelectorAll('select');
    expect(selects).toHaveLength(3);
    // An old API without comments must not make the new permission editable.
    expect(selects[2]!.disabled).toBe(true);
    await act(async () => {
      selects[0]!.value = 'allow';
      selects[0]!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      selects[1]!.value = 'deny';
      selects[1]!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    vi.mocked(call).mockResolvedValueOnce({
      ...defaults,
      data: { ...defaults.data, version: 1, publishOverride: 'allow', downloadOverride: 'deny' },
    });
    await click(
      [...host.querySelectorAll('button')].find(
        (button) => button.textContent === 'Сохранить разрешения',
      )!,
    );
    expect(call).toHaveBeenLastCalledWith(expect.stringContaining('class-a/seats/seat-a'), {
      method: 'PUT',
      body: JSON.stringify({
        publishOverride: 'allow',
        downloadOverride: 'deny',
        expectedVersion: 0,
      }),
    });
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      'Разрешения проектов сохранены.',
    );
  });
  it('saves class comment permission independently and supports a learner override', async () => {
    vi.mocked(call).mockResolvedValueOnce({
      ...defaults,
      data: { ...defaults.data, comments: false },
    });
    await render();
    await click(host.querySelectorAll('input')[2]!);
    vi.mocked(call).mockResolvedValueOnce({
      ...defaults,
      data: { ...defaults.data, comments: true, version: 1 },
    });
    await click(
      [...host.querySelectorAll('button')].find((b) => b.textContent === 'Сохранить разрешения')!,
    );
    expect(JSON.parse(vi.mocked(call).mock.calls.at(-1)![1]!.body as string)).toEqual({
      publish: false,
      download: false,
      comments: true,
      expectedVersion: 0,
    });
    vi.mocked(call).mockResolvedValueOnce({
      ...defaults,
      data: {
        ...defaults.data,
        comments: false,
        publishOverride: 'inherit',
        downloadOverride: 'inherit',
        commentsOverride: 'inherit',
      },
    });
    await render('class-a', 'seat-a');
    await act(async () => {
      const select = host.querySelectorAll('select')[2]!;
      select.value = 'allow';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    vi.mocked(call).mockResolvedValueOnce({
      ...defaults,
      data: {
        ...defaults.data,
        comments: true,
        publishOverride: 'inherit',
        downloadOverride: 'inherit',
        commentsOverride: 'allow',
        version: 1,
      },
    });
    await click(
      [...host.querySelectorAll('button')].find((b) => b.textContent === 'Сохранить разрешения')!,
    );
    expect(JSON.parse(vi.mocked(call).mock.calls.at(-1)![1]!.body as string)).toEqual({
      publishOverride: 'inherit',
      downloadOverride: 'inherit',
      commentsOverride: 'allow',
      expectedVersion: 0,
    });
  });

  it('sets limits from a class without thresholds, blocks invalid thresholds, and explicitly removes only one', async () => {
    const initial = { publish: false, comments: true, download: true, version: 3 };
    vi.mocked(call).mockResolvedValueOnce({ ...defaults, data: initial });
    await render();
    const [download, comments] = host.querySelectorAll('select');
    const change = async (element: HTMLInputElement | HTMLSelectElement, value: string) => {
      await act(async () => {
        const prototype =
          element instanceof HTMLInputElement
            ? HTMLInputElement.prototype
            : HTMLSelectElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, value);
        element.dispatchEvent(
          new Event(element instanceof HTMLInputElement ? 'input' : 'change', { bubbles: true }),
        );
      });
    };
    await change(download!, 'rating');
    await change(comments!, 'rating');
    const inputs = host.querySelectorAll<HTMLInputElement>('input[type=number]');
    const submit = host.querySelector<HTMLButtonElement>('button')!;
    for (const invalid of ['', '-1', '1.5', '101']) {
      await change(inputs[0]!, invalid);
      expect(submit.disabled).toBe(true);
      expect(host.querySelector('[role=alert]')?.textContent).toContain('от 0 до 100');
    }
    await change(inputs[0]!, '70');
    await change(inputs[1]!, '0');
    const updated = { ...initial, downloadMinRating: 70, commentsMinRating: 0, version: 4 };
    vi.mocked(call).mockResolvedValueOnce({ ...defaults, data: updated });
    await click(submit);
    expect(JSON.parse(vi.mocked(call).mock.calls.at(-1)![1]!.body as string)).toEqual({
      publish: false,
      download: true,
      comments: true,
      downloadMinRating: 70,
      commentsMinRating: 0,
      expectedVersion: 3,
    });
    expect(submit.disabled).toBe(true);
    await change(comments!, 'always');
    expect(host.querySelectorAll('input[type=number]')).toHaveLength(1);
    vi.mocked(call).mockResolvedValueOnce({
      ...defaults,
      data: { ...initial, downloadMinRating: 70, version: 5 },
    });
    await click(submit);
    expect(JSON.parse(vi.mocked(call).mock.calls.at(-1)![1]!.body as string)).toEqual({
      publish: false,
      download: true,
      comments: true,
      downloadMinRating: 70,
      commentsMinRating: null,
      expectedVersion: 4,
    });
    expect(submit.disabled).toBe(true);
  });
});
