import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { AiPolzaError, AiPolzaService, POLZA_STT_MODEL } from './ai-polza.service.js';

const encryptionKey = '22'.repeat(32);
const actor = randomUUID();
const sampleAudio = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
  Buffer.from('123456789abcdefg'),
]).toString('base64');

function runtime(key = 'pza_example_for_testing_only') {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(encryptionKey, 'hex'), iv);
  const ciphertext = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
  return {
    enabled: true,
    transcription_enabled: true,
    daily_seconds_limit: 600,
    global_daily_seconds_limit: 7200,
    max_audio_seconds: 20,
    api_key_ciphertext: ciphertext.toString('base64url'),
    api_key_iv: iv.toString('base64url'),
    api_key_auth_tag: cipher.getAuthTag().toString('base64url'),
    revision: 1,
  };
}

function fakePool(run: (sql: string, values: unknown[]) => unknown, catalog = false) {
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
    const value =
      sql.includes('ai_polza_catalog_runtime') && !catalog
        ? { credentialCurrent: false, items: [] }
        : await run(sql, values);
    return { rows: Array.isArray(value) ? value : [{ value }] };
  });
  return {
    pool: { query, connect: async () => ({ query, release: vi.fn() }) } as unknown as pg.Pool,
    query,
  };
}

it('publishes neutral IDs, rejects disabled models and uses only the scoped parent for revisions', async () => {
  const id = randomUUID(),
    thread = randomUUID();
  const row = {
    model: 'polza/sample/image',
    kind: 'image',
    status: 'completed',
    requestId: id,
    prompt: 'Кот',
    url: 'https://example.org/kitten.png',
    label: 'Polza: Simple',
  };
  const model = {
    id: row.model,
    upstream: 'sample/image',
    label: row.label,
    kind: 'image',
    active: true,
    selected: true,
    media: { source: 'prompt', limit: 100, images: true, options: [] },
  };
  const { pool, query } = fakePool((sql, params) => {
    if (sql.includes('ai_polza_runtime')) return [runtime()];
    if (sql.includes('ai_polza_catalog_runtime'))
      return {
        credentialCurrent: true,
        mediaKinds: ['image'],
        version: 1,
        items: [
          model,
          { ...model, id: 'polza/other', selected: false },
          { ...model, id: 'polza/video', kind: 'video' },
        ],
      };
    if (sql.includes('ai_polza_media_list')) return [{ value: params[1] === thread ? [row] : [] }];
    if (sql.includes('ai_chat_media_begin')) return { dispatch: true, reference: row.url };
    if (sql.includes('ai_polza_media_finish')) return [];
    throw Error(sql);
  }, true);
  const provider = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ status: 'processing', id: 'job' }));
  const service = new AiPolzaService(pool, { encryptionKey, fetchImpl: provider as typeof fetch });
  const models = await service.mediaModels();
  expect(models).toHaveLength(1);
  expect(JSON.stringify(models)).not.toMatch(/polza/i);
  const order = { model: models[0]!.id, requestId: randomUUID(), editId: id, prompt: 'Добавь мяч' };
  await expect(service.submitMedia(actor, randomUUID(), order)).rejects.toMatchObject({
    code: 'media_edit',
  });
  await expect(
    service.submitMedia(actor, thread, { ...order, model: 'polza/other' }),
  ).rejects.toMatchObject({ code: 'media_disabled' });
  await expect(
    service.submitMedia(actor, thread, { ...order, settings: { resolution: '1080p' } }),
  ).rejects.toMatchObject({ code: 'media_settings' });
  expect(query.mock.calls.some(([s]) => s.includes('ai_chat_media_begin'))).toBe(false);
  model.media.images = false;
  await expect(service.submitMedia(actor, thread, order)).rejects.toMatchObject({
    code: 'media_edit',
  });
  model.media.images = true;
  const result = await service.submitMedia(actor, thread, order);
  expect(result[0]).toMatchObject({ model: order.model, label: 'Simple' });
  expect(provider).toHaveBeenCalledOnce();
  expect(JSON.parse(String(provider.mock.calls[0]?.[1]?.body)).input).toEqual({
    images: [row.url],
    prompt: 'Добавь мяч',
  });
});
it('fills a pre-upgrade catalog exactly once without sending a key, prompts or changing selections', async () => {
  const model = {
    id: 'polza/google/gemini-nano-banana-3',
    upstream: 'google/gemini-nano-banana-3',
    label: 'Nano Banana 3',
    kind: 'image',
    active: true,
    selected: true,
    media: { source: 'prompt', limit: 3000 },
  };
  const catalog = { version: 11, credentialCurrent: true, mediaKinds: ['image'], items: [model] };
  const source = runtime();
  const { pool, query } = fakePool((sql, params) => {
    if (sql.includes('ai_polza_runtime')) return [source];
    if (sql.includes('ai_polza_catalog_runtime')) return catalog;
    if (sql.includes('ai_polza_fill_media_options')) {
      expect(params.slice(0, 2)).toEqual([11, 1]);
      const [update] = JSON.parse(String(params[2]));
      expect(update.id).toBe(model.id);
      Object.assign(model.media, { options: update.options, images: update.images });
      return 1;
    }
    throw Error(sql);
  }, true);
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      data: [
        {
          id: model.upstream,
          type: 'image',
          architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] },
          endpoints: ['/api/v1/media'],
          parameters: {
            prompt: { required: true },
            images: { max: 14 },
            image_resolution: { values: ['1K', '2K', '4K', '8K'], default: '1K' },
          },
        },
      ],
    }),
  );
  const service = new AiPolzaService(pool, { encryptionKey, fetchImpl: fetcher });
  const [a, b] = await Promise.all([service.mediaModels(), service.mediaModels()]);
  expect(a).toEqual(b);
  expect(a[0]).toMatchObject({
    images: true,
    options: [{ key: 'image_resolution', initial: '1K', values: ['1K', '2K', '4K', '8K'] }],
  });
  await service.mediaModels();
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]?.[0]).toBe('https://polza.ai/api/v1/models');
  expect(fetcher.mock.calls[0]?.[1]?.headers).toEqual({ accept: 'application/json' });
  expect(
    query.mock.calls.filter(([sql]) => sql.includes('ai_polza_fill_media_options')),
  ).toHaveLength(1);
});
describe('Polza encrypted connection and no-paid-check', () => {
  it('encrypts a key before SQL and does not return it in admin JSON', async () => {
    let persisted: Record<string, unknown> | null = null;
    const config = {
      configurationVersion: 2,
      enabled: false,
      transcriptionEnabled: false,
      dailySecondsLimit: 600,
      globalDailySecondsLimit: 7200,
      maxAudioSeconds: 20,
      apiKeyConfigured: true,
      keyFingerprint: 'abcdef012345',
      updatedAt: '2026-10-29T00:00:00Z',
    };
    const { pool } = fakePool((sql, values) => {
      if (sql.includes('admin_set')) {
        persisted = JSON.parse(values[1] as string) as Record<string, unknown>;
        return config;
      }
      if (sql.includes('admin_config')) return config;
      throw new Error('Unexpected SQL: ' + sql);
    });
    const service = new AiPolzaService(pool, { encryptionKey });
    const result = await service.save(actor, {
      configurationVersion: 1,
      enabled: false,
      transcriptionEnabled: false,
      dailySecondsLimit: 600,
      globalDailySecondsLimit: 7200,
      maxAudioSeconds: 20,
      apiKey: 'pza_credential_for_test_only',
    });
    expect(persisted?.['action']).toBe('replace');
    expect(JSON.stringify(persisted)).not.toContain('pza_credential_for_test_only');
    expect(result.apiKeyConfigured).toBe(true);
    expect(JSON.stringify(result)).not.toContain('pza_credential_for_test_only');
  });

  it('uses the no-charge model listing endpoint for a connection check', async () => {
    const source = runtime();
    const { pool } = fakePool((sql) => {
      if (sql.includes('admin_config'))
        return {
          configurationVersion: 1,
          enabled: true,
          transcriptionEnabled: true,
          dailySecondsLimit: 600,
          globalDailySecondsLimit: 7200,
          maxAudioSeconds: 20,
          apiKeyConfigured: true,
          keyFingerprint: 'abc',
          updatedAt: '2026-10-29T00:00:00Z',
        };
      if (sql.includes('ai_polza_runtime')) return [source];
      throw new Error('Unexpected SQL: ' + sql);
    });
    const provider = vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: provider as typeof fetch,
    });
    const result = await service.check(actor);
    expect(result.ready).toBe(true);
    expect(provider).toHaveBeenCalledOnce();
    expect(provider.mock.calls[0]?.[0]).toBe('https://polza.ai/api/v2/balance');
    expect(provider.mock.calls[0]?.[1]).toMatchObject({ method: 'GET', redirect: 'error' });
  });
});

