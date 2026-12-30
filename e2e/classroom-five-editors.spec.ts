import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { expect, test, type Page, type Response } from '@playwright/test';
import { isolateOptionalMaxSdk } from './organization-login';
import { openPortalSection } from './portal-navigation';

// Real Web, API, same-origin Scratch, CAD and *_test PostgreSQL in isolated CI.
// No simulated portal responses, clock changes, seeded opens or activity rows.
// Only the card can be attached. A trace of registration or joining would carry credentials.
test.skip(process.env['ASA_CLASSROOM_EDITORS_E2E'] !== '1', 'Requires isolated editor CI');
test.use({
  trace: 'off',
  video: 'off',
  screenshot: 'off',
  viewport: { width: 1440, height: 900 },
  actionTimeout: 25000,
});

const labels = {
  'three-d': /^3D модель/,
  cad: /^3D модель/,
  blocks: /^Программа Scratch/,
  robotics: /^Робототехника/,
  electronics: /^Электрическая цепь/,
};
type Editor = keyof typeof labels;
type Usage = { openCount: number; activeSeconds: number | null };
const pupil = 'Анна Тестовая';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const pathOf = (r: Response) => new URL(r.url()).pathname;

async function classroom(teacher: Page, student: Page) {
  const unique = randomUUID();
  await teacher.goto('/#/');
  await teacher
    .locator('.public-home-header-actions')
    .getByRole('button', { name: 'Создать аккаунт', exact: true })
    .click();
  await teacher.getByLabel('Email', { exact: true }).fill(unique + '@isolated.test');
  await teacher.getByLabel('Отображаемое имя', { exact: true }).fill('Преподаватель проектов');
  await teacher.getByLabel('Дата рождения').fill('1990-04-12');
  await teacher.getByLabel('Пароль', { exact: true }).fill('Lab-' + randomUUID() + '-9');
  const botCheck = teacher.getByRole('checkbox', { name: 'Я не робот' });
  if (await botCheck.isVisible()) {
    await botCheck.press('Space');
    await expect(teacher.locator('.bot-check')).toHaveAttribute('data-status', 'ready');
  }
  await button(teacher, 'Создать аккаунт').click();
  await expect(teacher.getByRole('main', { name: 'Главная', exact: true })).toBeVisible({
    timeout: 20000,
  });
  await teacher.goto('/#/account');
  await teacher
    .getByLabel('Разделы настроек')
    .getByRole('button', { name: 'Материалы и классы', exact: true })
    .click();
  await teacher
    .getByRole('article')
    .filter({ has: teacher.getByRole('heading', { name: 'Классы', exact: true }) })
    .getByRole('button', { name: 'Подключить', exact: true })
    .click();
  await openPortalSection(teacher, 'Классы');
  await teacher
    .getByRole('button', { name: /^Создать(?: новый)? класс$/ })
    .first()
    .click();
  const dialog = teacher.getByRole('dialog', { name: 'Создать класс' });
  const title = 'Практикум ' + unique.slice(0, 8);
  await dialog.getByLabel('Название класса').fill(title);
  await dialog.getByLabel('Возраст учеников').selectOption('11-12');
  await dialog.getByRole('button', { name: 'Создать', exact: true }).click();
  await teacher
    .getByTestId('classroom-card')
    .filter({ hasText: title })
    .locator('.classroom-row-title')
    .click();
  await button(teacher, 'Добавить ученика').click();
  const add = teacher.getByRole('dialog', { name: 'Добавить ученика' });
  await add.getByLabel('Имя в списке класса').fill(pupil);
  const [created] = await Promise.all([
    teacher.waitForResponse(
      (r) => r.request().method() === 'POST' && /^\/api\/classrooms\/[^/]+\/seats$/.test(pathOf(r)),
    ),
    add.getByRole('button', { name: 'Добавить', exact: true }).click(),
  ]);
  expect(created.status()).toBe(201);
  await expect(add).toBeHidden();
  // Read only the new class credentials with its teacher's session.
  const room = pathOf(created).slice(0, -'/seats'.length);
  const detail = await teacher.request.get(room);
  const roster = await teacher.request.get(room + '/roster');
  expect(detail.ok() && roster.ok()).toBe(true);
  const {
    classroom: { joinCode },
  } = await detail.json();
  const { items } = await roster.json();
  expect(items.length).toBe(1);
  await student.goto('/#/join-class?code=' + encodeURIComponent(joinCode));
  await student.getByLabel('Код ученика', { exact: true }).fill(items[0].loginHandle);
  await button(student, 'Войти').click();
  await expect(student.locator('.portal-header .portal-quick-create > summary')).toBeVisible({
    timeout: 20000,
  });
  await teacher.goto('/#/classrooms');
}

