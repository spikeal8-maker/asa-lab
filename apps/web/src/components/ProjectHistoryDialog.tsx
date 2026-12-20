import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type ProjectVersion } from '../api';
import { useSchoolTime } from './school-time';
import './version-history.css';

/**
 * Журнал версий, открытый с карточки работы.
 *
 * То же, что панель в редакторе, но добраться до него можно, не открывая саму
 * работу: «что я тут наделал на прошлой неделе» — вопрос, который задают с
 * полки проектов, а не изнутри модели.
 */
export function ProjectHistoryDialog({
  projectId,
  title,
  canSaveVersion = false,
  onRestored,
  onClose,
}: {
  readonly projectId: string;
  readonly title: string;
  readonly canSaveVersion?: boolean;
  readonly onRestored?: () => void;
  readonly onClose: () => void;
}): JSX.Element {
  const [items, setItems] = useState<readonly ProjectVersion[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const saving = useRef(false);
  const time = useSchoolTime();

  const reload = useCallback(async () => {
    const result = await api.listVersions(projectId);
    if (result.ok) {
      setItems(result.data.versions);
      setError(null);
      setUncertain(false);
    } else {
      setError('Не удалось проверить журнал. Обновите список версий.');
      setUncertain(true);
    }
  }, [projectId]);

  async function saveVersion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSaveVersion || saving.current || busy || uncertain || items === null) return;
    saving.current = true;
    setBusy('checkpoint');
    setError(null);
    setNotice(null);
    try {
      const result = await api.createCheckpoint(projectId, label.trim() || undefined);
      if (!result.ok) {
        if (result.status === 0 || result.status >= 500) {
          setUncertain(true);
          setError(
            'Сервер не подтвердил запись. Сначала обновите список и проверьте, появилась ли версия.',
          );
        } else setError(result.error.message || 'Не удалось сохранить версию.');
        return;
      }
      setItems([result.data.version, ...items]);
      setLabel('');
      setNotice('Версия сохранена в ASA Lab.');
    } catch {
      setUncertain(true);
      setError('Не удалось проверить запись. Обновите список версий.');
    } finally {
      saving.current = false;
      setBusy(null);
    }
  }

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" role="presentation">
      <div
        className={canSaveVersion ? 'modal cad-project-history' : 'modal'}
        role="dialog"
        aria-modal="true"
        aria-labelledby="history-title"
      >
        <h2 id="history-title">Журнал версий</h2>
        <p>«{title}»</p>

        {canSaveVersion ? (
          <form className="cad-version-form" onSubmit={(event) => void saveVersion(event)}>
            <p className="account-hint" id="cad-version-hint">
              Сохраним последнюю запись на сервере. Если модель открыта в другой вкладке, сначала
              сохраните её там.
            </p>
            <label htmlFor="cad-version-name">Название версии</label>
            <input
              id="cad-version-name"
              aria-describedby="cad-version-hint"
              value={label}
              placeholder="Например, до скругления"
              maxLength={255}
              disabled={busy !== null}
              onChange={(event) => setLabel(event.target.value)}
            />
            <button
              className="btn-primary"
              type="submit"
              disabled={busy !== null || uncertain || items === null}
            >
              {busy === 'checkpoint' ? 'Сохраняем…' : 'Сохранить версию'}
            </button>
          </form>
        ) : null}
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p className="notice-success" role="status">
            {notice}
          </p>
        ) : null}

        {uncertain ? (
          <button type="button" className="btn-secondary" onClick={() => void reload()}>
            Обновить список версий
          </button>
        ) : items === null ? (
          <p role="status">Загружаем…</p>
        ) : items.length === 0 ? (
          <p className="account-hint">
            {canSaveVersion
              ? 'Версий пока нет.'
              : 'Версий пока нет. Откройте работу и нажмите «Сохранить версию» перед тем, как пробовать что-то смелое.'}
          </p>
        ) : (
          <ul className="version-history-panel-list">
            {items.map((version, index) => (
              <li key={version.id}>
                <div className="version-history-copy">
                  <strong>
                    {version.label ?? `Версия ${version.versionNo}`}
                    {index === 0 ? <em>последняя</em> : null}
                  </strong>
                  <span>{time.dateTime(version.createdAt)}</span>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy(version.id);
                    setError(null);
                    setNotice(null);
                    const result = await api.restoreVersion(projectId, version.id);
                    setBusy(null);
                    if (!result.ok) {
                      setError(result.error.message || 'Не удалось вернуться к этой версии.');
                      return;
                    }
                    setItems(result.data.versions);
                    setNotice('Работа возвращена к этой версии.');
                    onRestored?.();
                  }}
                >
                  {busy === version.id ? 'Возвращаем…' : 'Вернуться'}
                </button>
              </li>
            ))}
          </ul>
        )}

        <p className="account-hint version-history-note">
          При возврате текущая работа сохранится отдельной версией.
        </p>

        <div className="modal-actions">
          <button type="button" className="btn-primary" onClick={onClose}>
            Готово
          </button>
        </div>
      </div>
    </div>
  );
}
