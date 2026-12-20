import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const enabled = process.env['ASA_CAD_PILOT_E2E'] === '1';
test.skip(!enabled, 'Requires the isolated ASA Lab + ASA-CAD test overlay');
test.use({ trace: 'off', actionTimeout: 20000 });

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

async function picker(page: Page) {
  const menu = page.locator('.portal-header .portal-quick-create:visible');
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
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/projects') creates++;
  });
  const first = await picker(page);
  await page.keyboard.press('Escape');
  await expect(first).toHaveCount(0);
  expect(creates).toBe(0);

  const choices = await picker(page);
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
  const [saved, preview] = await Promise.all([save, snapshot]);
  expect(saved.ok()).toBe(true);
  expect(preview.ok()).toBe(true);
  const { draft } = await saved.json();
  expect(draft.revision).toBe(original.revision + 1);
  expect(draft.document.features).toHaveLength(1);
  expect(draft.document.documentId).toBe(original.document.documentId);
  for (const editor of ['fusion', 'kompas']) {
    await page.locator('.part-editor-select').selectOption(editor);
    await ready(page, editor, 1);
  }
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
    .locator('a[href*="/cad/projects/' + project.id + '"]')
    .first()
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
      .locator('a[href*="/cad/projects/' + project.id + '"]')
      .first()
      .tap();
    await mobile.locator('.lab-choices [data-editor=fusion]').tap();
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
    const lost = mobile.waitForEvent('requestfailed', (request) =>
      request.url().endsWith(api + '/draft'),
    );
    for (const name of ['Деталь', 'Брусок', 'Добавить']) {
      await mobile.getByRole('button', { name, exact: true }).tap();
    }
    await ready(mobile, 'vassalite', 1);
    await lost;
    expect(accepted).toBe(200);
    const beforeRetry = await (await mobile.request.get(api)).json();
    expect(beforeRetry.draft.revision).toBe(original.draft.revision + 1);
    const retry = mobile.waitForResponse((r) => r.url().endsWith(api + '/draft'));
    await phone.setOffline(true);
    await mobile.waitForFunction(() => !navigator.onLine);
    await phone.setOffline(false);
    expect((await retry).status()).toBe(200);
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
