import { useCallback, useEffect, useState } from 'react';
import {
  api,
  type ClassroomAssignmentProgress,
  type SeatCourseRun,
  type SeatCourseRunLesson,
} from '../api';
import { lessonComplete, lessonPracticeProgress } from './course-completion';

export function reviewTarget(
  row: Pick<ClassroomAssignmentProgress, 'projectId' | 'canonicalState' | 'submittedAt'>,
) {
  const state = row.canonicalState;
  if (!state?.activityRunId) return row.projectId ? 'preview' : null;
  if (state.workflowState === 'not_applicable' || state.flags?.includes('legacy_unresolved'))
    return null;
  return row.projectId ||
    row.submittedAt ||
    state.selectedResult ||
    ['submitted', 'waiting_review', 'changes_requested', 'completed'].includes(state.workflowState)
    ? 'journal'
    : null;
}

export function useAssignmentProgress(classroomId: string, assignmentId: string | null) {
  const [revision, setRevision] = useState(0);
  const retry = useCallback(() => setRevision((value) => value + 1), []);
  const [snapshot, setSnapshot] = useState<{
    key: string;
    rows: ClassroomAssignmentProgress[] | null;
    error: string | null;
  } | null>(null);
  const key = JSON.stringify([classroomId, assignmentId, revision]);
  useEffect(() => {
    if (!assignmentId) {
      setSnapshot(null);
      return;
    }
    let active = true;
    void api.classroomAssignmentProgress(classroomId, assignmentId).then((result) => {
      if (!active) return;
      setSnapshot(
        result.ok
          ? { key, rows: result.data.items, error: null }
          : { key, rows: null, error: result.error.message || 'Не удалось загрузить работы.' },
      );
    });
    return () => {
      active = false;
    };
  }, [classroomId, assignmentId, key]);
  const current = snapshot?.key === key ? snapshot : null;
  return {
    progress: current?.rows ?? null,
    progressError: current?.error ?? null,
    retryProgress: retry,
  };
}

export function materialStatus(lesson: SeatCourseRunLesson) {
  const practices = lessonPracticeProgress(lesson);
  if (!practices.total && !practices.unavailable && !practices.excused)
    return lessonComplete(lesson) ? 'Пройдено' : 'Материал';
  return [
    lesson.completedAt ? 'Материал прочитан' : 'Материал не прочитан',
    practices.total ? `Практики: ${practices.completed} из ${practices.total}` : '',
    practices.waitingReview ? `На проверке: ${practices.waitingReview}` : '',
    practices.changesRequested ? `На доработке: ${practices.changesRequested}` : '',
    practices.unavailable ? `Недоступно: ${practices.unavailable}` : '',
    practices.excused ? `Освобождено: ${practices.excused}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

// Assignments can share titles and even a legacy handout. Never guess a block by title.
export function courseDestination(
  runs: SeatCourseRun[],
  hint: {
    courseRun: string | null;
    lesson: string | null;
    assignment: string | null;
  },
) {
  for (const run of runs) {
    if (hint.courseRun && run.id !== hint.courseRun) continue;
    if (!hint.assignment && !hint.lesson && hint.courseRun)
      return { runId: run.id, lessonId: null, blockId: null };
    const matches = [];
    for (const lesson of run.sections.flatMap((section) => section.lessons)) {
      if (hint.lesson && hint.lesson !== lesson.id) continue;
      if (!hint.assignment || lesson.classroomAssignmentId === hint.assignment)
        matches.push({ runId: run.id, lessonId: lesson.id, blockId: null });
      if (!hint.assignment) continue;
      for (const occurrence of lesson.activityOccurrences) {
        if (occurrence.classroomAssignmentId !== hint.assignment) continue;
        // An older course can identify the lesson without exposing a block pin.
        if (!occurrence.blockId && lesson.blocks.length === 0) {
          matches.push({ runId: run.id, lessonId: lesson.id, blockId: null });
          continue;
        }
        if (
          !lesson.blocks.some(
            (block) =>
              block.type === 'activity' &&
              !block.hidden &&
              block.id === occurrence.blockId &&
              block.learningActivityVersionId === occurrence.learningActivityVersionId,
          )
        )
          continue;
        matches.push({ runId: run.id, lessonId: lesson.id, blockId: occurrence.blockId });
      }
    }
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return null;
  }
  return null;
}
