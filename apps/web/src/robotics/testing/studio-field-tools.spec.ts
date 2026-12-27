// @vitest-environment jsdom
import { it, expect, vi } from 'vitest';
import { Vector3, OrthographicCamera, Vector2 } from 'three';
import {
  createRoboticsWorldV3Document,
  createRoboticsWall,
  createRoboticsBody,
  type RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';
import { createFieldSpatialScene, defaultFieldGuides } from '../field-spatial-scene';
import { snapFieldPoint } from '../studio-field-snap';
import { simplifyFieldStroke, fieldMarking, editMarking, pasteMarking } from '../studio-marking';
import {
  fieldMaterialMass,
  fieldGrips,
  resizeFromFace,
  fieldResizeTarget,
  imageGrips,
  resizeFromCorner,
  fieldTurn,
  fieldPivot,
} from '../studio-field-handles';
import { createImageVisual, exportRoboticsField, importRoboticsField } from '../field-files';
import { sampleEv3Floor } from '../studio-ev3-preview';
import { createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import { measureRoboticsDistance, parseRoboticsWorldDocument } from '../world';
import { studioLineProbe } from '../studio-line-probe';

const base = createRoboticsWorldV3Document('arena', 'spatial');
const field = {
  ...base.field,
  gridMeters: 0.3,
  bodies: [],
  obstacles: [],
  balls: [],
  floorMarks: [],
};
const initialPose = { xMeters: 2.4, yMeters: 2.3, headingRadians: 0.7 };
const image = {
  ...createImageVisual(base, 'data:image/png;base64,AAAA', 160, 80),
  id: 'img',
  xMeters: 1,
  yMeters: 1,
  widthMeters: 1,
  heightMeters: 0.5,
  rotationRadians: 0.6,
};
const world: RoboticsWorldDocument = {
  ...base,
  initialPose,
  field: { ...field, visuals: [image] },
};
const point = (xMeters: number, yMeters: number) => ({ xMeters, yMeters });
const key = 'decoration:img';
const stroke = {
  id: 'a',
  kind: 'line',
  start: point(1, 1.25),
  end: point(2, 1.25),
  widthMeters: 0.04,
  color: '#124671',
} as const;

it('keeps form, snap, start and guide settings in the field file without taking over the robot', () => {
  const next = {
    ...world,
    field: {
      ...world.field,
      table: 'circle' as const,
      border: false,
      gridMeters: 1,
      snapDistance: 0.02,
      snapEnabled: false,
    },
  };
  const restored = importRoboticsField(base, exportRoboticsField(next));
  expect(restored).toMatchObject({
    initialPose,
    robot: base.robot,
    field: {
      table: 'circle',
      border: false,
      gridMeters: 1,
      snapDistance: 0.02,
      snapEnabled: false,
    },
  });
  for (const patch of [
    { border: 0 },
    { gridMeters: 1.01 },
    { snapDistance: NaN },
    { snapDistance: 0 },
    { snapEnabled: 'yes' },
  ])
    expect(parseRoboticsWorldDocument({ ...world, field: { ...field, ...patch } }).ok).toBe(false);
  for (const patch of [
    { driveMismatch: -0.01 },
    { driveMismatch: 13 },
    { driveMismatch: '3' },
    { driveMode: 'auto' },
  ])
    expect(
      parseRoboticsWorldDocument({ ...world, physics: { ...base.physics, ...patch } }).ok,
    ).toBe(false);
});
it('snaps to a complete cell centre or intersection, not a single coordinate', () => {
  expect(snapFieldPoint(field, point(0.301, 0.311), 0.015)).toEqual(point(0.3, 0.3));
  expect(snapFieldPoint(field, point(0.149, 0.154), 0.015)).toEqual(point(0.15, 0.15));
  expect(snapFieldPoint(field, point(0.31, 0.312), 0.015)).toEqual(point(0.31, 0.312));
});
it.each([0, Math.PI / 6, Math.PI / 2])(
  'aligns the moving footprint and a finite rotated edge at %f',
  (theta) => {
    const c = Math.cos(theta),
      s = Math.sin(theta);
    const other = {
      ...createRoboticsWall('w', point(1.11, 1.195)),
      widthMeters: 0.6,
      heightMeters: 0.04,
      headingRadians: theta,
    };
    const object = createRoboticsBody('box', 'item', point(0.7, 0.7));
    if (object.kind !== 'box') throw Error('box');
    const moving = { ...object, headingRadians: theta, depthMeters: 0.1 };
    const get = (distance: number, along = 0) =>
      point(1.41 + c * along - s * distance, 1.215 + s * along + c * distance);
    const scene = { ...field, obstacles: [other], gridMeters: 1 };
    const result = snapFieldPoint(scene, get(0.079), 0.015, moving);
    expect(result.xMeters).toBeCloseTo(get(0.07).xMeters, 7);
    expect(result.yMeters).toBeCloseTo(get(0.07).yMeters, 7);
    expect(snapFieldPoint(scene, get(0.079, 0.57), 0.015, moving)).toEqual(get(0.079, 0.57));
    expect(snapFieldPoint(scene, get(0.079), 0, moving)).toEqual(get(0.079));
  },
);
it.each(imageGrips)('resizes against an invariant opposite corner for $label', (grip) => {
  const target = fieldResizeTarget(world, key)!;
  const delta = new Vector3(0.105 * grip.x, 0.052 * grip.y, 0).applyQuaternion(target.orientation);
  const resize = resizeFromCorner(target, grip, delta, false, false)!;
  const next = resize.world.field.visuals![0]!;
  const corner = (item: typeof image | typeof next) =>
    new Vector3((-grip.x * item.widthMeters) / 2, (-grip.y * item.heightMeters) / 2, 0)
      .applyQuaternion(target.orientation)
      .add(
        new Vector3(item.xMeters + item.widthMeters / 2, item.yMeters + item.heightMeters / 2, 0),
      );
  expect(corner(image).distanceTo(corner(next))).toBeLessThan(1e-8);
  expect(next.widthMeters).toBeCloseTo(1.105, 6);
  const snapped = resizeFromCorner(target, grip, delta, true, true)!;
  expect(snapped.size[0] / snapped.size[1]).toBeCloseTo(2);
  expect(parseRoboticsWorldDocument(snapped.world).ok).toBe(true);
  for (const delta of [new Vector3(-0.1 * grip.x, 0, 0), new Vector3(0, -0.05 * grip.y, 0)]) {
    const smaller = resizeFromCorner(
      target,
      grip,
      delta.applyQuaternion(target.orientation),
      false,
      true,
    )!;
    expect(smaller.size[0]).toBeCloseTo(0.9);
    expect(smaller.size[1]).toBeCloseTo(0.45);
    expect(corner(image).distanceTo(corner(smaller.world.field.visuals![0]!))).toBeLessThan(1e-8);
  }
  expect(world.field.visuals![0]).toEqual(image);
});
it('can shrink a circle with a single horizontal arrow', () => {
  const circle = { ...image, rotationRadians: 0, kind: 'circle' as const, heightMeters: 1 };
  const target = fieldResizeTarget({ ...world, field: { ...field, visuals: [circle] } }, key)!;
  const grip = imageGrips.find((g) => g.x === 1)!;
  const result = resizeFromCorner(target, grip, new Vector3(-0.01, 0, 0), false, false)!;
  expect(result.size.slice(0, 2)).toEqual([0.99, 0.99]);
});
it('copies a polyline as one unit and preserves the clipboard after deletion', () => {
  const a = { ...stroke, groupId: 'g', groupPivot: point(1, 1.25) };
  const b = { ...a, id: 'b', start: a.end, end: point(2, 1.5) };
  const source = { ...world, field: { ...field, floorMarks: [a, b] } };
  const selected = fieldMarking(source, 'mark-group:g');
  if (selected?.type !== 'paint') throw Error('missing line');
  const changed = editMarking(source, {
    type: 'paint',
    marks: selected.marks.map((m) => ({ ...m, color: '#ff0000' })),
  });
  expect(changed.field.floorMarks.every((m) => m.color === '#ff0000')).toBe(true);
  const pasted = pasteMarking(world, selected);
  expect(pasted.world.field.floorMarks).toHaveLength(2);
  const second = pasteMarking(pasted.world, selected);
  expect(second.key).not.toBe(pasted.key);
  expect(second.world.field.floorMarks[2]!.color).toBe(stroke.color);
  expect(second.world.field.floorMarks[2]!.groupId).toBe(second.world.field.floorMarks[3]!.groupId);
});
it('decodes a rotated probe raster, honours opacity and keeps authored marks above an image', () => {
  const visual = {
    ...image,
    rotationRadians: Math.PI / 2,
    imageSensing: true,
    imageProbe: { width: 2, height: 1, rgb: 'AAAA/wAA' },
  };
  const sheet = { ...field, visuals: [visual], floorColor: '#ffffff' };
  const restored = importRoboticsField(base, exportRoboticsField({ ...world, field: sheet }));
  expect(sampleEv3Floor(restored.field, point(1.5, 1))).toMatchObject({
    kind: 'mark',
    color: '#000000',
  });
  expect(sampleEv3Floor(restored.field, point(1.5, 1.5))).toMatchObject({ color: '#ff0000' });
  expect(
    sampleEv3Floor({ ...sheet, visuals: [{ ...visual, imageOpacity: 0.5 }] }, point(1.5, 1)),
  ).toMatchObject({ color: '#808080' });
  expect(
    sampleEv3Floor({ ...sheet, visuals: [{ ...visual, imageSensing: false }] }, point(1.5, 1)),
  ).toEqual({ kind: 'floor', color: '#ffffff' });
  expect(sampleEv3Floor({ ...sheet, floorMarks: [stroke] }, point(1.5, 1.25))).toMatchObject({
    color: stroke.color,
  });
  for (const imageProbe of [
    null,
    { width: 2, height: 2, rgb: 'AAAA' },
    { width: 1, height: 1, rgb: '++++x' },
    { width: 1, height: 1, rgb: '====' },
  ])
    expect(
      parseRoboticsWorldDocument({
        ...world,
        field: { ...sheet, visuals: [{ ...visual, imageProbe }] },
      }).ok,
    ).toBe(false);
});
it('uses drag, shift and alt modes and rolls a live turn and image resize back exactly', () => {
  expect(fieldTurn(25, false, false)).toBeCloseTo(Math.PI / 12);
  expect(fieldTurn(-100, false, true)).toBeCloseTo(-Math.PI / 2);
  expect(fieldTurn(25, true, true)).toBeCloseTo(0.3);
  const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const assembly = { version: 1, selected: 'ev3', arms: {}, ev3S2: false } as const;
  // Even the last stroke of a full field must sort above the image.
  const strokes = Array.from({ length: 639 }, (_, index) => ({
    ...stroke,
    id: 'stroke-' + index,
    start: point(0.2, 0.35),
    end: point(1, 0.35),
  }));
  const source = { ...world, field: { ...world.field, floorMarks: [...strokes, stroke] } };
  const view = createFieldSpatialScene(source, () => {}, false, assembly);
  try {
    view.applySnapshot(undefined, undefined, true, key);
    const object = view.selectionRoot(key)!;
    const start = object.position.clone();
    const pivot = fieldPivot(source, key)!;
    const cam = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    cam.position.set(1.5, 1.25, 4);
    cam.updateMatrixWorld();
    view.scene.updateMatrixWorld(true);
    expect(view.pick(new Vector2(), cam)).toBe('mark:a');
    expect(view.scene.getObjectByName('line-sensor-spot-0')).toBeUndefined();
    view.applySnapshot(
      undefined,
      undefined,
      true,
      key,
      { key, yaw: 0.24, pivot, dxMeters: 0, dyMeters: 0 },
      { ...defaultFieldGuides, lineSensors: true },
    );
    expect(object.rotation.z).toBeCloseTo(0.84);
    const spot = view.scene.getObjectByName('line-sensor-spot-0')!;
    const probe = studioLineProbe(assembly, initialPose, source.field, 0)!;
    expect(spot.position.x).toBeCloseTo(probe.xMeters);
    expect(spot.position.y).toBeCloseTo(probe.yMeters);
    expect(view.scene.getObjectByName('line-sensor-spot-1')).toBeUndefined();
    view.applySnapshot(undefined, undefined, true, key);
    expect(spot.visible).toBe(false);
    expect(object.rotation.z).toBeCloseTo(0.6);
    const resize = resizeFromCorner(
      fieldResizeTarget(source, key)!,
      imageGrips[0],
      new Vector3(-0.2, 0.2, 0),
      false,
      false,
    )!;
    view.previewResize(resize);
    expect(object.position.distanceTo(start)).toBeGreaterThan(0.01);
    view.previewResize(null);
    expect(object.position).toEqual(start);
    expect(object.scale.toArray()).toEqual([1, 1, 1]);
    view.applySnapshot(undefined, undefined, true, 'mark:a');
    expect(view.scene.getObjectByName('selected-stroke')).toBeDefined();
    expect(view.scene.getObjectByName('selection-footprint')!.visible).toBe(false);
  } finally {
    view.dispose();
    spy.mockRestore();
  }
});

it('keeps bends and meaningful gaps in freehand strokes without a duplicate endpoint', () => {
  const pt = (xMeters: number, yMeters: number) => ({ xMeters, yMeters });
  const line = [pt(0, 0), pt(0.05, 0), pt(0.1, 0), pt(0.14, 0), pt(0.14, 0.08), pt(0.14, 0.08)];
  expect(simplifyFieldStroke(line)).toEqual([line[0], line[2], line[3], line[4]]);
});

it('checks the complete footprint at a circular edge and keeps v29 size limits', () => {
  const table = (size: number, round: boolean) => ({
    ...base,
    field: {
      ...field,
      widthMeters: size,
      heightMeters: size,
      ...(round ? { table: 'circle' as const } : {}),
    },
    initialPose: { ...point(size / 2, size / 2), headingRadians: 0 },
  });
  for (const size of [0.6, 1.2, 12])
    expect(parseRoboticsWorldDocument(table(size, false)).ok).toBe(true);
  expect(parseRoboticsWorldDocument(table(0.5, true)).ok).toBe(true);
  for (const size of [0.59, 12.01])
    expect(parseRoboticsWorldDocument(table(size, false)).ok).toBe(false);
  const scene = table(2, true);
  expect(
    parseRoboticsWorldDocument({ ...scene, initialPose: { ...point(0.2, 0.2), headingRadians: 0 } })
      .ok,
  ).toBe(false);
  expect(sampleEv3Floor(scene.field, point(0.2, 0.2)).kind).toBe('outside');
});
it.each(['rigid-body-2d-v1', 'rigid-body-3d-v1'] as const)(
  'resolves circular contacts and echoes, removes both with the border off in %s',
  (physicsProfile) => {
    const start = { ...point(0.6, 0.6), headingRadians: Math.PI / 4 };
    const build = (border: boolean): RoboticsWorldDocument => ({
      ...base,
      physicsProfile,
      initialPose: start,
      field: { ...field, widthMeters: 1.2, heightMeters: 1.2, table: 'circle', border },
    });
    const echo = measureRoboticsDistance(build(true), start);
    if (echo.status !== 'ok') throw Error(echo.message);
    expect(Math.hypot(echo.hit.xMeters - 0.6, echo.hit.yMeters - 0.6)).toBeCloseTo(0.6, 6);
    expect(measureRoboticsDistance(build(false), start).status).toBe('no-echo');
    const distance = (border: boolean) => {
      const runtime = createRoboticsRuntime(build(border));
      runtime.advance({ atMicroseconds: 0, leftRpm: 130, rightRpm: 130 });
      const state = runtime.advance({ atMicroseconds: 3000000, leftRpm: 130, rightRpm: 130 });
      expect(state.haltReason).toBeNull();
      return Math.hypot(state.pose.xMeters - 0.6, state.pose.yMeters - 0.6);
    };
    const stopped = distance(true);
    expect(stopped).toBeGreaterThan(0.25);
    expect(stopped).toBeLessThan(0.6);
    expect(distance(false)).toBeGreaterThan(0.72);
  },
);

it('keeps a measured mass during a face drag and recomputes just the plastic shell and fill in automatic mode', () => {
  const appearance = {
    variantId: 'block-wood',
    material: 'plastic' as const,
    color: '#abcdef',
    infillPercent: 0,
    shellMm: 2,
  };
  const make = (massMode: 'manual' | 'auto') => {
    const body = {
      ...createRoboticsBody('box', 'mass', point(1, 1)),
      kind: 'box' as const,
      widthMeters: 0.1,
      depthMeters: 0.1,
      heightMeters: 0.1,
      massKg: 0.7,
      appearance: { ...appearance, massMode },
    };
    const next = importRoboticsField(
      base,
      exportRoboticsField({ ...base, field: { ...field, bodies: [body] } }),
    );
    const target = fieldResizeTarget(next, 'body:mass')!;
    return resizeFromFace(target, fieldGrips[1]!, 0.02, false)!.world.field.bodies![0]!.massKg;
  };
  expect(make('manual')).toBe(0.7);
  expect(make('auto')).toBeCloseTo((0.12 * 0.1 * 0.1 - 0.116 * 0.096 * 0.096) * 1240, 7);
  expect(fieldMaterialMass({ ...appearance, infillPercent: 100 }, 0.1, 0.1, 0.1)).toBeCloseTo(1.24);
  expect(fieldMaterialMass({ ...appearance, material: 'paper' }, 0.1, 0.1, 0.1)).toBeCloseTo(
    (0.001 - 0.096 ** 3) * 700,
    7,
  );
});
