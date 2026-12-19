import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { call } from '../api-call';
import { newClientId } from '../client-id';
import {
  type Pending,
  claimPending,
  dismissPending,
  readPending,
  stagePrompt,
  transferTrack,
} from './guestTransfer';
import './GuestResume.css';

interface Props {
  accountId: string;
  onOpenProject: (id: string) => void;
  onOpenAI: () => void;
}

export default function GuestResume({ accountId, onOpenProject, onOpenAI }: Props) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const active = useRef(false);
  const locked = useRef(false);
  useEffect(() => {
    active.current = true;
    try {
      setPending(claimPending(window.sessionStorage, accountId));
    } catch {
      setPending(null);
    }
    return () => {
      active.current = false;
    };
  }, [accountId]);

  if (!pending) return null;
  const { draft, prompt } = pending;
  const track = !prompt && draft?.id === 'track';
  const assertActive = () => {
    if (!active.current) throw new Error('Перенос остановлен.');
  };

  const confirm = async () => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setProblem('');
    try {
      const store = window.sessionStorage;
      const prepared =
        track && draft ? (await import('./robotProject')).prepareTrack(draft.values) : null;
      assertActive();
      const session = await api.me();
      assertActive();
      if (!session.ok || !session.data.authenticated || session.data.account.id !== accountId)
        throw new Error('Аккаунт изменился. Войдите снова.');
      if (prompt) {
        const scopes = await call<{ personal: boolean }>('/api/ai/scopes');
        assertActive();
        if (!scopes.ok) throw new Error(scopes.error.message);
        if (!scopes.data.personal) throw new Error('Для этого аккаунта личный чат недоступен.');
        if (readPending(store)?.raw !== pending.raw) throw new Error('Обновите страницу.');
        stagePrompt(accountId, pending);
        onOpenAI();
      } else if (prepared) {
        const modules = await api.listProjectModules();
        assertActive();
        if (!modules.ok) throw new Error(modules.error.message);
        if (
          !modules.data.items.some(
            (item) =>
              item.moduleKey === 'robotics' && item.availability === 'active' && item.creatable,
          )
        )
          throw new Error('Для этого аккаунта создание проектов робототехники недоступно.');
        const id = await transferTrack({
          store,
          item: pending,
          owner: accountId,
          api,
          newId: newClientId,
          assertActive,
          ...prepared,
        });
        if (active.current) onOpenProject(id);
      }
    } catch (error) {
      if (active.current) setProblem(error instanceof Error ? error.message : 'Повторите попытку.');
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  };

  return (
    <aside className="portal-content asa-guest-resume" aria-labelledby="asa-guest-title">
      <div>
        <h2 id="asa-guest-title">{prompt ? 'Продолжить в личном ИИ-чате?' : draft?.title}</h2>
        {prompt ? (
          <>
            <p className="asa-guest-quote">{prompt}</p>
            <p>Текст появится в поле ввода. Вы сможете изменить его перед отправкой.</p>
          </>
        ) : track ? (
          <p>
            Перенесём поле и команды в новый личный проект Studio на Python. У шасси TT колёса 65
            мм. Проверьте скорость, повороты и датчик на пробном запуске.
          </p>
        ) : (
          <p>Черновик остался в этом браузере. Продолжите работу в гостевой мастерской.</p>
        )}
        {problem && <p role="alert">{problem} Исходный черновик остался в браузере.</p>}
        {busy && <p role="status">{prompt ? 'Проверяем доступ к чату…' : 'Переносим маршрут…'}</p>}
      </div>
      <div className="asa-guest-actions">
        {(track || prompt) && (
          <button className="asa-guest-primary" type="button" disabled={busy} onClick={confirm}>
            {prompt ? 'Вставить в чат' : 'Создать проект TT'}
          </button>
        )}
        {draft && !busy && (
          <a
            className={track || prompt ? '' : 'asa-guest-primary'}
            href="/guest-lab/index.html#resume"
          >
            Открыть в мастерской
          </a>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            try {
              dismissPending(window.sessionStorage, pending);
            } catch {
              // Storage may have been disabled since the page was opened.
            }
            setPending(null);
          }}
        >
          Закрыть
        </button>
      </div>
    </aside>
  );
}
