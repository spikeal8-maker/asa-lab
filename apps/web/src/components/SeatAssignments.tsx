import { effectiveDeadline, publishedMark } from '../learning/learner-next-action';
import { EssayResponseEditor } from './EssayResponseEditor';
import { QuizResponsePlayer } from './QuizResponsePlayer';
import { FileResponseEditor } from './FileResponseEditor';
import { openAssignmentWork, submitSavedAssignment } from '../learning/submit-saved-assignment';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type SeatAssignment } from '../api';
import { AssignmentView } from './AssignmentView';
import { useLearningDestination } from '../learning/use-learning-destination';
import { useSchoolTime } from './school-time';
import { AtomicLearningStarter } from '../learning/atomic-learning-start';
import './classroom-assignments.css';
import {
  canonicalLearningClass,
  canonicalLearningLabel,
  canonicalSubmissionLocked,
} from '../learning/canonical-learning-presentation';

/**
 * What the teacher has set, on the learner's own home page.
 *
 * "Начать" makes the learner a project of their own in the environment the
 * teacher chose and opens it — the same kind of project they make on their own,
 * so everything that already works for their work works for this. Nothing is
 * pressed to report progress: opening it is starting it.
 *
 * "Сдать" freezes evidence for review but does not delete or hide the learner's
 * project. A new numbered attempt opens only after the teacher requests changes.
 */
