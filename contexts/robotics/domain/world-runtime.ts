import type { DrivePoint } from './studio-calibration.js';
import { crossCourse } from './world-course.js';
/** The only package entry importing Planck. No world state lives in React/render clocks. */
import { isRoboticsWorldV3, type RoboticsWorldDocument } from './world-document.js';
import {
  advanceRoboticsWorld,
  drawingSurface,
  createRoboticsWorldState,
  parseRoboticsWorldDocument,
  ROBOTICS_PHYSICS_LIMITS,
  type RoboticsDriveFrame,
  type RoboticsWorldState,
} from './world.js';
import { createSpatialPhysics } from './world-physics-spatial.js';
export { createSpatialPhysics };
export { createStudioAxle } from './studio-actuators.js';
export { createJointDrive } from './studio-joints.js';
export type { DriveAssembly, MassElement } from './studio-dynamics.js';
import { createPlanckRoboticsPhysics } from './world-physics-planck.js';

export interface RoboticsRuntime {
  read(): RoboticsWorldState;
  stopDrive(): RoboticsWorldState;
  rightRobot?: () => RoboticsWorldState;
  setLift?: (degrees: number) => void;
  advance(frame: RoboticsDriveFrame): RoboticsWorldState;
  /** Fixed-step, upper-deck TT lever. Available on extended fields. */
  sweepUpperServo?: (fromDegrees: number, toDegrees: number) => void;
}
export function createRoboticsRuntime(
  input: RoboticsWorldDocument,
  model?: import('./studio-actuators.js').StudioChassis,
  assembly?: import('./studio-dynamics.js').DriveAssembly,
  point?: DrivePoint,
  ev3S2 = true,
): RoboticsRuntime {
  const parsed = parseRoboticsWorldDocument(input);
  if (!parsed.ok) throw new Error(parsed.message);
  const world = parsed.world;
  let state = createRoboticsWorldState(world);
  const read = (): RoboticsWorldState => structuredClone(state);
  let acceptInitialOutput = true;
  function stopDrive() {
    acceptInitialOutput = true;
    state = { ...state, leftRpm: 0, rightRpm: 0, pendingLeftMeters: 0, pendingRightMeters: 0 };
    return read();
  }
  if (!isRoboticsWorldV3(world))
    return {
      read,
      stopDrive,
      advance: (frame) => {
        state = advanceRoboticsWorld(world, state, frame, acceptInitialOutput);
        acceptInitialOutput = false;
        return read();
      },
    };
  const physics =
    world.physicsProfile === 'rigid-body-3d-v1'
      ? createSpatialPhysics(world, model, false, assembly, point, ev3S2)
      : createPlanckRoboticsPhysics(world, model, assembly, point);
  if (world.physicsProfile === 'rigid-body-3d-v1') state = { ...state, ...physics.read() };
  // Keep the solver, contact bodies, checkpoints, trail and clock alive
  // across program restarts. Stop removes drive energy without rewinding.
  function resample() {
    state = { ...state, ...physics.read() };
    return stopDrive();
  }
  const fail = (message: string): RoboticsWorldState => {
    state = { ...state, haltReason: message };
    return read();
  };
  return {
    read,
    stopDrive() {
      physics.stopDrive();
      return resample();
    },
    ...('rightRobot' in physics && model
      ? {
          rightRobot: () => {
            physics.rightRobot();
            return resample();
          },
        }
      : {}),
    ...((model === 'ev3' && world.physicsProfile === 'rigid-body-2d-v1') ||
    ((model === 'ev3' || assembly?.liftKit) && world.physicsProfile === 'rigid-body-3d-v1')
      ? { setLift: physics.setLift }
      : {}),
    sweepUpperServo(fromDegrees, toDegrees) {
      if (!state.haltReason)
        physics.sweepUpperServo(
          fromDegrees,
          toDegrees,
          ROBOTICS_PHYSICS_LIMITS.stepMicroseconds / 1e6,
        );
    },
    advance: (frame) => {
      if (state.haltReason) return read();
      if (
        !Number.isSafeInteger(frame.atMicroseconds) ||
        frame.atMicroseconds < state.atMicroseconds
      )
        return fail('Время электроники изменилось. Сбросьте запуск робота.');
      if (!Number.isFinite(frame.leftRpm) || !Number.isFinite(frame.rightRpm))
        return fail('Ядро не предоставило корректные обороты обоих моторов.');
      if (
        frame.atMicroseconds - state.atMicroseconds >
        ROBOTICS_PHYSICS_LIMITS.iterationsPerAdvance * ROBOTICS_PHYSICS_LIMITS.stepMicroseconds
      )
        return fail('Слишком большой интервал между кадрами физики.');
      const metresPerRpmSecond = (2 * Math.PI * world.robot.wheelRadiusMeters) / 60;
      if (
        [frame.leftRpm, frame.rightRpm].some(
          (rpm) =>
            Math.abs(rpm * metresPerRpmSecond) > ROBOTICS_PHYSICS_LIMITS.wheelSpeedMetersPerSecond,
        )
      )
        return fail(
          'Обороты моторов превышают предел скорости физического профиля (5 м/с на колесе).',
        );
      if (frame.atMicroseconds === state.atMicroseconds) {
        if (state.atMicroseconds === 0 || acceptInitialOutput)
          state = { ...state, leftRpm: frame.leftRpm, rightRpm: frame.rightRpm };
        acceptInitialOutput = false;
        return read();
      }
      acceptInitialOutput = false;
      const start = state;
      const duration = frame.atMicroseconds - start.atMicroseconds;
      const tick = ROBOTICS_PHYSICS_LIMITS.stepMicroseconds;
      let cursor = start.atMicroseconds;
      let pendingLeft = start.pendingLeftMeters,
        pendingRight = start.pendingRightMeters;
      while (cursor < frame.atMicroseconds) {
        const end = Math.min(frame.atMicroseconds, state.physicsAtMicroseconds + tick);
        const fraction = ((cursor + end) / 2 - start.atMicroseconds) / duration;
        const seconds = (end - cursor) / 1_000_000;
        pendingLeft +=
          (start.leftRpm + (frame.leftRpm - start.leftRpm) * fraction) *
          metresPerRpmSecond *
          seconds;
        pendingRight +=
          (start.rightRpm + (frame.rightRpm - start.rightRpm) * fraction) *
          metresPerRpmSecond *
          seconds;
        cursor = end;
        if (cursor !== state.physicsAtMicroseconds + tick) continue;
        try {
          // New-profile quantization removes observation-partition summation roundoff, not physical noise.
          const command = (travel: number): number =>
            Math.round((travel / (tick / 1_000_000)) * 1e12) / 1e12;
          const snapshot: ReturnType<typeof physics.step> & Pick<RoboticsWorldState, 'chassis'> =
            physics.step(command(pendingLeft), command(pendingRight));
          let trail = state.trail;
          const last = trail[trail.length - 1]!;
          if (
            Math.hypot(
              snapshot.pose.xMeters - last.xMeters,
              snapshot.pose.yMeters - last.yMeters,
            ) >= 0.005
          ) {
            const pose = snapshot.pose;
            let sample: RoboticsWorldState['trail'][number] = pose;
            if (snapshot.chassis) {
              // Cast down from the real axle, not the top of the course. A deck
              // above the rover must not receive the trace of an underpass.
              const z = snapshot.chassis.centerZMeters;
              sample = {
                ...pose,
                surfaceZMeters: drawingSurface(world, pose.xMeters, pose.yMeters, z),
              };
            }
            const next = trail.slice(trail.length === 800 ? 1 : 0);
            next.push(sample);
            trail = next;
          }
          state = {
            ...state,
            ...snapshot,
            physicsAtMicroseconds: end,
            trail,
            ...(state.course
              ? {
                  course: crossCourse(
                    world,
                    state.course,
                    state.pose,
                    snapshot.pose,
                    state.physicsAtMicroseconds,
                    end,
                    state.chassis?.centerZMeters,
                    snapshot.chassis?.centerZMeters,
                  ),
                }
              : {}),
          };
          pendingLeft = 0;
          pendingRight = 0;
        } catch (error) {
          // Engine internals are discarded on Reset; the last complete visible tick remains authoritative.
          state = {
            ...state,
            atMicroseconds: state.physicsAtMicroseconds,
            pendingLeftMeters: 0,
            pendingRightMeters: 0,
          };
          return fail(
            error instanceof Error
              ? error.message
              : 'Не удалось рассчитать контакт. Нажмите «Сбросить».',
          );
        }
      }
      state = {
        ...state,
        atMicroseconds: frame.atMicroseconds,
        pendingLeftMeters: pendingLeft,
        pendingRightMeters: pendingRight,
        leftRpm: frame.leftRpm,
        rightRpm: frame.rightRpm,
        haltReason: null,
      };
      return read();
    },
  };
}
