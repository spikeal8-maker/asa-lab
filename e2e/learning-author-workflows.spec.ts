import { expect, test, type Locator, type Page } from '@playwright/test';
import { classId, fixture, origin, seat } from './fixtures/classroom-owner';

const activity = '41000000-0000-4000-8000-000000000001';
const version = '42000000-0000-4000-8000-000000000002';
const assignmentId = '43000000-0000-4000-8000-000000000003';
const course = '44000000-0000-4000-8000-000000000004';
const section = '45000000-0000-4000-8000-000000000005';
const published = 'Ночник с датчиком света';
const courseTitle = 'Основы электроники';
const row = {
  id: activity,
  title: published,
  kind: 'project',
  draftRevision: 3,
  currentPublishedVersionId: version,
};
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function workspace(page: Page, withAudio = false) {
  const state = await fixture(page, 15);
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  let courses = false;
  let created = false;
  let catalogue: 'empty' | 'error' | 'ready' = 'empty';
  let items = [row];
  const lessons: Record<string, unknown>[] = [];
  const outline = () => [
    { id: section, title: 'Первые шаги', position: 0, hidden: false, lessons },
  ];
  const revision = () => (created ? 1 : 4) + lessons.length;
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const reply = (json: unknown, status = 200) => route.fulfill({ json, status });
    if (path === '/api/learning/activities') return reply({ items });
    if (path === `/api/learning/activities/${activity}/preview`) {
      expect(url.searchParams.get('source')).toBe('published');
      expect(url.searchParams.get('versionId')).toBe(version);
      return reply({
        kind: 'project',
        source: { kind: 'published', id: version, versionNumber: 2 },
        assignment: {
          title: published,
          brief: 'Соберите цепь и проверьте, когда включается светодиод.',
          goal: null,
          blocks: withAudio
            ? [
                {
                  type: 'file',
                  name: 'Объяснение.wav',
                  contentHash: 'a'.repeat(64),
                  src: `/api/learning/activities/${activity}/versions/${version}/task-file?v=${'a'.repeat(64)}`,
                },
              ]
            : [],
          sampleImage: null,
        },
        policies: {},
        moduleKey: 'electronics',
        resultMode: 'completion',
        learnerRuntime: false,
      });
    }
    if (path === '/api/classrooms/teacher-home-attention')
      return reply({
        reviews: [
          {
            key: 'review',
            teacherId: null,
            classroomId: classId,
            classroomTitle: '7А Робототехника',
            assignmentId,
            assignmentTitle: published,
            seatId: seat(0).id,
            learnerName: 'Ученик 01',
            attemptId: 'test-attempt',
          },
        ],
        joinRequests: [],
        classrooms: [],
      });
    if (path === '/api/courses' && req.method() === 'POST') {
      expect(req.postDataJSON().title).toBe(courseTitle);
      created = true;
      courses = true;
      return reply({ id: course, draftRevision: revision() }, 201);
    }
    if (path === '/api/courses')
      return reply({
        items: courses
          ? [
              {
                id: course,
                title: courseTitle,
                summary: created ? null : 'Практикум для 7 класса',
                sectionCount: 1,
                lessonCount: lessons.length,
                visibility: 'private',
                draftRevision: revision(),
                archivedAt: null,
                publishedVersion: created ? null : 2,
                publicationState: created ? 'draft' : 'changed',
              },
            ]
          : [],
      });
    if (path === `/api/courses/${course}/outline`)
      return reply({ sections: outline(), draftRevision: revision() });
    if (path === `/api/courses/${course}/versions`)
      return reply({
        items: created
          ? []
          : [
              {
                id: 'course-v2',
                versionNumber: 2,
                outline: { course: { title: courseTitle }, sections: [] },
              },
            ],
      });
    if (path === '/api/catalogue') {
      if (catalogue === 'error')
        return reply(
          { error: { code: 'unavailable', message: 'Библиотека временно недоступна.' } },
          503,
        );
      return reply({
        items:
          catalogue === 'ready'
            ? [
                {
                  kind: 'course',
                  id: course,
                  title: courseTitle,
                  authorName: 'Методист',
                  itemCount: 3,
                  ageBand: null,
                },
              ]
            : [],
      });
    }
    if (
      req.method() === 'POST' &&
      (path === `/api/courses/${course}/lessons` ||
        path.endsWith('/learning/activity-runs') ||
        path.endsWith('/course-runs'))
    ) {
      const body = req.postDataJSON() as Record<string, unknown>;
      writes.push({ path, body });
      if (path.endsWith('/lessons')) {
        lessons.push({ ...body, id: 'lesson', position: 0, hidden: false });
        return reply({ id: 'lesson', draftRevision: revision() }, 201);
      }
      return reply(
        path.endsWith('/course-runs')
          ? { runId: 'course-run', versionNumber: 2 }
          : { assignmentId, activityRunId: 'test-run', assignedCount: 15 },
        201,
      );
    }
    return route.fallback();
  });
  return {
    state,
    writes,
    showCourses: () => {
      courses = true;
    },
    showCatalogue: (mode: typeof catalogue) => {
      catalogue = mode;
    },
    showDraft: () => {
      items = [{ ...row, title: 'Следующая редакция' }];
    },
  };
}

