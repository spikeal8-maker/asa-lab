import { expect, it } from 'vitest';
import type { ComponentResult } from '../../api';
import { additionalMeasurements, currentText, metricText } from '../component-measurements';

const reading: ComponentResult = {
  componentId: 'part',
  voltageDrop: 0,
  current: 0,
  terminalVoltages: {},
};
it('retains small currents and losses instead of rounding them to zero', () => {
  expect(currentText(0)).toBe('0.00 мА');
  expect(currentText(-0.001)).toBe('-1.00 мА');
  expect(currentText(4.5e-9)).toBe('4.50 нА');
  expect(metricText(5e-5, 'Вт', 3)).toBe('0.050 мВт');
  expect(metricText(0.012, 'Вт', 3)).toBe('0.012 Вт');
  expect(metricText(Infinity, 'В', 3)).toBe('—');
});
it('reports only present model fields and distinguishes temperature of the environment from thermal load', () => {
  expect(additionalMeasurements('button-tactile-6mm', reading)).toEqual([]);
  expect(
    additionalMeasurements('temperature-sensor', {
      ...reading,
      sensorTemperatureCelsius: 0,
      thermalLoadPercent: 0,
      temperatureCelsius: 42,
    }),
  ).toEqual([
    ['Тепловая нагрузка', '0.0 %'],
    ['Температура среды', '0.0 °C'],
  ]);
});
it('keeps output level independent from the PIR motion control when unpowered', () => {
  const rows = Object.fromEntries(
    additionalMeasurements('pir-sensor', {
      ...reading,
      sensorMotionDetected: true,
      sensorPowerState: 'unpowered',
      sensorOutputRegion: 'high-impedance',
      sensorSupplyVoltageVolt: 0,
    }),
  );
  expect(rows).toMatchObject({
    Движение: 'Обнаружено',
    'Питание датчика': 'Нет питания',
    'Режим выхода': 'Высокое сопротивление',
  });
  expect(rows).not.toHaveProperty('Выход относительно GND');
});
it('computes gate voltage relative to the source and preserves zero gate current', () => {
  const rows = Object.fromEntries(
    additionalMeasurements('transistor-fet', {
      ...reading,
      terminalVoltages: { gate: 4.5, source: 1.5 },
      branchCurrents: { gate: 0, drain: 0.01, source: 0.01 },
    }),
  );
  expect(rows).toEqual({
    'Затвор относительно истока': '3.000 В',
    'Ток стока': '10.00 мА',
    'Ток истока': '10.00 мА',
    'Ток затвора': '0.00 мА',
  });
});
it('does not substitute output voltage for generator EMF, sound or scope readings', () => {
  expect(
    additionalMeasurements('signal-generator', {
      ...reading,
      signalInstantaneousVolt: 5,
      voltageDrop: 4.2,
    }),
  ).toContainEqual(['ЭДС генератора', '5.000 В']);
  expect(
    additionalMeasurements('oscilloscope', { ...reading, oscilloscopeTriggerLevelVolt: 0 }),
  ).toContainEqual(['Уровень запуска', '0.000 В']);
  expect(
    additionalMeasurements('piezo-disc', { ...reading, piezoDriveState: 'below_voltage' }),
  ).toContainEqual(['Звук', 'Низкое напряжение']);
});
