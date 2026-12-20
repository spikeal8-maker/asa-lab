import { effectiveDeadline, publishedMark } from '../learning/learner-next-action';
import { EssayResponseEditor } from '../components/EssayResponseEditor';
import { FileResponseEditor } from '../components/FileResponseEditor';
import { QuizResponsePlayer } from '../components/QuizResponsePlayer';
import { openAssignmentWork, submitSavedAssignment } from '../learning/submit-saved-assignment';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type AttendedClass, type SeatAssignment } from '../api';
import { AssignmentView } from '../components/AssignmentView';
import type { OwnProgressActor } from '../creator-portal/personal-progress-core';
import { SeatCourses } from '../components/SeatCourses';
import { ClassCodeField } from '../components/ClassCodeField';
import { ClassroomJoinRequests } from '../components/ClassroomJoinRequests';
import { LearningNotificationPreferences } from '../components/LearningNotificationPreferences';
import { StudentJournalResults } from '../components/StudentJournalResults';
import { StudentParticipantSummary } from '../components/ClassroomParticipantPanels';
import { useLearningDestination } from '../learning/use-learning-destination';
import { useSchoolTime } from '../components/school-time';
import { AtomicLearningStarter } from '../learning/atomic-learning-start';
import '../components/classroom-assignments.css';
import './attended-classes.css';
import {
  canonicalLearningClass,
  canonicalLearningLabel,
  canonicalSubmissionLocked,
} from '../learning/canonical-learning-presentation';

/**
 * Классы, в которых учится сам владелец аккаунта.
 *
 * Учатся не только дети. Преподаватель проходит курс коллеги, студент берёт
 * факультатив, взрослый учится ради себя — и всем им незачем заводить второй
 * вход по выданному логину и вторую полку работ. Тот же код класса, то же
 * место, те же задания; отличие ровно одно — человек остаётся собой.
 */
