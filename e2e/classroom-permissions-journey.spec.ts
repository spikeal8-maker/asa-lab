import { randomUUID } from 'node:crypto';
import {
  expect,
  test,
  type APIResponse,
  type Browser,
  type Locator,
  type Page,
} from '@playwright/test';
import { createEmptyThreeDDocument, createThreeDNode } from '../contexts/three-d/domain/document';
import { registerAccountSetup } from './registration-setup';
import { e2eAdminPool } from './seed';

const pupil = 'Ученик разрешений';
const button = (parent: Page | Locator, name: string) =>
  parent.getByRole('button', { name, exact: true });
const header = (origin: string) => ({ origin, 'idempotency-key': randomUUID() });

async function checked(response: APIResponse, status = 200) {
  expect(response.status(), new URL(response.url()).pathname).toBe(status);
  return response.json();
}

// Observe the response to the actual click. A default value painted while a policy
// is loading must never stand in for a persisted setting.
async function clickAndWait(page: Page, control: Locator, path: string, method = 'PUT') {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => new URL(r.url()).pathname === path && r.request().method() === method,
    ),
    control.click(),
  ]);
  expect(response.ok(), path + ' · ' + response.status()).toBe(true);
  return response.json();
}

async function classroom(teacher: Page, browser: Browser, baseURL: string | undefined) {
  const origin = 'http://127.0.0.1:4612';
  const admin = new URL(process.env['TEST_DATABASE_URL']!);
  const app = new URL(process.env['APP_TEST_DATABASE_URL']!);
  if (
    baseURL !== origin ||
    !admin.pathname.endsWith('_test') ||
    app.pathname !== admin.pathname ||
    app.host !== admin.host
  )
    throw new Error('Isolated Access A test runtime required');
  const id = randomUUID().replaceAll('-', '');
  await checked(
    await registerAccountSetup(
      teacher.request,
      {
        headers: { origin },
        data: {
          email: 'class-' + id + '@admission.test',
          username: 'class_' + id.slice(0, 20),
          displayName: 'Педагог разрешений',
          password: 'Safe-' + id + '-Password',
          birthDate: '1990-04-12',
          country: 'RU',
        },
      },
      test.info(),
    ),
    201,
  );
  await checked(
    await teacher.request.post('/api/capabilities/educator/self-attest', {
      headers: { origin },
      data: {},
    }),
    201,
  );
  const created = await checked(
    await teacher.request.post('/api/classrooms', {
      headers: header(origin),
      data: { title: 'Класс разрешений', ageBand: 'mixed', topicKeys: [], safeModeDefault: true },
    }),
    201,
  );
  const classId = created.classroom.id as string;
  const path = '/api/classrooms/' + classId;
  const details = await checked(await teacher.request.get(path));
  const { student } = await checked(
    await teacher.request.post(path + '/seats', {
      headers: { origin },
      data: { displayLabel: pupil, safeMode: false },
    }),
    201,
  );
  const seatId = student.id as string;
  const learner = await browser.newPage({ baseURL: origin });
  teacher.setDefaultTimeout(15_000);
  learner.setDefaultTimeout(15_000);
  const settings = async () => {
    const target = origin + '/#/classrooms/' + classId;
    if (teacher.url() === target) await teacher.reload();
    else await teacher.goto(target);
    await button(teacher.getByRole('navigation', { name: 'Разделы класса' }), 'Настройки').click();
    await expect(teacher.getByRole('heading', { name: 'Настройки класса' })).toBeVisible();
  };
  const rating = async (score: number) => {
    const profile = await checked(await learner.request.get('/api/class-join/participants/me'));
    expect(profile.metrics).toMatchObject({ seatId, score });
  };
  const safety = async (on: boolean) => {
    const label = 'Безопасный режим для всех';
    const control = teacher.getByRole('checkbox', { name: label });
    await expect(control).toBeChecked({ checked: !on });
    await clickAndWait(
      teacher,
      teacher.getByText(label, { exact: true }),
      path + '/policies',
      'PATCH',
    );
    await settings();
    await expect(control).toBeChecked({ checked: on });
  };
  const individual = async (section: RegExp) => {
    await button(teacher.getByRole('navigation', { name: 'Разделы класса' }), 'Ученики').click();
    await teacher.locator('.classroom-student-name').filter({ hasText: pupil }).click();
    await button(teacher.getByRole('navigation', { name: 'Разделы профиля' }), 'Настройки').click();
    await teacher.getByRole('button', { name: section }).click();
  };
  try {
    await learner.goto('/#/join-class?code=' + encodeURIComponent(details.classroom.joinCode));
    await learner.getByLabel('Код ученика', { exact: true }).fill(student.studentCode);
    await clickAndWait(learner, button(learner, 'Войти'), '/api/class-join/studentseat', 'POST');
    await settings();
    // Five real projects over seven days give 100 points. Login count,
    // the clock and time spent in the editor cannot change these boundaries.
    const factors = teacher.getByRole('region', { name: 'Настройки рейтинга' });
    await factors.getByLabel('Период рейтинга').selectOption('7');
    await factors.getByLabel('Проекты', { exact: true }).check();
    for (const name of ['Дни со входом', 'Активные дни', 'Активное время', 'Оценки'])
      await factors.getByLabel(name, { exact: true }).uncheck();
    await clickAndWait(
      teacher,
      button(factors, 'Сохранить рейтинг'),
      path + '/participants/actions/settings',
      'POST',
    );
    await rating(0);
    return { origin, learner, settings, individual, safety, rating, classId, seatId };
  } catch (error) {
    await learner.close();
    throw error;
  }
}

