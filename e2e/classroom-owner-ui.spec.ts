import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { PUBLIC_THREE_D_NODE_FIELDS } from '@asa-lab/contracts';
import { createThreeDNode } from '../contexts/three-d/domain/document';
import { createInitialRoboticsProject } from '../contexts/robotics/domain/default-project';

import { fixture, origin, classId, classCode, seat } from './fixtures/classroom-owner';
const evidence = 'reports/playwright/classroom-owner-evidence';

test.beforeAll(() => mkdirSync(evidence, { recursive: true }));
test.describe('Classroom owner fixes', () => {
  test('one Add opens only the new access cards, with twenty per sheet', async ({ page }) => {
    const state = await fixture(page, 1);
    await page.goto(`/#/classrooms/${classId}`);
    await page.getByRole('button', { name: 'Добавить списком', exact: true }).click();
    const input = page.getByRole('dialog', { name: 'Добавить список учеников' });
    await input
      .getByLabel('Ученики', { exact: true })
      .fill(Array.from({ length: 30 }, (_, i) => `Новый ученик ${i + 1}`).join('\n'));
    await expect(input.getByRole('button', { name: 'Проверить список' })).toHaveCount(0);
    await input.getByRole('button', { name: 'Добавить', exact: true }).click();
    const cards = page.getByRole('dialog', { name: 'Карточки доступа', exact: true });
    await expect(cards).toBeVisible();
    await expect(cards.locator('.student-access-card')).toHaveCount(30);
    await expect(cards.locator('.student-access-print-page')).toHaveCount(2);
    await expect(cards.locator('.student-access-print-page').first()).toHaveAttribute(
      'data-card-count',
      '20',
    );
    await expect(cards.locator('.student-access-print-page').last()).toHaveAttribute(
      'data-card-count',
      '10',
    );
    expect(state.students()).toHaveLength(31);
    expect(state.mutations.filter((m) => m.path.endsWith('/seats/batch'))).toHaveLength(1);
    expect(state.errors).toEqual([]);
  });
  test('lost committed response retries the same request without duplicating learners', async ({
    page,
  }) => {
    const state = await fixture(page, 0, { lostResponse: true });
    await page.goto(`/#/classrooms/${classId}`);
    await page.getByRole('button', { name: 'Добавить списком', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Добавить список учеников' });
    await dialog.getByLabel('Ученики', { exact: true }).fill('Анна\nБорис');
    await dialog.getByRole('button', { name: 'Добавить', exact: true }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(dialog.getByLabel('Ученики', { exact: true })).toHaveValue('Анна\nБорис');
    await dialog.getByRole('button', { name: 'Добавить', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Карточки доступа', exact: true })).toBeVisible();
    const writes = state.mutations.filter((m) => m.path.endsWith('/seats/batch'));
    expect(writes).toHaveLength(2);
    expect(writes[0]!.body.requestId).toBe(writes[1]!.body.requestId);
    expect(state.students()).toHaveLength(2);
    expect(state.errors).toEqual([]);
  });
  for (const count of [20, 30, 40])
    test(`${count} cards produce ${Math.ceil(count / 20)} A4 pages and decodable QR`, async ({
      page,
    }) => {
      const state = await fixture(page, count);
      await page.goto(`/#/classrooms/${classId}`);
      await page.getByRole('button', { name: 'Карточки доступа', exact: true }).click();
      const cards = page.getByRole('dialog', { name: 'Карточки доступа', exact: true });
      await expect(cards.getByTestId('class-join-qr')).toHaveCount(count);
      await page.emulateMedia({ media: 'print' });
      await page.evaluate(() => document.body.classList.add('student-access-printing'));
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });
      const first = page.locator('.student-access-print-page').first();
      const geometry = await first.evaluate((element) => ({
        width: element.getBoundingClientRect().width,
        height: element.getBoundingClientRect().height,
        cards: [...element.querySelectorAll<HTMLElement>('.student-access-card')].map((card) => ({
          x: card.offsetLeft,
          y: card.offsetTop,
          overflow: card.scrollHeight - card.clientHeight,
        })),
      }));
      expect(geometry.cards).toHaveLength(20);
      expect(geometry.width).toBeLessThanOrEqual((196 * 96) / 25.4 + 1);
      expect(geometry.height).toBeLessThanOrEqual((283 * 96) / 25.4);
      expect(new Set(geometry.cards.map((card) => card.x)).size).toBe(2);
      expect(new Set(geometry.cards.map((card) => card.y)).size).toBe(10);
      expect(geometry.cards.every((card) => card.overflow <= 1)).toBe(true);
      const qrBytes = await page.getByTestId('class-join-qr').first().screenshot();
      const png = PNG.sync.read(qrBytes);
      const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
      expect(decoded?.data).toBe(`${origin}/#/join-class?code=ABC%20DEF%20234`);
      await first.screenshot({ path: `${evidence}/cards-${count}-first-page.png` });
      const pdf = await page.pdf({
        path: `${evidence}/cards-${count}.pdf`,
        preferCSSPageSize: true,
        displayHeaderFooter: false,
      });
      // Chromium writes one uncompressed Page dictionary per output page.
      expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(
        Math.ceil(count / 20),
      );

      await page.emulateMedia({ media: 'screen' });
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await expect(page.locator('body')).not.toHaveClass(/student-access-printing/);
      expect(state.mutations.filter((m) => !m.path.endsWith('/resolve'))).toEqual([]);
      expect(state.errors).toEqual([]);
    });
  for (const width of [1440, 1024, 390, 320])
    test(`compact classroom and settings at ${width}px`, async ({ page }) => {
      const state = await fixture(page, 3);
      await page.route(`**/api/project-distribution/classrooms/${classId}/policy`, (route) =>
        route.fulfill({ json: { publish: true, download: false, comments: false, version: 1 } }),
      );
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/#/classrooms');
      await expect(
        page.locator('.classroom-title-row').getByRole('heading', { name: 'Мои классы' }),
      ).toBeVisible();
      await expect(page.getByLabel('Показатели классов')).toHaveCount(1);
      if (width === 1440) {
        const row = page.getByTestId('classroom-card');
        expect((await row.boundingBox())!.height).toBeLessThanOrEqual(38);
        expect(
          await row.locator('.classroom-row-title').evaluate((e) => getComputedStyle(e).fontSize),
        ).toBe('16px');
      }
      await page.goto(`/#/classrooms/${classId}`);
      await expect(page.getByRole('heading', { name: /7А Робототехника/, level: 1 })).toBeVisible();
      await expect(page.locator('.classroom-roster-index')).toHaveText(['1', '2', '3']);
      await expect(page.getByText('Место ученика', { exact: true })).toHaveCount(0);
      const title = await page.locator('.classroom-nav').evaluate((nav) => {
        const [left, right] = [...nav.querySelectorAll('.classroom-nav-neighbor')].map((button) =>
          button.getBoundingClientRect(),
        );
        const name = nav.querySelector('.classroom-nav-opener .classroom-nav-name')!;
        const box = name.getBoundingClientRect();
        return {
          offset: Math.abs((left!.right + right!.left - box.left - box.right) / 2),
          align: getComputedStyle(name).textAlign,
        };
      });
      expect(title.offset).toBeLessThan(1);
      expect(title.align).toBe('center');
      if (width === 1440)
        expect(
          (await page.locator('.classroom-roster-row').first().boundingBox())!.height,
        ).toBeLessThanOrEqual(38);
      await expect(page.getByText('Безопасный режим для всех', { exact: true })).toHaveCount(0);
      await page.screenshot({ path: `${evidence}/classroom-${width}.png`, fullPage: true });
      if (await page.getByLabel('Раздел класса', { exact: true }).isVisible())
        await page.getByLabel('Раздел класса', { exact: true }).selectOption('settings');
      else await page.getByRole('button', { name: 'Настройки', exact: true }).click();
      const protection = page.getByRole('checkbox', { name: 'Безопасный режим для всех' });
      await expect(protection).toBeVisible();
      await expect(protection).toHaveAccessibleDescription(
        'Защита блокирует публикацию и закрывает общий доступ к уже опубликованным работам. ' +
          'После выключения доступ к этим публикациям не восстанавливается. ' +
          'Личная защита ученика сохраняется.',
      );
      await expect(
        page.getByRole('checkbox', { name: 'Публикация проектов', exact: true }),
      ).toHaveAccessibleDescription(
        /запрещает новые публикации и обновления\. Прежние публикации сохраняются\./,
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await expect(
        page.getByText('Шкала новых оцениваемых заданий', { exact: true }),
      ).toBeVisible();
      const projects = page.getByRole('group', { name: 'Проекты класса', exact: true });
      await projects.getByLabel('Скачивание проектов', { exact: true }).check();
      await projects.getByLabel('Условие доступа · Скачивание проектов').selectOption('rating');
      const limit = projects.getByLabel('Минимальный рейтинг · Скачивание проектов');
      await limit.fill('65');
      const jump = page.getByLabel('Раздел настроек класса', { exact: true });
      for (const [value, name] of [
        ['reminders', 'Напоминания'],
        ['personal', 'Мои оповещения'],
        ['projects', 'Проекты'],
      ] as const) {
        if (await jump.isVisible()) await jump.selectOption(value);
        else
          await page.getByRole('button', { name: 'К разделу «' + name + '»', exact: true }).click();
        await expect(
          page.locator('.class-settings-section[data-section="' + value + '"]'),
        ).toBeFocused();
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
        await expect(jump).toHaveValue(value);
      }
      await expect(limit).toHaveValue('65');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `${evidence}/settings-${width}.png`, fullPage: true });
      if (await page.getByLabel('Раздел класса', { exact: true }).isVisible())
        await page.getByLabel('Раздел класса', { exact: true }).selectOption('requests');
      else await page.getByRole('button', { name: 'Заявки', exact: true }).click();
      await expect(page.getByRole('region', { name: 'Заявки в класс' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Обновить заявки' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect(state.errors).toEqual([]);
    });
  test('authenticated Account follows class QR without StudentSeat login or session replacement', async ({
    page,
  }) => {
    const state = await fixture(page, 0, { account: true });
    await page.goto(`/#/join-class?code=${encodeURIComponent(classCode)}`);
    await expect(
      page.getByRole('heading', { name: 'Присоединиться к классу', exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel('Код ученика', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Отправить заявку', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Заявка отправлена', exact: true }),
    ).toBeVisible();
    expect(state.mutations.map((m) => m.path)).toEqual([
      '/api/class-join/resolve',
      '/api/class-join/account',
    ]);
    expect(state.mutations[1]!.body).toEqual({ code: classCode });
    expect(state.errors).toEqual([]);
  });
  for (const viewerChunkFails of [false, true])
    test(
      viewerChunkFails
        ? 'publication queue requests a page reload after the viewer module fails'
        : 'publication queue requires the exact saved review artifact before deciding on a phone',
      async ({ page }) => {
        const state = await fixture(page, 2);
        const queuePath = `/api/project-distribution/classrooms/${classId}/publication-requests`;
        const requestId = '65595527-08cd-46d7-a028-ba6df4f80a18';
        const metadata = {
          title: 'Учебный макет',
          description: null,
          tags: [],
          license: 'reserved',
        };
        const entry = {
          requestId,
          state: 'waiting_teacher',
          sourceRevision: 2,
          moduleKey: 'three-d',
          metadata,
        };
        const box = createThreeDNode('box', 'review-box');
        const node = Object.fromEntries(
          PUBLIC_THREE_D_NODE_FIELDS.map((field) => [field, box[field]]),
        );
        let requests = 0;
        let artifactReads = 0;
        const decisions: unknown[] = [];
        if (viewerChunkFails) {
          await page.route('**/assets/PublicThreeDViewer-*.js', (route) => route.abort());
        }
        await page.route(`**${queuePath}?*`, (route) => {
          requests++;
          return route.fulfill({
            json: {
              items: decisions.length ? [] : [entry, { ...entry, state: 'waiting_platform' }],
            },
          });
        });
        await page.route(`**${queuePath}/${requestId}/artifact`, (route) => {
          artifactReads++;
          return route.fulfill({
            json: {
              requestId,
              sourceRevision: 2,
              artifact: {
                schemaVersion: 4,
                status: 'display',
                viewerFamily: 'three-d',
                nodes: [node],
                units: 'mm',
                provenance: {
                  publicationId: requestId,
                  revisionNumber: !viewerChunkFails && artifactReads === 1 ? 1 : 2,
                },
                capabilities: { readOnly: true, interactive: true, download: false },
              },
            },
          });
        });
        await page.route(`**${queuePath}/${requestId}/decision`, (route) => {
          decisions.push(route.request().postDataJSON());
          return route.fulfill({ json: { ...entry, state: 'rejected' } });
        });
        await page.setViewportSize({ width: 320, height: 844 });
        await page.goto(`/#/classrooms/${classId}`);
        await page.getByLabel('Раздел класса', { exact: true }).selectOption('projects');
        const queue = page.getByRole('region', { name: 'Заявки на публикацию' });
        await expect(queue.locator('summary')).toBeVisible();
        expect(requests).toBe(0);
        await queue.locator('summary').click();
        await expect(queue.getByRole('listitem')).toHaveCount(1);
        await queue.getByRole('button', { name: 'Проверить' }).click();
        const dialog = page.getByRole('dialog', { name: 'Проверка публикации' });
        const approve = dialog.getByRole('button', { name: 'Одобрить' });
        const reject = dialog.getByRole('button', { name: 'Отклонить' });
        if (viewerChunkFails) {
          await expect(dialog.getByRole('alert')).toContainText('Не удалось загрузить просмотрщик');
          await expect(dialog.getByRole('button', { name: 'Обновить страницу' })).toBeEnabled();
          await expect(dialog.getByRole('button', { name: 'Повторить просмотр' })).toHaveCount(0);
          await expect(approve).toBeDisabled();
          await expect(reject).toBeDisabled();
          expect(artifactReads).toBe(1);
          expect(decisions).toEqual([]);
          return;
        }
        await expect(dialog.getByRole('alert')).toContainText('Сохранённая работа недоступна');
        await expect(approve).toBeDisabled();
        await expect(reject).toBeDisabled();
        await expect(dialog.locator('summary')).toHaveText('Обложка автора');
        expect(decisions).toEqual([]);
        await dialog.getByRole('button', { name: 'Повторить просмотр' }).click();
        await expect(dialog.getByTestId('public-three-d-viewer')).toHaveAttribute(
          'data-ready',
          'true',
        );
        await expect(reject).toBeEnabled();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await reject.click();
        await expect(dialog).toHaveCount(0);
        await expect(queue.getByText('Заявка отклонена.')).toBeVisible();
        await expect(queue.getByText('Заявок на проверку нет.')).toBeVisible();
        await expect(queue.locator('summary')).toBeFocused();
        expect(decisions).toEqual([{ approve: false }]);
        expect(state.errors).toEqual([]);
      },
    );
  for (const moduleKey of ['electronics', 'robotics'] as const)
    test(`publication queue loads the exact saved ${moduleKey} viewer`, async ({ page }) => {
      const state = await fixture(page, 2);
      const base = `/api/project-distribution/classrooms/${classId}/publication-requests`;
      const requestId = '65595527-08cd-46d7-a028-ba6df4f80a19';
      const metadata = {
        title: 'Работа на проверке',
        description: null,
        tags: [],
        license: 'reserved',
      };
      const entry = { requestId, state: 'waiting_teacher', sourceRevision: 6, moduleKey, metadata };
      const identity = {
        provenance: { publicationId: requestId, revisionNumber: 6 },
        capabilities: { readOnly: true, interactive: true, download: false },
      };
      const robot = createInitialRoboticsProject();
      const { schemaVersion, components, connections, simulation, annotations } = robot.circuit;
      const values =
        moduleKey === 'electronics'
          ? {
              schemaVersion: 3,
              viewerFamily: 'electronics',
              status: 'simulation',
              components: [
                { id: 'resistor', kind: 'resistor', value: 220, position: { x: 20, y: 20 } },
              ],
              connections: [],
              solverIterations: 16,
            }
          : {
              schemaVersion: 7,
              viewerFamily: 'robotics',
              status: 'simulation',
              robotVersion: robot.schemaVersion,
              world: robot.world,
              circuit: { schemaVersion, components, connections, simulation, annotations },
            };
      let releaseArtifact!: () => void;
      const pendingArtifact = new Promise<void>((resolve) => {
        releaseArtifact = resolve;
      });
      await page.route(`**${base}?*`, (route) => route.fulfill({ json: { items: [entry] } }));
      await page.route(`**${base}/${requestId}/artifact`, async (route) => {
        await pendingArtifact;
        await route.fulfill({
          json: {
            requestId,
            sourceRevision: 6,
            artifact: { ...identity, ...values },
          },
        });
      });
      const width = moduleKey === 'electronics' ? 1440 : 390;
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/#/classrooms/${classId}`);
      if (width === 1440) {
        await page
          .getByRole('navigation', { name: 'Разделы класса' })
          .getByRole('button', { name: 'Проекты', exact: true })
          .click();
      } else {
        await page.getByLabel('Раздел класса', { exact: true }).selectOption('projects');
      }
      const queue = page.getByRole('region', { name: 'Заявки на публикацию' });
      await queue.locator('summary').click();
      await queue.getByRole('button', { name: 'Проверить' }).click();
      const dialog = page.getByRole('dialog', { name: 'Проверка публикации' });
      const approve = dialog.getByRole('button', { name: 'Одобрить' });
      await expect(approve).toBeDisabled();
      releaseArtifact();
      const viewer = dialog.getByTestId(
        moduleKey === 'electronics' ? 'public-electronics-start' : 'classroom-robotics-start',
      );
      await expect(viewer).toBeEnabled();
      if (moduleKey === 'electronics') {
        await expect(viewer).toHaveAccessibleName('Остановить');
        await expect(dialog.getByTestId('public-electronics-reset')).toBeEnabled();
        await expect
          .poll(() => page.workers().filter((w) => w.url().includes('simulation.worker')).length)
          .toBe(1);
      }
      await expect(approve).toBeEnabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect(state.errors).toEqual([]);
    });
});

test.describe('Access-card QR raster regression', () => {
  const samples = [
    { portal: origin, code: '3HS FND GXZ' },
    { portal: origin, code: 'ABC DEF 234' },
    { portal: 'https://demo.asa.test', code: 'ZZZ ZZZ ZZZ' },
    {
      portal: 'https://classroom-really-long-installation-name.example.org',
      code: '3HS FND GXZ',
    },
  ];
  for (const deviceScaleFactor of [1, 2]) {
    for (const { portal, code } of samples) {
      test(`shipping QR decodes ${portal} / ${code} at DPR ${deviceScaleFactor}`, async ({
        browser,
      }) => {
        const context = await browser.newContext({
          viewport: { width: 1440, height: 900 },
          deviceScaleFactor,
        });
        try {
          const page = await context.newPage();
          const state = await fixture(page, 20, { origin: portal, classCode: code });
          await page.goto(`${portal}/#/classrooms/${classId}`);
          await page.getByRole('button', { name: 'Карточки доступа', exact: true }).click();
          const squares = page.getByTestId('class-join-qr');
          await expect(squares).toHaveCount(20);
          const square = squares.first();
          const payload = `${portal}/#/join-class?code=${encodeURIComponent(code)}`;
          for (const width of [1440, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            const geometry = await square.evaluate((svg: SVGSVGElement) => {
              const card = svg.closest('.student-access-card')!;
              const bounds = svg.getBoundingClientRect();
              const cardBounds = card.getBoundingClientRect();
              const dark = svg.querySelector('path')!.getBBox();
              const modules = svg.viewBox.baseVal.width;
              return {
                modules,
                quietMargins: [
                  dark.x,
                  dark.y,
                  modules - dark.x - dark.width,
                  modules - dark.y - dark.height,
                ],
                width: bounds.width,
                height: bounds.height,
                inside: bounds.left >= cardBounds.left && bounds.right <= cardBounds.right,
                overflow: card.scrollWidth - card.clientWidth,
                documentOverflow: document.documentElement.scrollWidth - innerWidth,
              };
            });
            // Decode the unscaled shipping SVG screenshot, never an encoder-side raster.
            const png = PNG.sync.read(await square.screenshot());
            expect(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data).toBe(
              payload,
            );
            expect(geometry.width).toBe(geometry.modules * 2);
            expect(geometry.height).toBe(geometry.width);
            expect(geometry.quietMargins).toEqual([4, 4, 4, 4]);
            expect(geometry.inside).toBe(true);
            expect(geometry.overflow).toBeLessThanOrEqual(1);
            expect(geometry.documentOverflow).toBeLessThanOrEqual(1);
            let nonMonochrome = 0;
            let darkQuietZone = 0;
            // Fractional element positions can add one cropped pixel at the boundary.
            const quiet = 4 * 2 * deviceScaleFactor - 1;
            for (let y = 0; y < png.height; y++) {
              for (let x = 0; x < png.width; x++) {
                const index = (y * png.width + x) * 4;
                const value = png.data[index]!;
                if (
                  ![0, 255].includes(value) ||
                  png.data[index + 1] !== value ||
                  png.data[index + 2] !== value ||
                  png.data[index + 3] !== 255
                )
                  nonMonochrome++;
                if (
                  (x < quiet || y < quiet || x >= png.width - quiet || y >= png.height - quiet) &&
                  value !== 255
                )
                  darkQuietZone++;
              }
            }
            expect(nonMonochrome).toBe(0);
            expect(darkQuietZone).toBe(0);
          }
          const vector = await square.evaluate((svg) => svg.innerHTML);
          await page.emulateMedia({ media: 'print' });
          await page.evaluate(() => document.body.classList.add('student-access-printing'));
          const print = await square.evaluate((svg) => {
            const card = svg.closest('.student-access-card')!;
            const bounds = svg.getBoundingClientRect();
            return {
              width: bounds.width,
              height: bounds.height,
              cardHeight: card.getBoundingClientRect().height,
              longSite: card.classList.contains('is-long-site'),
              count: card
                .closest('.student-access-print-page')!
                .querySelectorAll('.student-access-card').length,
              rect: svg.querySelector('rect')!.getAttribute('fill'),
              path: svg.querySelector('path')!.getAttribute('fill'),
              vector: svg.innerHTML,
            };
          });
          expect(print.width).toBeCloseTo(((print.longSite ? 16 : 20) * 96) / 25.4, 1);
          expect(print.height).toBeCloseTo(print.width, 1);
          expect(print.cardHeight).toBeCloseTo((27 * 96) / 25.4, 1);
          expect(print.count).toBe(20);
          expect(print.rect).toBe('#ffffff');
          expect(print.path).toBe('#000000');
          expect(print.vector).toBe(vector);
          expect(state.mutations).toEqual([]);
          expect(state.errors).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  }
});

test.describe('Printed access-card composition', () => {
  const output = 'reports/playwright/settings-ui/card-composition';
  const demoOrigin = 'https://demo.asa.test';
  test('brand and class occupy opposite corners; name is centered above aligned codes', async ({
    browser,
  }) => {
    mkdirSync(output, { recursive: true });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 3,
    });
    try {
      const page = await context.newPage();
      const state = await fixture(page, 20, { origin: demoOrigin });
      await page.goto(`${demoOrigin}/#/classrooms/${classId}`);
      await page.getByRole('button', { name: 'Карточки доступа', exact: true }).click();
      await expect(page.getByTestId('class-join-qr')).toHaveCount(20);
      await page.emulateMedia({ media: 'print' });
      await page.evaluate(() => document.body.classList.add('student-access-printing'));
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });
      const card = page.locator('.student-access-card').first();
      const result = await card.evaluate((element) => {
        const box = (selector: string) =>
          element.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
        const main = box('.student-access-card-copy');
        const name = box('h3');
        const identity = box('.student-access-identity');
        const brand = box('.student-access-brand');
        const group = box('.student-access-class');
        const codes = box('.student-access-codes');
        const labels = [...element.querySelectorAll('.student-access-codes span')].map(
          (el) => el.getBoundingClientRect().top,
        );
        return {
          nameCenterError: Math.abs((name.left + name.right - main.left - main.right) / 2),
          identityCenterError: Math.abs(
            (identity.left + identity.right - main.left - main.right) / 2,
          ),
          nameBelowHeader: name.top >= Math.max(brand.bottom, group.bottom),
          nameAboveCodes: name.bottom <= codes.top,
          brandLeftOfClass: brand.right < group.left,
          labelsAligned: Math.abs(labels[0]! - labels[1]!) <= 1,
          nameFont: parseFloat(getComputedStyle(element.querySelector('h3')!).fontSize),
          studentCodeFont: parseFloat(
            getComputedStyle(element.querySelector('.student-access-student-code code')!).fontSize,
          ),
          classCodeFont: parseFloat(
            getComputedStyle(element.querySelector('.student-access-codes code')!).fontSize,
          ),
          labelFont: parseFloat(
            getComputedStyle(element.querySelector('.student-access-codes span')!).fontSize,
          ),
        };
      });
      expect(result.nameCenterError).toBeLessThanOrEqual(1);
      expect(result.identityCenterError).toBeLessThanOrEqual(1);
      expect(result.nameBelowHeader).toBe(true);
      expect(result.nameAboveCodes).toBe(true);
      expect(result.brandLeftOfClass).toBe(true);
      expect(result.labelsAligned).toBe(true);
      expect(result.nameFont).toBeGreaterThanOrEqual(18.6);
      expect(result.studentCodeFont).toBeGreaterThanOrEqual(25.3);
      expect(result.classCodeFont).toBeGreaterThanOrEqual(16);
      expect(result.labelFont).toBeGreaterThanOrEqual(10.6);
      const png = PNG.sync.read(await card.getByTestId('class-join-qr').screenshot());
      expect(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data).toBe(
        `${demoOrigin}/#/join-class?code=ABC%20DEF%20234`,
      );
      await card.screenshot({ path: `${output}/card-detail.png` });
      await page
        .locator('.student-access-print-page')
        .first()
        .screenshot({ path: `${output}/sheet-20.png` });
      const pdf = await page.pdf({
        path: `${output}/cards-20.pdf`,
        preferCSSPageSize: true,
        displayHeaderFooter: false,
      });
      expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
      writeFileSync(`${output}/geometry.json`, JSON.stringify(result, null, 2));
      expect(state.errors).toEqual([]);
      expect(state.mutations.filter((mutation) => !mutation.path.endsWith('/resolve'))).toEqual([]);
    } finally {
      await context.close();
    }
  });

  for (const longSite of [false, true]) {
    test(`long names and class remain complete, ${longSite ? 'long' : 'regular'} site`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        deviceScaleFactor: 3,
      });
      const page = await context.newPage();
      try {
        mkdirSync(output, { recursive: true });
        const portal = longSite
          ? 'https://classroom-really-long-installation-name.example.org'
          : demoOrigin;
        const state = await fixture(page, 20, {
          origin: portal,
          classroomTitle: '7А — Очень длинное название синтетического класса для проверки печати',
        });
        state.students()[0]!.displayLabel =
          'Александра Очень-Длинная-Фамилия-Составная Для Проверки Карточки';
        state.students()[1]!.displayLabel = 'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW';
        state.students()[2]!.studentCode = 'Ab123456';
        await page.goto(`${portal}/#/classrooms/${classId}`);
        await page.getByRole('button', { name: 'Карточки доступа', exact: true }).click();
        await expect(page.getByTestId('class-join-qr')).toHaveCount(20);
        await page.emulateMedia({ media: 'print' });
        await page.evaluate(() => document.body.classList.add('student-access-printing'));
        await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        });
        const problems = await page.locator('.student-access-card').evaluateAll((cards) => {
          return cards.flatMap((card, index) => {
            const bounds = card.getBoundingClientRect();
            const codes = card.querySelector('.student-access-codes')!.getBoundingClientRect();
            const header = card.querySelector('.student-access-topline')!.getBoundingClientRect();
            const name = card.querySelector('h3')!.getBoundingClientRect();
            const defects: string[] = [];
            if (name.top < header.bottom - 1 || name.bottom > codes.top + 1)
              defects.push(
                `${index}: identity overlaps: top=${name.top}/${header.bottom} bottom=${name.bottom}/${codes.top}`,
              );
            for (const selector of [
              '.student-access-brand',
              '.student-access-class',
              'h3',
              '.student-access-codes',
              '.student-access-site',
              '.class-qr',
              '.student-access-student-code code',
            ]) {
              const el = card.querySelector<HTMLElement>(selector)!;
              const rect = el.getBoundingClientRect();
              if (
                rect.left < bounds.left - 1 ||
                rect.right > bounds.right + 1 ||
                rect.top < bounds.top - 1 ||
                rect.bottom > bounds.bottom + 1
              )
                defects.push(`${index}: ${selector} outside ticket`);
              if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
                defects.push(
                  `${index}: ${selector} clipped: width=${el.scrollWidth}/${el.clientWidth}; height=${el.scrollHeight}/${el.clientHeight}`,
                );
            }
            return defects;
          });
        });
        await page
          .locator('.student-access-card')
          .first()
          .screenshot({ path: `${output}/long-${longSite ? 'site' : 'name'}.png` });
        expect(problems).toEqual([]);
        const png = PNG.sync.read(await page.getByTestId('class-join-qr').first().screenshot());
        expect(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data).toBe(
          `${portal}/#/join-class?code=ABC%20DEF%20234`,
        );
        expect(state.errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  for (const width of [320, 390, 768]) {
    test(`access-card dialog has no clipped codes at ${width}px`, async ({ page }) => {
      const state = await fixture(page, 2);
      state.students()[0]!.studentCode = 'Ab123456';
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/#/classrooms/${classId}`);
      await page.getByRole('button', { name: 'Карточки доступа', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Карточки доступа', exact: true });
      await expect(dialog).toBeVisible();
      const overflows = await dialog
        .locator('.student-access-card')
        .evaluateAll((cards) =>
          cards.flatMap((card) =>
            [...card.querySelectorAll<HTMLElement>('code,h3,.student-access-class')]
              .filter((el) => el.scrollWidth > el.clientWidth + 1)
              .map((el) => el.textContent),
          ),
        );
      expect(overflows).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect(state.errors).toEqual([]);
    });
  }
});

test.describe('Owner mobile classroom: usable register', () => {
  const output = 'reports/playwright/classroom-mobile-20261009';
  test.beforeAll(() => mkdirSync(output, { recursive: true }));
  for (const width of [320, 360, 390, 430, 768, 1024, 1440]) {
    test(`30 learners: compact rows, complete controls and search at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const state = await fixture(page, 30);
      await page.goto(`/#/classrooms/${classId}`);
      await expect(page.locator('.classroom-roster-row')).toHaveCount(30);
      await page.evaluate(() => document.fonts.ready);
      const geometry = await page.evaluate(() => {
        const rows = [...document.querySelectorAll<HTMLElement>('.classroom-roster-row')];
        const bounds = rows.map((row) => row.getBoundingClientRect().toJSON());
        const controls = [
          ...document.querySelectorAll<HTMLElement>('.classroom-roster-actions > button'),
        ].map((node) => node.getBoundingClientRect().toJSON());
        const main = document.querySelector<HTMLElement>('.classroom-owner-workspace')!;
        return {
          width: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          mainWidth: main.clientWidth,
          mainScrollWidth: main.scrollWidth,
          firstRow: bounds[0],
          maxRowHeight: Math.max(...bounds.map((row) => row.height)),
          visibleRows: bounds.filter((row) => row.bottom <= innerHeight && row.top >= 0).length,
          controls,
          cells: [...rows[0]!.querySelectorAll<HTMLElement>('*')].map((cell) => {
            const style = getComputedStyle(cell);
            const rect = cell.getBoundingClientRect();
            return {
              class: cell.className,
              text: cell.textContent?.slice(0, 70),
              width: rect.width,
              height: rect.height,
              x: rect.x,
              y: rect.y,
              display: style.display,
              columns: style.gridTemplateColumns,
              row: style.gridRow,
              column: style.gridColumn,
              minWidth: style.minWidth,
            };
          }),
          nameSize: getComputedStyle(rows[0]!.querySelector('.classroom-student-name')!).fontSize,
          statisticsHeight: document.querySelector('.classroom-metrics')!.getBoundingClientRect()
            .height,
        };
      });
      writeFileSync(`${output}/geometry-${width}.json`, JSON.stringify(geometry, null, 2));
      await page.screenshot({ path: `${output}/classroom-${width}.png` });
      expect(geometry.documentWidth).toBeLessThanOrEqual(width);
      expect(geometry.mainScrollWidth).toBeLessThanOrEqual(geometry.mainWidth + 1);
      expect(geometry.nameSize).toBe('16px');
      if (width <= 600) {
        const protection = page
          .locator('.classroom-roster-row')
          .first()
          .locator('.classroom-seat-safe');
        const label = protection.locator('.classroom-seat-safe-name');
        await expect(label).toHaveText('Защита');
        const labelMetrics = await label.evaluate((element) => ({
          width: element.getBoundingClientRect().width,
          scrollWidth: element.scrollWidth,
          height: element.getBoundingClientRect().height,
          lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
        }));
        expect(labelMetrics.scrollWidth).toBeLessThanOrEqual(labelMetrics.width + 1);
        expect(labelMetrics.height).toBeLessThanOrEqual(labelMetrics.lineHeight + 1);
        const target = await protection.locator('input').boundingBox();
        expect(target!.width).toBeGreaterThanOrEqual(44);
        expect(target!.height).toBeGreaterThanOrEqual(44);
      }
      if (width <= 1100) {
        expect(geometry.maxRowHeight).toBeLessThanOrEqual(110);
        expect(geometry.firstRow.top).toBeLessThanOrEqual(560);
        expect(geometry.statisticsHeight).toBeLessThanOrEqual(110);
        expect(geometry.visibleRows).toBeGreaterThanOrEqual(4);
        expect(
          Math.max(...geometry.controls.map((c) => c.y)) -
            Math.min(...geometry.controls.map((c) => c.y)),
        ).toBeLessThan(1);
        for (const control of geometry.controls) {
          expect(control.height).toBeGreaterThanOrEqual(44);
          expect(control.width).toBeGreaterThanOrEqual(44);
        }
        const sections = page.getByLabel('Раздел класса', { exact: true });
        if (!(await sections.isVisible()))
          await expect(page.getByRole('navigation', { name: 'Разделы класса' })).toBeVisible();
        await expect(
          page.getByLabel('Раздел класса', { exact: true }).locator('option'),
        ).toHaveCount(8);
        await expect(
          page.getByLabel('Сортировка учащихся', { exact: true }).locator('option'),
        ).toHaveCount(14);
        expect(
          await page
            .getByLabel('Сортировка учащихся', { exact: true })
            .locator('option')
            .evaluateAll((options) =>
              options.map((node) => (node as HTMLOptionElement).value).sort(),
            ),
        ).toEqual([
          'active:asc',
          'active:desc',
          'awaiting:asc',
          'awaiting:desc',
          'name:asc',
          'name:desc',
          'rating:asc',
          'rating:desc',
          'safe:asc',
          'safe:desc',
          'submitted:asc',
          'submitted:desc',
          'works:asc',
          'works:desc',
        ]);
      } else {
        expect(geometry.maxRowHeight).toBeLessThanOrEqual(40);
        await expect(page.getByRole('navigation', { name: 'Разделы класса' })).toBeVisible();
      }
      await page.getByRole('searchbox', { name: 'Поиск учащихся' }).fill('Ученик 03');
      await expect(page.locator('.classroom-roster-row')).toHaveCount(1);
      await expect(page.locator('.classroom-roster-index')).toHaveText(['1']);
      await page.getByRole('searchbox', { name: 'Поиск учащихся' }).fill('Несуществующий учащийся');
      await expect(
        page.getByRole('status').filter({ hasText: 'Учащиеся не найдены' }),
      ).toBeVisible();
      await page.getByRole('searchbox', { name: 'Поиск учащихся' }).clear();
      await expect(page.locator('.classroom-roster-row')).toHaveCount(30);
      expect(state.errors).toEqual([]);
      expect(state.mutations).toEqual([]);
    });
  }
  test('teacher sees whole-class places independently of row numbers, search and ties', async ({
    page,
  }) => {
    const state = await fixture(page, 5);
    let tied = false;
    await page.route(`**/api/classrooms/${classId}/participants`, (route) =>
      route.fulfill({
        json: {
          settings: { periodDays: 30, revision: 1, factors: { projects: true } },
          items: [
            { seatId: seat(0).id, rank: 4, score: 2 },
            { seatId: seat(1).id, rank: 3, score: 77.25 },
            { seatId: seat(2).id, rank: 1, score: 100 },
            { seatId: seat(3).id, rank: tied ? 1 : 2, score: tied ? 100 : 98.75 },
            { seatId: seat(4).id, rank: 5, score: 0 },
          ].map((item) => ({
            ...item,
            totalWorks: 3,
            archivedWorks: 0,
            avatarUrl: null,
            role: 'student',
          })),
        },
      }),
    );
    await page.goto(`/#/classrooms/${classId}`);
    const medals = page.locator('.participant-rating-medal');
    const bronze = page.getByLabel('Рейтинг: Ученик 02').getByRole('img', {
      name: '3-е место в классе за 30 дней.',
      exact: true,
    });
    await expect(medals).toHaveText(['3', '1', '2']);
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(bronze).toBeVisible();
      expect(
        await medals.evaluateAll(
          (list) =>
            list.every((el) => {
              const medal = el.getBoundingClientRect();
              const score = el.previousElementSibling!.getBoundingClientRect();
              return (
                medal.width > 0 &&
                medal.left >= score.right &&
                medal.right <= innerWidth &&
                medal.top < score.bottom &&
                medal.bottom > score.top
              );
            }) && document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
    await page.getByLabel('Сортировка учащихся', { exact: true }).selectOption('rating:desc');
    await expect(medals).toHaveText(['1', '2', '3']);
    const search = page.getByRole('searchbox', { name: 'Поиск учащихся' });
    await search.fill('Ученик 02');
    await expect(page.locator('.classroom-roster-index')).toHaveText(['1']);
    await expect(bronze).toBeVisible();
    await search.fill('Ученик 01');
    await expect(medals).toHaveCount(0);
    await search.clear();
    tied = true;
    await page.reload();
    await expect(medals).toHaveCount(3);
    await expect(
      page.getByRole('img', { name: /1-е место в классе за 30 дней. Место делят/ }),
    ).toHaveCount(2);
    await expect(page.locator('.participant-rating-medal-2')).toHaveCount(0);
    await expect(bronze).toBeVisible();
    expect(state.errors).toEqual([]);
    expect(state.mutations).toEqual([]);
  });
  test('phone sorting, numbering and selected section survive viewport changes', async ({
    page,
  }) => {
    const state = await fixture(page, 6);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/#/classrooms/${classId}`);
    const sort = page.getByLabel('Сортировка учащихся', { exact: true });
    await sort.selectOption('name:desc');
    await expect(page.locator('.classroom-student-name strong')).toHaveText([
      'Ученик 06',
      'Ученик 05',
      'Ученик 04',
      'Ученик 03',
      'Ученик 02',
      'Ученик 01',
    ]);
    await expect(page.locator('.classroom-roster-index')).toHaveText([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
    ]);
    await sort.selectOption('submitted:desc');
    await expect(page.locator('.classroom-roster-done')).toHaveText([
      '2/3',
      '2/3',
      '1/3',
      '1/3',
      '0/3',
      '0/3',
    ]);
    await page.getByLabel('Раздел класса', { exact: true }).selectOption('settings');
    await expect(
      page.getByRole('heading', { name: 'Настройки класса', exact: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole('button', { name: 'Настройки', exact: true })).toHaveClass(
      'active',
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByLabel('Раздел класса', { exact: true })).toHaveValue('settings');
    await page.getByLabel('Раздел класса', { exact: true }).selectOption('requests');
    await expect(page.getByRole('button', { name: 'Обновить заявки', exact: true })).toBeVisible();
    expect(state.errors).toEqual([]);
    expect(state.mutations).toEqual([]);
  });
  test('phone safe-mode control calls the existing API and reflects the returned student', async ({
    page,
  }) => {
    const state = await fixture(page, 2);
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto(`/#/classrooms/${classId}`);
    const control = page.getByRole('checkbox', {
      name: 'Безопасный режим: Ученик 01',
      exact: true,
    });
    await expect(control).toBeChecked();
    await control.click();
    await expect(control).not.toBeChecked();
    await control.click();
    await expect(control).toBeChecked();
    expect(state.mutations).toHaveLength(2);
    expect(state.mutations.every((mutation) => mutation.path.endsWith('/seats/seat-0'))).toBe(true);
    expect(state.errors).toEqual([]);
  });
  test('long learner names remain readable and row actions remain on screen', async ({ page }) => {
    const state = await fixture(page, 3, {
      classroomTitle: '7А — Робототехника и исследовательские проекты',
    });
    state.students()[0]!.displayLabel = 'Александра Иванова-Петрова';
    state.students()[1]!.displayLabel = 'Константин Александрович Очень-Длинная-Фамилия';
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto(`/#/classrooms/${classId}`);
    await expect(page.locator('.classroom-roster-row')).toHaveCount(3);
    await page.evaluate(() => document.fonts.ready);
    const problems = await page.locator('.classroom-roster-row').evaluateAll((rows) =>
      rows.flatMap((row) => {
        const bounds = row.getBoundingClientRect();
        return [
          ...row.querySelectorAll<HTMLElement>(
            '.classroom-student-name strong,.classroom-row-menu > summary,.classroom-login-handle',
          ),
        ].flatMap((element) => {
          const rect = element.getBoundingClientRect();
          return rect.left < bounds.left - 1 ||
            rect.right > bounds.right + 1 ||
            element.scrollWidth > element.clientWidth + 1
            ? [element.className || element.tagName]
            : [];
        });
      }),
    );
    expect(problems).toEqual([]);
    await page.screenshot({ path: `${output}/classroom-long-names-320.png` });
    expect(state.errors).toEqual([]);
  });
  test('denied clipboard has a visible explanation rather than an unhandled failure', async ({
    page,
  }) => {
    const state = await fixture(page, 1);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/#/classrooms/${classId}`);
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new Error('denied');
          },
        },
      }),
    );
    await page.locator('.classroom-login-handle').click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Не удалось скопировать код' }),
    ).toBeVisible();
    expect(state.errors).toEqual([]);
  });
});

test.describe('Mobile classroom navigation and restrictions', () => {
  test('single header keeps all global actions and a working drawer', async ({ page }) => {
    const state = await fixture(page, 3);
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto(`/#/classrooms/${classId}`);
    await expect(page.locator('.classroom-roster-row')).toHaveCount(3);
    const header = page.locator('.portal-header');
    expect((await header.boundingBox())!.height).toBe(56);
    const globalLinks = header.locator('.portal-global-nav a');
    const expectedLinks = [
      ['Проекты', '/#/explore'],
      ['Знания', '/#/knowledge'],
      ['ИИ', '/#/ai'],
    ] as const;
    await expect(globalLinks).toHaveCount(expectedLinks.length);
    for (const [index, [name, href]] of expectedLinks.entries()) {
      await expect(globalLinks.nth(index)).toHaveAccessibleName(name);
      await expect(globalLinks.nth(index)).toHaveAttribute('href', href);
    }
    const controls = header.locator(
      '.portal-menu-toggle,.portal-global-nav a,.portal-quick-create > summary,.portal-account > summary',
    );
    await expect(controls).toHaveCount(6);
    for (const control of await controls.all()) {
      await expect(control).toBeVisible();
      const box = (await control.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
    }
    await page.getByRole('button', { name: 'Открыть меню', exact: true }).click();
    await expect(page.locator('.portal-sidebar.mobile-open')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.portal-sidebar.mobile-open')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Открыть меню', exact: true })).toBeFocused();
    expect(state.errors).toEqual([]);
  });
  test('archived class retains disabled mutation controls on a small phone', async ({ page }) => {
    const state = await fixture(page, 2, { status: 'archived' });
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto(`/#/classrooms/${classId}`);
    await expect(
      page.getByRole('button', { name: 'Добавить ученика', exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole('button', { name: 'Добавить списком', exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole('checkbox', { name: 'Безопасный режим: Ученик 01', exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole('button', { name: 'Вернуть из архива', exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
    expect(state.mutations).toEqual([]);
  });
  test('pending reviews remain visible without colliding with code or safety control', async ({
    page,
  }) => {
    const state = await fixture(page, 2);
    state.students()[0]!.awaitingReview = 15;
    state.students()[0]!.assignedCount = 30;
    state.students()[0]!.submittedCount = 15;
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto(`/#/classrooms/${classId}`);
    const row = page.locator('.classroom-roster-row').first();
    await expect(row.locator('.classroom-roster-progress')).toContainText('Ждут: 15');
    const boxes = await row
      .locator('.classroom-row-details')
      .evaluate((element) =>
        ['.classroom-login-handle', '.classroom-roster-progress', '.classroom-seat-safe'].map(
          (selector) => element.querySelector(selector)!.getBoundingClientRect().toJSON(),
        ),
      );
    expect(boxes[0]!.right).toBeLessThanOrEqual(boxes[1]!.left);
    expect(boxes[1]!.right).toBeLessThanOrEqual(boxes[2]!.left);
    expect(boxes[2]!.right).toBeLessThanOrEqual(320);
    expect(state.errors).toEqual([]);
  });
});

test('Account-only access card keeps full name, class and instruction inside its physical ticket', async ({
  page,
}) => {
  await fixture(page, 1, { classroomTitle: 'Класс для проверки списка и заявок' });
  const name = 'Александра Константиновна Иванова-Петрова — участник через аккаунт';
  await page.route('**/api/classrooms/' + classId + '/roster', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            ...seat(0, name),
            loginMethod: 'account',
            studentCode: null,
            loginHandle: null,
          },
        ],
      },
    }),
  );
  await page.goto('/#/classrooms/' + classId);
  await page.getByRole('button', { name: 'Карточки доступа', exact: true }).click();
  await expect(page.getByTestId('class-join-qr')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => document.body.classList.add('student-access-printing'));
  const card = page.locator('.student-access-print-sheet .is-account-entry');
  await expect(card).toContainText(name);
  await expect(card).toContainText('Войдите в ASA Lab → Моё обучение.');
  const geometry = await card.evaluate((node) => {
    const bounds = node.getBoundingClientRect();
    const selectors = [
      '.student-access-topline',
      '.student-access-identity',
      '.student-access-codes',
    ];
    const zones = selectors.map((selector) => {
      const element = node.querySelector(selector)!;
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().toJSON();
    });
    return {
      height: bounds.height,
      overflowX: node.scrollWidth - node.clientWidth,
      overflowY: node.scrollHeight - node.clientHeight,
      zones: zones.map((r) => ({ top: r.top - bounds.top, bottom: r.bottom - bounds.top })),
      text: node.textContent,
    };
  });
  writeFileSync(
    test.info().outputPath('account-print-geometry.json'),
    JSON.stringify(geometry, null, 2),
  );
  expect(geometry.overflowX).toBeLessThanOrEqual(1);
  expect(geometry.overflowY).toBeLessThanOrEqual(1);
  for (let i = 0; i < geometry.zones.length; i++) {
    expect(geometry.zones[i]!.bottom).toBeLessThanOrEqual(geometry.height + 1);
    if (i > 0)
      expect(geometry.zones[i]!.top).toBeGreaterThanOrEqual(geometry.zones[i - 1]!.bottom - 1);
  }
  await page.pdf({
    path: test.info().outputPath('account-card-a4.pdf'),
    format: 'A4',
    preferCSSPageSize: true,
    printBackground: true,
  });
});

test('dated journal keeps the first pupil visible on a phone without shrinking text', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page, 3);
  await page.route('**/api/classrooms/' + classId + '/journal?*', (route) =>
    route.fulfill({
      json: {
        status: 'active',
        timeZone: 'Europe/Moscow',
        scale: { preset: 'five', version: 1 },
        offset: 0,
        nextOffset: null,
        range: {
          from: '2026-10-01',
          to: '2026-10-31',
          today: '2026-10-09',
          timeZone: 'Europe/Moscow',
        },
        students: state
          .students()
          .map((s) => ({ id: s.id, name: s.displayLabel, status: s.status })),
        columns: Array.from({ length: 6 }, (_, i) => ({
          id: 'column-' + i,
          date: '2026-10-' + String(i + 1).padStart(2, '0'),
          category: 'Работа на уроке',
          preset: 'five',
          scaleVersion: 1,
        })),
        grades: [],
      },
    }),
  );
  await page.goto('/#/classrooms/' + classId);
  await page.getByLabel('Раздел класса', { exact: true }).selectOption('gradebook');
  const table = page.getByRole('region', { name: 'Таблица оценок по датам', exact: true });
  await expect(table.getByRole('rowheader').first()).toBeVisible();
  const geometry = await table.evaluate((element) => ({
    width: innerWidth,
    document: document.documentElement.scrollWidth,
    tableTop: element.getBoundingClientRect().top,
    firstRowBottom: element.querySelector('tbody tr')!.getBoundingClientRect().bottom,
    font: getComputedStyle(element.querySelector('tbody th')!).fontSize,
  }));
  expect(geometry.document).toBeLessThanOrEqual(geometry.width);
  expect(geometry.firstRowBottom).toBeLessThanOrEqual(844);
  expect(geometry.font).toBe('16px');
  await expect(page.getByRole('button', { name: 'Предыдущий месяц', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Следующий месяц', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Обновить журнал', exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('journal-phone.png'), fullPage: true });
  writeFileSync(
    test.info().outputPath('journal-phone-geometry.json'),
    JSON.stringify(geometry, null, 2),
  );
});
