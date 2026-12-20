import { HttpException } from '@nestjs/common';
import type { ActiveContext } from '@asa-lab/identity';
import type pg from 'pg';
import { checkBodyShape } from './validation.js';

type Kind = 'activity' | 'course';
type Actor = Pick<ActiveContext, 'principalId' | 'tenantId'>;

export async function listAuthorBins(pool: pg.Pool, actor: Actor, kind: Kind) {
  const { rows } = await pool.query(
    'SELECT id,title,draft_revision,area,changed_at FROM author_lifecycle_list($1,$2,$3)',
    [actor.principalId, actor.tenantId, kind],
  );
  return {
    items: rows.map((row) => ({
      id: String(row['id']),
      title: String(row['title']),
      draftRevision: Number(row['draft_revision']),
      area: String(row['area']),
      changedAt: new Date(row['changed_at']).toISOString(),
    })),
  };
}

function failure(code: string, message: string, status: number) {
  return new HttpException({ error: { code, message } }, status);
}

export async function changeAuthorItem(
  pool: pg.Pool,
  actor: Actor,
  kind: Kind,
  id: string,
  input: unknown,
) {
  const shape = checkBodyShape(input, ['action', 'expectedRevision', 'confirmPurgeId']);
  const action = shape.ok && shape.body['action'];
  const revision = shape.ok && shape.body['expectedRevision'];
  const confirmation = shape.ok && shape.body['confirmPurgeId'];
  if (
    typeof action !== 'string' ||
    !['archive', 'trash', 'restore', 'purge'].includes(action) ||
    (kind === 'course' && action === 'archive') ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    revision > 2147483647 ||
    (action === 'purge' ? confirmation !== id : confirmation !== undefined)
  ) {
    throw failure('validation_error', 'Проверьте действие и редакцию материала.', 400);
  }
  const { rows } = await pool.query(
    'SELECT author_lifecycle_set($1,$2,$3,$4,$5,$6) AS result_code',
    [actor.principalId, actor.tenantId, kind, id, action, revision],
  );
  const code = rows[0]?.['result_code'];
  switch (code) {
    case 'ok':
      return { id, action };
    case 'not_found':
      throw failure(code, 'Материал не найден в выбранном рабочем пространстве.', 404);
    case 'in_use':
      throw failure(
        code,
        kind === 'course'
          ? 'У курса есть публикации, выдачи, копии или открытый доступ. Сохраните историю в архиве.'
          : 'У задания есть опубликованная версия. Перенесите задание в архив, чтобы сохранить историю.',
        409,
      );
    case 'state_conflict':
    case 'revision_conflict':
      throw failure(code, 'Материал уже изменён. Обновите список и повторите действие.', 409);
    default:
      throw failure('lifecycle_failed', 'Не удалось изменить состояние материала.', 500);
  }
}

// Database triggers protect all write paths, including pre-existing adapters.
// Translate only our two domain errors and preserve normal error handling.
export function mapLifecycleError(problem: unknown): never {
  if (problem && typeof problem === 'object' && 'code' in problem) {
    if (problem.code === 'PZ368') {
      throw failure('retired_request', 'Этот черновик удалён. Создайте новый материал.', 409);
    }
    if (problem.code === 'PZ369') {
      throw failure(
        'activity_archived',
        'В курсе есть архивное задание. Восстановите его в библиотеке перед выдачей.',
        409,
      );
    }
  }
  throw problem;
}
