import {
  createInitialRoboticsProject,
  prepareStudioDriveProject,
  usesStudioPing,
  type StudioAssemblyDocument as Assembly,
} from '@asa-lab/robotics/document';
import type { SchematicDocument } from '../api';
import { createRoboticsProgramPreset } from './robotics-program-presets';
import {
  ROBOTICS_ARDUINO_SOURCE,
  toRoboticsWebProject,
  type RoboticsProject,
} from './robotics-project';
import { layoutStudioCircuit } from './studio-circuit-layout';
import { projectDrive } from './studio-dynamics';

// Keep the factory recipe small. Geometry, cosmetics and exercises must
// never decide whether a saved sketch or a wire is safe to replace.
function recipe(board: Assembly): Assembly {
  const { selected } = board;
  if (selected !== 'user' && selected !== 'round') throw Error('Выберите TT или N20.');
  const rover = board.rovers?.[selected];
  const slots = [
    'controller',
    'driver',
    'motorLeft',
    'motorRight',
    'sensor',
    'battery',
    'powerSwitch',
  ];
  const parts = Object.fromEntries(
    Object.entries(rover?.parts ?? {}).filter(([slot]) => slots.includes(slot)),
  );
  return {
    version: 1,
    selected,
    arms: {},
    rovers: { [selected]: { parts, powerSwitchOn: rover?.powerSwitchOn !== false } },
  };
}

function starter(project: RoboticsProject, studioAssembly: Assembly): SchematicDocument {
  // Only request the physical diagram. A simple sketch is a separate document,
  // and must never be compiled over the Arduino board's saved program.
  const diagram = prepareStudioDriveProject(
    { ...project, studioAssembly, studioDrive: { active: true, source: '' } },
    projectDrive(project)?.rangeHeight,
    'diagram',
  );
  const circuit = layoutStudioCircuit(toRoboticsWebProject(diagram.project).circuit);
  const board = circuit.components.find((part) => part.id === 'uno');
  if (board) {
    const preset = createRoboticsProgramPreset(
      'safe-rover',
      usesStudioPing({ studioAssembly }) ? 'l298n-ping' : 'l298n',
    );
    board.stateProperties = {
      arduinoCodeMode: preset.mode,
      arduinoSource: preset.source,
      ...(preset.workspaceJson ? { arduinoWorkspace: preset.workspaceJson } : {}),
      arduinoInputPins: [...preset.inputPins],
      arduinoSerialOpen: false,
      arduinoBaudRate: 9600,
    };
  }
  return circuit;
}

// The field owns transient echoes. Ignore board settings or the SPST position
// only when copying those exact settings to the same hardware below.
function comparable(circuit: SchematicDocument, carryBoard: boolean, carrySwitch: boolean) {
  return {
    ...circuit,
    viewport: undefined,
    components: circuit.components.map((part) => {
      if (carryBoard && part.id === 'uno') return { ...part, stateProperties: undefined };
      if (carrySwitch && part.id === 'studio-power-switch')
        return { ...part, state: undefined, stateProperties: undefined };
      if (part.id !== 'sonar') return part;
      const stateProperties = { ...part.stateProperties };
      delete stateProperties.distanceMeters;
      delete stateProperties.echoAvailable;
      return { ...part, stateProperties };
    }),
  };
}

export function withArduinoCircuit(
  current: RoboticsProject,
  next: RoboticsProject,
  canonical: (value: unknown) => string,
): RoboticsProject {
  const assembly = next.studioAssembly;
  if (!assembly || (assembly.selected !== 'user' && assembly.selected !== 'round')) return next;
  const initial = toRoboticsWebProject(createInitialRoboticsProject());
  if (canonical(initial.world.bindings) !== canonical(next.world.bindings)) return next;
  const circuit = current.circuit;
  const expected = current.arduinoPreset ? starter(next, current.arduinoPreset) : initial.circuit;
  if (
    !current.arduinoPreset &&
    circuit.components.find((p) => p.id === 'uno')?.stateProperties?.arduinoSource ===
      ROBOTICS_ARDUINO_SOURCE
  ) {
    expected.components.find((part) => part.id === 'uno')!.stateProperties = {
      arduinoCodeMode: 'text',
      arduinoSource: ROBOTICS_ARDUINO_SOURCE,
      arduinoSerialOpen: true,
      arduinoBaudRate: 9600,
    };
  }
  const arduinoPreset = recipe(assembly);
  const previous = current.arduinoPreset;
  const isMounted = (id: string) => expected.components.some((part) => part.id === id);
  const nextParts = assembly.rovers?.[assembly.selected]?.parts;
  const samePins =
    !!previous &&
    isMounted('uno') &&
    isMounted('studio-l298n') &&
    isMounted('sonar') &&
    nextParts?.controller !== null &&
    nextParts?.driver !== null &&
    nextParts?.sensor !== null &&
    usesStudioPing({ studioAssembly: previous }) === usesStudioPing(next);
  const oldSwitch = circuit.components.find((part) => part.id === 'studio-power-switch');
  const nominal = expected.components.find((part) => part.id === 'studio-power-switch');
  const carrySwitch =
    !!oldSwitch &&
    !!nominal &&
    nextParts?.powerSwitch !== null &&
    oldSwitch.state !== nominal.state;
  const signature = (input: SchematicDocument) =>
    canonical(comparable(input, samePins, carrySwitch));
  if (signature(circuit) !== signature(expected)) return next;
  const standard = starter(next, arduinoPreset);
  const board = samePins && circuit.components.find((part) => part.id === 'uno');
  return {
    ...next,
    arduinoPreset,
    circuit: {
      ...standard,
      viewport: circuit.viewport,
      components: standard.components.map((part) =>
        board && part.id === board.id
          ? board
          : carrySwitch && part.id === oldSwitch.id
            ? oldSwitch
            : part,
      ),
    },
  };
}
