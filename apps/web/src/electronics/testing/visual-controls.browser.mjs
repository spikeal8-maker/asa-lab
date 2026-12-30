/* global structuredClone, window, console, document, process */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';

async function show(page, id) {
  await page.evaluate((id) => window.openCase(id), id);
  await page.waitForFunction(
    (id) => window.wb?.project?.id === id && window.wb.status === 'ready',
    id,
  );
  await page.evaluate(() => window.wb.setLibraryOpen(false));
  await page.waitForFunction(
    () =>
      !window.wb.libraryOpen &&
      document.querySelector('.workbench-shell.library-collapsed .workbench-stage'),
  );
  await page.evaluate(async () => {
    const stage = document.querySelector('.workbench-stage');
    await Promise.allSettled(stage.getAnimations().map((a) => a.finished));
    window.wb.fitScene();
  });
  await page.waitForTimeout(140);
}
async function demo({ open, out, errors }, width, id) {
  const page = await open(width, width === 390 ? 844 : 900, {
    id,
    title: 'Электроника',
    doc: await currentScene(id),
  });
  async function currentScene(id) {
    const base = scenesForMovies.find((a) => a.id === id);
    const doc = structuredClone(base.doc);
    for (const c of doc.components) {
      if (c.kind === 'button') {
        c.state = false;
        c.stateProperties.contactState = 'released';
      }
      if (c.componentTypeId === 'pir-sensor') c.stateProperties.motionDetected = false;
    }
    return doc;
  }
  const clip = page.video();
  const singlePack = id.startsWith('reverse-four-');
  const record = [];
  if (singlePack) {
    const doc = await currentScene(id);
    assert.deepEqual(
      doc.components.filter((c) => c.kind === 'source').map((c) => c.componentTypeId),
      ['battery-holder-aa-4'],
    );
    assert.equal(doc.components.filter((c) => c.kind === 'button').length, 2);
    assert.ok(!doc.components.some((c) => c.componentTypeId === 'arduino-uno'));
    await writeFile(resolve(out, id + '.json'), JSON.stringify(doc, null, 2));
  }
  const shot = (name) => page.screenshot({ path: resolve(out, name + '-' + width + '.png') });
  try {
    await show(page, id);
    const component = (part) =>
      page
        .locator(
          '[data-testid="schematic-component"][data-component-id="' + part + '"] .workbench-part',
        )
        .first();
    const run = async () => {
      await page.evaluate(() => window.wb.toggleSimulation());
      await page.waitForFunction(() => window.wb.simulationTimeMs > 180);
    };
    const session = width === 390 ? await page.context().newCDPSession(page) : null;
    const press = async (part, sign) => {
      const b = await component(part).boundingBox();
      const x = b.x + b.width / 2,
        y = b.y + b.height / 2;
      const touch = session;
      if (touch)
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x, y, id: 1 }],
        });
      else {
        await page.mouse.move(x, y);
        await page.mouse.down();
      }
      await page.waitForTimeout(singlePack ? 1250 : 730);
      const motor = await page.evaluate(() => {
        const w = window.wb,
          r = w.result?.components.find((p) => p.componentId === 'motor');
        const v = w.result?.components.find((p) => p.componentId === 'driver')?.terminalVoltages;
        return [
          r?.motorRpm,
          r?.outputRpm,
          w.simulationStatus,
          w.simulationMessage?.text,
          document.querySelector('[data-motor-rpm]')?.getAttribute('data-motor-rpm'),
          v?.['+12V'] - v?.GND,
          v?.['+5V'] - v?.GND,
          v?.OUT1 - v?.OUT2,
          r?.current,
          w.result?.quality.passed,
        ];
      });
      console.log(id, width, part, motor);
      await shot(id + '-' + part);
      if (touch) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else await page.mouse.up();
      await page.waitForTimeout(480);
      if (singlePack) {
        const [rpm, outputRpm, status, , , vs, logic, bridge, current, passed] = motor;
        assert.equal(status, 'running');
        assert.equal(passed, true);
        assert.ok(vs < 6.4 && logic >= 4.5 && logic < 5);
        assert.equal(Math.sign(bridge), sign);
        assert.equal(Math.sign(current), sign);
        assert.equal(Math.sign(outputRpm), sign);
        record.push({ part, rpm, outputRpm, vs, logic, bridge, current });
      }
      assert.equal(Math.sign(motor[0]), sign);
      assert.equal(Math.sign(Number(motor[4])), sign);
    };
    if (id.startsWith('reverse')) {
      await run();
      await press('left', 1);
      await press('right', -1);
      if (singlePack) {
        await writeFile(resolve(out, id + '-' + width + '.json'), JSON.stringify(record, null, 2));
        await page.evaluate(() => window.wb.selectComponent('driver'));
        const supply = page.getByTestId('l298n-supply-status');
        await supply.waitFor({ state: 'visible', timeout: 2500 });
        await page.waitForTimeout(450);
        const measured = await page.evaluate(() => {
          const v = window.wb.result.components.find(
            (c) => c.componentId === 'driver',
          ).terminalVoltages;
          return v['+5V'] - v.GND;
        });
        assert.ok(measured >= 4.5 && measured <= 5);
        assert.ok(
          (await supply.innerText()).includes(
            'Логика ' + measured.toFixed(2).replace('.', ',') + ' В',
          ),
        );
        await shot(id + '-supply');
        await page.waitForTimeout(900);
      }
    } else if (id === 'pir-sensor-meter') {
      await run();
      const c = await component('sensor').boundingBox();
      if (width === 390) await page.touchscreen.tap(c.x + c.width / 2, c.y + c.height * 0.4);
      else await page.mouse.click(c.x + c.width / 2, c.y + c.height * 0.4);
      const change = page.getByLabel('Имитировать движение PIR');
      await change.waitFor({ state: 'visible' });
      for (const motion of [false, true, false]) {
        await change.setChecked(motion);
        await page.waitForTimeout(650);
        const { value, current, lit, supply } = await page.evaluate(() => {
          const part = (id) => window.wb.result.components.find((c) => c.componentId === id);
          return {
            value: part('meter').measuredValue,
            current: Math.abs(part('pilot').current),
            lit: part('led').lit,
            supply: Math.abs(part('bat').current),
          };
        });
        console.log('PIR', width, motion, value, current, supply);
        assert.equal(lit, motion);
        assert.ok(Math.abs(value - (motion ? 3.3 - current * 100 : 0)) < 0.001);
        assert.ok(Math.abs(supply - current) < 0.000001);
        assert.equal(
          await page.getByTestId('pir-lens').getAttribute('data-detected'),
          String(motion),
        );
        await shot(motion ? 'motion' : 'idle');
      }
    } else if (id === 'small-led') {
      await page.evaluate(() => window.wb.selectComponent('board'));
      await page.waitForTimeout(230);
      const variant = page.locator('select[aria-label^="Вариант"]');
      await variant.selectOption('breadboard-large');
      await page.waitForTimeout(450);
      assert.equal(await page.locator('.workbench-breadboard-hole-hit').count(), 882);
      await shot('replaced');
    } else if (id === 'large-led') {
      const a = page.locator('[data-terminal-id="A5"]').first();
      const rect = await a.boundingBox();
      const x = rect.x + rect.width / 2,
        y = rect.y + rect.height / 2;
      if (session) {
        const zoom = await page.evaluate(() => window.wb.viewport.zoom);
        const pinch = (type, delta) =>
          session.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: delta
              ? [
                  { x, y: y - delta, id: 1 },
                  { x, y: y + delta, id: 2 },
                ]
              : [],
          });
        await pinch('touchStart', 32);
        for (const d of [38, 46, 54, 65, 75, 84, 93]) {
          await pinch('touchMove', d);
          await page.waitForTimeout(60);
        }
        await pinch('touchEnd', 0);
        await page.waitForTimeout(170);
        assert.ok((await page.evaluate(() => window.wb.viewport.zoom)) > zoom * 2);
        await a.tap();
      } else {
        for (let i = 0; i < 9; i++) {
          await page.mouse.move(x, y);
          await page.mouse.wheel(0, -45);
          await page.waitForTimeout(80);
        }
        await a.hover();
      }
      await page.waitForTimeout(350);
      assert.equal(await page.locator('.workbench-breadboard-net-ring').count(), 5);
      await shot('holes');
    } else {
      await run();
      await page.waitForFunction(() => document.querySelector('[data-piezo-sounding="true"]'));
      await shot('sound');
      await page.waitForFunction(() => document.querySelector('[data-piezo-sounding="false"]'));
      assert.equal(await page.getByTestId('piezo-sound-waves').count(), 0);
      await page.waitForTimeout(1500);
    }
  } catch (e) {
    console.error('demo', width, id, e.message);
    errors.push(id + ' ' + width + ' ' + e.message);
  } finally {
    await page.close();
    await clip.saveAs(resolve(out, id + '-' + width + '.webm'));
    await clip.delete();
  }
}
let scenesForMovies = [];

