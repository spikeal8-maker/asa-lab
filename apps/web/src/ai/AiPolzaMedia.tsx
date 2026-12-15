import { useEffect, useRef, useState } from 'react';
import { createAiScopeCall } from './ai-scope-api';
import './ai-polza-media.css';

const titles = { image: 'Изображение', video: 'Видео', '3d': '3D-модель' } as const;
type Kind = keyof typeof titles;
type Model = {
  id: string;
  kind: Kind;
  label: string;
  source: string;
  limit: number;
  defaults: Record<string, string | number | boolean>;
};
type Entry = {
  requestId: string;
  prompt: string;
  model: string;
  label: string;
  kind: Kind;
  status: string;
  sourceId?: string;
  url?: string;
  preview?: string;
  reason?: string;
  createdAt: string;
};
type Call = ReturnType<typeof createAiScopeCall>;
type DialogState = { kind: Kind; model: string; prompt: string; sourceId: string };
const path = (thread: string) => '/api/ai/threads/' + encodeURIComponent(thread) + '/media';
function isList(value: unknown): value is Entry[] {
  return (
    Array.isArray(value) &&
    value.every(
      (j) =>
        j &&
        typeof j.requestId === 'string' &&
        Object.hasOwn(titles, j.kind) &&
        typeof j.status === 'string' &&
        (!j.url || /^https:\/\//.test(j.url)) &&
        (!j.preview || /^https:\/\//.test(j.preview)),
    )
  );
}
export function usePolzaMedia(call: Call, thread: string | null) {
  const [models, setModels] = useState<Model[]>([]);
  const [data, setData] = useState<{ thread: string; items: Entry[] } | null>(null);
  const [form, setForm] = useState<DialogState | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [issue, setIssue] = useState('');
  const [paused, setPaused] = useState(false);
  const lock = useRef(false);
  const receipt = useRef<{ key: string; id: string } | null>(null);
  const serial = useRef(0);
  const current = useRef(thread);
  current.current = thread;
  const items = thread && data?.thread === thread ? data.items : [];
  useEffect(() => {
    let live = true;
    setModels([]);
    setData(null);
    setForm(null);
    receipt.current = null;
    void call<Model[]>('/api/ai/media/models')
      .then((r) => {
        if (live && r.ok && Array.isArray(r.data))
          setModels(
            r.data.filter(
              (m) =>
                m &&
                Object.hasOwn(titles, m.kind) &&
                typeof m.id === 'string' &&
                typeof m.label === 'string',
            ),
          );
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [call]);
  useEffect(() => {
    const version = ++serial.current;
    setPaused(false);
    if (!lock.current) {
      setForm(null);
      setIssue('');
    }
    if (!thread) return;
    void call<Entry[]>(path(thread))
      .then((r) => {
        if (version === serial.current && r.ok && isList(r.data))
          setData({ thread, items: r.data });
      })
      .catch(() => undefined);
    return () => {
      serial.current++;
    };
  }, [call, thread]);
  // An old, manually polled job must not prevent polling a newer order.
  const job = items.filter((j) => j.status === 'processing' || j.status === 'submitting').at(-1);
  async function check(id: string, manual = false) {
    if (!thread || thread !== current.current) return;
    const version = serial.current;
    const r = await call<Entry[]>(path(thread) + '/' + encodeURIComponent(id) + '/status', {
      method: 'POST',
      body: '{}',
    }).catch(() => null);
    if (version !== serial.current) return;
    if (!r?.ok || !isList(r.data)) {
      setPaused(true);
      setIssue(r && !r.ok ? r.error.message : 'Не удалось проверить статус.');
      return;
    }
    if (manual) {
      setPaused(false);
      setIssue('');
    }
    setData({ thread, items: r.data });
  }
  useEffect(() => {
    if (!job || paused || !thread) return;
    if (Date.now() - Date.parse(job.createdAt) > 30 * 60_000) return;
    const timer = setTimeout(() => void check(job.requestId), 8000);
    return () => clearTimeout(timer);
  }, [job, paused, thread]);
  function open(kind: Kind, draft: string, sourceId = '') {
    const model =
      models.find((m) => m.kind === kind && (m.source === 'prompt') === !sourceId) ??
      models.find((m) => m.kind === kind);
    if (!model) return;
    setIssue('');
    setForm({
      kind,
      model: model.id,
      prompt: draft,
      sourceId:
        sourceId || items.filter((i) => i.kind === 'image' && i.url).at(-1)?.requestId || '',
    });
  }
  async function submit(create: () => Promise<string | null>, submitted: (id: string) => void) {
    if (lock.current || !form) return;
    const model = models.find((m) => m.id === form.model);
    if (!model) return;
    const fromImage = model.source !== 'prompt';
    const prompt = fromImage ? '' : form.prompt.trim();
    if (fromImage ? !form.sourceId : !prompt || prompt.length > model.limit) return;
    lock.current = true;
    setSubmitting(true);
    setIssue('');
    try {
      const id = thread ?? (await create());
      if (!id) {
        setIssue('Не удалось создать чат.');
        return;
      }
      const body = { model: model.id, prompt, ...(fromImage ? { sourceId: form.sourceId } : {}) };
      const key = JSON.stringify([id, body]);
      if (receipt.current?.key !== key) receipt.current = { key, id: crypto.randomUUID() };
      const requestId = receipt.current.id;
      const r = await call<Entry[]>(path(id), {
        method: 'POST',
        body: JSON.stringify({ ...body, requestId }),
      });
      if (!r.ok) {
        setIssue(r.error.message);
        return;
      }
      if (current.current !== id && current.current !== null) return;
      if (!isList(r.data) || !r.data.some((item) => item.requestId === requestId)) {
        setIssue('Сервер не подтвердил заказ. Проверьте историю перед новой генерацией.');
        return;
      }
      serial.current++;
      setData({ thread: id, items: r.data });
      setForm(null);
      receipt.current = null;
      setPaused(false);
      submitted(id);
    } catch {
      setIssue(
        'Связь прервалась. Повтор с теми же параметрами проверит этот запрос без второго списания.',
      );
    } finally {
      lock.current = false;
      setSubmitting(false);
    }
  }
  return { models, items, form, setForm, submitting, open, submit, check, issue, paused };
}
type Media = ReturnType<typeof usePolzaMedia>;
export function MediaMenu({
  media,
  draft,
  disabled,
  close,
}: {
  media: Media;
  draft: string;
  disabled: boolean;
  close: () => void;
}) {
  if (!media.models.length) return null;
  return (
    <>
      {(Object.keys(titles) as Kind[])
        .filter((k) => media.models.some((m) => m.kind === k))
        .map((k) => (
          <button
            type="button"
            disabled={disabled}
            key={k}
            onClick={() => {
              media.open(k, draft);
              close();
            }}
          >
            {titles[k]} · Polza
          </button>
        ))}
      <div className="chat-tools-divider" />
    </>
  );
}
export function MediaDialog({
  media,
  create,
  submitted,
  disabled,
}: {
  media: Media;
  create: () => Promise<string | null>;
  submitted: (id: string) => void;
  disabled: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { form, setForm, models, items, submitting } = media;
  const visible = !!form;
  useEffect(() => {
    const dialog = ref.current;
    if (visible && dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, [visible]);
  if (!form) return null;
  const choices = models.filter((m) => m.kind === form.kind);
  const chosen = choices.find((m) => m.id === form.model);
  const pictures = items.filter((i) => i.kind === 'image' && i.url);
  const over = chosen && form.prompt.trim().length > chosen.limit;
  const image = chosen?.source !== 'prompt';
  return (
    <dialog
      ref={ref}
      className="ai-media-dialog"
      aria-label="Генерация Polza"
      onCancel={(e) => {
        e.preventDefault();
        if (!submitting) setForm(null);
      }}
    >
      <header>
        <strong>{titles[form.kind]} · Polza AI</strong>
        <button
          type="button"
          aria-label="Закрыть"
          disabled={submitting}
          onClick={() => setForm(null)}
        >
          ×
        </button>
      </header>
      <label>
        Модель
        <select
          value={form.model}
          disabled={submitting}
          onChange={(e) => setForm({ ...form, model: e.target.value })}
        >
          {choices.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label} · {m.source === 'prompt' ? 'по тексту' : 'по фото'}
            </option>
          ))}
        </select>
      </label>
      {image ? (
        <label>
          Изображение из этого чата
          <select
            value={form.sourceId}
            disabled={submitting}
            onChange={(e) => setForm({ ...form, sourceId: e.target.value })}
          >
            <option value="">Выберите изображение</option>
            {pictures.map((p, i) => (
              <option value={p.requestId} key={p.requestId}>
                {i + 1}. {p.prompt.slice(0, 82)}
              </option>
            ))}
          </select>
          {!pictures.length ? (
            <small>
              Сначала создайте изображение через Polza в этом чате или выберите модель по тексту.
            </small>
          ) : null}
        </label>
      ) : (
        <label>
          Описание
          <textarea
            autoFocus
            rows={5}
            value={form.prompt}
            disabled={submitting}
            onChange={(e) => setForm({ ...form, prompt: e.target.value })}
          />
          <small>
            {form.prompt.length} / {chosen?.limit}
          </small>
        </label>
      )}
      {chosen?.defaults?.duration ? (
        <small>Длительность · {chosen.defaults.duration} с</small>
      ) : null}
      <small>
        Платная генерация по тарифу выбранной модели. Polza AI получит{' '}
        {image ? 'выбранное изображение' : 'только описание'}. Вложения из поля сообщения не
        передаются.
      </small>
      {media.issue ? <p role="alert">{media.issue}</p> : null}
      <button
        type="button"
        className="ai-media-order"
        disabled={
          disabled ||
          submitting ||
          !chosen ||
          (image ? !form.sourceId : !form.prompt.trim() || !!over)
        }
        onClick={() => void media.submit(create, submitted)}
      >
        {submitting ? 'Отправляю…' : 'Создать · платно'}
      </button>
    </dialog>
  );
}
export function MediaResults({ media, disabled }: { media: Media; disabled: boolean }) {
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (media.items.length) bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [media.items.length]);
  return (
    <>
      {media.items.map((j) => (
        <article key={j.requestId} className="ai-media-entry">
          <small>
            {titles[j.kind]} · {j.label} · {new Date(j.createdAt).toLocaleString('ru-RU')}
          </small>
          <p>{j.prompt || '3D по изображению'}</p>
          {j.status === 'completed' && j.url ? (
            <>
              {j.kind === 'video' ? (
                <video controls preload="none" src={j.url} playsInline />
              ) : j.kind === 'image' || j.preview ? (
                <img
                  referrerPolicy="no-referrer"
                  alt={j.prompt || 'Предпросмотр 3D'}
                  loading="lazy"
                  src={j.preview ?? j.url}
                />
              ) : null}
              <div>
                <a target="_blank" rel="noopener noreferrer" href={j.url}>
                  Открыть файл ↗
                </a>
                {j.kind === 'image' &&
                media.models.some((m) => m.kind === '3d' && m.source !== 'prompt') ? (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => media.open('3d', '', j.requestId)}
                  >
                    Создать 3D
                  </button>
                ) : null}
              </div>
              <small>Ссылка Polza временная. Сохраните файл.</small>
            </>
          ) : j.status === 'processing' || j.status === 'submitting' ? (
            <div role="status">
              {media.paused ? media.issue : 'Идёт генерация…'}
              <button type="button" onClick={() => void media.check(j.requestId, true)}>
                Проверить статус
              </button>
            </div>
          ) : (
            <p role="status">
              {j.reason ?? 'Статус не подтверждён. Перед новой генерацией проверьте расходы.'}
            </p>
          )}
        </article>
      ))}
      <div ref={bottom} />
    </>
  );
}
