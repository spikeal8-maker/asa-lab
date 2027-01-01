import { useEffect, useRef, useState } from 'react';
import { api, type PublicKnowledgeItem } from '../api';
import { PortalLink } from '../components/PortalLink';
import { KnowledgeCover } from '../learning/KnowledgeCover';
import { publicProjectsApi, type PublicProject } from '../projects-public/api';
import { PublicProjectCard } from '../projects-public/PublicProjectCard';
import { HomeShelf } from './HomeShelf';
import { desk, kinds, type Card } from '../learning/knowledge-desk';

type HomeItem = (PublicKnowledgeItem & { featured?: boolean }) | Card;
function timestamp(item: HomeItem) {
  return Date.parse('date' in item ? (item.orderDate ?? item.date) : item.publishedAt);
}

export function KnowledgeCard({
  item,
  onOpen,
}: {
  item: HomeItem;
  onOpen: (id: string) => void;
}): JSX.Element {
  const post = 'kind' in item;
  const id = post ? 'post-' + item.id : item.id;
  const lessons = post ? 0 : item.lessonCount;
  const form = new Intl.PluralRules('ru').select(lessons);
  return (
    <li className="home-public-card">
      <PortalLink href={`/#/knowledge/${encodeURIComponent(id)}`} onNavigate={() => onOpen(id)}>
        <span className="home-knowledge-cover" aria-hidden="true">
          <KnowledgeCover
            kind={post ? item.kind : 'course'}
            cover={item.cover}
            circuit={post && item.circuit}
          />
          <span>
            {post ? (
              kinds[item.kind]
            ) : (
              <>
                Курс · {lessons} {form === 'one' ? 'урок' : form === 'few' ? 'урока' : 'уроков'}
              </>
            )}
          </span>
        </span>
        <strong>{item.title}</strong>
        <span>{!post && item.isAuthor ? 'Ваш курс' : item.authorName}</span>
        {!post && item.enrollmentOpen !== undefined ? (
          <span>{item.enrollmentOpen ? 'Бесплатная запись' : 'Только просмотр'}</span>
        ) : null}
      </PortalLink>
    </li>
  );
}

export function HomePublicShelves({
  onGallery,
  onWork,
  onKnowledge,
  onCourse,
}: {
  onGallery: () => void;
  onWork: (id: string) => void;
  onKnowledge: () => void;
  onCourse: (id: string) => void;
}): JSX.Element {
  const root = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [reload, setReload] = useState(0);
  const [works, setWorks] = useState<readonly PublicProject[] | null>(null);
  const [knowledge, setKnowledge] = useState<HomeItem[] | null>(null);
  const [workError, setWorkError] = useState(false);
  const [knowledgeError, setKnowledgeError] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '240px' },
    );
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    setWorks(null);
    setKnowledge(null);
    setWorkError(false);
    setKnowledgeError(false);
    void publicProjectsApi.list().then((result) => {
      if (!current) return;
      if (result.ok && Array.isArray(result.data?.items)) setWorks(result.data.items.slice(0, 10));
      else setWorkError(true);
    });
    void Promise.all([
      api.publicKnowledge(0, 10),
      desk<{ items: Card[] }>('feed', { filter: 'all' }),
    ]).then(([courses, posts]) => {
      if (!current) return;
      const cards: HomeItem[] = [
        ...(courses.ok ? courses.data.items : []),
        ...(posts.ok ? posts.data.items : []),
      ];
      cards.sort(
        (a, b) => Number(!!b.featured) - Number(!!a.featured) || timestamp(b) - timestamp(a),
      );
      setKnowledge(cards.slice(0, 10));
      if (!courses.ok || !posts.ok) setKnowledgeError(true);
    });
    return () => {
      current = false;
    };
  }, [visible, reload]);
  const unavailable = (error: boolean, empty: boolean, loading: boolean): JSX.Element | null =>
    error ? (
      <p className="home-shelf-state" role="alert">
        Не удалось загрузить.{' '}
        <button type="button" onClick={() => setReload((n) => n + 1)}>
          Повторить
        </button>
      </p>
    ) : empty ? (
      <p className="home-shelf-state">Здесь появятся новые публикации.</p>
    ) : loading ? (
      <p className="home-shelf-state" role="status">
        Загружаем публикации…
      </p>
    ) : null;
  return (
    <div ref={root} className="home-public-shelves">
      <section className="home-community-shelf" aria-labelledby="home-community-title">
        <div className="creator-module-heading">
          <div className="home-community-heading">
            <h2 id="home-community-title">Проекты сообщества</h2>
            <p>Работы пользователей платформы</p>
          </div>
          <PortalLink href="/#/explore" onNavigate={onGallery}>
            Все <span aria-hidden="true">›</span>
          </PortalLink>
        </div>
        {unavailable(workError, works?.length === 0, works === null)}
        {works?.length ? (
          <HomeShelf label="Проекты сообщества">
            {works.map((item) => (
              <PublicProjectCard
                key={`${item.publicationId}:${item.revisionId}`}
                publication={item}
                onOpen={onWork}
                headingLevel={3}
              />
            ))}
          </HomeShelf>
        ) : null}
      </section>
      <section aria-labelledby="home-knowledge-title">
        <div className="creator-module-heading">
          <h2 id="home-knowledge-title">Новое в знаниях</h2>
          <PortalLink href="/#/knowledge" onNavigate={onKnowledge}>
            Все <span aria-hidden="true">›</span>
          </PortalLink>
        </div>
        {unavailable(knowledgeError, knowledge?.length === 0, knowledge === null)}
        {knowledge?.length ? (
          <HomeShelf label="Новое в знаниях">
            {knowledge.map((item) => (
              <KnowledgeCard key={item.id} item={item} onOpen={onCourse} />
            ))}
          </HomeShelf>
        ) : null}
      </section>
    </div>
  );
}
