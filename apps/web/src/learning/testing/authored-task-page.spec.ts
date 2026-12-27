// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SafeTaskBlock } from '../../api';
import { AuthoredTaskBlocksEditor } from '../../components/AuthoredTaskBlocksEditor';
import { MAX_TASK_HTML, taskHtmlText } from '../task-html';

const testGlobals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
type Props = ComponentProps<typeof AuthoredTaskBlocksEditor>;
let root: Root;
let host: HTMLDivElement;
let blocks: SafeTaskBlock[];
let settings: Partial<Props>;
const image = vi.fn();
const upload = vi.fn();

function render() {
  root.render(
    createElement(AuthoredTaskBlocksEditor, {
      blocks,
      disabled: false,
      instructions: null,
      onChange: (next) => {
        blocks = next;
        render();
      },
      onImageUpload: image,
      onFileUpload: upload,
      imageUrl: (hash) => '/image/' + hash,
      fileUrl: (hash) => '/file/' + hash,
      ...settings,
    }),
  );
}

function button(label: string) {
  const found = [...host.querySelectorAll('button')].find(
    (item) => item.textContent === label || item.getAttribute('aria-label') === label,
  );
  if (!found) throw new Error('Отсутствует кнопка ' + label);
  return found;
}

function click(label: string) {
  act(() => button(label).click());
}

