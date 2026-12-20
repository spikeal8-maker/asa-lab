import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  api,
  type AuthoredActivityDraft,
  type ClassroomStudentSeat,
  type LearningAssignableActivity,
} from '../api';
import { publishForAssignment, type AssignmentDraft } from '../learning/prepare-assignment';
import { newClientId } from '../client-id';
import { assignmentDateTime } from '../learning/assignment-date-time';

import {
  activityDefaults,
  blankTask,
  createQuickPublication,
  responseNames,
  taskDraft,
  validTask,
} from '../learning/teacher-quick-issue';
import { publishStudyMaterial } from '../learning/study-material';
import { MaterialIcon } from './AuthoringStart';
import { IssueSummary, ReadyTaskPicker, TeacherQuickIssue } from './TeacherQuickIssue';
import './classroom-issue-page.css';

export interface AssignmentAudience {
  readonly audienceType: 'whole_class' | 'named_learners';
  readonly selectedSeats: string[];
  readonly dueAt: string;
}

export function AssignLearningActivityDialog({
  audience,
  classroomId,
  prepared,
  onClose,
  onCreate,
  onAssigned,
}: {
  readonly classroomId: string;
  readonly audience?: AssignmentAudience;
  readonly prepared: AssignmentDraft | null;
  readonly onClose: (current: AssignmentAudience) => void;
  readonly onCreate: (
    draftId?: string,
    initialTask?: AuthoredActivityDraft,
    current?: AssignmentAudience,
  ) => void;
  readonly onAssigned: (title: string, count: number, wholeClass: boolean, study?: boolean) => void;
}): JSX.Element {
  const [task, setTask] = useState(blankTask);
  const [publishQuick] = useState(createQuickPublication);
  const [activities, setActivities] = useState<LearningAssignableActivity[] | null>(null);
  const [students, setStudents] = useState<ClassroomStudentSeat[] | null>(null);
  const [activityVersionId, setActivityVersionId] = useState('');
  const [drafts, setDrafts] = useState<{ id: string; title: string; kind: string }[]>([]);
  const [rosterQuery, setRosterQuery] = useState('');
  const [draftError, setDraftError] = useState(false);
  const [draftId, setDraftId] = useState('');
  const [audienceType, setAudienceType] = useState<'whole_class' | 'named_learners'>(
    audience?.audienceType ?? 'whole_class',
  );
  const [selectedSeats, setSelectedSeats] = useState<string[]>(audience?.selectedSeats ?? []);
  const [dueAt, setDueAt] = useState(audience?.dueAt ?? '');
  const choices = { audienceType, selectedSeats, dueAt };
  const request = useRef<{ payload: string; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [published, setPublished] = useState<string | null>(null);
  const activeStage = useRef(false);
  useEffect(() => {
    activeStage.current = true;
    return () => {
      activeStage.current = false;
    };
  }, []);
  const [error, setError] = useState<string | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => closeButton.current?.focus(), []);
  useEffect(() => {
    if (prepared) return;
    let active = true;
    void api.authoredActivities().then((result) => {
      if (!active) return;
      if (!result.ok) {
        setDraftError(true);
        return;
      }
      setDrafts(
        result.data.items.filter(
          (item) =>
            item.currentPublishedVersionId === null &&
            (item.kind === 'manual' ||
              item.kind === 'project' ||
              item.kind === 'quiz' ||
              item.kind === 'file' ||
              item.kind === 'essay'),
        ),
      );
    });
    return () => {
      active = false;
    };
  }, [prepared]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      prepared
        ? Promise.resolve({ ok: true as const, data: { items: [] } })
        : api.listAssignableLearningActivities(classroomId),
      api.listClassroomRoster(classroomId),
    ]).then(([library, roster]) => {
      if (cancelled) return;
      if (!library.ok || !roster.ok) {
        setLoadError(
          (!library.ok ? library.error.message : !roster.ok ? roster.error.message : '') ||
            'Не удалось загрузить данные класса.',
        );
        return;
      }
      setLoadError(null);
      setActivities(library.data.items);
      setStudents(
        roster.data.items.filter((student) => ['issued', 'active'].includes(student.status)),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [classroomId, prepared, revision]);

  const activity = useMemo(
    () => activities?.find((entry) => entry.versionId === activityVersionId) ?? null,
    [activities, activityVersionId],
  );

  const quick = !prepared && !activity;
  const study = prepared?.materialOnly === true || (quick && task.kind === 'study');
  const hasText = !!(task.title || task.instructions);
  const matchingStudents = students?.filter((student) =>
    student.displayLabel
      .toLocaleLowerCase('ru-RU')
      .includes(rosterQuery.trim().toLocaleLowerCase('ru-RU')),
  );
  const targetCount =
    audienceType === 'whole_class' ? (students?.length ?? 0) : selectedSeats.length;
  const locked = !!published || (!!error && !!request.current);
  const canSubmit =
    !!students &&
    !busy &&
    (!quick || validTask(task)) &&
    (audienceType === 'whole_class' ||
      (selectedSeats.length > 0 &&
        selectedSeats.every((id) => students.some((student) => student.id === id))));

  function openPage(material: boolean) {
    const initialTask: AuthoredActivityDraft | undefined = material
      ? { ...activityDefaults, kind: 'manual', title: task.title, instructions: task.instructions }
      : hasText || task.kind === 'file' || task.maxPoints
        ? taskDraft(task, task.kind === 'file' ? 'file' : 'essay')
        : undefined;
    onCreate(undefined, initialTask, choices);
  }

  function close() {
    if (busy) return;
    if (
      locked &&
      !window.confirm('Выдача не подтверждена. Лучше повторить её в этом окне. Всё равно закрыть?')
    )
      return;
    if (!locked && quick && hasText && !window.confirm('Закрыть без сохранения условия?')) return;
    onClose(choices);
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSubmit) return;
    const date = assignmentDateTime(dueAt);
    if (!date.ok) {
      setError(date.message);
      return;
    }
    setBusy(true);
    setError(null);
    let version = published ?? activity?.versionId;
    if (quick && !study && !version) {
      const result = await publishQuick(task, () => activeStage.current);
      if (!activeStage.current) return;
      if (!result?.ok) {
        setBusy(false);
        setError(result?.error.message || 'Не удалось сохранить задание.');
        return;
      }
      version = result.data.id;
      setPublished(version);
    }
    if (prepared && !version) {
      const result = await publishForAssignment(prepared);
      if (!activeStage.current) return;
      if (!result.ok) {
        setBusy(false);
        setError(
          result.error.message ||
            (study ? 'Не удалось подготовить материал.' : 'Не удалось опубликовать задание.'),
        );
        return;
      }
      version = result.data.id;
      setPublished(version);
    }
    if (study) {
      const input = {
        classroomId,
        title: (prepared?.title ?? task.title).trim(),
        ...(version ? { materialVersionId: version } : { instructions: task.instructions.trim() }),
        ...(audienceType === 'named_learners' ? { learnerIds: [...selectedSeats].sort() } : {}),
        ...(date.instant ? { dueAt: date.instant } : {}),
      };
      const payload = JSON.stringify(input);
      if (request.current?.payload !== payload) request.current = { payload, id: newClientId() };
      const result = await publishStudyMaterial({ ...input, requestKey: request.current.id });
      if (!activeStage.current) return;
      setBusy(false);
      if (!result.ok) {
        setError(result.error.message || 'Не удалось выдать материал.');
        return;
      }
      onAssigned(input.title, targetCount, audienceType === 'whole_class', true);
      return;
    }
    if (!version) {
      setBusy(false);
      return;
    }
    const input = {
      activityVersionId: version,
      audienceType,
      seatIds: audienceType === 'named_learners' ? [...selectedSeats].sort() : [],
      dueAt: date.instant,
      timeZone: date.timeZone,
    };
    const payload = JSON.stringify(input);
    if (request.current?.payload !== payload)
      request.current = { payload, id: `assign:${newClientId()}` };
    const result = await api.assignLearningActivity(classroomId, {
      ...input,
      requestId: request.current.id,
    });
    if (!activeStage.current) return;
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message || 'Не удалось назначить задание.');
      return;
    }
    onAssigned(
      prepared?.title ?? activity?.title ?? task.title.trim(),
      result.data.assignedCount,
      audienceType === 'whole_class',
    );
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={busy ? undefined : close}>
      <section
        className="modal learning-assign-dialog issue-classroom class-issue-page"
        role="dialog"
        aria-modal="true"
        aria-labelledby="learning-assign-title"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) close();
        }}
      >
        <header>
          <div>
            <h2 id="learning-assign-title">
              {prepared?.materialOnly ? 'Выдать материал' : 'Назначить задание'}
            </h2>
            <p>
              {prepared
                ? published
                  ? busy
                    ? 'Отправляем в «Моё обучение»…'
                    : 'Страница сохранена. Повторите выдачу.'
                  : 'Проверьте получателей и срок. Страница появится у них в «Моём обучении».'
                : 'Соберите страницу с изображениями, видео и HTML или напишите короткое условие ниже.'}
            </p>
          </div>
          <button
            type="button"
            ref={closeButton}
            className="modal-close"
            aria-label={prepared ? 'Вернуться в редактор' : 'Закрыть'}
            onClick={close}
            disabled={busy}
          >
            ×
          </button>
        </header>
        {quick && !locked && (
          <div className="class-issue-start">
            <button
              type="button"
              aria-label={hasText ? 'Оформить задание' : 'Создать новое задание'}
              aria-describedby="class-issue-assignment-note"
              onClick={() => openPage(false)}
              disabled={busy}
            >
              <MaterialIcon kind="essay" />
              <span>
                {hasText ? 'Оформить задание' : 'Создать новое задание'}
                <small id="class-issue-assignment-note">С ответом, тестом или проектом</small>
              </span>
              <span aria-hidden="true">→</span>
            </button>
            <button
              type="button"
              aria-label={hasText ? 'Оформить материал' : 'Создать материал'}
              aria-describedby="class-issue-material-note"
              onClick={() => openPage(true)}
              disabled={busy}
            >
              <MaterialIcon kind="course" />
              <span>
                {hasText ? 'Оформить материал' : 'Создать материал'}
                <small id="class-issue-material-note">Для изучения без сдачи работы</small>
              </span>
              <span aria-hidden="true">→</span>
            </button>
          </div>
        )}
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        {loadError ? (
          <p role="alert">
            {loadError}{' '}
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setLoadError(null);
                setRevision((value) => value + 1);
              }}
            >
              Повторить
            </button>
          </p>
        ) : activities === null || students === null ? (
          <p role="status">Загружаем материалы и класс…</p>
        ) : (
          <form onSubmit={(event) => void submit(event)}>
            <div className="issue-contents">
              {prepared ? (
                <div className="class-issue-confirm">
                  <MaterialIcon kind={study ? 'course' : 'essay'} />
                  <div>
                    <small>{study ? 'Материал для изучения' : 'Задание'}</small>
                    <strong>{prepared.title}</strong>
                  </div>
                </div>
              ) : (
                <>
                  {drafts.length > 0 && !locked && quick ? (
                    <details className="class-issue-drafts">
                      <summary>Продолжить черновик</summary>
                      <label className="learning-assign-field">
                        Черновик
                        <select
                          aria-label="Черновик"
                          value={draftId}
                          disabled={busy}
                          onChange={(event) => setDraftId(event.target.value)}
                        >
                          <option value="" disabled>
                            Выберите черновик
                          </option>
                          {drafts.map((draft) => (
                            <option key={draft.id} value={draft.id}>
                              {draft.kind === 'manual' ? 'Материал · ' : ''}
                              {draft.title}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={!draftId || busy || locked}
                        onClick={() => {
                          if (
                            !hasText ||
                            window.confirm('Открыть черновик без сохранения набранного текста?')
                          )
                            onCreate(draftId, undefined, choices);
                        }}
                      >
                        Открыть черновик
                      </button>
                    </details>
                  ) : null}
                  {draftError ? <p role="status">Черновики временно недоступны.</p> : null}
                  {activities.length ? (
                    <ReadyTaskPicker
                      items={activities}
                      selected={activityVersionId}
                      disabled={busy || locked}
                      onSelect={setActivityVersionId}
                    />
                  ) : null}
                  {quick ? (
                    <TeacherQuickIssue
                      value={task}
                      onChange={setTask}
                      disabled={busy || locked}
                      onAdvanced={(draft) => onCreate(undefined, draft, choices)}
                    />
                  ) : null}
                </>
              )}
              {(prepared ?? activity)?.instructions ? (
                <p className="learning-assign-preview">{(prepared ?? activity)?.instructions}</p>
              ) : null}
            </div>
            <div className="issue-audience">
              <fieldset disabled={busy || locked} className="learning-audience-options">
                <legend>Кому</legend>
                <label>
                  <input
                    type="radio"
                    name="audience"
                    checked={audienceType === 'whole_class'}
                    onChange={() => setAudienceType('whole_class')}
                  />
                  Весь класс
                </label>
                <label>
                  <input
                    type="radio"
                    name="audience"
                    checked={audienceType === 'named_learners'}
                    onChange={() => setAudienceType('named_learners')}
                  />
                  Выбранные ученики
                </label>
              </fieldset>
              {audienceType === 'named_learners' ? (
                <>
                  {students.length > 8 && (
                    <label className="learning-assign-field">
                      <span className="sr-only">Поиск по списку класса</span>
                      <input
                        type="search"
                        value={rosterQuery}
                        disabled={busy || locked}
                        placeholder="Найти ученика"
                        onChange={(event) => setRosterQuery(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') event.preventDefault();
                          if (event.key === 'Escape' && rosterQuery) event.stopPropagation();
                        }}
                      />
                    </label>
                  )}
                  <div className="learning-learner-picker" aria-label="Ученики">
                    {students.length > 0 && !matchingStudents?.length ? (
                      <p role="status">Никого не нашли. Измените запрос.</p>
                    ) : null}
                    {!students.length ? <p>В классе нет доступных учеников.</p> : null}
                    {selectedSeats.some((id) => !students.some((student) => student.id === id)) && (
                      <p role="alert">
                        Состав класса изменился.
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={busy || locked}
                          onClick={() => setSelectedSeats([])}
                        >
                          Выбрать заново
                        </button>
                      </p>
                    )}
                    {matchingStudents?.map((student) => (
                      <label key={student.id}>
                        <input
                          type="checkbox"
                          disabled={busy || locked}
                          checked={selectedSeats.includes(student.id)}
                          onChange={(event) =>
                            setSelectedSeats((current) =>
                              event.target.checked
                                ? [...current, student.id]
                                : current.filter((id) => id !== student.id),
                            )
                          }
                        />
                        {student.displayLabel}
                      </label>
                    ))}
                  </div>
                </>
              ) : null}
              <label className="learning-assign-field">
                <span>Срок</span>
                <input
                  disabled={busy || locked}
                  aria-label="Срок"
                  type="datetime-local"
                  value={dueAt}
                  onChange={(event) => setDueAt(event.target.value)}
                />
                <small>
                  {Intl.DateTimeFormat().resolvedOptions().timeZone} · оставьте пустым, если срока
                  нет.
                </small>
              </label>
              <IssueSummary
                title={quick ? task.title : ''}
                instructions={task.instructions}
                mode={
                  study
                    ? responseNames.study
                    : quick
                      ? responseNames[task.kind]
                      : activity
                        ? responseNames[activity.kind]
                        : undefined
                }
                count={targetCount}
                dueAt={dueAt}
                whole={audienceType === 'whole_class'}
                named={audienceType === 'named_learners'}
              />
            </div>
            <footer>
              <button type="button" className="btn-secondary" onClick={close} disabled={busy}>
                {prepared ? 'К редактору' : 'Отмена'}
              </button>
              <button type="submit" className="portal-create-button" disabled={!canSubmit}>
                {busy
                  ? 'Назначаем…'
                  : locked
                    ? 'Повторить выдачу'
                    : study
                      ? 'Выдать материал'
                      : prepared
                        ? 'Опубликовать и назначить'
                        : quick
                          ? audienceType === 'whole_class'
                            ? 'Выдать классу'
                            : 'Выдать выбранным'
                          : 'Назначить'}
              </button>
            </footer>
          </form>
        )}
      </section>
    </div>
  );
}
