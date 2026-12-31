import { describe, expect, it } from 'vitest';
import {
  createRoboticsBall,
  createRoboticsBody,
  createStudioEmptyField,
  parseRoboticsWorldDocument,
  setRoboticsPhysicsMode,
  type RoboticsBall,
  type RoboticsBody,
  type RoboticsObjectKey,
  type RoboticsWorldDocument,
} from '../world';
import { landOnField, topFieldProp } from '@asa-lab/robotics/world-authoring';
import { moveFieldObject } from '../RobotFieldEditor';

const position = (xMeters: number) => ({ xMeters, yMeters: 1 });
const box = (id: string, x: number, z?: number, widthMeters = 0.1): RoboticsBody => ({
  ...createRoboticsBody('box', id, position(x)),
  kind: 'box',
  widthMeters,
  depthMeters: 0.1,
  heightMeters: 0.1,
  ...(z === undefined ? {} : { baseHeightMeters: z }),
});
const scene = (bodies: RoboticsBody[], balls: RoboticsBall[] = []) => {
  const base = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
  const world = {
    ...base,
    initialPose: { xMeters: 0.3, yMeters: 0.25, headingRadians: Math.PI / 2 },
    field: {
      ...base.field,
      widthMeters: 3,
      heightMeters: 3,
      obstacles: [],
      floorMarks: [],
      bodies,
      balls,
    },
  };
  expect(parseRoboticsWorldDocument(world).ok).toBe(true);
  return world;
};
const drag = (world: RoboticsWorldDocument, key: RoboticsObjectKey, dx: number) =>
  moveFieldObject({ world, key, start: position(0) }, position(dx), false).world;

