import {
  AuthoringStart,
  MaterialIcon,
  materialKind,
  materialNames,
  type LessonSource,
} from '../components/AuthoringStart';
import { LessonAttachmentPreview } from '../components/LessonAttachmentPreview';
import { checkTaskFile, checkTaskImage } from '../learning/lesson-attachments';
import { PortalLink } from '../components/PortalLink';
import { QuizActivityEditor, type SaveQuizContent } from '../components/QuizActivityEditor';
import { AuthorVersionHistory } from '../components/AuthorVersionHistory';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  api,
  type AuthoredActivityDraft,
  type AuthoredActivityLearnerPreview,
  type Classroom,
  type ClassroomStudentSeat,
  type ModuleSummary,
} from '../api';
import { GrowingTextarea } from '../components/GrowingTextarea';
import { AssignmentView } from '../components/AssignmentView';
import { AuthoredTaskBlocksEditor } from '../components/AuthoredTaskBlocksEditor';
import { publishForAssignment, type AssignmentDraft } from '../learning/prepare-assignment';
import { assignmentDateTime } from '../learning/assignment-date-time';
import { newClientId } from '../client-id';
import { AuthorLifecycleActions, AuthorLifecycleBin } from '../components/AuthorLifecycle';
import {
  ReadyTaskPicker,
  TeacherQuickIssue,
  IssueSummary,
  TaskTemplatePicker,
} from '../components/TeacherQuickIssue';
import {
  activityDefaults as initial,
  blankTask,
  createQuickPublication,
  validTask,
  responseNames,
} from '../learning/teacher-quick-issue';
import { publishStudyMaterial } from '../learning/study-material';
import './assignment-library.css';
import './lesson-composer.css';
import { taskHtmlSource } from '../learning/task-html';

async function readDraftImage(file: File): Promise<string> {
  const reader = new FileReader();
  return new Promise<string>((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Не удалось прочитать изображение.'));
    reader.readAsDataURL(file);
  });
}

function checkDraftImage(file: File): string | null {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    return 'Подойдёт PNG, JPEG или WebP.';
  }
  if (file.size < 1 || file.size > 400_000) {
    return 'Картинка должна быть до 400 КБ.';
  }
  return null;
}

async function saveTaskImage(id: string, revision: number, file: File, slot = -1) {
  if (file.size <= 400_000)
    return api.saveAuthoredActivityTaskImage(id, revision, await readDraftImage(file), slot);
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[file.type];
  if (!extension) throw new Error('Подойдёт PNG, JPEG или WebP.');
  return api.uploadAuthoredActivityTaskAttachment(
    id,
    revision,
    new File([file], `image.${extension}`, { type: file.type }),
    slot,
  );
}

function isAssignableModule(module: ModuleSummary): boolean {
  return module.creatable && module.learningCapabilities?.assignable === true;
}

function PublishedContent({
  preview,
  reading,
}: {
  readonly preview: AuthoredActivityLearnerPreview;
  readonly reading: boolean;
}) {
  return (
    <AssignmentView
      assignment={reading ? { ...preview.assignment, goal: null } : preview.assignment}
    />
  );
}

function LearnerPreviewPanel({
  preview,
  modules,
  reading,
}: {
  readonly preview: AuthoredActivityLearnerPreview;
  readonly modules: readonly ModuleSummary[];
  readonly reading: boolean;
}) {
  const maxAttempts = (preview.policies['attemptPolicy'] as Record<string, unknown> | null)?.[
    'maxAttempts'
  ];
  const lateMode = String(
    (preview.policies['latePolicy'] as Record<string, unknown> | null)?.['mode'] ?? '',
  );
  const lateLabel =
    lateMode === 'allow_until_close'
      ? 'Можно сдать до закрытия задания'
      : lateMode === 'block_at_due'
        ? 'Сдача после срока запрещена'
        : lateMode === 'allow_mark_late'
          ? 'Можно сдать с отметкой опоздания'
          : 'По правилам задания';
  const sourceLabel =
    preview.source.kind === 'draft'
      ? `Сохранённый черновик r${preview.source.draftRevision ?? '?'}`
      : `Опубликованная версия ${preview.source.versionNumber ?? '?'}`;
  const resultLabel =
    preview.resultMode === 'graded'
      ? 'Баллы'
      : preview.resultMode === 'completion'
        ? 'Выполнение'
        : 'Без оценки';
  return (
    <article aria-label="Предпросмотр как ученик" data-testid="learner-preview">
      <p className="account-hint">{sourceLabel} · только чтение.</p>
      <h3>{preview.assignment.title}</h3>
      <PublishedContent preview={preview} reading={reading} />
      {reading ? (
        <p className="account-hint">Материал для чтения. Ученик сможет отметить его прочитанным.</p>
      ) : (
        <>
          <dl>
            <div>
              <dt>Среда</dt>
              <dd>
                {preview.moduleKey === null
                  ? 'Без редактора проекта'
                  : (modules.find((module) => module.moduleKey === preview.moduleKey)
                      ?.displayName ?? preview.moduleKey)}
              </dd>
            </div>
            <div>
              <dt>Результат</dt>
              <dd>
                {resultLabel}
                {preview.maxPoints === null ? '' : ` · макс. ${preview.maxPoints}`}
              </dd>
            </div>
            <div>
              <dt>Попыток</dt>
              <dd>
                {typeof maxAttempts === 'number' && Number.isFinite(maxAttempts)
                  ? maxAttempts
                  : 'По правилам задания'}
              </dd>
            </div>
            <div>
              <dt>После срока</dt>
              <dd>{lateLabel}</dd>
            </div>
          </dl>
          <p className="account-hint">
            Здесь можно прочитать задание. Запуск и сдача доступны только при прохождении.
          </p>
        </>
      )}
    </article>
  );
}

type AssignmentSelection = AssignmentDraft & { published?: AuthoredActivityLearnerPreview };

interface DeliveredAssignment {
  classroomId: string;
  classroomTitle: string;
  assignmentId: string | null;
  publication?: { id: string; versionId: string };
  count: number;
}

interface AssignmentAttempt {
  selected: Set<string>;
  seats: Map<string, string[]>;
  versionId?: string;
  quickRootId?: string;
  timeZone?: string;
  dueDate: string;
  submittedDueAt: string | null | undefined;
  completed: Map<string, DeliveredAssignment>;
  requestIds: Map<string, string>;
}

type PendingTaskMedia = {
  role: 'image' | 'file';
  name: string;
  file: File;
  replaceAt?: number;
};

async function saveTaskPdf(id: string, revision: number, file: File, slot = -1) {
  if (!file.name.toLowerCase().endsWith('.pdf'))
    return api.uploadAuthoredActivityTaskAttachment(id, revision, file, slot);
  if (file.size > 400_000) return api.uploadLargeAuthoredActivityTaskPdf(id, revision, file, slot);
  return api.saveAuthoredActivityTaskFile(
    id,
    revision,
    file.name,
    await readDraftImage(file),
    slot,
  );
}

function newAssignmentAttempt(): AssignmentAttempt {
  return {
    selected: new Set(),
    seats: new Map(),
    dueDate: '',
    submittedDueAt: undefined,
    completed: new Map(),
    requestIds: new Map(),
  };
}

