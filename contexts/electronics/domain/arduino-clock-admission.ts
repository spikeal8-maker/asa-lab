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

function ordinaryOwnedSource(source: unknown): boolean {
  // Conservative syntax exclusion, before compilation/support analysis. These
  // routes can consult mutable public support/peripheral tables. The existing
  // prepared AST later proves every executed expression and command separately.
  return typeof source === 'string' && !/#|\b[A-Za-z_]\w*\s*\.|\bServo\b|->/.test(source);
}

export function strictOwnedDocument(document: ElectronicsDocument, rawDisplay = false): boolean {
  if (!Array.isArray(document.components)) return false;
  let boards = 0;
  for (const component of document.components) {
    if (!component || typeof component !== 'object') return false;
    const type = component.componentTypeId;
    if (component.variantId !== undefined && component.variantId !== type) return false;
    if (
      Object.values(component.stateProperties ?? {}).some(
        (value) => !['string', 'number', 'boolean'].includes(typeof value),
      )
    )
      return false;
    if (type === 'arduino-uno' && component.kind === 'visual') {
      boards++;
      if (!ordinaryOwnedSource(arduinoSourceFor(component))) return false;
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

export function ordinaryOwnedContinuation(serialized: unknown): boolean {
  if (typeof serialized !== 'string') return false;
  try {
    const previous = JSON.parse(serialized) as ArduinoCircuitClockState;
    return (
      previous !== null &&
      Array.isArray(previous.inputs) &&
      previous.inputs.length === 0 &&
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
            ordinaryOwnedSource(board.loadedSource)) &&
          !runtime.serial &&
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
