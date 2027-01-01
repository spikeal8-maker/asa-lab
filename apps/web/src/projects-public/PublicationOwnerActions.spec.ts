// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MyPublicationList, MyPublications } from './MyPublications';
import { PublicationCardEditor } from './PublicationCardEditor';
import { PublicationOwnerActions } from './PublicationOwnerActions';
import { publicProjectsApi, type PublicProject, type MyPublication } from './api';
import { api, type Project } from '../api';
import * as apiCall from '../api-call';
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
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const editor = {
  projectId: 'original',
  moduleKey: 'electronics',
  sourceStatus: 'active',
  canEdit: true,
  moderationVersion: 3,
};
const publication: PublicProject = {
  publicationId: 'published',
  revisionId: 'accepted',
  title: 'Светофор',
  description: 'Соберите схему',
  license: 'reserved',
  tags: ['схема'],
  revisionNo: 3,
  versionNo: 2,
  summary: null,
  moduleKey: 'electronics',
  authorLabel: 'Автор проекта',
  featured: false,
  pinned: false,
  publishedAt: '2026-12-01T10:00:00Z',
  preview: null,
  capabilities: { viewer: 'static', canCopy: false, downloadFormats: [] },
};
const mine: MyPublication = {
  ...editor,
  ...publication,
  sourceStatus: 'trashed',
  state: 'public',
  hidden: false,
  removed: false,
  reason: null,
  publicPath: '#/public-projects/published',
};
const findButton = (text: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll('button')].find((button) => button.textContent?.trim() === text)!;
async function click(button: HTMLElement) {
  await act(async () => button.click());
}
async function setValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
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
  expect(host.querySelector('a')?.textContent).toBe('Редактировать личный проект');
  expect(host.querySelector('button')?.textContent).toBe('Обновить из личного проекта');
  await click(findButton('Обновить из личного проекта'));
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
  await render({ ...publication, title: 'Сборка светофора' });
  expect(host.querySelector('a')?.pathname).toBe('/projects/original/electronics/edit');
  expect(open).not.toHaveBeenCalled();
  await click(findButton('Обновить из личного проекта'));
  expect(host.querySelector('[data-private-project]')).toBeNull();
  expect(host.querySelector('[role=alert]')).not.toBeNull();
  await click(findButton('Обновить из личного проекта'));
  expect(host.querySelector('[data-private-project=original]')?.textContent).toBe(
    'Сборка светофора',
  );
  expect(host.textContent).not.toContain('Черновик');
});
it('opens the original directly in the 3D editor and keeps a return path', async () => {
  vi.spyOn(publicProjectsApi, 'editor').mockResolvedValue({
    ok: true,
    status: 200,
    data: { editor: { ...editor, moduleKey: 'three-d' } },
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
  await click(findButton('Повторить проверку доступа'));
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('Редактировать');
});

it.each(['archived', 'trashed', 'active'])(
  'edits only the published fields when the source is %s',
  async (sourceStatus) => {
    vi.spyOn(publicProjectsApi, 'editor').mockResolvedValue({
      ok: true,
      status: 200,
      data: { editor: { ...editor, sourceStatus } },
    });
    const read = vi.spyOn(api, 'openProject');
    const write = vi
      .spyOn(publicProjectsApi, 'updateCard')
      .mockResolvedValue({ ok: true, status: 200, data: { revisionId: 'new-revision' } });
    await render(publication);
    expect(Boolean(host.querySelector('a'))).toBe(sourceStatus === 'active');
    await click(findButton('Изменить карточку'));
    const dialog = document.querySelector('dialog')!;
    expect(dialog.querySelector('textarea')?.value).toBe(publication.description);
    const title = dialog.querySelector('input')!;
    expect(title.value).toBe(publication.title);
    await setValue(title, ' Новый светофор ');
    await click(findButton('Сохранить карточку'));
    expect(read).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledExactlyOnceWith(
      {
        title: 'Новый светофор',
        description: publication.description,
        tags: publication.tags,
        license: 'reserved',
        publicationId: 'published',
        revisionId: 'accepted',
        moderationVersion: 3,
      },
      'owner',
    );
  },
);
it.each([
  ['owner', '/api/public-projects/published/card'],
  ['admin', '/api/admin/v1/publications/published/card'],
] as const)(
  'uses the %s endpoint and sends only publishable card fields and concurrency checks',
  async (actor, path) => {
    const request = vi.spyOn(apiCall, 'call').mockResolvedValue({
      ok: true,
      status: 200,
      data: { revisionId: 'new-revision' },
    });
    const moderated = { ...mine, reason: 'visible to owner only' };
    await publicProjectsApi.updateCard(moderated, actor);
    expect(request).toHaveBeenCalledExactlyOnceWith(path, {
      method: 'PUT',
      body: JSON.stringify({
        title: mine.title,
        description: mine.description,
        tags: mine.tags,
        license: mine.license,
        expectedRevisionId: mine.revisionId,
        expectedModerationVersion: mine.moderationVersion,
      }),
    });
  },
);
it('does not open a direct card editor for a Seat', async () => {
  vi.spyOn(publicProjectsApi, 'editor').mockResolvedValue({
    ok: true,
    status: 200,
    data: { editor: { ...editor, canEdit: false } },
  });
  await render(publication);
  expect(host.textContent).not.toContain('Изменить карточку');
  expect(host.textContent).not.toContain('Обновить из личного проекта');
  expect(host.textContent).toContain('Снять с публикации');
});
it('lets an admin edit the card directly, protects the license and keeps form text on conflict', async () => {
  const write = vi.spyOn(publicProjectsApi, 'updateCard').mockResolvedValue({
    ok: false,
    status: 409,
    error: { code: 'publication_changed', message: 'Changed' },
  });
  const onSaved = vi.fn(),
    onReload = vi.fn();
  await act(async () =>
    root.render(
      createElement(PublicationCardEditor, {
        item: mine,
        admin: true,
        onClose: vi.fn(),
        onSaved,
        onReload,
      }),
    ),
  );
  const dialog = document.querySelector('dialog')!;
  expect(dialog.querySelector('select')?.disabled).toBe(true);
  await setValue(dialog.querySelector('input')!, 'Заголовок');
  expect(findButton('Сохранить карточку').disabled).toBe(false);
  expect(dialog.textContent).not.toContain('Причина изменения');
  await click(findButton('Сохранить карточку'));
  expect(write).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: 'Заголовок', license: 'reserved' }),
    'admin',
  );
  expect(dialog.querySelector('input')!.value).toBe('Заголовок');
  expect(dialog.querySelector('[role=alert]')?.textContent).toContain('Публикация изменилась');
  expect(findButton('Сохранить карточку').disabled).toBe(true);
  expect(onSaved).not.toHaveBeenCalled();
  await click(findButton('Обновить без сохранения'));
  expect(onReload).toHaveBeenCalledOnce();
});
it('lists moderated entries and confirms withdrawal independently of private project status', async () => {
  const read = vi.spyOn(api, 'openProject');
  const removed: MyPublication = {
    ...mine,
    publicationId: 'other',
    state: 'revoked',
    removed: true,
    hidden: true,
    canEdit: false,
    publicPath: null,
    reason: 'Содержимое нарушает правила',
  };
  const list = vi
    .spyOn(publicProjectsApi, 'mine')
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { items: [mine, removed], hasMore: false },
    })
    .mockResolvedValue({ ok: true, status: 200, data: { items: [removed], hasMore: false } });
  const revoke = vi.spyOn(publicProjectsApi, 'revoke').mockResolvedValue({
    ok: true,
    status: 200,
    data: { publication: null, canPublish: false, reasonCode: null },
  });
  const onUpdated = vi.fn();
  await act(async () => root.render(createElement(MyPublications, { onUpdated })));
  await click(findButton('Мои публикации'));
  expect(list).toHaveBeenCalledWith(0, expect.any(AbortSignal));
  const rows = document.querySelectorAll('.publication-list li');
  expect(rows[0]?.textContent).toContain('в корзине');
  expect(rows[0]?.querySelector('.project-card-surface img')?.getAttribute('src')).toBe(
    '/api/public-projects/published/image?revision=accepted',
  );
  expect(rows[1]?.querySelector('.publication-preview')).toBeNull();
  expect(rows[1]?.textContent).toContain('Публикация удалена администратором');
  expect(rows[1]?.textContent).toContain(removed.reason);
  expect(rows[1]?.querySelector('button,a')).toBeNull();
  await click(findButton('Снять с публикации'));
  expect(revoke).not.toHaveBeenCalled();
  await click(findButton('Подтвердить снятие'));
  expect(revoke).toHaveBeenCalledExactlyOnceWith('original', 'accepted');
  expect(read).not.toHaveBeenCalled();
  expect(list).toHaveBeenCalledTimes(2);
  expect(onUpdated).toHaveBeenCalledOnce();
  expect(document.querySelectorAll('.publication-list li')).toHaveLength(1);
});

