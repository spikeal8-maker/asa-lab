// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProjectArticle, articleLink } from './ProjectArticle';
import { ProjectArticleEditor } from './ProjectArticleEditor';

let host: HTMLDivElement, root: Root;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await import('react-markdown');
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
function Editor({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  return createElement(ProjectArticleEditor, { value, onChange: setValue, disabled: false });
}
async function click(label: string) {
  const button = [...host.querySelectorAll('button')].find(
    (item) => (item.getAttribute('aria-label') || item.textContent) === label,
  );
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

it('formats a selection, inserts steps and shows the same proof without changing the source', async () => {
  await act(async () =>
    root.render(createElement(Editor, { initial: 'Робот\nУстановите мотор\nДобавьте колёса' })),
  );
  const field = host.querySelector('textarea')!;
  field.setSelectionRange(0, 5);
  await click('Полужирный');
  expect(field.value).toMatch(/^\*\*Робот\*\*/);
  field.setSelectionRange(field.value.indexOf('Установите'), field.value.length);
  await click('Шаги сборки');
  const value = field.value;
  await click('Просмотр');
  expect(host.querySelector('strong')?.textContent).toBe('Робот');
  expect(host.querySelectorAll('ol li')).toHaveLength(2);
  await click('К тексту');
  expect(field.value).toBe(value);
});
it('shows headings, emphasis and safe destinations without embedding HTML, SVG or media', async () => {
  const text =
    '## Сборка\n\n*Модель* [Инструкция](https://example.org/kit)\n\n![Фото](https://example.org/picture.png) [Ссылка](javascript:alert)\n\n<svg></svg>\n\n<iframe src="https://example.org"></iframe>';
  await act(async () => root.render(createElement(ProjectArticle, { text })));
  expect(host.querySelector('h3')?.textContent).toBe('Сборка');
  expect(host.querySelector('em')?.textContent).toBe('Модель');
  expect(host.querySelectorAll('a')).toHaveLength(1);
  expect(host.querySelector('a')?.href).toBe('https://example.org/kit');
  expect(host.querySelector('a')?.rel).toContain('noreferrer');
  expect(host.querySelector('img,svg,iframe,script,object')).toBeNull();
});
it('preserves ordinary multiline descriptions', async () => {
  const text = 'Один\nДва <детали>\n3 × 5';
  await act(async () => root.render(createElement(ProjectArticle, { text })));
  expect(host.textContent).toBe(text);
});
it.each([
  'http://example.org',
  '//example.org',
  'data:text/plain,abc',
  'https://name:password@example.org',
  'javascript:alert(1)',
])('rejects %s', (url) => {
  expect(articleLink(url)).toBeNull();
});
it('never truncates the text to make room for formatting', async () => {
  await act(async () => root.render(createElement(Editor, { initial: 'а'.repeat(2000) })));
  const field = host.querySelector('textarea')!;
  field.setSelectionRange(0, 3);
  await click('Курсив');
  expect(field.value).toBe('а'.repeat(2000));
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Сократите');
});
