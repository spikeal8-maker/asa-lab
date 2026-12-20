import { armCommands } from './studio-arm-text';
import type { ArmConfig, ArmPresetId } from './studio-arm-model.js';
import {
  forwardRef,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  createStudioBlockWorkspace,
  generateStudioBlockCpp,
  generateStudioBlockPython,
  STUDIO_DRIVE_MAX_SOURCE_LENGTH,
  STUDIO_EV3_MARK_EXAMPLE,
  STUDIO_SONAR_DRIVE_EXAMPLE,
  type StudioBlockWorkspace,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import { StudioDriveBlocks, type StudioBlocksHandle } from './StudioDriveBlocks';
import type { ElectronicsArduinoSerialProjection } from '@asa-lab/electronics/engine';
import { StudioExampleLibrary } from './StudioExampleLibrary';
import { StudioIcon } from './StudioIcon';
import { sensorBlocks } from './studio-sensor-blocks';
import './studio-program-tools.css';

import {
  commands,
  studioTemplates,
  insertStudioCommand,
  studioCompletions,
  cppCommands,
  cppSerialCommands,
  cppEv3Commands,
  ev3Commands,
} from './studio-command-library';
const blockCommands = [
  [
    'Движение',
    'У EV3 угол вилки меняется от 0 до 105°. Задайте направление и скорость моторов. Для остановки добавьте блок остановки.',
  ],
  [
    'Датчики',
    'Если расстояние до препятствия в сантиметрах соответствует условию, выполняется первая ветвь. Иначе выполняется вторая.',
  ],
  ['Управление', 'Повторите действия заданное число раз или добавьте ожидание.'],
  [
    'Операторы',
    'Вставьте вычисление вместо числа. Можно сравнить числа, взять модуль или остаток и перевести значение в другой диапазон.',
  ],
  [
    'Переменные',
    'Задайте скорость, мощность, время или счётчик в начале программы, вне условий и циклов. При переводе в код редактор подставит вычисленное число.',
  ],
  ['Комментарии', 'Подпишите замысел программы. Комментарии не влияют на движение.'],
] as const;
type Tool = 'preview' | 'reference' | 'serial';
export interface StudioDrivePanelHandle {
  flush(): void;
  undo(): void;
  redo(): void;
}
export const StudioDrivePanel = forwardRef<
  StudioDrivePanelHandle,
  {
    readonly program: StudioDriveProgram;
    readonly commandsOpen?: boolean;
    readonly onCommandsOpen?: (open: boolean) => void;
    readonly tool?: Tool | null;
    readonly onTool?: (next: Tool | null) => void;
    readonly onHistory: (canUndo: boolean, canRedo: boolean) => void;
    readonly lineCount?: number;
    readonly ping?: boolean;
    readonly rear?: number;
    readonly ev3?: boolean;
    readonly model?: 'user' | 'round' | 'ev3' | ArmPresetId | undefined;
    readonly arm?: ArmConfig | undefined;
    readonly sendLesson?: (text: string) => boolean;
    readonly lessonOutput?: string | undefined;
    readonly hasSerial?: boolean;
    readonly running: boolean;
    readonly toolsHost?: HTMLElement | null;
    readonly serial?: ElectronicsArduinoSerialProjection | undefined;
    readonly error: string | null;
    readonly onChange: (value: StudioDriveProgram) => void;
  }
>(function StudioDrivePanel(
  {
    program,
    commandsOpen: controlledOpen,
    onCommandsOpen: requestOpen,
    tool: controlledTool,
    onTool: requestTool,
    model,
    arm,
    lineCount = 2,
    ping = false,
    rear = 0,
    ev3,
    hasSerial = true,
    lessonOutput,
    sendLesson,
    running,
    error,
    toolsHost,
    serial,
    onChange,
    onHistory,
  },
  ref,
) {
  const [localOpen, setOpen] = useState(false);
  const [localTool, setLocalTool] = useState<Tool | null>(null);
  const commandsOpen = controlledOpen ?? localOpen;
  const onCommandsOpen = requestOpen ?? setOpen;
  const tool = controlledTool === undefined ? localTool : controlledTool;
  const setTool = requestTool ?? setLocalTool;
  const inputId = useId();
  const errorId = useId();
  const editor = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const blocks = useRef<StudioBlocksHandle>(null);
  const mode = program.mode ?? 'python';
  const showS3 = ev3 && mode === 'python';
  const baseReference = arm
    ? armCommands(arm.angles.length, mode === 'cpp', arm.sensors)
    : mode === 'blocks'
      ? blockCommands
      : mode === 'cpp'
        ? ev3
          ? cppEv3Commands
          : hasSerial
            ? cppSerialCommands
            : cppCommands
        : showS3
          ? ev3Commands
          : commands;
  const reference =
    mode === 'blocks'
      ? baseReference
      : [
          ...baseReference,
          ...studioTemplates(
            mode === 'cpp',
            ev3 ? 'ev3' : model,
            lineCount,
            !!arm,
            ping,
            rear,
          ).filter(
            ([code]) => hasSerial || !/(?:Serial\.|serialRead|serialAvailable|print\()/.test(code),
          ),
        ];
  const [completion, setCompletion] = useState<ReturnType<typeof studioCompletions>>();
  function completeCode(index: number) {
    const target = editor.current;
    if (
      !completion ||
      !target ||
      !completion.options[index] ||
      running ||
      target.selectionStart !== completion.caret ||
      target.selectionEnd !== completion.caret
    )
      return;
    const prefix = source.slice(0, completion.start);
    const indent = prefix.split('\n').at(-1) ?? '';
    const snippet = completion.options[index]![0];
    if (/^(?:def|void) /.test(snippet)) {
      const clean = prefix + source.slice(completion.caret);
      const { text, caret } = insertStudioCommand(
        clean,
        mode === 'cpp',
        snippet,
        completion.start,
        completion.start,
      );
      if (text.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH) return;
      setCompletion(undefined);
      onChange({
        ...program,
        ...(mode === 'cpp'
          ? { cppEdited: true, cppSource: text }
          : { pythonEdited: true, source: text }),
      });
      target.focus();
      requestAnimationFrame(() => target.setSelectionRange(caret, caret));
      return;
    }
    const addition = (snippet.endsWith(':') ? snippet + '\n    motors.stop()' : snippet).replaceAll(
      '\n',
      '\n' + indent,
    );
    const next = prefix + addition + source.slice(completion.caret);
    if (next.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH) return;
    const to = prefix.length + addition.length;
    setCompletion(undefined);
    onChange({
      ...program,
      ...(mode === 'cpp'
        ? { cppEdited: true, cppSource: next }
        : { pythonEdited: true, source: next }),
    });
    target.focus();
    requestAnimationFrame(() => target.setSelectionRange(to, to));
  }
  function insertCommand(code: string, dropLine?: number) {
    const target = editor.current;
    if (!target || running || mode === 'blocks') return;
    const { text: next, caret } = insertStudioCommand(
      source,
      mode === 'cpp',
      code,
      target.selectionStart,
      target.selectionEnd,
      dropLine,
    );
    if (next.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH) return;
    onChange({
      ...program,
      ...(mode === 'cpp'
        ? { cppEdited: true, cppSource: next }
        : { pythonEdited: true, source: next }),
    });
    target.focus();
    requestAnimationFrame(() => target.setSelectionRange(caret, caret));
  }
  const [query, setQuery] = useState('');
  const dockId = useId();
  useLayoutEffect(() => {
    if (completion)
      document
        .getElementById(dockId + '-item-' + completion.index)
        ?.scrollIntoView({ block: 'nearest' });
  }, [completion, dockId]);
  const lastTrigger = useRef<HTMLButtonElement | null>(null);
  const [message, setMessage] = useState('');
  const [queueFull, setQueueFull] = useState(false);
  const [fontOpen, setFontOpen] = useState(false);
  const [fontSize, setFontSize] = useState(() => {
    try {
      const size = Number(localStorage.getItem('asa-lab:studio:font-size'));
      return size >= 12 && size <= 24 ? size : 14;
    } catch {
      return 14;
    }
  });
  const [family, setFamily] = useState(() => {
    try {
      const font = localStorage.getItem('asa-lab:studio:font');
      if (
        font &&
        [
          'Consolas, monospace',
          'Menlo, monospace',
          "'Courier New', monospace",
          'monospace',
        ].includes(font)
      )
        return font;
    } catch {
      /* default */
    }
    return 'Consolas, monospace';
  });
  useLayoutEffect(() => {
    try {
      localStorage.setItem('asa-lab:studio:font', family);
      localStorage.setItem('asa-lab:studio:font-size', String(fontSize));
    } catch {
      /* editing remains available */
    }
  }, [fontSize, family]);
  const codeStyle = { fontSize, fontFamily: family, lineHeight: 1.5 };
  useLayoutEffect(() => {
    setCompletion(undefined);
    setQuery('');
    setFontOpen(false);
  }, [mode]);
  const matches = reference.filter(
    (entry) =>
      mode === 'blocks' ||
      entry.join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const currentTool =
    (tool === 'preview' && mode !== 'blocks') || (tool === 'serial' && !hasSerial)
      ? null
      : (tool ?? (mode !== 'blocks' && commandsOpen ? 'reference' : null));
  const monitor = useRef<HTMLPreElement>(null);
  const followOutput = useRef(true);
  useLayoutEffect(() => {
    if (lessonOutput === undefined) return;
    if (currentTool !== 'serial' || !lessonOutput) followOutput.current = true;
    const node = monitor.current;
    if (node && currentTool === 'serial' && followOutput.current)
      node.scrollTop = node.scrollHeight;
  }, [currentTool, lessonOutput]);
  function closeTool() {
    if (mode !== 'blocks' && currentTool === 'reference') onCommandsOpen(false);
    setTool(null);
    lastTrigger.current?.focus({ preventScroll: true });
  }
  function dockButton(name: Tool, label: string, icon: 'preview' | 'help' | 'terminal') {
    return (
      <button
        type="button"
        className="studio-code-tool"
        title={label}
        aria-label={label}
        aria-expanded={currentTool === name}
        aria-controls={dockId + '-' + name}
        onClick={(event) => {
          lastTrigger.current = event.currentTarget;
          if (currentTool === name) {
            closeTool();
            return;
          }
          if (name === 'reference' && mode !== 'blocks') onCommandsOpen(true);
          setTool(name);
        }}
      >
        <StudioIcon name={icon} />
      </button>
    );
  }
  function dockTitle(label: string) {
    return (
      <header className="studio-dock-title">
        <strong>{label}</strong>
        <button type="button" aria-label="Закрыть панель кода" onClick={closeTool}>
          ×
        </button>
      </header>
    );
  }
  const source = mode === 'cpp' ? (program.cppSource ?? '') : program.source;
  const [preview, setPreview] = useState<'python' | 'cpp'>('python');
  const previewLabel = preview === 'cpp' ? 'C++' : 'Python';
  const generate = preview === 'cpp' ? generateStudioBlockCpp : generateStudioBlockPython;
  const initial = useMemo(createStudioBlockWorkspace, []);
  const graph = program.workspace ?? initial;
  const generated = useMemo(() => {
    if (mode !== 'blocks') return '';
    try {
      return generate(graph);
    } catch {
      // The run controller presents the same compiler diagnostic below the editor.
      return '';
    }
  }, [mode, graph, generate]);
  useImperativeHandle(
    ref,
    () => ({
      flush: () => {
        blocks.current?.flush();
      },
      undo: () => blocks.current?.undo(),
      redo: () => blocks.current?.redo(),
    }),
    [],
  );
  function editCopy() {
    if (running) return;
    const workspace = blocks.current?.flush() ?? graph;
    let copy: string;
    try {
      copy = generate(workspace);
    } catch {
      return;
    }
    if (
      (preview === 'cpp'
        ? program.cppSource !== undefined &&
          program.cppSource !== copy &&
          program.cppEdited !== false
        : program.source !== copy && program.pythonEdited !== false) &&
      !window.confirm('Заменить ваш черновик ' + previewLabel + ' кодом из блоков?')
    )
      return;
    onChange({
      ...program,
      mode: preview,
      ...(preview === 'cpp'
        ? { cppSource: copy, cppEdited: false, cppBlocks: workspace }
        : { source: copy, pythonEdited: false, pythonBlocks: workspace }),
      workspace,
    });
  }
  function openPythonExample(text: string, label: string) {
    if (running) return;
    if (
      source.trim() &&
      program.pythonEdited !== false &&
      source !== text &&
      !window.confirm(`Заменить ваш черновик Python программой с ${label}?`)
    )
      return;
    onChange({ ...program, source: text, pythonEdited: true });
  }
  function applyBlocks(example: StudioBlockWorkspace) {
    if (running) return false;
    const latest = blocks.current?.flush() ?? graph;
    const populated = latest.blocks.blocks.some(
      (block) =>
        (block.type !== 'robot_start' && block.type !== 'robot_forever') ||
        Boolean(block.inputs?.DO?.block),
    );
    if (populated && !window.confirm('Заменить текущие блоки программой примера?')) return false;
    onChange({ ...program, workspace: example });
    setTool(null);
    return true;
  }
  const lines = source
    .split('\n')
    .map((_, i) => i + 1)
    .join('\n');

  const toolbar = (
    <div className="studio-code-tools">
      {mode === 'blocks' && dockButton('preview', 'Код из блоков', 'preview')}
      <button
        type="button"
        className="studio-code-tool"
        aria-label="Настройки шрифта кода"
        title="Настройки шрифта кода"
        aria-expanded={fontOpen}
        onClick={() => {
          setFontOpen(!fontOpen);
          if (mode === 'blocks') setTool('preview');
        }}
      >
        <StudioIcon name="fontSize" />
      </button>
      <StudioExampleLibrary
        model={model}
        mode={mode}
        running={running}
        onApply={(example, text) => {
          if (running) return false;
          if (mode === 'blocks') return applyBlocks(example);
          const latest = blocks.current?.flush() ?? graph;
          if (
            (mode === 'cpp' ? program.cppEdited : program.pythonEdited) !== false &&
            source.trim() &&
            source !== text &&
            !window.confirm(
              'Заменить ваш черновик ' +
                (mode === 'cpp' ? 'C++' : 'Python') +
                ' программой примера?',
            )
          )
            return false;
          onChange({
            ...program,
            ...(mode === 'cpp'
              ? { cppSource: text, cppEdited: true }
              : { source: text, pythonEdited: true }),
            ...(mode === 'cpp' ? { cppBlocks: example } : { pythonBlocks: example }),
            workspace: latest,
          });
          return true;
        }}
      />
      {hasSerial && dockButton('serial', 'Последовательный монитор', 'terminal')}
      {dockButton('reference', 'Справочник команд', 'help')}
    </div>
  );
  return (
    <div
      className="robotics-studio-drive"

      onKeyDown={(event) => {
        if (event.key === 'Escape' && fontOpen) {
          setFontOpen(false);
          return;
        }
        if (
          event.key === 'Escape' &&
          currentTool &&
          (event.target as Element).closest('.studio-code-dock')
        )
          closeTool();
      }}
    >
      {toolsHost ? createPortal(toolbar, toolsHost) : toolbar}
      {fontOpen && (
        <div role="group" className="studio-code-font" aria-label="Настройки шрифта">
          <select
            aria-label="Шрифт кода"
            value={family}
            onChange={(e) => setFamily(e.currentTarget.value)}
          >
            <option value="Consolas, monospace">Consolas</option>
            <option value="Menlo, monospace">Menlo</option>
            <option value="'Courier New', monospace">Courier New</option>
            <option value="monospace">Системный</option>
          </select>
          <select
            aria-label="Размер шрифта кода"
            value={fontSize}
            onChange={(e) => setFontSize(Number(e.currentTarget.value))}
          >
            {[12, 13, 14, 15, 16, 18, 20, 22, 24].map((size) => (
              <option key={size} value={size}>
                {size} px
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-label="Закрыть настройки шрифта"
            onClick={() => setFontOpen(false)}
          >
            ×
          </button>
        </div>
      )}
      {mode === 'blocks' ? (
        <>
          <StudioDriveBlocks
            arm={!!arm}
            axes={arm?.angles.length ?? 5}
            distanceSensor={arm?.sensors.distance ?? false}
            colorSensor={arm?.sensors.color ?? false}
            ref={blocks}
            paletteOpen={commandsOpen && !currentTool}
            onPalette={(open) => {
              setTool(null);
              onCommandsOpen(open);
            }}
            ping={ping}
            lineCount={lineCount}
            rear={rear}
            ev3={ev3}
            tt={model === 'user'}
            hasSerial={hasSerial}
            onHistory={onHistory}
            value={graph}
            readOnly={running}
            onChange={(workspace) => onChange({ ...program, workspace })}
          />
          <section
            hidden={currentTool !== 'preview'}
            id={dockId + '-preview'}
            className="studio-code-dock robotics-studio-python-preview"
          >
            {dockTitle('Код из блоков')}
            <header>
              <label htmlFor={inputId}>{previewLabel} из блоков</label>
              <select
                aria-label="Язык кода рядом с блоками"
                value={preview}
                onChange={(event) => setPreview(event.target.value === 'cpp' ? 'cpp' : 'python')}
              >
                <option value="python">Python</option>
                <option value="cpp">C++</option>
              </select>
              <button type="button" disabled={running || !generated} onClick={editCopy}>
                Редактировать копию
              </button>
            </header>
            <textarea
              style={codeStyle}
              id={inputId}
              readOnly
              wrap="off"
              spellCheck={false}
              value={generated}
            />
          </section>
        </>
      ) : (
        <>
          <label className="robotics-studio-caption" htmlFor={inputId}>
            {arm
              ? mode === 'cpp'
                ? 'C++ манипулятора'
                : 'Python манипулятора'
              : mode === 'cpp'
                ? 'Простой код робота C++'
                : 'Простой код робота'}
          </label>
          <div className="robotics-studio-source">
            <pre style={codeStyle} ref={gutter} aria-hidden="true">
              {lines}
            </pre>
            <textarea
              id={inputId}
              style={codeStyle}
              ref={editor}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes('application/x-asa-command'))
                  event.preventDefault();
              }}
              onDrop={(event) => {
                const code = event.dataTransfer.getData('application/x-asa-command');
                if (!code) return;
                event.preventDefault();
                if (reference.some(([command]) => command === code)) {
                  const target = event.currentTarget;
                  const style = getComputedStyle(target);
                  const offset =
                    event.clientY -
                    target.getBoundingClientRect().top +
                    target.scrollTop -
                    parseFloat(style.paddingTop);
                  const line = Math.floor(offset / (parseFloat(style.lineHeight) || 18));
                  insertCommand(code, Math.max(0, Math.min(line, source.split('\n').length - 1)));
                }
              }}
              value={source}
              aria-autocomplete="list"
              aria-controls={completion ? dockId + '-suggestions' : undefined}
              aria-activedescendant={completion ? dockId + '-item-' + completion.index : undefined}
              onBlur={() => setCompletion(undefined)}
              onPointerDown={() => setCompletion(undefined)}
              onKeyDown={(event) => {
                if (running || event.nativeEvent.isComposing) return;
                if (event.ctrlKey && event.code === 'Space') {
                  event.preventDefault();
                  const field = event.currentTarget;
                  setCompletion(
                    studioCompletions(field.value, field.selectionStart, reference, true),
                  );
                  return;
                }
                if (!completion) return;
                if (
                  event.key === 'Escape' ||
                  event.key === 'ArrowRight' ||
                  event.key === 'ArrowLeft' ||
                  event.key === 'End' ||
                  event.key === 'Home'
                ) {
                  setCompletion(undefined);
                  if (event.key === 'Escape') {
                    event.stopPropagation();
                    event.preventDefault();
                  }
                } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  const n = completion.options.length;
                  setCompletion({
                    ...completion,
                    index: (completion.index + (event.key === 'ArrowUp' ? -1 : 1) + n) % n,
                  });
                } else if ((event.key === 'Tab' || event.key === 'Enter') && !event.shiftKey) {
                  event.preventDefault();
                  completeCode(completion.index);
                }
              }}
              onChange={(event) => {
                const field = event.currentTarget;
                setCompletion(studioCompletions(field.value, field.selectionStart, reference));
                onChange({
                  ...program,
                  ...(mode === 'cpp'
                    ? { cppEdited: true, cppSource: event.target.value }
                    : { pythonEdited: true, source: event.target.value }),
                });
              }}
              onScroll={(event) => {
                if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop;
              }}
              readOnly={running}
              maxLength={STUDIO_DRIVE_MAX_SOURCE_LENGTH}
              wrap="off"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
            />
            {completion && !running && (
              <div
                className="studio-suggestions"
                id={dockId + '-suggestions'}
                role="listbox"
                aria-label="Подсказки команд"
              >
                {completion.options.map(([code, desc], i) => (
                  <button
                    key={code}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={i === completion.index}
                    id={dockId + '-item-' + i}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => completeCode(i)}
                  >
                    <code>
                      {code.split('\n')[0]}
                      {code.includes('\n') ? ' …' : ''}
                    </code>
                    <span>{desc}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
      {error ? (
        <p className="robotics-studio-error" id={errorId} role="alert">
          {error}
        </p>
      ) : null}
      <section
        hidden={currentTool !== 'reference'}
        id={dockId + '-reference'}
        className="studio-code-dock robotics-studio-commands"
      >
        {dockTitle('Справочник команд')}
        {!arm && mode === 'blocks' && (
          <div className="studio-sensor-actions">
            <button
              type="button"
              disabled={running}
              onClick={() => applyBlocks(sensorBlocks(false))}
            >
              Остановиться перед препятствием
            </button>
            {ev3 && (
              <button
                type="button"
                disabled={running}
                onClick={() => applyBlocks(sensorBlocks(true))}
              >
                Остановиться на разметке по S3
              </button>
            )}
          </div>
        )}
        {mode !== 'blocks' && (
          <input
            className="studio-command-search"
            type="search"
            aria-label="Поиск команды"
            placeholder="Найти команду или подсказку"
            value={query}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && matches[0] && !running) {
                e.preventDefault();
                insertCommand(matches[0][0]);
              }
            }}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        )}
        <dl>
          {!matches.length && (
            <div>
              <dt>Команда не найдена</dt>
              <dd>Попробуйте название мотора, датчика или действия.</dd>
            </div>
          )}
          {matches.map(([code, description]) => (
            <div key={code}>
              <dt>
                {mode === 'blocks' ? (
                  <code>{code}</code>
                ) : (
                  <button
                    type="button"
                    disabled={running}
                    draggable={!running}
                    onDragStart={(event) => {
                      event.dataTransfer.setData('application/x-asa-command', code);
                      event.dataTransfer.effectAllowed = 'copy';
                    }}
                    title={'Вставить в позицию курсора. ' + description}
                    onClick={() => insertCommand(code)}
                  >
                    <code>{code}</code>
                  </button>
                )}
              </dt>
              <dd>{description}</dd>
            </div>
          ))}
        </dl>
        {!arm && mode === 'python' && (
          <button
            type="button"
            disabled={running}
            onClick={() => openPythonExample(STUDIO_SONAR_DRIVE_EXAMPLE, 'дальномером')}
          >
            Открыть пример с дальномером
          </button>
        )}
        {showS3 && (
          <button
            type="button"
            disabled={running}
            onClick={() => openPythonExample(STUDIO_EV3_MARK_EXAMPLE, 'датчиком цвета S3')}
          >
            Остановиться на разметке по S3
          </button>
        )}
      </section>
      {hasSerial && (
        <section
          hidden={currentTool !== 'serial'}
          id={dockId + '-serial'}
          className="studio-code-dock robotics-studio-commands studio-example-serial"
        >
          {dockTitle('Последовательный монитор')}
          <pre
            ref={monitor}
            role="log"
            aria-live={lessonOutput === undefined ? undefined : 'off'}
            aria-label="Вывод программы"
            onScroll={({ currentTarget: node }) => {
              followOutput.current = node.scrollHeight - node.scrollTop - node.clientHeight < 4;
            }}
          >
            {lessonOutput !== undefined
              ? lessonOutput || 'Запустите программу с командой вывода на монитор.'
              : serial?.tx?.length
                ? serial.tx.map((entry) => entry.text).join('')
                : 'Запустите программу с командой вывода на монитор.'}
          </pre>
          {lessonOutput !== undefined && sendLesson && (
            <form
              className="studio-serial-input"
              onSubmit={(event) => {
                event.preventDefault();
                if (!running || !message) return;
                const ok = sendLesson(message);
                setQueueFull(!ok);
                if (ok) setMessage('');
              }}
            >
              <label htmlFor={dockId + '-input'}>Ввод для программы · UTF-8</label>
              <input
                id={dockId + '-input'}
                type="text"
                maxLength={256}
                placeholder="Сообщение"
                value={message}
                onChange={(event) => {
                  setMessage(event.target.value);
                  setQueueFull(false);
                }}
              />
              <button type="submit" disabled={!running || !message}>
                Отправить
              </button>
              <small>
                {queueFull
                  ? 'В очереди нет места. Дождитесь чтения данных.'
                  : running
                    ? 'Без перевода строки. Если очередь пуста, чтение вернёт −1.'
                    : 'Запустите программу, чтобы отправить сообщение.'}
              </small>
            </form>
          )}
        </section>
      )}
    </div>
  );
});
