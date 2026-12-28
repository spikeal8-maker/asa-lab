/* global document,console,DOMPoint */
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
export async function checkFieldTools(p) {
  const button = (name) => p.getByRole('button', { name, exact: true });
  await p.setViewportSize({ width: 1440, height: 900 });
  const input = p.getByLabel('Файл JSON поля', { exact: true });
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
    floorMarks: [
      {
        id: 'paint',
        kind: 'line',
        start: { xMeters: 0.6, yMeters: 3.1 },
        end: { xMeters: 1.75, yMeters: 3.1 },
        editLocked: true,
        color: '#123456',
        widthMeters: 0.04,
      },
    ],
    visuals: [
      {
        id: 'im',
        kind: 'image',
        imageOpacity: 1,
        imageData: await p.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = 32;
          canvas.height = 22;
          canvas.getContext('2d').fillRect(0, 0, 32, 22);
          return canvas.toDataURL();
        }),
        xMeters: 0.4,
        yMeters: 2.55,
        widthMeters: 1.6,
        heightMeters: 1.1,
        rotationRadians: 0.2,
        strokeColor: '#435053',
        fillColor: '#456789',
        fillEnabled: false,
      },
      {
        id: 'word',
        kind: 'text',
        xMeters: 2.2,
        yMeters: 1.1,
        widthMeters: 0.6,
        heightMeters: 0.16,
        strokeColor: '#123456',
        fillColor: '#ffffff',
        fillEnabled: false,
        text: 'Текст',
      },
    ],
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
  await button('Показать поле целиком').first().click();
  await topCube.click();
  const info = p.locator('#robotics-panel-field .studio-object-card');
  await info.waitFor();
  const area = p.locator('#robotics-panel-field');
  const mass = info.getByRole('button', { name: 'Настроить массу и цвет' });
  await mass.click();
  const mode = info.getByLabel('Расчёт массы');
  await mode.selectOption('manual');
  const grams = info.getByLabel('Масса, г', { exact: true });
  await grams.fill('72');
  await grams.press('Enter');
  assert.equal(Number(await grams.inputValue()), 72);
  await info.getByLabel('Шир., см', { exact: true }).fill('14');
  await info.getByLabel('Шир., см', { exact: true }).press('Enter');
  assert.equal(Number(await grams.inputValue()), 72);
  await info.getByLabel('Шир., см', { exact: true }).fill('15');
  await info.getByLabel('Шир., см', { exact: true }).press('Enter');
  await info.getByLabel('Материал предмета').click();
  await p.getByRole('menuitemradio', { name: 'Пластик / PLA', exact: true }).click();
  // Studio v29 B9 resets the mass mode only when the material actually changes.
  assert.equal(await mode.inputValue(), 'auto');
  assert.ok(
    Math.abs(Number(await grams.inputValue()) - (0.15 ** 3 - 0.8 * 0.146 ** 3) * 1240 * 1000) <
      0.001,
  );
  const fill = info.getByLabel('Заполнение, %', { exact: true });
  const old = Number(await grams.inputValue());
  await fill.fill('0');
  await fill.press('Enter');
  assert.ok(Number(await grams.inputValue()) < old);
  await info.getByRole('button', { name: 'О предмете' }).click();
  assert.match(
    await info.locator('.studio-card-help').innerText(),
    /Заполнение внутреннего объёма — 0 %/,
  );
  await info.getByRole('button', { name: 'О предмете' }).click();
  await mass.click();
  const rotate = button('Повернуть предмет').first();
  await rotate.click();
  const box = await topCube.boundingBox(),
    x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.mouse.move(x + 72, y, { steps: 5 });
  await p.mouse.up();
  assert.ok(
    Math.abs(Number(await topCube.getAttribute('data-heading-radians')) - Math.PI / 4) < 0.001,
  );
  await area.locator('.studio-rotate-status button').click();
  const el = area.locator('[data-floor-mark-id="paint"]');
  const hit = await el.boundingBox();
  await button('Стереть линию').click();
  await p.mouse.click(hit.x + hit.width * 0.93, hit.y);
  const unlock = info.getByRole('button', { name: 'Разблокировать разметку' });
  await unlock.waitFor();
  assert.ok(await info.getByLabel('Удалить разметку').isDisabled());
  await area.locator('.robotics-field-canvas').focus();
  await p.keyboard.press('Backspace');
  assert.equal(await el.count(), 1);
  await unlock.click();
  await info.getByRole('button', { name: 'Синий' }).click();
  await p.keyboard.press('Control+c');
  await p.keyboard.press('Delete');
  assert.equal(await el.count(), 0);
  await p.keyboard.press('Control+v');
  await info.getByRole('button', { name: 'Закрыть карточку разметки' }).click();
  await p.mouse.click(hit.x + hit.width * 0.95, hit.y + hit.width * 0.27);
  await button('Положение и прозрачность').click();
  const sense = info.getByRole('checkbox');
  await sense.click();
  await info.locator('input[type=checkbox]:checked').waitFor();
  await info.getByText('Датчики видят изображение').waitFor();
  assert.equal(await sense.isChecked(), true);
  const width = info.getByLabel('Ширина, м', { exact: true });
  const w = Number(await width.inputValue());
  const grip = area.locator('[data-studio-grip="right-top"]');
  await grip.waitFor();
  const bounds = await grip.boundingBox();
  await p.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await p.mouse.down();
  await p.mouse.move(bounds.x + 40, bounds.y - 33, { steps: 5 });
  await p.mouse.up();
  assert.ok(Number(await width.inputValue()) > w);
  await button('Закрыть карточку изображения').click();
  await area.locator('[data-decoration-id=word]').click();
  const text = info.getByLabel('Текст надписи');
  await text.fill('Старт');
  await text.press('Enter');
  assert.equal(await text.inputValue(), 'Старт');
  await button('Закрыть карточку разметки').click();
  console.log(
    'PASS desktop rotation, line over image, clipboard, sensor map, corner resize and label',
  );

  await p.setViewportSize({ width: 390, height: 844 });
  await button('Показать поле целиком').first().click();
  const cdp = await p.context().newCDPSession(p);
  try {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    const drag = async (tool, steps) => {
      await button(tool).first().click();
      const points = await topCube.evaluate((e, steps) => {
        const matrix = e.ownerSVGElement.getScreenCTM();
        return steps.map(([x, y]) => {
          const pt = new DOMPoint(x * 1000, (5 - y) * 1000).matrixTransform(matrix);
          return { x: pt.x, y: pt.y };
        });
      }, steps);
      for (const [index, pt] of points.entries())
        await cdp.send('Input.dispatchTouchEvent', {
          type: index ? 'touchMove' : 'touchStart',
          touchPoints: [pt],
        });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await drag('Рисовать линию от руки', [
      [1, 2.4],
      [1.6, 2.35],
      [1.8, 2.1],
      [2, 2],
      [2.5, 2],
    ]);
    await info.getByLabel('Синий', { exact: true }).waitFor();
    assert.ok((await area.locator('[data-floor-mark-id]').count()) > 2);
    await button('Закрыть карточку разметки').click();
    await drag('Поставить робота', [
      [3, 2],
      [3, 2.45],
      [3, 2.85],
    ]);
    const robot = area.locator('[data-scene-key=robot]').first();
    await p.waitForFunction(
      () =>
        Math.abs(
          Number(
            document.querySelector('#robotics-panel-field [data-scene-key=robot]').dataset
              .headingRadians,
          ) -
            Math.PI / 2,
        ) < 0.03,
    );
    assert.ok(Math.abs(Number(await robot.getAttribute('data-x-meters')) - 3) < 0.03);
    const protect = button('Защитить старт робота');
    await protect.click();
    assert.equal(await button('Повернуть робота на 90°').isDisabled(), true);
    await button('Управление роботом').click();
    await area.locator('.studio-start-card p').waitFor();
    await protect.click();
    assert.equal(await button('Повернуть робота на 90°').isEnabled(), true);
    await button('Закрыть карточку робота').click();
    console.log('PASS phone touch stroke, group, start and heading');
  } finally {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp.detach();
  }

  const tab = area.locator('[data-dock-tab=field]');
  const toggler = button('Развернуть компоненты поля');
  if (await toggler.isVisible()) await toggler.click();
  await tab.click();
  const scope = area.locator('.studio-field-options');
  assert.ok(await scope.evaluate((el) => el.clientWidth === el.scrollWidth));
  const group = async (name) => scope.locator('summary').filter({ hasText: name }).click();
  if (!(await scope.getByLabel('Свой шаг, см', { exact: true }).isVisible()))
    await group('Сетка и привязка');
  const customStep = scope.getByLabel('Свой шаг, см', { exact: true });
  await customStep.fill('25');
  await customStep.press('Enter');
  const grid = scope.getByLabel('Ячейка сетки', { exact: true });
  await grid.selectOption('0.5');
  await grid.selectOption('0.25');
  assert.equal(await customStep.inputValue(), '25');
  await grid.selectOption('0.3');
  await group('Отображение и звук');
  const spots = scope.getByRole('checkbox', { name: 'Пятна датчиков линии', exact: true });
  assert.equal(await spots.isChecked(), false);
  await spots.check();
  const rays = scope.getByLabel('Луч дальномера', { exact: true });
  assert.equal(await rays.inputValue(), 'off');
  if (await rays.isEnabled()) await rays.selectOption('always');
  await group('Двигатели');
  const drive = scope.getByLabel('Модель привода', { exact: true });
  await drive.selectOption('ideal');
  assert.equal(await drive.inputValue(), 'ideal');
  await drive.selectOption('realistic');
  await scope.getByLabel('Разброс пары, %').waitFor();
  assert.ok(await scope.evaluate((el) => el.clientWidth === el.scrollWidth));
  console.log('PASS phone settings, separate sensor modes and drive choices');
}