export function AttendedClassesPage({
  onOpenProject,
  mode = 'classes',
  actor,
  completedOnly = false,
  embedded = false,
  section = 'all',
}: {
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
  readonly actor?: OwnProgressActor;
  readonly mode?: 'classes' | 'learning';
  readonly completedOnly?: boolean;
  readonly embedded?: boolean;
  readonly section?: 'all' | 'results' | 'courses' | 'assignments' | 'classes' | 'completed';
}): JSX.Element {
  const [classes, setClasses] = useState<readonly AttendedClass[] | null>(null);
  const [assignments, setAssignments] = useState<
    readonly (SeatAssignment & { classroomTitle: string })[]
  >([]);
  const [code, setCode] = useState('');
  const [showCode, setShowCode] = useState(true);
  const [busy, setBusy] = useState(false);
  const starter = useRef(new AtomicLearningStarter());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [participantSeatId, setParticipantSeatId] = useState<string | null>(null);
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
  const [loadError, setLoadError] = useState<string | null>(null);
  const time = useSchoolTime();

  const load = useCallback(async () => {
    setLoadError(null);
    const [attended, work] = await Promise.all([
      api.attendedClasses(),
      api.attendedAssignments(),
    ]).catch(() => [null, null] as const);
    if (!attended || !work) {
      setLoadError('Не удалось загрузить обучение. Повторите попытку.');
      return;
    }
    if (attended.ok) setClasses(attended.data.items);
    if (work.ok) setAssignments(work.data.items);
    if (!attended.ok || !work.ok)
      setLoadError('Не удалось загрузить часть обучения. Доступные данные сохранены.');
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function join(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await api.joinClassAsAccount(code.trim());
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message || 'Не удалось войти в класс.');
      return;
    }
    setCode('');
    setShowCode(true);
    setNotice(
      result.data.alreadyMember
        ? `Вы уже учитесь в классе «${result.data.classroom.title}».`
        : `Заявка в класс «${result.data.classroom.title}» отправлена. Дождитесь подтверждения преподавателя.`,
    );
    await load();
  }

  async function start(assignment: SeatAssignment): Promise<void> {
    setBusy(true);
    setError(null);
    const started = await starter.current.start(assignment.activityRunId);
    if (started === null) return;
    setBusy(false);
    if (!started.ok) {
      setError(started.error.message || 'Не удалось начать задание.');
      return;
    }
    await load();
    onOpenProject(started.data.projectId, assignment.moduleKey);
  }

  const Container = embedded ? 'div' : 'main';
  const showClasses = section === 'all' || section === 'classes' || section === 'results';
  const showJoin = section === 'all' || section === 'classes';
  const showAssignments = section === 'all' || section === 'assignments' || section === 'completed';
  const visibleAssignments = assignments.filter(
    (item) => !completedOnly || item.canonicalState?.workflowState === 'completed',
  );
  return (
    <Container
      id={embedded ? undefined : 'main-content'}
      className={
        embedded ? 'attended-classes learning-embedded' : 'portal-content attended-classes'
      }
      tabIndex={embedded ? undefined : -1}
    >
      {!embedded ? (
        <header className="attended-heading">
          <div>
            <h1>{mode === 'learning' ? 'Моё обучение' : 'Я учусь'}</h1>
            <p>
              {mode === 'learning'
                ? 'Здесь собраны выданные вам материалы и задания. Чтобы получить маршрут, войдите в класс по коду преподавателя.'
                : 'Классы, в которые вы вошли по коду. Работы остаются вашими и лежат в ваших проектах.'}
            </p>
          </div>
        </header>
      ) : null}

      {loadError ? (
        <p role="alert">
          {loadError}{' '}
          <button type="button" className="btn-secondary" onClick={() => void load()}>
            Повторить
          </button>
        </p>
      ) : null}
      {section === 'all' || section === 'results' ? (
        <StudentJournalResults scope="account" />
      ) : null}
      {error && !showJoin ? <p role="alert">{error}</p> : null}
      {!completedOnly && showClasses ? (
        <>
          <h2>{section === 'results' ? 'Рейтинг и заслуги по классам' : 'Мои классы'}</h2>
          {showJoin ? (
            <>
              <form className="attended-join" onSubmit={(event) => void join(event)}>
                <label htmlFor="attend-code">Код класса</label>
                <div>
                  <ClassCodeField
                    id="attend-code"
                    value={code}
                    visible={showCode}
                    maxLength={11}
                    disabled={busy}
                    onChange={setCode}
                    onVisibilityChange={setShowCode}
                  />
                  <button
                    type="submit"
                    className="portal-create-button"
                    disabled={busy || !code.trim()}
                  >
                    {busy ? 'Входим…' : 'Войти в класс'}
                  </button>
                </div>
                {/* Преподаватель своего класса не может быть в нём учеником: об этом
            говорит сервер, и сообщение сюда приходит как есть. */}
                {error ? (
                  <p className="form-error" role="alert">
                    {error}
                  </p>
                ) : null}
                {notice ? (
                  <p className="notice-success" role="status">
                    {notice}
                  </p>
                ) : null}
              </form>

              <ClassroomJoinRequests onChanged={() => void load()} />
            </>
          ) : null}

          {classes === null ? (
            !loadError ? (
              <p role="status">Загружаем…</p>
            ) : null
          ) : classes.length === 0 ? (
            <div className="classroom-roster-empty">
              <h3>Вы пока никуда не записаны</h3>
              <p>Введите код класса, который дал преподаватель.</p>
            </div>
          ) : (
            <ul className="attended-list">
              {classes.map((entry) => (
                <li key={entry.seatId}>
                  <div>
                    <strong>{entry.classroomTitle}</strong>
                    <span>Преподаватель: {entry.teacherDisplayName}</span>
                    {typeof entry.safeMode === 'boolean' ? (
                      <div>
                        <small>
                          {entry.safeMode
                            ? 'Безопасный режим включён'
                            : 'Безопасный режим выключен'}
                        </small>
                      </div>
                    ) : null}
                    <button
                      type="button"
                      className="btn-secondary"
                      aria-expanded={participantSeatId === entry.seatId}
                      onClick={() =>
                        setParticipantSeatId((current) =>
                          current === entry.seatId ? null : entry.seatId,
                        )
                      }
                    >
                      Мой рейтинг и заслуги
                    </button>
                    {participantSeatId === entry.seatId ? (
                      <StudentParticipantSummary
                        key={entry.seatId}
                        accountSeat={{ classroomId: entry.classroomId, seatId: entry.seatId }}
                      />
                    ) : null}
                    <details>
                      <summary>Мои оповещения об этом классе</summary>
                      <LearningNotificationPreferences
                        classroomId={entry.classroomId}
                        teaching={false}
                      />
                    </details>
                  </div>
                  {entry.unfinishedCount > 0 ? (
                    <span className="attended-owed">Не сдано: {entry.unfinishedCount}</span>
                  ) : (
                    <span className="attended-clear">Всё сдано</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}

      {mode === 'learning' &&
      (section === 'all' || section === 'courses' || section === 'completed') ? (
        <SeatCourses
          actor={actor}
          source="account"
          onOpenProject={onOpenProject}
          completedOnly={completedOnly}
        />
      ) : null}
      {showAssignments &&
      completedOnly &&
      classes !== null &&
      !loadError &&
      !assignments.some((item) => item.canonicalState?.workflowState === 'completed') ? (
        <p>
          Завершённых заданий пока нет. Сданная работа, ожидающая проверки, ещё не считается
          завершённой.
        </p>
      ) : null}

      {showAssignments &&
      !completedOnly &&
      classes !== null &&
      !loadError &&
      assignments.length === 0 ? (
        <p>Заданий пока нет. Преподаватель выдаст их в вашем классе.</p>
      ) : null}
      {showAssignments && classes === null && !loadError && !showClasses ? (
        <p role="status">Загружаем задания…</p>
      ) : null}
      {showAssignments && visibleAssignments.length > 0 ? (
        <section aria-labelledby="attended-tasks">
          <h2 id="attended-tasks">Задания</h2>
          <ul className="seat-assignments" data-testid="attended-assignments">
            {visibleAssignments.map((assignment) => (
              <li
                key={assignment.id}
                className={openId === assignment.id ? 'is-open' : undefined}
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
                    {assignment.classroomTitle}
                    {effectiveDeadline(assignment)
                      ? ` · сдать до ${time.longDateTime(effectiveDeadline(assignment))}`
                      : ' · без срока'}
                    {assignment.status === 'closed' ? ' · задание закрыто' : ''}
                  </span>
                  <span
                    className={`seat-assignment-state${canonicalLearningClass(assignment.canonicalState) || (assignment.submittedAt ? ' is-done' : assignment.projectId ? ' is-working' : '')}`}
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
                      {/* Тот же вид задания и та же своя работа рядом, что и у
                          ребёнка с местом: учится тот же человек. */}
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
                          onChanged={load}
                          onRegisterLeaveGuard={registerFileGuard}
                        />
                      ) : null}
                      {assignment.activityKind === 'file' && assignment.activityRunId ? (
                        <FileResponseEditor
                          activityRunId={assignment.activityRunId}
                          onChanged={load}
                          onRegisterLeaveGuard={registerFileGuard}
                        />
                      ) : null}
                      {assignment.activityKind === 'quiz' && assignment.activityRunId ? (
                        <QuizResponsePlayer
                          key={assignment.activityRunId}
                          activityRunId={assignment.activityRunId}
                          renderedTaskBlocks={assignment.blocks ?? null}
                          onChanged={load}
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
                        onClick={async () => {
                          const message = await openAssignmentWork(assignment, onOpenProject);
                          if (message) window.alert(message);
                        }}
                      >
                        Открыть работу
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={
                          busy ||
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
                          setBusy(true);
                          const result = await submitSavedAssignment(assignment);
                          setBusy(false);
                          if (result.ok) await load();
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
                  ) : assignment.activityKind === 'quiz' && assignment.activityRunId ? (
                    openId !== assignment.id ? (
                      <button
                        type="button"
                        className="portal-create-button"
                        onClick={() => openAssignment(assignment.id)}
                      >
                        Открыть тест
                      </button>
                    ) : null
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
                  ) : assignment.activityRunId ? (
                    <button
                      type="button"
                      className="portal-create-button"
                      disabled={busy || assignment.status === 'closed'}
                      onClick={() => void start(assignment)}
                    >
                      {busy ? 'Открываем…' : 'Открыть'}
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
      ) : null}
    </Container>
  );
}
