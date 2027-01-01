import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { PortalLink } from '../components/PortalLink';
import { ProjectLibraryIcon } from '../modules/ProjectLibraryIcon';
import { ProjectListEnd } from '../modules/ProjectListEnd';
import { ProjectModuleIcon } from '../modules/ProjectModuleIcon';
import { publicProjectsApi, publicationError, type MyPublication } from './api';
import { publicationHref, publicModuleName } from './presentation';
import { PublicationDialog, PublicationCardEditor } from './PublicationCardEditor';

export function WithdrawPublication({
  item,
  onClose,
  onUpdated,
}: {
  readonly item: Pick<MyPublication, 'projectId' | 'title' | 'revisionId' | 'publicationId'>;
  readonly onClose: () => void;
  readonly onUpdated: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  async function withdraw() {
    if (sending.current || conflict) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await publicProjectsApi.revoke(item.projectId, item.revisionId);
      if (!result.ok) {
        setConflict(result.status === 409);
        setError(publicationError(result, 'Не удалось снять публикацию. Повторите попытку.'));
        return;
      }
      const publication = result.data?.publication;
      if (
        !result.data ||
        typeof result.data.canPublish !== 'boolean' ||
        (publication !== null &&
          (publication?.publicationId !== item.publicationId || publication.state !== 'revoked'))
      ) {
        setError('Сервер не подтвердил снятие публикации. Обновите список.');
        return;
      }
      onUpdated();
    } catch {
      setError('Не удалось подтвердить действие. Проверьте соединение.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <PublicationDialog title="Снять с публикации?" onClose={onClose} busy={busy}>
      <p>
        «{item.title}» исчезнет из каталога, публичная ссылка перестанет открываться. Личный проект
        и его версии сохранятся.
      </p>
      {error && (
        <p role="alert" className="publication-form-error">
          {error}
        </p>
      )}
      <footer className="publication-dialog-actions">
        <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>
          Отмена
        </button>
        {conflict ? (
          <button type="button" className="btn-secondary" onClick={onUpdated}>
            Обновить
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => void withdraw()}
          >
            {busy ? 'Снимаем…' : 'Подтвердить снятие'}
          </button>
        )}
      </footer>
    </PublicationDialog>
  );
}

export function MyPublications({ onUpdated }: { readonly onUpdated?: () => void }) {
  const [opened, setOpened] = useState(false);
  return (
    <>
      <button
        className="btn-secondary my-publications-trigger"
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpened(true)}
      >
        Мои публикации
      </button>
      {opened && (
        <MyPublicationList onClose={() => setOpened(false)} onUpdated={() => onUpdated?.()} />
      )}
    </>
  );
}

