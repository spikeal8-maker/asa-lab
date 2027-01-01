import { describe, expect, it } from 'vitest';
import {
  createStudioRoboticsProject,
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
import { createMechanicalSession } from '../use-mechanical-playback';

function lesson() {
  const proposal = openStudioTask(
    toRoboticsWebProject(createStudioRoboticsProject()),
    'asa-stack-ev3',
    cargoTerminal().scene,
  );
  if (!proposal.ok) throw Error(proposal.message);
  return proposal.project;
}
function reopen(project: RoboticsProject) {
  const decoded = parseRoboticsProject(JSON.parse(JSON.stringify(project)));
  if (!decoded.ok) throw Error(decoded.message);
  return createMechanicalSession(decoded.project);
}
function carry(project: RoboticsProject, studioDrive: StudioDriveProgram) {
  const run = reopen({ ...project, studioDrive });
  const first = run(0).state;
  const raised = run(1450000).state;
  expect(raised.drive!.lift).toMatchObject({ carried: 'cargo', loadKg: 0.06, blocked: false });
  expect(raised.bodies!.find((b) => b.id === 'cargo')!.spatial!.centerZMeters).toBeGreaterThan(
    0.09,
  );
  const approach = run(3350000).state;
  const { state, finished } = run(9500000);
  expect(finished).toBe(true);
  expect(state.haltReason).toBeNull();
  const cargo = state.bodies!.find((b) => b.id === 'cargo')!;
  const target = state.bodies!.find((b) => b.id === 'target')!;
  expect(cargo.xMeters - first.bodies!.find((b) => b.id === 'cargo')!.xMeters).toBeGreaterThan(
    0.15,
  );
  expect(Math.abs(target.xMeters - 1.91)).toBeLessThan(0.002);
  expect(Math.hypot(cargo.xMeters - target.xMeters, cargo.yMeters - target.yMeters)).toBeLessThan(
    0.005,
  );
  expect(target.spatial!.centerZMeters).toBeCloseTo(0.02, 3);
  expect(cargo.spatial!.centerZMeters).toBeCloseTo(0.06, 3);
  const fork = state.drive!.lift!;
  expect(fork.carried).toBeUndefined();
  expect(fork.loadKg).toBe(0);
  expect(fork.degrees).toBeGreaterThan(24);
  expect(fork.degrees).toBeLessThan(34);
  expect(fork.target).toBe(fork.degrees);
  return { approach: approach.pose, pose: state.pose, cargo, target, fork };
}
describe('EV3 at the cargo terminal', () => {
  it('places a free crate on another and backs out with the same trajectory in three editors', () => {
    const p = lesson(),
      drive = p.studioDrive!;
    const target = p.world.field.bodies!.find((b) => b.id === 'target')!;
    expect(target.massKg).toBe(0.06);
    expect('fixed' in target && target.fixed).toBeFalsy();
    expect(drive.mode).toBe('blocks');
    const trace = carry(p, drive);
    expect(trace.approach.xMeters - trace.pose.xMeters).toBeGreaterThan(0.025);
    expect(
      carry(p, {
        active: true,
        mode: 'cpp',
        source: '',
        cppSource: generateStudioSimple(drive.workspace!, true),
      }),
    ).toEqual(trace);
    expect(
      carry(p, {
        active: true,
        mode: 'python',
        source: generateStudioSimple(drive.workspace!, false),
      }),
    ).toEqual(trace);
  }, 90000);

  it('uses the wheel encoder with slower motors and a different sensor configuration', () => {
    const p = lesson();
    carry(
      {
        ...p,
        studioAssembly: {
          ...p.studioAssembly!,
          ev3Calibration: { motor: { freeRpm: 80, stallMilliNm: 250 } },
          ev3S2: false,
        },
      },
      p.studioDrive!,
    );
  }, 60000);

  it('takes only the upper box from the stack and unloads on the floor', () => {
    const p = lesson(),
      field = p.world.field;
    const bodies = field.bodies!.map((b) =>
      b.id === 'cargo'
        ? { ...b, xMeters: 1.76, baseHeightMeters: 0.04 }
        : b.id === 'target'
          ? { ...b, xMeters: 1.76 }
          : b,
    );
    const run = reopen({
      ...p,
      world: { ...p.world, field: { ...field, bodies } },
      studioDrive: {
        active: true,
        mode: 'python',
        source:
          'lift(29)\nwait(.45)\ndrive(12)\nwait(.34)\nstop()\nlift(70)\nwait(.5)\ndrive(-18)\nwait(1)\nstop()\nwait(.35)\nlift(0)\nwait(.8)',
      },
    });
    run(0);
    const up = run(1400000).state;
    expect(up.drive!.lift).toMatchObject({ loadKg: 0.06, carried: 'cargo' });
    expect(up.bodies!.find((b) => b.id === 'cargo')!.spatial!.centerZMeters).toBeGreaterThan(0.095);
    const { state, finished } = run(4500000);
    expect(finished).toBe(true);
    expect(state.haltReason).toBeNull();
    expect(state.drive!.lift!.carried).toBeUndefined();
    const cargo = state.bodies!.find((b) => b.id === 'cargo')!,
      target = state.bodies!.find((b) => b.id === 'target')!;
    expect(cargo.xMeters).toBeLessThan(1.7);
    expect(target.xMeters).toBeCloseTo(1.76, 3);
    for (const box of [cargo, target]) expect(box.spatial!.centerZMeters).toBeCloseTo(0.02, 3);
  }, 60000);

  it.each(['offset', 'overload', 'stack', 'ceiling'])(
    'does not hoist through a %s',
    (scenario) => {
      const p = lesson(),
        field = p.world.field;
      const bodies = field.bodies!.map((b) => {
        if (scenario === 'offset') return b.id === 'cargo' ? { ...b, yMeters: 2.008 } : b;
        if (scenario === 'overload') return b.id === 'cargo' ? { ...b, massKg: 0.32 } : b;
        return b.id === 'target'
          ? {
              ...b,
              baseHeightMeters: 0.04,
              xMeters: 1.745,
              fixed: scenario === 'ceiling',
              massKg: 0.14,
            }
          : b;
      });
      const run = reopen({ ...p, world: { ...p.world, field: { ...field, bodies } } });
      run(0);
      for (const t of [900000, 2200000]) {
        const { state } = run(t);
        expect(state.drive!.lift!.carried).toBeUndefined();
        expect(state.haltReason).toBeNull();
        expect(state.bodies!.find((b) => b.id === 'cargo')!.spatial!.centerZMeters).toBeCloseTo(
          0.02,
          3,
        );
        if (scenario !== 'offset') expect(state.drive!.lift!.blocked).toBe(true);
        if (scenario === 'stack') expect(state.drive!.lift!.loadKg).toBeCloseTo(0.2, 4);
        expect(state.pose.xMeters).toBeLessThan(1.625);
      }
    },
    30000,
  );
});
