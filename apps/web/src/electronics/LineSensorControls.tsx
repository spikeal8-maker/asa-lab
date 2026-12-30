import { useState } from 'react';
import type { SchematicComponent } from '../api';
import {
  ANALOG_PROFILE,
  DIGITAL_PROFILE,
  LINE_SENSOR_DIGITAL,
  lineSensorType,
  lineThresholdPercent,
  lineReflectance,
  lineSensorPosition,
  lineSensorReading,
} from './line-sensor';

// Keep an in-progress drag out of the document and its undo history. This
// control is unmounted when the probe mode changes or simulation starts.
function LineThresholdControl({
  threshold,
  onThreshold,
}: {
  threshold: number;
  onThreshold: (next: number) => void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const value = drag ?? threshold;
  const commit = () => {
    if (drag !== null && drag !== threshold) onThreshold(drag);
    setDrag(null);
  };
  return (
    <label>
      <span>Порог отражения</span>
      <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{value} %</span>
      <input
        type="range"
        min="1"
        max="99"
        step="1"
        aria-label="Порог отражения"
        aria-valuetext={value + ' %'}
        value={value}
        style={{ gridColumn: '1 / -1' }}
        onPointerDown={() => setDrag(threshold)}
        onChange={(event) => {
          const next = event.currentTarget.valueAsNumber;
          if (drag === null) onThreshold(next);
          else setDrag(next);
        }}
        onPointerUp={commit}
        onPointerCancel={() => setDrag(null)}
        onBlur={commit}
      />
    </label>
  );
}

export function LineSensorControls({
  component,
  onProperties,
  expanded,
  running,
  onPosition,
  voltages,
}: {
  component: SchematicComponent;
  expanded: boolean;
  onProperties: (changes: Readonly<Record<string, string | number>>) => void;
  running: boolean;
  onPosition: (position: number) => void;
  voltages: Readonly<Record<string, number | undefined>> | undefined;
}) {
  const level = lineReflectance(component.wiperPosition);
  const digital = lineSensorType(component) === LINE_SENSOR_DIGITAL;
  const threshold = lineThresholdPercent(component);
  const pin = digital ? 'DO' : 'AO';
  const { power, voltage, logic } = lineSensorReading(voltages);
  return (
    <div className="workbench-motor-load" data-testid="line-sensor-controls" data-output={pin}>
      {!running ? (
        <>
          <label style={{ gridTemplateColumns: 'auto minmax(0,1fr)' }}>
            <span>Выход</span>
            <select
              aria-label="Выход датчика линии"
              style={{ minWidth: 0, width: '100%' }}
              value={digital ? DIGITAL_PROFILE : ANALOG_PROFILE}
              onChange={(event) =>
                onProperties(
                  event.target.value === DIGITAL_PROFILE
                    ? { lineSensor: DIGITAL_PROFILE, lineThresholdPercent: threshold }
                    : { lineSensor: ANALOG_PROFILE },
                )
              }
            >
              <option value={ANALOG_PROFILE}>AO · аналоговый</option>
              <option value={DIGITAL_PROFILE}>DO · цифровой</option>
            </select>
          </label>
          {digital ? (
            <LineThresholdControl
              threshold={threshold}
              onThreshold={(next) => onProperties({ lineThresholdPercent: next })}
            />
          ) : null}
          <small>
            {digital ? 'Ниже порога — HIGH. ' : ''}Запустите моделирование для смены поверхности.
          </small>
        </>
      ) : (
        <>
          <label>
            <span>Отражение</span>
            <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
              {level} %
            </span>
            <input
              aria-label="Отражение поверхности"
              type="range"
              min="0"
              max="100"
              step="1"
              value={level}
              style={{ gridColumn: '1 / -1' }}
              onChange={(event) =>
                onPosition(lineSensorPosition(event.currentTarget.valueAsNumber))
              }
            />
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 4 }}>
            {(
              [
                ['Линия', 0],
                ['Фон', 100],
              ] as const
            ).map(([label, percent]) => (
              <button
                type="button"
                key={label}
                aria-pressed={level === percent}
                onClick={() => onPosition(lineSensorPosition(percent))}
                style={{
                  background: percent ? '#f8fafc' : '#192536',
                  color: percent ? '#162234' : '#fff',
                  minWidth: 0,
                  minHeight: 34,
                  border: level === percent ? '2px solid #1485b0' : '1px solid #aebeca',
                  borderRadius: 6,
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {digital ? (
            <small data-testid="line-sensor-digital-reading">
              DO · {logic} · {voltage === undefined ? '—' : voltage.toFixed(3) + ' В'} · порог{' '}
              {threshold} %
            </small>
          ) : null}
          {expanded && voltage !== undefined && power !== undefined ? (
            <dl className="workbench-measurements" aria-label="Сигнал датчика линии">
              <div>
                <dt>Покрытие</dt>
                <dd>{level < 50 ? 'Тёмное' : level > 50 ? 'Светлое' : 'Серое'}</dd>
              </div>
              <div>
                <dt>Питание</dt>
                <dd>{power.toFixed(2)} В</dd>
              </div>
              <div>
                <dt>{pin} − GND</dt>
                <dd>{voltage.toFixed(digital ? 3 : 2)} В</dd>
              </div>
            </dl>
          ) : null}
        </>
      )}
    </div>
  );
}
