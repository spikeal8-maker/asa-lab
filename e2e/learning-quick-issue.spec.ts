import { test, expect } from '@playwright/test';
import { e2eAdminPool, seedTeacher, type SeededTeacher } from './seed';
import { issuanceFixture } from './learning-issuance-fixture';

let teacher: SeededTeacher;
const { createClassWithStudents, openAssignments, learnerAssignments } = issuanceFixture(
  () => teacher,
);
test.use({ actionTimeout: 12000 });
test.beforeAll(async () => {
  const pool = e2eAdminPool();
  try {
    teacher = await seedTeacher(pool, 'quick-issue-browser');
  } finally {
    await pool.end();
  }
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
    const help = learner.page.locator('.lesson-help');
    await help.getByText('Нужна помощь', { exact: true }).click();
    await expect(help).toContainText('Личная переписка не передаётся');
    await help.getByRole('button', { name: 'Попросить помощи' }).click();
    await expect(help.locator('summary')).toHaveText('Помощь запрошена');
    await help.getByRole('button', { name: 'Снять запрос' }).click();
    await expect(help).toContainText('Запрос снят');
    await help.getByRole('button', { name: 'Попросить помощи' }).click();
    await expect(help.locator('summary')).toHaveText('Помощь запрошена');
    await expect(
      learner.page.getByRole('button', { name: 'Материал прочитан', exact: true }),
    ).toBeVisible();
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
    await report.getByLabel('Показывать').selectOption('help');
    await expect(report.getByRole('listitem').filter({ hasText: 'Ирина' })).toHaveCount(1);
    const summary = report.locator('.course-study-overview summary');
    await summary.click();
    await expect(report.getByRole('region', { name: 'Ученики и уроки' })).toContainText('Ирина');
    for (const width of [390, 320, 1024, 1440]) {
      await page.setViewportSize({ width, height: 840 });
      await expect
        .poll(() => report.evaluate((n) => n.scrollWidth - n.clientWidth))
        .toBeLessThanOrEqual(1);
    }
    await summary.click();
    await report.getByRole('button', { name: 'Отметить как разобранное' }).click();
    await expect(report.getByRole('button', { name: 'Отметить как разобранное' })).toHaveCount(0);
    await learner.page.reload();
    await expect(help.locator('summary')).toHaveText('Вопрос разобран');
    await expect(
      learner.page.getByRole('button', { name: 'Снять отметку о прочтении' }),
    ).toBeVisible();
  } finally {
    await learner.context.close();
  }
});

