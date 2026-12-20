import type { Terminal } from './document.js';
import type {
  ArduinoToneState,
  ArduinoRuntimeEvent,
  ArduinoPinMode,
  ArduinoProgramAction,
  ArduinoDelayAction,
} from './arduino-program-runtime.js';

const MICROSECONDS_PER_SECOND = 1_000_000n;

export interface ArduinoTimedWaveformState {
  readonly startedAtMicroseconds: number;
  readonly frequencyHz: number;
  readonly dutyNumerator: number;
  readonly dutyDenominator: number;
  readonly edgeIndex: number;
  readonly endAtMicroseconds?: number | undefined;
}

function safeNonNegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export function isArduinoTimedWaveformState(value: unknown): value is ArduinoTimedWaveformState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<ArduinoTimedWaveformState>;
  return (
    safeNonNegativeInteger(state.startedAtMicroseconds ?? -1) &&
    Number.isSafeInteger(state.frequencyHz) &&
    (state.frequencyHz ?? 0) > 0 &&
    Number.isSafeInteger(state.dutyNumerator) &&
    Number.isSafeInteger(state.dutyDenominator) &&
    (state.dutyNumerator ?? 0) > 0 &&
    (state.dutyDenominator ?? 0) > (state.dutyNumerator ?? 0) &&
    safeNonNegativeInteger(state.edgeIndex ?? -1) &&
    (state.endAtMicroseconds === undefined ||
      (safeNonNegativeInteger(state.endAtMicroseconds) &&
        state.endAtMicroseconds > state.startedAtMicroseconds!))
  );
}

export function createArduinoTimedWaveform(
  startedAtMicroseconds: number,
  frequencyHz: number,
  endAtMicroseconds?: number,
  dutyNumerator = 1,
  dutyDenominator = 2,
): ArduinoTimedWaveformState {
  const state: ArduinoTimedWaveformState = {
    startedAtMicroseconds,
    frequencyHz,
    dutyNumerator,
    dutyDenominator,
    edgeIndex: 0,
    ...(endAtMicroseconds === undefined ? {} : { endAtMicroseconds }),
  };
  if (!isArduinoTimedWaveformState(state)) throw new RangeError('Invalid canonical waveform.');
  return state;
}

function roundedRatio(numerator: bigint, denominator: bigint): number {
  const rounded = (numerator + denominator / 2n) / denominator;
  const value = Number(rounded);
  if (!Number.isSafeInteger(value)) throw new RangeError('Waveform timestamp exceeds safe range.');
  return value;
}

export function arduinoWaveformEdgeMicroseconds(
  state: ArduinoTimedWaveformState,
  edgeIndex: number,
): number {
  if (!isArduinoTimedWaveformState(state) || !safeNonNegativeInteger(edgeIndex))
    throw new TypeError('Invalid canonical waveform edge.');
  if (edgeIndex === 0) return state.startedAtMicroseconds;

  const frequency = BigInt(state.frequencyHz);
  let offset: number;
  if (edgeIndex % 2 === 0) {
    const cycle = BigInt(edgeIndex / 2);
    offset = roundedRatio(cycle * MICROSECONDS_PER_SECOND, frequency);
  } else {
    const cycle = BigInt((edgeIndex - 1) / 2);
    const dutyDenominator = BigInt(state.dutyDenominator);
    const dutyNumerator = BigInt(state.dutyNumerator);
    offset = roundedRatio(
      (cycle * dutyDenominator + dutyNumerator) * MICROSECONDS_PER_SECOND,
      frequency * dutyDenominator,
    );
  }
  const timestamp = state.startedAtMicroseconds + offset;
  if (!Number.isSafeInteger(timestamp))
    throw new RangeError('Waveform timestamp exceeds safe range.');
  return timestamp;
}

