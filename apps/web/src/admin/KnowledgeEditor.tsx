import { useRef, useState, useMemo, useEffect, useLayoutEffect } from 'react';
import { KnowledgeComposer } from '../learning/KnowledgeComposer';
import { parseStoryMedia } from '../learning/knowledge-composer-text';
import {
  kinds,
  states,
  uploadKnowledgeMedia,
  knowledgeMediaUrl,
  type Draft,
  type Entry,
  type Access,
} from '../learning/knowledge-desk';
import { useKnowledgeDraft } from './useKnowledgeDraft';
import { EditorIcon, KnowledgePreview } from './KnowledgePreview';
import './knowledge-editor.css';

type Context = {
  onAccessDenied: () => void;
  back: () => void;
  done: (message: string, createdId?: string) => void;
};
function Headline({
  title,
  text,
  disabled,
  update,
}: {
  title: boolean;
  text: string;
  disabled: boolean;
  update: (value: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field) return;
    const measure = () => {
      if (!field.clientWidth) return;
      field.style.height = 'auto';
      field.style.height = field.scrollHeight + 'px';
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    let width = field.clientWidth;
    const observer = new ResizeObserver(() => {
      if (field.clientWidth !== width) {
        width = field.clientWidth;
        measure();
      }
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [text]);
  const label = title ? 'Заголовок' : 'Краткое описание';
  return (
    <textarea
      ref={ref}
      aria-label={label}
      rows={1}
      className={title ? 'ke-title' : 'ke-summary'}
      placeholder={title ? label : 'Краткое описание для ленты'}
      maxLength={title ? 180 : 400}
      value={text}
      readOnly={disabled}
      onChange={(e) => update(title ? e.target.value.replace(/[\r\n]+/g, ' ') : e.target.value)}
    />
  );
}
export function Editor({
  initial,
  entry,
  back,
  done,
  access,
}: Context & { initial: Draft; entry?: Entry; access?: Access | undefined }) {
  const [preview, setPreview] = useState(false);
  const [split, setSplit] = useState(false);
  const [confirm, ask] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [coverBusy, setCoverBusy] = useState(false);
  const [gallery, showGallery] = useState(false);
  const [created] = useState(() => new Date().toISOString());
  const container = useRef<HTMLElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const editScroll = useRef(0);
  const feedback = useRef<HTMLDivElement>(null);
  const {
    draft,
    setDraft,
    saved,
    changed,
    error,
    setError,
    busy,
    pending,
    privateDraft,
    save,
    incomplete,
  } = useKnowledgeDraft(initial, entry, uploading || coverBusy, done);
  const saving = !!pending && pending !== 'auto';
  const course = draft.kind === 'course';
  const live = entry?.state === 'published';
  const images = useMemo(
    () =>
      Array.from(
        new Set(
          draft.body.split('\n').flatMap((line) => {
            const media = parseStoryMedia(line);
            return media?.kind === 'image' ? [media.id] : [];
          }),
        ),
      ),
    [draft.body],
  );
  const cover = draft.cover || images[0] || null;
  const canChoose =
    images.length > 1 || (images.length === 1 && !!draft.cover && draft.cover !== images[0]);
  const requirements = [
    access?.requireSummary && !draft.summary.trim() && 'краткое описание',
    access?.requireCover && !cover && 'обложку',
  ].filter(Boolean);
  const missing =
    incomplete ||
    (!course && requirements.length
      ? 'Для публикации добавьте ' + requirements.join(' и ') + '.'
      : '');
  const publish = privateDraft && preview;
  const low = privateDraft && draft.kind === 'article' && access?.canPublishArticle === false;
  const saveLabel = live
    ? 'Обновить публикацию'
    : entry
      ? 'Сохранить изменения'
      : 'Сохранить черновик';
  const status = pending
    ? 'Сохраняем…'
    : uploading || coverBusy
      ? 'Загрузка…'
      : error
        ? 'Нужна проверка'
        : changed
          ? 'Не сохранено'
          : saved.time
            ? 'Сохранено в ' + saved.time
            : entry
              ? states[entry.state]
              : 'Черновик';
  useEffect(() => {
    const node = container.current;
    if (!node) return;
    node.scrollIntoView?.({ block: 'start' });
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (node.clientWidth < 920) setSplit(false);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (confirm || error) feedback.current?.scrollIntoView?.({ block: 'nearest' });
  }, [confirm, error]);
  function togglePreview() {
    ask(false);
    if (!preview) editScroll.current = window.scrollY;
    setPreview(!preview);
    window.requestAnimationFrame?.(() => {
      if (preview) window.scrollTo({ top: editScroll.current });
      else container.current?.scrollIntoView?.({ block: 'start' });
    });
  }
  function leave() {
    if (busy || (changed && !window.confirm('Выйти без сохранения изменений?'))) return;
    if (saved.time && saved.version) done('Черновик сохранён.', saved.version.id);
    else back();
  }
  async function chooseCover(file: File) {
    setCoverBusy(true);
    setError('');
    try {
      if (file.size > 20000000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
        throw new Error('Для обложки выберите PNG, JPEG или WebP до 20 МБ.');
      const id = await uploadKnowledgeMedia('image', file);
      setDraft((value) => ({ ...value, cover: id }));
      showGallery(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось загрузить обложку.');
    } finally {
      setCoverBusy(false);
    }
  }
  const action = publish ? 'Опубликовать' : saveLabel;
  return (
    <section className="ke-editor" aria-label="Редактор публикации" ref={container}>
      <div className="ke-top">
        <button
          type="button"
          className="ke-back"
          title={preview ? 'К редактированию' : 'Назад'}
          aria-label={preview ? 'К редактированию' : 'Назад'}
          disabled={busy}
          onClick={preview ? togglePreview : leave}
        >
          <EditorIcon name="back" />
        </button>
        <div className="ke-status">
          <strong>{preview ? 'Предпросмотр' : kinds[draft.kind]}</strong>
          <span role="status" title={status}>
            {status}
          </span>
        </div>
        {!preview && !course && (
          <button
            type="button"
            className="ke-split"
            aria-pressed={split}
            disabled={busy}
            onClick={() => setSplit(!split)}
            title="Показывать предпросмотр рядом с текстом"
          >
            <EditorIcon name="split" />
            Рядом
          </button>
        )}
        {!preview && (
          <button
            type="button"
            className="ke-show"
            aria-label="Предпросмотр"
            title="Предпросмотр"
            disabled={busy}
            onClick={togglePreview}
          >
            <EditorIcon name="eye" />
            <span>Предпросмотр</span>
          </button>
        )}
        {preview && privateDraft && (
          <button
            type="button"
            className="ke-keep"
            aria-label={saveLabel}
            title={saveLabel}
            disabled={busy || (!changed && !!saved.time)}
            onClick={() => void save('save')}
          >
            <EditorIcon name="check" />
            <span>{saveLabel}</span>
          </button>
        )}
        <button
          type="button"
          className="ke-primary"
          disabled={busy || (publish ? confirm : privateDraft && !!saved.time && !changed)}
          aria-label={action}
          onClick={() => (publish ? ask(true) : void save('save'))}
        >
          <span>{action}</span>
          <span className="ke-short">
            {publish ? 'Опубликовать' : live ? 'Обновить' : 'Сохранить'}
          </span>
        </button>
      </div>
      {(error || confirm || (preview && (low || (missing && (live || privateDraft))))) && (
        <div className="ke-feedback" ref={feedback}>
          {error && <p role="alert">{error}</p>}
          {preview && low && (
            <p>
              Для публикации нужен рейтинг от {access.articleThreshold}. Сейчас у вас{' '}
              {access.rating}. Черновик доступен и без баллов.
            </p>
          )}
          {preview && missing && (live || privateDraft) && <p>{missing}</p>}
          {confirm && (
            <div className="ke-confirm">
              {!missing && (
                <>
                  {' '}
                  <span>Материал станет виден всем в «Знаниях».</span>
                  <button
                    type="button"
                    className="ke-primary"
                    disabled={busy}
                    onClick={() => {
                      ask(false);
                      void save('publish');
                    }}
                  >
                    Подтвердить
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => (missing ? togglePreview() : ask(false))}
              >
                {missing ? 'Дополнить текст' : 'Отмена'}
              </button>
            </div>
          )}
        </div>
      )}
      <div className={split && !preview ? 'ke-work ke-both' : 'ke-work'}>
        <div className="ke-document" hidden={preview}>
          <div className="ke-intro">
            <Headline
              title
              text={draft.title}
              disabled={saving}
              update={(title) => setDraft((current) => ({ ...current, title }))}
            />
            <Headline
              title={false}
              text={draft.summary}
              disabled={saving}
              update={(summary) => setDraft((current) => ({ ...current, summary }))}
            />
            <div className="ke-cover">
              <button
                type="button"
                className="ke-upload"
                disabled={busy}
                onClick={() => coverInput.current?.click()}
              >
                {cover ? (
                  <img alt="" src={knowledgeMediaUrl(cover) + '?width=640'} />
                ) : (
                  <EditorIcon name="image" />
                )}
                {coverBusy ? 'Загрузка…' : cover ? 'Заменить обложку' : 'Добавить обложку'}
              </button>
              <input
                hidden
                ref={coverInput}
                type="file"
                aria-label="Файл обложки"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void chooseCover(file);
                }}
              />
              {canChoose && (
                <button type="button" aria-expanded={gallery} onClick={() => showGallery(!gallery)}>
                  Из текста
                </button>
              )}
              {draft.cover && (
                <button
                  type="button"
                  className="ke-clear"
                  disabled={busy}
                  aria-label={images.length ? 'Автовыбор обложки' : 'Убрать обложку'}
                  title={images.length ? 'Автовыбор обложки' : 'Убрать обложку'}
                  onClick={() => setDraft({ ...draft, cover: '' })}
                >
                  <EditorIcon name="close" />
                </button>
              )}
            </div>
            {gallery && canChoose && (
              <div className="ke-gallery" role="group" aria-label="Обложка из публикации">
                {images.map((id, i) => (
                  <button
                    type="button"
                    key={id}
                    disabled={busy}
                    aria-pressed={cover === id}
                    aria-label={'Выбрать обложку ' + (i + 1)}
                    onClick={() => {
                      setDraft({ ...draft, cover: id });
                      showGallery(false);
                    }}
                  >
                    <img alt="" loading="lazy" src={knowledgeMediaUrl(id) + '?width=640'} />
                  </button>
                ))}
              </div>
            )}
          </div>
          {course ? (
            <p>
              Здесь меняется карточка версии в «Знаниях». Уроки и задания редактируются в исходном
              курсе.
            </p>
          ) : (
            <KnowledgeComposer
              previewing={preview}
              body={draft.body}
              onChange={(body) => setDraft((current) => ({ ...current, body }))}
              disabled={saving || coverBusy}
              onBusy={setUploading}
            />
          )}
        </div>
        {(preview || split) && (
          <KnowledgePreview
            paired={!preview}
            draft={draft}
            cover={cover}
            date={entry?.date ?? created}
            authorName={entry?.authorName || access?.viewerName || 'Вы'}
          />
        )}
      </div>
    </section>
  );
}
