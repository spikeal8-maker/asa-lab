import { useSyncExternalStore } from 'react';
import { metricText } from './component-measurements';
import {
  SEVEN_SEGMENT_COMMON_TERMINALS,
  SEVEN_SEGMENT_TERMINALS,
  type ComponentResult,
} from '@asa-lab/electronics';
import type { NativeOpticalPresentation } from './native-optical-presentation';

const RGB_CHANNELS = [
  ['red', 'Красный R'],
  ['green', 'Зелёный G'],
  ['blue', 'Синий B'],
] as const;

const SEVEN_SEGMENT_IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'] as const;
const idleSubscribe = () => () => {};
const noMeasurement = () => undefined;

export function RgbLedMeasurements({
  measurement,
  isConnected,
}: {
  readonly measurement: ComponentResult | undefined;
  readonly isConnected: (terminal: string) => boolean;
}): JSX.Element {
  return (
    <dl
      className="workbench-measurements workbench-junction-measurements"
      data-profile-family="rgb-led"
      data-testid="rgb-led-channel-measurements"
      aria-label="Токи и яркость каналов RGB-светодиода"
    >
      {RGB_CHANNELS.map(([channel, label]) => (
        <div key={channel}>
          <dt>{label}</dt>
          <dd className={`workbench-terminal-status${isConnected(channel) ? ' connected' : ''}`}>
            {isConnected(channel) ? 'Подключён' : 'Свободен'} ·{' '}
            {(Math.abs(measurement?.branchCurrents?.[channel] ?? 0) * 1_000).toFixed(2)} мА ·{' '}
            {(measurement?.branchBrightness?.[channel] ?? 0).toFixed(0)}%
          </dd>
        </div>
      ))}
      <div>
        <dt>Общий (COM)</dt>
        <dd className={`workbench-terminal-status${isConnected('common') ? ' connected' : ''}`}>
          {isConnected('common') ? 'Подключён' : 'Свободен'}
        </dd>
      </div>
      {measurement?.power !== undefined ? (
        <div>
          <dt>Общая мощность</dt>
          <dd>{metricText(measurement.power, 'Вт', 3)}</dd>
        </div>
      ) : null}
      {measurement?.currentUtilizationPercent !== undefined ? (
        <div>
          <dt>Нагрузка по току</dt>
          <dd>{measurement.currentUtilizationPercent.toFixed(1)}%</dd>
        </div>
      ) : null}
    </dl>
  );
}

export function SevenSegmentMeasurements({
  measurement: fallback,
  isConnected,
  nativePort,
  componentId,
}: {
  readonly measurement: ComponentResult | undefined;
  readonly isConnected: (terminal: string) => boolean;
  readonly nativePort: NativeOpticalPresentation | null;
  readonly componentId: string;
}): JSX.Element {
  // Only this readout follows accepted physics; proposals cannot refresh its values.
  const committedMeasurement = useSyncExternalStore(
    nativePort?.subscribe ?? idleSubscribe,
    nativePort ? () => nativePort.resultMap().get(componentId) : noMeasurement,
    noMeasurement,
  );
  const measurement = nativePort ? committedMeasurement : fallback;
  const active = SEVEN_SEGMENT_IDS.filter(
    (segment) => (measurement?.branchBrightness?.[segment] ?? 0) > 0,
  );
  return (
    <>
      <p className="workbench-junction-summary" data-testid="seven-segment-active-mask">
        <strong>Светятся:</strong>{' '}
        {active.length > 0 ? active.map((id) => id.toUpperCase()).join(', ') : 'нет'}
      </p>
      <dl
        className="workbench-measurements workbench-junction-measurements"
        data-profile-family="seven-segment"
        data-testid="seven-segment-junction-measurements"
        aria-label="Токи и яркость сегментов индикатора"
      >
        {SEVEN_SEGMENT_IDS.map((segment) => {
          const terminal = SEVEN_SEGMENT_TERMINALS[segment];
          const connected = isConnected(terminal);
          return (
            <div key={segment}>
              <dt>{segment.toUpperCase()}</dt>
              <dd className={`workbench-terminal-status${connected ? ' connected' : ''}`}>
                {connected ? 'Подключён' : 'Свободен'} ·{' '}
                {(Math.abs(measurement?.branchCurrents?.[segment] ?? 0) * 1_000).toFixed(2)} мА ·{' '}
                {(measurement?.branchBrightness?.[segment] ?? 0).toFixed(0)}%
              </dd>
            </div>
          );
        })}
        <div>
          <dt>Общий вывод</dt>
          <dd className="workbench-common-terminal-status">
            {SEVEN_SEGMENT_COMMON_TERMINALS.map((terminal, index) => (
              <span
                key={terminal}
                className={`workbench-terminal-status${isConnected(terminal) ? ' connected' : ''}`}
              >
                {index === 0 ? 'COM2' : 'COM1'} {isConnected(terminal) ? 'подключён' : 'свободен'}
              </span>
            ))}
          </dd>
        </div>
        <div>
          <dt>Общий ток сегментов</dt>
          <dd>{(Math.abs(measurement?.current ?? 0) * 1_000).toFixed(2)} мА</dd>
        </div>
        {measurement?.power !== undefined ? (
          <div>
            <dt>Общая мощность</dt>
            <dd>{metricText(measurement.power, 'Вт', 3)}</dd>
          </div>
        ) : null}
        {measurement?.currentUtilizationPercent !== undefined ? (
          <div>
            <dt>Нагрузка по току</dt>
            <dd>{measurement.currentUtilizationPercent.toFixed(1)}%</dd>
          </div>
        ) : null}
      </dl>
    </>
  );
}
