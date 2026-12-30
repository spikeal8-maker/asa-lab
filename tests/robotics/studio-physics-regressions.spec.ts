import { describe, expect, it } from 'vitest';
import { studioRobotGeometry } from '@asa-lab/robotics/document';
import { createSpatialPhysics, createStudioAxle } from '@asa-lab/robotics/runtime';
import {
  createRoboticsBall,
  createRoboticsBody,
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  type RoboticsWorldV3Document,
} from '@asa-lab/robotics/world-document';
import { ROBOTICS_PHYSICS_LIMITS } from '@asa-lab/robotics/world';

const g = 9.81;
const tick = ROBOTICS_PHYSICS_LIMITS.stepMicroseconds / 1e6;
const empty = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');

function road(id: string, variantId: string, yMeters: number, heightMeters: number) {
  return {
    id,
    xMeters: 0.35,
    yMeters,
    widthMeters: 0.5,
    heightMeters,
    verticalHeightMeters: 0.028,
    appearance: { variantId, material: 'wood' as const, color: '#113355' },
  };
}

function scene(selected: 'user' | 'round' | 'ev3'): RoboticsWorldV3Document {
  return {
    ...empty,
    robot: studioRobotGeometry({ version: 1, selected, arms: {} }),
    initialPose: { xMeters: 0.6, yMeters: 0.25, headingRadians: Math.PI / 2 },
    field: { ...empty.field, balls: [], bodies: [] },
  };
}

