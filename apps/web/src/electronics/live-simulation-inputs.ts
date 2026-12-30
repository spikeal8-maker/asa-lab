import { photoresistorIllumination } from '@asa-lab/electronics/rendering';
import type { ElectronicsTimedInputEvent } from '@asa-lab/electronics/engine';
import type { ProductionStateValue, SchematicDocument } from '../api';

const TIMED_STATE_PROPERTIES = [
  'temperatureCelsius',
  'moisturePercent',
  'motionDetected',
  'distanceMeters',
] as const;
const TIMED_CONTROL_PROPERTIES: Readonly<Record<string, readonly string[]>> = {
  'dc-motor': ['outputLoadTorqueNewtonMeter', 'shaftLocked'],
  gearmotor: ['outputLoadTorqueNewtonMeter', 'shaftLocked'],
  'ultrasonic-hc-sr04': ['echoAvailable'],
  'regulated-power-supply': ['voltageSetpointVolt', 'currentLimitAmp', 'outputEnabled'],
  'signal-generator': ['waveform', 'frequencyHz', 'amplitudeVpp', 'dcOffsetVolt', 'outputEnabled'],
  oscilloscope: ['voltsPerDivision', 'timePerDivisionMs', 'triggerLevelVolt', 'displayEnabled'],
  multimeter: ['measurementMode'],
};
const DISPLAY_ONLY_PROPERTIES: Readonly<Record<string, readonly string[]>> = {
  multimeter: ['meterRange'],
  'arduino-uno': ['arduinoSerialOpen'],
};
const ARDUINO_SOURCE_PROPERTY = 'arduinoSource' as const;

function stripTimedRuntimeInputs(document: SchematicDocument): unknown {
  const withoutViewport = { ...document } as Partial<SchematicDocument>;
  delete withoutViewport.viewport;
  delete withoutViewport.annotations;
  if (withoutViewport.schemaVersion === 5) withoutViewport.schemaVersion = 4;
  return {
    ...withoutViewport,
    simulation: { ...document.simulation, running: false },
    components: document.components.map((component) => {
      const clone = { ...component } as typeof component & {
        state?: boolean;
        wiperPosition?: number;
        stateProperties?: Readonly<Record<string, ProductionStateValue>>;
      };
      delete clone.state;
      delete clone.wiperPosition;
      if (clone.stateProperties) {
        const stateProperties = { ...clone.stateProperties };
        for (const property of TIMED_STATE_PROPERTIES) delete stateProperties[property];
        if (component.kind === 'photoresistor') delete stateProperties.illumination;
        for (const property of TIMED_CONTROL_PROPERTIES[component.componentTypeId ?? ''] ?? [])
          delete stateProperties[property];
        const displayType =
          component.variantId === 'arduino-uno' ? 'arduino-uno' : (component.componentTypeId ?? '');
        for (const property of DISPLAY_ONLY_PROPERTIES[displayType] ?? [])
          delete stateProperties[property];
        delete stateProperties[ARDUINO_SOURCE_PROPERTY];
        if (Object.keys(stateProperties).length > 0) clone.stateProperties = stateProperties;
        else delete clone.stateProperties;
      }
      // Explicit finite U owns PSU voltage; its equal numeric value is only
      // the persisted alias. Keep legacy fallback and inconsistent aliases
      // structural, and never normalize values belonging to another device.
      const voltage = component.stateProperties?.voltageSetpointVolt;
      return component.componentTypeId === 'regulated-power-supply' &&
        typeof voltage === 'number' &&
        Number.isFinite(voltage) &&
        component.value === voltage
        ? { ...clone, value: 'regulated-power-supply-voltage-alias' }
        : clone;
    }),
  };
}

// A live edit shares topology, wires and untouched parts with the current
// project. Serialize only the changed branches in that case. Preserve the
// original comparison for replaced documents and structural edits.
export function sameCanonicalStructure(left: SchematicDocument, right: SchematicDocument): boolean {
  if (left === right) return true;
  const keys = Object.keys(left) as (keyof SchematicDocument)[];
  const nextKeys = Object.keys(right);
  if (
    left.components.length === right.components.length &&
    keys.length === nextKeys.length &&
    keys.every(
      (k, i) =>
        k === nextKeys[i] && (k === 'simulation' || k === 'components' || left[k] === right[k]),
    )
  ) {
    const changed = left.components.flatMap((part, i) => (part === right.components[i] ? [] : [i]));
    const inputs = (d: SchematicDocument) =>
      stripTimedRuntimeInputs({
        schemaVersion: d.schemaVersion,
        simulation: d.simulation,
        components: changed.map((i) => d.components[i]!),
        connections: [],
        viewport: d.viewport,
      });
    return JSON.stringify(inputs(left)) === JSON.stringify(inputs(right));
  }
  return (
    JSON.stringify(stripTimedRuntimeInputs(left)) === JSON.stringify(stripTimedRuntimeInputs(right))
  );
}

