import { test, expect, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

// Exercise the built portal without a network or a running installation.
// Actual media conversion and reader/author permissions are covered separately.
const dist = resolve('apps/web/dist');
const photo = 'apps/web/public/guest-lab/breadboard.png';
const image = '21000000-0000-4000-8000-000000000001';
const video = '21000000-0000-4000-8000-000000000003';
const clip = 'e2e/fixtures/lesson-blue.mp4';
const exercise = '21000000-0000-4000-8000-000000000002';
const id = '31000000-0000-4000-8000-000000000001';
const profile = {
  id: '11000000-0000-4000-8000-000000000001',
  displayName: 'Наталья Морозова',
  email: 'author@example.test',
};
const space = {
  workspaceId: '41000000-0000-4000-8000-000000000001',
  kind: 'personal',
  role: 'owner',
  title: 'Личное пространство',
};
const byline = { date: '2026-12-05', authorName: profile.displayName, featured: false };
const news = {
  ...byline,
  kind: 'news',
  id: 'n',
  title: 'В мастерской появились новые инструменты',
  summary: 'Разбираемся, как работать с измерительными приборами.',
};
const article = {
  ...byline,
  kind: 'article',
  id: 'a',
  title: 'Как читать схемы',
  summary: 'Светодиоды, резисторы и кнопки в одной цепи.',
  circuit: true,
};
async function catalogue(page: Page, canNews: boolean, admin = false) {
  const access = {
    canWrite: true,
    canNews,
    articleThreshold: 10,
    rating: 20,
    canPublishArticle: true,
  };
  let current: Record<string, unknown> | undefined;
  let html: Buffer | undefined;
  const editor = { id, name: 'Павел Власов', username: 'pavel' };
  let threshold = 10,
    assigned = false;
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    if (url.origin !== 'http://127.0.0.1:4612') return route.abort();
    if (!path.startsWith('/api/')) {
      const file = resolve(dist, '.' + (path === '/' ? '/index.html' : decodeURIComponent(path)));
      if (!file.startsWith(dist + sep) || !existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    }
    const reply = (json: unknown) => route.fulfill({ json });
    if (path === '/api/learning/activities/interactive-frame/runner') {
      // Serve the production runner and its CSP verbatim. No scripts or frames
      // from the uploaded file run in the portal's own origin.
      const source = readFileSync('apps/api/src/learning-activities.controller.ts', 'utf8').split(
        "@Get('interactive-frame/runner')",
      )[1]!;
      const body = source.match(/<!doctype html>[\s\S]*?<\/html>/)?.[0];
      const csp = source.match(/"([^"]*sandbox allow-scripts; frame-ancestors [^"]*)"/)?.[1];
      if (!body || !csp) throw new Error('Missing interactive lesson runner');
      return route.fulfill({
        body,
        contentType: 'text/html; charset=utf-8',
        headers: { 'content-security-policy': csp, 'x-frame-options': 'SAMEORIGIN' },
      });
    }
    if (path === '/api/auth/me')
      return reply({
        authenticated: true,
        user: profile,
        account: profile,
        activeWorkspace: space,
        workspaces: [space],
        capabilities: [
          { capability: 'creator', state: 'verified' },
          ...(admin ? [{ capability: 'platform_admin', state: 'verified' }] : []),
        ],
        navigation: { classes: false, classroomManagement: false, contentAuthoring: false },
        timeZone: 'Europe/Moscow',
      });
    if (admin && path === '/api/admin/v1/me')
      return reply({
        administrator: true,
        principalId: id,
        accountId: profile.id,
        displayName: profile.displayName,
        activeWorkspaceId: space.workspaceId,
        scopes: [
          {
            kind: 'platform',
            id: null,
            title: 'Платформа',
            role: 'platform_admin',
            permissions: ['administration.open'],
          },
        ],
      });
    if (admin && path === '/api/knowledge-desk/desk')
      return reply({ ...access, admin: true, items: [] });
    if (admin && /^\/api\/knowledge-desk\/(settings|threshold|appoint|revoke)$/.test(path)) {
      if (path.endsWith('/threshold')) threshold = request.postDataJSON().threshold;
      if (path.endsWith('/appoint') || path.endsWith('/revoke')) {
        expect(request.postDataJSON()).toEqual({ id });
        assigned = path.endsWith('/appoint');
      }
      return reply({
        articleThreshold: threshold,
        editors: assigned ? [editor] : [],
        candidates: !assigned && url.searchParams.get('search') === 'Павел' ? [editor] : [],
      });
    }
    if (path === '/api/account/presentation')
      return reply({ motion: 'system', sidebar: 'expanded', revision: 0 });
    if (path === '/api/gallery/knowledge')
      return reply({
        items: [
          {
            id: 'course',
            ...byline,
            cover: image,
            title: 'Электроника с нуля',
            publishedAt: '2026-12-04',
            lessonCount: 10,
            summary: 'Соберите первую схему в симуляторе.',
            enrollmentOpen: true,
          },
        ],
        nextOffset: null,
      });
    if (path === '/api/gallery/knowledge/course') return reply({ sections: [] });
    if (path === '/api/knowledge-desk/feed') {
      const filter = url.searchParams.get('filter');
      return reply({
        ...access,
        items: [...(current?.state === 'published' ? [current] : []), article, news].filter(
          (v) => filter === 'all' || filter === v.kind,
        ),
      });
    }
    if (path === '/api/knowledge-desk/mine')
      return reply({ ...access, items: current ? [current] : [] });
    if (path === '/api/knowledge-desk/messages') return reply({ items: [] });
    if (path === '/api/knowledge-desk/own' || path === '/api/knowledge-desk/item')
      return reply(current);
    if (path === '/api/knowledge-desk/media/video') {
      expect(request.postDataBuffer()?.equals(readFileSync(clip))).toBe(true);
      return reply({ id: video });
    }
    if (path === '/api/knowledge-desk/media/' + video) {
      if (url.searchParams.get('rendition') === 'info')
        return reply({ qualities: [], state: 'ready' });
      return route.fulfill({ path: clip, contentType: 'video/mp4' });
    }
    if (path === '/api/knowledge-desk/media/image' || path === '/api/knowledge-desk/media/html') {
      expect(request.headers()['content-type']).toBe('application/vnd.asa.knowledge-media');
      if (path.endsWith('/html')) {
        html = request.postDataBuffer()!;
        return reply({ id: exercise });
      }
      expect(request.postDataBuffer()?.equals(readFileSync(photo))).toBe(true);
      return reply({ id: image });
    }
    if (path === '/api/knowledge-desk/media/' + image) return route.fulfill({ path: photo });
    if (path === '/api/knowledge-desk/media/' + exercise && html)
      return route.fulfill({ body: html, contentType: 'text/plain' });
    if (path === '/api/knowledge-desk/create') {
      const draft = request.postDataJSON();
      expect(draft.body).toContain('[[image:' + image + ']]');
      expect(draft.body).toContain('[[html:' + exercise + ']]');
      current = {
        ...draft,
        ...byline,
        id,
        cover: image,
        revision: 1,
        isAuthor: true,
        state: 'draft',
      };
      return reply({ id });
    }
    if (path === '/api/knowledge-desk/publish') {
      expect(request.postDataJSON()).toMatchObject({ id, revision: 1 });
      current = { ...current, state: 'published', revision: 2 };
      return reply({ id, revision: 2 });
    }
    return reply({});
  });
  await page.goto('http://127.0.0.1:4612/#/' + (admin ? 'admin/knowledge' : 'knowledge'));
}
async function fits(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(0);
}
test.use({
  serviceWorkers: 'block',
  ...(process.env['ASA_KNOWLEDGE_CHROME'] === 'true' ? { channel: 'chrome' } : {}),
});
test('personal author publishes illustrated article, opens interactive content and returns to publications', async ({
  page,
}, info) => {
  await catalogue(page, false);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const feed = page.locator('.knowledge-catalogue');
  await expect(feed.locator('.kt-card')).toHaveCount(3);
  await expect(feed.locator('img')).toHaveJSProperty('complete', true);
  await expect(button('Добавить новость')).toHaveCount(0);
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await fits(page);
    await page.screenshot({ path: info.outputPath('feed-' + width + '.png'), fullPage: true });
  }
  await button('Статьи').click();
  await expect(feed.locator('.kt-card')).toHaveCount(1);
  await button('Написать статью').click();
  await expect(page.getByText('Вставить статью о схемах ASA Lab')).toHaveCount(0);
  await page.getByLabel('Заголовок', { exact: true }).fill('Что такое макетная плата');
  await page.getByLabel('Краткое описание').fill('Смотрим на дорожки и собираем схему.');
  await page.locator('.kc-text').first().fill('Найдите дорожки питания по краям платы.');
  await page.getByLabel('Файл · Изображение').setInputFiles(photo);
  await page.getByLabel('Подпись к вложению').first().fill('Макетная плата');
  await page.getByLabel('Файл · HTML').setInputFiles({
    name: 'read.html',
    mimeType: 'text/html',
    buffer: Buffer.from('<!doctype html><button onclick="this.textContent=42">Ответ</button>'),
  });
  await expect(page.getByLabel('Подпись к вложению')).toHaveCount(2);
  for (const width of [320, 390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await fits(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath('editor-' + width + '.png'), fullPage: true });
  }
  await page.getByLabel('Файл · Видео').setInputFiles(clip);
  await expect(page.getByLabel('Подпись к вложению')).toHaveCount(3);
  await button('Предпросмотр').click();
  await expect(page.locator('.ke-preview .kt-card img')).toBeVisible();
  await expect(page.locator('.ke-preview article img')).toHaveCount(1);
  await expect(page.locator('.ke-preview article img')).toHaveAttribute('alt', 'Макетная плата');
  await page.screenshot({ path: info.outputPath('preview.png'), fullPage: true });
  await button('Сохранить черновик').click();
  await button('Опубликовать').click();
  await button('Подтвердить').click();
  await page.getByRole('link', { name: /Открыть публикацию/ }).click();
  await expect(page.getByRole('heading', { name: 'Что такое макетная плата' })).toBeVisible();
  const player = page.locator('.kd-story video');
  await expect(player).toHaveAttribute('src', '/api/knowledge-desk/media/' + video);
  const h264 = await player.evaluate((v: HTMLVideoElement) =>
    v.canPlayType('video/mp4; codecs="avc1.64001f"'),
  );
  if (process.env['ASA_KNOWLEDGE_CHROME'] === 'true') expect(h264).toBeTruthy();
  if (h264) {
    await player.evaluate(async (v: HTMLVideoElement) => {
      v.muted = true;
      await v.play();
    });
    await expect
      .poll(() => player.evaluate((v: HTMLVideoElement) => v.currentTime))
      .toBeGreaterThan(0);
  } else {
    await player.evaluate((v: HTMLVideoElement) => v.load());
    await expect(
      page.locator('.kd-story').getByText(/нужен браузер с поддержкой MP4/),
    ).toBeVisible();
  }
  await button('Запустить упражнение').click();
  const frame = page
    .frameLocator('iframe[title="Интерактивный HTML"]')
    .frameLocator('iframe[title="Упражнение"]');
  await frame.getByText('Ответ').click();
  await expect(frame.getByText('42')).toBeVisible();
  await page.getByRole('link', { name: /Все знания/ }).click();
  await expect(page.locator('.kd-list')).toBeVisible();
  await button('Все').first().click();
  await expect(feed.getByText('Что такое макетная плата')).toBeVisible();
});
test('appointed news editor has the same media tools', async ({ page }) => {
  await catalogue(page, true);
  await page.locator('.kn-tabs').getByText('Новости').click();
  await page.getByRole('button', { name: 'Добавить новость' }).click();
  const editor = page.getByRole('region', { name: 'Редактор публикации' });
  await expect(editor).toContainText('Новость');
  for (const label of ['Видео', 'Изображение', 'HTML', 'Таблица'])
    await expect(editor.getByRole('button', { name: label, exact: true })).toBeVisible();
  await fits(page);
});

test('administrator sets the article threshold and appoints and revokes news editors', async ({
  page,
}, info) => {
  await catalogue(page, true, true);
  const desk = page.getByRole('region', { name: 'Управление знаниями' });
  const button = (name: string) => desk.getByRole('button', { name, exact: true });
  await button('Права публикации').click();
  const threshold = desk.getByLabel('Минимальный общий рейтинг');
  await expect(threshold).toHaveValue('10');
  await threshold.fill('25');
  await button('Сохранить порог').click();
  await expect(desk.getByRole('status')).toContainText('Порог публикации сохранён');
  await desk.getByLabel('Найти редактора').fill('Павел');
  await button('Найти').click();
  await button('Назначить').click();
  await expect(desk.getByText('Павел Власов', { exact: false })).toBeVisible();
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await fits(page);
    await page.screenshot({ path: info.outputPath('admin-' + width + '.png'), fullPage: true });
  }
  await button('Отозвать права').click();
  await expect(desk.getByText('Новости пишут только администраторы.')).toBeVisible();
  await button('‹ К публикациям').click();
  await button('Добавить новость').click();
  await expect(desk.getByRole('button', { name: 'Изображение', exact: true })).toBeVisible();
  await fits(page);
});
