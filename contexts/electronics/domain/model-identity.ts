import type { ComponentKind, ProductionStateValue, SchematicComponent } from './document.js';
import { captureDeviceModelDefinition } from './models/device-model.js';

export type ElectricalModelId =
  | 'ideal-dc-source'
  | 'regulated-dc-supply'
  | 'function-generator'
  | 'oscilloscope'
  | 'resistor'
  | 'ordinary-led'
  | 'rgb-led'
  | 'seven-segment'
  | 'momentary-button'
  | 'spdt-switch'
  | 'spst-switch'
  | 'potentiometer'
  | 'capacitor'
  | 'photoresistor'
  | 'analog-temperature-sensor'
  | 'resistive-soil-sensor'
  | 'pir-motion-sensor'
  | 'hc-sr04-distance-sensor'
  | 'ping-ultrasonic-distance-sensor'
  | 'servo-motor-signal'
  | 'piezo-transducer'
  | 'diode'
  | 'npn-transistor'
  | 'pnp-transistor'
  | 'n-channel-fet'
  | 'incandescent-lamp'
  | 'dc-motor'
  | 'l298n-dual-hbridge'
  | 'digital-multimeter'
  | 'breadboard-connectivity'
  | 'arduino-uno'
  | 'ideal-wire'
  | 'unsupported';

export interface ElectricalModelIdentity {
  readonly electricalModelId: ElectricalModelId | string;
  readonly electricalModelVersion: number;
  readonly modelProfileId: string;
  readonly modelProfileVersion: number;
}

export interface ElectricalModelRegistryEntry extends ElectricalModelIdentity {
  readonly componentTypeId: string;
}

export const ELECTRICAL_MODEL_REGISTRY_VERSION = 1;

const KNOWN_MODEL_IDS: ReadonlySet<string> = new Set<ElectricalModelId>([
  'ideal-dc-source',
  'regulated-dc-supply',
  'function-generator',
  'oscilloscope',
  'resistor',
  'ordinary-led',
  'rgb-led',
  'seven-segment',
  'momentary-button',
  'spdt-switch',
  'spst-switch',
  'potentiometer',
  'capacitor',
  'photoresistor',
  'analog-temperature-sensor',
  'resistive-soil-sensor',
  'pir-motion-sensor',
  'hc-sr04-distance-sensor',
  'ping-ultrasonic-distance-sensor',
  'servo-motor-signal',
  'piezo-transducer',
  'diode',
  'npn-transistor',
  'pnp-transistor',
  'n-channel-fet',
  'incandescent-lamp',
  'dc-motor',
  'l298n-dual-hbridge',
  'digital-multimeter',
  'breadboard-connectivity',
  'arduino-uno',
  'ideal-wire',
  'unsupported',
]);

