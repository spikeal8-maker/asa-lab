import { MobileCodeHandle } from './MobileCodeHandle';
import type { ArduinoWorkspaceHandle } from './ArduinoBlocksEditor';
import type { ArduinoBlockCategory } from './arduino-blocks';
import {
  readArduinoProgramState,
  type ArduinoCodeMode,
  type ArduinoProgramState,
} from './arduino-program-state';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react';
import {
  analyseArduinoSourceSupport,
  type ArduinoSourceSupportDiagnostic,
} from '@asa-lab/electronics';
import type { ProductionStateValue, SchematicComponent } from '../api';
import {
  arduinoCompletionsAt,
  insertArduinoCompletion,
  tokenizeArduinoSource,
  type ArduinoCompletion,
  type ArduinoSourceToken,
} from './arduino-source-language';
import { ArduinoCommandReference } from './ArduinoCommandReference';
import { ArduinoSerialMonitor } from './ArduinoSerialMonitor';
import {
  ARDUINO_SNIPPET_MIME,
  arduinoSnippetDropTarget,
  insertArduinoSnippet,
  type ArduinoSnippetDropTarget,
} from './arduino-command-reference';
import type { ElectronicsWorkbenchController } from './use-electronics-workbench';

type BlocksEditor = typeof import('./ArduinoBlocksEditor');
let loadedBlocks: BlocksEditor | undefined;
let pendingBlocks: Promise<BlocksEditor> | undefined;

function loadBlocksEditor(): Promise<BlocksEditor> {
  return (pendingBlocks ??= import('./ArduinoBlocksEditor').then(
    (editor) => {
      loadedBlocks = editor;
      return editor;
    },
    (error: unknown) => {
      pendingBlocks = undefined;
      throw error;
    },
  ));
}

export async function warmArduinoBlocks(
  properties: SchematicComponent['stateProperties'],
  canPrimeSource?: () => boolean,
): Promise<void> {
  const program = readArduinoProgramState(properties);
  if (program.mode !== 'text') {
    await loadBlocksEditor();
    return;
  }
  // Prime the compiler's bounded, exact-source cache outside the open gesture.
  // Never reuse diagnostics here: Serial and Servo consult the live command table.
  if (!canPrimeSource?.() || typeof window.requestIdleCallback !== 'function') return;
  await new Promise<void>((resolve) => window.requestIdleCallback(() => resolve()));
  if (canPrimeSource()) analyseArduinoSourceSupport(program.source);
}

const CATEGORY_ITEMS: readonly {
  id: ArduinoBlockCategory;
  label: string;
  colour: string;
}[] = [
  { id: 'output', label: 'Выход', colour: '#4c97ff' },
  { id: 'control', label: 'Управление', colour: '#ffab19' },
  { id: 'input', label: 'Вход', colour: '#9966ff' },
  { id: 'data', label: 'Мат. данные', colour: '#40bf4a' },
  { id: 'comment', label: 'Замечание', colour: '#8e8e8e' },
  { id: 'variables', label: 'Переменные', colour: '#cf63cf' },
];

const ARDUINO_FLYOUT_MIN_WIDTH = 220;
const ARDUINO_FLYOUT_MAX_WIDTH = 520;
const ARDUINO_FLYOUT_DEFAULT_WIDTH = 290;
const ARDUINO_WORKSPACE_MIN_WIDTH = 300;
const ARDUINO_FLYOUT_STORAGE_KEY = 'asa-lab:electronics:arduino-palette-width-v2';
const ARDUINO_PALETTE_SCALE_STORAGE_KEY = 'asa-lab:electronics:arduino-palette-scale-v2';
const ARDUINO_FONT_SIZE_STORAGE_KEY = 'asa-lab:electronics:arduino-font-size-v1';
const ARDUINO_AUTOCOMPLETE_STORAGE_KEY = 'asa-lab:electronics:arduino-autocomplete-v1';
const ARDUINO_PALETTE_SCALE_MIN = 0.75;
const ARDUINO_PALETTE_SCALE_MAX = 1.25;
const ARDUINO_PALETTE_SCALE_STEP = 0.1;
const ARDUINO_PALETTE_VISUAL_BASELINE = 1.25;
const ARDUINO_FONT_SIZES = [12, 13, 14, 15, 16, 18, 20] as const;

function clampArduinoFlyoutWidth(width: number, drawerWidth: number): number {
  const maximum = Math.max(
    ARDUINO_FLYOUT_MIN_WIDTH,
    Math.min(ARDUINO_FLYOUT_MAX_WIDTH, drawerWidth - ARDUINO_WORKSPACE_MIN_WIDTH),
  );
  return Math.round(Math.min(maximum, Math.max(ARDUINO_FLYOUT_MIN_WIDTH, width)));
}

function initialArduinoFlyoutWidth(): number {
  const stored = Number(localStorage.getItem(ARDUINO_FLYOUT_STORAGE_KEY));
  return Number.isFinite(stored) && stored > 0 ? stored : ARDUINO_FLYOUT_DEFAULT_WIDTH;
}

function initialArduinoPaletteScale(): number {
  const stored = Number(localStorage.getItem(ARDUINO_PALETTE_SCALE_STORAGE_KEY));
  return Number.isFinite(stored) && stored >= ARDUINO_PALETTE_SCALE_MIN
    ? Math.min(ARDUINO_PALETTE_SCALE_MAX, stored)
    : 1;
}

function initialArduinoFontSize(): number {
  const stored = Number(localStorage.getItem(ARDUINO_FONT_SIZE_STORAGE_KEY));
  return ARDUINO_FONT_SIZES.includes(stored as (typeof ARDUINO_FONT_SIZES)[number])
    ? stored
    : window.innerWidth >= 2000
      ? 18
      : 14;
}

function initialArduinoAutocomplete(): boolean {
  return localStorage.getItem(ARDUINO_AUTOCOMPLETE_STORAGE_KEY) !== 'false';
}

function responsiveFlyoutScale(flyoutWidth: number, userScale: number): number {
  const fittedBase = Math.min(0.75, Math.max(0.45, (flyoutWidth - 20) / 455));
  return Math.min(1.18, Math.max(0.42, fittedBase * ARDUINO_PALETTE_VISUAL_BASELINE * userScale));
}

