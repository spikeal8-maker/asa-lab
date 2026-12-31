import { describe, expect, it } from 'vitest';
import {
  createStudioRoboticsProject,
  generateStudioSimple,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import { movableCount } from '@asa-lab/robotics/world-document';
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
