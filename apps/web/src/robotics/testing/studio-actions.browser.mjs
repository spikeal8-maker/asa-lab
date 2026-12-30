/* global document,console,process,window */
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
  for (const width of [1440, 1024, 390, 320]) {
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
    const press = async (locator) => (phone ? locator.tap() : locator.click());
    const click = async (name) => press(button(name));
    const workspace = page.getByRole('region', { name: 'Блоки робота' });
    const palette = (type) => workspace.locator('[data-studio-command="' + type + '"]');
    const category = async (name) => {
      if ((await button(name).getAttribute('aria-expanded')) !== 'true') await click(name);
    };
    async function add(name, type) {
      await category(name);
      await press(palette(type));
    }
    const tool = async (name) => {
      if (phone) await click('Ещё инструменты кода');
      await click(name);
    };
    async function anchored(trigger, layer) {
      const t = await button(trigger).boundingBox(),
        l = await layer.boundingBox();
      assert(
        t &&
          l &&
          Math.abs(l.y - t.y - t.height) <= 8 &&
          l.x <= t.x + t.width &&
          l.x + l.width >= t.x &&
          l.x >= 0 &&
          l.x + l.width <= width + 1,
        JSON.stringify({ t, l }),
      );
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
    assert.equal(await button('Собрать программу').count(), 0);
    await click('Только блоки');
    await click('Окна');
    await anchored('Окна', page.getByRole('group', { name: 'Дополнительные окна' }));
    await page.keyboard.press('Escape');
    await category('Движение');
    const ids = await workspace
      .locator('[data-studio-command]')
      .evaluateAll((nodes) => nodes.map((el) => el.dataset.studioCommand));
    assert.deepEqual(
      ids.filter((id) => /lesson_(go|back|left|right|pin)/.test(id)),
      [],
    );
    assert(ids.includes('lesson_wheel'));
    assert.match(await palette('robot_motor').getAttribute('aria-description'), /Другой/);
    if (!phone) {
      await palette('robot_motor').hover();
      await page
        .locator('.blocklyTooltipDiv')
        .filter({ hasText: 'Другой' })
        .waitFor({ timeout: 3000 });
    }
    await press(palette('robot_motors'));
    await press(workspace.locator('.studio-place button[title^="Изменить"]').first());
    const pad = page.getByRole('dialog', { name: 'Значение блока' });
    await expect(pad.getByRole('button', { name: 'Значение 180', exact: true })).toHaveCount(0);
    await expect(pad.locator('.sa-limits')).toContainText('от 0 до 100');
    await press(pad.getByRole('button', { name: 'Значение 50', exact: true }));
    await press(pad.getByRole('button', { name: 'Готово', exact: true }));
    await add('Управление', 'asa_wait');
    await add('Движение', 'robot_motor_stop');
    await category('Датчики');
    assert.equal(await palette('studio_if_distance').count(), 0);
    assert.equal(await palette('lesson_read').count(), 0);
    await press(palette('lesson_range'));
    const reading = workspace.locator('.studio-value-tip');
    await reading.waitFor();
    assert.match(await reading.innerText(), /Д1 · (\d|Нет эха)/);
    assert.equal(await button('Датчики').getAttribute('aria-expanded'), 'true');
    assert(await palette('lesson_range').isVisible());
    await click('На монитор');
    await expect(workspace.locator('svg.blocklySvg [data-studio-type="lesson_range"]')).toHaveCount(
      1,
    );
    await category('Переменные');
    assert.equal(await palette('lesson_var_get').count(), 0);
    await click('Создать переменную');
    await click('Создать');
    await category('Переменные');
    await palette('lesson_var_set').waitFor();
    await press(palette('lesson_var_change'));
    if (!phone) {
      await click('Отменить последнее изменение');
      await workspace.locator('svg.blocklySvg .lesson_var_change').waitFor({ state: 'hidden' });
      await click('Повторить последнее изменение');
      await workspace.locator('svg.blocklySvg .lesson_var_change').first().waitFor();
    }
    await add('Управление', 'lesson_if_else');
    await category('Операторы');
    await press(palette('lesson_compare_lt'));
    await press(workspace.locator('.studio-place button').filter({ hasText: 'условие' }).first());
    await category('Датчики');
    await press(palette('lesson_range'));
    await press(workspace.locator('.studio-place button').filter({ hasText: 'слева' }).last());
    if (!phone) {
      await click('Показать или скрыть компоненты');
      await reading.waitFor({ state: 'hidden' });
      const sensor = workspace.locator('svg.blocklySvg [data-studio-type="lesson_range"]').first();
      await sensor.dblclick({ position: { x: 12, y: 12 } });
      await reading.waitFor();
      assert.match(await reading.innerText(), /Д1 · (\d|Нет эха)/);
      await click('Показать или скрыть компоненты');
    }
    await click('Блоки + код');
    const text = await preview.inputValue();
    console.log(width, 'blocks', text.trim());
    assert.match(text, /drive\(50\);\s*wait\(1\);\s*stop\(\);/);
    assert.match(text, /v1 = 1;/);
    assert.match(text, /dist\(1\) < 1/);
    await tool('Настройки шрифта кода');
    const font = page.getByRole('group', { name: 'Настройки шрифта' });
    await anchored(phone ? 'Ещё инструменты кода' : 'Настройки шрифта кода', font);
    await page.getByLabel('Размер шрифта кода').selectOption('18');
    await click('Закрыть настройки шрифта');
    assert.equal(await preview.evaluate((el) => window.getComputedStyle(el).fontSize), '18px');
    await page.getByRole('combobox', { name: 'Язык кода рядом с блоками' }).selectOption('python');
    const py = page.getByRole('textbox', { name: 'Python из блоков', exact: true });
    assert.match(await py.inputValue(), /drive\(50\)\nwait\(1\)\nstop\(\)/);
    await tool('Монитор программы');
    const terminal = page.locator('.studio-example-serial');
    const wr = await workspace.boundingBox(),
      tr = await terminal.boundingBox();
    assert(wr.y + wr.height <= tr.y + 1 && wr.height > 120, JSON.stringify({ wr, tr }));
    assert(await py.isVisible());
    await press(terminal.locator('header button'));
    await click('Запустить');
    await page.locator('.studio-active-step').first().waitFor();
    await expect(terminal).toBeVisible();
    await expect(terminal.getByRole('log')).toHaveText(/^\d/, { timeout: 10000 });
    // This finite program stops after printing. Braking may finish between
    // locating Stop and clicking it. Verify natural completion in every layout.
    await expect(button('Запустить')).toBeEnabled({ timeout: 10000 });
    await press(terminal.locator('header button'));
    await click('Только блоки');
    assert(await py.isHidden());
    for (const mode of ['cpp', 'python']) {
      await lang.selectOption(mode);
      const editor = page.getByRole('textbox', {
        name: mode === 'cpp' ? 'Простой код робота C++' : 'Простой код робота',
        exact: true,
      });
      await editor.waitFor();
      await tool('Справочник команд');
      const list = page.locator('.robotics-studio-commands button code');
      assert.equal(await list.filter({ hasText: /^(go|left|back|right|pin|pwm)\(/ }).count(), 0);
      await press(page.getByRole('button', { name: /Изменить 40 в drive\(40\)/ }).first());
      const edit = page.getByRole('dialog', { name: 'Значение команды' });
      await press(edit.getByRole('button', { name: 'Значение 50', exact: true }));
      await press(edit.getByRole('button', { name: 'Готово', exact: true }));
      await press(list.filter({ hasText: 'drive(50)' }).first());
      assert.match(await editor.inputValue(), /drive\(50\)/);
      const motor = page.getByRole('combobox', { name: /Мотор в wheel\(1, 360\)/ });
      await motor.selectOption('2');
      await press(list.filter({ hasText: 'wheel(2, 360)' }).first());
      assert.match(await editor.inputValue(), /wheel\(2, 360\)/);
      const sections = page.locator('.studio-command-group');
      const opened = await sections.evaluateAll((nodes) =>
        nodes.filter((el) => el.open).map((el) => el.querySelector('summary').innerText),
      );
      assert.deepEqual(opened, ['Движение'], mode + ' ' + width + ' ' + opened.join());
      await press(page.locator('.studio-command-group summary').filter({ hasText: 'Датчики' }));
      await press(list.filter({ hasText: 'show(dist(1))' }).first());
      assert.match(await editor.inputValue(), /show\(dist\(1\)\)/);
      await press(page.getByRole('button', { name: /Изменить Старт в show/ }));
      await press(edit.getByRole('button', { name: 'Вставить «Привет!»' }));
      await press(edit.getByRole('button', { name: 'Готово', exact: true }));
      await press(list.filter({ hasText: 'show("Привет!")' }).first());
      await press(page.locator('.studio-command-group summary').filter({ hasText: 'Управление' }));
      await page
        .getByRole('combobox', { name: /Условие в if/ })
        .selectOption({ label: 'Расстояние меньше, см' });
      await press(list.filter({ hasText: 'dist(1) < 20' }).first());
      assert.match(await editor.inputValue(), /dist\(1\) < 20/);
      await press(page.locator('.studio-command-group summary').filter({ hasText: 'Операторы' }));
      await page.getByRole('combobox', { name: /Оператор в show/ }).selectOption('*');
      await press(list.filter({ hasText: 'show(2 * 3)' }).first());
      assert.match(await editor.inputValue(), /show\(2 \* 3\)/);
      await click('Закрыть панель кода');
      await tool('Монитор программы');
      const er = await editor.boundingBox(),
        mr = await terminal.boundingBox();
      assert(er.y + er.height <= mr.y + 1 && er.height > 60, JSON.stringify({ er, mr }));
      await press(terminal.locator('header button'));
      await editor.fill(mode === 'cpp' ? 'show(123);' : 'show(123)');
      await click('Запустить');
      await expect(terminal.getByRole('log')).toHaveText('123');
      await press(terminal.locator('header button'));
    }
    await editorKeys();
    async function editorKeys() {
      const editor = page.locator('.robotics-studio-source textarea');
      await editor.fill('while True:\n    if key("a"):\n        show(7)\n    wait(0.1)');
      await click('Запустить');
      const key = page
        .getByRole('group', { name: 'Клавиши программы' })
        .getByRole('button', { name: 'A', exact: true });
      await key.waitFor();
      const bounds = await key.boundingBox();
      const point = {
        x: Math.floor(bounds.x + bounds.width / 2),
        y: Math.floor(bounds.y + bounds.height / 2),
      };
      const touch = phone ? await page.context().newCDPSession(page) : null;
      if (touch)
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      else {
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
      }
      await expect(terminal.getByRole('log')).toContainText('7');
      if (touch) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await touch.detach();
      } else await page.mouse.up();
      await expect(key).toHaveAttribute('aria-pressed', 'false');
      await click('Остановить');
      await expect(key).toHaveCount(0);
      await press(terminal.locator('header button'));
    }
    if (!phone) {
      // ScratchFieldDropdown accepts names that are not in its initial menu.
      // Check the real saved fields and generated code on a fresh page.
      await lang.selectOption('blocks');
      await category('Переменные');
      await click('Создать переменную');
      await workspace.getByRole('textbox', { name: 'Имя переменной' }).fill('SPEED');
      await click('Создать');
      await click('Сохранить');
      await page.reload({ timeout: 90000 });
      await press(page.getByRole('tab', { name: 'Код', exact: true }));
      await palette('robot_motors').waitFor();
      await click('Блоки + код');
      await page
        .getByRole('combobox', { name: 'Язык кода рядом с блоками' })
        .selectOption('python');
      const restored = await py.inputValue();
      assert.match(restored, /v1 = 1/);
      assert.match(restored, /v1 \+= 1/);
      assert.match(restored, /SPEED = 1/);
      assert.doesNotMatch(restored, /\ba = 1/);
    }
    assert.deepEqual(errors, []);
    console.log('PASS', width, 'touch', phone);
    await page.close();
  }
} finally {
  await browser?.close();
  await server?.close();
}
