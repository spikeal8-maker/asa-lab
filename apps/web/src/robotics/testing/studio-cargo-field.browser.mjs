/* global console, document */
import assert from 'node:assert/strict';

export async function checkCargoField(page) {
  const button = (name) => page.getByRole('button', { name, exact: true });
  const panel = page.locator('#robotics-panel-field');
  const view = panel.locator('[data-testid=robotics-field-spatial]').first();
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  for (const width of [1440, 390]) {
    const mobile = width === 390;
    await page.setViewportSize({ width, height: mobile ? 844 : 900 });
    const press = async (locator) => (mobile ? locator.tap() : locator.click());
    await panel
      .locator(
        mobile
          ? '.robotics-field-editor-body[data-mobile-dock]'
          : '.robotics-field-editor-body:not([data-mobile-dock])',
      )
      .waitFor();
    if (await button('Развернуть компоненты поля').isVisible())
      await press(button('Развернуть компоненты поля'));
    await press(button('Выбрать поле'));
    await page
      .getByRole('combobox', { name: 'Задание грузового терминала' })
      .selectOption('asa-cargo');
    await press(page.locator('[data-fm-lesson=asa-cargo]'));
    await press(button('Загрузить задание'));
    await panel.locator('canvas[data-studio-assembly="ev3"]').first().waitFor();
    const x = async () => Number(await view.getAttribute('data-x-meters'));
    const loadX = async () =>
      Number(await panel.locator('[data-body-id=cargo]').first().getAttribute('data-x-meters'));
    assert.equal(await x(), 1.6);
    const before = await loadX();
    assert.ok(before > 1.73 && before < 1.75);
    await press(button('Запустить'));
    await page.waitForFunction(
      () =>
        Number(
          document.querySelector('#robotics-panel-field [data-testid=robotics-field-spatial]')
            ?.dataset.microseconds,
        ) >= 2400000,
      null,
      { timeout: 30000 },
    );
    await button('Запустить').waitFor();
    const end = await x();
    assert.ok(end > 1.7 && end < 1.8, 'program carried the crate to the stand');
    assert.ok(Math.abs((await loadX()) - 1.965) < 0.08, 'the crate is over the stand');
    await press(button('Сбросить'));
    assert.equal(await loadX(), before);
    assert.equal(await x(), 1.6);
    console.log('PASS load, drive and reset the cargo lesson', width);
    for (const model of [
      mobile ? 'round' : 'user',
      'ev3',
      'arm-parallel',
      'arm-articulated',
      'arm-articulated-long',
    ]) {
      const arm = model.startsWith('arm-');
      if (await button('Развернуть компоненты поля').isVisible())
        await press(button('Развернуть компоненты поля'));
      await press(button('Выбрать поле'));

      await page
        .getByRole('combobox', { name: 'Задание грузового терминала' })
        .selectOption('asa-stack-' + model);
      await press(page.locator('[data-fm-lesson=asa-cargo]'));
      await press(button('Загрузить задание'));
      await panel
        .locator('canvas[data-studio-assembly="' + model + '"]')
        .first()
        .waitFor();
      const initial = await loadX();
      if (arm) assert.ok(initial > 1.8);
      else assert.equal(initial, model === 'ev3' ? 1.745 : 1.75);
      await press(button('Запустить'));
      await page.waitForFunction(
        () =>
          Number(
            document.querySelector('#robotics-panel-field [data-body-id=cargo]')?.dataset
              .centerZMeters,
          ) > 0.05,
        null,
        { timeout: 60000 },
      );
      await button('Запустить').waitFor({ timeout: 60000 });
      const location = async (id, key) =>
        Number(
          await panel
            .locator('[data-body-id=' + id + ']')
            .first()
            .getAttribute('data-' + key + '-meters'),
        );
      for (const axis of ['x', 'y']) {
        const delta = (await location('cargo', axis)) - (await location('target', axis));
        assert.ok(Math.abs(delta) < 0.01, model + ' ' + axis + ' misalignment ' + delta);
      }
      assert.ok(Math.abs((await location('cargo', 'center-z')) - 0.06) < 0.001, model + ' top');
      assert.ok(Math.abs((await location('target', 'center-z')) - 0.02) < 0.001, model + ' bottom');
      await press(button('Сбросить'));
      assert.equal(await loadX(), initial);
      assert.equal(await x(), 1.6);
      console.log('PASS load, stack and reset the warehouse lift', model, width);
    }
  }
}