const EXACT_IDENTITIES: Readonly<Record<string, ElectricalModelIdentity>> = {
  'soil-moisture-sensor': identity('resistive-soil-sensor', 'asa-resistive-soil-divider'),
  'pir-sensor': identity('pir-motion-sensor', 'pir-digital-motion-v1'),
  'temperature-sensor': identity('analog-temperature-sensor', 'tmp36-to92-dc'),
  // The coverage generator reads exact identity tuples from a single source line.
  // prettier-ignore
  'ultrasonic-sensor': identity('ping-ultrasonic-distance-sensor', 'ping-3pin-canonical-echo-v1', 2),
  'ultrasonic-hc-sr04': identity('hc-sr04-distance-sensor', 'hc-sr04-canonical-echo-v1', 3),
  'servo-motor': identity('servo-motor-signal', 'servo-pulse-angle-v1'),
  'arduino-uno': identity('arduino-uno', 'arduino-uno-r3'),
  'resistor-axial': identity('resistor', 'axial-resistor'),
  'led-5mm': identity('ordinary-led', 'generic-red-led'),
  'rgb-led': identity('rgb-led', 'four-pin-rgb-led-independent-junctions', 2),
  'seven-segment-display': identity('seven-segment', 'single-digit-seven-segment-10pin', 2),
  'button-tactile-6mm': identity('momentary-button', 'tactile-button-6mm'),
  'switch-spdt': identity('spdt-switch', 'slide-switch-spdt'),
  'switch-spst': identity('spst-switch', 'slide-switch-spst'),
  potentiometer: identity('potentiometer', 'generic-potentiometer'),
  'electrolytic-capacitor': identity('capacitor', 'generic-electrolytic-capacitor'),
  photoresistor: identity('photoresistor', 'generic-photoresistor', 2),
  'piezo-passive-buzzer': identity('piezo-transducer', 'piezo-enclosed-audio', 2),
  'piezo-disc': identity('piezo-transducer', 'piezo-disc-audio', 2),
  'diode-do35': identity('diode', 'generic-signal-diode-do35'),
  'diode-do41': identity('diode', 'generic-rectifier-diode-do41'),
  'transistor-npn': identity('npn-transistor', 'generic-npn-to92'),
  'transistor-pnp': identity('pnp-transistor', 'generic-pnp-to92'),
  'transistor-fet': identity('n-channel-fet', 'generic-n-channel-fet-to92'),
  'incandescent-lamp': identity('incandescent-lamp', 't1-bipin-6v-incandescent', 2),
  'dc-motor': identity('dc-motor', 'pololu-1117-130-6v'),
  gearmotor: identity('dc-motor', 'adafruit-3777-tt-48to1'),
  'l298n-motor-driver': identity('l298n-dual-hbridge', 'l298n-red-43mm-v1'),
  'vibration-motor': identity('dc-motor', 'precision-microdrives-310-101-3v'),
  multimeter: identity('digital-multimeter', 'asa-two-terminal-dmm', 3),
  'breadboard-small': identity('breadboard-connectivity', 'breadboard-small'),
  'breadboard-medium': identity('breadboard-connectivity', 'breadboard-medium'),
  'breadboard-large': identity('breadboard-connectivity', 'breadboard-large'),
  'battery-3v': identity('ideal-dc-source', 'generic-battery-3v'),
  'battery-9v': identity('ideal-dc-source', 'generic-battery-9v'),
  'battery-holder-aa-1': identity('ideal-dc-source', 'generic-battery-pack-aa-1'),
  'battery-holder-aa-2': identity('ideal-dc-source', 'generic-battery-pack-aa-2'),
  'battery-holder-aa-3': identity('ideal-dc-source', 'generic-battery-pack-aa-3'),
  'battery-holder-aa-4': identity('ideal-dc-source', 'generic-battery-pack-aa-4'),
  'battery-holder-aa-6': identity('ideal-dc-source', 'generic-battery-pack-aa-6'),
  'battery-holder-aa-8': identity('ideal-dc-source', 'generic-battery-pack-aa-8'),
  'regulated-power-supply': identity('regulated-dc-supply', 'asa-bench-supply-30v-5a'),
  'signal-generator': identity('function-generator', 'asa-function-generator-1mhz'),
  oscilloscope: identity('oscilloscope', 'asa-two-terminal-oscilloscope'),
};

// Capture before callers can acquire the shared definition through the public registry.
export const passiveScanIdentitiesAreOriginal = captureDeviceModelDefinition([
  EXACT_IDENTITIES['transistor-npn'],
  EXACT_IDENTITIES['potentiometer'],
  EXACT_IDENTITIES['button-tactile-6mm'],
  EXACT_IDENTITIES['breadboard-small'],
  EXACT_IDENTITIES['breadboard-medium'],
  EXACT_IDENTITIES['breadboard-large'],
]);

export const breadboardLoadIdentitiesAreOriginal = captureDeviceModelDefinition([
  EXACT_IDENTITIES['incandescent-lamp'],
  ...Object.entries(EXACT_IDENTITIES)
    .filter(([type]) => type.startsWith('battery-'))
    .map(([, identity]) => identity),
]);

