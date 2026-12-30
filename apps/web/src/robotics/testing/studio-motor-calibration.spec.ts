import { describe, expect, it } from 'vitest';
import {
  createStudioRoboticsProject,
  nominalMotor,
  studioRobotGeometry,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { createStudioAxle } from '@asa-lab/robotics/runtime';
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
