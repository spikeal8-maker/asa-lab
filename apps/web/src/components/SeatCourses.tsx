import { LessonAnswer } from './InteractiveLesson';
import {
  visiblePinnedOccurrence,
  directReading,
  visibleCourseLessonPractices,
  nextCourseAction,
  courseBookmarkKey,
  readCourseBookmark,
  publishedMark,
  saveCourseBookmark,
  learningActionHref,
} from '../learning/learner-next-action';
export {
  courseActivityOccurrenceForBlock,
  visibleCourseLessonPractices,
} from '../learning/learner-next-action';
import type { OwnProgressActor } from '../creator-portal/personal-progress-core';
import { LessonStudyTracker } from './LessonStudyTracker';
import { QuizResponsePlayer } from './QuizResponsePlayer';
import { openAssignmentWork, submitSavedAssignment } from '../learning/submit-saved-assignment';
import { useCallback, useEffect, useMemo, useRef, useState, useId } from 'react';
import {
  api,
  type CourseActivityOccurrence,
  type SeatAssignment,
  type SeatCourseRun,
  type SeatCourseRunLesson,
  type CourseManualMaterial,
} from '../api';
import { materialStatus, courseDestination } from '../learning/classroom-delivery';
import { useLearningDestination } from '../learning/use-learning-destination';
import {
  courseCompletion,
  coursePracticeProgress,
  lessonComplete,
  lessonExcused,
} from '../learning/course-completion';
import { AssignmentView } from './AssignmentView';
import { TaskBlocks } from './TaskBlocks';
import { AssignmentGoal } from './BriefText';
import { FileResponseEditor } from './FileResponseEditor';
import { EssayResponseEditor } from './EssayResponseEditor';
import { LessonBlocks } from './LessonBlocks';
import { useSchoolTime } from './school-time';
import { AtomicLearningStarter } from '../learning/atomic-learning-start';
import './seat-courses.css';
import './study-reading-page.css';
import {
  canonicalLearningLabel,
  canonicalSubmissionLocked,
} from '../learning/canonical-learning-presentation';

export function courseAssignmentShape(
  run: SeatCourseRun,
  lesson: SeatCourseRunLesson,
): SeatAssignment {
  return {
    id: lesson.classroomAssignmentId ?? lesson.id,
    activityRunId: lesson.activityRunId ?? null,
    title: lesson.assignmentTitle ?? lesson.title,
    brief: lesson.assignmentBrief ?? lesson.content,
    goal: lesson.assignmentGoal,
    moduleKey: lesson.moduleKey ?? 'unknown',
    dueAt:
      lesson.canonicalState?.effectiveDueAt === undefined
        ? run.dueAt
        : lesson.canonicalState.effectiveDueAt,
    status: run.status,
    sampleImage: lesson.sampleImage,
    projectId: lesson.projectId,
    submittedAt: lesson.submittedAt,
    snapshotRevision: lesson.snapshotRevision,
    updatedAt: lesson.updatedAt,
    canonicalState: lesson.canonicalState,
    courseStartAllowed: lesson.courseStartAllowed === true,
    legacySubmitAllowed: lesson.legacySubmitAllowed === true,
  };
}

function courseActivityStatus(occurrence: CourseActivityOccurrence): string {
  if (occurrence.requirement === 'excused' || occurrence.canonicalState?.flags?.includes('excused'))
    return 'Освобождение';
  if (occurrence.requirement === 'not_assigned') return 'Не назначено';
  if (occurrence.requirement === 'unknown') return 'Уточните доступ у преподавателя';
  if (occurrence.workOriginAmbiguous && occurrence.projectId) return 'Работа пока недоступна';
  return (
    canonicalLearningLabel(occurrence.canonicalState) ??
    (occurrence.submittedAt ? 'Сдано' : occurrence.projectId ? 'В работе' : 'Не начато')
  );
}

export function courseActivityAssignmentShape(
  run: SeatCourseRun,
  occurrence: CourseActivityOccurrence,
): SeatAssignment {
  return {
    id: occurrence.classroomAssignmentId,
    title: occurrence.title,
    brief: null,
    goal: occurrence.goal,
    blocks: occurrence.blocks,
    moduleKey: occurrence.moduleKey ?? 'unknown',
    dueAt:
      occurrence.canonicalState?.effectiveDueAt === undefined
        ? run.dueAt
        : occurrence.canonicalState.effectiveDueAt,
    status: run.status,
    sampleImage: occurrence.sampleImage,
    projectId: occurrence.projectId,
    submittedAt: occurrence.submittedAt,
    snapshotRevision: occurrence.snapshotRevision,
    updatedAt: occurrence.updatedAt,
    canonicalState: occurrence.canonicalState,
  };
}

function courseActivityTypeLabel(
  moduleKey: string | null,
  kind?: CourseActivityOccurrence['activityKind'],
): string {
  if (kind === 'quiz') return 'Тест';
  if (kind === 'file') return 'Файловый ответ';
  if (kind === 'essay' || moduleKey === null) return 'Письменный ответ';
  if (moduleKey === 'electronics') return 'Electronics';
  if (moduleKey === 'three-d') return '3D-моделирование';
  return moduleKey;
}

