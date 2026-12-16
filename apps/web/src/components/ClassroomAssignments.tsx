import { ClassAvatar } from '../games/AvatarHonors';
import { reviewTarget, useAssignmentProgress } from '../learning/classroom-delivery';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  type ClassroomAssignment,
  type ClassroomAssignmentProgress,
  type LibraryAssignment,
  type ModuleSummary,
} from '../api';
import { AssignmentEditorDialog } from './AssignmentEditor';
import { AssignmentView } from './AssignmentView';
import { LearningConditions } from './LearningConditions';
import { LearningAudience } from './LearningAudience';
import { useSchoolTime } from './school-time';
import { seatAvatar } from '../creator-portal/default-avatars';
import { classroomWorkScope, WorkPreview } from './WorkPreview';
import './classroom-assignments.css';
import {
  canonicalLearningClass,
  canonicalLearningLabel,
} from '../learning/canonical-learning-presentation';

/**
 * Work a teacher sets, and how the class is getting on with it.
 *
 * Two numbers per assignment, because a class asks two questions. "Started" is
 * how many opened it at all — the one that finds the child who is stuck before
 * the lesson ends. "Handed in" is how many decided they were done. Neither can
 * be derived from the other: a learner who has been working for twenty minutes
 * has not finished, and one who pressed the button has stopped asking for help.
 *
 * Opening an assignment shows the register against it, including the learners
 * who never opened it — the empty row is the one that matters.
 */

/**
 * Выданное классом задание — это то же задание из «Заданий» преподавателя.
 *
 * У строки в классе свой номер (кому и когда выдано), у самого задания — свой.
 * Правится именно задание, поэтому форме отдаём его.
 */
function libraryShape(assignment: ClassroomAssignment): LibraryAssignment {
  return {
    id: assignment.assignmentId,
    title: assignment.title,
    brief: assignment.brief,
    goal: assignment.goal,
    moduleKey: assignment.moduleKey,
    ageBand: null,
    sampleImage: assignment.sampleImage,
    isDemo: assignment.isDemo,
    // Строка класса знает про выдачу, а не про полку: папку, архив и историю
    // выдач форма перечитает из банка, когда её откроют оттуда.
    folderId: null,
    folderTitle: null,
    archivedAt: null,
    visibility: 'private',
    sharedWith: 0,
    courseTitles: [],
    copiedFrom: null,
    createdAt: assignment.createdAt,
    updatedAt: assignment.createdAt,
    handoutCount: 0,
    startedCount: assignment.startedCount,
    submittedCount: assignment.submittedCount,
    classroomTitles: [],
    academicYears: [],
    lastHandedOutAt: null,
  };
}

