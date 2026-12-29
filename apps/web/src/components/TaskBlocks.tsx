import { InteractiveLesson } from './InteractiveLesson';
import { packageSuffix } from '../learning/interactive-package';
import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SafeTaskBlock } from '../api';
import { TaskImageReferenceWindow } from './TaskImageReferenceWindow';
import { lessonVideoSource } from '../learning/lesson-video';
import { isTaskImageLink, taskHtmlSource } from '../learning/task-html';
import { ExternalLessonVideo, LocalLessonVideo, LessonVideoBlockContext } from './LessonVideo';
import { LessonPdfPreview } from './LessonAttachmentPreview';
import { TaskHtmlPreview } from './TaskHtmlPreview';
import './task-blocks.css';

function safeHref(value: string): string | null {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) &&
      url.hostname &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function catalogueMedia(
  value: string | undefined,
  role: 'image' | 'file',
  hash: string,
): value is string {
  const match =
    /^\/api\/(catalogue\/courses|gallery\/knowledge)\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/pins\/[0-9a-f-]{36}\/(image|file)\/([0-9a-f]{64})(\?review=1)?$/.exec(
      value ?? '',
    );
  return (
    match?.[2] === role && match[3] === hash && (!match[4] || match[1] === 'gallery/knowledge')
  );
}

function runMedia(
  value: string | undefined,
  role: 'image' | 'file',
  hash: string,
): value is string {
  const match =
    /^\/api\/learning\/(?:essay|file)\/runs\/[0-9a-f-]{36}\/media\/(image|file)\/([0-9a-f]{64})$/.exec(
      value ?? '',
    );
  return match?.[1] === role && match[2] === hash;
}

export interface TaskImageSelection {
  readonly src: string;
  readonly alt: string;
}

const taskFileTypes: Readonly<Record<string, string>> = {
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  wav: 'audio/wav',
  pdf: 'application/pdf',
  txt: 'text/plain',
  ino: 'text/plain',
  csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  zip: 'application/zip',
  sb3: 'application/x.scratch.sb3',
  stl: 'model/stl',
};

