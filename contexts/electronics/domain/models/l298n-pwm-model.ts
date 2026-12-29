import { buildNetlist } from '../netlist.js';
import { arduinoServoNextDueMicroseconds } from '../arduino-servo-runtime.js';
import { isArduinoTimedWaveformState } from '../arduino-waveform-runtime.js';
import type { ElectronicsDocument, Terminal } from '../document.js';
import type { ArduinoRuntimeState } from '../arduino-program-runtime.js';
import { arduinoSnapshotFromState, arduinoSourceFor, isArduinoUno } from '../arduino-model.js';
import { arduinoServoWaveforms } from '../arduino-servo-runtime.js';
import { isL298n } from './l298n-dc-model.js';
import { createL298nExternalControlSourceMatcher } from './l298n-input-network.js';
import {
  SIGNAL_GENERATOR_MAX_FREQUENCY_HZ,
  SIGNAL_GENERATOR_MIN_FREQUENCY_HZ,
  signalGeneratorSettings,
} from './signal-generator-model.js';
import {
  advanceArduinoTimedWaveform,
  arduinoWaveformLevelAt,
  arduinoWaveformNextDueMicroseconds,
  createArduinoTimedWaveform,
} from '../arduino-waveform-runtime.js';

const PWM_FREQUENCY_HZ: Readonly<Record<string, number>> = {
  d3: 490,
  d5: 980,
  d6: 980,
  d9: 490,
  d10: 490,
  d11: 490,
};

export interface L298nExternalSquareWave {
  readonly frequencyNumerator: bigint;
  readonly halfPeriodNumerator: bigint;
  readonly highVolt: number;
  readonly lowVolt: number;
}

export interface L298nExternalSquareWaves {
  readonly waves: ReadonlyMap<string, L298nExternalSquareWave>;
  readonly unresolvedSourceIds: readonly string[];
}

/** The source drives an exposed control with a return on the same board. */
export function prepareL298nExternalSquareWaves(
  document: ElectronicsDocument,
  nodes: ReadonlyMap<string, number>,
): L298nExternalSquareWaves {
  const generators = document.components.filter(
    (component) => component.componentTypeId === 'signal-generator',
  );
  const waves = new Map<string, L298nExternalSquareWave>();
  const unresolvedSourceIds: string[] = [];
  if (generators.length === 0) return { waves, unresolvedSourceIds };
  // External edges can wake sleeping D2/D3 handlers or terminate pulseIn.
  const inputClock = document.components.some(
    (board) =>
      isArduinoUno(board) &&
      /\b(?:attachInterrupt|pulseIn)\b/.test(String(board.stateProperties?.arduinoSource ?? '')),
  );
  if (!inputClock && !document.components.some(isL298n)) return { waves, unresolvedSourceIds };
  const drivesControl = createL298nExternalControlSourceMatcher(document, nodes);
  for (const generator of generators) {
    const { outputEnabled, waveform, frequencyHz, amplitudeVpp, dcOffsetVolt } =
      signalGeneratorSettings(generator);
    if (
      !outputEnabled ||
      waveform !== 'square' ||
      amplitudeVpp === 0 ||
      frequencyHz < SIGNAL_GENERATOR_MIN_FREQUENCY_HZ ||
      frequencyHz > SIGNAL_GENERATOR_MAX_FREQUENCY_HZ ||
      (!inputClock && !drivesControl(generator))
    )
      continue;

    // Frequency settings are decimal numbers. Keep the half-period rational so
    // the event boundary and the right-continuous source stamp agree on its tick.
    const [whole, fraction = ''] = String(frequencyHz).split('.');
    const frequencyNumerator = BigInt(whole! + fraction);
    const halfPeriodNumerator = 500_000n * 10n ** BigInt(fraction.length);
    if (frequencyNumerator > halfPeriodNumerator) {
      if (drivesControl(generator)) unresolvedSourceIds.push(generator.id);
      continue;
    }
    waves.set(generator.id, {
      frequencyNumerator,
      halfPeriodNumerator,
      highVolt: dcOffsetVolt + amplitudeVpp / 2,
      lowVolt: dcOffsetVolt - amplitudeVpp / 2,
    });
  }
  return { waves, unresolvedSourceIds };
}

export function l298nExternalTimeMicroseconds(timeMs: number): number {
  const scaled = timeMs * 1000;
  const nearestTick = Math.round(scaled);
  return timeMs === nearestTick / 1000 ? nearestTick : Math.floor(scaled);
}

function halfPeriodAt(wave: L298nExternalSquareWave, atMicroseconds: number): bigint {
  const cycles = BigInt(atMicroseconds) * wave.frequencyNumerator;
  // Oscilloscope pre-trigger observations use negative time.
  return (cycles < 0n ? cycles - wave.halfPeriodNumerator + 1n : cycles) / wave.halfPeriodNumerator;
}

