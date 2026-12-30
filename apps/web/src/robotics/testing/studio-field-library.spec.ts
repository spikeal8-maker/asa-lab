import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StudioFieldThumbnail } from '../StudioFieldThumbnail';
import {
  createStudioEmptyField,
  parseRoboticsWorldDocument,
  measureRoboticsDistance,
  terrainHeight,
  roadFrame,
  terrainBottom,
  surfaceAtPoint,
  strokeBatches,
  markObstacles,
  worldForSavedField,
} from '../world';
import {
  studioFields,
  studioScene,
  trainingCourses,
  legacySealedTop,
} from '../studio-field-library';
import {
  createRoboticsTileStamp,
  followSurfaceMarks,
  rotateRoboticsObject,
  sweepEditorRobot,
  translateRoboticsObject,
  removeRoboticsObject,
  type RoboticsTileStampKind,
} from '@asa-lab/robotics/world-authoring';
import { sampleEv3Floor } from '../studio-ev3-preview';
import { exportRoboticsField } from '../field-files';
import atlas from '../assets/studio-field-catalog.json';

describe('Studio v29 fields in the Lab document', () => {
  it('keeps sealed top coatings only for the original arm exercise foam cubes', () => {
    let prepared = 0;
    for (const template of studioFields.filter((t) => t.id.includes('arm-'))) {
      const doc = { ...createStudioEmptyField(), ...studioScene(template) };
      const parsed = parseRoboticsWorldDocument(JSON.parse(JSON.stringify(doc)));
      if (!parsed.ok) throw new Error(parsed.message);
      const field = parsed.world.field;
      for (const body of field.bodies ?? []) {
        const finish = body.appearance!;
        if (finish.material !== 'foam') continue;
        expect(finish.suctionSurface).toBe('sealed-top');
        prepared++;
        const legacy = {
          ...body,
          appearance: {
            variantId: finish.variantId,
            color: finish.color,
            material: finish.material,
          },
        };
        expect(legacySealedTop(field, legacy)).toBe(true);
        expect(legacySealedTop(field, { ...legacy, xMeters: legacy.xMeters + 0.001 })).toBe(false);
        expect(legacySealedTop(field, { ...legacy, id: 'other' })).toBe(false);
        expect(
          legacySealedTop(field, {
            ...legacy,
            appearance: { ...finish, suctionSurface: 'porous' },
          }),
        ).toBe(false);
      }
    }
    expect(prepared).toBe(17);
  });
  it('retains the full field library and course palette', () => {
    expect(new Set(studioFields.map((field) => field.id)).size).toBe(37);
    expect(atlas.ids.filter((id) => id.startsWith('stamp-'))).toHaveLength(15);
  });
  it.each([...trainingCourses, ...studioFields])('opens, validates and reopens $id', (template) => {
    const project = createStudioEmptyField();
    const proposal = { ...project, ...studioScene(template) };
    const parsed = parseRoboticsWorldDocument(proposal);
    if (!parsed.ok) throw new Error(template.id + ' ' + parsed.message);
    const world = parsed.world;
    expect(world.field.widthMeters).toBe(template.width);
    expect(world.field.heightMeters).toBe(template.depth);
    expect(world.initialPose).toEqual(proposal.initialPose);
    expect(
      world.field.balls.length + world.field.obstacles.length + (world.field.bodies?.length ?? 0),
    ).toBe(template.objects.filter((item) => !item.variant.startsWith('zone-')).length);
    expect(new TextEncoder().encode(exportRoboticsField(world)).length).toBeLessThan(512000);
    expect(parseRoboticsWorldDocument(JSON.parse(JSON.stringify(world)))).toEqual(parsed);
  });
  it('admits a rover between the posts, and samples the actual slope', () => {
    const scene = (id: string) => ({
      ...createStudioEmptyField(),
      ...studioScene(studioFields.find((field) => field.id === id)!),
    });
    const garage = scene('garage');
    const range = measureRoboticsDistance(garage, garage.initialPose);
    expect(range.distanceMeters).toBeGreaterThan(0.65);
    const ramp = scene('ramp');
    expect(terrainHeight(ramp.field.obstacles, 0.9, 0.6)).toBeCloseTo(0.015);
    expect(terrainHeight(ramp.field.obstacles, 0.9, 0.9)).toBeCloseTo(0.03);
  });
  it.each(atlas.ids.filter((id) => id.startsWith('stamp-')))(
    'places %s in four orientations',
    (id) => {
      const kind = id.slice(6) as RoboticsTileStampKind;
      for (const turns of [0, 1, 2, 3]) {
        const { world } = createRoboticsTileStamp(
          kind,
          createStudioEmptyField(),
          { xMeters: 0, yMeters: 0 },
          turns,
        );
        expect(world.field.floorMarks.length).toBeGreaterThan(0);
        if (kind === 'straight-inverse') {
          expect(sampleEv3Floor(world.field, { xMeters: 0.15, yMeters: 0.15 }).kind).toBe('mark');
          expect(sampleEv3Floor(world.field, { xMeters: 0.05, yMeters: 0.05 })).toEqual({
            kind: 'floor',
            color: '#27323d',
          });
        }
      }
    },
  );
});

