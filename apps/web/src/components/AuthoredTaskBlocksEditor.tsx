import { InteractiveLesson } from './InteractiveLesson';
import { makeInteractive, packageSuffix } from '../learning/interactive-package';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { SafeTaskBlock } from '../api';
import { lessonVideoSource } from '../learning/lesson-video';
import {
  isTaskImageLink,
  MAX_TASK_HTML,
  taskHtmlSource,
  taskHtmlText,
} from '../learning/task-html';
import { LessonAttachmentPreview } from './LessonAttachmentPreview';
import { LocalLessonVideo, ExternalLessonVideo } from './LessonVideo';
import { TaskHtmlPreview } from './TaskHtmlPreview';
import './authored-task-page.css';

const imageFormats = 'image/png,image/jpeg,image/webp';
const attachmentFormats = '.pdf,.docx,.pptx,.xlsx,.txt,.csv,.sb3,.stl,.ino,.zip,.mp4,.mp3,.wav';
const tools = [
  'paragraph',
  'heading',
  'image',
  'video',
  'html',
  'interactive',
  'file',
  'list',
  'callout',
  'link',
] as const;
type Tool = (typeof tools)[number];
const labels = {
  paragraph: 'Текст',
  heading: 'Заголовок',
  image: 'Изображение',
  video: 'Видео',
  html: 'HTML',
  interactive: 'Интерактивный HTML',
  file: 'Файл',
  list: 'Список',
  callout: 'Примечание',
  link: 'Ссылка',
  sample: 'Образец практики',
};
const paths = {
  paragraph: 'M4 5h16M4 10h12M4 15h16M4 20h8',
  heading: 'M5 4v16M18 4v16M5 12h13',
  image:
    'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l5-5 4 4 4-5 5 5M14 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z',
  video: 'M5 4h14q3 0 3 3v10q0 3-3 3H5q-3 0-3-3V7q0-3 3-3Zm5 4.5v7l6-3.5Z',
  interactive: 'M5 4v16l14-8Z',
  html: 'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  file: 'm9 14 8-8a2.2 2.2 0 0 1 3 3L10 19a4.2 4.2 0 0 1-6-6l10-10M7 16l9-9',
  list: 'M4 6h.5M4 12h.5M4 18h.5M9 6h11M9 12h11M9 18h11',
  callout: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5M12 8v.3',
  link: 'M10 14l4-4M8 11l-3 3a4 4 0 0 0 5.7 5.7l3-3M16 13l3-3a4 4 0 0 0-5.7-5.7l-3 3',
  grip: 'M9 5v.5M15 5v.5M9 12v.5M15 12v.5M9 19v.5M15 19v.5',
  up: 'M5 12l7-7 7 7M12 5v14',
  down: 'M5 12l7 7 7-7M12 19V5',
  remove: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  upload: 'M6 9l6-6 6 6M12 3v12M4 15v5h16v-5',
};
function Icon({ name }: { readonly name: keyof typeof paths }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'grip' ? 3 : 1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

function pick(upload: (file: File) => void) {
  return (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) upload(file);
  };
}

function readHtml(
  reader: { current: FileReader | null },
  file: File,
  setProblem: (message: string) => void,
  onChange: (source: string) => void,
) {
  reader.current?.abort();
  const tooLong =
    'До ' + MAX_TASK_HTML.toLocaleString('ru-RU') + ' символов. Разделите код на несколько блоков.';
  if (!/\.html?$/iu.test(file.name)) return setProblem('Выберите файл .html или .htm.');
  if (file.size > MAX_TASK_HTML * 4) return setProblem(tooLong);
  const next = new FileReader();
  reader.current = next;
  next.onerror = () => setProblem('Не удалось прочитать HTML. Вставьте код вручную.');
  next.onload = () => {
    const text = String(next.result);
    if (text.length > MAX_TASK_HTML) return setProblem(tooLong);
    if (!text.trim() || text.includes('\0') || text.includes('\ufffd'))
      return setProblem('Нужен непустой HTML в кодировке UTF-8.');
    setProblem('');
    onChange(text);
  };
  next.readAsText(file);
}

