import type { ComponentResult } from '@asa-lab/electronics';
export function arduinoPinRuntimeLabel(
  terminal: string,
  measurement: ComponentResult | undefined,
): string {
  const voltage = measurement?.terminalVoltages[terminal];
  if (voltage === undefined) return '';
  const ground =
    measurement?.terminalVoltages['power-gnd-1'] ??
    measurement?.terminalVoltages['power-gnd-2'] ??
    measurement?.terminalVoltages['gnd-top'] ??
    0;
  const measuredReference = Number(measurement?.terminalVoltages['power-5v']) - ground;
  const reference =
    Number.isFinite(measuredReference) && measuredReference > 0.1 ? measuredReference : 5;
  const relative = voltage - ground;
  if (/^a[0-5]$/.test(terminal)) {
    const reading = Math.round((Math.min(reference, Math.max(0, relative)) / reference) * 1023);
    return ` · АЦП ${reading}/1023`;
  }
  if (/^d(?:[0-9]|1[0-3])$/.test(terminal)) {
    return ` · ${relative >= reference * 0.5 ? 'HIGH' : 'LOW'}`;
  }
  return '';
}