// These are tests of the live Studio solver. Matching the input dimensions does
// not make a Studio trajectory an archived MuJoCo measurement.
describe.each(['balanced', 'precise'] as const)('Studio gravity and rolling · %s', (accuracy) => {
  const base = { ...empty, physics: { ...empty.physics, accuracy } };
  it.each([0.02, 0.5, 2])('drops a %s kg sphere from 2 m on the simulation clock', (massKg) => {
    const ball = {
      ...createRoboticsBall('drop', { xMeters: 0.6, yMeters: 1 }),
      radiusMeters: 0.02,
      baseHeightMeters: 1.98,
      massKg,
    };
    const source = { ...base, field: { ...base.field, balls: [ball], bodies: [] } };
    const sim = createSpatialPhysics(source);
    const start = sim.read();
    for (let i = 1; i <= 80; i++) {
      const sample = sim.step(0, 0).balls[0]!;
      if (i % 20 !== 0) continue;
      const t = i * tick;
      // Semi-implicit Euler has a half-substep height bias. Studio applies
      // linear damping of 0.001/s and subdivides further as the ball speeds up.
      const dtMax = tick / (accuracy === 'precise' ? 4 : 2);
      const z = sample.spatial!;
      const error = z.centerZMeters - (2 - (g * t * t) / 2);
      expect(Math.abs(error)).toBeLessThanOrEqual((g * t * dtMax) / 2);
      expect(Math.abs(z.velocityZMetersPerSecond + g * t)).toBeLessThan(0.001);
      expect(z.spin).toEqual([0, 0, 0]);
      expect([sample.xMeters, sample.yMeters]).toEqual([0.6, 1]);
    }
    expect(createSpatialPhysics(source).read()).toEqual(start);
  });

  // Angle, heading, release position, inertia and thresholds from
  // editable-ramp-rolling.fixture.json. Check the actual contact point,
  // not just the distance travelled at the end of one second.
  it.each([
    [10, 0],
    [5, 45],
    [15, -90],
  ] as const)('rolls without slipping on a %i degree ramp at heading %i', (degrees, heading) => {
    const theta = (degrees * Math.PI) / 180;
    const yaw = (heading * Math.PI) / 180;
    const sin = Math.sin(theta),
      cos = Math.cos(theta);
    const ux = -Math.sin(yaw),
      uy = Math.cos(yaw);
    const radius = 0.05;
    const ramp = {
      ...road('ramp', 'ramp-30', 1, 2),
      xMeters: 1.75,
      headingRadians: yaw,
      verticalHeightMeters: 2 * Math.tan(theta),
    };
    const ball = {
      ...createRoboticsBall('ball', {
        xMeters: 2 + ux * (0.5 - radius * sin),
        yMeters: 2 + uy * (0.5 - radius * sin),
      }),
      baseHeightMeters: 1.5 * Math.tan(theta) + radius * (cos - 1),
      radiusMeters: radius,
      massKg: 0.1,
      restitution: 0,
      rollingResistanceCoefficient: 0,
      contactFrictionCoefficient: 0.5,
    };
    const sim = createSpatialPhysics({
      ...base,
      field: {
        ...base.field,
        widthMeters: 4,
        heightMeters: 4,
        obstacles: [ramp],
        balls: [ball],
        bodies: [],
      },
    });
    const acceleration = (5 * g * sin) / 7;
    let speed = 0,
      spin = 0;
    for (let i = 1; i <= 200; i++) {
      const p = sim.step(0, 0).balls[0]!;
      if (i < 80 || i % 40 !== 0) continue;
      const z = p.spatial!;
      const downhill =
        -(p.velocityXMetersPerSecond * ux + p.velocityYMetersPerSecond * uy) * cos -
        z.velocityZMetersPerSecond * sin;
      const omega = z.spin[0] * uy - z.spin[1] * ux;
      const u = (p.xMeters - 2) * ux + (p.yMeters - 2) * uy + 1;
      expect(Math.abs(z.centerZMeters * cos - u * sin - radius)).toBeLessThan(0.001);
      expect(Math.abs(downhill - radius * omega)).toBeLessThan(0.001);
      if (i > 80) {
        const interval = 40 * tick;
        expect(Math.abs((downhill - speed) / interval - acceleration)).toBeLessThan(
          acceleration * 0.05,
        );
        expect(Math.abs(((omega - spin) * radius) / interval - acceleration)).toBeLessThan(
          acceleration * 0.05,
        );
      }
      speed = downhill;
      spin = omega;
    }
  });
  // Radius 33 mm, height 115 mm. With enough friction the projection of
  // gravity leaves the circular support when tan(theta) > r / (h/2).
  it.each([28, 28.24, 29.52, 30.24])(
    'keeps or tips a half-kilogram can according to its support at %s degrees',
    (degrees) => {
      const theta = (degrees * Math.PI) / 180;
      const radius = 0.033,
        halfHeight = 0.0575;
      const sin = Math.sin(theta),
        cos = Math.cos(theta);
      const ramp = {
        ...road('can-deck', 'ramp-30', 0.6, 1),
        verticalHeightMeters: Math.tan(theta),
      };
      const item = {
        ...createRoboticsBody('can', 'cylinder', {
          xMeters: 0.6,
          yMeters: 1.35 - halfHeight * sin,
        }),
        kind: 'can' as const,
        radiusMeters: radius,
        heightMeters: 2 * halfHeight,
        tiltXRadians: theta,
        baseHeightMeters: 0.75 * Math.tan(theta) - radius * sin,
        massKg: 0.5,
        restitution: 0,
        slidingFrictionCoefficient: 1,
        contactFrictionCoefficient: 1,
      };
      const sim = createSpatialPhysics({
        ...base,
        field: { ...base.field, obstacles: [ramp], balls: [], bodies: [item] },
      });
      let minAlignment = 1,
        drift = 0;
      for (let i = 0; i < 400; i++) {
        const p = sim.step(0, 0).bodies[0]!;
        const [x, y, z, w] = p.spatial!.rotation;
        const alignment = (1 - 2 * (x * x + y * y)) * cos - 2 * (y * z - w * x) * sin;
        minAlignment = Math.min(minAlignment, alignment);
        drift = Math.max(drift, Math.hypot(p.xMeters - item.xMeters, p.yMeters - item.yMeters));
      }
      if (halfHeight * Math.tan(theta) < radius) {
        expect(minAlignment).toBeGreaterThan(0.999);
        expect(drift).toBeLessThan(0.001);
      } else {
        expect(minAlignment).toBeLessThan(0.1);
        expect(drift).toBeGreaterThan(0.05);
      }
    },
  );
});