export async function checkVisuals({ open, out, catalog, errors }) {
  if (process.argv.includes('--servo-load')) {
    const sample = await open(390, 844);
    const scene = await sample.evaluate(() => window.cases.find((s) => s.id === 'servo-load'));
    await sample.close();
    const arm = scene.doc.components.find((part) => part.id === 'arm');
    arm.stateProperties = { ...arm.stateProperties, servoLoadPercent: 40 };
    for (const [width, height] of [
      [390, 844],
      [1440, 900],
    ]) {
      const page = await open(width, height, scene);
      const clip = page.video();
      const frames = [];
      try {
        await show(page, scene.id);
        await page.evaluate(() => window.wb.selectComponent('arm'));
        const select = page.getByLabel('Нагрузка на вал сервопривода');
        if (width === 390)
          await page.getByRole('button', { name: 'Открыть параметры компонента' }).click();
        assert.equal(await select.inputValue(), '40');
        assert.equal(await select.getAttribute('aria-valuetext'), '40 %');
        // A drag is one edit even if the pointer crosses many percentages.
        if (width === 1440) {
          const box = await select.boundingBox();
          assert.ok(box);
          const y = box.y + box.height / 2;
          await page.mouse.move(box.x + box.width * 0.4, y);
          await page.mouse.down();
          await page.mouse.move(box.x + box.width * 0.82, y, { steps: 12 });
          await page.mouse.up();
          assert.ok(Number(await select.inputValue()) > 60);
          await page.evaluate(() => window.wb.undo());
          await page.waitForFunction(
            () =>
              window.wb.document.components.find((part) => part.id === 'arm').stateProperties
                .servoLoadPercent === 40,
          );
          await page.evaluate(() => window.wb.selectComponent('arm'));
        }
        await select.fill('75');
        assert.equal(await select.inputValue(), '75');
        await page.evaluate(() => window.wb.toggleSimulation());
        // Sample committed SVG angles during both directions, including the
        // second reversal before the loaded servo has reached its target.
        for (const [tag, start, min, max] of [
          ['first', 30, 52, 88],
          ['arrived', 650, 44, 46],
          ['back', 1100, 53, 116],
          ['return', 2050, 65, 115],
        ]) {
          await page.waitForFunction(
            ([t, lo, hi]) => {
              const w = window.wb;
              const shaft = Number(
                document
                  .querySelector('[data-servo-angle-degrees]')
                  ?.getAttribute('data-servo-angle-degrees'),
              );
              return w.simulationTimeMs >= t && shaft > lo && shaft < hi;
            },
            [start, min, max],
            { timeout: 9000 },
          );
          const frame = await page.evaluate(() => {
            const svg = document.querySelector('[data-servo-angle-degrees]');
            return {
              ms: window.wb.simulationTimeMs,
              shaft: Number(svg.getAttribute('data-servo-angle-degrees')),
              transform: svg
                .querySelector('[data-testid="servo-motor-horn"]')
                .getAttribute('transform'),
            };
          });
          frames.push({ tag, ...frame });
          assert.equal(frame.transform, 'rotate(' + (frame.shaft - 90) + ' 114.5 314)');
          assert.ok(frame.ms < start + 600, JSON.stringify(frame));
          await page.screenshot({ path: resolve(out, 'servo-' + tag + '-' + width + '.png') });
        }
        assert.ok(frames[2].shaft > frames[1].shaft);
      } finally {
        await page.close();
        await clip.saveAs(resolve(out, 'servo-' + width + '.webm'));
        await clip.delete();
        await writeFile(resolve(out, 'servo-' + width + '.json'), JSON.stringify(frames, null, 2));
      }
    }
    assert.deepEqual(errors, []);
    return;
  }
  if (process.argv.includes('--drive-149')) {
    const { checkDualDrive } = await import('./drive-149.browser.mjs');
    return checkDualDrive({ open, show, errors, out });
  }
  if (process.argv.includes('--workspace')) {
    const { inspectWorkspace } = await import('./drive-matrix.browser.mjs');
    return inspectWorkspace({ open, show, errors, out });
  }
  if (process.argv.includes('--demo') || process.argv.includes('--motors')) {
    const p = await open(390, 844);
    scenesForMovies = await p.evaluate(() => window.cases);
    await p.close();
    const names = [
      'reverse-four-vibration-motor-load',
      'reverse-four-gearmotor-load',
      'pir-sensor-meter',
      'reverse-four-dc-motor-meter',
      'tone-load',
      'small-led',
      'large-led',
      'reverse-load',
    ];
    for (const width of [390, 1440])
      for (const id of names) {
        if (process.argv.includes('--motors') && !id.startsWith('reverse-four-')) continue;
        await demo({ open, out, errors }, width, id);
      }
    return;
  }
  const sample = process.argv.includes('--sample');
  const suite = process.argv.includes('--parts');
  const report = [];
  const widths = sample ? [390, 1280] : suite ? [390, 1440] : [320, 390, 720, 980, 1024, 1440];
  for (const width of widths) {
    const page = await open(
      width,
      width === 320 ? 568 : width === 720 ? 360 : width === 390 ? 844 : 900,
    );
    const shot = (name) => page.screenshot({ path: resolve(out, name + '-' + width + '.png') });
    try {
      const cases = await page.evaluate(() => window.cases);
      if (process.argv.includes('--cells')) {
        await show(page, 'reverse-four-gearmotor-load');
        const pack = page.getByLabel('Батарейки в отсеке 4 × AA');
        for (const id of ['weak', 'nominal', 'fresh']) {
          await page.evaluate(() => window.wb.selectComponent('bat'));
          await pack.selectOption(id, { timeout: 3500 });
          await page.waitForTimeout(300);
          assert.equal(await pack.inputValue(), id);
          await shot('cells-' + id);
          await page.evaluate(() => window.wb.toggleSimulation());
          await page.waitForFunction(() => window.wb.simulationTimeMs > 180, null, {
            timeout: 7000,
          });
          const { rpm, logic, quality } = await page.evaluate(() => {
            const r = window.wb.result;
            const v = r.components.find((p) => p.componentId === 'driver').terminalVoltages;
            return {
              rpm: r.components.find((p) => p.componentId === 'motor').outputRpm,
              logic: v['+5V'] - v.GND,
              quality: r.quality.passed,
            };
          });
          console.log(width, id, rpm, logic, quality);
          assert.equal(quality, true);
          assert.equal(Math.sign(rpm), 1);
          assert.ok(logic >= 4.5);
          await page.evaluate(() => window.wb.toggleSimulation());
          await page.waitForFunction(() => !window.wb.simulationRunning);
        }
      } else if (suite) {
        for (const { componentId: type, displayName, pins } of catalog.components) {
          if (!pins.length) continue;
          const doc = cases.find(
            (s) =>
              !['drive-0', 'key-0', 'key-1'].includes(s.id) &&
              s.doc.components.some((c) => c.componentTypeId === type),
          );
          await show(page, doc.id);
          const id = doc.doc.components.find((c) => c.componentTypeId === type).id;
          await page.evaluate((id) => window.wb.selectComponent(id), id);
          await page.waitForTimeout(240);
          await shot(type + '-properties');
          const info = await page.evaluate(
            ({ type, id }) => {
              const panel = document.querySelector('.workbench-inspector.component-selected');
              const node = document.querySelector(
                '[data-testid="schematic-component"][data-component-id="' +
                  id +
                  '"] .workbench-production-visual',
              );
              const b = node?.getBoundingClientRect(),
                p = panel?.getBoundingClientRect();
              return {
                type,
                left: b?.left,
                top: b?.top,
                covered:
                  Math.min(b.right, p.right) - Math.max(b.left, p.left) > 1 &&
                  Math.min(b.bottom, p.bottom) - Math.max(b.top, p.top) > 1,
                width: b?.width,
                height: b?.height,
                open: !!panel?.querySelector('.workbench-inspector-body')?.getClientRects().length,
                overflow: panel?.scrollWidth - panel?.clientWidth,
                visible:
                  p?.top >= 0 &&
                  p?.left >= 0 &&
                  p?.right <= window.innerWidth &&
                  p?.bottom <= window.innerHeight,
                variant: panel?.querySelector('select[aria-label^="Вариант"]')?.options.length ?? 0,
                images: node?.querySelectorAll('image').length,
                paths: node?.querySelectorAll('path').length,
              };
            },
            { type, id },
          );
          report.push({ ...info, screen: width, displayName });
          if (
            !info.visible ||
            !info.width ||
            !info.height ||
            info.covered ||
            !info.open ||
            info.overflow > 1
          )
            errors.push(JSON.stringify(info));
        }
      } else {
        for (const id of [
          'reverse-four-vibration-motor-load',
          'reverse-four-gearmotor-load',
          'reverse-four-dc-motor-meter',
          'reverse-load',
          'pir-sensor-meter',
          'tone-load',
          'medium-led',
        ]) {
          const s = cases.find((x) => x.id === id);
          await show(page, id);
          await page.evaluate(() => window.wb.toggleSimulation());
          await page.waitForFunction(() => window.wb.simulationTimeMs > 180);
          await shot(id);
          const actual = await page.evaluate((target) => {
            const w = window.wb;
            const part = w.result.components.find((c) => c.componentId === target);
            return [
              w.simulationStatus,
              part?.motorRpm,
              part?.frequencyHz,
              part?.measuredValue,
              document.querySelector('[data-testid=pir-lens]')?.getAttribute('data-detected'),
              document.querySelector('[data-piezo-sounding]')?.getAttribute('data-piezo-sounding'),
            ];
          }, s.target);
          console.log(id, width, actual);
          if (id.startsWith('reverse-'))
            assert.equal(Math.sign(actual[1]), id.endsWith('meter') ? -1 : 1);
          if (id === 'pir-sensor-meter') {
            await page.evaluate(() => window.wb.selectComponent('sensor'));
            await page.waitForTimeout(200);
            await shot('pir-control');
            const motion = page.getByLabel('Имитировать движение PIR');
            await motion.click();
            await page.waitForTimeout(450);
            console.log(
              'pir off',
              await page.evaluate(() => [
                window.wb.result?.components.find((c) => c.componentId === 'meter')?.measuredValue,
                document.querySelector('[data-testid=pir-lens]')?.getAttribute('data-detected'),
              ]),
            );
            await shot('pir-idle');
          }
        }
      }
    } catch (e) {
      console.error(width, e.message);
      errors.push(e.message);
    } finally {
      await page.close();
    }
  }
  await writeFile(resolve(out, suite ? 'details.json' : 'sample.json'), JSON.stringify(report));
}
