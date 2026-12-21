import type { ComponentResult } from '../api';

const units: Record<string, readonly string[]> = {
  мА: ['мкА', 'нА', 'пА'],
  Вт: ['мВт', 'мкВт', 'нВт', 'пВт'],
  В: ['мВ', 'мкВ', 'нВ'],
};

// A tiny signal or leakage current must not look like an open circuit.
export function metricText(value: number, unit: string, digits: number): string {
  if (!Number.isFinite(value)) return '—';
  for (const smaller of units[unit] ?? []) {
    if (value === 0 || Math.abs(value) >= 10 ** -digits) break;
    value *= 1000;
    unit = smaller;
  }
  const text =
    value !== 0 && Number(value.toFixed(digits)) === 0
      ? value.toExponential(1)
      : value.toFixed(digits);
  return (text + ' ' + unit).trimEnd();
}

export const currentText = (amps: number) => metricText(amps * 1000, 'мА', 2);

const powerState = {
  powered: 'В норме',
  unpowered: 'Нет питания',
  undervoltage: 'Низкое напряжение',
  overvoltage: 'Перенапряжение',
  reversed: 'Обратная полярность',
};
const region = {
  'digital-high': 'Высокий уровень',
  'digital-low': 'Низкий уровень',
  'high-impedance': 'Высокое сопротивление',
  divider: 'Делитель',
  regulated: 'Стабилизация',
  'current-limit': 'Ограничение тока',
};
const sound = {
  silent: 'Нет звука',
  sounding: 'Звучит',
  below_voltage: 'Низкое напряжение',
  reverse_polarity: 'Обратная полярность',
  overvoltage: 'Перенапряжение',
};

// These augment the family-specific rows. A missing observation is not zero.
// Ambient sensor temperature is separate from a thermal device observation.
export function additionalMeasurements(id: string, m: ComponentResult) {
  const rows: [string, string][] = [];
  const number = (name: string, value: number | undefined, unit: string, precision = 3) => {
    if (value !== undefined && Number.isFinite(value))
      rows.push([name, metricText(value, unit, precision)]);
  };
  const current = (name: string, value?: number) => {
    if (value !== undefined && Number.isFinite(value)) rows.push([name, currentText(value)]);
  };
  number('Тепловая нагрузка', m.thermalLoadPercent, '%', 1);
  if (m.sensorPowerState) rows.push(['Питание датчика', powerState[m.sensorPowerState]]);
  number('Питание относительно GND', m.sensorSupplyVoltageVolt, 'В');
  if (m.sensorOutputRegion) rows.push(['Режим выхода', region[m.sensorOutputRegion]]);
  if (m.sensorMotionDetected !== undefined) {
    rows.push(['Движение', m.sensorMotionDetected ? 'Обнаружено' : 'Нет']);
    number('Выход относительно GND', m.sensorOutputVoltageVolt, 'В');
    current('Ток питания', m.current);
    number('Мощность', m.power, 'Вт');
  }
  current('Ток выхода', m.sensorOutputCurrentAmp);
  number('Температура среды', m.sensorTemperatureCelsius, '°C', 1);
  number('Влажность грунта', m.sensorMoisturePercent, '%', 1);
  number('Сопротивление датчика', m.sensorResistanceOhm, 'Ом', 1);
  if (m.piezoDriveState) {
    rows.push(['Звук', sound[m.piezoDriveState]]);
    number('Напряжение', m.voltageDrop, 'В');
    current('Ток', m.current);
    number('Мощность', m.power, 'Вт');
  }
  if (id === 'button-tactile-6mm' || id.startsWith('switch-'))
    number('Потери в контактах', m.power, 'Вт');
  if (id === 'transistor-fet') {
    const { gate, source } = m.terminalVoltages;
    if (gate !== undefined && source !== undefined)
      number('Затвор относительно истока', gate - source, 'В');
    current('Ток затвора', m.branchCurrents?.['gate']);
    current('Ток стока', m.branchCurrents?.['drain']);
    current('Ток истока', m.branchCurrents?.['source']);
  } else {
    number('Усиление по току', m.effectiveCurrentGain, '', 1);
    number('Напряжение Эрли', m.earlyVoltage, 'В', 1);
  }
  current(
    id === 'transistor-fet' ? 'Предел тока стока' : 'Предел тока коллектора',
    m.maxCollectorCurrent,
  );
  number('Предел мощности', m.maxPower, 'Вт');
  number('Мощность двигателя на валу', m.motorMechanicalPowerWatt, 'Вт');
  if (id === 'vibration-motor') number('Потери в обмотке', m.copperLossWatt, 'Вт');
  if (id === 'arduino-uno') {
    current('Ток 5 В', m.branchCurrents?.['power-5v']);
    current('Ток 3,3 В', m.branchCurrents?.['power-3v3']);
  }
  number('ЭДС генератора', m.signalInstantaneousVolt, 'В');
  number('По вертикали', m.oscilloscopeVoltsPerDivision, 'В/дел');
  number('По горизонтали', m.oscilloscopeTimePerDivisionMs, 'мс/дел');
  number('Уровень запуска', m.oscilloscopeTriggerLevelVolt, 'В');
  return rows;
}
