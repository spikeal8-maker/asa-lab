import { describe, expect, it } from 'vitest';
import {
  createStudioRoboticsProject,
  studioRoverAssemblyError,
  generateStudioSimple,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import {
  parseRoboticsProject,
  toRoboticsWebProject,
  type RoboticsProject,
} from '../robotics-project';
import { cargoTerminal } from '../studio-cargo-field';
import { openStudioTask } from '../studio-lessons';
import { createCopy, updateRover, roverFile, readRoverFile } from '../studio-garage';
import { createMechanicalSession } from '../use-mechanical-playback';

const original = toRoboticsWebProject(createStudioRoboticsProject());
const terminal = cargoTerminal();
function lesson(id: string, project: RoboticsProject = original) {
  const result = openStudioTask(project, 'asa-stack-' + id, terminal.scene);
  if (!result.ok) throw Error(result.message);
  const restored = parseRoboticsProject(JSON.parse(JSON.stringify(result.project)));
  if (!restored.ok) throw Error(restored.message);
  return restored.project;
}
function carry(project: RoboticsProject, program: StudioDriveProgram) {
  const run = createMechanicalSession({ ...project, studioDrive: program });
  const first = run(0).state;
  const raised = run(project.studioAssembly!.selected === 'user' ? 2800000 : 3500000).state;
  expect(raised.drive?.lift).toMatchObject({ carried: 'cargo', loadKg: 0.06, blocked: false });
  expect(raised.drive?.lift?.gapMeters).toBeCloseTo(0.04, 4);
  expect(raised.bodies!.find((b) => b.id === 'cargo')!.spatial!.centerZMeters).toBeCloseTo(0.09, 2);
  const { state, finished } = run(12500000);
  expect(finished).toBe(true);
  expect(state.haltReason).toBeNull();
  expect(state.drive?.lift?.carried).toBeUndefined();
  expect(state.drive?.lift?.gapMeters).toBeCloseTo(0.058, 4);
  const cargo = state.bodies!.find((b) => b.id === 'cargo')!,
    target = state.bodies!.find((b) => b.id === 'target')!;
  expect(Math.abs(cargo.xMeters - target.xMeters)).toBeLessThan(0.01);
  expect(Math.abs(cargo.yMeters - target.yMeters)).toBeLessThan(0.005);
  expect(cargo.xMeters - first.bodies!.find((b) => b.id === 'cargo')!.xMeters).toBeGreaterThan(
    0.14,
  );
  expect(cargo.spatial!.centerZMeters).toBeCloseTo(0.06, 3);
  expect(target.spatial!.centerZMeters).toBeCloseTo(0.02, 3);
  return [raised.pose, raised.drive?.lift, state.pose, cargo, target];
}

describe.each(['user', 'round'] as const)('Warehouse rack on %s', (model) => {
  it('picks, transports and stacks two free 60 g crates from the graph and both text editors', () => {
    const project = lesson(model);
    const drive = project.studioDrive!;
    expect(drive.mode).toBe('blocks');
    expect(project.world.field.bodies!.find((b) => b.id === 'target')).toMatchObject({
      massKg: 0.06,
    });
    expect(
      project.world.field.bodies!.find((b) => b.id === 'target' && 'fixed' in b && b.fixed),
    ).toBeFalsy();
    const frames = carry(project, drive);
    expect(
      carry(project, {
        active: true,
        mode: 'python',
        source: generateStudioSimple(drive.workspace!, false),
      }),
    ).toEqual(frames);
    expect(
      carry(project, {
        active: true,
        mode: 'cpp',
        source: '',
        cppSource: generateStudioSimple(drive.workspace!, true),
      }),
    ).toEqual(frames);
  }, 90000);

  it('takes just the top of a three-crate stack, reverses and deposits it on the floor', () => {
    const project = lesson(model);
    const field = project.world.field;
    const bodies = field.bodies!.map((body) => {
      if (body.id === 'cargo') return { ...body, xMeters: 1.726, baseHeightMeters: 0.08 };
      if (body.id === 'A1') return { ...body, xMeters: 1.726, yMeters: 2, baseHeightMeters: 0.04 };
      if (body.id === 'target') return { ...body, xMeters: 1.726 };
      return body;
    });
    const checked = parseRoboticsProject({
      ...project,
      world: { ...project.world, field: { ...field, bodies } },
      studioDrive: {
        active: true,
        mode: 'python',
        source:
          'lift(80)\nwait(.6)\nlift(105)\nwait(.7)\ndrive(-25)\nwait(2)\nstop()\nwait(.4)\nlift(0)\nwait(1)',
      },
    });
    if (!checked.ok) throw Error(checked.message);
    const run = createMechanicalSession(checked.project);
    const pickup = run(1200000).state;
    expect(pickup.drive!.lift).toMatchObject({ carried: 'cargo', loadKg: 0.06 });
    expect(pickup.bodies!.find((b) => b.id === 'cargo')!.spatial!.centerZMeters).toBeGreaterThan(
      0.12,
    );
    const moving = run(3200000).state;
    expect(moving.drive?.lift?.carried).toBe('cargo');
    expect(moving.pose.xMeters).toBeLessThan(1.53);
    const state = run(5600000).state;
    expect(state.haltReason).toBeNull();
    expect(state.drive?.lift?.carried).toBeUndefined();
    const box = (id: string) => state.bodies!.find((b) => b.id === id)!;
    expect(box('cargo').xMeters).toBeLessThan(1.65);
    expect(box('cargo').spatial!.centerZMeters).toBeCloseTo(0.02, 3);
    expect(box('A1').spatial!.centerZMeters).toBeCloseTo(0.06, 3);
    expect(box('target').spatial!.centerZMeters).toBeCloseTo(0.02, 3);
    for (const id of ['A1', 'target']) expect(box(id).xMeters).toBeCloseTo(1.726, 3);
  }, 30000);
  it.each([4, 6])(
    'retains the saved %i-wheel assembly through file import and the custom assignment',
    (wheels) => {
      const kit = lesson(model);
      const settings = {
        ...kit.studioAssembly!.rovers![model],
        parts: { drivePack: (model === 'user' ? 'tt' : 'n20') + '-' + wheels + 'wd' },
      };
      const imported = readRoverFile(roverFile(model, settings));
      expect(imported.settings.liftKit).toBe('gripper');
      const copy = createCopy(kit.studioAssembly!, 'Штабелёр', model, false);
      const assembly = updateRover(copy, model, imported.settings);
      const project = lesson('current', { ...original, studioAssembly: assembly });
      expect(project.studioAssembly).toEqual(assembly);
      carry(project, project.studioDrive!);
      expect(lesson(model, project).studioAssembly!.garage!.entries).toEqual(
        assembly.garage!.entries,
      );
    },
    40000,
  );
  it('leaves a missed crate on the floor, without a remote pickup or a second drive', () => {
    const project = lesson(model);
    const field = project.world.field;
    const run = createMechanicalSession({
      ...project,
      world: {
        ...project.world,
        field: {
          ...field,
          bodies: field.bodies!.map((b) =>
            b.id === 'cargo' ? { ...b, yMeters: b.yMeters + 0.1 } : b,
          ),
        },
      },
    });
    const { state } = run(5500000);
    expect(state.pose.xMeters).toBeLessThan(1.67);
    expect(state.drive?.lift?.loadKg).toBe(0);
    const box = state.bodies!.find((b) => b.id === 'cargo')!;
    expect(box.xMeters).toBeCloseTo(1.75, 3);
    expect(box.spatial!.centerZMeters).toBeCloseTo(0.02, 3);
  }, 30000);
});
it('does not silently replace an unsuitable custom robot', () => {
  expect(() => lesson('current')).toThrow('со складским захватом');
});

it('identifies an Arduino chassis that no longer fits the stock attachment', () => {
  const project = lesson('user');
  const arduino = { ...project, studioDrive: { active: false, source: '' } };
  expect(studioRoverAssemblyError(arduino)).toBeNull();
  const world = {
    ...arduino.world,
    robot: {
      ...arduino.world.robot,
      bodyLengthMeters: 0.23,
      bodyWidthMeters: 0.16,
      wheelRadiusMeters: 0.04,
    },
  };
  expect(studioRoverAssemblyError({ ...arduino, world })).toContain('Восстановите размеры');
});
