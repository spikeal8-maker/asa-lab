import type { SchematicComponent } from './document.js';

// The persisted position is the continuous optical input (0.1 white to 0.9 black).
// A digital probe switches two finite rail impedances, not the Arduino's input bit.
// With the stock 10 kΩ network the active arm is 50 Ω and the other 9950 Ω.
// Loading, broken supplies and the reference potential remain part of the solve.
export function dividerRatio(component: SchematicComponent): number {
  const position = component.wiperPosition ?? 0.5;
  if (component.stateProperties?.['lineSensor'] !== 'digital-v1') return position;
  const threshold = component.stateProperties['lineThresholdPercent'] ?? 50;
  // Compare in position space so a sample equal to the threshold stays LOW.
  return position > (900 - Number(threshold) * 8) / 1000 ? 0.995 : 0.005;
}

// Terminal A current alone does not determine dissipation when a load
// draws (or supplies) current at the midpoint. Exclude that external load.
export function dividerPower(
  component: SchematicComponent,
  voltageAt: (part: SchematicComponent, pin: 'a' | 'b' | 'wiper') => number,
  closedResistance: number,
): number {
  const ratio = dividerRatio(component);
  const mid = voltageAt(component, 'wiper');
  const low = voltageAt(component, 'a') - mid;
  const high = mid - voltageAt(component, 'b');
  return (
    (low * low) / Math.max(closedResistance, component.value * ratio) +
    (high * high) / Math.max(closedResistance, component.value * (1 - ratio))
  );
}

export function dividerError(component: SchematicComponent): string | null {
  const position = component.wiperPosition ?? 0.5;
  if (position < 0 || position > 1) return 'Положение движка должно быть от 0 до 1.';
  if (component.stateProperties?.['lineSensor'] !== 'digital-v1') return null;
  const value = component.stateProperties['lineThresholdPercent'] ?? 50;
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 99
    ? null
    : 'Порог отражения должен быть целым числом от 1 до 99 %.';
}
