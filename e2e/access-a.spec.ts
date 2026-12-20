import { expect, test, type Page, type APIRequestContext } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { closeAssignmentPreview, previewAssignmentAs } from './learning-authoring-navigation';
import { e2eAdminPool } from './seed';
import {
  openPortalSection,
  portalSection,
  openAccountMenu,
  openAccountSettings,
  accountMenu,
} from './portal-navigation';

const evidence = 'e2e/artifacts/owner-preview/access-a';
const origin = 'http://127.0.0.1:4612';
const admin = e2eAdminPool();
let teacherCookie = '';
let teacherEmail = '';
let classId = '';
let classCode = '';
test.describe.configure({ mode: 'serial' });
test.beforeAll(() => mkdirSync(evidence, { recursive: true }));
test.afterAll(async () => {
  await admin.end();
});
async function shot(page: Page, name: string) {
  await page.evaluate(async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    window.scrollTo(0, 0);
    // Capture the settled keyboard skip-link, not a frame of its blur transition.
    await Promise.all(
      (document.querySelector('.skip-link')?.getAnimations() ?? []).map((a) =>
        a.finished.catch(() => undefined),
      ),
    );
  });
  await page.screenshot({ path: `${evidence}/${name}.png`, fullPage: true });
}
async function mutation(request: APIRequestContext, path: string, data: unknown, cookie?: string) {
  const response = await request.post(path, {
    headers: { origin, 'idempotency-key': crypto.randomUUID(), ...(cookie ? { cookie } : {}) },
    data,
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}
async function register(page: Page, label: string) {
  const unique = crypto.randomUUID().replaceAll('-', '').slice(0, 18);
  await page.goto('/#/');
  await page.getByRole('button', { name: 'Создать аккаунт', exact: true }).first().click();
  await page.getByLabel('Email', { exact: true }).fill(`${unique}@access-browser.test`);
  await page.getByLabel('Отображаемое имя', { exact: true }).fill(label);
  await page.getByLabel('Дата рождения').fill('1990-04-12');
  await page.getByLabel('Пароль', { exact: true }).fill(`Strong-${unique}-Password`);
  await page.getByRole('checkbox', { name: 'Я не робот' }).press('Space');
  await expect(page.getByRole('checkbox', { name: 'Я не робот' })).toBeChecked();
  await page.getByRole('button', { name: 'Создать аккаунт', exact: true }).click();
  await expect(page.getByRole('main', { name: 'Главная', exact: true })).toBeVisible();
  const response = await page.request.get('/api/auth/me');
  expect(response.ok()).toBeTruthy();
  return response.json();
}
async function panel(page: Page, name: string) {
  const select = page.getByRole('combobox', { name: 'Выбрать раздел настроек' });
  if (await select.isVisible()) await select.selectOption({ label: name });
  else await page.getByLabel('Разделы настроек').getByRole('button', { name, exact: true }).click();
}

test('A–E: register, personal project, profile/avatar, explicit teaching, independent class', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto('/#/');
  await expect(
    page.getByRole('button', { name: 'Создать аккаунт', exact: true }).first(),
  ).toBeVisible();
  await shot(page, 'A-public');
  const session = await register(page, 'Преподаватель Access A');
  teacherEmail = session.user.email as string;
  expect(session.activeWorkspace.kind).toBe('personal');
  expect(session.workspaces.every((w: { kind: string }) => w.kind === 'personal')).toBe(true);
  await expect(portalSection(page, 'Классы')).toHaveCount(0);
  const knowledge = page
    .locator('.portal-header')
    .getByRole('link', { name: 'Знания', exact: true });
  await expect(knowledge).toBeVisible();
  await expect(knowledge).toHaveAttribute('href', '/#/knowledge');
  await expect(page.locator('.access-personal-start')).toHaveCount(0);
  await shot(page, 'A-new-personal-account');
  await page.locator('.portal-header .portal-quick-create > summary').click();
  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/projects') && response.request().method() === 'POST',
  );
  await page
    .locator('.portal-header .portal-quick-create')
    .getByRole('button', { name: /Электрическая цепь/ })
    .click();
  const creation = await created;
  expect(creation.ok(), await creation.text()).toBeTruthy();
  const project = (await creation.json()).project;
  await expect(page).toHaveURL(new RegExp(project.id));
  await expect(page.locator('.workbench-shell')).toBeVisible();
  await shot(page, 'B-personal-project');
  await page.goto('/#/account');
  await page.getByLabel(/^Отображаемое имя/).fill('Имя без смены прав');
  await page.getByRole('button', { name: 'Сохранить изменения', exact: true }).click();
  await expect(page.getByText('Изменения сохранены.', { exact: true })).toBeVisible();
  const avatarWrites: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/account/avatar') && request.method() === 'PATCH')
      avatarWrites.push(request.url());
  });
  await page.getByRole('button', { name: 'Выбрать аватар', exact: true }).click();
  const avatarDialog = page.getByRole('dialog', { name: 'Выберите аватар', exact: true });
  await avatarDialog
    .getByRole('button', { name: /^Выбрать:/ })
    .nth(1)
    .click();
  await expect(avatarDialog).toBeVisible();
  const avatarBefore = await page.request.get('/api/account/avatar');
  expect(avatarBefore.ok(), await avatarBefore.text()).toBeTruthy();
  expect((await avatarBefore.json()).avatarDataUrl).toBeNull();
  expect(avatarWrites).toHaveLength(0);
  const avatarSaved = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/account/avatar') && response.request().method() === 'PATCH',
  );
  await avatarDialog.getByRole('button', { name: 'Использовать', exact: true }).click();
  const avatarResponse = await avatarSaved;
  expect(avatarResponse.ok(), await avatarResponse.text()).toBeTruthy();
  const savedAvatar = (await avatarResponse.json()).avatarDataUrl;
  expect(savedAvatar).toMatch(/^data:image\/webp;base64,/);
  await expect(avatarDialog).toBeHidden();
  expect(avatarWrites).toHaveLength(1);
  await expect(page.getByRole('img', { name: 'Аватар', exact: true })).toHaveAttribute(
    'src',
    savedAvatar,
  );
  const avatarStored = await page.request.get('/api/account/avatar');
  expect(avatarStored.ok(), await avatarStored.text()).toBeTruthy();
  expect((await avatarStored.json()).avatarDataUrl).toBe(savedAvatar);
  const unchanged = await (await page.request.get('/api/auth/me')).json();
  expect(
    unchanged.capabilities.some((c: { capability: string }) => c.capability === 'educator'),
  ).toBe(false);
  await shot(page, 'C-profile-no-role-change');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('combobox', { name: 'Выбрать раздел настроек' })).toBeVisible();
  await shot(page, 'C-mobile-profile');
  await page.setViewportSize({ width: 1366, height: 900 });
  await panel(page, 'Материалы и классы');
  await page
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { name: 'Классы', exact: true }) })
    .getByRole('button', { name: 'Подключить', exact: true })
    .click();
  await expect(portalSection(page, 'Классы')).toBeVisible();
  await shot(page, 'D-teaching-capability');
  await openPortalSection(page, 'Классы');
  await page
    .getByRole('button', { name: /^Создать(?: новый)? класс$/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: 'Создать класс' });
  await dialog.getByLabel('Название класса').fill('Независимый класс Access A');
  await dialog.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page
    .getByTestId('classroom-card')
    .filter({ hasText: 'Независимый класс Access A' })
    .locator('.classroom-row-title')
    .click();
  await page.locator('.classroom-code-chip').click();
  classCode = (await page.locator('.classroom-code-chip').innerText()).trim();
  classId = /classrooms\/([a-f0-9-]+)/.exec(page.url())![1]!;
  teacherCookie = `asa_session=${(await page.context().cookies()).find((c) => c.name === 'asa_session')!.value}`;
  const context = await admin.query(
    'SELECT lc.kind,lc.school_id FROM classrooms c JOIN learning_contexts lc ON lc.id=c.school_id WHERE c.id=$1',
    [classId],
  );
  expect(context.rows[0]).toEqual({ kind: 'independent_teaching', school_id: null });
  expect((await (await page.request.get(`/api/projects/${project.id}`)).json()).project.id).toBe(
    project.id,
  );
  await shot(page, 'E-independent-class');
});

