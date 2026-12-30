import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fixture, classId } from './fixtures/classroom-owner';
import type {
  ParticipantGrades,
  ParticipantProfile,
} from '../apps/web/src/classroom-participants-api';

const artifacts = 'e2e/artifacts/owner-preview/student-profile';
const longName = 'Александра Константинопольская-Долгорукова Екатерина Александровна';
const profileSectionLabels = [
  'Все работы',
  'Оценки',
  'Задания',
  '3D',
  'Электроника',
  'Scratch',
  'Заслуги',
  'Активность',
  'Карточка и ИИ',
  'Настройки',
];

async function tabMetrics(rail: Locator) {
  return rail.evaluate((element) => {
    const rail = getComputedStyle(element);
    const button = getComputedStyle(element.querySelector('button')!);
    return {
      rail: {
        minHeight: rail.minHeight,
        padding: rail.padding,
        gap: rail.gap,
        border: rail.border,
        radius: rail.borderRadius,
        background: rail.backgroundColor,
      },
      button: {
        height: button.height,
        padding: button.padding,
        fontSize: button.fontSize,
        lineHeight: button.lineHeight,
        weight: button.fontWeight,
        color: button.color,
        background: button.backgroundColor,
        border: button.border,
        radius: button.borderRadius,
        shadow: button.boxShadow,
      },
    };
  });
}
test.use({ locale: 'ru-RU', timezoneId: 'Europe/Moscow', trace: 'on' });
test.setTimeout(90_000);

async function ownJournal(page: Page) {
  for (const path of ['/api/learning/journal/results', '/api/class-join/journal/results']) {
    await page.route(`**${path}*`, (route) =>
      route.fulfill({
        json: {
          range: {
            from: '2026-10-01',
            to: '2026-10-31',
            today: '2026-10-18',
            timeZone: 'Europe/Moscow',
          },
          offset: 0,
          nextOffset: null,
          items: [],
        },
      }),
    );
  }
}

function grades(
  manual: number,
  results: number,
  offset: number,
  resultOffset: number,
): ParticipantGrades {
  const ids = Array.from(
    { length: Math.min(30, Math.max(0, manual - offset)) },
    (_, i) => i + offset,
  );
  return {
    journal: {
      offset,
      nextOffset: offset + 30 < manual ? offset + 30 : null,
      columns: ids.map((i) => ({
        id: `c${i}`,
        date: `202${(i % 5) + 1}-01-01`,
        category: `Урок ${i}`,
        preset: 'five',
      })),
      grades: ids.map((i) => ({
        id: `g${i}`,
        columnId: `c${i}`,
        seatId: 'seat-0',
        revision: 1,
        value: i === 1 ? null : i % 6,
        reason: null,
        authorName: 'Преподаватель',
        publishedAt: '2026-01-01T23:30:00Z',
      })),
    },
    resultOffset,
    nextResultOffset: resultOffset + 30 < results ? resultOffset + 30 : null,
    results: Array.from({ length: Math.min(30, Math.max(0, results - resultOffset)) }, (_, i) => ({
      assignment_id: `a${i + resultOffset}`,
      assignment_title: `Исследование ${i + resultOffset}`,
      raw_points: i === 1 ? null : 0,
      max_points: 10,
      display_grade: null,
      published_at: '2026-01-01T23:30:00Z',
      feedback: 'Комментарий к опубликованному результату',
    })),
  };
}

async function setup(
  page: Page,
  options: {
    manual?: number;
    results?: number;
    count?: number;
    archived?: boolean;
    safe?: boolean;
    helper?: boolean;
    suspended?: boolean;
    long?: boolean;
    account?: boolean;
    populated?: boolean;
    meritTitle?: string;
    meritDescription?: string;
    named?: boolean;
    moreWorks?: number;
    firstWorkAwaiting?: boolean;
    firstWorkSnapshot?: number;
    firstWorkTitle?: string;
    classroomTitle?: string;
    avatars?: ParticipantProfile['avatars'];
  } = {},
) {
  const state = await fixture(page, options.count ?? 3, {
    status: options.archived ? 'archived' : 'active',
    account: options.account,
    classroomTitle: options.classroomTitle,
  });
  // Legacy request-error diagnostics are receipts, never classroom mutations.
  await page.route('**/api/diagnostics/client', (route) =>
    route.fulfill({ status: 202, json: { accepted: true } }),
  );
  await page.route('**/api/modules', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            moduleKey: 'three-d',
            moduleVersion: '1',
            displayName: '3D',
            shortDescription: 'Модели',
            defaultProjectTitlePrefix: 'Модель',
            projectType: 'scene',
            schemaVersion: 1,
            editorRoute: '',
            viewerRoute: '',
            safeModeSupported: true,
            availability: 'active',
            previewKind: 'scene',
            iconKey: 'cube',
            categories: [],
            creatable: true,
          },
        ],
      },
    }),
  );
  if (options.long !== false) state.students()[0]!.displayLabel = longName;
  for (const student of state.students()) {
    student.safeMode = options.safe ?? true;
    student.status = options.suspended ? 'suspended' : 'active';
  }
  if (options.named) {
    state.students()[1]!.displayLabel = 'Иванов Иван Петрович';
    state.students()[2]!.displayLabel = 'Петрова Анна Сергеевна';
  }
  const requests: Array<{
    kind: string;
    seat: string;
    offset: number;
    resultOffset: number;
    archive?: boolean;
    module?: string | null;
  }> = [];
  const control = {
    failGrade: false,
    failWorks: false,
    failProfile: false,
    holdProfile: false,
    release: () => {},
    holdGrade: false,
    releaseGrade: () => {},
  };
  await page.route(
    `**/api/classrooms/${classId}/observation/learners/*/projects/*/free-preview`,
    (route) =>
      route.fulfill({
        status: 404,
        json: { error: { code: 'not_found', message: 'Класс недоступен.' } },
      }),
  );
  await page.route(`**/api/classrooms/${classId}/participants/*/*`, async (route) => {
    const url = new URL(route.request().url());
    const kind = url.pathname.split('/').at(-1)!;
    const seatId = url.pathname.split('/').at(-2)!;
    const student = state.students().find((s) => s.id === seatId);
    if (!student) return route.fallback();
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const resultOffset = Number(url.searchParams.get('resultOffset') ?? 0);
    requests.push({
      kind,
      seat: seatId,
      offset,
      resultOffset,
      archive: url.searchParams.get('archive') === 'true',
      module: url.searchParams.get('module'),
    });
    const error = () =>
      route.fulfill({
        status: 503,
        json: { error: { code: 'temporary', message: 'Временная ошибка страницы' } },
      });
    if (kind === 'profile') {
      if (control.holdProfile)
        await new Promise<void>((resolve) => {
          control.release = resolve;
        });
      if (control.failProfile) {
        control.failProfile = false;
        return error();
      }
      const data: ParticipantProfile = {
        status: options.archived ? 'archived' : 'active',
        student: {
          ...student,
          lastLoginAt: '2026-03-12T12:00:00Z',
        },
        settings: {
          revision: 0,
          periodDays: 30,
          factors: { projects: true, logins: true, days: true, time: true, grades: true },
        },
        metrics: {
          seatId,
          totalWorks: 10,
          archivedWorks: 1,
          score: 39.05,
          rank: 1,
          role: options.helper ? 'helper' : 'student',
          avatarUrl: null,
          factors: { projects: 0, logins: 0, days: 0, time: 0, grades: 0 },
          sources: { projects: 0, logins: 0, days: 0, time: 0, grades: 0 },
        },
        submittedCount: 0,
        awaitingReview: 0,
        activity: options.populated
          ? [
              {
                id: 'activity',
                action: 'project.saved',
                seatId,
                seatLabel: student.displayLabel,
                byTeacher: false,
                projectId: 'work-0',
                projectTitle: 'Исследовательская модель',
                count: 2,
                firstAt: '2026-10-10T09:00:00Z',
                at: '2026-10-10T10:00:00Z',
              },
            ]
          : [],
        builtinAwards: [],
        merits: options.populated
          ? [
              {
                id: 'merit',
                title: options.meritTitle ?? 'Исследователь',
                description: options.meritDescription ?? 'За аккуратный эксперимент',
                granted: true,
                grantedAt: '2026-10-10T10:00:00Z',
              },
            ]
          : [],
        avatars: options.avatars ?? [],
        helperClasses: [],
      };
      return route.fulfill({ json: data });
    }
    if (kind === 'grades') {
      if (control.holdGrade && seatId === 'seat-0') {
        await new Promise<void>((resolve) => {
          control.releaseGrade = resolve;
        });
        const stale = grades(100, 100, offset, resultOffset);
        stale.journal.columns.forEach((c) => {
          c.category = 'УТЕКШАЯ ОЦЕНКА';
        });
        stale.results.forEach((r) => {
          r.assignment_title = 'УТЕКШИЙ РЕЗУЛЬТАТ';
        });
        return route.fulfill({ json: stale });
      }
      if (control.failGrade) {
        control.failGrade = false;
        return error();
      }
      return route.fulfill({
        json: grades(options.manual ?? 30, options.results ?? 30, offset, resultOffset),
      });
    }
    if (kind === 'assignments')
      return route.fulfill({
        json: {
          items: options.populated
            ? [
                {
                  id: 'assignment',
                  title: 'Практическое исследование',
                  kind: 'project',
                  moduleKey: 'three-d',
                  dueAt: null,
                  assignmentId: 'assignment',
                  courseRunId: null,
                  activityRunId: null,
                  projectId: null,
                  status: 'not_started',
                  canonicalState: null,
                },
              ]
            : [],
          offset: 0,
          nextOffset: null,
        },
      });
    if (kind === 'builtin-awards') return route.fulfill({ json: { items: [] } });
    if (kind === 'works') {
      if (control.failWorks) {
        control.failWorks = false;
        return error();
      }
      return route.fulfill({
        json: {
          totalWorks: 10,
          visibleWorks: 8,
          filteredWorks: 8,
          offset,
          hasMore: offset === 0,
          items: Array.from({ length: offset === 0 ? 1 : (options.moreWorks ?? 1) }, (_, i) => ({
            id: `work-${offset}-${i}`,
            title:
              offset === 0
                ? (options.firstWorkTitle ?? 'Открытая модель')
                : i === 0
                  ? 'Ожидает проверки'
                  : `Модель ${i}`,
            moduleKey: url.searchParams.get('module') ?? 'three-d',
            status: url.searchParams.get('archive') === 'true' ? 'archived' : 'active',
            createdAt: '2026-10-10T10:00:00Z',
            updatedAt: '2026-10-10T10:00:00Z',
            preview: null,
            snapshotRevision: offset === 0 ? (options.firstWorkSnapshot ?? null) : null,
            submittedAt: null,
            assignment: null,
            feedback: null,
            lastEditedByTeacher: false,
            awaitingReview:
              (offset > 0 && i === 0) ||
              (offset === 0 && i === 0 && options.firstWorkAwaiting === true),
          })),
        },
      });
    }
    return route.fallback();
  });
  await page.route(`**/api/classrooms/${classId}/participants/*/history/*`, (route) =>
    route.fulfill({
      json: {
        preset: 'five',
        items: [
          {
            ...grades(1, 0, 0, 0).journal.grades[0],
            revision: 2,
            reason: 'Исправление с сохранением истории',
          },
        ],
        nextBeforeRevision: null,
      },
    }),
  );
  await page.route(`**/api/classrooms/${classId}/participants/*/result-history/*`, (route) =>
    route.fulfill({
      json: {
        offset: 0,
        hasMore: false,
        items: [
          {
            id: 'revision',
            revision: 2,
            attempt_number: 1,
            raw_points: 0,
            max_points: 10,
            reason: 'Уточнение',
            feedback: 'Полный подробный отзыв',
            author: 'Преподаватель',
            published_at: '2026-01-01T23:30:00Z',
          },
        ],
      },
    }),
  );
  async function open() {
    await page.goto('/#/classrooms/' + classId);
    await expect(page.locator('.classroom-roster-row')).toHaveCount(options.count ?? 3);
    const acceptedTabs = await tabMetrics(page.locator('.classroom-workspace-tabs'));
    if (options.named) await shot(page, 'open-class-reference-1440');
    await page
      .locator('.classroom-student-name')
      .filter({ hasText: options.long === false ? 'Ученик 01' : longName })
      .click();
    await expect(page.locator('.classroom-student-picker-name')).toHaveText(
      options.long === false ? 'Ученик 01' : longName,
    );
    return acceptedTabs;
  }
  return { ...state, requests, control, open };
}

