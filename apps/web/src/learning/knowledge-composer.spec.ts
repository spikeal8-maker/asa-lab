// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { electronicsStory } from './electronics-story';
import { KnowledgeComposer } from './KnowledgeComposer';
import { callouts, parseCallout, StoryCallout } from './knowledge-composer-callout';
import { parseDocument, printDocument, updateText, visible } from './knowledge-composer-model';
import {
  parseStoryMedia,
  readInline,
  safeStoryLink,
  storyVideo,
  writeInline,
} from './knowledge-composer-text';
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

async function fill(name: string, value: string) {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="' + name + '"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('round trips direct video links as approved player URLs only', () => {
  const video = storyVideo(' https://vk.com/video-12_987?autoplay=1 ');
  expect(video).toBe('[[embed:https://vkvideo.ru/video_ext.php?oid=-12&id=987]]');
  const rutube = storyVideo('https://rutube.ru/video/0123456789abcdef0123456789abcdef/');
  expect(rutube).toBe('[[embed:https://rutube.ru/play/embed/0123456789abcdef0123456789abcdef]]');
  const body = ['Начало', video + ' Видео', 'Продолжение', rutube].join('\n');
  const rows = parseDocument(body);
  expect(printDocument(rows)).toBe(body);
  expect(rows.filter((row) => row.kind === 'media')).toHaveLength(2);
  for (const other of [
    'http://vk.com/video-12_987',
    'https://vkvideo.ru.invalid/video-12_987',
    'https://rutube.ru/',
    'https://youtube.com/watch?v=M7lc1UVf-VE&v=abcdef01234',
    'https://youtu.be/M7lc1UVf-VE/other',
    'https://youtube.com.evil.invalid/watch?v=M7lc1UVf-VE',
    'https://fake@www.youtube.com/embed/M7lc1UVf-VE',
    'https://www.youtube-nocookie.com:8080/embed/M7lc1UVf-VE',
    'http://www.youtube.com/embed/M7lc1UVf-VE',
    'https://youtube.com/watch?v=wrong',
    'https://youtube.com/playlist?list=M7lc1UVf-VE',
    'https://vk.com/video?z=video-1_2&z=video-2_3',
    '<iframe>',
    'javascript:alert(1)',
  ]) {
    expect(storyVideo(other)).toBeNull();
    expect(parseStoryMedia('[[embed:' + other + ']]')).toBeNull();
  }
});

it('rebuilds links to one inline YouTube player and strips tracking, playlists and autoplay', () => {
  const clean = 'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE?playsinline=1';
  for (const link of [
    'https://m.youtube.com/watch?v=M7lc1UVf-VE&list=ignore&autoplay=1',
    'https://youtu.be/M7lc1UVf-VE?si=ignore',
    'https://www.youtube.com/shorts/M7lc1UVf-VE',
    'https://youtube.com/live/M7lc1UVf-VE',
    'https://www.youtube.com/embed/M7lc1UVf-VE?autoplay=1',
    clean,
  ]) {
    expect(storyVideo(link)).toBe('[[embed:' + clean + ']]');
    const text = storyVideo(link) + ' Смотрим опыт';
    expect(parseStoryMedia(text)).toEqual({ kind: 'embed', id: clean, caption: 'Смотрим опыт' });
    expect(printDocument(parseDocument(text))).toBe(text);
  }
  expect(storyVideo('https://vk.com/video?z=video-12_987%2Fplaylist&autoplay=1')).toBe(
    '[[embed:https://vkvideo.ru/video_ext.php?oid=-12&id=987]]',
  );
});

it('keeps private drafts free from player requests while changing a link and retains its caption', async () => {
  await mount('Первый абзац');
  await click('Видео');
  await fill('Ссылка на видео', 'https://example.org/');
  await click('Вставить видео');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('прямую ссылку');
  expect(current).toBe('Первый абзац');
  await fill('Ссылка на видео', 'https://vk.com/video-12_987');
  await click('Вставить видео');
  await fill('Подпись к вложению', 'Смотрим опыт');
  expect(host.querySelector('iframe')).toBeNull();
  expect(host.querySelector('.kd-video-note')?.textContent).toContain('VK Видео');
  await click('Изменить ссылку');
  await fill('Ссылка на видео', 'https://rutube.ru/video/0123456789abcdef0123456789abcdef/');
  await click('Обновить ссылку');
  expect(current).toBe(
    'Первый абзац\n[[embed:https://rutube.ru/play/embed/0123456789abcdef0123456789abcdef]] Смотрим опыт',
  );
  expect(host.querySelector('iframe')).toBeNull();
  expect(host.querySelector('.kd-video-note')?.textContent).toContain('RUTUBE');
  await click('Изменить ссылку');
  await fill('Ссылка на видео', 'https://youtu.be/M7lc1UVf-VE');
  await click('Обновить ссылку');
  expect(host.querySelector('iframe')).toBeNull();
  expect(host.querySelector('.kd-video-note')?.textContent).toContain('YouTube');
  expect(current).toContain('?playsinline=1]] Смотрим опыт');
});

it('inserts a batch at the caret in order and preserves completed uploads when a later file fails', async () => {
  const nextId = id.slice(0, -1) + '2';
  const upload = vi
    .spyOn(desk, 'uploadKnowledgeMedia')
    .mockResolvedValueOnce(id)
    .mockResolvedValueOnce(nextId)
    .mockRejectedValueOnce(new Error('Ошибка загрузки'));
  await mount('ПерваяВторая');
  const field = host.querySelector<HTMLElement>('.kc-text')!;
  document.getSelection()!.collapse(field.firstChild, 6);
  const picker = host.querySelector<HTMLInputElement>('input[accept*="image/png"]')!;
  expect(picker.multiple).toBe(true);
  expect(host.querySelector<HTMLInputElement>('input[accept*="video/mp4"]')?.multiple).toBe(true);
  Object.defineProperty(picker, 'files', {
    value: ['a', 'b', 'c'].map((name) => new File(['test'], name + '.png')),
  });
  await act(async () => {
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(current).toBe('Первая\n[[image:' + id + ']]\n[[image:' + nextId + ']]\nВторая');
  expect(upload.mock.calls.map(([, file]) => file.name)).toEqual(['a.png', 'b.png', 'c.png']);
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Добавлено 2 из 3.');
  expect(busy.mock.calls).toEqual([[true], [false]]);
  await click('Отменить действие');
  expect(current).toBe('ПерваяВторая');
});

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

it('round trips the four illustrated callouts without reinterpreting legacy or unknown markers', () => {
  const prose =
    'Обычный текст\n> Цитата\n[[aside:other]] Старый тег\n[[aside:tip]]без пробела\n[[lamp]]';
  expect(printDocument(parseDocument(prose))).toBe(prose);
  for (const [kind, label] of Object.entries(callouts)) {
    const body = '[[aside:' + kind + ']] **Текст** [ссылка](https://example.org) <script>';
    expect(printDocument(parseDocument(body))).toBe(body);
    const callout = parseCallout(body)!;
    expect(callout.kind).toBe(kind);
    const result = renderToStaticMarkup(
      createElement(StoryCallout, {
        kind: callout.kind,
        children: createElement(StoryText, { text: callout.text }),
      }),
    );
    expect(result).toContain('aria-label="' + label + '"');
    expect(result).toContain('<svg');
    expect(result).toContain('<strong>Текст</strong>');
    expect(result).toContain('href="https://example.org"');
    expect(result).toContain('&lt;script&gt;');
  }
  for (const line of prose.split('\n')) expect(parseCallout(line)).toBeNull();
});

it('wraps a selection, changes the callout style, undoes it and resumes normal text with Enter', async () => {
  await mount('Первый. **Опыт**. Продолжение');
  const field = host.querySelector<HTMLElement>('.kc-text')!;
  const range = document.createRange();
  range.selectNodeContents(field.querySelector('span')!);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  await click('Врезка');
  await click('Пример');
  expect(current).toBe('Первый. \n[[aside:example]] **Опыт**\n. Продолжение');
  expect(host.querySelector('.kd-callout .kc-text')?.textContent).toBe('Опыт');
  expect(host.querySelector('.kd-callout svg')).toBeTruthy();
  await click('Врезка');
  await click('Важно');
  expect(current).toContain('[[aside:important]] **Опыт**');
  await click('Отменить действие');
  expect(current).toContain('[[aside:example]] **Опыт**');
  const tip = host.querySelector<HTMLElement>('.kd-callout .kc-text')!;
  await act(async () => {
    tip.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  });
  expect(host.querySelectorAll('.kd-callout')).toHaveLength(1);
  expect(host.querySelector('.kc-block.is-active .kc-text')?.getAttribute('aria-label')).toBe(
    'Текст',
  );
});

it('keeps interactive HTML inert until the reader chooses to open it', async () => {
  await mount('[[html:' + id + ']] Электроника');
  expect(host.querySelector('iframe')).toBeNull();
  expect(host.textContent).toContain('Запустить упражнение');
});

it('packages a scripted HTML file and gives only the isolated runner the responsive document', async () => {
  const source =
    '<!doctype html><canvas width="640" height="240"></canvas><script>let n=0;function draw(){document.querySelector("canvas").getContext("2d").fillRect(n++,0,1,16);if(n<640) requestAnimationFrame(draw)}draw();</script>';
  // jsdom's File currently lacks arrayBuffer/text. Exercise the file bytes
  // via FileReader so that the test also checks the actual upload envelope.
  const bytes = (blob: Blob) =>
    new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(blob);
    });
  const file = new File([source], 'анимация.html', { type: 'text/html' });
  Object.defineProperty(file, 'arrayBuffer', { value: () => bytes(file) });
  const upload = vi.spyOn(desk, 'uploadKnowledgeMedia').mockResolvedValue(id);
  await mount();
  const picker = host.querySelector<HTMLInputElement>('input[accept*=".html"]')!;
  Object.defineProperty(picker, 'files', { value: [file] });
  await act(async () => {
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce());
  });
  const [kind, packed] = upload.mock.calls[0]!;
  expect(kind).toBe('html');
  expect(packed.type).toBe('text/plain');
  expect(current).toBe('[[html:' + id + ']]');
  const body = new TextDecoder().decode(await bytes(packed));
  expect(JSON.parse(body)).toEqual({ format: 'asa-interactive-v1', source });
  const load = vi
    .fn()
    .mockResolvedValue(new Response(body, { headers: { 'content-type': 'text/plain' } }));
  vi.stubGlobal('fetch', load);
  await click('Запустить упражнение');
  expect(load).toHaveBeenCalledWith(
    '/api/knowledge-desk/media/' + id,
    expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }),
  );
  expect(host.querySelector('script,canvas')).toBeNull();
  const frame = host.querySelector('iframe')!;
  expect(frame.getAttribute('src')).toBe('/api/learning/activities/interactive-frame/runner');
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  const target = frame.contentWindow!;
  const deliver = vi.spyOn(target, 'postMessage').mockImplementation(() => {});
  async function message(kind: string, value: unknown, origin = 'null', sender: Window = target) {
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', { source: sender, origin, data: { lesson: 1, kind, value } }),
      );
    });
  }
  await message('ready', null, 'https://outside.invalid');
  await message('ready', null, 'null', window);
  expect(deliver).not.toHaveBeenCalled();
  await message('ready', null);
  const doc = deliver.mock.calls[0]?.[0].exercise;
  expect(doc).toContain(source);
  expect(doc).toContain("connect-src 'none'");
  expect(doc).toContain("frame-src 'none'");
  expect(doc).toContain('ResizeObserver');
  await message('height', 455);
  expect(frame.style.height).toBe('455px');
  await message('height', 616, 'null', window);
  expect(frame.style.height).toBe('455px');
  await message('height', 10000);
  expect(frame.style.height).toBe('1400px');
  await click('Закрыть');
  expect(host.querySelector('iframe')).toBeNull();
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

it('imports only the validated VK URL from the player sharing dialog', () => {
  const url =
    'https://vkvideo.ru/video_ext.php?oid=-13919&amp;id=456239042&amp;hash=abcde12345&amp;hd=2&amp;autoplay=1';
  const frame =
    '<iframe src="' +
    url +
    '" width="853" height="480" allow="autoplay; encrypted-media; fullscreen; picture-in-picture; screen-wake-lock;" frameborder="0" allowfullscreen></iframe>';
  const canonical =
    '[[embed:https://vkvideo.ru/video_ext.php?oid=-13919&id=456239042&hash=abcde12345]]';
  expect(storyVideo(frame)).toBe(canonical);
  expect(storyVideo(url)).toBe(canonical);
  for (const invalid of [
    frame + frame,
    frame.replace('src=', 'srcdoc='),
    frame.replace('src=', 'src="x" src='),
    frame.replace('hd=2', 'id=1'),
    frame.replace('vkvideo.ru', 'vkvideo.ru.example.org'),
    frame.replace('width=', 'onload='),
    frame.replace('src=', 'data-src='),
  ])
    expect(storyVideo(invalid)).toBeNull();
});
