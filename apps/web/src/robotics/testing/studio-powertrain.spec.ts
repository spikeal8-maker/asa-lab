// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import {
  createJointDrive,
  createRoboticsRuntime,
  createStudioAxle,
} from '@asa-lab/robotics/runtime';
import { studioRobotGeometry, parseStudioAssembly } from '@asa-lab/robotics/document';
import { driveAssembly, kitBalance, fittedDrive, worldForDrivePack } from '../studio-dynamics';
import {
  getManipulatorPose,
  createManipulatorConfig,
  getManipulatorDimensionsV21,
  MANIPULATOR_LIMITS,
} from '../studio-arm-model.js';
import { armTable } from '../studio-arm-contact';
import { createStudioRoboticsProject } from '@asa-lab/robotics/document';
import { toRoboticsWebProject } from '../robotics-project';
import { createRoboticsWorldState, createStudioEmptyField, setRoboticsPhysicsMode } from '../world';
import { assemblyItems } from '../studio-assembly-list';
import { acquireStudioFieldAssembly } from '../studio-field-assembly';

function scene(model: 'user' | 'round', count: number) {
  const drivePack = (model === 'round' ? 'n20-' : 'tt-') + 2 * count + 'wd';
  const settings = { parts: { drivePack } };
  const assembly = parseStudioAssembly(
    JSON.parse(
      JSON.stringify({ version: 1, selected: model, arms: {}, rovers: { [model]: settings } }),
    ),
  );
  const world = {
    ...setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial'),
    robot: studioRobotGeometry(assembly),
    initialPose: { xMeters: 0.3, yMeters: 0.5, headingRadians: 0 },
  };
  return { assembly, world, settings, drive: driveAssembly(assembly)! };
}
const frame = (t: number, left = 0, right = left) => ({
  atMicroseconds: t * 1000,
  leftRpm: left,
  rightRpm: right,
});
describe.each(['user', 'round'] as const)('%s driven kits', (model) => {
  it.each([2, 3])('resolves all %i axles, weight, static moments and skid steering', (count) => {
    const { world, drive, settings, assembly } = scene(model, count);
    const legacy = createStudioEmptyField();
    expect(worldForDrivePack(legacy, assembly).physicsProfile).toBe('rigid-body-3d-v1');
    expect(worldForDrivePack(legacy, { ...assembly, rovers: {} })).toBe(legacy);
    expect(drive.caster).toBeUndefined();
    expect(drive.elements.filter((e) => e.slot === 'motorLeft')).toHaveLength(count);
    expect(drive.mass).toBeCloseTo(
      drive.elements.reduce((m, p) => m + p.mass, 0),
      6,
    );
    const info = kitBalance(model, settings)!;
    expect(info.massKg).toBe(drive.mass);
    expect(info.margin).toBeGreaterThan(0);
    expect(assemblyItems(model, settings).find((i) => i.code.startsWith('motor-'))?.quantity).toBe(
      count * 2,
    );
    expect(assemblyItems(model, settings).some((i) => i.code.startsWith('caster-'))).toBe(false);
    const run = createRoboticsRuntime(world, model, drive);
    const still = run.advance(frame(450)).drive!;
    expect(still.axles).toHaveLength(count);
    let moment = 0;
    for (const { offsetMeters, left, right } of still.axles!) {
      expect(left.loadN!).toBeGreaterThan(0.25);
      expect(right.loadN!).toBeGreaterThan(0.25);
      moment += (left.loadN! + right.loadN!) * offsetMeters;
    }
    expect(still.left.loadN! + still.right.loadN!).toBeCloseTo(drive.mass * 9.81, 1);
    expect(moment).toBeCloseTo(drive.mass * 9.81 * drive.center.x, 2);
    run.advance(frame(455, 80));
    const moving = run.advance(frame(800, 80));
    expect(moving.pose.xMeters).toBeGreaterThan(0.33);
    expect(moving.pose.yMeters).toBeCloseTo(0.5, 3);
    const motors = moving.drive!.axles!.map((pair) => pair.left);
    expect(moving.drive!.left.turns).toBeCloseTo(
      motors.reduce((a, b) => a + b.turns, 0) / count,
      9,
    );
    expect(moving.drive!.left.workJ).toBeCloseTo(
      motors.reduce((a, b) => a + b.workJ, 0),
      9,
    );
    const turn = createRoboticsRuntime(world, model, drive);
    turn.advance(frame(0, -75, 75));
    expect(turn.advance(frame(550, -75, 75)).pose.headingRadians).toBeGreaterThan(0.3);
    const fit = fittedDrive(assembly, {
      ...world.robot,
      bodyLengthMeters: world.robot.bodyLengthMeters * 1.2,
    })!;
    expect(fit.axleOffsets![1]).toBeCloseTo(1.2 * drive.axleOffsets![1]!);
    expect(fit.elements.filter((e) => e.slot === 'wheelLeft')[1]!.x).toBeCloseTo(
      fit.axleOffsets![1]!,
    );
  });
  it('binds each of six visible wheel pivots to a separate shaft', async () => {
    const { assembly, world, drive } = scene(model, 3);
    const data = readFileSync('apps/web/src/robotics/assets/studio-constructor/geometry.bin.gz');
    vi.stubGlobal('fetch', async () => new Response(Uint8Array.from(data)));
    const lease = acquireStudioFieldAssembly(assembly);
    try {
      const built = await lease.ready;
      const sample = createRoboticsRuntime(world, model, drive).advance(frame(100, 90)).drive!
        .axles!;
      const values = sample.map((s, i) => ({
        ...s,
        left: { ...s.left, turns: i + 0.1 },
        right: { ...s.right, turns: i + 0.2 },
      }));
      built!.spin?.(0, 0, undefined, values);
      const hubs = built!.model.children.filter((c) => c.userData.slot?.startsWith('wheel'));
      expect(hubs).toHaveLength(6);
      expect(built!.model.children.some((c) => c.userData.slot === 'caster')).toBe(false);
      for (const hub of hubs) {
        const index = hub.userData.axle ?? 0;
        const d = hub.userData.slot === 'wheelLeft' ? 0.1 : 0.2;
        expect(hub.getObjectByName('spin')!.rotation.x).toBeCloseTo(-2 * Math.PI * (index + d));
        const original = hubs.find(
          (c) => !c.userData.axle && c.userData.slot === hub.userData.slot,
        )!;
        expect(original.position.z - hub.position.z).toBeCloseTo(drive.axleOffsets![index]!);
      }
    } finally {
      lease.release();
      vi.unstubAllGlobals();
    }
  });
});
it('rejects a mismatched motor kit at document import', () => {
  expect(() =>
    parseStudioAssembly({
      version: 1,
      selected: 'user',
      arms: {},
      rovers: { user: { parts: { drivePack: 'n20-6wd' } } },
    }),
  ).toThrow();
});
it.each(['user', 'round', 'ev3'] as const)(
  'limits %s torque after sustained stall and recovers at rest',
  (model) => {
    const { world } = scene('user', 2);
    const motor = createStudioAxle(model, {
      ...world,
      physics: { ...world.physics, maxWheelForceNewton: 30 },
    });
    const step = (speed: number) => {
      motor.force(speed, 0, 100, 0.005);
      return motor.observe(0, 0.005);
    };
    const cold = step(1);
    for (let i = 0; i < 2000; i++) step(1);
    const hot = step(1);
    expect(hot.stalled && hot.derated).toBe(true);
    expect(hot.torqueNm).toBeLessThan(cold.torqueNm);
    expect(hot.workJ).toBe(0);
    for (let i = 0; i < 12000; i++) step(0);
    expect(step(1).torqueNm).toBeCloseTo(cold.torqueNm, 6);
  },
);
it.each(['arm-parallel', 'arm-articulated', 'arm-articulated-long'] as const)(
  'solves every joint of %s with gravity, load inertia and limits',
  (id) => {
    const config = createManipulatorConfig(id);
    const motor = () =>
      createJointDrive({
        ...getManipulatorDimensionsV21(config),
        kind: config.kind,
        angles: config.angles,
        limits: MANIPULATOR_LIMITS,
      });
    const bare = motor()(config.angles, 'gripper', 0, 0);
    const loaded = motor()(config.angles, 'gripper', 0.15, 0);
    expect(loaded).toHaveLength(id === 'arm-parallel' ? 4 : 5);
    expect(loaded[0]!.gravityNm).toBe(0);
    expect(loaded.at(-1)!.gravityNm).toBe(0);
    expect(Math.abs(loaded[1]!.torqueNm)).toBeGreaterThan(Math.abs(bare[1]!.torqueNm));
    loaded.forEach((v, i) => expect(v.inertiaKgM2).toBeGreaterThan(bare[i]!.inertiaKgM2));
    const target = id === 'arm-parallel' ? [45, 25, 10, 70] : [45, 25, 55, 15, 70];
    const run = motor();
    let j = run(target, 'gripper', 0.1, 0.005);
    expect(j[0]!.degrees).toBeLessThan(1);
    expect(j[0]!.limited).toBe(true);
    for (let i = 0; i < 450; i++) {
      j = run(target, 'gripper', 0.1, 0.005);
      j.forEach((s, k) => {
        const [min, max] = MANIPULATOR_LIMITS[k]!;
        expect(s.degrees >= min && s.degrees <= max).toBe(true);
      });
    }
    expect(j.map((v) => v.degrees)).toEqual(target);
    const resisted = motor()(target, 'gripper', 0.1, 0.005, [-1.5]);
    expect(resisted[0]!.rate).toBeLessThan(0);
  },
);