async function noOverflow(page: Page) {
  const sizes = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    width: document.documentElement.clientWidth,
    main: document.querySelector('main.classroom-student')!.scrollWidth,
    client: document.querySelector('main.classroom-student')!.clientWidth,
  }));
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.width + 1);
  expect(sizes.main).toBeLessThanOrEqual(sizes.client + 1);
}
async function shot(page: Page, name: string) {
  mkdirSync(artifacts, { recursive: true });
  // Keyboard checks can leave the viewport at the last card. Reset the capture
  // position so sticky portal chrome is recorded at the top of full-page evidence.
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    window.scrollTo(0, 0);
  });
  await page.mouse.move(0, 0);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await page.screenshot({
    path: `${artifacts}/${name}.png`,
    fullPage: true,
    animations: 'disabled',
  });
}

async function openTeacherTab(
  page: Page,
  key: 'all' | 'grades' | 'merits' | 'activity' | 'settings',
) {
  const selector = page.getByRole('combobox', { name: 'Раздел профиля' });
  if (await selector.isVisible()) {
    await selector.selectOption(key);
  } else {
    const labels = {
      all: 'Все работы',
      grades: 'Оценки',
      merits: 'Заслуги',
      activity: 'Активность',
      settings: 'Настройки',
    };
    await page
      .getByRole('navigation', { name: 'Разделы профиля' })
      .getByRole('button', { name: labels[key], exact: true })
      .click();
  }
}
async function openTeacherSettings(page: Page, name: string) {
  await openTeacherTab(page, 'settings');
  const region = page.getByRole('region', { name: 'Настройки ученика', exact: true });
  const category = region
    .getByRole('group', { name: 'Категории настроек ученика' })
    .getByRole('button', { name: new RegExp('^' + name) });
  if ((await category.getAttribute('aria-pressed')) !== 'true') await category.click();
  return region;
}

async function assertPupilHistory(page: Page) {
  const details = page.locator('details').filter({
    has: page.locator('.participant-grades[aria-label="Оценки и история"]'),
  });
  await details.locator(':scope > summary').click();
  await details.getByRole('button', { name: 'История', exact: true }).first().click();
  await expect(details.locator('.participant-history')).toContainText(
    'Исправление с сохранением истории',
  );
  await details.getByRole('button', { name: 'История результата', exact: true }).first().click();
  await expect(details.locator('.participant-history')).toContainText('Полный подробный отзыв');
}

test('Legacy merit editing retries with one receipt, restores after navigation, and reads history', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const options = {
    long: false,
    populated: true,
    manual: 0,
    results: 0,
    meritTitle: 'Исследователь',
    meritDescription: 'За аккуратный эксперимент',
  };
  const state = await setup(page, options);
  const requests: Array<{ id: string; title: string; description: string; requestId: string }> = [];
  let rejectFirst = true;
  await page.route(
    `**/api/classrooms/${classId}/participants/actions/merit_update`,
    async (route) => {
      const body = route.request().postDataJSON() as {
        id: string;
        title: string;
        description: string;
        requestId: string;
      };
      expect(route.request().method()).toBe('POST');
      requests.push(body);
      if (rejectFirst) {
        rejectFirst = false;
        return route.fulfill({
          status: 503,
          json: { error: { code: 'temporary', message: 'Сервис временно недоступен' } },
        });
      }
      expect(body.id).toBe('merit');
      options.meritTitle = body.title;
      options.meritDescription = body.description;
      return route.fulfill({ json: { saved: true, id: body.id } });
    },
  );
  await page.route(`**/api/classrooms/${classId}/participants/seat-0/merit-history*`, (route) =>
    route.fulfill({
      json: {
        offset: 0,
        hasMore: false,
        items: [
          {
            eventId: 41,
            meritId: 'merit',
            title: options.meritTitle,
            granted: false,
            at: '2026-11-14T17:00:00Z',
          },
        ],
      },
    }),
  );

  await state.open();
  await openTeacherTab(page, 'merits');
  const recognition = page.locator('.participant-recognition');
  await expect(recognition.getByText('Исследователь', { exact: true })).toBeVisible();
  await recognition.getByRole('button', { name: 'Редактировать награду: Исследователь' }).click();
  const editForm = recognition.locator('.participant-merit-edit');
  await editForm.getByLabel('Название', { exact: true }).fill('Мастер измерений');
  await editForm.getByLabel('Описание награды', { exact: true }).fill('За точные измерения');
  await editForm.getByRole('button', { name: 'Сохранить изменения награды' }).click();
  await expect(recognition.getByRole('alert')).toContainText('Сервис временно недоступен');
  await expect(editForm.getByLabel('Название', { exact: true })).toHaveValue('Мастер измерений');
  await editForm.getByRole('button', { name: 'Сохранить изменения награды' }).click();
  await expect(recognition.getByText('Мастер измерений', { exact: true })).toBeVisible();
  await expect(editForm).toHaveCount(0);
  expect(requests).toHaveLength(2);
  expect(requests[0]!.requestId).toBe(requests[1]!.requestId);
  expect(requests[0]!.title).toBe('Мастер измерений');
  expect(requests[1]!.description).toBe('За точные измерения');
  await recognition.getByRole('button', { name: 'Показать историю наград' }).click();
  await expect(recognition.getByText('Отозвана: Мастер измерений')).toBeVisible();
  await noOverflow(page);

  await page.reload();
  await expect(page.locator('.classroom-roster-row')).toHaveCount(3);
  if (!(await page.locator('.classroom-student-picker-name').isVisible())) {
    await page.locator('.classroom-student-name').filter({ hasText: 'Ученик 01' }).click();
  }
  await expect(page.locator('.classroom-student-picker-name')).toHaveText('Ученик 01');
  await openTeacherTab(page, 'merits');
  await expect(
    page.locator('.participant-recognition').getByText('Мастер измерений'),
  ).toBeVisible();
  expect(state.errors).toEqual([]);
});

for (const width of [1440, 1024, 390, 320]) {
  test(`UI-05 B2 avatar batch preserves visible metadata and exact replay at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGNwmHDhPwgzwBgAWXQKfeAHO5EAAAAASUVORK5CYII=',
      'base64',
    );
    const image = `data:image/png;base64,${png.toString('base64')}`;
    const catalogue: ParticipantProfile['avatars'] = Array.from({ length: 22 }, (_, i) => ({
      id: `existing-avatar-${i}`,
      title: `Аватар класса ${i + 1}`,
      url: image,
      secret: false,
      available: true,
      selected: false,
      permitted: true,
    }));
    const state = await setup(page, {
      long: false,
      manual: 0,
      results: 0,
      populated: true,
      avatars: catalogue,
    });
    const requests: Array<Record<string, unknown>> = [];
    let release!: () => void;
    let held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**/api/classrooms/${classId}/participants/actions/avatar`, async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      requests.push(body);
      await held;
      if (requests.length === 1) {
        // The first write committed but its acknowledgement was lost. Another
        // teacher concurrently filled the last slot before the normal GET refresh.
        catalogue.push(
          {
            id: 'committed-avatar',
            title: String(body.title),
            url: String(body.dataUrl),
            secret: true,
            available: true,
            selected: false,
            permitted: true,
          },
          { ...catalogue[0]!, id: 'concurrent-avatar', title: 'Добавлен другим преподавателем' },
        );
        return route.fulfill({
          status: 503,
          json: {
            error: { code: 'temporary', message: 'Ответ загрузки потерян. Повторите загрузку.' },
          },
        });
      }
      return route.fulfill({ json: { saved: true } });
    });
    await state.open();
    const settings = await openTeacherSettings(page, 'Данные и роль');
    await settings.getByRole('button', { name: 'Аватары и заслуги класса' }).click();
    const region = page.getByRole('region', { name: 'Аватары класса', exact: true });
    await expect(region).toBeFocused();
    const upload = region
      .locator('fieldset')
      .filter({ hasText: 'Загрузить аватары · до 24 на класс' });
    const title = upload.getByLabel('Название аватара');
    const secret = upload.getByLabel('Секретный аватар');
    const files = upload.getByLabel('Файлы аватаров');
    await files.setInputFiles([
      { name: 'первый.png', mimeType: 'image/png', buffer: png },
      { name: 'второй.png', mimeType: 'image/png', buffer: png },
    ]);
    const previews = upload.locator('.participant-avatar-grid > div');
    await expect(previews).toHaveCount(2);
    const longTitle = 'Секретный исследователь удивительных научных открытий класса';
    const expectedTitle = longTitle.slice(0, 55);
    await title.fill(longTitle);
    await secret.check();
    const unlock = upload.getByLabel('Открыть при достижении');
    await unlock.selectOption('custom:merit');
    await expect(previews.nth(0).locator('p')).toHaveText(`${expectedTitle} 1`);
    await expect(previews.nth(1).locator('p')).toHaveText(`${expectedTitle} 2`);
    await expect(previews.nth(0)).toContainText('Секретный · Исследователь');
    await expect(previews.nth(1)).toContainText('Секретный · Исследователь');
    await expect(previews.locator('img')).toHaveCount(2);
    await expect
      .poll(() =>
        previews
          .locator('img')
          .evaluateAll((images) =>
            images.every((image) => (image as HTMLImageElement).naturalWidth > 0),
          ),
      )
      .toBe(true);
    const submit = upload.getByRole('button', { name: 'Загрузить 2', exact: true });
    const cancel = upload.getByRole('button', { name: 'Отмена загрузки', exact: true });
    for (const control of [submit, cancel]) {
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await submit.focus();
    await expect(submit).toBeFocused();
    await noOverflow(page);
    await shot(page, `ui05-b2-avatar-draft-${width}`);
    await submit.click();
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0]).toMatchObject({
      title: `${expectedTitle} 1`,
      secret: true,
      meritId: 'merit',
      builtinAward: null,
      requestId: expect.any(String),
      dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
    });
    for (const control of [title, secret, unlock, files, submit, cancel]) {
      await expect(control).toBeDisabled();
    }
    await expect(upload.getByRole('status')).toContainText('Параметры отправлены.');
    await noOverflow(page);
    await shot(page, `ui05-b2-avatar-submitting-${width}`);
    release();
    await expect(region.getByRole('alert')).toHaveText(
      'Ответ загрузки потерян. Повторите загрузку.',
    );
    await expect(upload).toContainText('В классе уже 24 аватара.');
    await expect(previews).toHaveCount(2);
    for (const control of [title, secret, unlock, files]) await expect(control).toBeDisabled();
    await expect(submit).toBeEnabled();
    await expect(cancel).toBeEnabled();
    await noOverflow(page);
    await shot(page, `ui05-b2-avatar-error-capacity-${width}`);
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await submit.click();
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[1]).toEqual(requests[0]);
    release();
    await expect(previews).toHaveCount(1);
    await expect(previews.locator('p')).toHaveText(`${expectedTitle} 2`);
    await expect(upload.getByRole('button', { name: 'Загрузить 1', exact: true })).toBeDisabled();
    await expect(cancel).toBeEnabled();
    expect(requests).toHaveLength(2);
    expect(catalogue).toHaveLength(24);
    await cancel.focus();
    await expect(cancel).toBeFocused();
    await noOverflow(page);
    await shot(page, `ui05-b2-avatar-unsent-blocked-${width}`);
    await cancel.click();
    await expect(previews).toHaveCount(0);
    await expect(title).toHaveValue('');
    await expect(secret).not.toBeChecked();
    await expect(upload.getByRole('status')).toHaveCount(0);
    await expect(region.getByRole('alert')).toHaveCount(0);
    await expect(upload).toHaveAttribute('disabled', '');
    await expect(files).toBeDisabled();
    await expect(title).toBeDisabled();
    await expect(secret).toBeDisabled();
    await expect(upload.getByRole('button', { name: /^Загрузить \d+$/ })).toHaveCount(0);
    await expect(
      region.getByRole('button', { name: `Выбрать ${expectedTitle} 1`, exact: true }),
    ).toBeVisible();
    expect(requests).toHaveLength(2);
    await noOverflow(page);
    await shot(page, `ui05-b2-avatar-cancelled-${width}`);
    expect(state.errors).toEqual([]);
  });
}

