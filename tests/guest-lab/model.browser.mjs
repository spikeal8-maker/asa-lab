import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

// Run with node --test tests/guest-lab/model.browser.mjs. Route every request
// to the checked-in files so no portal, credentials or server are required.
const root = new URL('../../apps/web/public/guest-lab/', import.meta.url);
const origin = 'https://guest.invalid';
const raw = gunzipSync(await readFile(new URL('tt-data.gz', root)));
const meta = JSON.parse(raw.toString('utf8', 20, 20 + raw.readUInt32LE(12)));
const mesh = meta.nodes
  .filter((n) => n.mesh != null)
  .map((n) => {
    const primitive = meta.meshes[n.mesh].primitives[0];
    return [n.name, meta.accessors[primitive.indices].count];
  });

for (const [mode, width, height, activation] of [
  ['fast', 1440, 900, 'auto'],
  ['save', 390, 844, 'tap'],
  ['slow', 1440, 900, 'keyboard'],
  ['save', 320, 640, 'assembly'],
  ['legacy', 390, 844, 'auto'],
]) {
  test('TT ' + width + 'x' + height + ' ' + mode + ' ' + activation, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const mobile = width < 800;
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: mobile,
      hasTouch: mobile,
      deviceScaleFactor: mobile ? 2 : 1,
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(12000);
    const requests = [],
      errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const file = url.pathname.slice(1);
      requests.push(file);
      return route.fulfill({ path: fileURLToPath(new URL(file, root)) });
    });
    await page.addInitScript((mode) => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: mode === 'save', effectiveType: mode === 'slow' ? '3g' : '4g' },
      });
      if (mode === 'legacy')
        Object.defineProperty(window, 'DecompressionStream', { value: undefined });
    }, mode);
    await page.goto(origin + '/index.html');
    await page.waitForFunction(() => document.querySelector('#poster').naturalWidth > 0);
    await page.waitForFunction(() => window.asaReady);
    const stage = page.locator('#stage');
    const canvas = page.locator('#machine');
    const geometry = () =>
      requests.filter((f) => ['tt-data.gz', 'studio-tt.glb', 'tt-ao.bin'].includes(f));
    if (activation !== 'auto') {
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      assert.deepEqual(geometry(), []);
      assert.ok(await page.locator('#poster').isVisible());
      if (activation === 'keyboard') await canvas.press('ArrowRight');
      if (activation === 'tap') await canvas.tap();
      if (activation === 'assembly') await page.locator('#build').click();
    }
    await page.locator('#stage.has-model').waitFor();
    assert.equal(await stage.getAttribute('aria-busy'), null);
    assert.equal(await page.locator('#poster').isVisible(), false);
    assert.deepEqual(
      await page.evaluate(() => window.asaTTParts().map((m) => [m.name, m.cnt])),
      mesh,
    );
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    if (activation === 'assembly') {
      await page.locator('#mount').waitFor();
      await page.locator('#buildCancel').click();
    }
    const axis = page.locator('.axis path').first();
    const before = await axis.getAttribute('d');
    const box = await canvas.boundingBox();
    const x = box.x + box.width * 0.44,
      y = box.y + box.height * 0.45;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 48, y, { steps: 3 });
    await page.mouse.up();
    await page.waitForFunction(
      (before) => document.querySelector('.axis path').getAttribute('d') !== before,
      before,
    );
    assert.deepEqual(
      geometry(),
      mode === 'legacy' ? ['studio-tt.glb', 'tt-ao.bin'] : ['tt-data.gz'],
    );
    assert.deepEqual(errors, []);
  });
}
