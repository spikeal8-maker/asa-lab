/* global document,console,process */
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
  } catch (e) {
    console.log((await p.locator('body').innerText()).slice(0, 430));
    throw e;
  } finally {
    await browser.close();
  }
} finally {
  await server?.close();
}
