import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type Project, type ProjectFeedback, type ProjectStatus } from '../api';
import {
  QuickCreateMenu,
  useQuickProjectCreation,
  useProjectScroll,
} from '../creator-portal/QuickProjectCreation';
import { creatorViewToHref, type ProjectListView } from '../creator-portal/navigation';
import { call } from '../api-call';
import { newClientId } from '../client-id';
import { ProjectCard } from '../modules/ProjectCard';
import { ProjectModuleIcon } from '../modules/ProjectModuleIcon';
import { ProjectLibraryIcon } from '../modules/ProjectLibraryIcon';
import { ProjectListEnd } from '../modules/ProjectListEnd';
import { MyPublicationList } from '../projects-public/MyPublications';
import { ProjectProperties } from '../components/ProjectProperties';
import { ProjectHistoryDialog } from '../components/ProjectHistoryDialog';
import { CollectPicker } from '../components/CollectPicker';
import '../modules/project-list.css';

type SortMode = 'recent' | 'oldest' | 'title';
type LayoutMode = 'grid' | 'list';

/**
 * The four verdicts, as a learner reads them. The same words their teacher
 * chose, in the same colours, on their own card — a mark that only existed on
 * the teacher's screen was a note to nobody.
 */
const FEEDBACK_LABELS: Readonly<Record<string, string>> = {
  excellent: 'Отлично',
  good: 'Хорошо',
  progress: 'Есть прогресс',
  redo: 'Нужно доделать',
};

function feedbackTone(
  badge: string | null,
): 'excellent' | 'good' | 'progress' | 'redo' | 'teacher' | undefined {
  if (badge === 'excellent' || badge === 'good' || badge === 'progress' || badge === 'redo') {
    return badge;
  }
  // A comment with no badge still deserves to be visible.
  return 'teacher';
}

/** What the teacher wrote, in full. The card can only carry the verdict. */
function FeedbackNote({
  title,
  entry,
  onClose,
}: {
  readonly title: string;
  readonly entry: ProjectFeedback;
  readonly onClose: () => void;
}): JSX.Element {
  return (
    <div className="modal-backdrop" role="presentation">
      <div className="modal" role="dialog" aria-modal="true" aria-label={`Отклик: ${title}`}>
        <h2>Отклик на «{title}»</h2>
        {entry.badge ? (
          <p className={`project-card-mark tone-${feedbackTone(entry.badge)} feedback-note-mark`}>
            {FEEDBACK_LABELS[entry.badge] ?? entry.badge}
          </p>
        ) : null}
        {entry.comment ? <p className="feedback-note-comment">{entry.comment}</p> : null}
        <p className="feedback-note-author">
          {entry.author} ·{' '}
          {new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeStyle: 'short' }).format(
            new Date(entry.updatedAt),
          )}
        </p>
        <div className="modal-actions">
          <button type="button" className="btn-primary" autoFocus onClick={onClose}>
            Понятно
          </button>
        </div>
      </div>
    </div>
  );
}

const LEARNING_STATES: Readonly<
  Record<NonNullable<Project['learningWork']>['workflowState'], string>
> = {
  not_applicable: 'Состояние недоступно',
  not_started: 'В работе',
  in_progress: 'В работе',
  submitted: 'Сдано, ждёт проверки',
  waiting_review: 'Сдано, ждёт проверки',
  changes_requested: 'Требуется доработка',
  completed: 'Выполнено',
  invalidated: 'Участие завершено',
  unavailable: 'Состояние недоступно',
};

type LibraryProps = {
  onOpenProject: (projectId: string, moduleKey: string) => void;
  view: ProjectListView;
  onView: (view: ProjectListView) => void;
};

const pageSize = 40;
const sorts: Record<SortMode, string> = {
  recent: 'Сначала новые',
  oldest: 'Сначала старые',
  title: 'По названию',
};

const categories = [
  ['all', 'Все'],
  ['personal', 'Личные'],
  ['learning', 'Учебные'],
  ['publications', 'Мои публикации'],
] as const;

