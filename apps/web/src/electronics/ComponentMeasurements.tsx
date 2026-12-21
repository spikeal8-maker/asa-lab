import type { ComponentResult } from '../api';
import { metricText } from './component-measurements';

// Temperature and losses must come from the same committed sample as
// voltage and current. An absent reading is not a cold or unloaded device.
export function ComponentMeasurements({ measurement }: { readonly measurement: ComponentResult }) {
  return (
    <>
      {measurement.temperatureCelsius !== undefined ? (
        <div>
          <dt>Температура</dt>
          <dd>{measurement.temperatureCelsius.toFixed(1)} °C</dd>
        </div>
      ) : null}
      {measurement.accumulatedDamagePercent !== undefined ? (
        <div>
          <dt>Накопленный износ</dt>
          <dd>{metricText(measurement.accumulatedDamagePercent, '%', 2)}</dd>
        </div>
      ) : null}
      {measurement.internalResistanceOhm !== undefined ? (
        <div>
          <dt>Внутреннее сопротивление</dt>
          <dd>{measurement.internalResistanceOhm.toFixed(3)} Ом</dd>
        </div>
      ) : null}
      {measurement.voltageSag !== undefined ? (
        <div>
          <dt>Просадка напряжения</dt>
          <dd>{metricText(measurement.voltageSag, 'В', 3)}</dd>
        </div>
      ) : null}
      {measurement.internalPower !== undefined ? (
        <div>
          <dt>Нагрев источника</dt>
          <dd>{metricText(measurement.internalPower, 'Вт', 3)}</dd>
        </div>
      ) : null}
      {measurement.regulationMode ? (
        <>
          <div>
            <dt>Выход</dt>
            <dd>{measurement.regulatedOutputEnabled ? 'Включён' : 'Выключен'}</dd>
          </div>
          <div>
            <dt>Режим стабилизации</dt>
            <dd>
              {measurement.regulationMode === 'cc'
                ? 'CC · ограничение тока'
                : measurement.regulationMode === 'cv'
                  ? 'CV · стабилизация напряжения'
                  : 'Выход выключен'}
            </dd>
          </div>
          <div>
            <dt>Уставка</dt>
            <dd>{measurement.voltageSetpointVolt?.toFixed(1) ?? '—'} В</dd>
          </div>
          <div>
            <dt>Предел тока</dt>
            <dd>{measurement.currentLimitAmp?.toFixed(2) ?? '—'} А</dd>
          </div>
        </>
      ) : null}
    </>
  );
}
