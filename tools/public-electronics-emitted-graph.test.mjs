import process from 'node:process';
import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('./public-electronics-emitted-graph.mjs', import.meta.url));
const entry = 'src/projects-public/ElectronicsPublicationScene.tsx';

test('canonical Worker admission lists the exact Arduino clock, expression and text helpers', () => {
  const admission = JSON.parse(
    readFileSync(new URL('./public-electronics-worker-modules.json', import.meta.url), 'utf8'),
  );
  assert.equal(admission.format, 'asa-public-electronics-worker-admission-v1');
  assert.ok(admission.modules.includes('contexts/electronics/domain/arduino-clock-admission.ts'));
  assert.ok(admission.modules.includes('contexts/electronics/domain/arduino-stable-loop.ts'));
  assert.ok(admission.modules.includes('contexts/electronics/domain/arduino-program-runtime.ts'));
  assert.ok(admission.modules.includes('contexts/electronics/domain/arduino-expressions.ts'));
  assert.ok(admission.modules.includes('contexts/electronics/domain/arduino-text.ts'));
  assert.equal(new Set(admission.modules).size, admission.modules.length);
  for (const forbidden of [
    'apps/web/src/electronics/ArduinoCodePanel.tsx',
    'apps/web/src/electronics/ArduinoBlocksEditor.tsx',
    'apps/web/src/electronics/use-electronics-workbench.ts',
    'contexts/electronics/domain/unapproved-runtime.ts',
  ])
    assert.ok(!admission.modules.includes(forbidden));
});

