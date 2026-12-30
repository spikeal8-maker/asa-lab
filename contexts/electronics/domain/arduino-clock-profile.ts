import { isArduinoUno } from './arduino-model.js';
import type { ElectronicsDocument, SchematicComponent } from './document.js';
import { electricalModelFor } from './model-registry.js';
import { isElectrolyticCapacitor } from './models/capacitor-transient-model.js';

const ELECTROTHERMAL_MODELS = new Set([
  'ordinary-led',
  'rgb-led',
  'seven-segment',
  'diode',
  'npn-transistor',
  'pnp-transistor',
  'n-channel-fet',
  'incandescent-lamp',
  'dc-motor',
  'regulated-dc-supply',
]);

export function usesElectrothermalProfile(document: ElectronicsDocument): boolean {
  if (
    document.components.some((component) =>
      ELECTROTHERMAL_MODELS.has(electricalModelFor(component).id),
    )
  )
    return true;
  // A photoresistor without a source still accepts ambient-light inputs.
  // Select a thermal clock only when its circuit can supply electrical power.
  if (
    document.components.some((component) => component.kind === 'photoresistor') &&
    document.components.some(
      (component) =>
        isArduinoUno(component) ||
        electricalModelFor(component).id === 'ideal-dc-source' ||
        electricalModelFor(component).id === 'function-generator',
    )
  )
    return true;
  // Select the physical profile from the fixed circuit, not the live meter mode.
  // A passive no-source circuit must retain the observable algebraic profile;
  // energized circuits keep the fuse history across A/V/R changes.
  if (
    document.components.some(
      (component) => electricalModelFor(component).id === 'digital-multimeter',
    ) &&
    document.components.some(
      (component) =>
        isElectrolyticCapacitor(component) ||
        isArduinoUno(component) ||
        electricalModelFor(component).id === 'ideal-dc-source' ||
        electricalModelFor(component).id === 'function-generator',
    )
  )
    return true;
  if (document.components.some(isElectrolyticCapacitor)) return false;
  return document.components.some(
    (component) => electricalModelFor(component).id === 'ideal-dc-source',
  );
}

export function clockedComponent(component: SchematicComponent): boolean {
  // A narrow, opt-in electrical profile. Do not silently freeze physical history.
  const model = electricalModelFor(component);
  if (model.id === 'function-generator' || model.id === 'oscilloscope') {
    return (
      model.support !== 'unsupported' &&
      component.pinIds?.includes('signal') === true &&
      component.pinIds?.includes('ground') === true
    );
  }
  return (
    model.support !== 'unsupported' &&
    (ELECTROTHERMAL_MODELS.has(model.id) ||
      [
        'arduino-uno',
        'hc-sr04-distance-sensor',
        'ping-ultrasonic-distance-sensor',
        'servo-motor-signal',
        'resistor',
        'momentary-button',
        'spdt-switch',
        'spst-switch',
        'potentiometer',
        'photoresistor',
        'analog-temperature-sensor',
        'resistive-soil-sensor',
        'pir-motion-sensor',
        'breadboard-connectivity',
        'digital-multimeter',
        'ideal-wire',
        'ideal-dc-source',
        'capacitor',
        'piezo-transducer',
        'l298n-dual-hbridge',
      ].includes(model.id))
  );
}
