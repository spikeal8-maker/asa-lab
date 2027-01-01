import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { loginWithOrganization, isolateOptionalMaxSdk } from './organization-login';
import { e2eAdminPool, seedTeacher } from './seed';

const pupil = 'Маша Смирнова';
const other = 'Антон Серов';
const notifications = '/#/account/notifications';
const exact = { exact: true } as const;

async function post<T>(teacher: Page, path: string, data: unknown): Promise<T> {
  const response = await teacher.request.post(path, {
    headers: { origin: new URL(teacher.url()).origin, 'idempotency-key': randomUUID() },
    data,
  });
  expect(response.ok(), path + ' HTTP ' + response.status()).toBe(true);
  return response.json();
}

interface Classroom {
  teacher: Page;
  learner: Page;
  room: string;
  seatId: string;
  info: TestInfo;
}

// New teacher, class, learner and cookie jars for each journey. Seed the roster,
// never the settings under test. Isolate only the optional third-party MAX SDK.
function journey(title: string, run: (classroom: Classroom) => Promise<void>) {
  test(title, async ({ page: teacher, browser, baseURL }, info) => {
    test.setTimeout(180_000);
    if (baseURL !== 'http://127.0.0.1:4612') throw new Error('Expected the isolated E2E origin');
    for (const key of ['TEST_DATABASE_URL', 'APP_TEST_DATABASE_URL'])
      expect(new URL(process.env[key]!).pathname.endsWith('_test')).toBe(true);
    const db = e2eAdminPool();
    const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
    try {
      await teacher.setViewportSize({ width: 1440, height: 900 });
      await isolateOptionalMaxSdk(teacher.context());
      await isolateOptionalMaxSdk(context);
      await loginWithOrganization(teacher, await seedTeacher(db, 'settings-ui'));
      const { classroom } = await post<{ classroom: { id: string } }>(teacher, '/api/classrooms', {
        title: 'Класс ' + randomUUID().slice(0, 8),
        ageBand: 'mixed',
        topicKeys: [],
        safeModeDefault: true,
      });
      const room = '/api/classrooms/' + classroom.id;
      const { student } = await post<{ student: { id: string } }>(teacher, room + '/seats', {
        displayLabel: pupil,
        safeMode: true,
      });
      const { studentCode } = await post<{ studentCode: string }>(
        teacher,
        room + '/seats/' + student.id + '/code',
        { requestId: randomUUID() },
      );
      await post(teacher, room + '/seats', { displayLabel: other, safeMode: true });
      const detail = await teacher.request.get(room);
      expect(detail.ok()).toBe(true);
      const { joinCode } = (await detail.json()).classroom;
      const learner = await context.newPage();
      await learner.goto('/#/join-class?code=' + encodeURIComponent(joinCode));
      await learner.getByLabel('Код ученика', exact).fill(studentCode);
      const [login] = await Promise.all([
        learner.waitForResponse(
          (r) => r.url().endsWith('/api/class-join/me') && r.request().method() === 'GET',
        ),
        learner.getByRole('button', { name: 'Войти', ...exact }).click(),
      ]);
      expect(login.status()).toBe(200);
      expect(await login.json()).toMatchObject({
        authenticated: true,
        student: { seatId: student.id },
      });
      await expect(learner.locator('.portal-sidebar-profile-copy')).toContainText(pupil);
      await learner.goto('/#/account/profile');
      await expect(learner.locator('.seat-account-facts')).toBeVisible();
      await expect(learner.locator('.seat-account-facts')).toContainText(pupil);
      await teacher.goto('/#/classrooms/' + classroom.id);
      await expect(teacher.getByRole('row').filter({ hasText: pupil })).toBeVisible();
      console.log('[classroom] Two signed-in browsers, teacher 1440px and learner 390px');
      await run({ teacher, learner, room, info, seatId: student.id });
    } finally {
      await context.close();
      await db.end();
    }
  });
}

function tab(page: Page, name: string) {
  return page
    .getByRole('navigation', { name: 'Разделы класса', ...exact })
    .getByRole('button', { name, ...exact })
    .click();
}

async function section(page: Page, name: string) {
  await page.getByRole('button', { name: 'К разделу «' + name + '»', ...exact }).click();
  const group = page.getByRole('group', { name: 'Раздел «' + name + '»', ...exact });
  await expect(group).toBeInViewport();
  return group;
}

