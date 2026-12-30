import { projectDrive } from './studio-dynamics';
import { pingRangeError } from '@asa-lab/robotics/document';
import { createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import {
  measureRoboticsDistance,
  ROBOTICS_SENSOR_INTERVAL_MICROSECONDS,
  type RoboticsWorldState,
} from './world';
import { ElectronicsLiveSimulationWorkerController } from '../electronics/live-simulation-worker-controller';
import { ElectronicsSimulationWorkerClient } from '../electronics/simulation-worker-client';
import { classroomRequestedHorizon } from '../electronics/led-temporal-presentation';
import { simulationFailureMessage } from '../electronics/simulation-failure';
import type { RoboticsProject } from './robotics-project';

function samplePreviewCircuit(
  project: RoboticsProject,
  state: RoboticsWorldState,
  rangeHeight: number | undefined,
): RoboticsProject['circuit'] {
  const { bindings } = project.world;
  const { circuit } = project;
  const ping = circuit.components.some(
    (c) => c.id === bindings.distanceSensorId && c.componentTypeId === 'ultrasonic-sensor',
  );
  const measurement = measureRoboticsDistance(
    project.world,
    state.pose,
    state.balls,
    state.bodies,
    rangeHeight,
    state.chassis,
    project.studioDrive?.active === true,
  );
  if (
    measurement.status !== 'ok' &&
    (measurement.status !== 'no-echo' || project.schemaVersion !== 3)
  ) {
    throw new Error(measurement.message);
  }
  const rangeError = ping && pingRangeError(measurement);
  if (rangeError) {
    throw new Error(rangeError);
  }
  const echo =
    measurement.status === 'ok'
      ? {
          distanceMeters: measurement.distanceMeters,
          ...(!ping ? { echoAvailable: true } : {}),
        }
      : { echoAvailable: false };
  return {
    ...circuit,
    components: circuit.components.map((component) =>
      component.id === bindings.distanceSensorId
        ? { ...component, stateProperties: { ...component.stateProperties, ...echo } }
        : component,
    ),
  };
}

/** Seed the very first Trig in setup() from the live field, without editing the saved schematic. */
export function previewCircuitAt(project: RoboticsProject, state: RoboticsWorldState) {
  return samplePreviewCircuit(project, state, projectDrive(project)?.rangeHeight);
}

/** Run the saved Arduino circuit and feed its committed motor speeds into the field physics.
 * Operator inputs and sonar samples live only in this worker generation. */
export function startRoboticsPreview(
  project: RoboticsProject,
  sessionId: string,
  onFrame: (state: RoboticsWorldState) => void,
  onStopped: (message: string) => void,
  worker = new ElectronicsLiveSimulationWorkerController(
    new ElectronicsSimulationWorkerClient(undefined, 4000),
  ),
  previous?: ReturnType<typeof createRoboticsRuntime>,
) {
  const dynamics = projectDrive(project);
  const physics = previous ?? createRoboticsRuntime(project.world, dynamics?.model, dynamics);
  const initial = physics.read();
  if (initial.haltReason) throw new Error(initial.haltReason);
  const origin = initial.atMicroseconds;
  const { bindings } = project.world;
  let circuit = samplePreviewCircuit(project, initial, dynamics?.rangeHeight);
  let active = true;
  let started = performance.now();
  let ready = false;
  let offset = 0;
  let horizon = 0;
  let lastSensor = 0;
  let frame = 0;
  const demand = () =>
    offset + classroomRequestedHorizon(0, (performance.now() - started) * 1000, horizon);
  function dispose() {
    if (!active) return;
    active = false;
    cancelAnimationFrame(frame);
    worker.dispose();
  }
  function stop() {
    if (!active) return;
    dispose();
    onFrame(physics.stopDrive());
  }
  function finish(message: string) {
    if (!active) return;
    stop();
    onStopped(message);
  }
  function tick() {
    if (!active) return;
    if (ready) worker.update(circuit, demand());
    if (active) frame = requestAnimationFrame(tick);
  }
  worker.start(sessionId, circuit, {
    onInitialReady: (hostOffset) => {
      offset = hostOffset;
      ready = true;
      started = performance.now();
    },
    onCommittedHorizon: (committed) => {
      horizon = committed;
    },
    readHostHorizonMicroseconds: () => (active && ready ? demand() : null),
    onFailure: (reason) => finish(simulationFailureMessage(reason).text),
    onResult: (result) => {
      if (!active) return;
      if (!result.solved || result.status !== 'solved' || result.quality?.passed !== true) {
        finish('Не удалось рассчитать схему робота.');
        return;
      }
      const rpm = (id: string) =>
        result.components.find((part) => part.componentId === id)?.outputRpm;
      const leftRpm = rpm(bindings.leftMotorId);
      const rightRpm = rpm(bindings.rightMotorId);
      if (
        leftRpm === undefined ||
        rightRpm === undefined ||
        !Number.isFinite(leftRpm) ||
        !Number.isFinite(rightRpm)
      ) {
        finish('Не удалось определить обороты двигателей.');
        return;
      }
      const state = physics.advance({ atMicroseconds: origin + horizon, leftRpm, rightRpm });
      onFrame(state);
      if (state.haltReason) {
        finish(state.haltReason);
        return;
      }
      if (horizon - lastSensor < ROBOTICS_SENSOR_INTERVAL_MICROSECONDS) return;
      lastSensor = horizon;
      try {
        circuit = samplePreviewCircuit(project, state, dynamics?.rangeHeight);
      } catch (reason) {
        finish(
          reason instanceof Error ? reason.message : 'Не удалось получить показания дальномера.',
        );
      }
    },
  });
  if (active) frame = requestAnimationFrame(tick);
  return {
    physics,
    stop,
    dispose,
    sendSerial(command: string) {
      if (active && ready) worker.sendSerialRx(bindings.boardId, command, demand());
    },
  };
}
