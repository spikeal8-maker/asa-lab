/* global document, window, console */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

export async function inspectWorkspace({ open, show, errors, out }) {
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [568, 320],
    [720, 360],
    [980, 768],
    [1024, 768],
    [1280, 720],
    [1440, 900],
  ]) {
    const page = await open(width, height);
    const touch = width <= 980;
    const act = (locator) =>
      touch ? locator.tap({ timeout: 2000 }) : locator.click({ timeout: 2000 });
    const shot = (part) =>
      page.screenshot({ path: resolve(out, 'workspace-' + part + '-' + width + '.png') });
    try {
      await show(page, 'reverse-four-gearmotor-load');
      const wire = page.locator('.workbench-wire[data-wire-id="wire-0"]');
      const before = await wire.getAttribute('stroke');
      const point = await wire.evaluate((path) => {
        const matrix = path.getScreenCTM();
        for (const ratio of [0.55, 0.64, 0.42, 0.3, 0.2, 0.7]) {
          const p = path.getPointAtLength(path.getTotalLength() * ratio).matrixTransform(matrix);
          if (document.elementFromPoint(p.x, p.y)?.getAttribute('data-wire-id') === 'wire-0')
            return { x: p.x, y: p.y };
        }
      });
      assert.ok(point, 'No visible wire segment');
      if (touch) await page.touchscreen.tap(point.x, point.y);
      else await page.mouse.click(point.x, point.y);
      await page.waitForTimeout(260);
      await shot('wire');
      const colors = page.locator('.workbench-wire-swatches button');
      assert.equal(await colors.count(), 6);
      await act(colors.nth(5));
      await page.waitForTimeout(160);
      assert.equal(await wire.getAttribute('stroke'), '#8d45c7');
      assert.equal(await page.evaluate(() => window.wb.document.connections[0].color), '#8d45c7');
      await shot('colored');
      if (touch) {
        const palette = await page.locator('.workbench-inspector.wire-selected').boundingBox();
        assert.ok(palette && palette.y >= 0 && palette.y + palette.height < height);
        assert.equal(await colors.nth(5).getAttribute('aria-pressed'), 'true');
        const hit = await colors.nth(5).boundingBox();
        assert.ok(hit.width >= 44 && hit.height >= 44);
      }
      const menu = page.locator('.workbench-wire-more > summary');
      await act(menu);
      await shot('more');
      const bounds = await page.locator('.workbench-wire-more-menu').boundingBox();
      assert.ok(
        bounds &&
          bounds.x >= 0 &&
          bounds.y >= 0 &&
          bounds.x + bounds.width <= width &&
          bounds.y + bounds.height <= height,
        'Menu clipped ' + JSON.stringify(bounds),
      );
      await act(menu);
      const tools = page.locator('.workbench-edit-toggle');
      if (await tools.isVisible()) await act(tools);
      await shot('tools');
      if (touch) assert.equal(await colors.first().isVisible(), false);
      await act(page.locator('.workbench-breadboard-tools button[aria-label^="Отменить"]').first());
      assert.equal(await wire.getAttribute('stroke'), before);
      await page.keyboard.press('Escape');
      await act(page.locator('.workbench-pill.simulate'));
      await page.waitForFunction(() => window.wb.simulationTimeMs > 60);
      await shot('running');
      const bar = await page.locator('.workbench-toolbar').evaluate((el) => ({
        width: el.clientWidth,
        scroll: el.scrollWidth,
        buttons: [...el.querySelectorAll('button')]
          .filter((b) => b.offsetWidth)
          .map((b) => {
            const box = b.getBoundingClientRect();
            return [Math.round(box.left), Math.round(box.right)];
          }),
      }));
      console.log(width, 'toolbar', JSON.stringify(bar));
      assert.ok(bar.buttons.every(([left, right]) => left >= 0 && right <= width));
    } catch (e) {
      console.error(width, e.message.slice(0, 200));
      errors.push(width + ' ' + e.message.slice(0, 130));
    } finally {
      await page.close();
    }
  }
}
