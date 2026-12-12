import { nativeTools, parseNativeToolCalls } from '../../apps/api/src/ai-native-tools';
import { AiChatService } from '../../apps/api/src/ai-chat.service';
import {
  AI_IMAGE_PRESETS,
  type AiImageProfileCatalog,
  type AiImageRecipe,
} from '@asa-lab/contracts';
import { publishFixturePolicy, fixtureGenerationSql } from './ai-model-policy.fixture';
import { createHash, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { beforeAll, afterAll, it, expect, vi } from 'vitest';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { AiImageService, imageInput, imageAdminInput } from '../../apps/api/src/ai-image.service';
import { ComfyTransportError, type ComfyImageTransport } from '../../apps/api/src/ai-image-comfyui';
import {
  builtinImageProfiles,
  canonicalProfileDefinition,
} from '../../apps/api/src/ai-image-profiles';
import { AiAttachmentStorageError } from '../../apps/api/src/ai-attachments/blob-store';
import { AiTextHistoryStore } from '../../apps/api/src/ai-text-history';
import { aiClassFixture } from './ai-student-access.contract';
let legacyOwner: string, legacyThread: string, legacyRequest: string, legacyParent: string;
let legacyJob: Record<string, unknown>;
const legacyNativePayload = {
  text: 'Legacy image',
  model: null,
  source: null,
  uploads: [],
  webSearchMode: null,
  weatherCity: null,
  nativeImage: { mode: 'auto' as const, size: 512 },
};
let db: PGlite, owner: string, stranger: string, admin: string, thread: string;
const pool = {
  query: async (sql: string, params: unknown[] = []) => {
    await db.exec('SET ROLE asalab_app');
    try {
      return await db.query(sql, params);
    } finally {
      await db.exec('RESET ROLE');
    }
  },
} as unknown as pg.Pool;
async function identity(elevated = false) {
  const a = (
    await db.query<{ id: string }>(
      "INSERT INTO accounts(email,password_hash,birth_date,country) VALUES($1,'test','1990-01-01','RU') RETURNING id",
      [randomUUID() + '@example.test'],
    )
  ).rows[0]!.id;
  await db.query(
    "INSERT INTO profiles(account_id,username,display_name) VALUES($1,$2,'Image owner')",
    [a, randomUUID()],
  );
  const p = (
    await db.query<{ id: string }>(
      "INSERT INTO principals(kind,account_id) VALUES('account',$1) RETURNING id",
      [a],
    )
  ).rows[0]!.id;
  if (elevated)
    await db.query(
      "INSERT INTO capability_grants(account_id,capability,state,policy_version,granted_by) VALUES($1,'platform_admin','verified','admin-stage-a-2026-08','admin')",
      [a],
    );
  return p;
}
const transport = {
  readiness: vi.fn(async () => ({ ready: true, reason: null })),
  dispatch: vi.fn<ComfyImageTransport['dispatch']>(async () => undefined),
  recover: vi.fn<ComfyImageTransport['recover']>(async () => ({ state: 'missing' })),
  cancelPending: vi.fn(async () => false),
};
const blobs = {
  putImmutable: vi.fn(async () => undefined),
  verify: vi.fn(async () => false),
  read: vi.fn<() => Promise<Buffer | null>>(async () => null),
  remove: vi.fn(async () => true),
};
function service() {
  return new AiImageService(pool, { transport, blobs, maintenance: false });
}
async function config(enabled = true) {
  const c = await service().admin(admin);
  return service().saveAdmin(admin, { ...c, requestId: randomUUID(), enabled, sizes: [768] });
}
async function createThread() {
  return (await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [owner])).rows[0]!.id;
}
async function initialize(upgrade = false) {
  db = new PGlite();
  await applyPlan(
    {
      query: async (sql: string, params?: unknown[]) =>
        params?.length ? db.query(sql, params) : { rows: (await db.exec(sql)).at(-1)?.rows ?? [] },
    },
    planMigrations('migrations').filter((m: { version: string }) => !upgrade || m.version < '0280'),
  );
  admin = await identity(true);
  owner = await identity();
  stranger = await identity();
  thread = await createThread();
  if (!upgrade) return;
  await pool.query('SELECT ai_image_config_set($1,$2::jsonb)', [
    admin,
    JSON.stringify({
      requestId: randomUUID(),
      configurationVersion: 1,
      enabled: true,
      dailyLimit: 17,
      globalConcurrency: 2,
      sizes: [512],
    }),
  ]);
  await pool.query('SELECT ai_comfyui_config_set($1,1,$2,$3)', [
    admin,
    'http://192.168.12.20:8188',
    randomUUID(),
  ]);
  legacyOwner = await identity();
  legacyThread = (
    await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [legacyOwner])
  ).rows[0]!.id;
  legacyRequest = randomUUID();
  await pool.query('SELECT ai_image_begin($1,$2,$3,$4,512,$5,42,true,$6)', [
    legacyOwner,
    legacyThread,
    legacyRequest,
    'Legacy image',
    randomUUID(),
    'a'.repeat(64),
  ]);
  await db.query(
    "UPDATE ai_image_jobs SET state='complete',sha256=$2,size_bytes=10 WHERE request_id=$1",
    [legacyRequest, 'b'.repeat(64)],
  );
  legacyJob = (
    await db.query<Record<string, unknown>>('SELECT * FROM ai_image_jobs WHERE request_id=$1', [
      legacyRequest,
    ])
  ).rows[0]!;
  legacyParent = randomUUID();
  await db.query(
    `INSERT INTO ai_tool_image_receipts(owner_principal_id,parent_request_id,thread_id,source_user_message_id,child_request_id,prompt,size,recipe)
    SELECT $1,$2,$3,id,$4,'Legacy image',512,'flux2-klein-4b-v1' FROM ai_assistant_messages WHERE request_id=$4 AND role='user'`,
    [legacyOwner, legacyParent, legacyThread, legacyRequest],
  );
  await db.query(
    "UPDATE ai_ollama_settings SET enabled=true,model='gemma:test' WHERE singleton_key",
  );
  await publishFixturePolicy(pool, admin, 'ollama-local');
  await pool.query(
    `SELECT ai_generation_begin($1,$2,$3,$4::jsonb,'ollama-local',
    (ai_generation_policy_runtime()->>'revision')::bigint,$5::bigint)`,
    [
      legacyOwner,
      legacyThread,
      legacyParent,
      JSON.stringify(legacyNativePayload),
      (
        await db.query<{ revision: string }>(
          'SELECT revision FROM ai_ollama_settings WHERE singleton_key',
        )
      ).rows[0]!.revision,
    ],
  );
  await pool.query('SELECT ai_tool_request_options($1,$2,$3,$4::jsonb,true)', [
    legacyOwner,
    legacyThread,
    legacyParent,
    JSON.stringify(legacyNativePayload),
  ]);
  await applyPlan(
    {
      query: async (sql: string, params?: unknown[]) =>
        params?.length ? db.query(sql, params) : { rows: (await db.exec(sql)).at(-1)?.rows ?? [] },
    },
    planMigrations('migrations'),
  );
}
beforeAll(() => initialize(true), 120000);
afterAll(async () => {
  await db.close();
});
it('upgrades the complete 0279 ledger preserving saved endpoint, controls and legacy receipts', async () => {
  const settings = (await db.query('SELECT * FROM ai_image_settings')).rows[0]!;
  expect(settings).toMatchObject({
    enabled: true,
    daily_limit: 17,
    global_concurrency: 1,
    sizes: AI_IMAGE_PRESETS.map((p) => p.id),
    revision: 4,
    comfy_revision: 2,
    comfy_base_url: 'http://192.168.12.20:8188',
  });
  expect(
    (await db.query('SELECT * FROM ai_image_jobs WHERE request_id=$1', [legacyRequest])).rows[0],
  ).toEqual({
    ...legacyJob,
    profile_snapshot: null,
    profile_name: null,
    endpoint_revision: null,
    endpoint_fingerprint: null,
    purpose: 'generation',
    request_profile: null,
    request_schema: 1,
  });
  expect((await service().get(legacyOwner, legacyThread, legacyRequest)).image).toMatchObject({
    width: 512,
    height: 512,
  });
  expect(
    (
      await pool.query<{ value: unknown[] }>('SELECT ai_image_history($1,$2,$3) AS value', [
        legacyOwner,
        legacyThread,
        legacyRequest,
      ])
    ).rows[0]!.value[0],
  ).toMatchObject({ width: 512, height: 512 });
  // Existing exact SQL receipt replay remains free after 512 leaves new admission.
  await pool.query('SELECT ai_image_begin($1,$2,$3,$4,512,$5,42,false,$6)', [
    legacyOwner,
    legacyThread,
    legacyRequest,
    'Legacy image',
    randomUUID(),
    'a'.repeat(64),
  ]);
  expect(
    (await db.query('SELECT * FROM ai_image_jobs WHERE request_id=$1', [legacyRequest])).rows[0],
  ).toEqual({
    ...legacyJob,
    profile_snapshot: null,
    profile_name: null,
    endpoint_revision: null,
    endpoint_fingerprint: null,
    purpose: 'generation',
    request_profile: null,
    request_schema: 1,
  });
  expect(
    (await service().replayTool(legacyOwner, legacyThread, legacyParent))?.image,
  ).toMatchObject({ width: 512, height: 512 });
  expect(
    (
      await pool.query<{ value: boolean }>(
        'SELECT ai_tool_request_options($1,$2,$3,$4::jsonb,false) AS value',
        [legacyOwner, legacyThread, legacyParent, JSON.stringify(legacyNativePayload)],
      )
    ).rows[0]!.value,
  ).toBe(true);
  await expect(service().replayTool(stranger, legacyThread, legacyParent)).rejects.toThrow();
  const replayInput = { requestId: legacyRequest, prompt: 'Legacy image', size: 512 };
  const quotaBefore = (await db.query('SELECT * FROM ai_assistant_request_quota')).rows;
  const usageBefore = (await db.query('SELECT * FROM ai_usage_journal')).rows;
  expect((await service().create(legacyOwner, legacyThread, replayInput)).image).toMatchObject({
    width: 512,
    height: 512,
  });
  await expect(
    service().create(legacyOwner, legacyThread, { ...replayInput, recipe: 'sdxl-base-1.0@1' }),
  ).rejects.toMatchObject({ code: 'ai_image_conflict', status: 409 });
  expect(
    (
      await service().create(legacyOwner, legacyThread, {
        ...replayInput,
        recipe: 'flux2-klein-4b-v1',
      })
    ).requestId,
  ).toBe(legacyRequest);
  await expect(
    service().create(legacyOwner, legacyThread, { ...replayInput, prompt: 'Different intent' }),
  ).rejects.toThrow();
  await expect(service().create(stranger, legacyThread, replayInput)).rejects.toThrow();
  await expect(
    service().create(legacyOwner, legacyThread, { ...replayInput, requestId: randomUUID() }),
  ).rejects.toThrow();
  await db.query(
    "UPDATE ai_image_jobs SET state='submitting',sha256=NULL,size_bytes=NULL WHERE request_id=$1",
    [legacyRequest],
  );
  expect((await service().create(legacyOwner, legacyThread, replayInput)).state).toBe('submitting');
  expect((await service().get(legacyOwner, legacyThread, legacyRequest)).state).toBe('submitting');
  expect((await service().pendingTools(legacyOwner, legacyThread))[0]?.requestId).toBe(
    legacyRequest,
  );
  await db.query("UPDATE ai_image_jobs SET state='admitted' WHERE request_id=$1", [legacyRequest]);
  expect((await service().create(legacyOwner, legacyThread, replayInput)).state).toBe('admitted');
  expect((await db.query('SELECT * FROM ai_assistant_request_quota')).rows).toEqual(quotaBefore);
  expect((await db.query('SELECT * FROM ai_usage_journal')).rows).toEqual(usageBefore);
  const fetchImpl = vi.fn<typeof fetch>();
  const queries = vi.fn(async (sql: string, params: unknown[] = []) => pool.query(sql, params));
  const chat = new AiChatService({ query: queries } as unknown as pg.Pool, {
    images: service(),
    fetchImpl,
  });
  const nativeReplay = (actor = legacyOwner, request = legacyParent, text = 'Legacy image') =>
    chat.sendStream(
      actor,
      legacyThread,
      text,
      request,
      () => undefined,
      new AbortController().signal,
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      legacyNativePayload.nativeImage,
    );
  const nativeQuota = (await db.query('SELECT * FROM ai_assistant_request_quota')).rows;
  const holds = (await db.query('SELECT * FROM ai_token_budget_reservations')).rows;
  const nativeReceipts = (await db.query('SELECT * FROM ai_tool_request_receipts')).rows;
  expect(await nativeReplay()).toMatchObject({
    replayed: true,
    imageJob: { requestId: legacyRequest },
  });
  await expect(nativeReplay(legacyOwner, randomUUID())).rejects.toMatchObject({
    code: 'ai_input_invalid',
  });
  await expect(nativeReplay(legacyOwner, legacyParent, 'Different intent')).rejects.toThrow();
  await expect(nativeReplay(stranger)).rejects.toThrow();
  expect((await db.query('SELECT * FROM ai_assistant_request_quota')).rows).toEqual(nativeQuota);
  expect((await db.query('SELECT * FROM ai_token_budget_reservations')).rows).toEqual(holds);
  expect(
    queries.mock.calls.some(([sql]) =>
      /ai_runtime_config|ai_ollama_runtime|ai_generation_begin|ai_chat_begin/.test(sql),
    ),
  ).toBe(false);
  expect((await db.query('SELECT * FROM ai_tool_request_receipts')).rows).toEqual(nativeReceipts);
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(transport.dispatch).not.toHaveBeenCalled();
  const before = await service().admin(admin);
  await service().saveAdmin(admin, {
    ...before,
    requestId: randomUUID(),
    enabled: false,
    dailyLimit: 10,
    globalConcurrency: 1,
  });
  expect(
    (await pool.query<{ value: string }>('SELECT ai_comfyui_runtime() AS value')).rows[0]!.value,
  ).toBe('http://192.168.12.20:8188');
  await db.close();
  await initialize();
}, 120000);
it('defaults disabled; validates bounded admin/prompt payloads', async () => {
  expect((await service().admin(admin)).enabled).toBe(false);
  expect(() => imageInput({ requestId: randomUUID(), prompt: '', size: 768 })).toThrow();
  expect(() =>
    imageAdminInput({
      requestId: randomUUID(),
      configurationVersion: 1,
      enabled: true,
      dailyLimit: 101,
      globalConcurrency: 1,
      sizes: [768],
    }),
  ).toThrow();
  await expect(service().admin(stranger)).rejects.toThrow();
});
it('admits local image without any text keys, dispatches once, unknown keeps global budget and journal token NULL', async () => {
  await config();
  const id = randomUUID();
  transport.dispatch.mockRejectedValueOnce(new Error('timeout'));
  const s = service();
  const job = await s.create(owner, thread, { requestId: id, prompt: 'A blue cube', size: 768 });
  expect(job.state).toBe('submitting');
  await s.create(owner, thread, { requestId: id, prompt: 'A blue cube', size: 768 });
  expect(transport.dispatch).toHaveBeenCalledTimes(1);
  await expect(
    s.create(owner, thread, { requestId: id, prompt: 'different', size: 768 }),
  ).rejects.toThrow();
  await expect(s.get(stranger, thread, id)).rejects.toThrow();
  const waiting = await s.create(owner, thread, {
    requestId: randomUUID(),
    prompt: 'other',
    size: 768,
  });
  expect(waiting.state).toBe('admitted');
  await s.cancel(owner, thread, waiting.requestId);
  await s.sweep();
  expect((await s.get(owner, thread, id)).state).toBe('unknown');
  const rows = (
    await db.query<{
      provider: string;
      input_tokens: null;
      output_tokens: null;
      operation: string;
    }>(
      'SELECT provider,operation,input_tokens,output_tokens FROM ai_usage_journal WHERE request_id=$1',
      [id],
    )
  ).rows;
  expect(rows[0]).toMatchObject({
    provider: 'comfyui',
    operation: 'image',
    input_tokens: null,
    output_tokens: null,
  });
  expect((await db.query('SELECT * FROM ai_paid_operation_quota')).rows).toHaveLength(0);
});
it('cancellation never interrupts or refunds unknown; deleted receipt denies UUID reuse', async () => {
  const row = (
    await db.query<{ request_id: string }>('SELECT request_id FROM ai_image_jobs LIMIT 1')
  ).rows[0]!;
  await service().cancel(owner, thread, row.request_id);
  expect(transport.cancelPending).not.toHaveBeenCalled();
  await pool.query('SELECT ai_chat_delete($1,$2)', [owner, thread]);
  expect((await db.query('SELECT * FROM ai_assistant_request_quota')).rows).toHaveLength(2);
  await expect(
    service().create(owner, thread, {
      requestId: row.request_id,
      prompt: 'A blue cube',
      size: 768,
    }),
  ).rejects.toThrow();
});
async function expireImageLeases() {
  await db.exec('UPDATE ai_image_jobs SET lease_until=NULL');
}
it('reconciles the cancelled unknown UUID without dispatch and then releases GPU only after known failure', async () => {
  await expireImageLeases();
  transport.recover.mockResolvedValueOnce({ state: 'failed' });
  await service().sweep();
  expect(
    (await db.query<{ state: string }>('SELECT state FROM ai_image_jobs LIMIT 1')).rows[0]!.state,
  ).toBe('cancelled');
  expect(transport.dispatch).toHaveBeenCalledTimes(1);
});
it('unknown immutable PUT is never retried; verified image persists in history and private bytes; deletion cleans output without refund', async () => {
  thread = await createThread();
  const id = randomUUID();
  const png = Buffer.from('sanitized output from trusted transport');
  const s = service();
  await s.create(owner, thread, { requestId: id, prompt: 'A green cube', size: 768 });
  transport.recover.mockResolvedValueOnce({ state: 'complete', png });
  blobs.putImmutable.mockRejectedValueOnce(new AiAttachmentStorageError('unknown'));
  await s.sweep();
  expect((await s.get(owner, thread, id)).state).toBe('storing');
  expect(blobs.putImmutable).toHaveBeenCalledTimes(1);
  await expireImageLeases();
  await s.sweep();
  expect((await s.get(owner, thread, id)).state).toBe('storing');
  expect(blobs.putImmutable).toHaveBeenCalledTimes(1);
  blobs.verify.mockResolvedValueOnce(true);
  await expireImageLeases();
  await s.sweep();
  const completed = await s.get(owner, thread, id);
  expect(completed.image?.downloadUrl).toContain(id);
  expect(completed.state).toBe('complete');
  const history = await new AiTextHistoryStore(pool).messages(owner, thread);
  expect(history).toHaveLength(2);
  expect(history[0]?.generationKind).toBe('image');
  expect(history[1]?.generatedImages?.[0]?.requestId).toBe(id);
  blobs.read.mockResolvedValueOnce(png);
  expect(await s.bytes(owner, thread, id)).toEqual(png);
  await expect(s.bytes(stranger, thread, id)).rejects.toThrow();
  const permit = await s.acquireTransfer(owner);
  await expect(s.acquireTransfer(owner)).rejects.toThrow();
  await s.releaseTransfer(owner, permit);
  await pool.query('SELECT ai_chat_delete($1,$2)', [owner, thread]);
  await expireImageLeases();
  await s.sweep();
  expect(blobs.remove).toHaveBeenCalledTimes(1);
  expect((await db.query('SELECT * FROM ai_assistant_request_quota')).rows).toHaveLength(3);
  expect(
    (await db.query("SELECT * FROM ai_usage_journal WHERE provider='comfyui'")).rows,
  ).toHaveLength(3);
});
it('disabled image settings and archived threads fail before another dispatch; admin CAS replay is immutable', async () => {
  await config(false);
  const t = await createThread();
  const before = transport.dispatch.mock.calls.length;
  await expect(
    service().create(owner, t, { requestId: randomUUID(), prompt: 'x', size: 768 }),
  ).rejects.toThrow();
  const c = await service().admin(admin);
  const input = { ...c, requestId: randomUUID(), enabled: true };
  await service().saveAdmin(admin, input);
  await service().saveAdmin(admin, input);
  await expect(service().saveAdmin(admin, { ...input, dailyLimit: 11 })).rejects.toThrow();
  await pool.query('SELECT * FROM ai_text_archive($1,$2,true)', [owner, t]);
  await expect(
    service().create(owner, t, { requestId: randomUUID(), prompt: 'x', size: 768 }),
  ).rejects.toThrow();
  expect(transport.dispatch).toHaveBeenCalledTimes(before);
});
it('school deny remains authoritative for image admission independent of local model readiness', async () => {
  const adminPool = {
    query: async (sql: string, params: unknown[] = []) => db.query(sql, params),
  } as unknown as pg.Pool;
  const f = await aiClassFixture(adminPool, pool);
  const t = randomUUID();
  await db.query(
    'INSERT INTO ai_assistant_threads(id,account_id,owner_principal_id) VALUES($1,NULL,$2)',
    [t, f.principalId],
  );
  const before = transport.dispatch.mock.calls.length;
  await expect(
    service().create(f.principalId, t, { requestId: randomUUID(), prompt: 'x', size: 768 }),
  ).rejects.toThrow();
  expect(transport.dispatch).toHaveBeenCalledTimes(before);
});
it('image UUID tombstones do not consume the existing text hourly budget', async () => {
  const t = await createThread();
  for (let i = 0; i < 30; i++) {
    const request = randomUUID(),
      provider = randomUUID();
    await db.query(
      "INSERT INTO ai_image_jobs(owner_principal_id,request_id,thread_id,provider_id,marker,seed,prompt,payload_digest,graph_digest,size,settings_snapshot) VALUES($1,$2,$3,$4,$5,1,'quota fixture',$6,$6,512,'{}')",
      [owner, request, t, provider, 'ASA_' + provider.replaceAll('-', ''), '0'.repeat(64)],
    );
    await db.query(
      'INSERT INTO ai_assistant_request_quota(account_id,owner_principal_id,request_id) SELECT account_id,id,$2 FROM principals WHERE id=$1',
      [owner, request],
    );
    await db.query("UPDATE ai_image_jobs SET state='failed' WHERE request_id=$1", [request]);
  }
  await db.query(
    "UPDATE ai_ollama_settings SET enabled=true,model='gemma:test' WHERE singleton_key",
  );
  const revision = (
    await db.query<{ revision: string }>(
      'SELECT revision FROM ai_ollama_settings WHERE singleton_key',
    )
  ).rows[0]!.revision;
  await publishFixturePolicy(pool, admin, 'ollama-local');
  const result = await pool.query<{ admitted: boolean }>(fixtureGenerationSql, [
    owner,
    t,
    randomUUID(),
    'A text question',
    revision,
  ]);
  expect(result.rows[0]?.admitted).toBe(true);
});
it('lost dispatch-CAS response is reconciled without ever posting the provider job', async () => {
  const other = await identity();
  const t = (await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [other])).rows[0]!
    .id;
  let lose = true;
  const uncertainPool = {
    query: async (sql: string, params: unknown[]) => {
      const result = await pool.query(sql, params);
      if (lose && sql.includes('ai_image_dispatch(')) {
        lose = false;
        throw new Error('database response disconnected');
      }
      return result;
    },
  } as unknown as pg.Pool;
  const s = new AiImageService(uncertainPool, { transport, blobs, maintenance: false });
  const id = randomUUID();
  const before = transport.dispatch.mock.calls.length;
  await expect(
    s.create(other, t, { requestId: id, prompt: 'One exact image', size: 768 }),
  ).rejects.toThrow();
  expect(
    (await s.create(other, t, { requestId: id, prompt: 'One exact image', size: 768 })).state,
  ).toBe('submitting');
  expect(transport.dispatch).toHaveBeenCalledTimes(before);
});