function HtmlEditor({
  source,
  number,
  onChange,
}: {
  readonly source: string;
  readonly number: number;
  readonly onChange: (code: string) => void;
}) {
  const [problem, setProblem] = useState('');
  const reader = useRef<FileReader | null>(null);
  useEffect(() => () => reader.current?.abort(), [source, number]);

  return (
    <>
      <div className="atp-line">
        <label className="atp-upload">
          <Icon name="upload" />
          Импорт .html
          <input
            type="file"
            accept=".html,.htm,text/html"
            aria-label={`Импорт HTML блока ${number}`}
            onChange={pick((file) => readHtml(reader, file, setProblem, onChange))}
          />
        </label>
        <small>
          {source.length.toLocaleString('ru-RU')} / {MAX_TASK_HTML.toLocaleString('ru-RU')}
        </small>
      </div>
      <textarea
        className="atp-field atp-code"
        rows={5}
        aria-label={`HTML-код блока ${number}`}
        placeholder="Вставьте HTML-код или выберите файл .html"
        spellCheck={false}
        maxLength={MAX_TASK_HTML}
        value={source}
        onChange={(event) => {
          setProblem('');
          onChange(event.currentTarget.value);
        }}
        onPaste={(event) => {
          const area = event.currentTarget;
          if (
            source.length -
              (area.selectionEnd - area.selectionStart) +
              event.clipboardData.getData('text/plain').length >
            MAX_TASK_HTML
          ) {
            event.preventDefault();
            setProblem('Код слишком длинный. Разделите его на несколько блоков.');
          }
        }}
      />
      {problem && <small role="alert">{problem}</small>}
      {!source.trim() && (
        <small>
          Скрипты и внешние ресурсы отключены. Видео и изображения добавляйте отдельными блоками.
        </small>
      )}
      {source.trim() && <TaskHtmlPreview source={source} />}
    </>
  );
}

type MediaRole = 'image' | 'file';
type Upload = (file: File, replaceAt?: number) => void;

interface EditorProps {
  readonly invalidBlock?: { index: number; message: string; id: string } | undefined;
  readonly blocks: SafeTaskBlock[] | undefined;
  readonly instructions: string | null;
  readonly disabled: boolean;
  readonly onChange: (blocks: SafeTaskBlock[]) => void;
  readonly onImageUpload: Upload;
  readonly onFileUpload: Upload;
  readonly onBatchUpload?: (files: readonly File[], role?: MediaRole) => void;
  readonly onSampleUpload?: (file: File) => void;
  readonly pendingMedia?: readonly { role: MediaRole; name: string; file?: File }[];
  readonly onRemovePendingMedia?: (role: MediaRole, index: number) => void;
  readonly imageUrl: (contentHash: string) => string;
  readonly fileUrl?: (contentHash: string) => string;
}

function toolOf(block: SafeTaskBlock): Tool {
  if (block.type === 'paragraph' && taskHtmlSource(block.text) !== null) return 'html';
  if (block.type === 'link' && (isTaskImageLink(block.href) || block.text === 'Изображение'))
    return 'image';
  if (block.type === 'link' && (lessonVideoSource(block.href) || block.text === 'Видео'))
    return 'video';
  if (block.type === 'file' && /\.mp4$/iu.test(block.name)) return 'video';
  return block.type;
}

