/* global document,console,process,HTMLCanvasElement,window */
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { checkArduinoLab } from './studio-arduino-lab.browser.mjs';
import { checkArduinoCode } from './studio-arduino-code.browser.mjs';
import { checkFieldSurface } from './studio-surface.browser.mjs';
import { checkCargoField } from './studio-cargo-field.browser.mjs';
import { checkStackDrag } from './studio-stack-drag.browser.mjs';
import { checkTyreTest } from './studio-tyre-test.browser.mjs';
import { checkContinuous } from './studio-continuous.browser.mjs';
import { checkCalibration } from './studio-calibration.browser.mjs';
import { checkLiveControls } from './studio-controls.browser.mjs';
import { checkDriveParity } from './studio-drive-parity.browser.mjs';
import { checkFieldItems } from './studio-field-items.browser.mjs';
import { checkDriveReset, checkFieldTools } from './studio-field-tools.browser.mjs';
import { checkFieldEditing } from './studio-field-edit.browser.mjs';
import { chromium } from '@playwright/test';
import { resolve } from 'node:path';
import { createServer } from 'vite';
let server, browser;
try {
  let url = process.argv[2];
  if (!url) {
    server = await createServer({
      configFile: resolve('apps/web/vite.config.ts'),
      cacheDir: resolve('node_modules/.vite/robot-motion'),
      logLevel: 'error',
      server: {
        host: '127.0.0.1',
        port: 0,
        strictPort: true,
        open: false,
        hmr: false,
        watch: null,
      },
    });
    await server.listen();
    url = server.resolvedUrls.local[0] + 'robotics-dev.html';
  }
  browser = await chromium.launch();
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p.setDefaultTimeout(20000);
  const errors = [];
  p.on('pageerror', (e) => {
    errors.push(e.message);
    console.log('ERROR', e.message);
  });
  p.on('dialog', (d) => d.accept());
  const nav = (name) => p.getByRole('tab', { name, exact: true }).click();
  const button = (name) => p.getByRole('button', { name, exact: true });
  const model = p.getByRole('combobox', { name: 'Модель робота', exact: true });
  const start = button('Запустить');
  const state = () =>
    p.evaluate(() => {
      let f = document.querySelector('[data-testid=robotics-field-spatial]');
      return [
        Number(f.dataset.xMeters),
        Number(f.dataset.microseconds),
        [...document.querySelectorAll('canvas[data-studio-assembly]')]
          .filter((c) => c.offsetWidth)
          .map((c) => c.dataset.studioAssembly),
        document.querySelector('.robotics-header-notice-caption')?.innerText,
      ];
    });
  try {
    await p.goto(url, { timeout: 90000 });
    await nav('Поле');
    const pane = async (title) => {
      await button('Окна').click();
      await p.locator('.studio-window-list').getByText(title, { exact: true }).click();
    };
    const layout = () =>
      p
        .locator('.studio-float')
        .evaluateAll((items) =>
          items.map((el) => [
            el.getAttribute('aria-label'),
            el.offsetLeft,
            el.offsetTop,
            el.offsetWidth,
            el.offsetHeight,
          ]),
        );
    const restore = async (saved) => {
      await p.reload();
      await p.locator('.studio-float').nth(1).waitFor();
      await p.waitForFunction(([x, y, w, h]) => {
        const el = document.querySelectorAll('.studio-float')[1];
        return (
          el &&
          el.offsetWidth === w &&
          el.offsetHeight === h &&
          el.offsetLeft === x &&
          el.offsetTop === y
        );
      }, saved[1].slice(1));
      assert.deepEqual(await layout(), saved);
    };
    await pane('Датчики');
    await pane('Рисунок пера');
    const move = button('Переместить окно «Датчики»');
    await move.press('Shift+ArrowRight');
    await button('Изменить размер окна «Датчики»').press('Shift+ArrowDown');
    const desktop = await layout();
    await restore(desktop);
    await p.setViewportSize({ width: 390, height: 844 });
    await p.waitForFunction(() => document.querySelector('.studio-float')?.offsetWidth <= 320);
    await move.press('Shift+ArrowDown');
    await restore(await layout());
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.waitForFunction(
      (w) => document.querySelector('.studio-float')?.offsetWidth === w,
      desktop[0][3],
    );
    assert.deepEqual(await layout(), desktop);
    await button('Закрыть окно «Датчики»').click();
    await button('Закрыть окно «Рисунок пера»').click();
    console.log('PASS window positions, stack order and resize survive desktop and phone reload');
    await nav('Поле');
    await nav('Настройки поля');
    const mechanics = p
      .locator('#robotics-field-dock-settings summary')
      .filter({ hasText: 'Механические параметры робота' });
    await mechanics.click();
    const auto = p.getByRole('checkbox', { name: /Масса по деталям/ });
    const kg = mechanics.locator('..').locator('input[type=number]').first();
    assert(await auto.isChecked());
    assert(await kg.isDisabled());
    assert(Math.abs(Number(await kg.inputValue()) - 0.604) < 0.01);
    await auto.uncheck();
    const manual = await kg.inputValue();
    assert(await kg.isEnabled());
    await kg.fill('0.78');
    await kg.press('Enter');
    await auto.check();
    assert(await kg.isDisabled());
    await auto.uncheck();
    assert.equal(Number(await kg.inputValue()), 0.78);
    await kg.fill(manual);
    await kg.press('Enter');
    await auto.check();
    console.log('PASS assembly and scale modes retain measured weight');
    await nav('Предметы');
    for (let id of ['round', 'ev3', 'user']) {
      await nav('Робот');
      await model.selectOption(id);
      await p
        .locator('canvas[data-assembly-ready="true"][data-assembly-preset="' + id + '"]')
        .first()
        .waitFor();
      if (id === 'round' || id === 'ev3') {
        await nav('Электроника');
        const reading = p.locator('output[aria-label="Показание дальномера на поле"]');
        await reading.waitFor();
        assert.match(await reading.innerText(), /\d см/);
        console.log('PASS', id, 'live distance on electronics panel', await reading.innerText());
      }
      await nav('Поле');
      await p
        .locator('#robotics-panel-field canvas[data-studio-assembly="' + id + '"]')
        .first()
        .waitFor();
      const before = await state();
      console.log(id, 'initial', JSON.stringify(before));
      assert.equal(before[1], 0);
      assert(await start.isEnabled());
      await start.click();
      await p.waitForFunction(
        () =>
          Number(
            document.querySelector('[data-testid=robotics-field-spatial]').dataset.microseconds,
          ) > 250000,
      );
      const moved = await state();
      console.log(id, 'moving', JSON.stringify(moved));
      assert(moved[0] > before[0]);
      assert(moved[2].length > 0 && moved[2].every((m) => m === id));
      await button('Пауза').click();
      await button('Продолжить').waitFor();
      const paused = await state();
      await p.waitForTimeout(300);
      assert.deepEqual((await state()).slice(0, 2), paused.slice(0, 2));
      await button('Продолжить').click();
      await p.waitForFunction(
        (t) =>
          Number(
            document.querySelector('[data-testid=robotics-field-spatial]').dataset.microseconds,
          ) > t,
        paused[1],
      );
      await button('Остановить').click();
      await button('Сбросить').click();
      await p.waitForFunction(
        () =>
          Number(
            document.querySelector('[data-testid=robotics-field-spatial]').dataset.microseconds,
          ) === 0,
      );
      assert.equal((await state())[0], before[0]);
      console.log('PASS', id, 'pause resume stop reset');
    }
    await nav('Робот');
    console.log('models', await model.locator('option').allTextContents());
    await model.selectOption('round');
    await button('Сборка').click();
    const axes = p.getByRole('combobox', { name: 'Ведущие оси' });
    for (const count of [2, 3, 1]) {
      await axes.selectOption(count === 1 ? '' : 'n20-' + count * 2 + 'wd');
      await p
        .locator(
          'canvas[data-assembly-ready="true"][data-assembly-preset="round"][data-axles="' +
            count +
            '"]',
        )
        .first()
        .waitFor();
      assert.equal(await axes.inputValue(), count === 1 ? '' : 'n20-' + count * 2 + 'wd');
    }
    console.log('PASS N20 constructor changes driven axles and restores the stock chassis');
    await button('Переместить деталь').click();
    await p
      .locator('.studio-rover-slot-list')
      .getByRole('button', { name: /^Левый мотор/ })
      .click();
    await p.locator('.studio-part-position summary').click();
    const motorHeight = p
      .locator('.studio-part-position')
      .getByRole('spinbutton', { name: 'Y, мм' });
    await motorHeight.fill('5');
    await motorHeight.press('Enter');
    const align = button('Выровнять приводы');
    await align.waitFor();
    assert.equal(await start.isDisabled(), true);
    await align.click();
    await align.waitFor({ state: 'hidden' });
    assert.equal(await motorHeight.inputValue(), '0');
    assert.equal(await start.isEnabled(), true);
    console.log('PASS N20 suspended wheel blocks motion until both drives are realigned');
    await button('Каталог').click();
    await button('Создать своего робота').click();
    await p.getByRole('textbox', { name: 'Название робота' }).fill('Марсоход');
    await button('Копия сборки').click();
    await button('Создать').click();
    assert.equal(await model.inputValue(), 'custom-1');
    await button('Сборка').click();
    await axes.selectOption('n20-6wd');
    await p.locator('.studio-fittings summary').click();
    await button('Добавить крепёж').click();
    const x = p.getByRole('spinbutton', { name: 'X, мм' });
    await x.fill('18.5');
    await button('Применить').click();
    await button('Сохранить').click();
    await model.selectOption('user');
    await p.locator('summary[aria-label="Настройки пользователя"]').click();
    await button('Открыть сохранённый проект').click();
    await model.locator('option[value="custom-1"]').waitFor({ state: 'attached' });
    assert.equal(await model.inputValue(), 'custom-1');
    assert.match(await model.locator('option:checked').innerText(), /Марсоход/);
    await p.reload({ timeout: 90000 });
    await nav('Поле');
    await p
      .locator('#robotics-panel-field canvas[data-studio-assembly="round"][data-studio-cad=ready]')
      .first()
      .waitFor();
    await nav('Робот');
    assert.equal(await model.inputValue(), 'custom-1');
    await button('Сборка').click();
    assert.equal(await axes.inputValue(), 'n20-6wd');
    await p.locator('canvas[data-assembly-preset="round"][data-axles="3"]').first().waitFor();
    if (!(await p.locator('.studio-fittings[open]').count()))
      await p.locator('.studio-fittings summary').click();
    await p.getByRole('combobox', { name: 'Экземпляр крепежа' }).selectOption('m3-1');
    assert.equal(await x.inputValue(), '18.5');
    assert.deepEqual(errors, []);
    console.log('PASS custom N20, M3, save, switch, reopen, reload, field');
    await model.selectOption('ev3');
    await nav('Код');
    const language = p.locator('.studio-language-select');
    await language.selectOption('python');
    const code = p.locator('.robotics-studio-source textarea');
    await code.fill('motors.lift(35)\nwait(15)');
    await code.blur();
    await button('Изменить скорость моделирования').click();
    const rate = p.locator('#electronics-simulation-rate');
    await rate.press('Home');
    await rate.press('ArrowRight');
    await rate.press('End');
    assert.equal(await rate.getAttribute('aria-valuetext'), '×10');
    await rate.press('Home');
    for (let i = 0; i < 5; i++) await rate.press('ArrowRight');
    assert.equal(await rate.getAttribute('aria-valuetext'), '×0,5');
    await rate.press('Escape');
    await start.click();
    await p.waitForFunction(
      () =>
        Number(document.querySelector('[data-testid=robotics-time]').dataset.microseconds) > 600000,
    );
    await button('Пауза').click();
    await button('Продолжить').waitFor();
    await p.locator('.studio-monitor-header .studio-instruments:visible').first().click();
    const dialog = p.getByRole('dialog', { name: 'Датчики и приводы' });
    assert.match(await dialog.innerText(), /Момент на валу/);
    assert.match(await dialog.innerText(), /35°/);
    assert.match(await dialog.innerText(), /Нагрузка на колесо/);
    assert.match(await dialog.innerText(), /Тяга \/ предел/);
    assert.match(await dialog.innerText(), /S2/);
    await dialog.getByRole('combobox', { name: 'Закрепить показание' }).selectOption('fork');
    await button('Закрыть показания').click();
    const pinned = p.locator('.studio-monitor-header .studio-pinned-reading:visible').first();
    await pinned.waitFor();
    assert.match(await pinned.innerText(), /35(,0)?°/);
    await nav('Робот');
    await p.locator('canvas[data-ev3-lift-degrees="35"]').first().waitFor();
    await button('Сбросить').click();
    await nav('Код');
    await p.setViewportSize({ width: 390, height: 844 });
    await language.selectOption('blocks');
    await button('Движение').waitFor();
    assert.equal(await button('Движение').getAttribute('aria-expanded'), 'false');
    await button('Движение').click();
    await p.locator('[data-studio-command=lesson_lift]').first().waitFor();
    await button('Датчики').click();
    await p.locator('[data-studio-command=lesson_motor_angle]').first().waitFor();
    await button('Показать поле').click();
    await button('Показать модель рядом с полем').click();
    for (const width of [390, 320]) {
      await p.setViewportSize({ width, height: 760 });
      const field = p.locator('#robotics-panel-field');
      const robot = p.locator('#robotics-panel-robot');
      await robot.locator('canvas:visible').first().waitFor();
      const f = await field.boundingBox(),
        r = await robot.boundingBox(),
        editor = await p.locator('#robotics-panel-program').boundingBox();
      assert(
        f.x + f.width <= r.x + 1 && r.x + r.width <= width && editor.y + editor.height <= f.y + 1,
      );
      const canvas = await field
        .locator('[data-testid=robotics-field-spatial]:visible')
        .first()
        .boundingBox();
      assert(canvas.height > 150);
    }
    await p
      .locator('#robotics-panel-field')
      .getByRole('button', { name: 'Свернуть поле', exact: true })
      .click();
    assert(await p.locator('#robotics-panel-robot').isHidden());
    for (const width of [320, 390, 1440]) {
      await p.setViewportSize({ width, height: 800 });
      const operators = button('Операторы');
      if ((await operators.getAttribute('aria-expanded')) !== 'true') await operators.click();
      const map = p.locator('.blocklyFlyout [data-studio-command=lesson_random]').first();
      await map.waitFor();
      await p.waitForFunction((w) => {
        const rect = document
          .querySelector('.blocklyFlyout [data-studio-command=lesson_random]')
          ?.getBoundingClientRect();
        return rect && rect.width > 0 && rect.x >= 0 && rect.right <= w;
      }, width);
    }
    // Imported lessons can still read bytes. The beginner toolbox omits board I/O.
    await language.selectOption('python');
    await code.fill('while True:\n    show(read())\n    wait(0.1)');
    await button('Монитор программы').click();
    await button('Запустить').click();
    await p.locator('.studio-example-serial summary').click();
    await p.locator('.studio-serial-input input').fill('ABC');
    await button('Отправить').click();
    await p.waitForFunction(() =>
      document.querySelector('.studio-example-serial pre')?.textContent.includes('65\n66\n67'),
    );
    await button('Пауза').click();
    await button('Сбросить').click();
    await p.setViewportSize({ width: 1440, height: 900 });
    await nav('Поле');
    assert.equal(await p.locator('.studio-field-pad').count(), 0);
    // Start picking a file on the phone and finish after switching to
    // desktop. Resizing must not detach the native input during selection.
    const input = p.getByLabel('Файл JSON поля', { exact: true });
    const picker = await input.elementHandle();
    await p.setViewportSize({ width: 1440, height: 900 });
    await p
      .locator('#robotics-panel-field .robotics-field-editor-body:not([data-mobile-dock])')
      .waitFor();
    assert.ok(
      await input.evaluate((current, original) => current === original, picker),
      'The field picker was replaced on resize',
    );
    const cube = (id, xMeters) => ({
      id,
      kind: 'box',
      label: id,
      widthMeters: 0.15,
      depthMeters: 0.15,
      heightMeters: 0.15,
      massKg: 0.08,
      xMeters,
      yMeters: 2.5,
      headingRadians: 0,
      contactFrictionCoefficient: 0.5,
      slidingFrictionCoefficient: 0.3,
      restitution: 0,
    });
    const field = {
      widthMeters: 5,
      heightMeters: 5,
      gridMeters: 0.3,
      tiles: { sizeMeters: 0.3, enabled: true },
      surface: 'wood',
      floorMarks: [],
      obstacles: [],
      balls: [],
      bodies: [cube('base', 2.0), cube('top', 3.0)],
    };
    const confirmation = p.waitForEvent('dialog', {
      predicate: (dialog) => dialog.type() === 'confirm' && dialog.message().includes('JSON'),
    });
    await input.setInputFiles({
      name: 'stack.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          format: 'asa-lab/robotics-field/v1',
          physicsProfile: 'rigid-body-3d-v1',
          field,
        }),
      ),
    });
    await confirmation;
    const topCube = p
      .locator('#robotics-panel-field [data-scene-key="body:top"]:not([data-vector-handle])')
      .first();
    await topCube.waitFor({ state: 'attached' });
    await button('Сверху').first().click();
    await topCube.click();
    const info = p.locator('#robotics-panel-field .studio-object-card');
    await info.waitFor();
    await checkFieldEditing(p);
    assert.equal(await p.getByRole('combobox', { name: 'Поставить на' }).isVisible(), false);
    await info.getByRole('button', { name: 'Свойства', exact: true }).click();
    const support = p.getByRole('combobox', { name: 'Поставить на' });
    await support.selectOption('base');
    const height = p.getByLabel('Низ над полем', { exact: true });
    assert.equal(await height.inputValue(), '150');

    await button('Перспектива').first().click();
    await p.setViewportSize({ width: 390, height: 844 });
    await support.waitFor();
    await support.selectOption(':floor');
    assert.equal(await height.inputValue(), '0');
    await support.selectOption('base');
    assert.equal(await height.inputValue(), '150');
    console.log('PASS desktop and mobile stack placement and removal');
    await checkFieldTools(p);
    await checkFieldItems(p);
    assert.deepEqual(errors, []);
    console.log('PASS live EV3 fork, speed selection, readings and mobile field + robot + blocks');
    // A machine may have a working Canvas 2D context but no WebGL 2 at all.
    // Require painted geometry on BOTH canvases, not just a successful model fetch.
    const cpu = await browser.newPage();
    await cpu.setViewportSize({ width: 1366, height: 768 });
    cpu.setDefaultTimeout(30000);
    cpu.on('pageerror', (e) => errors.push(e.message));
    await cpu.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      Object.defineProperty(window, 'WebGL2RenderingContext', {
        configurable: true,
        value: undefined,
      });
      HTMLCanvasElement.prototype.getContext = function (name, ...args) {
        return name.includes('webgl') ? null : original.call(this, name, ...args);
      };
    });
    const fieldView = '#robotics-panel-field [data-testid=robotics-field-spatial]';
    const preview = '[data-testid=robotics-assembly-spatial]';
    const canvasFor = (container, id) =>
      container +
      ' canvas[data-studio-renderer=cpu][data-studio-cad=ready][data-studio-assembly="' +
      id +
      '"]';
    const painted = async (page, selector) => {
      const canvas = page.locator(selector);
      await canvas.waitFor();
      const colors = await canvas.evaluate((el) => {
        const rgba = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
        const shades = new Set();
        let dark = 0;
        for (let i = 0; i < rgba.length; i += 4) {
          if (rgba[i + 3] < 180 || rgba[i + 1] > 175) continue;
          dark++;
          shades.add(rgba[i] * 65536 + rgba[i + 1] * 256 + rgba[i + 2]);
        }
        return [dark, shades.size];
      });
      assert(colors[0] > 100 && colors[1] > 5, selector + ' has no 3D geometry ' + colors);
    };
    const tab = (name) => cpu.getByRole('tab', { name, exact: true }).click();
    await cpu.goto(url, { timeout: 90000 });
    await tab('Поле');
    await painted(cpu, canvasFor(fieldView, 'user'));
    await painted(cpu, canvasFor(preview, 'user'));
    await tab('Робот');
    const select = cpu.getByRole('combobox', { name: 'Модель робота', exact: true });
    for (const id of ['round', 'arm-articulated', 'arm-parallel', 'ev3']) {
      await select.selectOption(id);
      await painted(
        cpu,
        'canvas[data-studio-renderer=cpu][data-assembly-ready="true"][data-assembly-preset="' +
          id +
          '"]',
      );
    }
    await tab('Поле');
    const ev3 = canvasFor(fieldView, 'ev3');
    await painted(cpu, ev3);
    await painted(cpu, canvasFor(preview, 'ev3'));
    const rect = await cpu.locator(ev3).boundingBox();
    const previous = await cpu.locator(ev3).getAttribute('data-camera');
    await cpu.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await cpu.mouse.down({ button: 'right' });
    await cpu.mouse.move(rect.x + rect.width / 2 + 90, rect.y + rect.height / 2 + 22, { steps: 4 });
    await cpu.mouse.up({ button: 'right' });
    await cpu.waitForFunction(
      ([selector, before]) => document.querySelector(selector)?.dataset.camera !== before,
      [ev3, previous],
    );
    const startX = Number(await cpu.locator(fieldView).getAttribute('data-x-meters'));
    await cpu.getByRole('button', { name: 'Запустить', exact: true }).click();
    await cpu.waitForFunction(
      ([selector, x]) => Number(document.querySelector(selector).dataset.xMeters) > x,
      [fieldView, startX],
    );
    await cpu.getByRole('button', { name: 'Пауза', exact: true }).click();
    await cpu.setViewportSize({ width: 390, height: 844 });
    await cpu.waitForFunction((selector) => document.querySelector(selector)?.width <= 390, ev3);
    await painted(cpu, ev3);
    await cpu.close();
    console.log('PASS no WebGL: field, preview, TT, N20, both arms, EV3, orbit, drive and mobile');

    // A transient loss gets a grace period. A permanent one needs a fresh
    // canvas, as a WebGL canvas cannot be reused for putImageData.
    await p.setViewportSize({ width: 1366, height: 768 });
    await nav('Поле');
    const accelerated = p.locator(
      fieldView + ' canvas[data-studio-renderer=webgl][data-studio-cad=ready]',
    );
    await accelerated.waitFor();
    const id = await accelerated.getAttribute('data-studio-assembly');
    await accelerated.dispatchEvent('webglcontextlost', { cancelable: true });
    await painted(p, canvasFor(fieldView, id));
    await nav('Робот');
    const bench = p.locator('canvas[data-studio-renderer=webgl][data-assembly-ready="true"]');
    await bench.waitFor();
    await bench.dispatchEvent('webglcontextlost', { cancelable: true });
    await painted(p, 'canvas[data-studio-renderer=cpu][data-assembly-ready="true"]');
    assert.deepEqual(errors, []);
    console.log('PASS permanent WebGL loss recovers the open field and assembly');
    for (const [width, height] of [
      [1440, 900],
      [320, 720],
    ]) {
      const lab = await browser.newPage({
        viewport: { width, height },
        hasTouch: width < 900,
        isMobile: width < 900,
      });
      lab.setDefaultTimeout(20000);
      lab.on('pageerror', (error) => errors.push(error.message));
      try {
        await lab.goto(url, { timeout: 90000 });
        await checkArduinoLab(lab);
        await lab.reload({ timeout: 90000 });
        await checkArduinoCode(lab);
        assert.deepEqual(errors, []);
        console.log('PASS Arduino rover, wiring, native code and Serial', width);
      } finally {
        await lab.close();
      }
    }
    const touchReset = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      hasTouch: true,
      deviceScaleFactor: 2,
    });
    touchReset.setDefaultTimeout(20000);
    touchReset.on('pageerror', (e) => errors.push(e.message));
    touchReset.on('dialog', (d) => d.accept());
    try {
      await touchReset.goto(url, { timeout: 90000 });
      await checkDriveReset(touchReset);
      await checkDriveParity(touchReset);
      await checkLiveControls(touchReset);
      await checkCalibration(touchReset);
      await checkTyreTest(touchReset);
      await checkContinuous(touchReset);
      await checkFieldSurface(touchReset);
      await checkStackDrag(touchReset);
      await checkCargoField(touchReset);
    } finally {
      await touchReset.close();
    }
    assert.deepEqual(errors, []);
  } catch (e) {
    console.log((await p.locator('body').innerText()).slice(0, 430));
    throw e;
  } finally {
    await browser.close();
  }
} finally {
  await server?.close();
}
