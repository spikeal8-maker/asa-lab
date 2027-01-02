import { sendMaterial, resolveMedia } from './learning-media-objects.js';
import { lessonHelp, recordStudy } from './lesson-study.js';
import { isLearningTaskFileContentType } from './learning-file-transport.js';
import { sendTaskImage } from './learning-task-image.js';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Optional,
  Param,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { randomUUID } from 'node:crypto';
import {
  classroomCodeHash,
  formatClassroomCode,
  isSeatAvatarKey,
  normalizeClassroomCode,
} from '@asa-lab/classroom';
import { createSessionToken, hashSessionToken } from '@asa-lab/identity';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import { REFRESH_COOKIE, SESSION_COOKIE, TOKENS } from './tokens.js';
import { RefreshSessionService } from './refresh-session.service.js';
import { checkBodyShape } from './validation.js';
import { clientAddress, clientConnection } from './client-address.js';
import { ProductAnalyticsService } from './product-analytics.service.js';
import { requestReceivedAt } from './request-receipt.js';
import { FixedWindowRateLimiter } from './rate-limit.js';
import { noteAuthoritativeMutationSession } from './mutation-session-proof.js';
import { requestAdmissionDiagnostics, type AdmissionDiagnostics } from './server-diagnostics.js';
import {
  loadStudentCodeProtectionConfig,
  StudentCodeProtectionConfigError,
  studentCodeLookupCandidates,
  type StudentCodeProtectionConfig,
} from './student-code-protection.js';
import {
  LearningCanonicalProjectionService,
  canonicalCourseParticipationKey,
  canonicalProjectionKey,
  type CourseParticipationProof,
  type CanonicalLearningProjection,
  type CanonicalLearningSurfaceState,
} from './learning-canonical-projection.service.js';
import { readOriginLearnerList, type OriginLearnerList } from './learning-origin-list.js';
import {
  ACCOUNT_COURSE_LESSON_LIST_SQL,
  SEAT_COURSE_LESSON_LIST_SQL,
} from './course-lesson-list-queries.js';

const STUDENT_SESSION_COOKIE = 'asa_student_session';
const STUDENT_CODE_PATTERN = /^[A-Za-z0-9]{4,10}$/;
const STUDENT_SESSION_HOURS = 8;
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const ACCOUNT_JOIN_ATTEMPT_LIMIT = 30;
const INVALID_RESOLVE_PER_SOURCE_LIMIT = 60;
const INVALID_STUDENT_CANDIDATE_PER_CLASS_LIMIT = 5;
const INVALID_STUDENT_SOURCE_CLASS_LIMIT = 180;
const INVALID_STUDENT_SOURCE_TOTAL_LIMIT = 300;

interface StudentSessionRow {
  seat_id: string;
  classroom_id: string;
  classroom_title: string;
  display_label: string;
  teacher_display_name: string;
  safe_mode: boolean;
  avatar_key: string | null;
  expires_at: Date | string;
}

const SEAT_SESSION_COLUMNS = `seat_id, classroom_id, classroom_title, display_label,
              teacher_display_name, safe_mode, avatar_key, expires_at`;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface AssignmentForSeatRow {
  activity_kind?: 'quiz' | null;
  essay_assignment?: {
    activityRunId?: string;
    activityVersionId?: string;
    submittedAt?: string | null;
  } | null;
  file_assignment?: { activityRunId?: string; submittedAt?: string | null } | null;
  id: string;
  title: string;
  brief: string | null;
  goal: string | null;
  task_blocks: { present: boolean; blocks: unknown[] | null } | null;
  module_key: string;
  due_at: Date | string | null;
  status: 'open' | 'closed';
  sample_image: string | null;
  project_id: string | null;
  submitted_at: Date | string | null;
  /** Снимок работы: по нему ученик вспоминает, на чём остановился. */
  snapshot_revision: number | string | null;
  updated_at: Date | string | null;
  legacy_provenance?: {
    legacyDirect?: boolean;
    legacyProjectReadable?: boolean;
    startAllowed?: boolean;
    submitAllowed?: boolean;
  } | null;
}

function isUnambiguousAssignment(row: AssignmentForSeatRow): boolean {
  // Each assignment_view returns null for a different kind and {} for an
  // inaccessible or ambiguous run. Never pick one of two response kinds.
  if (row.file_assignment && row.essay_assignment) return false;
  const response = row.file_assignment ?? row.essay_assignment;
  return !response || !!response.activityRunId;
}

/** Keep the seat's visibility decision, including a null snapshot before opensAt.
 * Direct responses use the same run-scoped media routes as their attempt reads.
 */
function directAssignmentBlocks(row: AssignmentForSeatRow): unknown[] | null | undefined {
  const blocks = row.task_blocks?.present ? row.task_blocks.blocks : undefined;
  const runId = (row.file_assignment ?? row.essay_assignment)?.activityRunId;
  if (!blocks || !runId) return blocks;
  const kind = row.file_assignment ? 'file' : 'essay';
  const base = `/api/learning/${kind}/runs/${encodeURIComponent(runId)}/media`;
  return blocks.map((block) => {
    if (!block || typeof block !== 'object' || !('type' in block)) return block;
    if (block.type !== 'image' && block.type !== 'file') return block;
    const hash = 'contentHash' in block && block.contentHash;
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return block;
    return { ...block, src: `${base}/${block.type}/${hash}` };
  });
}

type CanonicalProjectionMap = Map<string, CanonicalLearningProjection>;
type CourseParticipationMap = Map<string, CourseParticipationProof>;
type CourseRunProjectionMap = Map<string, CanonicalLearningProjection | null>;

function canonicalFor(
  projections: CanonicalProjectionMap,
  assignmentId: string | null,
  seatId?: string,
): CanonicalLearningSurfaceState | null {
  if (assignmentId === null) return null;
  if (seatId) return projections.get(canonicalProjectionKey(seatId, assignmentId))?.surface ?? null;
  for (const projection of projections.values()) {
    if (projection.state.provenance.classroomAssignmentId === assignmentId)
      return projection.surface;
  }
  return null;
}

interface SeatCourseRunRow {
  viewer_seat_id?: string | null;
  modern_activity_run_id?: string | null;
  modern_provenance?: {
    modernCourseRun?: boolean;
    activityRunId?: string | null;
    startAllowed?: boolean;
    projectReadable?: boolean;
  } | null;
  run_id: string;
  course_id: string;
  course_version_id: string;
  version_number: number | string;
  classroom_title: string;
  run_title: string;
  run_summary: string | null;
  due_at: Date | string | null;
  run_status: 'open' | 'closed';
  lesson_id: string;
  source_lesson_id: string;
  section_title: string;
  section_summary: string | null;
  section_position: number | string;
  lesson_title: string;
  lesson_summary: string | null;
  lesson_content: string | null;
  lesson_blocks: Array<Record<string, unknown>>;
  lesson_kind: 'material' | 'assignment';
  estimated_minutes: number | string | null;
  lesson_position: number | string;
  classroom_assignment_id: string | null;
  assignment_title: string | null;
  assignment_goal: string | null;
  assignment_brief: string | null;
  module_key: string | null;
  sample_image: string | null;
  project_id: string | null;
  submitted_at: Date | string | null;
  snapshot_revision: number | string | null;
  work_updated_at: Date | string | null;
  completed_at: Date | string | null;
  legacy_provenance?: {
    legacyCourseLesson?: boolean;
    legacyProjectReadable?: boolean;
    startAllowed?: boolean;
    submitAllowed?: boolean;
  } | null;
}

interface CourseActivityOccurrenceRow {
  seat_id: string;
  run_id: string;
  lesson_id: string;
  block_id: string;
  activity_run_id: string;
  classroom_assignment_id: string;
  learning_activity_version_id: string;
  title: string;
  goal: string | null;
  task_blocks: { present: boolean; blocks: unknown[] | null } | null;
  module_key: string;
  activity_kind?: string | null;
  essay_context?: {
    resultCode: string;
    activityRunId: string;
    activityVersionId: string;
    goal: string | null;
    blocks: unknown[] | null;
    attempt: { submittedAt: string | null } | null;
  } | null;
  sample_image: string | null;
  project_id: string | null;
  submitted_at: Date | string | null;
  snapshot_revision: number | string | null;
  work_updated_at: Date | string | null;
  shared_assignment: boolean;
  not_started_visible: boolean;
  /** Exact viewer / Seat / Course Activity scope, independent from Project bytes. */
  academic_result_visible?: boolean | null;
  modern_provenance?: {
    modernCourseRun?: boolean;
    activityRunId?: string | null;
    projectReadable?: boolean;
  } | null;
}

interface CourseActivityOccurrenceView {
  blockId: string;
  activityRunId: string;
  classroomAssignmentId: string;
  learningActivityVersionId: string;
  title: string;
  goal: string | null;
  blocks?: unknown[] | null | undefined;
  activityKind?: 'project' | 'essay' | 'quiz' | 'file';
  moduleKey: string | null;
  sampleImage: string | null;
  projectId: string | null;
  submittedAt: string | null;
  snapshotRevision: number | null;
  updatedAt: string | null;
  canonicalState: CanonicalLearningSurfaceState | null;
  /** Authoritative exact-seat, exact-run published block assignment eligibility. */
  requirement: 'required' | 'excused' | 'not_assigned' | 'unknown';
  workOriginAmbiguous: boolean;
}

interface QuizForSeatRow {
  classroom_assignment_id: string;
  classroom_title: string;
  quiz_version_id: string;
  quiz_title: string;
  quiz_instructions: string | null;
  due_at: Date | string | null;
  assignment_status: 'open' | 'closed';
  attempt_limit: number | string;
  attempts_used: number | string;
  time_limit_minutes: number | string | null;
  total_points: number | string;
  pass_threshold_basis_points: number | string;
  question_version_id: string;
  question_type: string;
  prompt_blocks: Array<Record<string, unknown>>;
  response_schema: Record<string, unknown>;
  question_max_points: number | string;
  question_position: number | string;
  latest_state: string | null;
  latest_points: number | string | null;
  latest_percentage_basis_points: number | string | null;
}

