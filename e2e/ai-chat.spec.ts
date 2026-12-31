import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page, type Route } from '@playwright/test';
import { generationPolicyFixture } from '../apps/web/src/admin/testing/ai-generation-policy.fixture';
import { codePreviewDocument } from '../apps/web/src/ai/ai-code-preview';
import { htmlProject, offlineDownload } from '../apps/web/src/ai/ai-html-project';
import { aiAdminFixture } from '../apps/web/src/admin/testing/ai-admin-config.fixture';

const ACCOUNT_ID = '20000000-0000-4000-8000-000000000001';
const WORKSPACE_ID = '10000000-0000-4000-8000-000000000001';
const NOW = '2026-10-15T12:00:00.000Z';
const authSession = {
  authenticated: true,
  user: { id: ACCOUNT_ID, displayName: 'Администратор', email: 'admin@example.test' },
  account: { id: ACCOUNT_ID, displayName: 'Администратор', email: 'admin@example.test' },
  capabilities: [{ capability: 'platform_admin', state: 'verified' }],
  workspaces: [{ workspaceId: WORKSPACE_ID, kind: 'personal', title: 'Личное', role: 'owner' }],
  activeWorkspace: { workspaceId: WORKSPACE_ID, kind: 'personal' },
  navigation: { classes: false, classroomManagement: false, contentAuthoring: false },
  timeZone: 'Europe/Moscow',
};
const profile = {
  administrator: true,
  principalId: '30000000-0000-4000-8000-000000000001',
  accountId: ACCOUNT_ID,
  displayName: 'Администратор',
  activeWorkspaceId: WORKSPACE_ID,
  scopes: [
    {
      kind: 'platform',
      id: null,
      title: 'ASA Lab',
      role: 'platform_admin',
      permissions: ['administration.open', 'administration.operations.read'],
    },
  ],
};

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  requestId: string;
  state?: 'complete' | 'stopped';
}

async function fixture(page: Page, answer = 'Arduino — это платформа для электроники.') {
  const threads: { id: string; title: string; updatedAt: string }[] = [];
  const messages = new Map<string, Message[]>();
  const requests: string[] = [];
  const requestThreads: string[] = [];
  const models: string[] = [];
  const historyCursors: (string | null)[] = [];
  const receiptReads: string[] = [];
  let completion: 'current' | 'legacy' | 'recovery' | 'stopped' | 'pending' = 'current';
  let releaseAnswer: (() => void) | null = null;
  let enabled = true;
  let hasKey = false;
  let keyWasSubmitted = false;
  const waitForAnswer = new Promise<void>((resolve) => {
    releaseAnswer = resolve;
  });
  const respond = (route: Route, json: unknown, status = 200) => route.fulfill({ status, json });

  // The deferred MAX SDK can block page load even when the entire chat API is local.
  await page.route('https://st.max.ru/js/max-web-app.js', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    if (path === '/api/auth/me') return respond(route, authSession);
    if (path === '/api/admin/v1/me') return respond(route, profile);
    if (path === '/api/account/presentation')
      return respond(route, { motion: 'system', sidebar: 'expanded', revision: 0 });
    if (path === '/api/account/avatar') return respond(route, { avatarDataUrl: null });
    if (path === '/api/auth/max/status')
      return respond(route, {
        linked: false,
        verifiedAt: null,
        firstAuthenticatedAt: null,
        promptDue: false,
        promptDismissedUntil: null,
        available: false,
      });
    if (path === '/api/auth/max/config') return respond(route, { enabled: false, launchUrl: null });
    if (path === '/api/class-join/me') return respond(route, { authenticated: false });
    if (path === '/api/ai/scopes') return respond(route, { personal: true, items: [] });
    if (path === '/api/ai/status')
      return respond(route, {
        enabled,
        provider: 'openai',
        model: 'gpt-5-mini',
        availableModels: ['gpt-5-mini', 'gpt-4.1-mini'],
      });
    if (path === '/api/ai/threads' && method === 'GET') {
      return respond(route, { items: threads, nextCursor: null });
    }
    if (path === '/api/ai/threads' && method === 'POST') {
      const id = randomUUID();
      threads.unshift({ id, title: 'Новый чат', updatedAt: NOW });
      messages.set(id, []);
      return respond(route, { id }, 201);
    }
    const threadAction = /^\/api\/ai\/threads\/([a-f0-9-]+)$/.exec(path);
    if (threadAction) {
      const id = threadAction[1]!;
      const record = threads.find((t) => t.id === id);
      if (!record)
        return respond(
          route,
          { error: { code: 'ai_thread_not_found', message: 'Диалог не найден' } },
          404,
        );
      if (method === 'PATCH') {
        const body = req.postDataJSON() as { title: string };
        record.title = body.title.trim();
        return respond(route, record);
      }
      if (method === 'DELETE') {
        threads.splice(threads.indexOf(record), 1);
        messages.delete(id);
        return respond(route, { deleted: true });
      }
    }
    const receipt = /^\/api\/ai\/threads\/([a-f0-9-]+)\/requests\/([a-f0-9-]+)$/.exec(path);
    if (method === 'GET' && receipt) {
      receiptReads.push(receipt[2]!);
      const history = messages.get(receipt[1]!);
      if (!history)
        return respond(route, { error: { code: 'ai_thread_denied', message: 'Not found' } }, 404);
      return respond(route, {
        items: history.filter((message) => message.requestId === receipt[2]),
      });
    }
    const chat = /^\/api\/ai\/threads\/([a-f0-9-]+)\/messages(?:\/stream)?$/.exec(path);
    if (chat) {
      const id = chat[1]!;
      const history = messages.get(id);
      if (!history)
        return respond(route, { error: { code: 'ai_thread_denied', message: 'Not found' } }, 404);
      if (method === 'GET') {
        const beforeId = new URL(req.url()).searchParams.get('beforeId');
        historyCursors.push(beforeId);
        const end = beforeId
          ? history.findIndex((message) => message.id === beforeId)
          : history.length;
        const start = Math.max(0, end - 50);
        const items = history.slice(start, end);
        const first = items[0];
        return respond(route, {
          items,
          nextCursor: start > 0 && first ? { at: first.createdAt, id: first.id } : null,
        });
      }
      const streamed = path.endsWith('/stream');
      const sse = (kind: string, value: unknown) =>
        'event: ' + kind + '\n' + 'data: ' + JSON.stringify(value) + '\n\n';
      const payload = req.postDataJSON() as { message: string; requestId: string; model?: string };
      requests.push(payload.requestId);
      requestThreads.push(id);
      models.push(payload.model ?? '');
      const replayed = history.some(
        (msg) => msg.role === 'user' && msg.requestId === payload.requestId,
      );
      if (!replayed) {
        history.push({
          id: randomUUID(),
          role: 'user',
          content: payload.message,
          createdAt: NOW,
          requestId: payload.requestId,
        });
        threads.find((t) => t.id === id)!.title = payload.message;
        await waitForAnswer;
        if (completion !== 'pending') {
          history.push({
            id: randomUUID(),
            role: 'assistant',
            content: answer,
            createdAt: NOW,
            requestId: payload.requestId,
            state: completion === 'stopped' ? 'stopped' : 'complete',
          });
        }
      }
      const result = {
        messages:
          completion === 'legacy'
            ? history.slice(-80)
            : history.filter((message) => message.requestId === payload.requestId),
        replayed,
        stopped: completion === 'stopped',
      };
      if (streamed) {
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream; charset=utf-8',
          body:
            sse('delta', { text: history.at(-1)?.content ?? '' }) +
            (completion === 'recovery' || completion === 'pending' ? '' : sse('done', result)),
        });
      }
      return respond(route, result);
    }
    if (path === '/api/admin/v1/ai/ollama' && method === 'GET') {
      return respond(route, {
        enabled: false,
        baseUrl: 'http://127.0.0.1:11434',
        model: 'ornith:9b',
        revision: 1,
        updatedAt: NOW,
      });
    }
    if (path === '/api/admin/v1/ai/ollama/model-detail')
      return respond(route, { capabilities: ['completion'], thinking: null, contextMax: null });
    if (path === '/api/admin/v1/ai/ollama/models' && method === 'POST') {
      return respond(route, { models: [{ name: 'ornith:9b', size: 60000 }] });
    }
    if (
      path === '/api/admin/v1/ai/generation-policy' ||
      path === '/api/admin/v1/ai/generation-policy/catalog'
    )
      return respond(route, generationPolicyFixture());
    if (path === '/api/admin/v1/ai/openai/catalog' && method === 'POST')
      return respond(route, {
        models: [
          {
            id: 'gpt-5-mini',
            name: 'GPT-5 mini',
            inputModalities: ['text', 'image'],
            outputModalities: ['text'],
            contextTokens: null,
          },
        ],
      });
    if (path === '/api/admin/v1/ai') {
      if (method === 'PUT') {
        const payload = req.postDataJSON() as {
          enabled: boolean;
          provider: string;
          model: string;
          apiKey?: string;
        };
        keyWasSubmitted = Boolean(payload.apiKey);
        hasKey = keyWasSubmitted;
        enabled = payload.enabled;
      }
      return respond(
        route,
        aiAdminFixture({
          enabled,
          provider: 'openai',
          model: 'gpt-5-mini',
          apiKeyConfigured: hasKey,
          paidOperationsPerHour: 1000,
          encryptionReady: true,
          keyFingerprint: hasKey ? 'abcdef123456' : null,
          configurationVersion: hasKey ? 2 : 1,
          updatedAt: NOW,
          providerConfigurations: aiAdminFixture({
            enabled,
            provider: 'openai',
            model: 'gpt-5-mini',
            apiKeyConfigured: hasKey,
          }).providerConfigurations.map((slot) =>
            slot.provider === 'openai' ? { ...slot, revision: hasKey ? 2 : 1 } : slot,
          ),
        }),
      );
    }
    if (method === 'GET') return respond(route, { items: [], meta: { total: 0 } });
    return respond(route, { error: { code: 'unexpected_mutation', message: path } }, 400);
  });

  return {
    release: () => {
      releaseAnswer?.();
    },
    requests,
    requestThreads,
    threads,
    models,
    messages,
    historyCursors,
    receiptReads,
    setCompletion: (value: typeof completion) => {
      completion = value;
    },
    submittedKey: () => keyWasSubmitted,
  };
}

