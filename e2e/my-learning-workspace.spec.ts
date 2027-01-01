import { expect, test, type Page, type Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { accountMenu, openAccountMenu, openPortalSection } from './portal-navigation';

// Real built portal/React DOM, deterministic authorized read-model fixtures.
// This suite does not claim database, server authorization or owner acceptance.
const evidence = `e2e/artifacts/owner-preview/my-learning-618/${process.env['ASA_E2E_EVIDENCE_SHA'] ?? 'local'}`;
const longTitle =
  'Исследование электрических цепей и создание собственного проекта — расширенный учебный маршрут';
const person = {
  id: 'learning-account',
  displayName: 'Александра Константинопольская',
  email: 'learning@example.test',
};
const account = {
  authenticated: true,
  user: person,
  account: person,
  capabilities: [],
  workspaces: [
    { workspaceId: 'personal', kind: 'personal', title: 'Личный кабинет', role: 'owner' },
  ],
  activeWorkspace: { workspaceId: 'personal', kind: 'personal' },
  navigation: { classes: true, classroomManagement: false },
  timeZone: 'Europe/Moscow',
};
const seat = {
  authenticated: true,
  student: { seatId: 'seat-1', displayName: person.displayName, safeMode: true, avatarKey: null },
  classroom: {
    id: 'class-1',
    title: 'Лаборатория инженерного творчества и программирования',
    teacherDisplayName: 'Мария Александровна',
  },
  expiresAt: '2099-01-01T00:00:00Z',
};

async function fixture(page: Page, identity: 'seat' | 'account', count: number) {
  await page.route('https://st.max.ru/js/max-web-app.js', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  const state = {
    fail: false,
    hold: false,
    joins: 0,
    submitted: false,
    signedIn: true,
    studentSession: structuredClone(seat),
    writes: [] as string[],
    reads: [] as string[],
    errors: [] as string[],
    failedWork: null as 'assignments' | 'quizzes' | null,
    workStatus: 503,
  };
  page.on('pageerror', (error) => state.errors.push(error.message));
  const assignments = Array.from({ length: count }, (_, i) => ({
    id: `work-${i}`,
    activityRunId: `activity-${i}`,
    title: `${longTitle} ${i + 1}`,
    classroomTitle: i % 2 ? 'Второй класс' : seat.classroom.title,
    brief: 'Прочитайте задание и сохраните свою работу перед сдачей.',
    goal: null,
    moduleKey: 'electronics',
    dueAt: '2026-11-01T12:00:00Z',
    status: i === 2 ? 'closed' : 'open',
    sampleImage: null,
    projectId: i < 2 ? `project-${i}` : null,
    submittedAt: i === 1 ? '2026-10-01T12:00:00Z' : null,
    snapshotRevision: null,
    updatedAt: null,
    legacySubmitAllowed: true,
    canonicalState:
      i === 1
        ? {
            workflowState: 'completed',
            flags: [],
            selectedResult: { displayGrade: '5', completionValue: true },
          }
        : null,
  }));
  const courses = Array.from({ length: count }, (_, i) => ({
    id: `course-${i}`,
    courseId: `content-${i}`,
    courseVersionId: `version-${i}`,
    versionNumber: 2,
    title: `${longTitle} — курс ${i + 1}`,
    classroomTitle: seat.classroom.title,
    summary: 'Материалы, практика и результаты по занятиям.',
    dueAt: null,
    status: i === 0 ? 'closed' : 'open',
    sections: [
      {
        id: `section-${i}`,
        title: 'Первый раздел',
        position: 0,
        summary: null,
        lessons: [
          {
            id: `lesson-${i}`,
            title: 'Знакомство с материалом',
            kind: 'material',
            position: 0,
            content: 'Учебный материал курса.',
            blocks: [],
            activityOccurrences: [],
            completedAt: i === 0 ? '2026-10-01T12:00:00Z' : null,
            projectId: null,
            submittedAt: null,
            canonicalState: null,
          },
        ],
      },
    ],
  }));
  const results = Array.from({ length: count }, (_, i) => ({
    assignmentId: `work-${i}`,
    assignmentTitle: `${longTitle} ${i + 1}`,
    classroomTitle: seat.classroom.title,
    attemptNumber: 2,
    state: 'submitted',
    points: 8,
    maxPoints: 10,
    percentage: 80,
    displayGrade: '4',
    outcome: 'passed',
    feedback: 'Хорошая работа',
    publishedAt: '2026-10-01T12:00:00Z',
    canonicalState:
      i === 1
        ? {
            workflowState: 'completed',
            flags: [],
            selectedResult: {
              displayGrade: '5',
              completionValue: true,
              rawPoints: 9,
              maxPoints: 10,
              percentageBasisPoints: 9000,
            },
          }
        : null,
  }));
  const profile = {
    status: 'archived',
    helperClasses: [],
    student: {
      id: 'seat-1',
      displayLabel: person.displayName,
      avatarKey: null,
      status: 'archived',
      safeMode: true,
      lastActiveAt: null,
    },
    settings: {
      periodDays: 30,
      revision: 1,
      factors: { projects: true, logins: false, days: false, time: false, grades: false },
    },
    metrics: {
      seatId: 'seat-1',
      totalWorks: 12,
      archivedWorks: 2,
      score: 12,
      rank: 3,
      role: 'student',
      avatarUrl: null,
      factors: { projects: 12, logins: 0, days: 0, time: 0, grades: 0 },
      sources: { projects: 12, logins: 0, days: 0, time: 0, grades: 0 },
    },
    builtinAwards: [],
    submittedCount: 2,
    awaitingReview: 1,
    merits: [
      {
        id: 'merit-1',
        title: 'За исследование',
        description: 'От преподавателя',
        granted: true,
        grantedAt: '2026-10-01T12:00:00Z',
      },
    ],
    avatars: [],
    activity: [],
  };
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (method === 'POST' && /^\/api\/(?:class-join\/)?progress\/rating$/.test(path)) {
      state.reads.push(path);
      return json(route, {
        scope:
          identity === 'account'
            ? { kind: 'account', accountId: person.id }
            : {
                kind: 'seat',
                seatId: state.studentSession.student.seatId,
                classroomId: seat.classroom.id,
              },
        version: 'v2',
        value: 0,
        points: { projects: 0, publications: 0, reactions: 0, learning: 0, teaching: 0 },
        history: [],
        nextCursor: null,
      });
    }
    if (method === 'GET') state.reads.push(path);
    else state.writes.push(path);
    if (
      method === 'POST' &&
      /^\/api\/class-join\/(me|account)\/course-runs\/[^/]+\/lessons\/[^/]+\/study$/.test(path)
    )
      return json(route, { writable: true, positions: {} });
    if (path === '/api/auth/me')
      return json(route, identity === 'account' ? account : { authenticated: false });
    if (path === '/api/class-join/me')
      return json(route, state.signedIn ? state.studentSession : { authenticated: false });
    if (path === '/api/class-join/logout' && method === 'POST') {
      state.signedIn = false;
      return json(route, { ok: true });
    }
    if (path === '/api/class-join/resolve' && method === 'POST')
      return json(route, { classroom: { ...state.studentSession.classroom, safeMode: true } });
    if (path === '/api/class-join/studentseat' && method === 'POST') {
      state.signedIn = true;
      return json(route, state.studentSession);
    }
    if (path === '/api/progress/summary' || path === '/api/class-join/progress/summary') {
      const coverage = {
        everPublishedWorks: {
          basis: 'confirmed_publication_revisions',
          completeness: 'complete',
          knownSince: null,
          limitations: [],
        },
        currentLikes: {
          basis: 'current_publication_likes',
          completeness: 'complete',
          knownSince: null,
          limitations: [],
        },
        createdCopies: {
          basis: 'durable_publication_copy_receipts',
          completeness: 'complete',
          knownSince: null,
          limitations: [],
        },
        activePublicWorks: {
          basis: 'current_catalog_visibility',
          completeness: 'complete',
          knownSince: null,
          limitations: [],
        },
      };
      const metrics = {
        everPublishedWorks: { availability: 'available', value: 0 },
        currentLikes: { availability: 'available', value: 0 },
        createdCopies: { availability: 'available', value: 0 },
        activePublicWorks: { availability: 'available', value: 0 },
      };
      return json(route, {
        scope:
          identity === 'account'
            ? { kind: 'account', accountId: person.id }
            : {
                kind: 'seat',
                seatId: state.studentSession.student.seatId,
                classroomId: seat.classroom.id,
              },
        asOf: '2026-11-16T12:00:00Z',
        availability: 'available',
        metrics,
        coverage,
        personalRating: { availability: 'not_enabled', value: null },
        groups: { availability: 'available', items: [], hasMore: false, nextCursor: null },
      });
    }
    if (path === '/api/account/avatar') return json(route, { avatarDataUrl: null });
    if (path === '/api/account/presentation')
      return json(route, { revision: 0, motion: 'system', sidebar: 'expanded' });
    if (path === '/api/auth/max/status')
      return json(route, { linked: false, available: false, promptDue: false });
    if (path === '/api/modules') return json(route, { items: [] });
    if (path === '/api/learning/notifications/preferences')
      return json(route, {
        revision: 1,
        masterEnabled: true,
        categories: {
          NC01: true,
          NC02: true,
          NC03: true,
          NC04: true,
          NC05: true,
          NC06: true,
          NC08: true,
        },
        classOverrides: {},
        classes: [
          { id: 'class-1', title: seat.classroom.title },
          { id: 'class-2', title: 'Второй класс' },
        ],
      });
    if (path === '/api/admin/v1/me')
      return json(route, { error: { code: 'forbidden', message: 'Нет доступа' } }, 403);
    if (/\/(assignments|course-runs|results|quizzes)$/.test(path)) {
      while (state.hold && !page.isClosed())
        await new Promise((resolve) => setTimeout(resolve, 30));
      if (state.fail)
        return json(route, { error: { code: 'unavailable', message: 'Временно недоступно' } }, 503);
      if (state.failedWork && path.endsWith(`/${state.failedWork}`))
        return json(
          route,
          { error: { code: 'unavailable', message: 'Временно недоступно' } },
          state.workStatus,
        );
    }
    if (path.includes('/journal/results'))
      return json(route, {
        range: {
          from: '2026-10-01',
          to: '2026-10-31',
          today: '2026-10-18',
          timeZone: 'Europe/Moscow',
        },
        offset: 0,
        nextOffset: null,
        items: count
          ? [
              {
                id: 'grade-1',
                columnId: 'column-1',
                seatId: 'seat-1',
                revision: 2,
                value: 5,
                reason: 'Исправленная оценка',
                authorName: 'Мария Александровна',
                publishedAt: '2026-10-01T12:00:00Z',
                date: '2026-10-01',
                category: 'Практика',
                preset: 'five',
                scaleVersion: 1,
                classroomId: 'class-1',
                classroomTitle: seat.classroom.title,
                timeZone: 'Europe/Moscow',
              },
            ]
          : [],
      });
    if (path.endsWith('/participants/me') || /\/participants\/seat-\d+\/profile$/.test(path))
      return json(route, profile);
    if (path.endsWith('/participants/grades') || /\/participants\/seat-\d+\/grades$/.test(path))
      return json(route, {
        journal: { offset: 0, nextOffset: null, columns: [], grades: [] },
        resultOffset: 0,
        nextResultOffset: null,
        results: [],
      });
    if (path.endsWith('/assignments'))
      return json(route, {
        items: assignments.map((item) => ({
          ...item,
          submittedAt:
            state.submitted && item.id === 'work-0' ? '2026-10-18T12:00:00Z' : item.submittedAt,
        })),
      });
    if (path.endsWith('/course-runs')) return json(route, { items: courses });
    if (path.endsWith('/results')) return json(route, { items: results });
    if (path.endsWith('/quizzes'))
      return json(route, {
        items: count
          ? [
              {
                assignmentId: 'quiz-1',
                quizVersionId: 'quiz-version-1',
                title: 'Проверка знаний',
                classroomTitle: seat.classroom.title,
                instructions: 'Выберите ответ.',
                dueAt: null,
                status: 'open',
                attemptLimit: 2,
                attemptsUsed: 0,
                totalPoints: 1,
                passThreshold: 50,
                latestResult: null,
                canonicalState: null,
                questions: [
                  {
                    versionId: 'question-1',
                    type: 'single_choice',
                    promptBlocks: [{ text: 'Что измеряют в вольтах?' }],
                    responseSchema: {
                      options: [
                        { id: 'voltage', label: 'Напряжение' },
                        { id: 'current', label: 'Ток' },
                      ],
                    },
                    maxPoints: 1,
                    position: 0,
                  },
                ],
              },
            ]
          : [],
      });
    if (path === '/api/class-join/me/quizzes/quiz-1/submit')
      return json(route, {
        attemptId: 'quiz-attempt',
        submissionId: 'quiz-submission',
        attemptNumber: 1,
        points: 1,
        maxPoints: 1,
        percentage: 100,
        outcome: 'passed',
        lateState: 'on_time',
        questionResults: [
          { questionVersionId: 'question-1', correct: true, points: 1, maxPoints: 1 },
        ],
        reused: false,
      });
    if (path === '/api/class-join/account/classes')
      return json(route, {
        items: count
          ? [1, 2].map((i) => ({
              seatId: `seat-${i}`,
              classroomId: `class-${i}`,
              classroomTitle: i === 1 ? seat.classroom.title : 'Второй класс',
              teacherDisplayName: 'Мария Александровна',
              openCount: 3,
              unfinishedCount: 1,
            }))
          : [],
      });
    if (path === '/api/class-join/account' && method === 'POST') {
      state.joins++;
      return json(route, { classroom: { title: 'Новый класс' }, alreadyMember: false });
    }
    if (path === '/api/learning/projects/project-0/context')
      return json(route, { state: 'unavailable', projectId: 'project-0' });
    if (path === '/api/projects/project-0') return json(route, { draft: { revision: 7 } });
    if (path.includes('/assignments/work-0/submit')) {
      state.submitted = true;
      return json(route, { submittedAt: '2026-10-18T12:00:00Z' });
    }
    if (path.startsWith('/api/analytics/')) return json(route, { accepted: true });
    return json(route, { items: [], total: 0 });
  });
  return Object.assign(state, { assignments, courses, results });
}

