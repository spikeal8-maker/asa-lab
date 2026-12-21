import { captureDeviceModelDefinition } from './device-model.js';
import type { SchematicComponent } from '../document.js';
import type { ArduinoTerminalVoltages } from '../arduino-program-runtime.js';

export const SERVO_MOTOR_PROFILE = {
  componentTypeId: 'servo-motor',
  minimumPulseMicroseconds: 544,
  maximumPulseMicroseconds: 2_400,
  minimumSupplyVolt: 4.5,
  maximumSupplyVolt: 5.5,
  digitalHighThresholdVolt: 2.5,
  // Generic classroom servo. A 60-degree no-load move takes 0.2 seconds.
  noLoadDegreesPerSecond: 300,
} as const;

export const servoMotorProfileIsOriginal = captureDeviceModelDefinition(SERVO_MOTOR_PROFILE);

export interface ServoMotorRuntimeState {
  readonly version: 1;
  readonly powered: boolean;
  readonly signalHigh: boolean;
  readonly signalHighStartedAtMicroseconds?: number | undefined;
  readonly lastValidPulseWidthMicroseconds?: number | undefined;
  /** Decoded target. The shaft continues travelling between input pulses. */
  readonly angleDegrees: number;
  readonly travel?: {
    readonly atMicroseconds: number;
    readonly fromDegrees: number;
    readonly loadPercent: number;
    readonly awaitingPulse?: true;
  };
}

export function isServoMotor(component: SchematicComponent): boolean {
  return component.componentTypeId === SERVO_MOTOR_PROFILE.componentTypeId;
}

export function initialServoMotorRuntimeState(): ServoMotorRuntimeState {
  return {
    version: 1,
    powered: false,
    signalHigh: false,
    angleDegrees: 90,
  };
}

export function isServoMotorRuntimeState(value: unknown): value is ServoMotorRuntimeState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<ServoMotorRuntimeState>;
  return (
    state.version === 1 &&
    typeof state.powered === 'boolean' &&
    typeof state.signalHigh === 'boolean' &&
    typeof state.angleDegrees === 'number' &&
    Number.isFinite(state.angleDegrees) &&
    state.angleDegrees >= 0 &&
    state.angleDegrees <= 180 &&
    (state.travel === undefined ||
      (state.travel !== null &&
        typeof state.travel === 'object' &&
        Number.isSafeInteger(state.travel.atMicroseconds) &&
        state.travel.atMicroseconds >= 0 &&
        Number.isFinite(state.travel.fromDegrees) &&
        state.travel.fromDegrees >= 0 &&
        state.travel.fromDegrees <= 180 &&
        Number.isFinite(state.travel.loadPercent) &&
        state.travel.loadPercent >= 0 &&
        state.travel.loadPercent <= 100 &&
        (state.travel.awaitingPulse === undefined || state.travel.awaitingPulse === true))) &&
    (state.signalHighStartedAtMicroseconds === undefined ||
      (Number.isSafeInteger(state.signalHighStartedAtMicroseconds) &&
        state.signalHighStartedAtMicroseconds >= 0)) &&
    (state.lastValidPulseWidthMicroseconds === undefined ||
      (Number.isSafeInteger(state.lastValidPulseWidthMicroseconds) &&
        state.lastValidPulseWidthMicroseconds >= SERVO_MOTOR_PROFILE.minimumPulseMicroseconds &&
        state.lastValidPulseWidthMicroseconds <= SERVO_MOTOR_PROFILE.maximumPulseMicroseconds))
  );
}

export function servoMotorInputLevels(terminalVoltages: ArduinoTerminalVoltages): {
  readonly powered: boolean;
  readonly signalHigh: boolean;
} {
  const ground = terminalVoltages.gnd ?? 0;
  const supply = (terminalVoltages.vcc ?? ground) - ground;
  const signal = (terminalVoltages.signal ?? ground) - ground;
  return {
    powered:
      supply >= SERVO_MOTOR_PROFILE.minimumSupplyVolt &&
      supply <= SERVO_MOTOR_PROFILE.maximumSupplyVolt,
    signalHigh: signal >= SERVO_MOTOR_PROFILE.digitalHighThresholdVolt,
  };
}

