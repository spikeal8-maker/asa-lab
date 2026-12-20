import { JournalReconciliation } from './JournalReconciliation';
import { onSessionLoggedOut } from '../session-fetch';
import { ClassroomAssignmentIssuer } from './ClassroomAssignmentIssuer';
import { QuizQuestionFields } from './QuizQuestionFields';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  type ExactLearningSubmission,
  type GradebookEntry,
  type LearningReviewContext,
} from '../api';
import { LearningConditions } from './LearningConditions';
import type { ObservationProjectReview } from '../classroom-observation-api';
import { FrozenProjectPreview } from './ClassroomSubmittedProjectPreview';
import { ClassroomPrivateCopyAction } from './ClassroomPrivateCopyAction';
import { LegacyLearningReview } from './LegacyLearningReview';
import { useLearningDestination } from '../learning/use-learning-destination';
import {
  courseJournalCsv,
  courseJournalXlsx,
  practiceSummary,
  downloadCourseJournal,
  reviewFilters,
  reviewNeighbours,
  reviewState,
  type ReviewFilter,
} from '../learning/course-journal';
import { EssayReview } from './EssayReview';
import './classroom-gradebook.css';
import { ManualClassroomJournal } from './ManualClassroomJournal';
import { useJournalMatrix } from './use-journal-matrix';
import './classroom-assignments.css';
import './classroom-journal-matrix.css';

const LABELS: Record<string, string> = {
  not_applicable: 'Не назначено',
  not_started: 'Не начато',
  in_progress: 'В работе',
  submitted: 'Ждёт проверки',
  evaluating: 'Ждёт проверки',
  waiting_review: 'Ждёт проверки',
  accepted: 'Принято',
  changes_requested: 'На доработке',
  incomplete: 'Не завершено',
  excused: 'Освобождён',
  invalidated: 'Аннулировано',
  completed: 'Проверено',
};
const POLICIES: Record<string, string> = {
  first: 'первая завершённая',
  latest: 'последняя завершённая',
  best: 'лучший результат',
  latest_accepted: 'последняя принятая',
  teacher_selected: 'выбор преподавателя',
};
function stateLabel(item: GradebookEntry) {
  return item.canonicalState?.flags.includes('legacy_unresolved')
    ? 'Сдано'
    : (LABELS[item.state] ?? 'Статус уточняется');
}
function score(item: GradebookEntry) {
  if (item.displayGrade) return item.displayGrade;
  if (item.points !== null && item.maxPoints !== null) return `${item.points}/${item.maxPoints}`;
  if (item.canonicalState?.selectedResult?.completionValue === true) return 'Выполнено';
  return null;
}
type Frozen = ExactLearningSubmission;