function SeatManualMaterial({
  runId,
  lessonId,
  blockId,
  versionId,
  onReadingLoaded,
}: {
  readonly runId: string;
  readonly lessonId: string;
  readonly blockId: string;
  readonly versionId: string;
  readonly onReadingLoaded?: ((loaded: boolean) => void) | undefined;
}): JSX.Element {
  const [material, setMaterial] = useState<CourseManualMaterial | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setMaterial(null);
    setFailed(false);
    async function load() {
      try {
        const result = await api.courseManualMaterial(runId, lessonId, blockId);
        if (!active) return;
        if (!result.ok || result.data.source.id !== versionId || !result.data.blocks.length) {
          setFailed(true);
          return;
        }
        setMaterial(result.data);
        onReadingLoaded?.(true);
      } catch {
        if (active) setFailed(true);
      }
    }
    void load();
    return () => {
      active = false;
      onReadingLoaded?.(false);
    };
  }, [runId, lessonId, blockId, versionId, retry, onReadingLoaded]);
  if (failed)
    return (
      <div className="seat-material-error" role="alert">
        Материал пока недоступен.{' '}
        <button
          type="button"
          className="btn-secondary"
          onClick={() => setRetry((value) => value + 1)}
        >
          Загрузить ещё раз
        </button>
      </div>
    );
  if (!material) return <p role="status">Загружаем материал…</p>;
  return (
    <div className="seat-course-manual-material" data-testid="seat-course-manual-material">
      {!onReadingLoaded && (
        <>
          <strong>{material.title}</strong>
          <small>Опубликованная версия {material.source.versionNumber}</small>
        </>
      )}
      <TaskBlocks blocks={material.blocks} />
    </div>
  );
}

function courseProgressLabel(count: number, total: number) {
  if (!total) return 'Нет обязательных занятий';
  const unit = total % 10 === 1 && total % 100 !== 11 ? 'урока' : 'уроков';
  return `Пройдено ${count} из ${total} ${unit}`;
}

function lessonSummary(lesson: SeatCourseRunLesson) {
  if (lessonExcused(lesson)) return 'Освобождение';
  if (lessonComplete(lesson)) return 'Пройдено';
  const work = coursePracticeProgress([lesson]);
  const pending = [];
  if (lesson.kind === 'material' && !lesson.completedAt) pending.push('Прочитайте материал');
  if (work.unavailable) pending.push('Уточните доступ у преподавателя');
  if (work.changesRequested) pending.push('На доработке: ' + work.changesRequested);
  if (work.waitingReview) pending.push('На проверке: ' + work.waitingReview);
  const missing = work.total - work.completed - work.waitingReview - work.changesRequested;
  if (missing > 0) pending.push('Осталось выполнить: ' + missing);
  return pending.join(' · ') || 'Проверьте результаты';
}

function courseStepText(run: SeatCourseRun, action: ReturnType<typeof nextCourseAction>) {
  if (action) {
    const label =
      action.state === 'revise' ? 'Исправить' : action.state === 'resume' ? 'Продолжить' : 'Начать';
    return label + ' · ' + action.title;
  }
  const lessons = run.sections.flatMap((section) => section.lessons);
  if (courseCompletion(lessons).complete) return 'Курс завершён';
  if (run.status === 'closed') return 'Курс закрыт';
  const work = coursePracticeProgress(lessons);
  if (
    work.waitingReview > 0 &&
    work.completed + work.waitingReview === work.total &&
    !work.unavailable
  )
    return 'Ожидайте проверки';
  return 'Посмотреть уроки';
}

