/* global window,document,console,innerWidth */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

async function buildFromMenu({ open, out }, width, height, id) {
  const page = await open(width, height);
  page.setDefaultTimeout(30000);
  const title = id === 'four-digits' ? 'Четыре цифры' : 'Два мотор-редуктора';
  await page.evaluate(
    ({ id, title }) => {
      window.cases.push({
        id,
        title,
        doc: {
          schemaVersion: 4,
          components: [],
          connections: [],
          viewport: { x: 0, y: 0, zoom: 1 },
          simulation: { running: false, maxIterations: 24 },
        },
      });
      window.openCase(id);
    },
    { id, title },
  );
  await page.waitForFunction(() => window.wb?.status === 'ready');
  const shot = (label) =>
    page.screenshot({ path: resolve(out, id + '-' + width + '-' + label + '.png') });
  const choose = async () => {
    if (!(await page.evaluate(() => window.wb.libraryOpen)))
      await page.getByRole('button', { name: 'Открыть библиотеку' }).click();
    await page.getByLabel('Категория компонентов', { exact: true }).selectOption('assemblies');
    const button = page.locator('[data-assembly="' + id + '"]');
    await button.waitFor();
    return button;
  };
  const add = await choose();
  await add.scrollIntoViewIfNeeded();
  await page.evaluate(() =>
    Promise.all(Array.from(document.images).map((i) => i.decode().catch(() => null))),
  );
  await shot('menu');
  if (width <= 980) await add.tap();
  else await add.click();
  await page.waitForFunction(() => window.wb.canUndo && !window.wb.libraryOpen);
  const count = () =>
    page.evaluate(() => [
      window.wb.document.components.length,
      window.wb.document.connections.length,
    ]);
  const before = await count();
  assert.deepEqual(before, id === 'four-digits' ? [23, 58] : [8, 16]);
  await page.evaluate(() => window.wb.undo());
  await page.waitForFunction(() => window.wb.canRedo);
  assert.deepEqual(await count(), [0, 0]);
  await page.evaluate(() => window.wb.redo());
  await page.waitForFunction(() => window.wb.canUndo);
  assert.deepEqual(await count(), before);
  await page.evaluate(() => window.wb.saveNow());
  assert.equal(await page.evaluate(() => window.wb.saveStatus), 'saved');
  const content = () =>
    page.evaluate(() => {
      const { components, connections } = window.wb.document;
      return { components, connections };
    });
  const snapshot = await content();
  // A fresh editor must load the document passed through saveDraft.
  await page.evaluate((id) => {
    window.previous = window.wb;
    window.openCase(id);
  }, id);
  await page.waitForFunction(() => window.wb !== window.previous && window.wb?.status === 'ready');
  assert.deepEqual(await content(), snapshot);
  await page.evaluate(() => {
    delete window.previous;
  });
  assert.ok(await (await choose()).isDisabled());
  await page.getByRole('button', { name: 'Свернуть библиотеку' }).click();
  await page.waitForFunction(() => !window.wb.libraryOpen);
  // Exercise the restored viewport without manually re-fitting the project.
  await page.waitForFunction(() => {
    const parts = Array.from(
      document.querySelectorAll('[data-testid=schematic-component] > .workbench-part'),
    );
    const bounds = parts[0]?.ownerSVGElement?.getBoundingClientRect();
    return (
      bounds &&
      parts.every((part) => {
        const box = part.getBoundingClientRect();
        return (
          box.width > 0 &&
          box.left >= bounds.left - 1 &&
          box.right <= bounds.right + 1 &&
          box.top >= bounds.top - 1 &&
          box.bottom <= bounds.bottom + 1
        );
      })
    );
  });
  await page.evaluate(() => window.wb.toggleSimulation());
  const advance = async (ms) => {
    const end = (await page.evaluate(() => window.wb.simulationTimeMs)) + ms;
    await page.waitForFunction((end) => window.wb.simulationTimeMs >= end, end);
    assert.equal(await page.evaluate(() => window.wb.simulationStatus), 'running');
  };
  await advance(140);
  const point = async (part, x = 0.5, y = 0.5) => {
    const b = await page
      .locator(
        '[data-testid=schematic-component][data-component-id=' + part + '] > .workbench-part',
      )
      .first()
      .boundingBox();
    assert.ok(b);
    return { x: b.x + b.width * x, y: b.y + b.height * y };
  };
  return { page, shot, advance, point };
}

