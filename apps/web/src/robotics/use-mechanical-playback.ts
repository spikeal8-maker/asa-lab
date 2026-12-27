import { extendedStudioText, parseStudioText } from './studio-text';
import { armExecutable, checkArmInputs } from './studio-program-dock';
import { readArmSensor } from './studio-arm-sensors';
import { rangeMount, projectDrive, driveAssembly } from './studio-dynamics';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  lessonKeys,
  rangeSockets,
  rearLineCount,
  rearProbe,
  socketReading,
  createLessonMachine,
  type LessonInput,
  hasLessonBlocks,
  parseStudioBlockWorkspace,
  editedStudioLesson,
  createStudioArmPlayback,
  createStudioMotion,
  pingRangeError,
  studioRoverAssemblyError,
  usesStudioPing,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { createJointDrive, createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import { ev3SensorPoint, sampleEv3Floor } from './studio-ev3-preview';
import {
  createRoboticsWorldState,
  measureRoboticsDistance,
  floorProbe,
  ROBOTICS_RUN_LIMIT_MICROSECONDS,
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
function lessonGraph(project: RoboticsProject, strict = false) {
  const d = project.studioDrive,
    id = project.studioAssembly?.selected;
  if (!d?.active || !id) return;
  if (id === 'arm-parallel' || id === 'arm-articulated' || id === 'arm-articulated-long')
    try {
      return armExecutable(project.studioAssembly, d);
    } catch (e) {
      if (strict) throw e;
      return;
    }
  if (d.mode === 'blocks')
    return d.workspace && hasLessonBlocks(d.workspace) ? d.workspace : undefined;
  const stored = d.mode === 'cpp' ? d.cppBlocks : d.pythonBlocks;
  for (const graph of [stored, d.workspace]) {
    if (!graph || !hasLessonBlocks(graph)) continue;
    try {
      const source = d.mode === 'cpp' ? d.cppSource : d.source;
      if (source === undefined) continue;
      const lesson = editedStudioLesson(graph, source, d.mode === 'cpp');
      if (lesson) return lesson;
    } catch {
      continue;
    }
  }
  const text = d.mode === 'cpp' ? d.cppSource : d.source;
  if (text && extendedStudioText(text, d.mode === 'cpp')) {
    try {
      return parseStudioText(text, d.mode === 'cpp');
    } catch (e) {
      if (strict) throw e;
    }
  }
  return undefined;
}
export function usesStudioLesson(project: RoboticsProject) {
  return !!lessonGraph(project);
}

export function isMechanical(project: RoboticsProject) {
  return (
    !!project.studioDrive?.active &&
    !!project.studioAssembly &&
    (project.studioAssembly.selected !== 'user' || usesStudioLesson(project))
  );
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

/** Run the tabletop experiment against a fresh world. Reset always restores the authored ball. */
export function createPusherSession(project: RoboticsProject) {
  if (!canTestPusher(project))
    throw new Error('Для опыта нужен верхний толкатель SG90 и поле с чашкой.');
  const assembly = project.studioAssembly!;
  const runtime = createRoboticsRuntime(
    project.world,
    project.world.physicsProfile === 'rigid-body-3d-v1' ? 'user' : undefined,
    projectDrive(project),
  );
  if (!runtime.sweepUpperServo) throw new Error('Откройте поле с расширенной физикой.');
  let state = runtime.read(),
    elapsed = 0,
    angle = 0;
  let shown = assembly;
  return (us: number) => {
    while (!state.haltReason && elapsed + tick <= Math.min(us, 2000000)) {
      const next = Math.min(110, angle + (tick / 1e6) * 500);
      if (next !== angle) {
        runtime.sweepUpperServo!(angle, next);
        angle = next;
        shown = {
          ...assembly,
          rovers: { ...assembly.rovers, user: { ...assembly.rovers?.user, servoAngle: angle } },
        };
      }
      elapsed += tick;
      state = runtime.advance({ atMicroseconds: elapsed, leftRpm: 0, rightRpm: 0 });
    }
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
  const model = assembly.selected;
  if (model === 'ev3') {
    if (index > 0 && (index !== 1 || assembly.ev3S2 === false)) return;
    if (!chassis) return sampleEv3Floor(field, ev3SensorPoint(pose, index));
    const mount = ev3SensorPoint({ xMeters: 0, yMeters: 0, headingRadians: 0 }, index);
    const point = floorProbe(pose, chassis, 0.028, field.obstacles, {
      x: mount.xMeters,
      y: mount.yMeters,
      z: 0.01,
    });
    return point ? sampleEv3Floor(field, point) : { kind: 'outside' as const };
  }
  if (model !== 'user' && model !== 'round') return;
  const rover = assembly.rovers?.[model],
    count = rover?.lineSensorCount ?? 2;
  if (index >= 3) {
    if (index >= 3 + rear) return;
    const point = floorProbe(
      pose,
      chassis,
      model === 'round' ? 0.021 : 0.0325,
      field.obstacles,
      rearProbe(rear, index, model === 'round'),
    );
    return point ? sampleEv3Floor(field, point) : { kind: 'outside' as const };
  }
  if (index >= count || rover?.parts?.lineSensor === null) return;
  const mount = driveAssembly(assembly)?.line[index];
  if (mount) {
    const point = floorProbe(
      pose,
      chassis,
      model === 'round' ? 0.021 : 0.0325,
      field.obstacles,
      mount,
    );
    return point ? sampleEv3Floor(field, point) : { kind: 'outside' as const };
  }
  const a = pose.headingRadians;
  const forward = model === 'round' ? 0.066 : 0.082;
  const side = (count - 1 - 2 * index) * 0.012;
  return sampleEv3Floor(field, {
    xMeters: pose.xMeters + Math.cos(a) * forward - Math.sin(a) * side,
    yMeters: pose.yMeters + Math.sin(a) * forward + Math.cos(a) * side,
  });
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
export function createMechanicalSession(
  project: RoboticsProject,
  input: LessonInput = { keys: new Set() },
  print?: (message: string, newline?: boolean) => void,
  onStep?: (id: string | undefined) => void,
) {
  const { studioDrive, studioAssembly: assembly, world } = project;
  const dynamics = projectDrive(project);
  const graph = lessonGraph(project, true);
  if (!studioDrive?.active || !assembly || (assembly.selected === 'user' && !graph))
    throw new Error('Выберите модель и простой режим.');
  const model = assembly.selected;
  let state = createRoboticsWorldState(world);
  const contact = model.startsWith('arm-') ? armTable(project) : undefined;
  const arm =
    model === 'arm-articulated' || model === 'arm-articulated-long' || model === 'arm-parallel'
      ? studioArmConfig(model, assembly.arms[model])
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
  if (arm) state = { ...state, trail: [] };
  if (graph) {
    const rover = model === 'user' || model === 'round' ? assembly.rovers?.[model] : undefined;
    const error = studioRoverAssemblyError(project, 'mechanical');
    if (error) throw Error(error);
    const ws = parseStudioBlockWorkspace(graph);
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
    const runtime = createRoboticsRuntime(
      world,
      model === 'ev3' || model === 'round' || model === 'user' ? model : undefined,
      dynamics,
    );
    let liftCommand: number | undefined;
    let servoAngle = rover?.servoAngle ?? 0,
      servoTarget = servoAngle;
    const servoEnabled = hasStudioPusher(project) && !!runtime.sweepUpperServo;
    const machine = createLessonMachine(ws, {
      onStep,
      chassis: world.robot,
      drive: () => state.drive,
      rover: model === 'user' || model === 'round',
      ping: usesStudioPing(project),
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
      rpm: model === 'ev3' ? 160 : model === 'round' ? 140 : 170,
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
        const range = measureRoboticsDistance(
          world,
          state.pose,
          state.balls,
          state.bodies,
          rangeMount(assembly, dynamics),
          state.chassis,
          true,
        );
        if (range.status === 'no-echo') return 999;
        if (range.status === 'ok' && usesStudioPing(project) && pingRangeError(range)) return 999;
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
      shown = assembly;
    return (us: number) => {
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
            elapsed,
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
            atMicroseconds: elapsed,
            leftRpm: step.leftRpm,
            rightRpm: step.rightRpm,
          });
        }
        finished =
          (step.finished &&
            !jawsMoving &&
            servoAngle === servoTarget &&
            !(elapsed === 0 && liftCommand !== undefined) &&
            !settling(state)) ||
          !!state.haltReason;
      }
      return { assembly: shown, state, finished };
    };
  }
  if (model !== 'round' && model !== 'ev3' && model !== 'user') {
    const program = createStudioArmPlayback(assembly);
    let elapsed = -tick,
      shown = assembly,
      finished = false;
    return (us: number) => {
      while (!finished && elapsed + tick <= us) {
        elapsed += tick;
        const pose = program(elapsed / 1e6);
        const config = studioArmConfig(model, pose.assembly.arms[model]);
        const actual = moveArm(config, elapsed);
        shown = { ...assembly, arms: { ...assembly.arms, [model]: actual } };
        finished = pose.finished && !jawsMoving && !settling(state);
      }
      return { assembly: shown, finished, state };
    };
  }
  if (model === 'user') throw Error('Проверьте программу.');
  const error = studioRoverAssemblyError(project);
  if (error) throw new Error(error);
  const ping = usesStudioPing(project);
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
  let pending = ping ? sampleField() : undefined;
  const initialError = pending && pingRangeError(pending);
  if (initialError) throw new Error(initialError);
  const motion = createStudioMotion(studioDrive, model);
  const readS3 =
    model === 'ev3'
      ? () => studioLineReading(assembly, state.pose, world.field, 0, state.chassis)!
      : undefined;
  const runtime = createRoboticsRuntime(world, model, dynamics);
  let elapsed = -tick;
  let finished = false;
  return (us: number) => {
    while (!finished && elapsed + tick <= us) {
      elapsed += tick;
      const sample = pending ?? sampleField();
      if (sample.status !== 'ok' && sample.status !== 'no-echo') throw new Error(sample.message);
      const reading = sample.status === 'ok' ? sample.distanceMeters * 100 : 999;
      const step = motion.step(elapsed === 0 ? 0 : tick / 1e6, reading, readS3);
      if (step.lift !== undefined) {
        if (!runtime.setLift) throw Error('Для подъёмника EV3 выберите поле с динамикой.');
        runtime.setLift(step.lift);
      }
      state = runtime.advance({
        atMicroseconds: elapsed,
        leftRpm: step.leftRpm,
        rightRpm: step.rightRpm,
      });
      if (ping && !state.haltReason) {
        pending = sampleField();
        const error = pingRangeError(pending);
        if (error) state = { ...state, haltReason: error };
      }
      finished =
        (step.finished && !(elapsed === 0 && step.lift !== undefined) && !settling(state)) ||
        !!state.haltReason;
    }
    return { assembly, state, finished };
  };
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
    const keyboard = controls.length > 0;
    let codePad: string[] = [];
    const codeScreen = (e: Event) => {
      codePad = (e as CustomEvent<string[]>).detail;
      sync();
    };
    let pad: string[] = [];
    const sync = () => {
      data.keys.clear();
      for (const key of hardware) data.keys.add(key);
      for (const key of pad) data.keys.add(key);
      for (const key of codePad) data.keys.add(key);
    };
    const screen = (e: Event) => {
      pad = (e as CustomEvent<string[]>).detail;
      sync();
    };
    const down = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLElement &&
        e.target.closest(
          'input,textarea,select,[contenteditable=true],.studio-field-pad,dialog,[role=dialog]',
        )
      )
        return;
      if (!e.ctrlKey && !e.altKey && !e.metaKey && lessonKeys.includes(e.code)) {
        if (
          keyboard &&
          (e.code.startsWith('Arrow') || e.code === 'Space') &&
          !(e.code === 'Space' && e.target instanceof HTMLElement && e.target.closest('button'))
        ) {
          e.preventDefault();
          e.stopPropagation();
        }
        hardware.add(e.code);
        sync();
      }
    };
    const up = (e: KeyboardEvent) => {
      hardware.delete(e.code);
      sync();
    };
    const pointer = (e: Event) => {
      data.pointer = (e as CustomEvent<LessonInput['pointer']>).detail ?? undefined;
    };
    const clear = () => {
      hardware.clear();
      pad = [];
      codePad = [];
      sync();
      data.pointer = undefined;
    };
    window.addEventListener('studio-field-keys', screen);
    window.addEventListener('studio-code-keys', codeScreen);
    document.addEventListener('visibilitychange', clear);
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', clear);
    window.addEventListener('studio-field-pointer', pointer);
    return () => {
      clear();
      window.removeEventListener('studio-field-keys', screen);
      window.removeEventListener('studio-code-keys', codeScreen);
      document.removeEventListener('visibilitychange', clear);
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', clear);
      window.removeEventListener('studio-field-pointer', pointer);
    };
  }, [active, controls]);
  const frame = useRef(0);
  const launched = useRef<RoboticsProject>();
  const stop = useCallback(() => {
    cancelAnimationFrame(frame.current);
    run.current = undefined;
    lock(false);
    setStepId(undefined);
    setActive(false);
  }, [lock]);
  const reset = useCallback(() => {
    stop();
    launched.current = undefined;
    setPose(undefined);
    input.current.serial.length = 0;
  }, [stop]);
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
      request.studioDrive === source.studioDrive
    )
      return;
    reset();
  }, [reset, source.studioAssembly, source.world, source.studioDrive]);
  const start = (project: RoboticsProject, rate: number, push = false, original = project) => {
    reset();
    setOutput('');
    let messages = '';
    let lastStep: string | undefined;
    run.current = push
      ? createPusherSession(project)
      : createMechanicalSession(
          project,
          input.current,
          (line, newline = true) => {
            messages = (messages + line + (newline ? '\n' : '')).slice(-4096);
          },
          (id) => {
            lastStep = id;
          },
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
      for (const hat of lessonGraph(project)?.blocks.blocks ?? []) {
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
        time = Math.min(
          ROBOTICS_RUN_LIMIT_MICROSECONDS,
          time + Math.min(250000, dt * 1000 * scale),
        );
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
          if (next.finished || time >= ROBOTICS_RUN_LIMIT_MICROSECONDS) {
            stop();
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
  return { active, start, stop, reset, pose, output, send, stepId, controls };
}
