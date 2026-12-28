import { describe, it, expect } from 'vitest';
import {
  createRoboticsBody,
  createRoboticsBall,
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  bodyRotation,
  basis,
  roadFrame,
  terrainFrame,
  terrainHull,
  terrainHeight,
  terrainBottom,
  type RoboticsRectObstacle,
  type RoboticsWorldV3Document,
} from '../domain/world-document.js';
import { rotateRoboticsObject } from '../domain/world-authoring.js';
import {
  createRoboticsWorldState,
  parseRoboticsWorldDocument,
  restartRoboticsCourse,
  worldForSavedField,
} from '../domain/world.js';
import { createSpatialPhysics } from '../domain/world-physics-spatial.js';
import { floorProbe, staticEcho } from '../domain/studio-sensors.js';
import { intersectsTerrain } from '../domain/world-terrain.js';

const empty = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
const centre = { xMeters: 0.6, yMeters: 1.2 };
const ball = {
  ...createRoboticsBall('sphere', centre),
  radiusMeters: 0.05,
  contactFrictionCoefficient: 0.55,
  rollingResistanceCoefficient: 0,
  restitution: 0,
};
const pose = { tiltXRadians: 0.08, tiltYRadians: -0.07, headingRadians: 0.33 };
const wall = (variantId: string): RoboticsRectObstacle => ({
  id: 'deck',
  xMeters: 0.3,
  yMeters: 0.9,
  widthMeters: 0.6,
  heightMeters: 0.6,
  verticalHeightMeters: 0.03,
  appearance: { variantId, color: '#113355', material: 'wood' },
});
const field = (patch: Partial<RoboticsWorldV3Document['field']>) => ({
  ...empty,
  field: { ...empty.field, balls: [], bodies: [], obstacles: [], ...patch },
});
function expectRotation(actual: readonly number[], expected: readonly number[]) {
  expect(Math.abs(actual.reduce((s, n, i) => s + n * expected[i]!, 0))).toBeCloseTo(1, 10);
}

