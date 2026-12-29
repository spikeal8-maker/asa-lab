// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { Line, Mesh, PerspectiveCamera, OrthographicCamera, Vector2, Vector3 } from 'three';
import {
  createRoboticsWorldV3Document,
  type RoboticsWorldDocument,
  createRoboticsBody,
  createRoboticsWall,
  bodyExtents,
  bodyRotation,
  terrainFrame,
  roadFrame,
  terrainPivot,
  terrainHull,
} from '@asa-lab/robotics/world-document';
import { createFieldSpatialScene, defaultFieldGuides } from '../field-spatial-scene';
import { fieldOrbit } from '../studio-field-orbit';
import {
  fieldResizeTarget,
  fieldPivot,
  fieldCardCorner,
  fieldGrips,
  cornerPositions,
  gripAxis,
  gripHitArea,
  nearestRing,
  gripCenter,
  gripPositions,
  resizeFromFace,
  axisCoordinate,
} from '../studio-field-handles';
import {
  buildCatalogBall,
  buildCatalogWall,
  buildCatalogBody,
  FIELD_CATALOG,
} from '../field-object-presets';
import { measureRoboticsDistance, parseRoboticsWorldDocument } from '../world';

function specimen(angle = 0, tilt = 0): RoboticsWorldDocument {
  const base = createRoboticsWorldV3Document('practice', 'spatial');
  const box = createRoboticsBody('box', 'item', { xMeters: 1, yMeters: 1 });
  if (box.kind !== 'box') throw new Error('box');
  const item = {
    ...box,
    widthMeters: 0.1,
    depthMeters: 0.12,
    heightMeters: 0.14,
    massKg: 0.2,
    headingRadians: angle,
    tiltXRadians: tilt,
    tiltYRadians: tilt / 2,
  };
  const board = {
    ...createRoboticsWall('board', { xMeters: 1.55, yMeters: 1.5 }),
    widthMeters: 0.22,
    heightMeters: 0.04,
    verticalHeightMeters: 0.08,
    massKg: 0.4,
    headingRadians: angle,
  };
  return {
    ...base,
    initialPose: { ...base.initialPose, xMeters: 0.35, yMeters: 0.35 },
    field: {
      ...base.field,
      widthMeters: 2.4,
      heightMeters: 2.4,
      balls: [],
      floorMarks: [],
      bodies: [item],
      obstacles: [board],
    },
  };
}
const assembly = { version: 1, selected: 'user', arms: {} } as const;
function withScene(
  world: RoboticsWorldDocument,
  check: (view: ReturnType<typeof createFieldSpatialScene>) => void,
) {
  const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const view = createFieldSpatialScene(world, () => {}, false, assembly);
  try {
    check(view);
  } finally {
    view.dispose();
    spy.mockRestore();
  }
}

const angles = { headingRadians: 0.36, tiltXRadians: 0.41, tiltYRadians: -0.58 };

it.each(FIELD_CATALOG.filter((item) => item.studio?.kind === 'ball'))(
  'turns $id about its centre while its footprint, focus and placement stay anchored',
  (variant) => {
    const source = specimen();
    const ball = {
      ...buildCatalogBall('rolling', { xMeters: 0.57, yMeters: 1.55 }, variant),
      ...angles,
    };
    const world = { ...source, field: { ...source.field, balls: [ball] } };
    const key = 'ball:rolling';
    const pivot = fieldPivot(world, key)!;
    expect(pivot).toMatchObject({ xMeters: ball.xMeters, yMeters: ball.yMeters });
    withScene(world, (view) => {
      view.applySnapshot(undefined, undefined, false, key);
      const root = view.selectionRoot(key)!;
      const footprint = view.scene.getObjectByName('selection-footprint')!;
      const position = new Vector3(ball.xMeters, ball.yMeters, ball.radiusMeters);
      expect(root.position).toEqual(position);
      expect(root.quaternion.toArray()).toEqual(bodyRotation(ball));
      expect(footprint.position.x).toEqual(ball.xMeters);
      expect(footprint.position.z).toBeLessThan(0.005);
      const yaw = Math.PI / 3;
      view.applySnapshot(undefined, undefined, false, key, {
        key,
        dxMeters: 0,
        dyMeters: 0,
        pivot,
        yaw,
      });
      expect(root.quaternion.toArray()).toEqual(bodyRotation(ball, angles.headingRadians + yaw));
      const changed = { ...angles, tiltXRadians: 1.75, headingRadians: 0 };
      view.applySnapshot(undefined, undefined, false, key, {
        key,
        dxMeters: 0,
        dyMeters: 0,
        angles: changed,
      });
      expect(root.quaternion.toArray()).toEqual(bodyRotation(changed));
      expect(root.position).toEqual(position);
      const focus = new Vector3();
      view.readFocus(key, focus);
      expect(focus).toEqual(position);
      view.setPlacementPreview({ key, kind: 'ball', object: { ...ball, ...changed }, valid: true });
      const placement = view.scene.getObjectByName('field-placement-preview')!;
      if (['ball-table-tennis', 'ball-pool-50', 'ball-pool-70'].includes(variant.id)) {
        expect(view.readPlacementPreview()).toMatchObject({
          kind: 'ball',
          valid: true,
          meshCount: 1,
        });
        for (const group of [root, placement]) {
          const sphere = group.children[0] as Mesh;
          expect(sphere).toBeInstanceOf(Mesh);
          sphere.geometry.computeBoundingSphere();
          expect(sphere.geometry.boundingSphere!.radius).toBeCloseTo(ball.radiusMeters, 7);
        }
      }
      expect(placement.position).toEqual(root.position);
      expect(placement.quaternion.toArray()).toEqual(root.quaternion.toArray());
      view.applySnapshot(undefined, undefined, false, key);
      expect(root.quaternion.toArray()).toEqual(bodyRotation(ball));
      expect(root.position).toEqual(position);
    });
  },
);