for (const width of [320, 390, 1024, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`AI saved image and file cards remain readable at ${width}px in ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 850 });
      const fake = await fixture(page);
      const threadId = randomUUID();
      const requestId = randomUUID();
      const imageId = randomUUID();
      const textId = randomUUID();
      const bytes = readFileSync('apps/web/public/landing/electronics-simulation.png');
      fake.threads.push({ id: threadId, title: 'Файлы учебного проекта', updatedAt: NOW });
      fake.messages.set(threadId, [
        {
          id: randomUUID(),
          requestId,
          role: 'user',
          content: 'Проверь материалы проекта',
          createdAt: NOW,
        },
        {
          id: randomUUID(),
          requestId,
          role: 'assistant',
          content:
            '# Разбор проекта\n\n## Подключение\n\n**Проверьте** питание и землю.\n\n- Первый шаг\n- Второй шаг\n\n```cpp\npinMode(13, OUTPUT);\n```\n\n| Контакт | Назначение |\n| --- | --- |\n| 13 | LED |\n\n$U = IR$',
          createdAt: NOW,
        },
      ]);
      await page.route(/\/api\/ai\/threads\/[0-9a-f-]+\/attachments(?:\?|$)/, (route) =>
        route.fulfill({
          json: {
            items: [
              {
                requestId,
                attachments: [
                  {
                    uploadId: imageId,
                    fileName: 'Схема подключения.png',
                    sizeBytes: bytes.length,
                    mediaType: 'image/png',
                    kind: 'image',
                  },
                  {
                    uploadId: textId,
                    fileName: 'Программа_контроллера_с_длинным_названием.ino',
                    sizeBytes: 2048,
                    mediaType: 'text/plain',
                    kind: 'text',
                  },
                ],
              },
            ],
          },
        }),
      );
      let imageReads = 0;
      await page.route(`**/api/ai/attachments/${imageId}/bytes`, (route) => {
        imageReads += 1;
        return route.fulfill({ contentType: 'image/png', body: bytes });
      });
      // App readiness is asserted by the real controls below; unrelated lazy
      // resources must not hold navigation's document `load` event hostage.
      await page.goto('/#/ai', { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('button', { name: 'Тёмная тема чата' })).toBeVisible();
      if (theme === 'dark') await page.getByRole('button', { name: 'Тёмная тема чата' }).click();
      if (width < 1120)
        await page.getByRole('button', { name: 'Открыть историю диалогов', exact: true }).click();
      await page.getByRole('button', { name: 'Файлы учебного проекта', exact: true }).click();
      // History opens at the latest reply; private image bytes load only on visibility.
      await page
        .getByRole('button', { name: 'Открыть: Схема подключения.png', exact: true })
        .scrollIntoViewIfNeeded();
      const image = page.getByRole('img', { name: 'Схема подключения.png' });
      await expect(image).toBeVisible();
      await expect
        .poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth))
        .toBeGreaterThan(0);
      await expect(page.locator('.chat-saved-file')).toHaveCount(2);
      await expect(page.locator('.chat-saved-file').last()).toContainText('INO · 2 КБ');
      await expect(page.locator('.asa-ai-rich-text h1')).toHaveText('Разбор проекта');
      await expect(page.locator('.asa-ai-rich-text h2')).toHaveText('Подключение');
      await expect(page.locator('.asa-ai-rich-text .katex')).toHaveCount(1);
      await expectChatFits(page);
      expect(imageReads).toBe(1);
      await page.screenshot({
        path: test.info().outputPath(`ai-files-${width}-${theme}.png`),
        fullPage: true,
      });
      expect(
        await page
          .locator('.chat-saved-file')
          .last()
          .evaluate((node) => node.getBoundingClientRect().height),
      ).toBeLessThan(120);
      if (width === 320 && theme === 'light') {
        await page.route(`**/api/ai/attachments/${imageId}/bytes`, (route) =>
          route.fulfill({ status: 403, json: { error: { code: 'denied' } } }),
        );
        await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Черновик сохранён');
        await page.getByRole('button', { name: 'Открыть историю диалогов', exact: true }).click();
        await page.getByRole('button', { name: 'Файлы учебного проекта', exact: true }).click();
        await page
          .getByRole('button', { name: 'Открыть: Схема подключения.png', exact: true })
          .scrollIntoViewIfNeeded();
        await expect(page.locator('.chat-saved-file').first()).toContainText(
          'Миниатюра недоступна',
        );
        await expect(page.locator('.chat-saved-file img')).toHaveCount(0);
        await expect(page.locator('.asa-ai-rich-text h1')).toHaveText('Разбор проекта');
      }
    });
  }
}

test('AI checks the generated HTML in a sandbox and posts only the scoped launch receipt', async ({
  page,
}) => {
  const fake = await fixture(page);
  const receipts: Record<string, unknown>[] = [];
  const ticket = randomUUID();
  await page.route('**/api/ai/threads/*/preview-checks/' + ticket, async (route) => {
    receipts.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.route('**/api/ai/threads/*/messages/stream', async (route) => {
    expect(route.request().headers()['x-asa-preview-check']).toBe('1');
    const frame = (type: string, data: unknown) =>
      'event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n';
    await route.fulfill({
      contentType: 'text/event-stream',
      body:
        frame('preview', {
          ticket,
          name: 'demo.html',
          content: '<script>const items[];</script>',
        }) + frame('done', { messages: [], stopped: false, replayed: false }),
    });
  });
  fake.release();
  await page.goto('/#/ai');
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Сделай игру');
  await page.getByRole('button', { name: 'Отправить сообщение' }).click();
  await expect.poll(() => receipts).toEqual([{ status: 'initializer', line: 1 }]);
  await expect(page.locator('iframe[aria-hidden="true"][sandbox="allow-scripts"]')).toHaveCount(0);
});

test('AI expands a long prompt without losing its draft or covering Send', async ({ page }) => {
  await fixture(page);
  await page.goto('/#/ai');
  const input = page.getByRole('textbox', { name: 'Сообщение ИИ' });
  const draft = 'Проверь схему и объясни каждый шаг.\n'.repeat(28);
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 750 });
    await input.fill(draft);
    const before = await input.evaluate((node) => node.getBoundingClientRect().height);
    await page.getByRole('button', { name: 'Развернуть поле ввода', exact: true }).click();
    expect(await input.evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThan(
      before,
    );
    await expect(input).toHaveValue(draft);
    await expectChatFits(page);
    const send = page.getByRole('button', { name: 'Отправить сообщение' });
    await expect(send).toBeInViewport();
    await send.click({ trial: true });
    await page.screenshot({ path: test.info().outputPath(`ai-prompt-expanded-${width}.png`) });
    await page.getByRole('button', { name: 'Свернуть поле ввода', exact: true }).click();
    await input.fill('');
    await expect(page.locator('.chat-composer')).toHaveClass(/compact/);
  }
});

test('AI downloads code and complete answers as real local files', async ({ page }) => {
  const html =
    '<!doctype html>\n<html lang="ru"><meta charset="utf-8"><title>Змейка</title><body><h1>Змейка</h1><button onclick="this.textContent=\'Игра началась\'">Играть</button></body></html>';
  const answer =
    '# Игра «Змейка»\n\nСохраните страницу и откройте её в браузере.\n\n```html\n' +
    html +
    '\n```\n\n| Клавиша | Действие |\n| --- | --- |\n| Стрелка | Движение |';
  const fake = await fixture(page, answer);
  fake.release();
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto('/#/ai');
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Сделай игру змейка');
  await page.getByRole('button', { name: 'Отправить сообщение' }).click();
  await expect(
    page
      .locator('.chat-turn-assistant .chat-message-actions')
      .getByRole('button', { name: 'Копировать', exact: true }),
  ).toHaveAttribute('aria-label', 'Копировать');
  const retry = page.getByRole('button', { name: 'Новый вариант ответа', exact: true });
  await expect(retry).toBeVisible();
  await expect(retry).toHaveText('');
  await expect(retry).toHaveAccessibleDescription('Новый вариант расходует лимит');
  const download = page.getByRole('button', { name: 'Скачать ответ', exact: true });
  const formats = page.getByRole('group', { name: 'Формат ответа' });
  const pdfFormat = formats.getByRole('button', { name: 'PDF', exact: true });
  let pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Скачать код: index.html', exact: true }).click();
  let downloaded = await pending;
  expect(downloaded.suggestedFilename()).toBe('index.html');
  expect(readFileSync((await downloaded.path())!, 'utf8')).toBe(html);
  await expect(page.getByRole('heading', { name: 'Змейка', exact: true })).toHaveCount(0);
  for (const format of ['PDF', 'DOCX', 'MD', 'TXT']) {
    await download.click();
    pending = page.waitForEvent('download');
    await page.getByRole('button', { name: format, exact: true }).click();
    downloaded = await pending;
    expect(downloaded.suggestedFilename()).toBe('asa-answer.' + format.toLowerCase());
    const bytes = readFileSync((await downloaded.path())!);
    expect(bytes.length).toBeGreaterThan(50);
    if (format === 'PDF') expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    if (format === 'DOCX') expect(bytes.subarray(0, 2).toString()).toBe('PK');
    if (format === 'MD') expect(bytes.toString('utf8')).toBe(answer);
    if (format === 'TXT') expect(bytes.toString('utf8')).toContain('Игра «Змейка»');
    await downloaded.saveAs(test.info().outputPath('asa-answer.' + format.toLowerCase()));
    await expect(download).toBeFocused();
    await expect(formats).toHaveCount(0);
  }
  await expectChatFits(page);
  for (const theme of ['light', 'dark'] as const) {
    if (theme === 'dark') await page.getByRole('button', { name: 'Тёмная тема чата' }).click();
    await expect(page.locator('.asa-ai-layout')).toHaveAttribute('data-chat-theme', theme);
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: width <= 390 ? 640 : 850 });
      await download.focus();
      await download.press('Enter');
      await expect(pdfFormat).toBeFocused();
      await expect(pdfFormat).toHaveAccessibleDescription('Документ для просмотра и печати');
      await expectChatFits(page);
      const menu = (await formats.boundingBox())!;
      const trigger = (await download.boundingBox())!;
      const composer = (await page.getByRole('textbox', { name: 'Сообщение ИИ' }).boundingBox())!;
      expect(trigger.width).toBeGreaterThanOrEqual(44);
      expect(trigger.height).toBeGreaterThanOrEqual(44);
      const formatButton = (await pdfFormat.boundingBox())!;
      expect(formatButton.height).toBeGreaterThanOrEqual(44);
      expect(menu.x).toBeGreaterThanOrEqual(0);
      expect(menu.x + menu.width).toBeLessThanOrEqual(width);
      expect(menu.y).toBeGreaterThanOrEqual(0);
      expect(menu.y + menu.height).toBeLessThanOrEqual(composer.y);
      await page.screenshot({
        path: test.info().outputPath(`ai-answer-downloads-${theme}-${width}.png`),
      });
      await pdfFormat.press('Escape');
      await expect(formats).toHaveCount(0);
      await expect(download).toBeFocused();
    }
  }
  await download.click();
  await expect(pdfFormat).toBeFocused();
  const history = page.locator('.chat-scroll');
  await history.evaluate((scroll) => {
    scroll.scrollTop = 0;
  });
  await expect(formats).toHaveCount(0);
  await expect(download).toBeFocused();
  await expect.poll(() => history.evaluate((scroll) => scroll.scrollTop)).toBe(0);
  await download.click();
  const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
  await composer.click();
  await expect(formats).toHaveCount(0);
  await expect(composer).toBeFocused();
  expect(fake.requests).toHaveLength(1);
});

test('AI history is white and resizes by pointer and keyboard without page overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  await fixture(page);
  await page.goto('/#/ai');
  const sidebar = page.locator('.chat-sidebar');
  await expect(sidebar).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  const separator = page.getByRole('separator', { name: 'Ширина истории диалогов' });
  await separator.focus();
  await separator.press('End');
  await expect(separator).toHaveAttribute('aria-valuenow', '420');
  await separator.press('ArrowLeft');
  await expect(separator).toHaveAttribute('aria-valuenow', '400');
  const bounds = (await separator.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 200);
  await page.mouse.down();
  await page.mouse.move(bounds.x - 80, bounds.y + 200, { steps: 5 });
  await page.mouse.up();
  expect(Number(await separator.getAttribute('aria-valuenow'))).toBeLessThan(400);
  await expectChatFits(page);
  const width = await separator.getAttribute('aria-valuenow');
  await page.reload();
  await expect(separator).toHaveAttribute('aria-valuenow', width!);
  await page.mouse.move(900, 100);
  await separator.blur();
  await page.screenshot({ path: test.info().outputPath('ai-white-resizable-history-1440.png') });
  await page.setViewportSize({ width: 320, height: 750 });
  await expect(separator).toHaveCount(0);
  await expectChatFits(page);
});

test('AI composer uploads a real file once and restores the saved attachment after reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  const fake = await fixture(page, 'В коде указан INPUT, нужен OUTPUT.');
  const bytes = Buffer.from('void setup() { pinMode(13, INPUT); }\n');
  const hash = createHash('sha256').update(bytes).digest('hex');
  let uploadId: string | null = null;
  let uploadCount = 0;
  let sentIds: readonly string[] = [];
  await page.route(/\/api\/ai\/attachments(?:\/|$)/, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/ai/attachments' && request.method() === 'POST') {
      const descriptor = request.postDataJSON() as {
        uploadId: string;
        fileName: string;
        sizeBytes: number;
        sha256: string;
      };
      expect(descriptor).toMatchObject({
        fileName: 'sketch.ino',
        sizeBytes: bytes.length,
        sha256: hash,
      });
      expect(descriptor.uploadId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      uploadId = descriptor.uploadId;
      return route.fulfill({
        json: { uploadId, sha256: hash, state: 'reserved' },
      });
    }
    if (
      uploadId &&
      path === '/api/ai/attachments/' + uploadId + '/bytes' &&
      request.method() === 'PUT'
    ) {
      uploadCount += 1;
      expect(request.postDataBuffer()).toEqual(bytes);
      expect(request.headers()['content-type']).toBe('application/vnd.asa.ai-attachment');
      return route.fulfill({ json: { uploadId, sha256: hash, state: 'ready' } });
    }
    return route.fallback();
  });
  await page.route(/\/api\/ai\/threads\/[0-9a-f-]+\/attachments(?:\?|$)/, async (route) => {
    const ids = new URL(route.request().url()).searchParams.get('requestIds')?.split(',') ?? [];
    return route.fulfill({
      json: {
        items: ids.map((requestId) => ({
          requestId,
          attachments:
            requestId === fake.requests[0]
              ? [
                  {
                    uploadId,
                    fileName: 'sketch.ino',
                    sizeBytes: bytes.length,
                    mediaType: 'text/plain',
                    kind: 'text',
                  },
                ]
              : [],
        })),
      },
    });
  });
  await page.route('**/api/ai/threads/*/messages/stream', async (route) => {
    sentIds = (route.request().postDataJSON() as { attachmentIds?: string[] }).attachmentIds ?? [];
    return route.fallback();
  });

  fake.release();
  await page.goto('/#/ai');
  await page.locator('input[type=file][accept]').setInputFiles({
    name: 'sketch.ino',
    mimeType: 'text/plain',
    buffer: bytes,
  });
  await expect(page.locator('.chat-attachment-drafts')).toContainText('sketch.ino');
  await expect(page.locator('.chat-attachment-drafts')).toContainText('text/plain');
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Найди ошибку в коде');
  await page.getByRole('button', { name: 'Отправить сообщение' }).click();
  await expect(page.locator('.chat-attached-history')).toContainText('sketch.ino');
  expect(uploadCount).toBe(1);
  expect(uploadId).not.toBeNull();
  expect(sentIds).toEqual([uploadId]);
  expect(fake.requests).toHaveLength(1);
  await page.reload();
  await page.getByRole('button', { name: 'Найди ошибку в коде', exact: true }).click();
  await expect(page.locator('.chat-attached-history')).toContainText('sketch.ino');
  await expect(page.locator('.chat-turns')).toContainText('В коде указан INPUT, нужен OUTPUT.');
  // Reselecting the same current thread clears the rendered history; it must
  // also invalidate its loaded-ID cache so its file chips are fetched again.
  await page.getByRole('button', { name: 'Найди ошибку в коде', exact: true }).click();
  await expect(page.locator('.chat-attached-history')).toContainText('sketch.ino');
  expect(uploadCount).toBe(1);
});

test('AI clears bound file chips when a saved answer is recovered after SSE loss', async ({
  page,
}) => {
  const fake = await fixture(page, 'Ответ сохранён при обрыве сети');
  fake.setCompletion('recovery');
  const bytes = Buffer.from('pinMode(13, INPUT);\n');
  const hash = createHash('sha256').update(bytes).digest('hex');
  let uploadId: string | null = null;
  let uploads = 0;
  const sent: Array<{ message: string; attachmentIds?: readonly string[] }> = [];
  await page.route(/\/api\/ai\/attachments(?:\/|$)/, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/ai/attachments' && request.method() === 'POST') {
      const descriptor = request.postDataJSON() as { uploadId: string };
      uploadId = descriptor.uploadId;
      return route.fulfill({ json: { uploadId, sha256: hash, state: 'reserved' } });
    }
    if (
      uploadId &&
      path === '/api/ai/attachments/' + uploadId + '/bytes' &&
      request.method() === 'PUT'
    ) {
      uploads += 1;
      expect(request.postDataBuffer()).toEqual(bytes);
      return route.fulfill({ json: { uploadId, sha256: hash, state: 'ready' } });
    }
    return route.fallback();
  });
  await page.route('**/api/ai/threads/*/messages/stream', async (route) => {
    sent.push(route.request().postDataJSON() as (typeof sent)[number]);
    return route.fallback();
  });
  fake.release();
  await page.goto('/#/ai');
  await page.locator('input[type=file][accept]').setInputFiles({
    name: 'arduino.ino',
    mimeType: 'text/plain',
    buffer: bytes,
  });
  const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
  await composer.fill('Исправь код из файла');
  await page.getByRole('button', { name: 'Отправить сообщение' }).click();
  await expect(page.locator('.chat-turns')).toContainText('Ответ сохранён при обрыве сети');
  await expect(page.locator('.chat-attachment-drafts')).toHaveCount(0);
  await expect(composer).toHaveValue('');
  await expect(page.locator('.asa-ai-error')).toHaveCount(0);
  fake.setCompletion('current');
  await composer.fill('Новый вопрос без файла');
  await page.getByRole('button', { name: 'Отправить сообщение' }).click();
  await expect(page.locator('.chat-turns > article')).toHaveCount(4);
  expect(uploads).toBe(1);
  expect(sent).toHaveLength(2);
  expect(sent[0]?.attachmentIds).toEqual([uploadId]);
  expect(sent[1]?.attachmentIds).toBeUndefined();
  expect(fake.requests[1]).not.toBe(fake.requests[0]);
});

