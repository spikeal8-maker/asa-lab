import { describe, expect, it } from 'vitest';
import { createInitialRoboticsProject } from '@asa-lab/robotics/document';
import { armTable } from '../studio-arm-contact';
import { createManipulatorConfig, getManipulatorPose } from '../studio-arm-model.js';
import { toRoboticsWebProject } from '../robotics-project';
import { createRoboticsWorldState, createStudioEmptyField, setRoboticsPhysicsMode } from '../world';

function approach(tool: 'gripper' | 'suction', offset: number, height = 0, massKg = 0.04) {
  const arm = {
    ...createManipulatorConfig('arm-parallel'),
    tool,
    gripper: 0.1,
    toolActive: true,
    angles: [0, tool === 'gripper' ? 56 : 70, 0, 0],
  };
  const { tcp } = getManipulatorPose({ manipulator: arm });
  const base = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
  const box = {
    kind: 'box' as const,
    id: 'load',
    xMeters: 0.6 - tcp.z,
    yMeters: 0.5 - tcp.x + offset,
    widthMeters: 0.04,
    depthMeters: 0.04,
    heightMeters: 0.04 + height,
    massKg,
    headingRadians: 0,
    contactFrictionCoefficient: 0.6,
    slidingFrictionCoefficient: 0.3,
    restitution: 0,
  };
  const world = {
    ...base,
    initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
    field: { ...base.field, bodies: [box] },
  };
  const session = armTable({ ...toRoboticsWebProject(createInitialRoboticsProject()), world });
  return session(createRoboticsWorldState(world), arm, 5000);
}

describe('Contact at the tool surfaces', () => {
  it('requires both opposed pads to reach the object', () => {
    expect(approach('gripper', 0).grasp?.id).toBe('load');
    expect(approach('gripper', 0.013).grasp?.id).toBeUndefined();
  });
  it('requires a covered suction rim within working distance', () => {
    expect(approach('suction', 0).grasp?.id).toBe('load');
    expect(approach('suction', 0.014).grasp?.id).toBeUndefined();
    expect(approach('suction', 0, -0.008).grasp?.id).toBeUndefined();
  });
  it('peels an eccentrically loaded cup even when the rim still fits', () => {
    expect(approach('suction', 0, 0, 0.1).grasp?.id).toBe('load');
    expect(approach('suction', 0.009, 0, 0.1).grasp?.overload).toBe(true);
  });
  it('pushes a loose object on jaw contact even without a grasp', () => {
    const result = approach('gripper', 0.015, 0.01);
    expect(result.grasp?.id).toBeUndefined();
    expect(Math.abs(result.bodies![0]!.velocityYMetersPerSecond)).toBeGreaterThan(0.001);
  });
});
