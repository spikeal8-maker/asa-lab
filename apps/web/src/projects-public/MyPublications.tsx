import { useCallback, useEffect, useRef, useState } from 'react';
import { PortalLink } from '../components/PortalLink';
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
        <PublicationList onClose={() => setOpened(false)} onUpdated={() => onUpdated?.()} />
      )}
    </>
  );
}

function PublicationList({
  onClose,
  onUpdated,
}: {
  readonly onClose: () => void;
  readonly onUpdated: () => void;
}) {
  const [items, setItems] = useState<readonly MyPublication[]>([]);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [editing, setEditing] = useState<MyPublication | null>(null);
  const [removing, setRemoving] = useState<MyPublication | null>(null);
  const current = useRef<AbortController | null>(null);
  const load = useCallback(async (start: number) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setLoading(true);
    setError('');
    const result = await publicProjectsApi.mine(start, controller.signal);
    if (controller.signal.aborted) return;
    setLoading(false);
    if (!result.ok || !Array.isArray(result.data?.items)) {
      setError(
        result.ok
          ? 'Не удалось прочитать публикации.'
          : publicationError(result, 'Не удалось получить публикации.'),
      );
      if (!result.ok && (result.status === 401 || result.status === 403)) {
        setItems([]);
        setOffset(0);
        setHasMore(false);
      }
      return;
    }
    setItems(result.data.items);
    setOffset(start);
    setHasMore(result.data.hasMore);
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
    void load(previous);
    onUpdated();
  }
  function changePage(next: number) {
    setSuccess('');
    void load(next);
  }
  return (
    <PublicationDialog title="Мои публикации" onClose={onClose} busy={false}>
      <p className="publication-dialog-note">
        Перенос личного проекта в корзину не снимает публикацию. Архив временно скрывает её. Для
        отзыва выберите «Снять с публикации».
      </p>
      {success && (
        <p className="notice-success" role="status">
          {success}
        </p>
      )}
      {error && (
        <p className="publication-form-error" role="alert">
          {error}{' '}
          <button type="button" className="btn-secondary" onClick={() => void load(offset)}>
            Повторить
          </button>
        </p>
      )}
      {loading ? (
        <p role="status">Загружаем публикации…</p>
      ) : items.length === 0 && !error ? (
        <p role="status">
          Пока нет публикаций. Откройте «Мои проекты» и выберите «Публикация» в меню работы.
        </p>
      ) : null}
      <ul className="publication-list">
        {items.map((item) => (
          <li key={item.publicationId}>
            <div className="publication-list-status">
              <strong>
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
            <h3>{item.title}</h3>
            {item.reason && <p>Комментарий модератора — {item.reason}</p>}
            {!item.removed && item.sourceStatus !== 'active' && (
              <p>
                Личный проект {item.sourceStatus === 'trashed' ? 'в корзине' : 'в архиве'}. Для
                замены версии восстановите его в «Моих проектах».
              </p>
            )}
            {!item.removed && !item.canEdit && (
              <p>
                Прямое редактирование карточки недоступно. Для ученических работ изменения проходят
                согласование.
              </p>
            )}
            {!item.removed && item.state === 'public' && (
              <div className="publication-dialog-actions">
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
      {(offset > 0 || hasMore) && (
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
            disabled={loading || !hasMore}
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
    </PublicationDialog>
  );
}