async function create(student: Page, editor: Editor) {
  const menu = student.locator('.portal-header .portal-quick-create');
  await menu.locator('> summary').click();
  await menu.getByRole('button', { name: labels[editor] }).click();
  if (editor === 'cad')
    await student.locator('dialog.lab-chooser:modal [data-editor=vassalite]').click();
}

async function visit(student: Page, editor: Editor, action: () => Promise<void>) {
  const [opened] = await Promise.all([
    student.waitForResponse(
      (r) => r.request().method() === 'POST' && pathOf(r).endsWith('/editor-opened'),
      { timeout: 80000 },
    ),
    action(),
  ]);
  expect(opened.status()).toBe(202);
  const id = pathOf(opened).split('/').at(-2)!;
  const read = await student.request.get('/api/projects/' + id);
  expect(read.ok()).toBe(true);
  expect((await read.json()).project).toMatchObject({ id, moduleKey: editor });
  return id;
}

const scratchX = (page: Page) =>
  page.frameLocator('iframe[title="Scratch runtime"]').getByPlaceholder('x', { exact: true });
async function change(student: Page, editor: Editor) {
  switch (editor) {
    case 'cad':
      for (const name of ['Деталь', 'Брусок', 'Добавить']) await button(student, name).click();
      await expect(student.locator('.cad-app')).toHaveAttribute('data-feature-count', '1');
      await button(student, 'Сохранить').click();
      break;
    case 'three-d':
      await expect(student.getByTestId('asa3d-viewport')).toHaveAttribute(
        'data-runtime-ready',
        'true',
        { timeout: 30000 },
      );
      await button(student, 'Параллелепипед').click();
      await button(student, 'Сохранить проект').click();
      break;
    case 'blocks': {
      const input = scratchX(student);
      await input.click();
      await input.fill('137');
      await input.press('Enter');
      await expect(input).toHaveValue('137');
      // Observe the production 55–65 second autosave, without forcing a host write.
      break;
    }
    case 'electronics': {
      const resistor = button(student, 'Резистор');
      await resistor.scrollIntoViewIfNeeded();
      const card = await resistor.boundingBox();
      const canvas = await student.locator('.workbench-canvas').boundingBox();
      if (!canvas || !card) throw new Error('Электроника не показала резистор или рабочее поле');
      const components = student.getByTestId('schematic-component');
      const count = await components.count();
      await student.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
      await student.mouse.down();
      await student.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height * 0.65, {
        steps: 20,
      });
      await student.mouse.up();
      await expect(components).toHaveCount(count + 1);
      await button(student, 'Сохранить проект').click();
      break;
    }
    case 'robotics': {
      await student.getByRole('tab', { name: 'Код', exact: true }).click();
      const workspace = student.getByRole('region', { name: 'Блоки робота', exact: true });
      const stack = workspace.getByRole('group', { name: 'Куда добавить команду' });
      await stack.locator('button[title^="Выберите"]').click();
      await stack.getByRole('button', { name: 'Повторять всегда', exact: true }).click();
      await workspace.getByRole('button', { name: 'Управление', exact: true }).click();
      await workspace.locator('[data-studio-command="asa_wait"]').press('Enter');
      // In Studio the header button is a retry indicator. Ctrl+S is
      // the normal manual save command offered alongside autosave.
      await student.keyboard.press('Control+s');
      await expect(student.locator('.robotics-header-save')).toHaveAttribute(
        'data-save-state',
        'saved',
      );
      break;
    }
  }
}

