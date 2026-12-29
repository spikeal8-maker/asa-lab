// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { Mesh, PerspectiveCamera, Raycaster, TOUCH, MOUSE, Vector2, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  createStudioEmptyField,
  createRoboticsWall,
  markObstacles,
  surfaceAtPoint,
  type RoboticsPoint,
} from '@asa-lab/robotics/world-document';
import { parseRoboticsWorldDocument } from '../world';
import { translateRoboticsObject, rotateRoboticsObject } from '@asa-lab/robotics/world-authoring';
import { sampleEv3Floor } from '../studio-ev3-preview';
import {
  appendInk,
  refitMovedInk,
  inkRuns,
  inkCurve,
  fieldInkGeometry,
  inkPoint,
  sampleFieldInk,
} from '../studio-field-ink';
import { bindSpatialFieldGestures, spatialEditPoint } from '../RobotFieldSpatialView';

it('splits a single drag, a polyline and a curve across floor, ramp and deck for EV3 and reload', () => {
  const empty = createStudioEmptyField();
  const surface = (id: string, yMeters: number, variantId: string) => ({
    ...createRoboticsWall(id, { xMeters: 0.2, yMeters }),
    widthMeters: 0.4,
    heightMeters: 0.4,
    verticalHeightMeters: 0.1,
    appearance: { variantId, material: 'wood' as const, color: '#996633' },
  });
  const obstacles = [surface('up', 0.6, 'ramp-30'), surface('deck', 1, 'platform-30')];
  const field = { ...empty.field, obstacles, floorMarks: [] };
  const world = { ...empty, physicsProfile: 'rigid-body-3d-v1' as const, field };
  const p = (yMeters: number, xMeters = 0.4) => ({ xMeters, yMeters });
  for (const path of [
    [p(0.4), p(1.6)],
    [p(0.4), p(0.6), p(0.83), p(1), p(1.12), p(1.6)],
    inkCurve(p(0.4), p(0.92), p(1.6)),
  ]) {
    const runs = inkRuns(obstacles, path);
    expect(runs.map((r) => r.surfaceId)).toEqual([null, 'up', 'deck', null]);
    for (const [i, y] of [0.6, 1, 1.4].entries()) {
      expect(runs[i]!.points.at(-1)!.yMeters).toBeCloseTo(y, 9);
      expect(runs[i + 1]!.points[0]).toEqual(runs[i]!.points.at(-1));
    }
    const result = appendInk(world, runs, 0.02, '#112233')!;
    const parsed = parseRoboticsWorldDocument(JSON.parse(JSON.stringify(result.world)));
    expect(parsed.ok).toBe(true);
    for (const y of [0.5, 0.601, 0.8, 0.999, 1.001, 1.2, 1.39, 1.52])
      expect(sampleEv3Floor(result.world.field, p(y)).kind).toBe('mark');
    expect(sampleEv3Floor(result.world.field, { ...p(1.2), zMeters: 0 }).kind).toBe('floor');
  }
  const before = appendInk(world, inkRuns(obstacles, [p(0.4, 0.1), p(1.6, 0.1)]), 0.02, '#112233')!;
  const translated = translateRoboticsObject(before.world, before.key!, 0.3, 0);
  const fixed = refitMovedInk(before.world, translated, before.key!)!;
  expect(fixed.field.floorMarks.map((m) => m.surfaceId)).toEqual([null, 'up', 'deck', null]);
  expect(fixed.field.floorMarks[0]!.id).toBe(before.world.field.floorMarks[0]!.id);
  expect(parseRoboticsWorldDocument(fixed).ok).toBe(true);
  const along = appendInk(
    world,
    [{ surfaceId: 'deck', points: [p(1, 0.1), p(1, 0.7)] }],
    0.02,
    '#123456',
  )!;
  const rotated = rotateRoboticsObject(along.world, along.key!, Math.PI / 2);
  const across = refitMovedInk(along.world, rotated, along.key!)!;
  expect(across.field.floorMarks.map((m) => m.surfaceId)).toEqual(['up', 'deck']);
  expect(parseRoboticsWorldDocument(across).ok).toBe(true);
  const short = appendInk(
    world,
    inkRuns(obstacles, [p(0.595), p(0.605), p(1.5)]),
    0.02,
    '#112233',
  )!;
  expect(parseRoboticsWorldDocument(short.world).ok).toBe(true);
  expect(short.world.field.floorMarks[0]!.groupId).toBeTruthy();
  expect(short.world.field.floorMarks[1]!.groupId).not.toBe(
    short.world.field.floorMarks[0]!.groupId,
  );
});
it('covers the outside of a drawn elbow in both the preview and separately saved segments', () => {
  const corner = [new Vector2(0, 0), new Vector2(1, 0), new Vector2(1, 1)];
  const preview = new Mesh(fieldInkGeometry(corner, 0.02, 0));
  const saved = [
    new Mesh(fieldInkGeometry(corner.slice(0, 2), 0.02, 0)),
    new Mesh(fieldInkGeometry(corner.slice(1), 0.02, 0)),
  ];
  const tile = new Mesh(fieldInkGeometry(corner.slice(0, 2), 0.02, 0, [], { round: false }));
  const hits = (x: number, y: number, meshes: Mesh[]) =>
    new Raycaster(new Vector3(x, y, 1), new Vector3(0, 0, -1)).intersectObjects(meshes).length;
  for (const meshes of [[preview], saved]) {
    expect(hits(1.006, -0.006, meshes)).toBeGreaterThan(0);
    expect(hits(1.008, -0.008, meshes)).toBe(0);
    expect(hits(0.5, 0.011, meshes)).toBe(0);
  }
  expect(hits(1.006, -0.006, [tile])).toBe(0);
});

