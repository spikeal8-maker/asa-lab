// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Project } from '../../api';
import * as projectTransport from '../../api-call';
import { AdminPublicationsPage } from '../AdminPublicationsPage';
import { call, type AdminScope } from '../admin-api';
import {
  adminHref,
  adminSectionFromLocation,
  scopeSupportsAdminSection,
} from '../admin-navigation';

vi.mock('../admin-api', () => ({ call: vi.fn() }));
vi.mock('../PublicationAcquisitionSettings', () => ({
  PublicationAcquisitionSettings: () => null,
}));

const publication = {
  publicationId: 'publication-1',
  revisionId: 'revision-1',
  title: 'Реальный проект',
  authorLabel: 'Публичный автор',
  moduleKey: 'electronics',
  publishedAt: '2026-10-21T12:00:00Z',
  state: 'public',
  hidden: false,
  moderationVersion: 0,
  reason: null,
  moderatedAt: null,
  featured: false,
  pinned: false,
  pinVersion: 0,
  editorialEligible: true,
  editorialVersion: 0,
  lifecycleVersion: 0,
};
let root: Root;
let host: HTMLDivElement;
const denied = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(call).mockReset();
  denied.mockReset();
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = false;
    },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount(
  hidden = false,
  nextOffset: number | null = null,
  editorialEligible = !hidden,
) {
  vi.mocked(call).mockResolvedValueOnce({
    ok: true,
    status: 200,
    data: {
      items: [
        {
          ...publication,
          hidden,
          editorialEligible,
          moderationVersion: hidden ? 1 : 0,
          reason: hidden ? 'Нарушение' : null,
        },
      ],
      nextOffset,
    },
  });
  await act(async () =>
    root.render(createElement(AdminPublicationsPage, { onAccessDenied: denied })),
  );
}
function button(label: string): HTMLButtonElement {
  return [...host.querySelectorAll('button')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent) === label,
  )!;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
