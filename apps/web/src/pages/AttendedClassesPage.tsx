import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, type AttendedClass, type SeatAssignment } from '../api';
import { StudentAssignmentList } from '../components/StudentAssignmentList';
import type { OwnProgressActor } from '../creator-portal/personal-progress-core';
import { SeatCourses } from '../components/SeatCourses';
import { ClassCodeField } from '../components/ClassCodeField';
import { ClassroomJoinRequests } from '../components/ClassroomJoinRequests';
import { LearningNotificationPreferences } from '../components/LearningNotificationPreferences';
import { StudentJournalResults } from '../components/StudentJournalResults';
import { StudentParticipantSummary } from '../components/ClassroomParticipantPanels';
import '../components/classroom-assignments.css';
import './attended-classes.css';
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
  coursesHref,
  actor,
  completedOnly = false,
  embedded = false,
  section = 'all',
}: {
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
  readonly actor?: OwnProgressActor;
  readonly mode?: 'classes' | 'learning';
  readonly coursesHref?: string;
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
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [participantSeatId, setParticipantSeatId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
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
        coursesHref ? (
          <div className="learning-overview-empty">
            <p>Заданий пока нет. Материалы для чтения находятся в разделе «Курсы».</p>
            <a className="btn-secondary" href={coursesHref}>
              Открыть курсы и материалы
            </a>
          </div>
        ) : (
          <p>Заданий пока нет. Преподаватель выдаст их в вашем классе.</p>
        )
      ) : null}
      {showAssignments && classes === null && !loadError && !showClasses ? (
        <p role="status">Загружаем задания…</p>
      ) : null}
      {showAssignments && visibleAssignments.length > 0 ? (
        <section aria-labelledby="attended-tasks">
          <h2 id="attended-tasks">Задания</h2>

          <StudentAssignmentList
            source="account"
            items={visibleAssignments}
            onOpenProject={onOpenProject}
            reload={load}
          />
        </section>
      ) : null}
    </Container>
  );
}