it('labels definite pre-admission size rejection distinctly from generic post-commit read denial', async () => {
  const fresh = await identity();
  const t = (await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [fresh])).rows[0]!
    .id;
  await expect(
    service().create(fresh, t, { requestId: randomUUID(), prompt: 'x', size: 1024 }),
  ).rejects.toMatchObject({ code: 'ai_image_not_admitted', status: 400 });
  const row = (
    await db.query<{
      owner_principal_id: string;
      thread_id: string;
      request_id: string;
      prompt: string;
    }>(
      "SELECT owner_principal_id,thread_id,request_id,prompt FROM ai_image_jobs WHERE state='submitting' ORDER BY created_at DESC LIMIT 1",
    )
  ).rows[0]!;
  const afterCommitPool = {
    query: async (sql: string, params: unknown[]) => {
      if (sql.startsWith('SELECT ai_image_get(')) throw new Error('AI_SCOPE_DENIED');
      return pool.query(sql, params);
    },
  } as unknown as pg.Pool;
  await expect(
    new AiImageService(afterCommitPool, { transport, blobs, maintenance: false }).create(
      row.owner_principal_id,
      row.thread_id,
      { requestId: row.request_id, prompt: row.prompt, size: 768 },
    ),
  ).rejects.toMatchObject({ code: 'ai_image_denied', status: 403 });
});
it('confirmed readiness rejection creates no receipt and permits the same UUID after recovery; post-admission 503 stays uncertain', async () => {
  const s = service();
  await expireImageLeases();
  transport.recover.mockResolvedValueOnce({ state: 'failed' });
  await s.sweep();
  const fresh = await identity();
  const t = (await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [fresh])).rows[0]!
    .id;
  const requestId = randomUUID();
  transport.readiness.mockResolvedValueOnce({ ready: false, reason: null });
  await expect(
    s.create(fresh, t, { requestId, prompt: 'Local readiness race', size: 768 }),
  ).rejects.toMatchObject({ code: 'ai_image_not_admitted', status: 503 });
  expect(
    (await db.query('SELECT * FROM ai_image_jobs WHERE request_id=$1', [requestId])).rows,
  ).toHaveLength(0);
  expect(
    (await db.query('SELECT * FROM ai_assistant_request_quota WHERE request_id=$1', [requestId]))
      .rows,
  ).toHaveLength(0);
  expect(
    (await s.create(fresh, t, { requestId, prompt: 'Local readiness race', size: 768 })).state,
  ).toBe('submitting');
  const afterCommitPool = {
    query: async (sql: string, params: unknown[]) => {
      if (sql.startsWith('SELECT ai_image_get(')) throw new Error('AI_IMAGE_UNAVAILABLE');
      return pool.query(sql, params);
    },
  } as unknown as pg.Pool;
  await expect(
    new AiImageService(afterCommitPool, { transport, blobs, maintenance: false }).create(fresh, t, {
      requestId,
      prompt: 'Local readiness race',
      size: 768,
    }),
  ).rejects.toMatchObject({ code: 'ai_image_unavailable', status: 503 });
});
it('deleting an uncertain storing job releases only the finished GPU slot while retaining late-write cleanup and immutable quota', async () => {
  const s = service();
  await expireImageLeases();
  transport.recover.mockResolvedValueOnce({ state: 'failed' });
  await s.sweep();
  const fresh = await identity();
  const t = (await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [fresh])).rows[0]!
    .id;
  const requestId = randomUUID();
  await s.create(fresh, t, {
    requestId,
    prompt: 'GPU finished before unknown object write',
    size: 768,
  });
  transport.recover.mockResolvedValueOnce({
    state: 'complete',
    png: Buffer.from('sanitized fixed provider output'),
  });
  blobs.putImmutable.mockRejectedValueOnce(new AiAttachmentStorageError('unknown'));
  await s.sweep();
  const before = (
    await db.query<{ state: string; lease_id: string; sha256: string; size_bytes: number }>(
      'SELECT state,lease_id,sha256,size_bytes FROM ai_image_jobs WHERE request_id=$1',
      [requestId],
    )
  ).rows[0]!;
  expect(before.state).toBe('storing');
  await pool.query('SELECT ai_chat_delete($1,$2)', [fresh, t]);
  const deleted = (
    await db.query<{
      state: string;
      cleanup_required: boolean;
      put_uncertain: boolean;
      sha256: string;
      prompt: null;
    }>(
      'SELECT state,cleanup_required,put_uncertain,sha256,prompt FROM ai_image_jobs WHERE request_id=$1',
      [requestId],
    )
  ).rows[0]!;
  expect(deleted).toMatchObject({
    state: 'cancelled',
    cleanup_required: true,
    put_uncertain: true,
    sha256: before.sha256,
    prompt: null,
  });
  const finished = (
    await db.query<{ status: string; finished_at: string }>(
      'SELECT status,finished_at FROM ai_usage_journal WHERE request_id=$1',
      [requestId],
    )
  ).rows[0]!;
  expect(finished.status).toBe('cancelled');
  expect(finished.finished_at).not.toBeNull();
  expect(
    (
      await pool.query<{ changed: boolean }>(
        "SELECT ai_image_transition($1,$2,$3,'running') AS changed",
        [fresh, requestId, before.lease_id],
      )
    ).rows[0]?.changed,
  ).toBe(false);
  await pool.query("SELECT ai_image_transition($1,$2,$3,'complete')", [
    fresh,
    requestId,
    before.lease_id,
  ]);
  const nextThread = (await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [fresh]))
    .rows[0]!.id;
  const nextId = randomUUID();
  expect(
    (
      await s.create(fresh, nextThread, {
        requestId: nextId,
        prompt: 'A second local image',
        size: 768,
      })
    ).state,
  ).toBe('submitting');
  // The scheduler observes active GPU work before lower-priority object cleanup.
  await s.sweep();
  let lateObjectPresent = true;
  blobs.remove.mockImplementationOnce(async () => {
    lateObjectPresent = false;
    return true;
  });
  await db.query('UPDATE ai_image_jobs SET lease_until=NULL WHERE request_id=$1', [requestId]);
  await s.sweep();
  expect(lateObjectPresent).toBe(false);
  lateObjectPresent = true;
  blobs.remove.mockImplementationOnce(async () => {
    lateObjectPresent = false;
    return true;
  });
  await db.query('UPDATE ai_image_jobs SET lease_until=NULL WHERE request_id=$1', [requestId]);
  await s.sweep();
  expect(lateObjectPresent).toBe(false);
  expect(
    (
      await db.query(
        'SELECT state,cleanup_required,put_uncertain FROM ai_image_jobs WHERE request_id=$1',
        [requestId],
      )
    ).rows[0],
  ).toMatchObject({ state: 'cancelled', cleanup_required: true, put_uncertain: true });
  expect(
    (
      await db.query('SELECT status,finished_at FROM ai_usage_journal WHERE request_id=$1', [
        requestId,
      ])
    ).rows[0],
  ).toEqual(finished);
  expect(
    (
      await db.query('SELECT * FROM ai_assistant_request_quota WHERE owner_principal_id=$1', [
        fresh,
      ])
    ).rows,
  ).toHaveLength(2);
  expect(
    (await db.query('SELECT * FROM ai_assistant_messages WHERE thread_id=$1', [t])).rows,
  ).toHaveLength(0);
  // Unknown GPU work has no finished output descriptor and must retain its permit after deletion.
  await db.query('UPDATE ai_image_jobs SET lease_until=NULL WHERE request_id=$1', [nextId]);
  transport.recover.mockResolvedValueOnce({ state: 'missing' });
  await s.sweep();
  await s.cancel(fresh, nextThread, nextId);
  await pool.query('SELECT ai_chat_delete($1,$2)', [fresh, nextThread]);
  expect(
    (
      await db.query<{ state: string }>('SELECT state FROM ai_image_jobs WHERE request_id=$1', [
        nextId,
      ])
    ).rows[0]?.state,
  ).toBe('unknown');
  const thirdThread = (await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [fresh]))
    .rows[0]!.id;
  const waiting = await s.create(fresh, thirdThread, {
    requestId: randomUUID(),
    prompt: 'Must wait for known terminal GPU result',
    size: 768,
  });
  expect(waiting).toMatchObject({ state: 'admitted', queuePaused: true });
  await s.cancel(fresh, thirdThread, waiting.requestId);
});
it('cleanup_done defensively closes historical deleted storing rows without erasing their uncertain PUT tombstone', async () => {
  const j = (
    await db.query<{ owner_principal_id: string; request_id: string }>(
      'SELECT owner_principal_id,request_id FROM ai_image_jobs WHERE deleted_at IS NOT NULL AND put_uncertain AND cleanup_required ORDER BY created_at DESC LIMIT 1',
    )
  ).rows[0]!;
  // Reproduce the persisted state left by the previous deletion implementation.
  await db.query("UPDATE ai_image_jobs SET state='storing',lease_until=NULL WHERE request_id=$1", [
    j.request_id,
  ]);
  await db.query(
    "UPDATE ai_usage_journal SET status='running',finished_at=NULL WHERE request_id=$1",
    [j.request_id],
  );
  await service().sweep();
  expect(
    (
      await db.query(
        'SELECT state,cleanup_required,put_uncertain FROM ai_image_jobs WHERE request_id=$1',
        [j.request_id],
      )
    ).rows[0],
  ).toMatchObject({ state: 'cancelled', cleanup_required: true, put_uncertain: true });
  expect(
    (
      await db.query<{ status: string }>(
        'SELECT status FROM ai_usage_journal WHERE request_id=$1',
        [j.request_id],
      )
    ).rows[0]?.status,
  ).toBe('cancelled');
});

