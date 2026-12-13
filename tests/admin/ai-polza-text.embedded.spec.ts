import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { aiIdentity } from './ai-student-access.contract';
import { AiPolzaService } from '../../apps/api/src/ai-polza.service';
import { AiChatService } from '../../apps/api/src/ai-chat.service';
import { AiTokenBudgetStore } from '../../apps/api/src/ai-token-budgets';
import { toolProviderResponse } from '../../apps/api/src/testing/ai-tool-provider.fixture';
let db: PGlite;
let actor: string;
let owner: string;
const admin = {
  query: async (sql: string, params: unknown[] = []) =>
    params.length ? db.query(sql, params) : { rows: (await db.exec(sql)).at(-1)?.rows ?? [] },
} as unknown as pg.Pool;
const runtime = {
  query: async (sql: string, params: unknown[] = []) => {
    await db.exec('SET ROLE asalab_app');
    try {
      return await db.query(sql, params);
    } finally {
      await db.exec('RESET ROLE');
    }
  },
} as unknown as pg.Pool;
const root = '29'.repeat(32);
let mode = 'text';
const model = {
  id: 'qwen/test-vision@v1',
  name: 'Qwen test Vision',
  created: Date.UTC(2026, 9, 1) / 1000,
  type: 'chat',
  architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
  endpoints: ['/api/v1/chat/completions'],
  top_provider: { supported_parameters: ['tools'], max_completion_tokens: 4096 },
};
const upstream = vi.fn<typeof fetch>(async (url, init) => {
  expect(new Headers(init?.headers).get('authorization')).toBe(
    'Bearer pza_isolated_polza_test_key',
  );
  if (String(url).endsWith('/models'))
    return new Response(
      JSON.stringify({
        data: [
          model,
          {
            ...model,
            id: 'text/test',
            name: 'Text test',
            architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          },
          {
            id: 'stt/test',
            name: 'STT',
            type: 'stt',
            architecture: { input_modalities: ['audio'], output_modalities: ['text'] },
            endpoints: ['/api/v1/audio/transcriptions'],
          },
          {
            id: 'video/test',
            name: 'Video',
            type: 'video',
            architecture: { input_modalities: ['text'], output_modalities: ['video'] },
            endpoints: ['/api/v1/media'],
          },
        ],
      }),
    );
  expect(String(url)).toBe('https://polza.ai/api/v1/chat/completions');
  const body = JSON.parse(String(init?.body));
  expect(body.model).toBe('qwen/test-vision@v1');
  if (model.top_provider.max_completion_tokens === 4096) expect(body.max_tokens).toBe(4096);
  if (mode === 'exhausted')
    return new Response(
      'data: {"choices":[{"delta":{},"finish_reason":"length"}],"usage":{"prompt_tokens":1955,"completion_tokens":4096}}\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  const returned = body.messages.filter((m: { role: string }) => m.role === 'tool').length;
  const call =
    mode === 'create' && returned === 0
      ? { name: 'create_working_file', arguments: { name: 'test.html', content: '<h1>One</h1>' } }
      : mode === 'edit' && returned === 0
        ? { name: 'read_working_file', arguments: { name: 'test.html' } }
        : (mode === 'edit' || mode === 'edit-again') && returned === 1
          ? {
              name: 'edit_working_file',
              arguments: {
                name: 'test.html',
                expectedVersion: mode === 'edit-again' ? 2 : 1,
                edits: [
                  mode === 'edit-again'
                    ? { oldText: 'Two', newText: 'Three' }
                    : { oldText: 'One', newText: 'Two' },
                ],
              },
            }
          : null;
  const response = toolProviderResponse('deepseek', {
    message: call ? { tool_calls: [{ function: call }] } : { content: 'Готово.' },
    prompt_eval_count: 10,
    eval_count: 2,
  });
  return new Response(
    (await response.text()).replaceAll('data: {', 'data: {"model":"qwen/test-vision@v1",'),
    { headers: response.headers },
  );
});
let polza: AiPolzaService;
let chat: AiChatService;
beforeAll(async () => {
  db = new PGlite();
  await applyPlan(admin, planMigrations('migrations'));
  const a = await aiIdentity(admin);
  actor = a.principal_id;
  owner = (await aiIdentity(admin)).principal_id;
  await admin.query(
    "INSERT INTO capability_grants(account_id,capability,state,policy_version,granted_by) VALUES($1,'platform_admin','verified','test','admin')",
    [a.account_id],
  );
  polza = new AiPolzaService(runtime, { encryptionKey: root, fetchImpl: upstream });
  chat = new AiChatService(runtime, { encryptionKey: root, fetchImpl: upstream });
  const c = await polza.admin(actor);
  await polza.save(actor, {
    configurationVersion: c.configurationVersion,
    enabled: true,
    transcriptionEnabled: true,
    dailySecondsLimit: 600,
    globalDailySecondsLimit: 7200,
    maxAudioSeconds: 20,
    apiKey: 'pza_isolated_polza_test_key',
    paidOperationsPerHour: 100,
    textConfigurationVersion: c.textConfigurationVersion,
  });
}, 30000);
afterAll(async () => db?.close());
it('keeps credentials private, imports only fixed-endpoint metadata, and requires an explicit connection selection', async () => {
  const c = await polza.refreshCatalog(actor);
  expect(c.items).toHaveLength(4);
  expect(c.items.every((m) => !m.selected)).toBe(true);
  expect(c.items.find((m) => m.id === 'polza/qwen/test-vision@v1')).toMatchObject({
    vision: true,
    tools: true,
    maxOutputTokens: 4096,
    catalogMonth: '2026-10',
  });
  expect(c.items.find((m) => m.id === 'polza/video/test')).toMatchObject({
    kind: 'video',
    selected: false,
  });
  await expect(polza.catalog(owner)).rejects.toMatchObject({ status: 403 });
  await expect(runtime.query('SELECT * FROM ai_polza_models')).rejects.toBeTruthy();
  await expect(
    polza.selectModels(actor, { version: c.version, ids: ['polza/missing'] }),
  ).rejects.toMatchObject({ status: 400 });
  const ids = ['polza/qwen/test-vision@v1', 'polza/stt/test', 'polza/video/test'];
  await polza.selectModels(actor, { version: c.version, ids });
  const refreshed = await polza.refreshCatalog(actor);
  expect(
    refreshed.items
      .filter((m) => m.selected)
      .map((m) => m.id)
      .sort(),
  ).toEqual(ids.sort());
  const p = await chat.generationPolicy(actor);
  expect(p.models.find((m) => m.id === 'polza/qwen/test-vision@v1')).toMatchObject({
    ready: true,
    connectionSelected: true,
    allowed: false,
    inputModalities: ['text', 'image'],
  });
  expect(p.models.find((m) => m.id === 'polza/text/test')).toMatchObject({
    connectionSelected: false,
    allowed: false,
  });
  await chat.saveGenerationPolicy(actor, {
    configurationVersion: p.configurationVersion,
    systemPrompt: 'Test',
    allowedModels: ['polza/qwen/test-vision@v1'],
    defaultModel: 'polza/qwen/test-vision@v1',
    requestId: randomUUID(),
  });
  expect((await polza.admin(actor)).transcriptionEnabled).toBe(true);
});
it('uses normal owner admission, streaming, actual usage, free replay and monthly budgets', async () => {
  const thread = await chat.createThread(owner),
    request = randomUUID();
  const delta: string[] = [];
  await chat.sendStream(
    owner,
    thread.id,
    'Привет',
    request,
    (d) => delta.push(d),
    new AbortController().signal,
    'polza/qwen/test-vision@v1',
  );
  expect(delta.join('')).toBe('Готово.');
  const n = upstream.mock.calls.length;
  expect(
    (
      await chat.sendStream(
        owner,
        thread.id,
        'Привет',
        request,
        () => {},
        new AbortController().signal,
        'polza/qwen/test-vision@v1',
      )
    ).replayed,
  ).toBe(true);
  expect(upstream).toHaveBeenCalledTimes(n);
  const row = (
    await admin.query(
      'SELECT provider,input_tokens,output_tokens,actual_model,status FROM ai_usage_journal WHERE owner_principal_id=$1 AND request_id=$2',
      [owner, request],
    )
  ).rows[0];
  expect(row).toMatchObject({
    provider: 'polza',
    input_tokens: 10,
    output_tokens: 2,
    actual_model: 'qwen/test-vision@v1',
    status: 'succeeded',
  });
  const budgets = new AiTokenBudgetStore(runtime);
  const b = await budgets.admin(actor);
  await budgets.save(actor, {
    configurationVersion: b.configurationVersion,
    requestId: randomUUID(),
    models: [{ model: 'polza/qwen/test-vision@v1', globalLimit: '1', userLimit: '1' }],
  });
  await expect(
    chat.sendStream(
      owner,
      thread.id,
      'Другой запрос',
      randomUUID(),
      () => {},
      new AbortController().signal,
      'polza/qwen/test-vision@v1',
    ),
  ).rejects.toMatchObject({ code: 'ai_budget_exhausted' });
  expect(upstream).toHaveBeenCalledTimes(n);
  const last = await budgets.admin(actor);
  await budgets.save(actor, {
    configurationVersion: last.configurationVersion,
    requestId: randomUUID(),
    models: [],
  });
});
it('creates, reads and edits the same working file via the shared Polza tool loop', async () => {
  const thread = await chat.createThread(owner);
  mode = 'create';
  await chat.sendStream(
    owner,
    thread.id,
    'Создай файл',
    randomUUID(),
    () => {},
    new AbortController().signal,
    'polza/qwen/test-vision@v1',
  );
  expect((await chat.workingFiles.read(owner, thread.id, 'test.html')).version).toBe(1);
  mode = 'edit';
  await chat.sendStream(
    owner,
    thread.id,
    'Исправь файл',
    randomUUID(),
    () => {},
    new AbortController().signal,
    'polza/qwen/test-vision@v1',
  );
  expect(await chat.workingFiles.read(owner, thread.id, 'test.html')).toMatchObject({
    version: 2,
    content: '<h1>Two</h1>',
  });
  const count = upstream.mock.calls.length;
  mode = 'edit-again';
  await chat.sendStream(
    owner,
    thread.id,
    'Поменяй заголовок на Three',
    randomUUID(),
    () => {},
    new AbortController().signal,
    'polza/qwen/test-vision@v1',
  );
  expect(upstream).toHaveBeenCalledTimes(count + 2);
  expect(await chat.workingFiles.read(owner, thread.id, 'test.html')).toMatchObject({
    version: 3,
    content: '<h1>Three</h1>',
  });
  expect((await chat.workingFiles.read(owner, thread.id, 'test.html', 1)).content).toBe(
    '<h1>One</h1>',
  );
});
it('journals exhausted output separately, releases the thread and never retries a billable turn', async () => {
  const thread = await chat.createThread(owner),
    request = randomUUID(),
    count = upstream.mock.calls.length;
  mode = 'exhausted';
  const send = (id: string) =>
    chat.sendStream(
      owner,
      thread.id,
      'Создай 3D модель распредвала',
      id,
      () => {},
      new AbortController().signal,
      'polza/qwen/test-vision@v1',
    );
  await expect(send(request)).rejects.toMatchObject({ code: 'ai_output_limit' });
  expect(upstream).toHaveBeenCalledTimes(count + 1);
  expect(
    (
      await admin.query(
        'SELECT status,error_code,input_tokens,output_tokens FROM ai_usage_journal WHERE request_id=$1',
        [request],
      )
    ).rows[0],
  ).toMatchObject({
    status: 'failed',
    error_code: 'ai_output_limit',
    input_tokens: 1955,
    output_tokens: 4096,
  });
  mode = 'create';
  await send(randomUUID());
  expect((await chat.workingFiles.read(owner, thread.id, 'test.html')).version).toBe(1);
});

it('applies the configured Polza file budget to a dictated request and the revision budget to a follow-up only', async () => {
  model.top_provider.max_completion_tokens = 128000;
  await polza.refreshCatalog(actor);
  const policy = await chat.toolPolicyAdmin(actor);
  await chat.saveToolPolicy(actor, {
    schemaVersion: 1,
    expectedConfigurationVersion: policy.configurationVersion,
    requestId: randomUUID(),
    tools: policy.tools.map(({ id, enabled, instructions }) => ({
      id,
      enabled,
      instructions,
      ...(id === 'create_working_file'
        ? { outputTokens: 16384 }
        : id === 'edit_working_file'
          ? { outputTokens: 32768 }
          : {}),
    })),
  });
  const thread = await chat.createThread(owner);
  for (const [step, text, cap] of [
    ['create', 'Сделает 1D-игру в 3D с кристаллами', 16384],
    ['edit', 'Поменяй заголовок', 32768],
    ['text', 'Как исправить ошибку в игре?', 8192],
  ] as const) {
    const start = upstream.mock.calls.length;
    mode = step;
    await chat.sendStream(
      owner,
      thread.id,
      text,
      randomUUID(),
      () => {},
      new AbortController().signal,
      'polza/qwen/test-vision@v1',
    );
    const requests = upstream.mock.calls.slice(start);
    expect(requests.length).toBeGreaterThan(0);
    expect(JSON.parse(String(requests[0]![1]!.body)).max_tokens).toBe(cap);
    if (step === 'edit') {
      expect((await chat.workingFiles.read(owner, thread.id, 'test.html')).version).toBe(2);
    }
  }
});
it('rejects stale catalogue choices and invalidates observed eligibility on key rotation', async () => {
  const c = await polza.catalog(actor);
  await expect(
    polza.selectModels(actor, { version: c.version - 1, ids: [] }),
  ).rejects.toMatchObject({ status: 409 });
  const cfg = await polza.admin(actor);
  await polza.save(actor, {
    configurationVersion: cfg.configurationVersion,
    enabled: true,
    transcriptionEnabled: true,
    dailySecondsLimit: 600,
    globalDailySecondsLimit: 7200,
    maxAudioSeconds: 20,
    apiKey: 'pza_changed_isolated_test_key',
  });
  expect((await polza.catalog(actor)).credentialCurrent).toBe(false);
  expect((await chat.status()).availableModels).not.toContain('polza/qwen/test-vision@v1');
});