async function layout(page: Page) {
  await expect(page.locator('main')).toHaveCount(1);
  await expect(page.locator('#main-content')).toHaveCount(1);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Моё обучение', exact: true }),
  ).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const identity of ['seat', 'account'] as const) {
  test(`${identity}: mobile tabs stay in one scrollable keyboard-accessible rail`, async ({
    page,
  }) => {
    await fixture(page, identity, 1);
    await page.goto('/#/learning');
    const nav = page.getByRole('navigation', { name: 'Разделы моего обучения' });
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: 960 });
      const rail = await nav.evaluate((el) => ({
        height: el.getBoundingClientRect().height,
        width: el.clientWidth,
        scroll: el.scrollWidth,
        wrap: getComputedStyle(el).flexWrap,
        overflow: getComputedStyle(el).overflowX,
      }));
      expect(rail.wrap).toBe('nowrap');
      expect(rail.height).toBeLessThanOrEqual(44);
      if (width <= 390) {
        expect(rail.scroll).toBeGreaterThan(rail.width);
        expect(rail.overflow).toBe('auto');
      }
      await nav.locator('a').first().focus();
      for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
      const last = nav.getByRole('link', { name: 'Самостоятельно', exact: true });
      await expect(last).toBeFocused();
      expect(
        await last.evaluate((el) => {
          const link = el.getBoundingClientRect();
          const parent = el.parentElement!.getBoundingClientRect();
          return link.left >= parent.left && link.right <= parent.right;
        }),
      ).toBe(true);
      await layout(page);
    }
  });

  for (const nested of [false, true]) {
    test(`${identity}: assignment-only notification resolves ${nested ? 'nested practice' : 'course lesson'}`, async ({
      page,
    }) => {
      const state = await fixture(page, identity, 2);
      const lesson = state.courses[1].sections[0].lessons[0];
      lesson.title = 'Практика курса';
      state.courses[1].sections[0].lessons.unshift({
        ...lesson,
        id: 'unrelated-lesson',
        title: 'Другой урок',
        content: 'Посторонний материал',
      });
      Object.assign(
        lesson,
        nested
          ? {
              blocks: [
                { id: 'practice', type: 'activity', learningActivityVersionId: 'activity-version' },
              ],
              activityOccurrences: [
                {
                  id: 'occurrence',
                  blockId: 'practice',
                  learningActivityVersionId: 'activity-version',
                  classroomAssignmentId: 'course-work',
                  title: 'Практика курса',
                  moduleKey: 'electronics',
                  blocks: [],
                  projectId: null,
                  submittedAt: null,
                  canonicalState: null,
                },
              ],
            }
          : {
              kind: 'assignment',
              classroomAssignmentId: 'course-work',
              assignmentTitle: 'Практика курса',
            },
      );
      const url = '/#/learning?assignment=course-work&attempt=attempt-2';
      await page.goto(url);
      const nav = page.getByRole('navigation', { name: 'Разделы моего обучения' });
      const player = page.getByTestId('seat-course-player');
      const courses = nav.getByRole('link', { name: 'Курсы', exact: true });
      const assignments = nav.getByRole('link', { name: 'Задания', exact: true });
      const list = page.getByTestId(
        identity === 'seat' ? 'seat-assignments' : 'attended-assignments',
      );
      await expect(player).toBeVisible();
      await expect(courses).toHaveAttribute('aria-current', 'page');
      await expect(page).toHaveURL(new RegExp('assignment=course-work&attempt=attempt-2$'));
      await expect(player).toContainText('Практика курса');
      await expect(player).toContainText('курс 2');
      await expect(player.locator('.seat-course-lesson h3')).toHaveText('Практика курса');
      await expect(player.locator('.seat-course-lesson')).not.toContainText('Посторонний материал');
      await expect(page.getByTestId('seat-assignments')).toHaveCount(0);
      await expect(page.getByTestId('attended-assignments')).toHaveCount(0);
      await page.reload();
      await expect(player).toContainText('Практика курса');
      const courseReads = () => state.reads.filter((path) => path.endsWith('/course-runs')).length;
      expect(courseReads()).toBe(4);
      await expect(assignments).toHaveAttribute('href', '#/learning?view=assignments');
      await assignments.click();
      await expect(page).toHaveURL(/#\/learning\?view=assignments$/);
      await expect(assignments).toHaveAttribute('aria-current', 'page');
      await expect(list).toBeVisible();
      await expect(player).toHaveCount(0);
      expect(courseReads()).toBe(4);
      await page.goBack();
      await expect(page).toHaveURL(/#\/learning\?assignment=course-work&attempt=attempt-2$/);
      await expect(player).toContainText('Практика курса');
      await expect(courses).toHaveAttribute('aria-current', 'page');
      await page.goForward();
      await expect(assignments).toHaveAttribute('aria-current', 'page');
      await expect(list).toBeVisible();
      await courses.focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/#\/learning\?view=courses$/);
      await expect(courses).toHaveAttribute('aria-current', 'page');
      await expect(page.getByTestId('seat-courses')).toBeVisible();
      await expect(player).toHaveCount(0);
      const beforeExplicitAssignments = courseReads();
      await page.goto(`${url}&view=assignments&courseRun=course-1&lesson=lesson-1`);
      await expect(assignments).toHaveAttribute('aria-current', 'page');
      await expect(list).toBeVisible();
      await expect(player).toHaveCount(0);
      expect(courseReads()).toBe(beforeExplicitAssignments);
      await page.reload();
      await expect(assignments).toHaveAttribute('aria-current', 'page');
      await expect(list).toBeVisible();
      expect(courseReads()).toBe(beforeExplicitAssignments);
      await page.goto(`${url}&view=courses`);
      await expect(courses).toHaveAttribute('aria-current', 'page');
      await expect(player).toContainText('Практика курса');
      // The shell may retire an initial read when continuity changes on navigation.
      // Only the visible course read is needed; assignment discovery must not loop.
      expect(courseReads() - beforeExplicitAssignments).toBeGreaterThanOrEqual(1);
      expect(courseReads() - beforeExplicitAssignments).toBeLessThanOrEqual(2);
      await page.goto('/#/learning?courseRun=course-1&lesson=lesson-1');
      await expect(courses).toHaveAttribute('aria-current', 'page');
      await expect(player.locator('.seat-course-lesson h3')).toHaveText('Практика курса');
      await expect(assignments).toHaveAttribute('href', '#/learning?view=assignments');
      await assignments.click();
      await expect(assignments).toHaveAttribute('aria-current', 'page');
      await expect(page).toHaveURL(/#\/learning\?view=assignments$/);
      await expect(list).toBeVisible();
      mkdirSync(evidence, { recursive: true });
      await page.screenshot({
        path: `${evidence}/${identity}-${nested ? 'nested' : 'lesson'}-explicit-assignments.png`,
        fullPage: true,
      });
      await page.goto(url);
      await expect(player).toContainText('Практика курса');
      const results = nav.getByRole('link', { name: 'Результаты', exact: true });
      await results.focus();
      await page.keyboard.press('Enter');
      await expect(results).toHaveAttribute('aria-current', 'page');
      await page.goBack();
      await expect(player).toContainText('Практика курса');
      await expect(nav.getByRole('link', { name: 'Курсы', exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(state.errors).toEqual([]);
    });
  }
}

for (const identity of ['seat', 'account'] as const) {
  for (const count of [0, 1, 30, 100]) {
    test(`${identity}: ${count} items, compact overview and responsive detail sections`, async ({
      page,
    }) => {
      const state = await fixture(page, identity, count);
      mkdirSync(evidence, { recursive: true });
      await page.goto('/#/learning');
      const nav = page.getByRole('navigation', { name: 'Разделы моего обучения' });
      if (count === 0) {
        await expect(page.locator('.learning-overview-metrics')).toHaveCount(0);
        await expect(page.locator('.learning-overview-panel')).toHaveCount(0);
        await expect(page.locator('.learning-overview-empty')).toHaveCount(1);
        if (identity === 'account') {
          await expect(nav.locator('a')).toHaveText(['Обзор', 'Курсы', 'Классы', 'Самостоятельно']);
          await expect(page.locator('.learning-overview-empty a')).toHaveAttribute(
            'href',
            '#/knowledge',
          );
        } else {
          await expect(page.locator('.learning-overview-empty a')).toHaveCount(0);
        }
      } else {
        await expect(page.locator('.learning-overview-metrics strong')).toHaveText([
          String(count),
          String(count),
          String(count),
        ]);
        await expect(page.locator('.learning-overview-panel').first().locator('li')).toHaveCount(
          Math.min(count, 3),
        );
      }
      for (const width of [1440, 1024, 390, 320]) {
        await page.setViewportSize({ width, height: 960 });
        await layout(page);
        if (count === 1) {
          await page.screenshot({
            path: `${evidence}/${identity}-overview-${width}.png`,
            fullPage: true,
          });
          if (width >= 1024)
            expect(
              await nav
                .locator('a')
                .first()
                .evaluate((a) => a.getBoundingClientRect().height),
            ).toBeLessThanOrEqual(38);
        }
      }
      for (const [view, label] of [
        ['courses', 'Курсы'],
        ['assignments', 'Задания'],
        ['results', 'Результаты'],
        ['classes', 'Классы'],
        ['completed', 'Завершённое'],
        ['self', 'Самостоятельно'],
      ] as const) {
        if (
          count === 0 &&
          identity === 'account' &&
          (view === 'assignments' || view === 'results' || view === 'completed')
        ) {
          await page.goto('/#/learning?view=' + view);
        } else {
          const target = nav.getByRole('link', { name: label, exact: true });
          await target.scrollIntoViewIfNeeded();
          await expect(target).toBeVisible();
          await target.click();
        }
        await expect(nav.getByRole('link', { name: label, exact: true })).toHaveAttribute(
          'aria-current',
          'page',
        );
        await expect(
          page.locator('.learning-workspace-body [role="status"]', { hasText: 'Загружаем' }),
        ).toHaveCount(0);
        for (const width of [1440, 1024, 390, 320]) {
          await page.setViewportSize({ width, height: 960 });
          await layout(page);
          if (count === 1)
            await page.screenshot({
              path: `${evidence}/${identity}-${view}-${width}.png`,
              fullPage: true,
            });
        }
        if (count > 0 && view === 'assignments') {
          const list = page.getByTestId(
            identity === 'seat' ? 'seat-assignments' : 'attended-assignments',
          );
          await expect(list.locator(':scope > li')).toHaveCount(count);
        }
        if (view === 'completed') {
          const list =
            identity === 'seat'
              ? page.locator('[aria-labelledby="learning-completed-results"] li')
              : page.getByTestId('attended-assignments').locator(':scope > li');
          await expect(list).toHaveCount(count >= 2 ? 1 : 0);
          if (count >= 2) await expect(list.first()).toContainText(`${longTitle} 2`);
          await expect(page.getByRole('region', { name: 'Мои оценки по датам' })).toHaveCount(0);
        }
      }
      expect(state.errors).toEqual([]);
      expect(
        state.writes.filter(
          (path) => !path.startsWith('/api/analytics/') && !path.startsWith('/api/diagnostics/'),
        ),
      ).toEqual([]);
      expect(
        state.reads.some((path) =>
          identity === 'seat'
            ? path.startsWith('/api/class-join/account/')
            : path.startsWith('/api/class-join/me/'),
        ),
      ).toBe(false);
    });
  }

  test(`${identity}: destination, refresh, history, keyboard and retry`, async ({ page }) => {
    const state = await fixture(page, identity, 1);
    state.hold = true;
    await page.goto('/#/learning');
    await expect(
      page.getByRole('status', { name: '' }).filter({ hasText: 'Загружаем обзор' }),
    ).toBeVisible();
    state.fail = true;
    state.hold = false;
    await expect(page.getByRole('alert').filter({ hasText: 'Часть обзора' })).toBeVisible();
    await expect(page.locator('.learning-overview-metrics')).toHaveCount(0);
    state.fail = false;
    await page.getByRole('button', { name: 'Повторить', exact: true }).click();
    await expect(page.locator('.learning-overview-metrics strong')).toHaveText(['1', '1', '1']);
    await page.goto('/#/learning?assignment=work-0&learner=seat-1');
    const nav = page.getByRole('navigation', { name: 'Разделы моего обучения' });
    await expect(nav.getByRole('link', { name: 'Задания', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('button', { name: `${longTitle} 1`, exact: true })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: 960 });
      await layout(page);
      await page.screenshot({
        path: `${evidence}/${identity}-open-assignment-${width}.png`,
        fullPage: true,
      });
    }
    const courses = nav.getByRole('link', { name: 'Курсы', exact: true });
    await courses.focus();
    await expect(courses).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(courses).toHaveAttribute('aria-current', 'page');
    expect(new URL(page.url()).hash).toContain('learner=seat-1');
    await page.reload();
    await expect(nav.getByRole('link', { name: 'Курсы', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.goBack();
    await expect(nav.getByRole('link', { name: 'Задания', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.goForward();
    await expect(nav.getByRole('link', { name: 'Курсы', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.goto('/#/learning?courseRun=course-0&lesson=lesson-0');
    await expect(page.getByTestId('seat-course-player')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Снять отметку о прочтении', exact: true }),
    ).toBeDisabled();
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: 960 });
      await layout(page);
      await page.screenshot({
        path: `${evidence}/${identity}-open-course-${width}.png`,
        fullPage: true,
      });
      if (width <= 390) {
        const heading = page.locator('.seat-course-player-head');
        const bounds = await heading.boundingBox();
        const title = await heading.locator('h2').boundingBox();
        expect(title!.width).toBeGreaterThan(bounds!.width * 0.9);
      }
    }
    expect(state.writes.filter((path) => path.endsWith('/study'))).toEqual([]);
    await page.goto('/#/learning?journalMonth=2026-10');
    await expect(nav.getByRole('link', { name: 'Результаты', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByLabel('Месяц журнала', { exact: true })).toHaveValue('2026-10');
    expect(state.errors).toEqual([]);
  });

  test(`${identity}: existing saved-work submit remains available`, async ({ page }) => {
    const state = await fixture(page, identity, 1);
    await page.goto('/#/learning?assignment=work-0');
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Сдать', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Работа сдана', exact: true })).toBeDisabled();
    expect(state.submitted).toBe(true);
    expect(state.errors).toEqual([]);
  });

  test(`${identity}: assignment load errors are visible and retryable`, async ({ page }) => {
    const state = await fixture(page, identity, 1);
    state.fail = true;
    await page.goto('/#/learning?view=assignments');
    await expect(
      page
        .locator('.learning-workspace')
        .getByRole('alert')
        .filter({ hasText: identity === 'seat' ? 'Часть заданий' : 'Не удалось загрузить' }),
    ).toBeVisible();
    state.fail = false;
    await page.getByRole('button', { name: 'Повторить', exact: true }).click();
    await expect(
      page.getByTestId(identity === 'seat' ? 'seat-assignments' : 'attended-assignments'),
    ).toBeVisible();
    await layout(page);
    expect(state.errors).toEqual([]);
  });
}

for (const failedWork of ['assignments', 'quizzes'] as const) {
  test(`Seat: retry ${failedWork} preserves visible work and unsent quiz answers`, async ({
    page,
  }) => {
    const state = await fixture(page, 'seat', 1);
    state.failedWork = failedWork;
    await page.goto('/#/learning?view=assignments');
    await expect(page.getByRole('alert').filter({ hasText: 'Часть заданий' })).toBeVisible();
    await expect(page.getByText('Заданий и тестов пока нет.', { exact: false })).toHaveCount(0);
    if (failedWork === 'assignments') {
      await page.getByRole('button', { name: /Проверка знаний/ }).click();
      await page.getByRole('radio', { name: 'Напряжение' }).check();
    } else {
      await expect(page.getByTestId('seat-assignments')).toBeVisible();
    }
    state.failedWork = null;
    await page.getByRole('button', { name: 'Повторить', exact: true }).click();
    await expect(page.getByTestId('seat-assignments')).toBeVisible();
    await expect(page.getByRole('button', { name: /Проверка знаний/ })).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'Часть заданий' })).toHaveCount(0);
    if (failedWork === 'assignments')
      await expect(page.getByRole('radio', { name: 'Напряжение' })).toBeChecked();
    expect(
      state.writes.filter(
        (path) => !path.startsWith('/api/analytics/') && !path.startsWith('/api/diagnostics/'),
      ),
    ).toEqual([]);
    expect(state.errors).toEqual([]);
  });
}

for (const status of [403, 503]) {
  test(`Seat: partial zero with ${status} is an error until both reads succeed`, async ({
    page,
  }) => {
    const state = await fixture(page, 'seat', 0);
    state.failedWork = 'quizzes';
    state.workStatus = status;
    await page.goto('/#/learning?view=assignments');
    await expect(page.getByRole('alert').filter({ hasText: 'Часть заданий' })).toBeVisible();
    await expect(page.getByText('Заданий и тестов пока нет.', { exact: false })).toHaveCount(0);
    state.failedWork = null;
    await page.getByRole('button', { name: 'Повторить', exact: true }).click();
    await expect(page.getByText('Заданий и тестов пока нет.', { exact: false })).toBeVisible();
    expect(
      state.writes.filter(
        (path) => !path.startsWith('/api/analytics/') && !path.startsWith('/api/diagnostics/'),
      ),
    ).toEqual([]);
  });
}

for (const kind of ['standalone', 'course', 'nested', 'quiz'] as const) {
  test(`Seat: completed ${kind} opens its exact work after journal and course navigation`, async ({
    page,
  }) => {
    const state = await fixture(page, 'seat', 2);
    const course = kind === 'course' || kind === 'nested';
    const assignmentId = kind === 'quiz' ? 'quiz-1' : course ? 'course-work' : 'work-1';
    const title = `Завершённая работа — ${kind}`;
    Object.assign(state.results[1], { assignmentId, assignmentTitle: title });
    if (kind === 'standalone') state.assignments[1].title = title;
    if (course) {
      const lesson = state.courses[1].sections[0].lessons[0];
      Object.assign(lesson, {
        title: 'Точный урок завершённой работы',
        ...(kind === 'course'
          ? {
              kind: 'assignment',
              classroomAssignmentId: assignmentId,
              assignmentTitle: title,
              canonicalState: state.results[1].canonicalState,
            }
          : {
              blocks: [
                { id: 'practice', type: 'activity', learningActivityVersionId: 'activity-version' },
              ],
              activityOccurrences: [
                {
                  id: 'occurrence',
                  blockId: 'practice',
                  learningActivityVersionId: 'activity-version',
                  classroomAssignmentId: assignmentId,
                  title,
                  moduleKey: 'electronics',
                  blocks: [],
                  projectId: null,
                  submittedAt: null,
                  canonicalState: state.results[1].canonicalState,
                },
              ],
            }),
      });
    }
    await page.goto(
      '/#/learning?view=completed&journalColumn=old-column&journalMonth=2026-10&courseRun=old-course&lesson=old-lesson&joinRequest=old-request&learner=seat-1',
    );
    const nav = page.getByRole('navigation', { name: 'Разделы моего обучения' });
    const completed = nav.getByRole('link', { name: 'Завершённое', exact: true });
    await expect(completed).toHaveAttribute('aria-current', 'page');
    const link = page
      .getByRole('region', { name: 'Завершённые задания', exact: true })
      .getByRole('link', { name: title, exact: true });
    const destination = `#/learning?learner=seat-1&assignment=${assignmentId}`;
    await expect(link).toHaveAttribute('href', destination);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`assignment=${assignmentId}$`));
    const active = nav.getByRole('link', { name: course ? 'Курсы' : 'Задания', exact: true });
    await expect(active).toHaveAttribute('aria-current', 'page');
    if (course)
      await expect(
        page.getByTestId('seat-course-player').locator('.seat-course-lesson h3'),
      ).toHaveText('Точный урок завершённой работы');
    else
      await expect(
        page.getByRole('button', { name: kind === 'quiz' ? /Проверка знаний/ : title }),
      ).toHaveAttribute('aria-expanded', 'true');
    mkdirSync(evidence, { recursive: true });
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: 960 });
      await layout(page);
      await page.screenshot({
        path: `${evidence}/seat-completed-${kind}-${width}.png`,
        fullPage: true,
      });
    }
    await page.goBack();
    await expect(completed).toHaveAttribute('aria-current', 'page');
    await expect(link).toBeVisible();
    await page.goForward();
    await expect(active).toHaveAttribute('aria-current', 'page');
    expect(new URL(page.url()).hash).toBe(destination);
    const study = '/api/class-join/me/course-runs/course-1/lessons/lesson-1/study';
    if (course) expect(state.writes).toContain(study);
    expect(
      state.writes.filter(
        (path) =>
          !(course && path === study) &&
          !path.startsWith('/api/analytics/') &&
          !path.startsWith('/api/diagnostics/'),
      ),
    ).toEqual([]);
    expect(state.errors).toEqual([]);
  });
}

test('Seat: section history retains unsent quiz answers at every viewport', async ({ page }) => {
  const state = await fixture(page, 'seat', 1);
  await page.goto('/#/learning?view=assignments');
  const quiz = page.getByRole('button', { name: /Проверка знаний/ });
  const answer = page.getByRole('radio', { name: 'Напряжение', exact: true });
  await quiz.click();
  await answer.check();
  const nav = page.getByRole('navigation', { name: 'Разделы моего обучения' });
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 960 });
    await nav.getByRole('link', { name: 'Результаты', exact: true }).click();
    await expect(nav.getByRole('link', { name: 'Результаты', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.goBack();
    await expect(nav.getByRole('link', { name: 'Задания', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await quiz.click();
    await expect(answer).toBeChecked();
    await page.goForward();
    await expect(nav.getByRole('link', { name: 'Результаты', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.goBack();
    await quiz.click();
    await expect(answer).toBeChecked();
  }
  expect(
    state.writes.filter(
      (path) => !path.startsWith('/api/analytics/') && !path.startsWith('/api/diagnostics/'),
    ),
  ).toEqual([]);
  expect(state.errors).toEqual([]);
});

for (const nextSeat of ['seat-1', 'seat-2']) {
  test(`Seat: logout clears the quiz draft before ${nextSeat} signs in`, async ({ page }) => {
    const state = await fixture(page, 'seat', 1);
    await page.goto('/#/learning?view=assignments');
    const quiz = page.getByRole('button', { name: /Проверка знаний/ });
    const answer = page.getByRole('radio', { name: 'Напряжение', exact: true });
    await quiz.click();
    await answer.check();
    await expect(answer).toBeChecked();
    await openAccountMenu(page);
    await accountMenu(page).getByRole('button', { name: 'Выход', exact: true }).click();
    await expect(page.locator('.learning-workspace')).toHaveCount(0);
    expect(state.signedIn).toBe(false);
    state.studentSession = {
      ...seat,
      student: { ...seat.student, seatId: nextSeat },
      expiresAt: '2099-02-01T00:00:00Z',
    };
    // Keep the same document: a reload would conceal an in-memory draft leak.
    await page.evaluate(() => {
      window.location.hash = '#/join-class?code=ABCDEF234';
    });
    await page.getByLabel('Код ученика', { exact: true }).fill('B123');
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await openPortalSection(page, 'Моё обучение');
    await page
      .getByRole('navigation', { name: 'Разделы моего обучения' })
      .getByRole('link', { name: 'Задания', exact: true })
      .click();
    await quiz.click();
    await expect(answer).not.toBeChecked();
    expect(state.studentSession.student.seatId).toBe(nextSeat);
    expect(
      state.writes.filter(
        (path) => !path.startsWith('/api/analytics/') && !path.startsWith('/api/diagnostics/'),
      ),
    ).toEqual(['/api/class-join/logout', '/api/class-join/resolve', '/api/class-join/studentseat']);
    expect(state.errors).toEqual([]);
  });
}

test('Seat: existing quiz interaction and submit stay available', async ({ page }) => {
  const state = await fixture(page, 'seat', 1);
  await page.goto('/#/learning?view=assignments');
  await page.getByRole('button', { name: /Проверка знаний/ }).click();
  await page.getByRole('radio', { name: 'Напряжение', exact: true }).check();
  expect(
    await page
      .getByRole('radio', { name: 'Напряжение', exact: true })
      .evaluate((input) => input.getBoundingClientRect().width),
  ).toBeLessThanOrEqual(20);
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 960 });
    await layout(page);
    await page.screenshot({ path: `${evidence}/seat-open-quiz-${width}.png`, fullPage: true });
  }
  await page.getByRole('button', { name: 'Завершить и проверить', exact: true }).click();
  await expect(page.getByText('Тест пройден · 100%', { exact: true })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Напряжение', exact: true })).toBeChecked();
  const nav = page.getByRole('navigation', { name: 'Разделы моего обучения' });
  await nav.getByRole('link', { name: 'Результаты', exact: true }).click();
  await page.goBack();
  await page.getByRole('button', { name: /Проверка знаний/ }).click();
  await expect(page.getByRole('radio', { name: 'Напряжение', exact: true })).not.toBeChecked();
  expect(state.writes).toContain('/api/class-join/me/quizzes/quiz-1/submit');
  expect(state.errors).toEqual([]);
});

test('Account: class join and class-scoped awards stay embedded', async ({ page }) => {
  const state = await fixture(page, 'account', 1);
  await page.goto('/#/learning?joinRequest=request');
  await page.getByLabel('Код класса', { exact: true }).fill('ABC DEF 234');
  await page.getByRole('button', { name: 'Войти в класс', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Заявка в класс' })).toBeVisible();
  expect(state.joins).toBe(1);
  await page.getByRole('button', { name: 'Мой рейтинг и заслуги', exact: true }).first().click();
  await expect(page.getByRole('region', { name: 'Мои показатели' })).toBeVisible();
  await expect(page.getByText('За исследование', { exact: true })).toBeVisible();
  expect(state.reads).toContain('/api/classrooms/class-1/participants/seat-1/profile');
  expect(state.reads).not.toContain('/api/class-join/participants/me');
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 960 });
    await layout(page);
    await page.screenshot({ path: `${evidence}/account-open-awards-${width}.png`, fullPage: true });
  }
  expect(state.errors).toEqual([]);
});

for (const identity of ['account', 'seat'] as const) {
  test(
    'P0 real Chromium: bounded responsive peers and private Account/Seat rating (' + identity + ')',
    async ({ page }) => {
      const state = await fixture(page, identity, 1);
      const groupId = '88888888-8888-4888-8888-888888888888';
      const groupTitle =
        'Исследовательская учебная группа с достаточно длинным названием для проверки переносов текста';
      const peers = Array.from({ length: 24 }, (_, index) => ({
        peerKey: 'anonymous-' + index,
        isSelf: false,
        avatarSrc: '/assets/avatars/default/avatar-09.webp',
        avatarTicket: null,
        rank: index + 1,
        score: 100 - index,
      }));
      const counter = { availability: 'available', value: 0 } as const;
      const coverage = {
        everPublishedWorks: {
          basis: 'confirmed_publication_revisions',
          completeness: 'complete',
          knownSince: null,
          limitations: [],
        },
        currentLikes: {
          basis: 'current_publication_likes',
          completeness: 'complete',
          knownSince: null,
          limitations: [],
        },
        createdCopies: {
          basis: 'durable_publication_copy_receipts',
          completeness: 'complete',
          knownSince: null,
          limitations: [],
        },
        activePublicWorks: {
          basis: 'current_catalog_visibility',
          completeness: 'complete',
          knownSince: null,
          limitations: [],
        },
      };
      const summary = {
        scope:
          identity === 'account'
            ? { kind: 'account', accountId: person.id }
            : { kind: 'seat', seatId: seat.student.seatId, classroomId: seat.classroom.id },
        asOf: '2026-11-16T12:00:00Z',
        availability: 'available',
        metrics: {
          everPublishedWorks: { availability: 'available', value: 7 },
          currentLikes: { availability: 'available', value: 2 },
          createdCopies: { availability: 'available', value: 5 },
          activePublicWorks: counter,
        },
        coverage,
        personalRating: { availability: 'not_enabled', value: null },
        groups: {
          availability: 'available',
          hasMore: false,
          nextCursor: null,
          items: [
            {
              groupId,
              title: groupTitle,
              periodDays: 30,
              own: { availability: 'available', rank: 101, score: 68.25 },
            },
          ],
        },
      };
      const ratingReads: Array<{ view: string; limit: number; path: string }> = [];
      await page.route('**/api/**', (route) => {
        const url = new URL(route.request().url());
        const path = url.pathname;
        if (
          path ===
          (identity === 'account' ? '/api/progress/summary' : '/api/class-join/progress/summary')
        ) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(summary),
          });
        }
        const expected =
          identity === 'account' ? '/api/progress/groups/' : '/api/class-join/progress/groups/';
        if (path === expected + groupId + '/rating') {
          const view = url.searchParams.get('view') ?? 'preview';
          const limit = view === 'all' ? 20 : Number(url.searchParams.get('limit') ?? 5);
          if (!(limit >= 1 && limit <= 20))
            return route.fulfill({
              status: 400,
              contentType: 'application/json',
              body: '{"error":{"code":"validation_error"}}',
            });
          const cursor = url.searchParams.get('cursor');
          const selected =
            view === 'all'
              ? cursor
                ? peers.slice(20)
                : peers.slice(0, 20)
              : peers.slice(0, limit);
          ratingReads.push({ view, limit, path });
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              groupId,
              periodDays: 30,
              version: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              asOf: '2026-11-16T12:00:00Z',
              own: { availability: 'available', score: 68.25, rank: 101, isSelf: true },
              peers: selected,
              hasMore: view === 'all' && cursor === null,
              nextCursor: view === 'all' && cursor === null ? 'next-page' : null,
            }),
          });
        }
        return route.fallback();
      });
      for (const width of [1440, 1024, 390, 320]) {
        await page.setViewportSize({ width, height: 960 });
        await page.goto('/#/learning');
        const group = page.getByTestId('own-progress-group');
        await expect(group).toBeVisible();
        await expect(group.getByTestId('own-progress-rank')).toHaveText('101');
        await expect(group.getByTestId('own-progress-score')).toHaveText('68,25');
        await expect(group.locator('.personal-progress-group-avatar')).toHaveCount(0);
        await expect(page.locator('.personal-progress-hero')).toHaveCount(0);
        const body = group.locator('.personal-progress-group-body');
        const layout = await body.evaluate((node) => {
          const style = getComputedStyle(node);
          const own = node.querySelector<HTMLElement>('.personal-progress-self-compact')!;
          const width = node.getBoundingClientRect().width;
          const ownWidth = own.getBoundingClientRect().width;
          const peerWidth = Number.parseFloat(style.getPropertyValue('--rating-peer-slot')) || 74;
          const gap = Number.parseFloat(style.columnGap) || 8;
          const peerGap = Number.parseFloat(style.getPropertyValue('--rating-peer-gap')) || 5;
          const rem = width - ownWidth - gap * 2 - 1;
          const expected =
            rem < peerWidth ? 0 : Math.min(20, Math.floor((rem + peerGap) / (peerWidth + peerGap)));
          return { width, ownWidth, peerWidth, gap, peerGap, expected };
        });
        await expect
          .poll(async () => group.locator('.personal-progress-peer').count())
          .toBe(layout.expected);
        if (width === 1440) expect(layout.expected).toBeGreaterThan(5);
        const dom = await group
          .locator('.personal-progress-peers')
          .evaluate((element) => element.outerHTML);
        expect(dom).not.toMatch(
          /seatId|displayName|studentCode|lastActiveAt|teacherRoster|privateEmail/i,
        );
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        ).toBe(true);
        const strip = page.getByTestId('profile-metric-strip');
        await expect(strip).toBeAttached();
        await expect(
          strip.locator('[data-testid="progress-everPublishedWorks"] .portal-sidebar-metric-value'),
        ).toHaveText('7');
        await page.screenshot({
          path: evidence + '/p0-group-' + identity + '-' + width + '.png',
          fullPage: true,
        });
      }
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.goto('/#/learning');
      const group = page.getByTestId('own-progress-group');
      await expect(group).toBeVisible();
      await group.getByRole('button', { name: 'Все', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: /Рейтинг группы/ });
      await expect(dialog).toBeVisible();
      await expect(
        dialog.locator('.personal-progress-rating-items .personal-progress-peer'),
      ).toHaveCount(20);
      await dialog.getByRole('button', { name: 'Показать ещё' }).click();
      await expect(
        dialog.locator('.personal-progress-rating-items .personal-progress-peer'),
      ).toHaveCount(24);
      await dialog.getByRole('button', { name: 'Закрыть' }).click();
      await expect(dialog).toHaveCount(0);
      await page.evaluate(() => {
        document.documentElement.style.zoom = '2';
      });
      await expect
        .poll(async () =>
          group.locator('.personal-progress-group-body').evaluate((node) => {
            const area = node.getBoundingClientRect();
            const peers = [...node.querySelectorAll<HTMLElement>('.personal-progress-peer')];
            return peers.every((peer) => peer.getBoundingClientRect().right <= area.right + 1);
          }),
        )
        .toBe(true);
      await page.screenshot({
        path: evidence + '/p0-group-' + identity + '-zoom-200.png',
        fullPage: true,
      });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true);
      expect(ratingReads.some((read) => read.view === 'preview' && read.limit > 5)).toBe(true);
      expect(ratingReads.every((read) => read.limit >= 1 && read.limit <= 20)).toBe(true);
      expect(state.errors).toEqual([]);
      if (identity === 'account') {
        expect(
          state.reads.some((path) => path.startsWith('/api/class-join/progress/groups/')),
        ).toBe(false);
      } else {
        expect(state.reads.some((path) => path.startsWith('/api/progress/groups/'))).toBe(false);
      }
    },
  );
}

