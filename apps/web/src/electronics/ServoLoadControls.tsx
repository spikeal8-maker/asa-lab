import { useState } from 'react';
import type { ComponentResult } from '../api';

interface Props {
  readonly running: boolean;
  readonly load: number;
  readonly onLoad: (load: number) => void;
  readonly measurement: ComponentResult | undefined;
}

export function ServoLoadControls({ running, load, onLoad, measurement }: Props) {
  const [drag, setDrag] = useState<number | null>(null);
  const position = drag ?? load;
  const caption = position === 100 ? '100 % · вал зажат' : Number(position.toFixed(2)) + ' %';
  const commit = () => {
    if (!running && drag !== null && drag !== load) onLoad(drag);
    setDrag(null);
  };
  return (
    <fieldset className="workbench-state-controls workbench-primary-controls" disabled={running}>
      <legend>Сервопривод</legend>
      <div className="workbench-motor-load">
        <label>
          <span>{position === 100 ? 'Вал зажат' : 'Нагрузка на вал'}</span>
          <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
            {Number(position.toFixed(2))} %
          </span>
          <input
            style={{ gridColumn: '1/-1' }}
            type="range"
            min="0"
            max="100"
            step="1"
            aria-label="Нагрузка на вал сервопривода"
            aria-valuetext={caption}
            value={position}
            onPointerDown={() => setDrag(load)}
            onChange={(event) => {
              const next = event.currentTarget.valueAsNumber;
              if (drag === null) onLoad(next);
              else setDrag(next);
            }}
            onPointerUp={commit}
            onPointerCancel={() => setDrag(null)}
            onBlur={commit}
          />
        </label>
      </div>
      {running && measurement?.servoShaftAngleDegrees !== undefined ? (
        <p className="workbench-component-note">
          Вал {Math.round(measurement.servoShaftAngleDegrees)}° · команда{' '}
          {Math.round(measurement.servoAngleDegrees ?? 90)}°
        </p>
      ) : null}
    </fieldset>
  );
}
