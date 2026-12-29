import { describe, expect, it } from 'vitest';
import { createRoboticsWorldV3Document } from '@asa-lab/robotics/world-document';
import { createRoboticsWorldState } from '../world';
import { betweenFieldSamples, fieldPlayback } from '../studio-field-motion';

const initial = createRoboticsWorldState(createRoboticsWorldV3Document('practice'));
const point = (xMeters: number) => ({ xMeters, yMeters: 1, headingRadians: 0 });
function sample(x: number) {
  return {
    ...initial,
    pose: point(x),
    atMicroseconds: Math.round(x * 1e6),
    balls: [
      { ...point(x + 1), id: 'ball', velocityXMetersPerSecond: 1, velocityYMetersPerSecond: 0 },
    ],
  };
}
describe('Studio field playback', () => {
  it('presents continuous movement when committed wheel observations are sparse', () => {
    const playback = fieldPlayback();
    playback.push(sample(0), 0, true);
    const target = sample(0.05);
    playback.push(target, 200, true);
    playback.push(target, 220, true);
    for (let i = 0; i < 10; i++) {
      const frame = playback.sample(200 + i * 20)!;
      expect(frame.pose.xMeters).toBeCloseTo(0.005 * i, 9);
      expect(frame.balls[0]!.xMeters - frame.pose.xMeters).toBeCloseTo(1, 9);
    }
    expect(playback.sample(400)).toBe(target);
    expect(playback.sample(1000)).toBe(target);
    expect(playback.pending()).toBe(false);
  });
  it('continues from the currently displayed pose and never extrapolates or crosses reset, halt or pause', () => {
    const playback = fieldPlayback();
    playback.push(sample(0), 0, true);
    playback.push(sample(0.04), 40, true);
    const at60 = playback.sample(60)!.pose.xMeters;
    playback.push(sample(0.06), 60, true);
    expect(playback.sample(60)!.pose.xMeters).toBeCloseTo(at60);
    const stop = sample(0.07);
    playback.push(stop, 70, true);
    playback.push(stop, 76, false);
    expect(playback.sample(76)).toBe(stop);
    expect(playback.pending()).toBe(false);
    const halt = { ...sample(0.08), haltReason: 'stop' };
    playback.push(halt, 90, true);
    expect(playback.sample(90)).toBe(halt);
    playback.push(initial, 115, true);
    expect(playback.sample(115)).toBe(initial);
    playback.push(undefined, 125, false);
    expect(playback.sample(130)).toBeUndefined();
  });
  it('keeps chassis, wheel rotation, lift and visible trail together through uneven packets', () => {
    const wheel = (turns: number) => ({
      rpm: 60,
      turns,
      torqueNm: 0,
      powerW: 0,
      slipping: false,
      workJ: 0,
      utilization: 0,
      derated: false,
      stalled: false,
    });
    const moving = (x: number) => ({
      ...sample(x),
      trail: Array.from({ length: Math.round(x * 100) + 1 }, (_, i) => point(i / 100)),
      drive: {
        left: wheel(x),
        right: wheel(x),
        axles: [{ offsetMeters: 0, left: wheel(x), right: wheel(x) }],
        lift: { degrees: x * 100, target: 50, loadKg: 0, torqueNm: 0, blocked: false },
      },
    });
    const clock = fieldPlayback();
    clock.push(moving(0), 0, true);
    clock.push(moving(0.1), 100, true);
    const target = moving(0.2);
    clock.push(target, 152, true);
    for (const now of [152, 170, 190, 224, 235]) {
      const frame = clock.sample(now)!;
      const x = frame.pose.xMeters;
      expect(frame.drive?.axles?.[0]?.left.turns).toBeCloseTo(x, 8);
      expect(frame.drive?.right.turns).toBeCloseTo(x, 8);
      expect(frame.drive?.lift?.degrees).toBeCloseTo(x * 100, 8);
      expect(frame.trail.at(-1)!.xMeters).toBeLessThanOrEqual(x + 1e-8);
      expect(frame.trail.at(-1)!.xMeters).toBeGreaterThanOrEqual(x - 0.010001);
    }
    expect(target.trail.length).toBe(21);
    expect(clock.sample(260)).toBe(target);
    expect(betweenFieldSamples(moving(0), { ...target, penTrace: true }, 0.25).trail).toBe(
      target.trail,
    );
  });
  it('does not snap at the long Arduino packet gaps seen on H1', () => {
    const clock = fieldPlayback();
    clock.push(sample(0), 0, true);
    let at = 0;
    for (const [i, ms] of [421, 418, 976, 763, 677, 814, 746, 473, 856, 474, 890, 389].entries()) {
      at += ms;
      const before = clock.sample(at)!.pose.xMeters;
      const target = sample((i + 1) * 0.05);
      clock.push(target, at, true);
      expect(clock.sample(at)!.pose.xMeters).toBeCloseTo(before);
      const frame = clock.sample(at + 64)!.pose.xMeters;
      expect(frame).toBeGreaterThan(before);
      expect(frame).toBeLessThan(target.pose.xMeters);
    }
    expect(clock.sample(at + 1000)!.pose.xMeters).toBeCloseTo(0.6);
  });
  it('keeps already travelled segments on a short reversal, including the 800 point rollover', () => {
    const trail = [point(0.01), point(0.02)];
    const frame = betweenFieldSamples(
      { ...sample(0.024), trail },
      { ...sample(0.022), trail: [...trail] },
      0.5,
    );
    expect(frame.trail).toEqual(trail);
    const full = Array.from({ length: 800 }, (_, i) => point(i * 0.01));
    const shifted = [...full.slice(1), point(8)];
    const rollover = betweenFieldSamples(
      { ...sample(7.99), trail: full },
      { ...sample(8), trail: shifted },
      0.5,
    );
    expect(rollover.trail).toEqual(full.slice(1));
  });
  it('carries the Planck payload with the fork from pickup through set-down', () => {
    const crate = { ...sample(0).balls[0]!, angularVelocityRadiansPerSecond: 0 };
    const floor = { ...sample(0), bodies: [crate] };
    const lifted = { ...sample(0.1), bodies: [{ ...crate, elevationMeters: 0.1 }] };
    expect(betweenFieldSamples(floor, lifted, 0.25).bodies?.[0]?.elevationMeters).toBeCloseTo(
      0.025,
    );
    expect(betweenFieldSamples(lifted, floor, 0.25).bodies?.[0]?.elevationMeters).toBeCloseTo(
      0.075,
    );
  });
  it('turns the short way and keeps the measured contact quaternion normalized', () => {
    const a = sample(0),
      b = sample(0.1);
    const chassis = (angle: number, z: number) => ({
      centerZMeters: z,
      velocityZMetersPerSecond: 0,
      spin: [0, 0, 0] as const,
      rotation: [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)] as const,
    });
    const yaw = Math.PI - 0.05;
    const frame = betweenFieldSamples(
      { ...a, pose: { ...a.pose, headingRadians: yaw }, chassis: chassis(yaw, 0.2) },
      { ...b, pose: { ...b.pose, headingRadians: -yaw }, chassis: chassis(-yaw, 0.3) },
      0.5,
    );
    expect(frame.pose.headingRadians).toBeCloseTo(Math.PI, 8);
    expect(frame.chassis!.centerZMeters).toBeCloseTo(0.25);
    expect(Math.abs(frame.chassis!.rotation[2])).toBeCloseTo(1, 7);
    expect(Math.hypot(...frame.chassis!.rotation)).toBeCloseTo(1, 7);
  });
});
