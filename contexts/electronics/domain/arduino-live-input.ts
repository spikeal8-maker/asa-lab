import type { ElectronicsDocument, SchematicComponent } from './document.js';
import { isArduinoUno } from './arduino-model.js';
import { ARDUINO_SERIAL_RX_INGRESS_TEXT_LIMIT } from './arduino-serial-runtime.js';
import { integerTime } from './arduino-clock-physics.js';
import { REGULATED_POWER_SUPPLY_PROFILE } from './models/regulated-power-supply-model.js';
import {
  SIGNAL_GENERATOR_MAX_AMPLITUDE_VPP,
  SIGNAL_GENERATOR_MAX_FREQUENCY_HZ,
  SIGNAL_GENERATOR_MAX_OFFSET_VOLT,
  SIGNAL_GENERATOR_MIN_FREQUENCY_HZ,
  SIGNAL_GENERATOR_MIN_OFFSET_VOLT,
} from './models/signal-generator-model.js';

const MAX_PENDING_INPUTS = 1024;
// Space for the committed levels of up to 300 components (at most five
// independent controls each) and the engine's recent history. Bound the
// entire array even when a caller supplies a corrupt continuation cursor.
const MAX_INPUTS_WITH_CHECKPOINT = 2048 + MAX_PENDING_INPUTS;

export interface ArduinoCircuitInputEvent {
  readonly atMicroseconds: number;
  readonly componentId: string;
  readonly property:
    | 'state'
    | 'wiperPosition'
    | 'illumination'
    | 'temperatureCelsius'
    | 'moisturePercent'
    | 'motionDetected'
    | 'distanceMeters'
    | 'echoAvailable'
    | 'serialRx'
    | 'voltageSetpointVolt'
    | 'currentLimitAmp'
    | 'outputEnabled'
    | 'waveform'
    | 'frequencyHz'
    | 'amplitudeVpp'
    | 'dcOffsetVolt'
    | 'voltsPerDivision'
    | 'timePerDivisionMs'
    | 'triggerLevelVolt'
    | 'displayEnabled'
    | 'measurementMode'
    | 'outputLoadTorqueNewtonMeter'
    | 'shaftLocked';
  readonly value: boolean | number | string;
}

export function validInputs(
  document: ElectronicsDocument,
  inputs: readonly ArduinoCircuitInputEvent[],
  committed: number,
): boolean {
  return (
    Array.isArray(inputs) &&
    inputs.length <= MAX_INPUTS_WITH_CHECKPOINT &&
    inputs.length - committed <= MAX_PENDING_INPUTS &&
    inputs.every((event, index) => {
      if (
        !event ||
        !integerTime(event.atMicroseconds) ||
        (index > 0 && event.atMicroseconds < inputs[index - 1]!.atMicroseconds)
      )
        return false;
      const component = document.components.find((entry) => entry.id === event.componentId);
      return component !== undefined && validInputValue(component, event);
    })
  );
}

export function validInputValue(
  component: SchematicComponent,
  event: ArduinoCircuitInputEvent,
): boolean {
  return (
    (event.property === 'state' &&
      ['button', 'switch'].includes(component.kind) &&
      typeof event.value === 'boolean') ||
    (event.property === 'wiperPosition' &&
      component.kind === 'potentiometer' &&
      typeof event.value === 'number' &&
      Number.isFinite(event.value) &&
      event.value >= 0 &&
      event.value <= 1) ||
    (event.property === 'illumination' &&
      component.kind === 'photoresistor' &&
      typeof event.value === 'number' &&
      Number.isFinite(event.value) &&
      event.value >= 0 &&
      event.value <= 1) ||
    (event.property === 'moisturePercent' &&
      component.componentTypeId === 'soil-moisture-sensor' &&
      typeof event.value === 'number' &&
      Number.isFinite(event.value) &&
      event.value >= 0 &&
      event.value <= 100) ||
    (event.property === 'temperatureCelsius' &&
      component.componentTypeId === 'temperature-sensor' &&
      typeof event.value === 'number' &&
      Number.isFinite(event.value) &&
      event.value >= -40 &&
      event.value <= 125) ||
    (event.property === 'motionDetected' &&
      component.componentTypeId === 'pir-sensor' &&
      typeof event.value === 'boolean') ||
    (event.property === 'distanceMeters' &&
      (component.componentTypeId === 'ultrasonic-sensor' ||
        component.componentTypeId === 'ultrasonic-hc-sr04') &&
      typeof event.value === 'number' &&
      Number.isFinite(event.value) &&
      event.value >= 0.02 &&
      event.value <= (component.componentTypeId === 'ultrasonic-hc-sr04' ? 4 : 3)) ||
    (event.property === 'echoAvailable' &&
      component.componentTypeId === 'ultrasonic-hc-sr04' &&
      typeof event.value === 'boolean') ||
    (event.property === 'serialRx' &&
      isArduinoUno(component) &&
      typeof event.value === 'string' &&
      event.value.length <= ARDUINO_SERIAL_RX_INGRESS_TEXT_LIMIT) ||
    validLiveControl(component, event)
  );
}

export function validLiveControl(
  component: SchematicComponent,
  event: ArduinoCircuitInputEvent,
): boolean {
  const { property, value } = event;
  if (component.componentTypeId === 'dc-motor' || component.componentTypeId === 'gearmotor') {
    return property === 'shaftLocked'
      ? typeof value === 'boolean'
      : property === 'outputLoadTorqueNewtonMeter' &&
          typeof value === 'number' &&
          Number.isFinite(value) &&
          value >= 0;
  }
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
