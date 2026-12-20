import type {
  CanonicalLearningSurfaceState,
  CourseActivityOccurrence,
  SeatAssignment,
  SeatCourseRun,
  SeatCourseRunLesson,
} from '../api';
import type { OwnProgressActor } from '../creator-portal/personal-progress-core';
import { courseCompletion } from './course-completion';

// issue_study_material publishes a single immutable "reading" block. Do not collapse
// one-lesson courses with a table of contents, practice or another kind of block.
export function directReading(run: SeatCourseRun) {
  const section = run.sections[0];
  const lesson = section?.lessons[0];
  const block = lesson?.blocks?.[0];
  return run.sections.length === 1 &&
    section?.lessons.length === 1 &&
    lesson?.kind === 'material' &&
    lesson.title === run.title &&
    lesson.blocks?.length === 1 &&
    block?.id === 'reading' &&
    !block.hidden &&
    (block.type === 'paragraph' || block.type === 'manual-material')
    ? block
    : null;
}

export function courseActivityOccurrenceForBlock(
  lesson: SeatCourseRunLesson,
  blockId: string,
): CourseActivityOccurrence | null {
  const matches = lesson.activityOccurrences.filter((occurrence) => occurrence.blockId === blockId);
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

export function visiblePinnedOccurrence(
  lesson: SeatCourseRunLesson,
  blockId: string,
): CourseActivityOccurrence | null {
  const pins = lesson.blocks.filter(
    (block) => block.type === 'activity' && !block.hidden && block.id === blockId,
  );
  const pin = pins.length === 1 ? pins[0] : null;
  if (pin?.type !== 'activity') return null;
  const occurrence = courseActivityOccurrenceForBlock(lesson, blockId);
  return occurrence && occurrence.learningActivityVersionId === pin.learningActivityVersionId
    ? occurrence
    : null;
}

/** Visible practices follow the published lesson block order and exact occurrence ID. */
export function visibleCourseLessonPractices(
  lesson: SeatCourseRunLesson,
): CourseActivityOccurrence[] {
  return lesson.blocks.flatMap((block) => {
    if (block.type !== 'activity' || block.hidden) return [];
    const occurrence = visiblePinnedOccurrence(lesson, block.id);
    return occurrence ? [occurrence] : [];
  });
}

interface CourseBookmark {
  lessonId: string;
  blockId: string | null;
  position: number;
  updated: number;
}

/** Presentation only. No responses, names, marks or titles go to shared device storage. */
export function courseBookmarkKey(actor: OwnProgressActor | undefined, run: SeatCourseRun) {
  if (!actor || !run.courseVersionId || !run.id) return null;
  const owner = actor.kind === 'seat' ? [actor.classroomId, actor.seatId] : [actor.accountId];
  return (
    'asa:course-position:' + JSON.stringify([actor.kind, ...owner, run.id, run.courseVersionId])
  );
}

export function readCourseBookmark(key: string | null): CourseBookmark | null {
  if (!key) return null;
  try {
    const value = JSON.parse(window.localStorage.getItem(key) ?? 'null') as CourseBookmark | null;
    if (
      !value ||
      typeof value.lessonId !== 'string' ||
      (value.blockId !== null && typeof value.blockId !== 'string') ||
      !Number.isFinite(value.position) ||
      value.position < 0 ||
      !Number.isFinite(value.updated)
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

export function saveCourseBookmark(key: string | null, value: Omit<CourseBookmark, 'updated'>) {
  if (!key) return;
  try {
    window.localStorage.setItem(key, JSON.stringify({ ...value, updated: Date.now() }));
  } catch {
    // Storage may be disabled. This never changes server-side progress.
  }
}

export interface LearningAction {
  reading?: boolean;
  title: string;
  classroomTitle: string;
  courseTitle: string | null;
  runId: string | null;
  lessonId: string | null;
  blockId: string | null;
  assignmentId: string | null;
  dueAt: string | null;
  state: 'revise' | 'resume' | 'start';
  updated: number;
  progress: string | null;
}

function workState(item: {
  canonicalState: CanonicalLearningSurfaceState | null;
  projectId: string | null;
  submittedAt: string | null;
}): LearningAction['state'] | null {
  const state = item.canonicalState;
  if (!state) return item.submittedAt ? null : item.projectId ? 'resume' : 'start';
  if (
    state.learnerMessageCode ||
    state.flags?.some((flag) =>
      ['excused', 'withdrawn', 'visibility_restricted', 'legacy_unresolved'].includes(flag),
    )
  )
    return null;
  if (state.workflowState === 'changes_requested') return 'revise';
  if (state.selectedResult?.completionValue === true) return null;
  if (state.workflowState === 'in_progress') return 'resume';
  return state.workflowState === 'not_started' ? 'start' : null;
}

function dateValue(value: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? Date.parse(value) : Number.POSITIVE_INFINITY;
}

export function actionReason(action: LearningAction, now: number) {
  if (action.state === 'revise') return 'Нужна доработка';
  const due = dateValue(action.dueAt);
  if (due < now) return 'Срок прошёл';
  if (due <= now + 48 * 3600_000) return action.reading ? 'Скоро срок прочтения' : 'Скоро сдавать';
  if (action.reading) return 'Материал от преподавателя';
  if (action.state === 'resume') return 'В работе';
  return 'Следующий шаг';
}

function byPriority(now: number) {
  const priority = (a: LearningAction) => {
    if (a.state === 'revise') return 0;
    const due = dateValue(a.dueAt);
    if (due >= now && due <= now + 48 * 3600_000) return 1;
    if (a.state === 'resume') return 2;
    if (due < now) return 3;
    return 4;
  };
  return (a: LearningAction, b: LearningAction) =>
    priority(a) - priority(b) ||
    (priority(a) === 2 ? b.updated - a.updated : 0) ||
    dateValue(a.dueAt) - dateValue(b.dueAt) ||
    b.updated - a.updated;
}

export function effectiveDeadline(item: Pick<SeatAssignment, 'canonicalState' | 'dueAt'>) {
  const value = item.canonicalState?.effectiveDueAt;
  return value === undefined ? item.dueAt : value;
}

export function publishedMark(state: CanonicalLearningSurfaceState | null) {
  const result = state?.selectedResult;
  if (!result) return null;
  return (
    result.displayGrade ??
    (result.rawPoints != null && result.maxPoints != null
      ? `${result.rawPoints} из ${result.maxPoints} баллов`
      : result.completionValue === true
        ? 'Зачтено'
        : null)
  );
}

function workDetails(
  item: Pick<SeatAssignment, 'canonicalState' | 'updatedAt'>,
  dueAt: string | null,
) {
  return {
    dueAt: effectiveDeadline({ canonicalState: item.canonicalState, dueAt }),
    updated: Date.parse(item.updatedAt ?? '') || 0,
  };
}

/** One available destination per course. A submitted practice never blocks later work. */
export function nextCourseAction(
  run: SeatCourseRun,
  bookmark: CourseBookmark | null,
  now: number,
): LearningAction | null {
  if (run.status !== 'open') return null;
  const lessons = run.sections.flatMap((section) => section.lessons);
  const progress = courseCompletion(lessons);
  const actions: LearningAction[] = [];
  for (const lesson of lessons) {
    const base = {
      classroomTitle: run.classroomTitle,
      runId: run.id,
      lessonId: lesson.id,
      courseTitle: run.title,
      blockId: null,
      progress: progress.total ? `Уроки · ${progress.completed} из ${progress.total}` : null,
    };
    if (lesson.kind === 'material' && !lesson.completedAt) {
      actions.push({
        ...base,
        ...(directReading(run) ? { reading: true, courseTitle: null, progress: null } : {}),
        title: lesson.title,
        assignmentId: null,
        dueAt: run.dueAt,
        state: 'start',
        updated: 0,
      });
    } else if (
      lesson.kind === 'assignment' &&
      (lesson.projectId || (lesson.courseStartAllowed && lesson.activityRunId))
    ) {
      const state = workState(lesson);
      if (state)
        actions.push({
          ...base,
          ...workDetails(lesson, run.dueAt),
          title: lesson.assignmentTitle ?? lesson.title,
          assignmentId: lesson.classroomAssignmentId,
          state,
        });
    }
    const practices = visibleCourseLessonPractices(lesson);
    for (const item of practices) {
      if (
        (item.requirement && item.requirement !== 'required') ||
        (!item.requirement && !item.canonicalState) ||
        item.blocks === null ||
        (item.workOriginAmbiguous && item.projectId) ||
        !item.classroomAssignmentId ||
        !item.activityRunId ||
        item.classroomAssignmentId === lesson.classroomAssignmentId ||
        practices.filter((p) => p.classroomAssignmentId === item.classroomAssignmentId).length !== 1
      )
        continue;
      const state = workState(item);
      if (state)
        actions.push({
          ...base,
          ...workDetails(item, run.dueAt),
          title: item.title,
          assignmentId: item.classroomAssignmentId,
          blockId: item.blockId,
          state,
        });
    }
  }
  // Validate the local hint against the currently authorised projection, including a pinned block.
  const saved =
    bookmark &&
    actions.find(
      (item) => item.lessonId === bookmark.lessonId && item.blockId === bookmark.blockId,
    );
  if (saved && bookmark) {
    if (saved.state === 'start') saved.state = 'resume';
    saved.updated = Math.max(saved.updated, bookmark.updated);
  }
  return actions.sort(byPriority(now))[0] ?? null;
}

export function learnerActions(
  assignments: readonly (SeatAssignment & { classroomTitle?: string })[],
  courses: readonly SeatCourseRun[],
  actor: OwnProgressActor,
  classroomTitle: string,
  now: number,
) {
  const actions: LearningAction[] = [];
  const courseWork = new Set<string>();
  for (const run of courses) {
    for (const section of run.sections)
      for (const lesson of section.lessons) {
        if (lesson.classroomAssignmentId) courseWork.add(lesson.classroomAssignmentId);
        for (const occurrence of lesson.activityOccurrences)
          courseWork.add(occurrence.classroomAssignmentId);
      }
    const action = nextCourseAction(run, readCourseBookmark(courseBookmarkKey(actor, run)), now);
    if (action) actions.push(action);
  }
  for (const item of assignments) {
    if (
      courseWork.has(item.id) ||
      item.status !== 'open' ||
      item.blocks === null ||
      (!item.activityRunId && !item.projectId)
    )
      continue;
    const state = workState(item);
    if (!state) continue;
    actions.push({
      ...workDetails(item, item.dueAt),
      state,
      title: item.title,
      classroomTitle: item.classroomTitle ?? classroomTitle,
      courseTitle: null,
      runId: null,
      lessonId: null,
      assignmentId: item.id,
      blockId: null,
      progress: null,
    });
  }
  return actions.sort(byPriority(now));
}

/** Exact, shareable destinations. Never carry over a stale journal, attempt or profile change. */
export function learningActionHref(
  action: Pick<LearningAction, 'runId' | 'lessonId' | 'assignmentId'>,
  hash: string,
) {
  const query = new URLSearchParams();
  const learner = new URLSearchParams(hash.split('?')[1]).get('learner');
  if (learner) query.set('learner', learner);
  if (action.runId) query.set('courseRun', action.runId);
  if (action.lessonId) query.set('lesson', action.lessonId);
  if (action.assignmentId) query.set('assignment', action.assignmentId);
  return '#/learning?' + query.toString();
}
