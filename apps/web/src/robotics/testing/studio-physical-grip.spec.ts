import { describe, expect, it } from 'vitest';
import {
  createInitialRoboticsProject,
  type StudioGripCalibration,
} from '@asa-lab/robotics/document';
import { armTable, defaultGrip } from '../studio-arm-contact';
import { basis } from '@asa-lab/robotics/world-document';
import { cargoTerminal } from '../studio-cargo-field';
import {
  createManipulatorConfig,
  getAssemblyParts,
  getManipulatorPose,
  MANIPULATOR_PRESETS,
} from '../studio-arm-model.js';
import { toRoboticsWebProject } from '../robotics-project';
import {
  createRoboticsWorldState,
  createStudioEmptyField,
  parseRoboticsWorldDocument,
  setRoboticsPhysicsMode,
} from '../world';

// On the parallel arm the cup lip is 85 + 135 cos(J2) - 24 - 66 mm above the table.
const cupTouch = (Math.acos(45 / 135) * 180) / Math.PI;

function scene(
  tool: 'gripper' | 'suction',
  offset: number,
  height = 0,
  massKg = 0.04,
  options: {
    rotated?: boolean;
    ball?: boolean;
    canOffset?: number;
    material?: 'foam' | 'paper' | 'wood' | 'felt' | 'aluminium' | 'plastic' | 'rubber';
    accuracy?: 'balanced' | 'precise';
    sealed?: boolean;
    tiltXRadians?: number;
    calibration?: StudioGripCalibration;
  } = {},
) {
  const arm = {
    ...createManipulatorConfig('arm-parallel'),
    tool,
    gripper: 0.1,
    toolActive: true,
    angles: [0, tool === 'gripper' ? (options.ball ? 73 : 60) : cupTouch, 0, 0],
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
    physics: { ...base.physics, accuracy: options.accuracy ?? ('balanced' as const) },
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
  const session = armTable({
    ...toRoboticsWebProject(createInitialRoboticsProject()),
    world,
    ...(options.calibration
      ? {
          studioAssembly: {
            version: 1,
            selected: 'arm-parallel',
            arms: {},
            gripCalibration: options.calibration,
          },
        }
      : {}),
  });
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
  it('builds force with closure and does not lift at zero compression', () => {
    const { advance, arm } = scene('gripper', 0, 0, 0.04, { material: 'foam' });
    const close = (gap: number) => advance({ ...arm, gripper: (gap - 0.006) / 0.06 }).grasp!;
    advance({ ...arm, gripper: 1 }, 0);
    const touch = close(0.04);
    expect(touch.id).toBeUndefined();
    expect(touch.clampN).toBeCloseTo(0, 8);
    const shallow = close(0.03985);
    expect(shallow.id).toBeUndefined();
    expect(shallow.clampN).toBeCloseTo(0.18, 2);
    expect(shallow.forceN).toBeCloseTo(0.216, 2);
    const secure = close(0.039);
    expect(secure.id).toBe('load');
    expect(secure.clampN).toBeCloseTo(1.2, 2);
    expect(secure.forceN).toBeCloseTo(1.44, 2);
    expect(secure.compressionMeters).toBeCloseTo(0.001, 5);
    const released = close(0.0399);
    expect(released.id).toBeUndefined();
    expect(released.overload).toBe(false);
  });
  it('does not eject the resting load when compressed pads open', () => {
    const { advance, arm, box } = scene('gripper', 0, 0, 0.04, { material: 'foam' });
    advance({ ...arm, gripper: 1 }, 0);
    const grip = advance(arm).grasp!;
    expect(grip.compressionMeters).toBeCloseTo(0.0025, 6);
    // Re-open with the same 0.75 mm travel per physical tick as the servo.
    for (let i = 1; i <= 12; i++) {
      const result = advance({ ...arm, gripper: grip.opening! + i * 0.0125 });
      const body = result.bodies![0]!;
      expect(body.xMeters).toBeCloseTo(box.xMeters, 4);
      expect(body.yMeters).toBeCloseTo(box.yMeters, 4);
      expect(body.elevationMeters ?? 0).toBeLessThan(0.0001);
      expect(result.grasp?.overload).toBe(false);
      if (i >= 4) expect(result.grasp?.id).toBeUndefined();
    }
  });
  it.each(['balanced', 'precise'] as const)(
    'lets a compressed load slip out without a closing impulse on overload (%s)',
    (accuracy) => {
      const { advance, arm, box } = scene('gripper', 0, 0, 0.17, { material: 'foam', accuracy });
      advance({ ...arm, gripper: 1 }, 0);
      const held = advance({ ...arm, gripper: (0.0375 - 0.006) / 0.06 }).grasp!;
      expect(held.id).toBe('load');
      expect(held.compressionMeters).toBeCloseTo(0.0025, 7);
      // The servo requests another 0.75 mm of travel per 5 ms while the
      // shoulder accelerates beyond the remaining lifting capacity.
      const lift = (degrees: number) =>
        advance({ ...arm, gripper: held.opening! - 0.0125, angles: [0, degrees, 0, 0] });
      const dropped = lift(59.8);
      expect(dropped.grasp?.id).toBeUndefined();
      expect(dropped.grasp?.overload).toBe(true);
      expect(dropped.grasp!.requiredN).toBeGreaterThan(dropped.grasp!.forceN);
      expect(dropped.bodies![0]!.elevationMeters ?? 0).toBeLessThan(0.0001);
      expect(dropped.contactAudio?.impact).toBeUndefined();
      expect(dropped.grasp?.opening).toBeCloseTo(held.opening!, 7);
      for (let i = 0; i < 10; i++) {
        const state = lift(59.8);
        const load = state.bodies![0]!;
        expect(state.grasp?.opening).toBeCloseTo(held.opening!, 7);
        expect(load.xMeters).toBeCloseTo(box.xMeters, 4);
        expect(load.yMeters).toBeCloseTo(box.yMeters, 4);
        expect(load.elevationMeters ?? 0).toBeLessThan(0.0001);
      }
      for (let i = 1; i < 40; i++) lift(59.8 - 0.15 * i);
      const clear = lift(53.8);
      expect(clear.grasp?.opening).toBeUndefined();
      expect(clear.grasp?.overload).toBe(true);
      expect(clear.bodies![0]!.elevationMeters ?? 0).toBeLessThan(0.0001);
      expect(advance({ ...arm, gripper: 1, angles: [0, 53.8, 0, 0] }).grasp?.overload).toBe(false);
    },
  );
  it('compresses softer surfaces farther at the same clamp limit', () => {
    function press(material: 'foam' | 'rubber' | 'aluminium') {
      const { advance, arm } = scene('gripper', 0, 0, 0.04, { material });
      advance({ ...arm, gripper: 1 }, 0);
      const grip = advance(arm).grasp!;
      expect(grip.id).toBe('load');
      expect(grip.clampN).toBeCloseTo(3);
      expect(0.006 + 0.06 * grip.opening! + grip.compressionMeters!).toBeCloseTo(0.04, 8);
      return grip.compressionMeters!;
    }
    const foam = press('foam'),
      rubber = press('rubber'),
      metal = press('aluminium');
    expect(foam).toBeCloseTo(0.0025, 7);
    expect(foam).toBeGreaterThan(rubber);
    expect(rubber).toBeGreaterThan(metal);
    expect(metal).toBeCloseTo(0.00051667, 7);
  });
  it('requires sufficient pressure on the selected material for the same load', () => {
    function press(material: 'foam' | 'plastic') {
      const { advance, arm } = scene('gripper', 0, 0, 0.08, { material });
      advance({ ...arm, gripper: 1 }, 0);
      return advance({ ...arm, gripper: (0.0397 - 0.006) / 0.06 }).grasp!;
    }
    const soft = press('foam');
    expect(soft.id).toBeUndefined();
    expect(soft.forceN).toBeLessThan(soft.requiredN);
    expect(press('plastic').id).toBe('load');
  });
  it.each(['gripper', 'suction'] as const)(
    'settles under gravity through the compliant %s connection at both accuracies',
    (tool) => {
      function sag(material: 'foam' | 'aluminium', accuracy: 'balanced' | 'precise', mass = 0.04) {
        const { advance, arm } = scene(tool, 0, 0, mass, { material, accuracy, sealed: true });
        const start = getManipulatorPose({ manipulator: arm }).tcp.y;
        if (tool === 'gripper') advance({ ...arm, gripper: 1 }, 0);
        expect(advance(arm).grasp?.id).toBe('load');
        const pose = (i: number) => ({ ...arm, angles: [0, arm.angles[1]! - 0.05 * i, 0, 0] });
        for (let i = 1; i <= 120; i++) expect(advance(pose(i)).grasp?.id).toBe('load');
        const last = pose(120);
        for (let i = 0; i < 80; i++) advance(last);
        const state = advance(last);
        expect(state.grasp?.id).toBe('load');
        const load = state.bodies![0]!;
        expect(Math.abs(load.spatial!.velocityZMetersPerSecond)).toBeLessThan(0.0001);
        const travel = getManipulatorPose({ manipulator: last }).tcp.y - start;
        // Use the centre of mass. A small pitch changes the lowest corner
        // independently of the extension in the elastic connection.
        const settled = travel - (load.spatial!.centerZMeters - 0.02);
        const peak = load.elevationMeters!;
        const open = { ...last, gripper: 1, toolActive: false };
        expect(advance(open).grasp?.id).toBeUndefined();
        for (let i = 0; i < 30; i++) advance(open);
        expect(advance(open).bodies![0]!.elevationMeters ?? 0).toBeLessThan(peak - 0.005);
        return settled;
      }
      const soft = sag('foam', 'balanced'),
        hard = sag('aluminium', 'balanced');
      // Static load on springs in series: x = mg (1/k_tool + 1/k_surface).
      const compliance = 1 / (tool === 'suction' ? 1500 : 2400);
      expect(hard).toBeCloseTo(0.04 * 9.81 * (compliance + 1 / 180000), 5);
      expect(soft).toBeCloseTo(0.04 * 9.81 * (compliance + 1 / 1500), 5);
      expect(sag('foam', 'precise')).toBeCloseTo(soft, 5);
      expect(sag('foam', 'balanced', 0.08)).toBeCloseTo(soft * 2, 5);
    },
  );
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
    expect(0.006 + grip.opening! * 0.06 + grip.compressionMeters!).toBeCloseTo(
      0.018 + 0.02 * Math.SQRT2,
      8,
    );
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
    expect(0.006 + grip.opening! * 0.06 + grip.compressionMeters!).toBeCloseTo(
      0.018 + 0.02 * Math.SQRT2,
      7,
    );
  });
  it('does not simulate a closing stroke when the hand starts closed', () => {
    const { advance, arm } = scene('gripper', 0);
    expect(advance(arm).grasp?.id).toBeUndefined();
  });
  it('can establish vacuum on approach with the pump already running', () => {
    const { advance, arm } = scene('suction', 0);
    expect(advance({ ...arm, angles: [0, 65, 0, 0] }).grasp?.id).toBeUndefined();
    // At 70° the old fixture left 1.173 mm of air under the cup.
    expect(advance({ ...arm, angles: [0, 70, 0, 0] }).grasp?.id).toBeUndefined();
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
  it('releases an eccentric load when the second finger loses contact', () => {
    const { advance, arm } = scene('gripper', 0.00015);
    const at = (gap: number) => advance({ ...arm, gripper: (gap - 0.006) / 0.06 }, 0).grasp!;
    at(0.066);
    expect(at(0.0395).id).toBe('load');
    expect(at(0.0398).id).toBeUndefined();
  });
  it('accounts for the clipped cylinder chord and the circular footprint on a ball', () => {
    const calibration = { ...defaultGrip, lining: 'poron240', jawForceN: 5 } as const;
    const press = (shape: { ball: true } | { canOffset: number }) => {
      const { advance, arm } = scene('gripper', 0, 0, 0.04, { ...shape, calibration });
      advance({ ...arm, gripper: 1 }, 0);
      return advance(arm).grasp!.clampN;
    };
    const radius = Math.sqrt(0.000795 * (0.04 - 0.000795));
    expect(press({ canOffset: 0 })).toBeCloseTo(41000 * 2 * radius * 0.0075, 8);
    expect(press({ canOffset: 0.008 })).toBeCloseTo(41000 * (radius + 0.001) * 0.0075, 8);
    expect(press({ ball: true })).toBeCloseTo(41000 * Math.PI * radius ** 2, 1);
  });
  it('clamps a can across its diameter while its axis is on the pads', () => {
    const { advance, arm } = scene('gripper', 0, 0, 0.04, { canOffset: 0.008 });
    advance({ ...arm, gripper: 1 }, 0);
    const grip = advance(arm).grasp!;
    expect(grip.id).toBe('load');
    expect(0.006 + grip.opening! * 0.06 + grip.compressionMeters!).toBeCloseTo(0.04, 8);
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
    expect(held.grasp!.opening).toBeCloseTo((0.04 - 0.006 - held.grasp!.compressionMeters!) / 0.06);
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

// On the terminal, position the articulated base so A1 is between the
// fingers and turn A2 into the unloading station without fixing it down.
function loadingBay(tool: 'gripper' | 'suction') {
  const { scene } = cargoTerminal();
  const base = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
  const angle = tool === 'gripper' ? 68 : cupTouch;
  const arm = createManipulatorConfig('arm-articulated');
  const pose = (turn: number, shoulder: number, pitch: number, gripper: number, roll = 0) => ({
    ...arm,
    tool,
    toolActive: true,
    gripper,
    angles: [turn, shoulder, 90 - shoulder, pitch, roll],
  });
  const first = pose(0, angle, 0, 1);
  const from = getManipulatorPose({ manipulator: first }).tcp;
  const to = getManipulatorPose({ manipulator: pose(90, 44, 0, 1) }).tcp;
  const a = scene.field.bodies!.find((b) => b.id === 'A1')!;
  const initialPose = {
    xMeters: a.xMeters + from.z,
    yMeters: a.yMeters + from.x,
    headingRadians: 0,
  };
  const bodies = scene.field.bodies!.map((b) => {
    if (b.id === 'A2')
      return { ...b, xMeters: initialPose.xMeters - to.z, yMeters: initialPose.yMeters - to.x };
    if (tool === 'suction' && b.id === 'A1')
      return {
        ...b,
        contactFrictionCoefficient: 0.2,
        appearance: { ...b.appearance!, suctionSurface: 'sealed-top' as const },
      };
    return b;
  });
  const parsed = parseRoboticsWorldDocument({
    ...base,
    initialPose,
    field: { ...scene.field, bodies },
  });
  if (!parsed.ok) throw Error(parsed.message);
  const { world } = parsed;
  const session = armTable({
    ...toRoboticsWebProject(createInitialRoboticsProject()),
    world,
    studioAssembly: { version: 1, selected: 'arm-articulated', arms: {} },
  });
  let state = session(createRoboticsWorldState(world), first, 0);
  let current = [0, angle, 0, 1, 0];
  const move = (
    ticks: number,
    turn: number,
    shoulder: number,
    pitch: number,
    gripper: number,
    roll = 0,
  ) => {
    const target = [turn, shoulder, pitch, gripper, roll];
    for (let i = 1; i <= ticks; i++) {
      const blend = (1 - Math.cos((Math.PI * i) / ticks)) / 2;
      const at = (n: number) => current[n]! + (target[n]! - current[n]!) * blend;
      state = session(state, pose(at(0), at(1), at(2), at(3), at(4)), state.atMicroseconds + 5000);
    }
    current = target;
    return state;
  };
  return { move, item: (id: string) => state.bodies!.find((b) => b.id === id)! };
}

describe('Articulated wrist at the cargo terminal', () => {
  it('tilts A1, turns the base and releases it onto the movable A2 under gravity', () => {
    const { move, item } = loadingBay('gripper');
    expect(move(100, 0, 68, 0, 0.56).grasp?.id).toBe('A1');
    move(180, 0, 20, 0, 0.56);
    move(145, 0, 20, 40, 0.56);
    expect(move(70, 0, 20, 40, 0.56).grasp?.id).toBe('A1');
    const load = item('A1');
    const up = basis(load.spatial!.rotation)[2];
    // Compliance allows the clamped part to sag by a few degrees.
    expect(Math.abs(Math.atan2(-up[0], up[2]) - (40 * Math.PI) / 180)).toBeLessThan(0.06);
    expect(load.spatial!.centerZMeters).toBeGreaterThan(0.12);
    // J5 spins about the already tilted flange. A rotation in the field
    // plane would incorrectly revolve the normal and the offset centre.
    expect(move(260, 0, 20, 40, 0.56, 70).grasp?.id).toBe('A1');
    const rolled = item('A1');
    const [side, , normal] = basis(rolled.spatial!.rotation);
    expect(side[1]).toBeGreaterThan(0.9);
    expect(Math.abs(normal[0] - up[0])).toBeLessThan(0.04);
    expect(Math.abs(rolled.xMeters - load.xMeters)).toBeLessThan(0.001);
    move(260, 0, 20, 0, 0.56);
    move(280, 90, 20, 0, 0.56);
    expect(move(140, 90, 44, 0, 0.56).grasp?.id).toBe('A1');
    expect(item('A1').headingRadians).toBeCloseTo(Math.PI / 2, 2);
    expect(item('A1').spatial!.centerZMeters).toBeGreaterThan(0.065);
    expect(move(1, 90, 44, 0, 0.5725).grasp?.id).toBeUndefined();
    move(4, 90, 44, 0, 0.62);
    expect(item('A1').spatial!.velocityZMetersPerSecond).toBeLessThan(-0.2);
    move(50, 90, 44, 0, 1);
    move(150, 90, 20, 0, 1);
    const top = item('A1'),
      support = item('A2');
    expect(top.spatial!.centerZMeters).toBeCloseTo(0.06, 3);
    expect(support.spatial!.centerZMeters).toBeCloseTo(0.02, 3);
    expect(Math.hypot(top.xMeters - support.xMeters, top.yMeters - support.yMeters)).toBeLessThan(
      0.003,
    );
    expect(item('B3-3').spatial!.centerZMeters).toBeCloseTo(0.3, 3);
  }, 15000);
  it('loses the seal on a smooth load when gravity exceeds transverse friction', () => {
    const { move, item } = loadingBay('suction');
    expect(move(10, 0, cupTouch, 0, 1).grasp?.id).toBe('A1');
    expect(move(220, 0, 20, 0, 1).grasp?.id).toBe('A1');
    expect(item('A1').spatial!.centerZMeters).toBeGreaterThan(0.09);
    const lost = move(260, 0, 20, 58, 1).grasp!;
    expect(lost.overload).toBe(true);
    expect(lost.requiredN).toBeGreaterThan(lost.forceN);
    expect(lost.id).toBeUndefined();
    move(110, 0, 20, 58, 1);
    expect(item('A1').spatial!.centerZMeters).toBeCloseTo(0.02, 3);
  }, 15000);
});

it.each(MANIPULATOR_PRESETS)(
  'loads only upstream joints on real $id contacts and leaves the fork openings free',
  ({ id }) => {
    const arm = createManipulatorConfig(id);
    const robot = { manipulator: arm };
    const parts = getAssemblyParts(robot, getManipulatorPose(robot));
    const base = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
    function probe(part: string, lateral = 0, rear = 0) {
      const [x, y, z] = parts.find((p) => p.id === part)!.center;
      const cube = {
        kind: 'box' as const,
        id: 'sample',
        xMeters: 0.6 - z - rear,
        yMeters: 0.5 - x - lateral,
        baseHeightMeters: y - 0.01,
        widthMeters: 0.02,
        depthMeters: 0.02,
        heightMeters: 0.02,
        massKg: 0.04,
        headingRadians: 0,
        contactFrictionCoefficient: 0.6,
        slidingFrictionCoefficient: 0.3,
        restitution: 0,
      };
      const world = {
        ...base,
        initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
        field: { ...base.field, bodies: [cube] },
      };
      const session = armTable({ ...toRoboticsWebProject(createInitialRoboticsProject()), world });
      const result = session(createRoboticsWorldState(world), arm, 5000);
      const item = result.bodies![0]!;
      return {
        delta: Math.hypot(item.xMeters - cube.xMeters, item.yMeters - cube.yMeters),
        vz: item.spatial!.velocityZMetersPerSecond,
        torques: result.jointReactionsNm!,
      };
    }
    const [width, , depth] = parts.find((p) => p.id === 'arm-base')!.size;
    expect(probe('arm-base', 0, depth / 2 + 0.012).delta).toBeLessThan(1e-8);
    const corner = probe('arm-base', width / 2 - 0.022, depth / 2 + 0.008);
    expect(corner.delta).toBeGreaterThan(0.0005);
    expect(corner.torques.every((t) => t === 0)).toBe(true);
    for (const part of ['arm-upper', 'arm-fore']) {
      const free = probe(part);
      expect(free.delta).toBeLessThan(1e-8);
      expect(free.vz).toBeCloseTo(-9.81 * 0.005, 3);
      expect(free.torques.every((t) => t === 0)).toBe(true);
    }
    const link =
      arm.kind === 'parallel'
        ? probe('arm-parallel-upper-left', -0.011)
        : probe('arm-wrist-roll', 0.025);
    expect(link.delta).toBeGreaterThan(0.0005);
    expect(Math.abs(link.torques[0]!)).toBeGreaterThan(0.01);
    expect(link.torques.slice(arm.kind === 'parallel' ? 2 : 4).every((t) => t === 0)).toBe(true);
  },
);

it('reverses the roll torque across the centre of a finger on a tilted wrist', () => {
  const arm = {
    ...createManipulatorConfig('arm-articulated'),
    angles: [0, 46, 44, 55, 0],
    gripper: 1,
  };
  const robot = { manipulator: arm };
  const pose = getManipulatorPose(robot);
  const finger = getAssemblyParts(robot, pose).find((p) => p.id === 'arm-finger-right')!;
  const base = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
  for (const offset of [-0.0055, 0.0055]) {
    // The frictionless ball presses normal to the outside of the finger.
    // J1 and J5 see the same force at different, known moment arms.
    const pos = pose.tcp
      .clone()
      .set(0.012, 0, offset)
      .applyQuaternion(pose.toolRotation)
      .add(pose.tcp.clone().fromArray(finger.center));
    const ball = {
      id: 'sample',
      xMeters: 0.6 - pos.z,
      yMeters: 0.5 - pos.x,
      baseHeightMeters: pos.y - 0.01,
      radiusMeters: 0.01,
      massKg: 0.04,
      frictionCoefficient: 0,
      contactFrictionCoefficient: 0,
      restitution: 0,
    };
    const world = {
      ...base,
      initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
      field: { ...base.field, balls: [ball] },
    };
    const session = armTable({ ...toRoboticsWebProject(createInitialRoboticsProject()), world });
    const result = session(createRoboticsWorldState(world), arm, 5000);
    const torques = result.jointReactionsNm!;
    expect(torques[0]).toBeGreaterThan(0.01);
    expect(torques[4]).toBeCloseTo((offset / pos.z) * torques[0]!, 6);
  }
});
