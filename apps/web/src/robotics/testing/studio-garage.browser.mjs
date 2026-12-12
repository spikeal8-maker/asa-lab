/* global console, document */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
let browser, server;
try {
  server = await createServer({
    configFile: resolve('apps/web/vite.config.ts'),
    cacheDir: resolve('node_modules/.vite/garage'),
    logLevel: 'error',
    server: { host: '127.0.0.1', open: false, port: 0, strictPort: true, watch: null, hmr: false },
  });
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, hasTouch: true });
  page.setDefaultTimeout(15000);
  const errors = [],
    glbs = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('response', (res) => {
    if (res.url().endsWith('.glb') && !/\/studio-tt(?:-lod|-distant)?\.glb$/.test(res.url()))
      glbs.push(res.url().split('/').pop());
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const model = page.getByRole('combobox', { name: 'Модель робота', exact: true });
  const dialog = page.getByRole('dialog');
  const label = page.getByRole('textbox', { name: 'Название робота' });
  const inspector = page.locator('canvas[data-assembly-ready="true"]');
  const openRobot = async () => {
    await page.getByRole('tab', { name: 'Робот', exact: true }).click();
    await inspector.first().waitFor();
  };
  await page.goto(server.resolvedUrls.local[0] + 'robotics-dev.html', { timeout: 90000 });
  await openRobot();
  await page.waitForTimeout(1150);
  assert.deepEqual(glbs, []);
  console.log('PASS No unrelated CAD downloads for visible stock previews', glbs);
  const ev3 = button('Рассмотреть: LEGO Education EV3');
  await ev3.hover();
  await page.mouse.move(8, 10);
  await page.waitForTimeout(550);
  assert.deepEqual(glbs, []);
  console.log('PASS No CAD downloads during short hover');
  await ev3.hover();
  await ev3.locator('canvas[data-turning=true]').waitFor();
  assert.deepEqual(glbs, ['studio-ev3.glb']);
  console.log('PASS Sustained hover', glbs);
  await button('Создать своего робота').click();
  await label.fill('Вездеход');
  await button('Создать').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await model.inputValue(), 'custom-1');
  await page.waitForTimeout(950);
  await page.locator('canvas[aria-label="Модель конструкции: Вездеход"]').first().waitFor();
  assert.equal(await page.locator('.studio-assembly-status').count(), 0);
  console.log('PASS Bare chassis', await model.inputValue());
  await page.locator('.studio-fittings summary').click();
  const add = button('Добавить крепёж');
  const current = page.getByRole('combobox', { name: 'Экземпляр крепежа' });
  const x = page.getByRole('spinbutton', { name: 'X, мм' });
  await add.click();
  await x.fill('18.5');
  await button('Применить').click();
  await add.click();
  assert.equal(await current.inputValue(), 'm3-2');
  await current.selectOption('m3-1');
  assert.equal(await x.inputValue(), '18.5');
  await page.waitForTimeout(600);
  assert.equal(await page.locator('.studio-assembly-status').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS Two M3 screws, independent edit');
  await model.selectOption('round');
  await model.selectOption('create');
  await label.fill('Круглый');
  await button('Копия сборки').click();
  await button('Создать').click();
  assert.equal(await model.inputValue(), 'custom-2');
  const power = page.getByRole('checkbox', { name: 'Питание', exact: true });
  assert.equal(await power.isChecked(), true);
  await power.uncheck();
  await model.selectOption('round');
  assert.equal(await power.isChecked(), true);
  await model.selectOption('custom-2');
  assert.equal(await power.isChecked(), false);
  console.log('PASS Round robot and independent switch state');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(1000);
  assert.deepEqual(errors, []);
  await button('Переименовать робота').tap();
  await label.fill('Кольцо');
  await dialog.getByRole('button', { name: 'Сохранить', exact: true }).tap();
  assert.match(await model.locator('option:checked').innerText(), /Кольцо/);
  await button('Удалить робота').tap();
  await button('Отмена').tap();
  assert.equal(await model.inputValue(), 'custom-2');
  await button('Удалить робота').tap();
  await dialog.getByRole('button', { name: 'Удалить', exact: true }).tap();
  assert.equal(await model.inputValue(), 'round');
  assert.equal(await power.isChecked(), true);
  await model.selectOption('custom-1');
  assert.match(await model.locator('option:checked').innerText(), /Вездеход/);
  await page.locator('.studio-fittings summary').tap();
  await current.selectOption('m3-1');
  assert.equal(await x.inputValue(), '18.5');
  await button('Удалить крепёж').tap();
  assert.equal(await current.inputValue(), 'm3-2');
  console.log('PASS Fittings restored on mobile, independent removal');
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
  assert.deepEqual(errors, []);
  console.log('PASS Mobile rename, cancellation, deletion, restore');
} finally {
  await browser?.close();
  await server?.close();
}
