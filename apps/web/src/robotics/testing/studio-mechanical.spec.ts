import { describe, expect, it } from 'vitest';
import {
  createInitialRoboticsProject,
  alignStudioAxle,
  parseRoboticsProject,
  STUDIO_EV3_MARK_EXAMPLE,
  STUDIO_SONAR_DRIVE_EXAMPLE,
  studioRobotGeometry,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { createMechanicalSession, mechanicalError } from '../use-mechanical-playback';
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
    expect(session(1000000).finished).toBe(true);
    expect(input.studioAssembly?.arms).toEqual({});
  });
});