it('atomically turns an admitted local text request into one owner-scoped image job', async () => {
  await config();
  const actor = await identity();
  const chat = (await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [actor]))
    .rows[0]!.id;
  await db.query(
    "UPDATE ai_image_jobs SET state='failed' WHERE state IN('admitted','submitting','unknown','running','storing')",
  );
  await db.query(
    "UPDATE ai_ollama_settings SET enabled=true,model='gemma:test' WHERE singleton_key",
  );
  const revision = (
    await db.query<{ revision: string }>(
      'SELECT revision FROM ai_ollama_settings WHERE singleton_key',
    )
  ).rows[0]!.revision;
  await publishFixturePolicy(pool, admin, 'ollama-local');
  const fp8Settings = await service().saveAdmin(admin, {
    ...(await service().admin(admin)),
    requestId: randomUUID(),
    recipe: 'flux2-klein-4b-fp8-izo-v1',
  });
  const parent = randomUUID();
  const childPrompt = 'A detailed sunlit forest with a village and winding path';
  expect(
    (
      await pool.query<{ admitted: boolean }>(fixtureGenerationSql, [
        actor,
        chat,
        parent,
        'Нарисуй красивый лес и деревню',
        revision,
      ])
    ).rows[0]?.admitted,
  ).toBe(true);
  const options = {
    text: 'Нарисуй красивый лес и деревню',
    nativeImage: { mode: 'auto', size: 768 },
  };
  await pool.query('SELECT ai_tool_request_options($1,$2,$3,$4::jsonb,true)', [
    actor,
    chat,
    parent,
    JSON.stringify(options),
  ]);
  await pool.query('SELECT ai_tool_policy_snapshot($1,$2,$3) AS value', [actor, chat, parent]);
  await expect(
    service().saveAdmin(admin, {
      ...fp8Settings,
      requestId: randomUUID(),
      recipe: 'flux2-klein-4b-v1',
    }),
  ).rejects.toThrow();
  const before = transport.dispatch.mock.calls.length;
  const offered = nativeTools({
    imageSizes: [768],
    imageRecipe: fp8Settings.recipe,
    search: false,
    weather: false,
  });
  const parsed = parseNativeToolCalls(
    [
      {
        function: {
          name: 'generate_image',
          arguments: { prompt: childPrompt, size: 768, model: fp8Settings.recipe },
        },
      },
    ],
    offered,
  )[0]!;
  const job = await service().createFromTool(
    actor,
    chat,
    parent,
    parsed.arguments.prompt as string,
    768,
    new AbortController().signal,
    parsed.arguments.model as typeof fp8Settings.recipe,
  );
  expect(job.state).toBe('admitted');
  expect(transport.dispatch.mock.calls.length).toBe(before);
  await service().sweep();
  expect(
    (
      await db.query<{ size: number }>('SELECT size FROM ai_image_jobs WHERE request_id=$1', [
        job.requestId,
      ])
    ).rows[0]?.size,
  ).toBe(768);
  expect(transport.dispatch.mock.calls.length).toBe(before + 1);
  expect(
    (
      await db.query<{ recipe: string }>(
        'SELECT recipe FROM ai_tool_image_receipts WHERE child_request_id=$1',
        [job.requestId],
      )
    ).rows[0]!.recipe,
  ).toBe('flux2-klein-4b-fp8-izo-v1');
  expect((await service().replayTool(actor, chat, parent))?.requestId).toBe(job.requestId);
  expect(
    (await service().pendingTools(actor, chat)).some((item) => item.requestId === job.requestId),
  ).toBe(true);
  expect(
    (
      await db.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM ai_assistant_messages WHERE thread_id=$1 AND role='user'",
        [chat],
      )
    ).rows[0]?.count,
  ).toBe('1');
  expect(
    (
      await db.query<{ active_request_id: string | null }>(
        'SELECT active_request_id FROM ai_assistant_threads WHERE id=$1',
        [chat],
      )
    ).rows[0]?.active_request_id,
  ).toBeNull();
  const acknowledged = await new AiTextHistoryStore(pool).messages(actor, chat);
  expect(
    acknowledged.find((item) => item.role === 'assistant' && item.requestId === parent)?.content,
  ).toContain('Задание');
  const lease = randomUUID();
  await db.query(
    "UPDATE ai_image_jobs SET lease_id=$2,lease_until=clock_timestamp()+interval '2 minutes' WHERE request_id=$1",
    [job.requestId, lease],
  );
  expect(
    (
      await pool.query<{ value: boolean }>(
        'SELECT ai_image_transition($1,$2,$3,$4::varchar,$5::varchar,$6::integer,$7::varchar) AS value',
        [actor, job.requestId, lease, 'storing', 'a'.repeat(64), 3, null],
      )
    ).rows[0]?.value,
  ).toBe(true);
  expect(
    (
      await pool.query<{ value: boolean }>(
        'SELECT ai_image_transition($1,$2,$3,$4::varchar,$5::varchar,$6::integer,$7::varchar) AS value',
        [actor, job.requestId, lease, 'complete', null, null, null],
      )
    ).rows[0]?.value,
  ).toBe(true);
  const completed = await new AiTextHistoryStore(pool).messages(actor, chat);
  expect(completed.filter((item) => item.role === 'assistant')).toHaveLength(1);
  expect(completed.filter((item) => item.role === 'user')).toHaveLength(1);
  expect(
    completed.filter((item) => item.role === 'assistant' && item.generatedImages?.length),
  ).toHaveLength(1);
  expect(
    completed.find((item) => item.role === 'assistant' && item.requestId === parent)
      ?.generatedImages?.[0]?.requestId,
  ).toBe(job.requestId);
  expect(
    (
      await db.query<{ source_user_message_id: string; child_request_id: string }>(
        'SELECT source_user_message_id,child_request_id FROM ai_tool_image_receipts WHERE owner_principal_id=$1 AND parent_request_id=$2',
        [actor, parent],
      )
    ).rows[0],
  ).toMatchObject({
    child_request_id: job.requestId,
    source_user_message_id: completed.find((item) => item.role === 'user')?.id,
  });
  const manualThread = (
    await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [actor])
  ).rows[0]!.id;
  const manual = await service().create(actor, manualThread, {
    requestId: randomUUID(),
    prompt: 'Manual landscape',
    size: 768,
  });
  const manualLease = randomUUID();
  await db.query(
    "UPDATE ai_image_jobs SET lease_id=$2,lease_until=clock_timestamp()+interval '2 minutes' WHERE request_id=$1",
    [manual.requestId, manualLease],
  );
  await pool.query(
    'SELECT ai_image_transition($1,$2,$3,$4::varchar,$5::varchar,$6::integer,$7::varchar)',
    [actor, manual.requestId, manualLease, 'storing', 'b'.repeat(64), 3, null],
  );
  await pool.query(
    'SELECT ai_image_transition($1,$2,$3,$4::varchar,$5::varchar,$6::integer,$7::varchar)',
    [actor, manual.requestId, manualLease, 'complete', null, null, null],
  );
  const manualHistory = await new AiTextHistoryStore(pool).messages(actor, manualThread);
  expect(manualHistory.filter((item) => item.role === 'assistant')).toHaveLength(1);
  expect(manualHistory[1]?.generatedImages?.[0]?.requestId).toBe(manual.requestId);
  await expect(service().replayTool(stranger, chat, parent)).rejects.toThrow();
});

