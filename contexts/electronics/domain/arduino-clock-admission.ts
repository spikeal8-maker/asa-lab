import { removeComments } from './arduino-expressions.js';
import { arduinoNumericTypesHaveOriginalDefinition } from './arduino-values.js';
import { ordinaryLedProfilesHaveOriginalDefinition } from './led-model.js';
import {
  batteryModelIsOriginal,
  resistorDeviceModelHasOriginalDefinition,
} from './models/linear-dc-models.js';
import { NPN_DEVICE_MODEL, npnDefinitionsAreOriginal } from './models/npn-dc-model.js';
import {
  peripheralIdentitiesAreOriginal,
  strictElectricalIdentitiesHaveOriginalDefinition,
  breadboardLoadIdentitiesAreOriginal,
  passiveScanIdentitiesAreOriginal,
} from './model-identity.js';
import { PNP_DEVICE_MODEL } from './models/pnp-dc-model.js';
import {
  analyseArduinoProgramSyntax,
  cachedArduinoSyntaxKey,
  arduinoRuntimeStateMatchesProgram,
} from './arduino-program-runtime.js';
import {
  arduinoServoProfileIsOriginal,
  arduinoServoDeclarationNames,
} from './arduino-servo-runtime.js';
import { servoMotorProfileIsOriginal } from './models/servo-runtime.js';
import { motorDriverIsOriginal } from './models/l298n-dc-model.js';
import {
  BRUSHED_MOTOR_ASSEMBLY_PROFILES,
  BRUSHED_MOTOR_PROFILE_SOURCES,
  DEFAULT_BRUSHED_MOTOR_PROFILE_IDS,
} from './models/motor-assembly-registry.js';
import { captureDeviceModelDefinition } from './models/device-model.js';
import { piezoProfilesAreOriginal } from './models/piezo-audio-model.js';
import {
  analyseArduinoSourceSupport,
  originalTextCommandTable,
  serialDefinitionsAreOriginal,
} from './arduino-capabilities.js';
import {
  batteryCase,
  breadboardThermalProfilesAreOriginal,
  strictThermalProfilesHaveOriginalDefinition,
} from './models/thermal-transient-model.js';
import {
  electricalModelFor,
  peripheralTerminalsAreOriginal,
  breadboardLoadTerminalsAreOriginal,
  strictElectricalTerminalsHaveOriginalDefinition,
} from './model-registry.js';
import { type prepareCircuitSolve, rawDisplayElectricalDefinitionIsOriginal } from './solver.js';
import type { ArduinoCircuitClockState } from './arduino-circuit-scheduler.js';
import type { ElectronicsDocument } from './document.js';
import {
  isArduinoUno,
  arduinoGroundTerminalsHaveOriginalDefinition,
  arduinoSourceFor,
} from './arduino-model.js';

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

// The public clock and the worker must select exactly the same physics.
export function arduinoPhysicsProfiles(document: ElectronicsDocument) {
  const eventPhysics =
    document.components.filter(isArduinoUno).length === 1 &&
    document.components.every((component) => {
      const model = electricalModelFor(component);
      return (
        model.support === 'supported' &&
        model.version === 1 &&
        model.profileVersion === 1 &&
        ((model.id === 'arduino-uno' &&
          model.profileId === 'arduino-uno-r3' &&
          isArduinoUno(component)) ||
          (model.id === 'resistor' &&
            model.profileId === 'axial-resistor' &&
            component.kind === 'resistor') ||
          (model.id === 'ordinary-led' &&
            model.profileId === 'generic-red-led' &&
            component.kind === 'led'))
      );
    });
  // Keep the legacy 1 ms physical history for an interactive LED circuit. A
  // sleeping MCU does not consume an electrical observation between input edges.
  const sleepingButtonPhysics =
    !eventPhysics &&
    document.components.filter(isArduinoUno).length === 1 &&
    document.components.every((component) => {
      const model = electricalModelFor(component);
      return (
        model.support === 'supported' &&
        model.version === 1 &&
        model.profileVersion === 1 &&
        ((model.id === 'arduino-uno' &&
          model.profileId === 'arduino-uno-r3' &&
          isArduinoUno(component)) ||
          (model.id === 'resistor' &&
            model.profileId === 'axial-resistor' &&
            component.kind === 'resistor') ||
          (model.id === 'ordinary-led' &&
            model.profileId === 'generic-red-led' &&
            component.kind === 'led') ||
          (model.id === 'momentary-button' &&
            model.profileId === 'tactile-button-6mm' &&
            component.kind === 'button'))
      );
    });
  return { eventPhysics, sleepingButtonPhysics };
}

