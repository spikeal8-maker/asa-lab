import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const script = join(root, 'docker/web/verify-cad.mjs');
const revision = 'd'.repeat(40);
const manifest = {
  product: 'ASA-CAD',
  cadDocumentSchemaVersion: 4,
  mountPath: '/cad',
  editorRoute: '/cad/projects/:projectId',
  host: { asaLabProjectCore: true },
};
let cwd: string;
const output = (file: string) => join(cwd, 'dist/asa', file);
function writeManifest(value: unknown) {
  writeFileSync(join(cwd, 'release/manifest.json'), JSON.stringify(value));
}
function prepare() {
  execFileSync(process.execPath, [script, revision], { cwd, stdio: 'pipe' });
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'asa-cad-release-'));
  mkdirSync(join(cwd, 'release'));
  mkdirSync(output('wasm'), { recursive: true });
  writeManifest(manifest);
  writeFileSync(output('index.html'), '<base href="/"><script src="main.a1b2.js"></script>');
  for (const name of ['main.a1b2.js', 'preview.js', 'choose-editor.js']) {
    writeFileSync(output(name), 'void 0;');
  }
  for (const name of ['opencascade.full', 'planegcs']) {
    writeFileSync(output('wasm/' + name + '.12345678.wasm'), 'kernel');
  }
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

it('serves the hosted editor, its preview and the matching source identity from web', () => {
  prepare();
  expect(readFileSync(output('index.html'), 'utf8')).toContain('<base href="/cad/">');
  expect(JSON.parse(readFileSync(output('asa-cad-release.json'), 'utf8'))).toEqual({
    ...manifest,
    sourceRevision: revision,
  });
});

it('refuses an editor with an incompatible document version', () => {
  writeManifest({ ...manifest, cadDocumentSchemaVersion: 5 });
  expect(prepare).toThrow(/Incompatible ASA-CAD release/);
});

it.each(['choose-editor.js', 'preview.js', 'main.a1b2.js', 'wasm/planegcs.12345678.wasm'])(
  'refuses an empty runtime file %s',
  (file) => {
    writeFileSync(output(file), '');
    expect(prepare).toThrow(/Missing (ASA-CAD script|kernel)/);
  },
);
