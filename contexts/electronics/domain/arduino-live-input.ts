import type { ElectronicsDocument, SchematicComponent } from './document.js';
import type { ArduinoCircuitInputEvent } from './arduino-circuit-scheduler.js';
import { REGULATED_POWER_SUPPLY_PROFILE } from './models/regulated-power-supply-model.js';
import {
  SIGNAL_GENERATOR_MAX_AMPLITUDE_VPP,
  SIGNAL_GENERATOR_MAX_FREQUENCY_HZ,
  SIGNAL_GENERATOR_MAX_OFFSET_VOLT,
  SIGNAL_GENERATOR_MIN_FREQUENCY_HZ,
  SIGNAL_GENERATOR_MIN_OFFSET_VOLT,
} from './models/signal-generator-model.js';

export function validLiveControl(
  component: SchematicComponent,
  event: ArduinoCircuitInputEvent,
): boolean {
  const { property, value } = event;
  if (component.componentTypeId === 'regulated-power-supply') {
    if (property === 'outputEnabled') return typeof value === 'boolean';
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    return property === 'voltageSetpointVolt'
      ? value >= REGULATED_POWER_SUPPLY_PROFILE.voltageMinVolt &&
          value <= REGULATED_POWER_SUPPLY_PROFILE.voltageMaxVolt
      : property === 'currentLimitAmp' &&
          value >= REGULATED_POWER_SUPPLY_PROFILE.currentMinAmp &&
          value <= REGULATED_POWER_SUPPLY_PROFILE.currentMaxAmp;
  }
  if (component.componentTypeId === 'signal-generator') {
    if (property === 'outputEnabled') return typeof value === 'boolean';
    if (property === 'waveform')
      return value === 'sine' || value === 'square' || value === 'triangle';
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    if (property === 'frequencyHz')
      return (
        value >= SIGNAL_GENERATOR_MIN_FREQUENCY_HZ && value <= SIGNAL_GENERATOR_MAX_FREQUENCY_HZ
      );
    if (property === 'amplitudeVpp')
      return value >= 0 && value <= SIGNAL_GENERATOR_MAX_AMPLITUDE_VPP;
    return (
      property === 'dcOffsetVolt' &&
      value >= SIGNAL_GENERATOR_MIN_OFFSET_VOLT &&
      value <= SIGNAL_GENERATOR_MAX_OFFSET_VOLT
    );
  }
  if (component.componentTypeId === 'oscilloscope') {
    if (property === 'displayEnabled') return typeof value === 'boolean';
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    if (property === 'voltsPerDivision') return value > 0 && value <= 100;
    if (property === 'timePerDivisionMs') return value > 0 && value <= 10_000;
    return property === 'triggerLevelVolt' && value >= -100 && value <= 100;
  }
  if (component.componentTypeId === 'multimeter' && property === 'measurementMode') {
    return value === 'dc-voltage' || value === 'dc-current' || value === 'resistance';
  }
  return false;
}

export function sameInput(
  left: ArduinoCircuitInputEvent,
  right: ArduinoCircuitInputEvent,
): boolean {
  return (
    left.atMicroseconds === right.atMicroseconds &&
    left.componentId === right.componentId &&
    left.property === right.property &&
    left.value === right.value
  );
}

export function applyInput(
  document: ElectronicsDocument,
  event: ArduinoCircuitInputEvent,
): ElectronicsDocument {
  if (event.property === 'serialRx') return document;
  return {
    ...document,
    components: document.components.map((component) =>
      component.id === event.componentId
        ? event.property !== 'state' && event.property !== 'wiperPosition'
          ? {
              ...component,
              stateProperties: { ...component.stateProperties, [event.property]: event.value },
            }
          : ({ ...component, [event.property]: event.value } as SchematicComponent)
        : component,
    ),
  };
}