async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
    name,
  ).toBeLessThanOrEqual(0);
  const dir = process.env['ASA_AUTHOR_SCREENSHOTS'];
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
}

test('published task from the list → selected classroom → journal, without a new publication', async ({
  page,
}) => {
  const flow = await workspace(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/#/challenges');
  await expect(button(page, 'Назначить классу')).toBeVisible();
  await shot(page, '01-assignments');
  flow.showDraft();
  await page.reload();
  await expect(page.getByText('Следующая редакция')).toBeVisible();
  await button(page, 'Назначить классу').click();
  const dialog = page.getByRole('dialog', { name: published });
  await dialog.getByRole('checkbox', { name: /7А/ }).check();
  await expect(dialog).toContainText('версию №2');
  await shot(page, '02-recipients');
  await button(page, 'Отмена').click();
  expect(flow.writes).toEqual([]);
  await button(page, 'Назначить классу').click();
  await dialog.getByRole('checkbox', { name: /7А/ }).check();
  await dialog.getByRole('button', { name: 'Назначить', exact: true }).click();
  const journal = page.getByRole('link', { name: /Открыть журнал · 7А/ });
  await expect(journal).toBeVisible();
  expect(flow.writes).toHaveLength(1);
  expect(flow.writes[0]).toMatchObject({
    path: `/api/classrooms/${classId}/learning/activity-runs`,
    body: { activityVersionId: version, audienceType: 'whole_class', seatIds: [] },
  });
  await shot(page, '03-receipt');
  await journal.click();
  await expect(
    page
      .getByRole('navigation', { name: 'Режим журнала' })
      .getByRole('button', { name: 'Задания' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(new RegExp(`/classrooms/${classId}.*assignment=${assignmentId}`));
  expect(flow.state.errors).toEqual([]);
});

test('from an assignment to an editable, pinned lesson and from a published course to a class', async ({
  page,
}) => {
  const flow = await workspace(page);
  flow.showDraft();
  flow.showCourses();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/#/challenges');
  await button(page, 'Добавить в курс').click();
  await expect(page.getByText(/Добавьте «Ночник/)).toBeVisible();
  await shot(page, '04-choose-course');
  await button(page, 'Добавить урок').click();
  await expect(page.getByLabel('Название урока')).toHaveValue(published);
  expect(flow.writes).toHaveLength(0);
  await shot(page, '05-lesson');
  await button(page, 'Сохранить урок').click();
  await expect(page.getByText('Урок добавлен.', { exact: true })).toBeVisible();
  expect(flow.writes[0]?.body).toMatchObject({
    expectedRevision: 4,
    sectionId: section,
    blocks: [{ type: 'activity', learningActivityVersionId: version }],
  });
  await button(page, 'Предпросмотр').click();
  await button(page, 'Пройти как ученик').click();
  const rehearsal = page.getByRole('region', { name: 'Пробное прохождение' });
  await rehearsal.getByRole('button', { name: 'Материал прочитан', exact: true }).click();
  await expect(rehearsal.getByText('Пройдено в примере: 0 из 1')).toBeVisible();
  await rehearsal.getByRole('button', { name: 'Отметить практику выполненной в примере' }).click();
  await expect(rehearsal.getByText('Все уроки пройдены в примере')).toBeVisible();
  await expect(
    rehearsal.getByText('Соберите цепь и проверьте, когда включается светодиод.'),
  ).toBeVisible();
  const title = rehearsal.locator('aside li button > span:last-child').first();
  for (const width of [1440, 1024, 320, 390]) {
    await page.setViewportSize({ width, height: width > 720 ? 900 : 844 });
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      )
      .toBe(true);
    await expect
      .poll(() => title.evaluate((el) => el.getBoundingClientRect().width))
      .toBeGreaterThan(110);
    await expect
      .poll(() => title.evaluate((el) => el.getBoundingClientRect().height))
      .toBeLessThan(110);
    await rehearsal.locator('aside').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    if (width === 1440) await shot(page, '10-course-rehearsal');
    if (width === 390) await shot(page, '11-course-rehearsal-mobile');
  }
  expect(flow.writes).toHaveLength(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await button(page, 'Курсы').click();
  await expect(button(page, 'Выдать курс')).toBeVisible();
  await shot(page, '06-courses');
  // The list action offers publication of the changed draft. Choose v2 explicitly.
  await button(page, 'Открыть').click();
  await button(page, 'Действия курса').click();
  await button(page, 'Назначить курс').click();
  const dialog = page.getByRole('dialog', { name: 'Назначить курс' });
  await dialog.getByLabel('Класс для курса').selectOption(classId);
  await dialog.getByRole('button', { name: 'Назначить', exact: true }).click();
  await expect(dialog.getByRole('link', { name: 'Открыть обучение класса' })).toHaveAttribute(
    'href',
    `#/classrooms/${classId}?courseRun=course-run`,
  );
  expect(flow.writes).toHaveLength(2);
  expect(flow.writes[1]?.body).toMatchObject({ courseId: course, versionNumber: 2 });
  await shot(page, '07-course-receipt');
  expect(flow.state.errors).toEqual([]);
});

test('divider keeps its own name while reordering a lesson by its grip', async ({ page }) => {
  const flow = await workspace(page);
  flow.showDraft();
  flow.showCourses();
  await page.goto(origin + '/#/challenges');
  await button(page, 'Добавить в курс').click();
  await button(page, 'Добавить урок').click();
  const editor = page.getByTestId('course-editor');
  await editor.getByRole('button', { name: '+ Добавить содержимое', exact: true }).click();
  await editor.getByRole('menuitem', { name: '+ Разделитель', exact: true }).click();
  const cards = editor.locator('.lesson-block-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.last().getByText('Разделитель', { exact: true })).toBeVisible();
  // Keep the drop target clear of the sticky header during the native drag.
  await cards.first().evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await cards
    .last()
    .locator('.lesson-block-grip')
    .dragTo(cards.first().locator('.lesson-block-grip'));
  await expect(cards.first().getByText('Разделитель', { exact: true })).toBeVisible();
  await button(page, 'Сохранить урок').click();
  await expect(page.getByText('Урок добавлен.', { exact: true })).toBeVisible();
  await expect(cards.first().getByText('Разделитель', { exact: true })).toBeVisible();
  expect(flow.writes[0]?.body).toMatchObject({
    blocks: [{ type: 'divider' }, { type: 'activity', learningActivityVersionId: version }],
  });
  expect(flow.state.errors).toEqual([]);
});

test('a material between two practices keeps each practice selector attached to the right block', async ({
  page,
}) => {
  const flow = await workspace(page);
  flow.showDraft();
  flow.showCourses();
  await page.goto(origin + '/#/challenges');
  await button(page, 'Добавить в курс').click();
  await button(page, 'Добавить урок').click();
  const editor = page.getByTestId('course-editor');
  for (const name of ['Материал из библиотеки', 'Задание']) {
    await editor.getByRole('button', { name: '+ Добавить содержимое', exact: true }).click();
    await editor.getByRole('menuitem', { name: '+ ' + name, exact: true }).click();
  }
  const blocks = editor.locator('.lesson-block-card');
  await expect(blocks).toHaveCount(3);
  const material = blocks.nth(1);
  await expect(
    material.getByRole('button', { name: 'Выбрать материал', exact: true }),
  ).toBeVisible();
  await expect(
    material.getByRole('button', { name: 'Создать материал с вложением', exact: true }),
  ).toBeVisible();
  await expect(material.locator('.course-practice-picker')).toHaveCount(0);
  const practices = editor.locator('.course-practice-picker');
  await expect(practices).toHaveCount(2);
  await practices.nth(1).getByRole('button', { name: 'Выбрать практику', exact: true }).click();
  await expect(blocks.last().getByLabel('Найти практику', { exact: true })).toBeVisible();
  await expect(practices.first()).toContainText(published);
  expect(flow.writes).toEqual([]);
  expect(flow.state.errors).toEqual([]);
});

test('pinned recording can play in preview without starting a learner attempt', async ({
  page,
}) => {
  const flow = await workspace(page, true);
  flow.showDraft();
  flow.showCourses();
  const wav = Buffer.alloc(8044);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(8000, 40);
  wav.fill(128, 44);
  await page.route('**/task-file?*', (route) =>
    route.fulfill({
      body: wav,
      contentType: 'audio/wav',
      headers: { 'Content-Disposition': 'attachment', 'X-Content-Type-Options': 'nosniff' },
    }),
  );
  await page.goto(origin + '/#/challenges');
  await button(page, 'Добавить в курс').click();
  await button(page, 'Добавить урок').click();
  await button(page, 'Сохранить урок').click();
  await expect(page.getByText('Урок добавлен.', { exact: true })).toBeVisible();
  await button(page, 'Предпросмотр').click();
  await button(page, 'Пройти как ученик').click();
  const audio = page.locator('.course-rehearsal audio');
  await expect(audio).toHaveAttribute('preload', 'none');
  await audio.evaluate(async (element: HTMLAudioElement) => {
    element.muted = true;
    await element.play();
  });
  await expect
    .poll(() => audio.evaluate((element: HTMLAudioElement) => element.currentTime))
    .toBeGreaterThan(0);
  expect(flow.writes).toHaveLength(1);
  expect(flow.state.errors).toEqual([]);
});
test('empty courses and catalogue give a real next action at desktop and mobile widths', async ({
  page,
}) => {
  const flow = await workspace(page);
  await page.goto(origin + '/#/challenges');
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: width < 600 ? 820 : 900 });
    await button(page, 'Задания').click();
    await expect(button(page, 'Назначить классу')).toBeVisible();
    await shot(page, `assignments-${width}`);
    await button(page, 'Курсы').click();
    await expect(button(page, 'Создать курс')).toHaveCount(1);
    await expect(button(page, 'Добавить демо-курс')).toHaveCount(1);
    await shot(page, `courses-${width}`);
    await button(page, 'Библиотека').click();
    await expect(button(page, 'Создать задание')).toBeVisible();
    await shot(page, `library-${width}`);
  }
  await button(page, 'Создать задание').click();
  await expect(page.getByLabel('Название задания', { exact: true })).toBeVisible();
  await button(page, '← Задания').click();
  await button(page, 'Библиотека').click();
  await button(page, 'Создать курс').click();
  await expect(page.getByRole('dialog', { name: 'Новый курс' })).toBeVisible();
  await button(page, 'Отмена').click();
  await button(page, 'На проверку').click();
  const review = page.getByRole('link', { name: /Проверить работу/ });
  await expect(review).toHaveAttribute(
    'href',
    `#/classrooms/${classId}?assignment=${assignmentId}&learner=${seat(0).id}&attempt=test-attempt&from=reviews`,
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, '08-reviews');
  flow.showCatalogue('error');
  await button(page, 'Библиотека').click();
  await expect(button(page, 'Повторить загрузку')).toBeVisible();
  await expect(button(page, 'Создать задание')).toHaveCount(0);
  flow.showCatalogue('ready');
  await button(page, 'Повторить загрузку').click();
  await page.getByLabel('Что показывать').selectOption('assignment');
  await button(page, 'Сбросить фильтры').click();
  await expect(page.getByTestId('catalogue-list')).toContainText(courseTitle);
  expect(flow.writes).toEqual([]);
  expect(flow.state.errors).toEqual([]);
});

test('the review queue opens the linked attempt, even if a different attempt comes first', async ({
  page,
}) => {
  const flow = await workspace(page);
  const title = 'Почему светодиод загорается в темноте?';
  const submittedAt = '2026-10-12T10:00:00Z';
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const item = {
      seatId: seat(0).id,
      assignmentId,
      assignmentTitle: title,
      attemptId: 'test-attempt',
    };
    if (path === '/api/classrooms/teacher-home-attention')
      return route.fulfill({
        json: {
          reviews: [
            {
              ...item,
              key: 'response',
              classroomId: classId,
              classroomTitle: '7А Робототехника',
              learnerName: 'Ученик 01',
            },
          ],
          joinRequests: [],
          classrooms: [],
        },
      });
    if (path === `/api/classrooms/${classId}/gradebook`)
      return route.fulfill({
        json: {
          scheme: null,
          items: [
            {
              ...item,
              courseRunId: 'course-run',
              courseTitle: courseTitle,
              displayLabel: 'Ученик 01',
              state: 'submitted',
              attemptNumber: 1,
              submittedAt,
              points: null,
              maxPoints: null,
              percentage: null,
              displayGrade: null,
              outcome: null,
              feedback: null,
              publishedAt: null,
              canonicalState: {
                activityRunId: 'activity',
                workflowState: 'waiting_review',
                flags: [],
                selectedResult: null,
                learnerMessageCode: null,
              },
              compatibilityDiagnostic: null,
            },
            {
              ...item,
              courseRunId: 'course-run',
              courseTitle: courseTitle,
              seatId: seat(1).id,
              displayLabel: 'Ученик 02',
              state: 'submitted',
              attemptId: 'second-attempt',
              attemptNumber: 1,
              submittedAt,
              points: null,
              maxPoints: null,
              percentage: null,
              displayGrade: null,
              outcome: null,
              feedback: null,
              publishedAt: null,
              canonicalState: {
                activityRunId: 'activity',
                workflowState: 'waiting_review',
                flags: [],
                selectedResult: null,
                learnerMessageCode: null,
              },
              compatibilityDiagnostic: null,
            },
          ],
        },
      });
    if (
      path ===
      `/api/classrooms/${classId}/assignments/${assignmentId}/students/${seat(1).id}/review-context`
    )
      return route.fulfill({
        json: {
          title,
          participationId: 'participation2',
          activityRunId: 'activity',
          instructions: 'Задание второго ученика',
          resultMode: 'completion',
          moduleKey: 'essay',
          selectionPolicy: 'latest_accepted',
          attempts: [
            {
              id: 'second-attempt',
              number: 1,
              results: [],
              state: 'submitted',
              submissionId: 'second-essay',
              submittedAt,
            },
          ],
        },
      });
    if (path === `/api/classrooms/${classId}/attempts/second-attempt/submission`)
      return route.fulfill({
        json: {
          kind: 'essay',
          submissionId: 'second-essay',
          sourceRevision: 1,
          text: 'Второй ученик проверил датчик.',
        },
      });
    if (
      path ===
      `/api/classrooms/${classId}/assignments/${assignmentId}/students/${seat(0).id}/review-context`
    )
      return route.fulfill({
        json: {
          title,
          participationId: 'participation',
          activityRunId: 'activity',
          instructions: 'Объясните, как работает датчик.',
          resultMode: 'completion',
          moduleKey: 'essay',
          selectionPolicy: 'latest_accepted',
          attempts: [
            { id: 'later', number: 2, results: [], submissionId: null },
            {
              id: 'test-attempt',
              number: 1,
              results: [],
              state: 'submitted',
              submissionId: 'essay',
              submittedAt,
            },
          ],
        },
      });
    if (path === `/api/classrooms/${classId}/assignments/${assignmentId}/conditions`)
      return route.fulfill({
        json: {
          runId: 'activity',
          participationId: new URL(route.request().url()).searchParams.has('seatId')
            ? 'participation'
            : null,
          impact: { participants: 15, activeAttempts: 1, submittedAttempts: 1, excused: false },
          revision: 1,
          overrides: {},
          effective: {
            values: {},
            sources: {},
            extraAttempts: 0,
            teacherUnlocked: false,
            timezone: 'Europe/Moscow',
          },
        },
      });
    if (path === `/api/classrooms/${classId}/attempts/test-attempt/submission`)
      return route.fulfill({
        json: {
          kind: 'essay',
          submissionId: 'essay',
          sourceRevision: 2,
          text: 'При слабом освещении сопротивление фоторезистора растёт.',
        },
      });
    return route.fallback();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + '/#/challenges');
  await button(page, 'На проверку').click();
  await page.getByRole('link', { name: /Проверить работу/ }).click();
  await expect(page.getByTestId('submission-essay-text')).toContainText(
    'сопротивление фоторезистора',
  );
  await expect(page.getByLabel('Попытка', { exact: true })).toHaveValue('test-attempt');
  await expect(page.getByTestId('submission-essay-text')).toBeInViewport();
  await shot(page, '09-review-submission');
  await button(page, 'Следующая работа →').click();
  await expect(page.getByTestId('submission-essay-text')).toHaveText(
    'Второй ученик проверил датчик.',
  );
  await button(page, '← Предыдущая работа').click();
  await expect(page.getByLabel('Попытка', { exact: true })).toHaveValue('test-attempt');
  await page.getByText('Сводка по практикам', { exact: false }).click();
  await expect(page.locator('.course-practice-summary li')).toHaveCount(2);
  await page.getByRole('searchbox', { name: /Найти ученика/ }).fill('02');
  await expect(page.locator('.course-practice-summary li')).toHaveCount(1);
  const xlsx = page.waitForEvent('download');
  await button(page, 'Скачать XLSX').click();
  const file = await xlsx;
  expect(file.suggestedFilename()).toMatch(/\.xlsx$/u);
  expect(await file.failure()).toBeNull();
  if (process.env['ASA_AUTHOR_SCREENSHOTS'])
    await file.saveAs(process.env['ASA_AUTHOR_SCREENSHOTS'] + '/practice-example.xlsx');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
    .toBe(true);
  await page
    .locator('.course-practice-summary')
    .evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect(page.locator('.course-practice-summary')).toBeInViewport({ ratio: 0.9 });
  await shot(page, '12-course-practices');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('link', { name: '← К работам на проверку' }).click();
  await expect(page.getByRole('link', { name: /Проверить работу/ })).toBeVisible();
  expect(flow.state.errors).toEqual([]);
});

test('change one learner deadline before any submission from a course practice without a roster of API calls', async ({
  page,
}) => {
  const flow = await workspace(page);
  const target = seat(0).id;
  const answers: Record<string, unknown>[] = [];
  const reads: string[] = [];
  const run = '46000000-0000-4000-8000-000000000001';
  const delivery = `/api/classrooms/${classId}/assignments/${assignmentId}`;
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const respond = (json: unknown) => route.fulfill({ json });
    if (path === `/api/classrooms/${classId}/course-runs`)
      return respond({
        items: [
          {
            id: run,
            title: courseTitle,
            versionNumber: 2,
            status: 'open',
            dueAt: null,
            sections: [
              {
                id: section,
                title: 'Введение',
                lessons: [
                  {
                    id: 'lesson',
                    title: 'Проверяем датчик',
                    kind: 'assignment',
                    blocks: [],
                    classroomAssignmentId: assignmentId,
                    assignmentTitle: published,
                    assignmentBrief: 'Соберите схему.',
                    seatCount: 2,
                    startedCount: 0,
                    submittedCount: 0,
                  },
                ],
              },
            ],
          },
        ],
      });
    if (path === delivery + '/progress')
      return respond({
        items: [0, 1].map((i) => ({
          seatId: seat(i).id,
          displayLabel: 'Ученик 0' + (i + 1),
          avatarKey: null,
          projectId: null,
          startedAt: null,
          submittedAt: null,
          canonicalState: {
            workflowState: 'not_started',
            activityRunId: 'activity',
            selectedResult: null,
            flags: [],
            learnerMessageCode: null,
          },
        })),
      });
    if (path === delivery + '/conditions') {
      if (req.method() === 'POST') {
        answers.push(req.postDataJSON() as Record<string, unknown>);
        return respond({ ok: true });
      }
      reads.push(url.searchParams.get('seatId') ?? 'class');
      return respond({
        runId: 'activity',
        participationId: 'participation',
        revision: 1 + answers.length,
        overrides: answers[0]?.overrides ?? {},
        impact: { participants: 1, activeAttempts: 0, submittedAttempts: 0, excused: false },
        effective: {
          values: {},
          sources: {},
          extraAttempts: 0,
          teacherUnlocked: false,
          timezone: 'Europe/Moscow',
        },
      });
    }
    return route.fallback();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + '/#/classrooms/' + classId + '?courseRun=' + run);
  await button(page, 'Проверить работы').click();
  const panel = page.getByTestId('course-assignment-progress').locator('li').first();
  await expect(panel).toContainText('Ученик 01');
  expect(reads).toEqual([]);
  await panel.getByText('Индивидуальные условия', { exact: true }).click();
  await panel.getByLabel('Срок сдачи — режим', { exact: true }).selectOption('value');
  await panel.getByLabel('Срок сдачи — значение UTC', { exact: true }).fill('2027-01-20T14:30');
  await panel.getByLabel('Причина изменения условий').fill('Продление для ученика');
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))
    .toBe(true);
  await panel
    .getByLabel('Срок сдачи — значение UTC', { exact: true })
    .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect
    .poll(() =>
      panel
        .getByLabel('Срок сдачи — значение UTC', { exact: true })
        .evaluate((el) => el.getBoundingClientRect().width),
    )
    .toBeGreaterThan(240);
  await shot(page, '13-personal-deadline');
  await panel.getByRole('button', { name: 'Сохранить условия', exact: true }).click();
  await expect(page.getByText('Условия для ученика «Ученик 01» сохранены.')).toBeVisible();
  expect(answers).toHaveLength(1);
  expect(answers[0]).toMatchObject({
    seatId: target,
    expectedRevision: 1,
    overrides: { dueAt: '2027-01-20T14:30:00.000Z' },
    reason: 'Продление для ученика',
  });
  expect(reads).toEqual([target, target]);
  expect(flow.state.errors).toEqual([]);
});

