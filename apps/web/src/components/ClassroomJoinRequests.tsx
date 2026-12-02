import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from '../api';
import { useLearningDestination } from '../learning/use-learning-destination';

type Props = { classroomId?: string; onChanged?: () => void; expanded?: boolean };
type JoinRequest = {
  id: string;
  classroom_id: string;
  classroom_title: string;
  display_label: string;
  status: 'pending' | 'approved' | 'rejected';
  reason: string | null;
};

export function ClassroomJoinRequests(props: Props) {
  return <JoinRequests key={props.classroomId ?? 'own-requests'} {...props} />;
}

function JoinRequests({ classroomId, onChanged, expanded = false }: Props) {
  const destination = useLearningDestination();
  const formId = useId();
  const [items, setItems] = useState<JoinRequest[]>([]);
  const [transfers, setTransfers] = useState<
    Array<{ id: string; displayLabel: string; sourceClassroomTitle: string }>
  >([]);
  const [transferError, setTransferError] = useState('');
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const alive = useRef(false);
  const generation = useRef(0);
  const targetPresent = items.some((item) => item.id === destination.joinRequest);
  useEffect(() => {
    if (targetPresent) document.getElementById(`join-request-${destination.joinRequest}`)?.focus();
  }, [targetPresent, destination.joinRequest]);
  const load = useCallback(async () => {
    const token = ++generation.current;
    try {
      const [result, incoming] = await Promise.all([
        api.classroomJoinRequests(classroomId),
        classroomId ? api.classroomTransfers(classroomId).catch(() => null) : null,
      ]);
      if (!alive.current || token !== generation.current) return;
      if (classroomId) {
        setTransfers(incoming?.ok ? incoming.data.items : []);
        setTransferError(incoming?.ok ? '' : 'Не удалось загрузить заявки на перевод.');
      }
      if (result.ok) {
        setItems(result.data.items);
        setError(null);
      } else {
        if ([401, 403, 404].includes(result.status)) {
          setItems([]);
          setReplies({});
        }
        setError(result.error.message);
      }
    } catch {
      if (alive.current && token === generation.current)
        setError('Не удалось загрузить заявки. Повторите попытку.');
    } finally {
      if (alive.current && token === generation.current) setLoading(false);
    }
  }, [classroomId]);
  useEffect(() => {
    alive.current = true;
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    return () => {
      alive.current = false;
      generation.current++;
      window.clearInterval(timer);
    };
  }, [load]);
  async function decide(item: JoinRequest, decision: 'approved' | 'rejected') {
    if (!classroomId || busy) return;
    const reason = (replies[item.id] ?? '').trim();
    if (reason.length > 500) {
      setError('Ответ: не более 500 символов.');
      return;
    }
    setBusy(item.id);
    setError(null);
    try {
      const result = await api.decideClassroomJoin(classroomId, item.id, decision, reason);
      if (!alive.current) return;
      if (!result.ok) {
        if ([401, 403, 404].includes(result.status)) {
          setItems([]);
          setReplies({});
        }
        setError(result.error.message);
        return;
      }
      setReplies((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
      await load();
      if (alive.current) onChanged?.();
    } catch {
      if (alive.current)
        setError('Решение не подтверждено. Ответ сохранён в форме; повторите попытку.');
    } finally {
      if (alive.current) setBusy(null);
    }
  }
  async function decideTransfer(requestId: string, decision: 'approved' | 'rejected') {
    if (!classroomId || busy) return;
    setBusy(requestId);
    setTransferError('');
    try {
      const result = await api.decideClassroomTransfer(classroomId, requestId, decision);
      if (!alive.current) return;
      if (!result.ok) {
        setTransferError(result.error.message);
        return;
      }
      await load();
      if (alive.current) onChanged?.();
    } catch {
      if (alive.current) setTransferError('Не удалось подтвердить решение. Обновите заявки.');
    } finally {
      if (alive.current) setBusy(null);
    }
  }
  const heading = (
    <>
      {classroomId ? 'Заявки в класс' : 'Мои заявки в классы'} ·{' '}
      {items.filter((item) => item.status === 'pending').length + transfers.length}
    </>
  );
  const content = (
    <>
      {!expanded ? (
        <button
          type="button"
          className="btn-secondary"
          disabled={busy !== null}
          onClick={() => void load()}
        >
          Обновить заявки
        </button>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {loading ? <p role="status">Загружаем заявки…</p> : null}
      {transferError && <p role="alert">{transferError}</p>}
      {!loading && items.length === 0 && transfers.length === 0 && !transferError && !error ? (
        <p>Заявок пока нет.</p>
      ) : null}
      <ul>
        {transfers.map((transfer) => (
          <li key={transfer.id}>
            <div className="classroom-request-summary">
              <strong>{transfer.displayLabel}</strong>
              <span>Перевод из класса «{transfer.sourceClassroomTitle}»</span>
            </div>
            <div className="classroom-request-actions">
              <span>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy !== null}
                  onClick={() => void decideTransfer(transfer.id, 'approved')}
                >
                  Принять ученика
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy !== null}
                  onClick={() => void decideTransfer(transfer.id, 'rejected')}
                >
                  Отклонить перевод
                </button>
              </span>
            </div>
          </li>
        ))}
        {items.map((item) => (
          <li
            key={item.id}
            id={`join-request-${item.id}`}
            tabIndex={-1}
            data-request-status={item.status}
            aria-current={item.id === destination.joinRequest ? 'true' : undefined}
          >
            <div className="classroom-request-summary">
              <strong>{classroomId ? item.display_label : item.classroom_title}</strong>
              {classroomId && <span>Вступление</span>}
              <span>
                {item.status === 'pending'
                  ? 'Ждёт подтверждения'
                  : item.status === 'approved'
                    ? 'Принята'
                    : 'Отклонена'}
              </span>
            </div>
            {classroomId && item.status === 'pending' ? (
              <div className="classroom-request-actions">
                <label htmlFor={`${formId}-${item.id}`}>Ответ ученику (необязательно)</label>
                <input
                  id={`${formId}-${item.id}`}
                  type="text"
                  maxLength={500}
                  disabled={busy !== null}
                  value={replies[item.id] ?? ''}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setReplies((current) => ({ ...current, [item.id]: value }));
                  }}
                />
                <span>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy !== null}
                    onClick={() => void decide(item, 'approved')}
                  >
                    Принять заявку
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy !== null}
                    onClick={() => void decide(item, 'rejected')}
                  >
                    Отклонить
                  </button>
                </span>
              </div>
            ) : null}
            {item.reason ? <p>{item.reason}</p> : null}
          </li>
        ))}
      </ul>
    </>
  );
  return expanded ? (
    <section className="learning-join-requests" aria-label="Заявки в класс">
      <div className="classroom-request-heading">
        <h2>{heading}</h2>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy !== null}
          onClick={() => void load()}
        >
          Обновить заявки
        </button>
      </div>
      {content}
    </section>
  ) : (
    <details
      className="learning-join-requests"
      open={items.some((item) => item.status === 'pending')}
    >
      <summary>{heading}</summary>
      {content}
    </details>
  );
}