test('AI retains all attachment chips while paging over 125 user messages', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  const fake = await fixture(page);
  const threadId = randomUUID();
  fake.threads.push({ id: threadId, title: 'История файлов', updatedAt: NOW });
  const history: Message[] = Array.from({ length: 125 }, (_, index) => ({
    id: randomUUID(),
    role: 'user',
    content: 'Вопрос с номером ' + index,
    createdAt: new Date(Date.parse(NOW) - (125 - index) * 1000).toISOString(),
    requestId: randomUUID(),
  }));
  fake.messages.set(threadId, history);
  const names = new Map([
    [history[0]!.requestId, 'oldest.png'],
    [history[60]!.requestId, 'middle.png'],
    [history[124]!.requestId, 'newest.png'],
  ]);
  const fetched: string[][] = [];
  await page.route(/\/api\/ai\/threads\/[0-9a-f-]+\/attachments(?:\?|$)/, async (route) => {
    const ids = new URL(route.request().url()).searchParams.get('requestIds')?.split(',') ?? [];
    fetched.push(ids);
    return route.fulfill({
      json: {
        items: ids.map((requestId) => ({
          requestId,
          attachments: names.has(requestId)
            ? [
                {
                  uploadId: randomUUID(),
                  fileName: names.get(requestId),
                  sizeBytes: 512,
                  mediaType: 'image/png',
                  kind: 'image',
                },
              ]
            : [],
        })),
      },
    });
  });
  fake.release();
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'История файлов', exact: true }).click();
  const turns = page.locator('.chat-turns > article');
  const older = page.getByRole('button', { name: 'Загрузить предыдущие сообщения' });
  await expect(turns).toHaveCount(50);
  await expect(page.locator('.chat-attached-history')).toContainText('newest.png');
  await older.click();
  await expect(turns).toHaveCount(100);
  await expect(page.locator('.chat-attached-history')).toHaveCount(2);
  await older.click();
  await expect(turns).toHaveCount(125);
  await expect(page.locator('.chat-attached-history')).toHaveCount(3);
  const namesOnScreen = await page.locator('.chat-attached-history').allTextContents();
  expect(namesOnScreen.join(' ')).toContain('oldest.png');
  expect(namesOnScreen.join(' ')).toContain('middle.png');
  expect(namesOnScreen.join(' ')).toContain('newest.png');
  expect(fetched.every((batch) => batch.length > 0 && batch.length <= 50)).toBe(true);
  expect(new Set(fetched.flat()).size).toBe(125);
  // Reopen the same selected conversation and paginate again. All historical
  // attachments must reappear rather than remain marked loaded but hidden.
  await page.getByRole('button', { name: 'История файлов', exact: true }).click();
  await expect(turns).toHaveCount(50);
  await expect(page.locator('.chat-attached-history')).toContainText('newest.png');
  await older.click();
  await expect(turns).toHaveCount(100);
  await older.click();
  await expect(turns).toHaveCount(125);
  const reopened = (await page.locator('.chat-attached-history').allTextContents()).join(' ');
  for (const filename of ['oldest.png', 'middle.png', 'newest.png']) {
    expect(reopened).toContain(filename);
  }
});

for (const selection of ['single', 'switch', 'switch-error', 'retry'] as const) {
  test(`AI waits for selected history before sending: ${selection}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 750 });
    const fake = await fixture(page, 'Ответ после загрузки');
    const ids = [randomUUID(), randomUUID()];
    for (const [threadIndex, id] of ids.entries()) {
      fake.threads.push({ id, title: `Диалог ${threadIndex}`, updatedAt: NOW });
      fake.messages.set(
        id,
        Array.from({ length: 10 }, (_, index) => ({
          id: randomUUID(),
          role: index % 2 === 0 ? 'user' : 'assistant',
          content: `История ${threadIndex}/${index}`,
          createdAt: NOW,
          requestId: randomUUID(),
        })),
      );
    }
    const releases: (() => void)[] = [];
    await page.route('**/api/ai/threads/*/messages', async (route) => {
      const index = releases.length;
      await new Promise<void>((resolve) => releases.push(resolve));
      if (index === 0 && (selection === 'switch-error' || selection === 'retry')) {
        return route.fulfill({
          status: 503,
          json: { error: { code: 'history_unavailable', message: 'История недоступна' } },
        });
      }
      return route.fallback();
    });
    fake.release();
    await page.goto('/#/ai');
    const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
    const send = page.getByRole('button', { name: 'Отправить сообщение', exact: true });
    await composer.fill('Вопрос после истории');
    // Selection and submit happen in one JS task, before React disables send.
    await page.getByRole('button', { name: 'Диалог 0', exact: true }).evaluate((button) => {
      (button as HTMLButtonElement).click();
      document.querySelector<HTMLFormElement>('form.chat-composer')!.requestSubmit();
    });
    await expect.poll(() => releases.length).toBe(1);
    await composer.press('Enter');
    await expect(send).toBeDisabled();
    expect(fake.requests).toHaveLength(0);

    const switched = selection === 'switch' || selection === 'switch-error';
    if (switched) {
      await page.getByRole('button', { name: 'Диалог 1', exact: true }).click();
      await expect.poll(() => releases.length).toBe(2);
    }
    const firstResponse = page.waitForResponse((response) =>
      response.url().endsWith(`/threads/${ids[0]}/messages`),
    );
    releases[0]!();
    await firstResponse;
    if (switched || selection === 'retry') {
      if (selection === 'retry') {
        await expect(page.locator('.asa-ai-error')).toContainText('История недоступна');
      }
      await composer.press('Enter');
      await expect(send).toBeDisabled();
      expect(fake.requests).toHaveLength(0);
      if (selection === 'retry') {
        // Explicitly reselecting the same thread retries only its failed history GET.
        await page.getByRole('button', { name: 'Диалог 0', exact: true }).click();
        await expect.poll(() => releases.length).toBe(2);
      }
      releases[1]!();
    }
    const turns = page.locator('.chat-turns > article');
    await expect(turns).toHaveCount(10);
    await expect(turns.first()).toContainText(`История ${switched ? 1 : 0}/0`);
    await expect(send).toBeEnabled();
    await send.click();
    await expect(turns).toHaveCount(12);
    await expect(turns.first()).toContainText(`История ${switched ? 1 : 0}/0`);
    await expect(turns.last()).toContainText('Ответ после загрузки');
    expect(fake.requests).toHaveLength(1);
    expect(fake.requestThreads).toEqual([ids[switched ? 1 : 0]]);
  });
}

for (const outcome of ['current', 'legacy', 'recovery', 'stopped'] as const) {
  test(`AI preserves 80+ history on send/reload: ${outcome}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 750 });
    const fake = await fixture(page, 'Новый сохранённый ответ');
    fake.setCompletion(outcome);
    const id = randomUUID();
    fake.threads.push({ id, title: 'Длинная переписка', updatedAt: NOW });
    const history: Message[] = Array.from({ length: 120 }, (_, index) => ({
      id: randomUUID(),
      role: index % 2 === 0 ? 'user' : 'assistant',
      // Legacy done really exceeds 128 KiB, using permitted persisted lengths.
      content: `История ${index}: ` + (index % 2 === 1 ? 'я'.repeat(8000) : 'вопрос'),
      createdAt: new Date(Date.parse(NOW) - (120 - index) * 1000).toISOString(),
      requestId: randomUUID(),
      state: 'complete',
    }));
    fake.messages.set(id, history);
    expect(JSON.stringify(history.slice(-80)).length).toBeGreaterThan(128 * 1024);
    fake.release();
    await page.goto('/#/ai');
    await page.getByRole('button', { name: 'Длинная переписка', exact: true }).click();
    const turns = page.locator('.chat-turns > article');
    const older = page.getByRole('button', { name: 'Загрузить предыдущие сообщения' });
    const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
    const send = page.getByRole('button', { name: 'Отправить сообщение' });
    await expect(turns).toHaveCount(50);
    await older.click();
    await expect(turns).toHaveCount(100);
    await expect(turns.first()).toContainText('История 20:');
    await composer.fill('Продолжить длинную переписку');
    await send.click();
    await expect(composer).toBeEnabled();
    await expect(composer).toHaveValue('');
    await expect(turns).toHaveCount(102);
    await expect(turns.first()).toContainText('История 20:');
    await expect(turns.last()).toContainText('Новый сохранённый ответ');
    // A valid large completion must succeed through SSE, without a hidden
    // history-recovery GET masking a parser failure.
    expect(fake.historyCursors).toHaveLength(2);
    expect(fake.receiptReads).toEqual(outcome === 'recovery' ? fake.requests : []);
    if (outcome === 'stopped') await expect(turns.last()).toContainText('Ответ не завершён.');
    await expect(page.locator('.asa-ai-error')).toHaveCount(0);
    await older.click();
    await expect(turns).toHaveCount(122);
    // Recovery must not move the cursor back to its newest 50-message page.
    expect(fake.historyCursors.at(-1)).toBe(history[20]!.id);
    await expect(turns.first()).toContainText('История 0:');
    await expect(older).toHaveCount(0);
    await composer.fill('Ещё один вопрос');
    await send.click();
    await expect(composer).toBeEnabled();
    await expect(turns).toHaveCount(124);
    await expect(older).toHaveCount(0);
    await expect(turns.first()).toContainText('История 0:');
    expect(fake.requests).toHaveLength(2);
    await page.reload();
    // The fixture auto-titles on send.
    await page.getByRole('button', { name: 'Ещё один вопрос', exact: true }).click();
    await expect(turns).toHaveCount(50);
    await older.click();
    await expect(turns).toHaveCount(100);
    await older.click();
    await expect(turns).toHaveCount(124);
    await expect(turns.first()).toContainText('История 0:');
    await expect(turns.last()).toContainText('Новый сохранённый ответ');
    await expect(older).toHaveCount(0);
    expect(fake.requests).toHaveLength(2);
  });
}

test('AI pending and stopped replays keep request identity and state', async ({ page }) => {
  const fake = await fixture(page);
  fake.setCompletion('pending');
  fake.release();
  await page.goto('/#/ai');
  const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
  const send = page.getByRole('button', { name: 'Отправить сообщение' });
  const turns = page.locator('.chat-turns > article');
  await composer.fill('Запрос без завершённого ответа');
  await send.click();
  await expect(composer).toBeEnabled();
  await expect(send).toBeEnabled({ timeout: 12_000 });
  await expect(turns).toHaveCount(1);
  await expect(page.locator('.asa-ai-error')).toBeVisible();
  fake.setCompletion('current');
  await composer.fill('Запрос без завершённого ответа');
  await send.click();
  await expect(composer).toBeEnabled();
  await expect(page.locator('.asa-ai-error')).toHaveText(
    'Сообщение сохранено, но ответ пока не завершён. Повторная отправка этого сообщения не запустит модель заново. Можно отправить новое уточнение.',
  );
  await expect(page.locator('.asa-ai-error')).not.toContainText('Запрос уже был принят');
  await expect(composer).toHaveValue('Запрос без завершённого ответа');
  await expect(turns).toHaveCount(1);
  expect(fake.requests[1]).toBe(fake.requests[0]);
  fake.messages.get(fake.threads[0]!.id)!.push({
    id: randomUUID(),
    role: 'assistant',
    content: 'Сохранённая часть ответа',
    createdAt: NOW,
    requestId: fake.requests[0]!,
    state: 'stopped',
  });
  await send.click();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue('');
  await expect(turns).toHaveCount(2);
  await expect(turns.last()).toContainText('Ответ не завершён.');
  await expect(page.locator('.asa-ai-error')).toHaveCount(0);
  expect(new Set(fake.requests).size).toBe(1);
});

