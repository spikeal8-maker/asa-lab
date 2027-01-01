import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { makeInteractive } from './interactive-package';
import { uploadKnowledgeMedia } from './knowledge-desk';
import { StoryMedia } from './knowledge-composer-reader';
import {
  CalloutIcon,
  callouts,
  isCallout,
  StoryCallout,
  type CalloutKind,
} from './knowledge-composer-callout';
import {
  dropPosition,
  focusAt,
  selectionIn,
  TableField,
  TextField,
} from './knowledge-composer-field';
import {
  type Block,
  type Cursor,
  block,
  cursor,
  isText,
  parseDocument,
  printDocument,
  replaceRuns,
  sliceRuns,
  styles,
  type TextStyle,
  toggleMark,
  updateText,
  visible,
} from './knowledge-composer-model';
import {
  type Mark,
  type Medium,
  parseStoryMedia,
  safeStoryLink,
  storyVideo,
  writeInline,
} from './knowledge-composer-text';
import './knowledge-composer.css';

const files = {
  image: {
    label: 'Изображение',
    accept: 'image/png,image/jpeg,image/webp',
    hint: 'PNG, JPEG или WebP до 20 МБ',
  },
  video: { label: 'Видео', accept: 'video/mp4,.mp4', hint: 'MP4 до 50 МБ' },
  html: {
    label: 'HTML',
    accept: '.html,.htm,.zip',
    hint: 'HTML до 1 МБ или ZIP с index.html до 5 МБ',
  },
};
const paths = {
  image: 'M3 4H21V20H3ZM3 17L9 11L13 15L16 12L21 17M15 8a1 1 0 1 0 2 0a1 1 0 1 0-2 0',
  video: 'M3 4H21V20H3ZM10 8L16 12L10 16Z',
  html: 'M7 7L2 12L7 17M17 7L22 12L17 17M14 4L10 20',
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  undo: 'M3 10H15A6 6 0 0 1 21 16V19M8 5L3 10L8 15',
  redo: 'M21 10H9A6 6 0 0 0 3 16V19M16 5L21 10L16 15',
  table: 'M3 3H21V21H3ZM3 9H21M3 15H21M9 3V21M15 3V21',
  bullet: 'M9 6H21M9 12H21M9 18H21M3 6H4M3 12H4M3 18H4',
  quote: 'M3 13V9L8 4M3 13H10V19H3ZM14 13V9L19 4M14 13H21V19H14Z',
  rule: 'M3 12H21',
  paragraph: 'M14 20V4H9A5 5 0 0 0 9 14H11M10 4V20M14 4H19',
  upload: 'M4 16V20H20V16M12 16V3L7 8M12 3L17 8',
  up: 'M5 11L12 4L19 11M12 4V20',
  down: 'M5 13L12 20L19 13M12 20V4',
  trash: 'M4 6H20M9 6V3H15V6M6 6L7 21H17L18 6M10 10V17M14 10V17',
};
function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      width="18"
      height="18"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

