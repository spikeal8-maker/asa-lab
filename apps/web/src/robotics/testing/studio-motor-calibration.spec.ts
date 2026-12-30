import { describe, expect, it } from 'vitest';
import {
  createStudioRoboticsProject,
  drivePoint,
  kitMotor,
  nominalMotor,
  tyrePoint,
  type StudioDriveCalibration,
  studioRobotGeometry,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { createSpatialPhysics, createStudioAxle } from '@asa-lab/robotics/runtime';
import { toRoboticsWebProject, parseRoboticsProject } from '../robotics-project';
import { createMechanicalSession } from '../use-mechanical-playback';
import {
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  parseRoboticsWorldDocument,
  type CalibratedMotor,
  type RoboticsPhysicsParameters,
} from '../world';

function project(
  selected: CalibratedMotor,
  physics: Partial<RoboticsPhysicsParameters>,
  source: string,
  pack?: string,
) {
  const studioAssembly: StudioAssemblyDocument = {
    version: 1,
    selected,
    arms: {},
    ...(pack ? { rovers: { [selected]: { parts: { drivePack: pack } } } } : {}),
  };
  const w = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
  return {
    ...toRoboticsWebProject(createStudioRoboticsProject()),
    studioAssembly,
    world: {
      ...w,
      initialPose: { xMeters: 0.6, yMeters: 0.3, headingRadians: Math.PI / 2 },
      robot: studioRobotGeometry(studioAssembly),
      physics: { ...w.physics, ...physics },
    },
    studioDrive: { active: true, mode: 'python' as const, source },
  };
}
const run = 'drive(40)\nwait(1)\nstop()';
const measured = { freeRpm: 130, stallMilliNm: 85 };
const calibrated = {
  user: measured,
  round: { freeRpm: 115, stallMilliNm: 42 },
  ev3: { freeRpm: 150, stallMilliNm: 350 },
};
it('persists independent kit measurements and coast in a saved project', () => {
  const p = project('user', { motors: calibrated, stopMode: 'coast' }, run);
  const loaded = parseRoboticsProject(JSON.parse(JSON.stringify(p)));
  expect(loaded).toMatchObject({
    ok: true,
    project: { world: { physics: { motors: calibrated, stopMode: 'coast' } } },
  });
});
it.each([
  { motors: null },
  { motors: { other: measured } },
  { motors: { user: { freeRpm: 0, stallMilliNm: 85 } } },
  { motors: { round: { freeRpm: 451, stallMilliNm: 50 } } },
  { motors: { ev3: { freeRpm: 120, stallMilliNm: 0 } } },
  { motors: { user: { freeRpm: NaN, stallMilliNm: 150 } } },
  { motors: { user: { freeRpm: 120, stallMilliNm: '120' } } },
  { stopMode: 'idle' },
])('refuses invalid motor settings %j', (patch) => {
  const w = createStudioEmptyField();
  expect(parseRoboticsWorldDocument({ ...w, physics: { ...w.physics, ...patch } }).ok).toBe(false);
});
describe.each(['user', 'round', 'ev3'] as const)('Motor curve on %s', (model) => {
  it('scales free speed at the same duty and reaches the shaft torque limit at rest', () => {
    const p = project(
      model,
      { maxWheelForceNewton: 4, motors: { [model]: { freeRpm: 120, stallMilliNm: 30 } } },
      run,
    );
    const max = ((nominalMotor(model).freeRpm * Math.PI) / 30) * p.world.robot.wheelRadiusMeters;
    const loaded = createStudioAxle(model, p.world, undefined, 1, 7.6);
    const free = createStudioAxle(model, p.world, undefined, 1, 7.6);
    for (let i = 0; i < 350; i++) {
      loaded.force(max, 0, 20, 0.005);
      free.force(max, 0, 0, 0.005, 0);
      loaded.observe(0, 0.005);
      free.observe(0, 0.005);
    }
    expect(loaded.observe(0, 0.005).torqueNm).toBeCloseTo(0.03, 5);
    expect(free.observe(0, 0.005).rpm).toBeCloseTo(120, 2);
  });
  it('keeps elapsed time and distance commands distinct after calibration', () => {
    const simulate = (physics: Partial<RoboticsPhysicsParameters>, src: string) =>
      createMechanicalSession(project(model, physics, src))(12e6);
    const a = simulate({}, run),
      b = simulate({ motors: calibrated }, run);
    expect(a.finished && b.finished).toBe(true);
    expect(b.state.pose.yMeters).toBeLessThan(a.state.pose.yMeters);
    const c = simulate({ motors: calibrated }, 'power(55)\ngo(50)\nstop()');
    expect(c.finished).toBe(true);
    expect(Math.abs(c.state.pose.yMeters - 0.8)).toBeLessThan(0.0025);
    expect(simulate({ driveMode: 'ideal', motors: calibrated }, run).state.pose).toEqual(
      simulate({ driveMode: 'ideal' }, run).state.pose,
    );
  });
});
it('leaves measurements from the Arduino electrical model intact', () => {
  const motor = (physics: Partial<RoboticsPhysicsParameters>) => {
    const axle = createStudioAxle('user', project('user', physics, run).world);
    for (let i = 0; i < 55; i++) {
      axle.force(0.3, 0, 0, 0.005, 0);
      axle.observe(0, 0.005);
    }
    return axle.observe(0, 0.005);
  };
  expect(motor({ motors: calibrated, stopMode: 'coast' })).toEqual(motor({}));
});
it.each(['tt-4wd', 'tt-6wd', 'n20-4wd', 'n20-6wd'])(
  'calibrates every driven axle on %s',
  (pack) => {
    const model = pack.startsWith('tt') ? 'user' : 'round';
    const sample = (physics: Partial<RoboticsPhysicsParameters>) =>
      createMechanicalSession(project(model, physics, run, pack))(800000).state.drive!.axles!;
    const a = sample({}),
      b = sample({ motors: calibrated });
    expect(b.length).toBe(pack.endsWith('6wd') ? 3 : 2);
    for (const [i, pair] of b.entries())
      for (const side of ['left', 'right'] as const) {
        expect(pair[side].rpm).toBeGreaterThan(0);
        expect(pair[side].rpm).toBeLessThan(a[i]![side].rpm);
      }
  },
);

it('plans slow EV3 encoder moves from the measured shaft speed', () => {
  const physics = { motors: { ev3: { freeRpm: 20, stallMilliNm: 400 } } };
  const sim = createMechanicalSession(project('ev3', physics, 'power(35)\nwheel(1,720)\nstop()'));
  const moving = sim(14_000_000);
  expect(moving.finished).toBe(false);
  expect(moving.state.drive!.left.turns).toBeGreaterThan(1.35);
  const end = sim(26_000_000);
  expect(end.finished).toBe(true);
  expect(end.state.drive!.left.turns).toBeCloseTo(2, 2);
});

describe('Drive calibration at the output shaft', () => {
  const kit = { motor: 'kit' } as const;
  const { physics } = createStudioEmptyField();
  // Commands still use the original Studio RPM scale. Compare two real
  // shafts at full duty, one unloaded and one blocked without tyre slip.
  function bench(model: CalibratedMotor, supply: number, profile?: StudioDriveCalibration) {
    const { world } = project(model, {}, run);
    const point = drivePoint(model, profile, world.physics, 'wood', supply);
    const radius = world.robot.wheelRadiusMeters;
    const command = (nominalMotor(model).freeRpm * Math.PI * radius) / 30;
    function shaft(grip: number) {
      const axle = createStudioAxle(model, world, undefined, 1, supply, undefined, point);
      function tick() {
        const force = axle.force(command, 0, grip, 0.005, grip ? 2 : 0);
        return { ...axle.observe(0, 0.005), force };
      }
      for (let i = 0; i < 299; i++) tick();
      return tick();
    }
    return { point, free: shaft(0), blocked: shaft(20), radius };
  }

  // Adafruit 3777 measured no-load RPM and 0.4/0.8 kgf cm at 3/6 V.
  // SparkFun ROB-12125 specifies 12/25 ozf in at 6/12 V.
  // EV3 Large uses the low end of 160–170 rpm and 40 N cm at stall.
  it.each([
    ['user', 3, 120, 39.2266],
    ['user', 4.5, 185, 58.8399],
    ['user', 6, 250, 78.4532],
    ['round', 6, 140, 84.738622],
    ['round', 9, 205, 130.638709],
    ['round', 12, 270, 176.538795],
    ['ev3', 9, 160, 400],
  ] as const)(
    'resolves %s at %s V and applies the bridge drop only once',
    (model, volts, rpm, milliNm) => {
      const spec = kitMotor(model, volts);
      expect(spec.freeRpm).toBe(rpm);
      expect(spec.stallMilliNm).toBeCloseTo(milliNm, 5);
      const { point, free, blocked, radius } = bench(model, model === 'ev3' ? 0 : volts + 1.6, kit);
      expect(point!.voltage).toBeCloseTo(volts, 8);
      expect(free.rpm).toBeCloseTo(rpm, 2);
      expect(blocked.stalled).toBe(true);
      expect(blocked.torqueNm).toBeCloseTo(milliNm / 1000, 6);
      expect(blocked.force).toBeCloseTo(milliNm / 1000 / radius, 4);
    },
  );

  it.each(['user', 'round'] as const)('leaves %s passive below the bridge threshold', (model) => {
    for (const supply of [0, 1.6]) {
      const { point, blocked, free } = bench(model, supply, kit);
      expect(point).toMatchObject({ voltage: 0, stallMilliNm: 0, freeRpm: 0 });
      for (const wheel of [blocked, free]) {
        expect(wheel).toMatchObject({
          rpm: 0,
          torqueNm: 0,
          workJ: 0,
          utilization: 0,
          stalled: false,
        });
        expect(Math.abs(wheel.force)).toBe(0);
      }
    }
  });

  it('bounds operating voltage and scales manual 6 V measurements before limiting force', () => {
    expect(drivePoint('user', kit, physics, 'wood', 12)!.voltage).toBe(6);
    expect(drivePoint('round', kit, physics, 'wood', 18)!.voltage).toBe(12);
    const { point, free, blocked, radius } = bench('user', 4.6, {
      motor: measured,
      forceLimitN: 0.25,
    });
    expect(point!.stallMilliNm).toBeCloseTo(42.5);
    expect(free.rpm).toBeCloseTo(65, 2);
    expect(blocked.force).toBeCloseTo(0.25, 6);
    expect(blocked.torqueNm).toBeCloseTo(0.25 * radius, 6);
  });
  it('preserves the original 9 V Studio TT response when editing only tread stiffness', () => {
    const original = bench('user', 9);
    const tyre = bench('user', 9, { motor: 'studio', radialNPerMm: 30 });
    expect(original.point).toBeUndefined();
    expect(tyre.free).toEqual(original.free);
    expect(tyre.blocked).toEqual(original.blocked);
    expect(drivePoint('user', kit, { ...physics, driveMode: 'ideal' }, 'wood', 9)).toBeUndefined();
  });

  // Hurbain's 56 x 28 ZR Street wheelspin data, not a breakaway test.
  it.each([
    ['smooth', 0.72, 0.015],
    ['wood', 0.84, 0.025],
    ['carpet', 0.94, 0.05],
  ] as const)(
    'uses the measured EV3 grip and separate rolling estimate on %s',
    (surface, grip, rolling) => {
      expect(tyrePoint('ev3', surface, physics, kit)).toEqual({ grip, rolling });
      for (const id of ['user', 'round'] as const)
        expect(tyrePoint(id, surface, physics, kit)).toEqual(tyrePoint(id, surface, physics));
    },
  );
  it('uses the rolling coefficient once per unit of normal load', () => {
    const { world } = project('ev3', {}, run);
    function force(rolling: number) {
      const point = drivePoint(
        'ev3',
        { ...kit, surfaces: { wood: { grip: 0.8, rolling } } },
        physics,
        'wood',
        0,
      );
      const axle = createStudioAxle('ev3', world, undefined, 1, undefined, undefined, point);
      let force = 0;
      for (let i = 0; i < 10; i++) {
        force = axle.force(0.21, 0.21, 2.4, 0.005, 3);
        axle.observe(0.21, 0.005);
      }
      return force;
    }
    expect(force(0)).toBeCloseTo(0, 7);
    expect(force(0.04)).toBeCloseTo(-3 * 0.04 * Math.tanh(3), 7);
  });
  it('converts N/mm to contact stiffness and uses the selected tyre grip in 3D', () => {
    const { world } = project('ev3', {}, run);
    for (const radialNPerMm of [10, 30]) {
      const profile = { ...kit, radialNPerMm, surfaces: { wood: { grip: 0.31, rolling: 0.04 } } };
      expect(tyrePoint('ev3', 'smooth', physics, profile).grip).toBe(0.72);
      const point = drivePoint('ev3', profile, physics, 'wood', 0);
      const sim = createSpatialPhysics(world, 'ev3', false, undefined, point);
      for (let i = 0; i < 100; i++) sim.step(0, 0);
      const wheel = sim.read().drive!.left;
      expect(wheel.compressionMeters! * 1000 * radialNPerMm).toBeCloseTo(wheel.loadN!, 2);
      expect(wheel.tractionN).toBeCloseTo(0.31 * wheel.loadN!, 6);
    }
  });
});

it.each([0.005, 0.0025])('balances work with chassis and rotating wheel energy at dt=%s', (dt) => {
  const { world } = project('ev3', {}, run);
  const point = drivePoint('ev3', { motor: 'kit' }, world.physics, 'wood', 9);
  const mass = 0.25,
    radius = world.robot.wheelRadiusMeters;
  const axle = createStudioAxle('ev3', world, undefined, 1, undefined, mass, point);
  let v = 0;
  for (let i = 0; i < 10; i++) {
    const force = axle.force(0.01, v, 2, dt, 0);
    v += (force * dt) / mass;
    const sample = axle.observe(v, dt);
    const omega = (sample.rpm * Math.PI) / 30;
    expect(v).toBeGreaterThan(0);
    expect(sample.workJ).toBeCloseTo((mass * v * v + 0.035 * radius ** 2 * omega ** 2) / 2, 12);
  }
});
