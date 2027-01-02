import type pg from 'pg';
import { hashSessionToken } from '@asa-lab/identity';
import { publicationError } from './public-projects.errors.js';
import { checkBodyShape, isPlainObject } from './validation.js';

type Identity = { id: string; token: string };
type Mode = 'discussion' | 'reports' | 'counts' | 'write';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function invalid(): never {
  throw publicationError('validation_error', 'Проверьте данные обсуждения.', 400);
}
function identifier(input: unknown) {
  if (typeof input !== 'string' || !uuid.test(input)) invalid();
  return input;
}
function content(input: unknown, limit: number) {
  if (
    typeof input !== 'string' ||
    input.length > 2 * limit ||
    !input.trim() ||
    Array.from(input.trim()).length > limit ||
    /[\uD800-\uDFFF]/u.test(input) ||
    Array.from(input).some((char) => char < ' ' && !'\n\r\t'.includes(char))
  )
    invalid();
  return input.trim();
}
function command(body: unknown) {
  if (!isPlainObject(body)) invalid();
  const { action } = body;
  if (action === 'like') {
    if (!checkBodyShape(body, ['action', 'liked']).ok || typeof body.liked !== 'boolean') invalid();
    return { action, liked: body.liked };
  }
  if (action === 'add') {
    if (!checkBodyShape(body, ['action', 'body', 'mutationId']).ok) invalid();
    return { action, body: content(body.body, 2000), mutationId: identifier(body.mutationId) };
  }
  const revision = body.revision;
  if (
    typeof revision !== 'number' ||
    !Number.isInteger(revision) ||
    revision < 1 ||
    revision >= 2147483647
  )
    invalid();
  const target = { commentId: identifier(body.commentId), revision };
  const fields = ['action', 'commentId', 'revision'];
  if (action === 'edit' && checkBodyShape(body, [...fields, 'body']).ok)
    return { action, ...target, body: content(body.body, 2000) };
  if (action === 'report' && checkBodyShape(body, [...fields, 'reason']).ok)
    return { action, ...target, reason: content(body.reason, 500) };
  if ((action === 'dismiss' || action === 'delete') && checkBodyShape(body, fields).ok)
    return { action, ...target };
  invalid();
}

async function invoke(
  pool: pg.Pool | null,
  actor: Identity,
  mode: Mode,
  ids: string[],
  before: string | null = null,
  body: unknown = {},
) {
  if (!pool) throw publicationError('database_unavailable', 'База данных недоступна.', 503);
  const { rows } = await pool.query<{ result: { error?: string } | null }>(
    'SELECT public.knowledge_community($1,$2,$3,$4,$5,$6) AS result',
    [actor.id, hashSessionToken(actor.token), mode, ids, before, JSON.stringify(body)],
  );
  const data = rows[0]?.result;
  if (!data) throw publicationError('not_available', 'Обсуждение недоступно.', 404);
  switch (data.error) {
    case undefined:
      return data;
    case 'unauthorized':
      throw publicationError(data.error, 'Войдите в аккаунт или класс заново.', 401);
    case 'forbidden':
      throw publicationError(data.error, 'Для этого действия нет прав.', 403);
    case 'not_available':
      throw publicationError(data.error, 'Комментарий или публикация больше недоступны.', 404);
    case 'conflict':
      throw publicationError(data.error, 'Комментарий изменился. Обновите обсуждение.', 409);
    case 'too_many_requests':
      throw publicationError(data.error, 'Слишком много действий. Попробуйте позже.', 429);
    default:
      invalid();
  }
}

export function communityRead(
  pool: pg.Pool | null,
  actor: Identity,
  id: string,
  q: Record<string, unknown>,
) {
  if (id === 'counts') {
    if (!checkBodyShape(q, ['ids']).ok || typeof q.ids !== 'string' || q.ids.length > 50 * 37)
      invalid();
    const ids = q.ids.split(',');
    if (ids.length > 50) invalid();
    return invoke(pool, actor, 'counts', ids.map(identifier));
  }
  if (!checkBodyShape(q, ['before']).ok) invalid();
  const before = q.before === undefined ? null : identifier(q.before);
  if (id === 'reports') return invoke(pool, actor, 'reports', [], before);
  return invoke(pool, actor, 'discussion', [identifier(id)], before);
}
export function communityWrite(
  pool: pg.Pool | null,
  actor: Identity,
  id: string,
  query: unknown,
  data: unknown,
) {
  if (!checkBodyShape(query, []).ok) invalid();
  return invoke(pool, actor, 'write', [identifier(id)], null, command(data));
}
