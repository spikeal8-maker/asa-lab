import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { PNG } from 'pngjs';
import type pg from 'pg';
import { collectBrowserFailures } from './browser-failures';
import { loginWithOrganization } from './organization-login';
import { openPortalSection } from './portal-navigation';
import {
  closeAssignmentPreview,
  openExistingAssignmentEditor,
  openNewAssignmentEditor,
  previewAssignmentAs,
} from './learning-authoring-navigation';
import { e2eAdminPool, seedTeacher, type SeededTeacher } from './seed';

const evidenceDir = 'e2e/artifacts/learning/vs-001';
const policies = {
  attemptPolicy: { maxAttempts: 1 },
  resultSelectionPolicy: { mode: 'latest' },
  completionPolicy: { mode: 'submission' },
  latePolicy: { mode: 'allow_mark_late' },
  assessmentPolicy: { mode: 'manual' },
  feedbackReleasePolicy: { mode: 'after_review' },
};

let admin: pg.Pool;
let teacher: SeededTeacher;
let sequence = 0;
const keys = new Map<string, string>();
test.use({ actionTimeout: 12000 });

// Learning works outside MAX. Allow an offline run without depending on the host SDK.
async function isolateMessenger(page: Page) {
  if (process.env['ASA_E2E_OFFLINE_MAX'] === '1') {
    await page.route('https://st.max.ru/js/max-web-app.js', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: '',
      }),
    );
  }
}
test.beforeEach(async ({ page }) => {
  await isolateMessenger(page);
});

test.beforeAll(async () => {
  admin = e2eAdminPool();
  teacher = await seedTeacher(admin, 'learning-vs-001-browser');
  mkdirSync(evidenceDir, { recursive: true });
});

test.afterAll(async () => {
  await admin.end();
});

function solidPng(red: number, green: number, blue: number, width = 3, height = 3): Buffer {
  const image = new PNG({ width, height });
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    image.data[offset] = red;
    image.data[offset + 1] = green;
    image.data[offset + 2] = blue;
    image.data[offset + 3] = 255;
  }
  return PNG.sync.write(image);
}