test('browser and graph guard classify exact executable entries while allowing pure renderer primitives', () => {
  const rules = (url, name) => {
    const source = readFileSync(url, 'utf8');
    const array = source.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\n\\s*\\]);`))?.[1];
    assert.ok(array, `missing ${name} matcher fixture`);
    // The guard is a literal list of regexes; parse literals without executing
    // either source file or evaluating arbitrary test-source expressions.
    return array
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('/'))
      .map((line) => {
        const literal = line.replace(/,$/, '');
        const end = literal.lastIndexOf('/');
        assert.ok(end > 0);
        return new RegExp(literal.slice(1, end), literal.slice(end + 1));
      });
  };
  const graphRules = rules(
    new URL('./public-electronics-emitted-graph.mjs', import.meta.url),
    'forbidden',
  );
  const browserRules = rules(
    new URL('../e2e/public-project-electronics-viewer.spec.ts', import.meta.url),
    'forbiddenModules',
  );
  assert.deepEqual(
    Array.from(graphRules, (rule) => rule.toString()),
    Array.from(browserRules, (rule) => rule.toString()),
  );
  for (const [id, forbidden] of [
    ['apps/web/src/electronics/workbench-icons.tsx', false],
    ['apps/web/src/electronics/workbench-model.ts', false],
    ['apps/web/src/electronics/workbench-geometry.ts', false],
    ['apps/web/src/pages/SchematicEditor.tsx', true],
    ['apps/web/src/electronics/use-electronics-workbench.ts', true],
    ['apps/web/src/electronics/workbench-autosave.ts', true],
    ['apps/web/src/electronics/simulation.worker.ts', true],
    ['apps/web/src/electronics/ArduinoSerialMonitor.tsx', true],
    ['apps/web/src/electronics/use-piezo-audio.ts', true],
    ['contexts/electronics/domain/solver.ts', true],
    ['contexts/electronics/domain/models/capacitor-transient-model.ts', true],
  ])
    assert.equal(
      browserRules.some((rule) => rule.test(id)),
      forbidden,
      id,
    );
});

for (const corruption of [
  'worker-hash',
  'worker-revision',
  'worker-authoring',
  'worker-unknown-domain',
  'worker-unknown-clock',
  'worker-escaped-import',
]) {
  test(`rejects ${corruption} in separately emitted Worker evidence`, () => {
    const sample = fixture();
    try {
      const path = `apps/web/private-symbols/web-electronics-worker-rendered-modules-${sample.revision}.json`;
      const index = JSON.parse(readFileSync(resolve(sample.root, path), 'utf8'));
      const worker = index.assets['/assets/simulation.worker-abcdefgh.js'];
      if (corruption === 'worker-hash') worker.sha256 = '0'.repeat(64);
      if (corruption === 'worker-revision') index.revision = '0'.repeat(40);
      if (corruption === 'worker-authoring')
        worker.modules.push({
          id: 'apps/web/src/electronics/ArduinoCodePanel.tsx',
          renderedLength: 20,
        });
      if (corruption === 'worker-unknown-domain')
        worker.modules.push({
          id: 'contexts/electronics/domain/unapproved-runtime.ts',
          renderedLength: 20,
        });
      if (corruption === 'worker-unknown-clock')
        worker.modules.push({
          id: 'contexts/electronics/domain/arduino-clock-admission-extra.ts',
          renderedLength: 20,
        });
      if (corruption === 'worker-escaped-import') worker.imports.push('../escape.js');
      sample.write(path, index);
      const result = sample.run();
      assert.notEqual(result.status, 0);
      assert.equal(result.receipt.status, 'FAIL');
      assert.ok(result.receipt.error);
    } finally {
      rmSync(sample.root, { recursive: true, force: true });
    }
  });
}

function fixture(mutate = () => {}) {
  const root = mkdtempSync(resolve(tmpdir(), 'asa-rendered-evidence-'));
  const write = (path, value) => {
    const target = resolve(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  try {
    // A disposable local repository gives the CLI a real exact checkout revision.
    execFileSync('git', ['init', '--quiet'], { cwd: root });
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@isolated.test',
        'commit',
        '--quiet',
        '--allow-empty',
        '-m',
        'Synthetic graph fixture',
      ],
      { cwd: root },
    );
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
    const moduleId = resolve(root, 'apps/web/src/projects-public/ElectronicsPublicationScene.tsx');
    const bundle = {
      public: {
        type: 'chunk',
        fileName: 'assets/public-abcdefgh.js',
        code: 'export const publicPage=1;',
        imports: [],
        dynamicImports: [],
        modules: {
          [resolve(root, 'apps/web/src/projects-public/PublicProjectsSurface.tsx')]: {
            renderedLength: 25,
          },
        },
      },
      scene: {
        type: 'chunk',
        fileName: 'assets/scene-abcdefgh.js',
        code: 'export const scene = 1;',
        imports: ['assets/shared-abcdefgh.js'],
        dynamicImports: [],
        modules: { [moduleId]: { renderedLength: 23 } },
      },
      shared: {
        type: 'chunk',
        fileName: 'assets/shared-abcdefgh.js',
        code: 'export const helper = "assets/simulation.worker-abcdefgh.js";',
        imports: [],
        dynamicImports: [],
        modules: {
          [resolve(root, 'apps/web/src/modules/project-draft-storage.ts')]: { renderedLength: 24 },
          [resolve(root, 'apps/web/src/electronics/simulation-worker-client.ts')]: {
            renderedLength: 24,
          },
          [resolve(root, 'apps/web/src/electronics/use-electronics-workbench.ts')]: {
            renderedLength: 0,
          },
        },
      },
    };
    const manifest = {
      'src/projects-public/PublicProjectsSurface.tsx': {
        file: bundle.public.fileName,
        isDynamicEntry: true,
      },
      [entry]: { file: bundle.scene.fileName, isDynamicEntry: true, imports: ['_shared.js'] },
      '_shared.js': { file: bundle.shared.fileName },
    };
    const dynamicOwners = new Map();
    mutate({ bundle, manifest, root, revision, write, dynamicOwners });
    // Synthetic output fixtures exercise the checker CLI. Production evidence is
    // independently captured by the typed build-only plugin in vite.config.ts.
    const moduleChunks = new Map(
      Object.values(bundle).flatMap((chunk) =>
        Object.keys(chunk.modules).map((id) => [id, chunk.fileName]),
      ),
    );
    const name = (id) => relative(root, id).replaceAll('\\', '/');
    const assets = Object.fromEntries(
      Object.values(bundle).map((chunk) => [
        `/${chunk.fileName}`,
        {
          sha256: createHash('sha256').update(chunk.code).digest('hex'),
          bytes: Buffer.byteLength(chunk.code),
          imports: chunk.imports,
          dynamicImports: chunk.dynamicImports,
          dynamicImportOwners: Object.keys(chunk.modules).flatMap((importer) =>
            (dynamicOwners.get(importer) ?? []).map((target) => ({
              importer: name(importer),
              targetModule: name(target),
              targetFile: moduleChunks.get(target) ?? null,
            })),
          ),
          modules: Object.entries(chunk.modules)
            .filter(([, module]) => module.renderedLength > 0)
            .map(([id, module]) => ({ id: name(id), renderedLength: module.renderedLength })),
          zeroLengthModules: Object.entries(chunk.modules)
            .filter(([, module]) => module.renderedLength === 0)
            .map(([id]) => name(id)),
        },
      ]),
    );
    write(`apps/web/private-symbols/web-rendered-modules-${revision}.json`, {
      format: 'asa-web-rendered-modules-v1',
      revision,
      assets,
    });
    const workerCode = 'self.onmessage=()=>{};';
    write('apps/web/dist/assets/simulation.worker-abcdefgh.js', workerCode);
    write(`apps/web/private-symbols/web-electronics-worker-rendered-modules-${revision}.json`, {
      format: 'asa-web-rendered-modules-v1',
      revision,
      assets: {
        '/assets/simulation.worker-abcdefgh.js': {
          sha256: createHash('sha256').update(workerCode).digest('hex'),
          bytes: Buffer.byteLength(workerCode),
          imports: [],
          dynamicImports: [],
          modules: [
            {
              id: 'apps/web/src/electronics/simulation.worker.ts',
              renderedLength: workerCode.length,
            },
          ],
          zeroLengthModules: [],
          dynamicImportOwners: [],
        },
      },
    });
    for (const chunk of Object.values(bundle)) write(`apps/web/dist/${chunk.fileName}`, chunk.code);
    write('apps/web/dist/build-metadata.json', { revision, builtAt: 'fixture' });
    write('apps/web/dist/.vite/manifest.json', manifest);
    return {
      root,
      revision,
      write,
      run() {
        const result = spawnSync(process.execPath, [checker], {
          cwd: root,
          encoding: 'utf8',
          env: { ...process.env, ASA_BUILD_REVISION: revision },
        });
        const receipt = JSON.parse(
          readFileSync(
            resolve(root, 'reports/playwright/projects-publication/electronics-emitted-graph.json'),
            'utf8',
          ),
        );
        return { ...result, receipt };
      },
    };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

for (const name of [
  'valid graph',
  'stale revision',
  'script hash mismatch',
  'missing entry',
  'forbidden rendered module',
  'direct static solver',
  'viewer lazy worker',
  'viewer lazy solver',
  'unknown lazy worker',
  'unrelated router lazy worker',
  'App analytics lazy worker',
]) {
  test(name, () => {
    const sample = fixture(({ bundle, manifest, root, dynamicOwners }) => {
      if (name === 'missing entry') delete manifest[entry];
      if (name === 'forbidden rendered module')
        bundle.shared.modules[
          resolve(root, 'apps/web/src/electronics/use-electronics-workbench.ts')
        ].renderedLength = 12;
      if (/solver|worker/.test(name)) {
        const target = name.includes('solver')
          ? 'contexts/electronics/domain/solver.ts'
          : 'apps/web/src/electronics/simulation.worker.ts';
        const targetId = resolve(root, target);
        bundle.runtime = {
          type: 'chunk',
          fileName: 'assets/runtime-abcdefgh.js',
          code: 'export const runtime=1;',
          imports: [],
          dynamicImports: [],
          modules: { [targetId]: { renderedLength: 23 } },
        };
        manifest['_runtime.js'] = { file: bundle.runtime.fileName };
        if (name === 'direct static solver') {
          bundle.scene.imports.push(bundle.runtime.fileName);
          manifest[entry].imports.push('_runtime.js');
        } else {
          const unrelated = name === 'unrelated router lazy worker';
          const from = unrelated ? bundle.shared : bundle.scene;
          from.dynamicImports.push(bundle.runtime.fileName);
          const fromKey = unrelated ? '_shared.js' : entry;
          manifest[fromKey].dynamicImports = ['_runtime.js'];
          if (unrelated) {
            const app = resolve(root, 'apps/web/src/App.tsx');
            const route = resolve(root, 'apps/web/src/modules/ModuleEditorHost.tsx');
            bundle.shared.modules[app] = { renderedLength: 40 };
            bundle.runtime.modules[route] = { renderedLength: 21 };
            dynamicOwners.set(app, [route]);
          } else if (name === 'App analytics lazy worker') {
            // Analytics is auto-imported for public StudentSeat sessions. Its
            // downstream lazy runtime must remain inside the checked closure.
            const app = resolve(root, 'apps/web/src/App.tsx');
            const analytics = resolve(root, 'apps/web/src/analytics-runtime.ts');
            bundle.shared.modules[app] = { renderedLength: 40 };
            bundle.shared.dynamicImports.push('assets/analytics-abcdefgh.js');
            manifest['_shared.js'].dynamicImports = ['_analytics.js'];
            bundle.scene.dynamicImports = [];
            delete manifest[entry].dynamicImports;
            bundle.analytics = {
              type: 'chunk',
              fileName: 'assets/analytics-abcdefgh.js',
              code: 'export const analytics=1;',
              imports: [],
              dynamicImports: [bundle.runtime.fileName],
              modules: { [analytics]: { renderedLength: 25 } },
            };
            manifest['_analytics.js'] = {
              file: bundle.analytics.fileName,
              dynamicImports: ['_runtime.js'],
            };
            dynamicOwners.set(app, [analytics]);
            dynamicOwners.set(analytics, [targetId]);
          } else if (name !== 'unknown lazy worker')
            dynamicOwners.set(
              resolve(root, 'apps/web/src/projects-public/ElectronicsPublicationScene.tsx'),
              [targetId],
            );
        }
      }
    });
    try {
      if (name === 'stale revision')
        sample.write('apps/web/dist/build-metadata.json', { revision: '0'.repeat(40) });
      if (name === 'script hash mismatch')
        sample.write('apps/web/dist/assets/scene-abcdefgh.js', 'changed');
      const result = sample.run();
      const passes = name === 'valid graph' || name === 'unrelated router lazy worker';
      assert.equal(result.status, passes ? 0 : 1, result.stderr);
      assert.equal(result.receipt.status, passes ? 'PASS' : 'FAIL');
      if (name === 'valid graph') {
        assert.equal(result.receipt.chunks.length, 3);
        assert.equal(result.receipt.sharedHelpers.length, 1);
        assert.equal(result.receipt.violations.length, 0);
        assert.equal(
          result.receipt.chunks.find((chunk) => chunk.key === '_shared.js').zeroLengthModules
            .length,
          1,
        );
        assert.ok(!JSON.stringify(result.receipt).includes('export const'));
        assert.ok(!JSON.stringify(result.receipt).includes(sample.root));
      } else if (name === 'unrelated router lazy worker') {
        assert.equal(result.receipt.excludedOptionalEdges.length, 1);
        assert.equal(result.receipt.checkedPublicLazyEdges.length, 0);
        assert.equal(result.receipt.chunks.length, 3);
      } else {
        assert.match(
          result.receipt.error,
          {
            'stale revision': /revision mismatch/,
            'script hash mismatch': /hash mismatch/,
            'missing entry': /dynamic entry/,
            'forbidden rendered module': /forbidden executable/,
            'direct static solver': /forbidden executable/,
            'viewer lazy worker': /forbidden executable/,
            'viewer lazy solver': /forbidden executable/,
            'unknown lazy worker': /forbidden executable/,
            'App analytics lazy worker': /forbidden executable/,
          }[name],
        );
        if (name === 'App analytics lazy worker') {
          assert.equal(result.receipt.excludedOptionalEdges.length, 0);
          assert.equal(result.receipt.checkedPublicLazyEdges.length, 2);
          assert.ok(
            result.receipt.checkedPublicLazyEdges.some((edge) =>
              edge.owners.some(
                (owner) =>
                  owner.importer === 'apps/web/src/App.tsx' &&
                  owner.targetModule === 'apps/web/src/analytics-runtime.ts',
              ),
            ),
          );
        }
      }
    } finally {
      rmSync(sample.root, { recursive: true, force: true });
    }
  });
}