describe('STT admission and request isolation', () => {
  it.each([
    [{ usage: { cost_rub: '0.02065061' } }, 0.02065061, false],
    [{ costRub: 0.02065061 }, 0.02065061, false],
    [{ usage: { cost: 0 } }, 0, false],
    [{ usage: { cost: 2, currency: 'USD' } }, null, false],
    [{ id: 'gen_1' }, 0.02065061, true],
    [{ id: 'gen_2' }, null, true],
    [{ id: 'gen_3' }, null, true],
    [{}, null, false],
  ] as const)('records only attributable STT prices for %j', async (fields, expected, lookup) => {
    const { pool, query } = fakePool((sql) => {
      if (sql.includes('ai_polza_runtime')) return [runtime()];
      if (sql.includes('ai_polza_stt_admit')) return 20;
      if (sql.includes('ai_polza_stt_finish')) return null;
      throw Error('unexpected SQL');
    });
    const provider = vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'GET') {
        expect(url).toContain('/history/generations?');
        const row = {
          model: POLZA_STT_MODEL,
          status: 'completed',
          requestType: 'audio',
          cost: '0.02065061',
        };
        return Response.json({
          items: [
            { ...row, id: 'gen_9', cost: '123' },
            { ...row, id: 'gen_1' },
            { ...row, id: 'gen_3', model: 'other' },
          ],
        });
      }
      expect((init.body as FormData).get('response_format')).toBe('json');
      return Response.json({ text: 'Робот', ...fields });
    });
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: provider as unknown as typeof fetch,
      inspectDuration: async () => 5,
    });
    const requestId = randomUUID();
    expect(
      await service.transcribe(actor, {
        requestId,
        audioBase64: sampleAudio,
        mimeType: 'audio/webm',
        durationSeconds: 5,
      }),
    ).toMatchObject({ text: 'Робот' });
    expect(provider.mock.calls.map(([, init]) => init.method)).toEqual(
      lookup ? ['POST', 'GET'] : ['POST'],
    );
    expect(query).toHaveBeenCalledWith(expect.stringContaining('ai_polza_stt_finish'), [
      actor,
      requestId,
      POLZA_STT_MODEL,
      true,
      expected,
    ]);
  });

  it.each([false, true])(
    'uses the saved STT selection (configured: %s) after reserving quota',
    async (selected) => {
      const model = selected ? 'openai/whisper-1' : POLZA_STT_MODEL;
      const source = runtime();
      const actions: string[] = [];
      const { pool } = fakePool((sql) => {
        if (sql.includes('ai_polza_runtime')) return [source];
        if (sql.includes('ai_polza_stt_admit')) {
          actions.push('admitted');
          return 20;
        }
        if (sql.includes('ai_polza_catalog_runtime'))
          return {
            credentialCurrent: true,
            items: [{ kind: 'stt', active: true, selected: true, upstream: model }],
          };
        throw new Error('Unexpected SQL');
      }, selected);
      const provider = vi.fn(async (_url: string, init: RequestInit) => {
        actions.push('sent');
        const body = init.body as FormData;
        expect(body.get('model')).toBe(model);
        expect(body.get('language')).toBe('ru');
        expect(body.get('file')).toBeInstanceOf(Blob);
        return new Response(JSON.stringify({ text: 'Привет, ASA Lab.' }), { status: 200 });
      });
      const service = new AiPolzaService(pool, {
        encryptionKey,
        fetchImpl: provider as unknown as typeof fetch,
        inspectDuration: async () => 8,
      });
      expect(await service.status()).toMatchObject({ enabled: true, model });
      const result = await service.transcribe(actor, {
        requestId: randomUUID(),
        audioBase64: sampleAudio,
        mimeType: 'audio/webm',
        durationSeconds: 8,
      });
      expect(result).toEqual({ text: 'Привет, ASA Lab.', model });
      expect(actions).toEqual(['admitted', 'sent']);
    },
  );

  it('rolls back the pending admission when the saved voice model belongs to a stale key', async () => {
    const { pool, query } = fakePool((sql) => {
      if (sql.includes('ai_polza_runtime')) return [runtime()];
      if (sql.includes('ai_polza_stt_admit')) return 20;
      if (sql.includes('ai_polza_catalog_runtime'))
        return {
          credentialCurrent: false,
          items: [{ kind: 'stt', active: true, selected: true, upstream: 'openai/whisper-1' }],
        };
      throw new Error('Unexpected SQL');
    }, true);
    const provider = vi.fn();
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: provider,
      inspectDuration: async () => 8,
    });
    expect(await service.status()).toMatchObject({ enabled: false, model: '' });
    await expect(
      service.transcribe(actor, {
        requestId: randomUUID(),
        audioBase64: sampleAudio,
        mimeType: 'audio/webm',
        durationSeconds: 8,
      }),
    ).rejects.toThrow('Модель распознавания речи недоступна.');
    expect(query.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK');
    expect(query.mock.calls.map(([sql]) => sql)).not.toContain('COMMIT');
    expect(provider).not.toHaveBeenCalled();
  });

  it('rejects forged container bytes before dispatch and does not consume the budget', async () => {
    const { pool, query } = fakePool((sql) => {
      if (sql.includes('ai_polza_runtime')) return [runtime()];
      throw new Error('No admission expected');
    });
    const provider = vi.fn();
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: provider as typeof fetch,
    });
    await expect(
      service.transcribe(actor, {
        requestId: randomUUID(),
        audioBase64: Buffer.from('not-a-webm-container-file').toString('base64'),
        mimeType: 'audio/webm',
        durationSeconds: 5,
      }),
    ).rejects.toMatchObject({ code: 'ai_stt_input_invalid' } satisfies Partial<AiPolzaError>);
    expect(provider).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('does not dispatch a queued request if an administrator changed the config revision', async () => {
    const { pool, query } = fakePool((sql, values) => {
      if (sql.includes('ai_polza_runtime')) return [runtime()];
      if (sql.includes('ai_polza_stt_admit')) {
        expect(values[2]).toBe(1);
        throw new Error('AI_CONFIG_CHANGED');
      }
      throw new Error('Unexpected SQL');
    });
    const upstream = vi.fn();
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: upstream as typeof fetch,
      inspectDuration: async () => 5,
    });
    await expect(
      service.transcribe(actor, {
        requestId: randomUUID(),
        audioBase64: sampleAudio,
        mimeType: 'audio/webm',
        durationSeconds: 5,
      }),
    ).rejects.toMatchObject({ code: 'ai_polza_conflict', status: 409 });
    expect(query.mock.calls.filter(([sql]) => sql.includes('ai_polza_stt_admit'))).toHaveLength(1);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('rejects a forged short-duration claim before quota or network dispatch', async () => {
    const source = runtime();
    const { pool, query } = fakePool((sql) => {
      if (sql.includes('ai_polza_runtime')) return [source];
      throw new Error('Budget must not be consumed');
    });
    const provider = vi.fn();
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: provider as typeof fetch,
      inspectDuration: async () => 42,
    });
    await expect(
      service.transcribe(actor, {
        requestId: randomUUID(),
        audioBase64: sampleAudio,
        mimeType: 'audio/webm',
        durationSeconds: 2,
      }),
    ).rejects.toMatchObject({ code: 'ai_stt_duration_invalid', status: 400 });
    expect(provider).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('blocks replay after an uncertain request without contacting Polza again', async () => {
    const { pool } = fakePool((sql) => {
      if (sql.includes('ai_polza_runtime')) return [runtime()];
      throw new Error('AI_STT_REPLAY_BLOCKED');
    });
    const provider = vi.fn();
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: provider as typeof fetch,
      inspectDuration: async () => 10,
    });
    await expect(
      service.transcribe(actor, {
        requestId: randomUUID(),
        audioBase64: sampleAudio,
        mimeType: 'audio/webm',
        durationSeconds: 10,
      }),
    ).rejects.toMatchObject({ code: 'ai_stt_request_reused', status: 409 });
    expect(provider).not.toHaveBeenCalled();
  });
  it('never exceeds two active requests during a queued handoff', async () => {
    const { pool } = fakePool((sql) => {
      if (sql.includes('ai_polza_runtime')) return [runtime()];
      if (sql.includes('ai_polza_stt_admit')) return 20;
      throw new Error('Unexpected SQL');
    });
    let active = 0;
    let peak = 0;
    const pending: Array<() => void> = [];
    const provider = vi.fn(async () => {
      active += 1;
      peak = Math.max(active, peak);
      await new Promise<void>((resolve) => pending.push(resolve));
      active -= 1;
      return new Response(JSON.stringify({ text: 'Готово' }), { status: 200 });
    });
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: provider as typeof fetch,
      inspectDuration: async () => 5,
    });
    const tasks = [0, 1, 2].map(() =>
      service.transcribe(randomUUID(), {
        requestId: randomUUID(),
        audioBase64: sampleAudio,
        mimeType: 'audio/webm',
        durationSeconds: 5,
      }),
    );
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(2));
    expect(peak).toBe(2);
    pending.shift()?.();
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(3));
    expect(peak).toBe(2);
    pending.shift()?.();
    pending.shift()?.();
    await expect(Promise.all(tasks)).resolves.toHaveLength(3);
    expect(active).toBe(0);
  });

  it('accepts a thirty-learner burst as two active requests and a bounded cancellable queue', async () => {
    const admitted: string[] = [];
    const { pool } = fakePool((sql, params) => {
      if (sql.includes('ai_polza_runtime')) return [runtime()];
      if (sql.includes('ai_polza_stt_admit')) {
        admitted.push(String(params[0]));
        return 20;
      }
      throw new Error('Unexpected SQL');
    });
    const gates: Array<() => void> = [];
    const provider = vi.fn(async () => {
      await new Promise<void>((resolve) => gates.push(resolve));
      return new Response(JSON.stringify({ text: 'Готово' }), { status: 200 });
    });
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: provider as typeof fetch,
      inspectDuration: async () => 5,
    });
    const makeInput = () => ({
      requestId: randomUUID(),
      audioBase64: sampleAudio,
      mimeType: 'audio/webm',
      durationSeconds: 5,
    });
    const first = service.transcribe(randomUUID(), makeInput());
    const second = service.transcribe(randomUUID(), makeInput());
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(2));
    const cancels = Array.from({ length: 28 }, () => new AbortController());
    const queued = cancels.map((controller) =>
      service.transcribe(randomUUID(), makeInput(), controller.signal),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    cancels.forEach((controller) => controller.abort());
    const results = await Promise.allSettled(queued);
    expect(results).toHaveLength(28);
    expect(
      results.every(
        (result) => result.status === 'rejected' && result.reason.code === 'ai_stt_cancelled',
      ),
    ).toBe(true);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(admitted).toHaveLength(2);
    gates.splice(0).forEach((release) => release());
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
  });

  it('cancels queued work before SQL admission or a paid provider request', async () => {
    const admitted: string[] = [];
    const { pool } = fakePool((sql, params) => {
      if (sql.includes('ai_polza_runtime')) return [runtime()];
      if (sql.includes('ai_polza_stt_admit')) {
        admitted.push(String(params[0]));
        return 20;
      }
      throw new Error('Unexpected SQL');
    });
    const pending: Array<() => void> = [];
    const provider = vi.fn(async () => {
      await new Promise<void>((resolve) => pending.push(resolve));
      return new Response(JSON.stringify({ text: 'Готово' }), { status: 200 });
    });
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: provider as typeof fetch,
      inspectDuration: async () => 5,
    });
    const makeInput = () => ({
      requestId: randomUUID(),
      audioBase64: sampleAudio,
      mimeType: 'audio/webm',
      durationSeconds: 5,
    });
    const first = service.transcribe(randomUUID(), makeInput());
    const second = service.transcribe(randomUUID(), makeInput());
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(2));
    const abort = new AbortController();
    const third = service.transcribe(randomUUID(), makeInput(), abort.signal);
    const assertion = expect(third).rejects.toMatchObject({ code: 'ai_stt_cancelled' });
    await vi.waitFor(() => expect(admitted).toHaveLength(2));
    abort.abort();
    await assertion;
    expect(provider).toHaveBeenCalledTimes(2);
    pending.shift()?.();
    pending.shift()?.();
    await Promise.all([first, second]);
    expect(admitted).toHaveLength(2);
  });

  it('keeps a restored but undecryptable key disabled and consumes no speech allowance', async () => {
    const broken = { ...runtime(), api_key_auth_tag: 'invalid-authentication-tag' };
    const { pool, query } = fakePool((sql) => {
      if (sql.includes('ai_polza_runtime')) return [broken];
      throw new Error('Invalid keys must not reach paid admission');
    });
    const provider = vi.fn();
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: provider as typeof fetch,
      inspectDuration: async () => 5,
    });
    expect((await service.status()).enabled).toBe(false);
    await expect(
      service.transcribe(actor, {
        requestId: randomUUID(),
        audioBase64: sampleAudio,
        mimeType: 'audio/webm',
        durationSeconds: 5,
      }),
    ).rejects.toMatchObject({ code: 'ai_polza_key_invalid', status: 503 });
    expect(query).toHaveBeenCalledTimes(2);
    expect(provider).not.toHaveBeenCalled();
  });

  it('denies a revoked School Seat before spending quota or dispatching speech', async () => {
    const { pool, query } = fakePool((sql) => {
      if (sql.includes('ai_polza_runtime')) return [runtime()];
      throw new Error('Denied requests must not reach quota admission');
    });
    const provider = vi.fn();
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: provider as typeof fetch,
      inspectDuration: async () => 5,
    });
    await expect(
      service.transcribe(
        actor,
        {
          requestId: randomUUID(),
          audioBase64: sampleAudio,
          mimeType: 'audio/webm',
          durationSeconds: 5,
        },
        undefined,
        async () => {
          throw new AiPolzaError('ai_stt_denied', 403, 'School access revoked.');
        },
      ),
    ).rejects.toMatchObject({ code: 'ai_stt_denied', status: 403 });
    expect(query).toHaveBeenCalledTimes(1);
    expect(provider).not.toHaveBeenCalled();
  });

  it('rejects oversized chunked upstream replies without buffering or parsing their JSON', async () => {
    const { pool } = fakePool((sql) => {
      if (sql.includes('ai_polza_runtime')) return [runtime()];
      if (sql.includes('ai_polza_stt_admit')) return 20;
      throw new Error('Unexpected SQL');
    });
    const provider = vi.fn(
      async () =>
        new Response(JSON.stringify({ text: 'А'.repeat(15_000) }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
        }),
    );
    const service = new AiPolzaService(pool, {
      encryptionKey,
      fetchImpl: provider as typeof fetch,
      inspectDuration: async () => 5,
    });
    await expect(
      service.transcribe(actor, {
        requestId: randomUUID(),
        audioBase64: sampleAudio,
        mimeType: 'audio/webm',
        durationSeconds: 5,
      }),
    ).rejects.toMatchObject({
      code: 'ai_stt_response_invalid',
      status: 502,
      message: 'Ответ распознавания превышает лимит.',
    });
    expect(provider).toHaveBeenCalledTimes(1);
  });
});