export const peripheralIdentitiesAreOriginal = captureDeviceModelDefinition([
  EXACT_IDENTITIES['l298n-motor-driver'],
  EXACT_IDENTITIES['dc-motor'],
  EXACT_IDENTITIES.gearmotor,
  EXACT_IDENTITIES['vibration-motor'],
  EXACT_IDENTITIES['ultrasonic-sensor'],
  EXACT_IDENTITIES['ultrasonic-hc-sr04'],
  EXACT_IDENTITIES['piezo-disc'],
  EXACT_IDENTITIES['piezo-passive-buzzer'],
  EXACT_IDENTITIES['servo-motor'],
]);

export const rawDisplayIdentityIsOriginal = captureDeviceModelDefinition([
  EXACT_IDENTITIES['seven-segment-display'],
]);

const strictIdentityDefinitionsAreOriginal = captureDeviceModelDefinition([
  EXACT_IDENTITIES['arduino-uno'],
  EXACT_IDENTITIES['resistor-axial'],
  EXACT_IDENTITIES['led-5mm'],
]);

/** Package-internal origin of the three shared identities used by the strict route. */
export function strictElectricalIdentitiesHaveOriginalDefinition(): boolean {
  return strictIdentityDefinitionsAreOriginal();
}

function identity(
  electricalModelId: ElectricalModelId,
  modelProfileId: string,
  modelProfileVersion = 1,
): ElectricalModelIdentity {
  return {
    electricalModelId,
    electricalModelVersion: 1,
    modelProfileId,
    modelProfileVersion,
  };
}

function legacyIdentity(
  kind: ComponentKind,
  stateProperties?: Readonly<Record<string, ProductionStateValue>>,
): ElectricalModelIdentity {
  if (kind === 'transistor') {
    const transistorType = stateProperties?.['transistorType'];
    if (transistorType === 'pnp') return identity('pnp-transistor', 'legacy-pnp-transistor');
    if (transistorType === 'fet') return identity('n-channel-fet', 'legacy-n-channel-fet');
    return identity('npn-transistor', 'legacy-npn-transistor');
  }
  const byKind: Readonly<Record<ComponentKind, ElectricalModelId>> = {
    source: 'ideal-dc-source',
    resistor: 'resistor',
    led: 'ordinary-led',
    'rgb-led': 'rgb-led',
    'seven-segment': 'seven-segment',
    button: 'momentary-button',
    switch: 'spdt-switch',
    potentiometer: 'potentiometer',
    photoresistor: 'photoresistor',
    piezo: 'piezo-transducer',
    diode: 'diode',
    transistor: 'npn-transistor',
    lamp: 'incandescent-lamp',
    breadboard: 'breadboard-connectivity',
    visual: 'unsupported',
    wire: 'ideal-wire',
  };
  return identity(byKind[kind], `legacy-${kind}`);
}

export function resolveElectricalModelIdentity(input: {
  readonly componentTypeId?: string;
  readonly kind: ComponentKind;
  readonly stateProperties?: Readonly<Record<string, ProductionStateValue>>;
}): ElectricalModelIdentity {
  if (input.componentTypeId) {
    // Both assemblies use the two-terminal gearmotor footprint. Only an
    // explicit N20 winding selection can select its electrical identity.
    if (
      input.componentTypeId === 'gearmotor' &&
      input.stateProperties?.['motorAssemblyProfileId'] === 'sparkfun-12125-n20-100to1'
    )
      return identity('dc-motor', 'sparkfun-12125-n20-100to1');
    const exact = EXACT_IDENTITIES[input.componentTypeId];
    if (exact) return exact;
    return identity('unsupported', `unsupported-${input.componentTypeId}`);
  }
  return legacyIdentity(input.kind, input.stateProperties);
}

