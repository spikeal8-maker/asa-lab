// Preserve the existing SafeTaskBlock paragraph contract (12,000 UTF-16 units).
// Only a complete HTML fence occupies a page block. Inline markup stays plain text.
const OPEN = '```html\n';
const CLOSE = '\n```';
export const MAX_TASK_HTML = 12_000 - OPEN.length - CLOSE.length;

export function taskHtmlText(source: string): string {
  return OPEN + source + CLOSE;
}

export function taskHtmlSource(text: string): string | null {
  if (text.length < OPEN.length + CLOSE.length || !text.startsWith(OPEN) || !text.endsWith(CLOSE))
    return null;
  return text.slice(OPEN.length, -CLOSE.length);
}

// Remote images stay explicit links. ASA only embeds locally stored images.
export function isTaskImageLink(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      /\.(?:jpe?g|png|webp)$/i.test(url.pathname)
    );
  } catch {
    return false;
  }
}
