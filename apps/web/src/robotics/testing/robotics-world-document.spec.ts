import { createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import { moveFieldObject } from '../RobotFieldEditor';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createStudioEmptyField } from '@asa-lab/robotics/world-document';
import { RobotObjectInspector } from '../RobotObjectInspector';
import {
  FIELD_CATALOG,
  buildCatalogBall,
  buildCatalogBody,
  buildCatalogWall,
} from '../field-object-presets';
import { describe, expect, it } from 'vitest';
import {
  createRoboticsBall,
  createRoboticsFloorMark,
  createRoboticsWall,
  createRoboticsWorldDocument,
  nextRoboticsObjectId,
  parseRoboticsWorldDocument,
  ROBOTICS_FIELD_LIMITS,
  ROBOTICS_SCENE_LIMITS,
  type RoboticsWorldDocument,
} from '../world';

function document(): RoboticsWorldDocument {
  const world = createRoboticsWorldDocument();
  return {
    ...world,
    field: {
      ...world.field,
      obstacles: [
        {
          ...createRoboticsWall('wall-1', { xMeters: 1.2, yMeters: 0.3 }),
          headingRadians: Math.PI / 6,
        },
      ],
      // Keep the authored sample clear of the now-centered robot (0.9, 0.9).
      balls: [createRoboticsBall('ball-1', { xMeters: 0.8, yMeters: 1.2 })],
      floorMarks: [
        createRoboticsFloorMark('line', 'line-1', { xMeters: 0.2, yMeters: 0.25 }),
        createRoboticsFloorMark('area', 'area-1', { xMeters: 0.6, yMeters: 1.2 }),
      ],
    },
  };
}

function expectInvalid(value: unknown): void {
  const result = parseRoboticsWorldDocument(value);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.message).not.toBe('');
}

describe('Robotics scene source document and M0 migration', () => {
  it('round-trips complete source objects and returns an independent normalized document', () => {
    const world = document();
    const snapshot = structuredClone(world);
    const result = parseRoboticsWorldDocument(world);
    expect(result).toEqual({ ok: true, world });
    if (!result.ok) throw new Error(result.message);
    expect(result.world).not.toBe(world);
    expect(result.world.field.balls[0]).not.toBe(world.field.balls[0]);
    expect(result.world.field.floorMarks[0]).not.toBe(world.field.floorMarks[0]);
    expect(world).toEqual(snapshot);
  });

  it('adds the declared profile and empty collections to M0 without changing physical dimensions or bindings', () => {
    const world = createRoboticsWorldDocument('compact');
    const field: Record<string, unknown> = { ...world.field };
    delete field.balls;
    delete field.floorMarks;
    field.obstacles = world.field.obstacles.map((wall) => {
      const legacy: Record<string, unknown> = { ...wall };
      delete legacy.headingRadians;
      return legacy;
    });
    const legacy: Record<string, unknown> = { ...world, field };
    delete legacy.physicsProfile;
    const snapshot = structuredClone(legacy);
    const result = parseRoboticsWorldDocument(legacy);
    expect(result).toEqual({ ok: true, world });
    expect(legacy).toEqual(snapshot);
  });

  it('keeps runtime coordinates and velocities out of saved source objects', () => {
    const world = document();
    const result = parseRoboticsWorldDocument({
      ...world,
      balls: [{ id: 'ball-1', xMeters: 1.4, yMeters: 1.4 }],
      atMicroseconds: 10_000_000,
      field: {
        ...world.field,
        balls: [
          { ...world.field.balls[0], velocityXMetersPerSecond: 20, velocityYMetersPerSecond: -20 },
        ],
      },
    });
    expect(result).toEqual({ ok: true, world });
  });

  it('creates explicit source positions, localized defaults and IDs unique across every object kind', () => {
    const world = document();
    expect(nextRoboticsObjectId(world, 'wall')).toBe('wall-2');
    expect(nextRoboticsObjectId(world, 'ball')).toBe('ball-2');
    const mixed = {
      ...world,
      field: { ...world.field, balls: [{ ...world.field.balls[0], id: 'wall-2' }] },
    };
    expect(nextRoboticsObjectId(mixed, 'wall')).toBe('wall-3');
    expect(createRoboticsBall('new', { xMeters: 0.7, yMeters: 0.4 })).toMatchObject({
      id: 'new',
      label: 'Мяч',
      xMeters: 0.7,
      yMeters: 0.4,
      radiusMeters: 0.06,
      massKg: 0.05,
      frictionCoefficient: 0.08,
      restitution: 0.65,
    });
    const line = createRoboticsFloorMark('line', 'new-line', { xMeters: 0.4, yMeters: 0.3 });
    expect(line).toMatchObject({
      start: { xMeters: 0.4, yMeters: 0.3 },
      end: { xMeters: 0.7, yMeters: 0.3 },
    });
    expect(() => nextRoboticsObjectId(world, 'x'.repeat(49))).toThrow();
    const extraPosition = {
      xMeters: 0.7,
      yMeters: 0.4,
      id: 'injected',
      label: 'injected',
      kind: 'line',
    };
    expect(createRoboticsBall('requested', extraPosition).id).toBe('requested');
    expect(createRoboticsWall('requested', extraPosition).id).toBe('requested');
    expect(createRoboticsFloorMark('area', 'requested', extraPosition)).toMatchObject({
      id: 'requested',
      kind: 'area',
    });
  });
});

