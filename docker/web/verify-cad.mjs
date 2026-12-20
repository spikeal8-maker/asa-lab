import { readdir, readFile, stat, writeFile } from 'node:fs/promises';

// Read exactly the payload that will be copied to /srv/cad. Keep the public
// manifest, shell and both lazy entry points in the same atomic web release.
const revision = process.argv[2];
if (!/^[0-9a-f]{40}$/.test(revision)) throw Error('Missing ASA-CAD source revision');
const dir = 'dist/asa/';
const manifest = JSON.parse(await readFile('release/manifest.json', 'utf8'));
if (
  manifest.product !== 'ASA-CAD' ||
  manifest.cadDocumentSchemaVersion !== 4 ||
  manifest.mountPath !== '/cad' ||
  manifest.editorRoute !== '/cad/projects/:projectId' ||
  manifest.host?.asaLabProjectCore !== true
)
  throw Error('Incompatible ASA-CAD release');

const raw = await readFile(dir + 'index.html', 'utf8');
const html = raw.replace(/<base\s+href=["']\/["']\s*\/?\s*>/i, '<base href="/cad/">');
const scripts = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map((m) => m[1]);
if (raw === html || !scripts.length) throw Error('Invalid ASA-CAD entry point');
for (const name of ['choose-editor.js', 'preview.js', ...scripts]) {
  if (!/^[a-z0-9_.-]+\.js$/i.test(name)) throw Error('Invalid ASA-CAD script path');
  const file = await stat(dir + name);
  if (!file.isFile() || !file.size) throw Error('Missing ASA-CAD script ' + name);
}
const wasm = await readdir(dir + 'wasm');
for (const kernel of ['opencascade.full.', 'planegcs.']) {
  const name = wasm.find((file) => file.startsWith(kernel) && file.endsWith('.wasm'));
  if (!name || !(await stat(dir + 'wasm/' + name)).size) throw Error('Missing kernel ' + kernel);
}
await writeFile(dir + 'index.html', html);
await writeFile(
  dir + 'asa-cad-release.json',
  JSON.stringify({ ...manifest, sourceRevision: revision }),
);
