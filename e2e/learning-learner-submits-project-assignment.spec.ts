import { expect, test, type Browser, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import type pg from 'pg';
import { collectBrowserFailures } from './browser-failures';
import { loginWithOrganization } from './organization-login';
import { openPortalSection } from './portal-navigation';
import { e2eAdminPool, seedTeacher, type SeededTeacher } from './seed';

const evidenceDir = 'e2e/artifacts/learning/vs-002';
const workShellV1EvidenceDir = 'e2e/artifacts/learning/work-shell-v1';
const ux1a4EvidenceDir = 'e2e/artifacts/learning/ux1a4-reference-window';
const legacyStartEvidenceDir = 'e2e/artifacts/learning/a4-legacy-start-closure';
const desktopV1Viewport = { width: 1440, height: 900 } as const;
const mobileV1Viewports = [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
] as const;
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

test.beforeAll(async () => {
  admin = e2eAdminPool();
  teacher = await seedTeacher(admin, 'learning-vs-002-browser');
  mkdirSync(evidenceDir, { recursive: true });
  mkdirSync(workShellV1EvidenceDir, { recursive: true });
  mkdirSync(ux1a4EvidenceDir, { recursive: true });
  mkdirSync(legacyStartEvidenceDir, { recursive: true });
});

test.afterAll(async () => {
  await admin.end();
});

async function createPublishedProjectActivity(
  title: string,
  moduleKey = 'electronics',
  brief = 'Соберите рабочую электрическую цепь.',
  sample?: {
    readonly bytes: Buffer;
    readonly contentType: 'image/png' | 'image/jpeg' | 'image/webp';
  },
  canonicalRoot = sample !== undefined,
): Promise<void> {
  const identity = await admin.query(
    `SELECT principal_id FROM legacy_user_account_links
      WHERE tenant_id=$1 AND user_id=$2`,
    [teacher.tenantId, teacher.teacherId],
  );
  const principalId = identity.rows[0].principal_id as string;
  const authored = canonicalRoot
    ? null
    : await admin.query(
        `INSERT INTO teacher_assignments
           (tenant_id,owner_principal_id,title,brief,module_key,visibility)
         VALUES ($1,$2,$3,$4,$5,'private')
         RETURNING id`,
        [teacher.tenantId, principalId, title, brief, moduleKey],
      );
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [teacher.tenantId]);
    const created = await client.query(
      `SELECT * FROM learning_activity_create(
        $1,$2,'school','private','project',$3,$8,'completion',NULL,
        $4::jsonb,$5,NULL,NULL,$6,$7)`,
      [
        principalId,
        teacher.tenantId,
        title,
        JSON.stringify(policies),
        moduleKey,
        authored?.rows[0]?.id ?? null,
        `vs002:e2e:create:${++sequence}`,
        canonicalRoot ? brief : 'ignored',
      ],
    );
    expect(created.rows[0]).toMatchObject({ result_code: 'ok', draft_revision: 1 });
    let revision = 1;
    if (sample) {
      const media = await client.query(
        `SELECT * FROM learning_activity_draft_sample_set($1,$2,$3,$4,$5,$6)`,
        [
          principalId,
          teacher.tenantId,
          created.rows[0].activity_id,
          revision,
          sample.bytes,
          sample.contentType,
        ],
      );
      expect(media.rows[0]).toMatchObject({ result_code: 'ok', draft_revision: 2 });
      revision = Number(media.rows[0].draft_revision);
    }
    const published = await client.query(
      `SELECT * FROM learning_activity_publish($1,$2,$3,$4,$5)`,
      [
        principalId,
        teacher.tenantId,
        created.rows[0].activity_id,
        revision,
        `vs002:e2e:publish:${++sequence}`,
      ],
    );
    expect(published.rows[0]).toMatchObject({ result_code: 'ok', reused: false });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function withSyntheticBlocksStartCapability<T>(run: () => Promise<T>): Promise<T> {
  // A0 verifies the existing Blocks work shell. Enable this legacy module only
  // in the isolated browser test database while creating and opening its run.
  const baseline = await admin.query(
    `SELECT module_key,creatable,assignable,editable_evidence,submit_project_version
       FROM module_learning_capabilities
       WHERE module_key='blocks'`,
  );
  expect(baseline.rows).toHaveLength(1);
  expect(baseline.rows[0]).toMatchObject({ module_key: 'blocks', creatable: true });
  const original = {
    assignable: baseline.rows[0].assignable as boolean,
    editable_evidence: baseline.rows[0].editable_evidence as boolean,
    submit_project_version: baseline.rows[0].submit_project_version as boolean,
  };
  if (original.assignable && original.editable_evidence && original.submit_project_version)
    return await run();

  const enabled = await admin.query(
    `UPDATE module_learning_capabilities
        SET assignable=true,editable_evidence=true,submit_project_version=true
      WHERE module_key='blocks' AND creatable
      RETURNING module_key,assignable,editable_evidence,submit_project_version`,
  );
  try {
    expect(enabled.rows).toEqual([
      {
        module_key: 'blocks',
        assignable: true,
        editable_evidence: true,
        submit_project_version: true,
      },
    ]);
    return await run();
  } finally {
    if (enabled.rowCount === 1) {
      const restored = await admin.query(
        `UPDATE module_learning_capabilities
            SET assignable=$1,editable_evidence=$2,submit_project_version=$3
          WHERE module_key='blocks'
          RETURNING module_key,assignable,editable_evidence,submit_project_version`,
        [original.assignable, original.editable_evidence, original.submit_project_version],
      );
      expect(restored.rows).toEqual([{ module_key: 'blocks', ...original }]);
    }
  }
}

async function createClassWithStudents(
  page: Page,
  className: string,
  students: ReadonlyArray<{ label: string; handle: string }>,
): Promise<string> {
  await loginWithOrganization(page, teacher);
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
): Promise<string> {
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
  const assigned = page.waitForResponse(
    (response) =>
      response.url().endsWith('/learning/activity-runs') && response.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Назначить', exact: true }).click();
  await expect(dialog).toBeHidden();
  const response = await assigned;
  expect(response.ok()).toBeTruthy();
  return (await response.json()).assignmentId as string;
}

async function learnerAssignments(
  browser: Browser,
  joinCode: string,
  handle: string,
  viewport?: { readonly width: number; readonly height: number },
  bypassCSP = false,
): Promise<{ context: import('@playwright/test').BrowserContext; page: Page }> {
  const context = await browser.newContext({
    ...(viewport ? { viewport: { width: viewport.width, height: viewport.height } } : {}),
    ...(bypassCSP ? { bypassCSP: true } : {}),
  });
  const blocksRuntimeUpstream = process.env['ASA_BLOCKS_UPSTREAM_ORIGIN']?.trim();
  if (blocksRuntimeUpstream) {
    const upstreamOrigin = new URL(blocksRuntimeUpstream).origin;
    if (upstreamOrigin !== blocksRuntimeUpstream) {
      throw new Error('ASA_BLOCKS_UPSTREAM_ORIGIN must be an exact origin');
    }
    await context.route('**/internal/blocks/**', async (route) => {
      const requestUrl = new URL(route.request().url());
      const upstreamPath = requestUrl.pathname.replace(/^\/internal\/blocks/, '') || '/';
      const upstreamUrl = new URL(upstreamPath + requestUrl.search, upstreamOrigin + '/');
      const requestHeaders = { ...route.request().headers() };
      delete requestHeaders.cookie;
      delete requestHeaders.authorization;
      const response = await route.fetch({
        url: upstreamUrl.toString(),
        headers: requestHeaders,
      });
      const responseHeaders = { ...response.headers() };
      delete responseHeaders['set-cookie'];
      responseHeaders['x-frame-options'] = 'SAMEORIGIN';
      responseHeaders['content-security-policy'] = "frame-ancestors 'self'";
      await route.fulfill({ response, headers: responseHeaders });
    });
  }
  const page = await context.newPage();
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

function assignmentRow(page: Page, title: string) {
  return page.getByTestId('seat-assignments').locator('li').filter({ hasText: title });
}

async function openAssignedProject(
  browser: Browser,
  teacherPage: Page,
  moduleKey: 'electronics' | 'three-d' | 'blocks',
  options: {
    brief?: string;
    viewport?: { readonly width: number; readonly height: number };
    bypassCSP?: boolean;
    title?: string;
  } = {},
): Promise<{ context: import('@playwright/test').BrowserContext; page: Page; title: string }> {
  const token = ++sequence;
  const title = options.title ?? `A0 ${moduleKey} ${token}`;
  const handle = `a0-${moduleKey}-${token}`;
  await createPublishedProjectActivity(title, moduleKey, options.brief);
  const joinCode = await createClassWithStudents(teacherPage, `A0 ${moduleKey} ${token}`, [
    { label: `Ученик ${moduleKey} ${token}`, handle },
  ]);
  await openAssignments(teacherPage);
  await assignFromUi(teacherPage, { title, due: '2027-05-30' });

  const learner = await learnerAssignments(
    browser,
    joinCode,
    handle,
    options.viewport,
    options.bypassCSP,
  );
  const row = assignmentRow(learner.page, title);
  await expect(row).toContainText('Не начато');
  await row.getByRole('button', { name: 'Открыть', exact: true }).click();
  await expect(learner.page.getByTestId('assignment-brief-anchor')).toBeVisible({
    timeout: 60_000,
  });
  await expect(learner.page.getByTestId('assignment-brief')).toHaveCount(0);
  return { ...learner, title };
}

async function assignmentBriefRect(page: Page): Promise<{
  x: number;
  y: number;
  width: number;
  height: number;
}> {
  return page.getByTestId('assignment-brief').evaluate((element) => {
    const style = (element as HTMLElement).style;
    return {
      x: Number.parseFloat(style.left),
      y: Number.parseFloat(style.top),
      width: Number.parseFloat(style.width),
      height: Number.parseFloat(style.height),
    };
  });
}

test('learner starts the real project editor and submits one immutable attempt', async ({
  browser,
  page,
}) => {
  test.setTimeout(240_000);
  const teacherFailures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
  const title = `Светодиод и резистор VS002 ${++sequence}`;
  const className = `7А — VS002 ${sequence}`;
  const joinCode = await createClassWithStudents(page, className, [
    { label: 'Анна', handle: `anna-vs002-${sequence}` },
    { label: 'Борис', handle: `boris-vs002-${sequence}` },
  ]);
  await page
    .getByRole('navigation', { name: 'Разделы класса' })
    .getByRole('button', { name: 'Обучение', exact: true })
    .click();
  const classroomUrl = page.url();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Выдать задание', exact: true }).click();
  await page.getByRole('button', { name: 'Создать новое задание', exact: true }).click();
  const author = page.getByRole('dialog', { name: 'Новое задание класса' });
  expect(await author.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);
  const actions = author.getByRole('group', { name: 'Действия задания' });
  await expect(actions).toHaveCSS('display', 'grid');
  for (const name of ['Сохранить черновик', 'Как видит ученик', 'К выдаче']) {
    const control = actions.getByRole('button', { name, exact: true });
    await expect(control).toBeVisible();
    const bounds = (await control.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  }
  await author.getByLabel('Название задания', { exact: true }).fill(title);
  await author.getByLabel('Среда задания', { exact: true }).selectOption('electronics');
  await author.getByRole('textbox', { name: 'Содержание' }).fill('Соберите цепь со светодиодом.');
  await author.screenshot({ path: `${evidenceDir}/teacher-create-in-class-mobile.png` });
  const image = 'apps/web/public/assets/assignments/demo-robot.jpg';
  await author.getByRole('button', { name: 'Добавить содержимое' }).click();
  await author.getByLabel('Файл блока изображения', { exact: true }).setInputFiles(image);
  await author.getByRole('button', { name: 'Добавить содержимое' }).click();
  await author.getByLabel('Файл схемы или изображения', { exact: true }).setInputFiles(image);
  await author.getByRole('button', { name: 'Сохранить черновик', exact: true }).click();
  await expect(author.getByRole('button', { name: 'Предпросмотр', exact: true })).toBeEnabled();
  await author.getByRole('button', { name: 'Вернуться к классу', exact: true }).click();
  await expect(author).toBeHidden();
  await page.getByRole('button', { name: 'Выдать задание', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Назначить задание' });
  await picker.getByText('Продолжить черновик', { exact: true }).click();
  await picker.getByLabel('Черновик', { exact: true }).selectOption({ label: title });
  await picker.getByRole('button', { name: 'Открыть черновик', exact: true }).click();
  const resumed = page.getByRole('dialog', { name: 'Редактор задания класса' });
  await expect(resumed.getByLabel('Название задания', { exact: true })).toHaveValue(title);
  await resumed.getByRole('button', { name: 'Предпросмотр', exact: true }).click();
  const preview = resumed.getByRole('dialog', { name: 'Как увидит ученик' });
  await preview.getByRole('button', { name: 'Открыть крупно:' }).click();
  await page
    .getByRole('dialog', { name: 'Изображение задания:' })
    .getByRole('button', { name: 'Закрыть', exact: true })
    .click();
  await preview.getByRole('button', { name: 'Закрепить изображение:' }).click();
  await page.getByRole('button', { name: 'Закрыть окно: Материал', exact: true }).click();
  await preview.getByRole('button', { name: 'Открыть образец:' }).click();
  await page
    .getByRole('dialog', { name: 'Образец:' })
    .getByRole('button', { name: 'Закрыть', exact: true })
    .click();
  await preview.getByRole('button', { name: 'Закрыть предпросмотр' }).click();
  await resumed.getByRole('button', { name: 'К выдаче', exact: true }).click();
  await expect(resumed).toBeHidden();
  await expect(picker.getByText(title, { exact: true })).toBeVisible();
  await expect(picker.getByLabel('Весь класс', { exact: true })).toBeChecked();
  await picker.getByLabel('Срок', { exact: true }).fill('2027-05-30T18:00');
  await picker.screenshot({ path: `${evidenceDir}/teacher-confirm-assignment-mobile.png` });
  const assignmentRequest = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/learning/activity-runs'),
  );
  await picker.getByRole('button', { name: 'Опубликовать и назначить', exact: true }).click();
  expect((await assignmentRequest).postDataJSON()).toMatchObject({
    audienceType: 'whole_class',
    dueAt: await page.evaluate(() => new Date('2027-05-30T18:00').toISOString()),
  });
  await expect(picker).toBeHidden();
  await expect(page).toHaveURL(classroomUrl);
  await expect(page.getByRole('status').filter({ hasText: 'выдано всему классу' })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });

  const learner = await learnerAssignments(browser, joinCode, `anna-vs002-${sequence}`);
  const learnerFailures = collectBrowserFailures(learner.page, {
    allowAnonymousSessionProbe: true,
    allowAdminAccessProbe: true,
  });
  let row = assignmentRow(learner.page, title);
  await expect(row).toContainText('Не начато');
  await row.screenshot({ path: `${evidenceDir}/learner-not-started.png` });

  const listed = await learner.page.request.get('/api/class-join/me/assignments');
  expect(listed.ok()).toBe(true);
  const exactRun = (
    (await listed.json()) as {
      items: Array<{ title: string; activityRunId?: string | null }>;
    }
  ).items.find((item) => item.title === title)?.activityRunId;
  expect(exactRun).toMatch(/^[0-9a-f-]{36}$/i);
  const startPosts: Array<{ path: string; requestId: string }> = [];
  const legacyPosts: string[] = [];
  learner.page.on('request', (request) => {
    if (request.method() !== 'POST') return;
    const path = new URL(request.url()).pathname;
    if (/^\/api\/learning\/work\/runs\/[^/]+\/start$/.test(path)) {
      startPosts.push({
        path,
        requestId: (request.postDataJSON() as { requestId: string }).requestId,
      });
    }
    if (
      path === '/api/projects' ||
      /\/api\/class-join\/me\/assignments\/[^/]+\/(?:work|submit)$/.test(path)
    )
      legacyPosts.push(path);
  });
  await row.getByRole('button', { name: 'Открыть', exact: true }).click();
  expect(startPosts).toEqual([
    {
      path: `/api/learning/work/runs/${exactRun}/start`,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
    },
  ]);
  expect(legacyPosts).toEqual([]);
  const assignmentAnchor = learner.page.getByTestId('assignment-brief-anchor');
  const assignmentPanel = learner.page.getByTestId('assignment-brief');
  await expect(assignmentAnchor).toBeVisible();
  await expect(assignmentAnchor).toHaveAttribute('aria-expanded', 'false');
  await expect(assignmentPanel).toHaveCount(0);
  await expect(learner.page.locator('.workbench-shell')).toBeVisible({ timeout: 60_000 });
  await assignmentAnchor.click();
  await expect(assignmentPanel).toBeVisible();
  await expect(assignmentPanel.getByText(/редакц(?:ия|ии|ию|ией|ий) №/i)).toHaveCount(0);
  await assignmentAnchor.click();
  await expect(assignmentPanel).toHaveCount(0);
  await learner.page.screenshot({ path: `${evidenceDir}/real-project-editor.png` });
  const resistor = learner.page.getByRole('button', { name: 'Резистор', exact: true });
  const card = (await resistor.boundingBox())!;
  const canvas = (await learner.page.locator('.workbench-canvas').boundingBox())!;
  await learner.page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await learner.page.mouse.down();
  await learner.page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height * 0.65, {
    steps: 20,
  });
  await learner.page.mouse.up();
  await expect(learner.page.getByTestId('schematic-component')).toHaveCount(1);
  await expect(learner.page.getByTestId('assignment-brief-anchor')).toBeVisible();
  await learner.page.goto('/#/learning');
  await openPortalSection(learner.page, 'Моё обучение');
  await learner.page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Задания', exact: true })
    .click();

  row = assignmentRow(learner.page, title);
  await expect(row).toContainText('В работе');
  const startedAssignments = await learner.page.request.get('/api/class-join/me/assignments');
  expect(startedAssignments.ok()).toBe(true);
  const startedProjectId = (
    (await startedAssignments.json()) as {
      items: Array<{ title: string; projectId: string | null }>;
    }
  ).items.find((item) => item.title === title)?.projectId;
  expect(startedProjectId).toMatch(/^[0-9a-f-]{36}$/i);
  const workContext = await learner.page.request.get(
    `/api/learning/projects/${startedProjectId}/context`,
  );
  expect(workContext.ok()).toBe(true);
  expect(await workContext.json()).toMatchObject({
    state: 'ready',
    origin: { immutable: true, activityRunId: exactRun },
  });
  const legacyWork = await admin.query(
    'SELECT COUNT(*)::int AS count FROM classroom_assignment_work WHERE tenant_id=$1 AND project_id=$2',
    [teacher.tenantId, startedProjectId],
  );
  expect(legacyWork.rows[0]?.count).toBe(0);
  await expect(row.getByRole('button', { name: 'Открыть работу' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Сдать', exact: true })).toBeVisible();
  await row.screenshot({ path: `${evidenceDir}/learner-in-progress.png` });

  learner.page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('Сдать сохранённую редакцию №');
    await dialog.accept();
  });
  const exactSubmit = learner.page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      new URL(request.url()).pathname === `/api/learning/projects/${startedProjectId}/submit`,
  );
  await row.getByRole('button', { name: 'Сдать', exact: true }).click();
  expect((await exactSubmit).postDataJSON()).toMatchObject({
    clientRequestId: expect.any(String),
    expectedRevision: expect.any(Number),
  });
  expect(legacyPosts).toEqual([]);
  expect(
    (
      await admin.query(
        'SELECT COUNT(*)::int AS count FROM classroom_assignment_work WHERE tenant_id=$1 AND project_id=$2',
        [teacher.tenantId, startedProjectId],
      )
    ).rows[0]?.count,
  ).toBe(0);
  await expect(row).toContainText('Сдано');
  await expect(row.getByRole('button', { name: 'Работа сдана' })).toBeDisabled();
  await row.screenshot({ path: `${evidenceDir}/learner-submitted.png` });

  await learner.page.reload();
  await openPortalSection(learner.page, 'Моё обучение');
  await learner.page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Задания', exact: true })
    .click();
  await expect(assignmentRow(learner.page, title)).toContainText('Сдано');

  await page.reload();
  await openPortalSection(page, 'Классы');
  await page
    .getByTestId('classroom-card')
    .filter({ hasText: className })
    .locator('.classroom-row-title')
    .click();
  await openAssignments(page);
  const teacherRow = page.getByTestId('assignment-list').locator('li').filter({ hasText: title });
  await expect(teacherRow).toContainText('Назначено: 2 · Работают: 1 · Сдали: 1');
  await teacherRow.screenshot({ path: `${evidenceDir}/teacher-submitted.png` });

  teacherFailures.assertEmpty();
  learnerFailures.assertEmpty();
  await learner.context.close();
});

test('approved Account starts a Direct assignment by its exact Run without legacy work', async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  const title = `Account Direct Start ${++sequence}`;
  await createPublishedProjectActivity(title);
  const joinCode = await createClassWithStudents(page, `Account Direct ${sequence}`, []);
  await openAssignments(page);
  await assignFromUi(page, { title, due: '2027-05-30' });
  const account = await seedTeacher(admin, 'learning-account-direct-start');
  const learnerContext = await browser.newContext();
  const learner = await learnerContext.newPage();
  await loginWithOrganization(learner, account);
  await learner.goto('/#/attending');
  await learner.getByLabel('Код класса', { exact: true }).fill(joinCode);
  await learner.getByRole('button', { name: 'Войти в класс', exact: true }).click();
  await expect(learner.getByText(/Заявка в класс.*отправлена/)).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Разделы класса' })
    .getByRole('button', { name: 'Заявки', exact: true })
    .click();
  await page.getByRole('button', { name: 'Обновить заявки', exact: true }).click();
  await page.getByRole('button', { name: 'Принять заявку', exact: true }).click();
  await expect(page.locator('.learning-join-requests')).toContainText('Принята');

  await learner.reload();
  const listed = await learner.request.get('/api/class-join/account/assignments');
  expect(listed.ok()).toBe(true);
  const exactRun = (
    (await listed.json()) as { items: Array<{ title: string; activityRunId: string | null }> }
  ).items.find((item) => item.title === title)?.activityRunId;
  expect(exactRun).toMatch(/^[0-9a-f-]{36}$/i);
  const identity = await admin.query(
    `SELECT account_id,principal_id FROM legacy_user_account_links
      WHERE tenant_id=$1 AND user_id=$2`,
    [account.tenantId, account.teacherId],
  );
  const accountId = identity.rows[0].account_id as string;
  const accountPrincipalId = identity.rows[0].principal_id as string;
  expect(
    (await admin.query('SELECT * FROM auth_personal_workspace($1)', [accountId])).rows,
  ).toEqual([]);
  const missingWorkspaceStart = await learner.request.post(
    `/api/learning/work/runs/${exactRun}/start`,
    {
      headers: { origin: new URL(learner.url()).origin },
      data: { requestId: `account-no-personal:${sequence}` },
    },
  );
  expect(missingWorkspaceStart.status()).toBe(404);
  expect(await missingWorkspaceStart.json()).toMatchObject({ error: { code: 'forbidden' } });

  const personalTenant = await admin.query(
    `INSERT INTO tenants (workspace_slug,title)
     VALUES ($1,'Learning Account personal') RETURNING id`,
    [`personal-${accountId.replaceAll('-', '')}`],
  );
  const personalTenantId = personalTenant.rows[0].id as string;
  await admin.query(`INSERT INTO tenant_placements (tenant_id,mode) VALUES ($1,'SHARED_CLUSTER')`, [
    personalTenantId,
  ]);
  const personalWorkspace = await admin.query(
    `INSERT INTO workspaces (tenant_id,kind,title)
     VALUES ($1,'personal','Learning Account personal') RETURNING id`,
    [personalTenantId],
  );
  await admin.query(
    `INSERT INTO workspace_memberships (account_id,workspace_id,role)
     VALUES ($1,$2,'owner')`,
    [accountId, personalWorkspace.rows[0].id],
  );
  expect(
    (await admin.query('SELECT * FROM auth_personal_workspace($1)', [accountId])).rows,
  ).toEqual([
    {
      workspace_id: personalWorkspace.rows[0].id,
      tenant_id: personalTenantId,
      principal_id: accountPrincipalId,
    },
  ]);
  expect(personalTenantId).not.toBe(account.tenantId);
  expect(personalTenantId).not.toBe(teacher.tenantId);
  const row = learner.getByTestId('attended-assignments').locator('li').filter({ hasText: title });
  await expect(row.getByRole('button', { name: 'Открыть', exact: true })).toBeVisible();
  const legacyPosts: string[] = [];
  learner.on('request', (request) => {
    if (request.method() !== 'POST') return;
    const path = new URL(request.url()).pathname;
    if (path === '/api/projects' || /\/api\/class-join\/me\/assignments\/[^/]+\/work$/.test(path))
      legacyPosts.push(path);
  });
  const started = learner.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === `/api/learning/work/runs/${exactRun}/start`,
  );
  await row.getByRole('button', { name: 'Открыть', exact: true }).click();
  const receipt = await started;
  expect(receipt.ok()).toBe(true);
  const { projectId } = (await receipt.json()) as { projectId: string };
  expect(
    (await admin.query('SELECT tenant_id FROM projects WHERE id=$1', [projectId])).rows,
  ).toEqual([{ tenant_id: personalTenantId }]);
  await expect(learner.getByTestId('assignment-brief-anchor')).toBeVisible({ timeout: 60_000 });
  expect(legacyPosts).toEqual([]);
  expect(
    (
      await admin.query(
        'SELECT COUNT(*)::int AS count FROM classroom_assignment_work WHERE tenant_id=$1 AND project_id=$2',
        [teacher.tenantId, projectId],
      )
    ).rows[0]?.count,
  ).toBe(0);
  await learnerContext.close();
});

test('old Direct and lesson-level Course handouts cannot create an orphan Project', async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  const token = ++sequence;
  const className = `Legacy Start closure ${token}`;
  const directTitle = `Old Direct ${token}`;
  const courseTitle = `Old Course ${token}`;
  const handle = `legacy-start-${token}`;
  const joinCode = await createClassWithStudents(page, className, [
    { label: `Legacy learner ${token}`, handle },
  ]);
  const classId = (
    await admin.query(`SELECT id FROM classrooms WHERE tenant_id=$1 AND title=$2`, [
      teacher.tenantId,
      className,
    ])
  ).rows[0].id as string;
  const seatId = (
    await admin.query(
      `SELECT id FROM classroom_student_seats WHERE tenant_id=$1 AND classroom_id=$2 AND display_label=$3`,
      [teacher.tenantId, classId, `Legacy learner ${token}`],
    )
  ).rows[0].id as string;
  const teacherPrincipal = (
    await admin.query(
      `SELECT principal_id FROM legacy_user_account_links WHERE tenant_id=$1 AND user_id=$2`,
      [teacher.tenantId, teacher.teacherId],
    )
  ).rows[0].principal_id as string;
  const seatPrincipal = (
    await admin.query(`SELECT principal_id FROM student_seat_principal($1)`, [seatId])
  ).rows[0].principal_id as string;
  const authored = await admin.query(
    `INSERT INTO teacher_assignments
       (tenant_id,owner_principal_id,title,brief,module_key,visibility)
     VALUES ($1,$2,$3,'Build a circuit','electronics','private') RETURNING id`,
    [teacher.tenantId, teacherPrincipal, directTitle],
  );
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [teacher.tenantId]);
    await client.query(`SELECT teacher_assignment_hand_out($1,$2,$3,true,NULL)`, [
      teacherPrincipal,
      authored.rows[0].id,
      classId,
    ]);
    await client.query('COMMIT');
  } catch (reason) {
    await client.query('ROLLBACK');
    throw reason;
  } finally {
    client.release();
  }
  const directId = (
    await admin.query(
      `SELECT id FROM classroom_assignments WHERE tenant_id=$1 AND classroom_id=$2 AND assignment_id=$3`,
      [teacher.tenantId, classId, authored.rows[0].id],
    )
  ).rows[0].id as string;
  const course = await admin.query(
    `INSERT INTO courses (tenant_id,owner_principal_id,title,visibility)
     VALUES ($1,$2,$3,'private') RETURNING id`,
    [teacher.tenantId, teacherPrincipal, courseTitle],
  );
  const version = await admin.query(
    `INSERT INTO course_versions
       (tenant_id,course_id,version_number,title,outline,content_hash,published_by_principal_id)
     VALUES ($1,$2,1,$3,'{"sections":[]}'::jsonb,$4,$5) RETURNING id`,
    [teacher.tenantId, course.rows[0].id, courseTitle, `legacy-start-${token}`, teacherPrincipal],
  );
  const run = await admin.query(
    `INSERT INTO classroom_course_runs
       (tenant_id,classroom_id,course_id,course_version_id,title,version_number,assigned_by_principal_id)
     VALUES ($1,$2,$3,$4,$5,1,$6) RETURNING id`,
    [
      teacher.tenantId,
      classId,
      course.rows[0].id,
      version.rows[0].id,
      courseTitle,
      teacherPrincipal,
    ],
  );
  const courseHandout = await admin.query(
    `INSERT INTO classroom_assignments (tenant_id,classroom_id,status,created_by,course_run_id)
     VALUES ($1,$2,'open',$3,$4) RETURNING id`,
    [teacher.tenantId, classId, teacher.teacherId, run.rows[0].id],
  );
  await admin.query(
    `INSERT INTO classroom_course_run_lessons
       (tenant_id,run_id,source_section_id,source_lesson_id,section_title,section_position,
        title,kind,lesson_position,classroom_assignment_id,assignment_title,assignment_brief,module_key)
     VALUES ($1,$2,gen_random_uuid(),gen_random_uuid(),'Section',1,$3,'assignment',1,
             $4,$3,'Build a circuit','electronics')`,
    [teacher.tenantId, run.rows[0].id, `Old lesson ${token}`, courseHandout.rows[0].id],
  );
  const orphan = await admin.query(
    `INSERT INTO projects (tenant_id,project_scope,module_key,title,owner_principal_id)
     VALUES ($1,'personal','electronics','Unbound before request',$2) RETURNING id`,
    [teacher.tenantId, seatPrincipal],
  );
  const unboundProjectId = orphan.rows[0].id as string;
  const learner = await learnerAssignments(browser, joinCode, handle);
  const directRow = assignmentRow(learner.page, directTitle);
  await expect(directRow).toContainText('Не начато');
  await expect(directRow.getByText('Начать новую работу')).toBeVisible();
  await expect(directRow.getByRole('button', { name: 'Открыть', exact: true })).toHaveCount(0);
  await directRow.screenshot({ path: `${legacyStartEvidenceDir}/direct-unstarted.png` });
  await learner.page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Курсы', exact: true })
    .click();
  const courseRow = learner.page
    .getByTestId('seat-courses')
    .locator('li')
    .filter({ hasText: courseTitle });
  await expect(courseRow).toBeVisible();
  await courseRow.getByRole('button').click();
  await expect(
    learner.page.getByTestId('seat-course-player').getByText('Начать новую работу'),
  ).toBeVisible();
  await expect(learner.page.getByRole('button', { name: 'Начать задание' })).toHaveCount(0);
  await learner.page.getByTestId('seat-course-player').screenshot({
    path: `${legacyStartEvidenceDir}/course-lesson-unstarted.png`,
  });
  const before = await admin.query(
    `SELECT (SELECT COUNT(*)::int FROM projects WHERE owner_principal_id=$1) AS projects,
            (SELECT COUNT(*)::int FROM classroom_assignment_work WHERE seat_id=$2) AS work`,
    [seatPrincipal, seatId],
  );
  const posts = await Promise.all(
    [directId, courseHandout.rows[0].id as string].flatMap((assignmentId) =>
      [1, 2].map(() =>
        learner.page.request.post(`/api/class-join/me/assignments/${assignmentId}/work`, {
          headers: { origin: new URL(learner.page.url()).origin },
          data: { projectId: unboundProjectId, legacyOnly: true },
        }),
      ),
    ),
  );
  expect(posts.map((response) => response.status())).toEqual([409, 409, 409, 409]);
  const after = await admin.query(
    `SELECT (SELECT COUNT(*)::int FROM projects WHERE owner_principal_id=$1) AS projects,
            (SELECT COUNT(*)::int FROM classroom_assignment_work WHERE seat_id=$2) AS work`,
    [seatPrincipal, seatId],
  );
  expect(after.rows).toEqual(before.rows);

  // A historically linked Project remains visible after closing new Start.
  const courseProject = await admin.query(
    `INSERT INTO projects (tenant_id,project_scope,module_key,title,owner_principal_id)
     VALUES ($1,'personal','electronics','Previously linked Course work',$2) RETURNING id`,
    [teacher.tenantId, seatPrincipal],
  );
  for (const [assignmentId, projectId] of [
    [directId, unboundProjectId],
    [courseHandout.rows[0].id as string, courseProject.rows[0].id as string],
  ]) {
    await admin.query(
      `INSERT INTO project_drafts
         (tenant_id,project_id,document_json,revision,updated_by_principal_id)
       VALUES ($1,$2,'{"schemaVersion":1,"components":[]}'::jsonb,1,$3)`,
      [teacher.tenantId, projectId, seatPrincipal],
    );
    await admin.query(
      `INSERT INTO classroom_assignment_work (tenant_id,assignment_id,seat_id,project_id)
       VALUES ($1,$2,$3,$4)`,
      [teacher.tenantId, assignmentId, seatId, projectId],
    );
  }
  await learner.page.reload();
  await learner.page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Задания', exact: true })
    .click();
  await expect(
    assignmentRow(learner.page, directTitle).getByRole('button', { name: 'Открыть работу' }),
  ).toBeVisible();
  await learner.page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Курсы', exact: true })
    .click();
  await learner.page
    .getByTestId('seat-courses')
    .locator('li')
    .filter({ hasText: courseTitle })
    .getByRole('button')
    .click();
  await expect(
    learner.page.getByTestId('seat-course-player').getByRole('button', { name: 'Открыть работу' }),
  ).toBeVisible();
  await learner.context.close();
});

