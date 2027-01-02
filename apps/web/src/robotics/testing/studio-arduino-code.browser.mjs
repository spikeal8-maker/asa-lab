// Run directly with node. The production dev entry, web workers and Blockly media
// are delivered from memory. No service is started and no application data is saved.
import assert from 'node:assert/strict';
import console from 'node:console';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import process from 'node:process';
import { pathToFileURL, URL } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { build } from 'vite';

const origin = 'http://127.0.0.1:4612';
const web = resolve('apps/web');
async function loadEntry() {
  const bundle = await build({
    configFile: resolve(web, 'vite.config.ts'),
    logLevel: 'error',
    build: {
      write: false,
      minify: false,
      sourcemap: false,
      rollupOptions: { input: resolve(web, 'robotics-dev.html') },
    },
  });
  const assets = new Map(
    bundle.output.map((entry) => [
      '/' + entry.fileName,
      entry.type === 'asset' ? entry.source : entry.code,
    ]),
  );
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
  };
  const root = resolve(web, 'public', 'assets');
  return async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    let body = assets.get(url.pathname);
    if (body === undefined && url.pathname.startsWith('/assets/')) {
      const path = resolve(web, 'public', '.' + decodeURIComponent(url.pathname));
      if (path.startsWith(root + sep)) body = await readFile(path).catch(() => undefined);
    }
    if (body === undefined) return route.fulfill({ status: 404 });
    return route.fulfill({
      body,
      contentType: types[extname(url.pathname)] ?? 'application/octet-stream',
    });
  };
}

