import type { ComponentResult } from '../api';

interface Props {
  readonly running: boolean;
  readonly load: number;
  readonly onLoad: (load: number) => void;
  readonly measurement: ComponentResult | undefined;
}

export function ServoLoadControls({ running, load, onLoad, measurement }: Props) {
  return (
    <fieldset className="workbench-state-controls workbench-primary-controls" disabled={running}>
      <legend>Сервопривод</legend>
      <label>
        <span>Нагрузка на вал</span>
        <select
          aria-label="Нагрузка на вал сервопривода"
          value={load}
          onChange={(event) => onLoad(Number(event.target.value))}
        >
          {[0, 25, 50, 75, 100].map((load) => (
            <option key={load} value={load}>
              {load === 0 ? 'Без нагрузки' : load === 100 ? '100 % · вал зажат' : load + ' %'}
            </option>
          ))}
        </select>
      </label>
      {running && measurement?.servoShaftAngleDegrees !== undefined ? (
        <p className="workbench-component-note">
          Вал {Math.round(measurement.servoShaftAngleDegrees)}° · команда{' '}
          {Math.round(measurement.servoAngleDegrees ?? 90)}°
        </p>
      ) : null}
    </fieldset>
  );
}
