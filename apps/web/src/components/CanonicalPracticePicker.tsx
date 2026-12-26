import { CourseInsertActions, type CourseSelection } from './CourseInsertActions';
import { useEffect, useLayoutEffect, useId, useRef, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { AuthoredMaterialsPage } from '../pages/AuthoredMaterialsPage';
import { CourseEditorDialog } from './CourseEditorDialog';
import { api, type AuthoredActivityLearnerPreview, type LibraryAssignment } from '../api';
import { AssignmentView } from './AssignmentView';

/** Resolve a saved pin, including a historical version of an owned practice. */
export async function loadPinnedPractice(
  versionId: string,
): Promise<AuthoredActivityLearnerPreview> {
  const roots = await api.authoredActivities();
  if (!roots.ok) throw new Error(roots.error.message);
  let root = roots.data.items.find((item) => item.currentPublishedVersionId === versionId);
  if (!root) {
    for (const item of roots.data.items) {
      const versions = await api.authorVersions('activity', item.id);
      if (versions.ok && versions.data.items.some((version) => version.id === versionId)) {
        root = item;
        break;
      }
    }
  }
  if (!root) throw new Error('Закреплённая практика недоступна. Версия не заменена.');
  const result = await api.previewAuthoredActivityVersion(root.id, versionId);
  if (!result.ok) throw new Error(result.error.message);
  if (result.data.source.kind !== 'published' || result.data.source.id !== versionId)
    throw new Error('Сервер не подтвердил закреплённую версию практики.');
  return result.data;
}

export function PinnedPracticePreview({
  versionId,
  renderRehearsal,
}: {
  readonly versionId: string;
  readonly renderRehearsal?: (preview: AuthoredActivityLearnerPreview) => JSX.Element;
}): JSX.Element {
  const [preview, setPreview] = useState<AuthoredActivityLearnerPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setPreview(null);
    setError(null);
    void loadPinnedPractice(versionId).then(
      (value) => {
        if (active) setPreview(value);
      },
      (problem: unknown) => {
        if (active) setError(problem instanceof Error ? problem.message : 'Практика недоступна.');
      },
    );
    return () => {
      active = false;
    };
  }, [versionId]);
  if (error) return <p role="alert">{error}</p>;
  if (!preview) return <p role="status">Загружаем закреплённую практику…</p>;
  return (
    <div className="course-pinned-practice">
      <strong>{preview.assignment.title}</strong>
      <small>
        {preview.kind === 'quiz'
          ? 'Тест'
          : preview.kind === 'file'
            ? 'Файловый ответ'
            : preview.kind === 'essay'
              ? 'Письменный ответ'
              : preview.moduleKey === 'electronics'
                ? 'Электроника'
                : preview.moduleKey === 'three-d'
                  ? '3D'
                  : preview.moduleKey === 'blocks'
                    ? 'Scratch'
                    : 'Практика'}{' '}
        · опубликованная версия {preview.source.versionNumber}
      </small>
      <AssignmentView assignment={preview.assignment} compact />
      {renderRehearsal?.(preview)}
    </div>
  );
}

function isResponse(kind: string | undefined) {
  return kind === 'essay' || kind === 'quiz' || kind === 'file';
}

