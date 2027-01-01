import { useEffect, useState } from 'react';
import { Editor } from './KnowledgeEditor';
import { KnowledgeDiscussionReports } from '../learning/KnowledgeDiscussion';
import { KnowledgeSettings } from './KnowledgeSettings';
import { KnowledgeCover } from '../learning/KnowledgeCover';
import { call } from '../api-call';
import { CrmUserCardLauncher } from './CrmUserCard';
import { KnowledgeReader } from '../components/SelfStudyCourses';
import type { ReadingPreview } from '../learning/self-study';
import { ArticleBody } from '../learning/knowledge-editorial';
import {
  actions,
  available,
  command,
  dateLabel,
  decisions,
  desk,
  kinds,
  states,
  type Access,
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
function Review({
  entry,
  back,
  done,
  onAccessDenied,
  mine,
  access,
}: Context & { entry: Entry; mine: boolean; access: Access | undefined }) {
  const canWrite = !mine || !!(entry.kind === 'news' ? access?.canNews : access?.canWrite);
  const low = mine && entry.kind === 'article' && access?.canPublishArticle === false;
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
        if (r.status === 403 && !mine) onAccessDenied();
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
  const restoreDraft = entry.privateDraft && (action === 'restore' || action === 'unblock');
  if (editing && detail)
    return (
      <Editor
        access={access}
        entry={entry}
        initial={{
          kind: entry.kind,
          title: entry.title,
          summary: entry.summary ?? '',
          body: detail.body ?? '',
          cover: detail.cover ?? '',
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
      <h2>{entry.title || 'Без названия'}</h2>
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
          {(mine || !course) && entry.state === 'published' && !entry.withdrawn && (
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
          {low && (
            <p className="kd-note">
              Для публикации нужен общий рейтинг от {access.articleThreshold}. Последнее значение —{' '}
              {access.rating}. При публикации рейтинг пересчитается.
            </p>
          )}
          {mine && !canWrite && entry.kind === 'news' && (
            <p>Писать новости могут администраторы и назначенные редакторы.</p>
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
                if (r.ok)
                  done(
                    restoreDraft ? 'Материал возвращён в черновики автора.' : decisions[action],
                    !course && action === 'publish' ? entry.id : undefined,
                  );
                else if (r.status === 403 && !mine) onAccessDenied();
                else if (r.status === 403) {
                  choose(undefined);
                  setError('Действие больше недоступно. Вернитесь к списку, чтобы обновить права.');
                } else setError(r.error.message);
              }}
            >
              <strong>{actions[action]}</strong>
              <span>
                {restoreDraft
                  ? 'Материал вернётся в личные черновики автора.'
                  : confirmation[action]}
              </span>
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
          {detail.cover && !detail.body?.includes('[[image:' + detail.cover + ']]') && (
            <div className="kd-lead">
              <KnowledgeCover kind={entry.kind} cover={detail.cover} large />
            </div>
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

type Launch = { openId?: string | undefined; create?: 'article' | 'news' | undefined };
export function OwnPublications({ openId, create }: Launch) {
  const [denied, setDenied] = useState(false);
  if (denied)
    return (
      <p>
        Публикации доступны из личного аккаунта. Выйдите из режима класса, чтобы создать статью.
      </p>
    );
  return (
    <KnowledgePublications
      mine
      openId={openId}
      create={create}
      onAccessDenied={() => setDenied(true)}
    />
  );
}
export function KnowledgePublications({
  onAccessDenied,
  mine = false,
  openId,
  create,
}: Launch & {
  onAccessDenied: () => void;
  mine?: boolean;
}) {
  const [target, setTarget] = useState(openId);
  const [more, setMore] = useState(false);
  const [access, setAccess] = useState<Access>();
  const [settings, showSettings] = useState<false | 'comments' | 'publishing'>(false);
  const [start, launch] = useState(create);
  const canWrite = !mine || !!access?.canWrite;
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
    if (selected || draft || settings) return;
    let active = true;
    setItems(undefined);
    setError('');
    void desk<{ items: Entry[] } & Access>(mine ? 'mine' : 'desk', {
      filter: target ? 'all' : filter,
      search: target ? '' : search,
      skip: target ? '0' : String(skip),
      ...(target ? { id: target } : {}),
    }).then((r) => {
      if (!active) return;
      if (r.ok) {
        setItems(r.data.items);
        setAccess(r.data);
        if (start) {
          launch(undefined);
          if (start === 'article' ? r.data.canWrite : r.data.canNews) setDraft(empty(start));
          else setNotice('Право на создание публикации изменилось. Обновите список.');
        }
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
  }, [
    filter,
    search,
    skip,
    selected,
    draft,
    reload,
    onAccessDenied,
    mine,
    target,
    settings,
    start,
  ]);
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
        message === decisions.publish ||
        message === decisions.withdraw ||
        draft ||
        (message === decisions.edit && selected?.state === 'revision' && selected.isAuthor)
      ) {
        setFilter(message === decisions.publish ? 'published' : 'draft');
        setInput('');
        setSearch('');
      }
    },
  };
  return (
    <section className="kd-desk" aria-label="Управление знаниями">
      {settings === 'comments' ? (
        <>
          <div className="kd-bar">
            <button onClick={() => showSettings(false)}>К публикациям</button>
          </div>
          <KnowledgeDiscussionReports />
        </>
      ) : settings ? (
        <KnowledgeSettings back={() => showSettings(false)} />
      ) : target ? (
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
        <Editor access={access} initial={draft} {...context} />
      ) : selected ? (
        <>
          {notice && (
            <p className="kd-review-notice" role="status">
              {notice}
            </p>
          )}
          <Review access={access} mine={mine} entry={selected} {...context} />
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
            {(!mine || access?.canNews) && (
              <button onClick={() => setDraft(empty('news'))}>Добавить новость</button>
            )}
            {!mine && (
              <>
                <button onClick={() => showSettings('publishing')}>Права публикации</button>
                <button onClick={() => showSettings('comments')}>Жалобы на комментарии</button>
              </>
            )}
          </div>
          {mine && items && !canWrite && <p>Для создания статьи войдите в личный аккаунт.</p>}
          {mine && access?.canPublishArticle === false && (
            <p className="kd-note">
              Черновики доступны сразу. Для публикации статьи нужен общий рейтинг от{' '}
              {access.articleThreshold}. Последнее значение — {access.rating}.
            </p>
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
                      <KnowledgeCover kind={item.kind} cover={item.cover} circuit={item.circuit} />
                      <span>
                        <small>
                          {kinds[item.kind]} · {dateLabel(item.date)}
                        </small>
                        <strong>{item.title || 'Без названия'}</strong>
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
