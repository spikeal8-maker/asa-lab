// Run from the repository root with Playwright Chromium installed:
// node tools/robotics/export-field-catalog.mjs /path/to/asa-robotics-studio/main.html
// Source: spikeal8-maker/asa-robotics-studio @ 9d5fdcbb93c1c218506fce6fa7d40175994a6fd5.
// Only the model canvases are read. Labels, dimensions and controls stay native to Lab.
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const reference = process.argv[2];
if (!reference) throw new Error('Expected the published Studio HTML path');
const source = await readFile(reference);
const sha256 = 'c4c308fa21e1b40e486e52a34b5e011f8d0d228a03564c6dd617cb277f70beba';
if (createHash('sha256').update(source).digest('hex') !== sha256) {
  throw new Error('Studio HTML does not match the published reference SHA-256 ' + sha256);
}

const stamps = {
  'stamp-straight': 'tile-straight',
  'stamp-straight-inverse': 'tile-straight-inverse',
  'stamp-turn': 'tile-curve',
  'stamp-turn-inverse': 'tile-curve-inverse',
  'stamp-cross': 'tile-cross',
  'stamp-cross-inverse': 'tile-cross-inverse',
  'stamp-t-junction': 'tile-tjunction',
  'stamp-t-junction-inverse': 'tile-tjunction-inverse',
  'stamp-diagonal': 'tile-diagonal',
  'stamp-diagonal-inverse': 'tile-diagonal-inverse',
  'stamp-edge-corner': 'tile-edge-corner',
  'stamp-edge-corner-inverse': 'tile-edge-corner-inverse',
  'stamp-zone-start': 'zone-start',
  'stamp-zone-checkpoint': 'zone-checkpoint',
  'stamp-zone-finish': 'zone-finish',
};
const width = 180,
  height = 192,
  columns = 6;
const vite = await createServer({
  configFile: 'apps/web/vite.config.ts',
  server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false },
  logLevel: 'error',
});
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({
    executablePath: process.env.ASA_CHROMIUM_PATH,
    args: ['--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const url = vite.resolvedUrls.local[0] + 'catalog-export.html';
  await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body: source }));
  await page.goto(url);
  await page.getByText('Поле', { exact: true }).first().click();
  await page.addStyleTag({
    content: '.fu-card-preview{width:90px!important;height:96px!important}',
  });
  const objects = await page.evaluate(async () => {
    const { fieldCatalogCards } = await import('/src/robotics/field-catalog-view.ts');
    return fieldCatalogCards('', '').map(({ id, kind, studio }) => ({
      id,
      kind,
      studio: !!studio,
    }));
  });
  const frames = {};
  async function capture(id, variant = id) {
    await page.locator(`[data-fu-preview="${variant}"]`).scrollIntoViewIfNeeded();
    const frame = await page.waitForFunction(
      ({ variant, width, height }) => {
        const canvas = globalThis.document.querySelector(
          `[data-fu-preview="${variant}"] canvas.component-preview-canvas`,
        );
        if (canvas?.width !== width || canvas.height !== height) return false;
        const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
        // Do not export the blank canvas between IntersectionObserver and first paint.
        if (!pixels.some((value, i) => i % 4 === 0 && value < 225 && pixels[i + 3] === 255))
          return false;
        return canvas.toDataURL();
      },
      { variant, width, height },
    );
    frames[id] = await frame.jsonValue();
    await frame.dispose();
  }
  for (const { id, studio } of objects) if (studio) await capture(id);
  await page.locator('.fu-tabs [data-fu-mode="tracks"]').click();
  for (const [id, variant] of Object.entries(stamps)) await capture(id, variant);

  // The remaining Lab samples have their own calibrated dimensions and finishes.
  // Run the previous PNG renderer just once here, outside the served application.
  const ids = [...objects.map(({ id }) => id), ...Object.keys(stamps)];
  const rows = Math.ceil(ids.length / columns);
  const encoded = await page.evaluate(
    async ({ objects, frames, ids, width, height, columns, rows }) => {
      const { renderCatalogPreviews } = await import('/src/robotics/field-spatial-scene.ts');
      const lab = renderCatalogPreviews();
      const canvas = globalThis.document.createElement('canvas');
      canvas.width = width * columns;
      canvas.height = height * rows;
      const context = canvas.getContext('2d');
      context.fillStyle = '#f6f8fc';
      context.fillRect(0, 0, canvas.width, canvas.height);
      for (const [index, id] of ids.entries()) {
        const image = new globalThis.Image();
        image.src = frames[id] ?? lab[id];
        await image.decode();
        const x = (index % columns) * width,
          y = Math.floor(index / columns) * height;
        if (frames[id]) {
          context.drawImage(image, x, y);
          continue;
        }
        const kind = objects[index].kind;
        const scale = kind === 'ball' ? 1.65 : kind === 'can' ? 1.66 : 1.17;
        const w = width * scale,
          h = (w * image.height) / image.width;
        context.save();
        context.beginPath();
        context.rect(x, y, width, height);
        context.clip();
        context.shadowColor = '#202d4621';
        context.shadowBlur = 4;
        context.shadowOffsetY = 6;
        context.drawImage(image, x + (width - w) / 2, y + (height - h) / 2, w, h);
        context.restore();
      }
      for (const quality of [0.94, 0.92, 0.9, 0.88, 0.86]) {
        const image = canvas.toDataURL('image/webp', quality);
        if (image.length < 160 * 1024) return image;
      }
      throw new Error('Field atlas exceeds 120 KiB');
    },
    { objects, frames, ids, width, height, columns, rows },
  );
  if (!encoded.startsWith('data:image/webp;base64,')) throw new Error('Missing WebP encoder');
  const bytes = Buffer.from(encoded.split(',')[1], 'base64');
  if (bytes.length > 120 * 1024) throw new Error('Field atlas exceeds 120 KiB');
  const path = 'apps/web/src/robotics/assets/studio-field-catalog';
  await writeFile(path + '.webp', bytes);
  await writeFile(path + '.json', JSON.stringify({ columns, rows, ids }, null, 2) + '\n');
  console.log(`${ids.length} cards, ${width * columns} x ${height * rows}, ${bytes.length} bytes`);
} finally {
  await browser?.close();
  await vite.close();
}
