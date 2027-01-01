import { makeInteractive } from '../learning/interactive-package';
import { useRef, useState } from 'react';
import type { LessonBlock, LibraryAssignment } from '../api';
import { checkTaskImage, checkTaskFile } from '../learning/lesson-attachments';
import { lessonVideoSource } from '../learning/lesson-video';
import { CanonicalPracticePicker } from './CanonicalPracticePicker';
import { CanonicalManualMaterialPicker } from './CanonicalManualMaterialPicker';
import { Dropdown } from './Dropdown';
import { LessonBlocks } from './LessonBlocks';
import { GrowingTextarea } from './GrowingTextarea';

const ASSET_URL = /^\/assets\/[A-Za-z0-9][A-Za-z0-9/_.%-]*$/;
const CODE_TEXT_LIMIT = 20_000;
const FORMULA_TEXT_LIMIT = 4_000;
const TABLE_ROW_LIMIT = 30;
const TABLE_COLUMN_LIMIT = 12;
const TABLE_CELL_TEXT_LIMIT = 1_000;
export const MAX_LESSON_BLOCKS = 40;
const CODE_LANGUAGE = /^[A-Za-z0-9][A-Za-z0-9_+.#-]{0,79}$/;
const ACTIVITY_VERSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface LessonActivityOption {
  readonly id: string;
  readonly title: string;
  readonly currentPublishedVersionId: string | null;
}

function localMediaUrl(value: string): boolean {
  return ASSET_URL.test(value) && !value.includes('..') && !/%(?:2e|5c|2f)/i.test(value);
}

function fileUrl(value: string): boolean {
  if (localMediaUrl(value)) return true;
  if (!value.startsWith('https://') || value.length > 2_000) return false;
  try {
    const link = new URL(value);
    return !!link.hostname && !link.username && !link.password;
  } catch {
    return false;
  }
}

/** Preview only links that the existing CourseVersion validator can publish. */
function mediaPreviewReady(block: LessonBlock): boolean {
  if (block.type === 'image' || block.type === 'video' || block.type === 'audio')
    return localMediaUrl(block.url);
  if (block.type === 'file') return fileUrl(block.url) && block.label.trim().length > 0;
  return false;
}

type MediaLessonBlock = Extract<LessonBlock, { type: 'image' | 'video' | 'audio' | 'file' }>;

function isMediaLessonBlock(block: LessonBlock): block is MediaLessonBlock {
  return (
    block.type === 'image' ||
    block.type === 'video' ||
    block.type === 'audio' ||
    block.type === 'file'
  );
}

function InlineMediaPreview({
  block,
  index,
}: {
  readonly block: MediaLessonBlock;
  readonly index: number;
}): JSX.Element | null {
  if (!block.url.trim()) return null;
  if (!mediaPreviewReady(block)) {
    return (
      <p className="lesson-block-url-hint" role="status">
        {block.type === 'file'
          ? 'Укажите название файла и ссылку HTTPS или /assets/…'
          : 'Для предпросмотра используйте ссылку на медиа /assets/…'}
      </p>
    );
  }
  return (
    <div
      className="lesson-block-edit-preview"
      role="region"
      aria-label={`Предпросмотр вложения блока ${index + 1}`}
    >
      <small>Как увидит ученик</small>
      <LessonBlocks
        blocks={[{ ...block, hidden: false }]}
        compact
        mediaScopeKey={`course-editor:${block.id}`}
      />
    </div>
  );
}

function nextId(): string {
  return `b-${crypto.randomUUID().replaceAll('-', '')}`;
}

function tableRowsValid(rows: readonly (readonly string[])[]): boolean {
  if (rows.length < 1 || rows.length > TABLE_ROW_LIMIT) return false;
  const columns = rows[0]?.length ?? 0;
  if (columns < 1 || columns > TABLE_COLUMN_LIMIT) return false;
  return rows.every(
    (row) =>
      row.length === columns &&
      row.every((cell) => typeof cell === 'string' && cell.length <= TABLE_CELL_TEXT_LIMIT),
  );
}

export function createLessonBlock(type: LessonBlock['type']): LessonBlock {
  const id = nextId();
  if (type === 'paragraph') return { id, type, text: '', hidden: false };
  if (type === 'heading') return { id, type, text: '', level: 2, hidden: false };
  if (type === 'callout') return { id, type, text: '', tone: 'note', hidden: false };
  if (type === 'image') return { id, type, url: '', alt: '', caption: '', hidden: false };
  if (type === 'video') return { id, type, url: '', title: '', hidden: false };
  if (type === 'audio') return { id, type, url: '', title: '', hidden: false };
  if (type === 'file') return { id, type, url: '', label: '', hidden: false };
  if (type === 'code') return { id, type, text: '', hidden: false };
  if (type === 'formula') return { id, type, text: '', hidden: false };
  if (type === 'table') return { id, type, rows: [['']], hidden: false };
  if (type === 'activity') return { id, type, learningActivityVersionId: '', hidden: false };
  if (type === 'manual-material') return { id, type, learningActivityVersionId: '', hidden: false };
  return { id, type: 'divider', hidden: false };
}

function cloneLessonBlock(source: LessonBlock): LessonBlock {
  if (source.type === 'table') {
    return {
      ...source,
      id: nextId(),
      rows: source.rows.map((row) => [...row]),
    };
  }
  return { ...source, id: nextId() };
}

export function duplicateLessonBlock(
  blocks: readonly LessonBlock[],
  sourceId: string,
): LessonBlock[] {
  if (blocks.length >= MAX_LESSON_BLOCKS) return [...blocks];
  const index = blocks.findIndex((block) => block.id === sourceId);
  if (index < 0) return [...blocks];
  const source = blocks[index];
  if (!source) return [...blocks];
  const next = [...blocks];
  next.splice(index + 1, 0, cloneLessonBlock(source));
  return next;
}

export function setLessonBlockHidden(
  blocks: readonly LessonBlock[],
  sourceId: string,
  hidden: boolean,
): LessonBlock[] {
  return blocks.map((block) => (block.id === sourceId ? { ...block, hidden } : block));
}

export function setLessonActivityVersion(
  blocks: readonly LessonBlock[],
  sourceId: string,
  learningActivityVersionId: string,
): LessonBlock[] {
  return blocks.map((block) =>
    block.id === sourceId && (block.type === 'activity' || block.type === 'manual-material')
      ? { ...block, learningActivityVersionId }
      : block,
  );
}

export function insertLessonBlock(
  blocks: readonly LessonBlock[],
  sourceId: string,
  placement: 'before' | 'after',
  type: LessonBlock['type'],
): LessonBlock[] {
  if (blocks.length >= MAX_LESSON_BLOCKS) return [...blocks];
  const index = blocks.findIndex((block) => block.id === sourceId);
  if (index < 0) return [...blocks];
  const next = [...blocks];
  next.splice(index + (placement === 'after' ? 1 : 0), 0, createLessonBlock(type));
  return next;
}

export function moveLessonBlock(
  blocks: readonly LessonBlock[],
  index: number,
  delta: -1 | 1,
): LessonBlock[] {
  const target = index + delta;
  if (index < 0 || index >= blocks.length || target < 0 || target >= blocks.length) {
    return [...blocks];
  }
  const next = [...blocks];
  [next[index], next[target]] = [next[target] as LessonBlock, next[index] as LessonBlock];
  return next;
}

export function deleteLessonBlock(blocks: readonly LessonBlock[], sourceId: string): LessonBlock[] {
  return blocks.filter((block) => block.id !== sourceId);
}

export function lessonBlocksValid(blocks: readonly LessonBlock[]): boolean {
  return (
    blocks.length <= MAX_LESSON_BLOCKS &&
    JSON.stringify(blocks).length <= 60_000 &&
    blocks.every((block) => {
      if (block.hidden !== undefined && typeof block.hidden !== 'boolean') return false;
      if (block.type === 'paragraph') return block.text.length <= 12_000;
      if (block.type === 'heading') {
        return block.text.trim().length > 0 && block.text.length <= 300;
      }
      if (block.type === 'callout') {
        return block.text.trim().length > 0 && block.text.length <= 3_000;
      }
      if (block.type === 'image') {
        return localMediaUrl(block.url) && block.alt.length <= 300 && block.caption.length <= 600;
      }
      if (block.type === 'video' || block.type === 'audio') {
        return localMediaUrl(block.url) && block.title.length <= 300;
      }
      if (block.type === 'file') {
        return fileUrl(block.url) && block.label.trim().length > 0 && block.label.length <= 300;
      }
      if (block.type === 'code') {
        return (
          block.text.length <= CODE_TEXT_LIMIT &&
          (block.language === undefined || CODE_LANGUAGE.test(block.language))
        );
      }
      if (block.type === 'formula') {
        return block.text.trim().length > 0 && block.text.length <= FORMULA_TEXT_LIMIT;
      }
      if (block.type === 'table') return tableRowsValid(block.rows);
      if (block.type === 'activity' || block.type === 'manual-material') {
        return ACTIVITY_VERSION_ID.test(block.learningActivityVersionId);
      }
      return block.type === 'divider';
    })
  );
}

const ADD_OPTIONS: Array<{ type: LessonBlock['type']; label: string }> = [
  { type: 'paragraph', label: 'Текст' },
  { type: 'heading', label: 'Заголовок' },
  { type: 'callout', label: 'Врезка' },
  { type: 'code', label: 'Код' },
  { type: 'formula', label: 'Формула' },
  { type: 'table', label: 'Таблица' },
  { type: 'divider', label: 'Разделитель' },
  { type: 'image', label: 'Картинка' },
  { type: 'video', label: 'Видео' },
  { type: 'audio', label: 'Аудио' },
  { type: 'file', label: 'Файл' },
  { type: 'activity', label: 'Задание' },
  { type: 'manual-material', label: 'Материал из библиотеки' },
];

const VIDEO_LABEL = 'Видео · внешняя ссылка';

const blockIcons = {
  paragraph: 'M4 5h16M4 10h12M4 15h16M4 20h9',
  heading: 'M5 5v14M19 5v14M5 12h14',
  callout: 'M3 4h18v13H11l-5 4v-4H3zM12 8v.1M12 11v3',
  code: 'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  formula: 'M4 13h3l3 6 4-14h7M16 13l5 5m0-5-5 5',
  table: 'M3 4h18v16H3zM3 9h18M3 15h18M10 9v11',
  divider: 'M3 12h18M4 5h8M4 19h8',
  image: 'M3 4h18v16H3zM3 16l5-5 5 5 3-3 5 5M17 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Z',
  video: 'M3 5h18v14H3zM10 9l5 3-5 3z',
  audio: 'M4 10v4M8 5v14M12 8v8M16 3v18M20 9v6',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4',
  activity: 'M9 5H5v16h14V5h-4M9 3h6v4H9zM8.5 14l2.5 2.5 5-6',
  'manual-material': 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
  library: 'M3 4h4v16H3zM11 4v16M15 5l4-1 3 15-4 1z',
  upload: 'M4 15v5h16v-5M12 15V3m-5 5 5-5 5 5',
  interactive: 'M12 20H3V4h18v9M3 9h18M7 6.5h.2M12 13l9 4-4 1-1 4z',
  link: 'M10 14l4-4M9 9l4-4a4.25 4.25 0 0 1 6 6l-3 3m-1 1-4 4a4.25 4.25 0 0 1-6-6l3-3',
  grip: 'M9 5h.1M15 5h.1M9 12h.1M15 12h.1M9 19h.1M15 19h.1',
};

function BlockIcon({ name }: { name: keyof typeof blockIcons }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="lesson-block-icon"
      data-icon={name}
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'grip' ? 3.4 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={blockIcons[name]} />
    </svg>
  );
}

