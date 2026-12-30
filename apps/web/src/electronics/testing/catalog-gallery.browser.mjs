/* global URL, window, document, console, process, innerWidth */
// From repository root: node apps/web/src/electronics/testing/catalog-gallery.browser.mjs
// Use <output-directory> --clips for live recordings.
// Use <output-directory> --assemblies for the editor's interactive builds. Add --rover for the robot only.
// Local fixture only. No listener, persistence, production API or external assets.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { chromium } from '@playwright/test';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite'))('esbuild');
const out = resolve(process.argv[2] || 'test-results/catalog-gallery');
await mkdir(out, { recursive: true });
const base = resolve('apps/web/public');
const catalog = JSON.parse(
  await readFile(resolve(base, 'assets/electronics/component-database/catalog.json'), 'utf8'),
);
const css = (
  await Promise.all(
    ['workbench', 'workbench-mobile-properties', 'workbench-responsive'].map((name) =>
      readFile('apps/web/src/electronics/' + name + '.css', 'utf8'),
    ),
  )
).join('\n');
const opts = {
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  loader: { '.css': 'empty', '.svg': 'file', '.png': 'file' },
  // Match the fixed media paths used by ScratchBlocks and the production build.
  assetNames: 'editor-media/[name]',
  outdir: 'virtual',
  publicPath: '/assets/',
  alias: Object.fromEntries(
    ['/timed-state', '/rendering', '/simulation', '/engine', ''].map((s) => [
      '@asa-lab/electronics' + s,
      resolve('contexts/electronics/' + (s.slice(1) || 'index') + '.ts'),
    ]),
  ),
  define: {
    'process.env.NODE_ENV': '"production"',
    'import.meta.env': '{}',
    'import.meta.url': '"https://catalog.invalid/fixture.js"',
  },
};
const bundle = async (config) =>
  (await build({ ...opts, ...config })).outputFiles.find((f) => f.path.endsWith('.js')).text;
