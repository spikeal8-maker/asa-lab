import { lessonVideoSource } from './lesson-video';

export type Medium = 'image' | 'video' | 'html';

// The editor emits consecutive ordinals starting with 1. Treat dates and
// other existing numbered prose literally, even immediately after a list.
export function numberPrefix(line: string, ordinal: number) {
  const prefix = ordinal + '. ';
  return line.startsWith(prefix) ? prefix : undefined;
}
export interface Embed {
  kind: Medium | 'embed';
  id: string;
  caption: string;
}

export function parseStoryMedia(line: string): Embed | null {
  const external = /^\[\[embed:([^\]\s]{1,2000})\]\](?: (.*))?$/u.exec(line.trim());
  if (external) {
    const source = lessonVideoSource(external[1]!);
    return source ? { kind: 'embed', id: source.embed, caption: external[2] ?? '' } : null;
  }
  const match =
    /^\[\[(image|video|html):([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\]\](?: (.*))?$/u.exec(
      line.trim(),
    );
  return match ? { kind: match[1] as Medium, id: match[2]!, caption: match[3] ?? '' } : null;
}
export function storyVideo(value: string) {
  const source = lessonVideoSource(value.trim());
  return source ? '[[embed:' + source.embed + ']]' : null;
}

export type Mark = '' | '*' | '**' | '***' | '\u0060';
export type Run = { text: string; mark: Mark; url?: string };

export function safeStoryLink(url: string) {
  if (!/^https:\/\/[^\s()\\]{1,2048}$/iu.test(url)) return false;
  try {
    const link = new URL(url);
    return link.protocol === 'https:' && !!link.hostname && !link.username && !link.password;
  } catch {
    return false;
  }
}

// Flat, bounded delimiters keep literal text and unsupported markup intact.
// The reader and the editor never interpret an author's text as HTML.
export function readInline(text: string): Run[] {
  const runs: Run[] = [];
  let start = 0;
  for (const match of text.matchAll(
    /\\([\\*\x60[])|\[([^\]\n]{1,160})\]\((https:\/\/[^\s()]{1,2048})\)|(\*{1,3}|\x60)((?:\\[\\*\x60[]|[^\x60*\\\n])+)\4/giu,
  )) {
    if (match[3] && !safeStoryLink(match[3])) continue;
    if (match[4] === '*' && /^\s.*\s$/u.test(match[5]!)) continue;
    if (match.index! > start) runs.push({ text: text.slice(start, match.index), mark: '' });
    if (match[1]) runs.push({ text: match[1], mark: '' });
    else if (match[3]) runs.push({ text: match[2]!, url: match[3], mark: '' });
    else runs.push({ text: match[5]!.replace(/\\([\\*\x60[])/gu, '$1'), mark: match[4] as Mark });
    start = match.index! + match[0].length;
  }
  if (start < text.length) runs.push({ text: text.slice(start), mark: '' });
  return runs;
}

export function writeInline(runs: Run[]) {
  const result: Run[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const prev = result.at(-1);
    if (prev && prev.mark === run.mark && prev.url === run.url) prev.text += run.text;
    else result.push({ ...run });
  }
  return result
    .map(({ text, mark, url }) =>
      url ? '[' + text + '](' + url + ')' : mark + text.replace(/[\\*\x60[]/gu, '\\$&') + mark,
    )
    .join('');
}
