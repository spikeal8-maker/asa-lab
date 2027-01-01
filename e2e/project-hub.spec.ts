import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Project } from '../apps/web/src/api';
import { collectBrowserFailures } from './browser-failures';
import { openPortalSection } from './portal-navigation';

const EVIDENCE_DIR =
  process.env['ASA_OWNER_EVIDENCE_DIR'] ?? 'e2e/artifacts/owner-preview/home-workspace/lifecycle';

/**
 * Reveals a card's actions and opens its menu. The menu is a <details>, and
 * clicking the summary of an open one closes it, so opening is conditional.
 */
async function openCardMenu(card: Locator): Promise<void> {
  await card.hover();
  const menu = card.locator('details');
  if (!(await menu.evaluate((element) => (element as HTMLDetailsElement).open))) {
    await menu.locator('> summary').click();
  }
  await expect(menu).toHaveAttribute('open', '');
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(dimensions.document).toBeLessThanOrEqual(dimensions.viewport);
}

test('project hub supports duplicate, archive, trash and restore journeys', async ({ page }) => {
  test.setTimeout(180_000);
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const failures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
  const unique = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/');
  await page.locator('.public-home-header-actions .public-home-button-primary').click();
  await page.getByLabel('Email').fill(`project_${unique}@r3b-e2e.test`);
  await page.getByLabel('Отображаемое имя', { exact: true }).fill('Анна Проектова');
  await page.getByLabel('Дата рождения').fill('1993-04-18');
  await page.getByLabel('Пароль').fill(`Safe-${unique}-Password`);
  const botCheck = page.getByRole('checkbox', { name: 'Я не робот' });
  if (await botCheck.isVisible()) await botCheck.press('Space');
  await page.getByRole('button', { name: 'Создать аккаунт' }).click();
  await expect(page).toHaveURL(/#\/home$/);

  await page.locator('.portal-header .portal-quick-create > summary').click();
  await expect(page.locator('.portal-header .portal-create-options strong')).toHaveText([
    '3D модель',
    'Электрическая цепь',
    'Программа Scratch',
    'Робототехника',
  ]);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Escape');

  const response = await page.context().request.post('/api/projects', {
    headers: { origin: new URL(page.url()).origin, 'idempotency-key': `hub-${unique}` },
    data: {
      scope: 'personal',
      classroomId: null,
      module: 'electronics',
      title: 'Умный светильник',
    },
  });
  expect(response.status()).toBe(201);

  await openPortalSection(page, 'Проекты');
  await expect(page).toHaveURL(/#\/projects$/);
  const original = page.getByTestId('project-card').filter({
    has: page.getByRole('heading', { name: 'Умный светильник', exact: true }),
  });
  await expect(original).toBeVisible();
  // The card actions live over the picture and appear on hover, as they do for a learner.
  await openCardMenu(original);
  await original.getByRole('button', { name: 'Дублировать' }).click();
  await expect(page.getByText('Умный светильник — копия', { exact: true })).toBeVisible();

  // The list re-rendered around the new copy, so the menu has to be reopened.
  await openCardMenu(original);
  await original.getByRole('button', { name: 'Архивировать' }).click();
  await expect(original).toHaveCount(0);
  await page.getByRole('button', { name: 'Архив' }).click();
  const archived = page.getByTestId('project-card').filter({
    has: page.getByRole('heading', { name: 'Умный светильник', exact: true }),
  });
  await expect(archived).toBeVisible();
  await archived.hover();
  await archived.getByRole('button', { name: 'Восстановить' }).click();
  await expect(archived).toHaveCount(0);

  // Archive and trash are toggles: pressing the active one returns to the workshop.
  await page.getByRole('button', { name: 'Архив' }).click();
  const copy = page.getByTestId('project-card').filter({
    has: page.getByRole('heading', { name: 'Умный светильник — копия', exact: true }),
  });
  await openCardMenu(copy);
  await copy.getByRole('button', { name: 'В корзину' }).click();
  await expect(copy).toHaveCount(0);
  await page.getByRole('button', { name: 'Корзина' }).click();
  await expect(page.getByText('Умный светильник — копия', { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.getByRole('button', { name: 'Корзина' }).click();
  await expect(page.getByText('Умный светильник', { exact: true })).toBeVisible();
  const suggestion = await page.request.get(
    '/api/projects/title-suggestion?scope=personal&module=electronics',
  );
  expect((await suggestion.json()).title).toBe('Электрическая цепь 3');
  await page.screenshot({ path: `${EVIDENCE_DIR}/01-project-hub-desktop.png`, fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: `${EVIDENCE_DIR}/02-project-hub-mobile.png`, fullPage: true });

  failures.assertEmpty();

  // The account and lifecycle above use the live API. Keep layout-only fixtures on a separate page.
  await test.step('mixed cards keep the same preview and action alignment', async () => {
    const library = await page.context().newPage();
    try {
      await checkMixedCards(library, (await response.json()).project);
    } finally {
      await library.close();
    }
  });
});

async function checkMixedCards(page: Page, original: Project) {
  const failures = collectBrowserFailures(page);
  const longTitle = 'Измерение напряжения ' + 'Сверхдлинноеназвание'.repeat(7);
  const items: Project[] = [
    original,
    { ...original, id: 'published', title: longTitle, isPublished: true },
    {
      ...original,
      id: 'copy',
      title: 'Копия',
      copiedFrom: {
        projectId: original.id,
        author: 'Александра Константинопольская',
        title: longTitle,
        at: original.createdAt,
      },
    },
    {
      ...original,
      id: 'assignment',
      title: 'Лабораторная работа',
      isLearningWork: true,
      learningWork: {
        classroomTitle: '8 Б',
        courseTitle: 'Электроника',
        lessonTitle: 'Напряжение',
        taskTitle: longTitle,
        workflowState: 'completed',
        collectionState: 'completed',
        allowedActions: {
          open: true,
          continue: false,
          submit: false,
          changeGenericProjectStatus: false,
          duplicate: false,
          editProperties: false,
          moveToLearningArchive: true,
          restoreFromLearningArchive: false,
          createPersonalCopy: false,
          publishOriginal: false,
        },
      },
    },
  ];
  await page.route('**/api/projects?*', (route) =>
    route.fulfill({ json: { items, nextCursor: null } }),
  );
  const assignment = {
    badge: 'excellent',
    comment: 'Верное решение',
    updatedAt: original.updatedAt,
    author: 'Педагог',
  };
  await page.route('**/api/projects/feedback', (route) =>
    route.fulfill({ json: { items: { assignment } } }),
  );
  await page.goto('/#/projects');
  const cards = page.getByTestId('personal-project-grid').locator('.project-card');
  await expect(cards.locator('.project-card-kind')).toHaveText([
    'Личный',
    'Опубликован',
    'Личный',
    'Учебная работа',
  ]);
  await expect(cards.getByRole('heading', { name: longTitle, exact: true })).toBeVisible();
  await expect(cards.getByRole('button', { name: 'Отлично' })).toBeVisible();
  await expect(cards.locator('.project-card-context')).toHaveText([
    'Копия · Александра Константинопольская',
    `Задание · ${longTitle}`,
  ]);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const metrics = await cards.evaluateAll((elements) =>
      elements.map((card) => {
        const box = card.getBoundingClientRect();
        const bounds = (selector: string) => card.querySelector(selector)!.getBoundingClientRect();
        const frame = bounds('.project-card-frame');
        const badge = card.querySelector('.project-card-kind')!;
        return {
          plain:
            !badge.querySelector('svg') &&
            getComputedStyle(badge).backgroundColor === 'rgba(0, 0, 0, 0)',
          geometry: {
            width: box.width,
            height: box.height,
            frameHeight: frame.height,
            frameOffset: frame.top - box.top,
            summaryOffset: bounds('.project-card-summary').top - box.top,
            actionOffset: bounds('.project-card-primary').top - box.top,
          },
        };
      }),
    );
    expect(metrics).toHaveLength(items.length);
    for (const { plain, geometry } of metrics) {
      expect(plain).toBe(true);
      expect(geometry.frameHeight).toBeGreaterThan(32);
      for (const key of Object.keys(geometry) as (keyof typeof geometry)[]) {
        expect(
          Math.abs(geometry[key] - metrics[0]!.geometry[key]),
          `${key} at ${width}px`,
        ).toBeLessThan(2);
      }
    }
    await expectNoHorizontalOverflow(page);
  }
  failures.assertEmpty();
}