async function createPublishedProjectActivity(
  title: string,
  blocks?: ReadonlyArray<Record<string, unknown>>,
): Promise<void> {
  const identity = await admin.query(
    `SELECT account_id,principal_id FROM legacy_user_account_links
      WHERE tenant_id=$1 AND user_id=$2`,
    [teacher.tenantId, teacher.teacherId],
  );
  const principalId = identity.rows[0].principal_id as string;
  const authored = await admin.query(
    `INSERT INTO teacher_assignments
       (tenant_id,owner_principal_id,title,brief,module_key,visibility)
     VALUES ($1,$2,$3,'Соберите рабочую электрическую цепь.','electronics','private')
     RETURNING id`,
    [teacher.tenantId, principalId, title],
  );
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [teacher.tenantId]);
    const created = await client.query(
      `SELECT * FROM learning_activity_create(
        $1,$2,'school','private','project',$3,'ignored','completion',NULL,
        $4::jsonb,'electronics',NULL,NULL,$5,$6,NULL::jsonb,$7::jsonb)`,
      [
        principalId,
        teacher.tenantId,
        title,
        JSON.stringify(policies),
        authored.rows[0].id,
        `vs:e2e:create:${++sequence}`,
        blocks ? JSON.stringify(blocks) : null,
      ],
    );
    await client.query(`SELECT * FROM learning_activity_publish($1,$2,$3,1,$4)`, [
      principalId,
      teacher.tenantId,
      created.rows[0].activity_id,
      `vs:e2e:publish:${++sequence}`,
    ]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function createClassWithStudents(
  page: Page,
  className: string,
  students: ReadonlyArray<{ label: string; handle: string }>,
  alreadyAuthenticated = false,
): Promise<string> {
  if (!alreadyAuthenticated) await loginWithOrganization(page, teacher);
  await openPortalSection(page, 'Классы');
  await page
    .getByRole('button', { name: /^Создать(?: новый)? класс$/ })
    .first()
    .click();
  const create = page.getByRole('dialog', { name: 'Создать класс' });
  await create.getByLabel('Название класса').fill(className);
  await create.getByRole('button', { name: 'Создать', exact: true }).click();
  await page
    .getByTestId('classroom-card')
    .filter({ hasText: className })
    .locator('.classroom-row-title')
    .click();
  await page.locator('.classroom-code-chip').click();
  const joinCode = (await page.locator('.classroom-code-chip').innerText()).trim();
  for (const student of students) {
    await page.getByRole('button', { name: 'Добавить ученика' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Имя в списке класса').fill(student.label);
    await dialog.getByRole('button', { name: 'Добавить', exact: true }).click();
    await expect(dialog).toBeHidden();
    const rosterRow = page.getByRole('row').filter({ hasText: student.label });
    await rosterRow.locator('.classroom-login-handle').click();
    const studentCode = (await rosterRow.locator('.classroom-login-handle').innerText()).trim();
    expect(studentCode).toMatch(/^[2346789ACDEFGHJKMNPQRTUVWXYacdefghjkmnpqrtuvwxy]{6}$/);
    keys.set(student.handle, studentCode);
  }
  return joinCode;
}

async function openAssignments(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Разделы класса' })
    .getByRole('button', { name: 'Обучение', exact: true })
    .click();
  await page
    .getByRole('navigation', { name: 'Материалы класса' })
    .getByRole('button', { name: 'Отдельные задания', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Задания класса' })).toBeVisible();
}

async function assignFromUi(
  page: Page,
  input: { title: string; due: string; students?: string[] },
): Promise<void> {
  await page.getByRole('button', { name: 'Выдать задание', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Назначить задание' });
  await dialog
    .getByRole('combobox', { name: 'Задание', exact: true })
    .selectOption({ label: input.title });
  if (input.students) {
    await dialog.getByLabel('Выбранные ученики').check();
    for (const student of input.students) await dialog.getByLabel(student).check();
  }
  await dialog.getByLabel('Срок', { exact: true }).fill(input.due + 'T18:00');
  await dialog.screenshot({
    path: `${evidenceDir}/${input.students ? 'dialog-two-learners' : 'dialog-whole-class'}.png`,
  });
  await dialog.getByRole('button', { name: 'Назначить', exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function learnerAssignments(
  browser: Browser,
  joinCode: string,
  handle: string,
): Promise<{ context: import('@playwright/test').BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await isolateMessenger(page);
  await page.goto(`/#/join-class?code=${encodeURIComponent(joinCode)}`);
  await expect(page.getByLabel('Код ученика', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Продолжить', exact: true })).toHaveCount(0);
  await page.getByLabel('Код ученика', { exact: true }).fill(keys.get(handle)!);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await openPortalSection(page, 'Моё обучение');
  await page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Задания', exact: true })
    .click();
  return { context, page };
}

test('teacher assigns a canonical activity to the whole class and a learner sees it', async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  const failures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
  const title = `Светодиод и резистор ${++sequence}`;
  await createPublishedProjectActivity(title);
  const joinCode = await createClassWithStudents(page, '7А — Электроника', [
    { label: 'Анна', handle: 'anna-vs-whole' },
    { label: 'Борис', handle: 'boris-vs-whole' },
    { label: 'Вера', handle: 'vera-vs-whole' },
  ]);
  await openAssignments(page);
  await assignFromUi(page, { title, due: '2026-09-30' });

  const teacherRow = page.getByTestId('assignment-list').locator('li').filter({ hasText: title });
  await expect(teacherRow).toContainText('Весь класс');
  await expect(teacherRow).toContainText('Срок');
  await teacherRow.screenshot({ path: `${evidenceDir}/teacher-whole-class.png` });

  const learner = await learnerAssignments(browser, joinCode, 'anna-vs-whole');
  const learnerFailures = collectBrowserFailures(learner.page, {
    allowAnonymousSessionProbe: true,
    allowAdminAccessProbe: true,
  });
  const learnerRow = learner.page
    .getByTestId('seat-assignments')
    .locator('li')
    .filter({ hasText: title });
  await expect(learnerRow).toContainText('Не начато');
  await expect(learnerRow).toContainText('Сдать до');
  await expect(learnerRow.getByRole('button', { name: 'Открыть', exact: true })).toBeVisible();
  await learnerRow.screenshot({ path: `${evidenceDir}/learner-whole-class.png` });

  failures.assertEmpty();
  learnerFailures.assertEmpty();
  await learner.context.close();
});

test('learner sees ordered safe task blocks in direct assignment and project shell', async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  const token = `a2c-${++sequence}`;
  const title = `Safe task blocks ${token}`;
  const heading = `Соберите цепь ${token}`;
  const paragraph = 'Убедитесь, что <script>alert(1)</script> остаётся текстом.';
  await createPublishedProjectActivity(title, [
    { type: 'heading', text: heading },
    { type: 'paragraph', text: paragraph },
    { type: 'list', items: ['Подключите источник', 'Проверьте резистор'] },
    { type: 'callout', text: 'Отключите питание перед изменением схемы.' },
    { type: 'link', text: 'Справка', href: 'https://example.org/lesson' },
  ]);
  const joinCode = await createClassWithStudents(page, `A2c ${token}`, [
    { label: 'Ученик', handle: token },
  ]);
  await openAssignments(page);
  await assignFromUi(page, { title, due: '2027-09-30' });

  const learner = await learnerAssignments(browser, joinCode, token);
  const failures = collectBrowserFailures(learner.page, {
    allowAnonymousSessionProbe: true,
    allowAdminAccessProbe: true,
  });
  const row = learner.page.getByTestId('seat-assignments').locator('li').filter({ hasText: title });
  await row.getByRole('button', { name: title, exact: true }).click();
  const detail = row.getByTestId('task-blocks');
  await expect(detail.getByRole('heading', { name: heading })).toBeVisible();
  await expect(detail.getByText(paragraph, { exact: true })).toBeVisible();
  await expect(detail.getByRole('link', { name: 'Справка' })).toHaveAttribute(
    'href',
    'https://example.org/lesson',
  );
  await expect(detail.locator('script')).toHaveCount(0);
  const order = await detail.locator(':scope > *').allTextContents();
  expect(order).toEqual([
    'Соберите рабочую электрическую цепь.',
    heading,
    paragraph,
    'Подключите источникПроверьте резистор',
    'Отключите питание перед изменением схемы.',
    'Справка',
  ]);
  for (const width of [1440, 1024, 390, 320]) {
    await learner.page.setViewportSize({ width, height: 900 });
    await expect(detail).toBeVisible();
    await row.screenshot({ path: `${evidenceDir}/a2c-learner-${width}.png` });
  }

  await row.getByRole('button', { name: 'Открыть', exact: true }).click();
  const anchor = learner.page.getByTestId('assignment-brief-anchor');
  await expect(anchor).toBeVisible({ timeout: 60_000 });
  await anchor.click();
  const shell = learner.page.getByTestId('assignment-brief').getByTestId('task-blocks');
  await expect(
    shell.getByText('Соберите рабочую электрическую цепь.', { exact: true }),
  ).toBeVisible();
  await expect(shell.getByRole('heading', { name: heading })).toBeVisible();
  await expect(shell.getByText(paragraph, { exact: true })).toBeVisible();
  failures.assertEmpty();
  await learner.context.close();
});

test('teacher selects two learners and the third learner cannot see the assignment', async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  const failures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
  const title = `Точная цепь ${++sequence}`;
  await createPublishedProjectActivity(title);
  const joinCode = await createClassWithStudents(page, '8Б — Практика', [
    { label: 'Галя', handle: 'galya-vs-named' },
    { label: 'Дима', handle: 'dima-vs-named' },
    { label: 'Егор', handle: 'egor-vs-named' },
  ]);
  await openAssignments(page);
  await assignFromUi(page, { title, due: '2026-10-07', students: ['Галя', 'Дима'] });

  const teacherRow = page.getByTestId('assignment-list').locator('li').filter({ hasText: title });
  await expect(teacherRow).toContainText('Выбрано: 2');
  await teacherRow.screenshot({ path: `${evidenceDir}/teacher-two-learners.png` });

  for (const handle of ['galya-vs-named', 'dima-vs-named']) {
    const learner = await learnerAssignments(browser, joinCode, handle);
    await expect(
      learner.page.getByTestId('seat-assignments').locator('li').filter({ hasText: title }),
    ).toBeVisible();
    await learner.context.close();
  }
  const excluded = await learnerAssignments(browser, joinCode, 'egor-vs-named');
  await expect(excluded.page.getByText(title, { exact: true })).toHaveCount(0);
  await expect(excluded.page.locator('.portal-nav-count')).toHaveCount(0);
  await excluded.page.screenshot({
    path: `${evidenceDir}/learner-third-excluded.png`,
    fullPage: true,
  });
  await excluded.context.close();

  failures.assertEmpty();
});

test('learner exact published task image stays pinned across v1 and v2', async ({
  browser,
  page,
}) => {
  test.setTimeout(240_000);
  const failures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
  const token = ++sequence;
  const title = `Exact learner image ${token}`;
  const imageA = solidPng(205, 45, 45);
  const imageB = solidPng(40, 75, 210);
  const taskImage = PNG.sync.write({
    width: 1440,
    height: 800,
    data: randomBytes(1440 * 800 * 4),
  } as PNG);
  expect(taskImage.length).toBeGreaterThan(400_000);

  await loginWithOrganization(page, teacher);
  await openNewAssignmentEditor(page);
  await page.getByLabel('Название задания', { exact: true }).fill(title);
  await page.getByLabel('Содержание', { exact: true }).fill('Соберите схему по точному образцу.');
  await page.getByRole('button', { name: '+ Добавить содержимое', exact: true }).click();
  const fileInput = page.getByLabel('Файл схемы или изображения', { exact: true });
  await fileInput.setInputFiles({
    name: 'learner-exact-a.png',
    mimeType: 'image/png',
    buffer: imageA,
  });
  await page.getByRole('button', { name: 'Создать задание', exact: true }).click();
  await expect(page.getByText('Черновик сохранён. Публикация — отдельное действие.')).toBeVisible();
  await page.getByRole('button', { name: '+ Добавить содержимое', exact: true }).click();
  await page.getByLabel('Файл блока изображения').setInputFiles({
    name: 'ordered-task.png',
    mimeType: 'image/png',
    buffer: taskImage,
  });
  await expect(page.getByText('Изображение добавлено в содержание задания.')).toBeVisible();
  await page.getByLabel('Описание блока 1').fill('Опубликованная схема');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  const publishV1 = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/learning\/activities\/[^/]+\/publish$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole('button', { name: 'Опубликовать', exact: true }).click();
  const v1Response = await publishV1;
  expect(v1Response.ok()).toBe(true);
  const v1 = (await v1Response.json()) as { id: string; versionNumber: number };
  expect(v1.versionNumber).toBe(1);

  const joinCodeV1 = await createClassWithStudents(
    page,
    `UX1A3 V1 ${token}`,
    [{ label: `Learner A ${token}`, handle: `ux1a3-a-${token}` }],
    true,
  );
  await openAssignments(page);
  await assignFromUi(page, { title, due: '2027-09-30' });

  const learnerA = await learnerAssignments(browser, joinCodeV1, `ux1a3-a-${token}`);
  const learnerAFailures = collectBrowserFailures(learnerA.page, {
    allowAnonymousSessionProbe: true,
    allowAdminAccessProbe: true,
  });
  let rowA = learnerA.page.getByTestId('seat-assignments').locator('li').filter({ hasText: title });
  const cardImageA = rowA.getByRole('img', { name: `Образец: ${title}` });
  await expect(cardImageA).toBeVisible();
  const cardSourceA = await cardImageA.getAttribute('src');
  expect(cardSourceA).toContain(`/api/assignments/activity-versions/${v1.id}/sample`);
  const cardBytesA = await learnerA.page.request.get(
    new URL(cardSourceA!, learnerA.page.url()).toString(),
  );
  expect(cardBytesA.ok()).toBe(true);
  expect(Buffer.compare(await cardBytesA.body(), imageA)).toBe(0);

  await rowA.getByRole('button', { name: title, exact: true }).click();
  const assignmentViewA = rowA.getByTestId('assignment-view');
  const detailImageA = assignmentViewA.getByRole('img', { name: `Образец: ${title}` });
  await expect(detailImageA).toBeVisible();
  await assignmentViewA.getByRole('button', { name: `Открыть образец: ${title}` }).click();
  const homeLightbox = learnerA.page.getByRole('dialog', { name: `Образец: ${title}` });
  await expect(homeLightbox).toBeVisible();
  await homeLightbox.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await expect(homeLightbox).toHaveCount(0);

  await rowA.getByRole('button', { name: 'Открыть', exact: true }).click();
  const briefAnchor = learnerA.page.getByTestId('assignment-brief-anchor');
  await expect(briefAnchor).toBeVisible({ timeout: 60_000 });
  await briefAnchor.click();
  const brief = learnerA.page.getByTestId('assignment-brief');
  await expect(brief).toBeVisible();
  const briefImageA = brief.getByRole('img', { name: `Образец: ${title}` });
  await expect(briefImageA).toBeVisible();
  await brief.getByRole('button', { name: `Открыть образец: ${title}` }).click();
  const briefLightbox = learnerA.page.getByRole('dialog', { name: `Образец: ${title}` });
  await expect(briefLightbox).toBeVisible();
  await briefLightbox.getByRole('button', { name: 'Закрыть', exact: true }).click();

  const orderedImage = brief.getByRole('img', { name: 'Опубликованная схема' });
  await expect(orderedImage).toBeVisible();
  const orderedSource = await orderedImage.getAttribute('src');
  expect(orderedSource).toContain('/api/assignments/task-images/');
  const orderedBytes = await learnerA.page.request.get(
    new URL(orderedSource!, learnerA.page.url()).toString(),
  );
  expect(Buffer.compare(await orderedBytes.body(), taskImage)).toBe(0);
  const desktopViewport = learnerA.page.viewportSize()!;
  const previewUrl = new URL(orderedSource!, learnerA.page.url());
  for (const [width, expected] of [
    [1440, 1280],
    [390, 640],
  ] as const) {
    await learnerA.page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() =>
        orderedImage.evaluate((img: HTMLImageElement) => ({
          url: new URL(img.currentSrc || img.src).searchParams.get('preview'),
          width: img.naturalWidth,
        })),
      )
      .toEqual({ url: String(expected), width: expected });
    previewUrl.searchParams.set('preview', String(expected));
    const reduced = await learnerA.page.request.get(previewUrl.href);
    expect(reduced.headers()['content-type']).toContain('image/webp');
    expect((await reduced.body()).length).toBeLessThan(taskImage.length);
    await brief.getByRole('button', { name: 'Открыть крупно: Опубликованная схема' }).click();
    const zoom = learnerA.page.getByRole('dialog', {
      name: 'Изображение задания: Опубликованная схема',
    });
    const fullImage = zoom.getByRole('img', { name: 'Опубликованная схема' });
    await expect
      .poll(() => fullImage.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(1440);
    await zoom.getByRole('button', { name: 'Показать в полном размере' }).click();
    await expect(zoom.getByRole('button', { name: 'По размеру экрана' })).toBeVisible();
    await learnerA.page.screenshot({ path: `${evidenceDir}/task-image-original-${width}.png` });
    await zoom.getByRole('button', { name: 'Закрыть' }).click();
  }
  await learnerA.page.setViewportSize(desktopViewport);
  await brief.getByRole('button', { name: 'Открыть крупно: Опубликованная схема' }).click();
  const orderedZoom = learnerA.page.getByRole('dialog', {
    name: 'Изображение задания: Опубликованная схема',
  });
  await expect(orderedZoom.getByRole('img', { name: 'Опубликованная схема' })).toHaveAttribute(
    'src',
    orderedSource!,
  );
  await learnerA.page.screenshot({ path: `${evidenceDir}/a6-lab-zoom-desktop.png` });
  await orderedZoom.getByRole('button', { name: 'Закрыть' }).click();
  await brief.getByRole('button', { name: 'Закрепить изображение: Опубликованная схема' }).click();
  const orderedReference = learnerA.page.getByTestId('task-image-reference-window');
  await expect(orderedReference.getByRole('img', { name: 'Опубликованная схема' })).toHaveAttribute(
    'src',
    orderedSource!,
  );
  await briefAnchor.click();
  await expect(brief).toHaveCount(0);
  await expect(orderedReference).toBeVisible();
  await learnerA.page.screenshot({ path: `${evidenceDir}/a6-lab-pinned-desktop.png` });
  for (const width of [390, 320]) {
    await learnerA.page.setViewportSize({ width, height: 844 });
    await expect(orderedReference).toBeVisible();
    const bounds = await orderedReference.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    const mobileTitle = orderedReference.locator('#task-image-reference-title');
    await expect(mobileTitle).toHaveText('Материал');
    expect(await mobileTitle.evaluate((title) => title.scrollWidth <= title.clientWidth)).toBe(
      true,
    );
    await learnerA.page.screenshot({ path: `${evidenceDir}/a6-lab-pinned-${width}.png` });
  }
  await orderedReference.getByRole('button', { name: 'Закрыть окно: Материал' }).click();

  await openExistingAssignmentEditor(page, title);
  await page.getByRole('button', { name: '+ Добавить содержимое', exact: true }).click();
  const replaceInput = page.getByLabel('Файл схемы или изображения', { exact: true });
  await replaceInput.setInputFiles({
    name: 'learner-exact-b.png',
    mimeType: 'image/png',
    buffer: imageB,
  });
  const saveImageB = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      /\/api\/learning\/activities\/[^/]+\/draft-sample$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  const savedImageB = await saveImageB;
  expect(savedImageB.ok()).toBe(true);
  const publishV2 = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/learning\/activities\/[^/]+\/publish$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole('button', { name: 'Опубликовать', exact: true }).click();
  const v2Response = await publishV2;
  expect(v2Response.ok()).toBe(true);
  const v2 = (await v2Response.json()) as { id: string; versionNumber: number };
  expect(v2.versionNumber).toBe(2);
  expect(v2.id).not.toBe(v1.id);

  await learnerA.page.goto('/#/');
  await openPortalSection(learnerA.page, 'Моё обучение');
  await learnerA.page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Задания', exact: true })
    .click();
  rowA = learnerA.page.getByTestId('seat-assignments').locator('li').filter({ hasText: title });
  const v1StillA = rowA.getByRole('img', { name: `Образец: ${title}` });
  await expect(v1StillA).toBeVisible();
  const v1StillASource = await v1StillA.getAttribute('src');
  expect(v1StillASource).toContain(`/api/assignments/activity-versions/${v1.id}/sample`);
  const v1StillABytes = await learnerA.page.request.get(
    new URL(v1StillASource!, learnerA.page.url()).toString(),
  );
  expect(v1StillABytes.ok()).toBe(true);
  expect(Buffer.compare(await v1StillABytes.body(), imageA)).toBe(0);

  const joinCodeV2 = await createClassWithStudents(
    page,
    `UX1A3 V2 ${token}`,
    [{ label: `Learner B ${token}`, handle: `ux1a3-b-${token}` }],
    true,
  );
  await openAssignments(page);
  await assignFromUi(page, { title, due: '2027-10-07' });
  const learnerB = await learnerAssignments(browser, joinCodeV2, `ux1a3-b-${token}`);
  const learnerBFailures = collectBrowserFailures(learnerB.page, {
    allowAnonymousSessionProbe: true,
    allowAdminAccessProbe: true,
  });
  const rowB = learnerB.page
    .getByTestId('seat-assignments')
    .locator('li')
    .filter({ hasText: title });
  const cardImageB = rowB.getByRole('img', { name: `Образец: ${title}` });
  await expect(cardImageB).toBeVisible();
  const cardSourceB = await cardImageB.getAttribute('src');
  expect(cardSourceB).toContain(`/api/assignments/activity-versions/${v2.id}/sample`);
  const cardBytesB = await learnerB.page.request.get(
    new URL(cardSourceB!, learnerB.page.url()).toString(),
  );
  expect(cardBytesB.ok()).toBe(true);
  expect(Buffer.compare(await cardBytesB.body(), imageB)).toBe(0);

  failures.assertEmpty();
  learnerAFailures.assertEmpty();
  learnerBFailures.assertEmpty();
  await learnerA.context.close();
  await learnerB.context.close();
});

test('A6 PDF material stays readable through exact direct assignment versions', async ({
  browser,
  page,
}) => {
  test.setTimeout(240_000);
  const failures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
  const token = ++sequence;
  const title = `Exact PDF material ${token}`;
  const content = 'BT /F1 18 Tf 72 720 Td (Learning material) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let document = '%PDF-1.4\n' + ('%' + ' '.repeat(99) + '\n').repeat(4100);
  const offsets = objects.map((object, index) => {
    const offset = document.length;
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = document.length;
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) document += `${String(offset).padStart(10, '0')} 00000 n \n`;
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const pdfA = Buffer.from(document);
  expect(pdfA.length).toBeGreaterThan(400_000);
  const textB = Buffer.from('Schematic notes and instructions.\n');

  await loginWithOrganization(page, teacher);
  await openNewAssignmentEditor(page);
  await page.getByLabel('Название задания', { exact: true }).fill(title);
  await page.getByLabel('Содержание', { exact: true }).fill('Скачайте точный PDF задания.');
  await page.getByRole('button', { name: 'Создать задание', exact: true }).click();
  await expect(page.getByText('Черновик сохранён. Публикация — отдельное действие.')).toBeVisible();
  const fileUpload = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      /\/api\/learning\/activities\/[^/]+\/draft-task-pdf\/\d+$/.test(
        new URL(response.url()).pathname,
      ),
  );
  await page.getByRole('button', { name: '+ Добавить содержимое', exact: true }).click();
  await page.getByLabel('PDF файл задания').setInputFiles({
    name: 'guide-a.pdf',
    mimeType: 'application/pdf',
    buffer: pdfA,
  });
  const uploadedA = await fileUpload;
  expect(uploadedA.ok()).toBe(true);
  const hashA = ((await uploadedA.json()) as { contentHash: string }).contentHash;
  await expect(page.getByText('PDF добавлен в содержание задания.')).toBeVisible();
  await previewAssignmentAs(page, 'draft');
  const draftPreview = page
    .getByRole('dialog', { name: 'Как увидит ученик' })
    .getByTestId('learner-preview');
  await expect(draftPreview.getByText('guide-a.pdf')).toBeVisible();
  const draftDownload = page.waitForEvent('download');
  await draftPreview.getByRole('button', { name: 'Скачать PDF: guide-a.pdf' }).click();
  expect((await draftDownload).suggestedFilename()).toBe('guide-a.pdf');
  await closeAssignmentPreview(page);

  const publishV1 = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/learning\/activities\/[^/]+\/publish$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole('button', { name: 'Опубликовать', exact: true }).click();
  const publishedA = await publishV1;
  expect(publishedA.ok()).toBe(true);
  const v1 = (await publishedA.json()) as { id: string; versionNumber: number };
  expect(v1.versionNumber).toBe(1);
  await previewAssignmentAs(page, 'published');
  await expect(draftPreview.getByText('guide-a.pdf')).toBeVisible();
  await expect(draftPreview.getByText('Опубликованная версия 1', { exact: false })).toBeVisible();
  await draftPreview
    .getByRole('button', { name: 'Скачать PDF: guide-a.pdf' })
    .scrollIntoViewIfNeeded();
  await draftPreview.screenshot({ path: `${evidenceDir}/a6-file-author-published-desktop.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    draftPreview.getByRole('button', { name: 'Скачать PDF: guide-a.pdf' }),
  ).toBeVisible();
  await draftPreview
    .getByRole('button', { name: 'Скачать PDF: guide-a.pdf' })
    .scrollIntoViewIfNeeded();
  await draftPreview.screenshot({ path: `${evidenceDir}/a6-file-author-published-390.png` });
  await page.setViewportSize({ width: 1280, height: 720 });
  await closeAssignmentPreview(page);

  const joinCodeV1 = await createClassWithStudents(
    page,
    `A6 file V1 ${token}`,
    [{ label: `PDF Learner A ${token}`, handle: `a6-file-a-${token}` }],
    true,
  );
  await openAssignments(page);
  await assignFromUi(page, { title, due: '2027-09-30' });
  const learnerA = await learnerAssignments(browser, joinCodeV1, `a6-file-a-${token}`);
  const learnerAFailures = collectBrowserFailures(learnerA.page, {
    allowAnonymousSessionProbe: true,
    allowAdminAccessProbe: true,
  });
  const rowA = learnerA.page
    .getByTestId('seat-assignments')
    .locator('li')
    .filter({ hasText: title });
  await rowA.getByRole('button', { name: title, exact: true }).click();
  const downloadButton = rowA.getByRole('button', { name: 'Скачать PDF: guide-a.pdf' });
  await expect(downloadButton).toBeVisible();
  const learnerBytesA = await learnerA.page.request.get(
    new URL(`/api/assignments/task-files/${hashA}`, learnerA.page.url()).toString(),
  );
  expect(learnerBytesA.ok()).toBe(true);
  expect(learnerBytesA.headers()['content-disposition']).toContain('attachment');
  expect(Buffer.compare(await learnerBytesA.body(), pdfA)).toBe(0);
  const learnerDownload = learnerA.page.waitForEvent('download');
  await downloadButton.click();
  expect((await learnerDownload).suggestedFilename()).toBe('guide-a.pdf');
  await learnerA.page.screenshot({ path: `${evidenceDir}/a6-file-learner-desktop.png` });
  for (const width of [390, 320]) {
    await learnerA.page.setViewportSize({ width, height: 844 });
    await expect(downloadButton).toBeVisible();
    const bounds = await downloadButton.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    await learnerA.page.screenshot({ path: `${evidenceDir}/a6-file-learner-${width}.png` });
  }

  await openExistingAssignmentEditor(page, title);
  const replacement = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      /\/api\/learning\/activities\/[^/]+\/draft-task-attachment\/\d+$/.test(
        new URL(response.url()).pathname,
      ),
  );
  await page.getByLabel('Заменить PDF блока 1').setInputFiles({
    name: 'guide-b.txt',
    mimeType: 'text/plain',
    buffer: textB,
  });
  const uploadedB = await replacement;
  expect(uploadedB.ok()).toBe(true);
  const hashB = ((await uploadedB.json()) as { contentHash: string }).contentHash;
  const publishV2 = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/learning\/activities\/[^/]+\/publish$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole('button', { name: 'Опубликовать', exact: true }).click();
  const publishedB = await publishV2;
  expect(publishedB.ok()).toBe(true);
  const v2 = (await publishedB.json()) as { id: string; versionNumber: number };
  expect(v2.versionNumber).toBe(2);
  expect(v2.id).not.toBe(v1.id);

  const stillA = await learnerA.page.request.get(
    new URL(`/api/assignments/task-files/${hashA}`, learnerA.page.url()).toString(),
  );
  expect(stillA.ok()).toBe(true);
  expect(Buffer.compare(await stillA.body(), pdfA)).toBe(0);
  const deniedB = await learnerA.page.request.get(
    new URL(`/api/assignments/task-files/${hashB}`, learnerA.page.url()).toString(),
  );
  expect(deniedB.status()).toBe(404);
  learnerAFailures.assertEmpty();
  const expectedUnavailableConsole: { text: string; url: string }[] = [];
  learnerA.page.on('console', (message) => {
    if (message.type() === 'error') {
      expectedUnavailableConsole.push({ text: message.text(), url: message.location().url });
    }
  });
  await learnerA.page.route('**/api/assignments/task-files/**', (route) =>
    route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }),
  );
  await downloadButton.click();
  const unavailableAlert = rowA.getByRole('alert');
  await expect(unavailableAlert).toContainText('Файл задания недоступен');
  await unavailableAlert.scrollIntoViewIfNeeded();
  await expect(unavailableAlert).toBeInViewport();
  await rowA.screenshot({ path: `${evidenceDir}/a6-file-unavailable-320.png` });
  await learnerA.page.unroute('**/api/assignments/task-files/**');
  expect(expectedUnavailableConsole).toEqual([
    {
      text: 'Failed to load resource: the server responded with a status of 404 (Not Found)',
      url: new URL(`/api/assignments/task-files/${hashA}`, learnerA.page.url()).href,
    },
  ]);
  expect(learnerAFailures.counts).toMatchObject({
    consoleErrors: 1,
    pageErrors: 0,
    failedRequests: 0,
    httpServerErrors: 0,
  });

  const joinCodeV2 = await createClassWithStudents(
    page,
    `A6 file V2 ${token}`,
    [{ label: `PDF Learner B ${token}`, handle: `a6-file-b-${token}` }],
    true,
  );
  await openAssignments(page);
  await assignFromUi(page, { title, due: '2027-10-07' });
  const learnerB = await learnerAssignments(browser, joinCodeV2, `a6-file-b-${token}`);
  const rowB = learnerB.page
    .getByTestId('seat-assignments')
    .locator('li')
    .filter({ hasText: title });
  await rowB.getByRole('button', { name: title, exact: true }).click();
  await expect(rowB.getByRole('button', { name: 'Скачать файл: guide-b.txt' })).toBeVisible();
  const learnerBytesB = await learnerB.page.request.get(
    new URL(`/api/assignments/task-files/${hashB}`, learnerB.page.url()).toString(),
  );
  expect(learnerBytesB.headers()['content-type']).toContain('text/plain');
  expect(Buffer.compare(await learnerBytesB.body(), textB)).toBe(0);
  const deniedA = await learnerB.page.request.get(
    new URL(`/api/assignments/task-files/${hashA}`, learnerB.page.url()).toString(),
  );
  expect(deniedA.status()).toBe(404);
  failures.assertEmpty();
  expect(expectedUnavailableConsole).toHaveLength(1);
  expect(learnerAFailures.counts).toMatchObject({
    consoleErrors: 1,
    pageErrors: 0,
    failedRequests: 0,
    httpServerErrors: 0,
  });
  await learnerA.context.close();
  await learnerB.context.close();
});

test('Reading without an answer goes from class to student and back to the lesson report', async ({
  browser,
  page,
}) => {
  test.setTimeout(180000);
  const title = 'Как измерять освещённость';
  const instructions = 'Найдите на схеме датчик света. Подумайте, почему показания изменяются.';
  const joinCode = await createClassWithStudents(page, 'Свет и датчики', [
    { label: 'Ирина', handle: 'reading-learner' },
  ]);
  await openAssignments(page);
  await page.getByRole('button', { name: 'Выдать задание', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Назначить задание' });
  await dialog.getByRole('button', { name: 'Только изучить' }).click();
  await dialog.getByLabel('Название', { exact: true }).fill(title);
  await dialog.getByLabel('Материал для чтения').fill(instructions);
  for (const width of [320, 390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 820 });
    await expect
      .poll(() => dialog.evaluate((node) => node.scrollWidth - node.clientWidth))
      .toBeLessThanOrEqual(1);
  }
  await dialog.getByRole('button', { name: 'Выдать материал' }).click();
  await expect(dialog).toBeHidden();
  const learner = await learnerAssignments(browser, joinCode, 'reading-learner');
  try {
    await learner.page
      .getByRole('navigation', { name: 'Разделы моего обучения' })
      .getByRole('link', { name: 'Курсы', exact: true })
      .click();
    const opening = learner.page.waitForResponse(
      (response) => response.url().endsWith('/study') && response.request().method() === 'POST',
    );
    await learner.page.getByRole('button', { name: new RegExp(title) }).click();
    await expect(learner.page.getByText(instructions, { exact: true })).toBeVisible();
    expect((await opening).status()).toBe(200);
    for (const width of [320, 390, 1024, 1440]) {
      await learner.page.setViewportSize({ width, height: 820 });
      await expect
        .poll(() => learner.page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
        .toBeLessThanOrEqual(1);
    }
    await learner.page.getByRole('button', { name: 'Материал прочитан', exact: true }).click();
    await expect(
      learner.page.getByRole('button', { name: 'Снять отметку о прочтении' }),
    ).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Материалы класса' })
      .getByRole('button', { name: 'Курсы', exact: true })
      .click();
    await page.getByRole('button', { name: new RegExp(title) }).click();
    const report = page.getByRole('region', { name: 'Просмотры уроков' });
    await expect(report).toContainText('Открыли 1 из 1');
    await report.getByText('Посмотреть по ученикам').click();
    await expect(report).toContainText('Ирина');
    await expect(report).toContainText('Прочтение отмечено');
  } finally {
    await learner.context.close();
  }
});

test('Quick written work supports revision, a frozen previous attempt and a published grade', async ({
  browser,
  page,
}) => {
  test.setTimeout(180000);
  const title = 'Свойства алгоритма';
  const joinCode = await createClassWithStudents(page, 'Основы программирования', [
    { label: 'Максим', handle: 'quick-essay' },
  ]);
  await openAssignments(page);
  const teacherUrl = page.url().split('?')[0]!;
  await page.getByRole('button', { name: 'Выдать задание', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Назначить задание' });
  await dialog.getByRole('button', { name: 'Письменный ответ' }).click();
  await dialog.getByLabel('Название', { exact: true }).fill(title);
  await dialog.getByLabel('Условие', { exact: true }).fill('Назовите два свойства алгоритма.');
  await dialog.getByLabel('Максимум баллов').fill('10');
  await dialog.getByRole('button', { name: 'Выдать классу', exact: true }).click();
  await expect(dialog).toBeHidden();
  const learner = await learnerAssignments(browser, joinCode, 'quick-essay');
  try {
    const editor = learner.page.getByTestId('essay-response-editor');
    const open = learner.page.getByRole('button', {
      name: 'Открыть письменный ответ',
      exact: true,
    });
    await open.click();
    async function submit(text: string) {
      await editor.getByLabel('Ваш письменный ответ', { exact: true }).fill(text);
      const saved = learner.page.waitForResponse(
        (resp) => resp.request().method() === 'POST' && resp.url().endsWith('/submit') && resp.ok(),
      );
      await editor.getByRole('button', { name: 'Сдать ответ', exact: true }).click();
      const data = await (await saved).json();
      await expect(editor.getByRole('status')).toContainText('Ответ сдан');
      return data.attempt.id as string;
    }
    await editor.getByRole('button', { name: 'Написать ответ', exact: true }).click();
    const first = 'Дискретность.';
    const original = await submit(first);
    const cell = page.getByRole('button', { name: new RegExp('^Максим · ' + title) });
    const review = page.getByRole('region', { name: 'Проверка сдачи' });
    async function check(answer: string) {
      await page.goto(teacherUrl);
      await page
        .getByRole('navigation', { name: 'Разделы класса' })
        .getByRole('button', { name: 'Журнал', exact: true })
        .click();
      await page.getByRole('button', { name: 'Задания', exact: true }).click();
      await cell.click();
      await expect(review.getByTestId('submission-essay-text')).toHaveText(answer);
    }
    await check(first);
    await review.getByLabel('Причина возврата или исправления').fill('Добавьте второе свойство.');
    await review.getByRole('button', { name: 'Вернуть на доработку', exact: true }).click();
    await expect(review.getByText('Ревизия 1 · На доработке')).toBeVisible();
    await learner.page.reload();
    await open.click();
    await editor.getByRole('button', { name: 'Начать доработку', exact: true }).click();
    const second = 'Дискретность и определённость.';
    expect(await submit(second)).not.toBe(original);
    await check(second);
    await review.getByLabel('Баллы из 10', { exact: true }).fill('10');
    await review.getByLabel('Отзыв', { exact: true }).fill('Теперь оба свойства указаны.');
    await review.getByRole('button', { name: 'Принять и оценить', exact: true }).click();
    await expect(cell).toContainText('10/10');
    await review.getByLabel('Попытка', { exact: true }).selectOption(original);
    await expect(review.getByTestId('submission-essay-text')).toHaveText(first);
    await learner.page.reload();
    await learner.page
      .getByRole('navigation', { name: 'Разделы моего обучения' })
      .getByRole('link', { name: 'Результаты', exact: true })
      .click();
    await expect(
      learner.page.getByText('Теперь оба свойства указаны.', { exact: false }).first(),
    ).toBeVisible();
  } finally {
    await learner.context.close();
  }
});
