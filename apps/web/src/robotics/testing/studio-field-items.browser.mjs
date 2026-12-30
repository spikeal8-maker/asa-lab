/* global console, requestAnimationFrame, document */
import assert from 'node:assert/strict';

// IDs use Lab's document keys. Captions, order and units are Studio v29's.
const objects = [
  ['ball-pool-50', 'Мяч для бассейна · 50 мм', 'Ø 50 мм'],
  ['ball-pool-70', 'Мяч для бассейна · 70 мм', 'Ø 70 мм'],
  ['ball-table-tennis', 'Настольный теннис · 40 мм', 'Ø 40 мм'],
  ['ball-tennis', 'Теннисный мяч · 67 мм', 'Ø 67 мм'],
  ['ball-basketball-7', 'Баскетбольный мяч · № 7', 'Ø 242 мм'],
  ['ball-football-5', 'Футбольный мяч · № 5', 'Ø 220 мм'],
  ['can-330-empty', 'Банка 330 мл · пустая', 'Ø 66,3 мм · 115,2 мм'],
  ['can-330-full', 'Банка 330 мл · полная', 'Ø 66,3 мм · 115,2 мм'],
  ['can-500-empty', 'Банка 500 мл · пустая', 'Ø 66,2 мм · 168 мм'],
  ['can-500-full', 'Банка 500 мл · полная', 'Ø 66,2 мм · 168 мм'],
  ['foam-20', 'Лёгкий кубик · 2 см', '20 × 20 × 20 мм'],
  ['foam-30', 'Лёгкий кубик · 3 см', '30 × 30 × 30 мм'],
  ['foam-50', 'Лёгкий кубик · 5 см', '50 × 50 × 50 мм'],
  ['block-wood', 'Деревянный брусок', '120 × 60 × 120 мм'],
  ['wall-board', 'Стенка · доска', '300 × 18 × 120 мм'],
  ['cup-inverted', 'Кофейная чашка · вверх дном', '102 × 72 × 55 мм'],
  ['platform-30', 'Подиум · 30 × 30 см', '300 × 300 × 30 мм'],
  ['pedestal-10', 'Коробка · 10 × 10 см', '100 × 100 × 60 мм'],
  ['ramp-30', 'Заезд / съезд · 30 см', '300 × 300 × 30 мм'],
  ['hill-30', 'Подъём и спуск · 30 см', '300 × 300 × 20 мм'],
  ['arch-garage', 'Арка · въезд в гараж', '300 × 120 × 200 мм'],
  ['book-a4', 'Альбом · A4', '210 × 297 × 12 мм'],
  ['book-pocket', 'Карманная книга', '105 × 165 × 26 мм'],
  ['book-ozhegov', 'Словарь Ожегова', '130 × 205 × 60 мм'],
  ['book-a5', 'Учебник · A5', '148 × 210 × 18 мм'],
  ['brick-solid', 'Керамический кирпич', '250 × 120 × 65 мм'],
];
const tracks = [
  ['stamp-straight', 'Прямая · чёрная', '300 × 300 мм'],
  ['stamp-straight-inverse', 'Прямая · белая', '300 × 300 мм'],
  ['stamp-turn', 'Поворот 90° · чёрная', '300 × 300 мм'],
  ['stamp-turn-inverse', 'Поворот 90° · белая', '300 × 300 мм'],
  ['stamp-cross', 'Перекрёсток · чёрная', '300 × 300 мм'],
  ['stamp-cross-inverse', 'Перекрёсток · белая', '300 × 300 мм'],
  ['stamp-t-junction', 'Т-развилка · чёрная', '300 × 300 мм'],
  ['stamp-t-junction-inverse', 'Т-развилка · белая', '300 × 300 мм'],
  ['stamp-diagonal', 'Диагональ · чёрная', '300 × 300 мм'],
  ['stamp-diagonal-inverse', 'Диагональ · белая', '300 × 300 мм'],
  ['stamp-edge-corner', 'Край — угол · чёрная', '300 × 300 мм'],
  ['stamp-edge-corner-inverse', 'Край — угол · белая', '300 × 300 мм'],
  ['stamp-zone-start', 'Старт', '300 × 300 мм'],
  ['stamp-zone-checkpoint', 'Контрольная зона', '300 × 300 мм'],
  ['stamp-zone-finish', 'Финиш', '300 × 300 мм'],
];

