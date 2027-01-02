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
  const fieldControls = async () => {
    // The toolbar is mounted through a portal after the field is ready.
    // evaluateAll alone would also accept a snapshot of an empty toolbar.
    await expect(button('Выбирать предметы', tools)).toBeVisible();
    await expect(button('Следовать за роботом', tools)).toBeVisible();
    return tools
      .locator('[aria-label="Инструменты поля"] button')
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute('aria-label') || n.title || n.textContent).filter(Boolean),
      );
  };
  const restore = async () => {
    if (phone) await press(button('Окна', tools));
    await press(reset);
  };
  const reference = await fieldControls();
  const fieldLibrary = async () => {
    await press(button('Выбрать поле'));
    const gallery = page.locator('dialog.fm-gallery');
    await expect(gallery).toBeVisible();
    const entries = await gallery
      .locator('[data-fm-lesson],[data-fm-preset]')
      .evaluateAll((nodes) => nodes.map((n) => [n.dataset.fmLesson, n.dataset.fmPreset]));
    assert(entries.some(([lesson]) => lesson === 'asa-cargo'));
    await press(button('Закрыть окно', gallery));
    return entries;
  };
  const sharedLibrary = await fieldLibrary();
  const projection = field.getByTestId('robotics-field-spatial');
  const nativeCanvas = await projection.locator('canvas').elementHandle();
  await press(button('Сверху', tools));
  await press(button('Показать поле целиком', tools));
  await press(catalog.locator('[data-robotics-palette-tool="ball-table-tennis"]'));
  await press(field.getByRole('button', { name: /Поставить на поле/ }).first());
  const ball = field.locator('[data-scene-key^="ball:"][data-ball-id]').first();
  const sampleBall = async () =>
    ball.evaluate((n) => [n.dataset.ballId, n.dataset.xMeters, n.dataset.yMeters]);
  const placed = await sampleBall();
  assert(placed[0] && placed.slice(1).every((n) => Number.isFinite(Number(n))));
  await tab('Робот');
  await tab('Поле');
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
  await expect(projection).toHaveAttribute('data-field-view', 'top');
  assert(
    await projection.locator('canvas').evaluate((node, initial) => node === initial, nativeCanvas),
  );
  assert.deepEqual(await sampleBall(), placed);
  assert.deepEqual(await fieldLibrary(), sharedLibrary);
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
  await tab('Код');
  await press(button('Упрощённый', tools));
  await tab('Поле');
  await expect(page.getByTestId('robotics-lab')).toHaveAttribute('data-linked-views', 'false');
  assert.deepEqual(await sampleBall(), placed);
  await tab('Код');
  if (phone && page.viewportSize().width <= 440) {
    const more = button('Ещё инструменты кода', tools);
    await press(more);
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await press(more);
  }
  await press(button('Окна', tools));
  await expect(button('Окна', tools)).toHaveAttribute('aria-expanded', 'true');
  await press(button('Окна', tools));
  await tab('Электроника');
  await press(right);
  await expect(wiring).toBeHidden();
  await press(reset);
  await expect(wiring).toBeVisible();
  await expect(page.getByTestId('robotics-lab')).toHaveAttribute('data-linked-views', 'true');
  await tab('Код');
  await press(button('Arduino', tools));
  await tab('Поле');
  await expect(page.getByTestId('robotics-lab')).toHaveAttribute('data-linked-views', 'true');
  assert.deepEqual(await sampleBall(), placed);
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
