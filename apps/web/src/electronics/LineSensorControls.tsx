import { lineReflectance, lineSensorPosition } from './line-sensor';

export function LineSensorControls({
  position,
  running,
  onPosition,
  voltages,
}: {
  position: number | undefined;
  running: boolean;
  onPosition: (position: number) => void;
  voltages: Readonly<Record<string, number | undefined>> | undefined;
}) {
  const level = lineReflectance(position);
  const ground = voltages?.['terminal-1'];
  const output = voltages?.['wiper'];
  const supply = voltages?.['terminal-2'];
  const dark = level < 50;
  return (
    <div className="workbench-motor-load" data-testid="line-sensor-controls">
      <label>
        <span>Отражение</span>
        <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{level} %</span>
        <input
          aria-label="Отражение поверхности"
          type="range"
          min="0"
          max="100"
          step="1"
          value={level}
          style={{ gridColumn: '1 / -1' }}
          disabled={!running}
          onChange={(event) => onPosition(lineSensorPosition(event.currentTarget.valueAsNumber))}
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
            disabled={!running}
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
      {!running ? <small>Запустите моделирование для смены поверхности.</small> : null}
      {running && ground !== undefined && output !== undefined && supply !== undefined ? (
        <dl className="workbench-measurements" aria-label="Сигнал датчика линии">
          <div>
            <dt>Покрытие</dt>
            <dd>{dark ? 'Тёмное' : level > 50 ? 'Светлое' : 'Граница'}</dd>
          </div>
          <div>
            <dt>Питание</dt>
            <dd>{(supply - ground).toFixed(2)} В</dd>
          </div>
          <div>
            <dt>AO − GND</dt>
            <dd>{(output - ground).toFixed(2)} В</dd>
          </div>
        </dl>
      ) : null}
    </div>
  );
}
