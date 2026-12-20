import { StudyReport } from './StudyReport';
import { ClassAvatar } from '../games/AvatarHonors';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  type ClassroomAssignment,
  type ClassroomAssignmentProgress,
  type ClassroomCourseRun,
  type ClassroomCourseRunLesson,
  type Course,
} from '../api';
import { seatAvatar } from '../creator-portal/default-avatars';
import { AssignmentView } from './AssignmentView';
import { reviewTarget, useAssignmentProgress } from '../learning/classroom-delivery';
import { LessonBlocks } from './LessonBlocks';
import { LearningConditions } from './LearningConditions';
import { LearningAudience } from './LearningAudience';
import { classroomWorkScope, WorkPreview } from './WorkPreview';
import { useSchoolTime } from './school-time';
import { assignmentDateTime } from '../learning/assignment-date-time';
import { useLearningDestination } from '../learning/use-learning-destination';
import './classroom-courses.css';
import {
  canonicalLearningClass,
  canonicalLearningLabel,
} from '../learning/canonical-learning-presentation';

function assignmentShape(
  run: ClassroomCourseRun,
  lesson: ClassroomCourseRunLesson,
): ClassroomAssignment {
  return {
    id: lesson.classroomAssignmentId ?? lesson.id,
    assignmentId: lesson.classroomAssignmentId ?? lesson.id,
    title: lesson.assignmentTitle ?? lesson.title,
    brief: lesson.assignmentBrief ?? lesson.content,
    goal: lesson.assignmentGoal,
    moduleKey: lesson.moduleKey ?? 'unknown',
    dueAt: run.dueAt,
    status: run.status,
    createdAt: run.publishedAt,
    isDemo: false,
    sampleImage: lesson.sampleImage,
    seatCount: lesson.seatCount,
    startedCount: lesson.startedCount,
    submittedCount: lesson.submittedCount,
    audienceType: null,
    assignedCount: null,
  };
}

