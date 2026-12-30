import { standardAssembly } from './studio-garage';
import { assemblyCalibration } from '@asa-lab/robotics/document';
import {
  parseStudioBlockWorkspace,
  studioExampleWorkspace,
  STUDIO_DRIVE_EXAMPLES,
  ev3LoadedRpm,
  studioRobotGeometry,
  type StudioAssemblyDocument,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import {
  createStudioEmptyField,
  type RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';
import { parseRoboticsProject, type RoboticsProject } from './robotics-project';
import { worldForSavedField } from './world';
import library from './assets/studio-lessons.json';

export const studioExamples = library.examples;
export const studioTasks = library.tasks;
export type StudioExample = (typeof studioExamples)[number];
type Model = StudioAssemblyDocument['selected'];

export function exampleWorkspace(
  example: StudioExample,
  model: Model,
  assembly?: StudioAssemblyDocument,
) {
  const legacy = STUDIO_DRIVE_EXAMPLES.find((e) => e.id === example.id);
  const different = model === 'arm-parallel' || model === 'round';
  const workspace =
    legacy && model === 'user'
      ? studioExampleWorkspace(legacy)
      : parseStudioBlockWorkspace(
          JSON.parse(different && example.alternative ? example.alternative : example.program),
        );
  // Editable waits for stock 7.4 V kits on wood (35% TT, 65% N20).
  // Do not compensate changes in payload, power supply or road surface.
  if (
    (model === 'round' || model === 'user') &&
    assembly &&
    assemblyCalibration(assembly, model)?.motor === 'kit' &&
    (example.id === 'v24-forward-time' || example.id === 'v24-reverse-time')
  ) {
    const forward = example.id === 'v24-forward-time';
    const wait = workspace.blocks.blocks.find((b) => b.type === 'robot_start')?.inputs?.DO?.block
      ?.next?.block?.next?.block?.inputs?.TIME?.shadow?.fields;
    if (wait) wait.VALUE = model === 'user' ? (forward ? 2.33 : 1.88) : forward ? 2.81 : 2.255;
  }
  // Studio ships timing for TT and N20 only. For the ASA EV3 preset,
  // derive the wait in the editable example from its own wheel and motor.
  // Never retime an existing program or correct its final position.
  if (model === 'ev3' && (example.id === 'v24-forward-time' || example.id === 'v24-reverse-time')) {
    const distance = example.id === 'v24-forward-time' ? 0.5 : 0.4;
    const robot = studioRobotGeometry({ version: 1, selected: model, arms: {} });
    const drive = workspace.blocks.blocks.find((b) => b.type === 'robot_start')?.inputs?.DO?.block
      ?.next?.block;
    const speed = Number(drive?.inputs?.SPEED?.shadow?.fields?.VALUE);
    const wait = drive?.next?.block?.inputs?.TIME?.shadow?.fields;
    if (wait && speed > 0) {
      const loaded = ev3LoadedRpm(
        speed,
        robot.wheelRadiusMeters,
        createStudioEmptyField().physics.robotMassKg,
      );
      wait.VALUE = (distance * 60) / (2 * Math.PI * robot.wheelRadiusMeters * loaded);
    }
  }
  return workspace;
}
export type FieldSnapshot = Pick<RoboticsWorldDocument, 'initialPose' | 'field'>;
export function openStudioTask(project: RoboticsProject, id: string, scene: FieldSnapshot) {
  const task = studioTasks.find((t) => t.id === id);
  if (!task) throw Error('Это поле не содержит задания.');
  const selected = task.model as Model;
  // Assignments configure the standard robot. Never replace a garage entry
  // with the lesson's selection of chassis, sensors and tool.
  const current = project.studioAssembly
    ? standardAssembly(project.studioAssembly)
    : {
        version: 1 as const,
        selected: 'user' as const,
        arms: {},
      };
  const drive: StudioDriveProgram = project.studioDrive ?? {
    active: true,
    source: '',
    pythonEdited: false,
  };
  const example = studioExamples.find((e) => e.id === task.example);
  const ws = example
    ? exampleWorkspace(example, selected, current)
    : parseStudioBlockWorkspace(JSON.parse(task.program!));
  let studioAssembly: StudioAssemblyDocument = { ...current, selected };
  let studioDrive: StudioDriveProgram = { ...drive, active: true };
  if (selected === 'user') {
    studioAssembly = {
      ...studioAssembly,
      rovers: {
        ...current.rovers,
        user: {
          lineSensorCount: 2,
          ...(current.rovers?.user?.calibration && {
            calibration: current.rovers.user.calibration,
          }),
          ...(id === 'pusher' && { servoLevel: 'upper', servoAngle: 0 }),
        },
      },
    };
    studioDrive = { ...studioDrive, mode: 'blocks', workspace: ws };
  } else {
    const tool = task.tool === 'pen' || task.tool === 'suction' ? task.tool : 'gripper';
    const angles =
      task.startAngles ?? (selected === 'arm-parallel' ? [0, 35, 20, 0] : [0, 35, 70, 0, 0]);
    studioAssembly = {
      ...studioAssembly,
      arms: { ...current.arms, [selected]: { angles, tool, gripper: 0.65, toolActive: false } },
    };
    studioDrive = {
      ...studioDrive,
      armModes: { ...drive.armModes, [selected]: 'blocks' },
      armWorkspaces: { ...drive.armWorkspaces, [selected]: ws },
    };
  }
  return parseRoboticsProject({
    ...project,
    studioAssembly,
    studioDrive,
    world: {
      ...worldForSavedField(project.world, scene.field),
      ...scene,
      robot: studioRobotGeometry(studioAssembly, project.world.robot),
    },
  });
}
