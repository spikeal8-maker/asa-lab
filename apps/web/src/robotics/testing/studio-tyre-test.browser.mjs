/* global console */
import assert from 'node:assert/strict';

export async function checkTyreTest(page) {
  const panel = page.locator('#robotics-panel-field');
  const settings = panel.locator('.studio-field-options');
  const input = (name) => settings.getByLabel(name, { exact: true });
  const button = (name) => settings.getByRole('button', { name, exact: true });
  const surface = input('Покрытие поля');
  const grip = input('Сцепление шин');
  const stiffness = input('Жёсткость шин, Н/мм');
  const open = async (control, name) => {
    if (!(await control.isVisible()))
      await settings.locator('summary').filter({ hasText: name }).click();
    await control.waitFor();
  };
  const nav = (name) => page.getByRole('tab', { name, exact: true }).click();
  for (const [model, width] of [
    ['user', 1440],
    ['round', 390],
  ]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await nav('Робот');
    await page.getByRole('combobox', { name: 'Модель робота', exact: true }).selectOption(model);
    await nav('Поле');
    const expand = panel.getByRole('button', { name: 'Развернуть компоненты поля', exact: true });
    if (await expand.isVisible()) await expand.click();
    await panel.locator('[data-dock-tab=field]').click();
    await open(surface, 'Покрытие и трение');
    await open(input('Модель привода'), 'Двигатели');
    await input('Модель привода').selectOption('realistic');
    const original = await surface.inputValue();
    await surface.selectOption('wood');
    await open(grip, 'Шины ·');
    const before = await grip.inputValue();
    await open(input('Прижим, Н'), 'Расчёт по замерам');
    await input('Прижим, Н').fill('2');
    await input('Тяга, Н').fill('1,2');
    await input('Нагрузка 1, Н').fill('1');
    await input('Сжатие 1, мм').fill('0.05');
    await input('Нагрузка 2, Н').fill('3');
    assert.ok(await button('Применить замеры').isDisabled());
    await input('Сжатие 2, мм').fill('0,15');
    assert.ok(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await button('Применить замеры').click();
    await button('Замеры применены').waitFor();
    assert.equal(await grip.inputValue(), '0.6');
    assert.equal(await stiffness.inputValue(), '20');
    await surface.selectOption('carpet');
    await open(grip, 'Шины ·');
    assert.equal(await stiffness.inputValue(), '18');
    await open(input('Прижим, Н'), 'Расчёт по замерам');
    assert.equal(await input('Прижим, Н').inputValue(), '');
    await surface.selectOption('wood');
    await open(grip, 'Шины ·');
    assert.equal(await stiffness.inputValue(), '20');
    await button('Сбросить настройки шин').click();
    assert.equal(await stiffness.inputValue(), '18');
    assert.equal(await grip.inputValue(), before);
    await surface.selectOption(original);
    console.log('PASS tyre measurements, independent surfaces and reset', model, width);
  }
}