journey(
  'Class properties, personal protection, cancellation and reset for active and issued pupils',
  async ({ teacher, learner, info }) => {
    await tab(teacher, 'Настройки');
    await teacher.getByRole('button', { name: 'Название и свойства класса' }).click();
    const dialog = teacher.getByRole('dialog', { name: 'Свойства класса' });
    const title = 'Практикум по электрическим цепям';
    await dialog.getByLabel('Название класса', exact).fill(title);
    await dialog.getByRole('button', { name: 'Сохранить', ...exact }).click();
    await expect(dialog).toBeHidden();
    await teacher.reload();
    await expect(teacher.locator('.classroom-head')).toContainText(title);
    await learner.reload();
    const facts = learner.locator('.seat-account-facts');
    const protection = facts.locator('div').filter({ hasText: 'Безопасный режим' }).locator('dd');
    await expect(facts).toContainText(title);
    await expect(protection).toHaveText('Включён');

    await tab(teacher, 'Настройки');
    const all = teacher.getByRole('checkbox', { name: 'Безопасный режим для всех' });
    await expect(all).toBeChecked();
    await teacher.getByText('Безопасный режим для всех', exact).click();
    const reset = teacher.getByRole('button', { name: 'Обычный доступ для всех' });
    await expect(reset).toBeEnabled();
    await expect(teacher.getByText('С личной защитой · 2', exact)).toBeVisible();
    await learner.reload();
    await expect(protection).toHaveText('Включён');
    teacher.once('dialog', (d) => d.dismiss());
    await reset.click();
    await teacher.reload();
    await tab(teacher, 'Настройки');
    await expect(all).not.toBeChecked();
    await expect(teacher.getByText('С личной защитой · 2', exact)).toBeVisible();
    teacher.once('dialog', (d) => d.accept());
    await reset.click();
    await expect(teacher.getByText('С личной защитой · 0', exact)).toBeVisible();
    await learner.reload();
    await expect(protection).toHaveText('Выключен');
    await learner.screenshot({ path: info.outputPath('learner-ordinary-access.png') });
    await teacher.reload();
    const personal = (name: string) =>
      teacher.getByRole('checkbox', { name: 'Безопасный режим: ' + name, ...exact });
    await expect(personal(other)).not.toBeChecked();
    await expect(personal(pupil)).not.toBeChecked();
    await personal(pupil).press('Space');
    await expect(personal(pupil)).toBeChecked();
    await expect(personal(pupil)).toBeEnabled();
    await expect(personal(other)).not.toBeChecked();
    await learner.reload();
    await expect(protection).toHaveText('Включён');
    console.log(
      '[classroom] Title persisted. Individual protection survived global OFF and cancellation. Confirmed reset affected both pupils. Individual ON restored only one.',
    );
  },
);

async function gradeAndRead({ teacher, learner }: Classroom) {
  await tab(teacher, 'Настройки');
  const manual = await section(teacher, 'Шкала журнала');
  await manual.getByLabel('Шкала новых столбцов').selectOption('hundred');
  await manual.getByRole('button', { name: 'Сохранить шкалу', ...exact }).click();
  await expect(manual.getByRole('status')).toContainText('Шкала сохранена');

  const tasks = await section(teacher, 'Шкала заданий');
  await tasks.getByLabel('Название шкалы', exact).fill('Два уровня');
  await tasks.getByLabel('Обозначение оценки 1', exact).fill('Повторить');
  await tasks.getByLabel('Порог 2, %', exact).fill('58.35');
  await tasks.getByLabel('Обозначение оценки 2', exact).fill('Освоено');
  await tasks.getByRole('button', { name: 'Сохранить шкалу для новых заданий' }).click();
  await expect(tasks.getByRole('status')).toContainText('Выбрана шкала «Два уровня», версия 1.');
  await teacher.reload();
  await tab(teacher, 'Настройки');
  await expect(manual.getByLabel('Шкала новых столбцов')).toHaveValue('hundred');
  await expect(tasks.getByLabel('Порог 2, %', exact)).toHaveValue('58.35');
  await expect(tasks.getByLabel('Обозначение оценки 2', exact)).toHaveValue('Освоено');

  const date = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const month = date.slice(0, 7);
  await tab(teacher, 'Журнал');
  const journal = teacher.getByRole('region', { name: 'Ручной журнал', ...exact });
  await journal.getByLabel('Месяц журнала', exact).fill(month);
  await journal.getByRole('button', { name: '+ Столбец', ...exact }).click();
  await journal.getByLabel('Дата занятия').fill(date);
  await journal.getByLabel('Категория занятия').fill('Измерения');
  await journal.getByRole('button', { name: 'Сохранить столбец' }).click();
  const label = pupil + ', ' + date + ', Измерения:';
  const cell = journal.getByRole('button', { name: label });
  await cell.click();
  const grade = teacher
    .getByRole('region', { name: 'Оценка: ' + pupil })
    .getByLabel('Оценка', exact);
  await grade.fill('80');
  await grade.press('Enter');
  await expect(cell).toHaveAttribute('aria-label', label + ' 80');
  await learner.goto('/#/learning?journalMonth=' + month);
  const result = learner
    .getByRole('region', { name: 'Мои оценки по датам' })
    .locator('li')
    .filter({ hasText: 'Измерения' })
    .locator('b');
  await expect(result).toHaveText('80');
  await learner.reload();
  await expect(result).toHaveText('80');
  console.log(
    '[classroom] Both scales reloaded. Teacher entered 80/100 and learner saw the same grade after reload.',
  );
}

