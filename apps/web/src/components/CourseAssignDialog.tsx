import { useEffect, useId, useLayoutEffect, useRef, useState, type JSX } from 'react';
import {
  api,
  type Classroom,
  type ClassroomStudentSeat,
  type PublishedAuthorVersion,
} from '../api';
import { PortalLink } from './PortalLink';
import { assignmentDateTime } from '../learning/assignment-date-time';
import './classroom-assignments.css';

type CourseAudience = 'whole_class' | 'named_learners';

export interface CourseAssignAttempt {
  classroomId: string;
  dueDate: string;
  dueTime?: string;
  otherClasses?: string[];
  deliveries?: Array<{ classroomId: string; requestId: string; runId?: string }>;
  audienceType?: CourseAudience;
  seatIds?: string[];
  submitted?: {
    classroomId: string;
    dueAt: string | null;
    requestId: string;
    timeZone: string;
    audienceType: CourseAudience;
    seatIds: string[];
  };
  completed?: { runId: string; versionNumber: number };
}

export function CourseAssignDialog({
  courseId,
  version,
  draft,
  attempt,
  onClose,
  onBusyChange,
  onAssigned,
}: {
  readonly courseId: string;
  readonly version: PublishedAuthorVersion | undefined;
  readonly draft?:
    | {
        readonly title: string;
        readonly revision: number;
        readonly visibility: string | null;
        readonly lessons: { title: string; summary: string }[];
        readonly publish: () => Promise<PublishedAuthorVersion | undefined>;
      }
    | undefined;
  readonly attempt: CourseAssignAttempt;
  readonly onClose: () => void;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onAssigned?: () => void;
}): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = overflow;
      dialog.close?.();
    };
  }, []);
  const [studentFilter, setStudentFilter] = useState('');
  const [classrooms, setClassrooms] = useState<Classroom[] | null>(null);
  const [classError, setClassError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [classroomId, setClassroomId] = useState(attempt.classroomId);
  const [dueDate, setDueDate] = useState(attempt.dueDate);
  const [dueTime, setDueTime] = useState(attempt.dueTime ?? '');
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [audienceType, setAudienceType] = useState<CourseAudience>(
    attempt.audienceType ?? 'whole_class',
  );
  const [seatIds, setSeatIds] = useState(attempt.seatIds ?? []);
  const [otherClasses, setOtherClasses] = useState(attempt.otherClasses ?? []);
  const [roster, setRoster] = useState<ClassroomStudentSeat[] | null>(null);
  const [rosterError, setRosterError] = useState<string | null>(null);
  const [rosterRetry, setRosterRetry] = useState(0);
  const audienceName = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completed, setCompleted] = useState(attempt.completed);
  useEffect(() => {
    let active = true;
    void api.listClassrooms().then((result) => {
      if (!active) return;
      if (result.ok) setClassrooms(result.data.items.filter((item) => item.archivedAt === null));
      else setClassError(result.error.message || 'Не удалось загрузить классы.');
    });
    return () => {
      active = false;
    };
  }, [retry]);
  useEffect(() => {
    if (!classroomId || audienceType !== 'named_learners' || attempt.submitted) return;
    let active = true;
    setRoster(null);
    setRosterError(null);
    void api.listClassroomRoster(classroomId).then((result) => {
      if (!active) return;
      if (result.ok) {
        setRoster(
          result.data.items.filter((student) => ['issued', 'active'].includes(student.status)),
        );
      } else {
        setRosterError(result.error.message || 'Не удалось загрузить список учеников.');
      }
    });
    return () => {
      active = false;
    };
  }, [attempt, classroomId, audienceType, rosterRetry]);

  const locked = busy || attempt.submitted !== undefined;
  const selectedSeats = roster?.filter((student) => seatIds.includes(student.id)) ?? [];
  const visibleStudents = roster?.filter((student) =>
    student.displayLabel
      .toLocaleLowerCase('ru-RU')
      .includes(studentFilter.trim().toLocaleLowerCase('ru-RU')),
  );
  const canAssign =
    !!(version || draft?.lessons.length) &&
    !busy &&
    !completed &&
    !!classroomId &&
    (attempt.submitted !== undefined || audienceType === 'whole_class' || selectedSeats.length > 0);

  async function assign(): Promise<void> {
    if (!canAssign) return;
    setBusy(true);
    onBusyChange(true);
    setError(null);
    try {
      let delivery = version;
      let submitted = attempt.submitted;
      if (!submitted) {
        const deadline = assignmentDateTime(dueDate ? `${dueDate}T${dueTime || '23:59'}` : '');
        if (!deadline.ok) {
          setError(deadline.message);
          return;
        }
        // A date without a specified time includes the entire final minute.
        const dueAt =
          deadline.instant && !dueTime
            ? new Date(Date.parse(deadline.instant) + 59_000).toISOString()
            : deadline.instant;
        // Freeze the audience only after the exact published snapshot is verified.
        delivery ??= await draft?.publish();
        if (!delivery) return;
        submitted = {
          classroomId,
          dueAt,
          requestId: crypto.randomUUID(),
          timeZone: deadline.timeZone,
          audienceType,
          seatIds:
            audienceType === 'named_learners' ? selectedSeats.map((student) => student.id) : [],
        };
        attempt.submitted = submitted;
        attempt.deliveries = [
          { classroomId, requestId: submitted.requestId },
          ...(audienceType === 'whole_class' ? otherClasses : []).map((id) => ({
            classroomId: id,
            requestId: crypto.randomUUID(),
          })),
        ];
      }
      if (!delivery) return;
      // Every class has its own replay key. Never send a roster from another
      // class, and never retry a delivery for which we have a confirmed run.
      const deliveries = attempt.deliveries ?? [
        { classroomId: submitted.classroomId, requestId: submitted.requestId },
      ];
      attempt.deliveries = deliveries;
      let firstError: string | undefined;
      let changed = false;
      for (const target of deliveries) {
        if (target.runId) continue;
        try {
          const result = await api.assignCourseToClassroom(
            target.classroomId,
            courseId,
            submitted.dueAt,
            {
              versionNumber: delivery.versionNumber,
              audienceType: submitted.audienceType,
              seatIds: target.classroomId === submitted.classroomId ? submitted.seatIds : [],
              requestId: target.requestId,
              timeZone: submitted.timeZone,
            },
          );
          if (!result.ok) {
            firstError ??=
              result.error.message ||
              'Ответ не подтверждён. Повторите назначение с теми же параметрами.';
          } else if (result.data.versionNumber !== delivery.versionNumber || !result.data.runId) {
            firstError ??=
              'Сервер не подтвердил выбранную версию. Назначение не считается завершённым.';
          } else {
            target.runId = result.data.runId;
            changed = true;
          }
        } catch {
          firstError ??= 'Нет подтверждения от сервера. Повторите назначение.';
        }
      }
      if (changed) onAssigned?.();
      const primary = deliveries[0];
      if (firstError || !primary?.runId) {
        setError(firstError ?? 'Сервер не подтвердил назначение.');
        return;
      }
      attempt.completed = { runId: primary.runId, versionNumber: delivery.versionNumber };
      setCompleted(attempt.completed);
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  }
  function startNewAssignment(): void {
    if (busy || !attempt.completed) return;
    // A confirmed receipt closes the old attempt. An ambiguous attempt is
    // never reset, including when this dialog is closed and reopened.
    delete attempt.submitted;
    delete attempt.deliveries;
    delete attempt.otherClasses;
    setOtherClasses([]);
    delete attempt.completed;
    attempt.classroomId = '';
    attempt.dueDate = '';
    delete attempt.dueTime;
    attempt.audienceType = 'whole_class';
    attempt.seatIds = [];
    setClassroomId('');
    setStudentFilter('');
    setDueDate('');
    setDueTime('');
    setAudienceType('whole_class');
    setSeatIds([]);
    setCompleted(undefined);
    setError(null);
  }
  const lessons =
    draft?.lessons ??
    version?.outline?.sections.flatMap((section) =>
      section.lessons.map((lesson) => ({ title: lesson.title, summary: '' })),
    ) ??
    [];
  return (
    <dialog
      ref={dialogRef}
      className="modal course-assign-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="Назначить курс"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h2>Назначить курс</h2>
      <div className="course-delivery-snapshot">
        <strong>{draft?.title ?? version?.outline?.course.title}</strong>
        <span>
          {draft
            ? 'Черновик · редакция ' + draft.revision
            : 'опубликованная версия ' + version?.versionNumber}
        </span>
        {!!lessons.length && (
          <details>
            <summary>Уроков для учеников · {lessons.length}</summary>
            <ol>
              {lessons.map((lesson, index) => (
                <li key={index}>
                  <strong>{lesson.title}</strong>
                  {lesson.summary && <small> · {lesson.summary}</small>}
                </li>
              ))}
            </ol>
          </details>
        )}
      </div>
      {draft ? (
        !draft.lessons.length ? (
          <p role="alert">Добавьте хотя бы один видимый урок.</p>
        ) : (
          <p>
            При выдаче опубликуем эту редакцию. Скрытые блоки и разделы не попадут в курс. Уже
            выданные версии не изменятся.
            {draft.visibility && ' Видимость для коллег — ' + draft.visibility + '.'}
          </p>
        )
      ) : !completed ? (
        <p>Ученики получат опубликованную версию. Новые правки останутся в черновике.</p>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {attempt.deliveries && attempt.deliveries.length > 1 ? (
        <div role="status" className="course-delivery-status">
          <strong>
            Назначено классов: {attempt.deliveries.filter((item) => item.runId).length} из{' '}
            {attempt.deliveries.length}
          </strong>
          <ul>
            {attempt.deliveries.map((target) => {
              const label = classrooms?.find((c) => c.id === target.classroomId)?.title || 'Класс';
              return (
                <li key={target.classroomId}>
                  {target.runId ? (
                    <PortalLink
                      href={`#/classrooms/${encodeURIComponent(target.classroomId)}?courseRun=${encodeURIComponent(target.runId)}`}
                    >
                      {label} · Открыть обучение класса
                    </PortalLink>
                  ) : (
                    <span>
                      {label} · {busy ? 'Отправляем…' : 'Нет подтверждения'}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {!busy && !completed && <p>Повтор затронет только классы без подтверждения.</p>}
        </div>
      ) : completed ? (
        <div className="author-notice" role="status">
          <div>
            Курс назначен. Сервер подтвердил версию {completed.versionNumber}.
            <p>
              {classrooms?.find((item) => item.id === classroomId)?.title} ·{' '}
              {audienceType === 'whole_class'
                ? 'Весь класс'
                : `Выбрано учеников: ${attempt.submitted?.seatIds.length ?? 0}`}
            </p>
          </div>
          <PortalLink
            href={`#/classrooms/${encodeURIComponent(classroomId)}?courseRun=${encodeURIComponent(completed.runId)}`}
          >
            Открыть обучение класса
          </PortalLink>
        </div>
      ) : null}
      <div hidden={!!completed}>
        <label className="course-field">
          Класс
          <select
            aria-label="Класс для курса"
            value={classroomId}
            disabled={locked}
            onChange={(event) => {
              attempt.classroomId = event.target.value;
              setOtherClasses([]);
              delete attempt.otherClasses;
              attempt.seatIds = [];
              setSeatIds([]);
              setStudentFilter('');
              setRoster(null);
              setRosterError(null);
              setClassroomId(event.target.value);
            }}
          >
            <option value="">Выберите класс…</option>
            {classrooms?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        </label>
        {classError ? (
          <p role="alert">
            {classError}{' '}
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setClassError(null);
                setRetry((n) => n + 1);
              }}
            >
              Повторить загрузку
            </button>
          </p>
        ) : classrooms === null ? (
          <p role="status">Загружаем классы…</p>
        ) : classrooms.length === 0 ? (
          <p>
            <PortalLink href="#/classrooms">Создайте класс</PortalLink>, чтобы назначить курс.
          </p>
        ) : null}
        <fieldset className="learning-audience-options" disabled={locked || !classroomId}>
          <legend>Кому</legend>
          <label>
            <input
              type="radio"
              name={audienceName}
              checked={audienceType === 'whole_class'}
              onChange={() => {
                attempt.audienceType = 'whole_class';
                setAudienceType('whole_class');
              }}
            />
            Весь класс, включая новых учеников
          </label>
          <label>
            <input
              type="radio"
              name={audienceName}
              checked={audienceType === 'named_learners'}
              onChange={() => {
                setOtherClasses([]);
                delete attempt.otherClasses;
                attempt.audienceType = 'named_learners';
                setAudienceType('named_learners');
              }}
            />
            Выбранные ученики
          </label>
        </fieldset>
        {audienceType === 'whole_class' &&
        classroomId &&
        classrooms &&
        classrooms.length > 1 &&
        !attempt.submitted ? (
          <details className="course-batch-picker">
            <summary>
              Добавить другие классы{otherClasses.length ? ' · ' + otherClasses.length : ''}
            </summary>
            <fieldset className="learning-learner-picker" disabled={locked}>
              <legend>Весь класс, общие срок и версия курса</legend>
              {classrooms
                .filter((item) => item.id !== classroomId)
                .map((item) => (
                  <label key={item.id}>
                    <input
                      type="checkbox"
                      checked={otherClasses.includes(item.id)}
                      onChange={(event) => {
                        const next = event.target.checked
                          ? [...otherClasses, item.id]
                          : otherClasses.filter((id) => id !== item.id);
                        attempt.otherClasses = next;
                        setOtherClasses(next);
                      }}
                    />
                    {item.title}
                  </label>
                ))}
            </fieldset>
          </details>
        ) : null}
        {classroomId && audienceType === 'named_learners' ? (
          attempt.submitted ? (
            <p>Выбрано учеников: {attempt.submitted.seatIds.length}.</p>
          ) : rosterError ? (
            <div role="alert">
              {rosterError}{' '}
              <button type="button" onClick={() => setRosterRetry((value) => value + 1)}>
                Повторить
              </button>
            </div>
          ) : roster === null ? (
            <p role="status">Загружаем список учеников…</p>
          ) : roster.length === 0 ? (
            <p>В классе пока нет доступных учеников.</p>
          ) : (
            <fieldset className="learning-learner-picker" disabled={locked}>
              <legend>
                Ученики · выбрано {selectedSeats.length} из {roster.length}
              </legend>
              <input
                className="course-student-filter"
                type="search"
                aria-label="Найти ученика"
                placeholder="Начните вводить имя"
                value={studentFilter}
                onChange={(event) => setStudentFilter(event.target.value)}
              />
              {!visibleStudents?.length && <p role="status">Нет совпадений.</p>}
              {visibleStudents?.map((student) => (
                <label key={student.id}>
                  <input
                    type="checkbox"
                    checked={seatIds.includes(student.id)}
                    onChange={(event) => {
                      const next = event.target.checked
                        ? [...seatIds, student.id]
                        : seatIds.filter((id) => id !== student.id);
                      attempt.seatIds = next;
                      setSeatIds(next);
                    }}
                  />
                  {student.displayLabel}
                </label>
              ))}
            </fieldset>
          )
        ) : null}
        {otherClasses.length > 0 && !attempt.submitted && (
          <p className="course-batch-summary">
            Получат курс целиком:{' '}
            {classrooms
              ?.filter((item) => item.id === classroomId || otherClasses.includes(item.id))
              .map((c) => c.title)
              .join(', ')}
          </p>
        )}
        <label className="course-field">
          Срок, если нужен
          <input
            type="date"
            value={dueDate}
            disabled={locked}
            onChange={(event) => {
              attempt.dueDate = event.target.value;
              setDueDate(event.target.value);
              if (!event.target.value) {
                delete attempt.dueTime;
                setDueTime('');
              }
            }}
          />
        </label>
        {dueDate ? (
          <label className="course-field">
            Время сдачи
            <input
              type="time"
              value={dueTime}
              disabled={locked}
              onChange={(event) => {
                attempt.dueTime = event.target.value;
                setDueTime(event.target.value);
              }}
            />
            <small>{timeZone}. Если оставить время пустым, срок — до конца выбранного дня.</small>
          </label>
        ) : null}
      </div>
      {!completed && classroomId && (
        <div className="course-delivery-summary" aria-live="polite">
          <strong>
            {classrooms?.find((item) => item.id === classroomId)?.title ?? 'Класс'}
            {audienceType === 'whole_class'
              ? otherClasses.length
                ? ' и ещё ' + otherClasses.length + ' · все ученики'
                : ' · весь класс'
              : ' · выбрано ' + (attempt.submitted?.seatIds.length ?? selectedSeats.length)}
          </strong>
          <span>
            {dueDate
              ? 'До ' +
                dueDate.split('-').reverse().join('.') +
                ' в ' +
                (dueTime || '23:59') +
                ' · ' +
                (attempt.submitted?.timeZone ?? timeZone)
              : 'Без срока'}
          </span>
        </div>
      )}
      <div className="modal-actions">
        {completed ? (
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={startNewAssignment}
          >
            Новое назначение
          </button>
        ) : null}
        <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>
          Закрыть назначение
        </button>
        <button
          type="button"
          className="btn-primary"
          hidden={!!completed}
          disabled={!canAssign}
          onClick={() => void assign()}
        >
          {busy
            ? 'Назначаем…'
            : attempt.submitted && !completed
              ? 'Повторить назначение'
              : draft
                ? 'Опубликовать и назначить'
                : 'Назначить'}
        </button>
      </div>
    </dialog>
  );
}
