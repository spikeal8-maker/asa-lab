import { api, type Project } from '../api';
import { ProjectProperties } from '../components/ProjectProperties';
import { PublicationCardEditor, PublicationDialog } from '../projects-public/PublicationCardEditor';
import type { PublicationCard } from '../projects-public/api';
import { PublicationCommentModeration } from './PublicationCommentModeration';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
} from 'react';
import { call } from './admin-api';
import { CrmIcon } from './CrmIcons';
import './admin-publications.css';
import { PublicationAcquisitionSettings } from './PublicationAcquisitionSettings';
import { PublicationReactionSettings } from './PublicationReactionSettings';

const StudentPublicationReviewQueue = lazy(() =>
  import('../projects-public/StudentPublicationReviewQueue').then((module) => ({
    default: module.StudentPublicationReviewQueue,
  })),
);

interface Publication extends PublicationCard {
  readonly removed?: boolean;
  readonly canEdit?: boolean;
  readonly revisionNo?: number;
  readonly schemaVersion?: number;
  readonly moderationSupported?: boolean;
  readonly publicationId: string;
  readonly revisionId: string;
  readonly title: string;
  readonly authorLabel: string | null;
  readonly moduleKey: string;
  readonly publishedAt: string;
  readonly state: string;
  readonly hidden: boolean;
  readonly moderationVersion: number;
  readonly featured: boolean;
  readonly pinned: boolean;
  readonly pinVersion: number;
  readonly editorialEligible: boolean;
  readonly editorialVersion: number;
  readonly lifecycleVersion: number;
  readonly likeCount?: number;
  readonly reactionsEnabled?: boolean;
  readonly reactionsVersion?: number;
}

interface ModerationResult {
  readonly removed?: boolean;
  readonly publicationId: string;
  readonly hidden: boolean;
  readonly moderationVersion: number;
}

const BASE = '/api/admin/v1/publications';
const PAGE_SIZE = 25;
const endpoint = (id: string): string => `${BASE}/${encodeURIComponent(id)}`;
const dateTime = (value: string): string => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString('ru-RU') : 'Дата неизвестна';
};

