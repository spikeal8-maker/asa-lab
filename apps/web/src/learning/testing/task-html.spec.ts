// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LessonBlocks } from '../../components/LessonBlocks';
import { TaskBlocks } from '../../components/TaskBlocks';
import { isTaskImageLink, MAX_TASK_HTML, taskHtmlSource, taskHtmlText } from '../task-html';

const reactTestGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
reactTestGlobal.IS_REACT_ACT_ENVIRONMENT = true;

describe('HTML paragraphs', () => {
  it('retains the exact source within the paragraph limit; plain text is never inferred as HTML', () => {
    for (const source of [
      '',
      ' <h1>Урок</h1>\r\n',
      'вложенное ``` ограждение',
      'я'.repeat(MAX_TASK_HTML),
    ])
      expect(taskHtmlSource(taskHtmlText(source))).toBe(source);
    expect(taskHtmlText('я'.repeat(MAX_TASK_HTML)).length).toBe(12_000);
    for (const text of [
      '<h1>Урок</h1>',
      '```html\n```',
      '```html\n<b>Нет конца</b>',
      taskHtmlText('Пример') + ' текст',
    ])
      expect(taskHtmlSource(text)).toBeNull();
  });
});

describe('student and author media', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it.each(['lesson', 'task'])(
    'renders only static HTML in the sandboxed %s view and shows inert source',
    async (kind) => {
      const source = [
        '<style>h1{color:teal}</style><h1 onclick="parent.print()">Заголовок</h1>',
        '<img src="https://outside.test/pixel.png">',
        '<script>parent.print()</script><iframe src="https://outside.test/"></iframe>',
        '<a href="https://outside.test/">Текст</a><meta http-equiv="refresh" content="0;url=/">',
      ].join('');
      const block = { type: 'paragraph' as const, id: 'test', text: taskHtmlText(source) };
      await act(async () => {
        root.render(
          kind === 'lesson'
            ? createElement(LessonBlocks, { blocks: [block] })
            : createElement(TaskBlocks, { blocks: [block] }),
        );
      });
      await act(async () => vi.dynamicImportSettled());
      const frame = host.querySelector('iframe')!;
      expect(frame.getAttribute('sandbox')).toBe('');
      expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
      expect(frame.hasAttribute('src')).toBe(false);
      expect(frame.srcdoc).toContain('<h1>Заголовок</h1>');
      expect(frame.srcdoc).toContain('h1{color:teal}');
      expect(frame.srcdoc).not.toMatch(
        /<script|outside\.test|parent\.print|onclick|<iframe|refresh/i,
      );
      for (const directive of [
        'default-src',
        'script-src',
        'img-src',
        'connect-src',
        'frame-src',
        'form-action',
      ])
        expect(frame.srcdoc).toContain(directive + " 'none'");
      await act(async () => host.querySelector('button')!.click());
      expect(host.querySelector('pre code')?.textContent).toBe(source);
      expect(host.querySelector('script,iframe,img,h1')).toBeNull();
    },
  );

  it.each(['essay', 'file'])(
    'keeps the exact %s run URL for its image and MP4 player, rejecting a mismatched digest',
    async (kind) => {
      const hash = 'a'.repeat(64);
      const base = `/api/learning/${kind}/runs/11111111-1111-4111-8111-111111111111/media`;
      const image = {
        type: 'image' as const,
        contentHash: hash,
        alt: 'Схема',
        src: base + '/image/' + hash,
      };
      const video = {
        type: 'file' as const,
        contentHash: hash,
        name: 'Урок.mp4',
        src: base + '/file/' + hash,
      };
      await act(async () => root.render(createElement(TaskBlocks, { blocks: [image, video] })));
      expect(host.querySelector('img')?.getAttribute('src')).toBe(image.src);
      expect(host.querySelector('video')?.getAttribute('src')).toBe(video.src);
      await act(async () =>
        root.render(
          createElement(TaskBlocks, {
            blocks: [
              { ...image, src: base + '/image/' + 'b'.repeat(64) },
              { ...video, src: image.src },
            ],
          }),
        ),
      );
      expect(host.querySelector('img')?.getAttribute('src')).toBe(
        '/api/assignments/task-images/' + hash,
      );
      expect(host.querySelector('video')?.getAttribute('src')).toBe(
        '/api/assignments/task-files/' + hash,
      );
    },
  );

  it('never auto-fetches remote images', async () => {
    const href = 'https://example.org/photo.JPG?size=large';
    expect(isTaskImageLink(href)).toBe(true);
    expect(isTaskImageLink('https://example.org/photo.JPG.html')).toBe(false);
    expect(isTaskImageLink('http://example.org/photo.png')).toBe(false);
    expect(isTaskImageLink('https://user@example.org/photo.png')).toBe(false);
    await act(async () =>
      root.render(createElement(TaskBlocks, { blocks: [{ type: 'link', href, text: 'Образец' }] })),
    );
    expect(host.querySelector('img,iframe')).toBeNull();
    expect(host.querySelector('a')?.href).toBe(href);
    expect(host.querySelector('a')?.getAttribute('rel')).toBe('noopener noreferrer');
  });
});