for (const scenario of ['empty', 'existing', 'server-error', 'network-error'] as const) {
  test(`AI pending new-chat blocks duplicate creation and send: ${scenario}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 750 });
    const fake = await fixture(page);
    await page.goto('/#/ai');
    const newChat = page
      .locator('.chat-sidebar-actions')
      .getByRole('button', { name: 'Новый чат', exact: true });
    const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
    const send = page.getByRole('button', { name: 'Отправить сообщение' });
    await expect(newChat).toBeEnabled();
    if (scenario === 'existing') {
      await newChat.click();
      await expect(
        page
          .getByRole('navigation', { name: 'Диалоги' })
          .getByRole('button', { name: 'Новый чат', exact: true }),
      ).toHaveCount(1);
      await expect(newChat).toBeEnabled();
    }
    await composer.fill('Черновик до создания чата');
    let releaseCreate = (): void => undefined;
    const pendingCreate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    let createPosts = 0;
    await page.route('**/api/ai/threads', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      createPosts += 1;
      if (createPosts === 1) {
        await pendingCreate;
        if (scenario === 'network-error') return route.abort('failed');
        if (scenario === 'server-error') {
          return route.fulfill({
            status: 503,
            json: { error: { code: 'unavailable', message: 'Создание чата недоступно' } },
          });
        }
      }
      return route.fallback();
    });
    try {
      // One browser task also exercises the synchronous guard before React can
      // render disabled controls. requestSubmit bypasses the disabled send button.
      await newChat.evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
        document.querySelector<HTMLFormElement>('.chat-composer')!.requestSubmit();
      });
      await expect(newChat).toBeDisabled();
      await expect(composer).toBeDisabled();
      await expect(send).toBeDisabled();
      await expect.poll(() => createPosts).toBe(1);
      expect(fake.requests).toHaveLength(0);
      await expect(page.getByTestId('ai-pending-message')).toHaveCount(0);
      // A later submit while POST is still pending must also do nothing.
      await composer.evaluate((input: HTMLTextAreaElement) => input.form!.requestSubmit());
      releaseCreate();
      await expect(newChat).toBeEnabled();
      await expect(composer).toBeEnabled();
      await expect(send).toBeEnabled();
      await expect(composer).toHaveValue('Черновик до создания чата');
      expect(createPosts).toBe(1);
      expect(fake.requests).toHaveLength(0);
      if (scenario.endsWith('error')) {
        await expect(page.getByRole('alert').and(page.locator('.asa-ai-error'))).toBeVisible();
        await newChat.click();
        await expect(newChat).toBeEnabled();
        expect(createPosts).toBe(2);
      }
      const createdId = fake.threads[0]!.id;
      fake.release();
      await send.click();
      await expect(page.getByText('Arduino — это платформа для электроники.')).toBeVisible();
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveValue('');
      await expect(newChat).toBeEnabled();
      expect(fake.requestThreads).toEqual([createdId]);
      expect(createPosts).toBe(scenario.endsWith('error') ? 2 : 1);
    } finally {
      releaseCreate();
      fake.release();
    }
  });
}

for (const outcome of ['current', 'other', 'server-error', 'network-error'] as const) {
  test(`AI pending deletion serializes chat actions and preserves unrelated state: ${outcome}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 750 });
    const fake = await fixture(page);
    const currentId = randomUUID();
    const otherId = randomUUID();
    fake.threads.push(
      { id: currentId, title: 'Текущий проект', updatedAt: NOW },
      { id: otherId, title: 'Другой проект', updatedAt: NOW },
    );
    fake.messages.set(currentId, []);
    fake.messages.set(otherId, []);
    const deleteId = outcome === 'other' ? otherId : currentId;
    let releaseDelete = (): void => undefined;
    const pendingDelete = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    let deleteCalls = 0;
    let createCalls = 0;
    await page.route(`**/api/ai/threads/${deleteId}`, async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      deleteCalls++;
      await pendingDelete;
      if (outcome === 'network-error') return route.abort('failed');
      if (outcome === 'server-error') {
        return route.fulfill({
          status: 503,
          json: { error: { code: 'delete_unavailable', message: 'Удаление временно недоступно' } },
        });
      }
      return route.fallback();
    });
    await page.route('**/api/ai/threads', async (route) => {
      if (route.request().method() === 'POST') createCalls++;
      return route.fallback();
    });
    await page.goto('/#/ai');
    const sidebar = page.getByRole('dialog', { name: 'История диалогов' });
    await sidebar.getByRole('button', { name: 'Текущий проект', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
    await composer.fill('Сохранить черновик проекта');
    const send = page.getByRole('button', { name: 'Отправить сообщение' });
    await expect(send).toBeEnabled();
    const newChat = page.getByRole('button', { name: 'Создать новый диалог' });
    await sidebar
      .getByRole('button', {
        name: 'Действия: ' + (outcome === 'other' ? 'Другой проект' : 'Текущий проект'),
      })
      .click();
    await sidebar
      .getByRole('button', {
        name: 'Удалить: ' + (outcome === 'other' ? 'Другой проект' : 'Текущий проект'),
      })
      .click();
    const confirmation = sidebar.getByRole('button', { name: 'Удалить', exact: true });
    try {
      // The same task attempts duplicate deletion, creation and form submission
      // before React can make all affected controls disabled.
      await confirmation.evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
        document.querySelector<HTMLButtonElement>('.asa-ai-new-chat')!.click();
        document.querySelector<HTMLButtonElement>('.chat-sidebar-actions > button')!.click();
        document.querySelector<HTMLFormElement>('.chat-composer')!.requestSubmit();
      });
      await expect.poll(() => deleteCalls).toBe(1);
      await expect(confirmation).toBeDisabled();
      await expect(newChat).toBeDisabled();
      await expect(composer).toBeDisabled();
      await expect(send).toBeDisabled();
      await expect(composer).toHaveValue('Сохранить черновик проекта');
      await composer.evaluate((input: HTMLTextAreaElement) => input.form!.requestSubmit());
      expect(createCalls).toBe(0);
      expect(fake.requests).toHaveLength(0);
      releaseDelete();
      await expect(newChat).toBeEnabled();
      await expect(composer).toBeEnabled();
      expect(deleteCalls).toBe(1);
      expect(createCalls).toBe(0);
      if (outcome === 'current') {
        await expect(page.locator('.asa-ai-current-title')).toHaveText('Новый диалог');
        await expect(composer).toHaveValue('');
        await expect(
          sidebar.getByRole('button', { name: 'Текущий проект', exact: true }),
        ).toHaveCount(0);
      } else {
        await expect(page.locator('.asa-ai-current-title')).toHaveText('Текущий проект');
        await expect(composer).toHaveValue('Сохранить черновик проекта');
        await expect(send).toBeEnabled();
      }
      if (outcome.endsWith('error')) {
        await expect(page.locator('.chat-main').getByRole('alert')).toBeVisible();
        expect(fake.threads).toHaveLength(2);
        await sidebar.getByRole('button', { name: 'Отмена', exact: true }).click();
      } else {
        expect(fake.threads.map((thread) => thread.id)).not.toContain(deleteId);
      }
      // Completion unlocks the normal creation/send flow; a previous DELETE
      // must not clear the newly selected conversation or its response.
      await newChat.click();
      await expect(composer).toBeEnabled();
      const createdId = fake.threads[0]!.id;
      expect(createCalls).toBe(1);
      await composer.fill('Сообщение нового диалога');
      fake.release();
      await send.click();
      await expect(page.getByText('Arduino — это платформа для электроники.')).toBeVisible();
      expect(fake.requestThreads).toEqual([createdId]);
      await expect(page.locator('.asa-ai-current-title')).toHaveText('Сообщение нового диалога');
    } finally {
      releaseDelete();
      fake.release();
    }
  });
}

async function expectChatFits(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.locator('.asa-ai-layout').evaluate((root) => {
        const main = root.querySelector('.chat-main')!;
        const conversations = root.querySelectorAll('.chat-scroll, .chat-start-state');
        const mainBounds = main.getBoundingClientRect();
        const isEmpty = root.querySelector('.asa-ai-chat')!.classList.contains('is-empty');
        const dock = root.querySelector('.chat-composer-dock')!.getBoundingClientRect();
        const textarea = root.querySelector('textarea')!.getBoundingClientRect();
        const body = root.querySelector('.chat-scroll, .chat-start-state')!.getBoundingClientRect();
        const bounds = root.getBoundingClientRect();
        const viewportBottom = visualViewport
          ? visualViewport.offsetTop + visualViewport.height
          : innerHeight;
        const checks = {
          pageWidth: document.documentElement.scrollWidth <= innerWidth,
          chatWidth: root.scrollWidth <= root.clientWidth + 1,
          mainWidth: main.scrollWidth <= main.clientWidth + 1,
          conversationWidth: [...conversations].every(
            (node) => node.scrollWidth <= node.clientWidth,
          ),
          chatLeft: bounds.left >= 0,
          chatRight: bounds.right <= innerWidth + 1,
          composerBottom: dock.bottom <= viewportBottom + 1,
          conversationBottom: isEmpty || body.bottom <= dock.top + 1,
          inputTop: textarea.top >= bounds.top,
          centeredOnEmpty:
            !isEmpty ||
            Math.abs((dock.top + dock.bottom - mainBounds.top - mainBounds.bottom) / 2) <= 15,
          noDuplicateToolbar: root.querySelector('.chat-toolbar') === null,
          modelInComposer: !!root.querySelector('.chat-composer .asa-ai-model-picker'),
          inputLeft: textarea.left >= bounds.left,
          inputRight: textarea.right <= bounds.right,
          inputBottom: textarea.bottom <= dock.bottom,
        };
        return Object.entries(checks)
          .filter(([, passed]) => !passed)
          .map(([check]) => check);
      }),
    )
    .toEqual([]);
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 390, 600, 768, 1024, 1120, 1440]) {
    test(`AI creation workspace fits ${width}px in ${theme} theme`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width, height: 750 });
      const fake = await fixture(page);
      await page.goto('/#/ai');
      if (theme === 'dark') {
        await page.getByRole('button', { name: 'Тёмная тема чата' }).click();
      }
      await expect(page.locator('.asa-ai-layout')).toHaveAttribute('data-chat-theme', theme);
      await expect(page.locator('.chat-start-state')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Модель ИИ' })).toBeVisible();
      await expect(page.locator('summary.chat-attach-button')).toBeVisible();
      await expect(page.locator('.asa-ai-layout')).toHaveCSS(
        'background-color',
        theme === 'dark' ? 'rgb(29, 29, 31)' : 'rgb(255, 255, 255)',
      );
      await expectChatFits(page);
      await page.screenshot({ path: test.info().outputPath(`ai-empty-${theme}-${width}.png`) });
      const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
      await composer.focus();
      await composer.fill('Помоги написать или улучшить код. Я хочу сделать: ');
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue('Помоги написать или улучшить код. Я хочу сделать: ');
      expect(fake.requests).toHaveLength(0);
      expect(fake.threads).toHaveLength(0);
      await composer.fill('Черновик\n' + 'Строка проекта\n'.repeat(14));
      const inputBounds = await composer.boundingBox();
      expect(inputBounds!.height).toBeLessThanOrEqual(160);
      expect(await composer.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
      await expectChatFits(page);
      if (width >= 1120) {
        const expanded = await page.locator('.chat-main').boundingBox();
        await page.getByRole('button', { name: 'Свернуть историю', exact: true }).click();
        const toggle = page.getByRole('button', { name: 'Открыть историю диалогов' });
        await expect(toggle).toBeFocused();
        const collapsed = await page.locator('.chat-main').boundingBox();
        expect(collapsed!.width).toBeGreaterThan(expanded!.width + 250);
        await expectChatFits(page);
        await toggle.click();
        await expect(page.getByRole('button', { name: 'Свернуть историю' })).toBeVisible();
      }
    });
  }
}

