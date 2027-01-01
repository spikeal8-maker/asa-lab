import { useRef, useState, useEffect, useMemo } from 'react';
import { registerEditorLeaveGuard } from '../creator-portal/portal-navigation-guard';
import { KnowledgeComposer } from '../learning/KnowledgeComposer';
import { ArticleBody, StoryHeader } from '../learning/knowledge-editorial';
import { KnowledgeTile } from '../learning/KnowledgeTile';
import { KnowledgeCover } from '../learning/KnowledgeCover';
import { parseStoryMedia } from '../learning/knowledge-composer-text';
import {
  command,
  decisions,
  kinds,
  states,
  uploadKnowledgeMedia,
  knowledgeMediaUrl,
  type Draft,
  type Entry,
} from '../learning/knowledge-desk';
import './knowledge-editor.css';

type Context = {
  onAccessDenied: () => void;
  back: () => void;
  done: (message: string, createdId?: string) => void;
};
export function Editor({
  initial,
  entry,
  back,
  done,
}: Context & { initial: Draft; entry?: Entry }) {
  const [draft, setDraft] = useState(initial),
    [preview, setPreview] = useState(false),
    [saving, setSaving] = useState(false),
    [uploading, setUploading] = useState(false),
    [coverBusy, setCoverBusy] = useState(false),
    [error, setError] = useState('');
  const busy = saving || uploading || coverBusy;
  const course = draft.kind === 'course';
  const live = entry?.state === 'published';
  const changed =
    draft.title !== initial.title ||
    draft.summary !== initial.summary ||
    draft.body !== initial.body ||
    draft.cover !== initial.cover;
  useEffect(() => {
    if (!changed && !busy) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const unregister = registerEditorLeaveGuard({
      needsSave: () => true,
      request: (proceed) => {
        if (!busy && window.confirm('Выйти без сохранения изменений?')) proceed();
      },
    });
    window.addEventListener('beforeunload', warn);
    return () => {
      unregister();
      window.removeEventListener('beforeunload', warn);
    };
  }, [changed, busy]);

  const coverInput = useRef<HTMLInputElement>(null);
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
  const circuit = draft.body.includes('[[lamp]]');
  const item = {
    kind: draft.kind,
    title: draft.title || 'Без названия',
    summary: draft.summary,
    cover,
    body: draft.body,
    circuit,
    authorName: entry?.authorName ?? 'Вы',
    date: entry?.date ?? new Date().toISOString(),
  };
  async function chooseCover(file: File) {
    setCoverBusy(true);
    setError('');
    try {
      if (file.size > 20000000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
        throw new Error('Для обложки выберите PNG, JPEG или WebP до 20 МБ.');
      const id = await uploadKnowledgeMedia('image', file);
      setDraft((value) => ({ ...value, cover: id }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось загрузить обложку.');
    } finally {
      setCoverBusy(false);
    }
  }
  async function save() {
    if (busy) return;
    if (draft.title.trim().length < 3)
      return setError('Введите заголовок длиной от трёх символов.');
    if (!course && (draft.body.trim().length < 10 || draft.body.length > 50000))
      return setError('Содержимое публикации должно занимать от 10 до 50 000 знаков.');
    setSaving(true);
    setError('');
    const result = await command(course ? 'describe' : entry ? 'edit' : 'create', {
      ...draft,
      ...(entry ? { id: entry.id, revision: entry.revision } : {}),
    });
    setSaving(false);
    if (result.ok)
      done(
        entry
          ? course
            ? decisions.describe
            : decisions.edit
          : 'Черновик сохранён. Проверьте материал перед публикацией.',
        entry?.id ?? result.data.id,
      );
    else if (result.status === 403 || result.status === 401)
      setError(
        'Сохранить не удалось. Проверьте вход и права автора. Текст остался в форме, его можно скопировать.',
      );
    else setError(result.error.message);
  }
  return (
    <section className="ke-editor" aria-label="Редактор публикации">
      <div className="kd-bar ke-top">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (!changed || window.confirm('Выйти без сохранения изменений?')) back();
          }}
        >
          ‹ Назад
        </button>
        <h2>
          {kinds[draft.kind]} · {entry ? states[entry.state] : 'черновик'}
        </h2>
        <button
          type="button"
          aria-pressed={preview}
          disabled={busy}
          onClick={() => setPreview(!preview)}
        >
          {preview ? 'К редактированию' : 'Предпросмотр'}
        </button>
        <button type="button" className="kd-primary" disabled={busy} onClick={() => void save()}>
          {saving
            ? 'Сохраняем…'
            : live
              ? 'Обновить публикацию'
              : entry
                ? 'Сохранить изменения'
                : 'Сохранить черновик'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div hidden={preview}>
        <div className="ke-fields">
          <div className="ke-intro">
            <label>
              Заголовок
              <input
                readOnly={saving}
                placeholder={
                  course
                    ? 'Название курса'
                    : draft.kind === 'article'
                      ? 'Название статьи'
                      : 'Заголовок новости'
                }
                value={draft.title}
                maxLength={180}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
            </label>
            <label>
              Краткое описание
              <textarea
                rows={3}
                readOnly={saving}
                placeholder="Что читатель увидит в ленте"
                maxLength={400}
                value={draft.summary}
                onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
              />
            </label>
          </div>
          <div className="ke-cover">
            <button
              type="button"
              className="ke-upload"
              disabled={busy}
              onClick={() => coverInput.current?.click()}
            >
              <KnowledgeCover kind={draft.kind} cover={cover} circuit={circuit} />
              <span>
                {coverBusy ? 'Загрузка…' : cover ? 'Заменить обложку' : 'Загрузить обложку'}
              </span>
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
            {draft.cover && (
              <button
                type="button"
                className="ke-clear"
                disabled={busy}
                onClick={() => setDraft({ ...draft, cover: '' })}
              >
                {images.length ? 'Автовыбор обложки' : 'Убрать обложку'}
              </button>
            )}
            {images.length > 0 && (
              <div className="ke-gallery" role="group" aria-label="Обложка из публикации">
                {images.map((id, i) => (
                  <button
                    type="button"
                    key={id}
                    disabled={busy}
                    aria-pressed={cover === id}
                    aria-label={'Выбрать обложку ' + (i + 1)}
                    onClick={() => setDraft({ ...draft, cover: id })}
                  >
                    <img alt="" loading="lazy" src={knowledgeMediaUrl(id) + '?width=640'} />
                  </button>
                ))}
              </div>
            )}
          </div>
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
      {preview && (
        <div className={'ke-preview' + (course ? ' ke-course' : '')}>
          <aside>
            <h3>В ленте</h3>
            <div className="kt-card">
              <KnowledgeTile item={item} action={course ? 'Открыть курс' : 'Читать'} />
            </div>
          </aside>
          {!course && (
            <article className="kd-article">
              <StoryHeader post={item} />
              <ArticleBody body={draft.body} />
            </article>
          )}
        </div>
      )}
    </section>
  );
}
