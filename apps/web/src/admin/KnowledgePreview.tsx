import { memo, useState, useDeferredValue } from 'react';
import { ArticleBody, StoryHeader } from '../learning/knowledge-editorial';
import { KnowledgeTile } from '../learning/KnowledgeTile';
import type { Draft } from '../learning/knowledge-desk';

const icons = {
  back: 'M20 12H4M11 5l-7 7 7 7',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm7 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  image: 'M4 4h16v16H4zM4 17l5-6 4 5 3-3 4 4M14 9a1 1 0 1 0 2 0 1 1 0 1 0-2 0',
  phone: 'M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2ZM11 18h2',
  desktop: 'M4 3h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V5q0-2 2-2ZM12 17v4M8 21h8',
  split: 'M4 4h16q1 0 1 1v14q0 1-1 1H4q-1 0-1-1V5q0-1 1-1ZM12 4v16M6 8h3M6 11h3',
  check: 'M4 12l5 5L20 6',
  close: 'M6 6l12 12M6 18 18 6',
};
export function EditorIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
    >
      <path d={icons[name]} />
    </svg>
  );
}

const PreviewBody = memo(ArticleBody);
export function KnowledgePreview({
  draft,
  cover,
  authorName,
  date,
  paired,
}: {
  draft: Draft;
  cover: string | null;
  authorName: string;
  date: string;
  paired: boolean;
}) {
  const [tile, showTile] = useState(false);
  const [phone, showPhone] = useState(false);
  const { kind, title, summary, body } = useDeferredValue(draft);
  const course = kind === 'course';
  const item = {
    kind,
    title: title.trim() || 'Без названия',
    summary: summary.trim(),
    cover,
    body,
    circuit: body.includes('[[lamp]]'),
    authorName,
    date,
  };
  const full = !tile && !course;
  return (
    <section
      className={'ke-preview' + (paired ? ' ke-paired' : '')}
      aria-label="Предпросмотр публикации"
    >
      {!course && (
        <div className="ke-modes">
          <div className="ke-switch" role="group" aria-label="Вид публикации">
            <button type="button" aria-pressed={!tile} onClick={() => showTile(false)}>
              {kind === 'article' ? 'Статья' : 'Новость'}
            </button>
            <button type="button" aria-pressed={tile} onClick={() => showTile(true)}>
              В ленте
            </button>
          </div>
          {full && (
            <div className="ke-size" role="group" aria-label="Ширина предпросмотра">
              <button
                type="button"
                aria-label="На компьютере"
                title="На всю ширину"
                aria-pressed={!phone}
                onClick={() => showPhone(false)}
              >
                <EditorIcon name="desktop" />
              </button>
              <button
                type="button"
                aria-label="На телефоне"
                title="На телефоне"
                aria-pressed={phone}
                onClick={() => showPhone(true)}
              >
                <EditorIcon name="phone" />
              </button>
            </div>
          )}
        </div>
      )}
      {full ? (
        <div className={phone ? 'ke-phone' : ''}>
          <article className="kd-article">
            <StoryHeader post={item} />
            <PreviewBody body={body} />
          </article>
        </div>
      ) : (
        <div className="kt-card">
          <KnowledgeTile item={item} action={course ? 'Открыть курс' : 'Читать'} />
        </div>
      )}
    </section>
  );
}
