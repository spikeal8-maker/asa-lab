/* global console,process */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { createServer } from 'vite';
let server, browser;
try {
  let url = process.argv[2];
  if (!url) {
    server = await createServer({
      configFile: resolve('apps/web/vite.config.ts'),
      cacheDir: resolve('node_modules/.vite/robot-actions'),
      logLevel: 'error',
      server: {
        host: '127.0.0.1',
        port: 4612,
        strictPort: true,
        open: false,
        hmr: false,
        watch: null,
      },
    });
    await server.listen();
    url = server.resolvedUrls.local[0] + 'robotics-dev.html';
  }
  browser = await chromium.launch();
  for (const width of [390, 1440]) {
    const phone = width < 900;
    const types = new Set(),
      cards = { cpp: new Set(), python: new Set() };
    for (const id of ['user', 'ev3', 'arm-articulated', 'arm-parallel', 'round']) {
      const page = await browser.newPage({
        viewport: { width, height: width === 320 ? 568 : phone ? 844 : 900 },
        hasTouch: phone,
        isMobile: phone,
      });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('dialog', (d) => d.accept());
      page.setDefaultTimeout(11000);
      const button = (name) => page.getByRole('button', { name, exact: true });
      const lang = page.locator('.studio-language-select');
      const press = async (locator) => (phone ? locator.tap() : locator.click());
      const click = async (name) => press(button(name));
      const workspace = page.getByRole('region', { name: 'Блоки робота' });
      const palette = (type) => workspace.locator('[data-studio-command="' + type + '"]');
      const category = async (name) => {
        if ((await button(name).getAttribute('aria-expanded')) !== 'true') await click(name);
      };

      const nav = async (name) => press(page.getByRole('tab', { name, exact: true }));
      const tool = async (name) => {
        if (!(await button(name).isVisible())) await click('Ещё инструменты кода');
        await click(name);
      };
      const placed = (type) =>
        workspace.locator('svg.blocklySvg [data-studio-type="' + type + '"]');
      const onField = workspace.locator('.studio-place');
      const flyout = workspace.locator('.blocklyFlyout:visible').first();
      const tapBlock = async (type) => {
        const item = palette(type);
        await item.waitFor();
        const f = await flyout.boundingBox();
        for (let i = 0; i < 6; i++) {
          const bounds = await item.boundingBox();
          const y = bounds.y + 10;
          if (y > f.y && y < f.y + f.height - 3) {
            const options = { position: { x: 12, y: 10 } };
            if (phone) await item.tap(options);
            else await item.click(options);
            return;
          }
          const step = (y > f.y ? 1 : -1) * Math.floor(f.height / 3);
          const x = Math.floor(f.x + f.width - 22),
            top = Math.floor(f.y + f.height / 2);
          if (phone) {
            const touch = await page.context().newCDPSession(page);
            for (let j = 0; j <= 8; j++)
              await touch.send('Input.dispatchTouchEvent', {
                type: j === 0 ? 'touchStart' : 'touchMove',
                touchPoints: [{ x, y: top - (step * j) / 8 }],
              });
            await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await touch.detach();
          } else {
            await page.mouse.move(x, top);
            await page.mouse.wheel(0, step);
          }
          await expect.poll(async () => (await item.boundingBox()).y).not.toBe(bounds.y);
        }
        throw Error('Cannot reach ' + type);
      };
      let current = id;
      try {
        await page.goto(url, { timeout: 90000 });
        if (id !== 'user') {
          await nav('Робот');
          await page.getByRole('combobox', { name: 'Модель робота', exact: true }).selectOption(id);
          if (id.startsWith('arm')) {
            await click('Сборка');
            for (const name of ['Датчик расстояния', 'Датчик цвета']) {
              const box = page.getByRole('checkbox', { name, exact: true });
              if (!(await box.isChecked())) await press(box);
            }
          }
        }
        await nav('Код');
        await lang.selectOption('blocks');
        const categories = [
          'Движение',
          'Датчики',
          'Управление',
          'Операторы',
          'Переменные',
          'Комментарии',
        ];
        if (id === 'user') {
          await category('Управление');
          await tapBlock('lesson_break');
          await expect(workspace.locator('.studio-value-tip')).toContainText('Сначала');
          assert.equal(await placed('lesson_break').count(), 0);
        }
        for (const name of categories) {
          current = name;
          await category(name);
          if (name === 'Переменные') {
            await click('Создать переменную');
            await click('Создать');
            await category(name);
            await palette('lesson_var_get').waitFor();
          }
          await workspace.locator('[data-studio-command]').first().waitFor();
          const available = await workspace
            .locator('[data-studio-command]')
            .evaluateAll((nodes) => nodes.map((n) => n.dataset.studioCommand));
          assert(available.length > 0);
          for (const command of available) {
            if (types.has(command) && command !== available[0]) continue;
            current = command;
            const before = await placed(command).count();
            if (command === 'lesson_break') {
              await press(onField.locator('button[title^="Выберите"]'));
              await press(onField.locator('button').filter({ hasText: 'Повторить · внутри' }));
            }
            await category(name);
            await tapBlock(command);
            await expect
              .poll(
                async () =>
                  (await placed(command).count()) > before ||
                  (await button('На монитор').isVisible()),
              )
              .toBe(true);
            if (await button('На монитор').isVisible()) await click('На монитор');
            await expect(placed(command)).toHaveCount(before + 1);
            if (command === 'lesson_continue') {
              await press(onField.locator('button[title^="Выберите"]'));
              await click('При запуске');
            }
            types.add(command);
          }
        }
        console.log(width, id, 'blocks', types.size);
        const output = page.locator('.robotics-studio-source textarea');
        for (const mode of ['cpp', 'python']) {
          current = mode;
          await lang.selectOption(mode);
          await output.fill('');
          await tool('Справочник команд');
          const groups = page.locator('.studio-command-group');
          await groups.first().waitFor();
          for (const group of await groups.all()) {
            if (!(await group.evaluate((el) => el.open))) await press(group.locator('summary'));
            for (const item of await group.locator('dt button[draggable=true]').all()) {
              const code = await item.locator('code').textContent();
              if (cards[mode].has(code) && (await output.inputValue())) continue;
              current = mode + ' ' + code;
              const prev = await output.inputValue();
              await press(item);
              const next = await output.inputValue();
              assert.equal(next.trimEnd(), (prev + code).trimEnd(), current);
              cards[mode].add(code);
            }
          }
          await click('Закрыть панель кода');
          assert.deepEqual(await page.getByRole('alert').allTextContents(), []);
          console.log(width, id, mode, cards[mode].size);
        }
        assert.deepEqual(errors, []);
      } catch (error) {
        console.error(
          width,
          id,
          current,
          errors,
          await page.getByRole('alert').allTextContents(),
          await onField.innerText({ timeout: 300 }).catch(() => ''),
        );
        throw error;
      } finally {
        await page.close();
      }
    }
    assert.deepEqual([types.size, cards.cpp.size, cards.python.size], [62, 54, 54]);
  }
} finally {
  await browser?.close();
  await server?.close();
}