for (const width of [1440, 390, 320]) {
  test(`UI-04 Settings preserves real teacher Seat actions at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await setup(page, { long: false, manual: 0, results: 0 });
    await state.open();
    const main = page.locator('main.classroom-student');
    await expect(
      main.locator('.classroom-student-hero, .classroom-student-games-region'),
    ).toHaveCount(0);
    await expect(main.getByRole('button', { name: /^Действия:/ })).toHaveCount(0);
    let region = await openTeacherSettings(page, 'Защита ученика');
    const protection = region.getByRole('checkbox', {
      name: 'Защита ученика в настройках: Ученик 01',
    });
    await expect(protection).toHaveAccessibleDescription(
      'Защита действует, если включена здесь или для всего класса. ' +
        'Защита блокирует публикацию и закрывает общий доступ к уже опубликованным работам. ' +
        'После выключения доступ к этим публикациям не восстанавливается.',
    );
    let releaseSave!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    let patchSeen = false;
    await page.route(`**/api/classrooms/${classId}/seats/seat-0`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      patchSeen = true;
      expect(route.request().postDataJSON()).toMatchObject({
        safeMode: false,
        displayLabel: 'Ученик 01',
      });
      await held;
      await route.fallback();
    });
    await protection.click();
    await expect.poll(() => patchSeen).toBe(true);
    await expect(protection).toBeChecked();
    await expect(protection).toBeDisabled();
    releaseSave();
    await expect(protection).not.toBeChecked();
    await expect(protection).toBeEnabled();
    await page.unroute(`**/api/classrooms/${classId}/seats/seat-0`);

    region = await openTeacherSettings(page, 'Данные и роль');
    await region.getByRole('button', { name: 'Изменить имя и аватар' }).click();
    const dialog = page.getByRole('dialog', { name: 'Настройки ученика: Ученик 01', exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Имя в списке класса').fill('Сохранённый ученик');
    await dialog.getByRole('button', { name: 'Выбрать аватар ученика' }).click();
    await dialog
      .getByRole('button', { name: /^Выбрать: / })
      .first()
      .click();
    await dialog.getByRole('button', { name: 'Использовать' }).click();
    await dialog.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(main.locator('.classroom-student-picker-name')).toHaveText('Сохранённый ученик');
    expect(state.students()[0]!.avatarKey).not.toBeNull();

    region = await openTeacherSettings(page, 'Данные и роль');
    await region.getByRole('button', { name: 'Аватары и заслуги класса' }).click();
    const avatars = main.getByRole('region', { name: 'Аватары класса', exact: true });
    await expect(avatars).toBeFocused();
    await expect(avatars.locator('.participant-recognition')).toBeVisible();
    region = await openTeacherSettings(page, 'Коды и доступ');
    await page.route(`**/api/classrooms/${classId}/seats/seat-0/code`, async (route) => {
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toMatchObject({
        studentCode: 'NewCode7',
        requestId: expect.any(String),
      });
      Object.assign(state.students()[0]!, { studentCode: 'NewCode7', loginHandle: 'NewCode7' });
      await route.fulfill({ json: { studentCode: 'NewCode7', version: 2, reused: false } });
    });
    await region.getByRole('button', { name: 'Изменить Student Code' }).click();
    const code = page.locator('.student-code-dialog');
    await code.getByLabel('Код ученика', { exact: true }).fill('NewCode7');
    await code.getByRole('button', { name: 'Сохранить код' }).click();
    await expect(code).toBeHidden();
    await region.getByRole('button', { name: 'Карточка доступа' }).click();
    const cards = page.getByRole('dialog', { name: 'Карточки доступа' });
    await expect(cards).toContainText('NewCode7');
    await cards.getByRole('button', { name: 'Закрыть', exact: true }).first().click();

    await region.getByRole('button', { name: 'Приостановить доступ' }).click();
    await expect(main.locator('.classroom-student-suspended')).toContainText(
      'Доступ приостановлен',
    );
    region = await openTeacherSettings(page, 'Защита ученика');
    await expect(
      region.getByRole('checkbox', { name: 'Защита ученика в настройках: Сохранённый ученик' }),
    ).toBeDisabled();
    region = await openTeacherSettings(page, 'Коды и доступ');
    await region.getByRole('button', { name: 'Вернуть доступ' }).click();
    region = await openTeacherSettings(page, 'Защита ученика');
    await expect(
      region.getByRole('checkbox', { name: 'Защита ученика в настройках: Сохранённый ученик' }),
    ).toBeEnabled();
    await noOverflow(page);
    await shot(page, `ui04-saved-actions-${width}`);

    await main.getByRole('button', { name: /Следующий ученик:/ }).click();
    await expect(main.locator('.classroom-student-picker-name')).toHaveText('Ученик 02');
    await main.getByRole('button', { name: '← К классу' }).click();
    await expect(page.locator('main.classroom-owner-workspace')).toBeVisible();
    expect(state.errors).toEqual([]);
  });
}

test('Account and archive keep Code absent and teacher mutations disabled', async ({ page }) => {
  const state = await setup(page, { long: false, archived: true, manual: 0, results: 0 });
  Object.assign(state.students()[0]!, {
    loginMethod: 'account',
    studentCode: null,
    loginHandle: null,
  });
  await state.open();
  const main = page.locator('main.classroom-student');
  let settings = await openTeacherSettings(page, 'Защита ученика');
  await expect(
    settings.getByRole('checkbox', { name: 'Защита ученика в настройках: Ученик 01' }),
  ).toBeDisabled();
  settings = await openTeacherSettings(page, 'Данные и роль');
  await expect(settings.getByRole('button', { name: 'Изменить имя и аватар' })).toBeDisabled();
  await expect(settings.getByRole('button', { name: 'Назначить помощником' })).toBeDisabled();
  settings = await openTeacherSettings(page, 'Коды и доступ');
  await expect(settings).toContainText('Student Code не используется');
  await expect(settings.getByRole('button', { name: 'Изменить Student Code' })).toHaveCount(0);
  for (const name of ['Карточка доступа', 'Приостановить доступ'])
    await expect(settings.getByRole('button', { name })).toBeDisabled();
  await expect(main.locator('.classroom-student-hero, .classroom-student-actions')).toHaveCount(0);
  expect(state.mutations).toEqual([]);
});

test('a pending Safe Mode reply cannot change the next pupil or leak 403', async ({ page }) => {
  const state = await setup(page, { long: false, manual: 0, results: 0 });
  await state.open();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let seen = false;
  await page.route(`**/api/classrooms/${classId}/seats/seat-0`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    seen = true;
    await pending;
    await route.fulfill({
      status: 403,
      json: { error: { code: 'forbidden', message: 'OLD SEAT ERROR' } },
    });
  });
  let region = await openTeacherSettings(page, 'Защита ученика');
  await region.getByRole('checkbox', { name: 'Защита ученика в настройках: Ученик 01' }).click();
  await expect.poll(() => seen).toBe(true);
  await page.getByRole('button', { name: /Следующий ученик:/ }).click();
  await expect(page.locator('.classroom-student-picker-name')).toHaveText('Ученик 02');
  release();
  region = await openTeacherSettings(page, 'Защита ученика');
  await expect(
    region.getByRole('checkbox', { name: 'Защита ученика в настройках: Ученик 02' }),
  ).toBeEnabled();
  await expect(page.getByText(/OLD SEAT ERROR/)).toHaveCount(0);
  await page.route(`**/api/classrooms/${classId}/seats/seat-1`, (route) =>
    route.fulfill({
      status: 403,
      json: { error: { code: 'forbidden', message: 'Доступ запрещён' } },
    }),
  );
  await region.getByRole('checkbox', { name: 'Защита ученика в настройках: Ученик 02' }).click();
  await expect(page.getByText('Доступ к классу закрыт.', { exact: true })).toBeVisible();
  await expect(page.locator('main.classroom-student')).toHaveCount(0);
  expect(state.students()[0]!.safeMode).toBe(true);
  expect(state.students()[1]!.safeMode).toBe(true);
  expect(state.errors).toEqual([]);
});

test('UI-04 compact teacher profile has only context-specific controls and real content', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await setup(page, { named: true, manual: 100, results: 100 });
  await state.open();
  const measurements: Array<Record<string, number>> = [];
  const main = page.locator('main.classroom-student');
  for (const width of [1440, 1024, 600, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await openTeacherTab(page, 'all');
    await expect(
      main.locator(
        '.classroom-student-hero, .participant-helper-classes, .classroom-student-games-region, .teacher-profile-grades',
      ),
    ).toHaveCount(0);
    await expect(main.locator('.classroom-student-settings-editor')).toHaveCount(0);
    await expect(main.getByRole('combobox', { name: 'Роль в классе' })).toHaveCount(0);
    await expect(main.getByRole('button', { name: /^Действия:/ })).toHaveCount(0);
    const identity = (await main.locator('.classroom-student-identity-rail').boundingBox())!;
    expect(identity.height).toBeLessThanOrEqual(width <= 599 ? 56 : 52);
    const mobile = await main.getByRole('combobox', { name: 'Раздел профиля' }).isVisible();
    if (mobile) {
      const section = (await main.locator('.classroom-student-section-rail').boundingBox())!;
      const summary = (await main.getByRole('group', { name: 'Сводка ученика' }).boundingBox())!;
      expect(section.height).toBe(44);
      expect(section.y - summary.y - summary.height).toBeLessThanOrEqual(6);
      await expect(
        main.getByRole('combobox', { name: 'Раздел профиля' }).locator('option'),
      ).toHaveText(profileSectionLabels);
    } else {
      await expect(main.locator('.participant-tabs button')).toHaveText(profileSectionLabels);
    }
    const header = (await page.locator('.portal-header').boundingBox())!;
    const works = (await main.locator('.classroom-student-works-head').boundingBox())!;
    const worksOffset = works.y - header.y - header.height;
    if (width === 390) expect(worksOffset).toBeLessThanOrEqual(128);
    if (width === 320) expect(worksOffset).toBeLessThanOrEqual(144);
    await expect(main.locator('.classroom-student-work-summary')).toContainText('Работ 10');
    await noOverflow(page);
    await shot(page, `ui04-works-${width}`);

    await openTeacherTab(page, 'grades');
    await expect(main.getByRole('region', { name: 'Оценки', exact: true })).toBeVisible();
    await expect(main.locator('[data-grade-source="journal"]')).toHaveCount(30);
    await expect(main.locator('[data-grade-source="results"]')).toHaveCount(30);
    await expect(
      main.getByRole('list', { name: 'Оценки текущего класса', exact: true }),
    ).toBeVisible();
    await noOverflow(page);
    await shot(page, `ui04-grades-${width}`);

    await openTeacherTab(page, 'activity');
    await expect(main.locator('.participant-rating')).toBeVisible();
    await noOverflow(page);

    await openTeacherTab(page, 'settings');
    const region = main.getByRole('region', { name: 'Настройки ученика', exact: true });
    await expect(region.locator('.classroom-student-settings-category')).toHaveCount(5);
    await expect(
      region.locator('.classroom-student-settings-category > span:first-child'),
    ).toHaveText([
      'Данные и роль',
      'Коды и доступ',
      'Защита ученика',
      'Игровые разрешения',
      'Публикация и скачивание',
    ]);
    await expect(region.locator('.classroom-student-settings-editor')).toHaveCount(1);
    await expect(main.locator('.classroom-games-settings')).toHaveCount(0);
    const first = (await region
      .locator('.classroom-student-settings-category')
      .first()
      .boundingBox())!;
    const settingsOffset = first.y - header.y - header.height;
    if (width === 390) expect(settingsOffset).toBeLessThanOrEqual(128);
    if (width === 320) expect(settingsOffset).toBeLessThanOrEqual(144);
    await noOverflow(page);
    await shot(page, `ui04-settings-${width}`);
    measurements.push({ width, identityHeight: identity.height, worksOffset, settingsOffset });
  }
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(`${artifacts}/ui04-density.json`, JSON.stringify({ measurements }, null, 2));
  await page.setViewportSize({ width: 1024, height: 900 });
  for (const zoom of [1.25, 1.5, 1.75]) {
    await page.evaluate((value) => {
      document.documentElement.style.zoom = String(value);
    }, zoom);
    await noOverflow(page);
    await shot(page, `ui04-zoom-${zoom}`);
  }
  await page.evaluate(() => {
    document.documentElement.style.zoom = '1';
  });
  await page.getByRole('button', { name: /Следующий ученик:/ }).click();
  await expect(page.locator('.classroom-student-picker-name')).toHaveText('Иванов Иван Петрович');
  expect(state.errors).toEqual([]);
  expect(state.mutations).toEqual([]);
});

test('teacher profile summary stays by the selected name and reports effective protection', async ({
  page,
}) => {
  const state = await setup(page, { helper: true, safe: false });
  await state.open();
  const identity = page.getByRole('group', { name: 'Ученик и навигация' });
  const summary = page.getByRole('group', { name: 'Сводка ученика' });
  await expect(summary.getByText('Помощник', { exact: true })).toBeVisible();
  await expect(summary).toContainText('Рейтинг 39.05 №1');
  await expect(summary).toContainText('Работ 10');
  await expect(summary.getByText('Последний вход', { exact: false })).toBeVisible();
  await expect(summary.locator('time')).toHaveAttribute('datetime', '2026-03-12T12:00:00Z');
  await expect(summary).toContainText('Сдано 0');
  await expect(summary).toContainText('Ждут 0');
  // Class protection applies even when the learner's individual switch is off.
  await expect(identity.getByText('Защита включена', { exact: true })).toBeVisible();
  await expect(
    identity.getByRole('button', { name: /^Выбрать ученика:/ }),
  ).toHaveAccessibleDescription('Защита включена');
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const identityBox = (await identity.boundingBox())!;
    const summaryBox = (await summary.boundingBox())!;
    if (width === 1440) {
      expect(summaryBox.x).toBeGreaterThanOrEqual(identityBox.x + identityBox.width);
      expect(summaryBox.y).toBeGreaterThanOrEqual(identityBox.y);
      expect(summaryBox.y + summaryBox.height).toBeLessThanOrEqual(
        identityBox.y + identityBox.height,
      );
    } else {
      expect(summaryBox.y - identityBox.y - identityBox.height).toBeLessThanOrEqual(4);
      expect(summaryBox.height).toBeLessThanOrEqual(28);
      expect(await summary.evaluate((strip) => strip.scrollWidth <= strip.clientWidth)).toBe(true);
    }
    if (width <= 390) {
      const protection = identity.getByText('Защита вкл.', { exact: true });
      await expect(protection).toBeVisible();
      expect(await protection.evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(
        true,
      );
    }
    await expect(
      identity.getByRole('button', { name: /^Выбрать ученика:/ }),
    ).toHaveAccessibleDescription('Защита включена');
    await noOverflow(page);
    await shot(page, `teacher-profile-summary-${width}`);
  }
  await openTeacherTab(page, 'settings');
  await openTeacherSettings(page, 'Защита ученика');
  await expect(
    page.getByRole('checkbox', { name: /Защита ученика в настройках:/ }),
  ).not.toBeChecked();
  await expect(identity.getByText('Защита вкл.', { exact: true })).toBeVisible();
  await expect(summary).toBeVisible();
  // Wider platform fonts or larger counters must stay in one accessible strip.
  await page.addStyleTag({ content: '.classroom-student-work-summary { letter-spacing: 3px; }' });
  expect((await summary.boundingBox())!.height).toBeLessThanOrEqual(28);
  expect(await summary.evaluate((strip) => strip.scrollWidth > strip.clientWidth)).toBe(true);
  await summary.press('ArrowRight');
  await expect.poll(() => summary.evaluate((strip) => strip.scrollLeft)).toBeGreaterThan(0);
  await noOverflow(page);
  expect(state.mutations).toEqual([]);
});

test('teacher profile shows the class beside Back and all grades in one scrollable row', async ({
  page,
}) => {
  const classroomTitle = '7А Робототехника и конструирование длинное название класса';
  const state = await setup(page, { classroomTitle, manual: 4, results: 4 });
  await state.open();
  const identity = page.getByRole('group', { name: 'Ученик и навигация' });
  const back = identity.getByRole('button', { name: '← К классу' });
  const name = identity.getByText(classroomTitle, { exact: true });
  await openTeacherTab(page, 'grades');
  const summary = page.getByRole('region', { name: 'Оценки', exact: true });
  const rail = summary.getByRole('list', { name: 'Оценки текущего класса' });
  await expect(rail.getByRole('listitem')).toHaveCount(8);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const backBox = await back.boundingBox();
    const nameBox = await name.boundingBox();
    const identityBox = await identity.boundingBox();
    expect(backBox).not.toBeNull();
    expect(nameBox).not.toBeNull();
    expect(identityBox).not.toBeNull();
    expect(backBox!.width).toBeGreaterThanOrEqual(44);
    expect(backBox!.height).toBeGreaterThanOrEqual(44);
    expect(nameBox!.x).toBeGreaterThanOrEqual(backBox!.x + backBox!.width - 1);
    expect(nameBox!.y).toBeGreaterThanOrEqual(backBox!.y);
    expect(nameBox!.y + nameBox!.height).toBeLessThanOrEqual(backBox!.y + backBox!.height);
    expect(identityBox!.height).toBeLessThanOrEqual(52);
    const rowCount = await rail
      .getByRole('listitem')
      .evaluateAll((items) => new Set(items.map((item) => item.getBoundingClientRect().top)).size);
    expect(rowCount).toBe(1);
    await noOverflow(page);
    await shot(page, `teacher-profile-class-and-grades-${width}`);
  }
  await rail.press('End');
  await expect.poll(() => rail.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await rail.press('Home');
  await expect.poll(() => rail.evaluate((element) => element.scrollLeft)).toBe(0);
  const initialRequests = state.requests.filter((entry) => entry.kind === 'grades').length;
  await summary.getByRole('button', { name: 'Подробнее' }).click();
  await expect(summary.getByText('Комментарий к опубликованному результату').first()).toBeVisible();
  await expect(summary.getByText('Преподаватель', { exact: true }).first()).toBeVisible();
  await summary.getByRole('button', { name: 'Компактно' }).click();
  await expect(rail.getByRole('listitem')).toHaveCount(8);
  expect(state.requests.filter((entry) => entry.kind === 'grades')).toHaveLength(initialRequests);
  await back.click();
  await expect(page.getByRole('heading', { name: classroomTitle, exact: true })).toBeVisible();
});

for (const count of [0, 1, 30, 100]) {
  test(`all ${count} manual and assignment grades remain accessible without eager fetching`, async ({
    page,
  }) => {
    const state = await setup(page, { manual: count, results: count });
    await state.open();
    expect(state.requests.filter((r) => r.kind === 'grades')).toHaveLength(0);
    await openTeacherTab(page, 'grades');
    const summary = page.getByRole('region', { name: 'Оценки', exact: true });
    await expect(summary.locator('[data-grade-source="journal"]')).toHaveCount(Math.min(count, 30));
    expect(state.requests.filter((r) => r.kind === 'grades')).toHaveLength(1);
    if (count === 100) {
      state.control.failGrade = true;
      await summary.getByRole('button', { name: 'Ещё результаты', exact: true }).click();
      await expect(summary.getByRole('alert')).toContainText('Временная ошибка');
      await summary.getByRole('button', { name: 'Повторить', exact: true }).click();
      for (let i = 0; i < 3; i++)
        await summary.getByRole('button', { name: 'Ещё ручные оценки', exact: true }).click();
      for (let i = 0; i < 2; i++)
        await summary.getByRole('button', { name: 'Ещё результаты', exact: true }).click();
      await expect(
        summary.getByRole('button', { name: 'Ещё результаты', exact: true }),
      ).toHaveCount(0);
    }
    await expect(summary.locator('[data-grade-source="journal"]')).toHaveCount(count);
    await expect(summary.locator('[data-grade-source="results"]')).toHaveCount(count);
    if (count === 100) {
      const reads = state.requests.filter((request) => request.kind === 'grades');
      expect([...new Set(reads.map((request) => request.offset))].sort((a, b) => a - b)).toEqual([
        0, 30, 60, 90,
      ]);
      expect(
        [...new Set(reads.map((request) => request.resultOffset))].sort((a, b) => a - b),
      ).toEqual([0, 30, 60, 90]);
      for (const label of ['Ручные оценки', 'Результаты заданий']) {
        const rows = summary.locator(
          `[data-grade-source="${label === 'Ручные оценки' ? 'journal' : 'results'}"]`,
        );
        expect(new Set(await rows.allTextContents()).size).toBe(100);
      }
    }
    if (count > 0) {
      await expect(summary.locator('time[datetime="2021-01-01"]').first()).toHaveText('01.01.2021');
      await expect(summary.getByRole('button', { name: /История/ })).toHaveCount(0);
      await expect(summary).toContainText('0 / 10');
    } else await expect(summary).toContainText('Оценок пока нет.');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(summary.locator('[data-grade-source="journal"]')).toHaveCount(count);
    await noOverflow(page);
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await noOverflow(page);
      if (count === 0) expect((await summary.boundingBox())!.height).toBeGreaterThan(0);
      await shot(page, `grades-${count}-${width}`);
    }
    expect(state.errors).toEqual([]);
  });
}

test('all ten section labels, honest loaded-only filtering, private works, archive and failed next-page retry', async ({
  page,
}) => {
  const state = await setup(page, {
    safe: false,
    helper: true,
    suspended: true,
    manual: 1,
    results: 1,
    populated: true,
  });
  await state.open();
  let currentSettings = await openTeacherSettings(page, 'Защита ученика');
  await expect(
    currentSettings.getByRole('checkbox', {
      name: `Защита ученика в настройках: ${longName}`,
    }),
  ).not.toBeChecked();
  const suspended = page.locator('.classroom-student-identity-rail .classroom-student-suspended');
  await expect(suspended).toHaveCount(1);
  await expect(suspended).toHaveText('Доступ приостановлен');
  await expect(suspended).toBeVisible();
  currentSettings = await openTeacherSettings(page, 'Данные и роль');
  await expect(
    currentSettings.getByRole('button', { name: 'Снять роль помощника' }),
  ).toBeDisabled();
  await openTeacherTab(page, 'all');
  const tabs = page.getByRole('navigation', { name: 'Разделы профиля' });
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const choices = [
      ['Оценки', 'grades'],
      ['Задания', 'assignments'],
      ['3D', 'three-d'],
      ['Электроника', 'electronics'],
      ['Scratch', 'blocks'],
      ['Заслуги', 'merits'],
      ['Активность', 'activity'],
      ['Настройки', 'settings'],
      ['Все работы', 'all'],
    ] as const;
    const mobile = page.getByRole('combobox', { name: 'Раздел профиля' });
    if (await mobile.isVisible()) {
      await expect(mobile.locator('option')).toHaveText(profileSectionLabels);
    } else {
      const buttons = tabs.getByRole('button');
      await expect(buttons).toHaveText(profileSectionLabels);
      await buttons.first().focus();
      await page.keyboard.press('End');
      await expect(tabs.getByRole('button', { name: 'Настройки', exact: true })).toBeFocused();
      await page.keyboard.press('Home');
      await expect(buttons.first()).toBeFocused();
      for (const label of profileSectionLabels) {
        await expect(tabs.getByRole('button', { name: label, exact: true })).toBeFocused();
        await page.keyboard.press('ArrowRight');
      }
      await expect(buttons.first()).toBeFocused();
    }
    // CRM retained reads have their own suite; keep the work/settings content journey intact.
    for (const [name, key] of choices) {
      if (await mobile.isVisible()) {
        await mobile.selectOption(key);
        await expect(mobile).toHaveValue(key);
      } else {
        await tabs.getByRole('button', { name, exact: true }).click();
        await expect(tabs.getByRole('button', { name, exact: true })).toHaveAttribute(
          'aria-pressed',
          'true',
        );
      }
      await expect(page.getByRole('button', { name: /История/ })).toHaveCount(0);
      await expect(page.getByText('Оценки и история', { exact: true })).toHaveCount(0);
      await noOverflow(page);
      if (name === 'Задания')
        await expect(page.getByRole('region', { name: 'Задания участника' })).toContainText(
          'Практическое исследование',
        );
      else if (name === 'Заслуги')
        await expect(page.locator('.participant-merits')).toContainText('Исследователь');
      else if (name === 'Активность')
        await expect(page.getByTestId('classroom-activity')).toContainText(
          'Исследовательская модель',
        );
      else if (name === 'Настройки') {
        const region = page.getByRole('region', { name: 'Настройки ученика' });
        await expect(region).toBeVisible();
        const identityCategory = region.getByRole('button', { name: /^Данные и роль/ });
        if ((await identityCategory.getAttribute('aria-pressed')) !== 'true')
          await identityCategory.click();
        await expect(region.getByRole('button', { name: 'Изменить имя и аватар' })).toBeDisabled();
      } else if (name !== 'Оценки')
        await expect(page.locator('.classroom-work-card-list > li')).toHaveCount(1);
      await shot(page, `tab-${name}-${width}`);
    }
  }
  const visibilityInfo = page.locator('.classroom-student-visibility-details');
  const visibilityTrigger = visibilityInfo.locator(':scope > summary');
  await expect(visibilityInfo).not.toHaveAttribute('open');
  await visibilityTrigger.click();
  await expect(visibilityInfo.locator('.classroom-student-visibility-popover')).toContainText(
    'Доступно 8 из 10 работ.',
  );
  await visibilityTrigger.click();
  await expect(visibilityInfo).not.toHaveAttribute('open');
  const works = page
    .locator('.classroom-student-section')
    .filter({ has: page.locator('#student-works') });
  await works.getByRole('combobox', { name: 'Статус работ' }).selectOption('awaiting');
  await expect(works).toContainText(
    'Среди загруженных работ нет ожидающих проверки. Загрузите ещё работы.',
  );
  state.control.failWorks = true;
  await works.getByRole('button', { name: 'Ещё работы', exact: true }).click();
  await works.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(works.getByText('Ожидает проверки', { exact: true })).toBeVisible();
  expect(
    state.requests
      .filter((r) => r.kind === 'works')
      .slice(-2)
      .map((r) => r.offset),
  ).toEqual([30, 30]);
  await works.getByLabel('Включая архив').check();
  await expect
    .poll(() => state.requests.filter((r) => r.kind === 'works').at(-1)?.archive)
    .toBe(true);
  expect(state.requests.filter((r) => r.kind === 'works').at(-1)?.offset).toBe(0);
  const archiveFilter = works.getByRole('checkbox', { name: 'Включая архив' });
  await expect(archiveFilter).toBeChecked();
  await archiveFilter.uncheck();
  await expect(archiveFilter).not.toBeChecked();
  await expect
    .poll(() => state.requests.filter((r) => r.kind === 'works').at(-1)?.archive)
    .toBe(false);
  await expect(
    page
      .getByRole('group', { name: 'Разделы ученика' })
      .getByRole('button', { name: /архив работ/i }),
  ).toHaveCount(0);
  await noOverflow(page);
  await shot(page, 'loaded-only-archive-helper-suspended');
  expect(state.errors).toEqual([]);
  expect(state.mutations).toEqual([]);
});

test('single learner is disabled, archived is read-only, profile loading/error/retry remains usable', async ({
  page,
}) => {
  const state = await setup(page, { count: 1, archived: true, manual: 0, results: 0 });
  state.control.holdProfile = true;
  await page.goto('/#/classrooms/' + classId);
  await page.locator('.classroom-student-name').click();
  await expect(page.getByRole('status').filter({ hasText: 'Загружаем профиль' })).toBeVisible();
  await shot(page, 'profile-loading');
  state.control.failProfile = true;
  state.control.holdProfile = false;
  state.control.release();
  await expect(page.getByRole('alert')).toContainText('Временная ошибка');
  await shot(page, 'profile-error');
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(page.locator('.classroom-student-navigation button:disabled')).toHaveCount(2);
  let archivedSettings = await openTeacherSettings(page, 'Данные и роль');
  await expect(
    archivedSettings.getByRole('button', { name: 'Назначить помощником' }),
  ).toBeDisabled();
  archivedSettings = await openTeacherSettings(page, 'Защита ученика');
  await expect(
    archivedSettings.getByRole('checkbox', {
      name: `Защита ученика в настройках: ${longName}`,
    }),
  ).toBeChecked();
  await expect(
    archivedSettings.getByText('Класс в архиве. Изменения недоступны.', { exact: true }),
  ).toBeVisible();
  await noOverflow(page);
  await shot(page, 'profile-archived-empty');
  expect(state.errors).toEqual([]);
  expect(state.mutations).toEqual([]);
});

test('previous/next wrap and return to the exact journal context including month, search, category and mode', async ({
  page,
}) => {
  const state = await setup(page, { long: false, manual: 0, results: 0 });
  await page.goto('/#/classrooms/' + classId);
  await page.getByRole('button', { name: 'Журнал', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Поиск ученика' });
  const month = page.getByLabel('Месяц журнала', { exact: true });
  const category = page.getByRole('combobox', { name: 'Категория', exact: true });
  await search.fill('Ученик 01');
  await month.fill('2025-10');
  if ((await category.locator('option').count()) > 1) await category.selectOption({ index: 1 });
  const savedCategory = await category.inputValue();
  await page
    .locator('.manual-journal .classroom-journal-student-link')
    .filter({ hasText: 'Ученик 01' })
    .click();
  await expect(page.locator('.classroom-student-navigation-position')).toHaveText('1/3');
  await page.getByRole('button', { name: /Предыдущий ученик:/ }).click();
  await expect(page.locator('.classroom-student-picker-name')).toHaveText('Ученик 03');
  await expect(page.locator('.classroom-student-navigation-position')).toHaveText('3/3');
  await page.getByRole('button', { name: /Следующий ученик:/ }).click();
  await expect(page.locator('.classroom-student-picker-name')).toHaveText('Ученик 01');
  await page.getByRole('button', { name: '← К классу', exact: true }).click();
  await expect(month).toHaveValue('2025-10');
  await expect(search).toHaveValue('Ученик 01');
  await expect(category).toHaveValue(savedCategory);
  await expect(page.getByRole('button', { name: 'По датам', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(state.errors).toEqual([]);
  expect(state.mutations).toEqual([]);
});

test('a delayed previous learner grade page cannot populate the next learner', async ({ page }) => {
  const state = await setup(page, { long: false, manual: 100, results: 100 });
  await state.open();
  await openTeacherTab(page, 'grades');
  const summary = page.getByRole('region', { name: 'Оценки', exact: true });
  state.control.holdGrade = true;
  await summary.getByRole('button', { name: 'Ещё ручные оценки', exact: true }).click();
  await expect
    .poll(() => state.requests.some((r) => r.kind === 'grades' && r.offset === 30))
    .toBe(true);
  await page.getByRole('button', { name: /Следующий ученик:/ }).click();
  await expect(page.locator('.classroom-student-picker-name')).toHaveText('Ученик 02');
  await expect(summary.locator('[data-grade-source="journal"]')).toHaveCount(30);
  state.control.holdGrade = false;
  state.control.releaseGrade();
  await expect(page.getByText(/УТЕКШАЯ ОЦЕНКА|УТЕКШИЙ РЕЗУЛЬТАТ/)).toHaveCount(0);
  await noOverflow(page);
  expect(state.errors).toEqual([]);
});

test('manual retraction supersedes earlier revisions across pages, focus refresh and a busy companion stream', async ({
  page,
}) => {
  const state = await setup(page, { manual: 31, results: 100 });
  await page.route(`**/api/classrooms/${classId}/participants/*/grades*`, async (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get('offset'));
    const resultOffset = Number(url.searchParams.get('resultOffset'));
    const data = grades(31, 100, offset, resultOffset);
    const rev1 = { ...grades(1, 0, 0, 0).journal.grades[0]!, value: 5 };
    data.journal.grades = data.journal.grades.filter((grade) => grade.columnId !== 'c0');
    data.journal.grades.push(
      ...(offset ? [{ ...rev1, id: 'rev2', revision: 2, value: null }, rev1] : [rev1]),
    );
    return route.fulfill({ json: data });
  });
  await state.open();
  await openTeacherTab(page, 'grades');
  const summary = page.getByRole('region', { name: 'Оценки', exact: true });
  const manual = summary.locator('[data-grade-source="journal"]');
  const column = manual.filter({ hasText: 'Урок 0' });
  await expect(column.locator('strong')).toHaveText('5');
  await summary.getByRole('button', { name: 'Ещё ручные оценки', exact: true }).click();
  await expect(column).toHaveCount(1);
  await expect(column.locator('strong')).toHaveText('Отозвана');
  // Results first/last must never reintroduce a repeated rev1 companion page.
  for (let i = 0; i < 3; i++) {
    await summary.getByRole('button', { name: 'Ещё результаты', exact: true }).click();
    await expect(summary.locator('[data-grade-source="results"]')).toHaveCount(
      Math.min(60 + i * 30, 100),
    );
  }
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(manual).toHaveCount(31);
  await expect(column).toHaveCount(1);
  await expect(column.locator('strong')).toHaveText('Отозвана');
  await expect(summary.getByRole('button', { name: /История/ })).toHaveCount(0);
  await noOverflow(page);
  expect(state.errors).toEqual([]);
});

for (const count of [30, 100]) {
  test(`result paging refreshes retracted companions in ${count} loaded manual columns without cursor drift`, async ({
    page,
  }) => {
    const state = await setup(page, { manual: count, results: 100 });
    const calls: number[][] = [];
    let retracted = false;
    const original = { ...grades(1, 0, 0, 0).journal.grades[0]!, value: 5 };
    const latest = {
      ...original,
      id: 'rev2',
      revision: 2,
      value: null,
      publishedAt: '2026-02-01T00:00:00Z',
    };
    await page.route(`**/api/classrooms/${classId}/participants/*/grades*`, async (route) => {
      const url = new URL(route.request().url());
      const offset = Number(url.searchParams.get('offset'));
      const resultOffset = Number(url.searchParams.get('resultOffset'));
      calls.push([offset, resultOffset]);
      const data = grades(count, 100, offset, resultOffset);
      // Match SQL 0209: each column is in one date-ordered page; only its
      // latest revision is returned. c0 cannot appear in the offset=90 page.
      data.journal.columns.forEach((column, i) => {
        column.date = new Date(Date.UTC(2026, 0, 100 - offset - i)).toISOString().slice(0, 10);
      });
      data.journal.grades = data.journal.grades.map((g) =>
        g.columnId === 'c0' ? (retracted ? latest : original) : g,
      );
      return route.fulfill({ json: data });
    });
    await page.route(`**/api/classrooms/${classId}/participants/*/history/c0*`, (route) =>
      route.fulfill({
        json: { preset: 'five', items: [latest, original], nextBeforeRevision: null },
      }),
    );
    await state.open();
    await openTeacherTab(page, 'grades');
    const summary = page.getByRole('region', { name: 'Оценки', exact: true });
    const manual = summary.locator('[data-grade-source="journal"]');
    const column = manual.filter({ hasText: 'Урок 0' });
    await expect(column.locator('strong')).toHaveText('5');
    for (let o = 30; o < count; o += 30) {
      await summary.getByRole('button', { name: 'Ещё ручные оценки', exact: true }).click();
      await expect(manual).toHaveCount(Math.min(o + 30, count));
    }
    const before = calls.length;
    retracted = true;
    await summary.getByRole('button', { name: 'Ещё результаты', exact: true }).click();
    await expect(column.locator('strong')).toHaveText('Отозвана');
    await expect(column).toHaveCount(1);
    await expect(manual).toHaveCount(count);
    expect(calls.slice(before)).toEqual(
      count === 100
        ? [
            [90, 30],
            [0, 30],
            [30, 30],
            [60, 30],
          ]
        : [[0, 30]],
    );
    await expect(
      summary.getByRole('button', { name: 'Ещё ручные оценки', exact: true }),
    ).toHaveCount(0);
    await expect(manual.locator('strong').filter({ hasText: /^0$/ }).first()).toBeVisible();
    await expect(summary.getByRole('button', { name: /История/ })).toHaveCount(0);
    const beforeFocus = calls.length;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(summary.getByRole('status')).toHaveCount(0);
    expect(calls.slice(beforeFocus)).toEqual(
      count === 100
        ? [
            [0, 0],
            [30, 30],
            [60, 0],
            [90, 0],
          ]
        : [
            [0, 0],
            [0, 30],
          ],
    );
    await summary.getByRole('button', { name: 'Ещё результаты', exact: true }).click();
    await expect(summary.getByRole('status')).toHaveCount(0);
    expect(calls.at(-(count === 100 ? 4 : 1))).toEqual([count === 100 ? 90 : 0, 60]);
    await expect(manual).toHaveCount(count);
    await expect(column.locator('strong')).toHaveText('Отозвана');
    await noOverflow(page);
    await shot(page, `repair-companion-retraction-${count}`);
    expect(state.errors).toEqual([]);
  });
}

for (const newerFirst of [true, false]) {
  test(`newest nullable result survives repeated pages and stale focus (newerFirst=${newerFirst})`, async ({
    page,
  }) => {
    const state = await setup(page, { manual: 100, results: 100 });
    const old = {
      ...grades(0, 1, 0, 0).results[0]!,
      display_grade: '5',
      raw_points: 5,
      feedback: 'OLD',
    };
    const latest = {
      ...old,
      display_grade: null,
      raw_points: null,
      max_points: null,
      feedback: 'Снятый текущий результат',
      published_at: '2026-02-01T03:00:00.000002+0300',
    };
    let staleRefresh = false;
    const calls: number[][] = [];
    await page.route(`**/api/classrooms/${classId}/participants/*/grades*`, (route) => {
      const url = new URL(route.request().url());
      const offset = Number(url.searchParams.get('offset'));
      const resultOffset = Number(url.searchParams.get('resultOffset'));
      calls.push([offset, resultOffset]);
      const data = grades(100, 100, offset, resultOffset);
      data.results[0] = staleRefresh ? old : (resultOffset === 0) === newerFirst ? latest : old;
      return route.fulfill({ json: data });
    });
    await page.route(`**/api/classrooms/${classId}/participants/*/result-history/a0*`, (route) =>
      route.fulfill({
        json: {
          offset: 0,
          hasMore: false,
          items: [
            {
              id: 'r2',
              revision: 2,
              attempt_number: 1,
              raw_points: null,
              max_points: null,
              feedback: latest.feedback,
              reason: 'Отозвано',
              author: 'Преподаватель',
              published_at: latest.published_at,
            },
            {
              id: 'r1',
              revision: 1,
              attempt_number: 1,
              raw_points: 5,
              max_points: 10,
              feedback: old.feedback,
              reason: null,
              author: 'Преподаватель',
              published_at: old.published_at,
            },
          ],
        },
      }),
    );
    await state.open();
    await openTeacherTab(page, 'grades');
    const summary = page.getByRole('region', { name: 'Оценки', exact: true });
    const result = summary
      .locator('[data-grade-source="results"]')
      .filter({ hasText: 'Исследование 0' });
    await summary.getByRole('button', { name: 'Ещё результаты', exact: true }).click();
    await expect(result).toHaveCount(1);
    await expect(result.locator('strong')).toHaveText('Без балла');
    staleRefresh = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(summary.getByRole('status')).toHaveCount(0);
    await expect(result.locator('strong')).toHaveText('Без балла');
    await summary.getByRole('button', { name: 'Ещё ручные оценки', exact: true }).click();
    await expect(summary.getByRole('status')).toHaveCount(0);
    expect(calls.at(-1)).toEqual([30, 30]);
    await summary.getByRole('button', { name: 'Ещё результаты', exact: true }).click();
    await expect(summary.getByRole('status')).toHaveCount(0);
    expect(calls.slice(-2)).toEqual([
      [30, 60],
      [0, 60],
    ]);
    await expect(result).toHaveCount(1);
    await expect(result.locator('strong')).toHaveText('Без балла');
    await summary.getByRole('button', { name: 'Подробнее' }).click();
    await expect(result.locator('.participant-grade-feedback')).toContainText(latest.feedback);
    await expect(summary.getByRole('button', { name: /История/ })).toHaveCount(0);
    await noOverflow(page);
    await shot(page, `repair-result-retraction-${newerFirst}`);
    expect(state.errors).toEqual([]);
  });
}

test('equal-time conflicting result copies fail closed until canonical retry', async ({ page }) => {
  const state = await setup(page, { manual: 30, results: 100 });
  let canonical = false;
  await page.route(`**/api/classrooms/${classId}/participants/*/grades*`, (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get('offset'));
    const resultOffset = Number(url.searchParams.get('resultOffset'));
    const data = grades(30, 100, offset, resultOffset);
    data.results[0] = {
      ...grades(0, 1, 0, 0).results[0]!,
      display_grade: canonical || resultOffset ? null : '5',
      raw_points: null,
      published_at: resultOffset
        ? '2026-02-01T03:00:00.000001+0300'
        : '2026-02-01T00:00:00.000001Z',
    };
    return route.fulfill({ json: data });
  });
  await state.open();
  await openTeacherTab(page, 'grades');
  const summary = page.getByRole('region', { name: 'Оценки', exact: true });
  await summary.getByRole('button', { name: 'Ещё результаты', exact: true }).click();
  await expect(summary.getByRole('alert')).toContainText(
    'Не удалось определить актуальный результат',
  );
  await expect(summary.locator('.participant-grade-row')).toHaveCount(0);
  canonical = true;
  await summary.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(summary.getByRole('alert')).toHaveCount(0);
  await expect(summary.locator('[data-grade-source="results"]')).toHaveCount(30);
  await noOverflow(page);
  await shot(page, 'repair-result-conflict-retry');
  expect(state.errors).toEqual([]);
});

for (const invalid of ['2026-02-30T00:00:00Z', '2026-02-01T00:00:00+03:60']) {
  test(`invalid publication ${invalid} hides grades until canonical retry`, async ({ page }) => {
    const state = await setup(page, { manual: 1, results: 1 });
    let canonical = false;
    await page.route(`**/api/classrooms/${classId}/participants/*/grades*`, (route) => {
      const data = grades(1, 1, 0, 0);
      if (!canonical) data.results[0]!.published_at = invalid;
      return route.fulfill({ json: data });
    });
    await state.open();
    await openTeacherTab(page, 'grades');
    const summary = page.getByRole('region', { name: 'Оценки', exact: true });
    await expect(summary.getByRole('alert')).toContainText(
      'Не удалось определить актуальный результат',
    );
    await expect(summary.locator('.participant-grade-row')).toHaveCount(0);
    canonical = true;
    await summary.getByRole('button', { name: 'Повторить', exact: true }).click();
    await expect(summary.getByRole('alert')).toHaveCount(0);
    await expect(summary.locator('[data-grade-source="results"]')).toHaveCount(1);
    await noOverflow(page);
    expect(state.errors).toEqual([]);
  });
}

test('mobile work filters share a row and one card fills the grid while multiple cards remain readable', async ({
  page,
}) => {
  const state = await setup(page, {
    manual: 0,
    results: 0,
    moreWorks: 4,
    firstWorkTitle: 'Очень длинное название исследовательской модели с описанием эксперимента',
  });
  await state.open();
  const grid = page.locator('.classroom-work-card-list');
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const card = (await grid.locator(':scope > li').first().boundingBox())!;
    if (width <= 600)
      expect(card.width).toBeGreaterThanOrEqual((await grid.boundingBox())!.width - 2);
    const head = page.locator('.classroom-student-works-head');
    const toolbar = head.getByRole('group', { name: 'Фильтры работ' });
    const archive = (await toolbar.locator('.classroom-student-archive-filter').boundingBox())!;
    const awaiting = (await toolbar.locator('.classroom-student-filter').boundingBox())!;
    expect(archive.height).toBeGreaterThanOrEqual(44);
    expect(awaiting.height).toBeGreaterThanOrEqual(44);
    expect(Math.abs(archive.y - awaiting.y)).toBeLessThanOrEqual(1);
    expect(archive.x + archive.width).toBeLessThanOrEqual(awaiting.x);
    await expect(toolbar.getByRole('checkbox', { name: 'Включая архив' })).toHaveCount(1);
    await expect(toolbar.getByRole('combobox', { name: 'Статус работ' })).toHaveCount(1);
    const visibility = toolbar.locator('.classroom-student-visibility-details');
    const openInfo = visibility.locator(':scope > summary');
    const icon = visibility.locator('.classroom-student-visibility-icon');
    const infoPanel = visibility.locator('.classroom-student-visibility-popover');
    const target = (await openInfo.boundingBox())!;
    const iconBox = (await icon.boundingBox())!;
    expect(target.width).toBeGreaterThanOrEqual(44);
    expect(target.height).toBeGreaterThanOrEqual(44);
    expect(iconBox.width).toBeLessThanOrEqual(22);
    await expect(visibility).not.toHaveAttribute('open');
    await expect(infoPanel).toBeHidden();
    await openInfo.click();
    await expect(infoPanel).toBeVisible();
    await expect(infoPanel).toContainText('Доступно 8 из 10 работ.');
    await expect(infoPanel).toContainText('Фильтр «Ждут»');
    const panelBox = (await infoPanel.boundingBox())!;
    expect(panelBox.x).toBeGreaterThanOrEqual(0);
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(width + 1);
    await shot(page, `work-visibility-info-${width}`);
    await openInfo.press('Escape');
    await expect(visibility).not.toHaveAttribute('open');
    await expect(infoPanel).toBeHidden();
    const filterScope = await page.locator('#student-filter-scope').evaluate((element) => ({
      width: element.getBoundingClientRect().width,
      clip: getComputedStyle(element).clipPath,
    }));
    expect(filterScope.width).toBeLessThanOrEqual(1);
    expect(filterScope.clip).not.toBe('none');
    if (width <= 599) {
      await expect(head.locator('#student-works')).toBeHidden();
      const sectionRail = page.getByRole('group', { name: 'Разделы ученика' });
      await expect(sectionRail.getByRole('combobox', { name: 'Раздел профиля' })).toHaveValue(
        'all',
      );
      await expect(sectionRail.locator('.classroom-student-section-action')).toHaveCount(0);
      const first = grid.locator(':scope > li').first();
      const picture = (await first.locator('.classroom-work-card-picture').boundingBox())!;
      const title = (await first.locator('.classroom-work-card-title').boundingBox())!;
      expect(picture.width).toBeGreaterThanOrEqual(card.width - 2);
      expect(picture.y + picture.height).toBeLessThanOrEqual(title.y);
      expect(title.width).toBeGreaterThanOrEqual(150);
      const sectionSelect = sectionRail.getByRole('combobox', { name: 'Раздел профиля' });
      const sectionRect = (await sectionSelect.boundingBox())!;
      expect(sectionRect.width).toBeLessThanOrEqual(192);
      expect(sectionRect.height).toBeGreaterThanOrEqual(44);
      const sharedWidth =
        Math.min(sectionRect.x + sectionRect.width, target.x + target.width) -
        Math.max(sectionRect.x, target.x);
      const sharedHeight =
        Math.min(sectionRect.y + sectionRect.height, target.y + target.height) -
        Math.max(sectionRect.y, target.y);
      expect(
        sharedWidth > 0 && sharedHeight > 0,
        'Info tap target must never overlap section selector',
      ).toBe(false);
      expect(
        target.y - (sectionRect.y + sectionRect.height),
        'Leave a visible gap between both 44px mobile hit targets',
      ).toBeGreaterThanOrEqual(2);
      expect(
        await sectionSelect.evaluate((element) => getComputedStyle(element).borderTopWidth),
      ).toBe('0px');
      for (const control of [
        toolbar.locator('.classroom-student-archive-filter'),
        toolbar.locator('.classroom-student-filter'),
        toolbar.getByRole('combobox', { name: 'Статус работ' }),
      ]) {
        const unboxed = await control.evaluate((element) => {
          const style = getComputedStyle(element);
          return { border: style.borderTopWidth, background: style.backgroundColor };
        });
        expect(unboxed.border).toBe('0px');
        expect(unboxed.background).toMatch(/^(?:transparent|rgba\(0, 0, 0, 0\))$/);
      }
      expect(Math.abs(target.y - archive.y)).toBeLessThanOrEqual(1);
      expect((await toolbar.boundingBox())!.height).toBeLessThanOrEqual(48);
    } else await expect(head.locator('#student-works')).toBeVisible();
    await noOverflow(page);
    await shot(page, `work-one-${width}`);
  }
  const moreButton = page.getByRole('button', { name: 'Ещё работы', exact: true });
  await expect(moreButton).toHaveClass(/classroom-student-more/);
  expect((await moreButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await moreButton.click();
  await expect(grid.locator(':scope > li')).toHaveCount(5);
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const boxes = await Promise.all(
      (await grid.locator(':scope > li').all()).map(async (card) => (await card.boundingBox())!),
    );
    if (width <= 390) expect(boxes[1]!.y).toBeGreaterThanOrEqual(boxes[0]!.y + boxes[0]!.height);
    const first = grid.locator(':scope > li').first();
    const resting = (await first.boundingBox())!;
    const opener = first.getByRole('button', { name: /^Предпросмотр работы / });
    await opener.hover();
    const hovered = (await first.boundingBox())!;
    expect(Math.abs(hovered.width - resting.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(hovered.height - resting.height)).toBeLessThanOrEqual(1);
    await expect(first.getByText('Без снимка')).toBeVisible();
    for (const card of await grid.locator(':scope > li').all()) {
      const link = card.getByRole('link', { name: /^Открыть в редакторе:/ });
      await expect(link).toBeVisible();
      await link.focus();
      const box = (await link.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(width <= 600 ? 44 : 32);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(await link.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
        true,
      );
    }
    await noOverflow(page);
    await shot(page, `work-multiple-${width}`);
  }
  await page.getByRole('combobox', { name: 'Статус работ' }).selectOption('awaiting');
  await expect(grid.locator(':scope > li')).toHaveCount(1);
  expect((await grid.locator(':scope > li').boundingBox())!.width).toBeGreaterThanOrEqual(
    (await grid.boundingBox())!.width - 2,
  );
  expect(state.errors).toEqual([]);
  expect(state.mutations).toEqual([]);
});

test('class projects and learner profile show full-width project covers in a wrapping grid', async ({
  page,
}) => {
  const longTitle = 'Исследование электрической цепи abcdef12';
  const state = await setup(page, {
    manual: 0,
    results: 0,
    long: false,
    firstWorkSnapshot: 7,
    firstWorkTitle: longTitle,
  });
  for (const [id, file] of [
    ['work-0-0', 'three-d-house.png'],
    ['project-1', 'electronics-simulation.png'],
  ] as const) {
    await page.route(`**/api/projects/${id}/snapshot*`, (route) =>
      route.fulfill({ path: `apps/web/public/landing/${file}` }),
    );
  }

  async function verifyCover(grid: Locator, dialogName: string, surface: string) {
    const cards = grid.locator(':scope > li');
    const card = cards.first();
    const picture = card.locator('.classroom-work-card-picture');
    const image = picture.locator('img');
    const fallback = cards.nth(1).getByText('Без снимка', { exact: true });
    const opener = card.getByRole('button', { name: /^Предпросмотр работы / });
    const editor = card
      .getByRole('link', { name: /^Открыть в редакторе:/ })
      .or(card.getByRole('button', { name: /^Открыть в редакторе:/ }));
    mkdirSync(artifacts, { recursive: true });
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await picture.scrollIntoViewIfNeeded();
      await expect(image).toHaveAttribute('loading', 'lazy');
      await expect
        .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(1);
      await expect(fallback).toBeVisible();
      const cardBox = (await card.boundingBox())!;
      const coverBox = (await picture.boundingBox())!;
      const otherBox = (await cards.nth(1).boundingBox())!;
      const titleBox = (await card.locator('.classroom-work-card-title').boundingBox())!;
      const previewBox = (await opener.boundingBox())!;
      // A separate touch target overlays the lower-left of the snapshot.
      await expect(editor).toBeVisible();
      await expect(editor).toHaveCSS('opacity', '1');
      const editorBox = (await editor.boundingBox())!;
      expect(coverBox.width).toBeGreaterThanOrEqual(cardBox.width - 2);
      expect(Math.abs(coverBox.height - (coverBox.width * 3) / 4)).toBeLessThanOrEqual(1);
      expect(coverBox.height).toBeGreaterThan(previewBox.height / 2);
      expect(coverBox.y + coverBox.height).toBeLessThanOrEqual(titleBox.y);
      expect(editorBox.y).toBeGreaterThanOrEqual(coverBox.y + coverBox.height / 2);
      expect(editorBox.y + editorBox.height).toBeLessThanOrEqual(coverBox.y + coverBox.height);
      expect(editorBox.x - coverBox.x).toBeGreaterThanOrEqual(0);
      expect(editorBox.x - coverBox.x).toBeLessThanOrEqual(10);
      expect(editorBox.x + editorBox.width).toBeLessThanOrEqual(coverBox.x + coverBox.width);
      expect(editorBox.height).toBeGreaterThanOrEqual(width <= 600 ? 44 : 32);
      const status = (await card.locator('.classroom-work-card-meta').boundingBox())!;
      expect(status.x).toBeGreaterThanOrEqual(coverBox.x);
      expect(status.x - coverBox.x).toBeLessThanOrEqual(10);
      expect(status.y).toBeGreaterThanOrEqual(coverBox.y);
      expect(status.y + status.height).toBeLessThanOrEqual(editorBox.y);
      const brokenWords = await card
        .locator('strong')
        .first()
        .evaluate((title) => {
          const text = title.firstChild as Text;
          const value = text.textContent ?? '';
          return [...value.matchAll(/\S+/gu)].flatMap((word) => {
            const range = document.createRange();
            range.setStart(text, word.index);
            range.setEnd(text, word.index + word[0].length);
            return range.getClientRects().length > 1 ? [word[0]] : [];
          });
        });
      expect(brokenWords).toEqual([]);
      if (width === 1440) expect(otherBox.y).toBeCloseTo(cardBox.y, 0);
      else expect(otherBox.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height);
      expect(await grid.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
        true,
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await grid.screenshot({ path: `${artifacts}/project-covers-${surface}-${width}.png` });
    }
    await image.click();
    const preview = page.getByRole('dialog', { name: dialogName });
    await expect(preview).toBeVisible();
    await expect(preview.getByRole('button', { name: 'Открыть в редакторе' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    await opener.focus();
    await opener.press('Enter');
    await expect(preview).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();
  }

  await state.open();
  await page.getByRole('button', { name: 'Ещё работы', exact: true }).click();
  await verifyCover(page.locator('.classroom-work-card-list'), 'Работа: ' + longTitle, 'profile');

  await page.getByRole('button', { name: '← К классу', exact: true }).click();
  const section = page.getByRole('combobox', { name: 'Раздел класса' });
  await expect(section).toBeVisible();
  await section.selectOption({ label: 'Проекты' });
  await verifyCover(
    page.getByRole('region', { name: 'Работы учеников' }).locator('.classroom-work-card-list'),
    'Работа: Исследование электрической цепи',
    'classroom',
  );
  expect(state.errors).toEqual([]);
  expect(state.mutations).toEqual([]);
});

test('touch and keyboard open the exact work snapshot and archive preview has no feedback actions', async ({
  browser,
}) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    const state = await setup(page, { manual: 0, results: 0, firstWorkSnapshot: 7 });
    const snapshot = '/api/projects/work-0-0/snapshot?rev=7';
    const requests: string[] = [];
    await page.route('**/api/projects/work-0-0/snapshot*', (route) => {
      const url = new URL(route.request().url());
      requests.push(url.pathname + url.search);
      return route.fulfill({
        contentType: 'image/png',
        body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGNQTp4JRAwQCgAdmgR9tP9K3AAAAABJRU5ErkJggg==',
          'base64',
        ),
      });
    });
    await page.route('**/api/projects/work-0-0/feedback', (route) =>
      route.fulfill({ json: { items: [] } }),
    );
    await page.route('**/api/gallery/work-0-0/state', (route) =>
      route.fulfill({ json: { published: false } }),
    );
    await state.open();
    const card = page.locator('.classroom-work-card');
    const opener = card.getByRole('button', { name: /^Предпросмотр работы / });
    const editor = card.getByRole('link', { name: /^Открыть в редакторе:/ });
    const snapshotImage = card.locator('.classroom-work-card-picture img');
    await expect(snapshotImage).toHaveAttribute('src', snapshot);
    await expect(snapshotImage).toHaveAttribute('loading', 'lazy');
    const avatar = card.locator('.classroom-work-card-avatar');
    await expect(avatar).toHaveAttribute('alt', '');
    await expect(avatar).toHaveCSS('width', '18px');
    await expect(avatar).toHaveCSS('border-radius', '50%');
    await expect(editor).toHaveAttribute('href', '#/projects/work-0-0');
    await opener.tap();
    const dialog = page.getByRole('dialog', { name: 'Работа: Открытая модель' });
    await expect(dialog.getByTestId('work-preview-image')).toHaveAttribute('src', snapshot);
    await expect(dialog.getByRole('button', { name: 'Закрыть' })).toBeFocused();
    const feedback = dialog.getByRole('button', { name: 'Отклик на проект', exact: true });
    await expect(feedback).toHaveAttribute('aria-expanded', 'false');
    await feedback.tap();
    await expect(dialog.getByRole('button', { name: 'Сохранить отклик' })).toBeVisible();
    await noOverflow(page);
    await dialog.getByRole('button', { name: 'Закрыть' }).press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();

    await page.getByRole('checkbox', { name: 'Включая архив' }).check();
    await expect(card.getByText('Архив', { exact: true })).toBeVisible();
    await opener.press('Enter');
    const archive = page.getByRole('dialog', { name: 'Работа: Открытая модель' });
    await expect(archive.getByTestId('work-preview-image')).toHaveAttribute('src', snapshot);
    await expect(archive.getByRole('button', { name: 'Открыть в редакторе' })).toBeVisible();
    await expect(archive.getByRole('textbox', { name: 'Комментарий' })).toHaveCount(0);
    await expect(archive.getByRole('button', { name: 'Поделиться в галерее' })).toHaveCount(0);
    await archive.getByRole('button', { name: 'Закрыть' }).press('Escape');
    await expect(opener).toBeFocused();
    expect(requests.length).toBeGreaterThan(0);
    expect([...new Set(requests)]).toEqual([snapshot]);
    expect(state.mutations).toEqual([]);
    expect(state.errors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const width of [390, 320]) {
  test(`filtering loaded awaiting works explains incomplete pages at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await setup(page, {
      long: false,
      manual: 0,
      results: 0,
      firstWorkAwaiting: true,
    });
    await state.open();
    await page.getByRole('combobox', { name: 'Статус работ' }).selectOption('awaiting');
    await expect(page.locator('.classroom-work-card-list > li')).toHaveCount(1);
    const scope = page.getByRole('note').filter({ hasText: 'только загруженные работы' });
    await expect(scope).toBeVisible();
    await expect(scope).toContainText('Есть ещё страницы.');
    const toolbar = (await page.locator('.classroom-student-works-toolbar').boundingBox())!;
    const scopeBox = (await scope.boundingBox())!;
    expect(scopeBox.y).toBeGreaterThanOrEqual(toolbar.y + toolbar.height);
    await noOverflow(page);
    await page.getByRole('button', { name: 'Ещё работы' }).click();
    await expect(page.locator('.classroom-work-card-list > li')).toHaveCount(2);
    await expect(scope).toHaveCount(0);
    await noOverflow(page);
    expect(state.errors).toEqual([]);
  });
}

