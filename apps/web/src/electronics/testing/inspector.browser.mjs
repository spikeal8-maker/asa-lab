/* global window, document, console, process */
// node apps/web/src/electronics/testing/catalog-gallery.browser.mjs <out> --inspectors [--live]
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';

async function select(page, scene, id) {
  await page.evaluate((key) => window.openCase(key), scene);
  await page.waitForFunction(
    (key) => window.wb?.project?.id === key && window.wb.status === 'ready',
    scene,
  );
  await page.evaluate(() => window.wb.setLibraryOpen(false));
  await page.waitForFunction(() => !window.wb.libraryOpen);
  await page.evaluate(async (key) => {
    await Promise.allSettled(
      document
        .querySelector('.workbench-stage')
        .getAnimations()
        .map((a) => a.finished),
    );
    window.wb.fitScene();
    window.wb.selectComponent(key);
  }, id);
  const sheet = page.locator('.workbench-inspector.component-selected');
  await sheet.waitFor();
  const toggle = sheet.getByRole('button', { name: 'Открыть параметры компонента' });
  if (await toggle.isVisible()) await toggle.click();
  await sheet.getByTestId('component-compact-properties').waitFor();
  return sheet;
}

async function shaft(page, out, width, type, reverse) {
  const scene = 'reverse-four-' + type + (reverse ? '-meter' : '-load');
  const sheet = await select(page, scene, 'motor');
  const slider = sheet.getByRole('slider', { name: 'Изменить нагрузку на вал' });
  assert.equal(await slider.inputValue(), '0');
  await page.evaluate(() => window.wb.toggleSimulation());
  const direction = reverse ? 'counterclockwise' : 'clockwise';
  await sheet
    .locator('.workbench-motor-motion[data-direction="' + direction + '"]')
    .waitFor({ timeout: 10000 });
  await page.waitForFunction(() => window.wb.simulationTimeMs >= 350, null, { timeout: 12000 });
  const before = await page.evaluate(() => window.wb.simulationTimeMs);
  if (width <= 980) {
    const box = await slider.boundingBox();
    await slider.tap({
      position: { x: Math.round(box.width * 0.12), y: Math.round(box.height / 2) },
    });
  } else await slider.press('PageUp');
  const torque = Number(await slider.inputValue()) / 1000;
  assert.ok(torque > 0);
  await page.waitForFunction(
    ({ before, torque }) => {
      const w = window.wb,
        motor = w.result.components.find((c) => c.componentId === 'motor');
      return (
        w.simulationTimeMs > before &&
        w.result.quality.passed &&
        Math.abs(motor.outputLoadTorqueNewtonMeter - torque) < 1e-10
      );
    },
    { before, torque },
    { timeout: 12000 },
  );
  assert.equal(
    await sheet.locator('.workbench-motor-motion').getAttribute('data-direction'),
    direction,
  );
  const observation = await page.evaluate(() => {
    const w = window.wb,
      m = w.result.components.find((c) => c.componentId === 'motor');
    return {
      ms: w.simulationTimeMs,
      rpm: m.outputRpm,
      current: m.current,
      torque: m.outputLoadTorqueNewtonMeter,
    };
  });
  assert.equal(Math.sign(observation.rpm), reverse ? -1 : 1);
  await page.screenshot({ path: resolve(out, scene + '-' + width + '.png') });
  await slider.press('End');
  await page.waitForFunction(
    () => {
      const w = window.wb,
        m = w.result.components.find((c) => c.componentId === 'motor');
      return (
        m.motorOperatingMode === 'stalled' &&
        m.outputRpm === 0 &&
        Math.abs(m.current) > 0.1 &&
        w.result.quality.passed
      );
    },
    null,
    { timeout: 12000 },
  );
  await slider.press('Home');
  await sheet
    .locator('.workbench-motor-motion[data-direction="' + direction + '"]')
    .waitFor({ timeout: 10000 });
  await slider.press('ArrowRight');
  assert.ok(Number(await slider.inputValue()) > 0);
  await page.evaluate(() => window.wb.toggleSimulation());
  await page.waitForFunction(() => !window.wb.simulationRunning);
  assert.equal(await slider.inputValue(), '0');
  const input = sheet.getByRole('spinbutton', { name: /^Нагрузка на/ });
  await input.fill('0.21');
  await input.press('Enter');
  await input.fill('22');
  await input.press('Escape');
  // Blurring on close used to commit the cancelled draft on narrow screens.
  assert.equal(await input.inputValue(), '0.21');
  await input.blur();
  assert.equal(
    await page.evaluate(
      () =>
        window.wb.document.components.find((c) => c.id === 'motor').stateProperties
          .outputLoadTorqueNewtonMeter,
    ),
    0.21 / 1000,
  );
  await page.evaluate(() => window.wb.undo());
  await page.waitForFunction(() => !window.wb.canUndo);
  assert.equal(await slider.inputValue(), '0');
  return { scene, width, before, ...observation };
}

async function checkWiperArtwork(page) {
  const svg = page.getByTestId('potentiometer-angle');
  const original = await svg.evaluateHandle((node) =>
    Array.from(node.querySelectorAll('line[data-wiper-pointer]')),
  );
  try {
    for (const value of [0, 1, 0.5]) {
      await page.evaluate((position) => window.wb.setSelectedWiper(position), value);
      await page.waitForFunction(
        (angle) =>
          document
            .querySelector('[data-testid="potentiometer-angle"]')
            ?.getAttribute('data-owner-svg-state-angle') === String(angle),
        45 + 270 * value,
      );
      const strokes = await svg.evaluate(
        (node, before) =>
          Array.from(node.querySelectorAll('line[data-wiper-pointer]'), (line, i) =>
            line === before[i] ? line.getAttribute('transform') : 'replaced',
          ),
        original,
      );
      assert.deepEqual(strokes, Array(2).fill('rotate(' + 270 * value + ' 71.5 71)'));
    }
  } finally {
    await original.dispose();
  }
}

