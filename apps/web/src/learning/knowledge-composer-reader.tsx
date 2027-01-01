import { useState } from 'react';
import { InteractiveLesson } from '../components/InteractiveLesson';
import { LocalLessonVideo } from '../components/LessonVideo';
import { packageSuffix } from './interactive-package';
import { knowledgeMediaUrl } from './knowledge-desk';
import { readInline, type Embed } from './knowledge-composer-text';
import './knowledge-composer-reader.css';

export { parseStoryMedia } from './knowledge-composer-text';

export function StoryText({ text }: { text: string }) {
  return (
    <>
      {readInline(text).map(({ text, mark, url }, index) => {
        if (url)
          return (
            <a key={index} target="_blank" rel="noopener noreferrer" href={url}>
              {text}
            </a>
          );
        switch (mark) {
          case '**':
            return <strong key={index}>{text}</strong>;
          case '*':
            return <em key={index}>{text}</em>;
          case '***':
            return (
              <strong key={index}>
                <em>{text}</em>
              </strong>
            );
          case '\u0060':
            return <code key={index}>{text}</code>;
          default:
            return text;
        }
      })}
    </>
  );
}

export function StoryMedia({ kind, id, caption }: Embed) {
  const [failed, setFailed] = useState('');
  const src = knowledgeMediaUrl(id);
  const title = caption || (kind === 'image' ? 'Иллюстрация' : 'Видео');
  if (kind === 'html') {
    return (
      <InteractiveLesson
        key={id}
        src={src}
        name={(caption || 'Упражнение') + packageSuffix}
        id={id}
      />
    );
  }
  return (
    <figure className="kd-story-media">
      {failed === id ? (
        <p role="status">
          Не удалось загрузить {kind === 'image' ? 'изображение' : 'видео'}.{' '}
          {kind === 'video' &&
          !document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"') ? (
            'Для воспроизведения нужен браузер с поддержкой MP4 (H.264).'
          ) : (
            <button type="button" onClick={() => setFailed('')}>
              Повторить
            </button>
          )}
        </p>
      ) : kind === 'image' ? (
        <img
          key={id}
          src={src}
          alt={title}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(id)}
        />
      ) : (
        <LocalLessonVideo
          key={id}
          blockId={id}
          src={src}
          title={title}
          preload="none"
          onError={() => setFailed(id)}
        />
      )}
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}