it('uses the six preset dimensions in durable owner history and rejects new 512 jobs', async () => {
  await db.query(
    "UPDATE ai_image_jobs SET state='failed' WHERE state IN('admitted','submitting','unknown','running','storing')",
  );
  const settings = await service().admin(admin);
  const ids = AI_IMAGE_PRESETS.map((p) => p.id);
  await service().saveAdmin(admin, {
    ...settings,
    requestId: randomUUID(),
    enabled: true,
    sizes: ids,
  });
  const actor = await identity();
  const chat = (await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [actor]))
    .rows[0]!.id;
  expect((await service().status(actor)).sizes).toEqual(ids);
  for (const preset of AI_IMAGE_PRESETS) {
    const id = randomUUID();
    await service().create(actor, chat, {
      requestId: id,
      prompt: 'Test dimensions',
      size: preset.id,
    });
    await db.query(
      "UPDATE ai_image_jobs SET state='complete',sha256=$2,size_bytes=10,put_started=true,put_uncertain=false WHERE request_id=$1",
      [id, 'a'.repeat(64)],
    );
    const visible = await service().get(actor, chat, id);
    expect(visible.image).toMatchObject({ width: preset.width, height: preset.height });
    const stored = (
      await pool.query<{ value: { width: number; height: number }[] }>(
        'SELECT ai_image_history($1,$2,$3) AS value',
        [actor, chat, id],
      )
    ).rows[0]!.value;
    expect(stored[0]).toMatchObject({ width: preset.width, height: preset.height });
    expect(
      (
        await pool.query<{ value: unknown[] }>('SELECT ai_image_history($1,$2,$3) AS value', [
          stranger,
          chat,
          id,
        ])
      ).rows[0]!.value,
    ).toEqual([]);
  }
  expect(() =>
    imageInput({ requestId: randomUUID(), prompt: 'New small image', size: 512 }),
  ).toThrow();
  await expect(
    service().saveAdmin(admin, {
      ...(await service().admin(admin)),
      requestId: randomUUID(),
      sizes: [512],
    }),
  ).rejects.toThrow();
});

