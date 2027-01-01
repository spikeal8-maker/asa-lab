import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { CircuitSymbol } from '../electronics/circuit-symbols';
import { StoryCallout, parseCallout } from './knowledge-composer-callout';
import { KnowledgeDiscussion } from './KnowledgeDiscussion';
import { StoryMedia, StoryText } from './knowledge-composer-reader';
import { numberPrefix, parseStoryMedia, readInline } from './knowledge-composer-text';
import { KnowledgeIcon } from './KnowledgeIcon';
import { PortalLink } from '../components/PortalLink';
import {
  command,
  dateLabel,
  decisions,
  desk,
  kinds,
  type Notice,
  type Post,
} from './knowledge-desk';
import './knowledge-desk.css';
import './knowledge-story.css';

const CircuitArtwork = lazy(() => import('./knowledge-circuit'));
function Diagram({ closed, lit, ohms }: { closed: boolean; lit: boolean; ohms: number }) {
  return (
    <svg
      viewBox="0 0 360 152"
      role="img"
      aria-label="Последовательная цепь из батареи, выключателя, резистора и светодиода"
    >
      <g stroke={closed ? '#086457' : '#193857'} fill="none" strokeWidth="2" strokeLinejoin="round">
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
          <CircuitSymbol kind="HL" closed={false} lit={lit} />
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
          {ohms} Ом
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
  );
}
function Lamp() {
  return (
    <figure className="kd-lamp">
      <Suspense fallback={<Diagram closed={false} ohms={330} lit={false} />}>
        <CircuitArtwork diagram={Diagram} />
      </Suspense>
      <figcaption>
        Одна цепь в двух представлениях. Размеры деталей увеличены для наглядности.
      </figcaption>
    </figure>
  );
}
const designator = /^(GB|R|C|VD|HL|SA|SB|G|M|BQ|HA)\d+$/;
function cell(value: string) {
  const code = designator.exec(value);
  return code ? (
    <span className="kd-symbol">
      <svg
        aria-hidden="true"
        viewBox="-35 -28 70 56"
        strokeLinejoin="round"
        stroke="currentColor"
        fill="none"
        strokeWidth="2"
      >
        <CircuitSymbol kind={code[1]!} closed={false} electrolytic={code[1] === 'C'} />
      </svg>
      {value}
    </span>
  ) : (
    <StoryText text={value} />
  );
}
// Resolve internal media IDs and approved video players. Never insert author HTML.
export function ArticleBody({ body }: { body: string }) {
  const lines = body.split(/\r?\n/);
  const story = useRef<HTMLDivElement>(null);
  const sections: string[] = [];
  const blocks = [];
  const isReference = (text?: string) => {
    if (!text?.trimStart().startsWith('[')) return false;
    const runs = readInline(text.trim());
    return runs.length === 1 && !!runs[0]?.url;
  };
  // A submitted post must not mount a solver for every repeated line.
  let hasCircuit = false;
  let remainingArt = 40;
  // Limit frame creation even for a pasted, unsaved or legacy document.
  let players = 8;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    const callout = parseCallout(line);
    if (callout) {
      if (callout.text.trim())
        blocks.push(
          <StoryCallout key={i} kind={callout.kind}>
            <StoryText text={callout.text} />
          </StoryCallout>,
        );
      continue;
    }
    if (isReference(line) && isReference(lines[i + 1])) {
      const first = i;
      const links = [];
      while (i < lines.length && isReference(lines[i])) {
        links.push(
          <li key={i}>
            <StoryText text={lines[i]!.trim()} />
          </li>,
        );
        i++;
      }
      i--;
      blocks.push(
        <ol key={first} className="kd-sources">
          {links}
        </ol>,
      );
      continue;
    }
    const step = /^((?:Шаг|Провод|Опыт) \d{1,3}\.) (.+)$/u.exec(line);
    if (step) {
      blocks.push(
        <p className="kd-step" key={i}>
          <strong>{step[1]}</strong>{' '}
          <span>
            <StoryText text={step[2]!} />
          </span>
        </p>,
      );
      continue;
    }
    const media = parseStoryMedia(line);
    if (media) {
      if (media.kind !== 'image' && --players < 0) {
        if (players === -1)
          blocks.push(
            <p key={i} role="status">
              Можно вставить до 8 видео и упражнений в один материал.
            </p>,
          );
        continue;
      }
      blocks.push(<StoryMedia key={i} {...media} />);
    } else if (line === '[[lamp]]' && !hasCircuit) {
      hasCircuit = true;
      blocks.push(<Lamp key={i} />);
    } else if (line.startsWith('## ')) {
      if (sections.length < 50)
        sections.push(
          readInline(line.slice(3))
            .map((run) => run.text)
            .join(''),
        );
      blocks.push(
        <h2 tabIndex={-1} key={i}>
          <StoryText text={line.slice(3)} />
        </h2>,
      );
    } else if (line.startsWith('### '))
      blocks.push(
        <h3 key={i}>
          <StoryText text={line.slice(4)} />
        </h3>,
      );
    else if (line.startsWith('> '))
      blocks.push(
        <blockquote key={i}>
          <StoryText text={line.slice(2)} />
        </blockquote>,
      );
    else if (line === '---') blocks.push(<hr key={i} />);
    else if (line.startsWith('- ') || numberPrefix(lines[i]!, 1)) {
      const ordered = !line.startsWith('-');
      const List = ordered ? 'ol' : 'ul';
      const start = i;
      const rows = [];
      while (i < lines.length) {
        const current = lines[i]!;
        const prefix = ordered
          ? numberPrefix(current, i - start + 1)
          : current.trimStart().startsWith('- ')
            ? '- '
            : undefined;
        if (!prefix) break;
        rows.push(
          <li key={i}>
            <StoryText text={current.trimStart().slice(prefix.length)} />
          </li>,
        );
        i++;
      }
      i--;
      blocks.push(<List key={start}>{rows}</List>);
    } else if (line.startsWith('|') && line.endsWith('|')) {
      const table = [line];
      while (lines[i + 1]?.trim().startsWith('|') && lines[i + 1]?.trim().endsWith('|'))
        table.push(lines[++i]!.trim());
      const rows = table.map((row) =>
        row
          .slice(1, -1)
          .split('|')
          .map((v) => v.trim()),
      );
      const reference =
        rows.length > 1 &&
        rows.every((row) => row.length === 3) &&
        rows.slice(1).every((row) => designator.test(row[0]!));
      blocks.push(
        <div
          key={i}
          className={reference ? 'kd-table kd-reference' : 'kd-table'}
          role="region"
          aria-label={rows[0]!.join(', ')}
          tabIndex={0}
        >
          <table>
            <thead>
              <tr>
                {rows[0]!.map((col, j) => (
                  <th key={j} scope="col">
                    <StoryText text={col} />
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
                      <td key={j}>
                        {reference && j === 1 && remainingArt-- > 0 && (
                          <Suspense fallback={null}>
                            <CircuitArtwork code={designator.exec(row[0]!)![1]!} />
                          </Suspense>
                        )}
                        <StoryText text={v} />
                      </td>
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
          <StoryText text={line} />
        </p>,
      );
  }
  return (
    <div className="kd-story" ref={story}>
      {sections.length >= 3 && (
        <Contents
          sections={sections}
          navigate={(index) => {
            const target = story.current?.querySelectorAll<HTMLElement>(':scope > h2')[index];
            target?.focus({ preventScroll: true });
            target?.scrollIntoView({ block: 'start' });
          }}
        />
      )}
      {blocks}
    </div>
  );
}

function Contents({ sections, navigate }: { sections: string[]; navigate: (i: number) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <nav className="kd-contents" aria-label="Содержание">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg
          aria-hidden="true"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <path d="M3 5h1m4 0h13M3 12h1m4 0h13M3 19h1m4 0h13" />
        </svg>
        {open ? 'Скрыть содержание' : 'Содержание'}
      </button>
      {open && (
        <ol>
          {sections.map((title, i) => (
            <li key={i}>
              <button type="button" onClick={() => navigate(i)}>
                {title}
              </button>
            </li>
          ))}
        </ol>
      )}
    </nav>
  );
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
          readOnly={busy}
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

// Estimate text reading time only. Never count media IDs or link destinations,
// and keep an author's inline illustration (with its caption) in its own place.
function storyInfo(body: string, cover?: string | null) {
  let words = 0;
  let inlineCover = false;
  let circuit = false;
  for (const line of body.split('\n')) {
    if (line.trim() === '[[lamp]]') circuit = true;
    const media = parseStoryMedia(line);
    if (media?.kind === 'image' && media.id === cover) inlineCover = true;
    const text = (media?.caption ?? line).replace(/https:\/\/[^\s)]+/giu, '');
    words += text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  }
  return { inlineCover, circuit, minutes: Math.max(1, Math.ceil(words / 200)) };
}

// The lamp is an illustrated teaching block, including in editions that
// predate cover uploads. Use the same part and schematic as the simulator.
function LampKey() {
  return (
    <figure className="kd-led-key">
      <div aria-hidden="true">
        <img
          alt=""
          width="50"
          height="88"
          src="/assets/electronics/component-database/components/led/red/led_red_i099.svg"
        />
        <svg
          viewBox="-34 -30 68 51"
          fill="none"
          stroke="currentColor"
          strokeLinejoin="round"
          strokeWidth="1.85"
        >
          <CircuitSymbol kind="HL" closed={false} lit />
        </svg>
      </div>
      <figcaption>
        <strong>Как читать знак светодиода</strong>Две стрелки направлены наружу. Они показывают,
        что диод излучает свет.
      </figcaption>
    </figure>
  );
}

export function StoryHeader({
  post,
}: {
  post: Pick<Post, 'title' | 'summary' | 'kind' | 'authorName' | 'date' | 'cover'> & {
    body: string;
  };
}) {
  const { inlineCover, circuit, minutes } = storyInfo(post.body, post.cover);
  const author = post.authorName?.trim() || 'Редакция ASA Lab';
  return (
    <>
      <header className="kd-story-head">
        <div className="kd-story-info">
          <span className={'kd-story-kind kd-story-kind-' + post.kind}>
            <KnowledgeIcon name={post.kind} />
            {kinds[post.kind]}
          </span>
          <span>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v5l3 2" />
            </svg>
            {minutes} мин чтения
          </span>
        </div>
        <h1>{post.title}</h1>
        {post.summary && <p className="kd-intro">{post.summary}</p>}
        <div className="kd-byline">
          <span aria-hidden="true">{Array.from(author)[0]?.toLocaleUpperCase('ru')}</span>
          <bdi>{author}</bdi>
          <time dateTime={post.date}>
            {new Date(post.date).toLocaleDateString('ru-RU', {
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            })}
          </time>
        </div>
      </header>
      {!post.cover && circuit && <LampKey />}
      {post.cover && !inlineCover && <StoryMedia kind="image" id={post.cover} caption="" />}
    </>
  );
}

export function PostPage({ id, onBack }: { id: string; onBack: () => void }) {
  const [post, setPost] = useState<Post>(),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    setPost(undefined);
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
    <main className="portal-content knowledge-page kd-reading" id="main-content" tabIndex={-1}>
      <div className="kd-reading-nav">
        <PortalLink href="/#/knowledge" onNavigate={onBack}>
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M20 12H4m7-7-7 7 7 7" />
          </svg>
          Все знания
        </PortalLink>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : post ? (
        <article className="kd-article">
          <StoryHeader post={post} />
          <ArticleBody body={post.body} />
          <footer className="kd-reading-end">
            <KnowledgeDiscussion id={id} />
            <Report id={id} />
          </footer>
        </article>
      ) : (
        <p role="status">Загружаем…</p>
      )}
    </main>
  );
}
export function Notifications({ onManage }: { onManage: (id: string) => void }) {
  const [skip, setSkip] = useState(0);
  const [data, setData] = useState<Notice[]>(),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setData(undefined);
    setError('');
    void desk<{ items: Notice[] }>('messages', { skip: String(skip) }).then((r) => {
      if (!active) return;
      if (r.ok) setData(r.data.items);
      else setError(r.error.message);
    });
    return () => {
      active = false;
    };
  }, [skip]);
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">Загружаем уведомления…</p>;
  return (
    <section aria-label="Уведомления" className="kd-feed">
      {!data.length && <p>Решений по вашим публикациям пока нет.</p>}
      {data.slice(0, 20).map((item, i) => (
        <div key={i} className="kd-note">
          <span className="kd-meta">
            {dateLabel(item.date)} · {decisions[item.action]}
          </span>
          <h2>{item.title}</h2>
          <p>{item.reason}</p>
          <div className="kd-bar">
            <button type="button" onClick={() => onManage(item.id)}>
              К публикации
            </button>
          </div>
        </div>
      ))}
      {(skip > 0 || data.length > 20) && (
        <div className="kd-bar">
          {skip > 0 && <button onClick={() => setSkip(skip - 20)}>Назад</button>}
          {data.length > 20 && <button onClick={() => setSkip(skip + 20)}>Дальше</button>}
        </div>
      )}
    </section>
  );
}
