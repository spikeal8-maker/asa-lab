import { QuizResponsePlayer } from './QuizResponsePlayer';
import { openAssignmentWork, submitSavedAssignment } from '../learning/submit-saved-assignment';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

export function courseActivityOccurrenceForBlock(
  lesson: SeatCourseRunLesson,
  blockId: string,
): CourseActivityOccurrence | null {
  const matches = lesson.activityOccurrences.filter((occurrence) => occurrence.blockId === blockId);
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

function visiblePinnedOccurrence(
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

function courseActivityStatus(occurrence: CourseActivityOccurrence): string {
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
  if (moduleKey === 'three-d') return '3D';
  return moduleKey;
}

function SeatManualMaterial({
  runId,
  lessonId,
  blockId,
  versionId,
}: {
  readonly runId: string;
  readonly lessonId: string;
  readonly blockId: string;
  readonly versionId: string;
}): JSX.Element {
  const [material, setMaterial] = useState<CourseManualMaterial | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setMaterial(null);
    setError(null);
    void api.courseManualMaterial(runId, lessonId, blockId).then((result) => {
      if (!active) return;
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      if (result.data.source.id !== versionId) {
        setError('Версия материала изменилась. Обновите курс.');
        return;
      }
      setMaterial(result.data);
    });
    return () => {
      active = false;
    };
  }, [runId, lessonId, blockId, versionId]);
  if (error) return <p role="status">Материал пока недоступен.</p>;
  if (!material) return <p role="status">Загружаем материал…</p>;
  return (
    <div className="seat-course-manual-material" data-testid="seat-course-manual-material">
      <strong>{material.title}</strong>
      <small>Опубликованная версия {material.source.versionNumber}</small>
      <TaskBlocks blocks={material.blocks} />
    </div>
  );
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

export function SeatCourses({
  onOpenProject,
  source = 'seat',
  completedOnly = false,
}: {
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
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
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const [openLessonId, setOpenLessonId] = useState<string | null>(null);
  const [pendingPractice, setPendingPractice] = useState<{
    runId: string;
    lessonId: string;
    blockId: string;
  } | null>(null);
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
    setOpenRunId(target.runId);
    setOpenLessonId(target.lessonId);
    setPendingPractice(
      target.blockId && target.lessonId
        ? {
            runId: target.runId,
            lessonId: target.lessonId,
            blockId: target.blockId,
          }
        : null,
    );
  }, [runs, targetRun, targetAssignment, targetLesson, mayLeaveResponse]);
  const [busy, setBusy] = useState<string | null>(null);
  const starter = useRef(new AtomicLearningStarter());
  const [error, setError] = useState<string | null>(null);
  const time = useSchoolTime();

  const reload = useCallback(async () => {
    setError(null);
    const result =
      source === 'account' ? await api.accountCourseRuns() : await api.seatCourseRuns();
    if (result.ok) setRuns(result.data.items);
    if (!result.ok) setError(result.error.message);
  }, [source]);

  useEffect(() => {
    void reload();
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

  useEffect(() => {
    if (
      !pendingPractice ||
      pendingPractice.runId !== openRunId ||
      pendingPractice.lessonId !== openLesson?.id
    )
      return;
    const target = practiceTargetRef.current;
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
    setPendingPractice(null);
  }, [openRunId, openLesson?.id, pendingPractice]);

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
    const assignment =
      openLesson.kind === 'assignment' ? courseAssignmentShape(openRun, openLesson) : null;
    return (
      <section className="seat-course-player" data-testid="seat-course-player">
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
            }}
          >
            ← Мои курсы
          </button>
          <div>
            <span className="course-eyebrow">Курс · v{openRun.versionNumber}</span>
            <h2>{openRun.title}</h2>
            <p>
              Пройдено {completedLessonCount} из {completion.total}
              {completion.excused > 0 ? ` · освобождено: ${completion.excused}` : ''}
              {completion.total === 0 ? ' · нет обязательных уроков для расчёта' : ''}
              {openRun.dueAt ? ` · до ${time.date(openRun.dueAt)}` : ' · без общего срока'}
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
        </header>
        <details className="course-results-summary" key={openRun.id}>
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
              {practice.changesRequested > 0 ? ' · на доработке: ' + practice.changesRequested : ''}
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
                    onClick={() => {
                      if (lesson.id !== openLesson.id && !mayLeaveResponse()) return;
                      setPendingPractice(null);
                      setOpenLessonId(lesson.id);
                    }}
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
        <div className="seat-course-layout">
          <aside aria-label="Содержание курса">
            {openRun.sections.map((section) => (
              <section key={section.id}>
                <strong>{section.title}</strong>
                <ol>
                  {section.lessons.map((lesson) => (
                    <li key={lesson.id}>
                      <button
                        type="button"
                        className={lesson.id === openLesson.id ? 'active' : undefined}
                        onClick={() => {
                          if (lesson.id !== openLesson.id && !mayLeaveResponse()) return;
                          setPendingPractice(null);
                          setOpenLessonId(lesson.id);
                        }}
                      >
                        <span>{lesson.kind === 'assignment' ? '◆' : '●'}</span>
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
                                onClick={() => {
                                  if (lesson.id !== openLesson.id && !mayLeaveResponse()) return;
                                  setOpenLessonId(lesson.id);
                                  setPendingPractice({
                                    runId: openRun.id,
                                    lessonId: lesson.id,
                                    blockId: occurrence.blockId,
                                  });
                                }}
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
          <article className="seat-course-lesson">
            <span className="course-eyebrow">
              {openLesson.kind === 'assignment' ? 'Практическое задание' : 'Материал'}
            </span>
            <h3>{openLesson.title}</h3>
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
                      {occurrence.blocks ? <TaskBlocks blocks={occurrence.blocks} /> : null}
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
                      </small>
                    </div>
                    <AssignmentGoal goal={activityAssignment.goal} />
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
                              setError(await openAssignmentWork(activityAssignment, onOpenProject))
                            }
                          >
                            Открыть работу
                          </button>
                          <button
                            type="button"
                            className="btn-secondary"
                            disabled={
                              busy === busyKey ||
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
                      ) : (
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
                  ) : assignment.courseStartAllowed ? (
                    <button
                      type="button"
                      className="portal-create-button"
                      disabled={busy === openLesson.id || !assignment.activityRunId}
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
                <button
                  type="button"
                  className={openLesson.completedAt ? 'btn-secondary' : 'portal-create-button'}
                  disabled={busy === openLesson.id || openRun.status === 'closed'}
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
            <nav className="seat-course-step-nav" aria-label="Переход между уроками">
              <button
                type="button"
                className="btn-secondary"
                disabled={openLessonIndex <= 0}
                onClick={() => {
                  if (!mayLeaveResponse()) return;
                  setPendingPractice(null);
                  setOpenLessonId(lessons[openLessonIndex - 1]?.id ?? null);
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
                  if (!mayLeaveResponse()) return;

                  setPendingPractice(null);
                  setOpenLessonId(lessons[openLessonIndex + 1]?.id ?? null);
                }}
              >
                Далее →
              </button>
            </nav>
          </article>
        </div>
      </section>
    );
  }

  return (
    <section className="seat-courses" aria-labelledby="seat-courses-title">
      <div>
        <h2 id="seat-courses-title">Мои курсы</h2>
        <p>Проходите уроки по порядку и возвращайтесь к начатой практике.</p>
      </div>
      <ul data-testid="seat-courses">
        {visibleRuns.map((run) => {
          const lessons = run.sections.flatMap((section) => section.lessons);
          const assignments = coursePracticeProgress(lessons);
          const completion = courseCompletion(lessons);
          const completed = completion.completed;
          return (
            <li key={run.id}>
              <button
                type="button"
                onClick={() => {
                  setOpenRunId(run.id);
                  setOpenLessonId(
                    lessons.find((lesson) => !lessonExcused(lesson) && !lessonComplete(lesson))
                      ?.id ??
                      lessons[0]?.id ??
                      null,
                  );
                }}
              >
                <span className="classroom-course-mark">{run.title.slice(0, 1).toUpperCase()}</span>
                <span>
                  <strong>{run.title}</strong>
                  <small>
                    Пройдено {completed} из {completion.total}
                    {completion.excused > 0 ? ` · освобождено: ${completion.excused}` : ''}
                    {completion.total === 0 ? ' · нет обязательных уроков для расчёта' : ''}
                    {assignments.total > 0
                      ? ` · практика ${assignments.completed}/${assignments.total}`
                      : ''}
                    {completion.complete ? ' · Курс завершён' : ''}
                  </small>
                </span>
                <span>{run.dueAt ? `До ${time.date(run.dueAt)}` : 'Без срока'}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
