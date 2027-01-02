import { useRef, useState } from 'react';
import { newClientId } from '../client-id';
import { PortalLink } from '../components/PortalLink';
import { kinds } from './knowledge-desk';
import {
  useCommunity,
  type Comment,
  type Reports,
  type Discussion,
  type Change,
} from './knowledge-discussion-api';
import './knowledge-discussion.css';

const paths = {
  like: 'M12 21 3.6 12.5C-2 6.7 5.4 0 11 5.6l1 1 1-1C18.6 0 26 6.7 20.4 12.5Z',
  comment: 'M8 18 3 21V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3ZM8 9h8M8 13h5',
  send: 'M3 3 22 12 3 21l3-9ZM6 12h16',
  delete: 'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7',
  report: 'M5 21V4c6-4 9 4 15 0v10c-6 4-9-4-15 0',
  edit: 'M4 20l1-5L17 3l4 4L9 19ZM14 6l4 4',
  dismiss: 'm4 12 5 5L20 6',
};
function Icon({ name, filled = false }: { name: keyof typeof paths; filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
const time = new Intl.DateTimeFormat('ru', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

type Feed = ReturnType<typeof useCommunity<Discussion | Reports>>;
function Issue({ feed, at }: { feed: Feed; at: string }) {
  const { problem, load, busy } = feed;
  if (!problem || problem.at !== at) return null;
  // A publication can disappear between pages. Only transient failures
  // should retry the previous cursor.
  const staleCursor = at === 'load' && problem.status === 400 && !!feed.page?.nextBefore;
  return (
    <div className="kdc-error" role="alert">
      {staleCursor ? 'Список изменился. Загрузите его заново.' : problem.text}
      {(at === 'load' || [403, 404, 409].includes(problem.status)) && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void load(at === 'load' && !staleCursor ? feed.page?.nextBefore : undefined)
          }
        >
          {at === 'load' ? 'Повторить' : 'Обновить обсуждение'}
        </button>
      )}
    </div>
  );
}

function Write({
  label,
  submit,
  initial = '',
  limit = 2000,
  busy,
  cancel,
  save,
}: {
  label: string;
  submit: string;
  initial?: string;
  limit?: number;
  busy: boolean;
  cancel?: () => void;
  save: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState(initial);
  const value = text.trim();
  const disabled = busy || !value || value === initial.trim();
  return (
    <form
      className="kdc-write"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!disabled && (await save(value))) setText('');
      }}
    >
      <textarea
        aria-label={label}
        placeholder={label}
        autoFocus={!!cancel}
        rows={cancel ? 3 : 2}
        value={text}
        readOnly={busy}
        maxLength={limit}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.form?.requestSubmit();
          if (e.key === 'Escape' && !busy) cancel?.();
        }}
      />
      <div className="kdc-submit">
        {text.length >= limit - 150 && (
          <small>
            {text.length} / {limit}
          </small>
        )}
        {cancel && (
          <button type="button" disabled={busy} onClick={cancel}>
            Отмена
          </button>
        )}
        <button
          className="kdc-primary"
          type="submit"
          disabled={disabled}
          aria-label={submit}
          title={submit}
        >
          <Icon name="send" />
          {cancel && <span>{submit}</span>}
        </button>
      </div>
    </form>
  );
}

