// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { AiPracticeReview, practicePages } from '../../components/AiPracticeReview';
import { codePreviewDocument } from '../../ai/ai-code-preview';

describe('HTML practice submission and review', () => {
  it('extracts complete pages in order and ignores the rest of the answer', () => {
    expect(
      practicePages(
        'Первое предложение <html lang="ru">Факт</html>\nУточнение\n<HTML>Правка</HTML>\nИсточник',
      ),
    ).toEqual(['<html lang="ru">Факт</html>', '<HTML>Правка</HTML>']);
    expect(
      practicePages(
        '~~~html\n<main>План</main>\n~~~\nПример\n\x60\x60\x60html\r\n<section>Готово</section>\r\n\x60\x60\x60',
      ),
    ).toEqual(['<main>План</main>', '<section>Готово</section>']);
    expect(practicePages('<html>ещё печатаю')).toEqual([]);
    expect(practicePages('вот исходник без разметки')).toEqual([]);
  });

  it('previews selected versions only on demand without enabling scripts, external files or navigation', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const last =
      '<html><h1>Исправлено</h1><script>window.print()</script><img src="https://example.org/photo"><a href="https://example.org/">Сюда</a></html>';
    try {
      await act(async () =>
        root.render(
          createElement(AiPracticeReview, {
            text: '<html><h1>Проект</h1></html> Первый вариант. ' + last,
          }),
        ),
      );
      expect(host.querySelector('iframe')).toBeNull();
      const details = host.querySelector('details')!;
      await act(async () => {
        details.open = true;
        details.dispatchEvent(new Event('toggle'));
      });
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      const frame = host.querySelector('iframe')!;
      expect(frame.getAttribute('sandbox')).toBe('');
      expect(frame.getAttribute('srcdoc')).toBe(codePreviewDocument(last, false));
      expect(frame.srcdoc).toContain('Исправлено');
      expect(frame.srcdoc).not.toMatch(/window\.print|example\.org|<script/i);
      const select = host.querySelector('select')!;
      await act(async () => {
        select.value = '0';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(host.querySelector('iframe')!.srcdoc).toContain('Проект');
      expect(host.querySelector('iframe')!.srcdoc).not.toContain('Исправлено');
      const wide = host.querySelectorAll('button')[1]!;
      await act(async () => wide.click());
      expect(wide.getAttribute('aria-pressed')).toBe('true');
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  });
});
