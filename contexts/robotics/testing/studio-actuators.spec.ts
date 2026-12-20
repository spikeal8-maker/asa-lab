import { expect, it } from 'vitest';
import { World, Body, Vec3, Sphere } from 'cannon-es';
import { createStudioAxle } from '../domain/studio-actuators.js';
import { createStudioEmptyField } from '../domain/world-document.js';
import { grip } from '../domain/studio-contact.js';
import { createJointDrive } from '../domain/studio-joints.js';
it('keeps the same motor speed across substeps during free spin and reports absorbed work on reversal', () => {
  const run = (dt: number) => {
    const motor = createStudioAxle('user', createStudioEmptyField());
    const step = (command: number, force = 0) => {
      motor.force(command, 0, force, dt);
      return motor.observe(0, dt);
    };
    for (let i = 1; i < Math.round(0.01 / dt); i++) step(1);
    const spin = step(1);
    const reverse = step(-1);
    expect(reverse.brakingJ).toBeGreaterThan(0);
    expect(reverse.workJ).toBeLessThan(spin.workJ);
    for (let i = 0; i < 40; i++) step(-1, 0.2);
    expect(step(-1, 0.2).slipLossJ).toBeGreaterThan(0);
    return spin.rpm;
  };
  expect(run(0.001)).toBeCloseTo(run(0.0005), 8);
});
it('limits the resultant diagonal grip impulse and restores collisions on release', () => {
  const engine = new World();
  const tool = new Body({ type: Body.KINEMATIC });
  const object = new Body({ mass: 1, shape: new Sphere(0.02) });
  engine.addBody(tool);
  engine.addBody(object);
  const mask = object.shapes[0]!.collisionFilterMask;
  const joint = grip(engine, tool, object, [new Vec3()], 4);
  const dt = 0.005;
  joint.limit(1, dt);
  tool.velocity.set(1, 1, 1);
  engine.step(dt);
  joint.project(dt);
  expect(object.velocity.length()).toBeLessThanOrEqual(0.005001);
  expect(object.velocity.length()).toBeGreaterThan(0.0049);
  joint.release();
  expect(object.shapes[0]!.collisionFilterMask).toBe(mask);
  expect(engine.constraints).toHaveLength(0);
});
it('limits only the overloaded servo and allows its winding to cool', () => {
  const joint = createJointDrive({
    kind: 'parallel',
    upperLength: 0.1,
    foreLength: 0.1,
    wristExtension: 0.06,
    angles: [0, 0, 0, 0],
    limits: [
      [-90, 90],
      [-90, 90],
      [-90, 90],
      [-90, 90],
    ],
  });
  const step = (force: number) => joint([0, 0, 0, 0], 'pen', 0, 0.005, [force, 0, 0, 0]);
  for (let i = 0; i < 1600; i++) step(-1.1);
  const hot = step(-1.1);
  expect(hot[0]?.derated).toBe(true);
  expect(hot[1]?.derated).toBe(false);
  for (let i = 0; i < 3200; i++) step(0);
  expect(step(0)[0]!.heatRatio).toBeLessThan(hot[0]!.heatRatio!);
});