describe('Studio field rotations', () => {
  it('restores only the previous centre-height contact on a sloped ramp', () => {
    const deck = wall('ramp-30');
    const cargo = {
      ...createRoboticsBody('box', 'item', centre),
      widthMeters: 0.03,
      depthMeters: 0.03,
      heightMeters: 0.03,
      baseHeightMeters: 0.015,
    };
    for (const scene of [
      field({ obstacles: [deck], balls: [{ ...ball, baseHeightMeters: 0.015 }] }),
      field({ obstacles: [deck], bodies: [cargo] }),
    ]) {
      const loaded = parseRoboticsWorldDocument(scene);
      if (!loaded.ok) throw Error(loaded.message);
      const object = loaded.world.field.balls[0] ?? loaded.world.field.bodies![0];
      expect(object.baseHeightMeters).toBeCloseTo(terrainBottom([deck], object), 9);
      expect(object.baseHeightMeters).toBeGreaterThan(0.015);
      expect(parseRoboticsWorldDocument(loaded.world)).toEqual(loaded);
    }
    expect(
      parseRoboticsWorldDocument(
        field({ obstacles: [deck], bodies: [{ ...cargo, baseHeightMeters: 0.0149 }] }),
      ).ok,
    ).toBe(false);
  });
  it('keeps the original 100 mm height of a plain wall without metadata', () => {
    const barrier = { id: 'wall', xMeters: 0.8, yMeters: 1, widthMeters: 0.1, heightMeters: 0.3 };
    const ray = { x: 0, y: 1.1, z: 0.09, dx: 1, dy: 0, dz: 0 };
    expect(staticEcho(ray, [barrier])).toBeCloseTo(0.8, 9);
    expect(staticEcho({ ...ray, z: 0.101 }, [barrier])).toBe(Infinity);
  });
  it('keeps the actual hit altitude for the sensor marker on an elevated bank', () => {
    const deck = { ...wall('platform-30'), tiltXRadians: 0.2, baseHeightMeters: 0.02 };
    const start = { ...centre, headingRadians: Math.PI / 2 };
    const chassis = {
      ...roadFrame([deck], start, 0.0325 * 1.25),
      velocityZMetersPerSecond: 0,
      spin: [0, 0, 0] as const,
    };
    const hit = floorProbe(start, chassis, 0.0325, [deck], { x: 0.08, y: 0, z: 0.01 })!;
    expect(hit.zMeters).toBeGreaterThan(0.12);
    expect(hit.zMeters).toBeCloseTo(terrainHeight([deck], hit.xMeters, hit.yMeters, Infinity), 9);
  });
  it('does not keep a spatial-only profile for a complete revolution', () => {
    const scene = field({
      balls: [{ ...ball, tiltXRadians: Math.sin(2 * Math.PI) }],
      obstacles: [{ ...wall('platform-30'), tiltYRadians: Math.sin(-2 * Math.PI) }],
    });
    expect(setRoboticsPhysicsMode(scene, 'dynamic').physicsProfile).toBe('rigid-body-2d-v1');
    const decoded = parseRoboticsWorldDocument(scene);
    if (!decoded.ok) throw Error(decoded.message);
    expect(decoded.world.field.balls[0].tiltXRadians).toBeUndefined();
    expect(decoded.world.field.obstacles[0].tiltYRadians).toBeUndefined();
  });
  it.each([0.72, Math.PI / 2, -Math.PI / 2])(
    'retains the sphere orientation through JSON, start, reset and restart at pitch %s',
    (tiltYRadians) => {
      const sample = { ...ball, ...pose, tiltYRadians };
      const source = field({ balls: [sample] });
      const loaded = parseRoboticsWorldDocument(JSON.parse(JSON.stringify(source)));
      if (!loaded.ok) throw Error(loaded.message);
      const turned = rotateRoboticsObject(loaded.world, 'ball:sphere', Math.PI / 2);
      expect(turned.field.balls[0]).toMatchObject({
        ...centre,
        radiusMeters: ball.radiusMeters,
        tiltYRadians,
      });
      const roll = bodyRotation(sample);
      const state = createRoboticsWorldState(loaded.world);
      expectRotation(state.balls[0]!.spatial!.rotation, roll);
      const sim = createSpatialPhysics(source);
      const first = sim.read().balls[0]!;
      expectRotation(first.spatial!.rotation, roll);
      expect(first.spatial!.spin).toEqual([0, 0, 0]);
      expect(first.spatial!.centerZMeters).toBeCloseTo(ball.radiusMeters, 10);
      const restarted = restartRoboticsCourse(source, { ...state, ...sim.read() });
      if (!restarted.ok) throw Error(restarted.message);
      expectRotation(bodyRotation(restarted.world.field.balls[0]!), roll);
      expect(sim.step(0, 0).balls[0]).toMatchObject(centre);
      expect(createSpatialPhysics(source).read().balls[0]).toEqual(first);
    },
  );
  it('does not silently flatten imported fields or switch a rotated scene to a flat solver', () => {
    const dynamic = createStudioEmptyField();
    for (const rotated of [
      field({ balls: [{ ...ball, ...pose }] }),
      field({ obstacles: [{ ...wall('hill-30'), ...pose }] }),
    ]) {
      expect(worldForSavedField(dynamic, rotated.field).physicsProfile).toBe('rigid-body-3d-v1');
      expect(() => setRoboticsPhysicsMode(rotated, 'dynamic')).toThrow(/3D/);
      expect(parseRoboticsWorldDocument({ ...dynamic, field: rotated.field }).ok).toBe(false);
    }
    for (const tiltXRadians of [NaN, Math.PI + 0.001, Infinity]) {
      expect(parseRoboticsWorldDocument(field({ balls: [{ ...ball, tiltXRadians }] })).ok).toBe(
        false,
      );
      expect(
        parseRoboticsWorldDocument(field({ obstacles: [{ ...wall('ramp-30'), tiltXRadians }] })).ok,
      ).toBe(false);
    }
  });
  it.each(['ramp-30', 'hill-30', 'platform-30', 'arch-garage', 'wall-board'])(
    'anchors the lowest vertex of %s at the specified elevation',
    (variant) => {
      for (const tiltXRadians of [0.2, Math.PI / 2, Math.PI]) {
        const item = { ...wall(variant), ...pose, tiltXRadians, baseHeightMeters: 0.14 };
        const points = terrainHull(item);
        expect(Math.min(...points.map((p) => p.z))).toBeCloseTo(0.14, 10);
        expectRotation(terrainFrame(item).rotation, bodyRotation(item));
        expect(parseRoboticsWorldDocument(field({ obstacles: [item] })).ok).toBe(true);
      }
    },
  );
  it('checks the actual rotated wall outline against the field border', () => {
    const standing = {
      ...wall('wall-board'),
      xMeters: 0.02,
      widthMeters: 0.04,
      verticalHeightMeters: 0.2,
    };
    expect(parseRoboticsWorldDocument(field({ obstacles: [standing] })).ok).toBe(true);
    const toppled = { ...standing, tiltYRadians: Math.PI / 2 };
    expect(parseRoboticsWorldDocument(field({ obstacles: [toppled] })).ok).toBe(false);
    expect(
      parseRoboticsWorldDocument(
        field({ obstacles: [{ ...toppled, xMeters: 0.12 }], balls: [{ ...ball, xMeters: 0.22 }] }),
      ).ok,
    ).toBe(false);
  });
  it('supports a sphere on an edge, a corner and the finite summit of a hill', () => {
    const deck = wall('platform-30');
    const expected = 0.03 + Math.sqrt(0.05 ** 2 - 0.03 ** 2) - 0.05;
    expect(terrainBottom([deck], { ...ball, xMeters: 0.93 })).toBeCloseTo(expected, 9);
    expect(terrainBottom([deck], { ...ball, xMeters: 0.918, yMeters: 1.524 })).toBeCloseTo(
      expected,
      9,
    );
    expect(terrainBottom([wall('hill-30')], ball)).toBeCloseTo(0.03, 9);
    expect(terrainBottom([{ ...deck, baseHeightMeters: 0.25 }], ball)).toBe(0);
  });
  it('uses the transformed solid underside and the lintel for echo and rejects phantom surfaces', () => {
    const down = { x: 0.6, y: 1.2, z: 0.4, dx: 0, dy: 0, dz: -1 };
    const ramp = { ...wall('ramp-30'), tiltXRadians: Math.PI };
    expect(staticEcho(down, [ramp])).toBeCloseTo(0.37, 9);
    expect(staticEcho({ ...down, x: 0.91 }, [ramp])).toBeCloseTo(0.4, 9);
    const arch = { ...wall('arch-garage'), verticalHeightMeters: 0.2 };
    const forward = { x: 0.6, y: 0.4, z: 0.19, dx: 0, dy: 1, dz: 0 };
    expect(staticEcho(forward, [arch])).toBeCloseTo(0.5, 9);
    expect(staticEcho({ ...forward, z: 0.1 }, [arch])).toBe(Infinity);
    expect(
      staticEcho({ ...forward, z: 0.1 }, [{ ...arch, tiltXRadians: Math.PI / 2 }]),
    ).toBeCloseTo(0.7, 9);
  });
  it('places a box corner on the same compound slope seen by the range sensor', () => {
    const deck = { ...wall('platform-30'), ...pose };
    const box = {
      kind: 'box' as const,
      ...centre,
      widthMeters: 0.1,
      depthMeters: 0.08,
      heightMeters: 0.05,
      headingRadians: 0,
    };
    const cornerHeights = [-0.05, 0.05].flatMap((dx) =>
      [-0.04, 0.04].map(
        (dy) =>
          1 -
          staticEcho(
            { x: centre.xMeters + dx, y: centre.yMeters + dy, z: 1, dx: 0, dy: 0, dz: -1 },
            [deck],
          ),
      ),
    );
    const bottom = terrainBottom([deck], box);
    expect(bottom).toBeCloseTo(Math.max(...cornerHeights), 8);
    expect(intersectsTerrain([deck], box, bottom - 0.001)).toBe(true);
    expect(intersectsTerrain([deck], box, bottom)).toBe(false);
  });
  it('resolves two-axis contact, rolling acceleration and orientation after restart', () => {
    const deck = { ...wall('platform-30'), ...pose };
    const source = field({ obstacles: [deck], balls: [{ ...ball, ...pose }] });
    const sim = createSpatialPhysics(source);
    const [nx, ny, nz] = basis(bodyRotation(deck))[2];
    const start = sim.read().balls[0]!;
    const h = terrainHeight([deck], 0.6, 1.2, Infinity);
    expect(start.spatial!.centerZMeters).toBeCloseTo(h + ball.radiusMeters / nz, 8);
    const speed = Math.hypot(nx, ny);
    const elapsed = 0.3;
    for (let i = 0; i < 60; i++) sim.step(0, 0);
    const after = sim.read().balls[0]!,
      frame = after.spatial!;
    const along =
      ((after.velocityXMetersPerSecond * nx + after.velocityYMetersPerSecond * ny) / speed) * nz -
      frame.velocityZMetersPerSecond * speed;
    const spin = (frame.spin[1] * nx - frame.spin[0] * ny) / speed;
    expect(Math.abs(along - (5 / 7) * 9.81 * speed * elapsed)).toBeLessThan(0.003);
    expect(Math.abs(along - ball.radiusMeters * spin)).toBeLessThan(0.002);
    expect(frame.rotation).not.toEqual(start.spatial!.rotation);
    const restart = restartRoboticsCourse(source, {
      ...createRoboticsWorldState(source),
      ...sim.read(),
    });
    if (!restart.ok) throw Error(restart.message);
    expectRotation(bodyRotation(restart.world.field.balls[0]!), frame.rotation);
  });
});

