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

const commands = [
  [
    'motors.set("left", "forward", 100)',
    'Выберите мотор (left, right или all), направление (forward — вперёд, backward — назад) и мощность от 0 до 100%.',
  ],
  [
    'motors.wheels(100, -50)',
    'Задать мощность левого и правого колёс от −100 до 100%. Отрицательное значение включает обратный ход.',
  ],
  [
    'motors.turn("right", 40)',
    'Развернуться на месте влево (left) или вправо (right) с мощностью от 0 до 100%.',
  ],
  ['wait(0.8)', 'Подождать 0,8 секунды модельного времени.'],
  ['motors.stop()', 'Отключить оба мотора.'],
  [
    'if sensors.distance_cm() > 60:',
    'Сравнить показание переднего дальномера с порогом в сантиметрах. При отсутствии эха датчик Studio возвращает 999.',
  ],
] as const;
const ev3Commands = [
  ...commands,
  [
    'if sensors.on_mark():',
    'Датчик S3 находится над линией, кривой или цветной областью разметки.',
  ],
  [
    'if sensors.color() == "#ff0000":',
    'Сравнить цвет под S3 с кодом #RRGGBB из панели «Устройства». Используйте == для совпадения или != для отличия.',
  ],
  ['motors.lift(0)', 'Опустить вилку EV3. Подведите её вплотную к лёгкому грузу шириной до 56 мм.'],
  ['motors.lift(105)', 'Поднять вилку к корпусу. Оставьте время на движение.'],
] as const;
const cppCommands = [
  [
    'motors.set(Motor::Left, Direction::Forward, 100);',
    'Выберите мотор Left, Right или All, направление Forward или Backward и мощность от 0 до 100%.',
  ],
  ['motors.wheels(100, -50);', commands[1][1]],
  [
    'motors.turn(Turn::Right, 40);',
    'Развернуться на месте. Направление — Turn::Left или Turn::Right.',
  ],
  ['wait(0.8);', commands[3][1]],
  ['motors.stop(Motor::All);', commands[4][1]],
  ['if (sensors.distance_cm() > 60) { motors.wheels(25, 25); }', commands[5][1]],
] as const;
const cppSerialCommands = [
  ...cppCommands,
  [
    'Serial.println("Готово");',
    'Вывести строку в последовательный монитор. Вызовите Serial.begin(9600) в setup().',
  ],
] as const;

const cppEv3Commands = [
  ...cppCommands,
  ['motors.lift(0);', 'Опустить вилку EV3. Угол 105° поднимает её к корпусу.'],
  ['motors.lift(105);', 'Поднять вилку. Оставьте время на движение.'],
  ['if (sensors.on_mark()) { motors.stop(); }', ev3Commands[6][1]],
] as const;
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
    readonly onHistory: (canUndo: boolean, canRedo: boolean) => void;
    readonly ev3?: boolean;
    readonly model?: 'user' | 'round' | 'ev3' | undefined;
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
    model,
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
  const inputId = useId();
  const errorId = useId();
  const editor = useRef<HTMLTextAreaElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const blocks = useRef<StudioBlocksHandle>(null);
  const mode = program.mode ?? 'python';
  const showS3 = ev3 && mode === 'python';
  const reference =
    mode === 'blocks'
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
  function insertCommand(code: string) {
    const target = editor.current;
    if (!target || running || mode === 'blocks') return;
    const firstBody =
      mode === 'python'
        ? /def (?:loop|setup)\(\):\n[ \t]+/.exec(source)
        : /void (?:loop|setup)\(\)\s*\{\n[ \t]*/.exec(source);
    const initial = target.selectionStart === 0 && target.selectionEnd === 0 && firstBody;
    const start = initial ? initial.index + initial[0].length : target.selectionStart;
    const before = source.slice(0, start);
    const indent = before.slice(before.lastIndexOf('\n') + 1).match(/^\s*/)?.[0] ?? '';
    const snippet = code.endsWith(':') ? code + '\n' + indent + '    motors.stop()' : code;
    const addition = snippet + '\n' + indent;
    const next = before + addition + source.slice(Math.max(start, target.selectionEnd));
    if (next.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH) return;
    onChange({
      ...program,
      ...(mode === 'cpp'
        ? { cppEdited: true, cppSource: next }
        : { pythonEdited: true, source: next }),
    });
    target.focus();
    requestAnimationFrame(() =>
      target.setSelectionRange(before.length + addition.length, before.length + addition.length),
    );
  }
  const [tool, setTool] = useState<Tool | null>(null);
  const dockId = useId();
  const lastTrigger = useRef<HTMLButtonElement | null>(null);
  const [message, setMessage] = useState('');
  const [queueFull, setQueueFull] = useState(false);
  const [largeText, setLargeText] = useState(false);
  const currentTool =
    (tool === 'preview' && mode !== 'blocks') || (tool === 'serial' && !hasSerial) ? null : tool;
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
          setTool(currentTool === name ? null : name);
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
        ? { cppSource: copy, cppEdited: false }
        : { source: copy, pythonEdited: false }),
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
        aria-label="Увеличенный шрифт кода"
        title="Увеличенный шрифт кода"
        aria-pressed={largeText}
        onClick={() => {
          setLargeText(!largeText);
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
      data-large-text={largeText}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          currentTool &&
          (event.target as Element).closest('.studio-code-dock')
        )
          closeTool();
      }}
    >
      {toolsHost ? createPortal(toolbar, toolsHost) : toolbar}
      {mode === 'blocks' ? (
        <>
          <StudioDriveBlocks
            ref={blocks}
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
            <textarea id={inputId} readOnly wrap="off" spellCheck={false} value={generated} />
          </section>
        </>
      ) : (
        <>
          <label className="robotics-studio-caption" htmlFor={inputId}>
            {mode === 'cpp' ? 'Простой код робота C++' : 'Простой код робота'}
          </label>
          <div className="robotics-studio-source">
            <pre ref={gutter} aria-hidden="true">
              {lines}
            </pre>
            <textarea
              id={inputId}
              ref={editor}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes('application/x-asa-command'))
                  event.preventDefault();
              }}
              onDrop={(event) => {
                const code = event.dataTransfer.getData('application/x-asa-command');
                if (!code) return;
                event.preventDefault();
                if (reference.some(([command]) => command === code)) insertCommand(code);
              }}
              value={source}
              onChange={(event) =>
                onChange({
                  ...program,
                  ...(mode === 'cpp'
                    ? { cppEdited: true, cppSource: event.target.value }
                    : { pythonEdited: true, source: event.target.value }),
                })
              }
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
        {mode === 'blocks' && (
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
        <dl>
          {reference.map(([code, description]) => (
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
        {mode === 'python' && (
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