function TaskFile({
  block,
  blockId,
}: {
  readonly blockId: string;
  readonly block: Extract<SafeTaskBlock, { type: 'file' }>;
}) {
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const extension = block.name.split('.').at(-1)?.toLowerCase() ?? '';
  const isPdf = extension === 'pdf';
  const [pdf, setPdf] = useState<Blob | null>(null);
  const [failedPlayer, setFailedPlayer] = useState<string | null>(null);
  const src =
    block.src?.startsWith('/api/learning/activities/') === true ||
    block.src?.startsWith('/api/class-join/course-runs/') === true ||
    catalogueMedia(block.src, 'file', block.contentHash) ||
    runMedia(block.src, 'file', block.contentHash)
      ? block.src
      : `/api/assignments/task-files/${encodeURIComponent(block.contentHash)}`;
  useEffect(() => setUnavailable(false), [src]);
  if (block.name.endsWith(packageSuffix))
    return <InteractiveLesson name={block.name} id={blockId} src={src} />;
  async function download(preview = false): Promise<void> {
    setLoading(true);
    setUnavailable(false);
    try {
      const response = await fetch(src, { credentials: 'same-origin', cache: 'no-store' });
      const contentType = response.headers.get('content-type')?.split(';')[0];
      if (!response.ok || !contentType || contentType !== taskFileTypes[extension])
        throw new Error('file unavailable');
      const blob = await response.blob();
      if (preview && isPdf) {
        setPdf(blob);
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = block.name;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch {
      setUnavailable(true);
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="task-block-file">
      <span className="task-block-file-type">{extension.toUpperCase()}</span>
      <span className="task-block-file-name">{block.name}</span>
      {extension === 'mp4' || extension === 'mp3' || extension === 'wav' ? (
        <div className="course-inline-media">
          {failedPlayer === src ? (
            <p role="status">
              Браузер не смог воспроизвести запись. Можно скачать файл.
              <button type="button" onClick={() => setFailedPlayer(null)}>
                Повторить загрузку
              </button>
            </p>
          ) : extension === 'mp4' ? (
            <LocalLessonVideo
              key={src}
              blockId={blockId}
              preload="none"
              src={src}
              title={block.name}
              onError={() => setFailedPlayer(src)}
            />
          ) : (
            <audio
              key={src}
              controls
              preload="none"
              src={src}
              aria-label={block.name}
              onError={() => setFailedPlayer(src)}
            />
          )}
        </div>
      ) : null}
      <button
        type="button"
        disabled={loading}
        onClick={() => void download()}
        aria-label={`Скачать ${isPdf ? 'PDF' : 'файл'}: ${block.name}`}
      >
        {loading ? 'Загрузка…' : isPdf ? 'Скачать PDF' : 'Скачать файл'}
      </button>
      {isPdf ? (
        <button
          type="button"
          disabled={loading}
          aria-expanded={!!pdf}
          onClick={() => (pdf ? setPdf(null) : void download(true))}
        >
          {pdf ? 'Свернуть PDF' : 'Посмотреть PDF'}
        </button>
      ) : null}
      {pdf ? <LessonPdfPreview blob={pdf} title={block.name} /> : null}
      {unavailable ? (
        <p role="alert">Файл задания недоступен. Обновите задание и попробуйте снова.</p>
      ) : null}
    </div>
  );
}

function TaskImage({
  block,
  onPinImage,
}: {
  readonly block: Extract<SafeTaskBlock, { type: 'image' }>;
  readonly onPinImage?: ((image: TaskImageSelection) => void) | undefined;
}) {
  const [unavailable, setUnavailable] = useState(false);
  const [original, setOriginal] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [actualSize, setActualSize] = useState(false);
  const [pinned, setPinned] = useState(false);
  const zoomTrigger = useRef<HTMLButtonElement>(null);
  const zoomClose = useRef<HTMLButtonElement>(null);
  const src =
    block.src?.startsWith('/api/learning/activities/') === true ||
    block.src?.startsWith('/api/class-join/course-runs/') === true ||
    catalogueMedia(block.src, 'image', block.contentHash) ||
    runMedia(block.src, 'image', block.contentHash)
      ? block.src
      : `/api/assignments/task-images/${encodeURIComponent(block.contentHash)}`;
  const preview = (width: number) => src + (src.includes('?') ? '&' : '?') + 'preview=' + width;
  useEffect(() => {
    setUnavailable(false);
    setOriginal(false);
    setZoomed(false);
    setActualSize(false);
    setPinned(false);
  }, [src]);

  useEffect(() => {
    if (!zoomed) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeZoom();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoomed]);

  function closeZoom(): void {
    setZoomed(false);
    setActualSize(false);
    zoomTrigger.current?.focus();
  }

  function imageUnavailable(): void {
    setUnavailable(true);
    setZoomed(false);
    setPinned(false);
  }

  return (
    <figure className="task-block-image">
      {unavailable ? (
        <div className="task-block-image-actions">
          <p role="alert">Изображение задания недоступно.</p>
          <button
            type="button"
            onClick={() => {
              setOriginal(true);
              setUnavailable(false);
            }}
          >
            Попробовать снова
          </button>
        </div>
      ) : (
        <>
          <button
            ref={zoomTrigger}
            type="button"
            className="task-block-image-open"
            aria-label={`Открыть крупно: ${block.alt}`}
            onClick={() => setZoomed(true)}
          >
            <picture>
              {!original && <source media="(max-width: 600px)" srcSet={preview(640)} />}
              {!original && <source srcSet={preview(1280)} />}
              <img
                src={src}
                alt={block.alt}
                loading="lazy"
                decoding="async"
                onError={imageUnavailable}
              />
            </picture>
            <span aria-hidden="true" className="task-block-zoom-label">
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <circle cx="10" cy="10" r="7" />
                <path d="m15 15 6 6M7 10h6M10 7v6" />
              </svg>
              Увеличить
            </span>
          </button>
        </>
      )}
      <figcaption className="task-block-image-actions">
        <span>{block.alt}</span>
        {!unavailable && (
          <button
            type="button"
            aria-label={`Закрепить изображение: ${block.alt}`}
            onClick={() => (onPinImage ? onPinImage({ src, alt: block.alt }) : setPinned(true))}
          >
            Закрепить рядом
          </button>
        )}
      </figcaption>
      {zoomed && !unavailable
        ? createPortal(
            <div
              className="task-block-image-lightbox"
              role="dialog"
              aria-modal="true"
              aria-label={`Изображение задания: ${block.alt}`}
              onKeyDown={(event) => {
                if (event.key !== 'Tab') return;
                const controls = Array.from(event.currentTarget.querySelectorAll('button'));
                const index = controls.indexOf(document.activeElement as HTMLButtonElement);
                const direction = event.shiftKey ? -1 : 1;
                controls[(index + direction + controls.length) % controls.length]?.focus();
                event.preventDefault();
              }}
            >
              <div className="task-block-image-zoom-actions">
                <button type="button" onClick={() => setActualSize((value) => !value)}>
                  {actualSize ? 'По размеру экрана' : 'Показать в полном размере'}
                </button>
                <button ref={zoomClose} type="button" autoFocus onClick={closeZoom}>
                  Закрыть
                </button>
              </div>
              <div className={actualSize ? 'task-block-image-full-size' : 'task-block-image-fit'}>
                <img src={src} alt={block.alt} onError={imageUnavailable} />
              </div>
            </div>,
            document.body,
          )
        : null}
      {pinned && !unavailable
        ? createPortal(
            <TaskImageReferenceWindow
              src={src}
              assignmentTitle={block.alt}
              imageAlt={block.alt}
              title="Материал"
              onClose={() => setPinned(false)}
            />,
            document.body,
          )
        : null}
    </figure>
  );
}

/** Ordinary text stays text. A whole HTML block uses only the sandboxed static preview. */
export function TaskBlocks({
  blocks,
  onPinImage,
}: {
  readonly blocks: SafeTaskBlock[];
  readonly onPinImage?: ((image: TaskImageSelection) => void) | undefined;
}): JSX.Element {
  const owner = useContext(LessonVideoBlockContext);
  return (
    <div className="task-blocks" data-testid="task-blocks">
      {blocks.map((block, index) => {
        if (block.type === 'image')
          return <TaskImage key={index} block={block} onPinImage={onPinImage} />;
        const blockId = (owner?.id ?? 'task') + ':' + index;
        if (block.type === 'file')
          return (
            <TaskFile
              key={JSON.stringify([owner?.scope, blockId, block.contentHash, block.src])}
              block={block}
              blockId={blockId}
            />
          );
        if (block.type === 'heading')
          return (
            <h3 key={index} className="task-block-heading">
              {block.text}
            </h3>
          );
        if (block.type === 'paragraph') {
          const source = taskHtmlSource(block.text);
          return source !== null ? (
            <TaskHtmlPreview key={index} source={source} />
          ) : (
            <p key={index} className="task-block-paragraph">
              {block.text}
            </p>
          );
        }
        if (block.type === 'callout')
          return (
            <aside key={index} className="task-block-callout">
              {block.text}
            </aside>
          );
        if (block.type === 'list')
          return (
            <ul key={index} className="task-block-list">
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>{item}</li>
              ))}
            </ul>
          );
        if (block.type === 'link') {
          const href = safeHref(block.href);
          const source = lessonVideoSource(block.href);
          if (href && source)
            return (
              <ExternalLessonVideo
                key={JSON.stringify([owner?.scope, blockId, href])}
                source={source}
                href={href}
                blockId={blockId}
                title={block.text}
              />
            );
          return (
            <p key={index} className="task-block-link">
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  <span>{block.text}</span>
                  {isTaskImageLink(href) ? <small>Открыть изображение</small> : null}
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    width="16"
                    height="16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M4 12 12 4M4 4h8v8" />
                  </svg>
                </a>
              ) : (
                block.text
              )}
            </p>
          );
        }
        return null;
      })}
    </div>
  );
}
