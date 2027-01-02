// Real React ScratchWorkspace component in Chromium, without a server or DB.
/* global window, document, console, innerWidth, getComputedStyle, KeyboardEvent */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import process from 'node:process';
import { chromium } from '@playwright/test';
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite'))('esbuild');
const assets = new Map();
const result = await build({
  stdin: {
    resolveDir: resolve('apps/web'),
    loader: 'tsx',
    contents: `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import * as S from 'scratch-blocks'; import * as A from './src/electronics/arduino-blocks';
    import {ArduinoCodePanel} from './src/electronics/ArduinoCodePanel';
    import {ScratchWorkspace} from './src/electronics/ArduinoBlocksEditor';
    import {fourDigitAssembly} from './src/electronics/four-digit-assembly';
    import {roverSketch} from './src/electronics/robot-sketch';
    window.roverSketch = roverSketch;
    const initial = JSON.stringify({variables:Array.from({length:12},(_,i)=>({id:'v'+i,name:'переменная '+i,type:S.SCALAR_VARIABLE_TYPE})),blocks:{blocks:[{type:'asa_loop',id:'loop'}]}});
    window.fixture={S,A,workspace:initial,mountPanel:(mode='text',drawerWidth=700,digits=false)=>{const board={id:'uno',kind:'visual',componentTypeId:'arduino-uno',stateProperties:digits?{...fourDigitAssembly().parts[0][4].stateProperties,arduinoCodeMode:mode}:{arduinoCodeMode:mode,arduinoWorkspace:initial,arduinoSource:['void setup(){}','void loop(){','  // iii WWW 123','}'].join(String.fromCharCode(10))}};const c={document:{components:[board]},selection:null,simulationRunning:false,arduinoSerialByBoard:{},updateArduinoProgram:(id,properties)=>{window.saved=properties},setNotice:()=>{},sendArduinoSerialRx:()=>{}};createRoot(document.getElementById('app')).render(<ArduinoCodePanel controller={c} open collapsiblePalette drawerWidth={drawerWidth} onDrawerWidthChange={()=>{}} mobileHeightPercent={80} onMobileHeightChange={()=>{}} onClose={()=>{}}/>);},mount:(scale,width)=>{
      const root=createRoot(document.getElementById('app'));
      function Demo(){const programWorkspaceRef=React.useRef(null);window.fixture.handle=programWorkspaceRef;const [category,setCategory]=React.useState('data');return <div className="arduino-block-editor" style={{height:600,'--arduino-flyout-width':width+'px'}}>
        <ScratchWorkspace initialWorkspace={initial} inputPins={[]} programWorkspaceRef={programWorkspaceRef} category={category} flyoutWidth={width} paletteScale={scale} onChange={(state,source)=>{window.latest={state,source}}}/>
        <div className="arduino-block-categories" role="tablist">{['input','output','control','data','variables','comment'].map(name=><button key={name} role="tab" aria-selected={category===name} className={category===name?'active':''} onClick={()=>setCategory(name)}>{name}</button>)}</div>
        <div className="arduino-palette-scale">100%</div>
      </div>}; root.render(<Demo/>);
    }};`,
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  jsx: 'automatic',
  tsconfig: resolve('tsconfig.base.json'),
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
  plugins: [
    {
      name: 'local-vendor-assets',
      setup(builder) {
        // Match Vite's exact source mapping. A prior dist build can still
        // describe the previous set of supported types and commands.
        builder.onResolve({ filter: /^@asa-lab\/electronics$/ }, () => ({
          path: resolve('contexts/electronics/index.ts'),
        }));
        builder.onResolve({ filter: /\?url$/ }, (args) => ({
          path: resolve(args.resolveDir, args.path.replace(/\?url$/, '')),
          namespace: 'asset',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'asset' }, async (args) => {
          const url = 'https://asa-fixture.invalid/assets/' + basename(args.path);
          assets.set(url, {
            body: await readFile(args.path),
            contentType: args.path.endsWith('.svg') ? 'image/svg+xml' : 'image/png',
          });
          return { contents: `export default ${JSON.stringify(url)}` };
        });
      },
    },
  ],
});
const css = await readFile('apps/web/src/electronics/workbench.css', 'utf8');
// The standalone panel relies on the same host class, CSS variables and
// responsive rules as the workbench. Without them its editor can collapse
// to zero height on a phone even though computed font metrics still match.
const panelMarkup =
  '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="app" class="workbench-shell code-open"></div>';
const panelCss =
  css +
  '\n' +
  (await readFile('apps/web/src/electronics/workbench-mobile-properties.css', 'utf8')) +
  '\n' +
  (await readFile('apps/web/src/electronics/workbench-responsive.css', 'utf8')) +
  '\nbody{margin:0}#app{position:relative;--wb-code-height:80%;--arduino-code-panel-width:700px}';
const output = resolve('test-results/arduino-editor-ui');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const receipts = [];
let activePage;

async function checkBlockCopy(page) {
  // Start with two connected commands and their editable shadow inputs.
  await page.evaluate(() => {
    const { S, A } = window.fixture;
    const w = S.common.getMainWorkspace();
    const loop = w.getBlockById('loop');
    const first = w.newBlock('asa_wait', 'copy-first');
    const last = w.newBlock('asa_wait', 'copy-last');
    for (const b of [first, last]) {
      b.initSvg();
      b.setFieldValue('MILLISECONDS', 'UNIT');
    }
    loop.getInput('DO').connection.connect(first.previousConnection);
    first.nextConnection.connect(last.previousConnection);
    A.applyArduinoBlockDefaults(w);
    first.getInputTargetBlock('TIME').setFieldValue('37', 'VALUE');
    last.getInputTargetBlock('TIME').setFieldValue('81', 'VALUE');
    loop.render();
    const p = loop.getRelativeToSurfaceXY();
    w.scroll(520 - p.x * w.scale, 70 - p.y * w.scale);
  });
  // Blockly dispatches edits in a task after its animation frame.
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          window.requestAnimationFrame(() =>
            window.setTimeout(() => window.requestAnimationFrame(resolve), 0),
          ),
        ),
    );
  await settle();
  const before = await page.evaluate(() => {
    const { S } = window.fixture;
    const w = S.common.getMainWorkspace();
    w.clearUndo();
    window.fixture.beforeCopy = window.latest;
    return window.latest;
  });
  assert.match(before.source, /delay\(37\);\s+delay\(81\);/);
  const begin = async (id = 'copy-first') => {
    const start = await page.evaluate((id) => {
      const w = window.fixture.S.common.getMainWorkspace();
      window.fixture.originalRoots = w.getTopBlocks(false).map((b) => b.id);
      const m = w.getBlockById(id).getSvgRoot().getScreenCTM();
      return { x: m.e + 10, y: m.f + 14 };
    }, id);
    await page.mouse.click(start.x, start.y, { button: 'right' });
    await page.getByRole('menuitem', { name: /^Копировать 2 блок(?:а|ов)$/ }).click();
    await page.waitForFunction(() => window.fixture.S.common.getMainWorkspace().isDragging());
  };
  const move = async (x, y) => {
    await page.mouse.move(x, y, { steps: 6 });
    const preview = await page.evaluate(() => {
      const w = window.fixture.S.common.getMainWorkspace();
      const b = w
        .getTopBlocks(false)
        .find(
          (b) =>
            b.type === 'asa_wait' &&
            !b.isInsertionMarker() &&
            !window.fixture.originalRoots.includes(b.id),
        );
      const matrix = b.getSvgRoot().getScreenCTM();
      return {
        x: matrix.e,
        y: matrix.f,
        id: b.id,
        next: b.getNextBlock()?.id,
        input: b.getInputTargetBlock('TIME')?.id,
        originalInput: w.getBlockById('copy-first').getInputTargetBlock('TIME').id,
        published: window.latest !== window.fixture.beforeCopy,
      };
    });
    assert.ok(Math.hypot(preview.x - x, preview.y - y) < 30, JSON.stringify(preview));
    assert.notEqual(preview.id, 'copy-first');
    assert.ok(preview.next && preview.next !== 'copy-last');
    assert.ok(preview.input && preview.input !== preview.originalInput);
    assert.equal(preview.published, false);
    return preview;
  };
  await begin();
  const carried = await move(980, 160);
  assert.equal((await move(850, 330)).id, carried.id);
  await page.keyboard.press('Escape');
  await settle();
  const state = () =>
    page.evaluate(() => {
      const { S } = window.fixture;
      const w = S.common.getMainWorkspace();
      return {
        saved: window.latest,
        unchanged: window.latest === window.fixture.beforeCopy,
        actual: S.serialization.workspaces.save(w),
        roots: w.getTopBlocks(false).map((b) => b.id),
        code: window.fixture.A.generateArduinoCode(w),
        delays: w.getTopBlocks(false).flatMap((root) => {
          const values = [];
          for (let b = root; b; b = b.getNextBlock()) {
            if (b.type === 'asa_wait')
              values.push(Number(b.getInputTargetBlock('TIME').getFieldValue('VALUE')));
          }
          return values;
        }),
        undo: w.getUndoStack().length,
        dragging: w.isDragging(),
        connected: w.getBlockById('copy-last').getNextBlock()?.id,
      };
    });
  const cancelled = await state();
  assert.equal(cancelled.dragging, false);
  assert.equal(cancelled.unchanged, true);
  assert.equal(cancelled.undo, 0);
  assert.deepEqual(cancelled.actual, JSON.parse(before.state));

  await begin();
  const stack = await move(880, 270);
  // Use the real rendered connector positions, including viewport zoom and scroll.
  const snapPoint = (id, where) =>
    page.evaluate(
      ({ id, where }) => {
        const w = window.fixture.S.common.getMainWorkspace();
        const connector = (block, connection) => {
          const point = w.getParentSvg().createSVGPoint();
          Object.assign(point, {
            x: connection.getOffsetInBlock().x,
            y: connection.getOffsetInBlock().y,
          });
          return point.matrixTransform(block.getSvgRoot().getScreenCTM());
        };
        const before = where === 'before';
        const tail = w.getBlockById(where === 'after' ? 'copy-last' : 'copy-first');
        const copy = before ? w.getBlockById(id).getNextBlock() : w.getBlockById(id);
        const target = connector(tail, before ? tail.previousConnection : tail.nextConnection);
        const origin = connector(copy, before ? copy.nextConnection : copy.previousConnection);
        return { x: 880 + target.x - origin.x, y: 270 + target.y - origin.y };
      },
      { id, where },
    );
  const drop = await snapPoint(stack.id, 'after');
  await page.mouse.move(drop.x, drop.y, { steps: 10 });
  await page.mouse.click(drop.x, drop.y);
  await settle();
  const placed = await state();
  assert.equal(placed.dragging, false);
  assert.equal(placed.connected, stack.id);
  assert.deepEqual(placed.actual, JSON.parse(placed.saved.state));
  assert.deepEqual(placed.saved.source.match(/delay\(\d+\);/g), [
    'delay(37);',
    'delay(81);',
    'delay(37);',
    'delay(81);',
  ]);
  await page.keyboard.press('Control+z');
  await settle();
  const undone = await state();
  assert.deepEqual(undone.actual, JSON.parse(before.state));
  assert.equal(undone.saved.source, before.source);
  assert.deepEqual(JSON.parse(undone.saved.state), JSON.parse(before.state));
  assert.equal(undone.undo, 0);

  // Cancelling while the snap preview is active must preserve the redo stack.
  await page.evaluate(() => {
    window.fixture.beforeCopy = window.latest;
  });
  await begin();
  await move(880, 270);
  await page.mouse.move(drop.x, drop.y, { steps: 6 });
  await page.keyboard.press('Escape');
  await settle();
  const afterCancel = await state();
  assert.equal(afterCancel.unchanged, true);
  assert.deepEqual(afterCancel.actual, undone.actual);
  assert.equal(afterCancel.undo, 0);
  await page.keyboard.press('Control+Shift+z');
  await settle();
  const redone = await state();
  assert.deepEqual(redone.actual, placed.actual);
  assert.equal(redone.saved.source, placed.saved.source);

  // Two independent stacks without setup/loop. Previewing a connection above
  // A must not move A behind B or silently change the generated program.
  await page.evaluate((id) => {
    const w = window.fixture.S.common.getMainWorkspace();
    const a = w.getBlockById('copy-first');
    const b = w.getBlockById(id);
    a.unplug(false);
    b.unplug(false);
    w.getBlockById('loop').dispose(false);
    a.moveTo(new window.fixture.S.utils.Coordinate(550, 285));
    b.moveTo(new window.fixture.S.utils.Coordinate(930, 100));
    b.getInputTargetBlock('TIME').setFieldValue('46', 'VALUE');
    w.scroll(60, 40);
  }, stack.id);
  await settle();
  await page.evaluate(() => {
    window.fixture.handle.current.flushPendingPublication();
    window.fixture.S.common.getMainWorkspace().clearUndo();
  });
  const loose = await state();
  assert.deepEqual(loose.roots, ['copy-first', stack.id]);
  assert.deepEqual(loose.delays, [37, 81, 46, 81]);
  assert.doesNotMatch(loose.code, /delay\(/);
  assert.equal(loose.saved.source, loose.code);
  const flush = async () => {
    await settle();
    await page.evaluate(() => window.fixture.handle.current.flushPendingPublication());
    return state();
  };
  for (const action of ['cancel', 'free', 'before', 'between']) {
    await page.evaluate(() => {
      window.fixture.beforeCopy = window.latest;
    });
    await begin(stack.id);
    const carried = await move(880, 270);
    const point = await snapPoint(carried.id, action === 'between' ? 'between' : 'before');
    await page.mouse.move(point.x, point.y, { steps: 10 });
    await page.waitForFunction((between) => {
      const a = window.fixture.S.common.getMainWorkspace().getBlockById('copy-first');
      return (between ? a.getNextBlock() : a.getPreviousBlock())?.isInsertionMarker();
    }, action === 'between');
    if (action === 'cancel') {
      await page.keyboard.press('Escape');
    } else {
      if (action === 'free') await page.mouse.click(840, 445);
      else await page.mouse.click(point.x, point.y);
      const confirmed = await flush();
      assert.deepEqual(
        confirmed.roots,
        action === 'free'
          ? [...loose.roots, carried.id]
          : action === 'before'
            ? [carried.id, stack.id]
            : loose.roots,
      );
      assert.equal(confirmed.saved.source, confirmed.code);
      assert.equal(confirmed.code, loose.code);
      assert.deepEqual(JSON.parse(confirmed.saved.state), confirmed.actual);
      assert.deepEqual(
        confirmed.delays,
        {
          free: [37, 81, 46, 81, 46, 81],
          before: [46, 81, 37, 81, 46, 81],
          between: [37, 46, 81, 81, 46, 81],
        }[action],
      );
      await page.keyboard.press('Control+z');
      const original = await flush();
      assert.deepEqual(original.actual, loose.actual);
      await page.keyboard.press('Control+Shift+z');
      const replayed = await flush();
      assert.deepEqual(replayed.actual, confirmed.actual);
      assert.equal(replayed.code, confirmed.code);
      await page.keyboard.press('Control+z');
    }
    const restored = await flush();
    if (action === 'cancel') assert.equal(restored.unchanged, true);
    assert.deepEqual(restored.roots, loose.roots);
    assert.deepEqual(restored.actual, loose.actual);
    assert.deepEqual(restored.saved, loose.saved);
    assert.equal(restored.code, loose.code);
    assert.equal(restored.undo, 0);
  }
  console.log(
    'PASS Scratch stack copy follows pointer, Escape preserves draft and redo, click snaps, Ctrl+Z restores both commands',
  );
}

try {
  if (!process.argv.includes('--commands-before')) {
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    activePage = phone;
    await phone.route('**/*', (route) =>
      route.fulfill(
        assets.get(route.request().url()) ?? { contentType: 'text/html', body: panelMarkup },
      ),
    );
    await phone.goto('https://asa-fixture.invalid/');
    await phone.addStyleTag({ content: panelCss });
    await phone.addScriptTag({ content: result.outputFiles[0].text });
    await phone.evaluate(() => {
      // Observe a real refresh before Scratch mounts, independent of how fast the module loads.
      const observe = () => {
        if (document.querySelector('.arduino-scratch-host')) return;
        const status = document.querySelector('.arduino-block-editor [role="status"]');
        if (status?.textContent === 'Открываем блоки…' && status.getBoundingClientRect().height)
          window.sawLoading = true;
        else window.requestAnimationFrame(observe);
      };
      window.requestAnimationFrame(observe);
      window.fixture.mountPanel('blocks', 390);
    });
    await phone.waitForFunction(() =>
      window.fixture.S.common.getMainWorkspace()?.getBlockById('loop'),
    );
    assert.equal(await phone.evaluate(() => window.sawLoading), true);
    const program = () =>
      phone.evaluate(() => {
        const { S } = window.fixture;
        return S.serialization.workspaces.save(S.common.getMainWorkspace());
      });
    const before = await program();
    const show = phone.getByRole('button', { name: 'Палитра', exact: true });
    assert.equal(await show.getAttribute('aria-expanded'), 'false');
    assert.equal(await phone.locator('.blocklyFlyout .blocklyDraggable').count(), 0);
    const usable = (type) =>
      phone.waitForFunction((type) => {
        const flyout = window.fixture.S.common.getMainWorkspace().getFlyout().getWorkspace();
        const block = flyout.getTopBlocks(false).find((item) => item.type === type);
        const rect = block?.getSvgRoot().getBoundingClientRect();
        if (!rect?.width || !rect.height) return false;
        const hit = document.elementFromPoint(rect.left + 12, rect.top + rect.height / 2);
        return Boolean(hit?.closest('.blocklyFlyout'));
      }, type);
    await show.tap();
    await usable('asa_digital_write');
    const control = phone.getByRole('tab', { name: 'Управление' });
    await control.tap();
    await usable('asa_wait');
    await phone.getByRole('button', { name: 'Скрыть палитру' }).tap();
    await control.waitFor({ state: 'hidden' });
    await show.tap();
    await usable('asa_wait');
    assert.equal(await control.getAttribute('aria-selected'), 'true');
    assert.deepEqual(await program(), before);
    console.log('PASS saved blocks: loading frame and palette preserve category and program');
    await phone.getByRole('tab', { name: 'Выход' }).tap();
    await usable('asa_analog_write');
    const pwm = await phone.evaluate(() => {
      const w = window.fixture.S.common.getMainWorkspace();
      const f = w.getFlyout().getWorkspace();
      const b = f.getTopBlocks(true).find((block) => block.type === 'asa_analog_write');
      const r = b.getSvgRoot().getBoundingClientRect();
      return {
        x: r.left + 19,
        y: r.top + 16,
        scale: w.scale,
        outer: !!w.getBlockById('loop').nextConnection,
      };
    });
    assert.ok(pwm.scale >= 0.75);
    assert.equal(pwm.outer, false);
    await phone.touchscreen.tap(pwm.x, pwm.y);
    assert.match(await phone.locator('.arduino-block-hint').innerText(), /ШИМ.*D3.*D11/);
    assert.deepEqual(await program(), before);
    const touch = await phone.context().newCDPSession(phone);
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: pwm.x, y: pwm.y }],
    });
    for (let i = 1; i <= 9; i++) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: pwm.x + i * 16, y: pwm.y + i * 5 }],
      });
    }
    await show.waitFor();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await touch.detach();
    await phone.waitForFunction(() => {
      const w = window.fixture.S.common.getMainWorkspace();
      return !w.isDragging() && w.getBlocksByType('asa_analog_write', false).length === 1;
    });
    assert.equal(await show.getAttribute('aria-expanded'), 'false');
    console.log('PASS touch: inspect PWM, drag onto program, palette closes');
    await phone.close();

    for (const [width, height, mode] of [
      [320, 700, 'blocks'],
      [390, 844, 'blocks'],
      [844, 390, 'blocks-text'],
      [844, 390, 'blocks'],
      [1024, 900, 'blocks'],
      [1440, 900, 'blocks'],
    ]) {
      const view = await browser.newPage({
        viewport: { width, height },
        isMobile: width <= 980,
        hasTouch: true,
      });
      activePage = view;
      await view.route('**/*', (route) =>
        route.fulfill(
          assets.get(route.request().url()) ?? { contentType: 'text/html', body: panelMarkup },
        ),
      );
      await view.goto('https://asa-fixture.invalid/');
      await view.addStyleTag({ content: panelCss });
      await view.addScriptTag({ content: result.outputFiles[0].text });
      await view.evaluate((mode) => window.fixture.mountPanel(mode, 700, true), mode);
      await view.waitForFunction(
        () =>
          window.fixture.S.common.getMainWorkspace()?.getBlocksByType('asa_scan_digits', false)
            .length === 1,
      );
      const geometry = () =>
        view.evaluate(async () => {
          const { S, A } = window.fixture;
          await S.renderManagement.finishQueuedRenders();
          await new Promise((resolve) =>
            window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)),
          );
          const w = S.common.getMainWorkspace();
          const host = document.querySelector('.arduino-scratch-host').getBoundingClientRect();
          const stack = w
            .getBlocksByType('asa_loop', false)[0]
            .getSvgRoot()
            .getBoundingClientRect();
          const map = w.getBlocksByType('asa_map', false)[0];
          const args = ['VALUE', 'FROM_LOW', 'FROM_HIGH', 'TO_LOW', 'TO_HIGH'].map((name) => {
            const rect = map.getInputTargetBlock(name).getSvgRoot().getBoundingClientRect();
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
          });
          const zoom = [...document.querySelectorAll('.arduino-block-editor .blocklyZoom')].map(
            (e) => e.getBoundingClientRect(),
          );
          const palette = w
            .getFlyout()
            .getWorkspace()
            .getCanvas()
            .closest('svg')
            .getBoundingClientRect();
          return {
            scale: w.scale,
            left: stack.left - host.left,
            right: host.right - stack.right,
            argumentsInOrder: args.every(
              (rect, i) => i === 0 || (rect.x > args[i - 1].x && Math.abs(rect.y - args[0].y) < 4),
            ),
            paletteWidth: palette.width,
            visibleZoom:
              zoom.length === 3 &&
              zoom.every(
                (z) =>
                  z.width > 0 &&
                  z.left >= Math.max(host.left, palette.right) - 1 &&
                  z.right <= host.right + 1,
              ),
            code: A.generateArduinoCode(w, ['0', '1', 'A1', 'A2', 'A3', 'A4', 'A5']),
          };
        });
      const closed = await geometry();
      assert.equal(closed.paletteWidth, 0);
      assert.ok(
        closed.left >= -1 && closed.argumentsInOrder && closed.scale >= 0.75 && closed.visibleZoom,
        JSON.stringify(closed),
      );
      assert.match(closed.code, /map\(analogRead\(A0\), 0, 1023, 0, 1024\)/);
      if (mode === 'blocks' && width <= 980) {
        const bar = view.locator('.arduino-code-toolbar');
        const panel = await view.locator('.arduino-code-panel').boundingBox();
        const body = await view.locator('.arduino-code-body').boundingBox();
        assert.ok(body.y - panel.y <= 44, 'one row above the workspace');
        assert.equal(await bar.locator('.arduino-download-button').isVisible(), false);
        for (const selector of [
          'summary',
          '.arduino-palette-toggle',
          '.arduino-mobile-panel-grip',
          '.arduino-mobile-panel-header button:first-of-type',
          '.arduino-mobile-panel-header button:last-of-type',
        ]) {
          const owned = await bar.locator(selector).evaluate((el) => {
            const rect = el.getBoundingClientRect();
            const top = document.elementFromPoint(
              rect.x + rect.width / 2,
              rect.y + rect.height / 2,
            );
            return rect.width > 0 && rect.height > 0 && el.contains(top);
          });
          assert.equal(owned, true, selector);
        }
        await bar.locator('summary').tap();
        const menu = await bar.locator('.arduino-mode-popover').boundingBox();
        assert.ok(Math.abs(menu.y - body.y) < 6 && menu.y + menu.height <= panel.y + panel.height);
        const [download] = await Promise.all([
          view.waitForEvent('download', { timeout: 5000 }),
          bar.getByRole('button', { name: 'Скачать .ino', exact: true }).tap(),
        ]);
        assert.match(download.suggestedFilename(), /\.ino$/);
        assert.equal(await bar.locator('.arduino-mode-popover').isVisible(), false);
        assert.equal(await view.evaluate(() => window.saved), undefined);
      }
      const background = view.locator('.arduino-block-editor .blocklyMainBackground');
      const box = await background.boundingBox();
      for (let attempt = 0; attempt < 3; attempt++) {
        await background.click({
          button: 'right',
          position: { x: box.width - 25, y: 35 },
          timeout: 3500,
        });
        await view.locator('.blocklyContextMenu').waitFor({ state: 'visible', timeout: 3500 });
        await view.keyboard.press('Escape');
        await view.locator('.blocklyContextMenu').waitFor({ state: 'hidden', timeout: 3500 });
      }
      const toggle = view.locator('.arduino-palette-toggle');
      await toggle.tap();
      const opened = await geometry();
      assert.ok(opened.paletteWidth > 0 && opened.visibleZoom, JSON.stringify(opened));
      await toggle.tap();
      assert.deepEqual(await geometry(), closed);
      // A single row can be wider than a phone. Keep type legible until the user zooms out.
      await view.locator('.arduino-block-editor .blocklyZoomReset').tap();
      await view.waitForFunction(
        () => {
          const w = window.fixture.S.common.getMainWorkspace();
          const host = document.querySelector('.arduino-scratch-host').getBoundingClientRect();
          const b = w.getBlocksByType('asa_loop', false)[0].getSvgRoot().getBoundingClientRect();
          return b.left >= host.left - 1 && b.right <= host.right + 1;
        },
        undefined,
        { timeout: 3500 },
      );
      const overview = await geometry();
      assert.ok(
        overview.left >= -1 && overview.right >= -1 && overview.argumentsInOrder,
        JSON.stringify(overview),
      );
      assert.equal(overview.code, closed.code);
      if (width === 390 && mode === 'blocks') {
        // A project opened directly in text mode has no cached Blockly host width.
        await view.reload();
        await view.addStyleTag({ content: panelCss });
        await view.addScriptTag({ content: result.outputFiles[0].text });
        await view.evaluate(() => window.fixture.mountPanel('text', 460, true));
        const text = view.locator('textarea');
        const source = await text.inputValue();
        const panel = view.locator('.arduino-code-panel');
        const before = await panel.getAttribute('style');
        await view.setViewportSize({ width: 320, height });
        // Cause a real render at the new width while Blockly is unmounted.
        await view.locator('.arduino-commands-button').tap();
        await view.getByRole('searchbox', { name: 'Поиск команды Arduino' }).waitFor();
        assert.equal(
          await panel.getAttribute('style'),
          before,
          'hidden palette must not resize text',
        );
        await view.locator('.arduino-commands-button').tap();
        assert.equal(await text.inputValue(), source);
        await view.locator('.arduino-mode-menu summary').tap();
        await view
          .locator('.arduino-mode-popover')
          .getByRole('button', { name: 'Блоки', exact: true })
          .tap();
        await view.locator('.arduino-confirm-dialog .primary').tap();
        await view.waitForFunction(
          () =>
            window.fixture.S.common.getMainWorkspace()?.getBlocksByType('asa_scan_digits', false)
              .length === 1,
        );
        await view.locator('.arduino-palette-toggle').tap();
        const restored = await geometry();
        assert.ok(
          restored.paletteWidth > 0 && restored.paletteWidth <= 252 && restored.visibleZoom,
          JSON.stringify(restored),
        );
        assert.equal(restored.code, closed.code);
      }
      await view.close();
    }
    console.log(
      'PASS four digits: inline map, one mobile row with menu download, zoom and workspace menu at 320/390/844/1024/1440',
    );
  }
  if (process.argv.includes('--commands-before')) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    activePage = page;
    await page.route('**/*', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<div id="app"></div>' }),
    );
    await page.goto('https://asa-fixture.invalid/');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: result.outputFiles[0].text });
    await page.evaluate(() => window.fixture.mountPanel());
    await page.locator('.arduino-commands-button').click();
    const reference = page.getByRole('complementary', { name: 'Справочник команд Arduino' });
    assert.equal(await reference.locator('summary').filter({ hasText: 'Библиотеки' }).count(), 0);
    await reference.getByRole('searchbox').fill('for');
    await reference.getByRole('button', { name: 'Развернуть описание for' }).click();
    assert.match(await reference.innerText(), /тело выполняется один раз/);
    await page.screenshot({ path: resolve(output, 'commands-before.png') });
    await writeFile(
      resolve(output, 'commands-before.json'),
      JSON.stringify({ libraries: false, help: await reference.innerText() }, null, 2),
    );
    console.log('PASS before: mounted panel lacks Libraries and claims one-pass for');
    await page.close();
  } else if (process.argv.includes('--commands')) {
    for (const width of [1440, 1024, 390, 320]) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        hasTouch: width < 500,
        isMobile: width < 500,
      });
      const page = await context.newPage();
      activePage = page;
      await page.route('**/*', (route) => {
        const asset = assets.get(route.request().url());
        return route.fulfill(
          asset ?? {
            contentType: 'text/html',
            body: panelMarkup,
          },
        );
      });
      await page.goto('https://asa-fixture.invalid/');
      await page.addStyleTag({ content: panelCss });
      await page.addScriptTag({ content: result.outputFiles[0].text });
      await page.evaluate(() => window.fixture.mountPanel());
      const editor = page.getByRole('textbox', { name: 'Код Arduino C++' });
      const original = await editor.inputValue();
      await page.locator('.arduino-commands-button').click();
      await page.getByRole('searchbox', { name: 'Поиск команды Arduino' }).fill('digitalWrite');
      await page
        .locator('.arduino-command-drag')
        .filter({ hasText: 'digitalWrite(' })
        .first()
        .click();
      assert.match(await editor.inputValue(), /void loop\(\)\{[^}]*digitalWrite\(13, HIGH\);\s*\}/);
      assert.ok(await editor.evaluate((e) => document.activeElement === e));
      await page.getByRole('searchbox', { name: 'Поиск команды Arduino' }).clear();
      await page.getByRole('button', { name: 'Закрыть справочник команд' }).click();
      for (const attribute of ['autocorrect', 'autocapitalize', 'autocomplete'])
        assert.equal(await editor.getAttribute(attribute), 'off');
      await editor.fill('dela');
      await editor.press('End');
      await page.getByRole('listbox', { name: 'Подсказки Arduino' }).waitFor();
      const suggestion = await page.locator('.arduino-code-suggestions').boundingBox();
      const bounds = await page.locator('.arduino-source-editor').boundingBox();
      assert.ok(
        suggestion.x >= bounds.x && suggestion.x + suggestion.width <= bounds.x + bounds.width + 1,
      );
      for (const ime of [
        { isComposing: true, keyCode: 13 },
        { isComposing: false, keyCode: 229 },
      ]) {
        const accepted = await editor.evaluate((field, flags) => {
          const key = new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'Enter',
            code: 'Enter',
            ...flags,
          });
          return field.dispatchEvent(key);
        }, ime);
        assert.equal(accepted, true, 'IME confirmation must reach the keyboard');
        assert.equal(await editor.inputValue(), 'dela');
        assert.equal(await page.evaluate(() => window.saved.arduinoSource), 'dela');
      }
      await editor.press('Enter');
      assert.equal(await editor.inputValue(), 'delay(1000);\n');
      assert.equal(await page.evaluate(() => window.saved.arduinoSource), 'delay(1000);\n');
      await editor.fill(original);
      await page.locator('.arduino-commands-button').click();
      const ref = page.getByRole('complementary', { name: 'Справочник команд Arduino' });
      const libraries = ref.locator('summary').filter({ hasText: /^Библиотеки$/ });
      await libraries.scrollIntoViewIfNeeded();
      if (width < 500) await libraries.tap();
      else {
        await libraries.focus();
        await page.keyboard.press('Enter');
      }
      assert.equal(await libraries.evaluate((e) => e.parentElement.open), true);
      const servo = ref.locator('summary').filter({ hasText: /^Servo$/ });
      if (width < 500) await servo.tap();
      else {
        await servo.focus();
        await page.keyboard.press('Space');
      }
      assert.equal(await servo.evaluate((e) => e.parentElement.open), true);
      assert.equal(await ref.locator('.arduino-command-library article').count(), 5);
      const search = ref.getByRole('searchbox');
      for (const alias of ['библиотеки', 'libraries', 'сервопривод', 'Servo']) {
        await search.fill(alias);
        assert.equal(await ref.locator('article').count(), 5, alias);
      }
      await search.fill('Servo.read');
      assert.equal(await ref.locator('article').count(), 1);
      await ref.getByRole('button', { name: 'Развернуть описание servo.read()' }).click();
      assert.match(await ref.innerText(), /не измерение положения физического вала/);
      await search.fill('библиотека');
      await editor.press('Control+Home');
      await ref.locator('.arduino-command-drag').filter({ hasText: '#include <Servo.h>' }).click();
      assert.equal(await editor.inputValue(), '#include <Servo.h>\nServo servo;\n' + original);
      // Click inserts at the tracked cursor inside setup, using the same path as ordinary commands.
      const attachAt = (await editor.inputValue()).indexOf('}');
      await editor.evaluate((e, at) => {
        e.focus();
        e.setSelectionRange(at - 1, at - 1);
      }, attachAt);
      await editor.press('ArrowRight');
      await ref.locator('.arduino-command-drag').filter({ hasText: 'servo.attach(pin)' }).click();
      assert.match(await editor.inputValue(), /void setup\(\)\{\nservo.attach\(9\);\n\}/);
      let nativeDrag = null;
      if (width === 1440) {
        const row = ref.locator('.arduino-command-drag').filter({ hasText: 'servo.write(angle)' });
        await row.scrollIntoViewIfNeeded();
        const start = await row.boundingBox();
        const target = await editor.evaluate((e) => {
          const r = e.getBoundingClientRect(),
            style = getComputedStyle(e);
          const line = e.value.split('\n').findIndex((line) => line.includes('// iii'));
          return {
            x: r.x + 80,
            y:
              r.y +
              parseFloat(style.paddingTop) +
              line * parseFloat(style.lineHeight) -
              e.scrollTop +
              2,
          };
        });
        await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
        await page.mouse.down();
        await page.mouse.move(start.x + start.width / 2 + 12, start.y + start.height / 2, {
          steps: 5,
        });
        await page.mouse.move(target.x, target.y, { steps: 25 });
        await page.mouse.move(target.x + 1, target.y, { steps: 2 });
        await page.locator('.arduino-snippet-drop-line').waitFor();
        nativeDrag = await page.locator('.arduino-snippet-drop-line').innerText();
        await page.mouse.up();
        assert.match(
          await editor.inputValue(),
          /void loop\(\)\{\nservo.write\(90\);\n {2}\/\/ iii/,
        );
      }
      assert.match(await editor.inputValue(), /\/\/ iii WWW 123/);
      const saved = await page.evaluate(() => window.saved);
      assert.equal(saved.arduinoSource, await editor.inputValue());
      assert.equal(saved.arduinoWorkspace, await page.evaluate(() => window.fixture.workspace));
      await search.fill('no-such-command');
      assert.match(await ref.innerText(), /Ничего не найдено/);
      await search.fill('random');
      assert.equal(await ref.locator('article.support-supported').count(), 2);
      assert.match(await ref.innerText(), /randomSeed/);
      for (const [query, signature, status] of [
        ['char', 'char marker', 'supported'],
        ['String', 'String label', 'limited'],
        ['Timer1.initialize', 'Timer1.initialize([microseconds])', 'limited'],
        ['Serial.readStringUntil', 'Serial.readStringUntil(delimiter)', 'limited'],
        ['digitalPinToInterrupt', 'digitalPinToInterrupt(pin)', 'supported'],
        ['analogWrite', 'analogWrite(pin, value)', 'limited'],
      ]) {
        await search.fill(query);
        const row = ref.locator('article.support-' + status).filter({ hasText: signature });
        assert.equal(await row.count(), 1);
        const badge = row.locator('.arduino-command-status');
        if (status === 'supported') assert.equal(await badge.count(), 0);
        else assert.equal(await badge.innerText(), 'Работает с ограничениями');
        await row.locator('.arduino-command-expand').click();
        const details = row.locator('.arduino-command-reference-details');
        assert.ok((await details.locator('pre').innerText()).trim().length > 0);
        if (query === 'analogWrite') {
          assert.match(await details.innerText(), /импульс/i);
          assert.doesNotMatch(await details.innerText(), /средн[а-я]+ напряжен/i);
        }
        await row.locator('.arduino-command-expand').click();
      }
      await search.fill('Servo');
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
      );
      await page.screenshot({ path: resolve(output, 'commands-' + width + '.png') });
      receipts.push({ width, nativeDrag, saved });
      // Mixed mode keeps the reference informative and disables every insertion gesture.
      const mixed = await context.newPage();
      activePage = mixed;
      await mixed.route('**/*', (route) =>
        route.fulfill(
          assets.get(route.request().url()) ?? {
            contentType: 'text/html',
            body: panelMarkup,
          },
        ),
      );
      await mixed.goto('https://asa-fixture.invalid/');
      await mixed.addStyleTag({ content: panelCss });
      await mixed.addScriptTag({ content: result.outputFiles[0].text });
      await mixed.evaluate(() => window.fixture.mountPanel('blocks-text'));
      // A clipped SVG path can retain non-zero bounds. Check what actually
      // receives the tap just below the categories before and after hiding.
      const workspace = mixed.getByTestId('arduino-block-workspace');
      await workspace.locator('.blocklySvg').first().waitFor({ state: 'attached' });
      const paletteButton = mixed.locator('.arduino-palette-toggle');
      if ((await paletteButton.getAttribute('aria-expanded')) === 'false')
        await paletteButton.click();
      await mixed.locator('.arduino-block-categories').waitFor({ state: 'visible' });
      const hitsPalette = () =>
        workspace.evaluate((host) => {
          const { left, top } = host.getBoundingClientRect();
          const target = document.elementFromPoint(left + 24, top + 120);
          return Boolean(target?.closest('.blocklyFlyout, .blocklyFlyoutBackground'));
        });
      assert.equal(await hitsPalette(), true);
      await mixed.locator('.arduino-commands-button').click();
      await mixed.getByRole('searchbox', { name: 'Поиск команды Arduino' }).fill('Servo');
      const readonly = mixed.getByRole('textbox', { name: 'Сгенерированный код Arduino' });
      const before = await readonly.inputValue();
      assert.equal(await readonly.getAttribute('readonly'), '');
      const commands = mixed.locator('.arduino-command-library .arduino-command-drag');
      assert.equal(await commands.count(), 5);
      for (const button of await commands.all())
        assert.equal(await button.getAttribute('draggable'), 'false');
      // A real tap must reach the reference even above the open palette.
      if (width < 500) await commands.first().tap();
      else await commands.first().click();
      assert.equal(await readonly.inputValue(), before);
      await mixed.getByRole('button', { name: 'Закрыть справочник команд' }).click();
      await mixed.getByRole('button', { name: 'Скрыть палитру' }).click();
      await mixed.locator('.arduino-block-categories').waitFor({ state: 'hidden' });
      assert.equal(await hitsPalette(), false);
      await context.close();
    }
    await writeFile(resolve(output, 'commands-receipts.json'), JSON.stringify(receipts, null, 2));
    console.log(
      'PASS Commands: keyboard/touch Libraries, search, cursor click, native mouse line drag, preserved text/workspace, read-only mixed at1440/1024/390/320',
    );
  }
  for (const [width, zoom, mobile] of process.argv.some((arg) => arg.startsWith('--commands'))
    ? []
    : [
        [1920, 1, false],
        [1920, 1.1, false],
        [1440, 1, false],
        [1920, 1.25, false],
        [390, 1, true],
        [320, 1, true],
      ]) {
    const context = await browser.newContext({
      viewport: {
        width: Math.floor(width / (mobile ? 1 : zoom)),
        height: Math.floor(900 / (mobile ? 1 : zoom)),
      },
      deviceScaleFactor: mobile ? 1 : zoom,
      isMobile: mobile,
      hasTouch: mobile,
    });
    const page = await context.newPage();
    activePage = page;
    const errors = [];
    await page.route('**/*', async (route) => {
      const asset = assets.get(route.request().url());
      if (asset) await route.fulfill(asset);
      else await route.abort();
    });
    page.on('pageerror', (error) => {
      errors.push(error.message);
      console.log('PAGE_ERROR', error.message);
    });
    await page.setContent(
      '<meta name="viewport" content="width=device-width,initial-scale=1"><base href="https://asa-fixture.invalid/"><style>body{margin:0}#app{width:100vw;height:600px;position:relative}</style><div id="app"></div>',
    );
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: result.outputFiles[0].text });
    const paletteWidth = mobile ? 220 : 290;
    const scale = Math.min(0.75, Math.max(0.45, (0.675 * paletteWidth) / 330)) * 1.25 * zoom;
    await page.evaluate(({ scale, paletteWidth }) => window.fixture.mount(scale, paletteWidth), {
      scale,
      paletteWidth,
    });
    await page.waitForSelector('.blocklyFlyoutScrollbar');
    await page.waitForFunction(() =>
      window.fixture.S.common.getMainWorkspace()?.getBlockById('loop'),
    );
    // Keep one touch session until the context closes. Detaching mid-test
    // resets Chromium's coarse-pointer emulation on this page.
    const native = mobile ? await context.newCDPSession(page) : null;
    for (const category of ['data', 'variables', 'input', 'control', 'output']) {
      await page.getByRole('tab', { name: category, exact: true })[mobile ? 'tap' : 'click']();
      await page.waitForFunction(
        (category) =>
          document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === category,
        category,
        { timeout: 3000 },
      );
      await page.waitForTimeout(100);
      const before = await page.evaluate(() => {
        const w = window.fixture.S.common.getMainWorkspace(),
          f = w.getFlyout();
        const blocks = f.getWorkspace().getTopBlocks(true);
        const last = blocks.at(-1);
        return {
          y: f.getWorkspace().scrollY,
          metrics: f.getWorkspace().getMetrics(),
          last: last?.type,
        };
      });
      assert.equal(await page.locator('.arduino-palette-scroll').count(), 0);
      if (!mobile) {
        await page.mouse.move(80, 350);
        await page.mouse.wheel(0, 30000);
      } else {
        let priorY = before.y;
        for (let swipe = 0; swipe < 18; swipe++) {
          await native.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ x: 2, y: 440 }],
          });
          for (let step = 1; step <= 8; step++)
            await native.send('Input.dispatchTouchEvent', {
              type: 'touchMove',
              touchPoints: [{ x: 2, y: 440 - step * 35 }],
            });
          // End the drag with a stationary finger. Chromium can consume the
          // next tap to cancel a fling when the last move ends at full speed.
          await page.waitForTimeout(140);
          await native.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          const currentY = await page.evaluate(
            () => window.fixture.S.common.getMainWorkspace().getFlyout().getWorkspace().scrollY,
          );
          if (currentY === priorY) break;
          priorY = currentY;
        }
      }
      await page.waitForTimeout(80);
      const after = await page.evaluate(() => {
        const f = window.fixture.S.common.getMainWorkspace().getFlyout();
        const blocks = f.getWorkspace().getTopBlocks(true),
          last = blocks.at(-1);
        const rectangle = last?.getSvgRoot().getBoundingClientRect();
        const host = document.querySelector('.arduino-scratch-host').getBoundingClientRect();
        return {
          y: f.getWorkspace().scrollY,
          bottom: rectangle?.bottom,
          hostBottom: host.bottom,
          overflow: document.documentElement.scrollWidth > innerWidth,
          scrollHeight: f.getWorkspace().getMetrics().scrollHeight,
        };
      });
      assert.equal(after.overflow, false);
      if (before.metrics.contentHeight > before.metrics.viewHeight - 100)
        assert.ok(after.y < before.y, `${width}/${category}: palette must move`);
      assert.ok(
        after.bottom <= after.hostBottom - 60,
        `${width}/${category}: last block hidden behind footer (${JSON.stringify(after)})`,
      );
      // Drag the native scrollbar thumb back to the beginning.
      const handle = page
        .locator('.blocklyFlyoutScrollbar .blocklyScrollbarHandle')
        .filter({ visible: true })
        .last();
      const thumb = (await handle.count()) ? await handle.boundingBox() : null;
      if (thumb && before.metrics.contentHeight > before.metrics.viewHeight - 100) {
        await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
        await page.mouse.down();
        await page.mouse.move(thumb.x + thumb.width / 2, -50, { steps: 10 });
        await page.mouse.up();
      }
      const scrollbarTop = await page.evaluate(
        () => window.fixture.S.common.getMainWorkspace().getFlyout().getWorkspace().scrollY,
      );
      if (thumb && after.y < -2 && ['data', 'variables'].includes(category))
        assert.ok(scrollbarTop > after.y, 'native scrollbar must scroll toward top');
      await page.mouse.move(80, 350);
      await page.mouse.wheel(0, -30000);
      await page.waitForTimeout(50);
      const top = await page.evaluate(
        () => window.fixture.S.common.getMainWorkspace().getFlyout().getWorkspace().scrollY,
      );
      assert.ok(
        Math.abs(top) < 2,
        `${width}/${zoom}/${category}: cannot return to top ${top} thumb ${JSON.stringify(thumb)}`,
      );
      if (!mobile) {
        await page.mouse.move(100, 350);
        await page.mouse.wheel(0, 10000);
        await page.waitForTimeout(70);
        const wheel = await page.evaluate(
          () => window.fixture.S.common.getMainWorkspace().getFlyout().getWorkspace().scrollY,
        );
        if (before.metrics.contentHeight > before.metrics.viewHeight - 100)
          assert.ok(wheel < top, `${category}: native wheel cannot scroll`);
      }
      receipts.push({ width, zoom, mobile, category, scale, before, after, scrollbarTop });
    }

    if (!mobile && width === 1440) await checkBlockCopy(page);
    const rgb = await page.evaluate(() => {
      const { S, A } = window.fixture,
        w = S.common.getMainWorkspace();
      S.Events.disable();
      w.clear();
      const legacy = {
        blocks: {
          blocks: [
            {
              type: 'asa_loop',
              id: 'rgb-loop',
              x: 350,
              y: 20,
              inputs: {
                DO: {
                  block: {
                    type: 'asa_rgb_write',
                    id: 'rgb',
                    fields: { R_PIN: '3', G_PIN: '5', B_PIN: '6', R: '255', G: '80', B: '0' },
                  },
                },
              },
            },
          ],
        },
      };
      S.serialization.workspaces.load(A.migrateLegacyArduinoWorkspaceState(legacy), w);
      A.applyArduinoBlockDefaults(w);
      const rgb = w.getBlockById('rgb');
      for (const b of w.getAllBlocks(false)) {
        b.initSvg();
        b.render();
      }
      const originalCode = A.generateArduinoCode(w),
        names = ['R_PIN', 'G_PIN', 'B_PIN', 'R', 'G', 'B'];
      const defaults = Object.fromEntries(
        names.map((n) => [n, rgb.getInputTargetBlock(n).getFieldValue('VALUE')]),
      );
      const text = rgb.inputList[0].fieldRow[0],
        e = text.getSvgRoot().querySelector('text'),
        style = getComputedStyle(e),
        canvas = document.createElement('canvas').getContext('2d');
      canvas.font = style.font;
      const measured = canvas.measureText(text.getText().replaceAll('\u00a0', ' ')).width;
      const font = {
        computed: style.font,
        shadow: style.textShadow,
        fieldWidth: text.getSize().width,
        canvasWidth: measured,
      };
      const compact = rgb.getHeightWidth();
      w.scroll(w.getFlyout().getWidth() + 20 - 350 * w.scale, 30 - 20 * w.scale);
      S.Events.enable();
      return {
        inline: rgb.getInputsInline(),
        compact,
        font,
        defaults,
        originalCode,
        ids: w
          .getAllBlocks(false)
          .map((b) => b.id)
          .sort(),
      };
    });
    assert.equal(rgb.inline, true);
    assert.ok(rgb.compact.height < 180, JSON.stringify(rgb));
    assert.equal(rgb.font.shadow, 'none');
    assert.ok(Math.abs(rgb.font.fieldWidth - rgb.font.canvasWidth) < 1, JSON.stringify(rgb.font));
    assert.deepEqual(rgb.defaults, {
      R_PIN: '3',
      G_PIN: '5',
      B_PIN: '6',
      R: '255',
      G: '80',
      B: '0',
    });
    assert.match(rgb.originalCode, /analogWrite\(3, 255\)/);
    assert.match(rgb.originalCode, /analogWrite\(5, 80\)/);
    await page
      .locator('.arduino-scratch-host')
      .screenshot({ path: resolve(output, 'rgb-' + width + '-' + zoom + '.png') });
    // Isolate only the native RGB render for a readable crop, including on phones.
    const clip = await page.evaluate(() => {
      const w = window.fixture.S.common.getMainWorkspace(),
        b = w.getBlockById('rgb');
      w.getFlyout().hide();
      const p = b.getRelativeToSurfaceXY();
      w.scroll(12 - p.x * w.scale, 130 - p.y * w.scale);
      const r = b.getSvgRoot().getBoundingClientRect();
      return { x: r.x - 2, y: r.y - 2, width: r.width + 4, height: r.height + 4 };
    });
    await page.screenshot({
      path: resolve(output, 'rgb-crop-' + width + '-' + zoom + '.png'),
      clip,
    });
    await page.evaluate((scale) => {
      const { S, A } = window.fixture;
      S.common.getMainWorkspace().updateToolbox(A.toolboxForCategory('output', [], scale));
    }, scale);
    await page.evaluate(() => {
      const { S, A } = window.fixture,
        w = S.common.getMainWorkspace(),
        rgb = w.getBlockById('rgb');
      S.Events.disable();
      for (const [i, name] of ['R_PIN', 'G_PIN', 'B_PIN', 'R', 'G', 'B'].entries()) {
        const math = w.newBlock('asa_math_add', 'math-' + name),
          pin = w.newBlock(i < 3 ? 'asa_pwm_pin' : 'asa_number', 'value-' + name);
        pin.setFieldValue(i < 3 ? '3' : '20', 'VALUE');
        math.initSvg();
        pin.initSvg();
        A.applyArduinoBlockDefaults(w);
        math.getInput('A').connection.connect(pin.outputConnection);
        rgb.getInput(name).connection.connect(math.outputConnection);
        math.render();
      }
      S.Events.enable();
      w.clearUndo();
      window.rgbCode = A.generateArduinoCode(w);
      window.rgbIds = w
        .getAllBlocks(false)
        .map((b) => b.id)
        .sort();
      S.Events.setGroup(true);
      rgb.getInputTargetBlock('R').getInputTargetBlock('A').setFieldValue('21', 'VALUE');
      S.Events.setGroup(false);
    });
    await page.waitForTimeout(70);
    const nested = await page.evaluate(() => {
      const { S, A } = window.fixture,
        w = S.common.getMainWorkspace();
      w.undo(false);
      const undone = A.generateArduinoCode(w) === window.rgbCode;
      w.undo(true);
      const redone = A.generateArduinoCode(w) !== window.rgbCode;
      w.undo(false);
      const saved = S.serialization.workspaces.save(w);
      w.clear();
      S.serialization.workspaces.load(A.migrateLegacyArduinoWorkspaceState(saved), w);
      A.applyArduinoBlockDefaults(w);
      const rgb = w.getBlockById('rgb');
      return {
        undone,
        redone,
        code: A.generateArduinoCode(w) === window.rgbCode,
        ids:
          JSON.stringify(
            w
              .getAllBlocks(false)
              .map((b) => b.id)
              .sort(),
          ) === JSON.stringify(window.rgbIds),
        slots: ['R_PIN', 'G_PIN', 'B_PIN', 'R', 'G', 'B'].every(
          (n) => rgb.getInputTargetBlock(n).type === 'asa_math_add',
        ),
      };
    });
    assert.deepEqual(nested, { undone: true, redone: true, code: true, ids: true, slots: true });
    receipts.push({ width, zoom, mobile, rgb, nested });
    if (mobile) {
      await page.getByRole('tab', { name: 'data', exact: true }).tap();
      await page.waitForTimeout(150);
      await page.evaluate(() => {
        const w = window.fixture.S.common.getMainWorkspace().getFlyout().getWorkspace();
        w.scroll(w.scrollX, 0);
      });
      {
        const touch = native;
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: 2, y: 450 }],
        });
        for (let step = 1; step <= 10; step++)
          await touch.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x: 2, y: 450 - step * 20 }],
          });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.waitForTimeout(80);
        const touchY = await page.evaluate(
          () => window.fixture.S.common.getMainWorkspace().getFlyout().getWorkspace().scrollY,
        );
        assert.ok(touchY < 0, `native touch swipe cannot scroll`);
      }
      await page.waitForTimeout(550);
    }
    {
      const point = await page.evaluate(() => {
        const { S, A } = window.fixture,
          w = S.common.getMainWorkspace();
        S.Events.disable();
        w.clear();
        const b = w.newBlock('asa_digital_write');
        A.applyArduinoBlockDefaults(w);
        b.initSvg();
        b.render();
        b.moveBy(450, 120);
        const pin = b.getInputTargetBlock('PIN');
        let r = pin.getField('VALUE').getSvgRoot().getBoundingClientRect();
        const desired = Math.min(innerWidth - 35, w.getFlyout().getWidth() + 100);
        w.scroll(w.scrollX + desired - (r.x + r.width / 2), w.scrollY + 180 - (r.y + r.height / 2));
        r = pin.getField('VALUE').getSvgRoot().getBoundingClientRect();
        window.pinUnderTest = pin;
        S.Events.enable();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      if (mobile) await page.touchscreen.tap(point.x, point.y);
      else await page.mouse.click(point.x, point.y);
      await page.waitForSelector('.blocklyMenuItem');
      // Measure the final hit boxes after Blockly slides the menu into place.
      await page.locator('.blocklyDropDownDiv:visible').evaluate(async (menu) => {
        await Promise.all(
          menu.getAnimations({ subtree: true }).map((animation) => animation.finished),
        );
      });
      assert.equal(
        await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches),
        mobile,
      );
      const menu = await page
        .locator('.blocklyMenuItem')
        .evaluateAll((nodes) =>
          nodes.map((n) => ({ text: n.textContent, height: n.getBoundingClientRect().height })),
        );
      assert.equal(menu.length, 20);
      assert.ok(
        menu.every((item) => (mobile ? item.height >= 44 : item.height <= 32)),
        JSON.stringify(menu),
      );
      assert.deepEqual(
        menu.slice(-6).map((item) => item.text.trim()),
        ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'],
      );
      const last = page.locator('.blocklyMenuItem').filter({ hasText: /^A5$/ });
      await last.scrollIntoViewIfNeeded();
      if (mobile) await last.tap();
      else await last.click();
      assert.equal(await page.evaluate(() => window.pinUnderTest.getFieldValue('VALUE')), 'A5');
      receipts.push({ width, zoom, mobile, pinMenu: menu });
    }
    if (!mobile && width === 1440)
      for (const type of ['asa_number', 'asa_var_get', 'asa_math_add', 'asa_compare_eq']) {
        const points = await page.evaluate((type) => {
          const { S, A } = window.fixture,
            w = S.common.getMainWorkspace();
          S.Events.disable();
          w.clear();
          const loop = w.newBlock('asa_loop'),
            target = w.newBlock('asa_digital_write');
          loop.getInput('DO').connection.connect(target.previousConnection);
          const dragged = w.newBlock(type);
          if (type === 'asa_number') dragged.setFieldValue('13', 'VALUE');
          if (type === 'asa_var_get')
            dragged.setFieldValue(w.getVariableMap().createVariable('port').getId(), 'NAME');
          A.applyArduinoBlockDefaults(w);
          target.getInputTargetBlock('PIN').setFieldValue('A5', 'VALUE');
          for (const b of w.getAllBlocks(false)) {
            b.initSvg();
            b.render();
          }
          loop.moveBy(450, 80);
          dragged.moveBy(450, 350);
          const box = dragged.getSvgRoot().getBoundingClientRect();
          const start = { x: box.x + 24, y: box.y + 2 };
          const output = dragged.outputConnection.getOffsetInBlock(),
            sourcePosition = dragged.getRelativeToSurfaceXY();
          const input = target.getInput('PIN').connection.getOffsetInBlock(),
            targetPosition = target.getRelativeToSurfaceXY();
          const p = w.getParentSvg().createSVGPoint(),
            matrix = w.getCanvas().getScreenCTM();
          p.x = sourcePosition.x + output.x;
          p.y = sourcePosition.y + output.y;
          const origin = p.matrixTransform(matrix);
          p.x = targetPosition.x + input.x;
          p.y = targetPosition.y + input.y;
          const destination = p.matrixTransform(matrix);
          window.dragTarget = target;
          window.dragValue = dragged;
          S.Events.enable();
          return {
            start,
            end: { x: destination.x + start.x - origin.x, y: destination.y + start.y - origin.y },
          };
        }, type);
        await page.mouse.move(points.start.x, points.start.y);
        await page.mouse.down();
        await page.mouse.move(points.start.x + 12, points.start.y + 12, { steps: 4 });
        await page.mouse.move(points.end.x, points.end.y, { steps: 24 });
        await page.mouse.up();
        const nativeResult = await page.evaluate(() => {
          const w = window.fixture.S.common.getMainWorkspace(),
            a = window.dragTarget.getInput('PIN').connection,
            b = window.dragValue.outputConnection;
          return {
            connected: a.targetBlock() === window.dragValue,
            checker: w.connectionChecker.constructor.name,
            checks: w.connectionChecker.doTypeChecks(a, b),
            reason: w.connectionChecker.canConnectWithReason(b, a, true, 10000),
            baseDrag: String(window.fixture.S.ConnectionChecker.prototype.doDragChecks).slice(
              0,
              3500,
            ),
            reasons: Object.fromEntries(
              ['REASON_SHADOW_PARENT', 'REASON_DRAG_CHECKS_FAILED', 'REASON_CHECKS_FAILED'].map(
                (k) => [k, window.fixture.S.Connection[k]],
              ),
            ),
            dragCheck: String(w.connectionChecker.doDragChecks).slice(0, 1800),
          };
        });
        assert.equal(
          nativeResult.connected,
          true,
          `native pin drag ${type}: ${JSON.stringify(nativeResult)}`,
        );
        await page.waitForTimeout(220);
        await page
          .locator('#app')
          .screenshot({ path: resolve(output, `pin-${type}-${width}-${zoom}.png`) });
        const connected = await page.evaluate(() => {
          const { S, A } = window.fixture,
            w = S.common.getMainWorkspace(),
            saved = S.serialization.workspaces.save(w);
          const targetId = window.dragTarget.id,
            valueId = window.dragValue.id,
            source = A.generateArduinoCode(w);
          w.clear();
          S.serialization.workspaces.load(
            A.migrateLegacyArduinoWorkspaceState(JSON.parse(JSON.stringify(saved))),
            w,
          );
          A.applyArduinoBlockDefaults(w);
          const same =
            w.getBlockById(targetId).getInputTargetBlock('PIN').id === valueId &&
            A.generateArduinoCode(w) === source;
          w.getBlockById(valueId).dispose();
          const pin = w.getBlockById(targetId).getInputTargetBlock('PIN');
          return { same, dropdownRestored: pin.isShadow() && pin.getFieldValue('VALUE') === 'A5' };
        });
        assert.deepEqual(connected, { same: true, dropdownRestored: true });
        receipts.push({ width, zoom, type, nativePinDrag: connected });
      }
    await page.screenshot({ path: resolve(output, `editor-${width}-${zoom}.png`) });

    assert.deepEqual(errors, []);
    const panel = await context.newPage();
    await panel.route('**/*', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body: panelMarkup,
      }),
    );
    await panel.goto('https://asa-fixture.invalid/');
    await panel.addStyleTag({ content: panelCss });
    await panel.addScriptTag({ content: result.outputFiles[0].text });
    await panel.evaluate(() => window.fixture.mountPanel());
    await panel.locator('textarea').waitFor();
    const typography = await panel.evaluate(() => {
      const selectors = ['textarea', '.arduino-code-highlight', '.arduino-code-gutter'];
      const styles = selectors.map((q) => {
        const e = document.querySelector(q),
          s = getComputedStyle(e),
          r = e.getBoundingClientRect();
        return {
          font: s.font,
          lineHeight: s.lineHeight,
          paddingTop: s.paddingTop,
          paddingBottom: s.paddingBottom,
          height: r.height,
          left: r.left,
          width: r.width,
        };
      });
      const canvas = document.createElement('canvas').getContext('2d');
      canvas.font = styles[0].font;
      const summary = getComputedStyle(document.querySelector('.arduino-mode-menu summary'));
      return {
        styles,
        summary: { font: summary.font, lineHeight: summary.lineHeight },
        monoWidths: ['iiii', 'WWWW', '1234'].map((t) => canvas.measureText(t).width),
      };
    });
    const lines = (await panel.locator('textarea').inputValue()).split('\n').length;
    assert.ok(
      typography.styles[0].height >= lines * parseFloat(typography.styles[0].lineHeight),
      'the text area must fit the example on screen at ' + width + '/' + zoom,
    );
    assert.equal(typography.styles[0].font, typography.styles[1].font);
    assert.equal(typography.styles[0].font, typography.styles[2].font);
    for (const layer of typography.styles.slice(1)) {
      assert.equal(layer.paddingTop, typography.styles[0].paddingTop);
      assert.equal(layer.paddingBottom, typography.styles[0].paddingBottom);
    }
    assert.equal(typography.styles[0].left, typography.styles[1].left);
    assert.equal(typography.styles[0].width, typography.styles[1].width);
    assert.ok(Math.max(...typography.monoWidths) - Math.min(...typography.monoWidths) < 0.01);
    assert.ok(parseFloat(typography.summary.lineHeight) >= 17);
    await panel.locator('textarea').evaluate((e) => {
      e.focus();
      e.setSelectionRange(5, 10);
    });
    assert.deepEqual(
      await panel.locator('textarea').evaluate((e) => [e.selectionStart, e.selectionEnd]),
      [5, 10],
    );
    await panel.screenshot({ path: resolve(output, 'code-' + width + '-' + zoom + '.png') });
    const text = panel.locator('textarea');
    const rover = await panel.evaluate(() => window.roverSketch);
    await text.fill(rover);
    const numbers = rover
      .split('\n')
      .map((_, index) => index + 1)
      .join('\n');
    for (const bottom of [false, true, false]) {
      await text.evaluate((area, end) => {
        area.scrollTop = end ? area.scrollHeight : 0;
      }, bottom);
      await panel.waitForFunction((end) => {
        const area = document.querySelector('textarea');
        const highlight = document.querySelector('.arduino-code-highlight');
        const gutter = document.querySelector('.arduino-code-gutter');
        const first = highlight.querySelector('.arduino-code-line:first-child .token-preprocessor');
        const last = highlight.querySelector('.arduino-code-line:nth-last-child(2) .token-builtin');
        return (
          Math.abs(area.scrollTop - highlight.scrollTop) <= 1 &&
          Math.abs(area.scrollTop - gutter.scrollTop) <= 1 &&
          (end ? !first && last?.textContent === 'delay' : first && !last)
        );
      }, bottom);
      assert.equal(await panel.locator('.arduino-code-highlight').textContent(), rover + '\n');
      assert.equal(await panel.locator('.arduino-code-gutter').textContent(), numbers);
      assert.equal(await text.inputValue(), rover);
    }
    // A long line outside the token window still determines the native
    // horizontal scroll range. The mirror must follow it in both directions.
    await text.fill(rover + '// ' + 'x'.repeat(350));
    for (const left of [900, 0]) {
      await text.evaluate((area, x) => {
        area.scrollTop = 0;
        area.scrollLeft = x;
      }, left);
      await panel.waitForFunction((x) => {
        const area = document.querySelector('.arduino-source-editor textarea');
        const highlight = document.querySelector('.arduino-code-highlight');
        const last = highlight.querySelector('.arduino-code-line:last-child');
        return (
          Math.abs(area.scrollLeft - x) <= 1 &&
          Math.abs(area.scrollLeft - highlight.scrollLeft) <= 1 &&
          getComputedStyle(last).contentVisibility === (x ? 'visible' : 'hidden')
        );
      }, left);
    }
    await text.fill('// ' + 'x'.repeat(350) + '\n' + rover);
    await text.evaluate((area) => {
      area.scrollLeft = 0;
      area.scrollTop = area.scrollHeight;
    });
    await panel.waitForFunction(() => {
      const area = document.querySelector('.arduino-source-editor textarea');
      const highlight = document.querySelector('.arduino-code-highlight');
      const gutter = document.querySelector('.arduino-code-gutter');
      return (
        area.scrollTop > 0 &&
        area.scrollLeft === 0 &&
        Math.abs(area.scrollTop - highlight.scrollTop) <= 1 &&
        Math.abs(area.scrollTop - gutter.scrollTop) <= 1 &&
        getComputedStyle(highlight.firstElementChild).contentVisibility === 'visible'
      );
    });
    receipts.push({ width, zoom, mobile, typography });
    await panel.close();
    await context.close();
  }
  if (!process.argv.some((arg) => arg.startsWith('--commands'))) {
    await writeFile(resolve(output, 'receipts.json'), JSON.stringify(receipts, null, 2));
    console.log(
      `PASS ${receipts.length} real-component palette/menu checks across Full HD effective100/110/125 and1440/390/320 (CSS viewport/DPR emulation, not browser Ctrl zoom)`,
    );
  }
} catch (error) {
  await activePage?.screenshot({ path: resolve(output, 'failure.png') });
  await writeFile(
    resolve(output, 'failure.json'),
    JSON.stringify({ error: String(error), receipts }, null, 2),
  );
  throw error;
} finally {
  await browser.close();
}