it('runs automatic discovery only for a due connected catalog and coalesces checks', async () => {
  let hours = 0;
  const saved = {
    version: 8,
    credentialCurrent: true,
    checkedAt: new Date(0).toISOString(),
    items: [],
  };
  const { pool, query } = fakePool((sql) => {
    if (sql.includes('ai_generation_policy_runtime')) return [{ hours }];
    if (sql.includes('ai_polza_runtime')) return [runtime()];
    if (sql.includes('ai_polza_catalog_runtime')) return saved;
    if (sql.includes('ai_polza_discover')) return true;
    throw Error(sql);
  }, true);
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(Error('offline'))
    .mockImplementation(async () =>
      Response.json({
        data: [
          {
            id: 'test/dubbing',
            type: 'tts',
            architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
            endpoints: ['/api/v1/media'],
            parameters: { prompt: {} },
          },
        ],
      }),
    );
  const service = new AiPolzaService(pool, { encryptionKey, fetchImpl });
  await service.discoverIfDue();
  hours = 6;
  saved.credentialCurrent = false;
  await service.discoverIfDue();
  saved.credentialCurrent = true;
  saved.checkedAt = new Date().toISOString();
  await service.discoverIfDue();
  expect(fetchImpl).not.toHaveBeenCalled();
  saved.checkedAt = new Date(0).toISOString();
  await expect(service.discoverIfDue()).rejects.toThrow('offline');
  expect(query.mock.calls.some(([sql]) => sql.includes('ai_polza_discover'))).toBe(false);
  await Promise.all([service.discoverIfDue(), service.discoverIfDue()]);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  const calls = query.mock.calls.filter(([sql]) => sql.includes('ai_polza_discover'));
  expect(calls).toHaveLength(1);
  expect(calls[0]![1].slice(0, 2)).toEqual([8, 1]);
  expect(JSON.parse(String(calls[0]![1][2]))).toMatchObject([{ kind: 'audio', selected: false }]);
});