function HorizontalResizeHandle({
  width,
  onWidthChange,
  kind,
  direction,
  step,
  shiftStep,
}: {
  width: number;
  onWidthChange: (width: number) => void;
  kind: 'drawer' | 'palette';
  direction: -1 | 1;
  step: number;
  shiftStep: number;
}): JSX.Element {
  const resizingClass = `arduino-${kind}-resizing`;
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  function stopResize(event: PointerEvent<HTMLDivElement>): void {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    document.documentElement.classList.remove(resizingClass);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    event.stopPropagation();
    const increment = event.shiftKey ? shiftStep : step;
    onWidthChange(width + (event.key === 'ArrowRight' ? direction : -direction) * increment);
  }

  return (
    <div
      className={`arduino-${kind}-resize-handle`}
      role="separator"
      aria-label={
        kind === 'drawer' ? 'Изменить ширину редактора кода' : 'Изменить ширину палитры блоков'
      }
      aria-orientation="vertical"
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        dragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startWidth: width,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        document.documentElement.classList.add(resizingClass);
        event.preventDefault();
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        onWidthChange(
          direction === -1
            ? drag.startWidth + drag.startX - event.clientX
            : drag.startWidth + event.clientX - drag.startX,
        );
      }}
      onPointerUp={stopResize}
      onPointerCancel={stopResize}
      onLostPointerCapture={() => {
        dragRef.current = null;
        document.documentElement.classList.remove(resizingClass);
      }}
    />
  );
}

const MODE_LABELS: Record<ArduinoCodeMode, string> = {
  blocks: 'Блоки',
  'blocks-text': 'Блоки с текстом',
  text: 'Текст',
};

function isArduino(component: SchematicComponent): boolean {
  return component.componentTypeId === 'arduino-uno' || component.variantId === 'arduino-uno';
}

function DownloadIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3v12m0 0l-4-4m4 4l4-4M5 19h14" />
    </svg>
  );
}

function CheckIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m4 12 5 5L20 6" />
    </svg>
  );
}

function CommandsIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h5" />
    </svg>
  );
}

function AutocompleteIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 6h5M5 11h8M5 16h5M15 7l2 2 3-4M15 16h5M17.5 13.5v5" />
    </svg>
  );
}

function ChevronDown(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="m4 6 4 4 4-4" />
    </svg>
  );
}

function highlightedLine(tokens: readonly ArduinoSourceToken[], lineIndex: number): ReactNode {
  return (
    <span className="arduino-code-line" key={lineIndex}>
      {tokens.map((token, index) =>
        token.kind === 'plain' ? (
          token.text
        ) : (
          <span className={`token-${token.kind}`} key={index}>
            {token.text}
          </span>
        ),
      )}
      {'\n'}
    </span>
  );
}

