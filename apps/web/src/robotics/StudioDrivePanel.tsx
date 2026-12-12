import { forwardRef, useId, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  createStudioBlockWorkspace,
  generateStudioBlockCpp,
  generateStudioBlockPython,
  STUDIO_DRIVE_MAX_SOURCE_LENGTH,
  STUDIO_EV3_MARK_EXAMPLE,
  STUDIO_SONAR_DRIVE_EXAMPLE,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import { StudioDriveBlocks, type StudioBlocksHandle } from './StudioDriveBlocks';
import type { ElectronicsArduinoSerialProjection } from '@asa-lab/electronics/engine';
import { StudioExampleLibrary } from './StudioExampleLibrary';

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
  [
    'Serial.println("Готово");',
    'Вывести строку в последовательный монитор. Вызовите Serial.begin(9600) в setup().',
  ],
] as const;

export const StudioDrivePanel = forwardRef<
  { flush: () => void },
  {
    readonly program: StudioDriveProgram;
    readonly ev3?: boolean;
    readonly running: boolean;
    readonly toolsHost?: HTMLElement | null;
    readonly serial?: ElectronicsArduinoSerialProjection | undefined;
    readonly error: string | null;
    readonly onChange: (value: StudioDriveProgram) => void;
  }
>(function StudioDrivePanel({ program, ev3, running, error, toolsHost, serial, onChange }, ref) {
  const inputId = useId();
  const errorId = useId();
  const gutter = useRef<HTMLPreElement>(null);
  const blocks = useRef<StudioBlocksHandle>(null);
  const mode = program.mode ?? 'python';
  const showS3 = ev3 && mode === 'python';
  const reference = mode === 'cpp' ? cppCommands : showS3 ? ev3Commands : commands;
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
  const lines = source
    .split('\n')
    .map((_, i) => i + 1)
    .join('\n');

  return (
    <div className="robotics-studio-drive">
      <StudioExampleLibrary
        mode={mode}
        running={running}
        toolsHost={toolsHost ?? null}
        onApply={(example, text) => {
          if (running) return false;
          const latest = blocks.current?.flush() ?? graph;
          if (mode === 'blocks') {
            const populated = latest.blocks.blocks.some(
              (block) =>
                (block.type !== 'robot_start' && block.type !== 'robot_forever') ||
                Boolean(block.inputs?.DO?.block),
            );
            if (populated && !window.confirm('Заменить текущие блоки программой примера?'))
              return false;
            onChange({ ...program, workspace: example });
          } else {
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
              workspace: latest,
            });
          }
          return true;
        }}
      />
      {mode === 'blocks' ? (
        <>
          <StudioDriveBlocks
            ref={blocks}
            value={graph}
            readOnly={running}
            onChange={(workspace) => onChange({ ...program, workspace })}
          />
          <details className="robotics-studio-python-preview">
            <summary>{previewLabel} из блоков</summary>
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
          </details>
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
      <details className="robotics-studio-commands">
        <summary>Справочник команд</summary>
        <dl>
          {reference.map(([code, description]) => (
            <div key={code}>
              <dt>
                <code>{code}</code>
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
      </details>
      {Boolean(serial?.tx?.length) && (
        <details className="robotics-studio-commands studio-example-serial">
          <summary>Последовательный монитор</summary>
          <pre role="log" aria-label="Вывод программы">
            {serial?.tx.map((entry) => entry.text).join('')}
          </pre>
        </details>
      )}
    </div>
  );
});