type Snapshot = { rows: Block[]; index: number };
type Edit = 'type' | 'command' | 'history';
interface Props {
  body: string;
  onChange: (value: string) => void;
  onBusy: (busy: boolean) => void;
  disabled: boolean;
  previewing?: boolean;
}
export function KnowledgeComposer({ body, onChange, onBusy, disabled, previewing }: Props) {
  const [snapshot, setSnapshot] = useState<Snapshot>(() => ({
    rows: parseDocument(body),
    index: 0,
  }));
  const { rows, index } = snapshot;
  const row = rows[index]!;
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState('');
  const [link, setLink] = useState<{ text: string; url: string; range: Cursor } | null>(null);
  const [video, setVideo] = useState<{ url: string; position: number; replace: boolean } | null>(
    null,
  );
  const videoFile = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Mark>();
  const [choosing, setChoosing] = useState(false);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLFieldSetElement>(null);
  const selection = useRef(cursor(Infinity));
  const restore = useRef<Cursor>();
  const undo = useRef<Snapshot[]>([]);
  const redo = useRef<Snapshot[]>([]);
  const typing = useRef(0);
  const locked = disabled || !!uploading;
  useLayoutEffect(() => {
    if (choosing)
      root.current
        ?.querySelector<HTMLButtonElement>('.kc-callouts button')
        ?.focus({ preventScroll: true });
  }, [choosing]);
  const text = isText(row);
  const getField = (at: number) =>
    root.current?.querySelector<HTMLElement>('[data-row="' + at + '"] .kc-text');
  function remember() {
    const field = getField(index);
    const range = field && selectionIn(field);
    if (range) selection.current = range;
    return selection.current;
  }
  useLayoutEffect(() => {
    document.addEventListener('selectionchange', remember);
    return () => document.removeEventListener('selectionchange', remember);
  });
  useLayoutEffect(() => {
    if (!restore.current || locked) return;
    const field = getField(index);
    if (field) focusAt(field, restore.current);
    else root.current?.querySelector<HTMLInputElement>('[data-row="' + index + '"] input')?.focus();
    restore.current = undefined;
  }, [snapshot, locked]);

  function apply(next: Snapshot, where?: Cursor, mode: Edit = 'command') {
    setChoosing(false);
    const serialized = printDocument(next.rows);
    if (mode !== 'history') {
      const now = Date.now();
      if (mode !== 'type' || now - typing.current > 750) {
        undo.current.push(snapshot);
        if (undo.current.length > 45) undo.current.shift();
      }
      typing.current = mode === 'type' ? now : 0;
      redo.current = [];
    } else typing.current = 0;
    if (mode !== 'type') {
      setPending(undefined);
      setLink(null);
      setVideo(null);
    }
    setError('');
    restore.current = where;
    if (where) selection.current = where;
    setSnapshot(next);
    onChange(serialized);
  }
  function change(at: number, value: string) {
    const next = rows.slice();
    next[at] = { ...next[at]!, value };
    apply({ rows: next, index: at }, undefined, 'type');
  }
  function history(forward: boolean) {
    const target = (forward ? redo : undo).current.pop();
    if (!target) return;
    (forward ? undo : redo).current.push(snapshot);
    apply(target, cursor(Infinity), 'history');
  }
  function select(at: number) {
    setChoosing(false);
    if (at === index) return;
    typing.current = 0;
    selection.current = cursor();
    setLink(null);
    setVideo(null);
    setPending(undefined);
    setSnapshot({ rows, index: at });
  }
  function splice(at: number, count: number, insert: Block[], active: number, where = cursor()) {
    const next = rows.slice();
    next.splice(at, count, ...insert);
    if (!next.length) next.push(block());
    apply({ rows: next, index: Math.min(active, next.length - 1) }, where);
  }
  function move(delta: number) {
    const next = rows.slice();
    const [target] = next.splice(index, 1);
    next.splice(index + delta, 0, target!);
    apply({ rows: next, index: index + delta }, cursor(Infinity));
  }
  function insert(value: Block | Block[], position = remember().end, target = index) {
    const values = Array.isArray(value) ? value : [value];
    const source = rows[target]!;
    if (isText(source) && source.value && position === 0)
      return splice(target, 0, values, target + values.length - 1);
    if (isText(source) && position > 0 && position < visible(source.value).length) {
      const before = { ...source, value: writeInline(sliceRuns(source.value, 0, position)) };
      const after = block('text', writeInline(sliceRuns(source.value, position)));
      return splice(target, 1, [before, ...values, after], target + values.length);
    }
    const replace = source.kind === 'text' && !source.value;
    const at = replace ? target : target + 1;
    splice(at, replace ? 1 : 0, values, at + values.length - 1);
  }
  function style(kind: TextStyle) {
    if (!isText(row)) return insert(block(kind));
    splice(index, 1, [{ ...row, kind }], index, remember());
  }
  function placeCallout(kind: CalloutKind) {
    // The style selector formats an entire paragraph. The insertion palette
    // instead wraps the selection or inserts at the caret like other media.
    const range = remember();
    if (isCallout(row.kind)) return style(kind);
    if (!text || range.start === range.end) return insert(block(kind));
    const before = writeInline(sliceRuns(row.value, 0, range.start));
    const middle = writeInline(sliceRuns(row.value, range.start, range.end));
    const after = writeInline(sliceRuns(row.value, range.end));
    splice(
      index,
      1,
      [
        ...(before ? [{ ...row, value: before }] : []),
        block(kind, middle),
        ...(after ? [block('text', after)] : []),
      ],
      index + (before ? 1 : 0),
      cursor(visible(middle).length),
    );
  }
  function format(mark: Mark) {
    if (!text) return;
    const range = remember();
    const runs = sliceRuns(row.value, range.start, range.end);
    if (!runs.length) {
      typing.current = 0;
      const inherited =
        sliceRuns(row.value, Math.max(0, range.start - 1), range.start)[0]?.mark ?? '';
      setPending(toggleMark(pending ?? inherited, mark));
      const field = getField(index);
      if (field) focusAt(field, range);
      return;
    }
    const value = replaceRuns(
      row.value,
      range,
      runs.map((run) => (run.url ? run : { text: run.text, mark: toggleMark(run.mark, mark) })),
    );
    splice(index, 1, [{ ...row, value }], index, range);
  }
  function openLink() {
    setChoosing(false);
    if (!text) return;
    setVideo(null);
    setError('');
    let range = remember();
    const value = visible(row.value);
    const selected = sliceRuns(row.value, range.start, range.end);
    let at = 0;
    for (const run of sliceRuns(row.value, 0)) {
      const end = at + run.text.length;
      if (run.url && range.start >= at && range.end <= end) {
        range = cursor(at, end);
        setLink({ text: run.text, url: run.url, range });
        return;
      }
      at = end;
    }
    const label = value.slice(range.start, range.end);
    setLink({ text: label, url: selected[0]?.url ?? (safeStoryLink(label) ? label : ''), range });
  }
  function saveLink(remove = false) {
    if (!link) return;
    const url = link.url.trim(),
      label = link.text.trim();
    if (!label || label.includes(']') || label.length > 160 || (!remove && !safeStoryLink(url))) {
      setError('Укажите подпись до 160 знаков без «]» и адрес сайта с https:// без скобок.');
      return;
    }
    const value = replaceRuns(row.value, link.range, [
      { text: label, mark: '', ...(!remove && { url }) },
    ]);
    splice(index, 1, [{ ...row, value }], index, cursor(link.range.start + label.length));
  }
  function split(at: number, paste?: string) {
    const one = rows[at]!;
    if (!isText(one)) return;
    if (paste && paste.length > 50_000) {
      setError('Слишком большой фрагмент. В публикации может быть до 50 000 знаков.');
      return;
    }
    if (paste && one.kind === 'text' && !one.value && storyVideo(paste)) {
      return saveVideo({ url: paste, position: 0, replace: false });
    }
    const range = remember();
    if (!one.value && one.kind !== 'text' && paste === undefined) return style('text');
    const before = sliceRuns(one.value, 0, range.start);
    const after = sliceRuns(one.value, range.end);
    const parts = (paste ?? '\n')
      .replace(/\r\n?/gu, '\n')
      .replace(/\n{3,}/gu, '\n\n')
      .split('\n');
    const continuation = one.kind === 'number' || one.kind === 'bullet' ? one.kind : 'text';
    const blocks = parts.map((part, i) => {
      const value = writeInline([
        ...(i === 0 ? before : []),
        { text: part, mark: pending ?? '' },
        ...(i === parts.length - 1 ? after : []),
      ]);
      return i === 0 ? { ...one, value } : block(continuation, value);
    });
    const pos = parts.at(-1)!.length + (parts.length === 1 ? range.start : 0);
    splice(at, 1, blocks, at + blocks.length - 1, cursor(pos));
  }
  function keydown(event: KeyboardEvent<HTMLElement>, at: number) {
    if (
      event.nativeEvent.isComposing ||
      !(event.target as HTMLElement).classList.contains('kc-text')
    )
      return;
    const key = event.key.toLowerCase(),
      mod = event.ctrlKey || event.metaKey;
    if (mod && ['b', 'i', 'k', 'z', 'y'].includes(key)) {
      event.preventDefault();
      if (key === 'k') openLink();
      else if (key === 'z' || key === 'y') history(key === 'y' || event.shiftKey);
      else format(key === 'b' ? '**' : '*');
      return;
    }
    if (key === 'enter') {
      event.preventDefault();
      split(at);
      return;
    }
    if (!['backspace', 'delete', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key))
      return;
    setPending(undefined);
    const { start, end } = remember();
    if (start !== end || event.shiftKey) return;
    const backwards = ['backspace', 'arrowup', 'arrowleft'].includes(key);
    if (backwards ? start !== 0 : end !== visible(row.value).length) return;
    const dest = backwards ? at - 1 : at + 1;
    const adjacent = rows[dest];
    if (key === 'backspace' && row.kind !== 'text') {
      event.preventDefault();
      style('text');
    } else if (adjacent && isText(adjacent)) {
      event.preventDefault();
      if (key === 'backspace' || key === 'delete') {
        const first = backwards ? adjacent : row;
        const second = backwards ? row : adjacent;
        const value = writeInline([...sliceRuns(first.value, 0), ...sliceRuns(second.value, 0)]);
        const start = Math.min(at, dest);
        splice(start, 2, [{ ...first, value }], start, cursor(visible(first.value).length));
      } else {
        const field = getField(dest);
        if (field) focusAt(field, cursor(backwards ? Infinity : 0));
      }
    }
  }
  function roomFor(additions: (Medium | 'embed')[]) {
    const kinds = rows
      .flatMap((entry) => {
        const media = entry.kind === 'media' && parseStoryMedia(entry.value);
        return media ? [media.kind] : [];
      })
      .concat(additions);
    if (kinds.length > 40 || kinds.filter((kind) => kind !== 'image').length > 8) {
      setError('Допустимо до 40 вложений, из них до 8 видео и HTML вместе.');
      return false;
    }
    return true;
  }
  function showVideo(url = '') {
    setChoosing(false);
    setError('');
    setLink(null);
    setVideo({ url, position: remember().end, replace: !!url });
  }
  function saveVideo(data: NonNullable<typeof video>) {
    const value = storyVideo(data.url);
    if (!value)
      return setError(
        'Вставьте прямую ссылку на ролик YouTube, VK Видео или RUTUBE, начинающуюся с https://.',
      );
    if (data.replace) {
      const current = parseStoryMedia(row.value);
      if (current?.kind !== 'embed') return;
      splice(
        index,
        1,
        [block('media', value + (current.caption ? ' ' + current.caption : ''))],
        index,
      );
    } else if (roomFor(['embed'])) insert(block('media', value), data.position);
  }
  async function upload(
    picked: File[],
    expected?: Medium,
    target = index,
    position = remember().end,
  ) {
    if (locked || !picked.length) return;
    setError('');
    const jobs = picked.map((file) => {
      const kind: Medium =
        expected ??
        (/\.(zip|html?)$/iu.test(file.name)
          ? 'html'
          : /\.mp4$/iu.test(file.name)
            ? 'video'
            : 'image');
      return { file, kind };
    });
    if (!roomFor(jobs.map((job) => job.kind))) return;
    for (const { file, kind } of jobs) {
      if (
        !file.size ||
        (kind === 'image' &&
          (file.size > 20_000_000 || !/\.(jpe?g|png|webp)$/iu.test(file.name))) ||
        (kind === 'video' &&
          (file.size > 50_000_000 || !file.name.toLowerCase().endsWith('.mp4'))) ||
        (kind === 'html' && (file.size > 5_000_000 || !/\.(zip|html?)$/iu.test(file.name)))
      )
        return setError('«' + file.name + '» · выберите ' + files[kind].hint + '.');
    }
    const ready: Block[] = [];
    onBusy(true);
    setVideo(null);
    try {
      // Preserve file order and keep a single upload in flight, even for large MP4s.
      for (const { file, kind } of jobs) {
        setUploading(
          (jobs.length > 1 ? ready.length + 1 + ' из ' + jobs.length + ' · ' : '') + file.name,
        );
        const id = await uploadKnowledgeMedia(
          kind,
          kind === 'html' ? await makeInteractive(file) : file,
        );
        const value = '[[' + kind + ':' + id + ']]';
        if (!parseStoryMedia(value))
          throw new Error('Не удалось получить вложение. Попробуйте ещё раз.');
        ready.push(block('media', value));
      }
      insert(ready, position, target);
    } catch (cause) {
      if (ready.length) insert(ready, position, target);
      const note = ready.length ? 'Добавлено ' + ready.length + ' из ' + jobs.length + '. ' : '';
      setError(
        note +
          (cause instanceof Error
            ? cause.message
            : 'Не удалось загрузить файл. Повторите попытку.'),
      );
    } finally {
      setUploading('');
      onBusy(false);
    }
  }
  function tool(
    label: string,
    icon: ReactNode,
    action: () => void,
    off = false,
    pressed?: boolean,
  ) {
    return (
      <button
        type="button"
        className="kc-icon"
        aria-label={label}
        title={label}
        aria-pressed={pressed}
        disabled={off}
        onMouseDown={(e) => e.preventDefault()}
        onClick={action}
      >
        {icon}
      </button>
    );
  }
  let order = 0;
  return (
    <fieldset
      className="kc"
      ref={root}
      disabled={locked}
      aria-busy={!!uploading}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const picked = Array.from(e.dataTransfer.files);
        if (!picked.length) return;
        const target = e.target instanceof Element && e.target.closest<HTMLElement>('[data-row]');
        if (target)
          void upload(
            picked,
            undefined,
            Number(target.dataset.row),
            dropPosition(target, e.clientX, e.clientY),
          );
        else void upload(picked);
      }}
    >
      <legend>Содержание</legend>
      <div className="kc-bar">
        <div className="kc-toolbar">
          <div className="kc-tools kc-format" role="group" aria-label="Оформление">
            <select
              aria-label="Тип блока"
              value={text ? row.kind : 'other'}
              onChange={(e) => style(e.target.value as TextStyle)}
            >
              {!text && (
                <option value="other" disabled>
                  Добавить
                </option>
              )}
              {Object.entries(styles).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            {tool(
              'Полужирный',
              <b>Ж</b>,
              () => format('**'),
              !text,
              pending === '**' || pending === '***',
            )}
            {tool(
              'Курсив',
              <i>К</i>,
              () => format('*'),
              !text,
              pending === '*' || pending === '***',
            )}
            {tool('Ссылка', <Icon name="link" />, openLink, !text, !!link)}
            {tool(
              'Код',
              <code>&lt;/&gt;</code>,
              () => format('\u0060'),
              !text,
              pending === '\u0060',
            )}
            <span className="kc-list-tools">
              {tool(
                'Маркированный список',
                <Icon name="bullet" />,
                () => style(row.kind === 'bullet' ? 'text' : 'bullet'),
                false,
                row.kind === 'bullet',
              )}
              {tool(
                'Нумерованный список',
                '1.',
                () => style(row.kind === 'number' ? 'text' : 'number'),
                false,
                row.kind === 'number',
              )}
              {tool(
                'Цитата',
                <Icon name="quote" />,
                () => style(row.kind === 'quote' ? 'text' : 'quote'),
                false,
                row.kind === 'quote',
              )}
            </span>
            <span className="kc-history">
              {tool(
                'Отменить действие',
                <Icon name="undo" />,
                () => history(false),
                !undo.current.length,
              )}
              {tool(
                'Повторить действие',
                <Icon name="redo" />,
                () => history(true),
                !redo.current.length,
              )}
            </span>
          </div>
          <div className="kc-tools kc-inserts" role="group" aria-label="Вставка">
            {(Object.keys(files) as Medium[]).map((kind) => (
              <span key={kind}>
                <button
                  type="button"
                  title={kind === 'video' ? 'YouTube, VK Видео, RUTUBE или MP4' : files[kind].hint}
                  aria-label={files[kind].label}
                  aria-expanded={kind === 'video' ? !!video : undefined}
                  onClick={(event) => {
                    if (kind === 'video') return video ? setVideo(null) : showVideo();
                    (event.currentTarget.nextElementSibling as HTMLInputElement).click();
                  }}
                >
                  <Icon name={kind} />
                  <span>{kind === 'image' ? 'Фото' : files[kind].label}</span>
                </button>
                <input
                  hidden
                  type="file"
                  ref={kind === 'video' ? videoFile : undefined}
                  multiple={kind !== 'html'}
                  aria-label={'Файл · ' + files[kind].label}
                  accept={files[kind].accept}
                  onChange={(event) => {
                    const picked = Array.from(event.target.files ?? []);
                    event.target.value = '';
                    void upload(
                      picked,
                      kind,
                      index,
                      kind === 'video' ? video?.position : undefined,
                    );
                  }}
                />
              </span>
            ))}
            <button
              type="button"
              ref={chooseButton}
              aria-expanded={choosing}
              title="Врезка"
              aria-label="Врезка"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                remember();
                setChoosing(!choosing);
                setVideo(null);
                setLink(null);
                setError('');
              }}
            >
              <CalloutIcon kind="tip" />
              <span>Врезка</span>
            </button>
            <button
              type="button"
              title="Таблица"
              aria-label="Таблица"
              onClick={() => insert(block('table', '|||\n|||\n|||'))}
            >
              <Icon name="table" />
              <span>Таблица</span>
            </button>
            <button
              type="button"
              aria-label="Разделительная линия"
              title="Разделительная линия"
              onClick={() => insert(block('rule', '---'))}
            >
              <Icon name="rule" />
            </button>
            <button type="button" title="Абзац" aria-label="Абзац" onClick={() => insert(block())}>
              <Icon name="paragraph" />
            </button>
          </div>
        </div>
        {choosing && (
          <div
            className="kc-tools kc-callouts"
            role="group"
            aria-label="Виды врезок"
            onBlur={(e) => {
              if (
                e.relatedTarget &&
                !e.currentTarget.contains(e.relatedTarget) &&
                e.relatedTarget !== chooseButton.current
              )
                setChoosing(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setChoosing(false);
                chooseButton.current?.focus();
              }
            }}
          >
            {(Object.keys(callouts) as CalloutKind[]).map((kind) => (
              <button
                type="button"
                key={kind}
                aria-pressed={kind === row.kind}
                data-callout={kind}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => placeCallout(kind)}
              >
                <CalloutIcon kind={kind} />
                {callouts[kind]}
              </button>
            ))}
          </div>
        )}
        {video && (
          <div
            className="kc-video kc-link kc-tools"
            role="group"
            aria-label="Вставка видео"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setVideo(null);
                setError('');
              }
              if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
                e.preventDefault();
                saveVideo(video);
              }
            }}
          >
            <label>
              YouTube, VK Видео или RUTUBE
              <small>Вставьте ссылку на открытый ролик или код плеера VK Видео.</small>
              <input
                autoFocus
                aria-label="Ссылка на видео"
                type="text"
                inputMode="url"
                placeholder="https://…"
                maxLength={4096}
                value={video.url}
                onChange={(e) => {
                  setVideo({ ...video, url: e.target.value });
                  setError('');
                }}
              />
            </label>
            <button type="button" disabled={!video.url.trim()} onClick={() => saveVideo(video)}>
              {video.replace ? 'Обновить ссылку' : 'Вставить видео'}
            </button>
            {!video.replace && (
              <button
                type="button"
                title={files.video.hint}
                onClick={() => videoFile.current?.click()}
              >
                <Icon name="upload" />
                Загрузить MP4
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setVideo(null);
                setError('');
              }}
            >
              Отмена
            </button>
          </div>
        )}
        {link && (
          <div
            className="kc-link kc-tools"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                saveLink();
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                setLink(null);
                setError('');
              }
            }}
          >
            <input
              aria-label="Подпись ссылки"
              placeholder="Подпись"
              maxLength={160}
              value={link.text}
              onChange={(e) => setLink({ ...link, text: e.target.value })}
            />
            <input
              autoFocus
              aria-label="Адрес ссылки"
              placeholder="https://"
              value={link.url}
              maxLength={2056}
              onChange={(e) => setLink({ ...link, url: e.target.value })}
            />
            <button type="button" onClick={() => saveLink()}>
              Применить
            </button>
            {sliceRuns(row.value, link.range.start, link.range.end).some((run) => run.url) && (
              <button type="button" onClick={() => saveLink(true)}>
                Убрать ссылку
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setLink(null);
                setError('');
              }}
            >
              Отмена
            </button>
          </div>
        )}
        {uploading && <span role="status">Загружаем {uploading}…</span>}
        {error && <span role="alert">{error}</span>}
      </div>
      <div className="kc-sheet">
        {rows.map((entry, i) => {
          const media = entry.kind === 'media' && parseStoryMedia(entry.value);
          const field = isText(entry) ? (
            <TextField
              style={entry.kind}
              value={entry.value}
              disabled={locked}
              placeholder={
                isCallout(entry.kind)
                  ? 'Введите текст врезки…'
                  : entry.kind !== 'text'
                    ? styles[entry.kind]
                    : i === 0
                      ? 'Начните писать или добавьте изображение…'
                      : 'Текст'
              }
              onInput={(next, at) => change(i, updateText(entry.value, next, at, pending))}
              onSplit={() => split(i)}
            />
          ) : null;
          order = entry.kind === 'number' ? order + 1 : 0;
          return (
            <div
              key={entry.key}
              className={
                'kc-block kc-' +
                (entry.kind === 'text' ? 'paragraph' : entry.kind) +
                (index === i ? ' is-active' : '')
              }
              data-row={i}
              onMouseDown={() => select(i)}
              onFocus={() => select(i)}
              onKeyDown={(e) => keydown(e, i)}
              onPaste={(e) => {
                if (!(e.target as HTMLElement).classList.contains('kc-text')) return;
                e.preventDefault();
                const picked = Array.from(e.clipboardData.files ?? []);
                if (picked.length) void upload(picked);
                else split(i, e.clipboardData.getData('text/plain'));
              }}
            >
              {entry.kind === 'number' && (
                <span className="kc-marker" aria-hidden="true">
                  {order}.
                </span>
              )}
              {entry.kind === 'bullet' && (
                <span className="kc-marker" aria-hidden="true">
                  •
                </span>
              )}
              {isCallout(entry.kind) ? (
                <StoryCallout kind={entry.kind}>{field}</StoryCallout>
              ) : (
                field
              )}
              {entry.kind === 'table' && (
                <TableField value={entry.value} update={(next) => change(i, next)} />
              )}
              {entry.kind === 'rule' && <hr />}
              {entry.kind === 'lamp' && (
                <div className="kc-lamp">
                  Интерактивная схема фонарика · доступна в предпросмотре
                </div>
              )}
              {media && (
                <>
                  {!previewing && <StoryMedia {...media} editing />}
                  {media.kind === 'embed' && (
                    <button
                      type="button"
                      className="kc-edit-video"
                      onClick={() => showVideo(media.id)}
                    >
                      Изменить ссылку
                    </button>
                  )}
                  <input
                    aria-label="Подпись к вложению"
                    placeholder={
                      media.kind === 'image'
                        ? 'Подпись и описание изображения'
                        : 'Подпись к вложению'
                    }
                    value={entry.value.slice(entry.value.indexOf(']]') + 3)}
                    maxLength={400}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        insert(block());
                      }
                    }}
                    onChange={(e) =>
                      change(i, '[[' + media.kind + ':' + media.id + ']] ' + e.target.value)
                    }
                  />
                </>
              )}
            </div>
          );
        })}
        {!isText(rows.at(-1)!) && (
          <button
            type="button"
            className="kc-continue"
            onClick={() => splice(rows.length, 0, [block()], rows.length)}
          >
            + Продолжить текст
          </button>
        )}
      </div>
      <div className="kc-foot">
        <span>
          Блок {index + 1} из {rows.length}
        </span>
        {(rows.length > 1 || row.kind !== 'text' || !!row.value) && (
          <div className="kc-tools kc-actions" role="group" aria-label="Выбранный блок">
            {tool('Переместить выше', <Icon name="up" />, () => move(-1), index === 0)}
            {tool(
              'Переместить ниже',
              <Icon name="down" />,
              () => move(1),
              index === rows.length - 1,
            )}
            {tool('Удалить блок', <Icon name="trash" />, () => splice(index, 1, [], index))}
          </div>
        )}
        <span role={body.length > 50000 ? 'alert' : undefined}>
          {body.length.toLocaleString('ru-RU')} / 50 000
        </span>
      </div>
    </fieldset>
  );
}
