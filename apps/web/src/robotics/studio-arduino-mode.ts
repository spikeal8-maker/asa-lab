import {
  studioRobotGeometry,
  type StudioAssemblyDocument as Assembly,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import { parseRoboticsProject, type RoboticsProject } from './robotics-project';
import { openCopy, standardAssembly } from './studio-garage';
import { withArduinoCircuit } from './studio-arduino-wiring';
import { worldForDrivePack } from './studio-dynamics';

const key = (assembly: Assembly) => assembly.garage?.active ?? assembly.selected;
const rover = (assembly: Assembly) => assembly.selected === 'user' || assembly.selected === 'round';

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
  const calibrations = { ...current.arduinoCalibrations };
  if (previous && rover(previous) && !current.studioDrive?.active && !same) {
    const owner = key(previous);
    if (canonical(current.world.robot) === canonical(studioRobotGeometry(previous))) {
      delete calibrations[owner];
    } else calibrations[owner] = current.world.robot;
  }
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
  return withArduinoCircuit(current, updated, canonical);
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
  const calibrations = { ...current.arduinoCalibrations };
  if (rover(assembly)) {
    const owner = key(assembly);
    if (canonical(current.world.robot) !== canonical(studioRobotGeometry(assembly)))
      calibrations[owner] = current.world.robot;
    else delete calibrations[owner];
  }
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