it.each(['ramp-30', 'hill-30', 'platform-30', 'arch-garage', 'wall-board'])(
  'projects the rotated %s and restores the frame after resizing or cancelling',
  (id) => {
    const source = specimen();
    const wall = {
      ...buildCatalogWall(
        'test',
        { xMeters: 1.2, yMeters: 1.55 },
        FIELD_CATALOG.find((i) => i.id === id),
      ),
      ...angles,
      baseHeightMeters: 0.11,
    };
    const world = { ...source, field: { ...source.field, obstacles: [wall] } };
    const key = 'wall:test';
    const target = fieldResizeTarget(world, key)!;
    expect(target.orientation.toArray()).toEqual(bodyRotation(wall));
    withScene(world, (view) => {
      const root = view.selectionRoot(key)!;
      const assertPose = (expected: typeof target.wall) => {
        const { x, y, z, rotation } = terrainFrame(expected!);
        expect(root.position).toEqual(new Vector3(x, y, z));
        expect(root.quaternion.toArray()).toEqual(rotation);
        const center = terrainPivot(expected!);
        expect(
          gripCenter(root, target.size).distanceTo(new Vector3(center.x, center.y, center.z)),
        ).toBeLessThan(1e-8);
        const bottom = Math.min(...terrainHull(expected!).map((v) => v.z));
        expect(bottom).toBeCloseTo(wall.baseHeightMeters, 8);
        const contact = view.scene.getObjectByName('selection-footprint')!;
        expect(contact.position.z).toBeCloseTo(bottom + 0.0035, 8);
        expect(contact.getObjectByName('tilted-contact')!.visible).toBe(true);
      };
      view.applySnapshot(undefined, undefined, false, key);
      assertPose(wall);
      const changed = { ...angles, tiltYRadians: 1.09 };
      view.applySnapshot(undefined, undefined, false, key, {
        key,
        dxMeters: 0,
        dyMeters: 0,
        angles: changed,
      });
      assertPose({ ...wall, ...changed });
      view.applySnapshot(undefined, undefined, false, key);
      assertPose(wall);
      for (const grip of fieldGrips) {
        const draft = resizeFromFace(target, grip, 0.02, true)!;
        view.previewResize(draft);
        assertPose(draft.world.field.obstacles[0]);
        view.previewResize(null);
        assertPose(wall);
      }
      view.setPlacementPreview({ key, kind: 'wall', object: wall, valid: true });
      const placement = view.scene.getObjectByName('field-placement-preview')!;
      expect(placement.position).toEqual(root.position);
      expect(placement.quaternion.toArray()).toEqual(root.quaternion.toArray());
      expect(view.readPlacementPreview()).toMatchObject({
        xMeters: wall.xMeters,
        yMeters: wall.yMeters,
      });
    });
  },
);

