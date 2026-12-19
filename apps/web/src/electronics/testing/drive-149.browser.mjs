/* global window,document */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';

// Run catalog-gallery.browser.mjs <dir> --visual --drive-149.
// A saved SPST project predating the regulator and pull-down options.
export async function checkDualDrive({ open, show, errors, out }) {
  const fixture = await open(390, 844);
  const doc = await fixture.evaluate(() => {
    const d = window.dualSwitchDrive(5);
    const p = d.components.find((c) => c.id === 'driver').stateProperties;
    delete p.inputPullDowns;
    delete p.lowDropoutRegulator;
    return d;
  });
  await fixture.close();
  await writeFile(resolve(out, '149.json'), JSON.stringify(doc, null, 2));
  const frames = [];
  for (const [width, height] of [
    [390, 844],
    [1440, 900],
    [320, 568],
    [720, 360],
  ]) {
    const page = await open(width, height, { id: 'dual', title: 'Электрическая цепь 149', doc });
    const clip = page.video();
    const shot = async (label) =>
      page.screenshot({ path: resolve(out, label + '-' + width + '.png') });
    try {
      await show(page, 'dual');
      assert.deepEqual(await page.getByTestId('gearmotor-output-rpm').allTextContents(), [
        '0 об/мин',
        '0 об/мин',
      ]);
      await page.evaluate(() => window.wb.toggleSimulation());
      const check = async (label, top, bottom) => {
        const t = await page.evaluate(() => window.wb.simulationTimeMs);
        await page.waitForFunction((t) => window.wb.simulationTimeMs > t + 420, t, {
          timeout: 12000,
        });
        await page.waitForTimeout(440);
        await shot(label);
        const frame = await page.evaluate(() => {
          const w = window.wb,
            r = w.result;
          const parts = ['m0', 'm1'].map((id) => {
            const root = document.querySelector(
              '[data-testid="schematic-component"][data-component-id="' + id + '"]',
            );
            const body = root.getBoundingClientRect();
            const output = document.querySelector(
              '[data-testid="gearmotor-output-rpm"][data-component-id="' + id + '"]',
            );
            const label = output.getBoundingClientRect();
            return {
              visible:
                output.textContent.endsWith(' об/мин') &&
                label.width > 0 &&
                label.left >= body.left &&
                label.right <= body.right &&
                label.top >= body.top &&
                label.bottom <= body.bottom &&
                label.left >= 0 &&
                label.right <= window.innerWidth &&
                label.top >= 0 &&
                label.bottom <= window.innerHeight,
              rpm: r.components.find((c) => c.componentId === id).outputRpm,
              visual: Number(
                root?.querySelector('[data-output-rpm]')?.getAttribute('data-output-rpm'),
              ),
            };
          });
          const v = r.components.find((c) => c.componentId === 'driver').terminalVoltages;
          return {
            parts,
            ms: w.simulationTimeMs,
            vs: v['+12V'] - v.GND,
            logic: v['+5V'] - v.GND,
            passed: r.quality.passed,
            codes: r.diagnostics.map((d) => d.code),
            overflow: document.body.scrollWidth > window.innerWidth,
          };
        });
        frames.push({ width, height, label, ...frame });
        assert.equal(frame.passed, true);
        assert.equal(frame.overflow, false);
        assert.deepEqual(frame.codes, ['circuit_ok']);
        for (const [i, p] of frame.parts.entries()) {
          const expected = i ? bottom : top;
          assert.ok(p.visible, JSON.stringify(frame));
          assert.ok(expected ? p.rpm * expected > 180 : Math.abs(p.rpm) < 3, JSON.stringify(frame));
          assert.ok(
            expected ? p.visual * expected > 0 : Math.abs(p.visual) < 3,
            JSON.stringify(frame),
          );
        }
      };
      const toggle = async (i) => {
        const el = page
          .locator(
            '[data-testid="schematic-component"][data-component-id="sw' + i + '"] .workbench-part',
          )
          .first();
        if (width <= 980) await el.tap();
        else await el.click();
        await page.waitForTimeout(160);
      };
      await check('start', -1, 1);
      await toggle(1);
      await toggle(3);
      await check('stop', 0, 0);
      await toggle(2);
      await toggle(4);
      await check('reverse', 1, -1);
      await toggle(4);
      await toggle(3);
      await check('both-positive', 1, 1);
      await toggle(2);
      await toggle(3);
      await toggle(1);
      await toggle(4);
      await check('both-negative', -1, -1);
      await page.evaluate(() => window.wb.toggleSimulation());
    } catch (e) {
      await shot('failed');
      throw e;
    } finally {
      await page.close();
      await clip.saveAs(resolve(out, '149-' + width + '.webm'));
      await clip.delete();
      await writeFile(resolve(out, 'frames.json'), JSON.stringify(frames, null, 2));
    }
  }
  assert.deepEqual(errors, []);
}
