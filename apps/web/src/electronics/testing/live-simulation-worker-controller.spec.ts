import {
  advanceElectronicsToHorizon,
  parseElectronicsEngineDocument,
  resetElectronicsTimedState,
  type ElectronicsTimedInputEvent,
  type ElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import { describe, expect, it, vi } from 'vitest';
import type { SchematicDocument, SolveResult } from '../../api';
import {
  ElectronicsLiveSimulationWorkerController,
  type ElectronicsSimulationWorkerExecutor,
  type LiveSimulationInputBudget,
  type LiveSimulationWorkerCallbacks,
} from '../live-simulation-worker-controller';
import {
  ELECTRONICS_SIMULATION_ENGINE_REVISION,
  ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
  type SimulationTimedAdvancePayload,
  type SimulationClockDelivery,
} from '../simulation-worker-protocol';
import {
  evaluateSimulationWorkerRequest,
  evaluateSimulationWorkerRequestBatched,
} from '../simulation-worker-evaluator';
import { SimulationWorkerError } from '../simulation-failure';
import { createLiveHostClock } from '../worker-clock';
import { LedTemporalPresentation, classroomRequestedHorizon } from '../led-temporal-presentation';

const circuit: SchematicDocument = {
  schemaVersion: 4,
  components: [
    { id: 'source', kind: 'source', position: { x: 0, y: 0 }, value: 5 },
    { id: 'resistor', kind: 'resistor', position: { x: 20, y: 0 }, value: 1000 },
    {
      id: 'button',
      kind: 'button',
      componentTypeId: 'button-tactile-6mm',
      position: { x: 40, y: 0 },
      value: 1,
      state: false,
    },
  ],
  connections: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  simulation: { running: true, maxIterations: 24 },
};

const pirCircuit: SchematicDocument = {
  ...circuit,
  components: [
    ...circuit.components,
    {
      id: 'pir',
      kind: 'visual',
      value: 0,
      position: { x: 70, y: 0 },
      componentTypeId: 'pir-sensor',
      variantId: 'pir-sensor',
      pinIds: ['vcc', 'signal', 'gnd'],
      stateProperties: { motionDetected: false },
    },
  ],
};

const ultrasonicCircuit: SchematicDocument = {
  ...circuit,
  components: [
    ...circuit.components,
    {
      id: 'sonar',
      kind: 'visual',
      value: 0,
      position: { x: 70, y: 0 },
      componentTypeId: 'ultrasonic-sensor',
      variantId: 'ultrasonic-sensor',
      pinIds: ['gnd', 'vcc', 'signal'],
      stateProperties: { distanceMeters: 0.5 },
    },
  ],
};

function hcSr04Environment(distanceMeters = 0.5, echoAvailable?: boolean): SchematicDocument {
  return {
    ...ultrasonicCircuit,
    components: ultrasonicCircuit.components.map((component) =>
      component.id === 'sonar'
        ? {
            ...component,
            componentTypeId: 'ultrasonic-hc-sr04',
            variantId: 'ultrasonic-hc-sr04',
            pinIds: ['vcc', 'trigger', 'echo', 'gnd'],
            stateProperties: {
              distanceMeters,
              ...(echoAvailable === undefined ? {} : { echoAvailable }),
            },
          }
        : component,
    ),
  };
}
const hcSr04Circuit = hcSr04Environment();

const serialCircuit: SchematicDocument = {
  ...circuit,
  components: [
    ...circuit.components,
    {
      id: 'uno',
      kind: 'visual',
      value: 5,
      position: { x: 60, y: 0 },
      componentTypeId: 'arduino-uno',
      pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
      stateProperties: {
        arduinoSource: 'void setup(){Serial.begin(9600);}void loop(){delay(100);}',
      },
    },
  ],
};

function result(current: number): SolveResult {
  return {
    solved: true,
    status: 'solved',
    current,
    components: [],
    nodes: [],
    diagnostics: [],
    iterations: 1,
    numericalResidual: 0,
    numericalTolerance: 1e-9,
  };
}

function timedState(committedMicroseconds = 0): ElectronicsTimedState {
  if (committedMicroseconds === 0) return resetElectronicsTimedState();
  return {
    version: 1,
    lifecycle: 'running',
    continuation: {
      version: 1,
      clockContractVersion: 1,
      engineContractVersion: 1,
      clockProfileId: 'dc-inputs-v1',
      documentDigest: 'fixture-document',
      modelSetDigest: 'fixture-models',
      committedHorizonMicroseconds: committedMicroseconds,
      serializedState: '{}',
    },
  };
}

function timedAdvance(
  executionStatus: 'ready' | 'yielded' | 'fault',
  requestedHorizonMicroseconds: number,
  committedHorizonMicroseconds: number,
  current = 1,
): SimulationTimedAdvancePayload {
  return {
    executionStatus,
    requestedHorizonMicroseconds,
    committedHorizonMicroseconds,
    state: timedState(committedHorizonMicroseconds),
    result: executionStatus === 'ready' ? result(current) : null,
    serial: [],
    diagnostics: executionStatus === 'fault' ? [{ code: 'fixture-fault', message: 'fault' }] : [],
  };
}
interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

interface AdvanceCall {
  readonly generationId: number;
  readonly document: SchematicDocument;
  readonly state: ElectronicsTimedState;
  readonly requestedHorizonMicroseconds: number;
  readonly inputEvents: readonly ElectronicsTimedInputEvent[];
  readonly preparedRequestId?: string;
  readonly prepareThroughMicroseconds?: number;
  readonly clockThroughMicroseconds?: number;
  readonly deferred: Deferred<SimulationClockDelivery>;
}
class FakeExecutor implements ElectronicsSimulationWorkerExecutor {
  generation = 0;
  cancelCount = 0;
  disposeCount = 0;
  readonly preflights: Array<Deferred<SolveResult>> = [];
  readonly advances: AdvanceCall[] = [];

  beginGeneration(): number {
    this.generation += 1;
    return this.generation;
  }

  preflight(): Promise<SolveResult> {
    const request = deferred<SolveResult>();
    this.preflights.push(request);
    return request.promise;
  }

  advance(
    generationId: number,
    document: SchematicDocument,
    state: ElectronicsTimedState,
    requestedHorizonMicroseconds: number,
    inputEvents: readonly ElectronicsTimedInputEvent[] = [],
    preparedRequestId?: string,
    prepareThroughMicroseconds?: number,
    clockThroughMicroseconds?: number,
  ): Promise<SimulationClockDelivery> {
    const request = deferred<SimulationClockDelivery>();
    this.advances.push({
      generationId,
      document,
      state,
      requestedHorizonMicroseconds,
      inputEvents,
      ...(preparedRequestId ? { preparedRequestId } : {}),
      ...(prepareThroughMicroseconds !== undefined ? { prepareThroughMicroseconds } : {}),
      ...(clockThroughMicroseconds !== undefined ? { clockThroughMicroseconds } : {}),
      deferred: request,
    });
    return request.promise;
  }

  cancelActiveGeneration(): void {
    this.cancelCount += 1;
  }

  dispose(): void {
    this.disposeCount += 1;
  }
}

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

describe('opt-in runtime input history budget', () => {
  const fixture: SchematicDocument = {
    ...serialCircuit,
    components: [
      ...serialCircuit.components,
      ultrasonicCircuit.components.find((component) => component.id === 'sonar')!,
    ],
  };
  function environment(state: boolean, distanceMeters: number): SchematicDocument {
    return {
      ...fixture,
      components: fixture.components.map((component) =>
        component.id === 'button'
          ? { ...component, state }
          : component.id === 'sonar'
            ? { ...component, stateProperties: { ...component.stateProperties, distanceMeters } }
            : component,
      ),
    };
  }

  it('counts document and Serial inputs together and rejects an oversized batch atomically', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onFailure = vi.fn();
    const onInputBudget = vi.fn();
    controller.start('bounded', fixture, {
      inputEventLimit: 4,
      onInputBudget,
      onResult: vi.fn(),
      onFailure,
    });
    await completeCanonicalStart(executor, 1);
    const changed = environment(true, 0.25);
    controller.update(changed, 100);
    controller.sendSerialRx('uno', 'F', 100);
    expect(controller.inputBudget).toEqual({
      limit: 4,
      admitted: 3,
      accepted: 0,
      pending: 1,
      inFlight: 2,
      exhausted: false,
    });
    controller.update(changed, 100);
    expect(controller.inputBudget?.admitted).toBe(3);
    expect(executor.advances[1]!.inputEvents.map((event) => event.operation)).toEqual([
      'state',
      'distanceMeters',
    ]);
    controller.update(environment(false, 0.75), 100);
    expect(onFailure).toHaveBeenCalledOnce();
    expect(onFailure.mock.calls[0]![0]).toMatchObject({
      category: 'runtime',
      code: 'input-event-limit',
    });
    expect(onInputBudget.mock.calls.at(-1)![0]).toEqual({
      limit: 4,
      admitted: 3,
      accepted: 0,
      pending: 1,
      inFlight: 2,
      exhausted: true,
    });
    expect(executor.advances).toHaveLength(2);
    expect(executor.cancelCount).toBe(1);
    expect(controller.inputBudget).toBeNull();
    controller.dispose();
  });

  it('keeps a paused yielded batch in flight and accepts it exactly once on resume', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onFailure = vi.fn();
    controller.start('paused-budget', fixture, {
      inputEventLimit: 10,
      onResult: vi.fn(),
      onFailure,
    });
    await completeCanonicalStart(executor, 1);
    controller.update(environment(true, 0.5), 100);
    const first = executor.advances[1]!;
    expect(first.inputEvents).toHaveLength(1);
    controller.setPaused(true);
    first.deferred.resolve(timedAdvance('yielded', first.requestedHorizonMicroseconds, 50));
    await flush();
    expect(controller.committedHorizonMicroseconds).toBe(0);
    expect(controller.inputBudget).toMatchObject({ accepted: 0, inFlight: 1, pending: 0 });
    controller.sendSerialRx('uno', 'R', 100);
    expect(controller.inputBudget).toMatchObject({
      admitted: 2,
      accepted: 0,
      inFlight: 1,
      pending: 1,
    });
    controller.setPaused(false);
    expect(controller.committedHorizonMicroseconds).toBe(50);
    const second = executor.advances[2]!;
    expect(second.inputEvents).toEqual([
      { atMicroseconds: 51, targetId: 'uno', operation: 'serialRx', payload: 'R' },
    ]);
    expect(controller.inputBudget).toMatchObject({
      admitted: 2,
      accepted: 1,
      inFlight: 1,
      pending: 0,
    });
    second.deferred.resolve(
      timedAdvance(
        'ready',
        second.requestedHorizonMicroseconds,
        second.requestedHorizonMicroseconds,
      ),
    );
    await flush();
    controller.setPaused(false);
    expect(controller.inputBudget).toMatchObject({
      admitted: 2,
      accepted: 2,
      inFlight: 0,
      pending: 0,
    });
    expect(onFailure).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('preserves the accepted count across source edits and discards late old-generation input', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('source-budget', fixture, {
      inputEventLimit: 5,
      onResult: vi.fn(),
      onFailure: vi.fn(),
    });
    await completeCanonicalStart(executor, 1);
    controller.sendSerialRx('uno', 'F', 1);
    const first = executor.advances[1]!;
    first.deferred.resolve(
      timedAdvance('ready', first.requestedHorizonMicroseconds, first.requestedHorizonMicroseconds),
    );
    await flush();
    expect(controller.inputBudget?.accepted).toBe(1);
    const edited: SchematicDocument = {
      ...fixture,
      components: fixture.components.map((component) =>
        component.id === 'uno'
          ? {
              ...component,
              stateProperties: {
                ...component.stateProperties,
                arduinoSource: 'void setup(){Serial.begin(9600);}void loop(){delay(200);}',
              },
            }
          : component,
      ),
    };
    controller.update(edited, 1);
    expect(executor.generation).toBe(1);
    expect(controller.inputBudget?.accepted).toBe(1);
    const source = executor.advances.at(-1)!;
    expect(source.inputEvents).toEqual([]);
    source.deferred.resolve(
      timedAdvance(
        'ready',
        source.requestedHorizonMicroseconds,
        source.requestedHorizonMicroseconds,
      ),
    );
    await flush();
    controller.sendSerialRx('uno', 'L', 2);
    const late = executor.advances.at(-1)!;
    expect(late.inputEvents).toHaveLength(1);
    controller.restart(edited);
    expect(executor.generation).toBe(2);
    expect(controller.inputBudget).toMatchObject({
      admitted: 0,
      accepted: 0,
      inFlight: 0,
      pending: 0,
    });
    late.deferred.resolve(
      timedAdvance('ready', late.requestedHorizonMicroseconds, late.requestedHorizonMicroseconds),
    );
    await flush();
    expect(controller.inputBudget).toMatchObject({
      admitted: 0,
      accepted: 0,
      inFlight: 0,
      pending: 0,
    });
    await completeCanonicalStart(executor, 2);
    expect(controller.inputBudget?.admitted).toBe(0);
    controller.dispose();
  });

  it('admits exactly the 1000-event demo ceiling and never submits the next input', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onFailure = vi.fn();
    const onInputBudget = vi.fn();
    controller.start('demo-budget', fixture, {
      inputEventLimit: 1000,
      onInputBudget,
      onResult: vi.fn(),
      onFailure,
    });
    await completeCanonicalStart(executor, 1);
    controller.setPaused(true);
    for (let index = 0; index < 1000; index += 1) controller.sendSerialRx('uno', 'F', 0);
    expect(controller.inputBudget).toEqual({
      limit: 1000,
      admitted: 1000,
      accepted: 0,
      inFlight: 0,
      pending: 1000,
      exhausted: true,
    });
    expect(onFailure).not.toHaveBeenCalled();
    controller.sendSerialRx('uno', 'F', 0);
    expect(onFailure.mock.calls[0]![0].code).toBe('input-event-limit');
    expect(onInputBudget.mock.calls.at(-1)![0].admitted).toBe(1000);
    expect(executor.advances).toHaveLength(1);
    controller.dispose();
  });

  it('never counts a faulted batch as accepted', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const budgets: LiveSimulationInputBudget[] = [];
    const onFailure = vi.fn();
    controller.start('fault-budget', fixture, {
      inputEventLimit: 5,
      onInputBudget: (budget) => budgets.push(budget),
      onResult: vi.fn(),
      onFailure,
    });
    await completeCanonicalStart(executor, 1);
    controller.sendSerialRx('uno', 'F', 1);
    const advance = executor.advances[1]!;
    advance.deferred.resolve(timedAdvance('fault', advance.requestedHorizonMicroseconds, 0));
    await flush();
    expect(onFailure.mock.calls[0]![0].code).toBe('fixture-fault');
    expect(budgets.every((budget) => budget.accepted === 0)).toBe(true);
    expect(controller.inputBudget).toBeNull();
    controller.dispose();
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid configured limit %s before preflight',
    (inputEventLimit) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      const onFailure = vi.fn();
      controller.start('invalid-budget', fixture, {
        inputEventLimit,
        onResult: vi.fn(),
        onFailure,
      });
      expect(onFailure.mock.calls[0]![0].code).toBe('input-event-limit-invalid');
      expect(executor.preflights).toHaveLength(0);
      expect(controller.inputBudget).toBeNull();
      controller.dispose();
    },
  );

  it('leaves the default controller route unbounded by the optional host ceiling', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onInputBudget = vi.fn();
    controller.start('default-budget', fixture, {
      onInputBudget,
      onResult: vi.fn(),
      onFailure: vi.fn(),
    });
    await completeCanonicalStart(executor, 1);
    controller.sendSerialRx('uno', 'F', 1);
    expect(controller.inputBudget).toBeNull();
    expect(onInputBudget).not.toHaveBeenCalled();
    expect(executor.advances[1]!.inputEvents).toEqual([
      { atMicroseconds: 1, targetId: 'uno', operation: 'serialRx', payload: 'F' },
    ]);
    controller.dispose();
  });
});

async function completeCanonicalStart(
  executor: FakeExecutor,
  generationId: number,
  current = 1,
): Promise<void> {
  executor.preflights[generationId - 1]!.resolve(result(current));
  await flush();
  const initialAdvance = executor.advances.find(
    (call) => call.generationId === generationId && call.requestedHorizonMicroseconds === 0,
  );
  if (!initialAdvance) throw new Error('Missing canonical horizon-zero advance.');
  initialAdvance.deferred.resolve(timedAdvance('ready', 0, 0, current));
  await flush();
}

it.each([true, false])(
  'bounds a slow request for Serial only when the host opts in (adaptive=%s)',
  async (adaptive) => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onFailure = vi.fn();
    let now = 0;
    let host = 0;
    const callbacks = {
      ...(adaptive ? { observationClockMs: () => now } : {}),
      readHostHorizonMicroseconds: () => host,
      onResult: vi.fn(),
      onFailure,
    };
    controller.start('drive', serialCircuit, callbacks);
    await completeCanonicalStart(executor, 1);
    host = 100_000;
    controller.update(serialCircuit, host);
    const finish = async (index: number, at: number, ms: number) => {
      const advance = executor.advances[index]!;
      expect(advance.requestedHorizonMicroseconds).toBe(at);
      now += ms;
      advance.deferred.resolve(timedAdvance('ready', at, at));
      await flush();
    };
    await finish(1, 1_000, 2_000);
    controller.sendSerialRx('uno', 'A', host);
    const end = adaptive ? 1_050 : 26_000;
    await finish(2, end, 100);
    expect(executor.advances[3]!.inputEvents).toEqual([
      { atMicroseconds: end + 1, targetId: 'uno', operation: 'serialRx', payload: 'A' },
    ]);
    await finish(3, adaptive ? 1_100 : 51_000, 1);
    // A faster circuit can grow again, keeping the original demand and one RX event.
    expect(executor.advances[4]).toMatchObject({
      requestedHorizonMicroseconds: adaptive ? 1_200 : 76_000,
      inputEvents: [],
    });
    controller.stop();
    host = 0;
    controller.start('fresh', serialCircuit, callbacks);
    await completeCanonicalStart(executor, 2);
    host = 100_000;
    controller.update(serialCircuit, host);
    await finish(6, 1_000, 2);
    expect(executor.advances[7]!.requestedHorizonMicroseconds).toBe(26_000);
    expect(onFailure).not.toHaveBeenCalled();
    controller.dispose();
  },
);

it.each([
  ['pulseIn timeout', { pulseWait: { terminal: 'd2' }, resumeAtMs: 1000.05 }, 1_050],
  ['short delay', { resumeAtMs: 1.01 }, 1_010],
  ['serial input', { serial: { wait: {} }, resumeAtMs: 55 }, 1_050],
  ['delay', { resumeAtMs: 55.085 }, 26_000],
  ['busy polling', { resumeAtMs: 1.001 }, 1_050],
] as const)('uses the MCU state after a slow cold start (%s)', async (_, runtime, next) => {
  const executor = new FakeExecutor();
  const controller = new ElectronicsLiveSimulationWorkerController(executor);
  let now = 0;
  let host = 0;
  controller.start('drive', serialCircuit, {
    observationClockMs: () => now,
    readHostHorizonMicroseconds: () => host,
    onResult: vi.fn(),
    onFailure: vi.fn(),
  });
  await completeCanonicalStart(executor, 1);
  host = 100_000;
  controller.update(serialCircuit, host);
  const first = timedAdvance('ready', 1_000, 1_000);
  now = 2_000;
  executor.advances[1]!.deferred.resolve({
    ...first,
    state: {
      ...first.state,
      continuation: {
        ...first.state.continuation!,
        clockProfileId: 'electrothermal-v1',
        serializedState: JSON.stringify({ boards: [{ componentId: 'uno', runtime }] }),
      },
    },
  });
  await flush();
  expect(executor.advances[2]!.requestedHorizonMicroseconds).toBe(next);
  controller.dispose();
});

it('honours early echo and the earliest timer without losing the busy loop budget', async () => {
  const executor = new FakeExecutor();
  const controller = new ElectronicsLiveSimulationWorkerController(executor);
  let now = 0;
  let host = 0;
  controller.start('drive', serialCircuit, {
    observationClockMs: () => now,
    readHostHorizonMicroseconds: () => host,
    onResult: vi.fn(),
    onFailure: vi.fn(),
  });
  await completeCanonicalStart(executor, 1);
  host = 100_000;
  controller.update(serialCircuit, host);
  async function finish(at: number, elapsed: number, runtimes: unknown[], echoAt?: number) {
    const call = executor.advances.at(-1)!;
    expect(call.requestedHorizonMicroseconds).toBe(at);
    const step = timedAdvance('ready', at, at);
    now += elapsed;
    call.deferred.resolve({
      ...step,
      state: {
        ...step.state,
        continuation: {
          ...step.state.continuation!,
          clockProfileId: 'electrothermal-v1',
          serializedState: JSON.stringify({
            boards: runtimes.map((runtime, index) => ({ componentId: String(index), runtime })),
            hcSr04: [{ runtime: { echoEndMicroseconds: echoAt } }],
          }),
        },
      },
    });
    await flush();
  }
  const pulse = { pulseWait: { terminal: 'd2' }, resumeAtMs: 1_000.05 };
  await finish(1_000, 2_000, [pulse], 1_010);
  await finish(1_010, 10, [{ resumeAtMs: 1.011 }]);
  await finish(1_110, 100, [{ resumeAtMs: 90 }, { resumeAtMs: 20 }]);
  await finish(20_000, 10, [{ resumeAtMs: 20.001 }]);
  // The cheap timer wait must not turn the following busy request into 25 ms.
  await finish(20_100, 1, [pulse]);
  await finish(20_300, 1, [pulse]);
  await finish(20_700, 1, [pulse]);
  await finish(21_500, 1, [pulse]);
  await finish(22_500, 2_000, [pulse], 25_100);
  await finish(23_500, 2_000, [pulse], 25_100);
  await finish(24_500, 2_000, [pulse], 25_100);
  await finish(25_100, 10, [{ resumeAtMs: 25.101 }]);
  expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(25_150);
  controller.dispose();
});

it.each(['elapsed', 'reanchor', 'stop', 'scan'] as const)(
  'refills elapsed drive time once before paint (%s)',
  async (action) => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let host = 0;
    const document: SchematicDocument = {
      ...circuit,
      components: [
        ...circuit.components,
        action === 'scan'
          ? { ...circuit.components[0]!, id: 'digit', kind: 'seven-segment' }
          : { ...circuit.components[0]!, id: 'driver', componentTypeId: 'l298n-motor-driver' },
      ],
    };
    const onFailure = vi.fn();
    const readHostHorizonMicroseconds = () => {
      if (host === 55_000) {
        if (action === 'reanchor') controller.reanchorHostDemand();
        if (action === 'stop') controller.stop();
      }
      return host;
    };
    controller.start('drive', document, {
      readPreparationHorizonMicroseconds: () => 51_000,
      onResult: vi.fn(),
      onFailure,
      readHostHorizonMicroseconds,
    });
    await completeCanonicalStart(executor, 1);
    host = 1_000;
    controller.update(document, host);
    const resolve = async (index: number, at: number) => {
      const reply = timedAdvance('ready', at, at);
      executor.advances[index]!.deferred.resolve({
        ...reply,
        state: {
          ...reply.state,
          continuation: { ...reply.state.continuation!, clockProfileId: 'electrothermal-v1' },
        },
      });
      await flush();
    };
    host = action === 'scan' ? 26_000 : 55_000;
    // The scan's next host poll arrived during the first observation.
    if (action === 'scan') controller.update(document, host);
    await resolve(1, 1_000);
    if (action === 'scan') {
      expect(executor.advances[2]?.requestedHorizonMicroseconds).toBe(26_000);
      expect(executor.advances[2]?.prepareThroughMicroseconds).toBe(51_000);
      await resolve(2, 26_000);
      expect(controller.committedHorizonMicroseconds).toBe(26_000);
      expect(executor.advances).toHaveLength(3);
    } else if (action === 'elapsed') {
      expect(executor.advances[2]?.requestedHorizonMicroseconds).toBe(26_000);
      expect(executor.advances.map((a) => a.prepareThroughMicroseconds)).toEqual([
        undefined,
        undefined,
        51_000,
      ]);
      await resolve(2, 26_000);
      expect(executor.advances[3]?.requestedHorizonMicroseconds).toBe(51_000);
      expect(executor.advances[3]?.prepareThroughMicroseconds).toBeUndefined();
      await resolve(3, 51_000);
      host = 110_000;
      await resolve(4, 55_000);
      expect(executor.advances).toHaveLength(5);
      // A retained target cannot grant private work after a clock correction.
      host = 104_999;
      controller.update(document, 190_000);
      expect(executor.advances[5]?.requestedHorizonMicroseconds).toBe(80_000);
      expect(executor.advances[5]?.prepareThroughMicroseconds).toBeUndefined();
      host = 130_000;
      await resolve(5, 80_000);
      expect(executor.advances[6]?.prepareThroughMicroseconds).toBe(130_000);
    } else expect(executor.advances).toHaveLength(2);
    expect(onFailure).not.toHaveBeenCalled();
    controller.dispose();
  },
);

