import { useEffect, useState } from 'react';
import { CircuitSymbol } from '../electronics/circuit-symbols';
import { PortalLink } from '../components/PortalLink';
import {
  command,
  dateLabel,
  decisions,
  desk,
  kinds,
  type Card,
  type Notice,
  type Post,
} from './knowledge-desk';
import './knowledge-desk.css';

function Lamp() {
  const [closed, setClosed] = useState(false);
  return (
    <figure className="kd-lamp">
      <svg
        viewBox="0 0 360 152"
        role="img"
        aria-label="Последовательная цепь из батареи, выключателя, резистора и светодиода"
      >
        <g
          stroke={closed ? '#086457' : '#193857'}
          fill="none"
          strokeWidth="2"
          strokeLinejoin="round"
        >
          <path d="M37 52V42H72M132 42H180M240 42H309V52M309 112V132H37V112" />
          <g transform="translate(37 82) rotate(90)">
            <CircuitSymbol kind="GB" closed={false} />
          </g>
          <g transform="translate(102 42)">
            <CircuitSymbol kind="SA" closed={closed} />
          </g>
          <g transform="translate(210 42)">
            <CircuitSymbol kind="R" closed={false} />
          </g>
          <g transform="translate(309 82) rotate(90)">
            {closed && <circle r="19" fill="#ffb5a8" stroke="#e64327" />}
            <CircuitSymbol kind="HL" closed={false} />
          </g>
        </g>
        <g fontSize="13" fontWeight="600" fill="#193857" textAnchor="middle">
          <text x="102" y="19">
            SA1
          </text>
          <text x="210" y="19">
            R1
          </text>
          <text x="210" y="68">
            330 Ом
          </text>
          <text x="79" y="81">
            GB1
          </text>
          <text x="79" y="98">
            3 В
          </text>
          <text x="269" y="87">
            HL1
          </text>
        </g>
      </svg>
      <figcaption>
        <button type="button" onClick={() => setClosed(!closed)}>
          {closed ? 'Разомкнуть' : 'Замкнуть'} SA1
        </button>
        <span aria-live="polite">
          {closed ? 'Цепь замкнута. HL1 светится.' : 'Между контактами разрыв. Тока нет.'}
        </span>
      </figcaption>
    </figure>
  );
}
function cell(value: string) {
  const code = /^(GB|R|C|VD|HL|SA|SB|G|M|BQ)\d+$/.exec(value);
  return code ? (
    <span className="kd-symbol">
      <svg
        aria-hidden="true"
        viewBox="-35 -26 70 52"
        stroke="currentColor"
        fill="none"
        strokeWidth="2"
      >
        <CircuitSymbol kind={code[1]!} closed={false} />
      </svg>
      {value}
    </span>
  ) : (
    value
  );
}
// Only literal text, fixed native symbols, headings, tables and HTTPS references.
// No HTML, arbitrary embeds, styles or remote images.
export function ArticleBody({ body }: { body: string }) {
  const lines = body.split(/\r?\n/);
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    const link = /^\[([^\]]{1,160})\]\((https:\/\/[^\s()]+)\)$/.exec(line);
    if (line === '[[lamp]]') blocks.push(<Lamp key={i} />);
    else if (line.startsWith('## ')) blocks.push(<h2 key={i}>{line.slice(3)}</h2>);
    else if (line.startsWith('|') && line.endsWith('|')) {
      const table = [line];
      while (lines[i + 1]?.trim().startsWith('|') && lines[i + 1]?.trim().endsWith('|'))
        table.push(lines[++i]!.trim());
      const rows = table.map((row) =>
        row
          .slice(1, -1)
          .split('|')
          .map((v) => v.trim()),
      );
      blocks.push(
        <div
          key={i}
          className="kd-table"
          role="region"
          aria-label={rows[0]!.join(', ')}
          tabIndex={0}
        >
          <table>
            <thead>
              <tr>
                {rows[0]!.map((col, j) => (
                  <th key={j} scope="col">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(1).map((row, r) => (
                <tr key={r}>
                  {row.map((v, j) =>
                    j === 0 ? (
                      <th key={j} scope="row">
                        {cell(v)}
                      </th>
                    ) : (
                      <td key={j}>{v}</td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    } else
      blocks.push(
        <p key={i}>
          {link ? (
            <a href={link[2]} target="_blank" rel="noopener noreferrer">
              {link[1]} ↗
            </a>
          ) : (
            line
          )}
        </p>,
      );
  }
  return <div className="kd-story">{blocks}</div>;
}

export function Report({ id }: { id: string }) {
  const [open, setOpen] = useState(false),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  if (!open)
    return (
      <div className="kd-bar">
        {message ? (
          <span role="status">{message}</span>
        ) : (
          <button className="kd-quiet" onClick={() => setOpen(true)}>
            Пожаловаться
          </button>
        )}
      </div>
    );
  return (
    <form
      className="kd-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        const result = await command('report', { id, reason: reason.trim() });
        setBusy(false);
        if (result.ok) {
          setMessage('Жалоба отправлена администратору.');
          setOpen(false);
        } else setMessage(result.error.message);
      }}
    >
      <label>
        Что нужно проверить?
        <textarea
          maxLength={1000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required
        />
      </label>
      <div className="kd-bar">
        <button disabled={busy || reason.trim().length < 3}>Отправить жалобу</button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setOpen(false);
            setMessage('');
          }}
        >
          Отмена
        </button>
      </div>
      {message && <p role="alert">{message}</p>}
    </form>
  );
}

export function PostPage({ id, onBack }: { id: string; onBack: () => void }) {
  const [post, setPost] = useState<Post>(),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void desk<Post>('item', { id }).then((r) => {
      if (active) {
        if (r.ok) setPost(r.data);
        else setError(r.error.message);
      }
    });
    return () => {
      active = false;
    };
  }, [id]);
  return (
    <main className="portal-content knowledge-page" id="main-content" tabIndex={-1}>
      <PortalLink href="/#/knowledge" onNavigate={onBack}>
        ‹ Все знания
      </PortalLink>
      {error ? (
        <p role="alert">{error}</p>
      ) : post ? (
        <article className="kd-article">
          <p className="kd-meta">
            {kinds[post.kind]} · {post.authorName} · {dateLabel(post.date)}
          </p>
          <h1>{post.title}</h1>
          {post.summary && <p className="kd-intro">{post.summary}</p>}
          <ArticleBody body={post.body} />
          <Report id={id} />
        </article>
      ) : (
        <p role="status">Загружаем…</p>
      )}
    </main>
  );
}
export type Shelf = 'all' | 'course' | 'article' | 'news' | 'messages';
export function Editorial({
  filter,
  onOpen,
}: {
  filter: Exclude<Shelf, 'course'>;
  onOpen: (id: string) => void;
}) {
  const [skip, setSkip] = useState(0),
    [data, setData] = useState<(Notice | Card)[]>(),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setData(undefined);
    setError('');
    void desk<{ items: (Notice | Card)[] }>(filter === 'messages' ? 'messages' : 'feed', {
      filter,
      skip: String(skip),
    }).then((r) => {
      if (active) {
        if (r.ok) setData(r.data.items);
        else setError(r.error.message);
      }
    });
    return () => {
      active = false;
    };
  }, [filter, skip]);
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">Загружаем материалы…</p>;
  if (!data.length && skip === 0)
    return filter === 'all' ? null : (
      <p>
        {filter === 'messages' ? 'Решений по вашим публикациям пока нет.' : 'Публикаций пока нет.'}
      </p>
    );
  const limit = filter === 'all' ? 3 : filter === 'messages' ? 30 : 20;
  return (
    <section className="kd-feed">
      {data.slice(0, limit).map((item, i) =>
        'action' in item ? (
          <div key={i} className="kd-note">
            <span className="kd-meta">
              {dateLabel(item.date)} · {decisions[item.action]}
            </span>
            <h2>{item.title}</h2>
            <p>{item.reason}</p>
          </div>
        ) : (
          <PortalLink
            className="kd-tile"
            key={item.id}
            href={'/#/knowledge/post-' + item.id}
            onNavigate={() => onOpen('post-' + item.id)}
          >
            <span className="kd-meta">
              {item.featured ? 'Рекомендуем · ' : ''}
              {kinds[item.kind]} · {dateLabel(item.date)}
            </span>
            <h2>{item.title}</h2>
            <p>{item.summary}</p>
            <span>{item.authorName} →</span>
          </PortalLink>
        ),
      )}
      {limit === 20 && (
        <div className="kd-bar">
          {skip > 0 && <button onClick={() => setSkip(skip - 20)}>Назад</button>}
          {data.length > 20 && <button onClick={() => setSkip(skip + 20)}>Дальше</button>}
        </div>
      )}
    </section>
  );
}
