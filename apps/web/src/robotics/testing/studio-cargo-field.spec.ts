import { describe, expect, it } from 'vitest';
import {
  createStudioRoboticsProject,
  generateStudioSimple,
  studioRobotGeometry,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import { movableCount } from '@asa-lab/robotics/world-document';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import { driveAssembly } from '../studio-dynamics';
import { toRoboticsWebProject, parseRoboticsProject } from '../robotics-project';
import {
  parseRoboticsWorldDocument,
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  worldForSavedField,
} from '../world';
import { cargoTerminal } from '../studio-cargo-field';
import { openStudioTask } from '../studio-lessons';
import { createMechanicalSession } from '../use-mechanical-playback';

function lesson() {
  const { id, scene } = cargoTerminal();
  const initial = toRoboticsWebProject(createStudioRoboticsProject());
  const loaded = openStudioTask(
    {
      ...initial,
      studioDrive: { active: true, mode: 'python', source: 'drive(20)', cppSource: 'drive(25);' },
    },
    id,
    scene,
  );
  if (!loaded.ok) throw Error(loaded.message);
  const restored = parseRoboticsProject(JSON.parse(JSON.stringify(loaded.project)));
  if (!restored.ok) throw Error(restored.message);
  return restored.project;
}
describe('Freight terminal in the Studio library', () => {
  it('opens the same two-level field on a previous planar project, without replacing the chassis', () => {
    const { scene } = cargoTerminal();
    const old = setRoboticsPhysicsMode(createStudioEmptyField(), 'dynamic');
    const decoded = parseRoboticsWorldDocument({
      ...worldForSavedField(old, scene.field),
      ...scene,
    });
    if (!decoded.ok) throw Error(decoded.message);
    expect(decoded.world.physicsProfile).toBe('rigid-body-3d-v1');
    expect(decoded.world.robot).toEqual(old.robot);
    const { balls, bodies } = decoded.world.field;
    expect(movableCount(balls, bodies)).toBe(28);
    const expand = (n: number) =>
      parseRoboticsWorldDocument({
        ...decoded.world,
        field: {
          ...scene.field,
          bodies: [
            ...bodies!,
            ...Array.from({ length: n }, (_, i) => ({
              ...bodies![0],
              id: 'extra-' + i,
              xMeters: 1 + i,
              yMeters: 0.5,
            })),
          ],
        },
      });
    expect(expand(8).ok).toBe(true);
    expect(expand(9)).toMatchObject({ ok: false, message: expect.stringContaining('36') });
  });

  it('executes an editable pickup, transport and release in three independent editors, with all stacks present', () => {
    const project = lesson();
    expect(project.studioDrive).toMatchObject({
      mode: 'blocks',
      source: 'drive(20)',
      cppSource: 'drive(25);',
    });
    const graph = project.studioDrive!.workspace!;
    function frames(studioDrive: StudioDriveProgram) {
      const run = createMechanicalSession({ ...project, studioDrive });
      return [0, 900000, 1500000, 3300000].map((t) => run(t));
    }
    const blocks = frames(project.studioDrive!);
    expect(
      frames({
        active: true,
        mode: 'cpp',
        source: '',
        cppSource: generateStudioSimple(graph, true),
      }),
    ).toEqual(blocks);
    expect(
      frames({ active: true, mode: 'python', source: generateStudioSimple(graph, false) }),
    ).toEqual(blocks);
    const carried = blocks[2]!.state;
    expect(carried.drive?.lift).toMatchObject({ carried: 'cargo', loadKg: 0.06 });
    expect(carried.bodies!.find((b) => b.id === 'cargo')!.spatial!.centerZMeters).toBeGreaterThan(
      0.09,
    );
    const { state, finished } = blocks.at(-1)!;
    expect(state.haltReason).toBeNull();
    expect(finished).toBe(true);
    expect(state.drive?.lift?.loadKg).toBe(0);
    const item = (id: string) => state.bodies!.find((b) => b.id === id)!;
    expect(Math.abs(item('cargo').xMeters - item('target').xMeters)).toBeLessThan(0.08);
    expect(item('cargo').spatial!.centerZMeters).toBeCloseTo(0.06, 3);
    expect(item('B3-3').spatial!.centerZMeters).toBeCloseTo(0.3, 3);
  }, 30000);

  it.each(['motor', 'mass'])(
    'uses encoder feedback to place the load with a different %s',
    (variant) => {
      const original = lesson();
      const { id, scene } = cargoTerminal();
      const changed =
        variant === 'motor'
          ? {
              ...original,
              studioAssembly: {
                ...original.studioAssembly!,
                ev3Calibration: { motor: { freeRpm: 80, stallMilliNm: 250 } },
              },
            }
          : {
              ...original,
              world: {
                ...original.world,
                physics: {
                  ...original.world.physics!,
                  massSource: 'manual' as const,
                  robotMassKg: 2.5,
                },
              },
            };
      const opened = openStudioTask(changed, id, scene);
      if (!opened.ok) throw Error(opened.message);
      const { project } = opened;
      expect(project.studioAssembly!.ev3Calibration).toEqual(
        changed.studioAssembly!.ev3Calibration,
      );
      expect(project.world.physics?.robotMassKg).toBe(changed.world.physics?.robotMassKg);
      const { state, finished } = createMechanicalSession(project)(5_500_000);
      const box = state.bodies!.find((b) => b.id === 'cargo')!;
      expect(finished).toBe(true);
      expect(state.haltReason).toBeNull();
      expect(Math.abs(box.xMeters - 1.965)).toBeLessThan(0.08);
      expect(box.spatial!.centerZMeters).toBeCloseTo(0.06, 3);
    },
    20000,
  );

  it('drives up three grades and down, and passes under the same span with a separate trail and checkpoint', () => {
    const p = lesson();
    function start(xMeters: number, yMeters: number, headingRadians: number, power: number) {
      const { field } = p.world;
      return createMechanicalSession({
        ...p,
        studioDrive: { active: true, mode: 'python', source: 'drive(' + power + ')\nwait(22)' },
        world: {
          ...p.world,
          initialPose: { xMeters, yMeters, headingRadians },
          field: {
            ...field,
            floorMarks: field.floorMarks.map((m) =>
              m.id === 'start-1' ? { ...m, xMeters: xMeters - 0.16, yMeters: yMeters - 0.16 } : m,
            ),
          },
        },
      });
    }
    const upper = start(6, 1.8, Math.PI / 2, 100);
    const height = upper(0).state.chassis!.centerZMeters;
    const bridge = upper(10000000).state;
    expect(bridge.chassis!.centerZMeters - height).toBeCloseTo(0.36, 3);
    expect(bridge.trail.at(-1)?.surfaceZMeters).toBeCloseTo(0.36, 3);
    expect(bridge.course?.passed).toEqual(['checkpoint-1', 'checkpoint-2']);
    const bottom = upper(21000000).state;
    expect(bottom.pose.yMeters).toBeGreaterThan(11.25);
    expect(bottom.chassis!.centerZMeters - height).toBeCloseTo(0, 3);
    expect(bottom.course?.passed).toContain('checkpoint-3');
    const lower = start(5.1, 6.5, 0, 85);
    const tunnel = lower(2400000).state;
    expect(Math.abs(tunnel.pose.xMeters - 6)).toBeLessThan(0.1);
    expect(tunnel.trail.at(-1)?.surfaceZMeters ?? 0).toBe(0);
    expect(tunnel.chassis!.centerZMeters - height).toBeCloseTo(0, 3);
    expect(tunnel.course?.passed).toEqual([]);
    expect(lower(6000000).state.pose.xMeters).toBeGreaterThan(7.2);
  }, 40000);
});

describe('TT terminal lift under load', () => {
  function stack(
    options: { massKg?: number; friction?: number; upperKg?: number; ceiling?: boolean } = {},
  ) {
    const assembly = {
      version: 1,
      selected: 'user',
      arms: {},
      rovers: { user: { liftKit: 'gripper' } },
    } as const;
    const base = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
    const template = cargoTerminal().scene.field.bodies!.find((b) => b.id === 'cargo');
    if (template?.kind !== 'box') throw Error('Missing terminal crate');
    const cargo = {
      ...template,
      xMeters: 1.126,
      yMeters: 1,
      massKg: options.massKg ?? template.massKg,
      contactFrictionCoefficient: options.friction ?? template.contactFrictionCoefficient,
    };
    const bodies = [cargo];
    if (options.upperKg)
      bodies.push({
        ...cargo,
        id: 'upper',
        massKg: options.upperKg,
        baseHeightMeters: cargo.heightMeters,
        // The narrower top can fall between the open pads after a slip.
        depthMeters: options.upperKg > 0.1 ? 0.024 : cargo.depthMeters,
      });
    if (options.ceiling)
      bodies.push({
        ...cargo,
        id: 'ceiling',
        fixed: true,
        xMeters: 1.13,
        baseHeightMeters: 0.058,
        depthMeters: 0.024,
        heightMeters: 0.02,
      });
    const world = {
      ...base,
      robot: studioRobotGeometry(assembly),
      initialPose: { xMeters: 1, yMeters: 1, headingRadians: 0 },
      field: {
        ...base.field,
        widthMeters: 3,
        heightMeters: 3,
        bodies,
        balls: [],
        floorMarks: [],
        obstacles: [],
      },
    };
    const parsed = parseRoboticsWorldDocument(world);
    if (!parsed.ok) throw Error(parsed.message);
    const physics = createSpatialPhysics(world, 'user', false, driveAssembly(assembly)!);
    const tick = () => physics.step(0, 0).drive!.lift!;
    physics.setLift(0);
    for (let i = 0; i < 150; i++) tick();
    expect(physics.read().drive?.lift?.degrees).toBe(0);
    physics.setLift(70);
    return {
      ticks: (n: number) => Array.from({ length: n }, tick),
      centre: (id: string) =>
        physics.read().bodies!.find((b) => b.id === id)!.spatial!.centerZMeters,
      lower: () => physics.setLift(0),
    };
  }
  it('counts both supported crates and raises them slower than one crate', () => {
    const single = stack();
    const pair = stack({ upperKg: 0.06 });
    const solo = single.ticks(60).at(-1)!;
    const together = pair.ticks(60).at(-1)!;
    expect(solo.carried).toBe('cargo');
    expect(solo.loadKg).toBeCloseTo(0.06, 5);
    expect(together.carried).toBe('cargo');
    expect(together.loadKg).toBeCloseTo(0.12, 5);
    expect(together.degrees).toBeGreaterThan(0);
    expect(together.degrees).toBeLessThan(solo.degrees - 1);
    expect(pair.ticks(200).at(-1)).toMatchObject({ carried: 'cargo', degrees: 70, blocked: false });
    expect(pair.centre('cargo')).toBeCloseTo(0.09, 3);
    expect(pair.centre('upper')).toBeCloseTo(0.13, 3);
  }, 15000);
  it.each([{ massKg: 0.3 }, { upperKg: 0.135 }])(
    'cannot pick up an overload or read its mass before jaw contact %o',
    (options) => {
      const rig = stack(options);
      const cycle = rig.ticks(200);
      const beforeContact = cycle.filter((step) => step.gapMeters! > 0.0401);
      expect(beforeContact.length).toBeGreaterThan(0);
      expect(beforeContact.every((step) => step.loadKg === 0)).toBe(true);
      expect(cycle.some((step) => step.carried !== undefined)).toBe(false);
      expect(cycle.at(-1)?.blocked).toBe(true);
      expect(rig.centre('cargo')).toBeCloseTo(0.02, 3);
    },
    15000,
  );
  it.each(['slip', 'ceiling'])(
    'stays blocked after a %s until the next command',
    (obstruction) => {
      const rig = stack(obstruction === 'slip' ? { friction: 0.16 } : { ceiling: true });
      const cycle = rig.ticks(200);
      const held = cycle.findIndex((step) => step.carried === 'cargo');
      expect(held).toBeGreaterThan(0);
      const stopped = cycle.findIndex((step) => step.blocked);
      expect(stopped).toBeGreaterThan(held);
      expect(cycle.slice(stopped).every((step) => step.blocked)).toBe(true);
      expect(cycle.at(-1)!.degrees).toBeLessThan(70);
      if (obstruction === 'slip') {
        const lost = cycle.findIndex((step, i) => i > held && !step.carried);
        expect(lost).toBeGreaterThan(held);
        expect(cycle.slice(lost).every((step) => !step.carried)).toBe(true);
      } else {
        expect(rig.centre('cargo')).toBeLessThan(0.039);
        expect(rig.centre('ceiling')).toBeCloseTo(0.068, 5);
      }
      rig.lower();
      expect(rig.ticks(130).at(-1)).toMatchObject({ blocked: false, loadKg: 0 });
      expect(rig.centre('cargo')).toBeCloseTo(0.02, 3);
    },
    15000,
  );
});
