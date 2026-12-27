import { LessonAnswer } from './InteractiveLesson';
import { effectiveDeadline, publishedMark } from '../learning/learner-next-action';
import { EssayResponseEditor } from './EssayResponseEditor';
import { QuizResponsePlayer } from './QuizResponsePlayer';
import { FileResponseEditor } from './FileResponseEditor';
import { openAssignmentWork, submitSavedAssignment } from '../learning/submit-saved-assignment';
import { useEffect, useRef, useState } from 'react';
import type { SeatAssignment } from '../api';
import { AssignmentView } from './AssignmentView';
import { useLearningDestination } from '../learning/use-learning-destination';
import { useSchoolTime } from './school-time';
import { AtomicLearningStarter } from '../learning/atomic-learning-start';
import './study-reading-page.css';
import {
  canonicalLearningClass,
  canonicalLearningLabel,
  canonicalSubmissionLocked,
} from '../learning/canonical-learning-presentation';

/** The seat and account APIs return the same work. Keep the page and response guard identical. */
export function StudentAssignmentList({
  items,
  onOpenProject,
  reload,
  source,
}: {
  readonly items: readonly (SeatAssignment & { classroomTitle?: string })[];
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
  readonly reload: () => Promise<void>;
  readonly source: 'seat' | 'account';
}): JSX.Element {
  const [busy, setBusy] = useState<string | null>(null);
  const starter = useRef(new AtomicLearningStarter());
  // Which task is being read. One at a time: a learner is doing one thing.
  const [openId, setOpenId] = useState<string | null>(null);
  const responseGuard = useRef<(() => boolean) | null>(null);
  const registerResponseGuard = (_id: string, guard: (() => boolean) | null) => {
    responseGuard.current = guard;
  };
  function openAssignment(id: string | null) {
    if (id === openId || responseGuard.current?.() === false) return;
    focusedAssignment.current = null;
    setOpenId(id);
  }
  const destination = useLearningDestination();
  const focusedAssignment = useRef<string | null>(null);
  const focusRequested = (button: HTMLButtonElement | null) => {
    if (!button || !openId || openId === focusedAssignment.current) return;
    focusedAssignment.current = openId;
    button.focus({ preventScroll: true });
    button.scrollIntoView?.({ block: 'nearest' });
  };
  useEffect(() => {
    if (destination.assignment) openAssignment(destination.assignment);
  }, [destination.assignment]);
  const [error, setError] = useState<string | null>(null);
  const time = useSchoolTime();
  async function start(assignment: SeatAssignment): Promise<void> {
    setBusy(assignment.id);
    setError(null);
    const started = await starter.current.start(assignment.activityRunId);
    if (started === null) return;
    setBusy(null);
    if (!started.ok) {
      setError(started.error.message || 'Не удалось начать задание.');
      return;
    }
    await reload();
    onOpenProject(started.data.projectId, assignment.moduleKey);
  }

  const response = useRef<HTMLDivElement>(null);
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <ul
        className="student-assignment-list"
        data-testid={source === 'seat' ? 'seat-assignments' : 'attended-assignments'}
      >
        {items.map((assignment) => {
          const open = assignment.id === openId;
          const due = effectiveDeadline(assignment);
          const type = assignment.activityKind;
          const kind =
            type === 'essay'
              ? 'Письменный ответ'
              : type === 'file'
                ? 'Файловый ответ'
                : type === 'quiz'
                  ? 'Тест'
                  : 'Проект';
          const hasResponse = Boolean(
            assignment.activityRunId &&
            (type === 'file' ||
              type === 'quiz' ||
              (type === 'essay' && assignment.activityVersionId)),
          );
          const mark = publishedMark(assignment.canonicalState);
          return (
            <li
              key={assignment.id}
              className={open ? 'is-open' : undefined}
              onClick={(event) => {
                // Once open, a click or a selection inside the text, image, or controls
                // must never collapse the article and destroy the current answer.
                if (!open && !(event.target as Element).closest('button, a'))
                  openAssignment(assignment.id);
              }}
            >
              <header className="student-assignment-head">
                {!open && assignment.sampleImage ? (
                  <img
                    className="seat-assignment-sample"
                    src={assignment.sampleImage}
                    alt={'Образец: ' + assignment.title}
                    width={72}
                    height={72}
                    loading="lazy"
                  />
                ) : null}
                <div className="student-assignment-heading">
                  <div className="student-assignment-meta">
                    <span className="student-assignment-kind">{kind}</span>
                    {assignment.classroomTitle && <span>{assignment.classroomTitle}</span>}
                    <span>{due ? 'Сдать до ' + time.longDateTime(due) : 'Без срока'}</span>
                    {assignment.status === 'closed' ? <span>Задание закрыто</span> : null}
                    <span
                      className={
                        'seat-assignment-state' +
                        (canonicalLearningClass(assignment.canonicalState) ||
                          (assignment.submittedAt
                            ? ' is-done'
                            : assignment.projectId
                              ? ' is-working'
                              : ''))
                      }
                    >
                      {canonicalLearningLabel(assignment.canonicalState) ??
                        (assignment.submittedAt
                          ? 'Сдано ' + time.dateTime(assignment.submittedAt)
                          : assignment.projectId
                            ? 'В работе'
                            : 'Не начато')}
                      {mark ? ' · ' + mark : null}
                    </span>
                  </div>
                  <h3>
                    <button
                      type="button"
                      className="seat-assignment-open"
                      ref={open ? focusRequested : undefined}
                      aria-expanded={open}
                      onClick={() => openAssignment(open ? null : assignment.id)}
                    >
                      {assignment.title}
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 20 20"
                        width="19"
                        height="19"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                      >
                        <path d="m5 8 5 5 5-5" />
                      </svg>
                    </button>
                  </h3>
                </div>
                {open && hasResponse && (
                  <button
                    type="button"
                    className="btn-secondary student-response-jump"
                    onClick={() => {
                      response.current?.focus({ preventScroll: true });
                      response.current?.scrollIntoView?.({ block: 'start' });
                    }}
                  >
                    {type === 'quiz' ? 'К тесту ↓' : 'К ответу ↓'}
                  </button>
                )}
                {!open && hasResponse && (
                  <div className="seat-assignment-actions">
                    <button
                      type="button"
                      className="portal-create-button"
                      onClick={() => openAssignment(assignment.id)}
                    >
                      {type === 'essay'
                        ? 'Открыть письменный ответ'
                        : type === 'file'
                          ? 'Открыть файловый ответ'
                          : 'Открыть тест'}
                    </button>
                  </div>
                )}
              </header>
              {open && (
                <div className="seat-assignment-full">
                  <LessonAnswer.Provider
                    value={type === 'essay' ? (assignment.activityRunId ?? '') : ''}
                  >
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
                  </LessonAnswer.Provider>

                  {hasResponse && assignment.activityRunId && (
                    <div ref={response} className="student-response" tabIndex={-1}>
                      <h4>{type === 'quiz' ? 'Вопросы теста' : 'Ответ на задание'}</h4>
                      {type === 'essay' && assignment.activityVersionId ? (
                        <EssayResponseEditor
                          key={assignment.activityRunId}
                          activityRunId={assignment.activityRunId}
                          activityVersionId={assignment.activityVersionId ?? null}
                          onChanged={reload}
                          onRegisterLeaveGuard={registerResponseGuard}
                        />
                      ) : type === 'file' ? (
                        <FileResponseEditor
                          activityRunId={assignment.activityRunId}
                          activityVersionId={assignment.activityVersionId ?? null}
                          onChanged={reload}
                          onRegisterLeaveGuard={registerResponseGuard}
                        />
                      ) : type === 'quiz' ? (
                        <QuizResponsePlayer
                          key={assignment.activityRunId}
                          activityRunId={assignment.activityRunId}
                          renderedTaskBlocks={assignment.blocks ?? null}
                          onChanged={reload}
                          onRegisterLeaveGuard={registerResponseGuard}
                        />
                      ) : null}
                    </div>
                  )}
                </div>
              )}
              {!hasResponse && (
                <div className="seat-assignment-actions">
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
                          busy === assignment.id ||
                          assignment.status === 'closed' ||
                          (assignment.canonicalState
                            ? canonicalSubmissionLocked(assignment.canonicalState)
                            : assignment.submittedAt !== null)
                        }
                        onClick={async () => {
                          if (assignment.canonicalState?.workflowState === 'changes_requested') {
                            setError(await openAssignmentWork(assignment, onOpenProject));
                            return;
                          }
                          setBusy(assignment.id);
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
                  ) : type === 'essay' || type === 'quiz' || type === 'file' ? (
                    <p className="seat-assignment-unavailable" role="status">
                      Ответ пока недоступен. Обновите список заданий.
                    </p>
                  ) : assignment.activityRunId ? (
                    <button
                      type="button"
                      className="portal-create-button"
                      disabled={busy === assignment.id || assignment.status === 'closed'}
                      onClick={() => void start(assignment)}
                    >
                      {busy === assignment.id ? 'Открываем…' : 'Открыть'}
                    </button>
                  ) : (
                    <p className="seat-assignment-unavailable" role="status">
                      Начать новую работу по этому старому заданию пока нельзя. Уже начатая работа
                      остаётся доступной в списке.
                    </p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