function AssignmentRecipients({
  classroom,
  seats,
  onChange,
}: {
  readonly classroom: Classroom;
  readonly seats: string[] | undefined;
  readonly onChange: (seats: string[] | undefined) => void;
}): JSX.Element {
  const [roster, setRoster] = useState<ClassroomStudentSeat[] | null>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const named = seats !== undefined;
  useEffect(() => {
    if (!named) return;
    let active = true;
    setError('');
    setRoster(null);
    void api.listClassroomRoster(classroom.id).then((result) => {
      if (!active) return;
      if (result.ok)
        setRoster(
          result.data.items.filter(
            (student) => student.status === 'active' || student.status === 'issued',
          ),
        );
      else setError(result.error.message || 'Не удалось загрузить учеников.');
    });
    return () => {
      active = false;
    };
  }, [classroom.id, named, retry]);

  return (
    <div
      className="teacher-class-recipients"
      role="group"
      aria-label={`Получатели в классе ${classroom.title}`}
    >
      <label>
        <input
          type="radio"
          name={classroom.id}
          checked={!named}
          onChange={() => onChange(undefined)}
        />
        Весь класс
      </label>
      <label>
        <input type="radio" name={classroom.id} checked={named} onChange={() => onChange([])} />
        Выбранные ученики
      </label>
      {seats && (
        <div className="teacher-recipient-list">
          {error ? (
            <p role="alert">
              {error}{' '}
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setRetry((current) => current + 1)}
              >
                Повторить
              </button>
            </p>
          ) : roster === null ? (
            <p role="status">Загружаем учеников…</p>
          ) : !roster.length ? (
            <p>В классе нет доступных учеников.</p>
          ) : (
            roster.map((student) => (
              <label key={student.id}>
                <input
                  type="checkbox"
                  checked={seats.includes(student.id)}
                  onChange={(event) =>
                    onChange(
                      event.target.checked
                        ? [...seats, student.id].sort()
                        : seats.filter((id) => id !== student.id),
                    )
                  }
                />
                {student.displayLabel}
              </label>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function DeliveredPreview({ id, versionId }: { readonly id: string; readonly versionId: string }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<AuthoredActivityLearnerPreview | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open || preview) return;
    let active = true;
    setError('');
    void api.previewAuthoredActivityVersion(id, versionId).then((result) => {
      if (!active) return;
      if (
        result.ok &&
        result.data.source.kind === 'published' &&
        result.data.source.id === versionId
      )
        setPreview(result.data);
      else setError(result.ok ? 'Эта версия больше недоступна.' : result.error.message);
    });
    return () => {
      active = false;
    };
  }, [id, versionId, open, preview]);
  return (
    <details className="author-version" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Открыть как ученик</summary>
      {preview ? (
        <LearnerPreviewPanel preview={preview} modules={[]} reading={preview.kind === 'manual'} />
      ) : error ? (
        <p role="alert">{error}</p>
      ) : open ? (
        <p role="status">Открываем выданную версию…</p>
      ) : null}
    </details>
  );
}

function AssignmentAssignDialog({
  draft: prepared,
  ready = [],
  onAdvanced,
  onDirtyChange,
  attempt,
  onClose,
  onAssigned,
  onPublished,
  onBusyChange,
}: {
  readonly draft: AssignmentSelection | null;
  readonly ready?: readonly {
    id: string;
    versionId: string;
    title: string;
    draftRevision: number;
    kind: string;
  }[];
  readonly onAdvanced?: (draft: AuthoredActivityDraft) => void;
  readonly onDirtyChange?: (dirty: boolean) => void;
  readonly attempt: AssignmentAttempt;
  readonly onClose: () => void;
  readonly onAssigned: (message: string, deliveries: DeliveredAssignment[]) => void;
  readonly onPublished: (versionId: string) => void;
  readonly onBusyChange: (busy: boolean) => void;
}): JSX.Element {
  const [task, setTask] = useState(blankTask);
  const [publishQuick] = useState(createQuickPublication);
  const [readyDraft, setReadyDraft] = useState<AssignmentSelection | null>(null);
  const draft = prepared ?? readyDraft;
  const [quickCreate, setQuickCreate] = useState(false);
  const choosingPublication = !draft && ready.length > 0 && !quickCreate;
  const study = draft ? !!draft.materialOnly : task.kind === 'study';
  const [classSearch, setClassSearch] = useState('');
  const [classrooms, setClassrooms] = useState<Classroom[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(attempt.selected);
  const [seats, setSeats] = useState(attempt.seats);
  const [dueDate, setDueDate] = useState(attempt.dueDate);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const mounted = useRef(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const locked = attempt.submittedDueAt !== undefined;
  const currentCount = (classrooms ?? [])
    .filter((item) => selected.has(item.id))
    .reduce((sum, item) => sum + (seats.get(item.id)?.length ?? item.studentCount), 0);
  const valid =
    !choosingPublication &&
    (draft !== null || validTask(task)) &&
    (!study || !!draft || selected.size === 1) &&
    selected.size > 0 &&
    [...selected].every(
      (id) =>
        attempt.completed.has(id) ||
        (classrooms?.some((classroom) => classroom.id === id) && seats.get(id)?.length !== 0),
    );

  useEffect(() => {
    mounted.current = true;
    const previousFocus = document.activeElement;
    const backdrop = closeButton.current?.closest<HTMLElement>('.teacher-overlay-backdrop');
    const previousOverflow = document.documentElement.style.overflow;
    const blocked: HTMLElement[] = [];
    // Keep the document and the persistent shortcuts out of the modal's tab order.
    let node = backdrop;
    while (node && node.parentElement && node.parentElement !== document.body) {
      for (const sibling of node.parentElement.children) {
        if (sibling !== node && sibling instanceof HTMLElement && !sibling.inert) {
          blocked.push(sibling);
          sibling.inert = true;
        }
      }
      node = node.parentElement;
    }
    document.documentElement.style.overflow = 'hidden';
    closeButton.current?.focus();
    return () => {
      mounted.current = false;
      for (const item of blocked) item.inert = false;
      document.documentElement.style.overflow = previousOverflow;
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected)
        previousFocus.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    let active = true;
    void api.listClassrooms().then((result) => {
      if (!active) return;
      if (result.ok) setClassrooms(result.data.items.filter((item) => item.archivedAt === null));
      else setLoadError(result.error.message || 'Классы временно недоступны.');
    });
    return () => {
      active = false;
    };
  }, [retry]);

  function changeBusy(value: boolean) {
    setBusy(value);
    onBusyChange(value);
  }

  useEffect(() => {
    onDirtyChange?.(!!(task.title || task.instructions));
  }, [onDirtyChange, task]);

  async function selectReady(versionId: string) {
    const item = ready.find((entry) => entry.versionId === versionId);
    setError(null);
    if (!item) {
      setReadyDraft(null);
      return;
    }
    changeBusy(true);
    const result = await api.previewAuthoredActivityVersion(item.id, versionId);
    if (!mounted.current) return;
    changeBusy(false);
    if (
      !result.ok ||
      result.data.source.kind !== 'published' ||
      result.data.source.id !== versionId ||
      (result.data.kind && result.data.kind !== item.kind)
    ) {
      setError(!result.ok ? result.error.message : 'Не удалось подтвердить опубликованную версию.');
      return;
    }
    setReadyDraft({
      id: item.id,
      revision: item.draftRevision,
      title: result.data.assignment.title,
      instructions: result.data.assignment.brief,
      published: result.data,
    });
  }

  async function assign(): Promise<void> {
    if (busy || !valid) return;
    const date =
      attempt.submittedDueAt !== undefined && attempt.timeZone
        ? { ok: true as const, instant: attempt.submittedDueAt, timeZone: attempt.timeZone }
        : assignmentDateTime(dueDate);
    if (!date.ok) {
      setError(date.message);
      return;
    }
    changeBusy(true);
    setError(null);
    if (study && !draft) {
      const classroomId = [...selected][0]!;
      const classroom = classrooms?.find((entry) => entry.id === classroomId);
      const requestKey = attempt.requestIds.get(classroomId) ?? newClientId();
      attempt.requestIds.set(classroomId, requestKey);
      attempt.submittedDueAt = date.instant;
      attempt.timeZone = date.timeZone;
      const result = await publishStudyMaterial({
        title: task.title.trim(),
        instructions: task.instructions.trim(),
        classroomId,
        ...(seats.has(classroomId) ? { learnerIds: seats.get(classroomId)! } : {}),
        ...(date.instant ? { dueAt: date.instant } : {}),
        requestKey,
      });
      if (!mounted.current) return;
      changeBusy(false);
      if (!result.ok) {
        setError(result.error.message || 'Материал не выдан. Повторите попытку.');
        return;
      }
      onAssigned(
        'Материал «' + task.title.trim() + '» выдан. Получателей сейчас · ' + currentCount + '.',
        [
          {
            classroomId,
            classroomTitle: classroom?.title ?? 'Класс',
            assignmentId: null,
            count: currentCount,
          },
        ],
      );
      return;
    }
    if (draft?.published?.source.id) attempt.versionId = draft.published.source.id;
    if (!attempt.versionId) {
      const result = draft
        ? await publishForAssignment(draft)
        : await publishQuick(
            task,
            () => mounted.current,
            (rootId) => {
              attempt.quickRootId = rootId;
            },
          );
      if (!mounted.current) return;
      if (!result?.ok) {
        setError(result?.error.message || 'Не удалось опубликовать задание.');
        changeBusy(false);
        return;
      }
      attempt.versionId = result.data.id;
      onPublished(attempt.versionId);
    }
    // A retry reuses the same version, audience, instant and idempotency key.
    attempt.submittedDueAt = date.instant;
    attempt.timeZone = date.timeZone;
    const targets = [...selected].filter((id) => !attempt.completed.has(id));
    for (const classroomId of targets) {
      let requestId = attempt.requestIds.get(classroomId);
      if (!requestId) {
        requestId = newClientId();
        attempt.requestIds.set(classroomId, requestId);
      }
      const seatIds = seats.get(classroomId);
      const result =
        study && draft
          ? await publishStudyMaterial({
              classroomId,
              title: draft.title.trim(),
              materialVersionId: attempt.versionId,
              ...(seatIds ? { learnerIds: seatIds } : {}),
              ...(date.instant ? { dueAt: date.instant } : {}),
              requestKey: requestId,
            })
          : await api.assignLearningActivity(classroomId, {
              activityVersionId: attempt.versionId,
              audienceType: seatIds ? 'named_learners' : 'whole_class',
              seatIds: seatIds ?? [],
              dueAt: date.instant,
              timeZone: date.timeZone,
              requestId,
            });
      if (!mounted.current) return;
      if (!result.ok) {
        const done = attempt.completed.size;
        setError(
          done > 0
            ? `Назначено в ${done} из ${selected.size} классов. Для остальных повторите назначение. ${result.error.message || ''}`
            : result.error.message || 'Не удалось назначить задание. Повторите попытку.',
        );
        changeBusy(false);
        return;
      }
      const sourceId = draft?.id ?? attempt.quickRootId;
      attempt.completed.set(classroomId, {
        ...(sourceId ? { publication: { id: sourceId, versionId: attempt.versionId } } : {}),
        classroomId,
        classroomTitle: classrooms?.find((item) => item.id === classroomId)?.title ?? 'Класс',
        assignmentId: 'assignmentId' in result.data ? result.data.assignmentId : null,
        count:
          'assignedCount' in result.data
            ? result.data.assignedCount
            : (seatIds?.length ??
              classrooms?.find((entry) => entry.id === classroomId)?.studentCount ??
              0),
      });
    }
    changeBusy(false);
    const deliveries = [...attempt.completed.values()];
    const assigned = deliveries.reduce((sum, value) => sum + value.count, 0);
    onAssigned(
      study
        ? 'Материал выдан. Получателей сейчас · ' + assigned + '.'
        : attempt.completed.size === 1
          ? `Задание назначено. Учеников: ${assigned}.`
          : `Задание назначено в классы: ${attempt.completed.size}. Учеников: ${assigned}.`,
      deliveries,
    );
  }

  return (
    <div className="teacher-overlay-backdrop" role="presentation">
      <section
        className={
          prepared
            ? 'teacher-assign-dialog compose-recipients'
            : 'teacher-assign-dialog issue-quick-dialog'
        }
        role="dialog"
        aria-modal="true"
        aria-labelledby="assign-dialog-title"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) onClose();
        }}
      >
        <header>
          <div>
            <span>
              {prepared ? (study ? 'Выдача материала' : 'Выдача задания') : 'Мои материалы'}
            </span>
            <h2 id="assign-dialog-title">{prepared ? prepared.title : 'Выдать задание'}</h2>
          </div>
          <button
            type="button"
            ref={closeButton}
            className="teacher-icon-button"
            aria-label="Закрыть"
            disabled={busy}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="teacher-assign-body">
          <div className="issue-contents">
            {!prepared && ready.length > 0 && (
              <ReadyTaskPicker
                items={ready}
                placeholder={quickCreate ? 'Новое задание' : 'Выберите опубликованное задание'}
                selected={readyDraft?.published?.source.id ?? ''}
                disabled={busy || locked}
                onSelect={(id) => void selectReady(id)}
              />
            )}
            {choosingPublication && onAdvanced && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy || locked}
                onClick={() => setQuickCreate(true)}
              >
                Составить новое задание
              </button>
            )}
            {!draft && !choosingPublication && onAdvanced && (
              <TeacherQuickIssue
                value={task}
                onChange={setTask}
                onAdvanced={onAdvanced}
                disabled={busy || locked}
              />
            )}
            <p className="teacher-muted">
              {choosingPublication
                ? 'Выберите задание из библиотеки и укажите получателей.'
                : locked
                  ? 'При повторе выдачи уже подтверждённые классы пропускаются.'
                  : draft?.published
                    ? `Ученики получат опубликованную версию №${draft.published.source.versionNumber}. Изменения в черновике не попадут в класс.`
                    : !draft
                      ? study
                        ? 'Урок сохранится в ваших курсах после выдачи.'
                        : 'Задание сохранится в ваших материалах при выдаче.'
                      : study
                        ? 'Страница появится в «Моём обучении». Ученики смогут отметить её прочитанной.'
                        : 'Задание появится в «Моём обучении». Ответы будут видны в журнале класса.'}
            </p>
            {draft?.published ? (
              <details className="author-version">
                <summary>{study ? 'Посмотреть материал' : 'Посмотреть задание'}</summary>
                <PublishedContent preview={draft.published} reading={study} />
              </details>
            ) : null}
          </div>
          <div className="issue-audience">
            <fieldset disabled={busy}>
              <legend>Кому</legend>
              {classrooms && classrooms.length > 5 && (
                <input
                  type="search"
                  className="compose-search"
                  aria-label="Поиск класса"
                  value={classSearch}
                  placeholder="Найти класс"
                  onChange={(e) => setClassSearch(e.target.value)}
                />
              )}
              {study && !draft && <small>Материал можно выдать одному классу за раз.</small>}
              {study && !draft && selected.size > 1 && (
                <p role="alert">Оставьте один класс для выдачи материала.</p>
              )}
              {loadError ? (
                <p role="alert">
                  {loadError}{' '}
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setLoadError(null);
                      setRetry((current) => current + 1);
                    }}
                  >
                    Повторить
                  </button>
                </p>
              ) : classrooms === null ? (
                <p role="status">Загружаем классы…</p>
              ) : classrooms.length === 0 ? (
                <p className="teacher-muted">
                  Нет активных классов.{' '}
                  <PortalLink href="#/classrooms">Перейти к созданию класса</PortalLink>
                </p>
              ) : (
                <div className="teacher-class-picker">
                  {!classrooms.some((c) =>
                    c.title.toLowerCase().includes(classSearch.toLowerCase().trim()),
                  ) && <p role="status">Ничего не найдено. Измените запрос.</p>}
                  {classrooms
                    .filter(
                      (c) =>
                        selected.has(c.id) ||
                        c.title.toLowerCase().includes(classSearch.toLowerCase().trim()),
                    )
                    .map((classroom) => (
                      <div key={classroom.id} className="teacher-class-choice">
                        <label>
                          <input
                            type="checkbox"
                            checked={selected.has(classroom.id)}
                            disabled={
                              locked ||
                              (study && !draft && selected.size > 0 && !selected.has(classroom.id))
                            }
                            onChange={(event) => {
                              const next = new Set(selected);
                              if (event.target.checked) next.add(classroom.id);
                              else {
                                next.delete(classroom.id);
                                const updated = new Map(seats);
                                updated.delete(classroom.id);
                                setSeats(updated);
                                attempt.seats = updated;
                              }
                              attempt.selected = next;
                              setSelected(next);
                            }}
                          />
                          <span>
                            <strong>{classroom.title}</strong>
                            <small>
                              {attempt.completed.has(classroom.id)
                                ? 'Назначено'
                                : `${classroom.studentCount} учеников`}
                            </small>
                          </span>
                        </label>
                        {selected.has(classroom.id) &&
                          (locked ? (
                            <p className="teacher-muted">
                              {seats.has(classroom.id)
                                ? `Выбрано учеников: ${seats.get(classroom.id)?.length}`
                                : 'Весь класс'}
                            </p>
                          ) : (
                            <AssignmentRecipients
                              classroom={classroom}
                              seats={seats.get(classroom.id)}
                              onChange={(ids) => {
                                const updated = new Map(seats);
                                if (ids) updated.set(classroom.id, ids);
                                else updated.delete(classroom.id);
                                attempt.seats = updated;
                                setSeats(updated);
                              }}
                            />
                          ))}
                      </div>
                    ))}
                </div>
              )}
              {locked && classrooms && !valid && (
                <p role="alert">
                  Один из выбранных классов больше недоступен. Проверьте уже выданные задания.
                </p>
              )}
            </fieldset>

            <label className="teacher-field">
              <span>Срок</span>
              <input
                type="datetime-local"
                value={dueDate}
                disabled={busy || locked}
                onChange={(event) => {
                  attempt.dueDate = event.target.value;
                  setDueDate(event.target.value);
                }}
              />
              <small>
                {locked
                  ? 'Срок закреплён для повторной попытки.'
                  : `Часовой пояс ${Intl.DateTimeFormat().resolvedOptions().timeZone}. Можно оставить пустым.`}
              </small>
            </label>

            <IssueSummary
              count={currentCount}
              dueAt={dueDate}
              title={draft?.published ? '' : (draft?.title ?? task.title)}
              instructions={draft?.instructions ?? task.instructions}
              whole={[...selected].some((id) => !seats.has(id))}
              named={[...selected].some((id) => seats.has(id))}
              mode={draft ? undefined : responseNames[task.kind]}
            />
            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </div>

        <footer>
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
            Отмена
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || !valid}
            onClick={() => void assign()}
          >
            {busy
              ? 'Назначаем…'
              : locked
                ? 'Повторить выдачу'
                : study
                  ? 'Выдать материал'
                  : draft?.published || choosingPublication
                    ? 'Назначить'
                    : prepared
                      ? 'Выдать задание'
                      : 'Опубликовать и назначить'}
          </button>
        </footer>
      </section>
    </div>
  );
}

