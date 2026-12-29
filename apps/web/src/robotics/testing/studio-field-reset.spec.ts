import { describe, expect, it } from 'vitest';
import { sweepEditorRobot } from '@asa-lab/robotics/world-authoring';
import {
  createRoboticsBall,
  createRoboticsBody,
  createStudioEmptyField,
  extendRoboticsWorld,
} from '@asa-lab/robotics/world-document';
import { resetLayout } from '../studio-field-reset';
import { parseRoboticsWorldDocument } from '../world';
const pose = (xMeters: number, yMeters = 1.2) => ({ xMeters, yMeters, headingRadians: 0 });
const empty = extendRoboticsWorld(createStudioEmptyField(), 'spatial');
const layout = {
  ...empty,
  initialPose: pose(0.2),
  field: {
    ...empty.field,
    balls: [createRoboticsBall('ball', pose(0.47))],
    bodies: [
      createRoboticsBody('box', 'box', pose(0.65)),
      createRoboticsBody('can', 'can', pose(0.8)),
    ],
  },
};
const parsed = parseRoboticsWorldDocument(layout);
if (!parsed.ok) throw Error(parsed.message);
const base = parsed.world;
const pushed = sweepEditorRobot(base, pose(0.75));

describe('Studio field layout on reset', () => {
  it('keeps the original position and rotation of a chain of a rolling ball, box and can', () => {
    expect(pushed.field.balls[0]!.xMeters).toBeGreaterThan(0.8);
    expect(pushed.field.bodies![1]!.xMeters).toBeGreaterThan(1);
    expect(pushed.field.balls[0]?.tiltYRadians).not.toEqual(base.field.balls[0]?.tiltYRadians);
    expect(resetLayout(base, base, pushed, 'robot')).toEqual(base);
    const retreat = sweepEditorRobot(pushed, pose(0.1));
    const reset = resetLayout(base, pushed, retreat, 'robot');
    expect(parseRoboticsWorldDocument(reset).ok).toBe(true);
    expect(reset.initialPose.xMeters).toBeCloseTo(0.1);
    expect(reset.field.balls).toEqual(base.field.balls);
    expect(reset.field.bodies).toEqual(base.field.bodies);
  });
  it('preserves direct edits by id after a push and drops deleted bodies', () => {
    const [box, can] = pushed.field.bodies!;
    const changed = {
      ...pushed,
      field: {
        ...pushed.field,
        balls: [],
        bodies: [
          { ...can!, massKg: 0.11 },
          { ...box!, yMeters: 1.8 },
        ],
      },
    };
    const reset = resetLayout(base, pushed, changed, 'edit');
    expect(reset.field.balls).toEqual([]);
    expect(reset.field.bodies![0]).toMatchObject({ id: 'can', xMeters: 0.8, massKg: 0.11 });
    expect(reset.field.bodies![1]).toMatchObject({
      id: 'box',
      xMeters: box!.xMeters,
      yMeters: 1.8,
    });
    const replaced = resetLayout(base, pushed, changed, 'replace');
    expect(replaced).toBe(changed);
  });
  it('rejects placing a new object over a temporarily vacant reset position', () => {
    const next = {
      ...pushed,
      field: {
        ...pushed.field,
        balls: [...pushed.field.balls, createRoboticsBall('extra', pose(0.47))],
      },
    };
    expect(parseRoboticsWorldDocument(next).ok).toBe(true);
    expect(() => resetLayout(base, pushed, next, 'edit')).toThrow('исходной расстановке');
  });
});