// Before the first caret movement, a statement belongs inside the sketch.
// Ignore braces in comments, literals and preprocessor lines.
function firstExamplePosition(source: string, snippet: string): number {
  if (/^\s*(?:#|void\s+\w+\s*\()/.test(snippet)) return 0;
  const sketch = tokenizeArduinoSource(source)
    .map((line) =>
      line
        .map((token) =>
          ['string', 'comment', 'preprocessor'].includes(token.kind)
            ? ' '.repeat(token.text.length)
            : token.text,
        )
        .join(''),
    )
    .join('\n');
  const setup = /^\s*(?:pinMode|Serial\.begin|servo\.attach|Timer1\.initialize)\s*\(/.test(snippet);
  const target = setup
    ? /\bvoid\s+setup\s*\(\s*(?:void)?\s*\)\s*\{/
    : /\bvoid\s+loop\s*\(\s*(?:void)?\s*\)\s*\{/;
  const start = target.exec(sketch);
  if (!start) return source.length;
  let depth = 1;
  for (let i = start.index + start[0].length; i < sketch.length; i++) {
    if (sketch[i] === '{') depth++;
    if (sketch[i] === '}' && --depth === 0) return i;
  }
  return source.length;
}

function ArduinoSourceEditor({
  source,
  readOnly,
  fontSize,
  completionEnabled,
  diagnosticsOpen: requestedDiagnosticsOpen,
  onChange,
  insertExampleRef,
  onDiagnosticsOpenChange,
}: {
  source: string;
  readOnly: boolean;
  fontSize: number;
  completionEnabled: boolean;
  diagnosticsOpen: boolean | undefined;
  onChange: (source: string) => void;
  insertExampleRef: Ref<(snippet: string) => void>;
  onDiagnosticsOpenChange: (open: boolean) => void;
}): JSX.Element {
  const editorRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingInsertion = useRef<{ source: string; cursor: number } | null>(null);
  const highlightRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ left: 0, top: 0 });
  const [screenHeight, setScreenHeight] = useState(() => window.innerHeight);
  useEffect(() => {
    const resize = () => setScreenHeight(window.innerHeight);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  // The native textarea owns the full sketch. Keep the mirror's line boxes
  // and text, but avoid shaping hidden rows twice. Horizontal scrolling needs
  // the exact width of even an offscreen line, including tabs and wide glyphs.
  const lines = useMemo(() => tokenizeArduinoSource(source), [source]);
  const lineHeight = fontSize * 1.45;
  const firstLine = Math.floor(scroll.top / lineHeight) - 8;
  const lastLine = Math.ceil((scroll.top + screenHeight) / lineHeight) + 8;
  // At the bottom a classic horizontal scrollbar also changes the maximum
  // vertical offset, even when the longest line has scrolled out of view.
  const revealWidth = scroll.left !== 0 || (scroll.top > 0 && lastLine >= lines.length - 1);
  const highlightedLines = useMemo(
    () =>
      lines.map((tokens, index) =>
        index >= firstLine && index <= lastLine ? (
          highlightedLine(tokens, index)
        ) : (
          <span
            className="arduino-code-line"
            key={index}
            style={revealWidth ? undefined : { contentVisibility: 'hidden' }}
          >
            {tokens.map((token) => token.text).join('') + '\n'}
          </span>
        ),
      ),
    [lines, firstLine, lastLine, revealWidth],
  );
  useLayoutEffect(() => {
    // The first scroll can precede the wider mirror layout. Restore any
    // offset the browser clamped before the full width was available.
    if (revealWidth && highlightRef.current && textareaRef.current) {
      highlightRef.current.scrollLeft = textareaRef.current.scrollLeft;
      highlightRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  }, [revealWidth]);
  const lineNumbers = useMemo(
    () => Array.from({ length: lines.length }, (_, index) => index + 1).join('\n'),
    [lines.length],
  );
  const supportDiagnostics = useMemo(() => analyseArduinoSourceSupport(source), [source]);
  const unsupportedCount = supportDiagnostics.filter(
    (diagnostic) => diagnostic.status === 'unsupported',
  ).length;
  const limitedCount = supportDiagnostics.length - unsupportedCount;
  const diagnosticsOpen = requestedDiagnosticsOpen ?? unsupportedCount > 0;
  const previousUnsupportedCountRef = useRef(unsupportedCount);
  const [cursor, setCursor] = useState(0);
  const [completionIndex, setCompletionIndex] = useState(0);
  const [completionDismissed, setCompletionDismissed] = useState(false);
  const [snippetDropTarget, setSnippetDropTarget] = useState<ArduinoSnippetDropTarget | null>(null);

  useEffect(() => {
    const previousCount = previousUnsupportedCountRef.current;
    previousUnsupportedCountRef.current = unsupportedCount;
    if (unsupportedCount > previousCount) onDiagnosticsOpenChange(true);
  }, [onDiagnosticsOpenChange, unsupportedCount]);
  const completion = useMemo(
    () =>
      readOnly || !completionEnabled || completionDismissed
        ? null
        : arduinoCompletionsAt(source, cursor),
    [completionDismissed, completionEnabled, cursor, readOnly, source],
  );
  const beforeCursor = source.slice(0, cursor);
  const cursorLine = beforeCursor.split('\n').length - 1;
  const cursorColumn = beforeCursor.length - (beforeCursor.lastIndexOf('\n') + 1);
  const editor = completion ? editorRef.current : null;
  const editorWidth = editor?.clientWidth ?? 600;
  const editorHeight = editor?.clientHeight ?? 400;
  const inset = editorWidth < 480 ? 6 : 52;
  const suggestionWidth = Math.min(680, Math.max(0, editorWidth - inset - 8));
  const suggestionPosition = {
    left: Math.max(
      inset,
      Math.min(
        editorWidth - suggestionWidth - 8,
        56 + cursorColumn * fontSize * 0.61 - scroll.left,
      ),
    ),
    top: Math.max(
      8,
      Math.min(editorHeight - 275, 10 + (cursorLine + 1) * fontSize * 1.45 - scroll.top),
    ),
    width: suggestionWidth,
  };

  useEffect(() => setCompletionIndex(0), [completion?.from, completion?.items]);

  useEffect(() => setCompletionDismissed(false), [completionEnabled]);

  const positioned = useRef(false);
  function updateCursor(position: number): void {
    setCursor(position);
    positioned.current = true;
  }

  function syncScroll(target: HTMLTextAreaElement): void {
    if (highlightRef.current) {
      highlightRef.current.scrollTop = target.scrollTop;
      highlightRef.current.scrollLeft = target.scrollLeft;
    }
    if (gutterRef.current) gutterRef.current.scrollTop = target.scrollTop;
    setScroll({ left: target.scrollLeft, top: target.scrollTop });
  }

  // Place the caret in the same commit as the controlled value. An RAF here
  // can overwrite a subsequent selection, paste or change of focus.
  useLayoutEffect(() => {
    const insertion = pendingInsertion.current;
    const textarea = textareaRef.current;
    if (!insertion) return;
    pendingInsertion.current = null;
    if (!textarea || readOnly || textarea.value !== insertion.source) return;
    textarea.focus();
    textarea.setSelectionRange(insertion.cursor, insertion.cursor);
  });

  function applyInsertion(insertion: { source: string; cursor: number }): void {
    pendingInsertion.current = insertion;
    onChange(insertion.source);
    updateCursor(insertion.cursor);
  }

  function applyCompletion(item: ArduinoCompletion, key: 'Enter' | 'Tab'): void {
    if (!completion) return;
    setCompletionDismissed(true);
    applyInsertion(insertArduinoCompletion(source, completion.from, cursor, item, key));
  }

  function applySnippet(snippet: string, position: number): void {
    applyInsertion(insertArduinoSnippet(source, snippet, position));
  }

  useImperativeHandle(insertExampleRef, () => (snippet: string) => {
    if (readOnly) return;
    const at = positioned.current ? cursor : firstExamplePosition(source, snippet);
    setCompletionDismissed(true);
    applySnippet(snippet, at);
  });

  function acceptsArduinoSnippet(event: DragEvent<HTMLTextAreaElement>): boolean {
    return !readOnly && Array.from(event.dataTransfer.types).includes(ARDUINO_SNIPPET_MIME);
  }

  function dropTargetFor(event: DragEvent<HTMLTextAreaElement>): ArduinoSnippetDropTarget {
    const bounds = event.currentTarget.getBoundingClientRect();
    return arduinoSnippetDropTarget(
      source,
      event.clientY - bounds.top,
      event.currentTarget.scrollTop,
      fontSize,
    );
  }

  function revealDiagnostic(diagnostic: ArduinoSourceSupportDiagnostic): void {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    textarea.setSelectionRange(diagnostic.start, diagnostic.start + diagnostic.length);
    updateCursor(diagnostic.start);
    const lineHeight = fontSize * 1.45;
    textarea.scrollTop = Math.max(0, (diagnostic.line - 2) * lineHeight);
    syncScroll(textarea);
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    // IME confirmation belongs to the keyboard. Some mobile browsers clear
    // isComposing on the final Enter but still report the IME key code.
    if (!completion || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setCompletionDismissed(true);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      setCompletionIndex(
        (current) => (current + direction + completion.items.length) % completion.items.length,
      );
      return;
    }
    if (event.key === 'Tab' || event.key === 'Enter') {
      event.preventDefault();
      applyCompletion(
        completion.items[
          Math.min(completionIndex, completion.items.length - 1)
        ] as ArduinoCompletion,
        event.key,
      );
      return;
    }
  }
  return (
    <div
      className={`arduino-source-editor${readOnly ? ' read-only' : ''}${diagnosticsOpen ? ' diagnostics-open' : ''}`}
      style={{ '--arduino-code-size': `${fontSize}px` } as React.CSSProperties}
      ref={editorRef}
    >
      <div
        className="arduino-code-gutter"
        style={{ whiteSpace: 'pre', paddingBottom: 60 }}
        ref={gutterRef}
        aria-hidden="true"
      >
        {lineNumbers}
        {/* Leave the gutter room to match the textarea with classic scrollbars. */}
        <span style={{ height: 32 }} />
      </div>
      <pre className="arduino-code-highlight" ref={highlightRef} aria-hidden="true">
        {highlightedLines}
      </pre>
      <textarea
        ref={textareaRef}
        value={source}
        readOnly={readOnly}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        aria-invalid={unsupportedCount > 0}
        aria-label={readOnly ? 'Сгенерированный код Arduino' : 'Код Arduino C++'}
        aria-describedby="arduino-source-editor-status arduino-source-diagnostics"
        onChange={(event) => {
          setCompletionDismissed(false);
          onChange(event.target.value);
          updateCursor(event.currentTarget.selectionStart);
        }}
        onClick={(event) => {
          setCompletionDismissed(false);
          updateCursor(event.currentTarget.selectionStart);
        }}
        onKeyDown={handleEditorKeyDown}
        onKeyUp={(event) => updateCursor(event.currentTarget.selectionStart)}
        onSelect={(event) => updateCursor(event.currentTarget.selectionStart)}
        onScroll={(event) => syncScroll(event.currentTarget)}
        onDragEnter={(event) => {
          if (!acceptsArduinoSnippet(event)) return;
          event.preventDefault();
          setSnippetDropTarget(dropTargetFor(event));
        }}
        onDragOver={(event) => {
          if (!acceptsArduinoSnippet(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setSnippetDropTarget(dropTargetFor(event));
        }}
        onDragLeave={() => setSnippetDropTarget(null)}
        onDrop={(event) => {
          if (!acceptsArduinoSnippet(event)) return;
          event.preventDefault();
          const target = dropTargetFor(event);
          setSnippetDropTarget(null);
          const snippet = event.dataTransfer.getData(ARDUINO_SNIPPET_MIME);
          if (snippet) applySnippet(snippet, target.position);
        }}
      />
      {snippetDropTarget ? (
        <div
          className="arduino-snippet-drop-line"
          style={{ top: `${snippetDropTarget.top}px` }}
          aria-hidden="true"
        >
          <span>
            {snippetDropTarget.lineIndex < highlightedLines.length
              ? `Вставить перед строкой ${snippetDropTarget.lineIndex + 1}`
              : `Добавить строку ${snippetDropTarget.lineIndex + 1}`}
          </span>
        </div>
      ) : null}
      {completion ? (
        <div
          className="arduino-code-suggestions"
          role="listbox"
          aria-label="Подсказки Arduino"
          style={suggestionPosition}
        >
          {completion.items.map((item, index) => (
            <button
              type="button"
              key={item.label}
              className={`${index === completionIndex ? 'active ' : ''}support-${item.support}`}
              role="option"
              aria-selected={index === completionIndex}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyCompletion(item, 'Tab')}
            >
              <code>{item.label}</code>
              <span className="arduino-code-suggestion-copy">
                <span>
                  {item.support === 'unsupported' ? '⚠ Пока не работает · ' : ''}
                  {item.detail}
                </span>
                <em>{item.example}</em>
              </span>
            </button>
          ))}
        </div>
      ) : null}
      <section
        className={`arduino-code-check${diagnosticsOpen ? ' open' : ''}${unsupportedCount > 0 ? ' has-blockers' : diagnosticsOpen && limitedCount > 0 ? ' has-limitations' : ''}`}
        id="arduino-source-diagnostics"
        aria-label="Проверка кода Arduino"
        aria-live="polite"
      >
        <button
          type="button"
          className="arduino-code-check-title"
          aria-expanded={diagnosticsOpen}
          aria-controls="arduino-code-check-body"
          onClick={() => onDiagnosticsOpenChange(!diagnosticsOpen)}
        >
          <span className="arduino-code-check-icon" aria-hidden="true">
            {unsupportedCount > 0 ? '!' : '✓'}
          </span>
          <strong>Проверка кода</strong>
          <span className={`arduino-code-check-count${unsupportedCount > 0 ? ' active' : ''}`}>
            {unsupportedCount > 0 ? <>Блокирующих: {unsupportedCount}</> : 'Можно запускать'}
          </span>
          <span className="arduino-code-check-count">Примечаний: {limitedCount}</span>
          <span className="arduino-code-check-summary" id="arduino-source-editor-status">
            {completion
              ? 'Enter — строка · Tab — вставить · Esc — закрыть'
              : unsupportedCount > 0
                ? 'Моделирование заблокировано'
                : null}
          </span>
          <ChevronDown />
        </button>
        {diagnosticsOpen ? (
          <div className="arduino-code-check-body" id="arduino-code-check-body">
            <p>
              {unsupportedCount > 0
                ? 'Исправьте указанные ошибки и неподдерживаемые команды перед запуском. Это проверка симулятора, не компиляция C++.'
                : limitedCount > 0
                  ? 'Примечания ниже не блокируют запуск. Нажмите на строку, чтобы перейти к команде.'
                  : 'Ошибок для симулятора не найдено. Это не компиляция Arduino C++.'}
            </p>
            <div className="arduino-code-check-messages">
              {supportDiagnostics.map((diagnostic) => (
                <button
                  type="button"
                  key={`${diagnostic.code}-${diagnostic.start}`}
                  className={diagnostic.status}
                  onClick={() => revealDiagnostic(diagnostic)}
                  title={`Перейти к строке ${diagnostic.line}`}
                >
                  <span>{diagnostic.status === 'unsupported' ? '!' : '◐'}</span>
                  <code>строка {diagnostic.line}</code>
                  <span>{diagnostic.message}</span>
                </button>
              ))}
              {supportDiagnostics.length === 0 ? <span>Сообщений нет.</span> : null}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

export interface ArduinoCodePanelHandle {
  /** Publish the live block graph synchronously before an enclosing host action. */
  flushPendingPublication: () => void;
  /** Reveal the first root after an embedding viewport change; never edits the graph. */
  revealProgramStart: () => void;
}

function ArduinoToolbarOverflow({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}): JSX.Element {
  // Standalone Electronics keeps its original direct toolbar DOM/CSS selectors.
  // Only Robotics with a trailing simulation controller needs a scrollable group.
  return active ? <div className="arduino-code-toolbar-scroll">{children}</div> : <>{children}</>;
}

export function ArduinoCodePanel({
  controller: c,
  open,
  drawerWidth,
  onDrawerWidthChange,
  mobileHeightPercent,
  onMobileHeightChange,
  onClose,
  programHandleRef,
  toolbarActions,
  toolbarAccessory,
  renderSidebarToggle,
  idleWhenEmpty = false,
  layoutRevision,
  collapsiblePalette = false,
  allowDownload = true,
}: {
  controller: ElectronicsWorkbenchController;
  open: boolean;
  drawerWidth: number;
  onDrawerWidthChange: (width: number) => void;
  mobileHeightPercent: number;
  onMobileHeightChange: (value: number) => void;
  onClose: () => void;
  programHandleRef?: Ref<ArduinoCodePanelHandle>;
  toolbarActions?: ReactNode;
  toolbarAccessory?: ReactNode;
  /** A host toolbar can mirror the active palette or reference without owning editor state. */
  renderSidebarToggle?:
    ((expanded: boolean, toggle: () => void, text: boolean) => ReactNode) | undefined;
  idleWhenEmpty?: boolean;
  layoutRevision?: number;
  /** Enable the built-in toggle only when the host has no palette control of its own. */
  collapsiblePalette?: boolean;
  allowDownload?: boolean;
}): JSX.Element {
  const boards = useMemo(
    () => c.document?.components.filter(isArduino) ?? [],
    [c.document?.components],
  );
  const preferredBoard =
    c.selection?.kind === 'component'
      ? boards.find(
          (board) => c.selection?.kind === 'component' && c.selection.ids.includes(board.id),
        )
      : undefined;
  const [boardId, setBoardId] = useState(() => preferredBoard?.id ?? boards[0]?.id ?? '');
  const selectedBoard = boards.find((board) => board.id === boardId) ?? boards[0];
  const [preferredFlyoutWidth, setPreferredFlyoutWidth] = useState(initialArduinoFlyoutWidth);
  // A bottom sheet and the combined view can be narrower than the saved drawer.
  const [blockHost, setBlockHost] = useState<HTMLDivElement | null>(null);
  const [blockWidth, setBlockWidth] = useState<number>();
  useEffect(() => {
    if (!blockHost) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setBlockWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(blockHost);
    return () => observer.disconnect();
  }, [blockHost]);
  const available = blockWidth ?? Math.min(window.innerWidth, drawerWidth);
  const flyoutWidth =
    collapsiblePalette && available < 580
      ? Math.max(ARDUINO_FLYOUT_MIN_WIDTH, Math.min(available - 68, 288, preferredFlyoutWidth))
      : clampArduinoFlyoutWidth(preferredFlyoutWidth, available);
  const [paletteVisible, setPaletteVisible] = useState<boolean | null>(null);

  const [paletteScale, setPaletteScale] = useState(initialArduinoPaletteScale);
  const effectivePaletteScale = responsiveFlyoutScale(flyoutWidth, paletteScale);
  const [program, setProgram] = useState<ArduinoProgramState>(() =>
    readArduinoProgramState(selectedBoard?.stateProperties),
  );
  const showPalette =
    !collapsiblePalette || (paletteVisible ?? (available >= 860 && program.mode === 'blocks'));
  const programRef = useRef(program);
  const initializeOnConvertRef = useRef<string | undefined>(undefined);
  const programWorkspaceRef = useRef<ArduinoWorkspaceHandle | null>(null);
  const hasSavedWorkspace =
    typeof selectedBoard?.stateProperties?.['arduinoWorkspace'] === 'string';
  // A host can request the first block before the lazy workspace has loaded
  // or before its initial fit. Coalesce such requests for this board only.
  const pendingReveal = useRef<string | null>(null);
  const revealProgramStart = useCallback(() => {
    pendingReveal.current =
      programRef.current.mode !== 'text' && !programWorkspaceRef.current?.revealProgramStart()
        ? boardId
        : null;
  }, [boardId]);
  useImperativeHandle(
    programHandleRef,
    () => ({
      flushPendingPublication: () => programWorkspaceRef.current?.flushPendingPublication(),
      revealProgramStart,
    }),
    [revealProgramStart],
  );
  const insertExampleRef = useRef<((snippet: string) => void) | null>(null);
  const [category, setCategory] = useState<ArduinoBlockCategory>('output');
  const [fontSize, setFontSize] = useState(initialArduinoFontSize);
  const [autocompleteEnabled, setAutocompleteEnabled] = useState(initialArduinoAutocomplete);
  // The text editor already checks the current source, including on board switch.
  // An unset preference means it should expand when that check finds a blocker.
  const [diagnosticsOpen, setDiagnosticsOpen] = useState<boolean>();
  const [commandReferenceOpen, setCommandReferenceOpen] = useState(false);
  useEffect(() => {
    if (layoutRevision === undefined) return;
    setPaletteVisible(null);
    setCommandReferenceOpen(false);
  }, [layoutRevision]);
  const [pendingMode, setPendingMode] = useState<ArduinoCodeMode | null>(null);
  const [blocks, setBlocks] = useState(() => loadedBlocks);
  const [loadFailed, setLoadFailed] = useState(false);
  const needsBlocks =
    Boolean(selectedBoard) &&
    (program.mode !== 'text' || (pendingMode !== null && pendingMode !== 'text'));
  useEffect(() => {
    if (!needsBlocks || blocks || loadFailed) return;
    let active = true;
    void loadBlocksEditor().then(
      (editor) => {
        if (active) setBlocks(editor);
      },
      () => {
        if (active) setLoadFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [needsBlocks, blocks, loadFailed]);
  // A preloaded Scratch module still builds its SVG synchronously in an effect.
  // On first open let the workbench paint the toolbar and Serial monitor first.
  // New boards must still publish their default sketch immediately.
  const [canMountWorkspace, setCanMountWorkspace] = useState(
    () => !collapsiblePalette || !hasSavedWorkspace || program.mode === 'text',
  );
  useEffect(() => {
    if (canMountWorkspace || !open || !needsBlocks) return;
    let task: number | undefined;
    const frame = window.requestAnimationFrame(() => {
      task = window.setTimeout(() => setCanMountWorkspace(true), 0);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (task !== undefined) window.clearTimeout(task);
    };
  }, [canMountWorkspace, open, needsBlocks]);
  const ScratchWorkspace = canMountWorkspace ? blocks?.ScratchWorkspace : undefined;
  const modeMenuRef = useRef<HTMLDetailsElement>(null);
  const inputSettingsButtonRef = useRef<HTMLButtonElement>(null);
  const [inputSettings, setInputSettings] = useState<{
    pins: readonly string[];
    inferred: ReadonlySet<string>;
    unresolved: boolean;
  } | null>(null);

  const activateBoard = useCallback((board: SchematicComponent): void => {
    pendingReveal.current = null;
    const nextProgram = readArduinoProgramState(board.stateProperties);
    programRef.current = nextProgram;
    setProgram(nextProgram);
    setBoardId(board.id);
    setPendingMode(null);
    setInputSettings(null);
    setDiagnosticsOpen(undefined);
  }, []);

  useEffect(() => {
    if (boards.length > 0 && !boards.some((board) => board.id === boardId)) {
      activateBoard(boards[0] as SchematicComponent);
    }
  }, [activateBoard, boardId, boards]);

  useEffect(() => {
    if (preferredBoard?.id && preferredBoard.id !== boardId) activateBoard(preferredBoard);
  }, [activateBoard, boardId, preferredBoard]);

  // External document changes (including Undo/Redo) restore the per-board
  // settings/source pair without reloading the live block workspace.
  useEffect(() => {
    if (!selectedBoard || selectedBoard.id !== boardId) return;
    const next = readArduinoProgramState(selectedBoard.stateProperties);
    // A block diagram may be much larger than the source. Never stringify it
    // twice for each text edit or Serial toggle.
    const current = programRef.current;
    if (
      next.source === current.source &&
      next.mode === current.mode &&
      next.workspaceJson === current.workspaceJson &&
      next.serialOpen === current.serialOpen &&
      next.baudRate === current.baudRate &&
      next.inputPins.length === current.inputPins.length &&
      next.inputPins.every((pin, index) => pin === current.inputPins[index])
    )
      return;
    programRef.current = next;
    setProgram(next);
  }, [boardId, selectedBoard]);

  useEffect(() => {
    localStorage.setItem(ARDUINO_FLYOUT_STORAGE_KEY, String(preferredFlyoutWidth));
  }, [preferredFlyoutWidth]);

  useEffect(() => {
    localStorage.setItem(ARDUINO_PALETTE_SCALE_STORAGE_KEY, String(paletteScale));
  }, [paletteScale]);

  useEffect(() => {
    localStorage.setItem(ARDUINO_FONT_SIZE_STORAGE_KEY, String(fontSize));
  }, [fontSize]);

  useEffect(() => {
    localStorage.setItem(ARDUINO_AUTOCOMPLETE_STORAGE_KEY, String(autocompleteEnabled));
  }, [autocompleteEnabled]);

  useEffect(() => {
    if (program.mode === 'text') pendingReveal.current = null;
    if (program.mode === 'blocks' && commandReferenceOpen) setCommandReferenceOpen(false);
  }, [commandReferenceOpen, program.mode]);

  function persist(next: ArduinoProgramState): void {
    if (!selectedBoard) return;
    // Input is already visible. Commit it before Save or navigation can read
    // the document, including genuine block edits.
    const properties: Readonly<Record<string, ProductionStateValue>> = {
      arduinoCodeMode: next.mode,
      ...(hasSavedWorkspace || next.workspaceJson ? { arduinoWorkspace: next.workspaceJson } : {}),
      arduinoSource: next.source,
      arduinoSerialOpen: next.serialOpen,
      arduinoBaudRate: next.baudRate,
      ...(next.inputPins.length > 0 || selectedBoard.stateProperties?.['arduinoInputPins']
        ? { arduinoInputPins: next.inputPins }
        : {}),
    };
    c.updateArduinoProgram(selectedBoard.id, properties);
  }

  function setSerialOpen(serialOpen: boolean): void {
    if (!selectedBoard) return;
    const next = { ...programRef.current, serialOpen };
    programRef.current = next;
    setProgram(next);
    // Opening the monitor is not an edit to the program. In particular, do
    // not materialise implied mode, baud rate or Blink in legacy documents.
    c.updateArduinoProgram(selectedBoard.id, { arduinoSerialOpen: serialOpen });
  }

  function updateProgram(patch: Partial<ArduinoProgramState>): void {
    // A pending block edit is its own Undo step; commit it before the atomic
    // input-settings/source change, so Undo does not leave stale live blocks.
    if ((patch.inputPins || patch.mode) && programRef.current.mode !== 'text') {
      programWorkspaceRef.current?.flushPendingPublication();
    }
    let next = { ...programRef.current, ...patch };
    if (patch.inputPins && next.mode !== 'text' && blocks) {
      const { generateArduinoCode, withSavedArduinoWorkspace } = blocks;
      const handle = programWorkspaceRef.current;
      const live = handle?.workspace;
      if (live) {
        next = {
          ...next,
          source: generateArduinoCode(live, next.inputPins, idleWhenEmpty),
        };
      } else if (!handle && next.workspaceJson) {
        next = {
          ...next,
          source: withSavedArduinoWorkspace(next.workspaceJson, (workspace) =>
            generateArduinoCode(workspace, next.inputPins, idleWhenEmpty),
          ),
        };
      }
    }
    programRef.current = next;
    setProgram(next);
    persist(next);
  }

  function closeInputSettings(): void {
    setInputSettings(null);
    modeMenuRef.current?.setAttribute('open', '');
    inputSettingsButtonRef.current?.focus();
  }

  function openInputSettings(): void {
    // Source-only C++ never consumes the block generator's input-pin settings.
    if (programRef.current.mode === 'text' || !blocks || !canMountWorkspace) return;
    const { arduinoPinSetup, activeArduinoGraph, withSavedArduinoWorkspace } = blocks;
    const current = programRef.current;
    const handle = programWorkspaceRef.current;
    const live = handle?.workspace;
    const roles = live
      ? arduinoPinSetup(activeArduinoGraph(live).blocks)
      : !handle && current.mode !== 'text' && current.workspaceJson
        ? withSavedArduinoWorkspace(current.workspaceJson, (workspace) =>
            arduinoPinSetup(activeArduinoGraph(workspace).blocks),
          )
        : arduinoPinSetup([]);
    setInputSettings({
      pins: [...arduinoPinSetup([], current.inputPins).inputs],
      inferred: roles.inputs,
      unresolved: roles.unresolvedInputs.length > 0,
    });
    modeMenuRef.current?.removeAttribute('open');
  }

  function chooseMode(mode: ArduinoCodeMode): void {
    modeMenuRef.current?.removeAttribute('open');
    if (mode === program.mode) return;
    if (mode === 'text' && program.mode !== 'text') {
      setPendingMode(mode);
      return;
    }
    if (mode !== 'text' && program.mode === 'text') {
      setPendingMode(mode);
      return;
    }
    updateProgram({ mode });
  }

  function confirmModeChange(): void {
    if (!pendingMode || (pendingMode !== 'text' && !blocks)) return;
    if (pendingMode !== 'text' && !hasSavedWorkspace) {
      initializeOnConvertRef.current = selectedBoard?.id;
    }
    updateProgram({ mode: pendingMode });
    setPendingMode(null);
  }

  function downloadSource(): void {
    if (!allowDownload) return;
    programWorkspaceRef.current?.flushPendingPublication();
    const url = URL.createObjectURL(
      new Blob([programRef.current.source], { type: 'text/x-c++src' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `${selectedBoard?.name?.trim() || 'arduino-uno'}.ino`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function checkProgram(): void {
    programWorkspaceRef.current?.flushPendingPublication();
    const diagnostics = analyseArduinoSourceSupport(programRef.current.source);
    const unsupported = diagnostics.filter((diagnostic) => diagnostic.status === 'unsupported');
    setDiagnosticsOpen(unsupported.length > 0);
    if (unsupported.length > 0) {
      c.setNotice(
        `Проверка Arduino: блокирующих ошибок — ${unsupported.length}. Исправьте их перед запуском.`,
      );
      return;
    }
    c.setNotice('Проверка Arduino: код можно запускать.');
  }

  function appendCommandSnippet(snippet: string): void {
    insertExampleRef.current?.(snippet);
  }

  const blockStatus = loadFailed ? (
    <button type="button" onClick={() => setLoadFailed(false)}>
      Не удалось загрузить блоки. Повторить
    </button>
  ) : (
    <span role="status">Открываем блоки…</span>
  );

  const compactBlocks = collapsiblePalette && program.mode === 'blocks';
  const mobileControls = (
    <MobileCodeHandle
      height={mobileHeightPercent}
      onHeightChange={onMobileHeightChange}
      onClose={onClose}
    />
  );
  if (!selectedBoard) {
    return (
      <section
        className={`arduino-code-panel empty ${open ? 'open' : 'closed'}`}
        aria-label="Редактор кода Arduino"
        aria-hidden={!open}
      >
        <HorizontalResizeHandle
          kind="drawer"
          direction={-1}
          step={16}
          shiftStep={48}
          width={drawerWidth}
          onWidthChange={onDrawerWidthChange}
        />
        {mobileControls}
        <div className="arduino-code-empty-state">
          <strong>Добавьте Arduino Uno R3</strong>
          <p>После добавления платы здесь появятся Scratch-блоки, C++ и монитор порта.</p>
        </div>
      </section>
    );
  }

  return (
    <section
      className={`arduino-code-panel ${open ? 'open' : 'closed'}`}
      aria-label="Редактор кода Arduino"
      aria-hidden={!open}
      onPointerDownCapture={(event) => {
        const menu = modeMenuRef.current;
        if (menu?.open && !menu.contains(event.target as Node)) {
          menu.removeAttribute('open');
        }
      }}
    >
      {open &&
        renderSidebarToggle &&
        (program.mode === 'text'
          ? renderSidebarToggle(
              commandReferenceOpen,
              () => setCommandReferenceOpen(!commandReferenceOpen),
              true,
            )
          : renderSidebarToggle(showPalette, () => setPaletteVisible(!showPalette), false))}
      <HorizontalResizeHandle
        kind="drawer"
        direction={-1}
        step={16}
        shiftStep={48}
        width={drawerWidth}
        onWidthChange={onDrawerWidthChange}
      />
      {compactBlocks ? null : mobileControls}
      <header
        className={`arduino-code-toolbar mode-${program.mode}`}
        data-compact-blocks={compactBlocks || undefined}
      >
        {/* Keep this popover outside the scrolling tools so its menu is not clipped. */}
        <details className="arduino-mode-menu" ref={modeMenuRef}>
          <summary
            aria-label={MODE_LABELS[program.mode]}
            data-compact-label={program.mode === 'blocks-text' ? 'Блоки+' : undefined}
          >
            <span className="arduino-mode-name">{MODE_LABELS[program.mode]}</span>
            <ChevronDown />
          </summary>
          <div className="arduino-mode-popover">
            <strong>РЕЖИМ РЕДАКТИРОВАНИЯ</strong>
            {(['blocks', 'blocks-text', 'text'] as const).map((mode) => (
              <button
                type="button"
                key={mode}
                className={program.mode === mode ? 'active' : ''}
                disabled={!blocks && program.mode !== 'text' && mode !== 'text'}
                onClick={() => chooseMode(mode)}
              >
                {MODE_LABELS[mode]}
              </button>
            ))}
            {program.mode !== 'text' ? (
              <button
                type="button"
                ref={inputSettingsButtonRef}
                disabled={!ScratchWorkspace}
                onClick={openInputSettings}
              >
                Настройки блоков
              </button>
            ) : null}
            {compactBlocks && allowDownload ? (
              <button
                type="button"
                className="arduino-mode-download"
                onClick={() => {
                  modeMenuRef.current?.removeAttribute('open');
                  downloadSource();
                }}
              >
                Скачать .ino
              </button>
            ) : null}
          </div>
        </details>
        <ArduinoToolbarOverflow active={Boolean(toolbarActions)}>
          {collapsiblePalette && program.mode !== 'text' ? (
            <button
              type="button"
              className="arduino-palette-toggle"
              aria-expanded={showPalette}
              aria-label={showPalette ? 'Скрыть палитру' : 'Палитра'}
              title={showPalette ? 'Скрыть палитру' : 'Показать палитру'}
              onClick={() => setPaletteVisible(!showPalette)}
            >
              Палитра
            </button>
          ) : null}
          {program.mode !== 'blocks' ? (
            <button
              type="button"
              className="arduino-toolbar-button arduino-check-button"
              onClick={checkProgram}
              title="Проверить совместимость кода с симулятором (не компиляция)"
            >
              <CheckIcon />
              <span>Проверить код</span>
            </button>
          ) : null}
          {allowDownload ? (
            <button
              type="button"
              className="arduino-square-button arduino-download-button"
              onClick={downloadSource}
              title="Скачать .ino"
            >
              <DownloadIcon />
            </button>
          ) : null}
          {program.mode !== 'blocks' ? (
            <button
              type="button"
              className={`arduino-toolbar-button arduino-commands-button${commandReferenceOpen ? ' active' : ''}`}
              title="Справочник команд Arduino"
              aria-expanded={commandReferenceOpen}
              onClick={() => setCommandReferenceOpen((current) => !current)}
            >
              <CommandsIcon />
              <span>Команды</span>
            </button>
          ) : null}
          {program.mode === 'text' ? (
            <button
              type="button"
              className={`arduino-toolbar-button arduino-autocomplete-button${autocompleteEnabled ? ' active' : ''}`}
              title={autocompleteEnabled ? 'Отключить автодополнение' : 'Включить автодополнение'}
              aria-label={
                autocompleteEnabled ? 'Отключить автодополнение' : 'Включить автодополнение'
              }
              aria-pressed={autocompleteEnabled}
              onClick={() => setAutocompleteEnabled((current) => !current)}
            >
              <AutocompleteIcon />
              <span>Авто</span>
            </button>
          ) : null}
          {program.mode !== 'blocks' ? (
            <label className="arduino-font-size-select" title="Размер текста">
              <span aria-hidden="true">Aa</span>
              <select
                value={fontSize}
                onChange={(event) => setFontSize(Number(event.target.value))}
                aria-label="Размер текста Arduino"
              >
                {ARDUINO_FONT_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size} px
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <span className="arduino-code-toolbar-spacer" />
          <select
            className="arduino-board-select"
            data-single={boards.length === 1}
            value={selectedBoard.id}
            aria-label="Программируемая плата"
            title={`Активная плата: ${selectedBoard.name?.trim() || 'Arduino Uno R3'}`}
            onChange={(event) => {
              const nextBoard = boards.find((board) => board.id === event.target.value);
              if (!nextBoard) return;
              activateBoard(nextBoard);
              c.selectComponent(nextBoard.id, false);
            }}
          >
            {boards.map((board, index) => (
              <option key={board.id} value={board.id}>
                {index + 1} ({board.name?.trim() || 'Arduino Uno R3'})
              </option>
            ))}
          </select>
        </ArduinoToolbarOverflow>
        {compactBlocks ? mobileControls : null}
        {toolbarAccessory ? (
          <div className="arduino-code-toolbar-accessory">{toolbarAccessory}</div>
        ) : null}
        {toolbarActions ? (
          <div className="arduino-code-toolbar-actions">{toolbarActions}</div>
        ) : null}
      </header>
      <div
        className={`arduino-code-body mode-${program.mode}${program.mode !== 'blocks' && commandReferenceOpen ? ' commands-open' : ''}`}
      >
        <ArduinoCommandReference
          open={commandReferenceOpen && program.mode !== 'blocks'}
          canInsert={program.mode === 'text'}
          onClose={() => setCommandReferenceOpen(false)}
          onInsert={appendCommandSnippet}
        />
        {program.mode !== 'text' && !ScratchWorkspace ? (
          <div className="arduino-block-editor" style={{ display: 'grid', placeItems: 'center' }}>
            {blockStatus}
          </div>
        ) : null}
        {program.mode !== 'text' && ScratchWorkspace && selectedBoard.id === boardId ? (
          <div
            className="arduino-block-editor"
            ref={setBlockHost}
            style={{ '--arduino-flyout-width': `${flyoutWidth}px` } as CSSProperties}
            data-palette={collapsiblePalette ? (showPalette ? 'open' : 'closed') : undefined}
          >
            <HorizontalResizeHandle
              kind="palette"
              direction={1}
              step={12}
              shiftStep={40}
              width={flyoutWidth}
              onWidthChange={(width) =>
                setPreferredFlyoutWidth(
                  Math.min(ARDUINO_FLYOUT_MAX_WIDTH, Math.max(ARDUINO_FLYOUT_MIN_WIDTH, width)),
                )
              }
            />
            <ScratchWorkspace
              key={selectedBoard.id}
              initialWorkspace={program.workspaceJson}
              initialize={
                initializeOnConvertRef.current === selectedBoard.id ||
                !['arduinoSource', 'arduinoWorkspace', 'arduinoCodeMode'].some(
                  (key) => key in (selectedBoard.stateProperties ?? {}),
                )
              }
              inputPins={program.inputPins}
              idleWhenEmpty={idleWhenEmpty}
              programWorkspaceRef={programWorkspaceRef}
              onLayoutReady={() => {
                if (pendingReveal.current === boardId) revealProgramStart();
              }}
              onPaletteDrag={
                collapsiblePalette && available < 580 ? () => setPaletteVisible(false) : undefined
              }
              category={category}
              flyoutWidth={showPalette ? flyoutWidth : 0}
              paletteScale={effectivePaletteScale}
              onChange={(workspaceJson, source) => {
                initializeOnConvertRef.current = undefined;
                updateProgram({ workspaceJson, source });
              }}
              onError={c.setNotice}
            />
            <div className="arduino-block-categories" role="tablist" aria-label="Категории блоков">
              {CATEGORY_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={category === item.id}
                  className={category === item.id ? 'active' : ''}
                  onClick={() => setCategory(item.id)}
                >
                  <span style={{ background: item.colour }} />
                  {item.label}
                </button>
              ))}
            </div>
            <div
              className="arduino-palette-scale"
              role="group"
              aria-label="Размер блоков в палитре"
            >
              <button
                type="button"
                aria-label="Уменьшить блоки в палитре"
                disabled={paletteScale <= ARDUINO_PALETTE_SCALE_MIN}
                onClick={() =>
                  setPaletteScale((scale) =>
                    Math.max(ARDUINO_PALETTE_SCALE_MIN, scale - ARDUINO_PALETTE_SCALE_STEP),
                  )
                }
              >
                −
              </button>
              <output aria-label="Текущий размер блоков">{Math.round(paletteScale * 100)}%</output>
              <button
                type="button"
                aria-label="Увеличить блоки в палитре"
                disabled={paletteScale >= ARDUINO_PALETTE_SCALE_MAX}
                onClick={() =>
                  setPaletteScale((scale) =>
                    Math.min(ARDUINO_PALETTE_SCALE_MAX, scale + ARDUINO_PALETTE_SCALE_STEP),
                  )
                }
              >
                +
              </button>
            </div>
          </div>
        ) : null}
        {program.mode !== 'blocks' ? (
          <ArduinoSourceEditor
            key={selectedBoard.id}
            source={program.source}
            readOnly={program.mode === 'blocks-text'}
            fontSize={fontSize}
            completionEnabled={autocompleteEnabled}
            diagnosticsOpen={diagnosticsOpen}
            onChange={(source) => updateProgram({ source })}
            insertExampleRef={insertExampleRef}
            onDiagnosticsOpenChange={setDiagnosticsOpen}
          />
        ) : null}
      </div>
      <ArduinoSerialMonitor
        open={open && program.serialOpen}
        running={c.simulationRunning}
        boardId={selectedBoard.id}
        store={c.serialStore}
        onOpenChange={setSerialOpen}
        onSend={c.sendArduinoSerialRx}
      />
      {inputSettings && blocks && program.mode !== 'text' ? (
        <div className="arduino-confirm-backdrop" role="presentation">
          <section
            className="arduino-confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Настройки блоков — входные порты"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                closeInputSettings();
              }
              if (event.key !== 'Tab') return;
              const controls = [
                ...event.currentTarget.querySelectorAll<HTMLElement>(
                  'button, input:not(:disabled)',
                ),
              ];
              const first = controls[0],
                last = controls[controls.length - 1];
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
              }
            }}
          >
            <header>
              <strong>Настройки блоков — входные порты</strong>
              <button
                type="button"
                autoFocus
                aria-label="Закрыть настройки блоков"
                onClick={closeInputSettings}
              >
                ×
              </button>
            </header>
            <p>
              Эта настройка влияет только на pinMode() в C++, созданном из блоков. Автоматически
              определённые входы отмечены и недоступны для изменения. Остальные GPIO генератор
              настраивает как OUTPUT. Ручной C++ не изменяется.
            </p>
            {inputSettings.unresolved ? (
              <p>
                Номер входного порта задан выражением или переменной. Его нельзя определить заранее:
                отметьте все возможные входы вручную.
              </p>
            ) : null}
            <fieldset className="arduino-input-pins">
              <legend>Входные порты</legend>
              {blocks.ARDUINO_DIGITAL_PIN_OPTIONS.map(([, pin]) => {
                const inferred = inputSettings.inferred.has(pin!);
                return (
                  <label
                    key={pin}
                    style={{ flexWrap: 'wrap' }}
                    title={
                      inferred
                        ? 'Вход определяется блоками или Serial'
                        : 'Дополнительный входной порт'
                    }
                  >
                    <input
                      type="checkbox"
                      style={{ width: 'auto', flex: '0 0 auto' }}
                      aria-label={`Входной порт ${pin}`}
                      checked={inferred || inputSettings.pins.includes(pin!)}
                      disabled={inferred}
                      onChange={(event) =>
                        setInputSettings({
                          ...inputSettings,
                          pins: event.target.checked
                            ? [...inputSettings.pins, pin!]
                            : inputSettings.pins.filter((p) => p !== pin),
                        })
                      }
                    />
                    <span>{pin}</span>
                    {inferred ? <span> (авто)</span> : null}
                  </label>
                );
              })}
            </fieldset>
            <footer>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  updateProgram({ inputPins: inputSettings.pins });
                  closeInputSettings();
                }}
              >
                Применить
              </button>
              <button type="button" onClick={closeInputSettings}>
                Отмена
              </button>
            </footer>
          </section>
        </div>
      ) : null}
      {pendingMode ? (
        <div className="arduino-confirm-backdrop" role="presentation">
          <section
            className="arduino-confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Продолжить?"
          >
            <header>
              <strong>Продолжить?</strong>
              <button type="button" onClick={() => setPendingMode(null)} aria-label="Закрыть">
                ×
              </button>
            </header>
            <p>
              {pendingMode === 'text'
                ? 'Закрыть редактор блоков? Все блоки останутся сохранены, а код станет доступен для ручного редактирования.'
                : hasSavedWorkspace
                  ? 'Вернуться к редактору блоков? Текущий текстовый код сохранится до изменения блоков.'
                  : 'Перейти к редактору блоков? Сохранённых блоков нет. Текущий текстовый код будет заменён стартовым примером. Текст не преобразуется в блоки.'}
            </p>
            <footer>
              {pendingMode !== 'text' && !blocks ? (
                blockStatus
              ) : (
                <button type="button" className="primary" onClick={confirmModeChange}>
                  Продолжить
                </button>
              )}
              <button type="button" onClick={() => setPendingMode(null)}>
                Отмена
              </button>
            </footer>
          </section>
        </div>
      ) : null}
    </section>
  );
}
