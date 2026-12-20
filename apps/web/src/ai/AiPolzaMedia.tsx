import { mediaOrder } from './ai-media-intent';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createAiScopeCall } from './ai-scope-api';
import { AiImageIntent } from './AiImageIntent';
import { AiActivity } from './AiActivity';
import {
  mediaImageSizes,
  previewRatio,
  type MediaSettingsMap as Settings,
  type MediaOption as Option,
  type MediaValue as Value,
} from './ai-media-size';
import { AiChatIcon } from './AiChatIcon';
import { AiCompactSelect } from './AiCompactSelect';
import { AiImagePrompt } from './AiImagePrompt';
import { GeneratedImagePreview } from './AiGeneratedImage';
import './ai-polza-media.css';
const ModelViewer = lazy(() => import('./AiMediaModelViewer'));

const titles = { image: 'Изображение', video: 'Видео', '3d': '3D-модель', audio: 'Звук' } as const;
const modelLabels = {
  image: 'Модель изображения',
  video: 'Модель видео',
  '3d': 'Модель 3D',
  audio: 'Модель звука',
};
type Kind = keyof typeof titles;
type Model = {
  preferred?: boolean;
  id: string;
  kind: Kind;
  label: string;
  source: string;
  limit: number;
  options?: Option[];
  images?: boolean;
  speech?: boolean;
};
type Form = {
  model: string;
  settings: Settings;
  sourceId?: string | undefined;
  editId?: string | undefined;
  fresh?: boolean;
};
type Entry = {
  settings?: Settings;
  editId?: string;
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

function display(value: string) {
  return (
    value
      .replace(/polza(?:\.ai| ai)?\s*[:·/|-]?/gi, '')
      .replace(/^[\s·/-]+|[\s·/-]+$/g, '')
      .trim() || 'Модель'
  );
}
function normalizedSettings(m: Model, settings: Settings = {}) {
  const valid: Settings = {};
  for (const option of m.options ?? []) {
    const v = settings[option.key];
    if (v !== undefined && option.values.includes(v)) valid[option.key] = v;
  }
  return valid;
}
export function useChatMedia(
  call: Call,
  thread: string | null,
  draft: string,
  auto = false,
  localImages = false,
  catalogAllowed = true,
) {
  const [models, setModels] = useState<Model[]>([]);
  const [data, setData] = useState<{ thread: string; items: Entry[] } | null>(null);
  const [selection, setForm] = useState<Form | null>(null);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (!draft.trim()) setDismissed(false);
  }, [draft]);
  const [newMesh, setNewMesh] = useState<string | null>(null);
  const [pending, setPending] = useState<Entry | null>(null);
  const submitting = pending !== null;
  const [issue, setIssue] = useState('');
  const [paused, setPaused] = useState(false);
  const lock = useRef(false);
  const receipt = useRef<{ key: string; id: string } | null>(null);
  const serial = useRef(0);
  const current = useRef(thread);
  current.current = thread;
  const items = thread && data?.thread === thread ? data.items : [];

  const catalogSerial = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++catalogSerial.current;
    if (!catalogAllowed) return;
    const r = await call<Model[]>('/api/ai/media/models').catch(() => null);
    if (version !== catalogSerial.current || !r?.ok || !Array.isArray(r.data)) return;
    setModels(
      r.data
        .filter(
          (m) =>
            m &&
            Object.hasOwn(titles, m.kind) &&
            typeof m.id === 'string' &&
            typeof m.label === 'string',
        )
        .map((m) => ({ ...m, label: display(m.label) })),
    );
  }, [call, catalogAllowed]);
  useEffect(() => {
    setNewMesh(null);
    setData(null);
    setForm(null);
    receipt.current = null;
  }, [call]);
  useEffect(() => {
    setModels([]);
    if (!catalogAllowed) {
      setForm(null);
      return;
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      catalogSerial.current++;
      window.removeEventListener('focus', refresh);
    };
  }, [catalogAllowed, refresh]);
  useEffect(() => {
    const version = ++serial.current;
    setPaused(false);
    if (!lock.current) {
      setForm(null);
      setIssue('');
    }
    if (!thread || lock.current) return;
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
      setIssue('Не удалось проверить статус.');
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

  const form: Form | null =
    selection ??
    (auto && !dismissed ? (mediaOrder(draft, models, items, localImages) ?? null) : null);
  const active = models.find((m) => m.id === form?.model);
  const photos = items.filter((i) => i.kind === 'image' && i.url && i.status === 'completed');
  const fromImage = !!active && active.source !== 'prompt';
  const source = photos.find((i) => i.requestId === form?.sourceId);
  const latest = items.at(-1);
  const autoEdit =
    !form?.fresh &&
    !source &&
    latest?.status === 'completed' &&
    latest.model === active?.id &&
    /^(?:пожалуйста[, ]+)?(?:измени|поменяй|переделай|исправь|добавь|убери|сделай (?:его|её|ее|их|это|такой же)|замени|оставь|увеличь|уменьши)(?:[ ,.!?]|$)/iu.test(
      draft.trim(),
    );
  const parent =
    active && !active.speech && !fromImage
      ? items.find(
          (i) =>
            i.requestId === (form?.editId ?? (autoEdit ? latest?.requestId : undefined)) &&
            i.kind === active.kind &&
            i.status === 'completed',
        )
      : undefined;
  const limit = active
    ? active.limit -
      (parent && active.kind !== 'image' ? parent.prompt.length + '\nИзменение: '.length : 0)
    : 3000;
  const busy = job && Date.now() - Date.parse(job.createdAt) < 30 * 60_000;
  const warning = !form
    ? ''
    : !active
      ? 'Модель отключена. Выберите другую.'
      : parent?.kind === 'image' && !active.images
        ? 'Для правки выберите модель, которая принимает исходное фото.'
        : busy
          ? 'Дождитесь завершения генерации.'
          : fromImage && !source
            ? 'Выберите готовое изображение из этого чата.'
            : fromImage && draft.trim()
              ? 'Эта модель принимает только изображение. Уберите текст или выберите другую модель.'
              : draft.trim().length > limit
                ? 'Описание слишком длинное. Лимит с учётом правок — ' + active.limit + ' символов.'
                : '';
  const canSend = !!active && !warning && (fromImage || !!draft.trim());
  function choose(id: string, entry?: Entry, sourceId?: string) {
    setIssue('');
    const m = models.find((i) => i.id === id);
    if (!m) {
      setForm(null);
      return;
    }
    const compatible = entry?.kind === m.kind;
    const last = items.filter((i) => i.model === m.id && i.status === 'completed').at(-1);
    setForm({
      model: m.id,
      settings: normalizedSettings(m, compatible ? entry.settings : last?.settings),
      sourceId:
        m.source !== 'prompt'
          ? (sourceId ?? entry?.sourceId ?? photos.at(-1)?.requestId)
          : m.images
            ? sourceId
            : undefined,
      editId:
        compatible && entry.prompt && !m.speech && m.source === 'prompt'
          ? entry.requestId
          : undefined,
    });
  }
  function clear() {
    setDismissed(!!draft.trim());
    setForm(null);
    setIssue('');
  }
  async function submit(create: () => Promise<string | null>, submitted: (id: string) => void) {
    if (lock.current || !active || !form || !canSend) return;
    const prompt = draft.trim();
    const settings = normalizedSettings(active, form.settings);
    const body = {
      model: active.id,
      prompt,
      settings,
      ...(parent ? { editId: parent.requestId } : source ? { sourceId: source.requestId } : {}),
    };
    lock.current = true;
    setPending({
      ...body,
      requestId: 'pending',
      kind: active.kind,
      label: active.label,
      status: 'submitting',
      createdAt: new Date().toISOString(),
    });
    setIssue('');
    try {
      const id = thread ?? (await create());
      if (!id) {
        setIssue('Не удалось создать чат.');
        return;
      }
      const key = JSON.stringify([id, body]);
      if (receipt.current?.key !== key) receipt.current = { key, id: crypto.randomUUID() };
      const requestId = receipt.current.id;
      const r = await call<Entry[]>(path(id), {
        method: 'POST',
        body: JSON.stringify({ ...body, requestId }),
      });
      if (!r.ok) {
        setIssue(/polza/i.test(r.error.message) ? 'Модель сейчас недоступна.' : r.error.message);
        void refresh();
        return;
      }
      if (current.current !== id && current.current !== null) return;
      if (!isList(r.data) || !r.data.some((item) => item.requestId === requestId)) {
        setIssue('Сервер не подтвердил запрос. Проверьте историю перед новой генерацией.');
        return;
      }
      serial.current++;
      setData({ thread: id, items: r.data });
      if (active.kind === '3d') setNewMesh(requestId);
      setForm(
        !selection
          ? null
          : {
              model: active.id,
              settings,
              ...(fromImage && source ? { sourceId: source.requestId } : {}),
            },
      );
      receipt.current = null;
      setPaused(false);
      submitted(id);
    } catch {
      setIssue(
        'Связь прервалась. Повторите с теми же параметрами, чтобы проверить исходный запрос.',
      );
    } finally {
      lock.current = false;
      setPending(null);
    }
  }

  function options(kind: Kind) {
    return models
      .filter((m) => m.kind === kind)
      .map((m) => ({ value: m.id, label: m.label + (m.source !== 'prompt' ? ' · по фото' : '') }));
  }
  return {
    call,
    thread,
    models,
    items,
    form,
    setForm,
    active,
    choose,
    clear,
    refresh,
    options,
    check,
    photos,
    source,
    fromImage,
    parent,
    submit,
    submitting,
    newMesh,
    pending,
    issue,
    warning,
    canSend,
    paused,
  };
}
type Media = ReturnType<typeof useChatMedia>;
type Props = {
  media: Media;
  disabled: boolean;
  select: (id: string, entry?: Entry, sourceId?: string) => void;
};
export function MediaRows({ media, disabled, select }: Props) {
  return (
    <>
      {(['video', '3d', 'audio'] as const).map((kind) => {
        const options = media.options(kind);
        const first = options[0];
        if (!first) return null;
        const current = media.active?.kind === kind ? media.active.id : 'off';
        return (
          <div className="chat-tools-option-row" key={kind}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => select(current === 'off' ? first.value : current)}
            >
              <AiChatIcon name={kind} size={20} />
              {titles[kind]}
            </button>
            <AiCompactSelect
              label={modelLabels[kind]}
              value={current}
              disabled={disabled}
              onOpen={() => void media.refresh()}
              options={[{ value: 'off', label: 'Выключено' }, ...options]}
              onChange={(id) => select(id)}
            />
          </div>
        );
      })}
    </>
  );
}
export function MediaPicker({ media, disabled, select }: Props) {
  const m = media.active;
  if (!m) return null;
  return (
    <AiCompactSelect
      className="asa-ai-model-picker ai-image-profile-picker"
      label={modelLabels[m.kind]}
      value={m.id}
      options={media.options(m.kind)}
      onChange={(id) => select(id, media.parent, media.source?.requestId)}
      disabled={disabled}
      onOpen={() => void media.refresh()}
    />
  );
}
function label(o: Option, v: Value, i: number) {
  const names: Record<string, string> = {
    auto: 'Авто',
    adaptive: 'Авто',
    standard: 'Стандарт',
    high: 'Высокое',
    low: 'Низкое',
    medium: 'Среднее',
    triangle: 'Треугольники',
    quad: 'Четырёхугольники',
    on: 'Вкл',
    off: 'Выкл',
    true: 'Вкл',
    false: 'Выкл',
  };
  return (
    o.labels?.[i] ??
    (typeof v === 'boolean'
      ? v
        ? 'Вкл'
        : 'Выкл'
      : o.key === 'duration'
        ? v + ' с'
        : (names[String(v)] ?? String(v)))
  );
}
export function MediaSettings({
  media,
  disabled,
  close,
}: {
  media: Media;
  disabled: boolean;
  close: () => void;
}) {
  const { form, active: m, photos, fromImage, parent, source, setForm } = media;
  if (!form) return null;
  const revision = parent ? (
    <button
      type="button"
      disabled={disabled}
      className="chat-media-parent"
      title={parent.prompt}
      aria-label="Убрать связь с предыдущей версией"
      onClick={() => setForm({ ...form, editId: undefined, fresh: true })}
    >
      {parent.kind === 'image' && m?.images ? 'Правка по фото' : 'Версия по описанию'} ×
    </button>
  ) : null;
  if (m?.kind === 'image') {
    const { choices, value, formats, ratio, resize, reshape } = mediaImageSizes(
      m.options ?? [],
      form.settings,
    );
    return (
      <div className="chat-image-context">
        <AiImageIntent
          options={choices}
          value={value}
          disabled={disabled}
          formats={formats}
          ratio={ratio}
          onSize={(id) => setForm({ ...form, settings: resize(id) })}
          onFormat={(id) => setForm({ ...form, settings: reshape(id) })}
          close={close}
        />
        {revision}
        {!parent && source ? (
          <button
            type="button"
            className="chat-media-parent"
            disabled={disabled}
            title={source.prompt}
            aria-label="Убрать исходное фото"
            onClick={() => setForm({ ...form, sourceId: undefined, fresh: true })}
          >
            По фото ×
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <div
      className="chat-image-intent chat-media-intent"
      role="group"
      aria-label="Настройки генерации"
    >
      <div className="chat-media-fields">
        <span>{m ? titles[m.kind] : 'Модель'}</span>
        {revision}
        {!parent && (fromImage || (m?.images && photos.length > 0)) ? (
          <label>
            Основа
            <select
              aria-label="Исходное изображение"
              disabled={disabled}
              value={source?.requestId ?? ''}
              onChange={(e) => setForm({ ...form, sourceId: e.target.value, fresh: true })}
            >
              <option value="" disabled={fromImage}>
                {fromImage ? 'Выбрать фото' : 'Без фото'}
              </option>
              {photos.map((i, n) => (
                <option key={i.requestId} value={i.requestId}>
                  {n + 1}. {i.prompt.slice(0, 48)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {m?.options?.map((o) => {
          const selected = form.settings[o.key] ?? o.initial;
          return (
            <label key={o.key}>
              {o.label}
              <select
                aria-label={o.label}
                disabled={disabled}
                value={selected === undefined ? '' : String(o.values.indexOf(selected))}
                onChange={(e) => {
                  const settings = { ...form.settings };
                  if (e.target.value === '') delete settings[o.key];
                  else settings[o.key] = o.values[Number(e.target.value)]!;
                  setForm({ ...form, settings });
                }}
              >
                {o.initial === undefined ? <option value="">Авто</option> : null}
                {o.values.map((v, i) => (
                  <option value={i} key={i}>
                    {label(o, v, i)}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      </div>
      <button type="button" aria-label="Убрать режим генерации" onClick={close} disabled={disabled}>
        ×
      </button>
    </div>
  );
}
export function MediaResult({
  media,
  item,
  disabled,
  select,
  repeat,
}: Props & { item: Entry; repeat: (i: Entry) => void }) {
  const { status, kind, requestId } = item;
  const [recording, setRecording] = useState<string>();
  const { call, thread } = media;
  const inline = kind === 'audio' && status === 'completed' && !item.url;
  const url = item.url ?? (inline ? recording : undefined);
  const model = media.models.find((m) => m.id === item.model);
  const active = status === 'processing' || status === 'submitting';
  const details =
    model?.options?.flatMap((o) => {
      const v = item.settings?.[o.key];
      return v !== undefined ? [o.label + ' ' + label(o, v, o.values.indexOf(v))] : [];
    }) ?? [];
  const title = [titles[kind], display(item.label), ...details].join(' · ');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!inline || !thread) return;
    let live = true;
    let objectUrl: string | undefined;
    setRecording(undefined);
    setFailed(false);
    const controller = new AbortController();
    void call<{ mime: string; base64: string }>(
      path(thread) + '/' + encodeURIComponent(requestId) + '/recording',
      { signal: controller.signal },
    )
      .then((r) => {
        if (!live) return;
        if (!r.ok || !['audio/wav', 'audio/ogg', 'audio/mpeg', 'audio/flac'].includes(r.data.mime))
          throw Error('Invalid audio');
        const bytes = Uint8Array.from(atob(r.data.base64), (ch) => ch.charCodeAt(0));
        objectUrl = URL.createObjectURL(new Blob([bytes], { type: r.data.mime }));
        setRecording(objectUrl);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [call, thread, requestId, inline]);
  const editor =
    kind === 'image' && !model?.images
      ? media.models.find((m) => m.kind === 'image' && m.images && m.source === 'prompt')
      : model;
  const mesh = media.models.find((m) => m.kind === '3d' && m.source !== 'prompt');
  return (
    <article className="chat-turn chat-turn-assistant">
      <figure className="ai-generated-image chat-media-result">
        {item.prompt ? (
          <AiImagePrompt label={title} prompt={item.prompt} />
        ) : (
          <p className="ai-generated-image-profile">{title}</p>
        )}
        {active ? (
          <AiActivity
            image
            mediaKind={kind}
            aspectRatio={previewRatio(kind, item.settings ?? {})}
          />
        ) : inline && !url ? (
          failed ? null : (
            <p role="status">Загружаем запись…</p>
          )
        ) : status === 'completed' && url ? (
          kind === 'image' ? (
            <GeneratedImagePreview url={url} onError={() => setFailed(true)} />
          ) : kind === 'video' ? (
            <video
              controls
              playsInline
              preload="metadata"
              aria-label="Созданное видео"
              poster={item.preview}
              src={url}
              onError={() => setFailed(true)}
            />
          ) : kind === 'audio' ? (
            <audio
              controls
              preload="metadata"
              aria-label="Созданный звук"
              src={url}
              onError={() => setFailed(true)}
            />
          ) : (
            <Suspense fallback={<p role="status">Загрузка модели…</p>}>
              <ModelViewer
                key={url}
                url={url}
                preview={item.preview}
                initialOpen={media.newMesh === requestId}
              />
            </Suspense>
          )
        ) : (
          <p role="status">
            {item.reason && !/polza/i.test(item.reason)
              ? item.reason
              : status === 'unknown'
                ? 'Статус неизвестен. Проверьте историю перед повтором.'
                : 'Не удалось завершить генерацию.'}
          </p>
        )}
        {failed ? (
          <p role="status">
            {inline
              ? 'Не удалось воспроизвести запись. Обновите чат.'
              : 'Предпросмотр недоступен. Попробуйте открыть файл.'}
          </p>
        ) : null}
        <figcaption className="ai-generated-image-footer">
          <span className="ai-generated-image-actions">
            {active && item !== media.pending ? (
              <button
                type="button"
                aria-label="Проверить статус"
                title="Проверить статус"
                disabled={disabled}
                onClick={() => void media.check(requestId, true)}
              >
                <AiChatIcon name="refresh" size={18} />
              </button>
            ) : null}
            {url ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                download
                aria-label="Открыть файл"
                title="Открыть файл"
              >
                <AiChatIcon name="download" size={18} />
              </a>
            ) : null}
            {model && !active && status !== 'unknown' ? (
              <button
                type="button"
                title="Повторить с теми же настройками"
                aria-label="Повторить с теми же настройками"
                disabled={disabled}
                onClick={() => repeat(item)}
              >
                <AiChatIcon name="refresh" size={18} />
              </button>
            ) : null}
          </span>
          {url && editor?.source === 'prompt' && !editor.speech && item.prompt ? (
            <button type="button" disabled={disabled} onClick={() => select(editor.id, item)}>
              <AiChatIcon name="edit" size={15} />
              Изменить
            </button>
          ) : null}
          {url && kind === 'image' && mesh ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => select(mesh.id, undefined, requestId)}
            >
              <AiChatIcon name="3d" size={15} />В 3D
            </button>
          ) : null}
        </figcaption>
      </figure>
    </article>
  );
}
