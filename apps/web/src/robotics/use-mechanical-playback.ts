import { assemblyPoint } from './studio-calibration';
import { parseStudioProgram, studioKeyCode } from './studio-text';
import { armExecutable, checkArmInputs } from './studio-program-dock';
import { readArmSensor } from './studio-arm-sensors';
import { rangeMount, projectDrive, driveAssembly, studioMotorSupply } from './studio-dynamics';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  lessonKeys,
  rangeSockets,
  rearLineCount,
  socketReading,
  createLessonMachine,
  type LessonInput,
  hasLessonBlocks,
  parseStudioBlockWorkspace,
  editedStudioLesson,
  createStudioArmPlayback,
  STUDIO_MOTION_RPM,
  studioPowerForSpeed,
  type StudioBlockWorkspace,
  pingRangeError,
  studioRoverAssemblyError,
  usesStudioPing,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { fieldSurface, usesAssemblyMass } from '@asa-lab/robotics/world-document';
import { createJointDrive, createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import { studioLineProbe } from './studio-line-probe';
import { sampleEv3Floor } from './studio-ev3-preview';
import {
  createRoboticsWorldState,
  measureRoboticsDistance,
  type RoboticsWorldState,
} from './world';
import type { RoboticsProject } from './robotics-project';
import type { SimulationPacing } from '../electronics/simulation-pacing';

import {
  getManipulatorDimensionsV21,
  MANIPULATOR_LIMITS,
  type ArmConfig,
} from './studio-arm-model.js';
import { armTable } from './studio-arm-contact';
import { studioArmConfig } from './studio-arm-config';
const tick = 5000;

function settling(state: RoboticsWorldState) {
  // Reaching a pose can take the entire step. Let the drive brake before
  // freezing the last sample, even if the angle already matches its target.
  if (
    state.joints?.some(
      (j) => Math.abs(j.rate) > 1e-6 || (!j.blocked && Math.abs(j.degrees - j.target) > 0.005),
    )
  )
    return true;
  if (state.movingIn3D) return true;
  // A locked wheel can still slide. Preserve the descent or rollover after
  // the last instruction until the chassis itself has come to rest.
  if (
    state.chassis &&
    state.drive &&
    state.robotVelocity &&
    (Math.hypot(
      state.robotVelocity.velocityXMetersPerSecond,
      state.robotVelocity.velocityYMetersPerSecond,
      state.chassis.velocityZMetersPerSecond,
    ) > 0.001 ||
      Math.hypot(...state.chassis.spin) > 0.015)
  )
    return true;
  const lift = state.drive?.lift;
  if (lift && lift.target !== lift.degrees && !lift.blocked) return true;
  if (state.grasp && state.movingIn3D === undefined)
    return !!state.bodies?.some(
      (b) =>
        b.id !== state.grasp?.id &&
        ((b.elevationMeters ?? 0) > 0 ||
          Math.hypot(b.velocityXMetersPerSecond, b.velocityYMetersPerSecond) > 0.001),
    );
  return (
    !!state.drive && Math.max(Math.abs(state.drive.left.rpm), Math.abs(state.drive.right.rpm)) > 0.1
  );
}
// The active editor determines the input only. Never fall through to an
// Arduino sketch (or a previous workspace) after a text edit or parse error.
function lessonProgram(project: RoboticsProject) {
  const d = project.studioDrive,
    id = project.studioAssembly?.selected;
  if (!d?.active || !id) return;
  if (id.startsWith('arm-')) return { workspace: armExecutable(project.studioAssembly, d) };
  if (d.mode === 'blocks') {
    if (!d.workspace) throw Error('Откройте блоки программы.');
    return { workspace: parseStudioBlockWorkspace(d.workspace), standalone: true };
  }
  const cpp = d.mode === 'cpp';
  const text = cpp ? d.cppSource : d.source;
  if (!text?.trim()) throw Error('Введите программу.');
  // Round-trip exported lessons with their input bindings and block IDs.
  // editedStudioLesson validates every token against the live source.
  for (const graph of [cpp ? d.cppBlocks : d.pythonBlocks, d.workspace]) {
    if (!graph) continue;
    try {
      if (!hasLessonBlocks(graph)) continue;
      const lesson = editedStudioLesson(graph, text, cpp);
      if (lesson) return { workspace: lesson };
    } catch {
      // A broken inactive stack must not prevent parsing the active text.
    }
  }
  return parseStudioProgram(text, cpp);
}
export function isMechanical(project: RoboticsProject) {
  return !!project.studioDrive?.active && !!project.studioAssembly;
}
// The sweep uses the pivot, height and orientation of the installed SG90.
export function hasStudioPusher(project: Pick<RoboticsProject, 'world' | 'studioAssembly'>) {
  const assembly = project.studioAssembly;
  const rover = assembly?.rovers?.user;
  return (
    assembly?.selected === 'user' &&
    rover?.powerSwitchOn !== false &&
    rover?.accessoryPowerOn !== false &&
    (rover?.parts?.['servo'] === undefined || rover.parts['servo'] === 'servo-sg90') &&
    !!projectDrive({ ...project, studioDrive: { active: true } })?.pusher
  );
}
export function canTestPusher(project: RoboticsProject) {
  return (
    !!project.studioDrive?.active &&
    project.studioAssembly?.rovers?.user?.servoLevel === 'upper' &&
    hasStudioPusher(project) &&
    project.world.field.obstacles.some((item) => item.appearance?.variantId === 'cup-support')
  );
}

function poweredChassis(project: RoboticsProject) {
  const a = project.studioAssembly;
  const drive =
    project.world.physicsProfile === 'rigid-body-2d-v1' ? driveAssembly(a) : projectDrive(project);
  const supply = a && studioMotorSupply(a);
  return drive && supply !== undefined ? { ...drive, motorSupplyVolt: supply } : drive;
}
/** Test the pusher on the same field as the program. Only Reset replaces the ball. */
export function createPusherSession(
  project: RoboticsProject,
  experiment: MechanicalExperiment = {},
) {
  if (!canTestPusher(project))
    throw new Error('Для опыта нужен верхний толкатель SG90 и поле с чашкой.');
  const assembly = project.studioAssembly!;
  const runtime = (experiment.runtime ??= createRoboticsRuntime(
    project.world,
    project.world.physicsProfile === 'rigid-body-3d-v1' ? 'user' : undefined,
    poweredChassis(project),
    assemblyPoint(
      assembly,
      project.world.physics,
      project.world.field.surface,
      project.world.field.surfaceTuning,
    ),
  ));
  if (!runtime.sweepUpperServo) throw new Error('Откройте поле с расширенной физикой.');
  let shown = experiment.shown ?? assembly;
  let state = runtime.read(),
    elapsed = 0,
    angle = shown.rovers?.user?.servoAngle ?? 0,
    returning = angle > 0;
  const origin = state.atMicroseconds;
  return (us: number) => {
    while (!state.haltReason && elapsed + tick <= Math.min(us, 2000000)) {
      const delta = (tick / 1e6) * 500;
      const next = returning ? Math.max(0, angle - delta) : Math.min(110, angle + delta);
      if (next === 0) returning = false;
      if (next !== angle) {
        runtime.sweepUpperServo!(angle, next);
        angle = next;
        shown = {
          ...assembly,
          rovers: { ...assembly.rovers, user: { ...assembly.rovers?.user, servoAngle: angle } },
        };
      }
      elapsed += tick;
      state = runtime.advance({ atMicroseconds: origin + elapsed, leftRpm: 0, rightRpm: 0 });
    }
    experiment.state = state;
    experiment.shown = shown;
    return { state, assembly: shown, finished: elapsed >= 2000000 || !!state.haltReason };
  };
}

export function studioLineReading(
  assembly: StudioAssemblyDocument,
  pose: RoboticsWorldState['pose'],
  field: RoboticsProject['world']['field'],
  index: number,
  chassis?: RoboticsWorldState['chassis'],
  rear = 0,
) {
  const point = studioLineProbe(assembly, pose, field, index, chassis, rear);
  if (point === null) return { kind: 'outside' as const };
  return point ? sampleEv3Floor(field, point) : undefined;
}
function reflectance(reading: ReturnType<typeof sampleEv3Floor>) {
  if (reading.kind === 'outside') return 1023;
  const rgb = parseInt(reading.color.slice(1), 16);
  return Math.round(
    ((0.299 * (rgb >> 16) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255)) * 1023) / 255,
  );
}
export function lineInstrument(
  assembly: StudioAssemblyDocument,
  pose: RoboticsWorldState['pose'],
  field: RoboticsProject['world']['field'],
  index: number,
  chassis?: RoboticsWorldState['chassis'],
  rear = 0,
) {
  const value = studioLineReading(assembly, pose, field, index, chassis, rear);
  if (!value) return;
  return {
    port: assembly.selected === 'ev3' ? (index === 0 ? 'S3' : 'S2') : 'Л' + (index + 1),
    color: value.kind === 'outside' ? undefined : value.color,
    mark: value.kind === 'mark',
    level: reflectance(value),
  };
}
// PING out of range interlocks wheel motion. A stationary program can
// still inspect the no-echo sentinel (999 cm / zero pulse width).
function drivesWheels(ws: StudioBlockWorkspace) {
  function drives(node?: StudioBlockWorkspace['blocks']['blocks'][number]): boolean {
    for (let b = node; b; b = b.next?.block) {
      if (b.enabled === false || b.disabledReasons?.length) continue;
      if (
        /^robot_(motors?|wheels|turn)$|^lesson_(wheel|pin_write|go|back|left|right)(?:_s)?$/.test(
          b.type,
        )
      )
        return true;
      if (Object.values(b.inputs ?? {}).some((c) => drives(c.block))) return true;
    }
    return false;
  }
  return ws.blocks.blocks.some(
    (root) => (root.type === 'robot_start' || root.type === 'robot_forever') && drives(root),
  );
}

