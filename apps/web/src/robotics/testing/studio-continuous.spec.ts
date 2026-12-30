import { describe, expect, it } from 'vitest';
import { createStudioRoboticsProject, studioRobotGeometry } from '@asa-lab/robotics/document';
import { createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import { toRoboticsWebProject, type RoboticsProject } from '../robotics-project';
import { createStudioEmptyField, setRoboticsPhysicsMode } from '../world';
import { studioFields, studioScene } from '../studio-field-library';
import { openStudioTask } from '../studio-lessons';
import {
  createMechanicalSession,
  createPusherSession,
  type MechanicalExperiment,
} from '../use-mechanical-playback';

const start = { xMeters: 0.6, yMeters: 0.25, headingRadians: Math.PI / 2 };
const cargo = {
  kind: 'box',
  id: 'load',
  xMeters: 0.6,
  yMeters: 0.445,
  widthMeters: 0.15,
  depthMeters: 0.06,
  heightMeters: 0.08,
  massKg: 0.04,
  headingRadians: 0,
  contactFrictionCoefficient: 0.45,
  slidingFrictionCoefficient: 0.25,
  restitution: 0,
  fixed: false,
} as const;
function project(load = false): RoboticsProject {
  const studioAssembly = {
    version: 1,
    selected: 'user',
    arms: {},
    rovers: { user: { parts: {}, calibration: { motor: 'kit' } } },
  } as const;
  const world = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
  return {
    ...toRoboticsWebProject(createStudioRoboticsProject()),
    studioAssembly,
    world: {
      ...world,
      robot: studioRobotGeometry(studioAssembly),
      initialPose: start,
      field: { ...world.field, surface: 'wood', bodies: load ? [cargo] : [] },
    },
    studioDrive: { active: true, mode: 'python', source: 'if key("up"):\n    drive(55)' },
  };
}
describe('one physical scene across program runs', () => {
  it('continues reading controls after 40 seconds without skipping physics steps', () => {
    const p = project(),
      keys = new Set<string>();
    const run = createMechanicalSession(p, { keys });
    const idle = run(41000000);
    expect(idle.finished).toBe(false);
    expect(idle.state.physicsAtMicroseconds).toBe(41000000);
    keys.add('ArrowUp');
    const moved = run(41400000).state;
    expect(moved.haltReason).toBeNull();
    expect(moved.pose.yMeters).toBeGreaterThan(idle.state.pose.yMeters + 0.05);
    keys.clear();
    const rest = run(43000000);
    expect(rest.state.atMicroseconds).toBe(43000000);
    expect(rest.finished).toBe(false);
    expect(Math.abs(rest.state.leftRpm)).toBeLessThan(1);
  }, 45000);

  it('keeps cargo, pose, turns and the elapsed clock until full reset', () => {
    const p = project(true),
      experiment: MechanicalExperiment = {};
    const input = { keys: new Set(['ArrowUp']) };
    const run = createMechanicalSession(p, input, undefined, undefined, experiment);
    const moving = run(650000).state;
    const stopped = (experiment.state = experiment.runtime!.stopDrive());
    expect(stopped.bodies![0]!.yMeters).toBeGreaterThan(cargo.yMeters + 0.02);
    expect(stopped.bodies).toEqual(moving.bodies);
    expect(stopped.pose).toEqual(moving.pose);
    expect(stopped.drive!.left.turns).toEqual(moving.drive!.left.turns);
    expect(stopped.drive!.left.rpm).toBe(0);
    const resume = createMechanicalSession(p, input, undefined, undefined, experiment);
    const initial = resume(0).state;
    expect(initial.pose).toEqual(stopped.pose);
    expect(initial.bodies).toEqual(stopped.bodies);
    const next = resume(350000).state;
    expect(next.atMicroseconds).toBe(1000000);
    expect(next.pose.yMeters).toBeGreaterThan(stopped.pose.yMeters + 0.02);
    expect(next.drive!.left.turns).toBeGreaterThan(stopped.drive!.left.turns);
    const reset = createMechanicalSession(p, input)(0).state;
    expect(reset.atMicroseconds).toBe(0);
    expect(reset.pose).toEqual(start);
    expect(reset.bodies![0]!.yMeters).toBe(cargo.yMeters);
  });

  it.each(['dynamic', 'spatial'] as const)(
    'accepts a new initial command only once at a stopped %s clock',
    (mode) => {
      const runtime = createRoboticsRuntime(setRoboticsPhysicsMode(createStudioEmptyField(), mode));
      const frame = { atMicroseconds: 50000, leftRpm: 0, rightRpm: 0 };
      runtime.advance(frame);
      const before = runtime.stopDrive();
      const initial = runtime.advance({ ...frame, leftRpm: 80, rightRpm: 80 });
      expect(initial.pose).toEqual(before.pose);
      expect(initial.leftRpm).toBe(80);
      expect(runtime.advance(frame)).toEqual(initial);
      const first = runtime.advance({ ...frame, atMicroseconds: 55000 });
      expect(first.pose).not.toEqual(before.pose);
    },
  );
});

it('rewinds only the pusher before a second sweep in the same scene', () => {
  const scene = studioScene(studioFields.find((f) => f.id === 'pusher')!);
  const opened = openStudioTask(
    toRoboticsWebProject(createStudioRoboticsProject()),
    'pusher',
    scene,
  );
  if (!opened.ok) throw Error(opened.message);
  const env: MechanicalExperiment = {};
  const first = createPusherSession(opened.project, env)(2000000);
  const second = createPusherSession(opened.project, env);
  expect(second(0).state.balls).toEqual(first.state.balls);
  expect(second(5000).assembly.rovers?.user?.servoAngle).toBe(107.5);
  expect(second(220000).assembly.rovers?.user?.servoAngle).toBe(0);
  const last = second(440000);
  expect(last.assembly.rovers?.user?.servoAngle).toBe(110);
  expect(last.state.atMicroseconds).toBe(2440000);
  expect(last.state.haltReason).toBeNull();
});
