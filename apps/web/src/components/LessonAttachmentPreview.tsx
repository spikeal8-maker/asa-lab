import { observeMaterial } from '../learning/material-progress';
import { InteractiveLesson } from './InteractiveLesson';
import { packageSuffix } from '../learning/interactive-package';
import { useEffect, useState } from 'react';
import './lesson-blocks.css';

function previewKind(file: File) {
  if (['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return 'image';
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  if (extension === 'mp4') return 'video';
  if (extension === 'mp3' || extension === 'wav') return 'audio';
  if (extension === 'pdf') return 'pdf';
  return null;
}

/** Only trusted, typed PDF bytes are passed to the browser's native PDF viewer. */
export function LessonPdfPreview({ blob, title }: { readonly blob: Blob; readonly title: string }) {
  const [preview, setPreview] = useState<{ blob: Blob; url: string } | null>(null);
  useEffect(() => {
    let live = true;
    let url: string | undefined;
    async function load() {
      try {
        if ((await blob.slice(0, 5).text()) !== '%PDF-') throw new Error();
        if (!live) return;
        url = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
        setPreview({ blob, url });
      } catch {
        if (live) setPreview({ blob, url: '' });
      }
    }
    void load();
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [blob]);
  if (preview?.blob !== blob) return <p role="status">Готовим PDF…</p>;
  if (!preview.url) return <p role="status">Не удалось открыть PDF для просмотра.</p>;
  // Portal CSP prohibits object/embed. Only the typed local PDF above reaches this frame.
  if (navigator.pdfViewerEnabled === false) {
    return (
      <p>
        Просмотр PDF в этом браузере недоступен.{' '}
        <a href={preview.url} download={title}>
          {title}
        </a>
      </p>
    );
  }
  return <iframe className="lesson-pdf-preview" src={preview.url} title={title} />;
}

/** The pending attachment is local until the author explicitly saves the material. */
export function LessonAttachmentPreview({
  file,
  uploading,
}: {
  readonly file: File;
  readonly uploading: boolean;
}) {
  const kind = previewKind(file);
  const [percent, setPercent] = useState(0);
  useEffect(() => {
    setPercent(0);
    return observeMaterial(file, setPercent);
  }, [file]);
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null);
  const [failed, setFailed] = useState<File | null>(null);
  useEffect(() => {
    if (!kind || kind === 'pdf' || !URL.createObjectURL) return;
    const url = URL.createObjectURL(file);
    setPreview({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file, kind]);
  if (file.name.endsWith(packageSuffix))
    return <InteractiveLesson key={file.lastModified} name={file.name} file={file} id="preview" />;
  const url = preview?.file === file ? preview.url : undefined;
  return (
    <figure className="lesson-pending-media">
      <figcaption>
        {uploading ? (
          <span role="status">
            <progress aria-label="Сохранение вложения" value={percent || undefined} max={100} />{' '}
            {percent === 100
              ? 'Проверяем и сохраняем файл…'
              : percent
                ? 'Передано ' + percent + '%'
                : 'Сохраняем вложение…'}
          </span>
        ) : (
          <span>
            Файл на устройстве ·{' '}
            {file.size < 1_000_000
              ? Math.ceil(file.size / 1000).toLocaleString('ru-RU') + ' КБ'
              : (file.size / 1_000_000).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) +
                ' МБ'}
          </span>
        )}
      </figcaption>
      {kind === 'pdf' ? <LessonPdfPreview blob={file} title={file.name} /> : null}
      {url && failed !== file ? (
        kind === 'image' ? (
          <img src={url} alt={file.name} onError={() => setFailed(file)} />
        ) : kind === 'video' ? (
          <video
            controls
            playsInline
            preload="metadata"
            src={url}
            aria-label={file.name}
            onError={() => setFailed(file)}
          />
        ) : (
          <audio
            controls
            preload="metadata"
            src={url}
            aria-label={file.name}
            onError={() => setFailed(file)}
          />
        )
      ) : null}
      {failed === file ? (
        <p role="alert">
          Не удалось открыть файл. Проверьте формат{kind === 'video' ? ' MP4 (H.264)' : ''} или
          выберите другой.
          <button type="button" onClick={() => setFailed(null)}>
            Повторить просмотр
          </button>
        </p>
      ) : null}
    </figure>
  );
}
