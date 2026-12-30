/* global document,console */
import assert from 'node:assert/strict';

export async function checkLiveControls(page) {
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tab = (name) => page.getByRole('tab', { name, exact: true });
  const selector = '#robotics-panel-field [data-testid=robotics-field-spatial]';
  const y = () =>
    page
      .locator(selector)
      .first()
      .evaluate((e) => Number(e.dataset.yMeters));
  const pad = page.getByRole('group', { name: 'Клавиши программы', exact: true });
  const up = pad.getByRole('button', { name: 'Вверх', exact: true });
  const back = pad.getByRole('button', { name: 'S', exact: true });
  const rates = page.locator('#electronics-simulation-rate');
  await page.setViewportSize({ width: 1440, height: 900 });
  await tab('Поле').click();
  assert.equal(await pad.count(), 0);
  await button('Изменить скорость моделирования').click();
  await rates.press('Home');
  // Leave enough physical time to release before hitting a boundary.
  for (let i = 0; i < 5; i++) await rates.press('ArrowRight');
  await rates.press('Escape');
  const origin = await y();
  await tab('Код').click();
  await page.locator('.studio-language-select').selectOption('python');
  const code = page.locator('.robotics-studio-source textarea');
  await code.fill('if key("up"):\n    drive(55)\nelif key("s"):\n    drive(-55)');
  await code.blur();
  await button('Запустить').click();
  await up.waitFor();
  assert.equal(await page.locator('.studio-example-serial:visible').count(), 0);
  assert.equal(await pad.locator('.studio-pad-key').count(), 2);
  await tab('Поле').click();
  await up.waitFor();
  await page.keyboard.down('ArrowUp');
  await page.waitForFunction(
    ([s, start]) => Number(document.querySelector(s).dataset.yMeters) > start + 0.02,
    [selector, origin],
  );
  assert.equal(await up.getAttribute('aria-pressed'), 'true');
  await page.keyboard.up('ArrowUp');
  await page.waitForFunction(
    () =>
      document.querySelector('[data-pad-code="ArrowUp"]').getAttribute('aria-pressed') === 'false',
  );
  const handle = button('Переместить пульт');
  const initial = await handle.boundingBox();
  await page.mouse.move(initial.x + 14, initial.y + 12);
  await page.mouse.down();
  await page.mouse.move(initial.x + 134, initial.y - 50, { steps: 5 });
  await page.mouse.up();
  assert.ok((await handle.boundingBox()).x > initial.x + 95);
  await page.keyboard.press('Escape');
  await up.waitFor({ state: 'hidden' });
  await button('Показать пульт').click();
  await up.focus();
  await page.keyboard.down('Enter');
  assert.equal(await up.getAttribute('aria-pressed'), 'true');
  await page.keyboard.up('Enter');
  assert.equal(await up.getAttribute('aria-pressed'), 'false');
  for (const [width, height] of [
    [844, 390],
    [320, 568],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction((w) => document.body.clientWidth <= w, width);
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.studio-pad-key')].every((b) => {
        const r = b.getBoundingClientRect();
        return (
          r.x >= 0 &&
          r.right <= document.documentElement.clientWidth &&
          r.y >= 0 &&
          r.bottom <= document.documentElement.clientHeight &&
          r.width >= 44 &&
          r.height >= 44 &&
          b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        );
      }),
    );
  }
  const touch = await page.context().newCDPSession(page);
  const point = async (key) => {
    const r = await key.boundingBox();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  const forward = await point(up),
    reverse = await point(back);
  const start = await y();
  try {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [forward] });
    await page.waitForFunction(
      ([s, y0]) => Number(document.querySelector(s).dataset.yMeters) > y0 + 0.025,
      [selector, start],
    );
    const reached = await y();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [reverse] });
    await page.waitForFunction(
      ([s, y0]) => Number(document.querySelector(s).dataset.yMeters) < y0 - 0.01,
      [selector, reached],
    );
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await page.waitForFunction(
      () => !document.querySelector('.studio-pad-key[aria-pressed="true"]'),
    );
  } finally {
    await touch.detach();
  }
  await button('Пауза').tap();
  await pad.waitFor({ state: 'hidden' });
  await button('Продолжить').tap();
  await up.waitFor();
  await button('Сбросить').tap();
  await pad.waitFor({ state: 'hidden' });
  assert.equal(await y(), origin);
  console.log('PASS conditional keyboard and touch movement, reversal, drag, pause and reset');
}