it('pins FP8 admission and digest, preserves old-client config, rejects active profile switches and stale recipe admission', async () => {
  await db.query(
    "UPDATE ai_image_jobs SET state='failed' WHERE state IN('admitted','submitting','unknown','running','storing')",
  );
  await db.query('UPDATE ai_assistant_threads SET busy_until=NULL,active_request_id=NULL');
  const recipe = 'flux2-klein-4b-fp8-izo-v1';
  let settings = await service().saveAdmin(admin, {
    ...(await service().admin(admin)),
    requestId: randomUUID(),
    enabled: true,
    recipe,
  });
  const { recipe: omitted, ...oldClient } = settings;
  expect(omitted).toBe(recipe);
  settings = await service().saveAdmin(admin, { ...oldClient, requestId: randomUUID() });
  expect(settings.recipe).toBe(recipe);
  const actor = await identity();
  const chat = (await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [actor]))
    .rows[0]!.id;
  const requestId = randomUUID();
  const before = transport.dispatch.mock.calls.length;
  await service().create(actor, chat, { requestId, prompt: 'FP8 tree', size: 1024 });
  const row = (
    await db.query<{ recipe: string; graph_digest: string; settings_snapshot: { recipe: string } }>(
      'SELECT recipe,graph_digest,settings_snapshot FROM ai_image_jobs WHERE request_id=$1',
      [requestId],
    )
  ).rows[0]!;
  expect(row.recipe).toBe(recipe);
  expect(row.settings_snapshot.recipe).toBe(recipe);
  expect(row.graph_digest).toMatch(/^[a-f0-9]{64}$/);
  transport.recover.mockResolvedValueOnce({ state: 'missing' });
  await db.query('UPDATE ai_image_jobs SET lease_until=NULL WHERE request_id=$1', [requestId]);
  await service().sweep();
  expect(transport.recover.mock.calls.at(-1)?.[4]).toBe(recipe);
  expect(transport.recover.mock.calls.at(-1)?.[5]).toMatchObject({ recipeKey: recipe });
  expect(transport.dispatch.mock.calls.length).toBe(before + 1);
  expect(transport.dispatch.mock.calls.at(-1)?.[5]).toBe(recipe);
  expect(transport.dispatch.mock.calls.at(-1)?.[6]).toMatchObject({ recipeKey: recipe });
  await expect(
    service().saveAdmin(admin, {
      ...settings,
      requestId: randomUUID(),
      recipe: 'flux2-klein-4b-v1',
    }),
  ).rejects.toThrow();
  await service().create(actor, chat, { requestId, prompt: 'FP8 tree', size: 1024 });
  expect(transport.dispatch.mock.calls.length).toBe(before + 1);
  await db.query("UPDATE ai_image_jobs SET state='failed' WHERE request_id=$1", [requestId]);
  await service().saveAdmin(admin, {
    ...settings,
    requestId: randomUUID(),
    recipe: 'flux2-klein-4b-v1',
  });
  await expect(
    pool.query('SELECT ai_image_begin($1,$2,$3,$4,1024,$5,42,true,$6,$7)', [
      actor,
      chat,
      randomUUID(),
      'Stale profile',
      randomUUID(),
      'a'.repeat(64),
      recipe,
    ]),
  ).rejects.toThrow(/AI_CONFIG_CHANGED/);
  expect((await service().get(actor, chat, requestId)).state).toBe('failed');
});
it('does not let 121 recurring uncertain-PUT tombstones starve a free GPU and still cleans during active observation', async () => {
  await db.query(
    "UPDATE ai_image_jobs SET state='failed' WHERE state IN('admitted','submitting','unknown','running','storing')",
  );
  await config();
  const actor = await identity();
  const chat = (await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [actor]))
    .rows[0]!.id;
  await db.query(
    `INSERT INTO ai_image_jobs(owner_principal_id,request_id,thread_id,provider_id,marker,seed,prompt,payload_digest,graph_digest,size,settings_snapshot,state,cancel_requested,sha256,size_bytes,put_started,put_uncertain,cleanup_required,created_at)
    SELECT $1,gen_random_uuid(),$2,p.id,'ASA_'||replace(p.id::text,'-',''),1,NULL,$3,$3,768,'{}','cancelled',true,$3,3,true,true,true,clock_timestamp()-interval '1 day'
    FROM (SELECT gen_random_uuid() AS id FROM generate_series(1,121)) p`,
    [actor, chat, 'a'.repeat(64)],
  );
  const request = randomUUID();
  await pool.query('SELECT ai_image_begin($1,$2,$3,$4,768,$5,42,true,$6,$7)', [
    actor,
    chat,
    request,
    'Accepted after 121 cleanup tombstones',
    randomUUID(),
    'b'.repeat(64),
    'flux2-klein-4b-v1',
  ]);
  const s = service();
  const dispatched = transport.dispatch.mock.calls.length;
  const removed = blobs.remove.mock.calls.length;
  await s.sweep();
  expect(transport.dispatch.mock.calls.length).toBe(dispatched + 1);
  expect((await s.get(actor, chat, request)).state).toBe('submitting');
  expect(blobs.remove.mock.calls.length).toBe(removed);
  const waiting = await s.create(actor, chat, {
    requestId: randomUUID(),
    prompt: 'Must not overlap active GPU',
    size: 768,
  });
  expect(waiting.state).toBe('admitted');
  transport.recover.mockResolvedValueOnce({ state: 'running' });
  await s.sweep();
  await db.query(
    "UPDATE ai_image_jobs SET lease_until=clock_timestamp()+interval '2 minutes' WHERE request_id=$1",
    [request],
  );
  await s.sweep();
  expect(blobs.remove.mock.calls.length).toBe(removed + 1);
  expect(transport.dispatch.mock.calls.length).toBe(dispatched + 1);
  expect((await s.get(actor, chat, request)).state).toBe('running');
  expect(
    (
      await db.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM ai_image_jobs WHERE owner_principal_id=$1 AND state='cancelled' AND cleanup_required AND put_uncertain",
        [actor],
      )
    ).rows[0]!.count,
  ).toBe(121);
});