function lessonScroller(article: HTMLElement): HTMLElement {
  for (let parent = article.parentElement; parent; parent = parent.parentElement) {
    if (
      /auto|scroll/.test(window.getComputedStyle(parent).overflowY) &&
      parent.scrollHeight > parent.clientHeight
    )
      return parent;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

export function SeatCourses({
  onOpenProject,
  actor,
  source = 'seat',
  completedOnly = false,
}: {
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
  readonly actor?: OwnProgressActor | undefined;
  readonly source?: 'seat' | 'account';
  readonly completedOnly?: boolean;
}): JSX.Element | null {
  const [runs, setRuns] = useState<SeatCourseRun[] | null>(null);
  const responseGuards = useRef(new Map<string, () => boolean>());
  const registerResponseGuard = useCallback((id: string, guard: (() => boolean) | null) => {
    if (guard) responseGuards.current.set(id, guard);
    else responseGuards.current.delete(id);
  }, []);
  const mayLeaveResponse = useCallback(
    () => [...responseGuards.current.values()].every((guard) => guard()),
    [],
  );
  const [readingLoaded, setReadingLoaded] = useState(false);
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const [openLessonId, setOpenLessonId] = useState<string | null>(null);
  const [pendingPractice, setPendingPractice] = useState<{
    runId: string;
    lessonId: string;
    blockId: string;
  } | null>(null);
  const contentsId = useId();
  const [contentsOpen, setContentsOpen] = useState(false);
  const articleRef = useRef<HTMLElement>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const focusLesson = useRef(false);
  const practiceTargetRef = useRef<HTMLDivElement>(null);
  const destination = useLearningDestination();
  const consumed = useRef<string | null>(null);
  const { assignment: targetAssignment, courseRun: targetRun, lesson: targetLesson } = destination;
  useEffect(() => {
    if (!targetAssignment && !targetRun) {
      consumed.current = null;
      return;
    }
    const key = JSON.stringify([targetRun, targetLesson, targetAssignment]);
    if (!runs || consumed.current === key) return;
    const target = courseDestination(runs, {
      courseRun: targetRun,
      lesson: targetLesson,
      assignment: targetAssignment,
    });
    if (!target) return;
    consumed.current = key;
    if (!mayLeaveResponse()) return;
    const run = runs.find((item) => item.id === target.runId);
    const resume =
      run && !target.lessonId
        ? nextCourseAction(run, readCourseBookmark(courseBookmarkKey(actor, run)), Date.now())
        : null;
    setOpenRunId(target.runId);
    setOpenLessonId(target.lessonId ?? resume?.lessonId ?? null);
    setPendingPractice(
      target.blockId && target.lessonId
        ? {
            runId: target.runId,
            lessonId: target.lessonId,
            blockId: target.blockId,
          }
        : resume?.blockId && resume.lessonId
          ? { runId: target.runId, lessonId: resume.lessonId, blockId: resume.blockId }
          : null,
    );
  }, [runs, targetRun, targetAssignment, targetLesson, mayLeaveResponse, actor]);
  const [busy, setBusy] = useState<string | null>(null);
  const starter = useRef(new AtomicLearningStarter());
  const [error, setError] = useState<string | null>(null);
  const time = useSchoolTime();

  const request = useRef(0);
  const reload = useCallback(async () => {
    const current = ++request.current;
    setError(null);
    try {
      const result =
        source === 'account' ? await api.accountCourseRuns() : await api.seatCourseRuns();
      if (current !== request.current) return;
      if (result.ok) setRuns(result.data.items);
      if (!result.ok) setError(result.error.message);
    } catch {
      if (current === request.current) setError('Не удалось загрузить курсы.');
    }
  }, [source]);

  useEffect(() => {
    void reload();
    return () => {
      request.current++;
    };
  }, [reload]);

  const visibleRuns = runs?.filter(
    (run) =>
      !completedOnly ||
      courseCompletion(run.sections.flatMap((section) => section.lessons)).complete,
  );
  const openRun = visibleRuns?.find((run) => run.id === openRunId) ?? null;
  const lessons = useMemo(
    () => openRun?.sections.flatMap((section) => section.lessons) ?? [],
    [openRun],
  );
  const openLesson = lessons.find((lesson) => lesson.id === openLessonId) ?? lessons[0] ?? null;
  const openLessonIndex = openLesson
    ? lessons.findIndex((lesson) => lesson.id === openLesson.id)
    : -1;
  const completion = courseCompletion(lessons);
  const completedLessonCount = completion.completed;
  const practice = useMemo(() => coursePracticeProgress(lessons), [lessons]);
  const remaining = lessons.filter((item) => !lessonComplete(item) && !lessonExcused(item));

  const bookmarkKey = openRun?.status === 'open' ? courseBookmarkKey(actor, openRun) : null;
  const currentLessonId = openLesson?.id;

  useEffect(() => {
    const article = articleRef.current;
    if (!article || !currentLessonId) return;
    const saved = readCourseBookmark(bookmarkKey);
    const restore =
      saved?.lessonId === currentLessonId && !practiceTargetRef.current && !focusLesson.current;
    if (restore && saved.position > 0) {
      const scroller = lessonScroller(article);
      const origin =
        scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
      scroller.scrollTop += article.getBoundingClientRect().top - origin + saved.position;
    } else if (focusLesson.current && !practiceTargetRef.current) {
      article.focus({ preventScroll: true });
      article.scrollIntoView?.({ block: 'start' });
    }
    focusLesson.current = false;
    if (!bookmarkKey) return;
    let blockId: string | null = null;
    let timer: number | undefined;
    const remember = () => {
      const scroller = lessonScroller(article);
      const origin =
        scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
      const position = Math.max(0, Math.round(origin - article.getBoundingClientRect().top));
      saveCourseBookmark(bookmarkKey, { lessonId: currentLessonId, blockId, position });
    };
    // Capture the exact practice before a project editor takes over the screen.
    const focus = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      blockId =
        event.target.closest<HTMLElement>('[data-course-block]')?.dataset.courseBlock ?? null;
      remember();
    };
    const scroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(remember, 220);
    };
    remember();
    article.addEventListener('focusin', focus);
    article.addEventListener('click', focus, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('pagehide', remember);
    return () => {
      window.clearTimeout(timer);
      article.removeEventListener('focusin', focus);
      article.removeEventListener('click', focus, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('pagehide', remember);
    };
  }, [bookmarkKey, currentLessonId]);

  useEffect(() => {
    if (
      !pendingPractice ||
      pendingPractice.runId !== openRunId ||
      pendingPractice.lessonId !== currentLessonId
    )
      return;
    const target = practiceTargetRef.current;
    if (target) {
      target.focus({ preventScroll: true });
      // Align even tall practice cards below the fixed portal bar using scroll-margin.
      target.scrollIntoView?.({ block: 'start' });
    }
    setPendingPractice(null);
  }, [openRunId, currentLessonId, pendingPractice]);

  function selectLesson(run: SeatCourseRun, lessonId: string, blockId: string | null = null) {
    if (lessonId !== currentLessonId && !mayLeaveResponse()) return;
    const lesson = run.sections
      .flatMap((section) => section.lessons)
      .find((item) => item.id === lessonId);
    if (!lesson) return;
    if (detailsRef.current) detailsRef.current.open = false;
    setContentsOpen(false);
    if (currentLessonId === lessonId && !blockId) {
      articleRef.current?.focus({ preventScroll: true });
      articleRef.current?.scrollIntoView?.({ block: 'start' });
    } else focusLesson.current = !!openRun;
    setOpenRunId(run.id);
    setOpenLessonId(lessonId);
    setPendingPractice(blockId ? { runId: run.id, lessonId, blockId } : null);
    if (!completedOnly && window.location.hash.startsWith('#/learning')) {
      const assignmentId = blockId
        ? (visiblePinnedOccurrence(lesson, blockId)?.classroomAssignmentId ?? null)
        : null;
      // Do not remount a live response editor when its heading or practice receives focus.
      window.history.replaceState(
        window.history.state,
        '',
        learningActionHref({ runId: run.id, lessonId, assignmentId }, window.location.hash),
      );
    }
  }

  async function startActivity(
    occurrence: CourseActivityOccurrence,
    busyKey: string,
  ): Promise<void> {
    if (!occurrence.moduleKey || occurrence.activityKind === 'essay') return;
    setBusy(busyKey);
    setError(null);
    const started = await starter.current.start(occurrence.activityRunId);
    if (started === null) {
      setBusy(null);
      return;
    }
    setBusy(null);
    if (!started.ok) {
      setError(started.error.message || 'Не удалось начать практику.');
      return;
    }
    await reload();
    onOpenProject(started.data.projectId, occurrence.moduleKey);
  }

  async function startLesson(lesson: SeatCourseRunLesson): Promise<void> {
    setBusy(lesson.id);
    setError(null);
    const started = await starter.current.start(lesson.activityRunId);
    if (started === null) {
      setBusy(null);
      return;
    }
    setBusy(null);
    if (!started.ok) {
      setError(started.error.message || 'Не удалось начать задание.');
      return;
    }
    await reload();
    onOpenProject(started.data.projectId, lesson.moduleKey ?? 'unknown');
  }

  async function markMaterial(lesson: SeatCourseRunLesson, completed: boolean): Promise<boolean> {
    if (!openRun || lesson.kind !== 'material') return false;
    setBusy(lesson.id);
    setError(null);
    const result =
      source === 'account'
        ? await api.setAccountCourseLessonProgress(openRun.id, lesson.id, completed)
        : await api.setSeatCourseLessonProgress(openRun.id, lesson.id, completed);
    setBusy(null);
    if (!result.ok) {
      setError(result.error.message || 'Не удалось сохранить прогресс.');
      return false;
    }
    await reload();
    return true;
  }

  if (error && !runs)
    return (
      <p role="alert">
        {error}{' '}
        <button type="button" className="btn-secondary" onClick={() => void reload()}>
          Повторить загрузку курсов
        </button>
      </p>
    );
  if (visibleRuns === null || visibleRuns === undefined)
    return <p role="status">Загружаем курсы…</p>;
  if (visibleRuns.length === 0)
    return <p>{completedOnly ? 'Завершённых курсов пока нет.' : 'Курсы пока не назначены.'}</p>;

  if (openRun && openLesson) {
    const reading = directReading(openRun);
    // A failed version read is neither a lesson visit nor active study time.
    const readingUnavailable = reading?.type === 'manual-material' && !readingLoaded;
    const next = nextCourseAction(openRun, readCourseBookmark(bookmarkKey), Date.now());
    const jump = next?.lessonId && (next.lessonId !== openLesson.id || next.blockId) ? next : null;
    const assignment =
      openLesson.kind === 'assignment' ? courseAssignmentShape(openRun, openLesson) : null;
    return (
      <section
        className={reading ? 'seat-course-player is-reading' : 'seat-course-player'}
        data-testid="seat-course-player"
      >
        {error ? (
          <p role="alert" className="form-error">
            {error}{' '}
            <button type="button" onClick={() => void reload()}>
              Повторить загрузку курсов
            </button>
          </p>
        ) : null}
        <header className="seat-course-player-head">
          <button
            type="button"
            className="classroom-back"
            onClick={() => {
              if (!mayLeaveResponse()) return;
              setPendingPractice(null);
              setOpenRunId(null);
              setOpenLessonId(null);
              setContentsOpen(false);
              if (window.location.hash.startsWith('#/learning')) {
                const params = new URLSearchParams(window.location.hash.split('?')[1]);
                for (const key of ['courseRun', 'lesson', 'attempt', 'assignment'])
                  params.delete(key);
                params.set('view', completedOnly ? 'completed' : 'courses');
                window.history.replaceState(
                  window.history.state,
                  '',
                  '#/learning?' + params.toString(),
                );
              }
            }}
          >
            ← Мои курсы
          </button>
          {reading ? (
            <div className="student-assignment-meta">
              <span className="student-assignment-kind">Материал</span>
              <span>{openRun.classroomTitle}</span>
              {openRun.dueAt && <span>До {time.longDateTime(openRun.dueAt)}</span>}
              <span
                className={
                  openLesson.completedAt ? 'seat-assignment-state is-done' : 'seat-assignment-state'
                }
              >
                {openLesson.completedAt ? 'Прочитано' : 'Без сдачи ответа'}
              </span>
            </div>
          ) : (
            <div>
              <span className="course-eyebrow">
                {openRun.classroomTitle} · Курс · v{openRun.versionNumber}
              </span>
              <h2>{openRun.title}</h2>
              <p>
                {courseProgressLabel(completedLessonCount, completion.total)}
                {completion.excused > 0 ? ` · освобождено: ${completion.excused}` : ''}
                {openRun.dueAt
                  ? ` · до ${time.longDateTime(openRun.dueAt)}`
                  : ' · без общего срока'}
              </p>
              <div
                className="seat-course-progress"
                role="progressbar"
                aria-label="Прогресс курса"
                aria-valuemin={0}
                aria-valuemax={completion.total || 1}
                aria-valuenow={completedLessonCount}
              >
                <span
                  style={{
                    width: `${completion.total ? (completedLessonCount / completion.total) * 100 : 0}%`,
                  }}
                />
              </div>
            </div>
          )}
        </header>
        {!reading && (
          <details ref={detailsRef} className="course-results-summary" key={openRun.id}>
            <summary>
              <strong>
                {completion.complete
                  ? 'Курс завершён'
                  : openRun.status === 'closed'
                    ? 'Курс закрыт'
                    : remaining.length
                      ? 'Что осталось пройти'
                      : 'Итоги курса'}
              </strong>
              <span>
                {practice.total > 0
                  ? 'Выполнено практик: ' + practice.completed + ' из ' + practice.total
                  : 'Результаты по урокам'}
                {practice.waitingReview > 0 ? ' · на проверке: ' + practice.waitingReview : ''}
                {practice.changesRequested > 0
                  ? ' · на доработке: ' + practice.changesRequested
                  : ''}
              </span>
            </summary>
            <ol>
              {lessons.map((lesson) => {
                const result = lesson.canonicalState?.selectedResult;
                return (
                  <li key={lesson.id}>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => selectLesson(openRun, lesson.id)}
                    >
                      {lesson.title}
                    </button>
                    <span>{lessonSummary(lesson)}</span>
                    {result ? (
                      <small>
                        {result.displayGrade ??
                          (result.rawPoints != null && result.maxPoints != null
                            ? result.rawPoints + ' / ' + result.maxPoints
                            : '')}
                      </small>
                    ) : null}
                    {visibleCourseLessonPractices(lesson).map((work) => {
                      const grade = work.canonicalState?.selectedResult;
                      return (
                        <small key={work.blockId}>
                          {work.title} ·{' '}
                          {work.requirement === 'excused'
                            ? 'Освобождение'
                            : courseActivityStatus(work)}
                          {grade?.displayGrade
                            ? ' · ' + grade.displayGrade
                            : grade?.rawPoints != null && grade.maxPoints != null
                              ? ' · ' + grade.rawPoints + ' / ' + grade.maxPoints
                              : ''}
                        </small>
                      );
                    })}
                  </li>
                );
              })}
            </ol>
          </details>
        )}
        <div className="seat-course-layout">
          {!reading && (
            <>
              <button
                type="button"
                className="seat-course-contents-toggle"
                aria-expanded={contentsOpen}
                aria-controls={contentsId}
                onClick={() => setContentsOpen((value) => !value)}
              >
                <span>
                  Урок {openLessonIndex + 1} из {lessons.length}
                </span>
                <strong>{contentsOpen ? 'Скрыть содержание' : 'Содержание'}</strong>
              </button>
              <aside
                id={contentsId}
                className={contentsOpen ? 'is-expanded' : undefined}
                aria-label="Содержание курса"
              >
                {openRun.sections.map((section) => (
                  <section key={section.id}>
                    <strong>{section.title}</strong>
                    <ol>
                      {section.lessons.map((lesson) => (
                        <li key={lesson.id}>
                          <button
                            type="button"
                            aria-current={lesson.id === openLesson.id ? 'step' : undefined}
                            className={lesson.id === openLesson.id ? 'active' : undefined}
                            onClick={() => selectLesson(openRun, lesson.id)}
                          >
                            <span aria-hidden="true">
                              {lessonComplete(lesson)
                                ? '✓'
                                : lesson.kind === 'assignment'
                                  ? '◆'
                                  : '●'}
                            </span>
                            <span>
                              {lesson.title}
                              <small>
                                {lesson.kind === 'material'
                                  ? materialStatus(lesson)
                                  : (canonicalLearningLabel(lesson.canonicalState) ??
                                    (lesson.submittedAt
                                      ? 'Сдано'
                                      : lesson.projectId
                                        ? 'В работе'
                                        : 'Практика'))}
                              </small>
                            </span>
                          </button>
                          {visibleCourseLessonPractices(lesson).length > 0 ? (
                            <ul
                              className="seat-course-practice-links"
                              aria-label={`Практики урока «${lesson.title}»`}
                            >
                              {visibleCourseLessonPractices(lesson).map((occurrence) => (
                                <li key={occurrence.blockId}>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      selectLesson(openRun, lesson.id, occurrence.blockId)
                                    }
                                  >
                                    <span>{occurrence.title}</span>
                                    <small>
                                      {courseActivityTypeLabel(
                                        occurrence.moduleKey,
                                        occurrence.activityKind,
                                      )}{' '}
                                      · {courseActivityStatus(occurrence)}
                                    </small>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  </section>
                ))}
              </aside>
            </>
          )}
          <article
            ref={articleRef}
            tabIndex={-1}
            className="seat-course-lesson"
            aria-label={openLesson.title}
          >
            <LessonStudyTracker
              disabled={openRun.status === 'closed' || readingUnavailable}
              key={JSON.stringify([openRun.id, openLesson.id])}
              courseRunId={openRun.id}
              lessonId={openLesson.id}
              account={source === 'account'}
            >
              {!reading && (
                <span className="course-eyebrow">
                  {openLesson.kind === 'assignment' ? 'Практическое задание' : 'Материал'}
                </span>
              )}
              <h3>{openLesson.title}</h3>
              {assignment ? (
                <p className="seat-course-material-progress">
                  {canonicalLearningLabel(assignment.canonicalState) ??
                    (assignment.submittedAt
                      ? 'Сдано'
                      : assignment.projectId
                        ? 'В работе'
                        : 'Не начато')}
                  {publishedMark(assignment.canonicalState)
                    ? ' · ' + publishedMark(assignment.canonicalState)
                    : null}
                  {assignment.dueAt && assignment.dueAt !== openRun.dueAt
                    ? ' · до ' + time.longDateTime(assignment.dueAt)
                    : null}
                </p>
              ) : null}
              {openLesson.estimatedMinutes ? (
                <small>Около {openLesson.estimatedMinutes} мин</small>
              ) : null}
              {openRun.status === 'closed' ? (
                <p className="seat-course-notice">
                  {reading
                    ? 'Материал закрыт для отметок. Его можно перечитать.'
                    : 'Курс закрыт. Материалы доступны для повторения.'}
                </p>
              ) : null}
              {jump && jump.lessonId ? (
                <button
                  className="seat-course-next"
                  type="button"
                  onClick={() => selectLesson(openRun, jump.lessonId!, jump.blockId)}
                >
                  {courseStepText(openRun, jump)} →
                </button>
              ) : null}
              {!next &&
              !completion.complete &&
              openRun.status === 'open' &&
              practice.waitingReview > 0 ? (
                <p className="seat-course-notice">
                  На проверке · {practice.waitingReview}. Результаты появятся после проверки
                  преподавателем.
                </p>
              ) : null}
              {openLesson.kind === 'material' &&
              openLesson.blocks.some((block) => block.type === 'activity' && !block.hidden) ? (
                <p className="seat-course-material-progress" role="status">
                  {materialStatus(openLesson)}
                </p>
              ) : null}
              {openLesson.summary ? (
                <p className="seat-course-summary">{openLesson.summary}</p>
              ) : null}
              <LessonBlocks
                mediaScopeKey={JSON.stringify([openRun.id, openLesson.id])}
                blocks={openLesson.blocks}
                legacyContent={openLesson.content}
                renderMaterial={(block) => (
                  <SeatManualMaterial
                    runId={openRun.id}
                    lessonId={openLesson.id}
                    blockId={block.id}
                    versionId={block.learningActivityVersionId}
                    onReadingLoaded={reading ? setReadingLoaded : undefined}
                  />
                )}
                renderActivity={(block) => {
                  const occurrence = visiblePinnedOccurrence(openLesson, block.id);
                  if (!occurrence) {
                    return (
                      <>
                        <strong>Практика</strong>
                        <small>Практика пока недоступна.</small>
                      </>
                    );
                  }
                  if (
                    occurrence.activityKind === 'essay' ||
                    occurrence.activityKind === 'quiz' ||
                    occurrence.activityKind === 'file'
                  ) {
                    return (
                      <div
                        className="seat-course-activity"
                        data-testid="course-activity-runtime"
                        data-course-block={block.id}
                        data-assignment-id={occurrence.classroomAssignmentId}
                        ref={
                          pendingPractice?.runId === openRun.id &&
                          pendingPractice.lessonId === openLesson.id &&
                          pendingPractice.blockId === block.id
                            ? practiceTargetRef
                            : undefined
                        }
                        tabIndex={-1}
                      >
                        <div className="seat-course-activity-main">
                          <span className="course-eyebrow">
                            {courseActivityTypeLabel(occurrence.moduleKey, occurrence.activityKind)}
                          </span>
                          <strong>{occurrence.title}</strong>
                          <small>{courseActivityStatus(occurrence)}</small>
                        </div>
                        <AssignmentGoal goal={occurrence.goal} />
                        {occurrence.blocks ? (
                          <LessonAnswer.Provider
                            value={
                              occurrence.activityKind === 'essay' ? occurrence.activityRunId : ''
                            }
                          >
                            <TaskBlocks blocks={occurrence.blocks} />
                          </LessonAnswer.Provider>
                        ) : null}
                        {occurrence.activityKind === 'quiz' ? (
                          <QuizResponsePlayer
                            key={occurrence.activityRunId}
                            activityRunId={occurrence.activityRunId}
                            renderedTaskBlocks={occurrence.blocks ?? null}
                            onChanged={reload}
                            onRegisterLeaveGuard={registerResponseGuard}
                          />
                        ) : occurrence.activityKind === 'file' ? (
                          <FileResponseEditor
                            activityRunId={occurrence.activityRunId}
                            activityVersionId={occurrence.learningActivityVersionId}
                            onChanged={reload}
                            onRegisterLeaveGuard={registerResponseGuard}
                          />
                        ) : (
                          <EssayResponseEditor
                            key={occurrence.activityRunId}
                            activityRunId={occurrence.activityRunId}
                            activityVersionId={occurrence.learningActivityVersionId}
                            onChanged={reload}
                            onRegisterLeaveGuard={registerResponseGuard}
                          />
                        )}
                      </div>
                    );
                  }
                  const activityAssignment = courseActivityAssignmentShape(openRun, occurrence);
                  const busyKey = `activity:${occurrence.activityRunId}`;
                  const activityStatus = courseActivityStatus(occurrence);
                  return (
                    <div
                      className="seat-course-activity"
                      data-testid="course-activity-runtime"
                      data-course-block={block.id}
                      data-assignment-id={occurrence.classroomAssignmentId}
                      ref={
                        pendingPractice?.runId === openRun.id &&
                        pendingPractice.lessonId === openLesson.id &&
                        pendingPractice.blockId === block.id
                          ? practiceTargetRef
                          : undefined
                      }
                      tabIndex={-1}
                    >
                      <div className="seat-course-activity-main">
                        <span className="course-eyebrow">Практика</span>
                        <strong>{activityAssignment.title}</strong>
                        <small>
                          {courseActivityTypeLabel(activityAssignment.moduleKey)} · {activityStatus}
                          {publishedMark(activityAssignment.canonicalState)
                            ? ' · ' + publishedMark(activityAssignment.canonicalState)
                            : null}
                        </small>
                      </div>
                      <AssignmentGoal goal={activityAssignment.goal} />
                      {activityAssignment.dueAt && activityAssignment.dueAt !== openRun.dueAt ? (
                        <small>Сдать до {time.longDateTime(activityAssignment.dueAt)}</small>
                      ) : null}
                      {activityAssignment.submittedAt ? (
                        <small>Сдано {time.dateTime(activityAssignment.submittedAt)}</small>
                      ) : activityAssignment.updatedAt ? (
                        <small>Сохранено {time.dateTime(activityAssignment.updatedAt)}</small>
                      ) : null}
                      {activityAssignment.blocks === null ? (
                        <p className="account-hint">Содержание откроется в назначенное время.</p>
                      ) : activityAssignment.blocks ? (
                        <TaskBlocks blocks={activityAssignment.blocks} />
                      ) : null}
                      {activityAssignment.sampleImage ? (
                        <AssignmentView assignment={activityAssignment} compact sampleOnly />
                      ) : null}
                      <div className="seat-course-activity-actions">
                        {occurrence.workOriginAmbiguous && activityAssignment.projectId ? (
                          <p className="account-hint" role="status">
                            Старая работа по общему заданию не привязана к этой практике.
                          </p>
                        ) : activityAssignment.projectId ? (
                          <>
                            <button
                              type="button"
                              className="portal-create-button"
                              onClick={async () =>
                                setError(
                                  await openAssignmentWork(activityAssignment, onOpenProject),
                                )
                              }
                            >
                              Открыть работу
                            </button>
                            <button
                              type="button"
                              className="btn-secondary"
                              disabled={
                                busy === busyKey ||
                                openRun.status === 'closed' ||
                                (activityAssignment.canonicalState
                                  ? canonicalSubmissionLocked(activityAssignment.canonicalState)
                                  : activityAssignment.submittedAt !== null)
                              }
                              onClick={async () => {
                                if (
                                  activityAssignment.canonicalState?.workflowState ===
                                  'changes_requested'
                                ) {
                                  setError(
                                    await openAssignmentWork(activityAssignment, onOpenProject),
                                  );
                                  return;
                                }
                                setBusy(busyKey);
                                const result = await submitSavedAssignment(activityAssignment);
                                setBusy(null);
                                if (result.ok) await reload();
                                else setError(result.error.message);
                              }}
                            >
                              {activityAssignment.canonicalState
                                ? activityAssignment.canonicalState.workflowState ===
                                  'changes_requested'
                                  ? 'Начать доработку'
                                  : canonicalSubmissionLocked(activityAssignment.canonicalState)
                                    ? 'Работа сдана'
                                    : 'Сдать'
                                : activityAssignment.submittedAt
                                  ? 'Работа сдана'
                                  : 'Сдать'}
                            </button>
                          </>
                        ) : canonicalSubmissionLocked(activityAssignment.canonicalState) ||
                          occurrence.requirement === 'excused' ||
                          occurrence.requirement === 'not_assigned' ? null : (
                          <>
                            {occurrence.workOriginAmbiguous ? (
                              <p className="account-hint" role="status">
                                Старая работа по общему заданию недоступна; новую практику можно
                                начать по её точному запуску.
                              </p>
                            ) : null}
                            <button
                              type="button"
                              className="portal-create-button"
                              disabled={
                                busy === busyKey ||
                                openRun.status === 'closed' ||
                                occurrence.blocks === null ||
                                (occurrence.requirement !== undefined &&
                                  occurrence.requirement !== 'required') ||
                                !occurrence.activityRunId
                              }
                              onClick={() => void startActivity(occurrence, busyKey)}
                            >
                              {busy === busyKey
                                ? 'Готовим…'
                                : occurrence.activityRunId
                                  ? 'Начать'
                                  : 'Пока недоступно'}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                }}
              />
              {assignment ? (
                <>
                  <AssignmentView
                    assignment={assignment}
                    aside={
                      assignment.projectId ? (
                        <figure className="seat-assignment-work">
                          {assignment.snapshotRevision === null ? (
                            <span className="seat-assignment-work-empty">
                              Работа открыта, но пока пустая.
                            </span>
                          ) : (
                            <img
                              src={`/api/projects/${encodeURIComponent(
                                assignment.projectId,
                              )}/snapshot?rev=${assignment.snapshotRevision}`}
                              alt="Ваша работа"
                              loading="lazy"
                            />
                          )}
                          <figcaption>
                            {assignment.updatedAt
                              ? `Вы работали ${time.dateTime(assignment.updatedAt)}`
                              : 'Ваша работа'}
                          </figcaption>
                        </figure>
                      ) : null
                    }
                  />
                  <div className="seat-course-actions">
                    {assignment.projectId ? (
                      <>
                        <button
                          type="button"
                          className="portal-create-button"
                          onClick={async () =>
                            setError(await openAssignmentWork(assignment, onOpenProject))
                          }
                        >
                          Открыть работу
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={
                            busy === openLesson.id ||
                            openRun.status === 'closed' ||
                            (assignment.canonicalState
                              ? canonicalSubmissionLocked(assignment.canonicalState)
                              : assignment.submittedAt !== null)
                          }
                          onClick={async () => {
                            if (assignment.canonicalState?.workflowState === 'changes_requested') {
                              setError(await openAssignmentWork(assignment, onOpenProject));
                              return;
                            }
                            setBusy(openLesson.id);
                            const result = await submitSavedAssignment(assignment);
                            setBusy(null);
                            if (result.ok) await reload();
                            else setError(result.error.message);
                          }}
                        >
                          {assignment.canonicalState
                            ? assignment.canonicalState.workflowState === 'changes_requested'
                              ? 'Начать доработку'
                              : canonicalSubmissionLocked(assignment.canonicalState)
                                ? 'Работа сдана'
                                : 'Сдать'
                            : assignment.submittedAt
                              ? 'Работа сдана'
                              : 'Сдать'}
                        </button>
                      </>
                    ) : canonicalSubmissionLocked(
                        assignment.canonicalState,
                      ) ? null : assignment.courseStartAllowed ? (
                      <button
                        type="button"
                        className="portal-create-button"
                        disabled={
                          busy === openLesson.id ||
                          openRun.status === 'closed' ||
                          !assignment.activityRunId
                        }
                        onClick={() => void startLesson(openLesson)}
                      >
                        {busy === openLesson.id ? 'Начинаем…' : 'Начать задание'}
                      </button>
                    ) : (
                      <p className="seat-assignment-unavailable" role="status">
                        Начать новую работу по этому уроку пока нельзя. Уже начатая работа остаётся
                        доступной в курсе.
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <div className="seat-course-actions">
                  {reading && openRun.status === 'open' && (
                    <span role="status">
                      {openLesson.completedAt
                        ? 'Преподаватель видит отметку о прочтении.'
                        : 'Закончили? Отметьте прочтение для преподавателя.'}
                    </span>
                  )}
                  <button
                    type="button"
                    className={openLesson.completedAt ? 'btn-secondary' : 'portal-create-button'}
                    disabled={
                      busy === openLesson.id || openRun.status === 'closed' || readingUnavailable
                    }
                    onClick={() => void markMaterial(openLesson, openLesson.completedAt === null)}
                  >
                    {busy === openLesson.id
                      ? 'Сохраняем…'
                      : openLesson.completedAt
                        ? 'Снять отметку о прочтении'
                        : 'Материал прочитан'}
                  </button>
                </div>
              )}
              {lessons.length > 1 ? (
                <nav className="seat-course-step-nav" aria-label="Переход между уроками">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={openLessonIndex <= 0}
                    onClick={() => {
                      const previous = lessons[openLessonIndex - 1];
                      if (previous) selectLesson(openRun, previous.id);
                    }}
                  >
                    ← Назад
                  </button>
                  <span>
                    {openLessonIndex + 1} из {lessons.length}
                  </span>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={openLessonIndex < 0 || openLessonIndex >= lessons.length - 1}
                    onClick={() => {
                      const following = lessons[openLessonIndex + 1];
                      if (following) selectLesson(openRun, following.id);
                    }}
                  >
                    Далее →
                  </button>
                </nav>
              ) : null}
            </LessonStudyTracker>
          </article>
        </div>
      </section>
    );
  }

  return (
    <section className="seat-courses" aria-labelledby="seat-courses-title">
      <div>
        <h2 id="seat-courses-title">
          {visibleRuns.some(directReading) ? 'Мои курсы и материалы' : 'Мои курсы'}
        </h2>
      </div>
      <ul data-testid="seat-courses">
        {visibleRuns.map((run) => {
          const lessons = run.sections.flatMap((section) => section.lessons);
          const reading = directReading(run);
          const assignments = coursePracticeProgress(lessons);
          const completion = courseCompletion(lessons);
          const completed = completion.completed;
          const bookmark = readCourseBookmark(courseBookmarkKey(actor, run));
          const action = nextCourseAction(run, bookmark, Date.now());
          const destinationId =
            action?.lessonId ??
            lessons.find((lesson) => lesson.id === bookmark?.lessonId)?.id ??
            lessons.find((lesson) => !lessonExcused(lesson) && !lessonComplete(lesson))?.id ??
            lessons[0]?.id;
          return (
            <li key={run.id} className={reading ? 'is-reading' : undefined}>
              <button
                type="button"
                disabled={!destinationId}
                onClick={() => {
                  if (destinationId) selectLesson(run, destinationId, action?.blockId);
                }}
              >
                <span className="classroom-course-mark" aria-hidden="true">
                  {reading ? (
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      width="23"
                      height="23"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    >
                      <path d="M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1Zm0 0v14" />
                    </svg>
                  ) : (
                    run.title.slice(0, 1).toUpperCase()
                  )}
                </span>
                <span>
                  <small>
                    {reading && 'Материал · '}
                    {run.classroomTitle} ·{' '}
                    {run.dueAt ? `До ${time.longDateTime(run.dueAt)}` : 'Без срока'}
                  </small>
                  <strong>{run.title}</strong>
                  {reading ? (
                    <small>
                      {lessons[0]?.completedAt ? 'Прочитано' : 'Прочитайте и отметьте выполнение'}
                    </small>
                  ) : (
                    <small>
                      {courseProgressLabel(completed, completion.total)}
                      {completion.excused > 0 ? ` · освобождено: ${completion.excused}` : ''}
                      {assignments.total > 0
                        ? ` · практика ${assignments.completed}/${assignments.total}`
                        : ''}
                      {assignments.waitingReview > 0
                        ? ` · на проверке: ${assignments.waitingReview}`
                        : ''}
                    </small>
                  )}
                  {!reading && completion.total > 0 ? (
                    <span className="seat-course-progress" aria-hidden="true">
                      <span style={{ width: `${(completed * 100) / completion.total}%` }} />
                    </span>
                  ) : null}
                </span>
                <span>
                  {reading
                    ? 'Открыть материал →'
                    : destinationId
                      ? courseStepText(run, action)
                      : 'Нет доступных уроков'}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