export async function checkArduinoCode(page) {
  const { width } = page.viewportSize();
  const phone = width < 900;
  const press = async (target) => (phone ? target.tap() : target.click());
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const tab = (name) => press(page.getByRole('tab', { name, exact: true }));
  const editor = page.locator('#robotics-panel-program .arduino-code-panel');
  const menu = editor.locator('.arduino-mode-menu');
  async function inside(target) {
    await expect(target).toBeVisible();
    const [bounds, control] = await Promise.all([editor.boundingBox(), target.boundingBox()]);
    assert(
      control.x >= bounds.x - 1 &&
        control.y >= bounds.y - 1 &&
        control.x + control.width <= bounds.x + bounds.width + 1 &&
        control.y + control.height <= bounds.y + bounds.height + 1,
      JSON.stringify({ target: String(target), bounds, control }),
    );
  }
  async function mode(label) {
    await press(menu.locator('summary'));
    await inside(menu.locator('.arduino-mode-popover'));
    await press(button(label, menu));
  }

  await tab('Код');
  const simple = button('Упрощённый');
  await expect(simple).toHaveAttribute('aria-pressed', 'true');
  const language = page.locator('.studio-language-select');
  const before = await language.inputValue();
  await press(button('Arduino'));
  await inside(editor.locator('.arduino-code-toolbar'));
  const blocks = editor.locator('.arduino-block-editor');
  await expect(blocks.locator('.blocklySvg')).toBeVisible();
  const entries = blocks.locator('.blocklySvg > .blocklyWorkspace > .blocklyBlockCanvas');
  await expect(entries.locator('.blocklyDraggable')).toHaveCount(2);
  for (const type of ['asa_setup', 'asa_loop']) {
    await expect(entries.locator('.' + type)).toBeVisible();
  }
  const palette = editor.locator('.arduino-palette-toggle');
  const sidebar = page.locator('.studio-context-toolbar .studio-inspector-toggle');
  await expect(sidebar).toBeInViewport({ ratio: 1 });
  const initialPalette = await palette.getAttribute('aria-expanded');
  await press(sidebar);
  await expect(palette).toHaveAttribute('aria-expanded', String(initialPalette !== 'true'));
  await press(sidebar);
  await expect(sidebar).toHaveAttribute('aria-expanded', initialPalette);
  await inside(palette);
  if ((await palette.getAttribute('aria-expanded')) === 'false') await press(palette);
  await press(editor.getByRole('tab', { name: 'Управление', exact: true }));
  await inside(editor.locator('.arduino-palette-scale'));
  await expect(editor.locator('.blocklyFlyout .asa_wait').first()).toBeVisible();
  await press(palette);
  await expect(blocks).toHaveAttribute('data-palette', 'closed');

  if (width <= 390) {
    await press(palette);
    await press(editor.getByRole('tab', { name: 'Выход', exact: true }));
    const pwm = blocks.locator('.blocklyFlyout .asa_analog_write').first();
    await expect(pwm).toBeVisible();
    const placed = blocks.locator(
      '.blocklySvg > .blocklyWorkspace > .blocklyBlockCanvas .asa_analog_write',
    );
    const before = await placed.count();
    const box = await pwm.boundingBox();
    const touch = await page.context().newCDPSession(page);
    for (let i = 0; i <= 10; i++)
      await touch.send('Input.dispatchTouchEvent', {
        type: i ? 'touchMove' : 'touchStart',
        touchPoints: [{ x: box.x + 19 + i * 16, y: box.y + 16 + i * 5 }],
      });
    // The drop is a placement, not a fling. Finish at rest before lifting.
    await page.waitForTimeout(125);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await touch.detach();
    await expect(blocks).toHaveAttribute('data-palette', 'closed');
    await expect(placed).toHaveCount(before + 1);
    await expect(blocks.locator('.blocklyDragging')).toHaveCount(0);
  }
  await mode('Настройки блоков');
  const pinPanel = editor.getByRole('dialog', { name: 'Настройки блоков — входные порты' });
  await expect(pinPanel).toBeVisible();
  await press(button('Закрыть настройки блоков', pinPanel));
  if (await menu.evaluate((e) => e.open)) await press(menu.locator('summary'));

  const extra = editor.locator('.robotics-code-extras');
  await press(extra.locator('summary'));
  const popover = extra.locator('.robotics-code-extras-menu');
  await inside(popover);
  const trigger = await extra.locator('summary').boundingBox();
  const layer = await popover.boundingBox();
  assert(
    Math.abs(trigger.y + trigger.height - layer.y) < 6 &&
      Math.abs(trigger.x + trigger.width - layer.x - layer.width) < 6,
  );
  page.once('dialog', (dialog) => dialog.accept());
  await extra.locator('select').selectOption('turn-left');
  await expect(blocks.locator('.blocklySvg')).toBeVisible();
  await mode('Блоки с текстом');
  const generated = editor.getByRole('textbox', { name: 'Сгенерированный код Arduino' });
  await inside(generated);
  await expect(generated).toHaveValue(/delay\(500\)/);
  await expect(generated).not.toHaveValue(/delay\(20\)/);
  await inside(blocks);
  const generatedCode = await generated.inputValue();
  await mode('Текст');
  await press(button('Продолжить', editor));
  const source = editor.getByRole('textbox', { name: 'Код Arduino C++' });
  await inside(source);
  await expect(source).toHaveValue(generatedCode);
  await press(sidebar);
  await expect(editor.locator('.arduino-commands-button')).toHaveAttribute('aria-expanded', 'true');
  const search = editor.getByRole('searchbox', { name: 'Поиск команды Arduino' });
  await editor.locator('.arduino-command-reference').evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((animation) => animation.finished));
  });
  await inside(search);
  await search.fill('analogWrite');
  await press(editor.locator('.arduino-command-drag').first());
  await expect(source).toHaveValue(/analogWrite/);
  if (await search.isVisible()) await press(button('Закрыть справочник команд', editor));
  await press(source);
  const sketch = [
    'void setup() {',
    '  pinMode(5, OUTPUT); pinMode(6, OUTPUT);',
    '  digitalWrite(5, LOW); digitalWrite(6, LOW);',
    '  Serial.begin(9600); Serial.println(1234);',
    '}',
    'void loop() {',
    '  if (Serial.available()) Serial.println(Serial.read());',
    // On desktop, continuously poll Serial without sleeping. A long drive
    // calculation must not lock incoming controls behind a 25 ms model step.
    ...(width === 1440 ? [] : ['  delay(1);']),
    '}',
  ].join('\n');
  await source.fill(sketch);
  const serial = editor.locator('.arduino-serial-title');
  await inside(serial);
  if ((await serial.getAttribute('aria-expanded')) !== 'true') await press(serial);
  const input = editor.getByRole('textbox', { name: 'Сообщение в последовательный порт' });
  await inside(input);
  await press(button('Запустить'));
  const output = editor.locator('.arduino-serial-output');
  await expect(output).toContainText('1234');
  await press(input);
  await input.fill('A');
  await press(button('Отпр.', editor));
  await expect(output).toContainText('65', { timeout: 12000 });
  await press(button('Остановить'));
  await tab('Поле');
  await tab('Код');
  await expect(source).toHaveValue(sketch);
  await tab('Электроника');
  await press(button('Открыть код'));
  await expect(source).toHaveValue(sketch);
  await tab('Код');
  await expect(source).toHaveValue(sketch);
  await press(simple);
  await expect(simple).toHaveAttribute('aria-pressed', 'true');
  await expect(language).toHaveValue(before);
  await press(button('Arduino'));
  await expect(source).toHaveValue(sketch);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const respond = await loadEntry();
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [
      [390, 844],
      [1440, 900],
      [320, 720],
      [844, 390],
    ]) {
      const phone = width < 900;
      const page = await browser.newPage({
        viewport: { width, height },
        hasTouch: phone,
        isMobile: phone,
        serviceWorkers: 'block',
      });
      page.setDefaultTimeout(9000);
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('**/*', respond);
      await page.goto(origin + '/robotics-dev.html');
      await page.getByTestId('robotics-lab').waitFor();
      await checkArduinoCode(page);
      assert.deepEqual(errors, []);
      console.log('PASS Arduino editor', width, height);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