it('returns a reaction to upstream joints when a pad hits a loose object', () => {
  const arm = { ...createManipulatorConfig('arm-parallel'), angles: [0, 56, 0, 0], gripper: 0.1 };
  const { tcp } = getManipulatorPose({ manipulator: arm });
  const base = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
  const cube = {
    kind: 'box' as const,
    id: 'pad-obstacle',
    xMeters: 0.6 - tcp.z,
    yMeters: 0.515,
    widthMeters: 0.04,
    depthMeters: 0.04,
    heightMeters: 0.05,
    massKg: 0.04,
    headingRadians: 0,
    contactFrictionCoefficient: 0.6,
    slidingFrictionCoefficient: 0.3,
    restitution: 0,
  };
  const world = {
    ...base,
    initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
    field: { ...base.field, bodies: [cube] },
  };
  const update = armTable({ ...toRoboticsWebProject(createStudioRoboticsProject()), world });
  const first = update(createRoboticsWorldState(world), arm, 5000);
  expect(first.grasp?.id).toBeUndefined();
  expect(first.jointReactionsNm?.some((torque) => Math.abs(torque) > 0.00001)).toBe(true);
  expect(first.jointReactionsNm).toHaveLength(4);
});

it.each(['user', 'round'] as const)(
  'uses the v29 motor pair offset on every %s axle and keeps ideal motors matched',
  (model) => {
    const { world, drive } = scene(model, 2);
    const run = (driveMode: 'ideal' | 'realistic', driveMismatch: number) => {
      const source = { ...world, physics: { ...world.physics, driveMode, driveMismatch } };
      const runtime = createRoboticsRuntime(source, model, drive);
      runtime.advance(frame(0, 86));
      return runtime.advance(frame(650, 86));
    };
    const balanced = run('realistic', 0),
      skew = run('realistic', 12),
      ideal = run('ideal', 12);
    expect(skew.haltReason).toBeNull();
    expect(skew.pose.headingRadians).toBeLessThan(balanced.pose.headingRadians - 0.02);
    for (const pair of skew.drive!.axles!)
      expect(pair.left.turns).toBeGreaterThan(pair.right.turns);
    for (const pair of ideal.drive!.axles!) {
      expect(pair.left.rpm).toBeCloseTo(86);
      expect(pair.right.rpm).toBeCloseTo(86);
      expect(pair.left.loadN).toBeGreaterThan(0);
    }
    expect(ideal.pose.xMeters).toBeGreaterThan(0.38);
    expect(run('ideal', 0).pose).toEqual(ideal.pose);
  },
);