describe('Studio field start and restart contacts', () => {
  const start = { ...centre, headingRadians: 0 };
  const deck = {
    ...wall('platform-30'),
    xMeters: 0.45,
    yMeters: 1.05,
    widthMeters: 0.3,
    heightMeters: 0.3,
    tiltXRadians: Math.PI / 9,
  };
  it('starts on a 20° slope above a gap too low to drive through', () => {
    const source = { ...field({ obstacles: [deck] }), initialPose: start };
    const height = 1 - staticEcho({ x: 0.6, y: 1.2, z: 1, dx: 0, dy: 0, dz: -1 }, [deck]);
    expect(height).toBeGreaterThan(0.065);
    expect(terrainHeight([deck], 0.6, 1.2)).toBeCloseTo(height, 9);
    expect(parseRoboticsWorldDocument(source).ok).toBe(true);
    const chassis = createSpatialPhysics(source).read().chassis!;
    expectRotation(chassis.rotation, bodyRotation(deck));
    const halfZ = Math.max(0.026, source.robot.wheelRadiusMeters * 1.25);
    expect(chassis.centerZMeters).toBeCloseTo(height + halfZ / Math.cos(deck.tiltXRadians), 9);
  });
  it.each(['tiltXRadians', 'tiltYRadians'] as const)(
    'rejects a start inside an upright deck on %s and permits an unobstructed underpass',
    (axis) => {
      const vertical = { ...deck, tiltXRadians: 0, [axis]: Math.PI / 2 };
      const scene = (obstacle: RoboticsRectObstacle) => ({
        ...field({ obstacles: [obstacle] }),
        initialPose: start,
      });
      expect(terrainHeight([vertical], 0.6, 1.2)).toBe(0);
      expect(terrainHeight([vertical], 0.6, 1.2, Infinity)).toBeCloseTo(0.3);
      expect(parseRoboticsWorldDocument(scene(vertical)).ok).toBe(false);
      const raised = { ...vertical, baseHeightMeters: 0.2 };
      expect(terrainHeight([raised], 0.6, 1.2)).toBe(0);
      expect(parseRoboticsWorldDocument(scene(raised)).ok).toBe(true);
    },
  );
  it('only removes submillimetre solver overlap at restart, preserving gaps and invalid edits', () => {
    const platform = wall('platform-30');
    const box = { ...createRoboticsBody('box', 'cargo', centre), xMeters: 0.75, ...pose };
    const source = field({ obstacles: [platform], balls: [ball], bodies: [box] });
    const state = createRoboticsWorldState(source);
    const sample = createSpatialPhysics(source).read();
    const restart = (offset: number) => {
      const shift = (body: (typeof sample.balls)[number] | (typeof sample.bodies)[number]) => ({
        ...body.spatial!,
        centerZMeters: body.spatial!.centerZMeters + offset,
      });
      return restartRoboticsCourse(source, {
        ...state,
        balls: sample.balls.map((b) => ({ ...b, spatial: shift(b) })),
        bodies: sample.bodies.map((b) => ({ ...b, spatial: shift(b) })),
      });
    };
    const contact = restart(-0.00001);
    if (!contact.ok) throw Error(contact.message);
    expect(contact.world.field.balls[0]!.baseHeightMeters).toBeCloseTo(0.03, 9);
    expect(contact.world.field.bodies![0]!.baseHeightMeters).toBeCloseTo(0.03, 9);
    expectRotation(bodyRotation(contact.world.field.bodies![0]!), bodyRotation(box));
    const above = restart(0.00001);
    if (!above.ok) throw Error(above.message);
    expect(above.world.field.balls[0]!.baseHeightMeters).toBeCloseTo(0.03001, 9);
    expect(above.world.field.bodies![0]!.baseHeightMeters).toBeCloseTo(0.03001, 9);
    expect(restart(-0.003).ok).toBe(false);
    expect(
      parseRoboticsWorldDocument(
        field({ obstacles: [platform], balls: [{ ...ball, baseHeightMeters: 0.02999 }] }),
      ).ok,
    ).toBe(false);
  });
  it('returns a settled ball to the same contact after an actual solver run', () => {
    const source = field({ obstacles: [wall('platform-30')], balls: [ball] });
    const sim = createSpatialPhysics(source);
    for (let i = 0; i < 120; i++) sim.step(0, 0);
    const sample = sim.read();
    const restart = restartRoboticsCourse(source, {
      ...createRoboticsWorldState(source),
      ...sample,
    });
    if (!restart.ok) throw Error(restart.message);
    expect(restart.world.field.balls[0]!.baseHeightMeters).toBeCloseTo(0.03, 5);
  });
});