export function sampleL298nExternalSquareVoltage(
  wave: L298nExternalSquareWave,
  timeMs: number,
): number {
  const at = l298nExternalTimeMicroseconds(timeMs);
  if (!Number.isSafeInteger(at)) return Number.NaN;
  return halfPeriodAt(wave, at) % 2n === 0n ? wave.highVolt : wave.lowVolt;
}

export function nextL298nExternalSquareEdgeMicroseconds(
  waves: L298nExternalSquareWaves['waves'],
  atMicroseconds: number,
): number {
  if (!Number.isSafeInteger(atMicroseconds) || atMicroseconds < 0) return Number.POSITIVE_INFINITY;
  let next = Number.POSITIVE_INFINITY;
  for (const wave of waves.values()) {
    const edgeNumerator = (halfPeriodAt(wave, atMicroseconds) + 1n) * wave.halfPeriodNumerator;
    const due = (edgeNumerator + wave.frequencyNumerator - 1n) / wave.frequencyNumerator;
    next = Math.min(next, Number(due));
  }
  return next;
}

function waveform(pin: string, meanVoltage: number) {
  const frequency = PWM_FREQUENCY_HZ[pin];
  if (!frequency || !Number.isFinite(meanVoltage) || meanVoltage <= 0 || meanVoltage >= 5)
    return undefined;
  const duty = Math.round((meanVoltage / 5) * 255);
  if (duty <= 0 || duty >= 255) return undefined;
  // Retain the declared Uno timer origin/profile, but use the existing shared
  // microsecond/rational edge machinery instead of floating frame-time modulo.
  return createArduinoTimedWaveform(0, frequency, undefined, duty, 255);
}

export function sampleArduinoPwmVoltage(
  pin: string,
  meanVoltage: number,
  simulationTimeMs: number,
): number {
  const signal = waveform(pin, meanVoltage);
  if (!signal) return meanVoltage;
  const at = l298nExternalTimeMicroseconds(simulationTimeMs);
  if (!Number.isSafeInteger(at)) return Number.NaN;
  if (at < 0) return 0;
  return arduinoWaveformLevelAt(signal, at) * 5;
}

type ArduinoCurrentSampler = (
  componentId: string,
  voltages: Readonly<Partial<Record<Terminal, number>>>,
  branch: {
    readonly id: string;
    readonly terminal: Terminal;
    readonly ground: Terminal;
    readonly targetVoltage: number;
    readonly resistanceOhm: number;
  },
  options: {
    readonly simulationTimeMs?: number;
    readonly l298nPwmSampleTimeMs?: number | undefined;
  },
  committedTimeMs?: number,
) => number;

/**
 * The direct and incremental quality audits must reconstruct the same source
 * voltage as the physical frame: held interval, committed state, then request.
 * This pure projection shares PWM eligibility and never advances a clock.
 */
const sampleArduinoCurrent: ArduinoCurrentSampler = (
  _componentId,
  voltages,
  branch,
  options,
  committedTimeMs,
) => {
  const target = !branch.id.startsWith('servo-')
    ? sampleArduinoPwmVoltage(
        branch.terminal,
        branch.targetVoltage,
        options.l298nPwmSampleTimeMs ?? committedTimeMs ?? options.simulationTimeMs ?? 0,
      )
    : branch.targetVoltage;
  const positive = voltages[branch.terminal] ?? 0;
  const ground = voltages[branch.ground] ?? 0;
  return (positive - ground - target) / branch.resistanceOhm;
};

// Preserve the audit factory contract. PWM levels are now independent of the
// consumer, so both topology compilers can share this stateless projection.
export const createL298nArduinoCurrentSampler: (
  document: ElectronicsDocument,
  nodes: ReadonlyMap<string, number>,
) => ArduinoCurrentSampler = () => sampleArduinoCurrent;

/**
 * Return the next electrical boundary to the EXISTING Arduino scheduler. No
 * private timer/state or UI time is advanced here. GPIO mean duty remains in
 * canonical runtime; each completed electrical interval uses its held level.
 */
export function nextArduinoPwmEdgeMicroseconds(
  states: ReadonlyMap<string, ArduinoRuntimeState>,
  atMicroseconds: number,
): number {
  if (!Number.isSafeInteger(atMicroseconds) || atMicroseconds < 0)
    throw new RangeError('Uno PWM boundary needs canonical nonnegative microseconds');
  let next = Number.POSITIVE_INFINITY;
  for (const state of states.values()) {
    const servoPins =
      state.servo && new Set(arduinoServoWaveforms(state.servo).map((signal) => signal.pin));
    for (const [pin, voltage] of Object.entries(state.outputVoltages)) {
      if (
        state.pinModes[pin] !== 'OUTPUT' ||
        state.tones[pin] ||
        servoPins?.has(pin) ||
        voltage === undefined
      )
        continue;
      const signal = waveform(pin, voltage);
      if (!signal) continue;
      const current = advanceArduinoTimedWaveform(signal, atMicroseconds).state;
      if (!current) continue;
      const due = arduinoWaveformNextDueMicroseconds(current);
      if (!(due > atMicroseconds))
        throw new Error('Uno PWM must not schedule a zero-duration loop');
      next = Math.min(next, due);
    }
  }
  return next;
}

