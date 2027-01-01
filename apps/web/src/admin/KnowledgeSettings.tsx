import { useEffect, useState } from 'react';
import { call } from '../api-call';
import { desk } from '../learning/knowledge-desk';

type Person = { id: string; name: string; username: string | null };
interface Settings {
  articleThreshold: number;
  editors: Person[];
  candidates: Person[];
}

export function KnowledgeSettings({ back }: { back: () => void }) {
  const [settings, setSettings] = useState<Settings>(),
    [threshold, setThreshold] = useState(''),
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
  async function perform(action: 'threshold' | 'appoint' | 'revoke' | 'find', person?: Person) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    const result =
      action === 'find'
        ? await desk<Settings>('settings', { search: term.trim() })
        : await call<Settings>('/api/knowledge-desk/' + action, {
            method: 'POST',
            body: JSON.stringify(person ? { id: person.id } : { threshold: Number(threshold) }),
          });
    setBusy(false);
    if (!result.ok) return setError(result.error.message);
    setSettings(result.data);
    if (action === 'threshold') {
      setThreshold(String(result.data.articleThreshold));
      setNotice('Порог публикации сохранён.');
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
      <div className="kd-bar">
        <button type="button" onClick={back} disabled={busy}>
          ‹ К публикациям
        </button>
        <h2>Права публикации</h2>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!settings && busy && <p role="status">Загружаем настройки…</p>}
      {settings && (
        <>
          <h3>Статьи</h3>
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
              onChange={(e) => setThreshold(e.target.value)}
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
          <h3>Редакторы новостей</h3>
          <p>
            Редактор может создавать и публиковать свои новости. Управлять чужими материалами может
            только администратор.
          </p>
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
        </>
      )}
    </section>
  );
}