// An ordinary saved 3D work and a real preview, usable for either the teacher's
// public example or a pupil's moderation request. Never insert scores directly.
async function work(page: Page, origin: string, title: string) {
  const created = await checked(
    await page.request.post('/api/projects', {
      headers: header(origin),
      data: { scope: 'personal', module: 'three-d', title },
    }),
    201,
  );
  const id = created.project.id as string;
  const path = '/api/projects/' + id;
  const saved = await checked(
    await page.request.put(path + '/draft', {
      headers: { origin },
      data: {
        document: {
          ...createEmptyThreeDDocument(),
          nodes: [createThreeDNode('box', 'practice-box')],
        },
        baseRevision: 1,
        mutationId: randomUUID(),
      },
    }),
  );
  const sourceRevision = saved.draft.revision as number;
  const imageDataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 240;
    const c = canvas.getContext('2d')!;
    c.fillStyle = '#e6f3ff';
    c.fillRect(0, 0, 400, 240);
    c.fillStyle = '#2464bd';
    c.fillRect(100, 60, 200, 120);
    return canvas.toDataURL('image/png');
  });
  await checked(
    await page.request.put(path + '/snapshot', {
      headers: { origin },
      data: { sourceRevision, imageDataUrl },
    }),
  );
  return { path, title, sourceRevision };
}

