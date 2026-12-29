import { describe, expect, it } from 'vitest';
import { STUDIO_EV3_ROBOT } from '../domain/studio-geometry.js';
import { sweepEditorRobot } from '../domain/world-authoring.js';
import {
  createRoboticsBall,
  terrainHeight,
  createRoboticsBody,
  createStudioEmptyField,
  extendRoboticsWorld,
  type RoboticsPhysicsMode,
  type RoboticsWorldDocument,
} from '../domain/world-document.js';
import { parseRoboticsWorldDocument } from '../domain/world.js';
import { createRoboticsRuntime } from '../domain/world-runtime.js';

const empty = createStudioEmptyField();
const point = (xMeters: number, yMeters = 1.2) => ({ xMeters, yMeters });
const pose = (x: number, headingRadians = 0) => ({ ...point(x), headingRadians });
const ball = createRoboticsBall('ball', point(0.47));
const box = createRoboticsBody('box', 'box', point(0.65));
if (box.kind !== 'box') throw Error('Expected box');
const fixedBox = { ...box, fixed: true };
const can = createRoboticsBody('can', 'can', point(0.8));
const scene = (
  patch: Partial<RoboticsWorldDocument['field']>,
  mode: RoboticsPhysicsMode = 'spatial',
): RoboticsWorldDocument => ({
  ...extendRoboticsWorld(empty, mode),
  field: { ...empty.field, ...patch },
  initialPose: pose(0.2),
});

describe('Studio editor robot contact', () => {
  it.each(['dynamic', 'educational', 'spatial'] as const)(
    'sweeps past the original ball, can and box in one event without pulling them back in %s',
    (mode) => {
      const source = scene({ balls: [ball], bodies: [box, can] }, mode);
      const original = structuredClone(source);
      const pushed = sweepEditorRobot(source, pose(0.75));
      expect(pushed.initialPose).toEqual(pose(0.75));
      expect(pushed.field.balls[0].xMeters).toBeCloseTo(0.91, 6);
      expect(pushed.field.bodies![0].xMeters).toBeCloseTo(0.985, 6);
      expect(pushed.field.bodies![1].xMeters).toBeCloseTo(1.033, 6);
      expect(pushed.field.bodies![1].massKg).toBe(can.massKg);
      expect(parseRoboticsWorldDocument(pushed).ok).toBe(true);
      const back = sweepEditorRobot(pushed, source.initialPose);
      expect(back.field).toBe(pushed.field);
      expect(source).toEqual(original);
      expect(back.initialPose).toEqual(source.initialPose);
      if (mode === 'spatial')
        expect(Math.abs(back.field.balls[0].tiltYRadians!)).toBeGreaterThan(0.3);
      else expect(back.field.balls[0].tiltYRadians).toBeUndefined();
    },
  );
  it('pushes to the first solid edge even if the pointer jumps over a thin wall', () => {
    const wall = { id: 'barrier', ...point(0.7, 0.95), widthMeters: 0.01, heightMeters: 0.5 };
    const pushed = sweepEditorRobot(scene({ balls: [ball], obstacles: [wall] }), pose(1));
    expect(pushed.initialPose.xMeters).toBeCloseTo(0.48, 4);
    expect(pushed.field.balls[0].xMeters).toBeCloseTo(0.64, 4);
    expect(pushed.field.obstacles[0]).toBe(wall);
    expect(parseRoboticsWorldDocument(pushed).ok).toBe(true);
    const stopped = sweepEditorRobot(scene({ obstacles: [wall] }), pose(1));
    expect(stopped.initialPose.xMeters).toBeCloseTo(0.6, 4);
  });
  it('keeps the chassis behind a chain braced against a field boundary', () => {
    const pushed = sweepEditorRobot(scene({ balls: [ball], bodies: [box, can] }), pose(1.05));
    expect(pushed.field.bodies![1].xMeters).toBeCloseTo(1.167, 4);
    expect(pushed.initialPose.xMeters).toBeCloseTo(0.884, 4);
    expect(parseRoboticsWorldDocument(pushed).ok).toBe(true);
  });
  it('respects protected starts, protected props and fixed blocks', () => {
    const start = scene({ robotEditLocked: true, balls: [ball] });
    expect(sweepEditorRobot(start, pose(1))).toBe(start);
    const protectedBall = { ...ball, editLocked: true };
    const stopped = sweepEditorRobot(scene({ balls: [protectedBall] }), pose(1));
    expect(stopped.field.balls[0]).toBe(protectedBall);
    expect(stopped.initialPose.xMeters).toBeCloseTo(0.31, 4);
    for (const anchor of [
      { ...box, fixed: true },
      { ...box, editLocked: true },
    ]) {
      const pushed = sweepEditorRobot(scene({ balls: [ball], bodies: [anchor] }), pose(1));
      expect(pushed.field.bodies![0]).toBe(anchor);
      expect(pushed.initialPose.xMeters).toBeCloseTo(0.415, 4);
      expect(parseRoboticsWorldDocument(pushed).ok).toBe(true);
    }
  });
  it('sweeps the outside corner through a quarter turn and lets a grazing ball escape sideways', () => {
    const source = scene({ balls: [{ ...ball, xMeters: 0.37 }] });
    const turned = sweepEditorRobot(source, pose(0.2, Math.PI / 2));
    expect(turned.field.balls[0].xMeters).toBeGreaterThan(0.38);
    expect(parseRoboticsWorldDocument(turned).ok).toBe(true);
    const grazing = sweepEditorRobot(scene({ balls: [{ ...ball, yMeters: 1.31 }] }), pose(0.95));
    expect(grazing.field.balls[0].xMeters).toBeLessThan(0.6);
    expect(grazing.field.balls[0].yMeters).toBeGreaterThan(1.34);
  });
  it('uses the path of successive pointer samples, not the chord back to the initial pose', () => {
    const source = scene({ balls: [ball] });
    const first = sweepEditorRobot(source, { ...pose(0.2), yMeters: 1.55 });
    const second = sweepEditorRobot(first, { ...pose(0.8), yMeters: 1.55 });
    const last = sweepEditorRobot(second, pose(0.8));
    expect(last.field.balls[0]).toBe(ball);
    expect(last.initialPose).toEqual(pose(0.8));
  });
});

