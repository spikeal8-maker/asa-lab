/* global document, window */
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

export async function checkArduinoLab(page) {
  const width = page.viewportSize().width;
  const phone = width < 900;
  const press = async (locator) => (phone ? locator.tap() : locator.click());
  const tab = (name) => press(page.getByRole('tab', { name, exact: true }));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const model = page.getByRole('combobox', { name: 'Модель робота', exact: true });
  const scheme = page.locator('#robotics-scheme');
  const stage = scheme.locator('.workbench-stage');
  const library = scheme.locator('.workbench-library');
  const on = button('Arduino'),
    off = button('Упрощённый');
  await tab('Робот');
  await model.selectOption('ev3');
  await press(on);
  await expect(model).toBeHidden();
  await expect(button('TT')).toHaveAttribute('aria-pressed', 'true');
  for (const control of await page
    .locator(
      '.robotics-run-bar :is(.workbench-simulation-clock-button, .robotics-run-buttons button)',
    )
    .all()) {
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  await press(button('N20'));
  await expect(button('N20')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.robotics-assembly-settings:visible')).toContainText('N20 1:100');
  await tab('Электроника');
  await expect(on).toHaveAttribute('aria-pressed', 'true');
  const tools = page.locator('.studio-context-toolbar');
  const libraryButton = button('Показать или скрыть компоненты');
  const toolRow = await tools.boundingBox();
  assert(toolRow && toolRow.width <= width);
  for (const target of [on, off, libraryButton, button('Вписать'), button('Открыть код')]) {
    const rect = await target.boundingBox();
    assert(
      rect && rect.y >= toolRow.y - 1 && rect.y + rect.height <= toolRow.y + toolRow.height + 1,
      'All tools must share one row',
    );
    assert(
      await target.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return node.contains(
          document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
        );
      }),
      'A toolbar action is covered',
    );
  }
  await expect(tools.getByRole('button', { name: /^Отменить/ })).toHaveCount(1);
  if ((await libraryButton.getAttribute('aria-expanded')) === 'false') await press(libraryButton);
  await expect(library).toBeVisible();
  await expect(library.getByRole('button', { name: 'Поиск компонентов' })).toBeVisible();
  const shelf = await library.boundingBox();
  const view = await stage.boundingBox();
  assert(view && shelf);
  if (phone) {
    assert(
      shelf.width >= view.width - 2 && shelf.y >= view.y + view.height - 2,
      'The shelf spans the phone below the circuit',
    );
  } else {
    assert(
      shelf.x >= view.x + view.width - 2 && shelf.height >= view.height - 2,
      'The library must fit at the right',
    );
  }
  await press(library.getByRole('button', { name: 'Поиск компонентов' }));
  const search = library.locator('input[aria-label="Поиск компонентов"]');
  await search.fill('Резистор');
  const resistor = library.getByRole('button', { name: 'Резистор', exact: true });
  await expect(resistor).toBeVisible();
  await press(library.getByRole('button', { name: 'Переключить на список' }));
  await expect(library.locator('.workbench-catalog-grid.list-view')).toBeVisible();
  await expect(resistor).toBeVisible();
  await press(library.getByRole('button', { name: 'Переключить на сетку' }));
  await press(library.getByRole('button', { name: 'Закрыть поиск компонентов' }));
  await press(libraryButton);
  await press(button('Вписать'));
  for (const id of [
    'uno',
    'studio-l298n',
    'studio-power-switch',
    'battery',
    'left-motor',
    'right-motor',
    'sonar',
  ]) {
    const part = scheme.locator('[data-component-id="' + id + '"] > .workbench-part');
    await expect(part).toBeVisible();
    await expect(part).toBeInViewport({ ratio: 0.98 });
  }
  // Open the contact while the wheels are rotating. The Uno and the
  // field clock must keep running through both edges, including on touch.
  const lever = scheme.locator(
    '[data-component-id="studio-power-switch"] [data-testid="spdt-actuator"]',
  );
  const wheels = scheme.locator('[data-motor-rpm]');
  const rpm = () =>
    wheels.evaluateAll((nodes) =>
      nodes.map((n) => Math.abs(Number(n.getAttribute('data-motor-rpm')))),
    );
  const time = async () =>
    Number(await page.getByTestId('robotics-time').getAttribute('data-microseconds'));
  const rotating = async () => (await rpm()).filter((v) => v > 7000).length === 2;
  await press(button('Запустить'));
  await expect.poll(rotating, { timeout: 20000 }).toBe(true);
  const actuatorBox = await lever.boundingBox();
  assert(actuatorBox && actuatorBox.height >= 24);
  await press(lever);
  const contact = scheme.locator(
    '[data-component-id="studio-power-switch"].workbench-component-actuator-active',
  );
  await expect(contact).toHaveCount(1);
  const openedAt = await time();
  await expect
    .poll(
      async () =>
        (await time()) > openedAt + 160000 && (await rpm()).filter((v) => v < 5000).length === 2,
      { timeout: 30000 },
    )
    .toBe(true);
  await expect(button('Остановить')).toBeVisible();
  await expect(page.getByTestId('robotics-notice')).toContainText('Привод выключен');
  const switchedAt = await time();
  await press(lever);
  await expect(contact).toHaveCount(0);
  await expect(page.getByTestId('robotics-notice')).not.toContainText('Привод выключен');
  await expect
    .poll(async () => (await time()) > switchedAt + 80000 && (await rotating()), { timeout: 30000 })
    .toBe(true);
  await press(button('Остановить'));
  await press(button('Сбросить'));
  if (phone) {
    await press(button('Наблюдение'));
    await expect(scheme).toBeHidden();
    await expect(page.getByRole('group', { name: 'Режим наблюдения' })).toBeVisible();
    await press(button('Редактор'));
    await expect(scheme).toBeVisible();
  }
  await press(button('Открыть код'));
  await expect(page.getByTestId('arduino-block-workspace')).toBeVisible();
  await press(button('Закрыть код'));
  await tab('Код');
  await expect(page.getByTestId('arduino-block-workspace')).toBeVisible();
  await press(off);
  await expect(page.locator('.studio-language-select')).toBeInViewport({ ratio: 1 });
  await tab('Робот');
  await expect(model).toHaveValue('ev3');
  await press(on);
  await expect(button('N20')).toHaveAttribute('aria-pressed', 'true');
  await press(button('Создать свою сборку'));
  const custom = page.getByRole('combobox', { name: 'Мои сборки' });
  await expect(custom).toHaveValue('custom-1');
  const battery = page.getByRole('combobox', { name: 'Питание сборки' });
  await battery.selectOption('battery-holder-9v-open');
  await press(off);
  await expect(model).toHaveValue('ev3');
  await press(on);
  await expect(custom).toHaveValue('custom-1');
  await expect(battery).toHaveValue('battery-holder-9v-open');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
}
