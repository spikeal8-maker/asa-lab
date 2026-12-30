// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Classroom } from '../api';
import { SchoolTimeProvider } from './school-time';
import AllClassProjects from './AllClassProjects';

const { prepare, gallery, previewScope } = vi.hoisted(() => ({
  prepare: vi.fn(),
  gallery: vi.fn(),
  previewScope: vi.fn(),
}));
vi.mock('../classroom-observation-api', () => ({ observationApi: { prepare, gallery } }));
vi.mock('./WorkPreview', () => ({
  classroomWorkScope: previewScope,
  WorkPreview: () => null,
  WorkSnapshot: () => null,
}));
const rooms = [
  { id: 'a', title: '7 А', status: 'active', teacherRole: 'owner' },
  { id: 'b', title: '8 Б', status: 'archived', teacherRole: 'co_teacher' },
  { id: 'c', title: '9 В', status: 'active', teacherRole: 'student' },
] as unknown as Classroom[];
const work = {
  id: 'p',
  title: 'Датчик',
  seatId: 's',
  classroomTitle: '8 Б',
  classroomId: 'b',
  student: 'Лена',
  avatarKey: 'asa-avatar-11',
  classroomArchived: true,
  status: 'active',
  assigned: true,
  moduleKey: 'electronics',
  updatedAt: '2026-05-04T20:00:00Z',
};
const page = { ok: true, data: { items: [work], total: 1, nextOffset: null } };
let host: HTMLElement;
let root: Root;
const open = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('main');
  document.body.append(host);
  root = createRoot(host);
  prepare.mockResolvedValue({ ok: true });
  gallery.mockResolvedValue(page);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});
async function render(classrooms = rooms) {
  await act(async () =>
    root.render(
      createElement(SchoolTimeProvider, {
        timeZone: 'Europe/Moscow',
        children: createElement(AllClassProjects, { classrooms, onOpenProject: open }),
      }),
    ),
  );
}
async function click(selector: string) {
  await act(async () => host.querySelector<HTMLElement>(selector)!.click());
}
async function select(label: string, value: string) {
  const el = host.querySelector<HTMLSelectElement>('[aria-label="' + label + '"]')!;
  await act(async () => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
describe('teacher gallery', () => {
  it('queries only taught classes and opens the correct archived class and learner', async () => {
    await render();
    expect(prepare).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
    expect(host.textContent).not.toContain('9 В');
    expect(host.querySelector('li')?.textContent).toContain('Лена · 8 Б · архив');
    expect(host.querySelector('.classroom-work-card-avatar')?.getAttribute('src')).toBe(
      '/assets/avatars/default/avatar-11.webp',
    );
    await click('.classroom-work-card-preview');
    expect(previewScope).toHaveBeenCalledWith('electronics', 'b', 's', true, false);
    await click('.classroom-work-card-editor');
    expect(open).toHaveBeenCalledExactlyOnceWith(
      'p',
      'electronics',
      expect.objectContaining({ scope: 'all' }),
    );
  });
  it('restores a filtered page when returning from the editor without sharing the query in a URL', async () => {
    const initialFilters = {
      scope: 'b',
      module: 'electronics',
      assignment: 'assigned',
      sort: 'opens',
      offset: 30,
      archive: true,
      search: 'Лена',
    };
    await act(async () =>
      root.render(
        createElement(SchoolTimeProvider, {
          timeZone: 'Europe/Moscow',
          children: createElement(AllClassProjects, {
            classrooms: rooms,
            onOpenProject: open,
            initialFilters,
          }),
        }),
      ),
    );
    expect(gallery.mock.lastCall?.[0]).toMatchObject({
      classroom: 'b',
      search: 'Лена',
      offset: 30,
      archive: 'true',
      sort: 'opens',
    });
    expect((host.querySelector('input[type=search]') as HTMLInputElement).value).toBe('Лена');
    const href = host.querySelector('a')?.href;
    expect(href).toBeTruthy();
    expect(decodeURIComponent(href!)).not.toContain('Лена');
    await click('.classroom-work-card-editor');
    expect(open).toHaveBeenCalledExactlyOnceWith('p', 'electronics', initialFilters);
  });
  it('does not request works for enrolled-only accounts', async () => {
    await render(rooms.slice(2));
    expect(gallery).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Пока нет классов');
  });
  it('combines filters, resets paging on sort, and clears all filters without preparing twice', async () => {
    gallery.mockResolvedValueOnce({ ok: true, data: { items: [work], nextOffset: 30, total: 31 } });
    await render();
    await click('.acp-pages button:last-child');
    expect(gallery.mock.lastCall?.[0]).toMatchObject({ offset: 30 });
    await select('Сортировка проектов', 'time');
    expect(gallery.mock.lastCall?.[0]).toMatchObject({ offset: 0, sort: 'time' });
    await select('Класс', 'b');
    await select('Редактор', 'blocks');
    await select('Тип работы', 'assigned');
    await click('input[type="checkbox"]');
    expect(gallery.mock.lastCall?.[0]).toMatchObject({
      classroom: 'b',
      module: 'blocks',
      assignment: 'assigned',
      archive: 'true',
      sort: 'time',
    });
    expect(gallery.mock.lastCall?.[0]).not.toHaveProperty('group');
    await click('.acp-count button');
    expect(gallery.mock.lastCall?.[0]).toMatchObject({
      group: 'all',
      module: '',
      assignment: '',
      archive: 'false',
      sort: 'updated',
    });
    expect(prepare).toHaveBeenCalledTimes(1);
  });
  it('ignores a stale response and discards results if teacher access ends', async () => {
    let resolve!: (data: typeof page) => void;
    gallery.mockReturnValueOnce(
      new Promise<typeof page>((done) => {
        resolve = done;
      }),
    );
    await render();
    const old = gallery.mock.calls[0]![1] as AbortSignal;
    gallery.mockResolvedValueOnce({ ok: true, data: { total: 0, items: [], nextOffset: null } });
    await select('Класс', 'archived');
    await act(async () => resolve(page));
    expect(old.aborted).toBe(true);
    expect(host.textContent).toContain('Проекты не найдены');
    expect(host.querySelector('li')).toBeNull();
    await click('.acp-empty button');
    expect(host.querySelector('li')).not.toBeNull();
    gallery.mockResolvedValueOnce({ ok: false });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(host.querySelector('li')).toBeNull();
    expect(host.querySelector('[role=alert]')).not.toBeNull();
    await click('[role=alert] button');
    expect(host.querySelector('li')).not.toBeNull();
  });
  it('debounces the title search and trims whitespace', async () => {
    vi.useFakeTimers();
    await render();
    const field = host.querySelector('input[type=search]')!;
    await act(async () => {
      for (const q of ['Д', 'Да', ' Датчик ']) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, q);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    expect(gallery).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(gallery).toHaveBeenCalledTimes(2);
    expect(gallery.mock.lastCall?.[0]).toMatchObject({ search: 'Датчик', offset: 0 });
  });
});