describe('Arduino wake reservation', () => {
  const document: SchematicDocument = {
    ...serialCircuit,
    components: [
      {
        ...serialCircuit.components.at(-1)!,
        stateProperties: {
          arduinoSource:
            'void setup(){pinMode(13,OUTPUT);Serial.begin(9600);}void loop(){digitalWrite(13,HIGH);delay(30);digitalWrite(13,LOW);delay(30);}',
        },
      },
      {
        id: 'r',
        kind: 'resistor',
        value: 330,
        position: { x: 20, y: 0 },
        componentTypeId: 'resistor-axial',
        pinIds: ['lead-1', 'lead-2'],
      },
      {
        id: 'led',
        kind: 'led',
        value: 2,
        position: { x: 40, y: 0 },
        componentTypeId: 'led-5mm',
        pinIds: ['anode', 'cathode'],
        stateProperties: { ledColour: 'red' },
      },
    ],
    connections: [
      {
        id: 'w1',
        from: { componentId: 'uno', terminal: 'd13' },
        to: { componentId: 'r', terminal: 'lead-1' },
      },
      {
        id: 'w2',
        from: { componentId: 'r', terminal: 'lead-2' },
        to: { componentId: 'led', terminal: 'anode' },
      },
      {
        id: 'w3',
        from: { componentId: 'led', terminal: 'cathode' },
        to: { componentId: 'uno', terminal: 'power-gnd-1' },
      },
    ],
  };

  const quietSource =
    'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);delay(60);digitalWrite(13,LOW);delay(60);}';
  const shortSource = quietSource.replaceAll('delay(60)', 'delay(20)');

  function withSketch(source: string, resistance = 330): SchematicDocument {
    return {
      ...document,
      components: document.components.map((component) =>
        component.id === 'uno'
          ? { ...component, stateProperties: { arduinoSource: source } }
          : component.id === 'r'
            ? { ...component, value: resistance }
            : component,
      ),
    };
  }

  async function start(
    canSchedule = true,
    runtimeDocument = document,
    settleAtTwentyMilliseconds = true,
    executor = new FakeExecutor(),
    first = { requested: 1000, received: 1000 },
    onInitialReady?: () => void,
    initialPreparationId?: string,
  ) {
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let horizon = 0;
    let opticsIdle = false;
    const presentation = new LedTemporalPresentation();
    const allowIdlePollCoalescing = vi.fn(() => opticsIdle && !!presentation.displayedFrame);
    const onFailure = vi.fn();
    const scheduleArduinoWake = vi.fn<
      NonNullable<LiveSimulationWorkerCallbacks['scheduleArduinoWake']>
    >(() => (canSchedule ? vi.fn() : null));
    const callbacks = {
      readHostHorizonMicroseconds: () => horizon,
      ...(onInitialReady ? { onInitialReady } : {}),
      scheduleArduinoWake,
      allowIdlePollCoalescing,
      onResult: (result, temporal) => {
        opticsIdle = presentation.accept(result, temporal, horizon).size === 0;
      },
      onFailure,
    } satisfies LiveSimulationWorkerCallbacks;
    controller.start('sleeping-arduino', runtimeDocument, callbacks);
    const complete = async (
      changeAdvance?: (advance: SimulationTimedAdvancePayload) => SimulationTimedAdvancePayload,
    ) => {
      const call = executor.advances.at(-1)!;
      const response = await evaluateSimulationWorkerRequestBatched(
        {
          protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
          engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
          kind: 'advance',
          requestId: `wake-${executor.advances.length}`,
          generationId: call.generationId,
          projectSessionId: 'sleeping-arduino',
          document: call.document,
          state: call.state,
          requestedHorizonMicroseconds: call.requestedHorizonMicroseconds,
          inputEvents: call.inputEvents,
        },
        () => true,
      );
      expect(response?.ok, JSON.stringify(response)).toBe(true);
      if (!response?.ok || response.kind !== 'advance')
        throw new Error('Expected ready engine payload');
      expect(response.advance.executionStatus, JSON.stringify(response.advance.diagnostics)).toBe(
        'ready',
      );
      const advance = changeAdvance?.(response.advance) ?? response.advance;
      call.deferred.resolve(advance);
      await flush();
      expect(onFailure).not.toHaveBeenCalled();
      return advance;
    };
    const tick = (nextHorizon: number) => {
      horizon = nextHorizon;
      controller.update(runtimeDocument, horizon);
    };
    executor.preflights[0]!.resolve(result(1));
    await flush();
    await complete(
      initialPreparationId ? (step) => ({ ...step, initialPreparationId }) : undefined,
    );
    const initialFrame = presentation.prepareFrame(0)!;
    expect(presentation.acknowledgeFrame(initialFrame, 0)).toBe(true);
    tick(first.requested);
    horizon = first.received;
    const initial = await complete();
    if (settleAtTwentyMilliseconds) tick(20_000);
    const sleeping = settleAtTwentyMilliseconds ? await complete() : initial;
    expect(sleeping.state.continuation?.clockProfileId).toBe('electrothermal-events-v2');
    expect(sleeping.ledTemporal?.toMicroseconds).toBe(
      settleAtTwentyMilliseconds ? 20_000 : first.requested,
    );
    return {
      controller,
      executor,
      tick,
      scheduleArduinoWake,
      complete,
      presentation,
      allowIdlePollCoalescing,
      setHorizon: (next: number) => {
        horizon = next;
      },
    };
  }

  it('offers the confirmed idle interval to the display only for an unchanged running board', async () => {
    const { controller, tick } = await start(true, withSketch(quietSource), false);
    expect(controller.confirmedIdleUntilMicroseconds).toBe(60_004);
    tick(20_001);
    expect(controller.confirmedIdleUntilMicroseconds).toBe(60_004);
    controller.setPaused(true);
    expect(controller.confirmedIdleUntilMicroseconds).toBeUndefined();
    controller.setPaused(false);
    controller.update(withSketch(shortSource), 20_001);
    expect(controller.confirmedIdleUntilMicroseconds).toBeUndefined();
    controller.dispose();
    expect(controller.confirmedIdleUntilMicroseconds).toBeUndefined();
  });

  it('overlaps the initial optical mount with private preparation, without advancing past time zero', async () => {
    const executor = Object.assign(new FakeExecutor(), {
      prepareAdvance: vi.fn(() => 'initial-led'),
      discardPreparedAdvance: vi.fn(),
    });
    const mount = vi.fn(() => {
      expect(executor.advances).toHaveLength(1);
      expect(executor.prepareAdvance).toHaveBeenCalledExactlyOnceWith(
        expect.any(Number),
        expect.anything(),
        expect.anything(),
        1,
      );
    });
    const source = withSketch(quietSource.replaceAll('delay(60)', 'delay(10000)'));
    const { controller } = await start(
      true,
      source,
      false,
      executor,
      { requested: 1000, received: 26100 },
      mount,
    );
    expect(mount).toHaveBeenCalledOnce();
    expect(executor.advances[1]).toMatchObject({
      requestedHorizonMicroseconds: 1000,
      preparedRequestId: 'initial-led',
    });
    expect(controller.committedHorizonMicroseconds).toBe(1000);
    controller.dispose();
  });

  it('sends only H0 until time elapses, then uses its ID without resending the circuit', async () => {
    const executor = Object.assign(new FakeExecutor(), {
      prepareAdvance: vi.fn(() => 'duplicate'),
      discardPreparedAdvance: vi.fn(),
    });
    const mount = vi.fn(() => {
      expect(executor.advances).toHaveLength(1);
      expect(executor.advances[0]!.requestedHorizonMicroseconds).toBe(0);
    });
    const { controller } = await start(
      true,
      withSketch(quietSource.replaceAll('delay(60)', 'delay(10000)')),
      false,
      executor,
      { requested: 800, received: 800 },
      mount,
      'zero',
    );
    expect(mount).toHaveBeenCalledOnce();
    expect(executor.prepareAdvance).not.toHaveBeenCalled();
    expect(executor.advances).toHaveLength(2);
    expect(executor.advances[1]).toMatchObject({
      requestedHorizonMicroseconds: 800,
      preparedRequestId: 'zero',
    });
    expect(controller.committedHorizonMicroseconds).toBe(800);
    controller.dispose();
  });

  it('prepares the final intermediate refresh of a 30 ms sleep before a late host callback', async () => {
    const executor = Object.assign(new FakeExecutor(), {
      prepareAdvance: vi.fn().mockReturnValueOnce('mid').mockReturnValue('edge'),
      discardPreparedAdvance: vi.fn(),
    });
    const source = withSketch(quietSource.replaceAll('delay(60)', 'delay(30)'));
    const { controller, scheduleArduinoWake, complete, setHorizon } = await start(
      true,
      source,
      false,
      executor,
    );
    expect(executor.prepareAdvance).toHaveBeenCalledExactlyOnceWith(
      expect.any(Number),
      expect.anything(),
      expect.anything(),
      15502,
    );
    expect(controller.committedHorizonMicroseconds).toBe(1000);
    setHorizon(20200);
    scheduleArduinoWake.mock.calls[0]![1]();
    expect(executor.advances[2]).toMatchObject({
      requestedHorizonMicroseconds: 20200,
      preparedRequestId: 'mid',
    });
    await complete();
    expect(scheduleArduinoWake.mock.calls[1]![0]).toBe(30004);
    setHorizon(30006);
    scheduleArduinoWake.mock.calls[1]![1]();
    expect(executor.advances[3]).toMatchObject({
      requestedHorizonMicroseconds: 30006,
      preparedRequestId: 'edge',
    });
    const atWake = await complete();
    expect(atWake.ledTemporal?.arduinoIndicators?.[0]?.samples).toContainEqual({
      atMicroseconds: 30004,
      voltage: 0,
    });
    controller.dispose();
  });

  it('prepares a late refresh when a 100 ms sleep has consumed the slack of both remaining windows', async () => {
    const executor = Object.assign(new FakeExecutor(), {
      prepareAdvance: vi.fn().mockReturnValueOnce('refresh').mockReturnValue('edge'),
      discardPreparedAdvance: vi.fn(),
    });
    const source = withSketch(quietSource.replaceAll('delay(60)', 'delay(100)'));
    const { controller, scheduleArduinoWake, complete, setHorizon } = await start(
      true,
      source,
      false,
      executor,
    );
    // Captured demand and Worker receipts. The host then missed a refresh
    // from 82 to 113 ms, crossing the real wake at 100004 us.
    for (const [i, [request, receipt]] of (
      [
        [25900, 35100],
        [50900, 58100],
      ] as const
    ).entries()) {
      setHorizon(request);
      scheduleArduinoWake.mock.calls[i]![1]();
      setHorizon(receipt);
      await complete();
    }
    expect(controller.committedHorizonMicroseconds).toBe(50900);
    expect(executor.prepareAdvance).toHaveBeenCalledExactlyOnceWith(
      expect.any(Number),
      expect.anything(),
      expect.anything(),
      75452,
    );
    setHorizon(75900);
    scheduleArduinoWake.mock.calls[2]![1]();
    expect(executor.advances.at(-1)).toMatchObject({
      requestedHorizonMicroseconds: 75900,
      preparedRequestId: 'refresh',
    });
    setHorizon(91100);
    await complete();
    expect(scheduleArduinoWake.mock.calls[3]![0]).toBe(100004);
    setHorizon(115700);
    scheduleArduinoWake.mock.calls[3]![1]();
    expect(executor.advances.at(-1)).toMatchObject({
      requestedHorizonMicroseconds: 100900,
      preparedRequestId: 'edge',
    });
    expect(controller.committedHorizonMicroseconds).toBe(75900);
    const edge = await complete();
    expect(edge.ledTemporal?.arduinoIndicators?.[0]?.samples).toContainEqual({
      atMicroseconds: 100004,
      voltage: 0,
    });
    controller.dispose();
  });

  it('dispatches an elapsed MCU wake on a late receipt without waiting for another poll', async () => {
    const source = withSketch(shortSource);
    const late = await start(true, source, false, new FakeExecutor(), {
      requested: 1000,
      received: 23700,
    });
    expect(late.scheduleArduinoWake).not.toHaveBeenCalled();
    expect(late.executor.advances).toHaveLength(3);
    expect(late.executor.advances.at(-1)?.requestedHorizonMicroseconds).toBe(23700);
    expect(late.controller.committedHorizonMicroseconds).toBe(1000);
    const result = await late.complete();
    expect(result.ledTemporal?.arduinoIndicators?.[0]?.samples).toContainEqual({
      atMicroseconds: 20004,
      voltage: 0,
    });
    const ordinary = await start(false, source, false);
    ordinary.tick(23700);
    expect(result).toEqual(await ordinary.complete());
    expect(late.executor.advances).toHaveLength(3);
    late.controller.dispose();
    ordinary.controller.dispose();
  });

  it.each([3100, 9700])(
    'prepares the short LED wake after a receipt at %i µs without publishing ahead of wall time',
    async (received) => {
      // Both fast and delayed receipts can precede a busy refresh. The next
      // poll must not consume the slot needed for the real 20 ms edge.
      const executor = Object.assign(new FakeExecutor(), {
        prepareAdvance: vi.fn(() => 'first-edge'),
        discardPreparedAdvance: vi.fn(),
      });
      const source = withSketch(shortSource);
      const first = { requested: 800, received };
      const { controller, scheduleArduinoWake, setHorizon, complete, tick } = await start(
        true,
        source,
        false,
        executor,
        first,
      );
      expect(executor.prepareAdvance).toHaveBeenCalledOnce();
      expect(scheduleArduinoWake).toHaveBeenCalledExactlyOnceWith(20_004, expect.any(Function));
      expect(executor.advances).toHaveLength(2);
      expect(controller.committedHorizonMicroseconds).toBe(first.requested);
      tick(16_800);
      expect(executor.prepareAdvance).toHaveBeenCalledOnce();
      expect(executor.advances).toHaveLength(2);
      setHorizon(25_800);
      scheduleArduinoWake.mock.calls[0]![1]();
      expect(executor.advances[2]).toMatchObject({
        preparedRequestId: 'first-edge',
        requestedHorizonMicroseconds: 25_800,
      });
      const actual = await complete();
      const ordinary = await start(false, source, false, new FakeExecutor(), first);
      ordinary.tick(25_800);
      expect(actual).toEqual(await ordinary.complete());
      ordinary.controller.dispose();
      controller.dispose();
    },
  );

  it.each(['stop', 'Serial input'] as const)(
    'leaves the reentrant action in control if the host disallows coalescing after %s',
    async (action) => {
      const { controller, executor, tick, scheduleArduinoWake, allowIdlePollCoalescing } =
        await start(true, withSketch(shortSource), false);
      expect(scheduleArduinoWake).not.toHaveBeenCalled();
      allowIdlePollCoalescing.mockImplementationOnce(() => {
        if (action === 'stop') controller.stop();
        else controller.sendSerialRx('uno', 'A', 10_000);
        return false;
      });
      tick(10_000);

      expect(scheduleArduinoWake).not.toHaveBeenCalled();
      expect(executor.advances).toHaveLength(action === 'stop' ? 2 : 3);
      if (action === 'Serial input')
        expect(executor.advances[2]?.inputEvents).toEqual([
          { atMicroseconds: 1001, targetId: 'uno', operation: 'serialRx', payload: 'A' },
        ]);
      controller.dispose();
    },
  );

  it('discards a wake registered while the host restarts the generation', async () => {
    const quiet = withSketch(shortSource);
    const { controller, executor, tick, scheduleArduinoWake, setHorizon } = await start(
      true,
      quiet,
      false,
    );
    const cancel = vi.fn();
    scheduleArduinoWake.mockImplementationOnce(() => {
      controller.restart(quiet);
      return cancel;
    });
    tick(10_000);

    expect(executor.preflights).toHaveLength(2);
    expect(cancel).toHaveBeenCalledOnce();
    setHorizon(20_004);
    scheduleArduinoWake.mock.calls[0]![1]();
    expect(executor.advances).toHaveLength(2);
    controller.dispose();
  });

  it('leaves a nested reservation active and cancels only the abandoned host timer', async () => {
    const { controller, executor, tick, scheduleArduinoWake, setHorizon } = await start(
      true,
      withSketch(shortSource),
      false,
    );
    const abandoned = vi.fn();
    scheduleArduinoWake.mockImplementationOnce(() => {
      tick(11_000);
      return abandoned;
    });
    tick(10_000);

    expect(scheduleArduinoWake).toHaveBeenCalledTimes(2);
    expect(abandoned).toHaveBeenCalledOnce();
    expect(scheduleArduinoWake.mock.results[1]?.value).not.toHaveBeenCalled();
    setHorizon(20_004);
    scheduleArduinoWake.mock.calls[0]![1]();
    expect(executor.advances).toHaveLength(2);
    scheduleArduinoWake.mock.calls[1]![1]();
    expect(executor.advances[2]?.requestedHorizonMicroseconds).toBe(20_004);
    controller.dispose();
  });

  it('abandons dispatch if cancelling the pending timer stops the simulation', async () => {
    const { controller, executor, tick, scheduleArduinoWake } = await start(
      true,
      withSketch(shortSource),
      false,
    );
    const cancel = vi.fn(() => controller.stop());
    scheduleArduinoWake.mockReturnValueOnce(cancel);
    tick(10_000);
    tick(20_004);

    expect(cancel).toHaveBeenCalledOnce();
    expect(executor.advances).toHaveLength(2);
    controller.dispose();
  });

  it('falls back to the actual host demand if a scheduling callback fires synchronously', async () => {
    const { controller, executor, tick, scheduleArduinoWake } = await start(
      true,
      withSketch(shortSource),
      false,
    );
    const cancel = vi.fn();
    scheduleArduinoWake.mockImplementationOnce((_due, dispatch) => {
      dispatch();
      return cancel;
    });
    tick(10_000);

    expect(cancel).toHaveBeenCalledOnce();
    expect(executor.advances[2]?.requestedHorizonMicroseconds).toBe(10_000);
    controller.dispose();
  });

  it('authorizes a prepared wake against elapsed host time and revokes it on pause and input', async () => {
    const quiet = withSketch(quietSource);
    for (const action of ['wake', 'pause', 'input', 'stop', 'replace'] as const) {
      const executor = Object.assign(new FakeExecutor(), {
        prepareAdvance: vi.fn(() => 'prepared'),
        discardPreparedAdvance: vi.fn(),
      });

      const { controller, complete, scheduleArduinoWake, setHorizon } = await start(
        true,
        quiet,
        false,
        executor,
      );
      for (const [index, target] of [20_668, 40_336].entries()) {
        setHorizon(target);
        scheduleArduinoWake.mock.calls[index]![1]();
        await complete();
      }
      expect(executor.prepareAdvance).toHaveBeenCalledTimes(1);
      const before = executor.advances.length;
      const horizon = 60_005;
      expect(controller.committedHorizonMicroseconds).toBe(40_336);
      expect(executor.advances).toHaveLength(before);
      const wake = scheduleArduinoWake.mock.calls[2]![1];
      if (action === 'pause') controller.setPaused(true);
      if (action === 'input') controller.sendSerialRx('uno', 'A', 41_000);
      if (action === 'stop') controller.stop();
      if (action === 'replace') controller.update(withSketch(shortSource), 41_000);
      setHorizon(horizon + 10);
      wake();
      if (action === 'wake') {
        expect(executor.advances.at(-1)).toMatchObject({
          requestedHorizonMicroseconds: horizon + 10,
          inputEvents: [],
          preparedRequestId: 'prepared',
        });
        expect(controller.committedHorizonMicroseconds).toBe(40_336);
        expect((await complete()).ledTemporal?.arduinoIndicators?.[0]?.samples).toContainEqual({
          atMicroseconds: 60_004,
          voltage: 0,
        });
      } else {
        expect(executor.advances.every((call) => call.preparedRequestId === undefined)).toBe(true);
        if (action === 'pause' || action === 'stop')
          expect(executor.discardPreparedAdvance).toHaveBeenCalled();
      }
      controller.dispose();
    }
  });

  it('keeps variant-only monitor edits non-structural while the model is being checked', () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const original = withSketch(quietSource);
    const sketch = (arduinoSerialOpen: boolean) => ({
      ...original,
      components: original.components.map((component) =>
        component.id === 'uno'
          ? {
              ...component,
              componentTypeId: 'legacy-board',
              variantId: 'arduino-uno',
              stateProperties: { ...component.stateProperties, arduinoSerialOpen },
            }
          : component,
      ),
    });
    try {
      controller.start('imported', sketch(false), { onResult: vi.fn(), onFailure: vi.fn() });
      controller.update(sketch(true), 0);
      expect(executor.generation).toBe(1);
      expect(executor.preflights).toHaveLength(1);
    } finally {
      controller.dispose();
    }
  });

  it('keeps the running Uno and its in-flight Serial data across monitor toggles', async () => {
    const sketch = withSketch(
      quietSource.replace(
        'pinMode(13,OUTPUT);',
        'pinMode(13,OUTPUT);Serial.begin(115200);Serial.println(7);',
      ),
    );
    const monitor = (arduinoSerialOpen: boolean) => ({
      ...sketch,
      components: sketch.components.map((component) =>
        component.id === 'uno'
          ? { ...component, stateProperties: { ...component.stateProperties, arduinoSerialOpen } }
          : component,
      ),
    });
    const { controller, executor, complete, setHorizon } = await start(false, sketch, false);
    try {
      setHorizon(2_000);
      controller.sendSerialRx('uno', 'X', 2_000);
      setHorizon(3_000);
      controller.update(monitor(true), 3_000);
      expect(executor.generation).toBe(1);
      const received = await complete();
      expect(received.serial).toMatchObject([
        {
          componentId: 'uno',
          begun: true,
          baudRate: 115200,
          tx: [{ text: '7\n' }],
          rxPendingBytes: 1,
        },
      ]);
      const opened = await complete();
      expect(opened.committedHorizonMicroseconds).toBe(3_000);
      const closed = monitor(false);
      setHorizon(4_000);
      controller.update(closed, 4_000);
      expect(executor.preflights).toHaveLength(1);
      const hidden = await complete();
      expect(hidden.committedHorizonMicroseconds).toBe(4_000);
      for (const frame of [opened, hidden]) {
        expect(frame.serial).toEqual(received.serial);
        expect(frame.state.continuation?.documentDigest).toBe(
          received.state.continuation!.documentDigest,
        );
      }
      controller.restart(closed);
      expect(executor.generation).toBe(2);
      expect(controller.committedHorizonMicroseconds).toBe(0);
    } finally {
      controller.dispose();
    }
  });

  it('timestamps Serial input after the full in-flight horizon of a late Arduino wake', async () => {
    const executor = Object.assign(new FakeExecutor(), { prepareAdvance: () => 'sleep' });
    const { controller, scheduleArduinoWake, complete, setHorizon } = await start(
      true,
      withSketch(quietSource),
      false,
      executor,
    );
    for (const [index, time] of [20_668, 40_336].entries()) {
      setHorizon(time);
      scheduleArduinoWake.mock.calls[index]![1]();
      await complete();
    }

    const [deadline, wake] = scheduleArduinoWake.mock.calls[2]!;
    expect(deadline).toBe(60_004);
    setHorizon(61_400);
    wake();
    expect(executor.advances.at(-1)?.requestedHorizonMicroseconds).toBe(61_400);
    controller.sendSerialRx('uno', 'X', 61_401);
    expect((await complete()).committedHorizonMicroseconds).toBe(61_400);
    expect(executor.advances.at(-1)?.inputEvents).toEqual([
      { targetId: 'uno', operation: 'serialRx', atMicroseconds: 61_401, payload: 'X' },
    ]);
    controller.dispose();
  });

  it.each(['wake', 'input'] as const)(
    'arms an imminent unbalanced MCU wake from its ready response, with priority for %s',
    async (action) => {
      const executor = Object.assign(new FakeExecutor(), {
        prepareAdvance: vi.fn(() => 'imminent-wake'),
        discardPreparedAdvance: vi.fn(),
      });
      const source = withSketch(shortSource);
      const { controller, tick, complete, setHorizon, scheduleArduinoWake } = await start(
        true,
        source,
        false,
        executor,
      );
      tick(21_500);
      await complete();
      tick(41_500);
      setHorizon(54_000);
      await complete();
      const [due, fire] = scheduleArduinoWake.mock.calls.at(-1)!;
      expect(due).toBe(60_009);
      expect(executor.prepareAdvance).toHaveBeenCalledOnce();
      expect(executor.advances.at(-1)?.requestedHorizonMicroseconds).toBe(41_500);
      if (action === 'input') controller.sendSerialRx('uno', 'X', 55_000);
      setHorizon(61_400);
      fire();
      if (action === 'input') {
        expect(scheduleArduinoWake.mock.results.at(-1)?.value).toHaveBeenCalledOnce();
        expect(executor.advances.at(-1)?.inputEvents).toEqual([
          { atMicroseconds: 41_501, targetId: 'uno', operation: 'serialRx', payload: 'X' },
        ]);
        expect(executor.advances.at(-1)?.preparedRequestId).toBeUndefined();
      } else {
        expect(executor.advances.at(-1)).toMatchObject({
          requestedHorizonMicroseconds: 61_400,
          preparedRequestId: 'imminent-wake',
          inputEvents: [],
        });
        setHorizon(75_000);
        const actual = await complete();
        expect(actual.ledTemporal?.arduinoIndicators?.[0]?.samples).toContainEqual({
          atMicroseconds: due,
          voltage: 0,
        });
        const ordinary = await start(false, source, false);
        for (const horizon of [21_500, 41_500]) {
          ordinary.tick(horizon);
          await ordinary.complete();
        }
        ordinary.tick(61_400);
        expect(actual).toEqual(await ordinary.complete());
        const [nextDue, fireNext] = scheduleArduinoWake.mock.calls.at(-1)!;
        expect(nextDue).toBe(80_011);
        setHorizon(81_400);
        fireNext();
        const high = await complete();
        const rising = high.ledTemporal?.arduinoIndicators?.[0]?.samples.find(
          (sample) => sample.atMicroseconds === 80_012,
        );
        expect(rising?.voltage).toBeGreaterThan(2.5);
        ordinary.tick(81_400);
        expect(high).toEqual(await ordinary.complete());
        ordinary.controller.dispose();
      }
      controller.dispose();
    },
  );

  it('balances a confirmed long sleep and schedules each next boundary without another poll', async () => {
    const quiet = withSketch(quietSource);
    const { controller, executor, tick, scheduleArduinoWake, complete, setHorizon } = await start(
      true,
      quiet,
      false,
    );
    const horizons = () => executor.advances.map((call) => call.requestedHorizonMicroseconds);
    const deadlines = () => scheduleArduinoWake.mock.calls.map(([due]) => due);
    expect(deadlines()).toEqual([20_668]);
    tick(10_000);
    tick(20_000);
    expect(horizons()).toEqual([0, 1000]);

    setHorizon(20_668);
    scheduleArduinoWake.mock.calls[0]![1]();
    expect(horizons()).toEqual([0, 1000, 20_668]);
    await complete();
    expect(deadlines()).toEqual([20_668, 40_336]);

    setHorizon(40_336);
    scheduleArduinoWake.mock.calls[1]![1]();
    expect(horizons()).toEqual([0, 1000, 20_668, 40_336]);
    await complete();
    expect(deadlines()).toEqual([20_668, 40_336, 60_004]);

    setHorizon(60_013);
    scheduleArduinoWake.mock.calls[2]![1]();
    expect(horizons()).toEqual([0, 1000, 20_668, 40_336, 60_013]);
    const edge = await complete();
    expect(edge.ledTemporal?.arduinoIndicators?.[0]?.samples).toContainEqual({
      atMicroseconds: 60_004,
      voltage: 0,
    });

    const ordinary = await start(false, quiet, false);
    for (const time of [10_000, 20_000, 26_000, 30_000, 40_000, 51_000, 55_000]) {
      ordinary.tick(time);
      await ordinary.complete();
    }
    ordinary.tick(60_013);
    const partitioned = await ordinary.complete();
    expect(edge.state).toEqual(partitioned.state);
    expect(edge.result).toEqual(partitioned.result);
    expect(edge.diagnostics).toEqual(partitioned.diagnostics);
    ordinary.controller.dispose();
    controller.dispose();
  });

  it('keeps the last short tail of the same balanced sleep available for its actual wake', async () => {
    const quiet = withSketch(quietSource.replaceAll('delay(60)', 'delay(30)'));
    const { controller, executor, scheduleArduinoWake, complete, setHorizon } = await start(
      true,
      quiet,
      false,
    );
    const horizons = () => executor.advances.map((call) => call.requestedHorizonMicroseconds);
    const deadlines = () => scheduleArduinoWake.mock.calls.map(([due]) => due);
    expect(deadlines()).toEqual([15_502]);

    // The host was busy when the earlier refresh was due. Its real elapsed
    // demand leaves a tail shorter than the minimum for a new wake.
    setHorizon(26_000);
    scheduleArduinoWake.mock.calls[0]![1]();
    const hold = await complete();
    expect(horizons()).toEqual([0, 1000, 26_000]);
    expect(deadlines()).toEqual([15_502, 30_004]);

    setHorizon(30_002);
    scheduleArduinoWake.mock.calls[1]![1]();
    expect(horizons()).toEqual([0, 1000, 26_000]);
    expect(deadlines()).toEqual([15_502, 30_004, 30_004]);

    setHorizon(30_008);
    scheduleArduinoWake.mock.calls[2]![1]();
    const edge = await complete();
    expect(horizons()).toEqual([0, 1000, 26_000, 30_008]);
    const samples = (advance: SimulationTimedAdvancePayload) =>
      advance.ledTemporal?.arduinoIndicators?.[0]?.samples.map(({ atMicroseconds, voltage }) => [
        atMicroseconds,
        voltage > 0,
      ]);
    expect(samples(hold)).toEqual([
      [1000, true],
      [26_000, true],
    ]);
    expect(samples(edge)).toEqual([
      [26_000, true],
      [30_004, false],
      [30_008, false],
    ]);

    const ordinary = await start(false, quiet, false);
    ordinary.tick(26_000);
    expect((await ordinary.complete()).ledTemporal).toEqual(hold.ledTemporal);
    ordinary.tick(30_008);
    const partitioned = await ordinary.complete();
    expect(edge.ledTemporal).toEqual(partitioned.ledTemporal);
    expect(edge.state).toEqual(partitioned.state);
    expect(edge.result).toEqual(partitioned.result);
    expect(edge.diagnostics).toEqual(partitioned.diagnostics);
    ordinary.controller.dispose();
    controller.dispose();
  });

  it('discards an idle tail registered while the host changes its clock origin', async () => {
    const quiet = withSketch(quietSource.replaceAll('delay(60)', 'delay(30)'));
    const { controller, executor, scheduleArduinoWake, setHorizon, complete } = await start(
      true,
      quiet,
      false,
    );
    setHorizon(26_000);
    scheduleArduinoWake.mock.calls[0]![1]();
    const cancel = vi.fn();
    scheduleArduinoWake.mockImplementationOnce(() => {
      controller.reanchorHostDemand();
      return cancel;
    });
    await complete();

    expect(scheduleArduinoWake.mock.calls.map(([due]) => due)).toEqual([15_502, 30_004]);
    expect(cancel).toHaveBeenCalledOnce();
    setHorizon(30_008);
    scheduleArduinoWake.mock.calls[1]![1]();
    expect(executor.advances.map((advance) => advance.requestedHorizonMicroseconds)).toEqual([
      0, 1000, 26_000,
    ]);
    controller.dispose();
  });

  it.each(['ground', 'second output'] as const)(
    'refreshes an active 1 ms optical mean before coalescing again after a burst with %s',
    async (returnPin) => {
      const otherOutput = returnPin === 'second output';
      const setup = otherOutput
        ? 'pinMode(13,OUTPUT);pinMode(12,OUTPUT);digitalWrite(13,HIGH);digitalWrite(12,HIGH);'
        : 'pinMode(13,OUTPUT);';
      const high = otherOutput ? 'digitalWrite(12,LOW);' : 'digitalWrite(13,HIGH);';
      const low = otherOutput ? 'digitalWrite(12,HIGH);' : 'digitalWrite(13,LOW);';
      const burst = withSketch(
        `void setup(){${setup}}void loop(){for(int i=0;i<6;i++){${high}delay(1);${low}delay(1);}delay(60);}`,
      );
      const fixture = otherOutput
        ? {
            ...burst,
            components: [
              ...burst.components.map((component) =>
                component.id === 'uno'
                  ? { ...component, pinIds: [...(component.pinIds ?? []), 'd12'] }
                  : component,
              ),
              {
                ...burst.components.find((component) => component.id === 'r')!,
                id: 'pull',
                value: 10_000,
              },
            ],
            connections: [
              ...burst.connections.map((wire) =>
                wire.id === 'w3' ? { ...wire, to: { componentId: 'uno', terminal: 'd12' } } : wire,
              ),
              {
                id: 'w4',
                from: { componentId: 'led', terminal: 'cathode' },
                to: { componentId: 'pull', terminal: 'lead-1' },
              },
              {
                id: 'w5',
                from: { componentId: 'pull', terminal: 'lead-2' },
                to: { componentId: 'uno', terminal: 'power-gnd-1' },
              },
            ],
          }
        : burst;
      const { controller, executor, tick, scheduleArduinoWake, complete, presentation } =
        await start(true, fixture, false);
      tick(10_000);
      await complete();
      const fast = presentation.prepareFrame(16_700)!;
      expect(fast.brightness.get('led')).toBeGreaterThan(0);
      expect(presentation.acknowledgeFrame(fast, 16_700)).toBe(true);

      tick(20_000);
      await complete();
      tick(30_000);
      expect(executor.advances.at(-1)?.requestedHorizonMicroseconds).toBe(30_000);
      expect(scheduleArduinoWake).not.toHaveBeenCalled();
      await complete();
      const quiet = presentation.prepareFrame(33_400)!;
      expect(quiet.brightness.get('led')).toBe(0);
      expect(presentation.acknowledgeFrame(quiet, 33_400)).toBe(true);
      tick(40_000);
      expect(scheduleArduinoWake).toHaveBeenCalledExactlyOnceWith(
        returnPin === 'ground' ? 51_031 : 51_032,
        expect.any(Function),
      );
      controller.dispose();
    },
  );

  it.each(['invalid', 'truncated'] as const)(
    'keeps ordinary polls after an %s optical observation',
    async (kind) => {
      const {
        controller,
        executor,
        tick,
        scheduleArduinoWake,
        complete,
        setHorizon,
        presentation,
      } = await start(true, withSketch(quietSource), false);
      tick(10_000);
      setHorizon(26_000);
      scheduleArduinoWake.mock.calls[0]![1]();
      await complete((advance) => {
        const temporal = advance.ledTemporal!;
        const [led, ...other] = temporal.components;
        const channel =
          kind === 'invalid' ? { ...led!, brightnessIntegral: -1 } : { ...led!, truncated: true };
        return { ...advance, ledTemporal: { ...temporal, components: [channel, ...other] } };
      });
      if (kind === 'invalid') expect(presentation.displayedFrame).toBeNull();
      tick(30_000);
      expect(scheduleArduinoWake).toHaveBeenCalledTimes(1);
      expect(executor.advances.at(-1)?.requestedHorizonMicroseconds).toBe(30_000);
      controller.dispose();
    },
  );

  it.each([
    ['1 ms delay', quietSource.replaceAll('delay(60)', 'delay(1)'), 330],
    ['PWM', 'void setup(){pinMode(9,OUTPUT);}void loop(){analogWrite(9,128);delay(60);}', 330],
    ['overload', quietSource, 0.1],
    [
      'Serial',
      quietSource.replace('pinMode(13,OUTPUT);', 'pinMode(13,OUTPUT);Serial.begin(9600);'),
      330,
    ],
  ])('keeps ordinary polling for %s', async (_name, source, resistance) => {
    const { controller, tick, scheduleArduinoWake, executor } = await start(
      true,
      withSketch(source, resistance),
      false,
    );
    tick(10_000);
    expect(scheduleArduinoWake).not.toHaveBeenCalled();
    expect(executor.advances.map((call) => call.requestedHorizonMicroseconds)).toEqual([
      0, 1000, 10_000,
    ]);
    controller.dispose();
  });

  it.each(['input', 'source', 'pause', 'new clock origin', 'restart', 'stop'] as const)(
    'cancels a coalesced refresh immediately on %s',
    async (action) => {
      const quiet = withSketch(quietSource);
      const { controller, executor, tick, scheduleArduinoWake, setHorizon } = await start(
        true,
        quiet,
        false,
      );
      tick(10_000);
      expect(scheduleArduinoWake).toHaveBeenCalledExactlyOnceWith(20_668, expect.any(Function));
      if (action === 'input') controller.sendSerialRx('uno', 'A', 10_000);
      if (action === 'source')
        controller.update(withSketch(quietSource.replace('60', '50')), 10_000);
      if (action === 'pause') controller.setPaused(true);
      if (action === 'new clock origin') controller.reanchorHostDemand();
      if (action === 'restart') controller.restart(quiet);
      if (action === 'stop') controller.stop();
      expect(scheduleArduinoWake.mock.results[0]?.value).toHaveBeenCalledOnce();
      const dispatched = action === 'input' || action === 'source';
      expect(executor.advances).toHaveLength(dispatched ? 3 : 2);
      if (action === 'input')
        expect(executor.advances[2]?.inputEvents).toEqual([
          { atMicroseconds: 1001, targetId: 'uno', operation: 'serialRx', payload: 'A' },
        ]);
      if (action === 'source')
        expect(executor.advances[2]?.document.components).toEqual(
          withSketch(quietSource.replace('60', '50')).components,
        );
      setHorizon(20_668);
      scheduleArduinoWake.mock.calls[0]![1]();
      expect(executor.advances).toHaveLength(dispatched ? 3 : 2);
      controller.dispose();
    },
  );

  it('leaves the Worker slot available for a real elapsed wake instead of dispatching the pre-wake poll', async () => {
    const { controller, executor, tick, scheduleArduinoWake, complete, setHorizon } = await start();
    tick(27_000);
    tick(29_000);
    expect(executor.advances.map((call) => call.requestedHorizonMicroseconds)).toEqual([
      0, 1000, 20_000,
    ]);
    expect(scheduleArduinoWake).toHaveBeenCalledExactlyOnceWith(30_005, expect.any(Function));
    setHorizon(30_006);
    scheduleArduinoWake.mock.calls[0]![1]();
    expect(executor.advances.map((call) => call.requestedHorizonMicroseconds)).toEqual([
      0, 1000, 20_000, 30_006,
    ]);
    const edge = await complete();
    expect(edge.ledTemporal?.arduinoIndicators?.[0]?.samples).toContainEqual({
      atMicroseconds: 30_005,
      voltage: 0,
    });
    const ordinary = await start(false);
    ordinary.tick(27_000);
    expect(ordinary.executor.advances.at(-1)?.requestedHorizonMicroseconds).toBe(27_000);
    await ordinary.complete();
    ordinary.tick(30_006);
    const partitioned = await ordinary.complete();
    expect(edge.state).toEqual(partitioned.state);
    expect(edge.result).toEqual(partitioned.result);
    ordinary.controller.dispose();
    controller.dispose();
  });

  it('cancels a reserved slot and sends Serial input immediately in canonical order', async () => {
    const { controller, executor, tick, scheduleArduinoWake, complete, setHorizon } = await start();
    tick(27_000);
    const staleTimer = scheduleArduinoWake.mock.calls[0]![1];
    const cancel = scheduleArduinoWake.mock.results[0]!.value;
    controller.sendSerialRx('uno', 'A', 27_000);
    controller.sendSerialRx('uno', 'B', 27_000);
    expect(cancel).toHaveBeenCalledOnce();
    setHorizon(30_006);
    staleTimer();
    expect(executor.advances).toHaveLength(4);
    expect(executor.advances[3]?.inputEvents).toEqual([
      { atMicroseconds: 20_001, targetId: 'uno', operation: 'serialRx', payload: 'A' },
    ]);
    await complete();
    expect(executor.advances[4]?.inputEvents).toEqual([
      { atMicroseconds: 27_001, targetId: 'uno', operation: 'serialRx', payload: 'B' },
    ]);
    controller.dispose();
  });

  it('uses the current presentation ceiling if an early wake cannot be rearmed', async () => {
    const { controller, executor, tick, scheduleArduinoWake, setHorizon, complete } = await start();
    try {
      tick(29_200);
      const wake = scheduleArduinoWake.mock.calls[0]![1];
      expect(executor.advances).toHaveLength(3);
      // The incoming host clock now caps the next dispatch below the old poll.
      setHorizon(28_500);
      scheduleArduinoWake.mockImplementationOnce(() => null);
      wake();
      expect(executor.advances).toHaveLength(4);
      expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(28_500);
      const accepted = await complete();
      expect(accepted.committedHorizonMicroseconds).toBe(28_500);
      wake();
      expect(executor.advances).toHaveLength(4);
    } finally {
      controller.dispose();
    }
  });

  it('does not request new work when an early wake loses all uncommitted host demand', async () => {
    const { controller, executor, tick, scheduleArduinoWake, setHorizon } = await start();
    try {
      tick(29_200);
      const wake = scheduleArduinoWake.mock.calls[0]![1];
      setHorizon(19_000);
      scheduleArduinoWake.mockImplementationOnce(() => null);
      wake();
      expect(executor.advances).toHaveLength(3);
      expect(controller.committedHorizonMicroseconds).toBe(20_000);
      tick(30_006);
      expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(30_006);
    } finally {
      controller.dispose();
    }
  });

  it('does not advance ahead of the host clock when a pending wake fires early', async () => {
    const { controller, executor, tick, scheduleArduinoWake, setHorizon } = await start();
    tick(27_000);
    setHorizon(30_004);
    scheduleArduinoWake.mock.calls[0]![1]();
    expect(executor.advances).toHaveLength(3);
    expect(scheduleArduinoWake.mock.calls.map(([due]) => due)).toEqual([30_005, 30_005]);
    setHorizon(30_005);
    scheduleArduinoWake.mock.calls[1]![1]();
    expect(executor.advances[3]?.requestedHorizonMicroseconds).toBe(30_005);
    controller.dispose();
  });

  it('synchronizes a source edit immediately when an ordinary poll was reserved', async () => {
    const { controller, executor, tick, scheduleArduinoWake, setHorizon } = await start();
    tick(27_000);
    const edited = {
      ...document,
      components: document.components.map((component) =>
        component.id === 'uno'
          ? {
              ...component,
              stateProperties: { arduinoSource: 'void setup(){}void loop(){delay(50);}' },
            }
          : component,
      ),
    };
    controller.update(edited, 27_000);
    expect(executor.advances).toHaveLength(4);
    expect(executor.advances[3]?.generationId).toBe(1);
    expect(executor.advances[3]?.document.components).toEqual(edited.components);
    expect(scheduleArduinoWake.mock.results[0]?.value).toHaveBeenCalledOnce();
    setHorizon(30_006);
    scheduleArduinoWake.mock.calls[0]![1]();
    expect(executor.advances).toHaveLength(4);
    controller.dispose();
  });

  it.each(['pause', 'restart', 'stop'] as const)(
    'ignores a stale timer after %s',
    async (transition) => {
      const { controller, executor, tick, scheduleArduinoWake, setHorizon } = await start();
      tick(27_000);
      const staleTimer = scheduleArduinoWake.mock.calls[0]![1];
      const cancel = scheduleArduinoWake.mock.results[0]!.value;
      if (transition === 'pause') controller.setPaused(true);
      if (transition === 'restart') controller.restart(document);
      if (transition === 'stop') controller.stop();
      setHorizon(30_006);
      staleTimer();
      expect(cancel).toHaveBeenCalledOnce();
      expect(executor.advances.map((call) => call.requestedHorizonMicroseconds)).toEqual([
        0, 1000, 20_000,
      ]);
      controller.dispose();
    },
  );
});