function isoDate(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function error(code: string, message: string): { error: { code: string; message: string } } {
  return { error: { code, message } };
}

function courseActivityOccurrenceMap(
  rows: CourseActivityOccurrenceRow[],
  projections: CanonicalProjectionMap,
  origins?: OriginLearnerList,
  participationByRun: CourseParticipationMap = new Map(),
  courseProjectionsByRun: CourseRunProjectionMap = new Map(),
) {
  const result = new Map<string, CourseActivityOccurrenceView[]>();
  for (const row of rows) {
    const key = `${row.run_id}:${row.lesson_id}`;
    const values = result.get(key) ?? [];
    const canonicalState = canonicalFor(projections, row.classroom_assignment_id, row.seat_id);
    const runKey = canonicalCourseParticipationKey(row.seat_id, row.activity_run_id);
    const exactParticipation = participationByRun.get(runKey);
    const participation =
      exactParticipation?.classroomAssignmentId === row.classroom_assignment_id
        ? exactParticipation
        : null;
    // The assigned/excused decision must not depend on whether legacy project
    // origin, editable work or a selected attempt is available to this viewer.
    const requirement =
      participation === null
        ? 'unknown'
        : !participation.applicable
          ? 'not_assigned'
          : participation.excused
            ? 'excused'
            : 'required';
    const canonicalRun = courseProjectionsByRun.get(runKey);
    const exactRunCanonicalState =
      participation?.applicable === true &&
      canonicalRun?.state.provenance.seatId === row.seat_id &&
      canonicalRun.state.provenance.classroomAssignmentId === row.classroom_assignment_id &&
      canonicalRun.state.provenance.activityRunId === row.activity_run_id
        ? canonicalRun.surface
        : null;
    const essay =
      row.essay_context?.resultCode === 'ok' &&
      row.essay_context.activityRunId === row.activity_run_id &&
      row.essay_context.activityVersionId === row.learning_activity_version_id
        ? row.essay_context
        : null;
    const responseKind =
      row.activity_kind === 'essay' || row.activity_kind === 'quiz' || row.activity_kind === 'file';
    const origin = origins?.courseWork(row.seat_id, row.activity_run_id, row.block_id) ?? null;
    const exact = origin?.classroomAssignmentId === row.classroom_assignment_id ? origin : null;
    const originPresent =
      origins?.courseHasOrigin(row.seat_id, row.activity_run_id, row.block_id) ?? false;
    const modernScope =
      row.modern_provenance?.modernCourseRun === true &&
      row.modern_provenance.activityRunId === row.activity_run_id;
    const modernReadable = modernScope && row.modern_provenance?.projectReadable === true;
    const workOriginAmbiguous =
      (row.shared_assignment === true ||
        originPresent ||
        (row.project_id !== null && !modernReadable)) &&
      exact === null;
    const legacyAllowed = modernReadable && !originPresent && !workOriginAmbiguous;
    const exactNotStarted =
      row.project_id === null && !originPresent && row.not_started_visible === true;
    let occurrenceCanonicalState: CanonicalLearningSurfaceState | null = null;
    if (responseKind) {
      occurrenceCanonicalState = essay ? exactRunCanonicalState : null;
    } else if (participation === null && courseProjectionsByRun.has(runKey)) {
      // A conflicting run cannot borrow a sibling's handout result.
      occurrenceCanonicalState = null;
    } else if (exact) {
      occurrenceCanonicalState = exact.canonicalState;
    } else if (
      row.academic_result_visible === true &&
      !originPresent &&
      exactRunCanonicalState?.selectedResult !== null &&
      exactRunCanonicalState !== null
    ) {
      // A selected academic result needs its own viewer proof, not a readable
      // Project origin. Keep projectId, drafts and revision gated separately.
      occurrenceCanonicalState = exactRunCanonicalState;
    } else if (
      modernScope &&
      (row.academic_result_visible === true || modernReadable) &&
      !originPresent &&
      exactRunCanonicalState !== null &&
      (!workOriginAmbiguous ||
        exactRunCanonicalState.selectedResult !== null ||
        row.project_id === null)
    ) {
      // Modern lineage alone cannot override an explicit academic denial.
      // Keep independent readable-Project authority separate from this proof.
      occurrenceCanonicalState = exactRunCanonicalState;
    } else if (exactNotStarted) {
      occurrenceCanonicalState = {
        activityRunId: row.activity_run_id,
        workflowState: 'not_started',
        selectedResult: null,
        flags: [],
        learnerMessageCode: null,
      };
    } else if (
      modernScope &&
      (row.academic_result_visible === true || modernReadable) &&
      ((row.project_id === null && canonicalState?.workflowState === 'not_started') ||
        legacyAllowed) &&
      !originPresent &&
      canonicalState?.activityRunId === row.activity_run_id
    ) {
      occurrenceCanonicalState = canonicalState;
    }
    values.push({
      blockId: row.block_id,
      activityRunId: row.activity_run_id,
      classroomAssignmentId: row.classroom_assignment_id,
      requirement,
      learningActivityVersionId: row.learning_activity_version_id,
      ...(responseKind ? { activityKind: row.activity_kind as 'essay' | 'quiz' | 'file' } : {}),
      title: row.title,
      goal: responseKind
        ? (essay?.goal ?? null)
        : exact
          ? exact.goal
          : row.task_blocks?.present && row.task_blocks.blocks === null
            ? null
            : (row.goal ?? null),
      blocks: responseKind
        ? (essay?.blocks ?? null)
        : exact?.blocksSnapshotPresent
          ? exact.blocks
          : row.task_blocks?.present
            ? row.task_blocks.blocks
            : undefined,
      moduleKey: responseKind ? null : row.module_key,
      sampleImage:
        row.task_blocks?.present && row.task_blocks.blocks === null ? null : row.sample_image,
      projectId: responseKind
        ? null
        : (exact?.projectId ?? (legacyAllowed ? row.project_id : null)),
      submittedAt: responseKind
        ? (essay?.attempt?.submittedAt ?? null)
        : exact
          ? exact.submittedAt
          : !legacyAllowed || row.submitted_at === null
            ? null
            : isoDate(row.submitted_at),
      snapshotRevision: responseKind
        ? null
        : exact
          ? exact.snapshotRevision
          : !legacyAllowed || row.snapshot_revision === null
            ? null
            : Number(row.snapshot_revision),
      updatedAt: responseKind
        ? null
        : exact
          ? exact.updatedAt
          : !legacyAllowed || row.work_updated_at === null
            ? null
            : isoDate(row.work_updated_at),
      canonicalState: occurrenceCanonicalState,
      workOriginAmbiguous,
    });
    result.set(key, values);
  }
  return result;
}

// The authorized lesson list already includes material completion. Assignment
// projections can also belong to a material via an embedded activity (0171).
// Keep the full path for every mixed list and any ambiguous row.
function onlyReadingMaterials(rows: SeatCourseRunRow[]): boolean {
  return rows.every(
    (row) =>
      row.lesson_kind === 'material' &&
      row.classroom_assignment_id === null &&
      row.project_id === null &&
      row.modern_activity_run_id == null &&
      row.modern_provenance == null &&
      row.legacy_provenance == null &&
      Array.isArray(row.lesson_blocks) &&
      row.lesson_blocks.every(
        (block) => typeof block?.type === 'string' && block.type !== 'activity',
      ),
  );
}

function seatCourseRuns(
  rows: SeatCourseRunRow[],
  projections: CanonicalProjectionMap = new Map(),
  occurrenceRows: CourseActivityOccurrenceRow[] = [],
  origins?: OriginLearnerList,
  participationByRun: CourseParticipationMap = new Map(),
  courseProjectionsByRun: CourseRunProjectionMap = new Map(),
) {
  const activityOccurrences = courseActivityOccurrenceMap(
    occurrenceRows,
    projections,
    origins,
    participationByRun,
    courseProjectionsByRun,
  );
  const guardedLessonWork = new Set(
    occurrenceRows
      .filter(
        (row) =>
          row.shared_assignment === true ||
          origins?.courseHasOrigin(row.seat_id, row.activity_run_id, row.block_id),
      )
      .map((row) => `${row.run_id}:${row.lesson_id}:${row.classroom_assignment_id}`),
  );
  const runs: Array<{
    id: string;
    courseId: string;
    courseVersionId: string;
    versionNumber: number;
    classroomTitle: string;
    title: string;
    summary: string | null;
    dueAt: string | null;
    status: 'open' | 'closed';
    sections: Array<{
      id: string;
      title: string;
      summary: string | null;
      position: number;
      lessons: Array<{
        id: string;
        sourceLessonId: string;
        title: string;
        summary: string | null;
        content: string | null;
        blocks: Array<Record<string, unknown>>;
        kind: 'material' | 'assignment';
        estimatedMinutes: number | null;
        position: number;
        classroomAssignmentId: string | null;
        assignmentTitle: string | null;
        assignmentGoal: string | null;
        assignmentBrief: string | null;
        moduleKey: string | null;
        sampleImage: string | null;
        projectId: string | null;
        submittedAt: string | null;
        snapshotRevision: number | null;
        updatedAt: string | null;
        completedAt: string | null;
        canonicalState: CanonicalLearningSurfaceState | null;
        courseStartAllowed: boolean;
        legacySubmitAllowed: boolean;
        activityRunId: string | null;
        activityOccurrences: CourseActivityOccurrenceView[];
      }>;
    }>;
  }> = [];
  for (const row of rows) {
    const suppressLegacyWork =
      row.classroom_assignment_id !== null &&
      guardedLessonWork.has(`${row.run_id}:${row.lesson_id}:${row.classroom_assignment_id}`);
    const modernScope =
      row.modern_provenance?.modernCourseRun === true &&
      row.modern_provenance.activityRunId === row.modern_activity_run_id;
    const lessonOriginPresent =
      !!row.viewer_seat_id &&
      !!row.modern_activity_run_id &&
      origins?.courseLessonHasOrigin(row.viewer_seat_id, row.modern_activity_run_id) === true;
    const originWork =
      modernScope && row.viewer_seat_id && row.modern_activity_run_id
        ? origins?.courseLessonWork(row.viewer_seat_id, row.modern_activity_run_id)
        : null;
    const exact =
      originWork?.classroomAssignmentId === row.classroom_assignment_id ? originWork : null;
    const modernWorkReadable =
      !lessonOriginPresent && modernScope && row.modern_provenance?.projectReadable === true;
    const historicalWorkReadable =
      !lessonOriginPresent &&
      row.legacy_provenance?.legacyCourseLesson === true &&
      row.legacy_provenance.legacyProjectReadable === true;
    const lessonWorkReadable =
      !suppressLegacyWork &&
      row.lesson_kind === 'assignment' &&
      (exact !== null || modernWorkReadable || historicalWorkReadable);
    const projected = canonicalFor(
      projections,
      row.classroom_assignment_id,
      row.viewer_seat_id ?? undefined,
    );
    let run = runs.find((entry) => entry.id === row.run_id);
    if (!run) {
      run = {
        id: row.run_id,
        courseId: row.course_id,
        courseVersionId: row.course_version_id,
        versionNumber: Number(row.version_number),
        classroomTitle: row.classroom_title,
        title: row.run_title,
        summary: row.run_summary,
        dueAt: row.due_at === null ? null : isoDate(row.due_at),
        status: row.run_status,
        sections: [],
      };
      runs.push(run);
    }
    const sectionPosition = Number(row.section_position);
    let section = run.sections.find((entry) => entry.position === sectionPosition);
    if (!section) {
      section = {
        id: `${row.run_id}:section:${sectionPosition}`,
        title: row.section_title,
        summary: row.section_summary,
        position: sectionPosition,
        lessons: [],
      };
      run.sections.push(section);
    }
    section.lessons.push({
      id: row.lesson_id,
      sourceLessonId: row.source_lesson_id,
      title: row.lesson_title,
      summary: row.lesson_summary,
      content: row.lesson_content,
      blocks: row.lesson_blocks,
      kind: row.lesson_kind,
      estimatedMinutes: row.estimated_minutes === null ? null : Number(row.estimated_minutes),
      position: Number(row.lesson_position),
      classroomAssignmentId: row.classroom_assignment_id,
      activityRunId: modernScope ? (row.modern_activity_run_id ?? null) : null,
      assignmentTitle: row.assignment_title,
      assignmentGoal: exact?.goal ?? row.assignment_goal,
      assignmentBrief: exact?.brief ?? row.assignment_brief,
      moduleKey: row.module_key,
      sampleImage: row.sample_image,
      projectId: lessonWorkReadable ? (exact?.projectId ?? row.project_id) : null,
      submittedAt: !lessonWorkReadable
        ? null
        : exact
          ? exact.submittedAt
          : row.submitted_at === null
            ? null
            : isoDate(row.submitted_at),
      snapshotRevision: !lessonWorkReadable
        ? null
        : exact
          ? exact.snapshotRevision
          : row.snapshot_revision === null
            ? null
            : Number(row.snapshot_revision),
      updatedAt: !lessonWorkReadable
        ? null
        : exact
          ? exact.updatedAt
          : row.work_updated_at === null
            ? null
            : isoDate(row.work_updated_at),
      completedAt: row.completed_at === null ? null : isoDate(row.completed_at),
      canonicalState: suppressLegacyWork
        ? null
        : (exact?.canonicalState ??
          (historicalWorkReadable ||
          (!lessonOriginPresent &&
            modernScope &&
            ((row.project_id === null && projected?.workflowState === 'not_started') ||
              modernWorkReadable) &&
            projected?.activityRunId === row.modern_activity_run_id)
            ? projected
            : null)),
      courseStartAllowed:
        row.lesson_kind === 'assignment' &&
        !suppressLegacyWork &&
        !lessonOriginPresent &&
        row.project_id === null &&
        modernScope &&
        row.modern_provenance?.startAllowed === true,
      legacySubmitAllowed:
        historicalWorkReadable &&
        !suppressLegacyWork &&
        row.legacy_provenance?.submitAllowed === true,
      activityOccurrences: activityOccurrences.get(`${row.run_id}:${row.lesson_id}`) ?? [],
    });
  }
  return runs;
}

/** Build a learner-safe DTO. Answer keys are not selected by either SQL function. */
function seatQuizzes(rows: QuizForSeatRow[], projections: CanonicalProjectionMap = new Map()) {
  const quizzes: Array<{
    assignmentId: string;
    classroomTitle: string;
    quizVersionId: string;
    title: string;
    instructions: string | null;
    dueAt: string | null;
    status: 'open' | 'closed';
    attemptLimit: number;
    attemptsUsed: number;
    timeLimitMinutes: number | null;
    totalPoints: number;
    passThreshold: number;
    latestResult: { state: string; points: number | null; percentage: number | null } | null;
    canonicalState: CanonicalLearningSurfaceState | null;
    questions: Array<{
      versionId: string;
      type: string;
      promptBlocks: Array<Record<string, unknown>>;
      responseSchema: Record<string, unknown>;
      maxPoints: number;
      position: number;
    }>;
  }> = [];
  for (const row of rows) {
    let quiz = quizzes.find((entry) => entry.assignmentId === row.classroom_assignment_id);
    if (!quiz) {
      quiz = {
        assignmentId: row.classroom_assignment_id,
        classroomTitle: row.classroom_title,
        quizVersionId: row.quiz_version_id,
        title: row.quiz_title,
        instructions: row.quiz_instructions,
        dueAt: row.due_at === null ? null : isoDate(row.due_at),
        status: row.assignment_status,
        attemptLimit: Number(row.attempt_limit),
        attemptsUsed: Number(row.attempts_used),
        timeLimitMinutes: row.time_limit_minutes === null ? null : Number(row.time_limit_minutes),
        totalPoints: Number(row.total_points),
        passThreshold: Number(row.pass_threshold_basis_points) / 100,
        latestResult: row.latest_state
          ? {
              state: row.latest_state,
              points: row.latest_points === null ? null : Number(row.latest_points),
              percentage:
                row.latest_percentage_basis_points === null
                  ? null
                  : Number(row.latest_percentage_basis_points) / 100,
            }
          : null,
        canonicalState: canonicalFor(projections, row.classroom_assignment_id),
        questions: [],
      };
      quizzes.push(quiz);
    }
    quiz.questions.push({
      versionId: row.question_version_id,
      type: row.question_type,
      promptBlocks: row.prompt_blocks,
      responseSchema: row.response_schema,
      maxPoints: Number(row.question_max_points),
      position: Number(row.question_position),
    });
  }
  return quizzes;
}

function learningResults(
  rows: Array<Record<string, unknown>>,
  projections: CanonicalProjectionMap = new Map(),
) {
  return rows.map((row) => ({
    classroomTitle: String(row['classroom_title']),
    assignmentId: String(row['assignment_id']),
    assignmentTitle: String(row['assignment_title']),
    attemptNumber: Number(row['attempt_number']),
    state: String(row['state']),
    points: row['raw_points'] == null ? null : Number(row['raw_points']),
    maxPoints: row['max_points'] == null ? null : Number(row['max_points']),
    percentage:
      row['percentage_basis_points'] == null ? null : Number(row['percentage_basis_points']) / 100,
    displayGrade: row['display_grade'] == null ? null : String(row['display_grade']),
    outcome: String(row['outcome']),
    feedback: row['feedback'] ? String(row['feedback']) : null,
    publishedAt: isoDate(row['published_at'] as Date | string),
    canonicalState: canonicalFor(projections, String(row['assignment_id'])),
  }));
}

function studentPayload(row: StudentSessionRow) {
  return {
    authenticated: true as const,
    student: {
      seatId: row.seat_id,
      displayName: row.display_label,
      safeMode: row.safe_mode,
      // Null means nobody has chosen; the client draws one keyed by the seat.
      avatarKey: row.avatar_key,
    },
    classroom: {
      id: row.classroom_id,
      title: row.classroom_title,
      teacherDisplayName: row.teacher_display_name,
    },
    expiresAt:
      row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
  };
}

@Controller('api/class-join')
export class ClassroomJoinController {
  // Account-class join keeps its existing coarse pre-check. StudentSeat admission
  // below uses separate failure-only budgets and never checks them before a
  // correct Class Code / Student Code has had a chance to validate.
  private readonly accountJoinAttemptsByAddress = new FixedWindowRateLimiter({
    limit: ACCOUNT_JOIN_ATTEMPT_LIMIT,
    windowMs: ATTEMPT_WINDOW_MS,
    maxKeys: 5_000,
  });
  private readonly invalidResolveBySource = new FixedWindowRateLimiter({
    limit: INVALID_RESOLVE_PER_SOURCE_LIMIT,
    windowMs: ATTEMPT_WINDOW_MS,
    maxKeys: 5_000,
  });
  private readonly invalidStudentByCandidateClass = new FixedWindowRateLimiter({
    limit: INVALID_STUDENT_CANDIDATE_PER_CLASS_LIMIT,
    windowMs: ATTEMPT_WINDOW_MS,
    maxKeys: 20_000,
  });
  private readonly invalidStudentBySourceClass = new FixedWindowRateLimiter({
    limit: INVALID_STUDENT_SOURCE_CLASS_LIMIT,
    windowMs: ATTEMPT_WINDOW_MS,
    maxKeys: 10_000,
  });
  private readonly invalidStudentBySource = new FixedWindowRateLimiter({
    limit: INVALID_STUDENT_SOURCE_TOTAL_LIMIT,
    windowMs: ATTEMPT_WINDOW_MS,
    maxKeys: 5_000,
  });

  constructor(
    @Inject(TOKENS.pool) private readonly pool: pg.Pool | null,
    // Взрослый входит в класс своим аккаунтом, а не выданным логином, поэтому
    // здесь нужна и обычная сессия тоже.
    @Inject(TOKENS.activeContextUseCase) private readonly activeContext: ActiveContextUseCase,
    @Optional()
    @Inject(TOKENS.productAnalytics)
    private readonly analytics?: ProductAnalyticsService,
  ) {}

  private requirePool(): pg.Pool {
    if (!this.pool) {
      throw new HttpException(error('database_unavailable', 'database is not configured'), 503);
    }
    return this.pool;
  }

  private canonical(): LearningCanonicalProjectionService {
    return new LearningCanonicalProjectionService(this.requirePool());
  }

  private studentCodeProtection(): StudentCodeProtectionConfig | null {
    try {
      return loadStudentCodeProtectionConfig();
    } catch (failure) {
      if (failure instanceof StudentCodeProtectionConfigError) {
        throw new HttpException(
          error('credential_storage_unavailable', 'Хранилище кодов учеников временно недоступно.'),
          503,
        );
      }
      throw failure;
    }
  }

  private enforceRateLimit(limiter: FixedWindowRateLimiter, key: string): void {
    const decision = limiter.consume(key);
    if (!decision.allowed) {
      throw new HttpException(
        {
          error: {
            code: 'too_many_attempts',
            message: 'Слишком много попыток. Подождите несколько минут.',
            retryAfterSeconds: decision.retryAfterSeconds,
          },
        },
        429,
      );
    }
  }

  private recordFailedAdmission(
    request: FastifyRequest,
    reply: FastifyReply,
    credentialCheck: 'class_not_found' | 'student_rejected',
    buckets: ReadonlyArray<{
      limiter: FixedWindowRateLimiter;
      key: string;
      budget: AdmissionDiagnostics['blockedBudgets'][number];
    }>,
  ): void {
    let retryAfterSeconds = 0;
    const blockedBudgets: AdmissionDiagnostics['blockedBudgets'][number][] = [];
    for (const bucket of buckets) {
      const decision = bucket.limiter.consume(bucket.key);
      if (!decision.allowed) {
        blockedBudgets.push(bucket.budget);
        retryAfterSeconds = Math.max(retryAfterSeconds, decision.retryAfterSeconds);
      }
    }
    requestAdmissionDiagnostics.set(request, {
      credentialCheck,
      blockedBudgets,
      limiterPhase: 'after_failed_validation',
    });
    if (retryAfterSeconds === 0) return;

    reply.header('Retry-After', String(retryAfterSeconds));
    throw new HttpException(
      {
        error: {
          code: 'too_many_attempts',
          message: 'Слишком много неверных попыток. Подождите несколько минут.',
          retryAfterSeconds,
        },
      },
      429,
    );
  }

  private checkAccountJoinRateLimit(request: FastifyRequest): void {
    this.enforceRateLimit(this.accountJoinAttemptsByAddress, clientAddress(request));
  }

  private codeFromBody(rawBody: unknown): string {
    const shape = checkBodyShape(rawBody, ['code']);
    const code = shape.ok ? shape.body['code'] : null;
    if (!shape.ok || typeof code !== 'string' || normalizeClassroomCode(code).length !== 9) {
      throw new HttpException(error('validation_error', 'Введите код класса из 9 символов.'), 400);
    }
    return formatClassroomCode(code);
  }

  @Post('resolve')
  @HttpCode(200)
  async resolve(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() rawBody: unknown,
  ) {
    const code = this.codeFromBody(rawBody);
    const result = await this.requirePool().query(
      `SELECT tenant_id, classroom_id, classroom_title, teacher_display_name, safe_mode_default
         FROM classroom_public_resolve_join_code($1)`,
      [classroomCodeHash(code)],
    );
    const row = result.rows[0];
    if (!row) {
      this.recordFailedAdmission(request, reply, 'class_not_found', [
        {
          limiter: this.invalidResolveBySource,
          key: clientAddress(request),
          budget: 'class_lookup_source',
        },
      ]);
      throw new HttpException(
        error('class_not_found', 'Не удалось найти класс. Проверьте код у педагога.'),
        404,
      );
    }
    return {
      classroom: {
        id: row.classroom_id as string,
        title: row.classroom_title as string,
        teacherDisplayName: row.teacher_display_name as string,
        safeMode: row.safe_mode_default === true,
      },
    };
  }

  @Post('studentseat')
  @HttpCode(200)
  async signIn(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() rawBody: unknown,
  ) {
    try {
      return await this.signInDecision(request, reply, rawBody);
    } catch (failure) {
      const status = failure instanceof HttpException ? failure.getStatus() : 500;
      this.analytics?.enqueueEvent({
        actor: { kind: 'anonymous' },
        eventType: 'auth.class_join',
        outcome: status === 403 || status === 429 ? 'blocked' : 'failed',
        authMethod: 'class_code',
        ...clientConnection(request),
        userAgent: request.headers['user-agent'],
        receivedAt: requestReceivedAt(request),
      });
      throw failure;
    }
  }

  private async signInDecision(request: FastifyRequest, reply: FastifyReply, rawBody: unknown) {
    const shape = checkBodyShape(rawBody, ['code', 'studentCode']);
    const code = shape.ok ? shape.body['code'] : null;
    const rawStudentCode = shape.ok ? shape.body['studentCode'] : null;
    const studentCode = typeof rawStudentCode === 'string' ? rawStudentCode.trim() : '';
    if (
      !shape.ok ||
      typeof code !== 'string' ||
      normalizeClassroomCode(code).length !== 9 ||
      !STUDENT_CODE_PATTERN.test(studentCode)
    ) {
      throw new HttpException(
        error(
          'validation_error',
          'Введите код класса и код ученика из 4–10 латинских букв или цифр.',
        ),
        400,
      );
    }
    const classCodeHashValue = classroomCodeHash(code);
    const source = clientAddress(request);
    const classLookup = await this.requirePool().query(
      `SELECT tenant_id,classroom_id FROM classroom_public_resolve_join_code($1)`,
      [classCodeHashValue],
    );
    const classRow = classLookup.rows[0] as
      { tenant_id?: string; classroom_id?: string } | undefined;
    const tenantId = classRow?.tenant_id;
    const classroomId = classRow?.classroom_id;

    if (!tenantId || !classroomId) {
      this.recordFailedAdmission(request, reply, 'class_not_found', [
        { limiter: this.invalidResolveBySource, key: source, budget: 'class_lookup_source' },
      ]);
      throw new HttpException(
        error('invalid_class_credentials', 'Код класса или код ученика не подошёл.'),
        401,
      );
    }

    const protection = this.studentCodeProtection();
    const lookupCandidates = protection
      ? studentCodeLookupCandidates(protection, tenantId, classroomId, studentCode)
      : [];
    const exactCandidateKey = protection
      ? `${classroomId}:${lookupCandidates[0]!.digest}`
      : `${classroomId}:${hashSessionToken(studentCode)}`;

    const token = createSessionToken();
    let row: StudentSessionRow | undefined;

    if (protection) {
      const protectedSession = await this.requirePool().query(
        `SELECT result_code,${SEAT_SESSION_COLUMNS}
           FROM classroom_student_seat_sign_in_protected($1,$2::jsonb,$3,$4,$5)`,
        [
          classCodeHashValue,
          JSON.stringify(lookupCandidates),
          hashSessionToken(studentCode),
          hashSessionToken(token),
          STUDENT_SESSION_HOURS,
        ],
      );
      const protectedRow = protectedSession.rows[0] as
        (Partial<StudentSessionRow> & { result_code?: string }) | undefined;
      if (protectedRow?.result_code === 'credential_storage_unavailable') {
        throw new HttpException(
          error('credential_storage_unavailable', 'Хранилище кодов учеников временно недоступно.'),
          503,
        );
      }
      if (protectedRow?.result_code === 'invalid_request') {
        throw new HttpException(
          error('credential_storage_unavailable', 'Хранилище кодов учеников временно недоступно.'),
          503,
        );
      }
      if (protectedRow?.result_code === 'ok' && protectedRow.seat_id) {
        row = protectedRow as StudentSessionRow;
      }
    }

    if (!row && protection?.mode === 'compat') {
      const legacySession = await this.requirePool().query(
        `SELECT ${SEAT_SESSION_COLUMNS}
           FROM classroom_student_seat_sign_in_legacy_only($1,$2,$3,$4,$5)`,
        [
          classCodeHashValue,
          studentCode,
          hashSessionToken(studentCode),
          hashSessionToken(token),
          STUDENT_SESSION_HOURS,
        ],
      );
      row = legacySession.rows[0] as StudentSessionRow | undefined;
    } else if (!row && !protection) {
      const legacySession = await this.requirePool().query(
        `SELECT ${SEAT_SESSION_COLUMNS} FROM classroom_student_seat_sign_in($1,$2,$3,$4,$5)`,
        [
          classCodeHashValue,
          studentCode,
          hashSessionToken(studentCode),
          hashSessionToken(token),
          STUDENT_SESSION_HOURS,
        ],
      );
      row = legacySession.rows[0] as StudentSessionRow | undefined;
    }

    if (!row) {
      this.recordFailedAdmission(request, reply, 'student_rejected', [
        {
          limiter: this.invalidStudentByCandidateClass,
          key: exactCandidateKey,
          budget: 'candidate_class',
        },
        {
          limiter: this.invalidStudentBySourceClass,
          key: `${source}:${classroomId}`,
          budget: 'source_class',
        },
        { limiter: this.invalidStudentBySource, key: source, budget: 'source_total' },
      ]);
      throw new HttpException(
        error('invalid_class_credentials', 'Код класса или код ученика не подошёл.'),
        401,
      );
    }
    requestAdmissionDiagnostics.set(request, {
      credentialCheck: 'student_accepted',
      blockedBudgets: [],
      limiterPhase: 'not_applied',
    });
    reply.setCookie(STUDENT_SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: process.env['NODE_ENV'] === 'production',
      maxAge: STUDENT_SESSION_HOURS * 60 * 60,
    });
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    reply.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
    this.analytics?.enqueueSeatActivity({
      seatId: row.seat_id,
      classId: row.classroom_id,
      signedIn: true,
      ...clientConnection(request),
      userAgent: request.headers['user-agent'],
      receivedAt: requestReceivedAt(request),
    });
    return studentPayload(row);
  }

  @Get('me')
  async me(@Req() request: FastifyRequest) {
    const token = request.cookies[STUDENT_SESSION_COOKIE];
    if (!token) return { authenticated: false as const };
    const result = await this.requirePool().query(
      `SELECT ${SEAT_SESSION_COLUMNS} FROM classroom_student_session_context($1)`,
      [hashSessionToken(token)],
    );
    const row = result.rows[0] as StudentSessionRow | undefined;
    return row ? studentPayload(row) : { authenticated: false as const };
  }

  /** The seat behind the current session, or 401. */
  private async currentSeat(
    request: FastifyRequest,
    purpose?: 'course',
  ): Promise<StudentSessionRow> {
    const token = request.cookies[STUDENT_SESSION_COOKIE];
    if (!token) throw new HttpException(error('unauthorized', 'no active seat session'), 401);
    const result = await this.requirePool().query(
      `SELECT ${SEAT_SESSION_COLUMNS} FROM classroom_student_session_context($1)`,
      [hashSessionToken(token)],
    );
    const row = result.rows[0] as StudentSessionRow | undefined;
    if (!row) throw new HttpException(error('unauthorized', 'no active seat session'), 401);
    // Admission can reuse a verified course read before the first write behind
    // a school's shared address. Every request still resolves the active seat.
    if (purpose === 'course') noteAuthoritativeMutationSession(request, 'seat-legacy', token);
    return row;
  }

  /**
   * A learner choosing their own picture.
   *
   * Their teacher can change it too, from the register; both write the same
   * field. What a seat cannot do is upload an image — the choice is from the
   * set the product ships with, which is why this takes a name and not a file.
   */
  @Put('me/avatar')
  async setAvatar(@Req() request: FastifyRequest, @Body() rawBody: unknown) {
    const row = await this.currentSeat(request);
    const shape = checkBodyShape(rawBody, ['avatarKey']);
    const avatarKey = shape.ok ? (shape.body['avatarKey'] ?? null) : null;
    if (!shape.ok || !isSeatAvatarKey(avatarKey)) {
      throw new HttpException(error('validation_error', 'Неизвестный аватар.'), 400);
    }
    await this.requirePool().query(`SELECT classroom_seat_avatar_set($1, $2)`, [
      row.seat_id,
      avatarKey,
    ]);
    return studentPayload({ ...row, avatar_key: avatarKey });
  }

  /**
   * What has been set for this learner, and where they are with it.
   *
   * Answered from the seat session alone: a learner never names their own seat
   * to the server, so there is nothing to tamper with.
   */
  /**
   * How much work is still owed. One small number, asked on every page load, so
   * the class in a learner's navigation can carry a dot with a count — the way
   * anything with unread items does.
   */
  @Get('me/assignment-counts')
  async assignmentCounts(@Req() request: FastifyRequest) {
    const seat = await this.currentSeat(request);
    const result = await this.requirePool().query(
      `SELECT open_count, unfinished_count FROM classroom_seat_assignment_counts($1)`,
      [seat.seat_id],
    );
    const row = result.rows[0] as { open_count: number; unfinished_count: number } | undefined;
    return { open: Number(row?.open_count ?? 0), unfinished: Number(row?.unfinished_count ?? 0) };
  }

  /**
   * Занять место в классе, будучи собой.
   *
   * Взрослый, студент или коллега-преподаватель уже вошёл в продукт под своим
   * аккаунтом — второй вход по выданному логину ему не нужен, как не нужна и
   * вторая полка работ. Он вводит тот же код класса, что и дети, и получает то
   * же место: задания, сдача, значки и отклики работают дальше без изменений.
   */
  @Post('account')
  @HttpCode(200)
  async joinAsAccount(@Req() request: FastifyRequest, @Body() rawBody: unknown) {
    this.checkAccountJoinRateLimit(request);
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new HttpException(error('unauthorized', 'Сначала войдите в аккаунт.'), 401);
    const code = this.codeFromBody(rawBody);
    const result = await this.requirePool().query(
      `SELECT request_id,seat_id,classroom_id,classroom_title,status
         FROM classroom_account_request_join($1,$2)`,
      [context.accountId, classroomCodeHash(code)],
    );
    const row = result.rows[0] as
      | {
          seat_id: string;
          classroom_id: string;
          classroom_title: string;
          request_id: string | null;
          status: 'active' | 'pending';
        }
      | undefined;
    if (!row) {
      throw new HttpException(
        error(
          'class_not_found',
          'Не удалось войти в класс. Проверьте код — и учтите, что преподаватель класса не может быть в нём учеником.',
        ),
        404,
      );
    }
    return {
      classroom: { id: row.classroom_id, title: row.classroom_title },
      seatId: row.seat_id,
      alreadyMember: row.status === 'active',
      requestId: row.request_id,
      status: row.status,
    };
  }

  @Get('account/requests')
  async ownJoinRequests(@Req() request: FastifyRequest) {
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new HttpException(error('unauthorized', 'Войдите в аккаунт.'), 401);
    return {
      items: (
        await this.requirePool().query(
          'SELECT * FROM classroom_account_join_requests_for_actor($1,NULL)',
          [context.accountId],
        )
      ).rows,
    };
  }

  @Get('requests/:classroomId')
  async joinRequests(@Req() request: FastifyRequest, @Param('classroomId') classroomId: string) {
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new HttpException(error('unauthorized', 'Войдите в аккаунт.'), 401);
    if (!UUID_PATTERN.test(classroomId))
      throw new HttpException(error('validation_error', 'Некорректный класс.'), 400);
    return {
      items: (
        await this.requirePool().query(
          'SELECT * FROM classroom_account_join_requests_for_actor($1,$2)',
          [context.accountId, classroomId],
        )
      ).rows,
    };
  }

  @Post('requests/:classroomId/:requestId/decision')
  async decideJoin(
    @Req() request: FastifyRequest,
    @Param('classroomId') classroomId: string,
    @Param('requestId') requestId: string,
    @Body() rawBody: unknown,
  ) {
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new HttpException(error('unauthorized', 'Войдите в аккаунт.'), 401);
    const shape = checkBodyShape(rawBody, ['decision', 'reason']);
    if (!UUID_PATTERN.test(classroomId) || !UUID_PATTERN.test(requestId) || !shape.ok)
      throw new HttpException(error('validation_error', 'Некорректная заявка.'), 400);
    const reason = shape.body['reason'];
    if (
      reason !== undefined &&
      reason !== null &&
      (typeof reason !== 'string' ||
        reason.length > 500 ||
        [...reason].some((char) => {
          const code = char.charCodeAt(0);
          return (
            char === '<' ||
            char === '>' ||
            code === 127 ||
            (code < 32 && ![9, 10, 13].includes(code))
          );
        }))
    )
      throw new HttpException(
        error('validation_error', 'Ответ: до 500 символов обычного текста.'),
        400,
      );
    const result = await this.requirePool().query(
      'SELECT classroom_account_join_decide($1,$2,$3,$4,$5,$6) AS code',
      [
        context.accountId,
        context.principalId,
        classroomId,
        requestId,
        shape.body['decision'],
        typeof reason === 'string' ? reason.trim() || null : null,
      ],
    );
    if (result.rows[0]?.['code'] !== 'ok')
      throw new HttpException(
        error(String(result.rows[0]?.['code']), 'Решение не сохранено. Обновите заявки.'),
        409,
      );
    return { ok: true };
  }

  /** Классы, в которых этот аккаунт учится. */
  @Get('account/classes')
  async accountClasses(@Req() request: FastifyRequest) {
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new HttpException(error('unauthorized', 'no active session'), 401);
    const result = await this.requirePool().query(
      `SELECT seat_id, classroom_id, classroom_title, teacher_display_name,
              open_count, unfinished_count, safe_mode
         FROM classroom_account_seats($1)`,
      [context.accountId],
    );
    return {
      items: (
        result.rows as Array<{
          seat_id: string;
          classroom_id: string;
          classroom_title: string;
          teacher_display_name: string;
          open_count: number | string;
          unfinished_count: number | string;
          safe_mode: boolean;
        }>
      ).map((row) => ({
        seatId: row.seat_id,
        classroomId: row.classroom_id,
        classroomTitle: row.classroom_title,
        teacherDisplayName: row.teacher_display_name,
        safeMode: row.safe_mode,
        openCount: Number(row.open_count ?? 0),
        unfinishedCount: Number(row.unfinished_count ?? 0),
      })),
    };
  }

  /** Задания по всем классам, где этот аккаунт учится. */
  @Get('account/assignments')
  async accountAssignments(@Req() request: FastifyRequest) {
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new HttpException(error('unauthorized', 'no active session'), 401);
    const [result, learnerSnapshot, visibility, origins] = await Promise.all([
      this.requirePool().query(
        `SELECT id, seat_id, classroom_title, title, brief, goal, module_key,
              due_at, status, sample_image, project_id, submitted_at,
              snapshot_revision, updated_at,
              learning_quiz_assignment_kind($2,id) AS activity_kind,
              learning_file_assignment_view($2,id) AS file_assignment,
              learning_essay_assignment_view($2,id) AS essay_assignment,
              learning_legacy_direct_provenance($2,seat_id,id,project_id)
                AS legacy_provenance,
              learning_activity_blocks_for_seat(seat_id,id) AS task_blocks
         FROM classroom_assignments_for_account($1)`,
        [context.accountId, context.principalId],
      ),
      this.canonical().forAccountCourseRuns(context.accountId),
      this.requirePool().query(
        `SELECT seat_id,classroom_assignment_id,visible
           FROM learning_direct_assignment_visibility_for_account($1)`,
        [context.accountId],
      ),
      readOriginLearnerList(this.requirePool(), null, context.accountId),
    ]);
    const canonicalVisibility = new Map(
      visibility.rows.map((row) => [
        `${String(row['seat_id'])}:${String(row['classroom_assignment_id'])}`,
        row['visible'] === true,
      ]),
    );
    return {
      items: (
        result.rows as Array<AssignmentForSeatRow & { classroom_title: string; seat_id: string }>
      )
        .filter((row) => {
          const value = canonicalVisibility.get(`${row.seat_id}:${row.id}`);
          return value === undefined || value;
        })
        .filter(isUnambiguousAssignment)
        .map((row) => {
          const response = row.file_assignment ?? row.essay_assignment;
          const responseRunId = response?.activityRunId;
          const ambiguous = origins.directAmbiguous(row.seat_id, row.id);
          const exact = responseRunId || ambiguous ? null : origins.directWork(row.seat_id, row.id);
          const legacyAllowed =
            !responseRunId && !ambiguous && !origins.directHasOrigin(row.seat_id, row.id);
          const legacyProjectReadable =
            legacyAllowed && row.legacy_provenance?.legacyProjectReadable === true;
          const projected = responseRunId
            ? (learnerSnapshot.courseProjectionsByRun.get(
                canonicalCourseParticipationKey(row.seat_id, responseRunId),
              )?.surface ?? null)
            : (exact?.canonicalState ??
              (legacyProjectReadable
                ? canonicalFor(learnerSnapshot.projections, row.id, row.seat_id)
                : null));
          return {
            id: row.id,
            title: row.title,
            brief: exact
              ? exact.brief
              : row.task_blocks?.present && row.task_blocks.blocks === null
                ? null
                : row.brief,
            goal: exact
              ? exact.goal
              : row.task_blocks?.present && row.task_blocks.blocks === null
                ? null
                : row.goal,
            blocks: exact?.blocksSnapshotPresent ? exact.blocks : directAssignmentBlocks(row),
            ...(responseRunId
              ? {
                  activityKind: row.file_assignment ? ('file' as const) : ('essay' as const),
                  ...(row.essay_assignment?.activityVersionId
                    ? { activityVersionId: row.essay_assignment.activityVersionId }
                    : {}),
                }
              : row.activity_kind
                ? { activityKind: row.activity_kind }
                : {}),
            moduleKey: row.module_key,
            dueAt:
              projected?.effectiveDueAt === undefined
                ? row.due_at
                  ? isoDate(row.due_at)
                  : null
                : projected.effectiveDueAt,
            status: row.status,
            sampleImage:
              row.task_blocks?.present && row.task_blocks.blocks === null ? null : row.sample_image,
            activityRunId: responseRunId ?? origins.directRunId(row.seat_id, row.id),
            legacyStartAllowed: false,
            legacySubmitAllowed:
              legacyAllowed &&
              row.legacy_provenance?.legacyDirect === true &&
              row.legacy_provenance.submitAllowed === true,
            projectId: exact?.projectId ?? (legacyProjectReadable ? row.project_id : null),
            submittedAt: responseRunId
              ? (response?.submittedAt ?? null)
              : exact
                ? exact.submittedAt
                : !legacyProjectReadable
                  ? null
                  : row.submitted_at
                    ? isoDate(row.submitted_at)
                    : null,
            snapshotRevision: exact
              ? exact.snapshotRevision
              : !legacyProjectReadable
                ? null
                : row.snapshot_revision === null
                  ? null
                  : Number(row.snapshot_revision),
            updatedAt: exact
              ? exact.updatedAt
              : !legacyProjectReadable
                ? null
                : row.updated_at
                  ? isoDate(row.updated_at)
                  : null,
            classroomTitle: row.classroom_title,
            canonicalState: projected,
          };
        }),
    };
  }

  /** Tests across every class attended by the signed-in account. */
  @Get('account/quizzes')
  async accountQuizzes(@Req() request: FastifyRequest) {
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new HttpException(error('unauthorized', 'no active session'), 401);
    const [result, projections] = await Promise.all([
      this.requirePool().query(`SELECT * FROM quiz_assignments_for_account($1)`, [
        context.accountId,
      ]),
      this.canonical().forAccount(context.accountId),
    ]);
    return { items: seatQuizzes(result.rows as QuizForSeatRow[], projections) };
  }

  @Get('account/results')
  async accountResults(@Req() request: FastifyRequest) {
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new HttpException(error('unauthorized', 'no active session'), 401);
    const [result, projections] = await Promise.all([
      this.requirePool().query(`SELECT * FROM learning_results_for_account($1)`, [
        context.accountId,
      ]),
      this.canonical().forAccount(context.accountId),
    ]);
    return { items: learningResults(result.rows as Array<Record<string, unknown>>, projections) };
  }

  private async courseAccount(request: FastifyRequest) {
    const token = request.cookies[SESSION_COOKIE];
    const context = await this.activeContext.resolve(token);
    if (!context) throw new HttpException(error('unauthorized', 'no active session'), 401);
    noteAuthoritativeMutationSession(request, 'account', token);
    return context;
  }

  /** Published course runs across every class this signed-in account attends. */
  @Get('account/course-runs')
  async accountCourseRuns(@Req() request: FastifyRequest) {
    const context = await this.courseAccount(request);
    const { rows } = await this.requirePool().query<SeatCourseRunRow>(
      ACCOUNT_COURSE_LESSON_LIST_SQL,
      [context.accountId, context.principalId],
    );
    if (onlyReadingMaterials(rows)) return { items: seatCourseRuns(rows) };
    const [canonicalSnapshot, occurrences, origins] = await Promise.all([
      this.canonical().forAccountCourseRuns(context.accountId),
      this.requirePool().query(
        // The viewer check enumerates accessible occurrences. Run it once per
        // occurrence and reuse that result for the answer and the returned kind.
        `WITH visible_occurrences AS MATERIALIZED (
           SELECT occurrence.*, learning_course_activity_kind_for_viewer($2,occurrence.activity_run_id) AS activity_kind
             FROM classroom_course_activity_occurrences_for_account($1) occurrence
         )
         SELECT occurrence.*,
                CASE WHEN occurrence.activity_kind='essay'
                  THEN learning_essay_attempt_read($2,occurrence.activity_run_id)
                  WHEN occurrence.activity_kind='quiz' THEN learning_quiz_run_read($2,occurrence.activity_run_id)
                  WHEN occurrence.activity_kind='file' THEN learning_file_attempt_read($2,occurrence.activity_run_id)
                  ELSE NULL END AS essay_context,
                learning_course_activity_assignment_is_shared(occurrence.classroom_assignment_id) AS shared_assignment,
                learning_course_academic_result_visible(
                  $2, occurrence.seat_id, occurrence.activity_run_id
                ) AS academic_result_visible,
                learning_activity_blocks_for_seat(occurrence.seat_id,occurrence.classroom_assignment_id,occurrence.activity_run_id) AS task_blocks,
                learning_course_activity_sample_url_for_viewer(
                  occurrence.activity_run_id, $1, NULL
                ) AS sample_image,
                learning_course_modern_provenance(
                  $2,occurrence.seat_id,occurrence.activity_run_id,occurrence.project_id
                ) AS modern_provenance,
                learning_course_occurrence_not_started_visible(
                  $2,occurrence.seat_id,occurrence.activity_run_id
                ) AS not_started_visible
           FROM visible_occurrences occurrence`,
        [context.accountId, context.principalId],
      ),
      readOriginLearnerList(this.requirePool(), null, context.accountId),
    ]);
    return {
      items: seatCourseRuns(
        rows,
        canonicalSnapshot.projections,
        occurrences.rows as CourseActivityOccurrenceRow[],
        origins,
        canonicalSnapshot.participationByRun,
        canonicalSnapshot.courseProjectionsByRun,
      ),
    };
  }

  private async helpActor(request: FastifyRequest, scope: string) {
    if (scope === 'me') return { seatId: (await this.currentSeat(request, 'course')).seat_id };
    if (scope !== 'account')
      throw new HttpException(error('unauthorized', 'no active session'), 401);
    return { accountId: (await this.courseAccount(request)).accountId };
  }

  @Get(':scope(account|me)/course-runs/:runId/lessons/:lessonId/help')
  async getLessonHelp(
    @Req() request: FastifyRequest,
    @Param('scope') scope: string,
    @Param('runId') runId: string,
    @Param('lessonId') lessonId: string,
  ) {
    return lessonHelp(this.requirePool(), await this.helpActor(request, scope), runId, lessonId, {
      read: true,
    });
  }

  @Put(':scope(account|me)/course-runs/:runId/lessons/:lessonId/help')
  async setLessonHelp(
    @Req() request: FastifyRequest,
    @Param('scope') scope: string,
    @Param('runId') runId: string,
    @Param('lessonId') lessonId: string,
    @Body() body: unknown,
  ) {
    return lessonHelp(this.requirePool(), await this.helpActor(request, scope), runId, lessonId, {
      body,
    });
  }

  @Post('account/course-runs/:runId/lessons/:lessonId/study')
  @HttpCode(200)
  async accountStudy(
    @Req() request: FastifyRequest,
    @Param('runId') runId: string,
    @Param('lessonId') lessonId: string,
    @Body() body: unknown,
  ) {
    const context = await this.courseAccount(request);
    return recordStudy(this.requirePool(), { accountId: context.accountId }, runId, lessonId, body);
  }

  @Post('me/course-runs/:runId/lessons/:lessonId/study')
  @HttpCode(200)
  async seatStudy(
    @Req() request: FastifyRequest,
    @Param('runId') runId: string,
    @Param('lessonId') lessonId: string,
    @Body() body: unknown,
  ) {
    const seat = await this.currentSeat(request, 'course');
    return recordStudy(this.requirePool(), { seatId: seat.seat_id }, runId, lessonId, body);
  }

  @Post('account/course-runs/:runId/lessons/:lessonId/progress')
  @HttpCode(200)
  async setAccountCourseLessonProgress(
    @Req() request: FastifyRequest,
    @Param('runId') runId: string,
    @Param('lessonId') lessonId: string,
    @Body() rawBody: unknown,
  ) {
    const shape = checkBodyShape(rawBody, ['completed']);
    const completed = shape.ok ? shape.body['completed'] : null;
    if (
      !UUID_PATTERN.test(runId) ||
      !UUID_PATTERN.test(lessonId) ||
      typeof completed !== 'boolean'
    ) {
      throw new HttpException(error('validation_error', 'completed must be boolean'), 400);
    }
    const context = await this.courseAccount(request);
    const result = await this.requirePool().query(
      `SELECT result_code, completed_at
         FROM classroom_course_material_progress_set_for_account($1, $2, $3, $4)`,
      [context.accountId, runId, lessonId, completed],
    );
    const row = result.rows[0] as
      | { result_code: 'ok' | 'lesson_not_found' | 'course_closed'; completed_at: Date | null }
      | undefined;
    if (!row || row.result_code === 'lesson_not_found') {
      throw new HttpException(error('course_lesson_not_found', 'Урок недоступен.'), 404);
    }
    if (row.result_code === 'course_closed') {
      throw new HttpException(error('course_closed', 'Курс уже закрыт.'), 409);
    }
    return { completedAt: row.completed_at ? isoDate(row.completed_at) : null };
  }

  @Get('me/assignments')
  async assignments(@Req() request: FastifyRequest) {
    const seat = await this.currentSeat(request);
    const [result, learnerSnapshot, visibility, origins] = await Promise.all([
      this.requirePool().query(
        `SELECT id, title, brief, goal, module_key, due_at, status, sample_image, project_id,
              submitted_at, snapshot_revision, updated_at,
              learning_quiz_assignment_kind(principal_for_seat($1),id) AS activity_kind,
              learning_file_assignment_view(principal_for_seat($1),id) AS file_assignment,
              learning_essay_assignment_view(principal_for_seat($1),id) AS essay_assignment,
              learning_legacy_direct_provenance(principal_for_seat($1),$1,id,project_id)
                AS legacy_provenance,
              learning_activity_blocks_for_seat($1,id) AS task_blocks
         FROM classroom_assignments_for_seat($1)`,
        [seat.seat_id],
      ),
      this.canonical().forSeatCourseRuns(seat.seat_id),
      this.requirePool().query(
        `SELECT classroom_assignment_id,visible
           FROM learning_direct_assignment_visibility_for_seat($1)`,
        [seat.seat_id],
      ),
      readOriginLearnerList(this.requirePool(), seat.seat_id, null),
    ]);
    const canonicalVisibility = new Map(
      visibility.rows.map((row) => [
        String(row['classroom_assignment_id']),
        row['visible'] === true,
      ]),
    );
    return {
      items: (result.rows as AssignmentForSeatRow[])
        .filter((row) => canonicalVisibility.get(row.id) !== false)
        .filter(isUnambiguousAssignment)
        .map((row) => {
          const response = row.file_assignment ?? row.essay_assignment;
          const responseRunId = response?.activityRunId;
          const ambiguous = origins.directAmbiguous(seat.seat_id, row.id);
          const exact =
            responseRunId || ambiguous ? null : origins.directWork(seat.seat_id, row.id);
          const legacyAllowed =
            !responseRunId && !ambiguous && !origins.directHasOrigin(seat.seat_id, row.id);
          const legacyProjectReadable =
            legacyAllowed && row.legacy_provenance?.legacyProjectReadable === true;
          const projected = responseRunId
            ? (learnerSnapshot.courseProjectionsByRun.get(
                canonicalCourseParticipationKey(seat.seat_id, responseRunId),
              )?.surface ?? null)
            : (exact?.canonicalState ??
              (legacyProjectReadable
                ? canonicalFor(learnerSnapshot.projections, row.id, seat.seat_id)
                : null));
          return {
            id: row.id,
            title: row.title,
            brief: exact
              ? exact.brief
              : row.task_blocks?.present && row.task_blocks.blocks === null
                ? null
                : row.brief,
            goal: exact
              ? exact.goal
              : row.task_blocks?.present && row.task_blocks.blocks === null
                ? null
                : row.goal,
            blocks: exact?.blocksSnapshotPresent ? exact.blocks : directAssignmentBlocks(row),
            ...(responseRunId
              ? {
                  activityKind: row.file_assignment ? ('file' as const) : ('essay' as const),
                  ...(row.essay_assignment?.activityVersionId
                    ? { activityVersionId: row.essay_assignment.activityVersionId }
                    : {}),
                }
              : row.activity_kind
                ? { activityKind: row.activity_kind }
                : {}),
            moduleKey: row.module_key,
            dueAt:
              projected?.effectiveDueAt === undefined
                ? row.due_at
                  ? isoDate(row.due_at)
                  : null
                : projected.effectiveDueAt,
            status: row.status,
            sampleImage:
              row.task_blocks?.present && row.task_blocks.blocks === null ? null : row.sample_image,
            activityRunId: responseRunId ?? origins.directRunId(seat.seat_id, row.id),
            legacyStartAllowed: false,
            legacySubmitAllowed:
              legacyAllowed &&
              row.legacy_provenance?.legacyDirect === true &&
              row.legacy_provenance.submitAllowed === true,
            projectId: exact?.projectId ?? (legacyProjectReadable ? row.project_id : null),
            submittedAt: responseRunId
              ? (response?.submittedAt ?? null)
              : exact
                ? exact.submittedAt
                : !legacyProjectReadable
                  ? null
                  : row.submitted_at
                    ? isoDate(row.submitted_at)
                    : null,
            snapshotRevision: exact
              ? exact.snapshotRevision
              : !legacyProjectReadable
                ? null
                : row.snapshot_revision === null
                  ? null
                  : Number(row.snapshot_revision),
            updatedAt: exact
              ? exact.updatedAt
              : !legacyProjectReadable
                ? null
                : row.updated_at
                  ? isoDate(row.updated_at)
                  : null,
            canonicalState: projected,
          };
        }),
    };
  }

  /** Published tests for the current learner seat; no answer key crosses this boundary. */
  @Get('me/quizzes')
  async quizzes(@Req() request: FastifyRequest) {
    const seat = await this.currentSeat(request);
    const [result, projections] = await Promise.all([
      this.requirePool().query(`SELECT * FROM quiz_assignments_for_seat($1)`, [seat.seat_id]),
      this.canonical().forSeat(seat.seat_id),
    ]);
    return { items: seatQuizzes(result.rows as QuizForSeatRow[], projections) };
  }

  @Get('me/results')
  async results(@Req() request: FastifyRequest) {
    const seat = await this.currentSeat(request);
    const [result, projections] = await Promise.all([
      this.requirePool().query(`SELECT * FROM learning_results_for_seat($1)`, [seat.seat_id]),
      this.canonical().forSeat(seat.seat_id),
    ]);
    return { items: learningResults(result.rows as Array<Record<string, unknown>>, projections) };
  }

  /** Published courses assigned to the learner's current class. */
  @Get('me/course-runs')
  async courseRuns(@Req() request: FastifyRequest) {
    const seat = await this.currentSeat(request, 'course');
    const { rows } = await this.requirePool().query<SeatCourseRunRow>(SEAT_COURSE_LESSON_LIST_SQL, [
      seat.seat_id,
    ]);
    if (onlyReadingMaterials(rows)) return { items: seatCourseRuns(rows) };
    const [canonicalSnapshot, occurrences, origins] = await Promise.all([
      this.canonical().forSeatCourseRuns(seat.seat_id),
      this.requirePool().query(
        // The viewer check enumerates accessible occurrences. Run it once per
        // occurrence and reuse that result for the answer and the returned kind.
        `WITH visible_occurrences AS MATERIALIZED (
           SELECT occurrence.*, learning_course_activity_kind_for_viewer(principal_for_seat($1),occurrence.activity_run_id) AS activity_kind
             FROM classroom_course_activity_occurrences_for_seat($1) occurrence
         )
         SELECT occurrence.*,
                CASE WHEN occurrence.activity_kind='essay'
                  THEN learning_essay_attempt_read(principal_for_seat($1),occurrence.activity_run_id)
                  WHEN occurrence.activity_kind='quiz' THEN learning_quiz_run_read(principal_for_seat($1),occurrence.activity_run_id)
                  WHEN occurrence.activity_kind='file' THEN learning_file_attempt_read(principal_for_seat($1),occurrence.activity_run_id)
                  ELSE NULL END AS essay_context,
                learning_course_activity_assignment_is_shared(occurrence.classroom_assignment_id) AS shared_assignment,
                learning_course_academic_result_visible(
                  principal_for_seat($1), occurrence.seat_id, occurrence.activity_run_id
                ) AS academic_result_visible,
                learning_activity_blocks_for_seat(occurrence.seat_id,occurrence.classroom_assignment_id,occurrence.activity_run_id) AS task_blocks,
                learning_course_activity_sample_url_for_viewer(
                  occurrence.activity_run_id, NULL, $1
                ) AS sample_image,
                learning_course_modern_provenance(
                  principal_for_seat($1),occurrence.seat_id,
                  occurrence.activity_run_id,occurrence.project_id
                ) AS modern_provenance,
                learning_course_occurrence_not_started_visible(
                  principal_for_seat($1),occurrence.seat_id,occurrence.activity_run_id
                ) AS not_started_visible
           FROM visible_occurrences occurrence`,
        [seat.seat_id],
      ),
      readOriginLearnerList(this.requirePool(), seat.seat_id, null),
    ]);
    return {
      items: seatCourseRuns(
        rows,
        canonicalSnapshot.projections,
        occurrences.rows as CourseActivityOccurrenceRow[],
        origins,
        canonicalSnapshot.participationByRun,
        canonicalSnapshot.courseProjectionsByRun,
      ),
    };
  }

  /** Material completion is explicit; assignment completion comes from submission. */
  @Post('me/course-runs/:runId/lessons/:lessonId/progress')
  @HttpCode(200)
  async setCourseLessonProgress(
    @Req() request: FastifyRequest,
    @Param('runId') runId: string,
    @Param('lessonId') lessonId: string,
    @Body() rawBody: unknown,
  ) {
    const shape = checkBodyShape(rawBody, ['completed']);
    const completed = shape.ok ? shape.body['completed'] : null;
    if (
      !UUID_PATTERN.test(runId) ||
      !UUID_PATTERN.test(lessonId) ||
      typeof completed !== 'boolean'
    ) {
      throw new HttpException(error('validation_error', 'completed must be boolean'), 400);
    }
    const seat = await this.currentSeat(request, 'course');
    const result = await this.requirePool().query(
      `SELECT result_code, completed_at
         FROM classroom_course_material_progress_set($1, $2, $3, $4)`,
      [seat.seat_id, runId, lessonId, completed],
    );
    const row = result.rows[0] as
      | { result_code: 'ok' | 'lesson_not_found' | 'course_closed'; completed_at: Date | null }
      | undefined;
    if (!row || row.result_code === 'lesson_not_found') {
      throw new HttpException(error('course_lesson_not_found', 'Урок недоступен.'), 404);
    }
    if (row.result_code === 'course_closed') {
      throw new HttpException(error('course_closed', 'Курс уже закрыт.'), 409);
    }
    return { completedAt: row.completed_at ? isoDate(row.completed_at) : null };
  }

  /** Versioned uploaded sample, available to a learner or a teacher of the class. */
  @Get('course-runs/:runId/lessons/:lessonId/sample')
  async courseRunSample(
    @Req() request: FastifyRequest,
    @Res({ passthrough: false }) reply: FastifyReply,
    @Param('runId') runId: string,
    @Param('lessonId') lessonId: string,
  ): Promise<void> {
    if (!UUID_PATTERN.test(runId) || !UUID_PATTERN.test(lessonId)) {
      throw new HttpException(error('validation_error', 'course media is invalid'), 400);
    }
    let seatId: string | null = null;
    let accountId: string | null = null;
    if (request.cookies[STUDENT_SESSION_COOKIE]) {
      seatId = (await this.currentSeat(request)).seat_id;
    } else {
      const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
      if (!context) throw new HttpException(error('unauthorized', 'no active session'), 401);
      accountId = context.accountId;
    }
    const result = await this.requirePool().query(
      `SELECT sample_bytes, content_type
         FROM classroom_course_run_media($1, $2, $3, $4)`,
      [runId, lessonId, seatId, accountId],
    );
    const row = result.rows[0] as { sample_bytes: Buffer; content_type: string } | undefined;
    if (!row) throw new HttpException(error('media_not_found', 'Образец не найден.'), 404);
    reply.header('Cache-Control', 'private, max-age=3600, immutable');
    reply.type(row.content_type).send((await resolveMedia(row.sample_bytes)).bytes);
  }

  private async courseMaterialViewer(request: FastifyRequest): Promise<{
    seatId: string | null;
    accountId: string | null;
  }> {
    if (request.cookies[STUDENT_SESSION_COOKIE])
      return { seatId: (await this.currentSeat(request)).seat_id, accountId: null };
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new HttpException(error('unauthorized', 'no active session'), 401);
    return { seatId: null, accountId: context.accountId };
  }

  /** Exact published manual content for an authorized course lesson and block. */
  @Get('course-runs/:runId/lessons/:lessonId/materials/:blockId')
  async courseManualMaterial(
    @Req() request: FastifyRequest,
    @Param('runId') runId: string,
    @Param('lessonId') lessonId: string,
    @Param('blockId') blockId: string,
  ) {
    if (
      !UUID_PATTERN.test(runId) ||
      !UUID_PATTERN.test(lessonId) ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(blockId)
    )
      throw new HttpException(error('validation_error', 'course material is invalid'), 400);
    const viewer = await this.courseMaterialViewer(request);
    const result = await this.requirePool().query(
      `SELECT version_id,version_number,content_digest,title,blocks
         FROM learning_course_manual_material_for_viewer($1,$2,$3,$4,$5)`,
      [runId, lessonId, blockId, viewer.accountId, viewer.seatId],
    );
    const row = result.rows[0] as
      | {
          version_id: string;
          version_number: number;
          content_digest: string;
          title: string;
          blocks: Array<Record<string, unknown>>;
        }
      | undefined;
    if (!row || !Array.isArray(row.blocks))
      throw new HttpException(error('material_not_found', 'Материал недоступен.'), 404);
    const base = `/api/class-join/course-runs/${runId}/lessons/${lessonId}/materials/${blockId}`;
    return {
      source: {
        kind: 'published' as const,
        id: row.version_id,
        versionNumber: Number(row.version_number),
        contentDigest: row.content_digest,
      },
      title: row.title,
      blocks: row.blocks.map((block) => {
        if (block['type'] !== 'image' && block['type'] !== 'file') return block;
        const hash = block['contentHash'];
        if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))
          throw new HttpException(error('material_unavailable', 'Медиа недоступно.'), 409);
        return { ...block, src: `${base}/${block['type']}/${hash}` };
      }),
    };
  }

  @Get('course-runs/:runId/lessons/:lessonId/materials/:blockId/:role/:contentHash')
  async courseManualMedia(
    @Req() request: FastifyRequest,
    @Res({ passthrough: false }) reply: FastifyReply,
    @Param('runId') runId: string,
    @Param('lessonId') lessonId: string,
    @Param('blockId') blockId: string,
    @Param('role') role: string,
    @Param('contentHash') contentHash: string,
  ): Promise<void> {
    if (
      !UUID_PATTERN.test(runId) ||
      !UUID_PATTERN.test(lessonId) ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(blockId) ||
      !['image', 'file'].includes(role) ||
      !/^[0-9a-f]{64}$/.test(contentHash)
    )
      throw new HttpException(error('validation_error', 'course media is invalid'), 400);
    const viewer = await this.courseMaterialViewer(request);
    const result = await this.requirePool().query(
      `SELECT media_bytes,content_type,content_hash
         FROM learning_course_manual_media_for_viewer($1,$2,$3,$4,$5,$6,$7)`,
      [
        runId,
        lessonId,
        blockId,
        viewer.accountId,
        viewer.seatId,
        role === 'image' ? 'task-image' : 'task-file',
        contentHash,
      ],
    );
    const row = result.rows[0] as
      { media_bytes: Buffer; content_type: string; content_hash: string } | undefined;
    if (!row || !row.media_bytes || row.content_hash !== contentHash)
      throw new HttpException(error('media_not_found', 'Медиа недоступно.'), 404);
    reply.header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff');
    if (role === 'file') {
      if (!isLearningTaskFileContentType(row.content_type))
        throw new HttpException(error('media_not_found', 'Файл недоступен.'), 404);
      reply.header('content-disposition', 'attachment');
    } else if (!['image/png', 'image/jpeg', 'image/webp'].includes(row.content_type)) {
      throw new HttpException(error('media_not_found', 'Изображение недоступно.'), 404);
    }
    if (role === 'image')
      return sendTaskImage(request, reply, row.media_bytes, row.content_type, contentHash);
    return sendMaterial(request, reply, row.media_bytes, row.content_type, contentHash);
  }

  /** Exact immutable sample of a visible Course Activity block occurrence. */
  @Get('course-activities/:activityRunId/sample')
  async courseActivitySample(
    @Req() request: FastifyRequest,
    @Res({ passthrough: false }) reply: FastifyReply,
    @Param('activityRunId') activityRunId: string,
  ): Promise<void> {
    if (!UUID_PATTERN.test(activityRunId)) {
      throw new HttpException(error('validation_error', 'course activity is invalid'), 400);
    }
    let seatId: string | null = null;
    let accountId: string | null = null;
    if (request.cookies[STUDENT_SESSION_COOKIE]) {
      seatId = (await this.currentSeat(request)).seat_id;
    } else {
      const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
      if (!context) throw new HttpException(error('unauthorized', 'no active session'), 401);
      accountId = context.accountId;
    }
    const result = await this.requirePool().query(
      `SELECT sample_bytes, sample_content_type, content_hash
         FROM learning_course_activity_sample_for_viewer($1, $2, $3)`,
      [activityRunId, accountId, seatId],
    );
    const row = result.rows[0] as
      { sample_bytes: Buffer; sample_content_type: string; content_hash: string } | undefined;
    if (!row) throw new HttpException(error('sample_unavailable', 'Образец недоступен.'), 404);
    reply
      .header('Cache-Control', 'private, no-store')
      .header('ETag', `"${row.content_hash}"`)
      .type(row.sample_content_type)
      .send((await resolveMedia(row.sample_bytes)).bytes);
  }

  /**
   * Место, с которого человек работает над этим заданием.
   *
   * Ребёнок сидит на месте по сессии места; взрослый вошёл своим аккаунтом, и
   * его место находится по классу, которому задание принадлежит. Дальше всё
   * одинаково: сдача, значки и отклики висят на месте, а не на способе входа.
   */
  private async seatForAssignment(request: FastifyRequest, assignmentId: string): Promise<string> {
    const token = request.cookies[STUDENT_SESSION_COOKIE];
    if (token) return (await this.currentSeat(request)).seat_id;

    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new HttpException(error('unauthorized', 'no active session'), 401);
    const result = await this.requirePool().query(
      `SELECT classroom_seat_for_account_assignment($1, $2) AS id`,
      [context.accountId, assignmentId],
    );
    const seatId = (result.rows[0] as { id: string | null } | undefined)?.id ?? null;
    if (!seatId) {
      throw new HttpException(error('assignment_unavailable', 'Задание недоступно.'), 404);
    }
    return seatId;
  }

  /** Exact learner actor for a project start/submit command. */
  private async learnerForAssignment(
    request: FastifyRequest,
    assignmentId: string,
  ): Promise<{ seatId: string; principalId: string }> {
    if (request.cookies[STUDENT_SESSION_COOKIE]) {
      const seatId = (await this.currentSeat(request)).seat_id;
      const principal = await this.requirePool().query(
        `SELECT principal_for_seat($1) AS principal_id`,
        [seatId],
      );
      const principalId = (principal.rows[0] as { principal_id?: string } | undefined)
        ?.principal_id;
      if (!principalId) {
        throw new HttpException(error('assignment_unavailable', 'Задание недоступно.'), 404);
      }
      return { seatId, principalId };
    }

    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new HttpException(error('unauthorized', 'no active session'), 401);
    const seatId = await this.seatForAssignment(request, assignmentId);
    return { seatId, principalId: context.principalId };
  }

  private async requireAssignmentAudience(seatId: string, assignmentId: string): Promise<void> {
    const result = await this.requirePool().query(
      `SELECT learning_direct_assignment_seat_visible($1,$2) AS visible`,
      [seatId, assignmentId],
    );
    if ((result.rows[0] as { visible?: boolean } | undefined)?.visible !== true) {
      throw new HttpException(error('assignment_unavailable', 'Задание недоступно.'), 404);
    }
  }

  private async requireExactCourseWorkOrigin(assignmentId: string): Promise<void> {
    const result = await this.requirePool().query(
      `SELECT learning_course_activity_assignment_is_shared($1) AS shared`,
      [assignmentId],
    );
    if ((result.rows[0] as { shared?: boolean } | undefined)?.shared !== false) {
      throw new HttpException(
        error('course_work_origin_ambiguous', 'Работа для этой практики пока недоступна.'),
        409,
      );
    }
  }

  /** Recheck a list's historical Direct proof at the write boundary. */
  private async legacyDirectProvenance(
    principalId: string,
    seatId: string,
    assignmentId: string,
    projectId: string | null,
    client?: pg.PoolClient,
  ): Promise<{
    legacyDirect: boolean;
    legacyCourseLesson: boolean;
    startAllowed: boolean;
    submitAllowed: boolean;
  }> {
    const result = await (client ?? this.requirePool()).query(
      `SELECT ${client ? 'learning_legacy_assignment_write_provenance' : 'learning_legacy_direct_provenance'}($1,$2,$3,$4) AS proof`,
      [principalId, seatId, assignmentId, projectId],
    );
    const proof = (
      result.rows[0] as
        | {
            proof?: {
              legacyDirect?: boolean;
              legacyCourseLesson?: boolean;
              startAllowed?: boolean;
              submitAllowed?: boolean;
            };
          }
        | undefined
    )?.proof;
    return {
      legacyDirect: proof?.legacyDirect === true,
      legacyCourseLesson: proof?.legacyCourseLesson === true,
      startAllowed: proof?.startAllowed === true,
      submitAllowed: proof?.submitAllowed === true,
    };
  }

  /** Reprove under exact FK-parent row locks before a historical action. */
  private async historicalAssignmentWrite(
    learner: { seatId: string; principalId: string },
    assignmentId: string,
    projectId: string | null,
    action: 'resume' | 'submit',
    directOnly: boolean,
    sql: string,
    parameters: unknown[],
  ): Promise<pg.QueryResult> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const proof = await this.legacyDirectProvenance(
        learner.principalId,
        learner.seatId,
        assignmentId,
        projectId,
        client,
      );
      if (
        !(proof.legacyDirect || (!directOnly && proof.legacyCourseLesson)) ||
        !proof.submitAllowed
      )
        throw new HttpException(
          error('assignment_unavailable', 'Задание недоступно.'),
          action === 'resume' ? 409 : 404,
        );
      const result = await client.query(sql, parameters);
      await client.query('COMMIT');
      return result;
    } catch (reason) {
      await client.query('ROLLBACK');
      throw reason;
    } finally {
      client.release();
    }
  }

  /** Submit one immutable quiz attempt and return only the released feedback. */
  @Post('me/quizzes/:assignmentId/submit')
  @HttpCode(200)
  async submitQuiz(
    @Req() request: FastifyRequest,
    @Param('assignmentId') assignmentId: string,
    @Body() rawBody: unknown,
  ) {
    const shape = checkBodyShape(rawBody, ['answers', 'clientRequestId']);
    const answers = shape.ok ? shape.body['answers'] : null;
    const clientRequestId = shape.ok ? shape.body['clientRequestId'] : null;
    if (
      !UUID_PATTERN.test(assignmentId) ||
      !Array.isArray(answers) ||
      answers.length > 100 ||
      answers.some(
        (answer) =>
          !answer ||
          typeof answer !== 'object' ||
          typeof (answer as Record<string, unknown>)['questionVersionId'] !== 'string' ||
          !UUID_PATTERN.test(String((answer as Record<string, unknown>)['questionVersionId'])) ||
          !Object.hasOwn(answer as object, 'answer'),
      ) ||
      typeof clientRequestId !== 'string' ||
      !/^[A-Za-z0-9._:-]{8,128}$/.test(clientRequestId)
    ) {
      throw new HttpException(error('validation_error', 'Проверьте ответы теста.'), 400);
    }
    const seatId = await this.seatForAssignment(request, assignmentId);
    const result = await this.requirePool().query(
      `SELECT result_code, attempt_id, submission_id, attempt_number,
              raw_points, max_points, percentage_basis_points, outcome,
              late_state, question_results, reused
         FROM quiz_submission_create($1, $2, $3::jsonb, $4)`,
      [seatId, assignmentId, JSON.stringify(answers), clientRequestId],
    );
    const row = result.rows[0] as
      | {
          result_code: string;
          attempt_id: string | null;
          submission_id: string | null;
          attempt_number: number | string | null;
          raw_points: number | string | null;
          max_points: number | string | null;
          percentage_basis_points: number | string | null;
          outcome: string | null;
          late_state: string | null;
          question_results: unknown;
          reused: boolean;
        }
      | undefined;
    if (!row || row.result_code === 'assignment_unavailable') {
      throw new HttpException(error('assignment_unavailable', 'Тест недоступен.'), 404);
    }
    if (row.result_code === 'attempt_limit_reached') {
      throw new HttpException(error('attempt_limit_reached', 'Попытки закончились.'), 409);
    }
    if (row.result_code !== 'ok' || !row.attempt_id || !row.submission_id) {
      throw new HttpException(error('quiz_submission_failed', 'Не удалось проверить тест.'), 409);
    }
    return {
      attemptId: row.attempt_id,
      submissionId: row.submission_id,
      attemptNumber: Number(row.attempt_number),
      points: Number(row.raw_points),
      maxPoints: Number(row.max_points),
      percentage: Number(row.percentage_basis_points) / 100,
      outcome: row.outcome,
      lateState: row.late_state,
      questionResults: row.question_results,
      reused: row.reused,
    };
  }

  /** Compatibility Continue only: never attach a newly created Project. */
  @Post('me/assignments/:assignmentId/work')
  @HttpCode(200)
  async startAssignment(
    @Req() request: FastifyRequest,
    @Param('assignmentId') assignmentId: string,
    @Body() rawBody: unknown,
  ) {
    const shape = checkBodyShape(rawBody, ['projectId', 'legacyOnly']);
    const projectId = shape.ok ? shape.body['projectId'] : null;
    const legacyOnly = shape.ok ? (shape.body['legacyOnly'] ?? false) : false;
    if (typeof projectId !== 'string' || !UUID_PATTERN.test(projectId)) {
      throw new HttpException(error('validation_error', 'project is invalid'), 400);
    }
    if (!UUID_PATTERN.test(assignmentId)) {
      throw new HttpException(error('validation_error', 'assignment is invalid'), 400);
    }
    if (typeof legacyOnly !== 'boolean')
      throw new HttpException(error('validation_error', 'legacyOnly is invalid'), 400);
    const learner = await this.learnerForAssignment(request, assignmentId);
    await this.requireAssignmentAudience(learner.seatId, assignmentId);
    await this.requireExactCourseWorkOrigin(assignmentId);
    const preliminary = await this.legacyDirectProvenance(
      learner.principalId,
      learner.seatId,
      assignmentId,
      projectId,
    );
    if (
      !(preliminary.legacyDirect || (!legacyOnly && preliminary.legacyCourseLesson)) ||
      !preliminary.submitAllowed
    )
      throw new HttpException(error('assignment_unavailable', 'Задание недоступно.'), 409);
    const linked = await this.historicalAssignmentWrite(
      learner,
      assignmentId,
      projectId,
      'resume',
      legacyOnly,
      preliminary.legacyDirect
        ? `SELECT project_id, submitted_at
             FROM classroom_assignments_for_seat($1)
            WHERE id=$2 AND project_id=$3`
        : `SELECT project_id, submitted_at
             FROM classroom_course_runs_for_seat_v2($1)
            WHERE classroom_assignment_id=$2 AND project_id=$3
              AND lesson_kind='assignment'`,
      [learner.seatId, assignmentId, projectId],
    );
    const row = linked.rows[0] as { project_id: string; submitted_at: Date | null } | undefined;
    if (!row || row.project_id !== projectId)
      throw new HttpException(error('assignment_unavailable', 'Задание недоступно.'), 409);
    return {
      projectId: row.project_id,
      submittedAt: row.submitted_at ? isoDate(row.submitted_at) : null,
      participationId: null,
      attemptId: null,
      attemptNumber: null,
      state: null,
      reused: true,
    };
  }

  /**
   * The badges this learner has been given.
   *
   * A badge nobody sees is a row in a table. The learner reads their own — with
   * the reason their teacher wrote, which is the half that is remembered.
   */
  @Get('me/awards')
  async myAwards(@Req() request: FastifyRequest) {
    const seat = await this.currentSeat(request);
    const result = await this.requirePool().query(
      `SELECT award_key, note, created_at, awarded_by_display_name
         FROM classroom_seat_awards_list($1)`,
      [seat.seat_id],
    );
    return {
      items: (
        result.rows as Array<{
          award_key: string;
          note: string | null;
          created_at: Date | string;
          awarded_by_display_name: string;
        }>
      ).map((row) => ({
        awardKey: row.award_key,
        note: row.note,
        createdAt: isoDate(row.created_at),
        awardedBy: row.awarded_by_display_name,
      })),
    };
  }

  /**
   * Freeze one attempt for review.
   *
   * A submitted snapshot is immutable. A teacher can request changes, which
   * opens a new numbered attempt; the old submission remains evidence.
   */
  @Post('me/assignments/:assignmentId/submit')
  @HttpCode(200)
  async submitAssignment(
    @Req() request: FastifyRequest,
    @Param('assignmentId') assignmentId: string,
    @Body() rawBody: unknown,
  ) {
    const shape = checkBodyShape(rawBody, [
      'submitted',
      'clientRequestId',
      'expectedRevision',
      'legacyOnly',
    ]);
    const submitted = shape.ok ? shape.body['submitted'] : null;
    const clientRequestId = shape.ok ? shape.body['clientRequestId'] : null;
    const expectedRevision = shape.ok ? (shape.body['expectedRevision'] ?? null) : null;
    const legacyOnly = shape.ok ? (shape.body['legacyOnly'] ?? false) : false;
    if (typeof legacyOnly !== 'boolean')
      throw new HttpException(error('validation_error', 'legacyOnly is invalid'), 400);
    if (
      expectedRevision !== null &&
      (typeof expectedRevision !== 'number' ||
        !Number.isInteger(expectedRevision) ||
        expectedRevision < 0)
    ) {
      throw new HttpException(error('validation_error', 'Неверная редакция проекта.'), 400);
    }
    if (typeof submitted !== 'boolean' || !UUID_PATTERN.test(assignmentId)) {
      throw new HttpException(error('validation_error', 'submitted must be boolean'), 400);
    }
    if (!submitted) {
      throw new HttpException(
        error(
          'submission_immutable',
          'Сданную попытку нельзя отозвать. Педагог может вернуть её на доработку.',
        ),
        409,
      );
    }
    if (
      clientRequestId !== null &&
      (typeof clientRequestId !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(clientRequestId))
    ) {
      throw new HttpException(error('validation_error', 'clientRequestId is invalid'), 400);
    }
    const learner = await this.learnerForAssignment(request, assignmentId);
    const seatId = learner.seatId;
    await this.requireAssignmentAudience(seatId, assignmentId);
    await this.requireExactCourseWorkOrigin(assignmentId);
    const provenance = await this.legacyDirectProvenance(
      learner.principalId,
      seatId,
      assignmentId,
      null,
    );
    if (
      legacyOnly &&
      (!(provenance.legacyDirect || provenance.legacyCourseLesson) || !provenance.submitAllowed)
    )
      throw new HttpException(error('assignment_unavailable', 'Задание недоступно.'), 404);
    const requestId = clientRequestId ?? randomUUID();
    const canonical = await this.requirePool().query(
      `SELECT result_code, participation_id, attempt_id, submission_id,
              attempt_number, attempt_state, project_id, project_version_id,
              submitted_at, late_state, reused
         FROM learning_direct_project_submission_create($1,$2,$3,$4,$5)`,
      [learner.principalId, seatId, assignmentId, requestId, expectedRevision],
    );
    type SubmissionRow =
      | {
          result_code: string;
          participation_id?: string | null;
          attempt_id: string | null;
          submission_id: string | null;
          attempt_number: number | string | null;
          attempt_state: string | null;
          project_id: string | null;
          project_version_id: string | null;
          submitted_at: Date | string | null;
          late_state: string | null;
          reused: boolean;
        }
      | undefined;
    let row = canonical.rows[0] as SubmissionRow;
    if (!row || row.result_code === 'not_canonical') {
      // Explicit compatibility adapter for historical/course assignments.
      if (!provenance.submitAllowed || !(provenance.legacyDirect || provenance.legacyCourseLesson))
        throw new HttpException(error('assignment_unavailable', 'Задание недоступно.'), 404);
      const legacy = await this.historicalAssignmentWrite(
        learner,
        assignmentId,
        null,
        'submit',
        false,
        `SELECT result_code, attempt_id, submission_id, attempt_number, attempt_state,
                project_id, project_version_id, submitted_at, late_state, reused
           FROM learning_project_submission_create($1, $2, $3)`,
        [seatId, assignmentId, requestId],
      );
      row = legacy.rows[0] as SubmissionRow;
    }
    if (!row || row.result_code === 'assignment_unavailable') {
      throw new HttpException(error('assignment_unavailable', 'Задание недоступно.'), 404);
    }
    if (row.result_code === 'attempt_already_submitted') {
      throw new HttpException(
        error('attempt_already_submitted', 'Эта попытка уже отправлена на проверку.'),
        409,
      );
    }
    if (row.result_code === 'request_conflict') {
      throw new HttpException(
        error('idempotency_conflict', 'Этот идентификатор уже использован другой сдачей.'),
        409,
      );
    }
    if (
      row.result_code === 'project_revision_conflict' ||
      row.result_code === 'expected_revision_required'
    ) {
      throw new HttpException(
        error(
          row.result_code,
          'Проект изменён или ещё не сохранён. Откройте его, проверьте редакцию и повторите сдачу.',
        ),
        409,
      );
    }
    if (row.result_code !== 'ok' || !row.project_id || !row.submitted_at) {
      throw new HttpException(error('submission_failed', 'Не удалось зафиксировать сдачу.'), 409);
    }
    return {
      projectId: row.project_id,
      projectVersionId: row.project_version_id,
      participationId: row.participation_id ?? null,
      attemptId: row.attempt_id,
      submissionId: row.submission_id,
      attemptNumber: Number(row.attempt_number),
      state: row.attempt_state,
      submittedAt: isoDate(row.submitted_at),
      lateState: row.late_state,
      reused: row.reused,
    };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ ok: true }> {
    const token = request.cookies[STUDENT_SESSION_COOKIE];
    if (token) {
      const active = await this.requirePool().query(
        `SELECT seat_id, classroom_id FROM classroom_student_session_context($1)`,
        [hashSessionToken(token)],
      );
      const seat = active.rows[0] as { seat_id: string; classroom_id: string } | undefined;
      await this.requirePool().query(`SELECT classroom_student_session_revoke($1)`, [
        hashSessionToken(token),
      ]);
      if (seat)
        this.analytics?.enqueueSeatActivity({
          seatId: seat.seat_id,
          classId: seat.classroom_id,
          signedIn: false,
          ...clientConnection(request),
          userAgent: request.headers['user-agent'],
          receivedAt: requestReceivedAt(request),
        });
    }
    if (request.cookies[SESSION_COOKIE]) {
      await new RefreshSessionService(this.requirePool()).revoke(
        request.cookies[REFRESH_COOKIE],
        request.cookies[SESSION_COOKIE],
      );
      await this.activeContext.logout(request.cookies[SESSION_COOKIE]);
    }
    reply.clearCookie(STUDENT_SESSION_COOKIE, { path: '/' });
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    reply.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
    return { ok: true };
  }
}