test('AI long draft contracts with the keyboard visual viewport and remains editable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 750 });
  const fake = await fixture(page);
  await page.goto('/#/ai');
  const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
  const send = page.getByRole('button', { name: 'Отправить сообщение' });
  const draft = 'Строка проекта\n'.repeat(40);
  await composer.fill(draft);
  await expect(composer).toHaveCSS('height', '160px');
  for (const height of [350, 300]) {
    // Desktop automation has no OS keyboard. Shrink only visualViewport to
    // exercise the keyboard listener while the layout viewport stays at 750px.
    await page.evaluate((height) => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, 'height', { configurable: true, value: height });
      viewport.dispatchEvent(new Event('resize'));
    }, height);
    await expectChatFits(page);
    await expect.poll(() => composer.evaluate((node) => node.clientHeight)).toBeLessThan(160);
    expect(await composer.evaluate((node) => node.clientHeight)).toBeGreaterThanOrEqual(32);
    expect(await composer.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    await composer.press('ControlOrMeta+End');
    await composer.press('x');
    await expect(composer).toHaveValue(draft + 'x');
    expect(await composer.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    const button = await send.boundingBox();
    expect(button!.y + button!.height).toBeLessThanOrEqual(height);
    expect(button!.y).toBeGreaterThanOrEqual(0);
    await expect(send).toBeInViewport({ ratio: 1 });
    await composer.fill(draft);
  }
  await page.evaluate(() => {
    Reflect.deleteProperty(window.visualViewport!, 'height');
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  await expect(composer).toHaveCSS('height', '160px');
  await expectChatFits(page);
  expect(fake.requests).toHaveLength(0);
});

for (const width of [320, 600, 1440]) {
  for (const action of ['rename', 'delete', 'pagination', 'new-chat'] as const) {
    test(`AI history ${action} failure stays accessible at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 750 });
      const fake = await fixture(page);
      const id = randomUUID();
      fake.threads.push({ id, title: 'Схема проекта', updatedAt: NOW });
      fake.messages.set(id, []);
      const failure = `Не удалось выполнить действие: ${action}`;
      await page.route(/\/api\/ai\/threads(?:\?.*)?$/, (route) => {
        const request = route.request();
        if (
          (action === 'new-chat' && request.method() === 'POST') ||
          (action === 'pagination' && new URL(request.url()).searchParams.has('beforeId'))
        ) {
          return route.fulfill({
            status: 503,
            json: { error: { code: 'history_action_failed', message: failure } },
          });
        }
        if (request.method() !== 'GET') return route.fallback();
        return route.fulfill({ json: { items: fake.threads, nextCursor: { at: NOW, id } } });
      });
      await page.route(`**/api/ai/threads/${id}`, (route) =>
        route.fulfill({
          status: 503,
          json: { error: { code: 'history_action_failed', message: failure } },
        }),
      );
      await page.goto('/#/ai');
      const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
      await composer.fill('Сохранить черновик');
      const toggle = page.getByRole('button', { name: 'Открыть историю диалогов' });
      const dialog = page.getByRole('dialog', { name: 'История диалогов' });
      if (width < 1120) await toggle.click();
      await expect(dialog).toBeVisible();
      if (action === 'rename') {
        await dialog.getByRole('button', { name: 'Действия: Схема проекта' }).click();
        await dialog.getByRole('button', { name: 'Переименовать: Схема проекта' }).click();
        await dialog.getByRole('textbox', { name: 'Новое название диалога' }).fill('Новое имя');
        await dialog.getByRole('button', { name: 'Сохранить', exact: true }).click();
      } else if (action === 'delete') {
        await dialog.getByRole('button', { name: 'Действия: Схема проекта' }).click();
        await dialog.getByRole('button', { name: 'Удалить: Схема проекта' }).click();
        await dialog.getByRole('button', { name: 'Удалить', exact: true }).click();
      } else if (action === 'pagination') {
        await dialog.getByRole('button', { name: 'Показать больше диалогов' }).click();
      } else {
        await dialog.getByRole('button', { name: 'Новый чат', exact: true }).click();
      }
      if (width < 1120) {
        const alert = dialog.getByRole('alert');
        await expect(alert).toHaveText(failure);
        await expect(alert).toBeInViewport({ ratio: 1 });
        expect(await dialog.evaluate((node) => node.matches(':modal'))).toBe(true);
        await page.keyboard.press('Tab');
        expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(toggle).toBeFocused();
        await expect(page.locator('.chat-main').getByRole('alert')).toContainText(failure);
        await toggle.click();
        await expect(dialog.getByRole('alert')).toHaveText(failure);
        await dialog.getByRole('button', { name: 'Закрыть историю', exact: true }).click();
        await expect(toggle).toBeFocused();
      } else {
        await expect(dialog.getByRole('alert')).toHaveCount(0);
        await expect(page.locator('.chat-main').getByRole('alert')).toContainText(failure);
      }
      await expect(composer).toHaveValue('Сохранить черновик');
      expect(fake.threads).toEqual([{ id, title: 'Схема проекта', updatedAt: NOW }]);
      expect(fake.requests).toHaveLength(0);
    });
  }
}

test('AI Escape closes mobile history and clears a search typed after the drawer opened', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 750 });
  const fake = await fixture(page);
  const id = randomUUID();
  fake.threads.push({ id, title: 'Схема проекта', updatedAt: NOW });
  fake.messages.set(id, []);
  // The common UI fixture does not filter search requests on the server.
  // Model the genuine search endpoint here; clearing q must fall through to
  // the original fixture and restore the regular conversation list.
  await page.route(/\/api\/ai\/threads\?/, (route) => {
    if (!new URL(route.request().url()).searchParams.get('q')) return route.fallback();
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/#/ai');
  const toggle = page.getByRole('button', { name: 'Открыть историю диалогов' });
  const dialog = page.getByRole('dialog', { name: 'История диалогов' });
  await toggle.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Поиск по чатам' }).click();
  await dialog.getByRole('searchbox', { name: 'Найти диалог' }).fill('Нет такого текста');
  await expect(dialog.getByText('Ничего не найдено в истории')).toBeVisible();
  // The Escape is handled by the modal after focus leaves the search panel.
  // Its listener must clear the hook's live query, not a stale render value.
  await dialog.getByRole('button', { name: 'Новый чат' }).focus();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await toggle.click();
  await expect(dialog.getByRole('searchbox', { name: 'Найти диалог' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Схема проекта', exact: true })).toBeVisible();
  expect(fake.requests).toHaveLength(0);
});

test('AI composer sends with Enter, adds a line with Shift+Enter and respects IME', async ({
  page,
}) => {
  await page.setViewportSize({ width: 600, height: 750 });
  const fake = await fixture(page, 'Ответ на многострочный вопрос');
  fake.release();
  await page.goto('/#/ai');
  const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
  await composer.fill('Первая строка');
  await composer.press('End');
  await composer.press('Shift+Enter');
  await composer.press('x');
  await expect(composer).toHaveValue('Первая строка\nx');
  expect(fake.requests).toHaveLength(0);
  await composer.dispatchEvent('compositionstart', { data: '' });
  const prevented = await composer.evaluate((node) => {
    const event = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    node.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(false);
  await composer.dispatchEvent('compositionend', { data: 'x' });
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue('Первая строка\nx');
  expect(fake.requests).toHaveLength(0);
  expect(fake.threads).toHaveLength(0);
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
  await expect(page.locator('.chat-user-bubble')).toHaveText('Первая строка\nx');
  await expect(page.locator('.chat-turn-assistant')).toContainText('Ответ на многострочный вопрос');
  expect(fake.requests).toHaveLength(1);
  await expect(composer).toBeFocused();
  await page.keyboard.type('Второй вопрос без щелчка');
  await page.keyboard.press('Enter');
  await expect(page.locator('.chat-user-bubble').last()).toHaveText('Второй вопрос без щелчка');
  await expect.poll(() => fake.requests.length).toBe(2);
  await expect(composer).toBeFocused();
});

test.describe('AI history touch backdrop', () => {
  test.use({ hasTouch: true });

  test('tap dismisses without activating the send control underneath and allows reopening', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 750 });
    const fake = await fixture(page);
    await page.goto('/#/ai');
    const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
    await composer.fill('Черновик под историей');
    const send = page.getByRole('button', { name: 'Отправить сообщение' });
    await expect(send).toBeEnabled();
    const button = (await send.boundingBox())!;
    const toggle = page.getByRole('button', { name: 'Открыть историю диалогов' });
    const dialog = page.getByRole('dialog', { name: 'История диалогов' });
    await toggle.tap();
    await expect(dialog).toBeVisible();
    const drawer = (await dialog.boundingBox())!;
    const point = { x: button.x + button.width - 4, y: button.y + button.height / 2 };
    expect(point.x).toBeGreaterThan(drawer.x + drawer.width);
    // Record any event delivered through the modal to the actual underlying UI.
    await page.locator('.chat-main').evaluate((main) => {
      main.setAttribute('data-backdrop-actions', '0');
      for (const type of ['touchstart', 'pointerdown', 'click', 'submit']) {
        main.addEventListener(type, () => {
          main.setAttribute(
            'data-backdrop-actions',
            String(Number(main.getAttribute('data-backdrop-actions')) + 1),
          );
        });
      }
    });
    await page.touchscreen.tap(point.x, point.y);
    await expect(dialog).toBeHidden();
    await expect(toggle).toBeFocused();
    await expect(page.locator('.chat-main')).toHaveAttribute('data-backdrop-actions', '0');
    await expect(composer).toHaveValue('Черновик под историей');
    expect(fake.requests).toHaveLength(0);
    expect(fake.threads).toHaveLength(0);
    await toggle.tap();
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('button', { name: 'Закрыть историю', exact: true }),
    ).toBeFocused();
  });
});

test('AI history drawer traps focus, paginates and closes after selection on narrow screens', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const fake = await fixture(page);
  const id = randomUUID();
  fake.threads.push({ id, title: 'Схема проекта', updatedAt: NOW });
  fake.messages.set(id, []);
  const olderId = randomUUID();
  fake.messages.set(olderId, []);
  const pages: (string | null)[] = [];
  await page.route(/\/api\/ai\/threads(?:\?.*)?$/, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const params = new URL(route.request().url()).searchParams;
    const cursor = params.get('beforeId');
    pages.push(cursor);
    if (params.get('q')) return route.fulfill({ json: { items: [], nextCursor: null } });
    return route.fulfill({
      json: cursor
        ? { items: [{ id: olderId, title: 'Ранний диалог', updatedAt: NOW }], nextCursor: null }
        : { items: fake.threads, nextCursor: { at: NOW, id } },
    });
  });
  await page.goto('/#/ai');
  const toggle = page.getByRole('button', { name: 'Открыть историю диалогов' });
  const dialog = page.getByRole('dialog', { name: 'История диалогов' });
  await expect(dialog).toBeHidden();
  await toggle.click();
  const close = dialog.getByRole('button', { name: 'Закрыть историю', exact: true });
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Показать больше диалогов' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await dialog.getByRole('button', { name: 'Показать больше диалогов' }).click();
  await expect(dialog.getByRole('button', { name: 'Ранний диалог', exact: true })).toBeVisible();
  // React StrictMode can replay the initial read. Pagination must still request
  // its exact cursor once and must not create a second page request.
  expect(pages.filter((cursor) => cursor !== null)).toEqual([id]);
  await expect(dialog.getByRole('searchbox', { name: 'Найти диалог' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Поиск по чатам' }).click();
  await dialog.getByRole('searchbox', { name: 'Найти диалог' }).fill('Не существует');
  await expect(dialog.getByText('Ничего не найдено в истории')).toBeVisible();
  // Escape must work after tabbing to the close control, not just from the input.
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Закрыть поиск' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('searchbox', { name: 'Найти диалог' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Поиск по чатам' })).toBeFocused();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(toggle).toBeFocused();
  await toggle.click();
  await expect(dialog.getByRole('searchbox', { name: 'Найти диалог' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Поиск по чатам' }).click();
  await dialog.getByRole('searchbox', { name: 'Найти диалог' }).fill('');
  await page.screenshot({ path: test.info().outputPath('ai-history-drawer-320.png') });
  await dialog.getByRole('button', { name: 'Схема проекта', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.asa-ai-current-title')).toHaveText('Схема проекта');
  await expectChatFits(page);
  await toggle.click();
  // A native dialog backdrop receives outside clicks, including the narrow
  // strip left available on a 320px screen.
  await page.mouse.click(315, 400);
  await expect(dialog).toBeHidden();
  await expect(toggle).toBeFocused();
});

test('AI preserves automatic portal collapse as chat history closes and the screen shrinks', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  await fixture(page);
  await page.goto('/#/ai');
  await expect(page.locator('.portal-sidebar')).toHaveClass(/collapsed/);
  const expandSite = page.getByRole('button', { name: 'Развернуть боковую панель' });
  await expect(expandSite).toBeVisible();
  await expandSite.click();
  await expect(page.locator('.portal-sidebar')).not.toHaveClass(/collapsed/);
  await expect(page.getByRole('button', { name: 'Открыть историю диалогов' })).toBeVisible();
  await page.getByRole('button', { name: 'Свернуть боковую панель' }).click();
  await expect(page.locator('.portal-sidebar')).toHaveClass(/collapsed/);
  await page.getByRole('button', { name: 'Открыть историю диалогов' }).click();
  await page.getByRole('button', { name: 'Свернуть историю' }).click();
  for (const viewport of [
    { width: 1024, height: 750 },
    { width: 600, height: 750 },
    { width: 390, height: 640 },
    { width: 320, height: 480 },
    { width: 768, height: 400 },
  ]) {
    await page.setViewportSize(viewport);
    await expectChatFits(page);
    await page
      .getByRole('textbox', { name: 'Сообщение ИИ' })
      .fill('Черновик после изменения ширины');
    await page.getByRole('button', { name: 'Открыть историю диалогов' }).click();
    await expect(page.getByRole('dialog', { name: 'История диалогов' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expectChatFits(page);
    await page.screenshot({ path: test.info().outputPath(`ai-collapsed-${viewport.width}.png`) });
  }

  // Crossing the desktop breakpoint must not reopen history while ASA is open.
  await page.setViewportSize({ width: 1024, height: 850 });
  await page.getByRole('button', { name: 'Развернуть боковую панель' }).click();
  await expect(page.locator('.portal-sidebar')).not.toHaveClass(/collapsed/);
  await page.setViewportSize({ width: 1440, height: 850 });
  const historyButton = page.getByRole('button', { name: 'Открыть историю диалогов' });
  await expect(historyButton).toBeVisible();
  await expectChatFits(page);
  // Opening chat history deliberately gives it the width by collapsing ASA.
  await historyButton.click();
  await expect(page.locator('.portal-sidebar')).toHaveClass(/collapsed/);
  await expect(page.getByRole('button', { name: 'Свернуть историю' })).toBeVisible();
  await expectChatFits(page);
});

test('AI confines long code and tables to message scrollers and copies the original source', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const source = `const project = "${'x'.repeat(400)}";`;
  const answer = [
    '```js',
    source,
    '```',
    '',
    '| Компонент | ' + 'Название | '.repeat(12),
    '| --- | ' + '--- | '.repeat(12),
    '| Arduino | ' + 'Значение | '.repeat(12),
    '',
    'https://example.test/' + 'long-path'.repeat(60),
  ].join('\n');
  const fake = await fixture(page, answer);
  fake.release();
  await page.goto('/#/ai');
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Покажи исходный код');
  await page.getByRole('button', { name: 'Отправить сообщение' }).click();
  const copyCode = page.getByRole('button', { name: 'Копировать код' });
  await expect(copyCode).toBeVisible();
  await expectChatFits(page);
  expect(
    await page
      .locator('.asa-ai-code-block pre')
      .evaluate((node) => node.scrollWidth > node.clientWidth),
  ).toBe(true);
  expect(
    await page
      .locator('.asa-ai-table-scroll')
      .evaluate((node) => node.scrollWidth > node.clientWidth),
  ).toBe(true);
  await copyCode.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(source);
  await page
    .locator('.chat-turn-assistant .chat-message-actions')
    .getByRole('button', { name: 'Копировать', exact: true })
    .click();
  // The native Windows clipboard exposes CRLF; compare the same text across hosts.
  await expect
    .poll(async () =>
      (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n'),
    )
    .toBe(answer);
  await page.screenshot({ path: test.info().outputPath('ai-long-source-320.png') });
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`generation feedback keeps history readable and the stop target still: ${reducedMotion}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion });
    const fake = await fixture(page);
    const savedTitle = 'Сохранённый разговор до текущей генерации';
    fake.threads.push({ id: randomUUID(), title: savedTitle, updatedAt: NOW });
    await page.goto('/#/ai');
    const saved = page.getByRole('button', { name: savedTitle, exact: true });
    await expect(saved).toHaveCSS('opacity', '1');
    await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Что такое Arduino?');
    await page.getByRole('button', { name: 'Отправить сообщение', exact: true }).click();
    const stop = page.getByRole('button', { name: 'Остановить генерацию', exact: true });
    await expect(stop).toBeEnabled();
    await expect(saved).toBeDisabled();
    await expect(saved).toHaveCSS('opacity', '1');
    await expect(page.getByRole('button', { name: 'Новый чат', exact: true })).toHaveCSS(
      'opacity',
      '1',
    );
    expect(await stop.evaluate((node) => getComputedStyle(node, '::after').animationName)).toBe(
      reducedMotion === 'reduce' ? 'none' : 'ai-stop-ring-orbit',
    );
    expect(await stop.evaluate((node) => getComputedStyle(node, '::after').pointerEvents)).toBe(
      'none',
    );
    expect(await stop.evaluate((node) => getComputedStyle(node).animationName)).toBe('none');
    expect(
      await stop.evaluate((node) => getComputedStyle(node.closest('form')!).animationName),
    ).toBe('none');
    await expect(stop).toHaveCSS('transform', 'none');
    await page.getByRole('button', { name: 'Тёмная тема чата' }).click();
    const chosenTheme = page.getByRole('button', { name: 'Светлая тема чата' });
    await expect(chosenTheme).toBeFocused();
    fake.release();
    await expect(stop).toHaveCount(0);
    await expect(saved).toBeEnabled();
    await expect(chosenTheme).toBeFocused();
  });
}

test('AI stop control saves a stopped reply and unlocks the composer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  const fake = await fixture(page, 'Сохранённая часть ответа');
  let stopRequests = 0;
  await page.route('**/requests/*/stop', async (route) => {
    stopRequests += 1;
    fake.setCompletion('stopped');
    fake.release();
    await route.fulfill({ json: { stopped: true } });
  });
  await page.goto('/#/ai');
  const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
  await composer.fill('Придумай проект');
  await page.getByRole('button', { name: 'Отправить сообщение' }).click();
  await expect(page.getByTestId('ai-pending-message')).toBeVisible();
  await expect.poll(() => fake.requests.length).toBe(1);
  await expectChatFits(page);
  await page.getByRole('button', { name: 'Остановить генерацию' }).click();
  await expect(page.getByText('Ответ не завершён.')).toBeVisible();
  await expect(composer).toBeEnabled();
  await expect(composer).toBeFocused();
  expect(stopRequests).toBe(1);
  expect(fake.requests).toHaveLength(1);
  await expectChatFits(page);
});

for (const width of [1440, 1024, 600, 390, 320]) {
  test(`AI text chat shows pending, model reply and saved history at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 750 });
    const fake = await fixture(page);
    await page.goto('/#/ai');
    await expect(page.locator('.chat-start-state')).toBeVisible();
    await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Что такое Arduino?');
    await page.getByRole('button', { name: 'Отправить сообщение' }).click();
    await expect(page.getByTestId('ai-pending-message')).toContainText('Что такое Arduino?');
    await expect(
      page.getByRole('status', { name: '' }).filter({ hasText: 'Обдумываю ответ…' }),
    ).toBeVisible();
    fake.release();
    await expect(page.getByText('Arduino — это платформа для электроники.')).toBeVisible();
    expect(fake.requests).toHaveLength(1);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await page.screenshot({ path: test.info().outputPath(`ai-chat-${width}.png`) });
    await page.reload();
    if (width < 1120) {
      await page.getByRole('button', { name: 'Открыть историю диалогов' }).click();
    }
    await page.getByRole('button', { name: 'Что такое Arduino?', exact: true }).click();
    await expect(page.getByText('Arduino — это платформа для электроники.')).toBeVisible();
    expect(fake.requests).toHaveLength(1);
  });
}

