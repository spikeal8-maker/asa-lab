export {
  assemblyCalibration,
  drivePoint,
  kitName,
  kitMotor,
  tyrePoint,
  type StudioDriveCalibration,
  type DrivePoint,
} from './studio-calibration.js';
export {
  rangeSockets,
  rearLineCount,
  rearProbe,
  socketReading,
  usesStudioPing,
  pingRangeError,
  studioRangeReading,
} from './studio-range.js';
import { studioRobotGeometry } from './studio-geometry.js';
export {
  studioAxleError,
  alignStudioAxle,
  studioRobotGeometry,
  STUDIO_EV3_ROBOT,
} from './studio-geometry.js';
import {
  parseElectronicsEngineDocument,
  type ElectronicsEngineDocument,
} from '@asa-lab/electronics/engine';
import {
  decodeSavedRoboticsField,
  parseRoboticsWorldDocument,
  type RoboticsWorldDocument,
} from './world.js';
import {
  createRoboticsWorldDocument,
  decodeRobotCalibration,
  extendRoboticsWorld,
  isRoboticsWorldV3,
} from './world-document.js';
import { STUDIO_DRIVE_MAX_SOURCE_LENGTH, type StudioDriveProgram } from './studio-drive.js';
import { parseStudioBlockWorkspace } from './studio-blocks.js';
import { parseStudioAssembly, type StudioAssemblyDocument } from './studio-assembly.js';
import { parseArduinoState, type ArduinoState } from './studio-arduino.js';

export {
  parseStudioAssembly,
  STUDIO_N20_ROBOT,
  STUDIO_ARM_SENSORS,
  STUDIO_ARM_TOOLS,
  STUDIO_ASSEMBLY_PARTS,
  type StudioGripCalibration,
  type StudioArmSensor,
  type StudioArmTool,
  type StudioAssemblyDocument,
} from './studio-assembly.js';

export { studioSteps, isStudioStep } from './studio-steps.js';
export { createLessonMachine, type LessonInput } from './studio-lesson-runtime.js';
export { createInitialRoboticsProject, createStudioRoboticsProject } from './default-project.js';
export {
  STUDIO_DRIVE_EXAMPLES,
  studioExampleWorkspace,
  type StudioDriveExample,
} from './studio-examples.js';
export {
  generateStudioSimple,
  studioFieldOptions,
  lessonKeys,
  lessonVariables,
  hasLessonBlocks,
  editedStudioLesson,
  createStudioBlockWorkspace,
  checkStudioTextWorkspace,
  generateStudioBlockCpp,
  generateStudioBlockPython,
  parseStudioBlockWorkspace,
  type StudioBlockWorkspace,
} from './studio-blocks.js';
export {
  prepareStudioDriveProject,
  studioHardwareError,
  studioRoverAssemblyError,
  STUDIO_DRIVE_EXAMPLE,
  STUDIO_EV3_MARK_EXAMPLE,
  STUDIO_SONAR_DRIVE_EXAMPLE,
  STUDIO_DRIVE_MAX_SOURCE_LENGTH,
  type StudioDriveProgram,
} from './studio-drive.js';
export { createStudioMotion } from './studio-motion.js';
export {
  STUDIO_MOTION_RPM,
  nominalMotor,
  studioPowerForSpeed,
  ev3LoadedRpm,
} from './studio-motor.js';
export {
  createStudioArmPlayback,
  parseStudioArmProgram,
  type StudioArmProgram,
} from './studio-arm-program.js';
export type { RoboticsWorldDocument } from './world.js';

/** Authored source only. Project Core owns identity, title, rights and revision. */
export interface RoboticsProject extends ArduinoState {
  readonly studioAssembly?: StudioAssemblyDocument;
  /** Manual calibration, parked while Studio drives the actual CAD chassis. */
  readonly arduinoRobot?: RoboticsWorldDocument['robot'];
  readonly schemaVersion: 2 | 3;
  /** Legacy local-document label, independent of the account Project.title. */
  readonly title: string;
  readonly circuit: ElectronicsEngineDocument;
  readonly world: RoboticsWorldDocument;
  readonly studioDrive?: StudioDriveProgram;
}

export type RoboticsProjectParseResult =
  | { readonly ok: true; readonly project: RoboticsProject }
  | { readonly ok: false; readonly message: string };