test('pending role mutations cannot repopulate another learner or a logged-out profile; teacher history is unavailable', async ({
  page,
}) => {
  const state = await setup(page, { long: false, manual: 1, results: 1 });
  const roles: Array<{ seatId: string; role: string; release: () => void }> = [];
  await page.route(`**/api/classrooms/${classId}/participants/actions/role`, async (route) => {
    const body = route.request().postDataJSON() as { seatId: string; role: string };
    await new Promise<void>((release) => roles.push({ ...body, release }));
    return route.fulfill({ json: { ok: true } });
  });
  let loggedOut = false;
  await page.route('**/api/auth/me', (route) =>
    loggedOut ? route.fulfill({ json: { authenticated: false } }) : route.fallback(),
  );
  await page.route('**/api/auth/logout', (route) => {
    loggedOut = true;
    return route.fulfill({ json: { ok: true } });
  });
  await state.open();
  let roleRegion = await openTeacherSettings(page, 'Данные и роль');
  await roleRegion.getByRole('button', { name: 'Назначить помощником' }).click();
  await expect.poll(() => roles.length).toBe(1);
  await expect(page.getByRole('button', { name: /История/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Следующий ученик:/ }).click();
  await expect(page.locator('.classroom-student-picker-name')).toHaveText('Ученик 02');
  roleRegion = await openTeacherSettings(page, 'Данные и роль');
  await expect(roleRegion.getByRole('button', { name: 'Назначить помощником' })).toBeEnabled();
  const beforeOldReply = state.requests.filter((request) => request.kind === 'profile').length;
  const oldReply = page.waitForResponse((response) =>
    response.url().endsWith('/participants/actions/role'),
  );
  roles[0]!.release();
  await (await oldReply).finished();
  await expect(roleRegion.getByRole('button', { name: 'Назначить помощником' })).toBeEnabled();
  expect(state.requests.filter((request) => request.kind === 'profile')).toHaveLength(
    beforeOldReply,
  );
  await roleRegion.getByRole('button', { name: 'Назначить помощником' }).click();
  await expect.poll(() => roles.length).toBe(2);
  expect(roles.map(({ seatId, role }) => ({ seatId, role }))).toEqual([
    { seatId: 'seat-0', role: 'helper' },
    { seatId: 'seat-1', role: 'helper' },
  ]);
  await page.locator('.portal-account > summary').click();
  await page.locator('.portal-account').getByRole('button', { name: 'Выход', exact: true }).click();
  await expect(page.locator('main.classroom-student')).toHaveCount(0);
  const beforeLogoutReply = state.requests.length;
  const lastReply = page.waitForResponse((response) =>
    response.url().endsWith('/participants/actions/role'),
  );
  roles[1]!.release();
  await (await lastReply).finished();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('main.classroom-student')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Назначить помощником' })).toHaveCount(0);
  expect(state.requests).toHaveLength(beforeLogoutReply);
  expect(state.errors).toEqual([]);
});

test('attended Account classes retain the original compact pupil summary', async ({ page }) => {
  const state = await setup(page, { account: true, manual: 30, results: 30 });
  await ownJournal(page);
  await page.route('**/api/class-join/account/classes', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            seatId: 'seat-0',
            classroomId: classId,
            classroomTitle: 'Мой учебный класс',
            teacherDisplayName: 'Преподаватель',
            openCount: 0,
            unfinishedCount: 0,
          },
        ],
      },
    }),
  );
  await page.goto('/#/classrooms');
  await page.getByRole('button', { name: 'Мой рейтинг и заслуги', exact: true }).click();
  const summary = page.getByRole('region', { name: 'Последние оценки', exact: true });
  await expect(summary.locator('.participant-grade-row')).toHaveCount(6);
  await expect(summary.locator('button')).toHaveCount(0);
  await expect(page.locator('.teacher-profile-grades')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 900 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await shot(page, 'account-pupil-default-390');
  await assertPupilHistory(page);
  await shot(page, 'account-pupil-history-390');
  expect(state.errors).toEqual([]);
  expect(state.mutations).toEqual([]);
});