test('F: author without teaching creates and opens own material, no roster', async ({ page }) => {
  await register(page, 'Только автор');
  await page.goto('/#/account');
  await panel(page, 'Материалы и классы');
  await page.getByRole('button', { name: 'Подключить авторство', exact: true }).click();
  await expect(portalSection(page, 'Курсы и задания')).toBeVisible();
  await expect(portalSection(page, 'Классы')).toHaveCount(0);
  await openPortalSection(page, 'Курсы и задания');
  await page.getByRole('button', { name: /Новое задание/ }).click();
  await page.getByLabel('Название задания').fill('Личный материал автора');
  await page
    .getByLabel('Содержание', { exact: true })
    .fill('Самостоятельный текст без доступа к ученикам.');
  // A project without a medium must not silently become a reading.
  const project = page
    .getByRole('group', { name: 'Тип задания' })
    .getByRole('button', { name: 'Проект', exact: true });
  await project.click();
  const createAssignment = page.getByRole('button', { name: 'Сохранить черновик', exact: true });
  await createAssignment.click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Выберите среду для проекта.' }),
  ).toBeVisible();
  await expect(project).toHaveAttribute('aria-pressed', 'true');
  await expect(createAssignment).toBeEnabled();
  await expect(page.getByText('Черновик сохранён. Ученики увидят его после выдачи.')).toHaveCount(
    0,
  );
  const material = page.getByRole('button', { name: 'Материал', exact: true });
  await material.click();
  await expect(material).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Название материала')).toHaveValue('Личный материал автора');
  await expect(page.getByRole('button', { name: 'Выбрать класс', exact: true })).toHaveCount(0);
  await createAssignment.click();
  await expect(page.getByText('Черновик сохранён. Ученики увидят его после выдачи.')).toBeVisible();
  await previewAssignmentAs(page, 'draft');
  await expect(
    page.getByRole('dialog', { name: 'Как увидит ученик' }).getByTestId('learner-preview'),
  ).toContainText('Самостоятельный текст');
  await closeAssignmentPreview(page);
  await page.getByRole('button', { name: 'Курсы', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Добавить демо-курс', exact: true })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: 'Создать курс', exact: true }).click();
  const courseForm = page.getByRole('dialog', { name: 'Новый курс' });
  await courseForm.getByLabel('Название', { exact: true }).fill('Курс только автора');
  await courseForm.getByRole('button', { name: 'Создать курс', exact: true }).click();
  const courseEditor = page.getByTestId('course-editor');
  await expect(courseEditor).toBeVisible();
  await expect(courseEditor.getByRole('button', { name: 'Доступ', exact: true })).toHaveCount(0);
  expect((await page.request.post('/api/courses/demo')).status()).toBe(403);
  await courseEditor.getByRole('button', { name: 'Курсы', exact: true }).click();
  const courseRow = page
    .getByTestId('courses-list')
    .locator('li')
    .filter({ hasText: 'Курс только автора' });
  await courseRow.getByRole('button', { name: 'Ещё: Курс только автора', exact: true }).click();
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Архивировать', exact: true }).click();
  await expect(
    page.getByTestId('courses-list').filter({ hasText: 'Курс только автора' }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Архив', exact: true }).click();
  const archivedRow = page
    .getByTestId('courses-list')
    .locator('li')
    .filter({ hasText: 'Курс только автора' });
  await expect(archivedRow).toBeVisible();
  await archivedRow.getByRole('button', { name: 'Восстановить', exact: true }).click();
  await page.getByRole('button', { name: 'Активные', exact: true }).click();
  await expect(
    page.getByTestId('courses-list').locator('li').filter({ hasText: 'Курс только автора' }),
  ).toBeVisible();
  expect((await page.request.get(`/api/classrooms/${classId}/roster`)).status()).toBe(403);
  await shot(page, 'F-author-only');
});

test('G, I, J: Account learner owns learning, forbidden staff link, mixed contexts remain separate', async ({
  page,
  browser,
}) => {
  await register(page, 'Ученик и преподаватель');
  await openPortalSection(page, 'Моё обучение');
  await page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Классы', exact: true })
    .click();
  await page.getByLabel('Код класса', { exact: true }).fill(classCode);
  await page.getByRole('button', { name: 'Войти в класс', exact: true }).click();
  await expect(page.getByText(/Заявка в класс.*отправлена/)).toBeVisible();
  expect((await page.request.get(`/api/classrooms/${classId}/roster`)).status()).toBe(403);
  const staffContext = await browser.newContext();
  await staffContext.addCookies([
    { name: 'asa_session', value: teacherCookie.split('=')[1]!, url: origin },
  ]);
  const staff = await staffContext.newPage();
  await staff.goto(`${origin}/#/classrooms/${classId}`);
  await staff.getByRole('button', { name: 'Заявки', exact: true }).click();
  await staff.getByRole('button', { name: 'Обновить заявки', exact: true }).click();
  await staff.getByRole('button', { name: 'Принять заявку', exact: true }).click();
  await expect(staff.locator('.learning-join-requests')).toContainText('Принята');
  await staffContext.close();
  await page.reload();

  await expect(page.locator('.attended-list')).toContainText('Независимый класс Access A');
  const task = await mutation(
    page.request,
    '/api/assignments',
    {
      title: 'Практика ученика Access A',
      brief: 'Соберите цепь',
      goal: null,
      moduleKey: 'electronics',
    },
    teacherCookie,
  );
  const activity = await mutation(
    page.request,
    '/api/learning/activities',
    {
      requestId: crypto.randomUUID(),
      kind: 'project',
      title: 'Практика ученика Access A',
      instructions: 'Соберите цепь',
      scope: 'personal',
      visibility: 'private',
      sourceTeacherAssignmentId: task.id,
      resultMode: 'completion',
      maxPoints: null,
      moduleKey: 'electronics',
      policies: {
        attemptPolicy: { maxAttempts: 1 },
        resultSelectionPolicy: { mode: 'latest' },
        completionPolicy: { mode: 'submission' },
        latePolicy: { mode: 'allow_mark_late' },
        assessmentPolicy: { mode: 'manual' },
        feedbackReleasePolicy: { mode: 'after_review' },
      },
    },
    teacherCookie,
  );
  const version = await mutation(
    page.request,
    `/api/learning/activities/${activity.id}/publish`,
    { expectedRevision: 1, requestId: crypto.randomUUID() },
    teacherCookie,
  );
  await mutation(
    page.request,
    `/api/classrooms/${classId}/learning/activity-runs`,
    {
      activityVersionId: version.id,
      audienceType: 'whole_class',
      seatIds: [],
      dueAt: null,
      requestId: crypto.randomUUID(),
    },
    teacherCookie,
  );
  await page.reload();
  await page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Задания', exact: true })
    .click();
  await expect(page.getByTestId('attended-assignments')).toContainText('Практика ученика Access A');
  await expect(page.getByRole('navigation', { name: 'Разделы моего обучения' })).toContainText(
    'Завершённое',
  );
  await shot(page, 'G-account-learning');
  await page.goto(`/#/classrooms/${classId}`);
  await expect(
    page.getByRole('heading', { name: 'Доступ к управлению классом закрыт' }),
  ).toBeVisible();
  expect((await page.request.get(`/api/classrooms/${classId}/roster`)).status()).toBe(403);
  await shot(page, 'I-learner-forbidden-staff');
  await page.goto('/#/account');
  await panel(page, 'Материалы и классы');
  await page
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { name: 'Классы', exact: true }) })
    .getByRole('button', { name: 'Подключить', exact: true })
    .click();
  await openPortalSection(page, 'Классы');
  await expect(
    page.getByRole('button', { name: /^Создать(?: новый)? класс$/ }).first(),
  ).toBeVisible();
  const denied = await page.request.get(`/api/classrooms/${classId}/roster`);
  expect([403, 404]).toContain(denied.status());
  await openPortalSection(page, 'Моё обучение');
  await page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Классы', exact: true })
    .click();
  await expect(page.locator('.attended-list')).toContainText('Независимый класс Access A');
  await expect(portalSection(page, 'Классы')).toBeVisible();
  await shot(page, 'J-mixed-account-scopes');
});