describe.each(['user', 'round', 'ev3'] as const)('Studio chassis · %s', (model) => {
  const base = scene(model);
  it('pushes a ball into rolling motion only on powered contact', () => {
    const ball = {
      ...createRoboticsBall('ball', {
        xMeters: 0.6,
        yMeters: 0.25 + base.robot.bodyLengthMeters / 2 + 0.065,
      }),
      radiusMeters: 0.05,
      massKg: 0.1,
      restitution: 0.1,
      rollingResistanceCoefficient: 0.005,
      contactFrictionCoefficient: 0.45,
    };
    const run = (command: number) => {
      const sim = createSpatialPhysics({ ...base, field: { ...base.field, balls: [ball] } }, model);
      let peak = 0;
      for (let i = 0; i < 300; i++) {
        const sample = sim.step(command, command).balls[0]!;
        peak = Math.max(peak, Math.hypot(...sample.spatial!.spin));
      }
      const { balls, drive, pose } = sim.read();
      return {
        delta: balls[0]!.yMeters - ball.yMeters,
        peak,
        work: drive!.left.workJ + drive!.right.workJ,
        ahead: balls[0]!.yMeters - pose.yMeters,
      };
    };
    const passive = run(0);
    expect(Math.abs(passive.delta)).toBeLessThan(0.0001);
    expect(passive.peak).toBeLessThan(0.001);
    const pushed = run(0.28);
    expect(pushed.work).toBeGreaterThan(0);
    expect(pushed.delta).toBeGreaterThan(0.2);
    expect(pushed.peak).toBeGreaterThan(2);
    expect(pushed.ahead).toBeGreaterThan(ball.radiusMeters);
  });
  it('climbs, crosses both deck seams and descends onto the floor without teleporting', () => {
    const obstacles = [
      road('up', 'ramp-30', 0.5, 0.4),
      road('top', 'platform-30', 0.9, 0.45),
      { ...road('down', 'ramp-30', 1.35, 0.4), headingRadians: Math.PI },
    ];
    const sim = createSpatialPhysics({ ...base, field: { ...base.field, obstacles } }, model);
    let p = sim.step(0, 0);
    const start = p.chassis!.centerZMeters;
    let peak = 0,
      maxJump = 0,
      backtrack = 0;
    for (let i = 0; i < 1360 && p.pose.yMeters < 1.99; i++) {
      const next = sim.step(0.34, 0.34);
      const z = next.chassis!.centerZMeters;
      peak = Math.max(peak, z - start);
      maxJump = Math.max(maxJump, Math.abs(z - p.chassis!.centerZMeters));
      backtrack = Math.max(backtrack, p.pose.yMeters - next.pose.yMeters);
      p = next;
    }
    expect(p.pose.yMeters).toBeGreaterThan(1.95);
    expect(p.pose.xMeters).toBeCloseTo(0.6, 3);
    expect(peak).toBeCloseTo(0.028, 3);
    expect(maxJump).toBeLessThan(0.001);
    expect(backtrack).toBeLessThan(0.0001);
    expect(p.chassis!.centerZMeters).toBeCloseTo(start, 3);
  });
  it('limits sustained stall torque, does no shaft work at rest and cools after release', () => {
    const axle = createStudioAxle(model, {
      ...base,
      physics: { ...base.physics, maxWheelForceNewton: 10 },
    });
    const sample = (command: number) => {
      axle.force(command, 0, 10, tick);
      return axle.observe(0, tick);
    };
    const cold = sample(1);
    for (let i = 0; i < 5000; i++) sample(1);
    const hot = sample(1);
    expect(hot.stalled && hot.derated).toBe(true);
    expect(hot.torqueNm).toBeGreaterThan(0);
    expect(hot.torqueNm).toBeLessThan(cold.torqueNm);
    expect(hot.workJ).toBe(0);
    for (let i = 0; i < 10000; i++) sample(0);
    const released = sample(0);
    expect(released.heatRatio).toBeLessThan(hot.heatRatio);
    expect(released.stalled || released.derated).toBe(false);
    expect(sample(1).torqueNm).toBeCloseTo(cold.torqueNm, 8);
  });
});

it('keeps an EV3 payload on the floor when its centre misses the fork', () => {
  const base = scene('ev3');
  function raise(offset: number, approach = true) {
    const load = {
      ...createRoboticsBody('box', 'load', {
        xMeters: 0.6 + offset,
        yMeters: 0.25 + base.robot.bodyLengthMeters / 2 + 0.023,
      }),
      massKg: 0.04,
      kind: 'box' as const,
      widthMeters: 0.04,
      depthMeters: 0.04,
      heightMeters: 0.04,
    };
    const sim = createSpatialPhysics({ ...base, field: { ...base.field, bodies: [load] } }, 'ev3');
    sim.setLift(0);
    for (let i = 0; i < 100; i++) sim.step(0, 0);
    if (approach) for (let i = 0; i < 110; i++) sim.step(0.0176, 0.0176);
    sim.setLift(70);
    for (let i = 0; i < 200; i++) sim.step(0, 0);
    return sim.read();
  }
  const gap = raise(0, false);
  expect(gap.drive?.lift?.carried).toBeUndefined();
  expect(gap.bodies[0]!.elevationMeters).toBeLessThan(0.001);
  const aligned = raise(0),
    off = raise(0.1);
  expect(aligned.drive?.lift?.carried).toBe('load');
  expect(aligned.bodies[0]!.elevationMeters).toBeGreaterThan(0.03);
  expect(off.drive?.lift?.carried).toBeUndefined();
  expect(off.bodies[0]!.elevationMeters).toBeLessThan(0.001);
});