it('aligns the robot to the support under the dragged start and restores it on cancel', () => {
  const source = specimen();
  const wall = {
    ...buildCatalogWall(
      'support',
      { xMeters: 0.6, yMeters: 0.62 },
      FIELD_CATALOG.find((i) => i.id === 'platform-30'),
    ),
    tiltXRadians: 0.12,
    tiltYRadians: -0.07,
  };
  const world = { ...source, field: { ...source.field, obstacles: [wall], bodies: [] } };
  const halfZ = Math.max(0.026, world.robot.wheelRadiusMeters * 1.25);
  const shown = {
    ...world.initialPose,
    xMeters: wall.xMeters + wall.widthMeters / 2,
    yMeters: wall.yMeters + wall.heightMeters / 2,
  };
  withScene(world, (view) => {
    const root = view.selectionRoot('robot')!;
    view.applySnapshot(undefined, undefined, false, 'robot');
    const before = root.position.clone();
    view.applySnapshot(undefined, undefined, false, 'robot', {
      key: 'robot',
      dxMeters: shown.xMeters - world.initialPose.xMeters,
      dyMeters: shown.yMeters - world.initialPose.yMeters,
    });
    const frame = roadFrame(world.field.obstacles, shown, halfZ);
    expect(Math.abs(root.quaternion.x) + Math.abs(root.quaternion.y)).toBeGreaterThan(0.01);
    expect(root.quaternion.toArray()).toEqual(frame.rotation);
    expect(gripCenter(root, [0, 0, 2 * halfZ]).z).toBeCloseTo(frame.centerZMeters, 8);
    view.applySnapshot(undefined, undefined, false, 'robot');
    expect(root.position).toEqual(before);
  });
});

it.each(fieldGrips)('anchors the other face and conserves density for $label', (grip) => {
  for (const key of ['body:item', 'wall:board'] as const) {
    const source = specimen(1.34);
    const target = fieldResizeTarget(source, key)!;
    const draft = resizeFromFace(target, grip, 0.043, true)!;
    const resized = fieldResizeTarget(draft.world, key)!;
    const center = (selection: typeof target) =>
      selection.wall
        ? new Vector3(
            selection.wall.xMeters + selection.size[0] / 2,
            selection.wall.yMeters + selection.size[1] / 2,
            selection.size[2] / 2,
          )
        : new Vector3(selection.body!.xMeters, selection.body!.yMeters, selection.size[2] / 2);
    const opposite = (selection: typeof target) =>
      center(selection).addScaledVector(
        gripAxis(grip, selection.orientation),
        -selection.size[grip.axis] / 2,
      );
    expect(opposite(target).distanceTo(opposite(resized))).toBeLessThan(1e-8);
    expect(resized.size[grip.axis] - target.size[grip.axis]).toBeCloseTo(0.04);
    expect((resized.wall ?? resized.body)!.massKg).toBeCloseTo(
      ((target.wall ?? target.body)!.massKg! * resized.size[grip.axis]) / target.size[grip.axis],
      7,
    );
    const result = parseRoboticsWorldDocument(draft.world);
    expect(result.ok, result.ok ? undefined : result.message).toBe(true);
    expect(
      resizeFromFace(target, grip, 0.043, false)!.size[grip.axis] - target.size[grip.axis],
    ).toBeCloseTo(0.043);
    expect(resizeFromFace(target, grip, NaN, true)).toBeNull();
    expect(fieldResizeTarget(source, key)!.size).toEqual(target.size);
  }
});

it('previews tilted faces on their support plane, restoring original mesh, footprint and materials', () => {
  const world = specimen(0.5, 0.32);
  const key = 'body:item';
  const target = fieldResizeTarget(world, key)!;
  withScene(world, (view) => {
    view.applySnapshot(undefined, undefined, false, null);
    const root = view.selectionRoot(key)!;
    const first = root.children.find((c) => c instanceof Mesh) as Mesh;
    const original = first.material;
    const position = root.position.clone();
    const footprint = view.scene.getObjectByName('selection-footprint')!;
    view.applySnapshot(undefined, undefined, false, key);
    const profile = footprint.getObjectByName('tilted-contact')!;
    expect(profile.visible).toBe(true);
    expect(profile).toBeInstanceOf(Line);
    const hull = (profile as Line).geometry;
    expect(hull.drawRange.count).toBe(7); // six vertices plus the closing point
    expect(Array.from(hull.getAttribute('position').array).slice(18, 21)).toEqual(
      Array.from(hull.getAttribute('position').array).slice(0, 3),
    );
    const originalHull = Array.from(hull.getAttribute('position').array).slice(0, 18);
    const highlighted = first.material;
    expect(highlighted).not.toBe(original);
    const before = footprint.scale.clone();
    for (const grip of fieldGrips) {
      const resized = resizeFromFace(target, grip, 0.03, true)!;
      view.previewResize(resized);
      view.previewResize(resized);
      expect(view.selectionRoot(key)).toBe(root);
      expect(first.material).toBe(highlighted);
      const center = gripCenter(root, target.size);
      const body = resized.world.field.bodies![0]!;
      expect(center.x).toBeCloseTo(body.xMeters);
      expect(center.y).toBeCloseTo(body.yMeters);
      expect(center.z).toBeCloseTo(bodyExtents(body).z);
      expect(Array.from(hull.getAttribute('position').array).slice(0, 18)).not.toEqual(
        originalHull,
      );
      view.previewResize(null);
      expect(Array.from(hull.getAttribute('position').array).slice(0, 18)).toEqual(originalHull);
      expect(root.position).toEqual(position);
      expect(root.scale.toArray()).toEqual([1, 1, 1]);
      expect(footprint.scale).toEqual(before);
    }
    view.applySnapshot(undefined, undefined, false, null);
    expect(first.material).toBe(original);
    expect(footprint.visible).toBe(false);
  });
});

