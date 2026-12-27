/* global document,console,requestAnimationFrame */
import assert from 'node:assert/strict';
import { Vector3, Quaternion, Matrix4 } from 'three';

/** Use the actual camera matrices, so a change to the default view cannot
 * accidentally turn the selection test into a click on the background. */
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

export async function checkFieldEditing(p) {
  const area = p.locator('#robotics-panel-field .robotics-field-viewport');
  const card = area.locator('.studio-object-card');
  const canvas = area.locator('canvas[data-rendered=true]').first();
  const top = area.locator('[data-scene-key="body:top"]:not([data-vector-handle])').first();
  const grip = (axis) => area.locator('[data-studio-grip="' + axis + '"]');
  const width = card.getByRole('spinbutton', { name: 'Шир., см', exact: true });
  const height = card.getByRole('spinbutton', { name: 'Выс., см', exact: true });
  const view = (name) => p.getByRole('button', { name, exact: true }).first().click();
  const center = async (locator) => {
    await locator.waitFor();
    const r = await locator.boundingBox();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  const drag = async (locator, dx, dy, cancel) => {
    const { x, y } = await center(locator);
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + dx, y + dy, { steps: 4 });
    await area.locator('.studio-field-grips output:not([hidden])').waitFor();
    if (cancel) await p.keyboard.press('Escape');
    await p.mouse.up();
  };
  const readCamera = async () => JSON.parse(await canvas.getAttribute('data-camera'));
  const painted = () =>
    canvas.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
        ),
    );
  const expectWidth = async (value) =>
    p.waitForFunction(
      ([selector, value]) => document.querySelector(selector)?.value === value,
      ['#robotics-panel-field .studio-object-card input', value],
    );

  await grip('x+').waitFor();
  assert.equal(await grip('z+').isVisible(), false);
  await drag(grip('x+'), 17, 0, true);
  assert.equal(await width.inputValue(), '15');
  const before = await top.boundingBox();
  await drag(grip('x+'), 17, 0, false);
  await painted();
  assert.ok(Number(await width.inputValue()) > 15);
  assert.ok(Math.abs((await top.boundingBox()).x - before.x) < 1.5);
  await width.fill('15');
  await width.press('Enter');
  await expectWidth('15');

  await view('Перспектива');
  await grip('z+').waitFor();
  await card.getByRole('button', { name: 'Закрыть карточку предмета' }).click();
  await painted();
  const old = await readCamera();
  const box = await project(canvas, [3.027, 2.5, 0.075]);
  await p.mouse.click(box.x, box.y);
  await grip('z+').waitFor();
  await painted();
  assert.deepEqual(await readCamera(), old, 'selection alone moved the field camera');
  const rect = await canvas.boundingBox();
  const x = rect.x + rect.width * 0.32,
    y = rect.y + rect.height * 0.58;
  await p.mouse.move(x, y);
  await p.mouse.down({ button: 'right' });
  await p.mouse.move(x + 26, y + 5);
  await p.mouse.up({ button: 'right' });
  await p.waitForFunction(
    (node) => JSON.parse(node.dataset.camera)[2][0] > 2.99,
    await canvas.elementHandle(),
  );
  assert.ok((await readCamera())[2][0] < 3.09);
  await drag(grip('z+'), 0, -8, false);
  await painted();
  assert.ok(Number(await height.inputValue()) > 15);
  await height.fill('15');
  await height.press('Enter');
  await p.mouse.click(x, y);
  await card.waitFor({ state: 'hidden' });

  // A palette choice is a placement request in perspective as well. A
  // camera gesture returning to its origin must not drop a second object.
  const palette = p.locator('#robotics-panel-field [data-robotics-palette-tool="block-wood"]');
  await p.getByRole('tab', { name: 'Предметы', exact: true }).click();
  await palette.click();
  const placed = area.locator('[data-scene-key^="body:"]:not([data-vector-handle])');
  const count = await placed.count();
  const aim = await project(canvas, [1.55, 1.35, 0]);
  await p.mouse.move(aim.x, aim.y);
  await p.mouse.down();
  await p.mouse.move(aim.x + 24, aim.y);
  await p.mouse.move(aim.x, aim.y);
  await p.mouse.up();
  assert.equal(await placed.count(), count);
  await p.mouse.click(aim.x, aim.y);
  await grip('x+').waitFor();
  assert.equal(await card.getAttribute('aria-label'), 'Деревянный брусок');
  assert.equal(await width.inputValue(), '12');
  await card.getByRole('button', { name: 'Убрать с поля', exact: true }).click();
  await card.waitFor({ state: 'hidden' });
  assert.equal(await placed.count(), count);
  await view('Сверху');
  await p.setViewportSize({ width: 320, height: 760 });
  await area.locator('[data-scene-key=robot]').first().click();
  const rays = card.getByRole('button', { name: 'Лучи датчиков' });
  await rays.waitFor();
  assert.equal(await rays.getAttribute('aria-pressed'), 'false');
  await rays.click();
  assert.equal(await rays.getAttribute('aria-pressed'), 'true');
  await rays.click();
  await card.getByRole('button', { name: 'Закрыть карточку робота' }).click();
  await top.click();
  await grip('x+').waitFor();
  const touch = await p.context().newCDPSession(p);
  try {
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    const { x, y } = await center(grip('x+'));
    for (const [type, dx] of [
      ['touchStart', 0],
      ['touchMove', 13],
      ['touchMove', 18],
      ['touchEnd', 0],
    ]) {
      await touch.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }],
      });
    }
    await painted();
    assert.ok(Number(await width.inputValue()) > 15);
    await width.fill('15');
    await width.press('Enter');
    await view('Перспектива');
    await grip('z+').waitFor();
    await painted();
    assert.ok(
      await grip('z+').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
      }),
      'phone inspector covered the height handle',
    );
  } finally {
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await touch.detach();
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  await view('Сверху');
  await grip('x+').waitFor();
  console.log('PASS direct edits, cancel, phone touch, delayed 3D focus and opt-in rays');
}