export function electricalModelIdentityForComponent(
  component: SchematicComponent,
): ElectricalModelIdentity {
  if (
    component.electricalModelId &&
    component.electricalModelVersion &&
    component.modelProfileId &&
    component.modelProfileVersion
  ) {
    // Schema v4 documents saved before these models existed contain exact
    // placeholder identities. Upgrade only those known placeholders;
    // unknown/future identities must remain fail-closed.
    if (
      [
        'temperature-sensor',
        'soil-moisture-sensor',
        'pir-sensor',
        'ultrasonic-sensor',
        'ultrasonic-hc-sr04',
        'servo-motor',
      ].includes(component.componentTypeId ?? '') &&
      component.electricalModelId === 'unsupported' &&
      component.electricalModelVersion === 1 &&
      component.modelProfileId === `unsupported-${component.componentTypeId}` &&
      component.modelProfileVersion === 1
    )
      return resolveElectricalModelIdentity(component);
    // Known saved documents restart under the rail-connected output profile.
    // Opaque continuations are separately rejected by registry/state guards.
    if (
      component.electricalModelVersion === 1 &&
      ((component.componentTypeId === 'ultrasonic-hc-sr04' &&
        component.electricalModelId === 'hc-sr04-distance-sensor' &&
        component.modelProfileId === 'hc-sr04-canonical-echo-v1' &&
        [1, 2].includes(component.modelProfileVersion)) ||
        (component.componentTypeId === 'ultrasonic-sensor' &&
          component.electricalModelId === 'ping-ultrasonic-distance-sensor' &&
          component.modelProfileId === 'ping-3pin-canonical-echo-v1' &&
          component.modelProfileVersion === 1))
    )
      return resolveElectricalModelIdentity(component);
    if (
      (component.componentTypeId === 'piezo-passive-buzzer' ||
        component.componentTypeId === 'piezo-disc') &&
      component.electricalModelId === 'passive-piezo' &&
      component.electricalModelVersion === 1 &&
      (component.modelProfileId === 'passive-piezo-enclosed' ||
        component.modelProfileId === 'passive-piezo-disc') &&
      component.modelProfileVersion === 1
    ) {
      return resolveElectricalModelIdentity(component);
    }
    if (
      component.componentTypeId === 'dc-motor' &&
      (component.electricalModelId === 'unsupported' ||
        (component.electricalModelId === 'dc-motor' &&
          component.modelProfileId === 'generic-dc-motor-static')) &&
      component.electricalModelVersion === 1 &&
      (component.modelProfileId === 'unsupported-dc-motor' ||
        component.modelProfileId === 'generic-dc-motor-static') &&
      component.modelProfileVersion === 1
    ) {
      return resolveElectricalModelIdentity(component);
    }
    if (
      component.componentTypeId === 'gearmotor' &&
      component.electricalModelId === 'unsupported' &&
      component.electricalModelVersion === 1 &&
      component.modelProfileId === 'unsupported-gearmotor' &&
      component.modelProfileVersion === 1
    ) {
      return resolveElectricalModelIdentity(component);
    }
    if (
      component.componentTypeId === 'vibration-motor' &&
      component.electricalModelId === 'unsupported' &&
      component.electricalModelVersion === 1 &&
      component.modelProfileId === 'unsupported-vibration-motor' &&
      component.modelProfileVersion === 1
    ) {
      return resolveElectricalModelIdentity(component);
    }
    if (
      component.componentTypeId === 'electrolytic-capacitor' &&
      component.electricalModelId === 'unsupported' &&
      component.electricalModelVersion === 1 &&
      component.modelProfileId === 'unsupported-electrolytic-capacitor' &&
      component.modelProfileVersion === 1
    ) {
      return resolveElectricalModelIdentity(component);
    }
    if (
      component.componentTypeId === 'photoresistor' &&
      component.electricalModelId === 'photoresistor' &&
      component.electricalModelVersion === 1 &&
      component.modelProfileId === 'generic-photoresistor' &&
      component.modelProfileVersion === 1
    ) {
      return resolveElectricalModelIdentity(component);
    }
    if (
      component.componentTypeId === 'incandescent-lamp' &&
      component.electricalModelId === 'incandescent-lamp' &&
      component.electricalModelVersion === 1 &&
      component.modelProfileId === 'generic-incandescent-lamp' &&
      component.modelProfileVersion === 1
    ) {
      return resolveElectricalModelIdentity(component);
    }
    if (
      component.componentTypeId === 'rgb-led' &&
      component.electricalModelVersion === 1 &&
      component.modelProfileVersion === 1 &&
      ((component.electricalModelId === 'rgb-led' &&
        component.modelProfileId === 'generic-rgb-led') ||
        (component.electricalModelId === 'unsupported' &&
          component.modelProfileId === 'unsupported-rgb-led'))
    ) {
      return resolveElectricalModelIdentity(component);
    }
    if (
      component.componentTypeId === 'seven-segment-display' &&
      component.electricalModelVersion === 1 &&
      component.modelProfileVersion === 1 &&
      ((component.electricalModelId === 'seven-segment' &&
        component.modelProfileId === 'generic-seven-segment') ||
        (component.electricalModelId === 'unsupported' &&
          component.modelProfileId === 'unsupported-seven-segment-display'))
    ) {
      return resolveElectricalModelIdentity(component);
    }
    if (
      component.componentTypeId === 'multimeter' &&
      component.electricalModelVersion === 1 &&
      ((component.electricalModelId === 'unsupported' &&
        component.modelProfileId === 'unsupported-multimeter' &&
        component.modelProfileVersion === 1) ||
        (component.electricalModelId === 'dc-voltmeter' &&
          component.modelProfileId === 'asa-two-terminal-dmm-dc-voltage' &&
          component.modelProfileVersion === 1))
    ) {
      return resolveElectricalModelIdentity(component);
    }
    if (
      (component.componentTypeId === 'signal-generator' ||
        component.componentTypeId === 'oscilloscope') &&
      component.electricalModelId === 'unsupported' &&
      component.electricalModelVersion === 1 &&
      component.modelProfileId === `unsupported-${component.componentTypeId}` &&
      component.modelProfileVersion === 1
    ) {
      return resolveElectricalModelIdentity(component);
    }
    if (
      component.componentTypeId === 'regulated-power-supply' &&
      component.electricalModelVersion === 1 &&
      component.electricalModelId === 'ideal-dc-source' &&
      component.modelProfileId === 'generic-regulated-power-supply' &&
      component.modelProfileVersion === 1
    ) {
      return resolveElectricalModelIdentity(component);
    }
    if (
      component.componentTypeId === 'multimeter' &&
      component.electricalModelId === 'digital-multimeter' &&
      component.electricalModelVersion === 1 &&
      component.modelProfileId === 'asa-two-terminal-dmm' &&
      component.modelProfileVersion === 2
    ) {
      return resolveElectricalModelIdentity(component);
    }
    return {
      electricalModelId: component.electricalModelId,
      electricalModelVersion: component.electricalModelVersion,
      modelProfileId: component.modelProfileId,
      modelProfileVersion: component.modelProfileVersion,
    };
  }
  return resolveElectricalModelIdentity(component);
}

export function isKnownElectricalModelId(value: string): value is ElectricalModelId {
  return KNOWN_MODEL_IDS.has(value);
}

export function componentModelIdentityIsInstalled(component: SchematicComponent): boolean {
  const actual = electricalModelIdentityForComponent(component);
  const installed = resolveElectricalModelIdentity(component);
  return (
    isKnownElectricalModelId(actual.electricalModelId) &&
    actual.electricalModelId !== 'unsupported' &&
    actual.electricalModelId === installed.electricalModelId &&
    actual.electricalModelVersion === installed.electricalModelVersion &&
    actual.modelProfileId === installed.modelProfileId &&
    actual.modelProfileVersion === installed.modelProfileVersion
  );
}

function ordinalCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function electricalModelRegistryEntries(): readonly ElectricalModelRegistryEntry[] {
  return Object.entries(EXACT_IDENTITIES)
    .sort(([left], [right]) => ordinalCompare(left, right))
    .map(([componentTypeId, model]) => ({ componentTypeId, ...model }));
}

export function canonicalElectricalModelRegistry(): string {
  return JSON.stringify({
    registryVersion: ELECTRICAL_MODEL_REGISTRY_VERSION,
    entries: electricalModelRegistryEntries(),
  });
}
