import { describe, expect, it } from 'vitest';
import { STUDIO_EV3_ROBOT } from '@asa-lab/robotics/document';
import { createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import {
  measureRoboticsDistance,
  decodeSavedRoboticsField,
  worldForSavedField,
  createStudioEmptyField,
  createRoboticsBall,
  setRoboticsPhysicsMode,
  parseRoboticsWorldDocument,
  type RoboticsWorldV3Document,
  type RoboticsBody,
  type RoboticsBall,
} from '../world';
import { exportRoboticsField, importRoboticsField } from '../field-files';

const blank = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
const cube = (id: string, xMeters = 0.6, baseHeightMeters = 0) => ({
  id,
  kind: 'box' as const,
  widthMeters: 0.06,
  depthMeters: 0.06,
  heightMeters: 0.06,
  massKg: 0.08,
  xMeters,
  yMeters: 0.5,
  baseHeightMeters,
  headingRadians: 0,
  contactFrictionCoefficient: 0.5,
  slidingFrictionCoefficient: 0.3,
  restitution: 0,
});
function scene(bodies: RoboticsBody[], balls: RoboticsBall[] = []): RoboticsWorldV3Document {
  return {
    ...blank,
    robot: STUDIO_EV3_ROBOT,
    initialPose: { xMeters: 0.2, yMeters: 0.5, headingRadians: 0 },
    field: { ...blank.field, bodies, balls },
  };
}
const frame = (ms: number, rpm = 0) => ({ atMicroseconds: ms * 1000, leftRpm: rpm, rightRpm: rpm });
const tower = () => scene([cube('a'), cube('b', 0.6, 0.06), cube('c', 0.6, 0.12)]);
function run(source: RoboticsWorldV3Document, ms: number, rpm = 0) {
  const r = createRoboticsRuntime(source, 'ev3');
  r.advance(frame(0, rpm));
  const result = r.advance(frame(ms, rpm));
  expect(result.haltReason).toBeNull();
  return result;
}
function vertical([x, y]: readonly number[]) {
  return 1 - 2 * (x! ** 2 + y! ** 2);
}
describe('Studio spatial contact and storage', () => {
  it('retains the exact authored pose until the first physics tick, including after reset', () => {
    for (const headingRadians of [Math.PI / 2, -Math.PI / 2, Math.PI, -Math.PI]) {
      const world = {
        ...scene([{ ...cube('block', 0.8), headingRadians }]),
        initialPose: { xMeters: 0.4, yMeters: 1.2, headingRadians },
      };
      const run = createRoboticsRuntime(world);
      expect(run.read().pose).toEqual(world.initialPose);
      expect(run.advance(frame(4, 40)).bodies![0]!.headingRadians).toBe(headingRadians);
      expect(run.advance(frame(500, 40)).pose).not.toEqual(world.initialPose);
      const reset = createRoboticsRuntime(world);
      expect(reset.advance(frame(0)).pose).toEqual(world.initialPose);
    }
  });
  it('drops under gravity before contact and then settles on a fixed support', () => {
    const base = { ...cube('a'), fixed: true };
    const world = scene([base, cube('b', 0.6, 0.32)]);
    const snapshot = structuredClone(world);
    const moving = run(world, 100).bodies![1]!.spatial!;
    expect(moving.centerZMeters).toBeCloseTo(0.35 - (9.81 * 0.1 ** 2) / 2, 2);
    expect(moving.velocityZMetersPerSecond).toBeCloseTo(-0.981, 2);
    const resting = run(world, 2000);
    expect(resting.bodies![0]!.xMeters).toBe(0.6);
    expect(resting.bodies![1]!.spatial!.centerZMeters).toBeCloseTo(0.09, 3);
    expect(world).toEqual(snapshot);
  });
  it('holds three level cubes without merging them or sliding out of the tower', () => {
    const r = createRoboticsRuntime(tower(), 'ev3');
    const resting = r.advance(frame(2000));
    const state = r.advance(frame(18000));
    expect(state.bodies).toEqual(resting.bodies);
    expect(state.movingIn3D).toBe(false);
    state.bodies!.forEach((item, index) => {
      expect(item.spatial!.centerZMeters).toBeCloseTo(0.03 + index * 0.06, 3);
      expect(Math.hypot(item.xMeters - 0.6, item.yMeters - 0.5)).toBeLessThan(0.001);
      expect(vertical(item.spatial!.rotation)).toBeCloseTo(1, 3);
    });
  });
  it('tips off an edge when the centre of mass lies outside the support polygon', () => {
    const upper = run(scene([cube('a'), cube('b', 0.648, 0.06)]), 3000).bodies![1]!;
    expect(upper.xMeters).toBeGreaterThan(0.66);
    expect(upper.spatial!.centerZMeters).toBeCloseTo(0.03, 3);
    expect(Math.abs(vertical(upper.spatial!.rotation))).toBeLessThan(0.1);
  });
  it('transfers EV3 impact into a real change of attitude, including pitch or roll', () => {
    const source = tower();
    // S3's projecting nose spans 51–59 mm from the axle centreline.
    // An 80 mm offset clips the corner. At 65 mm it strikes the base
    // further inside its footprint. Keep both paths as separate checks.
    const approach = (offset: number) => ({ ...source.initialPose, yMeters: 0.5 + offset });
    const edge = run({ ...source, initialPose: approach(0.08) }, 1800, 150);
    expect(edge.bodies![0]!.yMeters).toBeLessThan(0.47);
    expect(edge.bodies![0]!.yMeters).toBeGreaterThan(0.4);
    expect(edge.bodies![2]!.spatial!.centerZMeters).toBeCloseTo(0.15, 3);

    const initialPose = approach(0.065);
    const together = run({ ...source, initialPose }, 1800, 150);
    expect(together.bodies![0]!.yMeters).toBeLessThan(0.35);
    expect(together.bodies![2]!.spatial!.centerZMeters).toBeCloseTo(0.15, 3);
    // Keep the impact identical. With polished upper crates the top
    // tumbles through a quarter turn, then lands upside down.
    const bodies = source.field.bodies.map((item, i) =>
      i === 0
        ? item
        : { ...item, contactFrictionCoefficient: 0.05, slidingFrictionCoefficient: 0.03 },
    );
    const runImpact = createRoboticsRuntime(
      { ...source, field: { ...source.field, bodies }, initialPose },
      'ev3',
    );
    runImpact.advance(frame(0, 150));
    const tipping = runImpact.advance(frame(1100, 150));
    expect(Math.abs(vertical(tipping.bodies![2]!.spatial!.rotation))).toBeLessThan(0.5);
    const impact = runImpact.advance(frame(1800, 150));
    expect(impact.haltReason).toBeNull();
    expect(impact.pose.xMeters).toBeGreaterThan(0.6);
    expect(impact.bodies![0]!.xMeters).toBeGreaterThan(0.8);
    expect(impact.bodies![2]!.spatial!.centerZMeters).toBeCloseTo(0.03, 3);
    expect(vertical(impact.bodies![2]!.spatial!.rotation)).toBeLessThan(-0.9);
  });
  it('also resolves a centred impact against the raised tines at the second level', () => {
    const impact = run(tower(), 1800, 150);
    expect(impact.pose.xMeters).toBeGreaterThan(0.6);
    for (const body of impact.bodies!) expect(body.xMeters).toBeGreaterThan(0.8);
    expect(impact.bodies![1]!.spatial!.centerZMeters).toBeGreaterThan(0.08);
  });
  it('keeps gravity and contacts independent of the display frame rate', () => {
    const world = scene([cube('a'), cube('b', 0.648, 0.06)]);
    const r = createRoboticsRuntime(world, 'ev3');
    for (const ms of [3, 17, 45, 190, 374, 500]) r.advance(frame(ms));
    expect(r.read().bodies).toEqual(run(world, 500).bodies);
  });
  it('lands a ball on a can, using the circular cap as a contact surface', () => {
    const { xMeters, yMeters } = cube('a');
    const can = { ...cube('a'), kind: 'can' as const, radiusMeters: 0.04 };
    const ball = {
      ...createRoboticsBall('ball', { xMeters, yMeters }),
      baseHeightMeters: 0.2,
      restitution: 0,
      rollingResistanceCoefficient: 0.02,
      contactFrictionCoefficient: 0.3,
    };
    const state = run(scene([can], [ball]), 650);
    expect(state.balls[0]!.spatial!.centerZMeters).toBeCloseTo(0.06 + ball.radiusMeters, 3);
  });
  it('restores a stack from JSON without saving simulated poses or flattening older projects', () => {
    const source = tower(),
      legacy = setRoboticsPhysicsMode(blank, 'dynamic');
    const file = exportRoboticsField(source);
    const restored = importRoboticsField(legacy, file);
    expect(restored.physicsProfile).toBe('rigid-body-3d-v1');
    expect(restored.field.bodies?.map((v) => v.baseHeightMeters ?? 0)).toEqual([0, 0.06, 0.12]);
    expect(file).not.toContain('centerZMeters');
    expect(() => setRoboticsPhysicsMode(source, 'dynamic')).toThrow(/поднятые/);
    expect(run(legacy, 100).chassis).toBeUndefined();
  });
  it('rejects overlapping volumes, negative levels and invalid heights', () => {
    for (const z of [-1, 0.059, 3.01, Infinity, NaN])
      expect(parseRoboticsWorldDocument(scene([cube('a'), cube('b', 0.6, z)])).ok).toBe(false);
  });
  it('restores a gallery stack after changing profile on a different field', () => {
    const old = setRoboticsPhysicsMode(blank, 'dynamic');
    const saved = decodeSavedRoboticsField(old, tower());
    expect(worldForSavedField(old, saved.field).physicsProfile).toBe('rigid-body-3d-v1');
    expect(saved.field.bodies?.[2]?.baseHeightMeters).toBe(0.12);
    expect(worldForSavedField(old, old.field)).toBe(old);
  });
  it('sees under a suspended load until it actually falls into the sensor ray', () => {
    const source = scene([cube('high', 0.6, 0.24)]);
    const before = measureRoboticsDistance(source, source.initialPose);
    const state = run(source, 1000);
    const after = measureRoboticsDistance(source, state.pose, state.balls, state.bodies);
    expect(before.status).toBe('ok');
    expect(after.status).toBe('ok');
    if (before.status === 'ok' && after.status === 'ok') {
      expect(before.distanceMeters).toBeGreaterThan(0.8);
      expect(after.distanceMeters).toBeCloseTo(0.37 - STUDIO_EV3_ROBOT.sensorForwardMeters, 2);
    }
  });
  it('lifts a small load and stalls with excess torque', () => {
    function lift(massKg: number) {
      const x = 0.2 + STUDIO_EV3_ROBOT.bodyLengthMeters / 2 + 0.023;
      const r = createRoboticsRuntime(
        scene([
          { ...cube('load', x), massKg, widthMeters: 0.04, depthMeters: 0.04, heightMeters: 0.04 },
        ]),
        'ev3',
      );
      r.setLift!(0);
      r.advance(frame(500));
      r.advance(frame(505, 6));
      r.advance(frame(1050, 6));
      r.setLift!(70);
      r.advance(frame(1055));
      const state = r.advance(frame(1500));
      expect(state.haltReason).toBeNull();
      return state;
    }
    const small = lift(0.04);
    expect(small.drive?.lift?.carried).toBe('load');
    expect(small.bodies![0]!.spatial!.centerZMeters).toBeGreaterThan(0.07);
    const heavy = lift(0.4);
    expect(heavy.drive?.lift?.blocked).toBe(true);
    expect(heavy.bodies![0]!.spatial!.centerZMeters).toBeCloseTo(0.02, 3);
  });
});
