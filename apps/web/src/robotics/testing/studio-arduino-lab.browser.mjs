/* global document, window */
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { checkArduinoParity } from './studio-arduino-parity.browser.mjs';

export async function checkArduinoLab(page) {
  await checkArduinoParity(page);
  await page.reload({ timeout: 90000 });
  await page.getByTestId('robotics-lab').waitFor();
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
  const panel = page.locator('.studio-context-toolbar .studio-inspector-toggle');
  const card = (id) => page.locator('.studio-assembly-cards [data-model="' + id + '"]');
  const openRobotPanel = async () => {
    if ((await panel.getAttribute('aria-expanded')) === 'false') await press(panel);
    await expect(panel).toHaveAttribute('aria-expanded', 'true');
  };
  const openBindings = async () => {
    await openRobotPanel();
    const details = page.locator('.studio-arduino-bindings');
    if (!(await details.evaluate((node) => node.open)))
      await press(details.locator(':scope > summary'));
  };
  await tab('Робот');
  await model.selectOption('ev3');
  await press(on);
  await expect(model).toHaveValue('user');
  await openRobotPanel();
  await expect(card('user')).toHaveAttribute('aria-pressed', 'true');
  await expect(card('ev3')).toHaveCount(0);
  await expect(model.locator('option[value="ev3"]')).toHaveCount(0);
  for (const id of ['arm-parallel', 'arm-articulated']) {
    await expect(card(id)).toBeVisible();
    await expect(card(id)).toBeDisabled();
    await expect(model.locator('option[value="' + id + '"]')).toBeDisabled();
  }
  await press(panel);
  await expect(card('user')).toBeHidden();
  await openRobotPanel();
  for (const control of await page
    .locator(
      '.robotics-run-bar :is(.workbench-simulation-clock-button, .robotics-run-buttons button)',
    )
    .all()) {
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  await press(card('round'));
  await expect(card('round')).toHaveAttribute('aria-pressed', 'true');
  await openBindings();
  await expect(page.locator('.robotics-assembly-settings:visible')).toContainText('N20 1:100');
  // The drive is opt-in. Use the same explicit example as a learner.
  await tab('Код');
  await press(page.locator('.robotics-code-extras > summary'));
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('combobox', { name: 'Пример программы' }).selectOption('safe-rover');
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
  const more = button('Ещё инструменты схемы');
  if (width <= 760) await press(more);
  const undo = tools.getByRole('button', { name: /^Отменить/ });
  await expect(undo).toHaveCount(1);
  await expect(undo).toBeInViewport({ ratio: 1 });
  await expect(tools.getByRole('button', { name: 'Отразить' })).toBeInViewport({ ratio: 1 });
  await press(tools.locator('.workbench-wire-color > summary'));
  await press(tools.getByRole('menuitemradio', { name: 'Цвет провода: Красный' }));
  if (width <= 760) await press(more);
  const circuitInView = async () => {
    await expect
      .poll(() =>
        stage.evaluate((node) => {
          const bounds = node.getBoundingClientRect();
          const parts = [...node.querySelectorAll('[data-component-id] > .workbench-part')];
          return (
            parts.length >= 7 &&
            parts.every((part) => {
              const box = part.getBoundingClientRect();
              return (
                box.width > 0 &&
                box.left >= bounds.left - 1 &&
                box.right <= bounds.right + 1 &&
                box.top >= bounds.top - 1 &&
                box.bottom <= bounds.bottom + 1
              );
            })
          );
        }),
      )
      .toBe(true);
  };
  if ((await libraryButton.getAttribute('aria-expanded')) === 'false') await press(libraryButton);
  await expect(library).toBeVisible();
  await expect(library.getByRole('button', { name: 'Поиск компонентов' })).toBeVisible();
  const shelf = await library.boundingBox();
  const view = await stage.boundingBox();
  assert(view && shelf);
  await circuitInView();
  if (width <= 980) {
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
  const canvas = scheme.locator('.workbench-canvas');
  const zoom = stage.getByRole('button', { name: 'Увеличить масштаб', exact: true });
  if (await zoom.isVisible()) {
    await press(button('Вписать'));
    const fitted = await canvas.getAttribute('viewBox');
    await press(zoom);
    await expect(canvas).not.toHaveAttribute('viewBox', fitted);
    const manual = await canvas.getAttribute('viewBox');
    await press(libraryButton);
    await expect.poll(() => stage.boundingBox()).not.toEqual(view);
    await expect(canvas).toHaveAttribute('viewBox', manual);
    await tab('Робот');
    await expect(page.locator('.studio-assembly-stage > canvas')).toBeVisible();
    await tab('Электроника');
    await expect(libraryButton).toHaveAttribute('aria-expanded', 'false');
    await expect(canvas).toHaveAttribute('viewBox', manual);
    await press(button('Вписать'));
    await press(libraryButton);
    await expect(canvas).toHaveAttribute('viewBox', fitted);
  }
  await press(libraryButton);
  await circuitInView();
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
    const watch = button('Показать или скрыть связанные виды');
    await press(watch);
    await expect(scheme).toBeVisible();
    await expect(page.locator('#robotics-panel-field[data-watch="upper"]')).toBeVisible();
    await expect(page.locator('#robotics-panel-robot[data-watch="lower"]')).toBeVisible();
    await expect(page.locator('#robotics-panel-field .studio-observe-heading')).toBeVisible();
    const circuitBounds = await scheme.boundingBox();
    const fieldBounds = await page.locator('#robotics-panel-field').boundingBox();
    assert(
      circuitBounds && fieldBounds && circuitBounds.y + circuitBounds.height <= fieldBounds.y + 1,
    );
    await press(watch);
    await expect(page.locator('#robotics-panel-field')).toBeHidden();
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
  await openRobotPanel();
  await expect(card('round')).toHaveAttribute('aria-pressed', 'true');
  await press(button('Создать своего робота'));
  await press(button('Копия сборки'));
  await press(button('Создать'));
  await expect(model).toHaveValue('custom-1');
  await openBindings();
  const battery = page.getByRole('combobox', { name: 'Питание сборки' });
  await battery.selectOption('battery-holder-9v-open');
  await press(off);
  await expect(model).toHaveValue('ev3');
  await press(on);
  await expect(model).toHaveValue('custom-1');
  await openBindings();
  await expect(battery).toHaveValue('battery-holder-9v-open');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
}
