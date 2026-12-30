/* global document,console,DOMPoint,getComputedStyle */
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { Vector3, Quaternion, Matrix4 } from 'three';
async function project(canvas, xyz) {
  const { rect, pose, projection } = await canvas.evaluate((el) => ({
    rect: el.getBoundingClientRect().toJSON(),
    pose: JSON.parse(el.dataset.camera),
    projection: JSON.parse(el.dataset.projection),
  }));
  const point = new Vector3(...xyz)
    .sub(new Vector3(...pose[0]))
    .applyQuaternion(new Quaternion(...pose[1]).invert())
    .applyMatrix4(new Matrix4().fromArray(projection));
  return {
    x: rect.x + ((point.x + 1) * rect.width) / 2,
    y: rect.y + ((1 - point.y) * rect.height) / 2,
  };
}

export async function checkFieldTools(p) {
  const button = (name) => p.getByRole('button', { name, exact: true });
  await p.setViewportSize({ width: 1440, height: 900 });
  const strip = p.locator('.studio-context-toolbar [aria-label="Инструменты поля"]').first();
  const control = (name) => strip.getByRole('button', { name, exact: true });
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
    [844, 390],
    [390, 844],
    [320, 568],
  ]) {
    await p.setViewportSize({ width, height });
    await control('Выбирать предметы').waitFor();
    assert.ok(
      await strip.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return (
          rect.width > 130 &&
          Array.from(node.querySelectorAll('button:not([hidden]),.robotics-grid-toggle')).every(
            (button) => {
              const b = button.getBoundingClientRect();
              return (
                b.width >= 24 &&
                b.height >= 24 &&
                b.top >= rect.top - 2 &&
                b.bottom <= rect.bottom + 2
              );
            },
          )
        );
      }),
      'all tools visible on a single row at ' + width,
    );
    if (width <= 1024) {
      const pager = button('Следующие инструменты поля');
      await pager.click();
      await p.waitForFunction(
        () =>
          document.querySelector('.studio-toolbar-slot [aria-label="Инструменты поля"]')
            .scrollLeft > 5,
      );
      await button('Предыдущие инструменты поля').click();
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  const fieldArea = p.locator('#robotics-panel-field');
  const cans = fieldArea.locator('.robotics-field-palette-card').filter({ hasText: 'Банка' });
  const can = cans.first();
  await fieldArea.locator('[data-dock-tab=objects]').click();
  {
    await can.hover();
    const model = can.locator('canvas[data-angle]');
    await model.waitFor();
    await p.waitForFunction(
      ([e, angle]) => e.dataset.angle !== angle,
      [await model.elementHandle(), await model.getAttribute('data-angle')],
    );
    await p.mouse.move(8, 8);
    await model.waitFor();
    const quality = await model.evaluate((el) => {
      const pixels = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
      let solid = 0,
        partial = 0;
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] === 255) solid++;
        else if (pixels[i] > 0) partial++;
      }
      return { solid, partial, ratio: el.width / el.clientWidth };
    });
    assert.ok(
      quality.ratio >= 2 && quality.solid > 1000 && quality.partial > 10,
      JSON.stringify(quality),
    );
  }
  assert.equal(await fieldArea.locator('.studio-field-pad').count(), 0);
  await control('Следовать за роботом').click();
  const follow = fieldArea.locator('canvas[data-tracking=follow]').first();
  await follow.waitFor();
  const oldCamera = await follow.getAttribute('data-camera');
  const view = await follow.boundingBox();
  const x0 = view.x + view.width / 2,
    y0 = view.y + view.height / 2;
  await p.mouse.move(x0, y0);
  await p.mouse.down({ button: 'right' });
  await p.mouse.move(x0 + 70, y0 + 10, { steps: 5 });
  await p.mouse.up({ button: 'right' });
  await p.waitForFunction(
    (previous) =>
      document.querySelector('#robotics-panel-field canvas[data-tracking=follow]').dataset
        .camera !== previous,
    oldCamera,
  );
  await control('От первого лица').click();
  await fieldArea.locator('canvas[data-tracking=pilot]').first().waitFor();
  await control('Сверху').click();
  const ruler = fieldArea.locator('.robotics-side-scale').first();
  await ruler.waitFor();
  assert.equal(
    await ruler.evaluate((e) => getComputedStyle(e).backgroundColor),
    'rgba(0, 0, 0, 0)',
  );
  console.log(
    'PASS single field toolbar 320–1440, no idle keypad, chase orbit, pilot and transparent ruler',
  );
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
  await control('Перспектива').click();
  await control('Показать поле целиком').click();
  {
    const canvas = fieldArea.locator('canvas[data-rendered=true]').first();
    await fieldArea.locator('.robotics-field-stage[data-view=orbit]').waitFor();
    await p.waitForFunction(
      (el) =>
        el.dataset.projection &&
        JSON.parse(el.dataset.projection)[15] === 0 &&
        Math.abs(JSON.parse(el.dataset.camera)[2][0] - 2.5) < 0.01,
      await canvas.elementHandle(),
    );
    const rect = await canvas.boundingBox();
    const start = await project(canvas, [2.5, 2.5, 0.075]),
      end = await project(canvas, [3.19, 2.5, 0.075]);
    await p.mouse.move(start.x, start.y);
    await p.mouse.down();
    await p.mouse.move(end.x, end.y, { steps: 10 });
    await p.waitForFunction(
      (el) => JSON.parse(el.dataset.editPreview)?.dxMeters > 0.5,
      await canvas.elementHandle(),
    );
    // Release outside the 3D canvas, after a real push, in one coalesced step.
    await p.mouse.move(rect.x + rect.width + 6, rect.y + 10);
    await p.mouse.up();
    await p.waitForFunction(
      (el) => Number(el.dataset.xMeters) > 3.1,
      await topCube.elementHandle(),
    );
    await button('Отменить').first().click();
    await p.waitForFunction(
      (el) => Number(el.dataset.xMeters) === 3,
      await topCube.elementHandle(),
    );
    await button('Повторить').first().click();
    await p.waitForFunction(
      (el) => Number(el.dataset.xMeters) > 3.1,
      await topCube.elementHandle(),
    );
    // The start flag must keep displaced cargo. A full reset must not.
    await button('Вернуть робота на старт').first().click();
    await p.waitForFunction(
      (el) => Number(el.dataset.xMeters) > 3.1,
      await topCube.elementHandle(),
    );
    await button('Сбросить').click();
    await p.waitForFunction(
      (el) => Number(el.dataset.xMeters) === 3,
      await topCube.elementHandle(),
    );
    await button('Сбросить').click();
    assert.equal(Number(await topCube.getAttribute('data-x-meters')), 3);
    // The EV3 footprint can cover the original cube, in which case reset
    // has already restored the last free start and removed the contact step.
    const robot = fieldArea.locator('[data-scene-key=robot]').first();
    const resetX = Number(await robot.getAttribute('data-x-meters'));
    if (resetX !== 2.5) {
      assert.ok(resetX > 3.1);
      await button('Отменить').first().click();
      await p.waitForFunction(
        (el) => Number(el.dataset.xMeters) === 2.5,
        await robot.elementHandle(),
      );
    }
    assert.equal(Number(await topCube.getAttribute('data-x-meters')), 3);
    console.log(
      'PASS 3D push outside the field, undo/redo, retain on restart and restore on reset',
    );
  }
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

  const inkCanvas = area.locator('.robotics-field-viewport canvas[data-rendered=true]').first();
  const pencil = button('Рисовать линию от руки').first();
  const lines = area.locator('[data-floor-mark-id]');
  const drawInPerspective = async (mobile) => {
    await pencil.click();
    await button('Показать поле целиком').first().click();
    const bounds = await inkCanvas.boundingBox();
    const cx = bounds.x + bounds.width / 2,
      cy = bounds.y + bounds.height / 2;
    const before = await lines.count();
    if (mobile) {
      await button('Перспектива').first().click();
    } else {
      await p.mouse.move(cx, cy);
      await p.mouse.down({ button: 'right' });
      await p.mouse.move(cx + 48, cy + 74, { steps: 6 });
      await p.mouse.up({ button: 'right' });
    }
    await area.locator('.robotics-field-stage[data-view=orbit]').waitFor();
    assert.equal(await pencil.getAttribute('aria-pressed'), 'true');
    assert.equal(await lines.count(), before);
    return { cx, cy, before };
  };
  const finishInk = async (before) => {
    await info.getByLabel('Синий', { exact: true }).waitFor();
    assert.ok((await lines.count()) >= before + 2, 'missing elbow drawn in perspective');
    await button('Закрыть карточку разметки').click();
    assert.equal(await pencil.getAttribute('aria-pressed'), 'true');
    await button('Сверху').first().click();
  };
  {
    const { cx, cy, before } = await drawInPerspective(false);
    await p.mouse.move(cx - 40, cy + 20);
    await p.mouse.down();
    await p.mouse.move(cx, cy - 24, { steps: 6 });
    await p.mouse.move(cx + 40, cy + 20, { steps: 6 });
    await p.mouse.up();
    await finishInk(before);
    console.log('PASS pencil stays active on right-drag and draws a bend in perspective');
  }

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
    {
      const { cx, cy, before } = await drawInPerspective(true);
      const touch = (type, ...touchPoints) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
      const camera = await inkCanvas.getAttribute('data-camera');
      const left = { id: 1, x: cx - 42, y: cy };
      await touch('touchStart', left);
      await touch('touchStart', left, { id: 2, x: cx + 42, y: cy });
      await touch('touchMove', { ...left, x: cx - 22 }, { id: 2, x: cx + 62, y: cy });
      await touch('touchEnd');
      await p.waitForFunction(
        ([canvas, old]) => canvas.dataset.camera !== old,
        [await inkCanvas.elementHandle(), camera],
      );
      assert.equal(await lines.count(), before);
      assert.equal(await pencil.getAttribute('aria-pressed'), 'true');
      await touch('touchStart', { x: cx - 22, y: cy + 12 });
      await touch('touchMove', { x: cx, y: cy - 18 });
      await touch('touchMove', { x: cx + 24, y: cy + 12 });
      await touch('touchEnd');
      await finishInk(before);
      console.log('PASS two fingers rotate without a stray mark, then one finger draws');
    }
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
    await drag('Выбирать предметы', [
      [3, 2],
      [3, 2.25],
      [3, 2.45],
      [3, 2.72],
    ]);
    await p.waitForFunction(
      () =>
        Number(
          document.querySelector('#robotics-panel-field [data-scene-key="body:top"]').dataset
            .yMeters,
        ) > 2.75,
    );
    await button('Отменить').first().click();
    await p.waitForFunction(
      () =>
        Math.abs(
          Number(
            document.querySelector('#robotics-panel-field [data-scene-key="body:top"]').dataset
              .yMeters,
          ) - 2.5,
        ) < 0.004,
    );
    await button('Повторить').first().click();
    await p.waitForFunction(
      (el) => Number(el.dataset.yMeters) > 2.75,
      await topCube.elementHandle(),
    );
    await button('Сбросить').click();
    await p.waitForFunction(
      (el) => Math.abs(Number(el.dataset.yMeters) - 2.5) < 0.004,
      await topCube.elementHandle(),
    );
    console.log('PASS phone push, undo, redo and restore the placed cube on reset');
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
  const stop = scope.getByLabel('Остановка моторов');
  await stop.selectOption('coast');
  assert.equal(await stop.inputValue(), 'coast');
  await stop.selectOption('brake');
  await group('Калибровка');
  const idle = scope.getByLabel('Холостой ход, об/мин');
  const original = await idle.inputValue();
  await idle.fill('115');
  await idle.press('Enter');
  assert.equal(await idle.inputValue(), '115');
  await scope.getByRole('button', { name: /Вернуть параметры/ }).click();
  assert.equal(await idle.inputValue(), original);
  const preset = scope.getByLabel('Профиль двигателя');
  assert.equal(await preset.inputValue(), 'kit');
  const limit = scope.getByLabel('Свой предел тяги');
  await limit.check();
  await scope.getByLabel('Предел тяги колеса, Н').waitFor();
  await limit.uncheck();
  await group('Шины ·');
  const tyreGrip = scope.getByLabel('Сцепление шин');
  const factory = await tyreGrip.inputValue();
  await tyreGrip.fill('0.78');
  await tyreGrip.press('Enter');
  assert.equal(await tyreGrip.inputValue(), '0.78');
  await scope.getByRole('button', { name: 'Сбросить настройки шин' }).click();
  assert.equal(await tyreGrip.inputValue(), factory);
  assert.ok(await scope.evaluate((el) => el.clientWidth === el.scrollWidth));
  console.log('PASS phone settings, separate sensor modes and drive choices');
}