async function digits(host, w, h) {
  const { page, shot, advance, point } = await buildFromMenu(host, w, h, 'four-digits');
  try {
    const read = async (label, expected) => {
      const glyphs = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-testid="seven-segment-state"]'), (n) =>
          Array.from(n.querySelectorAll('[data-segment]'))
            .filter((e) => Number(e.getAttribute('opacity')) > 0.01)
            .map((e) => e.getAttribute('data-segment'))
            .join(''),
        ),
      );
      const shown = glyphs
        .map((s) =>
          [
            'abcdef',
            'bc',
            'abdeg',
            'abcdg',
            'bcfg',
            'acdfg',
            'acdefg',
            'abc',
            'abcdefg',
            'abcdfg',
          ].indexOf(s),
        )
        .join('');
      assert.equal(shown, expected, label + ' ' + w);
      if (label) await shot(label);
    };
    const tap = async (part, sign = 0) => {
      const { x, y } = await point(part, 0.5 + sign * 0.16, sign ? 0.7 : 0.5);
      if (w <= 980) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await advance(160);
    };
    await read('mid', '0511');
    await tap('pot', -1);
    await read('minimum', '0000');
    await tap('pot', 1);
    await read('maximum', '1024');
    const key = await point('key');
    await tap('key');
    await read('reverse', '0000');
    const next = await point('key');
    assert.ok(
      Math.hypot(next.x - key.x, next.y - key.y) < 1,
      'Moving target after knob input ' + w,
    );
    await tap('pot', -1);
    await read('reverse-max', '1024');
    await tap('key');
    await read('reset', '0000');
    if (w === 390) {
      // Each burst hits the same point, without looking up a moved button.
      for (const [n, value] of [
        [1, '1024'],
        [2, '1024'],
        [3, '0000'],
      ]) {
        for (let i = 0; i < n; i++) await page.touchscreen.tap(key.x, key.y);
        await advance(300);
        await read(null, value);
      }
    }
    await page.getByRole('button', { name: 'Открыть редактор кода' }).click();
    await page.waitForFunction(() =>
      document.querySelector('.blocklyBlockCanvas .blocklyDraggable'),
    );
    await page.evaluate(
      () =>
        new Promise((r) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(() => r(true))),
        ),
    );
    const fits = await page.evaluate(() => {
      const host = document.querySelector('.arduino-block-editor').getBoundingClientRect();
      const blocks = document
        .querySelector('.blocklySvg>.blocklyWorkspace>.blocklyBlockCanvas')
        .getBoundingClientRect();
      return (
        document.body.scrollWidth <= innerWidth &&
        blocks.left >= host.left - 1 &&
        blocks.right <= host.right + 1 &&
        blocks.top >= host.top - 1 &&
        blocks.bottom <= host.bottom + 1
      );
    });
    await shot('blocks');
    assert.ok(fits, 'Block bounds ' + w);
    if (w <= 980) {
      await page.getByRole('button', { name: 'Палитра', exact: true }).click();
      await page.getByRole('button', { name: 'Скрыть палитру' }).click();
    }
    console.log('Display', w, '×', h, '0511 0000 1024 0000 1024 0000');
  } finally {
    await page.close();
  }
}
async function drive(host, w, h) {
  const { page, advance, point, shot } = await buildFromMenu(host, w, h, 'reverse-pair');
  try {
    const touch = w <= 980 ? await page.context().newCDPSession(page) : null;
    const speeds = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-output-rpm]'), (e) =>
          Number(e.dataset.outputRpm),
        ),
      );
    for (const side of ['left', 'right']) {
      const pos = await point(side);
      if (touch)
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pos] });
      else {
        await page.mouse.move(pos.x, pos.y);
        await page.mouse.down();
      }
      await advance(350);
      const rpm = await speeds();
      assert.equal(rpm.length, 2);
      assert.ok(rpm.every((x) => x * (side === 'left' ? 1 : -1) > 100));
      await shot(side);
      if (touch)
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      else await page.mouse.up();
      await advance(550);
      assert.ok((await speeds()).every((r) => Math.abs(r) < 1));
      console.log('L298N', w, side, rpm);
    }
  } finally {
    await page.close();
  }
}
export async function checkAssemblies(host) {
  for (const [w, h] of [
    [320, 568],
    [390, 844],
    [720, 360],
    [1024, 768],
    [1440, 900],
  ])
    await digits(host, w, h);
  for (const [w, h] of [
    [390, 844],
    [1440, 900],
  ])
    await drive(host, w, h);
}