async function checkChat(learner: Page, allowed: boolean) {
  // Read only the normal status request made by the school chat. Do not send
  // a prompt, require an AI provider or interpret a disabled provider as a ban.
  const [response] = await Promise.all([
    learner.waitForResponse((r) => new URL(r.url()).pathname === '/api/ai/status'),
    new URL(learner.url()).hash === '#/ai' ? learner.reload() : learner.goto('/#/ai'),
  ]);
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({ canGenerate: allowed });
  await expect(learner.getByText('Школьный чат', { exact: true })).toBeVisible();
  const editor = learner.getByRole('textbox', { name: 'Сообщение ИИ' });
  if (allowed) {
    await expect(editor).toBeEnabled();
  } else {
    await expect(editor).toBeDisabled();
    await expect(learner.getByRole('button', { name: 'Проверить доступ', ...exact })).toBeVisible();
  }
}

journey(
  'Teacher weights affect the actual grade-based rating, school chat and individual exceptions',
  async (classroom) => {
    const { teacher, learner, info } = classroom;
    await gradeAndRead(classroom);
    await tab(teacher, 'Настройки');
    const rating = await section(teacher, 'Рейтинг');
    const period = rating.getByLabel('Период рейтинга');
    const gradeWeight = rating.getByLabel('Вес · Оценки', exact);
    const save = rating.getByRole('button', { name: 'Сохранить рейтинг', ...exact });
    const projects = rating.getByLabel('Проекты', exact);
    const grades = rating.getByLabel('Оценки', exact);
    await period.selectOption('7');
    for (const name of ['Активные дни', 'Дни со входом', 'Активное время'])
      await rating.getByLabel(name, exact).uncheck();
    await projects.check();
    await grades.check();
    await gradeWeight.selectOption('3');
    await save.click();
    await expect(teacher.locator('.system-feedback-ribbon.system-feedback-success')).toContainText(
      'Рейтинг сохранён',
    );
    // One manual 80/100 and no projects. The weighted mean is (3*80+1*0)/4.
    await teacher.reload();
    await expect(teacher.getByLabel('Рейтинг: ' + pupil).locator('strong')).toHaveText('60');
    const firstPlace = teacher.getByLabel('Рейтинг: ' + pupil).getByRole('img', {
      name: '1-е место в классе за 7 дней.',
      ...exact,
    });
    await expect(firstPlace).toBeVisible();
    await expect(teacher.locator('.participant-rating-medal')).toHaveCount(1);
    await tab(teacher, 'Настройки');
    await expect(period).toHaveValue('7');
    await expect(gradeWeight).toHaveValue('3');
    const ai = await section(teacher, 'ИИ-чат');
    await ai.getByText(/Индивидуальные разрешения ·/).click();
    const admission = ai.getByRole('listitem').filter({ hasText: pupil });
    await expect(admission).toContainText('Доступ закрыт · Рейтинг: 60');
    await checkChat(learner, false);
    // Both labels wrap their select, so their text also includes the options.
    const rule = ai.getByLabel('Правило класса');
    await expect(rule).toBeEnabled();
    await rule.selectOption('rating');
    await expect(rule).toHaveValue('rating');
    const minimum = ai.getByLabel('Минимальный рейтинг');
    await expect(minimum).toBeEnabled();
    await minimum.fill('60');
    await ai.getByRole('button', { name: 'Сохранить правило класса' }).click();
    await expect(admission).toContainText('Доступ разрешён · Рейтинг: 60');
    await checkChat(learner, true);

    // Turning rating off must immediately refresh admission in the other panel,
    // while preserving the teacher's unsaved personal override.
    const override = admission.getByLabel('Доступ для ' + pupil);
    await expect(override).toBeEnabled();
    await override.selectOption('allow');
    await section(teacher, 'Рейтинг');
    await projects.uncheck();
    await grades.uncheck();
    await save.click();
    await expect(admission).toContainText('Доступ закрыт · Рейтинг: нет');
    await expect(override).toHaveValue('allow');
    await checkChat(learner, false);
    await section(teacher, 'ИИ-чат');
    const apply = admission.getByRole('button', { name: 'Сохранить доступ: ' + pupil, ...exact });
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(admission).toContainText('Доступ разрешён · Рейтинг: нет');
    await checkChat(learner, true);
    await override.selectOption('inherit');
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(admission).toContainText('Доступ закрыт · Рейтинг: нет');
    await teacher.reload();
    await expect(teacher.getByLabel('Рейтинг: ' + pupil)).toContainText('Выключен');
    await expect(teacher.locator('.participant-rating-medal')).toHaveCount(0);
    await tab(teacher, 'Настройки');
    await section(teacher, 'Рейтинг');
    await expect(grades).not.toBeChecked();
    await projects.check();
    await grades.check();
    await rating.getByRole('button', { name: 'Равные веса' }).click();
    await expect(gradeWeight).toHaveValue('1');
    await save.click();
    await expect(teacher.locator('.system-feedback-ribbon.system-feedback-success')).toContainText(
      'Рейтинг сохранён',
    );
    await tab(teacher, 'Ученики');
    await expect(teacher.getByLabel('Рейтинг: ' + pupil).locator('strong')).toHaveText('40');
    await expect(firstPlace).toBeVisible();
    await checkChat(learner, false);
    await learner.screenshot({ path: info.outputPath('learner-chat-below-rating.png') });
    console.log(
      '[classroom] Weighted rating 60, disabled rating, individual allowance, removal and equal weights 40. School chat admission verified without generation.',
    );
  },
);

