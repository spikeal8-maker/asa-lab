import { requestPortalNavigation } from '../creator-portal/portal-navigation-guard';
import { Notifications, PostPage, Report } from '../learning/knowledge-editorial';
import { lazy, Suspense, useEffect, useState, useRef } from 'react';
import { api, type PublicKnowledgeItem } from '../api';
import { KnowledgeReader } from '../components/SelfStudyCourses';
import type { ReadingPreview } from '../learning/self-study';
import { PortalLink } from '../components/PortalLink';
import { desk, type Card } from '../learning/knowledge-desk';
import { call } from '../api-call';
import { KnowledgeDiscussion } from '../learning/KnowledgeDiscussion';
import { KnowledgeIcon } from '../learning/KnowledgeIcon';
import { KnowledgeCover } from '../learning/KnowledgeCover';
import { KnowledgeTile } from '../learning/KnowledgeTile';
import './knowledge-page.css';

const OwnPublications = lazy(() =>
  import('../admin/KnowledgePublications').then((m) => ({ default: m.OwnPublications })),
);

function lessonCount(count: number) {
  const form = new Intl.PluralRules('ru').select(count);
  return count + ' ' + (form === 'one' ? 'урок' : form === 'few' ? 'урока' : 'уроков');
}

// Use only the reader's access-checked images, in visible lesson order.
function coverOf(courseId: string, preview: ReadingPreview) {
  for (const section of preview.sections) {
    for (const lesson of section.lessons) {
      for (const block of lesson.blocks) {
        if (block.hidden || block.type !== 'manual-material') continue;
        const pin = preview.pinnedItems?.[block.learningActivityVersionId];
        if (!pin) continue;
        const prefix =
          '/api/gallery/knowledge/' +
          courseId +
          '/versions/' +
          preview.versionId +
          '/pins/' +
          pin.versionId +
          '/image/';
        for (const image of pin.blocks) {
          if (
            image.type === 'image' &&
            /^[a-f0-9]{64}$/.test(image.contentHash) &&
            image.src === prefix + image.contentHash
          )
            return image.src;
        }
      }
    }
  }
  return undefined;
}

function CourseEntry({
  item,
  featured,
  stats,
  onOpen,
}: {
  item: PublicKnowledgeItem;
  featured: boolean;
  stats: Counts | undefined;
  onOpen: (id: string) => void;
}) {
  const [detail, setDetail] = useState<ReadingPreview | null>(null);
  useEffect(() => {
    // At most one preview per page. The catalogue itself stays usable while it loads.
    if (!featured) return;
    let active = true;
    void api.publicKnowledgeCourse(item.id).then((result) => {
      if (active && result.ok) setDetail(result.data);
    });
    return () => {
      active = false;
    };
  }, [featured, item.id]);
  const preview = featured ? detail : null;
  const lessons = preview?.sections.flatMap((section) => section.lessons);
  const minutes = lessons?.reduce((total, lesson) => total + (lesson.estimatedMinutes ?? 0), 0);
  const cover = preview && coverOf(item.id, preview);
  const study = preview?.study;
  const status = study?.enrolled
    ? 'Вы записаны'
    : item.enrollmentOpen === false
      ? 'Только просмотр'
      : item.enrollmentOpen
        ? 'Бесплатно'
        : null;
  return (
    <PortalLink
      className="kt-card"
      href={'/#/knowledge/' + encodeURIComponent(item.id)}
      onNavigate={() => onOpen(item.id)}
    >
      <KnowledgeTile
        item={{
          kind: 'course',
          title: item.title,
          summary: item.summary,
          authorName: item.isAuthor ? 'Ваш курс' : item.authorName,
          date: item.publishedAt,
          featured: item.featured,
          cover: item.cover ?? null,
        }}
        src={cover || undefined}
        stats={stats}
        meta={
          <>
            {status && <span>{status}</span>}
            <span>{lessonCount(item.lessonCount)}</span>
            {!!minutes && study?.latestNumber === preview?.versionNumber && (
              <span>
                {lessons?.every((l) => l.estimatedMinutes) ? 'Около' : 'От'} {minutes} мин
              </span>
            )}
          </>
        }
        action={study?.enrolled ? 'Продолжить' : 'Открыть курс'}
      />
    </PortalLink>
  );
}

