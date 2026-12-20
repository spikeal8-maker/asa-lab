import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { Mesh, Object3D } from 'three';
import { acquireStudioFieldAssembly } from '../studio-field-assembly';
import { createStudioRover } from '../studio-rover';
import { disposeStudioModel } from '../studio-model-resources';
import { legacyStudioCourse, studioFields, studioScene } from '../studio-field-library';
import { parseRoboticsWorldDocument, createStudioEmptyField } from '../world';
import type { RoboticsFloorMark } from '@asa-lab/robotics/world-document';
import { sampleEv3Floor } from '../studio-ev3-preview';

function frame(
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  color: string,
  index = 0,
  stamp = false,
): RoboticsFloorMark[] {
  const groupPivot = { xMeters: x + w / 2, yMeters: y + h / 2 };
  const corners = [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ].map(([a, b]) => ({ xMeters: a!, yMeters: b! }));
  return corners.map((start, i) => ({
    kind: 'line',
    start,
    end: corners[(i + 1) % 4]!,
    id: (stamp ? 'mark-' : 'stroke-') + (index + i + 1),
    groupId: (stamp ? 'stamp-' : 'route-') + (index + 1),
    groupPivot,
    widthMeters: 0.008,
    label,
    color,
  }));
}
describe('Studio course compatibility', () => {
  it('converts only the intact original stamp, and leaves custom strokes and the saved document untouched', () => {
    const { field } = createStudioEmptyField();
    const stamp = frame(0.1, 0.2, 0.3, 0.3, 'Контрольная зона', '#6b8deb', 0, true);
    const freehand = frame(0.2, 0.2, 0.3, 0.3, 'Моя линия', '#6b8deb', 4, true);
    const partial = frame(0.4, 0.4, 0.3, 0.3, 'Старт', '#299b79', 8, true).slice(0, 3);
    const input = { ...field, floorMarks: [...stamp, ...freehand, ...partial] };
    const converted = legacyStudioCourse(input)!;
    expect(converted.count).toBe(1);
    expect(input.floorMarks).toHaveLength(11);
    expect(converted.field.floorMarks.slice(1)).toEqual([...freehand, ...partial]);
    expect(converted.field.floorMarks[0]).toMatchObject({
      kind: 'area',
      zone: { role: 'checkpoint', sequence: 1, ink: false },
    });
    expect(legacyStudioCourse(converted.field)).toBeNull();
  });
  it('restores template zones and levels and retains all the route strokes', () => {
    let count = 0;
    for (const template of studioFields) {
      const scene = studioScene(template);
      const zones = scene.field.floorMarks.filter((m) => m.kind === 'area' && m.zone);
      if (!zones.length) continue;
      const frames: RoboticsFloorMark[] = [];
      for (const o of template.objects) {
        if (!o.variant.startsWith('zone-')) continue;
        const x = Math.max(0, o.position[0]! - o.w / 2),
          y = Math.max(0, o.position[1]! - o.d / 2);
        frames.push(
          ...frame(
            x,
            y,
            Math.min(template.width, o.position[0]! + o.w / 2) - x,
            Math.min(template.depth, o.position[1]! + o.d / 2) - y,
            o.label,
            o.color,
            frames.length,
          ),
        );
      }
      const lines = scene.field.floorMarks
        .filter((m) => m.kind !== 'area')
        .map((m, i) => ({
          ...m,
          id: 'stroke-' + (frames.length + i + 1),
          groupId: 'route-' + (frames.length + i + 1),
        }));
      const recovered = legacyStudioCourse({ ...scene.field, floorMarks: [...frames, ...lines] });
      expect(recovered?.count, template.id).toBe(zones.length);
      expect(recovered!.field.floorMarks.slice(zones.length)).toEqual(lines);
      expect(
        recovered!.field.floorMarks.slice(0, zones.length).map((m) => m.kind === 'area' && m.zone),
      ).toEqual(zones.map((m) => m.kind === 'area' && m.zone));
      expect(
        parseRoboticsWorldDocument({
          ...createStudioEmptyField(),
          ...scene,
          field: recovered!.field,
        }).ok,
        template.id,
      ).toBe(true);
      count += zones.length;
    }
    expect(count).toBe(126);
  });
  it('reads a round checkpoint only if its ink is enabled and the sensor is inside its contour', () => {
    const { field } = createStudioEmptyField();
    const { floorMarks } = legacyStudioCourse({
      ...field,
      floorMarks: frame(0.1, 0.2, 0.3, 0.3, 'Контрольная зона', '#6b8deb', 0, true),
    })!.field;
    const mark = floorMarks[0]!;
    if (mark.kind !== 'area' || !mark.zone) throw Error('Missing zone');
    const center = { xMeters: 0.25, yMeters: 0.35 };
    expect(sampleEv3Floor({ ...field, floorMarks }, center).kind).toBe('floor');
    const printed = { ...field, floorMarks: [{ ...mark, zone: { ...mark.zone, ink: true } }] };
    expect(sampleEv3Floor(printed, center).kind).toBe('mark');
    expect(sampleEv3Floor(printed, { xMeters: 0.11, yMeters: 0.21 }).kind).toBe('floor');
  });
});

it('moves M3 parts without rebuilding the chassis or changing the other observer', async () => {
  const bytes = readFileSync('apps/web/src/robotics/assets/studio-constructor/geometry.bin.gz');
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(bytes)));
  const fastener = (x: number) => ({ id: 'm3-1', type: 'screw8' as const, x, y: 0, z: 4 });
  const design = (x: number) =>
    ({
      version: 1,
      selected: 'round',
      arms: {},
      rovers: { round: { fittings: [fastener(x)] } },
    }) as const;
  const mesh = (root: Object3D) =>
    root.getObjectByName('chassis')!.getObjectByProperty('isMesh', true) as Mesh;
  const a = acquireStudioFieldAssembly(design(12));
  const b = acquireStudioFieldAssembly(design(18.5));
  try {
    const [left, right, rover] = await Promise.all([
      a.ready,
      b.ready,
      createStudioRover('round', undefined, true),
    ]);
    if (!left || !right) throw Error('Missing observer');
    try {
      expect(mesh(left.model).geometry).toBe(mesh(right.model).geometry);
      const plate = mesh(rover.group);
      rover.updateFittings([fastener(12)]);
      rover.update(0.75, 'm3-1', false);
      rover.updateFittings([fastener(18.5)]);
      rover.update(0, 'm3-1', false);
      expect(mesh(rover.group)).toBe(plate);
      const screw = rover.parts.get('m3-1')!;
      expect(screw.position.x).toBeCloseTo(0.0185);
      expect(left.model.getObjectByName('m3-1')!.position.x).toBeCloseTo(0.012);
      expect(right.model.getObjectByName('m3-1')!.position.toArray()).toEqual(
        screw.position.toArray(),
      );
      rover.updateFittings([]);
      expect(rover.group.getObjectByName('m3-1')).toBeUndefined();
      a.release();
      expect(right.model.getObjectByName('m3-1')!.position.x).toBeCloseTo(0.0185);
    } finally {
      disposeStudioModel(rover.group);
    }
  } finally {
    a.release();
    b.release();
    vi.unstubAllGlobals();
  }
}, 20000);
