import { validateAttachmentImageStructure } from './ai-attachments/validation.js';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { HttpException } from '@nestjs/common';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { readBlocksObjectStorageConfig } from './blocks-asset-storage.js';
import { readExactLearningFile } from './learning-file-transport.js';
import { encodeLessonVideo } from './learning-video.js';
import { renderTaskImagePreview } from './learning-image-preview.js';

const tag = Buffer.from('004153414d01', 'hex');
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest();
export function mediaRef(tenant: string, bytes: Buffer) {
  if (
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(tenant) ||
    !bytes.length ||
    bytes.length > 50000000
  )
    throw new Error('Invalid learning media scope');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([
    tag,
    Buffer.from(tenant.replaceAll('-', ''), 'hex'),
    digest(bytes),
    length,
  ]);
}
export function mediaObject(data: Buffer, hash?: string) {
  if (data.length !== 58 || !data.subarray(0, 6).equals(tag)) return null;
  const sha = data.subarray(22, 54).toString('hex');
  const tenant = data.subarray(6, 22).toString('hex');
  const size = data.readUInt32BE(54);
  if (size < 1 || size > 50000000 || (hash && sha !== hash))
    throw new Error('Invalid learning media reference');
  return { key: 'learning/materials/v1/' + tenant + '/' + sha + '/', sha, size };
}
type Media = NonNullable<ReturnType<typeof mediaObject>>;
let storage: { client: S3Client; bucket: string } | undefined;
function target(key: string) {
  if (!storage) {
    const { endpoint, region, bucket, accessKeyId, secretAccessKey, forcePathStyle } =
      readBlocksObjectStorageConfig();
    storage = {
      client: new S3Client({
        endpoint,
        region,
        credentials: { accessKeyId, secretAccessKey },
        forcePathStyle,
        maxAttempts: 2,
      }),
      bucket,
    };
  }
  return { client: storage.client, input: { Bucket: storage.bucket, Key: key } };
}
function isMissing(error: unknown) {
  return (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode === 404;
}
async function sizeOf(key: string) {
  const { client, input } = target(key);
  try {
    return (
      await client.send(new HeadObjectCommand(input), { abortSignal: AbortSignal.timeout(10000) })
    ).ContentLength;
  } catch (err) {
    if (isMissing(err)) return undefined;
    throw err;
  }
}
async function readObject(key: string, max: number) {
  const { client, input } = target(key);
  const signal = AbortSignal.timeout(30000);
  const obj = await client.send(new GetObjectCommand(input), { abortSignal: signal });
  if (!(obj.Body instanceof Readable)) throw new Error('Missing media stream');
  if (!obj.ContentLength || obj.ContentLength > max) {
    obj.Body.destroy();
    throw new Error('Invalid media size');
  }
  return readExactLearningFile(obj.Body, obj.ContentLength, signal);
}
async function write(key: string, bytes: Buffer, original = false) {
  const { client, input } = target(key);
  const sum = digest(bytes).toString('hex');
  try {
    await client.send(
      new PutObjectCommand({
        ...input,
        ContentType: 'application/octet-stream',
        Body: bytes,
        ContentLength: bytes.length,
        ContentMD5: createHash('md5').update(bytes).digest('base64'),
        Metadata: { sha256: sum },
        IfNoneMatch: '*',
      }),
      { abortSignal: AbortSignal.timeout(60000) },
    );
  } catch (err) {
    if ((err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode !== 412)
      throw err;
    if (original) {
      const stored = await client.send(new HeadObjectCommand(input), {
        abortSignal: AbortSignal.timeout(10000),
      });
      if (stored.Metadata?.['sha256'] !== sum || stored.ContentLength !== bytes.length)
        throw new Error('Object integrity mismatch', { cause: err });
    }
  }
}
async function originalBytes(obj: Media) {
  const bytes = await readObject(obj.key + 'original', obj.size);
  if (bytes.length !== obj.size || digest(bytes).toString('hex') !== obj.sha)
    throw new Error('Object integrity mismatch');
  return bytes;
}
export async function resolveMedia(data: Buffer, hash?: string, width?: 640 | 1280) {
  // Legacy assignment images also retain their 16-byte outline cache key.
  const obj = mediaObject(data.length === 74 && !hash ? data.subarray(0, 58) : data, hash);
  if (!obj) return { bytes: data, preview: false };
  if (width) {
    try {
      return { bytes: await readObject(obj.key + 'w' + width, 20000000), preview: true };
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }
  return { bytes: await originalBytes(obj), preview: false };
}

const jobs = new Map<string, number>();
const failed = new Map<string, number>();
let lastJob = Promise.resolve();
async function videoInfo(
  obj: Media,
): Promise<{ qualities: number[]; poster: boolean; state: string; progress: number }> {
  const progress = jobs.get(obj.key);
  if (progress !== undefined)
    return { qualities: [], poster: false, state: 'processing', progress };
  try {
    const info = JSON.parse((await readObject(obj.key + 'video.json', 2048)).toString());
    return { qualities: info.qualities, poster: true, state: 'ready', progress: 100 };
  } catch (err) {
    if (!isMissing(err)) throw err;
  }
  if ((failed.get(obj.key) ?? 0) > Date.now())
    return { qualities: [], poster: false, state: 'failed', progress: 0 };
  // A missing manifest also recovers a job after an API restart.
  if (!jobs.has(obj.key) && jobs.size < 24) {
    jobs.set(obj.key, 1);
    lastJob = lastJob.then(async () => {
      try {
        const source = await originalBytes(obj);
        jobs.set(obj.key, 5);
        const qualities = await encodeLessonVideo(source, async (key, bytes) => {
          await write(obj.key + key, bytes);
          jobs.set(obj.key, (jobs.get(obj.key) ?? 0) + 20);
        });
        await write(obj.key + 'video.json', Buffer.from(JSON.stringify({ qualities })));
        failed.delete(obj.key);
      } catch {
        if (failed.size >= 256) failed.delete(failed.keys().next().value!);
        failed.set(obj.key, Date.now() + 600000);
      } finally {
        jobs.delete(obj.key);
      }
    });
  }
  return { qualities: [], poster: false, state: 'processing', progress: 0 };
}
export async function storeMaterial(tenant: string, bytes: Buffer, type: string) {
  if (type.startsWith('image/')) {
    try {
      validateAttachmentImageStructure(
        bytes,
        type === 'image/png' ? 'png' : type === 'image/jpeg' ? 'jpg' : 'webp',
        { maxDimension: 16384, maxPixels: 64000000 },
      );
    } catch {
      throw new HttpException(
        { error: { code: 'invalid_media', message: 'Проверьте содержимое изображения.' } },
        415,
      );
    }
  }
  const ref = mediaRef(tenant, bytes);
  const obj = mediaObject(ref)!;
  try {
    await write(obj.key + 'original', bytes, true);
    if (type.startsWith('image/')) {
      for (const w of [640, 1280] as const) {
        const key = obj.key + 'w' + w;
        if (!(await sizeOf(key))) {
          const saved = await renderTaskImagePreview(bytes, w);
          if (saved.length < bytes.length) await write(key, saved);
        }
      }
    }
    if (type === 'video/mp4') await videoInfo(obj);
    return ref;
  } catch {
    throw new HttpException(
      {
        error: {
          code: 'material_storage_unavailable',
          message: 'Не удалось сохранить или обработать материал. Повторите загрузку.',
        },
      },
      503,
    );
  }
}
export function mediaRange(header: string | undefined, size: number) {
  if (!header) return undefined;
  const pair = /^bytes=(\d*)-(\d*)$/u.exec(header);
  if (!pair || (!pair[1] && !pair[2])) return null;
  const start = pair[1] ? Number(pair[1]) : Math.max(0, size - Number(pair[2]));
  const end = pair[1] && pair[2] ? Math.min(size - 1, Number(pair[2])) : size - 1;
  return start <= end && start < size ? { start, end } : null;
}
// Call exclusively after an exact authorization lookup, including immutable version pins.
export async function sendMaterial(
  request: FastifyRequest,
  reply: FastifyReply,
  data: Buffer,
  type: string,
  hash?: string,
) {
  const obj = mediaObject(data, hash);
  const variant = (request.query as { rendition?: string } | undefined)?.rendition;
  const video = type === 'video/mp4';
  let size = obj?.size ?? data.length;
  let key = obj?.key + 'original';
  if (video && variant) {
    const info = obj
      ? await videoInfo(obj)
      : { qualities: [], poster: false, state: 'ready', progress: 100 };
    reply.removeHeader('content-disposition');
    if (variant === 'info') return reply.type('application/json').send(info);
    if (
      !obj ||
      !(variant === 'poster' ? info.poster : info.qualities.some((q) => String(q) === variant))
    )
      throw new HttpException('Версия недоступна', 404);
    key = obj.key + variant;
    const length = await sizeOf(key);
    if (!length) throw new HttpException('Версия недоступна', 404);
    size = length;
    if (variant === 'poster') type = 'image/jpeg';
  }
  if (video || type.startsWith('audio/')) {
    reply.header('accept-ranges', 'bytes');
    if ((request.query as { download?: string } | undefined)?.download !== '1')
      reply.header('content-disposition', 'inline');
  }
  reply.header('content-type', type);
  const range = mediaRange(request.headers?.range, size);
  if (range === null)
    return reply
      .code(416)
      .header('content-range', 'bytes */' + size)
      .send();
  if (range)
    reply.code(206).header('content-range', 'bytes ' + range.start + '-' + range.end + '/' + size);
  const length = range ? range.end - range.start + 1 : size;
  reply.header('content-length', String(length));
  if (!obj) return reply.send(range ? data.subarray(range.start, range.end + 1) : data);
  const { client, input } = target(key);
  const stream = await client.send(
    new GetObjectCommand({
      ...input,
      Range: range ? 'bytes=' + range.start + '-' + range.end : undefined,
    }),
    { abortSignal: AbortSignal.timeout(30000) },
  );
  if (!(stream.Body instanceof Readable)) throw new HttpException('Файл недоступен', 503);
  if (stream.ContentLength !== length || (!variant && stream.Metadata?.['sha256'] !== obj.sha)) {
    stream.Body.destroy();
    throw new HttpException('Файл повреждён', 503);
  }
  const body = stream.Body;
  reply.raw.once('close', () => body.destroy());
  return reply.send(body);
}

// A legacy row is still the serving copy until its original has been read
// back from MinIO. HEAD and user metadata alone cannot prove byte equality.
export async function prepareLegacyMaterial(
  tenant: string,
  bytes: Buffer,
  type: string,
  sha: string,
) {
  if (digest(bytes).toString('hex') !== sha) throw new Error('Legacy media hash mismatch');
  const ref = await storeMaterial(tenant, bytes, type);
  const object = mediaObject(ref, sha)!;
  await originalBytes(object);
  if (type === 'video/mp4') {
    // Share the upload queue's single encoder. Never acknowledge a queued or
    // failed job: after a restart the next lease will look for its manifest.
    if (jobs.has(object.key)) await lastJob;
    if ((await videoInfo(object)).state !== 'ready') throw new Error('Pending video');
  }
  return ref;
}
