import { describe, expect, it } from 'vitest';
import { studioRobotGeometry, type StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import { createStudioEmptyField, setRoboticsPhysicsMode } from '../world';
import { driveAssembly, fittedDrive } from '../studio-dynamics';
import type { StudioRoverSettings } from '../studio-rover';

type Model = 'user' | 'round';
function scene(model: Model, settings: StudioRoverSettings = {}) {
  const assembly: StudioAssemblyDocument = {
    version: 1,
    selected: model,
    arms: {},
    rovers: { [model]: settings },
  };
  return { assembly, drive: driveAssembly(assembly)!, robot: studioRobotGeometry(assembly) };
}

const empty = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
const probe = {
  id: 'probe',
  kind: 'box' as const,
  widthMeters: 0.02,
  depthMeters: 0.066,
  heightMeters: 0.012,
  massKg: 0.005,
  xMeters: 0.45,
  yMeters: 0.5,
  headingRadians: 0,
  contactFrictionCoefficient: 0.4,
  slidingFrictionCoefficient: 0.2,
  restitution: 0,
  fixed: true,
};

function run(
  model: Model,
  settings: StudioRoverSettings,
  changes: Partial<typeof probe> & { baseHeightMeters?: number } = {},
) {
  const { drive, robot } = scene(model, settings);
  const sim = createSpatialPhysics(
    {
      ...empty,
      robot,
      initialPose: { xMeters: 0.3, yMeters: 0.5, headingRadians: 0 },
      field: { ...empty.field, bodies: [{ ...probe, ...changes }] },
    },
    model,
    false,
    drive,
  );
  // Same shaft command for all builds. Only the installed geometry varies.
  for (let i = 0; i < 320; i++) sim.step(0.12, 0.12);
  return sim.read();
}

describe.each(['user', 'round'] as const)('%s constructor contacts', (model) => {
  it.each([2, 4, 6])('meets a 12 mm obstacle with the optical pair on %iWD', (count) => {
    const parts =
      count === 2 ? {} : { drivePack: (model === 'user' ? 'tt-' : 'n20-') + count + 'wd' };
    const { drive } = scene(model, { parts });
    const brackets = drive.elements.filter((part) => part.slot === 'motorMounts');
    expect(brackets).toHaveLength(count / 2);
    for (const [index, bracket] of brackets.entries()) {
      const expected = brackets[0]!.contacts![0]!.x + (drive.axleOffsets?.[index] ?? 0);
      expect(bracket.contacts![0]!.x).toBeCloseTo(expected, 9);
    }
    expect(drive.elements.reduce((a, b) => a + b.mass, 0)).toBeCloseTo(drive.mass, 8);
    const fixed = run(model, { parts });
    expect(fixed.bodies![0]!.xMeters).toBe(probe.xMeters);
    // The PCB underside is at 17 mm. At this height the optical pair
    // touches first, 35.33 mm (TT) or 33.44 mm (splayed N20) ahead of the axle.
    expect(0.44 - fixed.pose.xMeters).toBeCloseTo(model === 'user' ? 0.03533 : 0.03344, 3);
    const free = run(model, { parts }, { fixed: false });
    expect(free.bodies![0]!.xMeters).toBeGreaterThan(0.5);
    expect(free.pose.xMeters).toBeGreaterThan(0.46);
    expect(run(model, { parts: { ...parts, lineSensor: null } }).pose.xMeters).toBeGreaterThan(
      0.46,
    );
  });
  it('pushes a 20 mm block with a single board, then clears it after lifting the boards', () => {
    const target = { depthMeters: 0.02, yMeters: model === 'user' ? 0.522 : 0.51937, fixed: false };
    expect(run(model, {}, target).bodies![0]!.xMeters).toBeGreaterThan(0.5);
    const raised = { placements: { lineSensor: { y: model === 'user' ? -0.022 : -0.005 } } };
    const clear = run(model, raised, target);
    expect(clear.bodies![0]!.xMeters).toBeCloseTo(probe.xMeters, 4);
    expect(clear.pose.xMeters).toBeGreaterThan(0.46);
  });
  it('stops at the lower deck on a tall obstacle', () => {
    const result = run(model, {}, { heightMeters: 0.08 });
    expect(0.44 - result.pose.xMeters).toBeCloseTo(model === 'user' ? 0.08589 : 0.0715, 3);
  });
  it('preserves the mounted side of the bracket when fitting the range calibration', () => {
    const { assembly, robot } = scene(model);
    const fitted = fittedDrive(assembly, { ...robot, sensorForwardMeters: 0.11 })!;
    const barrel = fitted.elements
      .find((p) => p.slot === 'sensor')!
      .contacts!.find((c) => c.surface === 'barrel')!;
    expect(barrel.z).toBeCloseTo(model === 'user' ? 0.098 : 0.0482, 7);
    expect(barrel.x + barrel.length / 2).toBeCloseTo(0.11015, 7);
  });
  it.each(['sensor-hcsr04', 'sensor-ping3'])('hits a shelf with the front of %s', (sensor) => {
    const settings = {
      parts: { sensor },
      placements: { sensor: { z: model === 'user' ? -0.115 : -0.066 } },
    };
    const shelf = { baseHeightMeters: model === 'user' ? 0.091 : 0.041, heightMeters: 0.014 };
    const result = run(model, settings, shelf);
    const { robot } = scene(model, settings);
    expect(0.44 - result.pose.xMeters).toBeCloseTo(robot.sensorForwardMeters + 0.00015, 3);
    const removed = run(model, { parts: { sensor: null } }, shelf);
    expect(removed.pose.xMeters - result.pose.xMeters).toBeGreaterThan(0.01);
  });
});

it('allows a 20 mm strip between the TT boards until a centre board is fitted', () => {
  const strip = { depthMeters: 0.02 };
  expect(run('user', {}, strip).pose.xMeters).toBeGreaterThan(0.46);
  expect(run('user', { lineSensorCount: 3 }, strip).pose.xMeters).toBeLessThan(0.41);
});

it.each(['lineSensor-qtr1a', 'lineSensor-tcrt5000', 'lineSensor-tcrt5000-analog'])(
  'keeps %s on its rotated mount',
  (lineSensor) => {
    const { drive } = scene('user', {
      parts: { lineSensor },
      placements: { lineSensor: { x: 0.004, rotation: 0.2 } },
    });
    const shapes = drive.elements.find((p) => p.slot === 'lineSensor')!.contacts!;
    expect(drive.line).toHaveLength(2);
    for (const optical of drive.line) {
      const pair = shapes.find((s) => Math.hypot(s.x - optical.x, s.y - optical.y) < 1e-8)!;
      expect(pair.yaw).toBeCloseTo(0.2, 8);
      expect(pair.z - pair.height / 2).toBeCloseTo(optical.z, 8);
    }
  },
);

it('keeps side cutouts and the gap between sonar barrels on a calibrated TT', () => {
  const { assembly, drive, robot } = scene('user');
  const deck = drive.elements.find((p) => p.slot === 'chassis')!;
  const middle = deck.contacts!.find((s) => Math.abs(s.x - deck.x) < s.length / 2)!;
  expect(middle.width).toBeCloseTo(0.09, 6);
  const fitted = fittedDrive(assembly, {
    ...robot,
    sensorForwardMeters: 0.105,
    sensorLateralMeters: 0.02,
    sensorHeadingRadians: Math.PI / 2,
  })!;
  const pair = fitted.elements
    .find((p) => p.slot === 'sensor')!
    .contacts!.filter((s) => s.surface === 'barrel');
  expect(pair).toHaveLength(2);
  for (const barrel of pair) {
    expect(barrel.yaw).toBeCloseTo(Math.PI / 2, 8);
    expect(barrel.y + barrel.length / 2).toBeCloseTo(0.02015, 8);
    expect(Math.abs(barrel.x - 0.105) - barrel.width / 2).toBeGreaterThan(0.004);
  }
});
