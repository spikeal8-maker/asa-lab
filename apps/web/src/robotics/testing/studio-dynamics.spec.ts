import { describe, it, expect } from 'vitest';
import {
  createStudioMotion,
  createStudioRoboticsProject,
  STUDIO_SONAR_DRIVE_EXAMPLE,
  studioRobotGeometry,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { createRoboticsRuntime, createSpatialPhysics } from '@asa-lab/robotics/runtime';
import {
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  measureRoboticsDistance,
  parseRoboticsWorldDocument,
  type RoboticsWorldState,
} from '../world';
import { driveAssembly, fittedDrive, projectDrive, rangeMount } from '../studio-dynamics';

import { createMechanicalSession, studioLineReading } from '../use-mechanical-playback';
import { parseRoboticsProject, toRoboticsWebProject } from '../robotics-project';

const scene = (selected: 'user' | 'round', x = 0, lift = 0) => {
  const assembly: StudioAssemblyDocument = {
    version: 1,
    selected,
    arms: {},
    rovers: { [selected]: { placements: { battery: { x }, sensor: { y: lift } } } },
  };
  const world = {
    ...setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial'),
    robot: studioRobotGeometry(assembly),
    initialPose: { xMeters: 0.3, yMeters: 0.5, headingRadians: 0 },
  };
  const drive = driveAssembly(assembly)!;
  return { world, drive, assembly };
};
const frame = (ms: number, rpm = 0) => ({ atMicroseconds: ms * 1000, leftRpm: rpm, rightRpm: rpm });

const rotation = (pitch: number, z: number): NonNullable<RoboticsWorldState['chassis']> => ({
  centerZMeters: z,
  rotation: [0, Math.sin(pitch / 2), 0, Math.cos(pitch / 2)],
  velocityZMetersPerSecond: 0,
  spin: [0, 0, 0],
});

describe('Constructor physics', () => {
  it.each(['user', 'round'] as const)(
    'balances %s on the actual supports without moving the start',
    (model) => {
      const loads = [-0.02, 0, 0.02].map((x) => {
        const { world, drive } = scene(model, x);
        expect(drive.mass).toBeCloseTo(model === 'user' ? 0.603972 : 0.511073, 5);
        expect(drive.elements.reduce((total, p) => total + p.mass, 0)).toBeCloseTo(drive.mass, 7);
        expect(drive.wheelInertia[0]).toBeGreaterThan(0);
        const run = createRoboticsRuntime(world, model, drive);
        expect(run.read().pose).toEqual(world.initialPose);
        const s = run.advance(frame(250));
        expect(s.haltReason).toBeNull();
        const { left, right } = s.drive!;
        const weight = drive.mass * 9.81;
        // Static moment balance around the axle and the chassis centre line.
        expect(left.loadN! + right.loadN!).toBeCloseTo(
          weight * (1 - drive.center.x / drive.caster!.x),
          1,
        );
        expect(((left.loadN! - right.loadN!) * world.robot.wheelTrackMeters) / 2).toBeCloseTo(
          weight * drive.center.y,
          3,
        );
        return right.loadN!;
      });
      expect(loads[0]).toBeLessThan(loads[1]!);
      expect(loads[2]).toBeGreaterThan(loads[1]!);
    },
  );
  it('honours a scale reading through save, load and acceleration, including an explicit 500 g', () => {
    const { world, drive } = scene('user');
    function run(kg: number, source?: 'assembly' | 'manual') {
      const parsed = parseRoboticsWorldDocument(
        JSON.parse(
          JSON.stringify({
            ...world,
            physics: { ...world.physics, robotMassKg: kg, massSource: source },
          }),
        ),
      );
      if (!parsed.ok) throw Error(parsed.message);
      const runtime = createRoboticsRuntime(parsed.world, 'user', drive);
      const still = runtime.advance(frame(250));
      // Compression pitches the chassis. Project the weight and caster
      // along gravity onto the plane through the two tread sphere centres.
      const [x, y, z, w] = still.chassis!.rotation;
      const slope = (2 * (x * z - y * w)) / (1 - 2 * (x * x + y * y));
      const radius = Math.min(world.robot.wheelWidthMeters / 2, world.robot.wheelRadiusMeters);
      const caster = drive.caster!;
      const lever = caster.x - (caster.z + caster.radius - radius) * slope;
      const axleShare = 1 - (drive.center.x - (drive.center.z - radius) * slope) / lever;
      const load = (still.drive!.left.loadN! + still.drive!.right.loadN!) / axleShare;
      runtime.advance(frame(250, 120));
      return { load, x: runtime.advance(frame(400, 120)).pose.xMeters };
    }
    const measured = run(0.5, 'manual'),
      automatic = run(0.5),
      heavy = run(1.2);
    expect(automatic).toEqual(run(1.2, 'assembly'));
    expect(automatic.load / measured.load).toBeCloseTo(drive.mass / 0.5, 3);
    expect(heavy.load / measured.load).toBeCloseTo(2.4, 3);
    expect(heavy.x).toBeLessThan(automatic.x);
    expect(automatic.x).toBeLessThan(measured.x);
    expect(
      parseRoboticsWorldDocument({ ...world, physics: { ...world.physics, massSource: 'bad' } }).ok,
    ).toBe(false);
  });
  it('clears a low wall only after raising the sensor, and detects the road when pitched', () => {
    const { world, drive } = scene('user');
    const high = scene('user', 0, 0.02).drive;
    const wall = {
      id: 'low',
      xMeters: 0.65,
      yMeters: 0.3,
      widthMeters: 0.04,
      heightMeters: 0.4,
      verticalHeightMeters: 0.108,
    };
    const obstacle = { ...world, field: { ...world.field, obstacles: [wall] } };
    const read = (h?: number, chassis?: RoboticsWorldState['chassis']) =>
      measureRoboticsDistance(obstacle, world.initialPose, undefined, undefined, h, chassis);
    expect(high.rangeHeight! - drive.rangeHeight!).toBeCloseTo(0.02, 6);
    expect(read(drive.rangeHeight).hit?.xMeters).toBeCloseTo(0.65, 6);
    expect(read(high.rangeHeight).hit?.xMeters).toBeCloseTo(world.field.widthMeters, 6);
    const down = read(high.rangeHeight, rotation(Math.PI / 6, 0.041));
    expect(down.hit!.xMeters).toBeLessThan(0.65);
    expect(down.origin?.zMeters).toBeGreaterThan(0.04);
    expect(down.hit?.zMeters).toBeCloseTo(0, 6);
    expect(read(high.rangeHeight, rotation(-Math.PI / 2, 0.13)).status).toBe('no-echo');
  });
  it.each(['round', 'user', 'ev3'] as const)(
    'stops reading paint when %s is airborne or inverted',
    (selected) => {
      const { world, assembly } = scene(selected === 'ev3' ? 'user' : selected);
      const read = (pitch: number, z: number) =>
        studioLineReading(
          { ...assembly, selected },
          world.initialPose,
          world.field,
          0,
          rotation(pitch, z),
        );
      expect(
        read(0, selected === 'ev3' ? 0.035 : world.robot.wheelRadiusMeters * 1.25)?.kind,
      ).not.toBe('outside');
      expect(read(0, 0.18)?.kind).toBe('outside');
      expect(read(Math.PI, 0.05)?.kind).toBe('outside');
    },
  );
  it('uses the saved N20 assembly in actual program playback at different display rates', () => {
    const load = (x: number, step: number) => {
      const { world, assembly } = scene('round', x);
      const project = toRoboticsWebProject(createStudioRoboticsProject(world));
      const saved = parseRoboticsProject(
        JSON.parse(
          JSON.stringify({
            ...project,
            world,
            studioAssembly: assembly,
            studioDrive: { active: true, source: STUDIO_SONAR_DRIVE_EXAMPLE },
          }),
        ),
      );
      if (!saved.ok) throw Error(saved.message);
      const play = createMechanicalSession(saved.project);
      for (let t = 0; t < 250000; t += step) play(t);
      const state = play(250000).state;
      expect(state.haltReason).toBeNull();
      return state;
    };
    const left = load(-0.02, 250000);
    expect(load(-0.02, 13647)).toEqual(left);
    expect(left.drive!.right.loadN).toBeLessThan(load(0.02, 250000).drive!.right.loadN!);
  });
  it.each(['balanced', 'precise'] as const)(
    'reverses the N20 straight-run drift only with mass asymmetry (%s)',
    (accuracy) => {
      const { world, drive } = scene('round');
      const offset = drive.center.y;
      expect(offset).toBeCloseTo(0.000305, 6);
      // Reproduce the saved account program with just the lateral centre of
      // mass changed. The wheel geometry, inputs and terrain remain identical.
      function displacement(y: number, headingRadians: number) {
        const start = { ...world.initialPose, headingRadians };
        const runtime = createRoboticsRuntime(
          { ...world, initialPose: start, physics: { ...world.physics, accuracy } },
          'round',
          { ...drive, center: { ...drive.center, y } },
        );
        const program = createStudioMotion(
          { active: true, source: 'motors.wheels(40,40)\nwait(0.7)\nmotors.stop()' },
          'round',
        );
        for (let ms = 0; ms <= 1200; ms += 5) {
          const event = program.step(ms === 0 ? 0 : 0.005, 100);
          const state = runtime.advance({
            atMicroseconds: ms * 1000,
            leftRpm: event.leftRpm,
            rightRpm: event.rightRpm,
          });
          if (state.haltReason) throw Error(state.haltReason);
          if (
            !event.finished ||
            Math.max(Math.abs(state.drive!.left.rpm), Math.abs(state.drive!.right.rpm)) > 0.1
          )
            continue;
          const dx = state.pose.xMeters - start.xMeters,
            dy = state.pose.yMeters - start.yMeters;
          expect(dx * Math.cos(headingRadians) + dy * Math.sin(headingRadians)).toBeGreaterThan(
            0.085,
          );
          return dy * Math.cos(headingRadians) - dx * Math.sin(headingRadians);
        }
        throw Error('N20 did not stop');
      }
      const original = displacement(offset, 0);
      // The contact patch now deforms during load transfer. Confirm the
      // sub-millimetre drift independently at both solver step sizes.
      expect(original).toBeCloseTo(accuracy === 'balanced' ? 0.00003064 : 0.00003244, 6);
      expect(displacement(offset, Math.PI / 2)).toBeCloseTo(original, 8);
      expect(displacement(-offset, 0)).toBeCloseTo(-original, 8);
      expect(displacement(0, 0)).toBeCloseTo(0, 8);
    },
  );
  it('detaches when the tool leaves a trapped payload and cannot pull it from afar', () => {
    const { world } = scene('user');
    const box = {
      id: 'cargo',
      kind: 'box' as const,
      widthMeters: 0.04,
      depthMeters: 0.04,
      heightMeters: 0.04,
      massKg: 0.1,
      xMeters: 0.7,
      yMeters: 0.5,
      headingRadians: 0,
      contactFrictionCoefficient: 0.6,
      slidingFrictionCoefficient: 0.4,
      restitution: 0,
    };
    const arm = createSpatialPhysics(
      { ...world, field: { ...world.field, bodies: [box] } },
      undefined,
      true,
    );
    const grip = {
      id: box.id,
      x: 0.7,
      y: 0.5,
      z: 0.02,
      angle: 0,
      force: 1.5,
      contact: { x: 0.7, y: 0.5, z: 0.04, axis: 0, span: 0.04, cup: true },
    };
    arm.step(0, 0, grip);
    expect(arm.releaseIfSeparated()).toBe(false);
    arm.step(0, 0, { ...grip, z: 0.05 });
    expect(arm.releaseIfSeparated()).toBe(true);
    for (let i = 0; i < 80; i++) arm.step(0, 0);
    expect(arm.read().bodies![0]!.spatial!.centerZMeters).toBeCloseTo(0.02, 3);
    expect(arm.releaseIfSeparated()).toBe(false);
  });
  it('keeps Arduino calibration local to its own assembly instance', () => {
    const { world, assembly, drive } = scene('user');
    const robot = {
      ...world.robot,
      wheelRadiusMeters: 0.04,
      wheelTrackMeters: 0.16,
      sensorForwardMeters: 0.11,
    };
    const other = projectDrive({ studioAssembly: assembly, world: { ...world, robot } })!;
    expect(other.elements.find((p) => p.slot === 'sensor')!.x).toBeCloseTo(0.0975, 6);
    expect(other.elements.find((p) => p.slot === 'wheelLeft')!.y).toBeCloseTo(0.08);
    expect(other.rangeHeight).toBeCloseTo(
      ((drive.rangeHeight! - 0.017) * 0.04) / world.robot.wheelRadiusMeters + 0.017,
      6,
    );
    expect(other.wheelInertia[0]).toBeGreaterThan(drive.wheelInertia[0]);
    expect(projectDrive({ studioAssembly: assembly, world })).toBe(drive);
    expect(projectDrive({ world })).toBeUndefined();
  });
  it.each([
    ['user', 'sensor-hcsr04', 0.017],
    ['user', 'sensor-ping3', 0.0176],
    ['round', 'sensor-hcsr04', -0.017],
    ['round', 'sensor-ping3', -0.0176],
  ] as const)('aligns the calibrated %s beam with the %s barrels', (selected, sensor, offset) => {
    const assembly: StudioAssemblyDocument = {
      version: 1,
      selected,
      arms: {},
      rovers: { [selected]: { parts: { sensor } } },
    };
    const nominal = studioRobotGeometry(assembly);
    const robot = { ...nominal, wheelRadiusMeters: nominal.wheelRadiusMeters * 1.2 };
    const fitted = fittedDrive(assembly, robot)!;
    const mount = driveAssembly(assembly)!.rangeHeight! - offset;
    const barrels = fitted.elements
      .find((e) => e.slot === 'sensor')!
      .contacts!.filter((c) => c.surface === 'barrel');
    const world = { ...setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial'), robot };
    const beam = measureRoboticsDistance(
      world,
      world.initialPose,
      undefined,
      undefined,
      rangeMount(assembly, fitted),
    );
    expect(beam.origin?.zMeters).toBeCloseTo(mount * 1.2 + offset, 8);
    expect(barrels).toHaveLength(2);
    for (const barrel of barrels) expect(beam.origin?.zMeters).toBeCloseTo(barrel.z, 8);
  });
  it('tips toward the unsupported tyre when the deck ends', () => {
    const { world, drive } = scene('user');
    const road = {
      id: 'road',
      xMeters: 0.03,
      yMeters: 0.49,
      widthMeters: 0.6,
      heightMeters: 0.16,
      verticalHeightMeters: 0.055,
      appearance: { variantId: 'platform-30', material: 'wood' as const, color: '#223344' },
    };
    const run = createRoboticsRuntime(
      { ...world, field: { ...world.field, obstacles: [road] } },
      'user',
      drive,
    );
    const state = run.advance(frame(90));
    expect(state.drive!.right.loadN).toBe(0);
    expect(state.drive!.right.tractionN).toBe(0);
    expect(state.chassis!.rotation[0]).toBeGreaterThan(0.01);
  });
});
