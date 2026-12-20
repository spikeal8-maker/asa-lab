import { HttpException } from '@nestjs/common';
import type { ActiveContext } from '@asa-lab/identity';
import type pg from 'pg';
import { checkBodyShape, isPlainObject } from './validation.js';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function reject(code: string, message: string, status = 400): never {
  throw new HttpException({ error: { code, message } }, status);
}

export async function issueStudyMaterial(
  pool: pg.Pool,
  context: ActiveContext,
  classroomId: string,
  raw: unknown,
) {
  const shape = checkBodyShape(raw, [
    'title',
    'instructions',
    'learnerIds',
    'dueAt',
    'requestKey',
    'timeZone',
  ]);
  if (!shape.ok) reject('validation_error', 'Проверьте поля материала.');
  const { title, instructions, learnerIds, dueAt, requestKey, timeZone } = shape.body;
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 160 ||
    typeof instructions !== 'string' ||
    !instructions.trim() ||
    instructions.length > 6000 ||
    typeof requestKey !== 'string' ||
    !/^[a-zA-Z0-9._:-]{8,64}$/.test(requestKey) ||
    typeof timeZone !== 'string' ||
    timeZone.length > 80 ||
    (dueAt !== undefined &&
      (typeof dueAt !== 'string' || !Number.isFinite(Date.parse(dueAt)) || !dueAt.endsWith('Z'))) ||
    (learnerIds !== undefined &&
      (!Array.isArray(learnerIds) ||
        !learnerIds.length ||
        learnerIds.length > 500 ||
        learnerIds.some((id) => typeof id !== 'string' || !uuid.test(id)) ||
        new Set(learnerIds).size !== learnerIds.length))
  ) {
    reject('validation_error', 'Проверьте название, текст, срок и получателей материала.');
  }
  const { rows } = await pool.query(
    'SELECT * FROM issue_study_material($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [
      context.principalId,
      context.tenantId,
      classroomId,
      title.trim(),
      instructions.trim(),
      learnerIds ?? null,
      dueAt ? new Date(dueAt) : null,
      timeZone,
      requestKey,
    ],
  );
  const row = rows[0];
  if (!row?.run_id)
    reject(
      row?.result_code ?? 'delivery_failed',
      row?.result_code === 'request_conflict'
        ? 'Этот запрос уже использован для другого материала.'
        : 'Материал не выдан. Проверьте доступ к классу и список получателей.',
      409,
    );
  return { courseId: row.course_id as string, runId: row.run_id as string };
}

function bounded(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
}

function validVideo(value: unknown) {
  if (!isPlainObject(value)) return false;
  const { blockId, provider, durationSeconds, positionSeconds, ranges } = value;
  return (
    typeof blockId === 'string' &&
    /^[a-zA-Z0-9_-]{1,80}(:[0-9]{1,2})?$/.test(blockId) &&
    (provider === 'local' || provider === 'rutube' || provider === 'vk') &&
    bounded(durationSeconds, 86400) &&
    durationSeconds > 0 &&
    bounded(positionSeconds, durationSeconds) &&
    Array.isArray(ranges) &&
    ranges.length <= 128 &&
    ranges.every(
      (range) =>
        Array.isArray(range) &&
        range.length === 2 &&
        bounded(range[0], durationSeconds) &&
        bounded(range[1], durationSeconds) &&
        range[0] < range[1],
    )
  );
}

export async function recordStudy(
  pool: pg.Pool,
  actor: { accountId: string } | { seatId: string },
  runId: string,
  lessonId: string,
  raw: unknown,
) {
  const shape = checkBodyShape(raw, ['session', 'seq', 'seconds', 'videos']);
  if (!shape.ok || !uuid.test(runId) || !uuid.test(lessonId))
    reject('validation_error', 'Проверьте идентификаторы урока.');
  const { session, seq, seconds, videos } = shape.body;
  if (
    typeof session !== 'string' ||
    !uuid.test(session) ||
    !bounded(seq, 1000000) ||
    !bounded(seconds, 604800) ||
    !Array.isArray(videos) ||
    videos.length > 12 ||
    !videos.every(validVideo) ||
    (seq === 0 && (seconds !== 0 || videos.length))
  ) {
    reject('validation_error', 'Некорректные данные просмотра.');
  }
  const { rows } = await pool.query(
    'SELECT lesson_study_record($1,$2,$3,$4,$5,$6,$7,$8) AS study',
    [
      'seatId' in actor ? actor.seatId : null,
      'accountId' in actor ? actor.accountId : null,
      runId,
      lessonId,
      session,
      seq,
      seconds,
      JSON.stringify(videos),
    ],
  );
  if (!rows[0]?.study) reject('course_lesson_not_found', 'Урок недоступен.', 404);
  return rows[0].study as {
    positions: Record<string, { positionSeconds: number }>;
    writable: boolean;
  };
}

export async function studyReport(
  pool: pg.Pool,
  accountId: string,
  classroomId: string,
  runId: string,
) {
  const { rows } = await pool.query('SELECT * FROM lesson_study_report($1,$2,$3)', [
    accountId,
    classroomId,
    runId,
  ]);
  return {
    items: rows.map((row) => ({
      lessonId: row.lesson_id,
      seatId: row.seat_id,
      label: row.label,
      firstOpened: row.first_opened,
      lastSeen: row.last_seen,
      activeSeconds: row.active_seconds,
      completedAt: row.completed_at,
      videos: row.videos,
    })),
  };
}