export function servoAngleFromPulseWidth(pulseWidthMicroseconds: number): number | null {
  if (
    !Number.isSafeInteger(pulseWidthMicroseconds) ||
    pulseWidthMicroseconds < SERVO_MOTOR_PROFILE.minimumPulseMicroseconds ||
    pulseWidthMicroseconds > SERVO_MOTOR_PROFILE.maximumPulseMicroseconds
  )
    return null;
  return (
    ((pulseWidthMicroseconds - SERVO_MOTOR_PROFILE.minimumPulseMicroseconds) * 180) /
    (SERVO_MOTOR_PROFILE.maximumPulseMicroseconds - SERVO_MOTOR_PROFILE.minimumPulseMicroseconds)
  );
}

/** Linear torque-speed approximation, with resisting torque expressed as
 * percent of stall torque. Anchor on command changes only: frame rate,
 * repeated pulses and the number of intermediate solves cannot change pose. */
export function servoShaftDegrees(state: ServoMotorRuntimeState, atMicroseconds: number) {
  const travel = state.travel;
  if (!travel) return state.angleDegrees;
  if (!state.powered || travel.awaitingPulse) return travel.fromDegrees;
  const seconds = Math.max(0, atMicroseconds - travel.atMicroseconds) / 1_000_000;
  const limit =
    seconds * SERVO_MOTOR_PROFILE.noLoadDegreesPerSecond * (1 - travel.loadPercent / 100);
  const distance = state.angleDegrees - travel.fromDegrees;
  return travel.fromDegrees + Math.max(-limit, Math.min(limit, distance));
}

// An undefined property disappears on a JSON checkpoint. Remove it on a
// falling edge too, so a subsequent HIGH has the same field order on resume.
function endServoPulse(state: ServoMotorRuntimeState) {
  const next = { ...state, signalHigh: false };
  delete next.signalHighStartedAtMicroseconds;
  return next;
}

export function observeServoMotorInputs(
  state: ServoMotorRuntimeState,
  atMicroseconds: number,
  powered: boolean,
  signalHigh: boolean,
  loadPercent = 0,
): ServoMotorRuntimeState {
  if (
    !isServoMotorRuntimeState(state) ||
    !Number.isSafeInteger(atMicroseconds) ||
    !Number.isFinite(loadPercent) ||
    loadPercent < 0 ||
    loadPercent > 100 ||
    atMicroseconds < (state.travel?.atMicroseconds ?? 0)
  )
    throw new TypeError('Invalid Servo motor runtime state.');
  if (!powered) {
    if (!state.powered && !state.signalHigh && state.signalHighStartedAtMicroseconds === undefined)
      return state;
    return {
      ...endServoPulse(state),
      powered: false,
      travel: {
        atMicroseconds,
        fromDegrees: servoShaftDegrees(state, atMicroseconds),
        loadPercent,
        awaitingPulse: true,
      },
    };
  }
  if (!state.powered) {
    return {
      ...state,
      powered: true,
      // A high signal already present at power restoration may be the tail
      // of a pulse. Wait for the next full pulse before resuming motion.
      signalHigh,
      ...(signalHigh && atMicroseconds === 0
        ? { signalHighStartedAtMicroseconds: atMicroseconds }
        : {}),
    };
  }
  if (!state.signalHigh && signalHigh) {
    return { ...state, signalHigh: true, signalHighStartedAtMicroseconds: atMicroseconds };
  }
  if (state.signalHigh && !signalHigh) {
    const started = state.signalHighStartedAtMicroseconds;
    const pulse = started === undefined ? null : atMicroseconds - started;
    const angle = pulse === null ? null : servoAngleFromPulseWidth(pulse);
    return {
      ...endServoPulse(state),
      ...(angle === null || pulse === null
        ? {}
        : {
            lastValidPulseWidthMicroseconds: pulse,
            angleDegrees: angle,
            ...(state.travel?.awaitingPulse ||
            state.angleDegrees !== angle ||
            (state.travel && state.travel.loadPercent !== loadPercent)
              ? {
                  travel: {
                    atMicroseconds,
                    fromDegrees: servoShaftDegrees(state, atMicroseconds),
                    loadPercent,
                  },
                }
              : {}),
          }),
    };
  }
  return state.signalHigh === signalHigh ? state : { ...state, signalHigh };
}
