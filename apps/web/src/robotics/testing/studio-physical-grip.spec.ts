import { describe, expect, it } from 'vitest';
import { createInitialRoboticsProject } from '@asa-lab/robotics/document';
import { armTable } from '../studio-arm-contact';
import { createManipulatorConfig, getManipulatorPose } from '../studio-arm-model.js';
import { toRoboticsWebProject } from '../robotics-project';
import { createRoboticsWorldState, createStudioEmptyField, setRoboticsPhysicsMode } from '../world';

function scene(
  tool: 'gripper' | 'suction',
  offset: number,
  height = 0,
  massKg = 0.04,
  options: {
    rotated?: boolean;
    ball?: boolean;
    canOffset?: number;
    material?: 'foam' | 'paper' | 'wood' | 'felt';
    sealed?: boolean;
    tiltXRadians?: number;
  } = {},
) {
  const arm = {
    ...createManipulatorConfig('arm-parallel'),
    tool,
    gripper: 0.1,
    toolActive: true,
    angles: [0, tool === 'gripper' ? (options.ball ? 73 : 60) : 70, 0, 0],
  };
  const { tcp } = getManipulatorPose({ manipulator: arm });
  const base = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
  const box = {
    kind: 'box' as const,
    id: 'load',
    xMeters: 0.6 - tcp.z,
    yMeters: 0.5 - tcp.x + offset,
    widthMeters: options.rotated ? 0.06 : 0.04,
    depthMeters: options.rotated ? 0.02 : 0.04,
    tiltXRadians: options.tiltXRadians ?? 0,
    ...(options.material
      ? {
          appearance: {
            variantId: 'sample',
            material: options.material,
            color: '#333333',
            ...(options.sealed ? { suctionSurface: 'sealed-top' as const } : {}),
          },
        }
      : {}),
    heightMeters: 0.04 + height,
    massKg,
    headingRadians: options.rotated ? Math.PI / 4 : 0,
    contactFrictionCoefficient: 0.6,
    slidingFrictionCoefficient: 0.3,
    restitution: 0,
  };
  const load =
    options.canOffset === undefined
      ? box
      : {
          ...box,
          kind: 'can' as const,
          radiusMeters: 0.02,
          xMeters: box.xMeters + options.canOffset,
        };
  const world = {
    ...base,
    initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
    field: {
      ...base.field,
      bodies: options.ball ? [] : [load],
      balls: options.ball
        ? [
            {
              id: box.id,
              xMeters: box.xMeters,
              yMeters: box.yMeters,
              radiusMeters: 0.02,
              massKg,
              frictionCoefficient: 0.1,
              contactFrictionCoefficient: 0.6,
              restitution: 0,
            },
          ]
        : [],
    },
  };
  const session = armTable({ ...toRoboticsWebProject(createInitialRoboticsProject()), world });
  let state = createRoboticsWorldState(world);
  const advance = (pose: typeof arm, dt = 5000) =>
    (state = session(state, pose, state.atMicroseconds + dt));
  return { advance, arm, box };
}

function approach(tool: 'gripper' | 'suction', offset: number, height = 0, massKg = 0.04) {
  const { advance, arm } = scene(tool, offset, height, massKg);
  if (tool === 'gripper') advance({ ...arm, gripper: 1 }, 0);
  return advance(arm);
}

