import { describe, expect, it } from 'vitest';
import {
  drivePoint,
  studioRobotGeometry,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import { driveAssembly, studioMotorSupply } from '../studio-dynamics';
import { studioScene, studioFields } from '../studio-field-library';
import {
  createRoboticsBody,
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  type RoboticsPhysicsParameters,
} from '../world';

const campus = studioScene(studioFields.find((template) => template.id === 'campus-v24')!);
const terrain = setRoboticsPhysicsMode({ ...createStudioEmptyField(), ...campus }, 'spatial');
type Sample = ReturnType<ReturnType<typeof createSpatialPhysics>['read']>;
function ground(
  yMeters: number,
  headingRadians: number,
  physics: Partial<RoboticsPhysicsParameters> = {},
  selected: 'user' | 'round' | 'ev3' = 'user',
  xMeters = 4.25,
  kit = false,
  field = terrain.field,
) {
  const assembly: StudioAssemblyDocument = { version: 1, selected, arms: {} };
  const built = driveAssembly(assembly);
  const world = {
    ...terrain,
    field,
    robot: studioRobotGeometry(assembly),
    physics: { ...terrain.physics, ...physics },
    initialPose: { xMeters, yMeters, headingRadians },
  };
  const sim = createSpatialPhysics(
    world,
    selected,
    false,
    built ? { ...built, motorSupplyVolt: kit ? 7.4 : studioMotorSupply(assembly)! } : undefined,
    kit
      ? drivePoint(selected, { motor: 'kit' }, world.physics, world.field.surface, 7.4)
      : undefined,
  );
  const advance = (ticks: number, speed = 0) => {
    for (let i = 0; i < ticks; i++) sim.step(speed, speed);
    return sim.read();
  };
  return Object.assign(advance, sim);
}
function up(state: Sample) {
  const [x, y] = state.chassis!.rotation;
  return 1 - 2 * (x * x + y * y);
}
function speed(state: Sample) {
  const { velocityXMetersPerSecond: x, velocityYMetersPerSecond: y } = state.robotVelocity;
  return Math.hypot(x, y, state.chassis!.velocityZMetersPerSecond);
}
function stopped(before: Sample, after: Sample) {
  expect(speed(after)).toBe(0);
  expect(after.chassis!.spin).toEqual([0, 0, 0]);
  expect(after.bodies).toEqual(before.bodies);
  expect(after.balls).toEqual(before.balls);
  for (const side of ['left', 'right'] as const) {
    const wheel = before.drive![side];
    expect(after.drive![side]).toMatchObject({
      rpm: 0,
      turns: wheel.turns,
      workJ: wheel.workJ,
      forceN: 0,
      torqueNm: 0,
      slipping: false,
      slipMetersPerSecond: 0,
      lateralForceN: 0,
      lateralSliding: false,
    });
  }
}
describe('H1 large test ground', () => {
  it.each([
    ['user', true],
    ['round', true],
    ['round', false],
  ] as const)(
    'arrests a roof slide without wheel traction and rights %s in place (kit = %s)',
    (model, kit) => {
      const go = ground(5.05, 0, {}, model, 4.46, kit);
      const fallen = go(200, 0.42);
      expect(up(fallen)).toBeLessThan(-0.75);
      expect(speed(fallen)).toBeGreaterThan(0.1);
      // A round roof can rock onto a different edge before the final rest.
      // Bound the entire slide, including motion before it rocks back.
      let resting = fallen;
      let farthest = 0;
      for (let i = 0; i < 200; i++) {
        resting = go.step(0.42, 0.42);
        farthest = Math.max(
          farthest,
          Math.hypot(
            resting.pose.xMeters - fallen.pose.xMeters,
            resting.pose.yMeters - fallen.pose.yMeters,
          ),
        );
      }
      expect(farthest).toBeLessThan(0.05);
      expect(speed(resting)).toBeLessThan(0.001);
      expect(Math.hypot(...resting.chassis!.spin)).toBeLessThan(0.015);
      const before = go(100, 0.42);
      expect(before.pose.xMeters).toBeCloseTo(resting.pose.xMeters, 5);
      expect(before.drive!.left.rpm).toBeGreaterThan(40);
      expect(before.drive!.left.tractionN! + before.drive!.right.tractionN!).toBe(0);
      go.rightRobot();
      const after = go.read();
      stopped(before, after);
      expect(up(after)).toBeCloseTo(1, 8);
      expect(after.pose.xMeters).toBeCloseTo(before.pose.xMeters, 10);
      expect(after.pose.yMeters).toBeCloseTo(before.pose.yMeters, 10);
      expect(after.pose.headingRadians).toBeCloseTo(before.pose.headingRadians, 10);
      const run = go(60, 0.25);
      expect(run.drive!.left.contact).toBe(true);
      expect(speed(run)).toBeGreaterThan(0.05);
    },
  );
  it.each([0.5, 1.5])('holds a %s kg TT on the downhill ramp with the 7.4 V kit', (robotMassKg) => {
    const advance = ground(
      5.9,
      Math.PI / 2,
      { massSource: 'manual', robotMassKg, stopMode: 'brake' },
      'user',
      4.25,
      true,
    );
    const moving = advance(80, 0.3);
    const braking = advance(220);
    expect(speed(moving)).toBeGreaterThan(0.3);
    expect(braking.pose.yMeters - moving.pose.yMeters).toBeGreaterThan(0.03);
    expect(braking.pose.yMeters - moving.pose.yMeters).toBeLessThan(0.2);
    expect(speed(braking)).toBeLessThan(0.001);
    expect(advance(100).pose.yMeters).toBeCloseTo(braking.pose.yMeters, 5);
    const manual = advance(60, 0.3);
    expect(speed(manual)).toBeGreaterThan(0.1);
    advance.stopDrive();
    const after = advance.read();
    stopped(manual, after);
    expect(after.pose).toEqual(manual.pose);
    expect(after.chassis!.rotation).toEqual(manual.chassis!.rotation);
    advance.rightRobot();
    const upright = advance.read();
    expect(up(upright)).toBeCloseTo(1 / Math.hypot(1, 0.125), 8);
    expect(upright.pose.yMeters).toBeCloseTo(manual.pose.yMeters, 9);
    expect(upright.chassis!.centerZMeters).toBeGreaterThan(0.14);
  });
  it('retains the old TT force limit and rolls downhill under a 1.5 kg load', () => {
    const go = (robotMassKg: number) =>
      ground(5.9, Math.PI / 2, { massSource: 'manual', robotMassKg, stopMode: 'brake' });
    const light = go(0.5),
      heavy = go(1.5);
    const a = light(80, 0.3),
      b = heavy(80, 0.3);
    expect(light(220).pose.yMeters - a.pose.yMeters).toBeLessThan(0.06);
    const rolling = heavy(95);
    expect(rolling.drive!.left.slipping).toBe(false);
    expect(rolling.drive!.left.rpm).toBeGreaterThan(100);
    expect(rolling.drive!.left.torqueNm).toBeCloseTo(
      -0.0325 * terrain.physics.maxWheelForceNewton,
      8,
    );
    const stopped = heavy(300);
    expect(stopped.pose.yMeters - b.pose.yMeters).toBeGreaterThan(0.4);
    expect(speed(stopped)).toBeLessThan(0.001);
  });
  it('drives over both 10 cm steps and back down on the complete H1 field', () => {
    const go = ground(2.35, Math.PI / 2, {}, 'user', 4.25, true);
    const base = go.read().chassis!.centerZMeters;
    let previous = base,
      peak = 0,
      jump = 0;
    let s = go.read();
    for (let i = 0; i < 2700 && s.pose.yMeters < 7.6; i++) {
      s = go(1, 0.45);
      const z = s.chassis!.centerZMeters;
      peak = Math.max(peak, z - base);
      jump = Math.max(jump, Math.abs(z - previous));
      previous = z;
    }
    expect(s.pose.yMeters).toBeGreaterThanOrEqual(7.6);
    expect(s.pose.xMeters).toBeCloseTo(4.25, 1);
    expect(peak).toBeCloseTo(0.2, 2);
    expect(jump).toBeLessThan(0.002);
    expect(s.chassis!.centerZMeters).toBeCloseTo(base, 3);
  }, 15000);
  it.each([
    [4.6, 5.05, /опора/],
    [3.67, 3.55, /препятствие/],
  ] as const)('refuses unsafe placement at %s, %s without changing the state', (x, y, error) => {
    const go = ground(y, 0, {}, 'user', x);
    const before = go.read();
    expect(() => go.rightRobot()).toThrow(error);
    expect(go.read()).toEqual(before);
  });
});
it('holds a passive roof on a bank and recovers onto the slope', () => {
  const ramp = {
    id: 'bank',
    xMeters: 4.575,
    yMeters: 4.25,
    widthMeters: 1.6,
    heightMeters: 1.6,
    verticalHeightMeters: 0.2,
    appearance: { variantId: 'ramp-30', material: 'wood' as const, color: '#223344' },
  };
  const deck = {
    ...ramp,
    id: 'launch',
    xMeters: 3.575,
    widthMeters: 1,
    verticalHeightMeters: 0.3,
    appearance: { ...ramp.appearance, variantId: 'platform-30' },
  };
  const go = ground(5.05, 0, {}, 'round', 4.46, true, {
    ...terrain.field,
    obstacles: [ramp, deck],
    bodies: [],
    balls: [],
  });
  const settled = go(400, 0.42);
  expect(up(settled)).toBeLessThan(-0.9);
  const before = go(200, 0.42);
  expect(speed(before)).toBeLessThan(0.001);
  expect(Math.hypot(...before.chassis!.spin)).toBeLessThan(0.015);
  expect(before.pose.yMeters).toBeCloseTo(settled.pose.yMeters, 5);
  go.rightRobot();
  const upright = go.read();
  stopped(before, upright);
  expect(up(upright)).toBeCloseTo(1 / Math.hypot(1, 0.125), 8);
  expect(upright.pose.headingRadians).toBeCloseTo(before.pose.headingRadians, 9);
});
it('releases the EV3 fork without lifting or moving its load on recovery', () => {
  const base = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
  const robot = studioRobotGeometry({ version: 1, selected: 'ev3', arms: {} });
  const load = {
    ...createRoboticsBody('box', 'load', {
      xMeters: 0.6,
      yMeters: 0.25 + robot.bodyLengthMeters / 2 + 0.023,
    }),
    kind: 'box' as const,
    massKg: 0.04,
    widthMeters: 0.04,
    depthMeters: 0.04,
    heightMeters: 0.04,
  };
  const sim = createSpatialPhysics(
    {
      ...base,
      robot,
      initialPose: { xMeters: 0.6, yMeters: 0.25, headingRadians: Math.PI / 2 },
      field: { ...base.field, balls: [], bodies: [load] },
    },
    'ev3',
  );
  sim.setLift(0);
  for (let i = 0; i < 100; i++) sim.step(0, 0);
  for (let i = 0; i < 110; i++) sim.step(0.0176, 0.0176);
  sim.setLift(70);
  for (let i = 0; i < 200; i++) sim.step(0, 0);
  const before = sim.read();
  expect(before.drive!.lift!.carried).toBe('load');
  sim.stopDrive();
  expect(sim.read().drive!.lift).toMatchObject({ degrees: 70, target: 70, carried: 'load' });
  sim.rightRobot();
  const after = sim.read();
  stopped(before, after);
  expect(after.drive!.lift!.carried).toBeUndefined();
  expect(after.drive!.lift!.degrees).toBe(105);
  expect(after.drive!.lift!.loadKg).toBe(0);
});