describe('manual wheel drive after editing', () => {
  it.each(['user', 'round', 'ev3'] as const)(
    'can push an editor-protected ball with both real motors on %s',
    (model) => {
      for (const mode of ['dynamic', 'spatial'] as const) {
        const source = scene({ balls: [{ ...ball, editLocked: true }] }, mode);
        const runtime = createRoboticsRuntime(source, model);
        runtime.advance({ atMicroseconds: 0, leftRpm: 90, rightRpm: 90 });
        const state = runtime.advance({ atMicroseconds: 1_600_000, leftRpm: 90, rightRpm: 90 });
        expect(state.haltReason).toBeNull();
        expect(state.balls[0].xMeters).toBeGreaterThan(0.6);
        expect(source.field.balls[0].xMeters).toBe(0.47);
      }
    },
  );
});

describe('Height-aware spatial editor contacts', () => {
  const small = { ...ball, id: 'small', radiusMeters: 0.02, xMeters: 0.58 };
  // Both spheres rest on the ground, so their centres differ in height by R - r.
  const separation = 2 * Math.sqrt(ball.radiusMeters * small.radiusMeters);

  it('keeps unequal balls in contact across short pushes, release and recontact', () => {
    const source = scene({ balls: [ball, small] });
    let current = sweepEditorRobot(source, pose(0.35));
    expect(current.field.balls[1]).toBe(small);
    for (let n = 1; n <= 20; n++) {
      const x = 0.35 + n / 1000;
      const next = sweepEditorRobot(current, pose(x));
      const [large, little] = next.field.balls;
      expect(little.xMeters - large.xMeters).toBeCloseTo(separation, 6);
      expect(little.xMeters).toBeGreaterThan(current.field.balls[1].xMeters);
      expect(parseRoboticsWorldDocument(next).ok).toBe(true);
      current = next;
    }
    const released = sweepEditorRobot(current, pose(0.23));
    expect(released.field).toBe(current.field);
    const again = sweepEditorRobot(released, pose(0.4));
    const direct = sweepEditorRobot(source, pose(0.4));
    expect(again.field.balls[1].xMeters).toBeCloseTo(direct.field.balls[1].xMeters, 6);
    expect(again.field.balls[1].xMeters).toBeCloseTo(0.56 + separation, 6);
  });

  it('keeps the smaller ball against the circular rim without a premature stop', () => {
    const source = scene({ table: 'circle', border: true, widthMeters: 2.4, balls: [ball, small] });
    const pushed = sweepEditorRobot(source, pose(2.24));
    const rim = 2.4 - small.radiusMeters;
    expect(pushed.field.balls[1].xMeters).toBeCloseTo(rim, 4);
    expect(pushed.initialPose.xMeters).toBeCloseTo(rim - separation - 0.16, 4);
    expect(parseRoboticsWorldDocument(pushed).ok).toBe(true);
    expect(sweepEditorRobot(pushed, pose(1.9)).field).toBe(pushed.field);
  });

  it.each([box, can])('moves a tilted $kind smoothly at an oblique chassis angle', (item) => {
    const angle = Math.PI / 4;
    const cargo = { ...item, xMeters: 0.47, headingRadians: angle, tiltYRadians: Math.PI / 3 };
    const start = pose(0.295, angle);
    let current = { ...scene({ bodies: [cargo] }), initialPose: start };
    for (let n = 1; n <= 80; n++) {
      const target = pose(start.xMeters + n / 1000, angle);
      const next = sweepEditorRobot(current, target);
      const before = current.field.bodies![0],
        after = next.field.bodies![0];
      expect(next.initialPose).toEqual(target);
      expect(
        Math.hypot(after.xMeters - before.xMeters, after.yMeters - before.yMeters),
      ).toBeLessThanOrEqual(0.0010001);
      expect(parseRoboticsWorldDocument(next).ok).toBe(true);
      current = next;
    }
    expect(current.field.bodies![0].xMeters).toBeGreaterThan(cargo.xMeters + 0.04);
    expect(sweepEditorRobot(current, start).field).toBe(current.field);
  });

  it('rolls a suspended ball by the actual travel at the top corner of the deck', () => {
    const raised = { ...ball, baseHeightMeters: 0.09 };
    const before = sweepEditorRobot(scene({ balls: [raised] }), pose(0.346));
    expect(before.field.balls[0]).toBe(raised);
    const next = sweepEditorRobot(before, pose(0.347));
    const rolled = next.field.balls[0];
    const shift = rolled.xMeters - raised.xMeters;
    expect(shift).toBeGreaterThan(0);
    expect(shift).toBeLessThan(0.001);
    expect(rolled.tiltYRadians).toBeCloseTo(shift / raised.radiusMeters, 7);
    expect(parseRoboticsWorldDocument(next).ok).toBe(true);
  });

  const high = 0.6;
  const beam = {
    id: 'beam',
    ...point(0.55, 0.95),
    widthMeters: 0.12,
    heightMeters: 0.5,
    verticalHeightMeters: 0.03,
    appearance: { variantId: 'wall-board', material: 'wood' as const, color: '#dddddd' },
  };
  it('passes under a ball, a tilted fixed box and a can without moving them', () => {
    const source = scene({
      balls: [{ ...ball, baseHeightMeters: high }],
      bodies: [
        { ...fixedBox, baseHeightMeters: high, tiltYRadians: 0.4 },
        { ...can, baseHeightMeters: high },
      ],
    });
    for (const x of [0.47, 0.65, 0.8, 0.98]) {
      const after = sweepEditorRobot(source, pose(x));
      expect(after.initialPose).toEqual(pose(x));
      expect(after.field).toBe(source.field);
      expect(parseRoboticsWorldDocument(after).ok).toBe(true);
    }
  });
  it('uses the overhead clearance of each chassis and the face of the tilted board', () => {
    const highBeam = { ...beam, baseHeightMeters: 0.105 };
    const source = scene({ obstacles: [highBeam] });
    const ev3 = { ...source, robot: STUDIO_EV3_ROBOT };
    expect(sweepEditorRobot(source, pose(0.85)).initialPose).toEqual(pose(0.85));
    expect(parseRoboticsWorldDocument({ ...source, initialPose: pose(0.6) }).ok).toBe(true);
    expect(sweepEditorRobot(ev3, pose(0.85)).initialPose.xMeters).toBeLessThan(0.45);
    expect(parseRoboticsWorldDocument({ ...ev3, initialPose: pose(0.6) }).ok).toBe(false);
    for (const tiltYRadians of [0, 0.2]) {
      const lower = scene({ obstacles: [{ ...highBeam, baseHeightMeters: 0.06, tiltYRadians }] });
      expect(sweepEditorRobot(lower, pose(0.85)).initialPose.xMeters).toBeLessThan(0.5);
      expect(parseRoboticsWorldDocument({ ...lower, initialPose: pose(0.6) }).ok).toBe(false);
    }
  });
  it.each(['ramp-30', 'hill-30', 'arch-garage'])(
    'checks the underside of %s against the actual chassis height',
    (variantId) => {
      const arch = variantId === 'arch-garage';
      const overhead = {
        ...beam,
        widthMeters: arch ? 0.5 : 0.35,
        heightMeters: arch ? 0.12 : 0.5,
        xMeters: arch ? 0.36 : 0.55,
        yMeters: arch ? 1.14 : 0.95,
        headingRadians: arch ? Math.PI / 2 : 0,
        baseHeightMeters: arch ? 0 : 0.105,
        verticalHeightMeters: arch ? 0.13 : 0.03,
        appearance: { ...beam.appearance, variantId },
      };
      const source = scene({ obstacles: [overhead] });
      const ev3 = { ...source, robot: STUDIO_EV3_ROBOT };
      expect(sweepEditorRobot(source, pose(1.02)).initialPose).toEqual(pose(1.02));
      expect(sweepEditorRobot(ev3, pose(1.02)).initialPose.xMeters).toBeLessThan(0.45);
      expect(parseRoboticsWorldDocument({ ...ev3, initialPose: pose(0.61) }).ok).toBe(false);
    },
  );
  it('distinguishes an overhead platform from a platform at the crest of a ramp', () => {
    const deck = {
      ...beam,
      widthMeters: 0.35,
      baseHeightMeters: 0.105,
      appearance: { ...beam.appearance, variantId: 'platform-30' },
    };
    const source = scene({ obstacles: [deck] });
    const ev3 = { ...source, robot: STUDIO_EV3_ROBOT };
    expect(sweepEditorRobot(source, pose(1.02)).initialPose).toEqual(pose(1.02));
    expect(sweepEditorRobot(ev3, pose(1.02)).initialPose.xMeters).toBeLessThan(0.45);
    expect(parseRoboticsWorldDocument({ ...ev3, initialPose: pose(0.72) }).ok).toBe(false);
    const ramp = {
      ...beam,
      id: 'ramp',
      xMeters: 0.15,
      widthMeters: 0.4,
      yMeters: 1,
      heightMeters: 0.4,
      verticalHeightMeters: 0.135,
      headingRadians: -Math.PI / 2,
      appearance: { ...beam.appearance, variantId: 'ramp-30' },
    };
    const connected = { ...ev3, field: { ...ev3.field, obstacles: [deck, ramp] } };
    expect(terrainHeight(connected.field.obstacles, 0.72, 1.2)).toBeCloseTo(0.135, 9);
    const climbed = sweepEditorRobot(connected, pose(0.72));
    expect(climbed.initialPose).toEqual(pose(0.72));
    expect(parseRoboticsWorldDocument(climbed).ok).toBe(true);
    expect(sweepEditorRobot(climbed, pose(0.76)).initialPose).toEqual(pose(0.76));
  });

  it('still moves a low suspended ball and stops at a tilted fixed obstacle', () => {
    const source = scene({ balls: [{ ...ball, baseHeightMeters: 0.04 }] });
    const pushed = sweepEditorRobot(source, pose(0.8));
    expect(pushed.field.balls[0].xMeters).toBeGreaterThan(0.9);
    expect(parseRoboticsWorldDocument(pushed).ok).toBe(true);
    const low = scene({
      bodies: [{ ...fixedBox, baseHeightMeters: 0.07, tiltXRadians: 0.3 }],
    });
    expect(sweepEditorRobot(low, pose(0.8)).initialPose.xMeters).toBeLessThan(0.6);
    expect(parseRoboticsWorldDocument({ ...low, initialPose: pose(0.65) }).ok).toBe(false);
  });
});
