/* global document,console */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';

const selector = '#robotics-panel-field [data-testid=robotics-field-spatial]';
const field = {
  format: 'asa-lab/robotics-field/v1',
  physicsProfile: 'rigid-body-3d-v1',
  initialPose: { xMeters: 0.6, yMeters: 0.25, headingRadians: Math.PI / 2 },
  field: {
    widthMeters: 1.2,
    heightMeters: 2.4,
    gridMeters: 0.3,
    tiles: { sizeMeters: 0.3, enabled: true },
    surface: 'wood',
    floorMarks: [],
    obstacles: [],
    balls: [],
    bodies: [],
  },
};
const ledge = {
  ...field,
  initialPose: { xMeters: 4.46, yMeters: 5.05, headingRadians: 0 },
  field: {
    ...field.field,
    widthMeters: 10,
    heightMeters: 10,
    surface: 'smooth',
    obstacles: [
      {
        id: 'object-29',
        label: 'Ярус 20 см',
        xMeters: 3.925,
        yMeters: 4.6,
        widthMeters: 0.65,
        heightMeters: 0.9,
        headingRadians: 0,
        verticalHeightMeters: 0.2,
        massKg: 4.972889600000011,
        appearance: {
          variantId: 'platform-30',
          material: 'pvc',
          color: '#f4f4ee',
          massMode: 'auto',
          shellMm: 2,
        },
      },
    ],
  },
};

export async function checkContinuous(p) {
  const button = (name) => p.getByRole('button', { name, exact: true });
  const tab = (name) => p.getByRole('tab', { name, exact: true }).click();
  const read = () =>
    p
      .locator(selector)
      .first()
      .evaluate(({ dataset: d }) => ({ x: +d.xMeters, y: +d.yMeters, t: +d.microseconds }));
  const until = (t) =>
    p.waitForFunction(
      ([s, t]) => Number(document.querySelector(s)?.dataset.microseconds) >= t,
      [selector, t],
      { timeout: 80000 },
    );
  const stop = button('Остановить');
  const start = button('Запустить');
  const reset = button('Сбросить');
  const lift = button('Поставить робота на колёса');
  async function load(course) {
    await p.getByLabel('Файл JSON поля', { exact: true }).setInputFiles({
      name: 'course.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(course)),
    });
    await p.waitForFunction(
      ([s, x]) => Number(document.querySelector(s)?.dataset.xMeters) === x,
      [selector, course.initialPose.xMeters],
    );
  }
  async function fits() {
    await stop.waitFor();
    assert.ok(
      await stop.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return (
          el.scrollWidth <= el.clientWidth + 1 &&
          [...el.children].every((child) => {
            const c = child.getBoundingClientRect();
            return !c.width || (c.left >= r.left - 1 && c.right <= r.right + 1);
          })
        );
      }),
      'Stop label fits',
    );
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  await tab('Робот');
  await p.getByRole('combobox', { name: 'Модель робота', exact: true }).selectOption('round');
  await tab('Поле');
  await load(field);
  await tab('Код');
  await p.locator('.studio-language-select').selectOption('python');
  const code = p.locator('.robotics-studio-source textarea');
  await code.fill('if key("up"):\n    drive(100)');
  await code.blur();
  await tab('Поле');
  await button('Изменить скорость моделирования').click();
  await p.locator('#electronics-simulation-rate').press('End');
  await p.keyboard.press('Escape');
  await start.click();
  await fits();
  await until(41000000);
  await p.keyboard.down('ArrowUp');
  await p.waitForFunction(
    (s) => Number(document.querySelector(s).dataset.yMeters) > 0.33,
    selector,
  );
  await p.keyboard.up('ArrowUp');
  await button('Пауза').click();
  await button('Продолжить').waitFor();
  const paused = await read();
  await stop.click();
  assert.deepEqual(await read(), paused);
  await start.click();
  await until(paused.t + 100000);
  await stop.click();
  const stopped = await read();
  assert.ok(Math.abs(stopped.y - paused.y) < 0.01, JSON.stringify({ paused, stopped }));
  await reset.click();
  assert.deepEqual(await read(), { x: 0.6, y: 0.25, t: 0 });
  console.log('PASS controls after 41 s, pause, Stop, restart and full reset', paused.t, stopped.t);

  await load(ledge);
  await p.setViewportSize({ width: 390, height: 844 });
  const collapse = button('Свернуть компоненты поля');
  if (await collapse.isVisible()) await collapse.tap();
  await start.tap();
  await fits();
  await p.keyboard.down('ArrowUp');
  await until(2000000);
  await p.keyboard.up('ArrowUp');
  await lift.waitFor();
  await stop.tap();
  const upside = await read();
  assert.ok(upside.x > 4.6);
  await lift.tap();
  await lift.waitFor({ state: 'hidden' });
  const upright = await read();
  assert.ok(Math.hypot(upright.x - upside.x, upright.y - upside.y) < 0.002);
  assert.equal(upright.t, upside.t);
  await start.tap();
  await until(upright.t + 250000);
  await stop.tap();
  assert.equal(await lift.count(), 0);
  assert.ok(Math.abs((await read()).x - upright.x) < 0.01);
  await reset.tap();
  assert.deepEqual(await read(), { x: 4.46, y: 5.05, t: 0 });
  console.log('PASS 390px rollover, touch Stop, right in place and restart', upright);
}
