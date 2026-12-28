import { desk, states, type State } from '../learning/knowledge-desk';
import { useCallback, useEffect, useState, type JSX } from 'react';
import { api, VISIBILITY_OPTIONS, type ContentShare, type Visibility } from '../api';
import './share-dialog.css';

/**
 * Кому это видно.
 *
 * Один и тот же вопрос для задания и для курса, поэтому одно окно. Порядок по
 * возрастающей — только мне, названным коллегам, школе, всем — и каждый уровень
 * подписан тем, что он на самом деле значит: «школа» и «все» звучат похоже, а
 * разница между ними — выйдет ли работа за стены школы.
 *
 * Поимённый список появляется только на своём уровне: на остальных он ничего не
 * решает и только сбивает.
 */
export function ShareDialog({
  kind,
  subjectId,
  title,
  visibility,
  onClose,
  onChanged,
}: {
  readonly kind: 'assignment' | 'course';
  readonly subjectId: string;
  readonly title: string;
  readonly visibility: Visibility;
  readonly onClose: () => void;
  readonly onChanged: () => void;
}): JSX.Element {
  const [level, setLevel] = useState<Visibility>(visibility);
  const [open, setOpen] = useState<boolean>();
  const [published, setPublished] = useState(false);
  const [review, setReview] = useState<State | null>();
  useEffect(() => {
    if (kind !== 'course' || level !== 'public' || !published) return;
    let active = true;
    setReview(undefined);
    void desk<{ state: State | null }>('status', { id: subjectId }).then((result) => {
      if (active) setReview(result.ok ? result.data.state : null);
    });
    return () => {
      active = false;
    };
  }, [kind, level, subjectId, published]);
  const choices: Array<{ value: Visibility; label: string; hint: string; enrollment?: boolean }> =
    kind === 'course'
      ? [
          ...VISIBILITY_OPTIONS.filter((option) => option.value !== 'public'),
          {
            value: 'public',
            label: 'Всем · только просмотр',
            hint: 'Доступен просмотр. Записавшиеся продолжают обучение.',
            enrollment: false,
          },
          {
            value: 'public',
            label: 'Всем · бесплатная запись',
            hint: 'Можно записаться без класса и сохранять прогресс.',
            enrollment: true,
          },
        ]
      : [...VISIBILITY_OPTIONS];
  const [shares, setShares] = useState<ContentShare[] | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const result = await api.listShares(kind, subjectId);
    if (kind === 'course') {
      if (result.ok && typeof result.data.enrollmentOpen === 'boolean') {
        setOpen(result.data.enrollmentOpen);
        setPublished(result.data.published === true);
      } else {
        setError('Не удалось получить настройки записи. Откройте настройки заново.');
      }
    }
    setShares(result.ok ? result.data.items : []);
  }, [kind, subjectId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape' && !busy) onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  async function choose(next: Visibility, enrollment?: boolean): Promise<void> {
    setBusy(true);
    const result = await api.setVisibility(kind, subjectId, next, enrollment);
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message || 'Не удалось изменить доступ.');
      return;
    }
    setError(null);
    setLevel(next);
    if (enrollment !== undefined) setOpen(enrollment);
    onChanged();
  }

  async function invite(): Promise<void> {
    const address = email.trim();
    if (!address) return;
    setBusy(true);
    const result = await api.addShare(kind, subjectId, address);
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message || 'Не удалось открыть доступ.');
      return;
    }
    setError(null);
    setEmail('');
    await reload();
    // Открыть доступ поимённо и оставить уровень «только мне» — значит не
    // открыть его никому: подтягиваем уровень к тому, что человек сделал.
    if (level === 'private') await choose('teachers');
    onChanged();
  }

  return (
    <div className="modal-backdrop" role="presentation">
      <div className="modal share-dialog" role="dialog" aria-modal="true" aria-label="Кому видно">
        <h2>Кому видно</h2>
        <p>«{title}»</p>

        <div className="share-levels" role="radiogroup" aria-label="Уровень доступа">
          {choices.map((option) => {
            const checked =
              level === option.value &&
              (option.enrollment === undefined || open === option.enrollment);
            return (
              <button
                key={
                  option.enrollment === undefined
                    ? option.value
                    : 'public-' + String(option.enrollment)
                }
                type="button"
                role="radio"
                aria-checked={checked}
                className={checked ? 'is-active' : undefined}
                disabled={busy || (kind === 'course' && shares === null)}
                onClick={() => void choose(option.value, option.enrollment)}
              >
                <strong>{option.label}</strong>
                <small>{option.hint}</small>
              </button>
            );
          })}
        </div>

        {level === 'teachers' ? (
          <section className="share-people">
            <label htmlFor="share-email">Почта преподавателя</label>
            <div className="share-invite">
              <input
                id="share-email"
                type="email"
                value={email}
                disabled={busy}
                placeholder="kolleg@school.ru"
                onChange={(event) => setEmail(event.target.value)}
              />
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => void invite()}
              >
                Открыть доступ
              </button>
            </div>
            {shares === null ? (
              <p role="status">Загружаем…</p>
            ) : shares.length === 0 ? (
              <p className="account-hint">Пока никому не открыто.</p>
            ) : (
              <ul data-testid="share-list">
                {shares.map((share) => (
                  <li key={share.accountId}>
                    <span>
                      <strong>{share.displayName}</strong>
                      <small>{share.email}</small>
                    </span>
                    <button
                      type="button"
                      className="assignment-remove"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        await api.removeShare(kind, subjectId, share.accountId);
                        setBusy(false);
                        await reload();
                        onChanged();
                      }}
                    >
                      Убрать
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}

        {level === 'public' && kind === 'course' ? (
          <div className="share-public-note" role="status">
            {published && review === 'published' ? (
              <a
                href={'/#/knowledge/' + encodeURIComponent(subjectId)}
                target="_blank"
                rel="noopener noreferrer"
              >
                Открыть в «Знаниях» ↗
              </a>
            ) : (
              <strong>
                {!published
                  ? 'Сначала опубликуйте версию курса.'
                  : review === undefined
                    ? 'Проверяем статус…'
                    : review
                      ? states[review] +
                        ' · Решения администратора доступны в «Знаниях» во вкладке «Уведомления».'
                      : 'Не удалось проверить статус публикации.'}
              </strong>
            )}
            <div>
              Для снятия публикации откройте «Знания» → «Мои публикации». Чтобы закрыть и доступ из
              библиотеки, выберите «Только мне».
            </div>
          </div>
        ) : level === 'public' ? (
          <p className="share-public-note">
            Работа попадёт в общий каталог. Любой преподаватель сможет посмотреть её и забрать себе
            копию — ваша останется вашей, и правки автора чужие уроки не тронут.
          </p>
        ) : null}

        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="modal-actions">
          <button type="button" className="btn-primary" disabled={busy} onClick={onClose}>
            Готово
          </button>
        </div>
      </div>
    </div>
  );
}
