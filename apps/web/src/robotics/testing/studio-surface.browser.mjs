/* global console, document */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';

export async function checkFieldSurface(page) {
  const area = page.locator('#robotics-panel-field');
  const panel = area.locator('.studio-field-options');
  const input = (name) => panel.getByLabel(name, { exact: true });
  const nav = (name) => page.getByRole('tab', { name, exact: true }).click();
  const edit = async (label, n) => {
    const box = input(label);
    await box.fill(String(n));
    await box.press('Enter');
    assert.equal(Number(await box.inputValue()), n, label);
  };
  await nav('Поле');
  await page.getByLabel('Файл JSON поля', { exact: true }).setInputFiles({
    name: 'incline.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        format: 'asa-lab/robotics-field/v1',
        physicsProfile: 'rigid-body-3d-v1',
        initialPose: { xMeters: 0.875, yMeters: 0.875, headingRadians: Math.PI / 2 },
        field: {
          widthMeters: 2.4,
          heightMeters: 2.4,
          gridMeters: 0.3,
          surface: 'wood',
          tiles: { enabled: false, sizeMeters: 0.3 },
          obstacles: [],
          balls: [],
          bodies: [],
          floorMarks: [],
        },
      }),
    ),
  });
  const open = async () => {
    // Match the React layout before deciding whether a previously folded
    // mobile drawer must be expanded after a viewport change.
    const compact = page.viewportSize().width === 390;
    await area
      .locator(
        compact
          ? '.robotics-field-editor-body[data-mobile-dock]'
          : '.robotics-field-editor-body:not([data-mobile-dock])',
      )
      .waitFor();
    const expand = area.getByRole('button', { name: 'Развернуть компоненты поля', exact: true });
    if (await expand.isVisible()) await expand.click();
    await area.locator('[data-dock-tab=field]').click();
  };
  const section = async (name, control) => {
    if (!(await input(control).isVisible()))
      await panel.locator('summary').filter({ hasText: name }).click();
    await input(control).waitFor();
  };
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await open();
    await section('Покрытие и трение', 'Покрытие поля');
    await input('Покрытие поля').selectOption('smooth');
    assert.equal(await input('Сцепление, ×').inputValue(), '0.65');
    await edit('Сцепление, ×', 0.8);
    await edit('Качение, ×', 1.25);
    await panel.getByRole('button', { name: 'Тёмный матовый' }).click();
    assert.equal(await input('Цвет поверхности').inputValue(), '#27323d');
    await section('Старт и прохождение', 'Старт X, см');
    assert.equal(Number(await input('Старт X, см').inputValue()), -32.5);
    assert.equal(Number(await input('Старт Y, см').inputValue()), 32.5);
    assert.equal(Number(await input('Курс старта, °').inputValue()), 0);
    await edit('Старт X, см', -18);
    await edit('Старт Y, см', -30);
    await edit('Курс старта, °', 90);
    await page.waitForFunction(() => {
      const canvas = document.querySelector(
        '#robotics-panel-field [data-testid=robotics-field-spatial]',
      );
      return (
        Math.abs(Number(canvas?.dataset.xMeters) - 1.02) < 0.0001 &&
        Math.abs(Number(canvas?.dataset.yMeters) - 1.5) < 0.0001
      );
    });
    await edit('Старт X, см', -32.5);
    await edit('Старт Y, см', 32.5);
    await edit('Курс старта, °', 0);
    await section('Отображение и звук', 'След робота');
    await input('След робота').uncheck();
    await input('Показывать сетку').uncheck();
    await nav('Робот');
    await nav('Поле');
    await open();
    await section('Отображение и звук', 'След робота');
    assert.equal(await input('След робота').isChecked(), false);
    assert.equal(await input('Показывать сетку').isChecked(), false);
    await input('След робота').check();
    await input('Показывать сетку').check();
    assert.equal(await input('Сцепление, ×').inputValue(), '0.8');
    assert.equal(await input('Качение, ×').inputValue(), '1.25');
    await panel.getByRole('button', { name: 'Вернуть свойства покрытия' }).click();
    assert.equal(await input('Качение, ×').inputValue(), '0.6');
    await input('Покрытие поля').selectOption('wood');
    assert.equal(await input('Сцепление, ×').inputValue(), '1');
    assert.ok(
      await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      'Field settings overflow at ' + width,
    );
    console.log('PASS contact settings, Studio origin and shared field views', width);
  }
}
