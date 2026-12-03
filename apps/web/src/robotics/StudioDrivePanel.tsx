import { useId, useRef } from 'react';
import { STUDIO_DRIVE_MAX_SOURCE_LENGTH } from '@asa-lab/robotics/document';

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

export function StudioDrivePanel({
  source,
  running,
  error,
  onChange,
}: {
  readonly source: string;
  readonly running: boolean;
  readonly error: string | null;
  readonly onChange: (value: string) => void;
}) {
  const inputId = useId();
  const errorId = useId();
  const gutter = useRef<HTMLPreElement>(null);
  const lines = source
    .split('\n')
    .map((_, i) => i + 1)
    .join('\n');

  return (
    <div className="robotics-studio-drive">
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
          onChange={(event) => onChange(event.target.value)}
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
}
