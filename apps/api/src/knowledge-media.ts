import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Readable } from 'node:stream';
import type pg from 'pg';
import { publicationError } from './public-projects.errors.js';
import { readExactLearningFile } from './learning-file-transport.js';
import { validLessonMedia } from './learning-lesson-media.js';
import { mediaRef, resolveMedia, sendMaterial, storeMaterial } from './learning-media-objects.js';
import { FixedWindowRateLimiter } from './rate-limit.js';

const contentType = 'application/vnd.asa.knowledge-media';
const limits = { image: 20_000_000, video: 50_000_000, html: 8_000_000 };
type Kind = keyof typeof limits;
let active = 0;
const attempts = new FixedWindowRateLimiter({ limit: 48, windowMs: 60_000, maxKeys: 2048 });

// The controller authenticates an account before consuming the upload stream.
// A dedicated type keeps this parser out of the other file and JSON routes.
export function registerKnowledgeMediaTransport(fastify: FastifyInstance) {
  fastify.addContentTypeParser(contentType, (request, payload, done) => {
    const encoding = request.headers['content-encoding'];
    if (
      request.method !== 'POST' ||
      request.routeOptions.url !== '/api/knowledge-desk/media/:kind' ||
      request.headers['content-type'] !== contentType ||
      (encoding !== undefined && encoding !== 'identity')
    ) {
      done(Object.assign(new Error('knowledge_media_type_invalid'), { statusCode: 415 }));
      return;
    }
    done(null, payload);
  });
}

function mediaType(kind: Kind, bytes: Buffer) {
  if (kind === 'image') {
    // storeMaterial validates the full container, dimensions and pixels before
    // accepting these types. SVG and arbitrary client-supplied MIME are refused.
    if (bytes[0] === 0x89) return 'image/png';
    if (bytes[0] === 0xff) return 'image/jpeg';
    if (bytes.toString('ascii', 0, 4) === 'RIFF') return 'image/webp';
    throw publicationError('invalid_media', 'Выберите изображение PNG, JPEG или WebP.', 415);
  }
  if (kind === 'video') {
    if (validLessonMedia(bytes, 'mp4')) return 'video/mp4';
    throw publicationError('invalid_media', 'Нужен файл MP4 с видео H.264.', 415);
  }
  // Same inert envelope as makeInteractive. The only execution surface is
  // InteractiveLesson's isolated runner, after an explicit user gesture.
  try {
    const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (
      doc?.format === 'asa-interactive-v1' &&
      typeof doc.source === 'string' &&
      doc.source.trim() &&
      !doc.source.includes('\0') &&
      Object.keys(doc).length === 2
    )
      return 'text/plain';
  } catch {
    // Decoding and shape errors share the same response, without echoing input.
  }
  throw publicationError('invalid_media', 'Проверьте HTML. Нужен пакет упражнения в UTF-8.', 415);
}

export async function uploadKnowledgeMedia(
  pool: pg.Pool,
  actor: string,
  kind: Kind,
  req: FastifyRequest,
) {
  if (req.headers['content-type'] !== contentType || !(req.body instanceof Readable))
    throw publicationError('invalid_media', 'Проверьте формат вложения.', 415);
  const declared = req.headers['content-length'];
  if (!declared || !/^[1-9]\d*$/u.test(declared))
    throw publicationError('file_length_required', 'Не удалось определить размер файла.', 411);
  const length = Number(declared);
  if (length > limits[kind])
    throw publicationError('file_too_large', 'Размер файла превышает допустимый.', 413);
  const burst = attempts.consume(actor);
  if (!burst.allowed)
    throw publicationError(
      'knowledge_upload_busy',
      'Слишком много загрузок. Повторите через ' + burst.retryAfterSeconds + ' с.',
      429,
    );
  if (active >= 4)
    throw publicationError(
      'upload_busy',
      'Загрузка занята. Повторите через несколько секунд.',
      429,
    );
  active++;
  try {
    const scope = await pool.query<{ tenant: string | null }>(
      'SELECT public.knowledge_upload_scope($1) AS tenant',
      [actor],
    );
    const tenant = scope.rows[0]?.tenant;
    if (!tenant) throw publicationError('forbidden', 'Загрузка доступна из личного аккаунта.', 403);
    let bytes: Buffer;
    try {
      bytes = await readExactLearningFile(req.body, length, AbortSignal.timeout(60000));
    } catch {
      throw publicationError('file_upload_incomplete', 'Загрузка прервалась. Повторите её.', 400);
    }
    const type = mediaType(kind, bytes);
    const reservation = (
      await pool.query<{ result: string; existing_id: string | null }>(
        'SELECT * FROM public.knowledge_reserve_media($1,$2,$3,$4)',
        [actor, mediaRef(tenant, bytes), type, length],
      )
    ).rows[0];
    if (reservation?.result === 'ready' && reservation.existing_id)
      return { id: reservation.existing_id };
    if (reservation?.result === 'limit')
      throw publicationError(
        'knowledge_upload_limit',
        'В «Знаниях» за 24 часа можно загрузить до 128 файлов общим объёмом до 1,5 ГБ. Попробуйте позже или используйте уже загруженный файл.',
        429,
      );
    if (reservation?.result !== 'reserved')
      throw publicationError('forbidden', 'Доступ к загрузке изменился.', 403);
    const locator = await storeMaterial(tenant, bytes, type);
    const saved = await pool.query<{ id: string | null }>(
      'SELECT public.knowledge_store_media($1,$2,$3) AS id',
      [actor, locator, type],
    );
    const id = saved.rows[0]?.id;
    if (!id) throw publicationError('forbidden', 'Доступ к загрузке изменился.', 403);
    return { id };
  } finally {
    active--;
  }
}

export async function readKnowledgeMedia(
  pool: pg.Pool,
  actor: string,
  id: string,
  req: FastifyRequest,
  reply: FastifyReply,
) {
  reply
    .header('Cache-Control', 'private, no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', "sandbox; default-src 'none'");
  const result = await pool.query<{ locator: Buffer; content_type: string }>(
    'SELECT * FROM public.knowledge_read_media($1,$2)',
    [actor, id],
  );
  const file = result.rows[0];
  if (!file) throw publicationError('not_available', 'Файл недоступен.', 404);
  if (file.content_type === 'video/mp4')
    return sendMaterial(req, reply, file.locator, file.content_type);
  if (file.content_type === 'text/plain') {
    const { bytes } = await resolveMedia(file.locator);
    return reply
      .type('text/plain; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="page.asa-html.txt"')
      .send(bytes);
  }
  const width = (req.query as { width?: string })?.width === '640' ? 640 : 1280;
  const image = await resolveMedia(file.locator, undefined, width);
  return reply.type(image.preview ? 'image/webp' : file.content_type).send(image.bytes);
}
