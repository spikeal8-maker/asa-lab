import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page, type Request } from '@playwright/test';
import type pg from 'pg';
import { e2eAdminPool, seedTeacher, type SeededTeacher } from './seed';
import { loginWithOrganization } from './organization-login';
import type {
  ObservationFreeProjectPreview,
  ObservationSummary,
  ObservationHistoryPage,
} from '../apps/web/src/classroom-observation-api';

// Real browser bundle/API and isolated *_test DB. No route mocks or fabricated
// successful requests. Run after A integrates the two observation components.
let admin: pg.Pool, teacher: SeededTeacher;
test.beforeAll(async () => {
  admin = e2eAdminPool();
  teacher = await seedTeacher(admin, 'observation');
  mkdirSync('e2e/artifacts/owner-preview/classroom-observation', { recursive: true });
});
test.afterAll(async () => {
  await admin?.end();
});
async function createObservationClass(page: Page) {
  await loginWithOrganization(page, teacher);
  await page.getByRole('link', { name: 'Классы', exact: true }).click();
  await page.getByRole('button', { name: 'Создать класс' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Создать класс' });
  const title = `Наблюдение ${randomUUID().slice(0, 8)}`;
  await dialog.getByLabel('Название класса').fill(title);
  await dialog.getByLabel('Возраст учеников').selectOption('11-12');
  await dialog.getByLabel('Электроника').check();
  await dialog.getByRole('button', { name: 'Создать', exact: true }).click();
  await page
    .getByTestId('classroom-card')
    .filter({ hasText: title })
    .locator('.classroom-row-title')
    .click();
  await page.getByRole('button', { name: 'Добавить ученика', exact: true }).click();
  const pupilDialog = page.getByRole('dialog');
  await pupilDialog.getByLabel('Имя в списке класса').fill('Анна Наблюдаемая');
  const savedSeat = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /^\/api\/classrooms\/[^/]+\/seats$/.test(new URL(response.url()).pathname),
  );
  await pupilDialog.getByRole('button', { name: 'Добавить', exact: true }).click();
  expect((await savedSeat).status()).toBe(201);
  await expect(pupilDialog).toBeHidden();
  const classUrl = page.url();
  const list = (await (await page.request.get('/api/classrooms')).json()) as {
    items: Array<{ id: string; title: string }>;
  };
  const classId = list.items.find((c) => c.title === title)!.id;
  // A masks credentials by default. Use authorized fixture API readback,
  // without exposing codes in UI evidence/screenshots.
  const detail = (await (await page.request.get(`/api/classrooms/${classId}`)).json()) as {
    classroom: { joinCode: string };
  };
  const roster = (await (await page.request.get(`/api/classrooms/${classId}/roster`)).json()) as {
    items: Array<{ id: string; displayLabel: string; loginHandle: string }>;
  };
  const seat = roster.items.find((s) => s.displayLabel === 'Анна Наблюдаемая')!;
  const classCode = detail.classroom.joinCode;
  return { classUrl, classId, classCode, studentCode: seat.loginHandle, seatId: seat.id };
}

async function joinSeat(student: Page, classCode: string, studentCode: string) {
  await student.goto(`/#/join-class?code=${encodeURIComponent(classCode)}`);
  await student.getByLabel('Код ученика', { exact: true }).fill(studentCode);
  const joined = student.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      new URL(r.url()).pathname === '/api/class-join/studentseat',
  );
  await student.getByRole('button', { name: 'Войти', exact: true }).click();
  expect((await joined).ok()).toBe(true);
}