test('a lost response can be retried from the list without assigning successful classes twice', async ({
  page,
}) => {
  const flow = await workspace(page);
  let failed = true;
  const calls: unknown[] = [];
  await page.route('**/api/classrooms', (route) =>
    route.fulfill({
      json: {
        items: [
          { id: classId, title: '7А', archivedAt: null, studentCount: 12 },
          { id: 'parallel', title: '7Б', archivedAt: null, studentCount: 15 },
        ],
      },
    }),
  );
  await page.route('**/api/classrooms/parallel/learning/activity-runs', (route) => {
    calls.push(route.request().postDataJSON());
    if (failed) {
      failed = false;
      return route.fulfill({
        status: 503,
        json: { error: { message: 'Задержка ответа', code: 'unavailable' } },
      });
    }
    return route.fulfill({ json: { assignmentId: 'receipt', assignedCount: 15 } });
  });
  await page.goto(origin + '/#/challenges');
  await button(page, 'Назначить классу').click();
  const dialog = page.getByRole('dialog', { name: published });
  await dialog.getByRole('checkbox', { name: /7А/ }).check();
  await dialog.getByRole('checkbox', { name: /7Б/ }).check();
  await button(page, 'Назначить').click();
  await expect(dialog.getByRole('alert')).toContainText('Назначено в 1 из 2 классов');
  await button(page, 'Закрыть').click();
  await button(page, 'Продолжить выдачу').click();
  await button(page, 'Повторить выдачу').click();
  await expect(page.getByRole('link', { name: /Открыть журнал · 7/ })).toHaveCount(2);
  expect(flow.writes).toHaveLength(1);
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual(calls[1]);
  expect(flow.state.errors).toEqual([]);
});