it('does not expose size controls on protected or factory-sized items', () => {
  const world = specimen();
  const box = world.field.bodies![0]!;
  for (const body of [
    { ...box, editLocked: true },
    buildCatalogBody(
      'box',
      'item',
      box,
      FIELD_CATALOG.find((i) => i.id === 'foam-30'),
    ),
    createRoboticsBody('can', 'item', box),
  ])
    expect(
      fieldResizeTarget({ ...world, field: { ...world.field, bodies: [body] } }, 'body:item'),
    ).toBeUndefined();
  expect(fieldResizeTarget(world, 'robot')).toBeUndefined();
});

it('projects local face markers and measures axis travel in top and orbit cameras', () => {
  const world = specimen(0.6);
  const target = fieldResizeTarget(world, 'body:item')!;
  const rect = { left: 34, top: 69, width: 390, height: 480 };
  withScene(world, (view) => {
    view.applySnapshot(undefined, undefined, true, 'body:item');
    const root = view.selectionRoot('body:item')!;
    const center = gripCenter(root, target.size);
    for (const camera of [
      new OrthographicCamera(-1, 1, 1, -1, 0.01, 100),
      new PerspectiveCamera(38, 390 / 480, 0.01, 100),
    ]) {
      const top = camera instanceof OrthographicCamera;
      camera.position.set(top ? 1 : 3, top ? 1 : -2, 3);
      camera.lookAt(center);
      camera.updateMatrixWorld();
      const positions = gripPositions({ camera, root, ...rect }, target.size);
      const points = positions.flatMap((p) => (p ? [p.point] : []));
      expect(points).toHaveLength(top ? 4 : 5);
      const metersPerPixel = top
        ? 2 / rect.height
        : (2 * Math.tan((38 * Math.PI) / 360) * camera.position.distanceTo(center)) / rect.height;
      const radius = Math.max(0.0025, Math.min(0.018, metersPerPixel * 5));
      fieldGrips.forEach((grip, i) => {
        if (top && grip.axis === 2) return;
        const axis = gripAxis(grip, root.quaternion);
        const p = center
          .clone()
          .addScaledVector(axis, target.size[grip.axis] / 2 + radius * 1.7)
          .project(camera);
        expect(positions[i]!.point.x).toBeCloseTo(((1 + p.x) * rect.width) / 2, 8);
        expect(positions[i]!.point.y).toBeCloseTo(((1 - p.y) * rect.height) / 2, 8);
      });
      for (const grip of fieldGrips) {
        const normal = gripAxis(grip, root.quaternion);
        const point = center.clone().addScaledVector(normal, 0.13).project(camera);
        const distance = axisCoordinate(
          camera,
          rect,
          center,
          normal,
          rect.left + ((point.x + 1) * rect.width) / 2,
          rect.top + ((1 - point.y) * rect.height) / 2,
        );
        if (top && grip.axis === 2) expect(distance).toBeNull();
        else expect(distance).toBeCloseTo(0.13, 7);
      }
    }
  });
  expect(fieldCardCorner(320, 409, 306, 154, [new Vector2(181, 151)])).toBe('se');
});