test('AI user message actions copy the saved text and prepare an editable new request', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (text: string) => {
          (window as Window & { copiedMessage?: string }).copiedMessage = text;
          return Promise.resolve();
        },
      },
    });
  });
  const fake = await fixture(page);
  await page.goto('/#/ai');
  const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
  await composer.fill('Исходный вопрос');
  await page.getByRole('button', { name: 'Отправить сообщение' }).click();
  fake.release();
  const turn = page.locator('.chat-turn-user').filter({ hasText: 'Исходный вопрос' }).first();
  await expect(turn.locator('time')).toHaveAttribute('datetime', NOW);
  await turn.getByRole('button', { name: 'Копировать', exact: true }).click();
  expect(
    await page.evaluate(() => (window as Window & { copiedMessage?: string }).copiedMessage),
  ).toBe('Исходный вопрос');
  await composer.fill('Другой черновик');
  await turn.getByRole('button', { name: 'Изменить', exact: true }).click();
  await expect(composer).toHaveValue('Исходный вопрос');
  expect(fake.requests).toHaveLength(1);
  await expect(turn.locator('.chat-user-bubble')).toHaveText('Исходный вопрос');
});

test('Platform admin saves a separate cloud key without exposing it to the page', async ({
  page,
}) => {
  await fixture(page);
  await page.goto('/#/admin/ai', { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: 'Подключения', exact: true }).click();
  await page
    .getByRole('group', { name: 'Доступные ИИ-провайдеры' })
    .getByRole('button', { name: /^OpenAI/ })
    .click();
  await page.getByRole('region', { name: 'Настройки OpenAI' }).waitFor();
  const secret = 'sk-ai-fake-test-secret-safe-value';
  await page.getByRole('checkbox', { name: 'Включён' }).uncheck();
  await page.getByLabel('API-ключ OpenAI').fill(secret);
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByText('Сохранено', { exact: true })).toBeVisible();
  await expect(page.getByLabel('API-ключ OpenAI')).toHaveValue('');
  const selectedCard = page
    .getByRole('group', { name: 'Доступные ИИ-провайдеры' })
    .getByRole('button', { name: /^OpenAI/ });
  await expect(selectedCard).toHaveAttribute('aria-pressed', 'true');
  await expect(selectedCard).toContainText('Выключен · ключ сохранён');
  expect(await page.evaluate((value) => document.body.textContent?.includes(value), secret)).toBe(
    false,
  );
});

test('AI conversation rename and delete update the sidebar without phantom history', async ({
  page,
}) => {
  await fixture(page);
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Открыть историю диалогов' }).click();
  await page.getByRole('button', { name: 'Новый чат' }).click();
  await page.getByRole('button', { name: 'Открыть историю диалогов' }).click();
  const sidebar = page.getByRole('navigation', { name: 'Диалоги' });
  await expect(sidebar.getByRole('button', { name: 'Новый чат', exact: true })).toHaveCount(1);
  await sidebar.getByRole('button', { name: 'Действия: Новый чат' }).click();
  await sidebar.getByRole('button', { name: 'Переименовать: Новый чат' }).click();
  await sidebar
    .getByRole('textbox', { name: 'Новое название диалога' })
    .fill('Робототехника и Arduino');
  await sidebar.getByRole('button', { name: 'Сохранить' }).click();
  await expect(
    sidebar.getByRole('button', { name: 'Робототехника и Arduino', exact: true }),
  ).toBeVisible();
  await sidebar.getByRole('button', { name: 'Действия: Робототехника и Arduino' }).click();
  await sidebar.getByRole('button', { name: 'Удалить: Робототехника и Arduino' }).click();
  await expect(sidebar.getByRole('group', { name: 'Подтверждение удаления' })).toBeVisible();
  await sidebar.getByRole('button', { name: 'Отмена' }).click();
  await expect(
    sidebar.getByRole('button', { name: 'Робототехника и Arduino', exact: true }),
  ).toBeVisible();
  await sidebar.getByRole('button', { name: 'Действия: Робототехника и Arduino' }).click();
  await sidebar.getByRole('button', { name: 'Удалить: Робототехника и Arduino' }).click();
  await sidebar.getByRole('button', { name: 'Удалить', exact: true }).click();
  await expect(
    sidebar.getByRole('button', { name: 'Робототехника и Arduino', exact: true }),
  ).toHaveCount(0);
  await expect(page.locator('.chat-start-state')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
});

test('AI renders GFM tables, code and safe links without injecting HTML', async ({ page }) => {
  const markdown = [
    '# Объяснение',
    '',
    '- **Arduino** — платформа',
    '- `digitalWrite` управляет пином',
    '',
    '| Пин | Режим |',
    '| --- | --- |',
    '| 13 | OUTPUT |',
    '',
    '```cpp',
    'digitalWrite(13, HIGH);',
    '```',
    '',
    '[Документация](https://example.com/arduino)',
    '',
    '<script>window.hacked = true</script>',
  ].join('\n');
  const fake = await fixture(page, markdown);
  await page.goto('/#/ai');
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Поясни мне Arduino');
  await page.getByRole('button', { name: 'Отправить сообщение' }).click();
  fake.release();
  await expect(page.getByRole('heading', { name: 'Объяснение' })).toBeVisible();
  await expect(
    page.locator('.asa-ai-rich-text strong').filter({ hasText: 'Arduino' }),
  ).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Таблица ответа' }).getByText('OUTPUT'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Копировать код' })).toBeVisible();
  const link = page.getByRole('link', { name: 'Документация' });
  await expect(link).toHaveAttribute('href', 'https://example.com/arduino');
  await expect(link).toHaveAttribute('rel', /noopener/);
  expect(
    await page.evaluate(() => (window as Window & { hacked?: boolean }).hacked),
  ).toBeUndefined();
  await expect(page.locator('.asa-ai-rich-text script')).toHaveCount(0);
});

test('AI model picker uses only admin-allowed OpenAI models', async ({ page }) => {
  const fake = await fixture(page);
  await page.goto('/#/ai');
  const picker = page.getByRole('button', { name: 'Модель ИИ' });
  await expect(picker).toBeVisible();
  await picker.click();
  const choices = page.getByRole('listbox', { name: 'Модель ИИ' });
  await expect(choices.getByRole('option')).toHaveCount(2);
  await choices.getByRole('option', { name: 'gpt-4.1-mini' }).click();
  await expect(picker).toContainText('gpt-4.1-mini');
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Выбранная модель');
  await page.getByRole('button', { name: 'Отправить сообщение' }).click();
  fake.release();
  await expect(page.getByText('Arduino — это платформа для электроники.')).toBeVisible();
  expect(fake.requests).toHaveLength(1);
  expect(fake.models).toEqual(['gpt-4.1-mini']);
});