test('SeatResults keeps the original pupil summary and uses only Seat grade reads', async ({
  page,
}) => {
  const pupilSeatId = '40000000-0000-4000-8000-000000000001';
  const state = await fixture(page, 0, { account: true });
  await ownJournal(page);
  await page.route('**/api/auth/me', (route) => route.fulfill({ json: { authenticated: false } }));
  await page.route('**/api/class-join/me', (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        student: { seatId: pupilSeatId, displayName: 'Ученик', safeMode: true, avatarKey: null },
        classroom: { id: classId, title: 'Мой класс', teacherDisplayName: 'Преподаватель' },
        expiresAt: '2099-01-01T00:00:00Z',
      },
    }),
  );
  await page.route('**/api/class-join/participants/me', (route) =>
    route.fulfill({
      json: {
        status: 'active',
        student: {
          id: pupilSeatId,
          displayLabel: 'Ученик',
          avatarKey: null,
          status: 'active',
          safeMode: true,
          lastActiveAt: null,
        },
        settings: {
          revision: 0,
          periodDays: 30,
          factors: { projects: true, logins: true, days: true, time: true, grades: true },
        },
        metrics: {
          seatId: pupilSeatId,
          totalWorks: 0,
          archivedWorks: 0,
          score: 0,
          rank: 1,
          role: 'student',
          avatarUrl: null,
          factors: { projects: 0, logins: 0, days: 0, time: 0, grades: 0 },
          sources: { projects: 0, logins: 0, days: 0, time: 0, grades: 0 },
        },
        submittedCount: 0,
        awaitingReview: 0,
        activity: [],
        builtinAwards: [],
        merits: [],
        avatars: [],
        helperClasses: [],
      },
    }),
  );
  let seatReads = 0,
    teacherReads = 0;
  await page.route('**/api/classrooms/*/participants/*/grades*', (route) => {
    teacherReads++;
    return route.abort();
  });
  await page.route('**/api/class-join/participants/grades*', (route) => {
    seatReads++;
    const data = grades(30, 30, 0, 0);
    data.journal.grades = data.journal.grades.map((grade) => ({ ...grade, seatId: pupilSeatId }));
    return route.fulfill({ json: data });
  });
  await page.route('**/api/class-join/participants/history/*', (route) =>
    route.fulfill({
      json: {
        preset: 'five',
        nextBeforeRevision: null,
        items: [
          {
            ...grades(1, 0, 0, 0).journal.grades[0],
            seatId: pupilSeatId,
            revision: 2,
            reason: 'Исправление с сохранением истории',
          },
        ],
      },
    }),
  );
  await page.route('**/api/class-join/participants/result-history/*', (route) =>
    route.fulfill({
      json: {
        offset: 0,
        hasMore: false,
        items: [
          {
            id: 'revision',
            revision: 2,
            attempt_number: 1,
            raw_points: 0,
            max_points: 10,
            reason: 'Уточнение',
            feedback: 'Полный подробный отзыв',
            author: 'Преподаватель',
            published_at: '2026-01-01T23:30:00Z',
          },
        ],
      },
    }),
  );
  await page.goto('/#/classrooms');
  const summary = page.getByRole('region', { name: 'Последние оценки', exact: true });
  await expect(summary.locator('.participant-grade-row')).toHaveCount(6);
  await expect(summary.locator('button')).toHaveCount(0);
  await expect(page.locator('.teacher-profile-grades')).toHaveCount(0);
  expect(seatReads).toBeGreaterThan(0);
  expect(teacherReads).toBe(0);
  await page.setViewportSize({ width: 390, height: 900 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await shot(page, 'seat-pupil-default-390');
  await assertPupilHistory(page);
  await shot(page, 'seat-pupil-history-390');
  expect(state.errors).toEqual([]);
  expect(state.mutations).toEqual([]);
});