async function inspectAgain(student: Page, editor: Editor) {
  switch (editor) {
    case 'cad':
      await expect(student.locator('.cad-app')).toHaveAttribute('data-feature-count', '1');
      await button(student, 'Деталь').click();
      break;
    case 'three-d':
      await expect(student.getByTestId('asa3d-viewport')).toHaveAttribute(
        'data-runtime-ready',
        'true',
        { timeout: 30000 },
      );
      await student.getByTestId('asa3d-viewport').click();
      break;
    case 'blocks':
      await expect(scratchX(student)).toHaveValue('137');
      await scratchX(student).click();
      break;
    case 'electronics':
      await expect(student.getByTestId('schematic-component').first()).toBeVisible();
      await button(student, 'Подогнать проект').click();
      break;
    case 'robotics':
      await student.getByRole('tab', { name: 'Код', exact: true }).click();
      break;
  }
  // Exercise a second input in the same visit, ensuring the total crosses one minute.
  await student.waitForTimeout(8000);
  await student.keyboard.press('Tab');
}

async function measure(page: Page, editor: Editor, id: string, interact: () => Promise<void>) {
  await page.bringToFront();
  const v1 = '/api/analytics/v1/module-session/';
  const v2 = '/api/analytics/v2/module-session';
  const [start, lastInput] = await Promise.all([
    page.waitForResponse(
      (r) => {
        if (![v1 + 'start', v2].includes(pathOf(r)) || r.request().method() !== 'POST')
          return false;
        const body = r.request().postDataJSON();
        return (
          body.projectId === id &&
          body.moduleKey === editor &&
          (pathOf(r) !== v2 || body.operation === 'start')
        );
      },
      { timeout: 30000 },
    ),
    interact().then(() => Date.now()),
  ]);
  const { sessionId } = start.request().postDataJSON();
  expect(await start.json()).toMatchObject({ accepted: true, sessionId });
  const end = await page.waitForResponse(
    (r) => {
      if (![v1 + 'touch', v2].includes(pathOf(r)) || r.request().method() !== 'POST') return false;
      const body = r.request().postDataJSON();
      return body.sessionId === sessionId && (body.operation === 'close' || body.closed === true);
    },
    { timeout: 48000 },
  );
  expect(await end.json()).toMatchObject({ accepted: true });
  // The final gesture occurred immediately before the action helper returned.
  // Allow for a slower browser acknowledging the edit and transport jitter.
  const idleMs = end.request().timing().startTime - lastInput;
  console.info(editor, 'idle close after last interaction (ms)', Math.round(idleMs));
  expect(idleMs).toBeGreaterThan(24000);
  expect(idleMs).toBeLessThan(35000);
  // Real browser wall time, independent of creditedSeconds and the gallery.
  const seconds = (end.request().timing().startTime - start.request().timing().startTime) / 1000;
  expect(seconds, 'student activity remains open until the idle timeout').toBeGreaterThanOrEqual(
    28,
  );
  return seconds;
}

async function readCard(teacher: Page, id: string, editor: Editor, phase: string) {
  const [response] = await Promise.all([
    teacher.waitForResponse(
      (r) => r.request().method() === 'GET' && pathOf(r) === '/api/classrooms/observation/projects',
    ),
    phase === 'entered' ? button(teacher, 'Проекты').click() : teacher.reload(),
  ]);
  expect(response.ok()).toBe(true);
  const items = (await response.json()).items as { id: string; moduleKey: string; usage: Usage }[];
  const item = items.find((row) => row.id === id);
  expect(item?.moduleKey).toBe(editor);
  const { openCount, activeSeconds } = item!.usage;
  const card = teacher
    .getByRole('region', { name: 'Проекты всех классов' })
    .locator('.classroom-work-card[data-project-id="' + id + '"]');
  await expect(card).toContainText(pupil);
  const duration =
    activeSeconds === null
      ? '—'
      : activeSeconds < 60
        ? '<1 мин'
        : Math.floor(activeSeconds / 60) + ' мин';
  await expect(card.locator('[title="Открытия редактора автором"]')).toHaveText(
    'Открытий ' + openCount,
  );
  await expect(card.locator('[title="Активное время автора за все сеансы"]')).toHaveText(
    'Время ' + duration,
  );
  console.info(editor, phase, JSON.stringify({ openCount, activeSeconds, duration }));
  if (phase === 'saved' || phase === 'complete') {
    const path = test.info().outputPath(editor + '-' + phase + '.png');
    await card.screenshot({ path });
  }
  return { card, openCount, activeSeconds };
}