async function savePreferences(prefs: Locator) {
  await prefs.getByRole('button', { name: 'Сохранить оповещения', ...exact }).click();
  await expect(prefs.getByText('Настройки сохранены.', exact)).toBeVisible();
}

// Create an actual published assignment and change only its deadline using
// teacher APIs. Delivery must happen in the regular server sweep and inbox poll.
async function assign({ teacher, room, seatId }: Classroom, title: string) {
  const draft = await post<{ id: string; draftRevision: number }>(
    teacher,
    '/api/learning/activities',
    {
      scope: 'school',
      visibility: 'private',
      kind: 'project',
      title,
      instructions: 'Соберите цепь со светодиодом.',
      resultMode: 'completion',
      maxPoints: null,
      moduleKey: 'electronics',
      quizVersionId: null,
      requestId: randomUUID(),
      policies: {
        attemptPolicy: { maxAttempts: 2 },
        resultSelectionPolicy: { mode: 'latest' },
        completionPolicy: { mode: 'submission' },
        latePolicy: { mode: 'allow_mark_late' },
        assessmentPolicy: { mode: 'manual' },
        feedbackReleasePolicy: { mode: 'after_review' },
      },
    },
  );
  const version = await post<{ id: string }>(
    teacher,
    '/api/learning/activities/' + draft.id + '/publish',
    { expectedRevision: draft.draftRevision, requestId: randomUUID() },
  );
  const run = await post<{ assignmentId: string; assignedCount: number }>(
    teacher,
    room + '/learning/activity-runs',
    {
      activityVersionId: version.id,
      audienceType: 'named_learners',
      seatIds: [seatId],
      dueAt: null,
      requestId: randomUUID(),
    },
  );
  expect(run.assignedCount).toBe(1);
  const path = room + '/assignments/' + run.assignmentId + '/conditions';
  const deadline = async (hours: number) => {
    const current = await teacher.request.get(path);
    expect(current.ok()).toBe(true);
    await post(teacher, path, {
      expectedRevision: (await current.json()).revision,
      overrides: { dueAt: new Date(Date.now() + hours * 3_600_000).toISOString() },
      reason: 'Изменение срока практикума',
      requestId: randomUUID(),
    });
  };
  return { deadline, assignmentId: run.assignmentId };
}

