import { callouts, calloutMarker, isCallout, parseCallout } from './knowledge-composer-callout';
import {
  parseStoryMedia,
  numberPrefix,
  readInline,
  type Mark,
  type Run,
  writeInline,
} from './knowledge-composer-text';

export const styles = {
  text: 'Текст',
  h2: 'Заголовок',
  h3: 'Подзаголовок',
  quote: 'Цитата',
  bullet: 'Список',
  number: 'Нумерация',
  ...callouts,
};
export type TextStyle = keyof typeof styles;
type Kind = TextStyle | 'rule' | 'table' | 'media' | 'lamp';
export interface Block {
  key: number;
  kind: Kind;
  value: string;
}
let nextKey = 0;
export function block(kind: Kind = 'text', value = ''): Block {
  return { key: ++nextKey, kind, value };
}
export function isText(row: Block): row is Block & { kind: TextStyle } {
  return Object.hasOwn(styles, row.kind);
}
const prefixes = { text: '', h2: '## ', h3: '### ', quote: '> ', bullet: '- ' };
export function parseDocument(body: string) {
  const blocks: Block[] = [];
  let ordinal = 1;
  for (const line of body.split(/\r?\n/u)) {
    const trimmed = line.trim();
    const number = numberPrefix(line, ordinal);
    ordinal = number ? ordinal + 1 : 1;
    const prefix = number ?? /^(## |### |> |- )/u.exec(line)?.[0];
    const previous = blocks.at(-1);
    const callout = parseCallout(line);
    if (callout) {
      blocks.push(block(callout.kind, callout.text));
      continue;
    }
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length > 1) {
      if (previous?.kind === 'table') previous.value += '\n' + line;
      else blocks.push(block('table', line));
    } else if (parseStoryMedia(line)) blocks.push(block('media', line));
    else if (trimmed === '[[lamp]]') blocks.push(block('lamp', line));
    else if (trimmed === '---') blocks.push(block('rule', line));
    else if (prefix) {
      const match = Object.entries(prefixes).find(([, value]) => value === prefix);
      blocks.push(block(match ? (match[0] as TextStyle) : 'number', line.slice(prefix.length)));
    } else blocks.push(block('text', line));
  }
  return blocks;
}

export function printDocument(blocks: Block[]) {
  let order = 0;
  return blocks
    .map((row, index) => {
      if (row.kind === 'number') return ++order + '. ' + row.value;
      order = 0;
      if (isCallout(row.kind)) return row.value.trim() ? calloutMarker(row.kind) + row.value : '';
      if (row.kind === 'table' && blocks[index - 1]?.kind === 'table') return '\n' + row.value;
      return (isText(row) ? prefixes[row.kind] : '') + row.value;
    })
    .join('\n');
}

export type Cursor = { start: number; end: number };
export function cursor(start = 0, end = start): Cursor {
  return { start, end };
}

export function visible(value: string) {
  return readInline(value)
    .map((run) => run.text)
    .join('');
}
export function sliceRuns(value: string, start: number, end = Infinity) {
  let at = 0;
  const result: Run[] = [];
  for (const run of readInline(value)) {
    const left = Math.max(0, start - at);
    const right = Math.min(end - at, run.text.length);
    if (right > left) result.push({ ...run, text: run.text.slice(left, right) });
    at += run.text.length;
    if (at >= end) break;
  }
  return result;
}

export function replaceRuns(value: string, { start, end }: Cursor, runs: Run[]) {
  return writeInline([...sliceRuns(value, 0, start), ...runs, ...sliceRuns(value, end)]);
}

export function toggleMark(current: Mark, toggle: Mark): Mark {
  if (current === toggle || !toggle) return '';
  if (current === '***') return toggle === '**' ? '*' : toggle === '*' ? '**' : toggle;
  if ((current === '*' && toggle === '**') || (current === '**' && toggle === '*')) return '***';
  return toggle;
}

// Browser input is always consumed as plain text. Retain the styles surrounding
// the changed range without trusting pasted DOM or requesting an HTML snapshot.
export function updateText(value: string, next: string, at: number, forced?: Mark) {
  const old = visible(value);
  let start = 0;
  while (start < at && start < old.length && old[start] === next[start]) start++;
  let end = old.length;
  let right = next.length;
  while (right > at && end > start && next[right - 1] === old[end - 1]) {
    end--;
    right--;
  }
  const adjacent = sliceRuns(
    value,
    Math.max(0, start - (start === end && start > 0 ? 1 : 0)),
    start + 1,
  )[0];
  const text = next.slice(start, right);
  const mark = forced ?? adjacent?.mark ?? '';
  const withinLink =
    adjacent?.url && (start !== end || sliceRuns(value, start, start + 1)[0]?.url === adjacent.url);
  const run = withinLink && forced === undefined ? { ...adjacent, text } : { mark, text };
  return replaceRuns(value, { start, end }, [run]);
}
