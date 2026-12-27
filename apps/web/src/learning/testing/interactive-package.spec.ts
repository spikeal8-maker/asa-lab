import { describe, it, expect } from 'vitest';
import { strToU8, zipSync } from 'three/addons/libs/fflate.module.js';
import { makeInteractive, unpackInteractive } from '../interactive-package';
import { lessonDocument } from '../interactive-document';

function archive(contents: Record<string, string>) {
  const data = zipSync(
    Object.fromEntries(Object.entries(contents).map(([name, value]) => [name, strToU8(value)])),
    { level: 0 },
  );
  return new File([new Uint8Array(data)], 'Урок.zip');
}
describe('interactive lessons', () => {
  it('imports a standalone file beyond the static paragraph limit and keeps it inert in transport', async () => {
    const source = '<button>Задание</button><script>ASA.complete(5)</script>' + ' '.repeat(13000);
    const file = await makeInteractive(new File([source], 'Лаборатория.html'));
    expect(file.type).toBe('text/plain');
    expect(file.name).toBe('Лаборатория.asa-html.txt');
    expect(await unpackInteractive(file)).toEqual(source);
  });
  it('assembles relative stylesheet and script files without a server path', async () => {
    const file = await makeInteractive(
      archive({
        'work/index.html':
          '<link rel="stylesheet" href="style.css"><script src="logic.js"></script>',
        'work/style.css': 'button { color: red }',
        'work/logic.js': 'ASA.complete(7)',
      }),
    );
    const html = await unpackInteractive(file);
    expect(html).toContain('<script>ASA.complete(7)</script>');
    expect(html).toContain('<style>button { color: red }</style>');
  });
  it('rejects ambiguous, missing, unsafe and oversized resources', async () => {
    for (const contents of [
      { 'index.html': '<img src="missing.png">' },
      { 'index.html': '<p>A</p>', '../bad.js': 'hello' },
      { 'index.html': 'one', 'other.html': 'two' },
      { 'index.html': '<img src="a.svg">', 'a.svg': '<svg/>' },
      { 'index.html': '<script src="https://example.test/a.js"></script>' },
      { 'index.html': 'a'.repeat(1000001) },
    ] as Record<string, string>[])
      await expect(makeInteractive(archive(contents))).rejects.toThrow();
  });
  it('confines the lesson and serialized progress to an opaque, network-restricted child', () => {
    const html = lessonDocument(
      '</iframe><script>ASA.complete(42)</script>',
      JSON.stringify({ progress: '</script><img src="bad">' }),
    );
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain('allow-same-origin');
    expect(html).not.toContain('<script>ASA.complete(42)');
    expect(html).not.toContain('<img src="bad">');
    expect(html).toContain("frame-src 'none'");
    expect(html).toContain("connect-src 'none'");
  });
});