test('compact chat menus preserve keyboard escape, draft and right alignment', async ({ page }) => {
  await fixture(page);
  await page.setViewportSize({ width: 390, height: 750 });
  await page.goto('/#/ai');
  const draft = page.getByRole('textbox', { name: 'Сообщение ИИ' });
  await draft.fill('Сохранённый черновик');
  const model = page.getByRole('button', { name: 'Модель ИИ' });
  await model.focus();
  await model.press('ArrowDown');
  const modelMenu = page.getByRole('listbox', { name: 'Модель ИИ' });
  await expect(modelMenu).toBeVisible();
  await modelMenu.press('Escape');
  await expect(modelMenu).toHaveCount(0);
  await expect(model).toBeFocused();
  await expect(draft).toHaveValue('Сохранённый черновик');
  await model.click();
  await model.press('Tab');
  await expect(modelMenu).toHaveCount(0);
  await model.focus();
  await model.press('Enter');
  await expect(modelMenu.getByRole('option', { name: 'gpt-5-mini' })).toBeFocused();
  await modelMenu.getByRole('option', { name: 'gpt-5-mini' }).press('Tab');
  await expect(modelMenu).toHaveCount(0);
  await model.focus();
  await model.click();
  await model.press('Shift+Tab');
  await expect(modelMenu).toHaveCount(0);

  const tools = page.locator('.chat-tools-menu');
  await tools.locator('summary').click();
  const imageMode = tools.getByRole('button', { name: 'Генерация изображений' });
  const imageLabel = imageMode.locator('.ai-compact-select-name');
  await expect(imageLabel).toHaveText('Авто');
  await expect(imageLabel).toHaveCSS('font-size', '13px');
  expect(await imageLabel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await imageMode.click();
  const submenu = page.getByRole('listbox', { name: 'Генерация изображений' });
  await expect(submenu).toBeVisible();
  const bounds = await submenu.boundingBox();
  const trigger = await imageMode.boundingBox();
  expect(Math.abs(bounds!.x + bounds!.width - (trigger!.x + trigger!.width))).toBeLessThan(12);
  await submenu.press('Escape');
  await expect(submenu).toHaveCount(0);
  await expect(tools).toHaveAttribute('open', '');
  await imageMode.click();
  await submenu.getByRole('option', { name: 'Авто' }).focus();
  await submenu.getByRole('option', { name: 'Авто' }).press('Shift+Tab');
  await expect(submenu).toHaveCount(0);
  await imageMode.click();
  await page
    .getByRole('listbox', { name: 'Генерация изображений' })
    .getByRole('option', { name: 'Авто' })
    .click();
  await expect(imageMode).toContainText('Авто');
  await expect(draft).toHaveValue('Сохранённый черновик');
});

test('compact tool mode keeps the full Auto label at 320px', async ({ page }) => {
  await fixture(page);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/#/ai');
  await page.locator('.chat-tools-menu summary').click();
  const label = page
    .getByRole('button', { name: 'Генерация изображений' })
    .locator('.ai-compact-select-name');
  await expect(label).toHaveText('Авто');
  await expect(label).toHaveCSS('font-size', '13px');
  expect(await label.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});

for (const width of [1440, 600, 390, 320]) {
  test(`Admin checks the OpenAI key without generating a paid response at ${width}px`, async ({
    page,
  }) => {
    await fixture(page);
    await page.setViewportSize({ width, height: 800 });
    const tests: unknown[] = [];
    await page.route('**/api/admin/v1/ai/test', async (route) => {
      tests.push(route.request().postDataJSON());
      return route.fulfill({ status: 500 });
    });
    await page.goto('/#/admin/ai', { waitUntil: 'domcontentloaded' });
    await page.getByRole('tab', { name: 'Подключения', exact: true }).click();
    await page
      .getByRole('group', { name: 'Доступные ИИ-провайдеры' })
      .getByRole('button', { name: /^OpenAI/ })
      .click();
    await page.getByRole('region', { name: 'Настройки OpenAI' }).waitFor();
    const field = page.getByLabel('API-ключ OpenAI');
    await field.fill('sk-safe-test-value-not-real-key');
    await page.getByRole('button', { name: 'Проверить ключ', exact: true }).click();
    await expect(page.getByText('Ключ принят · моделей: 1')).toBeVisible();
    await expect(field).toHaveValue('sk-safe-test-value-not-real-key');
    expect(tests).toHaveLength(0);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await page.screenshot({
      path: test.info().outputPath(`ai-admin-connection-${width}.png`),
      fullPage: true,
    });
  });
}

test('history title uses the full row until actions appear on hover or keyboard focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fake = await fixture(page);
  const title = 'Подробное обсуждение проекта с длинным названием для списка чатов';
  fake.threads.push({ id: randomUUID(), title, updatedAt: NOW });
  await page.goto('/#/ai');
  const item = page.getByRole('button', { name: title, exact: true });
  const row = item.locator('..');
  await page.locator('.chat-main').hover();
  const textWidth = () =>
    item.evaluate(
      (node) =>
        node.clientWidth -
        parseFloat(getComputedStyle(node).paddingLeft) -
        parseFloat(getComputedStyle(node).paddingRight),
    );
  const fullWidth = await textWidth();
  const actions = row.getByRole('button', { name: 'Действия: ' + title });
  const rename = row.getByRole('button', { name: 'Переименовать: ' + title });
  await expect(rename).toBeHidden();
  await row.hover();
  await expect(actions).toHaveCSS('opacity', '1');
  expect(await textWidth()).toBeGreaterThan(fullWidth - 46);
  await actions.click();
  await expect(rename).toBeFocused();
  await page.screenshot({ path: test.info().outputPath('thread-menu.png') });
  await page.keyboard.press('Escape');
  await expect(rename).toBeHidden();
  await expect(actions).toBeFocused();
  await actions.click();
  await page.locator('.chat-main').click({ position: { x: 10, y: 190 } });
  await expect(rename).toBeHidden();
});

for (const width of [320, 390, 1440]) {
  test(
    'unified chat media uses one composer, edits in place and resumes video at ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await fixture(page);
      const jobs: Record<string, unknown>[] = [];
      const orders: Record<string, unknown>[] = [];
      const models = ['image', 'video', '3d', 'audio'].map((kind) => ({
        kind,
        id: 'media-' + kind,
        label:
          kind === 'image'
            ? 'Polza AI: Nano Banana 3'
            : kind === 'video'
              ? 'Gemini Omni 1.2 Flash'
              : 'Test ' + kind,
        source: kind === '3d' ? 'image_url' : 'prompt',
        limit: 1024,
        images: kind === 'image',
        options:
          kind === 'video'
            ? [
                {
                  key: 'resolution',
                  label: 'Разрешение',
                  values: ['720p', '1080p'],
                  initial: '720p',
                },
                { key: 'generate_audio', label: 'Звук', values: [false, true], initial: false },
              ]
            : kind === 'image'
              ? [
                  {
                    key: 'aspect_ratio',
                    label: 'Пропорции',
                    values: ['auto', '1:1', '9:16', '16:9'],
                    initial: 'auto',
                  },
                  {
                    key: 'image_resolution',
                    label: 'Разрешение',
                    values: ['1K', '2K', '4K', '8K'],
                    initial: '1K',
                  },
                  {
                    key: 'output_format',
                    label: 'Формат',
                    values: ['png', 'jpeg', 'webp'],
                    initial: 'png',
                  },
                ]
              : kind === 'audio'
                ? [{ key: 'voice', label: 'Голос', values: ['Vera', 'Igor'] }]
                : [],
      }));
      models.push({
        ...models.find((m) => m.kind === 'image')!,
        id: 'media-retouch',
        label: 'Photo Edit',
      });
      // A short PCM recording from the authenticated media endpoint.
      const wav = Buffer.alloc(1644);
      wav.write('RIFF');
      wav.writeUInt32LE(wav.length - 8, 4);
      wav.write('WAVEfmt ', 8);
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(8000, 24);
      wav.writeUInt32LE(16000, 28);
      wav.writeUInt16LE(2, 32);
      wav.writeUInt16LE(16, 34);
      wav.write('data', 36);
      wav.writeUInt32LE(wav.length - 44, 40);
      await page.route('**/api/ai/threads/*/media/*/recording', (route) =>
        route.fulfill({ json: { mime: 'audio/wav', base64: wav.toString('base64') } }),
      );
      let releaseVideo!: () => void;
      const holdVideo = new Promise<void>((resolve) => {
        releaseVideo = resolve;
      });
      await page.route('**/api/ai/media/models', (route) => route.fulfill({ json: models }));
      const thumbnail = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 360;
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = '#eff4ff';
        ctx.fillRect(0, 0, 640, 360);
        ctx.font = '170px sans-serif';
        ctx.fillText('🐈', 220, 232);
        return canvas.toDataURL().split(',')[1]!;
      });
      await page.route('https://cdn.example.org/**', (route) =>
        route.fulfill({ contentType: 'image/png', body: Buffer.from(thumbnail, 'base64') }),
      );
      // Exercise the actual loader with an embedded, network-independent GLB triangle.
      const geometry = Buffer.from(new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]).buffer);
      const modelJSON = JSON.stringify({
        asset: { version: '2.0' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        accessors: [
          {
            bufferView: 0,
            componentType: 5126,
            count: 3,
            type: 'VEC3',
            min: [-1, -1, 0],
            max: [1, 1, 0],
          },
        ],
        bufferViews: [{ buffer: 0, byteLength: geometry.length }],
        buffers: [{ byteLength: geometry.length }],
      });
      const header = Buffer.from(modelJSON.padEnd(Math.ceil(modelJSON.length / 4) * 4));
      const glb = Buffer.concat([Buffer.alloc(20), header, Buffer.alloc(8), geometry]);
      glb.write('glTF');
      glb.writeUInt32LE(2, 4);
      glb.writeUInt32LE(glb.length, 8);
      glb.writeUInt32LE(header.length, 12);
      glb.write('JSON', 16);
      glb.writeUInt32LE(geometry.length, 20 + header.length);
      glb.write('BIN', 24 + header.length);
      await page.route('https://cdn.example.org/out.glb', (route) =>
        route.fulfill({
          contentType: 'model/gltf-binary',
          body: glb,
          headers: { 'access-control-allow-origin': '*' },
        }),
      );
      await page.route(/\/api\/ai\/threads\/[^/]+\/media(?:\/[^/]+\/status)?$/, async (route) => {
        const request = route.request();
        if (request.url().endsWith('/status')) {
          Object.assign(jobs.at(-1)!, {
            status: 'completed',
            url: 'https://cdn.example.org/out.mp4',
          });
        } else if (request.method() === 'POST') {
          const order = request.postDataJSON();
          orders.push(order);
          const model = models.find((m) => m.id === order.model)!;
          if (model.kind === 'video') await holdVideo;
          jobs.push({
            ...order,
            kind: model.kind,
            label: model.label,
            createdAt: new Date().toISOString(),
            ...(model.kind === 'video'
              ? { status: 'processing' }
              : {
                  status: 'completed',
                  ...(model.kind === 'audio'
                    ? {}
                    : {
                        url:
                          'https://cdn.example.org/out.' + (model.kind === 'image' ? 'png' : 'glb'),
                      }),
                }),
          });
        }
        return route.fulfill({ json: jobs });
      });
      await page.goto('/#/ai');
      const menu = page.locator('details.chat-tools-menu');
      const send = page.getByRole('button', { name: 'Отправить на генерацию' });
      const input = page.getByRole('textbox', { name: 'Сообщение ИИ' });
      const open = async () => {
        if (!(await menu.evaluate((e) => e.hasAttribute('open'))))
          await menu.locator('summary').click();
      };
      const snap = async (name: string) =>
        page.screenshot({ path: test.info().outputPath(name + '.png') });
      await input.fill('Рыжий кот');
      await open();
      await expect(menu.getByRole('button', { name: 'Звук', exact: true })).toBeVisible();
      await expect(menu).not.toContainText(/polza/i);
      await expect(menu.getByRole('button', { name: 'Изображение', exact: true })).toHaveCount(1);
      await snap('menu');
      await menu.getByRole('button', { name: 'Генерация изображений' }).click();
      await expect(page.getByRole('option', { name: 'Авто', exact: true })).toBeVisible();
      await page.getByRole('option', { name: 'Nano Banana 3' }).click();
      await expect(page.locator('dialog[open]:not(#ai-chat-history)')).toHaveCount(0);
      await expect(page.locator('.chat-composer textarea[aria-label="Сообщение ИИ"]')).toHaveCount(
        1,
      );
      await expect(input).toHaveValue('Рыжий кот');
      const size = page.getByRole('combobox', { name: 'Размер изображения' });
      const intent = page.locator('.chat-image-intent');
      await expect(intent.locator('select')).toHaveCount(2);
      await expect(intent).not.toContainText(/платно|бесплатно|формат|основа/i);
      await expect(size.locator('option:checked')).toHaveText('1K');
      await expect(size.getByRole('option', { name: '8K', exact: true })).toHaveCount(1);
      await size.selectOption({ label: '4K' });
      await page.getByRole('combobox', { name: 'Форма изображения' }).selectOption('16:9');
      await expect(size).toHaveValue('4K');
      const aligned = await intent.evaluate((node) => {
        const b = node.getBoundingClientRect(),
          close = node.querySelector('button')!.getBoundingClientRect();
        return (
          Math.abs(b.top + b.height / 2 - close.top - close.height / 2) < 2 &&
          close.right < b.right &&
          b.right <= innerWidth
        );
      });
      expect(aligned).toBe(true);
      const picked = page.locator('.ai-image-profile-picker .ai-compact-select-name');
      expect(await picked.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await snap('nano');
      await expectChatFits(page);
      expect(orders).toHaveLength(0);
      await input.press('Enter');
      const result = page.locator('.chat-media-result');
      await expect(result.locator('.ai-private-image-open')).toBeVisible();
      await snap('preview');
      await result.locator('.ai-private-image-open').click();
      await expect(page.getByRole('dialog', { name: 'Просмотр изображения' })).toBeVisible();
      await page.getByRole('button', { name: 'Закрыть просмотр' }).click();
      expect(orders[0]).toMatchObject({
        model: 'media-image',
        prompt: 'Рыжий кот',
        settings: { aspect_ratio: '16:9', image_resolution: '4K' },
      });
      await result.getByRole('button', { name: 'Изменить', exact: true }).click();
      await expect(
        page.getByRole('button', { name: 'Убрать связь с предыдущей версией' }),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Убрать связь с предыдущей версией' }).click();
      await page.getByRole('button', { name: 'Убрать изображение из запроса' }).click();
      await open();
      await menu.getByRole('button', { name: 'Генерация изображений' }).click();
      await page.getByRole('option', { name: 'Nano Banana 3' }).click();
      await input.fill('Добавь мяч');
      await expect(
        page.getByRole('button', { name: 'Убрать связь с предыдущей версией' }),
      ).toBeVisible();
      await result.first().getByRole('button', { name: 'Изменить', exact: true }).click();
      await picked.click();
      await page.getByRole('option', { name: 'Photo Edit' }).click();
      await expect(page.getByText('Правка по фото', { exact: false })).toBeVisible();
      await send.click();
      await expect(result).toHaveCount(2);
      expect(orders[1]).toMatchObject({
        model: 'media-retouch',
        editId: orders[0].requestId,
        settings: { aspect_ratio: '16:9', image_resolution: '4K' },
        prompt: 'Добавь мяч',
      });
      await result.first().getByRole('button', { name: 'В 3D' }).click();
      await expect(page.getByLabel('Исходное изображение')).toHaveValue(
        String(orders[0].requestId),
      );
      await send.click();
      const viewModel = result.last().getByRole('button', { name: 'Смотреть в 3D' });
      if (await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))) {
        await expect(result.locator('canvas')).toBeVisible();
        await snap('mesh');
        await result.getByRole('button', { name: 'Свернуть 3D' }).click();
        await expect(viewModel).toBeVisible();
        await viewModel.click();
        await expect(result.locator('canvas')).toBeVisible();
        await result.getByRole('button', { name: 'Свернуть 3D' }).click();
      } else await expect(result.last().getByText(/Встроенный просмотр недоступен/)).toBeVisible();
      expect(orders[2]).toMatchObject({
        model: 'media-3d',
        sourceId: orders[0].requestId,
        prompt: '',
      });
      await open();
      await menu.getByRole('button', { name: 'Видео', exact: true }).click();
      await input.fill('Кот играет с мячом');
      await page.getByLabel('Разрешение', { exact: true }).selectOption({ label: '1080p' });
      await page
        .getByRole('combobox', { name: 'Звук', exact: true })
        .selectOption({ label: 'Вкл' });
      await snap('video');
      await expectChatFits(page);
      await expect(intent).not.toContainText(/платно|бесплатно/i);
      await send.click();
      const canvas = page.locator('.ai-activity-canvas[data-media-kind=video]');
      await expect(canvas).toBeVisible();
      await expect(page.getByText('Создаю видео…', { exact: true })).toBeVisible();
      await expect(canvas.locator('.ai-activity-orb-one')).toHaveCSS(
        'animation-name',
        'ai-image-float',
      );
      await expect(input).toBeDisabled();
      releaseVideo();
      const poll = page.getByRole('button', { name: 'Проверить статус' });
      await expect(poll).toBeEnabled();
      await expect(canvas).toBeVisible();
      await snap('creating-video');
      await expectChatFits(page);
      await poll.click();
      await expect(canvas).toHaveCount(0);
      await expect(result.locator('video')).toHaveAttribute(
        'src',
        'https://cdn.example.org/out.mp4',
      );
      expect(orders[3]).toMatchObject({
        model: 'media-video',
        settings: { resolution: '1080p', generate_audio: true },
      });
      await open();
      await menu.getByRole('button', { name: 'Звук', exact: true }).click();
      await input.fill('Мурлыканье');
      await page.getByLabel('Голос', { exact: true }).selectOption({ label: 'Vera' });
      await send.click();
      await expect(result.locator('audio')).toHaveAttribute('src', /^blob:/);
      await expect.poll(() => result.locator('audio').evaluate((a) => a.duration)).toBeCloseTo(0.1);
      expect(orders[4]).toMatchObject({ model: 'media-audio', settings: { voice: 'Vera' } });
      await expect(page.locator('.asa-ai-layout')).not.toContainText(/polza/i);
      await result.last().getByRole('button', { name: 'Повторить с теми же настройками' }).click();
      await expect(input).toHaveValue('Мурлыканье');
      await input.fill('Добавь шум ветра');
      await expect(
        page.getByRole('button', { name: 'Убрать связь с предыдущей версией' }),
      ).toHaveCount(0);
      await input.fill('');
      await page.getByRole('button', { name: 'Убрать режим генерации' }).click();
      await expect(page.getByRole('button', { name: 'Отправить сообщение' })).toBeVisible();
      await expectChatFits(page);
      expect(orders).toHaveLength(5);
      expect(new Set(orders.map((j) => j.requestId)).size).toBe(5);
      await input.fill('Какие модели видео у тебя есть?');
      await expect(page.getByRole('button', { name: 'Отправить сообщение' })).toBeVisible();
      await input.fill('Сгенерируй видео с котом в 720p без звука');
      await expect(send).toBeVisible();
      await send.click();
      await expect.poll(() => orders.length).toBe(6);
      expect(orders[5]).toMatchObject({
        model: 'media-video',
        settings: { resolution: '720p', generate_audio: false },
      });
      await page.getByRole('button', { name: 'Проверить статус' }).click();
      await expect(page.locator('.ai-activity-canvas[data-media-kind=video]')).toHaveCount(0);
    },
  );
}

test('AI composer keeps one centered input and shows only real attachment tools', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  const fake = await fixture(page);
  await page.goto('/#/ai');
  await expect(page.locator('.chat-toolbar')).toHaveCount(0);
  await expect(page.locator('.chat-history-filters')).toHaveCount(0);
  await expect(page.getByText('Чем помочь?')).toHaveCount(0);
  const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
  const form = page.locator('form.chat-composer');
  await expect(form).toHaveClass(/compact/);
  await composer.fill('Привет');
  await expect(form).toHaveClass(/compact/);
  await composer.fill(
    'Помоги разобраться с этой электронной схемой и проверить подключение светодиода к источнику питания.',
  );
  await expect(form).toHaveClass(/expanded/);
  await composer.fill('');
  await expect(form).toHaveClass(/compact/);
  await expectChatFits(page);
  const tools = page.locator('details.chat-tools-menu');
  await tools.locator('summary').click();
  await expect(tools).toHaveAttribute('open', '');
  await expect(tools.getByRole('button', { name: 'Добавить изображение' })).toBeVisible();
  await expect(tools.getByRole('button', { name: 'Фото и файлы' })).toBeVisible();
  await expect(tools.getByRole('button', { name: /Поиск в интернете/ })).toBeDisabled();
  await expect(tools.getByRole('button', { name: 'Изображение', exact: true })).toBeDisabled();
  await expect(tools.getByRole('button', { name: /Видео|Polza/ })).toHaveCount(0);
  await expect(tools).not.toContainText('Скоро');
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).click();
  await expect(tools).not.toHaveAttribute('open', '');
  await page.getByLabel('Выбрать файлы для ИИ').setInputFiles({
    name: 'lesson.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Arduino LED test', 'utf8'),
  });
  await expect(page.getByLabel('Выбранные вложения')).toContainText('lesson.txt');
  await expect(page.getByLabel('Выбранные вложения')).toContainText('16 Б');
  await expect(page.locator('.chat-attachment-chip.is-file')).toHaveAttribute(
    'data-ai-tooltip',
    'lesson.txt · 16 Б',
  );
  expect(fake.requests).toHaveLength(0);
  await page.getByRole('button', { name: 'Удалить lesson.txt' }).click();
  await expect(page.getByLabel('Выбранные вложения')).toHaveCount(0);
});

test('AI compact composer preserves readable input and actions at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await fixture(page);
  await page.goto('/#/ai');
  const form = page.locator('form.chat-composer');
  await expect(form).toHaveClass(/compact/);
  await expectChatFits(page);
  const bounds = await form.evaluate((node) => {
    const formBox = node.getBoundingClientRect();
    const input = node.querySelector('textarea')!.getBoundingClientRect();
    const tools = node.querySelector('.chat-attach-button')!.getBoundingClientRect();
    const send = node.querySelector('.chat-send-button')!.getBoundingClientRect();
    return {
      inputWidth: input.width,
      inputLeft: input.left,
      inputRight: input.right,
      toolsLeft: tools.left,
      sendRight: send.right,
      formLeft: formBox.left,
      formRight: formBox.right,
    };
  });
  expect(bounds.inputWidth).toBeGreaterThan(130);
  expect(bounds.inputLeft).toBeGreaterThanOrEqual(bounds.formLeft - 1);
  expect(bounds.inputRight).toBeLessThanOrEqual(bounds.formRight + 1);
  expect(bounds.toolsLeft).toBeGreaterThanOrEqual(bounds.formLeft - 1);
  expect(bounds.sendRight).toBeLessThanOrEqual(bounds.formRight + 1);
});

