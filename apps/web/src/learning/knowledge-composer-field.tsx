import { useLayoutEffect, useRef } from 'react';
import { cursor, type Cursor, styles, type TextStyle } from './knowledge-composer-model';
import { readInline } from './knowledge-composer-text';

function positionIn(node: HTMLElement, target: Node, offset: number) {
  const part = document.createRange();
  part.selectNodeContents(node);
  part.setEnd(target, offset);
  return part.toString().length;
}

export function dropPosition(row: HTMLElement, x: number, y: number) {
  const field = row.querySelector<HTMLElement>('.kc-text');
  const point = document.caretPositionFromPoint?.(x, y);
  if (field && point && field.contains(point.offsetNode))
    return positionIn(field, point.offsetNode, point.offset);
  // Browsers without pointer-to-caret support still insert at the chosen row.
  return Infinity;
}

export function selectionIn(node: HTMLElement): Cursor | null {
  const selection = document.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!node.contains(range.startContainer) || !node.contains(range.endContainer)) return null;
  return cursor(
    positionIn(node, range.startContainer, range.startOffset),
    positionIn(node, range.endContainer, range.endOffset),
  );
}

function point(node: HTMLElement, offset: number): [Node, number] {
  const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let current = walk.nextNode();
  while (current) {
    const length = current.textContent?.length ?? 0;
    if (offset <= length) return [current, offset];
    offset -= length;
    current = walk.nextNode();
  }
  return [node, node.childNodes.length];
}

export function focusAt(node: HTMLElement, { start, end }: Cursor) {
  node.focus();
  const range = document.createRange();
  range.setStart(...point(node, start));
  range.setEnd(...point(node, end));
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export function TextField({
  style,
  value,
  disabled,
  placeholder,
  onInput,
  onSplit,
}: {
  style: TextStyle;
  value: string;
  disabled: boolean;
  placeholder: string;
  onInput: (text: string, at: number) => void;
  onSplit: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const split = useRef(onSplit);
  const composing = useRef(false);
  useLayoutEffect(() => {
    split.current = onSplit;
  });
  useLayoutEffect(() => {
    const field = ref.current!;
    const before = (e: InputEvent) => {
      if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
        e.preventDefault();
        split.current();
      }
    };
    field.addEventListener('beforeinput', before);
    return () => field.removeEventListener('beforeinput', before);
  }, []);
  useLayoutEffect(() => {
    const field = ref.current!;
    const range = selectionIn(field);
    const runs = readInline(value);
    // Keep the native caret during plain typing. Marked spans belong to this
    // element alone, so React never reconciles nodes modified by the browser.
    if (
      !field.firstElementChild &&
      field.textContent === value &&
      !runs.some((r) => r.mark || r.url)
    )
      return;
    field.replaceChildren(
      ...runs.map(({ text, mark, url }) => {
        if (!mark && !url) return document.createTextNode(text);
        const span = document.createElement('span');
        span.dataset.mark = url ? 'link' : mark;
        span.textContent = text;
        return span;
      }),
    );
    if (range && field === document.activeElement) focusAt(field, range);
  }, [value]);

  const changed = (field: HTMLElement) => {
    const next = field.textContent?.replaceAll('\u00a0', ' ') ?? '';
    onInput(next, selectionIn(field)?.end ?? next.length);
  };

  return (
    <div
      ref={ref}
      className="kc-text"
      data-style={style}
      data-placeholder={placeholder}
      role="textbox"
      aria-label={styles[style]}
      aria-multiline="true"
      aria-readonly={disabled}
      contentEditable={disabled ? false : 'plaintext-only'}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={(e) => {
        composing.current = false;
        changed(e.currentTarget);
      }}
      onInput={(e) => {
        if (!composing.current) changed(e.currentTarget);
      }}
    />
  );
}

export function TableField({ value, update }: { value: string; update: (next: string) => void }) {
  const grid = value.split('\n').map((line) => line.trim().slice(1, -1).split('|'));
  const width = grid.reduce((n, line) => Math.max(n, line.length), 0);
  function commit() {
    update(grid.map((cells) => '|' + cells.join('|') + '|').join('\n'));
  }
  return (
    <div className="kc-grid">
      <div className="kc-scroll">
        <table aria-label="Таблица публикации">
          <tbody>
            {grid.map((cells, r) => (
              <tr key={r}>
                {cells.map((text, c) => (
                  <td key={c}>
                    <input
                      aria-label={'Строка ' + (r + 1) + ', столбец ' + (c + 1)}
                      placeholder={r === 0 ? 'Заголовок' : 'Значение'}
                      value={text}
                      onChange={(e) => {
                        cells[c] = e.target.value.replaceAll('|', '│');
                        commit();
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        e.preventDefault();
                        const row = e.currentTarget.closest('tr')?.nextElementSibling;
                        row?.querySelectorAll('input')[c]?.focus();
                      }}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="kc-tools">
        <button
          type="button"
          disabled={grid.length >= 100}
          onClick={() => {
            grid.push(Array<string>(width).fill(''));
            commit();
          }}
        >
          + Строка
        </button>
        <button
          type="button"
          disabled={width >= 12}
          onClick={() => {
            grid.forEach((c) => c.push(''));
            commit();
          }}
        >
          + Столбец
        </button>
        <button
          type="button"
          disabled={grid.length < 2}
          onClick={() => {
            grid.pop();
            commit();
          }}
        >
          − Строка
        </button>
        <button
          type="button"
          disabled={grid.some((c) => c.length < 2)}
          onClick={() => {
            grid.forEach((c) => c.pop());
            commit();
          }}
        >
          − Столбец
        </button>
      </div>
    </div>
  );
}