describe('Electronics canonical Worker controller', () => {
  it('completes H0 at zero rate but blocks positive demand until explicit resume', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onResult = vi.fn();
    controller.start('paused-start', circuit, {
      onResult,
      onFailure: vi.fn(),
      readHostHorizonMicroseconds: () => 90000,
    });
    controller.setPaused(true);
    controller.update(circuit, 90000);
    await completeCanonicalStart(executor, 1);
    expect(executor.advances).toHaveLength(1);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(controller.committedHorizonMicroseconds).toBe(0);
    const reanchor = vi.fn();
    controller.setPaused(false, reanchor);
    expect(reanchor).toHaveBeenCalledWith(0);
    controller.update(circuit, 1000);
    expect(executor.generation).toBe(1);
    expect(executor.advances[1]!.requestedHorizonMicroseconds).toBe(1000);
  });

  it('holds a late response and Serial, then accepts once and retimes paused input after C', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onResult = vi.fn(),
      onSerialProjection = vi.fn();
    controller.start('held', serialCircuit, { onResult, onSerialProjection, onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    controller.update(serialCircuit, 25000);
    controller.setPaused(true);
    const pressed = {
      ...serialCircuit,
      components: serialCircuit.components.map((c) =>
        c.id === 'button' ? { ...c, state: true } : c,
      ),
    };
    controller.update(pressed, 90000);
    controller.sendSerialRx('uno', 'abc', 90000);
    const response = {
      ...timedAdvance('ready', 25000, 25000),
      serial: [
        {
          componentId: 'uno',
          begun: true,
          tx: [{ sequence: 1, atMicroseconds: 10, text: 'once' }],
          rxPendingBytes: 0,
        },
      ],
    };
    const serialCalls = onSerialProjection.mock.calls.length;
    executor.advances[1]!.deferred.resolve(response);
    await flush();
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onSerialProjection).toHaveBeenCalledTimes(serialCalls);
    expect(controller.committedHorizonMicroseconds).toBe(0);
    expect(executor.advances).toHaveLength(2);
    const reanchor = vi.fn();
    onSerialProjection.mockImplementationOnce(() => controller.setPaused(false));
    controller.setPaused(false, reanchor);
    expect(reanchor).toHaveBeenCalledWith(25000);
    expect(onSerialProjection).toHaveBeenCalledTimes(serialCalls + 1);
    expect(executor.advances).toHaveLength(3);
    expect(
      executor.advances[2]!.inputEvents.map((e) => [e.atMicroseconds, e.operation, e.payload]),
    ).toEqual([
      [25001, 'state', true],
      [25002, 'serialRx', 'abc'],
    ]);
    expect(executor.generation).toBe(1);
    controller.setPaused(true);
    controller.setPaused(false);
    expect(onSerialProjection).toHaveBeenCalledTimes(serialCalls + 1);
  });

  it('holds a yielded continuation without dispatching and resumes its observation once', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('yield-pause', circuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    controller.update(circuit, 20000);
    controller.setPaused(true);
    executor.advances[1]!.deferred.resolve(timedAdvance('yielded', 20000, 500));
    await flush();
    expect(controller.committedHorizonMicroseconds).toBe(0);
    expect(executor.advances).toHaveLength(2);
    controller.setPaused(false);
    expect(controller.committedHorizonMicroseconds).toBe(500);
    expect(executor.advances[2]!.requestedHorizonMicroseconds).toBe(500);
    expect(executor.advances[2]!.state.continuation?.committedHorizonMicroseconds).toBe(500);
  });

  it.each(['onInitialReady', 'onResult'] as const)(
    'honours a reentrant pause in %s before any positive pump',
    async (key) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      controller.start('reentrant', circuit, {
        onResult: vi.fn(),
        onFailure: vi.fn(),
        readHostHorizonMicroseconds: () => 90000,
        [key]: () => controller.setPaused(true),
      });
      await completeCanonicalStart(executor, 1);
      await flush();
      expect(executor.advances).toHaveLength(1);
    },
  );

  it.each(['stop', 'restart', 'dispose', 'structure'] as const)(
    'discards a held old-generation result on %s',
    async (operation) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      const onResult = vi.fn();
      controller.start('discard', circuit, { onResult, onFailure: vi.fn() });
      await completeCanonicalStart(executor, 1);
      controller.update(circuit, 20000);
      controller.setPaused(true);
      executor.advances[1]!.deferred.resolve(timedAdvance('ready', 20000, 20000));
      await flush();
      if (operation === 'stop') controller.stop();
      else if (operation === 'dispose') controller.dispose();
      else if (operation === 'structure')
        controller.update(
          {
            ...circuit,
            components: [
              ...circuit.components,
              { id: 'new-r', kind: 'resistor', value: 1000, position: { x: 90, y: 0 } },
            ],
          },
          20000,
        );
      else controller.restart(circuit);
      controller.setPaused(false);
      expect(onResult).toHaveBeenCalledTimes(1);
      expect(controller.committedHorizonMicroseconds).toBe(0);
    },
  );

  it('preserves an edited source synchronization while discarding obsolete ordinary demand on resume', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('source-held', serialCircuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    controller.update(serialCircuit, 25000);
    controller.setPaused(true);
    const edited = {
      ...serialCircuit,
      components: serialCircuit.components.map((c) =>
        c.id === 'uno'
          ? { ...c, stateProperties: { arduinoSource: 'void loop(){delay(20);}' } }
          : c,
      ),
    };
    controller.update(edited, 90000);
    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 25000, 25000));
    await flush();
    controller.setPaused(false);
    expect(executor.advances).toHaveLength(3);
    expect(executor.advances[2]!.requestedHorizonMicroseconds).toBe(25000);
    expect(
      executor.advances[2]!.document.components.find((c) => c.id === 'uno')!.stateProperties
        ?.arduinoSource,
    ).toBe('void loop(){delay(20);}');
  });

  it('blocks the remaining positive pump when onResult requests pause reentrantly', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let frames = 0;
    controller.start('positive-reentrant', circuit, {
      onResult: () => {
        if (++frames === 2) controller.setPaused(true);
      },
      onFailure: vi.fn(),
    });
    await completeCanonicalStart(executor, 1);
    controller.update(circuit, 90000);
    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 25000, 25000));
    await flush();
    expect(controller.committedHorizonMicroseconds).toBe(25000);
    expect(executor.advances).toHaveLength(2);
  });

  it('rechecks a pause requested inside the host-demand callback before dispatch', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let pauseOnRead = false;
    controller.start('host-reentrant', circuit, {
      onResult: vi.fn(),
      onFailure: vi.fn(),
      readHostHorizonMicroseconds: () => {
        if (pauseOnRead) controller.setPaused(true);
        return pauseOnRead ? 90000 : 0;
      },
    });
    await completeCanonicalStart(executor, 1);
    pauseOnRead = true;
    controller.update(circuit, 90000);
    expect(executor.advances).toHaveLength(1);
  });

  it('charges only time spent after the complete zero receipt, before Serial projection', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let elapsed = 0;
    let receipt: number | undefined;
    let started: number | undefined;
    const failure = vi.fn();
    controller.start('receipt', circuit, {
      onInitialReceipt: () => {
        receipt = elapsed;
      },
      onSerialProjection: () => {
        elapsed += 500;
      },
      onInitialReady: () => {
        started = receipt ?? elapsed;
      },
      readHostHorizonMicroseconds: () => (started === undefined ? null : elapsed - started),
      onResult: vi.fn(),
      onFailure: failure,
    });
    executor.preflights[0]!.resolve(result(1));
    await flush();
    elapsed = 90_000;
    expect(receipt).toBeUndefined();
    executor.advances[0]!.deferred.resolve(timedAdvance('ready', 0, 0));
    await flush();
    expect(executor.advances.map((call) => call.requestedHorizonMicroseconds)).toEqual([0, 500]);
    expect(failure).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('pulls already elapsed positive host demand immediately after H0 without an external tick', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let horizon = 0;
    controller.start('bootstrap', circuit, {
      onInitialReady: () => {
        horizon = 500;
      },
      readHostHorizonMicroseconds: () => horizon,
      onResult: vi.fn(),
      onFailure: vi.fn(),
    });
    await completeCanonicalStart(executor, 1);
    expect(executor.advances.map((call) => call.requestedHorizonMicroseconds)).toEqual([0, 500]);
    controller.dispose();
  });

  it('caps the first lawful host observation at 1ms and retains the complete remaining demand', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('bootstrap', circuit, {
      onResult: vi.fn(),
      onFailure: vi.fn(),
      readHostHorizonMicroseconds: () => 40_000,
    });
    await completeCanonicalStart(executor, 1);
    expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(1000);
    for (const [from, to] of [
      [0, 1000],
      [1000, 26000],
      [26000, 40000],
    ] as const) {
      const call = executor.advances.at(-1)!;
      expect(call.requestedHorizonMicroseconds).toBe(to);
      expect(call.state.continuation?.committedHorizonMicroseconds ?? 0).toBe(from);
      call.deferred.resolve(timedAdvance('ready', to, to));
      await flush();
    }
    expect(executor.advances.map((call) => call.requestedHorizonMicroseconds)).toEqual([
      0, 1000, 26000, 40000,
    ]);
    controller.dispose();
  });

  it('retries a zero clock once in a guarded microtask without waiting for RAF or interval', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const read = vi.fn().mockReturnValueOnce(0).mockReturnValue(300);
    controller.start('bootstrap', circuit, {
      onResult: vi.fn(),
      onFailure: vi.fn(),
      readHostHorizonMicroseconds: read,
    });
    await completeCanonicalStart(executor, 1);
    expect(executor.advances.map((call) => call.requestedHorizonMicroseconds)).toEqual([0, 300]);
    controller.dispose();
  });

  it.each([null, undefined, NaN, Infinity, -1, 0.5, 0])(
    'does not invent positive demand for invalid/zero host %s',
    async (host) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      const read = vi.fn(() => host);
      controller.start('bootstrap', circuit, {
        onResult: vi.fn(),
        onFailure: vi.fn(),
        readHostHorizonMicroseconds: read as unknown as () => number | null,
      });
      await completeCanonicalStart(executor, 1);
      await flush();
      expect(executor.advances).toHaveLength(1);
      expect(read).toHaveBeenCalledTimes(host === 0 ? 2 : 1);
      controller.dispose();
    },
  );

  it.each(['Stop', 'Reset', 'source'] as const)(
    'rejects H0 bootstrap after a reentrant onResult %s',
    async (action) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      const read = vi.fn(() => 40000);
      controller.start('bootstrap', serialCircuit, {
        readHostHorizonMicroseconds: read,
        onFailure: vi.fn(),
        onResult: () => {
          if (action === 'Stop') controller.stop();
          if (action === 'Reset') controller.restart(serialCircuit);
          if (action === 'source')
            controller.update(
              {
                ...serialCircuit,
                components: serialCircuit.components.map((c) =>
                  c.id === 'uno'
                    ? {
                        ...c,
                        stateProperties: { arduinoSource: 'void setup(){}void loop(){delay(77);}' },
                      }
                    : c,
                ),
              },
              0,
            );
        },
      });
      await completeCanonicalStart(executor, 1);
      if (action === 'source') {
        // The source update itself owns a fresh host read/dispatch; H0 must not
        // add a stale bootstrap after that reentrant valid command.
        expect(read).toHaveBeenCalledTimes(1);
        expect(executor.advances).toHaveLength(2);
        expect(executor.advances[1]!.requestedHorizonMicroseconds).toBe(1000);
        expect(
          executor.advances[1]!.document.components.find((c) => c.id === 'uno')!.stateProperties!
            .arduinoSource,
        ).toContain('delay(77)');
      } else {
        expect(read).not.toHaveBeenCalled();
        expect(
          executor.advances.filter((call) => call.requestedHorizonMicroseconds > 0),
        ).toHaveLength(0);
      }
      controller.dispose();
    },
  );

  it('cancels a zero-clock microtask when Stop is queued by H0 publication', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const read = vi.fn().mockReturnValueOnce(0).mockReturnValue(40000);
    controller.start('bootstrap', circuit, {
      readHostHorizonMicroseconds: read,
      onFailure: vi.fn(),
      onResult: () => queueMicrotask(() => controller.stop()),
    });
    await completeCanonicalStart(executor, 1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(executor.advances).toHaveLength(1);
    controller.dispose();
  });

  it.each(['elapsed', 'zero', 'reentrant', 'stop', 'reanchor', 'poll'] as const)(
    'uses one cancellable host wake after two zero reads at H0 (%s)',
    async (action) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      let host = 0;
      let reads = 0;
      const cancel = vi.fn();
      const schedule = vi.fn<NonNullable<LiveSimulationWorkerCallbacks['scheduleArduinoWake']>>(
        () => cancel,
      );
      controller.start('bootstrap', circuit, {
        onResult: vi.fn(),
        onFailure: vi.fn(),
        readHostHorizonMicroseconds: () => {
          if (++reads === 3 && action === 'reentrant') {
            controller.reanchorHostDemand();
            host = 0;
            return 500;
          }
          return host;
        },
        onInitialReady: vi.fn(),
        scheduleArduinoWake: schedule,
      });
      await completeCanonicalStart(executor, 1);
      expect(executor.advances).toHaveLength(1);
      expect(schedule).toHaveBeenCalledTimes(1);
      const [due, dispatch] = schedule.mock.calls[0]!;
      expect(due).toBe(1000);
      if (action !== 'zero') host = 500;
      if (action === 'stop') controller.stop();
      if (action === 'reanchor') controller.reanchorHostDemand();
      if (action === 'poll') controller.update(circuit, host);
      dispatch();
      await flush();
      expect(schedule).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledTimes(['stop', 'reanchor', 'poll'].includes(action) ? 1 : 0);
      expect(executor.advances.map((call) => call.requestedHorizonMicroseconds)).toEqual(
        action === 'elapsed' || action === 'poll' ? [0, 500] : [0],
      );
      controller.dispose();
    },
  );

  it('retains the first positive slice after both H0 clock reads round to zero', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let host = 0;
    controller.start('bootstrap', circuit, {
      onResult: vi.fn(),
      onFailure: vi.fn(),
      readHostHorizonMicroseconds: () => host,
    });
    await completeCanonicalStart(executor, 1);
    expect(executor.advances).toHaveLength(1);
    host = 40000;
    controller.update(circuit, host);
    expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(1000);
    for (const to of [1000, 26000, 40000]) {
      const call = executor.advances.at(-1)!;
      expect(call.requestedHorizonMicroseconds).toBe(to);
      call.deferred.resolve(timedAdvance('ready', to, to));
      await flush();
    }
    expect(executor.advances.map((call) => call.requestedHorizonMicroseconds)).toEqual([
      0, 1000, 26000, 40000,
    ]);
    controller.dispose();
  });

  it.each([null, undefined, NaN, Infinity, -1, 0.5])(
    'retains the first slice after invalid H0 host %s becomes lawful',
    async (initial) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      let host: number | null | undefined = initial;
      controller.start('bootstrap', circuit, {
        onResult: vi.fn(),
        onFailure: vi.fn(),
        readHostHorizonMicroseconds: (() => host) as unknown as () => number | null,
      });
      await completeCanonicalStart(executor, 1);
      host = 40000;
      controller.update(circuit, host);
      expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(1000);
      controller.dispose();
    },
  );

  it('preserves input priority and its canonical committed-time timestamp with a pending first slice', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let host = 0;
    controller.start('bootstrap', circuit, {
      onResult: vi.fn(),
      onFailure: vi.fn(),
      readHostHorizonMicroseconds: () => host,
    });
    await completeCanonicalStart(executor, 1);
    host = 5000;
    controller.update(
      {
        ...circuit,
        components: circuit.components.map((c) => (c.id === 'button' ? { ...c, state: true } : c)),
      },
      host,
    );
    const call = executor.advances.at(-1)!;
    expect(call.requestedHorizonMicroseconds).toBe(5000);
    expect(call.inputEvents).toEqual([
      { atMicroseconds: 1, targetId: 'button', operation: 'state', payload: true },
    ]);
    controller.dispose();
  });

  it('does not consume first complete observation on an equal-time yielded checkpoint', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('bootstrap', circuit, {
      onResult: vi.fn(),
      onFailure: vi.fn(),
      readHostHorizonMicroseconds: () => 40000,
    });
    await completeCanonicalStart(executor, 1);
    executor.advances.at(-1)!.deferred.resolve(timedAdvance('yielded', 1000, 0));
    await flush();
    expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(0);
    executor.advances.at(-1)!.deferred.resolve(timedAdvance('ready', 0, 0));
    await flush();
    expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(1000);
    controller.dispose();
  });

  it('does not dispatch fulfilled host ticks and resumes only for new demand', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    controller.update(circuit, 6_250);
    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 6_250, 6_250));
    await flush();
    for (const horizon of [6_250, 6_250, 6_249, 0, 6_250]) controller.update(circuit, horizon);
    expect(executor.advances).toHaveLength(2);
    controller.update(circuit, 6_251);
    expect(executor.advances).toHaveLength(3);
    expect(executor.advances[2]!.requestedHorizonMicroseconds).toBe(6_251);
    expect(executor.advances[2]!.state.continuation?.committedHorizonMicroseconds).toBe(6_250);
    controller.dispose();
  });

  it('retains same-horizon Arduino source edits queued behind an advance', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', serialCircuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    controller.update(serialCircuit, 6_250);
    const edited: SchematicDocument = {
      ...serialCircuit,
      components: serialCircuit.components.map((component) =>
        component.id === 'uno'
          ? {
              ...component,
              stateProperties: { arduinoSource: 'void setup(){}void loop(){delay(50);}' },
            }
          : component,
      ),
    };
    controller.update(edited, 6_250);
    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 6_250, 6_250));
    await flush();
    expect(executor.advances).toHaveLength(3);
    expect(executor.advances[2]!.requestedHorizonMicroseconds).toBe(6_250);
    expect(
      executor.advances[2]!.document.components.find((part) => part.id === 'uno')?.stateProperties
        ?.arduinoSource,
    ).toBe('void setup(){}void loop(){delay(50);}');
    executor.advances[2]!.deferred.resolve(timedAdvance('ready', 6_250, 6_250));
    await flush();
    controller.update(
      { ...edited, components: edited.components.map((part) => ({ ...part })) },
      6_250,
    );
    expect(executor.advances).toHaveLength(3);
    expect(executor.generation).toBe(1);
    controller.dispose();
  });

  it('forwards the accepted clock profile even when that profile has no temporal history', async () => {
    for (const clockProfileId of [
      'dc-inputs-v1',
      'rc-inputs-v2',
      'electrothermal-v1',
      'electrothermal-events-v2',
    ]) {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      const onResult = vi.fn();
      controller.start('project-a', circuit, { onResult, onFailure: vi.fn() });
      executor.preflights[0]!.resolve(result(1));
      await flush();
      const startup = timedAdvance('ready', 0, 0);
      executor.advances[0]!.deferred.resolve({
        ...startup,
        state: {
          ...startup.state,
          continuation: {
            ...timedState(1).continuation!,
            committedHorizonMicroseconds: 0,
            clockProfileId,
          },
        },
      });
      await flush();
      expect(onResult).toHaveBeenCalledExactlyOnceWith(result(1), undefined, clockProfileId);
      controller.stop();
    }
  });

  const displayWithPot = (wiperPosition: number): SchematicDocument => ({
    ...circuit,
    components: [
      ...circuit.components,
      { id: 'pot', kind: 'potentiometer', value: 10000, wiperPosition, position: { x: 75, y: 0 } },
      { id: 'display', kind: 'seven-segment', value: 1, position: { x: 100, y: 0 } },
    ],
  });

  it.each([
    'ready',
    'during',
    'boundary',
    'later',
    'paused',
    'stop',
    'reanchor',
    'cap',
    'callback',
    'gesture',
    'equal-time',
    'backlog',
    'turns',
    'tick',
    'tick-input',
    'manual',
  ] as const)(
    'grants at most two elapsed intervals and rechecks the second before acceptance (%s)',
    async (mode) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor, 'pointer');
      let host = 0;
      let sample = 12_000;
      let order = 1;
      const history: number[] = [];
      const onFailure = vi.fn();
      const step = (at: number): SimulationTimedAdvancePayload => {
        const value = timedAdvance('ready', at, at);
        return {
          ...value,
          state: {
            ...value.state,
            continuation: { ...value.state.continuation!, clockProfileId: 'electrothermal-v1' },
          },
        };
      };
      const start = displayWithPot(0.5);
      controller.start('elapsed', start, {
        liveClock: createLiveHostClock({
          enabled: () => mode !== 'manual',
          elapsed: () => host,
          wiperTime: () => sample,
          wiperOrder: () => order,
        }),
        readHostHorizonMicroseconds: () => host,
        onCommittedHorizon: (at) => {
          history.push(at);
          if (at === 26_000 && mode === 'stop') controller.stop();
          if (at === 26_000 && mode === 'callback') controller.update(displayWithPot(0.3), host);
        },
        onResult: vi.fn(),
        onFailure,
      });
      await completeCanonicalStart(executor, 1);
      host = 1_000;
      controller.update(start, host);
      executor.advances[1]!.deferred.resolve(step(host));
      await flush();
      if (mode === 'tick' || mode === 'tick-input') {
        host = 20_999;
        controller.update(start, host);
        expect(executor.advances).toHaveLength(2);
        if (mode === 'tick') {
          host++;
          controller.update(start, host);
          expect(executor.advances[2]!.requestedHorizonMicroseconds).toBe(host);
        } else {
          controller.sampleWiper(start, 'pot', 1, 15000, 1);
          expect(executor.advances[2]!.inputEvents).toMatchObject([
            { payload: 1, atMicroseconds: 15000 },
          ]);
        }
        controller.stop();
        return;
      }
      if (mode === 'turns') {
        // A busy worker holds the same pair across several direction changes.
        // Each sampled interval must survive, even after the initial lead is exhausted.
        host = 1_000_000;
        controller.update(start, host);
        const samples = [0, 0.819, 1, 0.309, 0.053, 0];
        const times = [700_000, 780_000, 800_000, 900_000, 904_000, 950_000];
        samples.forEach((value, i) =>
          controller.sampleWiper(start, 'pot', value, times[i]!, i + 1),
        );
        executor.advances[2]!.deferred.resolve({ ...step(26000), following: step(51000) });
        await flush();
        const sent = executor.advances[3]!.inputEvents;
        expect(sent.map((e) => e.payload)).toEqual(samples);
        expect(sent.map((e) => e.atMicroseconds)).toEqual([
          51_001, 101_001, 113_501, 163_501, 167_501, 180_001,
        ]);
        controller.stop();
        return;
      }
      host = mode === 'backlog' ? 1_000_000 : 51_000;
      if (mode === 'backlog') {
        controller.sampleWiper(start, 'pot', 1, 995000, 1);
        const first = executor.advances[2]!;
        expect(first.inputEvents).toMatchObject([{ payload: 1, atMicroseconds: 51001 }]);
        expect(first.clockThroughMicroseconds).toBe(51000);
        controller.sampleWiper(start, 'pot', 0, 999000, 2);
        first.deferred.resolve({ ...step(26000), following: step(51000) });
        await flush();
        expect(executor.advances[3]!.inputEvents).toMatchObject([
          { payload: 0, atMicroseconds: 55001 },
        ]);
        controller.stop();
        return;
      }
      if (mode === 'gesture' || mode === 'equal-time') {
        controller.sampleWiper(start, 'pot', 0.8, 12000, 1);
        // A timer sees the old document, then the first paint lands after
        // the second gesture. Neither can replay or reverse either input.
        controller.update(start, host);
        controller.sampleWiper(start, 'pot', 0.4, mode === 'equal-time' ? 12000 : 41000, 2);
        controller.sampleWiper(start, 'pot', 0.4, 42000, 3);
      }
      controller.update(displayWithPot(0.8), host);
      const call = executor.advances[2]!;
      expect(call.requestedHorizonMicroseconds).toBe(26_000);
      expect(call.inputEvents.map((e) => e.atMicroseconds)).toEqual([
        mode === 'manual' ? 1001 : 12000,
      ]);
      if (mode === 'manual') {
        expect(call.clockThroughMicroseconds).toBeUndefined();
        controller.stop();
        return;
      }
      expect(call.clockThroughMicroseconds).toBe(51_000);
      const revise = vi.fn();
      Object.assign(executor, { reviseUnclaimedWindows: revise });
      order = 2;
      sample =
        mode === 'equal-time'
          ? 12000
          : mode === 'boundary'
            ? 51000
            : mode === 'later'
              ? 51001
              : 41000;
      if (['during', 'boundary', 'later', 'gesture', 'equal-time'].includes(mode))
        controller.update(displayWithPot(0.4), Math.max(host, sample));
      if (mode === 'boundary') expect(revise).toHaveBeenCalledWith(1, undefined, 51000);
      if (mode === 'later') {
        const input = expect.objectContaining({ atMicroseconds: 51001 });
        expect(revise).toHaveBeenCalledWith(1, input, 51001);
        host = 101000;
        controller.update(displayWithPot(0.4), host);
        expect(revise).toHaveBeenLastCalledWith(1, input, host);
        expect(executor.advances).toHaveLength(3);
      }
      if (mode === 'paused') controller.setPaused(true);
      if (mode === 'reanchor') controller.reanchorHostDemand();
      if (mode === 'cap') host = 31000;
      call.deferred.resolve({ ...step(26000), following: step(51000) });
      await flush();
      if (mode === 'paused') {
        expect(controller.committedHorizonMicroseconds).toBe(1000);
        controller.setPaused(false);
      }
      const accepted = mode === 'ready' || mode === 'later';
      expect(history.includes(51000)).toBe(mode === 'ready');
      if (mode !== 'stop')
        expect(controller.committedHorizonMicroseconds).toBe(accepted ? 51000 : 26000);
      if (['during', 'boundary', 'later', 'callback', 'gesture', 'equal-time'].includes(mode)) {
        expect(executor.advances[3]!.inputEvents.map((e) => e.atMicroseconds)).toEqual([
          mode === 'equal-time' ? 26001 : sample,
        ]);
      }
      expect(onFailure).not.toHaveBeenCalled();
      controller.stop();
    },
  );

  it.each([
    { mode: 'pointer', peak: 1, next: 0.9, elapsed: 17_000, gap: 12_500 },
    { mode: 'pointer', peak: 0, next: 0.1, elapsed: 9_000, gap: 9_000 },
    { mode: 'pointer', peak: 0.6, next: 0.55, elapsed: 3_000, gap: 3_000 },
    { mode: 'pointer', peak: 0.6, next: 0.7, elapsed: 17_000, gap: 1 },
    { mode: 'pointer', peak: 0.6, next: 0.5, elapsed: -1, gap: 1 },
    { mode: 'pointer', peak: 0.6, next: 0.5, elapsed: NaN, gap: 1 },
    { mode: 'exact', peak: 1, next: 0.9, elapsed: 17_000, gap: 1 },
  ] as const)(
    'times a queued wiper turn at a held horizon ($mode, $peak → $next, $elapsed µs)',
    async ({ mode, peak, next, elapsed, gap }) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor, mode);
      const onFailure = vi.fn();
      controller.start('turn', displayWithPot(0.5), { onResult: vi.fn(), onFailure });
      await completeCanonicalStart(executor, 1);
      controller.update(displayWithPot(0.4), 25_000, 800_000);
      controller.update(displayWithPot(peak), 25_000, 900_000);
      controller.update(displayWithPot(next), 25_000, 900_000 + elapsed);
      executor.advances[1]!.deferred.resolve(timedAdvance('ready', 25_000, 25_000));
      await flush();
      expect(executor.advances[2]!.inputEvents).toEqual([
        { atMicroseconds: 25_001, targetId: 'pot', operation: 'wiperPosition', payload: peak },
        {
          atMicroseconds: 25_001 + gap,
          targetId: 'pot',
          operation: 'wiperPosition',
          payload: next,
        },
      ]);
      expect(executor.advances[2]!.requestedHorizonMicroseconds).toBeLessThanOrEqual(50_000);
      expect(onFailure).not.toHaveBeenCalled();
    },
  );

  it('keeps a burst of turns ordered within one window and clears pointer time on reanchor', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor, 'pointer');
    controller.start('burst', displayWithPot(0), { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    controller.update(displayWithPot(0.2), 25_000, 100);
    controller.update(displayWithPot(0.7), 25_000, 200);
    controller.reanchorHostDemand();
    controller.update(displayWithPot(0.3), 25_000, 40_000);
    controller.update(displayWithPot(0.8), 25_000, 80_000);
    controller.update(displayWithPot(0.2), 25_000, 120_000);
    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 25_000, 25_000));
    await flush();
    expect(executor.advances[2]!.inputEvents.map((e) => [e.atMicroseconds, e.payload])).toEqual([
      [25_001, 0.7],
      [25_002, 0.3],
      [37_502, 0.8],
      [50_000, 0.2],
    ]);
  });

  it('keeps the exact wiper sample when sampling host demand pauses the simulation', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let pauseOnRead = false;
    controller.start('pause-pot', displayWithPot(0), {
      inputEventLimit: 4,
      onResult: vi.fn(),
      onFailure: vi.fn(),
      readHostHorizonMicroseconds: () => {
        if (pauseOnRead) controller.setPaused(true);
        return pauseOnRead ? 20_000 : 0;
      },
    });
    await completeCanonicalStart(executor, 1);
    pauseOnRead = true;
    controller.update(displayWithPot(0.4), 0);
    expect(executor.advances).toHaveLength(1);
    expect(controller.inputBudget).toMatchObject({ pending: 1, inFlight: 0 });
    pauseOnRead = false;
    controller.setPaused(false);
    expect(executor.advances.at(-1)!.inputEvents).toEqual([
      { atMicroseconds: 1, targetId: 'pot', operation: 'wiperPosition', payload: 0.4 },
    ]);
    controller.dispose();
  });

  it('presents complete seven-segment scans during a continuous drag without dropping or backdating wiper samples', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onResult = vi.fn();
    const onFailure = vi.fn();
    const onCommittedHorizon = vi.fn();
    let host = 0;
    controller.start('pot', displayWithPot(0), {
      onResult,
      onFailure,
      onCommittedHorizon,
      readHostHorizonMicroseconds: () => host,
    });
    await completeCanonicalStart(executor, 1);
    onResult.mockClear();
    onCommittedHorizon.mockClear();
    let committed = 0;
    host = 20_000;
    controller.update(displayWithPot(0.1), 0);
    for (let index = 1; index <= 5; index++) {
      const next = executor.advances.at(-1)!;
      const end = index === 1 ? 20_000 : committed + 25_000;
      expect(next.inputEvents).toEqual([
        {
          atMicroseconds: committed + 1,
          targetId: 'pot',
          operation: 'wiperPosition',
          payload: index / 10,
        },
      ]);
      expect(next.requestedHorizonMicroseconds).toBe(end);
      if (index < 5) {
        host += 30_000;
        controller.update(displayWithPot((index + 1) / 10), committed);
      }
      const ledTemporal = {
        profile: 'ordinary-led-held-v1' as const,
        fromMicroseconds: committed,
        toMicroseconds: end,
        components: [],
        sevenSegments: [{ componentId: 'display', branches: [] }],
      };
      next.deferred.resolve({ ...timedAdvance('ready', end, end, index), ledTemporal });
      await flush();
      expect(onResult).toHaveBeenCalledTimes(index);
      expect(onResult).toHaveBeenLastCalledWith(result(index), ledTemporal, 'dc-inputs-v1');
      expect(onCommittedHorizon).toHaveBeenLastCalledWith(end);
      committed = end;
    }
    expect(onFailure).not.toHaveBeenCalled();
    controller.dispose();
  });

  it.each(['contiguous', 'gap', 'restart'] as const)(
    'defers a completed display scan when the next pointer input is already queued (%s)',
    async (mode) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      const onResult = vi.fn();
      controller.start('project-a', circuit, { onResult, onFailure: vi.fn() });
      await completeCanonicalStart(executor, 1);
      onResult.mockClear();
      const scan = (fromMicroseconds: number, toMicroseconds: number) => ({
        profile: 'ordinary-led-held-v1' as const,
        fromMicroseconds,
        toMicroseconds,
        components: [],
        sevenSegments: [{ componentId: 'display', branches: [] }],
      });
      controller.update(circuit, 25_000);
      const before = executor.advances.at(-1)!;
      const pressed = {
        ...circuit,
        components: circuit.components.map((c) => (c.id === 'button' ? { ...c, state: true } : c)),
      };
      controller.update(pressed, 30_000);
      const first = scan(0, 25_000);
      before.deferred.resolve({ ...timedAdvance('ready', 25_000, 25_000, 2), ledTemporal: first });
      await flush();
      expect(onResult).not.toHaveBeenCalled();
      if (mode === 'restart') {
        controller.restart(circuit);
        await completeCanonicalStart(executor, 2);
        expect(onResult.mock.calls.at(-1)).toHaveLength(3);
      } else {
        const current = executor.advances.at(-1)!;
        const end = current.requestedHorizonMicroseconds;
        const second = scan(mode === 'gap' ? 25_001 : 25_000, end);
        current.deferred.resolve({ ...timedAdvance('ready', end, end, 3), ledTemporal: second });
        await flush();
        const expected = [result(3), second, 'dc-inputs-v1'];
        if (mode === 'contiguous')
          expect(onResult).toHaveBeenCalledExactlyOnceWith(...expected, [[result(2), first]]);
        else expect(onResult).toHaveBeenCalledExactlyOnceWith(...expected);
      }
      controller.dispose();
    },
  );

  it('publishes optical metadata only with its accepted complete ready horizon', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onResult = vi.fn();
    controller.start('project-a', circuit, { onResult, onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    onResult.mockClear();
    controller.update(circuit, 25_000);
    const optical = {
      profile: 'ordinary-led-held-v1' as const,
      fromMicroseconds: 0,
      toMicroseconds: 25_000,
      components: [],
    };
    executor.advances.at(-1)!.deferred.resolve({
      ...timedAdvance('ready', 25_000, 25_000, 2),
      ledTemporal: optical,
    });
    await flush();
    expect(onResult).toHaveBeenCalledExactlyOnceWith(result(2), optical, 'dc-inputs-v1');

    controller.update(circuit, 50_000);
    executor.advances.at(-1)!.deferred.resolve({
      ...timedAdvance('ready', 50_000, 50_000, 3),
      ledTemporal: optical,
    });
    await flush();
    expect(onResult).toHaveBeenLastCalledWith(result(3), undefined, 'dc-inputs-v1');

    controller.update(circuit, 75_000);
    const stale = executor.advances.at(-1)!;
    controller.restart(circuit);
    onResult.mockClear();
    stale.deferred.resolve({
      ...timedAdvance('ready', 75_000, 75_000, 4),
      ledTemporal: { ...optical, fromMicroseconds: 50_000, toMicroseconds: 75_000 },
    });
    await flush();
    expect(onResult).not.toHaveBeenCalled();
  });

  it.each(['current', 'stop', 'restart', 'input', 'serial', 'source', 'pause', 'fault'] as const)(
    'offers private image hints only for the current unmodified preflight (%s)',
    async (action) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      const onResult = vi.fn();
      const onInitialReady = vi.fn();
      let horizonAtHint: number | undefined;
      const onPreflightAssets = vi.fn(() => {
        horizonAtHint = executor.advances.at(-1)?.requestedHorizonMicroseconds;
      });
      const callbacks = { onResult, onInitialReady, onPreflightAssets, onFailure: vi.fn() };
      controller.start('project', serialCircuit, callbacks);
      if (action === 'stop') controller.stop();
      if (action === 'restart') controller.restart(serialCircuit);
      if (action === 'input')
        controller.update(
          {
            ...serialCircuit,
            components: serialCircuit.components.map((part) =>
              part.id === 'button' ? { ...part, state: true } : part,
            ),
          },
          1_000,
        );
      if (action === 'serial') controller.sendSerialRx('uno', 'A', 1000);
      if (action === 'source')
        controller.update(
          {
            ...serialCircuit,
            components: serialCircuit.components.map((part) =>
              part.id === 'uno'
                ? {
                    ...part,
                    stateProperties: {
                      ...part.stateProperties,
                      arduinoSource: 'void setup(){} void loop(){delay(50);}',
                    },
                  }
                : part,
            ),
          },
          1000,
        );
      if (action === 'pause') controller.setPaused(true);
      const preflight =
        action === 'fault'
          ? { ...result(1), solved: false, status: 'nonconvergent' as const }
          : result(1);
      executor.preflights[0]!.resolve(preflight);
      await flush();
      if (action === 'current') {
        expect(onPreflightAssets).toHaveBeenCalledExactlyOnceWith(preflight, serialCircuit);
        expect(horizonAtHint).toBe(0);
      } else expect(onPreflightAssets).not.toHaveBeenCalled();
      expect(onInitialReady).not.toHaveBeenCalled();
      expect(onResult).not.toHaveBeenCalled();
    },
  );

  it.each(['throw', 'reject'] as const)(
    'keeps time zero and later observations after an optional image hint fails (%s)',
    async (failure) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      const callbacks = {
        onResult: vi.fn(),
        onInitialReady: vi.fn(),
        onFailure: vi.fn(),
        onPreflightAssets: vi.fn(() => {
          const error = new Error('image preparation failed');
          if (failure === 'throw') throw error;
          return Promise.reject(error);
        }),
      };
      controller.start('project', circuit, callbacks);
      executor.preflights[0]!.resolve(result(1));
      await flush();
      expect(callbacks.onPreflightAssets).toHaveBeenCalledOnce();
      expect(executor.advances[0]?.requestedHorizonMicroseconds).toBe(0);
      executor.advances[0]!.deferred.resolve(timedAdvance('ready', 0, 0, 2));
      await flush();
      expect(callbacks.onInitialReady).toHaveBeenCalledExactlyOnceWith(0);
      expect(callbacks.onResult).toHaveBeenCalledExactlyOnceWith(result(2), undefined, undefined);
      controller.update(circuit, 25_000);
      executor.advances[1]!.deferred.resolve(timedAdvance('ready', 25_000, 25_000, 3));
      await flush();
      expect(callbacks.onResult).toHaveBeenLastCalledWith(result(3), undefined, 'dc-inputs-v1');
      expect(callbacks.onFailure).not.toHaveBeenCalled();
      controller.stop();
    },
  );

  it('publishes time zero before coalesced preflight horizons and later ready observations', async () => {
    const executor = new FakeExecutor();
    const onResult = vi.fn();
    const onInitialReady = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);

    controller.start('project-a', circuit, { onResult, onInitialReady, onFailure: vi.fn() });
    controller.update(circuit, 25_000);
    controller.update(circuit, 50_000);
    expect(executor.advances).toHaveLength(0);

    executor.preflights[0]!.resolve(result(1));
    await flush();
    expect(onResult).not.toHaveBeenCalled();
    expect(onInitialReady).not.toHaveBeenCalled();
    expect(executor.advances).toHaveLength(1);
    expect(executor.advances[0]).toMatchObject({
      requestedHorizonMicroseconds: 0,
      inputEvents: [],
    });
    expect(executor.advances[0]!.state).toEqual(resetElectronicsTimedState());

    controller.update(circuit, 75_000);
    executor.advances[0]!.deferred.resolve(timedAdvance('ready', 0, 0, 1));
    await flush();
    expect(onResult).toHaveBeenCalledExactlyOnceWith(result(1), undefined, undefined);
    expect(onInitialReady).toHaveBeenCalledExactlyOnceWith(0);
    expect(executor.advances[1]).toMatchObject({ requestedHorizonMicroseconds: 25_000 });
    executor.advances[1]!.deferred.resolve(timedAdvance('yielded', 25_000, 15_000));
    await flush();
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(executor.advances[2]).toMatchObject({ requestedHorizonMicroseconds: 15_000 });
    executor.advances[2]!.deferred.resolve(timedAdvance('ready', 15_000, 15_000, 2));
    await flush();
    expect(onResult).toHaveBeenLastCalledWith(result(2), undefined, 'dc-inputs-v1');
    expect(onInitialReady).toHaveBeenCalledExactlyOnceWith(0);
  });

  it.each(['stop', 'restart', 'replace', 'dispose'] as const)(
    'withholds the old startup frame when initial-ready invokes %s',
    async (action) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      const onResult = vi.fn();
      const onCommittedHorizon = vi.fn();
      const replacementResult = vi.fn();
      const onInitialReady = vi.fn(() => {
        if (action === 'stop') controller.stop();
        else if (action === 'restart') controller.restart(circuit);
        else if (action === 'dispose') controller.dispose();
        else
          controller.start('project-b', circuit, {
            onResult: replacementResult,
            onCommittedHorizon,
            onFailure: vi.fn(),
          });
      });
      controller.start('project-a', circuit, {
        onResult,
        onCommittedHorizon,
        onInitialReady,
        onFailure: vi.fn(),
      });
      await completeCanonicalStart(executor, 1);
      expect(onInitialReady).toHaveBeenCalledExactlyOnceWith(0);
      expect(onResult).not.toHaveBeenCalled();
      expect(replacementResult).not.toHaveBeenCalled();
      expect(onCommittedHorizon).not.toHaveBeenCalled();
      expect(executor.advances).toHaveLength(1);
    },
  );

  it('retains ordered runtime and serial inputs until after a complete zero-time observation', async () => {
    const executor = new FakeExecutor();
    const onResult = vi.fn();
    const onCommittedHorizon = vi.fn();
    const onInitialReady = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', serialCircuit, {
      onResult,
      onCommittedHorizon,
      onInitialReady,
      onFailure: vi.fn(),
    });
    const pressed = {
      ...serialCircuit,
      components: serialCircuit.components.map((component) =>
        component.id === 'button' ? { ...component, state: true } : component,
      ),
    };
    controller.update(pressed, 50_000);
    controller.sendSerialRx('uno', 'A', 50_000);
    executor.preflights[0]!.resolve(result(1));
    await flush();
    expect(executor.advances[0]).toMatchObject({
      requestedHorizonMicroseconds: 0,
      inputEvents: [],
    });
    const released = {
      ...pressed,
      components: pressed.components.map((component) =>
        component.id === 'button' ? { ...component, state: false } : component,
      ),
    };
    controller.update(released, 75_000);
    controller.sendSerialRx('uno', 'B', 75_000);
    executor.advances[0]!.deferred.resolve(timedAdvance('yielded', 0, 0));
    await flush();
    expect(onResult).not.toHaveBeenCalled();
    expect(onInitialReady).not.toHaveBeenCalled();
    expect(executor.advances[1]).toMatchObject({
      requestedHorizonMicroseconds: 0,
      inputEvents: [],
    });
    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 0, 0, 1));
    await flush();
    expect(onResult).toHaveBeenCalledExactlyOnceWith(result(1), undefined, undefined);
    expect(onInitialReady).toHaveBeenCalledExactlyOnceWith(0);
    expect(onCommittedHorizon).toHaveBeenLastCalledWith(0);
    expect(executor.advances[2]!.inputEvents).toEqual([
      { atMicroseconds: 1, targetId: 'button', operation: 'state', payload: true },
      { atMicroseconds: 2, targetId: 'uno', operation: 'serialRx', payload: 'A' },
      { atMicroseconds: 3, targetId: 'button', operation: 'state', payload: false },
      { atMicroseconds: 4, targetId: 'uno', operation: 'serialRx', payload: 'B' },
    ]);
    expect(executor.advances[2]).toMatchObject({ requestedHorizonMicroseconds: 25_000 });
    executor.advances[2]!.deferred.resolve(timedAdvance('ready', 25_000, 25_000, 2));
    await flush();
    expect(onResult).toHaveBeenLastCalledWith(result(2), undefined, 'dc-inputs-v1');
    expect(executor.advances[3]).toMatchObject({
      requestedHorizonMicroseconds: 50_000,
      inputEvents: [],
    });
  });

  it('rejects obsolete zero-time advances after a structural restart and Stop/new Start', async () => {
    const executor = new FakeExecutor();
    const onResult = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult, onFailure: vi.fn() });
    executor.preflights[0]!.resolve(result(1));
    await flush();
    const firstStartup = executor.advances[0]!;
    const changed = {
      ...circuit,
      components: circuit.components.map((component) =>
        component.id === 'resistor' ? { ...component, value: 470 } : component,
      ),
    };
    controller.update(changed, 125_000);
    controller.update(changed, 150_000);
    firstStartup.deferred.resolve(timedAdvance('ready', 0, 0, 99));
    await flush();
    expect(onResult).not.toHaveBeenCalled();
    await completeCanonicalStart(executor, 2, 2);
    expect(onResult).toHaveBeenCalledExactlyOnceWith(result(2), undefined, undefined);
    expect(executor.advances.at(-1)).toMatchObject({
      generationId: 2,
      requestedHorizonMicroseconds: 25_000,
    });

    controller.stop();
    controller.start('project-a', changed, { onResult, onFailure: vi.fn() });
    controller.update(changed, 50_000);
    await completeCanonicalStart(executor, 3, 3);
    expect(onResult).toHaveBeenLastCalledWith(result(3), undefined, undefined);
    expect(executor.advances.at(-1)).toMatchObject({
      generationId: 3,
      requestedHorizonMicroseconds: 25_000,
    });
  });

  it.each(['fault', 'missing-result', 'rejection', 'nonzero-request', 'nonzero-commit'] as const)(
    'fails closed during the zero-time observation on %s',
    async (mode) => {
      const executor = new FakeExecutor();
      const onResult = vi.fn();
      const onFailure = vi.fn();
      const onInitialReady = vi.fn();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      controller.start('project-a', circuit, { onResult, onInitialReady, onFailure });
      controller.update(circuit, 50_000);
      executor.preflights[0]!.resolve(result(1));
      await flush();
      const startup = executor.advances[0]!;
      if (mode === 'rejection')
        startup.deferred.reject(new SimulationWorkerError('worker-timeout', 'Timed out.'));
      else if (mode === 'nonzero-request' || mode === 'nonzero-commit')
        startup.deferred.resolve(
          timedAdvance(
            'ready',
            mode === 'nonzero-request' ? 1 : 0,
            mode === 'nonzero-commit' ? 1 : 0,
          ),
        );
      else
        startup.deferred.resolve({
          ...timedAdvance(mode === 'fault' ? 'fault' : 'ready', 0, 0),
          result: null,
        });
      await flush();
      expect(onFailure).toHaveBeenCalledOnce();
      expect(onResult).not.toHaveBeenCalled();
      expect(onInitialReady).not.toHaveBeenCalled();
      expect(executor.cancelCount).toBe(1);
      controller.update(circuit, 75_000);
      expect(executor.advances).toHaveLength(1);
    },
  );

  it('turns button changes into append-only canonical input events', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);

    const pressed = {
      ...circuit,
      components: circuit.components.map((component) =>
        component.id === 'button' ? { ...component, state: true } : component,
      ),
    };
    controller.update(pressed, 0);
    expect(executor.advances[1]).toMatchObject({ requestedHorizonMicroseconds: 1 });
    expect(executor.advances[1]!.inputEvents).toEqual([
      { atMicroseconds: 1, targetId: 'button', operation: 'state', payload: true },
    ]);
    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 1, 1, 2));
    await flush();

    const released = {
      ...pressed,
      components: pressed.components.map((component) =>
        component.id === 'button' ? { ...component, state: false } : component,
      ),
    };
    controller.update(released, 0);
    expect(executor.advances[2]).toMatchObject({ requestedHorizonMicroseconds: 2 });
    expect(executor.advances[2]!.inputEvents).toEqual([
      { atMicroseconds: 2, targetId: 'button', operation: 'state', payload: false },
    ]);
  });

  it('routes PIR motion changes through the existing canonical pending input queue', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', pirCircuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);

    const detected = {
      ...pirCircuit,
      components: pirCircuit.components.map((component) =>
        component.id === 'pir'
          ? {
              ...component,
              stateProperties: { ...component.stateProperties, motionDetected: true },
            }
          : component,
      ),
    };
    controller.update(detected, 0);
    expect(executor.advances[1]!.inputEvents).toEqual([
      { atMicroseconds: 1, targetId: 'pir', operation: 'motionDetected', payload: true },
    ]);
  });

  it('routes ultrasonic distance through the existing canonical pending input queue', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', ultrasonicCircuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);

    const changed = {
      ...ultrasonicCircuit,
      components: ultrasonicCircuit.components.map((component) =>
        component.id === 'sonar'
          ? {
              ...component,
              stateProperties: { ...component.stateProperties, distanceMeters: 1 },
            }
          : component,
      ),
    };
    controller.update(changed, 0);
    expect(executor.advances[1]!.inputEvents).toEqual([
      { atMicroseconds: 1, targetId: 'sonar', operation: 'distanceMeters', payload: 1 },
    ]);
  });

  it('routes HC no-echo and atomic recovery without restarting or replaying default/duplicate inputs', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onFailure = vi.fn();
    controller.start('hc-environment', hcSr04Circuit, {
      inputEventLimit: 10,
      onResult: vi.fn(),
      onFailure,
    });
    await completeCanonicalStart(executor, 1);
    controller.update(hcSr04Environment(0.5, true), 0);
    expect(executor.advances).toHaveLength(1);
    expect(controller.inputBudget?.admitted).toBe(0);
    controller.update(hcSr04Environment(1, true), 0);
    expect(executor.advances[1]!.inputEvents).toEqual([
      { atMicroseconds: 1, targetId: 'sonar', operation: 'distanceMeters', payload: 1 },
    ]);
    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 1, 1));
    await flush();
    controller.update(hcSr04Environment(1, false), 0);
    expect(executor.advances[2]!.inputEvents).toEqual([
      { atMicroseconds: 2, targetId: 'sonar', operation: 'echoAvailable', payload: false },
    ]);
    executor.advances[2]!.deferred.resolve(timedAdvance('ready', 2, 2));
    await flush();
    controller.update(hcSr04Environment(2, true), 0);
    expect(executor.advances[3]!.inputEvents).toEqual([
      { atMicroseconds: 3, targetId: 'sonar', operation: 'distanceMeters', payload: 2 },
      { atMicroseconds: 3, targetId: 'sonar', operation: 'echoAvailable', payload: true },
    ]);
    controller.update(hcSr04Environment(2, true), 0);
    expect(controller.inputBudget?.admitted).toBe(4);
    expect(executor.advances).toHaveLength(4);
    expect(executor.generation).toBe(1);
    expect(onFailure).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('rejects both HC recovery inputs when only one budget entry remains', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onFailure = vi.fn();
    const onInputBudget = vi.fn();
    controller.start('hc-budget', hcSr04Circuit, {
      inputEventLimit: 2,
      onInputBudget,
      onResult: vi.fn(),
      onFailure,
    });
    await completeCanonicalStart(executor, 1);
    controller.update(hcSr04Environment(0.5, false), 0);
    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 1, 1));
    await flush();
    expect(controller.inputBudget).toMatchObject({ admitted: 1, accepted: 1 });
    controller.update(hcSr04Environment(1, true), 0);
    expect(onFailure).toHaveBeenCalledOnce();
    expect(onFailure.mock.calls[0]![0]).toMatchObject({ code: 'input-event-limit' });
    expect(onInputBudget.mock.calls.at(-1)![0]).toEqual({
      limit: 2,
      admitted: 1,
      accepted: 1,
      pending: 0,
      inFlight: 0,
      exhausted: true,
    });
    expect(executor.advances).toHaveLength(2);
    expect(executor.advances[1]!.inputEvents).toEqual([
      { atMicroseconds: 1, targetId: 'sonar', operation: 'echoAvailable', payload: false },
    ]);
    controller.dispose();
  });

  it('restores the legacy default through a timed event when an explicit false flag is removed', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('hc-default', hcSr04Environment(0.5, false), {
      onResult: vi.fn(),
      onFailure: vi.fn(),
    });
    await completeCanonicalStart(executor, 1);
    controller.update(hcSr04Circuit, 0);
    expect(executor.generation).toBe(1);
    expect(executor.advances[1]!.inputEvents).toEqual([
      { atMicroseconds: 1, targetId: 'sonar', operation: 'echoAvailable', payload: true },
    ]);
    controller.dispose();
  });

  it('discards an old HC recovery response after Stop without publishing it', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onResult = vi.fn();
    controller.start('hc-old', hcSr04Environment(0.5, false), { onResult, onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    controller.update(hcSr04Environment(1, true), 0);
    const pending = executor.advances[1]!;
    expect(pending.inputEvents).toHaveLength(2);
    controller.stop();
    const published = onResult.mock.calls.length;
    pending.deferred.resolve(timedAdvance('ready', 1, 1));
    await flush();
    expect(onResult).toHaveBeenCalledTimes(published);
    expect(controller.inputBudget).toBeNull();
    expect(controller.committedHorizonMicroseconds).toBe(0);
    controller.dispose();
  });

  it('treats echoAvailable as a timed control only on an actual HC-SR04 component', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('ping-structure', ultrasonicCircuit, {
      onResult: vi.fn(),
      onFailure: vi.fn(),
    });
    await completeCanonicalStart(executor, 1);
    controller.update(
      {
        ...ultrasonicCircuit,
        components: ultrasonicCircuit.components.map((component) =>
          component.id === 'sonar'
            ? {
                ...component,
                stateProperties: { ...component.stateProperties, echoAvailable: false },
              }
            : component,
        ),
      },
      0,
    );
    expect(executor.generation).toBe(2);
    expect(executor.advances).toHaveLength(1);
    controller.dispose();
  });

  it.each(['dc-motor', 'gearmotor'])(
    'timestamps load and shaft lock without restarting %s',
    async (componentTypeId) => {
      const executor = new FakeExecutor();
      const motor = (stateProperties: Record<string, number | boolean>): SchematicDocument => ({
        ...circuit,
        components: [
          ...circuit.components,
          {
            id: 'shaft',
            kind: 'visual',
            value: 6,
            position: { x: 100, y: 0 },
            componentTypeId,
            stateProperties,
          },
        ],
      });
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      controller.start('project-a', motor({}), { onResult: vi.fn(), onFailure: vi.fn() });
      await completeCanonicalStart(executor, 1);
      controller.update(motor({ shaftLocked: false, outputLoadTorqueNewtonMeter: 0 }), 20_000);
      expect(executor.advances.at(-1)!.inputEvents ?? []).toHaveLength(0);
      executor.advances.at(-1)!.deferred.resolve(timedAdvance('ready', 20_000, 20_000));
      await flush();
      controller.update(motor({ shaftLocked: true, outputLoadTorqueNewtonMeter: 0.001 }), 20_000);
      expect(executor.generation).toBe(1);
      expect(executor.preflights).toHaveLength(1);
      expect(executor.advances.at(-1)).toMatchObject({
        state: timedState(20_000),
        inputEvents: [
          {
            atMicroseconds: 20_001,
            targetId: 'shaft',
            operation: 'outputLoadTorqueNewtonMeter',
            payload: 0.001,
          },
          { atMicroseconds: 20_001, targetId: 'shaft', operation: 'shaftLocked', payload: true },
        ],
      });
      controller.stop();
    },
  );

  it('keeps a progressed generation when the running supply changes canonical controls', async () => {
    const executor = new FakeExecutor();
    const supplyCircuit: SchematicDocument = {
      ...circuit,
      components: [
        ...circuit.components,
        {
          id: 'supply',
          kind: 'source',
          value: 5,
          position: { x: 100, y: 0 },
          componentTypeId: 'regulated-power-supply',
          pinIds: ['positive', 'negative'],
          stateProperties: { voltageSetpointVolt: 5, currentLimitAmp: 1, outputEnabled: true },
        },
      ],
    };
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', supplyCircuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    controller.update(supplyCircuit, 20_000);
    executor.advances.at(-1)!.deferred.resolve(timedAdvance('ready', 20_000, 20_000));
    await flush();

    const changed: SchematicDocument = {
      ...supplyCircuit,
      components: supplyCircuit.components.map((component) =>
        component.id === 'supply'
          ? {
              ...component,
              value: 8,
              stateProperties: {
                ...component.stateProperties,
                voltageSetpointVolt: 8,
                currentLimitAmp: 0.5,
                outputEnabled: false,
              },
            }
          : component,
      ),
    };
    controller.update(changed, 20_000);
    expect(executor.generation).toBe(1);
    expect(executor.preflights).toHaveLength(1);
    expect(executor.advances.at(-1)).toMatchObject({
      state: timedState(20_000),
      inputEvents: [
        {
          atMicroseconds: 20_001,
          targetId: 'supply',
          operation: 'voltageSetpointVolt',
          payload: 8,
        },
        { atMicroseconds: 20_001, targetId: 'supply', operation: 'currentLimitAmp', payload: 0.5 },
        { atMicroseconds: 20_001, targetId: 'supply', operation: 'outputEnabled', payload: false },
      ],
    });
    expect(
      executor.advances.at(-1)!.document.components.find((component) => component.id === 'supply')
        ?.stateProperties?.voltageSetpointVolt,
    ).toBe(5);
  });

  it.each([
    'inconsistent-alias',
    'legacy-fallback',
    'non-finite-explicit',
    'other-source',
    'resistor',
    'psu-resistance',
  ])('keeps %s electrical changes structural', async (change) => {
    const supply = {
      id: 'supply',
      kind: 'source' as const,
      value: 5,
      position: { x: 100, y: 0 },
      componentTypeId: 'regulated-power-supply',
      stateProperties: {
        ...(change === 'legacy-fallback'
          ? {}
          : { voltageSetpointVolt: change === 'non-finite-explicit' ? Infinity : 5 }),
        currentLimitAmp: 1,
        outputEnabled: true,
        outputResistanceOhm: 0.05,
      },
    };
    const base: SchematicDocument = { ...circuit, components: [...circuit.components, supply] };
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', base, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    controller.update(base, 20_000);
    executor.advances.at(-1)!.deferred.resolve(timedAdvance('ready', 20_000, 20_000));
    await flush();
    const changed: SchematicDocument = {
      ...base,
      components: base.components.map((component) => {
        if (change === 'other-source' && component.id === 'source')
          return { ...component, value: 8 };
        if (change === 'resistor' && component.id === 'resistor')
          return { ...component, value: 2000 };
        if (component.id !== 'supply' || change === 'other-source' || change === 'resistor')
          return component;
        if (change === 'psu-resistance')
          return {
            ...component,
            stateProperties: { ...component.stateProperties, outputResistanceOhm: 0.1 },
          };
        // An explicit U with a mismatching value is not a safe alias; a missing
        // U still uses value as the electrical fallback.
        return { ...component, value: 8 };
      }),
    };
    controller.update(changed, 20_000);
    expect(executor.generation).toBe(2);
    expect(executor.preflights).toHaveLength(2);
    controller.dispose();
  });

  it('forwards the real complete electrothermal/Arduino/RC/motor continuation on a persisted PSU edit and resets only on Stop/Start', async () => {
    const part = (
      id: string,
      kind: SchematicDocument['components'][number]['kind'],
      value: number,
      componentTypeId?: string,
    ): SchematicDocument['components'][number] => ({
      id,
      kind,
      value,
      position: { x: 0, y: 0 },
      ...(componentTypeId ? { componentTypeId } : {}),
    });
    const base: SchematicDocument = {
      schemaVersion: 4,
      components: [
        {
          ...part('supply', 'source', 5, 'regulated-power-supply'),
          pinIds: ['positive', 'negative'],
          stateProperties: { voltageSetpointVolt: 5, currentLimitAmp: 1, outputEnabled: true },
        },
        part('rc-r', 'resistor', 1000),
        {
          ...part('cap', 'visual', 100, 'electrolytic-capacitor'),
          pinIds: ['positive', 'negative'],
          stateProperties: { initialVoltageVolt: 0, voltageRatingVolt: 25 },
        },
        part('led-r', 'resistor', 10),
        { ...part('led', 'led', 0.02), stateProperties: { color: 'red' } },
        { ...part('motor', 'visual', 6, 'dc-motor'), pinIds: ['positive', 'negative'] },
        {
          ...part('uno', 'visual', 5, 'arduino-uno'),
          pinIds: ['d13', 'power-gnd-1', 'power-5v', 'power-3v3'],
          stateProperties: {
            arduinoSource:
              'int cycles=0;void setup(){pinMode(13,OUTPUT);digitalWrite(13,HIGH);}void loop(){cycles++;delay(1);}',
          },
        },
      ],
      connections: [
        ['supply', 'positive', 'rc-r', 'a'],
        ['rc-r', 'b', 'cap', 'positive'],
        ['cap', 'negative', 'supply', 'negative'],
        ['supply', 'positive', 'led-r', 'a'],
        ['led-r', 'b', 'led', 'anode'],
        ['led', 'cathode', 'supply', 'negative'],
        ['supply', 'positive', 'motor', 'positive'],
        ['motor', 'negative', 'supply', 'negative'],
      ].map(([from, a, to, b], index) => ({
        id: `w${index}`,
        from: { componentId: from!, terminal: a! },
        to: { componentId: to!, terminal: b! },
      })),
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: true, maxIterations: 24 },
    };
    const progressed = advanceElectronicsToHorizon(base, {
      state: resetElectronicsTimedState(),
      requestedHorizonMicroseconds: 20_000,
    });
    expect(progressed.diagnostics).toEqual([]);
    expect(progressed.executionStatus).toBe('ready');
    expect(progressed.observation?.solved).toBe(true);
    const serialized = JSON.parse(progressed.state.continuation!.serializedState);
    expect(serialized.physicalState).toBeDefined();
    expect(serialized.boards[0].runtime).toBeDefined();
    expect(serialized.physicalState.capacitors).toHaveLength(1);
    expect(serialized.physicalState.thermal.length).toBeGreaterThan(0);
    expect(serialized.physicalState.motors[0].motorAngularVelocityRadPerSecond).toBeGreaterThan(0);
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', base, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    controller.update(base, 20_000);
    executor.advances
      .at(-1)!
      .deferred.resolve({ ...timedAdvance('ready', 20_000, 20_000), state: progressed.state });
    await flush();
    const changed = {
      ...base,
      components: base.components.map((component) =>
        component.id === 'supply'
          ? {
              ...component,
              value: 7.5,
              stateProperties: {
                ...component.stateProperties,
                voltageSetpointVolt: 7.5,
                currentLimitAmp: 0.15,
              },
            }
          : component,
      ),
    };
    controller.update(changed, 20_000);
    expect(executor.generation).toBe(1);
    const next = executor.advances.at(-1)!;
    expect(next.state).toBe(progressed.state);
    expect(next.state.continuation!.serializedState).toBe(
      progressed.state.continuation!.serializedState,
    );
    expect(next.inputEvents).toEqual([
      {
        atMicroseconds: 20_001,
        targetId: 'supply',
        operation: 'voltageSetpointVolt',
        payload: 7.5,
      },
      { atMicroseconds: 20_001, targetId: 'supply', operation: 'currentLimitAmp', payload: 0.15 },
    ]);
    const continued = advanceElectronicsToHorizon(next.document, {
      state: next.state,
      requestedHorizonMicroseconds: 21_000,
      inputEvents: next.inputEvents,
    });
    expect(continued.executionStatus).toBe('ready');
    expect(continued.observation?.solved).toBe(true);
    const after = JSON.parse(continued.state.continuation!.serializedState);
    expect(after.boards[0].runtime).not.toEqual(
      JSON.parse(
        advanceElectronicsToHorizon(base, {
          state: resetElectronicsTimedState(),
          requestedHorizonMicroseconds: 0,
        }).state.continuation!.serializedState,
      ).boards[0].runtime,
    );
    expect(after.physicalState.simulationTimeMs).toBeGreaterThan(
      serialized.physicalState.simulationTimeMs,
    );
    expect(after.physicalState.motors[0].simulationTimeSeconds).toBeGreaterThan(
      serialized.physicalState.motors[0].simulationTimeSeconds,
    );
    expect(after.physicalState.capacitors[0].voltageVolt).toBeGreaterThan(0);
    for (const beforeThermal of serialized.physicalState.thermal) {
      const nextThermal = after.physicalState.thermal.find(
        (entry: { componentId: string }) => entry.componentId === beforeThermal.componentId,
      );
      expect(nextThermal.accumulatedDamage).toBeGreaterThanOrEqual(beforeThermal.accumulatedDamage);
      expect(nextThermal.temperatureCelsius).toBeGreaterThanOrEqual(
        beforeThermal.temperatureCelsius,
      );
    }
    controller.stop();
    controller.start('project-a', changed, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 2);
    const reset = executor.advances.find((call) => call.generationId === 2)!;
    expect(reset.requestedHorizonMicroseconds).toBe(0);
    expect(reset.state).toEqual(resetElectronicsTimedState());
    expect(reset.document.components.find((component) => component.id === 'supply')!.value).toBe(
      7.5,
    );
    controller.dispose();
  });

  it('sends live meter modes through one progressed canonical generation', async () => {
    const executor = new FakeExecutor();
    const meterCircuit: SchematicDocument = {
      ...circuit,
      components: [
        ...circuit.components,
        {
          id: 'meter',
          kind: 'visual',
          value: 0,
          position: { x: 100, y: 0 },
          componentTypeId: 'multimeter',
          pinIds: ['com', 'v-ohm-ma'],
          stateProperties: { measurementMode: 'dc-voltage' },
        },
      ],
    };
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', meterCircuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    controller.update(meterCircuit, 20_000);
    executor.advances.at(-1)!.deferred.resolve(timedAdvance('ready', 20_000, 20_000));
    await flush();
    const changed: SchematicDocument = {
      ...meterCircuit,
      components: meterCircuit.components.map((component) =>
        component.id === 'meter'
          ? {
              ...component,
              stateProperties: { ...component.stateProperties, measurementMode: 'dc-current' },
            }
          : component,
      ),
    };
    controller.update(changed, 20_000);
    expect(executor.generation).toBe(1);
    expect(executor.preflights).toHaveLength(1);
    expect(executor.advances.at(-1)).toMatchObject({
      state: timedState(20_000),
      inputEvents: [
        {
          atMicroseconds: 20_001,
          targetId: 'meter',
          operation: 'measurementMode',
          payload: 'dc-current',
        },
      ],
    });
    expect(
      executor.advances.at(-1)!.document.components.find((component) => component.id === 'meter')
        ?.stateProperties?.measurementMode,
    ).toBe('dc-voltage');
  });

  it('updates scope observations without replacing the canonical generation', async () => {
    const executor = new FakeExecutor();
    const scopeCircuit: SchematicDocument = {
      ...circuit,
      components: [
        ...circuit.components,
        {
          id: 'scope',
          kind: 'visual',
          value: 1,
          position: { x: 100, y: 0 },
          componentTypeId: 'oscilloscope',
          pinIds: ['signal', 'ground'],
          stateProperties: {
            voltsPerDivision: 1,
            timePerDivisionMs: 1,
            triggerLevelVolt: 0,
            displayEnabled: true,
          },
        },
      ],
    };
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', scopeCircuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    const changed: SchematicDocument = {
      ...scopeCircuit,
      components: scopeCircuit.components.map((component) =>
        component.id === 'scope'
          ? {
              ...component,
              stateProperties: {
                ...component.stateProperties,
                voltsPerDivision: 2,
                timePerDivisionMs: 5,
                triggerLevelVolt: 1,
                displayEnabled: false,
              },
            }
          : component,
      ),
    };
    controller.update(changed, 0);
    expect(executor.generation).toBe(1);
    expect(
      executor.advances
        .at(-1)!
        .inputEvents.map(({ operation, payload }) => ({ operation, payload })),
    ).toEqual([
      { operation: 'voltsPerDivision', payload: 2 },
      { operation: 'timePerDivisionMs', payload: 5 },
      { operation: 'triggerLevelVolt', payload: 1 },
      { operation: 'displayEnabled', payload: false },
    ]);
  });

  it('applies generator settings as ordered timed inputs while retaining the initial document', async () => {
    const executor = new FakeExecutor();
    const generatorCircuit: SchematicDocument = {
      ...circuit,
      components: [
        ...circuit.components,
        {
          id: 'generator',
          kind: 'source',
          value: 1_000,
          position: { x: 100, y: 0 },
          componentTypeId: 'signal-generator',
          pinIds: ['signal', 'ground'],
          stateProperties: {
            waveform: 'sine',
            frequencyHz: 1_000,
            amplitudeVpp: 5,
            dcOffsetVolt: 0,
            outputEnabled: true,
          },
        },
      ],
    };
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', generatorCircuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    const changed: SchematicDocument = {
      ...generatorCircuit,
      components: generatorCircuit.components.map((component) =>
        component.id === 'generator'
          ? {
              ...component,
              stateProperties: {
                ...component.stateProperties,
                waveform: 'square',
                frequencyHz: 500,
                amplitudeVpp: 2,
                dcOffsetVolt: 1,
                outputEnabled: false,
              },
            }
          : component,
      ),
    };
    controller.update(changed, 0);
    expect(executor.generation).toBe(1);
    expect(
      executor.advances
        .at(-1)!
        .inputEvents.map(({ operation, payload }) => ({ operation, payload })),
    ).toEqual([
      { operation: 'waveform', payload: 'square' },
      { operation: 'frequencyHz', payload: 500 },
      { operation: 'amplitudeVpp', payload: 2 },
      { operation: 'dcOffsetVolt', payload: 1 },
      { operation: 'outputEnabled', payload: false },
    ]);
    expect(
      executor.advances
        .at(-1)!
        .document.components.find((component) => component.id === 'generator')?.stateProperties
        ?.frequencyHz,
    ).toBe(1_000);
  });

  it('routes Serial RX through the canonical pending input queue in accepted order', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', serialCircuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);

    controller.sendSerialRx('uno', 'A', 0);
    expect(executor.advances[1]!.inputEvents).toEqual([
      { atMicroseconds: 1, targetId: 'uno', operation: 'serialRx', payload: 'A' },
    ]);
    controller.sendSerialRx('uno', 'B', 0);
    expect(executor.advances).toHaveLength(2);

    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 1, 1, 2));
    await flush();
    expect(executor.advances[2]!.inputEvents).toEqual([
      { atMicroseconds: 2, targetId: 'uno', operation: 'serialRx', payload: 'B' },
    ]);
  });

  it('clears Serial projection when a new generation starts', async () => {
    const executor = new FakeExecutor();
    const onSerialProjection = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', serialCircuit, {
      onResult: vi.fn(),
      onSerialProjection,
      onFailure: vi.fn(),
    });
    await completeCanonicalStart(executor, 1);
    onSerialProjection.mockClear();

    controller.restart(serialCircuit);

    expect(onSerialProjection).toHaveBeenCalledTimes(1);
    expect(onSerialProjection).toHaveBeenCalledWith([]);
  });

  it('publishes Serial projection from yielded canonical work', async () => {
    const executor = new FakeExecutor();
    const onSerialProjection = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', serialCircuit, {
      onResult: vi.fn(),
      onSerialProjection,
      onFailure: vi.fn(),
    });
    await completeCanonicalStart(executor, 1);
    onSerialProjection.mockClear();

    controller.update(serialCircuit, 100);
    executor.advances[1]!.deferred.resolve({
      ...timedAdvance('yielded', 100, 50),
      serial: [
        {
          componentId: 'uno',
          begun: true,
          baudRate: 9600,
          tx: [{ sequence: 0, atMicroseconds: 4, text: 'one\n' }],
          rxPendingBytes: 0,
        },
      ],
    });
    await flush();

    expect(onSerialProjection).toHaveBeenCalledWith([
      expect.objectContaining({
        componentId: 'uno',
        begun: true,
        baudRate: 9600,
        tx: [{ sequence: 0, atMicroseconds: 4, text: 'one\n' }],
      }),
    ]);
  });

  it('resumes yielded canonical work without publishing a partial horizon', async () => {
    const executor = new FakeExecutor();
    const onResult = vi.fn();
    const onCommittedHorizon = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, {
      onResult,
      onFailure: vi.fn(),
      onCommittedHorizon,
    });
    await completeCanonicalStart(executor, 1);
    onResult.mockClear();
    onCommittedHorizon.mockClear();

    controller.update(circuit, 75_000);
    expect(executor.advances[1]!.requestedHorizonMicroseconds).toBe(25_000);
    executor.advances[1]!.deferred.resolve(timedAdvance('yielded', 25_000, 256));
    await flush();
    expect(onResult).not.toHaveBeenCalled();
    expect(onCommittedHorizon).not.toHaveBeenCalled();
    expect(executor.advances).toHaveLength(3);
    expect(executor.advances[2]).toMatchObject({ requestedHorizonMicroseconds: 256 });
    expect(executor.advances[2]!.state.continuation?.committedHorizonMicroseconds).toBe(256);

    executor.advances[2]!.deferred.resolve(timedAdvance('ready', 256, 256, 3));
    await flush();
    expect(onResult).toHaveBeenCalledWith(result(3), undefined, 'dc-inputs-v1');
    expect(onCommittedHorizon).toHaveBeenCalledWith(256);
    expect(executor.advances[3]!.requestedHorizonMicroseconds).toBe(512);
  });

  it('timestamps live inputs immediately after committed canonical time, not host wall time', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);

    controller.update(circuit, 25_000);
    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 25_000, 25_000, 2));
    await flush();

    const pressed = {
      ...circuit,
      components: circuit.components.map((component) =>
        component.id === 'button' ? { ...component, state: true } : component,
      ),
    };
    controller.update(pressed, 250_000);
    expect(executor.advances[2]!.inputEvents).toEqual([
      { atMicroseconds: 25_001, targetId: 'button', operation: 'state', payload: true },
    ]);
    expect(executor.advances[2]).toMatchObject({ requestedHorizonMicroseconds: 50_000 });
    executor.advances[2]!.deferred.resolve(timedAdvance('ready', 50_000, 50_000, 3));
    await flush();
    expect(executor.advances[3]).toMatchObject({ requestedHorizonMicroseconds: 75_000 });
    executor.advances[3]!.deferred.resolve(timedAdvance('ready', 75_000, 75_000));
    await flush();
    expect(executor.advances[4]).toMatchObject({ requestedHorizonMicroseconds: 100_000 });
  });

  it('publishes repeated complete catch-up windows while retaining growing host demand', async () => {
    const executor = new FakeExecutor();
    const onResult = vi.fn();
    const onCommittedHorizon = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult, onCommittedHorizon, onFailure: vi.fn() });
    controller.update(circuit, 5_000_000);
    await completeCanonicalStart(executor, 1);
    expect(onCommittedHorizon.mock.calls).toEqual([[0]]);

    let committed = 0;
    let window = 25_000;
    for (let completed = 0; completed < 3; completed++) {
      const horizon = committed + window;
      const reached = committed + window / 2;
      const chunk = executor.advances.at(-1)!;
      expect(chunk.requestedHorizonMicroseconds).toBe(horizon);
      expect(chunk.state).toEqual(timedState(committed));
      controller.update(circuit, 7_500_000 + completed * 2_500_000);
      chunk.deferred.resolve(timedAdvance('yielded', horizon, reached));
      await flush();
      expect(onResult).toHaveBeenCalledTimes(completed + 1);
      expect(onCommittedHorizon).toHaveBeenCalledTimes(completed + 1);
      const continuation = executor.advances.at(-1)!;
      expect(continuation.requestedHorizonMicroseconds).toBe(reached);
      expect(continuation.state).toEqual(timedState(reached));
      continuation.deferred.resolve(timedAdvance('ready', reached, reached, completed + 2));
      await flush();
      expect(onCommittedHorizon).toHaveBeenLastCalledWith(reached);
      expect(onResult).toHaveBeenLastCalledWith(result(completed + 2), undefined, 'dc-inputs-v1');
      committed = reached;
      window /= 2;
    }
    expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(25_000);
    controller.stop();
    executor.advances.at(-1)!.deferred.resolve(timedAdvance('ready', 25_000, 25_000, 99));
    await flush();
    expect(onResult).toHaveBeenCalledTimes(4);
  });

  it('drains the retained final host horizon without another host update', async () => {
    const executor = new FakeExecutor();
    const onCommittedHorizon = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, {
      onResult: vi.fn(),
      onCommittedHorizon,
      onFailure: vi.fn(),
    });
    await completeCanonicalStart(executor, 1);
    controller.update(circuit, 300_000);
    const horizons = Array.from({ length: 12 }, (_, index) => (index + 1) * 25_000);
    for (const horizon of horizons) {
      expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(horizon);
      executor.advances.at(-1)!.deferred.resolve(timedAdvance('ready', horizon, horizon));
      await flush();
    }
    expect(onCommittedHorizon.mock.calls).toEqual([[0], ...horizons.map((horizon) => [horizon])]);
    expect(executor.advances).toHaveLength(13);
  });

  it('observes a yielded checkpoint before draining retained newer host horizons', async () => {
    const executor = new FakeExecutor();
    const onResult = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult, onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    onResult.mockClear();

    controller.update(circuit, 75_000);
    controller.update(circuit, 125_000);
    executor.advances[1]!.deferred.resolve(timedAdvance('yielded', 25_000, 15_000));
    await flush();

    expect(executor.advances).toHaveLength(3);
    expect(executor.advances[2]).toMatchObject({ requestedHorizonMicroseconds: 15_000 });
    executor.advances[2]!.deferred.resolve(timedAdvance('ready', 15_000, 15_000, 3));
    await flush();

    expect(onResult).toHaveBeenCalledWith(result(3), undefined, 'dc-inputs-v1');
    expect(executor.advances).toHaveLength(4);
    expect(executor.advances[3]).toMatchObject({ requestedHorizonMicroseconds: 30_000 });
  });

  it('keeps real input transitions and forward progress when bounded host demand trails an input commit', async () => {
    const base: SchematicDocument = {
      ...circuit,
      components: [
        circuit.components[0]!,
        circuit.components[1]!,
        { id: 'button', kind: 'button', value: 1, position: { x: 40, y: 0 }, state: false },
        { id: 'switched', kind: 'resistor', value: 1000, position: { x: 60, y: 0 } },
      ],
      connections: [
        ['source', 'a', 'resistor', 'a'],
        ['resistor', 'b', 'source', 'b'],
        ['source', 'a', 'button', 'a'],
        ['button', 'b', 'switched', 'a'],
        ['switched', 'b', 'source', 'b'],
      ].map(([from, a, to, b], index) => ({
        id: `bounded-${index}`,
        from: { componentId: from!, terminal: a! },
        to: { componentId: to!, terminal: b! },
      })),
    };
    const executor = new FakeExecutor();
    const onFailure = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const requestBase = {
      protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
      engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
      requestId: 'bounded-host-preflight',
      generationId: 1,
      projectSessionId: 'bounded-host-input',
    };
    const complete = async (call: AdvanceCall) => {
      const response = await evaluateSimulationWorkerRequestBatched(
        {
          ...requestBase,
          kind: 'advance',
          requestId: `bounded-host-${executor.advances.length}`,
          generationId: call.generationId,
          document: call.document,
          state: call.state,
          requestedHorizonMicroseconds: call.requestedHorizonMicroseconds,
          inputEvents: call.inputEvents,
        },
        () => true,
      );
      expect(response?.ok, JSON.stringify(response)).toBe(true);
      if (!response || !response.ok || response.kind !== 'advance')
        throw new Error('Expected real advance');
      expect(response.advance.executionStatus, JSON.stringify(response.advance.diagnostics)).toBe(
        'ready',
      );
      expect(response.advance.result?.solved).toBe(true);
      expect(response.advance.result?.quality?.passed).toBe(true);
      call.deferred.resolve(response.advance);
      await flush();
      return response.advance;
    };
    try {
      controller.start(requestBase.projectSessionId, base, { onResult: vi.fn(), onFailure });
      const preflight = evaluateSimulationWorkerRequest({
        ...requestBase,
        kind: 'preflight',
        document: base,
      });
      if (!preflight.ok || preflight.kind !== 'preflight')
        throw new Error('Expected real preflight');
      executor.preflights[0]!.resolve(preflight.result);
      await flush();
      await complete(executor.advances.at(-1)!);
      controller.update(base, 25_000);
      await complete(executor.advances.at(-1)!);
      const pressed: SchematicDocument = {
        ...base,
        components: base.components.map((component) =>
          component.id === 'button' ? { ...component, state: true } : component,
        ),
      };
      controller.update(pressed, 25_000);
      const input = executor.advances.at(-1)!;
      expect(input.inputEvents).toEqual([
        { atMicroseconds: 25_001, targetId: 'button', operation: 'state', payload: true },
      ]);
      const closed = await complete(input);
      expect(closed.committedHorizonMicroseconds).toBe(25_001);
      expect(
        closed.result?.components.find((component) => component.componentId === 'switched')
          ?.current,
      ).toBeGreaterThan(0.0049);

      controller.update(pressed, 25_000);
      const count = executor.advances.length;
      expect(count).toBe(3);
      // Holding the same input and an older host cursor needs no Worker call.
      controller.update(base, 25_000);
      const released = executor.advances.at(-1)!;
      controller.update(base, 50_000);
      expect(executor.advances).toHaveLength(count + 1);
      expect(released.state).toBe(closed.state);
      expect(released.inputEvents).toEqual([
        { atMicroseconds: 25_002, targetId: 'button', operation: 'state', payload: false },
      ]);
      const opened = await complete(released);
      expect(
        opened.result?.components.find((component) => component.componentId === 'switched')
          ?.current,
      ).toBeCloseTo(0, 9);
      const continued = await complete(executor.advances.at(-1)!);
      expect(continued.committedHorizonMicroseconds).toBe(50_000);
      expect(
        continued.result?.components.find((component) => component.componentId === 'switched')
          ?.current,
      ).toBeCloseTo(0, 9);
      const canonical = JSON.parse(continued.state.continuation!.serializedState);
      expect(canonical.inputs).toEqual([
        { atMicroseconds: 25_001, componentId: 'button', property: 'state', value: true },
        { atMicroseconds: 25_002, componentId: 'button', property: 'state', value: false },
      ]);
      expect(canonical.nextInputIndex).toBe(2);
      expect(executor.generation).toBe(1);
      expect(onFailure).not.toHaveBeenCalled();
    } finally {
      controller.dispose();
    }
  });

  it('updates a photoresistor and its LED without restarting a parallel LED branch', async () => {
    const base: SchematicDocument = {
      ...circuit,
      components: [
        {
          ...circuit.components[0]!,
          value: 3,
          componentTypeId: 'battery-holder-aa-2',
          pinIds: ['BAT-', 'BAT+'],
          stateProperties: { cells: 2 },
        },
        { ...circuit.components[1]!, value: 330 },
        {
          id: 'ldr',
          kind: 'photoresistor',
          componentTypeId: 'photoresistor',
          value: 15_000,
          position: { x: 40, y: 0 },
          pinIds: ['lead-1', 'lead-2'],
        },
        {
          id: 'controlled',
          kind: 'led',
          componentTypeId: 'led-5mm',
          value: 2,
          position: { x: 60, y: 0 },
          pinIds: ['anode', 'cathode'],
        },
        {
          id: 'parallel',
          kind: 'led',
          componentTypeId: 'led-5mm',
          value: 2,
          position: { x: 80, y: 0 },
          pinIds: ['anode', 'cathode'],
        },
      ],
      connections: [
        ['source', 'BAT+', 'ldr', 'lead-1'],
        ['ldr', 'lead-2', 'controlled', 'anode'],
        ['controlled', 'cathode', 'source', 'BAT-'],
        ['source', 'BAT+', 'resistor', 'a'],
        ['resistor', 'b', 'parallel', 'anode'],
        ['parallel', 'cathode', 'source', 'BAT-'],
      ].map(([from, a, to, b], index) => ({
        id: `photoresistor-${index}`,
        from: { componentId: from!, terminal: a! },
        to: { componentId: to!, terminal: b! },
      })),
    };
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const onFailure = vi.fn();
    const onGenerationPending = vi.fn();
    const complete = async () => {
      const call = executor.advances.at(-1)!;
      const response = evaluateSimulationWorkerRequest({
        protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
        engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
        kind: 'advance',
        requestId: `photoresistor-${executor.advances.length}`,
        generationId: call.generationId,
        projectSessionId: 'photoresistor',
        document: call.document,
        state: call.state,
        requestedHorizonMicroseconds: call.requestedHorizonMicroseconds,
        inputEvents: call.inputEvents,
      });
      if (!response.ok || response.kind !== 'advance' || !response.advance.result)
        throw new Error(JSON.stringify(response));
      expect(response.advance.executionStatus).toBe('ready');
      expect(response.advance.result.quality?.passed).toBe(true);
      call.deferred.resolve(response.advance);
      await flush();
      return response.advance;
    };
    try {
      controller.start('photoresistor', base, {
        onResult: vi.fn(),
        onGenerationPending,
        onFailure,
      });
      executor.preflights[0]!.resolve(result(0));
      await flush();
      await complete();
      controller.update(base, 20_000);
      let previous = await complete();
      const read = (id: string) =>
        previous.result!.components.find((component) => component.componentId === id)!;
      const steady = read('parallel').brightness!;
      expect(steady).toBeGreaterThan(0);
      const current: number[] = [];
      const brightness: number[] = [];
      const resistance: number[] = [];
      for (const illumination of [0, 0.85, 0.95, 1, 0.95, 0.85, 0]) {
        controller.update(
          {
            ...base,
            components: base.components.map((component) =>
              component.id === 'ldr'
                ? { ...component, stateProperties: { illumination } }
                : component,
            ),
          },
          previous.committedHorizonMicroseconds,
        );
        expect(executor.generation).toBe(1);
        const call = executor.advances.at(-1)!;
        expect(call.state).toBe(previous.state);
        expect(call.inputEvents).toEqual([
          {
            atMicroseconds: previous.committedHorizonMicroseconds + 1,
            targetId: 'ldr',
            operation: 'illumination',
            payload: illumination,
          },
        ]);
        previous = await complete();
        expect(Math.abs(read('parallel').brightness! - steady)).toBeLessThan(1);
        const ldr = read('ldr');
        current.push(Math.abs(ldr.current));
        resistance.push(Math.abs(ldr.voltageDrop / ldr.current));
        brightness.push(read('controlled').brightness!);
      }
      expect(current.slice(0, 4)).toEqual([...current.slice(0, 4)].sort((a, b) => a - b));
      expect(brightness.slice(0, 4)).toEqual([...brightness.slice(0, 4)].sort((a, b) => a - b));
      expect(current[3]).toBeGreaterThan(current[0]! * 100);
      expect(brightness[3]).toBeGreaterThan(brightness[0]!);
      expect(current[6]).toBeCloseTo(current[0]!, 9);
      expect(brightness[6]).toBe(brightness[0]);
      expect(resistance[0]).toBeCloseTo(1_000_000, 0);
      expect(resistance[3]).toBeCloseTo(119.15, 1);
      expect(resistance.slice(4)).toEqual([
        expect.closeTo(resistance[2]!, 3),
        expect.closeTo(resistance[1]!, 3),
        expect.closeTo(resistance[0]!, 3),
      ]);
      for (const [targetId, payload] of [
        ['resistor', 0.5],
        ['ldr', -0.1],
        ['ldr', 1.1],
        ['ldr', Number.NaN],
      ] as const) {
        const nextTime = previous.committedHorizonMicroseconds + 1;
        const rejected = advanceElectronicsToHorizon(base, {
          state: previous.state,
          requestedHorizonMicroseconds: nextTime,
          inputEvents: [{ atMicroseconds: nextTime, targetId, operation: 'illumination', payload }],
        });
        expect(rejected.executionStatus).toBe('fault');
        expect(rejected.committedHorizonMicroseconds).toBe(previous.committedHorizonMicroseconds);
      }
      expect(onGenerationPending).toHaveBeenCalledTimes(1);
      expect(executor.preflights).toHaveLength(1);
      expect(onFailure).not.toHaveBeenCalled();
    } finally {
      controller.dispose();
    }
  });

  it('retimes unsent input events beyond progress committed by an in-flight advance', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);

    controller.update(circuit, 75_000);
    const pressed = {
      ...circuit,
      components: circuit.components.map((component) =>
        component.id === 'button' ? { ...component, state: true } : component,
      ),
    };
    controller.update(pressed, 25_000);

    executor.advances[1]!.deferred.resolve(timedAdvance('yielded', 25_000, 15_000));
    await flush();

    expect(executor.advances).toHaveLength(3);
    expect(executor.advances[2]).toMatchObject({ requestedHorizonMicroseconds: 30_000 });
    expect(executor.advances[2]!.state.continuation?.committedHorizonMicroseconds).toBe(15_000);
    expect(executor.advances[2]!.inputEvents).toEqual([
      { atMicroseconds: 15_001, targetId: 'button', operation: 'state', payload: true },
    ]);
    executor.advances[2]!.deferred.resolve(timedAdvance('ready', 30_000, 30_000, 3));
    await flush();
    expect(executor.advances).toHaveLength(4);
  });

  it('gives a short workbench tap a readable pulse even across an in-flight frame', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor, 'pointer');
    controller.start('project-a', circuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);
    controller.update(circuit, 75000);
    const pressed = {
      ...circuit,
      components: circuit.components.map((c) => (c.id === 'button' ? { ...c, state: true } : c)),
    };
    controller.update(pressed, 25000);
    controller.update(circuit, 25000);
    controller.update(pressed, 25000);
    executor.advances[1]!.deferred.resolve(timedAdvance('yielded', 25000, 15000));
    await flush();
    expect(executor.advances[2]!.inputEvents.map((e) => [e.atMicroseconds, e.payload])).toEqual([
      [15001, true],
      [45001, false],
      [75001, true],
    ]);
  });

  it('retimes pending input groups with one shared offset', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const twoButtons: SchematicDocument = {
      ...circuit,
      components: [
        ...circuit.components,
        {
          id: 'button-2',
          kind: 'button',
          componentTypeId: 'button-tactile-6mm',
          position: { x: 60, y: 0 },
          value: 1,
          state: false,
        },
      ],
    };
    controller.start('project-a', twoButtons, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);

    controller.update(twoButtons, 75_000);
    const bothPressed: SchematicDocument = {
      ...twoButtons,
      components: twoButtons.components.map((component) =>
        component.id === 'button' || component.id === 'button-2'
          ? { ...component, state: true }
          : component,
      ),
    };
    controller.update(bothPressed, 25_000);
    const firstReleased: SchematicDocument = {
      ...bothPressed,
      components: bothPressed.components.map((component) =>
        component.id === 'button' ? { ...component, state: false } : component,
      ),
    };
    controller.update(firstReleased, 25_000);

    executor.advances[1]!.deferred.resolve(timedAdvance('yielded', 25_000, 15_000));
    await flush();

    expect(executor.advances).toHaveLength(3);
    expect(executor.advances[2]!.inputEvents).toEqual([
      { atMicroseconds: 15_001, targetId: 'button', operation: 'state', payload: true },
      { atMicroseconds: 15_001, targetId: 'button-2', operation: 'state', payload: true },
      { atMicroseconds: 15_002, targetId: 'button', operation: 'state', payload: false },
    ]);
    expect(executor.advances[2]!.inputEvents[0]!.atMicroseconds).toBe(
      executor.advances[2]!.inputEvents[1]!.atMicroseconds,
    );
    expect(
      executor.advances[2]!.inputEvents[2]!.atMicroseconds -
        executor.advances[2]!.inputEvents[1]!.atMicroseconds,
    ).toBe(1);
    expect(executor.advances[2]!.inputEvents.every((event) => event.atMicroseconds > 15_000)).toBe(
      true,
    );
  });

  it('coalesces newer horizons while an advance is in flight', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);

    controller.update(circuit, 25_000);
    controller.update(circuit, 50_000);
    controller.update(circuit, 100_000);
    expect(executor.advances).toHaveLength(2);

    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 25_000, 25_000, 2));
    await flush();
    expect(executor.advances).toHaveLength(3);
    expect(executor.advances[2]).toMatchObject({ requestedHorizonMicroseconds: 50_000 });
    expect(executor.advances[2]!.state.continuation?.committedHorizonMicroseconds).toBe(25_000);
  });

  it('refreshes classroom demand after an acknowledged cursor advances between tick and dispatch', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let elapsedWallMicroseconds = 0;
    let presentedMicroseconds = 0;
    const readHostHorizonMicroseconds = vi.fn(() =>
      classroomRequestedHorizon(0, elapsedWallMicroseconds, presentedMicroseconds),
    );
    controller.start('project-a', circuit, {
      onResult: vi.fn(),
      onFailure: vi.fn(),
      readHostHorizonMicroseconds,
    });
    await completeCanonicalStart(executor, 1);
    expect(readHostHorizonMicroseconds).toHaveBeenCalledTimes(2);
    readHostHorizonMicroseconds.mockClear();
    elapsedWallMicroseconds = 80_000;

    controller.update(circuit, 25_000);
    expect(executor.advances[1]!.requestedHorizonMicroseconds).toBe(1_000);
    elapsedWallMicroseconds = 96_000;
    presentedMicroseconds = 2_000;
    controller.update(circuit, 8_250);
    expect(executor.advances).toHaveLength(2);
    // The host fixture now represents an acknowledged cursor. Native leases
    // and ACK are covered by the mounted/browser tests; no host tick is sent.
    elapsedWallMicroseconds = 112_000;
    presentedMicroseconds = 4_000;
    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 1_000, 1_000));
    await flush();
    expect(executor.advances).toHaveLength(3);
    expect(executor.advances[2]!.requestedHorizonMicroseconds).toBe(26_000);
    expect(executor.advances[2]!.requestedHorizonMicroseconds - presentedMicroseconds).toBe(22_000);
    expect(executor.advances[2]!.state.continuation?.committedHorizonMicroseconds).toBe(1_000);

    // A long native/RAF hold supplies no new acknowledgement. Fresh wall time
    // cannot expand the cap or dispatch a second request alongside the first.
    elapsedWallMicroseconds = 1_000_000;
    controller.update(circuit, 54_000);
    expect(executor.advances).toHaveLength(3);
    executor.advances[2]!.deferred.resolve(timedAdvance('ready', 26_000, 26_000));
    await flush();
    expect(executor.advances[3]!.requestedHorizonMicroseconds).toBe(51_000);
    executor.advances[3]!.deferred.resolve(timedAdvance('ready', 51_000, 51_000));
    await flush();
    expect(executor.advances[4]!.requestedHorizonMicroseconds).toBe(54_000);
    executor.advances[4]!.deferred.resolve(timedAdvance('ready', 54_000, 54_000));
    await flush();
    expect(executor.advances).toHaveLength(5);
    expect(readHostHorizonMicroseconds).toHaveBeenCalledTimes(4);
    controller.stop();
  });

  it.each([false, true])(
    'bounds a slow poll and keeps the next tick (in flight=%s)',
    async (during) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      let host = 0;
      controller.start('slow', circuit, {
        readHostHorizonMicroseconds: () => host,
        onResult: vi.fn(),
        onFailure: vi.fn(),
      });
      await completeCanonicalStart(executor, 1);
      const finish = async (at: number) => {
        const current = executor.advances.at(-1)!;
        expect(current.requestedHorizonMicroseconds).toBe(at);
        current.deferred.resolve(timedAdvance('ready', at, at));
        await flush();
      };
      host = 5000;
      controller.update(circuit, host);
      host = 40000;
      if (during) controller.update(circuit, host);
      await finish(1000);
      if (!during) {
        await finish(5000);
        expect(executor.advances).toHaveLength(3);
        controller.update(circuit, host);
      }
      host = 80000;
      await finish(during ? 26000 : 30000);
      await finish(40000);
      expect(executor.advances).toHaveLength(during ? 4 : 5);
      expect(controller.committedHorizonMicroseconds).toBe(40000);
      controller.stop();
    },
  );

  it('retains refreshed host demand through the unchanged 25ms observation ceiling', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let host = 0;
    controller.start('project-a', circuit, {
      onResult: vi.fn(),
      onFailure: vi.fn(),
      readHostHorizonMicroseconds: () => host,
    });
    await completeCanonicalStart(executor, 1);
    host = 75_000;
    controller.update(circuit, 1_000);
    for (const horizon of [1_000, 26_000, 51_000, 75_000]) {
      const request = executor.advances.at(-1)!;
      expect(request.requestedHorizonMicroseconds).toBe(horizon);
      expect(horizon - (request.state.continuation?.committedHorizonMicroseconds ?? 0)).toBe(
        horizon === 1_000
          ? 1_000
          : Math.min(
              25_000,
              75_000 - (request.state.continuation?.committedHorizonMicroseconds ?? 0),
            ),
      );
      request.deferred.resolve(timedAdvance('ready', horizon, horizon));
      await flush();
    }
    expect(executor.advances).toHaveLength(5);
    controller.stop();
  });

  it('leaves startup, yielded checkpoint observations and timed inputs independent of fresh host reads', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let hostHorizon: number | null = 0;
    const readHostHorizonMicroseconds = vi.fn(() => hostHorizon);
    controller.start('project-a', circuit, {
      onResult: vi.fn(),
      onFailure: vi.fn(),
      readHostHorizonMicroseconds,
    });
    await completeCanonicalStart(executor, 1);
    expect(readHostHorizonMicroseconds).toHaveBeenCalledTimes(2);
    hostHorizon = 6_250;
    controller.update(circuit, 6_250);
    readHostHorizonMicroseconds.mockClear();
    hostHorizon = null;
    executor.advances[1]!.deferred.resolve(timedAdvance('yielded', 6_250, 2_000));
    await flush();
    expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(2_000);
    expect(readHostHorizonMicroseconds).not.toHaveBeenCalled();

    const pressed: SchematicDocument = {
      ...circuit,
      components: circuit.components.map((component) =>
        component.id === 'button' ? { ...component, state: true } : component,
      ),
    };
    controller.update(pressed, 2_000);
    executor.advances[2]!.deferred.resolve(timedAdvance('ready', 2_000, 2_000));
    await flush();
    const input = executor.advances[3]!;
    expect(input.requestedHorizonMicroseconds).toBe(2_001);
    expect(input.inputEvents).toEqual([
      { atMicroseconds: 2_001, targetId: 'button', operation: 'state', payload: true },
    ]);
    expect(readHostHorizonMicroseconds).not.toHaveBeenCalled();
    input.deferred.resolve(timedAdvance('ready', 2_001, 2_001));
    await flush();
    expect(executor.advances).toHaveLength(4);
    expect(readHostHorizonMicroseconds).toHaveBeenCalledTimes(1);
    controller.stop();
  });

  it.each(['stop', 'restart'] as const)(
    'rejects a captured fresh horizon if its generation changes through %s before dispatch',
    async (action) => {
      const executor = new FakeExecutor();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      let replaceGeneration = false;
      let host = 0;
      controller.start('project-a', circuit, {
        onResult: vi.fn(),
        onFailure: vi.fn(),
        readHostHorizonMicroseconds: () => {
          if (replaceGeneration) {
            if (action === 'stop') controller.stop();
            else controller.restart(circuit);
          }
          return host;
        },
      });
      await completeCanonicalStart(executor, 1);
      host = 10_250;
      controller.update(circuit, 6_250);
      controller.update(circuit, 12_250);
      replaceGeneration = true;
      const requested = executor.advances[1]!.requestedHorizonMicroseconds;
      executor.advances[1]!.deferred.resolve(timedAdvance('ready', requested, requested));
      await flush();
      expect(executor.advances).toHaveLength(2);
      if (action === 'restart') {
        replaceGeneration = false;
        host = 0;
        await completeCanonicalStart(executor, 2);
        expect(executor.advances).toHaveLength(3);
        expect(executor.advances[2]!.generationId).toBe(2);
        expect(executor.advances[2]!.requestedHorizonMicroseconds).toBe(0);
      }
      controller.stop();
    },
  );

  it('normalizes a fresh host horizon against the current structural generation offset', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    let hostHorizon = 0;
    controller.start('project-a', circuit, {
      onResult: vi.fn(),
      onFailure: vi.fn(),
      readHostHorizonMicroseconds: () => hostHorizon,
    });
    await completeCanonicalStart(executor, 1);
    const changed: SchematicDocument = {
      ...circuit,
      components: circuit.components.map((component) =>
        component.id === 'resistor' ? { ...component, value: 2_000 } : component,
      ),
    };
    controller.update(changed, 1_000_000);
    await completeCanonicalStart(executor, 2);
    hostHorizon = 1_006_250;
    controller.update(changed, 1_003_000);
    expect(executor.advances.at(-1)!.generationId).toBe(2);
    expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(1_000);
    executor.advances.at(-1)!.deferred.resolve(timedAdvance('ready', 1_000, 1_000));
    await flush();
    expect(executor.advances.at(-1)!.requestedHorizonMicroseconds).toBe(6_250);
    expect(
      executor.advances.at(-1)!.document.components.find((item) => item.id === 'resistor')?.value,
    ).toBe(2_000);
    controller.stop();
  });

  it('restarts the active canonical generation from time zero', async () => {
    const executor = new FakeExecutor();
    const onResult = vi.fn();
    const onGenerationPending = vi.fn();
    const onCommittedHorizon = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, {
      onResult,
      onGenerationPending,
      onCommittedHorizon,
      onFailure: vi.fn(),
    });
    await completeCanonicalStart(executor, 1);
    controller.update(circuit, 25_000);
    executor.advances[1]!.deferred.resolve(timedAdvance('ready', 25_000, 25_000, 2));
    await flush();
    expect(onCommittedHorizon).toHaveBeenLastCalledWith(25_000);
    onResult.mockClear();

    controller.update(circuit, 75_000);
    const oldAdvance = executor.advances[2]!;
    controller.restart(circuit);

    expect(executor.generation).toBe(2);
    expect(executor.preflights).toHaveLength(2);
    expect(onGenerationPending).toHaveBeenCalledTimes(2);
    expect(onCommittedHorizon).toHaveBeenLastCalledWith(25_000);

    oldAdvance.deferred.resolve(timedAdvance('ready', 50_000, 50_000, 9));
    await flush();
    expect(onResult).not.toHaveBeenCalled();
    expect(onCommittedHorizon).toHaveBeenLastCalledWith(25_000);

    executor.preflights[1]!.resolve(result(2));
    await flush();
    const resetAdvance = executor.advances.find(
      (call) => call.generationId === 2 && call.requestedHorizonMicroseconds === 0,
    );
    expect(resetAdvance).toBeDefined();
    expect(resetAdvance!.state).toEqual(resetElectronicsTimedState());
    expect(resetAdvance!.state.continuation).toBeNull();

    resetAdvance!.deferred.resolve(timedAdvance('ready', 0, 0, 2));
    await flush();
    expect(onResult).toHaveBeenCalledWith(result(2), undefined, undefined);
    expect(onCommittedHorizon).toHaveBeenLastCalledWith(0);

    controller.update(circuit, 50_000);
    expect(executor.advances.at(-1)).toMatchObject({
      generationId: 2,
      requestedHorizonMicroseconds: 25_000,
      state: resetElectronicsTimedState(),
    });
  });

  it('keeps one canonical generation across Arduino source-only edits', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    const sourceA = 'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);}';
    const sourceB = 'void setup(){digitalWrite(13,);}void loop(){}';
    const arduinoCircuit: SchematicDocument = {
      ...circuit,
      components: [
        ...circuit.components,
        {
          id: 'uno',
          kind: 'visual',
          value: 5,
          position: { x: 80, y: 0 },
          componentTypeId: 'arduino-uno',
          pinIds: ['d13', 'power-gnd-1'],
          stateProperties: { arduinoSource: sourceA },
        },
      ],
    };

    controller.start('project-a', arduinoCircuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);

    const edited: SchematicDocument = {
      ...arduinoCircuit,
      components: arduinoCircuit.components.map((component) =>
        component.id === 'uno'
          ? {
              ...component,
              stateProperties: { ...component.stateProperties, arduinoSource: sourceB },
            }
          : component,
      ),
    };
    controller.update(edited, 25_000);

    expect(executor.generation).toBe(1);
    expect(executor.preflights).toHaveLength(1);
    expect(executor.advances.at(-1)?.generationId).toBe(1);
    expect(
      executor.advances.at(-1)?.document.components.find((component) => component.id === 'uno')
        ?.stateProperties?.arduinoSource,
    ).toBe(sourceB);
  });

  it('starts a fresh zero-based canonical generation for structural runtime changes', async () => {
    const executor = new FakeExecutor();
    const onCommittedHorizon = vi.fn();
    const onGenerationPending = vi.fn();
    const onInitialReady = vi.fn();
    const onResult = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, {
      onResult,
      onFailure: vi.fn(),
      onCommittedHorizon,
      onGenerationPending,
      onInitialReady,
    });
    await completeCanonicalStart(executor, 1);
    controller.update(circuit, 25_000);
    executor.advances.at(-1)!.deferred.resolve(timedAdvance('ready', 25_000, 25_000, 2));
    await flush();
    expect(onCommittedHorizon).toHaveBeenLastCalledWith(25_000);
    controller.update(circuit, 100_000);
    const oldPendingAdvance = executor.advances.at(-1)!;

    const changed = {
      ...circuit,
      components: circuit.components.map((component) =>
        component.id === 'resistor' ? { ...component, value: 470 } : component,
      ),
    };
    controller.update(changed, 125_000);
    expect(executor.generation).toBe(2);
    expect(executor.preflights).toHaveLength(2);
    expect(onGenerationPending).toHaveBeenCalledTimes(2);
    expect(onCommittedHorizon).toHaveBeenLastCalledWith(25_000);
    const resultCount = onResult.mock.calls.length;
    const confirmedCount = onCommittedHorizon.mock.calls.length;
    oldPendingAdvance.deferred.resolve(timedAdvance('ready', 50_000, 50_000, 999));
    await flush();
    expect(onResult).toHaveBeenCalledTimes(resultCount);
    expect(onCommittedHorizon).toHaveBeenCalledTimes(confirmedCount);
    await completeCanonicalStart(executor, 2, 2);
    expect(onCommittedHorizon).toHaveBeenLastCalledWith(0);
    expect(onInitialReady.mock.calls).toEqual([[0], [125_000]]);

    controller.update(changed, 150_000);
    expect(executor.advances.at(-1)).toMatchObject({ requestedHorizonMicroseconds: 25_000 });
    executor.advances.at(-1)!.deferred.resolve(timedAdvance('ready', 25_000, 25_000, 3));
    await flush();
    expect(onCommittedHorizon).toHaveBeenLastCalledWith(25_000);
  });

  it('keeps the canonical generation across presentation-only viewport changes', async () => {
    const executor = new FakeExecutor();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult: vi.fn(), onFailure: vi.fn() });
    await completeCanonicalStart(executor, 1);

    const panned = { ...circuit, viewport: { x: 120, y: -40, zoom: 1.75 } };
    controller.update(panned, 25_000);

    expect(executor.generation).toBe(1);
    expect(executor.preflights).toHaveLength(1);
    expect(executor.advances.at(-1)).toMatchObject({ requestedHorizonMicroseconds: 25_000 });
  });
  it('fails closed on a canonical fault and ignores future updates', async () => {
    const executor = new FakeExecutor();
    const onFailure = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult: vi.fn(), onFailure });
    await completeCanonicalStart(executor, 1);

    controller.update(circuit, 25_000);
    executor.advances[1]!.deferred.resolve(timedAdvance('fault', 25_000, 0));
    await flush();
    expect(onFailure).toHaveBeenCalledOnce();
    expect(executor.cancelCount).toBe(1);

    controller.update(circuit, 50_000);
    expect(executor.advances).toHaveLength(2);
  });

  it.each(['unsupported', 'nonconvergent'] as const)(
    'preserves a %s preflight result instead of reporting a Worker failure',
    async (status) => {
      const executor = new FakeExecutor();
      const onFailure = vi.fn();
      const controller = new ElectronicsLiveSimulationWorkerController(executor);
      controller.start('project-a', circuit, { onResult: vi.fn(), onFailure });
      executor.preflights[0]!.resolve({
        ...result(0),
        solved: false,
        status,
        diagnostics: [
          {
            code: status === 'unsupported' ? 'unsupported_component' : 'nonconvergent_topology',
            severity: 'error',
            message: 'No trustworthy electrical result.',
          },
        ],
      });
      await flush();

      expect(executor.advances).toHaveLength(0);
      expect(onFailure).toHaveBeenCalledWith(
        expect.objectContaining({
          category: status,
          code: status === 'unsupported' ? 'unsupported_component' : 'nonconvergent_topology',
        }),
      );
      expect(executor.cancelCount).toBe(1);
    },
  );

  it('preserves scheduler fault codes and does not publish a faulted frame', async () => {
    const executor = new FakeExecutor();
    const onResult = vi.fn();
    const onFailure = vi.fn();
    const onCommittedHorizon = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult, onFailure, onCommittedHorizon });
    await completeCanonicalStart(executor, 1);
    expect(onCommittedHorizon).toHaveBeenLastCalledWith(0);

    controller.update(circuit, 25_000);
    executor.advances[1]!.deferred.resolve({
      ...timedAdvance('fault', 25_000, 0),
      diagnostics: [{ code: 'physical_advance_failed', message: 'Physical step rejected.' }],
    });
    await flush();

    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onCommittedHorizon).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'physical', code: 'physical_advance_failed' }),
    );
  });

  it('starts a fresh generation on the current document after a technical timeout', async () => {
    const executor = new FakeExecutor();
    const firstResult = vi.fn();
    const firstFailure = vi.fn();
    const nextResult = vi.fn();
    const nextFailure = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult: firstResult, onFailure: firstFailure });
    executor.preflights[0]!.reject(new SimulationWorkerError('worker-timeout', 'Timed out.'));
    await flush();
    expect(firstFailure).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'technical', code: 'worker-timeout' }),
    );

    const changed = {
      ...circuit,
      components: circuit.components.map((component) =>
        component.id === 'resistor' ? { ...component, value: 470 } : component,
      ),
    };
    controller.start('project-a', changed, { onResult: nextResult, onFailure: nextFailure });
    await completeCanonicalStart(executor, 2, 2);
    expect(executor.advances.find((call) => call.generationId === 2)?.document).toBe(changed);
    expect(nextResult).toHaveBeenCalledWith(result(2), undefined, undefined);
    expect(nextResult).toHaveBeenCalledTimes(1);
    expect(nextFailure).not.toHaveBeenCalled();
  });

  it('drops late preflight results after stop and cancels the generation', async () => {
    const executor = new FakeExecutor();
    const onResult = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult, onFailure: vi.fn() });
    controller.stop();
    executor.preflights[0]!.resolve(result(1));
    await flush();
    expect(onResult).not.toHaveBeenCalled();
    expect(executor.cancelCount).toBe(1);
  });

  it('supersedes the previous generation and disposes explicitly', async () => {
    const executor = new FakeExecutor();
    const firstResult = vi.fn();
    const secondResult = vi.fn();
    const controller = new ElectronicsLiveSimulationWorkerController(executor);
    controller.start('project-a', circuit, { onResult: firstResult, onFailure: vi.fn() });
    controller.start('project-b', circuit, { onResult: secondResult, onFailure: vi.fn() });
    expect(executor.cancelCount).toBe(1);

    executor.preflights[0]!.resolve(result(1));
    await flush();
    expect(firstResult).not.toHaveBeenCalled();
    await completeCanonicalStart(executor, 2, 2);
    expect(secondResult).toHaveBeenCalledWith(result(2), undefined, undefined);

    controller.dispose();
    expect(executor.disposeCount).toBe(1);
  });
});

