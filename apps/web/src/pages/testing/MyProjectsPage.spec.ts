// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type Project } from '../../api';
import { QuickProjectCreation } from '../../creator-portal/QuickProjectCreation';
import {
  creatorViewFromHash,
  creatorViewToHash,
  type ProjectListView,
} from '../../creator-portal/navigation';
import { publicProjectsApi } from '../../projects-public/api';
import { MyProjectsPage } from '../MyProjectsPage';

const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  title: id,
  moduleKey: 'electronics',
  scope: 'personal',
  classroomId: null,
  status: 'active',
  createdAt: '2026-12-01',
  updatedAt: '2026-12-02',
  preview: null,
  copiedFrom: null,
  snapshotRevision: null,
  ...extra,
});
type Page = Awaited<ReturnType<typeof api.listProjects>>;
const page = (items: Project[], nextCursor: string | null = null): Page => ({
  ok: true,
  status: 200,
  data: { items, nextCursor },
});

let root: Root, host: HTMLDivElement;
let intersect: (() => void) | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(node: Element) {
        if (node.matches('.project-list-end')) intersect = this.fire;
      }
      fire = () => this.callback([{ isIntersecting: true }]);
      disconnect() {
        if (intersect === this.fire) intersect = undefined;
      }
    },
  );
  sessionStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(api, 'listProjectModules').mockResolvedValue({
    ok: true,
    status: 200,
    data: { items: [] },
  });
  vi.spyOn(api, 'myProjectFeedback').mockResolvedValue({
    ok: true,
    status: 200,
    data: { items: {} },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Library() {
  const [view, onView] = useState<ProjectListView>({ kind: 'my-projects' });
  return createElement(QuickProjectCreation, {
    contextKey: 'personal',
    onCreated: vi.fn(),
    children: createElement(MyProjectsPage, { view, onView, onOpenProject: vi.fn() }),
  });
}
const show = () => act(async () => root.render(createElement(Library)));
const titles = () => [...host.querySelectorAll('.project-card-title')].map((t) => t.textContent);
const click = (name: string, scope: ParentNode = host) =>
  act(async () => {
    const control = [...scope.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
    );
    expect(control, name).toBeDefined();
    control!.click();
  });
async function archive(title: string) {
  const menu = host.querySelector<HTMLElement>(
    `summary[aria-label="Действия с проектом ${title}"]`,
  )!;
  await act(async () => menu.click());
  await click('Архивировать', menu.closest('details')!);
}

it('appends on intersection, updates duplicate ids and stops on a repeated cursor', async () => {
  const list = vi
    .spyOn(api, 'listProjects')
    .mockResolvedValueOnce(page([project('A'), project('B')], 'after-B'))
    .mockResolvedValueOnce(page([project('B', { title: 'B2' }), project('C')], 'after-B'));
  await show();
  // No saved scroll position: wait for the viewport observer even when jsdom reports zero height.
  await act(async () => {
    await new Promise<void>((done) => requestAnimationFrame(() => done()));
  });
  expect(list).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain('Следующие проекты');
  const enter = intersect!;
  await act(async () => {
    enter();
    enter();
  });
  expect(list.mock.calls.map(([options]) => options?.cursor)).toEqual([undefined, 'after-B']);
  expect(titles()).toEqual(['A', 'B2', 'C']);
  expect(host.querySelector('.project-list-end')).toBeNull();
  expect(api.myProjectFeedback).toHaveBeenCalledOnce();
});

it('drops a pending append after switching to personal projects', async () => {
  let finish!: (result: Page) => void;
  const list = vi
    .spyOn(api, 'listProjects')
    .mockResolvedValueOnce(page([project('A')], 'next'))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(page([project('Личная схема')]));
  await show();
  await act(async () => intersect!());
  await click('Личные');
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'personal' }));
  expect(list.mock.calls.at(-1)?.[0]?.cursor).toBeUndefined();
  await act(async () => finish(page([project('Поздний ответ')], 'stale')));
  expect(titles()).toEqual(['Личная схема']);
  expect(host.querySelector('.project-list-end')).toBeNull();
});

it('keeps existing work and retries only the failed page on request', async () => {
  const list = vi
    .spyOn(api, 'listProjects')
    .mockResolvedValueOnce(page([project('A')], 'next'))
    .mockResolvedValueOnce({
      ok: false,
      status: 503,
      error: { code: 'unavailable', message: 'Unavailable' },
    })
    .mockResolvedValueOnce(page([project('B')]));
  await show();
  await act(async () => intersect!());
  expect(titles()).toEqual(['A']);
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Повторить');
  expect(intersect).toBeUndefined();
  await click('Повторить');
  expect(list.mock.calls.map(([options]) => options?.cursor)).toEqual([undefined, 'next', 'next']);
  expect(titles()).toEqual(['A', 'B']);
  expect(host.querySelector('[role=alert]')).toBeNull();
});

