import { describe, expect, it } from 'vitest';
import { createRoboticsTileStamp } from '@asa-lab/robotics/world-authoring';
import {
  createRoboticsBall,
  createRoboticsBody,
  createRoboticsCurve,
  createStudioEmptyField,
  parseRoboticsWorldDocument,
  setRoboticsPhysicsMode,
  terrainHull,
  type RoboticsWorldDocument,
} from '../world';
import { resizeStudioField } from '../studio-field-resize';
import { studioFields, studioScene, trainingCourses } from '../studio-field-library';

const empty = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
const p = (xMeters: number, yMeters: number) => ({ xMeters, yMeters });
const scene = (items: Partial<RoboticsWorldDocument['field']>): RoboticsWorldDocument => ({
  ...empty,
  field: { ...empty.field, ...items },
});

describe('Studio field resizing', () => {
  it.each([...studioFields, ...trainingCourses])(
    'keeps the original centre for $id on a larger table',
    (template) => {
      const source = { ...createStudioEmptyField(), ...studioScene(template) };
      const { widthMeters, heightMeters } = source.field;
      const before = JSON.stringify(source);
      const next = resizeStudioField(
        source,
        widthMeters + 0.4,
        heightMeters + 0.4,
        !!template.circle,
      );
      expect(next.initialPose.xMeters).toBeCloseTo(source.initialPose.xMeters + 0.2, 9);
      expect(next.initialPose.yMeters).toBeCloseTo(source.initialPose.yMeters + 0.2, 9);
      expect(next.initialPose.headingRadians).toBe(source.initialPose.headingRadians);
      expect(next.field.floorMarks.length).toBe(source.field.floorMarks.length);
      expect(next.field.obstacles.length).toBe(source.field.obstacles.length);
      expect(parseRoboticsWorldDocument(next).ok).toBe(true);
      expect(JSON.stringify(source)).toBe(before);
    },
  );

  it('moves a locked start, tilted hardware, paint, legends and a checkpoint with the centre', () => {
    const world = scene({
      robotEditLocked: true,
      bodies: [
        {
          ...createRoboticsBody('can', 'target', p(0.9, 1.3)),
          tiltXRadians: 0.5,
          editLocked: true,
        },
      ],
      visuals: [
        {
          kind: 'text',
          id: 'note',
          text: 'Зона',
          ...p(0.4, 1.2),
          widthMeters: 0.3,
          heightMeters: 0.1,
          strokeColor: '#111111',
          fillColor: '#ffffff',
          fillEnabled: false,
        },
      ],
      floorMarks: [
        createRoboticsCurve('bend', p(0.2, 1.3)),
        {
          kind: 'area',
          id: 'gate',
          ...p(0.4, 0.6),
          widthMeters: 0.2,
          heightMeters: 0.2,
          color: '#000000',
          zone: { role: 'checkpoint', sequence: 1, tolerance: 30, level: 0, ink: false },
        },
      ],
    });
    const next = resizeStudioField(world, 2.4, 3);
    expect(next.initialPose.xMeters).toBeCloseTo(1.2);
    expect(next.initialPose.yMeters).toBeCloseTo(empty.initialPose.yMeters + 0.3);
    expect(next.field.bodies![0]).toMatchObject({
      xMeters: 1.5,
      yMeters: 1.6,
      tiltXRadians: 0.5,
      editLocked: true,
    });
    expect(next.field.visuals![0]).toMatchObject(p(1, 1.5));
    const bend = next.field.floorMarks[0]!;
    if (bend.kind !== 'curve') throw Error('Missing curve');
    expect(bend.control.xMeters).toBeCloseTo(1.1);
    expect(bend.end.yMeters).toBeCloseTo(1.9);
    const gate = next.field.floorMarks[1]!;
    if (gate.kind !== 'area') throw Error('Missing gate');
    expect(gate.xMeters).toBeCloseTo(1);
    expect(gate.yMeters).toBeCloseTo(0.9);
    expect(gate.zone?.sequence).toBe(1);
  });

  it('clamps a deck with its paint and the load stack, without editing the original scene', () => {
    const deck = {
      id: 'deck',
      ...p(0.8, 1.2),
      widthMeters: 0.35,
      heightMeters: 0.3,
      verticalHeightMeters: 0.03,
      appearance: { variantId: 'platform-30', material: 'wood' as const, color: '#996633' },
    };
    const world = scene({
      obstacles: [deck],
      bodies: [createRoboticsBody('box', 'support', p(0.93, 1.35))],
      balls: [{ ...createRoboticsBall('ball', p(0.93, 1.35)), baseHeightMeters: 0.06 }],
      floorMarks: [
        {
          kind: 'line',
          id: 'stripe',
          start: p(0.85, 1.24),
          end: p(1.08, 1.24),
          surfaceId: 'deck',
          widthMeters: 0.02,
          color: '#111111',
        },
      ],
    });
    const next = resizeStudioField(world, 0.8, 2.4);
    expect(next.field.obstacles[0]!.xMeters).toBeCloseTo(0.45);
    expect(next.field.floorMarks[0]).toMatchObject({ surfaceId: 'deck' });
    const stripe = next.field.floorMarks[0]!;
    if (stripe.kind !== 'line') throw Error('Missing stripe');
    expect(stripe.start.xMeters).toBeCloseTo(0.5);
    expect(next.field.bodies![0]!.xMeters).toBeCloseTo(0.58);
    expect(next.field.balls[0]!.xMeters).toBeCloseTo(0.58);
    expect(next.field.balls[0]!.baseHeightMeters).toBeCloseTo(0.06);
    expect(world.field.obstacles[0]!.xMeters).toBe(0.8);
  });

  it('keeps an elevated checkpoint and its load on a bridge while the ground route below stays independent', () => {
    const deck = {
      id: 'bridge',
      ...p(0.8, 1.2),
      widthMeters: 0.35,
      heightMeters: 0.3,
      verticalHeightMeters: 0.03,
      baseHeightMeters: 0.17,
      appearance: { variantId: 'platform-30', material: 'wood' as const, color: '#996633' },
    };
    const area = {
      kind: 'area' as const,
      id: 'upper',
      ...p(0.85, 1.25),
      widthMeters: 0.1,
      heightMeters: 0.1,
      color: '#333333',
      zone: { role: 'checkpoint' as const, sequence: 1, level: 0.2, ink: false, tolerance: 45 },
    };
    const world = scene({
      obstacles: [deck],
      bodies: [{ ...createRoboticsBody('box', 'load', p(0.93, 1.35)), baseHeightMeters: 0.2 }],
      floorMarks: [area, { ...area, id: 'lower', zone: { ...area.zone, level: 0, sequence: 2 } }],
    });
    const result = resizeStudioField(world, 0.8, 2.4);
    expect(result.field.bodies![0]!.xMeters).toBeCloseTo(0.58);
    const [upper, lower] = result.field.floorMarks;
    if (upper?.kind !== 'area' || lower?.kind !== 'area') throw Error('Missing checkpoint');
    expect(upper.xMeters).toBeCloseTo(0.5, 9);
    expect(lower.xMeters).toBeCloseTo(0.65, 9);
  });

  it('treats a tile as a unit and respects a lock on any stroke', () => {
    const { world } = createRoboticsTileStamp('cross-inverse', empty, p(0.9, 1.5));
    const tile = resizeStudioField(world, 0.8, 2.4).field.floorMarks;
    expect(tile).toHaveLength(2);
    expect(tile[0]!.groupPivot!.xMeters).toBeCloseTo(0.65);
    expect(tile[1]!.groupPivot).toEqual(tile[0]!.groupPivot);
    const locked = scene({
      floorMarks: world.field.floorMarks.map((m, i) => (i === 1 ? { ...m, editLocked: true } : m)),
    });
    expect(() => resizeStudioField(locked, 0.8, 2.4)).toThrow('замок');
  });

  it('uses the round edge for tilted walls and balls even with borders disabled', () => {
    const wall = {
      id: 'board',
      ...p(0.85, 1.55),
      widthMeters: 0.18,
      heightMeters: 0.1,
      headingRadians: 0.4,
      tiltXRadians: 0.4,
    };
    const ball = createRoboticsBall('ball', p(0.18, 1.61));
    const world = scene({ obstacles: [wall], balls: [ball] });
    const result = resizeStudioField(world, 1, 1, true);
    expect(result.field.table).toBe('circle');
    expect(result.field.border).toBe(false);
    for (const point of terrainHull(result.field.obstacles[0]!))
      expect(Math.hypot(point.x - 0.5, point.y - 0.5)).toBeLessThanOrEqual(0.50000001);
    const moved = result.field.balls[0]!;
    expect(Math.hypot(moved.xMeters - 0.5, moved.yMeters - 0.5) + moved.radiusMeters).toBeCloseTo(
      0.5,
    );
    expect(resizeStudioField(result, 1, 1).field.table).toBeUndefined();
    expect(() =>
      resizeStudioField(scene({ balls: [{ ...ball, editLocked: true }] }), 1, 1, true),
    ).toThrow('замок');
    expect(() => resizeStudioField(scene({ robotEditLocked: true }), 1, 1, true)).toThrow(
      'Старт робота',
    );
  });

  it('rejects invalid sizes, oversized objects and new collisions atomically', () => {
    expect(() => resizeStudioField(empty, NaN, 1)).toThrow('размер');
    expect(() => resizeStudioField(empty, 1, 2, true)).toThrow('диаметр');
    expect(() => resizeStudioField(empty, 15, 2)).toThrow('ширина');
    const wide = scene({
      obstacles: [{ id: 'wall', ...p(0.1, 1.2), widthMeters: 1, heightMeters: 0.1 }],
    });
    expect(() => resizeStudioField(wide, 0.8, 2.4)).toThrow('не помещается');
    const balls = scene({
      balls: [createRoboticsBall('a', p(0.08, 1.3)), createRoboticsBall('b', p(0.22, 1.3))],
    });
    const before = JSON.stringify(balls);
    expect(() => resizeStudioField(balls, 0.7, 2.4)).toThrow('пересекаются');
    expect(JSON.stringify(balls)).toBe(before);
  });
});
