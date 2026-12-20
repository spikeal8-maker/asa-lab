import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  changeAuthorItem,
  listAuthorBins,
  type AuthorAction,
  type AuthorItem,
  type AuthorItemKind,
  type StoredAuthorItem,
} from '../learning/author-lifecycle';
import './author-lifecycle.css';

interface Props {
  kind: AuthorItemKind;
  disabled?: boolean;
  onChanged: () => void | Promise<unknown>;
}

const labels = {
  archive: 'В архив',
  trash: 'Удалить черновик',
  restore: 'Восстановить',
  purge: 'Удалить навсегда',
};

function LifecycleDialog({
  name,
  locked,
  onClose,
  children,
}: {
  name: string;
  locked: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      className="author-store"
      aria-label={name}
      aria-busy={locked}
      onClick={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!locked) onClose();
      }}
    >
      {children}
    </dialog>,
    document.body,
  );
}

function explanation(kind: AuthorItemKind, action: AuthorAction) {
  switch (action) {
    case 'archive':
      return 'До восстановления нельзя будет выдать задание или курс, в который оно входит. Учащиеся сохранят доступ к выданным работам и результатам.';
    case 'trash':
      return kind === 'course'
        ? 'Курс и его уроки переместятся в корзину. Задания из библиотеки сохранятся. Курс можно восстановить.'
        : 'Черновик с вложениями переместится в корзину. Его можно восстановить.';
    case 'restore':
      return 'Материал вернётся в активный список. Учащиеся не получат новых назначений.';
    case 'purge':
      return kind === 'course'
        ? 'Курс с его разделами и уроками будет удалён без возможности восстановления. Задания останутся в библиотеке.'
        : 'Черновик и его вложения будут удалены без возможности восстановления.';
  }
}

function Action({
  kind,
  item,
  action,
  onChanged,
  disabled,
}: Props & { item: AuthorItem; action: AuthorAction }) {
  const [target, setTarget] = useState<AuthorItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const label = labels[action];
  const destructive = action === 'trash' || action === 'purge';
  async function confirm() {
    if (busy || !target) return;
    setBusy(true);
    const result = await changeAuthorItem(kind, target, action);
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setTarget(null);
    await onChanged();
  }

  return (
    <>
      <button
        type="button"
        className={`btn-secondary author-store-action${destructive ? ' author-store-danger' : ''}`}
        disabled={disabled || busy}
        aria-haspopup="dialog"
        onClick={(event) => {
          event.stopPropagation();
          setError('');
          setTarget(item);
        }}
      >
        {label}
      </button>
      {target && (
        <LifecycleDialog name={label} locked={busy} onClose={() => setTarget(null)}>
          <h3>{action === 'archive' ? 'Перенести задание в архив' : label}?</h3>
          <p>
            <strong>{target.title}</strong>
          </p>
          <p>{explanation(kind, action)}</p>
          {error && (
            <p className="author-store-danger" role="alert">
              {error}
            </p>
          )}
          <footer>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => setTarget(null)}
            >
              Отмена
            </button>
            <button
              type="button"
              className={`btn-primary${destructive ? ' author-store-remove' : ''}`}
              disabled={busy || disabled}
              onClick={() => void confirm()}
            >
              {busy ? 'Сохраняем…' : action === 'trash' ? 'В корзину' : label}
            </button>
          </footer>
        </LifecycleDialog>
      )}
    </>
  );
}

export function AuthorLifecycleActions(
  props: Props &
    (
      | { kind: 'course'; item: AuthorItem & { publishedVersion: number | null } }
      | { kind: 'activity'; item: AuthorItem & { currentPublishedVersionId: string | null } }
    ),
) {
  const draft =
    props.kind === 'course'
      ? props.item.publishedVersion === null
      : props.item.currentPublishedVersionId === null;
  return (
    <>
      {props.kind === 'activity' && <Action {...props} action="archive" />}
      {draft && <Action {...props} action="trash" />}
    </>
  );
}

export function AuthorLifecycleBin({ kind, onChanged, disabled = false }: Props) {
  const [area, setArea] = useState<StoredAuthorItem['area'] | null>(null);
  const [items, setItems] = useState<StoredAuthorItem[] | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const opened = area !== null;
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    setItems(null);
    setError('');
    void listAuthorBins(kind, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setItems(result.data.items);
      else setError(result.error.message);
    });
    return () => controller.abort();
  }, [kind, opened, retry]);
  const title = kind === 'course' ? 'Корзина курсов' : 'Архив и корзина заданий';
  const entries = items?.filter((item) => item.area === area);

  return (
    <>
      <button
        type="button"
        className="btn-secondary author-store-action"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setArea(kind === 'course' ? 'trash' : 'archive')}
      >
        {kind === 'course' ? 'Корзина' : 'Архив и корзина'}
      </button>
      {opened && (
        <LifecycleDialog name={title} locked={false} onClose={() => setArea(null)}>
          <header>
            <h3>{title}</h3>
            <button type="button" className="btn-secondary" onClick={() => setArea(null)}>
              Закрыть
            </button>
          </header>
          {kind === 'activity' && (
            <nav aria-label="Состояние заданий">
              <button
                type="button"
                className="btn-secondary"
                aria-pressed={area === 'archive'}
                onClick={() => setArea('archive')}
              >
                Архив
              </button>
              <button
                type="button"
                className="btn-secondary"
                aria-pressed={area === 'trash'}
                onClick={() => setArea('trash')}
              >
                Корзина
              </button>
            </nav>
          )}
          {error ? (
            <>
              <p role="alert" className="author-store-danger">
                {error}
              </p>
              <button
                className="btn-secondary"
                type="button"
                onClick={() => setRetry((value) => value + 1)}
              >
                Повторить
              </button>
            </>
          ) : !entries ? (
            <p role="status">Загружаем…</p>
          ) : !entries.length ? (
            <p role="status">{area === 'trash' ? 'Корзина пуста.' : 'Архив пуст.'}</p>
          ) : (
            <ul>
              {entries.map((item) => {
                const refresh = () => {
                  setItems((previous) => previous?.filter((row) => row.id !== item.id) ?? null);
                  return onChanged();
                };
                return (
                  <li key={item.id}>
                    <div>
                      <strong>{item.title}</strong>
                      <time dateTime={item.changedAt}>
                        {new Date(item.changedAt).toLocaleDateString('ru-RU')}
                      </time>
                    </div>
                    <Action
                      kind={kind}
                      item={item}
                      disabled={disabled}
                      onChanged={refresh}
                      action="restore"
                    />
                    {item.area === 'trash' && (
                      <Action
                        kind={kind}
                        item={item}
                        disabled={disabled}
                        onChanged={refresh}
                        action="purge"
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </LifecycleDialog>
      )}
    </>
  );
}