test('H: short Student Code, reusable access cards, profile, logout and learner isolation', async ({
  page,
  browser,
}) => {
  const first = await mutation(
    page.request,
    `/api/classrooms/${classId}/seats`,
    { displayLabel: 'Первый ученик', safeMode: true },
    teacherCookie,
  );
  const second = await mutation(
    page.request,
    `/api/classrooms/${classId}/seats`,
    { displayLabel: 'Второй ученик', safeMode: true },
    teacherCookie,
  );
  expect(first.student.studentCode).toMatch(
    /^[2346789ACDEFGHJKMNPQRTUVWXYacdefghjkmnpqrtuvwxy]{6}$/,
  );
  expect(second.student.studentCode).toMatch(
    /^[2346789ACDEFGHJKMNPQRTUVWXYacdefghjkmnpqrtuvwxy]{6}$/,
  );
  expect(second.student.studentCode).not.toBe(first.student.studentCode);
  const privateTeacherNote = 'Личное замечание преподавателя только первому ученику';

  // Teacher can reopen the same printable cards later; printing is not tied to creation response.
  const teacherContext = await browser.newContext();
  await teacherContext.addCookies([
    { name: 'asa_session', value: teacherCookie.slice('asa_session='.length), url: origin },
  ]);
  const teacherPage = await teacherContext.newPage();
  await teacherPage.setViewportSize({ width: 1440, height: 900 });
  await teacherPage.goto(`${origin}/#/classrooms/${classId}`);
  const mixedRosterResponse = await teacherPage.request.get(`/api/classrooms/${classId}/roster`);
  expect(mixedRosterResponse.status(), await mixedRosterResponse.text()).toBe(200);
  const mixedRoster = (await mixedRosterResponse.json()).items as Array<{
    id: string;
    displayLabel: string;
    loginMethod: 'account' | 'student_code';
    studentCode: string | null;
    loginHandle: string | null;
  }>;
  const accountOnly = mixedRoster.find((student) => student.loginMethod === 'account');
  expect(
    accountOnly,
    'earlier Account admission must be present in this mixed class',
  ).toBeDefined();
  expect(accountOnly!.studentCode).toBeNull();
  expect(accountOnly!.loginHandle).toBeNull();
  expect(JSON.stringify(mixedRoster)).not.toContain('acc:');
  const accountRow = teacherPage
    .locator('.classroom-roster-row')
    .filter({ hasText: accountOnly!.displayLabel });
  await expect(accountRow).toContainText('Аккаунт');
  await expect(accountRow.locator('.classroom-login-handle')).toHaveCount(0);
  await expect(
    accountRow.getByRole('button', {
      name: 'Изменить код ученика',
      exact: true,
      includeHidden: true,
    }),
  ).toBeDisabled();
  await teacherPage.getByRole('button', { name: 'Карточки доступа', exact: true }).click();
  const cards = teacherPage.getByRole('dialog').filter({
    has: teacherPage.getByRole('heading', { name: 'Карточки доступа', exact: true }),
  });
  await expect(cards).toContainText('Первый ученик');
  await expect(cards).toContainText('Второй ученик');
  await expect(cards).toContainText(first.student.studentCode);
  await expect(cards).toContainText(second.student.studentCode);
  await expect(cards).toContainText(classCode);
  await expect(cards).not.toContainText('acc:');
  const accountCard = cards
    .locator('.student-access-card.is-account-entry')
    .filter({ hasText: accountOnly!.displayLabel });
  await expect(accountCard).toContainText('Вход через аккаунт');
  await expect(accountCard).toContainText('Войдите в ASA Lab');
  await expect(accountCard.locator('.student-access-student-code code')).toHaveCount(0);
  await cards.locator('.student-access-selection summary').click();
  await expect(cards.locator('.student-access-selector')).not.toContainText('acc:');
  await expect(cards.locator('.student-access-selector')).toContainText('Вход через аккаунт');
  const portalOrigin = await teacherPage.evaluate(() => window.location.origin);
  const portalHost = new URL(portalOrigin).host;
  await expect(cards).toContainText(portalHost);
  await expect(cards.getByText('/#/join-class', { exact: false })).toHaveCount(0);
  const firstCard = cards
    .locator('.student-access-card')
    .filter({ hasText: first.student.studentCode });
  const secondCard = cards
    .locator('.student-access-card')
    .filter({ hasText: second.student.studentCode });
  for (const card of [firstCard, secondCard]) {
    await expect(card.getByTestId('class-join-qr')).toHaveCount(1);
    const qrUrl = (await card.getAttribute('data-qr-url')) ?? '';
    expect(qrUrl).toBe(`${portalOrigin}/#/join-class?code=${encodeURIComponent(classCode)}`);
    expect(qrUrl).not.toContain(first.student.studentCode);
    expect(qrUrl).not.toContain(second.student.studentCode);
  }
  for (const width of [1440, 1024, 390, 320]) {
    await teacherPage.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
    await expect(cards.getByRole('button', { name: /^Распечатать/ })).toBeVisible();
    const layout = await teacherPage.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>('.student-access-dialog')!;
      const bounds = dialog.getBoundingClientRect();
      const outside = Array.from(document.querySelectorAll<HTMLElement>('body *'))
        .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1)
        .map((element) => ({
          selector: `${element.tagName.toLowerCase()}.${Array.from(element.classList).join('.')}`,
          inDialog: dialog.contains(element),
        }))
        .slice(0, 12);
      return {
        left: bounds.left,
        right: bounds.right,
        dialogOverflow: dialog.scrollWidth - dialog.clientWidth,
        dialogEscapes: Array.from(dialog.querySelectorAll<HTMLElement>('*'))
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return rect.left < -1 || rect.right > window.innerWidth + 1;
          })
          .map(
            (element) =>
              `${element.tagName.toLowerCase()}.${Array.from(element.classList).join('.')}`,
          ),
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        outside,
      };
    });
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(width);
    expect(layout.dialogOverflow).toBeLessThanOrEqual(1);
    expect(layout.dialogEscapes).toEqual([]);
    if (layout.pageOverflow > 0) {
      console.info(`Access cards ${width}px: background page overflow`, layout);
    }
    await shot(teacherPage, `H-reusable-access-cards-${width}`);
  }
  await cards.getByRole('button', { name: 'Закрыть', exact: true }).last().click();
  await expect(
    teacherPage.getByRole('heading', { name: 'Карточки доступа', exact: true }),
  ).toHaveCount(0);
  await teacherPage.getByRole('button', { name: 'Карточки доступа', exact: true }).click();
  await expect(
    teacherPage.getByRole('heading', { name: 'Карточки доступа', exact: true }),
  ).toBeVisible();
  await teacherPage
    .getByRole('dialog')
    .getByRole('button', { name: 'Закрыть', exact: true })
    .last()
    .click();
  await teacherContext.close();

  async function enter(studentCode: string, width: 390 | 320) {
    await page.setViewportSize({ width, height: width === 320 ? 720 : 844 });
    await page.goto(`/#/join-class?code=${encodeURIComponent(classCode)}`);
    await expect(page.getByLabel('Код ученика', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Код класса', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Продолжить', exact: true })).toHaveCount(0);
    await expect(
      page.getByText('Преподаватель: Имя без смены прав', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(teacherEmail, { exact: true })).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    if (width === 390) await shot(page, 'H-qr-join-390');
    await page.getByLabel('Код ученика', { exact: true }).fill(studentCode);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await page.setViewportSize({ width: 1366, height: 900 });
    await expect(portalSection(page, 'Главная')).toBeVisible();
    await expect(portalSection(page, 'Настройки учебного профиля')).not.toBeVisible();
    await openAccountMenu(page);
    await expect(
      accountMenu(page).getByRole('button', { name: 'Настройки', exact: true }),
    ).toBeVisible();
    await page.locator('.portal-account > summary').click();
  }
  await enter(first.student.studentCode, 390);
  await openPortalSection(page, 'Главная');
  await expect(page.getByRole('main', { name: 'Главная', exact: true })).toBeVisible();
  // First real sign-in creates the Seat principal. Give this active learner
  // a real teacher note; do not manufacture principal rows in the fixture.
  const award = await page.request.put(
    `/api/classrooms/${classId}/students/${first.student.id}/awards/careful-work`,
    {
      headers: { origin, cookie: teacherCookie },
      data: { granted: true, note: privateTeacherNote },
    },
  );
  expect(award.ok(), await award.text()).toBeTruthy();
  await openPortalSection(page, 'Моё обучение');
  await expect(page.getByRole('heading', { name: 'Моё обучение', exact: true })).toBeVisible();
  await expect(page.getByText('Класс «Независимый класс Access A»', { exact: true })).toBeVisible();
  const previousToken = (await page.context().cookies()).find(
    (cookie) => cookie.name === 'asa_student_session',
  )!.value;
  const work = await mutation(page.request, '/api/projects', {
    scope: 'personal',
    module: 'electronics',
    title: 'Секретная работа первого',
  });
  await openPortalSection(page, 'Мои проекты');
  await expect(page.getByText('Секретная работа первого', { exact: true }).first()).toBeVisible();
  await openAccountSettings(page);
  await expect(page.getByText(privateTeacherNote, { exact: true })).toBeVisible();
  await shot(page, 'H-first-seat-profile');
  await page.evaluate(() => {
    sessionStorage.setItem('asa-seat-notes:synthetic-first-seat', 'private first learner draft');
    sessionStorage.setItem('asa-pending-create:synthetic', 'private project draft');
  });
  await openAccountMenu(page);
  await accountMenu(page).getByRole('button', { name: 'Выход', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('asa-seat-notes:synthetic-first-seat')))
    .toBeNull();
  expect(
    await page.evaluate(() => sessionStorage.getItem('asa-pending-create:synthetic')),
  ).toBeNull();
  const ended = await page.request.get('/api/class-join/me', {
    headers: { cookie: `asa_student_session=${previousToken}` },
  });
  expect((await ended.json()).authenticated).toBe(false);
  expect(
    (
      await page.request.get('/api/class-join/me/awards', {
        headers: { cookie: `asa_student_session=${previousToken}` },
      })
    ).status(),
  ).toBe(401);
  await enter(second.student.studentCode, 320);
  await openPortalSection(page, 'Мои проекты');
  await expect(page.getByText('Секретная работа первого', { exact: true })).toHaveCount(0);
  expect([403, 404]).toContain(
    (await page.request.get(`/api/projects/${work.project.id}`)).status(),
  );
  await openAccountSettings(page);
  await expect(page.getByText('Первый ученик', { exact: true })).toHaveCount(0);
  await expect(page.getByText(privateTeacherNote, { exact: true })).toHaveCount(0);
  const secondAwards = await page.request.get('/api/class-join/me/awards');
  expect(secondAwards.status()).toBe(200);
  expect((await secondAwards.json()).items).toEqual([]);
  await expect(page.getByText('private first learner draft')).toHaveCount(0);
  expect((await (await page.request.get('/api/class-join/me')).json()).student.seatId).toBe(
    second.student.id,
  );
  await openPortalSection(page, 'Моё обучение');
  await shot(page, 'H-second-seat-isolation');
});
