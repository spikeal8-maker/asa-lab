import type { ArduinoCircuitClockState } from './arduino-circuit-scheduler.js';
import type { ElectronicsDocument } from './document.js';
import { arduinoSourceFor } from './arduino-model.js';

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

export function ordinaryOwnedContinuation(serialized: unknown, passiveEdits = false): boolean {
  if (typeof serialized !== 'string') return false;
  try {
    const previous = JSON.parse(serialized) as ArduinoCircuitClockState;
    return (
      previous !== null &&
      Array.isArray(previous.inputs) &&
      (previous.inputs.length === 0 ||
        (passiveEdits &&
          previous.inputs.every(
            (event) =>
              (event.property === 'state' && typeof event.value === 'boolean') ||
              (event.property === 'serialRx' && typeof event.value === 'string') ||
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
            ordinaryOwnedSource(board.loadedSource, passiveEdits)) &&
          (passiveEdits || !runtime.serial) &&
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
