// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { Mesh, PerspectiveCamera, OrthographicCamera, Vector2, Vector3 } from 'three';
import {
  createRoboticsWorldV3Document,
  type RoboticsWorldDocument,
  createRoboticsBody,
  createRoboticsWall,
  bodyExtents,
} from '@asa-lab/robotics/world-document';
import { createFieldSpatialScene, defaultFieldGuides } from '../field-spatial-scene';
import { fieldOrbit } from '../studio-field-orbit';
import {
  fieldResizeTarget,
  fieldCardCorner,
  fieldGrips,
  gripAxis,
  gripCenter,
  gripPositions,
  resizeFromFace,
  axisCoordinate,
} from '../studio-field-handles';
import { buildCatalogBody, FIELD_CATALOG } from '../field-object-presets';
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
    const hull = (profile.children[0] as Mesh).geometry;
    expect(hull.drawRange.count).toBe(12); // four triangles in the hexagon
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

it('projects separate touch targets and measures local axis travel in top and orbit cameras', () => {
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
      const positions = gripPositions({ camera, root, ...rect }, target.size, true);
      const points = positions.flatMap((p) => (p ? [p.point] : []));
      expect(points).toHaveLength(top ? 4 : 5);
      points.forEach((point, i) =>
        points.slice(i + 1).forEach((p) => expect(p.distanceTo(point)).toBeGreaterThanOrEqual(44)),
      );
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
