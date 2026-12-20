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
  ['save', 1440, 900, 'start'],
  ['slow', 1440, 900, 'track'],
  ['save', 1440, 900, 'track-code'],
  ['save', 390, 844, 'track'],
  ['save', 1440, 900, 'track-reduced'],
]) {
  test('TT ' + width + 'x' + height + ' ' + mode + ' ' + activation, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const mobile = width < 800;
    const field = activation === 'start' || activation.startsWith('track');
    const overhead = mobile || activation === 'track-reduced';
    const hold = Promise.withResolvers();
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: mobile,
      hasTouch: mobile,
      deviceScaleFactor: mobile ? 2 : 1,
      reducedMotion: field && activation !== 'track-reduced' ? 'no-preference' : 'reduce',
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
      if (activation === 'track' && !mobile && file === 'tt-data.gz') await hold.promise;
      return route.fulfill({ path: fileURLToPath(new URL(file, root)) });
    });
    await page.addInitScript((mode) => {
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: mode === 'save', effectiveType: mode === 'slow' ? '3g' : '4g' },
      });
      if (mode === 'legacy')
        Object.defineProperty(window, 'DecompressionStream', { value: undefined });
    }, mode);
    const hash =
      activation === 'track-code' ? '#track-code' : activation.startsWith('track') ? '#track' : '';
    const pending =
      hash === '#track' && !overhead ? page.waitForRequest(origin + '/tt-data.gz') : null;
    await page.goto(origin + '/index.html' + hash);
    await page.waitForFunction(() => document.querySelector('#poster').naturalWidth > 0);
    await page.waitForFunction(() => window.asaReady);
    const stage = page.locator('#stage');
    const canvas = page.locator('#machine');
    const geometry = () =>
      requests.filter((f) => ['tt-data.gz', 'studio-tt.glb', 'tt-ao.bin'].includes(f));
    if (field) {
      if (activation === 'start') {
        assert.deepEqual(geometry(), []);
        await page.locator('#start').click();
      }
      await page.locator(activation === 'track-code' ? '#tt-source' : '#tt-field').waitFor();
      if (pending) {
        // Changing workshops while the field waits must not restart the download.
        await pending;
        await page.evaluate(async () => {
          await window.asaGo('code');
          await window.asaGo('track');
        });
        hold.resolve();
      }
      if (overhead) {
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        assert.deepEqual(geometry(), []);
        assert.equal(await page.locator('#tt-fallback').getAttribute('visibility'), null);
      } else {
        await page.waitForFunction(() => window.asaTTParts()?.length > 0);
        assert.deepEqual(
          await page.evaluate(() => window.asaTTParts().map((m) => [m.name, m.cnt])),
          mesh,
        );
        assert.equal(await stage.isVisible(), false);
        assert.equal(await stage.getAttribute('aria-busy'), null);
        assert.equal(
          await page.evaluate(() => performance.getEntriesByName('tt-first-frame').length),
          0,
        );
        if (activation === 'track-code') await page.locator('#tt-codeBack').click();
        await page.locator('#tt-fallback[visibility="hidden"]').waitFor({ state: 'attached' });
        await page.evaluate(() => window.asaGo('robot'));
        await page.locator('#stage.has-model').waitFor();
        assert.deepEqual(geometry(), ['tt-data.gz']);
      }
      assert.deepEqual(errors, []);
      return;
    }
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
