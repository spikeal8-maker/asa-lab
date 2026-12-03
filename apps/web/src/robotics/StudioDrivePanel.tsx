import { forwardRef, useId, useImperativeHandle, useMemo, useRef } from 'react';
import {
  createStudioBlockWorkspace,
  generateStudioBlockPython,
  STUDIO_DRIVE_MAX_SOURCE_LENGTH,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import { StudioDriveBlocks, type StudioBlocksHandle } from './StudioDriveBlocks';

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
] as const;

export const StudioDrivePanel = forwardRef<
  { flush: () => void },
  {
    readonly program: StudioDriveProgram;
    readonly running: boolean;
    readonly error: string | null;
    readonly onChange: (value: StudioDriveProgram) => void;
  }
>(function StudioDrivePanel({ program, running, error, onChange }, ref) {
  const inputId = useId();
  const errorId = useId();
  const gutter = useRef<HTMLPreElement>(null);
  const blocks = useRef<StudioBlocksHandle>(null);
  const { source } = program;
  const mode = program.mode ?? 'python';
  const initial = useMemo(createStudioBlockWorkspace, []);
  const graph = program.workspace ?? initial;
  const generated = useMemo(() => {
    if (mode !== 'blocks') return '';
    try {
      return generateStudioBlockPython(graph);
    } catch {
      // The run controller presents the same compiler diagnostic below the editor.
      return '';
    }
  }, [mode, graph]);
  useImperativeHandle(
    ref,
    () => ({
      flush: () => {
        blocks.current?.flush();
      },
    }),
    [],
  );
  function selectMode(next: 'blocks' | 'python') {
    if (running || mode === next) return;
    const workspace = blocks.current?.flush() ?? graph;
    let nextSource = source;
    if (next === 'python' && program.pythonEdited === false) {
      try {
        nextSource = generateStudioBlockPython(workspace);
      } catch {
        // Show the block diagnostic until this program can be opened as Python.
        return;
      }
    }
    onChange({ ...program, mode: next, source: nextSource, workspace });
  }
  function editCopy() {
    if (running) return;
    const workspace = blocks.current?.flush() ?? graph;
    let copy: string;
    try {
      copy = generateStudioBlockPython(workspace);
    } catch {
      return;
    }
    if (
      source !== copy &&
      program.pythonEdited !== false &&
      !window.confirm('Заменить ваш черновик Python кодом из блоков?')
    )
      return;
    onChange({ ...program, mode: 'python', pythonEdited: false, source: copy, workspace });
  }
  const lines = source
    .split('\n')
    .map((_, i) => i + 1)
    .join('\n');

  return (
    <div className="robotics-studio-drive">
      <div className="robotics-studio-mode-bar" role="group" aria-label="Вид простой программы">
        <button
          type="button"
          aria-pressed={mode === 'blocks'}
          disabled={running}
          onClick={() => selectMode('blocks')}
        >
          Блоки
        </button>
        <button
          type="button"
          aria-pressed={mode === 'python'}
          disabled={running}
          onClick={() => selectMode('python')}
        >
          Python
        </button>
      </div>
      {mode === 'blocks' ? (
        <>
          <StudioDriveBlocks
            ref={blocks}
            value={graph}
            readOnly={running}
            onChange={(workspace) => onChange({ ...program, workspace })}
          />
          <div className="robotics-studio-python-preview">
            <header>
              <label htmlFor={inputId}>Python из блоков</label>
              <button type="button" disabled={running || !generated} onClick={editCopy}>
                Редактировать копию
              </button>
            </header>
            <textarea id={inputId} readOnly wrap="off" spellCheck={false} value={generated} />
          </div>
        </>
      ) : (
        <>
          <label className="robotics-studio-caption" htmlFor={inputId}>
            Простой код робота
          </label>
          <div className="robotics-studio-source">
            <pre ref={gutter} aria-hidden="true">
              {lines}
            </pre>
            <textarea
              id={inputId}
              value={source}
              onChange={(event) =>
                onChange({ ...program, pythonEdited: true, source: event.target.value })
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
      <details className="robotics-studio-commands">
        <summary>Справочник команд</summary>
        <dl>
          {commands.map(([code, description]) => (
            <div key={code}>
              <dt>
                <code>{code}</code>
              </dt>
              <dd>{description}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
});