function edgeIndexAtOrBefore(state: ArduinoTimedWaveformState, atMicroseconds: number): number {
  if (atMicroseconds < state.startedAtMicroseconds) return -1;
  const delta = atMicroseconds - state.startedAtMicroseconds;
  let cycle = Number((BigInt(delta) * BigInt(state.frequencyHz)) / MICROSECONDS_PER_SECOND);
  while (cycle > 0 && arduinoWaveformEdgeMicroseconds(state, cycle * 2) > atMicroseconds)
    cycle -= 1;
  while (arduinoWaveformEdgeMicroseconds(state, (cycle + 1) * 2) <= atMicroseconds) cycle += 1;
  return arduinoWaveformEdgeMicroseconds(state, cycle * 2 + 1) <= atMicroseconds
    ? cycle * 2 + 1
    : cycle * 2;
}

export function arduinoWaveformLevel(state: ArduinoTimedWaveformState): 0 | 1 {
  return state.edgeIndex % 2 === 0 ? 1 : 0;
}

export function arduinoWaveformLevelAt(
  state: ArduinoTimedWaveformState,
  atMicroseconds: number,
): 0 | 1 {
  if (
    atMicroseconds < state.startedAtMicroseconds ||
    (state.endAtMicroseconds !== undefined && atMicroseconds >= state.endAtMicroseconds)
  )
    return 0;
  return edgeIndexAtOrBefore(state, atMicroseconds) % 2 === 0 ? 1 : 0;
}

export function arduinoWaveformNextDueMicroseconds(state: ArduinoTimedWaveformState): number {
  const edge = arduinoWaveformEdgeMicroseconds(state, state.edgeIndex + 1);
  return Math.min(edge, state.endAtMicroseconds ?? Number.POSITIVE_INFINITY);
}

export function advanceArduinoTimedWaveform(
  state: ArduinoTimedWaveformState,
  atMicroseconds: number,
): { readonly state: ArduinoTimedWaveformState | null; readonly levelChanged: boolean } {
  if (!isArduinoTimedWaveformState(state) || !safeNonNegativeInteger(atMicroseconds))
    throw new TypeError('Invalid canonical waveform continuation.');
  const before = arduinoWaveformLevel(state);
  if (state.endAtMicroseconds !== undefined && atMicroseconds >= state.endAtMicroseconds)
    return { state: null, levelChanged: before !== 0 };
  const edgeIndex = edgeIndexAtOrBefore(state, atMicroseconds);
  const next = edgeIndex === state.edgeIndex ? state : { ...state, edgeIndex };
  return { state: next, levelChanged: before !== arduinoWaveformLevel(next) };
}

// GPIO latches and timed waveforms change on the same ordered output events.
export function microsecondsFromMilliseconds(value: number): number {
  return Math.min(
    Number.MAX_SAFE_INTEGER,
    Math.max(0, Math.round((Number.isFinite(value) ? value : 0) * 1_000)),
  );
}

export function canonicalToneState(
  tone: ArduinoToneState,
  fallbackStartMicroseconds: number,
): ArduinoTimedWaveformState | null {
  if (isArduinoTimedWaveformState(tone)) return tone;
  const endAtMicroseconds =
    tone.expiresAtMs === undefined ? undefined : microsecondsFromMilliseconds(tone.expiresAtMs);
  if (endAtMicroseconds !== undefined && endAtMicroseconds <= fallbackStartMicroseconds)
    return null;
  return createArduinoTimedWaveform(fallbackStartMicroseconds, tone.frequencyHz, endAtMicroseconds);
}

export function expireTones(
  targetTimeMs: number,
  tones: Map<Terminal, ArduinoTimedWaveformState>,
  emit: (event: Omit<ArduinoRuntimeEvent, 'sequence' | 'atMicroseconds'>, atMs: number) => void,
): void {
  if (tones.size === 0) return;
  const targetMicroseconds = microsecondsFromMilliseconds(targetTimeMs);
  const ordered = [...tones].sort(
    ([a, left], [b, right]) =>
      (left.endAtMicroseconds ?? Number.MAX_SAFE_INTEGER) -
        (right.endAtMicroseconds ?? Number.MAX_SAFE_INTEGER) || (a < b ? -1 : a > b ? 1 : 0),
  );
  for (const [terminal, tone] of ordered) {
    if (tone.endAtMicroseconds !== undefined && tone.endAtMicroseconds <= targetMicroseconds) {
      tones.delete(terminal);
      emit({ kind: 'tone-stop', terminal }, tone.endAtMicroseconds / 1000);
    }
  }
}