describe('publications moderation', () => {
  it('keeps retained legacy metadata visible without unsupported image or moderation actions', async () => {
    vi.mocked(call).mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        items: [
          {
            ...publication,
            schemaVersion: 1,
            moderationSupported: false,
            editorialEligible: false,
          },
        ],
        nextOffset: null,
      },
    });
    await act(async () =>
      root.render(createElement(AdminPublicationsPage, { onAccessDenied: denied })),
    );
    expect(host.textContent).toContain('Реальный проект');
    expect(host.textContent).toContain('Старый формат');
    expect(button('Удалить публикацию')).toBeDefined();
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('a')).toBeNull();
    expect(button('Скрыть')).toBeUndefined();
    expect(button('Выбор редакции')).toBeUndefined();
    expect(button('Закрепить')).toBeUndefined();
    expect(host.querySelector('[data-testid="admin-publication-pinned"]')).toBeNull();
  });

  it('keeps the loaded publication visible after a failed refresh and allows retry', async () => {
    await mount();
    vi.mocked(call).mockResolvedValueOnce({
      ok: false,
      status: 503,
      error: { code: 'temporarily_unavailable', message: 'Service unavailable' },
    });
    await click('Обновить');
    expect(host.textContent).toContain('Реальный проект');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.textContent).not.toContain('Публикаций пока нет');
    vi.mocked(call).mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { items: [publication], nextOffset: null },
    });
    await click('Обновить');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain('Реальный проект');
  });

  it('exposes the route only for a platform administrator', () => {
    expect(adminHref('publications')).toBe('/#/admin/publications');
    expect(adminSectionFromLocation({ hash: '#/admin/publications' })).toBe('publications');
    for (const kind of ['platform', 'organization'] as const) {
      for (const role of ['platform_admin', 'moderator', 'school_admin', 'owner'] as const) {
        const scope: AdminScope = {
          kind,
          role,
          id: null,
          title: 'Scope',
          permissions: ['administration.moderation.read'],
        };
        expect(scopeSupportsAdminSection(scope, 'publications')).toBe(
          kind === 'platform' && role === 'platform_admin',
        );
      }
    }
  });
  it('loads real metadata and an authorized same-origin frozen image with fallback', async () => {
    await mount();
    expect(call).toHaveBeenCalledExactlyOnceWith('/api/admin/v1/publications?offset=0&limit=25');
    expect(host.textContent).toContain('Публичный автор');
    const image = host.querySelector('img')!;
    expect(image.getAttribute('src')).toBe('/api/admin/v1/publications/publication-1/image');
    await act(async () => image.dispatchEvent(new Event('error')));
    expect(host.querySelector('[aria-label="Превью недоступно"]')).not.toBeNull();
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/#/public-projects/publication-1');
  });
  it.each([false, true])(
    'executes one visibility action in the row without a dialog or free text (hidden=%s)',
    async (hidden) => {
      await mount(hidden);
      expect(host.querySelector('dialog, textarea')).toBeNull();
      expect(host.textContent).not.toContain('Причина');
      vi.mocked(call).mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: {
          publicationId: publication.publicationId,
          hidden: !hidden,
          reason: hidden ? null : 'Проверенная причина',
          moderatedAt: '2026-10-22T00:00:00Z',
          moderationVersion: hidden ? 2 : 1,
        },
      });
      // Eligibility is server-derived and must be reloaded after a restore;
      // it cannot be inferred from moderation.hidden or the old cached row.
      if (hidden) {
        vi.mocked(call).mockResolvedValueOnce({
          ok: true,
          status: 200,
          data: {
            items: [
              {
                ...publication,
                hidden: false,
                editorialEligible: true,
                moderationVersion: 2,
              },
            ],
            nextOffset: null,
          },
        });
      }
      await click(hidden ? 'Восстановить' : 'Скрыть');
      expect(call).toHaveBeenNthCalledWith(
        2,
        `/api/admin/v1/publications/publication-1/${hidden ? 'restore' : 'hide'}`,
        {
          method: 'POST',
          body: JSON.stringify({
            expectedVersion: hidden ? 1 : 0,
            expectedRevisionId: publication.revisionId,
          }),
        },
      );
      expect(host.querySelector('dialog')).toBeNull();
      expect(host.querySelector('a') !== null).toBe(hidden);
      if (hidden) {
        expect(call).toHaveBeenNthCalledWith(3, '/api/admin/v1/publications?offset=0&limit=25');
        await click('Ещё действия');
        expect(button('Выбор редакции')).toBeDefined();
      } else {
        expect(button('Выбор редакции')).toBeUndefined();
      }
    },
  );
  it('publishes a real editorial toggle only after a matching server receipt', async () => {
    await mount();
    await click('Ещё действия');
    vi.mocked(call).mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        publicationId: publication.publicationId,
        revisionId: publication.revisionId,
        featured: true,
        editorialVersion: 1,
        lifecycleVersion: 0,
      },
    });
    await click('Выбор редакции');
    expect(call).toHaveBeenLastCalledWith('/api/admin/v1/publications/publication-1/featured', {
      method: 'POST',
      body: JSON.stringify({
        featured: true,
        expectedVersion: 0,
        expectedRevisionId: publication.revisionId,
        expectedModerationVersion: 0,
        expectedLifecycleVersion: 0,
      }),
    });
    expect(host.querySelector('[data-testid="admin-publication-featured"]')?.textContent).toContain(
      'Выбор редакции',
    );
    vi.mocked(call).mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        publicationId: publication.publicationId,
        revisionId: publication.revisionId,
        featured: false,
        editorialVersion: 2,
        lifecycleVersion: 0,
      },
    });
    await click('Снять отметку');
    expect(button('Выбор редакции')).not.toBeNull();
    expect(host.querySelector('[data-testid="admin-publication-featured"]')).toBeNull();
  });

  it('hides unavailable editorial controls even when an archived publication remains public', async () => {
    await mount(false, null, false);
    expect(button('Выбор редакции')).toBeUndefined();
    expect(button('Снять отметку')).toBeUndefined();
    expect(host.querySelector('a')).toBeNull();
    expect(button('Скрыть')).toBeDefined();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed editorial request uncommitted and never shows it for hidden content', async () => {
    await mount();
    await click('Ещё действия');
    vi.mocked(call).mockResolvedValueOnce({
      ok: false,
      status: 409,
      error: { code: 'conflict', message: 'Changed' },
    });
    await click('Выбор редакции');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('изменилась');
    expect(host.querySelector('[data-testid="admin-publication-featured"]')).toBeNull();
  });

  it('blocks duplicate submissions and never invents success after a server error', async () => {
    await mount();
    let finish!: (value: Awaited<ReturnType<typeof call>>) => void;
    vi.mocked(call).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () => {
      button('Скрыть').click();
      button('Скрыть').click();
    });
    expect(call).toHaveBeenCalledTimes(2);
    expect(button('Скрыть').disabled).toBe(true);
    await act(async () =>
      finish({ ok: false, status: 500, error: { code: 'server_error', message: 'Failed' } }),
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      'Изменение не подтверждено',
    );
    expect(host.querySelector('dialog')).toBeNull();
    expect(host.querySelector('a')).not.toBeNull();
  });
  it.each([401, 403])('stops interactions after HTTP %s', async (status) => {
    await mount();
    vi.mocked(call).mockResolvedValueOnce({
      ok: false,
      status,
      error: { code: 'forbidden', message: 'Denied' },
    });
    await click('Скрыть');
    expect(denied).toHaveBeenCalledTimes(1);
    expect(button('Обновить').disabled).toBe(true);
    expect(host.querySelector('img')).toBeNull();
  });
  it('cancels without a write and restores focus', async () => {
    await mount();
    await click('Удалить публикацию');
    expect(document.activeElement).toBe(button('Отмена'));
    await click('Отмена');
    expect(call).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button('Удалить публикацию'));
  });
  it('keeps hidden publications private while allowing the authorized preview', async () => {
    await mount(true);
    expect(host.querySelector('a')).toBeNull();
    expect(host.textContent).not.toContain('Нарушение');
    expect(host.querySelector('img')?.getAttribute('src')).toBe(
      '/api/admin/v1/publications/publication-1/image',
    );
    expect(button('Восстановить').disabled).toBe(false);
    expect(call).toHaveBeenCalledTimes(1);
    expect(host.querySelector('textarea')).toBeNull();
  });
  it('shows loading and a retryable list error without displaying sample data', async () => {
    let finish!: () => void;
    vi.mocked(call).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { ok: false, status: 500, error: { code: 'server_error', message: 'Failed' } };
    });
    await act(async () =>
      root.render(createElement(AdminPublicationsPage, { onAccessDenied: denied })),
    );
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Загружаем');
    expect(button('Обновить').disabled).toBe(true);
    await act(async () => finish());
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.querySelector('li')).toBeNull();
    expect(button('Обновить').disabled).toBe(false);
  });
  it('loads another page and refreshes from offset zero', async () => {
    await mount(false, 25);
    vi.mocked(call).mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { items: [], nextOffset: null },
    });
    await click('Показать ещё');
    expect(call).toHaveBeenLastCalledWith('/api/admin/v1/publications?offset=25&limit=25');
    vi.mocked(call).mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { items: [], nextOffset: null },
    });
    await click('Обновить');
    expect(host.textContent).toContain('Публикаций пока нет');
    expect(call).toHaveBeenLastCalledWith('/api/admin/v1/publications?offset=0&limit=25');
  });

  it('pins and unpins only after matching server CAS receipts without changing editorial choice', async () => {
    await mount();
    await click('Ещё действия');
    expect(button('Закрепить')).toBeDefined();
    vi.mocked(call).mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        publicationId: publication.publicationId,
        revisionId: publication.revisionId,
        pinned: true,
        pinVersion: 1,
        lifecycleVersion: 0,
      },
    });
    await click('Закрепить');
    expect(call).toHaveBeenLastCalledWith('/api/admin/v1/publications/publication-1/pin', {
      method: 'POST',
      body: JSON.stringify({
        pinned: true,
        expectedVersion: 0,
        expectedRevisionId: publication.revisionId,
        expectedModerationVersion: 0,
        expectedLifecycleVersion: 0,
      }),
    });
    expect(host.querySelector('[data-testid="admin-publication-pinned"]')?.textContent).toContain(
      'Закреплено',
    );
    expect(host.querySelector('[data-testid="admin-publication-featured"]')).toBeNull();
    vi.mocked(call).mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        publicationId: publication.publicationId,
        revisionId: publication.revisionId,
        pinned: false,
        pinVersion: 2,
        lifecycleVersion: 0,
      },
    });
    await click('Открепить');
    expect(call).toHaveBeenLastCalledWith('/api/admin/v1/publications/publication-1/pin', {
      method: 'POST',
      body: JSON.stringify({
        pinned: false,
        expectedVersion: 1,
        expectedRevisionId: publication.revisionId,
        expectedModerationVersion: 0,
        expectedLifecycleVersion: 0,
      }),
    });
    expect(host.querySelector('[data-testid="admin-publication-pinned"]')).toBeNull();
    expect(button('Закрепить')).toBeDefined();
  });

  it('retains unpinned UI after conflict and withholds the pin control for ineligible publication', async () => {
    await mount();
    await click('Ещё действия');
    vi.mocked(call).mockResolvedValueOnce({
      ok: false,
      status: 409,
      error: { code: 'conflict', message: 'Changed' },
    });
    await click('Закрепить');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Закрепление изменилось');
    expect(host.querySelector('[data-testid="admin-publication-pinned"]')).toBeNull();
    expect(button('Открепить')).toBeUndefined();
  });
});