function Preview({ publication }: { readonly publication: Publication }): JSX.Element {
  const [failed, setFailed] = useState(false);
  return failed || publication.moderationSupported === false ? (
    <span className="admin-publication-preview" role="img" aria-label="Превью недоступно">
      <span aria-hidden="true">▧</span>
    </span>
  ) : (
    <img
      className="admin-publication-preview"
      src={`${endpoint(publication.publicationId)}/image`}
      alt={`Превью: ${publication.title}`}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

function PublishPersonalProject({
  onClose,
  onUpdated,
}: {
  readonly onClose: () => void;
  readonly onUpdated: () => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<readonly Project[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [chosen, setChosen] = useState<Project | null>(null);
  const [search, setSearch] = useState('');
  const sequence = useRef(0);

  const lookup = useCallback(async (text: string, after?: string) => {
    const current = ++sequence.current;
    setLoading(true);
    setError(false);
    try {
      const result = await api.listProjects({
        scope: 'personal',
        kind: 'personal',
        status: 'active',
        limit: 20,
        ...(after ? { cursor: after } : {}),
        ...(text ? { search: text } : {}),
      });
      if (current !== sequence.current) return;
      if (!result.ok) {
        setError(true);
        return;
      }
      const rows = result.data.items.filter(
        (p) =>
          !p.privateClassroomCopy && !p.isLearningWork && !p.learningWork && p.status === 'active',
      );
      setResults((previous) =>
        after ? [...previous, ...rows.filter((p) => !previous.some((r) => r.id === p.id))] : rows,
      );
      setCursor(result.data.nextCursor ?? null);
      setSearch(text);
    } catch {
      if (current === sequence.current) setError(true);
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void lookup('');
    return () => {
      sequence.current++;
    };
  }, [lookup]);
  if (chosen)
    return (
      <ProjectProperties
        project={chosen}
        initialSection="publication"
        onClose={onUpdated}
        onSaved={onUpdated}
      />
    );
  return (
    <PublicationDialog title="Добавить публикацию" busy={false} onClose={onClose}>
      <p>
        Выберите свою работу. В следующем окне можно проверить обложку и описание перед публикацией
        от вашего имени.
      </p>
      <form
        className="admin-project-search"
        onSubmit={(event) => {
          event.preventDefault();
          void lookup(query.trim());
        }}
      >
        <input
          type="search"
          aria-label="Найти личный проект"
          placeholder="Название проекта"
          maxLength={255}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <button type="submit" className="btn-secondary" disabled={loading}>
          Найти
        </button>
      </form>
      {loading ? <p role="status">Загружаем проекты…</p> : null}
      {error ? <p role="alert">Не удалось загрузить список. Повторите поиск.</p> : null}
      {!loading && !error && !cursor && !results.length ? (
        <p role="status">
          {search ? 'По этому запросу ничего не найдено.' : 'Нет личных проектов для публикации.'}
        </p>
      ) : null}
      <ul className="admin-publication-picker">
        {results.map((p) => (
          <li key={p.id}>
            <button type="button" disabled={loading || error} onClick={() => setChosen(p)}>
              <span>{p.title}</span>
              <small>{moduleLabel(p.moduleKey)}</small>
            </button>
          </li>
        ))}
      </ul>
      {cursor ? (
        <button
          type="button"
          className="btn-secondary"
          disabled={loading}
          onClick={() => void lookup(search, cursor)}
        >
          Ещё проекты
        </button>
      ) : null}
      <a href="/#/projects">Открыть «Мои проекты»</a>
    </PublicationDialog>
  );
}

const moduleLabel = (key: string): string =>
  (
    ({
      electronics: 'Электроника',
      'three-d': '3D-модели',
      blocks: 'Scratch',
      robotics: 'Робототехника',
      cad: 'Черчение',
      legacy: 'Проект',
    }) as Record<string, string>
  )[key] ?? key;

// Original line icons. Each command also has a label for keyboard and screen-reader users.
const symbols = {
  add: 'M12 5v14M5 12h14',
  edit: 'M15 5l4 4M4 20l5-1 12-12-4-4L5 15z',
  eye: 'M2 12Q12 -3 22 12Q12 27 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  hide: 'M3 3l18 18 M9 5q7-2 13 7l-3 4 M5 8l-3 4q6 9 14 6 M10 10a3 3 0 0 0 4 4',
  trash: 'M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7m4-7v7',
  more: 'M5 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2m7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2m7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2',
  undo: 'M4 4v7h7 M4 11a8 8 0 1 1 2 7',
  pin: 'M8 3h8l-1 7 4 4v1H5v-1l4-4z M12 15v6',
  star: 'M12 3l2.8 5.8 6.4 1-4.6 4.5 1 6.3-5.6-3-5.6 3 1-6.3-4.6-4.5 6.4-1z',
};
function Glyph({ name }: { name: keyof typeof symbols }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={symbols[name]} />
    </svg>
  );
}

function RowAction({
  name,
  label,
  ...props
}: { name: keyof typeof symbols; label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={'pub-icon pub-' + name}
      title={label}
      aria-label={label}
      {...props}
    >
      <Glyph name={name} />
      <span className="pub-sr">{label}</span>
    </button>
  );
}

function statusOf(item: Publication) {
  if (item.removed) return 'Удалена';
  if (item.hidden) return 'Скрыта';
  if (item.moderationSupported === false) return 'Старый формат';
  return item.editorialEligible && item.state === 'public' ? 'В каталоге' : 'Вне каталога';
}

export function AdminPublicationsPage({
  onAccessDenied,
}: {
  readonly onAccessDenied: () => void;
}): JSX.Element {
  const [items, setItems] = useState<readonly Publication[]>([]);
  const [listEpoch, setListEpoch] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [panel, setPanel] = useState<'settings' | 'students' | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Publication | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const currentSearch = useRef({ q: '', filter: 'all' });
  const applied = currentSearch.current;
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const blocked = useRef(false);
  const version = useRef(0);
  const trigger = useRef<HTMLLIElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirmId) cancelButton.current?.focus();
  }, [confirmId]);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (restoreFocus.current && !confirmId) {
      restoreFocus.current = false;
      trigger.current?.querySelector<HTMLButtonElement>('.pub-trash')?.focus();
    }
  }, [confirmId]);
  function cancelRemoval() {
    restoreFocus.current = true;
    setConfirmId(null);
  }
  function togglePanel(name: 'settings' | 'students') {
    setConfirmId(null);
    setExpanded(null);
    setPanel((current) => (current === name ? null : name));
  }

  const fail = useCallback(
    (status: number): void => {
      if (status === 401 || status === 403) {
        blocked.current = true;
        setDenied(true);
        setAdding(false);
        setEditing(null);
        setConfirmId(null);
        setExpanded(null);
        setPanel(null);
        setItems([]);
        setError('Административный доступ утрачен. Войдите заново и проверьте права.');
        onAccessDenied();
      } else {
        setError(
          'Не удалось выполнить запрос. Изменение не подтверждено. Обновите список или повторите.',
        );
      }
    },
    [onAccessDenied],
  );

  const deny = useCallback(() => fail(403), [fail]);
  const load = useCallback(
    async (offset = 0, search = currentSearch.current): Promise<void> => {
      if (busy.current || blocked.current) return;
      busy.current = true;
      const current = ++version.current;
      setLoading(true);
      setConfirmId(null);
      setError(null);
      const result = await call<{ items: Publication[]; nextOffset: number | null }>(
        `${BASE}?offset=${offset}&limit=${PAGE_SIZE}${search.q || search.filter !== 'all' ? `&${new URLSearchParams(search)}` : ''}`,
      );
      if (current !== version.current) return;
      busy.current = false;
      setLoading(false);
      if (!result.ok) {
        setFilter(currentSearch.current.filter);
        fail(result.status);
        return;
      }
      if (search.q !== currentSearch.current.q || search.filter !== currentSearch.current.filter)
        setExpanded(null);
      currentSearch.current = search;
      const rows = result.data.items.filter((row) =>
        search.filter === 'removed' ? row.removed : !row.removed,
      );
      setItems((previous) =>
        offset === 0
          ? rows
          : [
              ...previous,
              ...rows.filter(
                (item) => !previous.some((row) => row.publicationId === item.publicationId),
              ),
            ],
      );
      setNextOffset(result.data.nextOffset);
      // Only a successful full list read replaces each row's authoritative
      // reaction state, including unchanged counts/versions after a failed write.
      // Keep local reaction state during failed reads and page appends.
      if (offset === 0) setListEpoch((previous) => previous + 1);
    },
    [fail],
  );

  useEffect(() => {
    void load();
    return () => {
      version.current += 1;
      busy.current = false;
    };
  }, [load]);

  const moderate = async (item: Publication, action: 'hide' | 'restore' | 'remove') => {
    if (busy.current || blocked.current) return;
    const removing = action === 'remove';
    busy.current = true;
    setSaving(true);
    setError(null);
    const current = version.current;
    const result = await call<ModerationResult>(endpoint(item.publicationId) + '/' + action, {
      method: 'POST',
      body: JSON.stringify({
        ...(removing
          ? { expectedModerationVersion: item.moderationVersion }
          : { expectedVersion: item.moderationVersion }),
        expectedRevisionId: item.revisionId,
      }),
    });
    if (current !== version.current) return;
    busy.current = false;
    setSaving(false);
    if (!result.ok) {
      if (result.status === 409) setError('Публикация изменилась. Обновите список перед повтором.');
      else fail(result.status);
      return;
    }
    const receipt = result.data;
    if (
      receipt?.publicationId !== item.publicationId ||
      receipt.hidden !== (action !== 'restore') ||
      (removing && receipt.removed !== true) ||
      receipt.moderationVersion !== item.moderationVersion + 1
    ) {
      setError('Сервер не подтвердил новое состояние. Обновите список.');
      return;
    }
    setConfirmId(null);
    setExpanded(null);
    // Drop a removed row immediately after its receipt. A refresh error must
    // never bring its controls back or re-open a revoked publication.
    const drop =
      removing ||
      item.removed ||
      (action === 'restore' && item.state !== 'public') ||
      (action === 'hide' && ['visible', 'unavailable'].includes(currentSearch.current.filter)) ||
      (action === 'restore' && currentSearch.current.filter === 'hidden');
    setItems((rows) =>
      drop
        ? rows.filter((row) => row.publicationId !== item.publicationId)
        : rows.map((row) =>
            row.publicationId !== item.publicationId
              ? row
              : { ...row, ...receipt, featured: false, pinned: false, editorialEligible: false },
          ),
    );
    // A confirmed removal shifts the unread page by one. Keep the older
    // rows in place so repeated clean-up does not jump back to page one.
    if (drop && items.length > PAGE_SIZE) {
      setNextOffset((offset) => (offset === null ? null : Math.max(0, offset - 1)));
      return;
    }
    if (drop) setNextOffset(null);
    if (action !== 'hide' || currentSearch.current.filter !== 'all') await load();
  };

  const toggleFeatured = async (item: Publication): Promise<void> => {
    if (
      busy.current ||
      blocked.current ||
      !item.editorialEligible ||
      item.hidden ||
      item.state !== 'public'
    )
      return;
    busy.current = true;
    setSaving(true);
    setError(null);
    const current = version.current;
    const result = await call<{
      publicationId: string;
      revisionId: string;
      featured: boolean;
      editorialVersion: number;
      lifecycleVersion: number;
    }>(`${endpoint(item.publicationId)}/featured`, {
      method: 'POST',
      body: JSON.stringify({
        featured: !item.featured,
        expectedVersion: item.editorialVersion,
        expectedRevisionId: item.revisionId,
        expectedModerationVersion: item.moderationVersion,
        expectedLifecycleVersion: item.lifecycleVersion,
      }),
    });
    if (current !== version.current) return;
    busy.current = false;
    setSaving(false);
    if (!result.ok) {
      if (result.status === 409)
        setError('Редакционная отметка изменилась. Обновите список перед повтором.');
      else fail(result.status);
      return;
    }
    if (
      result.data.publicationId !== item.publicationId ||
      result.data.revisionId !== item.revisionId ||
      result.data.featured === item.featured ||
      result.data.editorialVersion !== item.editorialVersion + 1 ||
      result.data.lifecycleVersion !== item.lifecycleVersion
    ) {
      setError('Сервер не подтвердил редакционное действие. Обновите список.');
      return;
    }
    setItems((previous) =>
      previous.map((currentItem) =>
        currentItem.publicationId === result.data.publicationId
          ? {
              ...currentItem,
              featured: result.data.featured,
              editorialVersion: result.data.editorialVersion,
            }
          : currentItem,
      ),
    );
  };

  const togglePinned = async (item: Publication): Promise<void> => {
    if (
      busy.current ||
      blocked.current ||
      !item.editorialEligible ||
      item.hidden ||
      item.state !== 'public'
    )
      return;
    busy.current = true;
    setSaving(true);
    setError(null);
    const current = version.current;
    const result = await call<{
      publicationId: string;
      revisionId: string;
      pinned: boolean;
      pinVersion: number;
      lifecycleVersion: number;
    }>(`${endpoint(item.publicationId)}/pin`, {
      method: 'POST',
      body: JSON.stringify({
        pinned: !item.pinned,
        expectedVersion: item.pinVersion,
        expectedRevisionId: item.revisionId,
        expectedModerationVersion: item.moderationVersion,
        expectedLifecycleVersion: item.lifecycleVersion,
      }),
    });
    if (current !== version.current) return;
    busy.current = false;
    setSaving(false);
    if (!result.ok) {
      if (result.status === 409)
        setError('Закрепление изменилось. Обновите список перед повтором.');
      else fail(result.status);
      return;
    }
    if (
      result.data.publicationId !== item.publicationId ||
      result.data.revisionId !== item.revisionId ||
      result.data.pinned === item.pinned ||
      result.data.pinVersion !== item.pinVersion + 1 ||
      result.data.lifecycleVersion !== item.lifecycleVersion
    ) {
      setError('Сервер не подтвердил закрепление. Обновите список.');
      return;
    }
    setItems((previous) =>
      previous.map((currentItem) =>
        currentItem.publicationId === result.data.publicationId
          ? {
              ...currentItem,
              pinned: result.data.pinned,
              pinVersion: result.data.pinVersion,
            }
          : currentItem,
      ),
    );
  };

  const disabled = loading || saving || denied;
  return (
    <section
      className="admin-publications"
      aria-labelledby="admin-publications-title"
      aria-busy={loading || saving}
    >
      <h2 className="pub-sr" id="admin-publications-title">
        Публикации
      </h2>
      <div className="pub-toolbar">
        <form
          role="search"
          aria-label="Поиск публикаций"
          onSubmit={(event) => {
            event.preventDefault();
            void load(0, { q: query.trim(), filter });
          }}
        >
          <div className="pub-search">
            <button
              type="submit"
              className="pub-icon"
              title="Найти"
              aria-label="Найти"
              disabled={disabled}
            >
              <CrmIcon name="search" />
              <span className="pub-sr">Найти</span>
            </button>
            <input
              type="search"
              aria-label="Название, автор или ID публикации"
              placeholder="Поиск"
              maxLength={120}
              value={query}
              disabled={denied}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            {query || filter !== 'all' || applied.q || applied.filter !== 'all' ? (
              <button
                type="button"
                className="pub-icon"
                title="Сбросить"
                aria-label="Сбросить"
                disabled={disabled}
                onClick={() => {
                  setQuery('');
                  setFilter('all');
                  void load(0, { q: '', filter: 'all' });
                }}
              >
                <CrmIcon name="close" />
                <span className="pub-sr">Сбросить</span>
              </button>
            ) : null}
          </div>
          <select
            aria-label="Статус публикации"
            value={filter}
            disabled={disabled}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setFilter(next);
              void load(0, { q: query.trim(), filter: next });
            }}
          >
            <option value="all">Все публикации</option>
            <option value="visible">В каталоге</option>
            <option value="unavailable">Вне каталога</option>
            <option value="hidden">Скрытые</option>
            <option value="removed">Удалённые</option>
          </select>
        </form>
        <div className="pub-toolbar-actions">
          <button
            type="button"
            className="pub-icon"
            disabled={disabled}
            aria-label="Обновить"
            title="Обновить"
            onClick={() => void load()}
          >
            <CrmIcon name="refresh" />
            <span className="pub-sr">Обновить</span>
          </button>
          <button
            type="button"
            className="pub-icon"
            disabled={disabled}
            aria-label="Настройки публикаций"
            title="Настройки публикаций"
            aria-expanded={panel === 'settings'}
            onClick={() => togglePanel('settings')}
          >
            <CrmIcon name="filter" />
          </button>
          <button
            type="button"
            className="pub-tool"
            disabled={disabled}
            aria-expanded={panel === 'students'}
            onClick={() => togglePanel('students')}
          >
            <CrmIcon name="classes" />
            На проверке
          </button>
          <button
            type="button"
            className="pub-tool pub-new"
            disabled={disabled}
            aria-label="Добавить публикацию"
            onClick={() => setAdding(true)}
          >
            <Glyph name="add" />
            Добавить<span className="pub-sr"> публикацию</span>
          </button>
        </div>
      </div>
      {panel === 'settings' && !denied && <PublicationAcquisitionSettings onAccessDenied={deny} />}
      {panel === 'students' && !denied && (
        <Suspense fallback={<p role="status">Загружаем работы…</p>}>
          <StudentPublicationReviewQueue scope={null} />
        </Suspense>
      )}
      {adding && !denied ? (
        <PublishPersonalProject
          onClose={() => setAdding(false)}
          onUpdated={() => {
            setAdding(false);
            void load();
          }}
        />
      ) : null}
      {editing && !denied ? (
        <PublicationCardEditor
          item={editing}
          admin
          onAccessDenied={fail}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
          onReload={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}
      {error ? (
        <p role="alert" className="admin-inline-error">
          {error}
        </p>
      ) : null}
      {loading ? <p role="status">Загружаем публикации…</p> : null}
      {!loading && !error && items.length === 0 ? (
        <p role="status">
          {applied.q || applied.filter !== 'all'
            ? 'Публикаций с такими условиями нет.'
            : 'Публикаций пока нет.'}
        </p>
      ) : null}
      {!!items.length && (
        <div className="pub-columns" aria-hidden="true">
          <span>Проект</span>
          <span>Статус</span>
          <span>Дата</span>
          <span>Действия</span>
        </div>
      )}
      <ul className="admin-publications-list">
        {items.map((item) => {
          const id = item.publicationId;
          const legacy = item.moderationSupported === false;
          const live =
            !legacy &&
            item.editorialEligible &&
            !item.hidden &&
            item.state === 'public' &&
            !item.removed;
          const deleting = confirmId === id;
          const open = expanded === id;
          const status = statusOf(item);
          const canRemove =
            !item.removed &&
            (item.schemaVersion === undefined ||
              item.schemaVersion === 1 ||
              item.schemaVersion === 2) &&
            (item.state === 'public' ||
              (item.hidden && ['revoked', 'unlisted'].includes(item.state)));
          const name = item.authorLabel || 'Автор не указан';
          return (
            <li
              key={id}
              className="admin-publication-row"
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || busy.current) return;
                if (deleting) cancelRemoval();
                else if (open) {
                  setExpanded(null);
                  event.currentTarget.querySelector<HTMLButtonElement>('.pub-more')?.focus();
                }
              }}
            >
              <div className="pub-line">
                <Preview key={item.revisionId} publication={item} />
                <div className="admin-publication-details">
                  <div className="pub-title">
                    <h3 title={item.title}>
                      {live ? (
                        <a href={'/#/public-projects/' + encodeURIComponent(id)}>{item.title}</a>
                      ) : (
                        item.title
                      )}
                    </h3>
                    {item.pinned && live && (
                      <span
                        className="pub-marker"
                        data-testid="admin-publication-pinned"
                        title="Закреплено"
                      >
                        <Glyph name="pin" />
                        <span className="pub-sr">Закреплено</span>
                      </span>
                    )}
                    {item.featured && live && (
                      <span
                        className="pub-marker pub-star"
                        data-testid="admin-publication-featured"
                        title="Выбор редакции"
                      >
                        <Glyph name="star" />
                        <span className="pub-sr">Выбор редакции</span>
                      </span>
                    )}
                  </div>
                  <span className="pub-meta" title={name + ' · ' + moduleLabel(item.moduleKey)}>
                    {name}
                    <span> · {moduleLabel(item.moduleKey)}</span>
                  </span>
                </div>
                <span
                  className="pub-state"
                  data-state={
                    live
                      ? 'live'
                      : item.removed
                        ? 'removed'
                        : item.hidden
                          ? 'hidden'
                          : 'unavailable'
                  }
                >
                  {status}
                </span>
                <time dateTime={item.publishedAt} title={dateTime(item.publishedAt)}>
                  {dateTime(item.publishedAt).split(',')[0]}
                </time>
                <div
                  className="admin-publication-actions"
                  role="group"
                  aria-label={'Действия · ' + item.title}
                >
                  {deleting ? (
                    <>
                      <button
                        className="pub-accept"
                        type="button"
                        aria-label="Подтвердить удаление"
                        disabled={disabled}
                        onClick={() => void moderate(item, 'remove')}
                      >
                        Удалить
                      </button>
                      <button
                        className="pub-tool pub-cancel"
                        ref={cancelButton}
                        title="Отмена"
                        type="button"
                        aria-label="Отмена"
                        disabled={disabled}
                        onClick={cancelRemoval}
                      >
                        Отмена
                      </button>
                    </>
                  ) : item.removed ? (
                    <button
                      type="button"
                      className="pub-tool pub-release"
                      title="Разрешить повторную публикацию"
                      aria-label="Разрешить повторную публикацию"
                      disabled={disabled}
                      onClick={() => void moderate(item, 'restore')}
                    >
                      <Glyph name="undo" />
                      <span>Разблокировать</span>
                    </button>
                  ) : (
                    <>
                      {!legacy && item.canEdit && item.state === 'public' && (
                        <RowAction
                          name="edit"
                          label="Изменить карточку"
                          disabled={disabled}
                          onClick={() => {
                            setConfirmId(null);
                            setError(null);
                            setEditing(item);
                          }}
                        />
                      )}
                      {!legacy && (
                        <RowAction
                          name={item.hidden ? 'eye' : 'hide'}
                          label={item.hidden ? 'Восстановить' : 'Скрыть'}
                          disabled={disabled}
                          onClick={() => void moderate(item, item.hidden ? 'restore' : 'hide')}
                        />
                      )}
                      {canRemove && (
                        <RowAction
                          name="trash"
                          label="Удалить публикацию"
                          disabled={disabled}
                          onClick={(event) => {
                            trigger.current = event.currentTarget.closest('li');
                            setExpanded(null);
                            setConfirmId(id);
                            setError(null);
                          }}
                        />
                      )}
                      {!legacy && (
                        <RowAction
                          name="more"
                          label="Ещё действия"
                          aria-expanded={open}
                          aria-controls={'pub-extra-' + id}
                          disabled={disabled}
                          onClick={() => {
                            setConfirmId(null);
                            setExpanded(open ? null : id);
                          }}
                        />
                      )}
                    </>
                  )}
                </div>
              </div>
              {deleting && (
                <small className="pub-confirm-note" role="status">
                  {saving ? 'Удаляем…' : 'Удалить публикацию? Личный проект автора сохранится.'}
                </small>
              )}
              {!item.removed && !legacy && (
                <div id={'pub-extra-' + id} className="pub-extra" hidden={!open}>
                  {item.description && <p>{item.description}</p>}
                  <small>
                    {moduleLabel(item.moduleKey)}
                    {item.revisionNo ? ' · Редакция ' + item.revisionNo : ''} ·{' '}
                    {dateTime(item.publishedAt)}
                  </small>
                  <div className="pub-detail-actions">
                    {live && (
                      <>
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => void togglePinned(item)}
                          aria-pressed={item.pinned}
                          data-testid="admin-publication-pin-action"
                        >
                          <Glyph name="pin" />
                          {item.pinned ? 'Открепить' : 'Закрепить'}
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => void toggleFeatured(item)}
                          aria-pressed={item.featured}
                        >
                          <Glyph name="star" />
                          {item.featured ? 'Снять отметку' : 'Выбор редакции'}
                        </button>
                      </>
                    )}
                    {typeof item.reactionsEnabled === 'boolean' &&
                      typeof item.reactionsVersion === 'number' &&
                      typeof item.likeCount === 'number' && (
                        <PublicationReactionSettings
                          key={
                            id +
                            ':' +
                            item.reactionsVersion +
                            ':' +
                            item.revisionId +
                            ':' +
                            listEpoch
                          }
                          publicationId={id}
                          revisionId={item.revisionId}
                          initial={{
                            likeCount: item.likeCount,
                            reactionsEnabled: item.reactionsEnabled,
                            reactionsVersion: item.reactionsVersion,
                          }}
                          onAccessDenied={() => fail(403)}
                        />
                      )}
                    <PublicationCommentModeration
                      key={id + ':' + listEpoch}
                      publicationId={id}
                      onAccessDenied={() => fail(403)}
                    />
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {nextOffset !== null && (
        <button
          type="button"
          className="btn-secondary"
          disabled={disabled}
          onClick={() => void load(nextOffset)}
        >
          Показать ещё
        </button>
      )}
    </section>
  );
}