it('follows the crest of a hill and keeps a stroke on the floor beneath it at floor level', () => {
  const hill = {
    ...createRoboticsWall('hill', { xMeters: 0, yMeters: 0 }),
    heightMeters: 0.6,
    appearance: { variantId: 'hill-30', material: 'wood' as const, color: '#996633' },
    verticalHeightMeters: 0.12,
  };
  const path = [new Vector2(0.15, 0), new Vector2(0.15, 0.6)];
  const crest = { xMeters: 0.15, yMeters: 0.3 };
  const surfaceId = surfaceAtPoint([hill], crest);
  expect(surfaceId).toBe('hill');
  for (const [id, z] of [
    [surfaceId, 0.12],
    [null, 0],
  ] as const) {
    const mesh = fieldInkGeometry(path, 0.02, 0, markObstacles([hill], { surfaceId: id }));
    mesh.computeBoundingBox();
    expect(mesh.boundingBox?.max.z).toBeCloseTo(z, 5);
  }
  const deck = { ...hill, appearance: { ...hill.appearance, variantId: 'platform-30' } };
  const elevated = fieldInkGeometry(path, 0.02, 0, [deck], { clipToSurface: true });
  elevated.computeBoundingBox();
  expect(elevated.boundingBox?.min.z).toBeCloseTo(0.12, 5);
  expect(elevated.boundingBox?.max.y).toBeCloseTo(0.6, 5);
  const camera = new PerspectiveCamera(35, 1, 0.01, 100);
  camera.position.set(0.15, -1, 1);
  camera.lookAt(0.15, 0.3, 0.12);
  const area = { left: 0, top: 0, width: 400, height: 400 };
  expect(spatialEditPoint(camera, area, 200, 200, 0, [hill])?.yMeters).toBeCloseTo(0.3, 5);
  expect(spatialEditPoint(camera, area, 200, 200, 0)?.yMeters).toBeGreaterThan(0.4);
});

it('keeps the whole pen inside the table when the pointer leaves either shape', () => {
  const field = { widthMeters: 2, heightMeters: 2 };
  const edge = { xMeters: 0, yMeters: 2 };
  expect(inkPoint(field, edge, false, 0.03)).toEqual({ xMeters: 0.03, yMeters: 1.97 });
  expect(inkPoint(field, { xMeters: 4, yMeters: 1 }, true, 0.03)).toEqual({
    xMeters: 1.97,
    yMeters: 1,
  });
  const circle = { ...field, table: 'circle' };
  expect(inkPoint(circle, edge, false, 0.03)).toBeNull();
  const point = inkPoint(circle, edge, true, 0.03)!;
  expect(Math.hypot(point.xMeters - 1, point.yMeters - 1)).toBeCloseTo(0.97, 9);
});
it('samples all available stylus events, keeps both ends of a long stroke and clamps only after contact', () => {
  const samples: RoboticsPoint[] = [];
  const field = { widthMeters: 5, heightMeters: 2 };
  const project = (x: number, y: number) => inkPoint(field, { xMeters: x, yMeters: y }, true);
  expect(inkPoint(field, { xMeters: -1, yMeters: 1 }, false)).toBeNull();
  const events = Array.from({ length: 1300 }, (_, i) => ({ clientX: i / 500, clientY: i % 2 }));
  sampleFieldInk(
    samples,
    { clientX: 5.5, clientY: 1.75, getCoalescedEvents: () => events } as unknown as PointerEvent,
    project,
  );
  expect(samples.length).toBeLessThanOrEqual(1200);
  expect(samples[0]).toEqual({ xMeters: 0, yMeters: 0 });
  expect(samples.at(-2)?.xMeters).toBeCloseTo(1299 / 500);
  expect(samples.at(-1)).toEqual({ xMeters: 5, yMeters: 1.75 });
});

