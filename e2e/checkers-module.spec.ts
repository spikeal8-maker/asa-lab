import { mkdirSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import pg from 'pg';
import { collectBrowserFailures } from './browser-failures';
import { loginWithOrganization } from './organization-login';
import { e2eAdminPool, seedTeacher, type SeededTeacher } from './seed';

let admin: pg.Pool;
let teacher: SeededTeacher;

async function login(page: Page): Promise<void> {
  await loginWithOrganization(page, teacher);
}

async function createProject(
  page: Page,
  input: { readonly title: string; readonly classroomId?: string },
): Promise<string> {
  const response = await page.context().request.post('/api/projects', {
    headers: {
      origin: new URL(page.url()).origin,
      'idempotency-key': `checkers-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    },
    data: {
      scope: input.classroomId ? 'classroom' : 'personal',
      classroomId: input.classroomId ?? null,
      module: 'checkers',
      title: input.title,
    },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { project: { id: string } }).project.id;
}

async function registerStudent(
  page: Page,
  input: { email: string; password: string; username: string; displayName: string },
): Promise<void> {
  const response = await page.context().request.post('/api/auth/register', {
    headers: { origin: new URL(page.url()).origin },
    data: { ...input, birthDate: '2008-05-14', country: 'RU' },
  });
  expect(response.status()).toBe(201);
}

async function activateStudentWorkspace(
  context: BrowserContext,
  origin: string,
  email: string,
  password: string,
): Promise<void> {
  const loggedIn = await context.request.post('/api/auth/login', {
    headers: { origin },
    data: { identifier: email, password },
  });
  expect(loggedIn.status()).toBe(200);
  const workspaces = await context.request.get('/api/workspaces');
  expect(workspaces.status()).toBe(200);
  const payload = (await workspaces.json()) as {
    items: { workspaceId: string; kind: string }[];
  };
  const organization = payload.items.find((item) => item.kind === 'organization');
  expect(organization).toBeTruthy();
  const switched = await context.request.post('/api/session/context', {
    headers: { origin },
    data: { workspaceId: organization!.workspaceId },
  });
  expect(switched.status()).toBe(201);
}

async function expectUniformBoardCells(page: Page): Promise<void> {
  const cells = page.locator('[data-square]');
  await expect(cells).toHaveCount(64);

  const dimensions = await cells.evaluateAll((nodes) =>
    nodes.map((node) => {
      const { width, height } = node.getBoundingClientRect();
      return { width, height };
    }),
  );
  const first = dimensions[0];
  expect(first).toBeDefined();

  for (const cell of dimensions) {
    expect(Math.abs(cell.width - first!.width)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(cell.height - first!.height)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(cell.width - cell.height)).toBeLessThanOrEqual(0.5);
  }
}

test.beforeAll(async () => {
  admin = e2eAdminPool();
  teacher = await seedTeacher(admin, 'e2e-checkers');
  mkdirSync('e2e/artifacts/checkers', { recursive: true });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Crypto.prototype, 'randomUUID', {
      configurable: true,
      value: undefined,
    });
  });
});

test.afterAll(async () => {
  await admin.end();
});

test('learner solves an original Russian-64 task, reloads progress and receives a bot reply', async ({
  page,
}) => {
  const failures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
  await login(page);
  const projectId = await createProject(page, { title: 'Мой путь в шашках' });
  // Games have their own accepted section, not a project-list card. Enter
  // through its real UI and prove it resumes this save rather than creating one.
  await page.goto('/#/games');
  await page.getByRole('button', { name: 'Играть: Шашки', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/#/checkers/${projectId}/home$`));

  await expect(page.getByRole('heading', { name: 'С кем сыграем?' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Играть с компьютером', exact: true }),
  ).toBeVisible();
  await page.getByText('Обучение и задания', { exact: true }).click();
  await page.getByRole('button', { name: 'Задачи и обучение', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Путь русских шашек' })).toBeVisible();
  await expect(page.getByText('0 / 22 практик')).toBeVisible();
  await page
    .locator('.checkers-home-card')
    .filter({ has: page.getByRole('heading', { name: 'Обязательное взятие', exact: true }) })
    .getByRole('button', { name: 'Начать' })
    .click();
  await expect(page.getByText('Задача · Обязательное взятие')).toBeVisible();
  await expectUniformBoardCells(page);
  const boardV2 = page.getByLabel('Доска для русских шашек, 8 на 8');
  await expect(boardV2).toHaveAttribute('data-renderer', 'v2');
  await expect(boardV2.locator('[data-square="c3"]')).toHaveCSS('touch-action', 'manipulation');
  await expect(boardV2).toHaveAttribute('data-theme', 'classic');
  await page.getByLabel('Тема доски').selectOption('dark');
  await expect(boardV2).toHaveAttribute('data-theme', 'dark');
  await page.getByLabel('Тема доски').selectOption('light');
  await expect(boardV2).toHaveAttribute('data-theme', 'light');
  await page.getByLabel('Тема доски').selectOption('classic');
  const forcedPiece = page.locator('[data-piece-square="c3"]').first();
  await expect(forcedPiece).toHaveClass(/forced-capture/);
  const movingPieceId = await forcedPiece.getAttribute('data-piece-id');
  expect(movingPieceId).toBeTruthy();
  const movingPiece = page.locator(`[data-piece-id="${movingPieceId}"]`);
  expect(
    await movingPiece.evaluate((element) => getComputedStyle(element).transitionProperty),
  ).toContain('transform');
  await page.getByRole('button', { name: 'Посмотреть пример' }).click();
  await page.getByRole('button', { name: 'Попробовать самому' }).click();

  const puzzleSave = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/projects/${projectId}/draft`) &&
      response.request().method() === 'PUT' &&
      response.ok(),
  );
  await page.locator('[data-square="c3"]').click();
  await page.locator('[data-square="e5"]').click();
  await puzzleSave;
  await expect(movingPiece).toHaveAttribute('data-piece-square', 'e5');
  await expect(page.locator('[data-square="c3"]')).toHaveAttribute('data-last-move', 'true');
  await expect(page.locator('[data-square="e5"]')).toHaveAttribute('data-last-move', 'true');
  expect(
    await movingPiece.evaluate((element) => getComputedStyle(element).transitionDuration),
  ).not.toBe('0s');
  await expect(
    page.getByText('Задача решена. Доказательство добавлено в учебный прогресс.'),
  ).toBeVisible();
  await expect(page.locator('.editor-header-status')).toContainText('Сохранено', {
    timeout: 15_000,
  });

  await page.getByRole('button', { name: 'Вернуться в кабинет шашек' }).click();
  await expect(page.getByRole('heading', { name: 'С кем сыграем?' })).toBeVisible();
  await page.getByText('Обучение и задания', { exact: true }).click();
  await page.getByRole('button', { name: 'Задачи и обучение', exact: true }).click();
  const seriesCard = page
    .locator('.checkers-home-card')
    .filter({ has: page.getByRole('heading', { name: 'Серия взятий', exact: true }) });
  await seriesCard.getByRole('button', { name: 'Начать' }).click();
  await expect(page.getByText('Задача · Серия взятий')).toBeVisible();
  await page.getByRole('button', { name: 'Посмотреть пример' }).click();
  await page.getByRole('button', { name: 'Попробовать самому' }).click();
  await expect(page.getByRole('note', { name: 'Почему нужно бить' })).toContainText('и назад');
  await page.locator('[data-square="c3"]').click();
  await expect(page.locator('.checkers-v2-capture-routes line')).toHaveCount(2);
  await expect(page.locator('.checkers-v2-capture-step')).toHaveCount(2);
  await expect(page.locator('.checkers-board-help')).toContainText(
    'за один ход нужно снять 2 шашки',
  );
  await page.screenshot({
    path: 'e2e/artifacts/checkers/checkers-capture-series-game-feel.png',
    fullPage: true,
  });
  const seriesSave = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/projects/${projectId}/draft`) &&
      response.request().method() === 'PUT' &&
      response.ok(),
  );
  await page.locator('[data-square="g7"]').click();
  const captureGhosts = page.locator('.checkers-v2-piece-slot.capture-ghost');
  await expect(captureGhosts).toHaveCount(2);
  const captureDelays = await captureGhosts.evaluateAll((nodes) =>
    nodes.map((node) => getComputedStyle(node).animationDelay),
  );
  expect(new Set(captureDelays).size).toBe(2);
  await seriesSave;
  // Saving replaces the board data and must not cancel pending capture cleanup.
  await expect(captureGhosts).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(boardV2.locator('.checkers-v2-piece-slot').first()).toHaveCSS(
    'transition-duration',
    '0s',
  );
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(page.locator('[data-piece-square="g7"]')).toHaveAttribute('data-motion-steps', '2');
  await expect(
    page.getByText('Задача решена. Доказательство добавлено в учебный прогресс.'),
  ).toBeVisible();
  await expect(page.locator('.editor-header-status')).toContainText('Сохранено', {
    timeout: 15_000,
  });
  await page.getByRole('button', { name: 'Вернуться в кабинет шашек' }).click();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'С кем сыграем?' })).toBeVisible();
  await page.getByText('Обучение и задания', { exact: true }).click();
  await expect(page.getByLabel('2 из 22 практик')).toBeVisible();
  await page.getByRole('button', { name: 'Играть с компьютером', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Игра с компьютером', exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel('Сложный', { exact: true })).toBeEnabled();
  await expect(page.getByLabel('Случайный цвет', { exact: true })).toBeVisible();
  await page.getByLabel('Светлыми', { exact: true }).check();
  await page.getByLabel('Лёгкий', { exact: true }).check();
  await page.getByRole('button', { name: 'Начать партию', exact: true }).click();
  await page.locator('[data-square="c3"]').click();
  await page.locator('[data-square="b4"]').click();
  await expect(page.getByText(/Искра:/)).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.checkers-move-panel, .checkers-board-toolbar')).toContainText(
    'Искра',
  );
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.locator('.editor-header-status')).toContainText('Сохранено', {
    timeout: 15_000,
  });
  await page.getByRole('button', { name: 'Закрыть сообщение' }).click();
  await page.getByRole('button', { name: 'Разбор' }).click();
  await expect(page.getByText('Пошаговый разбор')).toBeVisible();
  await expect(page.getByText('Обязательные взятия проверены')).toBeVisible();
  await page.getByRole('button', { name: 'Предыдущий' }).click();
  await expect(page.getByRole('heading', { name: /Позиция после хода/ })).toBeVisible();

  await page.screenshot({
    path: 'e2e/artifacts/checkers/checkers-student-desktop.png',
    fullPage: true,
  });
  await page.setViewportSize({ width: 1024, height: 768 });
  await expectUniformBoardCells(page);
  const tabletPanel = await page.locator('.checkers-side-panel').boundingBox();
  expect(tabletPanel).toBeTruthy();
  expect(tabletPanel!.y).toBeLessThan(768);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: 'e2e/artifacts/checkers/checkers-student-tablet.png',
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel('Доска для русских шашек, 8 на 8')).toBeVisible();
  await expectUniformBoardCells(page);
  await expect(page.locator('.checkers-mobile-modes')).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: 'e2e/artifacts/checkers/checkers-student-mobile.png',
    fullPage: true,
  });
  failures.assertEmpty();
});

