/* global console */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';

export async function checkStackDrag(page) {
  const area = page.locator('#robotics-panel-field');
  const button = (name) => page.getByRole('button', { name, exact: true }).first();
  const body = (id) => area.locator('[data-body-id="' + id + '"][data-scene-key]').first();
  const center = async (target) => {
    const rect = await target.boundingBox();
    assert.ok(rect && rect.width > 0 && rect.height > 0);
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  };
  const cube = (id, xMeters, size) => ({
    id,
    kind: 'box',
    label: id,
    widthMeters: size,
    depthMeters: size,
    heightMeters: 0.15,
    massKg: 0.08,
    xMeters,
    yMeters: 1.24,
    headingRadians: 0,
    contactFrictionCoefficient: 0.5,
    slidingFrictionCoefficient: 0.3,
    restitution: 0,
  });
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  for (const width of [1440, 390]) {
    const mobile = width === 390;
    await page.setViewportSize({ width, height: mobile ? 844 : 900 });
    await area
      .locator(
        mobile
          ? '.robotics-field-editor-body[data-mobile-dock]'
          : '.robotics-field-editor-body:not([data-mobile-dock])',
      )
      .waitFor();
    await page.getByLabel('Файл JSON поля', { exact: true }).setInputFiles({
      name: 'stack.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          format: 'asa-lab/robotics-field/v1',
          physicsProfile: 'rigid-body-3d-v1',
          initialPose: { xMeters: 0.4, yMeters: 0.28, headingRadians: Math.PI / 2 },
          field: {
            widthMeters: 2,
            heightMeters: 2,
            gridMeters: 0.3,
            snapEnabled: false,
            surface: 'wood',
            tiles: { enabled: false, sizeMeters: 0.3 },
            obstacles: [],
            floorMarks: [],
            balls: [],
            // The lower cube comes last in SVG. It must not steal a touch on the load.
            bodies: [cube('load', 0.72, 0.14), cube('platform', 1.28, 0.3)],
          },
        }),
      ),
    });
    const load = body('load'),
      platform = body('platform');
    await load.waitFor({ state: 'attached' });
    if (mobile && (await button('Свернуть компоненты поля').isVisible()))
      await button('Свернуть компоненты поля').click();
    await button('Сверху').click();
    await button('Показать поле целиком').click();
    const cdp = mobile ? await page.context().newCDPSession(page) : null;
    const touch = (type, p) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
    const indicator = area.locator('.studio-drag-level');
    const drag = async (from, to, level) => {
      if (mobile) await touch('touchStart', from);
      else {
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
      }
      try {
        for (let i = 1; i <= 6; i++) {
          const p = {
            x: from.x + ((to.x - from.x) * i) / 6,
            y: from.y + ((to.y - from.y) * i) / 6,
          };
          if (mobile) await touch('touchMove', p);
          else await page.mouse.move(p.x, p.y);
        }
        await indicator.waitFor({ timeout: 4000 });
        assert.ok(
          Math.abs(Number(await indicator.getAttribute('data-height-meters')) - level) < 1e-6,
          'visible elevation while dragging',
        );
      } finally {
        if (mobile) await touch('touchEnd');
        else await page.mouse.up();
      }
      await indicator.waitFor({ state: 'hidden', timeout: 4000 });
    };
    try {
      const start = await center(load);
      await drag(start, await center(platform), 0.15);
      assert.ok(
        Math.abs(Number(await load.getAttribute('data-x-meters')) - 1.28) < 0.02,
        'load on platform',
      );
      const card = area.locator('.studio-object-card');
      const expand = card.getByRole('button', { name: 'Увеличить карточку' });
      if (await expand.isVisible()) await expand.click();
      const height = card.getByLabel('Z, см', { exact: true });
      assert.equal(Number(await height.inputValue({ timeout: 3000 })), 15, 'stored support height');
      await card.getByRole('button', { name: 'Уменьшить карточку' }).click();
      await drag(await center(load), start, 0);
      assert.ok(
        Math.abs(Number(await load.getAttribute('data-x-meters')) - 0.72) < 0.02,
        'load back on ground',
      );
      assert.equal(
        Number(await platform.getAttribute('data-x-meters')),
        1.28,
        'lower support did not move',
      );
      if (await expand.isVisible()) await expand.click();
      assert.equal(Number(await height.inputValue()), 0);
      console.log('PASS stack a load and take it down, live height and card', width);
    } finally {
      if (cdp) await cdp.detach();
    }
  }
}
