import { describe, it, expect } from 'vitest';
import {
  parseRoboticsWorldDocument,
  createRoboticsWorldV3Document,
  createRoboticsWorldState,
  createRoboticsBall,
  createRoboticsBody,
  restartRoboticsCourse,
} from '../domain/world.js';
import { type RoboticsCourseMark } from '../domain/world-document.js';
import { createRoboticsTileStamp, rotateRoboticsObject } from '../domain/world-authoring.js';
import { crossCourse, initialCourse } from '../domain/world-course.js';
import { createRoboticsRuntime } from '../domain/world-runtime.js';
import { chassisFrameHeight } from '../domain/studio-dynamics.js';

function unwrap(result: ReturnType<typeof parseRoboticsWorldDocument>) {
  if (!result.ok) throw new Error(result.message);
  return result.world;
}
const point = (xMeters: number) => ({ xMeters, yMeters: 0.9 });
const zone = (
  role: RoboticsCourseMark['zone']['role'],
  x: number,
  sequence = 1,
): RoboticsCourseMark => ({
  id: role + sequence,
  kind: 'area',
  xMeters: x,
  yMeters: 0.85,
  widthMeters: 0.06,
  heightMeters: 0.1,
  color: '#123abc',
  zone: { role, sequence, tolerance: 15, level: 0, ink: false },
});
function scene(...floorMarks: RoboticsCourseMark[]) {
  const world = createRoboticsWorldV3Document();
  return unwrap(
    parseRoboticsWorldDocument({
      ...world,
      initialPose: { ...point(0.2), headingRadians: 0 },
      field: { ...world.field, obstacles: [], floorMarks },
    }),
  );
}
describe('Studio control zones', () => {
  it('times a pass through a rotated finish in its own axes, keeping the entry bearing in field coordinates', () => {
    const finish = zone('finish', 0.57);
    const source = scene({ ...finish, zone: { ...finish.zone, direction: 0 } });
    const rotated = rotateRoboticsObject(source, 'mark:finish1', Math.PI / 2);
    const world = unwrap(parseRoboticsWorldDocument(JSON.parse(JSON.stringify(rotated))));
    const start = initialCourse(world).course!;
    expect(crossCourse(world, start, point(0.2), point(1), 0, 800000)).toMatchObject({
      finishedAt: 350000,
    });
    expect(crossCourse(world, start, point(1), point(0.2), 0, 800000)).toMatchObject({
      finishedAt: null,
      rejected: 'direction',
    });
    const above = (xMeters: number) => ({ xMeters, yMeters: 0.94 });
    expect(crossCourse(world, start, above(0.2), above(1), 0, 800000).finishedAt).toBeNull();
    expect(
      crossCourse(source, initialCourse(source).course!, above(0.2), above(1), 0, 800000)
        .finishedAt,
    ).toBe(370000);
  });
  it('checks rotated corners against the border, respects the edit lock and rejects invalid angles', () => {
    const atEdge = zone('start', 0);
    expect(() => rotateRoboticsObject(scene(atEdge), 'mark:start1', Math.PI / 4)).toThrow(
      /границы/,
    );
    const locked = scene({ ...atEdge, editLocked: true });
    expect(rotateRoboticsObject(locked, 'mark:start1', Math.PI / 4)).toBe(locked);
    expect(() => scene({ ...atEdge, zone: { ...atEdge.zone, headingRadians: 4 } })).toThrow(
      /угол зоны/,
    );
  });
  it('sweeps the entire step in travel order, even over several small gates', () => {
    const world = scene(
      zone('finish', 0.95),
      zone('checkpoint', 0.7, 2),
      zone('start', 0.3),
      zone('checkpoint', 0.5),
    );
    const course = crossCourse(
      world,
      initialCourse(world).course!,
      point(0.2),
      point(1),
      0,
      800000,
    );
    expect(course).toMatchObject({
      startedAt: 100000,
      passed: ['checkpoint1', 'checkpoint2'],
      finishedAt: 750000,
    });
    expect(crossCourse(world, course, point(1), point(0.2), 800000, 1600000)).toBe(course);
  });
  it('rejects an early finish, wrong direction, out of order and overhead crossings', () => {
    const gate = zone('checkpoint', 0.8);
    const world = scene(
      { ...gate, zone: { ...gate.zone, direction: 180 } },
      zone('checkpoint', 0.35, 2),
      zone('finish', 0.62),
    );
    const start = initialCourse(world).course!;
    expect(crossCourse(world, start, point(0.2), point(0.5), 0, 500)).toMatchObject({
      rejected: 'order',
      passed: [],
    });
    expect(crossCourse(world, start, point(0.55), point(0.75), 0, 500)).toMatchObject({
      rejected: 'early',
      finishedAt: null,
    });
    expect(crossCourse(world, start, point(0.75), point(1), 0, 500)).toMatchObject({
      rejected: 'direction',
      passed: [],
    });
    const high = chassisFrameHeight(world.robot.wheelRadiusMeters) + 0.2;
    expect(crossCourse(world, start, point(1), point(0.75), 0, 500, high, high).passed).toEqual([]);
    expect(crossCourse(world, start, point(1), point(0.75), 0, 500).passed).toEqual([
      'checkpoint1',
    ]);
  });
  it('counts only upon entry and keeps free-order zones independent', () => {
    const doc = scene(zone('checkpoint', 0.6), zone('checkpoint', 0.35, 2));
    const world = unwrap(
      parseRoboticsWorldDocument({ ...doc, field: { ...doc.field, checkpointOrder: false } }),
    );
    const partial = crossCourse(
      world,
      initialCourse(world).course!,
      point(0.2),
      point(0.38),
      0,
      500,
    );
    expect(partial.passed).toEqual(['checkpoint2']);
    expect(crossCourse(world, partial, point(0.38), point(0.39), 500, 520)).toBe(partial);
    expect(crossCourse(world, partial, point(0.38), point(0.86), 500, 1200).passed).toEqual([
      'checkpoint2',
      'checkpoint1',
    ]);
  });
  it('creates one labelled and serializable gate per track stamp', () => {
    const a = createRoboticsTileStamp('zone-checkpoint', scene(), point(0.3));
    const b = createRoboticsTileStamp('zone-checkpoint', a.world, point(0.6));
    expect(a.keys).toHaveLength(1);
    expect(
      initialCourse(unwrap(parseRoboticsWorldDocument(JSON.parse(JSON.stringify(b.world))))).course,
    ).toMatchObject({ total: 2, next: 1 });
    expect(b.world.field.floorMarks[1]).toMatchObject({ zone: { sequence: 2 } });
  });
  it('retains the moved ball and cargo but restarts the robot, the clock and gates', () => {
    const doc = scene(zone('checkpoint', 0.5));
    const world = unwrap(
      parseRoboticsWorldDocument({
        ...doc,
        field: {
          ...doc.field,
          balls: [createRoboticsBall('ball', point(0.6))],
          bodies: [createRoboticsBody('can', 'can', point(0.95))],
        },
      }),
    );
    const state = createRoboticsWorldState(world);
    const shifted = {
      ...state,
      pose: { ...state.pose, xMeters: 0.45 },
      balls: state.balls.map((b) => ({ ...b, xMeters: 0.72 })),
      bodies: state.bodies!.map((b) => ({ ...b, xMeters: 1.04 })),
    };
    const restart = unwrap(restartRoboticsCourse(world, shifted));
    expect(restart.field.balls[0]?.xMeters).toBeCloseTo(0.72);
    expect(restart.field.bodies?.[0]?.xMeters).toBeCloseTo(1.04);
    expect(createRoboticsWorldState(restart)).toMatchObject({
      atMicroseconds: 0,
      pose: world.initialPose,
      course: { passed: [] },
    });
    expect(world.field.balls[0]?.xMeters).toBe(0.6);
    expect(world.field.bodies?.[0]?.xMeters).toBe(0.95);
  });
  it('uses actual physics ticks for the course, independent of polling', () => {
    const world = scene(zone('checkpoint', 0.28));
    const drive = (samples: number) => {
      const runtime = createRoboticsRuntime(world);
      const frame = (atMicroseconds: number) => ({ atMicroseconds, leftRpm: 80, rightRpm: 80 });
      let state = runtime.advance(frame(0));
      for (let i = 1; i <= samples; i++) state = runtime.advance(frame((i * 500000) / samples));
      return state.course;
    };
    expect(drive(1)?.passed).toHaveLength(1);
    expect(drive(10)).toEqual(drive(1));
  });
});
