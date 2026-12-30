/* global window,document,console,innerWidth,process */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

async function reopen(page, id) {
  await page.evaluate((id) => {
    window.previous = window.wb;
    window.openCase(id);
  }, id);
  await page.waitForFunction(() => window.wb !== window.previous && window.wb?.status === 'ready');
  await page.evaluate(() => {
    delete window.previous;
  });
}

async function closeLibrary(page) {
  if (await page.evaluate(() => window.wb.libraryOpen))
    await page.getByRole('button', { name: 'Свернуть библиотеку' }).click();
  await page.waitForFunction(() => !window.wb.libraryOpen);
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .querySelector('.workbench-stage')
        .getAnimations()
        .map((a) => a.finished),
    ),
  );
}

async function buildFromMenu({ open, out }, width, height, id) {
  const page = await open(width, height);
  page.setDefaultTimeout(30000);
  const title =
    id === 'rover' ? 'Робот' : id === 'four-digits' ? 'Четыре цифры' : 'Два мотор-редуктора';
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
  assert.deepEqual(before, id === 'rover' ? [11, 33] : id === 'four-digits' ? [23, 58] : [8, 16]);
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
  await reopen(page, id);
  assert.deepEqual(await content(), snapshot);
  const second = await choose();
  assert.ok(await second.isEnabled());
  const viewport = await page.evaluate(() => window.wb.viewport);
  await second.scrollIntoViewIfNeeded();
  if (width <= 980) await second.tap();
  else await second.click();
  await page.waitForFunction(() => window.wb.canUndo && !window.wb.libraryOpen);
  const combined = await content();
  assert.deepEqual(
    await count(),
    before.map((n) => 2 * n),
  );
  assert.deepEqual(combined.components.slice(0, before[0]), snapshot.components);
  assert.deepEqual(combined.connections.slice(0, before[1]), snapshot.connections);
  assert.deepEqual(await page.evaluate(() => window.wb.viewport), viewport);
  await page.evaluate(() => window.wb.undo());
  await page.waitForFunction(() => window.wb.canRedo);
  assert.deepEqual(await content(), snapshot);
  await page.evaluate(() => window.wb.redo());
  await page.waitForFunction(() => !window.wb.canRedo);
  assert.deepEqual(await content(), combined);
  await page.evaluate(() => window.wb.saveNow());
  assert.equal(await page.evaluate(() => window.wb.saveStatus), 'saved');
  await page.evaluate(() => window.wb.undo());
  await page.waitForFunction(() => window.wb.canRedo);
  assert.deepEqual(await content(), snapshot);
  await page.evaluate(() => window.wb.saveNow());
  assert.equal(await page.evaluate(() => window.wb.saveStatus), 'saved');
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
  assert.ok(await (await choose()).isDisabled());
  await closeLibrary(page);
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
      assert.ok(
        rpm.every((x) => x * (side === 'left' ? 1 : -1) > 100),
        [w, side, ...rpm].join(' '),
      );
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
async function digitalLinePair({ page, press, select, closePanel, speeds, surface, shot }) {
  const control = (name) => page.getByLabel(name, { exact: true });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await press(button('Закрыть редактор кода'));
  await press(button('Остановить моделирование'));
  await page.waitForFunction(() => window.wb.simulationStatus === 'stopped');
  const wiring = () => page.evaluate(() => window.wb.document.connections);
  const original = await wiring();
  const output = control('Выход датчика линии');
  const threshold = control('Порог отражения');
  // Distinct thresholds prove that each sensor owns its setting across saves.
  for (const [id, value] of [
    ['lineL', '63'],
    ['lineR', '37'],
  ]) {
    await select(id);
    assert.equal(await output.inputValue(), 'reflectance-v1');
    const probe = page
      .locator('[data-component-id="' + id + '"]')
      .getByTestId('line-sensor-surface');
    assert.equal(await probe.getAttribute('data-output'), 'AO');
    await output.selectOption('digital-v1');
    assert.equal(await threshold.inputValue(), '50');
    assert.equal(await probe.getAttribute('data-output'), 'DO');
    await threshold.fill(value);
    assert.equal(await threshold.inputValue(), value);
  }
  await shot('digital-settings');
  await closePanel();
  await press(button('Сохранить проект'));
  await page.waitForFunction(() => window.wb.saveStatus === 'saved');
  await reopen(page, 'rover');
  assert.deepEqual(await wiring(), original);
  assert.deepEqual(
    await page.evaluate(() =>
      ['lineL', 'lineR'].map((id) => {
        const state = window.wb.document.components.find((c) => c.id === id).stateProperties;
        return [state.lineSensor, state.lineThresholdPercent];
      }),
    ),
    [
      ['digital-v1', 63],
      ['digital-v1', 37],
    ],
  );
  await closeLibrary(page);
  await press(button('Начать моделирование'));
  // Read the same sketch's actual ADC samples, so a plain analogue sensor
  // passing the sketch's >512 test cannot masquerade as a digital output.
  const expectDrive = async (leftHigh, rightHigh, left, right) => {
    await speeds(left, right);
    await page.waitForFunction(
      ([a, b, l, r]) => {
        const log = window.wb.arduinoSerialByBoard.uno?.tx.map((e) => e.text).join('');
        const match = /A0\/A1 (\d+)\/(\d+)\s+L\/R (-?\d+)\/(-?\d+)\s*$/.exec(log);
        if (!match) return false;
        const matches = (high, sample) => (high ? sample > 1010 : sample < 10);
        return (
          matches(a, Number(match[1])) &&
          matches(b, Number(match[2])) &&
          Number(match[3]) === l &&
          Number(match[4]) === r
        );
      },
      [leftHigh, rightHigh, left, right],
    );
  };
  await expectDrive(false, false, 1, 1);
  await select('lineL');
  const reflectance = control('Отражение поверхности');
  const reading = page.getByTestId('line-sensor-digital-reading');
  await reflectance.fill('62');
  await expectDrive(true, false, -1, 1);
  assert.match(await reading.textContent(), /HIGH/);
  await shot('digital-turn');
  await reflectance.fill('63');
  await expectDrive(false, false, 1, 1);
  assert.match(await reading.textContent(), /LOW/);
  await shot('digital-threshold');
  await select('lineR');
  await reflectance.fill('36');
  await expectDrive(false, true, 1, -1);
  await shot('digital-right');
  await select('lineL');
  await surface('Линия');
  await expectDrive(true, true, 0, 0);
  await shot('digital-stop');
  await surface('Фон');
  await expectDrive(false, true, 1, -1);
  await select('lineR');
  await reflectance.fill('37');
  await expectDrive(false, false, 1, 1);
}

async function rover(host, w, h) {
  const { page, point, shot } = await buildFromMenu(host, w, h, 'rover');
  const mobile = w <= 980;
  const press = (control) => (mobile ? control.tap() : control.click());
  const closePanel = async () => {
    const collapse = page.getByRole('button', { name: 'Свернуть параметры компонента' });
    if (await collapse.isVisible()) await press(collapse);
  };
  const select = async (id) => {
    await closePanel();
    const { x, y } = await point(id);
    if (mobile) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    await page.waitForFunction((id) => window.wb.selectedComponent?.id === id, id);
    if (mobile) await press(page.getByRole('button', { name: 'Открыть параметры компонента' }));
  };
  const speeds = (left, right) =>
    page.waitForFunction(
      (expected) => {
        const frames = Array.from(document.querySelectorAll('[data-output-rpm]'));
        return (
          frames.length === 2 &&
          frames.every((el, i) => {
            const rpm = Number(el.dataset.outputRpm);
            return expected[i] === 0 ? Math.abs(rpm) < 1 : rpm * expected[i] > 100;
          })
        );
      },
      [left, right],
    );
  const surface = (name) =>
    press(page.getByTestId('line-sensor-controls').getByRole('button', { name, exact: true }));
  const distance = (value) =>
    page.getByLabel('Расстояние ультразвукового датчика, м', { exact: true }).fill(value);
  try {
    await speeds(1, 1);
    await shot('running');
    await select('lineL');
    await surface('Линия');
    await speeds(-1, 1);
    await shot('line');
    await surface('Фон');
    await speeds(1, 1);
    await select('lineR');
    await surface('Линия');
    await speeds(1, -1);
    await select('lineL');
    await surface('Линия');
    await speeds(0, 0);
    await surface('Фон');
    await speeds(1, -1);
    await select('lineR');
    await surface('Фон');
    await speeds(1, 1);
    await select('front');
    await distance('0.12');
    await speeds(-1, -1);
    await shot('distance');
    await select('rear');
    await distance('0.1');
    await speeds(0, 0);
    await select('front');
    await distance('1.2');
    await speeds(1, 1);
    await select('rear');
    await distance('0.5');
    await closePanel();
    await press(page.getByRole('button', { name: 'Открыть редактор кода' }));
    const editor = page.getByLabel('Код Arduino C++', { exact: true });
    await editor.waitFor();
    assert.match(await editor.inputValue(), /pulseIn/);
    const serial = page.locator('.arduino-serial-title');
    if ((await serial.getAttribute('aria-expanded')) === 'false') await press(serial);
    const input = page.getByLabel('Сообщение в последовательный порт');
    const send = async (text) => {
      await input.fill(text);
      await press(page.getByRole('button', { name: 'Отпр.', exact: true }));
    };
    const angles = (lift, claw) =>
      page.waitForFunction(
        (expected) =>
          ['lift', 'claw'].every((name, i) => {
            const servo = document.querySelector(
              '[data-component-id="' + name + '"] [data-servo-angle-degrees]',
            );
            return servo && Math.abs(Number(servo.dataset.servoAngleDegrees) - expected[i]) < 1;
          }),
        [lift, claw],
      );
    for (const [command, left, right] of [
      ['L', -1, 1],
      ['R', 1, -1],
      ['F', 1, 1],
      ['B', -1, -1],
      ['S', 0, 0],
    ]) {
      await send(command);
      await speeds(left, right);
    }
    await send('UC');
    await angles(130, 40);
    await send('DO');
    await angles(45, 130);
    await send('A');
    await speeds(1, 1);
    await page.evaluate(() => window.wb.saveNow());
    await page.waitForFunction(() => window.wb.saveStatus === 'saved');
    // The sketch prints once per 200 ms. Wait for telemetry from the restored
    // automatic mode, so the last displayed speed agrees with both wheels.
    await page.waitForFunction(() =>
      /cm 120\/50\s+A0\/A1 102\/102\s+L\/R 1\/1\s*$/.test(
        document.querySelector('.arduino-serial-output').textContent,
      ),
    );
    assert.equal(await page.evaluate(() => window.wb.simulationStatus), 'running');
    await page.waitForFunction(() => {
      const row = Array.from(document.querySelectorAll('.arduino-serial-monitor.open form > *'));
      return (
        row.length === 4 &&
        row.every((el) => {
          const b = el.getBoundingClientRect();
          return (
            b.width > 0 &&
            b.height > 0 &&
            b.left >= 0 &&
            b.right <= innerWidth + 1 &&
            b.bottom <= window.innerHeight + 1
          );
        }) &&
        document.querySelector('.arduino-serial-output').clientHeight >= 38
      );
    });
    const fits = await input.evaluate((field) => {
      const style = window.getComputedStyle(field);
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.font = style.font;
      return (
        ctx.measureText(field.placeholder).width +
          parseFloat(style.paddingLeft) +
          parseFloat(style.paddingRight) <=
        field.clientWidth
      );
    });
    assert.ok(fits, 'Serial input placeholder clipped at ' + w);
    await shot('serial');
    console.log('Rover', w, 'line L/R, front, rear, Serial, lift, claw');
    if (w === 390 || w === 1440) {
      await digitalLinePair({ page, press, select, closePanel, speeds, surface, shot });
      console.log('Rover', w, 'AO → DO, save and reopen, left, right, stop, threshold');
    }
  } finally {
    await page.close();
  }
}
export async function checkAssemblies(host) {
  for (const [w, h] of [
    [320, 568],
    [390, 844],
    [568, 320],
    [1440, 900],
  ])
    await rover(host, w, h);
  if (process.argv.includes('--rover')) return;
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
