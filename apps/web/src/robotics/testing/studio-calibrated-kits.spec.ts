import { createCopy, openCopy } from '../studio-garage';
import { openStudioTask } from '../studio-lessons';
import { studioFields, studioScene } from '../studio-field-library';
import { expect, it } from 'vitest';
import {
  assemblyCalibration,
  createStudioRoboticsProject,
  generateStudioSimple,
  studioRobotGeometry,
  type StudioAssemblyDocument,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import {
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  type CalibratedMotor,
  type RoboticsFieldSurface,
} from '../world';
import { toRoboticsWebProject, parseRoboticsProject } from '../robotics-project';
import { exampleWorkspace, studioExamples } from '../studio-lessons';
import { createMechanicalSession } from '../use-mechanical-playback';
import { tuneAssembly } from '../studio-garage';

const models = ['user', 'round', 'ev3'] as const;
const field = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
const base = toRoboticsWebProject(createStudioRoboticsProject(field));
const start = { xMeters: 0.6, yMeters: 1, headingRadians: Math.PI / 2 };
function kit(selected: CalibratedMotor) {
  const assembly = { ...base.studioAssembly!, selected };
  expect(assemblyCalibration(assembly, selected)?.motor).toBe('kit');
  return assembly;
}
function session(
  assembly: StudioAssemblyDocument,
  studioDrive: StudioDriveProgram,
  surface: RoboticsFieldSurface = 'wood',
) {
  const parsed = parseRoboticsProject({
    ...base,
    studioAssembly: assembly,
    studioDrive,
    world: {
      ...field,
      robot: studioRobotGeometry(assembly),
      initialPose: start,
      field: { ...field.field, surface },
    },
  });
  if (!parsed.ok) throw Error(JSON.stringify(parsed));
  return createMechanicalSession(parsed.project);
}
function text(source: string): StudioDriveProgram {
  return { active: true, mode: 'python', source };
}
it.each(models)(
  'uses the same physical kit for editable examples in all three languages on %s',
  (model) => {
    const a = kit(model);
    for (const [name, target] of [
      ['forward', 50],
      ['reverse', -40],
    ] as const) {
      const example = studioExamples.find((e) => e.id === 'v24-' + name + '-time')!;
      const original = JSON.stringify(exampleWorkspace(example, model));
      const workspace = exampleWorkspace(example, model, a);
      const programs: StudioDriveProgram[] = [
        { mode: 'blocks', source: '', active: true, workspace },
        text(generateStudioSimple(workspace, false)),
        { mode: 'cpp', source: '', cppSource: generateStudioSimple(workspace, true), active: true },
      ];
      const paths = programs.map((program) => {
        const run = session(a, program);
        const trace = [1e5, 9e5, 16e5, 5e6].map((t) => run(t));
        const end = trace.at(-1)!;
        expect(end.finished).toBe(true);
        expect(end.state.haltReason).toBeFalsy();
        expect(Math.abs(100 * (end.state.pose.yMeters - start.yMeters) - target)).toBeLessThan(
          0.25,
        );
        return trace.map((point) => point.state.pose);
      });
      expect(paths[1]).toEqual(paths[0]);
      expect(paths[2]).toEqual(paths[0]);
      expect(JSON.stringify(exampleWorkspace(example, model))).toEqual(original);
    }
  },
  15000,
);
it.each(models)('brakes using feedback from the %s encoders on all three roads', (model) => {
  for (const road of ['smooth', 'wood', 'carpet'] as const) {
    const end = session(kit(model), text('power(35)\ngo(50)\nstop()'), road)(8e6);
    expect(end.finished).toBe(true);
    expect(Math.abs(end.state.pose.yMeters - 1.5)).toBeLessThan(0.002);
  }
});
it.each(['tt-4wd', 'tt-6wd', 'n20-4wd', 'n20-6wd'])(
  'drives every axle and responds to per-build torque limits on %s',
  (drivePack) => {
    const model = drivePack.startsWith('tt') ? 'user' : 'round';
    const a = kit(model);
    const full = {
      ...a,
      rovers: { ...a.rovers, [model]: { ...a.rovers?.[model], parts: { drivePack } } },
    };
    const weak = tuneAssembly(full, model, { motor: 'kit', forceLimitN: 0.01 });
    const run = (assembly: StudioAssemblyDocument) =>
      session(assembly, text('drive(40)\nwait(1)\nstop()'))(800000).state;
    const strong = run(full);
    expect(strong.pose.yMeters - run(weak).pose.yMeters).toBeGreaterThan(0.05);
    expect(strong.drive!.axles!).toHaveLength(drivePack.endsWith('6wd') ? 3 : 2);
    for (const axle of strong.drive!.axles!)
      for (const wheel of [axle.left, axle.right]) expect(wheel.rpm).toBeGreaterThan(30);
  },
);
it('uses only the selected surface settings and preserves a program saved before the kits', () => {
  const a = kit('round');
  const free = tuneAssembly(a, 'round', {
    motor: 'kit',
    surfaces: { smooth: { grip: 0, rolling: 0.01 } },
  });
  const program = text('motors.wheels(40,40)\nwait(0.7)\nmotors.stop()');
  const sample = (assembly: StudioAssemblyDocument, surface: RoboticsFieldSurface = 'wood') =>
    session(assembly, program, surface)(3e6).state.pose;
  expect(sample(free, 'smooth').yMeters).toBeCloseTo(1, 4);
  expect(sample(free)).toEqual(sample(a));
  const withFitting: StudioAssemblyDocument = {
    ...a,
    rovers: { round: { fittings: [{ id: 'm3-1', type: 'screw8', x: 18.5, y: 0, z: 19.5 }] } },
  };
  expect(sample(withFitting).yMeters - 1).toBeCloseTo(0.062209, 4);
  expect(sample(tuneAssembly(withFitting, 'round', { motor: 'kit' })).yMeters - 1).toBeCloseTo(
    0.066406,
    4,
  );
});

it.each(['user', 'round'] as const)(
  'opens a TT assignment without altering the active %s garage build',
  (model) => {
    const copy = createCopy(kit(model), 'Guest', model, false);
    const custom = tuneAssembly(copy, model, {
      motor: { freeRpm: 99, stallMilliNm: 85 },
      radialNPerMm: 13,
    });
    const opened = openStudioTask(
      { ...base, studioAssembly: custom },
      'pusher',
      studioScene(studioFields.find((f) => f.id === 'pusher')!),
    );
    if (!opened.ok) throw Error(opened.message);
    const a = opened.project.studioAssembly!;
    expect(a.garage?.active).toBeUndefined();
    expect(a.rovers?.user?.calibration?.motor).toBe('kit');
    expect(openCopy(a, custom.garage!.active!).rovers?.[model]).toEqual(custom.rovers?.[model]);
  },
);
