import { arduinoNumericTypesHaveOriginalDefinition } from './arduino-values.js';
import { strictElectricalIdentitiesHaveOriginalDefinition } from './model-identity.js';
import { ordinaryLedProfilesHaveOriginalDefinition } from './led-model.js';
import { resistorDeviceModelHasOriginalDefinition } from './models/linear-dc-models.js';
import { NPN_DEVICE_MODEL, npnDefinitionsAreOriginal } from './models/npn-dc-model.js';
import { passiveScanIdentitiesAreOriginal } from './model-identity.js';
import { PNP_DEVICE_MODEL } from './models/pnp-dc-model.js';
import { arduinoRuntimeStateMatchesProgram } from './arduino-program-runtime.js';
import { serialDefinitionsAreOriginal } from './arduino-capabilities.js';
import { strictThermalProfilesHaveOriginalDefinition } from './models/thermal-transient-model.js';
import { strictElectricalTerminalsHaveOriginalDefinition } from './model-registry.js';
import { rawDisplayElectricalDefinitionIsOriginal } from './solver.js';
import type { ArduinoCircuitClockState } from './arduino-circuit-scheduler.js';
import type { ElectronicsDocument } from './document.js';
import { arduinoGroundTerminalsHaveOriginalDefinition, arduinoSourceFor } from './arduino-model.js';

// Eligibility is structural. Each step separately checks the original device definitions.
export function ordinaryOwnedGraph(value: unknown, visited = new Set<object>()): boolean {
  if (!value || typeof value !== 'object') return typeof value !== 'function';
  if (visited.has(value)) return true;
  visited.add(value);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null)
    return false;
  return Reflect.ownKeys(value).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    return 'value' in descriptor && ordinaryOwnedGraph(descriptor.value, visited);
  });
}