describe('Atomic scene validation including complete extents', () => {
  it('rejects rotated wall corners, circle radii, line thickness/endcaps and area bounds', () => {
    const world = document();
    const invalidFields: unknown[] = [
      {
        ...world.field,
        obstacles: [
          {
            ...createRoboticsWall('rotated', { xMeters: 0.1, yMeters: 0 }),
            widthMeters: 0.4,
            headingRadians: Math.PI / 2,
          },
        ],
      },
      { ...world.field, balls: [{ ...world.field.balls[0], xMeters: 0.02 }] },
      {
        ...world.field,
        floorMarks: [createRoboticsFloorMark('line', 'line', { xMeters: 0.2, yMeters: 0.005 })],
      },
      {
        ...world.field,
        floorMarks: [createRoboticsFloorMark('line', 'line', { xMeters: 0.005, yMeters: 0.2 })],
      },
      {
        ...world.field,
        floorMarks: [createRoboticsFloorMark('area', 'area', { xMeters: 1.6, yMeters: 0.4 })],
      },
    ];
    for (const field of invalidFields) expectInvalid({ ...world, field });
  });

  it('rejects an invalid resize/edit batch without changing, clipping or deleting any source item', () => {
    const world = document();
    const snapshot = structuredClone(world);
    expectInvalid({
      ...world,
      field: { ...world.field, widthMeters: ROBOTICS_FIELD_LIMITS.widthMeters.min },
    });
    expectInvalid({
      ...world,
      field: {
        ...world.field,
        balls: [world.field.balls[0], { ...world.field.balls[0], id: 'outside', xMeters: 5 }],
      },
    });
    expect(world).toEqual(snapshot);
    expect(parseRoboticsWorldDocument(world).ok).toBe(true);
  });

  it('rejects source ball intersections with the robot, walls and other balls while allowing joined walls', () => {
    const world = document();
    const intersections = [
      [
        {
          ...world.field.balls[0],
          xMeters: world.initialPose.xMeters,
          yMeters: world.initialPose.yMeters,
        },
      ],
      [{ ...world.field.balls[0], xMeters: 1.35, yMeters: 0.325 }],
      [world.field.balls[0], { ...world.field.balls[0], id: 'ball-2', xMeters: 0.9 }],
    ];
    for (const balls of intersections)
      expectInvalid({ ...world, field: { ...world.field, balls } });
    const joined = {
      ...world,
      field: {
        ...world.field,
        obstacles: [
          world.field.obstacles[0],
          { ...world.field.obstacles[0], id: 'wall-2', xMeters: 1.25 },
        ],
      },
    };
    expect(parseRoboticsWorldDocument(joined).ok).toBe(true);
  });

  it('enforces finite numbers, positive masses and sizes, bounded material parameters and explicit profiles', () => {
    const world = document();
    for (const patch of [
      { radiusMeters: Number.NaN },
      { radiusMeters: Number.POSITIVE_INFINITY },
      { radiusMeters: 0 },
      { radiusMeters: 0.3 },
      { massKg: 0 },
      { massKg: -1 },
      { massKg: Number.POSITIVE_INFINITY },
      { frictionCoefficient: -0.1 },
      { frictionCoefficient: 1.1 },
      { restitution: -0.1 },
      { restitution: 1.1 },
      { xMeters: Number.NaN },
      { yMeters: '0.5' },
    ])
      expectInvalid({
        ...world,
        field: { ...world.field, balls: [{ ...world.field.balls[0], ...patch }] },
      });
    for (const physicsProfile of ['unknown', null, 1]) expectInvalid({ ...world, physicsProfile });
    for (const headingRadians of [Number.NaN, Number.POSITIVE_INFINITY, null, Math.PI + 0.1])
      expectInvalid({
        ...world,
        field: { ...world.field, obstacles: [{ ...world.field.obstacles[0], headingRadians }] },
      });
    for (const gridMeters of [0, Number.POSITIVE_INFINITY, 0.6])
      expectInvalid({ ...world, field: { ...world.field, gridMeters } });
  });

  it('rejects malformed, repeated and cross-kind IDs, invalid collections, colors and degenerate lines', () => {
    const world = document();
    for (const id of [
      '',
      ' ',
      'x'.repeat(65),
      'bad\u0000id',
      { value: 'id' },
      world.field.obstacles[0].id,
      world.field.floorMarks[0].id,
    ])
      expectInvalid({
        ...world,
        field: { ...world.field, balls: [{ ...world.field.balls[0], id }] },
      });
    for (const value of [null, {}, '[]']) {
      expectInvalid({ ...world, field: { ...world.field, balls: value } });
      expectInvalid({ ...world, field: { ...world.field, floorMarks: value } });
      expectInvalid({ ...world, field: { ...world.field, obstacles: value } });
    }
    const line = createRoboticsFloorMark('line', 'line', { xMeters: 0.2, yMeters: 0.2 });
    for (const patch of [
      { color: 'url(javascript:alert(1))' },
      { color: '#fff' },
      { color: 'red' },
      { kind: 'path' },
      { widthMeters: Number.NaN },
      { widthMeters: 0.001 },
      { start: { xMeters: 0.2, yMeters: 0.2 }, end: { xMeters: 0.2, yMeters: 0.2 } },
    ])
      expectInvalid({ ...world, field: { ...world.field, floorMarks: [{ ...line, ...patch }] } });
  });

  it('enforces scene counts before running geometry and handles property-like string IDs as data', () => {
    const world = document();
    expectInvalid({
      ...world,
      field: {
        ...world.field,
        obstacles: Array.from({ length: ROBOTICS_SCENE_LIMITS.walls + 1 }, (_, i) => ({
          ...world.field.obstacles[0],
          id: 'wall-' + i,
        })),
      },
    });
    expectInvalid({
      ...world,
      field: {
        ...world.field,
        balls: Array.from({ length: ROBOTICS_SCENE_LIMITS.balls + 1 }, (_, i) => ({
          ...world.field.balls[0],
          id: 'ball-' + i,
        })),
      },
    });
    expectInvalid({
      ...world,
      field: {
        ...world.field,
        floorMarks: Array.from({ length: ROBOTICS_SCENE_LIMITS.floorMarks + 1 }, (_, i) => ({
          ...world.field.floorMarks[0],
          id: 'mark-' + i,
        })),
      },
    });
    const named = {
      ...world,
      field: { ...world.field, balls: [{ ...world.field.balls[0], id: '__proto__' }] },
    };
    expect(parseRoboticsWorldDocument(named)).toEqual({ ok: true, world: named });
  });
});

