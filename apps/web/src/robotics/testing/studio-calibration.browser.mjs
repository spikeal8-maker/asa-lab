/* global console */
import assert from 'node:assert/strict';

export async function checkCalibration(p) {
  const nav = (name) => p.getByRole('tab', { name, exact: true }).click();
  await p.setViewportSize({ width: 1440, height: 900 });
  await nav('Робот');
  const model = p.getByRole('combobox', { name: 'Модель робота', exact: true });
  await model.selectOption('arm-articulated');
  const ui = p.locator('#robotics-panel-robot .studio-arm-controls');
  const grip = ui.getByLabel('Накладки пальцев', { exact: true });
  const cup = ui.getByLabel('Профиль присоски', { exact: true });
  const check = async () => {
    const size = await ui.locator('.studio-calibration').evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return [rect.left, rect.right, el.scrollWidth - el.clientWidth];
    });
    assert(
      size[0] >= -1 && size[1] <= p.viewportSize().width + 1 && size[2] <= 1,
      JSON.stringify(size),
    );
  };
  for (const width of [1440, 390]) {
    await p.setViewportSize({ width, height: 844 });
    const press = (control) => (width === 390 ? control.tap() : control.click());
    const open = async (control) => {
      if (!(await control.isVisible())) await press(ui.locator('.studio-calibration summary'));
      await control.waitFor();
    };
    await open(grip);
    await grip.selectOption('poron320');
    assert.equal(await grip.inputValue(), 'poron320');
    await check();
    await press(ui.getByRole('button', { name: 'Присоска', exact: true }));
    await open(cup);
    await cup.selectOption('sga16');
    const vacuum = ui.getByLabel('Разрежение, кПа');
    assert.equal(await vacuum.inputValue(), '60');
    await vacuum.fill('45');
    await vacuum.press('Enter');
    await check();
    await press(ui.locator('.studio-arm-tools button').first());
    await open(grip);
    assert.equal(await grip.inputValue(), 'poron320');
    await grip.selectOption('studio');
    await press(ui.getByRole('button', { name: 'Присоска', exact: true }));
    await open(cup);
    assert.equal(await vacuum.inputValue(), '45');
    await cup.selectOption('studio');
    await press(ui.locator('.studio-arm-tools button').first());
    console.log('PASS individual tool calibration', width);
  }
}
