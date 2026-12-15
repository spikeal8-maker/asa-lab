/* global document,console,process */
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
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
    await button('Закрыть показания').click();
    await nav('Робот');
    await p.locator('canvas[data-ev3-lift-degrees="35"]').first().waitFor();
    await button('Сбросить').click();
    await nav('Код');
    await p.setViewportSize({ width: 390, height: 844 });
    await language.selectOption('blocks');
    await p.locator('[data-studio-command=lesson_lift]').first().waitFor();
    await button('Датчики').click();
    await p.locator('[data-studio-command=lesson_motor_power]').first().waitFor();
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
      await button('Операторы').click();
      const map = p.locator('.blocklyFlyout [data-studio-command=lesson_map]').first();
      await map.waitFor();
      await p.waitForFunction((w) => {
        const rect = document
          .querySelector('.blocklyFlyout [data-studio-command=lesson_map]')
          ?.getBoundingClientRect();
        return rect && rect.width > 0 && rect.x >= 0 && rect.right <= w;
      }, width);
    }
    await button('Управление').click();
    await p.locator('[data-studio-command=lesson_forever]').first().press('Enter');
    await p.locator('.studio-block-insert > summary').click();
    const stack = p.getByLabel('Стек программы', { exact: true });
    const command = p.getByLabel('Команда', { exact: true });
    await command.selectOption('lesson_serial_print');
    const loop = stack.locator('option[value$=":DO"]').last();
    await loop.waitFor({ state: 'attached' });
    await stack.selectOption(await loop.getAttribute('value'));
    await button('Добавить блок').click();
    await command.selectOption('lesson_read');
    await button('Добавить блок').click();
    await p.locator('.studio-block-insert > summary').click();
    await button('Последовательный монитор').click();
    await button('Запустить').click();
    await p.locator('.studio-serial-input input').fill('ABC');
    await button('Отправить').click();
    await p.waitForFunction(() =>
      document.querySelector('.studio-example-serial pre')?.textContent.includes('65\n66\n67'),
    );
    await button('Пауза').click();
    await button('Сбросить').click();
    await p.setViewportSize({ width: 1440, height: 900 });
    await nav('Поле');
    for (const vw of [1440, 390, 320]) {
      await p.setViewportSize({ width: vw, height: vw === 1440 ? 900 : 760 });
      const toggle = button('Экранные клавиши');
      await toggle.click();
      const upKey = p
        .getByRole('group', { name: 'Управление программой' })
        .getByRole('button', { name: 'Вверх', exact: true });
      const rect = await upKey.boundingBox();
      assert.ok(rect && rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= vw);
      await upKey.click();
      await upKey.focus();
      await p.keyboard.down('Enter');
      assert.equal(await upKey.getAttribute('aria-pressed'), 'true');
      await p.keyboard.up('Enter');
      assert.equal(await upKey.getAttribute('aria-pressed'), 'false');
      await p.keyboard.press('Escape');
      await upKey.waitFor({ state: 'hidden' });
    }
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
    assert.deepEqual(errors, []);
    console.log('PASS live EV3 fork, speed selection, readings and mobile field + robot + blocks');
  } catch (e) {
    console.log((await p.locator('body').innerText()).slice(0, 430));
    throw e;
  } finally {
    await browser.close();
  }
} finally {
  await server?.close();
}