function field(label: string) {
  const element = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[aria-label="${label}"]`,
  );
  if (!element) throw new Error('Отсутствует поле ' + label);
  return element;
}
function input(label: string, text: string) {
  const element = field(label);
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set?.call(
      element,
      text,
    );
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function attach(label: string, file: File) {
  const element = field(label);
  await act(async () => {
    Object.defineProperty(element, 'files', { value: [file], configurable: true });
    element.dispatchEvent(new Event('change', { bubbles: true }));
    if (label.startsWith('Импорт')) await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

beforeEach(() => {
  testGlobals.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  blocks = [];
  settings = {};
  act(render);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  delete testGlobals.IS_REACT_ACT_ENVIRONMENT;
});

describe('Вёрстка страницы задания', () => {
  it('показывает основные инструменты, дополнительные в меню и позволяет менять порядок без мыши', () => {
    expect(
      [...host.querySelectorAll('[aria-label="Добавить блок"] button')].map((x) => x.textContent),
    ).toEqual(
      expect.arrayContaining(['Текст', 'Изображение', 'Видео', 'Файл', '+ Добавить содержимое']),
    );
    expect(host.querySelector('[role=menu]')).toBeNull();
    click('Текст');
    input('Текст блока 1', 'Найти среднее значение');
    click('+ Добавить содержимое');
    expect([...host.querySelectorAll('[role=menuitem]')].map((x) => x.textContent)).toEqual(
      expect.arrayContaining([
        'Заголовок',
        'Список',
        'Примечание',
        'Ссылка на сайт или видео',
        'HTML',
      ]),
    );
    click('Заголовок');
    expect(document.activeElement).toBe(field('Текст блока 2'));
    input('Текст блока 2', 'Эксперимент');
    click('Поднять блок 2');
    expect(blocks).toEqual([
      { type: 'heading', text: 'Эксперимент' },
      { type: 'paragraph', text: 'Найти среднее значение' },
    ]);
    click('Удалить блок 2');
    click('+ Добавить содержимое');
    click('Ссылка на сайт или видео');
    input('Адрес блока 2', 'https://example.com/model.png');
    input('Текст блока 2', 'Схема');
    expect(blocks[1]).toEqual({
      type: 'link',
      href: 'https://example.com/model.png',
      text: 'Схема',
    });
    expect(host.textContent).toContain('в новой вкладке');
  });

  it('сохраняет исходник HTML и не вставляет его разметку в документ преподавателя', async () => {
    click('+ Добавить содержимое');
    click('HTML');
    const source = '<h1>Заголовок</h1><script>throw Error()</script>';
    input('HTML-код блока 1', source);
    expect(blocks[0]).toEqual({ type: 'paragraph', text: taskHtmlText(source) });
    expect(host.querySelector('h1,script')).toBeNull();
    await attach('Импорт HTML блока 1', new File(['<p>Сопротивление</p>'], 'lab.HTM'));
    expect(field('HTML-код блока 1').value).toBe('<p>Сопротивление</p>');
    await attach('Импорт HTML блока 1', new File(['a'.repeat(MAX_TASK_HTML + 1)], 'large.html'));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Разделите код');
    expect(field('HTML-код блока 1').value).toBe('<p>Сопротивление</p>');
  });

  it('показывает плеер для RUTUBE и VK, обычную ссылку не превращает во фрейм', () => {
    click('Видео');
    const href = 'https://rutube.ru/video/' + 'a'.repeat(32) + '/';
    input('Адрес блока 1', href);
    input('Текст блока 1', 'Сборка макета');
    expect(blocks).toEqual([{ type: 'link', href, text: 'Сборка макета' }]);
    expect(host.textContent).toContain('Открыть плеер RUTUBE');
    input('Адрес блока 1', 'https://vkvideo.ru/video-123_456');
    expect(host.textContent).toContain('Открыть плеер VK Видео');
    input('Адрес блока 1', 'https://example.com/video-123_456');
    expect(host.querySelector('iframe,.lesson-video-start')).toBeNull();
  });

  it('выбор MP4 не создаёт пустую ссылку, сохраняет существующий файл и предлагает заменить явно', async () => {
    click('Видео');
    const file = new File(['video'], 'процесс.mp4', { type: 'video/mp4' });
    await attach('Загрузить видео MP4', file);
    expect(upload).toHaveBeenCalledWith(file);
    expect(blocks).toEqual([]);
    blocks = [{ type: 'file', contentHash: 'a'.repeat(64), name: file.name }];
    act(render);
    expect(host.querySelector('video')?.getAttribute('src')).toBe('/file/' + 'a'.repeat(64));
    expect(button('Файл').disabled).toBe(false);
    click('Видео');
    expect(host.querySelector('[aria-label="Загрузить видео MP4"]')?.hasAttribute('multiple')).toBe(
      true,
    );
    await attach('Заменить файл блока 1', new File(['data'], 'data.pdf'));
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload).toHaveBeenLastCalledWith(expect.any(File), 0);
  });

  it('учитывает ожидающее изображение и вводный текст в лимите страницы', async () => {
    const file = new File(['image'], 'image.png', { type: 'image/png' });
    await attach('Файл блока изображения', file);
    expect(image).toHaveBeenCalledWith(file);
    const remove = vi.fn();
    settings = {
      instructions: 'Инструкция',
      pendingMedia: [{ role: 'image', name: file.name, file }],
      onRemovePendingMedia: remove,
    };
    blocks = Array.from({ length: 30 }, () => ({ type: 'paragraph', text: 'Текст' }));
    act(render);
    expect(button('+ Добавить содержимое').disabled).toBe(true);
    expect(button('Текст').disabled).toBe(true);
    expect(host.textContent).toContain('image.png · ожидает сохранения');
    click('Убрать');
    expect(remove).toHaveBeenCalledWith('image', 0);
  });

  it('вставляет снимок из буфера и добавляет перетащенную страницу HTML без замены других блоков', async () => {
    const imageFile = new File(['png'], 'screen.png', { type: 'image/png' });
    const editor = host.querySelector('fieldset')!;
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [imageFile] } });
    act(() => {
      editor.dispatchEvent(paste);
    });
    expect(paste.defaultPrevented).toBe(true);
    expect(image).toHaveBeenCalledWith(imageFile);
    click('Текст');
    input('Текст блока 1', 'Читаем');
    const code = '<h2>Диаграмма</h2>';
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', {
      value: { files: [new File([code], 'схема.html')] },
    });
    await act(async () => {
      editor.dispatchEvent(drop);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(drop.defaultPrevented).toBe(true);
    expect(blocks).toEqual([
      { type: 'paragraph', text: 'Читаем' },
      { type: 'paragraph', text: taskHtmlText(code) },
    ]);
  });
});