export function ClassroomCourses({
  classroomId,
  archived,
  onChanged,
  onReview,
  onOpenProject,
}: {
  readonly classroomId: string;
  readonly archived: boolean;
  readonly onChanged: () => void;
  readonly onReview: (
    assignmentId: string,
    seatId: string,
    lesson: { courseRun: string; lesson: string },
  ) => void;
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
}): JSX.Element {
  const [runs, setRuns] = useState<ClassroomCourseRun[] | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [courseId, setCourseId] = useState('');
  const [assignOpen, setAssignOpen] = useState<boolean | null>(null);
  const [dueAt, setDueAt] = useState('');
  const [audienceType, setAudienceType] = useState<'whole_class' | 'named_learners'>('whole_class');
  const [seatIds, setSeatIds] = useState<string[]>([]);
  const [students, setStudents] = useState<{ id: string; displayLabel: string }[] | null>(null);
  const selectedSeats = useMemo(() => new Set(seatIds), [seatIds]);
  const deliveryRequest = useRef<{ payload: string; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const destination = useLearningDestination();
  useEffect(() => {
    if (destination.courseRun) setOpenRunId(destination.courseRun);
  }, [destination.courseRun]);
  const [conditionNotice, setConditionNotice] = useState<{ id: string; label: string } | null>(
    null,
  );
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<ClassroomAssignmentProgress | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [rosterError, setRosterError] = useState<string | null>(null);
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [optionsRevision, setOptionsRevision] = useState(0);
  const [rosterRevision, setRosterRevision] = useState(0);
  const assigning = !archived && courses.length > 0 && (assignOpen ?? runs?.length === 0);
  const openRun = runs?.find((run) => run.id === openRunId) ?? null;
  const needsRoster = assigning && audienceType === 'named_learners' && !openRun;
  const generation = useRef(0);
  const time = useSchoolTime();

  const reload = useCallback(async () => {
    const revision = ++generation.current;
    const result = await api.listClassroomCourseRuns(classroomId);
    if (revision !== generation.current) return;
    if (!result.ok) {
      setRuns(null);
      setLoadError(result.error.message || 'Не удалось загрузить курсы класса.');
      return;
    }
    setLoadError(null);
    setRuns(result.data.items);
  }, [classroomId]);
  useEffect(() => {
    void reload();
    return () => {
      generation.current += 1;
    };
  }, [reload]);

  useEffect(() => {
    let active = true;
    setLoadingOptions(true);
    void api.listCourses().then((available) => {
      if (!active) return;
      setLoadingOptions(false);
      setLibraryError(
        available.ok
          ? null
          : available.error.message || 'Не удалось загрузить опубликованные курсы.',
      );
      const published = available.ok
        ? available.data.items.filter(
            (course) => course.publishedVersion !== null && course.archivedAt === null,
          )
        : [];
      setCourses(published);
      setCourseId((current) =>
        published.some((course) => course.id === current) ? current : (published[0]?.id ?? ''),
      );
    });
    return () => {
      active = false;
    };
  }, [classroomId, optionsRevision]);

  useEffect(() => {
    setStudents(null);
    setRosterError(null);
    if (!needsRoster) return;
    let active = true;
    void api.listClassroomRoster(classroomId).then((roster) => {
      if (!active) return;
      if (!roster.ok) {
        setRosterError(roster.error.message || 'Не удалось загрузить список учеников.');
        return;
      }
      const eligible = roster.data.items.filter((student) =>
        ['active', 'issued'].includes(student.status),
      );
      const eligibleIds = new Set(eligible.map((student) => student.id));
      setStudents(eligible);
      setSeatIds((ids) => ids.filter((id) => eligibleIds.has(id)));
    });
    return () => {
      active = false;
    };
  }, [classroomId, needsRoster, rosterRevision]);

  const returnLesson = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!openRunId || openRunId !== destination.courseRun || !destination.lesson || reviewId)
      return;
    const target = returnLesson.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center' });
  }, [destination.courseRun, destination.lesson, openRunId, openRun?.id, reviewId]);
  const review = useMemo(() => {
    if (!openRun || !reviewId) return null;
    for (const section of openRun.sections) {
      for (const lesson of section.lessons) {
        if (lesson.classroomAssignmentId === reviewId) return { lesson, practice: null };
        const practice = lesson.practices?.find((item) => item.classroomAssignmentId === reviewId);
        if (practice) return { lesson, practice };
      }
    }
    return null;
  }, [openRun, reviewId]);
  const { progress, progressError, retryProgress } = useAssignmentProgress(
    classroomId,
    review ? reviewId : null,
  );

  function refreshAfterChange() {
    onChanged();
    retryProgress();
    void reload();
  }

  async function assign(): Promise<void> {
    if (!courseId || busy) return;
    const date = assignmentDateTime(dueAt);
    if (!date.ok) {
      setError(date.message);
      return;
    }
    setBusy(true);
    setError(null);
    const selected = courses.find((course) => course.id === courseId);
    if (
      !selected?.publishedVersion ||
      (audienceType === 'named_learners' && (!students || !seatIds.length))
    ) {
      setError('Выберите опубликованный курс и учеников.');
      setBusy(false);
      return;
    }
    // Use the same normalized fields for retry identity and the outgoing
    // request. Hidden selections cannot change a whole-class delivery.
    const delivery = {
      versionNumber: selected.publishedVersion,
      audienceType,
      seatIds: audienceType === 'whole_class' ? [] : [...selectedSeats].sort(),
      timeZone: date.timeZone,
    };
    const payload = JSON.stringify([classroomId, courseId, date.instant, delivery]);
    if (deliveryRequest.current?.payload !== payload)
      deliveryRequest.current = { payload, id: crypto.randomUUID() };
    const result = await api.assignCourseToClassroom(classroomId, courseId, date.instant, {
      ...delivery,
      requestId: deliveryRequest.current.id,
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    deliveryRequest.current = null;
    setNotice(
      result.data.reused
        ? `Назначение курса «${selected?.title ?? 'Курс'}» подтверждено.`
        : `Курс «${selected?.title ?? 'Курс'}» · v${result.data.versionNumber} назначен классу.`,
    );
    onChanged();
    setAssignOpen(false);
    setOpenRunId(result.data.runId);
    await reload();
  }

  if (loadError)
    return (
      <section className="classroom-courses">
        {notice ? <p role="status">{notice}</p> : null}
        <p role="alert">
          {loadError}{' '}
          <button type="button" className="btn-secondary" onClick={() => void reload()}>
            Повторить
          </button>
        </p>
      </section>
    );

  if (openRun && review && reviewId) {
    const assignment = review.practice
      ? {
          ...assignmentShape(openRun, review.lesson),
          id: reviewId,
          assignmentId: reviewId,
          title: review.practice.title,
          moduleKey: review.practice.moduleKey ?? review.practice.kind,
          brief: null,
          goal: null,
          sampleImage: null,
        }
      : assignmentShape(openRun, review.lesson);
    return (
      <section className="classroom-course-detail">
        <button type="button" className="classroom-back" onClick={() => setReviewId(null)}>
          ← К курсу
        </button>
        <div className="assignment-detail-heading">
          <h2>{assignment.title}</h2>
          <p>
            {openRun.title} · v{openRun.versionNumber}
            {openRun.dueAt ? ` · срок ${time.date(openRun.dueAt)}` : ''}
          </p>
        </div>
        {review.practice ? (
          <p>Урок «{review.lesson.title}»</p>
        ) : (
          <AssignmentView assignment={assignment} />
        )}
        {!archived && openRun.status === 'open' && (
          <LearningConditions
            key={reviewId}
            lazy
            classroomId={classroomId}
            assignmentId={reviewId}
            onChanged={retryProgress}
          />
        )}
        {conditionNotice?.id === reviewId && (
          <p role="status">Условия для ученика «{conditionNotice.label}» сохранены.</p>
        )}
        {progressError ? (
          <p role="alert">
            {progressError}{' '}
            <button className="btn-secondary" type="button" onClick={retryProgress}>
              Повторить
            </button>
          </p>
        ) : progress === null ? (
          <p role="status">Загружаем работы…</p>
        ) : (
          <ul className="assignment-progress" data-testid="course-assignment-progress">
            {progress.map((row) => (
              <li key={row.seatId}>
                <ClassAvatar id={row.seatId}>
                  <img
                    src={seatAvatar(row.seatId, row.avatarKey).src}
                    alt=""
                    width={36}
                    height={36}
                  />
                </ClassAvatar>
                <span className="assignment-progress-name">{row.displayLabel}</span>
                <span
                  className={`assignment-state ${
                    canonicalLearningClass(row.canonicalState) ||
                    (row.submittedAt ? 'is-done' : row.startedAt ? 'is-started' : 'is-idle')
                  }`}
                >
                  {canonicalLearningLabel(row.canonicalState) ??
                    (row.submittedAt
                      ? `Сдано ${time.dateTime(row.submittedAt)}`
                      : row.startedAt
                        ? `Работает с ${time.dateTime(row.startedAt)}`
                        : 'Не открывал')}
                </span>
                {reviewTarget(row) ? (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      if (reviewTarget(row) === 'journal')
                        onReview(assignment.id, row.seatId, {
                          courseRun: openRun.id,
                          lesson: review.lesson.id,
                        });
                      else setPreviewing(row);
                    }}
                  >
                    Посмотреть работу
                  </button>
                ) : (
                  <span />
                )}
                {!archived &&
                  openRun.status === 'open' &&
                  row.canonicalState?.activityRunId &&
                  row.canonicalState.workflowState !== 'not_applicable' &&
                  !row.canonicalState.flags.includes('legacy_unresolved') && (
                    <LearningConditions
                      key={reviewId + ':' + row.seatId}
                      lazy
                      classroomId={classroomId}
                      assignmentId={reviewId}
                      seatId={row.seatId}
                      onChanged={() => {
                        setConditionNotice({ id: reviewId, label: row.displayLabel });
                        retryProgress();
                      }}
                    />
                  )}
              </li>
            ))}
          </ul>
        )}
        {previewing?.projectId ? (
          <WorkPreview
            previewScope={classroomWorkScope(
              assignment.moduleKey,
              classroomId,
              previewing.seatId,
              true,
              !archived,
            )}
            expectedAssignmentId={assignment.id}
            projectId={previewing.projectId}
            snapshotRevision={previewing.snapshotRevision}
            moduleKey={assignment.moduleKey}
            learnerName={previewing.displayLabel}
            workTitle={assignment.title}
            submittedAt={previewing.submittedAt}
            assignment={assignment}
            onClose={() => setPreviewing(null)}
            onOpenEditor={() => {
              const projectId = previewing.projectId as string;
              setPreviewing(null);
              onOpenProject(projectId, assignment.moduleKey);
            }}
            {...(archived
              ? { readOnly: true as const }
              : {
                  onGraded: refreshAfterChange,
                })}
          />
        ) : null}
      </section>
    );
  }

  if (openRun) {
    return (
      <section className="classroom-course-detail" data-testid="classroom-course-run">
        <LearningAudience
          classroomId={classroomId}
          courseRunId={openRun.id}
          onChanged={refreshAfterChange}
        />
        <div className="classroom-course-detail-head">
          <button
            type="button"
            className="classroom-back"
            onClick={() => {
              setOpenRunId(null);
              if (destination.courseRun)
                window.location.hash = `/classrooms/${encodeURIComponent(classroomId)}`;
            }}
          >
            ← Все курсы
          </button>
          <div>
            <span className="course-eyebrow">Курс класса · v{openRun.versionNumber}</span>
            <h2>{openRun.title}</h2>
            <p>
              {openRun.summary ?? 'Учебный маршрут класса'}
              {openRun.dueAt ? ` · до ${time.date(openRun.dueAt)}` : ''}
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary"
            disabled={archived || busy}
            onClick={async () => {
              setBusy(true);
              setNotice(null);
              setError(null);
              const next = openRun.status === 'open' ? 'closed' : 'open';
              const result = await api.setClassroomCourseRunStatus(classroomId, openRun.id, next);
              setBusy(false);
              if (result.ok) {
                setNotice(next === 'closed' ? 'Курс закрыт.' : 'Курс снова открыт.');
                refreshAfterChange();
              } else setError(result.error.message || 'Не удалось изменить статус курса.');
            }}
          >
            {openRun.status === 'open' ? 'Закрыть курс' : 'Открыть курс'}
          </button>
        </div>
        {notice ? (
          <p className="notice-success" role="status">
            {notice}
          </p>
        ) : null}
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <StudyReport key={openRun.id} classroomId={classroomId} run={openRun} />
        {openRun.sections.map((section) => (
          <section key={section.id} className="classroom-course-section">
            <div>
              <h3>{section.title}</h3>
              {section.summary ? <p>{section.summary}</p> : null}
            </div>
            <ol>
              {section.lessons.map((lesson) => (
                <li
                  key={lesson.id}
                  className="classroom-course-lesson"
                  ref={lesson.id === destination.lesson ? returnLesson : undefined}
                  tabIndex={-1}
                >
                  <span className="classroom-course-lesson-kind">
                    {lesson.kind === 'assignment' ? 'Практика' : 'Материал'}
                  </span>
                  <div>
                    <strong>{lesson.title}</strong>
                    {lesson.summary ? <p>{lesson.summary}</p> : null}
                    <LessonBlocks
                      blocks={lesson.blocks}
                      legacyContent={lesson.content}
                      compact
                      renderActivity={(block) => {
                        const matches = lesson.practices?.filter(
                          (item) =>
                            item.blockId === block.id &&
                            item.learningActivityVersionId === block.learningActivityVersionId,
                        );
                        const practice = matches?.length === 1 ? matches[0] : null;
                        if (!practice)
                          return <span>Не удалось определить задание этой практики.</span>;
                        const label =
                          practice.kind === 'essay'
                            ? 'Письменный ответ'
                            : practice.kind === 'file'
                              ? 'Файловый ответ'
                              : practice.kind === 'quiz'
                                ? 'Тест'
                                : 'Проект';
                        return (
                          <div className="classroom-practice" data-testid="teacher-course-practice">
                            <small>{label}</small>
                            <strong>{practice.title}</strong>
                            <div className="classroom-course-assignment-summary">
                              <span>
                                Начали {practice.startedCount} из {lesson.seatCount} · Сдали{' '}
                                {practice.submittedCount}
                              </span>
                              {practice.classroomAssignmentId ? (
                                <button
                                  type="button"
                                  className="btn-secondary"
                                  onClick={() => setReviewId(practice.classroomAssignmentId)}
                                >
                                  Проверить работы
                                </button>
                              ) : (
                                <span>Для этой практики нет однозначной связи с работой.</span>
                              )}
                            </div>
                          </div>
                        );
                      }}
                    />
                    {lesson.kind === 'assignment' ? (
                      <div className="classroom-course-assignment-summary">
                        <span>
                          Работают: {lesson.startedCount} из {lesson.seatCount} · Сдали:{' '}
                          {lesson.submittedCount}
                        </span>
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={!lesson.classroomAssignmentId}
                          onClick={() => setReviewId(lesson.classroomAssignmentId)}
                        >
                          Проверить работы
                        </button>
                      </div>
                    ) : (
                      <div className="classroom-course-material-summary">
                        Материал прочитали {lesson.completedCount} из {lesson.seatCount}
                      </div>
                    )}
                  </div>
                  {lesson.estimatedMinutes ? <small>{lesson.estimatedMinutes} мин</small> : null}
                </li>
              ))}
            </ol>
          </section>
        ))}
      </section>
    );
  }

  return (
    <section className="classroom-courses" data-testid="classroom-courses">
      <div className="classroom-learning-heading">
        <div>
          <h2>Курсы класса</h2>
          <p>Назначайте курсы всему классу или выбранным ученикам.</p>
        </div>
        <button
          type="button"
          className="btn-secondary"
          disabled={archived || courses.length === 0}
          onClick={() => setAssignOpen(!assigning)}
          aria-expanded={assigning}
        >
          {assigning ? 'Свернуть форму' : 'Добавить курс'}
        </button>
      </div>

      {libraryError ? (
        <p role="alert">
          {libraryError}{' '}
          <button
            type="button"
            className="btn-secondary"
            disabled={loadingOptions}
            onClick={() => setOptionsRevision((value) => value + 1)}
          >
            Повторить
          </button>
        </p>
      ) : null}
      {assigning ? (
        <>
          <div className="classroom-course-assign">
            <label>
              <span>Опубликованный курс</span>
              <select
                value={courseId}
                disabled={archived || busy}
                onChange={(e) => setCourseId(e.target.value)}
              >
                {courses.length === 0 ? <option value="">Нет опубликованных курсов</option> : null}
                {courses.map((course) => (
                  <option key={course.id} value={course.id}>
                    {course.title} · v{course.publishedVersion}
                    {course.publicationState === 'changed' ? ' (есть изменения)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Общий срок, если нужен</span>
              <input
                type="datetime-local"
                value={dueAt}
                disabled={archived || busy}
                onChange={(event) => setDueAt(event.target.value)}
              />
            </label>
          </div>
          <fieldset disabled={busy || archived} className="learning-assign-field">
            <legend>Аудитория курса</legend>
            <label>
              <input
                type="radio"
                name="course-audience"
                checked={audienceType === 'whole_class'}
                onChange={() => setAudienceType('whole_class')}
              />{' '}
              Весь класс, включая новых учеников
            </label>
            <label>
              <input
                type="radio"
                name="course-audience"
                checked={audienceType === 'named_learners'}
                onChange={() => setAudienceType('named_learners')}
              />{' '}
              Выбранные ученики
            </label>
            {needsRoster && rosterError ? (
              <span role="alert">
                {rosterError}{' '}
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setRosterRevision((value) => value + 1)}
                >
                  Повторить
                </button>
              </span>
            ) : needsRoster && !students ? (
              <span role="status">Загружаем список учеников…</span>
            ) : needsRoster && students?.length === 0 ? (
              <span>В классе пока нет учеников для назначения.</span>
            ) : needsRoster && students ? (
              students.map((student) => (
                <label key={student.id}>
                  <input
                    type="checkbox"
                    checked={selectedSeats.has(student.id)}
                    onChange={(event) =>
                      setSeatIds((ids) =>
                        event.target.checked
                          ? [...ids, student.id]
                          : ids.filter((id) => id !== student.id),
                      )
                    }
                  />
                  {student.displayLabel}
                </label>
              ))
            ) : null}
          </fieldset>
          <p className="classroom-course-hint">
            Срок указан по времени {Intl.DateTimeFormat().resolvedOptions().timeZone}. Назначается
            опубликованная версия курса.
          </p>
          <div className="classroom-course-confirm">
            <span>
              {audienceType === 'whole_class'
                ? 'Весь класс, включая новых учеников'
                : `Выбрано учеников: ${seatIds.length}`}
            </span>
            <button
              type="button"
              className="portal-create-button"
              disabled={
                archived ||
                busy ||
                loadingOptions ||
                !courseId ||
                (audienceType === 'named_learners' &&
                  (!students || !seatIds.length || !!rosterError))
              }
              onClick={() => void assign()}
            >
              {busy ? 'Назначаем…' : 'Назначить курс'}
            </button>
          </div>
        </>
      ) : null}
      {!loadingOptions && !libraryError && courses.length === 0 && Boolean(runs?.length) ? (
        <p className="classroom-course-hint">
          Сначала опубликуйте курс в разделе «Курсы и задания».
        </p>
      ) : null}
      {notice ? <p className="notice-success">{notice}</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}

      {runs === null ? (
        <p role="status">Загружаем курсы…</p>
      ) : runs.length === 0 &&
        (assigning || loadingOptions || libraryError) ? null : runs.length === 0 ? (
        <div className="classroom-roster-empty">
          <h3>Курсов пока нет</h3>
          <p>
            {courses.length
              ? 'Нажмите «Добавить курс», чтобы выбрать курс и учеников.'
              : 'Опубликуйте первый курс в разделе «Курсы и задания».'}
          </p>
          {!courses.length ? (
            <a className="btn-secondary" href="#/challenges?view=courses&create=1">
              Создать курс
            </a>
          ) : null}
        </div>
      ) : (
        <ul className="classroom-course-list">
          {runs.map((run) => {
            const lessonCount = run.sections.reduce(
              (sum, section) => sum + section.lessons.length,
              0,
            );
            return (
              <li key={run.id}>
                <button type="button" onClick={() => setOpenRunId(run.id)}>
                  <span className="classroom-course-mark">
                    {run.title.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="classroom-course-copy">
                    <span>
                      <strong>{run.title}</strong>
                      <em>v{run.versionNumber}</em>
                      {run.status === 'closed' ? <em>закрыт</em> : null}
                    </span>
                    <small>
                      Уроков: {lessonCount} · Начали: {run.startedCount} · Сдали хотя бы одну
                      работу: {run.submittedCount}
                    </small>
                  </span>
                  <span>{run.dueAt ? `До ${time.date(run.dueAt)}` : 'Без срока'}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
