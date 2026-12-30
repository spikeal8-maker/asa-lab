import { useEffect, useMemo, useRef, useState } from 'react';
import type { Classroom } from '../api';
import { observationApi, type ClassroomGalleryPage } from '../classroom-observation-api';
import { creatorViewToHref, type ClassProjectFilters } from '../creator-portal/navigation';
import { ClassroomWorkCard } from './ClassroomWorkCard';
import { classroomWorkScope, WorkPreview } from './WorkPreview';
import './all-class-projects.css';

const modules: Record<string, string> = {
  'three-d': '3D',
  cad: 'CAD',
  electronics: 'Электроника',
  blocks: 'Scratch',
  robotics: 'Робототехника',
};
const defaults: ClassProjectFilters = {
  scope: 'all',
  module: '',
  assignment: '',
  sort: 'updated',
  search: '',
  archive: false,
  offset: 0,
};
const limit = 30;
export default function AllClassProjects({
  classrooms,
  initialFilters,
  onOpenProject,
}: {
  classrooms: readonly Classroom[];
  initialFilters?: ClassProjectFilters | undefined;
  onOpenProject: (projectId: string, moduleKey: string, filters: ClassProjectFilters) => void;
}) {
  const rooms = useMemo(
    () =>
      classrooms
        .filter(
          (c) =>
            (c.teacherRole === 'owner' || c.teacherRole === 'co_teacher') &&
            (c.status === 'active' || c.status === 'archived'),
        )
        .sort(
          (a, b) =>
            a.title.localeCompare(b.title, 'ru', { numeric: true }) || a.id.localeCompare(b.id),
        ),
    [classrooms],
  );
  const [values, setValues] = useState(() => {
    if (!initialFilters) return defaults;
    return ['all', 'active', 'archived', 'shared', 'own'].includes(initialFilters.scope) ||
      rooms.some((room) => room.id === initialFilters.scope)
      ? initialFilters
      : defaults;
  });
  const [query, setQuery] = useState(values.search);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [result, setResult] = useState<{ page: ClassroomGalleryPage; at: number } | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [prepared, setPrepared] = useState('');
  const anchor = useRef<HTMLElement>(null);
  const ids = rooms
    .map((c) => c.id)
    .sort()
    .join(',');
  const { scope, module, assignment, sort, search, archive, offset } = values;
  const filtered = scope !== 'all' || module || assignment || search || archive;
  const selectedClass = rooms.find((c) => c.id === scope);
  function change(patch: Partial<typeof defaults>) {
    setValues((current) => ({ ...current, offset: 0, ...patch }));
    setResult(null);
    setPreviewId(null);
    setError(false);
    setBusy(true);
  }
  useEffect(() => {
    if (query.trim() === search) return;
    const t = window.setTimeout(() => change({ search: query.trim() }), 240);
    return () => window.clearTimeout(t);
  }, [query, search]);
  useEffect(() => {
    if (!ids) return;
    const controller = new AbortController();
    const { signal } = controller;
    setBusy(true);
    setError(false);
    async function read() {
      // Materialize participant links once per authorized class set, never per card.
      if (prepared !== ids) {
        const all = ids.split(',');
        for (let i = 0; i < all.length; i += 200) {
          const ready = await observationApi.prepare(all.slice(i, i + 200));
          if (signal.aborted) return;
          if (!ready.ok) throw new Error();
        }
        setPrepared(ids);
        return;
      }
      const response = await observationApi.gallery(
        {
          ...(selectedClass ? { classroom: selectedClass.id } : { group: scope }),
          module,
          assignment,
          sort,
          search,
          archive: String(archive),
          offset,
          limit,
        },
        signal,
      );
      if (signal.aborted) return;
      if (!response.ok) throw new Error();
      const page = response.data;
      if (!page.items.length && offset > 0) {
        change({ offset: Math.max(0, Math.floor((page.total - 1) / limit) * limit) });
        return;
      }
      setResult({ page, at: Date.now() });
      setBusy(false);
    }
    void read().catch(() => {
      if (signal.aborted) return;
      setPreviewId(null);
      setResult(null);
      setBusy(false);
      setError(true);
    });
    return () => controller.abort();
  }, [
    ids,
    prepared,
    scope,
    module,
    assignment,
    sort,
    search,
    archive,
    offset,
    selectedClass,
    refresh,
  ]);
  useEffect(() => {
    const reload = () => setRefresh((prev) => prev + 1);
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, []);
  const page = result?.page;
  const preview = page?.items.find((w) => w.id === previewId);
  const reset = () => {
    setQuery('');
    change(defaults);
    setRefresh((v) => v + 1);
  };
  function goTo(next: number) {
    change({ offset: next });
    anchor.current?.scrollIntoView?.({ block: 'start' });
    anchor.current?.focus({ preventScroll: true });
  }
  if (!ids)
    return (
      <section className="classroom-tab-empty">
        <h2>Пока нет классов</h2>
        <p>Здесь появятся работы учеников из классов, которые вы ведёте.</p>
      </section>
    );
  return (
    <section
      className="all-class-projects"
      aria-label="Проекты всех классов"
      ref={anchor}
      tabIndex={-1}
      aria-busy={busy}
    >
      <div className="acp-filters">
        <input
          type="search"
          aria-label="Поиск по названию проекта, ученику или классу"
          placeholder="Проект, ученик или класс"
          maxLength={100}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          aria-label="Класс"
          value={scope}
          onChange={(event) => change({ scope: event.target.value })}
        >
          <option value="all">Все классы</option>
          {rooms.some((c) => c.status === 'active') && (
            <option value="active">Активные классы</option>
          )}
          {rooms.some((c) => c.status === 'archived') && (
            <option value="archived">Архивные классы</option>
          )}
          {rooms.some((c) => c.teacherRole === 'owner') && <option value="own">Мои классы</option>}
          {rooms.some((c) => c.teacherRole === 'co_teacher') && (
            <option value="shared">Совместные классы</option>
          )}
          <optgroup label="Выбрать класс">
            {rooms.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
                {c.status === 'archived' ? ' · архив' : ''}
                {c.teacherRole === 'co_teacher' ? ' · совместно' : ''}
              </option>
            ))}
          </optgroup>
        </select>
        <select
          aria-label="Редактор"
          value={module}
          onChange={(event) => change({ module: event.target.value })}
        >
          <option value="">Все редакторы</option>
          {Object.entries(modules).map(([id, label]) => (
            <option key={id} value={id}>
              {id === 'three-d' ? '3D и CAD' : label}
            </option>
          ))}
        </select>
        <select
          aria-label="Тип работы"
          value={assignment}
          onChange={(event) => change({ assignment: event.target.value })}
        >
          <option value="">Все работы</option>
          <option value="assigned">По заданию</option>
          <option value="unassigned">Свои работы</option>
        </select>
        <select
          aria-label="Сортировка проектов"
          value={sort}
          onChange={(event) => change({ sort: event.target.value })}
        >
          <option value="updated">По изменению</option>
          <option value="created">Сначала новые</option>
          <option value="oldest">Сначала старые</option>
          <option value="title">По названию</option>
          <option value="student">По ученику</option>
          <option value="class">По классу</option>
          <option value="time">Больше времени</option>
          <option value="opens">Больше открытий</option>
        </select>
      </div>
      <div className="acp-count">
        <strong role="status">
          {busy ? 'Загружаем проекты…' : page ? `Проектов · ${page.total}` : ''}
        </strong>
        <label>
          <input
            type="checkbox"
            checked={archive}
            onChange={(event) => change({ archive: event.target.checked })}
          />
          Включить архивные работы
        </label>
        {filtered || query || sort !== defaults.sort ? (
          <button type="button" onClick={reset}>
            Сбросить
          </button>
        ) : null}
      </div>
      {error ? (
        <div className="acp-empty" role="alert">
          Не удалось загрузить проекты. Проверьте доступ к классам.{' '}
          <button type="button" onClick={() => setRefresh((v) => v + 1)}>
            Повторить
          </button>
        </div>
      ) : null}
      {page && !page.items.length ? (
        <div className="acp-empty">
          <h2>{filtered ? 'Проекты не найдены' : 'Ученики пока не создали проектов'}</h2>
          {filtered ? (
            <button type="button" onClick={reset}>
              Показать все проекты
            </button>
          ) : null}
        </div>
      ) : null}
      {page && page.items.length > 0 && (
        <ul className="classroom-work-card-list" aria-label="Работы учеников">
          {page.items.map((w) => (
            <ClassroomWorkCard
              key={w.id}
              projectId={w.id}
              title={w.title}
              learner={w.student}
              author={w}
              classroom={w.classroomTitle + (w.classroomArchived ? ' · архив' : '')}
              moduleKey={w.moduleKey}
              moduleLabel={modules[w.moduleKey] ?? w.moduleKey}
              status={
                <span data-assigned={w.assigned}>{w.assigned ? 'По заданию' : 'Своя работа'}</span>
              }
              archived={w.status === 'archived'}
              createdAt={w.createdAt}
              updatedAt={w.updatedAt}
              usage={w.usage}
              refresh={result?.at}
              onPreview={() => setPreviewId(w.id)}
              editor={{
                href: creatorViewToHref({
                  kind: 'editor',
                  projectId: w.id,
                  moduleKey: w.moduleKey,
                  returnTo: { kind: 'classrooms', tab: 'projects' },
                }),
                onOpen: () => onOpenProject(w.id, w.moduleKey, values),
              }}
            />
          ))}
        </ul>
      )}
      {page && (offset > 0 || page.nextOffset !== null) && (
        <nav className="acp-pages" aria-label="Страницы проектов">
          <button
            type="button"
            disabled={busy || offset === 0}
            onClick={() => goTo(Math.max(0, offset - limit))}
          >
            Назад
          </button>
          <span>
            {offset + 1}–{offset + page.items.length} из {page.total}
          </span>
          <button
            type="button"
            disabled={busy || page.nextOffset === null}
            onClick={() => {
              if (page.nextOffset !== null) goTo(page.nextOffset);
            }}
          >
            Далее
          </button>
        </nav>
      )}
      {preview && (
        <WorkPreview
          key={preview.classroomId + ':' + preview.seatId + ':' + preview.id}
          previewScope={classroomWorkScope(
            preview.moduleKey,
            preview.classroomId,
            preview.seatId,
            preview.assigned,
            !preview.classroomArchived && preview.status === 'active',
          )}
          readOnly
          snapshotRefresh={result?.at ?? 0}
          projectId={preview.id}
          moduleKey={preview.moduleKey}
          learnerName={preview.student}
          workTitle={preview.title}
          submittedAt={null}
          onClose={() => setPreviewId(null)}
          onOpenEditor={() => {
            setPreviewId(null);
            onOpenProject(preview.id, preview.moduleKey, values);
          }}
        />
      )}
    </section>
  );
}
