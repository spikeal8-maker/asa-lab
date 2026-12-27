import { execFileSync, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import sharp from 'sharp';
import { encodeLessonVideo } from './learning-video.js';
import {
  mediaRange,
  prepareLegacyMaterial,
  mediaRef,
  mediaObject,
  resolveMedia,
  storeMaterial,
} from './learning-media-objects.js';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('@aws-sdk/client-s3', async (original) => ({
  ...(await original<typeof import('@aws-sdk/client-s3')>()),
  S3Client: class {
    send = send;
  },
}));
const tenant = '0c0e8430-70bd-44af-899c-c967ca460e8a';
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
describe('teacher material objects', () => {
  beforeAll(() => {
    for (const k of ['REGION', 'BUCKET', 'ACCESS_KEY', 'SECRET_KEY'])
      vi.stubEnv('ASA_OBJECT_STORAGE_' + k, 'test');
    vi.stubEnv('ASA_OBJECT_STORAGE_ENDPOINT', 'http://127.0.0.1');
    vi.stubEnv('ASA_OBJECT_STORAGE_FORCE_PATH_STYLE', 'true');
  });
  afterAll(() => vi.unstubAllEnvs());
  it('retains the real original hash and rejects changed identity', async () => {
    const data = Buffer.from('content');
    const descriptor = mediaRef(tenant, data);
    expect(descriptor.length).toBe(58);
    expect(mediaObject(descriptor, hash(data))).toMatchObject({ size: 7, sha: hash(data) });
    expect(() => mediaObject(descriptor, 'fake')).toThrow();
    expect(() => mediaRef('other', data)).toThrow();
    expect((await resolveMedia(data)).bytes).toBe(data);
  });
  it('rejects mislabeled uploads before storage', async () => {
    send.mockClear();
    await expect(
      storeMaterial(tenant, Buffer.from('<svg></svg>'), 'image/png'),
    ).rejects.toMatchObject({ status: 415 });
    expect(send).not.toHaveBeenCalled();
  });
  it('does not silently write blobs to SQL on a storage failure', async () => {
    send.mockRejectedValueOnce(new Error('offline'));
    await expect(storeMaterial(tenant, Buffer.from('teacher'), 'text/plain')).rejects.toMatchObject(
      { status: 503 },
    );
  });
  it('deduplicates in a tenant, precomputes two sizes, and detects damaged originals', async () => {
    const objects = new Map<string, Buffer>();
    send.mockImplementation(async ({ input: { Key, Body } }) => {
      const saved = objects.get(Key);
      if (Body && !saved) {
        objects.set(Key, Body);
        return {};
      }
      if (!saved || Body) throw { $metadata: { httpStatusCode: saved ? 412 : 404 } };
      return {
        Body: Readable.from([saved]),
        ContentLength: saved.length,
        Metadata: { sha256: hash(saved) },
      };
    });
    const image = await sharp({
      create: { width: 1600, height: 1200, channels: 3, background: '#2189dc' },
    })
      .png()
      .toBuffer();
    const ref = await storeMaterial(tenant, image, 'image/png');
    expect(await storeMaterial(tenant, image, 'image/png')).toEqual(ref);
    expect(objects.size).toBe(3);
    for (const size of [640, 1280] as const) {
      const small = await resolveMedia(ref, hash(image), size);
      expect(small.preview).toBe(true);
      expect(await sharp(small.bytes).metadata()).toMatchObject({ width: size, format: 'webp' });
    }
    expect((await resolveMedia(ref)).bytes.equals(image)).toBe(true);
    const legacy = Buffer.concat([ref, Buffer.alloc(16)]);
    expect((await resolveMedia(legacy)).bytes.equals(image)).toBe(true);
    const raw = Buffer.alloc(74, 7);
    expect((await resolveMedia(raw)).bytes.equals(raw)).toBe(true);
    objects.set(mediaObject(ref)!.key + 'original', Buffer.alloc(image.length));
    await expect(resolveMedia(ref)).rejects.toThrow('integrity');
  });
  it('does not acknowledge stale input or an object with forged metadata and damaged bytes', async () => {
    send.mockClear();
    const raw = Buffer.from('Old document');
    await expect(
      prepareLegacyMaterial(tenant, raw, 'text/plain', hash(Buffer.from('other'))),
    ).rejects.toThrow('hash mismatch');
    expect(send).not.toHaveBeenCalled();
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({
      Body: Readable.from([Buffer.alloc(raw.length)]),
      ContentLength: raw.length,
      Metadata: { sha256: hash(raw) },
    });
    await expect(prepareLegacyMaterial(tenant, raw, 'text/plain', hash(raw))).rejects.toThrow(
      'integrity',
    );
  });
  it('handles seek, suffix ranges, unsatisfied and multiple requests', () => {
    expect(mediaRange(undefined, 12)).toBeUndefined();
    expect(mediaRange('bytes=4-6', 12)).toEqual({ start: 4, end: 6 });
    expect(mediaRange('bytes=-5', 12)).toEqual({ start: 7, end: 11 });
    expect(mediaRange('bytes=3-', 12)).toEqual({ start: 3, end: 11 });
    for (const value of ['bytes=', 'bytes=12-', 'bytes=8-5', 'bytes=0-1,4-5', 'bytes=-0'])
      expect(mediaRange(value, 12)).toBeNull();
  });
  it.skipIf(spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status !== 0)(
    'encodes a real H.264 recording, poster and fast-start MP4 files',
    async () => {
      const raw = execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=size=1280x720:rate=24:duration=2',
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
      const saved = new Map<string, Buffer>();
      const qualities = await encodeLessonVideo(raw, async (k, b) => {
        saved.set(k, b);
      });
      expect(qualities).toEqual([360, 480, 720]);
      expect(saved.get('poster')?.readUInt16BE()).toBe(0xffd8);
      for (const h of qualities) {
        const data = saved.get(String(h))!;
        expect(data.length).toBeLessThan(raw.length);
        expect(data.indexOf('moov')).toBeLessThan(data.indexOf('mdat'));
      }
    },
    60000,
  );
});