export function SeatAssignments({
  onOpenProject,
  reloadSignal = 0,
  onLoad,
}: {
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
  readonly reloadSignal?: number;
  /** undefined: pending, null: failed, number: successfully loaded row count. */
  readonly onLoad?: (count: number | null | undefined) => void;
}): JSX.Element | null {
  const [items, setItems] = useState<SeatAssignment[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const starter = useRef(new AtomicLearningStarter());
  // Which task is being read. One at a time: a learner is doing one thing.
  const [openId, setOpenId] = useState<string | null>(null);
  const fileGuard = useRef<(() => boolean) | null>(null);
  const registerFileGuard = (_id: string, guard: (() => boolean) | null) => {
    fileGuard.current = guard;
  };
  function openAssignment(id: string | null) {
    if (id === openId || fileGuard.current?.() === false) return;
    setOpenId(id);
  }
  const destination = useLearningDestination();
  const focusedAssignment = useRef<string | null>(null);
  const focusRequested = (button: HTMLButtonElement | null) => {
    if (
      !button ||
      !openId ||
      openId !== destination.assignment ||
      openId === focusedAssignment.current
    )
      return;
    focusedAssignment.current = openId;
    button.focus({ preventScroll: true });
    button.scrollIntoView?.({ block: 'center' });
  };
  useEffect(() => {
    if (destination.assignment) openAssignment(destination.assignment);
  }, [destination.assignment]);
  const [error, setError] = useState<string | null>(null);
  const time = useSchoolTime();
  const live = useRef(false);
  const request = useRef(0);
  const [loadError, setLoadError] = useState(false);

  const reload = useCallback(async () => {
    if (!live.current) return;
    const current = ++request.current;
    onLoad?.(undefined);
    try {
      const result = await api.seatAssignments();
      if (!live.current || current !== request.current) return;
      setLoadError(!result.ok);
      if (result.ok) setItems(result.data.items);
      onLoad?.(result.ok ? result.data.items.length : null);
    } catch {
      if (!live.current || current !== request.current) return;
      setLoadError(true);
      onLoad?.(null);
    }
  }, [onLoad]);

  useEffect(() => {
    live.current = true;
    void reload();
    return () => {
      live.current = false;
      request.current++;
    };
  }, [reload, reloadSignal]);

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

  const loadAlert = loadError && !onLoad ? <p role="alert">Не удалось загрузить задания.</p> : null;
  if (items === null || items.length === 0) return loadAlert;

  return (
    <section className="seat-assignments" aria-labelledby="seat-assignments-title">
      <h2 id="seat-assignments-title">Задания от преподавателя</h2>
      {loadAlert}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <ul data-testid="seat-assignments">
        {items.map((assignment) => (
          <li
            key={assignment.id}
            className={openId === assignment.id ? 'is-open' : undefined}
            // Нажатие в любое место карточки раскрывает задание. Заголовок
            // остаётся кнопкой ради клавиатуры и чтения с экрана, но искать
            // глазами, куда именно нажать, больше не нужно.
            onClick={(event) => {
              const target = event.target as HTMLElement;
              if (
                target.closest(
                  'button, a, input, label, textarea, select, summary, .quiz-player, .essay-response, .file-response',
                )
              )
                return;
              openAssignment(openId === assignment.id ? null : assignment.id);
            }}
          >
            {/* On a "make this" task the picture is half the brief: a paragraph
                about a castle is not the same as seeing one. */}
            {assignment.sampleImage ? (
              <img
                className="seat-assignment-sample"
                src={assignment.sampleImage}
                alt={`Образец: ${assignment.title}`}
                width={96}
                height={96}
                loading="lazy"
              />
            ) : null}
            <div className="seat-assignment-body">
              {/* The whole card opens it. A task is the thing on this page, so
                  reading it should not mean finding a small triangle. */}
              <button
                type="button"
                className="seat-assignment-open"
                ref={openId === assignment.id ? focusRequested : undefined}
                aria-expanded={openId === assignment.id}
                onClick={() => openAssignment(openId === assignment.id ? null : assignment.id)}
              >
                {assignment.title}
              </button>
              <span>
                {effectiveDeadline(assignment)
                  ? `Сдать до ${time.longDateTime(effectiveDeadline(assignment))}`
                  : 'Без срока'}
                {assignment.status === 'closed' ? ' · задание закрыто' : ''}
              </span>
              {/* Состояние работы словом и цветом. «Сдал и ничего не изменилось»
                  — первое, на что жалуется ребёнок, нажавший «Сдать». */}
              <span
                className={`seat-assignment-state${
                  canonicalLearningClass(assignment.canonicalState) ||
                  (assignment.submittedAt ? ' is-done' : assignment.projectId ? ' is-working' : '')
                }`}
              >
                {canonicalLearningLabel(assignment.canonicalState) ??
                  (assignment.submittedAt
                    ? `Сдано ${time.dateTime(assignment.submittedAt)}`
                    : assignment.projectId
                      ? 'В работе'
                      : 'Не начато')}
                {publishedMark(assignment.canonicalState)
                  ? ' · ' + publishedMark(assignment.canonicalState)
                  : null}
              </span>
              {openId === assignment.id ? (
                <div className="seat-assignment-full">
                  {/* Тот же вид задания, что у преподавателя и поверх редактора.
                      Рядом — своя работа: вернувшись через неделю, ребёнок
                      вспоминает, на чём остановился, не открывая редактор. */}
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
                  {assignment.activityKind === 'essay' &&
                  assignment.activityRunId &&
                  assignment.activityVersionId ? (
                    <EssayResponseEditor
                      key={assignment.activityRunId}
                      activityRunId={assignment.activityRunId}
                      activityVersionId={assignment.activityVersionId}
                      onChanged={reload}
                      onRegisterLeaveGuard={registerFileGuard}
                    />
                  ) : null}
                  {assignment.activityKind === 'file' && assignment.activityRunId ? (
                    <FileResponseEditor
                      activityRunId={assignment.activityRunId}
                      onChanged={reload}
                      onRegisterLeaveGuard={registerFileGuard}
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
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
              ) : (assignment.activityKind === 'file' || assignment.activityKind === 'essay') &&
                assignment.activityRunId ? (
                openId !== assignment.id ? (
                  <button
                    type="button"
                    className="portal-create-button"
                    onClick={() => openAssignment(assignment.id)}
                  >
                    {assignment.activityKind === 'essay'
                      ? 'Открыть письменный ответ'
                      : 'Открыть файловый ответ'}
                  </button>
                ) : null
              ) : assignment.activityKind === 'quiz' && assignment.activityRunId ? (
                openId === assignment.id ? (
                  <QuizResponsePlayer activityRunId={assignment.activityRunId} onChanged={reload} />
                ) : (
                  <button
                    type="button"
                    className="portal-create-button"
                    onClick={() => openAssignment(assignment.id)}
                  >
                    Открыть тест
                  </button>
                )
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
          </li>
        ))}
      </ul>
    </section>
  );
}
