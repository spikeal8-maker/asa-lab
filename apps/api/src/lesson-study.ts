import { HttpException } from '@nestjs/common';
import type { ActiveContext } from '@asa-lab/identity';
import type pg from 'pg';
import {
  canonicalReadsEnabled,
  canonicalProjectionFromEvidence,
  type EvidenceRow,
} from './learning-canonical-projection.service.js';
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
    'materialVersionId',
    'learnerIds',
    'dueAt',
    'requestKey',
    'timeZone',
  ]);
  if (!shape.ok) reject('validation_error', 'Проверьте поля материала.');
  const {
    title,
    instructions = '',
    materialVersionId,
    learnerIds,
    dueAt,
    requestKey,
    timeZone,
  } = shape.body;
  if (
    materialVersionId !== undefined &&
    (typeof materialVersionId !== 'string' || !uuid.test(materialVersionId))
  )
    reject('validation_error', 'Выберите опубликованную версию материала.');
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 160 ||
    typeof instructions !== 'string' ||
    (materialVersionId === undefined && !instructions.trim()) ||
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
  if (materialVersionId !== undefined && instructions.trim())
    reject('validation_error', 'Включите текст в опубликованную версию материала.');
  const { rows } = await pool.query(
    'SELECT * FROM issue_study_material($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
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
      materialVersionId ?? null,
    ],
  );
  const row = rows[0];
  if (row?.result_code === 'material_unavailable')
    reject(
      'material_unavailable',
      'Версия материала недоступна. Выберите свой опубликованный материал.',
      409,
    );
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

type HelpActor =
  | { seatId: string }
  | { accountId: string }
  | { teacherId: string; classroomId: string; seatId: string };
export async function lessonHelp(
  pool: pg.Pool,
  actor: HelpActor,
  runId: string,
  lessonId: string,
  command: { read: true } | { body: unknown },
) {
  const teacher = 'teacherId' in actor;
  if (
    !uuid.test(runId) ||
    !uuid.test(lessonId) ||
    (teacher && (!uuid.test(actor.classroomId) || !uuid.test(actor.seatId)))
  )
    reject('validation_error', 'Проверьте урок и участника.');
  let action = 'read';
  let revision: number | null = null;
  if ('body' in command) {
    const shape = checkBodyShape(command.body, teacher ? ['revision'] : ['requested', 'revision']);
    if (
      !shape.ok ||
      !bounded(shape.body.revision, 2147483646) ||
      (!teacher && typeof shape.body.requested !== 'boolean')
    )
      reject('validation_error', 'Проверьте запрос помощи.');
    revision = shape.body.revision;
    action = teacher ? 'resolve' : shape.body.requested ? 'request' : 'withdraw';
  }
  const { rows } = await pool.query('SELECT lesson_help_command($1,$2,$3,$4,$5,$6,$7,$8) AS help', [
    'seatId' in actor ? actor.seatId : null,
    'accountId' in actor ? actor.accountId : null,
    teacher ? actor.teacherId : null,
    teacher ? actor.classroomId : null,
    runId,
    lessonId,
    action,
    revision,
  ]);
  if (!rows[0]?.help) reject('course_lesson_not_found', 'Урок недоступен.', 404);
  if (rows[0].help.conflict) reject('help_conflict', 'Запрос уже изменён. Обновите данные.', 409);
  return rows[0].help as {
    status: 'none' | 'requested' | 'resolved' | 'withdrawn';
    revision: number;
  };
}

type Practice = { id: string; title: string; assignmentId: string };

function practiceState(row: EvidenceRow | null | undefined, practice: Practice, now: string) {
  if (!row || row.classroomAssignmentId !== practice.assignmentId || !row.participation)
    return 'unknown';
  const { surface, participationApplicability } = canonicalProjectionFromEvidence(
    row,
    practice.id,
    now,
    'teacher',
  );
  if (!participationApplicability?.applicable || surface.workflowState === 'not_applicable')
    return 'not_assigned';
  if (participationApplicability.excused || surface.flags.includes('excused')) return 'excused';
  if (surface.flags.includes('legacy_unresolved')) return 'unknown';
  if (surface.workflowState === 'changes_requested' || surface.workflowState === 'in_progress')
    return surface.workflowState;
  if (surface.workflowState === 'waiting_review' || surface.workflowState === 'submitted')
    return 'submitted';
  if (surface.selectedResult?.completionValue === true) return 'accepted';
  return surface.workflowState === 'not_started' ? 'not_started' : 'unknown';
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
  const evidence = new Map<string, EvidenceRow | null>();
  if (rows.some((row) => row.practices?.length) && canonicalReadsEnabled()) {
    const results = await pool.query<{ evidence: EvidenceRow }>(
      'SELECT evidence FROM learning_canonical_evidence_for_teacher($1,$2)',
      [accountId, classroomId],
    );
    for (const { evidence: item } of results.rows) {
      if (!item.activityRunId || item.classroomId !== classroomId) continue;
      const key = item.seatId + ':' + item.activityRunId;
      // One handout may occur in several lessons. Ambiguous evidence is never a pass.
      evidence.set(key, evidence.has(key) ? null : item);
    }
  }
  const now = new Date().toISOString();
  return {
    items: rows.map((row) => ({
      help: row.help,
      practices: (row.practices as Practice[]).map((p) => ({
        id: p.id,
        title: p.title,
        status: practiceState(evidence.get(row.seat_id + ':' + p.id), p, now),
      })),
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