for (const editor of Object.keys(labels) as Editor[]) {
  test(
    'classroom editor ' + editor + ' records two visits and active time on the teacher card',
    async ({ browser, page: teacher, baseURL }) => {
      test.setTimeout(265000);
      expect(baseURL).toBe('http://127.0.0.1:4612');
      expect(process.env['ASA_E2E_EXTERNAL']).toBe('true');
      const context = await browser.newContext({
        baseURL: baseURL!,
        viewport: { width: 1440, height: 900 },
        locale: 'en-US',
      });
      try {
        // The only third-party stub is the MAX messenger SDK. Authorization,
        // projects, module activity, snapshots and all editors use real services.
        await isolateOptionalMaxSdk(teacher.context());
        await isolateOptionalMaxSdk(context);
        const student = await context.newPage();
        await test.step('Педагог создаёт класс и выдаёт ученику доступ', () =>
          classroom(teacher, student));
        await student.bringToFront();
        const id = await test.step('Ученик создаёт работу в редакторе', () =>
          visit(student, editor, () => create(student, editor)));
        const entered = await readCard(teacher, id, editor, 'entered');
        expect(entered.openCount).toBe(1);
        expect(entered.activeSeconds).toBeNull();

        const [elapsed, saved] =
          await test.step('Изменение, сохранение и остановка по бездействию', () =>
            Promise.all([
              measure(student, editor, id, () => change(student, editor)),
              student.waitForResponse(
                (r) =>
                  r.request().method() === 'PUT' &&
                  pathOf(r).endsWith('/projects/' + id + '/draft'),
                { timeout: 100000 },
              ),
            ]));
        expect(saved.ok()).toBe(true);
        const stored = await student.request.get('/api/projects/' + id);
        expect(stored.ok()).toBe(true);
        expect((await stored.json()).draft.revision).toBeGreaterThan(0);
        const first = await readCard(teacher, id, editor, 'saved');
        expect(first.openCount).toBe(1);
        expect(first.activeSeconds).not.toBeNull();
        expect(
          Math.abs(first.activeSeconds! - elapsed),
          'First visit, server seconds vs observed browser interval',
        ).toBeLessThan(3);

        await test.step('Просмотр педагогом и простой ученика не меняют показатели', async () => {
          await first.card.getByRole('button', { name: /Предпросмотр работы/ }).click();
          const dialog = teacher.getByRole('dialog', { name: /Работа:/ });
          await expect(dialog).toBeVisible();
          // Scratch uses the saved snapshot in the class preview.
          if (editor !== 'blocks')
            await expect(dialog.getByText('Сохранённая версия', { exact: true })).toBeVisible({
              timeout: 15000,
            });
          await teacher.waitForTimeout(6500);
          await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
          const previewed = await readCard(teacher, id, editor, 'previewed');
          expect(previewed.openCount).toBe(1);
          expect(previewed.activeSeconds).toBe(first.activeSeconds);
        });

        await student.goto('/#/projects');
        const reopened = await visit(student, editor, () =>
          student.locator('.project-card-title a[href*="' + id + '"]').click(),
        );
        expect(reopened).toBe(id);
        const second = await readCard(teacher, id, editor, 'reopened');
        expect(second.openCount).toBe(2);
        expect(second.activeSeconds).toBe(first.activeSeconds);
        const again = await measure(student, editor, id, () => inspectAgain(student, editor));
        const total = await readCard(teacher, id, editor, 'complete');
        expect(total.openCount).toBe(2);
        expect(total.activeSeconds).toBeGreaterThanOrEqual(60);
        const observed = elapsed + again;
        console.info(
          editor,
          'browser intervals',
          elapsed,
          again,
          'teacher seconds',
          total.activeSeconds,
        );
        expect(
          Math.abs(total.activeSeconds! - observed),
          'Sum of both visits vs cumulative teacher value',
        ).toBeLessThan(4);
        await writeFile(
          test.info().outputPath(editor + '-usage.json'),
          JSON.stringify({
            editor,
            observedSeconds: [elapsed, again],
            teacher: [entered, first, second, total].map(({ openCount, activeSeconds }) => ({
              openCount,
              activeSeconds,
            })),
          }),
        );
      } finally {
        await context.close();
      }
    },
  );
}