const sections = { all: 'Все', course: 'Курсы', article: 'Статьи', news: 'Новости' };
type Shelf = keyof typeof sections;
type Create = 'article' | 'news';
type Page = Shelf | 'mine' | 'messages';
type Offset = { courses: number; posts: number };
const first: Offset = { courses: 0, posts: 0 };
type Item = PublicKnowledgeItem | Card;
type Counts = { id: string; likeCount: number; commentCount: number; liked: boolean };
type Rights = { canWrite: boolean; canNews: boolean };
function changed(item: Item) {
  return Date.parse('kind' in item ? (item.orderDate ?? item.date) : item.publishedAt);
}
type Batch = {
  items: Item[];
  next: Offset | null;
  error: string;
  canWrite: boolean;
  canNews: boolean;
};

// Merge two bounded, already ordered lists. Advance each offset only by what
// readers saw, so an entire page of new posts never skips an older course.
async function readPage(shelf: Shelf, at: Offset): Promise<Batch> {
  const [courses, posts] = await Promise.all([
    shelf === 'course' || shelf === 'all' ? api.publicKnowledge(at.courses) : null,
    shelf === 'course'
      ? null
      : desk<{ items: Card[]; canWrite: boolean; canNews: boolean }>('feed', {
          filter: shelf,
          skip: String(at.posts),
        }),
  ]);
  const error = [courses && !courses.ok ? 'курсы' : '', posts && !posts.ok ? 'публикации' : '']
    .filter(Boolean)
    .join(' и ');
  const rows: Item[] = [
    ...(courses?.ok ? courses.data.items : []),
    ...(posts?.ok ? posts.data.items : []),
  ];
  rows.sort((a, b) => Number(!!b.featured) - Number(!!a.featured) || changed(b) - changed(a));
  const items = rows.slice(0, 20);
  const count = items.filter((item) => 'kind' in item).length;
  return {
    items,
    error,
    canWrite: !!(posts?.ok && posts.data.canWrite),
    canNews: !!(posts?.ok && posts.data.canNews),
    next:
      !error && (rows.length > items.length || (courses?.ok && courses.data.nextOffset != null))
        ? { courses: at.courses + items.length - count, posts: at.posts + count }
        : null,
  };
}

