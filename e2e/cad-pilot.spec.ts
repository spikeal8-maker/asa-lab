import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const enabled = process.env['ASA_CAD_PILOT_E2E'] === '1';
test.skip(!enabled, 'Requires the isolated ASA Lab test site with the CAD editor');
test.use({ trace: 'off', actionTimeout: 20000 });

test('the portal serves a compatible read-only editor and preserves old entry points', async ({
  request,
}) => {
  const release = await request.get('/cad/asa-cad-release.json');
  expect(release.ok()).toBe(true);
  expect(release.headers()['cache-control']).toContain('no-cache');
  expect(await release.json()).toMatchObject({
    product: 'ASA-CAD',
    cadDocumentSchemaVersion: 4,
    editorRoute: '/cad/projects/:projectId',
    host: { asaLabProjectCore: true },
  });
  for (const asset of ['preview.js', 'choose-editor.js']) {
    const script = await request.get('/cad/' + asset);
    expect(script.ok()).toBe(true);
    expect(script.headers()['content-type']).toContain('javascript');
    expect(script.headers()['cache-control']).toContain('no-cache');
  }
  const document = await request.get('/cad/projects/' + randomUUID());
  expect(document.headers()['cross-origin-opener-policy']).toBe('same-origin');
  expect(document.headers()['cross-origin-embedder-policy']).toBe('require-corp');
  expect(await document.text()).toContain('<base href="/cad/">');
  const portal = await request.get('/3d/' + randomUUID());
  expect(portal.status()).toBe(200);
  expect(portal.headers()['cross-origin-embedder-policy']).toBeUndefined();
  expect(portal.headers()['content-security-policy']).toContain("object-src 'none'");
  const standalone = await request.get('/cad/index.html', { maxRedirects: 0 });
  expect(standalone.status()).toBe(302);
  expect(standalone.headers()['location']).toBe('/#/projects');
  expect((await request.post('/cad/preview.js')).status()).toBe(405);
});

