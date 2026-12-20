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
  blankTask,
  createQuickPublication,
  responseNames,
  taskDraft,
  validTask,
} from '../learning/teacher-quick-issue';
import { publishStudyMaterial } from '../learning/study-material';
import { IssueSummary, ReadyTaskPicker, TeacherQuickIssue } from './TeacherQuickIssue';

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
  const [drafts, setDrafts] = useState<{ id: string; title: string }[]>([]);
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
            (item.kind === 'project' ||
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
  const study = quick && task.kind === 'study';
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

  function close() {
    if (busy) return;
    if (
      locked &&
      !window.confirm('Выдача не подтверждена. Лучше повторить её в этом окне. Всё равно закрыть?')
    )
      return;
    if (
      !locked &&
      quick &&
      (task.title || task.instructions) &&
      !window.confirm('Закрыть без сохранения условия?')
    )
      return;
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
    if (study) {
      const input = {
        classroomId,
        title: task.title.trim(),
        instructions: task.instructions.trim(),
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
    let version = published ?? activity?.versionId;
    if (quick && !version) {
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
        setError(result.error.message || 'Не удалось опубликовать задание.');
        return;
      }
      version = result.data.id;
      setPublished(version);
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
        className="modal learning-assign-dialog issue-classroom"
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
            <h2 id="learning-assign-title">Назначить задание</h2>
            <p>
              {prepared
                ? published
                  ? busy
                    ? 'Идёт выдача задания.'
                    : 'Версия опубликована. Повторите выдачу.'
                  : 'Версия будет опубликована только после подтверждения выдачи.'
                : 'Создайте новое или выберите готовое задание для класса.'}
            </p>
          </div>
          <button
            type="button"
            ref={closeButton}
            className="modal-close"
            aria-label="Закрыть"
            onClick={close}
            disabled={busy}
          >
            ×
          </button>
        </header>
        {prepared ? null : (
          <div className="classroom-assignment-issue" hidden={locked}>
            <button
              type="button"
              className="btn-secondary"
              onClick={() =>
                onCreate(
                  undefined,
                  task.title || task.instructions
                    ? taskDraft(task, task.kind === 'study' ? 'essay' : task.kind)
                    : undefined,
                  choices,
                )
              }
              disabled={busy || locked}
            >
              Создать новое задание<span aria-hidden="true"> · редактор</span>
            </button>
            {drafts.length > 0 && !task.title && !task.instructions ? (
              <details>
                <summary>Продолжить черновик</summary>
                <label className="learning-assign-field">
                  Черновик
                  <select
                    aria-label="Черновик"
                    value={draftId}
                    onChange={(event) => setDraftId(event.target.value)}
                  >
                    <option value="" disabled>
                      Выберите черновик
                    </option>
                    {drafts.map((draft) => (
                      <option key={draft.id} value={draft.id}>
                        {draft.title}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!draftId || busy || locked}
                  onClick={() => onCreate(draftId, undefined, choices)}
                >
                  Открыть черновик
                </button>
              </details>
            ) : null}
            {draftError ? <p role="status">Черновики временно недоступны.</p> : null}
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
                <strong>{prepared.title}</strong>
              ) : (
                <>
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
                <div className="learning-learner-picker" aria-label="Ученики">
                  {!students.length ? <p>В классе нет доступных учеников.</p> : null}
                  {selectedSeats.some((id) => !students.some((student) => student.id === id)) && (
                    <p role="alert">
                      Состав класса изменился.
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => setSelectedSeats([])}
                      >
                        Выбрать заново
                      </button>
                    </p>
                  )}
                  {students.map((student) => (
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
                  Дата и время: {Intl.DateTimeFormat().resolvedOptions().timeZone}. Пусто — без
                  срока.
                </small>
              </label>
              <IssueSummary
                title={quick ? task.title : ''}
                instructions={task.instructions}
                mode={
                  quick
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
                    : prepared
                      ? 'Опубликовать и назначить'
                      : quick
                        ? study
                          ? 'Выдать материал'
                          : audienceType === 'whole_class'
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