it('keeps inline publications on a failed append, retries the same page and merges by publication id', async () => {
  const first = Array.from({ length: 25 }, (_, index) => ({
    ...mine,
    title: 'Работа ' + index,
    publicationId: 'pub-' + index,
    sourceStatus: 'active',
  }));
  const list = vi
    .spyOn(publicProjectsApi, 'mine')
    .mockResolvedValueOnce({ ok: true, status: 200, data: { items: first, hasMore: true } })
    .mockResolvedValueOnce({
      ok: false,
      status: 503,
      error: { code: 'unavailable', message: 'Unavailable' },
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { items: [first[24]!, { ...mine, canEdit: false }], hasMore: false },
    });
  // With no IntersectionObserver jsdom takes the short-viewport fallback.
  await act(async () => root.render(createElement(MyPublicationList)));
  expect(document.querySelector('dialog')).toBeNull();
  expect(host.querySelectorAll('.publication-list li')).toHaveLength(25);
  expect(host.querySelector('[role=alert]')).not.toBeNull();
  expect(list.mock.calls.map(([offset]) => offset)).toEqual([0, 25]);
  await click(findButton('Повторить'));
  expect(list.mock.calls.map(([offset]) => offset)).toEqual([0, 25, 25]);
  expect(host.querySelector('[role=alert]')).toBeNull();
  expect(host.querySelectorAll('.publication-list li')).toHaveLength(26);
  const last = host.querySelector('.publication-list li:last-child')!;
  expect(last.textContent).toContain(mine.title);
  expect(last.textContent).toContain('в корзине');
  expect(findButton('Изменить карточку', last)).toBeUndefined();
  expect(findButton('Снять с публикации', last)).toBeDefined();
  expect(host.textContent).not.toContain('Страница');
});

