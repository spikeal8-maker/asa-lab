import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { TaskBlocks } from '../../components/TaskBlocks';

describe('plain-text task block renderer', () => {
  it('preserves order, escapes markup and allows only safe link targets', () => {
    const html = renderToStaticMarkup(
      createElement(TaskBlocks, {
        blocks: [
          { type: 'heading', text: 'First' },
          { type: 'paragraph', text: '<script>alert(1)</script>' },
          { type: 'list', items: ['One', 'Two'] },
          { type: 'callout', text: 'Notice' },
          { type: 'link', text: 'Read', href: 'https://example.org/' },
          { type: 'link', text: 'Unsafe', href: 'javascript:alert(1)' },
        ],
      }),
    );
    expect(html.indexOf('First')).toBeLessThan(html.indexOf('&lt;script&gt;'));
    expect(html.indexOf('One')).toBeLessThan(html.indexOf('Notice'));
    expect(html.indexOf('Notice')).toBeLessThan(html.indexOf('Read'));
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('rel="noopener noreferrer"');
  });
});

it('keeps authorised review links for matching pins only', () => {
  const hash = 'a'.repeat(64),
    id = 'b'.repeat(36);
  const base = '/api/gallery/knowledge/' + id + '/versions/' + id + '/pins/' + id + '/';
  const image = base + 'image/' + hash + '?review=1',
    file = base + 'file/' + hash + '?review=1';
  const html = renderToStaticMarkup(
    createElement(TaskBlocks, {
      blocks: [
        { type: 'image', src: image, contentHash: hash, alt: 'Схема' },
        { type: 'file', src: file, contentHash: hash, name: 'Урок.mp4' },
      ],
    }),
  );
  expect(html).toContain(image);
  expect(html).toContain(file);
  expect(html).not.toContain('/api/assignments/');
  for (const src of [
    image + '1',
    file,
    image.replace(hash, 'c'.repeat(64)),
    image.replace('gallery/knowledge', 'catalogue/courses'),
  ]) {
    expect(
      renderToStaticMarkup(
        createElement(TaskBlocks, {
          blocks: [{ type: 'image', src, contentHash: hash, alt: 'Схема' }],
        }),
      ),
    ).toContain('/api/assignments/task-images/');
  }
});