export function hasArduinoPwmProgram(document: ElectronicsDocument): boolean {
  return document.components.some(
    (c) => isArduinoUno(c) && /\banalogWrite\b/i.test(arduinoSourceFor(c)),
  );
}

// Only refresh snapshots on a controller observation. Adaptive full and half
// steps, including rejected estimates, all see the same GPIO state.
export function holdDirectPwm(statesById: Readonly<Record<string, ArduinoRuntimeState>>) {
  const states = new Map(Object.entries(statesById));
  const held = new Map(
    [...states].map(([id, state]) => [id, arduinoSnapshotFromState(state)] as const),
  );
  const watchesEdges = [...states.values()].some(
    (s) => s.interrupts?.external.length || s.pulseWait,
  );
  return { states, held, watchesEdges };
}

// Direct analysis and the live scheduler share the carrier, GPIO level and
// 1 ms physical grid. A sketch may also change duty on waking from delay().
export function directWaveInterval(
  startMs: number,
  endMs: number,
  targetMs: number,
  waves: L298nExternalSquareWaves['waves'] | undefined,
  pwm: ReturnType<typeof holdDirectPwm> | undefined,
) {
  const tick = l298nExternalTimeMicroseconds(startMs);
  const externalMs = waves ? nextL298nExternalSquareEdgeMicroseconds(waves, tick) / 1000 : Infinity;
  const edgeMs = pwm ? nextArduinoPwmEdgeMicroseconds(pwm.states, tick) / 1000 : Infinity;
  const gridMs = Number.isFinite(edgeMs) ? Math.floor(startMs) + 1 : Infinity;
  let resumeMs = Infinity;
  if (pwm) {
    for (const state of pwm.states.values()) {
      if (state.resumeAtMs > startMs) resumeMs = Math.min(resumeMs, state.resumeAtMs);
    }
  }
  const until = Math.min(endMs, externalMs, edgeMs, gridMs, resumeMs);
  return {
    until,
    sampleMs: pwm ? tick / 1000 : undefined,
    settle:
      (pwm &&
        (until === resumeMs ||
          until === targetMs ||
          (pwm.watchesEdges && (until === edgeMs || until === externalMs)))) ||
      (until === targetMs && until === externalMs),
    // A previous narrow pulse must not dictate the first adaptive step on
    // the new interval or change the trajectory on a grid-aligned resume.
    // Charge only actual PWM boundaries to the separate, bounded carrier
    // budget. The solver still caps its adaptive work and ordinary grid.
    carrier: until === edgeMs,
    restart: until === gridMs || until === edgeMs,
  };
}

/** Read the live pins at each barrier. No second clock or per-frame phase reset. */
export function createArduinoWaveformSchedule(
  document: ElectronicsDocument,
  executionSources: ReadonlyMap<string, string>,
  states: ReadonlyMap<string, ArduinoRuntimeState>,
  runnableBoards: readonly { readonly id: string }[],
  active: () => ElectronicsDocument,
  reached: () => number,
) {
  const hasL298n = document.components.some(
    (component) => component.componentTypeId === 'l298n-motor-driver',
  );
  // A source can continue running while the editor holds an unfinished sketch.
  // Never skip an electrical transition or an ISR inside a batched loop.
  const programs = [...executionSources.values()];
  const usesPwm = programs.some((source) => /\banalogWrite\b/i.test(source));
  const usesInterrupts = programs.some((source) => /\b(?:attachInterrupt|Timer1)\b/.test(source));
  const trackSquareWave =
    (hasL298n || usesInterrupts || programs.some((source) => /\bpulseIn\b/.test(source))) &&
    document.components.some((component) => component.componentTypeId === 'signal-generator');
  const nextToneTime = (): number =>
    Math.min(
      ...runnableBoards.flatMap((board) => [
        arduinoServoNextDueMicroseconds(states.get(board.id)?.servo),
        ...Object.values(states.get(board.id)?.tones ?? {}).flatMap((tone) =>
          tone && isArduinoTimedWaveformState(tone)
            ? [arduinoWaveformNextDueMicroseconds(tone)]
            : [],
        ),
      ]),
      Number.POSITIVE_INFINITY,
    );
  const nextPwmTime = (): number => {
    if (!usesPwm && !trackSquareWave) return Number.POSITIVE_INFINITY;
    const time = Math.max(0, reached());
    const edge = usesPwm ? nextArduinoPwmEdgeMicroseconds(states, time) : Number.POSITIVE_INFINITY;
    if (!trackSquareWave) return edge;
    // The external generator's connection can change in a borrowed document.
    const activeDocument = active();
    const pwmNodes = buildNetlist(activeDocument).nodeOf;
    const externalPwmWaves = prepareL298nExternalSquareWaves(activeDocument, pwmNodes).waves;
    return Math.min(edge, nextL298nExternalSquareEdgeMicroseconds(externalPwmWaves, time));
  };

  return { usesPwm, usesInterrupts, trackSquareWave, nextToneTime, nextPwmTime };
}