export function ClassroomAssignments({
  classroomId,
  archived,
  onChanged,
  onReview,
  focusAssignmentId,
  onOpenProject,
}: {
  readonly classroomId: string;
  readonly archived: boolean;
  readonly onChanged: () => void;
  readonly onReview: (assignmentId: string, seatId: string) => void;
  readonly focusAssignmentId?: string | null;
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
}): JSX.Element {
  const [items, setItems] = useState<ClassroomAssignment[] | null>(null);
  const [modules, setModules] = useState<readonly ModuleSummary[]>([]);
  const [creating, setCreating] = useState(false);
  /** Какое задание правим той же формой. null — пишем новое. */
  const [editing, setEditing] = useState<LibraryAssignment | null>(null);
  const [open, setOpen] = useState<ClassroomAssignment | null>(null);
  const focusedAssignment = useRef<string | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focusAssignmentId) {
      focusedAssignment.current = null;
      return;
    }
    if (!items || focusedAssignment.current === focusAssignmentId) return;
    const match = items.find((item) => item.id === focusAssignmentId);
    if (match) {
      focusedAssignment.current = focusAssignmentId;
      setOpen(match);
    }
  }, [focusAssignmentId, items]);
  const openId = open?.id;
  useEffect(() => {
    if (openId && openId === focusAssignmentId) back.current?.focus();
  }, [openId, focusAssignmentId]);
  const { progress, progressError, retryProgress } = useAssignmentProgress(
    classroomId,
    open?.id ?? null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<ClassroomAssignmentProgress | null>(null);
  const time = useSchoolTime();

  const reload = useCallback(async () => {
    const revision = ++request.current;
    const result = await api.listClassroomAssignments(classroomId);
    if (revision !== request.current) return;
    if (!result.ok) {
      setLoadError(result.error.message || 'Не удалось загрузить задания.');
      setItems(null);
      setOpen(null);
      return;
    }
    setLoadError(null);
    setItems(result.data.items);
    setOpen((current) =>
      current ? (result.data.items.find((item) => item.id === current.id) ?? null) : null,
    );
  }, [classroomId]);

  useEffect(() => {
    void reload();
    return () => {
      request.current += 1;
    };
  }, [reload]);

  useEffect(() => {
    void api.listProjectModules().then((result) => {
      if (result.ok) {
        setModules(
          result.data.items.filter((entry) => entry.availability === 'active' && entry.creatable),
        );
      }
    });
  }, []);

  function refreshAfterChange() {
    onChanged();
    retryProgress();
    void reload();
  }

  const moduleName = (key: string): string =>
    modules.find((entry) => entry.moduleKey === key)?.displayName ?? key;

  const editorDialog = creating ? (
    <AssignmentEditorDialog
      assignment={editing}
      modules={modules}
      withDueDate={!editing}
      heading={editing ? 'Задание' : 'Новое задание для класса'}
      intro={
        editing
          ? 'Изменения увидят все классы, которым это задание выдано.'
          : 'Задание сохранится у вас в «Заданиях» и сразу уйдёт этому классу.'
      }
      submitLabel={editing ? 'Сохранить' : 'Выдать классу'}
      onClose={() => {
        setCreating(false);
        setEditing(null);
      }}
      onSaved={async (assignmentId, draft) => {
        // Выдача — единственное, что связывает задание с классом: то же
        // действие, что и галочка в «Кому выдать». Задание, уже выданное
        // классу, выдаётся не заново: иначе правка текста стирала бы срок.
        if (!editing) {
          const handed = await api.handOutAssignment(assignmentId, classroomId, true, draft.dueAt);
          if (!handed.ok) return handed.error.message || 'Не удалось выдать задание классу.';
        }
        const wasEditing = Boolean(editing);
        setCreating(false);
        setEditing(null);
        setNotice(
          wasEditing
            ? `Задание «${draft.title}» сохранено.`
            : `Задание «${draft.title}» выдано классу.`,
        );
        refreshAfterChange();
        return null;
      }}
    />
  ) : null;

  if (open) {
    return (
      <section className="classroom-tab-panel">
        <button
          type="button"
          ref={back}
          className="classroom-back"
          onClick={() => {
            setOpen(null);
            if (focusAssignmentId)
              window.location.hash = `/classrooms/${encodeURIComponent(classroomId)}`;
          }}
        >
          ← Все задания
        </button>
        <div className="assignment-detail-heading">
          <h2>{open.title}</h2>
          {!open.audienceType ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={archived || busy}
              onClick={() => {
                setEditing(libraryShape(open));
                setCreating(true);
              }}
            >
              Изменить задание
            </button>
          ) : (
            <p>Ученики работают с выданной версией. Новую версию можно подготовить в библиотеке.</p>
          )}
          <p>
            {[
              moduleName(open.moduleKey),
              open.dueAt ? 'Срок ' + time.dateTime(open.dueAt) : 'Без срока',
              open.status === 'closed' ? 'Закрыто' : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {/* Тот же вид, что видит ученик: преподаватель проверяет по тому же
            тексту, который читал ребёнок, а не по своей версии вёрстки. */}
        <AssignmentView assignment={open} />
        {open.audienceType ? (
          <LearningConditions
            classroomId={classroomId}
            assignmentId={open.id}
            onChanged={refreshAfterChange}
          />
        ) : null}
        {open.audienceType ? (
          <LearningAudience
            classroomId={classroomId}
            assignmentId={open.id}
            onChanged={refreshAfterChange}
          />
        ) : null}

        {progressError ? (
          <p role="alert">
            {progressError}{' '}
            <button type="button" className="btn-secondary" onClick={retryProgress}>
              Повторить
            </button>
          </p>
        ) : progress === null ? (
          <p role="status">Загружаем…</p>
        ) : (
          <ul className="assignment-progress" data-testid="assignment-progress">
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
                  {row.canonicalState?.compatibilityDiagnostic ? (
                    <small>{row.canonicalState.compatibilityDiagnostic}</small>
                  ) : null}
                </span>
                {/* The picture first. Launching an editor to answer "is this
                    finished" thirty times is not marking, it is waiting. */}
                {reviewTarget(row) ? (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      if (reviewTarget(row) === 'journal') onReview(open.id, row.seatId);
                      else setPreviewing(row);
                    }}
                  >
                    Посмотреть работу
                  </button>
                ) : (
                  <span />
                )}
              </li>
            ))}
          </ul>
        )}

        {previewing?.projectId ? (
          <WorkPreview
            previewScope={classroomWorkScope(
              open.moduleKey,
              classroomId,
              previewing.seatId,
              true,
              !archived,
            )}
            expectedAssignmentId={open.id}
            projectId={previewing.projectId}
            snapshotRevision={previewing.snapshotRevision}
            moduleKey={open.moduleKey}
            learnerName={previewing.displayLabel}
            workTitle={open.title}
            submittedAt={previewing.submittedAt}
            assignment={open}
            onClose={() => setPreviewing(null)}
            onOpenEditor={() => {
              const projectId = previewing.projectId as string;
              setPreviewing(null);
              onOpenProject(projectId, open.moduleKey);
            }}
            {...(archived
              ? { readOnly: true as const }
              : {
                  onGraded: refreshAfterChange,
                })}
          />
        ) : null}
        {editorDialog}
      </section>
    );
  }

  return (
    <section className="classroom-tab-panel">
      <div className="assignment-heading">
        <div>
          <h2>Задания класса</h2>
          <p>Откройте задание, чтобы увидеть ответы учеников и проверить работы.</p>
        </div>
      </div>

      {notice ? (
        <p className="notice-success" role="status">
          {notice}
        </p>
      ) : null}

      {actionError ? (
        <p role="alert" className="form-error">
          {actionError}
        </p>
      ) : null}
      {loadError ? (
        <p role="alert">
          {loadError}{' '}
          <button type="button" className="btn-secondary" onClick={() => void reload()}>
            Повторить
          </button>
        </p>
      ) : items === null ? (
        <p role="status">Загружаем задания…</p>
      ) : items.length === 0 ? (
        <div className="classroom-roster-empty">
          <h3>Заданий пока нет</h3>
          <p>Выдайте первое — ученики увидят его на своей главной странице.</p>
        </div>
      ) : (
        <>
          {items.some((entry) => entry.isDemo) ? (
            <p className="assignment-demo-note">
              Это старые примеры, созданные раньше. Их можно изменить или удалить. Новые классы
              больше не получают задания автоматически: курс назначается отдельно во вкладке
              «Курсы».
            </p>
          ) : null}
          <ul className="assignment-list" data-testid="assignment-list">
            {items.map((assignment) => (
              <li key={assignment.id}>
                {/* Задание узнают по картинке раньше, чем по названию: строка
                    «Домик» и домик — разные вещи, особенно когда их десять. */}
                {assignment.sampleImage ? (
                  <img
                    className="assignment-row-sample"
                    src={assignment.sampleImage}
                    alt=""
                    width={44}
                    height={44}
                  />
                ) : (
                  <span className="assignment-row-sample is-empty" aria-hidden="true" />
                )}
                <button
                  disabled={busy}
                  type="button"
                  className="assignment-title"
                  onClick={() => setOpen(assignment)}
                >
                  {assignment.title}
                  {assignment.isDemo ? <em className="is-demo">пример</em> : null}
                  {assignment.status === 'closed' ? <em>закрыто</em> : null}
                </button>
                <span className="assignment-module">{moduleName(assignment.moduleKey)}</span>
                <span className="assignment-counts">
                  {assignment.audienceType === 'whole_class'
                    ? `Весь класс · Назначено: ${assignment.assignedCount ?? assignment.seatCount}`
                    : assignment.audienceType === 'named_learners'
                      ? `Выбрано: ${assignment.assignedCount ?? 0}`
                      : `Класс: ${assignment.seatCount}`}
                  {' · '}Работают: {assignment.startedCount} · Сдали: {assignment.submittedCount}
                </span>
                <span className="assignment-due">
                  {assignment.dueAt ? `Срок ${time.dateTime(assignment.dueAt)}` : 'Без срока'}
                </span>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={archived || busy}
                  onClick={() => {
                    if (assignment.audienceType) {
                      setOpen(assignment);
                      return;
                    }
                    setEditing(libraryShape(assignment));
                    setCreating(true);
                  }}
                >
                  {assignment.audienceType ? 'Условия' : 'Изменить'}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={archived || busy}
                  onClick={async () => {
                    setBusy(true);
                    setNotice(null);
                    setActionError(null);
                    const next = assignment.status === 'open' ? 'closed' : 'open';
                    const result = await api.setClassroomAssignmentStatus(
                      classroomId,
                      assignment.id,
                      next,
                    );
                    setBusy(false);
                    if (!result.ok)
                      setActionError(result.error.message || 'Не удалось изменить статус задания.');
                    else {
                      setNotice(
                        next === 'closed'
                          ? 'Задание закрыто. Начатые работы останутся у учеников.'
                          : 'Задание снова открыто.',
                      );
                      refreshAfterChange();
                    }
                  }}
                >
                  {assignment.status === 'open' ? 'Закрыть' : 'Открыть'}
                </button>
                <button
                  type="button"
                  className="assignment-remove"
                  aria-label={`Удалить задание ${assignment.title}`}
                  disabled={archived || busy}
                  onClick={async () => {
                    if (
                      !window.confirm(
                        `Удалить «${assignment.title}»? Работы учеников останутся у них.`,
                      )
                    )
                      return;
                    setBusy(true);
                    setNotice(null);
                    setActionError(null);
                    const result = await api.deleteClassroomAssignment(classroomId, assignment.id);
                    setBusy(false);
                    if (!result.ok)
                      setActionError(result.error.message || 'Не удалось удалить задание.');
                    else {
                      setNotice(`Задание «${assignment.title}» удалено.`);
                      refreshAfterChange();
                    }
                  }}
                >
                  Удалить
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {editorDialog}
    </section>
  );
}
