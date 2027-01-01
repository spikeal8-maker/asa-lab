import { describe, expect, it } from 'vitest';
import {
  createInitialRoboticsProject,
  alignStudioAxle,
  parseRoboticsProject,
  parseStudioBlockWorkspace,
  STUDIO_EV3_MARK_EXAMPLE,
  STUDIO_SONAR_DRIVE_EXAMPLE,
  studioRobotGeometry,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { createMechanicalSession, mechanicalError } from '../use-mechanical-playback';
import { createStudioEmptyField, createRoboticsWorldState } from '../world';
import { createManipulatorConfig, getManipulatorPose } from '../studio-arm-model.js';
import { armTable } from '../studio-arm-contact';
import { toRoboticsWebProject } from '../robotics-project';

function project(assembly: StudioAssemblyDocument) {
  const saved = {
    ...createInitialRoboticsProject(),
    studioAssembly: assembly,
    studioDrive: { active: true, source: STUDIO_SONAR_DRIVE_EXAMPLE },
  };
  const parsed = parseRoboticsProject(JSON.parse(JSON.stringify(saved)));
  if (!parsed.ok) throw Error(parsed.message);
  return toRoboticsWebProject(parsed.project);
}
describe('Studio field clock and restored hardware', () => {
  it.each(['round', 'ev3'] as const)(
    'keeps %s wheel travel independent of the display frame rate',
    (selected) => {
      const input = project({ version: 1, selected, arms: {} });
      const run = createMechanicalSession(input);
      const once = run(500000);
      const many = createMechanicalSession(input);
      for (let t = 0; t < 500000; t += 13789) many(t);
      expect(many(500000)).toEqual(once);
      expect(once.state.pose.xMeters).toBeGreaterThan(input.world.initialPose.xMeters);
      expect(once.state.pose.yMeters).toBeCloseTo(input.world.initialPose.yMeters, 6);
      expect(once.state.atMicroseconds).toBe(500000);
      expect(input.world.robot.wheelRadiusMeters).toBe(selected === 'ev3' ? 0.028 : 0.021);
    },
  );
  it('stops the restored EV3 when the moving S3, not the chassis centre, crosses a line', () => {
    const saved = project({ version: 1, selected: 'ev3', arms: {} });
    const { xMeters, yMeters } = saved.world.initialPose;
    function session(lateral: number, source = STUDIO_EV3_MARK_EXAMPLE) {
      const line = {
        id: 's3-line',
        kind: 'line',
        start: { xMeters: xMeters + 0.12, yMeters: yMeters + lateral - 0.02 },
        end: { xMeters: xMeters + 0.12, yMeters: yMeters + lateral + 0.02 },
        widthMeters: 0.01,
        color: '#ff0000',
      };
      const document = {
        ...saved,
        world: { ...saved.world, field: { ...saved.world.field, floorMarks: [line] } },
        studioDrive: { active: true, mode: 'python', source },
      };
      const parsed = parseRoboticsProject(JSON.parse(JSON.stringify(document)));
      if (!parsed.ok) throw Error(parsed.message);
      return createMechanicalSession(toRoboticsWebProject(parsed.project));
    }
    const run = session(-0.059);
    expect(run(300000).state.leftRpm).toBe(24);
    const stopped = run(2500000).state;
    expect(stopped).toMatchObject({ leftRpm: 0, rightRpm: 0 });
    // Account for coasting on the dynamic field. S3 remains within the 10 mm stripe.
    expect(Math.abs(stopped.pose.xMeters + 0.04179 - (xMeters + 0.12))).toBeLessThan(0.005);
    const onRed = STUDIO_EV3_MARK_EXAMPLE.replace(
      'sensors.on_mark()',
      'sensors.color() == "#FF0000"',
    );
    expect(session(-0.059, onRed)(2500000).state).toEqual(stopped);
    expect(session(0)(2500000).state.leftRpm).toBe(24);
    expect(session(-0.059, onRed.replace('#FF0000', '#0000FF'))(2500000).state.leftRpm).toBe(24);
  });
  it('reads the new mounting point, angle and wheel separation after saving', () => {
    const edited: StudioAssemblyDocument = {
      version: 1,
      selected: 'round',
      arms: {},
      rovers: {
        round: {
          placements: {
            sensor: { x: 0.01, z: -0.07, rotation: Math.PI / 2 },
            motorLeft: { x: -0.046 },
            motorRight: { x: 0.046 },
          },
        },
      },
    };
    const geometry = project(edited).world.robot;
    expect(geometry).toEqual(studioRobotGeometry(edited));
    expect(geometry.sensorForwardMeters).toBeCloseTo(0.0615, 8);
    expect(geometry.sensorLateralMeters).toBeCloseTo(0.0025, 8);
    expect(geometry.sensorHeadingRadians).toBeCloseTo(Math.PI / 2, 8);
    expect(geometry.wheelTrackMeters).toBeCloseTo(0.12, 8);
  });
  it.each([{ y: 0.005 }, { rotation: 0.5 }, { z: 0 }])(
    'requires aligned N20 drives after reloading %o',
    (motorLeft) => {
      const round = { placements: { motorLeft } };
      const assembly = { version: 1, selected: 'round', arms: {}, rovers: { round } } as const;
      const input = project(assembly);
      expect(mechanicalError(input)).toMatch(/колесо|мотор|Колёса/);
      expect(() => createMechanicalSession(input)).toThrow(/приводы/);
      const reset = project({ ...assembly, rovers: { round: alignStudioAxle('round', round) } });
      expect(mechanicalError(reset)).toBeNull();
      const session = createMechanicalSession(reset);
      expect(session(100000).state.leftRpm).toBeGreaterThan(0);
    },
  );
  it('never drives a missing motor using the starter circuit', () => {
    const input = project({
      version: 1,
      selected: 'round',
      arms: {},
      rovers: { round: { parts: { motorRight: null } } },
    });
    expect(mechanicalError(input)).toMatch(/правый мотор/);
    expect(() => createMechanicalSession(input)).toThrow(/правый мотор/);
  });
  it.each(['poses', 'blocks'])('brakes every joint before finishing %s playback', (mode) => {
    const id = 'arm-articulated-long';
    const angles = [45, 25, 55, 15, 70];
    const input = project({
      version: 1,
      selected: id,
      arms: {},
      armProgram: { [id]: [{ angles, toolActive: false, gripper: 0.65, durationMs: 100 }] },
    });
    const block = angles.reduceRight<Record<string, unknown> | null>(
      (next, value, i) => ({
        type: 'lesson_joint_set',
        fields: { JOINT: String(i + 1) },
        inputs: { ANGLE: { shadow: { type: 'asa_number', fields: { VALUE: value } } } },
        ...(next ? { next: { block: next } } : {}),
      }),
      null,
    );
    const workspace = parseStudioBlockWorkspace({
      blocks: {
        languageVersion: 0,
        blocks: [
          { type: 'robot_start', id: 'studio-start', inputs: { DO: { block } } },
          { type: 'robot_forever', id: 'studio-forever' },
        ],
      },
    });
    const session = createMechanicalSession(
      mode === 'poses'
        ? input
        : {
            ...input,
            studioDrive: {
              active: true,
              mode: 'blocks',
              source: '',
              armWorkspaces: { [id]: workspace },
            },
          },
    );
    expect(session(100000).finished).toBe(false);
    const end = session(3000000);
    expect(end.finished).toBe(true);
    expect(end.state.joints?.map((j) => j.degrees)).toEqual(angles);
    for (const joint of end.state.joints!) {
      expect(joint.rate).toBeCloseTo(0, 6);
      expect(joint.powerW).toBeCloseTo(0, 6);
    }
  });
  it('interpolates joints without moving the base or changing the saved pose', () => {
    const input = project({
      version: 1,
      selected: 'arm-parallel',
      arms: {},
      armProgram: {
        'arm-parallel': [
          { angles: [30, 35, 20, 0], toolActive: false, gripper: 0.2, durationMs: 1000 },
        ],
      },
    });
    const session = createMechanicalSession(input);
    const frame = session(500000);
    expect(frame.assembly.arms['arm-parallel']?.angles[0]).toBe(15);
    expect(frame.state.pose).toEqual(input.world.initialPose);
    const arrival = session(1000000);
    expect(arrival.finished).toBe(false);
    expect(arrival.state.joints?.[0]?.degrees).toBe(30);
    expect(arrival.state.joints?.[0]?.rate).toBeGreaterThan(0);
    const stopped = session(1005000);
    expect(stopped.finished).toBe(true);
    expect(stopped.state.joints?.[0]?.rate).toBeCloseTo(0, 6);
    expect(input.studioAssembly?.arms).toEqual({});
  });
});

describe('Dynamic EV3 chassis and geared fork', () => {
  const ev3 = project({ version: 1, selected: 'ev3', arms: {} });
  const blank = createStudioEmptyField();
  const robot = ev3.world.robot;
  function trial(
    source: string,
    massKg = 0,
    lateral = 0,
    tire = blank.physics.tireFrictionCoefficient,
  ) {
    const payload = {
      id: 'cube',
      kind: 'box' as const,
      widthMeters: 0.04,
      depthMeters: 0.04,
      heightMeters: 0.04,
      massKg,
      xMeters: 0.6 + robot.bodyLengthMeters / 2 + 0.023,
      yMeters: 0.5 + lateral,
      headingRadians: 0,
      contactFrictionCoefficient: 0.5,
      slidingFrictionCoefficient: 0.3,
      restitution: 0,
    };
    const world = {
      ...blank,
      robot,
      initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
      physics: { ...blank.physics, tireFrictionCoefficient: tire },
      field: { ...blank.field, balls: [], bodies: massKg ? [payload] : [] },
    };
    return createMechanicalSession({
      ...ev3,
      world,
      studioDrive: { active: true, mode: 'python', source },
    });
  }
  // At spawn there are 5.59 mm between the 115.69 mm pad front and the cube.
  // Lower first, then roll up to it instead of grabbing through the gap.
  const approach = 'motors.lift(0)\nwait(0.3)\nmotors.wheels(12, 12)\nwait(0.2)\nmotors.stop()\n';
  const cycle = approach + 'motors.lift(70)\nwait(1)\nmotors.lift(0)\nwait(0.5)';
  it('does not lift a cube across the starting gap', () => {
    const run = trial('motors.lift(0)\nwait(0.5)\nmotors.lift(70)\nwait(1)', 0.04);
    expect(run(1000000).state.drive?.lift?.carried).toBeUndefined();
  });
  it('runs the same direct C++ and Python lift commands through both parsers', () => {
    const world = {
      ...blank,
      robot,
      initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
    };
    const cpp = (n: number) =>
      createMechanicalSession({
        ...ev3,
        world,
        studioDrive: {
          active: true,
          mode: 'cpp',
          source: '',
          cppSource: 'void setup() { motors.lift(' + n + '); wait(1); } void loop() {}',
        },
      });
    expect(cpp(32)(400000).state.drive?.lift).toEqual(
      trial('motors.lift(32)\nwait(1)')(400000).state.drive?.lift,
    );
    expect(() => cpp(106)).toThrow(/105/);
  });
  it('transports a load through acceleration and releases it on the new spot', () => {
    const carrying =
      approach +
      'motors.lift(70)\nwait(0.4)\nmotors.wheels(45, 45)\nwait(0.7)\nmotors.stop()\nwait(0.4)\nmotors.lift(0)\nwait(0.5)';
    const run = trial(carrying, 0.06);
    const start = run(0).state.bodies![0]!.xMeters;
    const moving = run(1400000).state;
    expect(moving.drive?.lift?.carried).toBe('cube');
    expect(moving.bodies![0]!.xMeters - start).toBeGreaterThan(0.05);
    expect(moving.pose.xMeters).toBeLessThan(trial(carrying)(1400000).state.pose.xMeters);
    const finish = run(2500000).state;
    expect(finish.drive?.lift?.carried).toBeUndefined();
    expect(finish.bodies![0]!.xMeters - start).toBeGreaterThan(0.1);
  });
  it('picks up a centred load, raises it and puts it down on the same clock', () => {
    const run = trial(cycle, 0.04);
    expect(run(480000).state.drive?.lift?.degrees).toBe(0);
    const raised = run(1000000).state;
    expect(raised.drive?.lift).toMatchObject({
      degrees: 70,
      loadKg: 0.04,
      carried: 'cube',
      blocked: false,
    });
    expect(raised.bodies?.[0]?.elevationMeters).toBeGreaterThan(0.07);
    expect(trial(cycle, 0.04)(1000000).state).toEqual(raised);
    const lowered = run(2100000).state;
    expect(lowered.drive?.lift).toMatchObject({ degrees: 0, loadKg: 0 });
    expect(lowered.bodies?.[0]?.elevationMeters ?? 0).toBe(0);
  });
  it('stalls on an excessive load and misses a laterally displaced cube', () => {
    expect(trial(cycle, 0.4)(1000000).state.drive?.lift).toMatchObject({
      blocked: true,
      degrees: 0,
      loadKg: 0.4,
    });
    expect(trial(cycle, 0.04, 0.02)(1000000).state.drive?.lift).toMatchObject({
      blocked: false,
      degrees: 70,
      loadKg: 0,
    });
    expect(() => trial('motors.lift(106)')).toThrow(/105/);
  });
  it('detects an equilibrium below target and recovers when the lift reverses', () => {
    const run = trial(approach + 'motors.lift(70)\nwait(2.5)\nmotors.lift(0)\nwait(0.5)', 0.15);
    const rising = run(600000).state.drive!.lift!;
    expect(rising.degrees).toBeGreaterThan(0);
    expect(rising.blocked).toBe(false);
    const stalled = run(2950000).state.drive!.lift!;
    expect(stalled.degrees).toBeGreaterThan(rising.degrees);
    expect(stalled.degrees).toBeLessThan(stalled.target);
    expect(stalled.torqueNm).toBeCloseTo(0.12, 4);
    expect(stalled.blocked).toBe(true);
    expect(run(3050000).state.drive!.lift!.blocked).toBe(false);
    expect(run(3600000).state.drive!.lift).toMatchObject({ degrees: 0, loadKg: 0, blocked: false });
    const stopped = trial(approach + 'motors.lift(70)', 0.15)(4000000);
    expect(stopped.finished).toBe(true);
    expect(stopped.state.haltReason).toBeNull();
  });
  it('reports travel, slip and shaft power independently from the speed request', () => {
    const full = 'motors.wheels(100, 100)\nwait(5)';
    const road = trial(full);
    const free = road(500000).state;
    const ice = trial(full, 0, 0, 0.05)(50000).state;
    expect(ice.drive?.left.slipping).toBe(true);
    expect(ice.drive!.left.turns * 2 * Math.PI * robot.wheelRadiusMeters).toBeGreaterThan(
      ice.pose.xMeters - 0.6,
    );
    expect(free.drive!.left.turns).toBeGreaterThan(0.1);
    const wall = road(3000000).state;
    expect(wall.drive!.left.torqueNm).toBeGreaterThan(0);
    expect(wall.pose.xMeters).toBeCloseTo(blank.field.widthMeters - robot.bodyLengthMeters / 2, 2);
    expect(wall.drive!.left.rpm).toBeLessThan(free.drive!.left.rpm);
    expect(wall.drive!.left.powerW).toBeCloseTo(
      (wall.drive!.left.torqueNm * wall.drive!.left.rpm * Math.PI) / 30,
    );
  });
});

describe('Load at the moving tool centre', () => {
  function pick(tool: 'gripper' | 'suction', massKg: number) {
    const base = project({ version: 1, selected: 'arm-parallel', arms: {} });
    const blank = createStudioEmptyField();
    // Seat the lip on the 40 mm top. 70 degrees leaves a 1.17 mm air gap.
    const shoulder = tool === 'suction' ? (Math.acos(0.045 / 0.135) * 180) / Math.PI : 60;
    const pose = (delta: number) => ({
      ...createManipulatorConfig('arm-parallel'),
      tool,
      toolActive: true,
      angles: [0, shoulder - delta, 0, 0],
      gripper: 0.1,
    });
    const { tcp } = getManipulatorPose({ manipulator: pose(0) });
    const world = {
      ...blank,
      initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
      field: {
        ...blank.field,
        bodies: [
          {
            id: 'load',
            kind: 'box' as const,
            widthMeters: 0.04,
            depthMeters: 0.04,
            heightMeters: 0.04,
            massKg,
            xMeters: 0.6 - tcp.z,
            yMeters: 0.5 - tcp.x,
            headingRadians: 0,
            contactFrictionCoefficient: 0.9,
            slidingFrictionCoefficient: 0.3,
            restitution: 0,
          },
        ],
      },
    };
    const update = armTable({ ...base, world });
    let state = createRoboticsWorldState(world);
    if (tool === 'gripper') state = update(state, { ...pose(0), gripper: 1 }, 0);
    return (delta: number) => (state = update(state, pose(delta), state.atMicroseconds + 5000));
  }
  it.each([
    ['suction', 0.12],
    ['gripper', 0.18],
  ] as const)('respects the %s rating even on a high friction surface', (tool, limit) => {
    expect(pick(tool, limit)(0).grasp?.id).toBe('load');
    const tooHeavy = pick(tool, limit + 0.005)(0).grasp!;
    expect(tooHeavy.overload).toBe(true);
    expect(tooHeavy.id).toBeUndefined();
    expect(tooHeavy.forceN).toBeCloseTo(limit * 9.81);
  });
  it('carries a near-limit load slowly but drops it on a sudden acceleration', () => {
    const move = pick('gripper', 0.175);
    expect(move(0).grasp?.id).toBe('load');
    for (let i = 1; i <= 200; i++) expect(move(i * 0.02).grasp?.id).toBe('load');
    const lost = move(4.5);
    expect(lost.grasp?.overload).toBe(true);
    expect(lost.grasp?.id).toBeUndefined();
    expect(lost.bodies![0]!.elevationMeters).toBeGreaterThan(0);
    for (let i = 0; i < 150; i++) move(4.5);
    expect(move(4.5).bodies![0]!.elevationMeters).toBe(0);
  });
});