// Start with a touch-capable browser so a tap produces a native button click.
export async function checkDriveReset(p) {
  const button = (name) => p.getByRole('button', { name, exact: true });
  const tab = (name) => p.getByRole('tab', { name, exact: true }).tap();
  const field = p.locator('#robotics-panel-field');
  await tab('Робот');
  await p.getByRole('combobox', { name: 'Модель робота', exact: true }).selectOption('round');
  await p
    .locator('canvas[data-assembly-ready="true"][data-assembly-preset="round"]')
    .first()
    .waitFor();
  await tab('Код');
  await p.locator('.studio-language-select').selectOption('python');
  const code = p.locator('.robotics-studio-source textarea');
  await code.fill('motors.wheels(85,85)\nwait(10)');
  await code.blur();
  await tab('Поле');
  const box = {
    id: 'target',
    kind: 'box',
    widthMeters: 0.15,
    depthMeters: 0.15,
    heightMeters: 0.15,
    massKg: 0.025,
    xMeters: 2.81,
    yMeters: 2.5,
    headingRadians: 0,
    contactFrictionCoefficient: 0.5,
    slidingFrictionCoefficient: 0.3,
    restitution: 0,
  };
  await p.getByLabel('Файл JSON поля', { exact: true }).setInputFiles({
    name: 'reset.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        format: 'asa-lab/robotics-field/v1',
        physicsProfile: 'rigid-body-3d-v1',
        field: {
          widthMeters: 5,
          heightMeters: 5,
          gridMeters: 0.3,
          tiles: { sizeMeters: 0.3, enabled: true },
          surface: 'wood',
          floorMarks: [],
          obstacles: [],
          balls: [],
          bodies: [box],
        },
      }),
    ),
  });
  const cube = field.locator('[data-body-id=target]').first();
  await cube.waitFor({ state: 'attached' });
  const position = () =>
    field.evaluate((el) => {
      const load = el.querySelector('[data-body-id=target]').dataset;
      const chassis = el.querySelector('[data-scene-key=robot]').dataset;
      return [
        +load.xMeters,
        +load.yMeters,
        +load.velocityX,
        +load.velocityY,
        +chassis.xMeters,
        +chassis.yMeters,
        +document.querySelector('[data-testid=robotics-time]').dataset.microseconds,
      ];
    });
  const start = await position();
  assert.deepEqual(start, [2.81, 2.5, 0, 0, 2.5, 2.5, 0]);
  await p.setViewportSize({ width: 390, height: 844 });
  for (const paused of [false, true]) {
    await button('Запустить').tap();
    await p.waitForFunction(
      () =>
        Number(
          document.querySelector('#robotics-panel-field [data-body-id=target]').dataset.xMeters,
        ) > 2.86,
    );
    if (paused) {
      await button('Пауза').tap();
      await button('Продолжить').waitFor();
    }
    await button('Сбросить').tap();
    await button('Запустить').waitFor();
    await p.waitForFunction(
      () =>
        Number(document.querySelector('[data-testid=robotics-time]').dataset.microseconds) === 0,
    );
    assert.deepEqual(await position(), start);
  }
  console.log(
    'PASS touch reset restores robot, displaced cargo, velocity and clock during drive and pause',
  );
}
