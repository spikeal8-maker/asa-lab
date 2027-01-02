import { openArmStack } from './studio-terminal-stacking';
import { parseStudioText } from './studio-text';
import { standardAssembly } from './studio-garage';
import { withArduinoLessonReturn } from './studio-arduino-mode';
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
  const lesson = buildStudioTask(project, id, scene);
  return lesson.ok ? withArduinoLessonReturn(project, lesson.project) : lesson;
}

function buildStudioTask(project: RoboticsProject, id: string, scene: FieldSnapshot) {
  const task = studioTasks.find((t) => t.id === id);
  const freight = id === 'asa-cargo';
  for (const model of ['arm-parallel', 'arm-articulated', 'arm-articulated-long'] as const) {
    if (id === 'asa-stack-' + model) return openArmStack(project, model, scene);
  }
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
  if (id === 'asa-stack-user' || id === 'asa-stack-round' || id === 'asa-stack-current') {
    const own = id === 'asa-stack-current';
    const model = own
      ? project.studioAssembly?.selected
      : id === 'asa-stack-user'
        ? 'user'
        : 'round';
    if (
      (model !== 'user' && model !== 'round') ||
      (own && project.studioAssembly?.rovers?.[model]?.liftKit !== 'gripper')
    )
      throw Error('Выберите TT или N20 со складским захватом.');
    const studioAssembly: StudioAssemblyDocument =
      own && project.studioAssembly
        ? project.studioAssembly
        : {
            ...current,
            selected: model,
            rovers: {
              ...current.rovers,
              [model]: { liftKit: 'gripper', calibration: { motor: 'kit' } },
            },
          };
    const field = stackField(scene, 1.75);
    // Encoder cutoffs for the stock wheel diameters, including coast after stop().
    // A custom build can edit these in the same graph as the standard kits.
    const [approach, destination] = model === 'round' ? [60, 490] : [35, 292];
    const workspace = parseStudioText(
      `lift(0);
wait(0.65);
drive(12);
while (angle(1) < ${approach} && millis() < 2800) {
  wait(0.01);
}
stop();
wait(0.2);
lift(70);
wait(0.7);
if (load() > 0 && !stuck() && height() >= 60) {
  drive(25);
  while (angle(1) < ${destination} && millis() < 7500) {
    wait(0.01);
  }
  stop();
  wait(0.3);
  lift(0);
  wait(0.6);
}`,
      true,
    );
    return parseRoboticsProject({
      ...project,
      studioAssembly,
      studioDrive: { ...drive, active: true, mode: 'blocks', workspace },
      world: {
        ...worldForSavedField(project.world, field),
        initialPose: scene.initialPose,
        field,
        robot: studioRobotGeometry(studioAssembly, project.world.robot),
      },
    });
  }
  if (freight || id === 'asa-stack-ev3') {
    const field = freight ? scene.field : stackField(scene, 1.745);
    // All three editors use the same editable graph. The lift and the load
    // are observed from the active session, never scripted field motion.
    const workspace = parseStudioText(
      !freight
        ? `lift(0);
wait(0.35);
drive(12);
while (angle(1) < 25 && millis() < 2200) {
  wait(0.01);
}
stop();
lift(70);
wait(0.55);
if (load() > 0 && !stuck() && height() >= 60) {
  drive(25);
  while (angle(1) < 337 && millis() < 6400) {
    wait(0.01);
  }
  stop();
  wait(0.4);
  lift(0);
  wait(0.55);
  drive(-16);
  wait(0.45);
  stop();
  wait(0.4);
}`
        : `lift(0);
wait(0.3);
drive(12);
while (angle(1) < 20 && millis() < 1300) {
  wait(0.01);
}
stop();
lift(70);
wait(0.4);
if (load() > 0 && !stuck() && height() >= 60) {
  drive(45);
  while (angle(1) < 310 && millis() < 4000) {
    wait(0.01);
  }
  stop();
  wait(0.4);
  lift(0);
  wait(0.5);
}`,
      true,
    );
    const studioAssembly: StudioAssemblyDocument = {
      ...current,
      selected: 'ev3',
      ev3Calibration: project.studioAssembly?.ev3Calibration ?? { motor: 'kit' },
    };
    return parseRoboticsProject({
      ...project,
      studioAssembly,
      studioDrive: { ...drive, active: true, mode: 'blocks', workspace },
      world: {
        ...worldForSavedField(project.world, field),
        ...scene,
        field,
        robot: studioRobotGeometry(studioAssembly, project.world.robot),
      },
    });
  }
  if (!task) throw Error('Это поле не содержит задания.');
  const selected = task.model as Model;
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

function stackField(scene: FieldSnapshot, cargoX: number) {
  // Two free crates, no attachment to the floor or to each other.
  return {
    ...scene.field,
    bodies: (scene.field.bodies ?? []).map((body) => {
      if (body.id === 'cargo') return { ...body, xMeters: cargoX, label: 'Жёлтый ящик 60 г' };
      if (body.id === 'target')
        return {
          ...body,
          label: 'Синий ящик 60 г',
          fixed: false,
          xMeters: 1.91,
          widthMeters: 0.04,
          depthMeters: 0.04,
          heightMeters: 0.04,
          massKg: 0.06,
        };
      return body;
    }),
  };
}