// Reuse the solver's immutable, document-bound routing only inside a private
// physical interval. A conductor has no branch current. All node voltages,
// terminal currents of the loads, and power checks remain in the result.
export function internalBreadboardSolve(
  solve: ReturnType<typeof prepareCircuitSolve>,
): ReturnType<typeof prepareCircuitSolve> {
  let internal: ReturnType<typeof solve>;
  return (source) => {
    const prepared = solve(source);
    if (!prepared) return undefined;
    return (internal ??= {
      ...prepared,
      // Never let an internal point with omitted hole labels satisfy a public
      // endpoint, even if the same GPIO and transistor states recur there.
      scanPoints: prepared.scanPoints ? new Map() : undefined,
      observationRouting: {
        ...prepared.observationRouting,
        components: prepared.observationRouting.components.map((entry) =>
          entry.component.kind === 'breadboard' ? { ...entry, terminals: [], nodes: [] } : entry,
        ),
      },
    });
  };
}

// Only private battery circuits with no controller, moving contacts or external
// inputs. Sharing wiring within one request grants no MCU or cross-request reuse.
function standaloneBreadboard(document: ElectronicsDocument): boolean {
  let hasBoard = false;
  let hasSource = false;
  for (const c of document.components) {
    const type = c.componentTypeId;
    if (!type || (c.variantId !== undefined && c.variantId !== type)) return false;
    if (
      Object.values(c.stateProperties ?? {}).some(
        (v) => !['number', 'string', 'boolean'].includes(typeof v),
      )
    )
      return false;
    if (
      c.kind === 'breadboard' &&
      ['breadboard-small', 'breadboard-medium', 'breadboard-large'].includes(type)
    ) {
      hasBoard = true;
    } else if (c.kind === 'source' && batteryCase(type)) {
      hasSource = true;
    } else if (c.kind === 'led' && type === 'led-5mm') {
      const colour = c.stateProperties?.['ledColour'];
      if (
        colour !== undefined &&
        !['red', 'orange', 'yellow', 'green', 'blue', 'white'].includes(String(colour))
      )
        return false;
    } else if (
      !(c.kind === 'resistor' && type === 'resistor-axial') &&
      !(c.kind === 'lamp' && type === 'incandescent-lamp')
    )
      return false;
  }
  return hasBoard && hasSource;
}

const standaloneDefinitionsAreOriginal = () =>
  originalOwnedProducers() &&
  passiveScanIdentitiesAreOriginal() &&
  breadboardLoadIdentitiesAreOriginal() &&
  breadboardLoadTerminalsAreOriginal() &&
  batteryModelIsOriginal() &&
  breadboardThermalProfilesAreOriginal();

type PeripheralLayout = 'drive' | 'range' | 'piezo' | 'servo' | 'mixed';