export function CanonicalPracticePicker({
  value,
  autoOpen,
  onSelectMany,
  selectionLimit,
  onCancelAutoOpen,
  initialFile,
  legacyAssignments,
  onChange,
  onRegisterNestedLeaveGuard,
  lessonTitle,
  allowResponses = false,
  materialOnly = false,
}: CourseSelection & {
  readonly autoOpen?: 'create' | 'select' | undefined;
  readonly initialFile?: File | undefined;
  readonly legacyAssignments?: readonly LibraryAssignment[] | undefined;
  readonly lessonTitle?: string | undefined;
  readonly allowResponses?: boolean;
  readonly materialOnly?: boolean;
  readonly onRegisterNestedLeaveGuard?: (id: string, guard: (() => boolean) | null) => void;
  readonly value: string;
  readonly onChange: (versionId: string, title: string) => void;
}): JSX.Element {
  const editorId = useId();
  const shouldCreate = useRef(autoOpen === 'create');
  const fileRef = useRef(initialFile);
  const sessionRef = useRef(0);
  const [creationSession, setCreationSession] = useState<number | null>(null);
  const creating = creationSession !== null;
  function endCreation(session: number, discard = false): void {
    if (sessionRef.current !== session) return;
    sessionRef.current += 1;
    registerGuard.current?.(editorId, null);
    fileRef.current = undefined;
    setCreationSession(null);
    if (discard && shouldCreate.current && !value) onCancelAutoOpen?.();
    shouldCreate.current = false;
  }
  const createButtonRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!creating) return;
    // Keep body-based image/preview portals usable, while the preserved app
    // (including the lesson form) is outside the keyboard and accessibility tree.
    const background =
      createButtonRef.current?.closest<HTMLElement>('#root') ??
      createButtonRef.current?.closest<HTMLElement>('form');
    const wasInert = background?.inert ?? false;
    const previousOverflow = document.documentElement.style.overflow;
    if (background) background.inert = true;
    document.documentElement.style.overflow = 'hidden';
    return () => {
      if (background) background.inert = wasInert;
      document.documentElement.style.overflow = previousOverflow;
      const trigger = createButtonRef.current;
      if (trigger?.isConnected) trigger.focus();
    };
  }, [creating]);
  const authorLeaveGuard = useRef<(() => boolean) | null>(null);
  const registerGuard = useRef(onRegisterNestedLeaveGuard);
  registerGuard.current = onRegisterNestedLeaveGuard;
  function beginCreation(): void {
    authorLeaveGuard.current = null;
    registerGuard.current?.(editorId, () => authorLeaveGuard.current?.() ?? false);
    sessionRef.current += 1;
    setCreationSession(sessionRef.current);
  }
  useLayoutEffect(() => {
    // Only a newly inserted block may request the editor. Never reopen on edits.
    if (shouldCreate.current) beginCreation();
    return () => {
      sessionRef.current += 1;
      registerGuard.current?.(editorId, null);
    };
  }, [editorId]);
  function closeAuthor(): void {
    if (!authorLeaveGuard.current?.()) return;
    if (creationSession !== null) endCreation(creationSession, true);
  }
  const latestChange = useRef(onChange);
  latestChange.current = onChange;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [selecting, setSelecting] = useState(false);
  const [open, setOpen] = useState(autoOpen === 'select');
  return (
    <div className={materialOnly ? 'course-material-creator' : 'course-practice-picker'}>
      {creating
        ? createPortal(
            <div onSubmit={(event) => event.stopPropagation()}>
              <CourseEditorDialog
                open
                screen
                showHeader={false}
                returnFocusRef={createButtonRef}
                title={materialOnly ? 'Новый материал урока' : 'Новое задание для урока'}
                closeLabel="Вернуться к уроку"
                className="course-inline-task-dialog"
                onClose={closeAuthor}
              >
                <AuthoredMaterialsPage
                  key={creationSession}
                  embedded
                  onRegisterLeaveGuard={(guard) => {
                    if (creationSession === sessionRef.current) authorLeaveGuard.current = guard;
                  }}
                  courseCreation={{
                    lessonTitle,
                    allowResponses,
                    materialOnly,
                    ...(materialOnly && fileRef.current ? { initialFile: fileRef.current } : {}),
                    onClose: () => {
                      if (creationSession !== null) endCreation(creationSession, true);
                    },
                    onPublished: async (rootId, versionId) => {
                      if (!mounted.current || creationSession !== sessionRef.current) return;
                      const [result, modules] = await Promise.all([
                        api.previewAuthoredActivityVersion(rootId, versionId),
                        api.listModules(),
                      ]);
                      if (!mounted.current || creationSession !== sessionRef.current) return;
                      if (!result.ok) throw new Error(result.error.message);
                      if (materialOnly) {
                        if (
                          result.data.kind !== 'manual' ||
                          result.data.moduleKey !== null ||
                          result.data.source.kind !== 'published' ||
                          result.data.source.id !== versionId
                        )
                          throw new Error('Не удалось подтвердить опубликованный материал.');
                        latestChange.current(versionId, result.data.assignment.title);
                        endCreation(creationSession);
                        return;
                      }
                      const essay =
                        allowResponses &&
                        isResponse(result.data.kind) &&
                        result.data.moduleKey === null;
                      if (!modules.ok && !essay) throw new Error(modules.error.message);
                      if (
                        result.data.source.kind !== 'published' ||
                        result.data.source.id !== versionId ||
                        (!essay &&
                          (!modules.ok ||
                            !modules.data.items.some(
                              (module) =>
                                module.moduleKey === result.data.moduleKey &&
                                module.creatable &&
                                module.learningCapabilities?.assignable === true,
                            )))
                      ) {
                        throw new Error(
                          'Опубликованное задание сейчас недоступно для добавления в курс.',
                        );
                      }
                      latestChange.current(versionId, result.data.assignment.title);
                      if (creationSession !== null) endCreation(creationSession);
                      setOpen(false);
                    },
                  }}
                />
              </CourseEditorDialog>
            </div>,
            document.body,
          )
        : null}
      {!materialOnly && (
        <>
          {value ? (
            <PinnedPracticePreview versionId={value} />
          ) : (
            <p>Выберите свою опубликованную практику.</p>
          )}
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setOpen(true);
            }}
          >
            {value ? 'Заменить практику' : 'Выбрать практику'}
          </button>
        </>
      )}
      <button
        ref={createButtonRef}
        type="button"
        className="btn-primary"
        onClick={beginCreation}
        disabled={selecting}
      >
        {materialOnly ? 'Создать материал с вложением' : 'Создать задание для урока'}
      </button>
      {open ? (
        <CourseInsertActions
          manual={false}
          legacyAssignments={legacyAssignments}
          allowResponses={allowResponses}
          selectionLimit={selectionLimit}
          onBusy={setSelecting}
          onChange={(id, title) => {
            onChange(id, title);
            setOpen(false);
          }}
          onSelectMany={
            onSelectMany
              ? (ids) => {
                  onSelectMany(ids);
                  setOpen(false);
                }
              : undefined
          }
          onClose={() => {
            setOpen(false);
            if (autoOpen === 'select' && !value) onCancelAutoOpen?.();
          }}
        />
      ) : null}
    </div>
  );
}
