import { useAnchoredMenu } from './studio-code-ui';
import { connectedPorts, pusherAvailable, type LiveInstruments } from './studio-simple';
import { ValuePad } from './StudioCommandBuilder';
import {
  shortCommands,
  commandGroup,
  commandArguments,
  argumentRule,
  keyLabel,
} from './studio-actions';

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
  generateStudioSimple,
  STUDIO_DRIVE_MAX_SOURCE_LENGTH,
  type StudioBlockWorkspace,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import { StudioDriveBlocks, type StudioBlocksHandle } from './StudioDriveBlocks';
import type { ElectronicsArduinoSerialProjection } from '@asa-lab/electronics/engine';
import { StudioExampleLibrary } from './StudioExampleLibrary';
import { StudioIcon } from './StudioIcon';
import { sensorBlocks } from './studio-sensor-blocks';
import './studio-program-tools.css';

import { insertStudioCommand, studioCompletions } from './studio-command-library';
function LiveKeys({ keys }: { keys: readonly string[] }) {
  const held = useRef(new Map<number, string>());
  const [pressed, setPressed] = useState<string[]>([]);
  function change(id: number, key?: string) {
    if (key) held.current.set(id, key);
    else if (!held.current.delete(id)) return;
    const detail = [...new Set(held.current.values())];
    setPressed(detail);
    window.dispatchEvent(new CustomEvent('studio-code-keys', { detail }));
  }
  useLayoutEffect(() => {
    const map = held.current;
    function clear() {
      map.clear();
      window.dispatchEvent(new CustomEvent('studio-code-keys', { detail: [] }));
    }
    function release() {
      clear();
      setPressed([]);
    }
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', release);
    return () => {
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', release);
      clear();
    };
  }, [keys]);
  return (
    <div className="studio-live-keys" role="group" aria-label="Клавиши программы">
      {keys.map((key) => (
        <button
          type="button"
          key={key}
          aria-pressed={pressed.includes(key)}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            change(e.pointerId, key);
          }}
          onPointerUp={(e) => change(e.pointerId)}
          onPointerCancel={(e) => change(e.pointerId)}
          onLostPointerCapture={(e) => change(e.pointerId)}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              if (!e.repeat) change(-1, key);
            }
          }}
          onKeyUp={(e) => {
            if (e.key === ' ' || e.key === 'Enter') change(-1);
          }}
          onBlur={() => change(-1)}
        >
          {keyLabel(key)}
        </button>
      ))}
    </div>
  );
}
const blockCommands = [
  [
    'Как начать',
    'Нажмите на команду или перетащите её под «В начале». Внизу можно выбрать, куда добавить следующую команду.',
  ],
  [
    'Повторение',
    'Под «Повторять всегда» поместите команды, которые робот должен выполнять снова и снова.',
  ],
  [
    'Датчики',
    'Нажмите на датчик в палитре или дважды на датчик в программе. Выберите «На монитор» или подставьте показание вместо числа.',
  ],
  [
    'Условия',
    'Нажмите на сравнение и выберите «условие» внизу. Подставьте датчик в левую часть, а справа укажите порог.',
  ],
  [
    'Клавиши',
    'Для управления во время запуска поместите проверку клавиши под «Повторять всегда». Нужные кнопки появятся в мониторе.',
  ],
  [
    'Переменные',
    'Откройте «Переменные» и нажмите «Создать переменную». Начальное значение задаётся при запуске.',
  ],
  [
    'Блоки + код',
    'Откройте код справа и выберите C++ или Python. Редактировать можно отдельную копию.',
  ],
] as const;
type Tool = 'reference';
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
    readonly controls?: readonly string[] | undefined;
    readonly sendLesson?: (text: string) => boolean;
    readonly stepId?: string | undefined;
    readonly lessonOutput?: string | undefined;
    readonly instruments?: LiveInstruments;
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
    instruments,
    stepId,
    lessonOutput,
    sendLesson,
    controls,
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
  const hardware = {
    ports: instruments ? connectedPorts(instruments) : undefined,
    arm: !!arm,
    axes: arm?.angles.length ?? 5,
    colorSensor: arm?.sensors.color,
    distanceSensor: arm?.sensors.distance,
    lineCount,
    rear,
    ping,
    ev3,
    tt: model === 'user',
    pusher: !instruments || pusherAvailable(instruments),
    hasSerial,
  };
  const quick = shortCommands(hardware, mode === 'cpp');

  const [more, setMore] = useState(false);
  const reference: ReadonlyArray<readonly [string, string]> =
    mode === 'blocks' ? blockCommands : quick;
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
    selectArgument(target, next, to, snippet);
  }
  function selectArgument(target: HTMLTextAreaElement, next: string, caret: number, code: string) {
    const start = next.lastIndexOf(code, caret);
    const argument = quick.some(([s]) => commandText(s) === code)
      ? commandArguments(hardware, code).find((item) => !item.choices && !item.text)
      : null;
    const at = argument && start >= 0 ? start + argument.index : caret;
    const end = at + (argument && start >= 0 ? argument.value.length : 0);
    target.dataset['studioArgument'] = at + ':' + end;
    target.dataset['studioAfter'] = String(caret);
    requestAnimationFrame(() => target.setSelectionRange(at, end));
  }
  function insertCommand(code: string, dropLine?: number) {
    const target = editor.current;
    if (!target || running || mode === 'blocks') return;
    setCompletion(undefined);
    const selected = target.value.slice(target.selectionStart, target.selectionEnd);
    const priorArgument = target.dataset['studioArgument'];
    const replaceArgument =
      priorArgument === target.selectionStart + ':' + target.selectionEnd && selected !== '';
    const { text: next, caret } = insertStudioCommand(
      source,
      mode === 'cpp',
      code,
      replaceArgument ? Number(target.dataset['studioAfter']) : target.selectionStart,
      replaceArgument ? Number(target.dataset['studioAfter']) : target.selectionEnd,
      dropLine,
    );
    if (next.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH) return;
    onChange({
      ...program,
      ...(mode === 'cpp'
        ? { cppEdited: true, cppSource: next }
        : { pythonEdited: true, source: next }),
    });
    if (!window.matchMedia?.('(pointer:coarse)').matches) target.focus();
    selectArgument(target, next, caret, code);
  }
  const [query, setQuery] = useState('');
  const [args, setArgs] = useState<{ code: string; index: number; value: string; text: boolean }>();
  const keypad = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (args) keypad.current?.showModal();
  }, [args]);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const commandText = (code: string) => (Object.hasOwn(chosen, code) ? chosen[code]! : code);

  function setArgument(original: string, index: number, previous: string, next: string) {
    const text = commandText(original);
    setChosen({
      ...chosen,
      [original]: text.slice(0, index) + next + text.slice(index + previous.length),
    });
  }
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
  const fontButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const moreMenu = useAnchoredMenu<HTMLDivElement>(more, moreButton, () => setMore(false));
  const [phoneFont, setPhoneFont] = useState(false);
  const fontMenu = useAnchoredMenu<HTMLDivElement>(
    fontOpen,
    phoneFont ? moreButton : fontButton,
    () => setFontOpen(false),
  );
  const [monitorOpen, setMonitorOpen] = useState(false);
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
  const hardwareKey = [
    model,
    hardware.axes,
    lineCount,
    rear,
    hardware.colorSensor,
    hardware.distanceSensor,
    hardware.pusher,
    hardware.ports?.join(','),
  ].join(':');
  useLayoutEffect(() => {
    setCompletion(undefined);
    setMore(false);

    setQuery('');
    setChosen({});
    setArgs(undefined);
    setFontOpen(false);
  }, [mode, hardwareKey]);
  const filtered = reference.filter(
    (entry) =>
      mode === 'blocks' ||
      entry.join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );

  const groups =
    mode === 'blocks'
      ? [{ category: '', entries: filtered }]
      : ['Движение', 'Датчики', 'Управление', 'Операторы', 'Переменные', 'Комментарии']
          .map((category) => ({
            category,
            entries: filtered.filter(([code]) => commandGroup(code) === category),
          }))
          .filter((group) => group.entries.length);
  const matches = groups.flatMap((group) => group.entries);
  const renderCommands = (entries: typeof filtered) => (
    <dl>
      {entries.map(([original, description]) => {
        const code = commandText(original);
        const parameters = mode === 'blocks' ? [] : commandArguments(hardware, code);
        return (
          <div key={original}>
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
            <dd>
              {description}
              {parameters.length > 0 && (
                <span className="studio-arguments">
                  {parameters.map(({ index, value, text, choices }) => {
                    if (choices)
                      return choices.options.length <= 1 ? (
                        <span key={index}>{choices.options[0]?.[1]}</span>
                      ) : (
                        <select
                          disabled={running}
                          key={index}
                          value={value}
                          aria-label={choices.name + ' в ' + code}
                          onChange={(e) =>
                            setArgument(original, index, value, e.currentTarget.value)
                          }
                        >
                          {choices.options.map(([value, name]) => (
                            <option key={value} value={value}>
                              {name}
                            </option>
                          ))}
                        </select>
                      );
                    return (
                      <button
                        type="button"
                        disabled={running}
                        key={index}
                        aria-label={'Изменить ' + value + ' в ' + code}
                        onClick={() => setArgs({ code: original, index, value, text: !!text })}
                      >
                        ✎ {value || 'Текст'}
                      </button>
                    );
                  })}
                </span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
  const currentTool = tool ?? (mode !== 'blocks' && commandsOpen ? 'reference' : null);
  const primaryPort = hardware.ports?.[0] ?? 1;
  const hasRange = hardware.ports === undefined || hardware.ports.length > 0;
  const monitor = useRef<HTMLPreElement>(null);
  const followOutput = useRef(true);
  useLayoutEffect(() => {
    if (lessonOutput === undefined && !serial) return;
    if (!monitorOpen || !lessonOutput) followOutput.current = true;
    const node = monitor.current;
    if (node && monitorOpen && followOutput.current) node.scrollTop = node.scrollHeight;
  }, [monitorOpen, lessonOutput, serial]);
  function closeTool() {
    if (mode !== 'blocks' && currentTool === 'reference') onCommandsOpen(false);
    setTool(null);
    lastTrigger.current?.focus({ preventScroll: true });
  }
  function dockButton(name: Tool | 'serial', label: string, icon: 'help' | 'terminal' | 'code') {
    return (
      <button
        type="button"
        className="studio-code-tool"
        title={label}
        aria-label={label}
        aria-expanded={name === 'serial' ? monitorOpen : currentTool === name}
        aria-controls={dockId + '-' + name}
        onClick={(event) => {
          if (name === 'serial') {
            setMonitorOpen(!monitorOpen);
            return;
          }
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
        <span className="sa-caption">{label}</span>
      </button>
    );
  }
  function dockTitle(label: string, hide = closeTool) {
    return (
      <header className="studio-dock-title">
        <strong>{label}</strong>
        <button type="button" aria-label="Закрыть панель кода" onClick={hide}>
          ×
        </button>
      </header>
    );
  }
  const source = mode === 'cpp' ? (program.cppSource ?? '') : program.source;
  const [preview, setPreview] = useState<'python' | 'cpp'>(() => {
    try {
      return localStorage.getItem('asa-lab:studio:preview-language') === 'python'
        ? 'python'
        : 'cpp';
    } catch {
      return 'cpp';
    }
  });
  const [combined, setCombined] = useState(false);

  const showPreview = mode === 'blocks' && combined && !currentTool;
  const previewLabel = preview === 'cpp' ? 'C++' : 'Python';
  const generate = useMemo(
    () => (ws: StudioBlockWorkspace) => generateStudioSimple(ws, preview === 'cpp'),
    [preview],
  );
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
  const wasRunning = useRef(false);
  useLayoutEffect(() => {
    // Open only on launch. Closing the monitor during a program stays effective.
    const launch = running && !wasRunning.current;
    wasRunning.current = running;
    if (
      launch &&
      hasSerial &&
      (controls?.length ||
        /\b(?:show|say|print|Serial\.print(?:ln)?)\s*\(/.test(
          mode === 'blocks' ? generated : source,
        ))
    ) {
      setMonitorOpen(true);
    }
  }, [running, hasSerial, mode, generated, source, controls]);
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
  const currentLine = Number(stepId?.match(/^source:(\d+):/)?.[1]);
  const lines = source.split('\n').map((_, i) =>
    i + 1 === currentLine ? (
      <mark key={i}>
        {i + 1}
        {'\n'}
      </mark>
    ) : (
      String(i + 1) + '\n'
    ),
  );

  const toolbar = (
    <div className="studio-code-tools">
      {mode === 'blocks' && (
        <div className="sa-views" role="group" aria-label="Вид программы">
          <button
            type="button"
            aria-label="Только блоки"
            title="Только блоки"
            aria-pressed={!showPreview}
            onClick={() => {
              setCombined(false);
              setTool(null);
            }}
          >
            <span>Блоки</span>
            <i>
              <StudioIcon name="split" />
            </i>
          </button>
          <button
            type="button"
            aria-label="Блоки + код"
            title="Блоки + код"
            aria-pressed={showPreview}
            aria-expanded={showPreview}
            aria-controls={dockId + '-preview'}
            onClick={() => {
              setCombined(true);
              setTool(null);
            }}
          >
            <span>Блоки + код</span>
            <i>
              <StudioIcon name="code" />
            </i>
          </button>
        </div>
      )}
      <div className="sa-extra">
        <button
          ref={moreButton}
          className="sa-more studio-code-tool"
          type="button"
          aria-expanded={more}
          aria-label="Ещё инструменты кода"
          onClick={() => setMore(!more)}
        >
          •••
        </button>
        <div
          ref={moreMenu}
          className="sa-menu"
          data-open={more}
          onClick={(e) => {
            if ((e.target as Element).closest('button')) setMore(false);
          }}
        >
          {(mode !== 'blocks' || showPreview) && (
            <button
              type="button"
              ref={fontButton}
              className="studio-code-tool"
              aria-label="Настройки шрифта кода"
              title="Настройки шрифта кода"
              aria-expanded={fontOpen}
              onClick={() => {
                setPhoneFont(more);
                setFontOpen(!fontOpen);
              }}
            >
              <StudioIcon name="fontSize" />
              <span className="sa-caption">Шрифт и размер</span>
            </button>
          )}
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
          {hasSerial && dockButton('serial', 'Монитор программы', 'terminal')}
          {dockButton('reference', 'Справочник команд', mode === 'blocks' ? 'help' : 'code')}
        </div>
      </div>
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
          (currentTool || showPreview || monitorOpen) &&
          (event.target as Element).closest('.studio-code-dock')
        ) {
          if ((event.target as Element).closest('.studio-example-serial')) setMonitorOpen(false);
          else if (showPreview) setCombined(false);
          else closeTool();
        }
      }}
    >
      {toolsHost ? createPortal(toolbar, toolsHost) : toolbar}
      {fontOpen && (
        <div ref={fontMenu} role="group" className="studio-code-font" aria-label="Настройки шрифта">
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
            instruments={instruments}
            stepId={stepId}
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
            tt={hardware.tt && hardware.pusher}
            hasSerial={hasSerial}
            onHistory={onHistory}
            value={graph}
            readOnly={running}
            onChange={(workspace) => onChange({ ...program, workspace })}
          />
          <section
            hidden={!showPreview}
            id={dockId + '-preview'}
            className="studio-code-dock robotics-studio-python-preview"
          >
            {dockTitle('Код из блоков', () => setCombined(false))}
            <header>
              <label htmlFor={inputId}>{previewLabel} из блоков</label>
              <select
                aria-label="Язык кода рядом с блоками"
                value={preview}
                onChange={(event) => {
                  const language = event.target.value === 'cpp' ? 'cpp' : 'python';
                  setPreview(language);
                  try {
                    localStorage.setItem('asa-lab:studio:preview-language', language);
                  } catch {
                    /* The session still remembers the choice. */
                  }
                }}
              >
                <option value="cpp">C++</option>
                <option value="python">Python</option>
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
                if (reference.some(([command]) => commandText(command) === code)) {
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
                delete field.dataset['studioArgument'];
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
            {hasRange && (
              <button
                type="button"
                disabled={running}
                onClick={() => applyBlocks(sensorBlocks(false, primaryPort))}
              >
                Остановиться перед препятствием
              </button>
            )}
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
                insertCommand(commandText(matches[0][0]));
              }
            }}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        )}
        {!matches.length && (
          <p>Команда не найдена. Попробуйте название мотора, датчика или действия.</p>
        )}
        {groups.map(({ category, entries }, index) =>
          category ? (
            <details
              className="studio-command-group"
              key={mode + category + Boolean(query.trim())}
              open={index === 0 || !!query.trim()}
            >
              <summary>{category}</summary>
              {renderCommands(entries)}
            </details>
          ) : (
            renderCommands(entries)
          ),
        )}
        {!arm && hasRange && mode === 'python' && (
          <button
            type="button"
            disabled={running}
            onClick={() =>
              openPythonExample(
                generateStudioSimple(sensorBlocks(false, primaryPort), false),
                'дальномером',
              )
            }
          >
            Открыть пример с дальномером
          </button>
        )}
        {showS3 && (
          <button
            type="button"
            disabled={running}
            onClick={() =>
              openPythonExample(
                generateStudioSimple(sensorBlocks(true), false),
                'датчиком цвета S3',
              )
            }
          >
            Остановиться на разметке по S3
          </button>
        )}
      </section>
      {args && (
        <dialog
          ref={keypad}
          aria-label="Значение команды"
          className="studio-actions"
          onCancel={() => setArgs(undefined)}
        >
          <ValuePad
            pad={{
              text: args.text,
              value: args.value,
              rule: args.text ? undefined : argumentRule(commandText(args.code), args.index),
            }}
            onCancel={() => setArgs(undefined)}
            onSet={(v) => {
              const { code, index, value } = args;
              setArgument(code, index, value, v);
              setArgs(undefined);
            }}
          />
        </dialog>
      )}
      {hasSerial && (
        <section
          hidden={!monitorOpen}
          id={dockId + '-serial'}
          className="studio-code-dock studio-example-serial"
        >
          {dockTitle('Монитор программы', () => setMonitorOpen(false))}
          {monitorOpen && controls?.length ? <LiveKeys keys={controls} /> : null}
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
              ? lessonOutput ||
                (running
                  ? controls?.length
                    ? 'Удерживайте клавишу для управления.'
                    : 'Жду вывод программы…'
                  : 'Добавьте «На монитор» или show(1) и запустите программу.')
              : serial?.tx?.length
                ? serial.tx.map((entry) => entry.text).join('')
                : 'Запустите программу с командой вывода на монитор.'}
          </pre>
          {lessonOutput !== undefined && sendLesson && (
            <details>
              <summary>Отправить данные программе</summary>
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
            </details>
          )}
        </section>
      )}
    </div>
  );
});