const authorViewports = [
  [1440, 900],
  [1366, 768],
  [1280, 720],
  [1024, 768],
  [768, 1024],
  [390, 844],
  [320, 640],
] as const;

async function expectInView(control: Locator) {
  await expect(control).toBeInViewport({ ratio: 0.99 });
  await expect
    .poll(() =>
      control.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return !!target && (el.contains(target) || target.contains(el));
      }),
    )
    .toBe(true);
}

for (const [width, height] of authorViewports) {
  test(`author at ${width}×${height}: choose a response, fix validation, write a quiz`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await workspace(page);
    await page.goto(origin + '/#/challenges');
    await button(page, 'Создать задание').click();
    const title = page.getByLabel('Название задания', { exact: true });
    await page.evaluate(() => document.fonts.ready);
    const formats = page.getByRole('group', { name: 'Тип задания', exact: true });
    for (const name of ['Письменный ответ', 'Файл', 'Тест', 'Проект']) {
      await expectInView(formats.getByRole('button', { name, exact: true }));
    }
    await shot(page, 'new-task-' + width);
    const publish = button(page, 'Опубликовать');
    const error = page.getByRole('alert');
    const description = page.getByLabel('Содержание', { exact: true });
    for (const [command, field] of [
      [publish, title],
      [button(page, 'Выбрать класс'), description],
    ] as const) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await command.click();
      await expect(field).toBeFocused();
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      await expectInView(field);
      await expectInView(error);
      await field.fill('Опыт с датчиком света');
      await expect(error).toHaveCount(0);
    }
    await formats.getByRole('button', { name: 'Файл', exact: true }).click();
    await expect(description).toHaveValue('Опыт с датчиком света');
    await button(page, 'Тест').click();
    const add = button(page, 'Добавить вопрос');
    await expect(add).toBeFocused();
    await expectInView(add);
    const order = page.getByText('Порядок вопросов и вариантов', { exact: true });
    await order.click();
    for (const name of ['Перемешивать вопросы', 'Перемешивать варианты ответа']) {
      const shuffle = page.getByRole('checkbox', { name, exact: true });
      await shuffle.check();
      await expect(shuffle).toBeChecked();
      const bounds = await shuffle.boundingBox();
      expect(bounds?.width).toBe(20);
      expect(bounds?.height).toBe(20);
    }
    await order.click();
    await add.click();
    const question = page.getByLabel('Текст вопроса 1', { exact: true });
    await expect(question).toBeFocused();
    await expectInView(question);
    await question.fill('Какой датчик измеряет освещённость?');
    await page.getByLabel('Вариант 1.1', { exact: true }).fill('Фоторезистор');
    await page.getByLabel('Вариант 1.2', { exact: true }).fill('Термометр');
    const correct = page.getByRole('radio', { name: 'Верный ответ 1.1' });
    await correct.check();
    await expect(correct).toBeChecked();
    await shot(page, 'quiz-options-' + width);
    await add.click();
    await expect(page.getByLabel('Текст вопроса 2', { exact: true })).toBeFocused();
    await page.getByLabel('Тип вопроса 2', { exact: true }).selectOption('multiple_choice');
    for (const option of ['2.1', '2.2']) {
      await page.getByRole('checkbox', { name: 'Верный ответ ' + option }).check();
    }
    await expect(page.locator('.quiz-author-key input[type=checkbox]:checked')).toHaveCount(2);
  });

  test(`author at ${width}×${height}: course, lesson and embedded project`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await workspace(page);
    await page.route('**/api/modules', (route) =>
      route.fulfill({
        json: {
          items: [
            {
              moduleKey: 'electronics',
              displayName: 'Электроника',
              creatable: true,
              learningCapabilities: { assignable: true },
            },
          ],
        },
      }),
    );
    await page.goto(origin + '/#/challenges');
    await button(page, 'Создать курс').click();
    const modal = page.getByRole('dialog', { name: 'Новый курс' });
    const name = modal.getByLabel('Название', { exact: true });
    await expect(name).toBeFocused();
    await name.fill(courseTitle);
    const create = modal.getByRole('button', { name: 'Создать курс' });
    await name.press('Shift+Tab');
    await expect(create).toBeFocused();
    await create.press('Tab');
    await expect(name).toBeFocused();
    await create.click();
    const lesson = page.getByLabel('Название урока', { exact: true });
    const body = page.getByLabel('Текст блока', { exact: true }).first();
    await expectInView(lesson);
    await expectInView(body);
    await shot(page, 'first-lesson-' + width);
    await lesson.fill('Первый эксперимент');
    await body.fill('Измерьте освещённость');
    await expect.poll(async () => (await body.boundingBox())?.height).toBeLessThan(76);
    const status = page.getByTestId('course-save-state');
    await expect.poll(async () => (await status.boundingBox())?.width).toBeGreaterThanOrEqual(160);
    await button(page, '+ Задание').click();
    const dialog = page.getByRole('dialog', { name: 'Новое задание для урока' });
    await expect(dialog.getByRole('button', { name: 'Вернуться к уроку' })).toContainText(
      'Первый эксперимент',
    );
    await dialog.getByLabel('Название задания', { exact: true }).fill('Схема');
    await dialog.getByLabel('Содержание', { exact: true }).fill('Соберите схему');
    const attach = dialog.getByRole('button', { name: 'Добавить в урок' });
    await expect(attach).toBeDisabled();
    await expectInView(dialog.getByText('Выберите среду для проекта', { exact: false }));
    const environment = dialog.getByLabel('Среда задания', { exact: true });
    await expectInView(environment);
    await environment.selectOption('electronics');
    await expect(attach).toBeEnabled();
    await expect(dialog.getByText('Выберите среду для проекта', { exact: false })).toHaveCount(0);
    await dialog.getByLabel('Тип задания', { exact: true }).selectOption('essay');
    await expect(environment).toHaveCount(0);
    await expect(attach).toBeEnabled();
    await expect(dialog.getByLabel('Содержание', { exact: true })).toHaveValue('Соберите схему');
    await shot(page, 'lesson-assignment-' + width);
  });
}