describe('Ready cadence preserves the production canonical engine', () => {
  function physicalFixture(physical: boolean, source?: string) {
    const components: SchematicDocument['components'][number][] = [
      {
        id: 'uno',
        kind: 'visual',
        value: 5,
        position: { x: 0, y: 0 },
        componentTypeId: 'arduino-uno',
        pinIds: ['d2', 'd13', 'a0', 'power-5v', 'power-3v3', 'power-gnd-1'],
        stateProperties: {
          arduinoSource:
            source ??
            'int n=0;void setup(){pinMode(13,OUTPUT);pinMode(2,INPUT_PULLUP);Serial.begin(9600);}void loop(){n++;digitalWrite(13,n%2);Serial.println(n);delayMicroseconds(100);}',
        },
      },
      { id: 'r', kind: 'resistor', value: 1000, position: { x: 0, y: 0 } },
      {
        id: 'cap',
        kind: 'visual',
        value: 10,
        position: { x: 0, y: 0 },
        componentTypeId: 'electrolytic-capacitor',
        pinIds: ['positive', 'negative'],
        stateProperties: { initialVoltageVolt: 0, voltageRatingVolt: 25 },
      },
      { id: 'key', kind: 'button', value: 1, position: { x: 0, y: 0 }, state: false },
    ];
    const wires = [
      ['uno', 'd13', 'r', 'a'],
      ['r', 'b', 'cap', 'positive'],
      ['cap', 'negative', 'uno', 'power-gnd-1'],
      ['cap', 'positive', 'uno', 'a0'],
      ['uno', 'd2', 'key', 'a'],
      ['key', 'b', 'uno', 'power-gnd-1'],
    ];
    if (physical) {
      components.push(
        { id: 'source', kind: 'source', value: 6, position: { x: 0, y: 0 } },
        {
          id: 'motor',
          kind: 'visual',
          value: 6,
          position: { x: 0, y: 0 },
          componentTypeId: 'dc-motor',
          pinIds: ['positive', 'negative'],
        },
        {
          id: 'led',
          kind: 'led',
          value: 2,
          position: { x: 0, y: 0 },
          componentTypeId: 'led-5mm',
          pinIds: ['anode', 'cathode'],
          stateProperties: { ledColour: 'red' },
        },
        { id: 'led-r', kind: 'resistor', value: 330, position: { x: 0, y: 0 } },
      );
      wires.push(
        ['source', 'a', 'motor', 'positive'],
        ['motor', 'negative', 'source', 'b'],
        ['source', 'a', 'led-r', 'a'],
        ['led-r', 'b', 'led', 'anode'],
        ['led', 'cathode', 'source', 'b'],
      );
    }
    const parsed = parseElectronicsEngineDocument({
      ...circuit,
      components,
      connections: wires.map(([from, a, to, b], index) => ({
        id: `w${index}`,
        from: { componentId: from, terminal: a },
        to: { componentId: to, terminal: b },
      })),
    });
    if (!parsed.ok) throw new Error(parsed.message);
    return parsed.document;
  }

  it('preserves exact first20ms electrical edges and complete canonical state through the bootstrap partition', () => {
    const document = physicalFixture(
      false,
      'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);delay(20);digitalWrite(13,LOW);delay(20);}',
    );
    const whole = advanceElectronicsToHorizon(document, {
      requestedHorizonMicroseconds: 40000,
      maxEvents: 1024,
    });
    let state = resetElectronicsTimedState();
    let last;
    for (const horizon of [0, 1000, 26000, 40000]) {
      last = advanceElectronicsToHorizon(document, {
        requestedHorizonMicroseconds: horizon,
        state,
        maxEvents: 1024,
      });
      expect(last.executionStatus).toBe('ready');
      state = last.state;
    }
    expect(state).toEqual(whole.state);
    expect(last!.observation).toEqual(whole.observation);
    const canonical = JSON.parse(state.continuation!.serializedState);
    expect(
      canonical.boards[0].runtime.eventQueue.filter(
        (e: { kind: string; terminal: string }) =>
          e.kind === 'output-change' && e.terminal === 'd13',
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ atMicroseconds: 2, voltage: 5 }),
        expect.objectContaining({ atMicroseconds: 20004, voltage: 0 }),
      ]),
    );
  });

  it.each([50, 100])(
    '25ms completed observations expose both %sms blink phases without changing canonical state',
    (delay) => {
      const document = physicalFixture(
        false,
        `void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);delay(${delay});digitalWrite(13,LOW);delay(${delay});}`,
      );
      const whole = advanceElectronicsToHorizon(document, {
        requestedHorizonMicroseconds: 500_000,
        maxEvents: 1024,
      });
      expect(whole.executionStatus, JSON.stringify(whole.diagnostics)).toBe('ready');
      let state = resetElectronicsTimedState();
      let last;
      const phases = new Set<number>();
      for (let horizon = 0; horizon <= 500_000; horizon += 25_000) {
        const complete = advanceElectronicsToHorizon(document, {
          requestedHorizonMicroseconds: horizon,
          state,
        });
        expect(complete.executionStatus).toBe('ready');
        expect(complete.committedHorizonMicroseconds).toBe(horizon);
        expect(complete.observation?.quality.passed).toBe(true);
        state = JSON.parse(JSON.stringify(complete.state));
        const canonical = JSON.parse(state.continuation!.serializedState);
        const events = canonical.boards[0].runtime.eventQueue as Array<{
          kind: string;
          terminal: string;
          voltage: number;
        }>;
        const lastOutput = events
          .filter((event) => event.kind === 'output-change' && event.terminal === 'd13')
          .at(-1);
        if (lastOutput) phases.add(lastOutput.voltage);
        last = complete;
      }
      expect([...phases].sort()).toEqual([0, 5]);
      expect(state).toEqual(whole.state);
      expect(last!.observation).toEqual(whole.observation);
    },
  );

  it.each([false, true])(
    'preserves all MCU/RC/heat/damage/motor state and ordered inputs across ready partitions (physical=%s)',
    (physical) => {
      const document = physicalFixture(physical);
      const zero = advanceElectronicsToHorizon(document, { requestedHorizonMicroseconds: 0 });
      expect(zero.executionStatus).toBe('ready');
      const initial = structuredClone(zero.state);
      // A controlled valid continuation proves nonzero history is carried, not reset.
      const seeded = JSON.parse(initial.continuation!.serializedState);
      seeded.physicalState.capacitors[0].voltageVolt = 1.25;
      for (const thermal of seeded.physicalState.thermal) {
        thermal.temperatureCelsius = 45;
        thermal.accumulatedDamage = 0.25;
      }
      for (const motor of seeded.physicalState.motors ?? []) {
        motor.temperatureCelsius = 42;
        motor.accumulatedDamage = 0.125;
      }
      const start = {
        ...initial,
        continuation: { ...initial.continuation!, serializedState: JSON.stringify(seeded) },
      };
      const inputEvents: ElectronicsTimedInputEvent[] = [
        { atMicroseconds: 51, targetId: 'key', operation: 'state', payload: true },
        { atMicroseconds: 51, targetId: 'uno', operation: 'serialRx', payload: 'A' },
        { atMicroseconds: 172, targetId: 'key', operation: 'state', payload: false },
        { atMicroseconds: 172, targetId: 'uno', operation: 'serialRx', payload: 'B' },
      ];
      const run = (horizons: number[], budget: number, observeYielded: boolean) => {
        let state = structuredClone(start);
        let first = true;
        let yielded = 0;
        let last;
        for (const horizon of horizons) {
          for (let batch = 0; batch < 5000; batch++) {
            const actual = advanceElectronicsToHorizon(document, {
              requestedHorizonMicroseconds: horizon,
              state,
              maxEvents: budget,
              ...(first ? { inputEvents } : {}),
            });
            first = false;
            expect(actual.diagnostics).toEqual([]);
            expect(actual.executionStatus).not.toBe('fault');
            state = JSON.parse(JSON.stringify(actual.state));
            if (actual.executionStatus === 'ready') {
              expect(actual.committedHorizonMicroseconds).toBe(horizon);
              expect(actual.observation.solved).toBe(true);
              expect(actual.observation.quality.passed).toBe(true);
              last = actual;
              break;
            }
            yielded++;
            expect(actual.observation).toBeNull();
            if (observeYielded) {
              const complete = advanceElectronicsToHorizon(document, {
                requestedHorizonMicroseconds: actual.committedHorizonMicroseconds,
                state,
                maxEvents: budget,
              });
              expect(complete.executionStatus).toBe('ready');
              if (complete.executionStatus !== 'ready')
                throw new Error('Checkpoint observation is incomplete');
              expect(complete.observation.quality.passed).toBe(true);
              expect(complete.committedHorizonMicroseconds).toBe(
                complete.requestedHorizonMicroseconds,
              );
              state = JSON.parse(JSON.stringify(complete.state));
            }
            if (batch === 4999) throw new Error('Bounded canonical horizon not reached');
          }
        }
        return { state, observation: last!.observation, yielded };
      };
      const whole = run([300], 1024, false);
      for (const budget of [1, 7, 31]) {
        const partitioned = run([33, 171, 300], budget, true);
        expect(partitioned.state).toEqual(whole.state);
        expect(partitioned.observation).toEqual(whole.observation);
        if (budget === 1) expect(partitioned.yielded).toBeGreaterThan(0);
      }
      const final = JSON.parse(whole.state.continuation!.serializedState);
      expect(final.inputs).toHaveLength(4);
      expect(final.nextInputIndex).toBe(4);
      expect(final.boards[0].runtime.serial.rx).toEqual([
        { sequence: 0, atMicroseconds: 51, byte: 65 },
        { sequence: 1, atMicroseconds: 172, byte: 66 },
      ]);
      expect(final.boards[0].runtime.eventQueue.length).toBeGreaterThan(4);
      expect(final.boards[0].runtime.eventQueue.length).toBeLessThan(256);
      expect(final.physicalState.capacitors[0].voltageVolt).not.toBe(0);
      if (physical) {
        expect(
          final.physicalState.thermal.find(
            (row: { componentId: string }) => row.componentId === 'led',
          ).accumulatedDamage,
        ).toBeGreaterThan(0);
        expect(final.physicalState.motors[0].accumulatedDamage).toBeGreaterThan(0);
        expect(final.physicalState.motors[0].motorAngularVelocityRadPerSecond).toBeGreaterThan(0);
      }
    },
  );
});