const labels = {
  edit: 'Изменить',
  report: 'Пожаловаться',
  delete: 'Удалить',
  dismiss: 'Отклонить жалобы',
};
type Action = keyof typeof labels;
function Message({ row, feed, edition }: { row: Comment; feed: Feed; edition: string }) {
  const { page, send, setPage, busy } = feed;
  const queue = page && !('canComment' in page);
  const [selected, choose] = useState<Action>();
  if (!page) return null;
  const author = row.authorName || 'Участник';
  const target = { commentId: row.id, revision: row.revision };
  const actions: Action[] = [];
  if (queue) actions.push('dismiss');
  else if (row.mine && 'canComment' in page && page.canComment) actions.push('edit');
  else if (!row.mine && row.canReport && !row.reported) actions.push('report');
  if (row.canDelete) actions.push('delete');
  const action = selected && actions.includes(selected) ? selected : undefined;

  async function apply(input: Change) {
    const result = await send(edition, input);
    if (!result) return false;
    choose(undefined);
    if (input.action === 'edit' || input.action === 'report') {
      const item = result.item;
      if (!item) await feed.load();
      else
        setPage((old) =>
          old && 'canComment' in old
            ? {
                ...old,
                items: old.items.map((entry) => (entry.id === row.id ? item : entry)),
              }
            : old,
        );
    } else {
      setPage((old) =>
        !old
          ? old
          : 'canComment' in old
            ? {
                ...old,
                commentCount: result.commentCount,
                items: old.items.filter((entry) => entry.id !== row.id),
              }
            : { ...old, items: old.items.filter((entry) => entry.id !== row.id) },
      );
    }
    return true;
  }
  return (
    <>
      <div className="kdc-by">
        <span className="kdc-initial" aria-hidden="true">
          {Array.from(author)[0]?.toLocaleUpperCase('ru')}
        </span>
        <bdi>{author}</bdi>
        {row.mine && <span>Вы</span>}
        <time dateTime={row.date}>{time.format(new Date(row.date))}</time>
        {row.edited && <span>изменено</span>}
      </div>
      {action !== 'edit' && (
        <p className="kdc-text" dir="auto">
          {row.body}
        </p>
      )}
      {action === 'edit' || action === 'report' ? (
        <Write
          label={action === 'edit' ? 'Изменить комментарий' : 'Что нужно проверить?'}
          submit={action === 'edit' ? 'Сохранить' : 'Отправить жалобу'}
          initial={action === 'edit' ? row.body : ''}
          busy={busy}
          limit={action === 'edit' ? 2000 : 500}
          cancel={() => choose(undefined)}
          save={(value) =>
            apply(
              action === 'edit'
                ? { ...target, action, body: value }
                : { ...target, action, reason: value },
            )
          }
        />
      ) : action ? (
        <div className="kdc-actions">
          <span>
            {action === 'delete'
              ? 'Удалить комментарий?'
              : 'Оставить комментарий и закрыть жалобы?'}
          </span>
          <button type="button" disabled={busy} onClick={() => choose(undefined)}>
            Отмена
          </button>
          <button
            type="button"
            className={action === 'delete' ? 'kdc-danger' : 'kdc-primary'}
            disabled={busy}
            onClick={() => void apply({ ...target, action })}
          >
            {labels[action]}
          </button>
        </div>
      ) : (
        <div className="kdc-actions">
          {actions.map((kind) => (
            <button type="button" key={kind} disabled={busy} onClick={() => choose(kind)}>
              <Icon name={kind} /> {labels[kind]}
            </button>
          ))}
          {!queue && row.reported ? <span role="status">Жалоба отправлена.</span> : null}
        </div>
      )}
      <Issue at={row.id} feed={feed} />
    </>
  );
}

