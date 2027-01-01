import type { ReactNode } from 'react';
import { KnowledgeCover } from './KnowledgeCover';
import { dateLabel, kinds, type Card } from './knowledge-desk';
import './knowledge-tile.css';

export function KnowledgeTile({
  item,
  src,
  meta,
  stats,
  action,
}: {
  item: Omit<Card, 'id' | 'featured'> & { featured?: boolean | undefined };
  src?: string | undefined;
  meta?: ReactNode;
  stats?: { likeCount: number; commentCount: number; liked: boolean } | undefined;
  action: string;
}) {
  return (
    <>
      <KnowledgeCover kind={item.kind} cover={item.cover} circuit={item.circuit} src={src} />
      <div className="kt-copy">
        <div className="kt-meta">
          <span className={'kt-kind kt-' + item.kind}>{kinds[item.kind]}</span>
          {item.featured && <span className="kt-pick">Рекомендуем</span>}
          <time dateTime={item.date}>{dateLabel(item.date)}</time>
        </div>
        <h2>{item.title}</h2>
        {item.summary && <p>{item.summary}</p>}
        {meta && <div className="kt-stats">{meta}</div>}
        <div className="kt-bottom">
          <span>{item.authorName}</span>
          {stats && (stats.likeCount > 0 || stats.commentCount > 0) && (
            <span className="kt-reactions">
              <span
                className={stats.liked ? 'kt-liked' : ''}
                aria-label={'Нравится · ' + stats.likeCount}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 21 3.4 12A5.6 5.6 0 0 1 12 4.9 5.6 5.6 0 0 1 20.6 12Z" />
                </svg>
                {stats.likeCount}
              </span>
              <span aria-label={'Комментарии · ' + stats.commentCount}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10l-6 4v-4a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2Z" />
                </svg>
                {stats.commentCount}
              </span>
            </span>
          )}
          <strong>
            {action} <span aria-hidden="true">→</span>
          </strong>
        </div>
      </div>
    </>
  );
}
