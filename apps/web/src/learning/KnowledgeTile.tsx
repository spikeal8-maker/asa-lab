import type { ReactNode } from 'react';
import { KnowledgeCover } from './KnowledgeCover';
import { dateLabel, kinds, type Card } from './knowledge-desk';
import './knowledge-tile.css';

export function KnowledgeTile({
  item,
  src,
  meta,
  action,
}: {
  item: Omit<Card, 'id' | 'featured'> & { featured?: boolean | undefined };
  src?: string | undefined;
  meta?: ReactNode;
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
          <strong>
            {action} <span aria-hidden="true">→</span>
          </strong>
        </div>
      </div>
    </>
  );
}