describe('Studio v29 large test ground', () => {
  const campus = studioScene(studioFields.find((template) => template.id === 'campus-v24')!);
  const { field } = campus;
  const world = { ...worldForSavedField(createStudioEmptyField(), field), ...campus };

  it('keeps H1 editable at rest, its two elevated checkpoints and both sampled S bends', () => {
    expect(field).toMatchObject({
      widthMeters: 10,
      heightMeters: 10,
      floorColor: '#fafaf6',
      gridMeters: 0.1,
      checkpointOrder: true,
      border: true,
      tiles: { sizeMeters: 0.3 },
    });
    expect(field.robotEditLocked).toBeFalsy();
    expect(world.physicsProfile).toBe('rigid-body-3d-v1');
    expect(world.initialPose).toEqual({ xMeters: 4.25, yMeters: 1, headingRadians: Math.PI / 2 });
    expect(translateRoboticsObject(world, 'robot', 0.1, 0).initialPose.xMeters).toBe(4.35);
    expect(field.visuals).toHaveLength(37);
    expect(
      field.floorMarks.flatMap((m) =>
        m.kind === 'area' && m.zone?.role === 'checkpoint' ? [[m.zone.sequence, m.zone.level]] : [],
      ),
    ).toEqual([
      [1, 0.1],
      [2, 0.2],
      [3, 0],
    ]);
    for (const [x, amplitude, segments] of [
      [5, 0.18, 160],
      [4.25, 0.065, 80],
    ] as const) {
      const first = field.floorMarks.find(
        (m) => m.kind === 'line' && m.start.xMeters === x && m.start.yMeters === 0.85,
      );
      expect(first?.surfaceId).toBeNull();
      const bend = field.floorMarks.filter((m) => m.groupId === first!.groupId);
      expect(bend).toHaveLength(segments);
      const quarter = bend[segments / 4]!;
      if (quarter.kind !== 'line') throw Error('Expected sampled S bend');
      expect(quarter.start.xMeters).toBeCloseTo(x + amplitude / 2, 10);
    }
  });

  it('keeps chassis and loose cargo above both H1 ramps in either direction', () => {
    const half = 0.04;
    const route = [
      [3.2, 0.0875],
      [3.55, 0.1],
      [4.2, 0.15],
      [5.05, 0.2],
      [5.9, 0.15],
      [6.45, 0.1],
      [6.7, 0.0875],
    ] as const;
    const cargo = field.balls[0]!;
    let moved = world;
    for (const [yMeters, height] of [...route, ...route.slice().reverse()]) {
      const pose = { ...world.initialPose, yMeters };
      moved = sweepEditorRobot(moved, pose);
      expect(moved.initialPose).toEqual(pose);
      const slope = height === 0.1 || height === 0.2 ? 0 : 0.125;
      const frame = roadFrame(field.obstacles, moved.initialPose, half);
      expect(frame.centerZMeters).toBeCloseTo(height + half * Math.hypot(1, slope), 9);
      expect(terrainBottom(field.obstacles, { ...cargo, ...pose })).toBeCloseTo(
        height + cargo.radiusMeters * (Math.hypot(1, slope) - 1),
        9,
      );
    }
  });

  it('keeps the pushed ball on the elevated approach to the second deck', () => {
    const source = {
      ...world,
      initialPose: { ...world.initialPose, yMeters: 3.45 },
      field: { ...field, balls: [{ ...field.balls[0]!, xMeters: 4.25, yMeters: 3.7 }] },
    };
    const next = sweepEditorRobot(source, { ...source.initialPose, yMeters: 4.1 });
    const moved = next.field.balls[0]!;
    expect(moved.yMeters).toBeGreaterThan(4.2);
    expect(terrainBottom(field.obstacles, moved)).toBeGreaterThan(0.15);
    expect(parseRoboticsWorldDocument(next).ok).toBe(true);
  });

  it('does not lift a robot or ball under an isolated raised road', () => {
    const pose = { ...world.initialPose, yMeters: 4.2 };
    const ramp = field.obstacles.find((wall) => wall.id === 'object-28')!;
    const bridge = { ...ramp, appearance: { ...ramp.appearance!, variantId: 'platform-30' } };
    for (const wall of [ramp, bridge]) {
      expect(roadFrame([wall], pose, 0.04).centerZMeters).toBeCloseTo(0.04, 9);
      expect(terrainBottom([wall], { ...field.balls[0]!, ...pose })).toBe(0);
      expect(terrainHeight([wall], pose.xMeters, pose.yMeters, Infinity)).toBeGreaterThan(0.1);
    }
  });

  it('links every ramp and deck line to its own support with no spurious ground marks', () => {
    const linked = field.floorMarks.filter((m) => m.surfaceId);
    expect(linked).toHaveLength(19);
    expect(new Set(linked.map((m) => m.surfaceId)).size).toBe(19);
    for (const mark of linked) {
      const pivot = mark.groupPivot!;
      expect(surfaceAtPoint(field.obstacles, pivot)).toBe(mark.surfaceId);
      const walls = markObstacles(field.obstacles, mark);
      expect(walls).toHaveLength(1);
      const zMeters = terrainHeight(walls, pivot.xMeters, pivot.yMeters, Infinity);
      expect(sampleEv3Floor(field, { ...pivot, zMeters })).toMatchObject({ kind: 'mark', mark });
      expect(sampleEv3Floor(field, { ...pivot, zMeters: 0 }).kind).toBe('floor');
    }
    expect(markObstacles(field.obstacles, {})).toBe(field.obstacles);
    expect(markObstacles(field.obstacles, { surfaceId: null })).toEqual([]);
    const broken = { ...field, floorMarks: [{ ...linked[0], surfaceId: 'missing' }] };
    expect(parseRoboticsWorldDocument({ ...world, field: broken }).ok).toBe(false);
  });

  it('batches only touching segments of one stroke on one surface', () => {
    const line = field.floorMarks.find((m) => m.surfaceId === 'object-8');
    if (line?.kind !== 'line') throw Error('Expected ramp line');
    const next = {
      ...line,
      start: { ...line.end, yMeters: line.end.yMeters + 1e-7 },
      end: line.start,
    };
    const merged = [...strokeBatches([line, next])];
    expect(merged).toEqual([{ first: line, index: 0, tail: [next.end] }]);
    for (const other of [
      line,
      { ...next, surfaceId: null },
      { ...next, color: '#000000' },
      { ...next, groupId: 'other' },
      { ...next, tileWidthMeters: 0.3 },
    ]) {
      expect([...strokeBatches([line, other])]).toHaveLength(2);
    }
  });

  it('shows deck paint, three checkpoint badges and the start arrow above the mini-map', () => {
    const html = renderToStaticMarkup(createElement(StudioFieldThumbnail, campus));
    const deck = html.indexOf('fill="#f4f4ee"');
    const stripe = html.indexOf('M 4.25 3.3 L 4.25 3.8');
    const checkpoint = html.indexOf('fill="#a3b5ee"');
    expect(deck).toBeGreaterThan(0);
    expect(stripe).toBeGreaterThan(deck);
    expect(checkpoint).toBeGreaterThan(stripe);
    expect(html.match(/fill="#a3b5ee"/g)).toHaveLength(3);
    expect(html.indexOf('translate(4.25 1) rotate(90)')).toBeGreaterThan(checkpoint);
    expect(html.match(/<path /g)).toHaveLength(58 + 1);
  });

  it('moves, rotates and removes paint with its own ramp, including direct card edits', () => {
    const key = 'wall:object-8';
    const linked = (w: typeof world) => w.field.floorMarks.find((m) => m.surfaceId === 'object-8');
    const moved = translateRoboticsObject(world, key, 0.14, 0);
    const card = followSurfaceMarks(world, {
      ...world,
      field: { ...field, obstacles: moved.field.obstacles },
    });
    expect(linked(card)).toEqual(linked(moved));
    expect(linked(moved)?.groupPivot).toEqual({ xMeters: 5.34, yMeters: 7.05 });
    const turned = rotateRoboticsObject(moved, key, Math.PI / 2);
    expect(linked(turned)).toMatchObject({
      start: { xMeters: 5.69, yMeters: 7.05 },
      end: { xMeters: 4.99, yMeters: 7.05 },
    });
    const removed = removeRoboticsObject(turned, key);
    expect(linked(removed)).toBeUndefined();
    expect(removed.field.floorMarks).toHaveLength(field.floorMarks.length - 1);
    expect(removed.field.floorMarks.filter((m) => m.surfaceId === null)).toEqual(
      field.floorMarks.filter((m) => m.surfaceId === null),
    );
  });
});