test('Project permissions follow the pupil’s live class rating and the class protection switch', async ({
  page: teacher,
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const { origin, learner, settings, individual, safety, rating, classId, seatId } =
    await classroom(teacher, browser, baseURL);
  const db = e2eAdminPool();
  let restore = false;
  try {
    // Match the acquisition fixture in public-projects.spec.ts and restore its switch.
    const previous = await db.query<{ enabled: boolean }>(
      'SELECT enabled FROM publication_acquisition_settings WHERE singleton_key',
    );
    expect(previous.rows).toHaveLength(1);
    if (!previous.rows[0]!.enabled) {
      await db.query(
        'UPDATE publication_acquisition_settings SET enabled=true WHERE singleton_key',
      );
      restore = true;
    }
    const example = await work(teacher, origin, 'Образец для класса');
    const { publication } = await checked(
      await teacher.request.post(example.path + '/publication', {
        headers: { origin },
        data: { license: 'public-domain' },
      }),
    );
    const { publicationId, revisionId } = publication;
    await checked(
      await teacher.request.post(example.path + '/publication/acquisition', {
        headers: { origin },
        data: { allowed: true, expectedVersion: 0, expectedRevisionId: revisionId },
      }),
    );
    const publicPath = '/api/public-projects/' + publicationId;
    const permissions = teacher.getByRole('group', { name: 'Проекты класса', exact: true });
    const publish = permissions.getByLabel('Публикация проектов', { exact: true });
    const download = 'Скачивание проектов';
    const comments = 'Комментарии под публикациями';
    const condition = (name: string) => permissions.getByLabel('Условие доступа · ' + name);
    const minimum = (name: string) => permissions.getByLabel('Минимальный рейтинг · ' + name);
    const save = async () => {
      await clickAndWait(
        teacher,
        button(permissions, 'Сохранить разрешения'),
        '/api/project-distribution/classrooms/' + classId + '/policy',
      );
      await settings();
    };
    const discussion = learner.getByTestId('publication-comments');
    const write = discussion.getByLabel('Ваш комментарий');
    const copy = button(learner, 'Добавить в мои проекты');
    const checkPage = async (canCopy: boolean, canComment: boolean) => {
      await learner.reload();
      if (canComment) await expect(write).toBeVisible();
      else {
        await expect(discussion).toContainText('настройкам вашего класса');
        await expect(write).toHaveCount(0);
        const result = await checked(
          await learner.request.post(publicPath + '/comments/commands', {
            headers: { origin },
            data: {
              action: 'create',
              revisionId,
              body: 'Проверка разрешения',
              mutationId: randomUUID(),
            },
          }),
          403,
        );
        expect(result.error.code).toBe('comments_forbidden');
      }
      if (canCopy) await expect(copy).toBeEnabled();
      else {
        await expect(
          learner.getByRole('button', {
            name: 'Добавить в мои проекты',
            exact: true,
            disabled: false,
          }),
        ).toHaveCount(0);
        const result = await checked(
          await learner.request.post(publicPath + '/copy', {
            headers: header(origin),
            data: { revisionId },
          }),
          403,
        );
        expect(result.error.code).toBe('copy_forbidden');
      }
    };
    await learner.goto('/#/public-projects/' + publicationId);
    await test.step('Default prohibitions, then persisted thresholds of 20 and 40', async () => {
      await checkPage(false, false);
      await publish.check();
      for (const [name, value] of [
        [download, 20],
        [comments, 40],
      ] as const) {
        await permissions.getByLabel(name, { exact: true }).check();
        await condition(name).selectOption('rating');
        await minimum(name).fill(String(value));
      }
      await save();
      await expect(publish).toBeChecked();
      await expect(minimum(download)).toHaveValue('20');
      await expect(minimum(comments)).toHaveValue('40');
      await checkPage(false, false);
    });
    const practice = await work(learner, origin, 'Моя учебная модель');
    const approval = practice.path + '/publication/approval';
    const deniedPublication = async () => {
      await checked(
        await learner.request.post(approval, {
          headers: header(origin),
          data: { sourceRevision: practice.sourceRevision, metadata: { title: practice.title } },
        }),
        403,
      );
    };
    await test.step('One work unlocks copying. The new copy unlocks comments at precisely 40', async () => {
      await rating(20);
      await deniedPublication();
      await checkPage(true, false);
      const target = await clickAndWait(learner, copy, publicPath + '/copy', 'POST');
      expect(target).toMatchObject({ created: true, moduleKey: 'three-d' });
      await expect(learner.getByRole('link', { name: 'Открыть мою копию' })).toBeVisible();
      await checked(await learner.request.get('/api/projects/' + target.projectId));
      await rating(40);
      await checkPage(true, true);
      const message = 'Спасибо за образец. Я сделал собственную копию.';
      await write.fill(message);
      await clickAndWait(
        learner,
        button(discussion, 'Отправить'),
        publicPath + '/comments/commands',
        'POST',
      );
      await learner.reload();
      await expect(discussion.getByTestId('publication-comment')).toContainText(message);
      console.log('Verified project rating 0 → 20 → 40, saved copy and persisted comment');
    });
    await test.step('Raising, removing and disabling both thresholds is effective after reload', async () => {
      for (const name of [download, comments]) await minimum(name).fill('100');
      await save();
      await checkPage(false, false);
      for (const name of [download, comments]) await condition(name).selectOption('always');
      await save();
      for (const name of [download, comments]) {
        await expect(condition(name)).toHaveValue('always');
        await expect(minimum(name)).toHaveCount(0);
      }
      await checkPage(true, true);
      await publish.uncheck();
      for (const name of [download, comments])
        await permissions.getByLabel(name, { exact: true }).uncheck();
      await save();
      await checkPage(false, false);
    });
    await test.step('Ordinary access restores copying and comments. Publishing still needs permission and review', async () => {
      await safety(false);
      await checkPage(true, true);
      await deniedPublication();
      await individual(/^Публикация и скачивание/);
      const seat = teacher.getByRole('group', { name: 'Проекты ученика', exact: true });
      for (const name of [download, comments])
        await seat.getByLabel(name, { exact: true }).selectOption('deny');
      await clickAndWait(
        teacher,
        button(seat, 'Сохранить разрешения'),
        '/api/project-distribution/classrooms/' + classId + '/seats/' + seatId,
      );
      await expect(button(seat, 'Сохранить разрешения')).toBeDisabled();
      await settings();
      await checkPage(false, false);
      await publish.check();
      await save();
      await expect(publish).toBeChecked();
      await learner.goto('/#/projects');
      const card = learner.getByTestId('project-card').filter({ hasText: practice.title });
      await card.hover();
      await card.locator('details > summary').click();
      await button(card, 'Публикация').click();
      const dialog = learner.getByRole('dialog', { name: 'Публикация проекта' });
      const request = await clickAndWait(
        learner,
        button(dialog, 'Отправить на одобрение'),
        approval,
        'POST',
      );
      expect(request.state).toBe('waiting_teacher');
      await expect(dialog).toContainText('Ожидает одобрения преподавателя класса.');
      expect((await checked(await learner.request.get(approval))).request.state).toBe(
        'waiting_teacher',
      );
      await checked(
        await learner.request.post(practice.path + '/publication', {
          headers: { origin },
          data: {},
        }),
        403,
      );
      console.log('Verified ordinary access, explicit publication ban and teacher review');
    });
  } finally {
    try {
      if (restore)
        await db.query(
          'UPDATE publication_acquisition_settings SET enabled=false WHERE singleton_key',
        );
    } finally {
      await Promise.all([db.end(), learner.close()]);
    }
  }
});

const games = {
  chess: 'Шахматы',
  checkers: 'Шашки',
  schulte: 'Таблица Шульте',
  memory: 'Запомни число',
} as const;
type Game = keyof typeof games;
const keys = Object.keys(games) as Game[];
type Rule = 'deny' | number;
const circles = ['classroom', 'school', 'platform'] as const;

test('Every game rechecks the pupil’s rating, opponent circle, nickname and individual exception', async ({
  page: teacher,
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const { origin, learner, settings, individual, safety, rating, classId, seatId } =
    await classroom(teacher, browser, baseURL);
  try {
    const panel = teacher.getByRole('group', { name: 'Игры в классе', exact: true });
    const saveRules = async () => {
      await clickAndWait(
        teacher,
        button(panel, 'Сохранить доступ'),
        '/api/games/classrooms/' + classId + '/policy',
      );
      await settings();
    };
    const mode = panel.getByLabel('Доступ к играм', { exact: true });
    const limits = async (rules: Record<Game, Rule>) => {
      const select = (key: Game) => panel.getByLabel(games[key], { exact: true });
      const cutoff = (key: Game) =>
        panel.getByLabel('Порог рейтинга для игры «' + games[key] + '»');
      for (const key of keys) {
        const rule = rules[key];
        await select(key).selectOption(rule === 'deny' ? 'deny' : 'rating_threshold');
        if (rule !== 'deny') await cutoff(key).fill(String(rule));
      }
      await saveRules();
      for (const key of keys) {
        const rule = rules[key];
        await expect(select(key)).toHaveValue(rule === 'deny' ? 'deny' : 'rating_threshold');
        if (rule !== 'deny') await expect(cutoff(key)).toHaveValue(String(rule));
      }
    };
    const network = async (scope: (typeof circles)[number] | null) => {
      const enabled = panel.getByLabel('Разрешить сетевую игру');
      const picker = panel.getByLabel('Круг соперников');
      await enabled.setChecked(scope !== null);
      if (scope) await picker.selectOption(scope);
      await clickAndWait(
        teacher,
        button(panel, 'Сохранить сетевой режим'),
        '/api/games/chess/policy/' + classId,
      );
      await settings();
      await expect(enabled).toBeChecked({ checked: scope !== null });
      if (scope) await expect(picker).toHaveValue(scope);
      else await expect(picker).toBeDisabled();
    };
    const catalog = async (
      score: number,
      expected: Record<Game, Rule> | 'allow' | 'seat_disabled',
    ) => {
      await rating(score);
      if (learner.url() === origin + '/#/games') await learner.reload();
      else await learner.goto('/#/games');
      const receipt = await checked(await learner.request.get('/api/games/access?game=all'));
      for (const key of keys) {
        const rule = typeof expected === 'string' ? expected : expected[key];
        const allowed = rule === 'allow' || (typeof rule === 'number' && score >= rule);
        const reason = allowed
          ? 'allowed'
          : rule === 'deny'
            ? 'class_disabled'
            : rule === 'seat_disabled'
              ? 'seat_disabled'
              : 'rating_below_threshold';
        expect(receipt[key], key).toEqual({
          granted: allowed,
          reason,
          threshold: typeof rule === 'number' ? rule : null,
        });
        const card = button(learner, (allowed ? 'Играть: ' : 'Сейчас недоступно: ') + games[key]);
        await expect(card).toBeVisible();
        await expect(card).toBeEnabled({ enabled: allowed });
        if (!allowed && typeof rule === 'number')
          await expect(card).toContainText('при рейтинге класса от ' + rule + '.');
        if (key === 'chess' || key === 'checkers') {
          const response = await learner.request.get('/api/projects?scope=personal&module=' + key);
          const data = await checked(response, allowed ? 200 : 403);
          if (!allowed) expect(data.error).toMatchObject({ code: 'games_access_denied', reason });
        } else if (!allowed) {
          await checked(
            await learner.request.post('/api/games/' + key + '/round', {
              headers: { origin },
              data: { scope: 'classroom' },
            }),
            403,
          );
        }
      }
    };
    const checkCircles = async (scopes: readonly string[]) => {
      for (const key of keys) {
        const path = '/api/games/' + key;
        const access = await checked(await learner.request.get(path + '/access'));
        expect(access, key).toMatchObject({ allowed: scopes.length > 0, scopes });
        if (key === 'chess' || key === 'checkers') {
          for (const scope of circles) {
            const response = await learner.request.post(path + '/lobby', {
              headers: { origin },
              data: { scope },
            });
            if (scopes.includes(scope))
              expect(await checked(response, 201)).toHaveProperty('players');
            else await checked(response, 403);
          }
        }
      }
    };
    const override = async (value: 'allow' | 'deny' | 'inherit') => {
      await individual(/^Игровые разрешения/);
      const group = teacher.getByRole('group', { name: 'Игры ученика', exact: true });
      const select = group.getByLabel('Индивидуальный доступ');
      await select.selectOption(value);
      await clickAndWait(
        teacher,
        button(group, 'Сохранить доступ'),
        '/api/games/classrooms/' + classId + '/seats/' + seatId,
      );
      await expect(button(group, 'Сохранить доступ')).toBeDisabled();
      await settings();
    };
    const names = panel.getByLabel('Разрешить ученикам выбирать игровой ник');
    const toggleNames = async (value: boolean) => {
      await expect(names).toBeEnabled();
      await expect(names).toBeChecked({ checked: !value });
      await clickAndWait(teacher, names, '/api/games/name-policy/' + classId);
      await settings();
      await expect(names).toBeChecked({ checked: value });
    };
    const nickname = '/api/games/profile/memory';
    const renameDenied = async () =>
      checked(
        await learner.request.put(nickname, { headers: { origin }, data: { nickname: 'Ученик' } }),
        403,
      );
    await test.step('At 20 points chess and memory unlock while checkers and Schulte remain closed', async () => {
      await network('classroom');
      const first = { chess: 20, checkers: 'deny', schulte: 'deny', memory: 20 } as const;
      await limits(first);
      await catalog(0, first);
      await work(learner, origin, 'Первая работа');
      await catalog(20, first);
      await button(learner, 'Играть: Запомни число').click();
      await clickAndWait(learner, button(learner, 'На рекорд'), '/api/games/memory/round', 'POST');
      await expect(learner.locator('.nm-show .nm-number')).toHaveText(/^\d{3}$/);
      await button(learner, '← Игры').click();
      await button(learner, 'Играть: Шахматы').click();
      await expect(button(learner, 'Играть с человеком')).toBeEnabled();
      console.log('Verified chess and memory at the 20-point boundary');
    });
    await test.step('Swap all four policies and cross the new threshold with a second work', async () => {
      const second = { chess: 'deny', checkers: 40, schulte: 40, memory: 'deny' } as const;
      await limits(second);
      await catalog(20, second);
      await work(learner, origin, 'Вторая работа');
      await catalog(40, second);
      await button(learner, 'Играть: Таблица Шульте').click();
      await clickAndWait(
        learner,
        button(learner, 'Начать игру'),
        '/api/games/schulte/round',
        'POST',
      );
      await expect(button(learner, 'Прервать попытку')).toBeVisible();
      await button(learner, '← Игры').click();
      await button(learner, 'Играть: Шашки').click();
      await expect(button(learner, 'Играть с человеком')).toBeEnabled();
      console.log('Verified checkers and Schulte at the 40-point boundary');
    });
    await test.step('The higher threshold wins. Enforce each opponent circle and the nickname permission', async () => {
      const at40 = { chess: 40, checkers: 40, schulte: 40, memory: 40 };
      await mode.selectOption('rating_threshold');
      const minimum = panel.getByLabel('Порог рейтинга для игр', { exact: true });
      await minimum.fill('40.5');
      await limits(at40);
      await catalog(40, { chess: 40.5, checkers: 40.5, schulte: 40.5, memory: 40.5 });
      await minimum.fill('30');
      await saveRules();
      await catalog(40, at40);
      await checkCircles(['classroom']);
      await renameDenied();
      await network('school');
      await checkCircles(['classroom', 'school']);
      await network('platform');
      await checkCircles(circles);
      await toggleNames(true);
      await learner.reload();
      await button(learner, 'Играть: Запомни число').click();
      await button(learner, 'Достижения').click();
      const picker = learner.getByLabel('Круг игроков', { exact: true });
      await expect(picker.locator('option')).toHaveText(['Класс', 'Школа', 'Платформа']);
      await picker.selectOption('classroom');
      await button(learner, 'Мой игровой профиль').click();
      await learner.getByLabel('Ник для этой игры').fill('Лисёнок');
      await clickAndWait(learner, button(learner, 'Сохранить ник'), nickname);
      const stats = await checked(
        await learner.request.get('/api/games/champions/memory?scope=classroom'),
      );
      expect(stats.self).toMatchObject({ alias: 'Лисёнок', custom: true });
      await toggleNames(false);
      await renameDenied();
      console.log('Verified all circles, 40.5-point common threshold and nickname revocation');
    });
    await test.step('Individual access overrides the class. Ordinary mode retains personal and network prohibitions', async () => {
      await mode.selectOption('deny');
      await saveRules();
      const denied = { chess: 'deny', checkers: 'deny', schulte: 'deny', memory: 'deny' } as const;
      await catalog(40, denied);
      await override('allow');
      await catalog(40, 'allow');
      await override('inherit');
      await catalog(40, denied);
      await network(null);
      await safety(false);
      await catalog(40, 'allow');
      await checkCircles([]);
      for (const protectedSeat of [true, false]) {
        await individual(/^Защита ученика/);
        const protection = teacher.getByLabel('Защита ученика в настройках: ' + pupil, {
          exact: true,
        });
        await expect(protection).toBeChecked({ checked: !protectedSeat });
        await clickAndWait(
          teacher,
          protection,
          '/api/classrooms/' + classId + '/seats/' + seatId,
          'PATCH',
        );
        await expect(protection).toBeChecked({ checked: protectedSeat });
        await settings();
        await catalog(40, protectedSeat ? denied : 'allow');
      }
      await override('deny');
      await catalog(40, 'seat_disabled');
      console.log(
        'Verified individual allowance, inheritance, ordinary access and individual denial',
      );
    });
  } finally {
    await learner.close();
  }
});

test('Private points survive reload, do not move an unpublished avatar and never leak to a Seat', async ({
  page: teacher,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(150_000);
  await teacher.setViewportSize({ width: 1440, height: 900 });
  const { origin, learner, seatId, classId } = await classroom(teacher, browser, baseURL);
  let reads = 0;
  teacher.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/progress/rating' && req.method() === 'POST') reads++;
  });
  const home = async (page: Page, expected: number) => {
    // A code login can already have mounted Home at the root URL. A hash-only
    // change then correctly reuses the loaded page and issues no new request.
    // Start from a fresh document, preserving cookies in this browser context.
    await page.goto('about:blank');
    const path = page === teacher ? '/api/progress/rating' : '/api/class-join/progress/rating';
    const response = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === path &&
        r.request().method() === 'POST' &&
        !r.request().failure(),
    );
    await page.goto(origin + '/#/home', { waitUntil: 'domcontentloaded' });
    const result = await response;
    expect(result.status(), path).toBe(200);
    const data = await result.json();
    expect(data.value).toBe(expected);
    if (page === learner)
      expect(data.scope).toEqual({ kind: 'seat', seatId, classroomId: classId });
    else expect(data.scope.kind).toBe('account');
    const button = page.getByTestId('personal-rating-trigger');
    if (expected) await expect(button).toContainText(String(expected));
    else await expect(button).toHaveCount(0);
  };
  const avatar = teacher.locator('.portal-sidebar-avatar');
  const center = () =>
    avatar.evaluate((element) => {
      const a = element.getBoundingClientRect();
      const box = element.parentElement!.getBoundingClientRect();
      return (a.left + a.right - box.left - box.right) / 2;
    });
  try {
    await home(teacher, 0);
    await expect(teacher.locator('.portal-sidebar-metric-slot[data-state="empty"]')).toHaveCount(1);
    await expect(teacher.getByTestId('profile-metric-strip')).toHaveCount(0);
    await expect(avatar).toBeVisible();
    expect(Math.abs(await center())).toBeLessThan(2);
    const project = await work(teacher, origin, 'Первая модель');
    await home(teacher, 10);
    await expect(teacher.locator('.portal-sidebar-metric-slot[data-state="empty"]')).toHaveCount(1);
    expect(Math.abs(await center())).toBeLessThan(2);
    await checked(
      await teacher.request.post(project.path + '/publication', {
        headers: { origin },
        data: { license: 'public-domain' },
      }),
    );
    await home(teacher, 30);
    await expect(teacher.getByTestId('profile-metric-strip')).toBeVisible();
    await expect.poll(center).toBeGreaterThan(5);
    await home(teacher, 30);
    const settledReads = reads;
    for (const width of [1440, 1024, 390, 320]) {
      await teacher.setViewportSize({ width, height: width < 500 ? 690 : 900 });
      expect(
        await teacher.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(1);
      const trigger = teacher.getByTestId('personal-rating-trigger');
      await trigger.click();
      const dialog = teacher.getByRole('dialog', { name: 'Личный рейтинг', exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('personal-rating-total')).toHaveText('30');
      await expect(dialog.getByTestId('rating-points-projects')).toHaveText('10');
      await expect(dialog.getByTestId('rating-points-publications')).toHaveText('20');
      await expect(dialog.getByTestId('personal-rating-history').locator('li')).toHaveCount(2);
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await teacher.screenshot({
        path: testInfo.outputPath('rating-' + width + '.png'),
        animations: 'disabled',
      });
      await teacher.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    expect(reads).toBe(settledReads);
    await home(learner, 0);
    await expect(learner.locator('.portal-sidebar-metric-slot[data-state="empty"]')).toHaveCount(1);
    await expect(learner.getByTestId('profile-metric-strip')).toHaveCount(0);
  } finally {
    await learner.close();
  }
});