test('project explanation fits the dialog without available environments', async ({ page }) => {
  const flow = await workspace(page);
  flow.showCourses();
  await page.route('**/api/modules', (route) => route.fulfill({ json: { items: [] } }));
  await page.goto(origin + '/#/challenges');
  await button(page, 'Добавить в курс').click();
  await button(page, 'Добавить урок').click();
  await button(page, '+ Задание').click();
  const dialog = page.getByRole('dialog', { name: 'Новое задание для урока' });
  const message = dialog.getByText(/Нет доступных сред/);
  await expect(message).toBeVisible();
  for (const [width, height] of authorViewports) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await message.scrollIntoViewIfNeeded();
    await expectInView(message);
  }
});

test('ready assignments open the publication picker and require a class before delivery', async ({
  page,
}) => {
  const flow = await workspace(page);
  await page.goto(origin + '/#/challenges');
  await button(page, 'Выдать готовое').click();
  const dialog = page.getByRole('dialog', { name: 'Выдать задание' });
  const send = dialog.getByRole('button', { name: 'Назначить', exact: true });
  await expect(send).toBeDisabled();
  await expect(dialog.getByLabel('Название', { exact: true })).toHaveCount(0);
  await dialog.getByRole('combobox', { name: 'Задание', exact: true }).selectOption(version);
  await expect(dialog.getByText('Посмотреть задание')).toBeVisible();
  await expect(send).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /7А/ }).check();
  await expect(send).toBeEnabled();
  expect(flow.writes).toEqual([]);
  await send.click();
  await expect.poll(() => flow.writes.length).toBe(1);
  expect(flow.writes[0]?.body).toMatchObject({ activityVersionId: version });
});
