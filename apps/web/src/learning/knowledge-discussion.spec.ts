// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import * as api from '../api-call';
import * as session from '../session-fetch';
import { KnowledgeDiscussion, KnowledgeDiscussionReports } from './KnowledgeDiscussion';

let host: HTMLDivElement, root: Root;
const base = '/api/knowledge-desk/community/';
const row = {
  id: 'one',
  authorName: 'Мария',
  date: '2026-03-11T13:13:00Z',
  body: 'Какой резистор?',
  mine: false,
  edited: false,
  reported: false,
  canReport: true,
  revision: 3,
  canDelete: false,
};
const totals = { canLike: true, likeCount: 7, liked: false, commentCount: 1 };
const first = {
  ...totals,
  admin: false,
  canLike: true,
  canComment: true,
  items: [row],
  nextBefore: null,
};
const ok = (data: unknown) => ({ ok: true as const, status: 200, data });
const failed = (status: number) => ({
  ok: false as const,
  status,
  error: { code: 'error', message: 'Ошибка' },
});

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
const mount = (id = 'edition') =>
  act(async () => root.render(createElement(KnowledgeDiscussion, { id })));
function button(name: string) {
  const found = Array.from(host.querySelectorAll('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
  );
  expect(found, name).toBeTruthy();
  return found!;
}
const click = (name: string) => act(async () => button(name).click());
async function fill(label: string, value: string) {
  const input = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="' + label + '"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
}

it('uses one bounded read and changes likes from the server receipt without reloading', async () => {
  const call = vi
    .spyOn(api, 'call')
    .mockResolvedValueOnce(ok(first))
    .mockResolvedValueOnce(ok({ ...totals, liked: true, likeCount: 9 }))
    .mockResolvedValueOnce(ok(totals));
  await mount();
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0]?.[0]).toBe(base + 'edition');
  await click('Нравится');
  expect(button('Нравится').getAttribute('aria-pressed')).toBe('true');
  expect(button('Нравится').textContent).toContain('9');
  await click('Нравится');
  expect(call.mock.calls.slice(1).map((args) => JSON.parse(String(args[1]?.body)))).toEqual([
    { action: 'like', liked: true },
    { action: 'like', liked: false },
  ]);
  expect(button('Нравится').getAttribute('aria-pressed')).toBe('false');
});

it('disables a second vote after a linked author removes a pre-existing like', async () => {
  vi.spyOn(api, 'call')
    .mockResolvedValueOnce(ok({ ...first, liked: true }))
    .mockResolvedValueOnce(ok({ ...totals, canLike: false }));
  await mount();
  expect(button('Нравится').disabled).toBe(false);
  await click('Нравится');
  expect(button('Нравится').disabled).toBe(true);
  expect(button('Нравится').getAttribute('aria-pressed')).toBe('false');
});

it('retains failed text and the mutation key, then supports editing and confirmed deletion', async () => {
  const mine = {
    ...row,
    id: 'mine',
    body: '<b>330 Ом</b>',
    mine: true,
    canDelete: true,
    revision: 1,
  };
  const updated = { ...mine, body: '220 Ом', revision: 2, edited: true };
  const call = vi
    .spyOn(api, 'call')
    .mockResolvedValueOnce(ok(first))
    .mockResolvedValueOnce(failed(0))
    .mockResolvedValueOnce(ok({ ...totals, commentCount: 2, item: mine }))
    .mockResolvedValueOnce(ok({ ...totals, commentCount: 2, item: updated }))
    .mockResolvedValueOnce(ok(totals));
  await mount();
  const area = await fill('Новый комментарий', mine.body);
  await click('Отправить комментарий');
  expect(area.value).toBe(mine.body);
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Нет связи');
  await click('Отправить комментарий');
  const payload = (index: number) => JSON.parse(String(call.mock.calls[index]?.[1]?.body));
  expect(payload(1)).toEqual({ action: 'add', body: mine.body, mutationId: expect.any(String) });
  expect(payload(1)).toEqual(payload(2));
  expect(area.value).toBe('');
  expect(host.querySelector('li b')).toBeNull();
  expect(host.querySelector('li')?.textContent).toContain(mine.body);
  await click('Изменить');
  await fill('Изменить комментарий', updated.body);
  await click('Сохранить');
  expect(payload(3)).toEqual({
    action: 'edit',
    commentId: mine.id,
    revision: 1,
    body: updated.body,
  });
  expect(host.textContent).toContain(updated.body);
  await click('Удалить');
  expect(call).toHaveBeenCalledTimes(4);
  await click('Удалить');
  expect(payload(4)).toEqual({ action: 'delete', commentId: mine.id, revision: 2 });
  expect(host.textContent).not.toContain(updated.body);
});

