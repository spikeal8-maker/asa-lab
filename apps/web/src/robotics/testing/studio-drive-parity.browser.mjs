/* global document,console */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';

const field = '#robotics-panel-field [data-testid=robotics-field-spatial]';
const course = {
  format: 'asa-lab/robotics-field/v1',
  physicsProfile: 'rigid-body-3d-v1',
  initialPose: { xMeters: 0.6, yMeters: 0.2, headingRadians: Math.PI / 2 },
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

export async function checkDriveParity(page) {
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tab = (name) => page.getByRole('tab', { name, exact: true });
  const language = page.getByRole('combobox', { name: 'Режим программирования' });
  const start = button('Запустить');
  const read = () =>
    page
      .locator(field)
      .first()
      .evaluate(({ dataset }) => ({
        x: Number(dataset.xMeters),
        y: Number(dataset.yMeters),
        us: Number(dataset.microseconds),
        left: Number(document.querySelector('[data-testid=robotics-left-rpm]')?.dataset.rpm),
        right: Number(document.querySelector('[data-testid=robotics-right-rpm]')?.dataset.rpm),
      }));

  await page.setViewportSize({ width: 1440, height: 900 });
  await tab('Поле').click();
  await page.getByLabel('Файл JSON поля', { exact: true }).setInputFiles({
    name: 'straight.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(course)),
  });
  await page.waitForFunction(
    (selector) => Number(document.querySelector(selector)?.dataset.xMeters) === 0.6,
    field,
  );
  // Accelerate presentation only. The program and its own waits control the motors.
  await button('Изменить скорость моделирования').click();
  await page.locator('#electronics-simulation-rate').press('End');
  await page.keyboard.press('Escape');
  for (const [model, motor, width] of [
    ['user', 'TT', 1440],
    ['round', 'N20', 390],
    ['ev3', 'EV3', 1440],
  ]) {
    const phone = width === 390;
    const press = (control) => (phone ? control.tap() : control.click());
    await page.setViewportSize({ width, height: phone ? 844 : 900 });
    await press(tab('Робот'));
    await page.getByRole('combobox', { name: 'Модель робота', exact: true }).selectOption(model);
    await page
      .locator('canvas[data-assembly-ready="true"][data-assembly-preset="' + model + '"]')
      .first()
      .waitFor();
    const distances = [];
    for (const mode of ['blocks', 'python', 'cpp']) {
      const label = motor + ' ' + width + ' ' + mode;
      await press(tab('Код'));
      await language.selectOption(mode);
      if (phone) await press(button('Ещё инструменты кода'));
      await press(button('Примеры программ'));
      await press(page.locator('dialog[open] [data-example="v24-forward-time"]'));
      await press(button('Открыть программу'));
      assert.equal(await language.inputValue(), mode, label);
      await press(tab('Поле'));
      const before = await read();
      assert.equal(before.us, 0, label);
      assert(
        Math.hypot(before.x - 0.6, before.y - 0.2) < 1e-6,
        label + ' ' + JSON.stringify(before),
      );
      await press(start);
      await page.waitForFunction(
        (selector) => Number(document.querySelector(selector)?.dataset.microseconds) > 0,
        field,
      );
      await start.waitFor({ timeout: 30000 });
      const end = await read();
      const cm = 100 * (end.y - before.y);
      const detail = label + ' ' + JSON.stringify(end);
      // The target is 50 cm forward along +Y. A sideways or reverse drive must fail.
      assert(Math.hypot(100 * (end.x - before.x), cm - 50) <= 2, detail);
      assert(Math.abs(end.left) < 0.25 && Math.abs(end.right) < 0.25, detail);
      distances.push(cm);
      if (mode === 'blocks') {
        const views = button('Показать или скрыть связанные виды');
        if (phone) await press(views);
        await press(button('Все показания датчиков').first());
        const panel = page.getByRole('dialog', { name: 'Датчики и приводы' });
        await panel.waitFor();
        const losses = await panel
          .locator('p')
          .filter({ hasText: 'Потери при качении' })
          .locator('b')
          .allTextContents();
        assert.equal(losses.length, 2, detail);
        for (const value of losses) {
          assert(Number(value.replace(' Дж', '').replace(',', '.')) > 0, label + ' ' + value);
        }
        await press(button('Закрыть показания'));
        if (phone) await press(views);
      }
      await press(button('Сбросить'));
      await page.waitForFunction(
        (selector) => Number(document.querySelector(selector)?.dataset.microseconds) === 0,
        field,
      );
    }
    assert(Math.max(...distances) - Math.min(...distances) <= 0.5, motor + ' ' + distances);
    console.log('PASS 50 cm, blocks/Python/C++', motor, width, distances);
  }
}
