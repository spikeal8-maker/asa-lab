import type { DefaultTreeAdapterMap } from 'parse5';

export const packageSuffix = '.asa-html.txt';
export const maxPackage = 8_000_000;
const maxSource = 1000000;
const decoder = new TextDecoder('utf-8', { fatal: true });
function invalid(): never {
  throw new Error(
    'Проверьте архив. Нужен один index.html, локальные JS, CSS и картинки PNG, JPEG или WebP. До 64 файлов и 5 МБ после распаковки.',
  );
}
function checkPath(path: string) {
  if (
    !path ||
    path.length > 240 ||
    /[:\\?#\p{Cc}]/u.test(path) ||
    path.split('/').some((s) => !s || s === '..' || s === '.')
  )
    invalid();
}
// Read only the bounded local data. No archive member is ever extracted to disk.
async function archive(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const u16 = (i: number) => view.getUint16(i, true);
  const u32 = (i: number) => view.getUint32(i, true);
  let end = buffer.byteLength - 22;
  while (end >= 0 && end >= buffer.byteLength - 65557 && u32(end) !== 0x06054b50) end--;
  if (
    end < 0 ||
    u32(end) !== 0x06054b50 ||
    u16(end + 4) ||
    u16(end + 6) ||
    end + 22 + u16(end + 20) !== buffer.byteLength
  )
    invalid();
  const count = u16(end + 10);
  let pos = u32(end + 16),
    budget = 5000000;
  if (!count || count > 64 || pos + u32(end + 12) !== end) invalid();
  const files = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    if (u32(pos) !== 0x02014b50 || u16(pos + 8) & 1) invalid();
    const method = u16(pos + 10),
      compressed = u32(pos + 20),
      size = u32(pos + 24),
      nameLength = u16(pos + 28),
      offset = u32(pos + 42);
    const path = decoder.decode(new Uint8Array(buffer, pos + 46, nameLength));
    const crc = u32(pos + 16);
    pos += 46 + nameLength + u16(pos + 30) + u16(pos + 32);
    if (
      pos > end ||
      u32(offset) !== 0x04034b50 ||
      u16(offset + 8) !== method ||
      ![0, 8].includes(method)
    )
      invalid();
    if (path.endsWith('/') && size === 0) continue;
    checkPath(path);
    if (files.has(path) || size > budget || !/\.(html?|js|css|png|jpe?g|webp)$/iu.test(path))
      invalid();
    budget -= size;
    const start = offset + 30 + u16(offset + 26) + u16(offset + 28);
    if (start + compressed > u32(end + 16) || (!method && size !== compressed)) invalid();
    const data = buffer.slice(start, start + compressed);
    let result = new Uint8Array(data);
    if (method === 8) {
      const reader = new Blob([data])
        .stream()
        .pipeThrough(new DecompressionStream('deflate-raw'))
        .getReader();
      result = new Uint8Array(size);
      let at = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (at + value.length > size) invalid();
          result.set(value, at);
          at += value.length;
        }
      } finally {
        await reader.cancel();
      }
      if (at !== size) invalid();
    }
    let checksum = -1;
    for (const byte of result) {
      checksum ^= byte;
      for (let bit = 0; bit < 8; bit++)
        checksum = (checksum >>> 1) ^ (checksum & 1 ? 0xedb88320 : 0);
    }
    if (~checksum >>> 0 !== crc) invalid();
    files.set(path, result);
  }
  return files;
}
function inlineAsset(path: string, bytes: Uint8Array) {
  const mime = /\.png$/iu.test(path)
    ? 'png'
    : /\.jpe?g$/iu.test(path)
      ? 'jpeg'
      : /\.webp$/iu.test(path)
        ? 'webp'
        : '';
  if (
    !mime ||
    !(mime === 'png'
      ? bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71
      : mime === 'jpeg'
        ? bytes[0] === 255 && bytes[1] === 216
        : String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP')
  )
    invalid();
  let data = '';
  for (let i = 0; i < bytes.length; i += 16384)
    data += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return 'data:image/' + mime + ';base64,' + btoa(data);
}
async function bundle(files: Map<string, Uint8Array>) {
  const { parse, serialize } = await import('parse5');
  const pages = [...files.keys()].filter((k) => /\.html?$/iu.test(k));
  if (pages.length !== 1 || !/(^|\/)index\.html?$/iu.test(pages[0]!)) invalid();
  const entry = pages[0]!;
  if (files.get(entry)!.length > maxSource) invalid();
  const doc = parse(decoder.decode(files.get(entry)));
  let left = 5500000;
  function load(path: string, from: string, image = false) {
    const url = new URL(path, 'https://lesson.invalid/' + from);
    if (url.origin !== 'https://lesson.invalid' || path.startsWith('/') || path.includes(':'))
      invalid();
    const key = decodeURIComponent(url.pathname.slice(1));
    const file = files.get(key);
    if (!file || (left -= file.length) < 0) invalid();
    return { key, text: image ? inlineAsset(key, file) : decoder.decode(file) };
  }
  const css = (value: string, from: string) =>
    value.replace(
      /url\(\s*(['"]?)([^'")]+)\1\s*\)/giu,
      (all: string, _quote: string, url: string) =>
        /^(data:|#)/iu.test(url) ? all : 'url("' + load(url, from, true).text + '")',
    );
  type Node = DefaultTreeAdapterMap['node'];
  function visit(node: Node, depth: number) {
    if (depth > 96) invalid();
    if ('tagName' in node) {
      const get = (name: string) => node.attrs.find((a) => a.name === name);
      const src = get('src'),
        href = get('href'),
        style = get('style');
      if (style) style.value = css(style.value, entry);
      if (src && node.tagName === 'img' && !src.value.startsWith('data:'))
        src.value = load(src.value, entry, true).text;
      if (src && node.tagName === 'script') {
        const script = load(src.value, entry);
        if (!/\.js$/iu.test(script.key)) invalid();
        node.attrs = node.attrs.filter((a) => a.name !== 'src');
        node.childNodes = [
          {
            nodeName: '#text',
            parentNode: node,
            value: script.text.replace(/<\/script/giu, '<\\/script'),
          },
        ];
      } else if (href && node.tagName === 'link' && get('rel')?.value === 'stylesheet') {
        const sheet = load(href.value, entry);
        if (!/\.css$/iu.test(sheet.key)) invalid();
        node.nodeName = node.tagName = 'style';
        node.attrs = [];
        node.childNodes = [
          {
            nodeName: '#text',
            parentNode: node,
            value: css(sheet.text, sheet.key).replace(/</gu, '\\3c '),
          },
        ];
      } else if (node.tagName === 'style')
        for (const c of node.childNodes) if ('value' in c) c.value = css(c.value, entry);
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child, depth + 1);
  }
  visit(doc, 0);
  return serialize(doc);
}
// Inert UTF-8 envelope, always served as an access-checked text attachment.
export async function makeInteractive(file: File) {
  if (!file.size || file.size > 5000000 || !/\.(html?|zip)$/iu.test(file.name)) invalid();
  const zip = /\.zip$/iu.test(file.name);
  if (!zip && file.size > maxSource) throw new Error('Размер HTML до 1 МБ.');
  const bytes = await file.arrayBuffer();
  const source = zip ? await bundle(await archive(bytes)) : decoder.decode(bytes);
  if (!source.trim() || source.includes('\0'))
    throw new Error('Нужна страница HTML в кодировке UTF-8.');
  const packed = new File(
    [JSON.stringify({ format: 'asa-interactive-v1', source })],
    file.name.replace(/\.[^.]+$/u, '').slice(0, 120) + packageSuffix,
    { type: 'text/plain' },
  );
  if (packed.size > maxPackage) invalid();
  return packed;
}
export async function unpackInteractive(file: Blob) {
  if (file.size > maxPackage) invalid();
  const data = JSON.parse(await file.text());
  if (
    data?.format !== 'asa-interactive-v1' ||
    typeof data.source !== 'string' ||
    !data.source.trim()
  )
    invalid();
  return data.source as string;
}
