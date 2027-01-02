import {
  studioRobotGeometry,
  type StudioAssemblyDocument as Assembly,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import { parseRoboticsProject, type RoboticsProject } from './robotics-project';
import { createCopy, customName, openCopy, standardAssembly } from './studio-garage';
import { withArduinoCircuit } from './studio-arduino-wiring';
import { worldForDrivePack } from './studio-dynamics';

const key = (assembly: Assembly) => assembly.garage?.active ?? assembly.selected;
const rover = (assembly: Assembly) => assembly.selected === 'user' || assembly.selected === 'round';

function savedMeasurements(current: RoboticsProject, assembly: Assembly) {
  const calibrations = { ...current.arduinoCalibrations };
  if (rover(assembly)) {
    const nominal = studioRobotGeometry(assembly);
    const fields = Object.keys(nominal) as (keyof typeof nominal)[];
    if (fields.some((field) => current.world.robot[field] !== nominal[field]))
      calibrations[key(assembly)] = current.world.robot;
    else delete calibrations[key(assembly)];
  }
  return calibrations;
}

function retainMeasurements(
  previous: Assembly,
  assembly: Assembly,
  measured: RoboticsProject['world']['robot'],
) {
  const before = studioRobotGeometry(previous);
  const next = { ...studioRobotGeometry(assembly) };
  // Follow moved parts in the constructor, keeping any individual dimensions
  // which were explicitly calibrated on the physical chassis.
  for (const key of Object.keys(before) as (keyof typeof before)[]) {
    if (measured[key] !== before[key]) next[key] = measured[key];
  }
  return next;
}

// Manual wheel and sonar settings belong to one physical build. In particular
// an N20 should never inherit a TT calibration after a Studio round trip.
export function changeArduinoAssembly(
  current: RoboticsProject,
  assembly: Assembly,
  canonical: (value: unknown) => string,
): RoboticsProject {
  const previous = current.studioAssembly;
  const same = previous && key(previous) === key(assembly);
  const calibrations =
    previous && !current.studioDrive?.active && !same
      ? savedMeasurements(current, previous)
      : { ...current.arduinoCalibrations };
  if (current.arduinoRobot) calibrations.user ??= current.arduinoRobot;
  const copied =
    assembly.garage?.active &&
    previous?.selected === assembly.selected &&
    !previous.garage?.entries.some((entry) => entry.id === assembly.garage?.active);
  const robot =
    previous && (same || copied) && !current.studioDrive?.active
      ? retainMeasurements(previous, assembly, current.world.robot)
      : (calibrations[key(assembly)] ?? studioRobotGeometry(assembly, current.world.robot));
  // The shared garage reuses free IDs. A deleted copy's sensors must not
  // silently reappear on a different chassis with that ID.
  const world = worldForDrivePack(current.world, assembly);
  const removed = previous?.garage?.active;
  const deleted = removed && !assembly.garage?.entries.some((entry) => entry.id === removed);
  const updated = {
    ...current,
    studioAssembly: assembly,
    world: {
      ...world,
      robot,
      ...(deleted && world.rangeMounts
        ? { rangeMounts: world.rangeMounts.filter((m) => m.owner !== removed) }
        : {}),
      ...(deleted && world.rearLines
        ? { rearLines: world.rearLines.filter((m) => m.owner !== removed) }
        : {}),
    },
    arduinoCalibrations: calibrations,
  };
  // An older Uno project can have factory FET wiring without a Studio recipe.
  // Returning from an assignment must not treat it as a new board.
  if (current.studioDrive?.active && current.arduinoSelection && !current.arduinoPreset)
    return updated;
  return withArduinoCircuit(current, updated, canonical);
}

// A whole assignment enters simple mode in a single history entry. The
// lesson chooses its own build, even if a different Studio return was saved.
export function withArduinoLessonReturn(current: RoboticsProject, lesson: RoboticsProject) {
  const original = current.studioAssembly;
  const target = lesson.studioAssembly;
  if (!original || !target) return { ok: true as const, project: lesson };
  const prior = current.studioDrive?.active ? current.arduinoSelection : undefined;
  const selected = prior?.selected ?? original.selected;
  if ((current.studioDrive?.active && !prior) || (selected !== 'user' && selected !== 'round'))
    return { ok: true as const, project: lesson };
  const calibrations = prior
    ? { ...current.arduinoCalibrations }
    : savedMeasurements(current, original);
  let custom = prior ? prior.custom : original.garage?.active;
  let studioAssembly = target;
  let world = lesson.world;
  // A lesson can overwrite the built-in rover's parts. A named copy is
  // already protected by standardAssembly. Only copy genuine overrides
  // the lesson would discard, never a factory rover gaining a lesson tool.
  const before = original.rovers?.[selected];
  const after = target.rovers?.[selected];
  if (
    !custom &&
    selected === target.selected &&
    before &&
    Object.keys(before).some((field) => {
      const property = field as keyof typeof before;
      return JSON.stringify(before[property]) !== JSON.stringify(after?.[property]);
    })
  ) {
    if ((original.garage?.entries.length ?? 0) >= 32)
      return {
        ok: false as const,
        message:
          'В гараже уже 32 робота. Освободите место для копии сборки Arduino или откройте только поле.',
      };
    const backup = createCopy(original, customName(original), selected, false);
    custom = backup.garage!.active!;
    studioAssembly = { ...target, garage: { entries: backup.garage!.entries } };
    const measured = calibrations[selected];
    if (measured) {
      calibrations[custom] = measured;
      delete calibrations[selected];
    }
    const owner = custom;
    world = {
      ...world,
      ...(world.rangeMounts && {
        rangeMounts: world.rangeMounts.map((mount) =>
          mount.owner === selected ? { ...mount, owner } : mount,
        ),
      }),
      ...(world.rearLines && {
        rearLines: world.rearLines.map((line) =>
          line.owner === selected ? { ...line, owner } : line,
        ),
      }),
    };
  }
  return parseRoboticsProject({
    ...lesson,
    studioAssembly,
    world,
    arduinoSelection: { from: key(studioAssembly), selected, custom },
    arduinoCalibrations: calibrations,
    arduinoRobot: calibrations.user,
  });
}

export function switchStudioMode(
  current: RoboticsProject,
  program: StudioDriveProgram,
  canonical: (value: unknown) => string,
) {
  const assembly = current.studioAssembly;
  if (!assembly) return parseRoboticsProject({ ...current, studioDrive: program });
  if (!program.active) {
    const resume = current.arduinoSelection;
    let target: Assembly = rover(assembly)
      ? assembly
      : { ...standardAssembly(assembly), selected: 'user' };
    if (resume?.from === key(assembly)) {
      target = resume.custom
        ? openCopy(assembly, resume.custom)
        : { ...standardAssembly(assembly), selected: resume.selected };
    }
    const next = changeArduinoAssembly(current, target, canonical);
    return parseRoboticsProject({
      ...next,
      studioDrive: program,
      studioReturn: {
        selected: assembly.selected,
        custom: assembly.garage?.active,
        robot: current.world.robot,
      },
    });
  }
  const saved = current.studioReturn;
  const base = standardAssembly(assembly);
  const target: Assembly = !saved
    ? assembly
    : saved.custom
      ? openCopy(base, saved.custom)
      : { ...base, selected: saved.selected };
  const calibrations = savedMeasurements(current, assembly);
  // The domain decoder normalizes simple-mode geometry. Give it the original
  // base calibration for stationary arms and avoid deriving a TT override
  // from a different rover's dimensions.
  return parseRoboticsProject({
    ...current,
    studioDrive: program,
    studioAssembly: target,
    arduinoSelection:
      rover(assembly) && key(assembly) !== key(target)
        ? { from: key(target), selected: assembly.selected, custom: assembly.garage?.active }
        : undefined,
    arduinoCalibrations: calibrations,
    arduinoRobot: calibrations.user,
    world: { ...current.world, robot: saved?.robot ?? current.world.robot },
  });
}