function Responses({ id, feed, page }: { id: string; feed: Feed; page: Discussion }) {
  const { busy, send, setPage } = feed;
  const intent = useRef<{ body: string; mutationId: string }>();
  const [notice, setNotice] = useState('');
  async function add(body: string) {
    // Reuse the mutation key if the server saved the comment but its reply
    // never arrived. A new message always gets a new key.
    if (intent.current?.body !== body) intent.current = { body, mutationId: newClientId() };
    const result = await send(id, { action: 'add', ...intent.current });
    if (!result) return false;
    intent.current = undefined;
    setNotice('Комментарий добавлен.');
    const item = result.item;
    if (!item) await feed.load();
    else
      setPage({
        ...page,
        commentCount: result.commentCount,
        items: [item, ...page.items.filter((entry) => entry.id !== item.id)],
      });
    return true;
  }
  async function like() {
    const result = await send(id, { action: 'like', liked: !page.liked });
    if (result)
      setPage({
        ...page,
        liked: result.liked,
        likeCount: result.likeCount,
        canLike: result.canLike,
      });
  }
  return (
    <>
      <div className="kdc-top">
        <h2>
          <Icon name="comment" /> Комментарии <span>{page.commentCount}</span>
        </h2>
        <button
          type="button"
          className="kdc-like"
          aria-label="Нравится"
          title={
            page.liked
              ? 'Убрать отметку'
              : page.canLike
                ? 'Нравится'
                : 'Свою публикацию оценить нельзя'
          }
          aria-pressed={page.liked}
          disabled={busy || !page.canLike}
          onClick={() => void like()}
        >
          <Icon name="like" filled={page.liked} /> {page.likeCount}
        </button>
      </div>
      <Issue at="like" feed={feed} />
      {page.canComment ? (
        <Write label="Новый комментарий" submit="Отправить комментарий" busy={busy} save={add} />
      ) : (
        <p className="kdc-muted">Настройки доступа разрешают только чтение комментариев.</p>
      )}
      <Issue at="add" feed={feed} />
      <span role="status" className="kdc-live">
        {notice}
      </span>
      {page.items.length > 0 && (
        <ol>
          {page.items.map((row) => (
            <li key={row.id + '-' + row.revision}>
              <Message edition={id} row={row} feed={feed} />
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

function Moderation({ feed, page }: { feed: Feed; page: Reports }) {
  return (
    <>
      <h2>Жалобы на комментарии</h2>
      {page.items.length === 0 && !page.nextBefore && <p role="status">Открытых жалоб нет.</p>}
      <ol>
        {page.items.map((row) => (
          <li key={row.id + '-' + row.revision}>
            <PortalLink
              href={'/#/knowledge/' + (row.kind === 'course' ? '' : 'post-') + row.editionId}
            >
              {kinds[row.kind]} · {row.title || 'Без названия'}
            </PortalLink>
            <div className="kdc-reasons">
              <strong>Жалобы · {row.reportCount}</strong>
              {row.reportCount > row.reasons.length && (
                <span> · показаны последние {row.reasons.length}</span>
              )}
              {row.reasons.map((reason, i) => (
                <p key={i} dir="auto">
                  {reason}
                </p>
              ))}
            </div>
            <Message edition={row.editionId} row={row} feed={feed} />
          </li>
        ))}
      </ol>
    </>
  );
}

function Community({ id }: { id: string }) {
  const feed = useCommunity<Discussion | Reports>(id);
  const { page, retired, load, busy } = feed;
  const reports = id === 'reports';
  return (
    <section
      className={'kdc' + (reports ? ' kdc-reports' : '')}
      aria-label={reports ? 'Модерация комментариев' : 'Обсуждение публикации'}
    >
      {retired ? (
        <p role="alert">Аккаунт изменился. Откройте страницу заново.</p>
      ) : (
        <>
          {page ? (
            'canComment' in page ? (
              <Responses id={id} feed={feed} page={page} />
            ) : (
              <Moderation page={page} feed={feed} />
            )
          ) : (
            busy && <p role="status">Загружаем {reports ? 'жалобы' : 'комментарии'}…</p>
          )}
          <Issue at="load" feed={feed} />
          {page?.nextBefore && feed.problem?.at !== 'load' && (
            <button
              type="button"
              className="kdc-more"
              disabled={busy}
              onClick={() => void load(page.nextBefore)}
            >
              {reports ? 'Ещё жалобы' : 'Ещё комментарии'}
            </button>
          )}
        </>
      )}
    </section>
  );
}

export function KnowledgeDiscussion({ id }: { id: string }) {
  return <Community key={id} id={id} />;
}

export function KnowledgeDiscussionReports() {
  return <Community id="reports" />;
}