it('clears private rows when access is lost while scrolling and retries from the start', async () => {
  const list = vi
    .spyOn(publicProjectsApi, 'mine')
    .mockResolvedValueOnce({ ok: true, status: 200, data: { items: [mine], hasMore: true } })
    .mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: { code: 'forbidden', message: 'Forbidden' },
    })
    .mockResolvedValueOnce({ ok: true, status: 200, data: { items: [], hasMore: false } });
  await act(async () => root.render(createElement(MyPublicationList)));
  expect(host.textContent).not.toContain(mine.title);
  expect(host.querySelector('.publication-list li')).toBeNull();
  expect(host.querySelector('[role=alert]')).not.toBeNull();
  await click(findButton('Повторить'));
  expect(list.mock.calls.map(([offset]) => offset)).toEqual([0, 1, 0]);
  expect(host.textContent).toContain('Публикаций пока нет');
});

it('restores a trashed source from its publication without changing the public version', async () => {
  vi.spyOn(publicProjectsApi, 'mine').mockResolvedValue({
    ok: true,
    status: 200,
    data: { items: [mine], hasMore: false },
  });
  const restore = vi
    .spyOn(api, 'changeProjectStatus')
    .mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: { code: 'forbidden', message: 'Forbidden' },
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { project: { id: mine.projectId, status: 'active' } as Project },
    });
  const revoke = vi.spyOn(publicProjectsApi, 'revoke');
  await act(async () => root.render(createElement(MyPublicationList)));
  await click(findButton('Восстановить проект'));
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Не удалось восстановить');
  await click(findButton('Восстановить проект'));
  expect(restore).toHaveBeenLastCalledWith(mine.projectId, 'active');
  expect(host.textContent).not.toContain('в корзине');
  expect(host.textContent).toContain('Личный проект восстановлен');
  expect(host.textContent).toContain('В каталоге');
  expect(revoke).not.toHaveBeenCalled();
});

