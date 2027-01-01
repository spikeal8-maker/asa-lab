// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { electronicsStory } from './electronics-story';
import { KnowledgeComposer } from './KnowledgeComposer';
import { parseDocument, printDocument, updateText, visible } from './knowledge-composer-model';
import { parseStoryMedia, readInline, safeStoryLink, writeInline } from './knowledge-composer-text';
import { StoryMedia, StoryText } from './knowledge-composer-reader';
import * as desk from './knowledge-desk';

const id = 'c7901b58-ba3c-44a7-a720-f9fef0b9a201';
const host = document.createElement('div');
const busy = vi.fn();
let current = '';
let root: ReturnType<typeof createRoot> | undefined;

async function mount(initial = '') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.appendChild(host);
  root = createRoot(host);
  function Holder() {
    const [value, setValue] = useState(initial);
    current = value;
    return createElement(KnowledgeComposer, {
      body: value,
      onChange: setValue,
      onBusy: busy,
      disabled: false,
    });
  }
  await act(async () => root!.render(createElement(Holder)));
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  busy.mockReset();
});

async function click(label: string) {
  const button = Array.from(host.querySelectorAll('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === label,
  );
  expect(button, label).toBeTruthy();
  await act(async () => button!.click());
}

it('preserves dates and standalone numbered paragraphs when editing ordered lists', () => {
  const text = '2026. Открытие\n1. Проверьте\n2. Соберите\n2027. Новая версия\n7. Другой раздел';
  const rows = parseDocument(text);
  expect(rows.map((row) => row.kind)).toEqual(['text', 'number', 'number', 'text', 'text']);
  expect(printDocument(rows)).toBe(text);
});

it('retains the existing electronics story, symbol table, circuit and source links', () => {
  const parsed = parseDocument(electronicsStory.body);
  expect(printDocument(parsed)).toBe(electronicsStory.body);
  expect(parsed.filter((row) => row.kind === 'table')).toHaveLength(1);
  expect(parsed.filter((row) => row.kind === 'lamp')).toHaveLength(1);
  const links = parsed.flatMap((row) => readInline(row.value)).filter((run) => run.url);
  expect(links).toHaveLength(15);
});

it('formats text without evaluating pasted HTML or exposing remote embed URLs', () => {
  const line = 'A **B** *C* ***D*** \u0060E\u0060 [F](https://example.org) <script>';
  expect(visible(line)).toBe('A B C D E F <script>');
  expect(writeInline(readInline(line))).toBe(line);
  expect(updateText('a **bc** d', 'a bxc d', 4)).toBe('a **bxc** d');
  expect(updateText('a **bc** d', 'a b d', 3)).toBe('a **b** d');
  for (const sample of ['22 * 31 * 45', '[i] = arr[0]', 'a*b*c', 'C:\\temp\\file', '**звёзды**']) {
    expect(visible(writeInline([{ text: sample, mark: '' }]))).toBe(sample);
    expect(visible(writeInline([{ text: sample, mark: '\u0060' }]))).toBe(sample);
  }
  expect(renderToStaticMarkup(createElement(StoryText, { text: line }))).toContain(
    '&lt;script&gt;',
  );
  for (const unsafe of [
    'javascript:note',
    'data:text/html,test',
    'http://test.invalid',
    'https://user:test@site.invalid',
    '//site.invalid',
  ]) {
    expect(safeStoryLink(unsafe)).toBe(false);
    expect(
      renderToStaticMarkup(createElement(StoryText, { text: '[x](' + unsafe + ')' })),
    ).not.toContain('href=');
    expect(parseStoryMedia('[[image:' + unsafe + ']]')).toBeNull();
  }
  const media = parseStoryMedia('[[image:' + id + ']] <b>Фото</b>')!;
  expect(media).toEqual({ id, kind: 'image', caption: '<b>Фото</b>' });
  const html = renderToStaticMarkup(createElement(StoryMedia, media));
  expect(html).toContain('/api/knowledge-desk/media/' + id);
  expect(html).toContain('alt="&lt;b&gt;Фото&lt;/b&gt;"');
});

it('keeps interactive HTML inert until the reader chooses to open it', async () => {
  await mount('[[html:' + id + ']] Электроника');
  expect(host.querySelector('iframe')).toBeNull();
  expect(host.textContent).toContain('Запустить упражнение');
});

it('moves, deletes and restores blocks, inserts a table and keeps changes in the form', async () => {
  await mount('Сначала\nЗатем');
  await click('Переместить ниже');
  expect(current).toBe('Затем\nСначала');
  await click('Цитата');
  expect(current).toBe('Затем\n> Сначала');
  await click('Удалить блок');
  expect(current).toBe('Затем');
  await click('Отменить действие');
  expect(current).toBe('Затем\n> Сначала');
  await click('Повторить действие');
  expect(current).toBe('Затем');
  await click('Таблица');
  expect(current).toBe('Затем\n|||\n|||\n|||');
  expect(host.querySelectorAll('td input')).toHaveLength(6);
  await click('+ Столбец');
  expect(host.querySelectorAll('td input')).toHaveLength(9);
  expect(host.querySelector('button:not([type=button])')).toBeNull();
});

it('honours the first caret and inserts dropped files into the target paragraph', async () => {
  vi.spyOn(desk, 'uploadKnowledgeMedia').mockResolvedValue(id);
  await mount('Первый\nВторой');
  const first = host.querySelector<HTMLElement>('.kc-text')!;
  document.getSelection()!.collapse(first.firstChild, 0);
  await click('Таблица');
  expect(current).toBe('|||\n|||\n|||\nПервый\nВторой');
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', {
    value: { files: [new File(['test'], 'photo.png')] },
  });
  await act(async () => {
    first.dispatchEvent(drop);
  });
  expect(current).toBe('|||\n|||\n|||\nПервый\n[[image:' + id + ']]\nВторой');
});

it('inserts a checked upload, edits the caption and keeps text when a later upload fails', async () => {
  const upload = vi
    .spyOn(desk, 'uploadKnowledgeMedia')
    .mockResolvedValueOnce(id)
    .mockRejectedValueOnce(new Error('Ошибка загрузки'));
  await mount('Текст новости');
  const picker = host.querySelector<HTMLInputElement>('input[accept*="image/png"]')!;
  async function send(name: string) {
    Object.defineProperty(picker, 'files', {
      value: [new File(['test'], name)],
      configurable: true,
    });
    await act(async () => {
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  await send('схема.svg');
  expect(upload).not.toHaveBeenCalled();
  await send('схема.png');
  expect(current).toBe('Текст новости\n[[image:' + id + ']]');
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Подпись к вложению"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      'Соединяем контакты',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.querySelector('img')?.alt).toBe('Соединяем контакты');
  await send('другая.jpg');
  expect(host.querySelector('[role=alert]')?.textContent).toBe('Ошибка загрузки');
  expect(current).toBe('Текст новости\n[[image:' + id + ']] Соединяем контакты');
  expect(busy).toHaveBeenLastCalledWith(false);
});
