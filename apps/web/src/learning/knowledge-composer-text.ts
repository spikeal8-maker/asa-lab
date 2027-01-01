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
    const source = storyVideoSource(external[1]!);
    return source ? { kind: 'embed', id: source.embed, caption: external[2] ?? '' } : null;
  }
  const match =
    /^\[\[(image|video|html):([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\]\](?: (.*))?$/u.exec(
      line.trim(),
    );
  return match ? { kind: match[1] as Medium, id: match[2]!, caption: match[3] ?? '' } : null;
}

// Courses keep their separate playback and progress protocol. Publications
// accept only these video IDs and rebuild each frame URL, never user HTML.
export function storyVideoSource(value: string) {
  const lesson = lessonVideoSource(value);
  if (lesson) return lesson;
  if (!/^https:\/\//i.test(value) || /[\s\\]/u.test(value) || value.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/^www\./u, '');
  if (['vk.com', 'm.vk.com', 'vk.ru', 'm.vk.ru', 'vkvideo.ru'].includes(host)) {
    const target = url.searchParams.get('z');
    const video = target && /^(video-?[1-9]\d{0,11}_[1-9]\d{0,11})(?:\/|$)/u.exec(target)?.[1];
    return video && url.searchParams.getAll('z').length === 1
      ? lessonVideoSource('https://vkvideo.ru/' + video)
      : null;
  }
  let id: string | undefined;
  if (host === 'youtu.be') id = /^\/([\w-]{11})\/?$/u.exec(url.pathname)?.[1];
  else if (host === 'youtube-nocookie.com')
    id = /^\/embed\/([\w-]{11})\/?$/u.exec(url.pathname)?.[1];
  else if (host === 'youtube.com' || host === 'm.youtube.com') {
    if (url.pathname === '/watch' && url.searchParams.getAll('v').length === 1)
      id = url.searchParams.get('v') ?? undefined;
    else id = /^\/(?:embed|shorts|live)\/([\w-]{11})\/?$/u.exec(url.pathname)?.[1];
  }
  if (!id || !/^[\w-]{11}$/u.test(id)) return null;
  return {
    provider: 'youtube' as const,
    id,
    embed: 'https://www.youtube-nocookie.com/embed/' + id + '?playsinline=1',
  };
}
// Accept the copied VK player as text at the input boundary only. Never
// parse it in a document (even an inert DOM can initiate network requests).
function vkPlayerCode(input: string) {
  const match = /^<iframe\b([^<>]+)>\s*<\/iframe>$/iu.exec(input);
  if (!match) return null;
  let attrs = match[1]!.trim(),
    src = '';
  const seen = new Set<string>();
  while (attrs) {
    const attr =
      /^(src|width|height|title|frameborder|scrolling|allowfullscreen|allow|loading|playsinline|webkitallowfullscreen|mozallowfullscreen)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?(?=\s|$)/iu.exec(
        attrs,
      );
    if (!attr) return null;
    const name = attr[1]!.toLowerCase();
    if (seen.has(name)) return null;
    seen.add(name);
    if (name === 'src') src = attr[2] ?? attr[3] ?? '';
    attrs = attrs.slice(attr[0].length).trimStart();
  }
  if (!/^https:\/\/(?:www\.)?(?:vkvideo\.ru|vk\.com|vk\.ru)\/video_ext\.php\?/iu.test(src))
    return null;
  return lessonVideoSource(src.replaceAll('&amp;', '&'));
}
export function storyVideo(value: string) {
  if (value.length > 4096) return null;
  const input = value.trim();
  const source = input.startsWith('<')
    ? vkPlayerCode(input)
    : storyVideoSource(input.replaceAll('&amp;', '&'));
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