const catalogFetch = vi.fn<typeof fetch>(async (url) => {
  const path = new URL(String(url)).pathname;
  if (path === '/system_stats')
    return Response.json({ system: { comfyui_version: '0.46.0' }, devices: [] });
  if (path === '/object_info')
    return Response.json({
      CheckpointLoaderSimple: {},
      UNETLoader: {},
      CLIPLoader: {},
      VAELoader: {},
    });
  const models: Record<string, string[]> = {
    checkpoints: ['sd_xl_base_1.0.safetensors'],
    diffusion_models: ['flux-2-klein-4b-fp8.safetensors'],
    text_encoders: ['qwen_3_4b.safetensors', 'qwen_3_4b_fp4_flux2.safetensors'],
    vae: ['flux2-vae.safetensors'],
  };
  return Response.json(models[path.split('/').at(-1)!] ?? [], {
    status: path.startsWith('/models/') ? 200 : 404,
  });
});
function profileService() {
  return new AiImageService(pool, {
    transport,
    blobs,
    fetchImpl: catalogFetch,
    maintenance: false,
  });
}
async function profileFixture() {
  await db.exec(
    "UPDATE ai_image_jobs SET state='failed',lease_id=NULL,lease_until=NULL WHERE state IN('admitted','submitting','unknown','running','storing'); UPDATE ai_image_jobs SET cleanup_required=false WHERE state IN('complete','failed','cancelled'); UPDATE ai_image_settings SET enabled=true,daily_limit=100,recipe='flux2-klein-4b-v1',sizes='[768,1024]'; UPDATE ai_image_profile_visibility SET available=true,sizes='[768,1024]',legacy_allowance=true WHERE recipe_key='flux2-klein-4b-v1'",
  );
  vi.clearAllMocks();
  transport.readiness.mockResolvedValue({ ready: true, reason: null });
  transport.dispatch.mockResolvedValue(undefined);
  transport.recover.mockResolvedValue({ state: 'missing' });
  blobs.putImmutable.mockResolvedValue(undefined);
  const actor = await identity();
  const chat = (await pool.query<{ id: string }>('SELECT ai_chat_create($1) AS id', [actor]))
    .rows[0]!.id;
  return { s: profileService(), actor, chat };
}
function checkedProfile(catalog: AiImageProfileCatalog, recipe: AiImageRecipe) {
  const profile = catalog.profiles.find((entry) => entry.recipe === recipe)!;
  return {
    profile,
    check: {
      profileDigest: profile.digest,
      endpointRevision: catalog.endpointRevision,
      endpointFingerprint: catalog.endpointFingerprint,
    },
  };
}
async function completeProfileProbe(s: AiImageService, recipe: AiImageRecipe, size = 768) {
  const catalog = await s.catalog(admin),
    { check } = checkedProfile(catalog, recipe);
  const probe = await s.probeProfile(admin, recipe, {
    ...check,
    requestId: randomUUID(),
    prompt: 'Administrative validation sample',
    size,
  });
  await s.sweep();
  transport.recover.mockResolvedValueOnce({
    state: 'complete',
    png: Buffer.from('transport-validated-sanitized-image'),
  });
  await db.query('UPDATE ai_image_jobs SET lease_until=NULL WHERE request_id=$1', [
    probe.job.requestId,
  ]);
  await s.sweep();
  const completed = await s.getProfileProbe(admin, probe.job.requestId);
  expect(completed.job.state).toBe('complete');
  return completed;
}

it('seeds exact canonical definitions without inventing probe success or rewriting old job snapshots', async () => {
  for (const builtin of builtinImageProfiles()) {
    const row = (
      await db.query<{
        canonical_definition: string;
        definition_digest: string;
        manifest: unknown;
      }>(
        'SELECT canonical_definition,definition_digest,manifest FROM ai_image_profile_versions WHERE recipe_key=$1',
        [builtin.recipeKey],
      )
    ).rows[0]!;
    expect(row.canonical_definition).toBe(canonicalProfileDefinition(builtin.manifest));
    expect(row.definition_digest).toBe(builtin.digest);
    expect(createHash('sha256').update(row.canonical_definition, 'utf8').digest('hex')).toBe(
      row.definition_digest,
    );
    expect(row.manifest).toEqual(builtin.manifest);
  }
  expect((await db.query('SELECT * FROM ai_image_profile_approvals')).rows).toHaveLength(0);
  expect((await db.query('SELECT * FROM ai_image_profile_tests')).rows).toHaveLength(0);
  await expect(pool.query('SELECT * FROM ai_image_profile_versions')).rejects.toThrow(
    /permission denied/,
  );
  await expect(
    db.query("UPDATE ai_image_profile_versions SET definition_digest=repeat('a',64)"),
  ).rejects.toThrow(/AI_IMAGE_PROFILE_IMMUTABLE/);
});

it('imports a raw compatible API workflow with typed slots as immutable data and rejects unsafe imports without dispatch', async () => {
  const { s } = await profileFixture();
  const before = await s.catalog(admin),
    original = checkedProfile(before, 'sdxl-base-1.0@1').profile;
  const draft = {
    ...structuredClone(original.manifest),
    id: 'school-sdxl',
    version: 1,
    name: 'School SDXL',
    defaults: { ...original.manifest.defaults, steps: 21 },
  };
  const imported = await s.importProfile(admin, {
    ...draft,
    requestId: randomUUID(),
    registryVersion: before.registryVersion,
  });
  const profile = checkedProfile(imported, 'school-sdxl@1').profile;
  expect(profile).toMatchObject({
    availableToUsers: false,
    approvedSizes: [],
    publishedSizes: [],
    ready: true,
  });
  expect(profile.manifest.defaults.steps).toBe(21);
  expect(transport.dispatch).not.toHaveBeenCalled();
  expect(blobs.putImmutable).not.toHaveBeenCalled();
  await expect(
    s.importProfile(admin, {
      ...draft,
      requestId: randomUUID(),
      registryVersion: imported.registryVersion,
    }),
  ).rejects.toMatchObject({ code: 'ai_image_profile_exists' });
  await expect(
    s.importProfile(stranger, {
      ...draft,
      version: 2,
      requestId: randomUUID(),
      registryVersion: imported.registryVersion,
    }),
  ).rejects.toMatchObject({ status: 403 });
  const unsafe = {
    ...structuredClone(draft),
    workflow: {
      ...draft.workflow,
      output: { class_type: 'RunPython', inputs: { code: 'print(1)' } },
    },
  };
  await expect(
    s.importProfile(admin, {
      ...unsafe,
      version: 2,
      requestId: randomUUID(),
      registryVersion: imported.registryVersion,
    }),
  ).rejects.toMatchObject({
    code: 'ai_image_profile_invalid',
    issues: [{ code: 'profile_node_unsupported' }],
  });
  expect(
    (await db.query("SELECT * FROM ai_image_profile_versions WHERE recipe_key='school-sdxl@2'"))
      .rows,
  ).toHaveLength(0);
});

