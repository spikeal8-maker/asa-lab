import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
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

const tick = 5000;
export function isMechanical(project: RoboticsProject) {
  return (
    !!project.studioDrive?.active &&
    !!project.studioAssembly &&
    project.studioAssembly.selected !== 'user'
  );
}
export function createMechanicalSession(project: RoboticsProject) {
  const { studioDrive, studioAssembly: assembly, world } = project;
  if (!studioDrive?.active || !assembly || assembly.selected === 'user')
    throw new Error('Выберите модель и простой режим.');
  const model = assembly.selected;
  let state = createRoboticsWorldState(world);
  if (model !== 'round' && model !== 'ev3') {
    const program = createStudioArmPlayback(assembly);
    return (us: number) => {
      const pose = program(us / 1e6);
      return { ...pose, state: { ...state, atMicroseconds: us, physicsAtMicroseconds: us } };
    };
  }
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
  const start = (project: RoboticsProject, rate: number) => {
    reset();
    run.current = createMechanicalSession(project);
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
  return { active, start, stop, reset, pose };
}