journey(
  'Due and overdue reminders reach the learner, while the teacher opts out only of overdue reminders',
  async (classroom) => {
    const { teacher, learner, info } = classroom;
    await tab(teacher, 'Настройки');
    const reminders = await section(teacher, 'Напоминания');
    const due = reminders.getByLabel('Напоминать о приближении срока', exact);
    const overdue = reminders.getByLabel('Напоминать о просроченных действиях', exact);
    await expect(due).not.toBeChecked();
    await expect(overdue).not.toBeChecked();
    await due.check();
    await overdue.check();
    await reminders.getByRole('button', { name: 'Применить для учащихся класса' }).click();
    await expect(teacher.locator('.system-feedback-ribbon.system-feedback-success')).toContainText(
      'Напоминания ученикам сохранены.',
    );
    const personal = (page: Page) =>
      page.getByRole('region', { name: 'Учебные оповещения — только для меня', ...exact });
    await section(teacher, 'Мои оповещения');
    const prefs = personal(teacher);
    const rule = prefs.getByLabel('Мои оповещения об этом классе', exact);
    const soon = prefs.getByLabel('Скоро срок', exact);
    const late = prefs.getByLabel('Просроченные задания', exact);
    await rule.selectOption('custom');
    await soon.selectOption('on');
    await late.selectOption('off');
    await savePreferences(prefs);
    await teacher.reload();
    await tab(teacher, 'Настройки');
    await expect(due).toBeChecked();
    await expect(overdue).toBeChecked();
    await expect(rule).toHaveValue('custom');
    await expect(soon).toHaveValue('on');
    await expect(late).toHaveValue('off');

    await learner.goto(notifications);
    const own = personal(learner);
    const receiveSoon = own.getByRole('checkbox', { name: 'Скоро срок', ...exact });
    const receiveLate = own.getByRole('checkbox', { name: 'Просроченные задания', ...exact });
    await expect(receiveSoon).not.toBeChecked();
    await expect(receiveLate).not.toBeChecked();
    await receiveSoon.check();
    await receiveLate.check();
    await savePreferences(own);
    await learner.reload();
    await expect(receiveSoon).toBeChecked();
    await expect(receiveLate).toBeChecked();
    console.log('[classroom] Class, teacher and learner delivery rules persisted independently.');

    const title = 'Практикум по сборке цепи';
    const { deadline, assignmentId } = await assign(classroom, title);
    const inbox = (page: Page) =>
      page.getByRole('region', { name: 'События уведомлений', ...exact });
    const events = (page: Page, heading: string) =>
      inbox(page).locator('li').filter({ hasText: title }).filter({ hasText: heading });
    const dueMsg = events(learner, 'Срок скоро');
    const pastMsg = events(learner, 'Срок прошёл');
    await deadline(1);
    await expect(dueMsg).toHaveCount(1, { timeout: 50_000 });
    await expect(dueMsg.getByRole('link', { name: 'Открыть' })).toHaveAttribute(
      'href',
      '#/learning?assignment=' + assignmentId,
    );
    await deadline(-1);
    await expect(pastMsg).toHaveCount(1, { timeout: 50_000 });
    await expect(pastMsg).toHaveAttribute('data-unread', 'true');
    await learner.screenshot({ path: info.outputPath('learner-reminders.png'), fullPage: true });
    await inbox(learner).getByRole('button', { name: 'Отметить прочитанными' }).click();
    await expect(pastMsg).toHaveAttribute('data-unread', 'false');
    await learner.reload();
    await expect(dueMsg).toHaveAttribute('data-unread', 'false');
    await expect(pastMsg).toHaveAttribute('data-unread', 'false');
    await teacher.goto(notifications);
    await expect(events(teacher, 'Срок скоро')).toHaveCount(1);
    await expect(events(teacher, 'Срок прошёл')).toHaveCount(0);
    console.log(
      '[classroom] Server delivered one upcoming and one missed deadline. Read state survived reload. Teacher received only the upcoming deadline.',
    );
  },
);
