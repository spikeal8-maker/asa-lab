import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { publicProjectsApi, publicationError, type PublicationCard } from './api';
import { PUBLIC_PROJECT_LICENSES } from './presentation';
import { ProjectArticleEditor } from './ProjectArticleEditor';
import './publication-controls.css';

export function PublicationDialog({
  title,
  onClose,
  busy,
  children,
}: {
  readonly title: string;
  readonly onClose: () => void;
  readonly busy: boolean;
  readonly children: ReactNode;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    const trigger = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <dialog
      className="publication-dialog"
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) onClose();
      }}
    >
      <header>
        <h2 id={titleId}>{title}</h2>
        <button
          type="button"
          className="publication-dialog-close"
          disabled={busy}
          onClick={onClose}
          aria-label="Закрыть"
        >
          ×
        </button>
      </header>
      {children}
    </dialog>,
    document.body,
  );
}

export function PublicationCardEditor({
  item,
  admin = false,
  onClose,
  onSaved,
  onAccessDenied,
  onReload,
}: {
  readonly item: PublicationCard;
  readonly admin?: boolean;
  readonly onClose: () => void;
  readonly onSaved: () => void;
  readonly onAccessDenied?: (status: number) => void;
  readonly onReload?: () => void;
}) {
  // Keep the accepted revision paired with the fields even when the parent refreshes.
  const [base] = useState(item);
  const [title, setTitle] = useState(base.title);
  const [description, setDescription] = useState(base.description ?? '');
  const [tags, setTags] = useState(base.tags);
  const [tagDraft, setTagDraft] = useState('');
  const [license, setLicense] = useState(base.license);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const pendingTags = [
    ...new Set([
      ...tags,
      ...tagDraft
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
    ]),
  ];
  const invalidTags = pendingTags.length > 10 || pendingTags.some((t) => t.length > 32);
  const changed =
    title.trim() !== base.title ||
    description.trim() !== (base.description ?? '') ||
    license !== base.license ||
    pendingTags.length !== base.tags.length ||
    pendingTags.some((tag) => !base.tags.includes(tag));
  const stale =
    conflict ||
    base.publicationId !== item.publicationId ||
    base.revisionId !== item.revisionId ||
    base.moderationVersion !== item.moderationVersion;
  const disabled =
    busy || !changed || stale || !title.trim() || invalidTags || (admin && !reason.trim());
  const licence = PUBLIC_PROJECT_LICENSES.find((l) => l.value === license);
  function commitTags() {
    if (!invalidTags) {
      setTags(pendingTags);
      setTagDraft('');
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await publicProjectsApi.updateCard(
        {
          publicationId: base.publicationId,
          revisionId: base.revisionId,
          moderationVersion: base.moderationVersion,
          title: title.trim(),
          description: description.trim() || null,
          tags: pendingTags,
          license: admin ? base.license : license,
        },
        admin ? reason.trim() : undefined,
      );
      if (!alive.current) return;
      if (!response.ok) {
        if (onAccessDenied && (response.status === 401 || response.status === 403)) {
          onAccessDenied(response.status);
          return;
        }
        if (response.status === 409) setConflict(true);
        else
          setError(publicationError(response, 'Не удалось сохранить карточку. Повторите попытку.'));
        return;
      }
      if (!response.data?.revisionId || response.data.revisionId === base.revisionId) {
        setError('Сервер не подтвердил новую версию. Обновите список публикаций.');
        return;
      }
      onSaved();
    } catch {
      if (alive.current) setError('Не удалось подтвердить сохранение. Проверьте соединение.');
    } finally {
      sending.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return (
    <PublicationDialog title="Изменить карточку публикации" busy={busy} onClose={onClose}>
      <form className="publication-card-form" onSubmit={(event) => void submit(event)}>
        <p className="publication-dialog-note">
          Обновятся только сведения о публикации. Версия работы, обложка и личный проект останутся
          прежними. Скрытая публикация останется скрытой.
        </p>
        <label>
          Название
          <input
            required
            maxLength={255}
            value={title}
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <div>
          <label htmlFor="properties-description">Описание</label>
          <ProjectArticleEditor value={description} onChange={setDescription} disabled={busy} />
        </div>
        <div>
          <label htmlFor="publication-tag-input">Теги</label>
          {tags.length > 0 && (
            <div className="publication-card-tags">
              {tags.map((tag) => (
                <button
                  type="button"
                  key={tag}
                  disabled={busy}
                  aria-label={`Убрать тег ${tag}`}
                  onClick={() => setTags(tags.filter((t) => t !== tag))}
                >
                  {tag} ×
                </button>
              ))}
            </div>
          )}
          <input
            id="publication-tag-input"
            disabled={busy}
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            aria-invalid={invalidTags}
            aria-describedby="publication-tags-note"
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                commitTags();
              }
            }}
            onBlur={commitTags}
            placeholder="Добавьте тег и нажмите Enter"
          />
          <small id="publication-tags-note" className={invalidTags ? 'publication-form-error' : ''}>
            До 10 тегов по 32 знака. Можно разделить запятыми.
          </small>
        </div>
        <div>
          <label>
            Лицензия
            <select
              value={license}
              disabled={busy || admin}
              onChange={(e) => setLicense(e.target.value)}
            >
              {PUBLIC_PROJECT_LICENSES.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <small>{admin ? 'Лицензию выбирает автор.' : licence?.hint}</small>
        </div>
        {admin && (
          <label>
            Причина изменения
            <textarea
              required
              maxLength={500}
              rows={2}
              value={reason}
              disabled={busy}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
        )}
        {stale ? (
          <div role="alert" className="publication-form-error">
            Публикация изменилась. Скопируйте нужные правки перед обновлением.
            {onReload && (
              <button type="button" disabled={busy} className="btn-secondary" onClick={onReload}>
                Обновить без сохранения
              </button>
            )}
          </div>
        ) : error ? (
          <p role="alert" className="publication-form-error">
            {error}
          </p>
        ) : null}
        <footer className="publication-dialog-actions">
          <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>
            Отмена
          </button>
          <button type="submit" className="btn-primary" disabled={disabled}>
            {busy ? 'Сохраняем…' : 'Сохранить карточку'}
          </button>
        </footer>
      </form>
    </PublicationDialog>
  );
}