// A public revision may still exist after the private row leaves the seven-day trash list.
function RestoreSource({ projectId, onRestored }: { projectId: string; onRestored: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function restore() {
    setBusy(true);
    setFailed(false);
    const result = await api.changeProjectStatus(projectId, 'active').catch(() => null);
    setBusy(false);
    if (
      result?.ok &&
      result.data.project?.id === projectId &&
      result.data.project.status === 'active'
    ) {
      onRestored();
    } else {
      setFailed(true);
    }
  }
  return (
    <>
      <button
        type="button"
        className="publication-restore-source"
        disabled={busy}
        onClick={() => void restore()}
      >
        {busy ? 'Восстанавливаем…' : 'Восстановить проект'}
      </button>
      {failed && <span role="alert"> Не удалось восстановить проект. Повторите попытку.</span>}
    </>
  );
}

/** The catalogue uses a paged dialog. The workspace keeps the list in the page. */
export function MyPublicationList({
  onClose,
  onUpdated,
}: {
  readonly onClose?: () => void;
  readonly onUpdated?: () => void;
}) {
  const inline = !onClose;
  const [items, setItems] = useState<readonly MyPublication[]>([]);
  const [offset, setOffset] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ start: number; message: string } | null>(null);
  const [success, setSuccess] = useState('');
  const [editing, setEditing] = useState<MyPublication | null>(null);
  const [removing, setRemoving] = useState<MyPublication | null>(null);
  const current = useRef<AbortController | null>(null);
  const load = useCallback(async (start: number, append = false) => {
    if (append && current.current) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setLoading(true);
    setError(null);
    const result = await publicProjectsApi.mine(start, controller.signal).catch(() => null);
    if (controller.signal.aborted) return;
    current.current = null;
    setLoading(false);
    if (!result?.ok || !Array.isArray(result.data?.items)) {
      const denied = result && !result.ok && (result.status === 401 || result.status === 403);
      setError({
        start: denied ? 0 : start,
        message:
          result && !result.ok
            ? publicationError(result, 'Не удалось получить публикации.')
            : 'Не удалось прочитать публикации.',
      });
      if (denied) {
        setItems([]);
        setOffset(0);
        setNextOffset(null);
        setEditing(null);
        setRemoving(null);
      }
      return;
    }
    const page = result.data.items;
    // Publishing can move a row across a page boundary. Advance by the raw
    // response length, keeping just the latest copy of each publication.
    setItems((previous) => {
      if (!append) return page;
      const merged = new Map(previous.map((item) => [item.publicationId, item]));
      for (const item of page) merged.set(item.publicationId, item);
      return [...merged.values()];
    });
    setOffset(start);
    setNextOffset(result.data.hasMore && page.length ? start + page.length : null);
  }, []);
  useEffect(() => {
    void load(0);
    return () => current.current?.abort();
  }, [load]);
  function refresh(message = '') {
    setSuccess(message);
    setEditing(null);
    setRemoving(null);
    const previous = removing && items.length === 1 ? Math.max(0, offset - 25) : offset;
    setItems([]);
    setNextOffset(null);
    void load(inline ? 0 : previous);
    onUpdated?.();
  }
  function changePage(next: number) {
    setSuccess('');
    void load(next);
  }
  const loadMore = useCallback(() => {
    if (nextOffset !== null) void load(nextOffset, true);
  }, [load, nextOffset]);
  const more = inline && nextOffset !== null;
  const Title = inline ? 'h2' : 'h3';
  const content = (
    <>
      {!inline && (
        <p className="publication-dialog-note">
          Перенос личного проекта в корзину не снимает публикацию. Архив временно скрывает её. Для
          отзыва выберите «Снять с публикации».
        </p>
      )}
      {success && (
        <p className="notice-success" role="status">
          {success}
        </p>
      )}
      {error && !more && (
        <p className="publication-form-error" role="alert">
          {error.message}{' '}
          <button type="button" className="btn-secondary" onClick={() => void load(error.start)}>
            Повторить
          </button>
        </p>
      )}
      {loading && !more ? (
        <p role="status">Загружаем публикации…</p>
      ) : items.length === 0 && !error ? (
        <div className="publication-empty" role="status">
          {inline && <ProjectLibraryIcon name="public" size={28} />}
          <strong>Публикаций пока нет</strong>
          <p>Здесь появятся проекты, которые вы опубликуете в каталоге.</p>
        </div>
      ) : null}
      <ul className="publication-list">
        {items.map((item) => (
          <li key={item.publicationId}>
            {inline && <ProjectModuleIcon moduleKey={item.moduleKey} size={36} />}
            <div className="publication-list-summary">
              <div className="publication-list-status">
                <strong
                  className={
                    item.publicPath && !item.hidden && !item.removed ? 'is-visible' : undefined
                  }
                >
                  {item.removed
                    ? 'Публикация удалена администратором'
                    : item.hidden
                      ? 'Скрыта модератором'
                      : item.publicPath
                        ? 'В каталоге'
                        : 'Доступ ограничен'}
                </strong>
                <span>
                  {publicModuleName(item.moduleKey)} · версия {item.versionNo} · публикация{' '}
                  {item.revisionNo}
                </span>
              </div>
              <Title>{item.title}</Title>
              {item.reason && <p>Комментарий модератора — {item.reason}</p>}
              {!item.removed && item.sourceStatus === 'archived' && (
                <p>
                  Личный проект в архиве. Чтобы заменить версию, восстановите его в «Моих проектах».
                </p>
              )}
              {!item.removed && item.sourceStatus === 'trashed' && (
                <p>
                  Личный проект был в корзине.{' '}
                  <RestoreSource
                    projectId={item.projectId}
                    onRestored={() => {
                      setItems((previous) =>
                        previous.map((entry) =>
                          entry.projectId === item.projectId
                            ? { ...entry, sourceStatus: 'active' }
                            : entry,
                        ),
                      );
                      setSuccess('Личный проект восстановлен. Он доступен в разделе «Активные».');
                      onUpdated?.();
                    }}
                  />
                </p>
              )}
              {!item.removed && !item.canEdit && (
                <p>
                  Прямое редактирование карточки недоступно. Для ученических работ изменения
                  проходят согласование.
                </p>
              )}
            </div>
            {!item.removed && item.state === 'public' && (
              <div
                className="publication-dialog-actions"
                role="group"
                aria-label={`Действия с публикацией «${item.title}»`}
              >
                {item.publicPath && !item.hidden && (
                  <PortalLink className="btn-secondary" href={publicationHref(item.publicationId)}>
                    Открыть
                  </PortalLink>
                )}
                {item.canEdit && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={loading}
                    onClick={() => setEditing(item)}
                  >
                    Изменить карточку
                  </button>
                )}
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={loading}
                  onClick={() => setRemoving(item)}
                >
                  Снять с публикации
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {more && <ProjectListEnd loading={loading} error={error?.message} onNext={loadMore} />}
      {!inline && (offset > 0 || nextOffset !== null) && (
        <footer className="publication-dialog-actions">
          <button
            type="button"
            className="btn-secondary"
            disabled={loading || offset === 0}
            onClick={() => changePage(Math.max(0, offset - 25))}
          >
            Назад
          </button>
          <span>Страница {offset / 25 + 1}</span>
          <button
            type="button"
            className="btn-secondary"
            disabled={loading || nextOffset === null}
            onClick={() => changePage(offset + 25)}
          >
            Далее
          </button>
        </footer>
      )}
      {editing && (
        <PublicationCardEditor
          item={editing}
          onClose={() => setEditing(null)}
          onSaved={() => refresh('Карточка сохранена.')}
          onReload={() => refresh()}
        />
      )}
      {removing && (
        <WithdrawPublication
          item={removing}
          onClose={() => setRemoving(null)}
          onUpdated={() => refresh()}
        />
      )}
    </>
  );
  return onClose ? (
    <PublicationDialog title="Мои публикации" onClose={onClose} busy={false}>
      {content}
    </PublicationDialog>
  ) : (
    <section className="project-publications" aria-label="Мои публикации">
      {content}
    </section>
  );
}
