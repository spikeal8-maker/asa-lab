import { describe, expect, it } from 'vitest';
import {
  createStudioRoboticsProject,
  studioRobotGeometry,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { createStudioAxle } from '@asa-lab/robotics/runtime';
import { toRoboticsWebProject, type RoboticsProject } from '../robotics-project';
import { createMechanicalSession } from '../use-mechanical-playback';
import { parseStudioText } from '../studio-text';
import { driveAssembly } from '../studio-dynamics';
import {
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  type RoboticsFieldSurface,
  type RoboticsPhysicsParameters,
} from '../world';

type Model = 'user' | 'round' | 'ev3';
const models = ['user', 'round', 'ev3'] as const;
const start = { xMeters: 0.6, yMeters: 0.25, headingRadians: Math.PI / 2 };
const source = 'drive(35)\nwait(1)\nstop()';
const push = 'power(55)\ngo(50)\nstop()';
function scene(
  selected: Model,
  options: {
    surface?: RoboticsFieldSurface;
    mode?: 'spatial' | 'dynamic' | 'educational';
    pack?: string;
    program?: string;
    physics?: Partial<RoboticsPhysicsParameters>;
    loadKg?: number;
    fixed?: boolean;
  } = {},
): RoboticsProject {
  const assembly: StudioAssemblyDocument = {
    version: 1,
    selected,
    arms: {},
    ...(options.pack ? { rovers: { [selected]: { parts: { drivePack: options.pack } } } } : {}),
  };
  const base = setRoboticsPhysicsMode(createStudioEmptyField(), options.mode ?? 'spatial');
  const bodies = options.loadKg
    ? [
        {
          id: 'box',
          kind: 'box' as const,
          xMeters: 0.6,
          yMeters: 0.445,
          widthMeters: 0.15,
          depthMeters: 0.06,
          heightMeters: 0.08,
          headingRadians: 0,
          massKg: options.loadKg,
          fixed: options.fixed ?? false,
          restitution: 0,
          contactFrictionCoefficient: 0.45,
          slidingFrictionCoefficient: 0.25,
        },
      ]
    : [];
  return {
    ...toRoboticsWebProject(createStudioRoboticsProject()),
    studioAssembly: assembly,
    world: {
      ...base,
      robot: studioRobotGeometry(assembly),
      initialPose: start,
      field: { ...base.field, bodies, surface: options.surface ?? 'wood' },
      physics: { ...base.physics, ...options.physics },
    },
    studioDrive: { active: true, mode: 'python', source: options.program ?? source },
  };
}
type Trace = ReturnType<ReturnType<typeof createMechanicalSession>>;
function distance(result: Trace) {
  expect(result.state.haltReason).toBeFalsy();
  return result.state.pose.yMeters - start.yMeters;
}
const sample = (p: RoboticsProject, us = 3_000_000) => createMechanicalSession(p)(us);

describe.each(models)('Ground and load · %s', (model) => {
  it.each(['dynamic', 'spatial'] as const)(
    'loses more shaft work on carpet than on a smooth surface in %s',
    (mode) => {
      const roll = (surface: RoboticsFieldSurface) => {
        const run = createMechanicalSession(scene(model, { surface, mode }));
        const s = run(900_000).state.drive!.left;
        expect(s.contact && !s.slipping).toBe(true);
        expect(s.torqueNm).toBeGreaterThan(0);
        expect(s.rollingLossJ).toBeGreaterThan(0);
        expect(s.workJ).toBeGreaterThan(s.rollingLossJ!);
        const end = run(3_000_000);
        expect(end.finished).toBe(true);
        return { delta: distance(end), torque: s.torqueNm, loss: s.rollingLossJ! };
      };
      const smooth = roll('smooth'),
        wood = roll('wood'),
        carpet = roll('carpet');
      for (const [a, b] of [
        [smooth, wood],
        [wood, carpet],
      ] as const) {
        expect(a.delta).toBeGreaterThan(b.delta);
        expect(a.torque).toBeLessThan(b.torque);
        expect(a.loss).toBeLessThan(b.loss);
      }
    },
  );
  it('separates a tyre with no grip from a loaded motor stopped against a wall', () => {
    const spin = sample(scene(model, { physics: { tireFrictionCoefficient: 0 } }), 500_000);
    expect(Math.abs(distance(spin))).toBeLessThan(0.0001);
    const free = spin.state.drive!.left;
    expect(free).toMatchObject({ slipping: true, stalled: false, forceN: 0, rollingLossJ: 0 });
    expect(free.rpm).toBeGreaterThan(20);
    const stopped = sample(
      scene(model, { program: 'drive(55)\nwait(3)\nstop()', loadKg: 0.5, fixed: true }),
      2_200_000,
    );
    expect(distance(stopped)).toBeLessThan(0.1);
    const motor = stopped.state.drive!.left;
    expect(motor.stalled).toBe(true);
    expect(motor.slipping).toBe(false);
    expect(motor.torqueNm).toBeGreaterThan(free.torqueNm);
    expect(Math.abs(motor.powerW)).toBeLessThan(0.001);
    expect(stopped.state.bodies![0]!.yMeters).toBeCloseTo(0.445, 8);
  });
  it('reaches the encoder goal while pushing a movable 180 g box and reports a fixed obstruction', () => {
    const p = scene(model, { loadKg: 0.18, program: push });
    const run = createMechanicalSession(p);
    const moving = run(1_400_000);
    const brake = run(9_000_000);
    expect(brake.finished).toBe(true);
    expect(Math.abs(distance(brake) - 0.5)).toBeLessThan(0.0025);
    expect(brake.state.bodies![0]!.yMeters).toBeGreaterThan(0.8);
    expect(moving.state.drive!.left.torqueNm).toBeGreaterThan(0.003);
    expect(moving.state.leftRpm).toBeLessThanOrEqual(
      { user: 200, round: 140, ev3: 160 }[model] * 0.55,
    );
    expect(() =>
      sample(scene(model, { loadKg: 0.18, program: push, fixed: true }), 6_000_000),
    ).toThrow(/препятствия/);
  }, 20000);
  it('supports manual mass when the assembly would be lighter', () => {
    const normal = scene(model, { surface: 'carpet' }),
      heavy = scene(model, {
        surface: 'carpet',
        physics: { massSource: 'manual', robotMassKg: 1.5 },
      });
    const a = sample(normal, 900_000),
      b = sample(heavy, 900_000);
    expect(distance(b)).toBeLessThan(distance(a));
    expect(b.state.drive!.left.loadN!).toBeGreaterThan(a.state.drive!.left.loadN!);
    expect(b.state.drive!.left.rpm).toBeLessThan(a.state.drive!.left.rpm);
  });
});
it.each(['tt-4wd', 'tt-6wd', 'n20-4wd', 'n20-6wd'])(
  'shares the load and loss across every axle in %s',
  (pack) => {
    const model = pack.startsWith('tt') ? 'user' : 'round';
    const p = scene(model, { surface: 'carpet', loadKg: 0.18, pack, program: push });
    const run = createMechanicalSession(p);
    const before = run(100_000).state.drive!;
    const moving = run(1_400_000).state.drive!;
    expect(moving.axles).toHaveLength(pack.endsWith('4wd') ? 2 : 3);
    const axles = moving.axles!;
    for (const side of ['left', 'right'] as const) {
      const wheels = axles.map((a) => a[side]);
      expect(wheels.every((w) => w.rollingLossJ! > 0)).toBe(true);
      expect(moving[side].rollingLossJ).toBeCloseTo(
        wheels.reduce((sum, w) => sum + w.rollingLossJ!, 0),
        9,
      );
      expect(moving[side].powerW).toBeCloseTo(
        wheels.reduce((sum, w) => sum + w.powerW, 0),
        9,
      );
    }
    expect(before.left.loadN! + before.right.loadN!).toBeCloseTo(
      9.81 * driveAssembly(p.studioAssembly)!.mass,
      1,
    );
    const end = run(10_000_000);
    expect(end.finished).toBe(true);
    expect(Math.abs(distance(end) - 0.5)).toBeLessThan(0.0025);
    expect(end.state.bodies![0]!.yMeters).toBeGreaterThan(0.8);
  },
);
it('reproduces loaded encoder motion across editors and frame rates', () => {
  const p = scene('user', { program: push, loadKg: 0.18 });
  const expected = sample(p, 6_000_000);
  const workspace = parseStudioText(push, false);
  for (const mode of ['blocks', 'cpp'] as const) {
    const run = createMechanicalSession({
      ...p,
      studioDrive: {
        active: true,
        mode,
        source: '',
        ...(mode === 'blocks' ? { workspace } : { cppSource: 'power(55); go(50); stop();' }),
      },
    });
    for (let us = 0; us < 5_000_000; us += 37_853) run(us);
    expect(run(6_000_000)).toEqual(expected);
  }
});
it('does no rolling work in air', () => {
  const field = createStudioEmptyField();
  const spin = (surface: RoboticsFieldSurface) => {
    const motor = createStudioAxle(
      'user',
      { ...field, field: { ...field.field, surface } },
      undefined,
      1,
      7.4,
    );
    for (let i = 0; i < 100; i++) {
      motor.force(0.25, 0, 0, 0.005, 0);
      motor.observe(0, 0.005);
    }
    expect(motor.force(0.25, 0, 0, 0.005, 0)).toBe(0);
    return motor.observe(0, 0.005);
  };
  const a = spin('smooth');
  expect(a.rpm).toBeGreaterThan(0);
  expect(a.rollingLossJ).toBe(0);
  expect(spin('carpet')).toEqual(a);
});

it('keeps the educational EV3 velocity source independent of rolling resistance', () => {
  const snapshot = (surface: RoboticsFieldSurface) =>
    sample(scene('ev3', { mode: 'educational', surface, program: push }), 700_000).state;
  const a = snapshot('wood'),
    b = snapshot('carpet');
  expect(a.pose.yMeters).toBeGreaterThan(start.yMeters);
  expect(b.pose).toEqual(a.pose);
  expect(b.leftRpm).toEqual(a.leftRpm);
});