function InlineCreationFields({
  active,
  busy,
  children,
}: {
  readonly active: boolean;
  readonly busy: boolean;
  readonly children: ReactNode;
}) {
  return active ? (
    <fieldset className="course-inline-task-fields" disabled={busy}>
      {children}
    </fieldset>
  ) : (
    children
  );
}

/** Authoring is independent of the optional educator recipient picker. */
export function AuthoredMaterialsPage({
  embedded = false,
  canTeach = true,
  onAddToCourse,
  startCreating = false,
  onCreateCourse,
  quickIssue = false,
  onChanged,
  onRegisterLeaveGuard,
  courseCreation,
  classroomCreation,
}: {
  readonly courseCreation?: {
    readonly allowResponses?: boolean;
    readonly lessonTitle?: string | undefined;
    readonly materialOnly?: boolean;
    readonly initialFile?: File;
    readonly onClose: () => void;
    readonly onPublished: (rootId: string, versionId: string) => Promise<void>;
  };
  readonly classroomCreation?: {
    readonly draftId: string | null;
    readonly initialTask?: AuthoredActivityDraft;
    readonly onClose: () => void;
    readonly onPrepared: (draft: AssignmentDraft) => void;
  };
  readonly embedded?: boolean;
  readonly onAddToCourse?: (source: LessonSource) => void;
  readonly startCreating?: boolean;
  readonly quickIssue?: boolean;
  readonly onCreateCourse?: () => void;
  readonly canTeach?: boolean;
  readonly onChanged?: () => void;
  readonly onRegisterLeaveGuard?: (guard: (() => boolean) | null) => void;
}): JSX.Element {
  const inlineCreation = courseCreation ?? classroomCreation;
  const [items, setItems] = useState<
    {
      id: string;
      title: string;
      kind: string;
      draftRevision: number;
      currentPublishedVersionId: string | null;
    }[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [modules, setModules] = useState<readonly ModuleSummary[]>([]);
  const [modulesLoading, setModulesLoading] = useState(true);
  const assignableModules = modules.filter(isAssignableModule);
  const [busy, setBusy] = useState(false);
  const inlineOperationRef = useRef(false);
  const [inlineOperationBusy, setInlineOperationBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const emptyDraft: AuthoredActivityDraft = courseCreation?.materialOnly
    ? { ...initial, kind: 'manual' }
    : embedded || inlineCreation
      ? { ...initial, kind: inlineCreation ? 'project' : 'essay' }
      : initial;
  const initialFile = courseCreation?.materialOnly ? courseCreation.initialFile : undefined;
  const [draft, setDraft] = useState<AuthoredActivityDraft>(() =>
    initialFile
      ? {
          ...emptyDraft,
          title: initialFile.name
            .replace(/\.asa-html\.txt$/u, '.html')
            .replace(/\.[^.]+$/u, '')
            .trim()
            .slice(0, 255),
        }
      : (classroomCreation?.initialTask ?? emptyDraft),
  );
  const quizSave = useRef<SaveQuizContent | null>(null);
  const [quizDirty, setQuizDirty] = useState(false);
  const registerQuizSave = useCallback((save: SaveQuizContent | null) => {
    quizSave.current = save;
  }, []);
  const [inheritedGoal, setInheritedGoal] = useState<string | null>(null);
  const [opened, setOpened] = useState<{ id: string; revision: number } | null>(null);
  const [openedKind, setOpenedKind] = useState<string | null>(null);
  const [publishedVersionId, setPublishedVersionId] = useState<string | null>(null);
  const [draftSampleImage, setDraftSampleImage] = useState<string | null>(null);
  const [pendingDraftSample, setPendingDraftSample] = useState<string | null>(null);
  const [pendingTaskMedia, setPendingTaskMedia] = useState<PendingTaskMedia[]>(() => {
    if (!initialFile) return [];
    const role = initialFile.type.startsWith('image/') ? 'image' : 'file';
    return [{ role, name: initialFile.name, file: initialFile }];
  });
  const [preview, setPreview] = useState<
    | { kind: 'loading' }
    | { kind: 'ready'; data: AuthoredActivityLearnerPreview }
    | { kind: 'error'; message: string }
    | null
  >(null);
  const [search, setSearch] = useState('');
  const [screen, setScreen] = useState<'list' | 'editor'>(
    embedded && !inlineCreation && !startCreating ? 'list' : 'editor',
  );
  const [statusFilter, setStatusFilter] = useState<'all' | 'draft' | 'published'>('all');
  const [panel, setPanel] = useState<'settings' | 'preview' | 'history' | null>(null);
  const [quickOpen, setQuickOpen] = useState(quickIssue && canTeach);
  const [studentView, setStudentView] = useState(false);
  const editorForm = useRef<HTMLFormElement>(null);
  const errorId = useId();
  const [invalid, setInvalid] = useState<{ field: string | number; message: string } | null>(null);
  useEffect(() => {
    if (!invalid) return;
    const field = editorForm.current?.querySelector<HTMLElement>(
      typeof invalid.field === 'number' ? '[data-invalid-block]' : invalid.field,
    );
    if (!field) return;
    field.focus({ preventScroll: true });
    field.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  }, [invalid]);
  useEffect(() => {
    if (!error) return;
    const alert = editorForm.current?.querySelector<HTMLElement>(
      '.assignment-document-message.is-error',
    );
    alert?.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  }, [error]);
  useEffect(() => {
    setInvalid(null);
  }, [draft, screen]);
  const [quickDirty, setQuickDirty] = useState(false);
  const [quickAttempt, setQuickAttempt] = useState(newAssignmentAttempt);
  const [assignmentDraft, setAssignmentDraft] = useState<AssignmentSelection | null>(null);
  const [resume, setResume] = useState<AssignmentSelection | null>(null);
  const [publication, setPublication] = useState<LessonSource | null>(null);
  const [delivered, setDelivered] = useState<DeliveredAssignment[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const assignmentAttempt = useRef<{ key: string; value: AssignmentAttempt } | null>(null);
  const request = useRef<{ payload: string; id: string } | null>(null);
  const savedPayload = useRef<string | null>(null);
  const previewRequest = useRef(0);
  const modulesRequest = useRef(0);
  useEffect(() => {
    previewRequest.current += 1;
    setPreview(null);
  }, [draft, opened, publishedVersionId, draftSampleImage, pendingDraftSample]);
  const refresh = useCallback(async () => {
    setLoading(true);
    const result = await api.authoredActivities();
    if (result.ok) setItems(result.data.items);
    else setError(result.error.message || 'Материалы временно недоступны.');
    setLoading(false);
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const refreshModules = useCallback(async () => {
    const requestId = ++modulesRequest.current;
    setModulesLoading(true);
    const result = await api.listModules();
    if (requestId === modulesRequest.current) {
      if (result.ok) {
        setModules(result.data.items);
      } else {
        setModules([]);
        setError(result.error.message || 'Список учебных сред недоступен.');
      }
      setModulesLoading(false);
    }
  }, []);
  useEffect(() => {
    if (embedded && screen === 'list') return;
    void refreshModules();
    return () => {
      modulesRequest.current += 1;
    };
  }, [embedded, refreshModules, screen]);
  const open = useCallback(async (id: string) => {
    setPublication(null);
    setStudentView(false);
    previewRequest.current += 1;
    setPreview(null);
    setPanel(null);
    setAssignmentDraft(null);
    assignmentAttempt.current = null;
    setBusy(true);
    setError(null);
    setActionError(null);
    setDelivered([]);
    setNotice(null);
    const result = await api.authoredActivity(id);
    if (result.ok) {
      const value = result.data.draft;
      setOpened({ id, revision: result.data.draftRevision });
      setOpenedKind(result.data.kind ?? (value.moduleKey === null ? 'manual' : 'project'));
      setPublishedVersionId(result.data.currentPublishedVersionId);
      setDraftSampleImage(result.data.draftSampleImage);
      setInheritedGoal(result.data.inheritedGoal);
      setPendingDraftSample(null);
      setPendingTaskMedia([]);
      const loaded: AuthoredActivityDraft = {
        ...(result.data.kind === 'essay' ||
        result.data.kind === 'quiz' ||
        result.data.kind === 'file'
          ? { kind: result.data.kind }
          : {}),
        title: value.title,
        // A legacy teacher-source draft may have no goal key. Keep that
        // absence until the author edits the goal, so another field's save
        // still inherits the teacher goal when the version is published.
        ...('goal' in value ? { goal: value.goal } : {}),
        ...('blocks' in value ? { blocks: value.blocks } : {}),
        instructions: value.instructions,
        resultMode: value.resultMode,
        maxPoints: value.maxPoints,
        moduleKey: value.moduleKey,
        policies: value.policies,
        quizVersionId: value.quizVersionId ?? null,
        quizDraftId: value.quizDraftId ?? null,
        quizDraftRevision: value.quizDraftRevision ?? null,
        starterProjectVersionId: value.starterProjectVersionId ?? null,
      };
      setDraft(loaded);
      savedPayload.current = JSON.stringify(loaded);
      setPreview(null);
      setScreen('editor');
    } else setError(result.error.message || 'Материал недоступен.');
    setBusy(false);
  }, []);
  const classroomDraftId = classroomCreation?.draftId ?? null;
  useEffect(() => {
    if (classroomDraftId) void open(classroomDraftId);
  }, [classroomDraftId, open]);
  function startNew(kind?: 'manual' | 'essay'): void {
    setStudentView(false);
    setPublication(null);
    setDelivered([]);
    setActionError(null);
    previewRequest.current += 1;
    setPreview(null);
    setPanel(null);
    setAssignmentDraft(null);
    assignmentAttempt.current = null;
    setOpened(null);
    setOpenedKind(null);
    setPublishedVersionId(null);
    savedPayload.current = null;
    setDraftSampleImage(null);
    setPendingDraftSample(null);
    setPendingTaskMedia([]);
    setDraft(kind ? { ...initial, kind } : emptyDraft);
    setInheritedGoal(null);
    setNotice(null);
    setError(null);
    setScreen('editor');
  }

  async function save(
    event?: FormEvent,
    insideInlineOperation = false,
    uploadQueue = pendingTaskMedia,
  ) {
    event?.preventDefault();
    if (inlineOperationRef.current && !insideInlineOperation) return null;
    if (inlineCreation && !canAssignDraftModule) return null;
    if (busy || !draft.title.trim() || (!opened && !canSaveDraftModule)) return null;
    let contentDraft = draft;
    if (isQuiz) {
      if (!quizSave.current) {
        setError('Редактор теста ещё не готов.');
        return null;
      }
      setBusy(true);
      try {
        contentDraft = { ...draft, ...(await quizSave.current()) };
        setDraft(contentDraft);
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : 'Не удалось сохранить вопросы.');
        setBusy(false);
        return null;
      }
      setBusy(false);
    }
    const payload = JSON.stringify(contentDraft);
    const textDirty = !opened || savedPayload.current !== payload;
    if (!textDirty && pendingDraftSample === null && uploadQueue.length === 0) return opened;

    setBusy(true);
    setError(null);
    setNotice(null);
    setDelivered([]);
    setPublication(null);

    let saved = opened;
    if (textDirty) {
      if (!opened && (!request.current || request.current.payload !== payload)) {
        request.current = { payload, id: crypto.randomUUID() };
      }
      const result = opened
        ? await api.saveAuthoredActivity(opened.id, opened.revision, contentDraft)
        : await api.createActivityDraft(contentDraft, request.current!.id);
      if (!result.ok) {
        setError(
          result.error.code?.includes('conflict')
            ? 'Материал изменён в другом окне. Откройте актуальную редакцию из списка.'
            : result.error.message,
        );
        setBusy(false);
        return null;
      }
      saved = { id: result.data.id, revision: result.data.draftRevision };
      setOpened(saved);
      if (!opened) setOpenedKind(effectiveKind);
      savedPayload.current = payload;
      request.current = null;
    }

    if (!saved) {
      setBusy(false);
      return null;
    }

    if (pendingDraftSample !== null) {
      const imageResult = await api.saveAuthoredActivityDraftSample(
        saved.id,
        saved.revision,
        pendingDraftSample,
      );
      if (!imageResult.ok) {
        setError(
          imageResult.error.code === 'revision_conflict'
            ? 'Материал изменён в другом окне. Откройте актуальную редакцию из списка.'
            : imageResult.error.message,
        );
        setBusy(false);
        return null;
      }
      saved = { id: saved.id, revision: imageResult.data.draftRevision };
      setOpened(saved);
      setDraftSampleImage(imageResult.data.url);
      setPendingDraftSample(null);
    }

    let savedDraft = contentDraft;
    // The server returns the revision for the next upload. Keep every unacknowledged
    // attachment on failure, including others of the same type.
    for (const media of uploadQueue) {
      const mediaResult: Awaited<ReturnType<typeof api.saveAuthoredActivityTaskImage>> = await (
        media.role === 'image'
          ? saveTaskImage(saved.id, saved.revision, media.file, media.replaceAt)
          : saveTaskPdf(saved.id, saved.revision, media.file, media.replaceAt)
      ).catch(() => ({
        ok: false as const,
        status: 400,
        error: { code: 'invalid_media', message: 'Не удалось прочитать вложение.' },
      }));
      if (!mediaResult.ok) {
        setError(
          mediaResult.error.code === 'revision_conflict'
            ? 'Материал изменён в другом окне. Откройте актуальную редакцию из списка.'
            : mediaResult.error.message,
        );
        setBusy(false);
        return null;
      }
      const blocks = savedDraft.blocks ?? [];
      const previous = media.replaceAt === undefined ? undefined : blocks[media.replaceAt];
      const block =
        media.role === 'image'
          ? ({
              type: 'image',
              alt: previous?.type === 'image' ? previous.alt : 'Изображение задания',
              contentHash: mediaResult.data.contentHash,
            } as const)
          : ({
              type: 'file',
              name: media.name,
              contentHash: mediaResult.data.contentHash,
            } as const);
      savedDraft = {
        ...savedDraft,
        blocks:
          media.replaceAt === undefined
            ? [...blocks, block]
            : blocks.map((item, index) => (index === media.replaceAt ? block : item)),
      };
      saved = { id: saved.id, revision: mediaResult.data.draftRevision };
      setOpened(saved);
      setDraft(savedDraft);
      savedPayload.current = JSON.stringify(savedDraft);
      setPendingTaskMedia((current) => current.filter((item) => item !== media));
    }

    setPreview(null);
    setNotice('Черновик сохранён. Ученики увидят его после выдачи.');
    await refresh();
    onChanged?.();
    setBusy(false);
    return saved;
  }

  async function pickDraftSample(file: File) {
    const problem = checkDraftImage(file);
    if (problem) {
      setError(problem);
      return;
    }
    try {
      const dataUrl = await readDraftImage(file);
      setPendingDraftSample(dataUrl);
      setPreview(null);
      setError(null);
      setNotice(null);
    } catch (readError) {
      setError(
        readError instanceof Error ? readError.message : 'Не удалось прочитать изображение.',
      );
    }
  }

  async function uploadMedia(files: readonly File[], role?: 'image' | 'file', replaceAt?: number) {
    if (busy || !files.length) return;
    const queue: PendingTaskMedia[] = [];
    for (const file of files) {
      const type = role ?? (file.type.startsWith('image/') ? 'image' : 'file');
      const problem = type === 'image' ? checkTaskImage(file) : checkTaskFile(file);
      if (problem) {
        setError(problem);
        return;
      }
      queue.push({
        role: type,
        name: file.name,
        file,
        ...(replaceAt === undefined ? {} : { replaceAt }),
      });
    }
    setError(null);
    setNotice(null);
    setPreview(null);
    const next = [...pendingTaskMedia, ...queue];
    // New pages can have media before a title. Do not publish until all writes finish.
    if (replaceAt === undefined) setPendingTaskMedia(next);
    if (!opened) return;
    const saved = await save(undefined, false, next);
    if (!saved) return;
    if (queue.length > 1) setNotice('Вложения добавлены в содержание задания.');
    else if (queue[0]?.role === 'image') setNotice('Изображение добавлено в содержание задания.');
    else
      setNotice(
        queue[0]?.name.toLowerCase().endsWith('.pdf')
          ? 'PDF добавлен в содержание задания.'
          : 'Файл добавлен в содержание задания.',
      );
  }

  async function deleteDraftSample() {
    if (busy) return;
    if (!opened || draftSampleImage === null) {
      setPendingDraftSample(null);
      setDraftSampleImage(null);
      setPreview(null);
      setError(null);
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await api.deleteAuthoredActivityDraftSample(opened.id, opened.revision);
    if (!result.ok) {
      setError(
        result.error.code === 'revision_conflict'
          ? 'Материал изменён в другом окне. Откройте актуальную редакцию из списка.'
          : result.error.message,
      );
      setBusy(false);
      return;
    }
    setOpened({ id: opened.id, revision: result.data.draftRevision });
    setDraftSampleImage(null);
    setPendingDraftSample(null);
    setPreview(null);
    setNotice('Изображение удалено.');
    await refresh();
    onChanged?.();
    setBusy(false);
  }
  async function publish(deliver = false): Promise<string | null> {
    if (!canPublish || (deliver && !canAssignDraftModule)) return null;
    if (inlineCreation && (inlineOperationRef.current || busy)) return null;
    if (inlineCreation) {
      // Helpers below have their own busy state. It must not release this
      // complete save/publish/refresh/verification operation's navigation lock.
      inlineOperationRef.current = true;
      setInlineOperationBusy(true);
    }
    try {
      const saved = await save(undefined, true);
      if (!saved) return null;
      setBusy(true);
      const result = await api.publishAuthoredActivity(
        saved.id,
        saved.revision,
        'publish:' + saved.id + ':' + saved.revision,
      );
      if (result.ok) {
        setPublishedVersionId(result.data.id);
        setPreview(null);
        setNotice(
          'Опубликована версия ' + result.data.versionNumber + '. Материал остаётся закрытым.',
        );
        await open(saved.id);
        setPublication({
          versionId: result.data.id,
          versionNumber: result.data.versionNumber,
          title: draft.title,
          manual: effectiveKind === 'manual',
        });
        setNotice(
          'Опубликована версия ' + result.data.versionNumber + '. Материал остаётся закрытым.',
        );
        await refresh();
        onChanged?.();
        if (deliver && courseCreation) {
          setBusy(true);
          try {
            await courseCreation.onPublished(saved.id, result.data.id);
          } catch (problem) {
            setError(
              problem instanceof Error
                ? problem.message
                : 'Не удалось выдать задание. Повторите попытку.',
            );
            setBusy(false);
            return null;
          }
        }
        setBusy(false);
        return result.data.id;
      }
      setError(result.error.message);
      setBusy(false);
      return null;
    } finally {
      if (inlineCreation) {
        inlineOperationRef.current = false;
        setInlineOperationBusy(false);
      }
    }
  }
  async function previewAsLearner(source: 'draft' | 'published') {
    if (!opened) {
      setPreview({ kind: 'error', message: 'Сначала сохраните материал.' });
      return;
    }
    if (
      source === 'draft' &&
      (savedPayload.current !== JSON.stringify(draft) || pendingDraftSample !== null)
    ) {
      setPreview({
        kind: 'error',
        message: 'Сохраните текущие изменения, чтобы предпросмотр черновика был точным.',
      });
      return;
    }
    if (source === 'published' && !publishedVersionId) {
      setPreview({ kind: 'error', message: 'Пока нет опубликованной версии.' });
      return;
    }
    setPreview({ kind: 'loading' });
    const requestId = ++previewRequest.current;
    const result =
      source === 'draft'
        ? await api.previewAuthoredActivityDraft(opened.id, opened.revision)
        : await api.previewAuthoredActivityVersion(opened.id, publishedVersionId!);
    if (requestId !== previewRequest.current) return;
    if (result.ok) {
      setPreview({ kind: 'ready', data: result.data });
      return;
    }
    setPreview({
      kind: 'error',
      message:
        result.error.code === 'preview_revision_conflict'
          ? 'Сохранённая ревизия изменилась. Откройте материал заново.'
          : result.status === 401
            ? 'Сессия завершена. Войдите снова, чтобы открыть предпросмотр.'
            : result.error.message || 'Предпросмотр недоступен.',
    });
  }

  async function openPreviewFlow(): Promise<void> {
    setPanel('preview');
    if (!opened) {
      setPreview({ kind: 'error', message: 'Сначала сохраните задание.' });
      return;
    }
    if (draftDirty) {
      setPreview({
        kind: 'error',
        message: 'Сохраните текущие изменения, чтобы предпросмотр был точным.',
      });
      return;
    }
    await previewAsLearner('draft');
  }

  async function openAssignFlow(): Promise<void> {
    if (!canTeach || busy || inlineOperationRef.current || !canAssignDraftModule || !canPublish)
      return;
    inlineOperationRef.current = true;
    setInlineOperationBusy(true);
    try {
      const saved = await save(undefined, true);
      if (!saved) return;
      const prepared = {
        ...saved,
        title: draft.title,
        instructions: draft.instructions,
        ...(isReading ? { materialOnly: true } : {}),
      };
      if (classroomCreation) {
        classroomCreation.onPrepared(prepared);
        return;
      }
      const key = `${saved.id}:${saved.revision}`;
      if (assignmentAttempt.current?.key !== key)
        assignmentAttempt.current = {
          key,
          value:
            assignmentAttempt.current?.key === 'quick'
              ? assignmentAttempt.current.value
              : newAssignmentAttempt(),
        };
      setAssignmentDraft(prepared);
    } finally {
      inlineOperationRef.current = false;
      setInlineOperationBusy(false);
    }
  }

  function policy(key: keyof AuthoredActivityDraft['policies'], value: Record<string, unknown>) {
    setDraft((current) => ({
      ...current,
      policies: { ...current.policies, [key]: value },
    }));
  }
  const draftDirty =
    (opened !== null && savedPayload.current !== JSON.stringify(draft)) ||
    pendingDraftSample !== null ||
    pendingTaskMedia.length > 0;
  const effectiveKind =
    openedKind ?? draft.kind ?? (draft.moduleKey === null ? 'manual' : 'project');
  const isEssay = effectiveKind === 'essay';
  const isQuiz = effectiveKind === 'quiz';
  const isFile = effectiveKind === 'file';
  const hasResponseKind = isEssay || isQuiz || isFile;
  const isReading = effectiveKind === 'manual';
  const courseMaterial =
    courseCreation?.materialOnly === true && effectiveKind === 'manual' && draft.moduleKey === null;
  const canAssignDraftModule =
    isReading || hasResponseKind
      ? draft.moduleKey === null
      : !modulesLoading &&
        (openedKind === null || openedKind === 'project') &&
        draft.moduleKey !== null &&
        assignableModules.some((module) => module.moduleKey === draft.moduleKey);
  const canSaveDraftModule = hasResponseKind
    ? draft.moduleKey === null
    : draft.moduleKey === null
      ? effectiveKind === 'manual'
      : canAssignDraftModule;
  const canPublish = canSaveDraftModule && (embedded || !isReading || !!opened);
  const displayedDraftSample = pendingDraftSample ?? draftSampleImage;
  const normalizedSearch = search.trim().toLocaleLowerCase('ru-RU');
  const publishedCount = items.filter((item) => item.currentPublishedVersionId !== null).length;
  const visibleItems = items.filter((item) => {
    const matchesSearch =
      normalizedSearch.length === 0 ||
      item.title.toLocaleLowerCase('ru-RU').includes(normalizedSearch);
    const matchesStatus =
      statusFilter === 'all' ||
      (statusFilter === 'published' && item.currentPublishedVersionId !== null) ||
      (statusFilter === 'draft' && item.currentPublishedVersionId === null);
    return matchesSearch && matchesStatus;
  });
  const newDraftDirty =
    opened === null &&
    (JSON.stringify(draft) !== JSON.stringify(emptyDraft) ||
      pendingDraftSample !== null ||
      pendingTaskMedia.length > 0);
  const hasUnsavedEditorChanges = quizDirty || (opened === null ? newDraftDirty : draftDirty);

  function canLeaveEditor(): boolean {
    if (inlineOperationRef.current) return false;
    if (busy) return false;
    if (quickOpen && quickAttempt.submittedDueAt !== undefined)
      return window.confirm(
        'Выдача не подтверждена. Лучше повторить её в этом окне. Всё равно закрыть?',
      );
    if (quickOpen && quickDirty) return window.confirm('Закрыть без сохранения условия?');
    if (screen !== 'editor' && assignmentAttempt.current?.value.submittedDueAt === undefined)
      return true;
    if (screen === 'editor' && hasUnsavedEditorChanges) {
      return window.confirm('Есть несохранённые изменения. Покинуть редактор без сохранения?');
    }
    if (assignmentAttempt.current?.value.submittedDueAt !== undefined) {
      return window.confirm(
        'Назначение не завершено. Вернитесь к нему и повторите попытку, чтобы не создать дубликат. Всё равно покинуть редактор?',
      );
    }
    return true;
  }

  useEffect(() => {
    if (!onRegisterLeaveGuard) return;
    onRegisterLeaveGuard(canLeaveEditor);
    return () => onRegisterLeaveGuard(null);
  });

  useEffect(() => {
    if (
      (!quickOpen || !quickDirty) &&
      (screen !== 'editor' || !hasUnsavedEditorChanges) &&
      !busy &&
      !inlineOperationBusy &&
      assignmentAttempt.current?.value.submittedDueAt === undefined
    )
      return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => window.removeEventListener('beforeunload', warnBeforeUnload);
  }, [
    screen,
    hasUnsavedEditorChanges,
    busy,
    inlineOperationBusy,
    assignmentDraft,
    quickOpen,
    quickDirty,
  ]);

  function returnToList(): void {
    if (!canLeaveEditor()) return;
    if (inlineCreation) {
      inlineCreation.onClose();
      return;
    }
    previewRequest.current += 1;
    setPreview(null);
    setPanel(null);
    setAssignmentDraft(null);
    setError(null);
    if (!delivered.length) setNotice(null);
    assignmentAttempt.current = null;
    setResume(null);
    setStudentView(false);
    setScreen('list');
  }

  // A list title may already describe a newer draft. Read only the pinned
  // publication on demand, before starting either teacher action.
  async function usePublication(item: (typeof items)[number], action: 'assign' | 'lesson') {
    const versionId = item.currentPublishedVersionId;
    if (!versionId || busy || (action === 'assign' && !canTeach)) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    setDelivered([]);
    const result = await api.previewAuthoredActivityVersion(item.id, versionId);
    setBusy(false);
    if (!result.ok) {
      setActionError(result.error.message || 'Не удалось открыть публикацию. Повторите попытку.');
      return;
    }
    const published = result.data;
    const source = published.source;
    if (
      source?.kind !== 'published' ||
      source.id !== versionId ||
      !source.versionNumber ||
      (published.kind && published.kind !== item.kind)
    ) {
      setActionError('Не удалось подтвердить опубликованную версию. Обновите список заданий.');
      return;
    }
    const title = published.assignment.title;
    if (action === 'lesson') {
      onAddToCourse?.({
        versionId,
        title,
        versionNumber: source.versionNumber,
        manual: item.kind === 'manual',
      });
      return;
    }
    if (item.kind === 'manual' && title.trim().length > 160) {
      setActionError(
        'Название материала длиннее 160 символов. Сократите его в редакторе и выдайте обновлённую версию.',
      );
      return;
    }
    assignmentAttempt.current = { key: versionId, value: { ...newAssignmentAttempt(), versionId } };
    setAssignmentDraft({
      id: item.id,
      revision: item.draftRevision,
      title,
      instructions: published.assignment.brief,
      ...(item.kind === 'manual' ? { materialOnly: true } : {}),
      published,
    });
  }

  const pendingDelivery = assignmentAttempt.current?.value.submittedDueAt !== undefined;

  const readyItems = items.flatMap((item) =>
    item.currentPublishedVersionId && ['quiz', 'project', 'essay', 'file'].includes(item.kind)
      ? [{ ...item, versionId: item.currentPublishedVersionId }]
      : [],
  );
  const delivery = quickOpen ? (
    <AssignmentAssignDialog
      draft={null}
      ready={readyItems}
      attempt={quickAttempt}
      onBusyChange={setBusy}
      onDirtyChange={setQuickDirty}
      onAdvanced={(value) => {
        setQuickOpen(false);
        startNew();
        assignmentAttempt.current = { key: 'quick', value: quickAttempt };
        setDraft(value);
      }}
      onClose={() => {
        if (!canLeaveEditor()) return;
        setQuickOpen(false);
        void refresh();
      }}
      onPublished={() => onChanged?.()}
      onAssigned={(message, deliveries) => {
        setQuickOpen(false);
        setDelivered(deliveries);
        setNotice(message);
        void refresh();
        onChanged?.();
      }}
    />
  ) : canTeach && assignmentDraft && assignmentAttempt.current ? (
    <AssignmentAssignDialog
      draft={assignmentDraft}
      attempt={assignmentAttempt.current.value}
      onClose={() => {
        if (assignmentAttempt.current?.value.submittedDueAt === undefined)
          assignmentAttempt.current = null;
        else {
          setResume(assignmentDraft);
          setScreen('list');
          setStudentView(false);
        }
        setAssignmentDraft(null);
      }}
      onBusyChange={setBusy}
      onPublished={(versionId) => {
        setPublishedVersionId(versionId);
        setNotice('Версия опубликована.');
        void refresh();
        onChanged?.();
      }}
      onAssigned={(message, deliveries) => {
        setPublication(null);
        setAssignmentDraft(null);
        setStudentView(false);
        setScreen('list');
        assignmentAttempt.current = null;
        setResume(null);
        setDelivered(deliveries);
        setNotice(screen === 'list' ? `«${assignmentDraft.title}». ${message}` : message);
      }}
    />
  ) : null;
  const receipt =
    canTeach && delivered.length > 0 ? (
      <div className="author-actions">
        {delivered[0]?.publication ? (
          <DeliveredPreview
            key={delivered[0].publication.versionId}
            {...delivered[0].publication}
          />
        ) : null}
        {delivered.map(({ classroomId, classroomTitle, assignmentId }) => (
          <PortalLink
            key={classroomId}
            href={
              assignmentId
                ? `#/classrooms/${encodeURIComponent(classroomId)}?assignment=${encodeURIComponent(assignmentId)}`
                : `#/classrooms/${encodeURIComponent(classroomId)}`
            }
          >
            {assignmentId ? 'Открыть журнал' : 'Открыть класс'} · {classroomTitle}
          </PortalLink>
        ))}
      </div>
    ) : null;

  const Root = embedded ? 'section' : 'main';

  if (embedded && screen === 'list') {
    return (
      <Root className="authored-materials authored-assignment-list" aria-label="Задания">
        {canTeach && !quickOpen && !assignmentDraft && (
          <div className="compose-launch">
            <button
              type="button"
              disabled={busy || pendingDelivery}
              onClick={() => startNew('essay')}
              aria-label="Создать задание"
            >
              <MaterialIcon kind="essay" />
              <span>
                <strong>Создать задание</strong>
                <small>Ответ, файл, тест или проект</small>
              </span>
            </button>
            <button
              type="button"
              disabled={busy || pendingDelivery}
              onClick={() => startNew('manual')}
              aria-label="Выдать материал"
            >
              <MaterialIcon kind="manual" />
              <span>
                <strong>Выдать материал</strong>
                <small>Для чтения и просмотра</small>
              </span>
            </button>
            {onCreateCourse && (
              <button
                type="button"
                disabled={busy || pendingDelivery}
                onClick={onCreateCourse}
                aria-label="Создать курс"
              >
                <MaterialIcon kind="course" />
                <span>
                  <strong>Создать курс</strong>
                  <small>Собрать уроки по порядку</small>
                </span>
              </button>
            )}
          </div>
        )}
        <section className="authored-assignment-workspace" aria-label="Список заданий">
          <div className="issue-shelf-heading">
            <strong>Мои материалы</strong>
            {canTeach && (
              <button
                type="button"
                className="compose-short"
                disabled={busy || pendingDelivery}
                onClick={() => {
                  setQuickAttempt(newAssignmentAttempt());
                  setQuickDirty(false);
                  setQuickOpen(true);
                }}
              >
                {readyItems.length ? 'Выдать готовое' : 'Быстрая выдача'}
              </button>
            )}
            <AuthorLifecycleBin
              kind="activity"
              onChanged={refresh}
              disabled={busy || pendingDelivery}
            />
          </div>
          {notice && delivered.length > 0 ? (
            <div className="author-notice" role="status">
              {notice}
              {receipt}
            </div>
          ) : null}
          {actionError ? (
            <div role="alert" className="author-notice is-error">
              {actionError}
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => {
                  setActionError(null);
                  void refresh();
                }}
              >
                Обновить список
              </button>
            </div>
          ) : null}
          {resume && pendingDelivery ? (
            <div role="status" className="author-notice">
              Назначение «{resume.title}» не завершено.
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setAssignmentDraft(resume)}
              >
                Продолжить выдачу
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  if (!canLeaveEditor()) return;
                  assignmentAttempt.current = null;
                  setResume(null);
                }}
              >
                Завершить без повтора
              </button>
            </div>
          ) : null}
          {items.length > 0 && (
            <div className="authored-assignment-toolbar" aria-label="Поиск и фильтры заданий">
              <label className="authored-assignment-search">
                <span className="sr-only">Поиск заданий</span>
                <input
                  type="search"
                  placeholder="Найти задание или материал"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>

              <div
                className="authored-assignment-filter-group asa-system-tabs"
                role="group"
                aria-label="Фильтр по статусу"
              >
                <button
                  type="button"
                  className={`authored-assignment-filter${statusFilter === 'all' ? ' is-active' : ''}`}
                  aria-pressed={statusFilter === 'all'}
                  onClick={() => setStatusFilter('all')}
                >
                  Все <span>{items.length}</span>
                </button>
                <button
                  type="button"
                  className={`authored-assignment-filter${statusFilter === 'draft' ? ' is-active' : ''}`}
                  aria-pressed={statusFilter === 'draft'}
                  onClick={() => setStatusFilter('draft')}
                >
                  Черновики <span>{items.length - publishedCount}</span>
                </button>
                <button
                  type="button"
                  className={`authored-assignment-filter${statusFilter === 'published' ? ' is-active' : ''}`}
                  aria-pressed={statusFilter === 'published'}
                  onClick={() => setStatusFilter('published')}
                >
                  Опубликованные <span>{publishedCount}</span>
                </button>
              </div>

              {!canTeach && (
                <button
                  type="button"
                  className="portal-create-button authored-assignment-create"
                  disabled={busy || pendingDelivery}
                  onClick={() => startNew()}
                >
                  + Новое задание
                </button>
              )}
            </div>
          )}

          {error ? (
            <div className="authored-assignment-state is-error" role="alert">
              <strong>{error}</strong>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setError(null);
                  void refresh();
                }}
              >
                Повторить
              </button>
            </div>
          ) : loading ? (
            <div className="authored-assignment-state" role="status">
              Загружаем задания…
            </div>
          ) : items.length === 0 ? (
            <AuthoringStart
              kind="essay"
              title="Создайте первое задание"
              description={
                canTeach
                  ? 'Выберите проект, текст, файл или тест. Готовое задание можно назначить классу или добавить в урок.'
                  : 'Подготовьте материал, тест или практику для урока.'
              }
            >
              {!canTeach && (
                <button
                  type="button"
                  className="portal-create-button"
                  disabled={busy}
                  onClick={() => startNew()}
                >
                  + Новое задание
                </button>
              )}
            </AuthoringStart>
          ) : visibleItems.length === 0 ? (
            <div className="authored-assignment-state">
              <strong>Ничего не найдено.</strong>
              <span>Измените запрос или фильтр.</span>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('all');
                }}
              >
                Сбросить
              </button>
            </div>
          ) : (
            <div className="authored-assignment-table">
              <ul className="authored-assignment-rows">
                {visibleItems.map((item) => {
                  const published = item.currentPublishedVersionId !== null;
                  const kind = materialKind(item.kind);
                  const disabled = busy || pendingDelivery;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className="authored-assignment-row"
                        disabled={disabled}
                        aria-label={`Открыть задание «${item.title}»`}
                        onClick={() => void open(item.id)}
                      >
                        <MaterialIcon kind={kind ?? 'file'} />
                        <span className="author-row-copy">
                          <strong className="authored-assignment-row-title">{item.title}</strong>
                          <span className="author-meta">
                            {kind ? materialNames[kind] : 'Задание'}
                            <span
                              className={`authored-assignment-status ${published ? 'is-published' : 'is-draft'}`}
                            >
                              <span className="authored-assignment-status-dot" aria-hidden="true" />
                              <span>{published ? 'Опубликовано' : 'Черновик'}</span>
                            </span>
                          </span>
                        </span>
                      </button>
                      <div className="author-actions">
                        <AuthorLifecycleActions
                          kind="activity"
                          item={item}
                          onChanged={refresh}
                          disabled={disabled}
                        />
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={disabled}
                          onClick={() => void open(item.id)}
                        >
                          {published ? 'Изменить' : 'Продолжить'}
                        </button>
                        {published && kind && onAddToCourse ? (
                          <button
                            type="button"
                            className="btn-secondary"
                            disabled={disabled}
                            onClick={() => void usePublication(item, 'lesson')}
                          >
                            Добавить в курс
                          </button>
                        ) : null}
                        {canTeach && published && kind ? (
                          <button
                            type="button"
                            className="portal-create-button"
                            disabled={disabled}
                            onClick={() => void usePublication(item, 'assign')}
                          >
                            Назначить классу
                          </button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>
        {delivery}
      </Root>
    );
  }

  if (embedded && screen === 'editor') {
    const moduleTitle = isQuiz
      ? 'Тест'
      : isEssay
        ? 'Письменный ответ'
        : isFile
          ? 'Файловый ответ'
          : draft.moduleKey === null
            ? effectiveKind === 'project'
              ? 'Среда не выбрана'
              : 'Материал без среды'
            : (modules.find((module) => module.moduleKey === draft.moduleKey)?.displayName ??
              draft.moduleKey);
    const attemptCount = Number(draft.policies.attemptPolicy?.['maxAttempts'] ?? 1);
    const resultTitle =
      draft.resultMode === 'graded'
        ? `Баллы · ${draft.maxPoints ?? '—'}`
        : draft.resultMode === 'completion'
          ? 'Выполнение'
          : 'Без оценки';
    const saveState =
      busy || inlineOperationBusy
        ? 'Сохраняем…'
        : error || invalid
          ? 'Проверьте ошибку'
          : hasUnsavedEditorChanges
            ? 'Не сохранено'
            : opened
              ? 'Сохранено'
              : 'Новый черновик';

    const mainLabel = isReading ? 'Название материала' : 'Название задания';
    const action = courseCreation
      ? 'Добавить в урок'
      : classroomCreation
        ? 'К выдаче'
        : 'Выбрать класс';
    const canDeliver = canTeach || !!courseCreation;
    const locked = busy || inlineOperationBusy;
    const controls = [
      { kind: 'essay', name: 'Письменный ответ', help: 'Ученик напишет текст или код' },
      { kind: 'file', name: 'Файл', help: 'Прикрепит готовую работу' },
      { kind: 'quiz', name: 'Тест', help: 'Ответит на вопросы' },
      { kind: 'project', name: 'Проект', help: 'Откроет среду ASA Lab' },
    ] as const;
    const changeKind = (kind: NonNullable<AuthoredActivityDraft['kind']>) => {
      if (opened || locked || effectiveKind === kind) return;
      if (quizDirty && !window.confirm('Вопросы теста не сохранены. Сменить тип и убрать вопросы?'))
        return;
      setQuizDirty(false);
      setError(null);
      setNotice(null);
      if (kind !== 'project') setPendingDraftSample(null);
      if (kind === 'quiz')
        requestAnimationFrame(() => {
          const add = editorForm.current?.querySelector<HTMLButtonElement>('.quiz-add-question');
          add?.focus({ preventScroll: true });
          add?.scrollIntoView?.({ block: 'center' });
        });
      setDraft((current) => ({
        ...current,
        kind,
        moduleKey: kind === 'project' ? current.moduleKey : null,
        ...(kind === 'manual' || kind === 'quiz'
          ? { maxPoints: null, resultMode: 'completion' as const }
          : {}),
        ...(effectiveKind === 'quiz'
          ? { quizDraftId: null, quizDraftRevision: null, quizVersionId: null }
          : {}),
      }));
    };
    function mediaUrl(role: 'image' | 'file', hash: string) {
      return opened
        ? '/api/learning/activities/' +
            encodeURIComponent(opened.id) +
            '/draft-task-' +
            role +
            '?v=' +
            encodeURIComponent(hash)
        : '';
    }
    function checkPage(deliver: boolean) {
      const fail = (field: string | number, message: string) => {
        setError(null);
        setNotice(null);
        setStudentView(false);
        setInvalid({ field, message });
        return false;
      };
      if (!draft.title.trim())
        return fail('.compose-title textarea', 'Добавьте название в начале страницы.');
      else if (deliver && isReading && !courseCreation && draft.title.trim().length > 160)
        return fail('.compose-title textarea', 'Сократите название материала до 160 символов.');
      else if (!canSaveDraftModule || (deliver && !canAssignDraftModule))
        return fail('.assignment-document-environment select', 'Выберите среду для проекта.');
      else if (
        draft.resultMode === 'graded' &&
        !isQuiz &&
        (!draft.maxPoints ||
          !Number.isInteger(draft.maxPoints) ||
          draft.maxPoints < 1 ||
          draft.maxPoints > 100000)
      )
        return fail('.compose-marks input', 'Укажите максимум баллов от 1 до 100 000.');
      else if (
        deliver &&
        !draft.instructions?.trim() &&
        !draft.blocks?.length &&
        !pendingTaskMedia.length &&
        !displayedDraftSample &&
        !isQuiz
      )
        return fail(
          '.compose-intro textarea',
          isReading ? 'Добавьте текст или блок материала.' : 'Добавьте условие или блок задания.',
        );
      else {
        const blockIndex = (draft.blocks ?? []).findIndex((block) => {
          if (block.type === 'image') return !block.alt.trim();
          if (block.type === 'file') return false;
          if (block.type === 'list')
            return !block.items.length || block.items.some((item) => !item.trim());
          if (block.type === 'link' && !/^https?:\/\/[^\s]+$/iu.test(block.href)) return true;
          return (
            !block.text.trim() ||
            (block.type === 'paragraph' && taskHtmlSource(block.text)?.trim() === '')
          );
        });
        if (blockIndex >= 0)
          return fail(
            blockIndex,
            'Проверьте блок №' + (blockIndex + 1) + '. Заполните его или удалите.',
          );
      }
      setInvalid(null);
      return true;
    }
    const fieldError = (field: string) =>
      invalid?.field === field ? (
        <span className="compose-field-error" role="alert" id={errorId}>
          {invalid.message}
        </span>
      ) : null;
    const invalidProps = (field: string) =>
      invalid?.field === field ? { 'aria-invalid': true, 'aria-describedby': errorId } : {};
    const showPreview = () => {
      setStudentView(!studentView);
      setError(null);
    };
    return (
      <Root
        className="authored-materials assignment-document-shell compose-page"
        aria-label="Редактор задания"
      >
        <form
          className="assignment-document-form"
          ref={editorForm}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (checkPage(false)) void save();
          }}
          onKeyDown={(event) => {
            if (
              panel &&
              event.key === 'Escape' &&
              event.currentTarget.contains(event.target as Node)
            ) {
              event.preventDefault();
              event.stopPropagation();
              setPanel(null);
            }
          }}
        >
          <InlineCreationFields active={!!inlineCreation} busy={locked}>
            <div className="compose-crumb">
              <button
                type="button"
                className="assignment-document-back"
                disabled={busy}
                aria-label={
                  courseCreation
                    ? 'Вернуться к уроку'
                    : classroomCreation
                      ? 'Вернуться к классу'
                      : undefined
                }
                data-course-dialog-initial-focus={inlineCreation ? '' : undefined}
                onClick={returnToList}
              >
                {courseCreation
                  ? '← ' + (courseCreation.lessonTitle?.trim() || 'К уроку')
                  : classroomCreation
                    ? '← К классу'
                    : '← Задания'}
              </button>

              <span className="compose-state" role="status">
                {saveState}
              </span>
            </div>
            <header className="compose-bar">
              <h2>
                {studentView
                  ? 'Вид ученика'
                  : opened
                    ? isReading
                      ? 'Редактирование материала'
                      : 'Редактирование задания'
                    : isReading
                      ? 'Новый материал'
                      : 'Новое задание'}
              </h2>
              <div className="compose-commands" role="group" aria-label="Действия задания">
                {!studentView && (
                  <button
                    type="submit"
                    className="compose-save"
                    disabled={
                      locked || (!!inlineCreation && (!draft.title.trim() || !canAssignDraftModule))
                    }
                  >
                    {opened
                      ? 'Сохранить'
                      : courseCreation
                        ? 'Создать задание'
                        : 'Сохранить черновик'}
                  </button>
                )}
                <button
                  type="button"
                  className="compose-preview"
                  disabled={locked}
                  onClick={showPreview}
                >
                  <svg
                    aria-hidden="true"
                    width="19"
                    height="19"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                  >
                    <path d="M2 12Q12 -3 22 12Q12 27 2 12Z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                  {studentView ? 'Вернуться в редактор' : 'Как видит ученик'}
                </button>
                {!inlineCreation && !studentView && (
                  <button
                    type="button"
                    className="compose-publish"
                    title="Создать опубликованную версию для курса без выдачи классу"
                    disabled={locked}
                    onClick={() => {
                      if (checkPage(true)) void publish();
                    }}
                  >
                    Опубликовать
                  </button>
                )}
                {canDeliver ? (
                  <button
                    type="button"
                    className="compose-continue"
                    disabled={
                      locked || (!!inlineCreation && (!draft.title.trim() || !canAssignDraftModule))
                    }
                    onClick={() => {
                      if (checkPage(true)) void (courseCreation ? publish(true) : openAssignFlow());
                    }}
                  >
                    {action}
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      width="18"
                      height="18"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="M4 12h15m-6-6 6 6-6 6" />
                    </svg>
                  </button>
                ) : null}
              </div>
            </header>
            {!inlineCreation && !studentView && (
              <p className="compose-action-hint">
                Публикация создаёт версию для курса.
                {canDeliver && ' Для выдачи ученикам выберите класс и подтвердите отправку.'}
              </p>
            )}
            {error ? (
              <div className="assignment-document-message is-error" role="alert">
                {error}
              </div>
            ) : null}
            {notice ? (
              <div className="assignment-document-message is-success" role="status">
                <span>{notice}</span>
                {receipt}
                {publication &&
                publication.versionId === publishedVersionId &&
                onAddToCourse &&
                !hasUnsavedEditorChanges &&
                !pendingDelivery ? (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy}
                    onClick={() => onAddToCourse(publication)}
                  >
                    Добавить в курс
                  </button>
                ) : null}
              </div>
            ) : null}

            {studentView && (
              <article className="compose-reading">
                <div className="compose-read-kind">
                  {isReading ? 'Материал для изучения' : moduleTitle}
                </div>
                <h2>{draft.title || mainLabel}</h2>
                {draft.blocks?.length ||
                draft.instructions ||
                displayedDraftSample ||
                (!isReading && (draft.goal || inheritedGoal)) ? (
                  <AssignmentView
                    assignment={{
                      title: draft.title,
                      sampleImage: displayedDraftSample,
                      goal: isReading
                        ? null
                        : draft.goal === undefined
                          ? inheritedGoal
                          : draft.goal,
                      brief: draft.instructions,
                      blocks: [
                        ...(draft.instructions?.trim()
                          ? [{ type: 'paragraph' as const, text: draft.instructions }]
                          : []),
                        ...(draft.blocks ?? []).map((block) =>
                          block.type === 'image' || block.type === 'file'
                            ? { ...block, src: mediaUrl(block.type, block.contentHash) }
                            : block,
                        ),
                      ],
                    }}
                  />
                ) : !pendingTaskMedia.length ? (
                  <p>Здесь появятся текст и блоки страницы.</p>
                ) : null}
                {pendingTaskMedia.map(({ file }, index) => (
                  <LessonAttachmentPreview key={index} file={file} uploading={busy} />
                ))}
                <div className="compose-read-end">
                  <strong>
                    {isReading
                      ? 'Отметить как прочитанное'
                      : isEssay
                        ? 'Ваш письменный ответ'
                        : isFile
                          ? 'Прикрепить файл'
                          : isQuiz
                            ? 'Пройти тест'
                            : 'Открыть проект'}
                  </strong>
                  {isEssay && (
                    <textarea
                      disabled
                      rows={3}
                      placeholder="Текст ответа…"
                      aria-label="Пример поля ответа"
                    />
                  )}
                  <small>
                    {isReading
                      ? 'Отметка доступна ученику после выдачи.'
                      : resultTitle + ' · Сдача доступна ученику после выдачи.'}
                  </small>
                </div>
              </article>
            )}
            <div className="compose-layout" hidden={studentView}>
              <div className="compose-paper">
                {!inlineCreation && !opened && (
                  <div
                    className="compose-mode"
                    role="group"
                    aria-label={canTeach ? 'Что выдать' : 'Что создать'}
                  >
                    <button
                      type="button"
                      aria-pressed={!isReading}
                      disabled={locked}
                      onClick={() => {
                        if (isReading) changeKind('essay');
                      }}
                    >
                      <MaterialIcon kind="essay" />
                      Задание
                    </button>
                    <button
                      type="button"
                      aria-pressed={isReading}
                      disabled={locked}
                      onClick={() => changeKind('manual')}
                    >
                      <MaterialIcon kind="manual" />
                      Материал
                    </button>
                  </div>
                )}
                <label className="compose-field compose-title">
                  <span>{mainLabel}</span>
                  <GrowingTextarea
                    {...invalidProps('.compose-title textarea')}
                    aria-label={mainLabel}
                    required
                    maxLength={isReading && !courseCreation && !opened ? 160 : 255}
                    value={draft.title}
                    disabled={locked}
                    placeholder={
                      isReading ? 'Как работает датчик света' : 'Сравните показания датчика'
                    }
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, title: event.target.value }))
                    }
                  />
                </label>
                {fieldError('.compose-title textarea')}
                <div className="compose-response">
                  {inlineCreation && !courseMaterial && (
                    <label className="teacher-field">
                      <span>Тип задания</span>
                      <select
                        aria-label="Тип задания"
                        disabled={locked || !!opened}
                        value={effectiveKind}
                        onChange={(event) =>
                          changeKind(
                            event.target.value as NonNullable<AuthoredActivityDraft['kind']>,
                          )
                        }
                      >
                        <option value="project">Проектная практика</option>
                        {(!courseCreation || courseCreation.allowResponses) && (
                          <>
                            <option value="essay">Письменный ответ</option>
                            <option value="quiz">Тест</option>
                            <option value="file">Файловый ответ</option>
                          </>
                        )}
                        {classroomCreation && <option value="manual">Материал</option>}
                      </select>
                    </label>
                  )}
                  {!inlineCreation && !isReading && (
                    <>
                      <h3>Что сдаёт ученик</h3>
                      <div role="group" aria-label="Тип задания" className="compose-choice">
                        {controls
                          .filter((item) => !opened || item.kind === effectiveKind)
                          .map((item) => (
                            <button
                              type="button"
                              key={item.kind}
                              disabled={locked || !!opened}
                              aria-label={item.name}
                              aria-pressed={effectiveKind === item.kind}
                              onClick={() => changeKind(item.kind)}
                            >
                              <MaterialIcon kind={item.kind} />
                              <span>
                                <strong>{item.name}</strong>
                                <small>{item.help}</small>
                              </span>
                            </button>
                          ))}
                      </div>
                    </>
                  )}
                  {effectiveKind === 'project' ? (
                    <label className="teacher-field assignment-document-environment">
                      <span>Среда задания</span>
                      <select
                        required
                        {...invalidProps('.assignment-document-environment select')}
                        aria-label="Среда задания"
                        value={draft.moduleKey ?? ''}
                        disabled={busy || modulesLoading}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            moduleKey: event.target.value || null,
                          }))
                        }
                      >
                        <option value="" disabled>
                          Выберите среду
                        </option>
                        {assignableModules.map((module) => (
                          <option key={module.moduleKey} value={module.moduleKey}>
                            {module.displayName}
                          </option>
                        ))}
                      </select>
                      {fieldError('.assignment-document-environment select')}
                      {!modulesLoading &&
                        !canAssignDraftModule &&
                        assignableModules.length > 0 &&
                        !invalid && (
                          <small className="compose-required">
                            Выберите среду для проекта
                            {courseCreation ? ', чтобы добавить его в урок' : ''}.
                          </small>
                        )}
                      {!modulesLoading && !assignableModules.length && (
                        <small>
                          Нет доступных сред. Проверьте подключение или выберите другой тип ответа.
                        </small>
                      )}
                    </label>
                  ) : null}
                </div>
                <label className="compose-field compose-intro">
                  <span>
                    {isReading ? 'Введение' : isQuiz ? 'Введение к тесту' : 'Условие задания'}
                  </span>
                  <GrowingTextarea
                    {...invalidProps('.compose-intro textarea')}
                    aria-label="Содержание"
                    maxLength={12000}
                    value={draft.instructions ?? ''}
                    disabled={locked}
                    placeholder={
                      isReading
                        ? 'Начните с текста или добавьте блок ниже…'
                        : 'Что нужно сделать и какой результат прислать?'
                    }
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, instructions: event.target.value }))
                    }
                  />
                </label>
                {fieldError('.compose-intro textarea')}
                {isQuiz ? (
                  <QuizActivityEditor
                    key={`${opened?.id ?? 'new-quiz'}:${publishedVersionId ?? 'draft'}`}
                    quizId={draft.quizDraftId ?? null}
                    title={draft.title}
                    instructions={draft.instructions}
                    disabled={busy}
                    registerSave={registerQuizSave}
                    onDirty={setQuizDirty}
                  />
                ) : null}
                <div className="compose-block-label">Дополнительные материалы</div>
                <AuthoredTaskBlocksEditor
                  blocks={draft.blocks}
                  instructions={draft.instructions}
                  disabled={busy}
                  onChange={(blocks) => setDraft((current) => ({ ...current, blocks }))}
                  onImageUpload={(file, index) => void uploadMedia([file], 'image', index)}
                  onBatchUpload={(files, role) => void uploadMedia(files, role)}
                  onFileUpload={(file, index) => void uploadMedia([file], 'file', index)}
                  pendingMedia={pendingTaskMedia}
                  onRemovePendingMedia={(_role, index) =>
                    setPendingTaskMedia((current) => current.filter((_, i) => i !== index))
                  }
                  {...(draft.moduleKey === null
                    ? {}
                    : { onSampleUpload: (file: File) => void pickDraftSample(file) })}
                  invalidBlock={
                    typeof invalid?.field === 'number'
                      ? { index: invalid.field, message: invalid.message, id: errorId }
                      : undefined
                  }
                  imageUrl={(hash) => mediaUrl('image', hash)}
                  fileUrl={(hash) => mediaUrl('file', hash)}
                />
                {displayedDraftSample ? (
                  <div className="assignment-document-legacy-sample">
                    <img src={displayedDraftSample} alt="Схема / изображение задания" />
                    <button type="button" onClick={() => void deleteDraftSample()} disabled={busy}>
                      Удалить образец
                    </button>
                  </div>
                ) : null}
              </div>
              <aside className="compose-options">
                <section>
                  {isReading ? (
                    <div className="compose-info">
                      <MaterialIcon kind="manual" />
                      <h3>Только изучить</h3>
                      <p>
                        Ученик откроет страницу и отметит её прочитанной. Ответ и оценка не нужны.
                      </p>
                      {!courseCreation && <p>Отметки о прочтении будут видны в классе.</p>}
                    </div>
                  ) : (
                    <>
                      {!isQuiz && (
                        <div className="compose-marks">
                          <label className="teacher-field">
                            <span>Оценивание</span>
                            <select
                              aria-label="Оценивание"
                              value={draft.resultMode}
                              disabled={locked}
                              onChange={(e) => {
                                const mode = e.target.value as AuthoredActivityDraft['resultMode'];
                                setDraft((current) => ({
                                  ...current,
                                  resultMode: mode,
                                  maxPoints: mode === 'graded' ? (current.maxPoints ?? 5) : null,
                                }));
                              }}
                            >
                              <option value="completion">Зачёт за выполнение</option>
                              <option value="graded">Баллы</option>
                              <option value="ungraded">Без оценки</option>
                            </select>
                          </label>
                          {draft.resultMode === 'graded' && (
                            <label className="teacher-field">
                              <span>Максимум баллов</span>
                              <input
                                type="number"
                                min={1}
                                {...invalidProps('.compose-marks input')}
                                max={100000}
                                value={draft.maxPoints ?? ''}
                                disabled={locked}
                                onChange={(e) =>
                                  setDraft((current) => ({
                                    ...current,
                                    maxPoints: Number(e.target.value) || null,
                                  }))
                                }
                              />
                              {fieldError('.compose-marks input')}
                            </label>
                          )}
                        </div>
                      )}
                      <button
                        type="button"
                        className="compose-link"
                        disabled={locked}
                        onClick={() => setPanel('settings')}
                      >
                        Настройки
                      </button>
                    </>
                  )}
                </section>
                {!isReading && (
                  <section>
                    <label className="compose-field">
                      <span>
                        Цель <small>по желанию</small>
                      </span>
                      <input
                        aria-label="Цель задания"
                        maxLength={160}
                        value={
                          draft.goal === undefined ? (inheritedGoal ?? '') : (draft.goal ?? '')
                        }
                        disabled={locked}
                        onChange={(event) =>
                          setDraft((current) => ({ ...current, goal: event.target.value }))
                        }
                        placeholder="Чему научится ученик"
                      />
                    </label>
                    {!opened &&
                      !isReading &&
                      !isQuiz &&
                      (!courseCreation || courseCreation.allowResponses) && (
                        <fieldset
                          className="issue-editor-templates"
                          disabled={busy || inlineOperationBusy}
                        >
                          <TaskTemplatePicker
                            replace={!!(draft.title || draft.instructions)}
                            onSelect={(sample) => {
                              setPendingDraftSample(null);
                              setDraft((current) => ({ ...current, ...sample, moduleKey: null }));
                            }}
                          />
                        </fieldset>
                      )}
                  </section>
                )}
                {opened && (
                  <section className="compose-versions">
                    <button
                      type="button"
                      disabled={locked || draftDirty}
                      onClick={() => void openPreviewFlow()}
                    >
                      Предпросмотр
                    </button>
                    <button
                      type="button"
                      disabled={locked}
                      onClick={() => setPanel('history')}
                      aria-label="История версий"
                    >
                      История версий
                    </button>
                  </section>
                )}
              </aside>
            </div>
            {panel === 'settings' ? (
              <div
                className="teacher-drawer-backdrop teacher-settings-backdrop"
                role="presentation"
              >
                <aside
                  className="teacher-drawer teacher-settings-dialog"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="assignment-settings-title"
                >
                  <header>
                    <div>
                      <span>Задание</span>
                      <h2 id="assignment-settings-title">Настройки</h2>
                    </div>
                    <button
                      type="button"
                      className="teacher-icon-button"
                      aria-label="Закрыть настройки"
                      onClick={() => setPanel(null)}
                    >
                      ×
                    </button>
                  </header>

                  <div className="teacher-drawer-body">
                    {!hasResponseKind ? (
                      <label className="teacher-field">
                        <span>Среда</span>
                        <select
                          aria-label="Среда проекта"
                          value={draft.moduleKey ?? ''}
                          disabled={busy || modulesLoading || openedKind === 'manual'}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              kind: event.target.value ? 'project' : 'manual',
                              moduleKey: event.target.value || null,
                            }))
                          }
                        >
                          <option value="" disabled={!!inlineCreation || openedKind === 'project'}>
                            {inlineCreation || (effectiveKind === 'project' && !draft.moduleKey)
                              ? 'Выберите среду'
                              : 'Материал без среды'}
                          </option>
                          {draft.moduleKey &&
                          !assignableModules.some(
                            (module) => module.moduleKey === draft.moduleKey,
                          ) ? (
                            <option value={draft.moduleKey}>{draft.moduleKey}</option>
                          ) : null}
                          {assignableModules.map((module) => (
                            <option key={module.moduleKey} value={module.moduleKey}>
                              {module.displayName}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <p>
                        {isQuiz
                          ? 'Тест · автоматическая проверка и проверка развёрнутых ответов преподавателем.'
                          : 'Письменный ответ в курсе · проверяет преподаватель.'}
                      </p>
                    )}

                    <label className="teacher-field">
                      <span>Результат</span>
                      <select
                        aria-label="Результат"
                        value={draft.resultMode}
                        onChange={(event) => {
                          const resultMode = event.target
                            .value as AuthoredActivityDraft['resultMode'];
                          setDraft((current) => ({
                            ...current,
                            resultMode,
                            maxPoints: resultMode === 'graded' ? current.maxPoints : null,
                          }));
                        }}
                      >
                        <option value="completion">Выполнение</option>
                        <option value="graded">Баллы</option>
                        <option value="ungraded">Без оценки</option>
                      </select>
                    </label>

                    {draft.resultMode === 'graded' && !isQuiz ? (
                      <label className="teacher-field">
                        <span>Максимум баллов</span>
                        <input
                          type="number"
                          min={1}
                          max={100000}
                          value={draft.maxPoints ?? ''}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              maxPoints: Number(event.target.value) || null,
                            }))
                          }
                        />
                      </label>
                    ) : null}

                    <label className="teacher-field">
                      <span>Попытки</span>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={attemptCount}
                        onChange={(event) =>
                          policy('attemptPolicy', { maxAttempts: Number(event.target.value) })
                        }
                      />
                    </label>

                    <label className="teacher-field">
                      <span>После срока</span>
                      <select
                        value={String(draft.policies.latePolicy?.['mode'] ?? 'allow_until_close')}
                        onChange={(event) => policy('latePolicy', { mode: event.target.value })}
                      >
                        <option value="allow_until_close">Разрешать до закрытия</option>
                        <option value="allow_mark_late">Разрешать с отметкой</option>
                        <option value="block_at_due">Запретить после срока</option>
                      </select>
                    </label>

                    <details className="teacher-advanced-settings">
                      <summary>Дополнительные настройки</summary>
                      {draft.resultMode === 'graded' ? (
                        <label className="teacher-field">
                          <span>Как выбирать результат</span>
                          <select
                            value={String(
                              draft.policies.resultSelectionPolicy?.['mode'] ?? 'latest_accepted',
                            )}
                            onChange={(event) =>
                              policy('resultSelectionPolicy', { mode: event.target.value })
                            }
                          >
                            <option value="first">Первая попытка</option>
                            <option value="latest">Последняя попытка</option>
                            <option value="best">Лучший результат</option>
                            <option value="latest_accepted">Последняя принятая</option>
                            <option value="teacher_selected">Выбор преподавателя</option>
                          </select>
                        </label>
                      ) : null}
                    </details>
                  </div>

                  <footer>
                    <button type="button" className="btn-primary" onClick={() => setPanel(null)}>
                      Готово
                    </button>
                  </footer>
                </aside>
              </div>
            ) : null}

            {panel === 'preview' ? (
              <div className="teacher-drawer-backdrop" role="presentation">
                <aside
                  className="teacher-drawer teacher-preview-drawer"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="assignment-preview-title"
                >
                  <header>
                    <div>
                      <span>Предпросмотр</span>
                      <h2 id="assignment-preview-title">Как увидит ученик</h2>
                    </div>
                    <button
                      type="button"
                      className="teacher-icon-button"
                      aria-label="Закрыть предпросмотр"
                      onClick={() => setPanel(null)}
                    >
                      ×
                    </button>
                  </header>
                  <div className="teacher-preview-switch">
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busy || !opened || draftDirty}
                      onClick={() => void previewAsLearner('draft')}
                    >
                      Черновик
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busy || !opened || !publishedVersionId}
                      onClick={() => void previewAsLearner('published')}
                    >
                      Опубликованная версия
                    </button>
                  </div>
                  <div className="teacher-drawer-body">
                    {preview?.kind === 'loading' ? (
                      <p role="status">Загружаем точный предпросмотр…</p>
                    ) : null}
                    {preview?.kind === 'error' ? (
                      <p className="form-error" role="alert">
                        {preview.message}
                      </p>
                    ) : null}
                    {preview?.kind === 'ready' ? (
                      <LearnerPreviewPanel
                        preview={preview.data}
                        modules={modules}
                        reading={isReading}
                      />
                    ) : null}
                  </div>
                </aside>
              </div>
            ) : null}

            {panel === 'history' && opened ? (
              <div className="teacher-drawer-backdrop" role="presentation">
                <aside
                  className="teacher-drawer"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="assignment-history-title"
                >
                  <header>
                    <div>
                      <span>Задание</span>
                      <h2 id="assignment-history-title">История версий</h2>
                    </div>
                    <button
                      type="button"
                      className="teacher-icon-button"
                      aria-label="Закрыть историю версий"
                      onClick={() => setPanel(null)}
                    >
                      ×
                    </button>
                  </header>
                  <div className="teacher-drawer-body">
                    <AuthorVersionHistory
                      key={opened.id + '-' + publishedVersionId}
                      kind="activity"
                      onBusyChange={setBusy}
                      rootId={opened.id}
                      revision={opened.revision}
                      dirty={draftDirty}
                      onOpenDraft={async (sourceVersionNumber) => {
                        await open(opened.id);
                        if (sourceVersionNumber)
                          setNotice('Черновик создан на основе версии ' + sourceVersionNumber);
                      }}
                    />
                  </div>
                </aside>
              </div>
            ) : null}
          </InlineCreationFields>
        </form>

        {delivery}
      </Root>
    );
  }

  return (
    <Root className={embedded ? 'authored-materials' : 'portal-content'} aria-label="Мои материалы">
      {!embedded ? <h1>Курсы и задания</h1> : null}
      {embedded ? (
        <div className="authored-editor-nav">
          <button
            type="button"
            className="authored-editor-back"
            disabled={busy}
            onClick={returnToList}
          >
            ← Задания
          </button>
        </div>
      ) : null}
      {!embedded ? (
        <div className="library-filters">
          <input
            type="search"
            aria-label="Поиск материалов"
            placeholder="Найти материал"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => {
              setOpened(null);
              setOpenedKind(null);
              setPublishedVersionId(null);
              setPreview(null);
              savedPayload.current = null;
              setDraftSampleImage(null);
              setPendingDraftSample(null);
              setDraft(initial);
              setInheritedGoal(null);
              setNotice(null);
              setError(null);
            }}
          >
            Новый материал
          </button>
        </div>
      ) : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}{' '}
          <button
            type="button"
            onClick={() => {
              setError(null);
              void Promise.all([refresh(), refreshModules()]);
            }}
          >
            Повторить чтение
          </button>
        </p>
      ) : null}
      {notice ? (
        <p className="notice-success" role="status">
          {notice}
        </p>
      ) : null}
      <div className={`course-editor-grid${embedded ? ' authored-editor-single' : ''}`}>
        {!embedded ? (
          <aside aria-label="Библиотека материалов">
            {loading ? (
              <p role="status">Загружаем материалы…</p>
            ) : !items.length && !error ? (
              <p>Пока нет личных материалов.</p>
            ) : null}
            <ul className="library-list">
              {items
                .filter((item) =>
                  item.title.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
                )
                .map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="account-inline-action"
                      disabled={busy}
                      onClick={() => void open(item.id)}
                    >
                      {item.title}
                    </button>
                    <small>
                      {item.currentPublishedVersionId ? 'Есть опубликованная версия' : 'Черновик'}
                    </small>
                  </li>
                ))}
            </ul>
          </aside>
        ) : null}
        <form className="account-profile-form" onSubmit={(event) => void save(event)}>
          <h2>
            {embedded
              ? opened
                ? 'Редактирование задания'
                : 'Новое задание'
              : opened
                ? 'Редактирование материала'
                : 'Новый материал'}
          </h2>
          <label>
            {embedded ? 'Название задания' : 'Название материала'}
            <input
              aria-label={embedded ? 'Название задания' : 'Название материала'}
              required
              maxLength={255}
              value={draft.title}
              disabled={busy}
              onChange={(event) => {
                const title = event.target.value;
                setDraft((current) => ({ ...current, title }));
              }}
            />
          </label>
          <label>
            Цель задания
            <input
              aria-label="Цель задания"
              maxLength={160}
              value={draft.goal === undefined ? (inheritedGoal ?? '') : (draft.goal ?? '')}
              disabled={busy}
              onChange={(event) => {
                const goal = event.target.value;
                setDraft((current) => ({ ...current, goal }));
              }}
            />
          </label>
          {(draft.goal === undefined ? inheritedGoal !== null : draft.goal !== null) && (
            <button
              type="button"
              className="account-inline-action"
              disabled={busy}
              onClick={() => setDraft((current) => ({ ...current, goal: null }))}
            >
              Очистить цель задания
            </button>
          )}
          <label>
            Содержание
            <textarea
              aria-label="Содержание"
              maxLength={12000}
              rows={5}
              value={draft.instructions ?? ''}
              disabled={busy}
              onChange={(event) => {
                const instructions = event.target.value;
                setDraft((current) => ({ ...current, instructions }));
              }}
            />
          </label>
          <AuthoredTaskBlocksEditor
            blocks={draft.blocks}
            instructions={draft.instructions}
            disabled={busy}
            onChange={(blocks) => setDraft((current) => ({ ...current, blocks }))}
            onImageUpload={(file, index) => void uploadMedia([file], 'image', index)}
            onBatchUpload={(files, role) => void uploadMedia(files, role)}
            onFileUpload={(file, index) => void uploadMedia([file], 'file', index)}
            pendingMedia={pendingTaskMedia}
            onRemovePendingMedia={(_role, index) =>
              setPendingTaskMedia((current) => current.filter((_, i) => i !== index))
            }
            fileUrl={(hash) =>
              opened
                ? '/api/learning/activities/' +
                  encodeURIComponent(opened.id) +
                  '/draft-task-file?v=' +
                  encodeURIComponent(hash)
                : ''
            }
            imageUrl={(contentHash) =>
              opened
                ? `/api/learning/activities/${encodeURIComponent(opened.id)}/draft-task-image?v=${encodeURIComponent(contentHash)}`
                : ''
            }
          />
          {!isFile ? (
            <label>
              Среда проекта
              <select
                value={draft.moduleKey ?? ''}
                disabled={busy || modulesLoading || openedKind === 'manual'}
                onChange={(event) => {
                  const moduleKey = event.target.value || null;
                  setDraft((current) => ({ ...current, moduleKey }));
                }}
              >
                <option value="" disabled={openedKind === 'project'}>
                  Материал без среды
                </option>
                {draft.moduleKey &&
                !assignableModules.some((module) => module.moduleKey === draft.moduleKey) ? (
                  <option value={draft.moduleKey}>
                    {draft.moduleKey} · недоступно для назначения
                  </option>
                ) : null}
                {assignableModules.map((module) => (
                  <option key={module.moduleKey} value={module.moduleKey}>
                    {module.displayName}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label>
            Результат
            <select
              value={draft.resultMode}
              disabled={busy}
              onChange={(event) => {
                const resultMode = event.target.value as AuthoredActivityDraft['resultMode'];
                setDraft((current) => ({
                  ...current,
                  resultMode,
                  maxPoints: null,
                }));
              }}
            >
              <option value="ungraded">Без оценки</option>
              <option value="completion">Выполнение</option>
              <option value="graded">Баллы</option>
            </select>
          </label>
          {draft.resultMode === 'graded' ? (
            <>
              {!isQuiz ? (
                <label>
                  Максимум баллов
                  <input
                    required
                    type="number"
                    min={1}
                    max={100000}
                    value={draft.maxPoints ?? ''}
                    onChange={(event) => {
                      const maxPoints = Number(event.target.value) || null;
                      setDraft((current) => ({
                        ...current,
                        maxPoints,
                      }));
                    }}
                  />
                </label>
              ) : null}
              <label>
                Как выбирать результат
                <select
                  value={String(
                    draft.policies.resultSelectionPolicy?.['mode'] ?? 'latest_accepted',
                  )}
                  onChange={(event) =>
                    policy('resultSelectionPolicy', { mode: event.target.value })
                  }
                >
                  <option value="first">Первая попытка</option>
                  <option value="latest">Последняя попытка</option>
                  <option value="best">Лучший результат</option>
                  <option value="latest_accepted">Последняя принятая</option>
                  <option value="teacher_selected">Выбор преподавателя</option>
                </select>
              </label>
            </>
          ) : null}
          <label>
            Число попыток
            <input
              type="number"
              min={1}
              max={100}
              value={Number(draft.policies.attemptPolicy?.['maxAttempts'] ?? 1)}
              onChange={(event) =>
                policy('attemptPolicy', { maxAttempts: Number(event.target.value) })
              }
            />
          </label>
          <label>
            После срока
            <select
              value={String(draft.policies.latePolicy?.['mode'] ?? 'allow_until_close')}
              onChange={(event) => policy('latePolicy', { mode: event.target.value })}
            >
              <option value="allow_until_close">Разрешать до закрытия</option>
              <option value="allow_mark_late">Разрешать с отметкой опоздания</option>
              <option value="block_at_due">Запретить после срока</option>
            </select>
          </label>
          <fieldset className="authored-draft-image">
            <legend>Схема / изображение</legend>
            {displayedDraftSample ? (
              <img src={displayedDraftSample} alt="Схема / изображение задания" />
            ) : null}
            <div className="authored-draft-image-actions">
              <label className="btn-secondary">
                {displayedDraftSample ? 'Заменить' : 'Выбрать файл'}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  aria-label="Файл схемы или изображения"
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void pickDraftSample(file);
                  }}
                />
              </label>
              {displayedDraftSample ? (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => void deleteDraftSample()}
                >
                  Удалить
                </button>
              ) : null}
            </div>
            <p className="account-hint">PNG, JPEG или WebP, до 400 КБ.</p>
          </fieldset>
          <p className="account-hint">
            Закрытый материал. Публикация закрепляет версию для назначения и не открывает публичный
            доступ.
          </p>
          <div className="modal-actions">
            <button
              type="submit"
              className="btn-primary"
              disabled={
                busy ||
                !draft.title.trim() ||
                (!opened && !canSaveDraftModule) ||
                (draft.resultMode === 'graded' && !draft.maxPoints && !isQuiz)
              }
            >
              {busy
                ? 'Сохраняем…'
                : opened
                  ? 'Сохранить'
                  : embedded
                    ? 'Создать задание'
                    : 'Создать материал'}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={
                busy ||
                !draft.title.trim() ||
                !canPublish ||
                (draft.resultMode === 'graded' && !draft.maxPoints && !isQuiz)
              }
              onClick={() => void publish()}
            >
              Опубликовать
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || !opened || draftDirty}
              onClick={() => void previewAsLearner('draft')}
            >
              Как ученик: сохранённый черновик
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || !opened || !publishedVersionId}
              onClick={() => void previewAsLearner('published')}
            >
              Как ученик: опубликованная версия
            </button>
          </div>
          {opened && draftDirty ? (
            <p className="account-hint">
              Сохраните изменения, чтобы предпросмотр черновика был точным.
            </p>
          ) : null}
          {opened ? (
            <AuthorVersionHistory
              key={opened.id + '-' + publishedVersionId}
              kind="activity"
              onBusyChange={setBusy}
              rootId={opened.id}
              revision={opened.revision}
              dirty={draftDirty}
              onOpenDraft={async (sourceVersionNumber) => {
                await open(opened.id);
                if (sourceVersionNumber)
                  setNotice('Черновик создан на основе версии ' + sourceVersionNumber);
              }}
            />
          ) : null}
          {preview?.kind === 'loading' ? <p role="status">Загружаем точный предпросмотр…</p> : null}
          {preview?.kind === 'error' ? (
            <p className="form-error" role="alert">
              {preview.message}
            </p>
          ) : null}
          {preview?.kind === 'ready' ? (
            <LearnerPreviewPanel preview={preview.data} modules={modules} reading={isReading} />
          ) : null}
        </form>
      </div>
    </Root>
  );
}
