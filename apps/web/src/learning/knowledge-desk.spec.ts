// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { configureProductionLibrary } from '../electronics/production-manifest-adapter';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, it, expect, vi } from 'vitest';
import { AdminPage } from '../admin/AdminPage';
import { KnowledgePublications } from '../admin/KnowledgePublications';
import { Editor } from '../admin/KnowledgeEditor';
import { adminSectionFromLocation } from '../admin/admin-navigation';
import { ArticleBody, PostPage } from './knowledge-editorial';
import { electronicsStory } from './electronics-story';
import { available, type Entry } from './knowledge-desk';
import { requestPortalNavigation } from '../creator-portal/portal-navigation-guard';
import { KnowledgeReader } from '../components/SelfStudyCourses';
import { selfStudy } from './self-study';
import * as transport from '../api-call';

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function click(label: string) {
  const target = Array.from(host.querySelectorAll('button')).find(
    (b) => b.getAttribute('aria-label') === label || b.textContent === label,
  );
  expect(target, label).toBeTruthy();
  await act(async () => target!.click());
}
it('has a direct admin route, protects locked work and does not approve withdrawn courses', () => {
  expect(adminSectionFromLocation({ hash: '#/admin/knowledge' })).toBe('knowledge');
  expect(available({ state: 'blocked' } as Entry)).toEqual(['unblock', 'remove']);
  expect(available({ state: 'removed' } as Entry)).toEqual(['restore']);
  expect(available({ state: 'blocked' } as Entry, true)).toEqual([]);
  expect(available({ state: 'published' } as Entry, true)).toEqual(['withdraw']);
  expect(available({ state: 'draft' } as Entry, true)).toEqual(['publish']);
  expect(available({ kind: 'course', state: 'revision' } as Entry)).not.toContain('publish');
  expect(
    available({ kind: 'course', withdrawn: true, state: 'draft', isAuthor: true } as Entry),
  ).not.toContain('publish');
});
async function startArticle() {
  await click('Новая статья');
  expect(host.textContent).not.toContain('Вставить статью о схемах');
  const input = host.querySelector<HTMLTextAreaElement>('.ke-intro .ke-title')!;
  const body = host.querySelector<HTMLElement>('.kc-text')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      input,
      electronicsStory.title,
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
    body.textContent = 'История электроники';
    body.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
// Prepare the real catalogue and the lazy simulator bundle before timing UI
// actions. A cold transform can otherwise consume the entire interaction budget.
beforeAll(async () => {
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ),
  );
  await import('./knowledge-circuit');
});
it('edits, previews and saves the existing electronics story without duplicating it', async () => {
  const api = vi
    .spyOn(transport, 'call')
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        items: [
          {
            ...electronicsStory,
            id: 'existing',
            revision: 4,
            date: '2026-01-01',
            isAuthor: true,
            state: 'draft',
          },
        ],
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { body: electronicsStory.body, revision: 4, reports: [], history: [] },
    })
    .mockResolvedValueOnce({ ok: true, status: 200, data: { id: 'existing' } })
    .mockResolvedValue({ ok: true, status: 200, data: { items: [] } });
  await act(async () =>
    root.render(createElement(KnowledgePublications, { onAccessDenied: vi.fn() })),
  );
  expect(host.querySelector('details')).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('.kd-list button')!.click());
  await click('Редактировать текст');
  expect(host.textContent).not.toContain('Вставить статью о схемах');
  await click('Предпросмотр');
  expect(host.querySelectorAll('tbody .kd-symbol svg')).toHaveLength(11);
  const sources = Array.from(host.querySelectorAll('.kd-story a'), (a) => a.getAttribute('href'));
  expect(sources).toHaveLength(15);
  for (const standard of ['2.730-73', '2.755-87', '2.721-74', '2.722-68', '2.736-68', '2.741-68']) {
    expect(sources).toContain('https://normadocs.ru/gost_' + standard);
  }
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const symbols = Array.from(host.querySelectorAll('.kd-story tbody tr'), (row) => [
    row.querySelector('.kd-symbol')?.textContent,
    row.querySelector('[data-symbol]')?.getAttribute('data-symbol'),
    row.querySelector('[data-part]')?.getAttribute('data-part'),
  ]);
  expect(symbols).toEqual([
    ['GB1', 'GB', 'battery-3v'],
    ['R1', 'R', 'resistor-axial'],
    ['C1', 'C', 'electrolytic-capacitor'],
    ['VD1', 'VD', 'diode-do41'],
    ['HL1', 'HL', 'led-5mm'],
    ['SA1', 'SA', 'switch-spst'],
    ['SB1', 'SB', 'button-tactile-6mm'],
    ['M1', 'M', 'dc-motor'],
    ['G1', 'G', 'signal-generator'],
    ['BQ1', 'BQ', 'piezo-disc'],
    ['HA1', 'HA', 'piezo-passive-buzzer'],
  ]);
  expect(host.querySelector('tbody [data-symbol="HL"] circle')).toBeTruthy();
  expect(host.querySelector('tbody [data-symbol="VD"] circle')).toBeNull();
  expect(host.querySelectorAll('.kd-board [data-wire]')).toHaveLength(4);
  expect(host.querySelectorAll('.kd-board [data-part]')).toHaveLength(4);
  const lamp = () =>
    host.querySelector('.kd-board [data-part="led-5mm"] image')?.getAttribute('href');
  expect(lamp()).toContain('led_red_i000.svg');
  await click('3');
  expect(host.textContent).toContain('HL1 · Анод');
  await click('Замкнуть SA1');
  expect(host.textContent).toContain('HL1 светится');
  expect(lamp()).not.toContain('led_red_i000.svg');
  const current = () =>
    Number(
      host
        .querySelector('.kd-meter')
        ?.textContent?.match(/([\d,]+) мА/)?.[1]
        ?.replace(',', '.'),
    );
  const before = current();
  const select = host.querySelector<HTMLSelectElement>('.kd-bench select')!;
  await act(async () => {
    select.value = '680';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(current()).toBeGreaterThan(0);
  expect(current()).toBeLessThan(before);
  await click('Схема');
  expect(host.querySelector('.kd-bench svg')?.textContent).toContain('680 Ом');
  const outline = () => host.querySelectorAll('.kd-bench [data-symbol="HL"] circle');
  expect(outline()).toHaveLength(1);
  expect(outline()[0]?.getAttribute('fill')).toBe('#ffb5a8');
  await click('Разомкнуть SA1');
  expect(outline()).toHaveLength(1);
  expect(outline()[0]?.getAttribute('fill')).toBe('none');
  expect(host.textContent).toContain('Тока нет');
  await click('Сохранить изменения');
  const writes = api.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(writes).toHaveLength(1);
  expect(writes[0]![0]).toBe('/api/knowledge-desk/edit');
  expect(JSON.parse(String(writes[0]![1]?.body))).toEqual({
    ...electronicsStory,
    id: 'existing',
    revision: 4,
    cover: '',
  });
});
it('keeps years before and after a numbered list', async () => {
  await act(async () =>
    root.render(
      createElement(ArticleBody, { body: '2026. Открытие\n1. Шаг\n2. Проверка\n2027. Работа' }),
    ),
  );
  expect(host.querySelectorAll('ol li')).toHaveLength(2);
  expect(Array.from(host.querySelectorAll('p'), (p) => p.textContent)).toEqual([
    '2026. Открытие',
    '2027. Работа',
  ]);
});
it('loads bounded inline players without outbound navigation and retries a failed frame in place', async () => {
  const body = [
    '[[embed:https://youtu.be/M7lc1UVf-VE]] Дальномер',
    '[[embed:https://vk.com/video-12_987]]',
    ...Array<string>(8).fill('[[embed:https://rutube.ru/video/0123456789abcdef0123456789abcdef/]]'),
  ].join('\n');
  await act(async () => root.render(createElement(ArticleBody, { body })));
  const frames = host.querySelectorAll('iframe');
  expect(frames).toHaveLength(8);
  expect(host.querySelector('a')).toBeNull();
  const first = frames[0]!;
  expect(first.title).toBe('YouTube · Дальномер');
  expect(first.getAttribute('referrerpolicy')).toBe('strict-origin');
  expect(frames[1]!.getAttribute('referrerpolicy')).toBe('strict-origin');
  await click('Перезагрузить плеер VK Видео');
  expect(host.querySelectorAll('iframe')[1]).not.toBe(frames[1]);
  expect(host.querySelectorAll('iframe')[1]?.src).toBe(frames[1]!.src);
  expect(first.getAttribute('loading')).toBe('lazy');
  expect(first.hasAttribute('allowfullscreen')).toBe(true);
  expect(first.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-presentation');
  await act(async () => {
    first.dispatchEvent(new Event('error'));
  });
  expect(host.querySelector('button')?.textContent).toBe('Повторить загрузку');
  await act(async () => host.querySelector('button')!.click());
  expect(host.querySelector('iframe')?.getAttribute('src')).toBe(
    'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE?playsinline=1',
  );
});

it('renders markup as text and accepts no arbitrary media or script links', async () => {
  await act(async () =>
    root.render(
      createElement(ArticleBody, {
        body: '<img src=x>\n[клик](javascript:alert(1))\n<iframe></iframe>',
      }),
    ),
  );
  expect(host.querySelector('img,iframe,a')).toBeNull();
  expect(host.textContent).toContain('<img src=x>');
});
it('reads a news page and submits a reason without an author identity', async () => {
  const api = vi
    .spyOn(transport, 'call')
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { ...electronicsStory, kind: 'news', date: '2026-01-03', id: 'post' },
    })
    .mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [], canComment: true, commentCount: 0, likeCount: 0 },
    });
  await act(async () => root.render(createElement(PostPage, { id: 'post', onBack: vi.fn() })));
  await click('Пожаловаться');
  const area = host.querySelector<HTMLTextAreaElement>('.kd-reading-end .kd-form textarea')!;
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(area, 'В схеме ошибка');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Отправить жалобу');
  expect(api).toHaveBeenLastCalledWith('/api/knowledge-desk/report', {
    method: 'POST',
    body: JSON.stringify({ id: 'post', reason: 'В схеме ошибка' }),
  });
  expect(host.textContent).toContain('Жалоба отправлена');
});

