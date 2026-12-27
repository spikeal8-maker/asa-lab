export const packageSuffix = '.asa-html.txt';
export const maxPackage = 8_000_000;
const maxSource = 1000000;
const decoder = new TextDecoder('utf-8', { fatal: true });
function invalid(): never {
  throw new Error('Проверьте файл. Нужен HTML до 1 МБ или ZIP до 5 МБ с index.html.');
}

// Inert UTF-8 envelope, always served as an access-checked text attachment.
export async function makeInteractive(file: File) {
  if (!file.size || file.size > 5000000 || !/\.(html?|zip)$/iu.test(file.name)) invalid();
  const zip = /\.zip$/iu.test(file.name);
  if (!zip && file.size > maxSource) throw new Error('Размер HTML до 1 МБ.');
  const bytes = await file.arrayBuffer();
  const source = zip
    ? await (await import('./interactive-zip')).bundleArchive(bytes, maxSource)
    : decoder.decode(bytes);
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