// The physical experiment outlives each program. Its objects stay in the
// existing solver, including their 3D orientation, tyre loads and fork state.
// Only the authored field or assembly (or an explicit Reset) replaces it.
export interface MechanicalExperiment {
  runtime?: ReturnType<typeof createRoboticsRuntime>;
  armTable?: ReturnType<typeof armTable>;
  state?: RoboticsWorldState;
  shown?: StudioAssemblyDocument;
}
export function createMechanicalSession(
  project: RoboticsProject,
  input: LessonInput = { keys: new Set() },
  print?: (message: string, newline?: boolean) => void,
  onStep?: (id: string | undefined) => void,
  experiment: MechanicalExperiment = {},
) {
  const { studioDrive, studioAssembly: assembly, world } = project;
  const dynamics = poweredChassis(project);
  const program = lessonProgram(project);
  const graph = program?.workspace;
  if (!studioDrive?.active || !assembly || (assembly.selected === 'user' && !graph))
    throw new Error('Выберите модель и простой режим.');
  const model = assembly.selected;
  let state = experiment.runtime?.read() ?? experiment.state ?? createRoboticsWorldState(world);
  const origin = state.atMicroseconds;
  const poseAssembly = experiment.shown ?? assembly;
  const contact = model.startsWith('arm-')
    ? (experiment.armTable ??= armTable(project))
    : undefined;
  const arm =
    model === 'arm-articulated' || model === 'arm-articulated-long' || model === 'arm-parallel'
      ? studioArmConfig(model, poseAssembly.arms[model])
      : undefined;
  const motors =
    arm &&
    createJointDrive({
      ...getManipulatorDimensionsV21(arm),
      kind: arm.kind,
      angles: arm.angles,
      limits: MANIPULATOR_LIMITS,
    });
  let measuredArm = arm;
  let opening = arm?.gripper ?? 0;
  let jawsMoving = false;
  function moveArm(command: ArmConfig, elapsed: number) {
    const dt = (elapsed - state.atMicroseconds) / 1e6;
    const joints = motors!(
      command.angles,
      command.tool,
      state.grasp?.id ? state.grasp.massKg : 0,
      dt,
      state.jointReactionsNm,
    );
    const gap = command.gripper - opening;
    const travel = dt * 2.5;
    opening = Math.abs(gap) <= travel ? command.gripper : opening + Math.sign(gap) * travel;
    const actual = { ...command, angles: joints.map((j) => j.degrees), gripper: opening };
    measuredArm = actual;
    const result = contact!(state, actual, elapsed);
    state = { ...result, joints };
    if (result.grasp?.opening !== undefined) opening = result.grasp.opening;
    jawsMoving = result.grasp?.opening === undefined && Math.abs(opening - command.gripper) > 1e-6;
    return {
      angles: actual.angles,
      gripper: opening,
      tool: command.tool,
      toolActive: command.toolActive,
      sensors: command.sensors,
    };
  }
  if (arm && !state.penTrace) state = { ...state, trail: [] };
  if (graph) {
    const rover = model === 'user' || model === 'round' ? assembly.rovers?.[model] : undefined;
    const error = studioRoverAssemblyError(project, 'mechanical');
    if (error) throw Error(error);
    const ws = graph;
    if (arm) checkArmInputs(ws, arm.angles.length, arm.sensors);
    const sample = (index: number) => {
      const value = studioLineReading(
        assembly,
        state.pose,
        world.field,
        index,
        state.chassis,
        rearLineCount(world, assembly),
      );
      if (!value) throw Error('Для этой программы установите датчик линии № ' + (index + 1) + '.');
      return value;
    };
    const point = assemblyPoint(
      assembly,
      world.physics,
      world.field.surface,
      world.field.surfaceTuning,
    );
    const runtime =
      experiment.runtime ??
      createRoboticsRuntime(
        world,
        model === 'ev3' || model === 'round' || model === 'user' ? model : undefined,
        dynamics,
        point,
        assembly.ev3S2,
      );
    if (!arm) experiment.runtime = runtime;
    let liftCommand: number | undefined;
    let servoAngle = model === 'user' ? (poseAssembly.rovers?.user?.servoAngle ?? 0) : 0,
      servoTarget = servoAngle;
    const servoEnabled = hasStudioPusher(project) && !!runtime.sweepUpperServo;
    const ping = usesStudioPing(project);
    const interlock = ping && drivesWheels(ws);
    const motorPhysics =
      world.physicsProfile === 'rigid-body-3d-v1' || world.physicsProfile === 'rigid-body-2d-v1';
    const massPerMotor = world.physics
      ? dynamics
        ? (usesAssemblyMass(world.physics) ? dynamics.mass : world.physics.robotMassKg) /
          (2 * (dynamics.axleOffsets?.length ?? 1))
        : world.physics.robotMassKg / 2
      : 0;
    // Reflected inertia m*r² divided by the torque/speed slope, plus drive lag.
    // Only the approach controller anticipates braking. No pose correction.
    const leadSeconds =
      point && !point.legacy && point.stallMilliNm > 0
        ? 0.08 +
          (massPerMotor * world.robot.wheelRadiusMeters ** 2 * ((point.freeRpm * Math.PI) / 30)) /
            (point.stallMilliNm / 1000)
        : undefined;
    const powerForSpeed =
      motorPhysics &&
      (model === 'ev3' ||
        (dynamics?.motorSupplyVolt !== undefined && (model === 'user' || model === 'round'))) &&
      world.physics
        ? studioPowerForSpeed(
            model,
            dynamics?.motorSupplyVolt ?? 0,
            massPerMotor,
            world.robot.wheelRadiusMeters,
            world.physics.driveMode === 'ideal',
            point
              ? point.rolling / 0.025
              : fieldSurface(world.field.surface ?? 'wood', world.field.surfaceTuning)
                  .resistanceMultiplier,
            point ?? world.physics.motors?.[model],
            !!point && !point.legacy,
          )
        : undefined;
    const sampleField = () =>
      measureRoboticsDistance(
        world,
        state.pose,
        state.balls,
        state.bodies,
        rangeMount(assembly, dynamics),
        state.chassis,
        true,
      );
    // A PING sample is checked on the exact step that produced the pose. Keep
    // that sample for the next instruction rather than casting a second ray.
    let pending = interlock ? sampleField() : undefined;
    const initialError = pending && pingRangeError(pending);
    if (initialError) throw new Error(initialError);
    const machine = createLessonMachine(ws, {
      powerForSpeed,
      leadSeconds,
      allowKeyBindings: !arm && 'standalone' in program && program.standalone === true,
      holdOutputs:
        program && 'holdOutputs' in program && program.holdOutputs
          ? true
          : !arm
            ? 'instant'
            : false,
      onStep,
      chassis: world.robot,
      drive: () => state.drive,
      rover: model === 'user' || model === 'round',
      ping,
      ...(servoEnabled
        ? {
            servoRead: () => servoAngle,
            servo: (degrees: number) => {
              if (!Number.isFinite(degrees) || degrees < 0 || degrees > 180)
                throw Error('Для толкателя задайте угол от 0 до 180°.');
              servoTarget = degrees;
            },
          }
        : {}),
      ...(model === 'ev3' && runtime.setLift
        ? {
            lift: (degrees: number) => {
              runtime.setLift!(degrees);
              liftCommand = degrees;
            },
          }
        : {}),
      input,
      measuredRpm:
        powerForSpeed &&
        world.physics?.driveMode !== 'ideal' &&
        (model === 'user' || model === 'round' || model === 'ev3')
          ? point?.freeRpm || world.physics?.motors?.[model]?.freeRpm
          : undefined,
      rpm: model === 'ev3' || model === 'round' || model === 'user' ? STUDIO_MOTION_RPM[model] : 0,
      ...(arm
        ? {
            arm: {
              angles: arm.angles,
              tool: arm.tool,
              gripper: arm.gripper,
              toolActive: arm.toolActive,
              sensors: arm.sensors,
            },
          }
        : {}),
      ...(print ? { print } : {}),
      ...(arm
        ? {
            color: (channel: string) =>
              readArmSensor(world, state, measuredArm!, 'color').rgb[
                channel === 'R' ? 0 : channel === 'G' ? 1 : 2
              ],
          }
        : {}),
      distance: (port = 1) => {
        if (port !== 1) {
          const mount = rangeSockets(world, assembly).find((m) => m.port === port);
          if (!mount?.enabled)
            throw Error('Подключите дальномер к разъёму Д' + port + ' в сборке робота.');
          const value = socketReading(world, mount, state);
          if (value.status === 'invalid') throw Error(value.message);
          return value.status === 'ok' ? value.distanceMeters * 100 : 999;
        }
        if (measuredArm) return readArmSensor(world, state, measuredArm, 'distance').cm;
        if (rover?.parts?.sensor === null)
          throw Error(
            'Для этой программы установите дальномер Д1 или выберите подключённый разъём.',
          );
        const range = pending ?? sampleField();
        if (range.status === 'no-echo' || (ping && range.status === 'ok' && pingRangeError(range)))
          return 999;
        if (range.status !== 'ok') throw Error(range.message);
        return range.distanceMeters * 100;
      },
      ...(model === 'ev3'
        ? {
            ev3Color: () => {
              const reading = sample(0);
              if (reading.kind === 'outside')
                throw Error('Датчик S3 не видит поле. Проверьте положение EV3.');
              return reading.color;
            },
          }
        : {}),
      mark: () => sample(0).kind === 'mark',
      reflection: (index) => reflectance(sample(index)),
    });
    let elapsed = -tick,
      finished = false,
      shown = poseAssembly;
    return (us: number) => {
      // A manual stop or recovery can change the chassis between ticks.
      if (experiment.state && experiment.state !== state) {
        state = experiment.state;
        if (interlock) pending = sampleField();
      }
      while (!finished && elapsed + tick <= us) {
        elapsed += tick;
        const step = machine.step(elapsed === 0 ? 0 : tick / 1e6);
        if (step.arm && arm) {
          const actual = moveArm(
            {
              ...arm,
              ...step.arm,
              sensors: arm.sensors,
              targets: step.arm.angles,
              targetGripper: step.arm.gripper,
            },
            origin + elapsed,
          );
          shown = { ...assembly, arms: { ...assembly.arms, [model]: actual } };
        } else {
          if (elapsed > 0 && servoAngle !== servoTarget) {
            const limit = (500 * tick) / 1e6;
            const next = servoAngle + Math.min(limit, Math.max(-limit, servoTarget - servoAngle));
            runtime.sweepUpperServo!(servoAngle, next);
            servoAngle = next;
            shown = { ...assembly, rovers: { ...assembly.rovers, user: { ...rover, servoAngle } } };
          }
          state = runtime.advance({
            atMicroseconds: origin + elapsed,
            leftRpm: step.leftRpm,
            rightRpm: step.rightRpm,
          });
          if (interlock && !state.haltReason) {
            pending = sampleField();
            const error = pingRangeError(pending);
            if (error) state = { ...state, haltReason: error };
          }
        }
        finished =
          (step.finished &&
            !jawsMoving &&
            servoAngle === servoTarget &&
            // At t=0 no tyre has been loaded yet. Even an immediate stop on
            // a grade may start a descent, slip or rollover on the first step.
            !(
              elapsed === 0 &&
              (liftCommand !== undefined ||
                (!arm &&
                  state.chassis &&
                  Math.hypot(state.chassis.rotation[0], state.chassis.rotation[1]) > 1e-8))
            ) &&
            !settling(state)) ||
          !!state.haltReason;
      }
      experiment.state = state;
      experiment.shown = shown;
      return { assembly: shown, state, finished };
    };
  }
  if (model !== 'round' && model !== 'ev3' && model !== 'user') {
    const program = createStudioArmPlayback({ ...assembly, arms: poseAssembly.arms });
    let elapsed = -tick,
      shown = poseAssembly,
      finished = false;
    return (us: number) => {
      while (!finished && elapsed + tick <= us) {
        elapsed += tick;
        const pose = program(elapsed / 1e6);
        const config = studioArmConfig(model, pose.assembly.arms[model]);
        const actual = moveArm(config, origin + elapsed);
        shown = { ...assembly, arms: { ...assembly.arms, [model]: actual } };
        finished = pose.finished && !jawsMoving && !settling(state);
      }
      experiment.state = state;
      experiment.shown = shown;
      return { assembly: shown, finished, state };
    };
  }
  throw Error('Проверьте программу.');
}
export function mechanicalError(project: RoboticsProject) {
  try {
    createMechanicalSession(project);
    return null;
  } catch (reason) {
    return reason instanceof Error ? reason.message : 'Проверьте программу и состав робота.';
  }
}