it('tags only accepted board stream resets through source A→B→A and retains comment-only streams', async () => {
  const executor = new FakeExecutor();
  const onSerialProjection = vi.fn();
  const controller = new ElectronicsLiveSimulationWorkerController(executor);
  const first = serialCircuit.components.find((c) => c.id === 'uno')!;
  let doc = {
    ...serialCircuit,
    components: [...serialCircuit.components, { ...first, id: 'second' }],
  };
  controller.start('tag', doc, { onResult: vi.fn(), onSerialProjection, onFailure: vi.fn() });
  await completeCanonicalStart(executor, 1);
  let lastTag = '';
  let secondTag = '';

  for (const [index, source, reset] of [
    [0, 'void setup(){Serial.begin(9600);}void loop(){Serial.println(1);delay(100);}', true],
    [1, 'void setup(){Serial.begin(9600);}void loop(){Serial.println(2);delay(100);}', true],
    [2, 'void setup(){Serial.begin(9600);}void loop(){Serial.println(1);delay(100);}', true],
    [
      3,
      'void setup(){Serial.begin(9600);}void loop(){Serial.println(1);delay(100);}//comment',
      false,
    ],
  ] as const) {
    doc = {
      ...doc,
      components: doc.components.map((c) =>
        c.id === 'uno'
          ? { ...c, stateProperties: { ...c.stateProperties, arduinoSource: source } }
          : c,
      ),
    };
    controller.update(doc, 100 + index * 100);

    const request = executor.advances.at(-1)!;
    const accepted = timedAdvance(
      'ready',
      request.requestedHorizonMicroseconds,
      request.requestedHorizonMicroseconds,
    );
    const snapshot = {
      boards: [
        {
          componentId: 'uno',
          runtime: { programFingerprint: index === 1 ? 'program-B' : 'program-A' },
        },
        { componentId: 'second', runtime: { programFingerprint: 'program-C' } },
      ],
    };
    request.deferred.resolve({
      ...accepted,
      state: {
        ...accepted.state,
        continuation: {
          version: 1,
          clockContractVersion: 1,
          engineContractVersion: 1,
          clockProfileId: 'dc-inputs-v1',
          documentDigest: 'test',
          modelSetDigest: 'test',
          committedHorizonMicroseconds: request.requestedHorizonMicroseconds,
          serializedState: JSON.stringify(snapshot),
        },
      },
      serial: ['uno', 'second'].map((componentId) => ({
        componentId,
        begun: true,
        baudRate: 9600,
        tx: [{ sequence: 0, atMicroseconds: 4, text: '1\n' }],
        rxPendingBytes: 0,
      })),
    });
    await flush();
    const projection = onSerialProjection.mock.calls.at(
      -1,
    )![0] as (import('@asa-lab/electronics/engine').ElectronicsArduinoSerialProjection & {
      streamGeneration: string;
    })[];
    const tag = projection.find((p) => p.componentId === 'uno')!.streamGeneration;
    if (index > 0) {
      expect(tag === lastTag).toBe(!reset);
      expect(projection.find((p) => p.componentId === 'second')!.streamGeneration).toBe(secondTag);
    }
    lastTag = tag;
    secondTag = projection.find((p) => p.componentId === 'second')!.streamGeneration;
  }
  controller.dispose();
});