// This check only admits a private electrical layout. The normal interpreter
// still parses the unmodified sketch and produces every servo edge.
function peripheralSource(source: unknown, servo: boolean): boolean {
  if (!servo) return ordinaryOwnedSource(source, true);
  if (typeof source !== 'string') return false;
  const names = arduinoServoDeclarationNames(source);
  if (!names.length) return false;
  const plain = removeComments(source)
    .replace(/^[ \t]*#[ \t]*include[ \t]*<Servo\.h>[ \t]*\r?$/gm, '')
    .replace(/\bServo\s+[A-Za-z_]\w*\s*;/g, '')
    .replace(/\b([A-Za-z_]\w*)\s*\.\s*(?:attach|write|read|detach)\s*\(/g, (call, name: string) =>
      names.includes(name) ? '(' : call,
    );
  return ordinaryOwnedSource(plain, true);
}

// The registry source is also an input to the robotics qualification. Keep
// the optimisation here. Reject hooks installed before the clock was loaded,
// then check the captured data descriptors at each continuation boundary.
const motorRegistry = [
  BRUSHED_MOTOR_ASSEMBLY_PROFILES,
  BRUSHED_MOTOR_PROFILE_SOURCES,
  DEFAULT_BRUSHED_MOTOR_PROFILE_IDS,
];
const motorRegistryIsStable = ordinaryOwnedGraph(motorRegistry)
  ? captureDeviceModelDefinition(motorRegistry)
  : () => false;

function originalPeripheralModels(kind: PeripheralLayout): boolean {
  if (
    !standaloneDefinitionsAreOriginal() ||
    !peripheralTerminalsAreOriginal() ||
    !peripheralIdentitiesAreOriginal()
  )
    return false;
  if (kind === 'drive') return motorDriverIsOriginal() && motorRegistryIsStable();
  // A mixed request must retain every device guard at each yield. It never
  // qualifies for the isolated piezo shortcut or a persistent interpreter.
  if (kind === 'mixed')
    return (
      motorDriverIsOriginal() &&
      motorRegistryIsStable() &&
      passiveScanIdentitiesAreOriginal() &&
      serialDefinitionsAreOriginal() &&
      originalTextCommandTable() &&
      piezoProfilesAreOriginal() &&
      arduinoServoProfileIsOriginal() &&
      servoMotorProfileIsOriginal()
    );
  return (
    originalTextCommandTable() &&
    (kind !== 'piezo' || piezoProfilesAreOriginal()) &&
    (kind !== 'servo' || (arduinoServoProfileIsOriginal() && servoMotorProfileIsOriginal()))
  );
}

// Controller memory never crosses batches. An isolated drive can reuse the
// immediately preceding instruction's exact state within a single batch.
// Changing an input invalidates electrical stamps and the quality traversal.
const mixedInputs = ['state', 'distanceMeters', 'echoAvailable', 'wiperPosition', 'serialRx'];
function peripheralLayout(
  document: ElectronicsDocument,
  previous: ArduinoCircuitClockState | null,
): PeripheralLayout | undefined {
  const servo = document.components.some((c) => c.componentTypeId === 'servo-motor');
  let hasDivider = false;
  let boards = 0,
    drive = false,
    range = false,
    piezo = false,
    battery = false;
  for (const c of document.components) {
    const type = c.componentTypeId;
    if (
      !type ||
      (c.variantId !== undefined && c.variantId !== type) ||
      Object.values(c.stateProperties ?? {}).some(
        (v) => !['number', 'string', 'boolean'].includes(typeof v),
      )
    )
      return;
    if (c.kind === 'resistor' && type === 'resistor-axial') continue;
    if (c.kind === 'button' && type === 'button-tactile-6mm') continue;
    if (c.kind === 'potentiometer' && type === 'potentiometer') {
      hasDivider = true;
      continue;
    }
    if (c.kind === 'source' && batteryCase(type)) {
      battery = true;
      continue;
    }
    if (c.kind === 'led' && type === 'led-5mm') {
      const colour = c.stateProperties?.['ledColour'];
      if (
        colour !== undefined &&
        !['red', 'orange', 'yellow', 'green', 'blue', 'white'].includes(String(colour))
      )
        return;
      continue;
    }
    if (c.kind === 'piezo' && (type === 'piezo-disc' || type === 'piezo-passive-buzzer')) {
      piezo = true;
      continue;
    }
    if (c.kind !== 'visual') return;
    if (type === 'arduino-uno') {
      if (++boards > 1 || !peripheralSource(arduinoSourceFor(c), servo)) return;
    } else if (type === 'servo-motor') continue;
    else if (type === 'ultrasonic-sensor' || type === 'ultrasonic-hc-sr04') range = true;
    else if (['l298n-motor-driver', 'dc-motor', 'gearmotor', 'vibration-motor'].includes(type))
      drive = true;
    else return;
  }
  if (
    previous &&
    (!Array.isArray(previous.boards) ||
      previous.boards.length !== boards ||
      previous.boards.some(
        (b) =>
          (b.runtime?.servo && !servo) ||
          (b.loadedSource != null && !peripheralSource(b.loadedSource, servo)),
      ) ||
      !Array.isArray(previous.inputs) ||
      previous.inputs.some((e) => !mixedInputs.includes(e.property)))
  )
    return;
  if (
    boards === 1 &&
    ((drive && battery) ||
      (!drive && !battery && ((servo && (range || piezo)) || (range && piezo))))
  )
    return 'mixed';
  if (
    hasDivider ||
    previous?.inputs.some((e) => e.property === 'serialRx' || e.property === 'wiperPosition')
  )
    return;
  if (servo) return boards === 1 && !drive && !battery && !range && !piezo ? 'servo' : undefined;
  if (drive && battery && !range && !piezo && !boards) return 'drive';
  if (boards !== 1 || drive || battery || piezo === range) return;
  return range ? 'range' : 'piezo';
}

const localUnsupportedCodes = new Set([
  'member-call',
  'unsupported-call',
  'unsupported-syntax',
  'preprocessor',
]);

/** Global errors stop the clock. A board-local error preserves the last loaded sketch. */
export function checkClockProgram(
  source: string,
  limit: number,
  supportBySource?: Map<string, ReturnType<typeof analyseArduinoSourceSupport>>,
  layout?: { supportedSource?: string },
) {
  // Both retained layouts have one Uno and guard the commands allowed by
  // admission. Do not retain errors or trust an evicted compilation.
  if (layout && layout.supportedSource === source && cachedArduinoSyntaxKey(source)) return;
  let support = supportBySource?.get(source);
  if (!support) {
    support = analyseArduinoSourceSupport(source);
    if (supportBySource && supportBySource.size < limit) supportBySource.set(source, support);
  }
  const unsupported = support.filter((entry) => entry.status === 'unsupported');
  const global = unsupported.find(
    (entry) => entry.code !== 'syntax-error' && !localUnsupportedCodes.has(entry.code),
  );
  if (global) return { code: global.code, message: global.message, local: false };
  const local = unsupported.find((entry) => localUnsupportedCodes.has(entry.code));
  if (local) return { code: local.code, message: local.message, local: true };
  const error = analyseArduinoProgramSyntax(source)[0];
  if (error)
    return { code: error.code, message: error.message, local: error.code === 'compile_error' };
  // String diagnostics also consult a mutable public language table.
  if (layout && !unsupported.length && !/\bString\b/.test(source) && cachedArduinoSyntaxKey(source))
    layout.supportedSource = source;
  return undefined;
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
  let standalone = false;
  let peripheral: PeripheralLayout | undefined;
  let rawDisplay = false;
  let scannedDisplay = false;
  let plainProgram = false;
  let imported: { text: string; state: ArduinoCircuitClockState } | undefined;
  try {
    const privateGraph = ordinaryOwnedGraph([document, request]) && originalOwnedProducers();
    // Admission only reads the isolated checkpoint. The engine can consume
    // that same parse once, but still validates its envelope and contents.
    const continuation = privateGraph ? request.state?.continuation : null;
    const serialized = continuation?.serializedState;
    const previous =
      privateGraph && typeof serialized === 'string'
        ? (JSON.parse(serialized) as ArduinoCircuitClockState)
        : null;
    const noInputs =
      privateGraph &&
      (request.inputEvents === undefined ||
        (Array.isArray(request.inputEvents) && request.inputEvents.length === 0));
    const eligible = noInputs && (!continuation || ordinaryOwnedContinuation(previous));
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
    standalone =
      !admitted &&
      !scannedDisplay &&
      !rawDisplay &&
      noInputs &&
      (!continuation ||
        (previous !== null &&
          Array.isArray(previous.inputs) &&
          previous.inputs.length === 0 &&
          Array.isArray(previous.boards) &&
          previous.boards.length === 0)) &&
      standaloneBreadboard(document) &&
      standaloneDefinitionsAreOriginal();
    if (
      privateGraph &&
      !admitted &&
      !scannedDisplay &&
      !rawDisplay &&
      !standalone &&
      (!continuation || previous) &&
      (request.inputEvents === undefined ||
        (Array.isArray(request.inputEvents) &&
          request.inputEvents.every((e) => mixedInputs.includes(e?.operation))))
    ) {
      const candidate = peripheralLayout(document, previous);
      const mixedOnly =
        Array.isArray(request.inputEvents) &&
        request.inputEvents.some(
          (e) => e.operation === 'serialRx' || e.operation === 'wiperPosition',
        );
      if (candidate && (candidate === 'mixed' || !mixedOnly) && originalPeripheralModels(candidate))
        peripheral = candidate;
    }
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
    if (
      previous &&
      typeof serialized === 'string' &&
      (admitted || scannedDisplay || peripheral === 'mixed')
    )
      imported = { text: serialized, state: previous };
  } catch {
    // Malformed public arguments retain their original validation/exception path.
  }
  const check = () => {
    if (peripheral && !originalPeripheralModels(peripheral)) peripheral = undefined;
    standalone = standalone && standaloneDefinitionsAreOriginal();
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
    takeCheckpoint(text: string) {
      const current = imported;
      imported = undefined;
      return current &&
        current.text === text &&
        (admitted || scannedDisplay || peripheral === 'mixed')
        ? current.state
        : undefined;
    },
    privateLayout: () =>
      peripheral ??
      (standalone
        ? ('breadboard' as const)
        : rawDisplay || scannedDisplay
          ? ('display' as const)
          : undefined),
    canRetainScan: () => scannedDisplay && plainProgram,
  };
}
