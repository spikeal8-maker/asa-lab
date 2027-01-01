import { useEffect, useState } from 'react';
import { call } from '../api-call';
import { desk } from '../learning/knowledge-desk';
import './knowledge-settings.css';

type Person = { id: string; name: string; username: string | null };
type Requirements = { requireSummary: boolean; requireCover: boolean };
interface Settings extends Requirements {
  articleThreshold: number;
  editors: Person[];
  candidates: Person[];
}

export function KnowledgeSettings({ back }: { back: () => void }) {
  const [settings, setSettings] = useState<Settings>(),
    [threshold, setThreshold] = useState(''),
    [changes, setChanges] = useState<Partial<Requirements>>({}),
    [term, setTerm] = useState(''),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    void desk<Settings>('settings').then((result) => {
      if (!active) return;
      setBusy(false);
      if (!result.ok) return setError(result.error.message);
      setSettings(result.data);
      setThreshold(String(result.data.articleThreshold));
    });
    return () => {
      active = false;
    };
  }, []);
  const requirements = {
    requireSummary: changes.requireSummary ?? settings?.requireSummary ?? false,
    requireCover: changes.requireCover ?? settings?.requireCover ?? false,
  };
  const changed =
    requirements.requireSummary !== !!settings?.requireSummary ||
    requirements.requireCover !== !!settings?.requireCover;
  async function perform(
    action: 'threshold' | 'requirements' | 'appoint' | 'revoke' | 'find',
    person?: Person,
  ) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    const result =
      action === 'find'
        ? await desk<Settings>('settings', { search: term.trim() })
        : await call<Settings>('/api/knowledge-desk/' + action, {
            method: 'POST',
            body: JSON.stringify(
              person
                ? { id: person.id }
                : action === 'requirements'
                  ? requirements
                  : { threshold: Number(threshold) },
            ),
          });
    setBusy(false);
    if (!result.ok) return setError(result.error.message);
    setSettings(result.data);
    if (action === 'threshold') {
      setThreshold(String(result.data.articleThreshold));
      setNotice('Порог публикации сохранён.');
    } else if (action === 'requirements') {
      setChanges({});
      setNotice('Требования к оформлению сохранены.');
    } else if (action === 'find')
      setNotice(result.data.candidates.length ? '' : 'Подходящих пользователей нет.');
    else {
      setTerm('');
      setNotice(action === 'appoint' ? 'Редактор назначен.' : 'Право писать новости отозвано.');
    }
  }
  function people(rows: Person[], action: 'appoint' | 'revoke') {
    return rows.map((p) => (
      <div className="kd-bar kd-person" key={p.id}>
        <span>
          {p.name} <small>{p.username ? '@' + p.username : p.id}</small>
        </span>
        <button type="button" disabled={busy} onClick={() => void perform(action, p)}>
          {action === 'appoint' ? 'Назначить' : 'Отозвать права'}
        </button>
      </div>
    ));
  }
  return (
    <section className="kd-settings">
      <div className="kd-bar kd-settings-head">
        <button type="button" onClick={back} disabled={busy}>
          ‹ К публикациям
        </button>
        <h2>Права публикации</h2>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!settings && busy && <p role="status">Загружаем настройки…</p>}
      {settings && (
        <div className="kd-rules">
          <section>
            <h3>Рейтинг для статей</h3>
            <form
              className="kd-bar"
              onSubmit={(e) => {
                e.preventDefault();
                void perform('threshold');
              }}
            >
              <label htmlFor="kd-rating">Минимальный общий рейтинг</label>
              <input
                id="kd-rating"
                type="number"
                required
                min={0}
                max={1000000}
                step={1}
                value={threshold}
                disabled={busy}
                onChange={(e) => {
                  setThreshold(e.target.value);
                  setNotice('');
                }}
              />
              <button
                className="kd-primary"
                disabled={busy || threshold === String(settings.articleThreshold)}
              >
                Сохранить порог
              </button>
            </form>
            <small>
              При нуле публиковать могут все с личным аккаунтом. Черновики доступны при любом
              рейтинге.
            </small>
          </section>
          <section>
            <h3 id="kd-requirements-title">Оформление статей и новостей</h3>
            <form
              className="kd-requirements"
              aria-labelledby="kd-requirements-title"
              onSubmit={(e) => {
                e.preventDefault();
                if (changed) void perform('requirements');
              }}
            >
              <label>
                <input
                  type="checkbox"
                  checked={requirements.requireSummary}
                  disabled={busy}
                  onChange={(e) => {
                    setChanges({ ...changes, requireSummary: e.target.checked });
                    setNotice('');
                  }}
                />
                Краткое описание обязательно
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={requirements.requireCover}
                  disabled={busy}
                  aria-describedby="kd-cover-rule"
                  onChange={(e) => {
                    setChanges({ ...changes, requireCover: e.target.checked });
                    setNotice('');
                  }}
                />
                Обложка обязательна
              </label>
              <small id="kd-cover-rule">
                Если автор не выбрал обложку, в ленте появится первое изображение из текста.
              </small>
              <div className="kd-bar">
                <button className="kd-primary" disabled={busy || !changed}>
                  Сохранить требования
                </button>
                <small>
                  Проверяем при публикации и обновлении материала в ленте. На черновики правила не
                  влияют.
                </small>
              </div>
            </form>
          </section>
          <section>
            <h3>Редакторы новостей</h3>
            <small>
              Редакторы пишут и публикуют свои новости. Чужими материалами управляет администратор.
            </small>
            <form
              className="kd-bar"
              onSubmit={(e) => {
                e.preventDefault();
                void perform('find');
              }}
            >
              <input
                type="search"
                aria-label="Найти редактора"
                placeholder="Имя, логин или ID аккаунта"
                value={term}
                maxLength={160}
                disabled={busy}
                onChange={(e) => {
                  setTerm(e.target.value);
                  setNotice('');
                  setSettings({ ...settings, candidates: [] });
                }}
              />
              <button disabled={busy || term.trim().length < 2}>Найти</button>
            </form>
            {people(settings.candidates, 'appoint')}
            <h4>Назначенные редакторы</h4>
            {!settings.editors.length && <p>Новости пишут только администраторы.</p>}
            {people(settings.editors, 'revoke')}
          </section>
        </div>
      )}
    </section>
  );
}