it('runs unpublished admin probes through the same queue while users are disabled, then publishes only owned completed sizes', async () => {
  const { s } = await profileFixture();
  const settings = await s.admin(admin);
  await s.saveAdmin(admin, { ...settings, requestId: randomUUID(), enabled: false });
  const catalog = await s.catalog(admin),
    { check } = checkedProfile(catalog, 'sdxl-base-1.0@1');
  expect(catalog.probeRemainingToday).toBeGreaterThan(0);
  expect((await s.checkProfile(admin, 'sdxl-base-1.0@1', check)).ready).toBe(true);
  const input = { ...check, requestId: randomUUID(), prompt: 'Private test prompt', size: 768 };
  const first = await s.probeProfile(admin, 'sdxl-base-1.0@1', input);
  expect(first.job).toMatchObject({
    state: 'admitted',
    purpose: 'profile_test',
    profileName: 'SDXL Base 1.0',
  });
  expect(transport.dispatch).not.toHaveBeenCalled();
  const repeated = await s.probeProfile(admin, 'sdxl-base-1.0@1', input);
  expect(repeated.job.threadId).toBe(first.job.threadId);
  const otherAdmin = await identity(true);
  await expect(s.getProfileProbe(otherAdmin, input.requestId)).rejects.toMatchObject({
    status: 404,
  });
  await expect(s.cancelProfileProbe(otherAdmin, input.requestId)).rejects.toMatchObject({
    status: 404,
  });
  await expect(
    s.publishProfile(admin, 'sdxl-base-1.0@1', {
      ...check,
      requestId: randomUUID(),
      registryVersion: catalog.registryVersion,
      availableToUsers: true,
      sizes: [768],
    }),
  ).rejects.toMatchObject({ code: 'ai_image_profile_test_required' });
  await s.sweep();
  expect(transport.dispatch).toHaveBeenCalledTimes(1);
  transport.recover.mockResolvedValueOnce({
    state: 'complete',
    png: Buffer.from('transport-validated-profile-test-png'),
  });
  await db.query('UPDATE ai_image_jobs SET lease_until=NULL WHERE request_id=$1', [
    input.requestId,
  ]);
  await s.sweep();
  const complete = await s.getProfileProbe(admin, input.requestId);
  expect(complete.job.state).toBe('complete');
  expect(complete.imageSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(complete.elapsedMs).toBeGreaterThanOrEqual(0);
  const ready = await s.catalog(admin);
  expect(checkedProfile(ready, 'sdxl-base-1.0@1').profile.approvedSizes).toEqual([768]);
  expect(
    checkedProfile(await s.catalog(otherAdmin), 'sdxl-base-1.0@1').profile.approvedSizes,
  ).toEqual([]);
  await expect(
    s.publishProfile(admin, 'sdxl-base-1.0@1', {
      ...check,
      requestId: randomUUID(),
      registryVersion: ready.registryVersion,
      availableToUsers: true,
      sizes: [768, 1024],
    }),
  ).rejects.toMatchObject({ code: 'ai_image_profile_test_required' });
  const published = await s.publishProfile(admin, 'sdxl-base-1.0@1', {
    ...check,
    requestId: randomUUID(),
    registryVersion: ready.registryVersion,
    availableToUsers: true,
    sizes: [768],
  });
  expect(checkedProfile(published, 'sdxl-base-1.0@1').profile.publishedSizes).toEqual([768]);
  expect(transport.dispatch).toHaveBeenCalledTimes(1);
  expect(blobs.putImmutable).toHaveBeenCalledTimes(1);
});

it('keeps approved profile selection independent of a broken default and freezes labels, intent and prompts across updates', async () => {
  const { s, actor, chat } = await profileFixture();
  await completeProfileProbe(s, 'school-sdxl@1');
  let catalog = await s.catalog(admin),
    selected = checkedProfile(catalog, 'school-sdxl@1');
  catalog = await s.publishProfile(admin, 'school-sdxl@1', {
    ...selected.check,
    requestId: randomUUID(),
    registryVersion: catalog.registryVersion,
    availableToUsers: true,
    sizes: [768],
  });
  transport.readiness.mockImplementation(async (recipe?: unknown) => ({
    ready: recipe === 'school-sdxl@1',
    reason: recipe === 'school-sdxl@1' ? null : 'Missing encoder',
  }));
  const status = await s.status(actor);
  expect(status.ready).toBe(false);
  expect(status.profiles?.find((entry) => entry.recipe === 'school-sdxl@1')?.ready).toBe(true);
  const request = {
    requestId: randomUUID(),
    prompt: 'Secret user image intent',
    size: 768,
    recipe: 'school-sdxl@1',
  };
  const first = await s.create(actor, chat, request);
  expect(first).toMatchObject({
    recipe: 'school-sdxl@1',
    profileName: 'School SDXL',
    state: 'submitting',
  });
  const original = (
    await db.query(
      'SELECT profile_snapshot,graph_digest,settings_snapshot FROM ai_image_jobs WHERE request_id=$1',
      [request.requestId],
    )
  ).rows[0];
  selected = checkedProfile(catalog, 'school-sdxl@1');
  const next = {
    ...structuredClone(selected.profile.manifest),
    version: 2,
    defaults: { ...selected.profile.manifest.defaults, steps: 25 },
  };
  catalog = await s.importProfile(admin, {
    ...next,
    requestId: randomUUID(),
    registryVersion: catalog.registryVersion,
  });
  await s.publishProfile(admin, 'school-sdxl@1', {
    ...selected.check,
    requestId: randomUUID(),
    registryVersion: catalog.registryVersion,
    availableToUsers: false,
    sizes: [],
  });
  expect(await s.create(actor, chat, request)).toMatchObject({
    requestId: first.requestId,
    profileName: 'School SDXL',
  });
  await expect(
    s.create(actor, chat, { ...request, recipe: 'school-sdxl@2' }),
  ).rejects.toMatchObject({ code: 'ai_image_conflict' });
  expect(
    (
      await db.query(
        'SELECT profile_snapshot,graph_digest,settings_snapshot FROM ai_image_jobs WHERE request_id=$1',
        [request.requestId],
      )
    ).rows[0],
  ).toEqual(original);
  await expect(
    db.query("UPDATE ai_image_jobs SET profile_snapshot='{}' WHERE request_id=$1", [
      request.requestId,
    ]),
  ).rejects.toThrow(/AI_IMAGE_PROFILE_IMMUTABLE/);
  expect(
    (
      await db.query<{ requested_model: string }>(
        'SELECT requested_model FROM ai_usage_journal WHERE request_id=$1',
        [request.requestId],
      )
    ).rows[0]!.requested_model,
  ).toBe('sd_xl_base_1.0.safetensors');
  await db.query('DELETE FROM ai_assistant_threads WHERE id=$1', [chat]);
  const erased = (
    await db.query(
      'SELECT prompt,profile_snapshot,settings_snapshot FROM ai_image_jobs WHERE request_id=$1',
      [request.requestId],
    )
  ).rows[0]!;
  expect(erased.prompt).toBeNull();
  expect(JSON.stringify(erased)).not.toContain(request.prompt);
});

it('rejects stale endpoint/default proofs and retains uncertain submissions and probe UUIDs', async () => {
  const { s, actor, chat } = await profileFixture();
  const catalog = await s.catalog(admin),
    selected = checkedProfile(catalog, 'sdxl-base-1.0@1');
  await expect(
    s.probeProfile(admin, 'sdxl-base-1.0@1', {
      ...selected.check,
      endpointFingerprint: 'a'.repeat(64),
      requestId: randomUUID(),
      prompt: 'Stale endpoint',
      size: 768,
    }),
  ).rejects.toMatchObject({ code: 'ai_image_not_admitted', status: 409 });
  const queued = await s.probeProfile(admin, 'sdxl-base-1.0@1', {
    ...selected.check,
    requestId: randomUUID(),
    prompt: 'Lost submit result',
    size: 768,
  });
  transport.dispatch.mockRejectedValueOnce(
    new ComfyTransportError('ai_image_dispatch_unknown', true),
  );
  await s.sweep();
  await db.query('UPDATE ai_image_jobs SET lease_until=NULL WHERE request_id=$1', [
    queued.job.requestId,
  ]);
  await s.sweep();
  const waiting = await s.create(actor, chat, {
    requestId: randomUUID(),
    prompt: 'Other profile remains queued',
    size: 768,
  });
  expect(waiting.state).toBe('admitted');
  expect((await s.getProfileProbe(admin, queued.job.requestId)).job.state).toBe('unknown');
  await s.sweep();
  expect(transport.dispatch).toHaveBeenCalledTimes(1);
  await expect(
    pool.query('SELECT ai_comfyui_config_set($1,$2,$3,$4)', [
      admin,
      catalog.endpointRevision,
      'http://127.0.0.1:18188',
      randomUUID(),
    ]),
  ).rejects.toThrow(/AI_COMFY_JOBS_ACTIVE/);
  expect((await s.cancelProfileProbe(admin, queued.job.requestId)).job.state).toBe('unknown');
  expect(transport.cancelPending).not.toHaveBeenCalled();
});

it('releases only the exact provider UUID after a definitive pre-queue rejection, allowing the next profile to run', async () => {
  const { s, actor, chat } = await profileFixture();
  const c = await s.catalog(admin),
    { check } = checkedProfile(c, 'sdxl-base-1.0@1');
  const probe = await s.probeProfile(admin, 'sdxl-base-1.0@1', {
    ...check,
    requestId: randomUUID(),
    prompt: 'Will be rejected before Comfy queue',
    size: 768,
  });
  transport.dispatch.mockRejectedValueOnce(
    new ComfyTransportError('ai_image_dispatch_rejected', false),
  );
  await s.sweep();
  expect((await s.getProfileProbe(admin, probe.job.requestId)).job.state).toBe('failed');
  expect(
    (
      await pool.query<{ value: boolean }>(
        'SELECT ai_image_submission_rejected($1,$2,$3) AS value',
        [admin, probe.job.requestId, randomUUID()],
      )
    ).rows[0]!.value,
  ).toBe(false);
  expect(
    (
      await s.create(actor, chat, {
        requestId: randomUUID(),
        prompt: 'Compatible profile',
        size: 768,
      })
    ).state,
  ).toBe('submitting');
  expect(transport.dispatch).toHaveBeenCalledTimes(2);
  expect(
    checkedProfile(await s.catalog(admin), 'sdxl-base-1.0@1').profile.approvedSizes,
  ).not.toContain(1024);
});

it('pins an environment-backed origin and never sends or recovers an accepted job against its replacement', async () => {
  const { actor, chat } = await profileFixture();
  await db.exec('UPDATE ai_image_settings SET comfy_base_url=NULL');
  const env = { ASA_COMFYUI_BASE_URL: 'http://127.0.0.1:18188' };
  const s = new AiImageService(pool, { transport, blobs, env, maintenance: false });
  const first = await s.create(actor, chat, {
    requestId: randomUUID(),
    prompt: 'Pinned origin',
    size: 768,
  });
  env.ASA_COMFYUI_BASE_URL = 'http://127.0.0.1:18189';
  await db.query('UPDATE ai_image_jobs SET lease_until=NULL WHERE request_id=$1', [
    first.requestId,
  ]);
  await s.sweep();
  expect(transport.dispatch).toHaveBeenCalledTimes(1);
  expect(transport.recover).not.toHaveBeenCalled();
  expect((await s.get(actor, chat, first.requestId)).state).toBe('submitting');
});

it('recovers exact administrative writes before current endpoint checks while rejecting changed replay intent', async () => {
  const { s } = await profileFixture();
  await completeProfileProbe(s, 'sdxl-base-1.0@1');
  const settings = { ...(await s.admin(admin)), requestId: randomUUID(), dailyLimit: 99 };
  await s.saveAdmin(admin, settings);
  const catalog = await s.catalog(admin),
    { check } = checkedProfile(catalog, 'sdxl-base-1.0@1');
  const publication = {
    ...check,
    requestId: randomUUID(),
    registryVersion: catalog.registryVersion,
    availableToUsers: true,
    sizes: [768],
    prompt: 'Unexpected publication field must not persist',
  };
  await s.publishProfile(admin, 'sdxl-base-1.0@1', publication);
  expect(
    (
      await db.query<{ payload: Record<string, unknown> }>(
        'SELECT payload FROM ai_image_profile_writes WHERE actor=$1 AND request_id=$2',
        [admin, publication.requestId],
      )
    ).rows[0]!.payload,
  ).not.toHaveProperty('prompt');
  await pool.query('SELECT ai_comfyui_config_set($1,$2,$3,$4)', [
    admin,
    catalog.endpointRevision,
    'http://127.0.0.1:18188',
    randomUUID(),
  ]);
  const beforeReplay = (
    await db.query(
      'SELECT revision,profile_registry_revision,comfy_revision FROM ai_image_settings',
    )
  ).rows;
  expect((await s.saveAdmin(admin, settings)).dailyLimit).toBe(99);
  const recovered = await s.publishProfile(admin, 'sdxl-base-1.0@1', publication);
  expect(recovered.endpointRevision).toBe(catalog.endpointRevision + 1);
  expect(checkedProfile(recovered, 'sdxl-base-1.0@1').profile.approvedSizes).toEqual([]);
  expect(
    (
      await db.query(
        'SELECT revision,profile_registry_revision,comfy_revision FROM ai_image_settings',
      )
    ).rows,
  ).toEqual(beforeReplay);
  await expect(s.saveAdmin(admin, { ...settings, dailyLimit: 98 })).rejects.toMatchObject({
    code: 'ai_image_conflict',
  });
  await expect(
    s.publishProfile(admin, 'sdxl-base-1.0@1', { ...publication, availableToUsers: false }),
  ).rejects.toMatchObject({ code: 'ai_image_conflict' });
  await expect(
    s.publishProfile(admin, 'sdxl-base-1.0@1', {
      ...publication,
      requestId: randomUUID(),
      registryVersion: recovered.registryVersion,
      endpointRevision: recovered.endpointRevision,
      endpointFingerprint: recovered.endpointFingerprint,
    }),
  ).rejects.toMatchObject({ code: 'ai_image_profile_test_required' });
  expect(transport.dispatch).toHaveBeenCalledTimes(1);
});

it('closes fresh released SQL admission after unpublishing and requires contextual origin after explicit publication, preserving old replay', async () => {
  const { s, actor, chat } = await profileFixture();
  const request = randomUUID(),
    provider = randomUUID();
  const args = [
    actor,
    chat,
    request,
    'Released caller intent',
    provider,
    'a'.repeat(64),
    'flux2-klein-4b-v1',
  ];
  const sql = 'SELECT ai_image_begin($1,$2,$3,$4,768,$5,42,true,$6,$7) AS value';
  await pool.query(sql, args);
  let catalog = await s.catalog(admin),
    selected = checkedProfile(catalog, 'flux2-klein-4b-v1');
  await s.publishProfile(admin, 'flux2-klein-4b-v1', {
    ...selected.check,
    requestId: randomUUID(),
    registryVersion: catalog.registryVersion,
    availableToUsers: false,
    sizes: [],
  });
  expect(
    (await pool.query<{ value: { request_id: string } }>(sql, args)).rows[0]!.value.request_id,
  ).toBe(request);
  await expect(
    pool.query(sql, [
      actor,
      chat,
      randomUUID(),
      'Fresh unavailable legacy caller',
      randomUUID(),
      'b'.repeat(64),
      'flux2-klein-4b-v1',
    ]),
  ).rejects.toThrow(/AI_IMAGE_PROFILE_UNAVAILABLE/);
  await s.cancel(actor, chat, request);
  await completeProfileProbe(s, 'flux2-klein-4b-v1');
  catalog = await s.catalog(admin);
  selected = checkedProfile(catalog, 'flux2-klein-4b-v1');
  await s.publishProfile(admin, 'flux2-klein-4b-v1', {
    ...selected.check,
    requestId: randomUUID(),
    registryVersion: catalog.registryVersion,
    availableToUsers: true,
    sizes: [768],
  });
  await expect(
    pool.query(sql, [
      actor,
      chat,
      randomUUID(),
      'No effective origin attestation',
      randomUUID(),
      'b'.repeat(64),
      'flux2-klein-4b-v1',
    ]),
  ).rejects.toThrow(/AI_IMAGE_PROFILE_REQUIRED/);
  expect(
    (await pool.query<{ value: { request_id: string } }>(sql, args)).rows[0]!.value.request_id,
  ).toBe(request);
  expect(
    (
      await s.create(actor, chat, {
        requestId: randomUUID(),
        prompt: 'Contextual caller',
        size: 768,
        recipe: 'flux2-klein-4b-v1',
      })
    ).state,
  ).toBe('submitting');
});

it('recovers a committed probe after a lost admission reply by its UUID without creating another thread or GPU submission', async () => {
  const { s } = await profileFixture();
  const catalog = await s.catalog(admin),
    { check } = checkedProfile(catalog, 'sdxl-base-1.0@1');
  const input = {
    ...check,
    requestId: randomUUID(),
    prompt: 'Committed admission lost reply',
    size: 768,
  };
  let loseReply = true;
  const uncertainPool = {
    query: async (sql: string, values: unknown[] = []) => {
      const result = await pool.query(sql, values);
      if (loseReply && sql.includes('ai_image_begin_profile(')) {
        loseReply = false;
        throw new Error('synthetic committed admission reply lost');
      }
      return result;
    },
  } as unknown as pg.Pool;
  const uncertain = new AiImageService(uncertainPool, {
    transport,
    blobs,
    fetchImpl: catalogFetch,
    maintenance: false,
  });
  await expect(uncertain.probeProfile(admin, 'sdxl-base-1.0@1', input)).rejects.toThrow(
    'synthetic committed admission reply lost',
  );
  const found = await s.getProfileProbe(admin, input.requestId);
  expect(found.job.state).toBe('admitted');
  const threads = (
    await db.query('SELECT id FROM ai_assistant_threads WHERE owner_principal_id=$1', [admin])
  ).rows;
  expect((await s.probeProfile(admin, 'sdxl-base-1.0@1', input)).job.threadId).toBe(
    found.job.threadId,
  );
  expect(
    (await db.query('SELECT id FROM ai_assistant_threads WHERE owner_principal_id=$1', [admin]))
      .rows,
  ).toEqual(threads);
  await s.sweep();
  await s.getProfileProbe(admin, input.requestId);
  await s.sweep();
  expect(transport.dispatch).toHaveBeenCalledTimes(1);
  expect(
    (
      await db.query(
        'SELECT count(*)::int AS n FROM ai_assistant_request_quota WHERE request_id=$1',
        [input.requestId],
      )
    ).rows[0],
  ).toMatchObject({ n: 1 });
});