test('teacher finds and opens genuine unassigned pupil work, reads real history and consistent counts', async ({
  page,
  browser,
}) => {
  test.setTimeout(210_000);
  const { classUrl, classId, classCode, studentCode } = await createObservationClass(page);
  const studentContext = await browser.newContext();
  try {
    const student = await studentContext.newPage();
    await joinSeat(student, classCode, studentCode);
    const create = student.locator('.portal-header .portal-quick-create');
    await create.locator('> summary').click();
    const created = student.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/projects',
    );
    await create.getByRole('button', { name: /^3D модель/ }).click();
    const response = await created;
    expect(response.ok(), await response.text()).toBe(true);
    const project = (await response.json()).project as { id: string };
    await expect(student.getByTestId('asa3d-viewport')).toHaveAttribute(
      'data-runtime-ready',
      'true',
      { timeout: 30_000 },
    );
    const projectTitle = `Исследование электрической цепи ${randomUUID().slice(0, 8)}`;
    const titleInput = student.getByLabel('Название проекта', { exact: true });
    await titleInput.fill(projectTitle);
    const renamed = student.waitForResponse(
      (r) =>
        r.request().method() === 'PATCH' &&
        new URL(r.url()).pathname === `/api/projects/${project.id}`,
    );
    await titleInput.press('Enter');
    expect((await renamed).ok()).toBe(true);
    const draftSave = student.waitForResponse(
      (r) =>
        r.request().method() === 'PUT' &&
        new URL(r.url()).pathname === `/api/projects/${project.id}/draft`,
    );
    await student.getByRole('button', { name: 'Параллелепипед', exact: true }).click();
    await student.getByRole('button', { name: 'Сохранить проект', exact: true }).click();
    const savedDraft = await draftSave;
    expect(savedDraft.ok(), await savedDraft.text()).toBe(true);
    const revision = (await savedDraft.json()).draft.revision as number;
    await expect(student.locator('.asa3d-save-state')).toHaveClass(/save-saved/);
    const snapshotPath = `/api/projects/${project.id}/snapshot`;
    // Ask the real editor to capture the saved scene, as on switching tabs.
    await student.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect
      .poll(
        async () =>
          (await student.request.get(`${snapshotPath}?rev=${revision}`)).headers()['cache-control'],
        { timeout: 20_000 },
      )
      .toContain('immutable');
    const blankTitle = 'Эскиз без снимка';
    const headers = { origin: new URL(student.url()).origin };
    const blankProject = await student.request.post('/api/projects', {
      headers: { ...headers, 'idempotency-key': randomUUID() },
      data: { scope: 'personal', module: 'three-d', title: blankTitle },
    });
    expect(blankProject.status(), await blankProject.text()).toBe(201);
    const blankId = (await blankProject.json()).project.id as string;
    const archived = await student.request.post(`/api/projects/${blankId}/status`, {
      headers,
      data: { status: 'archived' },
    });
    expect(archived.ok(), await archived.text()).toBe(true);
    await page.goto('/#/classrooms');
    await page.getByRole('button', { name: 'Проекты', exact: true }).click();
    const gallery = page.getByRole('region', { name: 'Проекты всех классов' });
    const found = gallery.locator('li').filter({ hasText: projectTitle });
    await expect(found).toContainText('Анна Наблюдаемая');
    await expect(found).toContainText('Своя работа');
    const galleryAvatar = found.locator('.classroom-work-card-avatar');
    await expect(galleryAvatar).toBeVisible();
    await expect(galleryAvatar).toHaveCSS('border-radius', '50%');
    await expect(found.getByRole('link', { name: /Открыть в редакторе/ })).toBeVisible();
    await gallery.getByLabel('Класс', { exact: true }).selectOption(classId);
    await gallery.getByLabel('Сортировка проектов').selectOption('opens');
    await gallery.getByLabel('Включить архивные работы').check();
    await expect(gallery.locator('li').filter({ hasText: blankTitle })).toContainText('Архив');
    await gallery.getByRole('searchbox').fill(projectTitle);
    await expect(gallery.locator('li')).toHaveCount(1);
    await found.getByRole('button', { name: /Предпросмотр работы/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Работа: ' + projectTitle });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await page.goto(classUrl);
    await page.getByRole('button', { name: 'Проекты', exact: true }).first().click();
    const works = page.getByRole('region', { name: 'Работы учеников' });
    const workRow = works.locator('li').filter({ hasText: projectTitle });
    await expect(workRow).toContainText('Анна Наблюдаемая');
    await expect(workRow).toContainText('Без задания');
    const blankCard = works.locator('li').filter({ hasText: blankTitle });
    await expect(blankCard).toHaveCount(0);
    const showArchive = works.getByLabel('Включить архив');
    await showArchive.check();
    await expect(blankCard).toContainText('Архив');
    await expect(blankCard.getByText('Без снимка', { exact: true })).toBeVisible();
    await blankCard.getByRole('button', { name: /^Предпросмотр работы / }).click();
    const blankPreview = page.getByRole('dialog', { name: `Работа: ${blankTitle}` });
    await expect(blankPreview.getByText('Сохранённая версия', { exact: true })).toBeVisible();
    await expect(
      blankPreview.getByRole('region', { name: 'Сохранённая 3D-модель' }),
    ).toHaveAttribute('data-ready', 'true');
    await blankPreview.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await showArchive.uncheck();
    await expect(blankCard).toHaveCount(0);
    await works.getByLabel('Редактор', { exact: true }).selectOption('three-d');
    await works.getByLabel('Название', { exact: true }).fill(projectTitle);
    await expect(workRow).toBeVisible();
    await works.getByLabel('Задание', { exact: true }).selectOption('assigned');
    await expect(works.getByText('По этим фильтрам доступных работ нет.')).toBeVisible();
    await works.getByLabel('Задание', { exact: true }).selectOption('unassigned');
    await expect(workRow).toBeVisible();
    const cardPicture = workRow.locator('.classroom-work-card-picture img');
    await expect(workRow.locator('.classroom-work-card-avatar')).toHaveCount(1);
    await expect(cardPicture).toHaveAttribute(
      'src',
      new RegExp(`^${snapshotPath}\\?refresh=\\d+$`),
    );
    await expect(cardPicture).toHaveAttribute('loading', 'lazy');

    // A real authenticated teacher, server API and isolated PostgreSQL. At a
    // narrow CSS viewport the title must not be crushed by the Open action.
    // Keep the same project, identity and server-side permission path at every size.
    for (const width of [320, 360, 390, 430, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(workRow).toBeVisible();
      const geometry = await workRow.evaluate((row) => {
        const title = row.querySelector<HTMLElement>('.classroom-work-card-title strong')!;
        const action = row.querySelector<HTMLButtonElement>('.classroom-work-card-editor')!;
        const textNode = title.firstChild as Text;
        const brokenWords: string[] = [];
        const value = textNode.textContent ?? '';
        for (const word of value.matchAll(/\S+/gu)) {
          const range = document.createRange();
          range.setStart(textNode, word.index);
          range.setEnd(textNode, word.index + word[0].length);
          if (range.getClientRects().length > 1) brokenWords.push(word[0]);
        }
        const textBox = title.getBoundingClientRect();
        const actionBox = action.getBoundingClientRect();
        const label = action
          .querySelector('.classroom-work-card-edit-label')!
          .getBoundingClientRect();
        const status = row.querySelector('.classroom-work-card-meta > span')!;
        const transparent = (el: Element) =>
          getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)' &&
          getComputedStyle(el).boxShadow === 'none';
        const picture = row.querySelector('.classroom-work-card-picture')!.getBoundingClientRect();
        const badge = row.querySelector('.classroom-work-card-meta')!.getBoundingClientRect();
        const module = row.querySelector('.classroom-work-card-module')!.getBoundingClientRect();
        const details = [
          ...row.querySelectorAll<HTMLElement>('.classroom-work-card-details > span'),
        ];
        const overlap =
          Math.min(textBox.right, actionBox.right) - Math.max(textBox.left, actionBox.left) > 1 &&
          Math.min(textBox.bottom, actionBox.bottom) - Math.max(textBox.top, actionBox.top) > 1;
        return {
          brokenWords,
          overlap,
          actionHeight: actionBox.height,
          compact: {
            labelHeight: label.height,
            labelWidth: label.width,
            statusHeight: status.getBoundingClientRect().height,
            plainStatus: transparent(status),
            plainAction: transparent(action),
          },
          actionOverPreview:
            actionBox.left >= picture.left &&
            actionBox.right < picture.right &&
            actionBox.bottom <= picture.bottom &&
            actionBox.bottom >= picture.bottom - 12 &&
            actionBox.left <= picture.left + 12,
          badgeOverPreview:
            badge.top >= picture.top &&
            badge.top <= picture.top + 12 &&
            badge.left >= picture.left &&
            badge.left <= picture.left + 12 &&
            badge.right <= module.left &&
            badge.bottom < actionBox.top,
          metricsFit:
            details.length === 4 &&
            details.every((item) => item.scrollWidth <= item.clientWidth + 1),
          actionWithinViewport: actionBox.left >= -1 && actionBox.right <= innerWidth + 1,
          documentWithinViewport: document.documentElement.scrollWidth <= innerWidth + 1,
        };
      });
      expect(geometry.brokenWords, `Full project words at ${width}px`).toEqual([]);
      expect(geometry.overlap, `Title/action overlap at ${width}px`).toBe(false);
      expect(geometry.actionWithinViewport, `Open action visible at ${width}px`).toBe(true);
      expect(geometry.documentWithinViewport, `No page overflow at ${width}px`).toBe(true);
      expect(geometry.actionOverPreview, `Editor on preview at ${width}px`).toBe(true);
      const compact = geometry.compact;
      const compactMessage = `Editor and status at ${width}px ${JSON.stringify(compact)}`;
      expect(compact.labelHeight, compactMessage).toBeLessThanOrEqual(17);
      expect(compact.labelWidth, compactMessage).toBeLessThanOrEqual(86);
      expect(compact.statusHeight, compactMessage).toBeLessThanOrEqual(14);
      expect(compact.plainStatus, compactMessage).toBe(true);
      expect(compact.plainAction, compactMessage).toBe(true);
      expect(geometry.badgeOverPreview, `Status on preview at ${width}px`).toBe(true);
      expect(geometry.metricsFit, `Metrics fit at ${width}px`).toBe(true);
      expect(geometry.actionHeight).toBeGreaterThanOrEqual(width <= 600 ? 44 : 32);
      await page.screenshot({
        path: `e2e/artifacts/owner-preview/classroom-observation/projects-${width}.png`,
        fullPage: true,
      });
    }
    const previewTrigger = workRow.getByRole('button', { name: /^Предпросмотр работы / });
    const cardSize = await workRow.evaluate((element) => [
      element.clientWidth,
      element.clientHeight,
    ]);
    await previewTrigger.hover();
    expect(
      await workRow.evaluate((element) => [element.clientWidth, element.clientHeight]),
    ).toEqual(cardSize);
    const unauthorized = await browser.newContext();
    try {
      expect((await unauthorized.request.get(snapshotPath)).status()).toBe(401);
    } finally {
      await unauthorized.close();
    }

    const unexpectedPreviewRequests: string[] = [];
    const collectRequest = (request: Request) => {
      const path = new URL(request.url()).pathname;
      if (
        path.startsWith('/api/gallery') ||
        (path.startsWith('/api/projects/') && (path !== snapshotPath || request.method() !== 'GET'))
      ) {
        unexpectedPreviewRequests.push(path);
      }
    };
    page.on('request', collectRequest);
    const savedReads: string[] = [];
    const trackSavedRevision = (request: Request) => {
      const path = new URL(request.url()).pathname;
      if (path.endsWith(`/projects/${project.id}/free-preview`)) savedReads.push(path);
    };
    page.on('request', trackSavedRevision);
    const fetched = page.waitForResponse((result) =>
      new URL(result.url()).pathname.endsWith(`/projects/${project.id}/free-preview`),
    );
    await previewTrigger.focus();
    await page.keyboard.press('Enter');
    const saved = await fetched;
    expect(saved.ok(), await saved.text()).toBe(true);
    expect((await saved.json()) as ObservationFreeProjectPreview).toMatchObject({
      projectId: project.id,
      revision,
    });
    const preview = page.getByRole('dialog', { name: `Работа: ${projectTitle}` });
    await expect(preview.getByRole('button', { name: 'Закрыть', exact: true })).toBeFocused();
    const model = preview.getByRole('region', { name: 'Сохранённая 3D-модель' });
    await expect(model).toHaveAttribute('data-ready', 'true');
    const presentation = model.getByTestId('three-d-presentation');
    const canvas = presentation.locator('canvas');
    const camera = await presentation.getAttribute('data-camera-state');
    await canvas.scrollIntoViewIfNeeded();
    const bounds = (await canvas.boundingBox())!;
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 35, y - 15, { steps: 4 });
    await page.mouse.up();
    await expect(presentation).not.toHaveAttribute('data-camera-state', camera!);
    await expect(page.getByTestId('asa3d-viewport')).toHaveCount(0);
    await expect(preview.getByText('Отклик на проект', { exact: true })).toHaveCount(0);
    await expect(preview.getByRole('button', { name: 'Оценить сдачу' })).toHaveCount(0);

    // A new card thumbnail refreshes without reloading the opened saved document.
    const firstSnapshotSrc = (await cardPicture.getAttribute('src'))!;
    await expect
      .poll(() => cardPicture.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
    const originalWidth = await cardPicture.evaluate(
      (image: HTMLImageElement) => image.naturalWidth,
    );
    const replacementWidth = originalWidth === 192 ? 168 : 192;
    const replacement = await student.evaluate(
      async ({ path, width }) => {
        const image = new Image();
        image.src = path;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = Math.max(
          16,
          Math.round((image.naturalHeight * width) / image.naturalWidth),
        );
        canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
      },
      { path: snapshotPath, width: replacementWidth },
    );
    const savedSnapshot = await student.request.put(snapshotPath, {
      headers,
      data: { sourceRevision: revision, imageDataUrl: replacement },
    });
    expect(savedSnapshot.ok(), await savedSnapshot.text()).toBe(true);
    const refreshedProjects = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/classrooms/${classId}/observation/projects`,
    );
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    expect((await refreshedProjects).ok()).toBe(true);
    await expect(works).toHaveAttribute('aria-busy', 'false');
    await expect(preview).toBeVisible();
    await expect
      .poll(() => cardPicture.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(replacementWidth);
    await expect(cardPicture).not.toHaveAttribute('src', firstSnapshotSrc);
    await expect(model).toHaveAttribute('data-ready', 'true');
    expect(savedReads).toHaveLength(1);
    page.off('request', trackSavedRevision);
    await preview.getByRole('button', { name: 'Закрыть', exact: true }).focus();
    await page.keyboard.press('Shift+Tab');
    await expect(preview.getByRole('button', { name: 'Открыть в редакторе' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(previewTrigger).toBeFocused();
    page.off('request', collectRequest);
    expect(unexpectedPreviewRequests).toEqual([]);
    // A real successful explicit logout; closing the page is never evidence.
    const logout = await student.request.post('/api/class-join/logout', { headers });
    expect(logout.ok()).toBe(true);
    await previewTrigger.click();
    await page.setViewportSize({ width: 390, height: 900 });
    await expect(preview).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: 'e2e/artifacts/owner-preview/classroom-observation/preview-390.png',
      fullPage: true,
    });
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page
      .getByRole('navigation', { name: 'Разделы класса' })
      .getByRole('button', { name: 'Ученики', exact: true })
      .click();
    await page
      .getByRole('row')
      .filter({ hasText: 'Анна Наблюдаемая' })
      .locator('.classroom-student-name')
      .click();
    await expect(page.locator('.classroom-student-picker-name')).toHaveText('Анна Наблюдаемая');
    await page
      .getByRole('navigation', { name: 'Разделы профиля' })
      .getByRole('button', { name: 'Все работы', exact: true })
      .click();
    await page.setViewportSize({ width: 390, height: 900 });
    await page
      .getByRole('button', { name: new RegExp(`Предпросмотр работы ${projectTitle}`) })
      .click();
    const profilePreview = page.getByRole('dialog', { name: `Работа: ${projectTitle}` });
    await expect(
      profilePreview.getByRole('region', { name: 'Сохранённая 3D-модель' }),
    ).toHaveAttribute('data-ready', 'true');
    await expect(profilePreview.getByText('Отклик на проект', { exact: true })).toBeVisible();
    await profilePreview.screenshot({
      path: 'e2e/artifacts/owner-preview/classroom-observation/free-profile-390.png',
    });
    await profilePreview.getByRole('button', { name: 'Открыть в редакторе', exact: true }).click();
    await expect(page.getByTestId('asa3d-viewport')).toHaveAttribute('data-runtime-ready', 'true', {
      timeout: 30_000,
    });
    await expect(page.getByLabel('Название проекта', { exact: true })).toHaveValue(projectTitle);
    await page.goto(classUrl);
    await page
      .getByRole('combobox', { name: 'Раздел класса', exact: true })
      .selectOption({ label: 'История' });
    const history = page.getByRole('region', { name: 'История класса' });
    await expect(history).toContainText(projectTitle);
    await expect
      .poll(async () => {
        const result = await page.request.get(
          `/api/classrooms/${classId}/observation/history?category=access`,
        );
        expect(result.ok()).toBe(true);
        return ((await result.json()) as ObservationHistoryPage).items.some(
          (e) => e.action === 'seat.signed_out' && !e.byTeacher,
        );
      })
      .toBe(true);
    await history.getByRole('combobox', { name: 'Действия', exact: true }).selectOption('access');
    await expect(history).toContainText('Явный выход');
    await expect(history).toContainText('Вход по коду класса');
    const summaryResponse = await page.request.post('/api/classrooms/observation/summary', {
      headers: { origin: new URL(page.url()).origin },
      data: { classroomIds: [classId] },
    });
    expect(summaryResponse.ok()).toBe(true);
    const summary = (await summaryResponse.json()) as ObservationSummary;
    const actual = (
      await admin.query(
        "SELECT count(DISTINCT p.id)::int works FROM projects p JOIN principals owner ON owner.id=p.owner_principal_id JOIN classroom_student_seats s ON s.id=owner.seat_id WHERE s.classroom_id=$1 AND p.module_key IN('three-d','electronics','blocks') AND p.status IN('active','archived')",
        [classId],
      )
    ).rows[0].works;
    expect(summary.totals).toMatchObject({
      works: actual,
      assigned: 0,
      submitted: 0,
      waiting: 0,
      notSubmitted: 0,
    });
    expect(actual).toBe(2);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(history).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await page.screenshot({
        path: `e2e/artifacts/owner-preview/classroom-observation/history-${width}.png`,
        fullPage: true,
      });
    }
    // Reopen a real session so removal must revoke it while the project stays in storage.
    const login = await student.request.post('/api/class-join/studentseat', {
      headers: { origin: new URL(classUrl).origin },
      data: { code: classCode, studentCode },
    });
    expect(login.ok(), await login.text()).toBe(true);
    const { items: activeSeats } = await (
      await page.request.get(`/api/classrooms/${classId}/roster`)
    ).json();
    const removedSeatId: string = activeSeats.find(
      (seat: { displayLabel: string }) => seat.displayLabel === 'Анна Наблюдаемая',
    ).id;
    const storedProject = async () =>
      (await admin.query('SELECT id, title, status FROM projects WHERE id=$1', [project.id])).rows;
    const savedProject = await storedProject();
    expect(savedProject).toEqual([{ id: project.id, title: projectTitle, status: 'active' }]);

    await page.getByRole('button', { name: 'Проекты', exact: true }).first().click();
    const filter = works.getByLabel('Ученик', { exact: true });
    await filter.selectOption(removedSeatId);
    await expect(workRow).toBeVisible();
    await previewTrigger.click();
    await expect(preview).toBeVisible();
    const removal = await page.request.delete(`/api/classrooms/${classId}/seats/${removedSeatId}`, {
      headers: { origin: new URL(classUrl).origin },
    });
    expect(removal.ok(), await removal.text()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(preview).toHaveCount(0);
    await expect(filter).toHaveValue('');
    await expect(filter.getByRole('option', { name: 'Анна Наблюдаемая' })).toHaveCount(0);
    await expect(workRow).toHaveCount(0);
    await expect(works.getByText('По этим фильтрам доступных работ нет.')).toBeVisible();
    expect(await storedProject()).toEqual(savedProject);
    const lostSession = await student.request.get('/api/class-join/me');
    expect(await lostSession.json()).toEqual({ authenticated: false });
    const rejectedLogin = await student.request.post('/api/class-join/studentseat', {
      headers: { origin: new URL(classUrl).origin },
      data: { code: classCode, studentCode },
    });
    expect(rejectedLogin.status()).toBe(401);
  } finally {
    await studentContext.close();
  }
});

test('reconnected pupil saves offline Arduino source and teacher reads that exact revision', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { classId, classCode, studentCode, seatId } = await createObservationClass(page);
  const context = await browser.newContext();
  try {
    const student = await context.newPage();
    await joinSeat(student, classCode, studentCode);
    const headers = { origin: new URL(student.url()).origin };
    const title = `Проверка сохранения Arduino ${randomUUID().slice(0, 8)}`;
    const created = await student.request.post('/api/projects', {
      headers: { ...headers, 'idempotency-key': randomUUID() },
      data: { scope: 'personal', module: 'electronics', title },
    });
    expect(created.status(), await created.text()).toBe(201);
    const id: string = (await created.json()).project.id;
    const projectPath = `/api/projects/${id}`;
    const draftPath = `${projectPath}/draft`;
    const initial = await student.request.get(projectPath);
    expect(initial.ok()).toBe(true);
    const { draft } = await initial.json();
    const baseline = 'void setup() {}\nvoid loop() {}';
    const changed = `// ${randomUUID()}\nvoid setup() { pinMode(13, OUTPUT); }\nvoid loop() { digitalWrite(13, HIGH); }`;
    const catalog = JSON.parse(
      readFileSync('apps/web/public/assets/electronics/owner-catalog/manifest.json', 'utf8'),
    ) as {
      components: Array<{ componentId: string; pins: Array<{ id: string }> }>;
    };
    const board = {
      id: 'uno',
      kind: 'visual',
      componentTypeId: 'arduino-uno',
      variantId: 'arduino-uno',
      name: 'Arduino Uno',
      position: { x: 120, y: 120 },
      value: 5,
      pinIds: catalog.components
        .find((c) => c.componentId === 'arduino-uno')!
        .pins.map((pin) => pin.id),
      stateProperties: { arduinoCodeMode: 'text', arduinoSource: baseline },
    };
    const seeded = await student.request.put(draftPath, {
      headers,
      data: {
        baseRevision: draft.revision,
        mutationId: randomUUID(),
        document: { ...draft.document, components: [board] },
      },
    });
    expect(seeded.ok(), await seeded.text()).toBe(true);
    const seedRevision: number = (await seeded.json()).draft.revision;
    await student.goto(`/#/home/${id}`);
    await student.getByRole('button', { name: 'Открыть редактор кода', exact: true }).click();
    const editor = student.getByRole('textbox', { name: 'Код Arduino C++', exact: true });
    await expect(editor).toHaveValue(baseline);
    await context.setOffline(true);
    const save = student.getByRole('button', { name: 'Сохранить проект', exact: true });
    const disconnected = student.waitForEvent('requestfailed', {
      predicate: (request) => new URL(request.url()).pathname === '/api/class-join/me',
    });
    await editor.fill(changed);
    await save.click();
    await disconnected;
    await expect(save).toBeEnabled();
    await expect
      .poll(() =>
        student.evaluate(
          (source) =>
            Object.keys(localStorage)
              .filter((key) => key.startsWith('asa-project-local-draft:'))
              .some((key) => localStorage.getItem(key)?.includes(source)),
          changed.split('\n')[0]!,
        ),
      )
      .toBe(true);
    const previewPath = `/api/classrooms/${classId}/observation/learners/${seatId}/projects/${id}/free-preview`;
    const previous = await page.request.get(previewPath);
    expect(previous.ok(), await previous.text()).toBe(true);
    const snapshot = (revision: number, arduinoSource: string) => ({
      projectId: id,
      revision,
      document: { components: [{ id: board.id, stateProperties: { arduinoSource } }] },
    });
    expect(await previous.json()).toMatchObject(snapshot(seedRevision, baseline));
    const saved = student.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === draftPath &&
        response.ok(),
    );
    await context.setOffline(false);
    await save.click();
    const { draft: acknowledged } = await (await saved).json();
    expect(acknowledged.revision).toBeGreaterThan(seedRevision);
    expect(acknowledged.document.components).toMatchObject([
      { id: board.id, stateProperties: { arduinoSource: changed } },
    ]);
    await page.reload();
    await page.getByRole('button', { name: 'Проекты', exact: true }).first().click();
    const row = page
      .getByRole('region', { name: 'Работы учеников' })
      .locator('li')
      .filter({ hasText: title });
    const read = page.waitForResponse((r) => new URL(r.url()).pathname === previewPath);
    await row.getByRole('button', { name: /^Предпросмотр работы / }).click();
    const response = await read;
    expect(response.ok()).toBe(true);
    expect(await response.json()).toMatchObject(snapshot(acknowledged.revision, changed));
    const preview = page.getByRole('dialog', { name: `Работа: ${title}` });
    await preview.getByRole('button', { name: 'Код', exact: true }).click();
    expect(
      await preview
        .getByRole('region', { name: board.name, exact: true })
        .locator('code')
        .textContent(),
    ).toBe(changed);
  } finally {
    await context.close();
  }
});
