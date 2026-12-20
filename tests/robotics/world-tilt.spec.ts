import { graspSurface } from '@asa-lab/robotics/world-document';
import { describe, it, expect } from 'vitest';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import {
  createStudioEmptyField,
  createRoboticsBody,
  createRoboticsBall,
  setRoboticsPhysicsMode,
  bodyExtents,
  bodyRotation,
  supportBottom,
  type RoboticsBody,
} from '@asa-lab/robotics/world-document';
import {
  parseRoboticsWorldDocument,
  createRoboticsWorldState,
  spatialEcho,
  decodeSavedRoboticsField,
} from '@asa-lab/robotics/world';

const world = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
const place = { xMeters: 0.55, yMeters: 0.85 };
const box = {
  ...createRoboticsBody('box', 'crate', place),
  kind: 'box' as const,
  widthMeters: 0.16,
  depthMeters: 0.08,
  heightMeters: 0.12,
  headingRadians: 0.45,
  tiltXRadians: 0.26,
  tiltYRadians: -0.37,
};
const can = {
  ...createRoboticsBody('can', 'tin', place),
  kind: 'can' as const,
  radiusMeters: 0.033,
  heightMeters: 0.114,
  tiltXRadians: Math.PI / 2,
};
function scene(...bodies: RoboticsBody[]) {
  return { ...world, field: { ...world.field, balls: [], bodies } };
}
describe('Studio authored spatial rotations', () => {
  it('keeps the same transform through saving, initial pose and actual physics', () => {
    const field = scene(box);
    const decoded = decodeSavedRoboticsField(
      createStudioEmptyField(),
      JSON.parse(JSON.stringify(field)),
    );
    expect(decoded.field.bodies![0]).toMatchObject(box);
    const before = createRoboticsWorldState(field).bodies![0]!;
    const model = createSpatialPhysics(field);
    const initial = model.read().bodies[0]!;
    expect(initial.spatial!.rotation).toEqual(bodyRotation(box));
    expect(initial.spatial!.centerZMeters).toBeCloseTo(before.spatial!.centerZMeters, 10);
    expect(initial.elevationMeters).toBe(0);
    let after = initial;
    for (let step = 0; step < 100; step++) after = model.step(0, 0).bodies[0]!;
    expect(after.spatial!.rotation).not.toEqual(initial.spatial!.rotation);
    expect(after.spatial!.centerZMeters).toBeCloseTo(
      bodyExtents(box, after.spatial!.rotation).z,
      2,
    );
  });
  it('keeps the lowest point of a horizontal can on the support and measures the end cap', () => {
    const field = scene(can);
    expect(bodyExtents(can).z).toBeCloseTo(0.033, 10);
    expect(bodyExtents(can).y).toBeCloseTo(0.057, 10);
    expect(createSpatialPhysics(field).read().bodies[0]!.spatial!.centerZMeters).toBeCloseTo(
      0.033,
      10,
    );
    expect(
      spatialEcho(field, { xMeters: place.xMeters, yMeters: 0.5 }, 0, 1, 0.033, can, can),
    ).toBeCloseTo(place.yMeters - 0.5 - 0.057, 8);
  });
  it('computes centred first contact instead of stacking on the highest distant corner', () => {
    const lower = { ...box, fixed: true };
    const small = {
      ...box,
      id: 'small',
      tiltXRadians: 0,
      tiltYRadians: 0,
      widthMeters: 0.03,
      depthMeters: 0.03,
    };
    for (const load of [small, can]) {
      const base = supportBottom(lower, 0, load);
      expect(base).toBeLessThan(2 * bodyExtents(lower).z);
      expect(
        parseRoboticsWorldDocument(scene(lower, { ...load, baseHeightMeters: base })),
      ).toMatchObject({ ok: true });
      expect(
        parseRoboticsWorldDocument(scene({ ...load, baseHeightMeters: base - 0.002 }, lower)),
      ).toMatchObject({ ok: false });
    }
    const sphere = createRoboticsBall('s', place);
    const base = supportBottom(lower, 0, sphere);
    expect(
      parseRoboticsWorldDocument({
        ...world,
        field: { ...world.field, bodies: [lower], balls: [{ ...sphere, baseHeightMeters: base }] },
      }).ok,
    ).toBe(true);
  });
  it('rejects off-field overhangs, non-finite angles and lossy planar conversion', () => {
    for (const body of [
      { ...can, yMeters: 0.04 },
      { ...box, tiltXRadians: Infinity },
      { ...box, tiltYRadians: 4 },
    ]) {
      expect(parseRoboticsWorldDocument(scene(body)).ok).toBe(false);
    }
    expect(() => setRoboticsPhysicsMode(scene(box), 'dynamic')).toThrow(/наклон/);
    expect(
      parseRoboticsWorldDocument({ ...scene(box), physicsProfile: 'rigid-body-2d-v1' }).ok,
    ).toBe(false);
  });
});

it('supports flat side faces but does not invent suction on a curved can', () => {
  const onSide = { ...box, tiltXRadians: Math.PI / 2, tiltYRadians: 0 };
  const face = graspSurface(onSide);
  expect(face.flat).toBe(true);
  expect(face.height).toBe(box.depthMeters);
  expect([face.width, face.depth].sort()).toEqual([box.widthMeters, box.heightMeters].sort());
  expect(graspSurface({ ...can, tiltXRadians: Math.PI / 2, tiltYRadians: 0 }).flat).toBe(false);
  expect(graspSurface(box).flat).toBe(false);
});
