/* global URL, document, console,PointerEvent,requestAnimationFrame,performance */
// Local Chromium regression, no server or database. Report timing without a
// machine-dependent pass threshold; assert routing, focus and shared contacts.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { chromium } from '@playwright/test';
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite'))('esbuild');
const catalog = await readFile(
  'apps/web/public/assets/electronics/component-database/catalog.json',
  'utf8',
);
const css = (
  await Promise.all(
    ['workbench', 'workbench-mobile-properties', 'workbench-responsive'].map((name) =>
      readFile('apps/web/src/electronics/' + name + '.css', 'utf8'),
    ),
  )
).join('\n');
const src = `
import {createRoot} from 'react-dom/client';
import {api} from './src/api';
import {SchematicEditor} from './src/pages/SchematicEditor';
import {configureProductionLibrary} from './src/electronics/production-manifest-adapter';
import {addComponentToDocument} from './src/electronics/workbench-document';
configureProductionLibrary(${catalog});
const blank={schemaVersion:4,components:[],connections:[],simulation:{running:false,maxIterations:24},viewport:{x:0,y:0,zoom:1}};
const circuit=addComponentToDocument(blank,'breadboard-'+location.hash.slice(1),{x:600,y:350},'board').document;
api.me=async()=>({ok:true,status:200,data:{authenticated:true,user:{id:'owner',displayName:'Owner'}}});
api.openProject=async id=>({ok:true,status:200,data:{project:{id,moduleKey:'electronics',title:'Макетка',scope:'personal',classroomId:null,status:'active'},draft:{projectId:id,document:circuit,revision:1,updatedAt:''},versions:[],result:null}});
api.saveDraft=async(id,document)=>({ok:true,status:200,data:{draft:{projectId:id,document,revision:2,updatedAt:''},result:null}});
createRoot(document.getElementById('app')).render(<SchematicEditor projectId="board" user={{id:'owner',email:'',displayName:'Owner'}} onBack={()=>{}}/>);
`;
const ui = (
  await build({
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
    alias: Object.fromEntries(
      ['/timed-state', '/rendering', '/simulation', '/engine', ''].map((s) => [
        '@asa-lab/electronics' + s,
        resolve('contexts/electronics/' + (s.slice(1) || 'index') + '.ts'),
      ]),
    ),
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env': '{}',
      'import.meta.url': '"https://board.invalid/fixture.js"',
    },
    stdin: { resolveDir: resolve('apps/web'), loader: 'tsx', contents: src },
  })
).outputFiles[0].text;
const browser = await chromium.launch();
try {
  for (const width of [390, 1440])
    for (const [size, count] of [
      ['small', 170],
      ['medium', 420],
      ['large', 882],
    ]) {
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        hasTouch: width === 390,
      });
      try {
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.route('**/*', async (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path.startsWith('/assets/') || path === '/asa-lab-mark.svg') {
            const file = resolve('apps/web/public', '.' + path);
            if (!file.startsWith(resolve('apps/web/public') + sep)) return route.abort();
            return route.fulfill({ path: file });
          }
          if (path.startsWith('/api/')) return route.fulfill({ json: {} });
          return route.fulfill({
            contentType: 'text/html',
            body:
              '<!doctype html><meta charset="utf-8"><style>body{margin:0}' +
              css +
              '</style><div id="app"></div>',
          });
        });
        await page.goto('https://board.invalid/#' + size);
        await page.addScriptTag({ content: ui });
        const holes = page.locator('.workbench-breadboard-hole-hit');
        await holes
          .first()
          .waitFor({ state: 'attached', timeout: 5000 })
          .catch(async (e) => {
            console.error(errors, await page.locator('body').innerText());
            throw e;
          });
        assert.equal(await holes.count(), count);
        await page.waitForTimeout(300);
        assert.equal(await page.locator('.arduino-code-panel').count(), 0);
        const result = await page.evaluate(async () => {
          const frame = () => new Promise((r) => requestAnimationFrame(r));
          const holes = [...document.querySelectorAll('.workbench-breadboard-hole-hit')];
          const times = [];
          for (let i = 0; i < 48; i++) {
            const hit = holes[(i * 7) % holes.length];
            const start = performance.now();
            hit.dispatchEvent(
              new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }),
            );
            await frame();
            times.push(performance.now() - start);
            const actual = document.querySelectorAll('.workbench-breadboard-net-ring').length;
            if (actual !== holes.filter((h) => h.dataset.groupId === hit.dataset.groupId).length)
              throw Error('Incorrect electrical group');
          }
          times.sort((a, b) => a - b);
          return {
            median: Math.round(times[24]),
            p95: Math.round(times[45]),
            width: document.documentElement.scrollWidth,
          };
        });
        assert.equal(result.width, width);
        const first = page.locator('[data-terminal-id="A1"]');
        await first.focus();
        await page.waitForFunction(
          () => document.querySelectorAll('.workbench-breadboard-net-ring').length === 5,
          null,
          { timeout: 3000 },
        );
        await first.press('Enter');
        await first.evaluate((node) => node.blur());
        await page.waitForFunction(
          () => document.querySelectorAll('.workbench-breadboard-net-ring').length === 5,
        );
        await page.locator('[data-terminal-id="A2"]').press('Enter');
        await page
          .locator('[data-testid="wire-segment"]')
          .first()
          .waitFor({ state: 'attached', timeout: 3000 });
        assert.deepEqual(errors, []);
        console.log(width, size, result);
      } finally {
        await page.close();
      }
    }
} finally {
  await browser.close();
}