test('UI-03: five real student settings categories preserve permissions and one active editor', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const state = await setup(page, { long: false, manual: 0, results: 0 });
  let roleAction: { seatId: string; role: string } | null = null;
  await page.route(`**/api/classrooms/${classId}/participants/actions/role`, (route) => {
    roleAction = route.request().postDataJSON() as { seatId: string; role: string };
    return route.fulfill({ json: { ok: true } });
  });
  await state.open();
  await page.getByRole('combobox', { name: 'Раздел профиля' }).selectOption('settings');

  const region = page.getByRole('region', { name: 'Настройки ученика', exact: true });
  const categories = region.getByRole('group', { name: 'Категории настроек ученика' });
  await expect(categories.locator('button')).toHaveCount(5);
  await expect(
    region.locator('.classroom-student-settings-category > span:first-child'),
  ).toHaveText([
    'Данные и роль',
    'Коды и доступ',
    'Защита ученика',
    'Игровые разрешения',
    'Публикация и скачивание',
  ]);
  await expect(categories.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expect(region.getByRole('group', { name: 'Активный редактор ученика' })).toBeVisible();

  const identity = categories.getByRole('button', { name: /^Данные и роль/ });
  await identity.click();
  await expect(identity).toHaveAttribute('aria-pressed', 'true');
  const role = region.getByRole('button', { name: 'Назначить помощником' });
  await expect(role).toBeEnabled();
  await role.click();
  await expect.poll(() => roleAction).toMatchObject({ seatId: 'seat-0', role: 'helper' });
  // The synthetic profile GET still reports "student"; the UI must not forge a role.
  await expect(role).toBeEnabled();
  await expect(region).not.toContainText('Рейтинг класса');

  const access = categories.getByRole('button', { name: /^Коды и доступ/ });
  await access.click();
  await expect(identity).toHaveAttribute('aria-pressed', 'false');
  await expect(region.getByRole('button', { name: 'Назначить помощником' })).toHaveCount(0);
  await expect(access).toHaveAttribute('aria-pressed', 'true');
  await expect(region.getByRole('button', { name: 'Изменить Student Code' })).toBeEnabled();
  await region.getByRole('button', { name: 'Карточка доступа' }).click();
  const cards = page.getByRole('dialog', { name: 'Карточки доступа', exact: true });
  await expect(cards).toBeVisible();
  await cards.getByRole('button', { name: 'Закрыть', exact: true }).first().click();
  await region.getByRole('button', { name: 'Приостановить доступ' }).click();
  await expect(region.getByRole('button', { name: 'Вернуть доступ' })).toBeEnabled();
  await region.getByRole('button', { name: 'Вернуть доступ' }).click();
  await expect(region.getByRole('button', { name: 'Приостановить доступ' })).toBeEnabled();

  await categories.getByRole('button', { name: /^Защита ученика/ }).click();
  const protection = region.getByRole('checkbox', {
    name: 'Защита ученика в настройках: Ученик 01',
  });
  await expect(protection).toBeChecked();
  // The controlled checkbox follows the authoritative server acknowledgement.
  await protection.click();
  await expect.poll(() => state.students()[0]?.safeMode).toBe(false);
  await expect(protection).not.toBeChecked();

  const games = categories.getByRole('button', { name: /^Игровые разрешения/ });
  await games.click();
  await expect(categories.locator('button[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.locator('.classroom-student-games-region')).toHaveCount(0);
  await expect(region.locator('.classroom-games-settings')).toHaveCount(1);
  await expect(region.getByRole('group', { name: 'Игры ученика', exact: true })).toBeVisible();
  await noOverflow(page);
  expect(state.errors).toEqual([]);
});

test('UI-04: games policy is lazy, Seat-bound, and guards unsaved edits', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const state = await setup(page, { long: false, manual: 0, results: 0 });
  const reads: string[] = [];
  const writes: Array<{ seat: string; override: string; expectedVersion: number }> = [];
  await page.route(`**/api/games/classrooms/${classId}/seats/*`, async (route) => {
    const seat = new URL(route.request().url()).pathname.split('/').at(-1)!;
    const policy = {
      mode: 'allow',
      state: 'active',
      threshold: null,
      version: writes.filter((entry) => entry.seat === seat).length + 1,
      override: writes.filter((entry) => entry.seat === seat).at(-1)?.override ?? 'inherit',
      admission: { granted: true, reason: 'allowed', threshold: null },
    };
    if (route.request().method() === 'GET') {
      reads.push(seat);
      return route.fulfill({ json: policy });
    }
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { override: string; expectedVersion: number };
      expect(body.expectedVersion).toBe(policy.version);
      writes.push({ seat, ...body });
      return route.fulfill({
        json: { ...policy, version: policy.version + 1, override: body.override },
      });
    }
    return route.abort();
  });
  await state.open();
  await openTeacherTab(page, 'activity');
  await openTeacherTab(page, 'settings');
  const region = page.getByRole('region', { name: 'Настройки ученика', exact: true });
  await expect(region.locator('.classroom-games-settings')).toHaveCount(0);
  await expect.poll(() => reads.length).toBe(0);
  const games = region.getByRole('button', { name: /^Игровые разрешения/ });
  await games.click();
  await expect(region.locator('.classroom-games-settings')).toHaveCount(1);
  await expect.poll(() => reads).toEqual(['seat-0']);
  const access = region.getByLabel('Индивидуальный доступ');
  await expect(access).toHaveValue('inherit');
  await access.selectOption('deny');
  await expect(region.getByRole('button', { name: 'Сохранить доступ' })).toBeEnabled();

  page.once('dialog', (dialog) => void dialog.dismiss());
  await openTeacherTab(page, 'activity');
  await expect(page.locator('main.classroom-student')).toHaveAttribute(
    'data-student-section',
    'settings',
  );
  await expect(access).toHaveValue('deny');

  // Native hash/history navigation also passes through the portal-wide dirty
  // guard. A dismissed prompt must restore the accepted route and the draft.
  const acceptedHash = await page.evaluate(() => window.location.hash);
  const hashDecision = new Promise<string>((resolve) => {
    page.once('dialog', async (dialog) => {
      const message = dialog.message();
      await dialog.dismiss();
      resolve(message);
    });
  });
  await page.evaluate(() => {
    window.location.hash = '#/classrooms';
  });
  expect(await hashDecision).toContain('Игровые разрешения не сохранены');
  await expect.poll(() => page.evaluate(() => window.location.hash)).toBe(acceptedHash);
  await expect(access).toHaveValue('deny');

  await region.getByRole('button', { name: 'Сохранить доступ' }).click();
  const gamesFeedback = page.locator('.system-feedback-ribbon.system-feedback-success');
  await expect(gamesFeedback).toHaveCount(1);
  await expect(gamesFeedback).toBeVisible();
  await expect(gamesFeedback).toContainText('Доступ к играм сохранён.');
  const gamesAnnouncement = page.locator('.system-feedback-announcement[role="status"]');
  await expect(gamesAnnouncement).toHaveCount(1);
  await expect(gamesAnnouncement).toContainText('Доступ к играм сохранён.');
  await expect(region.getByText('Доступ к играм сохранён.', { exact: true })).toHaveCount(0);
  expect(writes).toEqual([{ seat: 'seat-0', override: 'deny', expectedVersion: 1 }]);
  await openTeacherTab(page, 'activity');
  await expect(region).toHaveCount(0);
  await expect(page.locator('.classroom-games-settings')).toHaveCount(0);
  await page.getByRole('button', { name: /Следующий ученик:/ }).click();
  await expect(page.locator('.classroom-student-picker-name')).toHaveText('Ученик 02');
  const next = await openTeacherSettings(page, 'Игровые разрешения');
  await expect(next.getByLabel('Индивидуальный доступ')).toHaveValue('inherit');
  await expect.poll(() => reads).toEqual(['seat-0', 'seat-1']);
  expect(state.errors).toEqual([]);
});

