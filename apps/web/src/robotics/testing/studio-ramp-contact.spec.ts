import { describe, expect, it } from 'vitest';
import { createStudioRoboticsProject, studioRobotGeometry } from '@asa-lab/robotics/document';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import { toRoboticsWebProject } from '../robotics-project';
import { createCopy, updateRover } from '../studio-garage';
import { studioFields, studioScene } from '../studio-field-library';
import { createMechanicalSession } from '../use-mechanical-playback';
import { createStudioEmptyField, setRoboticsPhysicsMode } from '../world';

const campus = studioScene(studioFields.find((template) => template.id === 'campus-v24')!);
const terrain = setRoboticsPhysicsMode({ ...createStudioEmptyField(), ...campus }, 'spatial');
const project = toRoboticsWebProject(createStudioRoboticsProject(terrain));

function approach(
  selected: 'ev3' | 'user' | 'round',
  xMeters: number,
  yMeters: number,
  direction: 1 | -1 = 1,
  lift?: 'lowered' | 'carrying',
  weighed?: { power: number; mass: number; grip?: number },
) {
  const studioAssembly = { ...project.studioAssembly!, selected };
  const robot = studioRobotGeometry(studioAssembly);
  const cube = {
    id: 'payload',
    kind: 'box' as const,
    xMeters,
    yMeters: yMeters + direction * (robot.bodyLengthMeters / 2 + 0.023),
    widthMeters: 0.04,
    depthMeters: 0.04,
    heightMeters: 0.04,
    massKg: 0.06,
    headingRadians: 0,
    contactFrictionCoefficient: 0.5,
    slidingFrictionCoefficient: 0.3,
    restitution: 0,
  };
  const carrying = lift === 'carrying';
  const world = {
    ...terrain,
    ...(weighed
      ? {
          physics: { ...terrain.physics, massSource: 'manual' as const, robotMassKg: weighed.mass },
        }
      : {}),
    robot,
    initialPose: { xMeters, yMeters, headingRadians: (direction * Math.PI) / 2 },
    field: carrying
      ? { ...terrain.field, bodies: [cube, ...terrain.field.bodies] }
      : weighed?.grip !== undefined
        ? { ...terrain.field, surfaceTuning: { grip: weighed.grip } }
        : terrain.field,
  };
  const source = lift
    ? 'motors.lift(0)\nwait(0.3)\n' +
      (carrying
        ? 'motors.wheels(12, 12)\nwait(0.2)\nmotors.stop()\nmotors.lift(70)\nwait(0.4)\n'
        : '') +
      'while True:\n    if key("up"):\n        drive(55)\n    else:\n        stop()'
    : 'if key("up"):\n    drive(' + (weighed?.power ?? 55) + ')';
  const keys = new Set<string>();
  const run = createMechanicalSession(
    { ...project, world, studioAssembly, studioDrive: { active: true, mode: 'python', source } },
    { keys },
  );
  run(0);
  keys.add('ArrowUp');
  return (ms: number) => run(ms * 1000).state;
}