it('protects the draft on tab/route changes and keeps the text after losing author rights', async () => {
  const denied = vi.fn(),
    leave = vi.fn();
  const api = vi
    .spyOn(transport, 'call')
    .mockResolvedValue({ ok: true, status: 200, data: { items: [], canWrite: true } });
  await act(async () =>
    root.render(createElement(KnowledgePublications, { mine: true, onAccessDenied: denied })),
  );
  await startArticle();
  vi.spyOn(window, 'confirm').mockReturnValue(false);
  requestPortalNavigation(() => true, leave);
  expect(leave).not.toHaveBeenCalled();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  let resolve!: () => void;
  api.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = () =>
          r({ ok: false, status: 403, error: { code: 'forbidden', message: 'Нет доступа' } });
      }),
  );
  await click('Сохранить черновик');
  expect(host.querySelector<HTMLTextAreaElement>('textarea.ke-title')?.readOnly).toBe(true);
  await act(async () => resolve());
  expect(denied).not.toHaveBeenCalled();
  expect(host.querySelector<HTMLTextAreaElement>('textarea.ke-title')?.value).toBe(
    electronicsStory.title,
  );
  expect(host.querySelector('[role=alert]')?.textContent).toContain('права автора');
  vi.mocked(window.confirm).mockReturnValue(true);
  await click('Назад');
  requestPortalNavigation(() => true, leave);
  expect(leave).toHaveBeenCalledOnce();
});
it('autosaves one private draft per minute without losing in-flight typing or publishing a change', async () => {
  vi.useFakeTimers();
  try {
    let acknowledge!: () => void;
    const api = vi
      .spyOn(transport, 'call')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            acknowledge = () =>
              resolve({ ok: true, status: 200, data: { id: 'saved', revision: 1 } });
          }),
      )
      .mockResolvedValueOnce({ ok: true, status: 200, data: { id: 'saved', revision: 2 } });
    const callbacks = { onAccessDenied: vi.fn(), back: vi.fn(), done: vi.fn() };
    const initial = { kind: 'article' as const, title: '', body: '', summary: '' };
    await act(async () => root.render(createElement(Editor, { ...callbacks, initial })));
    const tick = async (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const type = async (title: string) =>
      act(async () => {
        const field = host.querySelector<HTMLTextAreaElement>('.ke-title')!;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          field,
          title,
        );
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await tick(60000);
    expect(api).not.toHaveBeenCalled();
    await type('Начало');
    await tick(59999);
    expect(api).not.toHaveBeenCalled();
    await tick(1);
    expect(api.mock.calls[0]?.[0]).toBe('/api/knowledge-desk/create');
    await type('Новое начало');
    await tick(60000);
    expect(api).toHaveBeenCalledTimes(1);
    await act(async () => acknowledge());
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    await tick(60000);
    expect(api.mock.calls[1]?.[0]).toBe('/api/knowledge-desk/edit');
    expect(JSON.parse(String(api.mock.calls[1]?.[1]?.body))).toMatchObject({
      title: 'Новое начало',
      id: 'saved',
      revision: 1,
    });
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
    await tick(120000);
    expect(api).toHaveBeenCalledTimes(2);
    expect(callbacks.done).not.toHaveBeenCalled();
    api
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        error: { code: 'timeout', message: 'Нет ответа' },
      })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { id: 'saved', revision: 3 } })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        error: { code: 'conflict', message: 'Версия изменилась' },
      });
    await type('После обрыва');
    await tick(60000);
    expect(host.querySelector('[role=alert]')?.textContent).toBe('Нет ответа');
    await tick(60000);
    expect(host.querySelector('[role=alert]')).toBeNull();
    await type('Параллельная правка');
    await tick(60000);
    await tick(120000);
    expect(api).toHaveBeenCalledTimes(5);
    expect(host.querySelector('[role=alert]')?.textContent).toBe('Версия изменилась');
    const entry: Entry = {
      ...initial,
      authorId: 'person',
      isAuthor: true,
      authorName: 'Автор',
      date: '2026-01-02',
      confirmed: false,
      featured: false,
      reports: 0,
      withdrawn: false,
      revision: 9,
      id: 'live',
      state: 'published',
    };
    await act(async () =>
      root.render(createElement(Editor, { ...callbacks, key: 'live', initial, entry })),
    );
    await type('Новая редакция');
    await tick(120000);
    expect(api).toHaveBeenCalledTimes(5);
    api.mockClear();
    api
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        error: { code: 'timeout', message: 'Нет ответа' },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { id: 'recovered', revision: 1, needsEdit: true },
      })
      .mockResolvedValueOnce({ ok: true, status: 200, data: { id: 'recovered', revision: 2 } });
    await act(async () =>
      root.render(createElement(Editor, { ...callbacks, key: 'retry', initial })),
    );
    await type('Первый текст');
    await tick(60000);
    await type('Более новый текст');
    await tick(60000);
    const sent = api.mock.calls.map(([url, init]) => ({ url, ...JSON.parse(String(init?.body)) }));
    expect(sent[0].draftKey).toMatch(/^[a-f0-9]{32}$/);
    expect(sent[1].draftKey).toBe(sent[0].draftKey);
    expect(sent[2]).toMatchObject({
      url: '/api/knowledge-desk/edit',
      id: 'recovered',
      revision: 1,
      title: 'Более новый текст',
    });
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
it('opens an author decision directly even if a different publication would be first', async () => {
  const call = vi
    .spyOn(transport, 'call')
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        canWrite: true,
        items: [
          {
            id: 'course-id',
            kind: 'course',
            state: 'revision',
            title: 'Физика',
            date: '2026-01-01',
            revision: 2,
            isAuthor: true,
          },
        ],
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { revision: 2, reports: [], history: [] },
    });
  await act(async () =>
    root.render(
      createElement(KnowledgePublications, {
        mine: true,
        openId: 'course-id',
        onAccessDenied: vi.fn(),
      }),
    ),
  );
  expect(call.mock.calls[0]![0]).toContain('id=course-id');
  expect(host.querySelector('a')?.getAttribute('href')).toBe(
    '/#/challenges?view=courses&course=course-id',
  );
  expect(host.textContent).toContain('новую версию');
});
it('offers a deliberate switch when an older edition has been withdrawn', async () => {
  const onReload = vi.fn();
  const start = vi
    .spyOn(selfStudy, 'start')
    .mockResolvedValue({ ok: true, status: 200, data: { lastLessonId: null, readLessonIds: [] } });
  await act(async () =>
    root.render(
      createElement(KnowledgeReader, {
        courseId: 'test',
        onReload,
        course: {
          versionNumber: 1,
          versionId: 'v1',
          title: 'Исправленная версия',
          publishedAt: '2026-01-01',
          summary: null,
          sections: [],
          study: {
            latestId: 'v2',
            latestNumber: 2,
            enrolled: true,
            canEnroll: true,
            enrollmentOpen: false,
            readableIds: [],
            readLessonIds: [],
            lastLessonId: null,
          },
        },
      }),
    ),
  );
  expect(start).not.toHaveBeenCalled();
  await click('Перейти к версии 2');
  expect(start).toHaveBeenCalledWith('test', 'v2', 'v1');
  expect(onReload).toHaveBeenCalledOnce();
});

