import { requestPortalNavigation } from '../creator-portal/portal-navigation-guard';
import { Editorial, PostPage, Report, type Shelf } from '../learning/knowledge-editorial';
import { lazy, Suspense, useEffect, useState } from 'react';
import { api, type PublicKnowledgeItem } from '../api';
import { KnowledgeReader } from '../components/SelfStudyCourses';
import type { ReadingPreview } from '../learning/self-study';
import { PortalLink } from '../components/PortalLink';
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
  onOpen,
}: {
  item: PublicKnowledgeItem;
  featured: boolean;
  onOpen: (id: string) => void;
}) {
  const [detail, setDetail] = useState<ReadingPreview | null>(null);
  const [failedImage, setFailedImage] = useState('');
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
    <li className={featured ? 'knowledge-feature' : undefined}>
      <PortalLink
        className="knowledge-entry"
        href={'/#/knowledge/' + encodeURIComponent(item.id)}
        onNavigate={() => onOpen(item.id)}
      >
        {featured && (
          <div className="knowledge-art" aria-hidden="true">
            {cover && cover !== failedImage ? (
              <img alt="" src={cover} onError={() => setFailedImage(cover)} />
            ) : (
              <svg viewBox="0 0 280 172" fill="none" strokeLinecap="round" strokeLinejoin="round">
                <path
                  d="M37 50Q89 40 140 65Q191 40 243 50V140Q190 132 140 155Q90 132 37 140Z"
                  fill="#227588"
                />
                <path d="M46 35Q95 29 140 55V145Q90 119 46 126Z" fill="#fff" />
                <path d="M234 35Q185 29 140 55V145Q190 119 234 126Z" fill="#c6e8ed" />
                <path
                  d="M64 60L113 69M64 78L104 86M64 96L111 105M163 110L184 83L194 95L219 61"
                  stroke="#286183"
                  strokeWidth="6"
                />
                <path d="M182 16V76L197 62L212 71V9Z" fill="#ffb452" />
              </svg>
            )}
          </div>
        )}
        <div className="knowledge-copy">
          <div className="knowledge-meta">
            {(item as PublicKnowledgeItem & { featured?: boolean }).featured && (
              <span>Рекомендуем</span>
            )}
            {status && <span>{status}</span>}
            <span>{lessonCount(item.lessonCount)}</span>
            {!!minutes && study?.latestNumber === preview?.versionNumber && (
              <span>
                {lessons?.every((l) => l.estimatedMinutes) ? 'Около' : 'От'} {minutes} мин
              </span>
            )}
          </div>
          <h2>{item.title}</h2>
          {item.summary && <p>{item.summary}</p>}
          <div className="knowledge-byline">
            <span>{item.isAuthor ? 'Ваш курс' : item.authorName}</span>
            <strong>{study?.enrolled ? 'Продолжить' : 'Открыть курс'} →</strong>
          </div>
        </div>
      </PortalLink>
    </li>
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
  const [shelf, setShelf] = useState<Shelf | 'mine'>('all');
  const [openId, setOpenId] = useState<string>();
  const post = courseId?.startsWith('post-');
  const showCourses = !!courseId || shelf === 'all' || shelf === 'course';
  const [items, setItems] = useState<PublicKnowledgeItem[]>([]);
  const [course, setCourse] = useState<ReadingPreview | null>(null);
  const [offset, setOffset] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (post || !showCourses) return;
    let current = true;
    setBusy(true);
    setError(null);
    setCourse(null);
    if (courseId) {
      void api.publicKnowledgeCourse(courseId).then((result) => {
        if (!current) return;
        setBusy(false);
        if (result.ok) setCourse(result.data);
        else
          setError(
            result.status === 404
              ? 'Курс больше не опубликован или недоступен.'
              : 'Не удалось загрузить курс.',
          );
      });
    } else {
      void api.publicKnowledge(offset).then((result) => {
        if (!current) return;
        setBusy(false);
        if (result.ok) {
          setItems(result.data.items);
          setNextOffset(result.data.nextOffset);
        } else setError('Не удалось загрузить знания.');
      });
    }
    return () => {
      current = false;
    };
  }, [courseId, offset, reload, post, showCourses]);
  if (post && courseId) return <PostPage key={courseId} id={courseId.slice(5)} onBack={onBack} />;
  return (
    <main className="portal-content knowledge-page" id="main-content" tabIndex={-1}>
      {courseId ? (
        <PortalLink href="/#/knowledge" onNavigate={onBack}>
          ‹ Все знания
        </PortalLink>
      ) : null}
      <div className="knowledge-title">
        <h1>{course?.title ?? 'Знания'}</h1>
        {!courseId && <PortalLink href="/#/learning?view=self">Моё обучение →</PortalLink>}
      </div>
      {!courseId && (
        <>
          <nav className="kd-bar kd-tabs" aria-label="Разделы знаний">
            {(
              [
                ['all', 'Все'],
                ['course', 'Курсы'],
                ['article', 'Статьи'],
                ['news', 'Новости'],
                ['mine', 'Мои публикации'],
                ['messages', 'Уведомления'],
              ] as const
            ).map(([id, title]) => (
              <button
                key={id}
                aria-pressed={shelf === id}
                onClick={() => {
                  if (id !== shelf)
                    requestPortalNavigation(
                      () => true,
                      () => {
                        setOpenId(undefined);
                        setOffset(0);
                        setShelf(id);
                      },
                    );
                }}
              >
                {title}
              </button>
            ))}
          </nav>
          {shelf === 'mine' ? (
            <Suspense fallback={<p role="status">Загружаем публикации…</p>}>
              <OwnPublications openId={openId} />
            </Suspense>
          ) : (
            shelf !== 'course' && (
              <Editorial
                key={shelf}
                filter={shelf}
                onOpen={onOpen}
                onManage={(id) => {
                  setOpenId(id);
                  setShelf('mine');
                }}
              />
            )
          )}
        </>
      )}
      {courseId && course?.summary && <p className="knowledge-intro">{course.summary}</p>}
      {showCourses && error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => setReload((n) => n + 1)}>
            Повторить
          </button>
        </p>
      ) : null}
      {!showCourses ? null : busy ? (
        <p role="status">Загружаем…</p>
      ) : !error && !courseId ? (
        <>
          {items.length ? (
            <ul className="knowledge-catalogue">
              {items.map((item, index) => (
                <CourseEntry key={item.id} item={item} featured={index === 0} onOpen={onOpen} />
              ))}
            </ul>
          ) : (
            <p role="status">Публичных курсов пока нет.</p>
          )}
          <div className="knowledge-pagination">
            {offset > 0 ? (
              <button type="button" onClick={() => setOffset(Math.max(0, offset - 24))}>
                Предыдущие
              </button>
            ) : null}
            {nextOffset !== null ? (
              <button type="button" onClick={() => setOffset(nextOffset)}>
                Следующие
              </button>
            ) : null}
          </div>
        </>
      ) : null}
      {!busy && !error && course && courseId ? (
        <>
          {' '}
          <KnowledgeReader
            key={courseId}
            course={course}
            courseId={courseId}
            onReload={() => setReload((n) => n + 1)}
          />{' '}
          <Report key={courseId} id={courseId} />
        </>
      ) : null}
    </main>
  );
}
