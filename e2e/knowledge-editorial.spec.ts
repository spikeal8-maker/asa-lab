import { test, expect, type Locator, type Page } from '@playwright/test';
import { electronicsStory } from '../apps/web/src/learning/electronics-story';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

// Exercise the built portal without a network or a running installation.
// Actual media conversion and reader/author permissions are covered separately.
const dist = resolve('apps/web/dist');
const photo = 'apps/web/public/guest-lab/breadboard.png';
const photo2 = 'apps/web/public/guest-lab/sensor.png';
const image2 = '21000000-0000-4000-8000-000000000004';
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
    viewerName: profile.displayName,
    requireCover: false,
    requireSummary: false,
    canNews,
    articleThreshold: 10,
    rating: 20,
    canPublishArticle: true,
  };
  const activity = new Map<string, { liked: boolean; body?: string; revision: number }>();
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
    if (
      admin &&
      /^\/api\/knowledge-desk\/(settings|threshold|appoint|revoke|requirements)$/.test(path)
    ) {
      if (path.endsWith('/requirements')) {
        expect(request.postDataJSON()).toEqual({ requireCover: true, requireSummary: true });
        Object.assign(access, request.postDataJSON());
      }
      if (path.endsWith('/threshold')) threshold = request.postDataJSON().threshold;
      if (path.endsWith('/appoint') || path.endsWith('/revoke')) {
        expect(request.postDataJSON()).toEqual({ id });
        assigned = path.endsWith('/appoint');
      }
      return reply({
        ...access,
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
    if (path.startsWith('/api/knowledge-desk/community/')) {
      const key = decodeURIComponent(path.split('/').at(-1)!);
      const totals = (id: string) => ({
        id,
        liked: !!activity.get(id)?.liked,
        likeCount: Number(!!activity.get(id)?.liked),
        commentCount: Number(!!activity.get(id)?.body),
      });
      if (key === 'counts')
        return reply({ items: url.searchParams.get('ids')!.split(',').map(totals) });
      if (key === 'reports') return reply({ items: [], nextBefore: null });
      const entry = activity.get(key) ?? { liked: false, revision: 0 };
      if (request.method() === 'POST') {
        const data = request.postDataJSON();
        if (data.action === 'like') entry.liked = data.liked;
        else {
          if (data.action === 'add') expect(data.mutationId).toBeTruthy();
          else expect(data.revision).toBe(entry.revision);
          entry.body = data.body;
          entry.revision++;
        }
        activity.set(key, entry);
      }
      const item = entry.body
        ? {
            ...byline,
            id: 'reply',
            body: entry.body,
            mine: true,
            canDelete: true,
            canReport: false,
            reported: false,
            revision: entry.revision,
            edited: entry.revision > 1,
          }
        : undefined;
      if (request.method() === 'POST') return reply({ ...totals(key), canLike: key !== id, item });
      return reply({
        ...totals(key),
        canComment: true,
        canLike: key !== id,
        items: item ? [item] : [],
        nextBefore: null,
        admin,
      });
    }
    if (path === '/api/gallery/knowledge/course')
      return reply({
        title: 'Электроника с нуля',
        summary: 'Соберите первую схему в симуляторе.',
        cover: image,
        versionId: 'v1',
        versionNumber: 1,
        publishedAt: '2026-12-04',
        pinnedItems: {},
        sections: [
          {
            id: 's',
            title: 'Простая цепь',
            position: 1,
            summary: null,
            lessons: [
              {
                id: 'theory',
                title: 'Замкнутый контур',
                kind: 'material',
                estimatedMinutes: 5,
                position: 1,
                content:
                  'Ток течёт только по замкнутой цепи. Найдите на схеме оба вывода источника и проследите путь тока через лампу.',
                blocks: [],
              },
              {
                id: 'practice',
                title: 'Подключите лампу',
                kind: 'assignment',
                estimatedMinutes: 10,
                position: 2,
                blocks: [],
              },
            ],
          },
        ],
        study: {
          canEnroll: true,
          enrolled: false,
          latestId: 'v1',
          latestNumber: 1,
          readableIds: ['theory'],
          readLessonIds: [],
          lastLessonId: null,
        },
      });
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
    if (path === '/api/knowledge-desk/item' && url.searchParams.get('id') === 'a') {
      return reply({ ...article, ...electronicsStory });
    }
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
      if (request.postDataBuffer()?.equals(readFileSync(photo2))) return reply({ id: image2 });
      expect(request.postDataBuffer()?.equals(readFileSync(photo))).toBe(true);
      return reply({ id: image });
    }
    if (path === '/api/knowledge-desk/media/' + image2) return route.fulfill({ path: photo2 });
    if (path === '/api/knowledge-desk/media/' + image) return route.fulfill({ path: photo });
    if (path === '/api/knowledge-desk/media/' + exercise && html)
      return route.fulfill({ body: html, contentType: 'text/plain' });
    if (path === '/api/knowledge-desk/create') {
      const draft = request.postDataJSON();
      expect(current).toBeUndefined();
      current = {
        ...draft,
        ...byline,
        id,
        cover: draft.cover ?? '',
        revision: 1,
        isAuthor: true,
        state: 'draft',
      };
      return reply({ id, revision: 1 });
    }
    if (path === '/api/knowledge-desk/edit') {
      const data = request.postDataJSON();
      expect(data).toMatchObject({ id, revision: current?.revision });
      const revision = Number(current?.revision) + 1;
      current = { ...current, ...data, revision };
      return reply({ id, revision });
    }
    if (path === '/api/knowledge-desk/publish') {
      expect(request.postDataJSON()).toMatchObject({ id, revision: current?.revision });
      const revision = Number(current?.revision) + 1;
      current = { ...current, state: 'published', revision };
      return reply({ id, revision });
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
const players = {
  vk: {
    link: '<iframe src="https://vkvideo.ru/video_ext.php?oid=-128&amp;id=1024&amp;hd=2" width="640" height="360" allowfullscreen></iframe>',
    src: 'https://vkvideo.ru/video_ext.php?oid=-128&id=1024',
    name: 'VK Видео',
  },
  rutube: {
    link: 'https://rutube.ru/video/' + 'a'.repeat(32) + '/',
    src: 'https://rutube.ru/play/embed/' + 'a'.repeat(32),
    name: 'RUTUBE',
  },
  youtube: {
    link: 'https://youtu.be/M7lc1UVf-VE?si=123',
    src: 'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE?playsinline=1',
    name: 'YouTube',
  },
};
type Provider = keyof typeof players;
const providers = Object.keys(players) as Provider[];

// Only the provider documents are fixtures. The application's real cross-origin
// frames load the exact canonical URLs. All other external requests stay blocked.
async function providerFrames(page: Page) {
  const requests: string[] = [];
  const movie = readFileSync(clip).toString('base64');
  for (const { src, name } of Object.values(players)) {
    await page.route(
      (url) => url.href === src,
      (route) => {
        requests.push(route.request().url());
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><meta name="viewport" content="width=device-width">
          <style>
            body{margin:0;background:#163653}video,button{position:absolute;width:100%;height:100%;border:0}
            button{background:#163653;color:white;font:600 16px system-ui;cursor:pointer}
          </style>
          <video playsinline muted loop></video>
          <button>▶ ${name}</button>
          <script>
            const player = document.querySelector('video');
            const play = document.querySelector('button');
            play.onclick = () => {
              if (player.canPlayType('video/mp4; codecs="avc1.64001f"')) {
                player.src = 'data:video/mp4;base64,${movie}';
              } else {
                // Chromium without H.264 still plays a real local video stream.
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                player.srcObject = canvas.captureStream(12);
                let i = 0;
                function paint() {
                  ctx.fillStyle = '#1768aa';
                  ctx.fillRect(0,0,300,150);
                  ctx.fillStyle = 'white';
                  ctx.fillRect(0,144,++i,6);
                  if (i < 300) requestAnimationFrame(paint);
                }
                paint();
              }
              player.play().then(() => { play.hidden = true; });
            };
          </script>`,
        });
      },
    );
  }
  return requests;
}

async function inlinePlayers(page: Page, scope: Locator, touch = false) {
  const url = page.url();
  const pages = page.context().pages().length;
  const expected: Provider[] = touch ? ['vk'] : providers;
  await expect(scope.locator('.kd-story-video iframe')).toHaveCount(expected.length);
  await expect(scope.locator('.kd-story-video a')).toHaveCount(0);
  await expect(scope.getByRole('button', { name: /Перезагрузить плеер/ })).toHaveCount(
    expected.length,
  );
  for (const provider of expected) {
    const frame = scope.locator(`.kd-story-video[data-provider="${provider}"] iframe`);
    await expect(frame).toHaveAttribute('src', players[provider].src);
    await expect(frame).toHaveAttribute('loading', 'lazy');
    await frame.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const inside = frame.contentFrame();
    const play = inside.getByRole('button', { name: '▶ ' + players[provider].name });
    await expect(play).toBeVisible();
    const size = await frame.evaluate((el) => ({
      width: el.clientWidth,
      height: el.clientHeight,
      available: el.closest('.kd-story-video')!.clientWidth,
    }));
    expect(size.width).toBeGreaterThanOrEqual(size.available * 0.9);
    expect(size.width).toBeGreaterThan(200);
    expect(Math.abs(size.height - Math.max(200, (size.width * 9) / 16))).toBeLessThan(3);
    if (touch) await play.tap();
    else await play.click();
    await expect(play).toBeHidden();
    await expect
      .poll(() => inside.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime))
      .toBeGreaterThan(0);
    await expect(page).toHaveURL(url);
    expect(page.context().pages()).toHaveLength(pages);
  }
  await fits(page);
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
  await page.locator('.kn-account').click();
  await expect(button('Мои публикации')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.kn-account')).toBeFocused();
  await page.locator('.kn-add').click();
  await expect(button('Добавить новость')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await button('Статьи').click();
  await expect(feed.locator('.kt-card')).toHaveCount(1);
  await page.locator('.kn-add').click();
  await button('Написать статью').click();
  await expect(page.getByText('Вставить статью о схемах ASA Lab')).toHaveCount(0);
  await page.getByLabel('Заголовок', { exact: true }).fill('Что такое макетная плата');
  await page.getByLabel('Краткое описание').fill('Смотрим на дорожки и собираем схему.');
  await page.locator('.kc-text').first().fill('Найдите дорожки питания по краям платы.');
  await page.locator('.kc-text').first().press('Control+a');
  await button('Врезка').click();
  await button('Совет').click();
  await page.getByLabel('Файл · Изображение').setInputFiles(photo);
  await page.getByLabel('Подпись к вложению').first().fill('Макетная плата');
  await page.getByLabel('Файл · HTML').setInputFiles({
    name: 'read.html',
    mimeType: 'text/html',
    buffer: Buffer.from(
      '<!doctype html><meta charset="utf-8"><style>#lamp{background:#ffbf31;border-radius:50%;width:30px;height:30px}</style><div id="lamp"></div><button onclick="this.textContent=42">Ответ</button><script>let n=0;function step(){document.querySelector("#lamp").style.transform="translateX("+(n++%120)+"px)";requestAnimationFrame(step)}step()</script>',
    ),
  });
  await expect(page.getByLabel('Подпись к вложению')).toHaveCount(2);
  for (const width of [320, 390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await fits(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    if (width <= 390) {
      await expect(page.locator('.kn-tabs')).toBeHidden();
      const bounds = await page.locator('.kc-text').first().boundingBox();
      expect(bounds?.y).toBeLessThan(430);
      expect(await page.locator('.kc-bar').evaluate((e) => e.clientHeight)).toBeLessThan(100);
    }
    await page.screenshot({ path: info.outputPath('editor-' + width + '.png'), fullPage: true });
  }
  await page.getByLabel('Файл · Видео').setInputFiles(clip);
  await expect(page.getByLabel('Подпись к вложению')).toHaveCount(3);
  await button('Предпросмотр').click();
  await expect(page.locator('.ke-preview article')).toBeVisible();
  await button('В ленте').click();
  await expect(page.locator('.ke-preview .kt-card img')).toBeVisible();
  await button('Статья').click();
  await expect(page.locator('.ke-preview article img')).toHaveCount(1);
  await expect(page.locator('.ke-preview article img')).toHaveAttribute('alt', 'Макетная плата');
  await expect(page.locator('.ke-preview .kd-callout')).toContainText('Найдите дорожки');
  await page.screenshot({ path: info.outputPath('preview.png'), fullPage: true });
  await runExercise(page);
  await button('Сохранить черновик').click();
  await expect(page.locator('.ke-status')).toContainText('Сохранено в');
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
  await expect(page.locator('.kd-callout')).toContainText('Найдите дорожки');
  await runExercise(page);
  await page.getByRole('link', { name: /Все знания/ }).click();
  await expect(page.locator('.kd-list')).toBeVisible();
  await button('Все').first().click();
  await expect(feed.getByText('Что такое макетная плата')).toBeVisible();
});
test('appointed news editor has the same media tools', async ({ page }) => {
  await catalogue(page, true);
  await page.locator('.kn-tabs').getByText('Новости').click();
  await page.locator('.kn-add').click();
  await expect(page.getByRole('button', { name: 'Написать статью' })).toBeVisible();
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
  await button('Жалобы на комментарии').click();
  await expect(desk.getByRole('region', { name: 'Модерация комментариев' })).toBeVisible();
  await button('К публикациям').click();
  await button('Права публикации').click();
  const threshold = desk.getByLabel('Минимальный общий рейтинг');
  await expect(threshold).toHaveValue('10');
  await threshold.fill('25');
  await button('Сохранить порог').click();
  await expect(desk.getByRole('status')).toContainText('Порог публикации сохранён');
  await desk.getByRole('checkbox', { name: 'Краткое описание обязательно' }).check();
  await desk.getByRole('checkbox', { name: 'Обложка обязательна' }).check();
  await button('Сохранить требования').click();
  await expect(desk.getByText('Требования к оформлению сохранены.')).toBeVisible();
  await desk.getByLabel('Найти редактора').fill('Павел');
  await button('Найти').click();
  await button('Назначить').click();
  await expect(desk.getByText('Павел Власов', { exact: false })).toBeVisible();
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await fits(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath('admin-' + width + '.png'), fullPage: true });
  }
  await button('Отозвать права').click();
  await expect(desk.getByText('Новости пишут только администраторы.')).toBeVisible();
  await button('‹ К публикациям').click();
  await button('Добавить новость').click();
  await expect(desk.getByRole('button', { name: 'Изображение', exact: true })).toBeVisible();
  await fits(page);
});

test('mobile draft provides article and card previews with three inline video players', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await catalogue(page, true);
  const sources = await providerFrames(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.locator('.kn-add').click();
  await button('Написать статью').click();
  const writer = page.locator('.ke-editor');
  await expect(writer).toBeVisible();
  await expect(page.locator('.kn-tabs')).toBeHidden();
  await page.getByLabel('Заголовок', { exact: true }).fill('Как работает дальномер');
  await button('Сохранить черновик').click();
  await expect(writer.locator('.ke-status')).toContainText('Сохранено в');
  await button('Назад').click();
  await button('Редактировать текст').click();
  await expect(page.getByLabel('Заголовок', { exact: true })).toHaveValue('Как работает дальномер');
  await page
    .getByLabel('Краткое описание')
    .fill('Почему у датчика два «глаза» и как он узнаёт, что впереди стена.');
  await writer
    .locator('.kc-text')
    .first()
    .fill(
      'Один излучатель посылает короткий ультразвуковой сигнал, второй принимает эхо. Чем дольше ждём ответ, тем дальше препятствие.',
    );
  await writer.getByLabel('Файл · Изображение').setInputFiles([photo, photo2]);
  await expect(writer.getByLabel('Подпись к вложению')).toHaveCount(2);
  await writer.getByLabel('Подпись к вложению').nth(0).fill('Питание на макетной плате');
  await writer.getByLabel('Подпись к вложению').nth(1).fill('Датчик на входе контроллера');
  await button('Из текста').click();
  await button('Выбрать обложку 2').click();
  for (const { link } of Object.values(players)) {
    await button('Видео').click();
    await page.getByLabel('Ссылка на видео').fill(link);
    await button('Вставить видео').click();
  }
  await expect(writer.getByLabel('Подпись к вложению')).toHaveCount(5);
  await expect(writer.locator('iframe')).toHaveCount(0);
  expect(sources).toHaveLength(0);
  await page.setViewportSize({ width: 1440, height: 920 });
  await button('Рядом').click();
  await expect(page.locator('.ke-paired article')).toContainText('Как работает дальномер');
  await expect(page.locator('.ke-paired article .kd-story-video iframe')).toHaveCount(3);
  await writer.getByLabel('Заголовок', { exact: true }).fill('Как робот измеряет расстояние');
  await expect(page.locator('.ke-paired h1')).toHaveText('Как робот измеряет расстояние');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('alongside.png') });
  await button('Предпросмотр').click();
  await button('На телефоне').click();
  await page.screenshot({ path: info.outputPath('mobile-preview.png') });
  await expect(page.locator('.ke-phone')).toHaveCSS('width', '390px');
  await button('В ленте').click();
  await expect(page.locator('.ke-preview .kt-card img')).toHaveAttribute('src', new RegExp(image2));
  await button('Статья').click();
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.ke-preview .kd-enlarge')).toHaveCount(2);
  await inlinePlayers(page, page.locator('.ke-preview article'));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('preview-390.png'), fullPage: true });
  await page.locator('.ke-preview .kd-enlarge').first().click();
  await button('Увеличить масштаб').click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await button('Опубликовать').click();
  await expect(button('Подтвердить')).toBeInViewport();
  await button('Подтвердить').click();
  await page.getByRole('link', { name: /Открыть публикацию/ }).click();
  await expect(page.locator('.kd-story-head h1')).toHaveText('Как робот измеряет расстояние');
  await expect(page.locator('.kd-story .kd-enlarge')).toHaveCount(2);
  await expect(page.locator('.kd-story .kd-story-video iframe')).toHaveCount(3);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('article-390.png'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 920 });
  await inlinePlayers(page, page.locator('.kd-story'));
  await page.screenshot({ path: info.outputPath('article-players-1440.png'), fullPage: true });
});

test.describe('touchscreen editing', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 740 } });
  test('news draft survives switching between editor and preview on a phone', async ({
    page,
  }, info) => {
    await catalogue(page, true);
    await providerFrames(page);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.locator('.kn-add').tap();
    await button('Добавить новость').tap();
    const writer = page.locator('.ke-editor');
    await writer.getByLabel('Заголовок', { exact: true }).fill('Новая мастерская');
    await writer
      .getByLabel('Краткое описание')
      .fill('Учимся собирать простые схемы на макетной плате.');
    await writer
      .locator('.kc-text')
      .first()
      .fill('Посмотрите, какие дорожки на плате соединены между собой.');
    await writer.getByLabel('Файл · Изображение').setInputFiles(photo);
    await writer.getByLabel('Подпись к вложению').first().fill('Макетная плата');
    await button('Видео').tap();
    await writer.getByLabel('Ссылка на видео').fill(players.vk.link);
    await button('Вставить видео').tap();
    await expect(writer.getByLabel('Подпись к вложению')).toHaveCount(2);
    await button('Предпросмотр').tap();
    await expect(writer.locator('article')).toContainText('Новая мастерская');
    await inlinePlayers(page, writer.locator('article'), true);
    await button('В ленте').tap();
    await expect(writer.locator('.kt-card')).toContainText('Новая мастерская');
    await expect(writer.locator('.kt-card img')).toBeVisible();
    await fits(page);
    await page.screenshot({ path: info.outputPath('news-card-360.png') });
    await button('К редактированию').tap();
    await expect(writer.getByLabel('Заголовок', { exact: true })).toHaveValue('Новая мастерская');
    await button('Сохранить черновик').tap();
    await expect(writer.locator('.ke-status')).toContainText('Сохранено в');
    await page.getByLabel('Заголовок', { exact: true }).fill('Занятия в мастерской');
    await button('Предпросмотр').tap();
    await button('Опубликовать').tap();
    await button('Подтвердить').tap();
    await page.getByRole('link', { name: /Открыть публикацию/ }).tap();
    await expect(page.locator('.kd-story-head h1')).toHaveText('Занятия в мастерской');
    await expect(page.locator('.kd-story-kind')).toHaveText('Новость');
    await expect(page.locator('.kd-story-media img')).toHaveCount(1);
    await inlinePlayers(page, page.locator('.kd-story'), true);
    await page.screenshot({ path: info.outputPath('news-player-360.png'), fullPage: true });
  });
});

async function runExercise(page: Page) {
  await page.getByRole('button', { name: 'Запустить упражнение' }).click();
  const frame = page
    .frameLocator('iframe[title="Интерактивный HTML"]')
    .frameLocator('iframe[title="Упражнение"]');
  const lamp = frame.locator('#lamp');
  await frame.getByText('Ответ').scrollIntoViewIfNeeded();
  const position = () => lamp.evaluate((el) => el.getBoundingClientRect().x);
  const x = await position();
  await expect.poll(position).not.toBe(x);
  await frame.getByText('Ответ').click();
  await expect(frame.getByText('42')).toBeVisible();
}

test('published electronics reference and course have separate discussions and fit the reader', async ({
  page,
}, info) => {
  await catalogue(page, false);
  const community = page.getByRole('region', { name: 'Обсуждение публикации' });
  const button = (name: string) => community.getByRole('button', { name, exact: true });
  for (const [kind, title] of [
    ['article', 'Как читать схемы'],
    ['course', 'Электроника с нуля'],
  ] as const) {
    const open = () => page.locator('.kt-card').filter({ hasText: title }).click();
    const back = () => page.getByRole('link', { name: /Все знания/ }).click();
    await open();
    await expect(button('Нравится')).toHaveAttribute('aria-pressed', 'false');
    if (kind === 'article') {
      await expect(page.locator('.kd-reference .kd-symbol')).toHaveCount(11);
      await expect(page.locator('.kd-led-key img')).toBeVisible();
      await expect(page.locator('.kd-led-key svg circle')).toHaveCount(1);
      await page.getByRole('button', { name: 'Содержание', exact: true }).click();
      await page
        .locator('.kd-contents')
        .getByText(/Шпаргалка/)
        .click();
      await expect(page.locator('.kd-story h2').filter({ hasText: 'Шпаргалка' })).toBeFocused();
      await page.getByRole('button', { name: 'Скрыть содержание' }).click();
    } else {
      await expect(page.locator('.study-reader')).toContainText('Замкнутый контур');
    }
    for (const width of [1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await fits(page);
      await page.screenshot({ path: info.outputPath(kind + '-reader-' + width + '.png') });
    }
    await button('Нравится').click();
    await expect(button('Нравится')).toHaveAttribute('aria-pressed', 'true');
    await community.getByLabel('Новый комментарий').fill('Как выбрать резистор?');
    await button('Отправить комментарий').click();
    await button('Изменить').click();
    await community.getByLabel('Изменить комментарий').fill('Почему именно 330 Ом?');
    await button('Сохранить').click();
    await expect(community.locator('li')).toContainText('Почему именно 330 Ом?');
    await fits(page);
    await community.screenshot({ path: info.outputPath(kind + '-comments.png') });
    await back();
    await open();
    await expect(button('Нравится')).toHaveAttribute('aria-pressed', 'true');
    await expect(community.locator('li')).toContainText('Почему именно 330 Ом?');
    await button('Удалить').click();
    await expect(community).toContainText('Удалить комментарий?');
    await button('Удалить').click();
    await expect(community.locator('li')).toHaveCount(0);
    await button('Нравится').click();
    await expect(button('Нравится')).toHaveAttribute('aria-pressed', 'false');
    await back();
  }
});
