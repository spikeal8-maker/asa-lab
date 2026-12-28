import { useEffect, useState } from 'react';
import { registerEditorLeaveGuard } from '../creator-portal/portal-navigation-guard';
import { call } from '../api-call';
import { CrmUserCardLauncher } from './CrmUserCard';
import { KnowledgeReader } from '../components/SelfStudyCourses';
import type { ReadingPreview } from '../learning/self-study';
import { ArticleBody } from '../learning/knowledge-editorial';
import { electronicsStory } from '../learning/electronics-story';
import {
  actions,
  available,
  command,
  dateLabel,
  decisions,
  desk,
  kinds,
  states,
  type Action,
  type Detail,
  type Draft,
  type Entry,
} from '../learning/knowledge-desk';

const filters = {
  all: 'Все',
  reports: 'Жалобы',
  unconfirmed: 'Без отметки',
  featured: 'Рекомендации',
  ...states,
  course: 'Курсы',
  article: 'Статьи',
  news: 'Новости',
};
const confirmation: Record<Action, string> = {
  confirm: 'Автор получит сообщение об одобрении. Публикация уже доступна читателям.',
  withdraw: 'Материал исчезнет из «Знаний» до повторной публикации. Прогресс обучения сохранится.',
  publish: 'Материал появится в «Знаниях» у читателей.',
  hide: 'Читатели потеряют доступ, в том числе по прямой ссылке.',
  return: 'Публикация будет снята. Укажите автору, что исправить в новой версии.',
  block: 'Новая версия тоже будет недоступна, пока администратор не снимет блокировку.',
  unblock: 'Публикация останется скрытой до отдельного одобрения.',
  remove: 'Публикация уйдёт в «Удалённые». Исходный курс, занятия и прогресс сохранятся.',
  restore: 'Публикация останется скрытой до одобрения.',
  feature:
    'Материал получит отметку редакции и поднимется в своём разделе. Можно поблагодарить автора.',
  unfeature: 'Материал останется открытым без отметки редакции.',
  dismiss: 'Показанные жалобы будут закрыты. Обоснование останется в журнале редакции.',
};
function empty(kind: Draft['kind']): Draft {
  return { kind, title: '', summary: '', body: '' };
}
type Context = {
  onAccessDenied: () => void;
  back: () => void;
  done: (message: string, createdId?: string) => void;
};
function Editor({ initial, entry, back, done }: Context & { initial: Draft; entry?: Entry }) {
  const [draft, setDraft] = useState(initial),
    [preview, setPreview] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const course = draft.kind === 'course';
  const live = entry?.state === 'published';
  const changed =
    draft.title !== initial.title ||
    draft.summary !== initial.summary ||
    draft.body !== initial.body;
  useEffect(() => {
    if (!changed && !busy) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const unregister = registerEditorLeaveGuard({
      needsSave: () => true,
      request: (proceed) => {
        if (!busy && window.confirm('Выйти без сохранения изменений?')) proceed();
      },
    });
    window.addEventListener('beforeunload', warn);
    return () => {
      unregister();
      window.removeEventListener('beforeunload', warn);
    };
  }, [changed, busy]);
  return (
    <form
      className="kd-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setError('');
        const result = await command(course ? 'describe' : entry ? 'edit' : 'create', {
          ...draft,
          ...(entry ? { id: entry.id, revision: entry.revision } : {}),
        });
        setBusy(false);
        if (result.ok)
          done(
            entry
              ? course
                ? decisions.describe
                : decisions.edit
              : 'Черновик сохранён. Проверьте текст перед публикацией.',
            entry ? undefined : result.data.id,
          );
        else if (result.status === 403 || result.status === 401)
          setError(
            'Сохранить не удалось. Проверьте вход и права автора. Текст остался в форме, его можно скопировать.',
          );
        else setError(result.error.message);
      }}
    >
      <div className="kd-bar">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (!changed || window.confirm('Выйти без сохранения изменений?')) back();
          }}
        >
          ‹ Назад
        </button>
        <h2>
          {kinds[draft.kind]} · {entry ? states[entry.state] : 'черновик'}
        </h2>
      </div>
      {!entry && draft.kind === 'article' && (
        <div className="kd-bar">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!changed || window.confirm('Заменить текст шаблоном?'))
                setDraft(electronicsStory);
            }}
          >
            Вставить статью о схемах ASA Lab
          </button>
        </div>
      )}
      <label>
        Заголовок
        <input
          required
          minLength={3}
          maxLength={180}
          readOnly={busy}
          value={draft.title}
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
        />
      </label>
      <label>
        Краткое описание
        <textarea
          maxLength={400}
          rows={2}
          readOnly={busy}
          value={draft.summary}
          onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
        />
      </label>
      {!course && (
        <>
          {' '}
          <label>
            Текст
            <textarea
              required
              minLength={10}
              maxLength={50000}
              rows={13}
              readOnly={busy}
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
          </label>
          <small>
            Начните подзаголовок с «## ». Для таблицы разделите ячейки знаком | с обоих краёв.
            Ссылка пишется отдельной строкой в формате [Название](https://example.org).
          </small>
        </>
      )}
      {course && (
        <p>
          Здесь меняется только карточка этой версии в «Знаниях». Уроки и задания редактируются в
          исходном курсе.
        </p>
      )}
      <div className="kd-bar">
        <button className="kd-primary" disabled={busy}>
          {busy
            ? 'Сохраняем…'
            : live
              ? 'Обновить публикацию'
              : entry
                ? 'Сохранить изменения'
                : 'Сохранить черновик'}
        </button>
        <button type="button" aria-pressed={preview} onClick={() => setPreview(!preview)}>
          {preview ? 'Закрыть просмотр' : 'Предпросмотр'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <article className="kd-article">
          <h2>{draft.title}</h2>
          <p>{draft.summary}</p>
          <ArticleBody body={draft.body} />
        </article>
      )}
    </form>
  );
}
function Review({
  entry,
  back,
  done,
  onAccessDenied,
  mine,
  canWrite,
}: Context & { entry: Entry; mine: boolean; canWrite: boolean }) {
  const [detail, setDetail] = useState<Detail>(),
    [error, setError] = useState(''),
    [editing, setEditing] = useState(false);
  const [action, choose] = useState<Action>(),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ReadingPreview>(),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void desk<Detail>(mine ? 'own' : 'detail', { id: entry.id }).then((r) => {
      if (!active) return;
      if (!r.ok) {
        if (r.status === 403) onAccessDenied();
        else setError(r.error.message);
      } else if (r.data.revision !== entry.revision)
        setError('Данные изменились. Вернитесь в список и откройте публикацию заново.');
      else setDetail(r.data);
    });
    return () => {
      active = false;
    };
  }, [entry, onAccessDenied, mine]);
  const mustExplain = action && ['hide', 'return', 'block', 'remove', 'dismiss'].includes(action);
  const course = entry.kind === 'course';
  if (editing && detail)
    return (
      <Editor
        entry={entry}
        initial={{
          kind: entry.kind,
          title: entry.title,
          summary: entry.summary ?? '',
          body: detail.body ?? '',
        }}
        back={() => setEditing(false)}
        done={done}
        onAccessDenied={onAccessDenied}
      />
    );
  return (
    <>
      <div className="kd-bar">
        <button disabled={busy} onClick={back}>
          ‹ К списку
        </button>
        <span>
          {kinds[entry.kind]} · {states[entry.state]} · {dateLabel(entry.date)}
        </span>
      </div>
      <h2>{entry.title}</h2>
      <p>{entry.summary}</p>
      {!mine && (
        <div className="kd-author">
          <CrmUserCardLauncher
            kind="account"
            targetId={entry.authorId}
            trigger={entry.authorName + ' · Карточка автора'}
            title={entry.authorName}
            onAccessDenied={onAccessDenied}
          />
          <small>{entry.authorId}</small>
        </div>
      )}
      {entry.withdrawn && (
        <p>Автор закрыл доступ или отправил курс в архив. Публикация недоступна читателям.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {!detail && !error && <p role="status">Загружаем решения…</p>}
      {detail && (
        <>
          {entry.reports > 0 && (
            <section className="kd-note">
              <h3>
                Открытые жалобы · {detail.reports.length} из {entry.reports}
              </h3>
              {detail.reports.map((r, i) => (
                <p key={i}>
                  <strong>{dateLabel(r.date)}</strong> · {r.reason}
                </p>
              ))}
            </section>
          )}
          {mine && course && (
            <p>
              {entry.state === 'revision' && (
                <>Исправьте уроки и опубликуйте новую версию курса, чтобы вернуться в «Знания». </>
              )}
              <a href={'/#/challenges?view=courses&course=' + encodeURIComponent(entry.id)}>
                Редактировать этот курс →
              </a>
            </p>
          )}
          {mine && entry.state === 'published' && !entry.withdrawn && (
            <a href={'/#/knowledge/' + (course ? '' : 'post-') + entry.id}>Открыть публикацию →</a>
          )}
          {!mine && course && !entry.withdrawn && (
            <div className="kd-bar">
              <button
                disabled={busy}
                onClick={async () => {
                  if (preview) {
                    setPreview(undefined);
                    return;
                  }
                  setBusy(true);
                  const result = await call<ReadingPreview>(
                    '/api/gallery/knowledge/' + entry.id + '?review=1',
                  );
                  setBusy(false);
                  setFailed(!result.ok);
                  if (result.ok) setPreview(result.data);
                }}
              >
                {preview ? 'Закрыть просмотр' : 'Посмотреть уроки и задания'}
              </button>
              {failed && <span role="alert">Версия недоступна. Обновите список.</span>}
            </div>
          )}
          {canWrite &&
            !entry.withdrawn &&
            (entry.state === 'published' ||
              (entry.state === 'draft' && entry.isAuthor) ||
              (!course && entry.state === 'revision') ||
              (!mine && entry.state === 'hidden')) && (
              <div className="kd-bar">
                <button disabled={busy} onClick={() => setEditing(true)}>
                  {course ? 'Редактировать карточку курса' : 'Редактировать текст'}
                </button>
              </div>
            )}
          <div className="kd-bar">
            {available(entry, mine)
              .filter((a) => canWrite || a === 'withdraw')
              .map((a) => (
                <button
                  key={a}
                  disabled={busy}
                  aria-pressed={action === a}
                  className={
                    a === 'publish'
                      ? 'kd-primary'
                      : a === 'remove' || a === 'block'
                        ? 'kd-danger'
                        : ''
                  }
                  onClick={() => {
                    choose(a);
                    setReason('');
                  }}
                >
                  {actions[a]}
                </button>
              ))}
          </div>
          {action && (
            <form
              className="kd-form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (busy) return;
                setBusy(true);
                const r = await command(action, {
                  id: entry.id,
                  revision: entry.revision,
                  reason: reason.trim(),
                });
                setBusy(false);
                if (r.ok) done(decisions[action]);
                else if (r.status === 403) onAccessDenied();
                else setError(r.error.message);
              }}
            >
              <strong>{actions[action]}</strong>
              <span>{confirmation[action]}</span>
              {course && action === 'withdraw' && !entry.withdrawn && (
                <span>
                  Доступ для преподавателей в библиотеке сохранится. Чтобы закрыть и его, выберите
                  «Только мне» в настройках курса.
                </span>
              )}
              {entry.reports > 0 && action !== 'dismiss' && mustExplain && (
                <span>Показанные жалобы будут закрыты этим решением.</span>
              )}
              {!mine && (
                <label>
                  {action === 'dismiss' ? 'Причина для журнала' : 'Сообщение автору'}
                  {mustExplain ? ' · обязательно' : ' · по желанию'}
                  <textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    rows={3}
                    maxLength={1000}
                  />
                </label>
              )}
              <div className="kd-bar">
                <button
                  className="kd-primary"
                  disabled={busy || (!!mustExplain && reason.trim().length < 3)}
                >
                  Подтвердить
                </button>
                <button type="button" disabled={busy} onClick={() => choose(undefined)}>
                  Отмена
                </button>
              </div>
            </form>
          )}
          {preview && (
            <KnowledgeReader
              key={entry.id}
              course={preview}
              courseId={entry.id}
              onReload={() => setPreview(undefined)}
            />
          )}
          {mine && !course && entry.state === 'revision' && (
            <p>
              Исправьте текст и сохраните черновик. Затем откройте его и нажмите «Опубликовать».
            </p>
          )}
          {detail.body && <ArticleBody body={detail.body} />}
          {!mine && (
            <section className="kd-history">
              <h3>История решений</h3>
              {detail.history.length === 0 && <p>Решений пока нет.</p>}
              {detail.history.map((h, i) => (
                <div key={i}>
                  <strong>{decisions[h.action]}</strong> ·{' '}
                  {new Date(h.date).toLocaleString('ru-RU')}
                  <p>{h.reason}</p>
                  <small>Инициатор · {h.actor}</small>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </>
  );
}

export function OwnPublications({ openId }: { openId?: string | undefined }) {
  const [denied, setDenied] = useState(false);
  if (denied)
    return (
      <p>
        Публикации доступны из личного аккаунта. Выйдите из режима класса, чтобы создать статью.
      </p>
    );
  return <KnowledgePublications mine openId={openId} onAccessDenied={() => setDenied(true)} />;
}
export function KnowledgePublications({
  onAccessDenied,
  mine = false,
  openId,
}: {
  onAccessDenied: () => void;
  mine?: boolean;
  openId?: string | undefined;
}) {
  const [target, setTarget] = useState(openId);
  const [more, setMore] = useState(false);
  const [canWrite, setCanWrite] = useState(!mine);
  const [filter, setFilter] = useState('all'),
    [input, setInput] = useState(''),
    [search, setSearch] = useState(''),
    [skip, setSkip] = useState(0);
  const [items, setItems] = useState<Entry[]>(),
    [selected, select] = useState<Entry>(),
    [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [reload, setReload] = useState(0);
  useEffect(() => {
    if (selected || draft) return;
    let active = true;
    setItems(undefined);
    setError('');
    void desk<{ items: Entry[]; canWrite: boolean }>(mine ? 'mine' : 'desk', {
      filter: target ? 'all' : filter,
      search: target ? '' : search,
      skip: target ? '0' : String(skip),
      ...(target ? { id: target } : {}),
    }).then((r) => {
      if (!active) return;
      if (r.ok) {
        setItems(r.data.items);
        setCanWrite(!mine || r.data.canWrite);
        if (target) {
          const item = r.data.items.find((value) => value.id === target);
          if (item) select(item);
          else setNotice('Публикация больше недоступна.');
          setTarget(undefined);
        }
      } else if (r.status === 403) onAccessDenied();
      else setError(r.error.message);
    });
    return () => {
      active = false;
    };
  }, [filter, search, skip, selected, draft, reload, onAccessDenied, mine, target]);
  const back = () => {
    select(undefined);
    setDraft(undefined);
    setNotice('');
  };
  const context = {
    onAccessDenied,
    back,
    done: (message: string, createdId?: string) => {
      back();
      setTarget(createdId);
      setNotice(message);
      setSkip(0);
      if (
        draft ||
        (message === decisions.edit && selected?.state === 'revision' && selected.isAuthor)
      ) {
        setFilter('draft');
        setInput('');
        setSearch('');
      }
    },
  };
  return (
    <section className="kd-desk" aria-label="Управление знаниями">
      {target ? (
        error ? (
          <div role="alert">
            {error}
            <button onClick={() => setReload((n) => n + 1)}>Повторить</button>
            <button onClick={() => setTarget(undefined)}>К списку</button>
          </div>
        ) : (
          <p role="status">Открываем публикацию…</p>
        )
      ) : draft ? (
        <Editor initial={draft} {...context} />
      ) : selected ? (
        <>
          {notice && <p role="status">{notice}</p>}
          <Review canWrite={canWrite} mine={mine} entry={selected} {...context} />
        </>
      ) : (
        <>
          <div className="kd-bar kd-heading">
            <h2>{mine ? 'Мои публикации' : 'Знания'}</h2>
            {canWrite && (
              <button className="kd-primary" onClick={() => setDraft(empty('article'))}>
                Новая статья
              </button>
            )}
            {!mine && <button onClick={() => setDraft(empty('news'))}>Добавить новость</button>}
          </div>
          {mine && items && !canWrite && (
            <p>Для создания статьи включите авторство в настройках аккаунта.</p>
          )}
          <div className="kd-bar kd-tabs">
            {Object.entries(filters)
              .filter(
                ([id]) =>
                  (!mine || !['reports', 'unconfirmed'].includes(id)) &&
                  (more || ['all', 'reports', 'draft', 'published', filter].includes(id)),
              )
              .map(([id, label]) => (
                <button
                  key={id}
                  aria-pressed={id === filter}
                  onClick={() => {
                    setFilter(id);
                    setMore(false);
                    setSkip(0);
                    setNotice('');
                  }}
                >
                  {mine && id === 'all' ? 'Все мои' : label}
                </button>
              ))}
            <button type="button" aria-expanded={more} onClick={() => setMore(!more)}>
              {more ? 'Свернуть фильтры' : 'Все фильтры'}
            </button>
          </div>
          <form
            className="kd-bar"
            onSubmit={(e) => {
              e.preventDefault();
              setSearch(input.trim());
              setSkip(0);
              setReload((n) => n + 1);
            }}
          >
            <input
              type="search"
              aria-label="Поиск по названию, автору или ID аккаунта"
              placeholder="Название, автор или ID аккаунта"
              maxLength={160}
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            <button>Найти</button>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setInput('');
                setSkip(0);
                setReload((n) => n + 1);
              }}
            >
              Обновить
            </button>
          </form>
          {notice && <p role="status">{notice}</p>}
          {error ? (
            <p role="alert">{error}</p>
          ) : !items ? (
            <p role="status">Загружаем публикации…</p>
          ) : (
            <>
              {!items.length && (
                <p>
                  {filter === 'reports'
                    ? 'Нет открытых жалоб.'
                    : 'Публикаций по этому запросу нет.'}
                </p>
              )}
              <ul className="kd-list">
                {items.slice(0, 20).map((item) => (
                  <li key={item.id}>
                    <button onClick={() => select(item)}>
                      <span>
                        <small>
                          {kinds[item.kind]} · {dateLabel(item.date)}
                        </small>
                        <strong>{item.title}</strong>
                        <span>{item.authorName}</span>
                      </span>
                      <span>
                        {item.withdrawn ? 'Автор закрыл доступ' : states[item.state]}
                        {item.confirmed && ' · Одобрено'}
                        {item.featured && ' · Рекомендуем'}
                        {item.reports > 0 && <b>Жалобы · {item.reports}</b>}
                      </span>
                      <span>{mine ? 'Управлять' : 'Проверить'} →</span>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="kd-bar">
                {skip > 0 && <button onClick={() => setSkip(skip - 20)}>Назад</button>}
                {items.length > 20 && <button onClick={() => setSkip(skip + 20)}>Дальше</button>}
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