test('UI-03: archived student settings stay read-only including Code, protection and access', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const state = await setup(page, { long: false, archived: true, manual: 0, results: 0 });
  await state.open();
  await page.getByRole('combobox', { name: 'Раздел профиля' }).selectOption('settings');
  const region = page.getByRole('region', { name: 'Настройки ученика', exact: true });
  const categories = region.getByRole('group', { name: 'Категории настроек ученика' });
  await categories.getByRole('button', { name: /^Данные и роль/ }).click();
  await expect(region.getByRole('button', { name: 'Изменить имя и аватар' })).toBeDisabled();
  await expect(region.getByRole('button', { name: 'Назначить помощником' })).toBeDisabled();
  await categories.getByRole('button', { name: /^Коды и доступ/ }).click();
  await expect(region.getByRole('button', { name: 'Изменить Student Code' })).toBeDisabled();
  await expect(region.getByRole('button', { name: 'Карточка доступа' })).toBeDisabled();
  await expect(region.getByRole('button', { name: 'Приостановить доступ' })).toBeDisabled();
  await categories.getByRole('button', { name: /^Защита ученика/ }).click();
  await expect(
    region.getByRole('checkbox', { name: 'Защита ученика в настройках: Ученик 01' }),
  ).toBeDisabled();
  expect(state.mutations).toEqual([]);
  await noOverflow(page);
});

for (const settingsWidth of [390, 320]) {
  test(`UI-03 mobile settings density remains within owner threshold at ${settingsWidth}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: settingsWidth, height: 900 });
    const state = await setup(page, { long: false, manual: 0, results: 0 });
    await state.open();
    await page.getByRole('combobox', { name: 'Раздел профиля' }).selectOption('settings');
    const heading = page.locator('.classroom-student-settings-entry > h2');
    await expect(heading, 'No duplicate mobile Settings heading below SectionRail').toBeHidden();
    const header = (await page.locator('.portal-header').boundingBox())!;
    const category = (await page
      .locator('.classroom-student-settings-category')
      .first()
      .boundingBox())!;
    const offset = category.y - (header.y + header.height);
    const threshold = settingsWidth === 390 ? 128 : 144;
    console.log(
      `UI03_SETTINGS_DENSITY width=${settingsWidth} offset=${offset.toFixed(1)} threshold=${threshold}`,
    );
    expect(
      offset,
      'First actionable Settings category after the global header',
    ).toBeLessThanOrEqual(threshold);
    expect(category.height).toBeGreaterThanOrEqual(44);
    await noOverflow(page);
    expect(state.errors).toEqual([]);
  });
}
