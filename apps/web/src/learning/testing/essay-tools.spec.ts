// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { AiExcerpt } from '../../components/AiExcerpt';
import { SourceAnswer, SourceListing } from '../../components/SourceAnswer';
import { insertIndent, resolveTaskTool, sourceTokens } from '../essay-tools';
import { taskTemplates } from '../teacher-quick-issue';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../api-call', () => ({ call: get }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  get.mockReset();
  vi.unstubAllGlobals();
});

describe('tools for a written answer', () => {
  it('requires an explicit tool hint in the published instructions', () => {
    expect(taskTemplates.map((task) => resolveTaskTool(task.instructions))).toEqual([
      'python',
      'cpp',
      'robotics',
      'ai',
      'chess',
      'checkers',
      null,
    ]);
    expect(resolveTaskTool('Кто придумал Python?')).toBeNull();
    expect(resolveTaskTool('Инструмент ASA Lab · Случайный модуль')).toBeNull();
    expect(resolveTaskTool(null)).toBeNull();
  });

  it('preserves exact source text with escaped markup, comments, strings and line numbers', async () => {
    const source = 'if (a < 2) {\n  cout << "<b>text</b>"; // comment\n}';
    await act(async () =>
      root.render(createElement(SourceListing, { text: source, language: 'cpp' })),
    );
    const code = host.querySelector('[data-testid="submission-essay-text"]')!;
    expect(code.textContent).toBe(source);
    expect(code.querySelector('b')).toBeNull();
    expect(code.querySelector('.source-keyword')?.textContent).toBe('if');
    expect(code.querySelector('.source-comment')?.textContent).toBe('// comment');
    expect(host.querySelector('pre[aria-hidden]')?.textContent).toBe('1\n2\n3');
    const python = 'if x:\n  print("цвет #222") # комментарий';
    expect(
      sourceTokens(python, 'python')
        .map((token) => token.text)
        .join(''),
    ).toEqual(python);
    expect(sourceTokens('abc=123;'.repeat(5000), 'cpp').length).toBeLessThanOrEqual(5001);
  });

  it('keeps indentation on new lines without hijacking keyboard tab navigation', async () => {
    const onChange = vi.fn();
    const value = '  if True:';
    expect(insertIndent(value, value.length, 'python')).toBe('\n      ');
    await act(async () =>
      root.render(
        createElement(SourceAnswer, { language: 'python', value, disabled: false, onChange }),
      ),
    );
    const input = host.querySelector('textarea')!;
    input.setSelectionRange(value.length, value.length);
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
    });
    expect(onChange).toHaveBeenCalledWith(value + '\n      ');
    expect(
      input.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, key: 'Tab', cancelable: true }),
      ),
    ).toBe(true);
  });

  it('reads the selected seat only after opt-in and inserts only the highlighted excerpt', async () => {
    get
      .mockResolvedValueOnce({
        ok: true,
        data: {
          personal: false,
          items: [{ seatId: 's', classroomTitle: '7Б', displayName: 'Иван' }],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { items: [{ id: 'thread', title: 'Личный диалог' }] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          items: [
            { id: 'msg', role: 'assistant', content: 'секрет текст конец' },
            { id: 'other', role: 'user', content: 'не передавать' },
          ],
        },
      });
    const onChange = vi.fn();
    await act(async () =>
      root.render(createElement(AiExcerpt, { answer: 'Работа', disabled: false, onChange })),
    );
    expect(get).not.toHaveBeenCalled();
    await act(async () => host.querySelector('button')!.click());
    expect(get.mock.calls[0]?.[0]).toBe('/api/ai/scopes');
    const select = async (i: number, value: string) => {
      const field = host.querySelectorAll('select')[i]!;
      await act(async () => {
        field.value = value;
        field.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };
    await select(0, 's');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await select(1, 'thread');
    expect(get.mock.calls[1]?.[1]?.headers).toEqual({ 'x-asa-ai-seat': 's' });
    expect(get.mock.calls[2]?.[1]?.headers).toEqual({ 'x-asa-ai-seat': 's' });
    await select(2, 'msg');
    expect(onChange).not.toHaveBeenCalled();
    const text = host.querySelector('textarea')!;
    await act(async () => {
      text.focus();
      text.setSelectionRange(7, 12);
      text.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    expect(host.querySelector('.essay-ai-selection')?.textContent).toContain('текст');
    const insert = Array.from(host.querySelectorAll('button')).find(
      (button) => button.textContent === 'Вставить выделенное',
    )!;
    await act(async () => insert.click());
    expect(onChange).toHaveBeenCalledWith('Работа\n\nОтвет ИИ\nтекст');
    expect(get).toHaveBeenCalledTimes(3);
    expect(host.querySelector('textarea')).toBeNull();
  });
});