function isLinkedVideo(block: LessonBlock): boolean {
  return block.type === 'file' && (block.label === VIDEO_LABEL || !!lessonVideoSource(block.url));
}

function BlockLabel({ block }: { block: LessonBlock }) {
  const linked = isLinkedVideo(block);
  return (
    <>
      <BlockIcon name={linked ? 'video' : block.type} />
      <span>
        {linked
          ? 'Видео по ссылке'
          : (ADD_OPTIONS.find((entry) => entry.type === block.type)?.label ?? 'Блок')}
      </span>
    </>
  );
}

export function LessonBlockEditor({
  lessonTitle,
  blocks,
  onChange,
  legacyAssignments,
  onRegisterNestedLeaveGuard,
}: {
  readonly lessonTitle?: string;
  readonly legacyAssignments?: readonly LibraryAssignment[] | undefined;
  readonly blocks: readonly LessonBlock[];
  readonly onRegisterNestedLeaveGuard?: (id: string, guard: (() => boolean) | null) => void;
  readonly activities: readonly LessonActivityOption[];
  readonly onChange: (blocks: LessonBlock[]) => void;
}): JSX.Element {
  const editorRef = useRef<HTMLElement>(null);
  const [panel, setPanel] = useState<'material' | 'library' | null>(null);
  const [opening, setOpening] = useState<{
    id: string;
    mode: 'create' | 'select';
    file?: File;
  } | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const attachment = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLInputElement>(null);
  const interactive = useRef<HTMLInputElement>(null);
  const limit = blocks.length >= MAX_LESSON_BLOCKS;
  const draggedBlock = useRef<string | null>(null);
  const [dropBlock, setDropBlock] = useState<string | null>(null);
  function endDrag() {
    draggedBlock.current = null;
    setDropBlock(null);
  }
  const [insertTarget, setInsertTarget] = useState<{
    blockId: string;
    placement: 'before' | 'after';
  } | null>(null);

  function add(block: LessonBlock, at = blocks.length) {
    if (limit) return;
    setPanel(null);
    setIssue(null);
    const updated = [...blocks];
    updated.splice(at, 0, block);
    onChange(updated);
    if (block.type !== 'activity' && block.type !== 'manual-material') focusInput(block.id);
  }

  function focusInput(id: string) {
    requestAnimationFrame(() => {
      const card = [
        ...(editorRef.current?.querySelectorAll<HTMLElement>('[data-course-block-id]') ?? []),
      ].find((entry) => entry.dataset.courseBlockId === id);
      card?.querySelector<HTMLElement>('textarea,input')?.focus();
    });
  }

  function addTranscript(index: number) {
    if (blocks.length + 2 > MAX_LESSON_BLOCKS) return;
    const next = [...blocks];
    const text = createLessonBlock('paragraph');
    next.splice(
      index + 1,
      0,
      { id: nextId(), type: 'heading', level: 3, text: 'Расшифровка видео', hidden: false },
      text,
    );
    onChange(next);
    focusInput(text.id);
  }

  function addVideo() {
    add({ id: nextId(), type: 'file', label: VIDEO_LABEL, url: '', hidden: false });
  }

  function openPicker(
    type: 'activity' | 'manual-material',
    mode: 'create' | 'select',
    file?: File,
    at?: number,
  ) {
    if (limit) return;
    const block = createLessonBlock(type);
    setOpening({ id: block.id, mode, ...(file ? { file } : {}) });
    add(block, at);
    if (mode === 'select') focusInput(block.id);
  }

  async function importInteractive(file: File) {
    try {
      openPicker('manual-material', 'create', await makeInteractive(file));
    } catch (error) {
      setIssue(error instanceof Error ? error.message : 'Не удалось открыть HTML.');
    }
  }
  function addAttachment(files: FileList | null, target?: EventTarget | null, videoOnly = false) {
    if (!files?.length) return;
    if (limit) return setIssue('В уроке уже 40 блоков. Создайте ещё один урок.');
    if (files.length !== 1) return setIssue('Добавляйте по одному файлу за раз.');
    const file = files[0]!;
    if (videoOnly && !/\.mp4$/iu.test(file.name))
      return setIssue('Выберите видео MP4 (H.264) до 50 МБ.');
    if (/\.html?$/iu.test(file.name)) return void importInteractive(file);
    const problem = file.type.startsWith('image/') ? checkTaskImage(file) : checkTaskFile(file);
    if (problem) return setIssue(problem);
    const id =
      target instanceof Element
        ? target.closest<HTMLElement>('[data-course-block-id]')?.dataset.courseBlockId
        : null;
    const index = blocks.findIndex((block) => block.id === id);
    openPicker('manual-material', 'create', file, index < 0 ? blocks.length : index + 1);
  }

  function selection(block: Extract<LessonBlock, { type: 'manual-material' | 'activity' }>) {
    const selectionLimit = MAX_LESSON_BLOCKS - blocks.length + 1;
    function apply(ids: readonly string[]) {
      if (!ids.length || ids.length > selectionLimit) return;
      const selected = ids.map((versionId, index) => ({
        ...block,
        id: index === 0 ? block.id : nextId(),
        learningActivityVersionId: versionId,
      }));
      if (opening?.id === block.id) setOpening(null);
      onChange(blocks.flatMap((entry) => (entry.id === block.id ? selected : [entry])));
    }
    return {
      selectionLimit,
      onSelectMany: apply,
      onChange: (id: string) => apply([id]),
      onCancelAutoOpen: () => {
        if (opening?.id !== block.id || block.learningActivityVersionId) return;
        setOpening(null);
        onChange(deleteLessonBlock(blocks, block.id));
      },
    };
  }

  function replace(id: string, block: LessonBlock): void {
    onChange(blocks.map((entry) => (entry.id === id ? block : entry)));
  }
  function focusBlock(id: string, index: number): void {
    requestAnimationFrame(() => {
      const cards = [
        ...(editorRef.current?.querySelectorAll<HTMLElement>('[data-course-block-id]') ?? []),
      ];
      const card =
        cards.find((entry) => entry.dataset.courseBlockId === id) ?? cards[index] ?? cards.at(-1);
      const target =
        card?.querySelector<HTMLElement>('summary') ??
        editorRef.current?.querySelector<HTMLElement>('.lesson-block-add > summary');
      target?.focus();
    });
  }

  return (
    <section
      ref={editorRef}
      className="lesson-block-editor"
      onDragOver={(event) => {
        if (
          !event.currentTarget.contains(event.target as Node) ||
          !event.dataTransfer?.types?.includes('Files')
        )
          return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={(event) => {
        if (
          !event.currentTarget.contains(event.target as Node) ||
          !event.dataTransfer?.files?.length
        )
          return;
        event.preventDefault();
        addAttachment(event.dataTransfer.files, event.target);
      }}
      onPaste={(event) => {
        if (
          !event.currentTarget.contains(event.target as Node) ||
          !event.clipboardData?.files?.length
        )
          return;
        event.preventDefault();
        addAttachment(event.clipboardData.files, event.target);
      }}
      aria-labelledby="lesson-block-editor-title"
      data-course-field="blocks"
      tabIndex={-1}
    >
      <div className="lesson-block-editor-head">
        <div>
          <strong id="lesson-block-editor-title">
            <BlockIcon name="manual-material" />
            Содержание урока
          </strong>
          <small>Соберите страницу из коротких блоков</small>
        </div>
        <span>
          {blocks.length}/{MAX_LESSON_BLOCKS}
        </span>
      </div>

      <div className="lesson-block-list" data-testid="lesson-block-list">
        {blocks.length === 0 ? (
          <div className="lesson-block-empty">
            <strong>Страница пока пустая</strong>
            <span>
              Добавьте материал или задание. Можно перетащить сюда файл или вставить изображение из
              буфера.
            </span>
          </div>
        ) : null}
        {blocks.map((block, index) => (
          <article
            key={block.id}
            className={block.hidden ? 'lesson-block-card is-hidden' : 'lesson-block-card'}
            data-course-block-id={block.id}
            data-drop-active={dropBlock === block.id || undefined}
            onDragOver={(event) => {
              if (!draggedBlock.current || draggedBlock.current === block.id) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setDropBlock(block.id);
            }}
            onDragLeave={(event) => {
              if (!(
                event.relatedTarget instanceof Node &&
                event.currentTarget.contains(event.relatedTarget)
              ))
                setDropBlock(null);
            }}
            onDrop={(event) => {
              if (!draggedBlock.current) return;
              event.preventDefault();
              const from = blocks.findIndex((entry) => entry.id === draggedBlock.current);
              const source = blocks[from];
              endDrag();
              if (!source || from === index) return;
              const reordered = [...blocks];
              reordered.splice(from, 1);
              reordered.splice(index, 0, source);
              onChange(reordered);
              focusBlock(source.id, index);
            }}
            data-course-field="blocks"
            tabIndex={-1}
          >
            <header>
              <span
                draggable="true"
                className="lesson-block-grip"
                title="Перетащите блок или выберите «Поднять» и «Опустить» в меню"
                onDragStart={(event) => {
                  draggedBlock.current = block.id;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('application/x-asa-block', block.id);
                }}
                onDragEnd={endDrag}
              >
                <BlockIcon name="grip" />
                <BlockLabel block={block} />
                {block.hidden ? <small className="lesson-block-hidden-state">Скрыт</small> : null}
              </span>
              <Dropdown
                className="course-outline-menu lesson-block-menu"
                fitViewport
                ariaLabel={`Действия блока ${index + 1}`}
                label={<span aria-hidden="true">•••</span>}
              >
                {(close) => (
                  <div
                    onClick={() => {
                      close();
                      focusBlock(block.id, index);
                    }}
                  >
                    <button
                      type="button"
                      className="lesson-block-structural-button"
                      disabled={blocks.length >= MAX_LESSON_BLOCKS}
                      onClick={() => onChange(duplicateLessonBlock(blocks, block.id))}
                    >
                      Дублировать
                    </button>
                    <button
                      type="button"
                      className="lesson-block-structural-button"
                      onClick={() =>
                        onChange(setLessonBlockHidden(blocks, block.id, !block.hidden))
                      }
                      data-course-field="hidden"
                    >
                      {block.hidden ? 'Показать' : 'Скрыть'}
                    </button>
                    <button
                      type="button"
                      className="lesson-block-structural-button"
                      disabled={blocks.length >= MAX_LESSON_BLOCKS}
                      onClick={() => setInsertTarget({ blockId: block.id, placement: 'before' })}
                    >
                      Вставить выше
                    </button>
                    <button
                      type="button"
                      className="lesson-block-structural-button"
                      disabled={blocks.length >= MAX_LESSON_BLOCKS}
                      onClick={() => setInsertTarget({ blockId: block.id, placement: 'after' })}
                    >
                      Вставить ниже
                    </button>
                    <button
                      type="button"
                      aria-label={`Поднять блок ${index + 1}`}
                      disabled={index === 0}
                      onClick={() => onChange(moveLessonBlock(blocks, index, -1))}
                    >
                      Поднять
                    </button>
                    <button
                      type="button"
                      aria-label={`Опустить блок ${index + 1}`}
                      disabled={index === blocks.length - 1}
                      onClick={() => onChange(moveLessonBlock(blocks, index, 1))}
                    >
                      Опустить
                    </button>
                    <button
                      type="button"
                      aria-label={`Удалить блок ${index + 1}`}
                      onClick={() => onChange(deleteLessonBlock(blocks, block.id))}
                    >
                      Удалить
                    </button>
                  </div>
                )}
              </Dropdown>
            </header>

            {insertTarget?.blockId === block.id ? (
              <div
                className="lesson-block-insert-picker"
                aria-label="Выберите тип вставляемого блока"
              >
                <small>
                  {insertTarget.placement === 'before' ? 'Вставить выше' : 'Вставить ниже'}
                </small>
                <div>
                  {ADD_OPTIONS.map((option) => (
                    <button
                      key={option.type}
                      type="button"
                      onClick={() => {
                        onChange(
                          insertLessonBlock(blocks, block.id, insertTarget.placement, option.type),
                        );
                        setInsertTarget(null);
                      }}
                    >
                      <BlockIcon name={option.type} />+ {option.label}
                    </button>
                  ))}
                  <button type="button" onClick={() => setInsertTarget(null)}>
                    Отмена
                  </button>
                </div>
              </div>
            ) : null}

            {block.type === 'paragraph' ? (
              <GrowingTextarea
                aria-label="Текст блока"
                data-course-field="text"
                value={block.text}
                maxLength={12_000}
                placeholder="Объяснение, инструкция или вводный текст"
                onChange={(event) => replace(block.id, { ...block, text: event.target.value })}
              />
            ) : null}

            {block.type === 'heading' ? (
              <div className="lesson-block-fields is-heading">
                <select
                  aria-label="Уровень заголовка"
                  data-course-field="level"
                  value={block.level}
                  onChange={(event) =>
                    replace(block.id, {
                      ...block,
                      level: Number(event.target.value) as 2 | 3,
                    })
                  }
                >
                  <option value={2}>Крупный</option>
                  <option value={3}>Средний</option>
                </select>
                <GrowingTextarea
                  aria-label="Текст заголовка"
                  data-course-field="text"
                  value={block.text}
                  maxLength={300}
                  placeholder="Новая тема"
                  onChange={(event) => replace(block.id, { ...block, text: event.target.value })}
                />
              </div>
            ) : null}

            {block.type === 'callout' ? (
              <div className="lesson-block-fields">
                <select
                  aria-label="Тип врезки"
                  data-course-field="tone"
                  value={block.tone}
                  onChange={(event) =>
                    replace(block.id, {
                      ...block,
                      tone: event.target.value as 'note' | 'tip' | 'warning',
                    })
                  }
                >
                  <option value="note">Важно</option>
                  <option value="tip">Совет</option>
                  <option value="warning">Предупреждение</option>
                </select>
                <GrowingTextarea
                  aria-label="Текст врезки"
                  data-course-field="text"
                  value={block.text}
                  maxLength={3_000}
                  placeholder="Коротко выделите главную мысль"
                  onChange={(event) => replace(block.id, { ...block, text: event.target.value })}
                />
              </div>
            ) : null}

            {block.type === 'code' ? (
              <div className="lesson-block-fields">
                <input
                  aria-label="Язык кода"
                  data-course-field="language"
                  value={block.language ?? ''}
                  maxLength={80}
                  placeholder="Например, javascript"
                  onChange={(event) => {
                    const language = event.target.value;
                    if (language) {
                      replace(block.id, { ...block, language });
                      return;
                    }
                    const withoutLanguage = { ...block };
                    delete withoutLanguage.language;
                    replace(block.id, withoutLanguage);
                  }}
                />
                <GrowingTextarea
                  aria-label="Код"
                  data-course-field="text"
                  value={block.text}
                  maxLength={CODE_TEXT_LIMIT}
                  spellCheck={false}
                  placeholder="Вставьте код без HTML-исполнения"
                  onChange={(event) => replace(block.id, { ...block, text: event.target.value })}
                />
              </div>
            ) : null}

            {block.type === 'formula' ? (
              <GrowingTextarea
                aria-label="Формула"
                data-course-field="text"
                value={block.text}
                maxLength={FORMULA_TEXT_LIMIT}
                placeholder="Например, U = I × R"
                onChange={(event) => replace(block.id, { ...block, text: event.target.value })}
              />
            ) : null}

            {block.type === 'table' ? (
              <div className="lesson-block-fields lesson-table-editor" data-course-field="rows">
                <div className="lesson-table-actions">
                  <button
                    type="button"
                    disabled={block.rows.length >= TABLE_ROW_LIMIT}
                    onClick={() =>
                      replace(block.id, {
                        ...block,
                        rows: [
                          ...block.rows,
                          Array.from({ length: block.rows[0]?.length ?? 1 }, () => ''),
                        ],
                      })
                    }
                  >
                    + Строка
                  </button>
                  <button
                    type="button"
                    disabled={block.rows.length <= 1}
                    onClick={() => replace(block.id, { ...block, rows: block.rows.slice(0, -1) })}
                  >
                    − Строка
                  </button>
                  <button
                    type="button"
                    disabled={(block.rows[0]?.length ?? 1) >= TABLE_COLUMN_LIMIT}
                    onClick={() =>
                      replace(block.id, {
                        ...block,
                        rows: block.rows.map((row) => [...row, '']),
                      })
                    }
                  >
                    + Столбец
                  </button>
                  <button
                    type="button"
                    disabled={(block.rows[0]?.length ?? 1) <= 1}
                    onClick={() =>
                      replace(block.id, {
                        ...block,
                        rows: block.rows.map((row) => row.slice(0, -1)),
                      })
                    }
                  >
                    − Столбец
                  </button>
                </div>
                <div
                  className="lesson-table-grid"
                  style={{
                    gridTemplateColumns: `repeat(${block.rows[0]?.length ?? 1}, minmax(8rem, 1fr))`,
                  }}
                >
                  {block.rows.flatMap((row, rowIndex) =>
                    row.map((cell, columnIndex) => (
                      <input
                        key={`${rowIndex}:${columnIndex}`}
                        aria-label={`Ячейка ${rowIndex + 1}:${columnIndex + 1}`}
                        value={cell}
                        maxLength={TABLE_CELL_TEXT_LIMIT}
                        onChange={(event) => {
                          const rows = block.rows.map((current) => [...current]);
                          const targetRow = rows[rowIndex];
                          if (!targetRow) return;
                          targetRow[columnIndex] = event.target.value;
                          replace(block.id, { ...block, rows });
                        }}
                      />
                    )),
                  )}
                </div>
              </div>
            ) : null}

            {block.type === 'divider' ? (
              <p className="lesson-divider-editor-note">Разделитель не содержит текста.</p>
            ) : null}

            {block.type === 'activity' ? (
              <div data-course-field="learningActivityVersionId">
                <CanonicalPracticePicker
                  lessonTitle={lessonTitle}
                  allowResponses
                  {...(legacyAssignments ? { legacyAssignments } : {})}
                  autoOpen={opening?.id === block.id ? opening.mode : undefined}
                  {...(onRegisterNestedLeaveGuard ? { onRegisterNestedLeaveGuard } : {})}
                  value={block.learningActivityVersionId}
                  {...selection(block)}
                />
              </div>
            ) : null}

            {block.type === 'manual-material' ? (
              <div data-course-field="learningActivityVersionId">
                <CanonicalPracticePicker
                  lessonTitle={lessonTitle}
                  materialOnly
                  autoOpen={
                    opening?.id === block.id && opening.mode === 'create' ? 'create' : undefined
                  }
                  initialFile={opening?.id === block.id ? opening.file : undefined}
                  {...(onRegisterNestedLeaveGuard ? { onRegisterNestedLeaveGuard } : {})}
                  value={block.learningActivityVersionId}
                  {...selection(block)}
                />
                <CanonicalManualMaterialPicker
                  autoOpen={
                    opening?.id === block.id && opening.mode === 'select' ? 'select' : undefined
                  }
                  value={block.learningActivityVersionId}
                  {...selection(block)}
                />
              </div>
            ) : null}

            {block.type === 'image' ? (
              <div className="lesson-block-fields">
                <input
                  aria-label="Ссылка на изображение"
                  data-course-field="url"
                  type="text"
                  value={block.url}
                  maxLength={2_000}
                  placeholder="/assets/…"
                  onChange={(event) => replace(block.id, { ...block, url: event.target.value })}
                />
                <div className="lesson-block-fields is-split">
                  <GrowingTextarea
                    aria-label="Описание изображения"
                    data-course-field="alt"
                    value={block.alt}
                    maxLength={300}
                    placeholder="Что изображено"
                    onChange={(event) => replace(block.id, { ...block, alt: event.target.value })}
                  />
                  <GrowingTextarea
                    aria-label="Подпись изображения"
                    data-course-field="caption"
                    value={block.caption}
                    maxLength={600}
                    placeholder="Подпись, если нужна"
                    onChange={(event) =>
                      replace(block.id, { ...block, caption: event.target.value })
                    }
                  />
                </div>
              </div>
            ) : null}

            {block.type === 'video' || block.type === 'audio' ? (
              <div className="lesson-block-fields is-split">
                <input
                  aria-label={block.type === 'video' ? 'Ссылка на видео' : 'Ссылка на аудио'}
                  data-course-field="url"
                  type="text"
                  value={block.url}
                  maxLength={2_000}
                  placeholder="/assets/…"
                  onChange={(event) => replace(block.id, { ...block, url: event.target.value })}
                />
                <GrowingTextarea
                  aria-label="Название медиа"
                  data-course-field="title"
                  value={block.title}
                  maxLength={300}
                  placeholder="Название, если нужно"
                  onChange={(event) => replace(block.id, { ...block, title: event.target.value })}
                />
              </div>
            ) : null}

            {block.type === 'file' ? (
              <div className="lesson-block-fields is-split">
                <input
                  aria-label={isLinkedVideo(block) ? 'Ссылка на видео' : 'Ссылка на файл'}
                  data-course-field="url"
                  type="text"
                  value={block.url}
                  maxLength={2_000}
                  placeholder={
                    block.label === VIDEO_LABEL
                      ? 'https://rutube.ru/video/… или https://vkvideo.ru/video…'
                      : 'https://… или /assets/…'
                  }
                  onChange={(event) =>
                    replace(block.id, { ...block, url: event.target.value.trim() })
                  }
                />
                <GrowingTextarea
                  aria-label={isLinkedVideo(block) ? 'Название видео' : 'Название файла'}
                  data-course-field="label"
                  value={block.label}
                  maxLength={300}
                  placeholder={isLinkedVideo(block) ? 'Название видео' : 'Например, Памятка PDF'}
                  onChange={(event) => replace(block.id, { ...block, label: event.target.value })}
                />
              </div>
            ) : null}
            {block.type === 'file' &&
            block.label === VIDEO_LABEL &&
            !lessonVideoSource(block.url) ? (
              <small className="lesson-block-url-hint">
                {block.url
                  ? 'Не удалось распознать видео. Ссылка HTTPS откроется в новой вкладке.'
                  : 'Вставьте ссылку на RUTUBE или VK Видео и проверьте плеер перед публикацией.'}
              </small>
            ) : null}
            {isMediaLessonBlock(block) && <InlineMediaPreview block={block} index={index} />}
            {(block.type === 'video' || (block.type === 'file' && lessonVideoSource(block.url))) &&
            blocks.length + 2 <= MAX_LESSON_BLOCKS &&
            blocks[index + 1]?.type !== 'heading' ? (
              <button
                type="button"
                className="lesson-video-resume"
                onClick={() => addTranscript(index)}
              >
                Добавить расшифровку
              </button>
            ) : null}
          </article>
        ))}
      </div>

      <div className="lesson-quick-add">
        <div className="lesson-quick-actions" role="group" aria-label="Новый блок">
          <button
            type="button"
            disabled={limit}
            aria-expanded={panel === 'material'}
            onClick={() => setPanel(panel === 'material' ? null : 'material')}
          >
            <BlockIcon name="manual-material" />+ Материал
          </button>
          <button type="button" disabled={limit} onClick={() => openPicker('activity', 'create')}>
            <BlockIcon name="activity" />+ Задание
          </button>
          <button
            type="button"
            disabled={limit}
            aria-expanded={panel === 'library'}
            onClick={() => setPanel(panel === 'library' ? null : 'library')}
          >
            <BlockIcon name="library" />
            Из библиотеки
          </button>
        </div>
        {panel === 'library' && !limit ? (
          <div className="lesson-quick-options" role="group" aria-label="Из библиотеки">
            <button type="button" onClick={() => openPicker('manual-material', 'select')}>
              <BlockIcon name="manual-material" />
              Выбрать материалы
            </button>
            <button type="button" onClick={() => openPicker('activity', 'select')}>
              <BlockIcon name="activity" />
              Выбрать задания
            </button>
          </div>
        ) : null}
        {panel === 'material' && !limit ? (
          <div className="lesson-quick-options" role="group" aria-label="Новый материал">
            <button type="button" onClick={() => add(createLessonBlock('paragraph'))}>
              <BlockIcon name="paragraph" />
              Текст
            </button>
            <button type="button" onClick={() => interactive.current?.click()}>
              <BlockIcon name="interactive" />
              Интерактивный HTML
            </button>
            <button type="button" onClick={() => attachment.current?.click()}>
              <BlockIcon name="upload" />
              Загрузить вложение
            </button>
            <button type="button" onClick={() => video.current?.click()}>
              <BlockIcon name="video" />
              Загрузить видео
            </button>
            <button type="button" onClick={addVideo}>
              <BlockIcon name="video" />
              Видео по ссылке
            </button>
            <button type="button" onClick={() => add(createLessonBlock('file'))}>
              <BlockIcon name="link" />
              Ссылка
            </button>
            <button type="button" onClick={() => openPicker('manual-material', 'create')}>
              <BlockIcon name="library" />
              Создать материал в библиотеке
            </button>
            <small>
              Интерактивный HTML до 1 МБ или ZIP с index.html до 5 МБ. Изображения до 20 МБ, PDF до
              25 МБ, видео MP4 (H.264), аудио и документы до 50 МБ. Для внешних видео подойдут
              ссылки RUTUBE и VK Видео.
            </small>
          </div>
        ) : null}
        <input
          hidden
          ref={interactive}
          type="file"
          aria-label="Интерактивный HTML или ZIP"
          accept=".html,.htm,.zip"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void importInteractive(file);
          }}
        />
        <input
          hidden
          ref={attachment}
          type="file"
          aria-label="Файл материала"
          accept=".html,.htm,.png,.jpg,.jpeg,.webp,.mp4,.wav,.mp3,.pdf,.docx,.pptx,.xlsx,.txt,.csv,.sb3,.stl,.ino,.zip"
          onChange={(event) => {
            addAttachment(event.target.files);
            event.target.value = '';
          }}
        />
        <input
          hidden
          ref={video}
          type="file"
          aria-label="Видео MP4"
          accept=".mp4,video/mp4"
          onChange={(event) => {
            addAttachment(event.target.files, null, true);
            event.target.value = '';
          }}
        />
        {issue ? <p role="alert">{issue}</p> : null}
      </div>

      <Dropdown
        className="lesson-block-add"
        label="+ Добавить содержимое"
        fitViewport
        disabled={blocks.length >= MAX_LESSON_BLOCKS}
      >
        {(close) => (
          <div role="menu" aria-label="Добавить содержимое урока">
            {ADD_OPTIONS.filter((option) => option.type !== 'video' && option.type !== 'audio').map(
              (option) => (
                <button
                  key={option.type}
                  type="button"
                  role="menuitem"
                  disabled={blocks.length >= MAX_LESSON_BLOCKS}
                  onClick={() => {
                    onChange([...blocks, createLessonBlock(option.type)]);
                    close();
                  }}
                >
                  <BlockIcon name={option.type} />+ {option.label}
                </button>
              ),
            )}
            <button
              type="button"
              role="menuitem"
              disabled={blocks.length >= MAX_LESSON_BLOCKS}
              onClick={() => {
                addVideo();
                close();
              }}
            >
              <BlockIcon name="video" />+ Видео по ссылке
            </button>
          </div>
        )}
      </Dropdown>
      <small className="lesson-block-url-hint">
        {limit
          ? 'В уроке уже 40 блоков.'
          : 'Чтобы вставить файл после блока, перетащите его на этот блок.'}
      </small>
    </section>
  );
}