test('AI tools popup remains within short desktop and mobile canvases', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 480 });
  await fixture(page);
  await page.goto('/#/ai');
  const tools = page.locator('details.chat-tools-menu');
  await tools.locator('summary').click();
  await expect(tools).toHaveAttribute('open', '');

  const assertBounds = async () => {
    const bounds = await page.evaluate(() => {
      const canvas = document.querySelector('.asa-ai-chat')!.getBoundingClientRect();
      const popup = document.querySelector('.chat-tools-popup')!.getBoundingClientRect();
      const first = document.querySelector('.chat-tools-popup button')!.getBoundingClientRect();
      const viewportBottom = window.visualViewport
        ? window.visualViewport.offsetTop + window.visualViewport.height
        : window.innerHeight;
      return {
        top: popup.top,
        bottom: popup.bottom,
        firstTop: first.top,
        canvasTop: canvas.top,
        bottomLimit: Math.min(canvas.bottom, viewportBottom),
        scrollable:
          (document.querySelector('.chat-tools-popup') as HTMLElement).scrollHeight >
          (document.querySelector('.chat-tools-popup') as HTMLElement).clientHeight,
      };
    });
    expect(bounds.top).toBeGreaterThanOrEqual(bounds.canvasTop - 1);
    expect(bounds.bottom).toBeLessThanOrEqual(bounds.bottomLimit + 1);
    expect(bounds.firstTop).toBeGreaterThanOrEqual(bounds.top - 1);
    await expect(tools.getByRole('button', { name: 'Добавить изображение' })).toBeVisible();
    await expect(tools.getByRole('button', { name: 'Фото и файлы' })).toBeVisible();
  };

  await assertBounds();
  await page.setViewportSize({ width: 390, height: 480 });
  await expect.poll(() => tools.getAttribute('data-menu-placement')).not.toBeNull();
  await assertBounds();
});

for (const width of [320, 390]) {
  test(`AI keeps Send visible with four images and wrapped text at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 340 });
    await fixture(page);
    await page.goto('/#/ai');

    // Real 128×128 RGB PNG: valid IDAT CRC/zlib stream for createImageBitmap in the worker.
    const pixel = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAAA+UlEQVR4nO3RMQ0AMAzAsPIau4HePRg9YikAInnOfVps1g/iAQDQDgCAdgAAtAMAoB0AAO0AAGgHAEA7AADaAQDQDgCAdgAAtAMAoB0AAO0AAGgHAEA7AADaAQDQDgCAdgAAtAMAoB0AAO0AAGgHAEA7AADaAQDQDgCAdgAAtAMAoB0AAO0AAGgHAEA7AADaAQDQDgCAdgAAtAMAoB0AAO0AAGgHAEA7AADaAQDQDgCAdgAAtAMAoB0AAO0AAGgHAEA7AADaAQDQDgCAdgAAtAMAoB0AAO0AAGgHAEA7AADaAQDQDgCAdgAAtAMAoB0AAO0AAGgHAEC7D3GJxlW/L8PeAAAAAElFTkSuQmCC',
      'base64',
    );
    const details = page.locator('details.chat-tools-menu');
    await details.locator('summary').click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      details.getByRole('button', { name: 'Добавить изображение' }).click(),
    ]);
    expect(await chooser.element().getAttribute('accept')).toBe('image/png,image/jpeg,image/webp');
    await chooser.setFiles(
      Array.from({ length: 4 }, (_, index) => ({
        name: `photo-${index + 1}.png`,
        mimeType: 'image/png',
        buffer: pixel,
      })),
    );
    const composer = page.getByRole('textbox', { name: 'Сообщение ИИ' });
    await composer.fill('Что видно на этих фотографиях?\n' + 'Поясни детали.\n'.repeat(12));
    await expect(page.locator('form.chat-composer')).toHaveClass(/expanded/);
    await expect(page.getByLabel('Выбранные вложения')).toContainText('photo-4.png');
    await expect(page.locator('.chat-attachment-chip.is-image img')).toHaveCount(4);
    await expect(page.locator('.chat-attachment-chip.is-image').first()).toHaveCSS(
      'scroll-snap-align',
      'start',
    );

    const positions = await page.evaluate(() => {
      const canvas = document.querySelector('.asa-ai-chat')!.getBoundingClientRect();
      const form = document.querySelector('form.chat-composer')!.getBoundingClientRect();
      const send = document.querySelector('.chat-send-button')!.getBoundingClientRect();
      const previews = document.querySelector('.chat-attachment-drafts') as HTMLElement;
      const previewBounds = previews.getBoundingClientRect();
      const viewportBottom = visualViewport
        ? visualViewport.offsetTop + visualViewport.height
        : innerHeight;
      return {
        canvasTop: canvas.top,
        bottomLimit: Math.min(canvas.bottom, viewportBottom),
        formTop: form.top,
        formBottom: form.bottom,
        sendBottom: send.bottom,
        previewBottom: previewBounds.bottom,
        previewHeight: previews.clientHeight,
        previewScrollHeight: previews.scrollHeight,
        previewWidth: previews.clientWidth,
        previewScrollWidth: previews.scrollWidth,
      };
    });
    expect(positions.formTop).toBeGreaterThanOrEqual(positions.canvasTop - 1);
    expect(positions.formBottom).toBeLessThanOrEqual(positions.bottomLimit + 1);
    expect(positions.sendBottom).toBeLessThanOrEqual(positions.formBottom + 1);
    expect(positions.previewBottom).toBeLessThanOrEqual(positions.formBottom + 1);
    expect(positions.previewHeight).toBeLessThanOrEqual(164);
    expect(positions.previewScrollHeight).toBeGreaterThanOrEqual(positions.previewHeight);
    expect(positions.previewScrollWidth).toBeGreaterThan(positions.previewWidth);
  });
}

test('AI shows no internal provider setup notice on the empty consumer screen', async ({
  page,
}) => {
  await fixture(page);
  await page.route('**/api/ai/status', async (route) => {
    await route.fulfill({
      json: {
        enabled: false,
        provider: 'ollama',
        model: 'ollama-local',
        availableModels: [],
        providerEnabled: false,
        reason: 'provider_missing',
      },
    });
  });
  await page.goto('/#/ai');
  await expect(page.locator('.chat-start-state')).toBeVisible();
  await expect(page.getByText('ИИ не подключён')).toHaveCount(0);
  await expect(page.getByText(/администратор должен|провайдер не настроен/i)).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Сообщение ИИ' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Отправить сообщение' })).toBeDisabled();
});

test('AI theme is explicitly light by default and respects the chosen appearance after reload', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await fixture(page);
  await page.goto('/#/ai');
  const root = page.locator('.asa-ai-layout');
  await expect(root).toHaveAttribute('data-chat-theme', 'light');
  await expect(root).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  expect(
    await root.evaluate((node) => getComputedStyle(node).getPropertyValue('--ai-danger').trim()),
  ).toBe('#b3261e');
  await page.getByRole('button', { name: 'Тёмная тема чата' }).click();
  await expect(root).toHaveAttribute('data-chat-theme', 'dark');
  await expect(root).toHaveCSS('background-color', 'rgb(29, 29, 31)');
  expect(
    await root.evaluate((node) => getComputedStyle(node).getPropertyValue('--ai-danger').trim()),
  ).toBe('#ff9c98');
  async function checkMenu(theme: 'light' | 'dark') {
    // Deliberately oppose the OS preference: the chat toggle owns this menu.
    await page.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' });
    const tools = root.locator('.chat-tools-menu');
    await tools.locator('summary').click();
    const popup = tools.locator('.chat-tools-popup');
    await page.mouse.move(0, 0);
    const surface = theme === 'dark' ? 'rgb(29, 29, 31)' : 'rgb(255, 255, 255)';
    const text = theme === 'dark' ? 'rgb(245, 245, 245)' : 'rgb(32, 33, 35)';
    await expect(popup).toHaveCSS('background-color', surface);
    await expect(popup).toHaveCSS('color', text);
    await expect(popup).toHaveCSS('color-scheme', theme);
    await expect(tools.getByRole('button', { name: 'Фото и файлы' })).toBeVisible();
    const select = tools.getByRole('button', { name: 'Генерация изображений' });
    await select.click();
    const submenu = page.getByRole('listbox', { name: 'Генерация изображений' });
    await expect(submenu).toHaveCSS('background-color', surface);
    await expect(submenu).toHaveCSS('color', text);
    await submenu.getByRole('option', { name: 'Авто' }).click();
    await expect(select).toContainText('Авто');
    await tools.locator('summary').click();
  }
  await checkMenu('dark');
  await page.reload();
  await expect(root).toHaveAttribute('data-chat-theme', 'dark');
  await page.getByRole('button', { name: 'Светлая тема чата' }).click();
  await expect(root).toHaveAttribute('data-chat-theme', 'light');
  await expect(root).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await checkMenu('light');
});

for (const width of [320, 390, 1024, 1440]) {
  test(
    'AI canvas is edge-to-edge with no extraneous outer frame at ' + width + 'px',
    async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await fixture(page);
      await page.goto('/#/ai');
      await expect(page.locator('.asa-ai-layout')).toBeVisible();
      const metrics = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>('.asa-ai-layout')!;
        const b = root.getBoundingClientRect();
        const sidebar = document.querySelector<HTMLElement>('.portal-sidebar');
        const collapse = Boolean(sidebar?.classList.contains('collapsed'));
        const expectedLeft = innerWidth >= 1024 ? (collapse ? 72 : 240) : 0;
        const css = getComputedStyle(root);
        return {
          rootLeft: b.left,
          rootRight: b.right,
          expectedLeft,
          viewportWidth: innerWidth,
          border: css.borderTopWidth,
          radius: css.borderTopLeftRadius,
          pageOverflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
      expect(Math.abs(metrics.rootLeft - metrics.expectedLeft)).toBeLessThanOrEqual(1);
      expect(Math.abs(metrics.rootRight - metrics.viewportWidth)).toBeLessThanOrEqual(1);
      expect(metrics.border).toBe('0px');
      expect(metrics.radius).toBe('0px');
      expect(metrics.pageOverflow).toBe(false);
    },
  );
}

test('AI composer frame and Send stay fully visible at ordinary viewport heights', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 750 });
  await fixture(page);
  await page.goto('/#/ai');
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 750 });
    await expect(page.locator('.chat-start-state')).toBeVisible();
    await expectChatFits(page);
    const geometry = await page.evaluate(() => {
      const dock = document.querySelector<HTMLElement>('.chat-composer-dock')!;
      const form = document.querySelector<HTMLFormElement>('form.chat-composer')!;
      const send = document.querySelector<HTMLButtonElement>('.chat-send-button')!;
      const dockBox = dock.getBoundingClientRect();
      const formBox = form.getBoundingClientRect();
      const sendBox = send.getBoundingClientRect();
      return {
        dockTop: dockBox.top,
        dockBottom: dockBox.bottom,
        formTop: formBox.top,
        formBottom: formBox.bottom,
        sendBottom: sendBox.bottom,
        dockScrollTop: dock.scrollTop,
        dockScrollHeight: dock.scrollHeight,
        dockClientHeight: dock.clientHeight,
      };
    });
    // The grid already reserves the toolbar. A second 52px subtraction once
    // clipped both the rounded composer border and the Send button.
    expect(geometry.formTop).toBeGreaterThanOrEqual(geometry.dockTop - 1);
    expect(geometry.formBottom).toBeLessThanOrEqual(geometry.dockBottom + 1);
    expect(geometry.sendBottom).toBeLessThanOrEqual(geometry.formBottom + 1);
    expect(geometry.dockScrollTop).toBe(0);
    expect(geometry.dockScrollHeight).toBeLessThanOrEqual(geometry.dockClientHeight + 1);
  }
});

test('AI keeps the next draft editable and preserves it when the current answer completes', async ({
  page,
}) => {
  const fake = await fixture(page);
  await page.goto('/#/ai');
  const input = page.getByRole('textbox', { name: 'Сообщение ИИ' });
  await input.fill('Первый вопрос');
  await input.press('Enter');
  try {
    await expect(page.getByRole('button', { name: 'Остановить генерацию' })).toBeVisible();
    await expect(input).toBeEnabled();
    await expect(input).toHaveValue('');
    await input.fill('Следующий вопрос — мой черновик');
  } finally {
    fake.release();
  }
  await expect(page.getByRole('button', { name: 'Остановить генерацию' })).toHaveCount(0);
  await expect(input).toHaveValue('Следующий вопрос — мой черновик');
  await expect(
    page.getByRole('button', { name: 'Отправить сообщение', exact: true }),
  ).toBeEnabled();
});

test('AI bundled deferred scripts run after parsing in the sandbox and the offline HTML', async ({
  page,
}) => {
  const project = htmlProject(
    `<!doctype html><html><head>
    <script>window.steps=[];document.addEventListener('DOMContentLoaded',()=>{document.querySelector('#board').textContent=window.steps.join('|')})</script>
    <script src="first.js" defer></script>
    <script type="module">window.steps.push('module')</script>
    <script defer src="./next.js"></script>
    </head><body><main id="board"></main><script>window.steps.push('body')</script></body></html>`,
    new Map([
      [
        'first.js',
        'var deferredBoard = document.querySelector("#board"); window.steps.push(deferredBoard.id, document.readyState);',
      ],
      [
        'next.js',
        'window.steps.push(window.deferredBoard === document.querySelector("#board") ? "global" : "missing", "</script>");',
      ],
    ]),
  );
  expect(project.problems).toEqual([]);
  const preview = codePreviewDocument(project.html, true);
  expect(preview).toBeTruthy();
  const expected = 'body|board|interactive|module|global|</script>';
  // Navigate a standalone document. setContent uses document.write and can
  // report the previous document's readyState during deferred execution.
  const open = (source: string) =>
    page.goto('data:text/html;charset=utf-8,' + encodeURIComponent(source));
  await open(offlineDownload(project.html, ''));
  await expect(page.locator('#board')).toHaveText(expected);
  await open(preview!);
  await expect(page.frameLocator('iframe[title="Приложение"]').locator('#board')).toHaveText(
    expected,
  );
});