export async function checkFieldItems(p) {
  const area = p.locator('#robotics-panel-field');
  const card = area.locator('.studio-object-card:visible');
  const tools = area.locator('[data-robotics-palette-tool]');
  const toggler = area.getByRole('button', { name: 'Развернуть компоненты поля', exact: true });
  const open = async () => {
    if (await toggler.isVisible()) await toggler.click();
  };
  const cdp = await p.context().newCDPSession(p);
  const fit = async (el, width, height, what) => {
    const dimensions = await el.evaluate((n) => {
      const b = n.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height, extra: n.scrollWidth - n.clientWidth };
    });
    const { x, y, w, h, extra } = dimensions;
    assert.ok(
      x >= -1 &&
        y >= -1 &&
        x + w <= width + 1 &&
        y + h <= height + 1 &&
        w > 0 &&
        h > 0 &&
        extra <= 1,
      what + ' ' + JSON.stringify(dimensions),
    );
  };
  const variant = card.getByLabel('Вариант предмета');
  const controls = (name) => card.getByLabel(name, { exact: true });
  // React commits the document first and then synchronises the numeric draft.
  async function expectAngle(angle) {
    await p.waitForFunction(
      (expected) =>
        document.querySelector(
          '#robotics-panel-field .studio-object-card input[aria-label="Угол, °"]',
        )?.value === String(expected),
      angle,
      { timeout: 3000 },
    );
    assert.equal(Number(await controls('Угол, °').inputValue()), angle);
  }
  const set = async (name, value) => {
    const el = controls(name);
    await el.fill(String(value));
    await el.press('Enter');
    assert.equal(Number(await el.inputValue()), value, name);
  };
  try {
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      const phone = width < 760;
      await p.setViewportSize({ width, height });
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: phone });
      await p.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      );
      const click = async (el) => {
        if (!phone) return el.click();
        await el.scrollIntoViewIfNeeded();
        const reachable = await el.evaluate((node) => {
          const b = node.getBoundingClientRect();
          return node.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
        });
        assert.ok(reachable, 'Touch target is covered: ' + String(el));
        const b = await el.boundingBox();
        const touchPoints = [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }];
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };
      for (const [tab, list] of [
        ['objects', objects],
        ['tracks', tracks],
      ]) {
        await open();
        await area.locator('[data-dock-tab=' + tab + ']').click();
        const expected = await tools.evaluateAll((es) =>
          es.map((el) => [
            el.dataset.roboticsPaletteTool,
            el.querySelector('.robotics-field-palette-name').textContent,
            el.querySelector('small').textContent,
          ]),
        );
        if (tab === 'tracks')
          for (const [id, title, size] of expected) {
            assert.match(size, /^\d+(?:,\d+)? × \d+(?:,\d+)? мм$/, title);
            assert.equal(list.find((x) => x[0] === id)?.[1], title);
          }
        assert.deepEqual(expected, list);
        if (tab === 'tracks') await fit(area.locator('.studio-track-paint'), width, height, tab);
        for (const [id, title] of list) {
          await open();
          const el = area.locator('[data-robotics-palette-tool="' + id + '"]');
          await click(el);
          await card.waitFor({ timeout: 4500 });
          await fit(card, width, height, id);
          if (tab === 'objects') {
            assert.equal(await card.getAttribute('data-object-id'), id);
            assert.equal(await card.locator('header strong').textContent(), title);
            assert.equal(await card.locator('.studio-object-material').count(), 1);
          } else {
            assert.equal(await card.getAttribute('data-stamp-draft'), 'true');
            if (id.startsWith('stamp-zone-'))
              assert.equal(await controls('Назначение зоны').inputValue(), id.slice(11));
            else assert.equal(await controls('Белая линия').isChecked(), id.endsWith('-inverse'));
          }
          await click(controls('Увеличить карточку'));
          await controls('Уменьшить карточку').waitFor({ timeout: 3500 });
          await fit(card, width, height, id + ' expanded');
          await fit(card.locator('header'), width, height, id + ' header');
          await fit(card.locator('footer'), width, height, id + ' footer');
          await fit(card.locator('.studio-card-scroll'), width, height, id + ' controls');
          const help = card.getByRole('button', {
            name:
              tab === 'objects'
                ? 'О предмете'
                : id.startsWith('stamp-zone-')
                  ? 'Правила прохождения'
                  : 'О разметке',
            exact: true,
          });
          await card.locator('.studio-card-scroll').evaluate((node) => {
            node.scrollTop = node.scrollHeight;
          });
          await click(help);
          await card.locator('.studio-card-help').waitFor();
          assert.ok(
            await card
              .locator('.studio-card-help')
              .evaluate(
                (node) =>
                  node.getBoundingClientRect().top <=
                  node.parentElement.getBoundingClientRect().top + 1,
              ),
            id + ' hidden help',
          );
          await fit(card, width, height, id + ' help');
          await click(help);
          await card.locator('.studio-card-help').waitFor({ state: 'hidden' });
          for (const axis of ['X, см', 'Y, см'])
            assert.ok(await controls(axis).isVisible(), id + axis);
          if (tab === 'objects') {
            for (const axis of ['X', 'Y', 'Z'])
              assert.ok(
                await controls('Повернуть вокруг ' + axis + ' на 90°').isEnabled(),
                id + ' ' + axis,
              );
            assert.deepEqual(
              await controls('Ось точного поворота').locator('option').allTextContents(),
              ['X', 'Y', 'Z'],
            );
            assert.ok(await controls('Точный поворот').isEnabled(), id);
            assert.equal(await controls('Расчёт массы').inputValue(), 'auto');
            assert.ok(Number(await controls('Масса, г').inputValue()) > 0);
            if (id === 'foam-30') {
              assert.match(await card.locator('.studio-mass-toggle').innerText(), /0,94 г/);
              assert.equal(Number(await controls('Масса, г').inputValue()), 0.945);
            }
            if (id === 'can-330-empty') {
              await variant.selectOption('can-500-full');
              assert.equal(await card.getAttribute('data-object-id'), 'can-500-full');
              assert.equal(Number(await controls('Масса, г').inputValue()), 517);
            }
            if (id === 'ramp-30') {
              const angle = card.locator('.studio-field-slope');
              const before = await angle.textContent();
              await set('Выс., см', 6);
              assert.notEqual(await angle.textContent(), before);
            }
          }
          if (id === 'stamp-turn') {
            await set('Шир., см', 35);
            await set('Угол, °', 30);
            await controls('Белая линия').check();
            assert.equal(await controls('Вариант плитки').inputValue(), 'white');
          }
          if (
            id === 'stamp-turn' ||
            id === 'stamp-zone-start' ||
            id === 'stamp-zone-finish' ||
            ['can-500-empty', 'ball-tennis', 'ramp-30', 'hill-30'].includes(id)
          ) {
            const tilt = tab === 'objects';
            const zone = id.startsWith('stamp-zone');
            if (tilt) await controls('Ось точного поворота').selectOption('Y');
            if (zone) {
              await click(controls('Направление'));
              await set('Курс, °', 12);
            }
            const before = Number(await controls('Угол, °').inputValue());
            const dialog = p.getByRole('dialog', { name: 'Точный поворот' });
            const dial = dialog.getByRole('slider');
            await click(controls('Точный поворот'));
            await dial.waitFor();
            await fit(dialog, width, height, id + ' dial');
            if (tilt) assert.equal(await dialog.getByLabel('Ось поворота').inputValue(), 'Y');
            await dial.press('Shift+ArrowRight');
            assert.equal(await dial.getAttribute('aria-valuenow'), '15');
            await click(dialog.getByLabel('Отменить поворот'));
            assert.equal(Number(await controls('Угол, °').inputValue()), before);
            await click(controls('Точный поворот'));
            const bounds = await dial.boundingBox();
            const pt = { x: bounds.x + bounds.width / 2 + 68, y: bounds.y + bounds.height / 2 };
            if (phone) {
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            } else await p.mouse.click(pt.x, pt.y);
            assert.equal(await dial.getAttribute('aria-valuenow'), '90');
            await click(dialog.getByRole('button', { name: 'Применить' }));
            await dialog.waitFor({ state: 'hidden', timeout: 3000 });
            await expectAngle(before + 90);
            if (zone) {
              assert.equal(Number(await controls('Курс, °').inputValue()), 12);
              await click(controls('Защитить положение зоны'));
              assert.ok(await controls('Точный поворот').isDisabled());
              assert.ok(await controls('Угол, °').isDisabled());
            }
          }
          await click(card.getByLabel(/^Закрыть карточку/));
          await card.waitFor({ state: 'hidden', timeout: 3500 });
        }
        if (tab === 'objects') {
          // The same locations on the 5 m square, in Studio's centred frame.
          for (const id of ['ball-football-5', 'ramp-30', 'hill-30']) {
            await open();
            await click(area.locator('[data-robotics-palette-tool="' + id + '"]'));
            await click(controls('Увеличить карточку'));
            await set('X, см', -200);
            await set('Y, см', 165);
            const axis = controls('Ось точного поворота');
            for (const [direction, angle] of [
              ['X', 17],
              ['Y', -24],
              ['Z', 35],
            ]) {
              await axis.selectOption(direction);
              await set('Угол, °', angle);
            }
            if (id === 'ball-football-5') await variant.selectOption('ball-tennis');
            await click(card.locator('.studio-place-object'));
            await controls('Убрать с поля').waitFor();
            await click(controls('Увеличить карточку'));
            if (id === 'ball-football-5') {
              assert.equal(await variant.inputValue(), 'ball-tennis');
              await variant.selectOption('ball-basketball-7');
            }
            for (const [direction, angle] of [
              ['X', 17],
              ['Y', -24],
              ['Z', 35],
            ]) {
              await axis.selectOption(direction);
              await expectAngle(angle);
            }
            await click(controls('Повернуть вокруг Z на 90°'));
            await expectAngle(125);
            await click(controls('Повернуть вокруг X на 90°'));
            assert.equal(await axis.inputValue(), 'X');
            // A world X quarter turn after yaw also changes pitch and heading.
            await axis.selectOption('Y');
            assert.notEqual(Number(await controls('Угол, °').inputValue()), -24);
            assert.equal(Number(await controls('X, см').inputValue()), -200);
            assert.equal(Number(await controls('Y, см').inputValue()), 165);
            await click(controls('Защитить от случайного перемещения'));
            await controls('Разблокировать редактирование').waitFor();
            for (const direction of ['X', 'Y', 'Z'])
              assert.ok(await controls('Повернуть вокруг ' + direction + ' на 90°').isDisabled());
            assert.ok(await controls('Точный поворот').isDisabled());
            assert.ok(await controls('Угол, °').isDisabled());
            await click(controls('Разблокировать редактирование'));
            await click(controls('Убрать с поля'));
            await card.waitFor({ state: 'hidden', timeout: 3500 });
          }
          await open();
          await click(area.locator('[data-robotics-palette-tool="ball-football-5"]'));
          await click(controls('Увеличить карточку'));
          await set('X, см', -20);
          await set('Y, см', 65);
          await click(card.locator('.studio-place-object'));
          await controls('Убрать с поля').waitFor();
          await click(p.getByRole('button', { name: 'Повернуть предмет', exact: true }).first());
          const turn = area.locator('.studio-turn-rings');
          await turn.waitFor();
          for (const axis of ['X', 'Y', 'Z']) {
            const key = turn.getByRole('button', { name: 'Поворот вокруг оси ' + axis });
            await key.focus();
            await fit(key, width, height, 'turn ' + axis);
          }
          // Pick a real point on the red arc away from both crossings. Its
          // transparent touch stroke may overlap the other two on a phone.
          const start = await turn.locator('svg').evaluate((svg) => {
            const rect = svg.getBoundingClientRect();
            const arcs = [...svg.querySelectorAll('g > path:first-child')].map((path) =>
              Array.from({ length: 64 }, (_, n) =>
                path.getPointAtLength((path.getTotalLength() * n) / 64),
              ),
            );
            const [red, green, blue] = arcs;
            let best = -1;
            let result;
            for (const pt of red) {
              const x = rect.x + pt.x,
                y = rect.y + pt.y;
              if (!svg.contains(document.elementFromPoint(x, y))) continue;
              const distance = Math.min(
                ...[...green, ...blue].map((p) => Math.hypot(pt.x - p.x, pt.y - p.y)),
              );
              if (distance > best) {
                best = distance;
                result = { x, y };
              }
            }
            return result;
          });
          assert.ok(start, 'red rotation arc is unreachable');
          if (phone)
            await cdp.send('Input.dispatchTouchEvent', {
              type: 'touchStart',
              touchPoints: [start],
            });
          else {
            await p.mouse.move(start.x, start.y);
            await p.mouse.down();
          }
          assert.equal(await turn.getAttribute('data-dragging'), 'X');
          for (const d of [10, 25, 40, 52]) {
            const point = { x: start.x + 0.6 * d, y: start.y + d };
            if (phone)
              await cdp.send('Input.dispatchTouchEvent', {
                type: 'touchMove',
                touchPoints: [point],
              });
            else await p.mouse.move(point.x, point.y);
          }
          const status = area.locator('.studio-rotate-status');
          const shown = Number.parseInt(await status.locator('span').textContent(), 10);
          assert.ok(Math.abs(shown) > 0 && shown % 15 === 0, 'rotation preview ' + shown);
          if (phone)
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          else await p.mouse.up();
          await click(status.locator('button'));
          await click(controls('Увеличить карточку'));
          await controls('Ось точного поворота').selectOption('X');
          await expectAngle(shown);
          await click(controls('Убрать с поля'));
          await card.waitFor({ state: 'hidden', timeout: 3500 });
          // With a quarter turn around Y, the footprint is only 30 mm wide.
          // Its original corner is outside the field, its actual hull is inside.
          await open();
          await click(area.locator('[data-robotics-palette-tool="ramp-30"]'));
          await click(controls('Увеличить карточку'));
          await set('X, см', -245);
          await set('Y, см', 170);
          await controls('Ось точного поворота').selectOption('Y');
          await set('Угол, °', 90);
          await click(card.locator('.studio-place-object'));
          await controls('Убрать с поля').waitFor();
          await click(controls('Увеличить карточку'));
          assert.equal(Number(await controls('X, см').inputValue()), -245);
          await controls('Ось точного поворота').selectOption('Y');
          await expectAngle(90);
          await click(controls('Убрать с поля'));
          await card.waitFor({ state: 'hidden', timeout: 3500 });
          await open();
          await click(area.locator('[data-robotics-palette-tool="can-330-empty"]'));
          await click(controls('Увеличить карточку'));
          await set('X, см', -208.8);
          await set('Y, см', 169.9);
          await controls('Ось точного поворота').selectOption('X');
          await set('Угол, °', 31);
          await click(card.locator('.studio-place-object'));
          await controls('Убрать с поля').waitFor();
          await click(controls('Увеличить карточку'));
          await variant.selectOption('can-500-full');
          assert.equal(Number(await controls('Масса, г').inputValue()), 517);
          for (const [name, n] of [
            ['X, см', -208.8],
            ['Y, см', 169.9],
          ])
            assert.equal(Number(await controls(name).inputValue()), n);
          await controls('Ось точного поворота').selectOption('X');
          assert.equal(Number(await controls('Угол, °').inputValue()), 31);
          await controls('Расчёт массы').selectOption('manual');
          await set('Масса, г', 456);
          await set('X, см', -207.7);
          assert.equal(Number(await controls('Масса, г').inputValue()), 456);
          await click(controls('Защитить от случайного перемещения'));
          await controls('Разблокировать редактирование').waitFor();
          assert.ok(await controls('Убрать с поля').isDisabled());
          assert.ok(
            await p
              .locator('.robotics-field-toolbar')
              .getByLabel('Удалить выделенное', { exact: true })
              .isDisabled(),
          );
          await p.keyboard.press('Delete');
          await click(controls('Разблокировать редактирование'));
          assert.equal(Number(await controls('Масса, г').inputValue()), 456);
          await click(controls('Убрать с поля'));
          await card.waitFor({ state: 'hidden', timeout: 3500 });
        } else {
          for (const zone of [false, true]) {
            await open();
            await click(
              area.locator(
                '[data-robotics-palette-tool="' +
                  (zone ? 'stamp-zone-checkpoint' : 'stamp-cross') +
                  '"]',
              ),
            );
            await click(card.locator('.studio-place-object'));
            const erase = card.getByRole('button', {
              name: zone ? 'Удалить' : 'Удалить разметку',
              exact: true,
            });
            await erase.waitFor();
            const lock = controls(zone ? 'Защитить положение зоны' : 'Защитить положение плитки');
            await click(lock);
            assert.ok(await erase.isDisabled());
            await p.keyboard.press('Delete');
            assert.equal(await lock.getAttribute('aria-pressed'), 'true');
            await click(lock);
            if (zone) {
              const zones = area.locator('rect[data-floor-mark-id]');
              const n = await zones.count();
              const originalNumber = Number(await controls('Порядок').inputValue());
              await click(controls('Копировать зону'));
              await click(controls('Вставить из буфера'));
              await zones.nth(n).waitFor({ state: 'attached' });
              assert.equal(await controls('Назначение зоны').inputValue(), 'checkpoint');
              assert.equal(Number(await controls('Порядок').inputValue()), originalNumber + 1);
              await click(erase);
              await card.waitFor({ state: 'hidden' });
              await p.keyboard.press('Control+v');
              await erase.waitFor();
              assert.equal(await zones.count(), n + 1);
              assert.equal(await controls('Назначение зоны').inputValue(), 'checkpoint');
              assert.equal(Number(await controls('Порядок').inputValue()), originalNumber + 1);
            }
            await click(erase);
            await card.waitFor({ state: 'hidden' });
          }
        }
        console.log(
          'PASS Studio v29',
          width,
          tab,
          list.length,
          'cards, labels, dimensions and expanded controls',
        );
      }
    }
  } finally {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp.detach();
  }
}
