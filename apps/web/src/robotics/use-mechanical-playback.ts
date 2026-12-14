import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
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
import { createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import { ev3SensorPoint, sampleEv3Floor } from './studio-ev3-preview';
import {
  createRoboticsWorldState,
  measureRoboticsDistance,
  ROBOTICS_RUN_LIMIT_MICROSECONDS,
  type RoboticsWorldState,
} from './world';
import type { RoboticsProject } from './robotics-project';
import type { SimulationPacing } from '../electronics/simulation-pacing';

import { getManipulatorPose, type ArmConfig } from './studio-arm-model.js';
import { studioArmConfig } from './studio-arm-config';
const tick = 5000;
// The end effector and the visible assembly use the same forward kinematics.
// This contact model is limited to light blocks on the work table. It never
// moves the authored scene, so Reset also releases anything held by the tool.
function armTable(project: RoboticsProject) {
  const { world } = project;
  const items = world.field.bodies ?? [];
  let held: string | undefined;
  let previous = false;
  let height = 0;
  function update(state: RoboticsWorldState, arm: ArmConfig, us: number): RoboticsWorldState {
    const { tcp } = getManipulatorPose({ manipulator: arm });
    const { headingRadians: a, xMeters: x, yMeters: y } = state.pose;
    const px = x - tcp.z * Math.cos(a) + tcp.x * Math.sin(a);
    const py = y - tcp.z * Math.sin(a) - tcp.x * Math.cos(a);
    const active =
      arm.tool === 'suction' ? arm.toolActive : arm.tool === 'gripper' && arm.gripper < 0.15;
    const bodies = state.bodies?.map((body) => {
      const shape = items.find((item) => item.id === body.id);
      if (!shape || shape.kind !== 'box' || shape.fixed) return body;
      const z = body.elevationMeters ?? 0;
      if (
        active &&
        !previous &&
        !held &&
        shape.massKg <= (arm.tool === 'suction' ? 0.12 : 0.18) &&
        Math.abs(px - body.xMeters) <= shape.widthMeters / 2 &&
        Math.abs(py - body.yMeters) <= shape.depthMeters / 2 &&
        Math.abs(tcp.y - z - shape.heightMeters) < 0.012
      )
        held = body.id;
      if (held !== body.id) return body;
      if (!active) {
        held = undefined;
        return { ...body, elevationMeters: 0 };
      }
      return {
        ...body,
        xMeters: px,
        yMeters: py,
        elevationMeters: Math.max(0, tcp.y - shape.heightMeters),
      };
    });
    previous = active;
    height = tcp.y;
    let trail = state.trail;
    if (arm.tool === 'pen' && arm.toolActive && height <= 0.003 && height >= -0.006) {
      const last = trail.at(-1);
      if (!last || Math.hypot(last.xMeters - px, last.yMeters - py) > 0.0005)
        trail = [...trail.slice(-799), { xMeters: px, yMeters: py, headingRadians: 0 }];
    }
    return {
      ...state,
      ...(bodies ? { bodies } : {}),
      trail,
      atMicroseconds: us,
      physicsAtMicroseconds: us,
    };
  }
  return update;
}

function lessonGraph(project: RoboticsProject) {
  const d = project.studioDrive,
    id = project.studioAssembly?.selected;
  if (!d?.active || !id) return;
  if (id === 'arm-parallel' || id === 'arm-articulated' || id === 'arm-articulated-long')
    return d.armWorkspaces?.[id];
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
export function canTestPusher(project: RoboticsProject) {
  const assembly = project.studioAssembly;
  const rover = assembly?.rovers?.user;
  return (
    !!project.studioDrive?.active &&
    assembly?.selected === 'user' &&
    rover?.servoLevel === 'upper' &&
    (rover.parts?.['servo'] === undefined || rover.parts?.['servo'] === 'servo-sg90') &&
    !rover.placements?.['servo'] &&
    rover.powerSwitchOn !== false &&
    rover.accessoryPowerOn !== false &&
    project.world.field.obstacles.some((item) => item.appearance?.variantId === 'cup-support')
  );
}

/** Run the tabletop experiment against a fresh world. Reset always restores the authored ball. */
export function createPusherSession(project: RoboticsProject) {
  if (!canTestPusher(project))
    throw new Error('Для опыта нужен верхний толкатель SG90 и поле с чашкой.');
  const assembly = project.studioAssembly!;
  const runtime = createRoboticsRuntime(project.world);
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

export function createMechanicalSession(
  project: RoboticsProject,
  input: LessonInput = { keys: new Set() },
  print?: (message: string) => void,
) {
  const { studioDrive, studioAssembly: assembly, world } = project;
  const graph = lessonGraph(project);
  if (!studioDrive?.active || !assembly || (assembly.selected === 'user' && !graph))
    throw new Error('Выберите модель и простой режим.');
  const model = assembly.selected;
  let state = createRoboticsWorldState(world);
  const contact = armTable(project);
  if (model.startsWith('arm-')) state = { ...state, trail: [] };
  if (graph) {
    const rover = model === 'user' || model === 'round' ? assembly.rovers?.[model] : undefined;
    const arm =
      model === 'arm-articulated' || model === 'arm-articulated-long' || model === 'arm-parallel'
        ? studioArmConfig(model, assembly.arms[model])
        : undefined;
    const error = studioRoverAssemblyError(project);
    if (error) throw Error(error);
    const ws = parseStudioBlockWorkspace(graph);
    const sample = (index: number) => {
      if (
        rover?.parts?.lineSensor === null ||
        index >=
          (model === 'ev3' ? (assembly.ev3S2 === false ? 1 : 2) : (rover?.lineSensorCount ?? 2))
      )
        throw Error('Для этой программы установите датчик линии № ' + (index + 1) + '.');
      const pose = state.pose,
        a = pose.headingRadians;
      const forward = model === 'round' ? 0.066 : 0.082;
      const side = ((rover?.lineSensorCount ?? 2) - 1 - 2 * index) * 0.012;
      const point =
        model === 'ev3'
          ? ev3SensorPoint(pose, index)
          : {
              xMeters: pose.xMeters + Math.cos(a) * forward - Math.sin(a) * side,
              yMeters: pose.yMeters + Math.sin(a) * forward + Math.cos(a) * side,
            };
      return sampleEv3Floor(world.field, point);
    };
    const machine = createLessonMachine(ws, {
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
      distance: () => {
        if (rover?.parts?.sensor === null) throw Error('Для этой программы установите дальномер.');
        const range = measureRoboticsDistance(world, state.pose, state.balls, state.bodies);
        if (range.status === 'no-echo') return 999;
        if (range.status !== 'ok') throw Error(range.message);
        return range.distanceMeters * 100;
      },
      mark: () => sample(0).kind === 'mark',
      reflection: (index) => {
        const reading = sample(index);
        if (reading.kind === 'outside') return 1023;
        const rgb = parseInt(reading.color.slice(1), 16);
        return Math.round(
          ((0.299 * (rgb >> 16) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255)) * 1023) / 255,
        );
      },
    });
    const runtime = createRoboticsRuntime(world);
    let elapsed = -tick,
      finished = false,
      shown = assembly;
    return (us: number) => {
      while (!finished && elapsed + tick <= us) {
        elapsed += tick;
        const step = machine.step(elapsed === 0 ? 0 : tick / 1e6);
        if (step.arm) {
          shown = { ...assembly, arms: { ...assembly.arms, [model]: step.arm } };
          if (arm)
            state = contact(
              state,
              {
                ...arm,
                ...step.arm,
                sensors: arm.sensors,
                targets: step.arm.angles,
                targetGripper: step.arm.gripper,
              },
              elapsed,
            );
        } else
          state = runtime.advance({
            atMicroseconds: elapsed,
            leftRpm: step.leftRpm,
            rightRpm: step.rightRpm,
          });
        finished = step.finished || !!state.haltReason;
      }
      return { assembly: shown, state, finished };
    };
  }
  if (model !== 'round' && model !== 'ev3' && model !== 'user') {
    const program = createStudioArmPlayback(assembly);
    return (us: number) => {
      const pose = program(us / 1e6);
      state = contact(state, studioArmConfig(model, pose.assembly.arms[model]), us);
      return { ...pose, state };
    };
  }
  if (model === 'user') throw Error('Проверьте программу.');
  const error = studioRoverAssemblyError(project);
  if (error) throw new Error(error);
  const ping = usesStudioPing(project);
  const sampleField = () => measureRoboticsDistance(world, state.pose, state.balls, state.bodies);
  // A PING sample is checked on the exact step that produced the pose. Keep
  // that sample for the next instruction rather than casting a second ray.
  let pending = ping ? sampleField() : undefined;
  const initialError = pending && pingRangeError(pending);
  if (initialError) throw new Error(initialError);
  const motion = createStudioMotion(studioDrive, model);
  const readS3 =
    model === 'ev3' ? () => sampleEv3Floor(world.field, ev3SensorPoint(state.pose)) : undefined;
  const runtime = createRoboticsRuntime(world);
  let elapsed = -tick;
  let finished = false;
  return (us: number) => {
    while (!finished && elapsed + tick <= us) {
      elapsed += tick;
      const sample = pending ?? sampleField();
      if (sample.status !== 'ok' && sample.status !== 'no-echo') throw new Error(sample.message);
      const reading = sample.status === 'ok' ? sample.distanceMeters * 100 : 999;
      const step = motion.step(elapsed === 0 ? 0 : tick / 1e6, reading, readS3);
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
      finished = step.finished || !!state.haltReason;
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
  const [pose, setPose] = useState<StudioAssemblyDocument>();
  const run = useRef<ReturnType<typeof createMechanicalSession>>();
  const input = useRef({ keys: new Set<string>(), pointer: undefined as LessonInput['pointer'] });
  const [output, setOutput] = useState('');
  useLayoutEffect(() => {
    if (!active) return;
    const data = input.current;
    const down = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLElement &&
        e.target.closest('input,textarea,select,[contenteditable=true]')
      )
        return;
      if (['ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight', 'Space'].includes(e.code))
        data.keys.add(e.code);
    };
    const up = (e: KeyboardEvent) => {
      data.keys.delete(e.code);
    };
    const pointer = (e: Event) => {
      data.pointer = (e as CustomEvent<LessonInput['pointer']>).detail ?? undefined;
    };
    const clear = () => {
      data.keys.clear();
      data.pointer = undefined;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', clear);
    window.addEventListener('studio-field-pointer', pointer);
    return () => {
      clear();
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', clear);
      window.removeEventListener('studio-field-pointer', pointer);
    };
  }, [active]);
  const frame = useRef(0);
  const launched = useRef<RoboticsProject>();
  const stop = useCallback(() => {
    cancelAnimationFrame(frame.current);
    run.current = undefined;
    lock(false);
    setActive(false);
  }, [lock]);
  const reset = useCallback(() => {
    stop();
    launched.current = undefined;
    setPose(undefined);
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
  const start = (project: RoboticsProject, rate: number, push = false) => {
    reset();
    setOutput('');
    run.current = push
      ? createPusherSession(project)
      : createMechanicalSession(project, input.current, (line) =>
          setOutput((prev) => (prev + line + '\n').slice(-4096)),
        );
    launched.current = project;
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
  return { active, start, stop, reset, pose, output };
}
