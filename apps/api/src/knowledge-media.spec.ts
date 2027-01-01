import 'reflect-metadata';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import sharp from 'sharp';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import { TOKENS } from './tokens';
import { createApiApp } from './app.factory';
import { AccountVerificationService } from './account-verification.service';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('@aws-sdk/client-s3', async (original) => ({
  ...(await original<typeof import('@aws-sdk/client-s3')>()),
  S3Client: class {
    send = send;
  },
}));

const actor = randomUUID(),
  frequent = randomUUID(),
  capped = randomUUID(),
  tenant = randomUUID();
const objects = new Map<string, Buffer>();
const files = new Map<string, { locator: Buffer; content_type: string }>();
const host = '127.0.0.1:4612';
const path = '/api/knowledge-desk/media/';
const headers = { host, origin: 'http://' + host, cookie: 'asa_session=test' };
let app: Awaited<ReturnType<typeof createApiApp>>;
let http: FastifyInstance;

beforeAll(async () => {
  for (const k of ['REGION', 'BUCKET', 'ACCESS_KEY', 'SECRET_KEY'])
    vi.stubEnv('ASA_OBJECT_STORAGE_' + k, 'test');
  vi.stubEnv('ASA_OBJECT_STORAGE_ENDPOINT', 'http://127.0.0.1');
  vi.stubEnv('ASA_OBJECT_STORAGE_FORCE_PATH_STYLE', 'true');
  send.mockImplementation(async ({ input: { Key, Body, Range } }) => {
    if (Body) {
      objects.set(Key, Body);
      return {};
    }
    const stored = objects.get(Key);
    if (!stored) throw { $metadata: { httpStatusCode: 404 } };
    const bytes = Range === 'bytes=0-9' ? stored.subarray(0, 10) : stored;
    return {
      Body: Readable.from([bytes]),
      ContentLength: bytes.length,
      Metadata: { sha256: createHash('sha256').update(stored).digest('hex') },
    };
  });
  const pool = {
    async query(sql: string, params: unknown[]) {
      if (sql.includes('knowledge_upload_scope')) return { rows: [{ tenant }] };
      if (sql.includes('knowledge_reserve_media')) {
        const existing = [...files.entries()].find(
          ([, f]) => f.locator.equals(params[1] as Buffer) && f.content_type === params[2],
        );
        if (existing) return { rows: [{ result: 'ready', existing_id: existing[0] }] };
        return {
          rows: [{ result: params[0] === capped ? 'limit' : 'reserved', existing_id: null }],
        };
      }
      if (sql.includes('knowledge_store_media')) {
        const id = randomUUID();
        files.set(id, { locator: params[1] as Buffer, content_type: params[2] as string });
        return { rows: [{ id }] };
      }
      if (sql.includes('knowledge_read_media')) {
        const file = files.get(String(params[1]));
        return { rows: file ? [file] : [] };
      }
      return { rows: [] };
    },
    end: async () => {},
  } as unknown as pg.Pool;
  app = await createApiApp({
    pool,
    analyticsPool: null,
    webDist: null,
    allowedWebOrigin: headers.origin,
  });
  const accounts = app.get<ActiveContextUseCase>(TOKENS.activeContextUseCase);
  vi.spyOn(accounts, 'resolve').mockImplementation(async (token) => {
    const principalId = token === 'capped' ? capped : token === 'frequent' ? frequent : actor;
    return { principalId, accountId: principalId } as Awaited<
      ReturnType<ActiveContextUseCase['resolve']>
    >;
  });
  vi.spyOn(
    app.get<AccountVerificationService>(TOKENS.accountVerification),
    'isEnabled',
  ).mockResolvedValue(false);
  http = app.getHttpAdapter().getInstance() as unknown as FastifyInstance;
});
afterAll(async () => {
  await app?.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const post = (kind: string, payload: Buffer, extra: Record<string, string> = {}) =>
  http.inject({
    method: 'POST',
    url: path + kind,
    payload,
    headers: { ...headers, 'content-type': 'application/vnd.asa.knowledge-media', ...extra },
  });
const get = (id: string, extra: Record<string, string> = {}) =>
  http.inject({ method: 'GET', url: path + id, headers: { ...headers, ...extra } });

it('checks session, actor, length, encoding and actual format before storing', async () => {
  send.mockClear();
  const svg = Buffer.from('<svg></svg>');
  expect((await post('image', svg, { cookie: '' })).statusCode).toBe(401);
  expect((await post('image', svg, { cookie: 'asa_student_session=seat' })).statusCode).toBe(403);
  expect((await post('image', svg, { 'content-length': '20000001' })).statusCode).toBe(413);
  expect((await post('image', svg, { 'content-encoding': 'gzip' })).statusCode).toBe(415);
  for (const kind of ['image', 'video', 'html'])
    expect((await post(kind, svg)).statusCode).toBe(415);
  expect((await get(randomUUID())).statusCode).toBe(404);
  expect(send).not.toHaveBeenCalled();
});
it('stores opaque references and serves a real 640px WebP on the registered image route', async () => {
  const image = await sharp({
    create: { width: 1600, height: 900, channels: 3, background: '#2189dc' },
  })
    .png()
    .toBuffer();
  const response = await post('image', image);
  expect(response.statusCode).toBe(200);
  const { id } = response.json();
  expect(response.json()).toEqual({ id });
  expect(files.get(id)?.locator.length).toBe(58);
  send.mockClear();
  expect((await post('image', image)).json()).toEqual({ id });
  expect(send).not.toHaveBeenCalled();
  const card = await get(id + '?width=640');
  expect(card.headers['cache-control']).toBe('private, no-store');
  expect(card.headers['content-type']).toBe('image/webp');
  expect(await sharp(card.rawPayload).metadata()).toMatchObject({ width: 640, format: 'webp' });
  expect(await sharp((await get(id)).rawPayload).metadata()).toMatchObject({ width: 1280 });
  files.delete(id);
  expect((await get(id)).statusCode).toBe(404);
});
it('returns actionable account limits before storage and isolates retry bursts by principal', async () => {
  send.mockClear();
  const html = Buffer.from(
    JSON.stringify({ format: 'asa-interactive-v1', source: '<b>Знания</b>' }),
  );
  const blocked = await post('html', html, { cookie: 'asa_session=capped' });
  expect(blocked.statusCode).toBe(429);
  expect(blocked.json()).toMatchObject({
    error: { code: 'knowledge_upload_limit', message: expect.stringContaining('1,5 ГБ') },
  });
  const fail = () => post('html', Buffer.from('bad'), { cookie: 'asa_session=frequent' });
  for (let i = 0; i < 48; i++) expect((await fail()).statusCode).toBe(415);
  expect((await fail()).json()).toMatchObject({ error: { code: 'knowledge_upload_busy' } });
  expect((await post('html', Buffer.from('bad'))).statusCode).toBe(415);
  expect(send).not.toHaveBeenCalled();
});
it('serves HTML only as an inert text envelope for the isolated interactive lesson runner', async () => {
  const packed = Buffer.from(
    JSON.stringify({ format: 'asa-interactive-v1', source: '<button>Пуск</button>' }),
  );
  const response = await post('html', packed);
  expect(response.statusCode).toBe(200);
  const asset = await get(response.json().id);
  expect(asset.headers['content-type']).toContain('text/plain');
  expect(asset.headers['content-security-policy']).toContain('sandbox');
  expect(asset.headers['x-content-type-options']).toBe('nosniff');
  expect(asset.headers['content-disposition']).toContain('attachment;');
  expect(asset.rawPayload).toEqual(packed);
});
it.skipIf(spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status !== 0)(
  'serves the real H.264 recording, byte ranges, optimized rendition and poster',
  async () => {
    const mp4 = execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=480x360:rate=15:duration=1',
        '-c:v',
        'libx264',
        '-threads',
        '2',
        '-crf',
        '8',
        '-movflags',
        'frag_keyframe+empty_moov',
        '-f',
        'mp4',
        'pipe:1',
      ],
      { maxBuffer: 8000000, windowsHide: true },
    );
    const response = await post('video', mp4);
    expect(response.statusCode).toBe(200);
    const { id } = response.json();
    const part = await get(id, { Range: 'bytes=0-9', 'Accept-Encoding': 'gzip, br' });
    expect(part.statusCode).toBe(206);
    expect(part.headers['accept-ranges']).toBe('bytes');
    expect(part.headers['content-type']).toBe('video/mp4');
    expect(part.headers['content-disposition']).toBe('inline');
    expect(part.headers['cache-control']).toBe('private, no-store');
    expect(part.headers['content-range']).toBe('bytes 0-9/' + mp4.length);
    expect(part.rawPayload).toEqual(mp4.subarray(0, 10));
    await vi.waitFor(
      async () => {
        expect((await get(id + '?rendition=info')).json()).toMatchObject({
          qualities: [360],
          state: 'ready',
        });
      },
      { timeout: 30000, interval: 250 },
    );
    expect((await get(id + '?rendition=poster')).headers['content-type']).toBe('image/jpeg');
    const small = await get(id + '?rendition=360');
    expect(small.headers['content-type']).toBe('video/mp4');
    expect(small.rawPayload.length).toBeLessThan(mp4.length);
  },
  60000,
);
