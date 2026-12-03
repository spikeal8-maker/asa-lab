import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { approvedPinnedScratchLicense } from '../dependency-license-choice.mjs';

test('only the pinned parser and explicit MIT choice for JSZip are approved', () => {
  assert.equal(
    approvedPinnedScratchLicense('AGPL-3.0-only', {
      name: 'scratch-parser',
      versions: ['6.0.1'],
    }),
    true,
  );
  assert.equal(
    approvedPinnedScratchLicense('(MIT OR GPL-3.0-or-later)', {
      name: 'jszip',
      versions: ['3.10.2'],
    }),
    true,
  );
  for (const entry of [
    null,
    {},
    { name: '__proto__', versions: ['6.0.1'] },
    { name: 'another-package', versions: ['6.0.1'] },
    { name: 'scratch-parser', versions: ['6.0.2'] },
    { name: 'scratch-parser', versions: ['6.0.1', '6.0.2'] },
    { name: 'scratch-parser', versions: [] },
    { name: 'scratch-parser', versions: '6.0.1' },
  ])
    assert.equal(approvedPinnedScratchLicense('AGPL-3.0-only', entry), false);
  assert.equal(
    approvedPinnedScratchLicense('GPL-3.0-or-later', {
      name: 'jszip',
      versions: ['3.10.2'],
    }),
    false,
  );
  assert.equal(
    approvedPinnedScratchLicense('unknown', {
      name: 'scratch-parser',
      versions: ['6.0.1'],
    }),
    false,
  );
});

test('dependency gate accepts the exact Sharp license expression and rejects other expressions', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'asa-license-gate-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // Supply fixed pnpm responses while exercising the actual gate and its exit codes.
  if (process.platform === 'win32') {
    writeFileSync(join(cwd, 'corepack.cmd'), '@type "%~2.json"\r\n');
  } else {
    writeFileSync(join(cwd, 'corepack'), '#!/bin/sh\ncat "$2.json"\n', { mode: 0o755 });
  }
  const script = fileURLToPath(new URL('../dependency-inventory.mjs', import.meta.url));
  const runGate = (licenses) => {
    const entry = { name: '@img/sharp-win32-x64', versions: ['0.35.5'] };
    const inventory = Object.fromEntries(licenses.map((license) => [license, [entry]]));
    writeFileSync(join(cwd, 'licenses.json'), JSON.stringify(inventory));
    return spawnSync(process.execPath, [script], {
      cwd,
      env: { ...process.env, PATH: [cwd, process.env.PATH].join(delimiter) },
      encoding: 'utf8',
    });
  };
  const sharp = 'Apache-2.0 AND LGPL-3.0-or-later';
  writeFileSync(join(cwd, 'audit.json'), JSON.stringify({ metadata: { vulnerabilities: {} } }));
  const allowed = runGate([sharp]);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(allowed.stdout, /security:dependencies PASS/);

  const rejectedExpressions = [
    'Apache-2.0 AND LicenseRef-unknown',
    'Apache-2.0 OR LGPL-3.0-or-later',
    'Apache-2.0 WITH LLVM-exception',
    'Apache-2.0 AND',
  ];
  const rejected = runGate(rejectedExpressions);
  assert.equal(rejected.status, 1, rejected.stderr);
  for (const license of rejectedExpressions) {
    assert.ok(rejected.stderr.includes(`license not in allowlist -> ${license}:`), rejected.stderr);
  }

  writeFileSync(
    join(cwd, 'audit.json'),
    JSON.stringify({
      metadata: { vulnerabilities: { high: 1 } },
      advisories: {
        fixture: { id: 'fixture', severity: 'high', module_name: '@img/sharp-win32-x64' },
      },
    }),
  );
  const vulnerable = runGate([sharp]);
  assert.equal(vulnerable.status, 1, vulnerable.stderr);
  assert.match(vulnerable.stderr, /FAIL: high advisory fixture/);
});
