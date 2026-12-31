import { describe, expect, it } from 'vitest';
import { createStudioRoboticsProject, studioRobotGeometry } from '@asa-lab/robotics/document';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import { buildCatalogBall, buildCatalogBody, FIELD_CATALOG } from '../field-object-presets';
import { assemblyPoint } from '../studio-calibration';
import { driveAssembly, studioMotorSupply } from '../studio-dynamics';
import {
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  type RoboticsBall,
  type RoboticsBody,
  type SurfaceTuning,
} from '../world';

const blank = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
const centre = { xMeters: 0.6, yMeters: 0.85 };
const preset = (id: string) => FIELD_CATALOG.find((v) => v.id === id)!;
const ball = buildCatalogBall('ball', centre, preset('ball-football-5'));

function scene(
  item: RoboticsBall | RoboticsBody,
  grade: number,
  surfaceTuning: SurfaceTuning = {},
) {
  const assembly = {
    ...createStudioRoboticsProject(blank).studioAssembly!,
    selected: 'user' as const,
  };
  const drive = { ...driveAssembly(assembly)!, motorSupplyVolt: studioMotorSupply(assembly)! };
  const ramp = {
    id: 'incline',
    xMeters: 0.1,
    yMeters: 0.2,
    widthMeters: 1,
    heightMeters: 1,
    verticalHeightMeters: grade,
    appearance: { variantId: 'ramp-30', material: 'wood' as const, color: '#223344' },
  };
  const world = {
    ...blank,
    robot: studioRobotGeometry(assembly),
    initialPose: { xMeters: 0.6, yMeters: 0.3, headingRadians: Math.PI / 2 },

    field: {
      ...blank.field,
      surfaceTuning,
      surface: 'wood' as const,
      widthMeters: 5,
      heightMeters: 5,
      obstacles: grade ? [ramp] : [],
      bodies: 'kind' in item ? [item] : [],
      balls: 'kind' in item ? [] : [item],
    },
  };
  const sim = createSpatialPhysics(
    world,
    'user',
    grade > 0,
    drive,
    assemblyPoint(assembly, world.physics, 'wood', surfaceTuning),
  );
  return (ticks: number, speed = 0) => {
    for (let i = 0; i < ticks; i++) sim.step(speed, speed);
    return sim.read();
  };
}
// Horizontal velocity after 300 ms. Grade = tan(theta), k = I / (mR²).
const downhill = (grade: number, loss: number, k = 0) =>
  (0.3 * 9.81 * (grade - loss)) / ((1 + grade ** 2) * (1 + k));

describe('Rolling and sliding in spatial contact', () => {
  it.each(['ball-football-5', 'ball-basketball-7'])(
    'rolls %s away from an offset TT impact, then stops twisting',
    (id) => {
      const item = buildCatalogBall('ball', { xMeters: 0.68, yMeters: 0.65 }, preset(id));
      const advance = scene(item, 0);
      const pushed = advance(350, 0.4).balls[0]!;
      const rolling = advance(150).balls[0]!;
      expect(rolling.yMeters - pushed.yMeters).toBeGreaterThan(0.15);
      const [wx, wy] = rolling.spatial!.spin;
      expect(Math.hypot(wx, wy) * item.radiusMeters).toBeCloseTo(
        Math.hypot(rolling.velocityXMetersPerSecond, rolling.velocityYMetersPerSecond),
        3,
      );
      const stopped = advance(1150);
      expect(stopped.movingIn3D).toBe(false);
      expect(stopped.balls[0]!.spatial!.spin).toEqual([0, 0, 0]);
      expect(advance(40).balls).toEqual(stopped.balls);
    },
  );
  it('keeps accelerating on a shallow slope above rolling resistance', () => {
    const result = scene({ ...ball, rollingResistanceCoefficient: 0.012 }, 0.017)(400);
    expect(centre.yMeters - result.balls[0]!.yMeters).toBeCloseTo(0.0588, 2);
  });
  it('respects disabled spin resistance', () => {
    const advance = scene(
      { ...ball, xMeters: 0.68, yMeters: 0.65, spinResistanceCoefficient: 0 },
      0,
    );
    advance(350, 0.4);
    expect(Math.abs(advance(150).balls[0]!.spatial!.spin[2])).toBeGreaterThan(0.1);
  });
  it.each([0.4, 2 / 3])('uses rotational inertia k=%s and field rolling loss on a grade', (k) => {
    const state = scene({ ...ball, inertiaFactor: k, rollingResistanceCoefficient: 0.012 }, 0.1, {
      resistance: 2,
    })(60);
    expect(-state.balls[0]!.velocityYMetersPerSecond).toBeCloseTo(downhill(0.1, 0.024, k), 2);
  });
  it('does not apply a rolling brake to a frictionless sliding ball', () => {
    const state = scene(
      { ...ball, slidingFrictionCoefficient: 0, rollingResistanceCoefficient: 0.8 },
      0.1,
    )(60);
    expect(-state.balls[0]!.velocityYMetersPerSecond).toBeCloseTo(downhill(0.1, 0), 2);
    expect(Math.hypot(...state.balls[0]!.spatial!.spin)).toBeLessThan(0.001);
  });
  it.each([
    ['can-330-full', 0.5],
    ['can-330-empty', 0.85],
  ] as const)('rolls %s on its side without catching on facets', (id, k) => {
    const can = buildCatalogBody('can', 'can', centre, preset(id));
    const side = { ...can, tiltYRadians: Math.PI / 2, rollingResistanceCoefficient: 0.002 };
    const state = scene(side, 0.1)(60);
    expect(-state.bodies![0]!.velocityYMetersPerSecond).toBeCloseTo(downhill(0.1, 0.002, k), 2);
    const upright = scene({ ...can, tiltXRadians: Math.atan(0.1) }, 0.1)(60);
    expect(upright.bodies![0]!.yMeters).toBeCloseTo(centre.yMeters, 4);
  });
  it.each([1, 0.5])('uses the normal load with field grip %s for a sliding box', (surfaceGrip) => {
    const item = buildCatalogBody('box', 'box', centre, preset('cup-inverted'));
    const box = { ...item, tiltXRadians: Math.atan(0.6), slidingFrictionCoefficient: 0.4 };
    const state = scene(box, 0.6, { grip: surfaceGrip })(60);
    expect(-state.bodies![0]!.velocityYMetersPerSecond).toBeCloseTo(
      downhill(0.6, 0.4 * surfaceGrip),
      2,
    );
  });
});