it('shows only the current public revision in the library, including sources in trash', async () => {
  const hidden = { ...mine, hidden: true, moduleKey: 'three-d', publicationId: 'hidden' };
  const archived = {
    ...mine,
    publicPath: null,
    moduleKey: 'cad',
    publicationId: 'archived',
    sourceStatus: 'archived',
  };
  const revoked: MyPublication = { ...mine, state: 'revoked', publicationId: 'revoked' };
  vi.spyOn(publicProjectsApi, 'mine').mockResolvedValue({
    ok: true,
    status: 200,
    data: { items: [mine, hidden, archived, revoked], hasMore: false },
  });
  await act(async () => root.render(createElement(MyPublicationList)));
  const cards = host.querySelectorAll('.publication-list.project-card-grid .project-card');
  expect(cards).toHaveLength(4);
  const image = cards[0]!.querySelector<HTMLImageElement>('.publication-preview img')!;
  expect(image.getAttribute('loading')).toBe('lazy');
  expect(image.getAttribute('src')).toBe('/api/public-projects/published/image?revision=accepted');
  expect(image.closest('a')?.getAttribute('href')).toBe('/#/public-projects/published');
  for (const card of [...cards].slice(1)) {
    expect(card.querySelector('a, .publication-preview, .three-d-hover-preview')).toBeNull();
  }
  await act(async () => {
    image.dispatchEvent(new Event('error'));
  });
  expect(cards[0]!.textContent).toContain('Изображение не загрузилось');
  expect(cards[0]!.querySelector('.project-card-surface img')).toBeNull();
  expect(cards[0]!.querySelector('a.project-card-primary')).not.toBeNull();
});

it('reuses the 3D publication preview and keeps approval-only editing restrictions', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.spyOn(publicProjectsApi, 'mine').mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      items: [{ ...mine, moduleKey: 'three-d', sourceStatus: 'active', canEdit: false }],
      hasMore: false,
    },
  });
  await act(async () => root.render(createElement(MyPublicationList)));
  expect(host.querySelector('.three-d-hover-preview img')?.getAttribute('src')).toBe(
    '/api/public-projects/published/image?revision=accepted',
  );
  expect(findButton('Изменить карточку')).toBeUndefined();
  await click(findButton('Согласование'));
  expect(document.querySelector('dialog')?.textContent).toContain(
    'изменения проходят согласование',
  );
});

it('waits for a fresh public path before showing a restored publication', async () => {
  const list = vi
    .spyOn(publicProjectsApi, 'mine')
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { items: [{ ...mine, publicPath: null, canEdit: false }], hasMore: false },
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { items: [{ ...mine, sourceStatus: 'active' }], hasMore: false },
    });
  vi.spyOn(api, 'changeProjectStatus').mockResolvedValueOnce({
    ok: true,
    status: 200,
    data: { project: { id: mine.projectId, status: 'active' } as Project },
  });
  await act(async () => root.render(createElement(MyPublicationList)));
  expect(host.querySelector('.publication-preview')).toBeNull();
  await click(findButton('Восстановить проект'));
  expect(list).toHaveBeenCalledTimes(2);
  expect(host.querySelector('.publication-preview img')?.getAttribute('src')).toBe(
    '/api/public-projects/published/image?revision=accepted',
  );
  expect(findButton('Изменить карточку')).toBeDefined();
});