test('P0 sidebar metrics refresh when Home is revisited after publishing elsewhere', async ({
  page,
}) => {
  await fixture(page, 'account', 1);
  let published = 0;
  let reads = 0;
  await page.route('**/api/progress/summary*', (route) => {
    reads += 1;
    const coverage = {
      everPublishedWorks: {
        basis: 'confirmed_publication_revisions',
        completeness: 'complete',
        knownSince: null,
        limitations: [],
      },
      currentLikes: {
        basis: 'current_publication_likes',
        completeness: 'complete',
        knownSince: null,
        limitations: [],
      },
      createdCopies: {
        basis: 'durable_publication_copy_receipts',
        completeness: 'complete',
        knownSince: null,
        limitations: [],
      },
      activePublicWorks: {
        basis: 'current_catalog_visibility',
        completeness: 'complete',
        knownSince: null,
        limitations: [],
      },
    };
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        scope: { kind: 'account', accountId: person.id },
        asOf: '2026-11-16T12:00:00Z',
        availability: 'available',
        metrics: {
          everPublishedWorks: { availability: 'available', value: published },
          currentLikes: { availability: 'available', value: 0 },
          createdCopies: { availability: 'available', value: 0 },
          activePublicWorks: { availability: 'available', value: published },
        },
        coverage,
        personalRating: { availability: 'not_enabled', value: null },
        groups: { availability: 'available', items: [], hasMore: false, nextCursor: null },
      }),
    });
  });
  await page.goto('/#/home');
  const publicationCount = page.getByTestId('profile-full-everPublishedWorks').locator('span');
  await expect(page.locator('.portal-sidebar-metric-slot')).toHaveAttribute('data-state', 'empty');
  await expect(page.getByTestId('profile-metric-strip')).toHaveCount(0);
  const before = reads;
  published = 2;
  await openPortalSection(page, 'Мои проекты');
  await openPortalSection(page, 'Главная');
  await expect(publicationCount).toHaveText('2');
  // Sidebar and Home are independent consumers; one real invalidation refreshes
  // the shared summary once, not once per component.
  expect(reads).toBe(before + 1);
  await expect(page.getByTestId('personal-progress')).toHaveCount(0);
});

