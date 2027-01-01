import { describe, it, expect } from 'vitest';
import { studioRobotGeometry } from '@asa-lab/robotics/document';
import { createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import {
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  type RoboticsWorldV3Document,
} from '../world';

type Model = 'ev3' | 'user' | 'round';
const scene = (selected: Model): RoboticsWorldV3Document => ({
  ...setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial'),
  robot: studioRobotGeometry({ version: 1, selected, arms: {} }),
  initialPose: { xMeters: 0.2, yMeters: 0.5, headingRadians: 0 },
});
const frame = (ms: number, rpm = 0) => ({ atMicroseconds: ms * 1000, leftRpm: rpm, rightRpm: rpm });

describe('Chassis contact reactions', () => {
  it.each(['ev3', 'round', 'user'] as const)(
    'shares stationary %s weight with the caster and limits traction on ice',
    (model) => {
      const source = scene(model);
      const still = createRoboticsRuntime(source, model).advance(frame(250));
      const { left, right } = still.drive!;
      expect(left.contact && right.contact).toBe(true);
      expect(left.loadN).toBeCloseTo(right.loadN!, 3);
      const weight = source.physics.robotMassKg * 9.81;
      expect(left.loadN! + right.loadN!).toBeGreaterThan(weight * 0.5);
      expect(left.loadN! + right.loadN!).toBeLessThan(weight * 0.9);
      const motor = createRoboticsRuntime(
        { ...source, physics: { ...source.physics, tireFrictionCoefficient: 0.02 } },
        model,
      );
      motor.advance(frame(0, 120));
      const moving = motor.advance(frame(100, 120));
      for (const wheel of [moving.drive!.left, moving.drive!.right]) {
        expect(wheel.slipping).toBe(true);
        expect(wheel.slipMetersPerSecond).toBeGreaterThan(0.15);
        expect(wheel.forceN).toBeCloseTo(wheel.tractionN!, 4);
      }
      expect(moving.pose.xMeters).toBeLessThan(0.202);
    },
  );
  it('cannot steer with the spinning wheel over a drop', () => {
    const base = scene('ev3');
    const road = {
      id: 'road',
      xMeters: 0.03,
      yMeters: 0.49,
      widthMeters: 0.48,
      heightMeters: 0.16,
      verticalHeightMeters: 0.055,
      appearance: { variantId: 'platform-30', material: 'wood' as const, color: '#223344' },
    };
    const run = createRoboticsRuntime(
      { ...base, field: { ...base.field, obstacles: [road] } },
      'ev3',
    );
    run.advance(frame(0, 120));
    const state = run.advance(frame(50, 120));
    expect(state.drive?.left.forceN).toBeGreaterThan(0.1);
    expect(state.drive?.right).toMatchObject({ contact: false, loadN: 0, tractionN: 0, forceN: 0 });
    expect(state.drive?.right.rpm).toBeGreaterThan(80);
    expect(state.pose.headingRadians).toBeLessThan(-0.005);
    expect(Math.abs(state.chassis!.rotation[0])).toBeGreaterThan(0.01);
  });
  it('passes under a high beam but strikes a beam at the EV3 brick', () => {
    function cross(height: number) {
      const base = scene('ev3');
      const beam = {
        id: 'beam',
        xMeters: 0.51,
        yMeters: 0.3,
        widthMeters: 0.06,
        heightMeters: 0.4,
        baseHeightMeters: height,
        verticalHeightMeters: 0.025,
      };
      const run = createRoboticsRuntime(
        { ...base, field: { ...base.field, obstacles: [beam] } },
        'ev3',
      );
      run.advance(frame(0, 115));
      const state = run.advance(frame(1500, 115));
      expect(state.haltReason).toBeNull();
      return state;
    }
    expect(cross(0.14).pose.xMeters).toBeGreaterThan(0.6);
    expect(cross(0.105).pose.xMeters).toBeLessThan(0.52);
  });
  it('follows the fork arc, transfers weight and releases on lowering', () => {
    const base = scene('ev3');
    const load = {
      id: 'load',
      kind: 'box' as const,
      widthMeters: 0.04,
      depthMeters: 0.04,
      heightMeters: 0.04,
      massKg: 0.04,
      xMeters: 0.2 + 0.145,
      yMeters: 0.5,
      headingRadians: 0,
      contactFrictionCoefficient: 0.5,
      slidingFrictionCoefficient: 0.3,
      restitution: 0,
    };
    const run = createRoboticsRuntime({ ...base, field: { ...base.field, bodies: [load] } }, 'ev3');
    run.setLift!(0);
    const start = run.advance(frame(500));
    expect(start.bodies![0]!.xMeters).toBeCloseTo(load.xMeters, 4);
    // Actual lowered pad front = 47.29 mm pivot + 64.9 mm offset + 3.5 mm half length.
    const gap = (s: typeof start) =>
      s.bodies![0]!.xMeters - load.widthMeters / 2 - s.pose.xMeters - 0.11569;
    expect(gap(start)).toBeCloseTo(0.00931, 4);
    run.advance(frame(505, 6));
    const atFork = run.advance(frame(1050, 6));
    expect(Math.abs(gap(atFork))).toBeLessThan(0.0005);
    run.setLift!(70);
    run.advance(frame(1055));
    // Keep a full second of lift and settling after making contact.
    const up = run.advance(frame(2050));
    expect(up.bodies![0]!.elevationMeters).toBeGreaterThan(0.07);
    expect(up.drive?.lift?.carried).toBe('load');
    expect(up.drive!.left.loadN!).toBeGreaterThan(start.drive!.left.loadN! + 0.25);
    expect(up.bodies![0]!.xMeters).toBeLessThan(load.xMeters - 0.007);
    run.setLift!(0);
    const end = run.advance(frame(3150));
    expect(end.drive?.lift?.carried).toBeUndefined();
    expect(end.bodies![0]!.spatial!.centerZMeters).toBeCloseTo(0.02, 3);
    expect(end.drive?.left.loadN).toBeCloseTo(start.drive!.left.loadN!, 2);
  });
  it.each(['dynamic', 'spatial'] as const)('checks both EV3 lips on a %s approach', (mode) => {
    const base = setRoboticsPhysicsMode(scene('ev3'), mode);
    function pickup(width: number, height: number, offset = 0, can = false) {
      const load = {
        id: 'load',
        ...(can
          ? { kind: 'can' as const, radiusMeters: 0.02 }
          : { kind: 'box' as const, widthMeters: 0.04, depthMeters: width }),
        xMeters: 0.2 + 0.145,
        yMeters: 0.5 + offset,
        heightMeters: height,
        massKg: 0.04,
        headingRadians: 0,
        contactFrictionCoefficient: 0.5,
        slidingFrictionCoefficient: 0.3,
        restitution: 0,
      };
      const run = createRoboticsRuntime(
        { ...base, field: { ...base.field, bodies: [load] } },
        'ev3',
      );
      run.setLift!(0);
      run.advance(frame(500));
      run.advance(frame(505, 6));
      // A 40 mm can meets the centre axle before it can touch both outer pads.
      // It should be pushed, never lifted from a single contact.
      const ms = can ? 1510 : 1050;
      const atFork = run.advance(frame(ms, 6));
      expect(atFork.pose.xMeters).toBeGreaterThan(0.209);
      if (can) expect(atFork.bodies![0]!.xMeters).toBeGreaterThan(load.xMeters + 0.002);
      run.setLift!(70);
      const first = run.advance(frame(ms + 5));
      const end = run.advance(frame(ms + 1000));
      expect(end.haltReason).toBeNull();
      expect(first.bodies![0]!.elevationMeters ?? 0).toBeLessThan(0.01);
      expect(first.drive!.lift!.carried).toBe(end.drive!.lift!.carried);
      if (end.drive!.lift!.carried) expect(end.bodies![0]!.elevationMeters).toBeGreaterThan(0.07);
      else expect(end.bodies![0]!.elevationMeters ?? 0).toBeLessThan(0.001);
      return end.drive!.lift!.carried;
    }
    expect(pickup(0.02, 0.04)).toBeUndefined();
    expect(pickup(0.04, 0.01)).toBeUndefined();
    expect(pickup(0.04, 0.04, 0.006)).toBeUndefined();
    expect(pickup(0.06, 0.04)).toBeUndefined();
    expect(pickup(0.05, 0.03)).toBe('load');
    expect(pickup(0.04, 0.04, 0, true)).toBeUndefined();
  });
});
