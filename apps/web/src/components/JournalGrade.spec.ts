import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { GradeMark } from './JournalGrade';

it('provides a distinct drawing and a text alternative for every symbolic grade', () => {
  for (const preset of ['smileys', 'symbols'] as const) {
    const values = [1, 2, 3, 4, 5].map((value) => {
      const rendered = renderToStaticMarkup(createElement(GradeMark, { preset, value }));
      expect(rendered).toContain('data-grade-kind="' + preset + '"');
      expect(rendered).toContain('уровень ' + value + ' из 5');
      return rendered.match(/<path d="([^"]+)"/g)?.join(' ');
    });
    expect(new Set(values).size).toBe(5);
  }
});
it('keeps compact icons inside their labelled cells without duplicating text outside the scroll area', () => {
  for (const preset of ['smileys', 'symbols'] as const) {
    const compact = renderToStaticMarkup(
      createElement(GradeMark, { preset, value: 3, compact: true }),
    );
    expect(compact).toContain('data-grade-level="3"');
    expect(compact).not.toContain('sr-only');
  }
});
it('keeps zero, withdrawals and unknown scales distinct', () => {
  expect(renderToStaticMarkup(createElement(GradeMark, { preset: 'five', value: 0 }))).toBe('0');
  expect(renderToStaticMarkup(createElement(GradeMark, { preset: 'symbols', value: null }))).toBe(
    'Отозвана',
  );
  expect(renderToStaticMarkup(createElement(GradeMark, { preset: undefined, value: 4 }))).toBe(
    'Шкала недоступна',
  );
});