for (const identity of ['account', 'seat'] as const) {
  test(
    'P0 mobile drawer centers the avatar before publishing (' + identity + ')',
    async ({ page }) => {
      await fixture(page, identity, 0);
      await page.setViewportSize({ width: 320, height: 900 });
      await page.goto('/#/learning');
      await page.locator('.portal-menu-toggle').click();
      const sidebar = page.locator('#portal-sidebar');
      await expect(sidebar).toHaveClass(/mobile-open/);
      const avatar = sidebar.locator('.portal-sidebar-avatar');
      const bounds = await avatar.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return { width: box.width, height: box.height };
      });
      expect(bounds.width).toBeGreaterThanOrEqual(40);
      expect(bounds.width).toBeLessThanOrEqual(100);
      expect(Math.abs(bounds.width - bounds.height)).toBeLessThanOrEqual(1);
      await expect(sidebar.locator('.portal-sidebar-metric-slot')).toHaveAttribute(
        'data-state',
        'empty',
      );
      await expect(sidebar.getByTestId('profile-metric-strip')).toHaveCount(0);
      const offset = await avatar.evaluate((node) => {
        const area = node.closest('.portal-sidebar-profile')!.getBoundingClientRect();
        const image = node.getBoundingClientRect();
        return Math.abs(area.left + area.width / 2 - image.left - image.width / 2);
      });
      expect(offset).toBeLessThanOrEqual(1);
      const boundary = await sidebar.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return { left: box.left, right: box.right, viewport: innerWidth };
      });
      expect(boundary.left).toBeGreaterThanOrEqual(-1);
      expect(boundary.right).toBeLessThanOrEqual(boundary.viewport + 1);
      await page.screenshot({
        path: evidence + '/p0-mobile-sidebar-' + identity + '-320.png',
        fullPage: true,
      });
      await sidebar.locator('.portal-menu-close').click();
      await expect(sidebar).not.toHaveClass(/mobile-open/);
    },
  );
}