describe('campus-v24 approaches with the stock kits', () => {
  it.each([
    ['ev3', 6000],
    ['user', 3700],
    ['round', 9000],
  ] as const)(
    'takes a weighed 1.5 kg %s down the two H1 grades without leaving the lane',
    (model, ms) => {
      const run = approach(model, 4.25, 4.95, 1, undefined, { mass: 1.5, power: 100 });
      const start = run(0);
      let maxDeviation = 0;
      for (let t = 100; t <= ms; t += 100) {
        const sample = run(t);
        maxDeviation = Math.max(maxDeviation, Math.abs(sample.pose.xMeters - 4.25));
        expect(sample.haltReason).toBeNull();
      }
      const end = run(ms);
      expect(end.pose.yMeters).toBeGreaterThan(7.5);
      expect(maxDeviation).toBeLessThan(0.25);
      expect(end.chassis!.centerZMeters - start.chassis!.centerZMeters).toBeCloseTo(-0.2, 2);
    },
    20000,
  );
  it.each(['user', 'round', 'ev3'] as const)(
    'distinguishes insufficient torque from wheelspin for %s on H1',
    (model) => {
      const climb = (power: number, grip?: number) =>
        approach(model, 4.25, 2.35, 1, undefined, {
          mass: 1.5,
          power,
          ...(grip !== undefined ? { grip } : {}),
        })(4000);
      const slow = climb(25);
      const full = climb(100);
      expect(full.pose.yMeters).toBeGreaterThan(3.1);
      expect(full.pose.yMeters).toBeGreaterThan(slow.pose.yMeters + 0.35);
      expect(slow.drive!.left.stalled).toBe(model !== 'ev3');
      const ice = climb(55, 0.06);
      expect(ice.pose.yMeters).toBeLessThan(2.7);
      expect(ice.drive!.left.slipping).toBe(true);
      expect(ice.drive!.left.rpm).toBeGreaterThan(30);
    },
    30000,
  );
  it('drives the EV3 onto the first H1 deck under keyboard power', () => {
    const run = approach('ev3', 4.25, 2.35);
    const start = run(0);
    const deck = run(4500);
    expect(deck.haltReason).toBeNull();
    expect(deck.pose.xMeters).toBeCloseTo(4.25, 2);
    expect(deck.pose.yMeters).toBeGreaterThan(3.41);
    expect(deck.chassis!.centerZMeters - start.chassis!.centerZMeters).toBeCloseTo(0.1, 3);
    expect(deck.drive!.left.contact && deck.drive!.right.contact).toBe(true);
  }, 15000);

  it.each([1, -1] as const)(
    'takes a real 60 g payload up the 15° slope from direction %i',
    (direction) => {
      const run = approach('ev3', 7.4, direction > 0 ? 6.3 : 8.9, direction, 'carrying');
      const pickup = run(1000);
      expect(pickup.drive!.lift).toMatchObject({ carried: 'payload', loadKg: 0.06 });
      const deck = run(6100);
      expect(deck.haltReason).toBeNull();
      expect(Math.abs(deck.pose.yMeters - 7.6)).toBeLessThan(0.14);
      expect(deck.chassis!.centerZMeters - pickup.chassis!.centerZMeters).toBeCloseTo(0.18756, 3);
      expect(deck.drive!.lift!.carried).toBe('payload');
      expect(
        deck.bodies!.find((body) => body.id === 'payload')!.spatial!.centerZMeters,
      ).toBeGreaterThan(0.26);
    },
    20000,
  );

  it('clears the 10° transition with a lowered fork but strikes the 15° ramp', () => {
    const clear = approach('ev3', 6.3, 6.3, 1, 'lowered')(3200);
    const blocked = approach('ev3', 7.4, 6.3, 1, 'lowered')(3200);
    expect(clear.drive!.lift!.degrees).toBe(0);
    expect(clear.pose.yMeters).toBeGreaterThan(6.9);
    expect(blocked.drive!.lift!.degrees).toBe(0);
    expect(blocked.pose.yMeters).toBeLessThan(6.7);
    expect(blocked.drive!.left.rpm).toBeGreaterThan(60);
  }, 20000);

  it.each(['user', 'round'] as const)(
    'retains lateral friction when %s spins on the smooth 15° ramp',
    (model) => {
      const run = approach(model, 7.4, 6.55);
      let sideways = 0;
      for (let ms = 100; ms <= 5000; ms += 100) {
        const state = run(ms);
        expect(Math.abs(state.pose.xMeters - 7.4)).toBeLessThan(0.16);
        for (const wheel of [state.drive!.left, state.drive!.right]) {
          const force = Math.hypot(wheel.forceN!, wheel.lateralForceN!);
          expect(force).toBeLessThanOrEqual(wheel.tractionN! + 1e-8);
          if (wheel.slipping) sideways = Math.max(sideways, Math.abs(wheel.lateralForceN!));
        }
      }
      expect(sideways).toBeGreaterThan(0.001);
      expect(run(5000).pose.yMeters).toBeLessThan(7.4);
    },
    20000,
  );
});