const worker = await bundle({ entryPoints: ['apps/web/src/electronics/simulation.worker.ts'] });
const ui = await bundle({
  stdin: {
    resolveDir: resolve('apps/web'),
    loader: 'tsx',
    contents: `
 import {createRoot} from 'react-dom/client';
 import {api} from './src/api';
 import {SchematicEditor} from './src/pages/SchematicEditor';
 import {configureProductionLibrary} from './src/electronics/production-manifest-adapter';
 import {dualSwitchDrive} from './src/electronics/testing/drive-149';
 import {galleryScenes} from './src/electronics/testing/catalog-scenes.mjs';
 import {parseElectronicsDocument,analyseCircuit} from '@asa-lab/electronics';
 configureProductionLibrary(${JSON.stringify(catalog)});
 window.dualSwitchDrive=dualSwitchDrive;
 const cases=window.singleScene?[window.singleScene]:galleryScenes();
 window.cases=cases;
 window.inspect=(s)=>{
 const parsed=parseElectronicsDocument(s.doc);
 if(!parsed.ok)throw Error(s.id+' '+parsed.message);
 const r=analyseCircuit(parsed.document,{simulationTimeMs:5});
 if(r.status!=='solved'||!r.quality.passed) throw Error(s.id+' failed at 5 ms');
 return r.components.find(c=>c.componentId===s.target)?.[s.metric];
 };
 const workerURL=URL.createObjectURL(new Blob([${JSON.stringify(worker)}],{type:'text/javascript'}));
 window.Worker=class extends window.Worker {constructor(){super(workerURL)}};
 api.me=async()=>({ok:true,status:200,data:{authenticated:true,user:{id:'owner',displayName:'Owner'}}});
 const revisions=new Map();
 api.openProject=async id=>{const s=cases.find(x=>x.id===id);return {ok:true,status:200,data:{
 project:{id,moduleKey:'electronics',title:s.title,scope:'personal',classroomId:null,status:'active'},
 draft:{projectId:id,document:structuredClone(s.doc),revision:revisions.get(id)??1,updatedAt:''},versions:[],result:null}}};
 api.saveDraft=async(id,document,baseRevision)=>{
   const record=cases.find(s=>s.id===id);
   if(!record)throw Error('Missing fixture: '+id);
   if(baseRevision!==(revisions.get(id)??1))
     return {ok:false,status:409,error:{code:'project_revision_conflict'}};
   record.doc=structuredClone(document);
   const revision=baseRevision+1;
   revisions.set(id,revision);
   return {ok:true,status:200,data:{draft:{projectId:id,document,revision,updatedAt:''},result:null}};
 };
 const root=createRoot(document.getElementById('app'));
 let instance=0;
 window.openCase=id=>{
   // Two consecutive parts can share the same scene. Its old controller must not
   // satisfy the ready check while React is still mounting the next instance.
   window.wb=undefined;
   root.render(<SchematicEditor key={++instance} projectId={id} user={{id:'owner',email:'',displayName:'Owner'}} onBack={()=>{}}/>);
 };
 `,
  },
  plugins: [
    {
      name: 'read-only-workbench-probe',
      setup(builder) {
        builder.onLoad({ filter: /pages[\\/]SchematicEditor\.tsx$/ }, async (args) => ({
          loader: 'tsx',
          contents: (await readFile(args.path, 'utf8')).replace(
            'const controller = useElectronicsWorkbench(projectId, user.id, seatLearner);',
            '$& window.wb=controller;',
          ),
        }));
      },
    },
  ],
});
function verifyCoverage(scenes) {
  for (const { componentId, pins } of catalog.components) {
    if (!pins.length) continue;
    const graphs = new Set();
    for (const frame of scenes) {
      const { doc } = frame;
      if ([390, 1440].some((width) => frame[width]?.status !== 'solved' || frame[width].later))
        continue;
      const types = new Map(doc.components.map((c) => [c.id, c.componentTypeId]));
      if (!doc.components.some((c) => c.componentTypeId === componentId)) continue;
      const endpoint = (e) => types.get(e.componentId) + ':' + e.terminal;
      graphs.add(
        doc.connections
          .map((w) => [endpoint(w.from), endpoint(w.to)].sort().join('='))
          .sort()
          .join('|'),
      );
    }
    assert.ok(graphs.size >= 2, 'Two distinct circuits required for ' + componentId);
  }
}
async function exportGallery(cases, clips) {
  verifyCoverage(cases);
  const names = catalog.components.map(({ componentId: id, displayName: name }) => ({ id, name }));
  const scenes = [];
  for (const item of cases) {
    const { doc, ...s } = item;
    const types = [...new Set(doc.components.map((c) => c.componentTypeId))];
    const focus = doc.components.find((c) => c.id === s.target).componentTypeId;
    scenes.push({ ...s, types, focus });
    await writeFile(resolve(out, s.id + '.json'), JSON.stringify(doc, null, 2));
  }
  const html = await readFile(new URL('./catalog-gallery.html', import.meta.url), 'utf8');
  const data = JSON.stringify({ catalog: names, scenes, clips }).replaceAll('<', '\\u003c');
  assert.match(html, /id="data" type="application\/json">\s*\{\}\s*<\/script>/);
  await writeFile(
    resolve(out, 'index.html'),
    html.replace(/(<script id="data" type="application\/json">)\s*\{\}/, (_, tag) => tag + data),
  );
}
const browser = await chromium.launch();
const errors = [];
async function open(width, height, sample = null) {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: width <= 980,
    ...(sample ? { recordVideo: { dir: resolve(out, 'raw'), size: { width, height } } } : {}),
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(5200);
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (url.origin !== 'https://catalog.invalid') return route.abort();
    if (
      /^\/assets\/editor-media\/(?:zoom-(?:in|out|reset)\.svg|sprites\.png|handdelete\.cur)$/.test(
        path,
      )
    ) {
      return route.fulfill({
        path: resolve(
          'apps/web/node_modules/scratch-blocks/media',
          path.slice(path.lastIndexOf('/') + 1),
        ),
      });
    }
    if (path.startsWith('/assets/') || path === '/asa-lab-mark.svg') {
      const file = resolve(base, '.' + path);
      if (!file.startsWith(base + sep)) return route.abort();
      return route.fulfill({ path: file });
    }
    if (path.startsWith('/api/')) return route.fulfill({ json: {} });
    return route.fulfill({
      contentType: 'text/html',
      body:
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}' +
        css +
        '</style><div id="app"></div>',
    });
  });
  await page.goto('https://catalog.invalid/');
  if (sample) await page.evaluate((s) => (window.singleScene = s), sample);
  await page.addScriptTag({ content: ui });
  return page;
}
async function record(s, width, height) {
  const page = await open(width, height, { id: s.id, title: s.title, doc: s.doc });
  const clip = page.video();
  try {
    s[width] = await capture(page, s, width);
    const moving = /^(reverse|servo|tone|hc-|ping-|drive|key-|vibration|bell|buzzer|lamp)/.test(
      s.id,
    );
    await page.waitForTimeout(moving ? 2350 : 780);
    if (s.id === 'key-0' || s.id === 'key-1') {
      await page.waitForFunction(
        () => window.wb.simulationStatus !== 'running' || window.wb.simulationTimeMs >= 2600,
      );
      const observed = await page.evaluate(() => {
        const w = window.wb;
        const cell = w.result.components.find((c) => c.componentId === 'bat');
        const motor = w.result.components.find((c) => c.componentId === 'motor');
        return {
          current: cell.current,
          sag: cell.voltageSag,
          loss: cell.internalPower,
          health: cell.deviceHealth,
          rpm: motor.outputRpm,
          quality: w.result.quality.passed,
          message: w.simulationMessage?.code,
        };
      });
      assert.ok(observed.quality && observed.current > 0 && observed.sag > 0 && observed.loss > 0);
      assert.equal(observed.health, 'warning');
      assert.notEqual(observed.message, 'component_failed');
      if (s.id === 'key-1') assert.ok(observed.rpm > 0);
      console.log('CR2032', s.id, width, JSON.stringify(observed));
    }
    const [status, message, ms] = await page.evaluate(() => [
      window.wb.simulationStatus,
      window.wb.simulationMessage,
      window.wb.simulationTimeMs,
    ]);
    console.log('video', s.id, width, status);
    if (status !== 'running') {
      console.warn(s.id, width, message, ms);
      assert.equal(status, 'stopped');
      assert.ok(message?.text);
      if (s[width].status === 'solved') s[width].later = message.text;
      errors.push(s.id + ' unexpectedly stopped');
    }
  } finally {
    await page.close();
  }
  await clip.saveAs(resolve(out, s.id + '-' + width + '.webm'));
  await clip.delete();
}
async function capture(page, s, width) {
  const name = s.id + '-' + width;
  await page.evaluate((id) => window.openCase(id), s.id);
  await page.waitForFunction(
    (id) => window.wb?.project?.id === id && window.wb.status === 'ready',
    s.id,
  );
  await page.evaluate(() => window.wb.setLibraryOpen(false));
  // Wait for the library's width transition; a fixed sleep is unreliable
  // under load and can fit the circuit to an intermediate canvas width.
  await page.waitForFunction(
    () =>
      !window.wb.libraryOpen &&
      document.querySelector('.workbench-shell.library-collapsed .workbench-stage'),
  );
  await page.evaluate(async () => {
    const stage = document.querySelector('.workbench-stage');
    await Promise.allSettled(stage.getAnimations().map((a) => a.finished));
  });
  await page.evaluate(() => window.wb.fitScene());
  await page.waitForTimeout(115);
  const shot = (phase) => page.screenshot({ path: resolve(out, name + '-' + phase + '.png') });
  await shot('off');
  await page.evaluate(() => window.wb.toggleSimulation());
  await page.waitForFunction((metric) => {
    const w = window.wb;
    if (w.simulationStatus === 'stopped' && w.simulationMessage?.code === 'nonconvergent_topology')
      return true;
    return (
      w.simulationRunning &&
      w.simulationTimeMs > 210 &&
      w.result?.components.length &&
      (metric !== 'echo' || w.arduinoSerialByBoard?.uno?.tx?.[0]?.text) &&
      (metric !== 'angle' || document.querySelector('[data-servo-angle-degrees]'))
    );
  }, s.metric);
  const stopped = await page.evaluate(() =>
    window.wb.simulationStatus === 'stopped' ? window.wb.simulationMessage : null,
  );
  if (stopped) {
    await shot('on');
    console.warn(name, stopped);
    assert.fail(s.id + ' stopped: ' + stopped.text);
  }
  const frame = await page.evaluate(({ target, metric }) => {
    const w = window.wb,
      r = w.result,
      x = r.components.find((p) => p.componentId === target);
    const parts = [...document.querySelectorAll('[data-testid="schematic-component"]')];
    const boxes = parts.map((node) => {
      const { left, top, right, bottom } = node
        .querySelector('.workbench-component-body-hit')
        .getBoundingClientRect();
      return { id: node.dataset.componentId, left, top, right, bottom };
    });
    const stage = document.querySelector('.workbench-canvas').getBoundingClientRect();
    const clipped = boxes.filter(
      (b) =>
        b.left < stage.left ||
        b.top < stage.top ||
        b.right > stage.right ||
        b.bottom > stage.bottom ||
        b.left >= b.right ||
        b.top >= b.bottom,
    );
    for (const node of document.querySelectorAll('.workbench-wire')) {
      const b = node.getBoundingClientRect();
      if (
        b.left < stage.left ||
        b.right > stage.right ||
        b.top < stage.top ||
        b.bottom > stage.bottom
      )
        clipped.push({ id: 'wire', left: b.left, top: b.top, right: b.right, bottom: b.bottom });
    }
    const val =
      metric === 'echo'
        ? Number(w.arduinoSerialByBoard.uno.tx[0].text)
        : metric === 'angle'
          ? Number(
              document
                .querySelector('[data-servo-angle-degrees]')
                .getAttribute('data-servo-angle-degrees'),
            )
          : x[metric];
    return {
      ms: w.simulationTimeMs,
      status: r.status,
      quality: r.quality.passed,
      value: val,
      clipped,
      count: parts.length,
      overflow: document.documentElement.scrollWidth > innerWidth,
      diagnostics: [...new Set((r.diagnostics ?? []).map((d) => d.code))],
    };
  }, s);
  await shot('on');
  console.log(name, JSON.stringify(frame));
  assert.equal(frame.count, s.doc.components.length);
  assert.equal(frame.status, 'solved');
  assert.ok(frame.quality && Number.isFinite(frame.value));
  if (s.metric === 'echo') assert.equal(frame.value, s.id.endsWith('-meter') ? 11600 : 5800);
  else if (s.metric === 'angle')
    assert.ok(Math.abs(frame.value - (s.id.endsWith('-meter') ? 120 : 45)) < 1);
  else if (s.metric === 'oscilloscopeFrequencyHz') {
    assert.equal(frame.value, 100);
    const d = await page.getByTestId('scope-samples').getAttribute('d');
    assert.equal(d?.split('L').length, 161);
  } else if (s.id.startsWith('reverse-'))
    assert.equal(Math.sign(frame.value), s.id.endsWith('-meter') ? -1 : 1);
  else if (s.id === 'pir-sensor-load') assert.equal(frame.value, 0);
  else if (s.metric === 'frequencyHz') assert.equal(frame.value, s.initial);
  else assert.ok(Math.abs(frame.value) > 0, s.id);
  assert.ok(!frame.overflow && !frame.clipped.length);
  return frame;
}
try {
  if (process.argv.includes('--inspectors')) {
    const { checkInspectors } = await import('./inspector.browser.mjs');
    await checkInspectors({ open, out, catalog });
  } else if (process.argv.includes('--assemblies')) {
    const { checkAssemblies } = await import('./assemblies.browser.mjs');
    await checkAssemblies({ open, out });
  } else if (process.argv.includes('--visual')) {
    const { checkVisuals } = await import('./visual-controls.browser.mjs');
    await checkVisuals({ open, out, catalog, errors });
  } else if (process.argv.includes('--index')) {
    await exportGallery(JSON.parse(await readFile(resolve(out, 'scenes.json'), 'utf8')), true);
  } else if (process.argv.includes('--clips')) {
    const fixture = await open(390, 844);
    const cases = await fixture.evaluate(() =>
      window.cases.map((s) => ({ ...s, initial: window.inspect(s) })),
    );
    await fixture.close();
    await Promise.all(
      [
        [390, 844],
        [1440, 900],
      ].map(async ([width, height]) => {
        for (const s of cases) {
          try {
            await record(s, width, height);
          } catch (e) {
            console.error(s.id, width, e.message);
            errors.push(s.id + ' ' + width + ' ' + e.message);
          }
        }
      }),
    );
    await writeFile(resolve(out, 'scenes.json'), JSON.stringify(cases));
    await exportGallery(cases, true);
  } else {
    const phone = await open(390, 844);
    const scenes = await phone.evaluate(() =>
      window.cases.map((s) => ({ ...s, initial: window.inspect(s) })),
    );
    assert.equal(new Set(scenes.map((s) => s.id)).size, scenes.length);
    const desktop = await open(1440, 900);
    await Promise.all(
      [
        [phone, 390],
        [desktop, 1440],
      ].map(async ([page, width]) => {
        for (const s of scenes) {
          try {
            s[width] = await capture(page, s, width);
          } catch (e) {
            console.error(
              s.id,
              width,
              e.message,
              await page.evaluate(() => [
                window.wb?.simulationStatus,
                window.wb?.simulationMessage,
                window.wb?.simulationTimeMs,
                window.wb?.result?.status,
              ]),
            );
            errors.push(s.id + ' ' + width + ' ' + e.message);
          }
        }
      }),
    );
    await writeFile(resolve(out, 'scenes.json'), JSON.stringify(scenes));
    await exportGallery(scenes, false);
  }
  console.log(errors);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