it('honours safe mode while retaining read and report access, with cursor deduplication', async () => {
  const locked = { ...first, canLike: false, canComment: false, commentCount: 2 };
  const call = vi
    .spyOn(api, 'call')
    .mockResolvedValueOnce(ok({ ...locked, nextBefore: 'one' }))
    .mockResolvedValueOnce(
      ok({ ...locked, items: [row, { ...row, id: 'two', mine: true, canDelete: true }] }),
    )
    .mockResolvedValueOnce(ok({ ...totals, item: { ...row, reported: true, revision: 4 } }));
  await mount();
  expect(button('Нравится').disabled).toBe(true);
  expect(host.querySelector('textarea')).toBeNull();
  await click('Ещё комментарии');
  expect(call.mock.calls[1]?.[0]).toBe(base + 'edition?before=one');
  expect(host.querySelectorAll('li')).toHaveLength(2);
  expect(host.textContent).not.toContain('Изменить');
  await click('Пожаловаться');
  await fill('Что нужно проверить?', 'Спам');
  await click('Отправить жалобу');
  expect(JSON.parse(String(call.mock.calls[2]?.[1]?.body))).toEqual({
    action: 'report',
    commentId: 'one',
    revision: 3,
    reason: 'Спам',
  });
  expect(host.textContent).toContain('Жалоба отправлена');
  expect(host.textContent).not.toContain('Пожаловаться');
});

it('keeps stale moderation decisions out of later revisions and supports the reports queue', async () => {
  const report = {
    ...row,
    canDelete: true,
    editionId: 'a',
    kind: 'news',
    title: 'Новости',
    reportCount: 1,
    reasons: ['Спам'],
  };
  const changed = { ...report, revision: 4 };
  const call = vi
    .spyOn(api, 'call')
    .mockResolvedValueOnce(ok({ items: [report], nextBefore: null }))
    .mockResolvedValueOnce(failed(409))
    .mockResolvedValueOnce(ok({ items: [changed], nextBefore: null }))
    .mockResolvedValueOnce(ok(totals));
  await act(async () => root.render(createElement(KnowledgeDiscussionReports)));
  expect(call.mock.calls[0]?.[0]).toBe(base + 'reports');
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/#/knowledge/post-a');
  expect(host.textContent).toContain('Спам');
  await click('Удалить');
  await click('Удалить');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('изменился');
  await click('Обновить обсуждение');
  await click('Отклонить жалобы');
  await click('Отклонить жалобы');
  expect(call.mock.calls[3]?.[0]).toBe(base + 'a');
  expect(JSON.parse(String(call.mock.calls[3]?.[1]?.body))).toEqual({
    action: 'dismiss',
    commentId: row.id,
    revision: 4,
  });
  expect(host.textContent).toContain('Открытых жалоб нет');
});

it('retries a network failure at the same cursor but refreshes from the start when its post is hidden', async () => {
  const report = {
    ...row,
    editionId: 'old',
    kind: 'course',
    title: 'Скрытый курс',
    reportCount: 1,
    reasons: ['Спам'],
  };
  const call = vi
    .spyOn(api, 'call')
    .mockResolvedValueOnce(ok({ items: [report], nextBefore: row.id }))
    .mockResolvedValueOnce(failed(0))
    .mockResolvedValueOnce(failed(400))
    .mockResolvedValueOnce(ok({ items: [], nextBefore: null }));
  await act(async () => root.render(createElement(KnowledgeDiscussionReports)));
  await click('Ещё жалобы');
  await click('Повторить');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Список изменился');
  await click('Повторить');
  expect(call.mock.calls.map(([url]) => url)).toEqual([
    base + 'reports',
    base + 'reports?before=one',
    base + 'reports?before=one',
    base + 'reports',
  ]);
  expect(host.textContent).not.toContain('Скрытый курс');
  expect(host.textContent).toContain('Открытых жалоб нет');
});

it('does not expose a report action for a linked account and refreshes changed rights', async () => {
  const call = vi
    .spyOn(api, 'call')
    .mockResolvedValueOnce(ok({ ...first, items: [{ ...row, canReport: false }] }))
    .mockResolvedValueOnce(failed(403))
    .mockResolvedValueOnce(ok({ ...first, canComment: false }));
  await mount();
  expect(host.textContent).not.toContain('Пожаловаться');
  await fill('Новый комментарий', 'Нужна схема.');
  await click('Отправить комментарий');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('доступа');
  await click('Обновить обсуждение');
  expect(host.querySelector('textarea')).toBeNull();
  expect(call).toHaveBeenCalledTimes(3);
});

it('serializes like requests, even for two clicks before React has rendered the busy state', async () => {
  const call = vi
    .spyOn(api, 'call')
    .mockResolvedValueOnce(ok(first))
    .mockResolvedValueOnce(ok({ ...totals, liked: true, likeCount: 8 }));
  await mount();
  const like = button('Нравится');
  await act(async () => {
    like.click();
    like.click();
  });
  expect(call).toHaveBeenCalledTimes(2);
  expect(like.getAttribute('aria-pressed')).toBe('true');
});

it('discards older reads and clears comment text after a logout', async () => {
  let logout!: () => void;
  vi.spyOn(session, 'onSessionLoggedOut').mockImplementation((listener) => {
    logout = listener;
    return () => {};
  });
  let finish!: () => void;
  const call = vi
    .spyOn(api, 'call')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(ok(first));
        }),
    )
    .mockResolvedValueOnce(ok({ ...first, items: [] }));
  await mount('old');
  await mount('new');
  expect(call.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await act(async () => finish());
  expect(host.textContent).not.toContain(row.body);
  await fill('Новый комментарий', 'Только для моего аккаунта');
  await act(async () => logout());
  expect(host.querySelector('textarea')).toBeNull();
  expect(host.textContent).toContain('Аккаунт изменился');
});