describe('Contact at the tool surfaces', () => {
  it('only clamps the part of a rotated bar inside both finger pads', () => {
    const { advance, arm, box } = scene('gripper', 0, 0, 0.04, { rotated: true });
    // Sample the unloaded opening without settling the bar before the
    // first physical step. Its initial angle and static weight are exact.
    const step = (gap: number, dt = 5000) => advance({ ...arm, gripper: (gap - 0.006) / 0.06 }, dt);
    expect(step(0.066, 0).grasp?.id).toBeUndefined();
    expect(step(0.051, 0).grasp?.id).toBeUndefined();
    const held = step(0.045);
    const grip = held.grasp!;
    expect(grip.id).toBe('load');
    expect(0.006 + grip.opening! * 0.06).toBeCloseTo(0.018 + 0.02 * Math.SQRT2, 8);
    expect(grip.requiredN).toBeCloseTo(box.massKg * 9.81, 5);
    expect(held.bodies![0]!.xMeters).toBeCloseTo(box.xMeters, 5);
    expect(held.bodies![0]!.yMeters).toBeCloseTo(box.yMeters, 5);
    let lifted = held;
    for (let frame = 1; frame <= 40; frame++) {
      lifted = advance({ ...arm, angles: [0, 60 - 0.15 * frame, 0, 0] });
      expect(lifted.grasp?.id).toBe('load');
    }
    expect(lifted.bodies![0]!.elevationMeters).toBeGreaterThan(0.009);
    expect(advance({ ...arm, angles: [0, 54, 0, 0], gripper: 1 }).grasp?.id).toBeUndefined();
  });
  it('applies the weight limit at the actual jaw opening', () => {
    const { advance, arm } = scene('gripper', 0, 0, 0.21, { rotated: true });
    advance({ ...arm, gripper: 1 }, 0);
    const grip = advance(arm).grasp!;
    expect(grip.overload).toBe(true);
    expect(grip.id).toBeUndefined();
    expect(grip.requiredN).toBeCloseTo(0.21 * 9.81);
    expect(0.006 + grip.opening! * 0.06).toBeCloseTo(0.018 + 0.02 * Math.SQRT2, 7);
  });
  it('does not simulate a closing stroke when the hand starts closed', () => {
    const { advance, arm } = scene('gripper', 0);
    expect(advance(arm).grasp?.id).toBeUndefined();
  });
  it('can establish vacuum on approach with the pump already running', () => {
    const { advance, arm } = scene('suction', 0);
    expect(advance({ ...arm, angles: [0, 65, 0, 0] }).grasp?.id).toBeUndefined();
    expect(advance(arm).grasp?.id).toBe('load');
    expect(advance({ ...arm, toolActive: false }).grasp?.id).toBeUndefined();
  });
  it.each(['foam', 'paper', 'wood', 'felt'] as const)('does not seal uncoated %s', (material) => {
    const { advance, arm } = scene('suction', 0, 0, 0.04, { material });
    expect(advance(arm).grasp?.id).toBeUndefined();
  });
  it('requires the complete rim to stay on the prepared local top', () => {
    function seal(offset: number, tiltXRadians: number) {
      const { advance, arm } = scene('suction', offset, 0, 0.04, {
        material: 'foam',
        sealed: true,
        tiltXRadians,
      });
      return advance(arm).grasp?.id;
    }
    expect(seal(0, 0)).toBe('load');
    expect(seal(0.011, 0)).toBeUndefined();
    expect(seal(0, Math.PI / 2)).toBeUndefined();
    expect(seal(0, Math.PI)).toBeUndefined();
  });
  it('clamps a can across its diameter while its axis is on the pads', () => {
    const { advance, arm } = scene('gripper', 0, 0, 0.04, { canOffset: 0.008 });
    advance({ ...arm, gripper: 1 }, 0);
    const grip = advance(arm).grasp!;
    expect(grip.id).toBe('load');
    expect(0.006 + grip.opening! * 0.06).toBeCloseTo(0.04, 8);
  });
  it.each([-0.028, 0.028])('does not clamp a can by an edge chord at %s m', (canOffset) => {
    const { advance, arm } = scene('gripper', 0, 0, 0.04, { canOffset });
    advance({ ...arm, gripper: 1 }, 0);
    // At 28 mm the 12 mm gap is narrower than the 12.49 mm chord.
    // The tips may touch the cylinder, but neither side reaches its axis.
    const result = advance(arm);
    expect(result.grasp?.id).toBeUndefined();
    expect(result.grasp?.opening).toBeUndefined();
    expect(result.grasp?.overload).toBe(false);
  });
  it('holds a ball between both fingers and releases it on opening', () => {
    const { advance, arm, box } = scene('gripper', 0, 0, 0.04, { ball: true });
    advance({ ...arm, gripper: 1 }, 0);
    const held = advance(arm);
    expect(held.grasp?.id).toBe('load');
    expect(held.grasp?.requiredN).toBeCloseTo(box.massKg * 9.81);
    expect(held.grasp?.opening).toBeCloseTo((0.04 - 0.006) / 0.06);
    expect(held.bodies).toHaveLength(0);
    expect(held.balls).toHaveLength(1);
    expect(held.balls[0]!.xMeters).toBeCloseTo(box.xMeters, 5);
    let lifted = held;
    for (let frame = 1; frame <= 40; frame++) {
      lifted = advance({ ...arm, angles: [0, 73 - 0.15 * frame, 0, 0] });
      expect(lifted.grasp?.id).toBe('load');
    }
    const peak = lifted.balls[0]!.spatial!.centerZMeters;
    expect(peak).toBeGreaterThan(0.03);
    const open = { ...arm, gripper: 1, angles: [0, 67, 0, 0] };
    expect(advance(open).grasp?.id).toBeUndefined();
    for (let frame = 1; frame <= 25; frame++) advance(open);
    expect(advance(open).balls[0]!.spatial!.centerZMeters).toBeLessThan(peak - 0.005);
  });
  it('cannot seal the cup against a curved ball', () => {
    const { advance, arm } = scene('suction', 0, 0, 0.04, { ball: true });
    expect(advance(arm).grasp?.id).toBeUndefined();
  });
  it('requires both opposed pads to reach the object', () => {
    expect(approach('gripper', 0).grasp?.id).toBe('load');
    expect(approach('gripper', 0.013).grasp?.id).toBeUndefined();
    // With shoulder at 60 degrees, the fingers end at 32.5 mm.
    expect(approach('gripper', 0, -0.008).grasp?.id).toBeUndefined();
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