describe('authoritative reaction list refresh', () => {
  function reactionPage(count = 1) {
    return {
      ok: true as const,
      status: 200,
      data: {
        items: [{ ...publication, likeCount: count, reactionsEnabled: true, reactionsVersion: 0 }],
        nextOffset: null,
      },
    };
  }
  async function mountReactions() {
    vi.mocked(call).mockResolvedValueOnce(reactionPage());
    await act(async () =>
      root.render(createElement(AdminPublicationsPage, { onAccessDenied: denied })),
    );
  }
  const reaction = () => host.querySelector('[data-testid="admin-publication-reactions"]');
  it('keeps additional actions out of the default row and preserves the last verified count on a failed refresh', async () => {
    await mountReactions();
    expect(host.querySelector('.pub-extra')?.hasAttribute('hidden')).toBe(true);
    await click('Ещё действия');
    expect(button('Ещё действия').getAttribute('aria-expanded')).toBe('true');
    expect(reaction()?.textContent).toContain('1 нравится');
    expect(reaction()?.querySelector('input')).toBeNull();
    let finish!: (value: ReturnType<typeof reactionPage>) => void;
    vi.mocked(call).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await click('Обновить');
    expect(reaction()?.textContent).toContain('1 нравится');
    await act(async () => finish(reactionPage(2)));
    expect(reaction()?.textContent).toContain('2 нравится');
    vi.mocked(call).mockResolvedValueOnce({
      ok: false,
      status: 503,
      error: { code: 'unavailable', message: 'private' },
    });
    await click('Обновить');
    expect(reaction()?.textContent).toContain('2 нравится');
    expect(button('Ещё действия').getAttribute('aria-expanded')).toBe('true');
  });
  it('recovers a failed reaction change only after a successful list refresh', async () => {
    await mountReactions();
    await click('Ещё действия');
    vi.mocked(call).mockResolvedValueOnce({
      ok: false,
      status: 503,
      error: { code: 'unavailable', message: 'private' },
    });
    await click('Отключить реакции');
    expect(reaction()?.querySelector('button')).toBeNull();
    expect(reaction()?.querySelector('[role=alert]')).not.toBeNull();
    vi.mocked(call).mockResolvedValueOnce(reactionPage());
    await click('Обновить');
    expect(reaction()?.textContent).toContain('1 нравится · Реакции включены');
    expect(button('Отключить реакции').disabled).toBe(false);
  });
});