export async function checkInspectors({ open, out, catalog }) {
  const live = process.argv.includes('--live');
  const rows = [],
    motors = [];
  const widths = [
    [320, 568],
    [390, 844],
    [720, 360],
    [980, 800],
    [1024, 768],
    [1440, 900],
  ];
  for (const [width, height] of widths) {
    const page = await open(width, height);
    try {
      const cases = await page.evaluate(() => window.cases);
      if (!process.argv.includes('--parts')) {
        for (const type of ['gearmotor', 'dc-motor'])
          for (const reverse of [false, true]) {
            motors.push(await shaft(page, out, width, type, reverse));
            await writeFile(resolve(out, 'motors.json'), JSON.stringify(motors));
          }
      }
      if (process.argv.includes('--motors')) continue;
      for (const { componentId: type, pins } of catalog.components) {
        if (!pins.length) continue;
        const scene = cases.find(
          (s) =>
            !['drive-0', 'key-0', 'key-1'].includes(s.id) &&
            s.doc.components.some((c) => c.componentTypeId === type),
        );
        const id = scene.doc.components.find((c) => c.componentTypeId === type).id;
        const sheet = await select(page, scene.id, id);
        await sheet.getByRole('button', { name: /^Техническое состояние/ }).click();
        if (live) {
          await page.evaluate(() => window.wb.toggleSimulation());
          await page.waitForFunction(() => window.wb.simulationTimeMs >= 100);
          // Live direct controls minimize the sheet to leave the actuator accessible.
          const reopen = sheet.getByRole('button', { name: 'Открыть параметры компонента' });
          if (await reopen.isVisible()) await reopen.click();
          await sheet.getByTestId('component-compact-properties').waitFor();
          const values = await sheet.innerText();
          assert.doesNotMatch(values, /NaN|Infinity|undefined/);
          const expected = {
            'resistor-axial': ['Температура', 'Тепловая нагрузка', 'Накопленный износ'],
            'led-5mm': ['Температура', 'Нагрузка по току'],
            'piezo-disc': ['Звук', 'Мощность'],
            'piezo-passive-buzzer': ['Звук', 'Ток'],
            'transistor-fet': ['Ток затвора', 'Ток стока', 'Ток истока'],
            'transistor-pnp': ['Ток управления (база)', 'Ток нагрузки (коллектор)'],
            'pir-sensor': ['Питание датчика', 'Режим выхода', 'Ток выхода'],
            'temperature-sensor': ['Температура среды', 'Питание датчика'],
            'soil-moisture-sensor': ['Влажность грунта', 'Сопротивление датчика'],
            'seven-segment-display': ['Общая мощность', 'Общий ток сегментов'],
            oscilloscope: ['По горизонтали', 'Уровень запуска'],
            'signal-generator': ['ЭДС генератора'],
          };
          for (const label of expected[type] ?? [])
            assert.ok(values.includes(label), [width, type, label, values].join(' '));
        }
        const row = await sheet.evaluate((panel) => {
          const rect = panel.getBoundingClientRect();
          const body = panel.querySelector('.workbench-inspector-body');
          const lines = [...body.querySelectorAll(':scope > label')].filter((l) =>
            ['Вариант', 'Имя', 'Ёмкость'].includes(l.firstElementChild?.textContent),
          );
          const split = lines
            .filter((l) => {
              const a = l.firstElementChild.getBoundingClientRect(),
                b = l.lastElementChild.getBoundingClientRect();
              return a.right > b.left + 1 || a.bottom <= b.top || b.bottom <= a.top;
            })
            .map((l) => l.firstElementChild.textContent);
          // The accessible fieldset names are clipped explicitly for screen readers.
          const clipped = [...body.querySelectorAll('label > span, dd, dt, legend, button')]
            .filter(
              (e) =>
                e.clientWidth &&
                window.getComputedStyle(e).clip === 'auto' &&
                e.scrollWidth > e.clientWidth + 2,
            )
            .map((e) => e.textContent.slice(0, 60));
          return {
            split,
            clipped,
            overflow: Math.max(
              panel.scrollWidth - panel.clientWidth,
              body.scrollWidth - body.clientWidth,
            ),
            outside:
              rect.left < -1 ||
              rect.right > window.innerWidth + 1 ||
              rect.top < -1 ||
              rect.bottom > window.innerHeight + 1,
          };
        });
        rows.push({ width, type, ...row, ...(live ? { values: await sheet.innerText() } : {}) });
        if (
          row.split.length ||
          row.clipped.length ||
          row.overflow > 1 ||
          row.outside ||
          /breadboard|capacitor|gearmotor|dc-motor/.test(type) ||
          (live && [390, 1440].includes(width))
        )
          await page.screenshot({ path: resolve(out, type + '-' + width + '.png') });
        if (live && type === 'potentiometer') await checkWiperArtwork(page);
        if (live) await page.evaluate(() => window.wb.toggleSimulation());
      }
      await writeFile(resolve(out, 'inspector.json'), JSON.stringify(rows));
      console.log(width, rows.length, motors.length);
    } finally {
      await page.close();
    }
  }
  const problems = rows.filter(
    (r) => r.split.length || r.clipped.length || r.overflow > 1 || r.outside,
  );
  assert.deepEqual(problems, []);
}