test('two players share one device, reload the local match and finish with a rematch', async ({
  page,
}) => {
  const failures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
  await login(page);
  const projectId = await createProject(page, { title: 'Локальная партия вдвоём' });
  await page.goto('/#/games');
  await page.getByRole('button', { name: 'Играть: Шашки', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/#/checkers/${projectId}/home$`));

  await page.getByRole('button', { name: 'Вдвоём на одном устройстве', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Два игрока за одним устройством' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Начать локальную партию' }).click();
  await expect(page.getByText('Игра вдвоём · одно устройство')).toBeVisible();
  await expect(page.getByLabel('Доска для русских шашек, 8 на 8')).toHaveAttribute(
    'data-orientation',
    'light',
  );

  await page.locator('[data-square="c3"]').click();
  await page.locator('[data-square="b4"]').click();
  await expect(page.getByLabel('Доска для русских шашек, 8 на 8')).toHaveAttribute(
    'data-orientation',
    'dark',
  );
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.locator('.editor-header-status')).toContainText('Сохранено', {
    timeout: 15_000,
  });

  await page.reload();
  await expect(page.getByLabel('Доска для русских шашек, 8 на 8')).toHaveAttribute(
    'data-orientation',
    'dark',
  );
  await page.getByRole('button', { name: 'Вернуться в кабинет шашек', exact: true }).click();
  await expect(page.getByText(/Игра вдвоём · ход тёмных/)).toBeVisible();
  await page.getByRole('button', { name: 'Продолжить партию' }).click();
  await expect(page.getByLabel('Доска для русских шашек, 8 на 8')).toHaveAttribute(
    'data-orientation',
    'dark',
  );

  await page.locator('[data-square="f6"]').click();
  await page.locator('[data-square="g5"]').click();
  await expect(page.getByLabel('Доска для русских шашек, 8 на 8')).toHaveAttribute(
    'data-orientation',
    'light',
  );
  await page.getByRole('button', { name: 'Ничья', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ничья' })).toBeVisible();
  await page.getByRole('button', { name: 'Реванш', exact: true }).first().click();
  await expect(
    page.getByRole('heading', {
      name: '\u0425\u043e\u0434 \u0441\u0432\u0435\u0442\u043b\u044b\u0445',
    }),
  ).toBeVisible();
  failures.assertEmpty();
});

test('teacher assigns real class work and sees the learner evidence after completion', async ({
  browser,
  page,
}) => {
  const failures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
  const unique = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const studentEmail = `student-checkers-${unique}@test.local`;
  const studentPassword = `Student-${unique}!`;
  const studentDisplayName = 'Маша Шашкина';
  await page.goto('/#/projects');
  const origin = new URL(page.url()).origin;
  const registration = await page.context().request.post('/api/auth/register', {
    headers: { origin },
    data: {
      email: studentEmail,
      password: studentPassword,
      username: `checkers-${unique}`.slice(0, 30),
      displayName: studentDisplayName,
      birthDate: '2006-05-14',
      country: 'RU',
    },
  });
  expect(registration.status()).toBe(201);
  await page.context().clearCookies();

  await login(page);
  const classroomResponse = await page.context().request.post('/api/classrooms', {
    headers: {
      origin: new URL(page.url()).origin,
      'idempotency-key': `checkers-class-${Date.now()}`,
    },
    data: { title: '5Б · Шашки и логика' },
  });
  expect(classroomResponse.status()).toBe(201);
  const classroom = (await classroomResponse.json()) as {
    classroom: { id: string; title: string };
  };
  const projectId = await createProject(page, {
    title: 'Шашечные задания 5Б',
    classroomId: classroom.classroom.id,
  });
  const staffAsStudent = await page
    .context()
    .request.post(`/api/checkers/projects/${projectId}/students`, {
      headers: { origin },
      data: { email: teacher.email },
    });
  expect(staffAsStudent.status()).toBe(409);
  await page.goto(
    `/#/classrooms/${classroom.classroom.id}/projects/${projectId}?title=${encodeURIComponent(classroom.classroom.title)}`,
  );

  await expect(page.getByText('ASA Шашки · педагог')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Шашечные задания 5Б' })).toBeVisible();
  await page.getByRole('button', { name: 'Добавить ученика' }).click();
  const enrolDialog = page.getByRole('dialog', { name: 'Добавить ученика' });
  await enrolDialog.getByLabel('Email ученика').fill(studentEmail);
  await enrolDialog.getByRole('button', { name: 'Добавить в класс' }).click();
  await expect(page.getByText(`Ученик ${studentDisplayName} добавлен`)).toBeVisible();
  await expect(page.getByRole('button', { name: studentDisplayName }).first()).toBeVisible();

  await page.getByRole('button', { name: 'Новое задание' }).click();
  const dialog = page.getByRole('dialog', { name: 'Новое задание' });
  await dialog.getByLabel('Название').fill('Серии взятий · практика');
  await dialog.getByLabel('Срок').fill('2026-08-20');
  await dialog.getByRole('button', { name: 'Назначить', exact: true }).click();
  await expect(page.getByText('Задание «Серии взятий · практика» опубликовано')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Серии взятий · практика' })).toBeVisible();
  await page.waitForTimeout(1_000);
  await page.reload();
  await expect(page.getByRole('cell', { name: 'Серии взятий · практика' })).toBeVisible();
  await expect(page.getByText('Свободного чата')).toHaveCount(0);

  const studentContext = await browser.newContext({ baseURL: origin });
  await studentContext.addInitScript(() => {
    Object.defineProperty(Crypto.prototype, 'randomUUID', {
      configurable: true,
      value: undefined,
    });
  });
  const studentPage = await studentContext.newPage();
  const studentLogin = await studentContext.request.post('/api/auth/login', {
    headers: { origin },
    data: { identifier: studentEmail, password: studentPassword },
  });
  expect(studentLogin.status()).toBe(200);
  const workspaceResponse = await studentContext.request.get('/api/workspaces');
  expect(workspaceResponse.status()).toBe(200);
  const workspacePayload = (await workspaceResponse.json()) as {
    items: { workspaceId: string; kind: string }[];
  };
  const organization = workspacePayload.items.find((item) => item.kind === 'organization');
  expect(organization).toBeTruthy();
  const switched = await studentContext.request.post('/api/session/context', {
    headers: { origin },
    data: { workspaceId: organization!.workspaceId },
  });
  expect(switched.status()).toBe(201);
  const sharedProject = await studentContext.request.get(`/api/projects/${projectId}`);
  expect(sharedProject.status()).toBe(200);
  const sharedPayload = (await sharedProject.json()) as {
    draft: { document: unknown; revision: number };
  };
  const forbiddenSharedWrite = await studentContext.request.put(
    `/api/projects/${projectId}/draft`,
    {
      headers: { origin },
      data: {
        document: sharedPayload.draft.document,
        baseRevision: sharedPayload.draft.revision,
        mutationId: crypto.randomUUID(),
      },
    },
  );
  expect(forbiddenSharedWrite.status()).toBe(409);
  await studentPage.goto(
    `/#/classrooms/${classroom.classroom.id}/projects/${projectId}?title=${encodeURIComponent(classroom.classroom.title)}`,
  );
  await studentPage.getByText('Обучение и задания', { exact: true }).click();
  await expect(studentPage.getByRole('heading', { name: 'Назначенные задания' })).toBeVisible();
  await expect(studentPage.getByText('Серии взятий · практика').first()).toBeVisible();
  await studentPage
    .getByRole('article')
    .filter({ hasText: 'Серии взятий · практика' })
    .getByRole('button', { name: 'Открыть' })
    .click();
  await studentPage.getByRole('button', { name: 'Посмотреть пример' }).click();
  await studentPage.getByRole('button', { name: 'Попробовать самому' }).click();
  await studentPage.locator('[data-square="c3"]').click();
  await studentPage.locator('[data-square="e5"]').click();
  await expect(studentPage.getByText('Задача решена')).toBeVisible();
  await expect(studentPage.locator('.editor-header-status')).toContainText('Сохранено', {
    timeout: 15_000,
  });
  await studentContext.close();

  await page.reload();
  const assignmentRow = page.getByRole('row').filter({ hasText: 'Серии взятий · практика' });
  await expect(assignmentRow).toContainText('1 из 1');
  await expect(page.getByRole('button', { name: studentDisplayName }).first()).toBeVisible();
  await page.getByRole('button', { name: studentDisplayName }).first().click();
  const feedbackDialog = page.getByRole('dialog', {
    name: `Рекомендация для ${studentDisplayName}`,
  });
  await expect(
    feedbackDialog.getByText(/Обязательное взятие · ход c3:e5 · результат 100% · без подсказок/),
  ).toBeVisible();
  await feedbackDialog
    .getByLabel('Готовая педагогическая рекомендация')
    .selectOption('retry-capture');
  await feedbackDialog.getByRole('button', { name: 'Отправить рекомендацию' }).click();
  await expect(page.getByText('Учебная рекомендация отправлена ученику')).toBeVisible();
  await page.getByRole('button', { name: 'Закрыть сообщение' }).click();

  const feedbackContext = await browser.newContext({ baseURL: origin });
  await activateStudentWorkspace(feedbackContext, origin, studentEmail, studentPassword);
  const feedbackPage = await feedbackContext.newPage();
  await feedbackPage.goto(
    `/#/classrooms/${classroom.classroom.id}/projects/${projectId}?title=${encodeURIComponent(classroom.classroom.title)}`,
  );
  await expect(
    feedbackPage.getByText('Повтори обязательное взятие и попробуй задачу ещё раз.'),
  ).toBeVisible();
  await feedbackContext.close();

  await page.screenshot({
    path: 'e2e/artifacts/checkers/checkers-teacher-desktop.png',
    fullPage: true,
  });
  failures.assertEmpty();
});

test('two enrolled classmates play with keyboard control, audited reactions, mute and teacher signal', async ({
  browser,
  page,
}) => {
  test.setTimeout(60_000);
  const teacherFailures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
  const unique = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const first = {
    email: `checkers-first-${unique}@test.local`,
    password: `First-${unique}!`,
    username: `first-${unique}`.slice(0, 30),
    displayName: 'Аня Комбинация',
  };
  const second = {
    email: `checkers-second-${unique}@test.local`,
    password: `Second-${unique}!`,
    username: `second-${unique}`.slice(0, 30),
    displayName: 'Борис Диагональ',
  };
  await page.goto('/#/projects');
  const origin = new URL(page.url()).origin;
  await registerStudent(page, first);
  await registerStudent(page, second);
  await page.context().clearCookies();
  await page.reload();

  await login(page);
  const classroomResponse = await page.context().request.post('/api/classrooms', {
    headers: { origin, 'idempotency-key': `checkers-safe-class-${unique}` },
    data: { title: '6А · Безопасная игра' },
  });
  expect(classroomResponse.status()).toBe(201);
  const classroom = (await classroomResponse.json()) as { classroom: { id: string } };
  const projectId = await createProject(page, {
    title: 'Матчи 6А',
    classroomId: classroom.classroom.id,
  });
  for (const student of [first, second]) {
    const enrolled = await page
      .context()
      .request.post(`/api/checkers/projects/${projectId}/students`, {
        headers: { origin },
        data: { email: student.email },
      });
    expect(enrolled.status()).toBe(201);
  }
  await page.goto(`/#/classrooms/${classroom.classroom.id}/projects/${projectId}`);
  await page.getByRole('button', { name: 'Новое задание' }).click();
  const differentiated = page.getByRole('dialog', { name: 'Новое задание' });
  await differentiated.getByLabel('Название').fill('Персональная серия для Ани');
  await differentiated
    .getByLabel('Кому назначить')
    .selectOption({ label: `Только: ${first.displayName}` });
  await differentiated.getByLabel('Лимит попыток').fill('2');
  await differentiated.getByLabel('Сколько успешных решений').fill('2');
  await differentiated.getByRole('button', { name: 'Назначить', exact: true }).click();
  await expect(page.getByText('Задание «Персональная серия для Ани» опубликовано')).toBeVisible();
  await page.getByRole('button', { name: 'Новое задание' }).click();
  const groupAssignment = page.getByRole('dialog', { name: 'Новое задание' });
  await groupAssignment.getByLabel('Название').fill('Группа тактиков · общий набор');
  await groupAssignment
    .getByLabel('Кому назначить')
    .selectOption({ label: 'Выбранной учебной группе' });
  await groupAssignment.getByRole('checkbox', { name: first.displayName, exact: true }).check();
  await groupAssignment.getByRole('checkbox', { name: second.displayName, exact: true }).check();
  await groupAssignment.getByRole('button', { name: 'Назначить', exact: true }).click();
  await expect(
    page.getByText('Задание «Группа тактиков · общий набор» опубликовано'),
  ).toBeVisible();
  await page.waitForTimeout(1_000);
  await page.reload();
  await expect(page.getByRole('cell', { name: 'Персональная серия для Ани' })).toBeVisible();

  const firstContext = await browser.newContext({ baseURL: origin });
  const secondContext = await browser.newContext({ baseURL: origin });
  await activateStudentWorkspace(firstContext, origin, first.email, first.password);
  await activateStudentWorkspace(secondContext, origin, second.email, second.password);
  const firstPage = await firstContext.newPage();
  const secondPage = await secondContext.newPage();
  const firstFailures = collectBrowserFailures(firstPage, { allowAnonymousSessionProbe: true });
  const secondFailures = collectBrowserFailures(secondPage, { allowAnonymousSessionProbe: true });
  const route = `/#/classrooms/${classroom.classroom.id}/projects/${projectId}`;

  await firstPage.goto(route);
  await firstPage.getByText('Обучение и задания', { exact: true }).click();
  await expect(firstPage.getByText('Персональная серия для Ани').first()).toBeVisible();
  await expect(firstPage.getByText('Группа тактиков · общий набор').first()).toBeVisible();
  await firstPage.getByRole('button', { name: 'Открыть игры класса' }).click();
  await expect(
    firstPage.getByRole('heading', { name: 'Вызовы только своим одноклассникам' }),
  ).toBeVisible();
  await expect(firstPage.getByText('Борис Диагональ').first()).toBeVisible();
  await expect(firstPage.locator('textarea')).toHaveCount(0);
  const outsideClass = await firstContext.request.post(
    `/api/checkers/projects/${projectId}/challenges`,
    {
      headers: { origin },
      data: {
        opponentId: '11111111-1111-4111-8111-111111111111',
        mode: 'friendly',
      },
    },
  );
  expect(outsideClass.status()).toBe(403);
  await firstPage
    .getByRole('article')
    .filter({ hasText: 'Борис Диагональ' })
    .getByRole('button', { name: 'Дружеский вызов' })
    .click();
  await expect(firstPage.getByText('Вызов отправлен однокласснику')).toBeVisible();

  await secondPage.goto(route);
  await secondPage.getByText('Обучение и задания', { exact: true }).click();
  await expect(secondPage.getByText('Персональная серия для Ани')).toHaveCount(0);
  await expect(secondPage.getByText('Группа тактиков · общий набор').first()).toBeVisible();
  await secondPage.getByRole('button', { name: 'Открыть игры класса' }).click();
  const pending = secondPage.getByRole('article').filter({ hasText: 'Аня Комбинация' });
  await expect(pending.getByRole('button', { name: 'Принять вызов' })).toBeVisible();
  await pending.getByRole('button', { name: 'Принять вызов' }).click();
  await expect(secondPage.getByText('Вызов принят')).toBeVisible();
  await secondPage
    .getByRole('article')
    .filter({ hasText: 'Аня Комбинация' })
    .getByRole('button', { name: 'Открыть партию' })
    .click();

  await firstPage.reload();
  await expect(
    firstPage.getByRole('heading', { name: 'Вызовы только своим одноклассникам' }),
  ).toBeVisible();
  await firstPage
    .getByRole('article')
    .filter({ hasText: 'Борис Диагональ' })
    .getByRole('button', { name: 'Открыть партию' })
    .click();
  await expect(firstPage.getByText('Игра класса · в процессе')).toBeVisible();
  await firstPage.locator('[data-square="c3"]').focus();
  await firstPage.keyboard.press('ArrowRight');
  await expect(firstPage.locator('[data-square="e3"]')).toBeFocused();
  await firstPage.locator('[data-square="c3"]').click();
  await firstPage.locator('[data-square="b4"]').click();
  await expect(firstPage.getByText(/Ход c3-b4 сохранён/)).toBeVisible();

  await firstPage.getByRole('tab', { name: 'Реакции' }).click();
  await firstPage.getByRole('button', { name: 'Удачи!' }).click();
  await expect(firstPage.getByText('Добрая реакция отправлена')).toBeVisible();
  const playState = await firstContext.request.get(`/api/checkers/projects/${projectId}/play`);
  expect(playState.status()).toBe(200);
  const playPayload = (await playState.json()) as { games: { id: string; status: string }[] };
  const activeGame = playPayload.games.find((game) => game.status === 'active');
  expect(activeGame).toBeTruthy();
  let cooldown = await firstContext.request.post(
    `/api/checkers/projects/${projectId}/games/${activeGame!.id}/reactions`,
    { headers: { origin }, data: { reactionId: 'good-move' } },
  );
  if (cooldown.status() === 201) {
    cooldown = await firstContext.request.post(
      `/api/checkers/projects/${projectId}/games/${activeGame!.id}/reactions`,
      { headers: { origin }, data: { reactionId: 'good-move' } },
    );
  }
  expect(cooldown.status()).toBe(429);
  const authoredText = await firstContext.request.post(
    `/api/checkers/projects/${projectId}/games/${activeGame!.id}/reactions`,
    {
      headers: { origin },
      data: { reactionId: 'good-move', message: 'произвольный текст запрещён' },
    },
  );
  expect(authoredText.status()).toBe(400);

  await secondPage.reload();
  await expect(
    secondPage.getByRole('heading', { name: 'Вызовы только своим одноклассникам' }),
  ).toBeVisible();
  await secondPage
    .getByRole('article')
    .filter({ hasText: 'Аня Комбинация' })
    .getByRole('button', { name: 'Открыть партию' })
    .click();
  await secondPage.getByRole('tab', { name: 'Реакции' }).click();
  await expect(secondPage.getByText('Аня Комбинация Удачи!')).toBeVisible();
  await secondPage
    .getByRole('listitem')
    .filter({ hasText: 'Аня Комбинация Удачи!' })
    .getByRole('button', { name: 'Сообщить педагогу' })
    .click();
  await expect(secondPage.getByText('Сигнал передан педагогу')).toBeVisible();
  await secondPage.getByRole('button', { name: 'Скрыть реакции у себя' }).click();
  await expect(secondPage.getByText('Реакции скрыты только у вас')).toBeVisible();
  await secondPage.getByRole('button', { name: 'Показывать реакции' }).click();
  await expect(secondPage.getByText('Аня Комбинация Удачи!')).toBeVisible();

  await firstPage.screenshot({
    path: 'e2e/artifacts/checkers/checkers-class-safe-play.png',
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Создать матч класса' }).click();
  const eventDialog = page.getByRole('dialog', { name: 'Новый матч педагога' });
  await eventDialog.getByLabel('Светлые').selectOption({ label: first.displayName });
  await eventDialog.getByLabel('Тёмные').selectOption({ label: second.displayName });
  await eventDialog.getByRole('button', { name: 'Создать матч', exact: true }).click();
  await expect(page.getByText('Матч педагога создан')).toBeVisible();
  const teacherEventRow = page
    .getByRole('row')
    .filter({ hasText: `${first.displayName} — ${second.displayName}` })
    .filter({ hasText: 'Матч педагога' });
  await expect(teacherEventRow).toContainText('В процессе');
  await teacherEventRow.getByRole('button', { name: 'Открыть разбор' }).click();
  await expect(page.getByText('Пошаговый разбор')).toBeVisible();
  await page.getByRole('button', { name: 'Вернуться в кабинет шашек' }).click();
  await expect(page.getByRole('heading', { name: 'Сигналы по реакциям' })).toBeVisible();
  const teacherEventState = await secondContext.request.get(
    `/api/checkers/projects/${projectId}/play`,
  );
  expect(teacherEventState.status()).toBe(200);
  const teacherEventPayload = (await teacherEventState.json()) as {
    games: Array<{ mode: string; status: string }>;
  };
  expect(teacherEventPayload.games).toEqual(
    expect.arrayContaining([expect.objectContaining({ mode: 'teacher-event', status: 'active' })]),
  );
  await firstContext.close();
  await secondContext.close();

  const teacherOverviewResponse = await page
    .context()
    .request.get(`/api/checkers/projects/${projectId}/classroom`);
  expect(teacherOverviewResponse.status()).toBe(200);
  const teacherOverview = (await teacherOverviewResponse.json()) as {
    safetySignals: Array<{ reporterName: string; senderName: string; reactionId: string }>;
  };
  expect(teacherOverview.safetySignals).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        reporterName: 'Борис Диагональ',
        senderName: 'Аня Комбинация',
        reactionId: 'good-luck',
      }),
    ]),
  );
  await expect(page.getByRole('heading', { name: 'Сигналы по реакциям' })).toBeVisible();
  await page.getByRole('button', { name: 'Обновить данные' }).click();
  const signalRow = page.getByRole('row', {
    name: /Борис Диагональ Аня Комбинация Удачи/,
  });
  await expect(signalRow).toContainText('Борис Диагональ');
  await expect(signalRow).toContainText('Удачи!');
  teacherFailures.assertEmpty();
  firstFailures.assertEmpty();
  secondFailures.assertEmpty();
});