it('draws over objects in perspective, rotates with RMB or a second finger and never commits a camera move', () => {
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  Object.defineProperties(canvas, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
  canvas.setPointerCapture = vi.fn();
  canvas.releasePointerCapture = vi.fn();
  const camera = new PerspectiveCamera(38, 800 / 600, 0.01, 100);
  camera.position.set(2, -3, 4);
  const controls = new OrbitControls(camera, canvas);
  controls.touches.TWO = TOUCH.DOLLY_ROTATE;
  controls.mouseButtons.RIGHT = MOUSE.ROTATE;
  const ink = { mode: 'free' as const, preview: vi.fn(), finish: vi.fn(), cancel: vi.fn() };
  const edit = { ink, begin: vi.fn(), preview: vi.fn(), finish: vi.fn(), cancel: vi.fn() };
  const hit = vi.fn(() => ({ key: 'robot' as const, point: new Vector3() }));
  const gestures = bindSpatialFieldGestures(canvas, {
    current: () => ({ world: 'field', enabled: true, edit, controls }),
    hit,
    inkAt: (x, y) => ({ xMeters: x / 100, yMeters: y / 100 }),
    project: vi.fn(),
    preview: vi.fn(),
    select: vi.fn(),
    resetControls: vi.fn(),
  });
  const pointer = (kind: string, x: number, button = 0, touch = 0) => {
    const event = new MouseEvent('pointer' + kind, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: 120,
      button,
    });
    Object.defineProperties(event, {
      pointerId: { value: touch || 1 },
      pointerType: { value: touch ? 'touch' : 'mouse' },
      isPrimary: { value: touch !== 2 },
    });
    canvas.dispatchEvent(event);
  };
  try {
    const before = camera.position.clone();
    pointer('down', 100);
    pointer('move', 140);
    pointer('up', 150);
    expect(camera.position.distanceTo(before)).toBeLessThan(1e-6);
    expect(ink.preview).toHaveBeenCalledOnce();
    expect(ink.finish).toHaveBeenCalledOnce();
    expect(hit).not.toHaveBeenCalled();
    pointer('down', 120, 2);
    pointer('move', 240, 2);
    pointer('up', 240, 2);
    expect(camera.position.distanceTo(before)).toBeGreaterThan(0.1);
    pointer('down', 110, 0, 1);
    pointer('move', 150, 0, 1);
    pointer('down', 200, 0, 2);
    const start = camera.position.clone().normalize();
    pointer('move', 270, 0, 2);
    expect(camera.position.clone().normalize().distanceTo(start)).toBeGreaterThan(0.01);
    pointer('up', 270, 0, 2);
    pointer('up', 150, 0, 1);
    expect(ink.cancel).toHaveBeenCalledOnce();
    expect(ink.finish).toHaveBeenCalledOnce();
    expect(edit.begin).not.toHaveBeenCalled();
  } finally {
    gestures.dispose();
    controls.dispose();
    canvas.remove();
  }
});

it('clips diagonal strips at exact road edges and keeps the ridge between samples', () => {
  const deck = {
    ...createRoboticsWall('deck', { xMeters: 0, yMeters: 0 }),
    heightMeters: 0.6,
    appearance: { variantId: 'platform-30', material: 'wood' as const, color: '#996633' },
    verticalHeightMeters: 0.12,
  };
  const path = [new Vector2(0, 0.2), new Vector2(0.3, 0.5)];
  const line = new Mesh(fieldInkGeometry(path, 0.04, 0, [deck], { clipToSurface: true }));
  const probe = (mesh: Mesh, x: number, y: number) =>
    new Raycaster(new Vector3(x, y, 1), new Vector3(0, 0, -1)).intersectObject(mesh)[0]?.point.z;
  expect(probe(line, 0.001, 0.216)).toBeCloseTo(0.12, 6);
  expect(probe(line, 0.299, 0.482)).toBeCloseTo(0.12, 6);
  expect(probe(line, 0.002, 0.191)).toBeCloseTo(0.12, 6);
  expect(probe(line, -0.001, 0.2)).toBeUndefined();
  // One edge of this brush is outside the deck along its entire length.
  const along = new Mesh(
    fieldInkGeometry([new Vector2(0.005, 0.02), new Vector2(0.005, 0.56)], 0.04, 0, [deck], {
      clipToSurface: true,
    }),
  );
  expect(probe(along, 0.001, 0.31)).toBeCloseTo(0.12, 6);
  expect(probe(along, 0.026, 0.31)).toBeUndefined();
  const hill = { ...deck, appearance: { ...deck.appearance, variantId: 'hill-30' } };
  const slope = new Mesh(fieldInkGeometry(path, 0.04, 0, [hill], { clipToSurface: true }));
  expect(probe(slope, 0.1, 0.3)).toBeCloseTo(0.12, 6);
  expect(probe(slope, 0.2, 0.4)).toBeCloseTo(0.08, 6);
});