describe('Studio field • place and carry loads by pointer', () => {
  it('lands a box off-centre, picks it through the base and removes the explicit height on the floor', () => {
    const world = scene([box('top', 0.5), box('base', 1)]);
    const next = drag(world, 'body:top', 0.52);
    expect(next.field.bodies?.[0]).toMatchObject({ baseHeightMeters: 0.1, xMeters: 1.02 });
    expect(topFieldProp(next, position(1), 'body:base')).toBe('body:top');
    expect(topFieldProp(next, position(0.96), 'body:base')).toBe('body:base');
    const off = drag(next, 'body:top', 0.4);
    expect(off.field.bodies?.[0]?.baseHeightMeters).toBeUndefined();
    expect(world.field.bodies[0]?.xMeters).toBe(0.5);
  });
  it('uses the v29 footprint rule instead of lifting a box on a sliver', () => {
    const world = scene([box('lower', 1)]);
    expect(landOnField(world, box('new', 1.08)).baseHeightMeters).toBeCloseTo(0.1);
    expect(landOnField(world, box('new', 1.081)).baseHeightMeters).toBeUndefined();
    expect(
      landOnField(world, createRoboticsBall('ball', position(1.051))).baseHeightMeters,
    ).toBeUndefined();
  });
  it('moves a can and a ball with their base, including height changes', () => {
    const can = { ...createRoboticsBody('can', 'cup', position(0.5)), baseHeightMeters: 0.1 };
    const ball = { ...createRoboticsBall('ball', position(0.5)), baseHeightMeters: 0.215 };
    const world = scene([can, box('root', 0.5), box('other', 1)], [ball]);
    const next = drag(world, 'body:root', 0.5);
    expect(next.field.bodies?.[0]).toMatchObject({ xMeters: 1, baseHeightMeters: 0.2 });
    expect(next.field.balls[0]?.baseHeightMeters).toBeCloseTo(0.315);
    expect(topFieldProp(next, position(1), 'body:other')).toBe('ball:ball');
    const off = drag(next, 'ball:ball', 0.5);
    expect(off.field.balls[0]?.baseHeightMeters).toBeUndefined();
    const back = drag(off, 'ball:ball', -0.5);
    expect(back.field.balls[0]?.baseHeightMeters).toBeCloseTo(0.315);
    const lowered = drag(back, 'body:root', 0.5);
    expect(lowered.field.balls[0]).toMatchObject({ xMeters: 1.5 });
    expect(lowered.field.balls[0]?.baseHeightMeters).toBeCloseTo(0.215);
    expect(lowered.field.bodies?.[2]?.xMeters).toBe(1);
  });
  it('keeps the other support, the bridge, and its load in place', () => {
    const world = scene([
      box('pillar', 1),
      box('stationary', 1.2),
      box('beam', 1.1, 0.1, 0.34),
      box('load', 1.2, 0.2),
    ]);
    const next = drag(world, 'body:pillar', -0.4);
    expect(next.field.bodies?.slice(1)).toEqual(world.field.bodies.slice(1));
    expect(next.field.bodies?.[0]?.xMeters).toBe(0.6);
  });
  it('preserves a hand-set free height and refuses to carry a locked load', () => {
    const world = scene([
      box('base', 1),
      { ...box('locked', 1, 0.1), editLocked: true },
      box('floating', 1, 0.4),
    ]);
    expect(() => drag(world, 'body:base', 0.4)).toThrow(/Разблокируйте/);
    expect(drag(world, 'body:floating', 0.4).field.bodies?.[2]?.baseHeightMeters).toBe(0.4);
  });
  it('lands uphill and downhill at distinct contact heights without penetrating the tilted box', () => {
    const slope = { ...box('slope', 1, undefined, 0.4), tiltYRadians: Math.PI / 9 };
    const world = scene([slope, box('load', 0.5)]);
    const left = drag(world, 'body:load', 0.4);
    const right = drag(world, 'body:load', 0.6);
    expect(left.field.bodies?.[1]?.baseHeightMeters).toBeGreaterThan(
      right.field.bodies?.[1]?.baseHeightMeters ?? 0,
    );
    expect(right.field.bodies?.[1]?.baseHeightMeters).toBeGreaterThan(0);
    expect(parseRoboticsWorldDocument(left).ok && parseRoboticsWorldDocument(right).ok).toBe(true);
  });
  it('keeps boxes, balls and cans below a sloping beam where there is headroom', () => {
    const beam = {
      ...box('beam', 1, undefined, 0.6),
      heightMeters: 0.04,
      tiltYRadians: Math.PI / 6,
    };
    const cube = { ...box('cube', 0.5, undefined, 0.03), depthMeters: 0.03, heightMeters: 0.03 };
    const can = createRoboticsBody('can', 'can', position(0.5));
    const ball = createRoboticsBall('ball', position(0.5));
    const below = drag(scene([beam, cube]), 'body:cube', 0.26);
    expect(below.field.bodies?.[1]?.baseHeightMeters).toBeUndefined();
    expect(
      drag(scene([beam, can]), 'body:can', 0.26).field.bodies?.[1]?.baseHeightMeters,
    ).toBeUndefined();
    expect(
      drag(scene([beam], [ball]), 'ball:ball', 0.26).field.balls[0]?.baseHeightMeters,
    ).toBeUndefined();

    // Raising the landing pad closes the gap. The beam must be reconsidered
    // even when its lowest corner lies on the floor, below the landing pad.
    for (const heightMeters of [0.2, 0.26]) {
      const pad = { ...box('pad', 0.76, undefined, 0.04), depthMeters: 0.04, heightMeters };
      for (const supports of [
        [beam, pad],
        [pad, beam],
      ]) {
        const next = drag(scene([cube, ...supports]), 'body:cube', 0.26);
        const z = next.field.bodies?.[0]?.baseHeightMeters;
        if (heightMeters === 0.2) expect(z).toBeCloseTo(heightMeters);
        else expect(z).toBeCloseTo(0.334641, 5);
        expect(parseRoboticsWorldDocument(next).ok).toBe(true);
      }
    }
  });
});