test('Из класса · материал с HTML получает только выбранный ученик, преподаватель видит прочтение', async ({
  browser,
  page,
}) => {
  test.setTimeout(180000);
  const title = 'Памятка по единицам информации';
  const instructions = 'Прочитайте памятку и найдите соотношение байта и бита.';
  const joinCode = await createClassWithStudents(page, 'Информатика · 7Б', [
    { label: 'Мария', handle: 'class-html-reader' },
    { label: 'Роман', handle: 'class-html-excluded' },
  ]);
  await openAssignments(page);
  await page.getByRole('button', { name: 'Выдать задание', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Назначить задание', exact: true });
  await picker.getByRole('radio', { name: 'Выбранные ученики' }).check();
  await picker.getByRole('checkbox', { name: 'Мария' }).check();
  await picker.getByRole('button', { name: 'Создать материал', exact: true }).click();

  const editor = page.getByRole('dialog', { name: 'Новый материал класса', exact: true });
  await editor.getByLabel('Название материала', { exact: true }).fill(title);
  await editor.getByLabel('Содержание', { exact: true }).fill(instructions);
  await editor.getByRole('button', { name: '+ Добавить содержимое', exact: true }).click();
  await editor.getByRole('menuitem', { name: 'HTML', exact: true }).click();
  await editor
    .getByLabel('HTML-код блока 1', { exact: true })
    .fill('<article><h2>Единицы информации</h2><p>1 байт = 8 бит</p></article>');
  await editor.getByRole('button', { name: 'К выдаче', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Выдать материал', exact: true });
  await expect(confirm.getByText(title, { exact: true })).toBeVisible();
  await expect(confirm.getByRole('radio', { name: 'Выбранные ученики' })).toBeChecked();
  await expect(confirm.getByRole('checkbox', { name: 'Мария' })).toBeChecked();
  await expect(confirm.getByRole('checkbox', { name: 'Роман' })).not.toBeChecked();
  await confirm.getByRole('button', { name: 'Выдать материал', exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(
    page
      .getByRole('navigation', { name: 'Материалы класса' })
      .getByRole('button', { name: 'Курсы', exact: true }),
  ).toHaveAttribute('aria-current', 'page');
  const issued = page.getByRole('button', { name: new RegExp(title) });
  await expect(issued).toBeVisible();

  const reader = await learnerAssignments(browser, joinCode, 'class-html-reader');
  try {
    const student = reader.page;
    await student.getByRole('link', { name: 'Открыть курсы и материалы', exact: true }).click();
    await student.getByRole('button', { name: new RegExp(title) }).click();
    await expect(student.getByText(instructions, { exact: true })).toBeVisible();
    const html = student.frameLocator('iframe[title="Страница HTML"]');
    await expect(html.getByRole('heading', { name: 'Единицы информации' })).toBeVisible();
    await expect(html.getByText('1 байт = 8 бит', { exact: true })).toBeVisible();
    await student.getByRole('button', { name: 'Материал прочитан', exact: true }).click();
    await expect(student.getByRole('button', { name: 'Снять отметку о прочтении' })).toBeVisible();
  } finally {
    await reader.context.close();
  }

  const excluded = await learnerAssignments(browser, joinCode, 'class-html-excluded');
  try {
    await excluded.page
      .getByRole('link', { name: 'Открыть курсы и материалы', exact: true })
      .click();
    await expect(
      excluded.page.getByText('Курсы пока не назначены.', { exact: true }),
    ).toBeVisible();
    await expect(excluded.page.getByText(title, { exact: true })).toHaveCount(0);
  } finally {
    await excluded.context.close();
  }

  await issued.click();
  const report = page.getByRole('region', { name: 'Просмотры уроков' });
  await report.getByText('Посмотреть по ученикам', { exact: true }).click();
  await expect(report.getByRole('listitem').filter({ hasText: 'Мария' })).toContainText(
    'Прочтение отмечено',
  );
});

for (const robot of [false, true]) {
  const name = robot
    ? 'Robot remains attached after revision and the teacher can inspect its circuit and grade'
    : 'Quick written work supports revision, a frozen previous attempt and a published grade';
  test(name, async ({ browser, page }) => {
    test.setTimeout(180000);
    const handle = robot ? 'quick-robot' : 'quick-essay';
    const joinCode = await createClassWithStudents(
      page,
      robot ? 'Робототехника' : 'Основы программирования',
      [{ label: 'Максим', handle }],
    );
    await openAssignments(page);
    const teacherUrl = page.url().split('?')[0]!;
    await page.getByRole('button', { name: 'Выдать задание', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Назначить задание' });

    if (robot) {
      await dialog.getByText('Взять пример задания', { exact: true }).click();
      await dialog.getByRole('button', { name: 'Робототехника', exact: true }).click();
    } else {
      await dialog.getByRole('button', { name: 'Письменный ответ' }).click();
      await dialog.getByLabel('Название', { exact: true }).fill('Свойства алгоритма');
      await dialog.getByLabel('Условие', { exact: true }).fill('Назовите два свойства алгоритма.');
    }
    const title = await dialog.getByLabel('Название', { exact: true }).inputValue();
    await dialog.getByLabel('Максимум баллов').fill('10');
    await dialog.getByRole('button', { name: 'Выдать классу', exact: true }).click();
    await expect(dialog).toBeHidden();
    const learner = await learnerAssignments(browser, joinCode, handle);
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
          (resp) =>
            resp.request().method() === 'POST' && resp.url().endsWith('/submit') && resp.ok(),
        );
        await editor.getByRole('button', { name: 'Сдать ответ', exact: true }).click();
        const data = await (await saved).json();
        await expect(editor.getByRole('status').filter({ hasText: 'Ответ сдан' })).toBeVisible();
        return data.attempt.id as string;
      }
      await editor.getByRole('button', { name: 'Написать ответ', exact: true }).click();

      const answer = editor.getByLabel('Ваш письменный ответ', { exact: true });
      let first = 'Дискретность.';
      if (robot) {
        await answer.fill('Остановился у препятствия.');
        await editor.getByRole('button', { name: 'Создать проект робота' }).click();
        await editor.getByRole('button', { name: 'Прикрепить снимок' }).click();
        await expect(editor.getByRole('button', { name: 'Убрать снимок' })).toBeVisible();
        first = await answer.inputValue();
        expect(first).toContain('[Робот ASA Lab · ');
      }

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
      await review
        .getByLabel('Причина возврата или исправления')
        .fill(robot ? 'Укажите расстояние.' : 'Добавьте второе свойство.');
      await review.getByRole('button', { name: 'Вернуть на доработку', exact: true }).click();
      await expect(review.getByText('Ревизия 1 · На доработке')).toBeVisible();
      await learner.page.reload();
      await open.click();
      await editor.getByRole('button', { name: 'Начать доработку', exact: true }).click();

      if (robot) await expect(answer).toHaveValue(first);
      const second = robot ? 'Датчик показал 10 см.\n' + first : 'Дискретность и определённость.';

      expect(await submit(second)).not.toBe(original);
      await check(second);
      if (robot) {
        await review.getByRole('button', { name: 'Проверить снимок робота' }).click();
        const viewer = review.getByRole('region', { name: 'Проверка сохранённого робота' });
        await viewer.getByText('Электрическая схема робота').click();
        await expect(viewer.getByTestId('public-electronics-viewer')).toBeVisible();
        await review.getByRole('button', { name: 'Закрыть просмотр' }).click();
      }
      const feedback = robot ? 'Проверены модель и расстояние.' : 'Теперь оба свойства указаны.';
      await review.getByLabel('Баллы из 10', { exact: true }).fill('10');
      await review.getByLabel('Отзыв', { exact: true }).fill(feedback);
      await review.getByRole('button', { name: 'Принять и оценить', exact: true }).click();
      await expect(cell).toContainText('10/10');
      await review.getByLabel('Попытка', { exact: true }).selectOption(original);
      await expect(review.getByTestId('submission-essay-text')).toHaveText(first);
      await learner.page.reload();
      await learner.page
        .getByRole('navigation', { name: 'Разделы моего обучения' })
        .getByRole('link', { name: 'Результаты', exact: true })
        .click();
      await expect(learner.page.getByText(feedback, { exact: false }).first()).toBeVisible();
    } finally {
      await learner.context.close();
    }
  });
}

test('AI practice preserves both HTML drafts for the learner and teacher without accessing chat', async ({
  page,
  browser,
}) => {
  test.setTimeout(180000);
  const joinCode = await createClassWithStudents(page, 'Дизайн и ИИ', [
    { label: 'Саша', handle: 'site-learner' },
  ]);
  await openAssignments(page);
  const teacherUrl = page.url().split('?')[0]!;
  await page.getByRole('button', { name: 'Выдать задание', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Назначить задание' });
  await dialog.getByText('Взять пример задания', { exact: true }).click();
  await dialog.getByRole('button', { name: 'ИИ и HTML', exact: true }).click();
  const title = await dialog.getByLabel('Название', { exact: true }).inputValue();
  await dialog.getByRole('button', { name: 'Выдать классу', exact: true }).click();
  await expect(dialog).toBeHidden();
  const learner = await learnerAssignments(browser, joinCode, 'site-learner');
  try {
    const chat: string[] = [];
    for (const tab of [learner.page, page])
      tab.on('request', (r) => {
        if (new URL(r.url()).pathname.startsWith('/api/ai/threads')) chat.push(r.url());
      });
    const editor = learner.page.getByTestId('essay-response-editor');
    await learner.page
      .getByRole('button', { name: 'Открыть письменный ответ', exact: true })
      .click();
    await editor.getByRole('button', { name: 'Написать ответ', exact: true }).click();
    const text = '<html><h1>Парк</h1></html>\nУточнил название.\n<html><h1>Парк у реки</h1></html>';
    await editor.getByLabel('Ваш письменный ответ', { exact: true }).fill(text);
    await editor.getByText(/Проверить страницу перед сдачей/).click();
    const frame = editor.frameLocator('iframe[title="Макет из ответа"]');
    await expect(frame.getByRole('heading')).toHaveText('Парк у реки');
    await editor.getByLabel('Вариант страницы').selectOption('0');
    await expect(frame.getByRole('heading')).toHaveText('Парк');
    await editor.getByRole('button', { name: 'Сдать ответ', exact: true }).click();
    await expect(editor.getByRole('status')).toContainText('Ответ сдан');
    await page.goto(teacherUrl);
    await page
      .getByRole('navigation', { name: 'Разделы класса' })
      .getByRole('button', { name: 'Журнал', exact: true })
      .click();
    await page.getByRole('button', { name: 'Задания', exact: true }).click();
    await page.getByRole('button', { name: new RegExp('^Саша · ' + title) }).click();
    const review = page.getByRole('region', { name: 'Проверка сдачи' });
    await expect(review.getByTestId('submission-essay-text')).toHaveText(text);
    await review.getByText(/Посмотреть страницу ученика/).click();
    await review.getByRole('button', { name: 'Широкий экран', exact: true }).click();
    const teacherFrame = review.frameLocator('iframe[title="Макет из ответа"]');
    await expect(teacherFrame.getByRole('heading')).toHaveText('Парк у реки');
    await review.getByLabel('Вариант страницы').selectOption('0');
    await expect(teacherFrame.getByRole('heading')).toHaveText('Парк');
    expect(chat).toEqual([]);
  } finally {
    await learner.context.close();
  }
});