it('archives only the selected card without reloading either page', async () => {
  const list = vi
    .spyOn(api, 'listProjects')
    .mockResolvedValueOnce(page([project('A')], 'next'))
    .mockResolvedValueOnce(page([project('B'), project('C')]))
    .mockResolvedValue(page([project('A')]));
  const change = vi.spyOn(api, 'changeProjectStatus').mockResolvedValue({
    ok: true,
    status: 200,
    data: { project: project('B', { status: 'archived' }) },
  });
  await show();
  await act(async () => intersect!());
  await archive('B');
  expect(change).toHaveBeenCalledWith('B', 'archived');
  expect(titles()).toEqual(['A', 'C']);
  expect(list).toHaveBeenCalledTimes(2);
});

it('does not revert to active projects when an archive action finishes after switching filters', async () => {
  const archived = project('A', { status: 'archived' });
  const list = vi
    .spyOn(api, 'listProjects')
    .mockResolvedValueOnce(page([project('A')]))
    .mockResolvedValue(page([archived, project('B', { status: 'archived' })]));
  let finish!: (result: Awaited<ReturnType<typeof api.changeProjectStatus>>) => void;
  vi.spyOn(api, 'changeProjectStatus').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await show();
  await archive('A');
  await click('Архив');
  expect(titles()).toEqual(['A', 'B']);
  await act(async () => finish({ ok: true, status: 200, data: { project: archived } }));
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'archived' }));
  expect(titles()).toEqual(['A', 'B']);
});

it('submits one search, keeps it in the archive and returns to active work', async () => {
  const list = vi.spyOn(api, 'listProjects').mockResolvedValue(page([]));
  await show();
  const input = host.querySelector<HTMLInputElement>('form[role=search] input[type=search]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      '  Схема  ',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(list).toHaveBeenCalledOnce();
  await click('Найти');
  await click('Архив');
  await click('Активные');
  await click('Очистить поиск');
  expect(list.mock.calls.map(([q]) => [q?.status, q?.search])).toEqual([
    ['active', undefined],
    ['active', 'Схема'],
    ['archived', 'Схема'],
    ['active', 'Схема'],
    ['active', undefined],
  ]);
  expect(input.value).toBe('');
});

it('marks personal, learning and published work and opens publications inside the library', async () => {
  const list = vi
    .spyOn(api, 'listProjects')
    .mockResolvedValue(
      page([
        project('A'),
        project('B', { isLearningWork: true }),
        project('C', { isPublished: true }),
      ]),
    );
  const mine = vi.spyOn(publicProjectsApi, 'mine').mockResolvedValue({
    ok: true,
    status: 200,
    data: { items: [], hasMore: false },
  });
  await show();
  expect([...host.querySelectorAll('.project-card-kind')].map((b) => b.textContent)).toEqual([
    'Личный',
    'Учебная работа',
    'Опубликован',
  ]);
  expect(host.querySelector('.project-cover-view')).toBeNull();
  expect(host.querySelectorAll('button[aria-label^="Предпросмотр работы"]')).toHaveLength(3);
  expect(mine).not.toHaveBeenCalled();
  await click('Мои публикации');
  expect(mine).toHaveBeenCalledOnce();
  expect(list).toHaveBeenCalledOnce();
  expect(host.querySelector('[aria-label="Мои публикации"]')?.textContent).toContain(
    'Публикаций пока нет',
  );
  expect(document.querySelector('dialog')).toBeNull();
  expect(titles()).toEqual([]);
});

it('supports a direct link to publications independent of private list filters', () => {
  const view = { kind: 'my-projects', publications: true } as const;
  const hash = creatorViewToHash(view);
  expect(hash).toBe('#/projects?kind=publications');
  expect(creatorViewFromHash(hash + '&status=trashed&filter=electronics')).toEqual(view);
});

it('recovers list layout and loads the page needed to return from the editor', async () => {
  const list = vi
    .spyOn(api, 'listProjects')
    .mockResolvedValueOnce(page([project('A')], 'next'))
    .mockResolvedValueOnce(page([project('B')]));
  sessionStorage.setItem('asa-project-scroll:layout:personal', 'list');
  sessionStorage.setItem(
    'asa-project-scroll:personal:' + location.pathname + location.search + location.hash,
    '1100',
  );
  await show();
  await act(async () => {
    await new Promise<void>((done) => requestAnimationFrame(() => done()));
  });
  await act(async () => {
    await new Promise<void>((done) => requestAnimationFrame(() => done()));
  });
  expect(host.querySelector('.project-card-grid.list')).not.toBeNull();
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 1100);
  expect(list.mock.calls.map(([q]) => q?.cursor)).toEqual([undefined, 'next']);
  expect(titles()).toEqual(['A', 'B']);
});

it('refreshes only the loaded part of the list after a duplicate', async () => {
  const list = vi
    .spyOn(api, 'listProjects')
    .mockResolvedValue(page([project('Исходник')], 'later'));
  vi.spyOn(api, 'duplicateProject').mockResolvedValue({
    ok: true,
    status: 200,
    data: { project: project('Копия'), created: true },
  });
  await show();
  list.mockResolvedValue(page([project('Копия'), project('Исходник')], 'later'));
  const menu = host.querySelector<HTMLElement>('.project-card-tools summary')!;
  await act(async () => menu.click());
  await click('Дублировать', menu.closest('details')!);
  expect(titles()).toEqual(['Копия', 'Исходник']);
  expect(list.mock.calls.map(([q]) => q?.cursor)).toEqual([undefined, undefined]);
  expect(intersect).toBeDefined();
});