it('keeps the admin draft when a change to school scope is cancelled', async () => {
  vi.spyOn(transport, 'call').mockResolvedValue({ ok: true, status: 200, data: { items: [] } });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const onNavigate = vi.fn((_section: string, approve?: () => void) =>
    requestPortalNavigation(
      () => true,
      () => approve?.(),
    ),
  );
  await act(async () =>
    root.render(
      createElement(AdminPage, {
        access: {
          kind: 'granted',
          profile: {
            administrator: true,
            accountId: 'user',
            displayName: 'Редактор',
            principalId: 'principal',
            activeWorkspaceId: 'school',
            scopes: [
              {
                kind: 'platform',
                id: null,
                role: 'platform_admin',
                title: 'Платформа',
                permissions: ['administration.open'],
              },
              {
                kind: 'organization',
                id: 'school',
                title: 'Школа',
                role: 'owner',
                permissions: ['administration.open'],
              },
            ],
          },
        },
        section: 'knowledge',
        onNavigate,
        onAccessDenied: vi.fn(),
        onBack: vi.fn(),
        onRetry: vi.fn(),
      }),
    ),
  );
  await startArticle();
  const picker = host.querySelector<HTMLSelectElement>('.admin-scope-select select')!;
  await act(async () => {
    picker.selectedIndex = 1;
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(confirm).toHaveBeenCalledOnce();
  expect(picker.selectedIndex).toBe(0);
  expect(host.querySelector<HTMLTextAreaElement>('.ke-intro .ke-title')?.value).toBe(
    electronicsStory.title,
  );
});
