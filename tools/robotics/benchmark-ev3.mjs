// Run from the repository root with Chromium installed. Nothing here is loaded by the application.
/* global performance, fetch, requestAnimationFrame */
import assert from 'node:assert/strict';
import console from 'node:console';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const server = await createServer({
  configFile: resolve('apps/web/vite.config.ts'),
  cacheDir: resolve('node_modules/.vite/benchmark-ev3'),
  logLevel: 'error',
  plugins: [
    {
      name: 'ev3-benchmark',
      enforce: 'pre',
      transform(code, id) {
        // Expose this module's own loader only on the local benchmark server so
        // both the GLB and the styling code use the same Three.js constructors.
        if (id.endsWith('/studio-ev3-model.ts')) return code + '\nexport { GLTFLoader };';
      },
    },
  ],
  server: { host: '127.0.0.1', open: false, port: 0, strictPort: true, watch: null, hmr: false },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const url = server.resolvedUrls.local[0] + 'ev3-benchmark';
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>EV3</title>' }),
  );
  await page.goto(url);
  const samples = await page.evaluate(async () => {
    const { styleStudioEv3, ev3Url, GLTFLoader } =
      await import('/src/robotics/studio-ev3-model.ts');
    const raw = await fetch(ev3Url).then((r) => r.arrayBuffer());
    const loader = new GLTFLoader();
    const results = [];
    for (let i = 0; i < 5; i++) {
      const { scene } = await loader.parseAsync(raw, '');
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const t = performance.now();
      await styleStudioEv3(scene);
      const ms = Math.round(10 * (performance.now() - t)) / 10;
      let segments = 0,
        bytes = 0;
      const seen = new Set();
      scene.traverse((node) => {
        if (!node.isLineSegments) return;
        const buffer = node.geometry.index ?? node.geometry.getAttribute('position');
        segments += buffer.count / 2;
        if (!seen.has(buffer)) bytes += buffer.array.byteLength;
        seen.add(buffer);
      });
      results.push({ ms, segments, bytes });
    }
    return results;
  });
  for (const sample of samples) assert.equal(sample.segments, 137469);
  const times = samples.map((v) => v.ms);
  console.log(
    JSON.stringify({
      chromium: browser.version(),
      outlineMs: times,
      medianMs: [...times].sort((a, b) => a - b)[2],
      segments: samples[0].segments,
      uniqueLineBufferBytes: samples[0].bytes,
    }),
  );
} finally {
  await browser?.close();
  await server.close();
}
