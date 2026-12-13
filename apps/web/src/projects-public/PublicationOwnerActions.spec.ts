// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PublicationOwnerActions } from './PublicationOwnerActions';
import { publicProjectsApi, type PublicProject } from './api';
import { api, type Project } from '../api';
vi.mock('../components/ProjectProperties', () => ({
  ProjectProperties: ({
    project,
    published,
  }: {
    project: Project;
    published?: { title: string };
  }) =>
    createElement('div', { 'data-private-project': project.id }, published?.title ?? project.title),
}));
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});
const editor = { projectId: 'original', moduleKey: 'electronics' };
async function render(publication?: PublicProject) {
  await act(async () =>
    root.render(
      createElement(PublicationOwnerActions, {
        publicationId: 'published',
        ...(publication ? { publication } : {}),
        onUpdated: vi.fn(),
      }),
    ),
  );
}
it('shows neither edit control nor private project for another author', async () => {
  vi.spyOn(publicProjectsApi, 'editor').mockResolvedValue({
    ok: true,
    status: 200,
    data: { editor: null },
  });
  const open = vi.spyOn(api, 'openProject');
  await render();
  expect(host.querySelector('a')).toBeNull();
  expect(open).not.toHaveBeenCalled();
});
it('links the owner to the original and reads current private metadata before managing publication', async () => {
  vi.spyOn(publicProjectsApi, 'editor').mockResolvedValue({
    ok: true,
    status: 200,
    data: { editor },
  });
  const open = vi.spyOn(api, 'openProject').mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      project: { id: 'original', moduleKey: 'electronics', title: 'Последний черновик' } as Project,
      document: {},
    },
  } as never);
  await render();
  expect(host.querySelector('a')?.getAttribute('href')).toContain('original');
  expect(host.querySelector('a')?.textContent).toBe('Редактировать проект');
  expect(host.querySelector('button')?.textContent).toBe('Редактировать публикацию');
  await act(async () => host.querySelector('button')!.click());
  expect(open).toHaveBeenCalledWith('original');
  expect(host.textContent).toContain('Последний черновик');
});
it('keeps the original editor separate from the published article and rejects another source', async () => {
  vi.spyOn(publicProjectsApi, 'editor').mockResolvedValue({
    ok: true,
    status: 200,
    data: { editor },
  });
  const source = (id: string) =>
    ({
      ok: true,
      status: 200,
      data: { project: { id, moduleKey: 'electronics', title: 'Черновик' }, document: {} },
    }) as never;
  const open = vi
    .spyOn(api, 'openProject')
    .mockResolvedValueOnce(source('unrelated'))
    .mockResolvedValueOnce(source(editor.projectId));
  await render({ publicationId: 'published', title: 'Сборка светофора' } as PublicProject);
  expect(host.querySelector('a')?.pathname).toBe('/projects/original/electronics/edit');
  expect(open).not.toHaveBeenCalled();
  await act(async () => host.querySelector('button')!.click());
  expect(host.querySelector('[data-private-project]')).toBeNull();
  expect(host.querySelector('[role=alert]')).not.toBeNull();
  await act(async () => host.querySelector('button')!.click());
  expect(host.querySelector('[data-private-project=original]')?.textContent).toBe(
    'Сборка светофора',
  );
  expect(host.textContent).not.toContain('Черновик');
});
it('opens the original directly in the 3D editor and keeps a return path', async () => {
  vi.spyOn(publicProjectsApi, 'editor').mockResolvedValue({
    ok: true,
    status: 200,
    data: { editor: { projectId: 'original', moduleKey: 'three-d' } },
  });
  const open = vi.spyOn(api, 'openProject');
  await render();
  expect(host.querySelector('a')?.hash).toMatch(/^#\/3d\/original\?returnTo=/);
  expect(open).not.toHaveBeenCalled();
});
it('offers a retry on a failed ownership lookup without granting access', async () => {
  const lookup = vi
    .spyOn(publicProjectsApi, 'editor')
    .mockResolvedValueOnce({
      ok: false,
      status: 503,
      error: { code: 'unavailable', message: 'Offline' },
    })
    .mockResolvedValueOnce({ ok: true, status: 200, data: { editor } });
  await render();
  expect(host.querySelector('a')).toBeNull();
  expect(host.textContent).toContain('Повторить проверку доступа');
  await act(async () => host.querySelector('button')!.click());
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('Редактировать');
});
