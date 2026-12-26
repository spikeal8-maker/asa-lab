/* global document,console,process,window */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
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
  for (const width of [1440, 390, 320]) {
    const phone = width < 900;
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
    const lang = page.getByRole('combobox', { name: 'Режим программирования', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Сборка программы' });
    const press = async (locator) => (phone ? locator.tap() : locator.click());
    const click = async (name) => press(button(name));
    const command = async (type) => press(dialog.locator('[data-command="' + type + '"]'));
    const select = async (name) => press(dialog.getByRole('button', { name, exact: true }));
    async function add(type, group, into = 'При запуске') {
      await select('Добавить · ' + into);
      if (group) await select(group);
      await command(type);
    }
    await page.goto(url, { timeout: 90000 });
    await press(page.getByRole('tab', { name: 'Код', exact: true }));
    await lang.selectOption('blocks');
    const toolbar = page.locator('.studio-context-toolbar');
    const measure = () =>
      toolbar.evaluate((el) => ({
        overflow: el.scrollWidth - el.clientWidth,
        page: document.documentElement.scrollWidth - window.innerWidth,
        end: el.querySelector('.studio-language-select').getBoundingClientRect().right,
      }));
    const bounds = await measure();
    assert(
      bounds.overflow === 0 && bounds.page <= 1 && bounds.end <= width,
      JSON.stringify(bounds),
    );
    if (width === 320) {
      // Model wider fallback fonts used by the Linux portal worker.
      const font = await page.addStyleTag({
        content: '.studio-code-tools button { letter-spacing: 1px }',
      });
      const visible = await lang.evaluate(
        (element) =>
          new Promise((resolve) => {
            const observer = new window.IntersectionObserver(([entry]) => {
              observer.disconnect();
              resolve(entry.intersectionRatio);
            });
            observer.observe(element);
          }),
      );
      assert.equal(visible, 1);
      assert.equal((await measure()).overflow, 0);
      await font.evaluate((el) => el.remove());
    }
    if (phone) await click('Ещё инструменты кода');
    await click('Примеры программ');
    const examples = page.locator('dialog.studio-example-dialog[open]');
    await press(examples.getByRole('button', { name: /Плавный разгон и остановка/ }));
    await press(examples.getByRole('button', { name: 'C++', exact: true }));
    assert.match(await examples.locator('.studio-example-source').innerText(), /drive\(15\);/);
    await press(examples.getByRole('button', { name: 'Закрыть', exact: true }));
    await click('Блоки + код');
    const preview = page.getByRole('textbox', { name: 'C++ из блоков', exact: true });
    await preview.waitFor();
    if (!phone) await click('Блоки + код');
    assert(await preview.isVisible());
    await click('Собрать программу');
    await add('lesson_go');
    await select('Вперёд · см · значение');
    await select('1');
    await select('2');
    await select('Готово');
    await add('lesson_if_else', 'Управление');
    await select('Выбрать выражение · условие');
    await command('lesson_compare_lt');
    await select('Выбрать выражение · слева');
    await command('lesson_distance');
    await add('lesson_right', null, 'Тогда');
    await add('lesson_back', null, 'Иначе');
    if (!phone) {
      // Both parameters are VALUE fields and can be anonymous shadows.
      const param = (type) => dialog.locator('[data-action="' + type + '"] .sa-value').first();
      await press(param('lesson_go'));
      await select('7');
      const value = dialog.locator('output[aria-label="Новое значение"]');
      assert.equal(await value.innerText(), '7');
      await press(param('lesson_right'));
      assert.equal(await value.innerText(), '90');
      assert.equal(await value.getAttribute('data-fresh'), 'true');
      await select('Готово');
    }
    assert(
      await dialog.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth + 1 &&
          el.querySelector('main').scrollWidth <= el.querySelector('main').clientWidth + 1,
      ),
    );
    await select('Применить');
    await dialog.waitFor({ state: 'hidden' });
    const text = await preview.inputValue();
    console.log(width, 'blocks', text.trim());
    assert.match(
      text,
      /go\(12\);[\s\S]+dist\(\) < 1[\s\S]+right\(90\);[\s\S]+else[\s\S]+back\(10\);/,
    );
    await page.getByRole('combobox', { name: 'Язык кода рядом с блоками' }).selectOption('python');
    const py = page.getByRole('textbox', { name: 'Python из блоков', exact: true });
    assert.match(await py.inputValue(), /go\(12\)\nif \(dist\(\) < 1\):/);
    await click('Запустить');
    await page.locator('.studio-active-step').first().waitFor();
    await click('Остановить');
    await click('Только блоки');
    assert(await py.isHidden());
    for (const mode of ['cpp', 'python']) {
      await lang.selectOption(mode);
      await click('Собрать программу');
      if (mode === 'python') await select('Взять блоки');
      await add('asa_repeat', 'Управление');
      await add('lesson_go_s', null, 'В цикл');
      await select('Применить');
      await dialog.waitFor({ state: 'hidden' });
      const editor = page.getByRole('textbox', {
        name: mode === 'cpp' ? 'Простой код робота C++' : 'Простой код робота',
        exact: true,
      });
      const value = await editor.inputValue();
      assert.match(value, mode === 'cpp' ? /go_s\(1\);/ : /go_s\(1\)\n/);
      assert.match(value, /go\(12\)/);
      await click('Запустить');
      await page.locator('.robotics-studio-source pre mark').waitFor();
      await click('Остановить');
      await click('Собрать программу');
      assert.equal(await dialog.locator('[data-action=lesson_go_s]').count(), 1);
      await select('Удалить · Вперёд · с');
      await select('Отменить действие');
      await select('Закрыть без применения');
      assert.equal(await editor.inputValue(), value);
      if (phone) await click('Ещё инструменты кода');
      await click('Справочник команд');
      const quick = page
        .locator('.robotics-studio-commands button code')
        .filter({ hasText: 'show(dist())' })
        .first();
      await press(quick);
      assert.match(await editor.inputValue(), /show\(dist\(\)\)/);
      await click('Закрыть панель кода');
    }
    assert.deepEqual(errors, []);
    console.log('PASS', width, 'touch', phone);
    await page.close();
  }
} finally {
  await browser?.close();
  await server?.close();
}
