import { useEffect, useRef, useState } from 'react';
import { InteractiveLesson } from '../components/InteractiveLesson';
import { ExternalLessonVideo, LocalLessonVideo } from '../components/LessonVideo';
import { lessonVideoSource } from './lesson-video';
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

function Illustration({ src, title, fail }: { src: string; title: string; fail: () => void }) {
  const origin = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState(false);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  return (
    <>
      <button
        ref={origin}
        className="kd-enlarge"
        type="button"
        aria-label={'Увеличить изображение · ' + title}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <img src={src} alt={title} loading="lazy" decoding="async" onError={fail} />
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="10" cy="10" r="7" />
          <path d="M7 10H13M10 7V13M15 15L21 21" />
        </svg>
      </button>
      {open && (
        <dialog
          ref={dialog}
          className="kd-zoom"
          aria-label={title}
          onClose={() => {
            setOpen(false);
            setDetail(false);
            origin.current?.focus({ preventScroll: true });
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) e.currentTarget.close();
          }}
        >
          <button type="button" className="kd-zoom-close" onClick={() => dialog.current?.close()}>
            Закрыть ×
          </button>
          <div>
            <button
              type="button"
              aria-label={detail ? 'Уместить в окне' : 'Увеличить масштаб'}
              aria-pressed={detail}
              onClick={() => setDetail(!detail)}
            >
              <img alt={title} src={src} />
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}

export function StoryMedia({ kind, id, caption }: Embed) {
  const [failed, setFailed] = useState('');
  if (kind === 'embed') {
    const source = lessonVideoSource(id);
    if (!source) return null;
    const name = source.provider === 'vk' ? 'VK Видео' : 'RUTUBE';
    const url = new URL(source.embed);
    const href =
      url.searchParams.has('hash') || url.searchParams.has('p')
        ? source.embed
        : source.provider === 'vk'
          ? 'https://vkvideo.ru/video' + source.id
          : 'https://rutube.ru/video/' + source.id + '/';
    return (
      <div className="kd-story-video" data-provider={source.provider}>
        <ExternalLessonVideo
          key={source.embed}
          blockId={source.provider + '-' + source.id}
          source={source}
          href={href}
          title={caption || name}
        />
      </div>
    );
  }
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
        <Illustration key={id} src={src} title={title} fail={() => setFailed(id)} />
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
