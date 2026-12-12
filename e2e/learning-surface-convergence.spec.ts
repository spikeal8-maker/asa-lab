import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import type pg from 'pg';
import { collectBrowserFailures } from './browser-failures';
import { loginWithOrganization } from './organization-login';
import { openPortalSection } from './portal-navigation';
import { e2eAdminPool, seedTeacher, type SeededTeacher } from './seed';

const evidenceDir = 'e2e/artifacts/learning/m0-007';
let admin: pg.Pool;
let teacher: SeededTeacher;
test.use({ actionTimeout: 12000 });

test.beforeAll(async () => {
  admin = e2eAdminPool();
  teacher = await seedTeacher(admin, 'learning-m0-007-browser');
  mkdirSync(evidenceDir, { recursive: true });
});

test.afterAll(async () => {
  await admin.end();
});

async function openLearnerLearning(page: import('@playwright/test').Page): Promise<void> {
  await openPortalSection(page, 'Моё обучение');
  await page
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Задания', exact: true })
    .click();
}

test('teacher issues the first assignment from the class on a small screen and finds it in the journal', async ({
  browser,
  page,
}) => {
  test.setTimeout(120_000);
  await loginWithOrganization(page, teacher);
  await openPortalSection(page, 'Классы');
  await page.getByRole('button', { name: 'Создать класс' }).first().click();
  const create = page.getByRole('dialog', { name: 'Создать класс' });
  const className = 'Первое задание из журнала';
  await create.getByLabel('Название класса').fill(className);
  await create.getByRole('button', { name: 'Создать', exact: true }).click();
  await page
    .getByTestId('classroom-card')
    .filter({ hasText: className })
    .locator('.classroom-row-title')
    .click();

  await page.getByRole('button', { name: 'Добавить ученика' }).click();
  const seat = page.getByRole('dialog');
  await seat.getByLabel('Имя в списке класса').fill('Анна');
  await seat.getByRole('button', { name: 'Добавить', exact: true }).click();
  await expect(seat).toBeHidden();

  const code = page.locator('.classroom-code-chip');
  await code.click();
  const joinCode = (await code.innerText()).trim();
  const learnerCode = page
    .getByRole('row')
    .filter({ hasText: 'Анна' })
    .locator('.classroom-login-handle');
  await learnerCode.click();
  const studentCode = (await learnerCode.innerText()).trim();

  const issue = page.getByRole('button', { name: 'Выдать задание', exact: true });
  await expect(issue).toBeVisible();
  await page.screenshot({ path: evidenceDir + '/issue-from-class-desktop.png' });

  await page.setViewportSize({ width: 390, height: 844 });
  await issue.click();
  const picker = page.getByRole('dialog', { name: 'Назначить задание' });
  await picker.getByRole('button', { name: 'Создать новое задание', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Новое задание класса' });
  const title = 'Почему лампа загорается';
  await editor.getByLabel('Тип задания').selectOption('essay');
  await editor.getByLabel('Название задания', { exact: true }).fill(title);
  await editor
    .getByLabel('Содержание', { exact: true })
    .fill('Объясните, когда лампа в цепи загорится.');
  await editor.getByRole('button', { name: 'К выдаче', exact: true }).click();
  await expect(picker.getByText(title, { exact: true })).toBeVisible();
  await expect(picker.getByLabel('Весь класс')).toBeChecked();
  await picker.screenshot({ path: evidenceDir + '/issue-from-class-mobile.png' });
  await picker.getByRole('button', { name: 'Опубликовать и назначить', exact: true }).click();

  await expect(picker).toBeHidden();
  await expect(issue).toBeFocused();
  await expect(
    page.getByRole('row').filter({ hasText: 'Анна' }).locator('.classroom-roster-done'),
  ).toHaveText('0/1');
  const learner = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const pupil = await learner.newPage();
    await pupil.goto(`/#/join-class?code=${encodeURIComponent(joinCode)}`);
    await pupil.getByLabel('Код ученика', { exact: true }).fill(studentCode);
    await pupil.getByRole('button', { name: 'Войти', exact: true }).click();
    await openLearnerLearning(pupil);
    await pupil.getByRole('button', { name: 'Открыть письменный ответ', exact: true }).click();
    await pupil.getByRole('button', { name: 'Написать ответ', exact: true }).click();
    await pupil.getByLabel('Ваш письменный ответ').fill('Ток течёт по замкнутой цепи.');
    await pupil.getByRole('button', { name: 'Сдать ответ', exact: true }).click();
    await expect(pupil.locator('.essay-response').getByRole('status')).toContainText('Ответ сдан');
    await pupil.screenshot({ path: evidenceDir + '/direct-essay-learner-mobile.png' });
  } finally {
    await learner.close();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Журнал', exact: true }).click();
  await page.getByRole('button', { name: 'Задания', exact: true }).click();
  const table = page.getByRole('table', { name: 'Журнал работ класса' });
  await expect(table.getByRole('columnheader', { name: title })).toBeVisible();
  await expect(table.getByRole('rowheader', { name: 'Анна' })).toBeVisible();
  await page.getByRole('button', { name: 'Ждут проверки: 1', exact: true }).click();
  await page.getByRole('button', { name: `Проверить: ${title} · Анна`, exact: true }).click();
  const review = page.getByRole('region', { name: 'Проверка сдачи' });
  await expect(review.getByTestId('submission-essay-text')).toHaveText(
    'Ток течёт по замкнутой цепи.',
  );
  await review.getByRole('button', { name: 'Принять выполнение', exact: true }).click();
  await expect(review.getByText(/Ревизия 1 · Принято/)).toBeVisible();
  await page.getByRole('button', { name: 'Обучение', exact: true }).click();
  await page.getByRole('button', { name: 'Отдельные задания', exact: true }).click();
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.getByRole('button', { name: 'Посмотреть работу', exact: true }).click();
  await expect(review.getByText(/Ревизия 1 · Принято/)).toBeVisible();
  await page.getByRole('link', { name: '← К заданию', exact: true }).click();
  await expect(page.locator('.assignment-detail-heading h2')).toHaveText(title);
  await expect(page.getByTestId('assignment-progress')).toContainText('Анна');
});

test('legacy, revision and selected-result semantics stay equal across learner and teacher surfaces', async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  const teacherFailures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
  await loginWithOrganization(page, teacher);
  await openPortalSection(page, 'Классы');
  await page.getByRole('button', { name: 'Создать класс' }).first().click();
  const create = page.getByRole('dialog', { name: 'Создать класс' });
  await create.getByLabel('Название класса').fill('Canonical M0-007');
  await create.getByRole('button', { name: 'Создать', exact: true }).click();
  await page
    .getByTestId('classroom-card')
    .filter({ hasText: 'Canonical M0-007' })
    .locator('.classroom-row-title')
    .click();
  const classroomHash = new URL(page.url()).hash;
  const classroomId = classroomHash.match(/[0-9a-f]{8}-[0-9a-f-]{27}/i)?.[0];
  expect(classroomId).toBeTruthy();
  await page.locator('.classroom-code-chip').click();
  const joinCode = (await page.locator('.classroom-code-chip').innerText()).trim();
  await page.getByRole('button', { name: 'Добавить ученика' }).click();
  const seatDialog = page.getByRole('dialog');
  await seatDialog.getByLabel('Имя в списке класса').fill('Алина Canonical');
  await seatDialog.getByRole('button', { name: 'Добавить', exact: true }).click();
  const successRibbon = page
    .locator('.system-feedback-ribbon.system-feedback-success')
    .filter({ hasText: /Алина Canonical добавлен/ });
  await expect(successRibbon).toHaveCount(1);
  await expect(successRibbon).toBeVisible();
  const statusAnnouncement = page.locator('.system-feedback-announcement[role="status"]');
  await expect(statusAnnouncement).toHaveCount(1);
  await expect(statusAnnouncement).toContainText(/Успех\. Алина Canonical добавлен/);
  const studentRow = page.getByRole('row').filter({ hasText: 'Алина Canonical' });
  await expect(studentRow).toBeVisible();
  await studentRow.locator('.classroom-login-handle').click();
  const studentCode = (await studentRow.locator('.classroom-login-handle').innerText()).trim();
  expect(studentCode).toMatch(/^[2346789ACDEFGHJKMNPQRTUVWXYacdefghjkmnpqrtuvwxy]{6}$/);

  const scope = await admin.query(
    `SELECT classroom.id AS classroom_id,classroom.tenant_id AS classroom_tenant_id,
            classroom.school_id AS classroom_school_id,
            classroom.created_by AS classroom_created_by,
            seat.id AS seat_id
       FROM classrooms classroom
       JOIN classroom_student_seats seat ON seat.classroom_id=classroom.id
      WHERE classroom.id=$1
        AND seat.display_label='Алина Canonical'
      LIMIT 1`,
    [classroomId],
  );
  const identity = await admin.query(
    `SELECT account_id,principal_id FROM legacy_user_account_links
      WHERE tenant_id=$1 AND user_id=$2`,
    [teacher.tenantId, teacher.teacherId],
  );
  const row = scope.rows[0] as {
    classroom_id: string;
    classroom_tenant_id: string;
    classroom_school_id: string;
    classroom_created_by: string;
    seat_id: string;
    account_id: string;
    principal_id: string;
    assignment_id: string;
  };
  row.account_id = identity.rows[0].account_id as string;
  row.principal_id = identity.rows[0].principal_id as string;
  const task = await admin.query(
    `INSERT INTO teacher_assignments
       (tenant_id,owner_principal_id,title,brief,module_key,visibility)
     VALUES ($1,$2,'Canonical project','Build a project','electronics','private') RETURNING id`,
    [teacher.tenantId, row.principal_id],
  );
  const handout = await admin.query(
    `INSERT INTO classroom_assignments
       (tenant_id,classroom_id,assignment_id,status,created_by)
     VALUES ($1,$2,$3,'open',$4) RETURNING id`,
    [row.classroom_tenant_id, row.classroom_id, task.rows[0].id, row.classroom_created_by],
  );
  row.assignment_id = handout.rows[0].id as string;

  const learnerPrincipal = await admin.query(
    `SELECT principal_id FROM student_seat_principal($1)`,
    [row.seat_id],
  );
  const project = await admin.query(
    `INSERT INTO projects
       (tenant_id,project_scope,classroom_id,module_key,title,owner_principal_id)
     VALUES ($1,'classroom',$2,'electronics','Canonical learner work',$3)
     RETURNING id`,
    [row.classroom_tenant_id, row.classroom_id, learnerPrincipal.rows[0].principal_id],
  );
  await admin.query(
    `INSERT INTO project_drafts
       (tenant_id,project_id,document_json,revision,updated_by_principal_id)
     VALUES ($1,$2,'{"schemaVersion":1,"components":[]}'::jsonb,1,$3)`,
    [row.classroom_tenant_id, project.rows[0].id, learnerPrincipal.rows[0].principal_id],
  );
  await admin.query(
    `INSERT INTO classroom_assignment_work
       (tenant_id,assignment_id,seat_id,project_id)
     VALUES ($1,$2,$3,$4)`,
    [row.classroom_tenant_id, row.assignment_id, row.seat_id, project.rows[0].id],
  );
  const studentContext = await browser.newContext();
  const student = await studentContext.newPage();
  const studentFailures = collectBrowserFailures(student, {
    allowAnonymousSessionProbe: true,
    allowAdminAccessProbe: true,
  });
  await student.goto(`/#/join-class?code=${encodeURIComponent(joinCode)}`);
  await expect(student.getByLabel('Код ученика', { exact: true })).toBeVisible();
  await expect(student.getByRole('button', { name: 'Продолжить', exact: true })).toHaveCount(0);
  await student.getByLabel('Код ученика', { exact: true }).fill(studentCode);
  await student.getByRole('button', { name: 'Войти', exact: true }).click();
  await openLearnerLearning(student);
  const historicalProof = await admin.query(
    `SELECT learning_legacy_direct_provenance($1,$2,$3,$4) AS proof`,
    [learnerPrincipal.rows[0].principal_id, row.seat_id, row.assignment_id, project.rows[0].id],
  );
  expect(historicalProof.rows[0]?.proof).toMatchObject({
    legacyDirect: true,
    legacyCourseLesson: false,
    legacyProjectReadable: true,
  });
  const assignment = student
    .getByTestId('seat-assignments')
    .locator('li')
    .filter({ hasText: 'Canonical project' });
  await expect(assignment).toContainText('В работе');
  await expect(assignment.getByRole('button', { name: 'Открыть работу' })).toBeVisible();
  await expect(assignment.getByRole('button', { name: 'Сдать', exact: true })).toBeEnabled();
  const historicalProject = await student.request.get(`/api/projects/${project.rows[0].id}`);
  expect(historicalProject.ok()).toBeTruthy();
  expect((await historicalProject.json()).project).toMatchObject({
    id: project.rows[0].id,
    scope: 'classroom',
    classroomId: row.classroom_id,
  });

  // Regression A: historical timestamp only. It is submitted, never a normal review queue item.
  await admin.query(
    `UPDATE classroom_assignment_work SET submitted_at='2026-08-25T10:00:00Z'
      WHERE assignment_id=$1 AND seat_id=$2`,
    [row.assignment_id, row.seat_id],
  );
  await student.reload();
  await openLearnerLearning(student);
  await expect(assignment).toContainText('Сдано · результат ещё не опубликован');
  await expect(assignment).not.toContainText(/legacy|migration|unresolved|миграц/i);
  await assignment.screenshot({ path: `${evidenceDir}/regression-a-learner-submitted.png` });
  await page.reload();
  await page.getByRole('button', { name: 'Журнал', exact: true }).click();
  await page.getByRole('button', { name: 'Задания', exact: true }).click();
  const gradeRow = page
    .getByRole('table', { name: 'Журнал работ класса' })
    .getByRole('row')
    .filter({ hasText: 'Алина Canonical' });
  await expect(gradeRow).toContainText('Сдано');
  await expect(gradeRow).not.toContainText('Не начинал');
  await expect(page.getByText('Ждут проверки: 0', { exact: true })).toBeVisible();
  await expect(gradeRow).toContainText(
    'Историческая сдача: точное immutable evidence не восстановлено',
  );
  await gradeRow.screenshot({ path: `${evidenceDir}/regression-a-teacher-gradebook.png` });

  // Regression B: immutable Attempt wins after legacy submitted_at is cleared.
  await admin.query(
    `UPDATE classroom_assignment_work SET submitted_at=NULL
      WHERE assignment_id=$1 AND seat_id=$2`,
    [row.assignment_id, row.seat_id],
  );
  await student.reload();
  await openLearnerLearning(student);
  await expect(assignment.getByRole('button', { name: 'Сдать', exact: true })).toBeEnabled();
  student.once('dialog', (dialog) => dialog.accept());
  const [submittedResponse] = await Promise.all([
    student.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/class-join/me/assignments/${row.assignment_id}/submit`) &&
        response.request().method() === 'POST',
    ),
    assignment.getByRole('button', { name: 'Сдать', exact: true }).click(),
  ]);
  expect(submittedResponse.ok()).toBeTruthy();
  const submitted = (await submittedResponse.json()) as { attemptId: string; projectId: string };
  expect(submitted.projectId).toBe(project.rows[0].id);
  await admin.query(`SELECT * FROM learning_attempt_review($1,$2,$3,$4,$5,$6,$7,$8)`, [
    row.account_id,
    row.principal_id,
    row.classroom_id,
    submitted.attemptId,
    'changes_requested',
    null,
    'Нужно поправить соединение.',
    'Browser regression B',
  ]);
  await student.reload();
  await openLearnerLearning(student);
  await expect(assignment).toContainText('Нужна доработка');
  await page.reload();
  await page.getByRole('button', { name: 'Журнал', exact: true }).click();
  await page.getByRole('button', { name: 'Задания', exact: true }).click();
  await expect(gradeRow).toContainText('На доработке');
  await gradeRow.screenshot({ path: `${evidenceDir}/regression-b-changes-requested.png` });

  // Regression C: retain a real accepted result while a later Attempt is in progress.
  const acceptedSubmission = await admin.query(
    'SELECT * FROM learning_project_submission_create($1,$2,$3)',
    [row.seat_id, row.assignment_id, `m007-resubmit-${Date.now()}`],
  );
  const acceptedAttempt = acceptedSubmission.rows[0].attempt_id;
  const reviewed = await admin.query(
    'SELECT * FROM learning_attempt_review($1,$2,$3,$4,$5,$6,$7,$8)',
    [
      row.account_id,
      row.principal_id,
      row.classroom_id,
      acceptedAttempt,
      'accepted',
      80,
      'Опубликованный результат',
      'Browser regression C',
    ],
  );
  expect(reviewed.rows[0].assessment_result_id).toBeTruthy();
  expect(
    (
      await admin.query('SELECT state FROM learning_attempts WHERE id=ANY($1::uuid[])', [
        [submitted.attemptId, acceptedAttempt],
      ])
    ).rows,
  ).toEqual([{ state: 'closed' }, { state: 'closed' }]);
  expect(
    (
      await admin.query(
        'SELECT count(*)::int AS n FROM gradebook_entries WHERE classroom_assignment_id=$1 AND seat_id=$2',
        [row.assignment_id, row.seat_id],
      )
    ).rows[0].n,
  ).toBe(1);
  await admin.query(
    `INSERT INTO learning_attempts
       (tenant_id,classroom_id,classroom_assignment_id,learning_activity_version_id,
        seat_id,learner_identity_id,attempt_number,state,started_at)
     SELECT tenant_id,classroom_id,classroom_assignment_id,learning_activity_version_id,
            seat_id,learner_identity_id,3,'in_progress',now()
       FROM learning_attempts WHERE id=$1`,
    [acceptedAttempt],
  );
  await student.reload();
  await openLearnerLearning(student);
  await expect(assignment).toContainText('В работе');
  await student
    .getByRole('navigation', { name: 'Разделы моего обучения' })
    .getByRole('link', { name: 'Результаты', exact: true })
    .click();
  const learnerResult = student
    .locator('.seat-results li')
    .filter({ hasText: 'Canonical project' });
  await expect(learnerResult).toContainText('80/100');
  await expect(learnerResult).toContainText('В работе');
  await learnerResult.screenshot({ path: `${evidenceDir}/regression-c-learner-result.png` });
  await page.reload();
  await page.getByRole('button', { name: 'Журнал', exact: true }).click();
  await page.getByRole('button', { name: 'Задания', exact: true }).click();
  await expect(gradeRow).toContainText('В работе');
  await expect(gradeRow).toContainText('Зачёт');
  const gradebookRead = await page.request.get(`/api/classrooms/${row.classroom_id}/gradebook`);
  expect(gradebookRead.ok()).toBeTruthy();
  expect((await gradebookRead.json()).items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        assignmentId: row.assignment_id,
        seatId: row.seat_id,
        points: 80,
        maxPoints: 100,
        outcome: 'passed',
      }),
    ]),
  );
  await gradeRow.screenshot({ path: `${evidenceDir}/regression-c-teacher-result.png` });

  // Regression D: compatibility max_points=1 is structural only and never appears as a grade.
  const compatibilityTask = await admin.query(
    `INSERT INTO teacher_assignments
       (tenant_id,owner_principal_id,title,brief,module_key,visibility)
     VALUES ($1,$2,'Compatibility ungraded','Migration-only snapshot','electronics','private')
     RETURNING id`,
    [teacher.tenantId, row.principal_id],
  );
  await admin.query(
    `INSERT INTO classroom_assignments
       (tenant_id,classroom_id,assignment_id,status,created_by)
     VALUES ($1,$2,$3,'open',$4)`,
    [
      row.classroom_tenant_id,
      row.classroom_id,
      compatibilityTask.rows[0].id,
      row.classroom_created_by,
    ],
  );
  const client = await admin.connect();
  try {
    await client.query(
      `SELECT set_config('app.learning_m0_006_environment','isolated_test',false)`,
    );
    await client.query(`SELECT learning_m0_convergence_apply($1,$2,$3,$4)`, [
      `m007-browser-compat-${Date.now()}`,
      row.classroom_school_id,
      '9'.repeat(64),
      '2026-08-25T12:00:00Z',
    ]);
  } finally {
    client.release();
  }
  const compatibility = await admin.query(
    `SELECT count(*)::integer AS count
       FROM learning_migration_compatibility_activity_versions compatibility
       JOIN classroom_assignments assignment
         ON assignment.id=compatibility.classroom_assignment_id
      WHERE assignment.classroom_id=$1
        AND compatibility.grading_semantics='unknown'
        AND compatibility.reusable_authored_content=false`,
    [row.classroom_id],
  );
  expect(compatibility.rows[0].count).toBeGreaterThan(0);
  await page.reload();
  await page.getByRole('button', { name: 'Журнал', exact: true }).click();
  await page.getByRole('button', { name: 'Задания', exact: true }).click();
  const gradebook = page.getByRole('table', { name: 'Журнал работ класса' });
  await expect(gradebook).not.toContainText(/1\s*\/\s*1|60%|100%/);
  await gradebook.screenshot({ path: `${evidenceDir}/regression-d-unknown-grading.png` });

  teacherFailures.assertEmpty();
  studentFailures.assertEmpty();
  await studentContext.close();
});