it('keeps the same face and image anchors through a complete camera orbit', () => {
  const world = specimen(0.4, 0.18);
  const { size } = fieldResizeTarget(world, 'body:item')!;
  withScene(world, (view) => {
    view.applySnapshot(undefined, undefined, true, 'body:item');
    const root = view.selectionRoot('body:item')!;
    const center = gripCenter(root, size);
    const camera = new PerspectiveCamera(38, 390 / 480, 0.01, 100);
    const frame = { camera, root, width: 390, height: 480 };
    let previous: Vector2[] = [];
    for (let n = 0; n <= 360; n++) {
      const t = (n * Math.PI) / 180;
      camera.position.set(1.6 * Math.cos(t), 1.6 * Math.sin(t), 1.1).add(center);
      camera.up.set(0, 0, 1);
      camera.lookAt(center);
      camera.updateMatrixWorld();
      const markers = [...gripPositions(frame, size), ...cornerPositions(frame, size)].map(
        (pos) => pos!.point,
      );
      const corner = new Vector3(-size[0] / 2, size[1] / 2, 0)
        .applyQuaternion(root.quaternion)
        .add(root.position)
        .project(camera);
      expect(markers[5].x).toBeCloseTo(((1 + corner.x) * frame.width) / 2, 8);
      expect(markers[5].y).toBeCloseTo(((1 - corner.y) * frame.height) / 2, 8);
      previous.forEach((point, i) => expect(point.distanceTo(markers[i])).toBeLessThan(1));
      previous = markers;
    }
  });
});

it('splits overlapping touch areas and chooses the closest arc independent of paint order', () => {
  const origin = new Vector2(30, 30);
  const area = gripHitArea(origin, [origin, new Vector2(40, 30), new Vector2(30, 22)]);
  expect(area).toContain('calc(50% + 5.00px) calc(50% + -4.00px)');
  const paths = [
    [new Vector2(30, 10), new Vector2(30, 50)],
    [new Vector2(10, 30), new Vector2(50, 30)],
    [new Vector2(10, 10), new Vector2(50, 50)],
  ];
  expect(nearestRing(new Vector2(31, 35), paths)).toBe(0);
  expect(nearestRing(new Vector2(35, 31), paths)).toBe(1);
  expect(nearestRing(new Vector2(35, 35), paths)).toBe(2);
});

it('eases the pivot monotonically without undoing concurrent rotations, zoom or a moving robot', () => {
  const pivot = new Vector3(),
    eye = new Vector3(1, -2, 3);
  const robot = new Vector3(2, 1, 0),
    dest = robot.clone().setZ(0.07);
  const movement = fieldOrbit('robot', dest, robot, false);
  expect(movement.step(0, eye, pivot)).toBe(true);
  expect(pivot.length()).toBe(0);
  movement.step(1700, eye, pivot);
  expect(pivot.x).toBeGreaterThan(0);
  expect(pivot.x).toBeLessThan(0.25);
  const offset = new Vector3(-1, 1, 0.8);
  eye.copy(pivot).add(offset);
  for (let n = 1; n < 14; n++) {
    const previous = pivot.x;
    movement.step(1700 + 32 * n, eye, pivot);
    expect(pivot.x).toBeGreaterThanOrEqual(previous);
    expect(eye.clone().sub(pivot).distanceTo(offset)).toBeLessThan(1e-9);
  }
  expect(pivot).toEqual(dest);
  robot.x += 0.1;
  expect(movement.step(2400, eye, pivot)).toBe(false);
  expect(pivot.x).toBeCloseTo(2.1);
  expect(fieldOrbit('robot', dest, undefined, true).step(0, eye, pivot)).toBe(false);
  expect(pivot).toEqual(dest);
});

it('only enables mounted range rays by explicit request, without modifying measurements', () => {
  const base = specimen();
  const range = {
    owner: 'user',
    port: 2,
    sensor: 'hc-sr04',
    forward: 0,
    left: 0.07,
    height: 0.08,
    angle: Math.PI / 2,
    enabled: true,
  } as const;
  const world = { ...base, rangeMounts: [range, { ...range, port: 3 as const, enabled: false }] };
  const reading = measureRoboticsDistance(world, world.initialPose);
  withScene(world, (view) => {
    const visible = () =>
      ['distance-guide', 'distance-beam', 'distance-beam-2', 'distance-beam-3'].map(
        (name) => view.scene.getObjectByName(name)!.visible,
      );
    view.applySnapshot(undefined, reading, false, 'robot');
    expect(visible()).toEqual([false, false, false, false]);
    view.applySnapshot(undefined, reading, false, 'robot', null, {
      ...defaultFieldGuides,
      range: 'always',
    });
    expect(visible()).toEqual([true, true, true, false]);
    view.applySnapshot(undefined, reading, false, 'robot', null, defaultFieldGuides);
    expect(visible()).toEqual([false, false, false, false]);
    expect(measureRoboticsDistance(world, world.initialPose)).toEqual(reading);
  });
});
