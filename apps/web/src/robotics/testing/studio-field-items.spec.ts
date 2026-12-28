import { describe, it, expect } from 'vitest';
import { parseRoboticsWorldDocument } from '../world';
import {
  courseCorner,
  isCourseMark,
  createStudioEmptyField,
} from '@asa-lab/robotics/world-document';
import { resizeRoboticsFieldHandle } from '../field-vector-resize';
import { fieldPivot } from '../studio-field-handles';
import {
  createRoboticsTileStamp,
  duplicateRoboticsObject,
  rotateRoboticsObject,
  removeRoboticsObject,
  isRoboticsObjectLocked,
} from '@asa-lab/robotics/world-authoring';
import { fieldCatalogCards } from '../field-catalog-view';
import { editableDimensions, fieldMaterialMass } from '../studio-field-handles';
import { sampleMass, slopeDegrees, fieldMassNote } from '../studio-field-items';
import { editMarking, pasteMarking, transformTile, positionStamp } from '../studio-marking';
import { sampleEv3Floor } from '../studio-ev3-preview';
import { buildCatalogBody, buildCatalogWall, buildCatalogBall } from '../field-object-presets';

// Values from Studio v29 detail panels, in grams at their displayed precision.
const expected = {
  'ball-pool-50': ['plastic', false, 6.0],
  'ball-pool-70': ['plastic', false, 9.0],
  'ball-table-tennis': ['plastic', false, 2.7],
  'ball-tennis': ['felt', false, 58.0],
  'ball-basketball-7': ['rubber', false, 600.0],
  'ball-football-5': ['rubber', false, 430.0],
  'can-330-empty': ['aluminium', false, 13.0],
  'can-330-full': ['aluminium', false, 343.0],
  'can-500-empty': ['aluminium', false, 17.0],
  'can-500-full': ['aluminium', false, 517.0],
  'foam-20': ['foam', false, 0.28],
  'foam-30': ['foam', false, 0.94],
  'foam-50': ['foam', false, 4.38],
  'block-wood': ['wood', true, 518.4],
  'wall-board': ['wood', true, 388.8],
  'cup-inverted': ['ceramic', false, 116.77],
  'platform-30': ['pvc', true, 590.78],
  'pedestal-10': ['paper', true, 58.73],
  'ramp-30': ['pvc', true, 511.86],
  'hill-30': ['pvc', true, 466.11],
  'arch-garage': ['pvc', true, 598.89],
  'book-a4': ['paper', false, 320.0],
  'book-pocket': ['paper', false, 220.0],
  'book-ozhegov': ['paper', false, 850.0],
  'book-a5': ['paper', false, 350.0],
  'brick-solid': ['clay', false, 3510.0],
} as const;
const cards = fieldCatalogCards('', '', true);
describe('Studio v29 field catalogue', () => {
  it('appends a copied checkpoint to the current course without changing the clipboard', () => {
    const first = createRoboticsTileStamp('zone-checkpoint', createStudioEmptyField(), {
      xMeters: 0.3,
      yMeters: 0.9,
    });
    const { world } = createRoboticsTileStamp('zone-checkpoint', first.world, {
      xMeters: 0.6,
      yMeters: 1.5,
    });
    const source = first.world.field.floorMarks.filter(isCourseMark)[0]!;
    const mark = { ...source, zone: { ...source.zone, ink: true, headingRadians: 0.5 } };
    const clipboard = { type: 'paint' as const, marks: [mark] };
    const pasted = pasteMarking(world, clipboard);
    const again = pasteMarking(pasted.world, clipboard);
    const zones = again.world.field.floorMarks.filter(isCourseMark);
    expect(zones.map((m) => m.zone.sequence)).toEqual([1, 2, 3, 4]);
    expect(zones[2]!.zone).toEqual({ ...mark.zone, sequence: 3 });
    expect(new Set(zones.map((m) => m.id)).size).toBe(4);
    expect(mark.zone.sequence).toBe(1);
    const duplicate = duplicateRoboticsObject(world, first.keys[0]!);
    expect(
      duplicate.world.field.floorMarks.filter(isCourseMark).map((m) => m.zone.sequence),
    ).toEqual([1, 2, 3]);
  });

  it('rejects duplicate automatic number 99 but still allows a finish', () => {
    const origin = { xMeters: 0.3, yMeters: 0.9 };
    const { world, keys } = createRoboticsTileStamp(
      'zone-checkpoint',
      createStudioEmptyField(),
      origin,
    );
    const source = world.field.floorMarks.filter(isCourseMark)[0]!;
    const mark = { ...source, zone: { ...source.zone, sequence: 99 } };
    const clipboard = { type: 'paint' as const, marks: [mark] };
    const last = editMarking(world, clipboard);
    expect(() => pasteMarking(last, clipboard)).toThrow(/№99/);
    expect(() => duplicateRoboticsObject(last, keys[0]!)).toThrow(/№99/);
    expect(() => createRoboticsTileStamp('zone-checkpoint', last, origin)).toThrow(/№99/);
    expect(() => createRoboticsTileStamp('zone-finish', last, origin)).not.toThrow();
  });

  it('protects the entire tile from an eraser hit on an unlocked segment', () => {
    const { world, keys } = createRoboticsTileStamp('cross', createStudioEmptyField(), {
      xMeters: 0.6,
      yMeters: 1.2,
    });
    const strokes = world.field.floorMarks;
    expect(strokes.length).toBeGreaterThan(1);
    const locked = {
      ...world,
      field: { ...world.field, floorMarks: strokes.map((m, i) => ({ ...m, editLocked: i === 1 })) },
    };
    const hit = `mark:${strokes[0]!.id}` as const;
    expect(isRoboticsObjectLocked(locked, hit)).toBe(true);
    expect(() => removeRoboticsObject(locked, hit)).toThrow(/замок/);
    expect(() => removeRoboticsObject(locked, keys[0]!)).toThrow(/замок/);
    expect(removeRoboticsObject(world, hit).field.floorMarks).toHaveLength(0);
  });
  it('keeps editor protection independent of the physical anchor', () => {
    const world = createStudioEmptyField();
    const body = buildCatalogBody('box', 'prop', { xMeters: 0.5, yMeters: 0.8 });
    if (body.kind !== 'box') throw Error('missing box');
    const fixed = { ...body, fixed: true };
    const field = {
      ...world.field,
      obstacles: [
        { ...buildCatalogWall('edge', { xMeters: 0.2, yMeters: 1.7 }), editLocked: true },
      ],
      balls: [{ ...buildCatalogBall('ball', { xMeters: 0.4, yMeters: 1.3 }), editLocked: true }],
      bodies: [{ ...fixed, editLocked: true }],
    };
    for (const key of ['body:prop', 'wall:edge', 'ball:ball'] as const) {
      expect(() => removeRoboticsObject({ ...world, field }, key)).toThrow(/замок/);
    }
    expect(
      removeRoboticsObject({ ...world, field: { ...world.field, bodies: [fixed] } }, 'body:prop')
        .field.bodies,
    ).toHaveLength(0);
  });
  it('explains cylinder contents, print settings and a measured override separately', () => {
    const can = cards.find((c) => c.id === 'can-500-full')!.studio!.appearance;
    expect(fieldMassNote('can-500-full', can, false)).toContain('500 г');
    expect(fieldMassNote('can-500-full', { ...can, massMode: 'manual' }, false)).toContain(
      'вручную',
    );
    expect(
      fieldMassNote(
        'block-wood',
        { ...can, material: 'plastic', massMode: 'auto', infillPercent: 35 },
        true,
      ),
    ).toContain('35 %');
  });
  it('rotates a finish about its centre, including the sensor footprint and opposite resize corner', () => {
    const { world, keys } = createRoboticsTileStamp('zone-finish', createStudioEmptyField(), {
      xMeters: 0.3,
      yMeters: 0.9,
    });
    const first = world.field.floorMarks[0]!;
    if (!isCourseMark(first)) throw Error('missing finish');
    const source = {
      ...world,
      field: { ...world.field, floorMarks: [{ ...first, zone: { ...first.zone, ink: true } }] },
    };
    const turned = rotateRoboticsObject(source, keys[0]!, Math.PI / 4);
    const m = turned.field.floorMarks[0]!;
    if (!isCourseMark(m)) throw Error('missing finish');
    const pivot = fieldPivot(turned, keys[0]!)!;
    expect(pivot.xMeters).toBeCloseTo(first.xMeters + first.widthMeters / 2);
    const right = { xMeters: pivot.xMeters + 0.18, yMeters: pivot.yMeters };
    const outside = { xMeters: pivot.xMeters + 0.14, yMeters: pivot.yMeters + 0.14 };
    expect(sampleEv3Floor(turned.field, right).kind).toBe('mark');
    expect(sampleEv3Floor(turned.field, outside).kind).toBe('floor');
    expect(sampleEv3Floor(source.field, right).kind).toBe('floor');
    const fixed = courseCorner(m, -1);
    const resized = resizeRoboticsFieldHandle(turned, 'mark', m.id, 'end', {
      xMeters: pivot.xMeters,
      yMeters: fixed.yMeters + 0.4 * Math.SQRT2,
    });
    const n = resized.field.floorMarks[0]!;
    if (!isCourseMark(n)) throw Error('missing resized finish');
    expect(n.widthMeters).toBeCloseTo(0.4);
    expect(n.widthMeters).toEqual(n.heightMeters);
    expect(courseCorner(n, -1).xMeters).toBeCloseTo(fixed.xMeters);
    expect(courseCorner(n, -1).yMeters).toBeCloseTo(fixed.yMeters);
  });
  it('keeps object order and separates the Lab samples', () => {
    expect(cards.map((c) => c.id)).toEqual(Object.keys(expected));
  });
  it.each(cards)('$id — places the authored orientation and lock on all three axes', (item) => {
    const pose = {
      headingRadians: 0.63,
      tiltXRadians: -0.15,
      tiltYRadians: 0.21,
      editLocked: true,
      baseHeightMeters: 0.04,
    };
    const rotated = { ...item, ...pose };
    const point = { xMeters: 0.7, yMeters: 1.1 };
    const placed =
      item.kind === 'ball'
        ? buildCatalogBall(item.id, point, rotated)
        : item.kind === 'wall'
          ? buildCatalogWall(item.id, point, rotated)
          : buildCatalogBody(item.kind, item.id, point, rotated);
    expect(placed).toMatchObject(pose);
  });
  it.each(cards)('$id — finish, editable dimensions and calibrated mass', (item) => {
    const [material, editable, grams] = expected[item.id as keyof typeof expected];
    const spec = item.studio!;
    expect(spec.appearance.material).toBe(material);
    expect(editableDimensions(item.id)).toBe(editable);
    expect(Math.abs(spec.massKg * 1000 - grams)).toBeLessThan(0.005001);
    if (editable && 'widthMm' in spec) {
      expect(
        fieldMaterialMass(
          spec.appearance,
          spec.widthMm / 1000,
          spec.depthMm / 1000,
          spec.heightMm / 1000,
        ),
      ).toBeCloseTo(spec.massKg, 7);
    }
  });
  it('keeps contents independent from can material and uses the reference sample', () => {
    const sample = (id: string) => cards.find((c) => c.id === id)!;
    expect(
      sampleMass(sample('can-330-full'), 'pvc') - sampleMass(sample('can-330-empty'), 'pvc'),
    ).toBeCloseTo(0.33, 9);
    expect(sampleMass(sample('ball-tennis'), 'felt')).toBeCloseTo(0.058, 9);
    expect(slopeDegrees('hill-30', 30, 1.5)).toEqual(slopeDegrees('ramp-30', 30, 3));
    expect(slopeDegrees('platform-30', 30, 3)).toBeUndefined();
  });
  it('keeps orientation, height and ceramic contact calibration on placement', () => {
    const body = buildCatalogBody(
      'box',
      'cup',
      { xMeters: 0.6, yMeters: 1 },
      {
        ...cards.find((c) => c.id === 'cup-inverted')!,
        headingRadians: 0.4,
        tiltXRadians: 0.2,
        tiltYRadians: -0.5,
        baseHeightMeters: 0.1,
      },
    );
    expect(body).toMatchObject({
      headingRadians: 0.4,
      tiltXRadians: 0.2,
      tiltYRadians: -0.5,
      baseHeightMeters: 0.1,
      contactFrictionCoefficient: 0.4,
      restitution: 0.08,
    });
  });
});
describe('Studio track tiles', () => {
  it.each(['straight', 'turn', 'cross', 't-junction', 'edge-corner', 'diagonal'] as const)(
    '%s keeps geometry, backing and angle across rotation, resizing and reload',
    (kind) => {
      const placed = createRoboticsTileStamp(kind, createStudioEmptyField(), {
        xMeters: 0.3,
        yMeters: 0.9,
      });
      const marks = placed.world.field.floorMarks;
      const resized = transformTile(marks, 0.3, { width: 0.5, depth: 0.15, inverse: true });
      const moved = positionStamp(resized, { xMeters: 0.6, yMeters: 1 }, 0.3);
      const saved = editMarking(placed.world, { type: 'paint', marks: moved });
      const turned = rotateRoboticsObject(saved, placed.keys[0]!, Math.PI / 2);
      const parsed = parseRoboticsWorldDocument(JSON.parse(JSON.stringify(turned)));
      if (!parsed.ok) throw Error(parsed.message);
      const received = parsed.world.field.floorMarks;
      expect(received.filter((m) => m.backingMeters)).toHaveLength(1);
      expect(
        received.every(
          (m) => m.color === '#ffffff' && m.tileDepthMeters === 0.15 && m.tileWidthMeters === 0.5,
        ),
      ).toBe(true);
      const restored = transformTile(received, 0.3, {
        inverse: false,
        heading: 0,
        depth: 0.3,
        width: 0.3,
        center: marks[0]!.groupPivot!,
      });
      restored.forEach((m, i) => {
        expect(m.backingMeters).toBeUndefined();
        const before = marks[i]!;
        if (m.kind === 'area' || before.kind === 'area') throw Error('wrong geometry');
        for (const key of ['xMeters', 'yMeters'] as const) {
          expect(m.start[key]).toBeCloseTo(before.start[key], 8);
          expect(m.end[key]).toBeCloseTo(before.end[key], 8);
          if (m.kind === 'curve' && before.kind === 'curve')
            expect(m.control[key]).toBeCloseTo(before.control[key], 8);
        }
      });
      if (kind === 'straight') {
        expect(sampleEv3Floor(parsed.world.field, { xMeters: 0.64, yMeters: 1.21 }).color).toBe(
          '#27323d',
        );
        expect(sampleEv3Floor(parsed.world.field, { xMeters: 0.81, yMeters: 1.04 }).color).not.toBe(
          '#27323d',
        );
      }
    },
  );
});
