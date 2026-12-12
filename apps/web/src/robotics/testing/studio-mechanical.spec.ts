import { describe, expect, it } from 'vitest';
import {
  createInitialRoboticsProject,
  parseRoboticsProject,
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