export function ReviewDetail({
  classroomId,
  item,
  readOnly,
  pinned,
  navigationGuard,
  onChanged,
  onClose,
}: {
  classroomId: string;
  item: Pick<GradebookEntry, 'assignmentId' | 'seatId' | 'displayLabel' | 'assignmentTitle'>;
  readOnly: boolean;
  pinned?: ObservationProjectReview;
  navigationGuard?: { current: (() => boolean) | null };
  onChanged?: (() => Promise<void>) | undefined;
  onClose: () => void;
}) {
  const [context, setContext] = useState<LearningReviewContext | null>(null);
  const destination = useLearningDestination();
  const [attemptId, setAttemptId] = useState<string | null>(
    pinned?.attemptId ??
      (destination.assignment === item.assignmentId && destination.seat === item.seatId
        ? destination.attempt
        : null),
  );
  const [loadedSubmission, setFrozen] = useState<Frozen | null>(null);
  const [submissionRevision, setSubmissionRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [points, setPoints] = useState('');
  const [feedback, setFeedback] = useState('');
  const [reason, setReason] = useState('');
  const backToProject = useRef<HTMLButtonElement>(null);
  const request = useRef<{ payload: string; id: string } | null>(null);
  useEffect(() => {
    if (pinned) backToProject.current?.focus();
  }, [pinned]);
  const load = useCallback(async () => {
    setError(null);
    const result = await api.learningReviewContext(
      classroomId,
      item.assignmentId,
      item.seatId,
      pinned?.activityRunId,
    );
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setContext(result.data);
    setAttemptId((current) => current ?? result.data.attempts[0]?.id ?? null);
  }, [classroomId, item.assignmentId, item.seatId, pinned?.activityRunId]);
  useEffect(() => {
    void load();
  }, [load]);
  const attempt = context?.attempts.find(
    (entry) =>
      entry.id === attemptId &&
      (!pinned ||
        (context.activityRunId === pinned.activityRunId &&
          entry.submissionId === pinned.submissionId &&
          entry.projectVersionId === pinned.projectVersionId)),
  );
  const latest = attempt?.results[0] ?? null;
  const frozen = loadedSubmission?.submissionId === attempt?.submissionId ? loadedSubmission : null;
  const submittedProject = frozen && 'projectVersionId' in frozen ? frozen : null;
  const copyProjectId = submittedProject?.projectId;
  const copyVersionId = submittedProject?.projectVersionId;
  const copySubmissionId = submittedProject?.submissionId;
  const copyAttemptId =
    !readOnly && !pinned && attempt && attempt.projectVersionId === copyVersionId
      ? attempt.id
      : null;
  const copySource = useMemo(
    () =>
      copyAttemptId && copySubmissionId && copyVersionId
        ? {
            kind: 'submission' as const,
            attemptId: copyAttemptId,
            submissionId: copySubmissionId,
            projectVersionId: copyVersionId,
          }
        : null,
    [copyAttemptId, copySubmissionId, copyVersionId],
  );
  useEffect(() => {
    setFrozen(null);
    setError(null);
    setFeedback(latest?.feedback ?? '');
    setPoints(latest?.points == null ? '' : String(latest.points));
    setReason('');
    if (!attempt?.submissionId || !attemptId) return;
    let active = true;
    void api.exactLearningSubmission(classroomId, attemptId).then((result) => {
      if (!active) return;
      if (!result.ok) {
        setError(result.error.message);
      } else if (
        !pinned ||
        ('projectVersionId' in result.data &&
          result.data.submissionId === pinned.submissionId &&
          result.data.projectVersionId === pinned.projectVersionId)
      ) {
        setFrozen(result.data);
      } else {
        setError('Сохранённая сдача не совпадает с выбранной работой.');
      }
    });
    return () => {
      active = false;
    };
  }, [
    classroomId,
    attemptId,
    attempt?.submissionId,
    latest?.id,
    latest?.feedback,
    latest?.points,
    submissionRevision,
    pinned,
  ]);
  async function review(decision: 'accepted' | 'changes_requested' | 'incomplete' | 'excused') {
    if (readOnly || !attempt || !context || !frozen || busy) return;
    const input = {
      decision,
      points: decision === 'accepted' && context.resultMode === 'graded' ? Number(points) : null,
      feedback: feedback.trim() || null,
      reason: reason.trim() || null,
      expectedResultId: latest?.id ?? null,
    };
    const payload = JSON.stringify({ attemptId: attempt.id, ...input });
    if (request.current?.payload !== payload)
      request.current = { payload, id: crypto.randomUUID() };
    setBusy(true);
    setError(null);
    const result = await api.reviewLearningAttempt(classroomId, attempt.id, {
      ...input,
      requestId: request.current.id,
    });
    if (!result.ok) {
      setBusy(false);
      setError(result.error.message);
      return;
    }
    await load();
    await onChanged?.();
    setBusy(false);
  }
  const terminal =
    attempt?.state === 'closed' && latest !== null && latest.decision !== 'changes_requested';
  const canReview = attempt && (['submitted', 'evaluating'].includes(attempt.state) || terminal);
  const numeric = Number(points);
  useEffect(() => {
    if (!navigationGuard) return;
    navigationGuard.current = () => {
      if (busy) return false;
      const changed =
        canReview &&
        frozen &&
        (feedback !== (latest?.feedback ?? '') ||
          reason !== '' ||
          points !== (latest?.points == null ? '' : String(latest.points)));
      return !changed || window.confirm('Перейти без сохранения оценки и отзыва?');
    };
    return () => {
      navigationGuard.current = null;
    };
  });
  return (
    <section className="gradebook-detail" aria-label="Проверка сдачи">
      <header>
        <div>
          <h3>
            {item.displayLabel} ·{' '}
            {pinned ? (context?.title ?? item.assignmentTitle) : item.assignmentTitle}
          </h3>
          {!pinned && (
            <p>
              {readOnly
                ? 'Ученик удалён из класса. Сдача доступна для просмотра.'
                : 'Проверяется зафиксированная сдача.'}
            </p>
          )}
        </div>
        <button ref={backToProject} className="btn-secondary" onClick={onClose}>
          {pinned ? 'К работе' : 'Закрыть проверку'}
        </button>
      </header>
      {error ? (
        <p role="alert">
          {error}{' '}
          {!context || (attempt?.submissionId && !frozen) ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => {
                if (!context) void load();
                else setSubmissionRevision((value) => value + 1);
              }}
            >
              Повторить
            </button>
          ) : null}
        </p>
      ) : null}
      {!context && !error ? <p>Загружаем историю…</p> : null}
      {context ? (
        <>
          <p>{context.instructions}</p>
          {!readOnly && !pinned ? (
            <>
              <LearningConditions
                classroomId={classroomId}
                assignmentId={item.assignmentId}
                onChanged={() => void onChanged?.()}
              />
              <LearningConditions
                classroomId={classroomId}
                assignmentId={item.assignmentId}
                seatId={item.seatId}
                onChanged={() => void onChanged?.()}
              />
            </>
          ) : null}
          <p>
            {context.resultMode === 'graded'
              ? `Баллы: максимум ${context.maxPoints}`
              : context.resultMode === 'completion'
                ? 'Выполнение без баллов'
                : 'Без числовой оценки'}{' '}
            · Выбор результата: {POLICIES[context.selectionPolicy] ?? context.selectionPolicy}
          </p>
          {context.resultMode === 'graded' ? (
            <p>
              {context.gradingScheme
                ? `Шкала «${context.gradingScheme.title}», версия ${context.gradingScheme.version}, закреплена при назначении.`
                : 'Шкала не задана: в журнале будут исходные баллы, без скрытого перевода в оценки.'}
            </p>
          ) : null}
          {!pinned && (
            <label>
              Попытка{' '}
              <select
                aria-label="Попытка"
                value={attemptId ?? ''}
                onChange={(event) => setAttemptId(event.target.value)}
              >
                {context.attempts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.number} · {LABELS[a.state] ?? a.state}
                    {a.revisionOfAttemptId ? ' · доработка' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!attempt &&
            (pinned ? (
              <p role="alert">Сохранённая сдача недоступна для проверки.</p>
            ) : attemptId ? (
              <p role="alert">Выбранная попытка недоступна. Выберите другую попытку.</p>
            ) : (
              <p>Ученик ещё не начал работу.</p>
            ))}
          {attempt && !attempt.submissionId ? (
            <p>Попытка в работе. Оценивать несданный черновик нельзя.</p>
          ) : null}
          {frozen && attempt ? (
            <div className="gradebook-exact">
              <p>
                <strong>Сданная версия</strong> · ревизия сохранения{' '}
                {frozen.sourceRevision ?? 'не записана в legacy'} · попытка {attempt?.number}
              </p>
              {frozen.kind === 'quiz' ? (
                <div className="quiz-player" data-testid="submission-quiz-answers">
                  <p>
                    Автоматические баллы: {frozen.autoPoints}
                    {frozen.manualPending
                      ? ' · требуется проверка развёрнутых ответов; итог ещё не выставлен'
                      : ''}
                  </p>
                  {frozen.questions.map((question, index) => (
                    <fieldset key={question.id} disabled>
                      <legend>
                        {index + 1}.{' '}
                        {question.promptBlocks.map((block) => block.text ?? '').join('\n')}
                      </legend>
                      <QuizQuestionFields
                        question={question}
                        answer={frozen.answers[question.id]}
                        disabled
                        onChange={() => undefined}
                      />
                    </fieldset>
                  ))}
                </div>
              ) : frozen.kind === 'file' ? (
                <p data-testid="submission-file">
                  <a
                    download
                    href={`/api/learning/file/classes/${encodeURIComponent(classroomId)}/attempts/${encodeURIComponent(attempt.id)}/files/${encodeURIComponent(frozen.file.id)}`}
                    style={{ overflowWrap: 'anywhere' }}
                  >
                    Скачать {frozen.file.name}
                  </a>{' '}
                  · {frozen.file.sizeBytes.toLocaleString('ru-RU')} Б
                </p>
              ) : frozen.kind === 'essay' ? (
                <EssayReview
                  key={attempt.id}
                  text={frozen.text}
                  instructions={context.instructions}
                  classroomId={classroomId}
                  attemptId={attempt.id}
                />
              ) : (
                <>
                  {!pinned && (
                    <code data-testid="submission-version-id">{frozen.projectVersionId}</code>
                  )}
                  <FrozenProjectPreview
                    key={[attempt.id, frozen.submissionId, frozen.projectVersionId].join(':')}
                    submission={frozen}
                    initiallyOpen={Boolean(pinned)}
                  />
                  {copySource && copyProjectId ? (
                    <ClassroomPrivateCopyAction
                      key={`${copyProjectId}:${copySource.attemptId}:${copySource.projectVersionId}`}
                      classroomId={classroomId}
                      seatId={item.seatId}
                      projectId={copyProjectId}
                      source={copySource}
                    />
                  ) : null}
                </>
              )}
              <details>
                <summary>Содержимое и контрольная сумма сдачи</summary>
                {pinned && 'projectVersionId' in frozen && (
                  <code data-testid="submission-version-id">{frozen.projectVersionId}</code>
                )}
                <p>{frozen.digest}</p>
                {frozen.kind !== 'essay' && frozen.kind !== 'quiz' && frozen.kind !== 'file' ? (
                  <pre>{JSON.stringify(frozen.document, null, 2)}</pre>
                ) : null}
              </details>
            </div>
          ) : null}
          {!readOnly && canReview && frozen ? (
            <div className="gradebook-review">
              {context.resultMode === 'graded' ? (
                <label>
                  Баллы из {context.maxPoints}
                  <input
                    aria-label={`Баллы из ${context.maxPoints}`}
                    type="number"
                    min="0"
                    max={context.maxPoints ?? undefined}
                    step="1"
                    value={points}
                    onChange={(e) => setPoints(e.target.value)}
                    disabled={busy}
                  />
                </label>
              ) : null}
              <label>
                Отзыв
                <textarea
                  maxLength={8000}
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                  disabled={busy}
                />
              </label>
              <label>
                Причина возврата или исправления
                <input
                  maxLength={1000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  disabled={busy}
                />
              </label>
              <div className="gradebook-review-actions">
                {!latest ||
                (latest.decision === 'accepted' && context.attempts[0]?.id === attempt.id) ? (
                  <button
                    className="btn-secondary"
                    disabled={busy || !reason.trim()}
                    onClick={() => void review('changes_requested')}
                  >
                    Вернуть на доработку
                  </button>
                ) : null}
                <button
                  className="btn-primary"
                  disabled={
                    busy ||
                    (!!latest && !reason.trim()) ||
                    (context.resultMode === 'graded' &&
                      (points === '' ||
                        !Number.isInteger(numeric) ||
                        numeric < 0 ||
                        numeric > (context.maxPoints ?? 0)))
                  }
                  onClick={() => void review('accepted')}
                >
                  {latest
                    ? 'Исправить результат'
                    : context.resultMode === 'graded'
                      ? 'Принять и оценить'
                      : 'Принять выполнение'}
                </button>
              </div>
            </div>
          ) : null}
          {!readOnly && attempt && terminal && context.selectionPolicy === 'teacher_selected' ? (
            <button
              className="btn-secondary"
              disabled={busy || !reason.trim()}
              onClick={async () => {
                setBusy(true);
                const result = await api.selectLearningAttempt(
                  classroomId,
                  context.participationId,
                  {
                    attemptId: attempt.id,
                    expectedAttemptId: context.teacherSelectedAttemptId,
                    reason: reason.trim(),
                    requestId: crypto.randomUUID(),
                  },
                );
                setBusy(false);
                if (!result.ok) setError(result.error.message);
                else {
                  await load();
                  await onChanged?.();
                }
              }}
            >
              Выбрать эту попытку для журнала
            </button>
          ) : null}
          {attempt?.results.length ? (
            <details open>
              <summary>История официальных решений</summary>
              <ol>
                {attempt.results.map((r) => (
                  <li key={r.id}>
                    <strong>
                      Ревизия {r.revision} · {LABELS[r.decision ?? ''] ?? r.decision}
                    </strong>
                    {r.points !== null ? (
                      <span>
                        {' '}
                        · {r.points}/{r.maxPoints}
                      </span>
                    ) : null}
                    <p>{r.feedback}</p>
                    <small>
                      {r.reason} · {new Date(r.publishedAt).toLocaleString()}
                    </small>
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

type GradebookStudentNavigation = {
  onChanged?: (() => void) | undefined;
  classroomId: string;
  canAssign: boolean;
  onOpenStudent?: ((seatId: string) => void) | undefined;
};

export function ClassroomGradebook(props: GradebookStudentNavigation): JSX.Element {
  return <JournalModes key={props.classroomId} {...props} />;
}

function JournalModes({
  classroomId,
  canAssign,
  onOpenStudent,
  onChanged,
}: GradebookStudentNavigation): JSX.Element {
  const destination = useLearningDestination();
  const [mode, setMode] = useState<'manual' | 'assignments'>(() =>
    destination.assignment ? 'assignments' : 'manual',
  );
  useEffect(() => {
    if (destination.assignment) setMode('assignments');
  }, [destination.assignment, destination.attempt, destination.seat]);
  const controls = (
    <nav className="manual-journal-modes" aria-label="Режим журнала">
      <button
        className="btn-secondary"
        aria-pressed={mode === 'manual'}
        onClick={() => setMode('manual')}
      >
        По датам
      </button>{' '}
      <button
        className="btn-secondary"
        aria-pressed={mode === 'assignments'}
        onClick={() => setMode('assignments')}
      >
        Задания
      </button>
    </nav>
  );
  return (
    <div className="classroom-tab-panel">
      {mode === 'assignments' ? controls : null}
      {mode === 'manual' ? (
        <ManualClassroomJournal
          classroomId={classroomId}
          modeControl={controls}
          onOpenStudent={onOpenStudent}
        />
      ) : (
        <AssignedClassroomGradebook
          canAssign={canAssign}
          onChanged={onChanged}
          classroomId={classroomId}
          onOpenStudent={onOpenStudent}
        />
      )}
    </div>
  );
}

function readHiddenColumns(key: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function AssignedClassroomGradebook({
  classroomId,
  canAssign,
  onOpenStudent,
  onChanged,
}: GradebookStudentNavigation): JSX.Element {
  const [items, setItems] = useState<GradebookEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<GradebookEntry | null>(null);
  const [detailEpoch, setDetailEpoch] = useState(0);
  const reviewGuard = useRef<(() => boolean) | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('waiting');
  const [search, setSearch] = useState('');
  const [course, setCourse] = useState('');
  const [showQueue, setShowQueue] = useState(false);
  const [columnsPreference, setColumnsPreference] = useState<{
    key: string | null;
    hidden: string[];
  } | null>(null);
  const hiddenColumns = columnsPreference?.hidden ?? [];
  const openedFrom = useRef<HTMLButtonElement | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const matrixRef = useJournalMatrix();
  const pendingRead = useRef<AbortController | null>(null);
  function refreshAfterChange() {
    onChanged?.();
    return reload();
  }
  useEffect(() => {
    const detail = detailRef.current;
    if (!detail) return;
    detail.focus({ preventScroll: true });
    const portalBottom =
      detail.closest('.portal-shell')?.querySelector('.portal-header')?.getBoundingClientRect()
        .bottom ?? 0;
    const top = detail.getBoundingClientRect().top;
    if (top < portalBottom || top > window.innerHeight - 80) {
      detail.scrollIntoView({ block: 'start' });
    }
  }, [detailEpoch]);
  useEffect(() => {
    const controller = new AbortController();
    const unsubscribe = onSessionLoggedOut(() => {
      controller.abort();
      setColumnsPreference(null);
    });
    void api.me(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      const accountId = result.ok && result.data.authenticated ? result.data.account.id : null;
      const key = accountId ? `asa-journal-columns:v1:${accountId}:${classroomId}` : null;
      setColumnsPreference({ key, hidden: key ? readHiddenColumns(key) : [] });
    });
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [classroomId]);

  function updateHiddenColumns(hidden: string[]) {
    if (!columnsPreference) return;
    const { key } = columnsPreference;
    setColumnsPreference({ key, hidden });
    if (!key) return;
    try {
      if (hidden.length) localStorage.setItem(key, JSON.stringify(hidden));
      else localStorage.removeItem(key);
    } catch {
      // The current view still works if the browser blocks persistence.
    }
  }

  const destination = useLearningDestination();
  const openedDestination = useRef('');
  useEffect(() => {
    const key = JSON.stringify([
      destination.assignment,
      destination.seat,
      destination.attempt,
      destination.courseRun,
      destination.lesson,
    ]);
    if (openedDestination.current === key || !destination.assignment || !items) return;
    const match = items.find(
      (item) => item.assignmentId === destination.assignment && item.seatId === destination.seat,
    );
    if (match) {
      setReviewFilter(reviewState(match) === 'waiting' ? 'waiting' : 'all');
      setOpened(match);
      setCourse(match.courseRunId ?? 'direct');
      setDetailEpoch((value) => value + 1);
      openedDestination.current = key;
    }
  }, [
    items,
    destination.assignment,
    destination.seat,
    destination.attempt,
    destination.courseRun,
    destination.lesson,
  ]);
  const reload = useCallback(async () => {
    // A confirmed change must supersede any pre-change snapshot.
    pendingRead.current?.abort();
    const request = new AbortController();
    pendingRead.current = request;
    const result = await api.classroomGradebook(classroomId, request.signal);
    if (request.signal.aborted) return;
    pendingRead.current = null;
    if (result.ok) {
      const nextItems = result.data.items;
      setItems(nextItems);
      setError(null);
      setOpened(
        (current) =>
          current &&
          (nextItems.find(
            (item) =>
              item.seatId === current.seatId &&
              item.assignmentId === current.assignmentId &&
              Boolean(item.removedFromClass) === Boolean(current.removedFromClass),
          ) ??
            null),
      );
    } else setError(result.error.message);
  }, [classroomId]);
  useEffect(() => {
    // Focus and visibility often fire together. A slow read should still be
    // able to finish when its duration exceeds the refresh interval.
    const refresh = () => {
      if (document.visibilityState !== 'hidden' && !pendingRead.current) void reload();
    };
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      pendingRead.current?.abort();
      pendingRead.current = null;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [reload]);
  const courses = useMemo(
    () => [
      ...new Map(
        (items ?? [])
          .filter((item) => item.courseRunId)
          .map((item) => [item.courseRunId!, item.courseTitle ?? 'Курс']),
      ).entries(),
    ],
    [items],
  );
  const columns = useMemo(
    () => [
      ...new Map(
        (items ?? [])
          .filter(
            (item) =>
              !course || (course === 'direct' ? !item.courseRunId : item.courseRunId === course),
          )
          .map((item) => [item.assignmentId, item.assignmentTitle]),
      ).entries(),
    ],
    [items, course],
  );
  const activeItems = useMemo(
    () => (items ?? []).filter((item) => !item.removedFromClass),
    [items],
  );
  const { students, cells, awaiting } = useMemo(() => {
    const labels = new Map<string, string>();
    const cells = new Map<string, GradebookEntry>();
    const awaiting: GradebookEntry[] = [];
    for (const item of activeItems) {
      labels.set(item.seatId, item.displayLabel);
      cells.set(`${item.seatId}:${item.assignmentId}`, item);
      if (
        !item.canonicalState?.flags.includes('legacy_unresolved') &&
        ['submitted', 'waiting_review', 'evaluating'].includes(item.state)
      )
        awaiting.push(item);
    }
    return { students: [...labels], cells, awaiting };
  }, [activeItems]);
  const query = search.toLowerCase();
  const rows = query
    ? students.filter(([, label]) => label.toLowerCase().includes(query))
    : students;
  const hidden = new Set(hiddenColumns);
  const visibleColumns = columns.filter(([id]) => !hidden.has(id));
  const queue = useMemo(
    () =>
      showQueue
        ? awaiting
            .filter(
              (item) =>
                item.displayLabel.toLowerCase().includes(query) &&
                (!course ||
                  (course === 'direct' ? !item.courseRunId : item.courseRunId === course)),
            )
            .sort((left, right) => {
              if (!left.submittedAt) return right.submittedAt ? 1 : 0;
              if (!right.submittedAt) return -1;
              return left.submittedAt.localeCompare(right.submittedAt);
            })
        : [],
    [showQueue, awaiting, query, course],
  );

  const showReports = !showQueue && rows.length > 0 && visibleColumns.length > 0 && !error;
  const summary =
    showReports && course && course !== 'direct'
      ? practiceSummary(course, rows, visibleColumns, cells)
      : [];
  async function exportWorkbook() {
    setExportError(false);
    setExporting(true);
    try {
      downloadCourseJournal(await courseJournalXlsx(rows, visibleColumns, cells, stateLabel));
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  }

  const neighbours = useMemo(
    () =>
      opened && !opened.removedFromClass && opened.canonicalState?.activityRunId
        ? reviewNeighbours(activeItems, opened, reviewFilter, query)
        : null,
    [activeItems, opened, reviewFilter, query],
  );
  function moveReview(item?: GradebookEntry) {
    if (!item || !(reviewGuard.current?.() ?? true)) return;
    setOpened(item);
    setDetailEpoch((value) => value + 1);
  }
  function openWork(item: GradebookEntry, trigger: HTMLButtonElement) {
    if (!(reviewGuard.current?.() ?? true)) return;
    setReviewFilter(reviewState(item) === 'waiting' ? 'waiting' : 'all');
    openedFrom.current = trigger;
    setOpened(item);
    setDetailEpoch((value) => value + 1);
  }

  // A URL is a focus hint. Only a row returned by the journal can supply
  // a class assignment or course identifier for the return link.
  const source = opened && destination.assignment === opened.assignmentId ? opened : null;
  const returnParams = source?.courseRunId
    ? new URLSearchParams({
        courseRun: source.courseRunId,
        ...(destination.courseRun === source.courseRunId && destination.lesson
          ? { lesson: destination.lesson }
          : {}),
      })
    : source
      ? new URLSearchParams({ classwork: source.assignmentId })
      : null;
  const fromReviews =
    !!source && new URLSearchParams(window.location.hash.split('?')[1]).get('from') === 'reviews';
  function closeWork() {
    if (!(reviewGuard.current?.() ?? true)) return;
    setOpened(null);
    if (openedFrom.current?.isConnected) openedFrom.current.focus();
    openedFrom.current = null;
  }
  return (
    <section className="classroom-tab-panel gradebook-panel">
      <header className="gradebook-heading">
        <div>
          <h2>Журнал</h2>
          <p>
            {showQueue
              ? 'Сданные работы, ожидающие проверки.'
              : 'Строки — ученики, столбцы — назначенные работы.'}
          </p>
        </div>
        <button
          type="button"
          className="btn-secondary"
          aria-pressed={showQueue}
          disabled={items === null}
          onClick={() => setShowQueue((value) => !value)}
        >
          {showQueue ? 'К таблице оценок' : `Ждут проверки: ${awaiting.length}`}
        </button>
      </header>
      {canAssign ? (
        <ClassroomAssignmentIssuer
          classroomId={classroomId}
          archived={false}
          onAssigned={() => {
            setShowQueue(false);
            setCourse('');
            setSearch('');
            void refreshAfterChange();
          }}
        />
      ) : null}
      {error ? (
        <p role="alert">
          {error}
          <button onClick={() => void reload()}>Повторить</button>
        </p>
      ) : null}
      <div className="gradebook-filters">
        <label>
          Найти ученика{' '}
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <label>
          Курс в журнале{' '}
          <select value={course} onChange={(e) => setCourse(e.target.value)}>
            <option value="">Все работы</option>
            <option value="direct">Отдельные задания</option>
            {courses.map(([id, title]) => (
              <option key={id} value={id}>
                {title}
              </option>
            ))}
          </select>
        </label>
        {showReports && canAssign ? (
          <>
            <button
              type="button"
              className="btn-secondary"
              title="Только видимые ученики и работы"
              onClick={() =>
                downloadCourseJournal(courseJournalCsv(rows, visibleColumns, cells, stateLabel))
              }
            >
              Скачать журнал CSV
            </button>
            <button
              type="button"
              className="btn-secondary"
              title="Только видимые ученики и работы"
              disabled={exporting}
              onClick={() => void exportWorkbook()}
            >
              {exporting ? 'Готовим файл…' : 'Скачать XLSX'}
            </button>
          </>
        ) : null}
      </div>
      {exportError && (
        <p role="alert">Не удалось создать файл Excel. Повторите или скачайте CSV.</p>
      )}
      {showReports && <JournalReconciliation rows={rows} columns={visibleColumns} cells={cells} />}
      {summary.length > 0 && (
        <details className="course-practice-summary">
          <summary>Сводка по практикам · учеников: {summary.length}</summary>
          <p>
            Показаны только видимые работы. Освобождения и чтение материалов в число обязательных
            практик не входят.
          </p>
          <ul>
            {summary.map((row) => (
              <li key={row.seat}>
                <strong>{row.name}</strong>
                <span>
                  {row.assigned
                    ? `Выполнено: ${row.completed} из ${row.assigned}`
                    : 'Нет обязательных практик'}
                </span>
                {row.waiting > 0 && <span>На проверке: {row.waiting}</span>}
                {row.returned > 0 && <span>На доработке: {row.returned}</span>}
                {row.excused > 0 && <span>Освобождений: {row.excused}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!showQueue && columnsPreference && columns.length ? (
        <details className="gradebook-column-picker">
          <summary>
            Столбцы журнала{hiddenColumns.length > 0 ? ` · скрыто: ${hiddenColumns.length}` : ''}
          </summary>
          <fieldset className="learning-learner-picker">
            <legend>Видны в моей таблице</legend>
            {columns.map(([id, title]) => (
              <label key={id}>
                <input
                  type="checkbox"
                  aria-label={`Показывать столбец: ${title}`}
                  checked={!hidden.has(id)}
                  onChange={(event) => {
                    const visible = event.currentTarget.checked;
                    updateHiddenColumns(
                      visible
                        ? hiddenColumns.filter((value) => value !== id)
                        : [...hiddenColumns, id],
                    );
                  }}
                />
                {title}
              </label>
            ))}
          </fieldset>
          {hiddenColumns.length > 0 ? (
            <button type="button" className="btn-secondary" onClick={() => updateHiddenColumns([])}>
              Показать все столбцы
            </button>
          ) : null}
        </details>
      ) : null}
      {!items ? (
        error ? null : (
          <p>Загружаем журнал…</p>
        )
      ) : showQueue ? (
        <section aria-label="Работы на проверку">
          {queue.length ? (
            <ul className="gradebook-review-queue">
              {queue.map((item) => (
                <li key={`${item.seatId}:${item.assignmentId}`}>
                  <div>
                    <strong>{item.assignmentTitle}</strong>
                    <span>
                      {item.displayLabel}
                      {item.courseTitle ? ` · ${item.courseTitle}` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn-secondary"
                    aria-label={`Проверить: ${item.assignmentTitle} · ${item.displayLabel}`}
                    onClick={(event) => openWork(item, event.currentTarget)}
                  >
                    Проверить
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>{awaiting.length ? 'По выбранным фильтрам работ нет.' : 'Работ на проверку нет.'}</p>
          )}
        </section>
      ) : !items.length ? (
        <p>Здесь появятся работы и оценки.</p>
      ) : (
        <div
          ref={matrixRef}
          className="gradebook-matrix-scroll journal-matrix-scroll"
          tabIndex={0}
          role="region"
          aria-label="Прокрутка журнала"
        >
          <table
            className="gradebook-matrix"
            style={{
              width: `calc(var(--gradebook-name-width) + ${visibleColumns.length} * var(--gradebook-work-width))`,
            }}
          >
            <caption>Журнал работ класса</caption>
            <colgroup>
              <col className="gradebook-name-column" />
              {visibleColumns.map(([id]) => (
                <col key={id} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Ученик</th>
                {visibleColumns.map(([id, title]) => (
                  <th scope="col" key={id}>
                    <span className="gradebook-column-title" title={title}>
                      {title}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([seat, label]) => (
                <tr key={seat}>
                  <th scope="row">
                    {onOpenStudent ? (
                      <button
                        type="button"
                        className="classroom-journal-student-link"
                        onClick={() => onOpenStudent(seat)}
                        aria-label={'Открыть профиль ученика: ' + label}
                      >
                        {label}
                      </button>
                    ) : (
                      label
                    )}
                  </th>
                  {visibleColumns.map(([assignment, title]) => {
                    const item = cells.get(`${seat}:${assignment}`);
                    return (
                      <td key={assignment}>
                        {item ? (
                          <button
                            className="gradebook-cell"
                            aria-label={`${label} · ${title} · ${stateLabel(item)}`}
                            disabled={item.state === 'not_applicable'}
                            onClick={(event) => openWork(item, event.currentTarget)}
                          >
                            <strong>
                              {score(item) ?? (item.state === 'completed' ? 'Без оценки' : '—')}
                            </strong>
                            <span>{stateLabel(item)}</span>
                            {item.canonicalState?.flags.includes('legacy_unresolved') ? (
                              <small>
                                Историческая сдача: точное immutable evidence не восстановлено
                              </small>
                            ) : null}
                            {item.attemptNumber ? (
                              <small>Попытка {item.attemptNumber}</small>
                            ) : null}
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {opened ? (
        <div
          ref={detailRef}
          className={
            fromReviews ? 'gradebook-detail-target from-reviews' : 'gradebook-detail-target'
          }
          tabIndex={-1}
        >
          {fromReviews ? (
            <a className="classroom-back" href="#/challenges?view=review">
              ← К работам на проверку
            </a>
          ) : returnParams ? (
            <a
              className="classroom-back"
              href={`#/classrooms/${encodeURIComponent(classroomId)}?${returnParams}`}
            >
              {returnParams.has('lesson')
                ? '← К уроку'
                : source?.courseRunId
                  ? '← К курсу'
                  : '← К заданию'}
            </a>
          ) : null}
          {neighbours &&
          activeItems.some(
            (row) =>
              row.assignmentId === opened.assignmentId &&
              row.seatId !== opened.seatId &&
              reviewState(row) !== null,
          ) ? (
            <nav aria-label="Проверка одной работы" className="course-review-navigation">
              <strong>{opened.assignmentTitle}</strong>
              <label>
                Статус работ
                <select
                  value={reviewFilter}
                  onChange={(e) => setReviewFilter(e.target.value as ReviewFilter)}
                >
                  {Object.entries(reviewFilters).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Ученик · {neighbours.filtered.length}
                <select
                  value={opened.seatId}
                  onChange={(e) =>
                    moveReview(neighbours.filtered.find((item) => item.seatId === e.target.value))
                  }
                >
                  {!neighbours.filtered.includes(opened) && (
                    <option value={opened.seatId}>
                      {opened.displayLabel} · {stateLabel(opened)}
                    </option>
                  )}
                  {neighbours.filtered.map((row) => (
                    <option value={row.seatId} key={row.seatId}>
                      {row.displayLabel} · {stateLabel(row)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="btn-secondary"
                disabled={!neighbours.previous}
                onClick={() => moveReview(neighbours.previous)}
              >
                ← Предыдущая работа
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={!neighbours.next}
                onClick={() => moveReview(neighbours.next)}
              >
                Следующая работа →
              </button>
            </nav>
          ) : null}
          {opened.canonicalState?.activityRunId ? (
            <ReviewDetail
              navigationGuard={reviewGuard}
              key={`${opened.seatId}:${opened.assignmentId}:${detailEpoch}`}
              classroomId={classroomId}
              item={opened}
              readOnly={opened.removedFromClass === true}
              onChanged={refreshAfterChange}
              onClose={closeWork}
            />
          ) : (
            <LegacyLearningReview
              key={`${opened.seatId}:${opened.assignmentId}:${detailEpoch}`}
              classroomId={classroomId}
              item={opened}
              readOnly={opened.removedFromClass === true}
              onChanged={refreshAfterChange}
              onClose={closeWork}
            />
          )}
        </div>
      ) : null}
    </section>
  );
}