function Feed({
  shelf,
  history,
  paginate,
  onOpen,
  onRights,
}: {
  shelf: Shelf;
  history: Offset[];
  paginate: (next: Offset[]) => void;
  onOpen: (id: string) => void;
  onRights: (rights: Rights) => void;
}) {
  const [counts, setCounts] = useState<Map<string, Counts>>();
  const [data, show] = useState<Batch>(),
    [reload, retry] = useState(0);
  useEffect(() => {
    let active = true;
    show(undefined);
    void readPage(shelf, history[history.length - 1]!).then((result) => {
      if (!active) return;
      show(result);
      if (shelf !== 'course' && !result.error.includes('публикации'))
        onRights({ canWrite: result.canWrite, canNews: result.canNews });
      setCounts(undefined);
      if (!result.items.length) return;
      const ids = result.items.map((item) => item.id).join(',');
      void call<{ items: Counts[] }>(
        '/api/knowledge-desk/community/counts?ids=' + encodeURIComponent(ids),
      ).then((r) => {
        if (active && r.ok && Array.isArray(r.data.items))
          setCounts(new Map(r.data.items.map((entry) => [entry.id, entry])));
      });
    });
    return () => {
      active = false;
    };
  }, [history, reload, shelf, onRights]);
  if (!data) return <p role="status">Загружаем материалы…</p>;
  const { items, next } = data;
  const lead = items.find((item) => !('kind' in item));
  return (
    <>
      {data.error && (
        <div role="alert" className="kd-bar">
          Не удалось загрузить {data.error}.{' '}
          <button onClick={() => retry((n) => n + 1)}>Повторить</button>
        </div>
      )}
      {!items.length && !data.error && (
        <p role="status">
          {
            {
              course: 'Публичных курсов пока нет.',
              article: 'Статей пока нет.',
              news: 'Новостей пока нет.',
              all: 'Публикаций пока нет.',
            }[shelf]
          }
        </p>
      )}
      {items.length > 0 && (
        <ul className="knowledge-catalogue">
          {items.map((item) => (
            <li key={item.id}>
              {'kind' in item ? (
                <PortalLink
                  className="kt-card"
                  href={'/#/knowledge/post-' + item.id}
                  onNavigate={() => onOpen('post-' + item.id)}
                >
                  <KnowledgeTile item={item} stats={counts?.get(item.id)} action="Читать" />
                </PortalLink>
              ) : (
                <CourseEntry
                  item={item}
                  featured={item === lead}
                  stats={counts?.get(item.id)}
                  onOpen={onOpen}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {(history.length > 1 || next) && (
        <div className="knowledge-pagination kd-bar">
          {history.length > 1 && (
            <button type="button" onClick={() => paginate(history.slice(0, -1))}>
              Предыдущие
            </button>
          )}
          {next && (
            <button type="button" onClick={() => paginate([...history, next])}>
              Следующие
            </button>
          )}
        </div>
      )}
    </>
  );
}

function KnowledgeBar({
  page,
  select,
  rights,
}: {
  page: Page;
  select: (page: Page, id?: string, create?: Create) => void;
  rights: Rights;
}) {
  const [panel, setPanel] = useState<'create' | 'personal'>();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!panel) return;
    const away = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setPanel(undefined);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPanel(undefined);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('focusin', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('focusin', away);
      document.removeEventListener('keydown', escape);
    };
  }, [panel]);
  function go(target: Page, kind?: Create) {
    setPanel(undefined);
    select(target, undefined, kind);
  }
  return (
    <div ref={root} className="kn-bar">
      <nav className="kn-tabs" aria-label="Разделы знаний">
        {(Object.keys(sections) as Shelf[]).map((id) => (
          <button type="button" key={id} aria-pressed={page === id} onClick={() => go(id)}>
            <KnowledgeIcon name={id} />
            {sections[id]}
          </button>
        ))}
      </nav>
      {(rights.canWrite || rights.canNews) && page !== 'mine' && (
        <div className="kn-maker">
          <button
            type="button"
            className="kn-add"
            aria-label="Создать"
            aria-expanded={panel === 'create'}
            onClick={(e) => {
              trigger.current = e.currentTarget;
              setPanel(panel === 'create' ? undefined : 'create');
            }}
          >
            <KnowledgeIcon name="write" />
            <span>Создать</span>
          </button>
          {panel === 'create' && (
            <div className="kn-popup" role="group" aria-label="Что создать">
              {rights.canWrite && (
                <button type="button" onClick={() => go('mine', 'article')}>
                  <KnowledgeIcon name="article" />
                  Написать статью
                </button>
              )}
              {rights.canNews && (
                <button type="button" onClick={() => go('mine', 'news')}>
                  <KnowledgeIcon name="news" />
                  Добавить новость
                </button>
              )}
            </div>
          )}
        </div>
      )}
      <button
        className="kn-account"
        type="button"
        aria-label="Личный раздел"
        aria-expanded={panel === 'personal'}
        aria-pressed={page === 'mine' || page === 'messages'}
        onClick={(e) => {
          trigger.current = e.currentTarget;
          setPanel(panel === 'personal' ? undefined : 'personal');
        }}
      >
        <KnowledgeIcon name="person" />
      </button>
      <nav
        className={'kn-personal' + (panel === 'personal' ? ' kn-popup' : '')}
        aria-label="Личный раздел"
      >
        <PortalLink href="/#/learning?view=self" title="Моё обучение" aria-label="Моё обучение">
          <KnowledgeIcon name="course" />
          <span>Моё обучение</span>
        </PortalLink>
        <button
          type="button"
          aria-label="Мои публикации"
          title="Мои публикации"
          aria-pressed={page === 'mine'}
          onClick={() => go('mine')}
        >
          <KnowledgeIcon name="mine" />
          <span>Мои публикации</span>
        </button>
        <button
          type="button"
          aria-label="Уведомления"
          title="Уведомления"
          aria-pressed={page === 'messages'}
          onClick={() => go('messages')}
        >
          <KnowledgeIcon name="messages" />
          <span>Уведомления</span>
        </button>
      </nav>
    </div>
  );
}

function CoursePage({ id, onBack }: { id: string; onBack: () => void }) {
  const [course, setCourse] = useState<ReadingPreview>(),
    [error, setError] = useState(''),
    [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setCourse(undefined);
    setError('');
    void api.publicKnowledgeCourse(id).then((r) => {
      if (!active) return;
      if (r.ok) setCourse(r.data);
      else
        setError(
          r.status === 404
            ? 'Курс больше не опубликован или недоступен.'
            : 'Не удалось загрузить курс.',
        );
    });
    return () => {
      active = false;
    };
  }, [id, reload]);
  return (
    <main className="portal-content knowledge-page" id="main-content" tabIndex={-1}>
      <PortalLink href="/#/knowledge" onNavigate={onBack}>
        ‹ Все знания
      </PortalLink>
      {error ? (
        <div role="alert" className="kd-bar">
          {error}
          <button onClick={() => setReload((n) => n + 1)}>Повторить</button>
        </div>
      ) : !course ? (
        <p role="status">Загружаем…</p>
      ) : (
        <>
          <header className="kn-course-intro">
            <div>
              <span>
                <KnowledgeIcon name="course" />
                Курс
              </span>
              <h1>{course.title}</h1>
              {course.summary && <p>{course.summary}</p>}
            </div>
            <KnowledgeCover kind="course" cover={course.cover} src={coverOf(id, course)} />
          </header>
          <KnowledgeReader course={course} courseId={id} onReload={() => setReload((n) => n + 1)} />
          <footer className="kn-course-end">
            <KnowledgeDiscussion id={id} />
            <Report id={id} />
          </footer>
        </>
      )}
    </main>
  );
}

export function KnowledgePage({
  courseId,
  onOpen,
  onBack,
}: {
  courseId?: string;
  onOpen: (id: string) => void;
  onBack: () => void;
}): JSX.Element {
  const [rights, setRights] = useState<Rights>({ canWrite: false, canNews: false });
  const [page, setPage] = useState<Page>('all');
  const [history, paginate] = useState<Offset[]>([first]);
  const [openId, setOpenId] = useState<string>(),
    [create, setCreate] = useState<Create>();
  useEffect(() => {
    if (courseId) {
      setOpenId(undefined);
      setCreate(undefined);
    }
  }, [courseId]);
  function select(next: Page, id?: string, kind?: Create) {
    if (next === page) return;
    requestPortalNavigation(
      () => true,
      () => {
        setPage(next);
        paginate([first]);
        setOpenId(id);
        setCreate(kind);
      },
    );
  }
  if (courseId)
    return courseId.startsWith('post-') ? (
      <PostPage key={courseId} id={courseId.slice(5)} onBack={onBack} />
    ) : (
      <CoursePage key={courseId} id={courseId} onBack={onBack} />
    );
  return (
    <main className="portal-content knowledge-page" id="main-content" tabIndex={-1}>
      <h1 className="kn-sr">Знания</h1>
      <div className="kn-layout">
        <KnowledgeBar page={page} select={select} rights={rights} />
        {page === 'mine' ? (
          <Suspense fallback={<p role="status">Загружаем публикации…</p>}>
            <OwnPublications openId={openId} create={create} />
          </Suspense>
        ) : page === 'messages' ? (
          <Notifications onManage={(id) => select('mine', id)} />
        ) : (
          <Feed
            key={page}
            shelf={page}
            history={history}
            paginate={paginate}
            onOpen={onOpen}
            onRights={setRights}
          />
        )}
      </div>
    </main>
  );
}