/** Save validates editable source; readiness of bindings/programs belongs to Run. */
export function parseRoboticsProject(value: unknown): RoboticsProjectParseResult {
  try {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new Error('Некорректный проект робототехники.');
    const source = value as Record<string, unknown>;
    if (source.schemaVersion !== 1 && source.schemaVersion !== 2 && source.schemaVersion !== 3)
      throw new Error('Эта версия проекта робототехники не поддерживается.');
    if (source.schemaVersion === 2 || source.schemaVersion === 3) {
      const scene = source.world as Partial<RoboticsWorldDocument> | null;
      if (
        !scene ||
        (source.schemaVersion === 2
          ? scene.physicsProfile !== 'kinematic-rover-discs-v1'
          : !isRoboticsWorldV3(scene as RoboticsWorldDocument)) ||
        !Array.isArray(scene.field?.balls) ||
        !Array.isArray(scene.field?.floorMarks)
      )
        throw new Error('Проект повреждён: отсутствуют обязательные данные поля.');
    }
    if (typeof source.title !== 'string' || source.title.trim() === '' || source.title.length > 80)
      throw new Error('Название проекта должно содержать от 1 до 80 символов.');
    const world = parseRoboticsWorldDocument(source.world);
    if (!world.ok) return world;
    if ((source.schemaVersion === 3) !== isRoboticsWorldV3(world.world))
      throw new Error('Версия проекта и физический профиль поля не совпадают.');
    const electrical = parseElectronicsEngineDocument(source.circuit);
    if (!electrical.ok) return { ok: false, message: `Схема: ${electrical.message}` };
    const circuit = structuredClone(electrical.document);
    let studioDrive: StudioDriveProgram | undefined;
    if (source.studioDrive !== undefined) {
      const drive = source.studioDrive as Partial<StudioDriveProgram> | null;
      if (
        !drive ||
        typeof drive !== 'object' ||
        Array.isArray(drive) ||
        typeof drive.active !== 'boolean' ||
        typeof drive.source !== 'string' ||
        drive.source.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH ||
        (drive.pythonEdited !== undefined && typeof drive.pythonEdited !== 'boolean') ||
        (drive.cppSource !== undefined &&
          (typeof drive.cppSource !== 'string' ||
            drive.cppSource.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH)) ||
        (drive.cppEdited !== undefined && typeof drive.cppEdited !== 'boolean') ||
        (drive.mode === 'cpp' && typeof drive.cppSource !== 'string') ||
        (drive.mode !== undefined &&
          drive.mode !== 'blocks' &&
          drive.mode !== 'python' &&
          drive.mode !== 'cpp') ||
        (drive.mode === 'blocks' && !drive.workspace)
      )
        throw new Error('Некорректный документ простой программы.');
      const armModes: NonNullable<StudioDriveProgram['armModes']> = {};
      if (drive.armModes !== undefined) {
        if (!drive.armModes || typeof drive.armModes !== 'object' || Array.isArray(drive.armModes))
          throw Error('Проверьте режимы манипуляторов.');
        for (const [id, mode] of Object.entries(drive.armModes)) {
          if (
            (id !== 'arm-parallel' && id !== 'arm-articulated' && id !== 'arm-articulated-long') ||
            (mode !== 'blocks' && mode !== 'poses' && mode !== 'python' && mode !== 'cpp')
          )
            throw Error('Проверьте режим манипулятора.');
          armModes[id] = mode;
        }
      }
      const armText: NonNullable<StudioDriveProgram['armText']> = {};
      if (drive.armText !== undefined) {
        if (!drive.armText || typeof drive.armText !== 'object' || Array.isArray(drive.armText))
          throw Error('Проверьте программы манипулятора.');
        for (const [id, drafts] of Object.entries(drive.armText)) {
          if (
            (id !== 'arm-parallel' && id !== 'arm-articulated' && id !== 'arm-articulated-long') ||
            !drafts ||
            typeof drafts !== 'object' ||
            Array.isArray(drafts)
          )
            throw Error('Проверьте модель манипулятора.');
          const languages: NonNullable<(typeof armText)[typeof id]> = {};
          for (const [language, text] of Object.entries(drafts)) {
            if (language === 'pythonBlocks' || language === 'cppBlocks') {
              languages[language] = parseStudioBlockWorkspace(text);
              continue;
            }
            if (
              (language !== 'python' && language !== 'cpp') ||
              typeof text !== 'string' ||
              text.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH
            )
              throw Error('Проверьте текст программы манипулятора.');
            languages[language] = text;
          }
          armText[id] = languages;
        }
      }
      const armWorkspaces: NonNullable<StudioDriveProgram['armWorkspaces']> = {};
      if (drive.armWorkspaces !== undefined) {
        if (
          !drive.armWorkspaces ||
          typeof drive.armWorkspaces !== 'object' ||
          Array.isArray(drive.armWorkspaces)
        )
          throw Error('Проверьте программы манипуляторов.');
        for (const [id, ws] of Object.entries(drive.armWorkspaces)) {
          if (id !== 'arm-parallel' && id !== 'arm-articulated' && id !== 'arm-articulated-long')
            throw Error('Неизвестная модель манипулятора.');
          armWorkspaces[id] = parseStudioBlockWorkspace(ws);
        }
      }
      if (
        drive.savedFields !== undefined &&
        (!Array.isArray(drive.savedFields) || drive.savedFields.length > 8)
      )
        throw Error('В проекте можно хранить до восьми полей.');
      const savedFields = drive.savedFields?.map((item) => {
        try {
          return decodeSavedRoboticsField(world.world, item);
        } catch (error) {
          throw Error(
            'Сохранённое поле повреждено. ' +
              (error instanceof Error ? error.message : 'Проверьте параметры поля.'),
            { cause: error },
          );
        }
      });
      studioDrive = {
        ...(drive.pythonBlocks === undefined
          ? {}
          : { pythonBlocks: parseStudioBlockWorkspace(drive.pythonBlocks) }),
        ...(drive.cppBlocks === undefined
          ? {}
          : { cppBlocks: parseStudioBlockWorkspace(drive.cppBlocks) }),
        ...(savedFields ? { savedFields } : {}),
        ...(drive.armText ? { armText } : {}),
        ...(drive.armModes ? { armModes } : {}),
        ...(drive.armWorkspaces ? { armWorkspaces } : {}),
        active: drive.active,
        source: drive.source,
        ...(drive.cppSource === undefined ? {} : { cppSource: drive.cppSource }),
        ...(drive.cppEdited === undefined ? {} : { cppEdited: drive.cppEdited }),
        ...(drive.pythonEdited === undefined ? {} : { pythonEdited: drive.pythonEdited }),
        ...(drive.mode === undefined ? {} : { mode: drive.mode }),
        ...(drive.workspace === undefined
          ? {}
          : { workspace: parseStudioBlockWorkspace(drive.workspace) }),
      };
    }
    const studioAssembly =
      source.studioAssembly !== undefined
        ? parseStudioAssembly(source.studioAssembly)
        : studioDrive?.active
          ? // Early simple projects ran on four AA cells even though their inspector
            // showed the newer pack. Materialise that choice before any part edit.
            parseStudioAssembly({
              version: 1,
              selected: 'user',
              arms: {},
              rovers: { user: { parts: { battery: 'battery-4aa' } } },
            })
          : undefined;
    // Legacy files could select EV3 or N20 while retaining the TT chassis.
    const standardTT = createRoboticsWorldDocument().robot;
    const legacyRound =
      studioAssembly?.selected === 'round' &&
      (Object.keys(standardTT) as (keyof typeof standardTT)[]).every(
        (k) => world.world.robot[k] === standardTT[k],
      );
    const normalized =
      studioAssembly && (studioDrive?.active || legacyRound)
        ? parseRoboticsWorldDocument({
            ...world.world,
            robot: studioRobotGeometry(studioAssembly, world.world.robot),
          })
        : world;
    if (!normalized.ok) return normalized;
    const arduinoRobot =
      studioDrive?.active && source.arduinoRobot !== undefined
        ? decodeRobotCalibration(source.arduinoRobot)
        : studioDrive?.active &&
            studioAssembly?.selected === 'user' &&
            (Object.keys(standardTT) as (keyof typeof standardTT)[]).some(
              (k) => world.world.robot[k] !== normalized.world.robot[k],
            )
          ? world.world.robot
          : undefined;
    return {
      ok: true,
      project: {
        schemaVersion: source.schemaVersion === 3 ? 3 : 2,
        title: source.title,
        circuit: { ...circuit, simulation: { ...circuit.simulation, running: false } },
        world: normalized.world,
        ...(studioAssembly ? { studioAssembly } : {}),
        ...parseArduinoState(source, studioAssembly, studioDrive?.active),
        ...(arduinoRobot ? { arduinoRobot } : {}),
        ...(studioDrive ? { studioDrive } : {}),
      },
    };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error ? error.message : 'Не удалось прочитать проект робототехники.',
    };
  }
}

/** Only an explicit editor action upgrades legacy source. Server validation never calls this. */
export function upgradeRoboticsProjectToV3(project: RoboticsProject): RoboticsProject {
  if (project.schemaVersion === 3) return structuredClone(project);
  const upgraded = {
    ...structuredClone(project),
    schemaVersion: 3 as const,
    world: extendRoboticsWorld(project.world, 'educational'),
  };
  const parsed = parseRoboticsProject(upgraded);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.project;
}

export { warehouseParts, liftTravel, openGap } from './studio-warehouse-lift.js';