async function newAccount(page: Page) {
  await page.goto('/#/');
  await page
    .locator('.public-home-header-actions')
    .getByRole('button', { name: 'Создать аккаунт', exact: true })
    .click();
  await page.getByLabel('Email', { exact: true }).fill('cad-' + randomUUID() + '@isolated.test');
  await page.getByLabel('Отображаемое имя', { exact: true }).fill('Проверка проекта');
  await page.getByLabel('Дата рождения', { exact: true }).fill('1990-05-07');
  await page.getByLabel('Пароль', { exact: true }).fill('Cad-9' + randomUUID());
  const check = page.getByRole('checkbox', { name: 'Я не робот' });
  if (await check.isVisible()) {
    await check.press('Space');
    await expect(page.locator('.bot-check')).toHaveAttribute('data-status', 'ready');
  }
  await page.getByRole('button', { name: 'Создать аккаунт', exact: true }).click();
  await expect(page).toHaveURL(/#\/home$/);
}

async function ready(page: Page, editor: string, count: number) {
  const model = page.locator('.asa-editor-root[data-mode="' + editor + '"] .cad-app');
  await expect(model).toHaveAttribute('data-feature-count', String(count), { timeout: 45000 });
  await expect(model).toHaveAttribute('data-recompute-status', 'clean', { timeout: 45000 });
}

async function picker(page: Page, section: 'home' | 'projects' = 'home') {
  const area = section === 'projects' ? '.project-hub' : '.portal-header';
  const menu = page.locator(area + ' .portal-quick-create');
  await menu.locator('> summary').click();
  await menu.getByRole('button', { name: /^3D модель/ }).click();
  const dialog = page.locator('dialog.lab-chooser:modal');
  await expect(dialog.locator('.editor-screen')).toHaveCount(3);
  return dialog;
}

test('personal 3D projects use one ASA Lab draft across editors, sessions and form factors', async ({
  browser,
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(160000);
  expect(process.env['ASA_E2E_EXTERNAL']).toBe('true');
  expect(baseURL).toBe('http://127.0.0.1:4612');
  // No portal, API or CAD responses are simulated.
  await context.route('https://st.max.ru/js/max-web-app.js', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: '' }),
  );
  await newAccount(page);
  let creates = 0;
  const opened: string[] = [];
  const active: string[] = [];
  page.on('response', (r) => {
    const path = new URL(r.url()).pathname;
    if (r.status() !== 202 || r.request().method() !== 'POST') return;
    if (path.endsWith('/editor-opened')) opened.push(path);
    if (path === '/api/analytics/v1/module-session/start') {
      const session = r.request().postDataJSON();
      if (session.moduleKey === 'cad') {
        void r
          .json()
          .then((receipt) => {
            if (receipt.accepted === true && receipt.sessionId === session.sessionId)
              active.push(session.projectId);
          })
          .catch(() => undefined);
      }
    }
  });
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/projects') creates++;
  });
  const first = await picker(page);
  await page.keyboard.press('Escape');
  await expect(first).toHaveCount(0);
  expect(creates).toBe(0);

  const choices = await picker(page);
  // Control the editor's timers only. Both writes still go to the real Project Core.
  await page.clock.install({ time: Date.now() - 60_000 });
  const create = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/projects',
  );
  await choices.locator('[data-editor=vassalite]').click();
  const response = await create;
  expect(response.status()).toBe(201);
  await ready(page, 'vassalite', 0);
  expect(creates).toBe(1);
  expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
  // Entering an isolated browsing context can discard the previous POST body.
  // Read back the actual project behind the destination URL.
  const path = new URL(page.url()).pathname;
  expect(path).toMatch(/^\/cad\/projects\/[a-f0-9-]+$/);
  const api = '/api/projects/' + path.split('/').pop();
  const { project, draft: original } = await (await page.request.get(api)).json();
  expect(project.moduleKey).toBe('cad');
  expect(path).toBe('/cad/projects/' + project.id);
  await expect.poll(() => opened).toEqual([api + '/editor-opened']);
  await page.clock.pauseAt(Date.now());
  const writes: string[] = [];
  page.on('request', (r) => {
    const pathname = new URL(r.url()).pathname;
    if (r.method() === 'PUT' && [api + '/draft', api + '/snapshot'].includes(pathname)) {
      writes.push(pathname);
    }
  });
  const save = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && new URL(r.url()).pathname === api + '/draft',
    { timeout: 45000 },
  );
  const snapshot = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && new URL(r.url()).pathname === api + '/snapshot',
    { timeout: 45000 },
  );
  for (const name of ['Деталь', 'Брусок', 'Добавить']) {
    await page.getByRole('button', { name, exact: true }).click();
  }
  await ready(page, 'vassalite', 1);
  await page.clock.fastForward(59_999);
  expect(writes).toEqual([]);
  await page.clock.fastForward(1);
  const [saved, preview] = await Promise.all([save, snapshot]);
  await page.clock.resume();
  expect(saved.ok()).toBe(true);
  expect(preview.ok()).toBe(true);
  expect(writes).toEqual([api + '/draft', api + '/snapshot']);
  const { draft } = await saved.json();
  expect(draft.revision).toBe(original.revision + 1);
  expect(draft.document.features).toHaveLength(1);
  expect(draft.document.documentId).toBe(original.document.documentId);
  for (const editor of ['fusion', 'kompas']) {
    await page.locator('.part-editor-select').selectOption(editor);
    await ready(page, editor, 1);
  }
  expect(opened).toEqual([api + '/editor-opened']);
  await expect.poll(() => active).toContain(project.id);
  const stale = await page.request.put(api + '/draft', {
    headers: { Origin: baseURL! },
    data: {
      document: original.document,
      baseRevision: original.revision,
      mutationId: randomUUID(),
    },
  });
  expect(stale.status()).toBe(409);
  expect((await stale.json()).error.code).toBe('project_revision_conflict');

  await page.getByRole('button', { name: 'На главную ASA Lab', exact: true }).click();
  await expect(page).toHaveURL(/#\/home$/);
  await page.goto('/#/projects');
  await page
    .getByRole('button', { name: 'Предпросмотр работы ' + project.title, exact: true })
    .hover();
  await page.locator('summary[aria-label="Действия с проектом ' + project.title + '"]').click();
  await page.getByRole('button', { name: 'Журнал версий', exact: true }).click();
  const history = page.getByRole('dialog', { name: 'Журнал версий' });
  await history.getByLabel('Название версии').fill('Прямоугольное основание');
  const createdVersion = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === api + '/checkpoints',
  );
  await history.getByRole('button', { name: 'Сохранить версию' }).click();
  expect((await createdVersion).status()).toBe(201);
  await expect(
    history.locator('strong').filter({ hasText: 'Прямоугольное основание' }),
  ).toBeVisible();

  // Deliberately leave localStorage, sessionStorage and IndexedDB behind.
  const phone = await browser.newContext({
    baseURL,
    storageState: { cookies: await context.cookies(), origins: [] },
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    await phone.route('https://st.max.ru/js/max-web-app.js', (route) =>
      route.fulfill({ contentType: 'application/javascript', body: '' }),
    );
    const mobile = await phone.newPage();
    await mobile.goto('/#/projects');
    await mobile
      .getByRole('button', { name: 'Предпросмотр работы ' + project.title, exact: true })
      .tap();
    const viewer = mobile.locator('.cad-preview[data-state="ready"] canvas');
    await expect(viewer).toBeVisible({ timeout: 45000 });
    await expect(mobile.locator('.cad-app,.lab-chooser')).toHaveCount(0);
    await mobile.locator('.own-preview-editor').tap();
    await ready(mobile, draft.document.metadata.cadEditor, 1);
    await expect(mobile.locator('.lab-chooser')).toHaveCount(0);
    await expect(mobile.locator('.lab-user-avatar:visible').first()).toBeVisible();
    await mobile.locator('.part-editor-select').selectOption('fusion');
    await ready(mobile, 'fusion', 1);
    const reopened = await (await mobile.request.get(api)).json();
    expect(reopened.draft.revision).toBe(draft.revision);
    expect(reopened.draft.document).toEqual(draft.document);
    expect(reopened.versions).toEqual(
      expect.arrayContaining([expect.objectContaining({ label: 'Прямоугольное основание' })]),
    );
    expect(
      await mobile.evaluate(() =>
        Object.keys(localStorage).filter((key) => key.startsWith('asa-cad-local-project:')),
      ),
    ).toEqual([]);
    await mobile.reload();
    await ready(mobile, 'fusion', 1);
    await mobile.locator('.live-brand').tap();
    await expect(mobile).toHaveURL(/#\/projects$/);
  } finally {
    await phone.close();
  }
});