describe('Studio v29 physical catalogue in the Lab world document', () => {
  const position = { xMeters: 0.4, yMeters: 0.9 };
  it.each(FIELD_CATALOG.filter((item) => item.studio))(
    'creates, saves and reopens $id with source dimensions, finish and mass',
    (item) => {
      const world = createStudioEmptyField();
      const spec = item.studio!;
      const field = { ...world.field };
      if (item.kind === 'ball') {
        const ball = buildCatalogBall('sample', position, item);
        field.balls = [ball];
        if (spec.kind !== 'ball') throw new Error('Несогласованный тип предмета');
        expect(ball.radiusMeters).toBe(spec.diameterMm / 2000);
      } else if (item.kind === 'wall') {
        const wall = buildCatalogWall('sample', position, item);
        field.obstacles = [wall];
        if (spec.kind !== 'wall') throw new Error('Несогласованный тип предмета');
        expect(wall).toMatchObject({
          widthMeters: spec.widthMm / 1000,
          heightMeters: spec.depthMm / 1000,
          verticalHeightMeters: spec.heightMm / 1000,
          massKg: spec.massKg,
        });
        if (item.id === 'wall-board') expect(wall.massKg).toBeCloseTo(0.3888, 12);
      } else {
        const body = buildCatalogBody(item.kind, 'sample', position, item);
        field.bodies = [body];
        if (spec.kind !== 'box' && spec.kind !== 'can')
          throw new Error('Несогласованный тип предмета');
        expect(body.heightMeters).toBe(spec.heightMm / 1000);
        if (spec.kind === 'box')
          expect(body).toMatchObject({
            widthMeters: spec.widthMm / 1000,
            depthMeters: spec.depthMm / 1000,
          });
        else if (spec.kind === 'can')
          expect(body).toMatchObject({ radiusMeters: spec.diameterMm / 2000 });
      }
      const source = { ...world, field };
      expect(parseRoboticsWorldDocument(JSON.parse(JSON.stringify(source)))).toEqual({
        ok: true,
        world: source,
      });
      expect([...field.balls, ...field.bodies, ...field.obstacles][0]).toMatchObject({
        label: item.label,
        massKg: spec.massKg,
        appearance: spec.appearance,
      });
    },
  );
  it('persists independent editing and contact locks for the same Studio block', () => {
    const original = createStudioEmptyField();
    const item = FIELD_CATALOG.find((entry) => entry.id === 'foam-50')!;
    expect(item).toBeDefined();
    const start = { xMeters: 0.6, yMeters: 0.55 };
    for (const editLocked of [false, true])
      for (const fixed of [false, true]) {
        const body = buildCatalogBody('box', 'sample', start, { ...item, editLocked, fixed });
        const doc = { ...original, field: { ...original.field, bodies: [body] } };
        const originalDocument = structuredClone(doc);
        const parsed = parseRoboticsWorldDocument(JSON.parse(JSON.stringify(doc)));
        if (!parsed.ok) throw new Error(parsed.message);
        const moved = moveFieldObject(
          { world: parsed.world, key: 'body:sample', start },
          { ...start, xMeters: 0.72 },
          false,
        );
        expect(moved.world.field.bodies?.[0]?.xMeters).toBeCloseTo(editLocked ? 0.6 : 0.72);
        const runtime = createRoboticsRuntime(parsed.world);
        const rpm = (0.35 * 60) / (2 * Math.PI * original.robot.wheelRadiusMeters);
        runtime.advance({ atMicroseconds: 0, leftRpm: rpm, rightRpm: rpm });
        const after = runtime.advance({ atMicroseconds: 1_500_000, leftRpm: rpm, rightRpm: rpm });
        expect(after.haltReason).toBeNull();
        const sample = after.bodies?.[0];
        if (fixed) {
          expect(sample?.yMeters).toBeCloseTo(start.yMeters, 6);
          expect(after.pose.yMeters).toBeLessThan(start.yMeters);
        } else expect(sample?.yMeters).toBeGreaterThan(start.yMeters + 0.04);
        expect(parsed.world.field.bodies?.[0]).toEqual(originalDocument.field.bodies[0]);
      }
  });

  it('rejects invalid object lock values and a fixed can', () => {
    const world = createStudioEmptyField();
    const body = buildCatalogBody('box', 'sample', position);
    const can = buildCatalogBody('can', 'sample', position);
    for (const entry of [
      { ...body, fixed: 1 },
      { ...body, editLocked: 'false' },
      { ...can, fixed: true },
    ]) {
      expect(
        parseRoboticsWorldDocument({ ...world, field: { ...world.field, bodies: [entry] } }).ok,
      ).toBe(false);
    }
  });

  it('keeps fractional grams visible and editable without changing a specimen on blur', () => {
    const item = FIELD_CATALOG.find((entry) => entry.id === 'foam-30')!;
    const body = buildCatalogBody('box', 'foam', position, item);
    const world = createStudioEmptyField();
    const markup = renderToStaticMarkup(
      createElement(RobotObjectInspector, {
        world: { ...world, field: { ...world.field, bodies: [body] } },
        selection: 'body:foam',
        running: false,
        onCommit: () => true,
        onError: () => {},
        onRotate: () => {},
        onDuplicate: () => {},
        onRemove: () => {},
      }),
    );
    expect(markup).toContain('0,945 г');
    expect(markup).toContain('value="0.945"');
    expect(markup).toContain('Вспененный полимер');
    expect(markup).toContain('step="0.001"');
  });
});