export function AuthoredTaskBlocksEditor({
  invalidBlock,
  blocks,
  instructions,
  disabled,
  onChange,
  onImageUpload,
  onFileUpload,
  onBatchUpload,
  onSampleUpload,
  pendingMedia = [],
  onRemovePendingMedia,
  imageUrl,
  fileUrl,
}: EditorProps): JSX.Element {
  const items = blocks ?? [];
  const limit = instructions?.trim() ? 31 : 32;
  const full = items.length + pendingMedia.length >= limit;
  const [problem, setProblem] = useState('');
  const [failedVideo, setFailedVideo] = useState('');
  const [interactive, setInteractive] = useState(false);
  const [source, setSource] = useState('');
  async function pack(file: File, index?: number) {
    try {
      const packed = await makeInteractive(file);
      setInteractive(false);
      setSource('');
      setProblem('');
      onFileUpload(packed, index);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Не удалось прочитать страницу.');
    }
  }
  const reader = useRef<FileReader | null>(null);
  useEffect(() => () => reader.current?.abort(), [blocks, disabled]);
  const [menu, setMenu] = useState(false);
  const [video, setVideo] = useState(false);
  const [dragging, setDragging] = useState<number | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const sampleInput = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLFieldSetElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<number | null>(null);

  useEffect(() => {
    if (focusNext.current === null) return;
    const next = root.current?.querySelectorAll<HTMLElement>('[data-testid="authored-task-block"]')[
      focusNext.current
    ];
    focusNext.current = null;
    (next?.querySelector<HTMLElement>('.atp-field') ?? next)?.focus();
  }, [blocks, video]);

  useEffect(() => {
    if (menu) root.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:enabled')?.focus();
  }, [menu]);

  function replace(index: number, block: SafeTaskBlock) {
    onChange(items.map((current, position) => (position === index ? block : current)));
  }

  function move(from: number, to: number) {
    if (disabled || from === to || !items[from] || !items[to]) return;
    const reordered = [...items];
    const [block] = reordered.splice(from, 1);
    reordered.splice(to, 0, block!);
    focusNext.current = to;
    onChange(reordered);
  }

  function addFromDevice(files: FileList, role?: MediaRole) {
    if (disabled || full || !files.length) return;
    setProblem('');
    setMenu(false);
    setVideo(false);
    const chosen = Array.from(files);
    if (chosen.length + items.length + pendingMedia.length > limit)
      return setProblem(
        'Свободных блоков на странице — ' +
          (limit - items.length - pendingMedia.length) +
          '. Выберите меньше файлов.',
      );
    if (!role && chosen.some((file) => /\.html?$/iu.test(file.name))) {
      if (chosen.length !== 1) return setProblem('Добавьте страницу HTML отдельно от вложений.');
      readHtml(reader, chosen[0]!, setProblem, (code) => {
        focusNext.current = items.length;
        onChange([...items, { type: 'paragraph', text: taskHtmlText(code) }]);
      });
      return;
    }
    if (chosen.length > 1) {
      if (!onBatchUpload) return setProblem('Выберите один файл.');
      onBatchUpload(chosen, role);
      return;
    }
    const file = chosen[0]!;
    if (role === 'image' || (!role && file.type.startsWith('image/'))) onImageUpload(file);
    else onFileUpload(file);
  }

  function selectFiles(role: MediaRole) {
    return (event: React.ChangeEvent<HTMLInputElement>) => {
      if (event.currentTarget.files) addFromDevice(event.currentTarget.files, role);
      event.currentTarget.value = '';
    };
  }

  function add(type: Tool | 'sample') {
    setProblem('');
    setMenu(false);
    if (disabled || (full && type !== 'sample')) return;
    if (type === 'interactive') {
      setInteractive(true);
      return;
    }
    if (type === 'image') return imageInput.current?.click();
    if (type === 'file') return fileInput.current?.click();
    if (type === 'sample') return sampleInput.current?.click();
    focusNext.current = items.length;
    setInteractive(false);
    setVideo(type === 'video');
    if (type === 'video') return;
    const block: SafeTaskBlock =
      type === 'list'
        ? { type, items: [''] }
        : type === 'link'
          ? { type, text: '', href: '' }
          : type === 'html'
            ? { type: 'paragraph', text: taskHtmlText('') }
            : { type, text: '' };
    onChange([...items, block]);
  }

  function toolsRow(type: Tool | 'sample', inMenu = false) {
    const label = inMenu && type === 'link' ? 'Ссылка на сайт или видео' : labels[type];
    return (
      <button
        key={type}
        type="button"
        className="atp-tool"
        role={inMenu ? 'menuitem' : undefined}
        disabled={full && type !== 'sample'}
        title={
          type === 'file'
            ? 'Документы, архив, аудио или видео до 50 МБ. PDF до 25 МБ'
            : type === 'image'
              ? 'PNG, JPEG или WebP до 20 МБ'
              : undefined
        }
        onClick={() => add(type)}
      >
        <Icon name={type === 'sample' ? 'image' : type} />
        {label}
      </button>
    );
  }

  // The empty video picker is transient. Choosing an MP4 must not save a second, empty link.
  const visible: SafeTaskBlock[] =
    video && !full ? [...items, { type: 'link', text: 'Видео', href: '' }] : items;

  return (
    <fieldset
      className="atp"
      ref={root}
      aria-label="Блоки задания"
      disabled={disabled}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          event.dataTransfer.dropEffect = disabled || full ? 'none' : 'copy';
        }
      }}
      onDrop={(event) => {
        if (
          !event.dataTransfer.files.length ||
          (event.target instanceof HTMLInputElement && event.target.type === 'file')
        )
          return;
        event.preventDefault();
        addFromDevice(event.dataTransfer.files);
      }}
      onPaste={(event) => {
        if (!event.clipboardData.files.length) return;
        event.preventDefault();
        addFromDevice(event.clipboardData.files);
      }}
    >
      <legend className="sr-only">Блоки задания</legend>
      <div className="atp-stack">
        {visible.map((block, index) => {
          const number = index + 1;
          const picking = index === items.length;
          const kind = toolOf(block);
          const media = block.type === 'file' && fileUrl?.(block.contentHash);
          const source = block.type === 'link' && lessonVideoSource(block.href);
          return (
            <section
              key={index}
              className={
                'atp-block' +
                (target === index && dragging !== null && dragging !== target
                  ? dragging < target
                    ? ' atp-after'
                    : ' atp-before'
                  : '')
              }
              data-testid="authored-task-block"
              data-invalid-block={invalidBlock?.index === index ? '' : undefined}
              aria-invalid={invalidBlock?.index === index || undefined}
              aria-describedby={invalidBlock?.index === index ? invalidBlock.id : undefined}
              tabIndex={-1}
              aria-label={`${number}. ${labels[kind]}`}
              onDragOver={(event) => {
                if (disabled || dragging === null || picking) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setTarget(index);
              }}
              onDrop={(event) => {
                if (dragging === null || picking) return;
                event.preventDefault();
                move(dragging, index);
                setDragging(null);
                setTarget(null);
              }}
            >
              {invalidBlock?.index === index && (
                <p id={invalidBlock.id} role="alert" className="compose-field-error">
                  {invalidBlock.message}
                </p>
              )}
              <div className="atp-bar">
                {!picking && items.length > 1 && (
                  <span
                    className="atp-grip"
                    title="Перетащите, чтобы изменить порядок"
                    draggable={!disabled}
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', String(index));
                      setDragging(index);
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setTarget(null);
                    }}
                  >
                    <Icon name="grip" />
                  </span>
                )}
                <strong>
                  {number}. {labels[kind]}
                </strong>
                {!picking && items.length > 1 && (
                  <>
                    <button
                      type="button"
                      aria-label={`Поднять блок ${number}`}
                      title="Выше"
                      disabled={index === 0}
                      onClick={() => move(index, index - 1)}
                    >
                      <Icon name="up" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Опустить блок ${number}`}
                      title="Ниже"
                      disabled={index === items.length - 1}
                      onClick={() => move(index, index + 1)}
                    >
                      <Icon name="down" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  aria-label={`Удалить блок ${number}`}
                  title="Удалить"
                  className="atp-remove"
                  onClick={() =>
                    picking ? setVideo(false) : onChange(items.filter((_, i) => i !== index))
                  }
                >
                  <Icon name="remove" />
                </button>
              </div>
              {block.type === 'image' ? (
                <>
                  <img className="atp-media" src={imageUrl(block.contentHash)} alt={block.alt} />
                  <div className="atp-line">
                    <input
                      className="atp-field"
                      aria-label={`Описание блока ${number}`}
                      placeholder="Подпись к изображению"
                      maxLength={160}
                      value={block.alt}
                      onChange={(event) =>
                        replace(index, { ...block, alt: event.currentTarget.value })
                      }
                    />
                    <label className="atp-upload">
                      Заменить изображение
                      <input
                        type="file"
                        accept={imageFormats}
                        aria-label={`Заменить файл блока ${number}`}
                        onChange={pick((file) => onImageUpload(file, index))}
                      />
                    </label>
                  </div>
                </>
              ) : block.type === 'file' ? (
                <>
                  {media && block.name.endsWith(packageSuffix) && (
                    <InteractiveLesson
                      key={block.contentHash}
                      name={block.name}
                      id="author"
                      src={media}
                    />
                  )}
                  {media && kind === 'video' && (
                    <div className="course-inline-media">
                      {failedVideo === media ? (
                        <p role="status">Не удалось воспроизвести видео.</p>
                      ) : (
                        <LocalLessonVideo
                          blockId={'preview' + index}
                          title={block.name}
                          src={media}
                          preload="metadata"
                          onError={() => setFailedVideo(media)}
                        />
                      )}
                    </div>
                  )}
                  {media && /\.(mp3|wav)$/iu.test(block.name) && (
                    <audio
                      className="atp-media"
                      controls
                      src={media}
                      preload="metadata"
                      aria-label={block.name}
                    />
                  )}
                  <div className="atp-line">
                    <span>
                      {block.name.endsWith(packageSuffix)
                        ? block.name.slice(0, -packageSuffix.length) + ' · Интерактивный HTML'
                        : block.name}
                    </span>
                    <label className="atp-upload">
                      Заменить
                      <input
                        type="file"
                        accept={
                          block.name.endsWith(packageSuffix) ? '.html,.htm,.zip' : attachmentFormats
                        }
                        aria-label={`Заменить ${/\.pdf$/iu.test(block.name) ? 'PDF' : 'файл'} блока ${number}`}
                        onChange={pick((file) =>
                          block.name.endsWith(packageSuffix)
                            ? void pack(file, index)
                            : onFileUpload(file, index),
                        )}
                      />
                    </label>
                  </div>
                </>
              ) : block.type === 'list' ? (
                <>
                  <textarea
                    className="atp-field"
                    aria-label={`Пункты блока ${number}`}
                    rows={Math.max(3, Math.min(12, block.items.length + 1))}
                    placeholder="Каждый пункт с новой строки"
                    value={block.items.join('\n')}
                    onChange={(event) =>
                      replace(index, { type: 'list', items: event.currentTarget.value.split('\n') })
                    }
                  />
                  {block.items.length > 20 || block.items.some((line) => line.length > 500) ? (
                    <small role="alert">До 20 пунктов по 500 символов.</small>
                  ) : (
                    <small>Каждый пункт с новой строки · до 20 пунктов</small>
                  )}
                </>
              ) : block.type === 'link' ? (
                <>
                  <label className="atp-label">
                    {kind === 'video'
                      ? 'Ссылка на RUTUBE или VK Видео'
                      : kind === 'image'
                        ? 'Ссылка на изображение (HTTPS)'
                        : 'Адрес сайта'}
                    <input
                      className="atp-field"
                      type="url"
                      maxLength={2048}
                      aria-label={`Адрес блока ${number}`}
                      placeholder="https://"
                      value={block.href}
                      onChange={(event) => {
                        const href = event.currentTarget.value.trim();
                        if (picking) {
                          setVideo(false);
                          onChange([...items, { ...block, href }]);
                        } else replace(index, { ...block, href });
                      }}
                    />
                  </label>
                  {picking ? (
                    <div className="atp-line">
                      <label className="atp-upload">
                        <Icon name="upload" />
                        Загрузить MP4
                        <input
                          type="file"
                          accept=".mp4,video/mp4"
                          aria-label="Загрузить видео MP4"
                          multiple
                          onChange={selectFiles('file')}
                        />
                      </label>
                      <small>С устройства · H.264 · до 50 МБ</small>
                    </div>
                  ) : (
                    <>
                      <label className="atp-label">
                        {kind === 'video'
                          ? 'Название видео'
                          : kind === 'image'
                            ? 'Подпись к изображению'
                            : 'Текст ссылки'}
                        <input
                          className="atp-field"
                          aria-label={`Текст блока ${number}`}
                          maxLength={160}
                          value={block.text}
                          onChange={(event) =>
                            replace(index, { ...block, text: event.currentTarget.value })
                          }
                        />
                      </label>
                      {kind === 'image' && (
                        <small>
                          Ученик откроет изображение в новой вкладке. Используйте ссылку на JPG, PNG
                          или WebP.
                        </small>
                      )}
                      {source ? (
                        <ExternalLessonVideo
                          key={source.embed}
                          source={source}
                          blockId={'editor-' + number}
                          title={block.text}
                          href={block.href}
                        />
                      ) : (
                        kind === 'video' &&
                        block.href && (
                          <small role="status">
                            Плеер не найден. Проверьте ссылку на ролик. Обычная ссылка откроется
                            отдельно.
                          </small>
                        )
                      )}
                    </>
                  )}
                </>
              ) : kind === 'html' ? (
                <HtmlEditor
                  number={number}
                  source={taskHtmlSource(block.text) ?? ''}
                  onChange={(text) =>
                    replace(index, { type: 'paragraph', text: taskHtmlText(text) })
                  }
                />
              ) : (
                <textarea
                  className={'atp-field atp-' + kind}
                  aria-label={`Текст блока ${number}`}
                  rows={kind === 'heading' ? 1 : 3}
                  placeholder={
                    kind === 'heading'
                      ? 'Название раздела'
                      : kind === 'callout'
                        ? 'На что обратить внимание'
                        : 'Введите текст'
                  }
                  maxLength={kind === 'heading' ? 160 : 12000}
                  value={block.text}
                  onChange={(event) =>
                    replace(index, { ...block, text: event.currentTarget.value })
                  }
                />
              )}
            </section>
          );
        })}
        {pendingMedia.map(({ role, name, file }, index) => (
          <section key={index} className="atp-block">
            <div className="atp-line">
              <span role="status">
                {name.endsWith(packageSuffix) ? name.slice(0, -packageSuffix.length) : name} ·
                ожидает сохранения
              </span>
              <button
                type="button"
                className="atp-upload atp-remove"
                onClick={() => onRemovePendingMedia?.(role, index)}
              >
                Убрать
              </button>
            </div>
            {file && <LessonAttachmentPreview file={file} uploading={disabled} />}
          </section>
        ))}
      </div>
      {interactive && (
        <section className="atp-block interactive-import">
          <strong>Интерактивный HTML</strong>
          <p>
            Выберите HTML до 1 МБ или ZIP до 5 МБ с index.html, стилями, скриптами и картинками.
            Скрипты запускаются в уроке без доступа к сайту и внешним ресурсам.
          </p>
          <label className="atp-upload">
            Выбрать HTML или ZIP
            <input
              aria-label="Интерактивный HTML или ZIP"
              type="file"
              accept=".html,.htm,.zip"
              onChange={pick((file) => void pack(file))}
            />
          </label>
          <textarea
            className="atp-field"
            aria-label="Код интерактивного упражнения"
            rows={6}
            placeholder="Или вставьте HTML с JavaScript"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          />
          <small>
            Для сохранения прогресса используйте ASA.saveProgress(значение) и ASA.progress. Для
            передачи результата ученику вызовите ASA.complete(результат).
          </small>
          <div className="atp-line">
            <button
              type="button"
              className="atp-upload"
              disabled={!source.trim()}
              onClick={() => void pack(new File([source], 'Упражнение.html'))}
            >
              Добавить код
            </button>
            <button type="button" className="atp-upload" onClick={() => setInteractive(false)}>
              Отмена
            </button>
          </div>
        </section>
      )}
      <div className="atp-tools" role="group" aria-label="Добавить блок">
        <div className="atp-primary">
          {(['paragraph', 'image', 'video', 'file'] as const).map((type) => toolsRow(type))}
        </div>
        <div className="atp-more">
          <button
            type="button"
            className="atp-tool"
            ref={menuButton}
            disabled={full && !onSampleUpload}
            aria-expanded={menu}
            aria-haspopup="menu"
            onClick={() => setMenu((value) => !value)}
          >
            + Добавить содержимое
          </button>
        </div>
        {menu && (
          <div
            className="atp-menu"
            role="menu"
            aria-label="Добавить содержимое"
            onKeyDown={(event) => {
              if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
                event.preventDefault();
                const buttons = [
                  ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
                ];
                const next =
                  buttons.indexOf(event.target as HTMLButtonElement) +
                  (['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 1);
                buttons[(next + buttons.length) % buttons.length]?.focus();
              }
              if (event.key === 'Escape') {
                setMenu(false);
                menuButton.current?.focus();
              }
            }}
          >
            {tools.map((type) => toolsRow(type, true))}
            {onSampleUpload && toolsRow('sample', true)}
          </div>
        )}
        <input
          hidden
          type="file"
          ref={imageInput}
          accept={imageFormats}
          aria-label="Файл блока изображения"
          disabled={full}
          multiple
          onChange={selectFiles('image')}
        />
        <input
          hidden
          type="file"
          ref={fileInput}
          accept={attachmentFormats}
          aria-label="PDF файл задания"
          disabled={full}
          multiple
          onChange={selectFiles('file')}
        />
        {onSampleUpload && (
          <input
            hidden
            type="file"
            ref={sampleInput}
            accept={imageFormats}
            aria-label="Файл схемы или изображения"
            onChange={pick((file) => {
              setMenu(false);
              onSampleUpload(file);
            })}
          />
        )}
        {problem ? (
          <small role="alert">{problem}</small>
        ) : (
          !full && (
            <small>
              Можно выбрать несколько изображений и видео, перетащить файлы сюда или вставить
              изображение из буфера обмена.
            </small>
          )
        )}
        {full && (
          <small role="status">
            Достигнут лимит в {limit} блоков. Удалите один, чтобы добавить новый.
          </small>
        )}
      </div>
    </fieldset>
  );
}