export function useMechanicalPlayback(
  pacing: SimulationPacing,
  lock: (active: boolean) => void,
  display: (state: RoboticsWorldState) => void,
  halt: (message: string) => void,
  source: RoboticsProject,
) {
  const [active, setActive] = useState(false);
  const [stepId, setStepId] = useState<string>();
  const [pose, setPose] = useState<StudioAssemblyDocument>();
  const run = useRef<ReturnType<typeof createMechanicalSession>>();
  const input = useRef({
    serial: [] as number[],
    keys: new Set<string>(),
    pointer: undefined as LessonInput['pointer'],
  });
  const [output, setOutput] = useState('');
  const [controls, setControls] = useState<string[]>([]);
  useLayoutEffect(() => {
    if (!active) return;
    const data = input.current;
    const hardware = new Set<string>();
    const keyboard = new Set(controls);
    let paused = !pacing.read().rate;
    let codePad: string[] = [];
    const codeScreen = (e: Event) => {
      if (paused) return;
      codePad = (e as CustomEvent<string[]>).detail;
      sync();
    };
    let pad: string[] = [];
    const sync = () => {
      data.keys.clear();
      for (const key of hardware) data.keys.add(key);
      for (const key of pad) data.keys.add(key);
      for (const key of codePad) data.keys.add(key);
      window.dispatchEvent(new CustomEvent('studio-held-keys', { detail: [...hardware] }));
    };
    const screen = (e: Event) => {
      if (paused) return;
      pad = (e as CustomEvent<string[]>).detail;
      sync();
    };
    function codeFor(e: KeyboardEvent) {
      // Physical keys work in any layout. Some embedded keyboards supply only key.
      if (e.code && e.code !== 'Unidentified') return e.code;
      return studioKeyCode(e.key);
    }
    const down = (e: KeyboardEvent) => {
      const code = codeFor(e);
      if (!keyboard.has(code) || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
      const target = e.target instanceof Element ? e.target : undefined;
      if (
        target?.closest('input,textarea:not([readonly]),select,[contenteditable=true]') ||
        (target?.closest('dialog,[role=dialog]') && !target.closest('.saved-robot-viewer')) ||
        (target?.closest('[data-pad-move="true"]') && code.startsWith('Arrow')) ||
        ((code === 'Space' || code === 'Enter') &&
          target?.closest('button') &&
          !target.closest('.robotics-run-buttons .primary,.public-robotics-tools > button'))
      )
        return;
      // In particular, Enter and Space must not click the focused Start/Stop
      // button again. Unused keys and keyboard activation of the pad stay native.
      e.preventDefault();
      e.stopPropagation();
      if (paused || e.repeat || hardware.has(code)) return;
      hardware.add(code);
      sync();
    };
    const up = (e: KeyboardEvent) => {
      if (hardware.delete(codeFor(e))) sync();
    };
    const pointer = (e: Event) => {
      if (paused) return;
      data.pointer = (e as CustomEvent<LessonInput['pointer']>).detail ?? undefined;
    };
    const clear = () => {
      hardware.clear();
      pad = [];
      codePad = [];
      sync();
      data.pointer = undefined;
    };
    const unsubscribe = pacing.subscribe(() => {
      const next = !pacing.read().rate;
      if (next && !paused) clear();
      paused = next;
    });
    window.addEventListener('studio-field-keys', screen);
    window.addEventListener('studio-code-keys', codeScreen);
    document.addEventListener('visibilitychange', clear);
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', clear);
    window.addEventListener('studio-field-pointer', pointer);
    return () => {
      unsubscribe();
      clear();
      window.removeEventListener('studio-field-keys', screen);
      window.removeEventListener('studio-code-keys', codeScreen);
      document.removeEventListener('visibilitychange', clear);
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', clear);
      window.removeEventListener('studio-field-pointer', pointer);
    };
  }, [active, controls, pacing]);
  const frame = useRef(0);
  const launched = useRef<RoboticsProject>();
  const experiment = useRef<MechanicalExperiment>({});
  const programOrigin = useRef(0);
  const endProgram = useCallback(() => {
    cancelAnimationFrame(frame.current);
    run.current = undefined;
    lock(false);
    setStepId(undefined);
    setActive(false);
  }, [lock]);
  const stop = useCallback(() => {
    endProgram();
    const env = experiment.current;
    if (env.runtime) {
      env.state = env.runtime.stopDrive();
      display(env.state);
    } else if (env.state?.joints) {
      env.state = {
        ...env.state,
        joints: env.state.joints.map((j) => ({ ...j, target: j.degrees, rate: 0, powerW: 0 })),
      };
      display(env.state);
    }
  }, [endProgram, display]);
  const rightRobot = () => {
    const env = experiment.current;
    if (!env.runtime?.rightRobot) return;
    const next = env.runtime.rightRobot();
    env.state = next;
    display(next);
  };
  const reset = useCallback(() => {
    endProgram();
    experiment.current = {};
    programOrigin.current = 0;
    launched.current = undefined;
    setPose(undefined);
    setOutput('');
    input.current.serial.length = 0;
  }, [endProgram]);
  useLayoutEffect(() => {
    return () => {
      cancelAnimationFrame(frame.current);
      run.current = undefined;
      lock(false);
    };
  }, [lock]);
  useLayoutEffect(() => {
    // Flushing the code editor immediately before Start publishes this same source.
    const request = launched.current;
    if (
      request &&
      request.studioAssembly === source.studioAssembly &&
      request.world === source.world &&
      source.studioDrive?.active
    )
      return;
    reset();
  }, [reset, source.studioAssembly, source.world, source.studioDrive]);
  const start = (project: RoboticsProject, rate: number, push = false, original = project) => {
    const previous = launched.current;
    if (
      !previous ||
      previous.world !== original.world ||
      previous.studioAssembly !== original.studioAssembly ||
      experiment.current.state?.haltReason
    )
      reset();
    else stop();
    programOrigin.current = experiment.current.state?.atMicroseconds ?? 0;
    input.current.serial.length = 0;
    setOutput('');
    let messages = '';
    let lastStep: string | undefined;
    run.current = push
      ? createPusherSession(project, experiment.current)
      : createMechanicalSession(
          project,
          input.current,
          (line, newline = true) => {
            messages = (messages + line + (newline ? '\n' : '')).slice(-4096);
          },
          (id) => {
            lastStep = id;
          },
          experiment.current,
        );
    const used = new Set<string>();
    function visit(
      node?: ReturnType<typeof parseStudioBlockWorkspace>['blocks']['blocks'][number],
    ) {
      if (!node) return;
      if (node.enabled !== false && !node.disabledReasons?.length) {
        if (node.type === 'lesson_key_pressed') used.add(String(node.fields?.KEY));
        for (const child of Object.values(node.inputs ?? {})) visit(child.block ?? child.shadow);
      }
      visit(node.next?.block);
    }
    if (!push)
      for (const hat of lessonProgram(project)?.workspace?.blocks.blocks ?? []) {
        if (hat.type === 'robot_start' || hat.type === 'robot_forever') visit(hat);
      }
    setControls(lessonKeys.filter((code) => used.has(code)));
    launched.current = original;
    pacing.request(rate);
    lock(true);
    setActive(true);
    let last = performance.now(),
      time = 0;
    const update = (now: number) => {
      if (!run.current) return;
      const scale = pacing.read().rate;
      const dt = Math.max(0, Math.min(100, now - last));
      last = now;
      if (!scale) {
        pacing.settlePause();
      } else if (!document.hidden) {
        // The clock presents at most 50 fixed steps per frame, even after tab suspension.
        time += Math.min(250000, dt * 1000 * scale);
        try {
          const next = run.current(Math.floor(time));
          setStepId(lastStep);
          if (messages) {
            const batch = messages;
            messages = '';
            setOutput((prev) => (prev + batch).slice(-4096));
          }
          if (next.assembly !== project.studioAssembly) setPose(next.assembly);
          display(next.state);
          if (next.finished) {
            endProgram();
            if (next.state.haltReason) halt(next.state.haltReason);
            return;
          }
        } catch (reason) {
          stop();
          halt(reason instanceof Error ? reason.message : 'Ошибка при выполнении программы.');
          return;
        }
      }
      frame.current = requestAnimationFrame(update);
    };
    frame.current = requestAnimationFrame(update);
  };
  function send(text: string) {
    if (!run.current || text.length > 256) return false;
    const bytes = new TextEncoder().encode(text);
    if (bytes.length + input.current.serial.length > 1024) return false;
    input.current.serial.push(...bytes);
    return true;
  }
  return {
    active,
    start,
    stop,
    reset,
    rightRobot,
    programOrigin: programOrigin.current,
    pose,
    output,
    send,
    stepId,
    controls,
  };
}