function ordinaryOwnedSource(source: unknown, displayScan = false): boolean {
  // Conservative syntax exclusion, before compilation/support analysis. These
  // routes can consult mutable public support/peripheral tables. The existing
  // prepared AST later proves every executed expression and command separately.
  if (typeof source !== 'string') return false;
  // Only the private electrical scan checks the live Serial definitions.
  // Keep includes, unknown member calls and peripherals on the generic path.
  if (displayScan && /\bSerial\b/.test(source)) {
    const plain = source.replace(/\bSerial\.(?:begin|print|println|available|read)\s*\(/g, '(');
    return !/[.#]|\bServo\b|->/.test(plain);
  }
  return !/#|\b[A-Za-z_]\w*\s*\.|\bServo\b|->/.test(source);
}

export function strictOwnedDocument(
  document: ElectronicsDocument,
  rawDisplay = false,
  scanned = false,
): boolean {
  if (!Array.isArray(document.components)) return false;
  let boards = 0;
  for (const component of document.components) {
    if (!component || typeof component !== 'object') return false;
    const type = component.componentTypeId;
    if (component.variantId !== undefined && component.variantId !== type) return false;
    if (
      Object.entries(component.stateProperties ?? {}).some(([key, value]) => {
        // Explicit free pins from the block editor are immutable input metadata
        // in the private clone. This exception never admits the MCU fast path.
        if (
          scanned &&
          type === 'arduino-uno' &&
          key === 'arduinoInputPins' &&
          Array.isArray(value)
        ) {
          return (
            value.length > 20 ||
            value.some((pin) => typeof pin !== 'string' || !/^(?:[0-9]|1[0-3]|A[0-5])$/.test(pin))
          );
        }
        return !['string', 'number', 'boolean'].includes(typeof value);
      })
    )
      return false;
    if (type === 'arduino-uno' && component.kind === 'visual') {
      boards++;
      if (!ordinaryOwnedSource(arduinoSourceFor(component), rawDisplay && scanned)) return false;
    } else if (
      rawDisplay &&
      scanned &&
      ((type === 'transistor-npn' &&
        component.kind === 'transistor' &&
        (component.stateProperties?.['transistorType'] ?? 'npn') === 'npn') ||
        (component.kind === 'breadboard' &&
          ['breadboard-small', 'breadboard-medium', 'breadboard-large'].includes(type ?? '')) ||
        (type === 'button-tactile-6mm' && component.kind === 'button') ||
        (type === 'potentiometer' && component.kind === 'potentiometer'))
    ) {
      // Private electrical preparation only. Never admit these to the strict MCU path.
    } else if (
      rawDisplay &&
      type === 'seven-segment-display' &&
      component.kind === 'seven-segment'
    ) {
      // Only a private electrical layout. It cannot grant access to the private runtime.
    } else if (
      (type === 'resistor-axial' || (rawDisplay && type === undefined)) &&
      component.kind === 'resistor'
    ) {
      // Canonical identity validation retains its original position below.
    } else if (type === 'led-5mm' && component.kind === 'led') {
      const colour = component.stateProperties?.['ledColour'];
      if (
        colour !== undefined &&
        !['red', 'orange', 'yellow', 'green', 'blue', 'white'].includes(String(colour))
      )
        return false;
    } else return false;
  }
  return boards === 1;
}

function ordinaryOwnedContinuation(
  previous: ArduinoCircuitClockState | null,
  passiveEdits = false,
  allowSerial = passiveEdits,
): boolean {
  try {
    return (
      previous !== null &&
      Array.isArray(previous.inputs) &&
      (previous.inputs.length === 0 ||
        (passiveEdits &&
          previous.inputs.every(
            (event) =>
              (event.property === 'state' && typeof event.value === 'boolean') ||
              (allowSerial && event.property === 'serialRx' && typeof event.value === 'string') ||
              (event.property === 'wiperPosition' &&
                typeof event.value === 'number' &&
                Number.isFinite(event.value)),
          ))) &&
      [previous.hcSr04, previous.pingUltrasonic, previous.servoMotors].every(
        (entries) => entries === undefined || (Array.isArray(entries) && entries.length === 0),
      ) &&
      Array.isArray(previous.boards) &&
      previous.boards.length === 1 &&
      previous.boards.every((board) => {
        const runtime = board?.runtime;
        return (
          runtime &&
          (board.loadedSource === undefined ||
            board.loadedSource === null ||
            ordinaryOwnedSource(board.loadedSource, allowSerial)) &&
          (allowSerial || !runtime.serial) &&
          !runtime.servo &&
          !runtime.pulseWait &&
          !runtime.ultrasonicAdapter &&
          runtime.tones &&
          Object.keys(runtime.tones).length === 0 &&
          // eventQueue is bounded history of already executed GPIO events, not
          // pending work. The canonical continuation validator checks its full
          // shape and ordering before constructing any owned runtime below.
          Array.isArray(runtime.eventQueue)
        );
      })
    );
  } catch {
    return false;
  }
}

export const originalRuntimeValidator = arduinoRuntimeStateMatchesProgram;

const scanModelsAreOriginal = () =>
  npnDefinitionsAreOriginal() &&
  passiveScanIdentitiesAreOriginal() &&
  serialDefinitionsAreOriginal();

export function usesPassiveScan(document: ElectronicsDocument): boolean {
  return (
    document.components.some((c) => c.kind === 'breadboard') ||
    (document.components.some((c) => c.kind === 'seven-segment') &&
      document.components.some(
        (c) =>
          c.componentTypeId === 'transistor-npn' ||
          c.kind === 'button' ||
          c.kind === 'potentiometer',
      ))
  );
}
export function originalOwnedProducers(): boolean {
  // The two stable module literals must reject strict components before touching
  // their unused methods. Descriptor reads never execute a replacement getter.
  const npn = Object.getOwnPropertyDescriptor(NPN_DEVICE_MODEL, 'id');
  const pnp = Object.getOwnPropertyDescriptor(PNP_DEVICE_MODEL, 'id');
  return (
    npn !== undefined &&
    'value' in npn &&
    npn.value === 'npn-transistor' &&
    pnp !== undefined &&
    'value' in pnp &&
    pnp.value === 'pnp-transistor' &&
    arduinoRuntimeStateMatchesProgram === originalRuntimeValidator &&
    arduinoGroundTerminalsHaveOriginalDefinition() &&
    strictElectricalTerminalsHaveOriginalDefinition() &&
    strictElectricalIdentitiesHaveOriginalDefinition() &&
    strictThermalProfilesHaveOriginalDefinition() &&
    arduinoNumericTypesHaveOriginalDefinition() &&
    resistorDeviceModelHasOriginalDefinition() &&
    ordinaryLedProfilesHaveOriginalDefinition()
  );
}

export function admitClockRequest(
  document: ElectronicsDocument,
  request: {
    readonly inputEvents?: readonly unknown[];
    readonly state?: { readonly continuation: { readonly serializedState: string } | null };
  },
) {
  // Nothing can retain the graph before this decision. Once a generic callback
  // could have seen it, restoration of the public producers cannot promote it.
  let admitted = false;
  let rawDisplay = false;
  let scannedDisplay = false;
  let plainProgram = false;
  try {
    const privateGraph = ordinaryOwnedGraph([document, request]) && originalOwnedProducers();
    // All admission profiles inspect the same private checkpoint. Parsing it
    // once here leaves the engine's independent continuation validation intact.
    const continuation = privateGraph ? request.state?.continuation : null;
    const serialized = continuation?.serializedState;
    const previous =
      privateGraph && typeof serialized === 'string'
        ? (JSON.parse(serialized) as ArduinoCircuitClockState)
        : null;
    const eligible =
      privateGraph &&
      (request.inputEvents === undefined ||
        (Array.isArray(request.inputEvents) && request.inputEvents.length === 0)) &&
      (!continuation || ordinaryOwnedContinuation(previous));
    admitted = eligible && strictOwnedDocument(document);
    rawDisplay =
      eligible &&
      !admitted &&
      document.components.some((component) => component.kind === 'seven-segment') &&
      strictOwnedDocument(document, true) &&
      rawDisplayElectricalDefinitionIsOriginal();
    scannedDisplay =
      privateGraph &&
      !admitted &&
      !rawDisplay &&
      usesPassiveScan(document) &&
      strictOwnedDocument(document, true, true) &&
      (!continuation || ordinaryOwnedContinuation(previous, true)) &&
      scanModelsAreOriginal() &&
      rawDisplayElectricalDefinitionIsOriginal();
    // Serial may reuse its request-local electrical layout. Its mutable
    // peripheral definitions and RX state still require the normal interpreter.
    // A failed edit leaves the previously loaded sketch running. Check
    // both sources and pending input before retaining any scan data.
    plainProgram =
      scannedDisplay &&
      (!continuation || ordinaryOwnedContinuation(previous, true, false)) &&
      (!request.inputEvents ||
        (Array.isArray(request.inputEvents) &&
          !request.inputEvents.some((e) => e?.operation === 'serialRx'))) &&
      document.components.every(
        (c) => c.componentTypeId !== 'arduino-uno' || ordinaryOwnedSource(arduinoSourceFor(c)),
      );
  } catch {
    // Malformed public arguments retain their original validation/exception path.
  }
  const check = () => {
    admitted = admitted && originalOwnedProducers();
    rawDisplay =
      rawDisplay && originalOwnedProducers() && rawDisplayElectricalDefinitionIsOriginal();
    scannedDisplay =
      scannedDisplay &&
      originalOwnedProducers() &&
      scanModelsAreOriginal() &&
      rawDisplayElectricalDefinitionIsOriginal();
    return admitted;
  };
  return {
    check,
    hasPrivateDisplay: () => rawDisplay || scannedDisplay,
    canRetainScan: () => scannedDisplay && plainProgram,
  };
}