for (const profile of ['seat', 'account'] as const) {
  test(`${profile}: mobile lesson contents open the exact revision and retain the next lesson on reload`, async ({
    page,
  }) => {
    const state = await fixture(page, profile, 2);
    const lessons = state.courses[1].sections[0].lessons;
    const current = lessons[0];
    lessons.push({
      ...current,
      id: 'second',
      title: 'Разбор схемы',
      content: 'Сравните два варианта.',
    });
    Object.assign(current, {
      title: 'Световой датчик',
      blocks: [
        {
          id: 'practice',
          type: 'activity',
          learningActivityVersionId: 'pinned',
        },
      ],
      activityOccurrences: [
        {
          blockId: 'practice',
          classroomAssignmentId: 'returned',
          activityRunId: 'attempt-run',
          learningActivityVersionId: 'pinned',
          requirement: 'required',
          title: 'Изменить сопротивление',
          moduleKey: 'electronics',
          blocks: [],
          projectId: 'draft',
          submittedAt: null,
          canonicalState: { workflowState: 'changes_requested', flags: [], selectedResult: null },
        },
      ],
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#/learning');
    const priority = page.locator('.learning-next');
    await expect(priority).toContainText('Нужна доработка');
    const jump = priority.getByRole('link', { name: 'Исправить работу' });
    await expect(jump).toHaveAttribute(
      'href',
      '#/learning?courseRun=course-1&lesson=lesson-1&assignment=returned',
    );
    await jump.click();
    const player = page.getByTestId('seat-course-player');
    await expect(player.locator('[data-assignment-id="returned"]')).toBeFocused();
    const toggle = player.getByRole('button', { name: /Урок 1 из 2/ });
    const contents = player.getByRole('complementary', { name: 'Содержание курса' });
    await expect(contents).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await contents.getByRole('button', { name: /Разбор схемы/ }).click();
    await expect(contents).toBeHidden();
    await expect(player.locator('.seat-course-lesson h3')).toHaveText('Разбор схемы');
    await expect(page).toHaveURL(/courseRun=course-1&lesson=second$/);
    await page.reload();
    await expect(player.locator('.seat-course-lesson h3')).toHaveText('Разбор схемы');
    await layout(page);
    await expect(player.getByRole('button', { name: /Урок 2 из 2/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(
      state.writes.filter(
        (path) =>
          !path.endsWith('/study') &&
          !path.startsWith('/api/analytics/') &&
          !path.startsWith('/api/diagnostics/'),
      ),
    ).toEqual([]);
    expect(state.errors).toEqual([]);
  });
}
