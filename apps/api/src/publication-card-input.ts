import { publicationError, throwPublicationError } from './public-projects.errors.js';
import { checkBodyShape } from './validation.js';

const LICENSES = new Set(['reserved', 'public-domain', 'cc-by', 'cc-by-sa', 'cc-by-nc']);
const METADATA = ['title', 'description', 'tags', 'license'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function requireUuid(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw publicationError('validation_error', 'Некорректный идентификатор.', 400);
  }
}

function metadataFrom(body: Record<string, unknown>) {
  const metadata: Record<string, unknown> = {};
  if ('title' in body) {
    const title = body['title'];
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 255) {
      throw publicationError('validation_error', 'Название должно содержать 1–255 знаков.', 400);
    }
    metadata['title'] = title.trim();
  }
  if ('description' in body) {
    const description = body['description'];
    if (description !== null && (typeof description !== 'string' || description.length > 2000)) {
      throw publicationError('validation_error', 'Описание должно быть короче 2001 знака.', 400);
    }
    metadata['description'] = typeof description === 'string' ? description.trim() : null;
  }
  if ('tags' in body) {
    const tags = body['tags'];
    if (
      !Array.isArray(tags) ||
      tags.length > 10 ||
      tags.some((tag) => typeof tag !== 'string' || !tag.trim() || tag.trim().length > 32)
    ) {
      throw publicationError('validation_error', 'Добавьте не более десяти коротких тегов.', 400);
    }
    metadata['tags'] = [...new Set((tags as string[]).map((tag) => tag.trim().toLowerCase()))];
  }
  if ('license' in body) {
    const license = body['license'];
    if (typeof license !== 'string' || !LICENSES.has(license)) {
      throw publicationError('validation_error', 'Неизвестная лицензия.', 400);
    }
    metadata['license'] = license;
  }
  return metadata;
}

// An absent revision identifies old clients. Explicit null means create only.
export function publicationInput(rawBody: unknown) {
  const shape = checkBodyShape(rawBody ?? {}, [...METADATA, 'expectedRevisionId']);
  if (!shape.ok) throw publicationError('validation_error', shape.message, 400);
  const revision = shape.body['expectedRevisionId'];
  if (revision !== null && revision !== undefined) requireUuid(revision);
  return { metadata: metadataFrom(shape.body), revision };
}

// Older clients can send an explanation. Otherwise the server records the action itself.
export function publicationAuditReason(raw: unknown, action: string): string {
  if (raw === undefined) return action;
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 500 || raw.includes('\0'))
    throw publicationError('validation_error', 'Укажите причину длиной до 500 знаков.', 400);
  return raw.trim();
}

export function publicationCardInput(
  body: unknown,
  requestId: string,
  mode: 'owner' | 'admin' | 'remove',
) {
  const shape = checkBodyShape(body, [
    'expectedRevisionId',
    'expectedModerationVersion',
    ...(mode === 'remove' ? [] : METADATA),
    ...(mode === 'owner' ? [] : ['reason']),
  ]);
  if (!shape.ok || typeof requestId !== 'string' || !requestId.trim() || requestId.length > 128)
    throw publicationError('validation_error', 'Проверьте данные публикации.', 400);
  const { expectedRevisionId: revision, expectedModerationVersion: version, reason } = shape.body;
  requireUuid(revision);
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 0 ||
    version > 2147483646
  )
    throw publicationError('validation_error', 'Нужна актуальная версия модерации.', 400);
  if (mode !== 'remove' && !METADATA.every((name) => Object.hasOwn(shape.body, name)))
    throw publicationError('validation_error', 'Заполните карточку публикации.', 400);
  return {
    revision,
    version,
    reason:
      mode === 'owner'
        ? null
        : publicationAuditReason(
            reason,
            mode === 'remove'
              ? 'Публикация удалена администратором'
              : 'Карточка публикации изменена администратором',
          ),
    metadata: metadataFrom(shape.body),
  };
}

export const EDIT_PUBLICATION_CARD =
  'SELECT public.project_publication_card_edit($1,$2,$3,$4,$5::jsonb,$6,$7,$8) AS result';

export function throwPublicationCommandError(cause: unknown): never {
  const code = typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : null;
  if (code === '40001')
    throw publicationError(
      'publication_changed',
      'Публикация изменилась. Откройте её заново.',
      409,
    );
  if (code === '42501')
    throw publicationError('publication_forbidden', 'Изменение публикации недоступно.', 403);
  throwPublicationError(cause);
}