it('checks the actual EV3 sensor housings, the narrow S4 lug and the optional S2', () => {
  const base = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
  function probe(forward: number, left: number, height: number, s2 = true) {
    // A 10 mm gauge placed under a specific part of the parked chassis.
    const gauge = {
      id: 'gauge',
      xMeters: 0.6 + forward - 0.005,
      yMeters: 0.5 + left - 0.005,
      widthMeters: 0.01,
      heightMeters: 0.01,
      verticalHeightMeters: height,
    };
    const world = {
      ...base,
      robot: studioRobotGeometry({ version: 1, selected: 'ev3', arms: {} }),
      initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
      field: { ...base.field, obstacles: [gauge] },
    };
    return createSpatialPhysics(world, 'ev3', false, undefined, undefined, s2).rightRobot;
  }
  expect(probe(0.062, 0.059, 0.02)).not.toThrow();
  expect(probe(0.042, 0.059, 0.02)).toThrow(/препятствие/);
  expect(probe(0.042, 0.059, 0.02, false)).not.toThrow();
  expect(probe(0.042, -0.059, 0.02, false)).toThrow(/препятствие/);
  expect(probe(0.024, 0, 0.012)).toThrow(/препятствие/);
  expect(probe(0.024, 0.022, 0.012)).not.toThrow();
});

it('drives off a ramp onto a fixed box without a second sliding brake at the wheel', () => {
  const studioAssembly = { ...project.studioAssembly!, selected: 'user' as const };
  const base = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
  const obstacle = {
    id: 'ramp',
    xMeters: 0.4,
    yMeters: 0.29,
    widthMeters: 0.4,
    heightMeters: 0.1,
    verticalHeightMeters: 0.01,
    appearance: { variantId: 'ramp-30', material: 'wood' as const, color: '#223344' },
  };
  const platform = {
    kind: 'box' as const,
    fixed: true,
    id: 'deck',
    xMeters: 0.6,
    yMeters: 0.64,
    widthMeters: 0.45,
    depthMeters: 0.5,
    heightMeters: 0.01,
    massKg: 0.2,
    headingRadians: 0,
    contactFrictionCoefficient: 0.7,
    slidingFrictionCoefficient: 0.25,
    restitution: 0,
  };
  const world = {
    ...base,
    robot: studioRobotGeometry(studioAssembly),
    initialPose: { xMeters: 0.6, yMeters: 0.25, headingRadians: Math.PI / 2 },
    field: { ...base.field, obstacles: [obstacle], bodies: [platform], surface: 'smooth' as const },
  };
  const run = createMechanicalSession({
    ...project,
    world,
    studioAssembly,
    studioDrive: { active: true, mode: 'python', source: 'drive(55)\nwait(2)' },
  });
  const start = run(0).state;
  const end = run(1700000).state;
  expect(end.pose.yMeters).toBeGreaterThan(0.75);
  expect(end.chassis!.centerZMeters - start.chassis!.centerZMeters).toBeCloseTo(0.01, 3);
  expect(end.trail.at(-1)?.surfaceZMeters).toBeCloseTo(0.01, 5);
  expect(end.drive!.left.slipping).toBe(false);
});

it.each([
  { motor: 'kit', forward: 0.06643904, lateral: 0.00001145 },
  { motor: 'studio', forward: 0.0622513, lateral: 0.00003538 },
  { motor: undefined, forward: 0.0622513, lateral: 0.00003538 },
] as const)(
  'keeps the signed drift of the saved N20 ($motor) with an M3 screw at all four headings',
  ({ motor, forward, lateral }) => {
    const base = toRoboticsWebProject(createStudioRoboticsProject());
    const copy = createCopy({ ...base.studioAssembly!, selected: 'round' }, 'N20', 'round', false);
    const settings = { ...copy.rovers!.round };
    if (motor) settings.calibration = { motor };
    else delete settings.calibration;
    const studioAssembly = updateRover(copy, 'round', {
      ...settings,
      fittings: [{ id: 'm3-1', type: 'screw8', x: 18.5, y: 0, z: -49 }],
    });
    const robot = studioRobotGeometry(studioAssembly);
    const source = 'motors.wheels(40,40)\nwait(0.7)\nmotors.stop()';
    for (const headingRadians of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const initialPose = { ...base.world.initialPose, headingRadians };
      const run = createMechanicalSession({
        ...base,
        world: { ...base.world, robot, initialPose },
        studioAssembly,
        studioDrive: { active: true, mode: 'python', source },
      });
      run(0);
      const { state, finished } = run(1800000);
      expect(finished).toBe(true);
      expect(state.haltReason).toBeNull();
      const x = state.pose.xMeters - initialPose.xMeters;
      const y = state.pose.yMeters - initialPose.yMeters;
      const c = Math.cos(headingRadians),
        s = Math.sin(headingRadians);
      expect(x * c + y * s).toBeCloseTo(forward, 7);
      expect(y * c - x * s).toBeCloseTo(lateral, 7);
    }
  },
);
