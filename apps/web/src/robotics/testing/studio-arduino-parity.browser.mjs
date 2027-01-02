/* global document */
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';

/** Drive the same actual controls in both editors, including on touch. */
export async function checkArduinoParity(page) {
  const phone = page.viewportSize().width <= 900;
  const press = (locator) => (phone ? locator.tap() : locator.click());
  const tab = (name) => press(page.getByRole('tab', { name, exact: true }));
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const tools = page.locator('.studio-context-toolbar');
  const left = button('Показать или скрыть связанные виды', tools);
  const right = button('Показать или скрыть компоненты', tools);
  const reset = button('Восстановить расположение панелей');
  const field = page.locator('#robotics-panel-field');
  const robot = page.locator('#robotics-panel-robot');
  const camera = field.locator('.studio-camera-rail');
  const catalog = field.locator('#robotics-field-catalog');
  const fieldControls = () =>
    tools
      .locator('[aria-label="Инструменты поля"] button')
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute('aria-label') || n.title || n.textContent).filter(Boolean),
      );
  const restore = async () => {
    if (phone) await press(button('Окна', tools));
    await press(reset);
  };
  const reference = await fieldControls();
  assert(reference.includes('Выбирать предметы') && reference.includes('Следовать за роботом'));
  await tab('Электроника');
  const wiring = page.locator('#studio-wiring-inspector');
  await expect(wiring).toContainText('ENA');
  await expect(wiring).toContainText('D5');
  await press(right);
  await expect(wiring).toBeHidden();
  await press(right);
  if (phone) {
    await press(left);
    await expect(wiring).toBeHidden();
    await expect(field).toBeVisible();
    await press(left);
  }
  await expect(wiring).toBeVisible();
  await press(button('Arduino', tools));
  await tab('Поле');
  await expect(catalog).toBeVisible();
  assert.deepEqual(await fieldControls(), reference);
  if (!phone) {
    await press(left);
    await expect(robot).toBeHidden();
    await press(right);
    await expect(catalog).toBeHidden();
    await restore();
    await expect(robot).toBeVisible();
    await expect(catalog).toBeVisible();
  }
  await press(button('Окна', tools));
  await press(button('Точная разметка'));
  await expect(button('Сверху', tools)).toBeVisible();
  await press(button('Запустить'));
  await expect
    .poll(
      async () => Number(await page.getByTestId('robotics-time').getAttribute('data-microseconds')),
      { timeout: 20000 },
    )
    .toBeGreaterThan(200000);
  await press(button('Остановить'));
  await press(button('Сбросить'));
  await restore();
  assert.deepEqual(await fieldControls(), reference);

  await tab('Робот');
  if (phone) await press(left);
  await expect(camera).toBeVisible();
  await press(button('Следовать за роботом', camera));
  await expect(button('Следовать за роботом', camera)).toHaveAttribute('aria-pressed', 'true');
  await press(button('Всё поле сверху', camera));
  const pick = field.locator('.studio-view-picker').first();
  await press(pick);
  await press(page.getByRole('menuitemradio', { name: 'Рисунок', exact: true }));
  await expect(page.locator('.studio-drawing-preview')).toBeVisible();
  await restore();
  if (phone) await press(left);
  await expect(camera).toBeVisible();

  await tab('Код');
  const blocks = page.getByTestId('arduino-block-workspace');
  await expect(blocks).toBeVisible();
  const identity = await blocks.elementHandle();
  if (phone) {
    await press(button('Показать поле', tools));
    await press(button('Показать модель рядом с полем', field));
  } else {
    await press(left);
    await expect(field).toBeHidden();
    await press(left);
  }
  await expect(robot).toBeVisible();
  await expect(camera).toBeVisible();
  const [canvas, model, editor] = await Promise.all([
    field.boundingBox(),
    robot.boundingBox(),
    blocks.boundingBox(),
  ]);
  assert(canvas && model && editor);
  if (phone) {
    assert(canvas.y >= editor.y + editor.height - 1 && model.x >= canvas.x + canvas.width - 1);
  } else {
    assert(model.y >= canvas.y + canvas.height - 1 && editor.x >= canvas.x + canvas.width - 1);
  }
  await restore();
  assert(await blocks.evaluate((node, initial) => node === initial, identity));
  await expect(button('Arduino', tools)).toHaveAttribute('aria-pressed', 'true');
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
  );
}