export function applyRuntimeAction(
  action: Exclude<ArduinoProgramAction, ArduinoDelayAction>,
  executionTimeMs: number,
  pinModes: Map<Terminal, ArduinoPinMode>,
  outputVoltages: Map<Terminal, number>,
  tones: Map<Terminal, ArduinoTimedWaveformState>,
  emit: (event: Omit<ArduinoRuntimeEvent, 'sequence' | 'atMicroseconds'>, atMs: number) => void,
): void {
  if (action.kind === 'pin-mode') {
    if (pinModes.get(action.terminal) !== action.mode) {
      emit(
        { kind: 'pin-mode-change', terminal: action.terminal, mode: action.mode },
        executionTimeMs,
      );
    }
    pinModes.set(action.terminal, action.mode);
    const latch =
      action.mode === 'OUTPUT'
        ? (outputVoltages.get(action.terminal) ?? 0)
        : action.mode === 'INPUT_PULLUP'
          ? 5
          : 0;
    if (outputVoltages.get(action.terminal) !== latch) {
      emit({ kind: 'output-change', terminal: action.terminal, voltage: latch }, executionTimeMs);
      outputVoltages.set(action.terminal, latch);
    }
  } else if (action.kind === 'write') {
    if (action.enableOutput && pinModes.get(action.terminal) !== 'OUTPUT') {
      applyRuntimeAction(
        { kind: 'pin-mode', terminal: action.terminal, mode: 'OUTPUT' },
        executionTimeMs,
        pinModes,
        outputVoltages,
        tones,
        emit,
      );
    } else if (pinModes.get(action.terminal) !== 'OUTPUT') {
      applyRuntimeAction(
        {
          kind: 'pin-mode',
          terminal: action.terminal,
          mode: action.targetVoltage > 0 ? 'INPUT_PULLUP' : 'INPUT',
        },
        executionTimeMs,
        pinModes,
        outputVoltages,
        tones,
        emit,
      );
    }
    const previousVoltage = outputVoltages.get(action.terminal);
    if (previousVoltage !== action.targetVoltage) {
      emit(
        { kind: 'output-change', terminal: action.terminal, voltage: action.targetVoltage },
        executionTimeMs,
      );
    }
    if (!Object.is(previousVoltage, action.targetVoltage))
      outputVoltages.set(action.terminal, action.targetVoltage);
  } else if (action.kind === 'tone') {
    if (pinModes.get(action.terminal) !== 'OUTPUT')
      applyRuntimeAction(
        { kind: 'pin-mode', terminal: action.terminal, mode: 'OUTPUT' },
        executionTimeMs,
        pinModes,
        outputVoltages,
        tones,
        emit,
      );
    outputVoltages.set(action.terminal, 0);
    emit(
      { kind: 'tone-start', terminal: action.terminal, frequencyHz: action.frequencyHz },
      executionTimeMs,
    );
    const startedAtMicroseconds = microsecondsFromMilliseconds(executionTimeMs);
    tones.set(
      action.terminal,
      createArduinoTimedWaveform(
        startedAtMicroseconds,
        action.frequencyHz,
        action.durationMs === undefined
          ? undefined
          : startedAtMicroseconds + microsecondsFromMilliseconds(action.durationMs),
      ),
    );
  } else {
    if (tones.has(action.terminal)) {
      emit({ kind: 'tone-stop', terminal: action.terminal }, executionTimeMs);
    }
    tones.delete(action.terminal);
  }
}