test('named audience excludes the third learner from read, start and submit', async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  const title = `Точная цепь VS002 ${++sequence}`;
  await createPublishedProjectActivity(title);
  const joinCode = await createClassWithStudents(page, `8Б — VS002 ${sequence}`, [
    { label: 'Галя', handle: `galya-vs002-${sequence}` },
    { label: 'Дима', handle: `dima-vs002-${sequence}` },
    { label: 'Егор', handle: `egor-vs002-${sequence}` },
  ]);
  await openAssignments(page);
  const assignmentId = await assignFromUi(page, {
    title,
    due: '2027-05-30',
    students: ['Галя', 'Дима'],
  });

  const excluded = await learnerAssignments(browser, joinCode, `egor-vs002-${sequence}`);
  await expect(excluded.page.getByText(title, { exact: true })).toHaveCount(0);
  const foreignProject = '123e4567-e89b-42d3-a456-426614174099';
  const statuses = await excluded.page.evaluate(
    async ({ assignmentId, foreignProject, sequence }) => {
      const post = (suffix: string, body: unknown) =>
        fetch(`/api/class-join/me/assignments/${assignmentId}/${suffix}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      const start = await post('work', { projectId: foreignProject });
      const submit = await post('submit', {
        submitted: true,
        clientRequestId: `vs002:excluded:${sequence}`,
      });
      return { start: start.status, submit: submit.status };
    },
    { assignmentId, foreignProject, sequence },
  );
  expect(statuses).toEqual({ start: 404, submit: 404 });
  await excluded.page.screenshot({ path: `${evidenceDir}/learner-excluded.png`, fullPage: true });
  await excluded.context.close();
});

test('UX1A4 keeps an exact task image in an independent desktop reference window', async ({
  browser,
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize(desktopV1Viewport);
  const teacherFailures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
  const token = ++sequence;
  const titleWithImage = `UX1A4 exact image ${token}`;
  const titleWithoutImage = `UX1A4 no image ${token}`;
  const handle = `ux1a4-${token}`;
  const imageA = readFileSync('apps/web/public/assets/assignments/demo-robot.jpg');

  await createPublishedProjectActivity(
    titleWithImage,
    'electronics',
    'Соберите схему по точному опубликованному образцу.',
    { bytes: imageA, contentType: 'image/jpeg' },
  );
  await createPublishedProjectActivity(
    titleWithoutImage,
    'electronics',
    'Задание без изображения.',
    undefined,
    true,
  );

  const joinCode = await createClassWithStudents(page, `UX1A4 ${token}`, [
    { label: `Ученик UX1A4 ${token}`, handle },
  ]);
  await openAssignments(page);
  await assignFromUi(page, { title: titleWithImage, due: '2027-06-01' });
  await assignFromUi(page, { title: titleWithoutImage, due: '2027-06-02' });

  const learner = await learnerAssignments(browser, joinCode, handle, desktopV1Viewport);
  const learnerFailures = collectBrowserFailures(learner.page, {
    allowAnonymousSessionProbe: true,
    allowAdminAccessProbe: true,
  });

  let row = assignmentRow(learner.page, titleWithImage);
  await expect(row).toContainText('Не начато');
  await row.getByRole('button', { name: 'Открыть', exact: true }).click();
  await expect(learner.page.locator('.workbench-shell')).toBeVisible({ timeout: 60_000 });

  let anchor = learner.page.getByTestId('assignment-brief-anchor');
  let brief = learner.page.getByTestId('assignment-brief');
  await expect(anchor).toHaveAttribute('aria-expanded', 'false');
  await anchor.click();
  await expect(brief).toBeVisible();

  const briefImage = brief.getByRole('img', { name: `Образец: ${titleWithImage}` });
  await expect(briefImage).toBeVisible();
  await learner.page.screenshot({
    path: `${ux1a4EvidenceDir}/assignment-brief-1440.png`,
    fullPage: false,
  });
  const briefSource = await briefImage.getAttribute('src');
  expect(briefSource).toBeTruthy();
  const briefBytes = await learner.page.request.get(
    new URL(briefSource!, learner.page.url()).toString(),
  );
  expect(briefBytes.ok()).toBe(true);
  expect(Buffer.compare(await briefBytes.body(), imageA)).toBe(0);

  const openReference = brief.getByRole('button', { name: 'Открыть отдельно', exact: true });
  await expect(openReference).toBeVisible();
  await expect(openReference).toHaveCSS('cursor', 'pointer');
  await expect(openReference).toHaveCSS('border-radius', '999px');
  await openReference.click();

  let reference = learner.page.getByTestId('task-image-reference-window');
  await expect(reference).toBeVisible();
  expect((await reference.boundingBox())!.y).toBeGreaterThan(120);
  await expect(reference).toContainText('Схема');
  const referenceImage = reference.getByTestId('task-image-reference-image');
  await expect(referenceImage).toBeVisible();
  const bodyBox = (await reference.locator('.task-image-reference-body').boundingBox())!;
  const imageBox = (await referenceImage.boundingBox())!;
  expect(imageBox.x).toBeGreaterThanOrEqual(bodyBox.x - 1);
  expect(imageBox.y).toBeGreaterThanOrEqual(bodyBox.y - 1);
  expect(imageBox.x + imageBox.width).toBeLessThanOrEqual(bodyBox.x + bodyBox.width + 1);
  expect(imageBox.y + imageBox.height).toBeLessThanOrEqual(bodyBox.y + bodyBox.height + 1);
  await learner.page.screenshot({
    path: `${ux1a4EvidenceDir}/reference-open-1440.png`,
    fullPage: false,
  });
  await expect(referenceImage).toHaveAttribute('src', briefSource!);
  const referenceBytes = await learner.page.request.get(
    new URL(briefSource!, learner.page.url()).toString(),
  );
  expect(referenceBytes.ok()).toBe(true);
  expect(Buffer.compare(await referenceBytes.body(), imageA)).toBe(0);

  await brief.getByRole('button', { name: `Открыть образец: ${titleWithImage}` }).click();
  const desktopLightbox = learner.page.getByRole('dialog', {
    name: `Образец: ${titleWithImage}`,
  });
  await expect(desktopLightbox).toBeVisible();
  const referenceBox = (await reference.boundingBox())!;
  expect(
    await learner.page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('.assignment-lightbox') !== null,
      { x: referenceBox.x + referenceBox.width / 2, y: referenceBox.y + referenceBox.height / 2 },
    ),
  ).toBe(true);
  await learner.page.screenshot({
    path: `${ux1a4EvidenceDir}/image-enlarged-1440.png`,
    fullPage: false,
  });
  await desktopLightbox.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await expect(desktopLightbox).toHaveCount(0);

  await anchor.click();
  await expect(brief).toHaveCount(0);
  await expect(reference).toBeVisible();
  await learner.page.screenshot({
    path: `${ux1a4EvidenceDir}/brief-collapsed-reference-visible-1440.png`,
    fullPage: false,
  });

  const beforeMove = (await reference.boundingBox())!;
  const drag = reference.getByTestId('task-image-reference-drag');
  const dragBox = (await drag.boundingBox())!;
  await learner.page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2);
  await learner.page.mouse.down();
  await learner.page.mouse.move(
    dragBox.x + dragBox.width / 2 - 140,
    dragBox.y + dragBox.height / 2 + 70,
    { steps: 12 },
  );
  await learner.page.mouse.up();
  const afterMove = (await reference.boundingBox())!;
  expect(afterMove.x).toBeLessThan(beforeMove.x - 40);
  expect(afterMove.y).toBeGreaterThan(beforeMove.y + 20);

  const beforeResize = (await reference.boundingBox())!;
  const resize = reference.getByTestId('task-image-reference-resize-bottom-right');
  const resizeBox = (await resize.boundingBox())!;
  await learner.page.mouse.move(
    resizeBox.x + resizeBox.width / 2,
    resizeBox.y + resizeBox.height / 2,
  );
  await learner.page.mouse.down();
  await learner.page.mouse.move(
    resizeBox.x + resizeBox.width / 2 + 100,
    resizeBox.y + resizeBox.height / 2 + 70,
    { steps: 10 },
  );
  await learner.page.mouse.up();
  const afterResize = (await reference.boundingBox())!;
  expect(afterResize.width).toBeGreaterThan(beforeResize.width + 40);
  expect(afterResize.height).toBeGreaterThan(beforeResize.height + 20);
  await learner.page.screenshot({
    path: `${ux1a4EvidenceDir}/reference-moved-resized-1440.png`,
    fullPage: false,
  });

  await drag.focus();
  await drag.press('ArrowLeft');
  const afterKeyboardMove = (await reference.boundingBox())!;
  expect(afterKeyboardMove.x).toBeLessThan(afterResize.x - 5);
  await reference.getByRole('button', { name: 'Увеличить окно схемы' }).click();
  const afterKeyboardResize = (await reference.boundingBox())!;
  expect(afterKeyboardResize.width).toBeGreaterThan(afterResize.width + 20);
  await reference.getByRole('button', { name: 'Сбросить положение схемы' }).click();
  const afterReset = (await reference.boundingBox())!;
  expect(afterReset.x).toBeGreaterThan(afterKeyboardMove.x + 20);
  expect(afterReset.width).toBeLessThan(afterKeyboardResize.width - 20);
  expect(
    await learner.page.evaluate(() =>
      window.localStorage.getItem('asa-task-image-reference-rect-v1'),
    ),
  ).toBeNull();

  await reference.getByRole('button', { name: 'Закрыть схему' }).click();
  await expect(reference).toHaveCount(0);

  await anchor.click();
  await expect(brief).toBeVisible();
  await brief.getByRole('button', { name: 'Открыть отдельно', exact: true }).click();
  reference = learner.page.getByTestId('task-image-reference-window');
  await expect(reference).toBeVisible();

  await learner.page.goto('/#/learning');
  await openPortalSection(learner.page, 'Моё обучение');
  await learner.page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Задания', exact: true })
    .click();
  row = assignmentRow(learner.page, titleWithoutImage);
  await row.getByRole('button', { name: 'Открыть', exact: true }).click();
  await expect(learner.page.locator('.workbench-shell')).toBeVisible({ timeout: 60_000 });
  await expect(learner.page.getByTestId('task-image-reference-window')).toHaveCount(0);

  anchor = learner.page.getByTestId('assignment-brief-anchor');
  brief = learner.page.getByTestId('assignment-brief');
  await anchor.click();
  await expect(brief).toBeVisible();
  await expect(brief.getByRole('button', { name: 'Открыть отдельно', exact: true })).toHaveCount(0);

  await learner.page.goto('/#/learning');
  await openPortalSection(learner.page, 'Моё обучение');
  await learner.page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Задания', exact: true })
    .click();
  row = assignmentRow(learner.page, titleWithImage);
  await row.getByRole('button', { name: 'Открыть работу', exact: true }).click();
  await expect(learner.page.locator('.workbench-shell')).toBeVisible({ timeout: 60_000 });
  for (const viewport of mobileV1Viewports) {
    await learner.page.setViewportSize(viewport);
    anchor = learner.page.getByTestId('assignment-brief-anchor');
    brief = learner.page.getByTestId('assignment-brief');
    if ((await anchor.getAttribute('aria-expanded')) !== 'true') await anchor.click();
    await expect(brief).toBeVisible();
    await expect(brief).toHaveClass(/is-mobile/);
    await expect(brief.getByRole('button', { name: 'Открыть отдельно', exact: true })).toHaveCount(
      0,
    );
    await learner.page.screenshot({
      path: `${ux1a4EvidenceDir}/assignment-brief-${viewport.width}.png`,
      fullPage: false,
    });
    await brief.getByRole('button', { name: `Открыть образец: ${titleWithImage}` }).click();
    const lightbox = learner.page.getByRole('dialog', {
      name: `Образец: ${titleWithImage}`,
    });
    await expect(lightbox).toBeVisible();
    await learner.page.screenshot({
      path: `${ux1a4EvidenceDir}/image-enlarged-${viewport.width}.png`,
      fullPage: false,
    });
    await lightbox.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await expect(lightbox).toHaveCount(0);
  }

  teacherFailures.assertEmpty();
  learnerFailures.assertEmpty();
  await learner.context.close();
});

test('A0 desktop Electronics uses a permanent anchor and compact movable task panel', async ({
  browser,
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize(desktopV1Viewport);
  const learner = await openAssignedProject(browser, page, 'electronics', {
    viewport: desktopV1Viewport,
    title: 'Исследование последовательной электрической цепи и закона Ома',
  });
  const anchor = learner.page.getByTestId('assignment-brief-anchor');
  const brief = learner.page.getByTestId('assignment-brief');

  await expect(learner.page.locator('.workbench-shell')).toBeVisible({ timeout: 60_000 });
  await expect(anchor).toBeVisible();
  await expect(anchor).toHaveAttribute('aria-expanded', 'false');
  await expect(anchor).toContainText('Задание');
  await expect(anchor).not.toContainText(learner.title);
  await expect(anchor).not.toContainText('результат ещё не опубликован');
  await expect(anchor.locator('.assignment-brief-anchor-title')).toHaveCount(0);
  await expect(brief).toHaveCount(0);
  await learner.page.screenshot({
    path: `${workShellV1EvidenceDir}/V1-electronics-anchor-1440.png`,
    fullPage: false,
  });
  await learner.page.screenshot({
    path: `${workShellV1EvidenceDir}/UX0-anchor.png`,
    fullPage: false,
  });

  const anchorBefore = (await anchor.boundingBox())!;
  await anchor.click();
  await expect(anchor).toHaveAttribute('aria-expanded', 'true');
  await expect(brief).toBeVisible();
  const header = brief.locator('.assignment-brief-header');
  const footer = brief.locator('.assignment-brief-footer');
  const compact = await assignmentBriefRect(learner.page);
  expect(compact.width).toBeGreaterThanOrEqual(360);
  expect(compact.width).toBeLessThanOrEqual(400);
  expect(compact.height).toBeGreaterThanOrEqual(260);
  expect(compact.height).toBeLessThanOrEqual(320);
  await expect(brief.locator('.assignment-brief-title')).toHaveText(learner.title);
  await expect(brief.locator('.assignment-brief-title')).toBeVisible();
  await expect(header.getByRole('button', { name: 'Отправить на проверку' })).toHaveCount(0);
  await expect(header.getByText('Сбросить', { exact: true })).toHaveCount(0);
  await expect(footer).toBeVisible();
  await expect(footer).toContainText('Сохранено');
  await expect(footer.getByRole('button', { name: 'Отправить на проверку' })).toBeVisible();
  await expect(brief).not.toContainText('результат ещё не опубликован');
  await expect(brief.getByText(/редакц(?:ия|ии|ию|ией|ий) №/i)).toHaveCount(0);
  await learner.page.screenshot({
    path: `${workShellV1EvidenceDir}/V1-electronics-panel-1440.png`,
    fullPage: false,
  });
  await learner.page.screenshot({
    path: `${workShellV1EvidenceDir}/UX0-in-progress.png`,
    fullPage: false,
  });

  await brief.getByRole('button', { name: 'Расширить задание' }).click();
  const expanded = await assignmentBriefRect(learner.page);
  expect(expanded.width).toBeGreaterThan(compact.width + 100);
  expect(expanded.height).toBeGreaterThan(compact.height + 100);
  expect(expanded.width).toBeLessThanOrEqual(Math.floor(desktopV1Viewport.width * 0.7));
  expect(expanded.height).toBeLessThanOrEqual(Math.floor((900 - 58 - 24) * 0.8));
  await learner.page.screenshot({
    path: `${workShellV1EvidenceDir}/V1-electronics-expanded-1440.png`,
    fullPage: false,
  });

  await brief.getByRole('button', { name: 'Вернуть компактный размер' }).click();
  await expect(brief.getByRole('button', { name: 'Расширить задание' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  expect(await assignmentBriefRect(learner.page)).toEqual(compact);

  const drag = brief.getByRole('button', { name: 'Переместить карточку задания' });
  const dragBox = (await drag.boundingBox())!;
  const workbench = (await learner.page.locator('.workbench-canvas').boundingBox())!;
  await learner.page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2);
  await learner.page.mouse.down();
  await learner.page.mouse.move(
    workbench.x + workbench.width * 0.58,
    workbench.y + workbench.height * 0.32,
    { steps: 20 },
  );
  await learner.page.mouse.up();
  const moved = await assignmentBriefRect(learner.page);
  expect(Math.abs(moved.x - compact.x) + Math.abs(moved.y - compact.y)).toBeGreaterThan(20);
  const anchorAfter = (await anchor.boundingBox())!;
  expect(Math.abs(anchorAfter.x - anchorBefore.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(anchorAfter.y - anchorBefore.y)).toBeLessThanOrEqual(1);
  await learner.page.screenshot({
    path: `${workShellV1EvidenceDir}/V1-electronics-moved-1440.png`,
    fullPage: false,
  });

  const resize = brief.locator('.assignment-brief-resize-bottom-right');
  const resizeBox = (await resize.boundingBox())!;
  await learner.page.mouse.move(
    resizeBox.x + resizeBox.width / 2,
    resizeBox.y + resizeBox.height / 2,
  );
  await learner.page.mouse.down();
  await learner.page.mouse.move(resizeBox.x + 120, resizeBox.y + 90, { steps: 12 });
  await learner.page.mouse.up();
  const resized = await assignmentBriefRect(learner.page);
  expect(resized.width).toBeGreaterThan(moved.width);
  expect(resized.height).toBeGreaterThan(moved.height);

  await anchor.click();
  await expect(anchor).toHaveAttribute('aria-expanded', 'false');
  await expect(brief).toHaveCount(0);
  await expect(anchor).toBeVisible();
  await anchor.click();
  await expect(brief).toBeVisible();
  expect(await assignmentBriefRect(learner.page)).toEqual(resized);

  await brief.locator('.assignment-brief-menu > summary').click();
  await brief.getByRole('button', { name: 'Сбросить положение и размер' }).click();
  expect(await assignmentBriefRect(learner.page)).toEqual({
    x: 12,
    y: 524,
    width: 380,
    height: 300,
  });

  await anchor.focus();
  await learner.page.keyboard.press('Enter');
  await expect(anchor).toHaveAttribute('aria-expanded', 'false');
  await learner.page.keyboard.press('Enter');
  await expect(anchor).toHaveAttribute('aria-expanded', 'true');
  await expect(learner.page.locator('.workbench-shell')).toBeVisible();
  await learner.context.close();
});

test('A0 3D shell keeps anchor and panel above the editor while tools remain interactive', async ({
  browser,
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize(desktopV1Viewport);
  const learner = await openAssignedProject(browser, page, 'three-d', {
    viewport: desktopV1Viewport,
  });
  const anchor = learner.page.getByTestId('assignment-brief-anchor');
  const brief = learner.page.getByTestId('assignment-brief');
  const viewport = learner.page.getByTestId('asa3d-viewport');

  await expect(viewport).toBeVisible({ timeout: 60_000 });
  await expect(viewport).toHaveAttribute('data-runtime-ready', 'true', { timeout: 60_000 });
  await expect(anchor).toHaveAttribute('aria-expanded', 'false');
  await expect(brief).toHaveCount(0);
  await anchor.click();
  await expect(brief).toBeVisible();
  await expect(anchor).toBeVisible();

  const tool = learner.page.getByRole('button', { name: 'Параллелепипед', exact: true });
  await expect(tool).toBeVisible();
  const briefBox = (await brief.boundingBox())!;
  const toolBox = (await tool.boundingBox())!;
  const toolPoint = {
    x: toolBox.x + toolBox.width / 2,
    y: toolBox.y + toolBox.height / 2,
  };
  expect(
    toolPoint.x >= briefBox.x &&
      toolPoint.x <= briefBox.x + briefBox.width &&
      toolPoint.y >= briefBox.y &&
      toolPoint.y <= briefBox.y + briefBox.height,
  ).toBe(false);

  await tool.click();
  await expect(viewport).toHaveAttribute('data-selected-node-id', /.+/);
  await learner.page.screenshot({
    path: `${workShellV1EvidenceDir}/V1-three-d-panel-1440.png`,
    fullPage: false,
  });
  await learner.context.close();
});

test('A0 Blocks keeps anchor and panel topmost over fullscreen Scratch', async ({
  browser,
  page,
}) => {
  test.setTimeout(300_000);
  await page.setViewportSize(desktopV1Viewport);
  const learner = await withSyntheticBlocksStartCapability(() =>
    openAssignedProject(browser, page, 'blocks', {
      viewport: desktopV1Viewport,
    }),
  );
  const anchor = learner.page.getByTestId('assignment-brief-anchor');
  const brief = learner.page.getByTestId('assignment-brief');
  const fullscreen = learner.page.locator('[data-asa-blocks-fullscreen]');

  await expect(fullscreen).toBeVisible({ timeout: 60_000 });
  const loadingOverlay = learner.page.locator('[data-asa-blocks-loading-overlay]');
  const runtimeFrame = learner.page.locator('iframe[title="Scratch runtime"]');
  await expect(loadingOverlay).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  await expect(runtimeFrame).toBeVisible({ timeout: 60_000 });
  await expect(anchor).toHaveAttribute('aria-expanded', 'false');
  await expect(brief).toHaveCount(0);

  const anchorBox = (await anchor.boundingBox())!;
  const anchorTopmost = await learner.page.evaluate(
    ({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return Boolean(element?.closest('[data-testid="assignment-brief-anchor"]'));
    },
    { x: anchorBox.x + anchorBox.width / 2, y: anchorBox.y + anchorBox.height / 2 },
  );
  expect(anchorTopmost).toBe(true);

  await anchor.click();
  await expect(brief).toBeVisible();
  await expect(anchor).toBeVisible();
  const box = (await brief.boundingBox())!;
  const panelTopmost = await learner.page.evaluate(
    ({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return Boolean(element?.closest('[data-testid="assignment-brief"]'));
    },
    { x: box.x + Math.min(120, box.width / 2), y: box.y + 24 },
  );
  expect(panelTopmost).toBe(true);

  await expect(fullscreen).toHaveCSS('z-index', '1000');
  await expect(brief).toHaveCSS('z-index', '1100');
  await expect(anchor).toHaveCSS('z-index', '1110');
  await learner.page.screenshot({
    path: `${workShellV1EvidenceDir}/V1-blocks-overlay-1440.png`,
    fullPage: false,
  });
  await learner.context.close();
});

test('A0 mobile shell uses a permanent bottom anchor and bounded sheet at 390 and 320', async ({
  browser,
  page,
}) => {
  test.setTimeout(240_000);
  const longBrief = Array.from(
    { length: 36 },
    (_, index) =>
      `Шаг ${index + 1}: соберите и проверьте учебную цепь, затем зафиксируйте результат.`,
  ).join('\n');
  const learner = await openAssignedProject(browser, page, 'electronics', {
    brief: longBrief,
  });
  await learner.page.setViewportSize(mobileV1Viewports[0]);
  const anchor = learner.page.getByTestId('assignment-brief-anchor');
  const brief = learner.page.getByTestId('assignment-brief');

  await expect(anchor).toBeVisible();
  await expect(anchor).toHaveAttribute('aria-expanded', 'false');
  await expect(brief).toHaveCount(0);
  await learner.page.screenshot({
    path: `${workShellV1EvidenceDir}/V1-mobile-anchor-390.png`,
    fullPage: false,
  });

  for (const viewport of mobileV1Viewports) {
    await learner.page.setViewportSize(viewport);
    await expect(anchor).toBeVisible();
    if ((await anchor.getAttribute('aria-expanded')) === 'true') await anchor.click();
    await expect(anchor).toHaveAttribute('aria-expanded', 'false');
    await expect(brief).toHaveCount(0);

    await anchor.click();
    await expect(anchor).toHaveAttribute('aria-expanded', 'true');
    await expect(brief).toBeVisible();
    await expect(brief).toHaveClass(/is-mobile/);
    await expect(brief.getByRole('button', { name: 'Переместить карточку задания' })).toHaveCount(
      0,
    );
    await expect(brief.locator('.assignment-brief-resize')).toHaveCount(0);
    await expect(brief.locator('.assignment-brief-body')).toHaveCSS('overflow-y', 'auto');

    const panelBox = (await brief.boundingBox())!;
    expect(panelBox.x).toBeGreaterThanOrEqual(7);
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(viewport.width - 7);
    expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(viewport.height + 1);
    expect(
      await learner.page.evaluate(
        () =>
          document.documentElement.scrollWidth <= window.innerWidth &&
          document.body.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);

    await learner.page.screenshot({
      path: `${workShellV1EvidenceDir}/V1-mobile-panel-${viewport.width}.png`,
      fullPage: false,
    });
    await learner.page.screenshot({
      path: `${workShellV1EvidenceDir}/UX0-mobile-${viewport.width}.png`,
      fullPage: false,
    });

    await anchor.click();
    await expect(anchor).toHaveAttribute('aria-expanded', 'false');
    await expect(brief).toHaveCount(0);
    await expect(anchor).toBeVisible();
  }

  await learner.context.close();
});
