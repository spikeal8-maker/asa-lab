// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CanonicalLearningSurfaceState,
  SeatAssignment,
  SeatCourseRun,
  SeatCourseRunLesson,
  CourseActivityOccurrence,
} from '../../api';
import type { OwnProgressActor } from '../../creator-portal/personal-progress-core';
import {
  actionReason,
  courseBookmarkKey,
  readCourseBookmark,
  saveCourseBookmark,
  learnerActions,
  learningActionHref,
  nextCourseAction,
} from '../learner-next-action';
import { courseDestination } from '../classroom-delivery';

const now = Date.parse('2026-05-01T12:00:00Z');
const actor: OwnProgressActor = { kind: 'account', accountId: 'user', displayName: 'Анна' };
const state = (
  workflowState: CanonicalLearningSurfaceState['workflowState'],
): CanonicalLearningSurfaceState => ({
  workflowState,
  flags: [],
  selectedResult: null,
  learnerMessageCode: null,
});
function work(id: string): SeatAssignment {
  return {
    id,
    title: 'Схема',
    activityRunId: 'work-' + id,
    goal: null,
    brief: null,
    moduleKey: 'electronics',
    dueAt: null,
    status: 'open',
    sampleImage: null,
    projectId: null,
    submittedAt: null,
    snapshotRevision: null,
    updatedAt: null,
    canonicalState: state('not_started'),
  };
}
function practice(id: string): CourseActivityOccurrence {
  return {
    ...work(id),
    activityRunId: 'work-' + id,
    classroomAssignmentId: id,
    requirement: 'required',
    blockId: 'block-' + id,
    learningActivityVersionId: 'pin-' + id,
    workOriginAmbiguous: false,
  };
}
function lesson(id: string, practices: CourseActivityOccurrence[] = []): SeatCourseRunLesson {
  return {
    ...work(id),
    sourceLessonId: id,
    content: null,
    kind: 'material',
    summary: null,
    estimatedMinutes: null,
    position: 1,
    classroomAssignmentId: null,
    assignmentTitle: null,
    assignmentGoal: null,
    assignmentBrief: null,
    canonicalCounts: null,
    completedAt: null,
    canonicalState: null,
    blocks: practices.map((item) => ({
      id: item.blockId,
      type: 'activity',
      learningActivityVersionId: item.learningActivityVersionId,
    })),
    activityOccurrences: practices,
  };
}
function course(...lessons: SeatCourseRunLesson[]): SeatCourseRun {
  return {
    id: 'run',
    courseId: 'course',
    courseVersionId: 'version',
    title: 'Ночник',
    versionNumber: 1,
    classroomTitle: '7Б',
    summary: null,
    dueAt: null,
    status: 'open',
    sections: [
      {
        id: 'section',
        title: 'Основы',
        summary: null,
        position: 1,
        lessons,
      },
    ],
  };
}

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('Learner next step', () => {
  it('prioritises corrections, then due soon, then active work, using effective deadlines', () => {
    const assigned = work('assigned');
    const due = {
      ...work('due'),
      canonicalState: { ...state('not_started'), effectiveDueAt: '2026-05-01T13:00:00Z' },
    };
    const pending = {
      ...work('pending'),
      dueAt: '2026-05-01T12:20:00Z',
      canonicalState: { ...state('not_started'), effectiveDueAt: null },
    };
    const draft = { ...work('draft'), canonicalState: state('in_progress') };
    const correction = { ...work('correction'), canonicalState: state('changes_requested') };
    const list = learnerActions([assigned, pending, draft, due, correction], [], actor, '7А', now);
    expect(list.map((item) => item.assignmentId)).toEqual([
      'correction',
      'due',
      'draft',
      'assigned',
      'pending',
    ]);
    expect(list.map((item) => actionReason(item, now))).toEqual([
      'Нужна доработка',
      'Скоро сдавать',
      'В работе',
      'Следующий шаг',
      'Следующий шаг',
    ]);
    expect(list[4]?.dueAt).toBeNull();
    expect(list[0]?.classroomTitle).toBe('7А');
  });

  it('links a revision to its exact pinned block through the real destination resolver', () => {
    const correction = { ...practice('b'), canonicalState: state('changes_requested') };
    const run = course(lesson('intro'), lesson('lesson', [practice('a'), correction]));
    const items = learnerActions([work('b')], [run], actor, '', now);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      state: 'revise',
      runId: 'run',
      lessonId: 'lesson',
      assignmentId: 'b',
      blockId: 'block-b',
      classroomTitle: '7Б',
    });
    const href = learningActionHref(
      items[0],
      '#/learning?view=completed&attempt=old&journalMonth=10&learner=student',
    );
    expect(href).toBe('#/learning?learner=student&courseRun=run&lesson=lesson&assignment=b');
    const q = new URLSearchParams(href.split('?')[1]);
    expect(
      courseDestination([run], {
        courseRun: q.get('courseRun'),
        lesson: q.get('lesson'),
        assignment: q.get('assignment'),
      }),
    ).toEqual({ runId: 'run', lessonId: 'lesson', blockId: 'block-b' });
  });

  it('keeps hidden, ambiguous, mismatched, closed and unassigned work out of actionable destinations', () => {
    const first = lesson('chapter', [
      practice('hidden'),
      { ...practice('ambiguous'), workOriginAmbiguous: true, projectId: 'old' },
      practice('wrong'),
      { ...practice('excused'), requirement: 'excused' },
      { ...practice('absent'), requirement: 'not_assigned' },
      { ...practice('unknown'), requirement: 'unknown' },
      { ...practice('restricted'), blocks: null },
      { ...practice('a'), classroomAssignmentId: 'same' },
      { ...practice('b'), classroomAssignmentId: 'same' },
    ]);
    first.completedAt = '2026-03-03';
    first.blocks[0].hidden = true;
    first.activityOccurrences[2].learningActivityVersionId = 'other-version';
    expect(nextCourseAction(course(first), null, now)).toBeNull();
    expect(
      nextCourseAction({ ...course(lesson('intro')), status: 'closed' }, null, now),
    ).toBeNull();
    const flags = ['legacy_unresolved', 'excused', 'withdrawn', 'visibility_restricted'];
    const assignments = flags.map((flag) => ({
      ...work(flag),
      canonicalState: { ...state('in_progress'), flags: [flag] },
    }));
    expect(
      learnerActions(
        [
          ...assignments,
          { ...work('closed'), status: 'closed' },
          { ...work('missing'), activityRunId: null },
        ],
        [],
        actor,
        '7Б',
        now,
      ),
    ).toEqual([]);
  });

  it('does not treat pending review as either a new action or completion', () => {
    const first = lesson('first', [
      { ...practice('review'), canonicalState: state('waiting_review') },
    ]);
    first.completedAt = '2026-03-03';
    const second = lesson('next');
    expect(nextCourseAction(course(first, second), null, now)).toMatchObject({
      lessonId: 'next',
      progress: 'Уроки · 0 из 2',
    });
    expect(nextCourseAction(course(first), null, now)).toBeNull();
    const inactive: CanonicalLearningSurfaceState['workflowState'][] = [
      'submitted',
      'completed',
      'waiting_review',
      'invalidated',
      'not_applicable',
    ];
    expect(
      learnerActions(
        inactive.map((name) => ({ ...work(name), canonicalState: state(name) })),
        [],
        actor,
        '',
        now,
      ),
    ).toHaveLength(0);
  });

  it('restores only a still-available bookmarked block in the same course version and profile', () => {
    const lab = lesson('lab', [practice('a'), practice('b')]);
    const run = course(lesson('intro'), lab);
    const key = courseBookmarkKey(actor, run);
    saveCourseBookmark(key, { lessonId: 'lab', blockId: 'block-b', position: 254 });
    expect(window.localStorage.getItem(key!)).not.toContain('Анна');
    expect(
      readCourseBookmark(courseBookmarkKey({ ...actor, accountId: 'different' }, run)),
    ).toBeNull();
    expect(
      readCourseBookmark(courseBookmarkKey(actor, { ...run, courseVersionId: 'other' })),
    ).toBeNull();
    const saved = readCourseBookmark(key);
    expect(saved?.position).toBe(254);
    expect(nextCourseAction(run, saved, now)).toMatchObject({
      lessonId: 'lab',
      blockId: 'block-b',
      state: 'resume',
    });
    lab.activityOccurrences[1].canonicalState = state('submitted');
    expect(nextCourseAction(run, saved, now)).toMatchObject({
      lessonId: 'intro',
      blockId: null,
      state: 'start',
    });
    window.localStorage.setItem(key!, 'bad-json');
    expect(readCourseBookmark(key)).toBeNull();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('unavailable');
    });
    expect(() =>
      saveCourseBookmark(key, { lessonId: 'intro', blockId: null, position: 0 }),
    ).not.toThrow();
  });
});
