import { api, type Project } from '../api';
import { ProjectProperties } from '../components/ProjectProperties';
import { PublicationCardEditor, PublicationDialog } from '../projects-public/PublicationCardEditor';
import type { PublicationCard } from '../projects-public/api';
import { PublicationCommentModeration } from './PublicationCommentModeration';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { call } from './admin-api';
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
  readonly reason: string | null;
  readonly moderatedAt: string | null;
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
  readonly reason: string | null;
  readonly moderatedAt: string;
}

const BASE = '/api/admin/v1/publications';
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
    }) as Record<string, string>
  )[key] ?? key;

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
  const [selected, setSelected] = useState<Publication | null>(null);
  const [removing, setRemoving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Publication | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const currentSearch = useRef({ q: '', filter: 'all' });
  const applied = currentSearch.current;
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const blocked = useRef(false);
  const version = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const reasonInput = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);

  const fail = useCallback(
    (status: number): void => {
      if (status === 401 || status === 403) {
        blocked.current = true;
        setDenied(true);
        setAdding(false);
        setEditing(null);
        setSelected(null);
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

  const load = useCallback(
    async (offset = 0, search = currentSearch.current): Promise<void> => {
      if (busy.current || blocked.current) return;
      busy.current = true;
      const current = ++version.current;
      setLoading(true);
      setError(null);
      const result = await call<{ items: Publication[]; nextOffset: number | null }>(
        `${BASE}?offset=${offset}&limit=25${search.q || search.filter !== 'all' ? `&${new URLSearchParams(search)}` : ''}`,
      );
      if (current !== version.current) return;
      busy.current = false;
      setLoading(false);
      if (!result.ok) {
        fail(result.status);
        return;
      }
      currentSearch.current = search;
      setItems((previous) =>
        offset === 0
          ? result.data.items
          : [
              ...previous,
              ...result.data.items.filter(
                (item) => !previous.some((row) => row.publicationId === item.publicationId),
              ),
            ],
      );
      setNextOffset(result.data.nextOffset);
      // Only a successful full list read replaces each row's authoritative
      // reaction state, including unchanged counts/versions after a failed write.
      // Loading, failed reads and appending another page retain existing forms.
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

  useEffect(() => {
    if (!selected) return;
    dialog.current?.showModal();
    reasonInput.current?.focus();
    return () => {
      dialog.current?.close();
      trigger.current?.focus();
    };
  }, [selected]);

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const text = reason.trim();
    if (!selected || !text || text.length > 500 || busy.current || blocked.current) return;
    busy.current = true;
    setSaving(true);
    setError(null);
    const current = version.current;
    const result = await call<ModerationResult>(
      `${endpoint(selected.publicationId)}/${removing ? 'remove' : selected.hidden ? 'restore' : 'hide'}`,
      {
        method: 'POST',
        body: JSON.stringify({
          reason: text,
          ...(removing
            ? { expectedModerationVersion: selected.moderationVersion }
            : { expectedVersion: selected.moderationVersion }),
          expectedRevisionId: selected.revisionId,
        }),
      },
    );
    if (current !== version.current) return;
    busy.current = false;
    setSaving(false);
    if (!result.ok) {
      if (result.status === 409) {
        setError(
          'Публикация изменилась у другого администратора. Закройте окно и обновите список.',
        );
      } else {
        fail(result.status);
      }
      return;
    }
    if (
      result.data.publicationId !== selected.publicationId ||
      (removing
        ? !result.data.hidden || !result.data.removed
        : result.data.hidden === selected.hidden) ||
      result.data.moderationVersion !== selected.moderationVersion + 1
    ) {
      setError('Сервер не подтвердил новое состояние. Обновите список.');
      return;
    }
    setItems((previous) =>
      previous.map((item) =>
        item.publicationId === result.data.publicationId
          ? { ...item, ...result.data, featured: false, pinned: false, editorialEligible: false }
          : item,
      ),
    );
    setSelected(null);
    // Restoring moderation does not guarantee policy eligibility: an archived
    // Project or suspended author still remains unreadable. Reload the secured
    // server projection before offering any editorial actions or public links.
    if (selected.hidden || removing || currentSearch.current.filter !== 'all') await load();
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

  return (
    <section
      className="admin-publications"
      aria-labelledby="admin-publications-title"
      aria-busy={loading || saving}
    >
      <PublicationAcquisitionSettings onAccessDenied={onAccessDenied} />
      {!denied ? (
        <button
          type="button"
          onClick={() => {
            window.location.hash = '/admin/knowledge';
          }}
        >
          Знания · курсы, статьи и новости →
        </button>
      ) : null}
      <div className="admin-section-heading">
        <div>
          <h2 id="admin-publications-title">Публикации</h2>
          <p>Проекты сообщества</p>
        </div>
        <div className="admin-publication-tools">
          <button
            type="button"
            className="btn-primary"
            disabled={loading || saving || denied}
            onClick={() => setAdding(true)}
          >
            Добавить публикацию
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={loading || saving || denied || selected !== null}
            onClick={() => void load()}
          >
            Обновить
          </button>
        </div>
      </div>
      {!denied ? (
        <Suspense fallback={null}>
          <StudentPublicationReviewQueue scope={null} />
        </Suspense>
      ) : null}
      {!denied ? (
        <form
          role="search"
          aria-label="Поиск публикаций"
          className="admin-project-search"
          onSubmit={(event) => {
            event.preventDefault();
            void load(0, { q: query.trim(), filter });
          }}
        >
          <input
            type="search"
            aria-label="Название, автор или ID публикации"
            placeholder="Название, автор или ID"
            maxLength={120}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <select
            aria-label="Статус публикации"
            value={filter}
            disabled={loading || saving}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setFilter(next);
              void load(0, { q: query.trim(), filter: next });
            }}
          >
            <option value="all">Все публикации</option>
            <option value="visible">В каталоге</option>
            <option value="hidden">Скрытые</option>
            <option value="removed">Удалённые</option>
          </select>
          <button type="submit" className="btn-secondary" disabled={loading || saving}>
            Найти
          </button>
          {query || filter !== 'all' || applied.q || applied.filter !== 'all' ? (
            <button
              className="btn-secondary"
              type="button"
              disabled={loading || saving}
              onClick={() => {
                setQuery('');
                setFilter('all');
                void load(0, { q: '', filter: 'all' });
              }}
            >
              Сбросить
            </button>
          ) : null}
        </form>
      ) : null}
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
      {error && !selected ? (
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
      <ul className="admin-publications-list">
        {items.map((item) => (
          <li key={item.publicationId} className="admin-publication-row">
            <Preview key={item.revisionId} publication={item} />
            <div className="admin-publication-details">
              <h3>{item.title}</h3>
              {item.description ? (
                <p className="admin-publication-summary">{item.description}</p>
              ) : null}
              <p>
                {item.authorLabel || 'Автор не указан'} · {moduleLabel(item.moduleKey)}
                {item.revisionNo ? ` · Редакция ${item.revisionNo}` : ''}
              </p>
              <p>
                <time dateTime={item.publishedAt}>{dateTime(item.publishedAt)}</time>
              </p>
              <p>
                <strong>
                  {item.removed
                    ? 'Удалена из каталога'
                    : item.hidden
                      ? 'Скрыта модератором'
                      : item.state === 'public'
                        ? item.editorialEligible
                          ? 'Опубликована'
                          : 'Нет в каталоге'
                        : 'Снята с публикации'}
                </strong>
              </p>
              {item.pinned && item.editorialEligible && !item.hidden ? (
                <p className="admin-publication-pinned" data-testid="admin-publication-pinned">
                  Закреплено
                </p>
              ) : null}
              {item.moderationSupported === false ? (
                <p className="admin-publication-legacy">
                  Сохранённая публикация прежнего формата. Для просмотра и модерации автору нужно
                  заново опубликовать проект. Исходные данные сохранены.
                </p>
              ) : null}
              {item.featured && item.editorialEligible && !item.hidden ? (
                <p className="admin-publication-featured" data-testid="admin-publication-featured">
                  ★ Выбор редакции
                </p>
              ) : null}
              {item.hidden && item.reason ? <p>Причина: {item.reason}</p> : null}
              {item.moderatedAt ? <p>Модерация: {dateTime(item.moderatedAt)}</p> : null}
              {item.editorialEligible && !item.hidden && item.state === 'public' ? (
                <a href={`/#/public-projects/${encodeURIComponent(item.publicationId)}`}>
                  Открыть публикацию
                </a>
              ) : null}
            </div>
            <div className="admin-publication-actions">
              {item.canEdit && item.state === 'public' && !item.removed ? (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={loading || saving || denied}
                  onClick={() => {
                    setError(null);
                    setEditing(item);
                  }}
                >
                  Изменить карточку
                </button>
              ) : null}
              {item.state === 'public' && item.moderationSupported !== false ? (
                <button
                  type="button"
                  className="btn-secondary admin-publication-remove"
                  disabled={loading || saving || denied}
                  onClick={(event) => {
                    trigger.current = event.currentTarget;
                    setRemoving(true);
                    setReason('');
                    setError(null);
                    setSelected(item);
                  }}
                >
                  Удалить публикацию
                </button>
              ) : null}
              {typeof item.reactionsEnabled === 'boolean' &&
              typeof item.reactionsVersion === 'number' &&
              typeof item.likeCount === 'number' ? (
                <PublicationReactionSettings
                  key={`${item.publicationId}:${item.reactionsVersion}:${item.revisionId}:${listEpoch}`}
                  publicationId={item.publicationId}
                  revisionId={item.revisionId}
                  initial={{
                    likeCount: item.likeCount,
                    reactionsEnabled: item.reactionsEnabled,
                    reactionsVersion: item.reactionsVersion,
                  }}
                  onAccessDenied={() => fail(403)}
                />
              ) : null}
              {item.editorialEligible && !item.hidden && item.state === 'public' ? (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={loading || saving || denied || selected !== null}
                  onClick={() => void togglePinned(item)}
                  data-testid="admin-publication-pin-action"
                >
                  {item.pinned ? 'Открепить' : 'Закрепить'}
                </button>
              ) : null}
              {item.editorialEligible && !item.hidden && item.state === 'public' ? (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={loading || saving || denied || selected !== null}
                  onClick={() => void toggleFeatured(item)}
                >
                  {item.featured ? 'Снять отметку' : 'Выбор редакции'}
                </button>
              ) : null}
              {item.moderationSupported !== false ? (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={loading || saving || denied}
                  onClick={(event) => {
                    setRemoving(false);
                    trigger.current = event.currentTarget;
                    setReason('');
                    setError(null);
                    setSelected(item);
                  }}
                >
                  {item.removed
                    ? 'Разрешить повторную публикацию'
                    : item.hidden
                      ? 'Восстановить'
                      : 'Скрыть'}
                </button>
              ) : null}
            </div>
            {item.moderationSupported !== false ? (
              <PublicationCommentModeration
                key={`${item.publicationId}:${listEpoch}`}
                publicationId={item.publicationId}
                onAccessDenied={() => fail(403)}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {nextOffset !== null ? (
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || saving || denied || selected !== null}
          onClick={() => void load(nextOffset)}
        >
          Показать ещё
        </button>
      ) : null}
      {selected ? (
        <dialog
          ref={dialog}
          className="admin-publication-dialog"
          aria-labelledby="publication-confirm-title"
          aria-describedby="publication-confirm-note"
          onCancel={(event) => {
            event.preventDefault();
            if (!busy.current) setSelected(null);
          }}
        >
          <form onSubmit={(event) => void submit(event)}>
            <h3 id="publication-confirm-title">
              {removing
                ? 'Удалить публикацию?'
                : selected.removed
                  ? 'Разрешить повторную публикацию?'
                  : selected.hidden
                    ? 'Восстановить публикацию?'
                    : 'Скрыть публикацию?'}
            </h3>
            <p>{selected.title}</p>
            <p id="publication-confirm-note">
              Рабочий проект не удаляется.{' '}
              {removing
                ? 'Публичная ссылка перестанет работать. Чтобы вернуть проект в каталог, администратор должен снять блокировку, а автор — опубликовать его заново.'
                : selected.hidden
                  ? 'Восстановление снимает ограничение модерации, но не публикует отозванный проект заново.'
                  : 'Публикация станет недоступна в публичном доступе.'}
            </p>
            <label htmlFor="publication-reason">Причина (обязательно, до 500 символов)</label>
            <textarea
              ref={reasonInput}
              id="publication-reason"
              required
              maxLength={500}
              value={reason}
              disabled={saving || denied}
              onChange={(event) => setReason(event.target.value)}
            />
            {error ? (
              <p role="alert" className="admin-inline-error">
                {error}
              </p>
            ) : null}
            <div className="admin-publication-dialog-actions">
              <button
                type="button"
                className="btn-secondary"
                disabled={saving}
                onClick={() => setSelected(null)}
              >
                Отмена
              </button>
              <button
                type="submit"
                className="btn-primary"
                disabled={saving || denied || !reason.trim()}
              >
                {saving
                  ? 'Сохраняем…'
                  : removing
                    ? 'Подтвердить удаление'
                    : selected.removed
                      ? 'Снять блокировку'
                      : selected.hidden
                        ? 'Подтвердить восстановление'
                        : 'Подтвердить скрытие'}
              </button>
            </div>
          </form>
        </dialog>
      ) : null}
    </section>
  );
}
