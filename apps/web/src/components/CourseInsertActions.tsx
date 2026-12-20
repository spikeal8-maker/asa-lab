import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, type LibraryAssignment, type AuthoredActivityDraft } from '../api';
import { activityDefaults } from '../learning/teacher-quick-issue';
import { publishForAssignment } from '../learning/prepare-assignment';

const kinds: Record<string, string> = {
  project: 'Проект',
  essay: 'Письменный ответ',
  quiz: 'Тест',
  file: 'Файловый ответ',
  manual: 'Материал',
};

export interface CourseSelection {
  readonly onSelectMany?: ((versionIds: readonly string[]) => void) | undefined;
  readonly selectionLimit?: number | undefined;
  readonly onCancelAutoOpen?: (() => void) | undefined;
}

interface LibraryItem {
  id: string;
  title: string;
  kind: string;
  versionId: string;
}

interface InsertProps extends CourseSelection {
  readonly manual: boolean;
  readonly legacyAssignments?: readonly LibraryAssignment[] | undefined;
  readonly allowResponses?: boolean;
  readonly onChange: (versionId: string, title: string) => void;
  readonly onClose: () => void;
  readonly onBusy?: (value: boolean) => void;
}

function sourceProblem(item: LibraryAssignment): string | undefined {
  if (item.archivedAt) return 'Восстановите задание из архива.';
  if (/!\[[^\]]*\]\(|\/api\/assignments\//u.test(item.brief ?? ''))
    return 'В тексте есть встроенные изображения. Перенесите их в новое задание с вложениями.';
  if (!item.brief?.trim() && !item.goal?.trim())
    return 'В исходном задании нет условия. Дополните его в банке.';
  if (
    item.title.length > 255 ||
    (item.goal?.length ?? 0) > 160 ||
    (item.brief?.length ?? 0) > 12000
  )
    return 'Текст не помещается в новое задание. Сократите его в банке.';
  return undefined;
}

/** The server resolves the teacher-owned source and permits one linked root.
 * A replay may return a root edited since import. Never publish those edits. */
async function copyProject(
  item: LibraryAssignment,
  active: () => boolean,
): Promise<LibraryItem | null> {
  const draft: AuthoredActivityDraft & { sourceTeacherAssignmentId: string } = {
    ...activityDefaults,
    kind: 'project',
    title: item.title,
    goal: item.goal,
    instructions: item.brief,
    moduleKey: item.moduleKey,
    sourceTeacherAssignmentId: item.id,
  };
  const created = await api.createActivityDraft(draft, 'course:source:' + item.id);
  if (!active()) return null;
  if (!created.ok)
    throw new Error(created.error.message + ' Если копия уже есть, выберите её в библиотеке.');
  const { id, draftRevision } = created.data;
  const saved = await api.authoredActivity(id);
  if (!active()) return null;
  if (!saved.ok) throw new Error(saved.error.message);
  const savedDraft = saved.data.draft;
  if (
    saved.data.id !== id ||
    !('sourceTeacherAssignmentId' in savedDraft) ||
    savedDraft.sourceTeacherAssignmentId !== item.id ||
    saved.data.kind !== 'project' ||
    draftRevision !== 1 ||
    saved.data.draftRevision !== draftRevision ||
    savedDraft.title !== item.title ||
    savedDraft.moduleKey !== item.moduleKey ||
    (savedDraft.instructions ?? '') !== (item.brief ?? '') ||
    (savedDraft.goal ?? null) !== item.goal
  ) {
    throw new Error(
      'Исходное задание или его копия изменены. Проверьте их в библиотеке. Новая версия не опубликована.',
    );
  }
  const published = await publishForAssignment({
    id,
    revision: draftRevision,
    title: item.title,
    instructions: item.brief,
  });
  if (!active()) return null;
  if (!published.ok) throw new Error(published.error.message);
  return { id, kind: 'project', title: item.title, versionId: published.data.id };
}

export function CourseInsertActions(props: InsertProps) {
  const { manual, allowResponses, selectionLimit = 1, onSelectMany } = props;
  const current = useRef(props);
  const active = useRef(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [selected, setSelected] = useState<LibraryItem[]>([]);
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [retry, setRetry] = useState(0);
  useLayoutEffect(() => {
    current.current = props;
    active.current = true;
    return () => {
      active.current = false;
    };
  });
  useEffect(() => {
    let cancelled = false;
    setItems(null);
    setSelected([]);
    setError(null);
    void api
      .authoredActivities()
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setItems(
          result.data.items.flatMap(({ id, title, kind, currentPublishedVersionId: versionId }) => {
            const available = manual
              ? kind === 'manual'
              : kind === 'project' || (allowResponses && ['essay', 'quiz', 'file'].includes(kind));
            return available && versionId ? [{ id, title, kind, versionId }] : [];
          }),
        );
      })
      .catch(() => {
        if (!cancelled) setError('Не удалось загрузить библиотеку.');
      });
    return () => {
      cancelled = true;
    };
  }, [manual, allowResponses, retry]);

  async function insert(choices: LibraryItem[], legacy?: LibraryAssignment) {
    if (busy || (!choices.length && !legacy) || choices.length > selectionLimit) return;
    setError(null);
    setBusy(true);
    props.onBusy?.(true);
    try {
      // Validate the whole ordered selection before applying a single change.
      const modules =
        legacy || choices.some((item) => item.kind === 'project') ? await api.listModules() : null;
      if (!active.current) return;
      if (modules && !modules.ok) throw new Error(modules.error.message);
      if (legacy) {
        const problem = sourceProblem(legacy);
        if (problem) throw new Error(problem);
        if (
          !modules?.data.items.some(
            (entry) =>
              entry.moduleKey === legacy.moduleKey &&
              entry.creatable &&
              entry.learningCapabilities?.assignable === true,
          )
        )
          throw new Error('Модуль этого задания недоступен для выдачи. Оригинал остался в банке.');
        const copy = await copyProject(legacy, () => active.current);
        if (!copy || !active.current) return;
        choices = [copy];
      }
      let title = '';
      for (const item of choices) {
        const result = await api.previewAuthoredActivityVersion(item.id, item.versionId);
        if (!active.current) return;
        if (!result.ok) throw new Error(result.error.message);
        const { source, kind, moduleKey, assignment } = result.data;
        const supported =
          item.kind === 'project'
            ? modules?.data.items.some(
                (module) =>
                  module.moduleKey === moduleKey &&
                  module.creatable &&
                  module.learningCapabilities?.assignable === true,
              )
            : moduleKey === null && (manual || kind === item.kind);
        if (
          !supported ||
          (legacy && moduleKey !== legacy.moduleKey) ||
          (kind && kind !== item.kind) ||
          source.kind !== 'published' ||
          source.id !== item.versionId
        ) {
          throw new Error(
            '«' +
              item.title +
              '». ' +
              (manual
                ? 'Материал недоступен для закрепления.'
                : 'Эта опубликованная практика сейчас недоступна для назначения.'),
          );
        }
        title = assignment.title;
      }
      const latest = current.current;
      if (
        choices.length > (latest.selectionLimit ?? 1) ||
        (choices.length > 1 && !latest.onSelectMany)
      ) {
        throw new Error('В уроке осталось меньше места. Сократите выбор.');
      }
      if (choices.length > 1) latest.onSelectMany?.(choices.map((item) => item.versionId));
      else latest.onChange(choices[0]!.versionId, title);
    } catch (problem) {
      if (active.current)
        setError(
          problem instanceof Error ? problem.message : 'Не удалось проверить выбранные версии.',
        );
    } finally {
      if (active.current) {
        setBusy(false);
        current.current.onBusy?.(false);
      }
    }
  }
  const term = query.toLocaleLowerCase('ru-RU').trim();
  const matches = items?.filter(
    (item) =>
      (!filter || item.kind === filter) && item.title.toLocaleLowerCase('ru-RU').includes(term),
  );
  const legacyMatches = (props.legacyAssignments ?? []).filter(
    (item) =>
      !item.archivedAt &&
      (!filter || filter === 'project') &&
      (item.title + ' ' + item.moduleKey + ' ' + (item.folderTitle ?? ''))
        .toLocaleLowerCase('ru-RU')
        .includes(term),
  );
  const multi = !!onSelectMany && (selectionLimit > 1 || selected.length > 0);
  return (
    <div
      className="course-practice-options"
      role="group"
      aria-label={manual ? 'Выбор материала' : 'Выбор практики'}
    >
      <div className="course-picker-filters">
        <label>
          {manual ? 'Найти материал' : 'Найти практику'}
          <input
            type="search"
            value={query}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault();
            }}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {allowResponses && (
          <label>
            Тип задания
            <select value={filter} onChange={(event) => setFilter(event.target.value)}>
              <option value="">Все задания</option>
              {Object.entries(kinds)
                .filter(([id]) => id !== 'manual')
                .map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
            </select>
          </label>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!items &&
        (error ? (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setRetry((value) => value + 1)}
          >
            Повторить
          </button>
        ) : (
          <p role="status">{manual ? 'Загружаем материалы…' : 'Загружаем практики…'}</p>
        ))}
      {matches?.length === 0 && !legacyMatches.length && (
        <p role="status">
          {items?.length
            ? 'Ничего не найдено. Измените запрос или фильтр.'
            : manual
              ? 'Опубликуйте материал, чтобы добавить его в курс.'
              : allowResponses
                ? 'Ещё нет опубликованных заданий. Создайте первое прямо в уроке.'
                : 'Опубликуйте проектное задание, чтобы добавить его в курс.'}
        </p>
      )}
      {multi && !!items?.length && (
        <p>
          Отметьте несколько строк в нужном порядке. Можно добавить ещё{' '}
          {Math.max(0, selectionLimit - selected.length)}.
        </p>
      )}
      <ul>
        {matches?.map((item) => {
          const index = selected.indexOf(item);
          return (
            <li key={item.id}>
              {multi && (
                <>
                  <input
                    type="checkbox"
                    aria-label={'Выбрать «' + item.title + '»'}
                    checked={index !== -1}
                    disabled={busy || (index === -1 && selected.length >= selectionLimit)}
                    onChange={(event) =>
                      setSelected(
                        event.target.checked
                          ? [...selected, item]
                          : selected.filter((entry) => entry !== item),
                      )
                    }
                  />
                  {index !== -1 && <span>№{index + 1}</span>}
                </>
              )}
              <strong>{item.title}</strong>
              <span>{kinds[item.kind]} · Опубликовано</span>
              {!selected.length && (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={
                    'Добавить ' + (manual ? 'материал' : 'практику') + ' «' + item.title + '»'
                  }
                  onClick={() => void insert([item])}
                >
                  Добавить
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {!!legacyMatches.length && !selected.length && (
        <details className="course-picker-legacy" open={!matches?.length}>
          <summary>Из банка заданий · {legacyMatches.length}</summary>
          <p>
            Сохраним связанную копию как проект с зачётом у преподавателя и опубликуем её для урока.
            Исходник и прежние работы сохранятся.
          </p>
          <ul>
            {legacyMatches.map((item) => {
              const problem = sourceProblem(item);
              return (
                <li key={item.id}>
                  <strong>{item.title}</strong>
                  <span>
                    {item.moduleKey}
                    {item.folderTitle ? ' · ' + item.folderTitle : ''}
                  </span>
                  {problem ? (
                    <small>{problem}</small>
                  ) : (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busy}
                      aria-label={
                        'Добавить копию «' +
                        item.title +
                        '»' +
                        (item.sampleImage ? ' без образца' : '')
                      }
                      onClick={() => void insert([], item)}
                    >
                      {item.sampleImage ? 'Добавить копию без образца' : 'Добавить копию'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {selected.length > 0 && (
        <div className="course-picker-batch">
          <span>{selected.map((item) => item.title).join(' → ')}</span>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || selected.length > selectionLimit}
            onClick={() => void insert(selected)}
          >
            Добавить выбранные ({selected.length})
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => setSelected([])}
          >
            Снять выбор
          </button>
        </div>
      )}
      <button type="button" className="btn-secondary" disabled={busy} onClick={props.onClose}>
        {manual ? 'Закрыть выбор материала' : 'Закрыть выбор практики'}
      </button>
    </div>
  );
}
