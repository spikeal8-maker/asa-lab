/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { configureProductionLibrary } from '../../electronics/production-manifest-adapter';
import RoboticsProjectViewer from '../RoboticsProjectViewer';
import { afterEach, expect, it, vi } from 'vitest';
import { createInitialRoboticsProject } from '@asa-lab/robotics/document';
import { ElectronicsLiveSimulationWorkerController } from '../../electronics/live-simulation-worker-controller';
import {
  ElectronicsSimulationWorkerClient,
  type ElectronicsSimulationWorkerLike,
} from '../../electronics/simulation-worker-client';
import { evaluateSimulationWorkerRequest } from '../../electronics/simulation-worker-evaluator';
import { toRoboticsWebProject } from '../robotics-project';
import { previewCircuitAt, startRoboticsPreview } from '../robotics-preview-playback';
import {
  createRoboticsWorldState,
  measureRoboticsDistance,
  type RoboticsWorldState,
} from '../world';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('drives the saved field from its own Arduino worker observations, without updating the saved document', async () => {
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 1));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  const project = toRoboticsWebProject(createInitialRoboticsProject());
  const saved = JSON.stringify(project);
  const inputs: string[] = [];
  const terminate = vi.fn();
  let closed = false;
  const transport: ElectronicsSimulationWorkerLike = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    terminate: () => {
      closed = true;
      terminate();
    },
    postMessage(request) {
      if (request.kind === 'cancel-generation') return;
      if (request.projectSessionId !== 'classroom-robot:project:4')
        throw Error('Unexpected version');
      if (request.kind === 'advance') {
        for (const event of request.inputEvents ?? []) inputs.push(event.operation);
      }
      setTimeout(() => {
        if (!closed)
          transport.onmessage?.({ data: evaluateSimulationWorkerRequest(request) } as MessageEvent);
      }, 0);
    },
  };
  const worker = new ElectronicsLiveSimulationWorkerController(
    new ElectronicsSimulationWorkerClient(() => transport),
  );
  const stopped = vi.fn();
  const seen: RoboticsWorldState[] = [];
  const playback = startRoboticsPreview(
    project,
    'classroom-robot:project:4',
    (frame) => seen.push(frame),
    stopped,
    worker,
  );
  try {
    await vi.waitFor(
      () => {
        expect(stopped.mock.calls).toEqual([]);
        expect(
          seen.some(
            (frame) =>
              frame.atMicroseconds > 150_000 &&
              (frame.pose.xMeters !== project.world.initialPose.xMeters ||
                frame.pose.yMeters !== project.world.initialPose.yMeters),
          ),
        ).toBe(true);
      },
      { timeout: 15000 },
    );
    playback.sendSerial('S');
    await vi.waitFor(() => expect(inputs).toContain('serialRx'), { timeout: 5000 });
    expect(inputs).toContain('distanceMeters');
    expect(JSON.stringify(project)).toBe(saved);
  } finally {
    playback.dispose();
  }
  expect(terminate).toHaveBeenCalledOnce();
  const count = seen.length;
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(seen).toHaveLength(count);
}, 25_000);

it('restarts the saved Arduino sketch on the stopped field with current sonar, and resets explicitly', async () => {
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ),
  );
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has no layout or SVG screen transform for the detached field.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  Object.defineProperty(SVGElement.prototype, 'getScreenCTM', {
    configurable: true,
    value: () => null,
  });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const worker = vi
    .spyOn(ElectronicsLiveSimulationWorkerController.prototype, 'start')
    .mockImplementation(() => {});
  const project = toRoboticsWebProject(createInitialRoboticsProject());
  const original = JSON.stringify(project);
  const el = document.createElement('div');
  const root = createRoot(el);
  const time = () =>
    el.querySelector('output[data-microseconds]')?.getAttribute('data-microseconds');
  const click = async (control: 'start' | 'reset') => {
    await act(async () =>
      el
        .querySelector<HTMLButtonElement>('[data-testid="classroom-robotics-' + control + '"]')!
        .click(),
    );
  };
  const distance = (n: number) =>
    worker.mock.calls[n]![1].components.find(
      (c) => c.id === project.world.bindings.distanceSensorId,
    )?.stateProperties?.distanceMeters;
  const advance = async (n: number, us: number) => {
    const callbacks = worker.mock.calls[n]![2];
    await act(async () => {
      callbacks.onCommittedHorizon!(us);
      callbacks.onResult({
        solved: true,
        status: 'solved',
        current: 0.1,
        components: ['left-motor', 'right-motor'].map((componentId) => ({
          componentId,
          voltageDrop: 5,
          current: 0.05,
          terminalVoltages: {},
          outputRpm: 120,
        })),
        nodes: [],
        diagnostics: [],
        iterations: 1,
        numericalResidual: 0,
        numericalTolerance: 1e-9,
        quality: {
          passed: true,
          finite: true,
          maxKclResidualAmp: 0,
          maxSourceVoltageResidualVolt: 0,
          powerBalanceResidualWatt: 0,
          powerBalanceToleranceWatt: 1e-9,
          kclToleranceAmp: 1e-9,
          sourceVoltageToleranceVolt: 1e-9,
        },
      });
    });
  };
  try {
    await act(async () =>
      root.render(
        createElement(RoboticsProjectViewer, {
          document: project,
          sessionId: 'saved',
          fallback: null,
        }),
      ),
    );
    await click('start');
    await advance(0, 0);
    await advance(0, 200_000);
    await click('start');
    expect(time()).toBe('200000');
    await click('start');
    expect(distance(1)).toBeLessThan(Number(distance(0)));
    await advance(1, 0);
    expect(time()).toBe('200000');
    await advance(1, 50_000);
    expect(time()).toBe('250000');
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
    });
    await click('start');
    await advance(2, 0);
    expect(time()).toBe('250000');
    await click('reset');
    await advance(2, 100_000);
    expect(time()).toBeUndefined();
    await click('start');
    expect(distance(3)).toBe(distance(0));
    await advance(3, 0);
    expect(time()).toBe('0');
    expect(JSON.stringify(project)).toEqual(original);
  } finally {
    await act(async () => root.unmount());
    Reflect.deleteProperty(SVGElement.prototype, 'getScreenCTM');
  }
});

it('seeds no-echo for HC-SR04 and rejects an out-of-range PING before startup', () => {
  const project = toRoboticsWebProject(createInitialRoboticsProject());
  const world = project.world;
  const initial = createRoboticsWorldState(world);
  const state = {
    ...initial,
    pose: {
      xMeters: world.field.widthMeters - world.robot.sensorForwardMeters - 0.01,
      yMeters: 0.1,
      headingRadians: 0,
    },
  };
  expect(measureRoboticsDistance(world, state.pose, state.balls, state.bodies).status).toBe(
    'no-echo',
  );
  const isSonar = (c: { id: string }) => c.id === world.bindings.distanceSensorId;
  expect(
    previewCircuitAt(project, state).components.find(isSonar)?.stateProperties?.echoAvailable,
  ).toBe(false);
  const ping = {
    ...project,
    circuit: {
      ...project.circuit,
      components: project.circuit.components.map((c) =>
        isSonar(c) ? { ...c, componentTypeId: 'ultrasonic-sensor' } : c,
      ),
    },
  };
  expect(() => previewCircuitAt(ping, state)).toThrow('PING');
  expect(project.circuit.components.find(isSonar)?.stateProperties?.echoAvailable).toBe(true);
});
