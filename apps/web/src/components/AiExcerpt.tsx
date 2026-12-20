import { AiPracticeReview } from './AiPracticeReview';
import { useEffect, useMemo, useRef, useState } from 'react';
import { call } from '../api-call';
import { createAiScopeCall } from '../ai/ai-scope-api';
import { useAiThreadHistory } from '../ai/use-ai-thread-history';
import './essay-tools.css';

interface Scopes {
  personal: boolean;
  items: { seatId: string; classroomTitle: string; displayName: string }[];
}

interface ChatText {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

interface Page {
  items: ChatText[];
  nextCursor?: { at: string; id: string } | null;
}

interface Props {
  readonly answer: string;
  readonly onChange: (next: string) => void;
  readonly disabled: boolean;
}

function ThreadExcerpt({
  owner,
  answer,
  onChange,
  disabled,
  onClose,
}: Props & {
  readonly owner: string;
  readonly onClose: () => void;
}) {
  const scoped = useMemo(
    () => createAiScopeCall(owner === 'personal' ? undefined : owner),
    [owner],
  );
  const history = useAiThreadHistory(scoped);
  const [thread, setThread] = useState('');
  const [page, setPage] = useState<Page | null>(null);
  const [messageId, setMessageId] = useState('');
  const [fragment, setFragment] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const visible = page?.items.filter(
    (item) => item.content?.trim() && ['user', 'assistant'].includes(item.role),
  );
  const message = visible?.find((item) => item.id === messageId);
  const excerpt = (message?.role === 'user' ? 'Мой запрос' : 'Ответ ИИ') + '\n' + fragment;
  const next = (answer ? answer + '\n\n' : '') + excerpt;
  useEffect(() => () => request.current?.abort(), []);
  async function load(id: string, more = false) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(!!id);
    setThread(id);
    setError('');
    if (!more) {
      setPage(null);
      setFragment('');
      setMessageId('');
    }
    if (!id) return;
    const cursor = more ? page?.nextCursor : undefined;
    const query = cursor
      ? '?' + new URLSearchParams({ beforeAt: cursor.at, beforeId: cursor.id }).toString()
      : '';
    const result = await scoped<Page>(
      '/api/ai/threads/' + encodeURIComponent(id) + '/messages' + query,
      { signal: controller.signal },
    );
    if (controller.signal.aborted) return;
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message || 'Не удалось загрузить диалог.');
      return;
    }
    setPage({
      ...result.data,
      items: more && page ? [...result.data.items, ...page.items] : result.data.items,
    });
  }
  return (
    <>
      <label>
        Диалог
        <select value={thread} onChange={(event) => void load(event.target.value)}>
          <option value="">Выберите диалог</option>
          {history.threads.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
        </select>
      </label>
      {history.loading && <p role="status">Загружаем диалоги…</p>}
      {history.nextCursor && (
        <button
          type="button"
          className="btn-secondary"
          disabled={history.loadingMore}
          onClick={() => void history.loadMore()}
        >
          Больше диалогов
        </button>
      )}
      {history.error && (
        <p role="alert">
          {history.error}{' '}
          <button type="button" onClick={() => void history.refresh()}>
            Повторить
          </button>
        </p>
      )}
      {!history.loading && !history.error && !history.threads.length && (
        <p>В этом чате пока нет диалогов.</p>
      )}
      {busy && <p role="status">Загружаем сообщения…</p>}
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => void load(thread, !!page)}>
            Повторить
          </button>
        </p>
      )}
      {page && (
        <label>
          Сообщение
          <select
            value={messageId}
            onChange={(event) => {
              setFragment('');
              setMessageId(event.target.value);
            }}
          >
            <option value="">Выберите сообщение</option>
            {visible?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.role === 'user' ? 'Я' : 'ИИ'} · {item.content.slice(0, 80)}
              </option>
            ))}
          </select>
        </label>
      )}
      {page?.nextCursor && (
        <button
          type="button"
          className="btn-secondary"
          disabled={busy}
          onClick={() => void load(thread, true)}
        >
          Ранее в диалоге
        </button>
      )}
      {message && (
        <>
          <label>
            Выделите нужный текст
            <textarea
              readOnly
              rows={7}
              value={message.content}
              onSelect={(event) => {
                const { selectionStart, selectionEnd } = event.currentTarget;
                setFragment(message.content.slice(selectionStart, selectionEnd));
              }}
            />
          </label>
          {fragment.trim() && (
            <div className="essay-ai-selection">
              <strong>В ответ попадёт этот фрагмент</strong>
              <p>{excerpt}</p>
              {next.length > 40000 && (
                <p role="alert">Сократите выделение. В ответе допускается до 40 000 символов.</p>
              )}
            </div>
          )}
          <button
            type="button"
            className="btn-secondary"
            disabled={disabled || !fragment.trim() || next.length > 40000}
            onClick={() => {
              onChange(next);
              onClose();
            }}
          >
            Вставить выделенное
          </button>
        </>
      )}
    </>
  );
}

function SelectExcerpt(props: Props & { readonly onClose: () => void }) {
  const [scopes, setScopes] = useState<Scopes | null>(null);
  const [owner, setOwner] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void call<Scopes>('/api/ai/scopes', { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      if (!result.ok) setError(result.error.message || 'Чат сейчас недоступен.');
      else setScopes(result.data);
    });
    return () => controller.abort();
  }, []);
  if (error) return <p role="alert">{error}</p>;
  if (!scopes) return <p role="status">Проверяем доступ к чату…</p>;
  if (!scopes.personal && !scopes.items.length)
    return <p>Чат недоступен. Можно подготовить ответ самостоятельно.</p>;
  return (
    <fieldset className="essay-ai-fields" disabled={props.disabled}>
      <label>
        Контекст чата
        <select value={owner} onChange={(event) => setOwner(event.target.value)}>
          <option value="">Выберите чат</option>
          {scopes.personal && <option value="personal">Личный чат</option>}
          {scopes.items.map((item) => (
            <option key={item.seatId} value={item.seatId}>
              {item.classroomTitle} · {item.displayName}
            </option>
          ))}
        </select>
      </label>
      {owner && <ThreadExcerpt {...props} key={owner} owner={owner} />}
    </fieldset>
  );
}

/** No private chat history is fetched until the learner opts in. The only
 * output is an explicitly selected, previewed fragment of plain text. */
export function AiExcerpt(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <section className="essay-ai" aria-label="Работа с ИИ">
      <div className="essay-tools-row">
        <a target="_blank" rel="noopener noreferrer" href="/#/ai">
          Открыть ИИ-чат
        </a>
        <button
          type="button"
          className="btn-secondary"
          aria-expanded={open}
          disabled={props.disabled}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Закрыть выбор' : 'Выбрать фрагмент диалога'}
        </button>
      </div>
      <p>
        Преподаватель увидит только то, что вы сдадите в ответе. Уберите личные данные перед
        отправкой.
      </p>
      <AiPracticeReview author text={props.answer} />
      {open && <SelectExcerpt {...props} onClose={() => setOpen(false)} />}
    </section>
  );
}
