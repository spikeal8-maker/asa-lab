import { describe, expect, it } from 'vitest';
import { createMechanicalSession } from '../use-mechanical-playback';
import { toRoboticsWebProject } from '../robotics-project';
import {
  createStudioRoboticsProject,
  studioRobotGeometry,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import {
  createSpatialPhysics,
  createStudioAxle,
  type DriveAssembly,
} from '@asa-lab/robotics/runtime';
import { driveAssembly, studioMotorSupply } from '../studio-dynamics';
import {
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  type RoboticsPhysicsParameters,
} from '../world';

type Model = 'user' | 'round' | 'ev3';
const uphill = Math.PI / 2;
const start = 0.7;
const field = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
function incline(
  grade: number,
  selected: Model = 'user',
  headingRadians = uphill,
  physics: Partial<RoboticsPhysicsParameters> = {},
  pack?: string,
  fromFloor = false,
) {
  const assembly: StudioAssemblyDocument = {
    version: 1,
    selected,
    arms: {},
    ...(pack ? { rovers: { [selected]: { parts: { drivePack: pack } } } } : {}),
  };
  const drive = driveAssembly(assembly);
  const build = drive ? { ...drive, motorSupplyVolt: studioMotorSupply(assembly)! } : undefined;
  const ramp = {
    id: 'incline',
    xMeters: 0.1,
    yMeters: fromFloor ? 0.4 : 0.2,
    widthMeters: 1,
    heightMeters: 1,
    verticalHeightMeters: grade,
    appearance: { variantId: 'ramp-30', material: 'wood' as const, color: '#223344' },
  };
  const world = {
    ...field,
    initialPose: { xMeters: 0.6, yMeters: fromFloor ? 0.24 : start, headingRadians },
    robot: studioRobotGeometry(assembly),
    field: { ...field.field, obstacles: grade ? [ramp] : [] },
    physics: { ...field.physics, ...physics },
  };
  const sim = createSpatialPhysics(world, selected, false, build);
  function advance(ticks: number, speed = 0) {
    for (let i = 0; i < ticks; i++) sim.step(speed, speed);
    return sim.read();
  }
  return { advance, build, world, weight: (build?.mass ?? world.physics.robotMassKg) * 9.81 };
}

describe('Tyres on a grade', () => {
  it.each(['coast', 'brake'] as const)(
    'loads the tyres for an immediate stop on an incline (%s)',
    (stopMode) => {
      const { world } = incline(0.1, 'user', uphill, { stopMode });
      const session = createMechanicalSession({
        ...toRoboticsWebProject(createStudioRoboticsProject()),
        studioAssembly: { version: 1, selected: 'user', arms: {} },
        world,
        studioDrive: { active: true, mode: 'python', source: 'stop()' },
      });
      expect(session(0).finished).toBe(false);
      const result = session(500_000);
      expect(result.finished).toBe(stopMode === 'brake');
      if (stopMode === 'coast') expect(result.state.pose.yMeters).toBeLessThan(start - 0.07);
      else expect(Math.abs(result.state.pose.yMeters - start)).toBeLessThan(0.0002);
    },
  );
  it.each(['user', 'round', 'ev3'] as const)(
    'holds %s at rest, drives uphill and arrests rollback',
    (model) => {
      const { advance, weight } = incline(0.1, model);
      const still = advance(100);
      expect(Math.abs(still.pose.yMeters - start)).toBeLessThan(0.0002);
      const { left, right } = still.drive!;
      expect(left.forceN! + right.forceN!).toBeCloseTo((weight * 0.1) / Math.hypot(1, 0.1), 3);
      expect(Math.abs(left.powerW)).toBeLessThan(0.00001);
      expect(left.stalled).toBe(false);
      const moving = advance(180, 0.27);
      expect(moving.pose.yMeters).toBeGreaterThan(start + 0.1);
      expect(moving.drive!.left.rpm).toBeGreaterThan(35);
      const stop = advance(200);
      expect(advance(80).pose.yMeters).toBeCloseTo(stop.pose.yMeters, 5);
      expect(Math.abs(stop.drive!.left.rpm)).toBeLessThan(0.01);
      expect(advance(80, -0.27).pose.yMeters).toBeLessThan(stop.pose.yMeters - 0.03);
    },
  );
  it.each([
    ['user', undefined],
    ['user', 'tt-4wd'],
    ['round', 'n20-6wd'],
  ] as const)(
    'drives %s %s onto the ramp from level ground and holds after coasting',
    (model, pack) => {
      const { advance } = incline(0.125, model, uphill, {}, pack, true);
      const flat = advance(0);
      expect(flat.chassis!.rotation.slice(0, 2)).toEqual([0, 0]);
      const moving = advance(440, 0.32);
      expect(moving.chassis!.centerZMeters - flat.chassis!.centerZMeters).toBeGreaterThan(0.03);
      let farthest = moving.pose.yMeters;
      for (let i = 0; i < 80; i++) farthest = Math.max(farthest, advance(1).pose.yMeters);
      const parked = advance(150);
      expect(farthest - moving.pose.yMeters).toBeGreaterThan(0.008);
      expect(Math.abs(parked.pose.yMeters - farthest)).toBeLessThan(0.0004);
      expect(parked.drive!.left.rpm).toBeCloseTo(0, 2);
    },
  );
  it('spins the drive wheels and rolls back on a slippery ramp even with the drive still on', () => {
    const { advance } = incline(
      0.125,
      'user',
      uphill,
      { tireFrictionCoefficient: 0.08 },
      undefined,
      true,
    );
    const above = advance(250, 0.32);
    expect(above.pose.yMeters).toBeGreaterThan(0.45);
    expect(above.drive!.left.slipping).toBe(true);
    const below = advance(190, 0.32);
    expect(below.pose.yMeters).toBeLessThan(0.4);
    expect(below.drive!.left.rpm).toBeGreaterThan(60);
  });
  it('holds in the dead zone, then releases the brake on a live command', () => {
    const { advance } = incline(0.1);
    const idle = advance(100, 0.04);
    expect(idle.pose.yMeters).toBeCloseTo(start, 3);
    expect(advance(120, 0.3).pose.yMeters).toBeGreaterThan(start + 0.05);
    const returned = advance(200, 0.04);
    expect(advance(80, 0.04).pose.yMeters).toBeCloseTo(returned.pose.yMeters, 5);
  });
  it.each(['balanced', 'precise'] as const)(
    'settles a stiff calibrated rotor without alternating torque (%s)',
    (accuracy) => {
      const { advance } = incline(0.1, 'user', uphill, {
        accuracy,
        motors: { user: { freeRpm: 20, stallMilliNm: 1500 } },
      });
      const still = advance(200);
      expect(Math.abs(still.pose.yMeters - start)).toBeLessThan(0.0002);
      expect(Math.abs(still.drive!.left.rpm)).toBeLessThan(0.02);
      const moving = advance(160, 0.2);
      expect(moving.pose.yMeters).toBeGreaterThan(start + 0.009);
      for (let i = 0; i < 20; i++)
        expect(advance(1, 0.2).drive!.left.rpm).toBeCloseTo(moving.drive!.left.rpm, 2);
    },
  );
  it('distinguishes locked-wheel sliding from back-driving an overloaded shaft', () => {
    const ice = incline(0.1, 'user', uphill, { tireFrictionCoefficient: 0.05 }).advance(100);
    const locked = ice.drive!.left;
    expect(ice.pose.yMeters).toBeLessThan(start - 0.06);
    expect(locked.slipping).toBe(true);
    expect(locked.forceN).toBeCloseTo(locked.tractionN!, 6);
    expect(locked.slipMetersPerSecond).toBeGreaterThan(0.2);
    expect(Math.abs(locked.rpm)).toBeLessThan(0.01);
    const weak = incline(0.1, 'user', uphill, {
      motors: { user: { freeRpm: 200, stallMilliNm: 5 } },
    }).advance(100);
    expect(weak.pose.yMeters).toBeLessThan(start - 0.01);
    expect(weak.drive!.left.torqueNm).toBeCloseTo(0.005, 6);
    expect(weak.drive!.left.rpm).toBeLessThan(-5);
    expect(weak.drive!.left.slipping).toBe(false);
    expect(weak.drive!.left.slipMetersPerSecond).toBeCloseTo(0, 6);
  });
  it('balances the cross-slope force, then exhausts the combined friction circle', () => {
    const { advance, weight } = incline(0.1, 'user', 0);
    const rest = advance(100);
    expect(rest.pose.yMeters).toBeCloseTo(start, 3);
    const { left, right } = rest.drive!;
    expect(left.lateralForceN! + right.lateralForceN!).toBeCloseTo(
      (weight * 0.1) / Math.hypot(1, 0.1),
      3,
    );
    expect(left.loadN!).toBeLessThan(right.loadN!);
    expect(left.lateralSliding).toBe(false);
    const slip = incline(0.1, 'user', 0, { tireFrictionCoefficient: 0.05 }).advance(100);
    expect(slip.pose.yMeters).toBeLessThan(start - 0.06);
    for (const wheel of [slip.drive!.left, slip.drive!.right]) {
      expect(wheel.lateralSliding).toBe(true);
      expect(Math.hypot(wheel.lateralForceN!, wheel.forceN!)).toBeCloseTo(wheel.tractionN!, 6);
    }
  });
  it('compresses the 2WD tread in proportion to supported weight', () => {
    const loaded = (robotMassKg: number) =>
      incline(0, 'user', uphill, { massSource: 'manual', robotMassKg }).advance(100);
    const light = loaded(0.5),
      heavy = loaded(1.5);
    for (const s of [light, heavy]) {
      const wheel = s.drive!.left;
      expect(wheel.compressionMeters! * 18000).toBeCloseTo(wheel.loadN!, 2);
    }
    expect(heavy.drive!.left.compressionMeters!).toBeGreaterThan(
      2.9 * light.drive!.left.compressionMeters!,
    );
    expect(light.chassis!.centerZMeters - heavy.chassis!.centerZMeters).toBeCloseTo(0.00021, 5);
  });
  it('keeps lateral grip on the downhill shoulders of a narrow deck', () => {
    const grade = 0.1;
    const { world, build } = incline(grade, 'user', 0, {}, 'tt-4wd');
    // Both tyre centres initially overhang the ramp by 36% of their width.
    const heightMeters = world.robot.wheelTrackMeters - world.robot.wheelWidthMeters * 0.72;
    const ramp = {
      ...world.field.obstacles[0]!,
      heightMeters,
      yMeters: start - heightMeters / 2,
      verticalHeightMeters: heightMeters * grade,
    };
    const sim = createSpatialPhysics(
      { ...world, field: { ...world.field, obstacles: [ramp] } },
      'user',
      false,
      build,
    );
    for (let i = 0; i < 200; i++) sim.step(0, 0);
    const rest = sim.read();
    expect(Math.abs(rest.pose.yMeters - start)).toBeLessThan(world.robot.wheelWidthMeters / 2);
    for (const { right } of rest.drive!.axles!) {
      expect(right.contact).toBe(true);
      expect(right.compressionMeters).toBe(0);
      expect(right.lateralForceN!).toBeGreaterThan(0.1);
      expect(Math.abs(right.lateralForceN!)).toBeLessThanOrEqual(right.tractionN!);
    }
    for (let i = 0; i < 200; i++) sim.step(0, 0);
    expect(sim.read().pose.yMeters).toBeCloseTo(rest.pose.yMeters, 6);
  });
  it.each(['tt-4wd', 'tt-6wd'])('shares the normal and downhill reactions on %s', (pack) => {
    const { advance, weight } = incline(0.1, 'user', uphill, {}, pack);
    const { left, right, axles } = advance(100).drive!;
    const normal = weight / Math.hypot(1, 0.1);
    expect(left.loadN! + right.loadN!).toBeCloseTo(normal, 2);
    expect(left.forceN! + right.forceN!).toBeCloseTo(normal * 0.1, 2);
    expect(
      axles!.every((a) => a.left.compressionMeters! > 0 && a.right.compressionMeters! > 0),
    ).toBe(true);
    expect(left.compressionMeters).toBe(Math.max(...axles!.map((a) => a.left.compressionMeters!)));
  });
  it('unloads the uphill tyres and overturns when a high payload shifts the weight past the shoulder', () => {
    const grade = 0.7;
    const { world, build } = incline(grade, 'user', 0, { tireFrictionCoefficient: 1 }, 'tt-4wd');
    const base = build!;
    const edge = (world.robot.wheelTrackMeters + world.robot.wheelWidthMeters) / 2;
    function trial(z: number) {
      const cargo = {
        ...base.center,
        z,
        mass: 0.8,
        slot: 'payload',
        length: 0.05,
        width: 0.05,
        height: 0.05,
        yaw: 0,
        surface: 'box' as const,
      };
      const mass = base.mass + cargo.mass;
      const center = {
        ...base.center,
        z: (base.center.z * base.mass + cargo.z * cargo.mass) / mass,
      };
      const loaded: DriveAssembly = { ...base, mass, center, elements: [...base.elements, cargo] };
      const sim = createSpatialPhysics(world, 'user', false, loaded);
      let minimum = 1,
        lifted = false;
      for (let i = 0; i < 160; i++) {
        const state = sim.step(0, 0);
        const [x, y] = state.chassis!.rotation;
        const up = 1 - 2 * (x * x + y * y);
        const { left, right } = state.drive!;
        if (!left.contact && right.contact && up > 0) lifted = true;
        if (up < 0) {
          expect(left.tractionN! + right.tractionN!).toBe(0);
          expect(left.compressionMeters! + right.compressionMeters!).toBe(0);
        }
        minimum = Math.min(minimum, up);
      }
      return { minimum, lifted, projection: center.z * grade - center.y };
    }
    const low = trial(0.09),
      high = trial(0.22);
    expect(low.projection).toBeLessThan(edge);
    expect(low.minimum).toBeGreaterThan(0.8);
    expect(high.projection).toBeGreaterThan(edge);
    expect(high.lifted).toBe(true);
    expect(high.minimum).toBeLessThan(-0.2);
  });
});

describe('Open motor bridge', () => {
  it.each(['user', 'round', 'ev3'] as const)(
    'rolls %s downhill with no motor work and no tyre slip',
    (model) => {
      const { advance } = incline(0.1, model, uphill, { stopMode: 'coast' });
      const downhill = advance(100);
      const wheel = downhill.drive!.left;
      expect(start - downhill.pose.yMeters).toBeGreaterThan(0.08);
      expect(start - downhill.pose.yMeters).toBeLessThan(0.09);
      expect(wheel.rpm).toBeLessThan(-80);
      expect(wheel).toMatchObject({ slipping: false, torqueNm: 0, workJ: 0, brakingJ: 0 });
      expect(Math.abs(wheel.powerW)).toBe(0);
      expect(wheel.forceN).toBeGreaterThan(0);
      expect(wheel.rollingLossJ).toBeGreaterThan(0);
      expect(wheel.gearLossJ).toBeGreaterThan(0);
      expect(wheel.slipMetersPerSecond).toBeCloseTo(0, 6);
    },
  );
  it('slides without spinning or rolling loss when the ground cannot transmit torque', () => {
    const state = incline(0.1, 'user', uphill, {
      stopMode: 'coast',
      tireFrictionCoefficient: 0,
    }).advance(100);
    expect(start - state.pose.yMeters).toBeGreaterThan(0.12);
    expect(state.drive!.left).toMatchObject({ slipping: true, rpm: 0, forceN: 0, rollingLossJ: 0 });
  });
  it('dissipates chassis and wheel kinetic energy before stopping on level ground', () => {
    const { advance, build, world } = incline(0, 'user', uphill, { stopMode: 'coast' });
    const active = advance(100, 0.25);
    const v = active.robotVelocity;
    const bodyEnergy =
      (build!.mass * (v.velocityXMetersPerSecond ** 2 + v.velocityYMetersPerSecond ** 2)) / 2;
    let wheelEnergy = 0,
      loss = 0;
    expect(advance(100).pose.yMeters - active.pose.yMeters).toBeGreaterThan(0.06);
    const rest = advance(500);
    for (const [i, side] of (['left', 'right'] as const).entries()) {
      const before = active.drive![side],
        after = rest.drive![side];
      const inertia = build!.wheelInertia[i]! + 0.025 * world.robot.wheelRadiusMeters ** 2;
      wheelEnergy += (inertia * ((before.rpm * Math.PI) / 30) ** 2) / 2;
      loss += after.rollingLossJ! - before.rollingLossJ! + after.gearLossJ!;
      expect(after.brakingJ).toBe(before.brakingJ);
      expect(after.workJ).toBe(before.workJ);
      expect(Math.abs(after.rpm)).toBeLessThan(0.02);
    }
    // The small remainder is dissipated by chassis damping in the solver.
    expect(loss / (bodyEnergy + wheelEnergy)).toBeGreaterThan(0.97);
    expect(loss).toBeLessThanOrEqual(bodyEnergy + wheelEnergy);
    expect(advance(100).pose.yMeters).toBeCloseTo(rest.pose.yMeters, 4);
  });
  it('spins down an airborne rotor through gear drag alone', () => {
    const { world } = incline(0, 'user', uphill, { stopMode: 'coast' });
    const axle = createStudioAxle('user', world, undefined, 1, 7.4);
    function step(speed: number) {
      expect(axle.force(speed, 0, 0, 0.005, 0)).toBe(0);
      return axle.observe(0, 0.005);
    }
    for (let i = 0; i < 100; i++) step(0.25);
    const before = step(0.25);
    for (let i = 0; i < 199; i++) step(0);
    const after = step(0);
    expect(after.rpm).toBeCloseTo(before.rpm / Math.E, 6);
    expect(after.torqueNm).toBe(0);
    expect(after.gearLossJ).toBeGreaterThan(0);
    expect(after.rollingLossJ).toBe(0);
  });
  it.each(['ideal', 'Arduino'])('leaves the %s path independent of stop mode', (kind) => {
    function sample(stopMode: 'brake' | 'coast') {
      const { world } = incline(0, 'user', uphill, {
        stopMode,
        driveMode: kind === 'ideal' ? 'ideal' : 'realistic',
      });
      const axle = createStudioAxle(
        'user',
        world,
        undefined,
        1,
        kind === 'ideal' ? 7.4 : undefined,
      );
      axle.force(0, 0.15, 1, 0.005);
      return axle.observe(0.15, 0.005);
    }
    expect(sample('coast')).toEqual(sample('brake'));
  });
});