// Lose the response only after the real Project Core has accepted the write.
// Retrying on the same device must return that revision, never duplicate it.
test('a lost save acknowledgement on a touch device replays one mutation', async ({
  browser,
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(95000);
  expect(process.env['ASA_E2E_EXTERNAL']).toBe('true');
  expect(baseURL).toBe('http://127.0.0.1:4612');
  await context.route('https://st.max.ru/js/max-web-app.js', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: '' }),
  );
  await newAccount(page);
  const phone = await browser.newContext({
    baseURL,
    storageState: { cookies: await context.cookies(), origins: [] },
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    await phone.route('https://st.max.ru/js/max-web-app.js', (route) =>
      route.fulfill({ contentType: 'application/javascript', body: '' }),
    );
    const mobile = await phone.newPage();
    await mobile.goto('/#/home');
    const choices = await picker(mobile);
    await mobile.clock.install({ time: Date.now() - 60_000 });
    await choices.locator('[data-editor=vassalite]').tap();
    await ready(mobile, 'vassalite', 0);
    const api = '/api/projects/' + new URL(mobile.url()).pathname.split('/').pop();
    const original = await (await mobile.request.get(api)).json();
    const envelopes: string[] = [];
    let accepted = 0;
    await mobile.route('**' + api + '/draft', async (route) => {
      envelopes.push(route.request().postData()!);
      if (envelopes.length === 1) {
        const response = await route.fetch();
        accepted = response.status();
        return route.abort('connectionclosed');
      }
      return route.continue();
    });
    await mobile.clock.pauseAt(Date.now());
    for (const name of ['Деталь', 'Брусок', 'Добавить']) {
      await mobile.getByRole('button', { name, exact: true }).tap();
    }
    await ready(mobile, 'vassalite', 1);
    expect(envelopes).toHaveLength(0);
    const lost = mobile.waitForEvent('requestfailed', (request) =>
      request.url().endsWith(api + '/draft'),
    );
    await mobile.getByRole('button', { name: 'Сохранить', exact: true }).tap();
    await lost;
    expect(accepted).toBe(200);
    await mobile
      .getByText('Изменения пока не сохранены на сервере.', { exact: false })
      .waitFor({ state: 'attached' });
    const beforeRetry = await (await mobile.request.get(api)).json();
    expect(beforeRetry.draft.revision).toBe(original.draft.revision + 1);
    await phone.setOffline(true);
    await mobile.waitForFunction(() => !navigator.onLine);
    await phone.setOffline(false);
    await mobile.clock.fastForward(59_999);
    expect(envelopes).toHaveLength(1);
    const retry = mobile.waitForResponse((r) => r.url().endsWith(api + '/draft'));
    await mobile.clock.fastForward(1);
    expect((await retry).status()).toBe(200);
    await mobile.clock.resume();
    await expect(mobile.locator('.a3-editor')).toHaveAttribute('data-document-dirty', 'false');
    expect(envelopes).toHaveLength(2);
    expect(envelopes[1]).toBe(envelopes[0]);
    const afterRetry = await (await page.request.get(api)).json();
    expect(afterRetry.draft.revision).toBe(beforeRetry.draft.revision);
    expect(afterRetry.draft.document).toEqual(beforeRetry.draft.document);
    await mobile.reload();
    await ready(mobile, 'vassalite', 1);
  } finally {
    await phone.close();
  }
});

