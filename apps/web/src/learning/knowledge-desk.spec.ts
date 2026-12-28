// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { KnowledgePublications } from '../admin/KnowledgePublications';
import { adminSectionFromLocation } from '../admin/admin-navigation';
import { ArticleBody, PostPage } from './knowledge-editorial';
import { electronicsStory } from './electronics-story';
import { available, type Entry } from './knowledge-desk';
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
  const target = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label);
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
it('previews and saves the real electronics story without publishing it', async () => {
  const api = vi
    .spyOn(transport, 'call')
    .mockResolvedValue({ ok: true, status: 200, data: { items: [] } });
  await act(async () =>
    root.render(createElement(KnowledgePublications, { onAccessDenied: vi.fn() })),
  );
  expect(host.querySelector('details')).toBeNull();
  await click('Новая статья');
  await click('Вставить статью о схемах ASA Lab');
  await click('Предпросмотр');
  expect(host.querySelectorAll('tbody .kd-symbol svg')).toHaveLength(10);
  expect(host.querySelectorAll('.kd-story a')).toHaveLength(6);
  await click('Замкнуть SA1');
  expect(host.textContent).toContain('HL1 светится');
  await click('Разомкнуть SA1');
  expect(host.textContent).toContain('Тока нет');
  await click('Сохранить черновик');
  const writes = api.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(writes).toHaveLength(1);
  expect(writes[0]![0]).toBe('/api/knowledge-desk/create');
  expect(JSON.parse(String(writes[0]![1]?.body))).toEqual(electronicsStory);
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
  const api = vi.spyOn(transport, 'call').mockResolvedValue({
    ok: true,
    status: 200,
    data: { ...electronicsStory, kind: 'news', date: '2026-01-03', id: 'post' },
  });
  await act(async () => root.render(createElement(PostPage, { id: 'post', onBack: vi.fn() })));
  await click('Пожаловаться');
  const area = host.querySelector('textarea')!;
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