export function sameArduinoSources(
  left: SchematicDocument | null,
  right: SchematicDocument,
): boolean {
  if (left === right) return true;
  return (
    left !== null &&
    left.components.length === right.components.length &&
    right.components.every(
      (component, index) =>
        component.id === left.components[index]?.id &&
        component.stateProperties?.[ARDUINO_SOURCE_PROPERTY] ===
          left.components[index]?.stateProperties?.[ARDUINO_SOURCE_PROPERTY],
    )
  );
}

export function withEditorArduinoSources(
  canonical: SchematicDocument,
  editor: SchematicDocument,
): SchematicDocument {
  if (sameArduinoSources(canonical, editor)) return canonical;
  const editorById = new Map(editor.components.map((component) => [component.id, component]));
  return {
    ...canonical,
    components: canonical.components.map((component) => {
      const edited = editorById.get(component.id);
      if (!edited) return component;
      const previousSource = component.stateProperties?.[ARDUINO_SOURCE_PROPERTY];
      const nextSource = edited.stateProperties?.[ARDUINO_SOURCE_PROPERTY];
      if (previousSource === nextSource) return component;
      const stateProperties = { ...component.stateProperties };
      if (typeof nextSource === 'string') stateProperties[ARDUINO_SOURCE_PROPERTY] = nextSource;
      else delete stateProperties[ARDUINO_SOURCE_PROPERTY];
      return { ...component, stateProperties };
    }),
  };
}

export function timedRuntimeEvents(
  previous: SchematicDocument,
  next: SchematicDocument,
  atMicroseconds: number,
): ElectronicsTimedInputEvent[] {
  if (previous === next) return [];
  const previousById = new Map(previous.components.map((component) => [component.id, component]));
  const events: ElectronicsTimedInputEvent[] = [];
  for (const component of next.components) {
    const before = previousById.get(component.id);
    if (!before) continue;
    if (component.state !== before.state && typeof component.state === 'boolean') {
      events.push({
        atMicroseconds,
        targetId: component.id,
        operation: 'state',
        payload: component.state,
      });
    }
    if (
      component.wiperPosition !== before.wiperPosition &&
      typeof component.wiperPosition === 'number' &&
      Number.isFinite(component.wiperPosition)
    ) {
      events.push({
        atMicroseconds,
        targetId: component.id,
        operation: 'wiperPosition',
        payload: component.wiperPosition,
      });
    }
    if (component.kind === 'photoresistor') {
      const illumination = photoresistorIllumination(component);
      if (illumination !== photoresistorIllumination(before)) {
        events.push({
          atMicroseconds,
          targetId: component.id,
          operation: 'illumination',
          payload: illumination,
        });
      }
    }
    for (const property of TIMED_STATE_PROPERTIES) {
      const value = component.stateProperties?.[property];
      if (
        value !== before.stateProperties?.[property] &&
        (property === 'motionDetected'
          ? typeof value === 'boolean'
          : typeof value === 'number' && Number.isFinite(value))
      ) {
        events.push({
          atMicroseconds,
          targetId: component.id,
          operation: property,
          payload: value,
        });
      }
    }
    for (const property of TIMED_CONTROL_PROPERTIES[component.componentTypeId ?? ''] ?? []) {
      // Materializing or removing an implicit default must preserve the trace.
      const fallback =
        property === 'echoAvailable'
          ? true
          : property === 'shaftLocked'
            ? false
            : property === 'outputLoadTorqueNewtonMeter'
              ? 0
              : undefined;
      const value = component.stateProperties?.[property] ?? fallback;
      const previousValue = before.stateProperties?.[property] ?? fallback;
      if (
        value !== previousValue &&
        (typeof value === 'boolean' ||
          typeof value === 'string' ||
          (typeof value === 'number' && Number.isFinite(value)))
      ) {
        events.push({
          atMicroseconds,
          targetId: component.id,
          operation: property,
          payload: value,
        });
      }
    }
  }
  return events;
}
