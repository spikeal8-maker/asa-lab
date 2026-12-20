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
  // hover(), tap() and click() scroll their targets into view. Check the
  // initial layout first, including clipping by the catalogue itself.
  const cards = page.locator('.studio-assembly-cards > button');
  const expected = ['user', 'round', 'arm-articulated', 'arm-parallel', 'ev3', 'create'];
  assert.deepEqual(
    await cards.evaluateAll((items) => items.map((card) => card.dataset.model)),
    expected,
  );
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [768, 1024],
    [1024, 768],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    const visible = await cards.evaluateAll((items) =>
      items.map((item) => {
        const { left, top, right, bottom } = item.getBoundingClientRect();
        return (
          right > left &&
          bottom > top &&
          [
            [left + 6, top + 6],
            [right - 6, bottom - 6],
          ].every(([x, y]) => item.contains(document.elementFromPoint(x, y)))
        );
      }),
    );
    assert.deepEqual(
      visible,
      expected.map(() => true),
      'Ready robots at ' + width,
    );
  }
  // One tap on the breadboard may open its card, but must never trigger the
  // newly mounted disclosure, a placement control or the remove button below it.
  await page.setViewportSize({ width: 390, height: 844 });
  const boardCanvas = page.locator('.studio-assembly-stage > canvas');
  await page.waitForFunction(
    () => document.querySelector('.studio-assembly-stage > canvas')?.clientWidth === 390,
  );
  const target = await boardCanvas.boundingBox();
  await page.touchscreen.tap(target.x + target.width * 0.57, target.y + target.height * 0.438);
  const part = page.locator('.studio-part-card');
  await part.waitFor();
  assert.match(await part.locator('h3').innerText(), /Макетная плата/);
  assert.match(await part.locator('.studio-part-card-spec').innerText(), /35 × 47 × 10 мм/);
  const placement = part.locator('.studio-part-position');
  assert.equal(await placement.evaluate((el) => el.open), false);
  assert.match(
    await part.locator('.studio-installed-notice').innerText(),
    /Установлено: Макетная плата/,
  );
  await placement.locator('summary').tap();
  assert.equal(await placement.evaluate((el) => el.open), true);
  assert.equal(await placement.getByRole('spinbutton').count(), 4);
  const rotation = placement.getByRole('spinbutton', { name: 'Поворот детали, градусов' });
  const beforeTurn = await rotation.inputValue();
  await rotation.fill('15');
  await rotation.press('Enter');
  assert.equal(await rotation.inputValue(), '15');
  await button('Вернуть исходное положение').tap();
  await page.waitForFunction(
    (value) => document.querySelector('[aria-label="Поворот детали, градусов"]')?.value === value,
    beforeTurn,
  );
  await button('Закрыть панель детали').tap();
  await part.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log(
    'PASS Touch selects only the part, with v29 dimensions and independent placement controls',
  );
  await button('Найти деталь').click();
  const search = page.getByRole('searchbox', { name: 'Поиск по моделям и деталям' });
  await search.fill('EV3');
  assert.equal(await cards.count(), 1);
  assert.equal(await cards.first().getAttribute('data-model'), 'ev3');
  await button('Найти деталь').click();
  assert.equal(await cards.count(), expected.length);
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
  const chassisCanvas = page.locator(
    '.studio-assembly-stage > canvas[data-assembly-preset="user"]',
  );
  const chassisRevision = await chassisCanvas.getAttribute('data-chassis-revision');
  assert(chassisRevision);
  await add.click();
  await x.fill('18.5');
  await button('Применить').click();
  await add.click();
  assert.equal(await current.inputValue(), 'm3-2');
  assert.equal(
    await chassisCanvas.getAttribute('data-chassis-revision'),
    chassisRevision,
    'An M3 must not rebuild the chassis',
  );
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
  assert.equal(await button('Питание').count(), 0);
  await button('Платы и АКБ').click();
  assert(
    (await page
      .locator('.studio-rover-card-list')
      .getByText(/батаре|аккумулятор|элемент.*AA|18650/i)
      .count()) > 0,
    'Battery pack missing from components',
  );
  assert.equal(await power.count(), 0);
  await model.selectOption('round');
  assert.equal(await power.count(), 0);
  await model.selectOption('custom-2');
  assert.match(await model.locator('option:checked').innerText(), /Круглый/);
  console.log('PASS Round robot and its copy have no stray power checkbox');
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
  assert.equal(await power.count(), 0);
  await model.selectOption('custom-1');
  assert.match(await model.locator('option:checked').innerText(), /Вездеход/);
  await page.locator('.studio-fittings summary').tap();
  await current.selectOption('m3-1');
  assert.equal(await x.inputValue(), '18.5');
  const restoredRevision = await chassisCanvas.getAttribute('data-chassis-revision');
  assert(restoredRevision);
  await button('Удалить крепёж').tap();
  assert.equal(await current.inputValue(), 'm3-2');
  assert.equal(
    await chassisCanvas.getAttribute('data-chassis-revision'),
    restoredRevision,
    'An M3 must not rebuild the chassis',
  );
  console.log('PASS Fittings restored on mobile, independent removal');
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
  assert.deepEqual(errors, []);
  console.log('PASS Mobile rename, cancellation, deletion, restore');
  await page.setViewportSize({ width: 1440, height: 900 });
  const stage = page.locator('.studio-assembly-stage > canvas');
  const onScreen = async (target) => {
    // Read completed draw calls and project the centre of the current assembly.
    // A ready flag alone is insufficient on a lost, empty or offscreen viewport.
    const measured = await target.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return {
        live: !el.getContext('webgl2').isContextLost(),
        width: rect.width,
        height: rect.height,
        triangles: Number(el.dataset.drawnTriangles),
        center: el.dataset.projectedCenter.split(',').map(Number),
      };
    });
    assert(measured.live && measured.width > 50 && measured.height > 50);
    assert(measured.triangles > 500, 'Missing model geometry ' + measured.triangles);
    assert(
      measured.center.length === 3 && measured.center.every((c) => Math.abs(c) <= 1),
      'Offscreen assembly ' + measured.center,
    );
  };
  await page.evaluate(() => {
    document.addEventListener(
      'webglcontextlost',
      (event) => {
        if (event.target.isConnected) document.body.dataset.lostViewport = 'true';
      },
      true,
    );
  });
  const models = expected.filter((id) => id !== 'create');
  const retained = await stage.elementHandle();
  for (let i = 0; i < 12; i++) {
    const selected = models[(i + 2) % models.length];
    await page.locator('#robotics-tab-' + ['electronics', 'program', 'field'][i % 3]).click();
    await page.locator('#robotics-tab-robot').click();
    await model.selectOption(selected);
    await page
      .locator(
        '.studio-assembly-stage > canvas[data-assembly-ready="true"][data-assembly-preset="' +
          selected +
          '"]',
      )
      .waitFor();
    assert(
      await retained.evaluate((el) => el.isConnected && !el.getContext('webgl2').isContextLost()),
    );
    await onScreen(stage);
  }
  assert.equal(await page.locator('body').getAttribute('data-lost-viewport'), null);
  console.log('PASS 12 round trips through all tabs and rendered models');
  const left = button('Показать или скрыть связанные виды'),
    right = button('Показать или скрыть компоненты');
  for (const name of ['robot', 'electronics', 'field']) {
    await page.locator('#robotics-tab-' + name).click();
    const dock = page.locator('#' + (await right.getAttribute('aria-controls')));
    await dock.waitFor();
    await right.click();
    assert(!(await dock.isVisible()), name + ' right dock');
    assert.equal(await left.getAttribute('aria-pressed'), 'true');
    await left.click();
    assert.equal(await left.getAttribute('aria-pressed'), 'false');
    await right.click();
    await dock.waitFor();
    assert.equal(await left.getAttribute('aria-pressed'), 'false');
    await left.click();
    assert.equal(await left.getAttribute('aria-pressed'), 'true');
    const grip = page.getByRole('separator', { name: 'Ширина панели компонентов', exact: true });
    const old = (await dock.boundingBox()).width;
    await grip.press('ArrowLeft');
    await page.waitForFunction(
      ([id, w]) => document.getElementById(id).getBoundingClientRect().width > w,
      [await dock.getAttribute('id'), old],
    );
    await grip.dblclick();
  }
  console.log('PASS Two independent panels, keyboard resize and width reset');
  await page.locator('#robotics-tab-robot').click();
  await model.selectOption('arm-articulated');
  await page
    .locator(
      '.studio-assembly-stage > canvas[data-assembly-ready="true"][data-assembly-preset="arm-articulated"]',
    )
    .waitFor();
  await page.locator('#robotics-tab-field').click();
  const arm = page.locator(
    '#robotics-panel-field canvas[data-studio-assembly="arm-articulated"][data-studio-cad="ready"]',
  );
  await arm.waitFor();
  for (const view of ['Сверху', 'Перспектива']) {
    await page
      .getByRole('toolbar', { name: 'Инструменты поля' })
      .getByRole('button', { name: view, exact: true })
      .click();
    await arm.waitFor();
    assert.equal(await page.locator('[data-testid="robotics-field-fallback"]').count(), 0);
    assert(await arm.evaluate((el) => !el.getContext('webgl2').isContextLost()));
  }
  console.log('PASS Same articulated arm CAD in both field cameras');
  const fieldCanvas = page.locator(
    '#robotics-panel-field canvas[data-studio-assembly="arm-articulated"]',
  );
  for (const [name, mode] of [
    ['Следовать за роботом', 'follow'],
    ['От первого лица', 'pilot'],
    ['Перспектива', 'free'],
  ]) {
    await button(name).click();
    await page.locator('#robotics-panel-field canvas[data-tracking="' + mode + '"]').waitFor();
    assert.equal(await fieldCanvas.getAttribute('data-studio-cad'), 'ready');
  }
  console.log('PASS Follow, first person and return to perspective');
  const getCamera = async () => JSON.parse(await fieldCanvas.getAttribute('data-camera'));
  const overview = await getCamera();
  await button('От первого лица').click();
  await page.locator('#robotics-panel-field canvas[data-tracking="pilot"]').waitFor();
  await button('К роботу').click();
  await page.locator('#robotics-panel-field canvas[data-tracking="free"]').waitFor();
  await page.waitForFunction((before) => {
    const camera = JSON.parse(
      document.querySelector('#robotics-panel-field canvas[data-camera]').dataset.camera,
    );
    const distance = ([p, , t]) => Math.hypot(...p.map((v, i) => v - t[i]));
    return distance(camera) < distance(before) * 0.95;
  }, overview);
  const focused = await getCamera();
  const separation = ([position, , target]) => Math.hypot(...position.map((x, i) => x - target[i]));
  assert(
    separation(focused) < separation(overview),
    'First click must focus the robot after leaving tracking',
  );
  console.log('PASS Focus the robot directly from the pilot camera');
  await openRobot();
  await model.selectOption('user');
  await page.locator('#robotics-tab-field').click();
  const slider = page
    .locator('#robotics-panel-robot')
    .getByRole('slider', { name: 'Угол толкателя' });
  await slider.waitFor();
  const track = await slider.boundingBox();
  const waitAngle = () =>
    page.waitForFunction(() => {
      const degree = document.querySelector('#robotics-panel-robot canvas[data-servo-degrees]')
        ?.dataset.servoDegrees;
      const input = document.querySelector(
        '#robotics-panel-robot input[aria-label="Угол толкателя"]',
      );
      return input && Number(degree) === Number(input.value) && Number(degree) > 50;
    });
  await page.mouse.move(track.x + 0.05 * track.width, track.y + track.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(track.x + 0.57 * track.width, track.y + track.height / 2, { steps: 6 });
    await waitAngle();
  } finally {
    await page.mouse.up();
  }
  const savedAngle = await slider.inputValue();
  await page.locator('#robotics-tab-program').click();
  await page.locator('#robotics-tab-field').click();
  await waitAngle();
  assert.equal(await slider.inputValue(), savedAngle);
  console.log('PASS Live servo angle and retained pose after switching tabs');
  await page
    .getByRole('toolbar', { name: 'Инструменты поля' })
    .getByRole('button', { name: 'Сверху', exact: true })
    .click();
  await page.locator('button[data-dock-tab=tracks]').click();
  await button('Чекпоинт').click();
  const viewport = page.locator('#robotics-panel-field .robotics-field-viewport');
  const frame = await viewport.boundingBox();
  await page.mouse.click(frame.x + frame.width * 0.45, frame.y + frame.height * 0.32);
  const checkpoint = viewport.locator('.studio-course-card');
  await checkpoint.waitFor();
  assert.equal(await checkpoint.getByLabel('Назначение зоны').inputValue(), 'checkpoint');
  await checkpoint.getByLabel('Направление').check();
  await checkpoint.getByLabel('Курс, °').waitFor();
  assert.equal(await page.locator('button[data-dock-tab]').count(), 3);
  await button('Закрыть карточку зоны').click();
  console.log('PASS Checkpoint placement, course editor and persistent three-tab palette');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#robotics-tab-robot').tap();
  if ((await left.getAttribute('aria-pressed')) !== 'true') await left.tap();
  const fieldWindow = page.locator('[data-watch=upper] .studio-camera-rail');
  await fieldWindow.waitFor();
  assert.equal(await fieldWindow.getByRole('button').count(), 6);
  await fieldWindow.getByRole('button', { name: 'Следовать за роботом' }).tap();
  await page.locator('[data-watch=upper] canvas[data-tracking=follow]').waitFor();
  await fieldWindow.getByRole('button', { name: 'От первого лица' }).tap();
  await page.locator('[data-watch=upper] canvas[data-tracking=pilot]').waitFor();
  await page.locator('[data-watch=lower] .studio-view-picker').tap();
  await page.getByRole('menuitemradio', { name: 'Рисунок' }).tap();
  await page.locator('.studio-drawing-preview[data-watch=lower]').waitFor();
  await fieldWindow.getByRole('button', { name: 'Вернуть робота на старт' }).tap();
  console.log('PASS Touch cameras, pen window and return to start at 390 px');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server?.close();
}