export function MyProjectsPage(props: LibraryProps): JSX.Element {
  const { view, onView } = props;
  const { contextKey } = useQuickProjectCreation();
  const [query, setQuery] = useState(view.search ?? '');
  const current = view.publications ? 'publications' : (view.workKind ?? 'all');
  const layoutKey = 'asa-project-scroll:layout:' + contextKey;
  const [layout, setLayout] = useState<LayoutMode>(() => {
    try {
      return sessionStorage.getItem(layoutKey) === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });
  function chooseLayout(mode: LayoutMode) {
    setLayout(mode);
    try {
      sessionStorage.setItem(layoutKey, mode);
    } catch {
      // The current view still works when storage is disabled.
    }
  }
  useEffect(() => setQuery(view.search ?? ''), [view.search, contextKey]);

  function selectCategory(value: (typeof categories)[number][0]) {
    if (value === 'publications') {
      onView({ kind: 'my-projects', publications: true });
      return;
    }
    const { module, search, sort } = view;
    onView({
      kind: 'my-projects',
      ...(module ? { module } : {}),
      ...(search ? { search } : {}),
      ...(sort ? { sort } : {}),
      ...(value === 'all' ? {} : { workKind: value }),
    });
  }

  function search(text: string) {
    const { search: _search, cursor: _cursor, ...rest } = view;
    void _search;
    void _cursor;
    setQuery(text.trim());
    onView({ ...rest, ...(text.trim() ? { search: text.trim() } : {}) });
  }

  return (
    <main className="portal-content project-hub" id="main-content" tabIndex={-1}>
      <header className="project-hub-heading">
        <h1>Мои проекты</h1>
        <div className="project-work-kind-tabs" role="group" aria-label="Тип работы">
          {categories.map(([value, label]) => (
            <button
              type="button"
              key={value}
              aria-pressed={value === current}
              onClick={() => selectCategory(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="project-hub-heading-tools">
          {!view.publications && (
            <form
              className="project-search-form"
              role="search"
              onSubmit={(event) => {
                event.preventDefault();
                search(query);
              }}
            >
              <button type="submit" aria-label="Найти" title="Найти">
                <ProjectLibraryIcon name="search" />
              </button>
              <input
                type="search"
                maxLength={255}
                aria-label="Поиск проектов"
                placeholder="Поиск проектов"
                value={query}
                onChange={(event) => {
                  const text = event.target.value;
                  if (!text && view.search) search('');
                  else setQuery(text);
                }}
              />
              {query && (
                <button type="button" aria-label="Очистить поиск" onClick={() => search('')}>
                  <ProjectLibraryIcon name="clear" size={16} />
                </button>
              )}
            </form>
          )}
          <QuickCreateMenu />
        </div>
      </header>

      {view.publications ? (
        <MyPublicationList key={contextKey} />
      ) : (
        <ProjectLibrary key={contextKey} {...props} layout={layout} setLayout={chooseLayout} />
      )}
    </main>
  );
}

function ProjectLibrary({
  view,
  onView,
  onOpenProject,
  layout,
  setLayout,
}: LibraryProps & {
  layout: LayoutMode;
  setLayout: (layout: LayoutMode) => void;
}): JSX.Element {
  const [items, setItems] = useState<Project[] | null>(null);
  const { modules, cadEnabled } = useQuickProjectCreation();
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { module: selectedModule, search, sort, status, cursor, workKind, collection } = view;
  const moduleFilter = selectedModule ?? 'all';
  const [originals, showOriginals] = useState(false);
  useEffect(() => {
    if (!cadEnabled) return;
    const request = new AbortController();
    void call<{ copies: unknown[] }>('/api/projects/cad/legacy-copies', {
      signal: request.signal,
    }).then((result) => {
      if (!request.signal.aborted && result.ok) showOriginals(result.data.copies?.length > 0);
    });
    return () => request.abort();
  }, [cadEnabled]);
  const listModule =
    selectedModule === 'three-d'
      ? 'models'
      : selectedModule === 'model-originals'
        ? 'three-d'
        : selectedModule;
  const { cursor: _cursor, ...firstPage } = view;
  void _cursor;
  const setModuleFilter = (value: string): void => {
    const { module: _module, ...rest } = firstPage;
    void _module;
    onView({ ...rest, ...(value === 'all' ? {} : { module: value }) });
  };
  const statusFilter = status ?? 'active';
  const learningCollection = collection ?? 'active';
  const setLearningCollection = (value: 'active' | 'completed' | 'learning_archive'): void => {
    const { status: _status, ...rest } = firstPage;
    void _status;
    onView({ ...rest, workKind: 'learning', collection: value });
  };
  const setStatusFilter = (value: ProjectStatus): void => onView({ ...firstPage, status: value });
  const sortMode = sort ?? 'recent';
  const setSortMode = (value: SortMode): void => onView({ ...firstPage, sort: value });
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const sequence = useRef(0);
  const mounted = useRef(true);
  const duplicateKeys = useRef(new Map<string, string>());
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  // What a teacher said, keyed by project. Empty for anyone with no teacher.
  const [feedback, setFeedback] = useState<Readonly<Record<string, ProjectFeedback>>>({});
  const [reading, setReading] = useState<{ title: string; entry: ProjectFeedback } | null>(null);
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const [properties, setProperties] = useState<Project | null>(null);
  const [propertiesSection, setPropertiesSection] = useState<'properties' | 'publication'>(
    'properties',
  );
  const [history, setHistory] = useState<Project | null>(null);
  const [collecting, setCollecting] = useState<Project | null>(null);

  const [moreError, setMoreError] = useState('');
  const [appending, setAppending] = useState(false);
  const pending = useRef(false);
  const seen = useRef(new Set<string>());
  const moved = useRef(new Set<string>());

  const load = useCallback(
    async (after?: string, keep = 0) => {
      if (after && (pending.current || seen.current.has(after))) return;
      const current = after ? sequence.current : ++sequence.current;
      pending.current = true;
      setMoreError('');
      setAppending(!!after);
      if (!after) {
        seen.current.clear();
        moved.current.clear();
        if (cursor) seen.current.add(cursor);
        setError(null);
        setNextCursor(null);
        void api.myProjectFeedback().then((result) => {
          if (current === sequence.current && mounted.current && result.ok)
            setFeedback(result.data.items);
        });
      }
      let pageCursor = after ?? cursor;
      try {
        // Refresh edits in place, keeping the already visible part of a long list.
        const rows = new Map<string, Project>();
        let next: string | null = null;
        let pagesRead = 0;
        do {
          const result = await api.listProjects({
            scope: 'personal',
            kind: workKind ?? 'all',
            ...(workKind === 'learning' ? { collection: collection ?? 'active' } : {}),
            status: status ?? 'active',
            limit: pageSize,
            ...(listModule ? { module: listModule } : {}),
            ...(search ? { search } : {}),
            ...(sort ? { sort } : {}),
            ...(pageCursor ? { cursor: pageCursor } : {}),
          });
          if (current !== sequence.current || !mounted.current) return;
          if (!result.ok) {
            if (result.status === 401 || result.status === 403) {
              setItems(null);
              setNextCursor(null);
              setError('Нет доступа к проектам.');
            } else if (after) setMoreError('Не удалось загрузить ещё проекты.');
            else
              setError(
                result.status === 0 ? 'Сервер недоступен.' : 'Не удалось загрузить проекты.',
              );
            return;
          }
          if (pageCursor) seen.current.add(pageCursor);
          for (const item of result.data.items) {
            if (!moved.current.has(item.id)) rows.set(item.id, item);
          }
          const candidate = result.data.nextCursor;
          next =
            candidate && result.data.items.length && !seen.current.has(candidate)
              ? candidate
              : null;
          pageCursor = next ?? undefined;
          pagesRead += 1;
        } while (next && pagesRead * pageSize < keep);
        setItems((previous) => {
          if (!after) return [...rows.values()];
          const byId = new Map((previous ?? []).map((item) => [item.id, item]));
          for (const item of rows.values()) byId.set(item.id, item);
          return [...byId.values()];
        });
        setNextCursor(next);
      } catch {
        if (current === sequence.current && mounted.current) {
          if (after) setMoreError('Не удалось загрузить ещё проекты.');
          else setError('Сервер недоступен.');
        }
      } finally {
        if (current === sequence.current && mounted.current) {
          pending.current = false;
          setAppending(false);
        }
      }
    },
    [listModule, search, sort, status, cursor, workKind, collection],
  );
  const loadMore = useCallback(() => {
    if (nextCursor) void load(nextCursor);
  }, [nextCursor, load]);

  useEffect(() => {
    mounted.current = true;
    setItems(null);
    setFeedback({});
    setShareNotice(null);
    setActionError(null);
    void load();
    return () => {
      sequence.current++;
      mounted.current = false;
    };
  }, [load]);

  // A mutation can finish after the user has switched filters.
  const refresh = useRef(() => load());
  useEffect(() => {
    refresh.current = () => load(undefined, items?.length ?? 0);
  }, [load, items]);

  function removeMovedProject(id: string) {
    moved.current.add(id);
    setItems((previous) => previous?.filter((item) => item.id !== id) ?? null);
  }

  const modulesByKey = useMemo(
    () => new Map((modules ?? []).map((module) => [module.moduleKey, module])),
    [modules],
  );

  /**
   * Only environments a project can actually be in. The registry also lists
   * what is coming later, and a tab that can never hold anything is a dead end
   * on the one page that is supposed to be a person's own work.
   */
  const filterModules = useMemo(
    () =>
      (modules ?? [])
        .filter(
          (module) =>
            module.moduleKey !== 'cad' && module.availability === 'active' && module.creatable,
        )
        .sort((left, right) => left.displayName.localeCompare(right.displayName, 'ru')),
    [modules],
  );

  const visibleItems = items ?? [];
  const rememberScroll = useProjectScroll(
    items !== null && !appending,
    nextCursor && !moreError ? loadMore : undefined,
  );

  async function changeStatus(project: Project, status: ProjectStatus): Promise<void> {
    setActionBusy(project.id);
    setActionError(null);
    const started = sequence.current;
    const result = await api.changeProjectStatus(project.id, status);
    if (!mounted.current) return;
    setActionBusy(null);
    if (!result.ok) {
      setActionError(result.error.message || 'Не удалось изменить состояние проекта.');
      return;
    }
    if (started !== sequence.current) {
      await refresh.current();
      return;
    }
    if (
      status === 'trashed' &&
      project.status === 'active' &&
      !project.isLearningWork &&
      !project.privateClassroomCopy
    ) {
      setShareNotice(
        project.isPublished
          ? 'Проект перенесён в корзину на 7 дней. Публикация осталась в каталоге. Управлять ею можно в разделе «Мои публикации».'
          : 'Проект перенесён в корзину на 7 дней.',
      );
    }
    removeMovedProject(project.id);
  }

  async function changeLearningCollection(
    project: Project,
    state: 'active' | 'learning_archive',
  ): Promise<void> {
    setActionBusy(project.id);
    setActionError(null);
    const started = sequence.current;
    const result = await api.changeLearningCollection(project.id, state);
    if (!mounted.current) return;
    setActionBusy(null);
    if (!result.ok) {
      setActionError(result.error.message || 'Не удалось изменить учебный архив.');
      return;
    }
    if (started !== sequence.current) await refresh.current();
    else removeMovedProject(project.id);
  }

  async function duplicate(project: Project): Promise<void> {
    if (project.privateClassroomCopy) return;
    setActionBusy(project.id);
    setActionError(null);
    const key = duplicateKeys.current.get(project.id) ?? newClientId();
    duplicateKeys.current.set(project.id, key);
    const result = await api.duplicateProject(project.id, `${project.title} — копия`, key);
    if (!mounted.current) return;
    setActionBusy(null);
    if (!result.ok) {
      setActionError(result.error.message || 'Не удалось создать копию проекта.');
      return;
    }
    duplicateKeys.current.delete(project.id);
    await refresh.current();
  }

  return (
    <>
      <section className="project-toolbar" aria-label="Фильтры проектов">
        <div className="project-kind-tabs" role="tablist" aria-label="Среда проекта">
          {[
            { moduleKey: 'all', displayName: 'Все' },
            ...filterModules,
            ...(cadEnabled && (originals || moduleFilter === 'model-originals')
              ? [{ moduleKey: 'model-originals', displayName: 'Исходные 3D-модели' }]
              : []),
          ].map(({ moduleKey, displayName }) => (
            <button
              type="button"
              role="tab"
              key={moduleKey}
              aria-selected={moduleFilter === moduleKey}
              aria-label={displayName}
              onClick={() => setModuleFilter(moduleKey)}
            >
              <ProjectModuleIcon
                moduleKey={moduleKey === 'model-originals' ? 'three-d' : moduleKey}
                size={22}
              />
              <span className="project-module-name">{displayName}</span>
              <span className="project-module-short" aria-hidden="true">
                {moduleKey === 'three-d'
                  ? '3D'
                  : moduleKey === 'robotics'
                    ? 'Роботы'
                    : moduleKey === 'model-originals'
                      ? 'Исходники'
                      : displayName}
              </span>
            </button>
          ))}
        </div>

        <div className="project-toolbar-tools">
          {workKind === 'learning' ? (
            <div className="project-places" role="group" aria-label="Учебные работы">
              {(
                [
                  ['active', 'Активные', 'folder'],
                  ['completed', 'Выполненные', 'completed'],
                  ['learning_archive', 'Архив', 'archive'],
                ] as const
              ).map(([value, label, icon]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={learningCollection === value}
                  onClick={() => setLearningCollection(value)}
                >
                  <ProjectLibraryIcon name={icon} size={16} />
                  {label}
                </button>
              ))}
            </div>
          ) : (
            <div className="project-places" role="group" aria-label="Расположение проектов">
              {(
                [
                  ['active', 'Активные', 'folder'],
                  ['archived', 'Архив', 'archive'],
                  ['trashed', 'Корзина', 'trash'],
                ] as const
              ).map(([value, label, icon]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={statusFilter === value}
                  onClick={() => setStatusFilter(statusFilter === value ? 'active' : value)}
                >
                  <ProjectLibraryIcon name={icon} size={16} />
                  {label}
                </button>
              ))}
            </div>
          )}
          <div className="project-display-tools">
            <label className="project-sort">
              <ProjectLibraryIcon name="sort" />
              <select
                aria-label="Сортировка проектов"
                data-sort={sortMode}
                title={sorts[sortMode]}
                value={sortMode}
                onChange={(event) => setSortMode(event.target.value as SortMode)}
              >
                {Object.entries(sorts).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <div className="project-layout-toggle" role="group" aria-label="Вид проектов">
              {(
                [
                  ['grid', 'Сетка'],
                  ['list', 'Список'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  type="button"
                  key={mode}
                  aria-pressed={layout === mode}
                  aria-label={label}
                  title={label}
                  onClick={() => setLayout(mode)}
                >
                  <ProjectLibraryIcon name={mode} />
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
      {statusFilter === 'trashed' && (
        <p className="project-trash-notice">
          Проекты остаются в корзине 7 дней. Публикации сохраняются в каталоге.
        </p>
      )}

      {shareNotice ? (
        <p className="notice-success" role="status">
          {shareNotice}
        </p>
      ) : null}
      {actionError ? (
        <p role="alert" className="notice-error">
          {actionError}
        </p>
      ) : null}
      {error ? (
        <div className="portal-empty" role="alert">
          <p>{error}</p>
          <button className="btn-secondary" onClick={() => void load()}>
            Повторить
          </button>
        </div>
      ) : null}

      {items === null && !error ? (
        <div className="project-gallery loading" aria-label="Загрузка проектов">
          <div />
          <div />
          <div />
        </div>
      ) : null}

      {items?.length === 0 && !error ? (
        <section className="portal-empty project-empty">
          <span className="portal-empty-icon" aria-hidden="true">
            +
          </span>
          <h2>
            {search || cursor || selectedModule
              ? 'Ничего не найдено'
              : workKind === 'learning'
                ? learningCollection === 'learning_archive'
                  ? 'Учебный архив пуст'
                  : learningCollection === 'completed'
                    ? 'Выполненных работ пока нет'
                    : 'Активных учебных работ пока нет'
                : statusFilter === 'active'
                  ? 'Создайте первый проект'
                  : statusFilter === 'archived'
                    ? 'Архив пуст'
                    : 'Корзина пуста'}
          </h2>
          <p>
            {search || cursor || selectedModule
              ? 'Попробуйте другой запрос или выберите другую среду.'
              : workKind === 'learning'
                ? learningCollection === 'learning_archive'
                  ? 'Завершённые работы можно убрать сюда из активного списка.'
                  : 'Здесь появятся задания из вашего обучения.'
                : statusFilter === 'active'
                  ? 'Выберите учебную среду. Класс для личной работы не требуется.'
                  : statusFilter === 'archived'
                    ? 'Сюда можно перенести проекты, с которыми вы пока не работаете.'
                    : 'Здесь можно восстановить недавно удалённые проекты.'}
          </p>
          {search || selectedModule || cursor ? (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                const { module: _module, search: _search, ...rest } = firstPage;
                void _module;
                void _search;
                onView(rest);
              }}
            >
              Сбросить фильтры
            </button>
          ) : null}
        </section>
      ) : null}

      {visibleItems.length > 0 ? (
        <ul className={`project-card-grid ${layout}`} data-testid="personal-project-grid">
          {visibleItems.map((project) => {
            const module = modulesByKey.get(project.moduleKey);
            const editorHref = creatorViewToHref({
              kind: 'editor',
              projectId: project.id,
              moduleKey: project.moduleKey,
              returnTo: view,
            });
            const busy = actionBusy === project.id;
            const active = statusFilter === 'active';
            const learning = project.isLearningWork === true;
            const actions = project.learningWork?.allowedActions;
            const learningDetail = project.learningWork
              ? [
                  project.learningWork.courseTitle ?? project.learningWork.classroomTitle,
                  project.learningWork.lessonTitle,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : undefined;
            // A teacher's verdict belongs on the learner's own card. Until now
            // it lived only on the teacher's copy: a mark nobody reads.
            const response = feedback[project.id];
            const tone = response ? feedbackTone(response.badge) : undefined;
            return (
              <ProjectCard
                key={project.id}
                {...(learning ? { className: 'is-learning' } : {})}
                project={project}
                module={module}
                showLearningBadge={project.isLearningWork === true}
                {...(learningDetail ? { learningDetail } : {})}
                {...(learning && project.learningWork
                  ? {
                      learningStateLabel:
                        project.learningWork.collectionState === 'learning_archive'
                          ? 'В учебном архиве'
                          : LEARNING_STATES[project.learningWork.workflowState],
                    }
                  : {})}
                {...(learning && actions?.moveToLearningArchive
                  ? {
                      learningCollectionAction: {
                        label: 'Убрать из активных',
                        disabled: busy,
                        onSelect: () => void changeLearningCollection(project, 'learning_archive'),
                      },
                    }
                  : learning && actions?.restoreFromLearningArchive
                    ? {
                        learningCollectionAction: {
                          label: 'Вернуть в активные',
                          disabled: busy,
                          onSelect: () => void changeLearningCollection(project, 'active'),
                        },
                      }
                    : {})}
                footerLabel={
                  response
                    ? (FEEDBACK_LABELS[response.badge ?? ''] ?? 'Есть отклик педагога')
                    : learning
                      ? 'Приватный'
                      : 'Личный проект'
                }
                {...(tone ? { footerTone: tone } : {})}
                {...(response
                  ? {
                      footerAction: {
                        label: 'Отклик педагога',
                        onSelect: () => setReading({ title: project.title, entry: response }),
                      },
                    }
                  : {})}
                {...(active || learning
                  ? {
                      ...(!active ? { primaryLabel: 'Посмотреть' } : {}),
                      open: {
                        href: editorHref,
                        onNavigate: () => {
                          rememberScroll();
                          onOpenProject(project.id, project.moduleKey);
                        },
                      },
                    }
                  : {
                      primaryAction: {
                        label: 'Восстановить',
                        disabled: busy,
                        onSelect: () => void changeStatus(project, 'active'),
                      },
                    })}
                menuItems={
                  active
                    ? [
                        ...(response
                          ? [
                              {
                                label: 'Отклик педагога',
                                onSelect: () =>
                                  setReading({ title: project.title, entry: response }),
                              },
                            ]
                          : []),
                        ...(!learning || actions?.editProperties === true
                          ? [
                              {
                                label: 'Свойства',
                                onSelect: () => {
                                  setPropertiesSection('properties');
                                  setProperties(project);
                                },
                              },
                            ]
                          : []),
                        ...(!learning &&
                        !project.privateClassroomCopy &&
                        (project.moduleKey !== 'cad' || cadEnabled)
                          ? [
                              {
                                action: 'publication' as const,
                                label: 'Публикация',
                                disabled: busy,
                                onSelect: () => {
                                  setPropertiesSection('publication');
                                  setProperties(project);
                                },
                              },
                            ]
                          : []),
                        ...(!project.privateClassroomCopy &&
                        (project.moduleKey !== 'cad' || cadEnabled) &&
                        (!learning || actions?.duplicate === true)
                          ? [
                              {
                                label: 'Дублировать',
                                disabled: busy,
                                onSelect: () => void duplicate(project),
                              },
                            ]
                          : []),
                        {
                          label: 'Журнал версий',
                          onSelect: () => setHistory(project),
                        },
                        ...(!learning && !project.privateClassroomCopy
                          ? [
                              {
                                label: 'Добавить в коллекцию',
                                onSelect: () => setCollecting(project),
                              },
                            ]
                          : []),
                        ...(!learning || actions?.changeGenericProjectStatus === true
                          ? [
                              {
                                label: 'Архивировать',
                                disabled: busy,
                                onSelect: () => void changeStatus(project, 'archived'),
                              },
                              {
                                label: 'В корзину',
                                danger: true,
                                disabled: busy,
                                onSelect: () => void changeStatus(project, 'trashed'),
                              },
                            ]
                          : []),
                      ]
                    : statusFilter === 'archived' && !learning
                      ? [
                          {
                            label: 'В корзину',
                            danger: true,
                            disabled: busy,
                            onSelect: () => void changeStatus(project, 'trashed'),
                          },
                        ]
                      : []
                }
              />
            );
          })}
        </ul>
      ) : null}

      {nextCursor && (
        <ProjectListEnd key={nextCursor} loading={appending} error={moreError} onNext={loadMore} />
      )}
      {cursor && (
        <nav className="project-pagination" aria-label="Страницы проектов">
          <button type="button" className="btn-secondary" onClick={() => onView(firstPage)}>
            В начало списка
          </button>
        </nav>
      )}

      {properties ? (
        <ProjectProperties
          project={properties}
          initialSection={propertiesSection}
          onPublicationChanged={(published) => {
            setItems(
              (current) =>
                current?.map((row) => {
                  if (row.id !== properties.id) return row;
                  const next = { ...row };
                  if (published) next.isPublished = true;
                  else delete next.isPublished;
                  return next;
                }) ?? null,
            );
          }}
          onClose={() => setProperties(null)}
          onSaved={async () => {
            setProperties(null);
            setShareNotice('Свойства сохранены.');
            await refresh.current();
          }}
        />
      ) : null}
      {history ? (
        <ProjectHistoryDialog
          projectId={history.id}
          title={history.title}
          canSaveVersion={history.moduleKey === 'cad' && !history.isLearningWork}
          onRestored={() => void refresh.current()}
          onClose={() => setHistory(null)}
        />
      ) : null}
      {collecting ? (
        <CollectPicker
          projectId={collecting.id}
          title={collecting.title}
          onClose={() => setCollecting(null)}
        />
      ) : null}
      {reading ? (
        <FeedbackNote
          title={reading.title}
          entry={reading.entry}
          onClose={() => setReading(null)}
        />
      ) : null}
    </>
  );
}
