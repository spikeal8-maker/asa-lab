import { describe, expect, it } from 'vitest';
import {
  initialServoMotorRuntimeState,
  isServoMotorRuntimeState,
  observeServoMotorInputs,
  servoAngleFromPulseWidth,
  servoMotorInputLevels,
  servoShaftDegrees,
} from '../domain/models/servo-runtime.js';

describe('canonical servo-motor pulse decoder', () => {
  it.each([
    [0, 120],
    [50, 105],
    [100, 90],
  ])('moves in simulation time with %i percent load', (load, angle) => {
    let s = observeServoMotorInputs(initialServoMotorRuntimeState(), 0, true, true, load);
    s = observeServoMotorInputs(s, 2400, true, false, load);
    expect(s.angleDegrees).toBe(180);
    expect(servoShaftDegrees(s, 2400)).toBe(90);
    s = observeServoMotorInputs(s, 20000, true, true, load);
    s = observeServoMotorInputs(s, 22400, true, false, load);
    expect(servoShaftDegrees(s, 102400)).toBe(angle);
    expect(servoShaftDegrees(s, 1002400)).toBe(load === 100 ? 90 : 180);
  });
  it('retargets without jumping, freezes on power loss and rejects invalid travel state', () => {
    let s = observeServoMotorInputs(initialServoMotorRuntimeState(), 0, true, true);
    s = observeServoMotorInputs(s, 2400, true, false);
    s = observeServoMotorInputs(s, 101856, true, true);
    s = observeServoMotorInputs(s, 102400, true, false);
    expect(servoShaftDegrees(s, 102400)).toBe(120);
    s = observeServoMotorInputs(s, 152400, false, false);
    expect(servoShaftDegrees(s, 902400)).toBe(105);
    s = observeServoMotorInputs(s, 912400, true, false);
    expect(servoShaftDegrees(s, 922400)).toBe(105);
    expect(isServoMotorRuntimeState({ ...s, travel: { ...s.travel, loadPercent: 101 } })).toBe(
      false,
    );
  });
  it.each([
    [544, 0],
    [1472, 90],
    [2400, 180],
  ])('maps %i us to %i degrees from observed signal pulse', (pulse, angle) => {
    let state = initialServoMotorRuntimeState();
    state = observeServoMotorInputs(state, 0, true, false);
    state = observeServoMotorInputs(state, 100, true, true);
    state = observeServoMotorInputs(state, 100 + pulse, true, false);
    expect(state.lastValidPulseWidthMicroseconds).toBe(pulse);
    expect(state.angleDegrees).toBeCloseTo(angle, 8);
  });

  it('retains the last valid angle on invalid pulse or missing power', () => {
    let state = initialServoMotorRuntimeState();
    state = observeServoMotorInputs(state, 0, true, true);
    state = observeServoMotorInputs(state, 1472, true, false);
    expect(state.angleDegrees).toBeCloseTo(90, 8);

    state = observeServoMotorInputs(state, 2000, true, true);
    state = observeServoMotorInputs(state, 2200, true, false);
    expect(state.angleDegrees).toBeCloseTo(90, 8);

    state = observeServoMotorInputs(state, 3000, false, true);
    state = observeServoMotorInputs(state, 5000, false, false);
    expect(state.angleDegrees).toBeCloseTo(90, 8);
    expect(state.powered).toBe(false);
  });

  it('ignores a truncated pulse after an interruption and holds position until a complete command', () => {
    let s = observeServoMotorInputs(initialServoMotorRuntimeState(), 0, true, true);
    s = observeServoMotorInputs(s, 2400, true, false);
    s = observeServoMotorInputs(s, 102400, false, false);
    s = observeServoMotorInputs(s, 111000, true, true);
    s = observeServoMotorInputs(s, 112400, true, false);
    expect(s.angleDegrees).toBe(180);
    expect(s.lastValidPulseWidthMicroseconds).toBe(2400);
    expect(servoShaftDegrees(s, 130000)).toBe(120);
    s = observeServoMotorInputs(s, 130000, true, true);
    s = observeServoMotorInputs(s, 132400, true, false);
    expect(servoShaftDegrees(s, 232400)).toBe(150);
  });

  it('resumes decoding valid pulses after power returns', () => {
    let state = initialServoMotorRuntimeState();
    state = observeServoMotorInputs(state, 0, false, false);
    state = observeServoMotorInputs(state, 10, true, false);
    state = observeServoMotorInputs(state, 100, true, true);
    state = observeServoMotorInputs(state, 2500, true, false);
    expect(state.angleDegrees).toBe(180);
    expect(isServoMotorRuntimeState(JSON.parse(JSON.stringify(state)))).toBe(true);
  });

  it('interprets vcc/signal relative to gnd and rejects out-of-range pulse widths', () => {
    expect(servoMotorInputLevels({ vcc: 5, gnd: 0, signal: 5 })).toEqual({
      powered: true,
      signalHigh: true,
    });
    expect(servoMotorInputLevels({ vcc: 3.3, gnd: 0, signal: 5 })).toEqual({
      powered: false,
      signalHigh: true,
    });
    expect(servoAngleFromPulseWidth(543)).toBeNull();
    expect(servoAngleFromPulseWidth(2401)).toBeNull();
  });
});