test('a drawing and a self-contained assembly survive a clean browser and protected previews', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(200000);
  expect(baseURL).toBe('http://127.0.0.1:4612');
  expect(process.env['ASA_E2E_EXTERNAL']).toBe('true');
  await context.route('https://st.max.ru/js/max-web-app.js', (r) =>
    r.fulfill({ contentType: 'application/javascript', body: '' }),
  );
  await newAccount(page);
  async function create(label: string, editor: string) {
    await page.goto('/#/projects');
    const dialog = await picker(page, 'projects');
    await dialog.getByRole('button', { name: label, exact: true }).click();
    await dialog.locator('[data-editor=' + editor + ']').click();
    await page.waitForURL(/\/cad\/projects\//);
    return new URL(page.url()).pathname.split('/').pop()!;
  }
  const saved = (id: string) =>
    page.waitForResponse(
      (r) =>
        r.request().method() === 'PUT' &&
        new URL(r.url()).pathname === '/api/projects/' + id + '/draft',
      { timeout: 48000 },
    );
  const part = await create('3D-модель', 'vassalite');
  await ready(page, 'vassalite', 0);
  const partWrite = saved(part);
  for (const name of ['Деталь', 'Брусок', 'Добавить'])
    await page.getByRole('button', { name, exact: true }).click();
  await ready(page, 'vassalite', 1);
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  expect((await partWrite).ok()).toBe(true);
  const drawing = await create('Чертёж', 'kompas');
  await page.locator('.kd-canvas').waitFor();
  async function place(x: number, y: number) {
    const xy = await page
      .locator('[data-model]')
      .first()
      .evaluate(
        (g, p) => {
          const pt = new DOMPoint(p.x, p.y).matrixTransform(
            (g as SVGGraphicsElement).getScreenCTM()!,
          );
          return { x: pt.x, y: pt.y };
        },
        { x, y },
      );
    await page.mouse.click(xy.x, xy.y);
  }
  const paperWrite = saved(drawing);
  await page.locator('[data-command-id="draft.rectangle"]').first().click();
  await place(65, 85);
  await place(225, 165);
  await page.keyboard.press('Escape');
  await page.locator('[data-cell=name] [data-pick]').first().dblclick();
  await page.getByLabel('Текст ячейки', { exact: true }).fill('Опорная пластина');
  await page.getByRole('button', { name: 'Применить', exact: true }).click();
  await page.getByRole('button', { name: 'Добавить лист', exact: true }).click();
  await expect(page.locator('.kd-pages button')).toHaveCount(2);
  await page.keyboard.press('Control+s');
  expect((await paperWrite).ok()).toBe(true);
  const getDraft = async (id: string) =>
    (await (await page.request.get('/api/projects/' + id)).json()).draft;
  await expect.poll(async () => (await getDraft(drawing)).document.sheets.length).toBe(2);
  const paper = await getDraft(drawing);
  expect(paper.document.sheets[0].stamp.name).toBe('Опорная пластина');
  expect(paper.document.sheets[0].entities[0].type).toBe('rectangle');
  const assembly = await create('Сборка', 'kompas');
  await page.locator('select[aria-label="Деталь"]').selectOption(part);
  const put = saved(assembly);
  await page.getByRole('button', { name: 'Добавить компонент' }).click();
  await expect(page.getByRole('table', { name: 'Компоненты' }).getByRole('row')).toHaveCount(1);
  await page.keyboard.press('Control+s');
  expect((await put).ok()).toBe(true);
  const pair = await getDraft(assembly);
  expect(pair.document.occurrences[0].part).toEqual((await getDraft(part)).document);
  const clean = await browser.newContext({
    baseURL,
    storageState: { cookies: await context.cookies(), origins: [] },
  });
  try {
    await clean.route('https://st.max.ru/js/max-web-app.js', (r) =>
      r.fulfill({ contentType: 'application/javascript', body: '' }),
    );
    const viewer = await clean.newPage();
    for (const [id, doc] of [
      [drawing, paper],
      [assembly, pair],
    ] as const) {
      await viewer.goto('/#/projects');
      const card = viewer
        .locator('.project-card')
        .filter({ has: viewer.locator('a[href*="' + id + '"]') })
        .first();
      await card.locator('.project-cover-button').click();
      await expect(viewer.locator('.cad-preview[data-state="ready"]')).toBeVisible({
        timeout: 45000,
      });
      await expect(viewer.locator('.cad-app, .lab-chooser')).toHaveCount(0);
      if (id === drawing) {
        await expect(viewer.locator('.cad-preview svg')).toBeVisible();
        await viewer.getByLabel('Лист чертежа').selectOption('1');
      } else {
        await expect(viewer.locator('.cad-preview canvas')).toBeVisible();
      }
      await viewer.locator('.own-preview-editor').click();
      await viewer.waitForURL('**/cad/projects/' + id + '*');
      await expect(viewer.locator('.kd-workspace')).toBeVisible();
      expect((await getDraft(id)).document).toEqual(doc.document);
    }
  } finally {
    await clean.close();
  }
});