describe('managing project publications from the platform desk', () => {
  const base = '/api/admin/v1/publications';
  const page = base + '?offset=0&limit=25';
  const current = {
    ...publication,
    canEdit: true,
    description: 'Сигналы светофора',
    tags: ['свет'],
    license: 'reserved',
    revisionNo: 3,
    moderationVersion: 5,
  };
  const removed = {
    ...current,
    hidden: true,
    removed: true,
    state: 'revoked',
    canEdit: false,
    moderationVersion: 6,
    reason: 'Личные данные',
    editorialEligible: false,
  };
  const project: Project = {
    id: 'my-project',
    scope: 'personal',
    classroomId: null,
    moduleKey: 'electronics',
    status: 'active',
    title: 'Моя схема',
    snapshotRevision: 1,
    preview: null,
    copiedFrom: null,
    createdAt: publication.publishedAt,
    updatedAt: publication.publishedAt,
  };
  function ok<T>(data: T) {
    return { ok: true as const, status: 200, data };
  }
  function failed(status: number) {
    return {
      ok: false as const,
      status,
      error: { code: 'unavailable', message: 'private detail' },
    };
  }
  function respond(items: unknown[], nextOffset: number | null = null) {
    vi.mocked(call).mockResolvedValueOnce(ok({ items, nextOffset }));
  }
  async function show(item = current) {
    respond([item]);
    await act(async () =>
      root.render(createElement(AdminPublicationsPage, { onAccessDenied: denied })),
    );
  }
  async function type(selector: string, value: string) {
    const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    const proto =
      field instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  function portalButton(label: string) {
    return [
      ...document.querySelectorAll<HTMLButtonElement>('dialog.publication-dialog button'),
    ].find((entry) => entry.textContent === label)!;
  }
  async function filterBy(value: string) {
    const field = host.querySelector<HTMLSelectElement>('[aria-label="Статус публикации"]')!;
    await act(async () => {
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  it('searches by the submitted term, paginates the applied filter, and resets both fields', async () => {
    await show();
    const search = 'form[role="search"] input';
    const term = 'Иван + LED & 2';
    await type(search, ' ' + term + ' ');
    expect(call).toHaveBeenCalledTimes(1);
    respond([current]);
    await click('Найти');
    expect(call).toHaveBeenLastCalledWith(
      page + '&' + new URLSearchParams({ q: term, filter: 'all' }),
    );
    respond([], null);
    await filterBy('hidden');
    expect(call).toHaveBeenLastCalledWith(
      page + '&' + new URLSearchParams({ q: term, filter: 'hidden' }),
    );
    expect(host.textContent).toContain('Публикаций с такими условиями нет');
    expect(host.textContent).not.toContain(current.title);
    respond([removed], 25);
    await filterBy('removed');
    await type(search, 'Не применено');
    respond([{ ...removed, publicationId: 'other-id', title: 'Другая запись' }]);
    await click('Показать ещё');
    expect(call).toHaveBeenLastCalledWith(
      base + '?offset=25&limit=25&' + new URLSearchParams({ q: term, filter: 'removed' }),
    );
    expect(host.querySelectorAll('.admin-publication-row')).toHaveLength(2);
    respond([current]);
    await click('Сбросить');
    expect(call).toHaveBeenLastCalledWith(page);
    expect(host.querySelector<HTMLInputElement>(search)?.value).toBe('');
    expect(host.querySelector<HTMLSelectElement>('[aria-label="Статус публикации"]')?.value).toBe(
      'all',
    );
    expect(host.querySelectorAll('.admin-publication-row')).toHaveLength(1);
  });

  it('edits a hidden card through the admin endpoint only, without a reason and with fixed author license', async () => {
    const article = { ...current, hidden: true, editorialEligible: false };
    await show(article);
    const transport = vi
      .spyOn(projectTransport, 'call')
      .mockResolvedValueOnce(ok({ revisionId: 'revision-2' }));
    await click('Изменить карточку');
    const form = 'dialog.publication-dialog form';
    expect(document.querySelector<HTMLSelectElement>(form + ' select')?.disabled).toBe(true);
    await type(form + ' input[required]', ' Отредактировано ');
    expect(document.querySelector(form)?.textContent).not.toContain('Причина');
    expect(portalButton('Сохранить карточку').disabled).toBe(false);
    respond([{ ...article, revisionId: 'revision-2', revisionNo: 4, title: 'Отредактировано' }]);
    await act(async () => portalButton('Сохранить карточку').click());
    expect(transport).toHaveBeenCalledExactlyOnceWith(base + '/publication-1/card', {
      method: 'PUT',
      body: JSON.stringify({
        title: 'Отредактировано',
        description: current.description,
        tags: current.tags,
        license: current.license,
        expectedRevisionId: current.revisionId,
        expectedModerationVersion: 5,
      }),
    });
    expect(document.querySelector(form)).toBeNull();
    expect(call).toHaveBeenLastCalledWith(page);
    expect(host.textContent).toContain('Отредактировано');
    await click('Ещё действия');
    expect(host.textContent).toContain('Редакция 4');
    expect(host.textContent).toContain('Скрыта');
    expect(host.querySelector('.admin-publication-row a')).toBeNull();
  });

  it('keeps unsaved text on a stale card and only loads the replacement on explicit reload', async () => {
    await show();
    const transport = vi.spyOn(projectTransport, 'call').mockResolvedValueOnce(failed(409));
    await click('Изменить карточку');
    const selector = 'dialog.publication-dialog input[required]';
    await type(selector, 'Моя правка');
    await act(async () => portalButton('Сохранить карточку').click());
    expect(document.querySelector<HTMLInputElement>(selector)?.value).toBe('Моя правка');
    expect(document.querySelector('dialog [role="alert"]')?.textContent).toContain(
      'Публикация изменилась',
    );
    expect(portalButton('Сохранить карточку').disabled).toBe(true);
    expect(call).toHaveBeenCalledTimes(1);
    respond([{ ...current, revisionId: 'revision-2', title: 'Версия автора' }]);
    await act(async () => portalButton('Обновить без сохранения').click());
    expect(transport).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Версия автора');
    expect(document.querySelector(selector)).toBeNull();
  });

  it('removes just the publication and allows the author to republish without restoring public access', async () => {
    await show();
    await click('Удалить публикацию');
    expect(host.querySelector('dialog,textarea')).toBeNull();
    expect(host.textContent).toContain('Личный проект автора сохранится');
    expect(button('Подтвердить удаление').disabled).toBe(false);
    expect(call).toHaveBeenCalledTimes(1);
    vi.mocked(call).mockResolvedValueOnce(
      ok({
        publicationId: current.publicationId,
        hidden: true,
        removed: true,
        state: 'revoked',
        moderationVersion: 6,
        reason: 'Личные данные',
        moderatedAt: current.publishedAt,
      }),
    );
    respond([removed]);
    await click('Подтвердить удаление');
    expect(call).toHaveBeenNthCalledWith(2, base + '/publication-1/remove', {
      method: 'POST',
      body: JSON.stringify({
        expectedModerationVersion: 5,
        expectedRevisionId: current.revisionId,
      }),
    });
    expect(call).toHaveBeenNthCalledWith(3, page);
    expect(host.querySelector('.admin-publication-row')).toBeNull();
    respond([removed]);
    await filterBy('removed');
    expect(host.textContent).toContain('Удалена');
    expect(host.textContent).not.toContain('Личные данные');
    for (const action of [
      'Изменить карточку',
      'Удалить публикацию',
      'Восстановить',
      'Закрепить',
      'Выбор редакции',
    ]) {
      expect(button(action)).toBeUndefined();
    }
    expect(button('Разрешить повторную публикацию')).toBeDefined();
    vi.mocked(call).mockResolvedValueOnce(
      ok({
        publicationId: current.publicationId,
        hidden: false,
        moderationVersion: 7,
        reason: null,
        moderatedAt: current.publishedAt,
      }),
    );
    respond([]);
    await click('Разрешить повторную публикацию');
    expect(call).toHaveBeenNthCalledWith(5, base + '/publication-1/restore', {
      method: 'POST',
      body: JSON.stringify({
        expectedVersion: 6,
        expectedRevisionId: current.revisionId,
      }),
    });
    expect(call).toHaveBeenNthCalledWith(6, page + '&q=&filter=removed');
    expect(call).toHaveBeenCalledTimes(6);
    expect(host.querySelector('.admin-publication-row')).toBeNull();
    expect(host.textContent).toContain('Публикаций с такими условиями нет');
  });

  it.each([409, 503, 200])(
    'does not present a failed or unconfirmed removal as success (%i)',
    async (status) => {
      await show();
      await click('Удалить публикацию');

      vi.mocked(call).mockResolvedValueOnce(
        status === 200 ? ok({ ...removed, removed: false }) : failed(status),
      );
      await click('Подтвердить удаление');
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(button('Подтвердить удаление')).toBeDefined();
      expect(host.textContent).not.toContain('private detail');
      expect(host.textContent).not.toContain('Удалена из каталога');
      expect(host.querySelector('.admin-publication-row a')).not.toBeNull();
      expect(call).toHaveBeenCalledTimes(2);
      await click('Отмена');
      expect(host.querySelector('dialog')).toBeNull();
    },
  );

  it('removes a first-generation publication without previewing it or leaking a stale entry after a failed refresh', async () => {
    await show();
    const old = {
      ...current,
      schemaVersion: 1,
      moderationSupported: false,
      canEdit: false,
      editorialEligible: false,
    };
    respond([old]);
    await filterBy('unavailable');
    expect(call).toHaveBeenLastCalledWith(page + '&q=&filter=unavailable');
    expect(host.querySelector('img,a')).toBeNull();
    await click('Удалить публикацию');
    vi.mocked(call).mockResolvedValueOnce(ok(removed)).mockResolvedValueOnce(failed(503));
    await click('Подтвердить удаление');
    expect(host.querySelector('[role=alert]')).not.toBeNull();
    expect(host.querySelector('.admin-publication-row')).toBeNull();
    expect(call).toHaveBeenNthCalledWith(3, base + '/publication-1/remove', {
      method: 'POST',
      body: JSON.stringify({
        expectedModerationVersion: 5,
        expectedRevisionId: current.revisionId,
      }),
    });
  });

  it('keeps already loaded pages and accounts for a removed row before requesting older items', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      ...current,
      title: 'Работа ' + i,
      publicationId: 'earlier-' + i,
    }));
    respond(rows, 25);
    await act(async () =>
      root.render(createElement(AdminPublicationsPage, { onAccessDenied: denied })),
    );
    respond([current, { ...current, publicationId: 'next', title: 'Соседняя запись' }], 27);
    await click('Показать ещё');
    const trash = host.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Удалить публикацию"]',
    )[25]!;
    await act(async () => trash.click());
    vi.mocked(call).mockResolvedValueOnce(ok(removed));
    await click('Подтвердить удаление');
    expect(call).toHaveBeenCalledTimes(3);
    expect(host.querySelectorAll('.admin-publication-row')).toHaveLength(26);
    expect(host.textContent).toContain('Соседняя запись');
    respond([{ ...current, publicationId: 'last', title: 'Последняя запись' }]);
    await click('Показать ещё');
    expect(call).toHaveBeenLastCalledWith(base + '?offset=26&limit=25');
    expect(host.textContent).toContain('Последняя запись');
    expect(host.textContent).not.toContain(current.title);
  });

  it('discards the moderation view when removal is denied', async () => {
    await show();
    await click('Удалить публикацию');

    vi.mocked(call).mockResolvedValueOnce(failed(403));
    await click('Подтвердить удаление');
    expect(denied).toHaveBeenCalledOnce();
    expect(host.querySelector('dialog')).toBeNull();
    expect(host.textContent).not.toContain(current.title);
    expect(button('Добавить публикацию').disabled).toBe(true);
  });

  it('picks an eligible personal project and explicitly publishes its version under the admin’s own identity', async () => {
    await mount();
    const list = vi
      .spyOn(api, 'listProjects')
      .mockResolvedValueOnce(
        ok<{ items: Project[]; nextCursor: string }>({
          items: [
            { ...project, id: 'school', title: 'Ученическая работа', isLearningWork: true },
            { ...project, id: 'private', title: 'Копия учителя', privateClassroomCopy: true },
            { ...project, id: 'old', title: 'В архиве', status: 'archived' },
          ],
          nextCursor: 'page-2',
        }),
      )
      .mockResolvedValueOnce(ok({ items: [project], nextCursor: null }));
    const path = '/api/projects/my-project/publication';
    const transport = vi
      .spyOn(projectTransport, 'call')
      .mockResolvedValueOnce(ok({ publication: null, canPublish: true, reasonCode: null }))
      .mockResolvedValueOnce(
        ok({
          publication: { ...current, publicPath: '#/public-projects/publication-1', versionNo: 1 },
          canPublish: true,
          reasonCode: null,
        }),
      );
    await click('Добавить публикацию');
    expect(list).toHaveBeenCalledWith({
      scope: 'personal',
      kind: 'personal',
      status: 'active',
      limit: 20,
    });
    expect(document.querySelectorAll('.admin-publication-picker button')).toHaveLength(0);
    expect(document.querySelector('dialog.publication-dialog')?.textContent).not.toContain(
      'Копия учителя',
    );
    await act(async () => portalButton('Ещё проекты').click());
    expect(list).toHaveBeenLastCalledWith({
      scope: 'personal',
      kind: 'personal',
      status: 'active',
      limit: 20,
      cursor: 'page-2',
    });
    const choose = document.querySelector<HTMLButtonElement>('.admin-publication-picker button')!;
    expect(choose.textContent).toContain(project.title);
    expect(transport).not.toHaveBeenCalled();
    await act(async () => choose.click());
    expect(transport).toHaveBeenCalledExactlyOnceWith(path, { cache: 'no-store' });
    expect(host.querySelector('#project-properties-title')?.textContent).toBe('Публикация проекта');
    expect(button('Сохранить свойства')).toBeUndefined();
    await type('#properties-title', 'Публичная схема');
    await click('Опубликовать');
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport).toHaveBeenLastCalledWith(path, {
      method: 'POST',
      body: JSON.stringify({
        title: 'Публичная схема',
        description: null,
        tags: [],
        license: 'reserved',
        expectedRevisionId: null,
      }),
    });
    expect(host.querySelector('[data-testid="publication-open"]')).not.toBeNull();
    respond([{ ...current, title: 'Публичная схема' }]);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.project-properties-close')!.click(),
    );
    expect(host.querySelector('.project-publish-sheet')).toBeNull();
    expect(host.querySelector('.admin-publication-row h3')?.textContent).toBe('Публичная схема');
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('retains the personal search on failure, prevents stale selection, and allows retry', async () => {
    await mount();
    const list = vi
      .spyOn(api, 'listProjects')
      .mockResolvedValueOnce(ok({ items: [project], nextCursor: null }))
      .mockResolvedValueOnce(failed(503))
      .mockResolvedValueOnce(ok({ items: [], nextCursor: null }));
    await click('Добавить публикацию');
    const selector = 'input[aria-label="Найти личный проект"]';
    await type(selector, ' Другая работа ');
    await act(async () => portalButton('Найти').click());
    expect(document.querySelector('dialog [role="alert"]')?.textContent).toContain(
      'Повторите поиск',
    );
    expect(document.querySelector<HTMLInputElement>(selector)?.value).toBe(' Другая работа ');
    expect(
      document.querySelector<HTMLButtonElement>('.admin-publication-picker button')?.disabled,
    ).toBe(true);
    await act(async () => portalButton('Найти').click());
    expect(list).toHaveBeenLastCalledWith({
      scope: 'personal',
      kind: 'personal',
      status: 'active',
      limit: 20,
      search: 'Другая работа',
    });
    expect(document.querySelector('dialog [role="alert"]')).toBeNull();
    expect(document.querySelector('dialog [role="status"]')?.textContent).toContain(
      'ничего не найдено',
    );
    expect(document.querySelector('.admin-publication-picker button')).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
  });
});
